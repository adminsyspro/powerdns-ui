import { NextRequest, NextResponse } from 'next/server';
import { requireAdmin } from '@/lib/auth/authz';
import { getIntegration, getIntegrationCredentials } from '@/lib/integrations/store';
import { listHostnameLists } from '@/lib/cf-lists/cloudflare-lists';
import { errorResponse } from '@/lib/cf-lists/http';

type RouteContext = { params: Promise<{ id: string }> };

// GET /api/cf-waf/integrations/[id]/lists — hostname lists of the integration's Cloudflare account
export async function GET(request: NextRequest, { params }: RouteContext) {
  try {
    requireAdmin(request);
    const { id } = await params;
    const integration = getIntegration(id);
    if (!integration) return NextResponse.json({ error: 'Not found' }, { status: 404 });
    const token = getIntegrationCredentials(id)?.apiToken;
    const accountId = integration.config.accountId;
    if (!token || !accountId) {
      return NextResponse.json({ error: 'The integration has no usable API token or account id' }, { status: 400 });
    }
    return NextResponse.json(await listHostnameLists(token, accountId));
  } catch (e) {
    return errorResponse(e);
  }
}
