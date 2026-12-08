import type Database from 'better-sqlite3';
import { getDb } from '@/lib/cache/db';

/**
 * Background list-sync settings, edited from the Lists tab and stored in
 * app_settings. Read by the worker on every tick, so changes apply without a
 * restart. Manual actions (simulate / apply / rollback) ignore `enabled`.
 */
export interface ListSyncSettings {
  // false = no automatic cycle and no immediate run after PowerDNS writes.
  enabled: boolean;
  intervalMinutes: number;
}

export const DEFAULT_LIST_SYNC_SETTINGS: ListSyncSettings = { enabled: true, intervalMinutes: 5 };
export const MIN_INTERVAL_MINUTES = 1;
export const MAX_INTERVAL_MINUTES = 1440;

const KEY_ENABLED = 'cf_list_sync_enabled';
const KEY_INTERVAL = 'cf_list_sync_interval_minutes';

function isValidInterval(n: unknown): n is number {
  return typeof n === 'number' && Number.isInteger(n) && n >= MIN_INTERVAL_MINUTES && n <= MAX_INTERVAL_MINUTES;
}

export function getListSyncSettings(db: Database.Database = getDb()): ListSyncSettings {
  const rows = db
    .prepare('SELECT key, value FROM app_settings WHERE key IN (?, ?)')
    .all(KEY_ENABLED, KEY_INTERVAL) as Array<{ key: string; value: string }>;
  const stored = new Map(rows.map((r) => [r.key, r.value]));

  const rawEnabled = stored.get(KEY_ENABLED);
  const enabled = rawEnabled === 'true' ? true : rawEnabled === 'false' ? false : DEFAULT_LIST_SYNC_SETTINGS.enabled;

  const rawInterval = Number(stored.get(KEY_INTERVAL));
  const intervalMinutes = isValidInterval(rawInterval) ? rawInterval : DEFAULT_LIST_SYNC_SETTINGS.intervalMinutes;

  return { enabled, intervalMinutes };
}

export function saveListSyncSettings(patch: Partial<ListSyncSettings>, db: Database.Database = getDb()): ListSyncSettings {
  const upsert = db.prepare('INSERT OR REPLACE INTO app_settings (key, value) VALUES (?, ?)');
  db.transaction(() => {
    if (patch.enabled !== undefined) upsert.run(KEY_ENABLED, patch.enabled ? 'true' : 'false');
    if (patch.intervalMinutes !== undefined) upsert.run(KEY_INTERVAL, String(patch.intervalMinutes));
  })();
  return getListSyncSettings(db);
}

/** Validates an untrusted request body. Absent fields are left out of the patch. */
export function parseListSyncSettingsPatch(body: unknown): { value: Partial<ListSyncSettings> } | { error: string } {
  if (body === null || typeof body !== 'object') return { error: 'A JSON object is required' };
  const b = body as Record<string, unknown>;
  const value: Partial<ListSyncSettings> = {};
  if (b.enabled !== undefined) {
    if (typeof b.enabled !== 'boolean') return { error: 'enabled must be true or false' };
    value.enabled = b.enabled;
  }
  if (b.intervalMinutes !== undefined) {
    if (!isValidInterval(b.intervalMinutes)) {
      return { error: `intervalMinutes must be an integer between ${MIN_INTERVAL_MINUTES} and ${MAX_INTERVAL_MINUTES}` };
    }
    value.intervalMinutes = b.intervalMinutes;
  }
  return { value };
}
