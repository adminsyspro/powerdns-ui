import assert from 'node:assert';
import { fetchDesiredHostnames, SEARCH_MAX } from '../../src/lib/cf-lists/pdns-source';
import type { SearchRecord, SearchFn } from '../../src/lib/cf-lists/types';

const A = (name: string, content: string): SearchRecord => ({ name, content, type: 'A', disabled: false });
const rule = { ips: ['192.0.2.10'], subnet: '198.51.100.0/28', wwwApex: false };

async function main() {
  const calls: Array<[string, number]> = [];
  const search: SearchFn = async (q, max) => {
    calls.push([q, max]);
    return q === '192.0.2.10' ? [A('a.fr.', '192.0.2.10')] : [A('b.fr.', '198.51.100.3')];
  };
  const r = await fetchDesiredHostnames(search, rule);
  assert.deepEqual(calls, [['192.0.2.10', SEARCH_MAX], ['198.51.100.*', SEARCH_MAX]]);
  assert.deepEqual([...r.hostnames].sort(), ['a.fr', 'b.fr']);
  assert.equal(r.truncated, false);

  const full: SearchFn = async (q) =>
    q === '192.0.2.10' ? Array.from({ length: SEARCH_MAX }, (_, i) => A(`h${i}.fr.`, '192.0.2.10')) : [];
  assert.equal((await fetchDesiredHostnames(full, rule)).truncated, true);

  await assert.rejects(fetchDesiredHostnames(async () => { throw new Error('pdns down'); }, rule), /pdns down/);
  console.log('cf-lists pdns-source: ALL PASSED');
}
main();
