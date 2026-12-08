import { PowerDNSClient } from '@/lib/powerdns-client';
import { hostnamesFor, searchQueriesFor } from './membership';
import type { ListRule, SearchFn, SearchRecord } from './types';

export const SEARCH_MAX = 100000;

export async function fetchDesiredHostnames(
  search: SearchFn,
  rule: ListRule,
): Promise<{ hostnames: Set<string>; truncated: boolean }> {
  const records: SearchRecord[] = [];
  let truncated = false;
  for (const q of searchQueriesFor(rule)) {
    const res = await search(q, SEARCH_MAX);
    if (res.length >= SEARCH_MAX) truncated = true;
    records.push(...res);
  }
  return { hostnames: hostnamesFor(records, rule), truncated };
}

export function pdnsSearchFn(conn: { url: string; apiKey: string }): SearchFn {
  const client = new PowerDNSClient(conn.url, conn.apiKey);
  return async (q, max) => {
    const res = await client.search(q, max, 'record');
    if (res.error || !res.data) throw new Error(res.error || 'PowerDNS search failed');
    return res.data;
  };
}
