import type { ListRule, SearchRecord } from './types';

/** `s` without its trailing `ch` characters (Python's rstrip for one character). */
export function stripTrailing(s: string, ch: string): string {
  let end = s.length;
  while (end > 0 && s[end - 1] === ch) end--;
  return s.slice(0, end);
}

export function isIpv4(s: string): boolean {
  const m = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(s);
  return !!m && m.slice(1).every((o) => Number(o) <= 255);
}

function ipToInt(ip: string): number {
  return ip.split('.').reduce((acc, o) => acc * 256 + Number(o), 0);
}

function parseCidr(cidr: string): { base: number; prefix: number } {
  const [addr, p, ...rest] = cidr.split('/');
  if (rest.length || p === undefined || !isIpv4(addr) || !/^\d{1,2}$/.test(p) || Number(p) > 32) {
    throw new Error(`Invalid CIDR: ${cidr}`);
  }
  return { base: ipToInt(addr), prefix: Number(p) };
}

export function cidrContains(cidr: string, ip: string): boolean {
  const { base, prefix } = parseCidr(cidr);
  if (!isIpv4(ip)) return false;
  const size = 2 ** (32 - prefix);
  return Math.floor(ipToInt(ip) / size) === Math.floor(base / size);
}

/** PDNS search wildcard covering the CIDR: the whole leading octets of the prefix. */
export function searchPatternForCidr(cidr: string): string {
  const { base, prefix } = parseCidr(cidr);
  if (prefix < 8) throw new Error(`Prefix too short (minimum /8): ${cidr}`);
  const octets = Math.min(3, Math.max(1, Math.floor(prefix / 8)));
  return [24, 16, 8, 0].slice(0, octets).map((s) => Math.floor(base / 2 ** s) % 256).join('.') + '.*';
}

export function validateRule(rule: ListRule): string | null {
  if (rule.ips.length === 0) return 'At least one IP is required';
  const bad = rule.ips.find((ip) => !isIpv4(ip));
  if (bad !== undefined) return `Invalid IPv4 address: ${bad}`;
  if (rule.subnet) {
    try { searchPatternForCidr(rule.subnet); } catch (e) { return (e as Error).message; }
  }
  return null;
}

export function searchQueriesFor(rule: ListRule): string[] {
  const queries = [...rule.ips];
  if (rule.subnet) queries.push(searchPatternForCidr(rule.subnet));
  return queries;
}

export function recordMatches(rec: SearchRecord, rule: ListRule): boolean {
  if (rec.type !== 'A' || rec.disabled || !isIpv4(rec.content)) return false;
  return rule.ips.includes(rec.content) || (!!rule.subnet && cidrContains(rule.subnet, rec.content));
}

export function hostnamesFor(records: SearchRecord[], rule: ListRule): Set<string> {
  const out = new Set<string>();
  for (const rec of records) {
    if (!recordMatches(rec, rule)) continue;
    const name = stripTrailing(rec.name, '.').toLowerCase();
    if (!name) continue;
    out.add(name);
    if (rule.wwwApex && !name.startsWith('www.') && name.split('.').length - 1 === 1) out.add(`www.${name}`);
  }
  return out;
}
