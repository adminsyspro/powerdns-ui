import { NextRequest, NextResponse } from 'next/server';
import dns from 'dns/promises';
import { execFile } from 'child_process';
import { promisify } from 'util';
import { getAuthContextFromHeaders, requireAuth, authzErrorResponse } from '@/lib/auth/authz';
import { normalizeZoneName } from '@/lib/resolver-flush/zone-name';

const execFileAsync = promisify(execFile);

// GET /api/pdns/lookup?domain=example.com
export async function GET(request: NextRequest) {
  try {
    requireAuth(getAuthContextFromHeaders(request));
  } catch (e) {
    return authzErrorResponse(e);
  }

  const { searchParams } = new URL(request.url);
  const rawDomain = searchParams.get('domain');
  if (!rawDomain) {
    return NextResponse.json({ error: 'domain parameter required' }, { status: 400 });
  }

  const domain = normalizeZoneName(rawDomain);
  // Extract the registrable domain (last 2 parts for most TLDs)
  const registrable = domain?.split('.').slice(-2).join('.');
  // A leading dash would be read by whois as an option.
  if (!domain || !registrable || registrable.startsWith('-')) {
    return NextResponse.json({ error: 'Invalid domain' }, { status: 400 });
  }

  const result: {
    ns: string[];
    expiration: string | null;
    registrar: string | null;
  } = {
    ns: [],
    expiration: null,
    registrar: null,
  };

  // NS lookup
  try {
    const nsRecords = await dns.resolveNs(domain);
    result.ns = nsRecords.sort((a, b) => a.localeCompare(b));
  } catch {
    // Domain might not have public NS records
  }

  // WHOIS lookup for expiration
  try {
    // SECURITY: no shell, the name is passed as a single argument.
    const { stdout } = await execFileAsync('whois', [registrable], { timeout: 10000 });

    // Parse expiration date — try common WHOIS field names
    const expiryPatterns = [
      /Registry Expiry Date:\s*(.+)/i,
      /Expir(?:y|ation) Date:\s*(.+)/i,
      /Expir(?:y|ation):\s*(.+)/i,
      /paid-till:\s*(.+)/i,
      /Renewal Date:\s*(.+)/i,
      /expire:\s*(.+)/i,
    ];

    for (const pattern of expiryPatterns) {
      const match = stdout.match(pattern);
      if (match) {
        const dateStr = match[1].trim();
        const parsed = new Date(dateStr);
        if (!Number.isNaN(parsed.getTime())) {
          result.expiration = parsed.toISOString();
          break;
        }
      }
    }

    // Parse registrar
    const registrarMatch = stdout.match(/Registrar:\s*(.+)/i);
    if (registrarMatch) {
      result.registrar = registrarMatch[1].trim();
    }
  } catch {
    // whois command might not be available or domain not found
  }

  return NextResponse.json(result);
}
