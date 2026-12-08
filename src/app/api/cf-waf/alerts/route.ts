import { NextRequest, NextResponse } from 'next/server';
import { requireAdmin } from '@/lib/auth/authz';
import { listListSyncs } from '@/lib/cf-lists/store';
import { errorResponse } from '@/lib/cf-lists/http';

// GET /api/cf-waf/alerts — auto lists that need attention (pending or error)
export async function GET(request: NextRequest) {
  try {
    requireAdmin(request);
    const count = listListSyncs().filter(l => l.mode === 'auto' && (l.status === 'pending' || l.status === 'error')).length;
    return NextResponse.json({ count });
  } catch (e) {
    return errorResponse(e);
  }
}
