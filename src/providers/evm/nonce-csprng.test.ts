import { afterEach, describe, expect, it, vi } from 'vitest';
import { ethers } from 'ethers';
import { EVMProvider } from './index';
import { X402Client } from '../../client/X402Client';
import { createPaymentFromWalletClient, type WalletClient } from '../../adapters/wagmi';
import { getChainByName } from '../../chains';
import { decodeX402Header } from '../../utils';

const TEST_PRIVATE_KEY =
  '0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80';
const RECIPIENT = '0x2222222222222222222222222222222222222222';

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('EIP-3009 32-byte CSPRNG nonce generation outside browsers (#3)', () => {
  it('X402Client generates unique 32-byte nonces in Node without calling Math.random()', async () => {
    const mathRandomSpy = vi
      .spyOn(Math, 'random')
      .mockImplementation(() => {
        throw new Error('Math.random() must not be used for EIP-3009 nonces');
      });

    const client = new X402Client({ defaultChain: 'base' });
    await client.connectWithPrivateKey(TEST_PRIVATE_KEY, 'base');

    const first = await client.createPayment({
      amount: '1.00',
      recipient: RECIPIENT,
    });
    const second = await client.createPayment({
      amount: '1.00',
      recipient: RECIPIENT,
    });

    expect(mathRandomSpy).not.toHaveBeenCalled();

    const p1 = decodeX402Header(first.paymentHeader).payload as {
      authorization: { nonce: string };
    };
    const p2 = decodeX402Header(second.paymentHeader).payload as {
      authorization: { nonce: string };
    };

    expect(p1.authorization.nonce).toMatch(/^0x[0-9a-f]{64}$/);
    expect(p2.authorization.nonce).toMatch(/^0x[0-9a-f]{64}$/);
    expect(p1.authorization.nonce).not.toBe(p2.authorization.nonce);
  });

  it('EVMProvider.signPayment generates 32-byte CSPRNG nonces without calling Math.random()', async () => {
    const mathRandomSpy = vi
      .spyOn(Math, 'random')
      .mockImplementation(() => {
        throw new Error('Math.random() must not be used for EIP-3009 nonces');
      });

    const wallet = new ethers.Wallet(TEST_PRIVATE_KEY);
    const provider = new EVMProvider();
    Object.assign(provider as unknown as Record<string, unknown>, {
      signer: wallet,
      address: wallet.address,
      chainId: 8453,
      chainName: 'base',
    });

    const baseChain = getChainByName('base')!;
    const rawHeader = await provider.signPayment(
      { amount: '1.00', recipient: RECIPIENT },
      baseChain
    );

    expect(mathRandomSpy).not.toHaveBeenCalled();
    const decoded = JSON.parse(rawHeader) as { nonce: string };
    expect(decoded.nonce).toMatch(/^0x[0-9a-f]{64}$/);
  });

  it('wagmi createPaymentFromWalletClient generates 32-byte CSPRNG nonces without Math.random()', async () => {
    // Node >= 19 has a global WebCrypto, which the old adapter used before falling back to
    // Math.random(); without it, as on Node 18, only the CSPRNG import keeps Math.random() out.
    vi.stubGlobal('crypto', undefined);
    const mathRandomSpy = vi
      .spyOn(Math, 'random')
      .mockImplementation(() => {
        throw new Error('Math.random() must not be used for EIP-3009 nonces');
      });

    let capturedNonce = '';
    const mockWalletClient: WalletClient = {
      account: { address: '0x3333333333333333333333333333333333333333' },
      signTypedData: async ({ message }) => {
        capturedNonce = String(message.nonce);
        return `0x${'ab'.repeat(65)}` as `0x${string}`;
      },
    };

    await createPaymentFromWalletClient(mockWalletClient, {
      recipient: RECIPIENT,
      amount: '1.00',
      chainName: 'base',
    });

    expect(mathRandomSpy).not.toHaveBeenCalled();
    expect(capturedNonce).toMatch(/^0x[0-9a-f]{64}$/);
  });
});
