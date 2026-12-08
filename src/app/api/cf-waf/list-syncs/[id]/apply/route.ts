import { NextRequest, NextResponse } from 'next/server';
import { requireAdmin } from '@/lib/auth/authz';
import { runListSync } from '@/lib/cf-lists/sync';
import { errorResponse, runResponse, syncActor } from '@/lib/cf-lists/http';

type RouteContext = { params: Promise<{ id: string }> };

// POST /api/cf-waf/list-syncs/[id]/apply — { token }: applies only if it matches the diff computed now
export async function POST(request: NextRequest, { params }: RouteContext) {
  try {
    const ctx = requireAdmin(request);
    const { id } = await params;
    const body = await request.json().catch(() => ({}));
    const token = typeof body.token === 'string' ? body.token : '';
    if (!token) return NextResponse.json({ error: 'token is required' }, { status: 400 });
    return runResponse(await runListSync(id, { trigger: 'manual', confirmToken: token, actor: syncActor(request, ctx) }));
  } catch (e) {
    return errorResponse(e);
  }
}
