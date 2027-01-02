import assert from 'node:assert';
import fs from 'node:fs';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { NextRequest } from 'next/server';
import type { UserRole, ZoneListItem } from '../../src/types/powerdns';

const origCwd = process.cwd();
const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'pdns-route-access-'));

const SEARCH_RESULTS = [
  { object_type: 'zone', name: 'other.example.', zone_id: 'other.example.' },
  { object_type: 'record', name: 'www.other.example.', zone: 'other.example.', zone_id: 'other.example.' },
  { object_type: 'record', name: 'www.uncached.example.', zone: 'uncached.example.', zone_id: 'uncached.example.' },
  { object_type: 'zone', name: 'own.example.', zone_id: 'own.example.' },
  { object_type: 'record', name: 'www.own.example.', zone: 'own.example.', zone_id: 'own.example.' },
  { object_type: 'comment', name: 'www.own.example.', zone: 'own.example.', zone_id: 'own.example.' },
];
const STATISTICS = [
  { type: 'StatisticItem', name: 'uptime', value: '42' },
  { type: 'RingStatisticItem', name: 'remotes', size: '1', value: [{ name: '192.0.2.1', value: '1' }] },
];

async function main() {
  process.chdir(tmpDir);
  // A stand-in PowerDNS API that records the requests it receives.
  const requests: string[] = [];
  const server = http.createServer((req, res) => {
    requests.push(`${req.method} ${req.url}`);
    const url = req.url ?? '';
    res.setHeader('content-type', 'application/json');
    res.end(JSON.stringify(url.includes('/search-data') ? SEARCH_RESULTS : url.includes('/statistics') ? STATISTICS : {}));
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const pdnsUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  process.env.PDNS_API_URL = pdnsUrl;
  process.env.PDNS_API_KEY = 'test';

  const failures: string[] = [];
  const check = async (name: string, fn: () => Promise<void>) => {
    requests.length = 0;
    try {
      await fn();
    } catch (e) {
      failures.push(`${name}: ${e instanceof Error ? e.message : e}`);
    }
  };

  try {
    const { getDb } = await import('../../src/lib/cache/db');
    const { syncZonesToCache } = await import('../../src/lib/cache/zones');
    const cache = await import('../../src/app/api/pdns/cache/route');
    const config = await import('../../src/app/api/pdns/config/route');
    const search = await import('../../src/app/api/pdns/search/route');
    const servers = await import('../../src/app/api/pdns/servers/route');
    const statistics = await import('../../src/app/api/pdns/statistics/route');
    const zone = await import('../../src/app/api/pdns/zones/[id]/route');

    const roles: UserRole[] = ['Administrator', 'Operator', 'Manager', 'Customer', 'User'];
    for (const role of roles) {
      getDb()
        .prepare(
          `INSERT INTO users (id, username, email, firstname, lastname, role, active, auth_type, session_version)
           VALUES (?, ?, ?, '', '', ?, 1, 'local', 1)`
        )
        .run(`id-${role}`, `test-${role}`, `${role}@example.com`, role);
    }
    const cached = (name: string, account: string) =>
      ({ id: name, name, kind: 'Native', account, dnssec: false, serial: 1 }) as unknown as ZoneListItem;
    syncZonesToCache(pdnsUrl, [cached('own.example.', 'mine'), cached('other.example.', 'theirs')]);

    const request = (role: UserRole, pathname: string, opts: { method?: string; sv?: number; headers?: Record<string, string>; body?: unknown } = {}) =>
      new NextRequest(`http://localhost/api/pdns/${pathname}`, {
        method: opts.method ?? 'GET',
        headers: {
          'content-type': 'application/json',
          'x-user-id': `id-${role}`,
          'x-user-role': role,
          'x-user-name': `test-${role}`,
          'x-user-groups': 'mine',
          'x-user-session-version': String(opts.sv ?? 1),
          ...opts.headers,
        },
        body: opts.body === undefined ? undefined : JSON.stringify(opts.body),
      });

    // 1. A crafted server id must not redirect an authorized call to another zone.
    const own = { params: Promise.resolve({ id: 'own.example.' }) };
    for (const serverId of ['localhost/zones/other.example.?x=', 'localhost/zones/other.example.#', '..', '../servers/localhost']) {
      const headers = { 'x-pdns-server-id': serverId };
      await check(`GET zone with server id ${serverId}`, async () => {
        await zone.GET(request('Customer', 'zones/own.example.', { headers }), own);
        assert.deepEqual(requests, ['GET /api/v1/servers/localhost/zones/own.example.?rrsets=true']);
      });
      await check(`PATCH zone with server id ${serverId}`, async () => {
        await zone.PATCH(request('Customer', 'zones/own.example.', { method: 'PATCH', headers, body: { rrsets: [] } }), own);
        assert.deepEqual(requests, ['PATCH /api/v1/servers/localhost/zones/own.example.']);
      });
    }
    await check('a regular server id is kept', async () => {
      await servers.GET(request('Administrator', 'servers', { headers: { 'x-pdns-server-id': 'ns1.example_a-b' } }));
      assert.deepEqual(requests, ['GET /api/v1/servers/ns1.example_a-b']);
    });

    // 2. Server-wide routes are for administrators and operators.
    const staffRoutes: [string, string, (req: NextRequest) => Promise<Response>][] = [
      ['PUT', 'cache?domain=own.example.', cache.PUT],
      ['GET', 'config', config.GET],
      ['GET', 'servers', servers.GET],
    ];
    for (const [method, pathname, handler] of staffRoutes) {
      for (const role of roles) {
        const staff = role === 'Administrator' || role === 'Operator';
        await check(`${method} ${pathname} as ${role}`, async () => {
          assert.equal((await handler(request(role, pathname, { method }))).status, staff ? 200 : 403);
          assert.equal(requests.length, staff ? 1 : 0);
        });
      }
    }

    // 3. Every route refuses a revoked session before contacting PowerDNS.
    for (const [method, pathname, handler] of [
      ...staffRoutes,
      ['GET', 'search?q=x', search.GET] as (typeof staffRoutes)[number],
      ['GET', 'statistics', statistics.GET] as (typeof staffRoutes)[number],
    ]) {
      await check(`${method} ${pathname} with a revoked session`, async () => {
        assert.equal((await handler(request('Administrator', pathname, { method, sv: 0 }))).status, 401);
        assert.deepEqual(requests, []);
      });
    }

    // 4. Search is limited to the caller's zones.
    const names = async (res: Response) => ((await res.json()) as { zone_id: string }[]).map((r) => r.zone_id);
    for (const role of ['Administrator', 'Operator'] as const) {
      await check(`search as ${role} covers every zone`, async () => {
        assert.equal((await names(await search.GET(request(role, 'search?q=example')))).length, SEARCH_RESULTS.length);
      });
    }
    for (const role of ['Manager', 'Customer', 'User'] as const) {
      await check(`search as ${role} only returns own zones`, async () => {
        const res = await search.GET(request(role, 'search?q=example'));
        assert.equal(res.status, 200);
        assert.deepEqual(await names(res), ['own.example.', 'own.example.', 'own.example.']);
      });
    }
    await check("other groups' matches do not use up the caller's result limit", async () => {
      const res = await search.GET(request('User', 'search?q=example&max=2'));
      assert.deepEqual(await names(res), ['own.example.', 'own.example.']);
      assert.ok(Number(new URL(`http://x${requests[0].split(' ')[1]}`).searchParams.get('max')) > 2);
    });

    // 5. Everyone keeps the dashboard counters; queried names and client IPs are for staff.
    await check('statistics as User', async () => {
      assert.deepEqual(await (await statistics.GET(request('User', 'statistics'))).json(), [STATISTICS[0]]);
    });
    await check('statistics as Operator', async () => {
      assert.deepEqual(await (await statistics.GET(request('Operator', 'statistics'))).json(), STATISTICS);
    });

    if (failures.length) throw new Error(`${failures.length} failed:\n${failures.join('\n')}`);
    console.log('pdns/route-access: ALL PASSED');
  } finally {
    server.closeAllConnections();
    server.close();
    process.chdir(origCwd);
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
