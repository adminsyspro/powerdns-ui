import type { ListRule } from './types';
import { compareStrings } from './diff';
import type { ListSync, ListMode } from './store';

/** Accepts an array of strings, or one string separated by spaces/commas/newlines. */
export function sanitizeIps(raw: unknown): string[] {
  const parts = Array.isArray(raw) ? raw : typeof raw === 'string' ? raw.split(/[\s,]+/) : [];
  return parts.map(p => String(p ?? '').trim()).filter(Boolean);
}

export function sanitizeRule(raw: unknown): ListRule {
  const r = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
  const subnet = typeof r.subnet === 'string' ? r.subnet.trim() : '';
  return {
    ips: sanitizeIps(r.ips),
    subnet: subnet || undefined,
    wwwApex: typeof r.wwwApex === 'boolean' ? r.wwwApex : true,
  };
}

/** Positive integer within [1, max], otherwise undefined (caller falls back to the default). */
export function sanitizePositiveInt(raw: unknown, max = Number.MAX_SAFE_INTEGER): number | undefined {
  const n = typeof raw === 'string' && raw.trim() !== '' ? Number(raw) : raw;
  return typeof n === 'number' && Number.isInteger(n) && n >= 1 && n <= max ? n : undefined;
}

export type ThresholdsInput = { maxRemovals?: number; maxChangePct?: number };

function parseIntIn(raw: unknown, min: number, max: number): number | null {
  const n = typeof raw === 'string' && raw.trim() !== '' ? Number(raw) : raw;
  return typeof n === 'number' && Number.isInteger(n) && n >= min && n <= max ? n : null;
}

/**
 * Thresholds from a request body. Absent (undefined/null/empty string) values are
 * left undefined (caller keeps the default or the current value); present but
 * invalid values return an error.
 * maxRemovals: integer >= 0 (0 sends every removal to pending); maxChangePct: integer 1..100.
 */
export function parseThresholds(body: { maxRemovals?: unknown; maxChangePct?: unknown }): { value: ThresholdsInput; error?: string } {
  const absent = (v: unknown) => v === undefined || v === null || (typeof v === 'string' && v.trim() === '');
  const value: ThresholdsInput = {};
  if (!absent(body.maxRemovals)) {
    const n = parseIntIn(body.maxRemovals, 0, Number.MAX_SAFE_INTEGER);
    if (n === null) return { value, error: 'maxRemovals must be an integer >= 0' };
    value.maxRemovals = n;
  }
  if (!absent(body.maxChangePct)) {
    const n = parseIntIn(body.maxChangePct, 1, 100);
    if (n === null) return { value, error: 'maxChangePct must be an integer between 1 and 100' };
    value.maxChangePct = n;
  }
  return { value };
}

/** Semantic rule equality: order of ips does not matter. */
export function sameRule(a: ListRule, b: ListRule): boolean {
  const ips = (r: ListRule) => [...r.ips].sort(compareStrings).join('\n');
  return ips(a) === ips(b) && (a.subnet || '') === (b.subnet || '') && a.wwwApex === b.wwwApex;
}

export interface ListSyncUpdate {
  connectionId?: string; rule?: ListRule; mode?: ListMode; maxRemovals?: number; maxChangePct?: number;
}

/**
 * PUT decision: which patch to apply to `current`. A rule or connection change
 * always puts the list back in simulate. Switching a non-auto list to auto
 * (result mode) requires body.cronStopped === true.
 */
export function decideListSyncUpdate(
  current: ListSync,
  body: { mode?: unknown; cronStopped?: unknown; maxRemovals?: unknown; maxChangePct?: unknown },
  next: { connectionId?: string; rule?: ListRule },
): { patch: ListSyncUpdate; error?: string } {
  const patch: ListSyncUpdate = {};
  if (next.connectionId !== undefined) patch.connectionId = next.connectionId;
  if (next.rule !== undefined) patch.rule = next.rule;

  let mode: ListMode | undefined;
  if (body.mode !== undefined) {
    if (body.mode !== 'simulate' && body.mode !== 'auto') return { patch, error: 'mode must be "simulate" or "auto"' };
    mode = body.mode;
  }
  const ruleChanged = next.rule !== undefined && !sameRule(next.rule, current.rule);
  const connChanged = next.connectionId !== undefined && next.connectionId !== current.connectionId;
  if (ruleChanged || connChanged) mode = 'simulate';
  if (mode === 'auto' && current.mode !== 'auto' && body.cronStopped !== true) {
    return { patch, error: 'Switching to auto requires cronStopped: true. The legacy cron job that updates this list must be stopped first, '
      + 'otherwise both writers would fight over the same list.' };
  }
  if (mode !== undefined) patch.mode = mode;

  const t = parseThresholds(body);
  if (t.error) return { patch, error: t.error };
  Object.assign(patch, t.value);
  return { patch };
}
