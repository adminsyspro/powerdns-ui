import { randomUUID } from 'crypto';
import type Database from 'better-sqlite3';
import { getDb } from '@/lib/cache/db';
import { encrypt, decryptStrict } from '@/lib/crypto';
import { buildFlushUrl } from './http-target';
import type {
  FlushTargetKind, HttpConfig, HttpMethod, HttpSecrets, UnboundConfig, UnboundSecrets, FlushResult,
} from './types';

type Db = Database.Database;

export interface FlushTargetView {
  id: string; name: string; kind: FlushTargetKind; enabled: boolean; autoFlush: boolean;
  config: UnboundConfig | HttpConfig; // serverCert and caCert are public
  hasClientCert: boolean; hasClientKey: boolean; hasPassword: boolean;
  lastTestAt: number | null; lastTestOk: boolean | null; lastTestMsg: string | null;
}
export interface FlushTargetFull extends FlushTargetView { secrets: UnboundSecrets | HttpSecrets }

type AnySecrets = Partial<UnboundSecrets & HttpSecrets>;

interface Row {
  id: string; name: string; kind: string; enabled: number; auto_flush: number;
  config: string; secrets: string | null;
  last_test_at: number | null; last_test_ok: number | null; last_test_msg: string | null;
}

const HTTP_METHODS: readonly HttpMethod[] = ['GET', 'POST', 'DELETE'];
const DEFAULT_UNBOUND_PORT = 8953;

/** JSON.parse that never throws: corrupt stored values fall back instead of breaking listings. */
function safeParse<T>(value: string | null, fallback: T): T {
  if (value === null) return fallback;
  try {
    const v = JSON.parse(value) as T;
    return v === null || v === undefined ? fallback : v;
  } catch {
    return fallback;
  }
}

export function initResolverFlushSchema(db: Db): void {
  db.exec(`
    CREATE TABLE IF NOT EXISTS resolver_flush_targets (
      id            TEXT PRIMARY KEY,
      name          TEXT NOT NULL,
      kind          TEXT NOT NULL,
      enabled       INTEGER NOT NULL DEFAULT 1,
      auto_flush    INTEGER NOT NULL DEFAULT 1,
      config        TEXT NOT NULL,
      secrets       TEXT,
      last_test_at  INTEGER,
      last_test_ok  INTEGER,
      last_test_msg TEXT,
      created_at    INTEGER NOT NULL DEFAULT (unixepoch()),
      updated_at    INTEGER NOT NULL DEFAULT (unixepoch())
    );
  `);
}

/** Undecryptable or corrupt secrets yield an empty object rather than throwing. */
function readSecrets(raw: string | null): AnySecrets {
  if (!raw) return {};
  try {
    const parsed = JSON.parse(decryptStrict(raw)) as unknown;
    return parsed && typeof parsed === 'object' ? (parsed as AnySecrets) : {};
  } catch {
    return {};
  }
}

function toView(r: Row, secrets: AnySecrets): FlushTargetView {
  return {
    id: r.id, name: r.name, kind: r.kind as FlushTargetKind,
    enabled: r.enabled === 1, autoFlush: r.auto_flush === 1,
    config: safeParse<UnboundConfig | HttpConfig>(r.config, {} as UnboundConfig),
    hasClientCert: !!secrets.clientCert, hasClientKey: !!secrets.clientKey, hasPassword: !!secrets.password,
    lastTestAt: r.last_test_at,
    lastTestOk: r.last_test_ok === null ? null : r.last_test_ok === 1,
    lastTestMsg: r.last_test_msg,
  };
}

function rowToView(r: Row): FlushTargetView { return toView(r, readSecrets(r.secrets)); }

function rowToFull(r: Row): FlushTargetFull {
  const secrets = readSecrets(r.secrets);
  return { ...toView(r, secrets), secrets: secrets as UnboundSecrets | HttpSecrets };
}

export function listFlushTargets(db: Db = getDb()): FlushTargetView[] {
  return (db.prepare('SELECT * FROM resolver_flush_targets ORDER BY name, created_at').all() as Row[]).map(rowToView);
}

export function getFlushTarget(id: string, db: Db = getDb()): FlushTargetView | undefined {
  const r = db.prepare('SELECT * FROM resolver_flush_targets WHERE id = ?').get(id) as Row | undefined;
  return r ? rowToView(r) : undefined;
}

/** Includes secrets and ignores `enabled`: a disabled target must still be testable. */
export function getFlushTargetWithSecrets(id: string, db: Db = getDb()): FlushTargetFull | undefined {
  const r = db.prepare('SELECT * FROM resolver_flush_targets WHERE id = ?').get(id) as Row | undefined;
  return r ? rowToFull(r) : undefined;
}

export function listActiveFlushTargetsWithSecrets(opts: { autoOnly: boolean }, db: Db = getDb()): FlushTargetFull[] {
  const where = opts.autoOnly ? 'enabled = 1 AND auto_flush = 1' : 'enabled = 1';
  return (db.prepare(`SELECT * FROM resolver_flush_targets WHERE ${where} ORDER BY name, created_at`).all() as Row[]).map(rowToFull);
}

/** Counts enabled targets without decrypting any secret. */
export function countActiveFlushTargets(db: Db = getDb()): number {
  return (db.prepare('SELECT COUNT(*) AS n FROM resolver_flush_targets WHERE enabled = 1').get() as { n: number }).n;
}

export function createFlushTarget(input: {
  name: string; kind: FlushTargetKind; enabled?: boolean; autoFlush?: boolean;
  config: UnboundConfig | HttpConfig; secrets: UnboundSecrets | HttpSecrets;
}, db: Db = getDb()): FlushTargetView {
  const id = randomUUID();
  db.prepare(
    `INSERT INTO resolver_flush_targets (id, name, kind, enabled, auto_flush, config, secrets)
     VALUES (?,?,?,?,?,?,?)`
  ).run(id, input.name, input.kind, input.enabled === false ? 0 : 1, input.autoFlush === false ? 0 : 1,
    JSON.stringify(input.config), encrypt(JSON.stringify(input.secrets ?? {})));
  return getFlushTarget(id, db)!;
}

export function updateFlushTarget(id: string, patch: {
  name?: string; enabled?: boolean; autoFlush?: boolean;
  config?: UnboundConfig | HttpConfig; secrets?: AnySecrets;
}, db: Db = getDb()): FlushTargetView | undefined {
  const row = db.prepare('SELECT * FROM resolver_flush_targets WHERE id = ?').get(id) as Row | undefined;
  if (!row) return undefined;
  const sets: string[] = [];
  const vals: (string | number)[] = [];
  if (patch.name !== undefined) { sets.push('name = ?'); vals.push(patch.name); }
  if (patch.enabled !== undefined) { sets.push('enabled = ?'); vals.push(patch.enabled ? 1 : 0); }
  if (patch.autoFlush !== undefined) { sets.push('auto_flush = ?'); vals.push(patch.autoFlush ? 1 : 0); }
  if (patch.config !== undefined) { sets.push('config = ?'); vals.push(JSON.stringify(patch.config)); }
  if (patch.secrets !== undefined) {
    // An absent or empty secret keeps the stored value.
    const merged: AnySecrets = { ...readSecrets(row.secrets) };
    for (const [k, v] of Object.entries(patch.secrets)) {
      if (typeof v === 'string' && v !== '') (merged as Record<string, string>)[k] = v;
    }
    sets.push('secrets = ?'); vals.push(encrypt(JSON.stringify(merged)));
  }
  if (sets.length) {
    sets.push('updated_at = unixepoch()');
    db.prepare(`UPDATE resolver_flush_targets SET ${sets.join(', ')} WHERE id = ?`).run(...vals, id);
  }
  return getFlushTarget(id, db);
}

export function deleteFlushTarget(id: string, db: Db = getDb()): void {
  db.prepare('DELETE FROM resolver_flush_targets WHERE id = ?').run(id);
}

export function recordTestResult(id: string, r: FlushResult, db: Db = getDb()): void {
  db.prepare(
    'UPDATE resolver_flush_targets SET last_test_at = unixepoch(), last_test_ok = ?, last_test_msg = ?, updated_at = unixepoch() WHERE id = ?'
  ).run(r.ok ? 1 : 0, r.message, id);
}

function str(v: unknown): string { return typeof v === 'string' ? v.trim() : ''; }
function isPem(v: string): boolean { return v.trim().startsWith('-----BEGIN'); }

/** Validates untrusted route input. Error messages never echo the offending value. */
export function sanitizeTargetInput(
  kind: unknown, body: unknown, opts: { requireSecrets: boolean } = { requireSecrets: true },
): { config: UnboundConfig | HttpConfig; secrets: AnySecrets; error?: string } {
  const fail = (error: string) => ({ config: {} as UnboundConfig, secrets: {} as AnySecrets, error });
  if (kind !== 'unbound' && kind !== 'http') return fail("kind must be 'unbound' or 'http'");
  if (!body || typeof body !== 'object') return fail('Invalid request body');
  const b = body as Record<string, unknown>;

  if (kind === 'unbound') {
    const host = str(b.host);
    if (!host) return fail('host is required');
    let port = DEFAULT_UNBOUND_PORT;
    if (b.port !== undefined && b.port !== null && b.port !== '') {
      port = typeof b.port === 'string' && /^\d+$/.test(b.port) ? Number(b.port) : (b.port as number);
      if (typeof port !== 'number' || !Number.isInteger(port) || port < 1 || port > 65535) {
        return fail('port must be an integer between 1 and 65535');
      }
    }
    const serverCert = str(b.serverCert);
    if (!isPem(serverCert)) return fail('serverCert must be a PEM certificate');
    const secrets: AnySecrets = {};
    for (const field of ['clientCert', 'clientKey'] as const) {
      const v = str(b[field]);
      if (v === '') {
        if (opts.requireSecrets) return fail(`${field} is required`);
        continue;
      }
      if (!isPem(v)) return fail(`${field} must be PEM encoded`);
      secrets[field] = v;
    }
    return { config: { host, port, serverCert }, secrets };
  }

  const urlTemplate = str(b.urlTemplate);
  try {
    buildFlushUrl(urlTemplate, 'example.com');
  } catch (e) {
    return fail(`Invalid urlTemplate: ${e instanceof Error ? e.message : 'rejected'}`);
  }
  const method = (b.method === undefined || b.method === null || b.method === '' ? 'GET' : b.method) as HttpMethod;
  if (!HTTP_METHODS.includes(method)) return fail('method must be GET, POST or DELETE');
  const config: HttpConfig = { urlTemplate, method };
  const username = str(b.username);
  if (username) config.username = username;
  const caCert = str(b.caCert);
  if (caCert) {
    if (!isPem(caCert)) return fail('caCert must be a PEM certificate');
    config.caCert = caCert;
  }
  const secrets: AnySecrets = {};
  if (typeof b.password === 'string' && b.password !== '') secrets.password = b.password;
  return { config, secrets };
}
