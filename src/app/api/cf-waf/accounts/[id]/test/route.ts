import { NextRequest, NextResponse } from 'next/server';
import { requireAdmin } from '@/lib/auth/authz';
import { getWafAccount, getWafAccountToken } from '@/lib/cf-lists/store';
import { verifyListsAccess } from '@/lib/cf-lists/cloudflare-lists';
import { errorResponse } from '@/lib/cf-lists/http';
import { CloudflareError } from '@/lib/integrations/cloudflare';

type RouteContext = { params: Promise<{ id: string }> };

// POST /api/cf-waf/accounts/[id]/test — checks the token can read the account's lists
export async function POST(request: NextRequest, { params }: RouteContext) {
  try {
    requireAdmin(request);
    const { id } = await params;
    const account = getWafAccount(id);
    if (!account) return NextResponse.json({ error: 'Not found' }, { status: 404 });
    const token = getWafAccountToken(id);
    if (!token) return NextResponse.json({ ok: false, error: 'Stored token is unreadable — set it again' });
    try {
      const { lists } = await verifyListsAccess(token, account.accountId);
      return NextResponse.json({ ok: true, lists });
    } catch (e) {
      if (e instanceof CloudflareError) return NextResponse.json({ ok: false, error: e.message });
      throw e;
    }
  } catch (e) {
    return errorResponse(e);
  }
}
