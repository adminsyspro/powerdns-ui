import assert from 'node:assert';
import {
  flushZoneOnTargets, scheduleResolverFlush, defaultFlushDeps,
  FLUSH_DEBOUNCE_MS, FLUSH_RETRY_MS, type FlushDeps,
} from '@/lib/resolver-flush/flush';
import { afterZoneWrite } from '@/lib/zone-write-hooks';
import type { FlushTargetFull } from '@/lib/resolver-flush/store';
import type { FlushResult } from '@/lib/resolver-flush/types';

const dash = '-----';
const CERT = `${dash}BEGIN CERTIFICATE${dash}\nZmFrZQ==\n${dash}END CERTIFICATE${dash}`;

function target(id: string, extra: Partial<FlushTargetFull> = {}): FlushTargetFull {
  return {
    id, name: `name-${id}`, kind: 'http', enabled: true, autoFlush: true,
    config: { urlTemplate: 'https://api.example/flush/{zone}', method: 'GET' },
    hasClientCert: false, hasClientKey: false, hasPassword: false,
    lastTestAt: null, lastTestOk: null, lastTestMsg: null,
    secrets: {},
    ...extra,
  };
}

interface Timer { fn: () => void; ms: number; fired: boolean }

function harness(
  targets: FlushTargetFull[],
  script: (t: FlushTargetFull, zone: string, attempt: number) => Promise<FlushResult> | FlushResult = () => ({ ok: true, message: 'ok' }),
) {
  const timers: Timer[] = [];
  const calls: { id: string; zone: string }[] = [];
  const logs: Parameters<FlushDeps['log']>[0][] = [];
  const targetReads: boolean[] = [];
  const deps: FlushDeps = {
    targets: ({ autoOnly }) => {
      targetReads.push(autoOnly);
      return targets.filter((t) => t.enabled && (!autoOnly || t.autoFlush));
    },
    flushOne: async (t, zone) => {
      calls.push({ id: t.id, zone });
      const attempt = calls.filter((c) => c.id === t.id).length;
      return script(t, zone, attempt);
    },
    log: (e) => { logs.push(e); },
    setTimer: (fn, ms) => { const h = { fn, ms, fired: false }; timers.push(h); return h; },
  };
  const pending = (ms: number) => timers.filter((t) => !t.fired && t.ms === ms);
  const fire = (ms: number) => {
    const due = pending(ms);
    for (const t of due) { t.fired = true; t.fn(); }
    return due.length;
  };
  return { deps, timers, calls, logs, targetReads, pending, fire };
}

/** Let queued promise callbacks run. */
const settle = async () => { for (let i = 0; i < 20; i++) await new Promise((r) => setImmediate(r)); };

async function main() {
  assert.strictEqual(FLUSH_DEBOUNCE_MS, 2000);
  assert.strictEqual(FLUSH_RETRY_MS, 10000);
  assert.strictEqual(typeof defaultFlushDeps().setTimer, 'function');

  // 1. Three writes in a row: one timer, one flush per target, normalized zone.
  {
    const h = harness([target('a'), target('b')]);
    scheduleResolverFlush('Example.com.', h.deps);
    scheduleResolverFlush('Example.com.', h.deps);
    scheduleResolverFlush('example.com', h.deps);
    assert.strictEqual(h.pending(FLUSH_DEBOUNCE_MS).length, 1);
    assert.strictEqual(h.calls.length, 0);
    h.fire(FLUSH_DEBOUNCE_MS);
    await settle();
    assert.deepStrictEqual(
      h.calls.map((c) => `${c.id}:${c.zone}`).sort(),
      ['a:example.com', 'b:example.com'],
    );
    assert.deepStrictEqual(h.targetReads, [true]); // automatic flush: auto targets only
    assert.strictEqual(h.logs.length, 0);
  }

  // 2. Two different zones: two flushes.
  {
    const h = harness([target('a')]);
    scheduleResolverFlush('one.example', h.deps);
    scheduleResolverFlush('two.example', h.deps);
    assert.strictEqual(h.pending(FLUSH_DEBOUNCE_MS).length, 2);
    h.fire(FLUSH_DEBOUNCE_MS);
    await settle();
    assert.deepStrictEqual(h.calls.map((c) => c.zone).sort(), ['one.example', 'two.example']);
  }

  // 3. A write during a running flush arms a new timer: exactly one more flush.
  {
    let release!: () => void;
    const gate = new Promise<void>((r) => { release = r; });
    let firstCall = true;
    const h = harness([target('a')], async () => {
      if (firstCall) { firstCall = false; await gate; }
      return { ok: true, message: 'ok' };
    });
    scheduleResolverFlush('busy.example', h.deps);
    h.fire(FLUSH_DEBOUNCE_MS);
    await settle();
    assert.strictEqual(h.calls.length, 1); // first flush in progress
    scheduleResolverFlush('busy.example', h.deps);
    scheduleResolverFlush('busy.example', h.deps);
    assert.strictEqual(h.pending(FLUSH_DEBOUNCE_MS).length, 1, 'write during flush arms one new timer');
    release();
    await settle();
    assert.strictEqual(h.calls.length, 1);
    h.fire(FLUSH_DEBOUNCE_MS);
    await settle();
    assert.strictEqual(h.calls.length, 2, 'exactly one more flush');
    assert.strictEqual(h.pending(FLUSH_DEBOUNCE_MS).length, 0);
  }

  // 4. A target that fails then succeeds on retry: two calls for it, one for the others, no log.
  {
    const h = harness([target('a'), target('flaky'), target('c')], (t, _z, attempt) =>
      t.id === 'flaky' && attempt === 1 ? { ok: false, message: 'timeout after 5000 ms' } : { ok: true, message: 'ok' });
    scheduleResolverFlush('retry.example', h.deps);
    h.fire(FLUSH_DEBOUNCE_MS);
    await settle();
    assert.strictEqual(h.calls.length, 3);
    assert.strictEqual(h.pending(FLUSH_RETRY_MS).length, 1, 'one retry timer');
    h.fire(FLUSH_RETRY_MS);
    await settle();
    const count = (id: string) => h.calls.filter((c) => c.id === id).length;
    assert.strictEqual(count('flaky'), 2);
    assert.strictEqual(count('a'), 1);
    assert.strictEqual(count('c'), 1);
    assert.deepStrictEqual(h.targetReads, [true, true], 'retry re-reads the targets');
    assert.strictEqual(h.logs.length, 0);
    assert.strictEqual(h.pending(FLUSH_RETRY_MS).length, 0, 'only one retry');
  }

  // 5. A target that fails twice: exactly one log entry, actor system, zone and target name.
  {
    const h = harness([target('ok'), target('bad'), target('bad2')], (t) =>
      t.id.startsWith('bad') ? { ok: false, message: `refused ${t.id}` } : { ok: true, message: 'ok' });
    scheduleResolverFlush('Fail.Example.', h.deps);
    h.fire(FLUSH_DEBOUNCE_MS);
    await settle();
    h.fire(FLUSH_RETRY_MS);
    await settle();
    assert.strictEqual(h.pending(FLUSH_RETRY_MS).length, 0);
    assert.strictEqual(h.calls.filter((c) => c.id === 'bad').length, 2);
    assert.strictEqual(h.calls.filter((c) => c.id === 'ok').length, 1);
    assert.strictEqual(h.logs.length, 1);
    const e = h.logs[0];
    assert.strictEqual(e.actorName, 'system');
    assert.strictEqual(e.actorId, null);
    assert.strictEqual(e.action, 'sync');
    assert.strictEqual(e.resourceType, 'zone');
    assert.strictEqual(e.resourceName, 'fail.example');
    assert.strictEqual(e.resourceId, 'fail.example');
    assert.strictEqual(
      e.details,
      'Resolver cache flush failed: name-bad: refused bad; name-bad2: refused bad2',
    );
  }

  // 5b. A failed target removed before the retry is not retried; nothing left failing, no log.
  {
    const list = [target('a'), target('gone')];
    const h = harness(list, (t) => (t.id === 'gone' ? { ok: false, message: 'down' } : { ok: true, message: 'ok' }));
    scheduleResolverFlush('removed.example', h.deps);
    h.fire(FLUSH_DEBOUNCE_MS);
    await settle();
    list[1].enabled = false;
    h.fire(FLUSH_RETRY_MS);
    await settle();
    assert.strictEqual(h.calls.length, 2);
    assert.strictEqual(h.logs.length, 0);
  }

  // 6. Hostile zone names: no timer, no flush.
  {
    const h = harness([target('a')]);
    const origWarn = console.warn;
    const warned: unknown[][] = [];
    console.warn = (...args: unknown[]) => { warned.push(args); };
    try {
      scheduleResolverFlush('a;b.example', h.deps);
      scheduleResolverFlush('$(x).example', h.deps);
      scheduleResolverFlush('a\nb.example', h.deps);
      scheduleResolverFlush('', h.deps);
    } finally {
      console.warn = origWarn;
    }
    assert.strictEqual(h.timers.length, 0);
    await settle();
    assert.strictEqual(h.calls.length, 0);
    assert.strictEqual(warned.length, 4);
    for (const w of warned) assert.ok(!String(w.join(' ')).includes('\n'), 'no raw newline in warning');
  }

  // 7. autoOnly filter.
  {
    const h = harness([target('auto'), target('manual', { autoFlush: false }), target('off', { enabled: false })]);
    const all = await flushZoneOnTargets('example.com', { autoOnly: false }, h.deps);
    assert.deepStrictEqual(all.map((r) => r.targetId).sort(), ['auto', 'manual']);
    assert.deepStrictEqual(all.find((r) => r.targetId === 'manual'),
      { targetId: 'manual', targetName: 'name-manual', ok: true, message: 'ok' });
    const auto = await flushZoneOnTargets('example.com', { autoOnly: true }, h.deps);
    assert.deepStrictEqual(auto.map((r) => r.targetId), ['auto']);
  }

  // 7b. flushZoneOnTargets never rejects: throwing flushOne / targets become failures.
  {
    const h = harness([target('a')], () => { throw new Error('boom'); });
    const r = await flushZoneOnTargets('example.com', { autoOnly: false }, h.deps);
    assert.strictEqual(r.length, 1);
    assert.strictEqual(r[0].ok, false);
    const broken: FlushDeps = { ...h.deps, targets: () => { throw new Error('db down'); } };
    const origWarn = console.warn;
    console.warn = () => {};
    try {
      assert.deepStrictEqual(await flushZoneOnTargets('example.com', { autoOnly: false }, broken), []);
    } finally {
      console.warn = origWarn;
    }
  }

  // 7c. Default flushOne: misconfigured targets fail without calling a client.
  {
    const { flushOne } = defaultFlushDeps();
    const mis = { ok: false, message: 'target misconfigured' };
    assert.deepStrictEqual(await flushOne(target('u1', {
      kind: 'unbound', config: { port: 8953, serverCert: CERT } as never,
      secrets: { clientCert: CERT, clientKey: 'k' },
    }), 'example.com'), mis);
    assert.deepStrictEqual(await flushOne(target('u2', {
      kind: 'unbound', config: { host: '192.0.2.1', port: 8953, serverCert: CERT }, secrets: {},
    }), 'example.com'), mis);
    assert.deepStrictEqual(await flushOne(target('h1', {
      kind: 'http', config: { method: 'GET' } as never,
    }), 'example.com'), mis);
    assert.deepStrictEqual(await flushOne(target('x', { kind: 'other' as never }), 'example.com'), mis);
  }

  // 8. afterZoneWrite: zone null -> notify only, never throws.
  {
    const notified: string[] = [];
    const scheduled: string[] = [];
    const hooks = {
      notify: (u: string) => { notified.push(u); },
      schedule: (z: string) => { scheduled.push(z); },
    };
    assert.doesNotThrow(() => afterZoneWrite({ serverUrl: 'http://pdns.example', zone: null }, hooks));
    assert.doesNotThrow(() => afterZoneWrite({ serverUrl: 'http://pdns.example', zone: undefined }, hooks));
    assert.deepStrictEqual(notified, ['http://pdns.example', 'http://pdns.example']);
    assert.deepStrictEqual(scheduled, []);
    afterZoneWrite({ serverUrl: 'http://pdns.example', zone: 'example.com.' }, hooks);
    assert.deepStrictEqual(scheduled, ['example.com.']);
    // Throwing hooks never escape, and the flush is still scheduled when notify throws.
    const after: string[] = [];
    assert.doesNotThrow(() => afterZoneWrite({ serverUrl: 'http://pdns.example', zone: 'example.com' }, {
      notify: () => { throw new Error('x'); },
      schedule: (z) => { after.push(z); throw new Error('y'); },
    }));
    assert.deepStrictEqual(after, ['example.com']);
  }

  {
    const { isTargetComplete } = await import('@/lib/resolver-flush/flush');
    const ub = { kind: 'unbound' as const, config: { host: 'h.example', port: 8953, serverCert: 'C' }, secrets: { clientCert: 'A', clientKey: 'K' } };
    assert.strictEqual(isTargetComplete(ub as never), true);
    for (const miss of ['host', 'serverCert'] as const) {
      assert.strictEqual(isTargetComplete({ ...ub, config: { ...ub.config, [miss]: '' } } as never), false, miss);
    }
    for (const miss of ['clientCert', 'clientKey'] as const) {
      assert.strictEqual(isTargetComplete({ ...ub, secrets: { ...ub.secrets, [miss]: '' } } as never), false, miss);
    }
    assert.strictEqual(isTargetComplete({ kind: 'http', config: { urlTemplate: 'https://x.example/{zone}' }, secrets: {} } as never), true);
    assert.strictEqual(isTargetComplete({ kind: 'http', config: {}, secrets: {} } as never), false);
  }

  const timers = (globalThis as { __resolverFlushTimers?: Map<string, unknown> }).__resolverFlushTimers;
  assert.ok(timers instanceof Map, 'timers live on globalThis');
  assert.strictEqual(timers.size, 0, 'no timer left pending');

  console.log('flush.test.ts OK');
}

main().catch((e) => { console.error(e); process.exit(1); });
