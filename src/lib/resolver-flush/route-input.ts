import type { FlushTargetKind } from './types';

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
    flat: { ...(b.config as object | undefined), ...(b.secrets as object | undefined) },
  };
}
