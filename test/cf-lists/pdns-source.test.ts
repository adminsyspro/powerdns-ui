import assert from 'node:assert';
import { fetchDesiredHostnames, SEARCH_MAX } from '../../src/lib/cf-lists/pdns-source';
import type { SearchRecord, SearchFn, ZonesFn } from '../../src/lib/cf-lists/types';

const A = (name: string, content: string): SearchRecord => ({ name, content, type: 'A', disabled: false });
const rule = { ips: ['192.0.2.10'], subnet: '198.51.100.0/28', wwwApex: false, skipShadowed: false };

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

  // skipShadowed (default): names under a more specific zone are dropped; the zone list is read once.
  const Z = (name: string, zone: string): SearchRecord => ({ name, zone, content: '192.0.2.10', type: 'A', disabled: false });
  const shadowSearch: SearchFn = async (q) => q === '192.0.2.10'
    ? [Z('aide.example.', 'aide.example.'), Z('test.aide.example.', 'aide.example.'), Z('inline.test.aide.example.', 'aide.example.')]
    : [];
  let zoneCalls = 0;
  const zones: ZonesFn = async () => { zoneCalls++; return ['aide.example.', 'test.aide.example.']; };
  const defaultRule = { ips: ['192.0.2.10'], wwwApex: false };
  assert.deepEqual([...(await fetchDesiredHostnames(shadowSearch, defaultRule, zones)).hostnames], ['aide.example']);
  assert.equal(zoneCalls, 1);
  assert.deepEqual([...(await fetchDesiredHostnames(shadowSearch, { ...defaultRule, skipShadowed: false }, zones)).hostnames].sort(),
    ['aide.example', 'inline.test.aide.example', 'test.aide.example']);
  assert.equal(zoneCalls, 1, 'zone list not read when the option is off');

  // The zone list is part of the source: no list, or a failing read, is an error (nothing gets written).
  await assert.rejects(fetchDesiredHostnames(shadowSearch, defaultRule), /zone list/i);
  await assert.rejects(fetchDesiredHostnames(shadowSearch, defaultRule, async () => { throw new Error('zones down'); }), /zones down/);
  await assert.rejects(fetchDesiredHostnames(shadowSearch, defaultRule, async () => []), /zone list/i);
  console.log('cf-lists pdns-source: ALL PASSED');
}
main();
