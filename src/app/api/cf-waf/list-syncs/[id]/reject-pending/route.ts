import { NextRequest, NextResponse } from 'next/server';
import { requireAdmin } from '@/lib/auth/authz';
import { rejectPending } from '@/lib/cf-lists/sync';
import { getListSync } from '@/lib/cf-lists/store';
import { errorResponse, syncActor } from '@/lib/cf-lists/http';

type RouteContext = { params: Promise<{ id: string }> };

// POST /api/cf-waf/list-syncs/[id]/reject-pending — discard the pending diff
export async function POST(request: NextRequest, { params }: RouteContext) {
  try {
    const ctx = requireAdmin(request);
    const { id } = await params;
    rejectPending(id, syncActor(request, ctx));
    return NextResponse.json(getListSync(id));
  } catch (e) {
    return errorResponse(e);
  }
}
