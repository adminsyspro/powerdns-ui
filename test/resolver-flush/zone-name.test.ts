import assert from 'node:assert';
import { normalizeZoneName, toPdnsZoneId } from '@/lib/resolver-flush/zone-name';

assert.strictEqual(normalizeZoneName('Example.COM.'), 'example.com');
assert.strictEqual(normalizeZoneName('0=2F25.2.0.192.in-addr.arpa.'), '0/25.2.0.192.in-addr.arpa');
assert.strictEqual(normalizeZoneName('xn--bcher-kva.example'), 'xn--bcher-kva.example');
assert.strictEqual(normalizeZoneName('_dmarc.example.com'), '_dmarc.example.com');
assert.strictEqual(normalizeZoneName('=5Fdmarc.Example.'), '_dmarc.example');
assert.strictEqual(normalizeZoneName('=5fmsdcs.corp.example.'), '_msdcs.corp.example');
assert.strictEqual(toPdnsZoneId('_dmarc.example'), '=5Fdmarc.example.');
assert.strictEqual(toPdnsZoneId('0/25.2.0.192.in-addr.arpa'), '0=2F25.2.0.192.in-addr.arpa.');
assert.strictEqual(toPdnsZoneId('example.com'), 'example.com.');
for (const x of ['_dmarc.example', '0/25.2.0.192.in-addr.arpa', '_msdcs.corp.example', 'a-b.example.com']) {
  assert.strictEqual(normalizeZoneName(toPdnsZoneId(x)), x, x);
}
for (const h of ['a=3Bb.example', 'a=0Ab.example', 'a=24(x).example', '=00.example', 'a=20b.example']) {
  assert.strictEqual(normalizeZoneName(h), null, h);
}

const bad = ['', '.', 'a b.example', 'a;b.example', '$(x).example', 'a\nb.example', 'bücher.example',
  'a'.repeat(64) + '.example', ('a'.repeat(62) + '.').repeat(4) + 'aa', 'a..b'];
assert.strictEqual(bad[8].length, 254);
for (const b of bad) assert.strictEqual(normalizeZoneName(b), null, JSON.stringify(b));

console.log('ALL PASSED');
