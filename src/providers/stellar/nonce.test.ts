/**
 * The Soroban authorization nonce comes from a cryptographic random generator.
 *
 * Until 2.118.0 `StellarProvider.signPayment` drew it from `Math.random`. It now
 * takes 53 bits of `randomBytes` from `@noble/hashes`, the source the wagmi
 * adapter uses for its EIP-3009 nonce. In Node, noble reads `node:crypto`'s
 * `webcrypto` (the same object as `globalThis.crypto` from Node 19 on, which
 * Node 18 lacks), so that is the object these tests control. Drives the real
 * `signPayment` offline, as `amount.test.ts` does: real `@stellar/stellar-sdk`,
 * only the Soroban RPC and Freighter stubbed.
 */
import { webcrypto } from 'node:crypto';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { Keypair, xdr } from '@stellar/stellar-sdk';

import { StellarProvider } from './index';
import { getChainByName } from '../../chains';
import { X402Error } from '../../types';

const account = (fill: number) => Keypair.fromRawEd25519Seed(Buffer.alloc(32, fill)).publicKey();
const PAYER = account(1);
const RECIPIENT = account(2);

vi.mock('@stellar/freighter-api', () => ({
  isConnected: async () => ({ isConnected: true }),
  requestAccess: async () => ({}),
  getAddress: async () => ({ address: PAYER }),
  signAuthEntry: async () => ({ signedAuthEntry: Buffer.alloc(64).toString('base64') }),
}));

let provider: StellarProvider;
const STELLAR = getChainByName('stellar')!;

beforeAll(async () => {
  vi.stubGlobal(
    'fetch',
    vi.fn(async () => ({ json: async () => ({ result: { sequence: 1000 } }) }))
  );
  provider = new StellarProvider();
  await provider.connect();
});

afterEach(() => {
  vi.restoreAllMocks();
});

afterAll(() => {
  vi.unstubAllGlobals();
});

function forbidMathRandom() {
  return vi.spyOn(Math, 'random').mockImplementation(() => {
    throw new Error('Math.random() must not be used for the Soroban nonce');
  });
}

/** Sign a payment; return the payload's nonce and the one inside the signed entry. */
async function signedNonces(): Promise<[number, string]> {
  const payload = JSON.parse(await provider.signPayment({ recipient: RECIPIENT, amount: '1.00' }, STELLAR));
  const entry = xdr.SorobanAuthorizationEntry.fromXDR(payload.authorizationEntryXdr, 'base64');
  return [payload.nonce, entry.credentials().address().nonce().toString()];
}

describe('StellarProvider.signPayment Soroban nonce', () => {
  it('never calls Math.random, and each payment gets its own safe-integer nonce', async () => {
    const random = forbidMathRandom();
    const [first, firstSigned] = await signedNonces();
    const [second] = await signedNonces();

    expect(random).not.toHaveBeenCalled();
    for (const nonce of [first, second]) {
      expect(Number.isSafeInteger(nonce) && nonce >= 0, String(nonce)).toBe(true);
    }
    expect(first).not.toBe(second);
    expect(firstSigned).toBe(String(first));
  });

  it('is the generator bytes cut to their low 53 bits', async () => {
    const fill = (pattern: (i: number) => number) =>
      vi.spyOn(webcrypto, 'getRandomValues').mockImplementation(<T extends ArrayBufferView | null>(array: T): T => {
        const bytes = new Uint8Array(array!.buffer, array!.byteOffset, array!.byteLength);
        bytes.forEach((_, i) => (bytes[i] = pattern(i)));
        return array;
      });

    fill(() => 0xff);
    expect((await signedNonces())[0]).toBe(Number.MAX_SAFE_INTEGER);
    vi.restoreAllMocks();

    fill((i) => i + 1); // 0x0102030405060708, whose low 53 bits are 0x02030405060708
    expect((await signedNonces())[0]).toBe(0x02030405060708);
  });

  it('a runtime with no secure random source gets an error instead of a nonce', async () => {
    const random = forbidMathRandom();
    // Shadow the prototype's method with an own property, as a runtime without
    // WebCrypto would leave it; deleting the own property restores it.
    Object.defineProperty(webcrypto, 'getRandomValues', { value: undefined, configurable: true });
    try {
      const failure = await provider
        .signPayment({ recipient: RECIPIENT, amount: '1.00' }, STELLAR)
        .then(() => undefined, (error: unknown) => error);
      expect(failure).toBeInstanceOf(X402Error);
      expect((failure as X402Error).code).toBe('PAYMENT_FAILED');
      expect((failure as X402Error).message).toMatch(/crypto\.getRandomValues must be defined/);
    } finally {
      delete (webcrypto as { getRandomValues?: unknown }).getRandomValues;
    }
    expect(random).not.toHaveBeenCalled();
    expect(typeof webcrypto.getRandomValues).toBe('function');
  });
});
