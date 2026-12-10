import assert from 'node:assert';
import { parseThresholds, sameRule, sanitizeIps, sanitizePositiveInt, sanitizeRule } from '@/lib/cf-lists/input';

assert.deepStrictEqual(sanitizeIps([' 192.0.2.1 ', '', '198.51.100.2']), ['192.0.2.1', '198.51.100.2']);
assert.deepStrictEqual(sanitizeIps('192.0.2.1, 198.51.100.2  203.0.113.3\n'), ['192.0.2.1', '198.51.100.2', '203.0.113.3']);
assert.deepStrictEqual(sanitizeIps(42), []);

assert.deepStrictEqual(sanitizeRule({ ips: '192.0.2.1', subnet: '  ' }), { ips: ['192.0.2.1'], subnet: undefined, wwwApex: true, skipShadowed: true });
assert.deepStrictEqual(sanitizeRule({ ips: [], subnet: ' 203.0.113.0/24 ', wwwApex: false }), { ips: [], subnet: '203.0.113.0/24', wwwApex: false, skipShadowed: true });
assert.deepStrictEqual(sanitizeRule(null), { ips: [], subnet: undefined, wwwApex: true, skipShadowed: true });

assert.strictEqual(sanitizePositiveInt(5), 5);
assert.strictEqual(sanitizePositiveInt('7'), 7);
assert.strictEqual(sanitizePositiveInt(0), undefined);
assert.strictEqual(sanitizePositiveInt(-3), undefined);
assert.strictEqual(sanitizePositiveInt(1.5), undefined);
assert.strictEqual(sanitizePositiveInt(101, 100), undefined);
assert.strictEqual(sanitizePositiveInt(100, 100), 100);
assert.strictEqual(sanitizePositiveInt(''), undefined);
assert.strictEqual(sanitizePositiveInt(null), undefined);

assert.deepStrictEqual(parseThresholds({}), { value: {} });
assert.deepStrictEqual(parseThresholds({ maxRemovals: null, maxChangePct: '' }), { value: {} });
assert.deepStrictEqual(parseThresholds({ maxRemovals: 0, maxChangePct: 1 }), { value: { maxRemovals: 0, maxChangePct: 1 } });
assert.deepStrictEqual(parseThresholds({ maxRemovals: '5', maxChangePct: '100' }), { value: { maxRemovals: 5, maxChangePct: 100 } });
for (const bad of [-1, 1.5, 'abc', true, {}]) assert.ok(parseThresholds({ maxRemovals: bad }).error, `maxRemovals ${String(bad)}`);
for (const bad of [0, 101, -5, 2.5, 'x', false]) assert.ok(parseThresholds({ maxChangePct: bad }).error, `maxChangePct ${String(bad)}`);
console.log('input ok');

// skipShadowed: defaults to true, false is kept, and it is part of rule equality.
{
  const sr = sanitizeRule, same = sameRule;
  assert.strictEqual(sr({ ips: ['192.0.2.1'] }).skipShadowed, true, 'absent -> true');
  assert.strictEqual(sr({ ips: ['192.0.2.1'], skipShadowed: false }).skipShadowed, false);
  assert.strictEqual(sr({ ips: ['192.0.2.1'], skipShadowed: 'no' }).skipShadowed, true, 'non-boolean -> default');
  const base = { ips: ['192.0.2.1'], wwwApex: true };
  assert.strictEqual(same(base, { ...base, skipShadowed: true }), true, 'absent equals true (lists created before the option)');
  assert.strictEqual(same(base, { ...base, skipShadowed: false }), false, 'turning it off is a rule change');
  console.log('cf-lists input skipShadowed: ALL PASSED');
}
