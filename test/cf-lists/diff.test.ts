import assert from 'node:assert';
import { computeDiff, isEmptyDiff, checkSource, checkThresholds, diffToken } from '../../src/lib/cf-lists/diff';

const d = computeDiff(['b.fr', 'a.fr', 'c.fr'], ['c.fr', 'z.fr']);
assert.deepEqual(d, { toAdd: ['a.fr', 'b.fr'], toRemove: ['z.fr'] });
assert.equal(isEmptyDiff(computeDiff(['a.fr'], ['a.fr'])), true);

assert.deepEqual(checkSource({ desiredCount: 0, currentCount: 5, truncated: false }).ok, false);
assert.equal((checkSource({ desiredCount: 0, currentCount: 5, truncated: false }) as any).kind, 'invalid-source');
assert.equal((checkSource({ desiredCount: 9, currentCount: 5, truncated: true }) as any).kind, 'invalid-source');
assert.equal(checkSource({ desiredCount: 0, currentCount: 0, truncated: false }).ok, true);

const T = { maxRemovals: 20, maxChangePct: 10 };
const names = (n: number, p = 'h') => Array.from({ length: n }, (_, i) => `${p}${i}.fr`);
assert.equal(checkThresholds({ toAdd: [], toRemove: names(20) }, 1000, T).ok, true, '20 retraits = seuil, autorisé');
const r21 = checkThresholds({ toAdd: [], toRemove: names(21) }, 1000, T);
assert.equal(r21.ok, false); assert.equal((r21 as any).kind, 'blocked'); assert.match((r21 as any).reason, /21/);
assert.equal(checkThresholds({ toAdd: names(10), toRemove: [] }, 100, T).ok, true, '10 % pile, autorisé');
assert.equal(checkThresholds({ toAdd: names(11), toRemove: [] }, 100, T).ok, false, '11 % bloqué');
assert.equal(checkThresholds({ toAdd: names(500), toRemove: [] }, 0, T).ok, true, 'liste vide : pas de seuil de pourcentage');

assert.equal(diffToken(d), diffToken(computeDiff(['c.fr', 'b.fr', 'a.fr'], ['z.fr', 'c.fr'])), 'jeton stable');
assert.notEqual(diffToken(d), diffToken({ toAdd: ['a.fr'], toRemove: ['z.fr'] }));
console.log('cf-lists diff: ALL PASSED');

// compareStrings: code-unit order, identical to the default sort, locale-independent.
import { compareStrings } from '../../src/lib/cf-lists/diff';
const sample = ['b.fr', 'a.fr', 'Z.fr', 'a-b.fr', 'a.b.fr', '10.fr', '9.fr', 'é.fr', 'www.a.fr'];
assert.deepEqual([...sample].sort(compareStrings), [...sample].sort());
assert.deepEqual(computeDiff(['a.fr', 'a.fr', 'b.fr'], []).toAdd, ['a.fr', 'b.fr'], 'de-duplicated');
console.log('cf-lists compareStrings: ALL PASSED');
