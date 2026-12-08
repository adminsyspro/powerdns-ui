import assert from 'node:assert';
import { normalizeServerUrl, listSyncIdsForServer } from '@/lib/cf-lists/worker';
import type { ListSync } from '@/lib/cf-lists/store';

assert.strictEqual(normalizeServerUrl('HTTP://Pdns:8081/'), 'http://pdns:8081');
assert.strictEqual(normalizeServerUrl('http://pdns:8081'), 'http://pdns:8081');

const mk = (id: string, connectionId: string) => ({ id, connectionId }) as unknown as ListSync;
const urls: Record<string, string> = {
  c1: 'http://PDNS.example:8081/',
  c2: 'http://other.example:8081',
};
const ids = listSyncIdsForServer(
  'http://pdns.example:8081',
  [mk('a', 'c1'), mk('b', 'c2'), mk('c', 'gone'), mk('d', 'c1')],
  (c) => urls[c],
);
assert.deepStrictEqual(ids, ['a', 'd']);

console.log('worker.test.ts OK');
