export interface ListRule {
  ips: string[];
  subnet?: string;
  wwwApex: boolean;
  // Ignore records hidden by a more specific zone hosted on the same PowerDNS
  // (e.g. leftovers under a delegated subdomain): PowerDNS never serves them.
  // Default true (absent = true), like the legacy script's auth=1 filter.
  skipShadowed?: boolean;
}
export interface SearchRecord { name: string; type?: string; content: string; disabled: boolean; zone?: string }
/** Rejects on PDNS error. */
export type SearchFn = (q: string, max: number) => Promise<SearchRecord[]>;
/** Names of every zone hosted on the PowerDNS server. Rejects on PDNS error. */
export type ZonesFn = () => Promise<string[]>;
