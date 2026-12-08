import { randomUUID } from 'crypto';
import { listListSyncs, type ListSync } from './store';
import { runListSync } from './sync';
import { getConnectionById } from '@/lib/integrations/connections';
import { acquireLease } from '@/lib/integrations/worker-lease';

const INTERVAL_MS = Math.max(30_000, Number(process.env.CF_LIST_SYNC_INTERVAL_MS) || 300_000);
const DEBOUNCE_MS = 10_000;
const LEASE_ID = 'cf-list-sync';
const OWNER = `${process.pid}-${randomUUID()}`;
const LEASE_TTL_MS = INTERVAL_MS * 3;

const warn = (msg: string, e: unknown) =>
  console.warn(`[cf-lists] ${msg}: ${e instanceof Error ? e.message : e}`);

/** Lowercase, no trailing slash(es). */
export function normalizeServerUrl(u: string): string {
  return u.trim().toLowerCase().replace(/\/+$/, '');
}

/** Ids of the list syncs whose connection points at `serverUrl` (connections not found are ignored). */
export function listSyncIdsForServer(
  serverUrl: string,
  syncs: ListSync[],
  urlOf: (connectionId: string) => string | undefined,
): string[] {
  const target = normalizeServerUrl(serverUrl);
  const ids: string[] = [];
  for (const s of syncs) {
    const url = urlOf(s.connectionId);
    if (url !== undefined && normalizeServerUrl(url) === target) ids.push(s.id);
  }
  return ids;
}

// On globalThis: the worker (instrumentation bundle) and the API routes (rsc
// bundle) load separate module instances; the timers must be shared.
const pendingTimers: Map<string, ReturnType<typeof setTimeout>> = ((globalThis as {
  __cfListPendingTimers?: Map<string, ReturnType<typeof setTimeout>>;
}).__cfListPendingTimers ??= new Map());

/**
 * Called after a successful PowerDNS write. Synchronous, never throws.
 * One timer per normalized URL: later calls while waiting do not restart it,
 * so the run starts at most DEBOUNCE_MS after the first write.
 */
export function notifyPdnsWrite(serverUrl: string): void {
  try {
    if (process.env.CF_LIST_SYNC_ENABLED === 'false') return;
    const key = normalizeServerUrl(serverUrl);
    if (pendingTimers.has(key)) return;
    const timer = setTimeout(() => {
      pendingTimers.delete(key);
      void runForServer(key).catch((e) => warn('pdns-write run error', e));
    }, DEBOUNCE_MS);
    timer.unref?.();
    pendingTimers.set(key, timer);
  } catch {
    /* never affect the calling route */
  }
}

async function runForServer(key: string): Promise<void> {
  const ids = listSyncIdsForServer(key, listListSyncs(), (cid) => getConnectionById(cid)?.url);
  for (const id of ids) {
    try {
      await runListSync(id, { trigger: 'pdns-write' });
    } catch (e) {
      warn(`list ${id} failed`, e);
    }
  }
}

export async function runListSyncCycle(): Promise<void> {
  if (!acquireLease(OWNER, LEASE_TTL_MS, LEASE_ID)) return; // another process owns the loop
  for (const s of listListSyncs()) {
    try {
      await runListSync(s.id, { trigger: 'cycle' });
    } catch (e) {
      warn(`list ${s.id} failed`, e);
    }
  }
}

let started = false;

export function startListSyncWorker(): void {
  const g = globalThis as unknown as { __cfListSyncStarted?: boolean };
  if (started || g.__cfListSyncStarted) return;
  started = true;
  g.__cfListSyncStarted = true;

  console.log(`[cf-lists] background worker enabled — interval ${INTERVAL_MS}ms, owner ${OWNER}`);

  const tick = async () => {
    try {
      await runListSyncCycle();
    } catch (e) {
      warn('cycle error', e);
    } finally {
      setTimeout(tick, INTERVAL_MS);
    }
  };
  setTimeout(tick, INTERVAL_MS);
}
