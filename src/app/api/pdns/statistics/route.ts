import { NextRequest } from 'next/server';
import { pdnsProxy, forwardPdnsResponse, getConnectionFromRequest } from '@/lib/pdns-proxy';
import { getAuthContextFromHeaders, requireAuth, canSeeAllZones, AuthzError, authzErrorResponse } from '@/lib/auth/authz';

// GET /api/pdns/statistics - Get server statistics. Everyone gets the plain
// counters (dashboard); the detailed lists, which include queried names and
// client IPs, are for administrators and operators.
export async function GET(request: NextRequest) {
  try {
    const ctx = requireAuth(getAuthContextFromHeaders(request));
    const conn = getConnectionFromRequest(request);
    const response = await pdnsProxy(request, `/servers/${conn.serverId}/statistics`);
    if (canSeeAllZones(ctx.role) || !response.ok) return forwardPdnsResponse(response);

    const items = (await response.json()) as { type: string }[];
    return Response.json(items.filter((item) => item.type === 'StatisticItem'));
  } catch (error) {
    if (error instanceof AuthzError) return authzErrorResponse(error);
    const message = error instanceof Error ? error.message : 'Unknown error';
    return Response.json({ error: message }, { status: 502 });
  }
}
