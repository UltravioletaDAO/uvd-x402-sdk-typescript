/**
 * The chain registry, its aliases, the CAIP-2 tables and the facilitator
 * address table are plain objects. A network name that is also a member every
 * object inherits ('constructor', '__proto__', 'toString', ...) must resolve no
 * chain, no CAIP-2 id and no address: only the tables' own entries are
 * networks. Same rule as inherited-token-keys.test.ts for `tokenType`.
 *
 * TypeScript's `string` lets them through from untyped JavaScript or JSON.
 * X402Client.fetch with an offer on an unknown network: src/client/buyer-loop.test.ts.
 */
import { afterEach, describe, expect, it } from 'vitest';
import {
  CHAIN_ALIASES,
  SUPPORTED_CHAINS,
  getChainByName,
  getExplorerTxUrl,
  getNetworkType,
  getSupportedTokens,
  getTokenConfig,
  isChainSupported,
  isTokenSupported,
} from './index';
import { caip2ToChain, chainToCAIP2 } from '../utils/x402';
import { FACILITATOR_ADDRESSES, getFacilitatorAddress } from '../facilitator';
import { X402Client } from '../client/X402Client';
import { CAIP2_IDENTIFIERS } from '../types';
import type { ChainConfig } from '../types';

/** Every member of Object.prototype, plus the case variants getChainByName folds. */
const INHERITED = [
  'constructor',
  '__proto__',
  'toString',
  'toLocaleString',
  'valueOf',
  'hasOwnProperty',
  'isPrototypeOf',
  'propertyIsEnumerable',
  '__defineGetter__',
  '__lookupGetter__',
  'CONSTRUCTOR',
  '__PROTO__',
];

describe('a network name inherited from Object.prototype resolves no chain', () => {
  it.each(INHERITED)('getChainByName(%j) is undefined', (name) => {
    expect(getChainByName(name)).toBeUndefined();
  });

  it.each(INHERITED)('isChainSupported(%j) is false', (name) => {
    expect(isChainSupported(name)).toBe(false);
  });

  it.each(INHERITED)('the chain helpers answer %j as an unknown chain', (name) => {
    expect(getNetworkType(name)).toBeUndefined();
    expect(getExplorerTxUrl(name, '0xabc')).toBeNull();
    expect(getTokenConfig(name)).toBeUndefined();
    expect(isTokenSupported(name, 'usdc')).toBe(false);
    expect(getSupportedTokens(name)).toEqual([]);
  });

  it('every registered chain and every alias still resolves, in any case', () => {
    for (const [name, chain] of Object.entries(SUPPORTED_CHAINS)) {
      expect(getChainByName(name), name).toBe(chain);
      expect(getChainByName(name.toUpperCase()), name).toBe(chain);
      expect(isChainSupported(name), name).toBe(true);
    }
    for (const [alias, target] of Object.entries(CHAIN_ALIASES)) {
      expect(getChainByName(alias), alias).toBe(SUPPORTED_CHAINS[target]);
      expect(getChainByName(alias.toUpperCase()), alias).toBe(SUPPORTED_CHAINS[target]);
    }
  });
});

describe('the CAIP-2 tables answer an inherited name with no network', () => {
  it.each(INHERITED)('caip2ToChain(%j) is null', (name) => {
    expect(caip2ToChain(name)).toBeNull();
  });

  it.each(['near:constructor', 'eip155:__proto__', 'solana:toString'])(
    'caip2ToChain(%j) is null',
    (caip2) => {
      expect(caip2ToChain(caip2)).toBeNull();
    }
  );

  it.each(INHERITED)('chainToCAIP2(%j) hands the unknown name back as it came', (name) => {
    expect(chainToCAIP2(name)).toBe(name);
  });

  it('every CAIP-2 id of the table still maps both ways, the name in any case', () => {
    for (const [name, caip2] of Object.entries(CAIP2_IDENTIFIERS)) {
      expect(caip2ToChain(caip2), caip2).toBe(name);
      expect(chainToCAIP2(name), name).toBe(caip2);
      expect(chainToCAIP2(name.toUpperCase()), name).toBe(caip2);
    }
    expect(chainToCAIP2('xrpl-mainnet')).toBe(chainToCAIP2('xrpl'));
  });
});

describe('the facilitator address table answers an inherited name with no address', () => {
  it.each(INHERITED)('getFacilitatorAddress(%j) is undefined', (name) => {
    expect(getFacilitatorAddress(name)).toBeUndefined();
  });

  it.each(INHERITED)('getFacilitatorAddress(%j, "evm") falls back to the EVM address', (name) => {
    expect(getFacilitatorAddress(name, 'evm')).toBe(FACILITATOR_ADDRESSES.evm);
  });

  it('a listed chain still finds its own address', () => {
    expect(getFacilitatorAddress('solana')).toBe(FACILITATOR_ADDRESSES.solana);
  });
});

describe('X402Client config overrides reach only the registry\'s own chains', () => {
  const base: ChainConfig = { ...SUPPORTED_CHAINS.base };
  const PROBE = 'uvdOwnKeysProbe';

  afterEach(() => {
    // Undo whatever a failing run wrote, so one red test cannot leak into the rest.
    for (const target of [Object.prototype, Object] as Record<string, unknown>[]) {
      delete target.rpcUrl;
      delete target[PROBE];
    }
    Object.keys(SUPPORTED_CHAINS.base).forEach((k) => {
      if (!Object.hasOwn(base, k)) delete (SUPPORTED_CHAINS.base as unknown as Record<string, unknown>)[k];
    });
    Object.assign(SUPPORTED_CHAINS.base, base);
  });

  it('rpcOverrides ignore keys that are not registered chains', () => {
    new X402Client({
      rpcOverrides: JSON.parse('{"__proto__": "http://127.0.0.1:9", "constructor": "http://127.0.0.1:9"}'),
    });
    expect(Object.hasOwn(Object.prototype, 'rpcUrl')).toBe(false);
    expect(Object.hasOwn(Object, 'rpcUrl')).toBe(false);
  });

  it('customChains ignore keys that are not registered chains', () => {
    new X402Client({
      customChains: JSON.parse(`{"__proto__": {"${PROBE}": true}, "constructor": {"${PROBE}": true}}`),
    });
    expect(Object.hasOwn(Object.prototype, PROBE)).toBe(false);
    expect(Object.hasOwn(Object, PROBE)).toBe(false);
  });

  it('a registered chain still takes its rpcOverrides and customChains', () => {
    new X402Client({
      rpcOverrides: { base: 'http://127.0.0.1:9' },
      customChains: { base: { displayName: 'Base (custom)' } },
    });
    expect(SUPPORTED_CHAINS.base.rpcUrl).toBe('http://127.0.0.1:9');
    expect(SUPPORTED_CHAINS.base.displayName).toBe('Base (custom)');
  });
});
