import { NextRequest, NextResponse } from 'next/server';
import { requireAdmin } from '@/lib/auth/authz';
import { errorResponse } from '@/lib/cf-lists/http';
import { logActivity, actorFromRequest } from '@/lib/activity/log';
import { getFlushTarget, updateFlushTarget, deleteFlushTarget, sanitizeTargetInput } from '@/lib/resolver-flush/store';
import { parseTargetBody } from '@/lib/resolver-flush/route-input';

type Ctx = { params: Promise<{ id: string }> };

// PUT /api/resolver-flush/targets/[id] — kind is immutable; an empty secret keeps the stored value
export async function PUT(request: NextRequest, { params }: Ctx) {
  try {
    const ctx = requireAdmin(request);
    const { id } = await params;
    const stored = getFlushTarget(id);
    if (!stored) return NextResponse.json({ error: 'Target not found' }, { status: 404 });
    const body = await request.json().catch(() => null);
    const parsed = parseTargetBody(body, { nameOptional: true });
    if ('error' in parsed) return NextResponse.json({ error: parsed.error }, { status: 400 });
    // Always validate with the STORED kind so secrets of the wrong kind can never be attached.
    const clean = sanitizeTargetInput(stored.kind, parsed.flat, { requireSecrets: false });
    if (clean.error) return NextResponse.json({ error: clean.error }, { status: 400 });
    const updated = updateFlushTarget(id, {
      name: parsed.name || undefined, enabled: parsed.enabled, autoFlush: parsed.autoFlush,
      config: clean.config, secrets: clean.secrets,
    });
    if (!updated) return NextResponse.json({ error: 'Target not found' }, { status: 404 });
    logActivity({
      ...actorFromRequest(request, ctx), action: 'update', resourceType: 'resolver_flush_target',
      resourceId: updated.id, resourceName: updated.name, details: `Updated ${updated.kind} flush target`,
    });
    return NextResponse.json(updated);
  } catch (e) {
    return errorResponse(e);
  }
}

// DELETE /api/resolver-flush/targets/[id]
export async function DELETE(request: NextRequest, { params }: Ctx) {
  try {
    const ctx = requireAdmin(request);
    const { id } = await params;
    const stored = getFlushTarget(id);
    if (!stored) return NextResponse.json({ error: 'Target not found' }, { status: 404 });
    deleteFlushTarget(id);
    logActivity({
      ...actorFromRequest(request, ctx), action: 'delete', resourceType: 'resolver_flush_target',
      resourceId: stored.id, resourceName: stored.name, details: `Deleted ${stored.kind} flush target`,
    });
    return NextResponse.json({ ok: true });
  } catch (e) {
    return errorResponse(e);
  }
}
