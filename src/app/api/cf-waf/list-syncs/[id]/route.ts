import { NextRequest, NextResponse } from 'next/server';
import { requireAdmin } from '@/lib/auth/authz';
import { connectionExists, getConnectionById } from '@/lib/integrations/connections';
import { getIntegration } from '@/lib/integrations/store';
import { deleteListSync, getListSync, updateListSync } from '@/lib/cf-lists/store';
import { validateRule } from '@/lib/cf-lists/membership';
import { decideListSyncUpdate, sameRule, sanitizeRule } from '@/lib/cf-lists/input';
import { errorResponse } from '@/lib/cf-lists/http';
import { logActivity, actorFromRequest } from '@/lib/activity/log';

type RouteContext = { params: Promise<{ id: string }> };

// PUT /api/cf-waf/list-syncs/[id]
export async function PUT(request: NextRequest, { params }: RouteContext) {
  try {
    const ctx = requireAdmin(request);
    const { id } = await params;
    const existing = getListSync(id);
    if (!existing) return NextResponse.json({ error: 'Not found' }, { status: 404 });
    const body = await request.json();

    let connectionId: string | undefined;
    if (body.connectionId !== undefined) {
      connectionId = String(body.connectionId);
      if (!connectionExists(connectionId)) return NextResponse.json({ error: 'Unknown connectionId' }, { status: 400 });
    }

    let rule;
    if (body.rule !== undefined) {
      rule = sanitizeRule(body.rule);
      const ruleError = validateRule(rule);
      if (ruleError) return NextResponse.json({ error: ruleError }, { status: 400 });
    }
    const { patch, error } = decideListSyncUpdate(existing, body, { connectionId, rule });
    if (error) return NextResponse.json({ error }, { status: 400 });
    const ruleChanged = patch.rule !== undefined && !sameRule(patch.rule, existing.rule);
    const mode = patch.mode;

    const updated = updateListSync(id, patch);
    const changes = [
      connectionId && connectionId !== existing.connectionId ? 'connection' : '',
      ruleChanged ? 'rule' : '',
      mode && mode !== existing.mode ? `mode=${mode}` : '',
      body.maxRemovals !== undefined ? 'maxRemovals' : '',
      body.maxChangePct !== undefined ? 'maxChangePct' : '',
    ].filter(Boolean).join(', ');
    logActivity({
      ...actorFromRequest(request, ctx),
      action: 'update', resourceType: 'cf_list',
      resourceId: id, resourceName: existing.listName, details: changes || null,
    });
    return NextResponse.json(updated && {
      ...updated, connectionName: getConnectionById(updated.connectionId)?.name ?? null,
      integrationName: getIntegration(updated.integrationId)?.name ?? null,
    });
  } catch (e) {
    return errorResponse(e);
  }
}

// DELETE /api/cf-waf/list-syncs/[id] — the Cloudflare list itself is untouched
export async function DELETE(request: NextRequest, { params }: RouteContext) {
  try {
    const ctx = requireAdmin(request);
    const { id } = await params;
    const existing = getListSync(id);
    deleteListSync(id);
    if (existing) {
      logActivity({
        ...actorFromRequest(request, ctx),
        action: 'delete', resourceType: 'cf_list',
        resourceId: id, resourceName: existing.listName, details: null,
      });
    }
    return new NextResponse(null, { status: 204 });
  } catch (e) {
    return errorResponse(e);
  }
}
