const LABEL_RE = /^[a-z0-9_/-]{1,63}$/;
const MAX_NAME_LENGTH = 253;

/**
 * Normalize a zone name for use in resolver commands/URLs.
 * Lowercases, decodes PowerDNS "=2F" to "/", strips trailing dots.
 * Returns null for anything that is not a safe DNS name.
 */
export function normalizeZoneName(raw: string): string | null {
  if (typeof raw !== 'string') return null;
  const name = raw.trim().toLowerCase().replace(/=2f/g, '/').replace(/\.+$/, '');
  if (!name || name.length > MAX_NAME_LENGTH) return null;
  for (const label of name.split('.')) {
    if (!LABEL_RE.test(label)) return null;
  }
  return name;
}
