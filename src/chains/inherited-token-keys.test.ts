/**
 * A chain's `tokens` is a plain object, so a `tokenType` that names a member
 * every object inherits used to resolve to that member as if it were a token.
 * TypeScript's `TokenType` keeps these keys out of typed code; they arrive from
 * untyped JavaScript or a JSON config. Measured on 2.118.0: `getTokenConfig`
 * returned `Object` for `'constructor'` and `Object.prototype` for `'__proto__'`,
 * `isTokenSupported` said `true`, `getChainsByToken` listed 26 chains, and on
 * Hedera `buildPaymentRequirements` asked for 10**18 atomic USDC for "1.00".
 */
import { describe, expect, it } from 'vitest';
import { buildPaymentRequirements } from '../backend';
import { SUPPORTED_CHAINS, getChainsByToken, getTokenConfig, isTokenSupported } from './index';
import type { TokenType } from '../types';

const INHERITED = [
  'constructor',
  'toString',
  'toLocaleString',
  'valueOf',
  'hasOwnProperty',
  'isPrototypeOf',
  'propertyIsEnumerable',
  '__proto__',
  '__defineGetter__',
] as unknown as TokenType[];

const CHAINS = Object.keys(SUPPORTED_CHAINS);

describe('a tokenType inherited from Object.prototype resolves no token', () => {
  it.each(INHERITED)('getTokenConfig(chain, %j) is undefined on every chain', (key) => {
    for (const chain of CHAINS) {
      expect(getTokenConfig(chain, key), chain).toBeUndefined();
    }
  });

  it.each(INHERITED)('isTokenSupported(chain, %j) is false on every chain', (key) => {
    for (const chain of CHAINS) {
      expect(isTokenSupported(chain, key), chain).toBe(false);
    }
  });

  it.each(INHERITED)('getChainsByToken(%j) lists no chain', (key) => {
    expect(getChainsByToken(key)).toEqual([]);
  });

  it('buildPaymentRequirements refuses tokenType "constructor" as an unsupported token', () => {
    expect(() =>
      buildPaymentRequirements({
        amount: '1.00',
        recipient: '0x1111111111111111111111111111111111111111',
        resource: 'https://api.example.com/paid',
        chainName: 'base',
        tokenType: 'constructor' as unknown as TokenType,
      })
    ).toThrow('Token constructor is not supported on base');
  });

  it('a token the chain does register still resolves, and usdc still falls back to chain.usdc', () => {
    expect(getTokenConfig('base', 'eurc')).toBe(SUPPORTED_CHAINS.base.tokens!.eurc);
    expect(isTokenSupported('base', 'eurc')).toBe(true);
    expect(getChainsByToken('eurc').map((c) => c.name)).toContain('base');
    for (const chain of CHAINS) {
      expect(getTokenConfig(chain, 'usdc'), chain).toBe(
        SUPPORTED_CHAINS[chain].tokens?.usdc ?? SUPPORTED_CHAINS[chain].usdc
      );
    }
  });
});
