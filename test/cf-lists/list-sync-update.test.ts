import assert from 'node:assert';
import { decideListSyncUpdate } from '@/lib/cf-lists/input';
import type { ListSync } from '@/lib/cf-lists/store';

const base = {
  id: 'ls1', connectionId: 'conn-a', mode: 'auto',
  rule: { ips: ['192.0.2.1', '198.51.100.2'], subnet: '203.0.113.0/24', wwwApex: true },
} as unknown as ListSync;
const simulate = { ...base, mode: 'simulate' } as ListSync;
const sameRuleReordered = { ips: ['198.51.100.2', '192.0.2.1'], subnet: '203.0.113.0/24', wwwApex: true };

// rule change -> simulate
let r = decideListSyncUpdate(base, {}, { rule: { ...base.rule, ips: ['192.0.2.9'] } });
assert.strictEqual(r.error, undefined);
assert.strictEqual(r.patch.mode, 'simulate');

// connection change -> simulate
r = decideListSyncUpdate(base, {}, { connectionId: 'conn-b' });
assert.strictEqual(r.patch.mode, 'simulate');

// rule/connection change with auto requested: simulate, no cronStopped demanded
r = decideListSyncUpdate(simulate, { mode: 'auto' }, { connectionId: 'conn-b' });
assert.strictEqual(r.error, undefined);
assert.strictEqual(r.patch.mode, 'simulate');

// auto without cronStopped -> error; with -> auto
r = decideListSyncUpdate(simulate, { mode: 'auto' }, {});
assert.ok(r.error && /cronStopped/.test(r.error));
r = decideListSyncUpdate(simulate, { mode: 'auto', cronStopped: true }, {});
assert.strictEqual(r.error, undefined);
assert.strictEqual(r.patch.mode, 'auto');

// already-auto list stays auto without cronStopped
r = decideListSyncUpdate(base, { mode: 'auto' }, {});
assert.strictEqual(r.error, undefined);
assert.strictEqual(r.patch.mode, 'auto');

// reordered-but-equal ips is not a rule change
r = decideListSyncUpdate(base, { mode: 'auto' }, { rule: sameRuleReordered, connectionId: 'conn-a' });
assert.strictEqual(r.error, undefined);
assert.strictEqual(r.patch.mode, 'auto');

// thresholds: invalid -> error, valid -> patch, absent -> untouched
assert.ok(decideListSyncUpdate(base, { maxChangePct: 0 }, {}).error);
assert.ok(decideListSyncUpdate(base, { maxRemovals: -1 }, {}).error);
r = decideListSyncUpdate(base, { maxRemovals: 0, maxChangePct: 50 }, {});
assert.deepStrictEqual([r.patch.maxRemovals, r.patch.maxChangePct], [0, 50]);
assert.deepStrictEqual(Object.keys(decideListSyncUpdate(base, {}, {}).patch), []);
console.log('list-sync-update ok');
