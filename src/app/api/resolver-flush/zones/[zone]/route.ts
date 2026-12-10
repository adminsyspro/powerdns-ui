import { NextRequest, NextResponse } from 'next/server';
import { authzErrorResponse } from '@/lib/auth/authz';
import { authorizeZone } from '@/lib/integrations/zone-auth';
import { logActivity, actorFromRequest } from '@/lib/activity/log';
import { countActiveFlushTargets } from '@/lib/resolver-flush/store';
import { flushZoneOnTargets } from '@/lib/resolver-flush/flush';
import { resolveZoneParam, coarseFlushMessage } from '@/lib/resolver-flush/route-input';
import { canFlushZoneForRequest } from '@/lib/resolver-flush/zone-access';

type Ctx = { params: Promise<{ zone: string }> };

// GET /api/resolver-flush/zones/[zone] — { available }, never an authorization error
export async function GET(request: NextRequest, { params }: Ctx) {
  try {
    const { zone } = await params;
    const z = resolveZoneParam(zone);
    if (!z || !canFlushZoneForRequest(request, z.pdnsId)) {
      return NextResponse.json({ available: false });
    }
    return NextResponse.json({ available: countActiveFlushTargets() > 0 });
  } catch {
    return NextResponse.json({ available: false });
  }
}

// POST /api/resolver-flush/zones/[zone] — manual flush on every enabled target
export async function POST(request: NextRequest, { params }: Ctx) {
  try {
    const { zone } = await params;
    const z = resolveZoneParam(zone);
    if (!z) return NextResponse.json({ error: 'Invalid zone name' }, { status: 400 });
    const { name } = z;
    const ctx = authorizeZone(request, z.pdnsId, 'write-records');
    if (countActiveFlushTargets() === 0) {
      return NextResponse.json({ error: 'No resolver configured' }, { status: 409 });
    }
    const results = await flushZoneOnTargets(name, { autoOnly: false });
    logActivity({
      ...actorFromRequest(request, ctx), action: 'sync', resourceType: 'zone',
      resourceId: name, resourceName: name,
      details: `Resolver cache flush: ${name}: ${results.map((r) => `${r.targetName}: ${r.ok ? 'ok' : r.message}`).join('; ')}`,
    });
    // Raw messages can expose internal hosts/ports or upstream API bodies: staff only.
    if (ctx.role === 'Administrator' || ctx.role === 'Operator') return NextResponse.json(results);
    return NextResponse.json(results.map((r) => ({ ...r, message: coarseFlushMessage(r.message, r.ok) })));
  } catch (e) {
    return authzErrorResponse(e);
  }
}
