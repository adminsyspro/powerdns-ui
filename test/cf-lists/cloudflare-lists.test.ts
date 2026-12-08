import assert from 'node:assert';

process.env.CF_MAX_RPS = '1000';

interface Call { method: string; path: string; body: unknown }
const calls: Call[] = [];
type Handler = (call: Call) => { status?: number; headers?: Record<string, string>; result?: unknown; result_info?: unknown; errors?: unknown[]; success?: boolean };
let handler: Handler = () => ({ result: [] });

globalThis.fetch = (async (url: string | URL | Request, init?: RequestInit) => {
  const u = new URL(String(url));
  const call: Call = {
    method: init?.method ?? 'GET',
    path: u.pathname.replace(/^\/client\/v4/, '') + u.search,
    body: init?.body ? JSON.parse(String(init.body)) : undefined,
  };
  calls.push(call);
  const r = handler(call);
  const status = r.status ?? 200;
  const ok = status < 400;
  return new Response(
    JSON.stringify({ success: r.success ?? ok, errors: r.errors ?? [], result: r.result, result_info: r.result_info }),
    { status, headers: { 'content-type': 'application/json', ...(r.headers ?? {}) } }
  );
}) as typeof fetch;

const ACC = 'acc123';
const LIST = 'list456';
const base = `/accounts/${ACC}/rules/lists`;

async function main() {
  const m = await import('../../src/lib/cf-lists/cloudflare-lists');

  // listHostnameLists: filters kind === 'hostname', maps num_items.
  calls.length = 0;
  handler = () => ({
    result: [
      { id: 'l1', name: 'A', kind: 'hostname', num_items: 3 },
      { id: 'l2', name: 'B', kind: 'ip', num_items: 9 },
    ],
  });
  assert.deepEqual(await m.listHostnameLists('tok', ACC), [{ id: 'l1', name: 'A', kind: 'hostname', numItems: 3 }]);
  assert.equal(calls[0].path, base);

  // getListItems: follows cursors, ignores items without hostname.url_hostname.
  calls.length = 0;
  handler = (c) =>
    c.path.includes('cursor=c2')
      ? { result: [{ id: 'i3', hostname: { url_hostname: 'c.example.com' } }], result_info: { cursors: {} } }
      : {
          result: [
            { id: 'i1', hostname: { url_hostname: 'a.example.com' } },
            { id: 'i2', comment: 'no hostname' },
          ],
          result_info: { cursors: { after: 'c2' } },
        };
  assert.deepEqual(await m.getListItems('tok', ACC, LIST), [
    { id: 'i1', hostname: 'a.example.com' },
    { id: 'i3', hostname: 'c.example.com' },
  ]);
  assert.equal(calls.length, 2);
  assert.equal(calls[0].path, `${base}/${LIST}/items?per_page=500`);
  assert.equal(calls[1].path, `${base}/${LIST}/items?per_page=500&cursor=c2`);

  // addListItems: 2500 names -> 3 POSTs (1000/1000/500), each polled to completion.
  calls.length = 0;
  let opN = 0;
  const polls = new Map<string, number>();
  handler = (c) => {
    if (c.method === 'POST') return { result: { operation_id: `op${++opN}` } };
    const op = c.path.split('/').pop()!;
    const n = (polls.get(op) ?? 0) + 1;
    polls.set(op, n);
    return { result: { id: op, status: n === 1 ? 'pending' : 'completed' } };
  };
  const names = Array.from({ length: 2500 }, (_, i) => `h${i}.example.com`);
  await m.addListItems('tok', ACC, LIST, names, { pollMs: 1 });
  const posts = calls.filter((c) => c.method === 'POST');
  assert.deepEqual(posts.map((p) => (p.body as unknown[]).length), [1000, 1000, 500]);
  assert.deepEqual((posts[0].body as unknown[])[0], { hostname: { url_hostname: 'h0.example.com' } });
  assert.equal(posts[0].path, `${base}/${LIST}/items`);
  for (const op of ['op1', 'op2', 'op3']) assert.equal(polls.get(op), 2, `${op} polled until completed`);
  // each POST is followed by its polling before the next POST
  assert.deepEqual(calls.map((c) => c.method + ':' + c.path.split('/').pop()).slice(0, 3), ['POST:items', 'GET:op1', 'GET:op1']);

  // pagination that never advances must throw, not hang or truncate.
  handler = () => ({ result: [{ id: 'i1', hostname: { url_hostname: 'a.example.com' } }], result_info: { cursors: { after: 'same' } } });
  await assert.rejects(() => m.getListItems('tok', ACC, LIST), /did not advance/);

  // deleteListItems: body { items: [{ id }] }; empty ids -> no call.
  calls.length = 0;
  handler = (c) => (c.method === 'DELETE' ? { result: { operation_id: 'opd' } } : { result: { id: 'opd', status: 'completed' } });
  await m.deleteListItems('tok', ACC, LIST, ['i1', 'i2'], { pollMs: 1 });
  assert.equal(calls[0].method, 'DELETE');
  assert.deepEqual(calls[0].body, { items: [{ id: 'i1' }, { id: 'i2' }] });
  assert.equal(calls[1].path, `${base}/bulk_operations/opd`);
  calls.length = 0;
  await m.deleteListItems('tok', ACC, LIST, []);
  assert.equal(calls.length, 0);

  // failed operation rejects with the error message.
  handler = () => ({ result: { id: 'opx', status: 'failed', error: 'x' } });
  await assert.rejects(() => m.waitForBulkOperation('tok', ACC, 'opx', { pollMs: 1 }), /failed.*: x$/);

  // timeout while still pending.
  handler = () => ({ result: { id: 'opy', status: 'running' } });
  await assert.rejects(() => m.waitForBulkOperation('tok', ACC, 'opy', { pollMs: 1, timeoutMs: 20 }), /timed out/i);

  // POST that gets 429 then 200 succeeds (cfRequest retry).
  calls.length = 0;
  let posted = 0;
  handler = (c) => {
    if (c.method === 'POST') {
      return ++posted === 1
        ? { status: 429, headers: { 'retry-after': '0' }, success: false, errors: [{ code: 10000, message: 'busy' }] }
        : { result: { operation_id: 'opr' } };
    }
    return { result: { id: 'opr', status: 'completed' } };
  };
  await m.addListItems('tok', ACC, LIST, ['a.example.com'], { pollMs: 1 });
  assert.equal(posted, 2);

  console.log('cloudflare-lists: ALL PASSED');
}

main().catch((e) => { console.error(e); process.exit(1); });
