import { NextRequest, NextResponse } from 'next/server';
import { getDb } from '@/lib/cache/db';
import { verifyPassword } from '@/lib/auth/password';
import { createSession, setSessionCookie, clearSession, getSession, getActiveSession } from '@/lib/auth/session';
import { logActivity, clientIp } from '@/lib/activity/log';
import type { User, UserRole } from '@/types/powerdns';

interface UserRow {
  id: string;
  username: string;
  email: string;
  firstname: string;
  lastname: string;
  role: string;
  active: number;
  password_hash: string | null;
  auth_type: string;
}

// POST /api/auth/login
export async function POST(request: NextRequest) {
  try {
    const body = await request.json();
    const { username, password, authType = 'local' } = body;

    if (!username || !password) {
      return NextResponse.json(
        { error: 'Username and password are required' },
        { status: 400 }
      );
    }

    const db = getDb();
    let user: Omit<User, 'created_at' | 'updated_at' | 'active'> | null = null;

    if (authType === 'ldap') {
      // --- LDAP authentication ---
      // Check if user exists (any status)
      const existingRow = db.prepare(
        "SELECT * FROM users WHERE username = ? AND auth_type = 'ldap'"
      ).get(username) as UserRow | undefined;

      if (existingRow) {
        const ldapOk = await tryLDAPAuth(db, username, password);
        if (!ldapOk) {
          logActivity({ actorName: username || 'unknown', actorIp: clientIp(request), action: 'login_failed', resourceType: 'session', resourceName: username || 'unknown' });
          return NextResponse.json({ error: 'Invalid username or password' }, { status: 401 });
        }
        // Check if account is pending approval
        if (!existingRow.active) {
          return NextResponse.json({ error: 'Your account is pending approval by an administrator.' }, { status: 403 });
        }
        // Re-read after LDAP sync to get fresh data
        const freshRow = db.prepare(
          "SELECT * FROM users WHERE id = ?"
        ).get(existingRow.id) as UserRow;
        user = {
          id: freshRow.id,
          username: freshRow.username,
          email: freshRow.email,
          firstname: freshRow.firstname,
          lastname: freshRow.lastname,
          role: freshRow.role as UserRole,
        };
      } else {
        // User not in DB yet — authenticate and auto-provision from LDAP (pending)
        const provisioned = await tryLDAPAuthAndProvision(db, username, password);
        if (provisioned) {
          return NextResponse.json({ error: 'Your account has been created and is pending approval by an administrator.' }, { status: 403 });
        }
      }
    } else {
      // --- Local authentication ---
      const row = db.prepare(
        "SELECT * FROM users WHERE username = ? AND active = 1 AND auth_type = 'local'"
      ).get(username) as UserRow | undefined;

      if (row && row.password_hash) {
        const valid = await verifyPassword(password, row.password_hash);
        // Read the account again: it may have been reset or disabled while the
        // password was being checked, and the new session must not survive that.
        const current = valid
          ? db.prepare('SELECT * FROM users WHERE id = ? AND active = 1').get(row.id) as UserRow | undefined
          : undefined;
        if (current?.password_hash === row.password_hash) {
          user = {
            id: current.id,
            username: current.username,
            email: current.email,
            firstname: current.firstname,
            lastname: current.lastname,
            role: current.role as UserRole,
          };
        }
      }
    }

    if (!user) {
      logActivity({ actorName: username || 'unknown', actorIp: clientIp(request), action: 'login_failed', resourceType: 'session', resourceName: username || 'unknown' });
      return NextResponse.json({ error: 'Invalid username or password' }, { status: 401 });
    }

    // Fetch avatar from DB
    const userRow = db.prepare('SELECT avatar FROM users WHERE id = ?').get(user.id) as { avatar: string | null } | undefined;

    const token = await createSession(user);

    logActivity({ actorId: user.id, actorName: user.username, actorIp: clientIp(request), action: 'login', resourceType: 'session', resourceName: user.username });

    const response = NextResponse.json({
      user: {
        id: user.id,
        username: user.username,
        email: user.email,
        firstname: user.firstname,
        lastname: user.lastname,
        role: user.role,
        avatar: userRow?.avatar || null,
      },
      token,
    });
    setSessionCookie(response, token);
    return response;
  } catch (error) {
    console.error('Login error:', error);
    return NextResponse.json({ error: 'Authentication failed' }, { status: 500 });
  }
}

// DELETE /api/auth/login (logout)
export async function DELETE(request: NextRequest) {
  const session = await getSession();
  await clearSession();
  if (session) {
    logActivity({ actorId: session.userId, actorName: session.username, actorIp: clientIp(request), action: 'logout', resourceType: 'session', resourceName: session.username });
  }
  return NextResponse.json({ success: true });
}

// GET /api/auth/login (get current session). The dashboard sends the user to
// /login on a 401, so a revoked session must not be reported as signed in.
export async function GET(request: NextRequest) {
  const session = await getActiveSession(request);

  if (!session) {
    return NextResponse.json({ user: null }, { status: 401 });
  }

  // Fetch avatar from DB
  const db = getDb();
  const row = db.prepare('SELECT avatar, firstname, lastname FROM users WHERE id = ?').get(session.userId) as { avatar: string | null; firstname: string; lastname: string } | undefined;

  return NextResponse.json({
    user: {
      id: session.userId,
      username: session.username,
      email: session.email,
      role: session.role,
      firstname: row?.firstname,
      lastname: row?.lastname,
      avatar: row?.avatar || null,
    },
  });
}

// --- LDAP helpers ---

import { decrypt } from '@/lib/crypto';
import type { LDAPConfig } from '@/lib/auth/ldap';

function getLDAPConfigFromDB(db: ReturnType<typeof getDb>): LDAPConfig | null {
  const rows = db.prepare(
    "SELECT key, value FROM app_settings WHERE key LIKE 'ldap_%'"
  ).all() as Array<{ key: string; value: string }>;

  const config: Record<string, string> = {};
  for (const row of rows) {
    config[row.key] = row.key === 'ldap_bind_password' ? decrypt(row.value) : row.value;
  }

  if (config.ldap_enabled !== 'true') return null;
  if (!config.ldap_url || !config.ldap_base_dn) return null;

  return {
    url: config.ldap_url,
    baseDN: config.ldap_base_dn,
    bindDN: config.ldap_bind_dn || undefined,
    bindPassword: config.ldap_bind_password || undefined,
    userSearchFilter: config.ldap_user_filter || '(uid={{username}})',
    adminGroup: config.ldap_admin_group || 'pdns-admins',
    operatorGroup: config.ldap_operator_group || 'pdns-operators',
  };
}

async function tryLDAPAuth(
  db: ReturnType<typeof getDb>,
  username: string,
  password: string
): Promise<boolean> {
  const ldapConfig = getLDAPConfigFromDB(db);
  if (!ldapConfig) return false;
  try {
    const { createLDAPClientFromConfig } = await import('@/lib/auth/ldap');
    const client = createLDAPClientFromConfig(ldapConfig);
    const result = await client.authenticate(username, password);
    if (!result) return false;

    // Sync LDAP attributes (email, name, avatar, role) on each login. A new role
    // revokes the sessions opened with the previous one.
    const role = client.getUserRole(result.groups);
    db.prepare(
      `UPDATE users SET email = ?, firstname = ?, lastname = ?, avatar = ?, role = ?,
         session_version = session_version + (role <> ?), updated_at = unixepoch()
       WHERE username = ?`
    ).run(result.email, result.firstName, result.lastName, result.avatar || null, role, role, username);

    return true;
  } catch (err) {
    console.error('[LDAP] Auth error:', err);
    return false;
  }
}

async function tryLDAPAuthAndProvision(
  db: ReturnType<typeof getDb>,
  username: string,
  password: string
): Promise<Omit<User, 'created_at' | 'updated_at' | 'active'> | null> {
  const ldapConfig = getLDAPConfigFromDB(db);
  if (!ldapConfig) return null;
  try {
    const { createLDAPClientFromConfig } = await import('@/lib/auth/ldap');
    const client = createLDAPClientFromConfig(ldapConfig);
    const ldapUser = await client.authenticate(username, password);
    if (!ldapUser) return null;

    const role = client.getUserRole(ldapUser.groups);
    const id = crypto.randomUUID();

    // Insert as inactive (pending approval) — admin must activate
    db.prepare(
      `INSERT INTO users (id, username, email, firstname, lastname, role, active, avatar, auth_type)
       VALUES (?, ?, ?, ?, ?, ?, 0, ?, 'ldap')
       ON CONFLICT(username) DO UPDATE SET
         email = excluded.email,
         firstname = excluded.firstname,
         lastname = excluded.lastname,
         avatar = excluded.avatar,
         updated_at = unixepoch()`
    ).run(id, ldapUser.username, ldapUser.email, ldapUser.firstName, ldapUser.lastName, role, ldapUser.avatar || null);

    const row = db.prepare('SELECT * FROM users WHERE username = ?').get(username) as UserRow;
    return {
      id: row.id,
      username: row.username,
      email: row.email,
      firstname: row.firstname,
      lastname: row.lastname,
      role: row.role as UserRole,
    };
  } catch (err) {
    console.error('[LDAP] Auth+provision error:', err);
    return null;
  }
}
