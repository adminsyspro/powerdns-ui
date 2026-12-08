import { NextRequest, NextResponse } from 'next/server';
import { requireAdmin } from '@/lib/auth/authz';
import { deleteWafAccount, getWafAccount, updateWafAccount } from '@/lib/cf-lists/store';
import { errorResponse } from '@/lib/cf-lists/http';
import { logActivity, actorFromRequest } from '@/lib/activity/log';

type RouteContext = { params: Promise<{ id: string }> };

// PUT /api/cf-waf/accounts/[id] — token replaced only when non-empty
export async function PUT(request: NextRequest, { params }: RouteContext) {
  try {
    const ctx = requireAdmin(request);
    const { id } = await params;
    if (!getWafAccount(id)) return NextResponse.json({ error: 'Not found' }, { status: 404 });
    const body = await request.json();
    const name = typeof body.name === 'string' ? body.name.trim() : '';
    const accountId = typeof body.accountId === 'string' ? body.accountId.trim() : '';
    const token = typeof body.token === 'string' ? body.token.trim() : '';
    const updated = updateWafAccount(id, {
      name: name || undefined,
      accountId: accountId || undefined,
      token: token || undefined,
    });
    logActivity({
      ...actorFromRequest(request, ctx),
      action: 'update', resourceType: 'cf_waf_account',
      resourceId: id, resourceName: updated?.name ?? null,
      details: token ? 'token rotated' : null,
    });
    return NextResponse.json(updated);
  } catch (e) {
    return errorResponse(e);
  }
}

// DELETE /api/cf-waf/accounts/[id] — also removes its list syncs and runs
export async function DELETE(request: NextRequest, { params }: RouteContext) {
  try {
    const ctx = requireAdmin(request);
    const { id } = await params;
    const existing = getWafAccount(id);
    deleteWafAccount(id);
    if (existing) {
      logActivity({
        ...actorFromRequest(request, ctx),
        action: 'delete', resourceType: 'cf_waf_account',
        resourceId: id, resourceName: existing.name, details: null,
      });
    }
    return new NextResponse(null, { status: 204 });
  } catch (e) {
    return errorResponse(e);
  }
}
