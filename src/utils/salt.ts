/**
 * uvd-x402-sdk - The escrow `PaymentInfo.salt`, in its one form
 *
 * The salt is a `uint256` in `AuthCaptureEscrow`'s struct and a `bytes32` on
 * the wire: x402-rs reads it as `FixedBytes<32>`, a hex string of exactly 64
 * digits. Before this module each reader of the salt in this SDK had its own
 * criterion, and they disagreed on the same input (measured 2026-11-30 against
 * 2.116.0, c0der's uint/salt inventory, row 8):
 *
 * - `"12345"` was read as HEX by `computeEscrowNonce` and by the lifecycle
 *   order (which signed 74565), and as DECIMAL by `AdvancedEscrowClient`,
 *   whose nonce came out as the one of `0x3039`. Two nonces for one escrow.
 * - `AdvancedEscrowClient` sent the salt as it came: a number left as a JSON
 *   number, a short or odd hex left short or odd. x402-rs rejects all three
 *   (`invalid type: integer`, `invalid string length`, `odd number of
 *   digits`), so the release, the refund or the state query of that escrow
 *   could not go out.
 *
 * Every reader now goes through {@link canonicalEscrowSalt}: one criterion,
 * one form, `0x` + 64 lowercase hex digits. A `0x`-hex string, a safe number
 * or a bigint is read as the same integer every reader already gave it, so a
 * digest or a nonce computed from such a salt does not move. A string with no
 * `0x` is refused instead of read: the readers did not agree on it (`"12345"`
 * above; ethers in `AdvancedEscrowClient` read `"0b101"` as binary 5, the
 * other two as hex 0xb101).
 */

import { X402Error } from '../types';

/** Width of the salt: a `bytes32` on the wire, a `uint256` in the struct. */
const SALT_BYTES = 32;
const SALT_HEX_DIGITS = SALT_BYTES * 2;
const UINT256_LIMIT = 1n << 256n;

const HEX_DIGITS = /^[0-9a-fA-F]+$/;

/**
 * How many characters of a refused value an error repeats. A 64-digit hex
 * string with no 0x is also what a private key looks like, and the error ends
 * up in `result.error` and in logs: only the start and the length are shown,
 * as the Python SDK's twin does.
 */
const SHOWN_CHARS = 8;

/** `text` (in `wrap`), or its first characters and its length when it is long. */
function clipped(text: string, wrap: (t: string) => string, unit: string): string {
  if (text.length <= SHOWN_CHARS) return wrap(text);
  return `${wrap(`${text.slice(0, SHOWN_CHARS)}…`)} (${text.length} ${unit})`;
}

/** The refused value for an error: never whole when long, never through its own toString. */
function shown(value: unknown): string {
  if (typeof value === 'string') return clipped(value, (t) => JSON.stringify(t), 'characters');
  if (typeof value === 'bigint') return clipped(value.toString(), (t) => `${t}n`, 'digits');
  if (value instanceof Uint8Array) return `${value.length} bytes`;
  if (typeof value === 'number' || typeof value === 'boolean' || value == null) return String(value);
  // Objects, symbols and functions: their tag, not a toString of theirs that
  // may throw or not exist (Object.create(null)).
  return Object.prototype.toString.call(value);
}

function refuse(field: string, why: string): X402Error {
  return new X402Error(`${field} ${why}`, 'INVALID_CONFIG');
}

/** `0x` + `digits` left-padded to 64, lowercase. `digits` is known hex, at most 64. */
function padded(digits: string): string {
  return `0x${digits.toLowerCase().padStart(SALT_HEX_DIGITS, '0')}`;
}

/**
 * The escrow salt as the wire carries it: `0x` + 64 lowercase hex digits.
 *
 * Accepted, each read as the integer it is:
 * - a bigint from 0 to 2**256 - 1;
 * - a number that is a safe integer `>= 0` (a larger one was rounded by
 *   `JSON.parse` before it got here, and is refused naming
 *   `Number.MAX_SAFE_INTEGER`);
 * - 1 to 32 bytes (`Uint8Array`, `Buffer`), big-endian;
 * - a hex string that starts with `0x` (or `0X`), of 1 to 64 digits in any
 *   case. A short or odd one is left-padded: `0xabc` is the integer 0xabc,
 *   the same one ethers and the contract read.
 *
 * Refused, with `INVALID_CONFIG`:
 * - any string with no `0x`, with hex letters or not. `"12345"` is 12345 in
 *   decimal and 74565 in hex, and this SDK used to read it both ways; and
 *   whether a random salt happens to be written with only decimal digits is
 *   chance, so the rule does not look at the digits. It is not guessed:
 *   write it as `0x`-hex, or pass a bigint. Same rule as the Python SDK;
 * - more than 32 bytes: over 64 hex digits (leading zeros included), more
 *   than 32 bytes, or a bigint of 2**256 or more. Truncating it would sign
 *   another salt;
 * - a string with whitespace around it (it is not trimmed) or inside it;
 * - empty (`""`, `"0x"`, no bytes), negative, fractional, not hex, or any
 *   other type.
 *
 * The same edges as the Python SDK's twin, decided by c0der for both SDKs
 * (2026-11-30): `0X` is `0x`; whitespace, an empty value, more than 64 hex
 * digits (leading zeros included) and a string with no `0x` are errors;
 * bytes are 1 to 32, big-endian; a number is exact only up to 2**53 - 1 here
 * (a bigint up to 2**256 - 1), an `int` up to 2**256 - 1 in Python.
 *
 * @param field - Named in the error. Default `'paymentInfo.salt'`.
 */
export function canonicalEscrowSalt(salt: unknown, field = 'paymentInfo.salt'): string {
  if (typeof salt === 'bigint') {
    if (salt < 0n) throw refuse(field, `must be a non-negative integer, got ${shown(salt)}`);
    if (salt >= UINT256_LIMIT) {
      throw refuse(field, `is more than ${SALT_BYTES} bytes: ${shown(salt)} is 2**256 or more`);
    }
    return padded(salt.toString(16));
  }

  if (typeof salt === 'number') {
    if (Number.isSafeInteger(salt) && salt >= 0) return padded(salt.toString(16));
    if (Number.isInteger(salt) && salt > 0) {
      // Not `inexactNumberMessage`: its remedy includes decimal strings, and a
      // salt string with no 0x is refused here.
      throw refuse(
        field,
        `is the JSON number ${String(salt)}, larger in magnitude than Number.MAX_SAFE_INTEGER ` +
          '(2**53 - 1): JSON.parse has already rounded it, and hashing it would hash a different ' +
          'salt than the one that was written. Send the salt as a 0x-hex string (or a bigint)'
      );
    }
    throw refuse(field, `must be a non-negative integer, got ${shown(salt)}`);
  }

  if (salt instanceof Uint8Array) {
    if (salt.length === 0) throw refuse(field, 'is empty: 0 bytes');
    if (salt.length > SALT_BYTES) {
      throw refuse(field, `is more than ${SALT_BYTES} bytes: got ${salt.length}`);
    }
    return padded(Array.from(salt, (b) => b.toString(16).padStart(2, '0')).join(''));
  }

  if (typeof salt === 'string') {
    if (salt === '') throw refuse(field, `is empty: ${shown(salt)}`);
    // Not trimmed: whitespace around the salt is refused, like a string with
    // no 0x. The strictest rule, shared with the Python SDK; relaxing it later
    // stays compatible, tightening it would not.
    if (salt.trim() !== salt) {
      throw refuse(field, `has whitespace around it: ${shown(salt)}. Send the salt with nothing around it`);
    }
    // With no 0x the SDK does not guess, letters or not: whether a given
    // random salt is written with only decimal digits is chance, so a rule
    // that looked at them would refuse some salts and read others. The
    // Python SDK applies the same rule.
    if (!salt.startsWith('0x') && !salt.startsWith('0X')) {
      throw refuse(
        field,
        `is ${shown(salt)}: a salt string must start with 0x. Without it the SDK does not ` +
          'guess hex or decimal ("12345" is 12345 in decimal and 74565 in hex), even when it ' +
          'has hex letters. Write it as 0x-hex (the bytes32 the escrow wire carries) or pass a bigint'
      );
    }
    const digits = salt.slice(2);
    if (digits === '') throw refuse(field, `is empty: ${shown(salt)}`);
    if (!HEX_DIGITS.test(digits)) throw refuse(field, `is not hex: ${shown(salt)}`);
    if (digits.length > SALT_HEX_DIGITS) {
      throw refuse(
        field,
        `is more than ${SALT_BYTES} bytes: ${digits.length} hex digits, and a bytes32 has ` +
          `${SALT_HEX_DIGITS}`
      );
    }
    return padded(digits);
  }

  throw refuse(
    field,
    'must be a bytes32: a 0x-hex string, a bigint, a safe integer or up to 32 bytes, got ' +
      `${typeof salt} ${shown(salt)}`
  );
}
