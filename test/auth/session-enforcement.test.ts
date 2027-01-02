import assert from 'node:assert';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { NextRequest } from 'next/server';
import type { UserRole } from '../../src/types/powerdns';

const origCwd = process.cwd();
const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'pdns-session-enforcement-'));

const ROLE_GATED_ROUTES = [
  'proxy/environments',
  'proxy/environments/[id]',
  'proxy/environments/[id]/regenerate-token',
  'proxy/environments/[id]/zones',
  'proxy/environments/[id]/zones/[zonePermId]',
  'proxy/import',
  'proxy/logs',
  'proxy/logs/stream',
  'proxy/stats',
  'settings/ldap',
  'settings/ns-pools',
];

type Handler = (req: NextRequest, ctx: { params: Promise<Record<string, string>> }) => Promise<Response>;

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
    const { hashPassword } = await import('../../src/lib/auth/password');
    const { createSession, verifySession } = await import('../../src/lib/auth/session');
    const users = await import('../../src/app/api/users/[id]/route');
    const profile = await import('../../src/app/api/profile/route');
    const login = await import('../../src/app/api/auth/login/route');

    const db = getDb();
    const hash = await hashPassword('Initial!1');
    const addUser = (id: string, role: UserRole) =>
      db.prepare(
        `INSERT INTO users (id, username, email, firstname, lastname, role, active, password_hash, auth_type, session_version)
         VALUES (?, ?, ?, '', '', ?, 1, ?, 'local', 0)`
      ).run(id, id, `${id}@example.com`, role, hash);
    const user = (id: string) =>
      db.prepare('SELECT role, session_version FROM users WHERE id = ?').get(id) as { role: UserRole; session_version: number };

    const request = (url: string, method: string, id: string, role: UserRole, sv: number, body?: unknown) =>
      new NextRequest(`http://localhost${url}`, {
        method,
        headers: {
          'content-type': 'application/json',
          'x-user-id': id,
          'x-user-role': role,
          'x-user-name': id,
          'x-user-session-version': String(sv),
        },
        body: body === undefined ? undefined : JSON.stringify(body),
      });
    const params = (p: Record<string, string>) => ({ params: Promise.resolve(p) });
    const tokenFor = (id: string) =>
      createSession({ id, username: id, email: `${id}@example.com`, firstname: '', lastname: '', role: user(id).role });
    // The session carried by the response's cookie, or null when it sets none.
    const renewedSession = async (res: Response) => {
      const token = /pdns-session=([^;]+)/.exec(res.headers.get('set-cookie') ?? '')?.[1];
      return token ? verifySession(token) : null;
    };

    // 1. Admin routes refuse a revoked session, and a role the DB no longer grants.
    addUser('demoted', 'User');
    db.prepare("UPDATE users SET session_version = 1 WHERE id = 'demoted'").run();
    for (const route of ROLE_GATED_ROUTES) {
      const mod = (await import(`../../src/app/api/${route}/route`)) as Record<string, Handler | undefined>;
      for (const method of ['GET', 'POST', 'PUT', 'DELETE']) {
        const handler = mod[method];
        if (!handler) continue;
        for (const [sv, expected] of [[0, 401], [1, 403]]) {
          await check(`${method} ${route} (sv ${sv})`, async () => {
            const body = method === 'GET' ? undefined : {};
            const res = await handler(
              request(`/api/${route}`, method, 'demoted', 'Administrator', sv, body),
              params({ id: 'x', zonePermId: 'x' })
            );
            await res.body?.cancel();
            assert.equal(res.status, expected);
          });
        }
      }
    }

    // 2. Changing your own password keeps this browser signed in and revokes the others.
    addUser('self', 'User');
    await check('own password change renews the session', async () => {
      const res = await profile.PUT(
        request('/api/profile', 'PUT', 'self', 'User', 0, { currentPassword: 'Initial!1', newPassword: 'Changed!2' })
      );
      assert.equal(res.status, 200);
      assert.equal(user('self').session_version, 1);
      assert.equal((await renewedSession(res))?.sv, 1);
      assert.match(res.headers.get('set-cookie') ?? '', /HttpOnly/i);
    });
    await check('a profile edit without password leaves the cookie alone', async () => {
      const { session_version } = user('self');
      const res = await profile.PUT(request('/api/profile', 'PUT', 'self', 'User', session_version, { firstname: 'A' }));
      assert.equal(res.status, 200);
      assert.equal(res.headers.get('set-cookie'), null);
    });

    // 3. Same when an administrator edits their own account on the Users page.
    addUser('admin-a', 'Administrator');
    addUser('admin-b', 'Administrator');
    await check('own password and role change on the Users page renews the session', async () => {
      const res = await users.PUT(
        request('/api/users/admin-a', 'PUT', 'admin-a', 'Administrator', 0, { password: 'Changed!2', role: 'Operator' }),
        params({ id: 'admin-a' })
      );
      assert.equal(res.status, 200);
      const session = await renewedSession(res);
      assert.equal(session?.sv, 1);
      assert.equal(session?.role, 'Operator');
    });
    await check("editing someone else must not replace the administrator's cookie", async () => {
      const res = await users.PUT(
        request('/api/users/self', 'PUT', 'admin-b', 'Administrator', 0, { password: 'Changed!3' }),
        params({ id: 'self' })
      );
      assert.equal(res.status, 200);
      assert.equal(res.headers.get('set-cookie'), null);
    });

    // 4. The dashboard's session check sees revocation, so it can send the user to /login.
    addUser('viewer', 'Operator');
    const token = await tokenFor('viewer');
    const current = (cookie?: string) =>
      login.GET(new NextRequest('http://localhost/api/auth/login', { headers: cookie ? { cookie: `pdns-session=${cookie}` } : {} }));
    await check('session check: valid session', async () => {
      const res = await current(token);
      assert.equal(res.status, 200);
      assert.equal((await res.json()).user.role, 'Operator');
    });
    await check('session check: no cookie', async () => assert.equal((await current()).status, 401));
    await check('session check: disabled account', async () => {
      db.prepare("UPDATE users SET active = 0 WHERE id = 'viewer'").run();
      assert.equal((await current(token)).status, 401);
      db.prepare("UPDATE users SET active = 1 WHERE id = 'viewer'").run();
    });
    await check('session check: role comes from the DB', async () => {
      db.prepare("UPDATE users SET role = 'User' WHERE id = 'viewer'").run();
      assert.equal((await (await current(token)).json()).user.role, 'User');
    });
    await check('session check: revoked session', async () => {
      db.prepare("UPDATE users SET session_version = session_version + 1 WHERE id = 'viewer'").run();
      assert.equal((await current(token)).status, 401);
    });

    if (failures.length) throw new Error(`${failures.length} failed:\n${failures.join('\n')}`);
    console.log('auth/session-enforcement: ALL PASSED');
  } finally {
    process.chdir(origCwd);
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
