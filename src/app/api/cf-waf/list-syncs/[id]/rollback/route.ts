import { NextRequest } from 'next/server';
import { requireAdmin } from '@/lib/auth/authz';
import { rollbackListSync } from '@/lib/cf-lists/sync';
import { errorResponse, runResponse, syncActor } from '@/lib/cf-lists/http';

type RouteContext = { params: Promise<{ id: string }> };

// POST /api/cf-waf/list-syncs/[id]/rollback — { token? }: without token previews, with token applies
export async function POST(request: NextRequest, { params }: RouteContext) {
  try {
    const ctx = requireAdmin(request);
    const { id } = await params;
    const body = await request.json().catch(() => ({}));
    const confirmToken = typeof body.token === 'string' && body.token ? body.token : undefined;
    return runResponse(await rollbackListSync(id, { actor: syncActor(request, ctx), confirmToken }));
  } catch (e) {
    return errorResponse(e);
  }
}
