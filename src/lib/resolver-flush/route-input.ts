import type { FlushTargetKind, HttpSecrets, UnboundSecrets } from './types';
import { sanitizeTargetInput, type FlushTargetView } from './store';
import { normalizeZoneName, toPdnsZoneId } from './zone-name';

const MAX_NAME = 100;

/**
 * Splits a route body `{ name, kind, enabled?, autoFlush?, config, secrets }` into the
 * flat object `sanitizeTargetInput` expects. Error messages never echo input values.
 * `kind` is returned untouched (validated by sanitizeTargetInput on POST; ignored on PUT).
 */
export function parseTargetBody(
  body: unknown, opts: { nameOptional?: boolean } = {},
): { error: string } | { name: string; kind: FlushTargetKind; enabled?: boolean; autoFlush?: boolean; flat: Record<string, unknown> } {
  if (!body || typeof body !== 'object' || Array.isArray(body)) return { error: 'Invalid request body' };
  const b = body as Record<string, unknown>;
  const name = typeof b.name === 'string' ? b.name.trim() : '';
  if (!name && !opts.nameOptional) return { error: 'name is required' };
  if (name.length > MAX_NAME) return { error: `name must be at most ${MAX_NAME} characters` };
  for (const f of ['enabled', 'autoFlush'] as const) {
    if (b[f] !== undefined && typeof b[f] !== 'boolean') return { error: `${f} must be a boolean` };
  }
  for (const f of ['config', 'secrets'] as const) {
    const v = b[f];
    if (v !== undefined && (v === null || typeof v !== 'object' || Array.isArray(v))) return { error: `${f} must be an object` };
  }
  return {
    name, kind: b.kind as FlushTargetKind,
    enabled: b.enabled as boolean | undefined, autoFlush: b.autoFlush as boolean | undefined,
    // Merge order: secrets override config keys on collision (the two sets of field names are disjoint in practice).
    flat: { ...(b.config as object | undefined), ...(b.secrets as object | undefined) },
  };
}

export interface TargetPatch {
  name?: string; enabled?: boolean; autoFlush?: boolean;
  config?: ReturnType<typeof sanitizeTargetInput>['config'];
  secrets?: Partial<UnboundSecrets & HttpSecrets>;
}

/**
 * Pure PUT decision. Validation always uses the STORED kind (a `kind` in the body is ignored),
 * so secrets of the wrong kind are dropped. Without `config` in the body the stored config is
 * kept untouched; with it, the body is merged over the stored config (body wins).
 */
export function buildTargetUpdate(stored: FlushTargetView, body: unknown): { patch: TargetPatch; error?: string } {
  const parsed = parseTargetBody(body, { nameOptional: true });
  if ('error' in parsed) return { patch: {}, error: parsed.error };
  const b = body as Record<string, unknown>;
  const flat = { ...(stored.config as unknown as Record<string, unknown>), ...parsed.flat };
  const clean = sanitizeTargetInput(stored.kind, flat, { requireSecrets: false });
  if (clean.error) return { patch: {}, error: clean.error };
  const patch: TargetPatch = {};
  if (parsed.name) patch.name = parsed.name;
  if (parsed.enabled !== undefined) patch.enabled = parsed.enabled;
  if (parsed.autoFlush !== undefined) patch.autoFlush = parsed.autoFlush;
  if (b.config !== undefined) patch.config = clean.config;
  if (Object.keys(clean.secrets).length > 0) patch.secrets = clean.secrets;
  return { patch };
}

/** Decode + normalize a zone URL segment; the one value used for both authorization and flushing. */
export function resolveZoneParam(raw: string): { name: string; pdnsId: string } | null {
  let name: string | null;
  try { name = normalizeZoneName(decodeURIComponent(raw)); } catch { return null; }
  if (!name) return null;
  return { name, pdnsId: toPdnsZoneId(name) };
}

/** Coarse per-target message for callers who must not see internal details. */
export function coarseFlushMessage(msg: string, ok: boolean): string {
  if (ok) return 'ok';
  const m = String(msg ?? '');
  if (m.includes('timeout')) return 'timeout';
  const h = /^HTTP (\d{3})/.exec(m);
  if (h) return `HTTP ${h[1]}`;
  return 'failed';
}
