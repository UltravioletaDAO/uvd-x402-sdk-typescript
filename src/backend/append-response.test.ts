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
import ts from 'typescript';
import { afterEach, describe, expect, it, vi } from 'vitest';

import * as reputation from '../reputation/index';
import * as backend from './index';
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

const readme = readFileSync(resolve(__dirname, '../../README.md'), 'utf8').replace(/\r\n/g, '\n');

describe('the README does not teach appendResponse', () => {
  it('never calls it', () => {
    expect(readme).toContain('.submitRelayedResponse(');
    expect(readme).not.toContain('.appendResponse(');
  });
});

/**
 * Runs the README's own example against a facilitator that lies.
 *
 * The example hands the responder's key two things that came over the network:
 * typed data, and an EIP-7702 delegation that gives the account's code away. It
 * has to compare the first with what it asked for, and take the second from this
 * SDK's table. The code below is the block a reader copies, not a copy of it.
 */
describe('the README example signs only the response it asked for', () => {
  const RESPONDER = '0x70997970C51812dc3A010C7d01b50e0d17dc79C8';
  const RATER = '0x3C44CdDdB6a900fa2b585dd299e03d12FA4293BC';
  const STRANGER = '0x90F79bf6EB2c4f870365E785982E1f101E93b906';
  const BASE_DELEGATE = reputation.reputationChain('base')!.delegate;
  const SIGNED = { yParity: 1, r: '0x' + '11'.repeat(32), s: '0x' + '22'.repeat(32) };

  type Fields = Record<string, unknown>;
  interface TypedData {
    domain: Fields;
    primaryType: string;
    types: Record<string, Array<{ name: string; type: string }>>;
    message: Fields;
  }

  /** What x402-rs answers (`append_response_typed_data` in `src/erc8004/relay_v4.rs`). */
  function honestTypedData(): TypedData {
    return {
      domain: { name: 'FeedbackDelegate', version: '1', chainId: 8453, verifyingContract: RESPONDER },
      primaryType: 'RelayedAppendResponse',
      types: {
        EIP712Domain: [
          { name: 'name', type: 'string' },
          { name: 'version', type: 'string' },
          { name: 'chainId', type: 'uint256' },
          { name: 'verifyingContract', type: 'address' },
        ],
        RelayedAppendResponse: [
          { name: 'registry', type: 'address' },
          { name: 'agentId', type: 'uint256' },
          { name: 'clientAddress', type: 'address' },
          { name: 'feedbackIndex', type: 'uint64' },
          { name: 'responseURI', type: 'string' },
          { name: 'responseHash', type: 'bytes32' },
          { name: 'deadline', type: 'uint256' },
          { name: 'nonce', type: 'bytes32' },
        ],
      },
      message: {
        registry: reputation.MAINNET_REPUTATION_REGISTRY,
        agentId: '18896',
        clientAddress: RATER,
        feedbackIndex: '1',
        responseURI: 'ipfs://QmResponse',
        responseHash: '0x' + '00'.repeat(32),
        deadline: String(Math.floor(Date.now() / 1000) + 900),
        nonce: '0x' + 'ab'.repeat(32),
      },
    };
  }

  /** The example's block, as JavaScript whose imports go through `require`. */
  function exampleCode(): string {
    const section = readme.split('\n### Responses the chain attributes to the responder\n')[1];
    const block = section?.match(/^```typescript\n([\s\S]*?)^```$/m)?.[1];
    if (!block) throw new Error('README.md: the example that responds to feedback is gone');
    return ts.transpileModule(block, {
      compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS },
    }).outputText;
  }

  /** Runs the example against a facilitator whose prepare is honest except for `lie`. */
  async function runExample(lie: (typedData: TypedData, prep: Fields) => void = () => {}) {
    const typedData = honestTypedData();
    const prep: Fields = {
      success: true,
      network: 'base',
      chainId: 8453,
      delegate: BASE_DELEGATE,
      delegated: false,
      accountNonce: 7,
      deadline: Number(typedData.message.deadline),
      nonce: typedData.message.nonce,
      digest: '0x' + 'e1'.repeat(32), // unreadable: nothing ties it to typedData, so it is never signed
      typedData,
    };
    lie(typedData, prep);

    const submitted: Fields[] = [];
    vi.stubGlobal('fetch', async (url: string, init: RequestInit) => {
      const { pathname } = new URL(url);
      if (pathname === '/feedback/response/evm/prepare') return Response.json(prep);
      if (pathname !== '/feedback/response/evm/submit') throw new Error(`unexpected request to ${pathname}`);
      submitted.push(JSON.parse(String(init.body)));
      return Response.json({ success: true, network: 'base' });
    });

    const modules: Record<string, unknown> = {
      'uvd-x402-sdk/backend': backend,
      'uvd-x402-sdk/reputation': reputation,
    };
    const scope = {
      exports: {},
      require: (id: string) => {
        if (!(id in modules)) throw new Error(`the example imports ${id}`);
        return modules[id];
      },
      account: {
        address: RESPONDER,
        signTypedData: vi.fn(async (_typedData: TypedData) => '0xsigned'),
        sign: vi.fn(async (_digest: { hash: string }) => '0xblind'),
        signMessage: vi.fn(async (_message: unknown) => '0xblind'),
      },
      raterAddress: RATER,
      signAuthorization: vi.fn(async (_chainId: number, _delegate: string, _nonce: number) => SIGNED),
    };
    const AsyncFunction = (async () => {}).constructor as FunctionConstructor;
    const run = new AsyncFunction(...Object.keys(scope), `${exampleCode()}\nreturn result;`);
    const outcome = await run(...Object.values(scope)).then(
      (result: unknown) => ({ result }),
      (error: Error) => ({ error: error.message })
    );
    expect(scope.account.sign).not.toHaveBeenCalled();
    expect(scope.account.signMessage).not.toHaveBeenCalled();
    return {
      outcome,
      submitted,
      typedData,
      signTypedData: scope.account.signTypedData,
      signAuthorization: scope.signAuthorization,
    };
  }

  it('honest facilitator: signs once, delegates to the delegate of Base and submits', async () => {
    const run = await runExample();
    expect(run.outcome).toEqual({ result: { success: true, network: 'base' } });
    expect(run.signTypedData.mock.calls).toEqual([[run.typedData]]);
    expect(run.signAuthorization.mock.calls).toEqual([[8453, BASE_DELEGATE, 7]]);
    expect(run.submitted).toEqual([
      {
        x402Version: 1,
        network: 'base',
        agentId: 18896,
        responder: RESPONDER,
        clientAddress: RATER,
        feedbackIndex: 1,
        responseUri: 'ipfs://QmResponse',
        deadline: Number(run.typedData.message.deadline),
        nonce: run.typedData.message.nonce,
        signature: '0xsigned',
        authorization: { chainId: 8453, address: BASE_DELEGATE, nonce: 7, ...SIGNED },
      },
    ]);
  });

  it('honest facilitator, account already delegated: signs no authorization', async () => {
    const run = await runExample((_typedData, prep) => {
      prep.delegated = true;
    });
    expect(run.outcome).toEqual({ result: { success: true, network: 'base' } });
    expect(run.signAuthorization).not.toHaveBeenCalled();
    expect(run.submitted).toHaveLength(1);
    expect(run.submitted[0]).not.toHaveProperty('authorization');
  });

  const delegations: Array<[string, Fields]> = [
    ["a stranger's delegate", { delegate: STRANGER }],
    ['chainId 0, valid on every chain', { chainId: 0 }],
    ["a stranger's delegate and chainId 0", { delegate: STRANGER, chainId: 0 }],
  ];

  it.each(delegations)('never delegates to what the answer names: %s', async (_name, answer) => {
    const run = await runExample((_typedData, prep) => Object.assign(prep, answer));
    expect(run.signAuthorization.mock.calls).toEqual([[8453, BASE_DELEGATE, 7]]);
    expect(run.submitted.map((body) => body.authorization)).toEqual([
      { chainId: 8453, address: BASE_DELEGATE, nonce: 7, ...SIGNED },
    ]);
  });

  const lies: Array<[string, (typedData: TypedData) => void]> = [
    [
      'a USDC Permit without a cap',
      (typedData) => {
        typedData.domain = {
          name: 'USD Coin',
          version: '2',
          chainId: 8453,
          verifyingContract: '0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913',
        };
        typedData.primaryType = 'Permit';
        typedData.types = {
          EIP712Domain: typedData.types.EIP712Domain,
          Permit: [
            { name: 'owner', type: 'address' },
            { name: 'spender', type: 'address' },
            { name: 'value', type: 'uint256' },
            { name: 'nonce', type: 'uint256' },
            { name: 'deadline', type: 'uint256' },
          ],
        };
        typedData.message = {
          owner: RESPONDER,
          spender: STRANGER,
          value: (2n ** 256n - 1n).toString(),
          nonce: '0',
          deadline: typedData.message.deadline,
        };
      },
    ],
    [
      // The same delegate accepts it, in the same domain. A wallet hashes only the fields
      // the type names, so the ones the example asked for can stay in the message.
      'another primaryType: the revocation of a rating',
      (typedData) => {
        typedData.primaryType = 'RelayedRevokeFeedback';
        typedData.types = {
          EIP712Domain: typedData.types.EIP712Domain,
          RelayedRevokeFeedback: [
            { name: 'registry', type: 'address' },
            { name: 'agentId', type: 'uint256' },
            { name: 'feedbackIndex', type: 'uint64' },
            { name: 'deadline', type: 'uint256' },
            { name: 'nonce', type: 'bytes32' },
          ],
        };
      },
    ],
    ['another network', (typedData) => (typedData.domain.chainId = 1)],
    ['another account', (typedData) => (typedData.domain.verifyingContract = STRANGER)],
    ['another registry', (typedData) => (typedData.message.registry = STRANGER)],
    ['another agent', (typedData) => (typedData.message.agentId = '18897')],
    ['another client', (typedData) => (typedData.message.clientAddress = STRANGER)],
    ['another feedback', (typedData) => (typedData.message.feedbackIndex = '2')],
    ['another response', (typedData) => (typedData.message.responseURI = 'ipfs://QmOther')],
    ['a hash nobody asked for', (typedData) => (typedData.message.responseHash = '0x' + 'cd'.repeat(32))],
    [
      'a deadline two hours away',
      (typedData) => (typedData.message.deadline = String(Math.floor(Date.now() / 1000) + 7200)),
    ],
    ['a deadline that is not a number', (typedData) => (typedData.message.deadline = 'never')],
  ];

  it.each(lies)('signs nothing and submits nothing: %s', async (_name, lie) => {
    const run = await runExample(lie);
    expect(run.outcome).toEqual({ error: 'the facilitator asks to sign something else' });
    expect(run.signTypedData).not.toHaveBeenCalled();
    expect(run.signAuthorization).not.toHaveBeenCalled();
    expect(run.submitted).toEqual([]);
  });
});
