/**
 * `Erc8004Client.appendResponse` is deprecated and sends nothing.
 *
 * `POST /feedback/response` requires `clientAddress` and the method never had a
 * parameter for it, so no call was ever accepted. It stays public and answers a
 * failure that names the signed pair. The text and the semantics are shared
 * with `append_response` in the Python SDK: change both or neither.
 */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { Erc8004Client, type Erc8004Network } from './index';

const MESSAGE =
  'appendResponse is deprecated and never worked: the facilitator requires a signed response. ' +
  'Use prepareRelayedResponse and submitRelayedResponse instead.';

/** Answers 200: a call that did go out would come back as a success, not as a network error. */
function stubFetch() {
  const fetch = vi.fn(async () => new Response(JSON.stringify({ success: true, network: 'base' }), { status: 200 }));
  vi.stubGlobal('fetch', fetch);
  return fetch;
}

afterEach(() => vi.unstubAllGlobals());

describe('Erc8004Client.appendResponse', () => {
  type Args = Parameters<Erc8004Client['appendResponse']>;
  const calls: Array<[string, Args]> = [
    ['EVM', ['base', 42, 1, 'Thanks']],
    ['an EVM alias, which comes back as the caller wrote it', ['eip155:8453', 42, 1, 'Thanks']],
    ['Solana with a sealHash', ['solana', '8oo4dC4JvBLwy5', 1, 'Thanks', { sealHash: 'ab'.repeat(32) }]],
    ['a responseUri', ['base', 42, 1, 'Thanks', { responseUri: 'ipfs://response' }]],
    ['an untyped clientAddress', ['base', 42, 1, 'Thanks', { clientAddress: '0x' + '11'.repeat(20) } as Args[4]]],
    ['empty values', ['' as Erc8004Network, '', 0, '', {}]],
  ];

  it.each(calls)('sends nothing and names the signed methods: %s', async (_name, args) => {
    const fetch = stubFetch();
    const client = new Erc8004Client({ baseUrl: 'https://facilitator.example' });
    // toStrictEqual: no `status`, not even an undefined one, because no request was made.
    expect(await client.appendResponse(...args)).toStrictEqual({
      success: false,
      error: MESSAGE,
      network: args[0],
      retryable: false,
      safeToReplay: false,
    });
    expect(fetch).not.toHaveBeenCalled();
  });

  it('names two methods that exist on the client', () => {
    const named = MESSAGE.match(/\w+RelayedResponse/g);
    expect(named).toEqual(['prepareRelayedResponse', 'submitRelayedResponse']);
    for (const name of named!) {
      expect(typeof (Erc8004Client.prototype as unknown as Record<string, unknown>)[name]).toBe('function');
    }
  });
});

describe('the README does not teach appendResponse', () => {
  it('never calls it', () => {
    const readme = readFileSync(resolve(__dirname, '../../README.md'), 'utf8');
    expect(readme).toContain('.submitRelayedResponse(');
    expect(readme).not.toContain('.appendResponse(');
  });
});
