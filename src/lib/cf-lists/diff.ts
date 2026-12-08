import { createHash } from 'node:crypto';

export interface ListDiff { toAdd: string[]; toRemove: string[] }
export interface Thresholds { maxRemovals: number; maxChangePct: number }
export type GuardResult =
  | { ok: true }
  | { ok: false; kind: 'invalid-source' | 'blocked'; reason: string };

/**
 * Code-unit string order (what Array.prototype.sort does by default), spelled
 * out so it never depends on the locale: hostnames are ASCII and the order
 * feeds diffToken, which must be stable.
 */
export function compareStrings(a: string, b: string): number {
  if (a < b) return -1;
  if (a > b) return 1;
  return 0;
}

/** Sorted, de-duplicated difference between the desired and the current hostname sets. */
export function computeDiff(desired: Iterable<string>, current: Iterable<string>): ListDiff {
  const want = new Set(desired);
  const have = new Set(current);
  const toAdd = [...want].filter((h) => !have.has(h)).sort(compareStrings);
  const toRemove = [...have].filter((h) => !want.has(h)).sort(compareStrings);
  return { toAdd, toRemove };
}

export function isEmptyDiff(d: ListDiff): boolean {
  return d.toAdd.length === 0 && d.toRemove.length === 0;
}

/** Refuses to act on a PDNS source that is empty while the list is not, or that was truncated. */
export function checkSource(s: { desiredCount: number; currentCount: number; truncated: boolean }): GuardResult {
  if (s.truncated) {
    return { ok: false, kind: 'invalid-source', reason: 'PDNS search result was truncated' };
  }
  if (s.desiredCount === 0 && s.currentCount > 0) {
    return { ok: false, kind: 'invalid-source', reason: 'PDNS source is empty but the Cloudflare list is not' };
  }
  return { ok: true };
}

/** Blocks a diff that removes too many entries or changes too large a share of the list. */
export function checkThresholds(d: ListDiff, currentCount: number, t: Thresholds): GuardResult {
  const removals = d.toRemove.length;
  if (removals > t.maxRemovals) {
    return { ok: false, kind: 'blocked', reason: `${removals} removals > threshold ${t.maxRemovals}` };
  }
  if (currentCount > 0) {
    const changePct = ((d.toAdd.length + d.toRemove.length) * 100) / currentCount;
    if (changePct > t.maxChangePct) {
      return {
        ok: false,
        kind: 'blocked',
        reason: `${changePct.toFixed(1)} % change > threshold ${t.maxChangePct} %`,
      };
    }
  }
  return { ok: true };
}

/** Stable fingerprint of a diff, used to match an approved plan with the change applied later. */
export function diffToken(d: ListDiff): string {
  return createHash('sha256').update(JSON.stringify(d)).digest('hex');
}
