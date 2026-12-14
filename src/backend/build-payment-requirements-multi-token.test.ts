import { describe, expect, it } from 'vitest';
import {
  buildErc8004PaymentRequirements,
  buildPaymentRequirements,
} from './index';
import { getTokenConfig } from '../chains';

const RECIPIENT = '0x1111111111111111111111111111111111111111';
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

    const bscUsdt = getTokenConfig('bsc', 'usdt');
    if (bscUsdt) {
      const bscReq = buildPaymentRequirements({
        amount: '1.50',
        recipient: RECIPIENT,
        resource: RESOURCE,
        chainName: 'bsc',
        tokenType: 'usdt',
      });
      expect(bscReq.asset).toBe(bscUsdt.address);
      expect(bscReq.maxAmountRequired).toBe('1500000000000000000');
    }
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

    expect(() =>
      buildPaymentRequirements({
        amount: '1.00',
        recipient: RECIPIENT,
        resource: RESOURCE,
        chainName: 'hedera',
        tokenType: 'eurc',
        x402Version: 2,
      })
    ).toThrow(/eurc.*not supported.*hedera/i);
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
