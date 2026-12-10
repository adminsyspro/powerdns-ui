import { PowerDNSClient } from '@/lib/powerdns-client';
import { canonicalZoneSet, hostnamesFor, searchQueriesFor } from './membership';
import type { ListRule, SearchFn, SearchRecord, ZonesFn } from './types';

export const SEARCH_MAX = 100000;

export async function fetchDesiredHostnames(
  search: SearchFn,
  rule: ListRule,
  listZones?: ZonesFn,
): Promise<{ hostnames: Set<string>; truncated: boolean }> {
  const records: SearchRecord[] = [];
  let truncated = false;
  for (const q of searchQueriesFor(rule)) {
    const res = await search(q, SEARCH_MAX);
    if (res.length >= SEARCH_MAX) truncated = true;
    records.push(...res);
  }
  let zones: Set<string> | undefined;
  if (rule.skipShadowed !== false) {
    if (!listZones) throw new Error('PowerDNS zone list unavailable');
    zones = canonicalZoneSet(await listZones());
    // An empty list means the read went wrong: PowerDNS always hosts the zones the records belong to.
    if (zones.size === 0) throw new Error('PowerDNS zone list is empty');
  }
  return { hostnames: hostnamesFor(records, rule, zones), truncated };
}

export function pdnsZonesFn(conn: { url: string; apiKey: string }): ZonesFn {
  const client = new PowerDNSClient(conn.url, conn.apiKey);
  return async () => {
    const res = await client.getZones();
    if (res.error || !res.data) throw new Error(res.error || 'PowerDNS zone list failed');
    return res.data.map((z) => z.name);
  };
}

export function pdnsSearchFn(conn: { url: string; apiKey: string }): SearchFn {
  const client = new PowerDNSClient(conn.url, conn.apiKey);
  return async (q, max) => {
    const res = await client.search(q, max, 'record');
    if (res.error || !res.data) throw new Error(res.error || 'PowerDNS search failed');
    return res.data;
  };
}
