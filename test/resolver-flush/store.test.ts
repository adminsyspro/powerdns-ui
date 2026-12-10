import assert from 'node:assert';
import Database from 'better-sqlite3';

// Fake PEM-looking fixtures built at runtime (no real key material).
const dash = '-----';
const CERT = `${dash}BEGIN CERTIFICATE${dash}\nZmFrZS1jZXJ0\n${dash}END CERTIFICATE${dash}`;
const CERT2 = `${dash}BEGIN CERTIFICATE${dash}\nZmFrZS1jZXJ0LTI=\n${dash}END CERTIFICATE${dash}`;
const KEY = `${dash}BEGIN PRIVATE KEY${dash}\nZmFrZS1rZXktb25l\n${dash}END PRIVATE KEY${dash}`;
const KEY2 = `${dash}BEGIN EC PRIVATE KEY${dash}\nZmFrZS1rZXktdHdv\n${dash}END EC PRIVATE KEY${dash}`;
const PW = 'invented-pass-12345';

async function main() {
  const s = await import('../../src/lib/resolver-flush/store');
  const db = new Database(':memory:');
  s.initResolverFlushSchema(db);
  s.initResolverFlushSchema(db); // idempotent

  const ub = s.createFlushTarget({
    name: 'unbound-1', kind: 'unbound',
    config: { host: 'ns1.example.com', port: 8953, serverCert: CERT },
    secrets: { clientCert: CERT2, clientKey: KEY },
  }, db);
  assert.strictEqual(ub.kind, 'unbound');
  assert.strictEqual(ub.enabled, true);
  assert.strictEqual(ub.autoFlush, true);
  assert.strictEqual(ub.hasClientCert, true);
  assert.strictEqual(ub.hasClientKey, true);
  assert.strictEqual(ub.hasPassword, false);
  assert.strictEqual(ub.lastTestAt, null);

  const ht = s.createFlushTarget({
    name: 'http-1', kind: 'http', autoFlush: false,
    config: { urlTemplate: 'https://flush.example.com/{zone}', method: 'POST', username: 'svc' },
    secrets: { password: PW },
  }, db);
  assert.strictEqual(ht.hasPassword, true);
  assert.strictEqual(ht.hasClientKey, false);
  assert.strictEqual(ht.autoFlush, false);

  // no secret leakage
  const listed = JSON.stringify(s.listFlushTargets(db));
  assert.ok(!listed.includes('BEGIN PRIVATE KEY'));
  assert.ok(!listed.includes('BEGIN EC PRIVATE KEY'));
  assert.ok(!listed.includes(PW));
  assert.ok(!JSON.stringify(s.getFlushTarget(ub.id, db)).includes('PRIVATE KEY'));
  assert.strictEqual(s.listFlushTargets(db).length, 2);

  // raw column is encrypted
  const raw = (db.prepare('SELECT secrets FROM resolver_flush_targets WHERE id = ?').get(ub.id) as { secrets: string }).secrets;
  assert.ok(!raw.includes('PRIVATE KEY') && !raw.includes('ZmFrZS1rZXktb25l'));
  const rawHttp = (db.prepare('SELECT secrets FROM resolver_flush_targets WHERE id = ?').get(ht.id) as { secrets: string }).secrets;
  assert.ok(!rawHttp.includes(PW));

  // active listing
  const dis = s.createFlushTarget({
    name: 'disabled', kind: 'http', enabled: false,
    config: { urlTemplate: 'https://off.example.com/{zone}', method: 'GET' }, secrets: {},
  }, db);
  const auto = s.listActiveFlushTargetsWithSecrets({ autoOnly: true }, db);
  assert.deepStrictEqual(auto.map((t) => t.id), [ub.id]);
  assert.strictEqual((auto[0].secrets as { clientKey: string }).clientKey, KEY);
  const all = s.listActiveFlushTargetsWithSecrets({ autoOnly: false }, db);
  assert.deepStrictEqual(all.map((t) => t.id).sort(), [ub.id, ht.id].sort());
  assert.ok(!all.some((t) => t.id === dis.id));
  assert.strictEqual((all.find((t) => t.id === ht.id)!.secrets as { password: string }).password, PW);

  // update keeps / replaces secrets
  s.updateFlushTarget(ub.id, { secrets: { clientKey: '' } }, db);
  let full = s.listActiveFlushTargetsWithSecrets({ autoOnly: false }, db).find((t) => t.id === ub.id)!;
  assert.strictEqual((full.secrets as { clientKey: string }).clientKey, KEY);
  assert.strictEqual((full.secrets as { clientCert: string }).clientCert, CERT2);
  s.updateFlushTarget(ub.id, { secrets: { clientKey: KEY2 }, name: 'renamed' }, db);
  full = s.listActiveFlushTargetsWithSecrets({ autoOnly: false }, db).find((t) => t.id === ub.id)!;
  assert.strictEqual((full.secrets as { clientKey: string }).clientKey, KEY2);
  assert.strictEqual(full.name, 'renamed');
  assert.strictEqual(s.updateFlushTarget('nope', { name: 'x' }, db), undefined);

  // undecryptable secrets -> empty, no throw
  db.prepare('UPDATE resolver_flush_targets SET secrets = ? WHERE id = ?').run('not-encrypted-garbage', ub.id);
  const broken = s.listActiveFlushTargetsWithSecrets({ autoOnly: false }, db).find((t) => t.id === ub.id)!;
  assert.deepStrictEqual(broken.secrets, {});
  assert.strictEqual(broken.hasClientKey, false);

  // test result
  s.recordTestResult(ht.id, { ok: false, message: 'boom' }, db);
  const t = s.getFlushTarget(ht.id, db)!;
  assert.strictEqual(t.lastTestOk, false);
  assert.strictEqual(t.lastTestMsg, 'boom');
  assert.ok(typeof t.lastTestAt === 'number');
  s.recordTestResult(ht.id, { ok: true, message: 'ok' }, db);
  assert.strictEqual(s.getFlushTarget(ht.id, db)!.lastTestOk, true);

  // delete
  s.deleteFlushTarget(ht.id, db);
  assert.strictEqual(s.getFlushTarget(ht.id, db), undefined);

  // sanitize
  const req = { requireSecrets: true };
  const good = s.sanitizeTargetInput('unbound', { host: 'ns.example.com', serverCert: CERT, clientCert: CERT2, clientKey: KEY }, req);
  assert.strictEqual(good.error, undefined);
  assert.strictEqual((good.config as { port: number }).port, 8953);
  assert.ok(s.sanitizeTargetInput('unbound', { host: 'h', port: 70000, serverCert: CERT, clientCert: CERT2, clientKey: KEY }, req).error);
  assert.ok(s.sanitizeTargetInput('unbound', { host: 'h', port: 1.5, serverCert: CERT, clientCert: CERT2, clientKey: KEY }, req).error);
  assert.ok(s.sanitizeTargetInput('unbound', { host: '', serverCert: CERT, clientCert: CERT2, clientKey: KEY }, req).error);
  const badKey = s.sanitizeTargetInput('unbound', { host: 'h', serverCert: CERT, clientCert: CERT2, clientKey: 'secret-not-pem' }, req);
  assert.ok(badKey.error && !badKey.error.includes('secret-not-pem'));
  assert.ok(s.sanitizeTargetInput('unbound', { host: 'h', serverCert: 'nope', clientCert: CERT2, clientKey: KEY }, req).error);
  assert.ok(s.sanitizeTargetInput('unbound', { host: 'h', serverCert: CERT }, req).error, 'secrets required on create');
  assert.strictEqual(s.sanitizeTargetInput('unbound', { host: 'h', serverCert: CERT }, { requireSecrets: false }).error, undefined);
  assert.ok(s.sanitizeTargetInput('http', { urlTemplate: 'https://x.example.com/flush', method: 'GET' }, req).error);
  assert.ok(s.sanitizeTargetInput('http', { urlTemplate: 'https://x.example.com/{zone}', method: 'PUT' }, req).error);
  assert.ok(s.sanitizeTargetInput('http', { urlTemplate: 'https://x.example.com/{zone}', method: 'GET', caCert: 'junk' }, req).error);
  const h = s.sanitizeTargetInput('http', { urlTemplate: 'https://x.example.com/{zone}', username: 'u', password: PW }, req);
  assert.strictEqual(h.error, undefined);
  assert.strictEqual((h.config as { method: string }).method, 'GET');
  assert.strictEqual((h.secrets as { password: string }).password, PW);
  assert.ok(s.sanitizeTargetInput('ftp', {}, req).error);
  assert.ok(s.sanitizeTargetInput('http', null, req).error);

  const gt = s.createFlushTarget({
    name: 'gt', kind: 'unbound', config: { host: 'ns9.example.com', port: 8953, serverCert: CERT },
    secrets: { clientCert: CERT2, clientKey: KEY },
  }, db);
  const fullGt = s.getFlushTargetWithSecrets(gt.id, db)!;
  assert.strictEqual((fullGt.secrets as { clientKey: string }).clientKey, KEY);
  s.updateFlushTarget(gt.id, { enabled: false }, db);
  assert.ok(s.getFlushTargetWithSecrets(gt.id, db), 'disabled target is still returned');
  assert.strictEqual(s.getFlushTargetWithSecrets('missing', db), undefined);

  console.log('resolver-flush store: ok');
}
main().catch((e) => { console.error(e); process.exit(1); });
