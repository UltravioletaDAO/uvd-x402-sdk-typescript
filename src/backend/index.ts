import { parseFacilitatorReceipt, receiptFromErrorBody, mergePaymentResponseHeaders, paymentResponseHeaders, validatePurchaseContext, type FacilitatorReceipt } from "../receipts";
import { bytesToHex, randomBytes } from '@noble/hashes/utils';
export * from "../receipts";
import { parseUnits } from 'ethers';
import { buildHederaRequirements, type HederaNetwork } from '../providers/hedera';
/**
 * uvd-x402-sdk - Backend Utilities
 *
 * Server-side utilities for building x402 payment APIs.
 * These utilities help backend developers:
 * - Build verify/settle requests for the facilitator
 * - Parse X-PAYMENT headers from incoming requests
 * - Configure CORS for x402 payment flows
 * - Create atomic payment handlers
 * - Discover and register resources via Bazaar Discovery API
 * - Manage escrow payments with refund and dispute resolution
 *
 * @example Basic payment flow
 * ```ts
 * import {
 *   parsePaymentHeader,
 *   FacilitatorClient,
 *   X402_CORS_HEADERS,
 * } from 'uvd-x402-sdk/backend';
 *
 * // Parse payment from request header
 * const payment = parsePaymentHeader(req.headers['x-payment']);
 *
 * // Verify with facilitator
 * const client = new FacilitatorClient();
 * const verifyResult = await client.verify(payment, paymentRequirements);
 *
 * // If valid, provide service then settle
 * const settleResult = await client.settle(payment, paymentRequirements);
 * ```
 *
 * @example Escrow payment with refund support
 * ```ts
 * import { EscrowClient } from 'uvd-x402-sdk/backend';
 *
 * const escrow = new EscrowClient();
 *
 * // Hold payment in escrow
 * const escrowPayment = await escrow.createEscrow({
 *   paymentHeader: req.headers['x-payment'],
 *   requirements: paymentRequirements,
 *   escrowDuration: 86400, // 24 hours
 * });
 *
 * // After service delivered, release to recipient
 * await escrow.release(escrowPayment.id);
 *
 * // Or if service failed, request refund
 * await escrow.requestRefund({
 *   escrowId: escrowPayment.id,
 *   reason: 'Service not delivered',
 * });
 * ```
 *
 * @example Resource discovery
 * ```ts
 * import { BazaarClient } from 'uvd-x402-sdk/backend';
 *
 * const bazaar = new BazaarClient();
 * const resources = await bazaar.discover({
 *   category: 'ai',
 *   network: 'base',
 *   maxPrice: '0.10',
 * });
 * ```
 */

import type {
  TokenType,
  X402Header,
  X402PayloadData,
  X402Version,
} from '../types';
import { decodeX402Header, chainToCAIP2, encodeBase64Json, parseNetworkIdentifier } from '../utils';
import { toAtomicUnits } from '../utils/amount';
import { canonicalEscrowSalt } from '../utils/salt';
import { assertTypedDataIntegersExact, toUint } from '../utils/uint';
import {
  REVIEW_WINDOW_SEC,
  REFUND_WINDOW_SEC,
  DEFAULT_MIN_FEE_BPS,
  DEFAULT_MAX_FEE_BPS,
  OPERATOR_FEE_BPS,
} from '../escrow-preauth';
import { buildLifecycleAuth } from '../lifecycle-auth';
import type {
  LifecycleAction,
  LifecycleAuth,
  LifecyclePaymentInfo,
  LifecycleSigner,
} from '../lifecycle-auth';
import { X402Error } from '../types';
import { getChainByName, getTokenConfig, isUsdPegged, usdConversionError } from '../chains';
import { arcUsdc, ESCROW_CONTRACTS, robinhoodUsdg } from '../escrow-contracts';
import {
  AUTHORIZATION_ALREADY_SETTLED,
  AUTHORIZATION_IN_FLIGHT,
  DEFAULT_RETRY_AFTER_SECONDS,
  SETTLEMENT_UNCONFIRMED,
  carryFailureFields,
  isAuthorizationAlreadyUsed,
  isAuthorizationInFlight,
  isReplayableLeaseReason,
  facilitatorFetch,
  failureFields,
  isPaymentReconciliationCode,
  paymentReconciliationFields,
  parseFacilitatorErrorBody,
  readFacilitatorError,
  readSettlementErrorReason,
  settlementErrorReason,
  stripSettlementReference,
} from './facilitator-error';
import type { FacilitatorErrorInfo, FacilitatorFailureFields } from './facilitator-error';
import { bindStackKey, stackKeyFetch, stackKeyFetcher } from './stack-key';
import type { StackKeyOptions } from './stack-key';
import { captureNodeResponse, createDurableAnchorer, isDurableNodeResponse, withDurableEvidence } from './durable';
import type { DurableAnchorer, DurableEvidenceOptions } from './durable';
export type { StackKeyOptions } from './stack-key';
export { DURABLE_DEFAULT_TIMEOUT_MS } from './durable';
export type { DurableEvidenceContext, DurableEvidenceOptions } from './durable';
export { STACK_KEY_HEADER, StackKeyRedirectError } from './stack-key';

// A facilitator refusal is DATA, not prose. `402` and `503` say opposite things
// and this file used to answer both with `success: false` plus a sentence --
// see ./facilitator-error.ts for why that costs the buyer a second payment.
export {
  AMBIGUOUS_LEASE_REASONS,
  AUTHORIZATION_ALREADY_SETTLED,
  AUTHORIZATION_IN_FLIGHT,
  DEFAULT_FACILITATOR_RETRIES,
  DEFAULT_RETRY_AFTER_SECONDS,
  MAX_RETRY_AFTER_SECONDS,
  RECEIPT_REQUEST_CONFLICT,
  REPLAYABLE_LEASE_REASONS,
  SETTLEMENT_UNCONFIRMED,
  WRITER_LEASE_REASONS,
  carryFailureFields,
  facilitatorFetch,
  isAmbiguousLeaseReason,
  isAuthorizationAlreadyUsed,
  isAuthorizationInFlight,
  isReplayableLeaseReason,
  isSettlementUnconfirmed,
  parseFacilitatorErrorBody,
  parseRetryAfterSeconds,
  readFacilitatorError,
} from './facilitator-error';
export type {
  AdmittedAuthorizationCode,
  FacilitatorErrorInfo,
  FacilitatorFailureFields,
  FacilitatorFetchOptions,
  ParsedFacilitatorErrorBody,
  WriterLeaseReason,
} from './facilitator-error';

// ============================================================================
// TYPES
// ============================================================================

/**
 * Payment requirements sent to the facilitator
 */
export interface PaymentRequirements {
  /** Payment scheme */
  scheme: 'exact' | 'escrow' | 'commerce';
  /** Network name (v1) or CAIP-2 identifier (v2) */
  network: string;
  /** Maximum amount required in atomic units (e.g., "1000000" for 1 USDC) */
  maxAmountRequired: string;
  /** Resource URL being paid for */
  resource: string;
  /** Description of what's being paid for */
  description: string;
  /** MIME type of the resource */
  mimeType: string;
  /** Recipient address for payment */
  payTo: string;
  /** Maximum timeout in seconds */
  maxTimeoutSeconds: number;
  /** Token contract address */
  asset: string;
  /** Optional output schema for the resource */
  outputSchema?: unknown;
  /** Optional extra data */
  extra?: unknown;
}

/**
 * Verify request body for the facilitator /verify endpoint -- the **v1**
 * envelope. {@link VerifyRequestV2} is the other one.
 */
export interface VerifyRequest {
  /**
   * Always `1`: this marker names the ENVELOPE, and this envelope is v1.
   *
   * Narrowed from `X402Version` on 2026-09-04. A `VerifyRequest` carrying `2`
   * was always an uninhabitable value -- a body declaring v2 while shaped as
   * v1 -- and typing it as `1 | 2` is what let the payer's marker be copied in
   * here. The payer's version lives in `paymentPayload.x402Version`, which is
   * still the full union.
   */
  x402Version: 1;
  paymentPayload: X402Header;
  paymentRequirements: PaymentRequirements;
}

/**
 * Settle request body for the facilitator /settle endpoint -- the **v1**
 * envelope. {@link SettleRequestV2} is the other one.
 */
export interface SettleRequest {
  /** Always `1` -- see {@link VerifyRequest.x402Version}. */
  x402Version: 1;
  paymentPayload: X402Header;
  paymentRequirements: PaymentRequirements;
}

/**
 * Verify response from the facilitator
 */
export interface VerifyResponse extends FacilitatorFailureFields {
  receipt?: FacilitatorReceipt | null;
  isValid: boolean;
  /**
   * Why the payment is not valid.
   *
   * Read `retryable` before showing this to anyone. When `retryable` is true the
   * facilitator reached NO VERDICT -- it did not reject the payment, so this
   * string is a transport diagnosis, not a rejection, and re-signing on it makes
   * the buyer pay twice.
   */
  invalidReason?: string;
  payer?: string;
  network?: string;
  /**
   * The `Idempotency-Key` this verification carried. Settle the same payment
   * with it (`settle(..., { idempotencyKey })`) so both calls present one
   * purchase binding. Merchant-private: never forward it to the buyer.
   */
  idempotencyKey?: string;
}

/**
 * Settle response from the facilitator
 */
export interface SettleResponse extends FacilitatorFailureFields {
  receipt?: FacilitatorReceipt | null;
  success: boolean;
  transactionHash?: string;
  network?: string;
  /**
   * Transport-level failure (unreachable facilitator, non-2xx, timeout).
   *
   * `success: false` with `retryable: true` is NOT a rejected payment. The
   * authorization is untouched and the same one must be resent; treating it as
   * a refusal and asking for a new signature charges the buyer twice.
   */
  error?: string;
  /**
   * The facilitator's own reason when it settled nothing — e.g. a transfer that
   * mined and reverted. Distinct from `error` above, which is this client
   * failing to ask; this one is the facilitator answering "no".
   */
  errorReason?: string;
  /** The address the facilitator confirmed as the payer. */
  payer?: string;
  /**
   * Settlement proof, present when the ERC-8004 extension asked for it.
   *
   * Typed here rather than only on {@link SettleResponseWithProof} because
   * `settle()` returns it whenever the facilitator sends it, and it is what
   * DX402's `anchorEvidence` needs to reach `verified: true`.
   */
  proofOfPayment?: ProofOfPayment;
  /**
   * The facilitator answered `Idempotent-Replayed: true`: this is its stored
   * answer to an EARLIER settle of this authorization, and no new money moved.
   *
   * It is this caller's own purchase only when the call carried the binding
   * that admitted it -- the same `idempotencyKey`, or the same
   * `X-UVD-Purchase` context. A settle made with a fresh key and no context
   * cannot have admitted anything before, so this client, `verifyAndSettle`
   * and both middlewares answer such a replay as
   * {@link AUTHORIZATION_ALREADY_SETTLED} (or {@link AUTHORIZATION_IN_FLIGHT})
   * instead of a success: the resource must not be served again. Facilitators
   * from 2.39.0 refuse that resend with the same codes themselves.
   */
  replayed?: boolean;
  /**
   * The `Idempotency-Key` this settle carried. After a lost response, resend
   * the same payment with it to receive the original answer instead of a
   * `409`. Merchant-private: never forward it to the buyer.
   */
  idempotencyKey?: string;
}

/**
 * Options for building payment requirements
 */
export interface PaymentRequirementsOptions {
  /** Amount in human-readable format (e.g., "1.00") */
  amount: string;
  /** Recipient address */
  recipient: string;
  /** Resource URL being protected */
  resource: string;
  /** Chain name (e.g., "base") */
  chainName?: string;
  /** Token type from the chain registry (default: "usdc") */
  tokenType?: TokenType;
  /** Description of the resource */
  description?: string;
  /** MIME type of the resource */
  mimeType?: string;
  /** Timeout in seconds (default: 300) */
  timeoutSeconds?: number;
  /** x402 version to use */
  x402Version?: X402Version;
}

/**
 * x402 payment option advertised in a 402 response.
 *
 * The SDK keeps the response shape richer than the minimal protocol fields so
 * servers can preserve settlement-critical metadata such as payTo and extra.
 */
export interface PaymentAcceptance {
  network: string;
  asset: string;
  amount: string;
  /**
   * Payment scheme. REQUIRED by the facilitator's v2 `PaymentRequirementsV2`.
   *
   * Optional here only so existing callers keep compiling — when it is absent,
   * `buildRequirementFromAcceptance` defaults it to `'exact'`. Do not treat its
   * optionality as "the facilitator does not need it": an accepts[] entry that
   * reaches a v2 client without a scheme is unpayable.
   */
  scheme?: string;
  payTo?: string;
  facilitator?: string;
  resource?: string;
  description?: string;
  mimeType?: string;
  maxTimeoutSeconds?: number;
  outputSchema?: unknown;
  extra?: unknown;
}

/**
 * Verified payment context attached by server middleware.
 */
export interface VerifiedPaymentState {
  payment: X402Header;
  requirements: PaymentRequirements;
  verifyResult: VerifyResponse;
  /**
   * Settles once; later calls return the same result. A facilitator replay that
   * this request did not bind (no `X-UVD-Purchase`) comes back as
   * {@link AUTHORIZATION_ALREADY_SETTLED} or {@link AUTHORIZATION_IN_FLIGHT},
   * never as a success, so a replayed X-PAYMENT is not served twice. The
   * receipt headers are added only while the response has not been sent.
   */
  settle: () => Promise<SettleResponse>;
  /** The key sent on this payment's `/verify` and `/settle`. Merchant-private. */
  idempotencyKey?: string;
}

/**
 * Shared server middleware options.
 */
export interface PaymentMiddlewareOptions extends FacilitatorClientOptions {
  /** Alias for baseUrl to keep middleware options ergonomic */
  facilitatorUrl?: string;
  /**
   * Settlement behavior after verification.
   * - manual: verify only; caller settles explicitly
   * - before-handler: settle immediately before calling next()
   */
  settlementStrategy?: 'manual' | 'before-handler';
  /**
   * Opt-in DX402 evidence of each paid response: the body the handler answers
   * with is sealed to the payer and anchored, and the response carries
   * `X-Durable-Evidence`. Only after a successful settle of the same request
   * (in `'manual'` mode, a `settle()` that resolved before the response was
   * complete); a body over `maxBodyBytes`, an event stream, a timeout or a
   * failed anchor leave the response and the payment as they were, with a
   * skip notice. Off when absent. See {@link DurableEvidenceOptions}.
   */
  durable?: DurableEvidenceOptions;
  /**
   * Networks this server verifies itself, beside the facilitator. Opt-in:
   * absent, every payment goes to the facilitator exactly as before, and with
   * it only the payments of the listed networks are taken out of that path.
   * See {@link LocalVerifiers}.
   */
  localVerifiers?: LocalVerifiers;
}

/**
 * Local verifiers by network type. Only `nano` today: the facilitator does not
 * settle Nano, so a Nano payment is a send block already confirmed on the
 * ledger, read from the merchant's own node. Its "settle" settles nothing more
 * and answers with the block hash.
 */
export interface LocalVerifiers {
  /**
   * Build it with `createNanoVerifier` from `uvd-x402-sdk/nano`. It checks each
   * payment against the requirements of the request it arrives on and the order
   * the 402 issued; the fetch/Hono paywall puts that order (`extra.nano`) in
   * every Nano accept it advertises, using the verifier's `issuer`.
   */
  nano?: ((payment: X402Header, requirements: PaymentRequirements) => Promise<VerifyResponse>) & {
    issuer?: { issue(request: { payTo: string; amountRaw: string; resource: string }): unknown };
  };
}

/** `requirements` with a fresh Nano order in `extra.nano` on every Nano entry, when a Nano issuer is configured. */
function withNanoOrders(requirements: PaymentRequirements[], local: LocalVerifiers | undefined): PaymentRequirements[] {
  const issuer = local?.nano?.issuer;
  if (!issuer) return requirements;
  return requirements.map((requirement) => {
    const isNano = typeof requirement.network === 'string'
      && getChainByName(parseNetworkIdentifier(requirement.network))?.networkType === 'nano';
    if (!isNano) return requirement;
    const nano = issuer.issue({ payTo: requirement.payTo, amountRaw: requirement.maxAmountRequired, resource: requirement.resource });
    return { ...requirement, extra: { ...(isObject(requirement.extra) ? requirement.extra : {}), nano } };
  });
}

/** `client`, with the payments of the `local` networks verified without the facilitator. */
function withLocalVerifiers(client: FacilitatorClient, local: LocalVerifiers | undefined): FacilitatorClient {
  const nano = local?.nano;
  if (!nano) return client;
  const isNano = (payment: X402Header) => typeof payment?.network === 'string'
    && getChainByName(parseNetworkIdentifier(payment.network))?.networkType === 'nano';
  const verified = new WeakMap<X402Header, VerifyResponse>();
  const wrapped = Object.create(client) as FacilitatorClient;
  wrapped.verify = async (payment, requirements, callOptions) => {
    if (!isNano(payment)) return client.verify(payment, requirements, callOptions);
    const result = await nano(payment, requirements);
    if (result.isValid) verified.set(payment, result);
    return result;
  };
  wrapped.settle = async (payment, requirements, callOptions) => {
    if (!isNano(payment)) return client.settle(payment, requirements, callOptions);
    const result = verified.get(payment);
    if (!result) return { success: false, errorReason: 'nano_payment_not_verified', network: payment.network };
    const transactionHash = (payment.payload as { blockHash?: string }).blockHash;
    return { success: true, transactionHash, network: result.network ?? payment.network, payer: result.payer };
  };
  return wrapped;
}

/** The anchorer of `options.durable`, bound to the paywall's facilitator and stack key. */
function durableAnchorerFor(options: PaymentMiddlewareOptions): DurableAnchorer | undefined {
  return createDurableAnchorer(options.durable, {
    facilitator: options.facilitatorUrl || options.baseUrl || 'https://facilitator.ultravioletadao.xyz',
    stackKey: options.stackKey,
    stackKeyHosts: options.stackKeyHosts,
  });
}

/**
 * Custom resolver for selecting the correct payment requirement when multiple
 * accepts are advertised.
 */
export type PaymentRequirementResolver = (
  payment: X402Header,
  requirements: PaymentRequirements[]
) => PaymentRequirements | null | Promise<PaymentRequirements | null>;

// ============================================================================
// HEADER PARSING
// ============================================================================

/**
 * Parse X-PAYMENT or PAYMENT-SIGNATURE header value
 *
 * @param headerValue - Base64-encoded header value (or undefined/null)
 * @returns Parsed x402 header object, or null if invalid
 *
 * @example
 * ```ts
 * // Express.js
 * const payment = parsePaymentHeader(req.headers['x-payment']);
 * if (!payment) {
 *   return res.status(400).json({ error: 'Invalid payment header' });
 * }
 * ```
 */
export function parsePaymentHeader(
  headerValue: string | undefined | null
): X402Header | null {
  if (!headerValue) {
    return null;
  }

  try {
    const payment = decodeX402Header(headerValue);
    // JSON decoding alone does not validate the envelope. Network is read by
    // the requirement resolver before the facilitator can validate the rest.
    if (!payment || typeof payment !== 'object' || Array.isArray(payment)) return null;
    const network = networkOfPayload(payment);
    if (typeof network !== 'string' || !network.trim()
      || network !== network.trim()) return null;
    return payment;
  } catch {
    return null;
  }
}

/**
 * Extract payment header from request headers object
 *
 * Accepts either header, or both with identical values after HTTP optional
 * whitespace is removed. Conflicting values are invalid.
 *
 * @param headers - Request headers object (case-insensitive)
 * @returns Parsed x402 header object, or null if not found/invalid
 *
 * @example
 * ```ts
 * const payment = extractPaymentFromHeaders(req.headers);
 * ```
 */
export function extractPaymentFromHeaders(
  headers: Record<string, string | string[] | undefined>
): X402Header | null {
  const result = readPaymentHeaders(headers);
  return result.kind === 'payment' ? result.payment : null;
}

type PaymentHeaderResult =
  | { kind: 'missing' }
  | { kind: 'invalid' }
  | { kind: 'conflict' }
  | { kind: 'payment'; payment: X402Header };

/** One selection rule for extraction, Express, Hono and Fetch paywalls. */
function readPaymentHeaders(
  headers: Record<string, string | string[] | undefined>
): PaymentHeaderResult {
  const values: string[] = [];
  for (const [key, value] of Object.entries(headers)) {
    if (!['x-payment', 'payment-signature'].includes(key.toLowerCase()) || value === undefined) continue;
    const entries = Array.isArray(value) ? value : [value];
    if (entries.length === 0 || entries.some(entry => typeof entry !== 'string')) return { kind: 'invalid' };
    // HTTP optional whitespace is SP/HTAB; do not rewrite the base64 payload.
    values.push(...entries.map(entry => entry.replace(/^[ \t]+|[ \t]+$/g, '')));
  }
  if (values.length === 0) return { kind: 'missing' };
  if (values.some(value => value !== values[0])) return { kind: 'conflict' };
  const payment = parsePaymentHeader(values[0]);
  return payment ? { kind: 'payment', payment } : { kind: 'invalid' };
}

function paymentHeaderError(kind: 'invalid' | 'conflict'): string {
  return kind === 'conflict' ? 'Conflicting payment headers' : 'Invalid payment header';
}
// ============================================================================
// REQUEST BUILDERS
// ============================================================================

/**
 * Build payment requirements for the facilitator
 *
 * @param options - Payment requirements options
 * @returns PaymentRequirements object ready for verify/settle
 *
 * @example
 * ```ts
 * const requirements = buildPaymentRequirements({
 *   amount: '1.00',
 *   recipient: '0x1234...',
 *   resource: 'https://api.example.com/premium-data',
 *   chainName: 'base',
 * });
 * ```
 */
export function buildPaymentRequirements(
  options: PaymentRequirementsOptions
): PaymentRequirements {
  const {
    amount,
    recipient,
    resource,
    chainName = 'base',
    tokenType = 'usdc',
    description = 'Payment for resource access',
    mimeType = 'application/json',
    timeoutSeconds = 300,
    x402Version = 1,
  } = options;

  const chain = getChainByName(chainName);
  if (!chain) {
    throw new Error(`Unsupported chain: ${chainName}`);
  }

  if (chain.networkType === 'hedera') {
    if (options.x402Version !== 2) throw new Error('Native Hedera supports only x402 v2');
    // buildHederaRequirements always names native USDC as the asset, so any other
    // tokenType would only change the decimals the amount is scaled by. Refused
    // before the registry lookup, in the same order as the Python SDK's Hedera client.
    if (tokenType !== 'usdc') throw new Error('Hedera payments support native USDC only; HBAR is for network fees');
  }

  const token = getTokenConfig(chain.name, tokenType);
  if (!token) {
    throw new Error(`Token ${tokenType} is not supported on ${chainName}`);
  }

  if (chain.networkType === 'hedera') {
    const native = buildHederaRequirements({ network: chain.name as HederaNetwork,
      payTo: recipient, amountAtomic: parseUnits(amount, token.decimals).toString(),
      maxTimeoutSeconds: Math.min(options.timeoutSeconds ?? 180, 180) });
    return { scheme: 'exact', network: native.network, asset: native.asset,
      maxAmountRequired: native.amount, payTo: recipient, resource, description, mimeType,
      maxTimeoutSeconds: native.maxTimeoutSeconds, extra: native.extra };
  }

  // Convert amount to atomic units.
  //
  // Scaling by the decimals only turns dollars into base units when one whole
  // unit IS one dollar. On a chain that settles in its own floating native
  // asset it silently prices the call in that asset instead: XRPL registers
  // native XRP under the `usdc` key, so `"10.00"` used to bill 10 XRP. Refusing
  // is the only honest answer -- the SDK has no rate and inventing one would
  // charge a number nobody agreed to. EURC is accepted only when explicitly
  // named via `tokenType: 'eurc'`, matching `generatePaymentOptions`.
  if (!isUsdPegged(token) && tokenType !== 'eurc') {
    throw new Error(usdConversionError(chain.name, token));
  }
  const atomicAmount = toAtomicUnits(amount, token.decimals).toString();

  // Use CAIP-2 for v2, chain name for v1
  const network = x402Version === 2 ? chainToCAIP2(chainName) : chainName;

  return {
    scheme: 'exact',
    network,
    maxAmountRequired: atomicAmount,
    resource,
    description,
    mimeType,
    payTo: recipient,
    maxTimeoutSeconds: timeoutSeconds,
    asset: token.address,
  };
}

/**
 * Build a verify request for the facilitator /verify endpoint
 *
 * @param paymentHeader - Parsed x402 payment header
 * @param requirements - Payment requirements
 * @returns VerifyRequest body ready for fetch/axios
 *
 * @example
 * ```ts
 * const payment = parsePaymentHeader(req.headers['x-payment']);
 * const verifyBody = buildVerifyRequest(payment, requirements);
 *
 * const response = await fetch('https://facilitator.uvd.xyz/verify', {
 *   method: 'POST',
 *   headers: { 'Content-Type': 'application/json' },
 *   body: JSON.stringify(verifyBody),
 * });
 * ```
 */
export function buildVerifyRequest(
  paymentHeader: X402Header,
  requirements: PaymentRequirements
): VerifyRequest {
  return {
    // The literal `1` names THIS ENVELOPE, not the payer's header. Echoing
    // `paymentHeader.x402Version` here -- what this did until 2026-09-04 --
    // let a buyer who declared `2` produce a body that says "2" while carrying
    // `paymentRequirements`, which is the v1 shape. The facilitator serves it
    // anyway because its envelope enum is untagged and matches on shape, so
    // nothing broke; but it ALREADY picks the hint in its 400 off this marker:
    //
    //   "This body declares `x402Version: 2`. x402 v2 is a JSON object with
    //    `paymentPayload`, `resource` and `accepted`..."
    //
    // So the day that body fails for any other reason, the diagnosis sends the
    // integrator to document the wrong shape. That inversion -- being told to
    // fix the fields when the wrapper is what is wrong -- is what cost two
    // teams a day. The payer's own marker survives untouched inside
    // `paymentPayload`, where it belongs: it describes the payment, not the
    // envelope carrying it.
    x402Version: 1,
    paymentPayload: paymentHeader,
    paymentRequirements: requirements,
  };
}

/**
 * Build a settle request for the facilitator /settle endpoint
 *
 * @param paymentHeader - Parsed x402 payment header
 * @param requirements - Payment requirements
 * @returns SettleRequest body ready for fetch/axios
 */
/**
 * Describes the protected resource, as x402 v2 expects it.
 *
 * Note this is an OBJECT in v2. Sending a bare URL string here is the single
 * most common v2 mistake and it fails as an unhelpful "no variant matched"
 * deserialization error at the facilitator, naming no field.
 */
export interface ResourceInfoV2 {
  url: string;
  description: string;
  mimeType: string;
}

/**
 * Payment requirements in x402 v2 form.
 *
 * Differences from v1 that actually bite:
 * - `network` is CAIP-2 (`eip155:8453`), NOT a plain name (`base`). Mixing a v1
 *   name into a v2 request fails deserialization, and vice versa.
 * - `maxAmountRequired` is renamed to `amount`.
 * - `resource` / `description` / `mimeType` moved out to {@link ResourceInfoV2}.
 */
export interface PaymentRequirementsV2 {
  scheme: string;
  /** CAIP-2 chain id, e.g. `eip155:8453`. */
  network: string;
  asset: string;
  amount: string;
  payTo: string;
  maxTimeoutSeconds: number;
  extra?: unknown;
}

/** The v2 payment payload — note it carries no top-level scheme/network. */
export interface PaymentPayloadV2 {
  x402Version: 2;
  resource: ResourceInfoV2;
  accepted: PaymentRequirementsV2;
  payload: X402PayloadData;
  extensions?: Record<string, unknown>;
}

/**
 * Verify request body in x402 v2 form.
 *
 * There is deliberately NO `paymentRequirements` key: that is the v1 envelope.
 * v2 carries `resource` and `accepted` at the top level instead.
 */
export interface VerifyRequestV2 {
  x402Version: 2;
  paymentPayload: PaymentPayloadV2;
  resource: ResourceInfoV2;
  accepted: PaymentRequirementsV2;
}

/** Settle request body in x402 v2 form. Same shape as {@link VerifyRequestV2}. */
export type SettleRequestV2 = VerifyRequestV2;

function buildV2Envelope(
  payload: X402PayloadData,
  resource: ResourceInfoV2,
  accepted: PaymentRequirementsV2
): VerifyRequestV2 {
  return {
    x402Version: 2,
    // The facilitator reads the payload from here; `resource` and `accepted` are
    // repeated at the top level because the v2 envelope declares both.
    paymentPayload: { x402Version: 2, resource, accepted, payload },
    resource,
    accepted,
  };
}

/**
 * Build a verify request for the facilitator `/verify` endpoint, in **v2** form.
 *
 * Use this whenever your 402 advertises CAIP-2 networks. {@link buildVerifyRequest}
 * emits the v1 envelope `{x402Version, paymentPayload, paymentRequirements}` and
 * cannot express v2 — putting a v2 payload inside it matches no variant at the
 * facilitator and fails with an error that names no field.
 *
 * @example
 * ```ts
 * const body = buildVerifyRequestV2(
 *   payment.payload,
 *   { url: 'https://api.example.com/thing', description: 'Thing', mimeType: 'application/json' },
 *   { scheme: 'exact', network: 'eip155:8453', asset: '0x8335...', amount: '100000',
 *     payTo: '0xabc...', maxTimeoutSeconds: 300 }
 * );
 * ```
 */
export function buildVerifyRequestV2(
  payload: X402PayloadData,
  resource: ResourceInfoV2,
  accepted: PaymentRequirementsV2
): VerifyRequestV2 {
  return buildV2Envelope(payload, resource, accepted);
}

/**
 * Build a settle request for the facilitator `/settle` endpoint, in **v2** form.
 *
 * See {@link buildVerifyRequestV2} — the envelope is identical.
 */
export function buildSettleRequestV2(
  payload: X402PayloadData,
  resource: ResourceInfoV2,
  accepted: PaymentRequirementsV2
): SettleRequestV2 {
  return buildV2Envelope(payload, resource, accepted);
}

export function buildSettleRequest(
  paymentHeader: X402Header,
  requirements: PaymentRequirements
): SettleRequest {
  return {
    // `1` for the same reason as {@link buildVerifyRequest}: it names the
    // envelope, and `/settle` takes the same body as `/verify`.
    x402Version: 1,
    paymentPayload: paymentHeader,
    paymentRequirements: requirements,
  };
}

// ----------------------------------------------------------------------------
// CHOOSING THE ENVELOPE
// ----------------------------------------------------------------------------
//
// Everything above emits ONE envelope and makes the caller pick. That is the
// whole defect: `FacilitatorClient` picked v1 unconditionally, so a seller whose
// 402 advertised v2 -- which `createHonoMiddleware` does on its own the moment
// the accepts carry CAIP-2 ids -- could not call the facilitator at all, and
// every consumer had to port the v2 body by hand. The functions below make the
// version a decision rather than a constant.

/**
 * Networks are CAIP-2 in v2 (`eip155:8453`) and plain names in v1 (`base`).
 *
 * The colon is the whole test, and it is the same one `create402Response` and
 * `normalizeRequirementForVersion` already use. Note the SDK's XRPL entries
 * carry no CAIP-2 id yet (the facilitator publishes `xrpl:0` / `xrpl:1`, the
 * registry does not), so XRPL stays on v1 here -- see the CHANGELOG for 2.85.0.
 */
function isCaip2Network(network: string | undefined): boolean {
  return typeof network === 'string' && network.includes(':');
}

/**
 * The network a payment payload is speaking, wherever that payload keeps it.
 *
 * A **v1** header carries `network` at the top level. A **v2** payload does not
 * carry one AT ALL -- look at {@link PaymentPayloadV2}: there is no top-level
 * `network`, because v2 moved the chain id into `accepted`. So reading only
 * `payload.network` threw
 *
 *     TypeError: Cannot read properties of undefined (reading 'includes')
 *
 * on exactly the shape {@link resolveEnvelopeVersion} exists to route -- the
 * default `'auto'` was unusable for any caller holding a real v2 payload.
 * Measured in runtime against 2.78.0, and it is why MeshRelay's turnstile and
 * multibrain pin `x402Version` to 1 or 2 rather than use our default.
 *
 * Undefined is a legitimate answer (a JS caller can hand over anything), and it
 * simply means "this payload contributes no CAIP-2 evidence".
 */
function networkOfPayload(payload: X402Header | PaymentPayloadV2): string | undefined {
  const top = (payload as { network?: unknown }).network;
  if (typeof top === 'string') return top;
  const accepted = (payload as { accepted?: { network?: unknown } }).accepted;
  return typeof accepted?.network === 'string' ? accepted.network : undefined;
}

/**
 * Derive the v2 `resource` object from v1-shaped requirements.
 *
 * v2 moved `resource` / `description` / `mimeType` out of the requirements and
 * into an object of their own, and the facilitator requires ALL THREE keys:
 * measured 2026-09-03, a `resource` carrying only `url` is a 400.
 *
 * The `??` defaults are not decoration. `PaymentRequirements` types these as
 * required, but a JavaScript caller can still hand over an object without them,
 * and a missing key does not fail with "description is missing" -- it fails with
 * `data did not match any variant of untagged enum VerifyRequestEnvelope`, which
 * names no field. That error is what cost two teams a day.
 */
export function toResourceInfoV2(requirements: PaymentRequirements): ResourceInfoV2 {
  return {
    url: requirements.resource,
    description: requirements.description ?? DEFAULT_PAYMENT_DESCRIPTION,
    mimeType: requirements.mimeType ?? DEFAULT_PAYMENT_MIME_TYPE,
  };
}

/**
 * Derive v2 `accepted` requirements from v1-shaped requirements.
 *
 * Two renames do the damage, and neither is reported by name when it is wrong:
 * - `maxAmountRequired` is spelled `amount` in v2.
 * - `network` must be CAIP-2; a plain name inside a v2 body is a 400.
 *
 * `extra` is carried through when present -- it is where the EIP-712 domain
 * `name`/`version` live for tokens the facilitator does not know by address, so
 * dropping it breaks EURC and the bridged USDCs.
 *
 * @throws If `requirements.network` has NO CAIP-2 form. `chainToCAIP2` answers
 * with the name unchanged when it does not know a chain, and XRPL maps to
 * itself on purpose -- its v1 string IS its network id. Passing that through
 * would put a plain name inside a v2 body, which is a measured 400 (the same
 * `no variant matched` that names no field). Only reachable by PINNING version
 * 2 on such a network; `auto` leaves them on v1, where they work. Failing here
 * names the network and the fix, which a 400 from the facilitator does not.
 */
export function toPaymentRequirementsV2(
  requirements: PaymentRequirements
): PaymentRequirementsV2 {
  const network = isCaip2Network(requirements.network)
    ? requirements.network
    : chainToCAIP2(requirements.network);
  if (!isCaip2Network(network)) {
    throw new Error(
      `Network '${requirements.network}' has no CAIP-2 form, so it cannot travel in ` +
        'the x402 v2 envelope. Use x402Version: 1 for this network.'
    );
  }

  return {
    scheme: requirements.scheme,
    network,
    asset: requirements.asset,
    amount: requirements.maxAmountRequired,
    payTo: requirements.payTo,
    // Required by the facilitator: omitting it is a 400, measured the same day.
    maxTimeoutSeconds: requirements.maxTimeoutSeconds ?? DEFAULT_PAYMENT_TIMEOUT_SECONDS,
    ...(requirements.extra !== undefined ? { extra: requirements.extra } : {}),
  };
}

/**
 * Decide which envelope this (payment, requirements) pair has to travel in.
 *
 * `requested` wins when it names a version; `'auto'` (the default) reads the
 * wire.
 *
 * **Auto keys off CAIP-2, NOT off `paymentHeader.x402Version`,** and that is a
 * measured decision rather than a stylistic one. The facilitator's envelope enum
 * is untagged: it matches on SHAPE and ignores the version marker.
 *
 * Re-measured against `https://facilitator.ultravioletadao.xyz/verify` on
 * **2026-09-04** with a fabricated signature. The signature never verifies, so
 * every row is an HTTP 400 and the STATUS discriminates nothing -- what does is
 * the error code. `invalid_request_body` means the facilitator could not
 * deserialize the body; `contract_call_failed` means it read the body, resolved
 * the chain and got as far as the on-chain call, i.e. the envelope was fine.
 *
 * | payload network | requirements network | v1 envelope today |
 * |-----------------|----------------------|-------------------|
 * | `base`          | `base`               | understood        |
 * | `base` (header says `x402Version: 2`) | `base` | understood |
 * | `eip155:8453`   | `base`               | understood        |
 * | `base`          | `eip155:8453`        | understood        |
 * | `eip155:8453`   | `eip155:8453`        | understood        |
 *
 * **The last three rows used to be a hard 400** (`unknown variant
 * \`eip155:8453\``) when this function was written on 2026-09-03. The
 * facilitator has since taught the v1 envelope to read CAIP-2, so the original
 * argument for this rule -- "every CAIP-2 combination is already a 400, so
 * upgrading them cannot regress anyone" -- **is no longer true**. The rule is
 * unchanged; three other reasons hold it up:
 *
 * 1. A CAIP-2 network on the wire means the 402 that produced it advertised v2.
 *    Answering in v2 is speaking the protocol the seller announced.
 * 2. v2-with-CAIP-2 is the only shape BOTH generations of the facilitator
 *    accept. v1-with-CAIP-2 is a hard 400 on any build older than 2026-09-04,
 *    so choosing v1 there is what breaks against a self-hosted or pinned one.
 * 3. The Python SDK resolves the identical rule, so the same wire produces the
 *    same body in both SDKs -- pinned by phase 6 of `npm run test:xlang`.
 *
 * And the marker still decides nothing: row 2 above is served correctly today,
 * so upgrading on the strength of it would change a call that works.
 *
 * The negative half of that measurement, without which "understood" proves
 * nothing -- the same run, bodies broken on purpose, all three
 * `invalid_request_body`: a v2 body carrying a plain network name, one with
 * `resource` as a bare string, and one with `accepted` removed. A well-formed
 * v2 body with CAIP-2 reached `contract_call_failed` like the rows above.
 */
export function resolveEnvelopeVersion(
  paymentHeader: X402Header | PaymentPayloadV2,
  requirements: PaymentRequirements,
  requested: X402Version | 'auto' = 'auto'
): X402Version {
  if (requirements.network?.startsWith('hedera:') && requested === 1) {
    throw new Error('Native Hedera supports only x402 v2');
  }
  if (requested !== 'auto') {
    return requested;
  }

  return isCaip2Network(networkOfPayload(paymentHeader)) ||
    isCaip2Network(requirements.network)
    ? 2
    : 1;
}

/**
 * Build a `/verify` body in whichever envelope `version` names.
 *
 * The v1 return is byte-for-byte what {@link buildVerifyRequest} produces, so
 * pinning `1` is exactly today's behaviour.
 *
 * @example
 * ```ts
 * const version = resolveEnvelopeVersion(payment, requirements);
 * const body = buildVerifyRequestForVersion(payment, requirements, version);
 * ```
 */
export function buildVerifyRequestForVersion(
  paymentHeader: X402Header,
  requirements: PaymentRequirements,
  version: X402Version
): VerifyRequest | VerifyRequestV2 {
  if (version === 2) {
    return buildVerifyRequestV2(
      paymentHeader.payload,
      toResourceInfoV2(requirements),
      toPaymentRequirementsV2(requirements)
    );
  }

  return buildVerifyRequest(paymentHeader, requirements);
}

/**
 * Build a `/settle` body in whichever envelope `version` names.
 *
 * See {@link buildVerifyRequestForVersion} -- `/settle` takes the same body as
 * `/verify` in both versions.
 */
export function buildSettleRequestForVersion(
  paymentHeader: X402Header,
  requirements: PaymentRequirements,
  version: X402Version
): SettleRequest | SettleRequestV2 {
  if (version === 2) {
    return buildSettleRequestV2(
      paymentHeader.payload,
      toResourceInfoV2(requirements),
      toPaymentRequirementsV2(requirements)
    );
  }

  return buildSettleRequest(paymentHeader, requirements);
}

// ============================================================================
// CORS CONFIGURATION
// ============================================================================

/**
 * Recommended CORS headers for x402 payment APIs
 *
 * These headers allow browsers to send payment headers in cross-origin requests.
 */
export const X402_CORS_HEADERS = {
  'Access-Control-Allow-Headers':
    'Content-Type, X-PAYMENT, PAYMENT-SIGNATURE, X-UVD-Purchase, Authorization',
  'Access-Control-Expose-Headers':
    'X-PAYMENT-RESPONSE, PAYMENT-RESPONSE, PAYMENT-REQUIRED',
  'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
} as const;

/**
 * All x402 custom header names that should be allowed in CORS
 */
export const X402_HEADER_NAMES = [
  'X-PAYMENT',
  'PAYMENT-SIGNATURE',
  'X-PAYMENT-RESPONSE',
  'PAYMENT-RESPONSE',
  'PAYMENT-REQUIRED',
  'X-UVD-Purchase',
] as const;

/**
 * Get CORS headers with custom origin
 *
 * @param origin - Allowed origin (use '*' for any, or specific domain)
 * @returns Complete CORS headers object
 *
 * @example
 * ```ts
 * // Express.js middleware
 * app.use((req, res, next) => {
 *   const corsHeaders = getCorsHeaders('https://myapp.com');
 *   Object.entries(corsHeaders).forEach(([key, value]) => {
 *     res.setHeader(key, value);
 *   });
 *   if (req.method === 'OPTIONS') {
 *     return res.status(204).end();
 *   }
 *   next();
 * });
 * ```
 */
export function getCorsHeaders(origin: string = '*'): Record<string, string> {
  return {
    'Access-Control-Allow-Origin': origin,
    ...X402_CORS_HEADERS,
  };
}

// ============================================================================
// FACILITATOR CLIENT
// ============================================================================

/** The header that binds `/verify` and `/settle` of one payment to one purchase. */
export const IDEMPOTENCY_KEY_HEADER = 'Idempotency-Key';

/** The header with which the facilitator marks a stored answer, not a new settle. */
export const IDEMPOTENT_REPLAYED_HEADER = 'Idempotent-Replayed';

/**
 * A new, unguessable `Idempotency-Key` for ONE payment.
 *
 * Send the same key on that payment's `/verify` and `/settle` and on every
 * retry of either; after a lost response, the key is what earns the
 * facilitator's original answer back. It is random on purpose: a key derived
 * from the X-PAYMENT would be known to anyone holding the payment, and holding
 * the payment is exactly what the facilitator refuses to accept as a binding.
 * Persist it with your order if you need to resume after a restart.
 */
export function createIdempotencyKey(): string {
  return `x402-${bytesToHex(randomBytes(32))}`;
}

/** Throws on a key the facilitator or a header cannot carry. */
function checkIdempotencyKey(key: string): string {
  // `receipt:` is reserved by the facilitator (400 reserved_idempotency_key),
  // and the legacy store uses the key as a table key: keep it short and plain.
  if (typeof key !== 'string' || !/^[\x21-\x7e]{1,255}$/.test(key) || key.startsWith('receipt:')) {
    throw new Error('idempotencyKey must be 1-255 visible ASCII characters and must not start with "receipt:"');
  }
  return key;
}

/** Whether the facilitator marked this answer `Idempotent-Replayed: true`. */
function isReplayed(response: { headers?: { get?: (name: string) => string | null } }): boolean {
  try {
    return response?.headers?.get?.(IDEMPOTENT_REPLAYED_HEADER)?.trim().toLowerCase() === 'true';
  } catch {
    return false;
  }
}

// Keep the original response available for unbound replays without publishing
// the additional diagnostic in the response shape.
const replayWithoutDiagnostic = new WeakMap<SettleResponse, SettleResponse>();

function withSettlementDiagnostic(result: SettleResponse, errorReason: string | undefined, replayed: boolean): SettleResponse {
  if (errorReason === undefined) return result;
  const detailed = { ...result, errorReason };
  if (replayed) replayWithoutDiagnostic.set(detailed, result);
  return detailed;
}

/**
 * A replay that the request did not bind is somebody else's purchase.
 *
 * Only for a settle whose key is fresh and which carried no purchase context:
 * such a call cannot have admitted the authorization, so a replay reached it
 * through possession of the payment alone. Answered the way facilitator 2.39.0
 * answers it -- `authorization_already_settled` / `authorization_in_flight` --
 * without the success artefacts a caller could deliver on. Replayed failures
 * retain their verdict, with transaction details kept behind the binding.
 */
function refuseUnboundReplay(result: SettleResponse): SettleResponse {
  result = replayWithoutDiagnostic.get(result) ?? result;
  if (!result.replayed) return result;
  if (typeof result.errorReason === 'string') {
    result = { ...result, errorReason: stripSettlementReference(result.errorReason) };
  }
  const reconcile = requiresPaymentReconciliation(result, result.transactionHash);
  const pending = result.receipt?.status === 'pending' || result.receipt?.status === 'unknown'
    || result.errorCode === 'settlement_in_progress' || reconcile;
  const receipt = result.receipt;
  if ([receipt?.diagnosticCode, receipt?.refusalReason].some(code =>
    typeof code === 'string' && stripSettlementReference(code) !== code
  )) {
    // Preserve the signed receipt intact for its original purchase.
    result = { ...result, receipt: null };
  }
  if (!result.success && !pending && result.status === undefined) {
    const { errorCode, ...failure } = result;
    // Removing a reference must not turn an opaque diagnostic into a policy code.
    return errorCode !== undefined && errorCode !== stripSettlementReference(errorCode) ? failure : result;
  }
  const {
    transactionHash: _tx, proofOfPayment: _proof, paymentId: _id, transaction: _t,
    reason: _reason, retryAfterSeconds, ...rest
  } = result;
  if (result.success) {
    return { ...rest, success: false, error: AUTHORIZATION_ALREADY_SETTLED,
      errorCode: AUTHORIZATION_ALREADY_SETTLED, retryable: false, safeToReplay: false };
  }
  if (reconcile) {
    const errorCode = isPaymentReconciliationCode(result.errorCode)
      ? stripSettlementReference(result.errorCode)
      : SETTLEMENT_UNCONFIRMED;
    return { ...rest, receipt: null, error: 'Payment status is unconfirmed', errorCode, retryable: false, safeToReplay: false };
  }
  if (result.status !== undefined) {
    const { errorCode, ...failure } = rest;
    return {
      ...failure, receipt: null, error: 'Payment settlement failed', retryAfterSeconds,
      ...(errorCode === AUTHORIZATION_IN_FLIGHT || errorCode === 'idempotency_key_conflict' ? { errorCode } : {}),
    };
  }
  return { ...rest, success: false, error: AUTHORIZATION_IN_FLIGHT, errorCode: AUTHORIZATION_IN_FLIGHT,
    retryable: true, safeToReplay: false, retryAfterSeconds: retryAfterSeconds ?? DEFAULT_RETRY_AFTER_SECONDS };
}

function reconcileSettleResult(result: SettleResponse, body: unknown, replayed: boolean): SettleResponse {
  if (result.success) return result;
  const evidence = paymentReconciliationFields(body, 'settle');
  if (!evidence) return result;
  const { transaction, ...fields } = evidence;
  return {
    ...result,
    ...fields,
    ...(transaction === undefined ? {} : { transactionHash: transaction }),
    ...(replayed ? { replayed: true } : {}),
  };
}

/** Per-call options of {@link FacilitatorClient.verify} and {@link FacilitatorClient.settle}. */
export interface FacilitatorCallOptions {
  /** A validated `X-UVD-Purchase` value, forwarded unchanged (see `validatePurchaseContext`). */
  receiptContext?: string;
  /**
   * The payment's `Idempotency-Key` (see {@link createIdempotencyKey}). Pass the
   * SAME key to `verify` and `settle` of one payment and to their retries.
   * Omitted, the call sends a fresh key and reports it back as
   * `result.idempotencyKey`.
   */
  idempotencyKey?: string;
}

// A key generated for both steps of this call cannot bind an earlier purchase.
const FRESH_VERIFICATION_KEY = Symbol('fresh verification key');

/** Whether this call generates its own key: JavaScript callers may pass null as well as omit it. */
function generatesIdempotencyKey(options: FacilitatorCallOptions): boolean {
  return options.idempotencyKey == null;
}

function createFacilitatorBinding(options: FacilitatorCallOptions) {
  return {
    ...options,
    idempotencyKey: checkIdempotencyKey(options.idempotencyKey ?? createIdempotencyKey()),
    ...(generatesIdempotencyKey(options) ? { [FRESH_VERIFICATION_KEY]: true } : {}),
  };
}

function projectUnboundVerificationReplay(result: VerifyResponse): VerifyResponse {
  const { isValid, invalidReason, reason, errorCode, payer, network, receipt, idempotencyKey } = result;
  const projectedCode = typeof errorCode === 'string' ? stripSettlementReference(errorCode) : undefined;
  const privateReceipt = [receipt?.diagnosticCode, receipt?.refusalReason].some(code =>
    typeof code === 'string' && stripSettlementReference(code) !== code,
  );
  // Use the typed response fields so wire aliases cannot reintroduce the reference in PAYMENT-RESPONSE.
  return {
    isValid, payer, network, idempotencyKey,
    ...carryFailureFields(result),
    invalidReason: typeof invalidReason === 'string' ? stripSettlementReference(invalidReason) : undefined,
    reason: typeof reason === 'string' ? stripSettlementReference(reason) : undefined,
    // Keep reconciliation codes recognizable without promoting an opaque diagnostic to a policy code.
    errorCode: projectedCode === errorCode || isPaymentReconciliationCode(errorCode) ? projectedCode : undefined,
    receipt: privateReceipt ? null : receipt,
  };
}

/** Headers of a `/verify` or `/settle` call: the payment's binding travels on both. */
function facilitatorHeaders(idempotencyKey: string, receiptContext?: string): Record<string, string> {
  return {
    'Content-Type': 'application/json',
    [IDEMPOTENCY_KEY_HEADER]: idempotencyKey,
    ...(receiptContext ? { 'X-UVD-Purchase': receiptContext } : {}),
  };
}

/**
 * The failure fields of a `/verify` that names an admitted authorization.
 *
 * `/verify` answers these with HTTP 200 and `isValid: false`, so without this
 * they look like a refused signature -- and a 402 asks the buyer to sign again
 * for a purchase that is already paid or being paid.
 */
function admittedVerdict(result: { isValid?: unknown; invalidReason?: unknown }): FacilitatorFailureFields {
  if (result.isValid !== false) return {};
  if (result.invalidReason === AUTHORIZATION_IN_FLIGHT) {
    return { errorCode: AUTHORIZATION_IN_FLIGHT, retryable: true, safeToReplay: false,
      retryAfterSeconds: DEFAULT_RETRY_AFTER_SECONDS };
  }
  if (result.invalidReason === AUTHORIZATION_ALREADY_SETTLED) {
    return { errorCode: AUTHORIZATION_ALREADY_SETTLED, retryable: false, safeToReplay: false };
  }
  return {};
}

/**
 * Options for the FacilitatorClient. `stackKey` / `stackKeyHosts`: see
 * {@link StackKeyOptions}; the key goes on every call to the facilitator.
 */
export interface FacilitatorClientOptions extends StackKeyOptions {
  /** Base URL of the facilitator (default: https://facilitator.ultravioletadao.xyz) */
  baseUrl?: string;
  /**
   * Request timeout in milliseconds (default: auto per network).
   * When not set, the client uses per-network defaults from ESCROW_TIMEOUT_MS
   * (960s for Ethereum L1, 90s for L2s, 30s for others).
   * Set explicitly to override per-network auto-detection.
   */
  timeout?: number;
  /**
   * Extra attempts after the first when the facilitator answers a refusal it
   * proved it did not execute (`safeToReplay`). Default 2; `0` disables.
   *
   * Only ever spent on `429` and on a `503` naming a pre-execution writer-lease
   * reason. An ambiguous `forward_failed` -- whose write may already have landed
   * -- is never replayed here, at any setting.
   */
  retries?: number;
  /**
   * Which envelope to send to `/verify` and `/settle`. Default `'auto'`.
   *
   * `'auto'` reads the wire: CAIP-2 networks get the v2 envelope, plain names
   * get v1. See {@link resolveEnvelopeVersion} for the measurements behind that
   * rule. Pin `1` or `2` to take the decision yourself -- a pin is honoured
   * even when it contradicts the wire, because choosing the version is the
   * point of the option.
   */
  x402Version?: X402Version | 'auto';
}

/**
 * Client for interacting with the x402 facilitator API
 *
 * @example
 * ```ts
 * const client = new FacilitatorClient();
 *
 * // Verify a payment
 * const verifyResult = await client.verify(paymentHeader, requirements);
 * if (!verifyResult.isValid) {
 *   return res.status(402).json({ error: verifyResult.invalidReason });
 * }
 *
 * // Provide the service, then settle
 * const settleResult = await client.settle(paymentHeader, requirements);
 * if (!settleResult.success) {
 *   // Handle settlement failure (maybe refund or retry)
 * }
 * ```
 */
export class FacilitatorClient {
  private readonly baseUrl: string;
  private readonly timeout: number;
  private readonly explicitTimeout: boolean;
  private readonly retries: number | undefined;
  private readonly x402Version: X402Version | 'auto';

  constructor(options: FacilitatorClientOptions = {}) {
    this.baseUrl = options.baseUrl || 'https://facilitator.ultravioletadao.xyz';
    this.explicitTimeout = options.timeout !== undefined;
    this.timeout = options.timeout || 30000;
    this.retries = options.retries;
    this.x402Version = options.x402Version ?? 'auto';
    bindStackKey(this, options);
  }

  /**
   * Get timeout for a specific network, using per-chain defaults when no explicit timeout was set.
   */
  private getTimeout(network?: string): number {
    if (this.explicitTimeout) return this.timeout;
    if (!network) return this.timeout;
    // Extract chainId from CAIP-2 format (eip155:1) or legacy names
    const match = network.match(/^eip155:(\d+)$/);
    if (match) {
      const chainId = parseInt(match[1], 10);
      return ESCROW_TIMEOUT_MS[chainId] || this.timeout;
    }
    // Legacy network name mapping for Ethereum
    if (network === 'ethereum' || network === 'ethereum-mainnet') return ESCROW_TIMEOUT_MS[1];
    return this.timeout;
  }

  /**
   * Verify a payment with the facilitator
   *
   * Call this before providing the paid resource to validate the payment.
   *
   * An authorization the facilitator already admitted for another request
   * comes back invalid with `errorCode` {@link AUTHORIZATION_ALREADY_SETTLED}
   * (do not serve, do not ask for a new signature) or
   * {@link AUTHORIZATION_IN_FLIGHT} (`retryable`: the same request learns the
   * verdict later). Neither is a rejected payment: never answer them with 402.
   *
   * @param paymentHeader - Parsed x402 payment header
   * @param requirements - Payment requirements
   * @param options - Purchase context and the payment's `idempotencyKey`
   * @returns Verification result
   */
  async verify(
    paymentHeader: X402Header,
    requirements: PaymentRequirements,
    options: FacilitatorCallOptions = {},
  ): Promise<VerifyResponse> {
    const idempotencyKey = checkIdempotencyKey(options.idempotencyKey ?? createIdempotencyKey());
    const unbound = !options.receiptContext &&
      (generatesIdempotencyKey(options) || FRESH_VERIFICATION_KEY in options);
    // Not `buildVerifyRequest` any more. That one only speaks v1, so a seller
    // advertising CAIP-2 -- which this SDK's own Hono middleware does by itself
    // -- could not reach the facilitator at all: the body came back 400 with
    // `unknown variant \`eip155:8453\``, and the buyer saw a broken checkout.
    const body = buildVerifyRequestForVersion(
      paymentHeader,
      requirements,
      resolveEnvelopeVersion(paymentHeader, requirements, this.x402Version)
    );

    let decoded: unknown;
    let replayed = false;
    const forBinding = (result: VerifyResponse) => unbound && replayed ? projectUnboundVerificationReplay(result) : result;
    try {
      const { response, error } = await facilitatorFetch(
        `${this.baseUrl}/verify`,
        {
          method: 'POST',
          headers: facilitatorHeaders(idempotencyKey, options.receiptContext),
          body: JSON.stringify(body),
        },
        { timeoutMs: this.timeout, retries: this.retries, fetchImpl: stackKeyFetcher(this) },
      );

      replayed = isReplayed(response);
      if (error) {
        // `isValid: false` is unavoidable -- nothing was validated -- but it is
        // no longer the whole story. A caller that answers 402 on this without
        // reading `retryable` tells the buyer their payment was REFUSED and
        // asks them to sign another one, for a payment the facilitator never
        // looked at. That is the double-charge this field exists to prevent.
        return forBinding({
          isValid: false,
          // The legacy HTTP message embeds the raw body, including diagnostics in wire aliases.
          invalidReason: unbound && replayed ? 'Payment verification failed' : error.error,
          ...failureFields(error),
          receipt: receiptFromErrorBody(error.body),
          idempotencyKey,
        });
      }

      const result = await response.json();
      decoded = result;
      const verified = { ...result, ...admittedVerdict(result), receipt: parseFacilitatorReceipt(result.receipt), idempotencyKey };
      return forBinding(result.isValid === false ? { ...verified, ...paymentReconciliationFields(result) } : verified);
    } catch (error) {
      // A thrown error is a transport failure (timeout, DNS, connection reset).
      // No verdict was reached either, so it is retryable for exactly the same
      // reason a 503 is -- and it used to be reported as an invalid payment.
      return forBinding({
        isValid: false,
        invalidReason: error instanceof Error ? error.message : 'Unknown error',
        retryable: true,
        safeToReplay: false,
        retryAfterSeconds: DEFAULT_RETRY_AFTER_SECONDS,
        idempotencyKey,
        ...paymentReconciliationFields(decoded),
      });
    }
  }

  /**
   * Settle a payment with the facilitator
   *
   * Call this after providing the paid resource to execute the on-chain transfer.
   *
   * Send the `idempotencyKey` the payment was verified with, and the same one
   * on any retry: it is the binding that earns the original answer back after
   * a lost response (`replayed: true`). Without it, or with another one, an
   * authorization already admitted comes back `409`
   * {@link AUTHORIZATION_ALREADY_SETTLED}, {@link AUTHORIZATION_IN_FLIGHT} or
   * {@link RECEIPT_REQUEST_CONFLICT} -- the X-PAYMENT was used; do not serve it
   * again. With no key and no context the call uses a fresh key, so a replay
   * it receives is refused the same way.
   *
   * @param paymentHeader - Parsed x402 payment header
   * @param requirements - Payment requirements
   * @param options - Purchase context and the payment's `idempotencyKey`
   * @returns Settlement result with transaction hash
   */
  async settle(
    paymentHeader: X402Header,
    requirements: PaymentRequirements,
    options: FacilitatorCallOptions = {},
  ): Promise<SettleResponse> {
    // A fresh key with no purchase context binds nothing an earlier settle
    // could have admitted, so any replay this call receives is unbound.
    const unbound = generatesIdempotencyKey(options) && !options.receiptContext;
    const idempotencyKey = checkIdempotencyKey(options.idempotencyKey ?? createIdempotencyKey());
    const body = buildSettleRequestForVersion(
      paymentHeader,
      requirements,
      resolveEnvelopeVersion(paymentHeader, requirements, this.x402Version)
    );
    const settleTimeout = this.getTimeout(requirements.network);

    let decoded: unknown;
    let replayed = false;
    let diagnostic: string | undefined;
    try {
      // A `/settle` refusal that the facilitator proved it did not execute is
      // replayed here with the SAME authorization. That is safe twice over: the
      // facilitator refused in its router before signing anything, and the
      // authorization carries a single-use nonce the chain rejects on a real
      // duplicate. What is NOT replayed is `forward_failed` -- the hop to the
      // lease holder died after handing the write over, so the transfer may
      // already be mining.
      const { response, error } = await facilitatorFetch(
        `${this.baseUrl}/settle`,
        {
          method: 'POST',
          // The same init, key included, goes out on every automatic retry.
          headers: facilitatorHeaders(idempotencyKey, options.receiptContext),
          body: JSON.stringify(body),
        },
        { timeoutMs: settleTimeout, retries: this.retries, fetchImpl: stackKeyFetcher(this) },
      );

      replayed = isReplayed(response);
      if (error) {
        const failed = withSettlementDiagnostic({
          success: false,
          error: error.error,
          ...failureFields(error),
          receipt: receiptFromErrorBody(error.body),
          ...(replayed ? { replayed: true } : {}),
          idempotencyKey,
        }, readSettlementErrorReason(error.body), replayed);
        return unbound ? refuseUnboundReplay(failed) : failed;
      }

      const result = await response.json();
      decoded = result;
      if (result.success !== true) diagnostic = settlementErrorReason(result);
      // Read all three spellings. The facilitator's canonical name for this
      // field is `transaction`, and this client used to read only the two
      // camel/snake variants — so it silently returned `undefined` for the
      // most important field a settle produces. A consumer failed closed on
      // that and revoked access to a payment that had already settled
      // on-chain: the money moved, the receipt was unreadable.
      //
      // The server now emits all three, but this fallback stays: it makes the
      // client work against facilitators that have not deployed that yet, and
      // against any that only ever emitted the canonical name.
      const transactionHash =
        result.transaction ?? result.transactionHash ?? result.transaction_hash;
      if (result.success && !transactionHash) {
        // Never let a missing hash pass as a normal success. A caller that
        // gates access on the receipt needs to know the receipt is absent,
        // not infer it from an undefined field.
        console.warn(
          '[x402] settle reported success but carried no transaction hash under ' +
            'transaction/transactionHash/transaction_hash — treat delivery as unconfirmed'
        );
      }
      const settled: SettleResponse = {
        // Read the facilitator's verdict instead of asserting one.
        //
        // This was the literal `true`, so a settle was reported successful
        // whenever the HTTP call was — and "the request arrived" is not "the
        // money moved". A payment that MINES AND THEN REVERTS is answered with
        // 200 and `success: false` (x402-rs src/chain/evm.rs:1343, serialised
        // through StatusCode::OK), which is precisely the case a caller most
        // needs to hear about. Every consumer doing `result.success === true`
        // was reading a constant, so a reverted payment was booked as settled
        // and no reconciliation path could ever fire.
        //
        // Absent `success` is treated as NOT successful: a facilitator that
        // does not say it worked has not said it worked.
        success: result.success === true,
        transactionHash,
        network: result.network,
        // Why it failed, when it did. Without this the caller gets `success:
        // false` and no way to tell a reverted transfer from a rejected
        // authorization except by parsing prose.
        errorReason: result.errorReason ?? result.error_reason,
        // The settlement proof, when the facilitator attached one (it does for
        // the ERC-8004 extension). Dropping it here made `verified: true`
        // unreachable for DX402 anchoring through this client: `anchorEvidence`
        // documents proofOfPayment as the only thing that gets there, the
        // facilitator returns it, and this method threw it away — so a seller
        // using the SDK end to end could only ever produce provisional anchors.
        proofOfPayment: result.proofOfPayment ?? result.proof_of_payment,
        payer: result.payer,
        receipt: parseFacilitatorReceipt(result.receipt),
        paymentId: result.paymentId,
        ...(result.receipt?.status === "unknown" || result.receipt?.status === "pending" ? { retryable: true, safeToReplay: false } : {}),
        // `202 settlement_in_progress` and friends: a 2xx that names its state.
        ...(!result.success && typeof result.error === 'string' && result.error ? { errorCode: result.error } : {}),
        ...(replayed ? { replayed: true } : {}),
        idempotencyKey,
      };
      const reconciled = withSettlementDiagnostic(reconcileSettleResult(settled, decoded, replayed), diagnostic, replayed);
      return unbound ? refuseUnboundReplay(reconciled) : reconciled;
    } catch (error) {
      // Timeout or connection failure. The write may have landed -- this is the
      // same ambiguity as `forward_failed`, so it is retryable but never
      // replayed automatically. Reconcile on-chain, or by transaction hash,
      // before sending anything again -- with `idempotencyKey`, which is what
      // gets the original answer back.
      const reconciled = reconcileSettleResult({
        success: false,
        error: error instanceof Error ? error.message : 'Unknown error',
        retryable: true,
        safeToReplay: false,
        retryAfterSeconds: DEFAULT_RETRY_AFTER_SECONDS,
        idempotencyKey,
      }, decoded, replayed);
      const result = withSettlementDiagnostic(reconciled, diagnostic, replayed);
      return unbound ? refuseUnboundReplay(result) : result;
    }
  }

  /**
   * Verify and settle atomically
   *
   * Convenience method that verifies first, then settles if valid.
   * Use this for simple payment flows where you don't need custom logic between verify and settle.
   *
   * Both steps carry ONE `Idempotency-Key` (`options.idempotencyKey`, or a
   * fresh one reported back as `idempotencyKey`). With a fresh key and no
   * purchase context, a replay of an earlier settle is not this purchase and
   * comes back `settled: false` with `errorCode`
   * {@link AUTHORIZATION_ALREADY_SETTLED}.
   *
   * @param paymentHeader - Parsed x402 payment header
   * @param requirements - Payment requirements
   * @param options - Purchase context and the payment's `idempotencyKey`
   * @returns Combined result with verify and settle status
   */
  async verifyAndSettle(
    paymentHeader: X402Header,
    requirements: PaymentRequirements,
    options: FacilitatorCallOptions = {},
  ): Promise<
    {
      verified: boolean;
      settled: boolean;
      transactionHash?: string;
      error?: string;
      /** The facilitator answered from its record of an earlier settle. */
      replayed?: boolean;
      /** The key both steps carried. Merchant-private. */
      idempotencyKey: string;
    } & FacilitatorFailureFields
  > {
    const binding = createFacilitatorBinding(options);
    const unbound = FRESH_VERIFICATION_KEY in binding && !binding.receiptContext;
    const { idempotencyKey } = binding;
    // Verify first
    const verifyResult = await this.verify(paymentHeader, requirements, binding);
    if (!verifyResult.isValid) {
      // Carry the refusal's shape up. Flattening it to `verified: false` here
      // would undo the whole point one level below: the caller could not tell a
      // rejected authorization from a facilitator that never answered.
      return {
        verified: false,
        settled: false,
        error: verifyResult.invalidReason,
        ...carryFailureFields(verifyResult),
        idempotencyKey,
      };
    }

    // Settle, under the key the verification carried.
    const answered = await this.settle(paymentHeader, requirements, binding);
    const settleResult = unbound ? refuseUnboundReplay(answered) : answered;
    return {
      verified: true,
      settled: settleResult.success,
      transactionHash: settleResult.transactionHash,
      error: settleResult.error,
      ...carryFailureFields(settleResult),
      ...(settleResult.replayed ? { replayed: true } : {}),
      idempotencyKey,
    };
  }

  /**
   * Check if the facilitator is healthy
   *
   * @returns True if the facilitator is responding
   */
  async healthCheck(): Promise<boolean> {
    try {
      const response = await stackKeyFetch(this, `${this.baseUrl}/health`, {
        method: 'GET',
      });
      return response.ok;
    } catch {
      return false;
    }
  }

  /**
   * Get the facilitator version info
   *
   * @returns Version info (e.g., { version: "1.37.0" })
   */
  async getVersion(): Promise<{ version: string; [key: string]: unknown }> {
    const response = await stackKeyFetch(this, `${this.baseUrl}/version`, {
      method: 'GET',
    });
    if (!response.ok) {
      const errorText = await response.text();
      throw new Error(`GET /version failed: ${response.status} - ${errorText}`);
    }
    return await response.json();
  }

  /**
   * Get the facilitator's supported networks and payment schemes
   *
   * @returns Supported networks/schemes with 'kinds' array
   *
   * @example
   * ```ts
   * const supported = await client.getSupported();
   * for (const kind of supported.kinds) {
   *   console.log(`${kind.network} - ${kind.scheme}`);
   * }
   * ```
   */
  async getSupported(): Promise<{
    kinds: Array<{ network: string; scheme: string; [key: string]: unknown }>;
    [key: string]: unknown;
  }> {
    const response = await stackKeyFetch(this, `${this.baseUrl}/supported`, {
      method: 'GET',
    });
    if (!response.ok) {
      const errorText = await response.text();
      throw new Error(`GET /supported failed: ${response.status} - ${errorText}`);
    }
    return await response.json();
  }

  /**
   * Aggregated totals per network and asset (`GET /api/stats`).
   *
   * **An index, not a ledger.** Records are written best-effort AFTER
   * settlement, so an outage loses rows while payments proceed — verify
   * anything that matters against the transaction hash. Counting starts when
   * the operator enabled the store, so earlier operations are UNKNOWN, not
   * zero. And unless `X402_EVENTS_PUBLISH_FAILURES=true`, operations that ERROR
   * are not recorded at all: a 100% success rate means "no failures were
   * recorded".
   *
   * `volumeAtomic` is a STRING (u256-shaped; a JS number loses precision above
   * 2^53) and each row carries its own `decimals`. **Use that, never a
   * constant** — USDC is 6 decimals nearly everywhere and 18 on BSC, so scaling
   * by 6 there overstates volume by 10^12. `decimals` is null when the asset is
   * unrecognised; render the atomic value rather than guessing a scale.
   */
  async getStats(): Promise<{
    totals: { settlesOk: number; settlesFailed: number; verifies: number; networks: number };
    byNetworkAndAsset: Array<{
      network: string;
      asset: string;
      settlesOk: number;
      settlesFailed: number;
      verifies: number;
      volumeAtomic: string;
      decimals: number | null;
      lastTs: number;
    }>;
    [key: string]: unknown;
  }> {
    const response = await stackKeyFetch(this, `${this.baseUrl}/api/stats`, { method: 'GET' });
    if (!response.ok) {
      const errorText = await response.text();
      throw new Error(`GET /api/stats failed: ${response.status} - ${errorText}`);
    }
    return await response.json();
  }

  /**
   * Recent recorded operations, newest first (`GET /transactions`).
   *
   * There is **no pagination and no cursor**: this returns the newest N,
   * walking back at most 30 days. With 10,000 rows you get the newest 200, not
   * page one of fifty. `limit` is clamped to 200 by the facilitator.
   *
   * `network` matches the canonical slug `/supported` uses, which is not always
   * the alias you may send — `skale` is accepted inbound but records say
   * `skale-base`.
   */
  async getTransactions(options: { limit?: number; network?: string } = {}): Promise<{
    transactions: Array<Record<string, unknown>>;
    count: number;
    [key: string]: unknown;
  }> {
    const params = new URLSearchParams();
    if (options.limit !== undefined) params.set('limit', String(options.limit));
    if (options.network) params.set('network', options.network);
    const query = params.toString();
    const response = await stackKeyFetch(
      this,
      `${this.baseUrl}/transactions${query ? `?${query}` : ''}`,
      { method: 'GET' }
    );
    if (!response.ok) {
      const errorText = await response.text();
      throw new Error(`GET /transactions failed: ${response.status} - ${errorText}`);
    }
    return await response.json();
  }

  /**
   * Get the facilitator's blocked/sanctioned addresses
   *
   * @returns Blacklist info (totalBlocked, loadedAtStartup, addresses)
   *
   * @example
   * ```ts
   * const bl = await client.getBlacklist();
   * console.log(`Blocked: ${bl.totalBlocked} addresses`);
   * ```
   */
  async getBlacklist(): Promise<{
    totalBlocked: number;
    loadedAtStartup: boolean;
    [key: string]: unknown;
  }> {
    const response = await stackKeyFetch(this, `${this.baseUrl}/blacklist`, {
      method: 'GET',
    });
    if (!response.ok) {
      const errorText = await response.text();
      throw new Error(`GET /blacklist failed: ${response.status} - ${errorText}`);
    }
    return await response.json();
  }

  /**
   * Negotiate payment requirements with the facilitator via POST /accepts.
   *
   * Sends merchant payment requirements to the facilitator, which matches
   * them against its supported capabilities and returns enriched requirements
   * with facilitator data (feePayer, tokens, escrow configuration).
   *
   * This is used by Faremeter middleware and clients that need to discover
   * what the facilitator can settle before constructing payment authorizations.
   *
   * @param paymentRequirements - List of payment requirement objects
   * @param x402Version - x402 protocol version (default: 2)
   * @returns List of enriched payment requirements with facilitator extras
   *
   * @example
   * ```ts
   * const enriched = await client.accepts([
   *   {
   *     scheme: 'exact',
   *     network: 'base-mainnet',
   *     maxAmountRequired: '1000000',
   *     resource: 'https://api.example.com/data',
   *     payTo: '0xMerchant...',
   *   },
   * ]);
   * // enriched[0].extra.feePayer is now set
   * ```
   */
  async accepts(
    paymentRequirements: PaymentRequirements[],
    x402Version: number = 2
  ): Promise<PaymentRequirements[]> {
    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), this.timeout);

    try {
      const response = await stackKeyFetch(this, `${this.baseUrl}/accepts`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          x402Version,
          accepts: paymentRequirements,
        }),
        signal: controller.signal,
      });

      clearTimeout(timeoutId);

      if (!response.ok) {
        const errorText = await response.text();
        throw new Error(`Facilitator /accepts error: ${response.status} - ${errorText}`);
      }

      const data = await response.json();
      return data.accepts || [];
    } catch (error) {
      clearTimeout(timeoutId);
      throw error;
    }
  }
}

// ============================================================================
// ATOMIC PAYMENT HELPERS
// ============================================================================

/**
 * Create a 402 Payment Required response
 *
 * @param requirements - Payment requirements
 * @param options - Additional response options
 * @returns Object with status code, headers, and body for the 402 response
 *
 * @example
 * ```ts
 * // Express.js
 * app.get('/premium-data', (req, res) => {
 *   const payment = extractPaymentFromHeaders(req.headers);
 *
 *   if (!payment) {
 *     const { status, headers, body } = create402Response({
 *       amount: '1.00',
 *       recipient: '0x...',
 *       resource: 'https://api.example.com/premium-data',
 *     });
 *     return res.status(status).set(headers).json(body);
 *   }
 *
 *   // Verify and serve...
 * });
 * ```
 *
 * `options.extensions` becomes the body's `extensions` (x402 v2 only), e.g.
 * `{ extensions: bazaarExtension({ method: 'POST', body: {} }) }`, which
 * declares the endpoint as a POST. Without it the body has no `extensions`.
 *
 * The body carries `accepts` in either version, beside the first requirement's
 * flat fields: in v2 one entry per requirement (`amount`, CAIP-2), in v1 the
 * flat requirement itself (`maxAmountRequired`, the v1 network).
 */
export function create402Response(
  requirements: PaymentRequirementsOptions,
  options: {
    accepts?: PaymentAcceptance[];
    /** x402 v2 `extensions`, such as the result of {@link bazaarExtension} */
    extensions?: Record<string, unknown>;
  } = {}
): {
  status: 402;
  headers: Record<string, string>;
  body: Record<string, unknown>;
} {
  const primaryRequirement = buildPaymentRequirements(requirements);
  const version = requirements.x402Version
    || ((options.accepts && options.accepts.length > 0)
      || primaryRequirement.network.includes(':')
      || (options.accepts || []).some((accept) => accept.network.includes(':'))
      ? 2
      : 1);
  if (options.extensions !== undefined) {
    if (!isObject(options.extensions) || Array.isArray(options.extensions)) {
      throw new Error('create402Response: extensions must be an object');
    }
    // v1 has no `extensions`; dropping them would hide the declaration from
    // the facilitator without a word.
    if (version !== 2) {
      throw new Error(
        'create402Response: extensions need an x402 v2 response; pass x402Version: 2 or a CAIP-2 network'
      );
    }
  }
  const advertisedRequirements = [
    normalizeRequirementForVersion(primaryRequirement, version),
    ...(options.accepts || []).map((accept) =>
      buildRequirementFromAcceptance(accept, primaryRequirement.resource, version, primaryRequirement)
    ),
  ];
  const body = create402ResponseBody(advertisedRequirements[0], advertisedRequirements, version);
  if (options.extensions !== undefined) body.extensions = { ...options.extensions };

  return {
    status: 402,
    headers: {
      'Content-Type': 'application/json',
      ...X402_CORS_HEADERS,
      ...(version === 2
        ? paymentRequiredHeader(advertisedRequirements[0], advertisedRequirements, options.extensions)
        : {}),
    },
    body,
  };
}

const DEFAULT_PAYMENT_DESCRIPTION = 'Payment required';
const DEFAULT_PAYMENT_MIME_TYPE = 'application/json';
const DEFAULT_PAYMENT_TIMEOUT_SECONDS = 300;

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

/**
 * The version {@link createHonoMiddleware} advertises when none is pinned.
 *
 * v2 whenever an accept can be written in it. This used to answer v1 for a
 * lone accept named without CAIP-2 (`skale-base`, `base`), which is how the
 * middleware is usually set up.
 *
 * v1 stays for a lone accept whose network has no CAIP-2 form: XRPL
 * (`xrpl`, `xrpl-testnet`, the alias `xrpl-mainnet`) and names the registry
 * does not know. In v2 its network would be a plain name, which v2 does not
 * allow. Two or more accepts were already v2, whatever their networks, and
 * still are. Either way the 402 carries `accepts` (see
 * {@link create402ResponseBody}).
 */
function resolveAdvertisedVersion(
  accepts: PaymentAcceptance[],
  requestedVersion?: X402Version | 'auto'
): X402Version {
  if (requestedVersion && requestedVersion !== 'auto') {
    return requestedVersion;
  }

  if (accepts.length > 1 || accepts.some((accept) => isCaip2Network(chainToCAIP2(accept.network)))) {
    return 2;
  }

  return 1;
}

function normalizeRequirementForVersion(
  requirements: PaymentRequirements,
  version: X402Version
): PaymentRequirements {
  return {
    ...requirements,
    network: version === 2
      ? (requirements.network.includes(':') ? requirements.network : chainToCAIP2(requirements.network))
      : (requirements.network.includes(':') ? parseNetworkIdentifier(requirements.network) : requirements.network),
  };
}

function buildRequirementFromAcceptance(
  accept: PaymentAcceptance,
  resource: string,
  version: X402Version,
  defaults?: PaymentRequirements
): PaymentRequirements {
  const payTo = accept.payTo ?? defaults?.payTo;
  if (!payTo) {
    throw new Error('Payment accepts entries must include payTo');
  }

  return normalizeRequirementForVersion({
    // Honour a caller-supplied scheme; 'exact' is the default, not an override.
    // Hardcoding it silently discarded 'escrow' / 'commerce' accepts.
    scheme: (accept.scheme as PaymentRequirements['scheme']) ?? 'exact',
    network: accept.network,
    maxAmountRequired: accept.amount,
    resource: accept.resource ?? defaults?.resource ?? resource,
    description: accept.description ?? defaults?.description ?? DEFAULT_PAYMENT_DESCRIPTION,
    mimeType: accept.mimeType ?? defaults?.mimeType ?? DEFAULT_PAYMENT_MIME_TYPE,
    payTo,
    asset: accept.asset,
    maxTimeoutSeconds: accept.maxTimeoutSeconds ?? defaults?.maxTimeoutSeconds ?? DEFAULT_PAYMENT_TIMEOUT_SECONDS,
    ...(accept.outputSchema !== undefined
      ? { outputSchema: accept.outputSchema }
      : defaults?.outputSchema !== undefined
        ? { outputSchema: defaults.outputSchema }
        : {}),
    ...(accept.extra !== undefined
      ? { extra: accept.extra }
      : defaults?.extra !== undefined
        ? { extra: defaults.extra }
        : {}),
  }, version);
}

function toPaymentAcceptance(
  requirements: PaymentRequirements,
  facilitator?: string
): PaymentAcceptance {
  return {
    network: requirements.network,
    asset: requirements.asset,
    amount: requirements.maxAmountRequired,
    // scheme is REQUIRED by the facilitator's v2 PaymentRequirementsV2. Dropping it
    // here produced an accepts[] entry that no v2 client could pay: the spec makes
    // the client echo the accept verbatim, so the omission travelled downstream and
    // died in deserialization with an error naming no field.
    scheme: requirements.scheme,
    payTo: requirements.payTo,
    resource: requirements.resource,
    description: requirements.description,
    mimeType: requirements.mimeType,
    maxTimeoutSeconds: requirements.maxTimeoutSeconds,
    ...(facilitator ? { facilitator } : {}),
    ...(requirements.outputSchema !== undefined ? { outputSchema: requirements.outputSchema } : {}),
    ...(requirements.extra !== undefined ? { extra: requirements.extra } : {}),
  };
}

function create402ResponseBody(
  primaryRequirement: PaymentRequirements,
  advertisedRequirements: PaymentRequirements[],
  version: X402Version,
  facilitator?: string
): Record<string, unknown> {
  const normalizedPrimary = normalizeRequirementForVersion(primaryRequirement, version);
  const normalizedAdvertised = advertisedRequirements.map((requirements) =>
    normalizeRequirementForVersion(requirements, version)
  );

  const body: Record<string, unknown> = {
    x402Version: version,
    ...normalizedPrimary,
  };

  // x402 puts the terms in `accepts` in both versions. It was written only in
  // v2 and only for two or more, so a 402 with one way to pay, and every v1
  // 402, had none. The flat fields stay beside it, in the version the body
  // declares.
  //
  // v2 lists every requirement (`amount`, CAIP-2). v1 lists the one the body
  // already carries flat (`maxAmountRequired`, the v1 network), and only that
  // one: a v1 402 never showed a pinned seller's other accepts, and a buyer
  // that picks the cheapest listed offer (`X402Client` does, whatever chain its
  // wallet is on) would switch to one of them, or fail on it.
  body.accepts = version === 2
    ? normalizedAdvertised.map((requirements) => toPaymentAcceptance(requirements, facilitator))
    : [{ ...normalizedPrimary }];

  return body;
}

/**
 * The longest `PAYMENT-REQUIRED` value sent. Node's HTTP client, `fetch`
 * included, refuses a response whose headers pass 16 KiB in all, so a longer
 * one (a large `extensions`) is left out and the body carries the terms alone.
 */
const MAX_PAYMENT_REQUIRED_HEADER = 8192;

/**
 * The `PAYMENT-REQUIRED` header of a v2 402: base64 of the x402 v2
 * PaymentRequired, `{ x402Version: 2, resource: { url, description,
 * mimeType }, accepts, extensions? }`, each accept in the v2 shape and
 * nothing else. x402 v2 carries the terms in this header, and its reference
 * client (`@x402/core`) reads the body only for v1: without it, a v2 402 from
 * this SDK could not be read by that client.
 *
 * `requirements` must already be in their v2 form. One whose network has no
 * CAIP-2 form (XRPL) cannot be written in v2 and stays in the body only. No
 * header when none is left, or when it would pass
 * {@link MAX_PAYMENT_REQUIRED_HEADER}.
 */
function paymentRequiredHeader(
  primary: PaymentRequirements,
  requirements: PaymentRequirements[],
  extensions?: Record<string, unknown>,
): Record<string, string> {
  const accepts = requirements
    .filter((requirement) => isCaip2Network(requirement.network))
    .map((requirement) => toPaymentRequirementsV2(requirement));
  if (accepts.length === 0) return {};
  const value = encodeBase64Json({
    x402Version: 2,
    resource: toResourceInfoV2(primary),
    accepts,
    ...(extensions !== undefined ? { extensions } : {}),
  });
  return value.length > MAX_PAYMENT_REQUIRED_HEADER ? {} : { 'PAYMENT-REQUIRED': value };
}

function getComparableNetwork(network: string): string {
  return parseNetworkIdentifier(network).toLowerCase();
}

function getPaymentRecipient(payment: X402Header): string | undefined {
  const payload = payment.payload as unknown;
  if (!isObject(payload)) {
    return undefined;
  }
  const authorization = payload.authorization;

  if (isObject(authorization) && typeof authorization.to === 'string') {
    return authorization.to.toLowerCase();
  }

  if (typeof payload.to === 'string') {
    return payload.to.toLowerCase();
  }

  return undefined;
}

function getPaymentAmount(payment: X402Header): string | undefined {
  const payload = payment.payload as unknown;
  if (!isObject(payload)) {
    return undefined;
  }
  const authorization = payload.authorization;

  if (isObject(authorization) && typeof authorization.value === 'string') {
    return authorization.value;
  }

  if (typeof payload.amount === 'string') {
    return payload.amount;
  }

  return undefined;
}

function getPaymentAsset(payment: X402Header): string | undefined {
  const payload = payment.payload as unknown;
  if (!isObject(payload)) {
    return undefined;
  }

  if (typeof payload.tokenContract === 'string') {
    return payload.tokenContract.toLowerCase();
  }

  return undefined;
}

async function resolvePaymentRequirement(
  payment: X402Header,
  requirements: PaymentRequirements[],
  resolver?: PaymentRequirementResolver
): Promise<{ requirement: PaymentRequirements | null; reason?: string }> {
  const normalizedRequirements = requirements.map((requirements) =>
    normalizeRequirementForVersion(requirements, payment.x402Version)
  );

  if (resolver) {
    const resolved = await resolver(payment, normalizedRequirements);
    return {
      requirement: resolved
        ? normalizeRequirementForVersion(resolved, payment.x402Version)
        : null,
      ...(resolved ? {} : { reason: 'Custom requirement resolver did not return a matching requirement.' }),
    };
  }

  // parsePaymentHeader has already validated the effective network.
  const network = networkOfPayload(payment)!;
  const networkMatches = normalizedRequirements.filter((requirements) =>
    getComparableNetwork(requirements.network) === getComparableNetwork(network)
  );

  if (networkMatches.length === 0) {
    return {
      requirement: null,
      reason: `No advertised payment requirement matched network ${network}.`,
    };
  }

  let matches = networkMatches;

  const paymentRecipient = getPaymentRecipient(payment);
  if (paymentRecipient) {
    const recipientMatches = matches.filter((requirements) =>
      requirements.payTo.toLowerCase() === paymentRecipient
    );
    if (recipientMatches.length === 0) {
      return {
        requirement: null,
        reason: 'Payment recipient does not match any advertised requirement.',
      };
    }
    matches = recipientMatches;
  }

  const paymentAmount = getPaymentAmount(payment);
  if (paymentAmount) {
    const amountMatches = matches.filter((requirements) =>
      requirements.maxAmountRequired === paymentAmount
    );
    if (amountMatches.length === 0) {
      return {
        requirement: null,
        reason: 'Payment amount does not match any advertised requirement.',
      };
    }
    matches = amountMatches;
  }

  const paymentAsset = getPaymentAsset(payment);
  if (paymentAsset) {
    const assetMatches = matches.filter((requirements) =>
      requirements.asset.toLowerCase() === paymentAsset
    );
    if (assetMatches.length === 0) {
      return {
        requirement: null,
        reason: 'Payment asset does not match any advertised requirement.',
      };
    }
    matches = assetMatches;
  }

  if (matches.length !== 1) {
    return {
      requirement: null,
      reason: 'Payment matched multiple advertised requirements. Advertise unique network/payTo/amount combinations or provide resolveRequirement().',
    };
  }

  return { requirement: matches[0] };
}

/**
 * The settle of ONE merchant request, under the key its verification carried.
 *
 * The key is fresh for this request, so a replay without the buyer's
 * `X-UVD-Purchase` was earned by possession of the X-PAYMENT alone -- a resend,
 * not this purchase -- and is refused (see {@link refuseUnboundReplay}). With a
 * context, the facilitator already checked the buyer's capability, and a
 * replay is how a resumed purchase gets its answer back.
 */
function createVerifiedPaymentState(
  client: FacilitatorClient,
  payment: X402Header,
  requirements: PaymentRequirements,
  verifyResult: VerifyResponse,
  binding: { idempotencyKey: string; receiptContext?: string },
  onSettled?: (result: SettleResponse) => void,
): VerifiedPaymentState {
  let settlePromise: Promise<SettleResponse> | null = null;
  return {
    payment,
    requirements,
    verifyResult,
    idempotencyKey: binding.idempotencyKey,
    settle: () => {
      if (!settlePromise) {
        settlePromise = client.settle(payment, requirements, binding).then(answer => {
          const result = binding.receiptContext ? answer : refuseUnboundReplay(answer);
          // The payment is settled whatever happens to a header: never let
          // attaching the receipt turn this result into a rejected promise.
          try { onSettled?.(result); } catch (error) {
            console.warn('[x402] settled, but the payment response headers could not be attached:', error);
          }
          return result;
        });
      }
      return settlePromise;
    },
  };
}

/**
 * The result as propagated to the buyer in `PAYMENT-RESPONSE`: everything but
 * the merchant's `Idempotency-Key`, which is a binding and stays server-side.
 */
function propagatedResult(result: VerifyResponse | SettleResponse): Record<string, unknown> {
  const { idempotencyKey: _key, ...propagated } = result;
  return propagated;
}

/** The answer to an authorization the facilitator admitted for another request. */
export interface PaymentConflictResponse {
  /** `409` when the payment was used; `503` + `Retry-After` while it is in flight. */
  status: 409 | 503;
  headers: Record<string, string>;
  body: {
    error: string;
    /** The facilitator's code, e.g. `authorization_already_settled`. */
    reason?: string;
    retryable: boolean;
    retryAfterSeconds?: number;
    safeToReplay: boolean;
  };
}

/**
 * Build the answer to a verify or settle that names an admitted authorization,
 * or `null` when the result is something else.
 *
 * - {@link AUTHORIZATION_IN_FLIGHT} -> `503` + `Retry-After`: resend the SAME
 *   request (with its `X-UVD-Purchase`, if it had one) to learn the verdict;
 *   never sign a new authorization while this one may still settle.
 * - {@link AUTHORIZATION_ALREADY_SETTLED}, {@link RECEIPT_REQUEST_CONFLICT} and
 *   any other `409` from the facilitator -> `409`, not retryable: this X-PAYMENT
 *   was already used and the purchase is not served again.
 *
 * Never `402` -- the payment was not refused, and a new signature would pay a
 * second time -- and never `500`.
 */
export function buildPaymentConflictResponse(
  failure: FacilitatorFailureFields & { error?: string; invalidReason?: string },
): PaymentConflictResponse | null {
  const transactionHash = 'transactionHash' in failure ? failure.transactionHash : undefined;
  const reconcile = requiresPaymentReconciliation(failure, transactionHash);
  if (isAuthorizationInFlight(failure) && !reconcile) {
    const { headers, body } = buildUnavailableResponse('Payment authorization in flight', failure);
    return { status: 503, headers, body: { ...body, reason: AUTHORIZATION_IN_FLIGHT } };
  }
  const used = isAuthorizationAlreadyUsed(failure);
  if (!used && failure.status !== 409) return null;
  return {
    status: 409,
    headers: {},
    body: {
      error: used ? 'Payment authorization already used' : 'Payment request conflict',
      reason: failure.errorCode ?? failure.invalidReason ?? failure.error,
      retryable: false,
      safeToReplay: false,
    },
  };
}

/** The body of a no-verdict refusal. See {@link buildUnavailableResponse}. */
export interface UnavailableBody {
  /** Human-readable summary. Never says the payment was rejected. */
  error: string;
  /** The facilitator's own reason, under whichever field it populated. */
  reason?: string;
  /** Always `true` — this response exists to say "no verdict", not "refused". */
  retryable: true;
  /** Whole seconds to wait, mirroring the `Retry-After` header. */
  retryAfterSeconds: number;
  /**
   * `false` for `forward_failed` and for a bare timeout: the write may already
   * have landed, so the caller must reconcile before resending.
   */
  safeToReplay: boolean;
}

/** A framework-agnostic HTTP response. See {@link buildUnavailableResponse}. */
export interface UnavailableResponse {
  /** Always 503. */
  status: 503;
  /** `Retry-After`, ready to spread onto any framework's header setter. */
  headers: Record<string, string>;
  body: UnavailableBody;
  /** Same value as the header, already clamped to a whole second >= 1. */
  retryAfterSeconds: number;
}

/**
 * Build the answer to a facilitator refusal that reached NO VERDICT.
 *
 * `verify` returns invalid for two different things: a payment that was
 * REJECTED, and a facilitator that never reached a verdict (`retryable`).
 * Answering `402` in the second case tells the buyer to sign a NEW
 * authorization while the first one is still live and still spendable by the
 * facilitator — so the buyer pays twice. The correct answer is `503` plus
 * `Retry-After`, which asks for the SAME credential again.
 *
 * This returns plain data — status, headers, body — so a handler written
 * without Express (Lambda, Hono, a Next route, Fastify, a bare `Response`) can
 * answer correctly without re-deriving the rule. The Express and Hono
 * middlewares in this SDK both build their reply from it.
 *
 * @param message - Summary for the `error` field, e.g. `'Payment verification unavailable'`
 * @param failure - The facilitator result. Only its failure fields are read.
 *
 * @example Lambda / any framework
 * ```ts
 * const verifyResult = await client.verify(payment, requirements);
 * if (!verifyResult.isValid && verifyResult.retryable) {
 *   const r = buildUnavailableResponse('Payment verification unavailable', verifyResult);
 *   return { statusCode: r.status, headers: r.headers, body: JSON.stringify(r.body) };
 * }
 * ```
 *
 * @example Web `Response`
 * ```ts
 * const r = buildUnavailableResponse('Payment settlement unavailable', settleResult);
 * return Response.json(r.body, { status: r.status, headers: r.headers });
 * ```
 */
export function buildUnavailableResponse(
  message: string,
  failure: FacilitatorFailureFields & { error?: string; invalidReason?: string },
): UnavailableResponse {
  const seconds = Math.max(1, Math.ceil(failure.retryAfterSeconds ?? DEFAULT_RETRY_AFTER_SECONDS));
  return {
    status: 503,
    headers: { 'Retry-After': String(seconds) },
    body: {
      error: message,
      reason: failure.reason ?? failure.invalidReason ?? failure.error,
      retryable: true,
      retryAfterSeconds: seconds,
      safeToReplay: failure.safeToReplay === true,
    },
    retryAfterSeconds: seconds,
  };
}

/**
 * Answer a no-verdict facilitator refusal as 503 + `Retry-After`.
 *
 * The body repeats the facilitator's own `reason` and a `retryable` flag so a
 * client that only reads JSON still learns the payment was not rejected. The
 * header is a whole-second integer, as RFC 9110 requires.
 *
 * Express-shaped wrapper over {@link buildUnavailableResponse}, which is the
 * public, framework-agnostic form of the same decision.
 */
function respondUnavailable(
  res: ExpressLikeResponse,
  message: string,
  failure: FacilitatorFailureFields & { error?: string; invalidReason?: string },
): void {
  respondExpress(res, buildUnavailableResponse(message, failure));
}

/** Send a framework-agnostic `{ status, headers, body }` through Express. */
function respondExpress(
  res: ExpressLikeResponse,
  { status, headers, body }: { status: number; headers: Record<string, string>; body: unknown },
): void {
  const staged = res.status(status);
  if (Object.keys(headers).length > 0 && typeof staged.set === 'function') {
    staged.set(headers).json(body);
    return;
  }
  staged.json(body);
}

/** The slice of an Express `res` the middleware uses. Readers are optional for doubles. */
type ExpressLikeResponse = {
  set?: (headers: Record<string, string>) => unknown;
  /** Node's reader of a header already set, e.g. by a CORS middleware. */
  getHeader?: (name: string) => unknown;
  /** Express's alias of `getHeader`. */
  get?: (name: string) => unknown;
  /** True once the response went out; headers can no longer be added. */
  headersSent?: boolean;
  status: (code: number) => {
    json: (body: unknown) => void;
    set: (headers: Record<string, string>) => { json: (body: unknown) => void };
  };
};

/**
 * Add the payment result headers to an Express response, merging the CORS
 * expose list and the cache directives the application already set.
 *
 * Skipped once the response was sent: in `'manual'` mode a handler may answer
 * first and settle afterwards, and `res.set` then throws ERR_HTTP_HEADERS_SENT.
 */
function setExpressPaymentHeaders(res: ExpressLikeResponse, result: VerifyResponse | SettleResponse): void {
  if (!result.receipt || !res.set || res.headersSent) return;
  const current = (name: string): string | undefined => {
    const value = res.getHeader ? res.getHeader(name) : res.get?.(name);
    if (value === undefined || value === null) return undefined;
    return Array.isArray(value) ? value.join(', ') : String(value);
  };
  res.set(mergePaymentResponseHeaders(propagatedResult(result), current));
}

/**
 * Create an Express-compatible middleware for x402 payments
 *
 * @param getRequirements - Function to get payment requirements for a request
 * @param options - Middleware options
 * @returns Express middleware function
 *
 * @example
 * ```ts
 * const paymentMiddleware = createPaymentMiddleware(
 *   (req) => ({
 *     amount: '1.00',
 *     recipient: process.env.PAYMENT_RECIPIENT,
 *     resource: `${req.protocol}://${req.get('host')}${req.originalUrl}`,
 *   }),
 *   { facilitatorUrl: 'https://facilitator.uvd.xyz' }
 * );
 *
 * app.get('/premium/*', paymentMiddleware, async (req, res) => {
 *   const settleResult = await req.x402?.settle();
 *   if (!settleResult?.success) {
 *     return res.status(500).json({ error: settleResult?.error });
 *   }
 *
 *   res.json({ premium: 'data' });
 * });
 * ```
 */
export function createPaymentMiddleware(
  getRequirements: (req: { headers: Record<string, string | string[] | undefined> }) => PaymentRequirementsOptions,
  options: PaymentMiddlewareOptions = {}
): (
  req: { headers: Record<string, string | string[] | undefined>; x402?: VerifiedPaymentState; method?: string; url?: string; originalUrl?: string; rawBody?: Uint8Array },
  res: ExpressLikeResponse,
  next: () => void
) => Promise<void> {
  const client = withLocalVerifiers(new FacilitatorClient({
    baseUrl: options.facilitatorUrl || options.baseUrl,
    timeout: options.timeout,
    retries: options.retries,
    stackKey: options.stackKey,
    stackKeyHosts: options.stackKeyHosts,
  }), options.localVerifiers);
  const settlementStrategy = options.settlementStrategy || 'before-handler';
  const anchorer = durableAnchorerFor(options);

  return async (req, res, next) => {
    const selected = readPaymentHeaders(req.headers);
    if (selected.kind === 'invalid' || selected.kind === 'conflict') {
      res.status(400).json({ error: paymentHeaderError(selected.kind) });
      return;
    }

    // Only an absent payment is a request for a 402 challenge.
    if (selected.kind === 'missing') {
      const reqOptions = getRequirements(req);
      const { status, headers, body } = create402Response(reqOptions);
      res.status(status).set(headers).json(body);
      return;
    }

    const payment = selected.payment;

    // Build requirements and verify
    const reqOptions = getRequirements(req);
    const requirements = buildPaymentRequirements(reqOptions);
    let receiptContext: string | undefined;
    try {
      const entry = Object.entries(req.headers).find(([name]) => name.toLowerCase() === 'x-uvd-purchase')?.[1];
      if (entry !== undefined) {
        if (typeof entry !== 'string' || !req.method || (!['GET', 'HEAD'].includes(req.method.toUpperCase()) && !req.rawBody)) throw new Error('receipt context requires method and exact raw body');
        const actualUrl = new URL(req.originalUrl || req.url || reqOptions.resource, reqOptions.resource).toString();
        receiptContext = validatePurchaseContext(entry, req.method, actualUrl, req.rawBody || new Uint8Array());
        requirements.resource = actualUrl;
      }
    } catch { res.status(400).json({ error: 'receipt_context_mismatch' }); return; }
    // One key for this payment's verify, settle and their retries.
    const binding = createFacilitatorBinding({ receiptContext });
    const verifyResult = await client.verify(payment, requirements, binding);
    setExpressPaymentHeaders(res, verifyResult);

    if (!verifyResult.isValid) {
      // An authorization already admitted for another request: 409 when it was
      // used, 503 while it settles. Serving it would deliver the purchase twice.
      const conflict = buildPaymentConflictResponse(verifyResult);
      if (conflict) {
        respondExpress(res, conflict);
        return;
      }
      if (requiresPaymentReconciliation(verifyResult)) {
        res.status(500).json(verificationReconciliationBody(verifyResult));
        return;
      }
      // 402 says "your payment was REJECTED, sign a new authorization". Sending
      // it for a facilitator that never reached a verdict is what makes the
      // buyer pay twice: their first authorization was never refused and is
      // still perfectly good. A no-verdict answer must keep the credential
      // alive, so it goes out as 503 + Retry-After instead.
      if (verifyResult.retryable) {
        respondUnavailable(res, 'Payment verification unavailable', verifyResult);
        return;
      }
      res.status(402).json({
        error: 'Payment verification failed',
        reason: verifyResult.invalidReason,
      });
      return;
    }

    let settled: SettleResponse | undefined;
    req.x402 = createVerifiedPaymentState(client, payment, requirements, verifyResult, binding,
      result => {
        settled = result;
        setExpressPaymentHeaders(res, result);
      });

    if (settlementStrategy === 'before-handler') {
      const settleResult = await req.x402.settle();
      if (!settleResult.success) {
        // A replayed or conflicting authorization is not a server fault: 409,
        // or 503 while in flight -- and the handler never runs.
        const conflict = buildPaymentConflictResponse(settleResult);
        if (conflict) {
          respondExpress(res, conflict);
          return;
        }
        // Same distinction on the settle side. A 500 tells a client its request
        // is broken and to stop; a settle that reached no verdict is the one
        // case where retrying the identical request is correct.
        //
        // `settlement_unconfirmed` deliberately lands in the 500 branch: its
        // transaction is already broadcast, so "stop" is the right instruction
        // and 503 + Retry-After would be an instruction to pay twice.
        if (settleResult.retryable) {
          respondUnavailable(res, 'Payment settlement unavailable', settleResult);
          return;
        }
        res.status(500).json(settlementFailureBody(settleResult, 'Unknown settlement error'));
        return;
      }
    }

    if (anchorer && isDurableNodeResponse(res) && (req.method ?? '').toUpperCase() !== 'HEAD') {
      captureNodeResponse(res, anchorer, req.x402, () => settled, req.method);
    }
    next();
  };
}

// ============================================================================
// HONO MIDDLEWARE
// ============================================================================

/**
 * Options for creating a Hono x402 payment middleware
 */
export interface HonoMiddlewareOptions extends PaymentMiddlewareOptions {
  /** Payment requirements to advertise */
  accepts: PaymentAcceptance[];
  /**
   * Response version to advertise (defaults to auto). Auto is v2, except for a
   * lone accept on a network with no CAIP-2 form (XRPL), which stays v1. The
   * 402 carries `accepts` in either version.
   */
  x402Version?: X402Version | 'auto';
  /** Custom requirement resolver for ambiguous multi-accept flows */
  resolveRequirement?: PaymentRequirementResolver;
  /**
   * Writes `extra.discoverable` on every accept, as {@link withDiscoverable}
   * does: in the 402 and in the requirements sent to `/verify` and `/settle`.
   * A facilitator that reads it (Ultravioleta's) lists the resource in its
   * Bazaar after a settle whose requirements carry `discoverable: true`.
   *
   * `true` or `false` overrides an `extra.discoverable` already in an accept;
   * omitted, the accepts go out as given. A native Hedera accept goes out as
   * given too (the facilitator allows only `feePayer` in its `extra`, so a
   * Hedera settle is never listed). Anything else than a boolean, or an
   * accept whose `extra` is not a plain object, throws when the middleware is
   * created.
   */
  discoverable?: boolean;
}

/**
 * Create a Hono-compatible middleware for x402 payments.
 *
 * Handles the x402 payment flow:
 * 1. Returns 402 with payment requirements if no X-PAYMENT header
 * 2. Verifies the payment with the facilitator
 * 3. Optionally settles before the handler when settlementStrategy is set
 * 4. Passes control to the next handler on success
 *
 * @param options - Middleware options with facilitator URL and payment accepts
 * @returns Hono middleware function
 *
 * @example
 * ```ts
 * import { createHonoMiddleware } from 'uvd-x402-sdk';
 *
 * const paywall = createHonoMiddleware({
 *   accepts: [{
 *     network: 'skale-base',
 *     asset: '0x85889c8c714505E0c94b30fcfcF64fE3Ac8FCb20',
 *     amount: '1000000',
 *     payTo: '0xYourWallet',
 *     extra: { name: 'Bridged USDC (SKALE Bridge)', version: '2' },
 *   }],
 * });
 *
 * app.get('/api/premium', paywall, (c) => {
 *   return c.json({ message: 'Premium content!' });
 * });
 * ```
 */
/**
 * The body for a settle failure the caller must NOT retry.
 *
 * When the facilitator answered `settlement_unconfirmed` the transaction was
 * broadcast and may be mined, and the hash plus `paymentId` are the only way
 * anyone downstream can find out which. Dropping them at this hop rebuilds, one
 * layer up, exactly the dead end the facilitator change removed: "something
 * went wrong, and here is nothing you can look up".
 *
 * `retryable: false` is stated rather than implied — the buyer's client reads
 * JSON, and a bare `500` is only a convention.
 */
function settlementFailureBody(
  failure: SettleResponse,
  fallbackReason: string,
): Record<string, unknown> {
  const reconcile = requiresPaymentReconciliation(failure, failure.transactionHash);
  const code = isPaymentReconciliationCode(failure.errorCode) ? failure.errorCode : undefined;
  const errorCode = reconcile ? code : failure.errorCode;
  return {
    error: 'Payment settlement failed',
    reason: reconcile ? code ?? 'Payment status is unconfirmed' : failure.error || fallbackReason,
    retryable: false,
    ...(typeof errorCode === 'string' ? { errorCode } : {}),
    ...(typeof failure.transaction === 'string' ? { transaction: failure.transaction } : {}),
    ...(typeof failure.paymentId === 'string' ? { paymentId: failure.paymentId } : {}),
  };
}

function requiresPaymentReconciliation(failure: FacilitatorFailureFields, transactionHash?: unknown): boolean {
  const transaction = failure.transaction ?? transactionHash;
  return failure.retryable === false && (isPaymentReconciliationCode(failure.errorCode) ||
    (typeof transaction === 'string' && transaction.trim() !== ''));
}

function verificationReconciliationBody(failure: VerifyResponse): Record<string, unknown> {
  return {
    error: 'Payment status is unconfirmed',
    retryable: false,
    safeToReplay: false,
    ...(isPaymentReconciliationCode(failure.errorCode) ? { errorCode: failure.errorCode } : {}),
  };
}

/** Send a framework-agnostic `{ status, headers, body }` through Hono. */
function respondHono(
  c: HonoLikeContext,
  { status, headers, body }: { status: number; headers: Record<string, string>; body: unknown },
): unknown {
  for (const [name, value] of Object.entries(headers)) {
    c.header?.(name, value);
  }
  return c.json(body, status);
}

/** The slice of a Hono `Context` the middleware uses. Optional parts fit older doubles. */
type HonoLikeContext = {
  req: { header: (name: string) => string | undefined; url: string; method?: string; raw?: Request };
  json: (body: unknown, status?: number) => unknown;
  set?: (key: string, value: unknown) => void;
  /** Hono's response-header setter. Optional so older context doubles still fit. */
  header?: (name: string, value: string) => void;
  /** Hono's response so far, read to merge with headers a CORS middleware set. */
  res?: { headers: { get: (name: string) => string | null } } | Response;
  /** True once a handler's response was committed to the context. */
  finalized?: boolean;
};

/**
 * Add the payment result headers through Hono, merging the CORS expose list
 * and the cache directives already on the response instead of replacing them.
 *
 * Skipped once the response was committed, as in Express: a `'manual'` settle
 * after the handler returned must not rebuild a response already handed back.
 */
function setHonoPaymentHeaders(c: HonoLikeContext, result: VerifyResponse | SettleResponse): void {
  if (!result.receipt || !c.header || c.finalized) return;
  const current = (name: string) => c.res?.headers.get(name) ?? undefined;
  for (const [name, value] of Object.entries(mergePaymentResponseHeaders(propagatedResult(result), current))) {
    c.header(name, value);
  }
}

/** The request as the accepts paywall reads it: Hono's `c.req`, or a `Request` behind {@link createFetchPaywall}. */
type PaymentGateRequest = HonoLikeContext['req'];

/** A framework-agnostic answer, sent instead of running the handler. */
type PaymentGateReply = { status: number; headers: Record<string, string>; body: unknown };

/** The paywall's decision for one request: answer it now, or serve it with this payment. */
type PaymentGateOutcome = { reply: PaymentGateReply } | { payment: VerifiedPaymentState };

/** Where the paywall hands what a framework must attach to its response. */
interface PaymentGateHooks {
  /**
   * Each verify and settle result, for its `PAYMENT-RESPONSE` headers. A throw
   * on the verify result propagates; on a settle result it is logged, because
   * the payment is settled by then (see {@link createVerifiedPaymentState}).
   */
  onResult: (result: VerifyResponse | SettleResponse) => void;
  /** The payment, once verified and before any settle. */
  onVerified?: (payment: VerifiedPaymentState) => void;
  /** Each settle result, before `onResult` sees it. */
  onSettled?: (result: SettleResponse) => void;
}

/**
 * The accepts paywall, without a framework: one decision per request, the same
 * for {@link createHonoMiddleware} and {@link createFetchPaywall}.
 *
 * 402 with the accepts when nothing is paid; 400 for an unreadable X-PAYMENT
 * or a mismatched `X-UVD-Purchase`; 402 for a refused payment; 409 or 503 for
 * an authorization already admitted; 503 + `Retry-After` when the facilitator
 * reached no verdict; 500 for a settle that failed for good. Otherwise the
 * payment, settled first in `'before-handler'` mode.
 */
function createAcceptsPaymentGate(input: HonoMiddlewareOptions) {
  const options: HonoMiddlewareOptions = input.discoverable === undefined
    ? input
    : { ...input, accepts: discoverableAccepts(input.accepts, input.discoverable) };
  const client = withLocalVerifiers(new FacilitatorClient({
    baseUrl: options.facilitatorUrl || options.baseUrl,
    timeout: options.timeout,
    retries: options.retries,
    stackKey: options.stackKey,
    stackKeyHosts: options.stackKeyHosts,
  }), options.localVerifiers);
  const settlementStrategy = options.settlementStrategy || 'before-handler';

  if (!options.accepts[0]) {
    throw new Error('At least one accept entry is required');
  }

  const reply = (status: number, body: unknown): PaymentGateOutcome => ({ reply: { status, headers: {}, body } });

  return async (req: PaymentGateRequest, hooks: PaymentGateHooks): Promise<PaymentGateOutcome> => {
    const selected = readPaymentHeaders({
      'X-PAYMENT': req.header('X-PAYMENT') ?? req.header('x-payment'),
      'PAYMENT-SIGNATURE': req.header('PAYMENT-SIGNATURE') ?? req.header('payment-signature'),
    });
    if (selected.kind === 'invalid' || selected.kind === 'conflict') {
      return reply(400, { error: paymentHeaderError(selected.kind) });
    }
    const advertisedVersion = resolveAdvertisedVersion(options.accepts, options.x402Version);
    const advertisedRequirements = options.accepts.map((accept) =>
      buildRequirementFromAcceptance(accept, req.url, advertisedVersion)
    );

    if (selected.kind === 'missing') {
      const challenged = withNanoOrders(advertisedRequirements, options.localVerifiers);
      return {
        reply: {
          status: 402,
          headers: advertisedVersion === 2
            ? paymentRequiredHeader(challenged[0], challenged)
            : {},
          body: create402ResponseBody(
            challenged[0],
            challenged,
            advertisedVersion,
            options.facilitatorUrl
          ),
        },
      };
    }

    const parsed = selected.payment;

    const { requirement, reason } = await resolvePaymentRequirement(
      parsed,
      advertisedRequirements,
      options.resolveRequirement
    );

    if (!requirement) {
      return reply(402, {
        error: 'Payment verification failed',
        reason,
      });
    }

    let receiptContext: string | undefined;
    try {
      const header = req.header('X-UVD-Purchase');
      if (header) {
        const method = req.method || req.raw?.method;
        if (!method || (!['GET', 'HEAD'].includes(method) && !req.raw)) throw new Error('raw request required');
        const bytes = req.raw ? new Uint8Array(await req.raw.clone().arrayBuffer()) : new Uint8Array();
        receiptContext = validatePurchaseContext(header, method, req.url, bytes);
      }
    } catch { return reply(400, { error: 'receipt_context_mismatch' }); }
    // One key for this payment's verify, settle and their retries.
    const binding = createFacilitatorBinding({ receiptContext });
    const verifyResult = await client.verify(parsed, requirement, binding);
    hooks.onResult(verifyResult);
    if (!verifyResult.isValid) {
      // See the Express branch: an admitted authorization is 409 or 503.
      const conflict = buildPaymentConflictResponse(verifyResult);
      if (conflict) return { reply: conflict };
      if (requiresPaymentReconciliation(verifyResult)) {
        return reply(500, verificationReconciliationBody(verifyResult));
      }
      // See respondUnavailable: 402 here would tell the buyer to sign again for
      // an authorization the facilitator never rejected.
      if (verifyResult.retryable) {
        return { reply: buildUnavailableResponse('Payment verification unavailable', verifyResult) };
      }
      return reply(402, {
        error: 'Payment verification failed',
        reason: verifyResult.invalidReason,
      });
    }

    const verifiedPayment = createVerifiedPaymentState(client, parsed, requirement, verifyResult, binding,
      (result) => {
        hooks.onSettled?.(result);
        hooks.onResult(result);
      });
    hooks.onVerified?.(verifiedPayment);

    if (settlementStrategy === 'before-handler') {
      const settleResult = await verifiedPayment.settle();
      if (!settleResult.success) {
        const conflict = buildPaymentConflictResponse(settleResult);
        if (conflict) return { reply: conflict };
        if (settleResult.retryable) {
          return { reply: buildUnavailableResponse('Payment settlement unavailable', settleResult) };
        }
        // See the Express branch: `settlement_unconfirmed` belongs here, with
        // its hash, and not behind a Retry-After.
        return reply(500, settlementFailureBody(settleResult, 'Unknown error'));
      }
    }

    return { payment: verifiedPayment };
  };
}

function isLiteralObject(value: unknown): value is Record<string, unknown> {
  if (!isObject(value) || Array.isArray(value)) return false;
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

/**
 * `accept` with `extra.discoverable` set to `discoverable`, the flag the
 * Ultravioleta facilitator reads in the settled requirements to list the
 * resource in its Bazaar (only a JSON `true` lists it). The other `extra`
 * fields (`name`, `version`, ...) are kept; `accept` is not modified.
 *
 * Pass the result in the `accepts` of {@link createHonoMiddleware},
 * {@link createFetchPaywall} or {@link create402Response}, or set
 * `discoverable` in the options of the first two to flag every accept but
 * the native Hedera ones.
 *
 * @throws Error when `discoverable` is not a boolean, when `accept.extra` is
 *   neither absent nor a plain object, or for a native Hedera accept, whose
 *   `extra` may carry `feePayer` only.
 *
 * @example
 * ```ts
 * const paywall = createHonoMiddleware({
 *   accepts: [withDiscoverable({ network: 'base', asset: USDC, amount: '10000', payTo,
 *     extra: { name: 'USD Coin', version: '2' } })],
 * });
 * ```
 */
export function withDiscoverable(accept: PaymentAcceptance, discoverable: boolean = true): PaymentAcceptance {
  if (typeof discoverable !== 'boolean') {
    throw new Error(`discoverable must be true or false, got ${describeValue(discoverable)}`);
  }
  if (!isLiteralObject(accept)) {
    throw new Error(`discoverable: an accept must be an object, got ${describeValue(accept)}`);
  }
  if (typeof accept.network !== 'string') {
    throw new Error(`discoverable: the accept has no network, got ${describeValue(accept.network)}`);
  }
  if (isNativeHedera(accept.network)) {
    throw new Error(`discoverable: a native Hedera accept (${accept.network}) carries only feePayer in extra`);
  }
  if (accept.extra !== undefined && !isLiteralObject(accept.extra)) {
    throw new Error(`discoverable: extra must be a plain object to carry discoverable, got ${describeValue(accept.extra)}`);
  }
  return { ...accept, extra: { ...(accept.extra ?? {}), discoverable } };
}

function describeValue(value: unknown): string {
  if (Array.isArray(value)) return 'an array';
  if (value === null) return 'null';
  if (typeof value === 'object') return isLiteralObject(value) ? 'an object' : 'an object that is not plain';
  if (typeof value === 'string') return JSON.stringify(value);
  return `${typeof value} ${String(value)}`;
}

function isNativeHedera(network: string): boolean {
  return getChainByName(parseNetworkIdentifier(network))?.networkType === 'hedera';
}

// Native Hedera accepts go out as given: the facilitator refuses any key but
// feePayer in their extra, so a Hedera settle is never listed.
function discoverableAccepts(accepts: PaymentAcceptance[], discoverable: unknown): PaymentAcceptance[] {
  if (typeof discoverable !== 'boolean') {
    throw new Error(`discoverable must be true or false, got ${describeValue(discoverable)}`);
  }
  if (!Array.isArray(accepts)) return accepts;
  return accepts.map((accept) => (
    isLiteralObject(accept) && typeof accept.network === 'string' && isNativeHedera(accept.network)
      ? accept
      : withDiscoverable(accept, discoverable)
  ));
}

export function createHonoMiddleware(options: HonoMiddlewareOptions) {
  const gate = createAcceptsPaymentGate(options);
  const anchorer = durableAnchorerFor(options);

  return async (
    c: HonoLikeContext,
    next: () => Promise<void>
  ) => {
    let settled: SettleResponse | undefined;
    const outcome = await gate(c.req, {
      onResult: (result) => setHonoPaymentHeaders(c, result),
      onVerified: (payment) => c.set?.('x402', payment),
      onSettled: (result) => { settled = result; },
    });
    if ('reply' in outcome) return respondHono(c, outcome.reply);
    await next();
    if (anchorer && c.res instanceof Response) {
      c.res = await withDurableEvidence(c.res, {
        anchorer,
        payment: outcome.payment,
        settled,
        method: c.req.method || c.req.raw?.method,
      });
    }
  };
}

// ============================================================================
// FETCH (Request -> Response) PAYWALL
// ============================================================================

/** Options of {@link createFetchPaywall}: the same as {@link createHonoMiddleware}'s. */
export type FetchPaywallOptions = HonoMiddlewareOptions;

/**
 * What a route receives first: the `Request` itself (Next.js route handlers,
 * Vercel and Cloudflare functions, `Deno.serve`, `Bun.serve`), or a context
 * that carries it as `request` (Astro endpoints, SvelteKit, React Router).
 */
export type FetchRouteInput = Request | { request: Request };

/**
 * Wraps one route: the wrapped route takes the same arguments as `handler`
 * minus the payment, and returns a `Response`.
 */
export type FetchPaywall = <I extends FetchRouteInput, A extends unknown[]>(
  handler: (input: I, x402: VerifiedPaymentState, ...rest: A) => Response | Promise<Response>,
) => (input: I, ...rest: A) => Promise<Response>;

function isRequestLike(value: unknown): value is Request {
  return isObject(value) && typeof value.url === 'string' && typeof value.method === 'string'
    && isObject(value.headers) && typeof value.headers.get === 'function';
}

/** The `Request` in a route's first argument, in either shape of {@link FetchRouteInput}. */
function requestOf(input: FetchRouteInput): Request {
  if (isRequestLike(input)) return input;
  if (isObject(input) && isRequestLike(input.request)) return input.request;
  throw new TypeError('createFetchPaywall: call the route with a Request, or with an object whose `request` is one');
}

/**
 * `response` with the `PAYMENT-RESPONSE` headers of `result`, merged into the
 * CORS expose list and the cache directives it already carries. A response
 * whose headers are immutable (`Response.redirect()`, a proxied `fetch()`) is
 * copied first.
 */
function withPaymentHeaders(response: Response, result: VerifyResponse | SettleResponse | undefined): Response {
  if (!result) return response;
  const headers = mergePaymentResponseHeaders(propagatedResult(result), (name) => response.headers.get(name) ?? undefined);
  try {
    for (const [name, value] of Object.entries(headers)) response.headers.set(name, value);
    return response;
  } catch {
    const copy = new Response(response.body, response);
    for (const [name, value] of Object.entries(headers)) copy.headers.set(name, value);
    return copy;
  }
}

/**
 * Create an x402 paywall for routes that take a `Request` and return a
 * `Response`: Astro endpoints, Next.js route handlers, Vercel and Cloudflare
 * functions, and anything else built on the Fetch API.
 *
 * Same options and same decisions as {@link createHonoMiddleware}, from the
 * same code: 402 with the accepts when nothing is paid, 400 for an unreadable
 * X-PAYMENT, 402 for a refused payment, 409 / 503 for an authorization already
 * admitted, 503 + `Retry-After` when the facilitator reached no verdict, 500
 * for a settle that failed for good. The handler runs only for a verified
 * payment, settled first unless `settlementStrategy: 'manual'`, and gets it as
 * its second argument. The `PAYMENT-RESPONSE` headers of a facilitator receipt
 * go on the response the handler returns, merged with its own
 * `Access-Control-Expose-Headers` and `Cache-Control`; in `'manual'` mode a
 * `settle()` that ends after the handler returned changes nothing in it.
 * Once a receipt exists, a handler that throws an `Error` gets the answer
 * Hono's default error handler gives one, a 500 that keeps the receipt
 * headers, and the error goes to `console.error`. A thrown `Response` is
 * rethrown with the receipt headers; a thrown non-`Error` (SvelteKit's
 * `redirect()`) or an `Error` with a `digest` (Next.js' `redirect()`,
 * `notFound()`) is rethrown as it is. Without a receipt every error reaches
 * the framework.
 *
 * The advertised `resource` is `request.url` unless an accept sets one. Behind
 * a proxy that rewrites the host, pin it in the accept.
 *
 * @example Astro (`src/pages/api/premium.ts`)
 * ```ts
 * import type { APIRoute } from 'astro';
 * import { createFetchPaywall } from 'uvd-x402-sdk/backend';
 *
 * export const prerender = false;
 * const paywall = createFetchPaywall({ accepts: [{ network: 'base', asset: USDC, amount: '10000', payTo }] });
 *
 * export const GET: APIRoute = paywall(async (context, x402) =>
 *   Response.json({ premium: true, payer: x402.verifyResult.payer, id: context.params.id }));
 * ```
 *
 * @example Next.js (`app/api/premium/route.ts`)
 * ```ts
 * export const GET = paywall(async (request: Request, x402) => Response.json({ premium: true }));
 * ```
 *
 * @example Cloudflare Workers
 * ```ts
 * export default { fetch: paywall(async (request: Request, x402, env: Env) => new Response('paid')) };
 * ```
 */
export function createFetchPaywall(options: FetchPaywallOptions): FetchPaywall {
  const gate = createAcceptsPaymentGate(options);
  const anchorer = durableAnchorerFor(options);

  return (handler) => async (input, ...rest) => {
    const request = requestOf(input);
    // The latest result with a receipt. Encoded here, where Hono sets the
    // header, so a receipt no header can carry fails before the settle.
    let receipted: VerifyResponse | SettleResponse | undefined;
    let settled: SettleResponse | undefined;
    const outcome = await gate(
      { header: (name) => request.headers.get(name) ?? undefined, url: request.url, method: request.method, raw: request },
      {
        onResult: (result) => {
          if (!result.receipt) return;
          paymentResponseHeaders(propagatedResult(result));
          receipted = result;
        },
        onSettled: (result) => { settled = result; },
      },
    );
    if ('reply' in outcome) {
      const { status, headers, body } = outcome.reply;
      const response = new Response(JSON.stringify(body), {
        status,
        headers: { 'Content-Type': 'application/json', ...headers },
      });
      return withPaymentHeaders(response, receipted);
    }
    let response: Response;
    try {
      response = withPaymentHeaders(await handler(input, outcome.payment, ...rest), receipted);
    } catch (error) {
      if (!receipted) throw error;
      // A thrown Response is the route's answer (React Router, Remix): it
      // goes out as thrown, with the receipt.
      if (error instanceof Response) throw withPaymentHeaders(error, receipted);
      // The framework's control flow, not a failure: SvelteKit's redirect()
      // and error() throw plain objects, Next.js' redirect() and notFound()
      // an Error with a `digest`. Hono, too, hands only an Error to onError.
      if (!(error instanceof Error) || typeof (error as { digest?: unknown }).digest === 'string') throw error;
      // A failure once the payment may be settled: the framework's own 500
      // would drop the receipt, the buyer's proof of it. Answered as Hono's
      // default error handler answers an Error, which keeps those headers.
      console.error(error);
      return withPaymentHeaders(new Response('Internal Server Error', {
        status: 500,
        headers: { 'Content-Type': 'text/plain; charset=UTF-8' },
      }), receipted);
    }
    if (!anchorer) return response;
    return withDurableEvidence(response, { anchorer, payment: outcome.payment, settled, method: request.method });
  };
}

// ============================================================================
// BAZAAR DISCOVERY API
// ============================================================================
//
// The Bazaar is the discovery registry served by the facilitator itself, under
// `/discovery/*`. There is no separate Bazaar host.

/**
 * Longest `q` that older facilitators accept (up to 2.46.1, and some 2.47.0
 * builds): their substring search answers a longer one with a 400. From
 * 2.48.0 on they take 400.
 *
 * {@link BazaarClient} no longer refuses `q` at this length: its cap is
 * `maxSearchLen` ({@link DEFAULT_MAX_SEARCH_LEN} unless set), sized for the
 * natural-language search that replaces the substring one. Pass
 * `maxSearchLen: MAX_SEARCH_LEN` to keep refusing before the request against
 * an older facilitator. `getResourceByUrl()` still cuts its needle to this
 * length, so the lookup works against both.
 */
export const MAX_SEARCH_LEN = 128;

/**
 * Default cap on `q` in {@link BazaarClient}: the length of a natural-language
 * request the facilitator's relevance search takes. Counted in characters
 * (code points), as the facilitator counts them, not in UTF-16 units.
 */
export const DEFAULT_MAX_SEARCH_LEN = 400;

/**
 * Liveness of a registered resource, as measured by the facilitator's prober.
 *
 * Resources that stop answering are quarantined rather than deleted, so filter
 * on this before paying anyone.
 */
export type DiscoveryHealthStatus =
  | 'alive'
  | 'degraded'
  | 'auth_gated'
  | 'quarantined'
  | 'unknown'
  | 'unprobeable';

/** Values accepted by the `health` filter, including the `any` escape hatch. */
export const HEALTH_FILTERS = [
  'alive',
  'degraded',
  'auth_gated',
  'quarantined',
  'unknown',
  'unprobeable',
  'any',
] as const;

/** Curated tier, in descending order of trust. */
export type DiscoveryTier = 'first_party' | 'vip' | 'verified' | 'listed';

/** Values accepted by the `tier` filter. */
export const TIER_FILTERS = [
  'first_party',
  'vip',
  'verified',
  'listed',
] as const;

/** What a resource sells: an API to call, or paid content to read. */
export type DiscoveryKind = 'api' | 'content';

/** Values accepted by the `kind` filter. */
export const KIND_FILTERS = ['api', 'content'] as const;

/**
 * Values accepted by the `method` filter: the methods a listing's declaration
 * resolves to. The facilitator reads a declared HEAD or DELETE as GET.
 */
export const METHOD_FILTERS = ['GET', 'POST', 'PUT', 'PATCH'] as const;

/** An HTTP method the `method` filter takes. */
export type DiscoveryMethod = (typeof METHOD_FILTERS)[number];

/** How a resource got into the registry. */
export type DiscoverySource =
  | 'self_registered'
  | 'settlement'
  | 'crawled'
  | 'aggregated';

/** Health of a single resource, as reported by the registry's prober. */
export interface DiscoveryHealth {
  /** Last observed liveness */
  status?: DiscoveryHealthStatus;
  /** Unix epoch seconds of the last probe */
  lastChecked?: number;
  /** HTTP status the probe got back (402 is the healthy answer for x402) */
  httpStatus?: number;
  /** Round-trip time of the last probe, in milliseconds */
  latencyMs?: number;
}

/** Curation metadata attached to a resource. */
export interface DiscoveryCuration {
  /** Curated tier */
  tier?: DiscoveryTier;
  /** Human-readable name of the curated set */
  label?: string;
}

/** One payment method a resource declares. */
export interface DiscoveryAccepts {
  /** Payment scheme ("exact", "escrow", "commerce") */
  scheme: string;
  /** CAIP-2 network id, e.g. "eip155:8453" */
  network: string;
  /** Token contract address */
  asset?: string;
  /** Price in atomic units of `asset` */
  amount?: string;
  /** Recipient address */
  payTo?: string;
  /** Settlement deadline in seconds */
  maxTimeoutSeconds?: number;
  /** Scheme-specific extras (EIP-712 domain, etc.) */
  extra?: Record<string, unknown>;
  /** Anything the registry adds later */
  [key: string]: unknown;
}

/**
 * A discoverable paid resource, exactly as `GET /discovery/resources` serves it.
 *
 * Timestamps are Unix epoch **seconds**, not ISO strings and not milliseconds.
 */
export interface DiscoveryResource {
  /** Resource URL. This is the registry's primary key -- there is no `id` */
  url: string;
  /** Resource type ("http", "mcp", "a2a") */
  type: string;
  /** x402 protocol version the resource speaks */
  x402Version: number;
  /** Human-readable description */
  description?: string;
  /** Payment methods the resource accepts */
  accepts: DiscoveryAccepts[];
  /** Free-form metadata (category, provider, tags) */
  metadata?: Record<string, unknown>;
  /** How this resource entered the registry */
  source?: DiscoverySource;
  /** Facilitator this resource was aggregated from */
  sourceFacilitator?: string;
  /** Unix epoch seconds when the registry first saw this resource */
  firstSeen?: number;
  /** Unix epoch seconds when the registry last saw this resource */
  lastSeen?: number;
  /** Unix epoch seconds of the last change to this record */
  lastUpdated?: number;
  /** Liveness, when the resource has been probed */
  health?: DiscoveryHealth;
  /** Curation tier, when the resource has been curated */
  curation?: DiscoveryCuration;
  /** Anything the registry adds later */
  [key: string]: unknown;
}

/** Pagination envelope of `GET /discovery/resources`. */
export interface DiscoveryPagination {
  /** Page size that was applied */
  limit: number;
  /** Offset that was applied */
  offset: number;
  /** Total number of resources matching the filters, across all pages */
  total: number;
}

/** Paginated response from `GET /discovery/resources`. */
export interface DiscoveryResponse {
  /** x402 protocol version of the response envelope */
  x402Version: number;
  /** Resources on this page */
  items: DiscoveryResource[];
  /** Pagination state */
  pagination: DiscoveryPagination;
}

/**
 * Filters for `listResources()`.
 *
 * Every one of these is applied server-side over the whole catalog, so
 * `pagination.total` reflects the filtered set. Filtering a page after the
 * fact is not the same thing and will under-report.
 */
export interface DiscoveryListOptions {
  /** Page size (default: 10, max: 100) */
  limit?: number;
  /** Number of resources to skip */
  offset?: number;
  /** Filter by category */
  category?: string;
  /** Filter by network, CAIP-2 or v1 name */
  network?: string;
  /** Filter by provider name */
  provider?: string;
  /** Filter by tag */
  tag?: string;
  /** Filter by how the resource was discovered */
  source?: DiscoverySource;
  /** Filter by originating facilitator */
  sourceFacilitator?: string;
  /** Filter by liveness, or 'any' to opt out of the default visibility rules */
  health?: DiscoveryHealthStatus | 'any';
  /** Filter by curated tier */
  tier?: DiscoveryTier;
  /**
   * Free-text search over url / description / provider / category / tags.
   * At most `maxSearchLen` characters (see {@link BazaarClientOptions}).
   */
  q?: string;

  // The five filters below are served by facilitators from 2.48.0 on (and by
  // some 2.47.0 builds). One without them (every one up to 2.46.1) answers
  // ANY parameter it does not know with a 400 naming it. So each one goes on
  // the wire only when it is passed: a call that sets none of them sends
  // exactly what it sent before they existed. One that is passed is sent or
  // refused before the request, never dropped: it is checked here by the
  // rules the facilitator parses it with (x402-rs src/discovery_search.rs:
  // parse_max_price_usd, parse_method, parse_kind, parse_exclude_hosts), so a
  // value that goes out is one it takes.

  /**
   * Only resources whose price is at most this many US dollars (`>= 0`). Sent
   * in decimal notation, never with an exponent (`1e-7` goes out as
   * `0.0000001`); a value that needs more than 32 characters that way is refused.
   */
  maxPriceUsd?: number;
  /** Only resources called with this HTTP method: GET, POST, PUT or PATCH, any case (sent uppercased) */
  method?: DiscoveryMethod | Lowercase<DiscoveryMethod>;
  /** Only resources that declare (`true`) or do not declare (`false`) an input schema */
  hasInputSchema?: boolean;
  /** Only APIs, or only paid content (sent lowercased) */
  kind?: DiscoveryKind;
  /**
   * Leave out every resource on this host and its subdomains. A host name
   * such as `api.example.com`, or up to 20 of them separated by commas; not a
   * URL and without a port. Sent lowercased, without a trailing dot.
   */
  excludeHost?: string;
}

/** Options for `registerResource()`. */
export interface DiscoveryRegisterOptions {
  /** URL of the paid resource. Doubles as its identity in the registry */
  url: string;
  /** Resource type (default: "http") */
  type?: string;
  /** Human-readable description */
  description?: string;
  /** Payment methods the resource accepts */
  accepts?: DiscoveryAccepts[];
  /** Free-form metadata (category, provider, tags) */
  metadata?: Record<string, unknown>;
  /**
   * Resource-level x402 extensions, sent as the body's `extensions`: the
   * result of {@link bazaarExtension}, or an object with its `bazaar` key and
   * others. The facilitator keeps it as it comes. From
   * `extensions.bazaar.info.input` the listing gets `hasInputSchema: true`,
   * and its prober the method and example body to call the endpoint with.
   *
   * At most 16 KiB as JSON (UTF-8) and 64 levels deep: the facilitator drops a
   * bigger one without an error, so it is refused before the request.
   */
  extensions?: Record<string, unknown>;
}

/** Aggregate catalog metrics from `GET /discovery/stats`. */
export interface DiscoveryStats {
  /** Every record the registry holds, including quarantined ones */
  total: number;
  /** Records served by default listings */
  visible: number;
  /** Counts by discovery source */
  bySource: Record<string, number>;
  /** Counts by originating facilitator */
  bySourceFacilitator: Record<string, number>;
  /** Counts by CAIP-2 network */
  byNetwork: Record<string, number>;
  /** Counts by curated tier */
  byTier: Record<string, number>;
  /** Counts by liveness */
  byHealth: Record<string, number>;
  /** Unix epoch seconds this snapshot was computed (60s cache) */
  generatedAt?: number;
}

/**
 * Options for the {@link BazaarClient}. `stackKey` / `stackKeyHosts`: see
 * {@link StackKeyOptions}; the key goes on every call to the facilitator.
 */
export interface BazaarClientOptions extends StackKeyOptions {
  /** Facilitator base URL (default: https://facilitator.ultravioletadao.xyz) */
  baseUrl?: string;
  /** Request timeout in milliseconds (default: 30000) */
  timeout?: number;
  /**
   * Longest `q` sent, in characters (default: {@link DEFAULT_MAX_SEARCH_LEN}).
   * A longer one is refused before the request. Set {@link MAX_SEARCH_LEN}
   * (128) against an older facilitator (up to 2.46.1, and some 2.47.0
   * builds).
   */
  maxSearchLen?: number;
}

/** Length of `q` the way the facilitator counts it: characters, not UTF-16 units. */
function searchLength(q: string): number {
  return Array.from(q).length;
}

/** The first `max` characters of `s`, never half of a surrogate pair. */
function firstChars(s: string, max: number): string {
  return Array.from(s).slice(0, max).join('');
}

/** Longest `maxPriceUsd` the facilitator takes, in characters. */
const MAX_PRICE_CHARS = 32;

/** Hosts one `excludeHost` may name. */
const MAX_EXCLUDED_HOSTS = 20;

/** Longest `extensions` the facilitator keeps, in bytes of its JSON. */
const MAX_EXTENSIONS_BYTES = 16 * 1024;

/** Deepest `extensions` the facilitator keeps. */
const MAX_EXTENSIONS_DEPTH = 64;

/**
 * A non-negative number in decimal notation: `String(n)` without its exponent.
 * `String` writes one only below 1e-6 (`1e-7`) and from 1e21 (`1e+21`).
 */
function decimalString(n: number): string {
  const s = String(n);
  const e = s.indexOf('e');
  if (e === -1) return s;
  const [whole, fraction = ''] = s.slice(0, e).split('.');
  const digits = whole + fraction;
  const point = whole.length + Number(s.slice(e + 1));
  return point <= 0
    ? `0.${'0'.repeat(-point)}${digits}`
    : digits + '0'.repeat(point - digits.length);
}

/**
 * `maxPriceUsd` as sent: a finite, non-negative number written in decimal.
 * The facilitator refuses an exponent and more than 32 characters.
 */
function maxPriceParam(value: unknown): string {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) {
    throw new Error(
      `maxPriceUsd must be a finite number >= 0, got ${String(value)}`
    );
  }
  const price = decimalString(value);
  if (price.length > MAX_PRICE_CHARS) {
    throw new Error(
      `maxPriceUsd must fit in ${MAX_PRICE_CHARS} characters written in decimal, got ${String(value)}`
    );
  }
  return price;
}

/**
 * `value` trimmed, if it is a string of ASCII letters, else ''. Checked before
 * changing case: `toUpperCase()` turns the long s of `'poſt'` into `'POST'`,
 * which the facilitator, comparing ASCII, would not.
 */
function asciiWord(value: unknown): string {
  const word = typeof value === 'string' ? value.trim() : '';
  return /^[A-Za-z]+$/.test(word) ? word : '';
}

/** `method` as sent: one of {@link METHOD_FILTERS}, uppercased. */
function methodParam(value: unknown): string {
  const method = asciiWord(value).toUpperCase();
  if (!(METHOD_FILTERS as readonly string[]).includes(method)) {
    throw new Error(
      `method must be one of ${METHOD_FILTERS.join(', ')}, got ${JSON.stringify(value)}`
    );
  }
  return method;
}

/** `kind` as sent: one of {@link KIND_FILTERS}, lowercased. */
function kindParam(value: unknown): string {
  const kind = asciiWord(value).toLowerCase();
  if (!(KIND_FILTERS as readonly string[]).includes(kind)) {
    throw new Error(
      `kind must be one of ${KIND_FILTERS.join(', ')}, got ${JSON.stringify(value)}`
    );
  }
  return kind;
}

/**
 * `excludeHost` as sent: host names, comma-separated, each read the way the
 * facilitator reads it, as the host of `http://<host>/`. A scheme, path, port,
 * credentials, query or fragment is refused, not stripped: a URL here would
 * match no host, and excluding nothing looks exactly like a filter that
 * worked. Each host goes out lowercased, without a trailing dot, and once.
 */
function excludeHostParam(value: unknown): string {
  const invalid = (part: unknown) =>
    new Error(
      `excludeHost must be host names such as api.example.com, comma-separated, not a URL and without a port, got ${JSON.stringify(part)}`
    );
  if (typeof value !== 'string') throw invalid(value);
  const hosts: string[] = [];
  for (const raw of value.split(',')) {
    const part = raw.trim();
    if (part === '') continue;
    if (hosts.length >= MAX_EXCLUDED_HOSTS) {
      throw new Error(`excludeHost names at most ${MAX_EXCLUDED_HOSTS} hosts`);
    }
    // With these refused, what is left of a URL is the host and a port. A
    // colon is a port, except inside an IPv6 literal such as [::1], whose
    // port the URL catches. Whitespace is refused, not removed.
    if (/[\s/\\?#@]/.test(part) || (part.includes(':') && !part.startsWith('['))) {
      throw invalid(part);
    }
    let url: URL;
    try {
      url = new URL(`http://${part}/`);
    } catch {
      throw invalid(part);
    }
    if (url.port !== '') throw invalid(part);
    // The URL has already lowercased it, and an IDN is punycode.
    const host = url.hostname.replace(/\.+$/, '');
    if (host === '') throw invalid(part);
    if (!hosts.includes(host)) hosts.push(host);
  }
  if (hosts.length === 0) throw invalid(value);
  return hosts.join(',');
}

/**
 * Nesting depth of a JSON value as the facilitator counts it: a scalar, or an
 * empty object or array, is 0; `{ "a": 1 }` is 1.
 */
function jsonDepth(value: unknown): number {
  if (value === null || typeof value !== 'object') return 0;
  let depth = 0;
  for (const v of Object.values(value)) depth = Math.max(depth, 1 + jsonDepth(v));
  return depth;
}

/**
 * `extensions` as sent to `POST /discovery/register`: a plain object the
 * facilitator keeps. It drops one above 16 KiB of JSON or 64 levels deep
 * without an error, so that is refused here.
 */
function extensionsParam(value: unknown): Record<string, unknown> {
  if (!isPlainObject(value)) {
    throw new Error(
      `extensions must be an object such as the result of bazaarExtension(), got ${Array.isArray(value) ? 'an array' : JSON.stringify(value)}`
    );
  }
  // Measured on what goes on the wire, as the facilitator measures it.
  const json = JSON.stringify(value);
  const bytes = new TextEncoder().encode(json).length;
  if (bytes > MAX_EXTENSIONS_BYTES) {
    throw new Error(
      `extensions must be at most ${MAX_EXTENSIONS_BYTES} bytes as JSON, got ${bytes}: the facilitator drops a bigger one`
    );
  }
  const depth = jsonDepth(JSON.parse(json));
  if (depth > MAX_EXTENSIONS_DEPTH) {
    throw new Error(
      `extensions must be at most ${MAX_EXTENSIONS_DEPTH} levels deep, got ${depth}: the facilitator drops a deeper one`
    );
  }
  return value;
}

/** Render an epoch-seconds field as a `Date`. */
export function epochToDate(seconds?: number): Date | undefined {
  return seconds === undefined ? undefined : new Date(seconds * 1000);
}

/** True when the last probe reached this resource. */
export function isAlive(resource: DiscoveryResource): boolean {
  return resource.health?.status === 'alive';
}

/**
 * Client for the x402 Bazaar Discovery API.
 *
 * The Bazaar is the facilitator's own registry of x402-enabled resources.
 * Providers register their endpoints and consumers discover them, with a
 * liveness probe and a curation tier attached to every record.
 *
 * @example
 * ```ts
 * const bazaar = new BazaarClient();
 *
 * // Only endpoints a probe actually reached, best-curated first
 * const page = await bazaar.listResources({ limit: 20, health: 'alive', tier: 'vip' });
 * for (const r of page.items) {
 *   console.log(r.url, r.health?.status, r.health?.latencyMs, r.curation?.label);
 * }
 *
 * // Free-text search runs server-side over the whole catalog
 * const hits = await bazaar.listResources({ q: 'logs' });
 * console.log(hits.pagination.total);
 *
 * // Register your own
 * await bazaar.registerResource({
 *   url: 'https://api.example.com/v1/generate',
 *   description: 'Generate images with AI',
 *   accepts: [{
 *     scheme: 'exact',
 *     network: 'eip155:8453',
 *     asset: '0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913',
 *     amount: '10000',
 *     payTo: '0xYourWallet...',
 *     maxTimeoutSeconds: 60,
 *   }],
 *   metadata: { category: 'ai', tags: ['image'] },
 *   // How to call it: a POST with this body. Same object as in its 402.
 *   extensions: bazaarExtension({ method: 'POST', body: { prompt: 'a red fox' } }),
 * });
 * ```
 */
export class BazaarClient {
  private readonly baseUrl: string;
  private readonly timeout: number;
  private readonly maxSearchLen: number;

  constructor(options: BazaarClientOptions = {}) {
    this.baseUrl = (
      options.baseUrl || 'https://facilitator.ultravioletadao.xyz'
    ).replace(/\/+$/, '');
    this.timeout = options.timeout || 30000;
    const maxSearchLen = options.maxSearchLen ?? DEFAULT_MAX_SEARCH_LEN;
    if (!Number.isSafeInteger(maxSearchLen) || maxSearchLen < 1) {
      throw new Error(
        `maxSearchLen must be a positive integer, got ${String(options.maxSearchLen)}`
      );
    }
    this.maxSearchLen = maxSearchLen;
    bindStackKey(this, options);
  }

  /**
   * Issue a request against the facilitator with the configured timeout.
   */
  private async request<T>(path: string, init?: RequestInit): Promise<T> {
    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), this.timeout);

    try {
      const response = await stackKeyFetch(this, `${this.baseUrl}${path}`, {
        ...init,
        headers: { Accept: 'application/json', ...(init?.headers || {}) },
        signal: controller.signal,
      });

      if (!response.ok) {
        const errorText = await response.text();
        throw new Error(
          `Bazaar API error: ${response.status} - ${errorText}`
        );
      }

      return (await response.json()) as T;
    } finally {
      clearTimeout(timeoutId);
    }
  }

  /**
   * List resources from the discovery registry.
   *
   * @param options - Server-side filters and pagination
   * @returns One page of resources plus the total across all pages
   *
   * @example
   * ```ts
   * const page = await bazaar.listResources({ network: 'eip155:8453', health: 'alive' });
   *
   * // Routing filters (need facilitator 2.48.0 or later, see DiscoveryListOptions)
   * const posts = await bazaar.listResources({
   *   q: 'look up the owner of a phone number',
   *   method: 'POST',
   *   maxPriceUsd: 0.05,
   *   kind: 'api',
   * });
   * ```
   */
  async listResources(
    options: DiscoveryListOptions = {}
  ): Promise<DiscoveryResponse> {
    if (options.q !== undefined && searchLength(options.q) > this.maxSearchLen) {
      throw new Error(`q must be at most ${this.maxSearchLen} characters`);
    }
    // Checked here, before the request, so a bad value never reaches the
    // facilitator and a valid one is never dropped.
    const maxPriceUsd =
      options.maxPriceUsd != null ? maxPriceParam(options.maxPriceUsd) : undefined;
    const method = options.method != null ? methodParam(options.method) : undefined;
    if (options.hasInputSchema != null && typeof options.hasInputSchema !== 'boolean') {
      throw new Error(
        `hasInputSchema must be true or false, got ${JSON.stringify(options.hasInputSchema)}`
      );
    }
    const kind = options.kind != null ? kindParam(options.kind) : undefined;
    const excludeHost =
      options.excludeHost != null ? excludeHostParam(options.excludeHost) : undefined;

    const params = new URLSearchParams();
    params.set('limit', String(options.limit ?? 10));
    params.set('offset', String(options.offset ?? 0));
    if (options.category) params.set('category', options.category);
    if (options.network) params.set('network', options.network);
    if (options.provider) params.set('provider', options.provider);
    if (options.tag) params.set('tag', options.tag);
    if (options.source) params.set('source', options.source);
    if (options.sourceFacilitator)
      params.set('sourceFacilitator', options.sourceFacilitator);
    if (options.health) params.set('health', options.health);
    if (options.tier) params.set('tier', options.tier);
    if (options.q) params.set('q', options.q);
    if (maxPriceUsd !== undefined) params.set('maxPriceUsd', maxPriceUsd);
    if (method !== undefined) params.set('method', method);
    if (options.hasInputSchema != null)
      params.set('hasInputSchema', String(options.hasInputSchema));
    if (kind !== undefined) params.set('kind', kind);
    if (excludeHost !== undefined) params.set('excludeHost', excludeHost);

    return this.request<DiscoveryResponse>(
      `/discovery/resources?${params.toString()}`
    );
  }

  /**
   * Walk the whole filtered catalog, one page at a time.
   *
   * Pages are fetched in sequence rather than in parallel: the read routes are
   * rate limited, and a burst of parallel pages is how a legitimate catalog
   * walk turns into a wall of 429s.
   *
   * @param options - Same filters as {@link listResources}; `limit` is the page size
   *
   * @example
   * ```ts
   * for await (const r of bazaar.iterateResources({ health: 'alive' })) {
   *   console.log(r.url);
   * }
   * ```
   */
  async *iterateResources(
    options: DiscoveryListOptions = {}
  ): AsyncGenerator<DiscoveryResource, void, undefined> {
    const pageSize = options.limit ?? 100;
    let offset = options.offset ?? 0;

    for (;;) {
      const page = await this.listResources({
        ...options,
        limit: pageSize,
        offset,
      });
      if (page.items.length === 0) return;

      for (const item of page.items) yield item;

      offset += page.items.length;
      if (offset >= page.pagination.total) return;
    }
  }

  /**
   * Look up a single resource by its URL.
   *
   * The registry keys on URL and has no by-id lookup, so this searches and
   * then matches exactly. The needle is the URL's first {@link MAX_SEARCH_LEN}
   * characters (or `maxSearchLen`, if lower), which every facilitator accepts.
   *
   * @param resourceUrl - Exact URL of the resource
   * @returns The resource, or null when it is not registered
   */
  async getResourceByUrl(
    resourceUrl: string
  ): Promise<DiscoveryResource | null> {
    const page = await this.listResources({
      q: firstChars(resourceUrl, Math.min(MAX_SEARCH_LEN, this.maxSearchLen)),
      limit: 100,
      health: 'any',
    });
    return page.items.find((item) => item.url === resourceUrl) ?? null;
  }

  /**
   * Register a paid resource in the discovery registry.
   *
   * Registration is open and rate limited. A URL that is already in the
   * catalog is answered with a 409 (this method throws `Bazaar API error:
   * 409 - ...`) and its record stays as it was: the facilitator serves no
   * public route that updates one (the 409's hint names a `PUT` it does not
   * serve).
   *
   * Pass `extensions: bazaarExtension({...})` to declare how the endpoint is
   * called: without it the listing says `hasInputSchema: false`. It only
   * counts on a URL's first registration: a URL already listed without it
   * does not gain it by registering again. Without `extensions` the body is
   * exactly what it was before the option existed.
   *
   * @param options - Resource details
   * @returns The registry's acknowledgement
   * @throws Error before the request when `extensions` is not a plain object,
   *   or is bigger or deeper than the facilitator keeps
   */
  async registerResource(
    options: DiscoveryRegisterOptions
  ): Promise<Record<string, unknown>> {
    const extensions =
      options.extensions != null ? extensionsParam(options.extensions) : undefined;
    const payload: Record<string, unknown> = {
      url: options.url,
      type: options.type || 'http',
      description: options.description || '',
    };
    if (options.accepts) payload.accepts = options.accepts;
    if (options.metadata) payload.metadata = options.metadata;
    if (extensions !== undefined) payload.extensions = extensions;

    return this.request<Record<string, unknown>>('/discovery/register', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    });
  }

  /**
   * Aggregate catalog metrics (60s cached server-side).
   *
   * @returns Counts by source, facilitator, network, tier and liveness
   */
  async getStats(): Promise<DiscoveryStats> {
    return this.request<DiscoveryStats>('/discovery/stats');
  }

  /**
   * Check that the facilitator serving the registry is up.
   *
   * @returns True when the facilitator answers its health check
   */
  async healthCheck(): Promise<boolean> {
    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), this.timeout);
    try {
      const response = await stackKeyFetch(this, `${this.baseUrl}/health`, {
        method: 'GET',
        signal: controller.signal,
      });
      return response.ok;
    } catch {
      return false;
    } finally {
      clearTimeout(timeoutId);
    }
  }

  /**
   * @deprecated Renamed to {@link listResources}, which returns the registry's
   * real `{ items, pagination }` envelope. The old `discover()` returned a
   * `{ resources, page, totalPages }` shape that no endpoint ever served.
   */
  async discover(options: DiscoveryListOptions = {}): Promise<DiscoveryResponse> {
    return this.listResources(options);
  }
}

/**
 * @deprecated Use {@link DiscoveryResource}. The old shape (`id`, `name`,
 * `pricePerRequest`, `isActive`, ISO `createdAt`) described an API that was
 * never deployed.
 */
export type BazaarResource = DiscoveryResource;

/** @deprecated Use {@link DiscoveryResponse}. */
export type BazaarDiscoverResponse = DiscoveryResponse;

/** @deprecated Use {@link DiscoveryListOptions}. */
export type BazaarDiscoverOptions = DiscoveryListOptions;

/** @deprecated Use {@link DiscoveryRegisterOptions}. */
export type BazaarRegisterOptions = DiscoveryRegisterOptions;

// ============================================================================
// BAZAAR EXTENSION (seller side)
// ============================================================================
//
// The `bazaar` entry of a v2 challenge's `extensions`, as the x402 spec defines
// it: specs/extensions/bazaar.md in coinbase/x402 (main @ dd927a26, 2026-04-21),
// https://github.com/coinbase/x402/blob/main/specs/extensions/bazaar.md
//
// `info.input` says how to call the endpoint, `info.output` what it answers,
// and `schema` is a JSON Schema (draft 2020-12) that `info` must validate
// against: a facilitator validates before cataloging. `info.input.method` and
// `info.input.body` are what a facilitator needs to probe a POST endpoint with
// a POST instead of a GET.

/** Methods whose input travels in the query string (spec: QueryDiscoveryInfo). */
export const BAZAAR_QUERY_METHODS = ['GET', 'HEAD', 'DELETE'] as const;

/** Methods whose input travels in a request body (spec: BodyDiscoveryInfo). */
export const BAZAAR_BODY_METHODS = ['POST', 'PUT', 'PATCH'] as const;

/** Encodings of a request body that the spec names. */
export const BAZAAR_BODY_TYPES = ['json', 'form-data', 'text'] as const;

export type BazaarQueryMethod = (typeof BAZAAR_QUERY_METHODS)[number];
export type BazaarBodyMethod = (typeof BAZAAR_BODY_METHODS)[number];
export type BazaarBodyType = (typeof BAZAAR_BODY_TYPES)[number];

/** What the endpoint answers, for `info.output`. */
export interface BazaarOutput {
  /** Response content type, e.g. `json` or `text` (default: `json`) */
  type?: string;
  /** Additional format information */
  format?: string;
  /** A representative successful response */
  example?: unknown;
  /** JSON Schema of the response, which `example` must satisfy */
  schema?: Record<string, unknown>;
}

interface BazaarInputCommon {
  /** Example query parameters, as `info.input.queryParams` */
  queryParams?: Record<string, unknown>;
  /** JSON Schema of the query parameters (default: any object) */
  queryParamsSchema?: Record<string, unknown>;
  /** Example custom headers, as `info.input.headers` */
  headers?: Record<string, string>;
  /** What the endpoint answers */
  output?: BazaarOutput;
}

/** An endpoint whose input travels in the query string. */
export interface BazaarQueryEndpoint extends BazaarInputCommon {
  /** GET, HEAD or DELETE */
  method: BazaarQueryMethod;
  body?: never;
  bodyType?: never;
  bodySchema?: never;
}

/** An endpoint whose input travels in a request body. */
export interface BazaarBodyEndpoint extends BazaarInputCommon {
  /** POST, PUT or PATCH */
  method: BazaarBodyMethod;
  /**
   * Example request body (required by the spec). An object for `json` and
   * `form-data`, a string for `text`. A facilitator probing the endpoint may
   * send it, unpaid, to read the 402: pass `{}` if the endpoint needs nothing.
   */
  body: Record<string, unknown> | string;
  /** Encoding of the body (default: `json`) */
  bodyType?: BazaarBodyType;
  /** JSON Schema of the body, which `body` must satisfy (default: any object, or any string for `text`) */
  bodySchema?: Record<string, unknown>;
}

/** Options for {@link bazaarExtension}: the method decides which shape applies. */
export type BazaarExtensionOptions = BazaarQueryEndpoint | BazaarBodyEndpoint;

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return isObject(value) && !Array.isArray(value);
}

function bazaarFail(message: string): never {
  throw new Error(`bazaarExtension: ${message}`);
}

/**
 * Build the `bazaar` extension for an x402 v2 402 response.
 *
 * Declares how the endpoint is called (`info.input`: method, query parameters,
 * body), what it answers (`info.output`), and the JSON Schema that validates
 * both. With it a facilitator can catalog the endpoint and probe it with its
 * own method (a POST endpoint with a POST and the example body), and an agent
 * can call it straight from the challenge.
 *
 * Pass the result as `extensions` to {@link create402Response} and to
 * {@link BazaarClient.registerResource}, or merge its `bazaar` key into an
 * `extensions` object you build.
 *
 * Spec: https://github.com/coinbase/x402/blob/main/specs/extensions/bazaar.md
 *
 * @throws Error when the method is not one the spec names, when a POST, PUT
 *   or PATCH has no `body`, when a GET, HEAD or DELETE has one, or when the
 *   body does not match its `bodyType`.
 *
 * @example
 * ```ts
 * // POST endpoint with a JSON body
 * const { body } = create402Response(
 *   { amount: '0.05', recipient: '0x...', resource: 'https://api.example.com/search',
 *     chainName: 'base', x402Version: 2 },
 *   {
 *     extensions: bazaarExtension({
 *       method: 'POST',
 *       body: { query: 'example' },
 *       bodySchema: {
 *         type: 'object',
 *         properties: { query: { type: 'string' } },
 *         required: ['query'],
 *       },
 *       output: { example: { results: [] } },
 *     }),
 *   }
 * );
 *
 * // GET endpoint with query parameters
 * bazaarExtension({ method: 'GET', queryParams: { city: 'Bogota' }, output: { example: { temp: 18 } } });
 * ```
 */
export function bazaarExtension(options: BazaarExtensionOptions): {
  bazaar: { info: Record<string, unknown>; schema: Record<string, unknown> };
} {
  if (!isPlainObject(options)) bazaarFail('options must be an object');

  const method =
    typeof options.method === 'string' ? options.method.trim().toUpperCase() : '';
  const isQuery = (BAZAAR_QUERY_METHODS as readonly string[]).includes(method);
  const isBody = (BAZAAR_BODY_METHODS as readonly string[]).includes(method);
  if (!isQuery && !isBody) {
    bazaarFail(
      `method must be one of ${[...BAZAAR_QUERY_METHODS, ...BAZAAR_BODY_METHODS].join(', ')}, got ${JSON.stringify(options.method)}`
    );
  }

  const { queryParams, queryParamsSchema, headers, output } = options;
  if (queryParams !== undefined && !isPlainObject(queryParams)) {
    bazaarFail('queryParams must be an object');
  }
  if (queryParamsSchema !== undefined && !isPlainObject(queryParamsSchema)) {
    bazaarFail('queryParamsSchema must be an object (a JSON Schema)');
  }
  if (
    headers !== undefined &&
    (!isPlainObject(headers) || Object.values(headers).some((v) => typeof v !== 'string'))
  ) {
    bazaarFail('headers must be an object of strings');
  }

  const input: Record<string, unknown> = { type: 'http', method };
  const inputSchemaProps: Record<string, unknown> = {
    type: { type: 'string', const: 'http' },
    method: {
      type: 'string',
      enum: [...(isBody ? BAZAAR_BODY_METHODS : BAZAAR_QUERY_METHODS)],
    },
  };

  if (isBody) {
    const { body, bodySchema } = options as BazaarBodyEndpoint;
    const bodyType = (options as BazaarBodyEndpoint).bodyType ?? 'json';
    if (!(BAZAAR_BODY_TYPES as readonly string[]).includes(bodyType)) {
      bazaarFail(
        `bodyType must be one of ${BAZAAR_BODY_TYPES.join(', ')}, got ${JSON.stringify(bodyType)}`
      );
    }
    if (body === undefined || body === null) {
      bazaarFail(
        `${method} needs body, the example request body (pass {} if the endpoint takes none)`
      );
    }
    if (bodyType === 'text' ? typeof body !== 'string' : !isPlainObject(body)) {
      bazaarFail(
        bodyType === 'text'
          ? 'body must be a string when bodyType is text'
          : `body must be an object when bodyType is ${bodyType}`
      );
    }
    if (bodySchema !== undefined && !isPlainObject(bodySchema)) {
      bazaarFail('bodySchema must be an object (a JSON Schema)');
    }
    input.bodyType = bodyType;
    input.body = body;
    inputSchemaProps.bodyType = { type: 'string', enum: [...BAZAAR_BODY_TYPES] };
    inputSchemaProps.body =
      bodySchema ?? { type: bodyType === 'text' ? 'string' : 'object' };
  } else {
    const rest = options as Partial<BazaarBodyEndpoint>;
    if (rest.body !== undefined || rest.bodyType !== undefined || rest.bodySchema !== undefined) {
      bazaarFail(
        `${method} takes its input in the query string: use queryParams, or POST, PUT or PATCH for a body`
      );
    }
  }

  if (queryParams !== undefined) input.queryParams = queryParams;
  if (headers !== undefined) input.headers = headers;
  inputSchemaProps.queryParams = queryParamsSchema ?? { type: 'object' };
  inputSchemaProps.headers = {
    type: 'object',
    additionalProperties: { type: 'string' },
  };

  const info: Record<string, unknown> = { input };
  const schemaProps: Record<string, unknown> = {
    input: {
      type: 'object',
      properties: inputSchemaProps,
      required: isBody ? ['type', 'method', 'bodyType', 'body'] : ['type', 'method'],
      additionalProperties: false,
    },
  };

  if (output !== undefined) {
    if (!isPlainObject(output)) bazaarFail('output must be an object');
    if (output.type !== undefined && (typeof output.type !== 'string' || output.type === '')) {
      bazaarFail('output.type must be a non-empty string such as json or text');
    }
    if (output.format !== undefined && typeof output.format !== 'string') {
      bazaarFail('output.format must be a string');
    }
    if (output.schema !== undefined && !isPlainObject(output.schema)) {
      bazaarFail('output.schema must be an object (a JSON Schema)');
    }
    info.output = {
      type: output.type ?? 'json',
      ...(output.format !== undefined ? { format: output.format } : {}),
      ...(output.example !== undefined ? { example: output.example } : {}),
    };
    schemaProps.output = {
      type: 'object',
      properties: {
        type: { type: 'string' },
        format: { type: 'string' },
        example: output.schema ?? {},
      },
      required: ['type'],
    };
  }

  return {
    bazaar: {
      info,
      schema: {
        $schema: 'https://json-schema.org/draft/2020-12/schema',
        type: 'object',
        properties: schemaProps,
        required: ['input'],
      },
    },
  };
}

// ============================================================================
// ESCROW & REFUND EXTENSION
// ============================================================================

/**
 * Escrow payment status
 */
export type EscrowStatus =
  | 'pending'        // Payment initiated, awaiting confirmation
  | 'held'           // Funds held in escrow
  | 'released'       // Funds released to recipient
  | 'refunded'       // Funds returned to payer
  | 'disputed'       // Dispute in progress
  | 'expired';       // Escrow expired without resolution

/**
 * Refund request status
 */
export type RefundStatus =
  | 'pending'        // Refund requested, awaiting processing
  | 'approved'       // Refund approved
  | 'rejected'       // Refund rejected
  | 'processed'      // Refund completed on-chain
  | 'disputed';      // Under dispute review

/**
 * Dispute resolution outcome
 */
export type DisputeOutcome =
  | 'pending'        // Dispute under review
  | 'payer_wins'     // Payer gets refund
  | 'recipient_wins' // Recipient keeps funds
  | 'split';         // Funds split between parties

/**
 * Escrow payment record
 */
export interface EscrowPayment {
  /** Unique escrow ID */
  id: string;
  /** Original payment header (base64 encoded) */
  paymentHeader: string;
  /** Current status */
  status: EscrowStatus;
  /** Network where payment was made */
  network: string;
  /** Payer address */
  payer: string;
  /** Recipient address */
  recipient: string;
  /** Amount in atomic units */
  amount: string;
  /** Token/asset contract */
  asset: string;
  /** Resource URL being paid for */
  resource: string;
  /** Escrow expiration timestamp (ISO) */
  expiresAt: string;
  /** Release conditions (optional) */
  releaseConditions?: {
    /** Minimum time before release (seconds) */
    minHoldTime?: number;
    /** Required confirmations */
    confirmations?: number;
    /** Custom condition metadata */
    custom?: unknown;
  };
  /** Transaction hash if released/refunded */
  transactionHash?: string;
  /** Creation timestamp (ISO) */
  createdAt: string;
  /** Last update timestamp (ISO) */
  updatedAt: string;
}

/**
 * Refund request record
 */
export interface RefundRequest {
  /** Unique refund request ID */
  id: string;
  /** Related escrow ID */
  escrowId: string;
  /** Current status */
  status: RefundStatus;
  /** Reason for refund request */
  reason: string;
  /** Additional evidence/details */
  evidence?: string;
  /** Amount requested (may be partial) */
  amountRequested: string;
  /** Amount approved (if any) */
  amountApproved?: string;
  /** Requester (payer) address */
  requester: string;
  /** Transaction hash if processed */
  transactionHash?: string;
  /** Response from recipient/facilitator */
  response?: {
    status: 'approved' | 'rejected';
    reason?: string;
    respondedAt: string;
  };
  /** Creation timestamp (ISO) */
  createdAt: string;
  /** Last update timestamp (ISO) */
  updatedAt: string;
}

/**
 * Dispute record
 */
export interface Dispute {
  /** Unique dispute ID */
  id: string;
  /** Related escrow ID */
  escrowId: string;
  /** Related refund request ID (if any) */
  refundRequestId?: string;
  /** Dispute outcome */
  outcome: DisputeOutcome;
  /** Initiator (payer or recipient) */
  initiator: 'payer' | 'recipient';
  /** Reason for dispute */
  reason: string;
  /** Evidence from payer */
  payerEvidence?: string;
  /** Evidence from recipient */
  recipientEvidence?: string;
  /** Arbitration notes */
  arbitrationNotes?: string;
  /** Amount resolved to payer */
  payerAmount?: string;
  /** Amount resolved to recipient */
  recipientAmount?: string;
  /** Transaction hash(es) for resolution */
  transactionHashes?: string[];
  /** Creation timestamp (ISO) */
  createdAt: string;
  /** Resolution timestamp (ISO) */
  resolvedAt?: string;
}

/**
 * Options for creating an escrow payment
 */
export interface CreateEscrowOptions {
  /** Payment header (from client SDK) */
  paymentHeader: string;
  /** Payment requirements */
  requirements: PaymentRequirements;
  /** Escrow duration in seconds (default: 86400 = 24h) */
  escrowDuration?: number;
  /** Release conditions */
  releaseConditions?: {
    minHoldTime?: number;
    confirmations?: number;
    custom?: unknown;
  };
}

/**
 * Options for requesting a refund
 */
export interface RequestRefundOptions {
  /** Escrow ID to refund */
  escrowId: string;
  /** Reason for refund */
  reason: string;
  /** Amount to refund (full amount if not specified) */
  amount?: string;
  /** Supporting evidence */
  evidence?: string;
}

/**
 * Options for the EscrowClient
 */
/**
 * Options for the EscrowClient. `stackKey` / `stackKeyHosts`: see
 * {@link StackKeyOptions}; the key goes on every call. The default base URL,
 * `escrow.ultravioletadao.xyz`, is not a house facilitator: it receives the
 * key only when listed in `stackKeyHosts`.
 */
export interface EscrowClientOptions extends StackKeyOptions {
  /** Base URL of the Escrow API (default: https://escrow.ultravioletadao.xyz) */
  baseUrl?: string;
  /** API key for authenticated operations */
  apiKey?: string;
  /** Request timeout in milliseconds (default: 30000) */
  timeout?: number;
}

/**
 * Client for x402 Escrow & Refund operations
 *
 * The Escrow system holds payments until service is verified,
 * enabling refunds and dispute resolution.
 *
 * @example
 * ```ts
 * // Create escrow payment (backend)
 * const escrow = new EscrowClient();
 * const escrowPayment = await escrow.createEscrow({
 *   paymentHeader: req.headers['x-payment'],
 *   requirements: paymentRequirements,
 *   escrowDuration: 86400, // 24 hours
 * });
 *
 * // After service is provided, release the escrow
 * await escrow.release(escrowPayment.id);
 *
 * // If service not provided, payer can request refund
 * await escrow.requestRefund({
 *   escrowId: escrowPayment.id,
 *   reason: 'Service not delivered within expected timeframe',
 * });
 * ```
 */
export class EscrowClient {
  private readonly baseUrl: string;
  private readonly apiKey?: string;
  private readonly timeout: number;

  constructor(options: EscrowClientOptions = {}) {
    this.baseUrl = options.baseUrl || 'https://escrow.ultravioletadao.xyz';
    this.apiKey = options.apiKey;
    this.timeout = options.timeout || 30000;
    bindStackKey(this, options);
  }

  private getHeaders(authenticated: boolean = false): Record<string, string> {
    const headers: Record<string, string> = {
      'Content-Type': 'application/json',
      'Accept': 'application/json',
    };
    if (authenticated && this.apiKey) {
      headers['Authorization'] = `Bearer ${this.apiKey}`;
    }
    return headers;
  }

  /**
   * Create an escrow payment
   *
   * Holds the payment in escrow until released or refunded.
   *
   * @param options - Escrow creation options
   * @returns Created escrow payment
   */
  async createEscrow(options: CreateEscrowOptions): Promise<EscrowPayment> {
    const url = `${this.baseUrl}/escrow`;

    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), this.timeout);

    try {
      const response = await stackKeyFetch(this, url, {
        method: 'POST',
        headers: this.getHeaders(true),
        body: JSON.stringify({
          paymentHeader: options.paymentHeader,
          paymentRequirements: options.requirements,
          escrowDuration: options.escrowDuration || 86400,
          releaseConditions: options.releaseConditions,
        }),
        signal: controller.signal,
      });

      clearTimeout(timeoutId);

      if (!response.ok) {
        const errorText = await response.text();
        throw new Error(`Escrow API error: ${response.status} - ${errorText}`);
      }

      return await response.json();
    } catch (error) {
      clearTimeout(timeoutId);
      throw error;
    }
  }

  /**
   * Get escrow payment by ID
   *
   * @param escrowId - Escrow payment ID
   * @returns Escrow payment details
   */
  async getEscrow(escrowId: string): Promise<EscrowPayment> {
    const url = `${this.baseUrl}/escrow/${encodeURIComponent(escrowId)}`;

    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), this.timeout);

    try {
      const response = await stackKeyFetch(this, url, {
        method: 'GET',
        headers: this.getHeaders(),
        signal: controller.signal,
      });

      clearTimeout(timeoutId);

      if (!response.ok) {
        const errorText = await response.text();
        throw new Error(`Escrow API error: ${response.status} - ${errorText}`);
      }

      return await response.json();
    } catch (error) {
      clearTimeout(timeoutId);
      throw error;
    }
  }

  /**
   * Release escrow funds to recipient
   *
   * Call this after service has been successfully provided.
   *
   * @param escrowId - Escrow payment ID
   * @returns Updated escrow payment with transaction hash
   */
  async release(escrowId: string): Promise<EscrowPayment> {
    const url = `${this.baseUrl}/escrow/${encodeURIComponent(escrowId)}/release`;

    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), this.timeout);

    try {
      const response = await stackKeyFetch(this, url, {
        method: 'POST',
        headers: this.getHeaders(true),
        signal: controller.signal,
      });

      clearTimeout(timeoutId);

      if (!response.ok) {
        const errorText = await response.text();
        throw new Error(`Escrow API error: ${response.status} - ${errorText}`);
      }

      return await response.json();
    } catch (error) {
      clearTimeout(timeoutId);
      throw error;
    }
  }

  /**
   * Request a refund for an escrow payment
   *
   * Initiates a refund request that must be approved.
   *
   * @param options - Refund request options
   * @returns Created refund request
   */
  async requestRefund(options: RequestRefundOptions): Promise<RefundRequest> {
    const url = `${this.baseUrl}/escrow/${encodeURIComponent(options.escrowId)}/refund`;

    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), this.timeout);

    try {
      const response = await stackKeyFetch(this, url, {
        method: 'POST',
        headers: this.getHeaders(true),
        body: JSON.stringify({
          reason: options.reason,
          amount: options.amount,
          evidence: options.evidence,
        }),
        signal: controller.signal,
      });

      clearTimeout(timeoutId);

      if (!response.ok) {
        const errorText = await response.text();
        throw new Error(`Escrow API error: ${response.status} - ${errorText}`);
      }

      return await response.json();
    } catch (error) {
      clearTimeout(timeoutId);
      throw error;
    }
  }

  /**
   * Approve a refund request (for recipients)
   *
   * @param refundId - Refund request ID
   * @param amount - Amount to approve (may be less than requested)
   * @returns Updated refund request
   */
  async approveRefund(refundId: string, amount?: string): Promise<RefundRequest> {
    const url = `${this.baseUrl}/refund/${encodeURIComponent(refundId)}/approve`;

    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), this.timeout);

    try {
      const response = await stackKeyFetch(this, url, {
        method: 'POST',
        headers: this.getHeaders(true),
        body: JSON.stringify({ amount }),
        signal: controller.signal,
      });

      clearTimeout(timeoutId);

      if (!response.ok) {
        const errorText = await response.text();
        throw new Error(`Escrow API error: ${response.status} - ${errorText}`);
      }

      return await response.json();
    } catch (error) {
      clearTimeout(timeoutId);
      throw error;
    }
  }

  /**
   * Reject a refund request (for recipients)
   *
   * @param refundId - Refund request ID
   * @param reason - Reason for rejection
   * @returns Updated refund request
   */
  async rejectRefund(refundId: string, reason: string): Promise<RefundRequest> {
    const url = `${this.baseUrl}/refund/${encodeURIComponent(refundId)}/reject`;

    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), this.timeout);

    try {
      const response = await stackKeyFetch(this, url, {
        method: 'POST',
        headers: this.getHeaders(true),
        body: JSON.stringify({ reason }),
        signal: controller.signal,
      });

      clearTimeout(timeoutId);

      if (!response.ok) {
        const errorText = await response.text();
        throw new Error(`Escrow API error: ${response.status} - ${errorText}`);
      }

      return await response.json();
    } catch (error) {
      clearTimeout(timeoutId);
      throw error;
    }
  }

  /**
   * Get refund request by ID
   *
   * @param refundId - Refund request ID
   * @returns Refund request details
   */
  async getRefund(refundId: string): Promise<RefundRequest> {
    const url = `${this.baseUrl}/refund/${encodeURIComponent(refundId)}`;

    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), this.timeout);

    try {
      const response = await stackKeyFetch(this, url, {
        method: 'GET',
        headers: this.getHeaders(),
        signal: controller.signal,
      });

      clearTimeout(timeoutId);

      if (!response.ok) {
        const errorText = await response.text();
        throw new Error(`Escrow API error: ${response.status} - ${errorText}`);
      }

      return await response.json();
    } catch (error) {
      clearTimeout(timeoutId);
      throw error;
    }
  }

  /**
   * Open a dispute for an escrow payment
   *
   * Initiates arbitration when payer and recipient disagree.
   *
   * @param escrowId - Escrow payment ID
   * @param reason - Reason for dispute
   * @param evidence - Supporting evidence
   * @returns Created dispute
   */
  async openDispute(
    escrowId: string,
    reason: string,
    evidence?: string
  ): Promise<Dispute> {
    const url = `${this.baseUrl}/escrow/${encodeURIComponent(escrowId)}/dispute`;

    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), this.timeout);

    try {
      const response = await stackKeyFetch(this, url, {
        method: 'POST',
        headers: this.getHeaders(true),
        body: JSON.stringify({ reason, evidence }),
        signal: controller.signal,
      });

      clearTimeout(timeoutId);

      if (!response.ok) {
        const errorText = await response.text();
        throw new Error(`Escrow API error: ${response.status} - ${errorText}`);
      }

      return await response.json();
    } catch (error) {
      clearTimeout(timeoutId);
      throw error;
    }
  }

  /**
   * Submit evidence to a dispute
   *
   * @param disputeId - Dispute ID
   * @param evidence - Evidence to submit
   * @returns Updated dispute
   */
  async submitEvidence(disputeId: string, evidence: string): Promise<Dispute> {
    const url = `${this.baseUrl}/dispute/${encodeURIComponent(disputeId)}/evidence`;

    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), this.timeout);

    try {
      const response = await stackKeyFetch(this, url, {
        method: 'POST',
        headers: this.getHeaders(true),
        body: JSON.stringify({ evidence }),
        signal: controller.signal,
      });

      clearTimeout(timeoutId);

      if (!response.ok) {
        const errorText = await response.text();
        throw new Error(`Escrow API error: ${response.status} - ${errorText}`);
      }

      return await response.json();
    } catch (error) {
      clearTimeout(timeoutId);
      throw error;
    }
  }

  /**
   * Get dispute by ID
   *
   * @param disputeId - Dispute ID
   * @returns Dispute details
   */
  async getDispute(disputeId: string): Promise<Dispute> {
    const url = `${this.baseUrl}/dispute/${encodeURIComponent(disputeId)}`;

    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), this.timeout);

    try {
      const response = await stackKeyFetch(this, url, {
        method: 'GET',
        headers: this.getHeaders(),
        signal: controller.signal,
      });

      clearTimeout(timeoutId);

      if (!response.ok) {
        const errorText = await response.text();
        throw new Error(`Escrow API error: ${response.status} - ${errorText}`);
      }

      return await response.json();
    } catch (error) {
      clearTimeout(timeoutId);
      throw error;
    }
  }

  /**
   * List escrow payments (with filters)
   *
   * @param options - Filter and pagination options
   * @returns Paginated list of escrow payments
   */
  async listEscrows(options: {
    status?: EscrowStatus;
    payer?: string;
    recipient?: string;
    page?: number;
    limit?: number;
  } = {}): Promise<{
    escrows: EscrowPayment[];
    total: number;
    page: number;
    limit: number;
    hasMore: boolean;
  }> {
    const params = new URLSearchParams();
    if (options.status) params.set('status', options.status);
    if (options.payer) params.set('payer', options.payer);
    if (options.recipient) params.set('recipient', options.recipient);
    if (options.page) params.set('page', options.page.toString());
    if (options.limit) params.set('limit', options.limit.toString());

    const url = `${this.baseUrl}/escrow${params.toString() ? `?${params}` : ''}`;

    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), this.timeout);

    try {
      const response = await stackKeyFetch(this, url, {
        method: 'GET',
        headers: this.getHeaders(true),
        signal: controller.signal,
      });

      clearTimeout(timeoutId);

      if (!response.ok) {
        const errorText = await response.text();
        throw new Error(`Escrow API error: ${response.status} - ${errorText}`);
      }

      return await response.json();
    } catch (error) {
      clearTimeout(timeoutId);
      throw error;
    }
  }

  /**
   * Query on-chain escrow state from the facilitator
   *
   * Calls POST /escrow/state to read current escrow state without settlement.
   *
   * @param options - Escrow state query parameters
   * @returns On-chain escrow state (status, balance, timestamps)
   *
   * @example
   * ```ts
   * const state = await escrow.getEscrowState({
   *   network: 'base-mainnet',
   *   payer: '0xPayer...',
   *   recipient: '0xRecipient...',
   *   nonce: '0x1234...',
   * });
   * console.log(`Status: ${state.status}`);
   * ```
   */
  async getEscrowState(options: {
    network: string;
    payer: string;
    recipient: string;
    nonce: string;
  }): Promise<Record<string, unknown>> {
    const url = `${this.baseUrl}/escrow/state`;

    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), this.timeout);

    try {
      const response = await stackKeyFetch(this, url, {
        method: 'POST',
        headers: this.getHeaders(),
        body: JSON.stringify(options),
        signal: controller.signal,
      });

      clearTimeout(timeoutId);

      if (!response.ok) {
        const errorText = await response.text();
        throw new Error(`Escrow API error: ${response.status} - ${errorText}`);
      }

      return await response.json();
    } catch (error) {
      clearTimeout(timeoutId);
      throw error;
    }
  }

  /**
   * Check Escrow API health
   *
   * @returns True if healthy
   */
  async healthCheck(): Promise<boolean> {
    try {
      const response = await stackKeyFetch(this, `${this.baseUrl}/health`, {
        method: 'GET',
      });
      return response.ok;
    } catch {
      return false;
    }
  }
}

// ============================================================================
// ESCROW HELPER FUNCTIONS
// ============================================================================

/**
 * Check if an escrow can be released
 *
 * @param escrow - Escrow payment to check
 * @returns True if the escrow can be released
 */
export function canReleaseEscrow(escrow: EscrowPayment): boolean {
  if (escrow.status !== 'held') {
    return false;
  }

  // Check expiration
  if (new Date(escrow.expiresAt) < new Date()) {
    return false;
  }

  // Check minimum hold time if specified
  if (escrow.releaseConditions?.minHoldTime) {
    const createdAt = new Date(escrow.createdAt);
    const minReleaseTime = new Date(
      createdAt.getTime() + escrow.releaseConditions.minHoldTime * 1000
    );
    if (new Date() < minReleaseTime) {
      return false;
    }
  }

  return true;
}

/**
 * Check if an escrow can be refunded
 *
 * @param escrow - Escrow payment to check
 * @returns True if the escrow can be refunded
 */
export function canRefundEscrow(escrow: EscrowPayment): boolean {
  // Can only refund held or pending escrows
  return escrow.status === 'held' || escrow.status === 'pending';
}

/**
 * Check if an escrow is expired
 *
 * @param escrow - Escrow payment to check
 * @returns True if the escrow is expired
 */
export function isEscrowExpired(escrow: EscrowPayment): boolean {
  return new Date(escrow.expiresAt) < new Date();
}

/**
 * Calculate time remaining until escrow expires
 *
 * @param escrow - Escrow payment to check
 * @returns Milliseconds until expiration (negative if expired)
 */
export function escrowTimeRemaining(escrow: EscrowPayment): number {
  return new Date(escrow.expiresAt).getTime() - Date.now();
}

// ============================================================================
// ERC-8004 TRUSTLESS AGENTS
// ============================================================================

/**
 * ERC-8004 extension identifier
 */
export const ERC8004_EXTENSION_ID = '8004-reputation';

/**
 * Agent ID type: EVM uses sequential uint256 (number), Solana uses base58 pubkey (string)
 */
export type AgentId = number | string;

/**
 * ERC-8004 contract addresses per network
 */
// Mainnet addresses (CREATE2 deterministic - same on all mainnets)
const MAINNET_IDENTITY = '0x8004A169FB4a3325136EB29fA0ceB6D2e539a432';
const MAINNET_REPUTATION = '0x8004BAa17C55a88189AE136b182e5fdA19dE9b63';
// Deployed after the identity/reputation pair, which is why it was missing here.
// Verified on twelve EVM mainnets (Robinhood on 2026-11-04); SKALE Base has
// no code at this address and is the one mainnet that legitimately has no
// validation registry.
const MAINNET_VALIDATION = '0x8004Cc8439f36fd5F9F049D9fF86523Df6dAAB58';

// Testnet addresses (same on all testnets)
const TESTNET_IDENTITY = '0x8004A818BFB912233c491871b3d84c89A494BD9e';
const TESTNET_REPUTATION = '0x8004B663056A597Dffe9eCcC1965A193B7388713';
const TESTNET_VALIDATION = '0x8004Cb1BF31DAf7788923b405b754f57acEB4272';

// Solana program IDs (QuantuLabs 8004-solana)
const SOLANA_AGENT_REGISTRY = '8oo4dC4JvBLwy5tGgiH3WwK4B9PWxL9Z4XjA2jzkQMbQ';
const SOLANA_ATOM_ENGINE = 'AToMw53aiPQ8j7iHVb4fGt6nzUNxUhcPc3tbPBZuzVVb';

/**
 * ERC-8004 contract addresses per network (25 networks: 23 EVM + 2 Solana)
 */
export const ERC8004_CONTRACTS: Record<string, {
  identityRegistry?: string;
  reputationRegistry?: string;
  validationRegistry?: string;
  agentRegistryProgram?: string;
  atomEngineProgram?: string;
}> = {
  // Mainnets (13)
  ethereum: {
    identityRegistry: MAINNET_IDENTITY,
    reputationRegistry: MAINNET_REPUTATION,
    validationRegistry: MAINNET_VALIDATION,
  },
  base: {
    identityRegistry: MAINNET_IDENTITY,
    reputationRegistry: MAINNET_REPUTATION,
    validationRegistry: MAINNET_VALIDATION,
  },
  polygon: {
    identityRegistry: MAINNET_IDENTITY,
    reputationRegistry: MAINNET_REPUTATION,
    validationRegistry: MAINNET_VALIDATION,
  },
  arbitrum: {
    identityRegistry: MAINNET_IDENTITY,
    reputationRegistry: MAINNET_REPUTATION,
    validationRegistry: MAINNET_VALIDATION,
  },
  optimism: {
    identityRegistry: MAINNET_IDENTITY,
    reputationRegistry: MAINNET_REPUTATION,
    validationRegistry: MAINNET_VALIDATION,
  },
  celo: {
    identityRegistry: MAINNET_IDENTITY,
    reputationRegistry: MAINNET_REPUTATION,
    validationRegistry: MAINNET_VALIDATION,
  },
  bsc: {
    identityRegistry: MAINNET_IDENTITY,
    reputationRegistry: MAINNET_REPUTATION,
    validationRegistry: MAINNET_VALIDATION,
  },
  monad: {
    identityRegistry: MAINNET_IDENTITY,
    reputationRegistry: MAINNET_REPUTATION,
    validationRegistry: MAINNET_VALIDATION,
  },
  avalanche: {
    identityRegistry: MAINNET_IDENTITY,
    reputationRegistry: MAINNET_REPUTATION,
    validationRegistry: MAINNET_VALIDATION,
  },
  scroll: {
    identityRegistry: MAINNET_IDENTITY,
    reputationRegistry: MAINNET_REPUTATION,
    validationRegistry: MAINNET_VALIDATION,
  },
  // SKALE Base is the one mainnet without a validation registry (no code at
  // the canonical address), so leaving it out is correct, not an omission.
  'skale-base': {
    identityRegistry: MAINNET_IDENTITY,
    reputationRegistry: MAINNET_REPUTATION,
  },
  // Arc (Circle, chain 5042). The facilitator names these three in
  // ARC_MAINNET_CONTRACTS (x402-rs 2.37.0+). Read on 2026-09-23 against
  // rpc.mainnet.arc.io: each is a 130-byte EIP-1967 proxy whose implementation
  // is the one Base runs, and getVersion() answers 2.0.0.
  arc: {
    identityRegistry: MAINNET_IDENTITY,
    reputationRegistry: MAINNET_REPUTATION,
    validationRegistry: MAINNET_VALIDATION,
  },
  // Robinhood Chain (4663), singleton registries measured on 2026-11-04.
  robinhood: {
    identityRegistry: MAINNET_IDENTITY,
    reputationRegistry: MAINNET_REPUTATION,
    validationRegistry: MAINNET_VALIDATION,
  },
  // Deprecated alias for 'base' -- kept so existing lookups keep resolving.
  'base-mainnet': {
    identityRegistry: MAINNET_IDENTITY,
    reputationRegistry: MAINNET_REPUTATION,
    validationRegistry: MAINNET_VALIDATION,
  },
  // Testnets (10)
  'ethereum-sepolia': {
    identityRegistry: TESTNET_IDENTITY,
    reputationRegistry: TESTNET_REPUTATION,
    validationRegistry: TESTNET_VALIDATION,
  },
  'base-sepolia': {
    identityRegistry: TESTNET_IDENTITY,
    reputationRegistry: TESTNET_REPUTATION,
    validationRegistry: TESTNET_VALIDATION,
  },
  'polygon-amoy': {
    identityRegistry: TESTNET_IDENTITY,
    reputationRegistry: TESTNET_REPUTATION,
    validationRegistry: TESTNET_VALIDATION,
  },
  'arbitrum-sepolia': {
    identityRegistry: TESTNET_IDENTITY,
    reputationRegistry: TESTNET_REPUTATION,
    validationRegistry: TESTNET_VALIDATION,
  },
  'optimism-sepolia': {
    identityRegistry: TESTNET_IDENTITY,
    reputationRegistry: TESTNET_REPUTATION,
    validationRegistry: TESTNET_VALIDATION,
  },
  'celo-sepolia': {
    identityRegistry: TESTNET_IDENTITY,
    reputationRegistry: TESTNET_REPUTATION,
    validationRegistry: TESTNET_VALIDATION,
  },
  'avalanche-fuji': {
    identityRegistry: TESTNET_IDENTITY,
    reputationRegistry: TESTNET_REPUTATION,
    validationRegistry: TESTNET_VALIDATION,
  },
  'skale-base-sepolia': {
    identityRegistry: TESTNET_IDENTITY,
    reputationRegistry: TESTNET_REPUTATION,
    validationRegistry: TESTNET_VALIDATION,
  },
  // Arc testnet (chain 5042002), ARC_TESTNET_CONTRACTS in the facilitator. Read
  // on 2026-09-23 against rpc.testnet.arc.io and rpc.testnet.arc.network: the
  // proxies Base Sepolia runs, validation registry included. Reads only -- no
  // FeedbackDelegate is deployed here, so it is not in RELAYED_FEEDBACK_NETWORKS.
  'arc-testnet': {
    identityRegistry: TESTNET_IDENTITY,
    reputationRegistry: TESTNET_REPUTATION,
    validationRegistry: TESTNET_VALIDATION,
  },
  // Robinhood testnet (46630), all three registries measured on 2026-11-04.
  'robinhood-testnet': {
    identityRegistry: TESTNET_IDENTITY,
    reputationRegistry: TESTNET_REPUTATION,
    validationRegistry: TESTNET_VALIDATION,
  },
  // Solana (2) - uses QuantuLabs 8004-solana Anchor program + ATOM Engine
  solana: {
    agentRegistryProgram: SOLANA_AGENT_REGISTRY,
    atomEngineProgram: SOLANA_ATOM_ENGINE,
  },
  'solana-devnet': {
    agentRegistryProgram: SOLANA_AGENT_REGISTRY,
    atomEngineProgram: SOLANA_ATOM_ENGINE,
  },
};

// Derive aliases only from registered ERC-8004 networks. Payment support alone
// does not imply an ERC-8004 deployment, and the deprecated Base spelling must
// never replace the canonical name for eip155:8453.
const ERC8004_NETWORK_ALIASES: Record<string, string> = {
  'base-mainnet': 'base',
  ...Object.fromEntries(
    Object.keys(ERC8004_CONTRACTS)
      .filter((network) => network !== 'base-mainnet')
      .map((network) => [chainToCAIP2(network), network])
      .filter(([caip2]) => caip2.startsWith('eip155:')),
  ),
};

/**
 * Return the network name the facilitator actually accepts.
 * Registered EVM CAIP-2 identifiers resolve to the same names as local lookups.
 *
 * `base-mainnet` reads like the canonical spelling and is not: the facilitator
 * answers `400 {"error": "Invalid network: base-mainnet"}`. Every name is passed
 * through here before it reaches a URL or a request body, so callers holding the
 * old spelling keep working instead of being rejected at the edge.
 */
export function wireNetwork(network: string): string {
  return Object.hasOwn(ERC8004_NETWORK_ALIASES, network)
    ? ERC8004_NETWORK_ALIASES[network as keyof typeof ERC8004_NETWORK_ALIASES]
    : network;
}

/**
 * Network type for ERC-8004 operations (25 networks: 23 EVM + 2 Solana)
 *
 * These are the names the facilitator accepts (GET /feedback -> supportedNetworks),
 * plus the exact CAIP-2 spellings of the 23 registered EVM networks.
 * Use isAvailable to check an untyped network name at runtime.
 * 'base-mainnet' is kept only as a
 * deprecated alias: the facilitator rejects it outright (400 "Invalid network"),
 * so anything passed through this module is normalised to 'base' before it
 * reaches the wire. Use 'base'.
 */
export type Erc8004Network =
  // EVM Mainnets
  | 'ethereum' | 'base' | 'polygon' | 'arbitrum' | 'optimism' | 'celo' | 'bsc' | 'monad' | 'avalanche' | 'scroll' | 'skale-base' | 'arc' | 'robinhood'
  // Aliases are rewritten to canonical names for lookups and on the wire
  | 'base-mainnet'
  // Closed literals derived from ERC8004_CONTRACTS via chainToCAIP2.
  // erc8004-aliases.test.ts pins this union to that table; Python snapshots read it.
  | 'eip155:1' | 'eip155:8453' | 'eip155:137' | 'eip155:42161'
  | 'eip155:10' | 'eip155:42220' | 'eip155:56' | 'eip155:143'
  | 'eip155:43114' | 'eip155:534352' | 'eip155:1187947933' | 'eip155:5042'
  | 'eip155:4663' | 'eip155:11155111' | 'eip155:84532' | 'eip155:80002'
  | 'eip155:421614' | 'eip155:11155420' | 'eip155:11142220' | 'eip155:43113'
  | 'eip155:324705682' | 'eip155:5042002' | 'eip155:46630'
  // EVM Testnets
  | 'ethereum-sepolia' | 'base-sepolia' | 'polygon-amoy' | 'arbitrum-sepolia' | 'optimism-sepolia' | 'celo-sepolia' | 'avalanche-fuji' | 'skale-base-sepolia' | 'arc-testnet' | 'robinhood-testnet'
  // Solana (uses QuantuLabs 8004-solana Anchor program + ATOM Engine)
  | 'solana' | 'solana-devnet';

/**
 * Networks where the facilitator serves the RELAYED feedback rail, i.e. where
 * Execution Market has deployed a `FeedbackDelegate` and the facilitator
 * verified it on-chain (code present, and its `REPUTATION_REGISTRY()` reads
 * back that network's registry).
 *
 * Anywhere else `POST /feedback/evm/prepare` answers 400 — and it should. An
 * invented delegate address would send a type-4 transaction to an account with
 * no code behind it, and in the EVM a `.call()` to an address with no code
 * RETURNS SUCCESS. The failure would look exactly like a rating that rated
 * nobody.
 *
 * `avalanche` is absent and is not waiting to join: the C-Chain rejects the
 * transaction type itself (`-32000 transaction type not supported`), so there
 * is nothing to deploy against. Anchor the rating on a chain that supports
 * EIP-7702; the payment stays where it was made.
 *
 * `arc` joined with facilitator 2.38.0: Execution Market deployed the v4
 * delegate `0x955Cc9fB9aB95FC0821ae74197D273dde5dA84f1` there on 2026-09-23
 * (`VERSION()` = 4, `REPUTATION_REGISTRY()` = the mainnet registry), and
 * `prepare` answers 200 for it. `arc-testnet` serves ERC-8004 reads but has
 * no delegate, and `prepare` answers `400 "relayed feedback is not available
 * on arc-testnet"`. Arc mainnet having one is not a reason to assume it.
 */
export const RELAYED_FEEDBACK_NETWORKS: readonly Erc8004Network[] = [
  'base',
  'ethereum',
  'polygon',
  'arbitrum',
  'optimism',
  'celo',
  'bsc',
  'monad',
  'arc',
  'base-sepolia',
] as const;

/**
 * Whether `network` serves the rater-authored feedback rail.
 *
 * Lets a caller route without paying a round trip for a 400. The facilitator
 * re-checks the delegate on-chain on every request regardless — this list is a
 * routing hint, never the authority.
 */
export function supportsRelayedFeedback(network: string): boolean {
  return (RELAYED_FEEDBACK_NETWORKS as readonly string[]).includes(wireNetwork(network));
}

/**
 * Networks where the facilitator serves the rater-authored feedback rail on
 * **Solana**, through `POST /feedback/solana/prepare` + `/submit`.
 *
 * A separate list from {@link RELAYED_FEEDBACK_NETWORKS} on purpose, and the
 * two must never be merged. That one names the chains where Execution Market
 * deployed a `FeedbackDelegate` and the facilitator verified it on-chain; it
 * routes to `/feedback/evm/*`. Adding `solana` to it would send a Solana
 * rating to the EVM route, which answers 400 — and would claim a delegate that
 * does not exist and is not missing.
 *
 * Solana needs no delegate at all: account 0 of the program's `give_feedback`
 * instruction is already declared `[signer, writable] client`, so the rater
 * signs as the author natively and the facilitator only co-signs as fee payer.
 * Nothing is delegated because nothing has to be.
 *
 * Both networks are served by the deployed facilitator (v2.16.0, measured
 * against `GET /supported`).
 */
export const SOLANA_FEEDBACK_NETWORKS: readonly Erc8004Network[] = [
  'solana',
  'solana-devnet',
] as const;

/**
 * Whether `network` serves the rater-authored feedback rail on Solana.
 *
 * A routing hint, never the authority: the facilitator re-resolves the
 * programs and the RPC provider per request and answers
 * `400 "<network> is not a Solana network served by this facilitator"` for
 * anything else.
 */
export function supportsSolanaFeedback(network: string): boolean {
  return (SOLANA_FEEDBACK_NETWORKS as readonly string[]).includes(wireNetwork(network));
}

/**
 * An EIP-7702 authorization, as a wallet produces it.
 *
 * Needed only the first time a rater rates: it points their EOA at the
 * `FeedbackDelegate`. Once delegated, `prepare` answers `delegated: true` and
 * the submission carries no authorization at all.
 */
export interface RelayAuthorizationParams {
  /**
   * Chain the authorization is for.
   *
   * `0` is EIP-7702's wildcard and is valid on EVERY chain — a far broader
   * grant than pinning this one. Send the chain id `prepare` returned.
   */
  chainId: number;
  /**
   * The delegate the account is pointed at. Must be the address `prepare`
   * offered; the facilitator refuses anything else before it pays for a
   * transaction.
   */
  address: string;
  /** The rater account's nonce at the moment the authorization executes */
  nonce: number;
  yParity: number;
  r: string;
  s: string;
}

/**
 * Request body for `POST /feedback/evm/prepare`.
 *
 * `rater` is the address that will appear on-chain as the author, which is the
 * whole point of this rail.
 */
export interface PrepareRelayFeedbackRequest {
  x402Version: 1 | 2;
  network: Erc8004Network;
  feedback: FeedbackParams & { rater: string };
}

/**
 * Response from `POST /feedback/evm/prepare`.
 *
 * Everything the rater has to sign so the CHAIN records them as the author
 * while the facilitator pays the gas.
 */
export interface PrepareRelayFeedbackResponse extends FacilitatorFailureFields {
  success: boolean;
  /** The `FeedbackDelegate` the rater's EOA must be delegated to */
  delegate?: string;
  /** Registry calldata the rater is authorising, hex-encoded */
  data?: string;
  /**
   * The value the rater's signature must recover against.
   *
   * **The EIP-191 envelope is already applied here.** A holder of a raw key
   * signs this directly as a prehash (viem's `sign({ hash })`, ethers'
   * `signingKey.sign`). A WALLET must not be handed this value: `personal_sign`
   * applies the envelope itself, so it gets wrapped twice and recovers an
   * address that is not the rater. Wallets sign {@link signingPayload}.
   */
  digest?: string;
  /**
   * The same hash with the envelope still OFF — what a wallet signs.
   *
   * `keccak256('\x19Ethereum Signed Message:\n32' || signingPayload)` is
   * exactly {@link digest}, so a client can check the two against each other
   * rather than rebuilding the preimage from `data`.
   *
   * Requires facilitator v1.95.0+. Older facilitators omit it; a client that
   * needs it should fail loudly rather than fall back to signing `digest`
   * through a wallet, which produces a well-formed signature that authorises
   * nobody.
   */
  signingPayload?: string;
  /**
   * The full `eth_signTypedData_v4` payload. **v4 delegates only.**
   *
   * Present exactly when the delegate deployed on that chain is v4, which the
   * facilitator reads from the chain per request rather than assuming from a
   * release. **When it is present, sign IT** — the wallet renders the agent, the
   * score, the tags and the deadline as named fields, so the rater sees what
   * they authorise instead of a hex blob.
   *
   * v4 carries no {@link signingPayload} and needs none: `signTypedData` has no
   * envelope to apply twice, which is the entire class of bug that kept the v3
   * rail at zero signatures for days.
   *
   * Requires facilitator v1.96.0+.
   */
  typedData?: Record<string, unknown>;
  /**
   * Unix seconds after which the authorisation is void. Short on purpose:
   * relaying is permissionless, so a signed authorisation is live in the wild
   * until it expires.
   */
  deadline?: number;
  /** Single-use value binding this authorisation. Echo it back on submit */
  nonce?: string;
  /**
   * Whether the account is already delegated. When `false` the submission MUST
   * carry an `authorization`.
   */
  delegated: boolean;
  /** The account nonce to put in the EIP-7702 authorization, when needed */
  accountNonce?: number;
  chainId: number;
  error?: string;
  network: Erc8004Network;
}

/**
 * A v4 `typedData` with an integer the facilitator wrote as a JSON number
 * above 2**53 - 1 is already rounded when `response.json()` hands it over, and
 * a wallet that signs it authorises a different struct. Reported as a failure,
 * like every refusal on this rail, and the document is not passed on.
 */
function refuseInexactRelayTypedData(
  prepared: PrepareRelayFeedbackResponse,
  network: Erc8004Network
): PrepareRelayFeedbackResponse {
  if (prepared?.typedData === undefined) return prepared;
  try {
    assertTypedDataIntegersExact(prepared.typedData, 'typedData');
    return prepared;
  } catch (error) {
    return {
      success: false,
      delegated: false,
      chainId: 0,
      error: error instanceof Error ? error.message : String(error),
      network,
    };
  }
}

/**
 * Request body for `POST /feedback/evm/submit`.
 *
 * The feedback parameters are not redundant with `prepare`: the facilitator
 * rebuilds the registry calldata from them and requires the rater's signature
 * to cover exactly that. It does not relay calldata it was handed.
 */
export interface SubmitRelayFeedbackRequest {
  x402Version: 1 | 2;
  network: Erc8004Network;
  feedback: FeedbackParams & { rater: string };
  /** The deadline `prepare` returned */
  deadline: number;
  /** The single-use nonce `prepare` returned */
  nonce: string;
  /**
   * The rater's signature. It must recover to `rater` over `digest` — so
   * either a raw-key prehash signature over `digest`, or a wallet
   * `personal_sign` over `signingPayload`. Not `personal_sign` over `digest`.
   */
  signature: string;
  /** Required only when `prepare` answered `delegated: false` */
  authorization?: RelayAuthorizationParams;
}

/**
 * Request body for `POST /feedback/solana/prepare`.
 *
 * `rater` is REQUIRED here and is a base58 Solana pubkey — an `0x` address is
 * refused (`400 "rater must be a base58 Solana pubkey on this network"`).
 * `agentId` is the agent's asset pubkey, also base58.
 */
export interface PrepareSolanaFeedbackRequest {
  x402Version: 1 | 2;
  /** One of {@link SOLANA_FEEDBACK_NETWORKS} */
  network: Erc8004Network;
  /**
   * The rating, plus who signs it.
   *
   * **Set `score`.** It is optional on the wire and the ATOM Engine ignores an
   * unscored feedback entirely: the record lands on the agent, the transaction
   * succeeds, and the program reports `had_impact=false` — reputation stays at
   * zero however much unscored feedback accumulates, and it is not retroactive.
   * Omit it only when a deliberately non-scoring record is what you want.
   */
  feedback: FeedbackParams & { rater: string };
}

/**
 * Response from `POST /feedback/solana/prepare`.
 *
 * Carries an UNSIGNED transaction whose `client` account is the rater. Sign it
 * with the rater's key and hand it back to {@link Erc8004Client.submitSolanaFeedback}.
 */
export interface PrepareSolanaFeedbackResponse {
  success: boolean;
  /**
   * base64 of the bincode-serialised unsigned **legacy** transaction — read it
   * with `Transaction.from()`, not `VersionedTransaction`.
   *
   * It expects TWO signatures: the rater's, which you add, and the fee
   * payer's, which `/feedback/solana/submit` adds. Do not re-encode the
   * message or rebuild the instruction — the facilitator rebuilds it from the
   * declared parameters and refuses to co-sign anything that is not
   * byte-for-byte what it offered.
   */
  transaction?: string;
  /** Who must sign as `client`, i.e. who the chain will record as the author */
  rater?: string;
  /** Who pays the fee. Still the facilitator — that is the point */
  feePayer?: string;
  /** The blockhash baked into the message. Submit before it expires */
  blockhash?: string;
  /**
   * Last block height at which this transaction is still valid.
   *
   * Past it the network drops the transaction; nothing is written and nothing
   * is charged. Prepare again rather than resubmitting.
   */
  lastValidBlockHeight?: number;
  error?: string;
  network: Erc8004Network;
}

/**
 * Request body for `POST /feedback/solana/submit`.
 *
 * The feedback parameters are not redundant with `prepare`: the facilitator
 * re-derives the message from them plus the blockhash carried by
 * {@link transaction}, and refuses to co-sign anything that does not match
 * byte for byte. Signing arbitrary blobs would turn the fee-payer keypair into
 * a public signing oracle — one `system_program::transfer` would empty the
 * wallet with the facilitator's signature on it.
 */
export interface SubmitSolanaFeedbackRequest {
  x402Version: 1 | 2;
  network: Erc8004Network;
  /** Exactly what was sent to `prepare`, `rater` included */
  feedback: FeedbackParams & { rater: string };
  /** base64 of the rater-signed transaction */
  transaction: string;
}

/**
 * Request body for `POST /feedback/response/evm/prepare`.
 *
 * `responder` is the address the chain will record as the author.
 */
export interface PrepareRelayResponseRequest {
  x402Version: 1 | 2;
  network: Erc8004Network;
  responder: string;
  agentId: number | string;
  /** WHOSE feedback is being answered — inside the signed struct. */
  clientAddress: string;
  /** Which feedback (1-indexed) — also inside the struct. */
  feedbackIndex: number;
  responseUri: string;
  responseHash?: string;
}

/** Request body for `POST /feedback/response/evm/submit`. */
export interface SubmitRelayResponseRequest {
  x402Version: 1 | 2;
  network: Erc8004Network;
  responder: string;
  agentId: number | string;
  clientAddress: string;
  feedbackIndex: number;
  responseUri: string;
  responseHash?: string;
  deadline: number;
  nonce: string;
  /** The responder's signature over the typed data. */
  signature: string;
  authorization?: RelayAuthorizationParams;
}

/**
 * Proof of payment returned when settling with ERC-8004 extension
 */
export interface ProofOfPayment {
  /** Transaction hash of the settled payment */
  transactionHash: string;
  /** Block number where the transaction was included */
  blockNumber: number;
  /** Network where the payment was settled */
  network: string;
  /** The payer (consumer/client) address */
  payer: string;
  /** The payee (agent/resource owner) address */
  payee: string;
  /** Amount paid in token base units */
  amount: string;
  /** Token contract address */
  token: string;
  /** Unix timestamp of the block */
  timestamp: number;
  /** Keccak256 hash of the payment data for verification */
  paymentHash: string;
}

/**
 * Extended settle response with ERC-8004 proof of payment
 */
export interface SettleResponseWithProof extends SettleResponse {
  /** Proof of payment for ERC-8004 reputation submission */
  proofOfPayment?: ProofOfPayment;
}

/**
 * Agent identity from the Identity Registry
 */
export interface AgentIdentity {
  /** The agent's ID (EVM: sequential uint256, Solana: base58 pubkey string) */
  agentId: AgentId;
  /** Owner address of the agent NFT */
  owner: string;
  /** URI pointing to agent registration file */
  agentUri: string;
  /** Payment wallet address (if set) */
  agentWallet?: string;
  /** Network where the agent is registered */
  network: Erc8004Network;
}

/**
 * Agent registration file structure (resolved from agentURI)
 */
export interface AgentRegistrationFile {
  /** Type identifier */
  type: string;
  /** Agent name */
  name: string;
  /** Agent description */
  description: string;
  /** Image URL */
  image?: string;
  /** List of services the agent provides */
  services: AgentService[];
  /** Whether x402 payments are supported */
  x402Support: boolean;
  /** Whether the agent is active */
  active: boolean;
  /** List of registrations across chains */
  registrations: AgentRegistration[];
  /** Supported trust models */
  supportedTrust: string[];
}

/**
 * Agent service entry
 */
export interface AgentService {
  name: string;
  endpoint: string;
  version?: string;
}

/**
 * Agent registration reference
 */
export interface AgentRegistration {
  agentId: AgentId;
  agentRegistry: string; // Format: {namespace}:{chainId}:{address}
}

/**
 * Reputation summary for an agent
 */
export interface ReputationSummary {
  /** Agent ID (EVM: number, Solana: string) */
  agentId: AgentId;
  /** Number of feedback entries */
  count: number;
  /** Aggregated value */
  summaryValue: number;
  /** Decimal places for summaryValue */
  summaryValueDecimals: number;
  /** Network */
  network: Erc8004Network;
}

/**
 * Individual feedback entry
 */
export interface FeedbackEntry {
  /** Client who submitted the feedback */
  client: string;
  /** Feedback index (1-indexed) */
  feedbackIndex: number;
  /** Feedback value */
  value: number;
  /** Value decimals */
  valueDecimals: number;
  /** Primary tag */
  tag1: string;
  /** Secondary tag */
  tag2: string;
  /** Whether this feedback was revoked */
  isRevoked: boolean;
}

/**
 * Parameters for submitting reputation feedback
 */
export interface FeedbackParams {
  /** The agent's ID (EVM: tokenId number, Solana: base58 pubkey string) */
  agentId: AgentId;
  /** Feedback value (e.g., 87 for 87/100) */
  value: number;
  /** Decimal places for value interpretation (0-18) */
  valueDecimals?: number;
  /** Primary categorization tag (e.g., "starred", "uptime") */
  tag1?: string;
  /** Secondary categorization tag */
  tag2?: string;
  /** Service endpoint that was used */
  endpoint?: string;
  /** URI to off-chain feedback file (IPFS, HTTPS) */
  feedbackUri?: string;
  /** Keccak256 hash of feedback content (for integrity) */
  feedbackHash?: string;
  /**
   * Quality score 0-100.
   *
   * Solana only, and effectively required there: the ATOM Engine ignores an
   * unscored feedback. It is written to the agent but contributes nothing to
   * reputation, and the program reports `had_impact=false`. This is not
   * retroactive — reputation stays at zero however much unscored feedback
   * accumulates.
   */
  score?: number;
  /** Proof of payment (required for authorized feedback) */
  proof?: ProofOfPayment;
}

/**
 * Feedback request body for POST /feedback
 */
export interface FeedbackRequest {
  /** x402 protocol version */
  x402Version: 1 | 2;
  /** Network where feedback will be submitted */
  network: Erc8004Network;
  /** Feedback parameters */
  feedback: FeedbackParams;
}

/**
 * Feedback response from POST /feedback
 */
export interface FeedbackResponse extends FacilitatorFailureFields {
  /** Whether the feedback was successfully submitted */
  success: boolean;
  /** Transaction hash of the feedback submission */
  transaction?: string;
  /** Feedback index assigned (1-indexed) */
  feedbackIndex?: number;
  /** Error message (if failed) */
  error?: string;
  /** Network where feedback was submitted */
  network: Erc8004Network;
}

/**
 * Reputation query response
 */
/**
 * Error from an ERC-8004 lookup, carrying the HTTP status as a field.
 *
 * `notFound` and `retryable` are mutually exclusive and must stay that way in
 * calling code: the facilitator answers 404 for "this address owns no agent"
 * and 503 for "I could not find out", usually an RPC failure behind it.
 * Treating a 503 as absence is how a transient failure becomes a permanent
 * wrong answer — on a registration path it mints a second agent for an owner
 * who already has one, burning gas and leaving an orphan.
 */
export class Erc8004LookupError extends Error {
  /** HTTP status returned by the facilitator */
  readonly status: number;
  /** Raw response body, for debugging */
  readonly body: string;
  /**
   * `Retry-After`, already clamped, when the facilitator sent one.
   *
   * Optional so every existing three-argument construction keeps compiling; it
   * falls back to the default wait rather than to zero, because a caller that
   * retries instantly on a 503 is the load that caused it.
   */
  private readonly retryAfterHint: number | undefined;

  constructor(message: string, status: number, body: string, retryAfterSeconds?: number) {
    super(message);
    this.name = 'Erc8004LookupError';
    this.status = status;
    this.body = body;
    this.retryAfterHint = retryAfterSeconds;
  }

  /** The address genuinely owns no agent on this network. */
  get notFound(): boolean {
    return this.status === 404;
  }

  /**
   * The lookup reached no verdict. Retry; never read as "owns nothing".
   *
   * `502` and `504` join `503` and `429` here: a gateway that answered on the
   * facilitator's behalf is exactly as silent about the agent's existence, and
   * reading either as absence has the same consequence -- a duplicate mint.
   *
   * **Except when the body says otherwise.** `POST /register` goes through the
   * same EVM `send_transaction_from` as a settle, so it can answer
   * `settlement_unconfirmed`: the mint was broadcast and may be mined. That is
   * a `502` where retrying is precisely the thing that mints the duplicate this
   * class exists to prevent, so an explicit `retryable: false` wins over the
   * status. See {@link SETTLEMENT_UNCONFIRMED}.
   */
  get retryable(): boolean {
    const parsed = parseFacilitatorErrorBody(this.body);
    if (parsed.retryable === false || parsed.errorCode === SETTLEMENT_UNCONFIRMED) {
      return false;
    }
    return (
      this.status === 429 ||
      this.status === 502 ||
      this.status === 503 ||
      this.status === 504
    );
  }

  /**
   * The facilitator's own `reason`, when the body carried one.
   *
   * On a WRITE route this is the writer-lease reason and it decides whether the
   * request may be re-sent; see {@link isReplayableLeaseReason}.
   */
  get reason(): string | undefined {
    return parseFacilitatorErrorBody(this.body).reason;
  }

  /** The facilitator's machine-readable `error` code, when the body carried one. */
  get errorCode(): string | undefined {
    return parseFacilitatorErrorBody(this.body).errorCode;
  }

  /**
   * A transaction that WAS broadcast and could not be confirmed.
   *
   * Present on `settlement_unconfirmed`. This is what to do INSTEAD of
   * retrying: look it up on chain. An error that carries "do not retry" and no
   * hash leaves the caller with nothing to act on.
   */
  get transaction(): string | undefined {
    return parseFacilitatorErrorBody(this.body).transaction;
  }

  /** The payment id for {@link transaction}, identical to a successful settle's. */
  get paymentId(): string | undefined {
    return parseFacilitatorErrorBody(this.body).paymentId;
  }

  /**
   * The facilitator NAMED a reason proving it executed nothing.
   *
   * False for `forward_failed` and for every unattributed 5xx: "something
   * answered" is not evidence that nothing ran. On `/register`, replaying when
   * this is false is the sequence that minted five duplicate agents.
   */
  get safeToReplay(): boolean {
    // Gated on `retryable` so the two can never disagree: an error this SDK
    // will not retry at all must never be described as safe to replay.
    return (
      this.retryable &&
      (this.status === 429 || (this.status === 503 && isReplayableLeaseReason(this.reason)))
    );
  }

  /** Seconds to wait before retrying, clamped. Absent when not retryable. */
  get retryAfterSeconds(): number | undefined {
    if (!this.retryable) return undefined;
    return this.retryAfterHint ?? DEFAULT_RETRY_AFTER_SECONDS;
  }
}

/**
 * ATOM Engine reputation analytics (Solana only).
 *
 * Present only when the agent's `atom_stats` account has been initialized. The
 * facilitator does that during `registerAgent`; agents registered elsewhere may
 * never have it, in which case their feedback is never scored.
 *
 * The engine measures quality through EMA scores, so there are no
 * positive/negative tallies.
 */
export interface AtomStats {
  /** Trust tier 0-4 */
  trustTier: number;
  /** Human-readable trust tier */
  trustTierName: string;
  /** Cached quality score */
  qualityScore: number;
  /** Cached loyalty score */
  loyaltyScore: number;
  /** Statistical confidence */
  confidence: number;
  /** Risk assessment (lower is better) */
  riskScore: number;
  /** Client diversity from HyperLogLog */
  diversityRatio: number;
  /** Lowest score ever recorded */
  minScore: number;
  /** Highest score ever recorded */
  maxScore: number;
  /** Most recent score recorded */
  lastScore: number;
  /** Total feedback counted by the engine */
  feedbackCount: number;
  /** Slot of the most recent feedback */
  lastFeedbackSlot: number;
}

export interface ReputationResponse {
  agentId: AgentId;
  summary: ReputationSummary;
  feedback?: FeedbackEntry[];
  /** ATOM Engine analytics; absent when the agent has no initialized stats */
  atomStats?: AtomStats | null;
  network: Erc8004Network;
}

/**
 * Key-value metadata entry for agent registration
 */
export interface MetadataEntryParam {
  /** Metadata key */
  key: string;
  /** Metadata value (hex-encoded bytes or UTF-8 string) */
  value: string;
}

/**
 * Request body for POST /register
 */
export interface RegisterAgentRequest {
  /** x402 protocol version */
  x402Version: 1 | 2;
  /** Network where agent will be registered */
  network: Erc8004Network;
  /** URI pointing to agent registration file (IPFS, HTTPS) */
  agentUri: string;
  /** Optional metadata key-value pairs */
  metadata?: MetadataEntryParam[];
  /** Optional recipient address - NFT is transferred to this address after minting */
  recipient?: string;
}

/**
 * Response from POST /register
 */
export interface RegisterAgentResponse extends FacilitatorFailureFields {
  /** Whether registration succeeded */
  success: boolean;
  /** The newly assigned agent ID (EVM: tokenId number, Solana: base58 pubkey string) */
  agentId?: AgentId;
  /** Registration transaction hash */
  transaction?: string;
  /** Transfer transaction hash (if recipient was specified) */
  transferTransaction?: string;
  /** Owner address of the agent NFT */
  owner?: string;
  /** Error message if failed */
  error?: string;
  /** Network where agent was registered */
  network: string;
}

/**
 * Response from GET /identity/{network}/owner/{address}
 */
export interface IdentityByOwnerResponse {
  /** First (lowest) token ID owned by this address */
  agentId: AgentId;
  /** The queried address (checksummed) */
  owner: string;
  /** Agent's registration URI (may be empty) */
  agentUri: string;
  /** Network name */
  network: string;
  /** Total number of agent NFTs owned (as string) */
  balance: string;
}

/**
 * Response from GET /identity/{network}/{agent_id}/metadata/{key}
 */
/**
 * Lifecycle of an async registration. `mint_confirmed` and `done` carry an
 * `agentId`; `failed` carries an `error`.
 */
export type RegisterJobStatus = 'pending' | 'mint_confirmed' | 'done' | 'failed';

/**
 * Status of an asynchronous registration.
 *
 * Returned by `POST /register` with `Prefer: respond-async` (HTTP 202) and by
 * `GET /register/status/{jobId}`.
 *
 * Terminal jobs are retained for one hour and then age out, after which the
 * status endpoint 404s. Read the agent id before then, or it is only
 * recoverable from the chain.
 */
export interface RegisterJobResponse {
  jobId: string;
  status: RegisterJobStatus;
  network?: string;
  agentId?: AgentId;
  transaction?: string;
  transferTransaction?: string;
  owner?: string;
  error?: string;
}

/** Whether polling can stop: the job either finished or failed. */
export function isRegisterJobTerminal(job: RegisterJobResponse): boolean {
  return job.status === 'done' || job.status === 'failed';
}

/**
 * Thrown when a registration is still running after the wait elapsed.
 *
 * This is emphatically **not** a failure. The mint may still land. `jobId` is a
 * field rather than only part of the message, because the correct recovery is to
 * keep polling `getRegisterStatus(jobId)` — and a caller who cannot reach the id
 * without parsing a string will re-register instead, minting a duplicate agent.
 * That is the exact sequence that once produced five duplicate mints.
 *
 * Never map this to "registration failed".
 */
export class RegistrationPendingError extends Error {
  readonly jobId: string;
  readonly lastStatus: RegisterJobStatus;
  readonly timeoutMs: number;
  readonly retryable = true;

  constructor(jobId: string, lastStatus: RegisterJobStatus, timeoutMs: number) {
    super(
      `Registration job ${jobId} still '${lastStatus}' after ${Math.round(
        timeoutMs / 1000,
      )}s. It may still complete: poll getRegisterStatus('${jobId}') rather than registering again.`,
    );
    this.name = 'RegistrationPendingError';
    this.jobId = jobId;
    this.lastStatus = lastStatus;
    this.timeoutMs = timeoutMs;
  }
}

/**
 * Present a finished async job in the shape the synchronous call returns.
 *
 * Keeping the return type identical is the whole point of `asyncTransport`:
 * switching transports must not force callers to rewrite anything downstream.
 */
function jobToRegisterResponse(
  job: RegisterJobResponse,
  network: Erc8004Network,
): RegisterAgentResponse {
  return {
    success: job.status !== 'failed',
    agentId: job.agentId,
    transaction: job.transaction,
    transferTransaction: job.transferTransaction,
    owner: job.owner,
    error: job.error,
    network: (job.network as Erc8004Network) ?? network,
  };
}

export interface IdentityMetadataResponse {
  /** Agent ID (EVM: number, Solana: string) */
  agentId: AgentId;
  /** Metadata key */
  key: string;
  /**
   * Raw hex-encoded value. The facilitator sends this as `value`; this field
   * used to be declared as `valueHex`, which no response ever carried, so it
   * was always undefined at runtime.
   */
  value: string;
  /** UTF-8 decoded value (if decodable) */
  valueUtf8?: string;
  /** Whether the entry can still be changed */
  immutable?: boolean;
  /** Network */
  network: string;
}

/**
 * Response from GET /identity/{network}/total-supply
 *
 * On Solana the counts come from the Metaplex Core collection, not the registry,
 * which keeps no counter of its own.
 */
export interface IdentityTotalSupplyResponse {
  /** Registered agents, net of burns */
  totalSupply: number;
  /** All-time mint count (Solana) */
  numMinted?: number;
  /** Metaplex Core collection backing the count (Solana) */
  collection?: string;
  /** Network */
  network: string;
}

/**
 * Options for the ERC8004Client
 */
/**
 * Options for the Erc8004Client. `stackKey` / `stackKeyHosts`: see
 * {@link StackKeyOptions}; the key goes on every facilitator route, never on
 * {@link Erc8004Client.resolveAgentUri}, which fetches the agent's own URI.
 */
export interface Erc8004ClientOptions extends StackKeyOptions {
  /** Base URL of the facilitator (default: https://facilitator.ultravioletadao.xyz) */
  baseUrl?: string;
  /** Request timeout in milliseconds (default: 30000) */
  timeout?: number;
  /**
   * Extra attempts after the first, spent only on a refusal the facilitator
   * proved it did not execute. Default 2; `0` disables. An ambiguous
   * `forward_failed` is never replayed at any setting.
   */
  retries?: number;
}

/**
 * What {@link Erc8004Client.appendResponse} answers. The Python SDK's
 * `append_response` carries the same text with its own method names: change
 * both or neither.
 */
const APPEND_RESPONSE_DEPRECATED =
  'appendResponse is deprecated and never worked: the facilitator requires a signed response. ' +
  'Use prepareRelayedResponse and submitRelayedResponse instead.';

/**
 * Client for ERC-8004 Trustless Agents API
 *
 * Provides methods for:
 * - Registering new agents (gasless, facilitator pays gas)
 * - Registering agents on behalf of users (gasless delegation)
 * - Querying agent identity, metadata, and total supply
 * - Querying agent reputation
 * - Submitting reputation feedback
 * - Revoking feedback
 *
 * @example
 * ```ts
 * const client = new Erc8004Client();
 *
 * // Get agent identity
 * const identity = await client.getIdentity('ethereum', 42);
 * console.log(identity.agentUri);
 *
 * // Get agent reputation
 * const reputation = await client.getReputation('ethereum', 42);
 * console.log(`Score: ${reputation.summary.summaryValue}`);
 *
 * // Submit feedback after payment
 * const result = await client.submitFeedback({
 *   x402Version: 1,
 *   network: 'ethereum',
 *   feedback: {
 *     agentId: 42,
 *     value: 95,
 *     valueDecimals: 0,
 *     tag1: 'quality',
 *     proof: settleResponse.proofOfPayment,
 *   },
 * });
 * ```
 */
export class Erc8004Client {
  private readonly baseUrl: string;
  private readonly timeout: number;
  private readonly retries: number | undefined;

  constructor(options: Erc8004ClientOptions = {}) {
    this.baseUrl = options.baseUrl || 'https://facilitator.ultravioletadao.xyz';
    this.timeout = options.timeout || 30000;
    this.retries = options.retries;
    bindStackKey(this, options);
  }

  /**
   * POST a write route, keeping a refusal readable.
   *
   * Every ERC-8004 write goes through the facilitator's EVM writer lease, so
   * every one of them can answer `503` + `reason`. Flattened to a string, those
   * are indistinguishable from "the registry rejected your feedback" — and on
   * `/register` the wrong reading re-POSTs a mint that may already have landed,
   * which is precisely how five duplicate agents were once created.
   *
   * A refusal the facilitator proved it did not execute is replayed
   * automatically (`safeToReplay`); `forward_failed` never is.
   */
  private async writeJson(
    url: string,
    body: unknown,
    extraHeaders: Record<string, string> = {},
  ): Promise<{ response: Response; error?: FacilitatorErrorInfo }> {
    return facilitatorFetch(
      url,
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Accept: 'application/json',
          ...extraHeaders,
        },
        body: JSON.stringify(body),
      },
      { timeoutMs: this.timeout, retries: this.retries, fetchImpl: stackKeyFetcher(this) },
    );
  }

  /**
   * Get agent identity from the Identity Registry
   *
   * @param network - Network where agent is registered
   * @param agentId - Agent's tokenId
   * @returns Agent identity information
   */
  async getIdentity(network: Erc8004Network, agentId: AgentId): Promise<AgentIdentity> {
    const url = `${this.baseUrl}/identity/${wireNetwork(network)}/${agentId}`;

    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), this.timeout);

    try {
      const response = await stackKeyFetch(this, url, {
        method: 'GET',
        headers: { 'Accept': 'application/json' },
        signal: controller.signal,
      });

      clearTimeout(timeoutId);

      if (!response.ok) {
        const errorText = await response.text();
        throw new Error(`ERC-8004 API error: ${response.status} - ${errorText}`);
      }

      return await response.json();
    } catch (error) {
      clearTimeout(timeoutId);
      throw error;
    }
  }

  /**
   * Get agent identity by owner address
   *
   * Resolves the first ERC-8004 agent ID owned by a wallet address on a given network.
   *
   * @param network - Network to query
   * @param address - Owner wallet address
   * @returns Agent identity information including balance
   *
   * @example
   * ```ts
   * const identity = await client.getIdentityByOwner('base-mainnet', '0x52E0...');
   * console.log(`Agent #${identity.agentId}, balance: ${identity.balance}`);
   * ```
   */
  async getIdentityByOwner(network: Erc8004Network, address: string): Promise<IdentityByOwnerResponse> {
    const url = `${this.baseUrl}/identity/${wireNetwork(network)}/owner/${address}`;

    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), this.timeout);

    const response = await stackKeyFetch(this, url, {
      method: 'GET',
      headers: { Accept: 'application/json' },
      signal: controller.signal,
    }).finally(() => clearTimeout(timeoutId));

    if (!response.ok) {
      // 404 and 503 are different answers: "owns nothing" versus "could not
      // find out". Reading the status out of a message string is how they get
      // collapsed, and collapsing them mints a duplicate agent for an owner
      // who already has one. Carry the status, the reason and the wait as
      // fields.
      const info = await readFacilitatorError(response);
      throw new Erc8004LookupError(
        `ERC-8004 API error: ${info.status} - ${info.body}`,
        info.status,
        info.body,
        info.retryAfterSeconds,
      );
    }

    return await response.json();
  }

  /**
   * Resolve agent registration file from agentURI
   *
   * @param agentUri - URI pointing to agent registration file
   * @returns Resolved agent registration file
   */
  async resolveAgentUri(agentUri: string): Promise<AgentRegistrationFile> {
    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), this.timeout);

    try {
      // Handle IPFS URIs
      let url = agentUri;
      if (agentUri.startsWith('ipfs://')) {
        const cid = agentUri.replace('ipfs://', '');
        url = `https://ipfs.io/ipfs/${cid}`;
      }

      // No stack key: this URI is the agent's, not the facilitator's.
      const response = await fetch(url, {
        method: 'GET',
        headers: { 'Accept': 'application/json' },
        signal: controller.signal,
      });

      clearTimeout(timeoutId);

      if (!response.ok) {
        throw new Error(`Failed to resolve agentURI: ${response.status}`);
      }

      return await response.json();
    } catch (error) {
      clearTimeout(timeoutId);
      throw error;
    }
  }

  /**
   * Get agent reputation from the Reputation Registry
   *
   * @param network - Network where agent is registered
   * @param agentId - Agent's tokenId
   * @param options - Query options (tag filters, include individual feedback, client addresses)
   * @param options.clientAddresses - Comma-separated client addresses to filter by.
   *   If omitted, the facilitator auto-discovers all clients via getClients().
   * @returns Reputation summary and optionally individual feedback entries
   */
  async getReputation(
    network: Erc8004Network,
    agentId: AgentId,
    options: {
      tag1?: string;
      tag2?: string;
      includeFeedback?: boolean;
      clientAddresses?: string;
    } = {}
  ): Promise<ReputationResponse> {
    const params = new URLSearchParams();
    if (options.tag1) params.set('tag1', options.tag1);
    if (options.tag2) params.set('tag2', options.tag2);
    if (options.includeFeedback) params.set('includeFeedback', 'true');
    if (options.clientAddresses) params.set('clientAddresses', options.clientAddresses);

    const url = `${this.baseUrl}/reputation/${wireNetwork(network)}/${agentId}${params.toString() ? `?${params}` : ''}`;

    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), this.timeout);

    try {
      const response = await stackKeyFetch(this, url, {
        method: 'GET',
        headers: { 'Accept': 'application/json' },
        signal: controller.signal,
      });

      clearTimeout(timeoutId);

      if (!response.ok) {
        const errorText = await response.text();
        throw new Error(`ERC-8004 API error: ${response.status} - ${errorText}`);
      }

      return await response.json();
    } catch (error) {
      clearTimeout(timeoutId);
      throw error;
    }
  }

  /**
   * Submit reputation feedback for an agent
   *
   * Requires proof of payment for authorized feedback submission.
   *
   * @deprecated On this route the facilitator is the AUTHOR: the registry
   * records `msg.sender`, and that is the facilitator's wallet — which can also
   * revoke what it wrote. On the networks in {@link RELAYED_FEEDBACK_NETWORKS}
   * use {@link Erc8004Client.prepareRelayedFeedback} +
   * {@link Erc8004Client.submitRelayedFeedback} instead, which record the RATER
   * as author. This route still works and is not going away without notice: it
   * is the only one available where no `FeedbackDelegate` is deployed.
   *
   * @param request - Feedback request with agent ID, value, and proof
   * @returns Feedback response with transaction hash
   *
   * @example
   * ```ts
   * // After settling a payment with ERC-8004 extension
   * const settleResult = await facilitator.settle(payment, {
   *   ...requirements,
   *   extra: { '8004-reputation': { includeProof: true } },
   * });
   *
   * // Submit feedback with proof of payment
   * const feedback = await erc8004.submitFeedback({
   *   x402Version: 1,
   *   network: 'ethereum',
   *   feedback: {
   *     agentId: 42,
   *     value: 95,  // 95/100
   *     valueDecimals: 0,
   *     tag1: 'quality',
   *     tag2: 'response-time',
   *     proof: settleResult.proofOfPayment,
   *   },
   * });
   * ```
   */
  async submitFeedback(request: FeedbackRequest): Promise<FeedbackResponse> {
    const url = `${this.baseUrl}/feedback`;

    try {
      const { response, error } = await this.writeJson(url, {
        ...request,
        network: wireNetwork(request.network),
      });

      if (error) {
        return {
          success: false,
          error: error.error,
          network: request.network,
          ...failureFields(error),
        };
      }

      return await response.json();
    } catch (error) {
      // Timeout or connection failure: the write may already be on-chain.
      // Retryable, never replayable -- reconcile before resending.
      return {
        success: false,
        error: error instanceof Error ? error.message : 'Unknown error',
        network: request.network,
        retryable: true,
        safeToReplay: false,
        retryAfterSeconds: DEFAULT_RETRY_AFTER_SECONDS,
      };
    }
  }

  /**
   * Ask the facilitator what the rater must sign to author a rating.
   *
   * Step 1 of the rater-authored rail. Writes nothing on-chain and costs
   * nothing: it reads the delegate, the rater's delegation state and their
   * account nonce, then hands back a digest, a deadline and a single-use nonce.
   *
   * Why this exists: the ERC-8004 Reputation Registry records `msg.sender` as
   * the author, and the deployed implementation has no delegation path — no
   * `giveFeedbackWithSignature`, no ERC-2771 forwarder. So a rating the
   * facilitator relays the ordinary way is a rating attributed to the
   * FACILITATOR. EIP-7702 fixes it without touching the registry: the rater
   * delegates their own EOA to the `FeedbackDelegate` and the transaction is
   * sent TO THE RATER'S ADDRESS, so the registry sees the rater while the
   * facilitator pays.
   *
   * What to do with the answer:
   * 1. Produce the rater's signature. **Which value you sign depends on how you
   *    sign it**, and getting it wrong yields a well-formed signature that
   *    authorises nobody:
   *    - raw key: sign `digest` as a **prehash**. It already carries the
   *      EIP-191 envelope.
   *    - wallet: `personal_sign` over `signingPayload`. `personal_sign` adds the
   *      envelope itself, so signing `digest` with it wraps the value TWICE and
   *      recovers a stranger — the only symptom is `relay_bad_signature`.
   *    - **unless `typedData` came back** — that chain runs a v4 delegate. Then
   *      sign THAT with `eth_signTypedData_v4` and ignore the other two: it is
   *      the only form the rater can read, and it has no envelope ambiguity.
   * 2. If `delegated` is `false`, also produce an EIP-7702 authorization over
   *    `(chainId, delegate, accountNonce)`.
   * 3. Hand both to {@link submitRelayedFeedback} with the SAME feedback
   *    parameters, `deadline` and `nonce`.
   *
   * @param request - Network, rater address and feedback parameters
   * @returns Everything needed to sign, including whether an EIP-7702
   * authorization is still required
   *
   * @example
   * ```ts
   * const prep = await erc8004.prepareRelayedFeedback({
   *   x402Version: 1,
   *   network: 'base',
   *   feedback: { agentId: 18896, value: 95, tag1: 'quality', rater: raterAddress },
   * });
   * // prep.delegated === false -> an EIP-7702 authorization is required
   * ```
   */
  async prepareRelayedFeedback(
    request: PrepareRelayFeedbackRequest,
  ): Promise<PrepareRelayFeedbackResponse> {
    const url = `${this.baseUrl}/feedback/evm/prepare`;

    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), this.timeout);

    try {
      const response = await stackKeyFetch(this, url, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Accept': 'application/json',
        },
        body: JSON.stringify({ ...request, network: wireNetwork(request.network) }),
        signal: controller.signal,
      });

      clearTimeout(timeoutId);

      if (!response.ok) {
        // `error` keeps its historical text; the fields beside it let a
        // caller tell a 429 or a 503 (wait) from a 400 (this rating is wrong).
        const info = await readFacilitatorError(response);
        return {
          success: false,
          delegated: false,
          chainId: 0,
          error: info.error,
          network: request.network,
          ...failureFields(info),
        };
      }

      return refuseInexactRelayTypedData(await response.json(), request.network);
    } catch (error) {
      clearTimeout(timeoutId);
      // A prepare writes nothing, so one that never answered may be asked again.
      return {
        success: false,
        delegated: false,
        chainId: 0,
        error: error instanceof Error ? error.message : 'Unknown error',
        network: request.network,
        retryable: true,
      };
    }
  }

  /**
   * Relay a rater-authored rating; the facilitator pays the gas.
   *
   * Step 2 of the rater-authored rail. The on-chain record that comes out of it
   * has the RATER as `msg.sender`, so `getClients(agentId)` shows the rater
   * rather than the facilitator.
   *
   * Pass back the same feedback parameters, `deadline` and `nonce` that
   * {@link prepareRelayedFeedback} returned. They are not redundant: the
   * facilitator rebuilds the registry calldata from them and requires the
   * rater's signature to cover exactly that.
   *
   * `authorization` is required only when `prepare` answered
   * `delegated: false`. One that names a different delegate than the one
   * `prepare` offered is refused before any gas is spent.
   *
   * @param request - Feedback parameters plus the rater's signature
   * @returns Feedback response with the transaction hash
   */
  async submitRelayedFeedback(
    request: SubmitRelayFeedbackRequest,
  ): Promise<FeedbackResponse> {
    const url = `${this.baseUrl}/feedback/evm/submit`;

    try {
      const { response, error } = await this.writeJson(url, {
        ...request,
        network: wireNetwork(request.network),
      });

      if (error) {
        return {
          success: false,
          error: error.error,
          network: request.network,
          ...failureFields(error),
        };
      }

      return await response.json();
    } catch (error) {
      // Timeout or connection failure: the write may already be on-chain.
      // Retryable, never replayable -- reconcile before resending.
      return {
        success: false,
        error: error instanceof Error ? error.message : 'Unknown error',
        network: request.network,
        retryable: true,
        safeToReplay: false,
        retryAfterSeconds: DEFAULT_RETRY_AFTER_SECONDS,
      };
    }
  }

  /**
   * Ask the facilitator for the Solana transaction the rater must sign.
   *
   * Step 1 of the rater-authored rail on Solana. Writes nothing on-chain and
   * costs nothing: it resolves the programs and the agent asset, reads the
   * registry collection and a finalized blockhash, and hands back an UNSIGNED
   * transaction whose `client` account is the rater.
   *
   * Why this exists, and why it is not the EVM rail: the program's
   * `give_feedback` instruction declares account 0 as
   * `[signer, writable] client (feedback author / fee payer)`, and plain
   * `POST /feedback` puts the FACILITATOR's keypair there — so the chain
   * records the facilitator as the author of the rating. Solana carries several
   * signers per transaction natively, so the rater signs as `client` while the
   * facilitator stays the fee payer. **No delegation and no program change**,
   * which is why {@link SOLANA_FEEDBACK_NETWORKS} is its own list and `solana`
   * must never appear in {@link RELAYED_FEEDBACK_NETWORKS} — that one routes to
   * `/feedback/evm/*`, which answers 400 here.
   *
   * What to do with the answer:
   * 1. Deserialise `transaction` — base64 of the bincode-serialised **legacy**
   *    transaction, which is `@solana/web3.js`'s `Transaction.from()`, not
   *    `VersionedTransaction` — and add the RATER's ed25519 signature. Sign the
   *    message as it came: re-encoding it changes bytes the facilitator will
   *    compare. The fee payer's slot stays empty; `submit` fills it.
   * 2. Hand it back to {@link Erc8004Client.submitSolanaFeedback} with the SAME
   *    feedback parameters, before `lastValidBlockHeight` passes.
   *
   * @param request - Network, rater pubkey and feedback parameters
   * @returns The unsigned transaction, the fee payer and the blockhash window
   *
   * @example
   * ```ts
   * import { Transaction } from '@solana/web3.js';
   *
   * const prep = await erc8004.prepareSolanaFeedback({
   *   x402Version: 1,
   *   network: 'solana',
   *   feedback: {
   *     agentId: '7xKXtg2CW87d97TXJSDpbD5jBkheTqA83TZRuJosgHkv',
   *     rater: raterPubkey,   // base58: who the chain records as the author
   *     value: 87,
   *     score: 95,            // without it the rating counts for nothing
   *     tag1: 'quality',
   *   },
   * });
   *
   * const tx = Transaction.from(Buffer.from(prep.transaction!, 'base64'));
   * tx.partialSign(raterKeypair);
   * ```
   */
  async prepareSolanaFeedback(
    request: PrepareSolanaFeedbackRequest,
  ): Promise<PrepareSolanaFeedbackResponse> {
    const url = `${this.baseUrl}/feedback/solana/prepare`;

    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), this.timeout);

    try {
      const response = await stackKeyFetch(this, url, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Accept': 'application/json',
        },
        body: JSON.stringify({ ...request, network: wireNetwork(request.network) }),
        signal: controller.signal,
      });

      clearTimeout(timeoutId);

      if (!response.ok) {
        const errorText = await response.text();
        return {
          success: false,
          error: `Facilitator error: ${response.status} - ${errorText}`,
          network: request.network,
        };
      }

      return await response.json();
    } catch (error) {
      clearTimeout(timeoutId);
      return {
        success: false,
        error: error instanceof Error ? error.message : 'Unknown error',
        network: request.network,
      };
    }
  }

  /**
   * Co-sign and send a rater-signed Solana feedback transaction.
   *
   * Step 2 of the rater-authored rail on Solana. What lands on-chain has the
   * RATER as `client`, so the agent's feedback lists the rater rather than the
   * facilitator — and only the rater can revoke it.
   *
   * Pass back the same feedback parameters {@link Erc8004Client.prepareSolanaFeedback}
   * was given. They are not redundant: the facilitator re-derives the message
   * from them plus the blockhash inside the submitted transaction, and refuses
   * to co-sign anything that is not byte-for-byte what it built
   * (`400 "submitted transaction does not match the one this facilitator built"`).
   * The rater's signature is verified BEFORE the facilitator adds its own, so a
   * transaction the network would reject never costs a fee.
   *
   * @param request - Feedback parameters plus the rater-signed transaction
   * @returns Feedback response with the transaction signature
   */
  async submitSolanaFeedback(
    request: SubmitSolanaFeedbackRequest,
  ): Promise<FeedbackResponse> {
    const url = `${this.baseUrl}/feedback/solana/submit`;

    try {
      const { response, error } = await this.writeJson(url, {
        ...request,
        network: wireNetwork(request.network),
      });

      if (error) {
        return {
          success: false,
          error: error.error,
          network: request.network,
          ...failureFields(error),
        };
      }

      return await response.json();
    } catch (error) {
      // Timeout or connection failure: the write may already be on-chain.
      // Retryable, never replayable -- and on this rail a resubmission needs a
      // fresh `prepare`, because the blockhash the rater signed over expires.
      return {
        success: false,
        error: error instanceof Error ? error.message : 'Unknown error',
        network: request.network,
        retryable: true,
        safeToReplay: false,
        retryAfterSeconds: DEFAULT_RETRY_AFTER_SECONDS,
      };
    }
  }

  /**
   * Revoke previously submitted feedback
   *
   * Only the original submitter can revoke their feedback.
   *
   * @param network - Network where feedback was submitted
   * @param agentId - Agent ID
   * @param feedbackIndex - Index of feedback to revoke
   * @returns Revocation result
   */
  async revokeFeedback(
    network: Erc8004Network,
    agentId: AgentId,
    feedbackIndex: number,
    options?: { sealHash?: string; originalFeedback?: Omit<FeedbackParams, 'agentId' | 'proof'> }
  ): Promise<FeedbackResponse> {
    const url = `${this.baseUrl}/feedback/revoke`;

    const payload: Record<string, unknown> = {
      x402Version: 1,
      network: wireNetwork(network),
      agentId,
      feedbackIndex,
    };
    // Solana revocations need the SEAL hash of the feedback being revoked. Pass
    // originalFeedback and the facilitator derives it; computing it yourself
    // means reimplementing the program's keccak256 layout exactly.
    if (options?.sealHash) {
      payload.sealHash = options.sealHash;
    } else if (options?.originalFeedback) {
      payload.originalFeedback = options.originalFeedback;
    }

    try {
      const { response, error } = await this.writeJson(url, payload);

      if (error) {
        return {
          success: false,
          error: error.error,
          network,
          ...failureFields(error),
        };
      }

      return await response.json();
    } catch (error) {
      return {
        success: false,
        error: error instanceof Error ? error.message : 'Unknown error',
        network,
        retryable: true,
        safeToReplay: false,
        retryAfterSeconds: DEFAULT_RETRY_AFTER_SECONDS,
      };
    }
  }

  /**
   * Get ERC-8004 contract addresses for a network
   *
   * @param network - Network to get contracts for
   * @returns Contract addresses or undefined if not deployed
   */
  getContracts(network: Erc8004Network): typeof ERC8004_CONTRACTS[Erc8004Network] | undefined {
    const canonical = wireNetwork(network);
    return Object.hasOwn(ERC8004_CONTRACTS, canonical) ? ERC8004_CONTRACTS[canonical] : undefined;
  }

  /**
   * Check if ERC-8004 is available on a network
   *
   * @param network - Network to check
   * @returns True if ERC-8004 contracts are deployed
   */
  isAvailable(network: string): network is Erc8004Network {
    return Object.hasOwn(ERC8004_CONTRACTS, wireNetwork(network));
  }

  /**
   * Get feedback endpoint metadata
   *
   * @returns Endpoint information for /feedback
   */
  async getFeedbackMetadata(): Promise<{
    endpoint: string;
    supportedNetworks: Erc8004Network[];
    version: string;
  }> {
    const url = `${this.baseUrl}/feedback`;

    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), this.timeout);

    try {
      const response = await stackKeyFetch(this, url, {
        method: 'GET',
        headers: { 'Accept': 'application/json' },
        signal: controller.signal,
      });

      clearTimeout(timeoutId);

      if (!response.ok) {
        throw new Error(`Failed to get feedback metadata: ${response.status}`);
      }

      return await response.json();
    } catch (error) {
      clearTimeout(timeoutId);
      throw error;
    }
  }

  /**
   * Ask what the RESPONDER must sign to author a response on-chain.
   *
   * The mirror of {@link prepareRelayedFeedback}, for the other write the
   * registry accepts from anybody. The registry's `appendResponse` is not
   * agent-only — it takes a response from any address and records the sender as
   * the `responder`. Here the sender is the responder's own account, and the
   * facilitator only pays the gas. It replaces {@link appendResponse}, which
   * never worked.
   *
   * **v4 delegates only.** The v3 delegate accepts exactly two selectors and
   * `appendResponse` is not one of them, so a v3 network answers 400
   * `relay_response_needs_v4`.
   *
   * `clientAddress` and `feedbackIndex` are inside the signed struct: without
   * them one signature would answer any client's rating, or any rating at that
   * index.
   */
  async prepareRelayedResponse(
    request: PrepareRelayResponseRequest
  ): Promise<PrepareRelayFeedbackResponse> {
    const prepared = await this.postRelay<PrepareRelayFeedbackResponse>(
      '/feedback/response/evm/prepare',
      request,
      { success: false, delegated: false, chainId: 0, network: request.network }
    );
    return refuseInexactRelayTypedData(prepared, request.network);
  }

  /**
   * Relay a responder-authored response; the facilitator pays the gas.
   *
   * Pass back the same parameters, `deadline` and `nonce` that
   * {@link prepareRelayedResponse} returned: the facilitator rebuilds the struct
   * from them and refuses to relay anything the signature does not cover.
   */
  async submitRelayedResponse(
    request: SubmitRelayResponseRequest
  ): Promise<FeedbackResponse> {
    return this.postRelay('/feedback/response/evm/submit', request, {
      success: false,
      network: request.network,
    });
  }

  /** Shared POST for the relay routes: a refusal is data, never a throw. */
  private async postRelay<T>(path: string, request: { network: Erc8004Network }, onError: T): Promise<T> {
    try {
      const { response, error } = await this.writeJson(`${this.baseUrl}${path}`, {
        ...request,
        network: wireNetwork(request.network),
      });
      if (error) {
        return { ...onError, error: error.error, ...failureFields(error) };
      }
      return await response.json();
    } catch (error) {
      return {
        ...onError,
        error: error instanceof Error ? error.message : 'Unknown error',
        retryable: true,
        safeToReplay: false,
        retryAfterSeconds: DEFAULT_RETRY_AFTER_SECONDS,
      };
    }
  }

  /**
   * Deprecated: sends nothing and always answers `success: false`.
   *
   * @deprecated Never worked. Use {@link prepareRelayedResponse} and
   * {@link submitRelayedResponse}, where the RESPONDER signs and the
   * facilitator pays the gas.
   *
   * `POST /feedback/response` requires `clientAddress` (whose feedback is being
   * answered) and this method has no parameter for it, so the facilitator never
   * accepted a call.
   *
   * It stays so that existing code keeps importing and calling it: the arguments
   * are the same, and it reports the failure the way it always did, as a
   * {@link FeedbackResponse} and not an exception. `error` names the two methods
   * above, `network` is the caller's, and there is no `status` because no
   * request was made. Calling it again never helps (`retryable: false`).
   *
   * The signed pair is EVM only, on a network whose `FeedbackDelegate` is v4.
   * Anywhere else, Solana included, call the registry's `appendResponse` from
   * your own wallet.
   *
   * @param network - Copied to the answer
   * @param _agentId - Ignored
   * @param _feedbackIndex - Ignored
   * @param _response - Ignored
   * @param _options - Ignored
   * @returns `success: false` with the reason in `error`
   */
  async appendResponse(
    network: Erc8004Network,
    _agentId: AgentId,
    _feedbackIndex: number,
    _response: string,
    _options?: { responseUri?: string; sealHash?: string }
  ): Promise<FeedbackResponse> {
    return {
      success: false,
      error: APPEND_RESPONSE_DEPRECATED,
      network,
      retryable: false,
      safeToReplay: false,
    };
  }

  /**
   * Register an agent on the Identity Registry (idempotent)
   *
   * If the recipient already owns an agent on the target network, returns the
   * existing one instead of minting a duplicate. The facilitator pays gas fees.
   * Optionally transfer the NFT to a recipient address (gasless delegation).
   *
   * @param request - Registration request
   * @returns Registration response with agent ID and transaction hash
   *
   * @example
   * ```ts
   * // Register agent owned by facilitator
   * const result = await client.registerAgent({
   *   x402Version: 1,
   *   network: 'ethereum',
   *   agentUri: 'ipfs://QmYourAgentFile',
   * });
   * console.log(`Agent #${result.agentId} registered`);
   *
   * // Register agent and transfer to user
   * const result = await client.registerAgent({
   *   x402Version: 1,
   *   network: 'ethereum',
   *   agentUri: 'ipfs://QmYourAgentFile',
   *   recipient: '0xUserAddress...',
   * });
   * console.log(`Agent #${result.agentId} transferred to user`);
   * ```
   */
  async registerAgent(
    request: RegisterAgentRequest,
    options?: { asyncTransport?: boolean; pollIntervalMs?: number; timeoutMs?: number },
  ): Promise<RegisterAgentResponse> {
    // asyncTransport changes how the wait is carried out, not what comes back.
    // The synchronous call holds one HTTP request open for the whole mint, which
    // on a congested chain outlives proxy timeouts; each poll here is short, so
    // nothing in the path can time out ambiguously.
    if (options?.asyncTransport) {
      const job = await this.registerAgentAsync(request);
      const terminal = await this.waitForRegistration(job.jobId, {
        pollIntervalMs: options.pollIntervalMs,
        timeoutMs: options.timeoutMs,
      });
      return jobToRegisterResponse(terminal, request.network);
    }

    const url = `${this.baseUrl}/register`;

    try {
      const { response, error } = await this.writeJson(url, {
        ...request,
        network: wireNetwork(request.network),
      });

      if (error) {
        // The facilitator answers 4xx with a structured RegisterAgentResponse,
        // and on 409 - a registration for this agent is ALREADY IN FLIGHT -
        // that body carries the agent id and tx of the run already underway,
        // plus an explicit "poll GET /register/status/{jobId}" hint.
        //
        // Flattening it into a bare string threw away the only thing that lets
        // a caller resolve instead of re-POSTing, and re-POSTing a mint is
        // exactly how duplicate agents get created. Keep the body.
        try {
          const parsed = JSON.parse(error.body) as RegisterAgentResponse;
          if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
            return {
              ...parsed,
              // Never let a non-2xx body claim success, whatever it says.
              success: false,
              error: parsed.error ?? `Facilitator error: ${error.status}`,
              network: parsed.network ?? request.network,
              ...failureFields(error),
            };
          }
        } catch {
          // Not JSON - fall through to the flattened error.
        }
        return {
          success: false,
          error: error.error,
          network: request.network,
          ...failureFields(error),
        };
      }

      return await response.json();
    } catch (error) {
      // A MINT that timed out is the single most dangerous ambiguity in this
      // SDK: the transaction may be mining right now. `safeToReplay: false`
      // says so out loud. Resolve with
      // `GET /identity/{network}/owner/{recipient}` -- honouring its 404-vs-503
      // distinction -- or with `getRegisterStatus`, never by re-POSTing.
      return {
        success: false,
        error: error instanceof Error ? error.message : 'Unknown error',
        network: request.network,
        retryable: true,
        safeToReplay: false,
        retryAfterSeconds: DEFAULT_RETRY_AFTER_SECONDS,
      };
    }
  }

  /**
   * Start a registration without waiting for the chain to confirm it.
   *
   * Registration waits on a mint receipt, which on a congested chain outlives
   * client and proxy timeouts. A timed-out synchronous call is genuinely
   * ambiguous — the mint may well have landed — and retrying it is how five
   * duplicate agents once got minted. This returns immediately with a job id
   * instead; poll {@link getRegisterStatus} or use {@link waitForRegistration}.
   *
   * On Solana, `recipient` is a base58 address: the facilitator mints,
   * initializes the ATOM stats and transfers, paying every fee.
   */
  async registerAgentAsync(request: RegisterAgentRequest): Promise<RegisterJobResponse> {
    const url = `${this.baseUrl}/register`;

    // A 503 here is the SAFE half of the register story: the job was never
    // created, so a replay creates one job, not two. `writeJson` replays only
    // what the facilitator proved it did not execute, and never
    // `forward_failed`.
    const { response, error } = await this.writeJson(
      url,
      { ...request, network: wireNetwork(request.network) },
      { Prefer: 'respond-async' },
    );

    if (error) {
      throw new Erc8004LookupError(
        `ERC-8004 API error: ${error.status} - ${error.body}`,
        error.status,
        error.body,
        error.retryAfterSeconds,
      );
    }

    return await response.json();
  }

  /**
   * Read the current state of an asynchronous registration.
   *
   * Throws {@link Erc8004LookupError} with `notFound` when the job is unknown or
   * has aged out — terminal jobs are kept for one hour.
   */
  async getRegisterStatus(jobId: string): Promise<RegisterJobResponse> {
    const url = `${this.baseUrl}/register/status/${encodeURIComponent(jobId)}`;

    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), this.timeout);

    const response = await stackKeyFetch(this, url, {
      method: 'GET',
      headers: { Accept: 'application/json' },
      signal: controller.signal,
    }).finally(() => clearTimeout(timeoutId));

    if (!response.ok) {
      const info = await readFacilitatorError(response);
      throw new Erc8004LookupError(
        `ERC-8004 API error: ${info.status} - ${info.body}`,
        info.status,
        info.body,
        info.retryAfterSeconds,
      );
    }

    return await response.json();
  }

  /**
   * Poll an asynchronous registration until it finishes.
   *
   * Rejects on timeout rather than resolving with the last non-terminal status,
   * so "still pending" is never mistaken for "did not happen": the mint may
   * still land afterwards, and treating a timeout as failure is what leads to
   * registering the same agent twice. Keep the job id and poll again rather
   * than re-registering.
   */
  async waitForRegistration(
    jobId: string,
    options?: { pollIntervalMs?: number; timeoutMs?: number },
  ): Promise<RegisterJobResponse> {
    const pollIntervalMs = options?.pollIntervalMs ?? 2000;
    const timeoutMs = options?.timeoutMs ?? 300_000;
    const deadline = Date.now() + timeoutMs;

    for (;;) {
      const job = await this.getRegisterStatus(jobId);
      if (isRegisterJobTerminal(job)) {
        return job;
      }
      if (Date.now() >= deadline) {
        throw new RegistrationPendingError(jobId, job.status, timeoutMs);
      }
      await new Promise((resolve) => setTimeout(resolve, pollIntervalMs));
    }
  }

  /**
   * Get registration endpoint metadata
   *
   * @returns Endpoint information for POST /register
   */
  async getRegisterInfo(): Promise<Record<string, unknown>> {
    const url = `${this.baseUrl}/register`;

    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), this.timeout);

    try {
      const response = await stackKeyFetch(this, url, {
        method: 'GET',
        headers: { 'Accept': 'application/json' },
        signal: controller.signal,
      });

      clearTimeout(timeoutId);

      if (!response.ok) {
        const errorText = await response.text();
        throw new Error(`ERC-8004 API error: ${response.status} - ${errorText}`);
      }

      return await response.json();
    } catch (error) {
      clearTimeout(timeoutId);
      throw error;
    }
  }

  /**
   * Get a specific metadata entry for an agent
   *
   * @param network - Network where agent is registered
   * @param agentId - Agent's tokenId
   * @param key - Metadata key to retrieve
   * @returns Metadata value (hex-encoded and UTF-8 decoded if possible)
   */
  async getIdentityMetadata(
    network: Erc8004Network,
    agentId: AgentId,
    key: string,
  ): Promise<IdentityMetadataResponse> {
    const url = `${this.baseUrl}/identity/${wireNetwork(network)}/${agentId}/metadata/${encodeURIComponent(key)}`;

    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), this.timeout);

    try {
      const response = await stackKeyFetch(this, url, {
        method: 'GET',
        headers: { 'Accept': 'application/json' },
        signal: controller.signal,
      });

      clearTimeout(timeoutId);

      if (!response.ok) {
        const errorText = await response.text();
        throw new Error(`ERC-8004 API error: ${response.status} - ${errorText}`);
      }

      return await response.json();
    } catch (error) {
      clearTimeout(timeoutId);
      throw error;
    }
  }

  /**
   * Get total number of registered agents on a network
   *
   * @param network - Network to query
   * @returns Total supply count
   */
  async getIdentityTotalSupply(network: Erc8004Network): Promise<IdentityTotalSupplyResponse> {
    const url = `${this.baseUrl}/identity/${wireNetwork(network)}/total-supply`;

    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), this.timeout);

    try {
      const response = await stackKeyFetch(this, url, {
        method: 'GET',
        headers: { 'Accept': 'application/json' },
        signal: controller.signal,
      });

      clearTimeout(timeoutId);

      if (!response.ok) {
        const errorText = await response.text();
        throw new Error(`ERC-8004 API error: ${response.status} - ${errorText}`);
      }

      return await response.json();
    } catch (error) {
      clearTimeout(timeoutId);
      throw error;
    }
  }
}

/**
 * Build payment requirements with ERC-8004 extension
 *
 * Adds the 8004-reputation extension to include proof of payment
 * in settlement responses for reputation submission.
 *
 * @param options - Base payment requirements options
 * @returns Payment requirements with ERC-8004 extension
 *
 * @example
 * ```ts
 * const requirements = buildErc8004PaymentRequirements({
 *   amount: '1.00',
 *   recipient: '0x...',
 *   resource: 'https://api.example.com/service',
 *   chainName: 'ethereum',
 * });
 *
 * // Settlement will include proofOfPayment
 * const result = await facilitator.settle(payment, requirements);
 * console.log(result.proofOfPayment);
 * ```
 */
export function buildErc8004PaymentRequirements(
  options: PaymentRequirementsOptions
): PaymentRequirements & { extra: { '8004-reputation': { includeProof: boolean } } } {
  const base = buildPaymentRequirements(options);
  return {
    ...base,
    extra: {
      [ERC8004_EXTENSION_ID]: {
        includeProof: true,
      },
    },
  };
}

// ============================================================================
// ADVANCED ESCROW (PaymentOperator - On-Chain Escrow)
// ============================================================================
//
// The 5 Advanced Escrow flows via the PaymentOperator contract:
// 1. AUTHORIZE          - Lock funds in escrow (via facilitator)
// 2. RELEASE            - Capture escrowed funds to receiver (on-chain)
// 3. REFUND IN ESCROW   - Return escrowed funds to payer (on-chain)
// 4. CHARGE             - Direct instant payment without escrow (on-chain)
// 5. REFUND POST ESCROW - Dispute refund after release (on-chain)
//
// Contract mapping:
//   operator.authorize()        -> escrow.authorize()   (lock funds)
//   operator.release()          -> escrow.capture()      (pay receiver)
//   operator.refundInEscrow()   -> escrow.partialVoid()  (refund payer)
//   operator.charge()           -> escrow.charge()       (direct payment)
//   operator.refundPostEscrow() -> escrow.refund()       (dispute refund)
//
// On a 'v3' operator (Arc, Arc Testnet, Robinhood Chain) the client maps RELEASE to
// operator.capture() and REFUND IN ESCROW to operator.void(), which returns
// the WHOLE capturable amount. See OPERATOR_ABI_V3.
// ============================================================================

/**
 * PAYMENT_INFO_TYPEHASH used for nonce computation.
 * Must match the on-chain AuthCaptureEscrow contract.
 */
export const PAYMENT_INFO_TYPEHASH =
  '0xae68ac7ce30c86ece8196b61a7c486d8f0061f575037fbd34e7fe4e2820c6591';

export const ZERO_ADDRESS = '0x0000000000000000000000000000000000000000';

/**
 * Contract deposit limit (enforced by PaymentOperator condition).
 * As of 2026-02-03, commerce-payments contracts enforce $100 max per deposit.
 */
export const DEPOSIT_LIMIT_USDC = '100000000'; // $100 in atomic units (6 decimals)

/**
 * Default facilitator request timeout per chain in milliseconds.
 * Ethereum L1 (~12s blocks) needs much longer than L2s (~2s blocks).
 * Timeout chain: Client > SDK > Facilitator. The facilitator uses 900s for Ethereum L1.
 *
 * These are correct, and they are also a PRODUCT constraint worth reading before
 * you offer a network in a checkout: Ethereum L1 is 960s against 90s for every
 * L2 here. A buyer waiting in a browser will not wait sixteen minutes, so a
 * human-facing flow should offer the L2s and leave L1 to agent-to-agent or
 * batch callers that can tolerate the wait. Do not shorten this to make a
 * checkout feel faster — the value tracks L1 block time and the facilitator's
 * own 900s TxWatcher, and cutting it just times out a payment that was going
 * to land.
 */
export const ESCROW_TIMEOUT_MS: Record<number, number> = {
  1: 960_000,         // Ethereum L1: 960s (facilitator uses 900s TxWatcher)
  11155111: 960_000,  // Ethereum Sepolia: same as L1
  137: 90_000,        // Polygon: 90s
  8453: 90_000,       // Base: 90s
  84532: 90_000,      // Base Sepolia: 90s
  42161: 90_000,      // Arbitrum: 90s
  10: 90_000,         // Optimism: 90s
  43114: 90_000,      // Avalanche: 90s
  42220: 90_000,      // Celo: 90s
  143: 90_000,        // Monad: 90s
};

/** Default timeout when chain is not in ESCROW_TIMEOUT_MS */
const DEFAULT_ESCROW_TIMEOUT_MS = 30_000;

/**
 * USDC EIP-712 domain name per chain.
 * Most chains use "USD Coin", but some (Celo, Monad, HyperEVM) use "USDC".
 * This must match the on-chain token's name() for EIP-712 signing to work.
 */
export const USDC_DOMAIN_NAME: Record<number, string> = {
  8453: 'USD Coin',       // Base Mainnet
  84532: 'USD Coin',      // Base Sepolia
  1: 'USD Coin',          // Ethereum Mainnet
  11155111: 'USD Coin',   // Ethereum Sepolia
  137: 'USD Coin',        // Polygon
  42161: 'USD Coin',      // Arbitrum
  43114: 'USD Coin',      // Avalanche
  42220: 'USDC',          // Celo
  143: 'USDC',            // Monad
  5042: arcUsdc('arc').name,             // Arc ('USDC', from src/chains)
  5042002: arcUsdc('arc-testnet').name,  // Arc Testnet ('USDC', from src/chains)
  4663: robinhoodUsdg().name,            // Robinhood Chain (USDG 'Global Dollar', from src/chains)
};

/**
 * USDC EIP-712 domain version per chain, where it is not `'2'`: the version
 * `AdvancedEscrowClient` signs `ReceiveWithAuthorization` under. Every other
 * chain signs `'2'`, as it always has. Robinhood Chain's token is USDG, whose
 * domain version is `'1'` (from src/chains; its `version()` reverts on-chain).
 */
export const USDC_DOMAIN_VERSION: Readonly<Record<number, string>> = Object.freeze({
  4663: robinhoodUsdg().version,         // Robinhood Chain (USDG '1', from src/chains)
});

/**
 * Per-chain escrow contract addresses: {@link ESCROW_CONTRACTS} lives in
 * `src/escrow-contracts.ts`, beside the tables the escrow pre-auth reads, and
 * is re-exported here as the same object.
 */
export { ESCROW_CONTRACTS };

/**
 * Base Mainnet contract addresses for the Advanced Escrow system.
 * @deprecated Use ESCROW_CONTRACTS[8453] or getEscrowContractsByChainId(8453) instead.
 */
export const BASE_MAINNET_CONTRACTS: Readonly<AdvancedEscrowContracts> = ESCROW_CONTRACTS[8453];

/**
 * Get escrow contract addresses for a given chain ID.
 *
 * @param chainId - EVM chain ID (e.g., 8453 for Base, 1 for Ethereum)
 * @returns Contract addresses or undefined if chain is not supported
 */
export function getEscrowContractsByChainId(chainId: number): Readonly<AdvancedEscrowContracts> | undefined {
  return ESCROW_CONTRACTS[chainId];
}

/**
 * Get all chain IDs that have escrow contracts deployed.
 *
 * @returns Array of chain IDs with escrow support
 */
export function getEscrowSupportedChainIds(): number[] {
  return Object.keys(ESCROW_CONTRACTS).map(Number);
}

/**
 * Check if escrow contracts are deployed on a given chain.
 *
 * @param chainId - EVM chain ID
 * @returns True if escrow is supported on this chain
 */
export function isEscrowSupportedOnChain(chainId: number): boolean {
  return chainId in ESCROW_CONTRACTS;
}

/**
 * Task tiers determine timing parameters for escrow operations.
 */
export type AdvancedEscrowTaskTier = 'micro' | 'standard' | 'premium' | 'enterprise';

/**
 * Timing configuration per task tier (in seconds).
 */
export const TIER_TIMINGS: Record<AdvancedEscrowTaskTier, { pre: number; auth: number; refund: number }> = {
  micro:      { pre: 3600,   auth: 7200,    refund: 86400 },
  standard:   { pre: 7200,   auth: 86400,   refund: 604800 },
  premium:    { pre: 14400,  auth: 172800,  refund: 1209600 },
  enterprise: { pre: 86400,  auth: 604800,  refund: 2592000 },
};

/**
 * PaymentInfo struct matching the on-chain PaymentOperator contract.
 */
export interface AdvancedPaymentInfo {
  operator: string;
  receiver: string;
  token: string;
  maxAmount: string;
  preApprovalExpiry: number;
  authorizationExpiry: number;
  refundExpiry: number;
  minFeeBps: number;
  maxFeeBps: number;
  feeReceiver: string;
  /**
   * bytes32 on the wire, uint256 in the struct. Every method of
   * {@link AdvancedEscrowClient} reads it through `canonicalEscrowSalt` and
   * sends it as `0x` + 64 lowercase hex digits, whatever form it was given in;
   * a string with no 0x is refused, not guessed.
   */
  salt: string;
}

/**
 * Optional signed lifecycle order for `releaseViaFacilitator` /
 * `refundViaFacilitator`.
 *
 * Both actions move money that is ALREADY escrowed, so neither carries an
 * ERC-3009 signature and the entitlement question — who may ask for the move —
 * has no other answer. Supplying a `lifecycleSigner` answers it; omitting one
 * leaves the request byte-for-byte as it was, which is why every field here is
 * optional and the default is to send nothing.
 *
 * The accepted signers are the facilitator's, not this SDK's: `release` takes
 * the payer or the operator owner (`FEE_RECIPIENT()`); `refundInEscrow` takes
 * the receiver, the operator owner, or the payer once `authorizationExpiry`
 * has passed. Anything else is logged as `unauthorized_role`.
 */
export interface LifecycleAuthOptions {
  /**
   * Who signs the order. Any adapter with `getAddress()` + `signTypedData()`:
   * `EnvKeyAdapter` server-side, `OWSWalletAdapter`, or
   * `wagmiLifecycleSigner(walletClient)` when the PAYER signs in their own
   * browser and this backend only transports the block.
   */
  lifecycleSigner?: LifecycleSigner;
  /**
   * Unix seconds. Default: `now + 600`, which leaves 300 s of headroom under
   * the facilitator's 900 s ceiling. Only read alongside `lifecycleSigner` —
   * a `lifecycleAuth` already carries the deadline it was signed with.
   */
  lifecycleDeadline?: number;
  /**
   * An order that was ALREADY SIGNED somewhere else — the publisher's browser
   * — and that this backend only transports.
   *
   * The signing side builds the document with `buildLifecycleTypedData`, the
   * browser signs it, and `lifecycleAuthFromSignature` turns the signature
   * back into this block. Nothing is re-derived here: the `paymentInfo`, the
   * `payer` and the `amount` this call sends must be the ones the order
   * committed to, or the facilitator reads `bad_signature`.
   *
   * MUTUALLY EXCLUSIVE with `lifecycleSigner`. Passing both is not a
   * preference to resolve — it means the caller believes two different orders
   * are about to travel, and only one can. It throws.
   */
  lifecycleAuth?: LifecycleAuth;
}

/**
 * The order that rides on a lifecycle request, from whichever of the two
 * shapes the caller chose.
 *
 * Kept out of both methods so the exclusivity rule is written ONCE: duplicated,
 * the day one branch grows a condition the other silently keeps the old one.
 */
async function resolveLifecycleAuth(
  action: LifecycleAction,
  options: LifecycleAuthOptions | undefined,
  order: {
    paymentInfo: LifecyclePaymentInfo;
    payer: string;
    amount: string;
    chainId: number;
  }
): Promise<LifecycleAuth | undefined> {
  if (options?.lifecycleSigner && options?.lifecycleAuth) {
    throw new X402Error(
      'lifecycleSigner and lifecycleAuth are mutually exclusive: the first signs an order ' +
        'here, the second was already signed elsewhere. Passing both means two different ' +
        'orders exist and only one can travel.',
      'INVALID_CONFIG'
    );
  }
  // Transported as-is. Re-signing or "normalizing" it would change the bytes
  // the browser committed to.
  if (options?.lifecycleAuth) return options.lifecycleAuth;
  if (!options?.lifecycleSigner) return undefined;
  return buildLifecycleAuth({
    action,
    paymentInfo: order.paymentInfo,
    payer: order.payer,
    amount: order.amount,
    chainId: order.chainId,
    wallet: options.lifecycleSigner,
    deadline: options.lifecycleDeadline,
  });
}

/**
 * Result of an AUTHORIZE operation.
 */
export interface AdvancedAuthorizationResult {
  success: boolean;
  transactionHash?: string;
  paymentInfo?: AdvancedPaymentInfo;
  salt?: string;
  error?: string;
}

/**
 * Result of an on-chain transaction (release, refund, charge).
 */
export interface AdvancedTransactionResult extends FacilitatorFailureFields {
  success: boolean;
  transactionHash?: string;
  gasUsed?: number;
  /**
   * Why it failed.
   *
   * On the gasless (`*ViaFacilitator`) paths, check `retryable` first: a
   * facilitator that could not hand the write to its lease holder rejected
   * nothing on-chain, and the escrow is exactly as it was. Reporting that as a
   * failed refund is how funds get written off while they are still sitting in
   * escrow, recoverable.
   */
  error?: string;
}

/**
 * Response from the facilitator's /escrow/state endpoint.
 * Represents the on-chain state of an escrow for a given paymentInfo + payer.
 */
export interface EscrowStateResponse {
  /** Whether the payment has already been collected (released) */
  hasCollectedPayment: boolean;
  /** Amount that can still be captured/released (in atomic units) */
  capturableAmount: string;
  /** Amount that can still be refunded to the payer (in atomic units) */
  refundableAmount: string;
  /** Keccak256 hash of the paymentInfo struct */
  paymentInfoHash: string;
  /** Network in CAIP-2 format (e.g., "eip155:8453") */
  network: string;
}

/**
 * Contract addresses configuration for AdvancedEscrowClient.
 *
 * Maps to the on-chain x402r escrow contracts:
 * - operator: PaymentOperatorFactory
 * - escrow: AuthCaptureEscrow
 * - tokenCollector: TokenCollector
 * - protocolFeeConfig: ProtocolFeeConfig
 * - refundRequest: RefundRequest
 * - usdc: USDC token contract
 */
export interface AdvancedEscrowContracts {
  /** PaymentOperatorFactory contract address */
  operator: string;
  /** AuthCaptureEscrow contract address */
  escrow: string;
  /** TokenCollector contract address */
  tokenCollector: string;
  /** ProtocolFeeConfig contract address */
  protocolFeeConfig: string;
  /** RefundRequest contract address */
  refundRequest: string;
  /** USDC token contract address */
  usdc: string;
}

/**
 * Configuration options for AdvancedEscrowClient. `stackKey` /
 * `stackKeyHosts`: see {@link StackKeyOptions}; the key goes on every call to
 * the facilitator (`/settle`, `/escrow/state`), never to the RPC.
 */
export interface AdvancedEscrowClientOptions extends StackKeyOptions {
  /** Facilitator URL for AUTHORIZE operations */
  facilitatorUrl?: string;
  /** JSON-RPC URL for on-chain operations (required when using SigningWalletAdapter) */
  rpcUrl?: string;
  /**
   * Chain ID (default: 8453 for Base Mainnet).
   * Supported chains: 8453 (Base), 84532 (Base Sepolia), 1 (Ethereum),
   * 11155111 (Ethereum Sepolia), 137 (Polygon), 42161 (Arbitrum),
   * 10 (Optimism), 42220 (Celo), 143 (Monad), 43114 (Avalanche),
   * 1187947933 (SKALE Base), 5042 (Arc), 5042002 (Arc Testnet),
   * 4663 (Robinhood Chain, USDG).
   */
  chainId?: number;
  /** Contract addresses (auto-resolved from chainId if not provided) */
  contracts?: AdvancedEscrowContracts;
  /** Gas limit for transactions (default: 300000) */
  gasLimit?: number;
  /**
   * Request timeout in milliseconds for facilitator HTTP calls (authorize, gasless release/refund).
   * Default is per-network: 960s for Ethereum L1, 90s for L2s.
   * Ethereum L1 confirmations can take several minutes under congestion.
   */
  timeout?: number;
  /**
   * SigningWalletAdapter for OWS wallet signing (v2.36.0+).
   *
   * When provided, the client uses the adapter for all signing operations
   * instead of requiring a raw ethers.Signer. The first constructor argument
   * is ignored when `wallet` is set.
   *
   * Requires `rpcUrl` to be set for on-chain transaction building.
   *
   * @example
   * ```typescript
   * import * as ows from '@open-wallet-standard/core';
   * import { OWSWalletAdapter } from 'uvd-x402-sdk';
   * import { AdvancedEscrowClient } from 'uvd-x402-sdk/backend';
   *
   * const wallet = new OWSWalletAdapter(ows, { wallet: 'agent-treasury', network: 'base' });
   * const client = new AdvancedEscrowClient(null, {
   *   wallet,
   *   rpcUrl: 'https://mainnet.base.org',
   *   chainId: 8453,
   * });
   * ```
   */
  wallet?: import('../wallet').SigningWalletAdapter;
  /**
   * Extra attempts on the gasless facilitator paths when the facilitator proved
   * it executed nothing. Default 2; `0` disables.
   */
  retries?: number;
}

/**
 * Minimal PaymentOperator ABI for the 4 on-chain functions.
 * (AUTHORIZE goes through the facilitator, not directly on-chain)
 */
export const OPERATOR_ABI = [
  'function release(tuple(address operator, address payer, address receiver, address token, uint120 maxAmount, uint48 preApprovalExpiry, uint48 authorizationExpiry, uint48 refundExpiry, uint16 minFeeBps, uint16 maxFeeBps, address feeReceiver, uint256 salt) paymentInfo, uint256 amount)',
  'function refundInEscrow(tuple(address operator, address payer, address receiver, address token, uint120 maxAmount, uint48 preApprovalExpiry, uint48 authorizationExpiry, uint48 refundExpiry, uint16 minFeeBps, uint16 maxFeeBps, address feeReceiver, uint256 salt) paymentInfo, uint120 amount)',
  'function charge(tuple(address operator, address payer, address receiver, address token, uint120 maxAmount, uint48 preApprovalExpiry, uint48 authorizationExpiry, uint48 refundExpiry, uint16 minFeeBps, uint16 maxFeeBps, address feeReceiver, uint256 salt) paymentInfo, uint256 amount, address tokenCollector, bytes collectorData)',
  'function refundPostEscrow(tuple(address operator, address payer, address receiver, address token, uint120 maxAmount, uint48 preApprovalExpiry, uint48 authorizationExpiry, uint48 refundExpiry, uint16 minFeeBps, uint16 maxFeeBps, address feeReceiver, uint256 salt) paymentInfo, uint256 amount, address tokenCollector, bytes collectorData)',
];

/**
 * CREATE3-deployed operators (SKALE, future chains) use updated ABI with extra `bytes data` param
 * on release() and refundInEscrow(). Pass empty bytes (0x) for the data parameter.
 */
export const OPERATOR_ABI_CREATE3 = [
  'function release(tuple(address operator, address payer, address receiver, address token, uint120 maxAmount, uint48 preApprovalExpiry, uint48 authorizationExpiry, uint48 refundExpiry, uint16 minFeeBps, uint16 maxFeeBps, address feeReceiver, uint256 salt) paymentInfo, uint256 amount, bytes data)',
  'function refundInEscrow(tuple(address operator, address payer, address receiver, address token, uint120 maxAmount, uint48 preApprovalExpiry, uint48 authorizationExpiry, uint48 refundExpiry, uint16 minFeeBps, uint16 maxFeeBps, address feeReceiver, uint256 salt) paymentInfo, uint120 amount, bytes data)',
  'function charge(tuple(address operator, address payer, address receiver, address token, uint120 maxAmount, uint48 preApprovalExpiry, uint48 authorizationExpiry, uint48 refundExpiry, uint16 minFeeBps, uint16 maxFeeBps, address feeReceiver, uint256 salt) paymentInfo, uint256 amount, address tokenCollector, bytes collectorData)',
  'function refundPostEscrow(tuple(address operator, address payer, address receiver, address token, uint120 maxAmount, uint48 preApprovalExpiry, uint48 authorizationExpiry, uint48 refundExpiry, uint16 minFeeBps, uint16 maxFeeBps, address feeReceiver, uint256 salt) paymentInfo, uint256 amount, address tokenCollector, bytes collectorData)',
];

/**
 * PaymentOperator of the x402r canonical PaymentOperatorFactory v1.0.2
 * (`0xc24153B7ED8DC03e551F29DDEeA5CadFe57e2716`), the operator generation of
 * Arc and Arc Testnet. Source: BackTrackCo/x402r-contracts
 * `src/operator/payment/PaymentOperator.sol` @ 8345776e.
 *
 * It has no `release` and no `refundInEscrow`:
 * - `capture(paymentInfo, amount, data)` pays the receiver;
 * - `void(paymentInfo, data)` takes NO amount: it returns the whole
 *   `capturableAmount` to the payer;
 * - `refund(...)` returns funds after a capture;
 * - the owner is `FEE_RECEIVER()`.
 *
 * Every selector here is checked against the factory bytecode recorded on
 * Arc (`src/fixtures/arc-escrow-d.rpc.json`): `capture` 0xf12b86f6, `void`
 * 0xc3c5090e, `FEE_RECEIVER` 0xd3e78e4d.
 */
export const OPERATOR_ABI_V3 = [
  'function capture(tuple(address operator, address payer, address receiver, address token, uint120 maxAmount, uint48 preApprovalExpiry, uint48 authorizationExpiry, uint48 refundExpiry, uint16 minFeeBps, uint16 maxFeeBps, address feeReceiver, uint256 salt) paymentInfo, uint256 amount, bytes data)',
  'function void(tuple(address operator, address payer, address receiver, address token, uint120 maxAmount, uint48 preApprovalExpiry, uint48 authorizationExpiry, uint48 refundExpiry, uint16 minFeeBps, uint16 maxFeeBps, address feeReceiver, uint256 salt) paymentInfo, bytes data)',
  'function refund(tuple(address operator, address payer, address receiver, address token, uint120 maxAmount, uint48 preApprovalExpiry, uint48 authorizationExpiry, uint48 refundExpiry, uint16 minFeeBps, uint16 maxFeeBps, address feeReceiver, uint256 salt) paymentInfo, uint256 amount, address tokenCollector, bytes collectorData)',
  'function FEE_RECEIVER() view returns (address)',
  'function AUTHORIZE_PRE_ACTION_CONDITION() view returns (address)',
  'function CHARGE_PRE_ACTION_CONDITION() view returns (address)',
  'function CAPTURE_PRE_ACTION_CONDITION() view returns (address)',
  'function VOID_PRE_ACTION_CONDITION() view returns (address)',
  'function REFUND_PRE_ACTION_CONDITION() view returns (address)',
];

/**
 * The two AuthCaptureEscrow reads a v3 `refundInEscrow` makes before it sends
 * anything: the payment's hash, then its `capturableAmount`.
 */
const AUTH_CAPTURE_ESCROW_STATE_ABI = [
  'function getHash(tuple(address operator, address payer, address receiver, address token, uint120 maxAmount, uint48 preApprovalExpiry, uint48 authorizationExpiry, uint48 refundExpiry, uint16 minFeeBps, uint16 maxFeeBps, address feeReceiver, uint256 salt) paymentInfo) view returns (bytes32)',
  'function paymentState(bytes32 paymentInfoHash) view returns (bool hasCollectedPayment, uint120 capturableAmount, uint120 refundableAmount)',
];

/**
 * `refundInEscrow` on a v3 operator was given an amount other than the whole
 * `capturableAmount`. `void` takes no amount, so sending it would return more
 * than was asked. Nothing was sent. `errorCode` of the result.
 */
export const ESCROW_VOID_AMOUNT_MISMATCH = 'escrow_void_amount_mismatch';

/**
 * `refundInEscrow` on a v3 operator found `capturableAmount` = 0: nothing is
 * left to return. Nothing was sent. `errorCode` of the result.
 */
export const ESCROW_NOTHING_TO_VOID = 'escrow_nothing_to_void';

/**
 * The v3 operator has no code on the chain. A call to it would succeed and
 * move nothing, so the SDK does not send one. `errorCode` of the result.
 */
export const ESCROW_OPERATOR_NOT_DEPLOYED = 'escrow_operator_not_deployed';

/**
 * The call has no counterpart on the chain's operator generation (`charge` on
 * a v3 operator). Nothing was signed or sent. `errorCode` of the result.
 */
export const ESCROW_UNSUPPORTED_ON_GENERATION = 'escrow_unsupported_on_generation';

/**
 * Which PaymentOperator ABI a chain's escrow operator speaks.
 *
 * - `'v1'`: {@link OPERATOR_ABI} — `release(PaymentInfo, amount)` and
 *   `refundInEscrow(PaymentInfo, amount)`.
 * - `'v2'`: {@link OPERATOR_ABI_CREATE3} — the same two with a trailing
 *   `bytes data`.
 * - `'v3'`: {@link OPERATOR_ABI_V3} — `capture(PaymentInfo, amount, data)` and
 *   `void(PaymentInfo, data)`.
 */
export type EscrowOperatorGeneration = 'v1' | 'v2' | 'v3';

/**
 * Operator generation per chain — the single source the escrow client reads
 * to pick the operator ABI. A chain absent from this table is `'v1'`, which is
 * what a custom `options.contracts` on an unlisted chain has always used.
 */
export const ESCROW_OPERATOR_GENERATION: Record<number, EscrowOperatorGeneration> = {
  84532: 'v1',       // Base Sepolia
  8453: 'v1',        // Base
  11155111: 'v1',    // Ethereum Sepolia
  1: 'v1',           // Ethereum
  137: 'v1',         // Polygon
  42161: 'v1',       // Arbitrum
  42220: 'v1',       // Celo
  143: 'v1',         // Monad
  43114: 'v1',       // Avalanche
  10: 'v1',          // Optimism
  1187947933: 'v2',  // SKALE Base
  5042: 'v3',        // Arc
  5042002: 'v3',     // Arc Testnet
  4663: 'v3',        // Robinhood Chain
};

/** Operator generation of a chain; `'v1'` when the chain is not listed. */
export function getEscrowOperatorGeneration(chainId: number): EscrowOperatorGeneration {
  return ESCROW_OPERATOR_GENERATION[chainId] ?? 'v1';
}

/**
 * AdvancedEscrowClient provides the 5 Advanced Escrow flows via the
 * PaymentOperator contract on 9 supported EVM networks.
 *
 * Supported chains: Base (8453), Base Sepolia (84532), Ethereum (1),
 * Ethereum Sepolia (11155111), Polygon (137), Arbitrum (42161),
 * Optimism (10), Celo (42220), Monad (143), Avalanche (43114),
 * SKALE Base (1187947933), Arc (5042), Arc Testnet (5042002),
 * Robinhood Chain (4663, USDG: domain {@link USDC_DOMAIN_NAME} /
 * {@link USDC_DOMAIN_VERSION}).
 *
 * The operator ABI follows the chain's {@link ESCROW_OPERATOR_GENERATION}.
 * On Arc, Arc Testnet and Robinhood Chain (`'v3'`) `release` sends `capture`, `refundInEscrow`
 * sends `void` (whole capturable amount only), `refundPostEscrow` sends
 * `refund`, and `charge` refuses without signing or sending.
 *
 * Contract addresses are auto-resolved from the chain ID.
 * Pass custom contracts to override.
 *
 * Two signer modes (v2.36.0+):
 * - **Legacy**: Pass an ethers.Signer as the first argument.
 * - **OWS Wallet**: Pass a SigningWalletAdapter via `options.wallet`.
 *   The adapter signs transactions offline (no raw private key needed).
 *   Requires `rpcUrl` for transaction building and broadcast.
 *
 * @example Legacy mode (ethers.Signer)
 * ```typescript
 * import { ethers } from 'ethers';
 * import { AdvancedEscrowClient } from 'uvd-x402-sdk/backend';
 *
 * const provider = new ethers.JsonRpcProvider('https://mainnet.base.org');
 * const signer = new ethers.Wallet(process.env.KEY!, provider);
 * const client = new AdvancedEscrowClient(signer, { chainId: 8453 });
 * ```
 *
 * @example OWS Wallet mode (SigningWalletAdapter)
 * ```typescript
 * import * as ows from '@open-wallet-standard/core';
 * import { OWSWalletAdapter } from 'uvd-x402-sdk';
 * import { AdvancedEscrowClient } from 'uvd-x402-sdk/backend';
 *
 * const wallet = new OWSWalletAdapter(ows, { wallet: 'agent-treasury', network: 'base' });
 * const client = new AdvancedEscrowClient(null, {
 *   wallet,
 *   rpcUrl: 'https://mainnet.base.org',
 *   chainId: 8453,
 * });
 * await client.init();
 *
 * const pi = client.buildPaymentInfo('0xWorker...', '5000000', 'standard');
 * const auth = await client.authorize(pi);
 * const release = await client.release(pi);
 * ```
 */
export class AdvancedEscrowClient {
  private facilitatorUrl: string;
  private chainId: number;
  private gasLimit: number;
  private readonly timeout: number;
  private readonly retries: number | undefined;
  private contracts: AdvancedEscrowContracts;
  private signer: any; // ethers.Signer (legacy mode)
  private walletAdapter: import('../wallet').SigningWalletAdapter | null; // OWS mode (v2.36.0+)
  private rpcUrl: string | undefined;
  private payerAddress: string = '';

  /**
   * Create an AdvancedEscrowClient.
   *
   * Two modes of operation:
   *
   * 1. **Legacy (ethers.Signer)**: Pass an ethers Signer as the first argument.
   *    ```ts
   *    const client = new AdvancedEscrowClient(signer, { rpcUrl, chainId });
   *    ```
   *
   * 2. **OWS Wallet (SigningWalletAdapter)**: Pass `wallet` in options. The
   *    first argument is ignored (pass `null`). Requires `rpcUrl` for on-chain
   *    transaction building and broadcast.
   *    ```ts
   *    const wallet = new OWSWalletAdapter(ows, { wallet: 'agent-treasury' });
   *    const client = new AdvancedEscrowClient(null, { wallet, rpcUrl, chainId });
   *    ```
   *
   * @param signer - ethers.Signer instance (ignored when options.wallet is set)
   * @param options - Configuration options
   */
  constructor(signer: any, options: AdvancedEscrowClientOptions = {}) {
    this.walletAdapter = options.wallet || null;
    this.signer = this.walletAdapter ? null : signer;
    this.rpcUrl = options.rpcUrl;
    this.facilitatorUrl = (options.facilitatorUrl || 'https://facilitator.ultravioletadao.xyz').replace(/\/$/, '');
    this.chainId = options.chainId || 8453;
    this.gasLimit = options.gasLimit || 300000;
    this.timeout = options.timeout || ESCROW_TIMEOUT_MS[this.chainId] || DEFAULT_ESCROW_TIMEOUT_MS;
    this.retries = options.retries;
    bindStackKey(this, options);

    if (this.walletAdapter && !this.rpcUrl) {
      throw new Error(
        'AdvancedEscrowClient: rpcUrl is required when using a SigningWalletAdapter. ' +
        'The adapter signs transactions offline; an RPC provider is needed to build ' +
        'and broadcast them.'
      );
    }

    if (options.contracts) {
      this.contracts = options.contracts;
    } else {
      const resolved = ESCROW_CONTRACTS[this.chainId];
      if (!resolved) {
        throw new Error(
          `No escrow contracts found for chain ID ${this.chainId}. ` +
          `Supported chains: ${getEscrowSupportedChainIds().join(', ')}. ` +
          `Pass custom contracts via options.contracts to use an unsupported chain.`
        );
      }
      this.contracts = resolved;
    }
  }

  /**
   * Initialize the client (resolves payer address).
   * Call this before using any methods.
   */
  async init(): Promise<void> {
    if (this.walletAdapter) {
      this.payerAddress = this.walletAdapter.getAddress();
    } else {
      this.payerAddress = await this.signer.getAddress();
    }
  }

  /**
   * Build a PaymentInfo struct with appropriate timing for the task tier.
   *
   * @param receiver - Worker's wallet address
   * @param amount - Amount in token atomic units (e.g., '5000000' for $5 USDC)
   * @param tier - Task tier determines timing parameters
   * @param salt - Random salt (auto-generated if not provided). Returned in
   *   its canonical form, `0x` + 64 lowercase hex digits: `0x5eedc0de` comes
   *   back left-padded, and a string with no 0x throws
   *   (`canonicalEscrowSalt`).
   */
  buildPaymentInfo(
    receiver: string,
    amount: string,
    tier: AdvancedEscrowTaskTier = 'standard',
    salt?: string,
    opts?: {
      deadline?: number;
      reviewWindowSec?: number;
      /**
       * Fee bounds to sign, in basis points. Default
       * {@link DEFAULT_MIN_FEE_BPS} / {@link DEFAULT_MAX_FEE_BPS}. Override
       * only against an operator whose fee you have actually read on-chain —
       * `maxFeeBps` is a CEILING, so a value under the operator's own fee does
       * not shave the fee, it reverts the deposit.
       */
      minFeeBps?: number;
      maxFeeBps?: number;
    },
  ): AdvancedPaymentInfo {
    const now = Math.floor(Date.now() / 1000);
    const t = TIER_TIMINGS[tier];
    // The release window must outlast the REVIEW, not just the tier. `micro`
    // alone gives two hours; a buyer approving later gets
    // `AfterAuthorizationExpiry` on-chain — the release reverts and the worker
    // is not paid. Measured in production 2026-08-19: a release attempted 26.2
    // HOURS past expiry, 8 escrows stuck on one network in 24h.
    //
    // This comment used to add "and only the payer's `reclaim()` can move the
    // funds". That is FALSE and it is why those escrows were treated as lost:
    // `AuthCaptureEscrow.partialVoid` is `onlySender(operator)` — the operator
    // is the facilitator — pays the PAYER, and does not look at
    // `authorizationExpiry`. `refundViaFacilitator` reaches it with no gas and
    // no payer. Widening the window still matters: it is what pays the WORKER,
    // and a refund does not.
    //
    // buildEscrowPreAuth — the other escrow path in this same SDK — already
    // floors both windows this way and says why. This path never got the memo,
    // and it is the one the marketplace documents as recommended.
    const reviewWindow = opts?.reviewWindowSec ?? REVIEW_WINDOW_SEC;
    const reviewBase = Math.max(now, opts?.deadline ?? now);
    const authorizationExpiry = Math.max(now + t.auth, reviewBase + reviewWindow);
    const refundExpiry = Math.max(now + t.refund, authorizationExpiry + REFUND_WINDOW_SEC);
    // Use crypto-safe randomness (Node.js crypto or Web Crypto API). A given
    // salt and a generated one leave in the same canonical form.
    let generatedSalt: string;
    if (salt) {
      generatedSalt = canonicalEscrowSalt(salt);
    } else {
      const bytes = new Uint8Array(32);
      if (typeof globalThis.crypto !== 'undefined' && globalThis.crypto.getRandomValues) {
        globalThis.crypto.getRandomValues(bytes);
      } else {
        // Node.js fallback
        const nodeCrypto = require('crypto');
        const buf = nodeCrypto.randomBytes(32);
        bytes.set(new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength));
      }
      generatedSalt = canonicalEscrowSalt(bytes);
    }

    // Fee bounds come from ONE place — the same constants `buildEscrowPreAuth`
    // signs — because both build the same struct for the same contracts. This
    // path used to hardcode `maxFeeBps: 800`, below the SDK's own canonical
    // OPERATOR_FEE_BPS (1300). That is not a cheaper fee: `PaymentOperator`
    // compares protocolFee + operatorFee against this ceiling and reverts with
    // `FeeBoundsIncompatible` when it does not fit, so the deposit never opens
    // and nobody is paid.
    const minFeeBps = opts?.minFeeBps ?? DEFAULT_MIN_FEE_BPS;
    const maxFeeBps = opts?.maxFeeBps ?? DEFAULT_MAX_FEE_BPS;
    if (maxFeeBps < minFeeBps) {
      throw new Error(`maxFeeBps=${maxFeeBps} is below minFeeBps=${minFeeBps}`);
    }
    if (maxFeeBps < OPERATOR_FEE_BPS) {
      // Fail here, where the caller can still choose, rather than on-chain
      // after the payer has signed. Same guard buildEscrowPreAuth applies.
      throw new Error(
        `maxFeeBps=${maxFeeBps} cannot cover the operator's ${OPERATOR_FEE_BPS} ` +
          `bps fee — the on-chain authorize would revert with FeeBoundsIncompatible. ` +
          `Read the fee off your operator before overriding it.`,
      );
    }

    return {
      operator: this.contracts.operator,
      receiver,
      token: this.contracts.usdc,
      maxAmount: amount,
      preApprovalExpiry: now + t.pre,
      authorizationExpiry,
      refundExpiry,
      minFeeBps,
      maxFeeBps,
      feeReceiver: this.contracts.operator,
      salt: generatedSalt,
    };
  }

  /**
   * Compute the correct nonce (with PAYMENT_INFO_TYPEHASH).
   * Matches the on-chain AuthCaptureEscrow nonce derivation.
   */
  private async computeNonce(paymentInfo: AdvancedPaymentInfo): Promise<string> {
    // Dynamic import of ethers to avoid hard dependency at module level
    const { ethers } = await import('ethers');

    const piTuple = ethers.AbiCoder.defaultAbiCoder().encode(
      ['bytes32', 'tuple(address,address,address,address,uint120,uint48,uint48,uint48,uint16,uint16,address,uint256)'],
      [
        PAYMENT_INFO_TYPEHASH,
        [
          paymentInfo.operator,
          ZERO_ADDRESS, // payer = 0 for payer-agnostic hash
          paymentInfo.receiver,
          paymentInfo.token,
          paymentInfo.maxAmount,
          paymentInfo.preApprovalExpiry,
          paymentInfo.authorizationExpiry,
          paymentInfo.refundExpiry,
          paymentInfo.minFeeBps,
          paymentInfo.maxFeeBps,
          paymentInfo.feeReceiver,
          // Not the raw value: ethers reads "12345" as DECIMAL, while
          // computeEscrowNonce and the lifecycle order read the salt through
          // canonicalEscrowSalt. One escrow, one nonce.
          canonicalEscrowSalt(paymentInfo.salt),
        ],
      ],
    );
    const piHash = ethers.keccak256(piTuple);

    const finalEncoded = ethers.AbiCoder.defaultAbiCoder().encode(
      ['uint256', 'address', 'bytes32'],
      [this.chainId, this.contracts.escrow, piHash],
    );
    return ethers.keccak256(finalEncoded);
  }

  /**
   * Sign ReceiveWithAuthorization for ERC-3009.
   *
   * Uses SigningWalletAdapter.signTypedData() when in OWS mode,
   * or ethers Signer.signTypedData() in legacy mode.
   */
  private async signErc3009(auth: Record<string, string>): Promise<string> {
    const domain = {
      name: USDC_DOMAIN_NAME[this.chainId] || 'USD Coin',
      version: Object.hasOwn(USDC_DOMAIN_VERSION, this.chainId) ? USDC_DOMAIN_VERSION[this.chainId] : '2',
      chainId: this.chainId,
      verifyingContract: this.contracts.usdc,
    };

    const types = {
      ReceiveWithAuthorization: [
        { name: 'from', type: 'address' },
        { name: 'to', type: 'address' },
        { name: 'value', type: 'uint256' },
        { name: 'validAfter', type: 'uint256' },
        { name: 'validBefore', type: 'uint256' },
        { name: 'nonce', type: 'bytes32' },
      ],
    };

    const message = {
      from: auth.from,
      to: auth.to,
      value: auth.value,
      validAfter: auth.validAfter,
      validBefore: auth.validBefore,
      nonce: auth.nonce,
    };

    // OWS wallet adapter mode: serialize to JSON and use adapter.signTypedData()
    if (this.walletAdapter) {
      const typedData = JSON.stringify({
        domain,
        types,
        primaryType: 'ReceiveWithAuthorization',
        message,
      });
      const result = await this.walletAdapter.signTypedData(typedData);
      return result.signature;
    }

    // Legacy ethers.Signer mode
    return this.signer.signTypedData(domain, types, message);
  }

  /**
   * Build the on-chain PaymentInfo tuple for contract calls.
   */
  private buildTuple(pi: AdvancedPaymentInfo): any[] {
    return [
      pi.operator,
      this.payerAddress,
      pi.receiver,
      pi.token,
      pi.maxAmount,
      pi.preApprovalExpiry,
      pi.authorizationExpiry,
      pi.refundExpiry,
      pi.minFeeBps,
      pi.maxFeeBps,
      pi.feeReceiver,
      canonicalEscrowSalt(pi.salt),
    ];
  }

  /**
   * AUTHORIZE: Lock funds in escrow via the facilitator.
   *
   * Sends an ERC-3009 ReceiveWithAuthorization to the facilitator,
   * which calls PaymentOperator.authorize() on-chain.
   */
  async authorize(paymentInfo: AdvancedPaymentInfo): Promise<AdvancedAuthorizationResult> {
    if (!this.payerAddress) await this.init();

    try {
      // What goes out, and what the caller gets back to release or refund
      // with: the same paymentInfo, its salt in the canonical form x402-rs
      // reads (FixedBytes<32>). A number or a short hex used to leave as given.
      const wirePaymentInfo = { ...paymentInfo, salt: canonicalEscrowSalt(paymentInfo.salt) };
      const nonce = await this.computeNonce(paymentInfo);

      const auth = {
        from: this.payerAddress,
        to: this.contracts.tokenCollector,
        value: paymentInfo.maxAmount,
        validAfter: '0',
        validBefore: String(paymentInfo.preApprovalExpiry),
        nonce,
      };
      const signature = await this.signErc3009(auth);

      const payload = {
        x402Version: 2,
        scheme: 'escrow',
        payload: {
          authorization: auth,
          signature,
          paymentInfo: wirePaymentInfo,
        },
        paymentRequirements: {
          scheme: 'escrow',
          network: `eip155:${this.chainId}`,
          maxAmountRequired: paymentInfo.maxAmount,
          asset: this.contracts.usdc,
          payTo: paymentInfo.receiver,
          extra: {
            escrowAddress: this.contracts.escrow,
            operatorAddress: this.contracts.operator,
            tokenCollector: this.contracts.tokenCollector,
          },
        },
      };

      const controller = new AbortController();
      const timeoutId = setTimeout(() => controller.abort(), this.timeout);

      try {
        const response = await stackKeyFetch(this, `${this.facilitatorUrl}/settle`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(payload),
          signal: controller.signal,
        });
        clearTimeout(timeoutId);
        const result = await response.json();

        if (result.success) {
          return {
            success: true,
            transactionHash: result.transaction,
            paymentInfo: wirePaymentInfo,
            salt: wirePaymentInfo.salt,
          };
        }
        const evidence = paymentReconciliationFields(result, 'settle');
        return {
          success: false,
          error: evidence?.errorCode ?? settlementErrorReason(result) ?? result.errorReason,
          ...(evidence?.transaction !== undefined ? { transactionHash: evidence.transaction } : {}),
        };
      } catch (fetchErr: any) {
        clearTimeout(timeoutId);

        // On timeout, check on-chain state as fallback
        if (fetchErr.name === 'AbortError') {
          try {
            const state = await this.queryEscrowState(wirePaymentInfo);
            if (state.capturableAmount && BigInt(state.capturableAmount) > 0n) {
              return {
                success: true,
                paymentInfo: wirePaymentInfo,
                salt: wirePaymentInfo.salt,
              };
            }
          } catch { /* fallback query failed, report original timeout */ }
          return { success: false, error: `Authorize timed out after ${this.timeout}ms. On-chain state could not confirm escrow lock.` };
        }
        throw fetchErr;
      }
    } catch (e: any) {
      return { success: false, error: e.message || String(e) };
    }
  }

  /**
   * RELEASE: Capture escrowed funds to receiver (worker gets paid).
   *
   * Calls PaymentOperator.release() -> escrow.capture()
   *
   * On a `'v3'` operator (Arc, Arc Testnet, Robinhood Chain) it calls
   * `PaymentOperator.capture(paymentInfo, amount, 0x)` instead, after checking
   * that the operator has code ({@link ESCROW_OPERATOR_NOT_DEPLOYED}).
   *
   * @param paymentInfo - PaymentInfo from the authorize step
   * @param amount - Amount to release (defaults to maxAmount)
   */
  async release(paymentInfo: AdvancedPaymentInfo, amount?: string): Promise<AdvancedTransactionResult> {
    if (!this.payerAddress) await this.init();

    try {
      const { ethers } = await import('ethers');
      const generation = getEscrowOperatorGeneration(this.chainId);
      const isCreate3 = generation === 'v2';
      const abi = isCreate3 ? OPERATOR_ABI_CREATE3 : OPERATOR_ABI;
      const amt = amount || paymentInfo.maxAmount;
      const tuple = this.buildTuple(paymentInfo);

      if (generation === 'v3') {
        return await this.sendV3OperatorCall(ethers, this.v3Provider(ethers), 'capture', [tuple, amt, '0x']);
      }

      // OWS wallet adapter mode: build unsigned TX, sign via adapter, broadcast
      if (this.walletAdapter) {
        return this.sendViaAdapter(ethers, abi, (iface) => {
          return isCreate3
            ? iface.encodeFunctionData('release', [tuple, amt, '0x'])
            : iface.encodeFunctionData('release', [tuple, amt]);
        });
      }

      // Legacy ethers.Signer mode: contract sends directly
      const contract = new ethers.Contract(this.contracts.operator, abi, this.signer);
      const tx = isCreate3
        ? await contract.release(tuple, amt, '0x', { gasLimit: this.gasLimit })
        : await contract.release(tuple, amt, { gasLimit: this.gasLimit });
      const receipt = await tx.wait();

      return {
        success: receipt.status === 1,
        transactionHash: receipt.hash,
        gasUsed: Number(receipt.gasUsed),
        error: receipt.status !== 1 ? 'Transaction reverted' : undefined,
      };
    } catch (e: any) {
      return { success: false, error: e.message || String(e) };
    }
  }

  /**
   * REFUND IN ESCROW: Return escrowed funds to payer (cancel task).
   *
   * Calls PaymentOperator.refundInEscrow() -> escrow.partialVoid()
   *
   * On a `'v3'` operator (Arc, Arc Testnet, Robinhood Chain) it calls
   * `PaymentOperator.void(paymentInfo, 0x)`, which takes no amount and returns
   * the WHOLE `capturableAmount`. So it first reads that amount on-chain
   * (`AuthCaptureEscrow.getHash` + `paymentState`) and sends only when
   * `amount` equals it. Otherwise nothing is sent and `errorCode` says why:
   * {@link ESCROW_NOTHING_TO_VOID} when it is 0,
   * {@link ESCROW_VOID_AMOUNT_MISMATCH} for any other amount. To return part
   * of an escrow on v3, `release` the part the receiver keeps, then
   * `refundInEscrow` what is left.
   *
   * @param paymentInfo - PaymentInfo from the authorize step
   * @param amount - Amount to refund (defaults to maxAmount)
   */
  async refundInEscrow(paymentInfo: AdvancedPaymentInfo, amount?: string): Promise<AdvancedTransactionResult> {
    if (!this.payerAddress) await this.init();

    try {
      const { ethers } = await import('ethers');
      const generation = getEscrowOperatorGeneration(this.chainId);
      const isCreate3 = generation === 'v2';
      const abi = isCreate3 ? OPERATOR_ABI_CREATE3 : OPERATOR_ABI;
      const amt = amount || paymentInfo.maxAmount;
      const tuple = this.buildTuple(paymentInfo);

      if (generation === 'v3') {
        return await this.voidWholeCapturable(ethers, tuple, amt);
      }

      // OWS wallet adapter mode: build unsigned TX, sign via adapter, broadcast
      if (this.walletAdapter) {
        return this.sendViaAdapter(ethers, abi, (iface) => {
          return isCreate3
            ? iface.encodeFunctionData('refundInEscrow', [tuple, amt, '0x'])
            : iface.encodeFunctionData('refundInEscrow', [tuple, amt]);
        });
      }

      // Legacy ethers.Signer mode
      const contract = new ethers.Contract(this.contracts.operator, abi, this.signer);
      const tx = isCreate3
        ? await contract.refundInEscrow(tuple, amt, '0x', { gasLimit: this.gasLimit })
        : await contract.refundInEscrow(tuple, amt, { gasLimit: this.gasLimit });
      const receipt = await tx.wait();

      return {
        success: receipt.status === 1,
        transactionHash: receipt.hash,
        gasUsed: Number(receipt.gasUsed),
        error: receipt.status !== 1 ? 'Transaction reverted' : undefined,
      };
    } catch (e: any) {
      return { success: false, error: e.message || String(e) };
    }
  }

  // ==========================================================================
  // GASLESS FACILITATOR METHODS
  // ==========================================================================

  /**
   * GASLESS RELEASE: Release escrowed funds via the facilitator.
   *
   * Instead of calling the PaymentOperator contract directly (which requires
   * gas), this sends a release request to the facilitator, which submits
   * the transaction on your behalf.
   *
   * @param paymentInfo - PaymentInfo from the authorize step
   * @param amount - Amount to release in atomic units (defaults to maxAmount)
   * @returns Transaction result from the facilitator
   *
   * @example
   * ```typescript
   * const pi = client.buildPaymentInfo('0xWorker...', '5000000', 'standard');
   * await client.authorize(pi);
   * // Worker completes task...
   * const result = await client.releaseViaFacilitator(pi);
   * console.log(result.transactionHash);
   * ```
   *
   * @example Signed release (the payer proves the release is theirs to ask for)
   * ```typescript
   * await client.releaseViaFacilitator(pi, undefined, {
   *   lifecycleSigner: payerWallet,   // EnvKeyAdapter, OWS, wagmiLifecycleSigner(...)
   * });
   * ```
   *
   * @example Transporting an order the publisher signed in their browser
   * ```typescript
   * // The browser sent back a signature over a document THIS backend built.
   * const lifecycleAuth = lifecycleAuthFromSignature(typedData, signature, payer);
   * await client.releaseViaFacilitator(pi, amount, { lifecycleAuth });
   * ```
   */
  async releaseViaFacilitator(
    paymentInfo: AdvancedPaymentInfo,
    amount?: string,
    options?: LifecycleAuthOptions,
  ): Promise<AdvancedTransactionResult> {
    if (!this.payerAddress) await this.init();

    try {
      const wirePaymentInfo = {
        operator: paymentInfo.operator,
        receiver: paymentInfo.receiver,
        token: paymentInfo.token,
        maxAmount: paymentInfo.maxAmount,
        preApprovalExpiry: paymentInfo.preApprovalExpiry,
        authorizationExpiry: paymentInfo.authorizationExpiry,
        refundExpiry: paymentInfo.refundExpiry,
        minFeeBps: paymentInfo.minFeeBps,
        maxFeeBps: paymentInfo.maxFeeBps,
        feeReceiver: paymentInfo.feeReceiver,
        // x402-rs reads FixedBytes<32>: a number or a short hex is rejected
        // there, and this release would never go out.
        salt: canonicalEscrowSalt(paymentInfo.salt),
      };
      const releaseAmount = amount || paymentInfo.maxAmount;

      // The signed lifecycle order: signed here from a `lifecycleSigner`, or
      // handed over already signed as `lifecycleAuth`. With NEITHER the payload
      // goes out byte-for-byte as it did before — the facilitator's default
      // mode does not look at the field at all.
      const lifecycleAuth = await resolveLifecycleAuth('release', options, {
        paymentInfo: wirePaymentInfo,
        payer: this.payerAddress,
        amount: releaseAmount,
        chainId: this.chainId,
      });

      const payload = {
        x402Version: 2,
        scheme: 'escrow',
        action: 'release',
        payload: {
          paymentInfo: wirePaymentInfo,
          payer: this.payerAddress,
          amount: releaseAmount,
          ...(lifecycleAuth ? { lifecycleAuth } : {}),
        },
        paymentRequirements: {
          scheme: 'escrow',
          network: `eip155:${this.chainId}`,
          extra: {
            escrowAddress: this.contracts.escrow,
            operatorAddress: this.contracts.operator,
            tokenCollector: this.contracts.tokenCollector,
          },
        },
      };

      try {
        // A 503 from the writer lease is NOT a refused release. The facilitator
        // never reached the chain, so the escrow still holds every token and
        // the same request is the right thing to send again. Reading it as a
        // refusal is how a recoverable escrow gets written off.
        const { response, error } = await facilitatorFetch(
          `${this.facilitatorUrl}/settle`,
          {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(payload),
          },
          { timeoutMs: this.timeout, retries: this.retries, fetchImpl: stackKeyFetcher(this) },
        );
        if (error) {
          return {
            success: false, error: readSettlementErrorReason(error.body) ?? error.error, ...failureFields(error),
          };
        }
        const result = await response.json();

        if (result.success) {
          return {
            success: true,
            transactionHash: result.transaction || result.transactionHash || result.transaction_hash,
          };
        }
        // Parity with the Python SDK (2026-08-22): a last-resort message that
        // says only "Release failed" is the same dead end as an empty string —
        // name the status and what the body DID carry so the caller has a
        // thread to pull. Divergence between the two SDKs is exactly what let
        // the escrow-window bug live in one of them for weeks.
        const evidence = paymentReconciliationFields(result, 'settle');
        return {
          ...evidence,
          success: false,
          error:
            settlementErrorReason(result) ||
            result.errorReason ||
            result.error ||
            evidence?.errorCode ||
            `Release refused with no reason (HTTP ${response.status}, body keys: ${Object.keys(result ?? {}).sort().join(', ') || 'none'})`,
        };
      } catch (fetchErr: any) {
        // On timeout, check on-chain state as fallback
        if (fetchErr.name === 'AbortError') {
          try {
            const state = await this.queryEscrowState(paymentInfo);
            if (state.capturableAmount === '0' && state.hasCollectedPayment) {
              return { success: true };
            }
          } catch { /* fallback query failed */ }
          return { success: false, error: `Gasless release timed out after ${this.timeout}ms. Check escrow state on-chain.` };
        }
        throw fetchErr;
      }
    } catch (e: any) {
      return { success: false, error: e.message || String(e) };
    }
  }

  /**
   * GASLESS REFUND: return escrowed funds to the payer via the facilitator.
   *
   * Sends `action: "refundInEscrow"` to `POST /settle`; the facilitator's
   * PaymentOperator calls `AuthCaptureEscrow.partialVoid`.
   *
   * # This is how an EXPIRED escrow is recovered
   *
   * A widely repeated claim — including in this SDK's own comments until now —
   * says that once `authorizationExpiry` passes, only the payer's `reclaim()`
   * can move the funds. **That is false, and believing it has left real money
   * stranded.**
   *
   * Read the contract (`AuthCaptureEscrow.sol`):
   *
   * - `partialVoid` is `onlySender(paymentInfo.operator)` — the operator is the
   *   FACILITATOR, not the payer — it sends the tokens **to the payer**, and it
   *   **does not check `authorizationExpiry` at all**. It works before expiry
   *   and after it, and the payer never has to appear.
   * - `reclaim` is `onlySender(paymentInfo.payer)` and only after expiry. It is
   *   a payer's self-service escape hatch, which is why this facilitator does
   *   not expose it — **not** the only way out.
   *
   * So a release that reverted with `AfterAuthorizationExpiry` is recoverable
   * from here, with no gas and no cooperation from the payer. Get the amount
   * from {@link queryEscrowState}'s `capturableAmount`.
   *
   * # A refusal that is not a refusal
   *
   * Check `retryable` before writing an escrow off. A `503` means the
   * facilitator never reached the chain — the escrow is untouched and the same
   * request should be sent again.
   *
   * @param paymentInfo - PaymentInfo from the authorize step
   * @param amount - Amount to refund in atomic units (defaults to maxAmount).
   *   For a stuck escrow pass `capturableAmount` from {@link queryEscrowState}.
   * @returns Transaction result from the facilitator
   *
   * @example Recovering an escrow whose release window already closed
   * ```typescript
   * const state = await client.queryEscrowState(pi);
   * if (state.capturableAmount !== '0') {
   *   // No payer needed, no gas, and expiry is irrelevant to partialVoid.
   *   const result = await client.refundViaFacilitator(pi, state.capturableAmount);
   *   if (!result.success && result.retryable) {
   *     // No verdict was reached. The funds are still there; send it again.
   *   }
   * }
   * ```
   */
  async refundViaFacilitator(
    paymentInfo: AdvancedPaymentInfo,
    amount?: string,
    options?: LifecycleAuthOptions,
  ): Promise<AdvancedTransactionResult> {
    if (!this.payerAddress) await this.init();

    try {
      const wirePaymentInfo = {
        operator: paymentInfo.operator,
        receiver: paymentInfo.receiver,
        token: paymentInfo.token,
        maxAmount: paymentInfo.maxAmount,
        preApprovalExpiry: paymentInfo.preApprovalExpiry,
        authorizationExpiry: paymentInfo.authorizationExpiry,
        refundExpiry: paymentInfo.refundExpiry,
        minFeeBps: paymentInfo.minFeeBps,
        maxFeeBps: paymentInfo.maxFeeBps,
        feeReceiver: paymentInfo.feeReceiver,
        salt: canonicalEscrowSalt(paymentInfo.salt),
      };
      const refundAmount = amount || paymentInfo.maxAmount;

      // Same optional order as `releaseViaFacilitator`, with the caveat that
      // the accepted signers differ: the receiver, the operator owner, or the
      // payer once `authorizationExpiry` has passed.
      const lifecycleAuth = await resolveLifecycleAuth('refundInEscrow', options, {
        paymentInfo: wirePaymentInfo,
        payer: this.payerAddress,
        amount: refundAmount,
        chainId: this.chainId,
      });

      const payload = {
        x402Version: 2,
        scheme: 'escrow',
        action: 'refundInEscrow',
        payload: {
          paymentInfo: wirePaymentInfo,
          payer: this.payerAddress,
          amount: refundAmount,
          ...(lifecycleAuth ? { lifecycleAuth } : {}),
        },
        paymentRequirements: {
          scheme: 'escrow',
          network: `eip155:${this.chainId}`,
          extra: {
            escrowAddress: this.contracts.escrow,
            operatorAddress: this.contracts.operator,
            tokenCollector: this.contracts.tokenCollector,
          },
        },
      };

      try {
        // The non-2xx branch used to be missing entirely: `response.json()` on
        // a 503 body yields `{error, reason}`, `result.success` is undefined,
        // and the refund was reported as failed. That is a recoverable escrow
        // declared lost on a facilitator hiccup.
        const { response, error } = await facilitatorFetch(
          `${this.facilitatorUrl}/settle`,
          {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(payload),
          },
          { timeoutMs: this.timeout, retries: this.retries, fetchImpl: stackKeyFetcher(this) },
        );
        if (error) {
          return {
            success: false, error: readSettlementErrorReason(error.body) ?? error.error, ...failureFields(error),
          };
        }
        const result = await response.json();

        if (result.success) {
          return {
            success: true,
            transactionHash: result.transaction || result.transactionHash || result.transaction_hash,
          };
        }
        const evidence = paymentReconciliationFields(result, 'settle');
        return {
          ...evidence,
          success: false,
          error:
            settlementErrorReason(result) ||
            result.errorReason ||
            result.error ||
            evidence?.errorCode ||
            `Refund refused with no reason (HTTP ${response.status}, body keys: ${Object.keys(result ?? {}).sort().join(', ') || 'none'})`,
        };
      } catch (fetchErr: any) {
        // On timeout, check on-chain state as fallback
        if (fetchErr.name === 'AbortError') {
          try {
            const state = await this.queryEscrowState(paymentInfo);
            if (state.refundableAmount === '0') {
              return { success: true };
            }
          } catch { /* fallback query failed */ }
          return { success: false, error: `Gasless refund timed out after ${this.timeout}ms. Check escrow state on-chain.` };
        }
        throw fetchErr;
      }
    } catch (e: any) {
      return { success: false, error: e.message || String(e) };
    }
  }

  /**
   * QUERY ESCROW STATE: Read on-chain escrow state via the facilitator.
   *
   * This is a read-only operation that queries the facilitator for the
   * current escrow state without requiring gas or a signer.
   *
   * @param paymentInfo - PaymentInfo to query state for
   * @returns Escrow state including capturable/refundable amounts
   *
   * @example
   * ```typescript
   * const pi = client.buildPaymentInfo('0xWorker...', '5000000', 'standard');
   * await client.authorize(pi);
   *
   * const state = await client.queryEscrowState(pi);
   * console.log(`Capturable: ${state.capturableAmount}`);
   * console.log(`Refundable: ${state.refundableAmount}`);
   * console.log(`Already collected: ${state.hasCollectedPayment}`);
   * ```
   */
  async queryEscrowState(paymentInfo: AdvancedPaymentInfo): Promise<EscrowStateResponse> {
    if (!this.payerAddress) await this.init();

    const payload = {
      paymentInfo: {
        operator: paymentInfo.operator,
        receiver: paymentInfo.receiver,
        token: paymentInfo.token,
        maxAmount: paymentInfo.maxAmount,
        preApprovalExpiry: paymentInfo.preApprovalExpiry,
        authorizationExpiry: paymentInfo.authorizationExpiry,
        refundExpiry: paymentInfo.refundExpiry,
        minFeeBps: paymentInfo.minFeeBps,
        maxFeeBps: paymentInfo.maxFeeBps,
        feeReceiver: paymentInfo.feeReceiver,
        salt: canonicalEscrowSalt(paymentInfo.salt),
      },
      payer: this.payerAddress,
      network: `eip155:${this.chainId}`,
      extra: {
        escrowAddress: this.contracts.escrow,
        operatorAddress: this.contracts.operator,
        tokenCollector: this.contracts.tokenCollector,
      },
    };

    const response = await stackKeyFetch(this, `${this.facilitatorUrl}/escrow/state`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    });

    if (!response.ok) {
      const errorText = await response.text();
      throw new Error(`Escrow state query failed: ${response.status} - ${errorText}`);
    }

    return await response.json() as EscrowStateResponse;
  }

  /**
   * CHARGE: Direct instant payment (no escrow hold).
   *
   * Calls PaymentOperator.charge() -> escrow.charge()
   * Funds go directly from payer to receiver.
   *
   * Not available on a `'v3'` operator (Arc, Arc Testnet, Robinhood Chain): it returns
   * {@link ESCROW_UNSUPPORTED_ON_GENERATION} without signing or sending.
   *
   * @param paymentInfo - PaymentInfo with receiver and amount
   * @param amount - Amount to charge (defaults to maxAmount)
   */
  async charge(paymentInfo: AdvancedPaymentInfo, amount?: string): Promise<AdvancedTransactionResult> {
    const unsupported = this.unsupportedOnV3('charge');
    if (unsupported) return unsupported;
    if (!this.payerAddress) await this.init();

    try {
      const { ethers } = await import('ethers');
      const nonce = await this.computeNonce(paymentInfo);
      const amt = amount || paymentInfo.maxAmount;

      const auth = {
        from: this.payerAddress,
        to: this.contracts.tokenCollector,
        value: String(amt),
        validAfter: '0',
        validBefore: String(paymentInfo.preApprovalExpiry),
        nonce,
      };
      const signature = await this.signErc3009(auth);
      // Pass raw signature bytes as collectorData (ethers handles hex -> bytes)
      const collectorData = ethers.getBytes(signature);

      const tuple = this.buildTuple(paymentInfo);

      // OWS wallet adapter mode
      if (this.walletAdapter) {
        return this.sendViaAdapter(ethers, OPERATOR_ABI, (iface) => {
          return iface.encodeFunctionData('charge', [
            tuple, amt, this.contracts.tokenCollector, collectorData,
          ]);
        });
      }

      // Legacy ethers.Signer mode
      const contract = new ethers.Contract(this.contracts.operator, OPERATOR_ABI, this.signer);
      const tx = await contract.charge(
        tuple,
        amt,
        this.contracts.tokenCollector,
        collectorData,
        { gasLimit: this.gasLimit },
      );
      const receipt = await tx.wait();

      return {
        success: receipt.status === 1,
        transactionHash: receipt.hash,
        gasUsed: Number(receipt.gasUsed),
        error: receipt.status !== 1 ? 'Transaction reverted' : undefined,
      };
    } catch (e: any) {
      return { success: false, error: e.message || String(e) };
    }
  }

  /**
   * REFUND POST ESCROW: Dispute refund after funds were released.
   *
   * Calls PaymentOperator.refundPostEscrow() -> escrow.refund()
   *
   * WARNING: NOT FUNCTIONAL IN PRODUCTION (as of 2026-02-03).
   * The protocol team has not implemented the required tokenCollector
   * contract. This call will fail on-chain.
   *
   * For dispute resolution, use refundInEscrow() instead: keep funds
   * in escrow and refund before releasing. This guarantees funds are
   * available and under arbiter control.
   *
   * Kept for future use when tokenCollector is implemented.
   *
   * On a `'v3'` operator (Arc, Arc Testnet, Robinhood Chain) it calls
   * `PaymentOperator.refund(paymentInfo, amount, tokenCollector, collectorData)`
   * -> escrow.refund(), the same arguments, after checking that the operator
   * has code ({@link ESCROW_OPERATOR_NOT_DEPLOYED}).
   *
   * @param paymentInfo - PaymentInfo from the original authorization
   * @param amount - Amount to refund (defaults to maxAmount)
   * @param tokenCollector - Address of token collector for refund sourcing
   * @param collectorData - Data for the token collector
   */
  async refundPostEscrow(
    paymentInfo: AdvancedPaymentInfo,
    amount?: string,
    tokenCollector?: string,
    collectorData?: string,
  ): Promise<AdvancedTransactionResult> {
    if (!this.payerAddress) await this.init();

    try {
      const { ethers } = await import('ethers');
      const amt = amount || paymentInfo.maxAmount;
      const tuple = this.buildTuple(paymentInfo);

      if (getEscrowOperatorGeneration(this.chainId) === 'v3') {
        return await this.sendV3OperatorCall(ethers, this.v3Provider(ethers), 'refund', [
          tuple, amt, tokenCollector || ZERO_ADDRESS, collectorData || '0x',
        ]);
      }

      // OWS wallet adapter mode
      if (this.walletAdapter) {
        return this.sendViaAdapter(ethers, OPERATOR_ABI, (iface) => {
          return iface.encodeFunctionData('refundPostEscrow', [
            tuple, amt, tokenCollector || ZERO_ADDRESS, collectorData || '0x',
          ]);
        });
      }

      // Legacy ethers.Signer mode
      const contract = new ethers.Contract(this.contracts.operator, OPERATOR_ABI, this.signer);
      const tx = await contract.refundPostEscrow(
        tuple,
        amt,
        tokenCollector || ZERO_ADDRESS,
        collectorData || '0x',
        { gasLimit: this.gasLimit },
      );
      const receipt = await tx.wait();

      return {
        success: receipt.status === 1,
        transactionHash: receipt.hash,
        gasUsed: Number(receipt.gasUsed),
        error: receipt.status !== 1 ? 'Transaction reverted' : undefined,
      };
    } catch (e: any) {
      return { success: false, error: e.message || String(e) };
    }
  }

  // ==========================================================================
  // INTERNAL: 'v3' operator (Arc, Arc Testnet, Robinhood Chain)
  // ==========================================================================

  /** The refusal of a call a 'v3' operator does not have, or null elsewhere. */
  private unsupportedOnV3(method: 'charge'): AdvancedTransactionResult | null {
    if (getEscrowOperatorGeneration(this.chainId) !== 'v3') return null;
    return {
      success: false,
      errorCode: ESCROW_UNSUPPORTED_ON_GENERATION,
      error:
        `${method} is not available on the v3 escrow operator of chain ${this.chainId} ` +
        `(OPERATOR_ABI_V3). Nothing was signed or sent.`,
    };
  }

  /** The provider a 'v3' call reads with before it sends anything. */
  private v3Provider(ethersModule: any): any {
    const provider = this.walletAdapter
      ? new ethersModule.JsonRpcProvider(this.rpcUrl)
      : this.signer?.provider;
    if (!provider) {
      throw new Error(
        `AdvancedEscrowClient: chain ${this.chainId} uses a v3 escrow operator, which is read ` +
          'on-chain before any call; the signer has no provider to read with.',
      );
    }
    return provider;
  }

  /**
   * Send one OPERATOR_ABI_V3 call, once the operator is known to have code.
   * A call to an address with no code succeeds and moves nothing, and would be
   * reported as a success.
   */
  private async sendV3OperatorCall(
    ethersModule: any,
    provider: any,
    method: 'capture' | 'void' | 'refund',
    args: unknown[],
  ): Promise<AdvancedTransactionResult> {
    const code: string = await provider.getCode(this.contracts.operator);
    if (!code || code === '0x') {
      return {
        success: false,
        errorCode: ESCROW_OPERATOR_NOT_DEPLOYED,
        error:
          `The escrow operator ${this.contracts.operator} has no code on chain ${this.chainId}. ` +
          'Nothing was sent.',
      };
    }

    if (this.walletAdapter) {
      return await this.sendViaAdapter(ethersModule, OPERATOR_ABI_V3, (iface) =>
        iface.encodeFunctionData(method, args),
      );
    }

    const contract = new ethersModule.Contract(this.contracts.operator, OPERATOR_ABI_V3, this.signer);
    const tx = await contract.getFunction(method)(...args, { gasLimit: this.gasLimit });
    const receipt = await tx.wait();

    return {
      success: receipt.status === 1,
      transactionHash: receipt.hash,
      gasUsed: Number(receipt.gasUsed),
      error: receipt.status !== 1 ? 'Transaction reverted' : undefined,
    };
  }

  /**
   * `refundInEscrow` on a 'v3' operator: `void` returns the whole capturable
   * amount, so it is sent only when that is exactly what was asked for.
   */
  private async voidWholeCapturable(
    ethersModule: any,
    tuple: any[],
    amount: string,
  ): Promise<AdvancedTransactionResult> {
    // A number above 2**53 - 1 was rounded on its way in; compared against
    // the chain it could match a capturable amount the caller never asked for.
    const requested = toUint(amount, 'refundInEscrow amount', 'INVALID_AMOUNT');
    if (requested <= 0n) {
      return { success: false, error: `refundInEscrow amount must be positive, got ${amount}. Nothing was sent.` };
    }

    const provider = this.v3Provider(ethersModule);
    const escrow = new ethersModule.Contract(this.contracts.escrow, AUTH_CAPTURE_ESCROW_STATE_ABI, provider);
    const paymentInfoHash = await escrow.getHash(tuple);
    const [, capturable] = await escrow.paymentState(paymentInfoHash);
    const capturableAmount = BigInt(capturable);

    if (capturableAmount === 0n) {
      return {
        success: false,
        errorCode: ESCROW_NOTHING_TO_VOID,
        error:
          `Nothing to void on chain ${this.chainId}: capturableAmount is 0 for payment ` +
          `${paymentInfoHash}. Nothing was sent.`,
      };
    }
    if (requested !== capturableAmount) {
      return {
        success: false,
        errorCode: ESCROW_VOID_AMOUNT_MISMATCH,
        error:
          `refundInEscrow asked for ${requested} but the v3 operator's void() returns the whole ` +
          `capturableAmount, ${capturableAmount}. Pass ${capturableAmount}, or release the part the ` +
          'receiver keeps first. Nothing was sent.',
      };
    }

    return await this.sendV3OperatorCall(ethersModule, provider, 'void', [tuple, '0x']);
  }

  // ==========================================================================
  // INTERNAL: Adapter-based transaction signing and broadcast
  // ==========================================================================

  /**
   * Build an unsigned transaction, sign via SigningWalletAdapter, and broadcast.
   *
   * Used by release(), refundInEscrow(), charge(), refundPostEscrow() when
   * operating in OWS wallet adapter mode. The adapter signs the serialized
   * transaction offline; the RPC provider broadcasts the signed raw TX.
   *
   * @param ethersModule - ethers namespace (from `const { ethers } = await import('ethers')`)
   * @param abi - Contract ABI (OPERATOR_ABI or OPERATOR_ABI_CREATE3)
   * @param encodeCalldata - Function that encodes the calldata using the interface
   * @returns Transaction result
   */
  private async sendViaAdapter(
    ethersModule: any,
    abi: string[],
    encodeCalldata: (iface: any) => string,
  ): Promise<AdvancedTransactionResult> {
    const provider = new ethersModule.JsonRpcProvider(this.rpcUrl);
    const iface = new ethersModule.Interface(abi);
    const data = encodeCalldata(iface);

    // Build unsigned transaction
    const nonce = await provider.getTransactionCount(this.payerAddress);
    const feeData = await provider.getFeeData();

    const unsignedTx = ethersModule.Transaction.from({
      to: this.contracts.operator,
      data,
      gasLimit: this.gasLimit,
      nonce,
      chainId: this.chainId,
      maxFeePerGas: feeData.maxFeePerGas,
      maxPriorityFeePerGas: feeData.maxPriorityFeePerGas,
      type: 2, // EIP-1559
    });

    // Sign via adapter
    const signedTxHex = await this.walletAdapter!.signTransaction(unsignedTx.unsignedSerialized);

    // Broadcast
    const txResponse = await provider.broadcastTransaction(signedTxHex);
    const receipt = await txResponse.wait();

    return {
      success: receipt !== null && receipt.status === 1,
      transactionHash: txResponse.hash,
      gasUsed: receipt ? Number(receipt.gasUsed) : undefined,
      error: receipt && receipt.status !== 1 ? 'Transaction reverted' : undefined,
    };
  }
}
