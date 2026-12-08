import assert from 'node:assert';
import { NextRequest } from 'next/server';
import { unstable_doesMiddlewareMatch } from 'next/experimental/testing/server';
import { middleware, config } from '../../src/middleware';

// Route handlers trust the x-user-* headers because the middleware overwrites
// them from the verified session. That only holds if the middleware runs on
// EVERY /api path — including ones whose last segment looks like a static file.
const matches = (url: string) => unstable_doesMiddlewareMatch({ config, nextConfig: {}, url });

for (const path of [
  '/api/groups/x.png',
  '/api/users/00000000-0000-0000-0000-000000000000.ico',
  '/api/zones/example.com.svg',
  '/api/pdns/zones/example.com./metadata/X-FOO.jpg',
  '/api/pdns/zones/example.com./cryptokeys/1.gif',
  '/api/integrations/abc.webp',
  '/api/connections/abc.jpeg',
  '/api/users',
  '/dashboard',
]) {
  assert.equal(matches(path), true, `middleware must run on ${path}`);
}

// Static assets stay excluded.
for (const path of ['/powerdns-logo.png', '/favicon.ico', '/_next/static/chunk.js', '/avatars/a.png', '/logo.svg']) {
  assert.equal(matches(path), false, `middleware should skip ${path}`);
}

const SPOOFED = {
  'x-user-id': 'attacker',
  'x-user-role': 'Administrator',
  'x-user-name': 'attacker',
  'x-user-email': 'a@example.com',
  'x-user-groups': 'everything',
  'x-user-session-version': '0',
};

// Headers the handler will actually receive, per Next's middleware override protocol.
function forwardedIdentityHeaders(res: Response): string[] {
  const kept = (res.headers.get('x-middleware-override-headers') ?? '').split(',').map((h) => h.trim()).filter(Boolean);
  return kept.filter((h) => h.startsWith('x-user-'));
}

async function main() {
  // No session cookie on an API path that ends like an image: rejected, never forwarded.
  const denied = await middleware(new NextRequest('http://localhost/api/groups/x.png', { headers: SPOOFED }));
  assert.equal(denied.status, 401);

  // Paths that skip session auth (public / API-key proxy) must not forward
  // client-supplied identity headers to their handlers.
  for (const path of ['/api/auth/login', '/api/v1/servers/localhost/zones', '/api/health/pdns', '/login']) {
    const res = await middleware(new NextRequest(`http://localhost${path}`, { headers: { ...SPOOFED, 'x-api-key': 'k' } }));
    assert.notEqual(res.headers.get('x-middleware-override-headers'), null, `${path}: request headers must be rewritten`);
    assert.deepEqual(forwardedIdentityHeaders(res), [], `${path}: spoofed x-user-* headers must be stripped`);
  }

  // Native PowerDNS-compatible rewrites keep working and are stripped too.
  const rewritten = await middleware(new NextRequest('http://localhost/servers/localhost/zones', { headers: { ...SPOOFED, 'x-api-key': 'k' } }));
  assert.match(rewritten.headers.get('x-middleware-rewrite') ?? '', /\/api\/v1\/servers\/localhost\/zones$/);
  assert.deepEqual(forwardedIdentityHeaders(rewritten), []);

  console.log('middleware coverage: ALL PASSED');
}

main().catch((e) => { console.error(e); process.exit(1); });
