import assert from 'node:assert';
import { normalizeZoneName } from '@/lib/resolver-flush/zone-name';

assert.strictEqual(normalizeZoneName('Example.COM.'), 'example.com');
assert.strictEqual(normalizeZoneName('0=2F25.2.0.192.in-addr.arpa.'), '0/25.2.0.192.in-addr.arpa');
assert.strictEqual(normalizeZoneName('xn--bcher-kva.example'), 'xn--bcher-kva.example');
assert.strictEqual(normalizeZoneName('_dmarc.example.com'), '_dmarc.example.com');

const bad = ['', '.', 'a b.example', 'a;b.example', '$(x).example', 'a\nb.example', 'bücher.example',
  'a'.repeat(64) + '.example', ('a'.repeat(62) + '.').repeat(4) + 'aa', 'a..b'];
assert.strictEqual(bad[8].length, 254);
for (const b of bad) assert.strictEqual(normalizeZoneName(b), null, JSON.stringify(b));

console.log('ALL PASSED');
