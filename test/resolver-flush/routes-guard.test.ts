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

  // buildTargetUpdate
  const { buildTargetUpdate, resolveZoneParam } = await import('../../src/lib/resolver-flush/route-input');
  const storedUb = s.createFlushTarget({
    name: 'ub', kind: 'unbound', config: { host: 'ns2.example.com', port: 8953, serverCert: CERT },
    secrets: { clientCert: CERT, clientKey: KEY },
  }, db);
  const storedHttp = s.createFlushTarget({
    name: 'ht', kind: 'http', config: { urlTemplate: 'https://x.example.com/{zone}', method: 'GET' }, secrets: {},
  }, db);
  let r = buildTargetUpdate(storedUb, { enabled: false });
  assert.strictEqual(r.error, undefined);
  assert.deepStrictEqual(r.patch, { enabled: false });
  r = buildTargetUpdate(storedUb, { autoFlush: false });
  assert.deepStrictEqual(r.patch, { autoFlush: false });
  r = buildTargetUpdate(storedUb, { config: { port: 9000 } });
  assert.strictEqual(r.error, undefined);
  assert.deepStrictEqual(r.patch.config, { host: 'ns2.example.com', port: 9000, serverCert: CERT });
  r = buildTargetUpdate(storedUb, { kind: 'http', config: { urlTemplate: 'https://y.example.com/{zone}' } });
  assert.deepStrictEqual(r.patch.config, { host: 'ns2.example.com', port: 8953, serverCert: CERT }, 'body kind ignored');
  r = buildTargetUpdate(storedHttp, { secrets: { clientKey: KEY, clientCert: CERT, password: PW } });
  assert.deepStrictEqual(r.patch.secrets, { password: PW }, 'unbound secrets dropped on http');
  r = buildTargetUpdate(storedUb, { secrets: { password: PW, clientKey: KEY } });
  assert.deepStrictEqual(r.patch.secrets, { clientKey: KEY }, 'http secret dropped on unbound');
  r = buildTargetUpdate(storedUb, { secrets: { clientKey: '', clientCert: '' } });
  assert.strictEqual(r.patch.secrets, undefined, 'empty secrets not in patch');
  assert.ok(buildTargetUpdate(storedUb, { config: { port: 0 } }).error);
  assert.ok(buildTargetUpdate(storedUb, null).error);

  // zone param resolution (authorization id and flushed name come from one value)
  assert.deepStrictEqual(resolveZoneParam('0%2F25.2.0.192.in-addr.arpa'),
    { name: '0/25.2.0.192.in-addr.arpa', pdnsId: '0=2F25.2.0.192.in-addr.arpa.' });
  assert.strictEqual(resolveZoneParam('0=2F25.2.0.192.in-addr.arpa.')?.pdnsId, '0=2F25.2.0.192.in-addr.arpa.');
  assert.strictEqual(resolveZoneParam('Example.COM.')?.pdnsId, 'example.com.');
  assert.strictEqual(resolveZoneParam('=5Fmsdcs.corp.example.')?.name, '_msdcs.corp.example');
  assert.strictEqual(resolveZoneParam('_msdcs.corp.example')?.pdnsId, '=5Fmsdcs.corp.example.');
  const { coarseFlushMessage } = await import('../../src/lib/resolver-flush/route-input');
  assert.strictEqual(coarseFlushMessage('anything', true), 'ok');
  assert.strictEqual(coarseFlushMessage('timeout after 5000 ms', false), 'timeout');
  assert.strictEqual(coarseFlushMessage('HTTP 503 Service Unavailable: body', false), 'HTTP 503');
  assert.strictEqual(coarseFlushMessage('connect ECONNREFUSED 192.0.2.5:8953', false), 'failed');
  assert.strictEqual(coarseFlushMessage('getaddrinfo ENOTFOUND host.example', false), 'failed');
  assert.strictEqual(coarseFlushMessage('', false), 'failed');
  for (const bad of ['a;b', 'a%0Ab', 'a\nb', '', '%E0%A4%A', '%24(x)']) {
    assert.strictEqual(resolveZoneParam(bad), null, `rejects ${JSON.stringify(bad)}`);
  }
  assert.strictEqual(s.countActiveFlushTargets(db), 4);

  console.log('resolver-flush routes-guard: ok');
}
main().catch((e) => { console.error(e); process.exit(1); });
