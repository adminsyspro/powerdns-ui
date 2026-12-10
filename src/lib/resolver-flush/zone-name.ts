const LABEL_RE = /^[a-z0-9_/-]{1,63}$/;
const MAX_NAME_LENGTH = 253;

/**
 * Normalize a zone name for use in resolver commands/URLs.
 * Lowercases, decodes every PowerDNS "=XX" escape, strips trailing dots.
 * Returns null for anything that is not a safe DNS name.
 */
export function normalizeZoneName(raw: string): string | null {
  if (typeof raw !== 'string') return null;
  const decoded = raw.trim().replace(/=([0-9A-Fa-f]{2})/g, (_m, h: string) => String.fromCharCode(parseInt(h, 16)));
  const name = decoded.toLowerCase().replace(/\.+$/, '');
  if (!name || name.length > MAX_NAME_LENGTH) return null;
  for (const label of name.split('.')) {
    if (!LABEL_RE.test(label)) return null;
  }
  return name;
}

/**
 * Inverse of the PowerDNS zone-id escaping: every char outside [a-z0-9.-] becomes
 * `=XX` (uppercase hex), plus the trailing dot. `name` must already be normalized.
 */
export function toPdnsZoneId(name: string): string {
  const esc = name.replace(/[^a-z0-9.-]/g, (c) => '=' + c.charCodeAt(0).toString(16).toUpperCase().padStart(2, '0'));
  return `${esc}.`;
}
