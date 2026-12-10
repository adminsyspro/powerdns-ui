import { notifyPdnsWrite } from '@/lib/cf-lists/worker';
import { scheduleResolverFlush } from '@/lib/resolver-flush/flush';

interface ZoneWriteHooks {
  notify(serverUrl: string): void;
  schedule(zone: string): void;
}

const defaultHooks: ZoneWriteHooks = {
  notify: (serverUrl) => notifyPdnsWrite(serverUrl),
  schedule: (zone) => scheduleResolverFlush(zone),
};

/**
 * Single hook after every successful PowerDNS write. Synchronous, never throws.
 * Notifies the list-sync worker, then schedules a resolver cache flush when a
 * zone is known. `hooks` is for tests.
 */
export function afterZoneWrite(
  w: { serverUrl: string; zone: string | null | undefined },
  hooks: ZoneWriteHooks = defaultHooks,
): void {
  try { hooks.notify(w.serverUrl); } catch { /* never affect the calling route */ }
  try {
    if (typeof w.zone === 'string' && w.zone) hooks.schedule(w.zone);
  } catch { /* never affect the calling route */ }
}
