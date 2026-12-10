import assert from 'node:assert';
import { EventEmitter } from 'node:events';
import { buildFlushUrl, httpFlush } from '@/lib/resolver-flush/http-target';
import type { HttpConfig } from '@/lib/resolver-flush/types';

assert.strictEqual(
  buildFlushUrl('https://api.example/Clear/{zone}', '0/25.2.0.192.in-addr.arpa'),
  'https://api.example/Clear/0%2F25.2.0.192.in-addr.arpa',
);
assert.throws(() => buildFlushUrl('https://api.example/Clear', 'a.example'));
assert.throws(() => buildFlushUrl('ftp://api.example/{zone}', 'a.example'));

type Opts = Record<string, unknown> & { headers?: Record<string, string>; method?: string };
interface Fake { opts?: Opts; url?: string; destroyed: boolean; req: EventEmitter & Record<string, unknown> }

function makeRequest(behavior: (req: Fake['req'], cb: (res: unknown) => void) => void) {
  const fake: Fake = { destroyed: false, req: new EventEmitter() as Fake['req'] };
  const request = ((url: string, opts: Opts, cb: (res: unknown) => void) => {
    fake.url = url; fake.opts = opts;
    const req = fake.req;
    req.setTimeout = (ms: number, fn: () => void) => { req._ms = ms; req.once('timeout', fn); return req; };
    req.destroy = (err?: Error) => { fake.destroyed = true; if (err) req.emit('error', err); return req; };
    req.end = () => { behavior(req, cb); return req; };
    return req;
  }) as unknown as typeof import('node:https').request;
  return { fake, request };
}

const respond = (statusCode: number, statusMessage = '', body = '') => (_r: unknown, cb: (res: unknown) => void) => {
  const res = new EventEmitter() as EventEmitter & Record<string, unknown>;
  res.statusCode = statusCode; res.statusMessage = statusMessage; res.resume = () => res;
  cb(res);
  if (body) res.emit('data', Buffer.from(body));
  res.emit('end');
};

async function main() {
  const base: HttpConfig = { urlTemplate: 'https://api.example/Clear/{zone}', method: 'GET' };

  // defaults, no auth
  let m = makeRequest(respond(204));
  let r = await httpFlush(base, {}, 'a.example', { request: m.request });
  assert.deepStrictEqual(r, { ok: true, message: 'ok' });
  assert.strictEqual(m.fake.opts?.method, 'GET');
  assert.strictEqual(m.fake.url, 'https://api.example/Clear/a.example');
  assert.ok(!m.fake.opts?.headers || !('Authorization' in m.fake.opts.headers));
  assert.ok(!('ca' in (m.fake.opts ?? {})) || m.fake.opts?.ca === undefined);

  // auth + ca + method
  m = makeRequest(respond(200));
  r = await httpFlush({ ...base, method: 'POST', username: 'u', caCert: 'PEM' }, { password: 'p' }, 'a.example', { request: m.request });
  assert.strictEqual(r.ok, true);
  assert.strictEqual(m.fake.opts?.method, 'POST');
  assert.strictEqual(m.fake.opts?.headers?.Authorization, 'Basic ' + Buffer.from('u:p').toString('base64'));
  assert.strictEqual(m.fake.opts?.ca, 'PEM');

  // 401, password never leaked
  const secret = 'S3cretPw-' + Math.random().toString(36).slice(2);
  m = makeRequest(respond(401, 'Unauthorized'));
  r = await httpFlush({ ...base, username: 'u' }, { password: secret }, 'a.example', { request: m.request });
  assert.strictEqual(r.ok, false);
  assert.ok(r.message.includes('401'));
  assert.ok(!r.message.includes(secret));
  assert.ok(!r.message.includes(Buffer.from('u:' + secret).toString('base64')));

  // short plain-text body is included, password echoed in body is masked, long body dropped
  m = makeRequest(respond(403, 'Forbidden', 'denied for ' + secret));
  r = await httpFlush({ ...base, username: 'u' }, { password: secret }, 'a.example', { request: m.request });
  assert.ok(r.message.includes('403') && r.message.includes('denied'));
  assert.ok(!r.message.includes(secret));
  m = makeRequest(respond(500, 'Err', 'x'.repeat(300)));
  r = await httpFlush(base, {}, 'a.example', { request: m.request });
  assert.strictEqual(r.message, 'HTTP 500 Err');

  // network error
  m = makeRequest((req) => { req.emit('error', new Error('ECONNREFUSED')); });
  r = await httpFlush(base, {}, 'a.example', { request: m.request });
  assert.strictEqual(r.ok, false);
  assert.ok(r.message.includes('ECONNREFUSED'));

  // timeout
  m = makeRequest((req) => { setTimeout(() => req.emit('timeout'), 10); });
  r = await httpFlush(base, {}, 'a.example', { request: m.request, timeoutMs: 50 });
  assert.strictEqual(r.ok, false);
  assert.ok(r.message.includes('timeout'));
  assert.strictEqual(m.fake.destroyed, true);
  assert.strictEqual(m.fake.req._ms, 50);

  // invalid template -> failure, not throw
  r = await httpFlush({ ...base, urlTemplate: 'https://api.example/x' }, {}, 'a.example', { request: m.request });
  assert.strictEqual(r.ok, false);

  console.log('ALL PASSED');
}
void main();
