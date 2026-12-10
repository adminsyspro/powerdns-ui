import { NextRequest, NextResponse } from 'next/server';
import { requireAdmin } from '@/lib/auth/authz';
import { errorResponse } from '@/lib/cf-lists/http';
import { logActivity, actorFromRequest } from '@/lib/activity/log';
import { getFlushTargetWithSecrets, recordTestResult } from '@/lib/resolver-flush/store';
import { isTargetComplete, TARGET_MISCONFIGURED_MESSAGE } from '@/lib/resolver-flush/flush';
import { unboundStatus } from '@/lib/resolver-flush/unbound-target';
import { httpFlush } from '@/lib/resolver-flush/http-target';
import type { FlushResult, HttpConfig, HttpSecrets, UnboundConfig, UnboundSecrets } from '@/lib/resolver-flush/types';

type Ctx = { params: Promise<{ id: string }> };

// POST /api/resolver-flush/targets/[id]/test — Unbound: status; HTTP: a flush of example.com
export async function POST(request: NextRequest, { params }: Ctx) {
  try {
    const ctx = requireAdmin(request);
    const { id } = await params;
    const target = getFlushTargetWithSecrets(id);
    if (!target) return NextResponse.json({ error: 'Target not found' }, { status: 404 });
    let result: FlushResult;
    try {
      result = !isTargetComplete(target)
        ? { ok: false, message: TARGET_MISCONFIGURED_MESSAGE }
        : target.kind === 'unbound'
        ? await unboundStatus(target.config as UnboundConfig, target.secrets as UnboundSecrets)
        : await httpFlush(target.config as HttpConfig, target.secrets as HttpSecrets, 'example.com');
    } catch {
      result = { ok: false, message: 'Test failed' };
    }
    recordTestResult(id, result);
    logActivity({
      ...actorFromRequest(request, ctx), action: 'test', resourceType: 'resolver_flush_target',
      resourceId: target.id, resourceName: target.name,
      details: `Test ${result.ok ? 'ok' : 'failed'}: ${result.message}`,
    });
    return NextResponse.json(result);
  } catch (e) {
    return errorResponse(e);
  }
}
