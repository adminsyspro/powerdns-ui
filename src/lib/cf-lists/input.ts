import type { ListRule } from './types';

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
