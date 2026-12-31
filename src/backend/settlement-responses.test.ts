import { Hono } from 'hono';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { AdvancedEscrowClient, createFetchPaywall, createHonoMiddleware, createPaymentMiddleware, facilitatorFetch, FacilitatorClient } from './index';
import type { PaymentRequirements, ProofOfPayment, SettleResponse } from './index';
import { createPurchaseContext, purchaseContextHeader } from '../receipts';
import type { X402Header } from '../types';
import vectors from '../fixtures/facilitator-receipts-v1.json';

const REF = ' (ref: 550e8400-e29b-41d4-a716-446655440000)';
const TX = '0x' + '12'.repeat(32);
const PAYER = '0x' + '11'.repeat(20);
const PAY_TO = '0x' + '22'.repeat(20);
const FACILITATOR = 'https://facilitator.test';
const RESOURCE = 'https://shop.example/item';
const ASSET = '0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913';
const PROOF: ProofOfPayment = {
  transactionHash: TX, blockNumber: 100, network: 'base', payer: PAYER, payee: PAY_TO,
  amount: '10000', token: ASSET, timestamp: 1780000000, paymentHash: '0x' + '34'.repeat(32),
};
const HEADER: X402Header = {
  x402Version: 1, scheme: 'exact', network: 'base',
  payload: {
    signature: '0x' + 'ab'.repeat(65),
    authorization: { from: PAYER, to: PAY_TO, value: '10000', validAfter: '0', validBefore: '9999999999', nonce: TX },
  },
};
const PAYMENT = Buffer.from(JSON.stringify(HEADER)).toString('base64');
const REQUIREMENTS: PaymentRequirements = {
  scheme: 'exact', network: 'base', asset: ASSET, payTo: PAY_TO, maxAmountRequired: '10000', resource: RESOURCE,
  description: '', mimeType: 'text/plain', maxTimeoutSeconds: 300,
};

const paywall = createFetchPaywall({
  accepts: [{ network: 'base', asset: ASSET, amount: '10000', payTo: PAY_TO }],
  facilitatorUrl: FACILITATOR,
})(() => new Response('paid'));

const FIELDS = ['error', 'errorReason', 'error_reason', 'invalidReason'] as const;
// Includes the vectors used by Python's test_facilitator_codes.py.
const CODES = [
  'transaction_already_submitted', 'invalid_address', 'settlement_in_progress',
  'authorization_in_flight', 'broadcast_uncertain', 'forward_unconfirmed', 'future_token',
  'settlement_unconfirmed', 'receipt_pending', 'receipt_response_unreadable', 'idempotency_cache_corrupt',
  'authorization_already_settled', 'receipt_request_conflict', 'invalid_signature',
] as const;
const STATUSES = [200, 202, 400, 403, 409, 429, 500, 502, 503, 504] as const;
const VARIANTS = [[false, ''], [false, REF], [true, ''], [true, REF]] as const;
const EVIDENCE = new Set<string>([
  'transaction_already_submitted', 'broadcast_uncertain', 'forward_unconfirmed', 'settlement_unconfirmed',
  'receipt_pending', 'receipt_response_unreadable', 'idempotency_cache_corrupt',
  'authorization_already_settled', 'receipt_request_conflict',
]);

// Measured with observe() on main at 7e48517. Each group follows CODES and
// each letter within a group follows VARIANTS. The last three fields share rows.
const noRetry = 'AAAA AAAA AAAA AAAA AAAA AAAA AAAA AAAA AAAA AAAA AAAA AAAA AAAA AAAA';
const readOnlyRetry = 'CCAA CCAA CCAA CCAA CCAA CCAA CCAA CCAA CCAA CCAA CCAA CCAA CCAA CCAA';
const automaticRetry = 'DDAA DDAA DDAA DDAA DDAA DDAA DDAA DDAA DDAA DDAA DDAA DDAA DDAA DDAA';
const noRetryError = 'AAAA AAAA AAAA BABA AAAA AAAA AAAA AAAA AAAA AAAA AAAA AAAA AAAA AAAA';
const readOnlyRetryError = 'CCAA CCAA CCAA CCBA CCAA CCAA CCAA ACAA CCAA CCAA CCAA FCAA FCAA CCAA';
const automaticRetryError = 'DDAA DDAA DDAA DDBA DDAA DDAA DDAA ADAA DDAA DDAA DDAA EDAA EDAA DDAA';
const BASELINE = {
  200: [noRetryError, noRetry], 202: [noRetryError, noRetry],
  400: [noRetryError, noRetry], 403: [noRetryError, noRetry],
  409: ['AAAA AAAA AAAA CACA AAAA AAAA AAAA AAAA AAAA AAAA AAAA AAAA AAAA AAAA', noRetry],
  429: [automaticRetryError, automaticRetry], 500: [noRetryError, noRetry],
  502: [readOnlyRetryError, readOnlyRetry], 503: [automaticRetryError, automaticRetry],
  504: [readOnlyRetryError, readOnlyRetry],
};
// Verdict, new payment, client retry, automatic retry, reply retry, Retry-After, POST count.
const OUTCOMES = {
  A: ['unconfirmed', false, false, false, false, false, 1],
  B: ['transient', false, false, false, true, true, 1],
  C: ['transient', false, true, false, true, true, 1],
  D: ['transient', false, true, true, true, true, 3],
  E: ['unconfirmed', false, true, true, false, false, 3],
  F: ['unconfirmed', false, true, false, false, false, 1],
} as const;

function stubFacilitator(status: number, body: Record<string, unknown>, operation: 'verify' | 'settle', headers: Record<string, string> = {}) {
  const request = vi.fn(async (url: string, _init: RequestInit) => {
    if (url === `${FACILITATOR}/${operation}`) {
      return Response.json(body, { status, headers: { 'Retry-After': '0', ...headers } });
    }
    if (url === `${FACILITATOR}/verify`) return Response.json({ isValid: true, payer: PAYER });
    throw new Error(`Unexpected fetch ${url}`);
  });
  vi.stubGlobal('fetch', request);
  return request;
}

async function observe(
  status: number,
  body: Record<string, unknown>,
  facilitatorHeaders: Record<string, string> = {},
  purchaseHeaders: Record<string, string> = {},
) {
  const request = stubFacilitator(status, body, 'settle', facilitatorHeaders);
  const settle = vi.spyOn(FacilitatorClient.prototype, 'settle');
  try {
    const response = await paywall(new Request(RESOURCE, { headers: { 'X-PAYMENT': PAYMENT, ...purchaseHeaders } }));
    const result: SettleResponse = await settle.mock.results[0].value;
    const posts = request.mock.calls.filter(([url, init]) => url.endsWith('/settle') && init.method === 'POST').length;
    const answer = await response.json();
    expect([402, 409, 500, 503]).toContain(response.status);
    expect(result.success).toBe(false);
    const verdict = response.status === 402 ? 'rejected' : response.status === 503 ? 'transient' : 'unconfirmed';
    const decision = [verdict, response.status === 402, result.retryable === true, result.safeToReplay === true,
      answer.retryable === true, response.headers.has('Retry-After'), posts] as const;
    return { decision, result, response, answer, request };
  } finally {
    settle.mockRestore();
  }
}

afterEach(() => vi.unstubAllGlobals());

describe.each(['releaseViaFacilitator', 'refundViaFacilitator'] as const)('%s escrow transaction hash', operation => {
  const hash = '0x' + 'aB'.repeat(32);
  const reason = 'settlement_unconfirmed' + REF;

  function settle() {
    const client = new AdvancedEscrowClient({ getAddress: async () => PAYER }, {
      chainId: 8453, facilitatorUrl: FACILITATOR,
    });
    return client[operation](client.buildPaymentInfo(PAY_TO, '10000', 'micro'));
  }

  describe.each([200, 502])('HTTP %i', status => {
    it('keeps a valid hash while reporting failure', async () => {
      const request = stubFacilitator(status, { success: false, transaction: hash, errorReason: reason }, 'settle');
      expect(await settle()).toMatchObject({
        success: false, error: reason, transaction: hash, transactionHash: hash, retryable: false, safeToReplay: false,
      });
      expect(request).toHaveBeenCalledTimes(1);
    });

    it('omits the hash when transaction is missing', async () => {
      stubFacilitator(status, { success: false, errorReason: reason }, 'settle');
      const result = await settle();
      expect(result).toMatchObject({ success: false, error: reason });
      expect(result).not.toHaveProperty('transactionHash');
    });

    it.each([
      ['null', null],
      ['empty', ''],
      ['blank', ' '],
      ['prefix only', '0x'],
      ['number', 123],
      ['boolean', false],
      ['array', [hash]],
      ['missing prefix', hash.slice(2)],
      ['uppercase prefix', '0X' + hash.slice(2)],
      ['leading space', ' ' + hash],
      ['trailing space', hash + ' '],
      ['trailing newline', hash + '\n'],
      ['too short', hash.slice(0, -1)],
      ['too long', hash + '0'],
      ['non-hex digit', hash.slice(0, -1) + 'g'],
      ['Unicode digit', hash.slice(0, -1) + '\uFF11'],
    ])('omits transactionHash for an invalid transaction (%s)', async (_name, transaction) => {
      stubFacilitator(status, { success: false, transaction, errorReason: reason }, 'settle');
      const result = await settle();
      expect(result).toMatchObject({ success: false, error: reason });
      expect(result).not.toHaveProperty('transactionHash');
      if (typeof transaction === 'string' && transaction.trim()) {
        expect(result.transaction).toBe(transaction);
      }
    });

    it.each([{ transaction: { hash } }, { txHash: hash }])('keeps legacy transaction evidence for %j', async fields => {
      stubFacilitator(status, { success: false, errorReason: reason, ...fields }, 'settle');
      const result = await settle();
      expect(result).toMatchObject({ success: false, error: reason, transaction: hash });
      expect(result).not.toHaveProperty('transactionHash');
    });

    it.each([undefined, null, 0])('requires explicit false to keep a failed transaction hash (%s)', async success => {
      stubFacilitator(status, { success, transaction: hash, errorReason: reason }, 'settle');
      const result = await settle();
      expect(result).toMatchObject({ success: false, error: reason, transaction: hash });
      expect(result).not.toHaveProperty('transactionHash');
    });
  });

  it('returns the hash on success', async () => {
    stubFacilitator(200, { success: true, transaction: hash }, 'settle');
    expect(await settle()).toEqual({ success: true, transactionHash: hash });
  });

  it('reports an HTTP failure even when the body reports success', async () => {
    stubFacilitator(502, { success: true, transaction: hash, errorReason: reason }, 'settle');
    const result = await settle();
    expect(result).toMatchObject({ success: false, error: reason, status: 502, transaction: hash });
    expect(result).not.toHaveProperty('transactionHash');
  });

  it('reports a transport error without a hash', async () => {
    const request = vi.fn().mockRejectedValue(new TypeError('connection closed'));
    vi.stubGlobal('fetch', request);
    expect(await settle()).toEqual({ success: false, error: 'connection closed' });
    expect(request).toHaveBeenCalledTimes(1);
  });
});

describe('settlement response matrix', () => {
  it.each(STATUSES.flatMap(status => FIELDS.map(field => [status, field] as const)))('HTTP %i with %s', async (status, field) => {
    const row = BASELINE[status][field === 'error' ? 0 : 1].split(' ');
    expect(row.length).toBe(CODES.length);
    for (const [codeIndex, code] of CODES.entries()) {
      for (const [variantIndex, [transaction, suffix]] of VARIANTS.entries()) {
        const raw = code + suffix;
        const body = { success: false, [field]: raw,
          ...(status === 503 ? { reason: 'holder_unknown' } : {}),
          ...(transaction ? { transaction: TX } : {}) };
        const baselineKey = row[codeIndex][variantIndex] as keyof typeof OUTCOMES;
        const baseline = OUTCOMES[baselineKey];
        const { decision, result } = await observe(status, body);
        const label = JSON.stringify(body);
        expect([baseline[0], 'unconfirmed'], label).toContain(decision[0]);
        expect(decision.slice(1).every((value, index) => Number(value) <= Number(baseline[index + 1])), label).toBe(true);
        if (transaction || EVIDENCE.has(code)) {
          expect(decision, label).toEqual(OUTCOMES.A);
          expect(result.retryable, label).toBe(false);
          expect(result.safeToReplay, label).toBe(false);
          expect(result.retryAfterSeconds, label).toBeUndefined();
          if (EVIDENCE.has(code)) expect(result.errorCode, label).toBe(raw);
        } else {
          expect(decision, label).toEqual(baseline);
        }
      }
    }
  });
});

describe('settlement diagnostics', () => {
  it.each([429, 503].flatMap(status => [
    [status, 'transaction.already.submitted'],
    [status, 'transaction.already.submitted' + REF],
    [status, '  TRANSACTION.ALREADY.SUBMITTED' + REF + '  '],
  ] as const))('reads a submitted transaction on HTTP %i with %j', async (status, raw) => {
    const field = status === 429 ? 'error' : 'error_reason';
    const { decision, result } = await observe(status, {
      success: false, [field]: raw, ...(status === 503 ? { reason: 'holder_unknown' } : {}),
    });
    expect(decision).toEqual(OUTCOMES.A);
    expect(result).toMatchObject({ errorCode: raw, retryable: false, safeToReplay: false });
    expect(result.retryAfterSeconds).toBeUndefined();
  });

  it.each([200, 400, 429, 503].flatMap(status => FIELDS.map(field => [status, field] as const)))(
    'retains the wire diagnostic on HTTP %i with %s',
    async (status, field) => {
      for (const raw of ['invalid_address', 'invalid_address' + REF, 'receipt_other', ' RECEIPT_OTHER' + REF + ' ']) {
        const { decision, result } = await observe(status, {
          success: false, [field]: raw, ...(status === 503 ? { reason: 'holder_unknown' } : {}),
        });
        expect(result.errorReason).toBe(raw);
        expect(decision).toEqual(status === 429 || status === 503 ? OUTCOMES.D : OUTCOMES.A);
      }
    },
  );

  it.each([200, 429].flatMap(status => FIELDS.map(field => [status, field] as const)))(
    'prefers submission to a refusal on HTTP %i with %s',
    async (status, field) => {
      const other = field === 'errorReason' ? 'error_reason' : 'errorReason';
      for (const raw of ['transaction_already_submitted', ' TRANSACTION.ALREADY.SUBMITTED' + REF + ' ']) {
        const { decision, result } = await observe(status, {
          success: false, [other]: 'invalid_address', [field]: raw,
        });
        expect(result).toMatchObject({ errorCode: raw, errorReason: raw });
        expect(decision).toEqual(OUTCOMES.A);
      }
    },
  );

  it('retains the diagnostic of a pending reply without a success field', async () => {
    const { decision, result } = await observe(202, { invalidReason: 'settlement_in_progress' + REF });
    expect(result.errorReason).toBe('settlement_in_progress' + REF);
    expect(decision).toEqual(OUTCOMES.A);
  });

  it('reads an aliased diagnostic only when settlement is unsuccessful', async () => {
    stubFacilitator(200, { success: true, transaction: TX, invalidReason: 'receipt_other' + REF }, 'settle');
    const client = new FacilitatorClient({ baseUrl: FACILITATOR });
    const result = await client.settle(HEADER, REQUIREMENTS);
    expect(result).toMatchObject({ success: true, transactionHash: TX });
    expect(result.errorReason).toBeUndefined();
  });

  it.each([200, 429])('prefers the policy submission signal from a nested code on HTTP %i', async status => {
    const raw = 'forward_unconfirmed' + REF;
    const { decision, result } = await observe(status, {
      success: false, errorReason: 'invalid_address', detail: [{ reason: raw }],
    });
    expect(result).toMatchObject({ errorCode: raw, errorReason: raw });
    expect(decision).toEqual(OUTCOMES.A);
  });

  it.each([
    [400, 'contract_call_failed', OUTCOMES.A],
    [429, 'upstream_rate_limited', OUTCOMES.D],
  ] as const)('retains %s HTTP diagnostics for %s', async (status, code, baseline) => {
    const raw = code + REF;
    const { decision, result } = await observe(status, { success: false, invalidReason: raw });
    expect(result.errorReason).toBe(raw);
    expect(decision).toEqual(baseline);
  });

  it.each([200, 400, 409, 429])('uses the original retry policy for HTTP %i with an alias', async status => {
    for (const raw of ['authorization_in_flight', ' AUTHORIZATION_IN_FLIGHT' + REF + ' ']) {
      const { decision, result, response } = await observe(status, { success: false, error_reason: raw });
      expect(result.errorReason).toBe(raw);
      expect(result.errorCode).toBeUndefined();
      expect(decision).toEqual(status === 429 ? OUTCOMES.D : OUTCOMES.A);
      if (status === 409) expect(response.status).toBe(409);
    }
  });

  it.each(['future.token', 'transaction.already.submitted猫', 'transaction.already.submitted (ref: other)',
    '0xinvalid_address', '0Xinvalid_address', 'invalid_address (ref: other)', null, '　',
    42, { code: 'invalid_address' }, ['invalid_address']])('keeps the original response for %j', async value => {
    const { decision, result } = await observe(429, { error: 'future_token', invalidReason: value });
    expect(decision).toEqual(OUTCOMES.D);
    expect(result.errorCode).toBe('future_token');
    expect(result.errorReason).toBeUndefined();
  });

  it('keeps the settlement policy for a non-JSON HTTP reply', async () => {
    const request = vi.fn(async () => new Response('<html>Service unavailable</html>', { status: 429, headers: { 'Retry-After': '0' } }));
    vi.stubGlobal('fetch', request);
    const result = await new FacilitatorClient({ baseUrl: FACILITATOR }).settle(HEADER, REQUIREMENTS);
    expect(result).toMatchObject({ status: 429, retryable: true, safeToReplay: true });
    expect(result.errorReason).toBeUndefined();
    expect(request).toHaveBeenCalledTimes(3);
  });

  it('retains the diagnostic when the receipt cannot be read', async () => {
    const raw = 'invalid_address' + REF;
    const { decision, result } = await observe(200, { success: false, invalidReason: raw, receipt: {} });
    expect(decision).toEqual(OUTCOMES.C);
    expect(result.errorReason).toBe(raw);
  });

  it.each([[200, undefined], [200, {}], [400, undefined]] as const)(
    'returns the replay diagnostic to its binding on HTTP %i with receipt %j',
    async (status, receipt) => {
      const raw = 'invalid_address' + REF;
      stubFacilitator(status, { success: false, invalidReason: raw, receipt }, 'settle', { 'Idempotent-Replayed': 'true' });
      const client = new FacilitatorClient({ baseUrl: FACILITATOR });
      const bound = await client.settle(HEADER, REQUIREMENTS, { idempotencyKey: 'original-merchant-key' });
      const unbound = await client.settle(HEADER, REQUIREMENTS);
      expect(bound).toMatchObject({ success: false, errorReason: raw });
      expect(unbound).toMatchObject({ success: false });
      expect(unbound.errorReason).toBeUndefined();
    },
  );
});

describe('verification replay diagnostics', () => {
  const code = 'transaction_already_submitted';
  const reference = REF.toUpperCase();
  const raw = code + reference + '  ';
  const replayed = { 'Idempotent-Replayed': ' TRUE ' };

  it.each(['Express', 'Hono', 'fetch'] as const)('projects the reference to the original purchase through %s', async framework => {
    const context = purchaseContextHeader({
      ...createPurchaseContext(), method: 'GET', url: RESOURCE, bodySha256: vectors.cases[0].receipt.request.bodySha256!,
    });
    const receipt = { ...vectors.cases[0].receipt, operation: 'verify', status: 'verified', settlement: null };
    const next = vi.fn(() => new Response('paid'));
    const app = new Hono();
    app.use('*', createHonoMiddleware({
      accepts: [{ network: 'base', asset: ASSET, amount: '10000', payTo: PAY_TO }], facilitatorUrl: FACILITATOR,
    }) as never);
    app.get('*', next);
    const express = createPaymentMiddleware(
      () => ({ amount: '0.01', recipient: PAY_TO, resource: RESOURCE, chainName: 'base' }),
      { facilitatorUrl: FACILITATOR },
    );
    for (const [bound, marked] of [[false, true], [true, true], [false, false]]) {
      const request = stubFacilitator(200, { isValid: false, errorReason: raw, receipt }, 'verify', marked ? replayed : {});
      const headers = { 'x-payment': PAYMENT, ...(bound ? { 'x-uvd-purchase': context } : {}) };
      let response: Response;
      if (framework === 'Express') {
        const outputHeaders = new Headers();
        const set = (values: Record<string, string>) => new Headers(values).forEach((value, key) => outputHeaders.set(key, value));
        const json = vi.fn();
        const status = vi.fn((_code: number) => ({ json, set }));
        await express({ headers, method: 'GET', originalUrl: RESOURCE }, { status, set }, next);
        response = Response.json(json.mock.calls[0][0], { status: status.mock.calls[0][0], headers: outputHeaders });
      } else {
        const buyerRequest = new Request(RESOURCE, { headers });
        response = await (framework === 'Hono' ? app.fetch(buyerRequest) : paywall(buyerRequest));
      }

      const visibleCode = marked && !bound ? code : raw;
      expect(response.status).toBe(409);
      expect(response.headers.has('Retry-After')).toBe(false);
      const answer = await response.json();
      expect(answer).toMatchObject({ reason: visibleCode, retryable: false, safeToReplay: false });
      const propagated = Buffer.from(response.headers.get('Payment-Response') ?? '', 'base64').toString();
      expect(JSON.parse(propagated)).toMatchObject({ receipt, errorCode: visibleCode });
      if (marked && !bound) expect(JSON.stringify(answer) + propagated).not.toContain(reference.trim());
      expect(request.mock.calls.map(([url, init]) => [url, init.method])).toEqual([[`${FACILITATOR}/verify`, 'POST']]);
      expect(next).not.toHaveBeenCalled();
    }
  });

  it.each(['diagnosticCode', 'refusalReason'] as const)('keeps the replayed verify receipt with %s under its binding', async field => {
    const receipt = { ...vectors.cases[0].receipt, [field]: raw };
    stubFacilitator(200, { isValid: false, errorReason: raw, receipt }, 'verify', replayed);
    const client = new FacilitatorClient({ baseUrl: FACILITATOR });
    expect(await client.verify(HEADER, REQUIREMENTS)).toMatchObject({ receipt: null, errorCode: code });
    expect(await client.verify(HEADER, REQUIREMENTS, { idempotencyKey: 'original-merchant-key' }))
      .toMatchObject({ receipt, errorCode: raw });
  });

  it.each([200, 429])('projects the combined verification failure on HTTP %i', async status => {
    const request = stubFacilitator(status, { isValid: false, errorReason: raw, receipt: {} }, 'verify', replayed);
    const client = new FacilitatorClient({ baseUrl: FACILITATOR });
    const result = await client.verifyAndSettle(HEADER, REQUIREMENTS);
    expect(result).toMatchObject({ verified: false, settled: false, errorCode: code, retryable: false, safeToReplay: false });
    expect(JSON.stringify(result)).not.toContain(reference.trim());
    expect(request.mock.calls.map(([url, init]) => [url, init.method])).toEqual([[`${FACILITATOR}/verify`, 'POST']]);

    const bound = await client.verifyAndSettle(HEADER, REQUIREMENTS, { idempotencyKey: 'original-merchant-key' });
    expect(bound).toMatchObject({ verified: false, settled: false, errorCode: raw, retryable: false, safeToReplay: false });
  });

  it('treats a null key from JavaScript as fresh for verify and verifyAndSettle', async () => {
    stubFacilitator(200, { isValid: false, errorReason: raw }, 'verify', replayed);
    const client = new FacilitatorClient({ baseUrl: FACILITATOR });
    const options = { idempotencyKey: null as unknown as string };
    expect(await client.verify(HEADER, REQUIREMENTS, options)).toMatchObject({ errorCode: code });
    expect(await client.verifyAndSettle(HEADER, REQUIREMENTS, options)).toMatchObject({ errorCode: code });
  });

  it.each([
    ['omitted', undefined, false], ['null', null, false], ['the original key', 'test-existing-purchase-key', true],
  ])('keeps a settle replay reference with the original purchase when the key is %s', async (_name, key, bound) => {
    stubFacilitator(200, { success: false, invalidReason: raw }, 'settle', replayed);
    const client = new FacilitatorClient({ baseUrl: FACILITATOR });
    const options = key === undefined ? {} : { idempotencyKey: key as string };
    const result = await client.settle(HEADER, REQUIREMENTS, options);
    expect(JSON.stringify(result).toLowerCase().includes(REF.trim())).toBe(bound);
    expect(result).toMatchObject({ success: false, retryable: false, safeToReplay: false });
    expect(vi.mocked(fetch)).toHaveBeenCalledTimes(1);
  });

  it('does not promote an opaque error code when removing its reference', async () => {
    stubFacilitator(200, { isValid: false, errorCode: 'authorization_in_flight' + REF }, 'verify', replayed);
    const response = await paywall(new Request(RESOURCE, { headers: { 'X-PAYMENT': PAYMENT } }));
    expect(response.status).toBe(402);
    expect(await response.text()).not.toContain(REF.trim());
  });
});

describe('settlement receipt and protocol diagnostics', () => {
  it.each(['transaction_already_submitted' + REF, ' TransactionAlreadySubmitted ' + REF.toUpperCase()])(
    'stops settlement replays on HTTP 429 when the receipt diagnostic is %j', async diagnosticCode => {
      const receipt = { ...vectors.cases[0].receipt, operation: 'settle', status: 'unknown', settlement: null, diagnosticCode };
      const { answer, decision, result } = await observe(429, { success: false, receipt });
      expect(decision).toEqual(OUTCOMES.A);
      expect(result).toMatchObject({ receipt, errorCode: 'settlement_unconfirmed', retryable: false, safeToReplay: false });
      expect(answer).not.toHaveProperty('transaction');
    },
  );

  const diagnosticCode = 'transaction_already_submitted' + REF;
  it.each([
    { operation: 'verify' }, { requestHash: 'invalid' }, { diagnosticCode: undefined, refusalReason: diagnosticCode },
    { diagnosticCode: null }, { diagnosticCode: '' }, { diagnosticCode: '　' }, { diagnosticCode: 'receipt_other' + REF },
  ])('retains the 429 policy for a receipt without a settlement submission diagnostic %j', async fields => {
    const receipt = { ...vectors.cases[0].receipt, operation: 'settle', status: 'unknown', settlement: null, diagnosticCode, ...fields };
    const { decision } = await observe(429, { success: false, receipt });
    expect(decision).toEqual(OUTCOMES.D);
  });

  it('preserves the 429 verify retry policy with a pending settle receipt diagnostic', async () => {
    const receipt = { ...vectors.cases[0].receipt, operation: 'settle', status: 'pending', settlement: null, diagnosticCode };
    const fetchImpl = vi.fn(async () => Response.json({ receipt }, { status: 429 }));
    const { error } = await facilitatorFetch(`${FACILITATOR}/verify`, { method: 'POST' }, {
      timeoutMs: 500, fetchImpl, sleepImpl: async () => {},
    });
    expect(error).toMatchObject({ retryable: true, safeToReplay: true });
    expect(fetchImpl).toHaveBeenCalledTimes(3);
  });

  const protocolCodes = [[400, 'receipt_request_not_supported'], [400, 'reserved_idempotency_key'], [409, 'receipt_resource_mismatch']] as const;
  const protocolCases = protocolCodes.flatMap(([status, code]) =>
    FIELDS.flatMap(field => ['', REF].map(suffix => [status, code, field, suffix] as const)),
  );
  it.each(protocolCases)('retains protocol diagnostic on HTTP %i %s via %s with suffix %j', async (status, code, field, suffix) => {
    const raw = code + suffix;
    const { decision, result } = await observe(status, { success: false, [field]: raw });
    expect(decision).toEqual(OUTCOMES.A);
    expect(result.errorReason).toBe(raw);
  });
});

describe('payment response fields', () => {
  it('propagates the replay diagnostic with the purchase context', async () => {
    const raw = 'invalid_address' + REF;
    const context = purchaseContextHeader({
      ...createPurchaseContext(), method: 'GET', url: RESOURCE, bodySha256: vectors.cases[0].receipt.request.bodySha256!,
    });
    const receipt = { ...vectors.cases[0].receipt, status: 'rejected', settlement: null };
    for (const bound of [false, true]) {
      const { response } = await observe(200, { success: false, invalidReason: raw, receipt },
        { 'Idempotent-Replayed': 'true' }, bound ? { 'X-UVD-Purchase': context } : {});
      const propagated = JSON.parse(Buffer.from(response.headers.get('Payment-Response') ?? '', 'base64').toString());
      expect(propagated.receipt).toMatchObject({ status: 'rejected' });
      expect(propagated.errorReason).toBe(bound ? raw : undefined);
    }
  });

  it.each(['errorReason', 'error_reason'] as const)('redacts the reference in a replayed rejection with %s', async field => {
    const receipt = { ...vectors.cases[0].receipt, status: 'rejected', settlement: null };
    const { decision, response, answer } = await observe(200, {
      success: false, [field]: 'invalid_address' + REF, error: 'authorization_in_flight' + REF, receipt,
    }, { 'Idempotent-Replayed': 'true' });
    expect(decision).toEqual(OUTCOMES.A);
    const propagated = JSON.parse(Buffer.from(response.headers.get('Payment-Response') ?? '', 'base64').toString());
    expect(propagated.errorReason).toBe('invalid_address');
    expect(JSON.stringify(answer) + JSON.stringify(propagated)).not.toContain(REF.trim());
  });

  it.each(['diagnosticCode', 'refusalReason'] as const)('keeps a replayed receipt with %s under its original binding', async field => {
    const context = purchaseContextHeader({
      ...createPurchaseContext(), method: 'GET', url: RESOURCE, bodySha256: vectors.cases[0].receipt.request.bodySha256!,
    });
    const receipt = { ...vectors.cases[0].receipt, status: 'rejected', settlement: null, [field]: 'invalid_address' + REF };
    const facilitatorHeaders = { 'Idempotent-Replayed': 'true' };
    const unbound = await observe(200, { success: false, receipt }, facilitatorHeaders);
    expect(unbound.decision).toEqual(OUTCOMES.A);
    expect(unbound.response.headers.has('Payment-Response')).toBe(false);
    expect(JSON.stringify(unbound.answer)).not.toContain(REF.trim());

    const bound = await observe(200, { success: false, receipt }, facilitatorHeaders, { 'X-UVD-Purchase': context });
    expect(bound.decision).toEqual(OUTCOMES.A);
    const header = Buffer.from(bound.response.headers.get('Payment-Response') ?? '', 'base64').toString();
    expect(JSON.parse(header).receipt).toEqual(receipt);
  });

  it.each([' TRANSACTION_ALREADY_SUBMITTED ', 'TransactionAlreadySubmitted', 'transaction-already-submitted'])('reads %j', async code => {
    const { result, response, answer } = await observe(200, { success: false, error_reason: code + REF, error: 42 });
    expect(result.errorCode).toBe(code + REF);
    expect(response.status).toBe(409);
    expect(answer).toMatchObject({ reason: code + REF, retryable: false, safeToReplay: false });
  });

  it.each([null, 0, false, '', '　', { message: 'transaction_already_submitted' }, ['transaction_already_submitted']])(
    'accepts the existing response with %j', async value => {
      const { decision } = await observe(429, { error: value, errorReason: value, error_reason: value, invalidReason: value });
      expect(decision).toEqual(OUTCOMES.D);
    },
  );

  it.each([
    'transaction_submitted', 'settlement_in_progress', 'invalid_address', 'broadcast_uncertainty',
    'référence', 'transaction_already_submitted猫',
  ])('keeps %j in context', async code => {
    const { decision, result } = await observe(429, { error: 'future_token', errorReason: code + REF, message: 'broadcast_uncertain' });
    expect(decision).toEqual(OUTCOMES.D);
    expect(result.errorCode).toBe('future_token');
  });

  it('keeps other reference text in its original context', async () => {
    const { decision } = await observe(429, { errorReason: 'transaction_already_submitted (ref: other)' });
    expect(decision).toEqual(OUTCOMES.D);
  });

  it.each([2, ' ', null, { hash: [] }])('reads the available hash with transaction %j', async transaction => {
    const hash = '0X' + 'AB'.repeat(32);
    const { decision, result } = await observe(503, { transaction, transactionHash: hash, reason: 'holder_unknown' });
    expect(decision).toEqual(OUTCOMES.A);
    expect(result.transaction).toBe(hash);
  });

  it.each([
    { transaction: { hash: TX } }, { txHash: TX }, { tx_hash: TX }, { transaction_hash: TX },
  ])('reads the available transaction from %j', async fields => {
    const { decision, result } = await observe(200, { success: false, ...fields });
    expect(decision).toEqual(OUTCOMES.A);
    expect(result.retryable).toBe(false);
    expect(result.transactionHash).toBe(TX);
  });

  it.each([200, 429, 503])('reports verification evidence from HTTP %i', async status => {
    const request = stubFacilitator(status, {
      isValid: false, error_reason: 'broadcast_uncertain' + REF, reason: 'holder_unknown',
    }, 'verify');
    const response = await paywall(new Request(RESOURCE, { headers: { 'X-PAYMENT': PAYMENT } }));
    expect(response.status).toBe(500);
    expect(response.headers.has('Retry-After')).toBe(false);
    expect(await response.json()).toMatchObject({ errorCode: 'broadcast_uncertain' + REF, retryable: false });
    expect(request.mock.calls.map(([url, init]) => [url, init.method])).toEqual([[`${FACILITATOR}/verify`, 'POST']]);
  });

  it.each([200, 400])('answers verification HTTP %i with the request outcome', async status => {
    stubFacilitator(status, { isValid: false, invalidReason: 'invalid_signature' }, 'verify');
    const response = await paywall(new Request(RESOURCE, { headers: { 'X-PAYMENT': PAYMENT } }));
    expect(response.status).toBe(402);
  });

  it('reads nested facilitator diagnostics', async () => {
    const raw = 'transaction_already_submitted' + REF;
    const { decision, result } = await observe(503, { reason: 'holder_unknown', errors: [{ error: raw }] });
    expect(decision).toEqual(OUTCOMES.A);
    expect(result.errorCode).toBe(raw);
  });

  it.each(['/settle', '/verify', '/register'])('applies the response policy for %s', async path => {
    const fetchImpl = vi.fn(async () => Response.json({ errorReason: 'broadcast_uncertain' + REF }, { status: 429 }));
    const { error } = await facilitatorFetch(FACILITATOR + path, { method: 'POST' }, {
      timeoutMs: 500, fetchImpl, sleepImpl: async () => {},
    });
    expect(error?.retryable).toBe(path === '/register');
    expect(fetchImpl).toHaveBeenCalledTimes(path === '/register' ? 3 : 1);
  });

  it('uses the response policy of the HTTP method', async () => {
    const fetchImpl = vi.fn(async () => Response.json({ errorReason: 'broadcast_uncertain' + REF }, { status: 429 }));
    const { error } = await facilitatorFetch(`${FACILITATOR}/settle`, { method: 'GET' }, {
      timeoutMs: 500, fetchImpl, sleepImpl: async () => {},
    });
    expect(error?.retryable).toBe(true);
    expect(fetchImpl).toHaveBeenCalledTimes(3);
  });

  it.each(['null', '<html>Service unavailable</html>'])('reads the transport decision for %j', async body => {
    const fetchImpl = vi.fn(async () => new Response(body, { status: 502 }));
    const { error } = await facilitatorFetch(`${FACILITATOR}/settle`, { method: 'POST' }, { timeoutMs: 500, fetchImpl });
    expect(error).toMatchObject({ retryable: true, safeToReplay: false });
    expect(fetchImpl).toHaveBeenCalledTimes(1);
  });

  it('returns the successful settlement result', async () => {
    stubFacilitator(200, { success: true, transaction: TX, invalidReason: 'broadcast_uncertain' }, 'settle');
    const result = await new FacilitatorClient({ baseUrl: FACILITATOR }).settle(HEADER, REQUIREMENTS);
    expect(result).toMatchObject({ success: true, transactionHash: TX });
    expect(result.errorReason).toBeUndefined();
    expect(result.retryable).toBeUndefined();
    expect(result.errorCode).toBeUndefined();
  });

  it.each(['verify', 'settle'] as const)('returns the selected diagnostics for %s', async operation => {
    const raw = 'broadcast_uncertain' + REF;
    stubFacilitator(operation === 'verify' ? 200 : 503, {
      isValid: false, success: false, errorReason: raw, reason: 'holder_unknown',
      error: { email: 'example@example.test', wallet: PAYER, agent_id: 123 },
    }, operation);
    const response = await paywall(new Request(RESOURCE, { headers: { 'X-PAYMENT': PAYMENT } }));
    expect(response.status).toBe(500);
    const answer = await response.text();
    expect(JSON.parse(answer)).toMatchObject({ errorCode: raw, retryable: false });
    expect(answer).not.toMatch(/example@example\.test|agent_id|wallet/);
  });

  it('returns the selected identifiers for a transaction response', async () => {
    const { response, answer } = await observe(200, {
      success: false, error: 'authorization_in_flight', transaction: TX,
      paymentId: { agent_id: 123, email: 'example@example.test' },
    });
    expect(response.status).toBe(500);
    expect(answer).not.toHaveProperty('paymentId');
    expect(answer).not.toHaveProperty('errorCode');

    const alias = await observe(503, {
      error: 'diagnostic for example@example.test', transactionHash: TX, reason: 'holder_unknown',
    });
    expect(alias.response.status).toBe(500);
    expect(alias.answer).toMatchObject({ transaction: TX, retryable: false });
    expect(JSON.stringify(alias.answer)).not.toContain('example@example.test');
  });

  it.each(['confirmed', 'pending', 'unknown'])('reads the settlement evidence of a %s receipt', async status => {
    const receipt = {
      ...vectors.cases[0].receipt, operation: 'settle', status,
      settlement: { id: TX, idType: 'evm-transaction-hash' },
    };
    const { decision, result } = await observe(503, { reason: 'holder_unknown', receipt });
    expect(decision).toEqual(OUTCOMES.A);
    expect(result.receipt).toMatchObject({ status });
  });

  it.each([
    { proofOfPayment: PROOF },
    { proofOfPayment: null, proof_of_payment: { ...PROOF, transactionHash: ' 0XAB ' } },
    { proofOfPayment: { ...PROOF, transactionHash: 'nonEvmTransactionId' } },
  ])('vetoes settlement retries with a payment proof %j', async fields => {
    for (const status of [200, 429, 503]) {
      const { decision, result, answer } = await observe(status, { success: false, reason: 'holder_unknown', ...fields });
      expect(decision).toEqual(OUTCOMES.A);
      expect(result).toMatchObject({ errorCode: 'settlement_unconfirmed', retryable: false, safeToReplay: false });
      expect(answer).not.toHaveProperty('transaction');
    }
  });

  it.each([null, PROOF.transactionHash, { ...PROOF, transactionHash: null }, { ...PROOF, transactionHash: 42 },
    { ...PROOF, transactionHash: '' }, { ...PROOF, transactionHash: '　' },
  ])('keeps the transport decision without a usable payment proof %j', async value => {
    const { decision } = await observe(429, { proofOfPayment: value, proof_of_payment: value });
    expect(decision).toEqual(OUTCOMES.D);
  });

  it.each([undefined, null, 42, '', '　'])('keeps the transport decision for a pending receipt with ID %j', async id => {
    const receipt = {
      ...vectors.cases[0].receipt, operation: 'settle', status: 'pending',
      settlement: id === undefined ? null : { id, idType: 'evm-transaction-hash' },
    };
    const { decision } = await observe(503, { reason: 'holder_unknown', receipt });
    expect(decision).toEqual(OUTCOMES.D);
  });

  it.each([{ operation: 'verify' }, { requestHash: 'invalid' }])(
    'keeps the transport decision for a receipt with %j', async fields => {
      const receipt = {
        ...vectors.cases[0].receipt, operation: 'settle', status: 'pending',
        settlement: { id: TX, idType: 'evm-transaction-hash' }, ...fields,
      };
      const { decision } = await observe(429, { receipt });
      expect(decision).toEqual(OUTCOMES.D);
    },
  );

  it('keeps the verification policy for settlement evidence', async () => {
    const receipt = {
      ...vectors.cases[0].receipt, operation: 'settle', status: 'pending',
      settlement: { id: TX, idType: 'evm-transaction-hash' },
    };
    const fetchImpl = vi.fn(async () => Response.json({ receipt, proofOfPayment: PROOF }, { status: 429 }));
    const { error } = await facilitatorFetch(`${FACILITATOR}/verify`, { method: 'POST' }, {
      timeoutMs: 500, fetchImpl, sleepImpl: async () => {},
    });
    expect(error).toMatchObject({ retryable: true, safeToReplay: true });
    expect(fetchImpl).toHaveBeenCalledTimes(3);
  });

  it('keeps the facilitator retry veto when a pending receipt has no transaction', async () => {
    const receipt = { ...vectors.cases[0].receipt, status: 'pending', settlement: null };
    const { decision } = await observe(429, { receipt, retryable: false });
    expect(decision).toEqual(OUTCOMES.A);
  });

  it.each([false, true])('returns a failed replay to the purchase binding: %s', async bound => {
    const context = purchaseContextHeader({
      ...createPurchaseContext(), method: 'GET', url: RESOURCE, bodySha256: vectors.cases[0].receipt.request.bodySha256!,
    });
    const receipt = {
      ...vectors.cases[0].receipt, status: 'unknown',
      settlement: { id: TX, idType: 'evm-transaction-hash' },
    };
    const { decision, response, answer, request } = await observe(503, {
      transactionHash: TX, paymentId: 'payment-identifier', receipt,
      reason: 'holder_unknown', proofOfPayment: PROOF, diagnostic: { agent_id: 42, email: 'buyer@example.test' },
    }, { 'Idempotent-Replayed': ' TrUe ' }, bound ? { 'X-UVD-Purchase': context } : {});
    expect(decision).toEqual(OUTCOMES.A);
    const propagated = Buffer.from(response.headers.get('Payment-Response') ?? '', 'base64').toString();
    const [, settle] = request.mock.calls;
    const headers = new Headers(settle[1].headers);
    expect(headers.get('X-UVD-Purchase')).toBe(bound ? context : null);
    if (bound) {
      expect(answer).toMatchObject({ transaction: TX, paymentId: 'payment-identifier', retryable: false });
      expect(JSON.parse(propagated)).toMatchObject({ replayed: true, receipt: { settlement: { id: TX } } });
      expect(propagated).not.toContain(headers.get('Idempotency-Key'));
    } else {
      expect(answer).not.toHaveProperty('transaction');
      expect(answer).not.toHaveProperty('paymentId');
      const reply = JSON.stringify(answer) + propagated;
      for (const privateValue of [TX, 'payment-identifier', PAYER, 'agent_id', 'buyer@example.test']) {
        expect(reply).not.toContain(privateValue);
      }
    }
  });

  it('keeps the failed replay verdict when a pending receipt carries no transaction', async () => {
    const receipt = { ...vectors.cases[0].receipt, status: 'pending', settlement: null };
    const { decision, answer, response } = await observe(400, {
      receipt, error: 'settlement_in_progress', paymentId: 'private-payment',
    }, { 'Idempotent-Replayed': 'true' });
    expect(decision).toEqual(OUTCOMES.A);
    expect(response.headers.has('Payment-Response')).toBe(false);
    expect(JSON.stringify(answer)).not.toContain('private-payment');
  });

  it.each([400, 409])('keeps the diagnostics private for a failed replay with HTTP %i', async status => {
    const diagnostic = 'Use buyer@example.test to review transaction ' + TX;
    const { answer, decision } = await observe(status, { error: diagnostic }, { 'Idempotent-Replayed': 'true' });
    expect(decision).toEqual(OUTCOMES.A);
    expect(JSON.stringify(answer)).not.toMatch(/buyer@example\.test|Use buyer/);
    expect(JSON.stringify(answer)).not.toContain(TX);
  });

  it('preserves the failed replay verdict for an in-flight authorization without a transaction', async () => {
    const { answer, response, decision } = await observe(409, { error: 'authorization_in_flight' },
      { 'Idempotent-Replayed': 'true' });
    expect(decision).toEqual(OUTCOMES.C);
    expect(response.status).toBe(503);
    expect(answer).toMatchObject({ reason: 'authorization_in_flight', retryable: true, safeToReplay: false });
  });

  it('preserves the idempotency conflict in a failed replay', async () => {
    const { answer, decision } = await observe(409, { error: 'idempotency_key_conflict' },
      { 'Idempotent-Replayed': 'true' });
    expect(decision).toEqual(OUTCOMES.A);
    expect(answer).toMatchObject({ reason: 'idempotency_key_conflict', retryable: false, safeToReplay: false });
  });

  it.each(['verify', 'settle'] as const)('reads %s evidence alongside an unreadable receipt', async operation => {
    const raw = 'transaction_already_submitted' + REF;
    const fetch = stubFacilitator(200, { isValid: false, success: false, errorReason: raw, receipt: {} }, operation);
    const response = await paywall(new Request(RESOURCE, { headers: { 'X-PAYMENT': PAYMENT } }));
    expect(response.status).toBe(409);
    expect(await response.json()).toMatchObject({ reason: raw, retryable: false, safeToReplay: false });
    expect(fetch.mock.calls.filter(([url]) => url.endsWith(`/${operation}`))).toHaveLength(1);
    expect(response.headers.has('Payment-Response')).toBe(false);
  });

  it.each([false, true])('reports replay evidence with a pending receipt: %s', async withReceipt => {
    const raw = 'transaction_already_submitted' + REF;
    const body = {
      success: false, transaction: TX, error: 'settlement_in_progress', errorReason: raw,
      paymentId: 'settlement-id', proofOfPayment: { transactionHash: TX },
      ...(withReceipt ? { receipt: { ...vectors.cases[0].receipt, status: 'pending', settlement: null } } : {}),
    };
    stubFacilitator(200, body, 'settle', { 'Idempotent-Replayed': 'true' });
    const client = new FacilitatorClient({ baseUrl: FACILITATOR });
    const direct = await client.settle(HEADER, REQUIREMENTS);
    const combined = await client.verifyAndSettle(HEADER, REQUIREMENTS);
    for (const result of [direct, combined]) {
      expect(result).toMatchObject({ errorCode: 'transaction_already_submitted', retryable: false, safeToReplay: false });
      expect(result).not.toHaveProperty('paymentId');
      expect(result.transactionHash).toBeUndefined();
      expect(result.retryAfterSeconds).toBeUndefined();
    }
    expect(direct.proofOfPayment).toBeUndefined();
    const response = await paywall(new Request(RESOURCE, { headers: { 'X-PAYMENT': PAYMENT } }));
    expect(response.status).toBe(409);
    expect(response.headers.has('Retry-After')).toBe(false);
    const answer = (await response.text()) + Buffer.from(response.headers.get('Payment-Response') ?? '', 'base64').toString();
    expect(answer).not.toMatch(/settlement-id|proofOfPayment|transactionHash/);
    expect(answer).not.toContain(REF.trim());
  });

  it.each([200, 429].flatMap(status => ['transaction_already_submitted', 'broadcast_uncertain'].map(code => [status, code] as const)))(
    'keeps a replayed %i %s reference under the original purchase',
    async (status, code) => {
      const context = purchaseContextHeader({
        ...createPurchaseContext(), method: 'GET', url: RESOURCE, bodySha256: vectors.cases[0].receipt.request.bodySha256!,
      });
      const raw = code + REF + '  ';
      const receipt = { ...vectors.cases[0].receipt, status: 'pending', settlement: null };
      for (const bound of [false, true]) {
        const { decision, result, response, answer } = await observe(status, {
          success: false, invalidReason: raw, receipt,
        }, { 'Idempotent-Replayed': 'true' }, bound ? { 'X-UVD-Purchase': context } : {});
        expect(decision).toEqual(OUTCOMES.A);
        expect(answer.reason).toBe(bound ? raw : code);
        const header = Buffer.from(response.headers.get('Payment-Response') ?? '', 'base64').toString();
        if (bound) {
          expect(result).toMatchObject({ errorCode: raw, errorReason: raw, retryable: false, safeToReplay: false });
          expect(JSON.parse(header)).toMatchObject({ errorReason: raw });
        } else {
          expect(JSON.stringify(answer) + header).not.toContain(REF.trim());
        }
      }
    },
  );

  it.each(['authorize', 'releaseViaFacilitator', 'refundViaFacilitator'] as const)(
    'reads escrow diagnostics for %s without changing the request amount',
    async operation => {
      const client = new AdvancedEscrowClient({ getAddress: async () => PAYER, signTypedData: async () => '0xdead' }, {
        chainId: 8453, facilitatorUrl: FACILITATOR,
      });
      const payment = client.buildPaymentInfo(PAY_TO, '10000', 'micro');
      const raw = 'receipt_other' + REF;
      const submitted = 'transaction_already_submitted' + REF;
      for (const [status, body, diagnostic] of [
        [200, { invalidReason: raw }, raw],
        [400, { error_reason: raw }, raw],
        [200, { errorReason: 'invalid_address', invalidReason: submitted }, submitted],
        [429, { errorReason: 'invalid_address', invalidReason: submitted }, submitted],
        [200, { errorReason: 'invalid_address', detail: [{ reason: submitted }] }, submitted],
        [200, { errorReason: 'future_token' }, 'future_token'],
      ] as const) {
        const request = stubFacilitator(status, { success: false, ...body }, 'settle');
        const result = operation === 'authorize' ? await client.authorize(payment) : await client[operation](payment, '1234');
        expect(result).toMatchObject({ success: false, error: diagnostic });
        expect(request).toHaveBeenCalledTimes(1);
        const [url, init] = request.mock.calls[0];
        expect(url).toBe(FACILITATOR + '/settle');
        expect(init.method).toBe('POST');
        const sent = JSON.parse(String(init.body));
        expect(sent.payload.paymentInfo.maxAmount).toBe('10000');
        if (operation === 'authorize') {
          expect(sent.payload.authorization.value).toBe('10000');
          expect(sent.paymentRequirements.maxAmountRequired).toBe('10000');
        } else {
          expect(sent.payload.amount).toBe('1234');
        }
      }
    },
  );

  it.each(['releaseViaFacilitator', 'refundViaFacilitator'] as const)('reads %s payment evidence', async operation => {
    const raw = 'broadcast_uncertain' + REF;
    const client = new AdvancedEscrowClient({ getAddress: async () => PAYER }, {
      chainId: 8453, facilitatorUrl: FACILITATOR,
    });
    const payment = client.buildPaymentInfo(PAY_TO, '10000', 'micro');
    for (const status of [200, 503]) {
      const request = stubFacilitator(status, { success: false, error_reason: raw, reason: 'holder_unknown' }, 'settle');
      expect(await client[operation](payment)).toMatchObject({
        success: false, errorCode: raw, retryable: false, safeToReplay: false,
      });
      expect(request).toHaveBeenCalledTimes(1);

      const proofRequest = stubFacilitator(status, { success: false, proofOfPayment: PROOF, reason: 'holder_unknown' }, 'settle');
      expect(await client[operation](payment)).toMatchObject({
        success: false, errorCode: 'settlement_unconfirmed', retryable: false, safeToReplay: false,
      });
      expect(proofRequest).toHaveBeenCalledTimes(1);
    }
  });

  it('reads the authorization response fields', async () => {
    const raw = 'transaction_already_submitted' + REF;
    const request = stubFacilitator(400, { invalidReason: raw, transaction_hash: TX }, 'settle');
    const client = new AdvancedEscrowClient({ getAddress: async () => PAYER, signTypedData: async () => '0xdead' }, {
      chainId: 8453, facilitatorUrl: FACILITATOR,
    });
    const payment = client.buildPaymentInfo(PAY_TO, '10000', 'micro');
    expect(await client.authorize(payment)).toMatchObject({ success: false, error: raw, transactionHash: TX });
    expect(request).toHaveBeenCalledTimes(1);

    const proofRequest = stubFacilitator(429, { proof_of_payment: PROOF }, 'settle');
    expect(await client.authorize(payment)).toMatchObject({ success: false, error: 'settlement_unconfirmed' });
    expect(proofRequest).toHaveBeenCalledTimes(1);
  });

  it('answers the Express verification result', async () => {
    const raw = 'broadcast_uncertain' + REF;
    stubFacilitator(400, { invalidReason: raw }, 'verify');
    const middleware = createPaymentMiddleware(
      () => ({ amount: '0.01', recipient: PAY_TO, resource: RESOURCE, chainName: 'base' }),
      { facilitatorUrl: FACILITATOR },
    );
    const json = vi.fn();
    const set = vi.fn();
    const status = vi.fn(() => ({ json, set }));
    const next = vi.fn();
    await middleware({ headers: { 'x-payment': PAYMENT } }, { status, set }, next);
    expect(status).toHaveBeenCalledWith(500);
    expect(json).toHaveBeenCalledWith({ error: 'Payment status is unconfirmed', errorCode: raw, retryable: false, safeToReplay: false });
    expect(next).not.toHaveBeenCalled();
  });
});
