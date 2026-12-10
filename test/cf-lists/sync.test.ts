import assert from 'node:assert';
import Database from 'better-sqlite3';
import type { SearchRecord } from '../../src/lib/cf-lists/types';

const TOKEN = 'tok-secret';
const ACCOUNT_ID = 'acct-test-1';
const LIST_ID = 'list-test-1';
const IP = '192.0.2.10';
const OTHER_IP = '198.51.100.7';

const ACTIVITY_DDL = `
  CREATE TABLE activity_log (
    id            TEXT PRIMARY KEY,
    ts            INTEGER NOT NULL DEFAULT (unixepoch()),
    actor_id      TEXT,
    actor_name    TEXT NOT NULL,
    actor_ip      TEXT,
    action        TEXT NOT NULL,
    resource_type TEXT NOT NULL,
    resource_id   TEXT,
    resource_name TEXT,
    details       TEXT
  );`;

const names = (n: number, prefix = 'h') =>
  Array.from({ length: n }, (_, i) => `${prefix}${String(i).padStart(3, '0')}.example.org`);

async function main() {
  const store = await import('../../src/lib/cf-lists/store');
  const sync = await import('../../src/lib/cf-lists/sync');

  interface Call { op: 'get' | 'delete' | 'add'; token: string; accountId: string; listId: string; arg?: string[] }

  /** Fresh DB, account, list, fake PDNS (mutable array) and fake Cloudflare (Map id -> hostname). */
  function setup(o: { initial: string[]; desired: string[]; mode?: 'simulate' | 'auto' }) {
    const db = new Database(':memory:');
    db.pragma('foreign_keys = OFF'); // as in the app; the integrations table is not created here
    store.initCfListsSchema(db);
    db.exec(ACTIVITY_DDL);
    const integrationId = 'integration-1';
    // Fake Cloudflare integration credentials, resolved through SyncDeps.
    const creds = new Map<string, { token: string; accountId: string }>([[integrationId, { token: TOKEN, accountId: ACCOUNT_ID }]]);
    const list = store.createListSync(
      { integrationId, connectionId: 'conn-1', listId: LIST_ID, listName: 'Test list', rule: { ips: [IP], wwwApex: false } },
      db,
    );
    if (o.mode) store.updateListSync(list.id, { mode: o.mode }, db);

    // Fake PDNS: A records for the desired names, plus noise that must be ignored.
    const pdns: { records: SearchRecord[]; fail?: string } = { records: [] };
    const setDesired = (hosts: string[]) => {
      pdns.records = [
        ...hosts.map((h) => ({ name: `${h}.`, type: 'A', content: IP, disabled: false })),
        { name: 'noise.example.org.', type: 'TXT', content: IP, disabled: false },
        { name: 'other.example.org.', type: 'A', content: OTHER_IP, disabled: false },
      ];
    };
    setDesired(o.desired);
    const searchFn = async (q: string) => {
      await new Promise((r) => setTimeout(r, 1));
      if (pdns.fail) throw new Error(pdns.fail);
      return pdns.records.filter((r) => r.content === q);
    };

    // Fake Cloudflare.
    const cfItems = new Map<string, string>();
    let nextId = 0;
    const addItem = (h: string) => cfItems.set(`item-${nextId++}`, h);
    o.initial.forEach(addItem);
    const calls: Call[] = [];
    const failures: { delete?: string; add?: string; get?: string } = {};
    const cf = {
      getItems: async (token: string, accountId: string, listId: string) => {
        calls.push({ op: 'get', token, accountId, listId });
        await new Promise((r) => setTimeout(r, 1));
        if (failures.get) throw new Error(failures.get);
        return [...cfItems].map(([id, hostname]) => ({ id, hostname }));
      },
      deleteItems: async (token: string, accountId: string, listId: string, ids: string[]) => {
        calls.push({ op: 'delete', token, accountId, listId, arg: [...ids] });
        await new Promise((r) => setTimeout(r, 1));
        if (failures.delete) throw new Error(failures.delete);
        for (const id of ids) {
          assert.ok(cfItems.has(id), `delete of unknown id ${id}`);
          cfItems.delete(id);
        }
      },
      addItems: async (token: string, accountId: string, listId: string, hostnames: string[]) => {
        calls.push({ op: 'add', token, accountId, listId, arg: [...hostnames] });
        await new Promise((r) => setTimeout(r, 1));
        if (failures.add) throw new Error(failures.add);
        hostnames.forEach(addItem);
      },
    };

    let searchAvailable = true;
    let clock = 1_800_000_000;
    const deps = {
      db,
      credentialsFor: (id: string) => creds.get(id),
      searchFor: (connectionId: string) => {
        assert.strictEqual(connectionId, 'conn-1');
        return searchAvailable ? searchFn : undefined;
      },
      zonesFor: (connectionId: string) => {
        assert.strictEqual(connectionId, 'conn-1');
        return searchAvailable ? async () => ['example.'] : undefined;
      },
      cf: cf as unknown as import('../../src/lib/cf-lists/sync').SyncDeps['cf'],
      now: () => ++clock,
    };
    const hostnames = () => [...cfItems.values()].sort();
    const writes = () => calls.filter((c) => c.op !== 'get');
    const runs = () => store.listRuns(list.id, 1000, db);
    const activity = () =>
      db.prepare("SELECT * FROM activity_log WHERE resource_type = 'cf_list' ORDER BY rowid").all() as Array<Record<string, unknown>>;
    const state = () => store.getListSync(list.id, db)!;
    return {
      db, creds, integrationId, id: list.id, deps, calls, writes, failures, pdns, setDesired, hostnames, runs, activity, state,
      setSearchAvailable: (v: boolean) => { searchAvailable = v; },
    };
  }

  /** Case 11: the token never lands in any stored column. */
  function assertNoToken(t: ReturnType<typeof setup>) {
    const dump = JSON.stringify([
      t.db.prepare('SELECT * FROM cf_list_runs').all(),
      t.db.prepare('SELECT * FROM activity_log').all(),
      t.db.prepare('SELECT status_message, pending_diff FROM cf_list_syncs').all(),
    ]);
    assert.ok(!dump.includes(TOKEN), 'token leaked into the database');
  }

  const all: Array<ReturnType<typeof setup>> = [];
  const mk = (o: Parameters<typeof setup>[0]) => { const t = setup(o); all.push(t); return t; };

  // ---------- 1. simulate mode + cycle -> simulated, no write, drift ----------
  {
    const t = mk({ initial: names(5), desired: names(6), mode: 'simulate' });
    const r = await sync.runListSync(t.id, { trigger: 'cycle' }, t.deps);
    assert.strictEqual(r.outcome, 'simulated');
    assert.deepStrictEqual(r.diff, { toAdd: [names(6)[5]], toRemove: [] });
    assert.strictEqual(t.writes().length, 0, 'no delete/add in simulate mode');
    assert.strictEqual(t.state().status, 'drift');
    assert.strictEqual(t.runs()[0].outcome, 'simulated');
    // Cloudflare was read with the account id and the decrypted token.
    assert.deepStrictEqual(t.calls[0], { op: 'get', token: TOKEN, accountId: ACCOUNT_ID, listId: LIST_ID });
  }

  // ---------- 2. auto, 1 add + 1 remove on 50 -> applied ----------
  const case2 = mk({ initial: names(50), desired: [...names(50).slice(1), 'new.example.org'], mode: 'auto' });
  {
    const t = case2;
    const before = t.hostnames();
    // Journal before write: when addItems runs, the run row and its backup are already stored.
    const realAdd = t.deps.cf.addItems;
    let journaled: ReturnType<typeof t.runs>[number] | undefined;
    t.deps.cf.addItems = (async (...args: Parameters<typeof realAdd>) => {
      journaled = t.runs()[0];
      return realAdd(...args);
    }) as typeof realAdd;
    const r = await sync.runListSync(t.id, { trigger: 'cycle' }, t.deps);
    t.deps.cf.addItems = realAdd;
    assert.strictEqual(r.outcome, 'applied');
    assert.ok(journaled, 'run row exists before the write');
    assert.strictEqual(journaled!.outcome, 'failed');
    assert.strictEqual(journaled!.error, 'interrupted (write in progress)');
    assert.deepStrictEqual(journaled!.backup, before);
    assert.deepStrictEqual(journaled!.added, ['new.example.org']);
    assert.strictEqual(t.runs().length, 1, 'the journaled row is finalised, not duplicated');
    assert.strictEqual(t.runs()[0].id, journaled!.id);
    assert.strictEqual(t.runs()[0].error, null);
    assert.deepStrictEqual(t.writes().map((c) => c.op), ['delete', 'add'], 'delete before add');
    assert.deepStrictEqual(t.writes()[0].arg, ['item-0']);
    assert.deepStrictEqual(t.writes()[1].arg, ['new.example.org']);
    for (const c of t.writes()) {
      assert.strictEqual(c.token, TOKEN);
      assert.strictEqual(c.accountId, ACCOUNT_ID);
      assert.strictEqual(c.listId, LIST_ID);
    }
    const run = t.runs()[0];
    assert.strictEqual(run.outcome, 'applied');
    assert.deepStrictEqual(run.backup, before);
    assert.deepStrictEqual(run.added, ['new.example.org']);
    assert.deepStrictEqual(run.removed, [names(1)[0]]);
    assert.strictEqual(run.actorName, 'system');
    const s = t.state();
    assert.strictEqual(s.status, 'in-sync');
    assert.strictEqual(s.pendingDiff, null);
    assert.strictEqual(s.itemCount, 50);
    const act = t.activity();
    assert.strictEqual(act.length, 1);
    assert.strictEqual(act[0].resource_id, t.id);
    assert.strictEqual(act[0].resource_name, 'Test list');
    assert.strictEqual(act[0].actor_name, 'system');
    const details = JSON.parse(String(act[0].details));
    assert.deepStrictEqual(details, {
      trigger: 'cycle', added: 1, removed: 1,
      sample: { added: ['new.example.org'], removed: [names(1)[0]] },
    });
    // A second cycle finds nothing to do.
    const r2 = await sync.runListSync(t.id, { trigger: 'cycle' }, t.deps);
    assert.strictEqual(r2.outcome, 'noop');
    assert.strictEqual(t.writes().length, 2);
    assert.strictEqual(t.state().status, 'in-sync');
  }

  // ---------- 3. auto, 25 removals -> blocked, pending, single alert ----------
  {
    const t = mk({ initial: names(50), desired: names(25), mode: 'auto' });
    const r = await sync.runListSync(t.id, { trigger: 'cycle' }, t.deps);
    assert.strictEqual(r.outcome, 'blocked');
    assert.ok(r.reason && /removals/.test(r.reason));
    assert.strictEqual(t.writes().length, 0);
    const s = t.state();
    assert.strictEqual(s.status, 'pending');
    assert.strictEqual(s.pendingDiff!.toRemove.length, 25);
    assert.ok(s.pendingDiff!.reason);
    assert.ok(s.pendingDiff!.computedAt > 0);
    await sync.runListSync(t.id, { trigger: 'pdns-write' }, t.deps);
    assert.strictEqual(t.writes().length, 0);
    assert.strictEqual(t.activity().length, 1, 'one alert for the transition to pending, not one per cycle');
    assert.strictEqual(JSON.parse(String(t.activity()[0].details)).status, 'pending');
    assert.strictEqual(t.runs().filter((x) => x.outcome === 'blocked').length, 2);

    // ---------- 4. preview then confirm -> applied despite thresholds ----------
    const p = await sync.runListSync(t.id, { trigger: 'manual', preview: true, actor: { id: 'u1', name: 'alice' } }, t.deps);
    assert.strictEqual(p.outcome, 'simulated');
    assert.ok(p.token && p.token.length > 0);
    assert.strictEqual(p.diff!.toRemove.length, 25);
    assert.strictEqual(t.state().status, 'pending', 'preview leaves a non-never status alone');
    assert.strictEqual(t.writes().length, 0);
    // An automatic trigger ignores a confirm token: thresholds still apply.
    for (const trigger of ['cycle', 'pdns-write'] as const) {
      const auto = await sync.runListSync(t.id, { trigger, confirmToken: p.token }, t.deps);
      assert.strictEqual(auto.outcome, 'blocked');
    }
    assert.strictEqual(t.writes().length, 0);
    const a = await sync.runListSync(t.id, { trigger: 'manual', confirmToken: p.token, actor: { id: 'u1', name: 'alice' } }, t.deps);
    assert.strictEqual(a.outcome, 'applied');
    assert.deepStrictEqual(t.hostnames(), names(25));
    assert.strictEqual(t.state().status, 'in-sync');
    assert.strictEqual(t.state().pendingDiff, null);
    assert.strictEqual(t.runs()[0].actorName, 'alice');
    assert.strictEqual(t.runs()[0].actorId, 'u1');
  }

  // ---------- 5. stale token -> stale, no write ----------
  {
    const t = mk({ initial: names(30), desired: names(29), mode: 'simulate' });
    const p = await sync.runListSync(t.id, { trigger: 'manual', preview: true }, t.deps);
    assert.strictEqual(p.outcome, 'simulated');
    // An automatic trigger ignores a confirm token: simulate mode still applies.
    const auto = await sync.runListSync(t.id, { trigger: 'cycle', confirmToken: p.token }, t.deps);
    assert.strictEqual(auto.outcome, 'simulated');
    assert.strictEqual(t.writes().length, 0);
    t.setDesired(names(28)); // PDNS changes between preview and confirmation
    const r = await sync.runListSync(t.id, { trigger: 'manual', confirmToken: p.token }, t.deps);
    assert.strictEqual(r.outcome, 'stale');
    assert.strictEqual(r.diff!.toRemove.length, 2);
    assert.ok(r.token && r.token !== p.token);
    assert.strictEqual(t.writes().length, 0);
    // An empty or bogus token never applies either.
    for (const bad of ['', 'x']) {
      const b = await sync.runListSync(t.id, { trigger: 'manual', confirmToken: bad }, t.deps);
      assert.strictEqual(b.outcome, 'stale');
    }
    // Manual without preview nor token is a simulation, never a write.
    const m = await sync.runListSync(t.id, { trigger: 'manual' }, t.deps);
    assert.strictEqual(m.outcome, 'simulated');
    assert.strictEqual(t.writes().length, 0);
    // The fresh token applies.
    const ok = await sync.runListSync(t.id, { trigger: 'manual', confirmToken: r.token }, t.deps);
    assert.strictEqual(ok.outcome, 'applied');
    assert.deepStrictEqual(t.hostnames(), names(28));
  }

  // ---------- 6. empty PDNS while list is full -> invalid-source ----------
  {
    const t = mk({ initial: names(10), desired: [], mode: 'auto' });
    const r = await sync.runListSync(t.id, { trigger: 'cycle' }, t.deps);
    assert.strictEqual(r.outcome, 'invalid-source');
    assert.ok(r.reason && /empty/.test(r.reason));
    assert.strictEqual(t.writes().length, 0);
    assert.strictEqual(t.state().status, 'error');
    assert.strictEqual(t.runs()[0].outcome, 'invalid-source');
    assert.ok(t.runs()[0].error);
    // A confirmed manual run is refused too: checkSource always applies.
    const p = await sync.runListSync(t.id, { trigger: 'manual', preview: true }, t.deps);
    assert.strictEqual(p.outcome, 'invalid-source');
    assert.strictEqual(p.token, '', 'no confirmable token for an invalid source');
    assert.strictEqual(t.writes().length, 0);
    // One alert only for the transition to error.
    await sync.runListSync(t.id, { trigger: 'cycle' }, t.deps);
    assert.strictEqual(t.activity().length, 1);
    assert.strictEqual(JSON.parse(String(t.activity()[0].details)).status, 'error');
  }

  // PDNS search error and Cloudflare read error -> invalid-source, no write.
  {
    const t = mk({ initial: names(10), desired: names(11), mode: 'auto' });
    t.pdns.fail = 'PDNS down';
    const r = await sync.runListSync(t.id, { trigger: 'cycle' }, t.deps);
    assert.strictEqual(r.outcome, 'invalid-source');
    assert.ok(r.reason && r.reason.includes('PDNS down'));
    t.pdns.fail = undefined;
    t.failures.get = 'Cloudflare list pagination did not advance';
    const r2 = await sync.runListSync(t.id, { trigger: 'cycle' }, t.deps);
    assert.strictEqual(r2.outcome, 'invalid-source');
    assert.ok(r2.reason && r2.reason.includes('pagination'));
    assert.strictEqual(t.writes().length, 0);
    assert.strictEqual(t.state().status, 'error');
  }

  // Invalid (e.g. corrupt) stored rule -> invalid-source, nothing read nor written.
  {
    const t = mk({ initial: names(3), desired: names(4), mode: 'auto' });
    t.db.prepare('UPDATE cf_list_syncs SET rule = ? WHERE id = ?').run('{not json', t.id);
    const r = await sync.runListSync(t.id, { trigger: 'cycle' }, t.deps);
    assert.strictEqual(r.outcome, 'invalid-source');
    assert.strictEqual(t.calls.length, 0);
    assert.strictEqual(t.state().status, 'error');
  }

  // ---------- 7. two concurrent runs -> one busy, one diff applied ----------
  {
    const t = mk({ initial: names(50), desired: [...names(50), 'extra.example.org'], mode: 'auto' });
    const [a, b] = await Promise.all([
      sync.runListSync(t.id, { trigger: 'cycle' }, t.deps),
      sync.runListSync(t.id, { trigger: 'pdns-write' }, t.deps),
    ]);
    assert.deepStrictEqual([a.outcome, b.outcome].sort(), ['applied', 'busy']);
    assert.strictEqual(t.writes().length, 1);
    assert.strictEqual(t.runs().length, 1, 'busy does not record a run');
    // The lock is released afterwards.
    const c = await sync.runListSync(t.id, { trigger: 'cycle' }, t.deps);
    assert.strictEqual(c.outcome, 'noop');
    // A rollback is also excluded while a sync runs on the same list.
    t.setDesired(names(50));
    const [d, e] = await Promise.all([
      sync.runListSync(t.id, { trigger: 'cycle' }, t.deps),
      sync.rollbackListSync(t.id, { actor: { id: 'u1', name: 'alice' } }, t.deps),
    ]);
    assert.strictEqual(d.outcome, 'applied');
    assert.strictEqual(e.outcome, 'busy');
  }

  // ---------- 8. deleted connection / missing token -> invalid-source, no throw ----------
  {
    const t = mk({ initial: names(5), desired: names(6), mode: 'auto' });
    t.setSearchAvailable(false);
    const r = await sync.runListSync(t.id, { trigger: 'cycle' }, t.deps);
    assert.strictEqual(r.outcome, 'invalid-source');
    assert.strictEqual(t.state().status, 'error');
    assert.strictEqual(t.writes().length, 0);
  }
  for (const broken of [
    undefined,
    { token: '', accountId: ACCOUNT_ID },
    { token: TOKEN, accountId: '' },
  ]) {
    const t = mk({ initial: names(5), desired: names(6), mode: 'auto' });
    if (broken) t.creds.set(t.integrationId, broken); else t.creds.delete(t.integrationId);
    const r = await sync.runListSync(t.id, { trigger: 'cycle' }, t.deps);
    assert.strictEqual(r.outcome, 'invalid-source');
    assert.strictEqual(t.state().status, 'error');
    assert.strictEqual(t.calls.length, 0, 'Cloudflare never called without usable credentials');
    assert.strictEqual(t.writes().length, 0);
    assert.strictEqual(t.runs()[0].outcome, 'invalid-source');
    assertNoToken(t);
  }

  // Cloudflare write failure -> failed, error, token scrubbed from the message.
  {
    const t = mk({ initial: names(50), desired: [...names(50), 'extra.example.org'], mode: 'auto' });
    t.failures.add = `bulk operation failed (Authorization: Bearer ${TOKEN})`;
    const r = await sync.runListSync(t.id, { trigger: 'cycle' }, t.deps);
    assert.strictEqual(r.outcome, 'failed');
    assert.ok(r.reason && r.reason.includes('bulk operation failed'));
    assert.ok(!r.reason!.includes(TOKEN), 'token scrubbed from the returned reason');
    assert.strictEqual(t.state().status, 'error');
    assert.ok(!t.state().statusMessage!.includes(TOKEN));
    assert.strictEqual(t.runs().length, 1);
    assert.strictEqual(t.runs()[0].outcome, 'failed');
    assert.ok(t.runs()[0].error!.includes('bulk operation failed'));
    assert.deepStrictEqual(t.runs()[0].backup, names(50));
    assert.strictEqual(t.activity().length, 1);
    // The lock is released after a failure.
    t.failures.add = undefined;
    const r2 = await sync.runListSync(t.id, { trigger: 'cycle' }, t.deps);
    assert.strictEqual(r2.outcome, 'applied');
  }

  // Lists in simulate mode raise no alert, even on error.
  {
    const t = mk({ initial: names(5), desired: names(6), mode: 'simulate' });
    t.pdns.fail = 'PDNS down';
    const r = await sync.runListSync(t.id, { trigger: 'cycle' }, t.deps);
    assert.strictEqual(r.outcome, 'invalid-source');
    assert.strictEqual(t.state().status, 'error');
    assert.strictEqual(t.activity().length, 0);
  }

  // A mode or threshold change made while the run reads is honoured.
  {
    const t = mk({ initial: names(50), desired: names(51), mode: 'auto' });
    const realGet = t.deps.cf.getItems;
    t.deps.cf.getItems = (async (...args: Parameters<typeof realGet>) => {
      store.updateListSync(t.id, { mode: 'simulate' }, t.db);
      return realGet(...args);
    }) as typeof realGet;
    const r = await sync.runListSync(t.id, { trigger: 'cycle' }, t.deps);
    assert.strictEqual(r.outcome, 'simulated');
    assert.strictEqual(t.writes().length, 0);
    t.deps.cf.getItems = (async (...args: Parameters<typeof realGet>) => {
      store.updateListSync(t.id, { mode: 'auto', maxChangePct: 1 }, t.db);
      return realGet(...args);
    }) as typeof realGet;
    const r2 = await sync.runListSync(t.id, { trigger: 'cycle' }, t.deps);
    assert.strictEqual(r2.outcome, 'blocked');
    assert.strictEqual(t.writes().length, 0);
  }

  // A manual run without a token never writes, even on an auto list under the thresholds.
  {
    const t = mk({ initial: names(50), desired: names(51), mode: 'auto' });
    const r = await sync.runListSync(t.id, { trigger: 'manual', actor: { id: 'u1', name: 'alice' } }, t.deps);
    assert.strictEqual(r.outcome, 'simulated');
    assert.strictEqual(t.writes().length, 0);
  }

  // Preview on a never-run list moves it to drift; unknown id rejects.
  {
    const t = mk({ initial: names(5), desired: names(6) });
    assert.strictEqual(t.state().status, 'never');
    const p = await sync.runListSync(t.id, { trigger: 'manual', preview: true }, t.deps);
    assert.strictEqual(p.outcome, 'simulated');
    assert.strictEqual(t.state().status, 'drift');
    await assert.rejects(sync.runListSync('nope', { trigger: 'cycle' }, t.deps), /List sync not found/);
    await assert.rejects(sync.rollbackListSync('nope', { actor: { id: null, name: 'x' } }, t.deps), /List sync not found/);
  }

  // ---------- 9. rollback without an applied run -> rejects ----------
  {
    const t = mk({ initial: names(50), desired: names(51), mode: 'auto' });
    await assert.rejects(
      sync.rollbackListSync(t.id, { actor: { id: 'u1', name: 'alice' } }, t.deps),
      /No applied run/,
    );
    assert.strictEqual(t.writes().length, 0);
    // The lock was released by the rejection.
    const r = await sync.runListSync(t.id, { trigger: 'cycle' }, t.deps);
    assert.strictEqual(r.outcome, 'applied');
  }

  // ---------- 10. rollback after case 2 ----------
  {
    const t = case2;
    const original = names(50);
    const writesBefore = t.writes().length;
    const p = await sync.rollbackListSync(t.id, { actor: { id: 'u1', name: 'alice' } }, t.deps);
    assert.strictEqual(p.outcome, 'simulated');
    assert.deepStrictEqual(p.diff, { toAdd: [original[0]], toRemove: ['new.example.org'] }, 'inverse diff');
    assert.strictEqual(t.writes().length, writesBefore);
    const stale = await sync.rollbackListSync(t.id, { actor: { id: 'u1', name: 'alice' }, confirmToken: 'bogus' }, t.deps);
    assert.strictEqual(stale.outcome, 'stale');
    assert.strictEqual(t.writes().length, writesBefore);
    const a = await sync.rollbackListSync(t.id, { actor: { id: 'u1', name: 'alice' }, confirmToken: p.token }, t.deps);
    assert.strictEqual(a.outcome, 'applied');
    assert.deepStrictEqual(t.hostnames(), original);
    assert.strictEqual(t.state().mode, 'simulate');
    assert.strictEqual(t.state().status, 'drift');
    const run = t.runs()[0];
    assert.strictEqual(run.trigger, 'rollback');
    assert.strictEqual(run.outcome, 'applied');
    assert.strictEqual(run.actorName, 'alice');
    assert.deepStrictEqual(run.backup, [...names(50).slice(1), 'new.example.org'].sort());
    // The next cycle does not undo the rollback (simulate mode).
    const c = await sync.runListSync(t.id, { trigger: 'cycle' }, t.deps);
    assert.strictEqual(c.outcome, 'simulated');
    assert.deepStrictEqual(t.hostnames(), original);
    assert.ok(t.activity().some((x) => JSON.parse(String(x.details)).trigger === 'rollback'));
  }

  // Rollback refuses on a Cloudflare read failure and never empties the list.
  {
    const t = mk({ initial: [], desired: names(3), mode: 'auto' });
    const r = await sync.runListSync(t.id, { trigger: 'manual', confirmToken: (await sync.runListSync(t.id, { trigger: 'manual', preview: true }, t.deps)).token }, t.deps);
    assert.strictEqual(r.outcome, 'applied');
    assert.deepStrictEqual(t.hostnames(), names(3));
    const p = await sync.rollbackListSync(t.id, { actor: { id: 'u1', name: 'alice' } }, t.deps);
    assert.strictEqual(p.outcome, 'invalid-source', 'rolling back to an empty list is refused');
    t.failures.get = 'Cloudflare unreachable';
    const q = await sync.rollbackListSync(t.id, { actor: { id: 'u1', name: 'alice' }, confirmToken: 'x' }, t.deps);
    assert.strictEqual(q.outcome, 'invalid-source');
    assert.deepStrictEqual(t.hostnames(), names(3));
  }

  // rejectPending clears the pending diff, sets drift, logs once.
  {
    const t = mk({ initial: names(50), desired: names(25), mode: 'auto' });
    await sync.runListSync(t.id, { trigger: 'cycle' }, t.deps);
    assert.strictEqual(t.state().status, 'pending');
    const n = t.activity().length;
    sync.rejectPending(t.id, { id: 'u1', name: 'alice' }, t.deps);
    assert.strictEqual(t.state().status, 'drift');
    assert.strictEqual(t.state().pendingDiff, null);
    assert.strictEqual(t.activity().length, n + 1);
    assert.strictEqual(t.activity()[n].actor_name, 'alice');
    assert.throws(() => sync.rejectPending('nope', { id: null, name: 'x' }, t.deps), /List sync not found/);
  }

  // ---------- 11. the token appears nowhere in storage ----------
  for (const t of all) assertNoToken(t);

  console.log('cf-lists sync tests passed');
}
main().catch((e) => { console.error(e); process.exit(1); });
