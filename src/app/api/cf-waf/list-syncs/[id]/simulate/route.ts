import { NextRequest } from 'next/server';
import { requireAdmin } from '@/lib/auth/authz';
import { runListSync } from '@/lib/cf-lists/sync';
import { errorResponse, runResponse, syncActor } from '@/lib/cf-lists/http';

type RouteContext = { params: Promise<{ id: string }> };

// POST /api/cf-waf/list-syncs/[id]/simulate — compute the diff, never write
export async function POST(request: NextRequest, { params }: RouteContext) {
  try {
    const ctx = requireAdmin(request);
    const { id } = await params;
    return runResponse(await runListSync(id, { trigger: 'manual', preview: true, actor: syncActor(request, ctx) }));
  } catch (e) {
    return errorResponse(e);
  }
}
