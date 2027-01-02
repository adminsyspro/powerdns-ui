import { NextRequest } from 'next/server';
import { pdnsProxy, forwardPdnsResponse, getConnectionFromRequest } from '@/lib/pdns-proxy';
import { denyUnlessRole } from '@/lib/auth/authz';

// GET /api/pdns/config - Get server configuration
export async function GET(request: NextRequest) {
  const denied = denyUnlessRole(request, 'Administrator', 'Operator');
  if (denied) return denied;

  try {
    const conn = getConnectionFromRequest(request);
    const response = await pdnsProxy(request, `/servers/${conn.serverId}/config`);
    return forwardPdnsResponse(response);
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Unknown error';
    return Response.json({ error: message }, { status: 502 });
  }
}
