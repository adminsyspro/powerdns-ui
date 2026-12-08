import { NextRequest, NextResponse } from 'next/server';
import { requireAdmin } from '@/lib/auth/authz';
import { getIntegration, getIntegrationCredentials } from '@/lib/integrations/store';
import { verifyListsAccess } from '@/lib/cf-lists/cloudflare-lists';
import { errorResponse } from '@/lib/cf-lists/http';
import { CloudflareError } from '@/lib/integrations/cloudflare';

type RouteContext = { params: Promise<{ id: string }> };

const PERMISSION_HINT =
  'The integration\'s API token needs the "Account Filter Lists: Edit" permission.';

// POST /api/cf-waf/integrations/[id]/test — checks the integration's token can read the account's lists
export async function POST(request: NextRequest, { params }: RouteContext) {
  try {
    requireAdmin(request);
    const { id } = await params;
    const integration = getIntegration(id);
    if (!integration) return NextResponse.json({ error: 'Not found' }, { status: 404 });
    const token = getIntegrationCredentials(id)?.apiToken;
    const accountId = integration.config.accountId;
    if (!token || !accountId) {
      return NextResponse.json({ ok: false, error: 'The integration has no usable API token or account id' });
    }
    try {
      const { lists } = await verifyListsAccess(token, accountId);
      return NextResponse.json({ ok: true, lists });
    } catch (e) {
      if (e instanceof CloudflareError) {
        const permission = e.status === 401 || e.status === 403 || /permission|forbidden|unauthori[sz]ed/i.test(e.message);
        return NextResponse.json({ ok: false, error: permission ? `${PERMISSION_HINT} (${e.message})` : e.message });
      }
      throw e;
    }
  } catch (e) {
    return errorResponse(e);
  }
}
