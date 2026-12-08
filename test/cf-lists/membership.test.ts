import assert from 'node:assert';
import { cidrContains, searchPatternForCidr, validateRule, searchQueriesFor, hostnamesFor } from '../../src/lib/cf-lists/membership';

const rule = { ips: ['192.0.2.10', '192.0.2.11'], wwwApex: true };
const A = (name: string, content: string, extra: Partial<{ type: string; disabled: boolean }> = {}) =>
  ({ name, content, type: 'A', disabled: false, ...extra });

// cidr
assert.equal(cidrContains('198.51.100.0/28', '198.51.100.15'), true);
assert.equal(cidrContains('198.51.100.0/28', '198.51.100.16'), false);
assert.equal(searchPatternForCidr('198.51.100.0/24'), '198.51.100.*');
assert.equal(searchPatternForCidr('198.51.100.0/28'), '198.51.100.*');
assert.equal(searchPatternForCidr('198.51.0.0/20'), '198.51.*');
assert.equal(searchPatternForCidr('198.0.0.0/8'), '198.*');
assert.throws(() => searchPatternForCidr('0.0.0.0/7'));
assert.throws(() => searchPatternForCidr('nope'));

// validateRule
assert.equal(validateRule(rule), null);
assert.notEqual(validateRule({ ips: [], wwwApex: true }), null, 'at least one IP (the script requires --ip)');
assert.notEqual(validateRule({ ips: ['999.1.1.1'], wwwApex: true }), null);
assert.notEqual(validateRule({ ips: ['192.0.2.1'], subnet: '0.0.0.0/4', wwwApex: true }), null);

// queries
assert.deepEqual(searchQueriesFor({ ips: ['192.0.2.10'], subnet: '198.51.100.0/28', wwwApex: true }), ['192.0.2.10', '198.51.100.*']);

// membership (faithful to the script)
const got = hostnamesFor([
  A('exemple.fr.', '192.0.2.10'),                      // + www.exemple.fr
  A('www.autre.fr.', '192.0.2.11'),                    // no www.www.
  A('a.exemple.fr.', '192.0.2.10'),                    // subdomain: no www
  A('exemple.co.uk.', '192.0.2.10'),                   // 2 dots: no www (current behaviour)
  A('MAJ.Exemple.FR.', '192.0.2.10'),                  // lower-cased
  A('off.fr.', '192.0.2.10', { disabled: true }),      // disabled: ignored
  A('ailleurs.fr.', '192.0.2.99'),                     // other IP: ignored
  A('192.0.2.10.nip.fr.', '203.0.113.1'),             // IP only in the name: ignored
  { name: 'txt.fr.', type: 'TXT', content: '192.0.2.10', disabled: false }, // not an A: ignored
  A('exemple.fr.', '192.0.2.11'),                      // duplicate
], rule);
assert.deepEqual([...got].sort(), ['a.exemple.fr', 'exemple.co.uk', 'exemple.fr', 'maj.exemple.fr', 'www.autre.fr', 'www.exemple.fr']);

const sub = hostnamesFor([A('s.fr.', '198.51.100.5'), A('t.fr.', '198.51.100.20')], { ips: ['192.0.2.1'], subnet: '198.51.100.0/28', wwwApex: false });
assert.deepEqual([...sub], ['s.fr'], 'subnet, and no www when wwwApex = false');
console.log('cf-lists membership: ALL PASSED');

// stripTrailing: rstrip for one character, no regex.
import { stripTrailing } from '../../src/lib/cf-lists/membership';
assert.equal(stripTrailing('exemple.fr.', '.'), 'exemple.fr');
assert.equal(stripTrailing('exemple.fr...', '.'), 'exemple.fr');
assert.equal(stripTrailing('exemple.fr', '.'), 'exemple.fr');
assert.equal(stripTrailing('...', '.'), '');
assert.equal(stripTrailing('', '.'), '');
console.log('cf-lists stripTrailing: ALL PASSED');
