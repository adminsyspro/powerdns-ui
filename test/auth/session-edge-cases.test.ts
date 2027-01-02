import assert from 'node:assert';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { NextRequest } from 'next/server';
import type { UserRole } from '../../src/types/powerdns';

const origCwd = process.cwd();
const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'pdns-session-edge-'));

// Runs once at the next password computation: the point where a request has
// loaded the user row and is waiting, so another request can get in between.
let duringHash: (() => void) | undefined;
const origScrypt = crypto.scrypt;
crypto.scrypt = ((...args: Parameters<typeof origScrypt>) => {
  const hook = duringHash;
  duringHash = undefined;
  hook?.();
  return origScrypt(...args);
}) as typeof origScrypt;

async function main() {
  process.chdir(tmpDir);
  const failures: string[] = [];
  const check = async (name: string, fn: () => Promise<void>) => {
    try {
      await fn();
    } catch (e) {
      failures.push(`${name}: ${e instanceof Error ? e.message : e}`);
    }
  };

  try {
    const { getDb } = await import('../../src/lib/cache/db');
    const { hashPassword, verifyPassword } = await import('../../src/lib/auth/password');
    const ldap = await import('../../src/lib/auth/ldap');
    const login = await import('../../src/app/api/auth/login/route');
    const profile = await import('../../src/app/api/profile/route');
    const users = await import('../../src/app/api/users/[id]/route');
    const stream = await import('../../src/app/api/proxy/logs/stream/route');

    const db = getDb();
    const oldHash = await hashPassword('Old!pass1');
    const resetHash = await hashPassword('Reset!pass1');
    const addUser = (id: string, role: UserRole, authType = 'local') =>
      db.prepare(
        `INSERT INTO users (id, username, email, firstname, lastname, role, active, password_hash, auth_type, session_version)
         VALUES (?, ?, ?, '', '', ?, 1, ?, ?, 0)`
      ).run(id, id, `${id}@example.com`, role, oldHash, authType);
    const user = (id: string) =>
      db.prepare('SELECT role, session_version, password_hash FROM users WHERE id = ?').get(id) as
        { role: UserRole; session_version: number; password_hash: string };
    const adminReset = (id: string) => () => {
      db.prepare('UPDATE users SET password_hash = ?, session_version = session_version + 1 WHERE id = ?').run(resetHash, id);
    };
    const request = (url: string, method: string, id: string, role: UserRole, sv: number, body?: unknown) =>
      new NextRequest(`http://localhost${url}`, {
        method,
        headers: {
          'content-type': 'application/json',
          'x-user-id': id, 'x-user-role': role, 'x-user-name': id, 'x-user-session-version': String(sv),
        },
        body: body === undefined ? undefined : JSON.stringify(body),
      });
    const signIn = (username: string, password: string, authType = 'local') =>
      login.POST(new NextRequest('http://localhost/api/auth/login', {
        method: 'POST', body: JSON.stringify({ username, password, authType }),
      }));

    // 1. Disabling an account ends its sessions for good.
    addUser('root', 'Administrator');
    addUser('disabled', 'User');
    const setActive = (active: boolean) =>
      users.PUT(request('/api/users/disabled', 'PUT', 'root', 'Administrator', 0, { active }), {
        params: Promise.resolve({ id: 'disabled' }),
      });
    await check('sessions from before a deactivation stay revoked after reactivation', async () => {
      assert.equal((await setActive(false)).status, 200);
      assert.equal((await setActive(true)).status, 200);
      assert.equal((await profile.GET(request('/api/profile', 'GET', 'disabled', 'User', 0))).status, 401);
    });
    await check('saving an unchanged status revokes nothing', async () => {
      const before = user('disabled').session_version;
      assert.equal((await setActive(true)).status, 200);
      assert.equal(user('disabled').session_version, before);
    });

    // 2. A role change coming from LDAP revokes earlier sessions; a plain login does not.
    for (const [key, value] of [['ldap_enabled', 'true'], ['ldap_url', 'ldap://ldap.invalid'], ['ldap_base_dn', 'dc=example,dc=com']]) {
      db.prepare('INSERT OR REPLACE INTO app_settings (key, value) VALUES (?, ?)').run(key, value);
    }
    addUser('ldap-user', 'Administrator', 'ldap');
    let groups = ['pdns-admins'];
    ldap.LDAPClient.prototype.authenticate = async () =>
      ({ dn: 'x', username: 'ldap-user', email: 'l@example.com', firstName: 'L', lastName: 'U', groups }) as never;
    await check('LDAP login with the same role keeps other sessions', async () => {
      assert.equal((await signIn('ldap-user', 'x', 'ldap')).status, 200);
      assert.deepEqual([user('ldap-user').role, user('ldap-user').session_version], ['Administrator', 0]);
    });
    await check('LDAP login with a new role revokes other sessions', async () => {
      groups = [];
      assert.equal((await signIn('ldap-user', 'x', 'ldap')).status, 200);
      assert.notEqual(user('ldap-user').role, 'Administrator');
      assert.equal(user('ldap-user').session_version, 1);
    });

    // 3. An admin reset wins over requests still working with the old password.
    addUser('login-race', 'User');
    await check('login sets the session cookie', async () => {
      const res = await signIn('login-race', 'Old!pass1');
      assert.equal(res.status, 200);
      assert.match(res.headers.get('set-cookie') ?? '', /pdns-session=[^;]+;.*HttpOnly/i);
    });
    await check('a login with the old password fails when the reset lands first', async () => {
      duringHash = adminReset('login-race');
      const res = await signIn('login-race', 'Old!pass1');
      assert.equal(res.status, 401);
      assert.equal(res.headers.get('set-cookie'), null);
    });
    addUser('profile-race', 'User');
    await check('a password change in progress does not overwrite the reset', async () => {
      duringHash = adminReset('profile-race');
      const res = await profile.PUT(
        request('/api/profile', 'PUT', 'profile-race', 'User', 0, { currentPassword: 'Old!pass1', newPassword: 'Attacker!1' })
      );
      assert.equal(res.status, 401);
      assert.equal(res.headers.get('set-cookie'), null);
      assert.equal(await verifyPassword('Reset!pass1', user('profile-race').password_hash), true);
    });

    // 4. An open log stream ends when its administrator is revoked.
    await check('live log stream stops on revocation', async () => {
      addUser('watcher', 'Administrator');
      const addLog = (p: string) =>
        db.prepare("INSERT INTO proxy_logs (method, path, status, ip, user_agent, duration_ms) VALUES ('GET', ?, 200, '', '', 1)").run(p);
      let poll: () => void = () => {};
      const origSetInterval = globalThis.setInterval;
      globalThis.setInterval = ((fn: () => void) => { poll = fn; return 0; }) as never;
      const abort = new AbortController();
      const res = await stream.GET(
        new NextRequest('http://localhost/api/proxy/logs/stream', {
          headers: { 'x-user-id': 'watcher', 'x-user-role': 'Administrator', 'x-user-name': 'watcher', 'x-user-session-version': '0' },
          signal: abort.signal,
        })
      );
      globalThis.setInterval = origSetInterval;
      const reader = res.body!.getReader();
      const read = async () => { const { value, done } = await reader.read(); return done ? null : new TextDecoder().decode(value); };
      await read(); // greeting
      addLog('/visible');
      poll();
      assert.match((await read()) ?? '', /visible/);
      db.prepare("UPDATE users SET session_version = session_version + 1 WHERE id = 'watcher'").run();
      addLog('/secret');
      poll();
      assert.equal(await read(), null);
      abort.abort(); // closing an already ended stream must not throw
    });

    if (failures.length) throw new Error(`${failures.length} failed:\n${failures.join('\n')}`);
    console.log('auth/session-edge-cases: ALL PASSED');
  } finally {
    crypto.scrypt = origScrypt;
    process.chdir(origCwd);
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
