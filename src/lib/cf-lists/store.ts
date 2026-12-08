import { randomUUID } from 'crypto';
import type Database from 'better-sqlite3';
import { getDb } from '@/lib/cache/db';
import { encrypt, decryptStrict } from '@/lib/crypto';
import type { ListRule } from './types';
import type { ListDiff } from './diff';

export type ListMode = 'simulate' | 'auto';
export type ListStatus = 'never' | 'in-sync' | 'drift' | 'pending' | 'error';
export type RunTrigger = 'cycle' | 'pdns-write' | 'manual' | 'rollback';
export type RunOutcome = 'noop' | 'simulated' | 'applied' | 'blocked' | 'invalid-source' | 'failed';

/** Never carries the token. */
export interface WafAccount { id: string; name: string; accountId: string; createdAt: number; updatedAt: number }
export interface PendingDiff extends ListDiff { reason: string; computedAt: number }
export interface ListSync {
  id: string; wafAccountId: string; connectionId: string; listId: string; listName: string;
  rule: ListRule; mode: ListMode; maxRemovals: number; maxChangePct: number; status: ListStatus;
  statusMessage: string | null; itemCount: number | null; pendingDiff: PendingDiff | null; lastRunAt: number | null;
}
export interface ListRun {
  id: string; listSyncId: string; ts: number; trigger: RunTrigger; actorName: string; actorId: string | null;
  outcome: RunOutcome; added: string[]; removed: string[]; backup: string[] | null; error: string | null;
}

type Db = Database.Database;

/** JSON.parse that never throws: corrupt stored values fall back instead of breaking listings. */
function safeParse<T>(value: string | null, fallback: T): T {
  if (value === null) return fallback;
  try {
    const v = JSON.parse(value) as T;
    return v === null || v === undefined ? fallback : v;
  } catch {
    return fallback;
  }
}

// Frequent outcomes are capped per list and per outcome; 'applied' and 'failed' are kept forever.
const RUN_RETENTION = 200;
const PRUNED_OUTCOMES: ReadonlySet<RunOutcome> = new Set<RunOutcome>(['noop', 'simulated', 'blocked', 'invalid-source']);
const DEFAULT_MAX_REMOVALS = 20;
const DEFAULT_MAX_CHANGE_PCT = 10;

// foreign_keys is not enabled in this app, so REFERENCES is documentation only:
// the delete functions below remove child rows explicitly.
export function initCfListsSchema(db: Db): void {
  db.exec(`
    CREATE TABLE IF NOT EXISTS cf_waf_accounts (
      id            TEXT PRIMARY KEY,
      name          TEXT NOT NULL,
      account_id    TEXT NOT NULL,
      lists_token   TEXT NOT NULL,
      created_at    INTEGER NOT NULL DEFAULT (unixepoch()),
      updated_at    INTEGER NOT NULL DEFAULT (unixepoch())
    );

    CREATE TABLE IF NOT EXISTS cf_list_syncs (
      id              TEXT PRIMARY KEY,
      waf_account_id  TEXT NOT NULL REFERENCES cf_waf_accounts(id) ON DELETE CASCADE,
      connection_id   TEXT NOT NULL,
      list_id         TEXT NOT NULL,
      list_name       TEXT NOT NULL,
      rule            TEXT NOT NULL,
      mode            TEXT NOT NULL DEFAULT 'simulate',
      max_removals    INTEGER NOT NULL DEFAULT 20,
      max_change_pct  INTEGER NOT NULL DEFAULT 10,
      status          TEXT NOT NULL DEFAULT 'never',
      status_message  TEXT,
      item_count      INTEGER,
      pending_diff    TEXT,
      last_run_at     INTEGER,
      created_at      INTEGER NOT NULL DEFAULT (unixepoch()),
      updated_at      INTEGER NOT NULL DEFAULT (unixepoch()),
      UNIQUE (waf_account_id, list_id)
    );

    CREATE TABLE IF NOT EXISTS cf_list_runs (
      id            TEXT PRIMARY KEY,
      list_sync_id  TEXT NOT NULL REFERENCES cf_list_syncs(id) ON DELETE CASCADE,
      ts            INTEGER NOT NULL DEFAULT (unixepoch()),
      trigger       TEXT NOT NULL,
      actor_name    TEXT NOT NULL,
      actor_id      TEXT,
      outcome       TEXT NOT NULL,
      added         TEXT NOT NULL DEFAULT '[]',
      removed       TEXT NOT NULL DEFAULT '[]',
      backup        TEXT,
      error         TEXT
    );
    CREATE INDEX IF NOT EXISTS idx_cf_list_runs ON cf_list_runs(list_sync_id, ts DESC);
  `);
}

// ---------- WAF accounts ----------

interface AccountRow { id: string; name: string; account_id: string; lists_token: string; created_at: number; updated_at: number }

function toAccount(r: AccountRow): WafAccount {
  return { id: r.id, name: r.name, accountId: r.account_id, createdAt: r.created_at, updatedAt: r.updated_at };
}

export function createWafAccount(
  i: { name: string; accountId: string; token: string }, db: Db = getDb(),
): WafAccount {
  const id = randomUUID();
  db.prepare('INSERT INTO cf_waf_accounts (id, name, account_id, lists_token) VALUES (?,?,?,?)')
    .run(id, i.name, i.accountId, encrypt(i.token));
  return getWafAccount(id, db)!;
}

export function updateWafAccount(
  id: string, p: { name?: string; accountId?: string; token?: string }, db: Db = getDb(),
): WafAccount | undefined {
  if (!getWafAccount(id, db)) return undefined;
  const sets: string[] = [];
  const params: unknown[] = [];
  if (p.name !== undefined) { sets.push('name = ?'); params.push(p.name); }
  if (p.accountId !== undefined) { sets.push('account_id = ?'); params.push(p.accountId); }
  if (p.token !== undefined) { sets.push('lists_token = ?'); params.push(encrypt(p.token)); }
  if (sets.length) {
    sets.push('updated_at = unixepoch()');
    db.prepare(`UPDATE cf_waf_accounts SET ${sets.join(', ')} WHERE id = ?`).run(...params, id);
  }
  return getWafAccount(id, db);
}

export function deleteWafAccount(id: string, db: Db = getDb()): void {
  db.transaction(() => {
    db.prepare('DELETE FROM cf_list_runs WHERE list_sync_id IN (SELECT id FROM cf_list_syncs WHERE waf_account_id = ?)').run(id);
    db.prepare('DELETE FROM cf_list_syncs WHERE waf_account_id = ?').run(id);
    db.prepare('DELETE FROM cf_waf_accounts WHERE id = ?').run(id);
  })();
}

export function listWafAccounts(db: Db = getDb()): WafAccount[] {
  return (db.prepare('SELECT * FROM cf_waf_accounts ORDER BY name').all() as AccountRow[]).map(toAccount);
}

export function getWafAccount(id: string, db: Db = getDb()): WafAccount | undefined {
  const r = db.prepare('SELECT * FROM cf_waf_accounts WHERE id = ?').get(id) as AccountRow | undefined;
  return r ? toAccount(r) : undefined;
}

/** undefined if the account is missing or the stored token cannot be decrypted. */
export function getWafAccountToken(id: string, db: Db = getDb()): string | undefined {
  const r = db.prepare('SELECT lists_token FROM cf_waf_accounts WHERE id = ?').get(id) as { lists_token: string } | undefined;
  if (!r) return undefined;
  try {
    // decryptStrict: plain decrypt() returns garbage input verbatim, which
    // would be sent to Cloudflare as a bearer token.
    return decryptStrict(r.lists_token);
  } catch {
    return undefined;
  }
}

// ---------- List syncs ----------

interface SyncRow {
  id: string; waf_account_id: string; connection_id: string; list_id: string; list_name: string;
  rule: string; mode: string; max_removals: number; max_change_pct: number; status: string;
  status_message: string | null; item_count: number | null; pending_diff: string | null; last_run_at: number | null;
}

function toSync(r: SyncRow): ListSync {
  return {
    id: r.id, wafAccountId: r.waf_account_id, connectionId: r.connection_id, listId: r.list_id,
    listName: r.list_name, rule: safeParse<ListRule>(r.rule, { ips: [], wwwApex: true }), mode: r.mode as ListMode,
    maxRemovals: r.max_removals, maxChangePct: r.max_change_pct, status: r.status as ListStatus,
    statusMessage: r.status_message, itemCount: r.item_count,
    pendingDiff: safeParse<PendingDiff | null>(r.pending_diff, null),
    lastRunAt: r.last_run_at,
  };
}

export function createListSync(
  i: {
    wafAccountId: string; connectionId: string; listId: string; listName: string; rule: ListRule;
    maxRemovals?: number; maxChangePct?: number;
  },
  db: Db = getDb(),
): ListSync {
  const id = randomUUID();
  db.prepare(
    `INSERT INTO cf_list_syncs (id, waf_account_id, connection_id, list_id, list_name, rule, max_removals, max_change_pct)
     VALUES (?,?,?,?,?,?,?,?)`,
  ).run(id, i.wafAccountId, i.connectionId, i.listId, i.listName, JSON.stringify(i.rule),
    i.maxRemovals ?? DEFAULT_MAX_REMOVALS, i.maxChangePct ?? DEFAULT_MAX_CHANGE_PCT);
  return getListSync(id, db)!;
}

export function updateListSync(
  id: string,
  p: Partial<Pick<ListSync, 'connectionId' | 'rule' | 'mode' | 'maxRemovals' | 'maxChangePct'>>,
  db: Db = getDb(),
): ListSync | undefined {
  if (!getListSync(id, db)) return undefined;
  const sets: string[] = [];
  const params: unknown[] = [];
  if (p.connectionId !== undefined) { sets.push('connection_id = ?'); params.push(p.connectionId); }
  if (p.rule !== undefined) { sets.push('rule = ?'); params.push(JSON.stringify(p.rule)); }
  if (p.mode !== undefined) { sets.push('mode = ?'); params.push(p.mode); }
  if (p.maxRemovals !== undefined) { sets.push('max_removals = ?'); params.push(p.maxRemovals); }
  if (p.maxChangePct !== undefined) { sets.push('max_change_pct = ?'); params.push(p.maxChangePct); }
  if (sets.length) {
    sets.push('updated_at = unixepoch()');
    db.prepare(`UPDATE cf_list_syncs SET ${sets.join(', ')} WHERE id = ?`).run(...params, id);
  }
  return getListSync(id, db);
}

export function deleteListSync(id: string, db: Db = getDb()): void {
  db.transaction(() => {
    db.prepare('DELETE FROM cf_list_runs WHERE list_sync_id = ?').run(id);
    db.prepare('DELETE FROM cf_list_syncs WHERE id = ?').run(id);
  })();
}

export function listListSyncs(db: Db = getDb()): ListSync[] {
  return (db.prepare('SELECT * FROM cf_list_syncs ORDER BY list_name, created_at').all() as SyncRow[]).map(toSync);
}

export function getListSync(id: string, db: Db = getDb()): ListSync | undefined {
  const r = db.prepare('SELECT * FROM cf_list_syncs WHERE id = ?').get(id) as SyncRow | undefined;
  return r ? toSync(r) : undefined;
}

/**
 * Updates the status columns and returns the PREVIOUS status.
 * itemCount / pendingDiff are left untouched when omitted (undefined);
 * pendingDiff: null clears it.
 */
export function setListState(
  id: string,
  s: {
    status: ListStatus; statusMessage: string | null; itemCount?: number | null;
    pendingDiff?: PendingDiff | null; lastRunAt: number;
  },
  db: Db = getDb(),
): ListStatus {
  return db.transaction((): ListStatus => {
    const prev = db.prepare('SELECT status FROM cf_list_syncs WHERE id = ?').get(id) as { status: string } | undefined;
    const sets = ['status = ?', 'status_message = ?', 'last_run_at = ?', 'updated_at = unixepoch()'];
    const params: unknown[] = [s.status, s.statusMessage, s.lastRunAt];
    if (s.itemCount !== undefined) { sets.push('item_count = ?'); params.push(s.itemCount); }
    if (s.pendingDiff !== undefined) {
      sets.push('pending_diff = ?');
      params.push(s.pendingDiff === null ? null : JSON.stringify(s.pendingDiff));
    }
    db.prepare(`UPDATE cf_list_syncs SET ${sets.join(', ')} WHERE id = ?`).run(...params, id);
    return (prev?.status ?? 'never') as ListStatus;
  })();
}

// ---------- Runs ----------

interface RunRow {
  id: string; list_sync_id: string; ts: number; trigger: string; actor_name: string; actor_id: string | null;
  outcome: string; added: string; removed: string; backup: string | null; error: string | null;
}

function toRun(r: RunRow): ListRun {
  return {
    id: r.id, listSyncId: r.list_sync_id, ts: r.ts, trigger: r.trigger as RunTrigger,
    actorName: r.actor_name, actorId: r.actor_id, outcome: r.outcome as RunOutcome,
    added: safeParse<string[]>(r.added, []), removed: safeParse<string[]>(r.removed, []),
    backup: safeParse<string[] | null>(r.backup, null), error: r.error,
  };
}

/**
 * Inserts a run, then, for the frequent outcomes (noop, simulated, blocked, invalid-source),
 * prunes runs of that outcome beyond the newest 200 for that list.
 */
export function insertRun(r: Omit<ListRun, 'id' | 'ts'>, db: Db = getDb()): ListRun {
  const id = randomUUID();
  db.transaction(() => {
    db.prepare(
      `INSERT INTO cf_list_runs (id, list_sync_id, trigger, actor_name, actor_id, outcome, added, removed, backup, error)
       VALUES (?,?,?,?,?,?,?,?,?,?)`,
    ).run(id, r.listSyncId, r.trigger, r.actorName, r.actorId, r.outcome,
      JSON.stringify(r.added), JSON.stringify(r.removed),
      r.backup === null ? null : JSON.stringify(r.backup), r.error);
    if (PRUNED_OUTCOMES.has(r.outcome)) {
      // rowid breaks ts ties (many runs can share the same second).
      db.prepare(
        `DELETE FROM cf_list_runs WHERE list_sync_id = ? AND outcome = ? AND rowid NOT IN (
           SELECT rowid FROM cf_list_runs WHERE list_sync_id = ? AND outcome = ?
           ORDER BY ts DESC, rowid DESC LIMIT ?)`,
      ).run(r.listSyncId, r.outcome, r.listSyncId, r.outcome, RUN_RETENTION);
    }
  })();
  return toRun(db.prepare('SELECT * FROM cf_list_runs WHERE id = ?').get(id) as RunRow);
}

/** Sets the final outcome of a run recorded before its write (journal before write, spec §7.4). */
export function updateRunOutcome(id: string, outcome: RunOutcome, error: string | null, db: Db = getDb()): void {
  db.prepare('UPDATE cf_list_runs SET outcome = ?, error = ? WHERE id = ?').run(outcome, error, id);
}

export function listRuns(listSyncId: string, limit = 50, db: Db = getDb()): ListRun[] {
  return (db.prepare('SELECT * FROM cf_list_runs WHERE list_sync_id = ? ORDER BY ts DESC, rowid DESC LIMIT ?')
    .all(listSyncId, limit) as RunRow[]).map(toRun);
}

export function lastAppliedRun(listSyncId: string, db: Db = getDb()): ListRun | undefined {
  const r = db.prepare(
    `SELECT * FROM cf_list_runs WHERE list_sync_id = ? AND outcome = 'applied' AND backup IS NOT NULL
     ORDER BY ts DESC, rowid DESC LIMIT 1`,
  ).get(listSyncId) as RunRow | undefined;
  return r ? toRun(r) : undefined;
}
