import { NextRequest, NextResponse } from 'next/server';
import { requireAdmin } from '@/lib/auth/authz';
import { getListSyncSettings, parseListSyncSettingsPatch, saveListSyncSettings } from '@/lib/cf-lists/settings';
import { errorResponse } from '@/lib/cf-lists/http';
import { logActivity, actorFromRequest } from '@/lib/activity/log';

// GET /api/cf-waf/settings — background list-sync settings
export async function GET(request: NextRequest) {
  try {
    requireAdmin(request);
    return NextResponse.json(getListSyncSettings());
  } catch (e) {
    return errorResponse(e);
  }
}

// PUT /api/cf-waf/settings — { enabled?: boolean, intervalMinutes?: 1..1440 }
export async function PUT(request: NextRequest) {
  try {
    const ctx = requireAdmin(request);
    const body = await request.json().catch(() => null);
    const parsed = parseListSyncSettingsPatch(body);
    if ('error' in parsed) return NextResponse.json({ error: parsed.error }, { status: 400 });

    const before = getListSyncSettings();
    const after = saveListSyncSettings(parsed.value);
    const changes = [
      before.enabled !== after.enabled ? `enabled: ${before.enabled} → ${after.enabled}` : null,
      before.intervalMinutes !== after.intervalMinutes
        ? `interval: ${before.intervalMinutes} → ${after.intervalMinutes} min`
        : null,
    ].filter(Boolean);
    if (changes.length > 0) {
      logActivity({
        ...actorFromRequest(request, ctx),
        action: 'update', resourceType: 'setting',
        resourceId: 'cf_list_sync', resourceName: 'Cloudflare list sync',
        details: changes.join('; '),
      });
    }
    return NextResponse.json(after);
  } catch (e) {
    return errorResponse(e);
  }
}
