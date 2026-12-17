import { createHash, createPublicKey, verify as nodeVerify } from 'node:crypto';
import { describe, expect, it, vi } from 'vitest';
import v2 from './vectors/arras-v2.json';
import {
  buildEscrowMsg, computePaymentId, createNearLocalSigner, signEscrowAuthorization, buildEscrowAuthorizationDelegate,
  signEscrowLifecycle, NEAR_ESCROW_CONTRACTS, NEAR_ESCROW_V2_CONTRACTS, NEAR_ESCROW_TOKENS,
  type EscrowMsgParams, type NearEscrowNetwork, type NearEscrowPayment, type NearEscrowLifecycleMethod, type NearLocalSigner,
} from './escrow';
import { buildArrasStorageDeposit } from './storage';
import { signOperatorTicket, verifyOperatorTicket } from './ticket';

/*
 * Arras v3 on mainnet, `v3.arras-escrow.near` (arras 4ff92db, docs/MAINNET.md section 10): v2's wasm, byte for byte
 * (ddc5121), in a new account whose `new` sets the caps of decisions 372 and 373. The caps live in the contract; the SDK
 * has none for any Arras escrow. So, for what this SDK signs, v3 is v2 with another account: it runs v2's code, so it
 * takes the v2 msg (`dispute_deadline`, `operator_ticket`) and is listed in NEAR_ESCROW_V2_CONTRACTS too.
 *
 * V2_BYTES_SHA256 is everything the SDK produced for v2 before v3 was registered, recorded on origin/main (e603e15,
 * 2.118.2) before the v3 change: registering v3 must not move v2, as escrow-v1-bytes.test.ts holds v1. Ed25519 is
 * deterministic, so the signed wires are fixed too.
 */
const V2_BYTES_SHA256 = '7b8d3f260868d68a60c620aada30ce052caba20fb64c0c5e9abbadececcb8b12';

const E1 = 'v1.arras-escrow.near', E2 = 'v2.arras-escrow.near', E3 = 'v3.arras-escrow.near';
const net = 'near:mainnet' as const;
const token = NEAR_ESCROW_TOKENS[net];
const payer = createNearLocalSigner(Uint8Array.from({ length: 32 }, (_, i) => i));
const vectorOperator = v2.v2.operator_ticket.llave_de_prueba;
const operator = createNearLocalSigner(Uint8Array.from(Buffer.from(vectorOperator.semilla_hex, 'hex')));
const [T1] = v2.v2.operator_ticket.vectores;
/** Vector V-3 of arras docs/vectores.json: the mainnet one (native USDC). */
const pay = v2.payment_id.vectores[2];
const msg: EscrowMsgParams = { operator_id: pay.operator_id, receiver: pay.receiver, release_deadline: pay.release_deadline,
  reclaim_after: pay.reclaim_after, fee_bps_max: pay.fee_bps_max, terms_hash: pay.terms_hash, salt: pay.salt };
const subject = { payment: { payment_id: pay.payment_id } };
const ticketFor = (contract: string) => signOperatorTicket({ signer: operator, contract, subject, expiry: T1.expiry, now: 0n });
const context = (escrowContract: string, signer: NearLocalSigner = payer, network: NearEscrowNetwork = net) =>
  ({ network, signer, senderId: pay.payer, escrowContract, nonce: '42', maxBlockHeight: '100000000' });
const lifecycle: [NearEscrowLifecycleMethod, Record<string, string>][] = [
  ['release', { payment_id: pay.payment_id }], ['release', { payment_id: pay.payment_id, amount: '400000' }],
  ['refund', { payment_id: pay.payment_id }], ['reclaim', { payment_id: pay.payment_id }], ['withdraw', {}],
  ['withdraw_for', { account: pay.receiver }],
];
/** The three msg shapes a v2-code contract takes: v1's, with dispute_deadline, and with a ticket for `contract`. */
async function msgsFor(contract: string): Promise<EscrowMsgParams[]> {
  const operator_ticket = await ticketFor(contract);
  return [msg, { ...msg, dispute_deadline: pay.release_deadline }, { ...msg, dispute_deadline: pay.release_deadline, operator_ticket }];
}
/** Everything the SDK builds or signs toward one mainnet escrow: msgs, authorizations, lifecycle and storage. */
async function everything(escrowContract: string): Promise<unknown[]> {
  const out: unknown[] = [];
  for (const m of await msgsFor(escrowContract)) {
    out.push(buildEscrowMsg(m), await signEscrowAuthorization({ ...context(escrowContract), token, amount: pay.amount, msg: m }));
  }
  for (const [method, args] of lifecycle) out.push(await signEscrowLifecycle(context(escrowContract), method, args));
  out.push(buildArrasStorageDeposit({ network: net, payerId: pay.payer, escrowContract }));
  return out;
}
/** Independent Borsh reader of the signed NEP-366 wire, verified with Node/OpenSSL (as in escrow.test.ts). */
function decode(payment: NearEscrowPayment) {
  const wire = Buffer.from(payment.payload.signedDelegateAction, 'base64');
  let at = 0;
  const take = (n: number) => { const r = wire.subarray(at, at + n); at += n; return r; };
  const int = (n: number) => { const b = take(n); return b.reduceRight((s, c) => s * 256n + BigInt(c), 0n); };
  const string = () => take(Number(int(4))).toString('utf8');
  const sender = string(), receiver = string(); int(4); int(1);
  const method = string(), argsText = string(), gas = int(8), deposit = int(16);
  int(8); int(8); int(1); const publicKey = take(32);
  const delegate = wire.subarray(0, at); int(1); const signature = take(64);
  expect(at).toBe(wire.length);
  const pk = createPublicKey({ key: Buffer.concat([Buffer.from('302a300506032b6570032100', 'hex'), publicKey]), format: 'der', type: 'spki' });
  const hash = createHash('sha256').update(Buffer.from('6e010040', 'hex')).update(delegate).digest();
  expect(nodeVerify(null, hash, pk, signature)).toBe(true);
  return { sender, receiver, method, argsText, args: JSON.parse(argsText), gas, deposit };
}

describe('Arras v2 bytes do not move with v3', () => {
  it('the three msgs, their authorizations, the six lifecycle calls and storage toward v2.arras-escrow.near', async () => {
    const all = await everything(E2);
    expect(all).toHaveLength(3 * 2 + 6 + 1);
    expect(createHash('sha256').update(JSON.stringify(all)).digest('hex')).toBe(V2_BYTES_SHA256);
  });
});

describe('Arras v3 on mainnet (v3.arras-escrow.near)', () => {
  it('is registered on mainnet after v1 and v2, and runs v2 code; testnet is unchanged', () => {
    expect(NEAR_ESCROW_CONTRACTS).toEqual({ 'near:testnet': ['arras-v1b-1101.testnet'], 'near:mainnet': [E1, E2, E3] });
    expect(NEAR_ESCROW_V2_CONTRACTS).toEqual({ 'near:testnet': [], 'near:mainnet': [E2, E3] });
  });

  it('signs ft_transfer_call to v3 with dispute_deadline and a ticket for v3; a ticket for v2 or v1 does not verify there', async () => {
    const operator_ticket = await ticketFor(E3);
    const m = { ...msg, dispute_deadline: pay.release_deadline, operator_ticket };
    const sign = vi.fn(payer.sign);
    const d = decode(await signEscrowAuthorization({ ...context(E3, { publicKey: payer.publicKey, sign }), token, amount: pay.amount, msg: m }));
    expect(sign).toHaveBeenCalledTimes(1);
    expect(d).toMatchObject({ sender: pay.payer, receiver: token, method: 'ft_transfer_call', deposit: 1n, gas: 100_000_000_000_000n });
    expect(d.argsText).toBe(JSON.stringify({ receiver_id: E3, amount: pay.amount, msg: buildEscrowMsg(m) }));
    const inner = JSON.parse(d.args.msg);
    expect(Object.keys(inner).slice(-2)).toEqual(['dispute_deadline', 'operator_ticket']);
    // The payment ID is the v1 one; the ticket in the signed msg is for that payment in this contract, and only this one.
    expect(computePaymentId({ ...msg, token, payer: pay.payer, amount: pay.amount })).toBe(pay.payment_id);
    const verifies = (contract: string, ticket: unknown) =>
      verifyOperatorTicket({ publicKey: operator.publicKey, contract, subject, ticket: ticket as never, now: 0n });
    expect(verifies(E3, inner.operator_ticket)).toBe(true);
    for (const other of [E2, E1]) {
      expect(verifies(other, inner.operator_ticket)).toBe(false);
      expect(verifies(E3, await ticketFor(other))).toBe(false);
    }
  });

  it('every v2 call toward v3 is the v2 one with only the escrow account changed', async () => {
    const [plain, disputed] = await msgsFor(E3);
    for (const m of [plain, disputed]) {
      const toV3 = decode(await signEscrowAuthorization({ ...context(E3), token, amount: pay.amount, msg: m }));
      const toV2 = decode(await signEscrowAuthorization({ ...context(E2), token, amount: pay.amount, msg: m }));
      expect(toV3.args).toEqual({ ...toV2.args, receiver_id: E3 });
      expect([toV3.sender, toV3.receiver, toV3.method, toV3.gas, toV3.deposit]).toEqual([toV2.sender, toV2.receiver, toV2.method, toV2.gas, toV2.deposit]);
    }
    for (const [method, args] of lifecycle) {
      const onV3 = decode(await signEscrowLifecycle(context(E3), method, args));
      const onV2 = decode(await signEscrowLifecycle(context(E2), method, args));
      expect(onV3.receiver).toBe(E3);
      expect([onV3.sender, onV3.method, onV3.argsText, onV3.gas, onV3.deposit]).toEqual([onV2.sender, onV2.method, onV2.argsText, onV2.gas, onV2.deposit]);
    }
    expect(buildArrasStorageDeposit({ network: net, payerId: pay.payer, escrowContract: E3 }))
      .toEqual({ ...buildArrasStorageDeposit({ network: net, payerId: pay.payer, escrowContract: E2 }), receiverId: E3 });
  });

  it('v1 still refuses the v2 msg that v3 takes, before the signer is called', async () => {
    for (const m of (await msgsFor(E1)).slice(1)) {
      const sign = vi.fn(payer.sign);
      const o = { ...context(E1, { publicKey: payer.publicKey, sign }), token, amount: pay.amount, msg: m };
      expect(() => buildEscrowAuthorizationDelegate(o)).toThrow(/need an Arras v2 escrow/);
      await expect(signEscrowAuthorization(o)).rejects.toThrow(/need an Arras v2 escrow/);
      expect(sign).not.toHaveBeenCalled();
    }
  });

  it.each([
    [net, 'V3.ARRAS-ESCROW.NEAR'], [net, ' v3.arras-escrow.near'], [net, 'v3.arras-escrow.near '], [net, 'v3.arras-escrow.near\n'],
    [net, 'sub.v3.arras-escrow.near'], [net, 'v3.arras-escrow.near.evil.near'], [net, 'v3.аrras-escrow.near'],
    [net, '0xv3.arras-escrow.near'], [net, '0Xv3.arras-escrow.near'], [net, 'v4.arras-escrow.near'], [net, 'v3.arras-escrow.testnet'],
    // The testnet rehearsal of v3, its capturer and its verifier: none of them is an escrow of mainnet.
    [net, 'v3.arras-escrow-1102.testnet'], [net, 'em-capturer-v3.arras-escrow.near'], [net, 'payment-proof-v3.arras-escrow.near'],
    // No testnet v3 is registered.
    ['near:testnet', E3], ['near:testnet', 'v3.arras-escrow-1102.testnet'],
  ] as [NearEscrowNetwork, string][])('%s refuses %j for authorization, every lifecycle call and storage, without calling the signer', async (network, escrowContract) => {
    const sign = vi.fn(payer.sign);
    const o = { ...context(escrowContract, { publicKey: payer.publicKey, sign }, network), token: NEAR_ESCROW_TOKENS[network], amount: pay.amount, msg };
    expect(() => buildEscrowAuthorizationDelegate(o)).toThrow(/escrowContract/);
    await expect(signEscrowAuthorization(o)).rejects.toThrow(/escrowContract/);
    for (const [method, args] of lifecycle) await expect(signEscrowLifecycle(o, method, args)).rejects.toThrow(/escrowContract/);
    expect(() => buildArrasStorageDeposit({ network, payerId: pay.payer, escrowContract })).toThrow(/escrowContract/);
    expect(sign).not.toHaveBeenCalled();
  });
});
