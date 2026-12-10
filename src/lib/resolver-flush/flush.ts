import { logActivity } from '@/lib/activity/log';
import { httpFlush } from './http-target';
import { unboundFlush } from './unbound-target';
import { normalizeZoneName } from './zone-name';
import { listActiveFlushTargetsWithSecrets, type FlushTargetFull } from './store';
import type { FlushResult, HttpConfig, HttpSecrets, UnboundConfig, UnboundSecrets } from './types';

export const FLUSH_DEBOUNCE_MS = 2000;
export const FLUSH_RETRY_MS = 10000;

export interface TargetFlushResult { targetId: string; targetName: string; ok: boolean; message: string }

export interface FlushDeps {
  targets(opts: { autoOnly: boolean }): FlushTargetFull[];
  /** Dispatches on kind (unbound / http). */
  flushOne(t: FlushTargetFull, zone: string): Promise<FlushResult>;
  log(entry: Parameters<typeof logActivity>[0]): void;
  setTimer(fn: () => void, ms: number): unknown;
}

const MISCONFIGURED: FlushResult = { ok: false, message: 'target misconfigured' };

const warn = (msg: string) => console.warn(`[resolver-flush] ${msg}`);

/** True when the target has everything its client needs (no client call otherwise). */
export function isTargetComplete(t: Pick<FlushTargetFull, 'kind' | 'config' | 'secrets'>): boolean {
  if (t.kind === 'unbound') {
    const cfg = (t.config ?? {}) as Partial<UnboundConfig>;
    const secrets = (t.secrets ?? {}) as Partial<UnboundSecrets>;
    return !!(cfg.host && cfg.serverCert && secrets.clientCert && secrets.clientKey);
  }
  if (t.kind === 'http') return !!((t.config ?? {}) as Partial<HttpConfig>).urlTemplate;
  return false;
}

export const TARGET_MISCONFIGURED_MESSAGE = MISCONFIGURED.message;

/** Never throws: missing config or secrets fail without calling a client. */
async function defaultFlushOne(t: FlushTargetFull, zone: string): Promise<FlushResult> {
  try {
    if (!isTargetComplete(t)) return { ...MISCONFIGURED };
    if (t.kind === 'unbound') {
      const cfg = (t.config ?? {}) as Partial<UnboundConfig>;
      const secrets = (t.secrets ?? {}) as Partial<UnboundSecrets>;
      return await unboundFlush(cfg as UnboundConfig, secrets as UnboundSecrets, zone);
    }
    if (t.kind === 'http') {
      const cfg = (t.config ?? {}) as Partial<HttpConfig>;
      return await httpFlush(cfg as HttpConfig, (t.secrets ?? {}) as HttpSecrets, zone);
    }
    return { ...MISCONFIGURED };
  } catch {
    return { ok: false, message: 'flush failed' };
  }
}

export function defaultFlushDeps(): FlushDeps {
  return {
    targets: (opts) => listActiveFlushTargetsWithSecrets(opts),
    flushOne: defaultFlushOne,
    log: (entry) => logActivity(entry),
    setTimer: (fn, ms) => {
      const timer = setTimeout(fn, ms);
      timer.unref?.();
      return timer;
    },
  };
}

function readTargets(deps: FlushDeps, opts: { autoOnly: boolean }): FlushTargetFull[] {
  try {
    return deps.targets(opts);
  } catch (e) {
    warn(`cannot read flush targets: ${e instanceof Error ? e.message : e}`);
    return [];
  }
}

/** All targets in parallel; never rejects (each client enforces its own deadline). */
async function flushTargets(targets: FlushTargetFull[], zone: string, deps: FlushDeps): Promise<TargetFlushResult[]> {
  return Promise.all(targets.map(async (t): Promise<TargetFlushResult> => {
    let r: FlushResult;
    try {
      r = await deps.flushOne(t, zone);
    } catch {
      r = { ok: false, message: 'flush failed' };
    }
    return { targetId: t.id, targetName: t.name, ok: r.ok === true, message: String(r.message ?? '') };
  }));
}

/** `zone` must already be normalized (normalizeZoneName). */
export async function flushZoneOnTargets(
  zone: string, opts: { autoOnly: boolean }, deps: FlushDeps = defaultFlushDeps(),
): Promise<TargetFlushResult[]> {
  return flushTargets(readTargets(deps, opts), zone, deps);
}

// On globalThis: the instrumentation and route bundles load separate module
// instances; the per-zone timers must be shared.
const pendingTimers: Map<string, unknown> = ((globalThis as {
  __resolverFlushTimers?: Map<string, unknown>;
}).__resolverFlushTimers ??= new Map());

async function runScheduledFlush(zone: string, deps: FlushDeps): Promise<void> {
  const first = await flushZoneOnTargets(zone, { autoOnly: true }, deps);
  const failedIds = new Set(first.filter((r) => !r.ok).map((r) => r.targetId));
  if (failedIds.size === 0) return;

  await new Promise<void>((resolve) => { deps.setTimer(resolve, FLUSH_RETRY_MS); });

  // Re-read: retry only failed targets that are still active (and with fresh config).
  const retryTargets = readTargets(deps, { autoOnly: true }).filter((t) => failedIds.has(t.id));
  const stillFailed = (await flushTargets(retryTargets, zone, deps)).filter((r) => !r.ok);
  if (stillFailed.length === 0) return;

  const details = `Resolver cache flush failed: ${stillFailed.map((r) => `${r.targetName}: ${r.message}`).join('; ')}`;
  warn(`${zone}: ${details}`);
  deps.log({
    actorId: null, actorName: 'system',
    action: 'sync', resourceType: 'zone',
    resourceId: zone, resourceName: zone, details,
  });
}

/**
 * Called after a PowerDNS write. Synchronous, never throws.
 * One timer per zone, armed by the first write and not restarted by later
 * ones; the entry is cleared when the flush starts, so a write during a
 * flush arms a new timer.
 */
export function scheduleResolverFlush(zoneRaw: string, deps?: FlushDeps): void {
  try {
    const zone = normalizeZoneName(zoneRaw);
    if (!zone) {
      warn(`ignoring invalid zone name ${JSON.stringify(String(zoneRaw).slice(0, 80))}`);
      return;
    }
    if (pendingTimers.has(zone)) return;
    const d = deps ?? defaultFlushDeps();
    pendingTimers.set(zone, true); // reserve before arming, in case setTimer runs fn synchronously
    const timer = d.setTimer(() => {
      pendingTimers.delete(zone);
      void runScheduledFlush(zone, d).catch((e) => warn(`flush error: ${e instanceof Error ? e.message : e}`));
    }, FLUSH_DEBOUNCE_MS);
    if (pendingTimers.has(zone)) pendingTimers.set(zone, timer);
  } catch {
    /* never affect the calling route */
  }
}
