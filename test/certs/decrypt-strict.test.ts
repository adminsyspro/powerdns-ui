import assert from 'node:assert';
import { encrypt, decryptStrict } from '../../src/lib/certs/../crypto';

// round-trips a real ciphertext
const ct = encrypt('super-secret-key-material');
assert.equal(decryptStrict(ct), 'super-secret-key-material', 'round-trips valid ciphertext');

// throws on garbage / plaintext (NOT the lenient return-input behaviour)
assert.throws(() => decryptStrict('not-encrypted-plaintext'), /decrypt/i, 'throws on non-ciphertext');
assert.throws(() => decryptStrict(''), /decrypt/i, 'throws on empty');
// tampered ciphertext (one bit flipped in the last byte) must fail the auth tag
const bytes = Buffer.from(ct, 'base64');
bytes[bytes.length - 1] ^= 1;
const tampered = bytes.toString('base64');
assert.throws(() => decryptStrict(tampered), /decrypt/i, 'throws on tampered ciphertext');

console.log('certs/decrypt-strict: ALL PASSED');
