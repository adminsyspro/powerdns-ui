import { NextRequest, NextResponse } from 'next/server';
import { requireAdmin } from '@/lib/auth/authz';
import { errorResponse } from '@/lib/cf-lists/http';
import { logActivity, actorFromRequest } from '@/lib/activity/log';
import { listFlushTargets, createFlushTarget, sanitizeTargetInput } from '@/lib/resolver-flush/store';
import type { UnboundSecrets, HttpSecrets } from '@/lib/resolver-flush/types';
import { parseTargetBody } from '@/lib/resolver-flush/route-input';

// GET /api/resolver-flush/targets — targets without secrets
export async function GET(request: NextRequest) {
  try {
    requireAdmin(request);
    return NextResponse.json(listFlushTargets());
  } catch (e) {
    return errorResponse(e);
  }
}

// POST /api/resolver-flush/targets — { name, kind, enabled?, autoFlush?, config, secrets }
export async function POST(request: NextRequest) {
  try {
    const ctx = requireAdmin(request);
    const body = await request.json().catch(() => null);
    const parsed = parseTargetBody(body);
    if ('error' in parsed) return NextResponse.json({ error: parsed.error }, { status: 400 });
    const clean = sanitizeTargetInput(parsed.kind, parsed.flat, { requireSecrets: true });
    if (clean.error) return NextResponse.json({ error: clean.error }, { status: 400 });
    const created = createFlushTarget({
      name: parsed.name, kind: parsed.kind, enabled: parsed.enabled, autoFlush: parsed.autoFlush,
      config: clean.config, secrets: clean.secrets as UnboundSecrets | HttpSecrets,
    });
    logActivity({
      ...actorFromRequest(request, ctx), action: 'create', resourceType: 'resolver_flush_target',
      resourceId: created.id, resourceName: created.name, details: `Created ${created.kind} flush target`,
    });
    return NextResponse.json(created, { status: 201 });
  } catch (e) {
    return errorResponse(e);
  }
}
