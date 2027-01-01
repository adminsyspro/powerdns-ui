import assert from 'node:assert';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { NextRequest } from 'next/server';

const origCwd = process.cwd();
const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'pdns-sv-test-'));

async function main() {
  process.chdir(tmpDir);
  try {
    const { getDb } = await import('../../src/lib/cache/db');
    const { hashPassword } = await import('../../src/lib/auth/password');
    const { getAuthContextFromHeaders } = await import('../../src/lib/auth/authz');
    const { PUT: updateUser } = await import('../../src/app/api/users/[id]/route');
    const { GET: getProfile, PUT: updateProfile } = await import('../../src/app/api/profile/route');

    const db = getDb();
    const pwHash = await hashPassword('InitialPass!123');
    db.prepare(
      `INSERT INTO users (id, username, email, firstname, lastname, role, active, password_hash, auth_type, session_version)
       VALUES (?, ?, ?, '', '', ?, 1, ?, 'local', 0)`
    ).run('admin-1', 'rootadmin', 'root@example.com', 'Administrator', pwHash);
    db.prepare(
      `INSERT INTO users (id, username, email, firstname, lastname, role, active, password_hash, auth_type, session_version)
       VALUES (?, ?, ?, '', '', ?, 1, ?, 'local', 0)`
    ).run('admin-2', 'secondadmin', 'second@example.com', 'Administrator', pwHash);

    const makeReq = (url: string, method: string, headers: Record<string, string>, body?: unknown) =>
      new NextRequest(url, {
        method,
        headers: { 'content-type': 'application/json', ...headers },
        body: body !== undefined ? JSON.stringify(body) : undefined,
      });

    const admin1Headers = {
      'x-user-id': 'admin-1',
      'x-user-role': 'Administrator',
      'x-user-name': 'rootadmin',
      'x-user-groups': '',
      'x-user-session-version': '0',
    };
    const staleAdmin2Headers = {
      'x-user-id': 'admin-2',
      'x-user-role': 'Administrator',
      'x-user-name': 'secondadmin',
      'x-user-groups': '',
      'x-user-session-version': '0',
    };

    const getSv = (id: string) =>
      (db.prepare('SELECT session_version FROM users WHERE id = ?').get(id) as { session_version: number })
        .session_version;

    // Baseline: admin-2 session is valid
    assert.equal(getAuthContextFromHeaders(makeReq('http://localhost/api/users', 'GET', staleAdmin2Headers))?.role, 'Administrator');

    // 1. Submitting unchanged profile fields / same role / empty password keeps session_version = 0
    let res = await updateUser(
      makeReq('http://localhost/api/users/admin-2', 'PUT', admin1Headers, {
        email: 'second-updated@example.com',
        role: 'Administrator',
        password: '',
      }),
      { params: Promise.resolve({ id: 'admin-2' }) }
    );
    assert.equal(res.status, 200);
    assert.equal(getSv('admin-2'), 0, 'no-op role/email edit must not bump session_version');

    // 2. Role demotion bumps session_version +1 and revokes stale Administrator session
    res = await updateUser(
      makeReq('http://localhost/api/users/admin-2', 'PUT', admin1Headers, { role: 'User' }),
      { params: Promise.resolve({ id: 'admin-2' }) }
    );
    assert.equal(res.status, 200);
    assert.equal(getSv('admin-2'), 1, 'role change must bump session_version by 1');
    assert.equal(
      getAuthContextFromHeaders(makeReq('http://localhost/api/users', 'GET', staleAdmin2Headers)),
      null,
      'stale pre-demotion session must be rejected'
    );
    const profDenied = await getProfile(makeReq('http://localhost/api/profile', 'GET', staleAdmin2Headers));
    assert.equal(profDenied.status, 401, 'revoked session must also be rejected on /api/profile');

    // Even if a request carried the new sv with a stale role header, authz returns live DB role
    const ctxLiveRole = getAuthContextFromHeaders(
      makeReq('http://localhost/api/users', 'GET', { ...staleAdmin2Headers, 'x-user-session-version': '1' })
    );
    assert.equal(ctxLiveRole?.role, 'User', 'authz must return authoritative DB role');

    // 3. Admin password reset bumps session_version +1
    res = await updateUser(
      makeReq('http://localhost/api/users/admin-2', 'PUT', admin1Headers, { password: 'ResetPass!456' }),
      { params: Promise.resolve({ id: 'admin-2' }) }
    );
    assert.equal(res.status, 200);
    assert.equal(getSv('admin-2'), 2, 'admin password reset must bump session_version by 1');

    // 4. Simultaneous role + password change bumps session_version exactly once (+1)
    res = await updateUser(
      makeReq('http://localhost/api/users/admin-2', 'PUT', admin1Headers, {
        role: 'Manager',
        password: 'BothChanged!789',
      }),
      { params: Promise.resolve({ id: 'admin-2' }) }
    );
    assert.equal(res.status, 200);
    assert.equal(getSv('admin-2'), 3, 'role + password change together must bump session_version once');

    // 5. Self-service password change with wrong current password does NOT bump session_version
    const user2Sv3Headers = {
      'x-user-id': 'admin-2',
      'x-user-role': 'Manager',
      'x-user-name': 'secondadmin',
      'x-user-groups': '',
      'x-user-session-version': '3',
    };
    res = await updateProfile(
      makeReq('http://localhost/api/profile', 'PUT', user2Sv3Headers, {
        currentPassword: 'WrongPassword!',
        newPassword: 'SelfPass!999',
      })
    );
    assert.equal(res.status, 400);
    assert.equal(getSv('admin-2'), 3, 'failed self-service password change must not bump session_version');

    // 6. Successful self-service password change bumps session_version +1
    res = await updateProfile(
      makeReq('http://localhost/api/profile', 'PUT', user2Sv3Headers, {
        currentPassword: 'BothChanged!789',
        newPassword: 'SelfPass!999',
      })
    );
    assert.equal(res.status, 200);
    assert.equal(getSv('admin-2'), 4, 'successful self-service password change must bump session_version');
    assert.equal(
      getAuthContextFromHeaders(makeReq('http://localhost/api/users', 'GET', user2Sv3Headers)),
      null,
      'pre-password-change session must be revoked'
    );

    console.log('auth/session-revocation: ALL PASSED');
  } finally {
    process.chdir(origCwd);
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
