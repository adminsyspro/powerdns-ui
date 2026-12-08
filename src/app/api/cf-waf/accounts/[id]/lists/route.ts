import { NextRequest, NextResponse } from 'next/server';
import { requireAdmin } from '@/lib/auth/authz';
import { getWafAccount, getWafAccountToken } from '@/lib/cf-lists/store';
import { listHostnameLists } from '@/lib/cf-lists/cloudflare-lists';
import { errorResponse } from '@/lib/cf-lists/http';

type RouteContext = { params: Promise<{ id: string }> };

// GET /api/cf-waf/accounts/[id]/lists — hostname lists of the Cloudflare account
export async function GET(request: NextRequest, { params }: RouteContext) {
  try {
    requireAdmin(request);
    const { id } = await params;
    const account = getWafAccount(id);
    if (!account) return NextResponse.json({ error: 'Not found' }, { status: 404 });
    const token = getWafAccountToken(id);
    if (!token) return NextResponse.json({ error: 'Stored token is unreadable — set it again' }, { status: 400 });
    return NextResponse.json(await listHostnameLists(token, account.accountId));
  } catch (e) {
    return errorResponse(e);
  }
}
