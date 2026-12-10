import assert from 'node:assert';
import Database from 'better-sqlite3';

const dash = '-----';
const CERT = `${dash}BEGIN CERTIFICATE${dash}\nZmFrZS1jZXJ0\n${dash}END CERTIFICATE${dash}`;
const KEY = `${dash}BEGIN PRIVATE KEY${dash}\nZmFrZS1rZXktb25l\n${dash}END PRIVATE KEY${dash}`;
const PW = 'invented-pass-12345';

async function main() {
  const { canFlushZone } = await import('../../src/lib/resolver-flush/zone-access');
  const { parseTargetBody } = await import('../../src/lib/resolver-flush/route-input');
  const s = await import('../../src/lib/resolver-flush/store');

  const ctx = (role: string, groupSlugs: string[]) =>
    ({ userId: 'u1', username: 'u', role, groupSlugs }) as Parameters<typeof canFlushZone>[0];

  assert.strictEqual(canFlushZone(ctx('Customer', ['acme']), 'acme'), true, 'Customer in own group');
  assert.strictEqual(canFlushZone(ctx('User', ['acme']), 'acme'), false, 'User is read-only');
  assert.strictEqual(canFlushZone(ctx('Customer', ['other']), 'acme'), false, 'Customer of another group');
  assert.strictEqual(canFlushZone(ctx('Administrator', []), 'acme'), true, 'Administrator');
  assert.strictEqual(canFlushZone(ctx('Administrator', []), null), true, 'Administrator, uncached zone');
  assert.strictEqual(canFlushZone(ctx('Customer', ['acme']), null), false, 'scoped role, uncached zone');
  assert.strictEqual(canFlushZone(null, 'acme'), false, 'no context');

  // Body parsing
  assert.ok('error' in parseTargetBody(null));
  assert.ok('error' in parseTargetBody({ kind: 'http' }), 'name required');
  assert.ok('error' in parseTargetBody({ name: 'x', enabled: 'yes' }));
  assert.ok('error' in parseTargetBody({ name: 'x', config: 'nope' }));
  const p = parseTargetBody({ name: ' t ', kind: 'http', config: { urlTemplate: 'u' }, secrets: { password: PW } });
  assert.ok(!('error' in p));
  if (!('error' in p)) assert.deepStrictEqual(p.flat, { urlTemplate: 'u', password: PW });

  // List response (as the GET route builds it) never carries secrets.
  const db = new Database(':memory:');
  s.initResolverFlushSchema(db);
  s.createFlushTarget({
    name: 'u1', kind: 'unbound',
    config: { host: 'ns1.example.com', port: 8953, serverCert: CERT },
    secrets: { clientCert: CERT, clientKey: KEY },
  }, db);
  s.createFlushTarget({
    name: 'h1', kind: 'http',
    config: { urlTemplate: 'https://x.example.com/{zone}', method: 'GET', username: 'svc' },
    secrets: { password: PW },
  }, db);
  const body = JSON.stringify(s.listFlushTargets(db));
  assert.ok(!body.includes('PRIVATE KEY'), 'no private key in list response');
  assert.ok(!body.includes(PW), 'no password in list response');
  assert.ok(body.includes('"hasPassword":true'));

  console.log('resolver-flush routes-guard: ok');
}
main().catch((e) => { console.error(e); process.exit(1); });
