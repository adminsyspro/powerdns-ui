import type Database from 'better-sqlite3';
import { getDb } from '@/lib/cache/db';
import { logActivity } from '@/lib/activity/log';
import { getConnectionById } from '@/lib/integrations/connections';
import { getIntegration, getIntegrationCredentials } from '@/lib/integrations/store';
import { addListItems, deleteListItems, getListItems } from './cloudflare-lists';
import { checkSource, checkThresholds, compareStrings, computeDiff, diffToken, isEmptyDiff, type ListDiff } from './diff';
import { validateRule } from './membership';
import { fetchDesiredHostnames, pdnsSearchFn, pdnsZonesFn } from './pdns-source';
import {
  getListSync, insertRun, lastAppliedRun, setListState, updateListSync,
  updateRunOutcome,
  type ListStatus, type ListSync, type PendingDiff, type RunOutcome, type RunTrigger,
} from './store';
import type { SearchFn, ZonesFn } from './types';

export interface SyncDeps {
  db: Database.Database;
  /** undefined = the PDNS connection was deleted. */
  searchFor(connectionId: string): SearchFn | undefined;
  /** Zone list of the same connection (shadowed-record filter). undefined = connection deleted. */
  zonesFor(connectionId: string): ZonesFn | undefined;
  /** undefined = integration missing, or token / account id missing or unreadable. */
  credentialsFor(integrationId: string): { token: string; accountId: string } | undefined;
  cf: { getItems: typeof getListItems; deleteItems: typeof deleteListItems; addItems: typeof addListItems };
  /** Seconds since epoch. */
  now(): number;
}

export type RunResult =
  | { outcome: RunOutcome; diff: ListDiff; token: string; reason?: string }
  | { outcome: 'busy' | 'stale'; diff?: ListDiff; token?: string; reason?: string };

type Actor = { id: string | null; name: string };

export interface RunOptions {
  trigger: RunTrigger;
  actor?: Actor;
  /** true: compute only, never write (manual simulation). */
  preview?: boolean;
  /** Human confirmation: applies only if it matches the token of the diff recomputed now. */
  confirmToken?: string;
}

const SYSTEM: Actor = { id: null, name: 'system' };
const SAMPLE = 50;
const emptyDiff = (): ListDiff => ({ toAdd: [], toRemove: [] });
const INTERRUPTED = 'interrupted (write in progress)';

export function defaultDeps(): SyncDeps {
  return {
    db: getDb(),
    searchFor: (connectionId) => {
      const conn = getConnectionById(connectionId);
      return conn ? pdnsSearchFn(conn) : undefined;
    },
    zonesFor: (connectionId) => {
      const conn = getConnectionById(connectionId);
      return conn ? pdnsZonesFn(conn) : undefined;
    },
    credentialsFor: (integrationId) => {
      const token = getIntegrationCredentials(integrationId)?.apiToken;
      const accountId = getIntegration(integrationId)?.config.accountId;
      return token && accountId ? { token, accountId } : undefined;
    },
    cf: { getItems: getListItems, deleteItems: deleteListItems, addItems: addListItems },
    now: () => Math.floor(Date.now() / 1000),
  };
}

// One run at a time per list, across sync and rollback (single process).
// Kept on globalThis: Next.js loads the instrumentation (worker) bundle and the
// app-route bundle as separate module instances, so a module-level Set would
// not be shared between them.
const running: Set<string> = ((globalThis as { __cfListSyncRunning?: Set<string> }).__cfListSyncRunning ??= new Set<string>());

const isAutoTrigger = (t: RunTrigger) => t === 'cycle' || t === 'pdns-write';

/** Text with every occurrence of the token replaced, whatever produced it. */
function scrub(text: string, token?: string): string {
  return token ? text.split(token).join('[redacted]') : text;
}

function errorText(e: unknown, token?: string): string {
  return scrub(e instanceof Error ? e.message : String(e), token);
}

function summary(d: ListDiff): string {
  return `${d.toAdd.length} to add, ${d.toRemove.length} to remove`;
}

/** Cloudflare state of the list: sorted unique hostnames, ids per hostname, raw item count. */
interface CfState { accountId: string; token: string; current: string[]; idsByHost: Map<string, string[]>; count: number }

type Read<T> = { ok: true; value: T } | { ok: false; reason: string };

async function readCloudflare(list: ListSync, deps: SyncDeps): Promise<Read<CfState>> {
  const creds = deps.credentialsFor(list.integrationId);
  if (!creds?.token || !creds.accountId) return { ok: false, reason: 'Cloudflare integration, token or account id missing or unreadable' };
  const { token, accountId } = creds;
  let items;
  try {
    items = await deps.cf.getItems(token, accountId, list.listId);
  } catch (e) {
    return { ok: false, reason: `Cloudflare read failed: ${errorText(e, token)}` };
  }
  const idsByHost = new Map<string, string[]>();
  for (const it of items) {
    const ids = idsByHost.get(it.hostname);
    if (ids) ids.push(it.id);
    else idsByHost.set(it.hostname, [it.id]);
  }
  return {
    ok: true,
    value: { accountId, token, current: [...idsByHost.keys()].sort(compareStrings), idsByHost, count: items.length },
  };
}

async function readPdns(list: ListSync, deps: SyncDeps): Promise<Read<{ desired: Set<string>; truncated: boolean }>> {
  let search: SearchFn | undefined;
  let zones: ZonesFn | undefined;
  try {
    search = deps.searchFor(list.connectionId);
    zones = deps.zonesFor(list.connectionId);
  } catch (e) {
    return { ok: false, reason: `PDNS connection unusable: ${errorText(e)}` };
  }
  if (!search) return { ok: false, reason: 'PDNS connection not found' };
  try {
    const r = await fetchDesiredHostnames(search, list.rule, zones);
    return { ok: true, value: { desired: r.hostnames, truncated: r.truncated } };
  } catch (e) {
    return { ok: false, reason: `PDNS search failed: ${errorText(e)}` };
  }
}

/** Deletes then adds, as the original script does. Throws the Cloudflare error. */
async function write(list: ListSync, cf: CfState, diff: ListDiff, deps: SyncDeps): Promise<void> {
  const ids = diff.toRemove.flatMap((h) => cf.idsByHost.get(h) ?? []);
  if (ids.length) await deps.cf.deleteItems(cf.token, cf.accountId, list.listId, ids);
  if (diff.toAdd.length) await deps.cf.addItems(cf.token, cf.accountId, list.listId, diff.toAdd);
}

interface Ctx { list: ListSync; trigger: RunTrigger; actor: Actor; deps: SyncDeps; token?: string }

/** Inserts a run and returns its id. */
function record(c: Ctx, outcome: RunOutcome, diff: ListDiff, extra: { backup?: string[]; error?: string } = {}): string {
  return insertRun({
    listSyncId: c.list.id, trigger: c.trigger, actorName: c.actor.name, actorId: c.actor.id, outcome,
    added: diff.toAdd, removed: diff.toRemove, backup: extra.backup ?? null, error: extra.error ?? null,
  }, c.deps.db).id;
}

function activity(c: Ctx, action: 'sync' | 'update', details: Record<string, unknown>): void {
  logActivity({
    actorId: c.actor.id, actorName: c.actor.name, action, resourceType: 'cf_list',
    resourceId: c.list.id, resourceName: c.list.listName, details: JSON.stringify(details),
  }, c.deps.db);
}

/**
 * Updates the list state; alerts once on a transition to pending or error.
 * Lists in simulate mode raise no alert (spec §7 "Alertes").
 */
function setState(
  c: Ctx, outcome: RunOutcome,
  s: { status: ListStatus; statusMessage: string | null; itemCount?: number | null; pendingDiff?: PendingDiff | null },
): void {
  const prev = setListState(c.list.id, { ...s, lastRunAt: c.deps.now() }, c.deps.db);
  if (c.list.mode === 'auto' && (s.status === 'pending' || s.status === 'error') && prev !== s.status) {
    activity(c, 'sync', { trigger: c.trigger, outcome, status: s.status, reason: s.statusMessage });
  }
}

function invalidSource(c: Ctx, reason: string, opts: { touchState: boolean }): RunResult {
  const msg = scrub(reason, c.token);
  record(c, 'invalid-source', emptyDiff(), { error: msg });
  if (opts.touchState) setState(c, 'invalid-source', { status: 'error', statusMessage: msg });
  // Empty token: nothing computed from an invalid source can be confirmed.
  return { outcome: 'invalid-source', diff: emptyDiff(), token: '', reason: msg };
}

/**
 * Applies the diff, records the run and the activity. Never throws on a Cloudflare error.
 * The run and its backup are journaled BEFORE the write (spec §7.4) as 'failed' / interrupted,
 * so a process killed mid-write leaves a trace; the row is finalised afterwards.
 */
async function apply(
  c: Ctx, cf: CfState, diff: ListDiff, onSuccess: () => void,
): Promise<RunResult> {
  const token = diffToken(diff);
  const runId = record(c, 'failed', diff, { backup: cf.current, error: INTERRUPTED });
  try {
    await write(c.list, cf, diff, c.deps);
  } catch (e) {
    const reason = `Cloudflare write failed: ${errorText(e, cf.token)}`;
    updateRunOutcome(runId, 'failed', reason, c.deps.db);
    setState(c, 'failed', { status: 'error', statusMessage: reason });
    return { outcome: 'failed', diff, token, reason };
  }
  updateRunOutcome(runId, 'applied', null, c.deps.db);
  onSuccess();
  activity(c, 'sync', {
    trigger: c.trigger, added: diff.toAdd.length, removed: diff.toRemove.length,
    sample: { added: diff.toAdd.slice(0, SAMPLE), removed: diff.toRemove.slice(0, SAMPLE) },
  });
  return { outcome: 'applied', diff, token };
}

function loadList(id: string, deps: SyncDeps): ListSync {
  const list = getListSync(id, deps.db);
  if (!list) throw new Error('List sync not found');
  return list;
}

/** Runs one sync pass for a list (spec §6, guardrails §7). */
export async function runListSync(id: string, opts: RunOptions, deps: SyncDeps = defaultDeps()): Promise<RunResult> {
  const list = loadList(id, deps);
  if (running.has(id)) return { outcome: 'busy' };
  running.add(id);
  try {
    const auto = isAutoTrigger(opts.trigger);
    const c: Ctx = { list, trigger: opts.trigger, actor: auto ? SYSTEM : (opts.actor ?? SYSTEM), deps };

    const ruleError = validateRule(list.rule);
    if (ruleError) return invalidSource(c, `Invalid rule: ${ruleError}`, { touchState: true });

    const pdns = await readPdns(list, deps);
    if (!pdns.ok) return invalidSource(c, pdns.reason, { touchState: true });
    const cfRead = await readCloudflare(list, deps);
    if (!cfRead.ok) return invalidSource(c, cfRead.reason, { touchState: true });
    const cf = cfRead.value;
    c.token = cf.token;

    const source = checkSource({ desiredCount: pdns.value.desired.size, currentCount: cf.count, truncated: pdns.value.truncated });
    if (!source.ok) return invalidSource(c, source.reason, { touchState: true });

    const diff = computeDiff(pdns.value.desired, cf.current);
    const token = diffToken(diff);

    // Re-read the list: a mode or threshold change made during the reads is honoured.
    const fresh = getListSync(id, deps.db);
    if (!fresh) return { outcome: 'invalid-source', diff: emptyDiff(), token: '', reason: 'List sync was deleted during the run' };
    c.list = fresh;

    if (isEmptyDiff(diff)) {
      record(c, 'noop', diff);
      setState(c, 'noop', { status: 'in-sync', statusMessage: null, itemCount: pdns.value.desired.size, pendingDiff: null });
      return { outcome: 'noop', diff, token };
    }

    // Automatic triggers never carry a human confirmation: mode and thresholds always apply.
    const confirmToken = auto ? undefined : opts.confirmToken;

    // Manual runs never write without a confirmation token; preview never writes at all.
    if (opts.preview || (!auto && confirmToken === undefined)) {
      record(c, 'simulated', diff);
      if (fresh.status === 'never') {
        setState(c, 'simulated', { status: 'drift', statusMessage: summary(diff), itemCount: cf.current.length });
      }
      return { outcome: 'simulated', diff, token };
    }

    if (confirmToken !== undefined) {
      if (confirmToken !== token) {
        return { outcome: 'stale', diff, token, reason: 'The diff changed since it was previewed' };
      }
      // Human-confirmed: thresholds do not apply (checkSource already did).
    } else {
      if (fresh.mode !== 'auto') {
        record(c, 'simulated', diff);
        setState(c, 'simulated', { status: 'drift', statusMessage: summary(diff), itemCount: cf.current.length });
        return { outcome: 'simulated', diff, token };
      }
      const guard = checkThresholds(diff, cf.count, { maxRemovals: fresh.maxRemovals, maxChangePct: fresh.maxChangePct });
      if (!guard.ok) {
        record(c, 'blocked', diff, { error: guard.reason });
        setState(c, 'blocked', {
          status: 'pending', statusMessage: guard.reason, itemCount: cf.current.length,
          pendingDiff: { ...diff, reason: guard.reason, computedAt: deps.now() },
        });
        return { outcome: 'blocked', diff, token, reason: guard.reason };
      }
    }

    return await apply(c, cf, diff, () => {
      setState(c, 'applied', { status: 'in-sync', statusMessage: null, itemCount: pdns.value.desired.size, pendingDiff: null });
    });
  } finally {
    running.delete(id);
  }
}

/**
 * Restores the list content saved by the last applied run (spec §7.5).
 * Without a token: preview only. With a matching token: applies, then switches the list to simulate.
 */
export async function rollbackListSync(
  id: string,
  opts: { actor: Actor; confirmToken?: string },
  deps: SyncDeps = defaultDeps(),
): Promise<RunResult> {
  const list = loadList(id, deps);
  if (running.has(id)) return { outcome: 'busy' };
  running.add(id);
  try {
    const target = lastAppliedRun(id, deps.db)?.backup;
    if (!target) throw new Error('No applied run to roll back to');
    const c: Ctx = { list, trigger: 'rollback', actor: opts.actor, deps };

    // A failed read changes nothing on the list state: the next cycle reports it.
    const cfRead = await readCloudflare(list, deps);
    if (!cfRead.ok) return invalidSource(c, cfRead.reason, { touchState: false });
    const cf = cfRead.value;
    c.token = cf.token;

    // Same safety as a sync: never empty a non-empty list in one go.
    const source = checkSource({ desiredCount: target.length, currentCount: cf.count, truncated: false });
    if (!source.ok) return invalidSource(c, `Rollback refused: ${source.reason}`, { touchState: false });

    const diff = computeDiff(target, cf.current);
    const token = diffToken(diff);

    if (isEmptyDiff(diff)) {
      record(c, 'noop', diff);
      return { outcome: 'noop', diff, token };
    }
    if (opts.confirmToken === undefined) {
      record(c, 'simulated', diff);
      return { outcome: 'simulated', diff, token };
    }
    if (opts.confirmToken !== token) {
      return { outcome: 'stale', diff, token, reason: 'The diff changed since it was previewed' };
    }

    const res = await apply(c, cf, diff, () => {
      // The list now holds the backup, not the PDNS view: drift until the user resumes auto.
      setState(c, 'applied', {
        status: 'drift', statusMessage: 'Rolled back to the previous version', itemCount: target.length, pendingDiff: null,
      });
    });
    // Switch to simulate even after a failed (possibly partial) rollback, so no automatic
    // cycle writes over a list a human is handling.
    updateListSync(id, { mode: 'simulate' }, deps.db);
    return res;
  } finally {
    running.delete(id);
  }
}

/** Discards the pending diff. The status is recomputed by the next cycle; until then it is drift. */
export function rejectPending(id: string, actor: Actor, deps: SyncDeps = defaultDeps()): void {
  const list = loadList(id, deps);
  if (list.pendingDiff === null && list.status !== 'pending') return;
  setListState(id, {
    status: 'drift', statusMessage: 'Pending change rejected', pendingDiff: null, lastRunAt: list.lastRunAt ?? deps.now(),
  }, deps.db);
  const c: Ctx = { list, trigger: 'manual', actor, deps };
  activity(c, 'update', {
    action: 'reject-pending',
    rejected: list.pendingDiff
      ? { added: list.pendingDiff.toAdd.length, removed: list.pendingDiff.toRemove.length }
      : null,
  });
}
