import { NextResponse, type NextRequest } from 'next/server';
import { authzErrorResponse, type AuthContext } from '@/lib/auth/authz';
import { actorFromRequest } from '@/lib/activity/log';
import { CloudflareError } from '@/lib/integrations/cloudflare';
import type { RunResult } from './sync';

export function syncActor(request: NextRequest, ctx: AuthContext): { id: string | null; name: string } {
  const a = actorFromRequest(request, ctx);
  return { id: a.actorId ?? null, name: a.actorName };
}

/** Maps domain errors to HTTP responses; anything unknown goes to authzErrorResponse (which rethrows). */
export function errorResponse(e: unknown): NextResponse {
  if (e instanceof CloudflareError) return NextResponse.json({ error: e.message }, { status: 502 });
  if (e instanceof Error) {
    if (e.message === 'List sync not found') return NextResponse.json({ error: e.message }, { status: 404 });
    if (e.message === 'No applied run to roll back to') return NextResponse.json({ error: e.message }, { status: 400 });
  }
  return authzErrorResponse(e);
}

/** 409 for stale/busy results, 200 otherwise. */
export function runResponse(res: RunResult): NextResponse {
  if (res.outcome === 'stale') return NextResponse.json(res, { status: 409 });
  if (res.outcome === 'busy') {
    return NextResponse.json({ ...res, error: 'A sync is already running for this list, retry in a moment' }, { status: 409 });
  }
  return NextResponse.json(res);
}
