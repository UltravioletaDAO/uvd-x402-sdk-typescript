import { parseFacilitatorReceipt } from '../receipts';

/**
 * Reading a facilitator refusal as DATA instead of prose.
 *
 * # Why this file exists
 *
 * `402` and `503` say opposite things and the SDK used to collapse both into
 * `success: false` plus an English sentence.
 *
 * - **402** means the payment was REJECTED. The credential is spent; sign a new
 *   authorization.
 * - **503** means NO VERDICT WAS REACHED. Nothing was rejected and nothing was
 *   executed; retry the SAME credential.
 *
 * Turning a 503 into a 402 makes the buyer sign and send a second payment for a
 * money movement that was never refused — they pay twice. That is the most
 * expensive mistake this SDK can make, so every facilitator edge now reports the
 * status, the facilitator's own `reason`, and whether the request may be
 * replayed.
 *
 * # The writer lease
 *
 * The facilitator serialises every EVM write through the one process that holds
 * the EVM writer lease, because they all spend gas from the same EOA and the
 * nonce for it is allocated in memory. A task that does not hold the lease
 * forwards the request to the one that does; when it cannot, it answers
 * `503` + `Retry-After: 5` + `{"error": "...", "reason": "<why>"}`.
 *
 * The five reasons do NOT share retry semantics, which is the whole point of
 * surfacing them:
 *
 * | reason                     | did the write run? | replay? |
 * |----------------------------|--------------------|---------|
 * | `holder_unknown`           | no                 | yes     |
 * | `forwarding_disabled`      | no                 | yes     |
 * | `forwarded_but_not_writer` | no                 | yes     |
 * | `body_unreadable`          | no                 | yes     |
 * | `forward_failed`           | **maybe**          | **no**  |
 *
 * `forward_failed` is emitted after the forward was attempted: the holder may
 * have executed the write and the response been lost on the way back. It is a
 * timeout wearing a status code. Replaying a `/register` on it is exactly the
 * sequence that once minted five duplicate agents — reconcile with
 * `GET /identity/{network}/owner/{recipient}` or `getRegisterStatus` instead.
 *
 * # The two `502`s of `/settle`, which mean opposite things
 *
 * | body `error`               | `Retry-After` | did the money move? | retry?    |
 * |----------------------------|---------------|---------------------|-----------|
 * | `upstream_rpc_unavailable` | `30`          | no, never broadcast | **yes**   |
 * | `settlement_unconfirmed`   | **absent**    | **maybe — mined?**  | **NEVER** |
 *
 * `settlement_unconfirmed` is answered after the transaction was broadcast and
 * no receipt ever arrived, so it MAY be mined. Retrying re-signs a new
 * authorization with a fresh nonce, which the chain accepts as a second,
 * perfectly valid payment for the same purchase — the buyer pays twice, in
 * exactly the case the facilitator emits it to prevent. The `transaction` hash
 * and `paymentId` travel in the body so the caller can LOOK AT THE CHAIN; they
 * are not an invitation to send it again.
 *
 * The status cannot tell the two apart, which is why this file used to get it
 * wrong: every `502` was retryable, and until `settlement_unconfirmed` existed
 * that was correct. **Branch on the body.**
 *
 * The general form of that rule — **a 5xx whose body carries a transaction hash
 * was broadcast, whatever the error is called** — is adopted from the Python
 * SDK, which has carried it as its anti-double-settle guard
 * (`uvd_x402_sdk/client.py`, `_is_retryable_settle_error`) while this one had
 * only the status to go on.
 *
 * # The `409`s of an authorization the facilitator already admitted
 *
 * On networks with durable receipts the facilitator answers a resend of an
 * admitted authorization with its ORIGINAL answer only when the resend carries
 * the purchase binding that admitted it: the same `Idempotency-Key`, or the
 * same `X-UVD-Purchase` capability. That answer is marked
 * `Idempotent-Replayed: true`. Possession of the signed payment alone is not a
 * binding, so a resend without one is refused:
 *
 * | code (`/settle` 409 `error`, `/verify` `invalidReason`) | payment state      | serve it? | retry?                                   |
 * |-----------------------------------|--------------------|-----------|------------------------------------------|
 * | `authorization_already_settled`   | confirmed          | **no**    | no — this X-PAYMENT was already used     |
 * | `authorization_in_flight`         | pending / unknown  | **no**    | yes, the SAME request, to learn the verdict; only the admitting binding gets the original answer |
 * | `receipt_request_conflict`        | another purchase   | **no**    | no                                       |
 *
 * None of them is a rejection of the signature, so none may be answered `402`
 * (the buyer would sign a second payment for a purchase whose first payment
 * settled or is settling), and none is a server fault, so none is a `500`.
 * The facilitator never admits a replacement payment for any of them.
 *
 * Read from x402-rs `src/receipts/mod.rs` (`replay`, `verify`,
 * `admitted_reason`) and `docs/facilitator-receipts.md`, "Replays of an
 * admitted authorization" (facilitator 2.39.0).
 *
 * Source of the other shapes: x402-rs `src/handlers.rs` `writer_lease_unavailable()`
 * and `require_writer_lease()`; `SettlementUnconfirmedResponse` in
 * `src/types.rs`, built in the `IntoResponse` of `FacilitatorLocalError`.
 */

/**
 * A `reason` the facilitator attaches to a writer-lease 503.
 *
 * Typed as a union for discrimination but never used to VALIDATE: the fields
 * that carry it are plain `string`, so a reason added on the server does not
 * break compilation here.
 */
export type WriterLeaseReason =
  | 'holder_unknown'
  | 'forwarding_disabled'
  | 'forwarded_but_not_writer'
  | 'body_unreadable'
  | 'forward_failed';

/** Every writer-lease reason the facilitator emits today. */
export const WRITER_LEASE_REASONS: readonly WriterLeaseReason[] = [
  'holder_unknown',
  'forwarding_disabled',
  'forwarded_but_not_writer',
  'body_unreadable',
  'forward_failed',
];

/**
 * The reasons returned BEFORE the write is handed to anyone.
 *
 * The facilitator refuses these in its router, so the request provably did not
 * execute and re-sending the identical body is safe — including a mint.
 */
export const REPLAYABLE_LEASE_REASONS: readonly WriterLeaseReason[] = [
  'holder_unknown',
  'forwarding_disabled',
  'forwarded_but_not_writer',
  'body_unreadable',
];

/**
 * The reason that is ambiguous: the write may already have happened.
 *
 * Still `retryable` — the credential was not rejected — but never replayed
 * automatically. Resolve it by reading state, not by re-POSTing.
 */
export const AMBIGUOUS_LEASE_REASONS: readonly WriterLeaseReason[] = ['forward_failed'];

/**
 * The facilitator's `error` code for a settle it broadcast and could not confirm.
 *
 * The transaction may be mined. This is the one upstream failure that must
 * never be retried; reconcile with `transaction` / `paymentId` instead.
 */
export const SETTLEMENT_UNCONFIRMED = 'settlement_unconfirmed';

/**
 * The authorization was already admitted and its payment is confirmed; this
 * request does not carry the binding that admitted it. This X-PAYMENT was
 * used: do not serve the purchase again and do not ask for a new signature.
 */
export const AUTHORIZATION_ALREADY_SETTLED = 'authorization_already_settled';

/**
 * The authorization was already admitted and its payment is still pending or
 * unknown; this request does not carry the binding that admitted it. Resend
 * the SAME request later to learn the verdict, never a new signature. Only the
 * admitting `Idempotency-Key` or `X-UVD-Purchase` gets the original answer.
 */
export const AUTHORIZATION_IN_FLIGHT = 'authorization_in_flight';

/**
 * The authorization, purchase capability or idempotency key already belongs
 * to a different request. Nothing was admitted and nothing will be.
 */
export const RECEIPT_REQUEST_CONFLICT = 'receipt_request_conflict';

/** The codes of an authorization the facilitator admitted for another request. */
export type AdmittedAuthorizationCode =
  | typeof AUTHORIZATION_ALREADY_SETTLED
  | typeof AUTHORIZATION_IN_FLIGHT
  | typeof RECEIPT_REQUEST_CONFLICT;

/**
 * Ceiling, in seconds, on how long an automatic retry will wait.
 *
 * `Retry-After` is a hint from a server that may be misconfigured. Honouring a
 * literal `Retry-After: 3600` would hang the caller's request for an hour
 * inside a function documented as returning promptly, so the header is honoured
 * only up to this bound.
 */
export const MAX_RETRY_AFTER_SECONDS = 15;

/** Wait used when a 503 carries no usable `Retry-After`. */
export const DEFAULT_RETRY_AFTER_SECONDS = 5;

/** How many EXTRA attempts a retryable facilitator refusal gets by default. */
export const DEFAULT_FACILITATOR_RETRIES = 2;

/**
 * A non-2xx answer from the facilitator, kept structured.
 *
 * `error` is byte-identical to the string this SDK has always produced, so
 * callers matching on it keep working; everything else is new and optional.
 */
export interface FacilitatorErrorInfo {
  /** Legacy flattened message: `Facilitator error: <status> - <body>`. */
  error: string;
  /** HTTP status the facilitator answered with. */
  status: number;
  /** The facilitator's own `reason`, when the body carried one. */
  reason?: string;
  /**
   * The facilitator's machine-readable `error` code, verbatim.
   *
   * Some codes carry a `(ref: <uuid>)` suffix, so compare with care —
   * {@link SETTLEMENT_UNCONFIRMED} is emitted bare. Branch on this rather than
   * on the status: `/settle` has two `502`s that mean opposite things.
   */
  errorCode?: string;
  /**
   * The hash of a transaction that WAS broadcast, in that chain's own encoding.
   *
   * Present on {@link SETTLEMENT_UNCONFIRMED}. Not always `0x`-prefixed:
   * Algorand prints base32 and Solana base58, and reformatting it makes it
   * unpasteable in an explorer — which is the entire remedy on offer.
   */
  transaction?: string;
  /** `keccak256(caip2 ‖ txHash)`, the same id a successful settle would print. */
  paymentId?: string;
  /**
   * Seconds to wait before retrying, already clamped to
   * {@link MAX_RETRY_AFTER_SECONDS}. Absent when the answer is not retryable.
   */
  retryAfterSeconds?: number;
  /**
   * The request reached no verdict; the credential is untouched and the SAME
   * request may be sent again. Never surface this as a payment rejection.
   */
  retryable: boolean;
  /**
   * The facilitator NAMED a reason that proves it executed nothing, so an
   * automatic replay cannot double-write.
   *
   * False for `forward_failed`, whose write may already have landed, and false
   * for an unattributed 5xx from a proxy — "something in front answered" is not
   * evidence that nothing ran.
   */
  safeToReplay: boolean;
  /** Raw response body, for logs. */
  body: string;
}

/** Fields every facilitator response type gained so a 503 stops looking terminal. */
export interface FacilitatorFailureFields {
  /** HTTP status, when the failure was transport-level rather than a verdict. */
  status?: number;
  /** The facilitator's `reason` for the refusal (see {@link WriterLeaseReason}). */
  reason?: string;
  /** The facilitator's machine-readable `error` code (see {@link FacilitatorErrorInfo.errorCode}). */
  errorCode?: string;
  /**
   * A transaction that WAS broadcast and could not be confirmed. Look it up on
   * chain; do NOT send the payment again. See {@link SETTLEMENT_UNCONFIRMED}.
   */
  transaction?: string;
  /** The payment id for that transaction, identical to the one a settle prints. */
  paymentId?: string;
  /** True when the same request may be sent again without re-signing anything. */
  retryable?: boolean;
  /** Seconds to wait before retrying, clamped to {@link MAX_RETRY_AFTER_SECONDS}. */
  retryAfterSeconds?: number;
  /** True when the facilitator provably executed nothing. */
  safeToReplay?: boolean;
}

/** A 503/429 that carries a reason known to be pre-execution. */
export function isReplayableLeaseReason(reason?: string): boolean {
  return REPLAYABLE_LEASE_REASONS.includes(reason as WriterLeaseReason);
}

/** A 503 whose write may already have run. Reconcile, do not re-POST. */
export function isAmbiguousLeaseReason(reason?: string): boolean {
  return AMBIGUOUS_LEASE_REASONS.includes(reason as WriterLeaseReason);
}

/**
 * Read `Retry-After` and clamp it.
 *
 * Tolerates a `Response`-shaped object with no `headers` at all: test doubles
 * and non-standard fetch polyfills routinely omit it, and throwing there would
 * turn a readable refusal into an unreadable crash.
 */
export function parseRetryAfterSeconds(response: {
  headers?: { get?: (name: string) => string | null };
}): number | undefined {
  let raw: string | null | undefined;
  try {
    raw = response?.headers?.get?.('retry-after');
  } catch {
    return undefined;
  }
  if (raw === null || raw === undefined || raw === '') return undefined;
  const seconds = Number(raw);
  if (!Number.isFinite(seconds) || seconds < 0) return undefined;
  return Math.min(seconds, MAX_RETRY_AFTER_SECONDS);
}

/** Everything this SDK reads out of a facilitator error body. */
export interface ParsedFacilitatorErrorBody {
  /** The `error` code, verbatim. */
  errorCode?: string;
  /** The writer-lease `reason`. */
  reason?: string;
  /** A broadcast transaction hash, in its own chain's encoding. */
  transaction?: string;
  /** The payment id for that hash. */
  paymentId?: string;
  /**
   * The facilitator's OWN retry verdict, when it stated one.
   *
   * `undefined` on every body that does not carry the field — which is most of
   * them, so absence means "the facilitator did not say", never "no".
   */
  retryable?: boolean;
}

/** A body field is only usable when it is a non-empty string. */
function stringField(source: Record<string, unknown>, key: string): string | undefined {
  const value = source[key];
  return typeof value === 'string' && value !== '' ? value : undefined;
}

/**
 * Find a broadcast transaction hash anywhere the facilitator spells one.
 *
 * All five spellings, because the endpoint and the error path disagree:
 * `{"transaction": "0x…"}`, `{"transaction": {"hash": "0x…"}}`, `txHash`,
 * `tx_hash`, `transaction_hash`. `settle()` already read three of them on the
 * SUCCESS path — after a consumer failed closed on an unreadable receipt and
 * revoked access to a payment that had settled — and the error path reading
 * fewer is the same defect with the stakes reversed.
 *
 * Ported from the Python SDK's `_extract_tx_hash_from_body`
 * (`uvd_x402_sdk/client.py`), which had the wider read first.
 */
function transactionHashIn(source: Record<string, unknown>, payment = false): string | undefined {
  const usable = (value: unknown): value is string =>
    typeof value === 'string' && (payment ? value.trim() : value) !== '';
  const tx = source.transaction;
  if (tx && typeof tx === 'object') {
    const hash = (tx as Record<string, unknown>).hash;
    if (usable(hash)) return hash;
  }
  if (usable(tx)) return tx;
  for (const key of ['txHash', 'tx_hash', 'transaction_hash']) {
    const value = source[key];
    if (usable(value)) return value;
  }
  return payment && usable(source.transactionHash) ? source.transactionHash : undefined;
}

const RECONCILIATION_CODES = new Set([
  SETTLEMENT_UNCONFIRMED, 'broadcast_uncertain', 'receipt_pending', 'receipt_response_unreadable',
  'idempotency_cache_corrupt', 'forward_unconfirmed',
]);
const PAYMENT_CODE_FIELDS = ['error', 'errorReason', 'error_reason', 'invalidReason',
  'code', 'errorCode', 'error_code', 'reason', 'status'] as const;
const SETTLEMENT_DIAGNOSTIC_CODES = new Set([
  ...WRITER_LEASE_REASONS, AUTHORIZATION_IN_FLIGHT, 'idempotency_key_conflict',
  'invalid_address', 'invalid_request_body', 'invalid_signature', 'invalid_exact_evm_payload_signature',
  'contract_call_failed', 'receipt_other',
  'receipt_request_not_supported', 'reserved_idempotency_key', 'receipt_resource_mismatch',
  'settlement_in_progress', 'idempotency_store_unavailable', 'receipt_store_unavailable',
  'upstream_rpc_unavailable', 'upstream_nonce_or_mempool', 'upstream_rate_limited', 'facilitator_signer_unfunded',
]);

export function stripSettlementReference(value: string): string {
  const trimmed = value.trimEnd();
  const reference = /\(ref: [0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}\)$/i.exec(trimmed);
  return reference ? trimmed.slice(0, reference.index).trimEnd() : value;
}

function codeToken(value: unknown): string {
  return typeof value === 'string'
    ? stripSettlementReference(value).trim().toLowerCase()
    : '';
}

export function isPaymentReconciliationCode(value: unknown): value is string {
  const token = codeToken(value);
  return RECONCILIATION_CODES.has(token) || isUsedAuthorizationCode(token);
}

/** Read a top-level settlement diagnostic for errorReason, independent of errorCode's payment policy. */
export function settlementErrorReason(body: unknown): string | undefined {
  if (!body || typeof body !== 'object') return undefined;
  const submission = reconciliationCodeIn(body);
  if (submission !== undefined) return submission;
  const source = body as Record<string, unknown>;
  for (const field of ['errorReason', 'error_reason', 'invalidReason', 'error']) {
    const value = stringField(source, field);
    if (SETTLEMENT_DIAGNOSTIC_CODES.has(codeToken(value))) return value;
  }
  return undefined;
}

export function readSettlementErrorReason(body: string): string | undefined {
  try {
    return settlementErrorReason(JSON.parse(body));
  } catch {
    return undefined;
  }
}

function reconciliationCodeIn(body: object): string | undefined {
  const pending = [body];
  const seen = new Set<object>();
  while (pending.length > 0) {
    const item = pending.pop() as Record<string, unknown>;
    if (seen.has(item)) continue;
    seen.add(item);
    for (const field of PAYMENT_CODE_FIELDS) {
      const code = Object.hasOwn(item, field) ? item[field] : undefined;
      if (isPaymentReconciliationCode(code)) return code;
    }
    for (const value of Object.values(item)) {
      if (value && typeof value === 'object') pending.push(value);
    }
  }
  return undefined;
}

function proofReportsSubmission(value: unknown): boolean {
  return !!(value && typeof value === 'object' &&
    stringField(value as Record<string, unknown>, 'transactionHash')?.trim());
}

function receiptReportsSubmission(value: unknown, operation: 'verify' | 'settle'): boolean {
  try {
    const receipt = parseFacilitatorReceipt(value);
    const id = receipt?.settlement?.id;
    if (receipt?.operation !== 'settle') return false;
    if (operation === 'settle' && isPaymentReconciliationCode(receipt.diagnosticCode)) return true;
    return (operation === 'settle' || receipt.status === 'confirmed') && typeof id === 'string' && id.trim() !== '';
  } catch {
    return false;
  }
}

/** The payment reader only supplies fields that require reconciliation. */
export function paymentReconciliationFields(body: unknown, operation: 'verify' | 'settle' = 'verify') {
  if (!body || typeof body !== 'object') return undefined;
  const source = body as Record<string, unknown>;
  const transaction = transactionHashIn(source, true);
  // Nested evidence vetoes retries without promoting its identifier to a response field.
  const submitted = receiptReportsSubmission(source.receipt, operation) ||
    (operation === 'settle' && (proofReportsSubmission(source.proofOfPayment) || proofReportsSubmission(source.proof_of_payment)));
  const errorCode = reconciliationCodeIn(source) ??
    (transaction === undefined && submitted ? SETTLEMENT_UNCONFIRMED : undefined);
  if (errorCode === undefined && transaction === undefined) return undefined;
  return {
    ...(errorCode !== undefined ? { errorCode } : {}),
    ...(transaction !== undefined ? { transaction } : {}),
    retryable: false, safeToReplay: false, retryAfterSeconds: undefined,
  };
}

/**
 * Read a JSON error body, tolerating anything that is not one.
 *
 * Exported so {@link FacilitatorErrorInfo} and `Erc8004LookupError` read the
 * SAME fields the same way. Two subtly different parses of the same body is how
 * one code path stops honouring a `retryable: false` the other one honours.
 */
export function parseFacilitatorErrorBody(body: string): ParsedFacilitatorErrorBody {
  let parsed: Record<string, unknown>;
  try {
    parsed = JSON.parse(body) as Record<string, unknown>;
  } catch {
    /* an HTML 503 from a load balancer is still a 503 */
    return {};
  }
  if (!parsed || typeof parsed !== 'object') return {};
  return {
    errorCode: stringField(parsed, 'error'),
    reason: stringField(parsed, 'reason'),
    transaction: transactionHashIn(parsed),
    paymentId: stringField(parsed, 'paymentId'),
    retryable: typeof parsed.retryable === 'boolean' ? parsed.retryable : undefined,
  };
}

/**
 * The facilitator said, or showed, that this refusal must not be retried.
 *
 * THREE independent signals, because the cost of missing one is a second
 * payment for the same purchase:
 *
 * 1. an explicit `retryable: false` — the facilitator answering the question;
 * 2. the named code {@link SETTLEMENT_UNCONFIRMED};
 * 3. **any 5xx body that carries a transaction hash at all.** A hash in a
 *    failure means the facilitator got as far as BROADCASTING before it failed,
 *    whatever it decided to call the error. This one is the general rule and it
 *    holds for codes that do not exist yet.
 *
 * Signal 3 is adopted from the Python SDK, whose `_is_retryable_settle_error`
 * has carried it as the anti-double-settle guard while this SDK had only the
 * status to go on (`uvd_x402_sdk/client.py`). It is deliberately kept ALONGSIDE
 * the first two rather than replacing them: a facilitator that answers
 * `retryable: false` with no hash must still be obeyed.
 */
function isDeclaredUnretryable(parsed: ParsedFacilitatorErrorBody): boolean {
  return (
    parsed.retryable === false ||
    parsed.errorCode === SETTLEMENT_UNCONFIRMED ||
    parsed.transaction !== undefined
  );
}

/**
 * This refusal reports a transaction that may already be mined.
 *
 * The caller's move is to look up `transaction` / `paymentId` on chain. Sending
 * the payment again is the double-charge.
 */
export function isSettlementUnconfirmed(failure: {
  errorCode?: string;
}): boolean {
  return codeToken(failure.errorCode) === SETTLEMENT_UNCONFIRMED;
}

/**
 * This payment authorization was already used for another request.
 *
 * True for {@link AUTHORIZATION_ALREADY_SETTLED} and
 * {@link RECEIPT_REQUEST_CONFLICT}, on `/settle` and on `/verify` alike. Do not
 * serve the purchase again, and do not answer `402`: the buyer's payment was
 * not refused, and a new signature would pay a second time.
 */
export function isAuthorizationAlreadyUsed(failure: { errorCode?: string }): boolean {
  return isUsedAuthorizationCode(codeToken(failure.errorCode));
}

function isUsedAuthorizationCode(token: string): boolean {
  return (
    token === AUTHORIZATION_ALREADY_SETTLED ||
    token === RECEIPT_REQUEST_CONFLICT ||
    token.replace(/[._\s-]/g, '') === 'transactionalreadysubmitted'
  );
}

/**
 * This payment authorization is being settled for another request.
 *
 * `retryable` is true: the same request may be resent to learn the verdict.
 * The purchase is served only to the binding that admitted it.
 */
export function isAuthorizationInFlight(failure: { errorCode?: string }): boolean {
  return failure.errorCode === AUTHORIZATION_IN_FLIGHT;
}

/**
 * Turn a non-2xx facilitator response into {@link FacilitatorErrorInfo}.
 *
 * Reads the body exactly once. The `error` string keeps the historical format
 * verbatim; reformatting it would break callers that match on it.
 */
export async function readFacilitatorError(response: {
  status: number;
  text: () => Promise<string>;
  headers?: { get?: (name: string) => string | null };
}): Promise<FacilitatorErrorInfo> {
  let body = '';
  try {
    body = await response.text();
  } catch {
    body = '';
  }
  const status = response.status;
  const parsed = parseFacilitatorErrorBody(body);
  const reason = parsed.reason;
  // 429 is admission control and 502/503/504 are "no verdict". None of them is
  // a rejection of the payment, so none of them may be reported as one.
  const transportRetryable =
    status === 429 || status === 502 || status === 503 || status === 504;
  // ...unless the facilitator SAID otherwise in the body. `settlement_unconfirmed`
  // is a 502 whose transaction was already broadcast and may be mined: retrying
  // signs a second authorization, with a fresh nonce, that the chain will
  // happily accept as another payment for the same purchase.
  //
  // Only ever DOWNGRADES. A body claiming `retryable: true` on a 402 must not
  // make this SDK resend a credential the facilitator genuinely refused, so the
  // status stays the ceiling and the body is only allowed to lower it.
  //
  // The one exception is NAMED, not read from a flag: `409
  // authorization_in_flight`. Its body says `retryable: false` because this
  // request will never get the original answer, but the verdict is still
  // coming, and resending the SAME request is how a caller without the
  // admitting binding learns it: the facilitator admits no replacement
  // payment for an admitted authorization, so the resend can only come back
  // as `authorization_already_settled` or as the original rejection.
  const inFlight = status === 409 && parsed.errorCode === AUTHORIZATION_IN_FLIGHT;
  const retryable = inFlight || (transportRetryable && !isDeclaredUnretryable(parsed));
  const retryAfterSeconds = retryable
    ? (parseRetryAfterSeconds(response) ?? DEFAULT_RETRY_AFTER_SECONDS)
    : undefined;
  // Replay only what the facilitator SAID it did not execute.
  //
  // A 429 is admission control: the request was counted, never handled. A 503
  // that names one of the pre-execution writer-lease reasons is refused in the
  // router before any signing. Everything else — an unattributed 503 from a
  // load balancer, a 502, a 504, `forward_failed` — is merely retryable: the
  // caller may resend after reconciling, but this SDK will not do it for them,
  // because "a proxy answered" is not evidence that nothing ran.
  //
  // Gated on `retryable` so the two can never disagree: a refusal this SDK will
  // not even retry must never be described as safe to replay automatically.
  const safeToReplay =
    retryable && (status === 429 || (status === 503 && isReplayableLeaseReason(reason)));

  return {
    error: `Facilitator error: ${status} - ${body}`,
    status,
    reason,
    errorCode: parsed.errorCode,
    transaction: parsed.transaction,
    paymentId: parsed.paymentId,
    retryAfterSeconds,
    retryable,
    safeToReplay,
    body,
  };
}

/** The subset of {@link FacilitatorErrorInfo} that is copied onto a response. */
export function failureFields(info: FacilitatorErrorInfo): Required<
  Pick<FacilitatorFailureFields, 'status' | 'retryable' | 'safeToReplay'>
> &
  FacilitatorFailureFields {
  return {
    status: info.status,
    retryable: info.retryable,
    safeToReplay: info.safeToReplay,
    ...(info.reason !== undefined ? { reason: info.reason } : {}),
    ...(info.errorCode !== undefined ? { errorCode: info.errorCode } : {}),
    // Without these the caller is told "do not retry" and given nothing to do
    // instead — an error that swallows the hash is the same defect one layer up.
    ...(info.transaction !== undefined ? { transaction: info.transaction } : {}),
    ...(info.paymentId !== undefined ? { paymentId: info.paymentId } : {}),
    ...(info.retryAfterSeconds !== undefined
      ? { retryAfterSeconds: info.retryAfterSeconds }
      : {}),
  };
}

/**
 * Copy the failure fields off one response onto another.
 *
 * Used where a wrapper returns its own shape: without this the wrapper flattens
 * a `503` back into a bare failure and reintroduces, one level up, exactly the
 * ambiguity the fields exist to remove.
 */
export function carryFailureFields(
  source: FacilitatorFailureFields,
): FacilitatorFailureFields {
  return {
    ...(source.status !== undefined ? { status: source.status } : {}),
    ...(source.reason !== undefined ? { reason: source.reason } : {}),
    ...(source.errorCode !== undefined ? { errorCode: source.errorCode } : {}),
    ...(source.transaction !== undefined ? { transaction: source.transaction } : {}),
    ...(source.paymentId !== undefined ? { paymentId: source.paymentId } : {}),
    ...(source.retryable !== undefined ? { retryable: source.retryable } : {}),
    ...(source.retryAfterSeconds !== undefined
      ? { retryAfterSeconds: source.retryAfterSeconds }
      : {}),
    ...(source.safeToReplay !== undefined ? { safeToReplay: source.safeToReplay } : {}),
  };
}

/** Options for {@link facilitatorFetch}. */
export interface FacilitatorFetchOptions {
  /** Abort the request after this many milliseconds. */
  timeoutMs: number;
  /** Extra attempts after the first. Default {@link DEFAULT_FACILITATOR_RETRIES}. */
  retries?: number;
  /**
   * Whether this particular refusal may be replayed.
   *
   * Default: only when the facilitator proved it executed nothing
   * (`info.safeToReplay`). Pass a stricter predicate on paths where even a
   * proven-safe replay is unwanted.
   */
  canReplay?: (info: FacilitatorErrorInfo) => boolean;
  /** Injected for tests. */
  fetchImpl?: typeof fetch;
  /** Injected for tests, so a retry does not really sleep. */
  sleepImpl?: (ms: number) => Promise<void>;
}

const defaultSleep = (ms: number): Promise<void> =>
  new Promise((resolve) => setTimeout(resolve, ms));

function paymentPostOperation(url: string, method: string | undefined): 'verify' | 'settle' | undefined {
  if (method?.toUpperCase() !== 'POST') return undefined;
  try {
    const operation = new URL(url, 'http://localhost').pathname.match(/\/(verify|settle)\/?$/)?.[1];
    if (operation === 'verify' || operation === 'settle') return operation;
  } catch {
    return undefined;
  }
}

function reconcilePaymentError(error: FacilitatorErrorInfo, operation: 'verify' | 'settle'): FacilitatorErrorInfo {
  let body: unknown;
  try {
    body = JSON.parse(error.body);
  } catch {
    return error;
  }
  return { ...error, ...paymentReconciliationFields(body, operation) };
}

/**
 * POST/GET the facilitator, replaying a refusal that provably executed nothing.
 *
 * Returns the response plus, when it was not ok, the structured refusal — the
 * body has already been consumed to build it, so callers must not read it
 * again.
 *
 * Network errors and timeouts still THROW, exactly as before: callers already
 * have `catch` blocks that turn them into `{ success: false }`, and an
 * `AbortError` on the escrow paths triggers an on-chain reconciliation that
 * must keep firing.
 */
export async function facilitatorFetch(
  url: string,
  init: RequestInit,
  options: FacilitatorFetchOptions,
): Promise<{ response: Response; error?: FacilitatorErrorInfo }> {
  const retries = options.retries ?? DEFAULT_FACILITATOR_RETRIES;
  const canReplay = options.canReplay ?? ((info: FacilitatorErrorInfo) => info.safeToReplay);
  const doFetch = options.fetchImpl ?? fetch;
  const sleep = options.sleepImpl ?? defaultSleep;
  const operation = paymentPostOperation(url, init.method);

  let attempt = 0;
  for (;;) {
    // A fresh controller per attempt: an aborted signal stays aborted, so
    // reusing one would make every retry fail instantly.
    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), options.timeoutMs);
    let response: Response;
    try {
      response = await doFetch(url, { ...init, signal: controller.signal });
    } finally {
      clearTimeout(timeoutId);
    }

    if (response.ok) return { response };

    const legacyError = await readFacilitatorError(response);
    const error = operation ? reconcilePaymentError(legacyError, operation) : legacyError;
    if (attempt >= retries || !error.retryable || !canReplay(error)) {
      return { response, error };
    }

    attempt += 1;
    await sleep((error.retryAfterSeconds ?? DEFAULT_RETRY_AFTER_SECONDS) * 1000);
  }
}
