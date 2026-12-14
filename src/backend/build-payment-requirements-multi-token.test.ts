import { describe, expect, it } from 'vitest';
import {
  buildErc8004PaymentRequirements,
  buildPaymentRequirements,
} from './index';
import { SUPPORTED_CHAINS, getTokenConfig } from '../chains';
import type { TokenType } from '../types';

const RECIPIENT = '0x1111111111111111111111111111111111111111';
const HEDERA_RECIPIENT = '0.0.1234';
const RESOURCE = 'https://api.example.com/paid';

describe('buildPaymentRequirements multi-token support (#5)', () => {
  it('remains byte-for-byte identical to USDC when tokenType is omitted', () => {
    const implicit = buildPaymentRequirements({
      amount: '5.25',
      recipient: RECIPIENT,
      resource: RESOURCE,
      chainName: 'base',
    });
    const explicit = buildPaymentRequirements({
      amount: '5.25',
      recipient: RECIPIENT,
      resource: RESOURCE,
      chainName: 'base',
      tokenType: 'usdc',
    });

    expect(explicit).toEqual(implicit);
    expect(implicit.asset).toBe(getTokenConfig('base', 'usdc')!.address);
    expect(implicit.maxAmountRequired).toBe('5250000');
  });

  it('builds EURC payment requirements on Base using registry address and decimals', () => {
    const eurc = getTokenConfig('base', 'eurc')!;
    const req = buildPaymentRequirements({
      amount: '5.00',
      recipient: RECIPIENT,
      resource: RESOURCE,
      chainName: 'base',
      tokenType: 'eurc',
      x402Version: 2,
    });

    expect(req.asset).toBe(eurc.address);
    expect(req.maxAmountRequired).toBe('5000000');
    expect(req.network).toBe('eip155:8453');
  });

  it('uses the selected token decimals (e.g., 18 decimals on BSC vs 6 on Ethereum)', () => {
    const ethPyusd = getTokenConfig('ethereum', 'pyusd')!;
    const ethReq = buildPaymentRequirements({
      amount: '1.50',
      recipient: RECIPIENT,
      resource: RESOURCE,
      chainName: 'ethereum',
      tokenType: 'pyusd',
    });
    expect(ethReq.asset).toBe(ethPyusd.address);
    expect(ethReq.maxAmountRequired).toBe('1500000');

    // BSC registers no usdt; its Binance-Peg USDC is the 18-decimal token.
    const bscUsdc = getTokenConfig('bsc', 'usdc')!;
    expect(bscUsdc.decimals).toBe(18);
    const bscReq = buildPaymentRequirements({
      amount: '1.50',
      recipient: RECIPIENT,
      resource: RESOURCE,
      chainName: 'bsc',
      tokenType: 'usdc',
    });
    expect(bscReq.asset).toBe(bscUsdc.address);
    expect(bscReq.maxAmountRequired).toBe('1500000000000000000');
  });

  it('throws instead of silently falling back to USDC when tokenType is unsupported on the chain', () => {
    expect(() =>
      buildPaymentRequirements({
        amount: '1.00',
        recipient: RECIPIENT,
        resource: RESOURCE,
        chainName: 'optimism',
        tokenType: 'eurc',
      })
    ).toThrow(/eurc.*not supported.*optimism/i);
  });

  // Hedera answers before the registry lookup, as the Python SDK's Hedera client
  // does, so a token Hedera does not register gets the reason, not just "unsupported".
  it.each(['eurc', 'hbar'])('Hedera refuses tokenType %j: native USDC only', (tokenType) => {
    expect(() =>
      buildPaymentRequirements({
        amount: '1.00',
        recipient: HEDERA_RECIPIENT,
        resource: RESOURCE,
        chainName: 'hedera',
        tokenType: tokenType as TokenType,
        x402Version: 2,
      })
    ).toThrow('Hedera payments support native USDC only; HBAR is for network fees');
  });

  // buildHederaRequirements always names native USDC as the asset, so before
  // 2.118.1 another token's decimals priced a USDC payment (measured on 2.118.0:
  // "1.00" with an 18-decimal token asked for 10**18 atomic USDC).
  it('Hedera refuses a tokenType other than usdc even when the registry lists it', () => {
    const tokens = SUPPORTED_CHAINS['hedera:mainnet'].tokens!;
    tokens.usdt = { address: '0.0.999999', decimals: 18, name: 'USDT', version: '' };
    try {
      expect(() =>
        buildPaymentRequirements({
          amount: '1.00',
          recipient: HEDERA_RECIPIENT,
          resource: RESOURCE,
          chainName: 'hedera',
          tokenType: 'usdt',
          x402Version: 2,
        })
      ).toThrow('Hedera payments support native USDC only; HBAR is for network fees');
    } finally {
      delete tokens.usdt;
    }
  });

  it.each(['constructor', 'toString', '__proto__'])(
    'Hedera never prices tokenType %j from untyped JavaScript at 10**18',
    (key) => {
      expect(() =>
        buildPaymentRequirements({
          amount: '1.00',
          recipient: HEDERA_RECIPIENT,
          resource: RESOURCE,
          chainName: 'hedera',
          tokenType: key as unknown as TokenType,
          x402Version: 2,
        })
      ).toThrow('Hedera payments support native USDC only; HBAR is for network fees');
    }
  );

  it('Hedera without tokenType still asks for native USDC at 6 decimals', () => {
    const req = buildPaymentRequirements({
      amount: '1.00',
      recipient: HEDERA_RECIPIENT,
      resource: RESOURCE,
      chainName: 'hedera',
      x402Version: 2,
    });
    expect(req.asset).toBe('0.0.456858');
    expect(req.maxAmountRequired).toBe('1000000');
  });

  it('forwards tokenType through buildErc8004PaymentRequirements', () => {
    const eurc = getTokenConfig('base', 'eurc')!;
    const req = buildErc8004PaymentRequirements({
      amount: '2.00',
      recipient: RECIPIENT,
      resource: RESOURCE,
      chainName: 'base',
      tokenType: 'eurc',
    });

    expect(req.asset).toBe(eurc.address);
    expect(req.maxAmountRequired).toBe('2000000');
    expect(req.extra['8004-reputation']).toEqual({ includeProof: true });
  });
});
