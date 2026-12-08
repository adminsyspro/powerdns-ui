import type { IntegrationConfig, IntegrationCredentials } from './types';
import { acquireCfSlot } from './rate-limit';

/**
 * Minimal Cloudflare v4 API client for secondary DNS (Enterprise):
 * create `type: secondary` zones, attach an AXFR peer pointing at the
 * PowerDNS primary (with optional TSIG), and force transfers. Used by the
 * reconcile engine; never called from client code.
 */

const CF_API = 'https://api.cloudflare.com/client/v4';

const MAX_RETRIES = Math.max(0, Number(process.env.CF_MAX_RETRIES) || 5);
const IDEMPOTENT_METHODS = new Set(['GET', 'HEAD']);

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

function backoffMs(attempt: number, retryAfter: string | null): number {
  if (retryAfter) {
    const secs = Number(retryAfter);
    if (!Number.isNaN(secs)) return Math.min(secs * 1000, 60_000);
  }
  return Math.min(1000 * 2 ** attempt, 30_000) + Math.floor(Math.random() * 250);
}

export interface CfEnvelope<T> {
  success: boolean;
  errors: Array<{ code: number; message: string }>;
  result: T;
  result_info?: { page: number; total_pages: number; cursors?: { before?: string; after?: string } };
}

export class CloudflareError extends Error {
  constructor(
    message: string,
    public readonly status: number,
    // Cloudflare error codes from the response envelope (e.g. 409 "already
    // linked"), distinct from the HTTP status.
    public readonly codes: number[] = []
  ) {
    super(message);
  }
}

// Single choke point for ALL Cloudflare HTTP: applies the global rate limiter
// and retries transient failures. Retries 429 for any method (the request was
// not processed) and 5xx/network only for idempotent methods — a POST that may
// have succeeded remotely must not be replayed (would duplicate or 409); the
// idempotent reconcile caller re-runs and rediscovers state instead.
export async function cfRequest<T>(
  token: string,
  path: string,
  options: { method?: string; body?: unknown } = {}
): Promise<CfEnvelope<T>> {
  const method = options.method ?? 'GET';
  const idempotent = IDEMPOTENT_METHODS.has(method);

  for (let attempt = 0; ; attempt++) {
    await acquireCfSlot();

    let response: Response;
    try {
      response = await fetch(`${CF_API}${path}`, {
        method,
        headers: {
          Authorization: `Bearer ${token}`,
          'Content-Type': 'application/json',
        },
        body: options.body !== undefined ? JSON.stringify(options.body) : undefined,
      });
    } catch (networkErr) {
      if (idempotent && attempt < MAX_RETRIES) {
        await sleep(backoffMs(attempt, null));
        continue;
      }
      throw new CloudflareError(
        `Cloudflare API: network error (${networkErr instanceof Error ? networkErr.message : 'unknown'})`,
        0
      );
    }

    // Decide retry on the HTTP status BEFORE parsing — 429/5xx bodies may not be JSON.
    const is429 = response.status === 429;
    const is5xx = response.status >= 500 && response.status <= 599;
    if ((is429 || (is5xx && idempotent)) && attempt < MAX_RETRIES) {
      await sleep(backoffMs(attempt, response.headers.get('retry-after')));
      continue;
    }

    let envelope: CfEnvelope<T>;
    try {
      envelope = (await response.json()) as CfEnvelope<T>;
    } catch {
      throw new CloudflareError(`Cloudflare API: HTTP ${response.status}`, response.status);
    }
    if (!response.ok || !envelope.success) {
      let detail = envelope.errors?.map((e) => `${e.code}: ${e.message}`).join('; ') || `HTTP ${response.status}`;
      if (envelope.errors?.some((e) => e.code === 1000)) {
        detail += ' — make sure you pasted an API Token value (My Profile > API Tokens > Create Token), not the Global API Key or the token ID';
      }
      throw new CloudflareError(`Cloudflare API: ${detail}`, response.status, envelope.errors?.map((e) => e.code) ?? []);
    }
    return envelope;
  }
}

async function cf<T>(
  token: string,
  path: string,
  options: { method?: string; body?: unknown } = {}
): Promise<T> {
  return (await cfRequest<T>(token, path, options)).result;
}

export interface CfZone {
  id: string;
  name: string;
  type: string;
  status: string;
  verification_key?: string;
  // `id` is a 32-hex plan identifier; the plan NAME lives in `legacy_id`
  // ("free" | "pro" | "business" | "enterprise"). Omitted on some listings.
  plan?: { id: string; name?: string; legacy_id?: string };
}

/**
 * The zone's plan name ("free", "pro", "business", "enterprise"), lower-cased,
 * or undefined when Cloudflare omitted `plan` (or its `legacy_id`) from the
 * response. Pure; the only place callers should read the plan from.
 */
export function zonePlan(zone: CfZone): string | undefined {
  return zone.plan?.legacy_id?.toLowerCase();
}

/** Whether provisioning should (re)try the Enterprise upgrade. A zone we just
 *  created is always ours to upgrade (Cloudflare creates zones on Free, and a
 *  missing `plan` must not hide that). An adopted zone is upgraded only from
 *  Free — a paid self-serve plan (pro/business) or an unknown plan is a
 *  deliberate/unknown state we leave alone (adopt-don't-touch). */
export function needsPlanUpgrade(zone: CfZone, preExisted: boolean): boolean {
  const p = zonePlan(zone);
  return preExisted ? p === 'free' : p !== 'enterprise';
}

export async function verifyToken(creds: IntegrationCredentials, accountId?: string): Promise<void> {
  try {
    await cf<{ status: string }>(creds.apiToken, '/user/tokens/verify');
  } catch (e) {
    // Account Owned Tokens (cfat_…) are rejected by the user endpoint with
    // error 1000 even when valid; they verify against the account endpoint.
    if (accountId && e instanceof CloudflareError) {
      await cf<{ status: string }>(creds.apiToken, `/accounts/${encodeURIComponent(accountId)}/tokens/verify`);
      return;
    }
    throw e;
  }
}

export async function listZones(creds: IntegrationCredentials, accountId: string): Promise<CfZone[]> {
  const zones: CfZone[] = [];
  // 50 zones/page; loop with a hard cap so a huge account can't spin forever.
  for (let page = 1; page <= 200; page++) {
    const envelope = await cfRequest<CfZone[]>(
      creds.apiToken,
      `/zones?account.id=${encodeURIComponent(accountId)}&per_page=50&page=${page}`
    );
    zones.push(...envelope.result);
    if (!envelope.result_info || envelope.result_info.page >= envelope.result_info.total_pages) break;
  }
  return zones;
}

interface CfPeer {
  id: string;
  name: string;
  ip?: string;
  port?: number;
  tsig_id?: string;
}

/**
 * Ensures the account-level transfer prerequisites exist (TSIG key + peer
 * pointing at the PowerDNS primary) and returns their ids. An existing peer
 * with the same IP/port (and matching TSIG expectation) is reused so manual
 * setups that predate the integration are adopted instead of duplicated —
 * relinking a zone already attached to that peer is then a no-op. Ids are
 * persisted back into the integration config by the caller.
 */
export async function ensurePeer(
  creds: IntegrationCredentials,
  config: IntegrationConfig
): Promise<{ peerId: string; tsigId?: string }> {
  let tsigId = config.tsigId;
  if (!tsigId && config.tsigName && creds.tsigSecret) {
    const tsig = await cf<{ id: string }>(creds.apiToken, `/accounts/${config.accountId}/secondary_dns/tsigs`, {
      method: 'POST',
      body: {
        name: config.tsigName,
        algo: config.tsigAlgo || 'hmac-sha256.',
        secret: creds.tsigSecret,
      },
    });
    tsigId = tsig.id;
  }

  if (config.peerId) return { peerId: config.peerId, tsigId };

  // Reuse an existing matching peer. Without a configured TSIG we can only
  // adopt a peer that has none; with one we can't verify the remote secret,
  // so we only adopt the peer when it references the TSIG we just created
  // (never the case) — i.e. TSIG setups always get their own peer.
  // Paginated like the other list helpers: a match on a later page must not
  // fall through to creating a duplicate.
  const existing: CfPeer[] = [];
  for (let page = 1; page <= 100; page++) {
    const envelope = await cfRequest<CfPeer[]>(
      creds.apiToken,
      `/accounts/${encodeURIComponent(config.accountId)}/secondary_dns/peers?per_page=100&page=${page}`
    );
    existing.push(...envelope.result);
    if (!envelope.result_info || envelope.result_info.page >= envelope.result_info.total_pages) break;
  }
  const wantPort = config.primaryPort || 53;
  const match = existing.find(
    (peer) =>
      peer.ip === config.primaryIp &&
      (peer.port ?? 53) === wantPort &&
      (tsigId ? peer.tsig_id === tsigId : !peer.tsig_id)
  );
  if (match) return { peerId: match.id, tsigId };

  const peer = await cf<{ id: string }>(creds.apiToken, `/accounts/${config.accountId}/secondary_dns/peers`, {
    method: 'POST',
    body: {
      name: `powerdns-ui ${config.primaryIp}`,
      ip: config.primaryIp,
      port: wantPort,
      ...(tsigId ? { tsig_id: tsigId } : {}),
    },
  });
  return { peerId: peer.id, tsigId };
}

export async function getZoneByName(
  creds: IntegrationCredentials,
  accountId: string,
  zoneName: string
): Promise<CfZone | undefined> {
  const result = await cf<CfZone[]>(
    creds.apiToken,
    `/zones?account.id=${encodeURIComponent(accountId)}&name=${encodeURIComponent(zoneName)}`
  );
  return result[0];
}

/** Reads a single zone by its Cloudflare id (full zone object, incl. `plan`). */
export async function getZone(creds: IntegrationCredentials, cfZoneId: string): Promise<CfZone> {
  return cf<CfZone>(creds.apiToken, `/zones/${encodeURIComponent(cfZoneId)}`);
}

const CF_GRAPHQL = 'https://api.cloudflare.com/client/v4/graphql';

export interface ZoneDnsQueries {
  points: Array<{ date: string; count: number }>;
  total: number;
}

/**
 * Daily DNS query counts for MANY zones (one integration's zones) over the last
 * `days` days, via a single aliased Cloudflare GraphQL query per chunk against
 * the dnsAnalyticsAdaptiveGroups dataset (same source as getZoneDnsAnalytics).
 * Each zone is queried in its own aliased `zones(filter:{zoneTag})` block (z0,
 * z1, …) so results map back by alias — no dependency on `zoneTag` being a
 * selectable output field, and no reliance on result ordering. Returns a
 * Map<cfZoneId, {points,total}> (ids with no data are absent), or null on any
 * failure so the caller degrades the whole batch to "No data".
 */
export async function getZonesDnsQueries(
  creds: IntegrationCredentials,
  cfZoneIds: string[],
  days = 30
): Promise<Map<string, ZoneDnsQueries> | null> {
  const ids = cfZoneIds.filter((id) => /^[a-f0-9]{32}$/i.test(id));
  if (ids.length === 0) return new Map();
  const until = new Date();
  const since = new Date(until.getTime() - days * 86_400_000);
  const CHUNK = 50;
  const result = new Map<string, ZoneDnsQueries>();

  for (let i = 0; i < ids.length; i += CHUNK) {
    const chunk = ids.slice(i, i + CHUNK);
    // `limit` inlined (Cloudflare types it uint64); days + 1 covers the partial first day.
    const blocks = chunk.map((id, n) =>
      `z${n}: zones(filter: { zoneTag: "${id}" }) { dnsAnalyticsAdaptiveGroups(limit: ${days + 1}, filter: { datetime_geq: $s, datetime_leq: $u }, orderBy: [date_ASC]) { count dimensions { date } } }`
    ).join('\n');
    const query = `query DnsQueries($s: Time!, $u: Time!) { viewer { ${blocks} } }`;
    try {
      await acquireCfSlot();
      const response = await fetch(CF_GRAPHQL, {
        method: 'POST',
        headers: { Authorization: `Bearer ${creds.apiToken}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ query, variables: { s: since.toISOString(), u: until.toISOString() } }),
      });
      if (!response.ok) return null;
      const json = (await response.json()) as {
        data?: { viewer?: Record<string, Array<{ dnsAnalyticsAdaptiveGroups?: Array<{ count?: number; dimensions: { date: string } }> }>> };
        errors?: unknown[];
      };
      if (Array.isArray(json.errors) && json.errors.length > 0) return null;
      const viewer = json.data?.viewer;
      if (!viewer) return null;
      chunk.forEach((id, n) => {
        const groups = viewer[`z${n}`]?.[0]?.dnsAnalyticsAdaptiveGroups;
        if (!Array.isArray(groups)) return;
        const points = groups.map((g) => ({ date: g.dimensions.date, count: g.count ?? 0 }));
        const total = points.reduce((sum, p) => sum + p.count, 0);
        result.set(id, { points, total });
      });
    } catch {
      return null;
    }
  }
  return result;
}

export interface DnsBreakdownItem {
  label: string;
  sublabel?: string;
  count: number;
}

export interface ZoneDnsAnalyticsData {
  series: Array<{ ts: string; count: number }>;
  totalQueries: number;
  avgProcessingMs: number | null;
  breakdowns: {
    queryName: DnsBreakdownItem[];
    dnsRecord: DnsBreakdownItem[];
    responseCode: DnsBreakdownItem[];
    recordType: DnsBreakdownItem[];
    dataCenter: DnsBreakdownItem[];
    sourceIp: DnsBreakdownItem[];
    destinationIp: DnsBreakdownItem[];
    transport: DnsBreakdownItem[];
    ipVersion: DnsBreakdownItem[];
  };
}

export type DnsAnalyticsRange = '24h' | '7d' | '30d';

// Range → window length, the GraphQL time-bucket dimension, and the exact series
// row count (inlined as a literal because Cloudflare types `limit` as uint64).
// Bucket counts verified live: 24h→96, 7d→168; 744 = 31×24 (safe upper bound for 30d).
const DNS_RANGE_CFG: Record<DnsAnalyticsRange, { ms: number; bucket: string; seriesLimit: number }> = {
  '24h': { ms: 24 * 3_600_000, bucket: 'datetimeFifteenMinutes', seriesLimit: 96 },
  '7d': { ms: 7 * 86_400_000, bucket: 'datetimeHour', seriesLimit: 168 },
  '30d': { ms: 30 * 86_400_000, bucket: 'datetimeHour', seriesLimit: 744 },
};

/**
 * Per-zone DNS analytics over `range`, via one aliased Cloudflare GraphQL request
 * to the dnsAnalyticsAdaptiveGroups dataset. Returns a timeseries (total queries
 * per time bucket), total + average processing time (Cloudflare reports
 * microseconds → converted to ms), and the top-10 ranked breakdowns. Returns null
 * on any failure (token lacks Analytics:Read, GraphQL errors, no data, network
 * error) so callers render "No data" rather than erroring.
 */
export async function getZoneDnsAnalytics(
  creds: IntegrationCredentials,
  cfZoneId: string,
  range: DnsAnalyticsRange
): Promise<ZoneDnsAnalyticsData | null> {
  if (!/^[a-f0-9]{32}$/i.test(cfZoneId)) return null;
  const cfg = DNS_RANGE_CFG[range];
  const until = new Date();
  const since = new Date(until.getTime() - cfg.ms);
  // Shared filter; `limit` is inlined per alias (uint64), like getZoneTraffic.
  const F = `filter: { datetime_geq: $s, datetime_leq: $u }`;
  const top = (alias: string, dims: string) =>
    `${alias}: dnsAnalyticsAdaptiveGroups(limit: 10, ${F}, orderBy: [count_DESC]) { count dimensions { ${dims} } }`;
  const query = `query Dns($zt: string!, $s: Time!, $u: Time!) {
    viewer { zones(filter: { zoneTag: $zt }) {
      series: dnsAnalyticsAdaptiveGroups(limit: ${cfg.seriesLimit}, ${F}, orderBy: [${cfg.bucket}_ASC]) { count dimensions { ${cfg.bucket} } }
      stats: dnsAnalyticsAdaptiveGroups(limit: 1, ${F}) { count avg { processingTimeUs } }
      ${top('byName', 'queryName')}
      ${top('byRecord', 'queryName queryType')}
      ${top('byRcode', 'responseCode')}
      ${top('byType', 'queryType')}
      ${top('byColo', 'coloName')}
      ${top('bySrc', 'sourceIP')}
      ${top('byDst', 'destinationIP')}
      ${top('byProto', 'protocol')}
      ${top('byIpv', 'ipVersion')}
    } }
  }`;

  type Dims = Record<string, string | number | null | undefined>;
  type Row = { count?: number; avg?: { processingTimeUs?: number | null } | null; dimensions?: Dims };
  try {
    await acquireCfSlot();
    const response = await fetch(CF_GRAPHQL, {
      method: 'POST',
      headers: { Authorization: `Bearer ${creds.apiToken}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        query,
        variables: { zt: cfZoneId, s: since.toISOString(), u: until.toISOString() },
      }),
    });
    if (!response.ok) return null;
    const json = (await response.json()) as {
      data?: { viewer?: { zones?: Array<Record<string, Row[] | undefined>> } };
      errors?: unknown[];
    };
    if (Array.isArray(json.errors) && json.errors.length > 0) return null;
    const z = json.data?.viewer?.zones?.[0];
    if (!z) return null;

    const series = (z.series ?? []).map((r) => ({
      ts: String(r.dimensions?.[cfg.bucket] ?? ''),
      count: r.count ?? 0,
    }));
    const s = z.stats?.[0];
    const totalQueries = s?.count ?? 0;
    const us = s?.avg?.processingTimeUs;
    const avgProcessingMs = typeof us === 'number' ? us / 1000 : null;

    return {
      series,
      totalQueries,
      avgProcessingMs,
      breakdowns: {
        queryName: (z.byName ?? []).map((r) => ({ label: String(r.dimensions?.queryName ?? '—'), count: r.count ?? 0 })),
        dnsRecord: (z.byRecord ?? []).map((r) => ({ label: String(r.dimensions?.queryName ?? '—'), sublabel: String(r.dimensions?.queryType ?? ''), count: r.count ?? 0 })),
        responseCode: (z.byRcode ?? []).map((r) => ({ label: String(r.dimensions?.responseCode ?? '—'), count: r.count ?? 0 })),
        recordType: (z.byType ?? []).map((r) => ({ label: String(r.dimensions?.queryType ?? '—'), count: r.count ?? 0 })),
        dataCenter: (z.byColo ?? []).map((r) => ({ label: String(r.dimensions?.coloName ?? '—'), count: r.count ?? 0 })),
        sourceIp: (z.bySrc ?? []).map((r) => ({ label: String(r.dimensions?.sourceIP ?? '—'), count: r.count ?? 0 })),
        destinationIp: (z.byDst ?? []).map((r) => ({ label: String(r.dimensions?.destinationIP ?? '—'), count: r.count ?? 0 })),
        transport: (z.byProto ?? []).map((r) => ({ label: String(r.dimensions?.protocol ?? '—'), count: r.count ?? 0 })),
        ipVersion: (z.byIpv ?? []).map((r) => ({ label: `IPv${Number(r.dimensions?.ipVersion ?? 0)}`, count: r.count ?? 0 })),
      },
    };
  } catch {
    return null;
  }
}

export async function createSecondaryZone(
  creds: IntegrationCredentials,
  accountId: string,
  zoneName: string
): Promise<CfZone> {
  return cf<CfZone>(creds.apiToken, '/zones', {
    method: 'POST',
    body: { name: zoneName, account: { id: accountId }, type: 'secondary' },
  });
}

/** Reads a zone's incoming-transfer config; undefined when none is set. */
export async function getZoneIncoming(
  creds: IntegrationCredentials,
  cfZoneId: string
): Promise<{ peers?: string[] } | undefined> {
  try {
    return await cf<{ peers?: string[] }>(creds.apiToken, `/zones/${cfZoneId}/secondary_dns/incoming`);
  } catch (e) {
    if (e instanceof CloudflareError && e.status === 404) return undefined;
    throw e;
  }
}

export async function linkZoneToPeer(
  creds: IntegrationCredentials,
  cfZoneId: string,
  zoneName: string,
  peerId: string
): Promise<void> {
  await cf(creds.apiToken, `/zones/${cfZoneId}/secondary_dns/incoming`, {
    method: 'POST',
    body: { name: zoneName, peers: [peerId], auto_refresh_seconds: 86400 },
  });
}

export async function forceAxfr(creds: IntegrationCredentials, cfZoneId: string): Promise<void> {
  await cf(creds.apiToken, `/zones/${cfZoneId}/secondary_dns/force_axfr`, { method: 'POST' });
}

/** Purges the whole Cloudflare edge cache of a zone. Requires the zone
 *  permission "Cache Purge: Purge" on the API token. */
export async function purgeZoneCache(creds: IntegrationCredentials, cfZoneId: string): Promise<void> {
  await cf(creds.apiToken, `/zones/${cfZoneId}/purge_cache`, {
    method: 'POST',
    body: { purge_everything: true },
  });
}

// Cloudflare refuses to delete a zone on the Enterprise plan: "An Enterprise zone
// needs to be downgraded to the Free plan before you can delete it".
const CF_ENTERPRISE_DELETE_REFUSED = 1316;

export async function deleteZone(creds: IntegrationCredentials, cfZoneId: string): Promise<void> {
  try {
    try {
      await cf(creds.apiToken, `/zones/${cfZoneId}`, { method: 'DELETE' });
    } catch (e) {
      if (!(e instanceof CloudflareError && e.codes.includes(CF_ENTERPRISE_DELETE_REFUSED))) throw e;
      // Downgrade, then delete once more. If that second delete fails, the zone
      // stays on Free: still an orphan, so the next attempt deletes it directly.
      await setZoneFreePlan(creds, cfZoneId);
      await cf(creds.apiToken, `/zones/${cfZoneId}`, { method: 'DELETE' });
    }
  } catch (e) {
    // Both mean the zone is already gone, which is the desired end state:
    // HTTP 404, or Cloudflare code 1001 "Invalid zone identifier" (returned as
    // HTTP 400 once the id no longer resolves — e.g. the zone was also deleted
    // manually at Cloudflare). Treating 1001 as success lets a stuck orphan be
    // removed locally instead of looping on "Remote deletion failed — will retry".
    if (e instanceof CloudflareError && (e.status === 404 || e.codes.includes(1001))) return;
    throw e;
  }
}

export interface CfAccountCustomNs {
  ns_name: string;
  ns_set: number;
  // A/AAAA records Cloudflare reports for this custom nameserver (the real IPs).
  dns_records?: Array<{ type?: 'A' | 'AAAA'; value?: string }>;
}

/** Lists the account-level custom nameservers (each entry belongs to a set). */
export async function listAccountCustomNs(
  creds: IntegrationCredentials,
  accountId: string
): Promise<CfAccountCustomNs[]> {
  const entries: CfAccountCustomNs[] = [];
  for (let page = 1; page <= 20; page++) {
    const envelope = await cfRequest<CfAccountCustomNs[]>(
      creds.apiToken,
      `/accounts/${encodeURIComponent(accountId)}/custom_ns?per_page=100&page=${page}`
    );
    entries.push(...envelope.result);
    if (!envelope.result_info || envelope.result_info.page >= envelope.result_info.total_pages) break;
  }
  return entries;
}

/**
 * Puts the zone on the Enterprise plan. `rate_plan.id: 'enterprise'` is the
 * documented enum value. Requires the account-scoped "Billing: Write"
 * permission on the API token — without it Cloudflare answers error 10000
 * ("Authentication error") and the zone silently stays on its current plan.
 */
export async function setZonePlan(creds: IntegrationCredentials, cfZoneId: string): Promise<void> {
  await cf(creds.apiToken, `/zones/${cfZoneId}/subscription`, {
    method: 'POST',
    body: { rate_plan: { id: 'enterprise' } },
  });
}

/**
 * Puts the zone back on the Free plan — the prerequisite Cloudflare sets for
 * deleting an Enterprise zone (error 1316). Same "Billing: Write" requirement
 * as setZonePlan.
 */
export async function setZoneFreePlan(creds: IntegrationCredentials, cfZoneId: string): Promise<void> {
  await cf(creds.apiToken, `/zones/${cfZoneId}/subscription`, {
    method: 'PUT',
    body: { rate_plan: { id: 'free' } },
  });
}

/**
 * Enables/disables "Secondary DNS override" (secondary_overrides) so a secondary
 * zone can serve proxied override records. Requires DNSSEC Unsigned or Live Signing.
 */
export async function setSecondaryOverride(
  creds: IntegrationCredentials,
  cfZoneId: string,
  enabled: boolean
): Promise<void> {
  await cf(creds.apiToken, `/zones/${cfZoneId}/dns_settings`, {
    method: 'PATCH',
    body: { secondary_overrides: enabled },
  });
}

/** Enables/disables Universal SSL (edge certificate) — required for the proxy to
 *  terminate TLS on proxied (orange-cloud) records. */
export async function setUniversalSSL(creds: IntegrationCredentials, cfZoneId: string, enabled: boolean): Promise<void> {
  await cf(creds.apiToken, `/zones/${cfZoneId}/ssl/universal/settings`, {
    method: 'PATCH',
    body: { enabled },
  });
}

/**
 * Enables/disables the account-level custom nameservers for a zone (the
 * "Custom Nameservers" sets configured on the Cloudflare account).
 */
export async function setZoneCustomNs(
  creds: IntegrationCredentials,
  cfZoneId: string,
  enabled: boolean,
  nsSet: number
): Promise<void> {
  await cf(creds.apiToken, `/zones/${cfZoneId}/custom_ns`, {
    method: 'PUT',
    body: enabled ? { enabled: true, ns_set: nsSet } : { enabled: false },
  });
}

/**
 * Reads a zone's current custom nameserver set. Returns the set number when the
 * zone uses an account custom-NS set, or null for Cloudflare-default nameservers.
 * Best-effort: any error or missing field yields null (callers treat null as
 * "Cloudflare default / unknown" and never break on it).
 */
export async function getZoneCustomNs(creds: IntegrationCredentials, cfZoneId: string): Promise<number | null> {
  try {
    const settings = await cf<{ nameservers?: { type?: string; ns_set?: number } }>(
      creds.apiToken,
      `/zones/${cfZoneId}/dns_settings`
    );
    const nsSet = settings.nameservers?.ns_set;
    return typeof nsSet === 'number' ? nsSet : null;
  } catch {
    return null;
  }
}

// ---- DNS records (proxy / orange cloud) ----

export interface CfDnsRecord {
  id: string;
  name: string;
  type: string;
  content: string;
  proxied: boolean;
  proxiable: boolean;
}

export async function listDnsRecords(
  creds: IntegrationCredentials,
  cfZoneId: string
): Promise<CfDnsRecord[]> {
  const records: CfDnsRecord[] = [];
  for (let page = 1; page <= 100; page++) {
    const envelope = await cfRequest<CfDnsRecord[]>(
      creds.apiToken,
      `/zones/${cfZoneId}/dns_records?per_page=100&page=${page}`
    );
    records.push(...envelope.result);
    if (!envelope.result_info || envelope.result_info.page >= envelope.result_info.total_pages) break;
  }
  return records;
}

export async function setRecordProxied(
  creds: IntegrationCredentials,
  cfZoneId: string,
  recordId: string,
  proxied: boolean
): Promise<void> {
  await cf(creds.apiToken, `/zones/${cfZoneId}/dns_records/${recordId}`, {
    method: 'PATCH',
    body: { proxied },
  });
}

export interface ZoneTrafficPoint {
  date: string;
  uniques: number;
  requests: number;
  cachedRequests: number;
  bytes: number;
  cachedBytes: number;
}

export interface ZoneTrafficData {
  points: ZoneTrafficPoint[];
  totals: { uniques: number; requests: number; cachedRequests: number; bytes: number; cachedBytes: number };
}

/**
 * Daily traffic for a zone over the last `days` days, via the Cloudflare GraphQL
 * httpRequests1dGroups dataset — five metrics in one request: unique visitors,
 * total requests, cached requests, bytes served, cached bytes. Returns null on any
 * failure (token lacks Analytics:Read, GraphQL errors, no proxied HTTP traffic,
 * request fails) so callers render "No data". Verified live 2026-06-16.
 */
export async function getZoneTraffic(
  creds: IntegrationCredentials,
  cfZoneId: string,
  days = 30
): Promise<ZoneTrafficData | null> {
  const until = new Date();
  const since = new Date(until.getTime() - (days - 1) * 86_400_000);
  const fmt = (d: Date) => d.toISOString().slice(0, 10);
  const query = `query Traffic($zoneTag: string!, $since: Date!, $until: Date!) {
    viewer {
      zones(filter: { zoneTag: $zoneTag }) {
        httpRequests1dGroups(limit: ${days + 1}, filter: { date_geq: $since, date_leq: $until }, orderBy: [date_ASC]) {
          dimensions { date }
          uniq { uniques }
          sum { requests cachedRequests bytes cachedBytes }
        }
      }
    }
  }`;
  type Group = {
    dimensions: { date: string };
    uniq?: { uniques?: number };
    sum?: { requests?: number; cachedRequests?: number; bytes?: number; cachedBytes?: number };
  };
  try {
    await acquireCfSlot();
    const response = await fetch(CF_GRAPHQL, {
      method: 'POST',
      headers: { Authorization: `Bearer ${creds.apiToken}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ query, variables: { zoneTag: cfZoneId, since: fmt(since), until: fmt(until) } }),
    });
    if (!response.ok) return null;
    const json = (await response.json()) as {
      data?: { viewer?: { zones?: Array<{ httpRequests1dGroups?: Group[] }> } };
      errors?: unknown[];
    };
    if (Array.isArray(json.errors) && json.errors.length > 0) return null;
    const groups = json.data?.viewer?.zones?.[0]?.httpRequests1dGroups;
    if (!Array.isArray(groups)) return null;
    const points: ZoneTrafficPoint[] = groups.map((g) => ({
      date: g.dimensions.date,
      uniques: g.uniq?.uniques ?? 0,
      requests: g.sum?.requests ?? 0,
      cachedRequests: g.sum?.cachedRequests ?? 0,
      bytes: g.sum?.bytes ?? 0,
      cachedBytes: g.sum?.cachedBytes ?? 0,
    }));
    const totals = points.reduce(
      (acc, p) => ({
        uniques: acc.uniques + p.uniques,
        requests: acc.requests + p.requests,
        cachedRequests: acc.cachedRequests + p.cachedRequests,
        bytes: acc.bytes + p.bytes,
        cachedBytes: acc.cachedBytes + p.cachedBytes,
      }),
      { uniques: 0, requests: 0, cachedRequests: 0, bytes: 0, cachedBytes: 0 }
    );
    return { points, totals };
  } catch {
    return null;
  }
}
