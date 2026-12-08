import assert from 'node:assert';
import { sanitizeIps, sanitizePositiveInt, sanitizeRule } from '@/lib/cf-lists/input';

assert.deepStrictEqual(sanitizeIps([' 192.0.2.1 ', '', '198.51.100.2']), ['192.0.2.1', '198.51.100.2']);
assert.deepStrictEqual(sanitizeIps('192.0.2.1, 198.51.100.2  203.0.113.3\n'), ['192.0.2.1', '198.51.100.2', '203.0.113.3']);
assert.deepStrictEqual(sanitizeIps(42), []);

assert.deepStrictEqual(sanitizeRule({ ips: '192.0.2.1', subnet: '  ' }), { ips: ['192.0.2.1'], subnet: undefined, wwwApex: true });
assert.deepStrictEqual(sanitizeRule({ ips: [], subnet: ' 203.0.113.0/24 ', wwwApex: false }), { ips: [], subnet: '203.0.113.0/24', wwwApex: false });
assert.deepStrictEqual(sanitizeRule(null), { ips: [], subnet: undefined, wwwApex: true });

assert.strictEqual(sanitizePositiveInt(5), 5);
assert.strictEqual(sanitizePositiveInt('7'), 7);
assert.strictEqual(sanitizePositiveInt(0), undefined);
assert.strictEqual(sanitizePositiveInt(-3), undefined);
assert.strictEqual(sanitizePositiveInt(1.5), undefined);
assert.strictEqual(sanitizePositiveInt(101, 100), undefined);
assert.strictEqual(sanitizePositiveInt(100, 100), 100);
assert.strictEqual(sanitizePositiveInt(''), undefined);
assert.strictEqual(sanitizePositiveInt(null), undefined);
console.log('input ok');
