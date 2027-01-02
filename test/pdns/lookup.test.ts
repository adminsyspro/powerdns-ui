import assert from 'node:assert';
import dns from 'node:dns/promises';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { NextRequest } from 'next/server';

const origCwd = process.cwd();
const origPath = process.env.PATH;
const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'pdns-lookup-test-'));
const argsFile = path.join(tmpDir, 'whois-args');
const marker = path.join(tmpDir, 'marker');

// A stand-in `whois` first on PATH: records one argument per line, prints a canned answer.
function installFakeWhois() {
  const bin = path.join(tmpDir, 'bin');
  fs.mkdirSync(bin);
  fs.writeFileSync(
    path.join(bin, 'whois'),
    `#!/bin/sh\nprintf '%s\\n' "$@" > '${argsFile}'\n` +
      `echo 'Registrar: Example Registrar'\necho 'Registry Expiry Date: 2030-01-02T00:00:00Z'\n`,
    { mode: 0o755 }
  );
  process.env.PATH = `${bin}:${origPath}`;
}

async function main() {
  process.chdir(tmpDir);
  installFakeWhois();
  const origResolveNs = dns.resolveNs;
  dns.resolveNs = async () => ['ns2.example.net', 'ns1.example.net']; // no network in tests
  try {
    const { getDb } = await import('../../src/lib/cache/db');
    const { GET } = await import('../../src/app/api/pdns/lookup/route');

    getDb()
      .prepare(
        `INSERT INTO users (id, username, email, firstname, lastname, role, active, password_hash, auth_type, session_version)
         VALUES ('u1', 'reader', 'reader@example.com', '', '', 'User', 1, NULL, 'local', 1)`
      )
      .run();

    const session = (sv: string) => ({
      'x-user-id': 'u1',
      'x-user-role': 'User',
      'x-user-name': 'reader',
      'x-user-session-version': sv,
    });
    const lookup = (domain: string, headers: Record<string, string> = session('1')) => {
      fs.rmSync(argsFile, { force: true });
      return GET(new NextRequest(`http://localhost/api/pdns/lookup?domain=${encodeURIComponent(domain)}`, { headers }));
    };
    const whoisArgs = () =>
      fs.existsSync(argsFile) ? fs.readFileSync(argsFile, 'utf8').trimEnd().split('\n') : null;

    // A valid name is looked up by its last two labels, as a single argument.
    let res = await lookup('www.example.com.');
    assert.equal(res.status, 200);
    assert.deepEqual(whoisArgs(), ['example.com']);
    assert.deepEqual(await res.json(), {
      ns: ['ns1.example.net', 'ns2.example.net'],
      expiration: '2030-01-02T00:00:00.000Z',
      registrar: 'Example Registrar',
    });

    // Anything that is not a DNS name is refused and never reaches a command.
    for (const bad of [`x;touch ${marker}`, `x$(touch ${marker})`, `x|touch ${marker}`, `x\ntouch ${marker}`, 'a b.com']) {
      res = await lookup(bad);
      assert.equal(fs.existsSync(marker), false, `must not run a shell: ${JSON.stringify(bad)}`);
      assert.equal(res.status, 400, JSON.stringify(bad));
      assert.equal(whoisArgs(), null, `whois must not run: ${JSON.stringify(bad)}`);
    }

    // A leading dash would be read by whois as an option (-h <server>).
    for (const bad of ['-hwhois.example', 'www.-hwhois.example', '-h']) {
      res = await lookup(bad);
      assert.equal(res.status, 400, bad);
      assert.equal(whoisArgs(), null, `whois must not run: ${bad}`);
    }

    // Revoked and missing sessions are refused.
    for (const headers of [session('0'), {}]) {
      res = await lookup('example.com', headers);
      assert.equal(res.status, 401);
      assert.equal(whoisArgs(), null, 'whois must not run without a valid session');
    }

    console.log('pdns/lookup: ALL PASSED');
  } finally {
    dns.resolveNs = origResolveNs;
    process.env.PATH = origPath;
    process.chdir(origCwd);
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
