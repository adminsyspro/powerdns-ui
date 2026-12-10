import { NextRequest, NextResponse } from 'next/server';
import { getAuthContextFromHeaders, requireAuth, requireCreateInGroup, canSeeAllZones, AuthzError, authzErrorResponse } from '@/lib/auth/authz';
import { afterZoneWrite } from '@/lib/zone-write-hooks';

const PDNS_API_URL = process.env.PDNS_API_URL || 'http://localhost:8081';
const PDNS_API_KEY = process.env.PDNS_API_KEY || '';

async function pdnsRequest(
  endpoint: string,
  options: RequestInit = {}
): Promise<Response> {
  const url = `${PDNS_API_URL}/api/v1${endpoint}`;

  return fetch(url, {
    ...options,
    headers: {
      'X-API-Key': PDNS_API_KEY,
      'Content-Type': 'application/json',
      ...options.headers,
    },
  });
}

// GET /api/zones - List all zones
export async function GET(request: NextRequest) {
  try {
    const ctx = requireAuth(getAuthContextFromHeaders(request));

    const response = await pdnsRequest('/servers/localhost/zones');
    const data = await response.json();

    if (!response.ok) {
      return NextResponse.json(data, { status: response.status });
    }

    const visible = canSeeAllZones(ctx.role)
      ? data
      : (data as Array<{ account?: string }>).filter((z) => z.account && ctx.groupSlugs.includes(z.account));

    return NextResponse.json(visible);
  } catch (e) {
    if (e instanceof AuthzError) return authzErrorResponse(e);
    const message = e instanceof Error ? e.message : 'Unknown error';
    return NextResponse.json({ error: message }, { status: 500 });
  }
}

// POST /api/zones - Create a new zone
export async function POST(request: NextRequest) {
  try {
    const body = await request.json();

    const ctx = getAuthContextFromHeaders(request);
    const account = typeof body.account === 'string' ? body.account.trim() : '';
    requireCreateInGroup(ctx, account);
    body.account = account; // forward exactly the authorized account (prevents type-confusion)

    const response = await pdnsRequest('/servers/localhost/zones', {
      method: 'POST',
      body: JSON.stringify(body),
    });

    const data = await response.json();

    if (!response.ok) {
      return NextResponse.json(data, { status: response.status });
    }

    try { afterZoneWrite({ serverUrl: PDNS_API_URL, zone: typeof body?.name === 'string' ? body.name : (typeof data?.name === 'string' ? data.name : null) }); } catch { /* never block the response */ }
    return NextResponse.json(data, { status: 201 });
  } catch (e) {
    if (e instanceof AuthzError) return authzErrorResponse(e);
    const message = e instanceof Error ? e.message : 'Unknown error';
    return NextResponse.json({ error: message }, { status: 500 });
  }
}
