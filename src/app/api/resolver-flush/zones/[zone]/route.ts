import { NextRequest, NextResponse } from 'next/server';
import { authzErrorResponse, getAuthContextFromHeaders, requireAuth } from '@/lib/auth/authz';
import { authorizeZone, canonZone } from '@/lib/integrations/zone-auth';
import { logActivity, actorFromRequest } from '@/lib/activity/log';
import { listActiveFlushTargetsWithSecrets } from '@/lib/resolver-flush/store';
import { flushZoneOnTargets } from '@/lib/resolver-flush/flush';
import { normalizeZoneName } from '@/lib/resolver-flush/zone-name';
import { canFlushZoneForRequest } from '@/lib/resolver-flush/zone-access';

type Ctx = { params: Promise<{ zone: string }> };

function parseZone(raw: string): string | null {
  try { return normalizeZoneName(decodeURIComponent(raw)); } catch { return null; }
}

/** PowerDNS zone id for a normalized name: "/" is stored as "=2F", with a trailing dot. */
function pdnsZoneId(name: string): string {
  return canonZone(name.replace(/\//g, '=2F'));
}

// GET /api/resolver-flush/zones/[zone] — { available }, never an authorization error
export async function GET(request: NextRequest, { params }: Ctx) {
  try {
    const { zone } = await params;
    const name = parseZone(zone);
    if (!name || !canFlushZoneForRequest(request, pdnsZoneId(name))) {
      return NextResponse.json({ available: false });
    }
    return NextResponse.json({ available: listActiveFlushTargetsWithSecrets({ autoOnly: false }).length > 0 });
  } catch {
    return NextResponse.json({ available: false });
  }
}

// POST /api/resolver-flush/zones/[zone] — manual flush on every enabled target
export async function POST(request: NextRequest, { params }: Ctx) {
  try {
    const { zone } = await params;
    const name = parseZone(zone);
    if (!name) return NextResponse.json({ error: 'Invalid zone name' }, { status: 400 });
    authorizeZone(request, pdnsZoneId(name), 'write-records');
    const ctx = requireAuth(getAuthContextFromHeaders(request));
    if (listActiveFlushTargetsWithSecrets({ autoOnly: false }).length === 0) {
      return NextResponse.json({ error: 'No resolver configured' }, { status: 409 });
    }
    const results = await flushZoneOnTargets(name, { autoOnly: false });
    logActivity({
      ...actorFromRequest(request, ctx), action: 'sync', resourceType: 'zone',
      resourceId: name, resourceName: name,
      details: `Resolver cache flush: ${name}: ${results.map((r) => `${r.targetName}: ${r.ok ? 'ok' : r.message}`).join('; ')}`,
    });
    return NextResponse.json(results);
  } catch (e) {
    return authzErrorResponse(e);
  }
}
