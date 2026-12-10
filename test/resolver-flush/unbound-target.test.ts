import assert from 'node:assert';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import tls from 'node:tls';
import type { AddressInfo } from 'node:net';
import { unboundCommand, unboundFlush, unboundStatus } from '@/lib/resolver-flush/unbound-target';
import type { UnboundConfig, UnboundSecrets } from '@/lib/resolver-flush/types';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'unbound-test-'));
const sh = (args: string[]) => execFileSync('openssl', args, { cwd: dir, stdio: 'pipe' });
const read = (f: string) => fs.readFileSync(path.join(dir, f), 'utf8');

function selfSigned(name: string) {
  sh(['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-keyout', `${name}.key`, '-out', `${name}.pem`,
    '-days', '2', '-subj', '/CN=unbound', '-addext', 'basicConstraints=critical,CA:TRUE']);
}
function clientCert(name: string) {
  sh(['req', '-newkey', 'rsa:2048', '-nodes', '-keyout', `${name}.key`, '-out', `${name}.csr`, '-subj', '/CN=unbound-control']);
  sh(['x509', '-req', '-in', `${name}.csr`, '-CA', 'server.pem', '-CAkey', 'server.key', '-CAcreateserial',
    '-out', `${name}.pem`, '-days', '2']);
}

type Scenario = (sock: tls.TLSSocket, line: string) => void;

async function main() {
  selfSigned('server');
  selfSigned('foreign');
  clientCert('client');
  clientCert('client2');
  selfSigned('rogue'); // client cert not signed by the server cert
  const serverCert = read('server.pem');
  const good: UnboundSecrets = { clientCert: read('client.pem'), clientKey: read('client.key') };

  let scenario: Scenario = () => undefined;
  const received: string[] = [];
  const sockets = new Set<net.Socket>();
  const server = tls.createServer(
    { key: read('server.key'), cert: serverCert, ca: [serverCert], requestCert: true, rejectUnauthorized: true },
    (sock) => {
      sockets.add(sock);
      sock.on('close', () => sockets.delete(sock));
      sock.on('error', () => undefined);
      let buf = '';
      sock.on('data', (d) => {
        buf += d.toString();
        if (buf.includes('\n')) { received.push(buf); scenario(sock, buf); buf = ''; }
      });
    },
  );
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  const port = (server.address() as AddressInfo).port;
  const cfg: UnboundConfig = { host: '127.0.0.1', port, serverCert };
  const reply = (text: string): Scenario => (sock) => { sock.end(text); };

  try {
    // 1. flush ok
    scenario = reply('ok\n');
    let r = await unboundFlush(cfg, good, 'example.com');
    assert.strictEqual(received.at(-1), 'UBCT1 flush_zone example.com\n');
    assert.deepStrictEqual(r, { ok: true, message: 'ok' });

    // 2. error response
    scenario = reply('error zone not found\n');
    r = await unboundFlush(cfg, good, 'example.com');
    assert.strictEqual(r.ok, false);
    assert.ok(r.message.includes('zone not found'), r.message);

    // 3. status, multi-line
    scenario = reply('version: 1.x\nverbosity: 1\nthreads: 2\n');
    r = await unboundStatus(cfg, good);
    assert.strictEqual(received.at(-1), 'UBCT1 status\n');
    assert.strictEqual(r.ok, true);

    // 4. pinned certificate mismatch
    scenario = reply('ok\n');
    r = await unboundFlush({ ...cfg, serverCert: read('foreign.pem') }, good, 'example.com');
    assert.strictEqual(r.ok, false);
    assert.ok(!r.message.includes('BEGIN'));

    // 5a. client key from another certificate (mismatch)
    const before = received.length;
    r = await unboundFlush(cfg, { clientCert: read('client.pem'), clientKey: read('client2.key') }, 'example.com');
    assert.strictEqual(r.ok, false);
    assert.ok(!r.message.includes('BEGIN'));
    // 5b. client certificate not trusted by the server
    r = await unboundFlush(cfg, { clientCert: read('rogue.pem'), clientKey: read('rogue.key') }, 'example.com');
    assert.strictEqual(r.ok, false);
    // 5c. no client certificate at all
    r = await unboundFlush(cfg, { clientCert: '', clientKey: '' }, 'example.com');
    assert.strictEqual(r.ok, false);
    assert.strictEqual(received.length, before, 'server must not see any command from rejected clients');

    // 8. realistic flush reply, truncated replies, leading blank line
    scenario = reply('ok removed 3 rrsets, 1 messages and 0 key entries\n');
    r = await unboundFlush(cfg, good, 'example.com');
    assert.strictEqual(r.ok, true);
    for (const bad of ['er', 'foo\n', '\nerror x\n', '']) {
      scenario = reply(bad);
      r = await unboundFlush(cfg, good, 'example.com');
      assert.strictEqual(r.ok, false, JSON.stringify(bad));
    }
    scenario = reply('\nerror x\n');
    assert.strictEqual((await unboundStatus(cfg, good)).ok, false);
    scenario = reply('\nok\n');
    assert.strictEqual((await unboundFlush(cfg, good, 'example.com')).ok, true);

    // 9. hostile commands are rejected without connecting
    const n = received.length;
    for (const c of ['a\nflush_zone b', 'flush_zone a\nstatus', 'flush_zone a\r', 'flush_zone a b', 'flush_zone a;b',
      'flush_zone ', 'flush_zone $(x)', 'status\n', 'reload']) {
      const hr = await unboundCommand(cfg, good, c as 'status');
      assert.deepStrictEqual(hr, { ok: false, message: 'invalid command' }, JSON.stringify(c));
    }
    assert.strictEqual(received.length, n, 'hostile command reached the server');
    scenario = reply('ok\n');
    assert.strictEqual((await unboundFlush(cfg, good, '0/25.2.0.192.in-addr.arpa')).ok, true);

    // 6. accepts and never answers: TLS-level
    scenario = () => undefined;
    let t0 = Date.now();
    r = await unboundFlush(cfg, good, 'example.com', { timeoutMs: 150 });
    assert.strictEqual(r.ok, false);
    assert.ok(r.message.includes('timeout'), r.message);
    assert.ok(Date.now() - t0 < 1000, `took ${Date.now() - t0} ms`);

    // 6b. TCP accepts but never completes the TLS handshake (connect-phase deadline)
    const silent = net.createServer((s) => { sockets.add(s); s.on('close', () => sockets.delete(s)); s.on('error', () => undefined); s.resume(); });
    await new Promise<void>((res) => silent.listen(0, '127.0.0.1', res));
    t0 = Date.now();
    r = await unboundFlush({ ...cfg, port: (silent.address() as AddressInfo).port }, good, 'example.com', { timeoutMs: 150 });
    assert.strictEqual(r.ok, false);
    assert.ok(r.message.includes('timeout'), r.message);
    assert.ok(Date.now() - t0 < 1000, `took ${Date.now() - t0} ms`);
    // the client socket is destroyed: the server side sees it close
    await new Promise((res) => setTimeout(res, 100));
    const open = [...sockets].filter((s) => !s.destroyed);
    assert.strictEqual(open.length, 0, `sockets left open: ${open.length}`);
    silent.close();

    // 6c. connection refused
    const closed = net.createServer();
    await new Promise<void>((res) => closed.listen(0, '127.0.0.1', res));
    const closedPort = (closed.address() as AddressInfo).port;
    await new Promise((res) => closed.close(res));
    r = await unboundFlush({ ...cfg, port: closedPort }, good, 'example.com', { timeoutMs: 500 });
    assert.strictEqual(r.ok, false);

    // 7. no PEM in any message: checked above plus a generic pass
    scenario = reply('error -----BEGIN PRIVATE KEY-----\n');
    r = await unboundFlush(cfg, good, 'example.com');
    assert.strictEqual(r.ok, false);
    assert.ok(!/BEGIN|-----/.test(r.message), r.message);
  } finally {
    for (const s of sockets) s.destroy();
    await new Promise((res) => server.close(res));
    fs.rmSync(dir, { recursive: true, force: true });
  }
  console.log('ALL PASSED');
}

main().catch((e) => { console.error(e); process.exit(1); });
