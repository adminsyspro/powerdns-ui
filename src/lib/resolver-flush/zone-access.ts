import type { NextRequest } from 'next/server';
import { getConnectionFromRequest } from '@/lib/pdns-proxy';
import { getAuthContextFromHeaders, canAccessZone, canSeeAllZones, type AuthContext } from '@/lib/auth/authz';
import { getZoneAccountByIdAndServer } from '@/lib/cache/zones';

/**
 * Pure decision: may this caller flush a zone owned by `account`?
 * `account` is null when the zone is not in the cache (scoped roles are then refused).
 */
export function canFlushZone(ctx: AuthContext | null, account: string | null): boolean {
  if (!ctx) return false;
  if (account === null && !canSeeAllZones(ctx.role)) return false;
  return canAccessZone(ctx, account ?? '', 'write-records');
}

/** Never throws. `zoneId` is the PowerDNS zone id (canonical, trailing dot). */
export function canFlushZoneForRequest(request: NextRequest, zoneId: string): boolean {
  try {
    const ctx = getAuthContextFromHeaders(request);
    if (!ctx) return false;
    const conn = getConnectionFromRequest(request);
    return canFlushZone(ctx, getZoneAccountByIdAndServer(conn.url, zoneId));
  } catch {
    return false;
  }
}
