/**
 * uvd-x402-sdk
 *
 * x402 Payment SDK - Gasless crypto payments using the Ultravioleta facilitator.
 *
 * Supports 31 blockchain networks:
 * - EVM (19): Base, Ethereum, Polygon, Arbitrum, Optimism, Avalanche, Celo, HyperEVM, Unichain, Monad, Scroll, SKALE Base (mainnet + Sepolia), Robinhood Chain (mainnet + testnet), HashKey Chain (mainnet + testnet), Arc mainnet + testnet
 * - SVM (2): Solana, Fogo
 * - Stellar (1): Stellar
 * - NEAR (1): NEAR Protocol
 * - Algorand (2): Algorand mainnet and testnet
 * - Sui (2): Sui mainnet and testnet
 * - XRPL (2): XRP Ledger mainnet and testnet
 *
 * Supports both x402 v1 and v2 protocols.
 *
 * @example Basic usage (EVM)
 * ```ts
 * import { X402Client } from 'uvd-x402-sdk';
 *
 * const client = new X402Client({ defaultChain: 'base' });
 *
 * // Connect wallet
 * await client.connect('base');
 *
 * // Create payment
 * const result = await client.createPayment({
 *   recipient: '0x...',
 *   amount: '10.00',
 * });
 *
 * // Use result.paymentHeader in X-PAYMENT HTTP header
 * ```
 *
 * @example With SVM (Solana/Fogo)
 * ```ts
 * import { SVMProvider } from 'uvd-x402-sdk/solana';
 * import { getChainByName } from 'uvd-x402-sdk';
 *
 * const svm = new SVMProvider();
 * const address = await svm.connect();
 *
 * // Solana payment
 * const solanaConfig = getChainByName('solana')!;
 * const payload = await svm.signPayment(paymentInfo, solanaConfig);
 * const header = svm.encodePaymentHeader(payload, solanaConfig);
 *
 * // Fogo payment (same provider, different config)
 * const fogoConfig = getChainByName('fogo')!;
 * const fogoPayload = await svm.signPayment(paymentInfo, fogoConfig);
 * const fogoHeader = svm.encodePaymentHeader(fogoPayload, fogoConfig);
 * ```
 *
 * @example With NEAR
 * ```ts
 * import { NEARProvider } from 'uvd-x402-sdk/near';
 * import { getChainByName } from 'uvd-x402-sdk';
 *
 * const near = new NEARProvider();
 * const accountId = await near.connect();
 * const nearConfig = getChainByName('near')!;
 * const payload = await near.signPayment(paymentInfo, nearConfig);
 * const header = near.encodePaymentHeader(payload);
 * ```
 *
 * @example With Algorand
 * ```ts
 * import { AlgorandProvider } from 'uvd-x402-sdk/algorand';
 * import { getChainByName } from 'uvd-x402-sdk';
 *
 * const algorand = new AlgorandProvider();
 * const address = await algorand.connect();
 * const algorandConfig = getChainByName('algorand')!;
 * const payload = await algorand.signPayment(paymentInfo, algorandConfig);
 * const header = algorand.encodePaymentHeader(payload, algorandConfig);
 * ```
 *
 * @example With Sui (Sponsored Transactions)
 * ```ts
 * import { SuiProvider } from 'uvd-x402-sdk/sui';
 * import { getChainByName } from 'uvd-x402-sdk';
 *
 * const sui = new SuiProvider();
 * const address = await sui.connect();
 * const suiConfig = getChainByName('sui')!;
 * const payload = await sui.signPayment(paymentInfo, suiConfig);
 * const header = sui.encodePaymentHeader(payload, suiConfig);
 * // User pays ZERO gas - facilitator sponsors the transaction
 * ```
 *
 * @example With XRPL (t54 pre-signed Payment blob)
 * ```ts
 * import { XRPLProvider } from 'uvd-x402-sdk/xrpl';
 * import { getChainByName } from 'uvd-x402-sdk';
 *
 * const xrpl = new XRPLProvider({ seed: process.env.XRPL_SEED });
 * const address = await xrpl.connect();
 * const xrplConfig = getChainByName('xrpl')!;
 * const payload = await xrpl.signPayment(paymentInfo, xrplConfig); // { signedTxBlob }
 * const header = xrpl.encodePaymentHeader(payload);
 * ```
 *
 * @example With React
 * ```tsx
 * import { X402Provider, useX402, usePayment } from 'uvd-x402-sdk/react';
 *
 * function App() {
 *   return (
 *     <X402Provider>
 *       <PaymentButton />
 *     </X402Provider>
 *   );
 * }
 * ```
 *
 * @packageDocumentation
 */

// Main client
// DX402 durable-evidence: recover a paid response after the fact.
export {
  EVIDENCE_HEADER,
  DX402Error,
  EvidenceSkipped,
  ContentHashMismatch,
  isEndToEnd,
  contentHash,
  paymentId as dx402PaymentId,
  parseEvidenceHeader,
  evidenceFromHeaders,
  dereferencePointer,
  parseSealed,
  unseal,
  recoverEvidence,
  // seller side
  sealEvidence,
  ed25519ToX25519,
  payerKeyFromEvmSignature,
  sealedRoles,
  anchorDigest,
  signAnchorEd25519,
  signAnchorEvm,
  ZERO_ADDRESS,
  sealEvidenceTo,
  payerKeyFromSolanaAddress,
  anchorEvidence,
  availableBackends,
  type BackendOffer,
  // Reachable only via a deep import before this: the helper that exists so
  // nobody hand-builds a digest was the one you had to already know about.
  sellerDigestFor,
  ANCHOR_MAX_REQUEST_BYTES,
  evidenceHeader,
} from './dx402';
export type { AnchoredEvidence, EvidenceMode, RecipientRole, AnchorOptions } from './dx402';

export { X402Client } from './client';

// ============================================================================
// Buyer policy - what this buyer is allowed to sign, decided before it signs
// ============================================================================

export {
  PurchasePolicy,
  PolicyRefusedError,
  decideOnChallenge,
  noReadableOffer,
  offerValidUntil,
  offerAsset,
  canonicalRecipient,
  assetKey,
  OFFER_VALIDITY_EXTENSION,
} from './policy';
export type {
  PolicyAsset,
  PolicyRefusal,
  PolicyRefusalCode,
  PolicyApproval,
  PolicyDecision,
  QuoteComparison,
  AdvertisedQuote,
  EvaluateOptions,
  DecideOptions,
  ReadChallenge,
} from './policy';

// Chain configuration
export {
  SUPPORTED_CHAINS,
  DEFAULT_CHAIN,
  DEFAULT_FACILITATOR_URL,
  getChainById,
  getChainByName,
  isChainSupported,
  getEnabledChains,
  getChainsByNetworkType,
  getEVMChainIds,
  getSVMChains,
  isSVMChain,
  getNetworkType,
  getExplorerTxUrl,
  getExplorerAddressUrl,
  // Multi-token support functions
  getTokenConfig,
  getTokenByAddress,
  getSupportedTokens,
  isTokenSupported,
  getChainsByToken,
  // Algorand helper functions
  getAlgorandChains,
  isAlgorandChain,
  // Sui helper functions
  getSuiChains,
  isSuiChain,
  // XRPL helper functions
  getXRPLChains,
  isXRPLChain,
} from './chains';

// x402 utilities
export {
  detectX402Version,
  paymentChallengeFrom,
  chainToCAIP2,
  caip2ToChain,
  parseNetworkIdentifier,
  encodeX402Header,
  decodeX402Header,
  createX402V1Header,
  createX402V2Header,
  createX402Header,
  generatePaymentOptions,
  isCAIP2Format,
  convertX402Header,
  // Validation utilities
  validateRecipient,
  validateAmount,
  // Payment header utilities
  createPaymentHeaders,
  getPaymentHeader,
  DEFAULT_PAYMENT_HEADER,
  PAYMENT_HEADER_NAMES,
  // UTF-8 safe base64 (token domain names like `USD₮0` are not ASCII)
  encodeBase64Utf8,
  decodeBase64Utf8,
  encodeBase64Json,
  // Multi-token payloads
  buildTokenMetadata,
  // EIP-3009 validity window (`validBefore = now + validitySeconds`)
  DEFAULT_VALIDITY_SECONDS,
  MAX_VALIDITY_SECONDS,
  resolveValiditySeconds,
  clampValiditySeconds,
} from './utils';

// Types
export type {
  // Chain types
  ChainConfig,
  USDCConfig,
  NativeCurrency,
  NetworkType,

  // Token types (multi-token support)
  TokenType,
  TokenConfig,
  PaymentTokenMetadata,

  // Wallet types
  WalletState,
  WalletAdapter,
  EIP712Domain,
  EIP712Types,

  // Payment types
  PaymentInfo,
  PaymentRequest,
  PaymentResult,
  X402PaymentOffer,
  X402FetchOptions,
  PaymentHeaders,
  PaymentPayload,
  EVMPaymentPayload,
  SolanaPaymentPayload,
  StellarPaymentPayload,
  NEARPaymentPayload,
  AlgorandPaymentPayload,
  SuiPaymentPayload,
  XRPLPaymentPayload,
  X402HeaderName,

  // x402 header types (v1 and v2)
  X402Scheme,
  X402Version,
  X402Header,
  X402HeaderV1,
  X402HeaderV2,
  X402PaymentOption,
  X402PayloadData,
  X402EVMPayload,
  X402SolanaPayload,
  X402SettlementAccountPayload,
  X402StellarPayload,
  X402NEARPayload,
  X402AlgorandPayload,
  X402SuiPayload,
  X402XRPLPayload,

  // Config types
  X402ClientConfig,
  MultiPaymentConfig,
  NetworkBalance,

  // Event types
  X402Event,
  X402EventData,
  X402EventHandler,

  // Error types
  X402ErrorCode,
} from './types';

export { X402Error, DEFAULT_CONFIG, CAIP2_IDENTIFIERS, CAIP2_TO_CHAIN } from './types';

// Signing wallet adapters
export type { SigningWalletAdapter, EIP3009Params, EIP3009Authorization } from './wallet';
export { EnvKeyAdapter } from './adapters/env-key';
export { OWSWalletAdapter } from './adapters/ows';
export type {
  OWSCore,
  OWSWallet,
  OWSSignResult,
  OWSAccountInfo,
  OWSWalletAdapterOptions,
} from './adapters/ows';

// Facilitator configuration
export { FACILITATOR_ADDRESSES, getFacilitatorAddress } from './facilitator';
export type { FacilitatorAddresses } from './facilitator';

// Live traffic stream (GET /events, Server-Sent Events)
export {
  streamTrafficEvents,
  parseTrafficEvent,
  matchesFilters,
  SSEParser,
  TrafficStreamError,
  EVENT_KINDS,
  KEEPALIVE_INTERVAL_MS,
} from './events';
export type {
  TrafficEvent,
  TrafficEventKind,
  StreamTrafficEventsOptions,
  SSEFrame,
} from './events';

// ERC-8128 signed HTTP requests (RFC 9421 signature base + EIP-191)
export {
  signRequest,
  signRequestWithWallet,
  signRequestWithSigner,
  fetchNonce,
  createSignedFetch,
  buildSignatureBase,
  buildSignatureParams,
} from './erc8128';
export type {
  ERC8128RequestOptions,
  SignRequestOptions,
  SignRequestWithSignerOptions,
  SignatureHeaders,
  CreateSignedFetchConfig,
  SignatureBaseParams,
  SignatureParamsInput,
} from './erc8128';

// Escrow pre-auth (sign-on-assignment X-Payment-Auth for the x402r escrow)
export {
  buildEscrowPreAuth,
  computeEscrowNonce,
  ESCROW_TIER_WINDOWS,
  ESCROW_DEPOSIT_LIMIT_USD,
  OPERATOR_FEE_BPS,
  MAX_PROTOCOL_FEE_BPS,
  DEFAULT_MIN_FEE_BPS,
  DEFAULT_MAX_FEE_BPS,
  VERIFIED_USDC_DOMAINS,
  ESCROW_TIER_WINDOW_MAX,
  ESCROW_MAX_AUTHORIZATION_SEC,
  ESCROW_PAYMENT_INFO_TYPEHASH,
} from './escrow-preauth';
// The escrow salt's one form (0x + 64 lowercase hex), read the same way by
// computeEscrowNonce, the lifecycle order and AdvancedEscrowClient.
export { canonicalEscrowSalt } from './utils/salt';
export { ESCROW_OPERATORS, ESCROW_MAX_FEE_BPS } from './escrow-contracts';
export type {
  EscrowNetworkConfig,
  EscrowPaymentInfo,
  EscrowPreAuthParams,
  EscrowPreAuthSigner,
  EscrowTierWindows,
} from './escrow-preauth';

// Signed escrow lifecycle orders (who may release / refund money already held)
export {
  buildLifecycleAuth,
  buildLifecycleTypedData,
  lifecycleAuthFromSignature,
  wagmiLifecycleSigner,
  LIFECYCLE_ACTIONS,
  LIFECYCLE_DOMAIN_NAME,
  LIFECYCLE_DOMAIN_VERSION,
  LIFECYCLE_MAX_DEADLINE_SECS,
  LIFECYCLE_DEFAULT_DEADLINE_SECS,
  LIFECYCLE_ORDER_TYPES,
} from './lifecycle-auth';
export type {
  LifecycleAction,
  LifecycleAuth,
  LifecyclePaymentInfo,
  LifecycleSigner,
  LifecycleTypedData,
  LifecycleTypedDataParams,
  BuildLifecycleAuthParams,
  WagmiLifecycleWalletClient,
} from './lifecycle-auth';

// EIP-7702 delegated accounts (which dialect a delegated payer must sign in)
export {
  DELEGATE_PREFIX,
  SMA_WRAP_TARGETS,
  delegateTarget,
  isDelegated,
  needsAccountWrap,
  replaySafeTypedData,
  resolveDelegation,
  rpcDelegationResolver,
  wrapSignature,
} from './erc7702.js';
export type { DelegationResolver, DelegationVerdict } from './erc7702.js';

// Server-side middleware and facilitator client
export {
  FacilitatorClient,
  createPaymentMiddleware,
  createHonoMiddleware,
  // The same paywall for routes that take a Request and return a Response:
  // Astro endpoints, Next.js route handlers, Vercel and Cloudflare functions.
  createFetchPaywall,
  create402Response,
  // `extra.discoverable` on an accept: the facilitator lists the resource in
  // its Bazaar after a settle. `discoverable` in the paywall options sets it on all.
  withDiscoverable,
  // The `bazaar` entry of a v2 challenge's `extensions` (x402 bazaar spec):
  // how the endpoint is called (POST with a body, GET with a query), and what
  // it answers. Pass it to create402Response as `extensions`.
  bazaarExtension,
  BAZAAR_QUERY_METHODS,
  BAZAAR_BODY_METHODS,
  BAZAAR_BODY_TYPES,
  extractPaymentFromHeaders,
  buildPaymentRequirements,
  buildVerifyRequest,
  buildSettleRequest,
  buildVerifyRequestV2,
  buildSettleRequestV2,
  // Choosing the envelope instead of assuming v1. `FacilitatorClient` now does
  // this on its own; these are for callers that build the body themselves.
  resolveEnvelopeVersion,
  buildVerifyRequestForVersion,
  buildSettleRequestForVersion,
  toResourceInfoV2,
  toPaymentRequirementsV2,
  getCorsHeaders,
  X402_CORS_HEADERS,
  X402_HEADER_NAMES,
  // Reading a facilitator refusal as data. A 503 is "no verdict", not a
  // rejected payment: re-signing on one charges the buyer twice.
  MAX_RETRY_AFTER_SECONDS,
  DEFAULT_RETRY_AFTER_SECONDS,
  DEFAULT_FACILITATOR_RETRIES,
  WRITER_LEASE_REASONS,
  REPLAYABLE_LEASE_REASONS,
  AMBIGUOUS_LEASE_REASONS,
  isReplayableLeaseReason,
  isAmbiguousLeaseReason,
  parseRetryAfterSeconds,
  readFacilitatorError,
  facilitatorFetch,
  // The 502 that must NOT be retried: the transfer was broadcast and may be
  // mined, so the hash is the answer and a retry is a second payment.
  SETTLEMENT_UNCONFIRMED,
  isSettlementUnconfirmed,
  parseFacilitatorErrorBody,
  // One purchase binding per payment. An authorization the facilitator already
  // admitted is answered 409 to a resend without it: the X-PAYMENT was used.
  IDEMPOTENCY_KEY_HEADER,
  IDEMPOTENT_REPLAYED_HEADER,
  createIdempotencyKey,
  AUTHORIZATION_ALREADY_SETTLED,
  AUTHORIZATION_IN_FLIGHT,
  RECEIPT_REQUEST_CONFLICT,
  isAuthorizationAlreadyUsed,
  isAuthorizationInFlight,
  buildPaymentConflictResponse,
  // A request carrying the stack key never follows a redirect: it fails with this.
  STACK_KEY_HEADER,
  StackKeyRedirectError,
  // Opt-in `durable` of the paywalls: the default time budget of the anchor.
  DURABLE_DEFAULT_TIMEOUT_MS,
} from './backend';
export type {
  ResourceInfoV2,
  PaymentRequirementsV2,
  PaymentPayloadV2,
  VerifyRequestV2,
  SettleRequestV2,
  FacilitatorClientOptions,
  StackKeyOptions,
  HonoMiddlewareOptions,
  FetchPaywall,
  FetchPaywallOptions,
  FetchRouteInput,
  PaymentAcceptance,
  PaymentMiddlewareOptions,
  DurableEvidenceOptions,
  DurableEvidenceContext,
  VerifiedPaymentState,
  FacilitatorErrorInfo,
  FacilitatorFailureFields,
  FacilitatorFetchOptions,
  ParsedFacilitatorErrorBody,
  WriterLeaseReason,
  VerifyResponse,
  SettleResponse,
  FacilitatorCallOptions,
  AdmittedAuthorizationCode,
  PaymentConflictResponse,
  BazaarExtensionOptions,
  BazaarQueryEndpoint,
  BazaarBodyEndpoint,
  BazaarOutput,
  BazaarQueryMethod,
  BazaarBodyMethod,
  BazaarBodyType,
} from './backend';

// Native Hedera; the optional signing peer remains lazily loaded.
export { HederaProvider, buildHederaRequirements, buildHederaRequest, validateHederaRequirements, HEDERA_NETWORKS } from './providers/hedera';
export type { HederaNetwork, HederaRequirements, HederaPaymentPayload } from './providers/hedera';

export * from "./receipts";
