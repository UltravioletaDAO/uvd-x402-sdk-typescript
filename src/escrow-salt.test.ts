/**
 * The escrow `PaymentInfo.salt`: ONE form on the wire, ONE criterion in every
 * reader (c0der uint/salt inventory, 2026-11-30, row 8 of 8).
 *
 * Measured against 2.116.0 before this change, with the same inputs:
 *
 * - `"12345"` was read as hex by `computeEscrowNonce` (nonce of 0x12345) and
 *   by the lifecycle order (it signed 74565), and as DECIMAL by
 *   `AdvancedEscrowClient`, whose nonce was the one of 0x3039. Two nonces for
 *   one escrow, from the same SDK.
 * - `AdvancedEscrowClient` sent the salt as it was handed: a number stayed a
 *   JSON number, `0x5eedc0de` stayed short, `0xabc` stayed odd. x402-rs reads
 *   `FixedBytes<32>` and rejects all three, so the release, the refund or the
 *   state query of that escrow never went out.
 *
 * Every reader now goes through `canonicalEscrowSalt`. The sections below pin:
 * 1. each input form and what it becomes (or why it is refused);
 * 2. one nonce for one escrow, by every path that computes it;
 * 3. the canonical salt on every wire body of `AdvancedEscrowClient`;
 * 4. fixed EIP-712 digests and a fixed escrow nonce that this change must not
 *    move, for a salt that already was canonical.
 *
 * Nothing leaves the process: `fetch` is stubbed, the signer returns a fixed
 * signature, and a transaction handed to the signer is recorded and refused.
 */

import { afterEach, describe, expect, it, vi } from 'vitest';
import { ethers } from 'ethers';

import { canonicalEscrowSalt } from './utils/salt';
import { canonicalEscrowSalt as publicCanonicalEscrowSalt } from './index';
import { buildLifecycleTypedData, type LifecyclePaymentInfo, type LifecycleSigner } from './lifecycle-auth';
import lifecycleVector from './lifecycle-auth.vectors.json';
import preauthVectors from './escrow-preauth.vectors.json';
import {
  buildEscrowPreAuth,
  computeEscrowNonce,
  type EscrowNetworkConfig,
  type EscrowPaymentInfo,
} from './escrow-preauth';
import {
  AdvancedEscrowClient,
  ESCROW_CONTRACTS,
  OPERATOR_ABI,
  PAYMENT_INFO_TYPEHASH,
  type AdvancedPaymentInfo,
} from './backend/index';
import { X402Error } from './types';

const MAX = (1n << 256n) - 1n;
const hex64 = (digits: string): string => `0x${digits.padStart(64, '0')}`;
const AB32 = `0x${'ab'.repeat(32)}`;
const NEWLINE = String.fromCharCode(10);

function caught(fn: () => unknown): X402Error {
  try {
    fn();
  } catch (error) {
    return error as X402Error;
  }
  throw new Error('expected a throw');
}

afterEach(() => {
  vi.unstubAllGlobals();
});

// ============================================================================
// 1 · Each input form
// ============================================================================

describe('canonicalEscrowSalt: each input form', () => {
  it.each<[string, unknown, string]>([
    ['a small int (number 12345)', 12345, hex64('3039')],
    ['a small int (bigint 12345n)', 12345n, hex64('3039')],
    ['zero', 0, hex64('0')],
    ['a 78-digit int (bigint 2**256 - 1)', MAX, `0x${'f'.repeat(64)}`],
    ['32 bytes', new Uint8Array(32).fill(0xab), AB32],
    ['2 bytes, big-endian', new Uint8Array([0x30, 0x39]), hex64('3039')],
    ['2 bytes under 0x10: each byte keeps its two digits', new Uint8Array([0x01, 0x02]), hex64('0102')],
    ['a Buffer', Buffer.from('3039', 'hex'), hex64('3039')],
    ['a short hex', '0x5eedc0de', hex64('5eedc0de')],
    ['an odd hex', '0xabc', hex64('abc')],
    ['a 64-digit hex', AB32, AB32],
    ['a 64-digit hex in capitals, with 0X', `0X${'AB'.repeat(32)}`, AB32],
    ['0x0', '0x0', hex64('0')],
    ['spaces and a newline around', `  0xabc  ${NEWLINE}`, hex64('abc')],
  ])('%s', (_label, salt, expected) => {
    const canonical = canonicalEscrowSalt(salt);
    expect(canonical).toBe(expected);
    expect(canonical).toMatch(/^0x[0-9a-f]{64}$/);
    // Idempotent: the canonical form reads back as itself.
    expect(canonicalEscrowSalt(canonical)).toBe(canonical);
  });

  it.each<[string, unknown, RegExp]>([
    ['only decimal digits with no 0x (12345)', '12345', /must start with 0x/],
    ['only decimal digits, 78 of them (2**256 - 1 in decimal)', MAX.toString(), /must start with 0x/],
    ['only decimal digits, exactly 64', '1'.repeat(64), /must start with 0x/],
    ['only decimal digits with spaces around', ' 12345 ', /must start with 0x/],
    ['64 hex digits with letters and no 0x', 'ab'.repeat(32), /must start with 0x/],
    ['one hex letter and no 0x', 'f', /must start with 0x/],
    ['a binary literal (ethers read 0b101 as 5)', '0b101', /must start with 0x/],
    ['more than 32 bytes: 65 hex digits', `0x1${'0'.repeat(64)}`, /more than 32 bytes: 65 hex digits/],
    ['more than 32 bytes, the extra digits being leading zeros', `0x00${'ab'.repeat(32)}`, /more than 32 bytes: 66 hex digits/],
    ['33 bytes', new Uint8Array(33), /more than 32 bytes: got 33/],
    ['a bigint of 2**256', 1n << 256n, /more than 32 bytes/],
    ['a number past 2**53 - 1 (JSON.parse rounded it)', JSON.parse(MAX.toString()), /MAX_SAFE_INTEGER.*Send the salt as a 0x-hex string/],
    ['an empty string', '', /is empty/],
    ['0x alone', '0x', /is empty/],
    ['only spaces', '   ', /is empty/],
    ['no bytes', new Uint8Array(0), /is empty/],
    ['a negative bigint', -1n, /non-negative/],
    ['a negative number', -1, /non-negative/],
    ['a fraction', 1.5, /non-negative integer/],
    ['NaN', NaN, /non-negative integer/],
    ['Infinity', Infinity, /non-negative integer/],
    ['not hex', '0xzz', /is not hex/],
    ['a space inside', '0xab cd', /is not hex/],
    ['a sign before 0x', '-0x1', /must start with 0x/],
    ['a sign after 0x', '0x-1', /is not hex/],
    ['full-width characters', '０ｘ１２', /must start with 0x/],
    ['null', null, /must be a bytes32/],
    ['undefined', undefined, /must be a bytes32/],
    ['an array of numbers', [0x30, 0x39], /must be a bytes32/],
    ['a boolean', true, /must be a bytes32/],
  ])('refuses %s', (_label, salt, why) => {
    const error = caught(() => canonicalEscrowSalt(salt));
    expect(error).toBeInstanceOf(X402Error);
    expect(error.code).toBe('INVALID_CONFIG');
    expect(error.message.startsWith('paymentInfo.salt ')).toBe(true);
    expect(error.message).toMatch(why);
  });

  it('names the field it is given', () => {
    expect(caught(() => canonicalEscrowSalt('12345', 'payment_info.salt')).message.startsWith('payment_info.salt ')).toBe(true);
    expect(caught(() => canonicalEscrowSalt(2 ** 60, 'payment_info.salt')).message.startsWith('payment_info.salt ')).toBe(true);
  });

  it('is part of the public API, the same function', () => {
    expect(publicCanonicalEscrowSalt).toBe(canonicalEscrowSalt);
  });
});

// ============================================================================
// Harness: an AdvancedEscrowClient on Base whose sends never leave
// ============================================================================

const CHAIN = 8453;
const C = ESCROW_CONTRACTS[CHAIN];
const PAYER = '0x2222222222222222222222222222222222222222';
const SIGNATURE = '0x' + '11'.repeat(65);
const NOT_SENT = 'recorded, not sent';

function paymentInfo(salt: unknown): AdvancedPaymentInfo {
  return {
    operator: C.operator,
    receiver: '0x1111111111111111111111111111111111111111',
    token: C.usdc,
    maxAmount: '5000000',
    preApprovalExpiry: 1760003600,
    authorizationExpiry: 1761036800,
    refundExpiry: 1761641600,
    minFeeBps: 0,
    maxFeeBps: 1800,
    feeReceiver: C.operator,
    salt: salt as string,
  };
}

interface Harness {
  client: AdvancedEscrowClient;
  /** EIP-712 messages handed to the signer. */
  signed: Array<Record<string, string>>;
  /** Calldata of every transaction handed to the signer (none is sent). */
  calldata: string[];
  /** Raw bodies POSTed to the facilitator, as text. */
  bodies: Array<{ url: string; text: string }>;
}

function harness(): Harness {
  const signed: Harness['signed'] = [];
  const calldata: string[] = [];
  const bodies: Harness['bodies'] = [];
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string, init: { body: string }) => {
      bodies.push({ url: String(url), text: init.body });
      return {
        ok: true,
        status: 200,
        json: async () => ({
          success: true,
          transaction: '0xfeed',
          hasCollectedPayment: false,
          capturableAmount: '5000000',
          refundableAmount: '5000000',
          paymentInfoHash: '0x',
        }),
        text: async () => '',
      };
    })
  );
  const signer = {
    provider: null,
    getAddress: async () => PAYER,
    signTypedData: async (_domain: unknown, _types: unknown, message: Record<string, string>) => {
      signed.push(message);
      return SIGNATURE;
    },
    sendTransaction: async (tx: { data: string }) => {
      calldata.push(tx.data);
      throw new Error(NOT_SENT);
    },
  };
  const client = new AdvancedEscrowClient(signer, { chainId: CHAIN, facilitatorUrl: 'http://facilitator.invalid' });
  return { client, signed, calldata, bodies };
}

/** The nonce the pre-auth path computes for this escrow on Base. */
function preauthNonce(salt: unknown): string {
  return computeEscrowNonce(CHAIN, C.escrow, PAYMENT_INFO_TYPEHASH, paymentInfo(salt) as EscrowPaymentInfo);
}

/** The salt word of the PaymentInfo tuple in an operator call. */
function calldataSalt(data: string, method: string): bigint {
  const decoded = new ethers.Interface(OPERATOR_ABI).decodeFunctionData(method, data);
  return BigInt(decoded[0][11]);
}

function lifecycleSalt(salt: unknown): string {
  const doc = buildLifecycleTypedData({
    action: 'release',
    paymentInfo: paymentInfo(salt) as unknown as LifecyclePaymentInfo,
    payer: PAYER,
    amount: '5000000',
    chainId: CHAIN,
    deadline: 1760000600,
    nonce: hex64('01'),
    now: 1760000000,
  });
  return (doc.message.paymentInfo as Record<string, string>).salt;
}

// ============================================================================
// 2 · One nonce for one escrow, by every path
// ============================================================================

describe('one escrow, one nonce: every path reads the salt the same way', () => {
  // Each group is ONE salt written in different forms.
  const GROUPS: Array<[string, string, unknown[]]> = [
    ['12345', hex64('3039'), [12345, 12345n, '0x3039', '0X3039', hex64('3039'), new Uint8Array([0x30, 0x39])]],
    ['0xab*32', AB32, [AB32, `0X${'AB'.repeat(32)}`, BigInt(AB32), new Uint8Array(32).fill(0xab)]],
    ['0x5eedc0de', hex64('5eedc0de'), ['0x5eedc0de', '0x05eedc0de', 0x5eedc0de]],
    ['0x0102', hex64('0102'), [new Uint8Array([0x01, 0x02]), '0x102', 0x0102, 258n]],
  ];

  for (const [name, canonical, forms] of GROUPS) {
    const expectedNonce = preauthNonce(canonical);

    it.each(forms.map((form) => [String(form instanceof Uint8Array ? `${form.length} bytes` : typeof form === 'bigint' ? `${form}n` : form), form]))(
      `salt ${name} given as %s: computeEscrowNonce, authorize, charge, the calldata and the lifecycle order agree`,
      async (_label, form) => {
        expect(preauthNonce(form)).toBe(expectedNonce);

        const { client, signed, calldata } = harness();
        const auth = await client.authorize(paymentInfo(form));
        expect(auth.success).toBe(true);
        expect(signed.at(-1)?.nonce).toBe(expectedNonce);

        await client.charge(paymentInfo(form));
        expect(signed.at(-1)?.nonce).toBe(expectedNonce);
        expect(calldataSalt(calldata.at(-1)!, 'charge')).toBe(BigInt(canonical));

        await client.release(paymentInfo(form));
        expect(calldataSalt(calldata.at(-1)!, 'release')).toBe(BigInt(canonical));
        await client.refundInEscrow(paymentInfo(form));
        expect(calldataSalt(calldata.at(-1)!, 'refundInEscrow')).toBe(BigInt(canonical));
        await client.refundPostEscrow(paymentInfo(form));
        expect(calldataSalt(calldata.at(-1)!, 'refundPostEscrow')).toBe(BigInt(canonical));
        expect(calldata).toHaveLength(4);

        expect(lifecycleSalt(form)).toBe(BigInt(canonical).toString());
      }
    );
  }

  it.each([
    // 2.116.0: computeEscrowNonce hashed 0x12345, the client hashed 0x3039 and
    // the lifecycle order signed 74565.
    ['only decimal digits', '12345'],
    // 2.116.0: computeEscrowNonce and the lifecycle order read it as hex, the
    // client's nonce failed in ethers, and its release went out as given.
    ['hex letters', 'ab'.repeat(32)],
  ])('a salt string with no 0x (%s) is refused by every path, and nothing is signed or sent', async (_label, salt) => {
    expect(caught(() => preauthNonce(salt)).message).toMatch(/^paymentInfo\.salt .*must start with 0x/);
    expect(caught(() => lifecycleSalt(salt)).message).toMatch(/must start with 0x/);

    const { client, signed, calldata, bodies } = harness();
    for (const call of [
      () => client.authorize(paymentInfo(salt)),
      () => client.charge(paymentInfo(salt)),
      () => client.release(paymentInfo(salt)),
      () => client.refundInEscrow(paymentInfo(salt)),
      () => client.refundPostEscrow(paymentInfo(salt)),
      () => client.releaseViaFacilitator(paymentInfo(salt)),
      () => client.refundViaFacilitator(paymentInfo(salt)),
    ]) {
      const result = await call();
      expect(result.success).toBe(false);
      expect(result.error).toMatch(/^paymentInfo\.salt .*must start with 0x/);
    }
    await expect(client.queryEscrowState(paymentInfo(salt))).rejects.toThrow(/must start with 0x/);
    expect(signed).toEqual([]);
    expect(calldata).toEqual([]);
    expect(bodies).toEqual([]);
  });
});

// ============================================================================
// 3 · The wire carries the canonical salt (row 8: C38)
// ============================================================================

describe('AdvancedEscrowClient sends the salt as 0x + 64 hex on every facilitator body', () => {
  const RUNTIME_FORMS: Array<[string, unknown, string]> = [
    ['a number (untyped JS)', 12345, hex64('3039')],
    ['a short hex', '0x5eedc0de', hex64('5eedc0de')],
    ['an odd hex', '0xabc', hex64('abc')],
    ['bytes', new Uint8Array([0x30, 0x39]), hex64('3039')],
    ['capitals with 0X', `0X${'AB'.repeat(32)}`, AB32],
  ];

  /** The salt exactly as written in the JSON text, plus the parsed body. */
  function wireSalt(text: string, path: (body: any) => unknown): { literal: string; parsed: unknown } {
    const literal = /"salt":("[^"]*"|[^,}]*)/.exec(text)?.[1] ?? '';
    return { literal, parsed: path(JSON.parse(text)) };
  }

  it.each(RUNTIME_FORMS)('%s: authorize sends it canonical and hands it back canonical', async (_label, salt, canonical) => {
    const { client, bodies } = harness();
    const input = paymentInfo(salt);
    const result = await client.authorize(input);
    expect(result.success).toBe(true);
    expect(bodies).toHaveLength(1);
    expect(bodies[0].url).toBe('http://facilitator.invalid/settle');
    const { literal, parsed } = wireSalt(bodies[0].text, (b) => b.payload.paymentInfo.salt);
    expect(literal).toBe(JSON.stringify(canonical));
    expect(parsed).toBe(canonical);
    // Only the salt changes form; every other field goes out as given.
    expect(JSON.parse(bodies[0].text).payload.paymentInfo).toEqual({ ...input, salt: canonical });
    // What the caller keeps to release or refund with later.
    expect(result.paymentInfo?.salt).toBe(canonical);
    expect(result.salt).toBe(canonical);
    // The caller's object is not modified.
    expect(input.salt).toBe(salt);
  });

  it.each(RUNTIME_FORMS)('%s: releaseViaFacilitator, refundViaFacilitator and queryEscrowState send it canonical', async (_label, salt, canonical) => {
    const { client, bodies } = harness();

    expect((await client.releaseViaFacilitator(paymentInfo(salt))).success).toBe(true);
    expect((await client.refundViaFacilitator(paymentInfo(salt))).success).toBe(true);
    await client.queryEscrowState(paymentInfo(salt));

    expect(bodies.map((b) => b.url)).toEqual([
      'http://facilitator.invalid/settle',
      'http://facilitator.invalid/settle',
      'http://facilitator.invalid/escrow/state',
    ]);
    const release = wireSalt(bodies[0].text, (b) => b.payload.paymentInfo.salt);
    const refund = wireSalt(bodies[1].text, (b) => b.payload.paymentInfo.salt);
    const state = wireSalt(bodies[2].text, (b) => b.paymentInfo.salt);
    for (const { literal, parsed } of [release, refund, state]) {
      expect(literal).toBe(JSON.stringify(canonical));
      expect(parsed).toBe(canonical);
    }
    expect(JSON.parse(bodies[0].text).action).toBe('release');
    expect(JSON.parse(bodies[1].text).action).toBe('refundInEscrow');
  });

  it('authorize timing out: the state query and the paymentInfo handed back carry the canonical salt', async () => {
    const { client, bodies } = harness();
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string, init: { body: string }) => {
        bodies.push({ url: String(url), text: init.body });
        if (String(url).endsWith('/settle')) throw Object.assign(new Error('aborted'), { name: 'AbortError' });
        return { ok: true, status: 200, json: async () => ({ capturableAmount: '5000000' }), text: async () => '' };
      })
    );
    const result = await client.authorize(paymentInfo('0x5eedc0de'));
    expect(result.success).toBe(true);
    expect(result.paymentInfo?.salt).toBe(hex64('5eedc0de'));
    expect(result.salt).toBe(hex64('5eedc0de'));
    expect(bodies.map((b) => b.url)).toEqual([
      'http://facilitator.invalid/settle',
      'http://facilitator.invalid/escrow/state',
    ]);
    expect(JSON.parse(bodies[1].text).paymentInfo.salt).toBe(hex64('5eedc0de'));
  });

  it('a signed lifecycle order commits to the integer of the salt that is sent', async () => {
    const { client, bodies } = harness();
    const handed: string[] = [];
    const lifecycleSigner: LifecycleSigner = {
      getAddress: () => PAYER,
      signTypedData: async (typedData: string) => {
        handed.push(typedData);
        return { signature: SIGNATURE };
      },
    };
    const result = await client.releaseViaFacilitator(paymentInfo('0x5eedc0de'), undefined, { lifecycleSigner });
    expect(result.success).toBe(true);
    const body = JSON.parse(bodies[0].text);
    expect(body.payload.paymentInfo.salt).toBe(hex64('5eedc0de'));
    expect(JSON.parse(handed[0]).message.paymentInfo.salt).toBe(BigInt(hex64('5eedc0de')).toString());
    expect(body.payload.lifecycleAuth.signature).toBe(SIGNATURE);
  });

  it('buildPaymentInfo returns a given salt canonical and refuses one it would have to guess', () => {
    const { client } = harness();
    expect(client.buildPaymentInfo(PAYER, '5000000', 'standard', '0x5eedc0de').salt).toBe(hex64('5eedc0de'));
    expect(client.buildPaymentInfo(PAYER, '5000000', 'standard', `0X${'AB'.repeat(32)}`).salt).toBe(AB32);
    expect(() => client.buildPaymentInfo(PAYER, '5000000', 'standard', '12345')).toThrow(/must start with 0x/);
    expect(() => client.buildPaymentInfo(PAYER, '5000000', 'standard', 'ab'.repeat(32))).toThrow(/must start with 0x/);
  });

  it('buildPaymentInfo generates a canonical salt, a leading zero byte included', () => {
    vi.stubGlobal('crypto', {
      getRandomValues: (bytes: Uint8Array) => {
        bytes.fill(0xab);
        bytes[0] = 0;
        return bytes;
      },
    });
    const { client } = harness();
    expect(client.buildPaymentInfo(PAYER, '5000000').salt).toBe(`0x00${'ab'.repeat(31)}`);
  });

  it('buildEscrowPreAuth mints a canonical salt, a leading zero byte included, and signs its nonce', async () => {
    vi.stubGlobal('crypto', {
      getRandomValues: (bytes: Uint8Array) => {
        bytes.fill(0xab);
        bytes[0] = 0;
        return bytes;
      },
    });
    const net = preauthVectors.network_config;
    const networkConfig: EscrowNetworkConfig = {
      ...net,
      payment_info_typehash: `0x${net.payment_info_typehash.replace(/^0x/, '')}`,
      tiers: preauthVectors.escrow_tier_windows,
    };
    const signed: string[] = [];
    const header = await buildEscrowPreAuth(
      {
        signTypedData: async (typedData: string) => {
          signed.push(typedData);
          return { signature: SIGNATURE };
        },
      },
      {
        networkConfig,
        payerWallet: PAYER,
        workerWallet: '0x1111111111111111111111111111111111111111',
        bountyAtomic: '100000',
        tier: 'micro',
      }
    );
    const pi = JSON.parse(header).payload.paymentInfo as EscrowPaymentInfo;
    expect(pi.salt).toBe(`0x00${'ab'.repeat(31)}`);
    expect(JSON.parse(signed[0]).message.nonce).toBe(
      computeEscrowNonce(networkConfig.chain_id, networkConfig.escrow, networkConfig.payment_info_typehash, pi)
    );
  });
});

// ============================================================================
// 4 · What already signed right does not move
// ============================================================================

describe('fixed vectors: a canonical salt signs and hashes exactly as before', () => {
  const LIFECYCLE_DIGEST = '0x3dbd8a90a80785131a198a685f9f7400b1bf9a48d998e3aa1853abae56921918';
  // The Python SDK's digest for the same order with salt 0xab*32
  // (src/uint-json.test.ts, PY_REAL_SALT_DIGEST).
  const PY_REAL_SALT_DIGEST = '0x6a02e2629018e31d047184c475981035e40e25aa4359c2f9dfdb421319efe448';

  function lifecycleDigest(salt: unknown): string {
    const doc = buildLifecycleTypedData({
      action: lifecycleVector.action as 'release',
      paymentInfo: { ...(lifecycleVector.paymentInfo as LifecyclePaymentInfo), salt: salt as string },
      payer: lifecycleVector.payer,
      amount: lifecycleVector.amount,
      chainId: lifecycleVector.chainId,
      deadline: lifecycleVector.deadline,
      nonce: lifecycleVector.nonce,
      now: lifecycleVector.deadline - 60,
    });
    return ethers.TypedDataEncoder.hash(doc.domain, doc.types, doc.message);
  }

  it('the pinned lifecycle vector (salt 0x…3039, canonical) keeps its digest, in every form of that salt', () => {
    expect(lifecycleVector.paymentInfo.salt).toBe(hex64('3039'));
    expect(lifecycleVector.digest).toBe(LIFECYCLE_DIGEST);
    for (const form of [lifecycleVector.paymentInfo.salt, 12345, 12345n, '0x3039', new Uint8Array([0x30, 0x39])]) {
      expect(lifecycleDigest(form)).toBe(LIFECYCLE_DIGEST);
    }
  });

  it("the real 32-byte salt keeps the Python SDK's digest, in every form of that salt", () => {
    for (const form of [AB32, `0X${'AB'.repeat(32)}`, BigInt(AB32), new Uint8Array(32).fill(0xab)]) {
      expect(lifecycleDigest(form)).toBe(PY_REAL_SALT_DIGEST);
    }
  });

  it('the pre-auth golden vector (escrow-preauth.vectors.json) keeps its nonce once its salt has its 0x back', () => {
    const fixture = preauthVectors.static_vector;
    const net = preauthVectors.network_config;
    const expected = `0x${fixture.expected_nonce}`;
    const typehash = `0x${net.payment_info_typehash.replace(/^0x/, '')}`;
    const nonceOf = (salt: unknown) =>
      computeEscrowNonce(net.chain_id, net.escrow, typehash, {
        ...(fixture.payment_info as EscrowPaymentInfo),
        salt: salt as string,
      });
    // The file stores 32-byte hex without 0x (EM's secret scanner); every
    // mirrored suite re-prefixes it on load, and so must a caller.
    const bare = fixture.payment_info.salt;
    for (const salt of [`0x${bare}`, `0X${bare.toUpperCase()}`, BigInt(`0x${bare}`)]) {
      expect(nonceOf(salt)).toBe(expected);
    }
    expect(caught(() => nonceOf(bare)).message).toMatch(/must start with 0x/);
  });
});
