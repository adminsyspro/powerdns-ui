import assert from 'node:assert';
import Database from 'better-sqlite3';

async function main() {
  const s = await import('../../src/lib/cf-lists/store');
  const db = new Database(':memory:');
  db.pragma('foreign_keys = OFF'); // as in the app; the integrations table is not created here
  s.initCfListsSchema(db);
  s.initCfListsSchema(db); // idempotent

  const rule = { ips: ['192.0.2.10'], subnet: '198.51.100.0/24', wwwApex: true };

  const integ = 'integration-1';
  const tables = (db.prepare("SELECT name FROM sqlite_master WHERE type='table'").all() as { name: string }[]).map((t) => t.name);
  assert.ok(!tables.includes('cf_waf_accounts'), 'no WAF accounts table');

  // list syncs
  const ls = s.createListSync({ integrationId: integ, connectionId: 'conn-1', listId: 'list-1', listName: 'L1', rule }, db);
  assert.strictEqual(ls.mode, 'simulate');
  assert.strictEqual(ls.status, 'never');
  assert.strictEqual(ls.maxRemovals, 20);
  assert.strictEqual(ls.maxChangePct, 10);
  assert.deepStrictEqual(ls.rule, rule);
  assert.deepStrictEqual(s.getListSync(ls.id, db)!.rule, rule);
  assert.throws(() => s.createListSync({ integrationId: integ, connectionId: 'c', listId: 'list-1', listName: 'dup', rule }, db));
  const up = s.updateListSync(ls.id, { mode: 'auto', maxRemovals: 5, rule: { ips: [], wwwApex: false } }, db)!;
  assert.strictEqual(up.mode, 'auto');
  assert.strictEqual(up.maxRemovals, 5);
  assert.deepStrictEqual(up.rule, { ips: [], wwwApex: false });
  assert.strictEqual(up.maxChangePct, 10);

  // state
  assert.strictEqual(s.setListState(ls.id, { status: 'in-sync', statusMessage: null, itemCount: 3, lastRunAt: 100 }, db), 'never');
  const pd = { toAdd: ['a.example.com'], toRemove: ['b.example.com'], reason: 'r', computedAt: 5 };
  assert.strictEqual(s.setListState(ls.id, { status: 'pending', statusMessage: 'm', pendingDiff: pd, lastRunAt: 101 }, db), 'in-sync');
  let cur = s.getListSync(ls.id, db)!;
  assert.deepStrictEqual(cur.pendingDiff, pd);
  assert.strictEqual(cur.itemCount, 3, 'itemCount kept when omitted');
  assert.strictEqual(cur.lastRunAt, 101);
  s.setListState(ls.id, { status: 'in-sync', statusMessage: null, pendingDiff: null, lastRunAt: 102 }, db);
  cur = s.getListSync(ls.id, db)!;
  assert.strictEqual(cur.pendingDiff, null);

  // runs
  const base = { listSyncId: ls.id, trigger: 'cycle' as const, actorName: 'system', actorId: null, added: [], removed: [], backup: null, error: null };
  for (let i = 0; i < 205; i++) s.insertRun({ ...base, outcome: 'noop' }, db);
  for (let i = 0; i < 203; i++) s.insertRun({ ...base, outcome: 'simulated' }, db);
  for (let i = 0; i < 202; i++) s.insertRun({ ...base, outcome: 'failed', error: 'e' }, db);
  const applied = s.insertRun({ ...base, outcome: 'applied', added: ['x.example.com'], backup: ['old.example.com'] }, db);
  const runs = s.listRuns(ls.id, 1000, db);
  assert.strictEqual(runs.filter((r) => r.outcome === 'noop').length, 200);
  assert.strictEqual(runs.filter((r) => r.outcome === 'simulated').length, 200, 'simulated capped per outcome');
  assert.strictEqual(runs.filter((r) => r.outcome === 'failed').length, 202, 'failed kept forever');
  assert.strictEqual(runs.filter((r) => r.outcome === 'applied').length, 1);
  assert.strictEqual(s.listRuns(ls.id, undefined, db).length, 50);
  assert.deepStrictEqual(s.lastAppliedRun(ls.id, db)!.backup, ['old.example.com']);
  assert.strictEqual(s.lastAppliedRun(ls.id, db)!.id, applied.id);
  // updateRunOutcome: journal written before the write, finalised after.
  const pre = s.insertRun({ ...base, outcome: 'failed', error: 'interrupted', backup: ['pre.example.com'] }, db);
  assert.strictEqual(s.lastAppliedRun(ls.id, db)!.id, applied.id, 'an unfinished run is not a rollback target');
  s.updateRunOutcome(pre.id, 'applied', null, db);
  const fin = s.listRuns(ls.id, 1, db)[0];
  assert.strictEqual(fin.id, pre.id);
  assert.strictEqual(fin.outcome, 'applied');
  assert.strictEqual(fin.error, null);
  assert.deepStrictEqual(s.lastAppliedRun(ls.id, db)!.backup, ['pre.example.com']);

  // deletion (explicit, FK pragma is off)
  const ls2 = s.createListSync({ integrationId: integ, connectionId: 'c', listId: 'list-2', listName: 'L2', rule }, db);
  s.insertRun({ ...base, listSyncId: ls2.id, outcome: 'failed', error: 'e' }, db);
  s.deleteListSync(ls2.id, db);
  assert.strictEqual(s.getListSync(ls2.id, db), undefined);
  assert.strictEqual(s.listRuns(ls2.id, 10, db).length, 0);

  // one list id has a single writer, even across integrations
  assert.throws(() => s.createListSync({ integrationId: 'integration-2', connectionId: 'c', listId: 'list-1', listName: 'dup', rule }, db));

  // deleteListSyncsForIntegration removes only that integration's syncs and runs
  const o1 = s.createListSync({ integrationId: 'integration-2', connectionId: 'c', listId: 'o1', listName: 'O1', rule }, db);
  s.insertRun({ ...base, listSyncId: o1.id, outcome: 'failed', error: 'e' }, db);
  s.deleteListSyncsForIntegration(integ, db);
  assert.strictEqual(s.listListSyncs(db).length, 1);
  assert.strictEqual(s.listListSyncs(db)[0].id, o1.id);
  assert.strictEqual(s.listRuns(ls.id, 10, db).length, 0);
  assert.strictEqual(s.listRuns(o1.id, 10, db).length, 1);
  assert.strictEqual((db.prepare('SELECT COUNT(*) c FROM cf_list_runs').get() as { c: number }).c, 1);
  s.deleteListSyncsForIntegration('integration-2', db);
  assert.strictEqual(s.listListSyncs(db).length, 0);
  assert.strictEqual((db.prepare('SELECT COUNT(*) c FROM cf_list_runs').get() as { c: number }).c, 0);

  // sibling isolation
  const l1 = s.createListSync({ integrationId: integ, connectionId: 'c', listId: 'x1', listName: 'X1', rule }, db);
  const l2 = s.createListSync({ integrationId: integ, connectionId: 'c', listId: 'x2', listName: 'X2', rule }, db);
  for (let i = 0; i < 3; i++) s.insertRun({ ...base, listSyncId: l2.id, outcome: 'noop' }, db);
  for (let i = 0; i < 205; i++) s.insertRun({ ...base, listSyncId: l1.id, outcome: 'noop' }, db);
  assert.strictEqual(s.listRuns(l2.id, 1000, db).length, 3, 'pruning leaves other list alone');
  s.deleteListSync(l1.id, db);
  assert.strictEqual(s.listRuns(l2.id, 1000, db).length, 3, 'delete leaves sibling runs');
  assert.ok(s.getListSync(l2.id, db));

  // corrupt JSON columns must not break listings
  db.prepare("UPDATE cf_list_syncs SET rule='{bad', pending_diff='{bad' WHERE id=?").run(l2.id);
  const ar = s.insertRun({ ...base, listSyncId: l2.id, outcome: 'applied', backup: ['b.example.com'] }, db);
  db.prepare("UPDATE cf_list_runs SET added='{bad', removed='nope', backup='[oops' WHERE id=?").run(ar.id);
  const bad = s.listListSyncs(db).find((x) => x.id === l2.id)!;
  assert.deepStrictEqual(bad.rule, { ips: [], wwwApex: true });
  assert.strictEqual(bad.pendingDiff, null);
  const badRun = s.listRuns(l2.id, 10, db).find((r) => r.id === ar.id)!;
  assert.deepStrictEqual(badRun.added, []);
  assert.deepStrictEqual(badRun.removed, []);
  assert.strictEqual(badRun.backup, null);
  assert.doesNotThrow(() => s.lastAppliedRun(l2.id, db));

  console.log('cf-lists store tests passed');
}
main().catch((e) => { console.error(e); process.exit(1); });
