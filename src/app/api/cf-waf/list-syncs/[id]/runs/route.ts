import { NextRequest, NextResponse } from 'next/server';
import { requireAdmin } from '@/lib/auth/authz';
import { getListSync, listRuns } from '@/lib/cf-lists/store';
import { sanitizePositiveInt } from '@/lib/cf-lists/input';
import { errorResponse } from '@/lib/cf-lists/http';

type RouteContext = { params: Promise<{ id: string }> };

// GET /api/cf-waf/list-syncs/[id]/runs?limit= (default 50, max 500)
export async function GET(request: NextRequest, { params }: RouteContext) {
  try {
    requireAdmin(request);
    const { id } = await params;
    if (!getListSync(id)) return NextResponse.json({ error: 'Not found' }, { status: 404 });
    const limit = sanitizePositiveInt(request.nextUrl.searchParams.get('limit'), 500) ?? 50;
    // Applied runs carry full list snapshots (backup); the UI does not need them.
    return NextResponse.json(listRuns(id, limit).map(({ backup: _backup, ...run }) => run));
  } catch (e) {
    return errorResponse(e);
  }
}
