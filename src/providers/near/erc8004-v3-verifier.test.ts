import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as r from './erc8004';
import { createNearLocalSigner, NEAR_ESCROW_CONTRACTS } from './escrow';
import fixture from './vectors/near-erc8004.json';

/*
 * Arras v3 rates through payment-proof-v3.arras-escrow.near: the real row of NEAR_ERC8004_ESCROW_VERIFIERS, no mock.
 * EXPECTED_V3_CONFIG is the get_config that arras docs/MAINNET.md 10.5 (4ff92db) gives for that account: the verifier wasm
 * of payment-proof.arras-escrow.near (arras 40eba87, sha256 ea430d5fbb3bbe3b59adf5c2cd7010e00f295e6be5a37eee935c560c5431e5a0)
 * with new({"escrow": "v3.arras-escrow.near"}). It is the runbook's, not a mainnet reading: v3 is not on chain as this
 * file is written, and the release that adds this row is published only once it is. The testnet rehearsal of
 * 2026-12-17 (MAINNET.md 10.6) read that contract and those fields with its testnet escrow. MEASURED_V2_CONFIG is the
 * get_config of payment-proof.arras-escrow.near read on mainnet on 2026-11-13 (erc8004-v2-verifier.test.ts).
 */
const net = 'near:mainnet' as const;
const t = r.NEAR_ERC8004_CONTRACTS[net];
const V1 = 'erc8004-verifier.arras-escrow.near', V2 = 'payment-proof.arras-escrow.near', V3 = 'payment-proof-v3.arras-escrow.near';
const E1 = 'v1.arras-escrow.near', E2 = 'v2.arras-escrow.near', E3 = 'v3.arras-escrow.near';
const CROSSED = "Verifier is not the one of the payment's escrow";
const UNREGISTERED_ESCROW = 'escrow is not a registered Arras contract for this network';
const UNREGISTERED_VERIFIER = 'Verifier is not registered for network';
const gasOf = { min_gas_verify: '25000000000000', gas_get_payment: '10000000000000', gas_on_payment: '10000000000000' };
const EXPECTED_V3_CONFIG = Object.freeze({ contract: 'erc8004-arras-verifier', escrow: E3, ...gasOf });
const MEASURED_V2_CONFIG = Object.freeze({ contract: 'erc8004-arras-verifier', escrow: E2, ...gasOf });
/**
 * Synthetic: 32 zero bytes in base58, not a v3 payment (there is none yet). V3_PROOF has the shape of the answer of the
 * testnet smoke (MAINNET.md 10.6) with the mainnet smoke's worker account.
 */
const V3_PAYMENT = '1'.repeat(32);
const V3_PROOF = { counterparty: 'worker-v3.arras-escrow.near', role: 'receiver', context: 'em', weight: '100000' };
const nowNs = '1793829600000000000';
const blockHash = '8qbHbw2BbbTHBW1sbeqakYXVKRQM8Ne7pLK7m6CVfeR';
const mainnet = fixture.networks.find(n => n.network === net)!;
const recorded = (contract: string): any =>
  structuredClone(mainnet.calls.find(c => c.contract === contract && c.method === 'get_config')!.result);
const config = (verifier: unknown = recorded(V1)): r.NearErc8004Config => ({
  network: net, identity: recorded(t.identity), reputation: recorded(t.reputation), verifier: structuredClone(verifier) as r.NearErc8004VerifierConfig,
});
const options = (c = config()) => ({ network: net, signerId: 'payer.near', config: c, nowNs });
const feedback = { agent_id: '0', value: '90', value_decimals: 0 };
const bytes = (value: unknown) => ({ result: [...Buffer.from(JSON.stringify(value))] });
const b64 = (value: unknown) => Buffer.from(JSON.stringify(value)).toString('base64');
const answers = (): Record<string, unknown> => ({
  [t.identity]: recorded(t.identity), [t.reputation]: recorded(t.reputation), [V1]: recorded(V1),
  [V2]: { ...MEASURED_V2_CONFIG }, [V3]: { ...EXPECTED_V3_CONFIG },
});
/** RPC double: the get_config of each account it knows; any other account does not exist. */
function rpcFor(byAccount: Record<string, unknown>) {
  return vi.fn(async (_m: string, p: any) => {
    if (!Object.hasOwn(byAccount, p.account_id)) throw new Error(`account ${p.account_id} does not exist while viewing`);
    return bytes(byAccount[p.account_id]);
  });
}
/** A local key whose sign() is a spy: what must not be reached, is not. */
function spySigner() {
  const local = createNearLocalSigner(new Uint8Array(32).fill(1));
  return { publicKey: local.publicKey, sign: vi.fn((digest: Uint8Array) => local.sign(digest)) };
}
/**
 * The recorded mainnet rating (v1) as v3 writes it: the verifier and payment of the call, the receipts of the v3
 * verifier and escrow, and the proof of its new_feedback event (naming `eventVerifier`).
 */
function v3Rating(eventVerifier = V3): any {
  const outcome: any = structuredClone(mainnet.transactions.find(tx => tx.method === 'give_feedback_with_proof')!.result);
  const call = outcome.transaction.actions[0].FunctionCall;
  call.args = b64({ ...JSON.parse(Buffer.from(call.args, 'base64').toString()), verifier: V3, proof: V3_PAYMENT });
  for (const rec of outcome.receipts_outcome) {
    rec.outcome.executor_id = rec.outcome.executor_id === V1 ? V3 : rec.outcome.executor_id === E1 ? E3 : rec.outcome.executor_id;
    rec.outcome.logs = rec.outcome.logs.map((log: string) => {
      if (!log.startsWith('EVENT_JSON:')) return log;
      const event = JSON.parse(log.slice(11));
      if (event.event === 'new_feedback') event.data[0].proof = { verifier: eventVerifier, proof: V3_PAYMENT, ...V3_PROOF };
      return 'EVENT_JSON:' + JSON.stringify(event);
    });
  }
  return outcome;
}
beforeEach(() => vi.stubGlobal('fetch', vi.fn(() => { throw new Error('network forbidden'); })));
afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks(); });

describe('Arras v3 rates through payment-proof-v3.arras-escrow.near (2.119.0)', () => {
  it('maps v3 to its own verifier, never v2\'s or v1\'s; v1, v2, testnet and NEAR_ERC8004_CONTRACTS are unchanged', () => {
    expect(r.NEAR_ERC8004_ESCROW_VERIFIERS).toEqual({
      'near:mainnet': { [E1]: V1, [E2]: V2, [E3]: V3 },
      'near:testnet': { 'arras-v1b-1101.testnet': 'erc8004-verifier.arras-dev.testnet' },
    });
    expect(Object.keys(r.NEAR_ERC8004_ESCROW_VERIFIERS[net])).toEqual([...NEAR_ESCROW_CONTRACTS[net]]);
    expect(r.nearErc8004Verifier(net, E3)).toBe(V3);
    expect(new Set([V1, V2, V3]).size).toBe(3);
    expect(r.nearErc8004Verifier(net, E2)).toBe(V2);
    expect(r.nearErc8004Verifier(net, E1)).toBe(V1);
    for (const notAnEscrow of [V3, 'V3.ARRAS-ESCROW.NEAR', ' v3.arras-escrow.near', 'v3.arras-escrow.near ', 'v3.arras-escrow.near\n',
      'v3.arras-escrow-1102.testnet', 'v4.arras-escrow.near']) {
      expect(() => r.nearErc8004Verifier(net, notAnEscrow)).toThrow(UNREGISTERED_ESCROW);
    }
    expect(() => r.nearErc8004Verifier('near:testnet', E3)).toThrow(UNREGISTERED_ESCROW);
    // Whoever reads the single verifier of the network keeps reading v1's.
    expect([t.verifier, t.escrow]).toEqual([V1, E1]);
  });

  it('accepts the expected get_config of payment-proof-v3, bound to v3, and refuses it with any other escrow', async () => {
    const rpc = rpcFor(answers());
    const c = new r.NearErc8004Client({ network: net, rpc });
    expect(await c.getVerifierConfig(V3)).toEqual(EXPECTED_V3_CONFIG);
    expect(rpc.mock.calls.at(-1)![1].account_id).toBe(V3);
    const quoted = await c.getConfig(r.nearErc8004Verifier(net, E3));
    expect(quoted.verifier).toEqual(EXPECTED_V3_CONFIG);
    expect(rpc.mock.calls.slice(-3).map(([, p]) => p.account_id)).toEqual([t.identity, t.reputation, V3]);
    // v2's verifier is still read and bound to v2.
    expect(await c.getVerifierConfig(V2)).toEqual(MEASURED_V2_CONFIG);
    for (const escrow of [E1, E2, 'v4.arras-escrow.near', 'v3.arras-escrow-1102.testnet', 'constructor']) {
      const lying = new r.NearErc8004Client({ network: net, rpc: rpcFor({ ...answers(), [V3]: { ...EXPECTED_V3_CONFIG, escrow } }) });
      await expect(lying.getVerifierConfig(V3)).rejects.toThrow('Config contract binding mismatch');
      await expect(lying.getConfig(V3)).rejects.toThrow('Config contract binding mismatch');
    }
    // Not a valid account, another contract, gas below the SDK's floor: refused by the schema or the gas range.
    for (const [patch, message] of [[{ escrow: 'V3.ARRAS-ESCROW.NEAR' }, 'Invalid verifier_config response'],
      [{ contract: 'erc8004-payment-proof' }, 'Invalid verifier_config response'], [{ min_gas_verify: '24999999999999' }, 'Invalid config gas range']] as const) {
      const lying = new r.NearErc8004Client({ network: net, rpc: rpcFor({ ...answers(), [V3]: { ...EXPECTED_V3_CONFIG, ...patch } }) });
      await expect(lying.getVerifierConfig(V3)).rejects.toThrow(message);
    }
  });

  it("trusts a verifier by its account: v2's answering v3's config, v3's answering v2's, and lookalikes are refused", async () => {
    const swapped = new r.NearErc8004Client({ network: net, rpc: rpcFor({ ...answers(), [V2]: { ...EXPECTED_V3_CONFIG }, [V3]: { ...MEASURED_V2_CONFIG } }) });
    await expect(swapped.getVerifierConfig(V2)).rejects.toThrow('Config contract binding mismatch');
    await expect(swapped.getVerifierConfig(V3)).rejects.toThrow('Config contract binding mismatch');
    await expect(swapped.getConfig(V3)).rejects.toThrow('Config contract binding mismatch');
    const lookalikes = ['payment-proof-v4.arras-escrow.near', 'payment-proofv3.arras-escrow.near', 'v3.payment-proof.arras-escrow.near',
      'payment-proof-v3.arras-escrow.testnet', 'payment-proof-v3.arras-escrow-1102.testnet', E3];
    const rpc = rpcFor(Object.fromEntries(lookalikes.map(a => [a, { ...EXPECTED_V3_CONFIG }])));
    const c = new r.NearErc8004Client({ network: net, rpc });
    for (const verifier of lookalikes) {
      await expect(c.getVerifierConfig(verifier)).rejects.toThrow(UNREGISTERED_VERIFIER);
      await expect(c.getConfig(verifier)).rejects.toThrow(UNREGISTERED_VERIFIER);
      expect(() => r.buildNearErc8004GiveFeedbackWithProof({ ...options(), ...feedback, verifier, proof: V3_PAYMENT })).toThrow(UNREGISTERED_VERIFIER);
    }
    expect(rpc).not.toHaveBeenCalled();
    // payment-proof-v3 is not a verifier of testnet.
    const testnet = new r.NearErc8004Client({ network: 'near:testnet', rpc });
    await expect(testnet.getVerifierConfig(V3)).rejects.toThrow(UNREGISTERED_VERIFIER);
    expect(rpc).not.toHaveBeenCalled();
  });

  it('give_feedback_with_proof: each escrow through its own verifier; every crossed pair with v3 is refused before signing', () => {
    for (const c of [config(), config(MEASURED_V2_CONFIG), config(EXPECTED_V3_CONFIG)]) {
      for (const [escrow, verifier] of [[E1, V1], [E2, V2], [E3, V3]]) {
        const tx = r.buildNearErc8004GiveFeedbackWithProof({ ...options(c), ...feedback, escrow, verifier, proof: V3_PAYMENT });
        expect(tx.receiverId).toBe(t.reputation);
        expect(tx.actions[0].params.args).toEqual({ ...feedback, verifier, proof: V3_PAYMENT });
        // escrow is not an argument of the call: the descriptor is the one built without it.
        expect(tx).toEqual(r.buildNearErc8004GiveFeedbackWithProof({ ...options(c), ...feedback, verifier, proof: V3_PAYMENT }));
      }
      for (const [escrow, verifier] of [[E3, V2], [E3, V1], [E2, V3], [E1, V3]]) {
        expect(() => r.buildNearErc8004GiveFeedbackWithProof({ ...options(c), ...feedback, escrow, verifier, proof: V3_PAYMENT })).toThrow(CROSSED);
        expect(() => r.buildNearErc8004Transaction('give_feedback_with_proof', { ...options(c), escrow }, { ...feedback, verifier, proof: V3_PAYMENT }))
          .toThrow(CROSSED);
      }
    }
  });

  it("verify_feedback_proof: a config that reads v3 quotes toward payment-proof-v3, never toward v2's verifier", () => {
    const v3 = config(EXPECTED_V3_CONFIG);
    const toV3 = r.buildNearErc8004VerifyFeedbackProof({ ...options(v3), escrow: E3, client: 'payer.near', proof: V3_PAYMENT });
    expect(toV3.receiverId).toBe(V3);
    expect(toV3.actions[0].params).toEqual({ methodName: 'verify_feedback_proof', args: { client: 'payer.near', proof: V3_PAYMENT }, gas: '30000000000000', deposit: '0' });
    expect(toV3).toEqual(r.buildNearErc8004VerifyFeedbackProof({ ...options(v3), client: 'payer.near', proof: V3_PAYMENT }));
    expect(r.buildNearErc8004VerifyFeedbackProof({ ...options(config(MEASURED_V2_CONFIG)), client: 'payer.near', proof: 'p' }).receiverId).toBe(V2);
    expect(() => r.buildNearErc8004VerifyFeedbackProof({ ...options(v3), escrow: E2, client: 'payer.near', proof: V3_PAYMENT })).toThrow(CROSSED);
    expect(() => r.buildNearErc8004VerifyFeedbackProof({ ...options(config(MEASURED_V2_CONFIG)), escrow: E3, client: 'payer.near', proof: V3_PAYMENT })).toThrow(CROSSED);
    expect(() => r.buildNearErc8004VerifyFeedbackProof({ ...options(), escrow: E3, client: 'payer.near', proof: V3_PAYMENT })).toThrow(CROSSED);
  });

  it('signing checks the v3 escrow again, before the signer is reached', async () => {
    const signer = spySigner();
    const sign = (c: r.NearErc8004Config, escrow?: string) => ({ network: net, config: c, nonce: '1', blockHash, nowNs, escrow });
    const rating = r.buildNearErc8004GiveFeedbackWithProof({ ...options(), ...feedback, verifier: V3, proof: V3_PAYMENT });
    expect(typeof await r.signNearErc8004Transaction(rating, signer, sign(config(), E3))).toBe('string');
    expect(signer.sign).toHaveBeenCalledTimes(1);
    signer.sign.mockClear();
    await expect(r.signNearErc8004Transaction(rating, signer, sign(config(), E2))).rejects.toThrow(CROSSED);
    const throughV2 = r.buildNearErc8004GiveFeedbackWithProof({ ...options(), ...feedback, verifier: V2, proof: V3_PAYMENT });
    await expect(r.signNearErc8004Transaction(throughV2, signer, sign(config(), E3))).rejects.toThrow(CROSSED);
    const v3 = config(EXPECTED_V3_CONFIG);
    const precheck = r.buildNearErc8004VerifyFeedbackProof({ ...options(v3), client: 'payer.near', proof: V3_PAYMENT });
    await expect(r.signNearErc8004Transaction(precheck, signer, sign(v3, E2))).rejects.toThrow(CROSSED);
    // The precheck's receiver is v3's verifier: the same descriptor under v2's config is refused.
    await expect(r.signNearErc8004Transaction(precheck, signer, sign(config(MEASURED_V2_CONFIG)))).rejects.toThrow('Descriptor receiver/network mismatch');
    expect(signer.sign).not.toHaveBeenCalled();
    expect(typeof await r.signNearErc8004Transaction(precheck, signer, sign(v3, E3))).toBe('string');
  });

  it('reads a v3 rating: the accepted outcome and its new_feedback; an event naming v2\'s verifier is not this rating', () => {
    const outcome = v3Rating();
    expect(r.parseNearErc8004GiveFeedbackOutcome(outcome, net)).toEqual({ status: 'accepted', feedbackIndex: '1' });
    const event: any = r.parseNearErc8004Events(outcome, net).find(e => e.event === 'new_feedback');
    expect(event.data[0].proof).toEqual({ verifier: V3, proof: V3_PAYMENT, ...V3_PROOF });
    expect(() => r.parseNearErc8004GiveFeedbackOutcome(v3Rating(V2), net)).toThrow('Feedback result/event mismatch');
    expect(() => r.parseNearErc8004GiveFeedbackOutcome(v3Rating(V1), net)).toThrow('Feedback result/event mismatch');
  });

  it('reads verified summaries, lists and proof keys with payment-proof-v3, from the reputation registry', async () => {
    const summary = { count: '1', summary_value: '90', summary_value_decimals: 0, weight_sum: '100000' };
    const rpc = vi.fn(async (_m: string, p: any) => bytes(p.method_name === 'get_verified_summary' ? summary
      : p.method_name === 'list_verified_feedback' ? [] : p.method_name === 'is_proof_pending' ? false : null));
    const c = new r.NearErc8004Client({ network: net, rpc });
    expect(await c.getVerifiedSummary({ agent_id: '0', verifier: V3, context: 'em' })).toEqual(summary);
    expect(await c.listVerifiedFeedback({ agent_id: '0', verifier: V3 })).toEqual([]);
    expect(await c.view('get_proof_feedback', { verifier: V3, proof: V3_PAYMENT, client_address: 'payer.near' })).toBeNull();
    expect(await c.view('is_proof_pending', { verifier: V3, proof: V3_PAYMENT, client_address: 'payer.near' })).toBe(false);
    expect(rpc.mock.calls.every(([, p]) => p.account_id === t.reputation)).toBe(true);
    expect(rpc.mock.calls.map(([, p]) => JSON.parse(Buffer.from(p.args_base64, 'base64').toString()).verifier)).toEqual([V3, V3, V3, V3]);
  });
});
