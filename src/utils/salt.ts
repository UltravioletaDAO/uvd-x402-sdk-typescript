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
 * one form, `0x` + 64 lowercase hex digits. The integer is the same one it
 * always was for every input that already worked, so a digest or a nonce
 * computed from a canonical salt does not move.
 */

import { X402Error } from '../types';
import { inexactNumberMessage } from './uint';

/** Width of the salt: a `bytes32` on the wire, a `uint256` in the struct. */
const SALT_BYTES = 32;
const SALT_HEX_DIGITS = SALT_BYTES * 2;
const UINT256_LIMIT = 1n << 256n;

const HEX_DIGITS = /^[0-9a-fA-F]+$/;
const DECIMAL_DIGITS = /^[0-9]+$/;

function shown(value: unknown): string {
  if (typeof value === 'string') return JSON.stringify(value);
  if (typeof value === 'bigint') return `${value}n`;
  if (value instanceof Uint8Array) return `${value.length} bytes`;
  return String(value);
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
 * - a hex string, with `0x`/`0X` or without it, of 1 to 64 digits in any
 *   case. A short or odd one is left-padded: `0xabc` is the integer 0xabc,
 *   the same one ethers and the contract read.
 *
 * Refused, with `INVALID_CONFIG`:
 * - a string of ONLY decimal digits with no `0x`. `"12345"` is 12345 in
 *   decimal and 74565 in hex, and this SDK used to read it both ways. It is
 *   not guessed: write it as `0x`-hex, or pass a bigint;
 * - more than 32 bytes: over 64 hex digits (leading zeros included), more
 *   than 32 bytes, or a bigint of 2**256 or more. Truncating it would sign
 *   another salt;
 * - empty (`""`, `"0x"`, no bytes), negative, fractional, not hex, or any
 *   other type.
 *
 * Whitespace around a string is ignored; inside it, it is not hex.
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
      throw new X402Error(inexactNumberMessage(field, salt), 'INVALID_CONFIG');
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
    const text = salt.trim();
    const prefixed = text.startsWith('0x') || text.startsWith('0X');
    const digits = prefixed ? text.slice(2) : text;
    if (digits === '') throw refuse(field, `is empty: ${shown(salt)}`);
    if (!HEX_DIGITS.test(digits)) throw refuse(field, `is not hex: ${shown(salt)}`);
    if (!prefixed && DECIMAL_DIGITS.test(digits)) {
      throw refuse(
        field,
        `is ${shown(salt)}: only decimal digits and no 0x, so it is one integer read as ` +
          'decimal and another read as hex, and the SDK does not guess. Write it as 0x-hex ' +
          '(the bytes32 the escrow wire carries) or pass a bigint'
      );
    }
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
