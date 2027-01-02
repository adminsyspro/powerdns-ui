import { NextRequest } from 'next/server';
import { pdnsProxy, forwardPdnsResponse, getConnectionFromRequest } from '@/lib/pdns-proxy';
import { getAuthContextFromHeaders, requireAuth, canSeeAllZones, canAccessZone, AuthzError, authzErrorResponse } from '@/lib/auth/authz';
import { getZoneAccountByIdAndServer } from '@/lib/cache/zones';
import type { SearchResult } from '@/types/powerdns';

// PowerDNS applies `max` before results are limited to the caller's zones, so
// scoped searches ask for more and are cut to the requested size afterwards.
const SCOPED_SEARCH_MAX = 5000;

// GET /api/pdns/search?q=...&max=...&object_type=... - Search zones/records/comments,
// limited to the caller's own zones unless they may see every zone.
export async function GET(request: NextRequest) {
  try {
    const ctx = requireAuth(getAuthContextFromHeaders(request));
    const scoped = !canSeeAllZones(ctx.role);
    const conn = getConnectionFromRequest(request);
    const { searchParams } = new URL(request.url);
    const q = searchParams.get('q') || '';
    const max = searchParams.get('max') || '100';
    const objectType = searchParams.get('object_type');

    const params = new URLSearchParams({ q, max: scoped ? String(SCOPED_SEARCH_MAX) : max });
    if (objectType && objectType !== 'all') {
      params.set('object_type', objectType);
    }

    const response = await pdnsProxy(
      request,
      `/servers/${conn.serverId}/search-data?${params}`
    );
    if (!scoped || !response.ok) return forwardPdnsResponse(response);

    const readable = new Map<string, boolean>();
    const canRead = (zoneId: string) => {
      let allowed = readable.get(zoneId);
      if (allowed === undefined) {
        allowed = canAccessZone(ctx, getZoneAccountByIdAndServer(conn.url, zoneId) ?? '', 'read');
        readable.set(zoneId, allowed);
      }
      return allowed;
    };
    const results = (await response.json()) as SearchResult[];
    return Response.json(results.filter((r) => canRead(r.zone_id)).slice(0, Number.parseInt(max) || 100));
  } catch (error) {
    if (error instanceof AuthzError) return authzErrorResponse(error);
    const message = error instanceof Error ? error.message : 'Unknown error';
    return Response.json({ error: message }, { status: 502 });
  }
}
