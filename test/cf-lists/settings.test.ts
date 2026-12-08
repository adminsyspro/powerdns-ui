import assert from 'node:assert';
import Database from 'better-sqlite3';
import {
  DEFAULT_LIST_SYNC_SETTINGS,
  getListSyncSettings,
  parseListSyncSettingsPatch,
  saveListSyncSettings,
} from '../../src/lib/cf-lists/settings';

const db = new Database(':memory:');
db.exec('CREATE TABLE app_settings (key TEXT PRIMARY KEY, value TEXT NOT NULL)');

// Defaults when nothing is stored: enabled, every 5 minutes.
assert.deepStrictEqual(DEFAULT_LIST_SYNC_SETTINGS, { enabled: true, intervalMinutes: 5 });
assert.deepStrictEqual(getListSyncSettings(db), { enabled: true, intervalMinutes: 5 });

// Round trip.
saveListSyncSettings({ enabled: false, intervalMinutes: 15 }, db);
assert.deepStrictEqual(getListSyncSettings(db), { enabled: false, intervalMinutes: 15 });

// Partial save keeps the other value.
saveListSyncSettings({ enabled: true }, db);
assert.deepStrictEqual(getListSyncSettings(db), { enabled: true, intervalMinutes: 15 });

// Corrupt stored values fall back to the defaults instead of throwing.
db.prepare("UPDATE app_settings SET value = 'banana' WHERE key = 'cf_list_sync_interval_minutes'").run();
db.prepare("UPDATE app_settings SET value = 'maybe' WHERE key = 'cf_list_sync_enabled'").run();
assert.deepStrictEqual(getListSyncSettings(db), { enabled: true, intervalMinutes: 5 });

// Patch parsing: absent → omitted, valid → kept, invalid → error.
assert.deepStrictEqual(parseListSyncSettingsPatch({}), { value: {} });
assert.deepStrictEqual(parseListSyncSettingsPatch({ enabled: false, intervalMinutes: 1 }), { value: { enabled: false, intervalMinutes: 1 } });
assert.deepStrictEqual(parseListSyncSettingsPatch({ intervalMinutes: 1440 }), { value: { intervalMinutes: 1440 } });
assert.ok('error' in parseListSyncSettingsPatch({ intervalMinutes: 0 }));
assert.ok('error' in parseListSyncSettingsPatch({ intervalMinutes: 1441 }));
assert.ok('error' in parseListSyncSettingsPatch({ intervalMinutes: 2.5 }));
assert.ok('error' in parseListSyncSettingsPatch({ intervalMinutes: '5' }));
assert.ok('error' in parseListSyncSettingsPatch({ enabled: 'false' }));
assert.ok('error' in parseListSyncSettingsPatch(null));

console.log('cf-lists settings: ALL PASSED');
