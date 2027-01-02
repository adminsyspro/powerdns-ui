import { cookies } from 'next/headers';
import type { NextRequest, NextResponse } from 'next/server';
import { SignJWT, jwtVerify } from 'jose';
import type { User, UserRole } from '@/types/powerdns';
import { getDb } from '@/lib/cache/db';

const JWT_SECRET = new TextEncoder().encode(
  process.env.AUTH_SECRET || 'your-secret-key-change-in-production'
);
const COOKIE_NAME = 'pdns-session';
const SESSION_DURATION = 24 * 60 * 60 * 1000; // 24 hours

export interface SessionPayload {
  userId: string;
  username: string;
  email: string;
  role: UserRole;
  groupSlugs: string[]; // snapshot of the user's group slugs at login time
  sv: number;           // users.session_version at login time (force-logout check)
  exp: number;
}

function readSessionExtras(userId: string): { groupSlugs: string[]; sv: number } {
  const db = getDb();
  const rows = db
    .prepare(
      `SELECT DISTINCT g.slug AS slug
         FROM user_groups ug
         JOIN "groups" g ON g.id = ug.group_id
        WHERE ug.user_id = ?`
    )
    .all(userId) as Array<{ slug: string }>;
  const svRow = db
    .prepare('SELECT session_version FROM users WHERE id = ?')
    .get(userId) as { session_version: number } | undefined;
  return { groupSlugs: rows.map((r) => r.slug), sv: svRow?.session_version ?? 0 };
}

export async function createSession(user: Omit<User, 'created_at' | 'updated_at' | 'active'>): Promise<string> {
  const exp = Math.floor((Date.now() + SESSION_DURATION) / 1000);
  const { groupSlugs, sv } = readSessionExtras(user.id);

  const token = await new SignJWT({
    userId: user.id,
    username: user.username,
    email: user.email,
    role: user.role,
    groupSlugs,
    sv,
  })
    .setProtectedHeader({ alg: 'HS256' })
    .setIssuedAt()
    .setExpirationTime(exp)
    .sign(JWT_SECRET);

  return token;
}

export async function verifySession(token: string): Promise<SessionPayload | null> {
  try {
    const { payload } = await jwtVerify(token, JWT_SECRET);
    return payload as unknown as SessionPayload;
  } catch {
    return null;
  }
}

export async function getSession(): Promise<SessionPayload | null> {
  const cookieStore = await cookies();
  const token = cookieStore.get(COOKIE_NAME)?.value;
  
  if (!token) {
    return null;
  }

  return verifySession(token);
}

/**
 * The request's session, checked against the DB: null when the JWT is missing or
 * invalid, the user is gone/disabled, or the session has been revoked. The role
 * is the current one from the DB.
 */
export async function getActiveSession(request: NextRequest): Promise<SessionPayload | null> {
  const token = request.cookies.get(COOKIE_NAME)?.value;
  const session = token ? await verifySession(token) : null;
  if (!session) return null;
  const row = getDb()
    .prepare('SELECT session_version, role FROM users WHERE id = ? AND active = 1')
    .get(session.userId) as { session_version: number; role: UserRole } | undefined;
  if (!row || row.session_version !== (session.sv ?? 0)) return null;
  return { ...session, role: row.role };
}

function sessionCookieOptions() {
  return {
    httpOnly: true,
    secure: process.env.FORCE_HTTPS === 'true',
    sameSite: 'lax' as const,
    maxAge: SESSION_DURATION / 1000,
    path: '/',
  };
}

export async function setSessionCookie(token: string): Promise<void> {
  const cookieStore = await cookies();
  cookieStore.set(COOKIE_NAME, token, sessionCookieOptions());
}

/**
 * Sign the caller in again on `response` after a change to their own account
 * revoked their sessions: this browser stays signed in, the others do not.
 */
export async function renewSessionOn(
  response: NextResponse,
  user: Parameters<typeof createSession>[0]
): Promise<void> {
  response.cookies.set(COOKIE_NAME, await createSession(user), sessionCookieOptions());
}

export async function clearSession(): Promise<void> {
  const cookieStore = await cookies();
  cookieStore.delete(COOKIE_NAME);
}

export function requireRole(session: SessionPayload | null, ...roles: UserRole[]): boolean {
  if (!session) return false;
  return roles.includes(session.role);
}

export function isAdmin(session: SessionPayload | null): boolean {
  return requireRole(session, 'Administrator');
}

export function isOperatorOrAdmin(session: SessionPayload | null): boolean {
  return requireRole(session, 'Administrator', 'Operator');
}
