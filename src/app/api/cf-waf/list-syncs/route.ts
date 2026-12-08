import { NextRequest, NextResponse } from 'next/server';
import { requireAdmin } from '@/lib/auth/authz';
import { connectionExists, getConnectionById } from '@/lib/integrations/connections';
import { getIntegration, getIntegrationCredentials } from '@/lib/integrations/store';
import { createListSync, listListSyncs, type ListSync } from '@/lib/cf-lists/store';
import { listHostnameLists } from '@/lib/cf-lists/cloudflare-lists';
import { validateRule } from '@/lib/cf-lists/membership';
import { parseThresholds, sanitizeRule } from '@/lib/cf-lists/input';
import { errorResponse } from '@/lib/cf-lists/http';
import { logActivity, actorFromRequest } from '@/lib/activity/log';

const withConnectionName = (l: ListSync) => ({
  ...l,
  connectionName: getConnectionById(l.connectionId)?.name ?? null,
  integrationName: getIntegration(l.integrationId)?.name ?? null,
});

// GET /api/cf-waf/list-syncs
export async function GET(request: NextRequest) {
  try {
    requireAdmin(request);
    return NextResponse.json(listListSyncs().map(withConnectionName));
  } catch (e) {
    return errorResponse(e);
  }
}

// POST /api/cf-waf/list-syncs
export async function POST(request: NextRequest) {
  try {
    const ctx = requireAdmin(request);
    const body = await request.json();
    const integrationId = String(body.integrationId ?? '');
    const listId = String(body.listId ?? '').trim();
    if (!integrationId || !listId) {
      return NextResponse.json({ error: 'integrationId and listId are required' }, { status: 400 });
    }
    const integration = getIntegration(integrationId);
    if (!integration) return NextResponse.json({ error: 'Unknown integrationId' }, { status: 400 });
    const connectionId = String(body.connectionId ?? '').trim() || integration.connectionId || '';
    if (!connectionId) return NextResponse.json({ error: 'connectionId is required' }, { status: 400 });
    if (!connectionExists(connectionId)) return NextResponse.json({ error: 'Unknown connectionId' }, { status: 400 });
    const rule = sanitizeRule(body.rule);
    const ruleError = validateRule(rule);
    if (ruleError) return NextResponse.json({ error: ruleError }, { status: 400 });

    const thresholds = parseThresholds(body);
    if (thresholds.error) return NextResponse.json({ error: thresholds.error }, { status: 400 });

    const token = getIntegrationCredentials(integrationId)?.apiToken;
    const accountId = integration.config.accountId;
    if (!token || !accountId) {
      return NextResponse.json({ error: 'The integration has no usable API token or account id' }, { status: 400 });
    }
    const cfList = (await listHostnameLists(token, accountId)).find(l => l.id === listId);
    if (!cfList || cfList.kind !== 'hostname') {
      return NextResponse.json({ error: 'List not found in this Cloudflare account, or not a hostname list' }, { status: 400 });
    }

    let created: ListSync;
    try {
      created = createListSync({
        integrationId, connectionId, listId, listName: cfList.name, rule,
        ...thresholds.value,
      });
    } catch (e) {
      if ((e as { code?: string }).code?.startsWith('SQLITE_CONSTRAINT')) {
        return NextResponse.json({ error: 'This Cloudflare list is already synced' }, { status: 409 });
      }
      throw e;
    }
    logActivity({
      ...actorFromRequest(request, ctx),
      action: 'create', resourceType: 'cf_list',
      resourceId: created.id, resourceName: created.listName,
      details: `integration ${integration.name}, ${rule.ips.length} IP(s)${rule.subnet ? `, subnet ${rule.subnet}` : ''}`,
    });
    return NextResponse.json(withConnectionName(created), { status: 201 });
  } catch (e) {
    return errorResponse(e);
  }
}
