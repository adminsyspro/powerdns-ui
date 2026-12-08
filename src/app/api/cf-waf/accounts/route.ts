import { NextRequest, NextResponse } from 'next/server';
import { requireAdmin } from '@/lib/auth/authz';
import { createWafAccount, listWafAccounts } from '@/lib/cf-lists/store';
import { errorResponse } from '@/lib/cf-lists/http';
import { logActivity, actorFromRequest } from '@/lib/activity/log';

// GET /api/cf-waf/accounts — never includes the token
export async function GET(request: NextRequest) {
  try {
    requireAdmin(request);
    return NextResponse.json(listWafAccounts());
  } catch (e) {
    return errorResponse(e);
  }
}

// POST /api/cf-waf/accounts — { name, accountId, token }
export async function POST(request: NextRequest) {
  try {
    const ctx = requireAdmin(request);
    const body = await request.json();
    const name = String(body.name ?? '').trim();
    const accountId = String(body.accountId ?? '').trim();
    const token = String(body.token ?? '').trim();
    if (!name || !accountId || !token) {
      return NextResponse.json({ error: 'name, accountId and token are required' }, { status: 400 });
    }
    const account = createWafAccount({ name, accountId, token });
    logActivity({
      ...actorFromRequest(request, ctx),
      action: 'create', resourceType: 'cf_waf_account',
      resourceId: account.id, resourceName: account.name, details: null,
    });
    return NextResponse.json(account, { status: 201 });
  } catch (e) {
    return errorResponse(e);
  }
}
