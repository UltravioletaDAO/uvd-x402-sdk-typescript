# Changelog

## [Unreleased]

## [2.119.0] - 2026-12-17

### Added

- Arras v3 on NEAR mainnet: `v3.arras-escrow.near` joins `NEAR_ESCROW_CONTRACTS['near:mainnet']`, after v1 and v2, and `NEAR_ESCROW_V2_CONTRACTS['near:mainnet']`, after v2. v3 is v2's wasm byte for byte (arras `ddc5121`) in a new account whose `new` sets the caps of the owner's decisions 372 and 373 (arras `4ff92db`, `docs/MAINNET.md` section 10). So it takes the v2 msg (`dispute_deadline`, `operator_ticket`), the five lifecycle calls with v2's methods and arguments, and `buildArrasStorageDeposit`; a delegate toward v3 is the v2 one with only the escrow account changed. A payment settles in the contract it was locked in, so v1 and v2 stay registered. In that runbook operator `em` is registered on v3 with a mandatory ticket key: a payment to `em` in v3 needs an `operator_ticket` signed for `v3.arras-escrow.near`, and a ticket signed for v2 does not verify in v3 (E53).
- NEAR ERC-8004, the verifier of Arras v3: `NEAR_ERC8004_ESCROW_VERIFIERS['near:mainnet']['v3.arras-escrow.near']` is `payment-proof-v3.arras-escrow.near`, v2's verifier wasm (arras `40eba87`) with `new({"escrow": "v3.arras-escrow.near"})`. `nearErc8004Verifier('near:mainnet', 'v3.arras-escrow.near')` returns it, and the payment-proof calls, `getConfig(verifier)` / `getVerifierConfig(verifier)`, the views that take a `verifier` and `parseNearErc8004GiveFeedbackOutcome` accept it. v2's verifier reads v2, not v3 (for a v3 payment it normally answers E12): with `escrow`, the crossed pairs (v3 through `payment-proof.arras-escrow.near` or v1's verifier, v1 or v2 through `payment-proof-v3`) are refused before signing, and a `get_config` that reads v3 from v2's verifier account, or v2 from v3's, is refused.
- `scripts/mutate-near-escrow.mjs`: guard mutations of the escrow registries (the contracts each network signs for, the ones that take the v2 msg, and the registered-contract checks of signing and storage). A mutant counts as killed only when a named test fails. `scripts/mutate-near-erc8004.mjs` gains the v3 row's mutations and runs `erc8004-v3-verifier.test.ts`.

### Unchanged

- Arras v1 and v2: their entries in both escrow tables and their rows of `NEAR_ERC8004_ESCROW_VERIFIERS`, and every msg, payment ID, signed delegate and storage transaction toward them: `escrow-v1-bytes.test.ts` pins v1's digest (recorded on 2.114.0) and `escrow-v3.test.ts` pins v2's (recorded on 2.118.2, before this change). `NEAR_ERC8004_CONTRACTS`, the default verifier of `getConfig()`, is still v1's. Testnet registers no v3.
- Caps: the SDK has no per-payment, per-payer or global cap for any Arras escrow. v3's (1,000 USDC per payment, 10,000 USDC global, and for `em` a per-payer cap equal to the operator's 10,000, so it never binds first) are its contract's.
- `NEAR_REGISTRY_ESCROWS`, the escrows the Arras registry rates, still lists `v1.arras-escrow.near` only.

## [2.118.2] - 2026-12-14

### Fixed

- Network lookups read only their tables' own entries: `getChainByName` and its `CHAIN_ALIASES` (so `isChainSupported`, `getNetworkType`, `getTokenConfig` and every helper that takes a chain name), `chainToCAIP2`, `caip2ToChain` and `getFacilitatorAddress`. A network name that is also a member every object inherits (`'constructor'`, `'__proto__'`, `'toString'` and the rest of `Object.prototype`, in any case where the lookup folds case) is an unknown network: `getChainByName` returns `undefined`, `isChainSupported` `false`, `caip2ToChain` `null`, `chainToCAIP2` hands the name back as it came, and `getFacilitatorAddress` falls back to the address of the network type it is given (`undefined` without one). Same rule as 2.118.1's for `tokenType`.
- `X402Client.fetch` skips an offer whose network this SDK has no chain for and reads the rest of the 402: the cheapest pick, or `select`, chooses among the offers on known networks only. Before, such an offer stayed in the list with `chainName: null`, and when it was the cheapest it was the one chosen, so the call ended in `CHAIN_NOT_SUPPORTED` with a payable offer right beside it.
- `X402Client`'s `rpcOverrides` and `customChains` apply only to chains the registry holds; any other key is ignored.

### Changed

- `select` no longer receives offers on unknown networks: every offer it gets has a `chainName`. For CAIP-2 identifiers, the buyer checks that the namespace and reference match the chain's canonical identifier.
- When no offer of a 402 is left to pay and at least one was skipped for its network, `fetch` still throws `CHAIN_NOT_SUPPORTED` without signing. It now names every skipped network, in the message and in `details.networks`; `details.unreadable` and `details.inexactAmounts` carry the offers it could not read. It is thrown before `maxAmount` and the purchase policy are applied: they used to judge the unknown offer first, so a ceiling below its price threw `PAYMENT_EXCEEDS_MAX`, and a policy could refuse it, before the network was checked.
- An unknown network includes the CAIP-2 ids that `CAIP2_IDENTIFIERS` lists for seven EVM testnets the chain registry does not hold (`base-sepolia`, `ethereum-sepolia`, `polygon-amoy`, `arbitrum-sepolia`, `optimism-sepolia`, `celo-sepolia`, `avalanche-fuji`; `eip155:84532` is Base Sepolia). `caip2ToChain` still names them; `X402Client` could never switch to them, and now skips their offers like any other unknown network.

### Unchanged

- Every registered chain and every alias resolves to the same entry as in 2.118.1, in any case, and so do the CAIP-2 ids both ways. A 402 whose offers all use canonical identifiers or supported flat names or aliases is read, chosen and paid as before.

## [2.118.1] - 2026-12-14

### Fixed

- `getTokenConfig`, `isTokenSupported` and `getChainsByToken` read only a chain's own `tokens` entries. A `tokenType` that names a member every object inherits (`'constructor'`, `'toString'`, `'__proto__'` and the rest of `Object.prototype`), which reaches them from untyped JavaScript or JSON, resolves no token: `undefined`, `false` and `[]`. So `buildPaymentRequirements` refuses it as unsupported (`Token constructor is not supported on base`), and `generatePaymentOptions` skips it, as it skips any token a chain does not register. Measured on 2.118.0: those functions returned that member as if it were a token (`getChainsByToken` listed 26 chains), `buildPaymentRequirements` on EVM chains and `generatePaymentOptions` on base failed with `Invalid token decimals: undefined`, and on Hedera `buildPaymentRequirements` returned requirements for native USDC with `maxAmountRequired` `1000000000000000000` for `"1.00"`.
- On Hedera, `buildPaymentRequirements` refuses any `tokenType` other than `'usdc'` before looking it up in the registry, in the same order as the Python SDK's Hedera client and with its message: `Hedera payments support native USDC only; HBAR is for network fees`. The native Hedera requirements always name USDC as the asset, so another registered token would only have changed the decimals the amount was scaled by. A token Hedera does not register (`'eurc'`, `'hbar'`) was refused before as well, with `Token eurc is not supported on hedera`; only the message changes.

### Changed

- `StellarProvider.signPayment` draws the Soroban authorization nonce from a cryptographic random generator, `randomBytes` of `@noble/hashes` (the source of the wagmi adapter's EIP-3009 nonce since 2.118.0), instead of `Math.random`. It is still a JSON number in the payload: 53 random bits, from 0 to `Number.MAX_SAFE_INTEGER`. A runtime with no secure random source gets a `PAYMENT_FAILED` error instead of a nonce.

### Unchanged

- Every `tokenType` a chain registers resolves to the same entry as in 2.118.0, and `'usdc'` still falls back to the chain's `usdc` entry. On Hedera, a call without `tokenType` returns the same requirements (`"1.00"` is `1000000` atomic USDC).

## [2.118.0] - 2026-12-14

Thanks to @animus3d (#80).

### Added

- `buildPaymentRequirements` takes an optional `tokenType` (default `'usdc'`), which `buildErc8004PaymentRequirements` passes through: `asset` is that token's address in the chain registry (`getTokenConfig`) and `maxAmountRequired` is `amount` at that token's decimals. The amount is in the token's own unit, not in dollars: with `tokenType: 'eurc'`, `"5.00"` asks for 5 euros (`5000000`). A token the chain does not register throws (`Token eurc is not supported on optimism`) instead of falling back to USDC. A token that is not USD-pegged is still refused, except EURC when named explicitly, the same rule as `generatePaymentOptions`. `create402Response` and `createPaymentMiddleware` take it too, since they build their requirements from the same options. A buyer on `X402Client.fetch` passes the same `tokenType`: with another one the client refuses the offer (`NO_ACCEPTABLE_PAYMENT`) rather than sign a different asset.

### Changed

- The 32-byte EIP-3009 nonce comes from a cryptographic random generator in `X402Client.createPayment` (EVM chains) and `EVMProvider.signPayment`, through `ethers.randomBytes`, and in the wagmi adapter (`createPaymentFromWalletClient` and the helpers built on it), through `randomBytes` of `@noble/hashes`. Before, the first two used `Math.random` wherever there was no `window.crypto` (Node, for example), and the wagmi adapter wherever there was no global `crypto` (Node 18). The nonce is still `0x` + 64 hex digits. A runtime with no secure random source now gets an error instead of a nonce. Outside Node both libraries look that source up when the SDK is loaded, so a polyfill (React Native, for example) has to be installed before the SDK is imported.

### Unchanged

- Without `tokenType`, `buildPaymentRequirements` returns what 2.117.0 returned on every chain: the default resolves to each chain's `usdc` entry (same address, decimals and USD peg), so a chain whose `usdc` entry is not USD-pegged (XRPL's native XRP) is still refused.

## [2.117.0] - 2026-11-30

### Added

- `canonicalEscrowSalt(salt, field?)`, exported from `uvd-x402-sdk`: the escrow `PaymentInfo.salt` in its one form, `0x` + 64 lowercase hex digits, the `bytes32` x402-rs reads (`FixedBytes<32>`). It reads a bigint from 0 to 2**256 - 1, a safe integer `>= 0`, 1 to 32 bytes (big-endian) and a hex string that starts with `0x` (or `0X`), of 1 to 64 digits in any case; a short or odd one is left-padded (`0x5eedc0de` becomes `0x` + 56 zeros + `5eedc0de`), the integer the contract and ethers read. It refuses with `INVALID_CONFIG`, naming the field: any string with no `0x`, with hex letters or not (`"12345"` is one integer in decimal and another in hex, and whether a random salt happens to be written with only decimal digits is chance, so it never guesses; same rule as the Python SDK), more than 32 bytes (over 64 hex digits, leading zeros included; more than 32 bytes; a bigint of 2**256 or more), a number past 2**53 - 1 (`JSON.parse` already rounded it), a string with whitespace around it (never trimmed: the strictest rule, which can be relaxed later without breaking anyone), and an empty (`""`, `"0x"`, no bytes), negative, fractional or non-hex value or any other type. These edges were decided by c0der for both SDKs, so the Python SDK's twin (row 1 of the same inventory) reads a salt exactly the same way; the one difference is the integer type, a JavaScript number being exact only up to 2**53 - 1 (a bigint up to 2**256 - 1) where a Python `int` takes up to 2**256 - 1.

### Changed

- **[money]** Every reader of the escrow salt in this SDK goes through `canonicalEscrowSalt`: `computeEscrowNonce`, the lifecycle order (`buildLifecycleTypedData`, `buildLifecycleAuth`), and `AdvancedEscrowClient` (the ERC-3009 nonce of `authorize` and `charge`, the PaymentInfo tuple of `release`, `refundInEscrow`, `charge` and `refundPostEscrow`, and the `paymentInfo.salt` of the `/settle` bodies of `authorize`, `releaseViaFacilitator` and `refundViaFacilitator` and of the `/escrow/state` body). Measured on 2.116.0 with the same inputs: `"12345"` gave two nonces for one escrow, the one of `0x12345` in `computeEscrowNonce` and the one of `0x3039` in `AdvancedEscrowClient` (ethers reads it as decimal), while the lifecycle order signed 74565; and `AdvancedEscrowClient` sent a salt given as a number as a JSON number, and a short or odd hex as given, which x402-rs rejects (`invalid type: integer`, `invalid string length`, `odd number of digits`), so the release, the refund or the state query of that escrow never went out. Row 8 of 8 of c0der's uint/salt inventory (2026-11-30); the Python SDK's twin is row 1.

### Changed for inputs no producer of this SDK emits

- A `0x` salt of more than 64 hex digits is refused even when the extra ones are leading zeros (`0x00` + 64 digits). Before, `computeEscrowNonce` and `AdvancedEscrowClient` read it as the same integer as its 64-digit form; the lifecycle order already refused it.
- A salt error repeats only the first 8 characters of the refused string and its length (`"c0ffeec0…" (64 characters)`), and the first 8 digits of a huge bigint: 64 hex digits with no `0x` is also what a private key looks like, and the error reaches `result.error` and logs. Same as the Python SDK's twin.
- A salt string with whitespace around it is refused (`" 0xabc"`, `"0xabc "`, a trailing newline). Before, the lifecycle order trimmed it; `AdvancedEscrowClient` read it through ethers, which skips it, and sent it untrimmed on the facilitator bodies; `computeEscrowNonce` read trailing whitespace and threw a bare `SyntaxError` (not an `X402Error`) on leading whitespace.
- A salt string with no `0x` is refused, with hex letters or not, by `computeEscrowNonce`, the lifecycle order, every method of `AdvancedEscrowClient` and `buildPaymentInfo(…, salt)`. Before, `computeEscrowNonce` and the lifecycle order read it as hex; `AdvancedEscrowClient` read `"12345"` as decimal and `"0b101"` as binary (ethers), failed in ethers on one with hex letters (`"abab…"`), and sent it as given on `releaseViaFacilitator`, `refundViaFacilitator` and `/escrow/state`, where x402-rs reads a 64-digit one as hex. Every salt this SDK mints (`buildPaymentInfo`, `buildEscrowPreAuth`) was and is `0x` + 64 lowercase hex, and the escrow vectors stored without `0x` (`escrow-preauth.vectors.json`, for Execution Market's secret scanner) are re-prefixed on load by every suite that mirrors them, Execution Market's dashboard and em-mobile included.
- `AdvancedEscrowClient.buildPaymentInfo(…, salt)` returns the salt it is given in canonical form, and `authorize()` hands back `paymentInfo` and `salt` canonical. A caller that passed `0x5eedc0de` gets the 64-digit form: the same integer, so the same nonce and the same calldata; only the string changes. Before, both echoed the form they were given. The caller's object is not modified.
- `computeEscrowNonce` accepts the salt as a bigint, a safe integer or bytes, read as that integer (12345 hashes as `0x3039`). Before, it refused them, because the Python SDK read `str(salt)` as hex (12345 as `0x12345`); its row 1 moves it to this same criterion. This is at runtime: the TypeScript type of `EscrowPaymentInfo.salt` and `AdvancedPaymentInfo.salt` stays `string`, the wire form (a bigint or bytes there needs a cast).
- A salt given as a number past 2**53 - 1 is still refused naming `Number.MAX_SAFE_INTEGER`; its message now says to send the salt as a 0x-hex string (or a bigint), no longer "decimal or 0x-hex strings".

### Unchanged

- Every digest and nonce of a salt that already was canonical. Pinned in `src/escrow-salt.test.ts`: the lifecycle vector's digest (`lifecycle-auth.vectors.json`), the Python SDK's digest for the real 32-byte salt `0xab…ab`, and the pre-auth golden vector's nonce (`escrow-preauth.vectors.json`), each in every accepted form of its salt. In `src/fixtures/escrow-operator-snapshot.json` (recorded at 2.98.0) every calldata, destination and signed nonce is the recorded one; only the 12 `salt` strings of the `authorize` sections moved from `0x5eedc0de` to its 64-digit form.
- The lifecycle order still signs the salt as a decimal `uint256` in its message: that is the signed struct, not the wire, and `wallet.signTypedData` / OWS read it there by its declared type.
- The batch-settlement `ChannelConfig.salt` and deposit salt (`uvd-x402-sdk/batch-settlement`) and the NEAR Arras salt are other structs and keep their readers.

## [2.116.0] - 2026-11-13

### Added

- NEAR ERC-8004: the verifier of Arras v2. `NEAR_ERC8004_ESCROW_VERIFIERS['near:mainnet']['v2.arras-escrow.near']` is `payment-proof.arras-escrow.near` (before, `null`): keyless on mainnet since 2026-11-13, its `get_config` reads `v2.arras-escrow.near` with the same fields and gas as v1's verifier. So `nearErc8004Verifier('near:mainnet', 'v2.arras-escrow.near')` returns it, and `give_feedback_with_proof`, `getConfig(verifier)` / `getVerifierConfig(verifier)`, `verify_feedback_proof` (with a config that reads v2), the views that take a `verifier` (`get_verified_summary`, `list_verified_feedback`, `get_proof_feedback`, `is_proof_pending`) and `parseNearErc8004GiveFeedbackOutcome` accept it. Its `get_config` is still bound to the account it came from: `payment-proof.arras-escrow.near` answering another escrow, or v1's verifier answering v2's, is refused. Testnet is unchanged.
- An optional `escrow` for the payment-proof calls: the Arras escrow the proof's payment was made in. `buildNearErc8004GiveFeedbackWithProof`, `buildNearErc8004VerifyFeedbackProof`, `buildNearErc8004Transaction` and `signNearErc8004Transaction` refuse, before the signer is reached, a call that does not go through that escrow's verifier (`Verifier is not the one of the payment's escrow`): for `give_feedback_with_proof` its `verifier` argument, for `verify_feedback_proof` the verifier of its quoted config. That is the crossed rating, a v1 payment through v2's verifier or the other way around: the other verifier normally answers `E12` (it does not know the payment), the outcome is `rejected` with `VerifierFailed`, the registry records no feedback and returns the deposit, and nothing says the verifier was the wrong one. An escrow that is not registered, or has no verifier, is refused as `nearErc8004Verifier` refuses it; `escrow` on any other call is refused; it is never sent on chain. `buildNearErc8004Transaction` reads `escrow` from the options object as the wrappers and the signer do, also from its prototype or an accessor. Without it, the calls accept any verifier of the network, as before.
- `ERC8004_ARV_E16`, the code v2's verifier adds (money released by a dispute that expired in the receiver's favour is not a proof), needed no parser change: through `give_feedback_with_proof` a rating it refuses is a `rejected` outcome with `VerifierFailed`, like every failed proof (the SDK does not tell the verifier's codes apart there; the code stays in the verifier's receipt), and a transaction failure carrying it would be `failed` with code `ERC8004_ARV_E16`, as the parser reads any two-digit `ERC8004_ARV_` code. Tests pin both readings.

### Unchanged

- Arras v1: its row, `NEAR_ERC8004_CONTRACTS` (one verifier per network, v1's) and every descriptor built without `escrow`. With `escrow`, a correct pair builds the same descriptor as without it.
- `src/providers/near/vectors/near-erc8004.json`, the fixture shared byte for byte with the Python SDK: recording a v2 view needs `scripts/record-near-erc8004-vectors.mjs --record` against mainnet. The v2 `get_config` and smoke-test payment the tests use are constants of `erc8004-v2-verifier.test.ts`.

## [2.115.0] - 2026-11-11

### Added

- Arras v2 operator ticket on `uvd-x402-sdk/near`: `signOperatorTicket` builds `borsh("arras:v2:operator_ticket", contract, subject, expiry)` byte for byte as arras `contracts/escrow-v2/src/ticket.rs` and signs it with an injected Ed25519 signer (a key in memory through `createNearLocalSigner`, or an external `{ publicKey, sign(message) }`); no key is read from a file or the environment. It refuses a ticket already expired at `now` before signing and returns `{expiry, sig}`. `checkOperatorTicket` answers as the contract's `check_ticket` for a well-formed ticket (`null`, `E53_TICKET_INVALIDO`, `E54_TICKET_VENCIDO`; a malformed ticket is E53 here and E03 in the contract), `verifyOperatorTicket` is its boolean, and `operatorTicketMessage`, `decodeOperatorTicketSig`, `canonicalOperatorTicket` and `parseTicketPubkey` expose the pieces.
- The Arras v2 authorize msg: `EscrowMsgParams` takes the optional `dispute_deadline` (refused outside `release_deadline <= dispute_deadline <= reclaim_after`, the contract's E67 and E11) and `operator_ticket`. `buildEscrowMsg` writes them after the v1 keys, in that order and only when present; neither enters the payment ID.
- `v2.arras-escrow.near` joins `NEAR_ESCROW_CONTRACTS` on mainnet, after v1, and the new `NEAR_ESCROW_V2_CONTRACTS` lists it: a msg with a v2 field is signed only toward a v2 contract (v1 answers E03). Lifecycle signing and `buildArrasStorageDeposit` accept it with the same methods and arguments as v1. Testnet registers no v2 contract.
- NEAR ERC-8004, one verifier per escrow: `NEAR_ERC8004_ESCROW_VERIFIERS` maps each registered Arras escrow to the verifier that rates its payments (`v1.arras-escrow.near` to `erc8004-verifier.arras-escrow.near`, `arras-v1b-1101.testnet` to `erc8004-verifier.arras-dev.testnet`), and `nearErc8004Verifier(network, escrow)` returns it: rate a task with the verifier of the escrow it was paid in. `v2.arras-escrow.near` has no verifier yet (`null`), so `nearErc8004Verifier` throws for it and the SDK hands out no verifier for v2 payments. `give_feedback_with_proof`, the views that take a `verifier` and the feedback outcome parser accept any verifier of that table (they cannot see which escrow a proof was paid in: the caller picks the verifier). `getConfig(verifier?)` and `getVerifierConfig(verifier?)` read the `get_config` of the verifier asked for (default: `NEAR_ERC8004_CONTRACTS[network].verifier`), refuse any other account before RPC and bind the snapshot to that verifier's escrow; `verify_feedback_proof` goes to the verifier of the escrow its quoted config reads. Filling the v2 row, once its verifier is deployed, turns all of that on for v2. Same table and helper names as the Python SDK (`NEAR_ERC8004_ESCROW_VERIFIERS`, `near_erc8004_verifier`).
- `src/providers/near/vectors/arras-v2.json`: arras `9f8332f` `docs/vectores.json` byte for byte (sha256 and git blob pinned). The tests reproduce T-1 and T-2 (message, signature with the vector key, OpenSSL verification), the three canonical v2 msgs and VB-1, and refuse expired tickets and tickets of another contract, subject, expiry or key.

### Changed

- `buildEscrowMsg` writes `dispute_deadline` and `operator_ticket` when the object it gets carries them (before, it ignored any key outside the v1 msg), and reads the object's own properties once: a msg object with those keys, or with its fields on a prototype, now gives a v2 msg or an error instead of a v1 msg. Both fail closed: v1 and the facilitator refuse a v2 msg.
- `NearErc8004Client.getConfig` and `getVerifierConfig` take an optional verifier account and refuse any value outside `NEAR_ERC8004_ESCROW_VERIFIERS`. Called without arguments they read the same account as before; passed as a callback that forwards an argument (for example a query context), they now throw instead of ignoring it.

### Unchanged

- Arras v1: every v1 msg, payment ID, signed authorization, lifecycle delegate and storage transaction is the same byte for byte (`escrow-v1-bytes.test.ts` pins their digest, recorded on 2.114.0).

## [2.114.0] - 2026-11-06

### Added

- Escrow on Robinhood Chain (chain 4663), with Paxos USDG. `buildEscrowPreAuth` signs a Robinhood config under `network: 'robinhood'` or `'eip155:4663'`: the four tables it reads gain one row each. `ESCROW_CONTRACTS[4663]` is the x402r canonical escrow with Arc's addresses (AuthCaptureEscrow `0xBdEA0D1bcC5966192B070Fdf62aB4EF5b4420cff`, token collector `0x0E3dF9510de65469C4518D7843919c0b8C7A7757`, ProtocolFeeConfig `0xBe2d24614F339a1eB103A399F93AA2a39Ca815Bc`, RefundRequestFactory `0xe971C674fD5c3462023f3F891dF6289DFbC9CEFC`, operator `0x0258472A1410Ac3Ad720f1BC83f22B3c0af1Fd9D`) and USDG `0x5fc5360D0400a0Fd4f2af552ADD042D716F1d168`, read from the chain registry. `ESCROW_OPERATORS[4663]` is Execution Market's operator, the same address; `ESCROW_MAX_FEE_BPS[4663]` is 1800; `VERIFIED_USDC_DOMAINS[4663]` is USDG's domain, `Global Dollar` / `1`. The addresses were crossed against this SDK's Arc row, Execution Market's on-chain measurement (`docs/handoffs/robinhood-deployed-evidence/reads.json`) and x402-rs (`src/payment_operator/addresses.rs`).
- `AdvancedEscrowClient` on chain 4663: `ESCROW_OPERATOR_GENERATION[4663]` is `'v3'` (`release` sends `capture`, `refundInEscrow` sends `void`, `charge` refuses), and `authorize` signs under USDG's domain. `USDC_DOMAIN_NAME[4663]` is `Global Dollar`, and the new `USDC_DOMAIN_VERSION` holds the domain version of a chain whose token is not version `'2'`: today only 4663 (`'1'`). Every other chain signs `'2'` as before.
- Robinhood testnet (46630) has no escrow: Execution Market's operator has no code there. `buildEscrowPreAuth` refuses it with the error of any chain without rows, and a test pins it.
- No other network changed: each table only gains its 4663 row, and `src/fixtures/escrow-operator-snapshot.json` (recorded at 2.98.0, never re-recorded) still matches byte for byte.

## [2.113.0] - 2026-11-05

### Added

- ERC-8004 registries for Robinhood Chain (`robinhood`, chain 4663) and Robinhood testnet (`robinhood-testnet`, chain 46630). Both networks include the confirmed identity, reputation and validation registries.
- `Erc8004Client` accepts CAIP-2 aliases for every registered EVM network, including `eip155:4663` and `eip155:46630`, for the same lookups and facilitator requests. Offline tests pin the addresses, aliases and request routing. Neither network enables relayed feedback or x402r escrow.
- The public `CAIP2_IDENTIFIERS` table now includes `ethereum-sepolia`, `base-sepolia`, `polygon-amoy`, `arbitrum-sepolia`, `optimism-sepolia`, `celo-sepolia` and `avalanche-fuji`. `CAIP2_TO_CHAIN`, `chainToCAIP2`, `caip2ToChain` and `parseNetworkIdentifier` recognize these seven testnets; this adds no payment-chain configurations.

### Fixed

- `Erc8004Network` enumerates the exact 23 registered EVM CAIP-2 aliases as string literals, matching runtime lookups and the Python SDK snapshot; unregistered or noncanonical numeric identifiers are rejected by the type.
- ERC-8004 availability and contract lookups reject inherited object keys such as `constructor` and `toString`.

## [2.112.0] - 2026-11-04

### Added

- NEAR ERC-8004 helpers on `uvd-x402-sdk/near`: immutable mainnet/testnet identity, reputation and Arras verifier targets; configuration-driven storage budgets with SDK ceilings; wallet-selector builders and locally verified transaction signing.
- Typed injectable views, strict successful-receipt events and register/feedback outcome parsers, including payment-backed feedback and verified summaries. The previous Arras registry API remains unchanged; Validation Registry is not exposed.
- Twenty recorded public views and six historical transaction outcomes shared byte-for-byte with the Python SDK, a read-only recorder, offline boundary tests, guard mutations, and an Execution Market integration guide in `docs/near-erc8004.md`.

## [2.111.0] - 2026-11-03

### Added

- Arras registry v1 helpers on `uvd-x402-sdk/near`: offline wallet-selector builders, normal NEAR transaction signing, injectable typed views, feedback outcome codes and strict NEP-297 events. Mainnet targets `registry.arras-escrow.near` with `v1.arras-escrow.near`; testnet has no registered target.
- Exact registry validation, deterministic reputation summaries by escrow/operator, and safe display helpers. Includes fixed argument/signature/event vectors, offline boundary tests, a mutation runner, and integration documentation in `docs/near-registry.md`.

### Fixed

- Registry update accepts deposits from 1 yoctoNEAR (default REGISTER_DEPOSIT), validating E06 before URI/metadata. All nine views reject promises for invalid inputs. E17 now denotes only the feedback 60 TGas minimum; other gas bounds use SDK errors.
- `parseRegistryReceiptEvents` filters RPC receipt events by the selected network's registered executor AND successful execution status (`SuccessValue` or `SuccessReceiptId` strings). Failed, unknown, missing or malformed statuses discard the whole receipt, including logs emitted before a failure. Raw-log parsing requires callers to authenticate the executor and check execution success first. CI also compares registry vector bytes with the Python SDK.

## [2.110.0] - 2026-11-03

### Added

- Register `v1.arras-escrow.near` for Arras v1 escrow on `near:mainnet`, enabling offline authorization and lifecycle signing. Mainnet v2 remains unregistered; testnet keeps `arras-v1b-1101.testnet`.

### Fixed

- `buildArrasStorageDeposit` now checks the selected network's `NEAR_ESCROW_CONTRACTS` registry before building a payer-funded transaction. Unregistered and cross-network targets are refused, including `v2.arras-escrow.near`.

## [2.109.0] - 2026-11-02

### Added

- Offline NEAR golden-flow helpers on `uvd-x402-sdk/near`: local-key `signExactNearDelegate` (one USDC `ft_transfer`, one yocto, at most 30 TGas), and NEP-413 `signNep413` with exact Borsh preimage support and refusal of `intents.near` recipients. Exact and escrow share the NEP-366 serializer.
- `parseArrasEvents`: typed Arras v1 NEP-297 batches for all eleven contract events, including failed withdrawals and administrative updates. Foreign, malformed and unknown-version logs are skipped; atomic amounts and timestamps stay decimal strings.
- `buildArrasStorageDeposit` and `buildUsdcStorageDeposit`: unsigned payer-funded NEP-145 transactions. Arras retains the surplus for payment storage (0.05 NEAR default); USDC requests registration only (0.00125 NEAR default). Callers can supply the live queried deposit and explicit Arras deployment.
- Shared fixed vectors for the official NEP-413 example, independent Unicode/optional callback checks, exact delegates and constructed Rust events, plus an offline TS/Python conformance runner.

### Fixed

- O-258: wait for npm registry propagation with increasing retries over about five minutes, including transient network failures. The tag job allows ten minutes for registry polling and GitHub API work; a tag still requires the published version and matching `gitHead`.

## [2.108.0] - 2026-11-02

### Added

- Arras v1 escrow on `uvd-x402-sdk/near`: `buildEscrowMsg`, `paymentIdPreimage`, `computePaymentId`, local Ed25519 signing with `createNearLocalSigner` and `signEscrowAuthorization`, and zero-deposit `release`, `refund`, `reclaim`, `withdraw`, `withdrawFor` delegates. Authorization validates one `ft_transfer_call`, native USDC for the selected CAIP-2 NEAR network, one yocto and 38..100 TGas. Lifecycle methods use the facilitator's individual gas bounds. Signing is offline; nonce and height are supplied by the caller.
- `NEAR_ESCROW_CONTRACTS`: frozen per-network registry of the Arras deployments the SDK signs for (`near:testnet`: `arras-v1b-1101.testnet`; `near:mainnet`: none until the mainnet contract ships in a release). Authorization and every lifecycle call refuse any other `escrowContract` before the signer runs, so a server cannot point a relayable signed delegate at its own account. Also refused before signing: `nonce >= maxBlockHeight * 10^6`, which NEAR always rejects (`DelegateActionNonceTooLarge`).
- Frozen Arras Rust vectors, independent OpenSSL signature checks, and negative tests for action count, receivers, deposits, gas (pinned to the facilitator's literal limits for the authorization and all five lifecycle methods), extra lifecycle arguments, exact integers and key formats. `AuthorizeFromBudget` is an interface for v2; no budget signing format is invented. See `docs/near-escrow.md` and `examples/near-escrow-agent.mjs`.

## [2.107.0] - 2026-10-30

### Added

- HashKey Chain mainnet (177) and testnet (133), including CAIP-2 identifiers and USDC EIP-712 domains pinned to on-chain separators. Gas is HSK; HashKey USDT is not supported.

### Fixed

- Payment header selection is shared by extraction and the Express, Hono and Fetch paywalls. Conflicting headers and malformed payments, including payments with no network in either `network` or `accepted.network`, return 400 before verify/settle; matching headers share one parsed payment. Standard v2 and Hedera payloads use `accepted.network` for validation and requirement selection, including Hono/Fetch without a custom resolver.

- Monad USDT now signs with the ASCII EIP-712 name `USDT0`. Offline regression tests pin USDT domains and both signing paths on Arbitrum, Optimism, Monad and Celo to measured on-chain separators. Reported by hey-research-lab in PR #62.

## [2.106.0] - 2026-10-26

### Added

- `uvd-x402-sdk/reputation` (new subpath, `src/reputation/`): ERC-8004 ratings authored by a program's own rater wallet, relayed by the facilitator (`/feedback/evm/prepare` + `/submit`), each anchored by a USDC payment from the rater to the rated wallet. One module for every program that writes reputation, ported from Karma Hello (`services/reputation/live_worker.py`, `live.py`, `evidence.py`), KarmaKadabra (`agents_sdk/rating_rail.py`) and Execution Market (`shared/relayed-rating.ts`); the same contract as the Python SDK's `uvd_x402_sdk.reputation`. It never reads a key: it signs through a `ReputationSigner` (`address` plus `signHash` and/or `signTypedData`; `signerFromEthers` wraps an ethers `SigningKey` or wallet). Not exported from the root entry. A fifteen-line integration, the money rules and the outbox states are in `src/reputation/README.md`.
- `messageRef(namespace, ...parts)`: `sha256(utf8(namespace "|" parts...))`, 64 lowercase hex digits, the outbox key. Refuses a `|` in the namespace or a part, an empty or blank namespace or part, a non-integer number and an unpaired surrogate. Blank is what Python's `str.strip()` strips (its 29 `isspace()` characters, U+001C-U+001F and U+0085 among them, U+FEFF not), not `String.prototype.trim()`.
- `validatePreparation(prep, params, rater, { now, maxDeadlineAheadSecs })`: refuses to sign anything but the rating asked for, with a `ReputationError` code per refusal and nothing signed. The chain, the delegate and the registry must be the module's row for the network (`REPUTATION_CHAINS`, keyed by chain id: the ten v4 delegates of x402-rs `relay.rs::delegate_address`); the typed data must be the v4 `RelayedGiveFeedback` key for key and field for field, the domain `FeedbackDelegate` v1 on that chain with `verifyingContract` = the rater, and every message field equal to the request (`agentId`, `value`, `valueDecimals`, tags, endpoint, `feedbackURI`, `feedbackHash`, compared by value) or to what the prepare issued (`deadline`, `nonce`); the deadline more than 15 s and at most an hour away (`maxDeadlineAheadSecs`, never past a day); the account nonce present on a first rating; and the digest rebuilt from the module's constants equal to the prepare's. A v3 prepare (no typed data) is refused. The refusal codes, and the order they are checked in, are the Python SDK's (`prepare_failed`, `unknown_network`, `no_chain`, `chain_mismatch`, `delegate_mismatch`, `rater_mismatch`, `typed_data_missing`, `typed_data_shape`, `primary_type`, `types_mismatch`, `domain_mismatch`, `domain_chain_id`, `domain_verifying_contract`, `message_shape`, `registry`, `value`, `message_binding`, `deadline`, `account_nonce`, `digest_mismatch`), pinned by `prepare-rejections.json`. What it returns is rebuilt, frozen and registered. `relayedFeedbackDigest` reproduces the digest x402-rs pinned against the delegate deployed on Base.
- `signRelayedFeedback(validated, signer)` and `buildRelayAuthorization(validated, signer)`: only a `validatePreparation` result is signed (a copy is refused, `not_validated`). The rating's digest is recomputed and signed with `signHash`, or the rebuilt typed data (a copy) is given to `signTypedData`; the EIP-7702 authorization digest, `keccak256(0x05 || rlp([chainId, delegate, nonce]))` (`authorizationDigest`), is built from the module's delegate for the chain, never from the prepare, refuses chain id 0 and needs `signHash`. Every signature (`checkSignature`) must be 65 bytes with `v` in 0/1/27/28, `r` and `s` in range, `s` in the lower half (a high-s signature aborts, `high_s`, and is not flipped), and must recover to the rater. An already delegated rater gets no authorization (`authorization_not_needed`).
- `payAndProve(...)`, `signPayment`, `provePayment`, `computePaymentHash`, `jsonRpc`: the anchor payment. `signPayment` builds a type-2 USDC `transfer` (the chain registry's USDC; Base Sepolia has none and is refused) and signs it with `signHash`; before signing it checks the chain id, a gas ceiling (`maxFeePerGasWei`, default 1 gwei; `maxGasLimit`, default 150000), that the transfer estimates, the ETH balance against the worst-case fee plus `minNativeBalanceWei`, and the USDC balance against the payment. `payAndProve` hands the signed transaction to `onSigned` before broadcasting it (if `onSigned` throws, nothing is sent), re-broadcasts the same bytes when resumed (`resume`), tolerates a node that already has it, and polls. `provePayment` reads the receipt, the exact USDC `Transfer` from the rater to the payee, the confirmations, the block (its hash must match the receipt's) and the block's timestamp, refuses a payment older than the facilitator's 7 days, and tells a pending transaction from one whose nonce another transaction used: `payment_nonce_consumed` only when the account nonce moved past it AND the node does not know the transaction (`eth_getTransactionByHash`); a node serving the nonce before the receipt is `payment_pending`. `computePaymentHash` is x402-rs `compute_payment_hash`: `keccak256(txHash || blockNumber as u64 || utf8(EIP-55 payer) || utf8(EIP-55 payee) || amount as u256)`. `jsonRpc(url)` never puts the URL in an error, and the message of an error from any other `EvmRpc` (an ethers provider puts the request URL, with its key, in its errors) is not carried into the module's errors.
- `RatingOutbox` (the storage port), `MemoryRatingOutbox` and `SqliteRatingOutbox`: one row per ref through `queued -> paying -> paid -> submitting -> submitted -> confirmed`, plus `failed` and `local_only`. Every write is a compare-and-set on the status and, when the caller names it (`transition(ref, from, patch, expectVersion)`; the module does on every write but the one that stores a new payment, `queued -> paying`, a status no row returns to), on the row's `version`, which every write bumps (`forget` too): a row that went `submitted(n1) -> paid -> submitted(n2)` meanwhile has the same status but is not the row a worker read (ABA). The rules are one function both adapters call (`applyTransition`): a second enqueue is a `duplicate`; a signed payment, a proof, the feedback and the agent (`agentId`, settable once; `consumedSince` is the one other new field) and a signed submission (rater, nonce, deadline, signature, authorization) are never replaced; going back from `submitting`/`submitted` to `paid` must clear the submission and the transaction; a forgotten row is never submitted. `due(now, limit)` serves in-flight payments first. `forget(viewerId)` (`forgetRow`): a `queued` row is deleted, a `paid` one ends `local_only`, every kept row loses its `viewerId` and `payload`, and rows still settling finish without them; admitted rows keep counting against the caps. `SqliteRatingOutbox` takes a `better-sqlite3` `Database` the program opens (the SDK never loads `better-sqlite3`), writes two `uvd_reputation_*` tables beside the program's own, leaves `PRAGMA user_version` alone, runs each transition in `BEGIN IMMEDIATE` with the expected status in the `UPDATE`'s `WHERE`, and refuses a connection below `PRAGMA synchronous = FULL` (with WAL and `NORMAL` a commit can roll back after a power cut, and a stored payment would be signed again).
- `Governor(caps, health, { store })`: eight caps, all parameters with no default. Six counts (`perViewerPerStream`, `perViewerPerDay`, `perViewerLifetime`, `perStream`, `perDay`, `lifetime`), per rated wallet over admitted rows: the per-day ones defer to 00:00 UTC, the others end the row `local_only`. And two on the row itself, which end it `local_only`: `maxAmountPerRating` (with `perDay`, it bounds the day's spend: `perDay * maxAmountPerRating`, plus gas) and `maxValue`. `perViewerLifetime` is held at describe.net's `reading_policy.campaign_per_rater` minus `campaignMargin` (5), read through `health` (`describeNetHealth()` reads `GET https://api.describe.net/health`), cached `healthTtlSeconds`; a health source that fails or answers nonsense refuses, `null` runs without one. The circuit breaker is stored in the outbox's state: the facilitator's daily write limit (429 `erc8004_daily_write_limit`) opens it until 00:00 UTC, another 429 and a 503 (the writer lease) for their `Retry-After` (at least `minRateLimitSeconds`, 60), writes switched off (404/405), a proof refused while proofs are enforced and a rater short of ETH or USDC for a payment for `openSeconds` (3600), and `failureThreshold` (2) transient failures in a row (502, 504, no answer) likewise. `blockedUntil()` holds back prepares and re-sends while it is open. A state it cannot read refuses.
- `evidenceDocument(input)`: the public evidence a rating's `feedbackURI` points to, the Python SDK's `evidence_document` field for field and byte for byte (schema `uvd.reputation.evidence/v1`). It carries the network and chain id, the agent registry and id, the rater, the subject's wallet and how it was bound (`self_declared_unverified` by default, or `eip191_verified`), the value (an integer 0..100), tags, endpoint, `createdAt` (unix seconds in, ISO 8601 UTC out), the payment's `ProofOfPayment` (exactly its nine fields; `proofOfPayment.transactionHash` is where x402-rs looks), `issuer`, `context`, and `commitments`: `HMAC-SHA256(salt, label "|" value)` under a per-viewer salt of at least 16 bytes (`newSalt()`, `commitment(salt, label, value)`) for each `private` value (`moment_ref`, `user_id`, `login`, `message`, ...). `body` is its canonical JSON (`canonicalJson`: what Python's `json.dumps(sort_keys=True, ensure_ascii=False, separators=(",", ":"))` writes, keys in code-point order, integers only) and `contentHash` its `keccak256` (as `dx402.contentHash`). Never the chat text, the login or the user id: a key at any depth that names content or a person (`isPrivateKey`: `message`, `author`, `login`, `chatText`, `author_name`, `viewer-login`, the Spanish words too) is refused (`private_field`), and so is a private value found in a public string (`private_value_leaked`: eight characters and up anywhere in the tags, the endpoint, `issuer` and `context`; four to seven as a whole word in `issuer` and `context`). A float (`float_in_evidence`) or a value that is not JSON (`evidence_type`) is refused too; every refusal carries the Python SDK's code. One check more than Python: a proof whose `paymentHash` does not recompute, or for another network, is refused (`proof`).
- `submitWithReconcile(ref, deps)` and `processRating(ref, deps)`: `processRating` admits a `queued` row through the governor; never pays a wallet it cannot rate (the agent comes from the enqueue or from `resolveAgent`, run before paying: without either the row waits with `agent_unknown`, a `null` agent ends it `local_only`, and `ownerOf(agentId)` must be the wallet); allows one payment in flight, and none while a first rating's EIP-7702 authorization (signed over the account nonce) has not landed; pays and proves; and hands the row to `submitWithReconcile`. A payment whose nonce another transaction took fails the row only after an hour of looking that way, counted from the first time it was seen (`consumedSince`). That builds the feedback once (`buildFeedback`) and stores it, checks the payer is the rater and `ownerOf(agentId)` is the rated wallet, prepares, validates, signs, stores the signed submission by compare-and-set (a worker that loses sends nothing), sends, and then reads `NewFeedback` from the registry (`matchFeedbackLog`, scanning in pieces with a reorg overlap at the head). A row in `submitting` is never prepared again while its signature could land: within the deadline a retryable or uncertain send is re-sent with the same nonce and signature (at most three sends), and the row goes back to `paid` only once the chain has been read past the deadline plus two minutes with no matching rating AND the delegate's `usedNonce[nonce]` cell, read straight from the rater's storage at that block (`usedNonceSlot`: `keccak256(abi.encode(nonce, LAYOUT_SLOT))`, checked against Base mainnet; `eth_getStorageAt`, not a call, because under EIP-7702 the storage outlives a revoked delegation, and the contract refuses a signature past its deadline), holds 0. Logs alone are not trusted: a lagging node can answer `eth_getLogs` partially without an error. A spent nonce sends the scan back to its first block (`relay_landed_unseen`), and a day after the send, still unseen, the row fails for a human; any other value leaves the row waiting (`relay_outcome_unknown`), and a day after the send it too fails for a human (waiting for ever would hold every payment behind a first rating's authorization). A first rating is not prepared while a payment is in flight (both would use the account nonce). One process never ticks one row twice at once (a lock per outbox and ref), and ticks for different rows running at once (`Promise.all(due.map(...))`) pass one at a time through a money gate per outbox: from a queued row's admission to its signed payment stored as `paying`, and from a first rating's "no payment in flight" check to its signed submission stored as `submitting`; a tick that finds it taken retries its row later (`rater_busy`), and a tick releases it however it ends, a store error included. Without it the caps, "one payment in flight" and the account-nonce rule, which count stored rows, were each passed by every tick at once. A rater whose account runs other code (an EIP-7702 delegation to another contract) is neither paid for nor authorized over it: its rows wait an hour at a time (`rater_delegated_elsewhere`), because a first rating's authorization would replace that delegation. `proofMaxAgeSecs` follows the facilitator's `ERC8004_PROOF_MAX_AGE_SECS` (default 7 days). A reverted relay is followed to a rating that landed under another transaction, or fails the row for a human. `classifyFailure` maps facilitator answers to breaker failures.
- `walletDirectory(entries)`: login to wallet from a self-declared list (logins stripped as Python strips them, and lowercased); a wallet claimed by two logins, or a login listed with two wallets, resolves to nobody.
- Logs: everything the module logs goes through `redact`/`redactText`: `0x` values of 40+ hex digits and bare runs of 64+ are shortened to their first and last four digits, URLs become `[url]`, and `proof`, `proofOfPayment`, `signature`, `authorization`, `rawTransaction`, `privateKey`, `secret` and `salt` fields are dropped. A logger that throws is ignored. Error messages are written with the same shortening.

### Changed

- `Erc8004Client.prepareRelayedFeedback`: a non-2xx answer also carries the `FacilitatorFailureFields` every write already had (`status`, `retryable`, `safeToReplay`, `retryAfterSeconds`, `reason`, `errorCode`), so a caller can tell a 429 or a 503 from a refusal; `error` keeps its exact text. A prepare that never answered carries `retryable: true` (a prepare writes nothing). `PrepareRelayFeedbackResponse` extends `FacilitatorFailureFields`.
- `better-sqlite3`: an optional peer dependency (`>=11.0.0`), and `12.9.0` as a dev dependency for the tests (the last release with prebuilt binaries for Node 20, the CI's).
- `.gitattributes` pins `test/vectors/reputation/*.json` to LF. The CI path filter adds `test/**`, which the new tests read.
- Publishing: every job of `publish.yml` still installs with `npm ci --ignore-scripts`, so `better-sqlite3` had no native binary and the `check` job failed its tests (2.106.0 was not published). `check`, which can only read, now runs `npm rebuild better-sqlite3` before its tests: that one package's install script, from the tarball the lock pins by version and integrity (the prebuilt binary it downloads from the package's GitHub release is not in the lock). `publish` and `tag` run no dependency's install script. In `publish`, `npm publish` re-runs the tests through `prepublishOnly` with `UVD_SKIP_SQLITE_WITHOUT_BINARY=1`, which lets `src/reputation/outbox.test.ts` skip its SQLite suites there, and only there, when the binary is missing; `check` ran them on the same commit.

### Tests

- Shared vectors, `test/vectors/reputation/` (`message-ref.json`, `relayed-feedback.json`, `prepare-rejections.json`, `payment-proof.json`, `evidence-document.json`): the Python SDK's files (uvd-x402-sdk-python `tests/vectors/reputation/`, recorded by its `scripts/reputation_vectors.py`, which checks every value against eth-account, the facilitator's captured `paymentHash` and the digest of the delegate deployed on Base before writing), copied byte for byte. `src/reputation/vectors.test.ts` pins the same sha256 the Python suite pins and checks the module against every case: digests, the typed data handed to a wallet, signatures and EIP-7702 authorizations (Base and Arc, first and delegated ratings, non-ASCII tags), the deployed contract's digest and domain separator, 41 refused prepares with the Python codes and 5 accepted spellings, payment hashes, the anchor transfer's calldata, and evidence bodies, hashes and 8 refused documents.
- `src/reputation/process.test.ts`: the whole rail against a chain double (real transactions parsed and mined, receipts, logs, `ownerOf`) and a facilitator double that, like x402-rs, rebuilds the digest from the submitted fields, recovers the signature, checks the nonce, the deadline and the first rating's authorization before a rating lands (`test/reputation/doubles.ts`; a scripted answer left unused fails the test). The happy path with the authorization only on the first rating; a double enqueue; two workers on a queued row and on a paid row; a restart after the payment was stored but not broadcast (the same bytes go out) and after a submit that never reached the facilitator (same nonce and signature, no second prepare); a 503 and a timeout after the rating landed; a 200 whose transaction never mines (prepared again only after the deadline, one rating); the daily write limit (breaker until 00:00 UTC, the row waits, one rating); an enforced proof refusal; writes switched off; six prepares that ask for something else, never signed; an agent the wallet does not own, never paid; two logins sharing a wallet; `!forgetme` with rows in five states; no key, full address or signature in any log line. And the cases of the adversarial review: a log node that misses the landed rating past the deadline (the spent nonce keeps the row from a second prepare, and the rescan finds it); the same with the delegation revoked after the rating landed (the storage still says spent); a nonce cell holding something else (the row waits, then fails for a human after a day, never prepared again); two processes on one store where the slower one read `submitted(n1)` and proved it absent while the other went to `paid`, prepared `n2` and landed it (the slower write loses on the version: one rating, where a compare-and-set on the status alone erased `n2` and a third prepare landed a second rating); a worker whose `paid` row was written while it prepared (sends nothing, the row rates once later); a spent nonce the logs never show (failed after a day, never prepared again); a first rating not prepared while a payment is in flight; a feedback naming another agent than the one resolved; two workers building the feedback at once (one is stored, and it is the one signed and sent); one process ticking a row three times at once (one tick runs: `resolveAgent` is called once); no agent and no `resolveAgent`, a wallet with no agent, an amount above `maxAmountPerRating` and a value above `maxValue` (never paid); a first rating's authorization in flight holding the next payment; a payment nonce taken by another transaction (waited out for an hour from the first sighting, even when that is over an hour after the signature, then failed); one payment in flight at a time. And the cases of c0der's review: a state node behind a balancer that serves `latest` without the rating's block (the nonce cell is read at the block past the deadline, never at `latest`: one rating); three wallets dispatched at once with `perDay` 1 (one admitted, one payment signed); a first rating and a payment dispatched at once (never an authorization and a payment over one account nonce); a rater delegated to another contract, before and after its payment (nothing paid, nothing authorized, until the owner clears it); a head block whose logs came back empty once (read again: found inside the deadline); a store whose count throws once under the money gate (the gate is released: that row and a new one confirm); a tick releasing the gate twice while another tick holds it (a third tick still finds it taken). The chain double answers `eth_getStorageAt` for the block asked.
- `validate.test.ts` (a case per refusal, the deployed-contract digest, comparisons by value), `sign.test.ts` (low-s, recovery, typed-data-only signers, the EIP-7702 digest against ethers' `hashAuthorization` and KarmaKadabra's hand-written RLP at the RLP boundaries), `payment.test.ts` (`paymentHash` against a byte-by-byte derivation, gas, ETH and USDC guards, pending versus consumed nonce, a receipt that lags the nonce, reverted, wrong transfer, reorged block, expired, resume, no foreign error message carried over), `outbox.test.ts` (one contract run against both adapters, the version bumped by every write and a compare-and-set on a stale version lost, the feedback and the agent stored once, a reopened SQLite file, two connections racing on one file, `synchronous` below FULL refused), `governor.test.ts`, `submit.test.ts` (`usedNonceSlot` against the cell read on Base mainnet and the ERC-7201 derivation of `LAYOUT_SLOT`, failure classification, which log is this rating, a scan in small pieces, a reverted relay, confirmations, an expired proof, a rotated rater key, an agent the wallet does not own before paying and one transferred away after), `evidence.test.ts`, `canonical.test.ts`, `redact.test.ts`, `constants.test.ts` (the chain table tied to `ERC8004_CONTRACTS`, `RELAYED_FEEDBACK_NETWORKS` and the chain registry; the subpath's `exports`, `typesVersions` and tsup entry; no `better-sqlite3` import and no `process.env` in the module).
- `src/backend/relayed-feedback.test.ts`: a prepare's 429 carries its status, `retryable` and the clamped `Retry-After` with the error text unchanged; a 400 is not retryable; a prepare that never answered is.
- `src/publish-workflow.test.ts`: also fails if an `npm ci` in `publish.yml` drops `--ignore-scripts`; if an npm or npx command, in a `run` or in a `package.json` script one reaches (`prepublishOnly`, pre and post hooks, the pack lifecycle), is not one of the allowed commands word for word (aliases, abbreviations, flags before the subcommand and `--ignore-scripts=false` are refused) or such a script runs anything but npm, tsup, vitest, eslint, tsc or rimraf; if `npm rebuild better-sqlite3` runs outside `check`, after its tests, or with another package; if `publish` runs anything but its npm version check, `npm ci --ignore-scripts` and `npm publish`; if what `check` produced could reach `publish` (a setup-node cache, an action other than checkout and setup-node, outputs, permissions beyond the workflow's `contents: read` outside `publish` and `tag`, a runner other than `ubuntu-latest`, a container or services); if `UVD_SKIP_SQLITE_WITHOUT_BINARY` appears outside the `publish` job, or in `ci.yml`, `package.json` or a vitest config; or if the lock stops pinning `better-sqlite3` to its registry tarball by integrity. Each rule has a mutation the guard must catch. `src/reputation/outbox.test.ts`: the skip is a function with its own tests (without the variable, with another value, or on any other error, it fails).

## [2.105.0] - 2026-10-23

### Added

- `uvd-x402-sdk/batch-settlement` (new subpath, `src/batch-settlement.ts`): the BUYER side of the x402 `batch-settlement` scheme on EVM (coinbase/x402 `specs/schemes/batch-settlement/scheme_batch_settlement_evm.md`), ported from the Python SDK's `uvd_x402_sdk.batch_settlement`. `computeChannelId` (the chain-bound EIP-712 hash of a `ChannelConfig`), `signVoucher` (the cumulative `Voucher`), `erc3009DepositNonce` (`keccak256(abi.encode(bytes32 channelId, uint256 salt))`), `buildDepositPayload` (ERC-3009 `ReceiveWithAuthorization` to the deposit collector `0x4020806089470a89826cB9fB1f4059150b550004` plus the first voucher), `buildVoucherPayload`, `paymentPayload` (the x402 v2 envelope), `paymentHeader` (the `PAYMENT-SIGNATURE` value) and `BatchSettlementClient` (`createPayment` decides deposit or voucher; `confirm` records a paid response). It signs through anything with `signTypedData(typedDataJson)`, so `EnvKeyAdapter`, `OWSWalletAdapter` and a remote wallet all work; no key is loaded by the module. Channel state lives in a `ChannelStorage` whose `get`/`set` may return promises: `MemoryChannelStorage`, or `FileChannelStorage` (one JSON file, written to a temporary file beside it and renamed over it; `node:fs` is loaded on its first use, not when the module is imported). It is not exported from the root entry, which browser bundles import.
- Money rules, the Python SDK's: one deposit is capped by `maxDeposit` (default `DEFAULT_MAX_DEPOSIT`, `1_000_000` atomic units); the seller's `extra.minDeposit` is a target and is ignored below `amount`; a deposit the next voucher needs above the cap throws `BatchSettlementError` with nothing signed; only `scheme: 'batch-settlement'`, only `eip155:*` networks and only `assetTransferMethod` absent or `'eip3009'` are signed (`'permit2'` throws); `extra.receiverAuthorizer` must be a non-zero address and `extra.withdrawDelay` within 900..2592000. `confirm` writes previous cumulative + `chargedAmount` and never copies the seller's `channelState`: a `chargedAmount` above the request's `amount`, or a `channelState.chargedCumulativeAmount` other than the buyer's own sum, leaves the state as it was and resolves to `false`. Amounts are bigints.
- Delegated payers (EIP-7702): `new BatchSettlementClient(wallet, { delegationResolver })` (and `buildDepositPayload(..., { delegationResolver })`) wraps the deposit's ERC-3009 `ReceiveWithAuthorization` for ERC-1271 when the payer is an Alchemy SMA 7702 account, through the same `replaySafeTypedData` + `wrapSignature` of `src/erc7702.ts` that `buildEscrowPreAuth` uses, as the Python SDK does from 0.100.0. The resolver is the SDK's `DelegationResolver` (`(address, network) -> target | true | false | null`, sync or async): `true` with no target or a target in `SMA_WRAP_TARGETS` wraps; `false` or any other target (a plain-ECDSA 1271 delegate such as Execution Market's `FeedbackDelegate`) signs plain; `null` or a resolver that throws (the chain could not be read) throws `BatchSettlementError` instead of guessing. Without a resolver the payer is taken as a plain EOA, as before. Vouchers are never wrapped (the channel's `payerAuthorizer` is verified by ECDSA).
- `paymentHeader` gives the Python SDK's bytes: compact JSON with every character above `~` written as a JSON escape (`json.dumps` with `ensure_ascii`), so a token named `USD₮0` produces the same header in both SDKs.

### Not in this release

- The Permit2 deposit path, the cooperative refund, the corrective-402 resync and on-chain channel recovery, as in the Python SDK. The module does not consult `PurchasePolicy`.

### Tests

- `src/batch-settlement.test.ts`: the Python suite's nine cases with its golden vectors (channel id, voucher signature, ERC-3009 deposit nonce and deposit authorization signature, which the Python SDK compared byte for byte with the reference `x402` 2.25.0), reached here from the same inputs with a key derived at run time from a seed; deposit then voucher; top-up; `minDeposit` capped and a need above the cap refused; scheme, network, `permit2` and missing `receiverAuthorizer` refused; `confirm` against a seller's inflated `channelState` and an over-charge, and dynamic pricing (700 charged, next voucher 3700); the envelope and header; `FileChannelStorage` read by a second client with no temporary file left beside it. A tenth case pins the header bytes for a non-ASCII token name. Four more, the Python suite's delegated-payer cases: an SMA target gets the wrap `wrapSignature` makes over the replay-safe hash of the `ReceiveWithAuthorization` digest (also through an async resolver), not the plain signature; `false` and a non-SMA target give the golden plain signature; a `null` answer and a throwing resolver refuse; the client hands its resolver to the deposit, and its voucher is the same as without one. The four resolver answers (SMA, `true`, `false`, another target) give the Python SDK's bytes, compared outside the suite.

## [2.104.3] - 2026-10-18

### Changed

- Publishing: once `npm publish` succeeds, `publish.yml` tags the release. A new last job, `tag`, which needs `publish` and is the only job with `contents: write` (no `id-token`, no `npm install`), runs `scripts/tag-release.mjs`: it checks that `package.json` at the run's commit has the input version and that npm has that version published from that commit (its `gitHead`; the registry is read up to 5 times over about 75 s while a fresh version shows, and never gets the GitHub token), then creates the annotated tag `v<version>` on that commit through the GitHub API. A version npm does not have, or has from another commit, is not tagged, whatever the publish job did. A tag already on that commit (lightweight or annotated) passes without writing; one made on that commit between the lookup and the create also passes, leaving the tag object the job had just created unreferenced. A tag on another commit, or on something that is not a commit, fails the job and is not moved. Creating the tag by hand after a release is no longer a step (`.claude/commands/publish.md`).

### Fixed

- `EnvKeyAdapter.signTypedData`, `wagmiLifecycleSigner` and `OWSWalletAdapter.signTypedData`, which take typed data as a JSON string, read an integer of 22 to 78 digits written as a JSON number with every digit, as Python's `json` reads it, where `JSON.parse` rounds it. A `LifecycleOrder` whose 32-byte `salt` is written as 77 bare digits, as the Python SDK wrote it before 0.80.0, is now signed, with the signature the Python SDK makes for the same text. 2.102.0 refused it (`INVALID_CONFIG`, `typed data message.paymentInfo.salt is the JSON number 7.76…e+76`), and before that it was signed rounded, over a different struct. 22 digits is where JavaScript stops writing plain digits: a number below 1e21 that a JavaScript hop already rounded comes back in up to 21 of them (`JSON.stringify(JSON.parse('1234567890123456789'))` is `1234567890123456800`), so those digits may not be the ones the producer wrote. Other writers print a rounded double in full, in 22 digits or more: its exact value (`BigInt(n).toString()`, Python's `int(f)`, Java's `new BigDecimal(d)`) or its shortest digits followed by zeros (`toLocaleString`, `Intl.NumberFormat`, Java's `toPlainString()`). So a literal that is exactly a double, or that has at most 17 significant digits followed by zeros, is not read as more exact than a double either; a random 32-byte salt is neither but with odds of about 1 in 10**60, while 10**21 and -(2**255) are. An integer field holding a number past 2**53 - 1 of up to 21 digits, or shaped like a double, is still refused, as in 2.102.0, and so is one written with an exponent or a fraction (`7.757…e+76`) or with more than 78 digits (2**256 - 1 has 78), always with the field named. Everything else reads as `JSON.parse` reads it: a text with no integer of 22 to 78 digits is parsed by `JSON.parse` itself; otherwise two equal keys keep the last value, `__proto__` is an own key, a plain property added to `Object.prototype` is never read into the value, a value that is not a string is read as `String(value)`, and anything that is not JSON throws a `SyntaxError`. The wallet client behind `wagmiLifecycleSigner` gets such an integer as a bigint, viem's type for a uint. `OWSWalletAdapter` hands OWS each `types` field as `{ name, type }` only, what ethers hashes, so a key it does not read never reaches `JSON.stringify`. Typed data given as an object (`buildLifecycleTypedData`, `buildLifecycleAuth`, `lifecycleAuthFromSignature` and every other path 2.102.0 guards) is refused as before: there `JSON.parse` rounded the number before the SDK saw it.

### Tests

- `src/publish-tag.test.ts`: runs `scripts/tag-release.mjs` as its own process against a fake GitHub API on loopback: the annotated tag is created on the run's commit with `package.json` read at that commit; a second run, a lightweight tag, an annotated tag, a tag of a tag and an upper-case SHA on the same commit pass with no write; a tag on another commit, on a tree, a looping tag chain, an answer for another ref, a version mismatch, an unreadable `package.json`, a 403 or 500 on the lookup, and a refused tag object fail with nothing moved; a `package.json` the API does not send in base64, a 422 on creating the ref with still no tag, and an API that does not speak HTTP (the error names the cause) fail too, and a process that ends with a request still pending exits 1, not 0; the registry is waited for while it does not show the version, and a version npm never shows, shows from another commit, without `gitHead` or under another version, or a registry that does not answer JSON, writes nothing; an invalid package name is refused before the registry is asked; a malformed version, SHA, repository or an empty token are refused before any request; a ref created meanwhile settles on the same commit and fails on another; the token goes only in the `Authorization` header and is never printed.
- `src/publish-workflow.test.ts`: also fails if no job, or the publishing job itself, runs `scripts/tag-release.mjs`; if the tag job does not need `publish`, has an `if`, lacks `contents: write` or has more, has a step other than checkout, setup-node and the tag step, or a step with an `if`, or its tag step's `env` is not exactly `INPUT_VERSION` / `GITHUB_TOKEN`; if `env` appears in the tag job or for the whole workflow; if the `npm publish` step or the tag step runs anything beyond its command (`|| true`), or has its own `shell` or an `if`, or `defaults` appear in the workflow or either job; if `contents: write` appears in another job or for the whole workflow; if any job or step has `continue-on-error`, a `run` has `${{ }}`, or a checkout names a `ref` or another `repository` or keeps its token. The main-only check now also reads `Always ()` and other spellings. Each rule has a mutation the guard must catch.
- `src/uint-json-exact.test.ts`: the parser against `JSON.parse` itself. Why 22: a 19-digit amount through one JavaScript hop comes back as other plain digits, the largest double below 1e21 is written in 21 digits and 1e21 with an exponent. A 32-byte salt, 10**21 + 1, -(10**21 + 1), 2**256 - 1, -(2**256 - 1), -(2**255) + 1, 18 significant digits and ten zeros, and the salt with its last ten digits zero, bare, in an object and in an array, come back as the bigint written; the same digits in a string stay a string. Safe integers, `-0`, 2**53, 2**53 + 1 and its negative, `JSON.stringify(2 ** 60 + 1)`, 10**18, 21 nines and their negative, 10**21, 5 * 10**21, -(2**255), the rounded salt written out by `BigInt(n).toString()`, `toLocaleString`, `Intl.NumberFormat`, its shortest digits and zeros and 15 digits and zeros, a 30-digit double as its 17 shortest digits and zeros, exponents, fractions, the salt as `JSON.stringify` writes it once rounded, 79 digits, `1e400` and a literal of a million digits read as `JSON.parse` reads them, inside a text with a wide integer too. Equal keys, `__proto__` (an own key, no prototype touched), escaped strings, the four whitespace characters and nesting 50,000 deep build what `JSON.parse` builds; with `get`, `array` and `kind` on `Object.prototype` a text still reads as written and an invalid one is still refused; a `Buffer` or a number is read as `String()` of it. 89 invalid texts, each also inside an array with a wide integer, throw a `SyntaxError` in both. 400 seeded random documents parse to the value they were built from, which `JSON.parse` reads rounded, and 8,000 random one-character edits of them are read alike or refused by both.
- `src/uint-json.test.ts`: `EnvKeyAdapter.signTypedData` and `wagmiLifecycleSigner` sign the lifecycle order with the 32-byte salt as bare digits with the Python SDK's signature (`wagmiLifecycleSigner`'s wallet client gets the salt as a bigint), and refuse it written with an exponent with nothing signed, also under `primaryType` `PaymentInfo`; `EnvKeyAdapter.signTypedData` refuses an amount a JavaScript hop rounded and wrote back in plain digits, and a salt rounded to a double and written out in full by `BigInt(n).toString()` or `toLocaleString`; `parseTypedDataJson` reads the 77 digits and refuses an integer field with an exponent, a fraction, 79 digits, or 16, 19 or 21 digits past 2**53 - 1.
- `src/adapters/ows.test.ts` (where the OWS library loads, as in CI): the 32-byte value and 10**21 + 1 as bare digits sign the signature `EnvKeyAdapter` makes for the same value as a string; written with an exponent, refused with nothing signed; a key of a `types` field that ethers does not read, holding a 22-digit number, signs as without it.
- `scripts/xlang/cross-language-conformance.mjs`, phase 8: a new agent op, `sign_typed_data_text`, hands the release/real-salt `LifecycleOrder` to each SDK's signer as JSON text (`EnvKeyAdapter.signTypedData` in TypeScript, `json.loads` and `EnvKeyAdapter.sign_typed_data` in Python), with the salt as 77 bare digits and, as a control, as a decimal string. The document is written out in the script with the facilitator's struct; all four signatures must be the release/real-salt bytes.

## [2.104.2] - 2026-10-11

### Fixed

- `VERIFIED_USDC_DOMAINS` has a row for each of the 11 chains with an escrow operator row, the rows of the Python SDK's `escrow_signing.VERIFIED_USDC_DOMAINS` (0.97.0): `USD Coin` / `2` on Base, Ethereum, Polygon, Arbitrum, Avalanche and Optimism; `USDC` / `2` on Celo, Monad, Arc and Arc Testnet; `Bridged USDC (SKALE Bridge)` / `2` on SKALE Base. It had Arc and Arc Testnet only, so on the other 9 chains `buildEscrowPreAuth` signed whatever `usdc_domain_name` / `usdc_domain_version` the config gave, and a wrong pair produced an authorization that never settles. Now a config whose pair differs from the chain's row, in any character (case and spaces included), throws `X402Error` `INVALID_CONFIG` with nothing signed, as in the Python SDK. The pair is compared as strings, exactly: a version written as the number `2`, which 2.104.1 signed as `"version": 2`, is refused too (the Python SDK signs it as the string `"2"`), and the refusal shows each value with its JSON type. The rows are written out, not read from the chain registry, and frozen, each row included.
- A chain without a `VERIFIED_USDC_DOMAINS` row is refused like a chain without a row in `ESCROW_CONTRACTS`, `ESCROW_OPERATORS` or `ESCROW_MAX_FEE_BPS`, and the refusal names the table, as in the Python SDK. Every chain the escrow tables sign has one, so no chain that signed with the right domain is refused.

### Added

Merged after the 2.104.2 bump (#51) and published in 2.104.2: npm's 2.104.2 was published from `a6700a5` (#53, its `gitHead`), which has #52 and #53. Until 2.104.3 they were listed under `[Unreleased]`.

- `createFetchPaywall`, `createHonoMiddleware` and `createPaymentMiddleware` (`uvd-x402-sdk/backend`) take an opt-in `durable` (`DurableEvidenceOptions`): a paid `2xx` answer is captured once, up to `maxBodyBytes` (default `ANCHOR_MAX_REQUEST_BYTES`) and within `timeoutMs` (default the new `DURABLE_DEFAULT_TIMEOUT_MS`, 5000), sealed and anchored with `anchorEvidence`, and answered with `X-Durable-Evidence`. Only a payment the same request settled with a transaction hash is anchored; not a replayed settle, nor one whose receipt is `pending`, `unknown` or `rejected`. A body over the cap, past the deadline, an event stream, a locked or read body, a stream that fails and a failed anchor keep the response as it was, with a skip notice in the header and no anchor; `HEAD`, non-`2xx` answers and responses that already carry the header are left alone. Skip notices added by the paywall: `no_payer_key` (also when `payerKey` throws), `too_large`, `not_capturable`, `timeout` and `anchor_failed`. In Express, from the handler's `end()` until the anchor returns, `res.headersSent` and `res.writableEnded` read `true`, a later `write()` is refused, a later `end()` only queues its callback, headers cannot be set, and a `res.destroy()` or `socket.destroy()` without an error, while the connection can still write, waits until the body is written and then closes the connection, so the answer goes out as the handler ended it. A misconfigured `durable` throws `TypeError` when the paywall is built. Without `durable`, nothing changes.
- `discoverable` option of `createHonoMiddleware` and `createFetchPaywall` (`HonoMiddlewareOptions`, `FetchPaywallOptions`) and the `withDiscoverable(accept, discoverable = true)` helper (exported from the root and from `uvd-x402-sdk/backend`): they write `extra.discoverable` as a JSON boolean on the accepts, which the Ultravioleta facilitator reads in the settled requirements to list the resource in its Bazaar. It reaches the 402 body, the `PAYMENT-REQUIRED` header and the requirements of `/verify` and `/settle`, in v1 and v2. The other `extra` fields are kept, and the caller's options, accepts and `extra` are not modified. `true` / `false` override an `extra.discoverable` already in an accept; without the option nothing changes. Native Hedera accepts go out as given with the option (the facilitator allows only `feePayer` in their `extra`, so a Hedera settle is never listed); `withDiscoverable` throws for one. A non-boolean `discoverable` and an `extra` that is not a plain object throw when the paywall is created, with no request made.

### Tests

- `src/escrow-preauth.test.ts`: the table is the Python SDK's 11 rows, written out in the test; it has a row for every chain with an escrow operator row and no other; the chain registry's USDC domain is the table's on each chain. On every chain, with and without `network`: the table's domain signs, and is the domain signed; another name, the name in lower case or with a trailing space, another version and the version with a leading space are refused with nothing signed, and so are the version as a number, the name in an array and the name as an object that prints as it. A Base config with `USDC` is refused. `src/escrow-preauth.rows.test.ts`: a chain with all three escrow rows and no domain row is refused, naming `VERIFIED_USDC_DOMAINS`.
- `scripts/xlang/cross-language-conformance.mjs`, phase 9: both SDKs' `VERIFIED_USDC_DOMAINS` are compared row by row, and on each of its chains both sign the table's domain and both refuse it with the name or the version changed, with nothing handed to the wallet. On Base and Arc, the version as a number is measured as a divergence: TypeScript refuses it, Python signs `"2"`.
- `src/backend/durable-evidence.test.ts`: facilitator and sink doubles on loopback with the network closed; for the three paywalls, one anchor and a valid header for a settled payment, the anchored envelope opened with a synthetic payer key equals the served bytes, zero anchors without `durable`, and every skip keeps status, body and the one settle. Also: two requests on one paywall instance, in sequence and concurrently, each anchored only with its own settle; a second `end()`, a late `write()`, a late `removeHeader()` / `writeHead()`, a `headersSent` fallback, a close after `send` (the connection closes once the body is written, is not held once the socket can no longer write, and is not held with an error) in Express; a single over-cap `send` and a single event-stream `end(chunk)`; the bytes of a failing stream before its error; unconfirmed receipts; the deadline aborting the anchor request and stopping a late upload; the README's EVM `payerKey` derivation against a synthetic signature.
- `src/backend/discoverable.test.ts`: Hono (a real `Hono` app) and `createFetchPaywall`, with `discoverable` true, false and omitted, one accept and three: the 402 body, the `PAYMENT-REQUIRED` header and the requirements the facilitator double receives on `/verify` and `/settle`; other extras kept; deep-frozen options and accepts unchanged; invalid flags and accepts refused with no `fetch` call; a mixed Hedera + EVM list flags only the EVM accept; `withDiscoverable` with `create402Response`; the public types checked by the compiler with the repo's tsconfig.

## [2.104.1] - 2026-10-11

### Fixed

- `ESCROW_CONTRACTS[143].usdc` (Monad, `uvd-x402-sdk/backend`) is written in its EIP-55 checksum, `0x754704Bc059F8C67012fEd69BC8A327a5aafb603`, the spelling of Execution Market's network registry. It was `0x754704Bc059F8C67012fEd69BC8a327a5aafb603`, which `ethers.getAddress` rejects. Same address: `buildEscrowPreAuth` lowercased every table address before checksumming it, so what it signed does not change; it no longer lowercases, and a table row with a wrong checksum would throw instead of being repaired.
- `buildEscrowPreAuth` refuses a network config whose `payment_info_typehash` is not AuthCaptureEscrow's PaymentInfo typehash, the new `ESCROW_PAYMENT_INFO_TYPEHASH` (exported from the root; `0xae68ac7c…6591`, equal to the backend's `PAYMENT_INFO_TYPEHASH`), as the Python SDK's `build_escrow_pre_auth` does. Case, an `0x` / `0X` prefix and surrounding spaces aside; any other value, or a value that is not a string, throws `X402Error` `INVALID_CONFIG` before any delegation lookup and with nothing signed. Before, the config's value went into the nonce as given, and a different one produced a nonce that is not the escrow's `getHash`.

- `buildEscrowPreAuth` refuses a `min_fee_bps` above the operator's static fee, `OPERATOR_FEE_BPS` (1300), as the Python SDK does from 0.97.0: `X402Error` `INVALID_CONFIG`, with nothing signed. 0 to 1300 sign as before.

### Changed

- `CHAIN_ALIASES` has `skale` -> `skale-base` and `skale-testnet` -> `skale-base-sepolia`, as the Python SDK's `_NETWORK_ALIASES`. Every lookup through the chain registry now resolves them, not only `buildEscrowPreAuth`'s `network` check (2.104.0): `getChainByName('skale')` is SKALE Base, `isChainSupported('skale')` is `true` and `chainToCAIP2('skale')` is `eip155:1187947933`, as `hedera` and `xrpl-mainnet` already resolved. The escrow-only alias table is gone.
- `VERIFIED_USDC_DOMAINS` and `ESCROW_TIER_WINDOWS` are frozen, and so is each of their rows; both are typed `Readonly`. Code that wrote to them now fails to compile; at run time a write throws a `TypeError` in strict code (ESM) and is ignored in sloppy CommonJS.

### Tests

- `src/escrow-preauth.test.ts`: every address of every `ESCROW_CONTRACTS` and `ESCROW_OPERATORS` row is its EIP-55 checksum, and the table configs are no longer re-checksummed by the test helper; Monad signs with the checksummed USDC; `ESCROW_PAYMENT_INFO_TYPEHASH` is the keccak256 of the PaymentInfo struct, the backend's constant and the golden vector's; a filler, one changed digit, another struct's typehash, a byte more or less, a doubled prefix, a number and an array are refused with nothing signed and no delegation looked up, on every chain with rows; the accepted spellings sign the canonical typehash into the nonce; `CHAIN_ALIASES` equals the Python SDK's aliases; `skale` and `skale-testnet` resolve in any case; both tables and their rows are frozen. `min_fee_bps` 0, 1299 and 1300 sign; 1301, 1800 and 65535 (numbers or decimal strings) are refused, and 1301 on every chain with rows. `src/uint-json.test.ts` signs with `PAYMENT_INFO_TYPEHASH` instead of a filler.
- `src/fixtures/escrow-operator-snapshot.json`: Monad's `usdc` re-spelled by hand, with a note saying so.

## [2.104.0] - 2026-10-11

### Changed

- `buildEscrowPreAuth` checks the network config's chain id, escrow, token collector, USDC, operator and fee ceiling against the SDK's escrow tables before signing, as it already did with the USDC domain, and as the Python SDK does since 0.96.0. With the new optional `network` param (a registry name such as `'base'`, case and surrounding spaces aside, or `eip155:<decimal id>`), the `chain_id` must be the chain this SDK registers for it; a name it does not register, a non-EVM network and a malformed `eip155:` id are refused. For this check only, `skale` and `skale-testnet` resolve to `skale-base` and `skale-base-sepolia`, as in the Python SDK's registry; no other lookup of the chain registry changes. A chain is signed only with a row in each of the three escrow tables (`ESCROW_CONTRACTS`, `ESCROW_OPERATORS`, `ESCROW_MAX_FEE_BPS`), with or without `network`: every network Execution Market serves has them; any other chain is refused, Base Sepolia and Ethereum Sepolia (an `ESCROW_CONTRACTS` row only) included. `network` is the network the caller expects to pay on, from its own code, never one read from the config. The `escrow`, `token_collector` and `usdc` must be the chain's row of `ESCROW_CONTRACTS`; the `operator` (also the `feeReceiver`) must be the chain's row of the new `ESCROW_OPERATORS`; `max_fee_bps` may not exceed the chain's row of the new `ESCROW_MAX_FEE_BPS` (1800 on every chain with an operator row). `min_fee_bps` and `max_fee_bps` must be integers from 0 to 65535, or written in decimal digits, and are signed and sent as numbers (`"1500"` goes out as `1500`, as the Python SDK sends it). `chain_id` must be a positive integer, or one written in decimal digits, and that number is what is signed (`domain.chainId`, the nonce, the network). The config is read once, so the values checked are the values signed. Addresses are compared in the checksummed form they are signed in, so case does not matter. A contradiction throws `X402Error` `INVALID_CONFIG` naming the field, the config's value and the table's, with nothing signed. The tables are read by own rows only, never one inherited from a prototype. `ESCROW_OPERATORS` has the same 11 rows as the Python SDK's (Base, SKALE Base, Arc, Arc Testnet, Ethereum, Optimism, Polygon, Monad, Arbitrum, Celo, Avalanche): Execution Market's PaymentOperator on each chain of its network registry, and on Arc Testnet, which that registry does not list, the factory's `computeAddress` for the same operator as Arc. It is never the PaymentOperatorFactory that `ESCROW_CONTRACTS`' `operator` column holds on most chains. The testnet rows of `ESCROW_CONTRACTS` (Base Sepolia, Ethereum Sepolia) have no operator or fee row. A tier's windows, from the config or the SDK, must each be an integer from 0 to the new `ESCROW_TIER_WINDOW_MAX` (the `enterprise` tier of `TIER_TIMINGS`: 86400, 604800 and 2592000 s), or decimal digits, and are signed as numbers; `authorizationExpiry` may be at most the new `ESCROW_MAX_AUTHORIZATION_SEC` after now (3196800 s: Execution Market's longest task deadline, 720 h, plus the 7-day review window), so a `reviewDeadlineSec` more than 720 h ahead is refused. Past either ceiling the SDK refuses; it never clamps. `reviewDeadlineSec`, when given, must be an integer number of epoch seconds. A config that matches the tables signs the same bytes as before: the Base and Arc golden vectors are unchanged.

- `ESCROW_CONTRACTS` (`uvd-x402-sdk/backend`) is frozen, and so is each of its rows: it is typed `Readonly`, and so are `BASE_MAINNET_CONTRACTS` and the row `getEscrowContractsByChainId` returns. Code that wrote to them now fails to compile; at run time a write throws a `TypeError` in strict code (ESM) and is ignored in sloppy CommonJS, and the row keeps its address.

### Added

- `src/escrow-contracts.ts`, which imports only the chain registry, so the pre-auth reads its tables without importing the backend (which imports the pre-auth): `ESCROW_CONTRACTS`, moved from `src/backend/index.ts` with its `arcUsdc` helper (now exported, `@internal`); in its doc one phrase now names `AdvancedEscrowClient` instead of "below", and one sentence is added saying the pre-auth reads `ESCROW_OPERATORS`, not its `operator` column; the backend re-exports the same object, so `import { ESCROW_CONTRACTS } from 'uvd-x402-sdk/backend'` keeps working. Also the new `ESCROW_OPERATORS` and `ESCROW_MAX_FEE_BPS`, exported from the root, frozen.

### Tests

- `src/escrow-preauth.test.ts`: the tables against Execution Market's network registry (execution-market@bf1007d8) and Arc's recorded `computeAddress`; Execution Market's config of the ten escrow networks of its registry (the nine its payment config serves, and SKALE, retired there and still the operator of the escrows in flight) signs with the table's values, with and without `network`; the Base and Arc golden vectors with `network`; per chain with a row, a changed escrow, collector, USDC or operator, another chain's whole config under its name, and one bps over the ceiling are refused with nothing signed; unknown networks, the `skale` aliases, case, nulls, chain id and fee-bound limits, a config whose getters change their answer, and the same refusals for a delegated payer. Every EVM chain of the chain registry with no escrow rows (HyperEVM, Unichain, Scroll and Robinhood among them), a chain no registry knows, and the testnet rows are refused, with and without `network`, naming the tables they lack; a row inherited from `Object.prototype` is no row; tier windows at the ceilings sign, one second over and every non-integer spelling are refused; a review deadline 720 h ahead signs at the authorization ceiling and one second later is refused; a name the SDK does not register is refused; Execution Market's ten configs sign with no `network`. Execution Market's expected values (USDC included) come from its registry, written out in the test, not from the tables under test. Fee bounds: every spelling that is not an integer from 0 to 65535 is refused, decimal strings are signed as numbers. The registry and its rows are frozen.

## [2.103.0] - 2026-10-10

### Added

- `createFetchPaywall(options)` (exported from the root and from `uvd-x402-sdk/backend`): the x402 paywall for routes that take a `Request` and return a `Response`, such as Astro endpoints, Next.js route handlers, and Vercel and Cloudflare functions. It takes the options of `createHonoMiddleware` and returns a wrapper: `paywall(handler)` is the route, called with the handler's own arguments minus the payment, which the handler gets second (`(context, x402)` in Astro, `(request, x402, { params })` in Next.js, `(request, x402, env, ctx)` in a Worker). The first argument is the `Request`, or an object that carries it as `request`; anything else throws a `TypeError` before the facilitator is asked. A facilitator receipt goes out as `PAYMENT-RESPONSE` / `X-PAYMENT-RESPONSE` on the response the handler returns, merged with its own `Access-Control-Expose-Headers` and `Cache-Control`; a response whose headers are immutable (`Response.redirect()`) is copied to carry them. Once a receipt exists, a handler that throws an `Error` gets a 500 that keeps the receipt headers, as Hono's default error handler answers one, and the error goes to `console.error`; a thrown `Response` (React Router, Remix) is rethrown with the receipt headers, and a thrown non-`Error` (SvelteKit's `redirect()` / `error()`) or an `Error` with a `digest` (Next.js' `redirect()` / `notFound()`) is rethrown as it is. Without a receipt every error reaches the framework. Until now only Express and Hono had a middleware, and a seller on Astro or Next.js had to rebuild verify, settle and the 402 / 409 / 503 / 500 answers by hand.
- New types: `FetchPaywall`, `FetchPaywallOptions`, `FetchRouteInput`.

### Fixed

- Every 402 this SDK builds carries `accepts`, one entry per payment requirement, also when there is only one: `createHonoMiddleware`, `createFetchPaywall`, `create402Response` and `createPaymentMiddleware`, which answers with it. x402 puts the terms in `accepts` in both versions, and the SDK wrote it only in v2 and only for two or more requirements. So the README setup (`createHonoMiddleware` with one `skale-base` accept), every v1 402 (the `createPaymentMiddleware` default included) and a v2 402 with one requirement had no `accepts`: a reader that looks for it found no payment terms. A v2 402 lists every requirement, written as before (`amount`, CAIP-2 network). A v1 402 lists the requirement it already had at the top level, the same object as the flat fields (`maxAmountRequired`, the v1 network: a plain name where the registry has one), and only that one. A Hono seller pinned to v1 with several accepts never showed the others in its 402, and `X402Client`, which takes the cheapest offer listed whatever chain its wallet is on, would move to one of them, or fail on it. The flat fields stay beside `accepts`, written in the version the body declares.
- `createHonoMiddleware` and `createFetchPaywall`, with no `x402Version` pinned, advertise v2 for a single accept whose network has a CAIP-2 form, also when it is written as a name (`skale-base` goes out as `eip155:1187947933`, `hedera` as `hedera:mainnet`). It advertised v1 for those. A single accept on a network with no CAIP-2 form stays v1 (now with `accepts`): XRPL (`xrpl`, `xrpl-testnet`, the alias `xrpl-mainnet`) and names the chain registry does not know. The one exception is a name of an `Object.prototype` member: the registry lookup reads inherited keys, so `constructor` goes out v2 as `undefined:Object`, the string every v2 402 on `main` already wrote for it. Two or more accepts are v2, as before. `x402Version: 1`, pinned, stays v1, with the first accept, the one the body showed before, in `accepts`.
- Every v2 402 carries the `PAYMENT-REQUIRED` header: base64 of the x402 v2 PaymentRequired, `{ x402Version: 2, resource: { url, description, mimeType }, accepts, extensions? }`, each accept in the v2 shape only (`scheme`, `network`, `amount`, `asset`, `payTo`, `maxTimeoutSeconds`, `extra`). x402 v2 carries the terms in that header, and its reference client (`@x402/core`) reads the body only for v1, so it could read no v2 402 from this SDK: the v2 402 of `createHonoMiddleware` and `createFetchPaywall`, and `create402Response` (with `createPaymentMiddleware`) given `x402Version: 2`. `extensions` given to `create402Response` go in it too. An accept whose network has no CAIP-2 form (XRPL) cannot be written in v2 and stays in the body only; with none left, there is no header. A header longer than 8 KiB (a large `extensions`) is left out, because Node's HTTP client, `fetch` included, refuses a response whose headers pass 16 KiB in all; the body carries the terms as before. The body does not change. A v1 402 has no header: the reference client reads its body.
- EURC on Avalanche (`0xC891EB4cbdEFf6e073e859e987815Ed1505c2ACD`) signs with the EIP-712 name `Euro Coin`, the one the contract has. The registry said `EURC` from the day EURC was added (2025-12-20) through 2.102.0, so every EURC authorization signed on Avalanche, by `EVMProvider.signPayment` and by `X402Client.createPayment`, was under a domain the contract does not have, and the contract rejects it. The Python SDK and the facilitator already said `Euro Coin`. Read on 2026-10-10 with `eth_call`: `name()` is `Euro Coin`, `version()` is `2`, and `DOMAIN_SEPARATOR()` (`0x094e957a…f4b1`, block 97214492) is the hash of that domain and not of the one with `EURC`. Base's EURC (`0x60a3…db42`) does say `EURC` on-chain and is unchanged.

### Changed

- `createHonoMiddleware` now runs on the same internal core as `createFetchPaywall`, so the two answer every outcome alike. Its behaviour does not change: every existing Hono test passes unmodified, and a new test runs twelve outcomes through both and compares the status, the body byte for byte, and the `Content-Type`, `Retry-After`, `PAYMENT-RESPONSE`, `X-PAYMENT-RESPONSE`, `Access-Control-Expose-Headers` and `Cache-Control` headers.
- For a single-accept Hono or fetch-paywall seller whose network is written as a name, the 402 now says `x402Version: 2` and its flat `network` is the CAIP-2 id (`eip155:1187947933`, no longer `skale-base`). A buyer that reads the flat fields and looks the network up by name has to read CAIP-2 as well. `X402Client` does.
- What reaches the facilitator changes for a buyer that follows that 402. `X402Client` (EVM) now pays it in v2, and the middleware verifies the payment in the v2 envelope (`accepted`), as it already did for sellers with two accepts. `X402Client` still encodes Stellar and NEAR payments in v1, as before, whatever the 402 says. A payment in v1 is still verified in the v1 envelope: the middleware writes the requirement in the version of the payment, not of the 402. Its network is the registry name, so an accept written in another case (`Base`) is now sent as `base`.
- `detectX402Version` reads a body that declares `x402Version: 1` and carries `accepts` (the x402 v1 402, and the v1 402 this SDK builds) as 1; it read 2. `X402Client` already took the version from the field. `accepts` with no declared version still reads as 2, and so does a declared 1 whose top-level `network` is CAIP-2 (a v1 402 on a network with no plain name, such as `eip155:999999`), as before.

### Not changed

- The version rule of `create402Response` and `createPaymentMiddleware`: with no `x402Version` and no `accepts` entries, the 402 is v1, now with its `accepts`.

### Tests

- `src/backend/fetch-paywall.test.ts` (21 tests): an Astro endpoint (an `APIRoute` called with its `APIContext`) and a Next.js route handler (called with a `NextRequest` and `{ params: Promise }`) behind the paywall, against a facilitator double on 127.0.0.1 with every other host refused: unpaid 402; paid and served with its params under one `Idempotency-Key` for verify and settle; a receipt merged into the route's own headers, and onto a redirect; a refused payment (402); no verdict (503 + `Retry-After`); `X-UVD-Purchase` binding the exact POST body, which the handler still reads; a body other than the bound one (400); an unconfirmed settle (500, the handler does not run); a handler that throws or returns `Response.error()` after a receipted settle (500 with the receipt), one that throws with no receipt (the error propagates), and the control flow that passes through: a thrown `Response` (rethrown with the receipt), Next.js' `redirect()` error and a SvelteKit-style thrown object (rethrown as they are, through Hono too); a `settle()` that ends after the handler returned. Also the same twelve outcomes through Hono and through the paywall; a verify receipt too large for a header (refused before the settle) and a settle receipt too large (served with the verify receipt); and the inputs it refuses, an Express `req` among them. Neither framework is installed: astro 7 needs Node >= 22.12 while CI runs Node 20, and next unpacks to 190 MB.
- `src/backend/accepts-always.test.ts` (24 tests):
  - `createHonoMiddleware`: the README setup (one `skale-base` accept) answers v2 with the accept in `accepts`, field by field. A single CAIP-2 accept gets `accepts`.
  - Every registered network and alias with a CAIP-2 form goes out in v2 with the registry's id. XRPL's three names stay v1 with a v1 entry in `accepts`.
  - `x402Version: 1`, pinned, with two accepts, carries only the flat one in `accepts`. Two accepts stay v2.
  - `create402Response` in v2 with one requirement, and unpinned on `base` (v1, `accepts` equal to the flat requirement); the Express 402.
  - `detectX402Version` on a declared 1 with `accepts` (body and header), on this SDK's own 402s, and on `accepts` without a version.
  - End to end, with a facilitator double: `X402Client` reads the one-accept 402 and pays in v2, and the verify body is the v2 envelope; `X402Client` pays a pinned v1 402 with a cheaper second accept on another chain in v1, on the first accept as before, verified in the v1 envelope; a v1 payment to a seller now advertised in v2 is verified in the v1 envelope.
  - The x402 reference client, `@x402/core` 2.28.0 (a new devDependency, pinned, used by this file only), offline: every 402 above goes through its `x402HTTPClient.getPaymentRequiredResponse` and its `validatePaymentRequired` schema. That covers Hono with one accept (field by field), two accepts, and two with an XRPL one (only the other in the header). It covers pinned v1 and a lone XRPL accept (no header; v1 body), and pinned v2 on XRPL (no header). It also covers `createFetchPaywall`, `create402Response` v1 and v2 with `extensions`, the Express middleware pinned to v2, and the 8 KiB cap.
  - On the previous code 19 of the 24 fail. The other five pass on both: two accepts, `accepts` without a version, the two v1 payments, and no header for pinned v2 on XRPL.
- `src/backend/fetch-paywall.test.ts`: the two unpaid 402s (Astro and Next.js, one `base` accept) are now v2, as the rule above says; the Astro one also checks `accepts` and `PAYMENT-REQUIRED`.
- `src/eurc-domains.test.ts` pins EURC on Avalanche, Base and Ethereum to what each contract returned for `name()`, `version()` and `DOMAIN_SEPARATOR()` (RPC and block in the file): the registry's domain must hash to the measured separator, both EVM signers (`EVMProvider.signPayment` and `X402Client.createPayment`) must sign under it and not under the other name, and every enabled EVM chain with EURC must have a row here or in `src/arc-eurc.test.ts`. Offline; the Python SDK pins the same rows.

### Docs

- README: a buyer in a browser on another origin reads the v2 402's terms, in `PAYMENT-REQUIRED`, only if the app's CORS exposes that header. The 402 of `createHonoMiddleware` and `createFetchPaywall` sets no CORS header of its own, and `create402Response` lists the header in `Access-Control-Expose-Headers` but sets no `Access-Control-Allow-Origin`.

## [2.102.0] - 2026-10-10

### Fixed

- A uint that arrives as a JSON number above `Number.MAX_SAFE_INTEGER` (2**53 - 1) is refused. It is never signed or hashed rounded. `JSON.parse` turns such a number into the nearest double, so a 32-byte `salt` written as a number came out as 7.76e+76 (for `0xab…ab`). The SDK then signed `BigInt()` of that double: a different `LifecycleOrder`, which the facilitator answers with `bad_signature`, and no error anywhere. The new error names the field, e.g. `paymentInfo.salt is the JSON number 7.76…e+76, larger in magnitude than Number.MAX_SAFE_INTEGER (2**53 - 1): JSON.parse has already rounded it…`. A decimal or 0x-hex string, or a bigint, carries any width and is accepted as before. The guard covers:
  - `buildLifecycleTypedData` and `buildLifecycleAuth`: `amount` (`INVALID_AMOUNT`), `deadline`, every uint of `paymentInfo`, and the domain's `chainId` (`INVALID_CONFIG`).
  - `lifecycleAuthFromSignature`: a document whose integer fields crossed JSON as such numbers (`INVALID_CONFIG`).
  - `EnvKeyAdapter.signTypedData` and `wagmiLifecycleSigner`, which read typed data from a JSON string. Both now refuse before the wallet is asked, by the declared types: every `uintN` / `intN` of `message`, nested structs and arrays included, plus `domain.chainId`. `message` is walked as the root struct ethers signs and, when `primaryType` names another struct, as that one too: viem, wagmi and `eth_signTypedData_v4` sign the struct `primaryType` names. A number in a field the types do not declare is not hashed and is left alone. Before, ethers already refused such a value in `EnvKeyAdapter`, but as `overflow`, without naming the field. `OWSWalletAdapter` already refused; its message now says the value was rounded.
  - `computeEscrowNonce`: `maxAmount`. Its `salt` must be the bytes32 hex string the escrow wire carries (x402-rs reads it as `FixedBytes<32>`): a bigint or a number is refused with an `X402Error`, where it used to throw a `TypeError`. The Python SDK reads `str(salt)` as hex, so a numeric salt has no form both SDKs would hash alike.
  - `buildEscrowPreAuth`: `bountyAtomic` (`INVALID_AMOUNT`).
  - `AdvancedEscrowClient.refundInEscrow` on a v3 operator (Arc, Arc Testnet): the `amount` that is compared with `capturableAmount` before `void`. The refusal comes back as `success: false`, before any chain read.
  - `Erc8004Client.prepareRelayedFeedback` and `prepareRelayedResponse`: a v4 `typedData` from the facilitator with such an integer comes back as `success: false`, with the field named in `error` and without the document.
  - `X402Client.fetch`: a 402 offer whose `amount` / `maxAmountRequired` is such a number (or a negative or fractional number) is unreadable, like an offer in a scheme this build cannot pay. A readable offer beside it is still paid at its exact price. If none is left, the `POLICY_REFUSED` error says which amount and why.
  - `EVMProvider.encodePaymentHeader`: `value`, `validAfter` and `validBefore` of the payload. A `value` given as a safe number now goes out as a string, the wire type.
  - `StellarProvider.encodePaymentHeader` (`amount`, `nonce`, `signatureExpirationLedger`) and `SuiProvider.encodePaymentHeader` (`amount`), which copy the payload into the header as it came.
- Integer strings are stricter where the lifecycle order (the `deadline` that `lifecycleAuthFromSignature` reads included), the escrow pre-auth and the v3 `refundInEscrow` read them: decimal digits or 0x-hex only. Now refused, where `BigInt()` took them: `""` (read as `0n`, so an empty lifecycle `amount` was signed as zero), surrounding spaces (a v3 `refundInEscrow` amount of `' 5000000'` was compared as 5000000), a `+` sign, `'-0'` (read as 0), and `0o` / `0b`.
- In the lifecycle order, a `paymentInfo.salt` string with more than 64 hex digits is refused. It is not a bytes32. It is what a decimal salt looks like (up to 78 digits) when read as hex, and both SDKs read a salt string as hex (Python: `int(salt, 16)`). Pass a decimal salt as a bigint.

### Not changed

- What the SDK emits. Every uint of the lifecycle order, of the escrow pre-auth and of the ERC-3009 authorizations it builds was already a string, and stays one. The JSON numbers left on its wire are bounded by their type: the `paymentInfo` expiries (uint48, below 2**48) and fee bounds (uint16), `chainId`, and `lifecycleAuth.deadline` (the facilitator's `u64`; `lifecycleAuthFromSignature` already refused one above 2**53 - 1).

### Tests

- `src/uint-json.test.ts` (87 tests) walks a real 32-byte salt (0xab*32) through every path above. As a JSON number it is refused, with the field named, and the signer is never called. As hex or a bigint it gives the digest and the signature the Python SDK computes for the same order (uvd-x402-sdk-python 0.95.0, pinned). Also covered:
  - `toUint` at its edges: 2**53 - 1 accepted and 2**53 refused; `''`, `' 5'`, `'-5'` and `'1e6'` refused; `0X` hex accepted.
  - The typed-data walk: nested structs, arrays, a negative `int`, an undeclared field left alone, and the struct `primaryType` names when it is not the root.
  - A 402 with the bad amount beside a good offer, and the relayed-feedback documents.
  - 2**60 + 1, which JSON rounds to an integer with no exponent, as a 402 price and as an EVM `value`.
  - The Stellar and Sui headers.
- `src/backend/escrow-arc-d.test.ts`: the v3 `void` amount. `src/adapters/ows.test.ts`: the OWS message.
- `scripts/xlang/cross-language-conformance.mjs` sends both runtimes the `release/real-salt` order with the salt written as a JSON number. TypeScript refuses it and names the salt. Python reads the digits exactly and signs the `release/real-salt` bytes.

### Docs

- `docs/reports/2026-10-10-uint-como-numero-consumidores.md`: a read-only inventory of the consumer repos that write uints as JSON numbers, with file:line and a verdict per hit.

## [2.101.0] - 2026-10-09

### Added (Bazaar)

- `BazaarClient.registerResource({ ..., extensions })` sends `extensions` in the body of `POST /discovery/register`, as the field of the same name that the facilitator reads (`RegisterResourceRequest.extensions` in x402-rs) and keeps as it comes. Pass the result of `bazaarExtension()`, alone or beside other keys: from `extensions.bazaar.info.input` the listing gets `hasInputSchema: true`, and the `method` filter finds it by the method it declares. Until now `registerResource` had no way to send it, so a listing registered with this SDK said `hasInputSchema: false`, and the only way to get the declaration into the catalog was the 402 the prober reads. Without `extensions` (or with `null`) the body is byte for byte what it was. Refused before the request: an `extensions` that is not a plain object, and one above 16 KiB as JSON (UTF-8 bytes) or 64 levels deep, which the facilitator would drop without an error. `extensions` only counts on a URL's first registration: the facilitator answers a URL already in the catalog with a 409 and leaves its record as it was, and serves no public route that updates one. The `registerResource` doc said that re-registering a known URL updates its record; it now says the 409.
- New exports from `uvd-x402-sdk/backend`: `METHOD_FILTERS` (`GET`, `POST`, `PUT`, `PATCH`) and the type `DiscoveryMethod`.

- `bazaarExtension(options)` (exported from the root and from `uvd-x402-sdk/backend`) builds the `bazaar` entry of a v2 challenge's `extensions` as the x402 spec defines it (`specs/extensions/bazaar.md` in coinbase/x402, main @ dd927a26): `{ bazaar: { info: { input, output }, schema } }`. `info.input` carries `type: "http"` and `method`; for POST, PUT and PATCH also `bodyType` (`json` by default, `form-data`, `text`) and `body`, the example body, which is required; for GET, HEAD and DELETE optional `queryParams`; `headers` for both. `info.output` carries `type` (`json` by default), `format` and `example`. `schema` is the JSON Schema (draft 2020-12) that `info` validates against, with `bodySchema`, `queryParamsSchema` and `output.schema` placed where they validate the examples. Until now no helper in this SDK built the extension, so a seller could not tell the facilitator that its endpoint is a POST: the method travels in `info.input.method` and the example body in `info.input.body`, which is what a facilitator needs to probe a POST endpoint with a POST instead of a GET.
- Refused with an error that names the field: a method the spec does not name (`CONNECT`, `OPTIONS`, ...), a body method without `body`, a query method with `body`, `bodyType` or `bodySchema`, a `body` that does not match its `bodyType` (an object for `json` and `form-data`, a string for `text`), and non-object `queryParams`, `headers` (values must be strings), schemas or `output`. The method is accepted in any case and with spaces around it, and emitted uppercased.
- `create402Response(requirements, { extensions })`: the object becomes the body's `extensions`. It is a v2 field, so a response that would be v1 throws instead of dropping it. Without `extensions` the response is exactly what it was.
- New exports: `BAZAAR_QUERY_METHODS`, `BAZAAR_BODY_METHODS`, `BAZAAR_BODY_TYPES` and the types `BazaarExtensionOptions`, `BazaarQueryEndpoint`, `BazaarBodyEndpoint`, `BazaarOutput`, `BazaarQueryMethod`, `BazaarBodyMethod`, `BazaarBodyType`; from `uvd-x402-sdk/backend` also `DEFAULT_MAX_SEARCH_LEN`, `KIND_FILTERS` and `DiscoveryKind`.

### Changed (Bazaar)

- `BazaarClient` refuses `q` above 400 characters (`DEFAULT_MAX_SEARCH_LEN`), not 128: the facilitator's relevance search takes a request in natural language. The cap is the new option `maxSearchLen` (a positive integer; anything else throws when the client is built). Against an older facilitator, which answers a `q` above 128 with a 400 (every one up to 2.46.1, and some 2.47.0 builds), pass `maxSearchLen: MAX_SEARCH_LEN` to keep refusing it before the request. Characters are now counted as the facilitator counts them, in code points: a `q` of 300 emoji (600 UTF-16 units) is no longer refused.
- `MAX_SEARCH_LEN` is still exported and still 128; it now documents the cap of older facilitators (up to 2.46.1, and some 2.47.0 builds). `getResourceByUrl()` still searches with the URL's first 128 characters (or `maxSearchLen`, if lower), so the lookup works against old and new facilitators, and it no longer cuts a character in half (an astral character at the cut was sent as U+FFFD).
- `listResources()` (and `iterateResources()`, on every page) takes five optional routing filters: `maxPriceUsd`, `method`, `hasInputSchema`, `kind` and `excludeHost`. They need facilitator 2.48.0 or later (some 2.47.0 builds have them and some do not). A facilitator without them (every one up to 2.46.1) answers each, as any query parameter it does not know, with a 400 that names it, so each filter is sent only when passed, and a call that passes none sends exactly the query it sent before. A value that is passed is sent (`maxPriceUsd: 0` and `hasInputSchema: false` included) or refused before the request, never dropped; `null` counts as not passed. Each is checked by the rule the facilitator parses it with (x402-rs `parse_max_price_usd`, `parse_method`, `parse_kind`, `parse_exclude_hosts`, the same in 2.48.0 and 2.49.0), so no value the client sends is one the facilitator answers with a 400:
  - `maxPriceUsd`: a number `>= 0`, sent in decimal notation. `String(1e-7)` is `"1e-7"`, which the facilitator refuses; it goes out as `0.0000001` (and `1e21` as 22 digits), the same number. One that takes more than 32 characters that way (`1e-31`, `1e32`) is refused.
  - `method`: `GET`, `POST`, `PUT` or `PATCH` (`METHOD_FILTERS`), in any case and with spaces around it, sent uppercased. `HEAD`, `DELETE`, `OPTIONS` and anything else are refused, and so are letters outside ASCII (`toUpperCase()` turns `'poſt'` into `'POST'`; the facilitator does not).
  - `kind`: `api` or `content`, in any case, sent lowercased; anything else is refused.
  - `excludeHost`: a host name, or up to 20 separated by commas, each read as the facilitator reads it (the host of `http://<host>/`): sent lowercased, IDN as punycode, without a trailing dot, each once. A scheme, path, port (`localhost:8080`, `[::1]:8080`), credentials, query, fragment or whitespace is refused, as is a 21st host even when it repeats one (the facilitator counts before removing duplicates).

### Tests

- `src/backend/bazaar-extension.test.ts` (47 tests): the spec's GET and POST examples rebuilt byte for byte; every method, body type and refusal; every `info` the helper builds validated against its own `schema` with a checker of the keywords the schemas use (`type`, `const`, `enum`, `properties`, `required`, `additionalProperties`); `create402Response` with and without `extensions`, v1 included.
- `src/backend/bazaar.test.ts` (16 to 118 tests): the 400 cap and `maxSearchLen` at their edges, characters counted as code points, the exact query of a call without the new filters, each filter's wire name and refusals, falsy values sent, `getResourceByUrl` at 128 characters and at a surrogate pair. The filters against the facilitator's own parsers, transcribed from x402-rs 2.49.0 apart from the client's checks: 405 prices (five mantissas times `10 ** -40` to `10 ** 40`) either sent as a decimal the facilitator reads and that is the same number, or refused; every method and kind it takes and the ones it refuses; `excludeHost` with ports, lists, IPv6, IDN and the 20-host cap. `registerResource`: the body without `extensions` byte for byte as before, `bazaarExtension()` sent as it came, and a round trip through a facilitator double that keeps `extensions` the way `RegisterResourceRequest` does and answers `hasInputSchema` and `method` by its rules; 16 KiB and 64 levels at their edges. All with a fetch double; nothing leaves the machine.

### Also in this release (merged after 2.100.0)

- Publishing: `publish.yml` runs only by hand (`workflow_dispatch` on `main`, with the version, which must equal `package.json`) and publishes by npm trusted publishing (OIDC) with provenance and no npm token; every run waits for the owner's approval in the `npm` environment, and a `v*` tag no longer publishes anything. `src/publish-workflow.test.ts` fails if the workflow reads secrets, gains another trigger, grants `id-token: write` outside the publishing job, or loses `environment: npm` or the `main` check.

### Fixed

- `OWSWalletAdapter` now calls `@open-wallet-standard/core` with its real API. It was written against a wallet object (`accounts`, `signMessage({ account, message })`, ...) that the library does not have: its functions take the wallet by name or id, the chain as CAIP-2, the passphrase and the vault path as positional arguments, and return the signature as hex without `0x`. No method worked against the published library; nothing in the repo tested it against the library.
- Measured on 1.4.2, and handled: `signTypedData` needs `EIP712Domain` and `primaryType` in the document, and hashes `EIP712Domain` in the order given (the adapter derives it in ethers' order). It refuses a decimal string above `2**128 - 1` and odd-length hex (the adapter sends decimal below `2**128`, even hex above, two's complement for large negatives). `signTransaction` returns only the signature over keccak256 of the bytes it gets (the adapter assembles the signed transaction with ethers, EIP-155 `v` included).
- Refused before signing, with `INVALID_AMOUNT`: an integer outside the range of its EIP-712 type. OWS 1.4.2 signs `2**256` as a uint256 as if it were `0`, and `256` as a uint8 as `0`. Refused with `INVALID_CONFIG`: whatever ethers would not encode (bad address checksum, bytes without `0x`, wrong `bytesN` length, a fixed array of the wrong length, an unknown domain key, a missing field).
- Also refused with `INVALID_CONFIG`, although ethers signs them:
  - typed data: an integer string with spaces; a bool that is not a boolean (`1`, `0`, `"true"`, `"false"`; ethers signs `"false"` as true); `uint` / `int` without a width; a `primaryType` that is not the root struct (ethers ignores `primaryType` and signs the root);
  - transaction objects, where `ethers.Wallet` signs them: a `type` given as `'0x2'`, `'2'` or a bigint; `to: ''`; `data: ''`; and any key that is not one ethers' `Transaction.from` reads, other than `from` and `hash`. The message names the key and, for `input` and `gas`, the ethers name (`data`, `gasLimit`).
- Checked after signing: every signature is recovered with ethers over the digest `EnvKeyAdapter` signs (`verifyMessage`, `verifyTypedData`, the signed transaction's sender), and one that does not recover to `getAddress()` is not returned (`PAYMENT_FAILED`).
- `signTransaction` also takes an `ethers.Transaction` or a transaction object with `from` (what ethers' `populateTransaction` returns), types 0 to 4 (EIP-4844 without the blob sidecar, EIP-7702 with its `authorizationList`). A sender that is this wallet, given as `from` or implied by an existing signature, is taken out; any other is refused before signing. A transaction without a `chainId` is signed pre-EIP-155, as `EnvKeyAdapter` signs it.
- The passphrase is held in a private field and scrubbed from error messages; errors no longer carry the library's original error object. A `passphrase` or `network` that is not a string is `INVALID_CONFIG`.

### Changed (for `OWSWalletAdapter` only)

- Constructor: `new OWSWalletAdapter(ows, { wallet, passphrase?, network?, vaultPath? })`, with `ows` the module (`import * as ows from '@open-wallet-standard/core'`). `passphrase` defaults to `OWS_PASSPHRASE`; `network` (default `'base'`) is the chain given to OWS when the typed data or transaction names none. The address is read from the vault when the adapter is created (the first `eip155:` account).
- New exported types: `OWSCore` (the four library functions the adapter calls, as 1.4.2 declares them), `OWSWalletAdapterOptions`, `OWSSignResult` and `OWSAccountInfo`.
- Peer dependency `@open-wallet-standard/core`: `^1.4.2` (was `^0.1.0 || ^1.0.0`; there never was a 0.1.0). The declarations of the four functions are the same since 1.0.0, but only 1.4.2 was measured. Still optional.

### Deprecated

- Deprecated: `OWSWallet` type and the single-object constructor (never worked with OWS 1.x). Both still compile, so code that imports them keeps building. At run time `new OWSWalletAdapter(wallet)` with a wallet object that has `accounts` throws `INVALID_CONFIG` without signing anything.
- To migrate, pass the module and the wallet instead of an object that wraps the library: `import * as ows from '@open-wallet-standard/core'`, then `new OWSWalletAdapter(ows, { wallet: '<name or id>', passphrase })`. The adapter does the rest (address, chain, signature format, transaction assembly).

### Tests and CI

- `src/adapters/ows.test.ts` (74 tests) signs through the real library, in a temporary vault, with an ephemeral key also given to `EnvKeyAdapter`, without network, and compares bytes:
  - messages;
  - EIP-3009 on the 17 EVM networks of the registry at three amounts;
  - typed data with uint256 up to `2**256 - 1` (`2**128` exactly included) and int256;
  - lifecycle orders with random 32-byte salts;
  - transactions of types 0 to 4, with and without `from`.

  It also pins the library's declarations of the four functions against `OWSCore`, the chain passed to the library, and the old form: a file shaped like an existing consumer (it imports `OWSWallet` and calls `new OWSWalletAdapter(bridge)`) type-checks against the SDK with the deprecation reported, and the call throws.
- `@open-wallet-standard/core` 1.4.2 is a devDependency, pinned. Where it cannot load (Windows, musl) the suite is skipped with the reason in its name; with `CI` set it fails. CI gets a step, `OWS native library loads`, that fails if the library does not load.

## [2.100.0] - 2026-09-26

### Added

- `stackKey` and `stackKeyHosts` (`StackKeyOptions`, exported) on everything that calls the facilitator. Clients: `FacilitatorClient` (so also the Express and Hono middlewares, which pass both to their client), `Erc8004Client`, `BazaarClient`, `EscrowClient` and `AdvancedEscrowClient`. Functions: `anchorEvidence`, `availableBackends`, `streamTrafficEvents` and `getFacilitatorReceipt`. The stack key is the per-service credential of a service run by Ultravioleta DAO, sent as `X-UVD-Stack-Key`. The facilitator exempts a key it recognises from its rate-limit policy (`429`) and changes nothing else; a facilitator that does not know the header ignores it.
- Where it goes: every call to the facilitator. `FacilitatorClient`: `/verify` and `/settle` (automatic retries included), `/accepts`, `/supported`, `/version`, `/health`, `/api/stats`, `/transactions`, `/blacklist`. `Erc8004Client`: every write and every facilitator read, never `resolveAgentUri`, which fetches the agent's own URI. `BazaarClient` and `EscrowClient`: every call. `AdvancedEscrowClient`: `/settle` (authorize, release, refund) and `/escrow/state`, never the RPC. `anchorEvidence` / `availableBackends`: `/dx402/anchor` and `/dx402/stats`. `streamTrafficEvents`: `/events`. `getFacilitatorReceipt`: `/receipts/:id`.
- The key only travels to a house facilitator, checked on the URL of every request: `https://facilitator.ultravioletadao.xyz`, or `https://` to a host in `stackKeyHosts`. That list ADDS to the house facilitator and cannot remove it; entries are hostnames, compared exactly and ignoring case. Plain `http://` is accepted only for `127.0.0.1` or `localhost` listed there (a local facilitator or a test double). A request to any other URL carries no header, whether the key came from the option or from the environment, and the SDK warns once per process with the scheme and host only (never the key, and never the rest of the URL, which can carry credentials). `EscrowClient`'s default base URL, `escrow.ultravioletadao.xyz`, is not the facilitator: it gets the key only if listed.
- The key does not follow redirects. A redirect (any `3xx`, or a browser's opaque redirect) answered to a request that carries it fails with `StackKeyRedirectError` (exported, with `status`), and the key is not sent again, not even by the automatic retries. Where the call reports failures as data it keeps doing so: `verify`/`settle` answer `isValid`/`success: false` with the error's message, `anchorEvidence` skips with `status` and `error`, `availableBackends` resolves to `[]`; the other calls throw it. Without a key, requests are exactly what they were.
- Default: `process.env.UVD_STACK_KEY`, read once when the client (or the function call) is set up. `stackKey: ''` sends none and does not read the environment. Without a key nothing changes: no header is sent, and no warning.
- A key that was read badly never breaks a payment. One leading BOM (U+FEFF), then spaces, tabs, CR and LF at both ends, are removed, and nothing else (the same rule as the Python SDK); a value that then does not match `^uvdsk_[A-Za-z0-9_-]{43,128}$` is not sent, and the SDK warns once per process without the value. A value no header can carry makes `fetch` throw before sending (Node's message includes the value), which would have failed every `/verify` and `/settle` of the client.
- The key is held outside the client object: `console.log`, `util.inspect` and `JSON.stringify` of a client never show it, and it is in no result, error or warning.
- Tests: `src/backend/stack-key.test.ts` (31), `src/backend/stack-key-functions.test.ts` (13) and `src/backend/stack-key-redirect.test.ts` (9), with fetch doubles that record each request exactly as passed and HTTP servers on 127.0.0.1. Nothing leaves the machine, including the calls addressed to the house facilitator. Each of 49 mutations that undoes one rule turns one of them red.

## [2.99.1] - 2026-09-24

### Fixed

- The atomic amount on non-EVM chains no longer goes through a float. The Solana/Fogo, NEAR, Algorand, Stellar and Sui providers computed it as `Math.floor(parseFloat(amount) * 10 ** decimals)`: `2.01 * 1e6` is `2009999.9999999998`, so `"2.01"` was signed as 2,009,999 atoms instead of 2,010,000. Of the 9,999 cent prices from 0.01 to 99.99, 151 came out one atom short at 6 decimals and 636 at Stellar's 7. Off EVM the facilitator compares the amount by equality, so each of those payments was rejected against an exact requirement. The EVM signing path already used `parseUnits` and is unchanged.
- One conversion for all of them, `toAtomicUnits(amount, decimals)` (`src/utils/amount.ts`, internal). The digit arithmetic is ethers' `parseUnits`, the same function the EVM path signs with. On top of it, the helper refuses with `INVALID_AMOUNT`: a sign, exponent notation, whitespace, a non-string, anything that is not a plain decimal, and a nonzero digit past the token's decimals. Such inputs used to be truncated or rounded, or produced `NaN`. Trailing zeros are accepted (`"1.0000000"` is 1,000,000 at 6 decimals). A number or an exponent-notation string passed as `amount` is now refused on these chains, as ethers' `parseUnits` already refuses it on EVM.
- XRPL: the amount went through `xrpToDrops`, and when that threw it fell back to `Math.round(parseFloat(amount) * 1e6)`, so an amount with a nonzero seventh decimal or no numeric value at all was signed rounded instead of refused. It now goes through `toAtomicUnits` like the other chains, which also refuses the exponent-notation and negative amounts `xrpToDrops` accepted.
- Seller side: `buildPaymentRequirements` and `generatePaymentOptions` built the price the same way, on every chain including EVM: `"2.01"` asked for `2009999`, and an 18-decimal token priced at 1000 or more came out in exponent notation (`"1e+21"`). Both now return the exact atomic amount. An amount that is malformed, or that a listed token cannot hold exactly, throws instead of being truncated.
- Tests read the amount back from the bytes each provider builds (the Solana TransferChecked `u64`, the NEAR `ft_transfer` arguments, the Algorand ASA transfer, the Stellar `transfer` `i128`, the Sui `SplitCoins` `u64`, the XRPL `Amount`) for every cent price from 0.01 to 99.99, and the helper alone for every one from 0.01 to 9,999.99. Returning any of these sites to the float conversion fails them. EVM tests and fixtures are untouched.

## [2.99.0] - 2026-09-23

- Escrow on Arc. `ESCROW_CONTRACTS` gains `5042` (Arc) and `5042002` (Arc Testnet) on the x402r canonical escrow: AuthCaptureEscrow `0xBdEA0D1bcC5966192B070Fdf62aB4EF5b4420cff`, token collector (ERC3009PaymentCollector) `0x0E3dF9510de65469C4518D7843919c0b8C7A7757`, ProtocolFeeConfig `0xBe2d24614F339a1eB103A399F93AA2a39Ca815Bc`, RefundRequestFactory `0xe971C674fD5c3462023f3F891dF6289DFbC9CEFC`, USDC read from the chain registry, and operator `0x0258472A1410Ac3Ad720f1BC83f22B3c0af1Fd9D`, the `computeAddress` result of PaymentOperatorFactory v1.0.2 `0xc24153B7ED8DC03e551F29DDEeA5CadFe57e2716`. `USDC_DOMAIN_NAME` gains both networks (`USDC`, from the chain registry).
- Operator generation per chain: `ESCROW_OPERATOR_GENERATION` and `getEscrowOperatorGeneration()` name the operator ABI of every registered chain (`'v1'` `OPERATOR_ABI`, `'v2'` `OPERATOR_ABI_CREATE3`, `'v3'` `OPERATOR_ABI_V3`; `'v1'` for an unlisted chain). They replace the module-private CREATE3 chain set. Arc and Arc Testnet are `'v3'`.
- `OPERATOR_ABI_V3`: `capture`, `void`, `refund`, `FEE_RECEIVER` and the five `*_PRE_ACTION_CONDITION` getters, each selector checked against the factory bytecode recorded on Arc. On a v3 chain, `AdvancedEscrowClient.release` sends `capture(paymentInfo, amount, 0x)`. `refundInEscrow` sends `void(paymentInfo, 0x)`, which takes no amount and returns the whole `capturableAmount`, so the client reads that amount on-chain (`getHash` + `paymentState`) and sends only when the requested amount equals it; otherwise it sends nothing and returns `errorCode` `ESCROW_VOID_AMOUNT_MISMATCH`, or `ESCROW_NOTHING_TO_VOID` when the amount is 0. To return part of an escrow, `release` the part the receiver keeps and `refundInEscrow` the rest. `refundPostEscrow` sends `refund(paymentInfo, amount, tokenCollector, collectorData)`, the same arguments. A v3 call to an operator with no code returns `ESCROW_OPERATOR_NOT_DEPLOYED` and sends nothing; `charge` returns `ESCROW_UNSUPPORTED_ON_GENERATION` without signing or sending.
- `VERIFIED_USDC_DOMAINS` (root export): the USDC EIP-712 domains this SDK checked against the token's own `DOMAIN_SEPARATOR()`, today Arc and Arc Testnet (`USDC` / `2`, read from the chain registry). `buildEscrowPreAuth` refuses with `INVALID_CONFIG`, before signing, a config whose `usdc_domain_name` / `usdc_domain_version` differ from the verified pair for its chain. A chain outside the table is signed exactly as before.
- Arc pre-auth vector in its own file, `src/escrow-preauth.arc-vector.json`: the Python SDK's Arc pre-auth case, key for key. Its nonce is the `AuthCaptureEscrow.getHash` answer read on chain 5042, its USDC domain is the token's own `name()` / `version()`, and the Python SDK builds the same header from the same inputs, signature included. Derived by `scripts/derive-arc-escrow-preauth-vector.mjs`. The shared `src/escrow-preauth.vectors.json` is unchanged, and a test now pins its sha256 so that it stays byte-identical to its mirrored copies.
- Measurements: `src/fixtures/arc-escrow-d.rpc.json`, recorded from the public Arc RPCs by `scripts/record-arc-escrow-d.mjs` (blocks 22439550 on Arc, 63685410 on Arc Testnet): factory bytecode, `computeAddress`, the factory's `ESCROW()` / `PROTOCOL_FEE_CONFIG()`, the collector's `authCaptureEscrow()`, code at every address, USDC `name()` / `version()` / `DOMAIN_SEPARATOR()`, `getHash` and `paymentState`.
- No other network changed. `src/backend/escrow-operator-snapshot.test.ts` pins, as 2.98.0 produced them, the calldata of `release`, `refundInEscrow`, `charge` and `refundPostEscrow` in both signer modes and the `authorize` body on Base and SKALE Base, plus the registry entries, operator ABIs and USDC domain names of every chain.

## [2.98.0] - 2026-09-23

- ERC-8004 on Arc. `arc` and `arc-testnet` are now `Erc8004Network`s, and `ERC8004_CONTRACTS` carries the canonical registries for both: identity, reputation and validation. On `arc` these are `0x8004A169…a432`, `0x8004BAa1…9b63` and `0x8004Cc84…AB58`; on `arc-testnet`, `0x8004A818…BD9e`, `0x8004B663…8713` and `0x8004Cb1B…4272`. These are the addresses the facilitator names in `ARC_MAINNET_CONTRACTS` / `ARC_TESTNET_CONTRACTS`. Each was read on-chain on 2026-09-23: an EIP-1967 proxy with the same implementation as Base / Base Sepolia, and `getVersion()` = 2.0.0.
- `arc` joins `RELAYED_FEEDBACK_NETWORKS`, so `supportsRelayedFeedback('arc')` is `true`. Its v4 `FeedbackDelegate` is `0x955Cc9fB9aB95FC0821ae74197D273dde5dA84f1` (facilitator 2.38.0+), and the rating is recorded under the rater's address. `arc-testnet` stays out: the facilitator serves ERC-8004 reads there, but `POST /feedback/evm/prepare` answers 400 because no delegate is deployed.
- No other network changed. `src/erc8004-arc.test.ts` pins the three exported lists as 2.97.0 built them: the 2.97.0 table entries must stay byte-identical, the only additions to the table are `arc` / `arc-testnet`, the only addition to the relayed rail is `arc`, and the Solana rail is untouched.
- Docs: the README's ERC-8004 network list is 23 (21 EVM + 2 Solana). It had also been missing `scroll`, and it named Base `base-mainnet`, a spelling the facilitator rejects. `docs/networks/arc.md` gains an ERC-8004 section with the measurements.

## [2.97.0] - 2026-09-23

- One purchase binding per payment: every `/verify` and `/settle` call now carries an `Idempotency-Key`, the same one for both calls of a payment and for every retry. `verifyAndSettle` and the Express/Hono middlewares create one per payment; `verify`/`settle`/`verifyAndSettle` accept `{ idempotencyKey }` and report the key they sent. New `createIdempotencyKey()` (random, never derived from the X-PAYMENT).
- Facilitators with durable receipts return an admitted payment's original answer only to the binding that admitted it. The SDK now reads their refusals as data instead of a `500`: `authorization_already_settled` and `receipt_request_conflict` (`/settle` 409, `/verify` `isValid: false`) are not retryable, and `authorization_in_flight` is `retryable` to learn the verdict. New `AUTHORIZATION_ALREADY_SETTLED`, `AUTHORIZATION_IN_FLIGHT`, `RECEIPT_REQUEST_CONFLICT`, `isAuthorizationAlreadyUsed`, `isAuthorizationInFlight`, `buildPaymentConflictResponse`.
- `SettleResponse.replayed` reports `Idempotent-Replayed: true`. A replay reached with a fresh key and no purchase context (older facilitators replay to any resend) is answered as `authorization_already_settled` / `authorization_in_flight`, without the success fields a caller could deliver on. A replay bound by the caller's key or the buyer's `X-UVD-Purchase` is kept. A `2xx` body `error` (e.g. `settlement_in_progress`) is now `errorCode`.
- Express and Hono middlewares: an X-PAYMENT already used is answered `409` (or `503` + `Retry-After` while in flight) and the handler does not run, never `402` or `500`; `PAYMENT-RESPONSE` is added to an existing `Access-Control-Expose-Headers` and `no-store` to an existing `Cache-Control` instead of replacing them (`mergePaymentResponseHeaders`, `mergeHeaderList`); in `'manual'` mode a `settle()` after the handler answered no longer sets headers on the sent response (Express threw `ERR_HTTP_HEADERS_SENT` and `settle()` rejected). The merchant's key is not propagated to the buyer.
- Facilitators and networks without receipts: responses are read exactly as before (tests with facilitator doubles). They receive the new header; the facilitator's own settle cache only matches a retry of the same payment's settle.
- Docs: EURC on Arc mainnet is confirmed with funded payments through the public facilitator (x402 v1 and v2, 2026-09-22, hashes in `docs/networks/arc.md`); Arc testnet funded acceptance stays pending. The README network table listed Arc and Arc Testnet as USDC-only since 2.94.0 added EURC: fixed, and `src/readme-eurc-table.test.ts` now pins the table's EURC column to the registry in both directions. No runtime change.

## [2.96.0] - 2026-09-17

- Add portable signed facilitator receipts for Arc exact USDC/EURC and Hedera USDC, including both mainnet and testnet.
- Bind receipts to purchase and authorization; preserve payment state independently of the merchant HTTP result.
- Persist and resume the original authorization, expose private receipt lookup, and verify Ed25519 provenance with trusted issuer keys.
- Document recovery limits, merchant propagation and the pending live EURC acceptance.


## 2.95.0 — 2026-09-17

Hedera mainnet/testnet payment policy is native USDC only. HBAR and custom token offers are rejected before signing; HBAR remains the sponsor fee currency.

Migration: replace HBAR requirements with the network-specific USDC token and six-decimal atomic amounts. There is no automatic currency conversion. Historical transaction evidence is retained. Arc USDC/EURC support is unchanged.


## 2.94.0 — 2026-09-17

- Register EURC for Arc mainnet/testnet with six-decimal euro units and EIP-712 EURC/2.
- Add signature/domain isolation tests and explicit atomic merchant examples.
- Mark EURC as non-USD; live funded EURC payments remain pending by operator decision.


All notable changes to `uvd-x402-sdk` are documented here, starting at v2.47.0.
For earlier versions see the git history (each release commit carries its
version in the subject, e.g. `feat(stats): ... (v2.46.0)`).

## [2.92.0] - 2026-09-16

- Add Arc mainnet (`arc`, `eip155:5042`) and testnet (`arc-testnet`, `eip155:5042002`) to the enabled chain registry, wallet selection, signing and v1/v2 payment requirements.
- USDC payments use `0x3600000000000000000000000000000000000000`, 6 decimals, and EIP-712 domain `USDC` / `2`. Native USDC gas retains 18 decimals on the same balance.
- Run the Arc payment/signing tests for both networks, including the 18-versus-6 decimal regression. Add [Arc integration examples](docs/networks/arc.md).
- 27 enabled networks, including 17 EVM networks. BSC remains disabled. Arc covers direct USDC `exact` EOA payments.

## [2.91.0] - 2026-09-13

**La autorización EIP-3009 vive 300 s en todas las redes, y ahora se puede
cambiar.** Hasta 2.90.0 la ventana (`validBefore = now + N`) era 300 s en Base y
**60 s en las otras once redes EVM**, escrita dos veces y sin forma de
sobreescribirla. Un vendedor que liquida async (verificar → entregar → liquidar)
tenía que cerrar el `settle` en esos 60 s, menos los 6 s de gracia del
facilitador, o la autorización expiraba sola y el vendedor revocaba un acceso
que sí se pagó. Es el flujo de MeshRelay Turnstile. Issue #2.

### Changed

- **Default de 300 s en todas las redes EVM** (antes 300 en Base, 60 en el
  resto). 300 no es a ojo, y tampoco es algo que el facilitador publique como
  suyo: su `/supported` no trae ningún timeout. Es el timeout que anuncia por
  default el lado **vendedor de este mismo SDK**
  (`DEFAULT_PAYMENT_TIMEOUT_SECONDS`, `src/backend/index.ts:1520`), así que
  comprador y vendedor de `uvd-x402-sdk` coinciden sin configurar nada. Es lo
  que anuncia MeshRelay Turnstile, el vendedor async que destapó el problema
  (`turnstile/payments.js:121` y `:357`, meshrelay `d4015a2`). Y es el fallback
  que el catálogo del facilitador le pone a una entrada que omite el campo
  (`DEFAULT_MAX_TIMEOUT_SECS`, x402-rs `src/discovery_price.rs:143`, `d8a3360`).
  El facilitador solo rechaza ventanas **cortas**: `assert_time` (x402-rs
  `src/chain/evm.rs:1782-1810`) exige `valid_before >= now + 6 s`, en verify y
  en settle, y no pone techo. Por eso ampliar la ventana no hace que un pago que
  antes pasaba ahora falle. Base no cambia.
- **`X402Client.fetch()` firma la ventana que declara el vendedor.** Si el 402
  trae `maxTimeoutSeconds`, la ventana es ese valor acotado a `[1, 3600]`; si no
  lo trae, la del cliente (default 300). Antes el comprador ignoraba el campo, y
  un vendedor que anunciara más de 300 recibía una firma que vencía antes de su
  propio `settle`.
- **Una config inválida se rechaza al construir el cliente**, no en el primer
  pago: `new X402Client({ validitySeconds: -300 })` lanza `INVALID_CONFIG`.

### Added

- **`validitySeconds`** en `PaymentInfo` (por pago) y en `X402ClientConfig`
  (default del cliente). Precedencia: el pago, después el cliente, después 300.
  Un valor que no es un entero positivo se rechaza con `INVALID_CONFIG` **antes**
  de firmar, en vez de caer en silencio al default.
- **Techo de 3600 s (`MAX_VALIDITY_SECONDS`)**, que es el default del SDK Python
  y lo más largo que firma hoy cualquier SDK de la casa. Existe porque
  `PaymentInfo` tiene la forma de un 402 parseado: quien le pase la respuesta del
  vendedor tal cual a `createPayment()` estaría dejando que **el vendedor** elija
  cuánto vive la autorización del pagador. Una ventana de un año es un derecho de
  cobro en pie: el comprador la da por vencida y se liquida meses después.
  El facilitador no pone techo —solo rechaza ventanas cortas—, y por eso lo pone
  el SDK del pagador.
- **`X402PaymentOffer.maxTimeoutSeconds`**: `parse402` mapea el campo del 402 al
  tipo (antes solo quedaba dentro de `raw`). Un valor que no es un número finito
  cuenta como no declarado: la oferta sigue siendo legible y aplica la ventana
  del cliente.
- **Sección «Validity window» en el README**, con los tres lugares de donde sale
  la ventana y la precedencia.
- **`DEFAULT_VALIDITY_SECONDS`**, **`MAX_VALIDITY_SECONDS`**,
  **`resolveValiditySeconds()`** y **`clampValiditySeconds()`** exportados
  (`src/utils/validity.ts`): una sola definición que leen los dos caminos de
  firma, `X402Client.createPayment()` y `EVMProvider.signPayment()`. Un test
  verifica que los dos firman la misma ventana, red por red.

### Notes

- El SDK Python sigue con `valid_duration = 3600`. Los dos SDK ya son
  configurables; el default de TypeScript es el que anuncia el lado vendedor de
  este mismo SDK. El lado **vendedor** de Python anuncia 60 por default, y
  execution-market lo sobreescribe a mano: es una fila aparte para
  `uvd-x402-sdk-python`.

## [2.90.0] - 2026-09-11

**El primer clic en "Pagar" ya abre la billetera.** `usePayment().pay()` era un
`useCallback` cerrado sobre el `isConnected` del render que lo creó: un handler
que hacía `await connect()` y enseguida `pay()` usaba el `pay` de antes de que
existiera la billetera, tiraba "Wallet not connected", y solo el segundo clic,
ya re-renderizado, firmaba. Medido con Rabby en un consumidor real.

### Fixed

- **`usePayment().pay()`** pregunta `client.getState().connected` en el momento
  de pagar. El cliente es la fuente de verdad; el estado del contexto es una
  foto del render anterior.

### Docs

- **`docs/fricciones-al-montar-un-cobro.md`**: doce fricciones medidas al montar
  un cobro completo con este SDK (gateway en Lambda + panel React), con lo que
  cambiaría en cada una y lo que sí funcionó a la primera. Entre ellas: `pay()`
  manda dos headers (`X-PAYMENT` y `PAYMENT-SIGNATURE`) y un preflight sin
  `payment-signature` da "Failed to fetch" sin rastro; un rechazo del
  facilitador no deja log si el consumidor no lo escribe, y fuera de Base la
  firma vence en 60 s; desde 2.88 Solana entra por `import()` dinámico y hay que
  marcar `@solana/web3.js` y `@solana/spl-token` como `external` en esbuild.

## [2.89.0] - 2026-09-10

**La decisión de comprar se toma contra la oferta en la mano, no contra el
catálogo.** Un listado es lo que alguien dijo de su propio precio; el `402` que
vuelve del request es la oferta, y pueden diferir legítimamente. Así que ahora la
decisión se evalúa contra **la oferta concreta**, siempre, antes de firmar. Es el
mismo contrato que el facilitador fijó en Rust (`x402-reqwest`, release 2.25.0),
escrito una sola vez para que un comprador en cualquiera de los dos lenguajes
niegue los mismos pagos por las mismas causas nombradas.

**Nada cambia para quien no escribe una política.** `X402Client` sin `policy`
sostiene `PurchasePolicy.permissive()`, porque este SDK no tenía presupuesto antes
de esta versión y encenderlo en silencio rechazaría pagos que los consumidores
hacen hoy. La asimetría es a propósito: quien se sienta a **escribir** una política
se lleva el default seguro.

### Added

- **`PurchasePolicy`** (`src/policy.ts`) — los cinco campos del contrato:

  | campo | tipo | significado |
  |---|---|---|
  | `perPayment(asset, amount)` | `bigint`, unidades atómicas | máximo de UN pago en ese activo |
  | `cumulative(asset, amount)` | `bigint`, unidades atómicas | máximo total mientras viva la política |
  | `spent(asset)` | `bigint` | lo ya registrado; **solo lo mueve `recordSpend`** |
  | `onlyPay([...])` | direcciones | destinatarios permitidos, canonicalizados **por familia** |
  | `allowUnlistedAssets()` | booleano, **false por defecto** | si se puede pagar un activo sin techo declarado |

  ```ts
  import { X402Client, PurchasePolicy } from 'uvd-x402-sdk';

  const USDC_BASE = { network: 'base', address: '0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913' };
  const policy = PurchasePolicy.create()      // create() DENIEGA lo que no presupuestaste
    .perPayment(USDC_BASE, 50_000n)           // 0.05 USDC
    .cumulative(USDC_BASE, 1_000_000n)        // 1 USDC en total
    .onlyPay(['0xe4dc963c56979E0260fc146b87eE24F18220e545']);

  const client = new X402Client({ defaultChain: 'base', policy });

  const res = await client.fetch('https://api.example.com/data', {
    onPaid: (a) => client.policy.recordSpend(a.asset, a.amount),  // evaluar NO gasta
  });
  ```

- **Orden de evaluación fijo, y es parte del contrato**, porque la PRIMERA causa que
  falla es la que se reporta y quien llama ramifica sobre ella:

  `no-readable-offer` → `offer-expired` → `recipient-not-permitted` →
  `asset-not-budgeted` → `per-payment-limit` → `cumulative-limit`

  Los seis son un vocabulario **cerrado** en kebab (`PolicyRefusalCode`), tipado
  como unión literal, para ramificar sin parsear inglés. No hay `other`: una negativa
  que quien llama no puede interpretar es una negativa que va a tapar. Cada una lleva
  los números que la causaron (`requested`, `allowed`, `spent`, `wouldTotal`, `asset`,
  `payTo`, `validUntil`, `now`, `offered[]`).

- **`PolicyRefusedError`** — extiende `X402Error` con código `POLICY_REFUSED`, así
  que un consumidor que ya atrapa `X402Error` sigue atrapándolo; la causa tipada está
  en `err.refusal` y su código estable en `err.refusal.code`.

- **Vigencia de oferta: `offerValidUntil(extensions)`** lee
  `extensions["offer-receipt/1"].info.validUntil` en segundos Unix, y
  **`OFFER_VALIDITY_EXTENSION`** es esa clave, definida una sola vez. La versión va
  EN la clave porque el transporte de offer-and-receipt todavía puede cambiar, y un
  valor leído de una clave sin versión no podría compararse con nada después. Una
  clave que no reconocemos se ignora: eso significa "sin vencimiento declarado", que
  es distinto de "venció".

- **`decideOnChallenge(policy, challenge, offer, { now })`** — los seis pasos, en un
  solo lugar, **sin stack de red**. Toma el desafío COMPLETO a propósito: pasar las
  ofertas solas es exactamente lo que tiró el `validUntil` del vendedor al piso en
  Rust durante un commit entero con todos los tests en verde, y una firma que toma
  las partes invita a repetirlo. Una decisión que solo se puede ejercer manejando un
  cliente HTTP real es una decisión que nadie testea.

- **`X402FetchOptions.advertised`** — lo que decía el catálogo, para que la
  divergencia se reporte en `approval.versusQuote` (`not-compared` | `matches` |
  `amount-differs` | `different-asset`). **Nunca decide nada.**

- **`X402FetchOptions.onPaid`** — se llama cuando el reintento volvió con algo que no
  es otro `402`, o sea cuando el vendedor aceptó el pago. Es el lugar donde quien
  llama hace `recordSpend`. Nada es automático acá: **evaluar no gasta**.

### Changed

- **`accepts` es una LISTA, y una entrada ilegible ya no hunde la lista.** Un vendedor
  que ofrecía algo pagable **al lado de** un esquema que este build no implementa
  quedaba sin ofertas usables, y quien compraba nunca se enteraba de que había una
  oferta perfectamente pagable ahí mismo. Ahora las legibles se conservan y las otras
  se cuentan **por nombre de esquema**, así que la negativa dice qué ofreció el
  vendedor:

  ```
  no offer in this challenge is one this build can pay; offered: ["batch-settlement","agent-pay"]
  ```

  Descubrir el servicio sigue funcionando aunque comprarlo automáticamente no.

- **Tres hechos que antes eran un solo error.** `client.fetch()` ahora distingue "el
  vendedor no mandó ofertas" (sigue siendo `NO_ACCEPTABLE_PAYMENT`, sin cambio) de
  "mandó ofertas que no sabemos leer" (`POLICY_REFUSED` / `no-readable-offer`, con los
  nombres de esquema) y de "mandó ofertas pagables". El primer mensaje era justo el
  que manda a alguien a buscar un bug en su propio código.

- **`maxAmount` queda intacto** y sigue corriendo **antes** de la política: quien puso
  un techo y ninguna política conserva exactamente el comportamiento que tenía.

- **El `scheme` de la oferta ahora decide, y antes no decidía nada.** `parse402` solo
  exigía monto, payee y red, así que una oferta **bien formada** pidiendo
  `batch-settlement` se leía como pagable y después se **firmaba como `exact`**: un
  pago ofrecido al vendedor bajo un esquema que nunca pidió. Ahora hay dos conjuntos,
  y son dos preguntas distintas:

  - **`KNOWN_SCHEMES`** — el vocabulario compartido con los otros dos SDK: `exact`,
    `upto`, `escrow`, `commerce`, `fhe-transfer`. Los mismos cinco del enum cerrado
    `Scheme` de `x402-rs` y de `KNOWN_SCHEMES` en Python. Un esquema fuera de esos
    cinco no lo sabe nombrar ninguna implementación del stack.
  - **`CLIENT_PAYABLE_SCHEMES`** — de esos, los que **este** camino de comprador
    puede firmar: `exact`, y nada más, porque el constructor de payload estampa
    `scheme: 'exact'` en todo lo que produce. `escrow` y `commerce` están del lado
    **vendedor**; `upto` y `fhe-transfer` no están.

  **Reconocer un esquema no es poder pagarlo**, y colapsar los dos conjuntos en uno
  reabre el agujero exacto: con los cinco como pagables, una oferta `escrow` bien
  formada se vuelve a firmar como `exact`. Las dos situaciones terminan igual para
  quien llama — la entrada queda afuera y se cuenta por su nombre de esquema — y
  `no-readable-offer` dice "no offer in this challenge is one this build **can
  pay**", que es el marco de las dos.

- **BREAKING (comprador): un `accepts` sin `scheme` ahora es ilegible, no `exact`.**
  Rust exige el campo, así que allá un desafío sin él no deserializa; un comprador
  que adivinara `exact` firmaría bajo un esquema que el vendedor nunca nombró — el
  mismo agujero que firmar uno nombrado que no podemos presentar, pero sin la
  evidencia. Se cuenta (`unreadableCount`) sin nombre, porque no tiene ninguno que
  reportar.

  Es **asimétrico a propósito** con el lado vendedor de este mismo SDK, donde un
  `scheme` ausente se lee como `exact` (`src/backend/index.ts`: "'exact' is the
  default, not an override"). Un vendedor es indulgente con lo que acepta; un
  comprador es estricto con lo que firma. Todos los fixtures de la suite declaran
  `scheme`, así que nada acá se rompió — pero un vendedor real que lo omita se vuelve
  impagable por este camino, y eso es observable.

- **La política ya no puede aprobar un activo y firmar otro.** `evaluate()` juzga el
  `asset` de la oferta, pero `createPayment()` firma el token al que resuelve
  `tokenType` en esa cadena, y lee el precio con **los decimales de ese** token. Con
  USDC en los dos lados coinciden, que es por lo que nunca se vio. No tienen por qué:
  un vendedor cotizando en otro token daba aprobación sobre el activo A y firma sobre
  el activo B, y quien llamaba creía tener un presupuesto que nunca se aplicó.

  Ahora una oferta que nombra un activo distinto al de `tokenType` se **rechaza**
  (`NO_ACCEPTABLE_PAYMENT`, con los dos addresses en el mensaje), en vez de
  re-apuntarse en silencio: con qué token pagar es decisión de quien llama, y
  adivinarlo del `402` del vendedor es cómo una wallet termina firmando por un token
  que nadie eligió. Corre **después** de la política, así que un activo no
  presupuestado sigue reportándose como `asset-not-budgeted`, que es la causa útil. La
  comparación es canonicalizada, así que un USDC en minúscula frente al registro en
  checksum no es un desalineo.

### Notas — las reglas que no se negocian

1. **Evaluar no gasta.** Firmar puede fallar y una liquidación puede rechazarse; un
   límite que contara intentos dejaría a quien llama sin dinero que nunca gastó.
   `recordSpend` es una llamada aparte, después de que la liquidación resolvió.
2. **La política no se ensancha desde dentro de una evaluación.** No hay método que
   suba un techo: todos los builders devuelven una política NUEVA y dejan la receptora
   igual de estricta. Un test lo fija.
3. **No se pide confirmación humana** si la política ya cubre la operación. Una
   divergencia respecto del listado **no es, por sí sola, una negativa**: si la oferta
   cuesta más que lo que decía el catálogo pero entra en una política que el operador
   ya autorizó, se paga. Parar a preguntar convertiría cada repricing ordinario en un
   alto, y un agente que se detiene ante el comercio normal es un agente que nadie
   puede dejar corriendo. **No hay gancho de confirmación en este camino.**
4. **Un activo distinto no es el mismo precio**: no se comparan números entre activos,
   y el mismo address en otra red es **otro** activo. Un presupuesto en USDC no era
   presupuesto para ningún otro token, y el firmante EVM lo hubiera firmado igual,
   porque toma el dominio EIP-712 del `extra` del propio vendedor y firma para un
   token y una red que nunca vio. Por eso `asset-not-budgeted` corre **antes** de los
   techos: a quien llama hay que decirle "presupuestá ese activo", no "subí un techo
   que no existe".
5. **El nombre de red no decide por su caja.** `'Base'` y `'base'` son una red
   escrita de dos formas, nunca dos redes: la clave del activo pliega la red a
   minúscula. Dejar la caja adentro falla cerrado (`asset-not-budgeted`, así que
   ningún pago sale mal) pero tropieza al operador con una mayúscula, y la negativa
   apuntaría al presupuesto en vez de al typo. La **dirección** conserva su trato por
   familia.
6. **La dirección se canonicaliza por familia, nunca con `toLowerCase()`.** Hex se
   pliega; base58 (Solana, XRPL) se compara **exacto**. Bajar una dirección base58 no
   produce la misma dirección escrita distinto, produce una cadena que no es una
   dirección: una lista blanca escrita con la grafía del vendedor no coincidiría nunca
   y todo pago legítimo a ese payee se rechazaría. Y en la dirección peligrosa, dos
   direcciones base58 distintas pueden plegarse a la misma minúscula, lo que dejaría
   entrar a una que nadie puso en la lista.
7. **`validUntil` ilegible = ausente, NUNCA cero.** "El vendedor dijo algo que no
   pudimos leer" no puede convertirse en "esta oferta venció en 1970". Un string, un
   float, un negativo o algo más grande que `MAX_SAFE_INTEGER`: todos ausentes.
8. **`validUntil === now` todavía vale**: es el último instante en que la oferta está
   en pie.
9. **Una copia gasta de la misma bolsa.** Un cliente se copia por request; si cada
   copia llevara su propio total, un límite acumulado no significaría nada.
10. **Estado corrupto reporta el TECHO, nunca cero.** Si algo dejó la bolsa en un valor
   que no es un bigint sano, `spent()` devuelve el límite acumulado: para el dinero, la
   dirección segura es negarse, nunca permitir.
11. **Aritmética en `bigint`, nunca `number`.** Las unidades atómicas de un token de 18
    decimales pasan `Number.MAX_SAFE_INTEGER` con 0.01 de token, y un techo comparado
    como float es un techo que redondea. Un monto que no se puede leer se compara como
    el valor más grande representable, así que falla todos los techos en vez de pasar
    como cero.

**Lo que esta versión NO trae** (y el facilitador tampoco, a propósito): verificación
de firma de `offer-receipt` — está el transporte y la vigencia, no la firma ni la
autoridad del firmante, que necesita un modelo de identidad del vendedor que todavía
no existe —, vinculación por input, y contabilidad de `upto`.

Requiere facilitador 2.25.0+ para que el vendedor declare vigencia; sin eso, una
oferta sin `validUntil` simplemente no tiene vencimiento declarado y todo lo demás de
la política funciona igual.

## [2.88.0] - 2026-09-07

**La autoría real de una calificación en Solana: el rater firma, el facilitador
paga.** `submitFeedback()` escribe la calificación con la llave del
**facilitador** en la cuenta 0 — que el programa declara
`[signer, writable] client (feedback author)` —, así que la cadena registra al
facilitador como autor, y el facilitador es el único que puede revocarla. En EVM
eso se arregló con EIP-7702 y un `FeedbackDelegate`. En Solana no hace falta
nada de eso: una transacción lleva varias firmas de forma nativa, así que el
rater firma como `client` y el facilitador se queda de fee payer. El riel ya
está desplegado (facilitador v2.16.0, medido hoy en
`GET /api-docs/openapi.json`); lo que faltaba era el cliente.

### Added

- **`prepareSolanaFeedback()` / `submitSolanaFeedback()`** contra
  `POST /feedback/solana/prepare` y `/submit`. `prepare` no escribe nada y no
  cuesta nada: devuelve la transacción **sin firmar** (base64 del bincode) cuya
  cuenta `client` es el rater, más `feePayer`, `blockhash` y
  `lastValidBlockHeight`. El rater la firma con su llave ed25519 y `submit` la
  co-firma como fee payer y la manda.

  ```ts
  const prep = await erc8004.prepareSolanaFeedback({
    x402Version: 1,
    network: 'solana',
    feedback: { agentId: assetPubkey, rater: raterPubkey, value: 87, score: 95 },
  });
  const tx = Transaction.from(Buffer.from(prep.transaction!, 'base64'));
  tx.partialSign(raterKeypair);
  await erc8004.submitSolanaFeedback({
    x402Version: 1, network: 'solana', feedback: { /* lo mismo */ },
    transaction: tx.serialize({ requireAllSignatures: false }).toString('base64'),
  });
  ```

  Los parámetros de `feedback` **no son redundantes** en `submit`: el
  facilitador re-deriva el mensaje a partir de ellos y del blockhash que viaja
  en la transacción, y se niega a co-firmar cualquier cosa que no sea byte por
  byte la que él armó. Firmar blobs arbitrarios convertiría la llave del fee
  payer en un oráculo de firma público — un solo `system_program::transfer`
  vaciaría la wallet con la firma del facilitador encima.

- **`SOLANA_FEEDBACK_NETWORKS` / `supportsSolanaFeedback()`** — `solana` y
  `solana-devnet`, las dos que el facilitador sirve en vivo.

  **Es una lista propia, y `solana` NUNCA entra a `RELAYED_FEEDBACK_NETWORKS`.**
  Esa otra nombra las cadenas donde hay un `FeedbackDelegate` desplegado y
  verificado on-chain, y es la que arma la URL `/feedback/evm/prepare`: meter
  `solana` ahí manda la calificación a la ruta EVM —400— y además afirma un
  delegate que nunca se desplegó y que no falta. Un test nuevo fija que las dos
  listas no se tocan, y el que ya fijaba la lista de delegates
  (`relayed-feedback.test.ts`) sigue verde sin tocarlo.

- **`PrepareSolanaFeedbackRequest`**, **`PrepareSolanaFeedbackResponse`** y
  **`SubmitSolanaFeedbackRequest`** como tipos de wire.

### Notas

- **Poné `score`.** Es opcional en el wire y el ATOM Engine ignora un feedback
  sin score: la transacción sale bien, el registro queda en el agente, y la
  reputación se queda en cero (`had_impact=false`). No es retroactivo — omitilo
  solo si lo que querés es un registro que a propósito no puntúa.
- `prepare` entrega una ventana, no un permiso permanente: pasado
  `lastValidBlockHeight` la red descarta la transacción, no se escribe ni se
  cobra nada, y reenviar exige un `prepare` nuevo porque el blockhash que el
  rater firmó ya venció.
- `rater` es obligatorio y es una pubkey base58; una dirección `0x` se rechaza
  con 400. Es el punto entero del endpoint.

Requiere facilitador v2.16.0+.

## [2.87.0] - 2026-09-06

**El publisher puede firmar la orden de `release` en su propio browser.** La
2.86.0 dejó una sola forma de firmar — `buildLifecycleAuth`, con un adaptador
inyectado que inventa su propio nonce y su propio deadline —, y esa forma no
sirve para un browser: el publisher firma un documento que el backend ya armó y
devuelve una firma, nada más. Esta versión abre esa costura en dos y prueba que
las dos mitades producen **los mismos bytes**.

### Added

- **`lifecycleAuthFromSignature(typedData, signature, signer)` — la otra mitad.**
  Toma el documento que `buildLifecycleTypedData` devolvió, la firma que la
  wallet dio, y arma el bloque `{ signer, deadline, nonce, signature }` que va
  en `payload.lifecycleAuth`.

  `deadline` y `nonce` **no son parámetros**: se leen de `typedData.message`,
  que es el documento que realmente se hasheó. Tomarlos del llamador dejaría
  que el bloque declare un nonce que la firma nunca comprometió — un
  `bad_signature` que nadie ve, porque las dos mitades se ven bien por
  separado.

  La firma **no se recupera acá**. Los payers de este SDK incluyen cuentas
  delegadas ERC-7702 y wallets de contrato que validan por ERC-1271
  (`src/erc7702.ts:8`), cuyas firmas no hacen `ecrecover` a su dirección:
  `ethers.verifyTypedData` rechazaría justo las buenas. La recuperación —y el
  chequeo de rol que la acompaña— es del facilitador, contra la cadena.

  ```ts
  // backend
  const typedData = buildLifecycleTypedData({
    action: 'release', paymentInfo: pi, payer, amount, chainId: 8453,
  });                                  // deadline -> now + 600, nonce -> 32 bytes frescos
  res.json({ typedData });

  // browser (wagmi / viem)
  const signature = await walletClient.signTypedData({ ...typedData });

  // backend, de vuelta
  const lifecycleAuth = lifecycleAuthFromSignature(typedData, signature, payer);
  await client.releaseViaFacilitator(pi, amount, { lifecycleAuth });
  ```

- **`releaseViaFacilitator` / `refundViaFacilitator` aceptan `{ lifecycleAuth }`**
  ya firmado, como alternativa **excluyente** a `{ lifecycleSigner }`. El bloque
  viaja tal cual: nada se vuelve a derivar ni a "normalizar", porque cualquiera
  de las dos cosas cambiaría bytes que el browser ya comprometió.

  Pasar los dos juntos **lanza**. No es una preferencia que se resuelva por
  precedencia: significa que el llamador cree que van a viajar dos órdenes
  distintas, y solo una puede.

- **`LifecycleTypedData`** exportado como tipo. Es un tipo de **wire**: el
  backend lo arma, lo serializa a JSON y lo manda al browser.

### Changed

- **`buildLifecycleTypedData` es la superficie del browser, y ya no exige
  `deadline` ni `nonce`.** Omitidos, toma los mismos defaults que
  `buildLifecycleAuth` (`now + 600` y 32 bytes frescos), resueltos en **un solo
  lugar** para las dos entradas — así un backend no tiene que escribir su propio
  generador de nonces, que es exactamente el paso donde se reusa uno y el
  facilitador contesta `replayed`.

  Pasarlos explícitos sigue haciendo lo de siempre; el vector de paridad con
  Python los pasa y no se movió un byte.

### Notas para quien integre desde un browser

Tres cosas que el frontend tiene que respetar, o la orden no verifica:

1. El `paymentInfo`, el `payer` y el `amount` firmados tienen que ser **los que
   el backend envía**. Si se recalcula cualquiera de los tres antes del
   `/settle`, es `bad_signature`. Hay un test que lo fija
   (`src/backend/lifecycle-wiring.test.ts`, *an order signed for a DIFFERENT
   amount than the one sent does not recover*).
2. La orden vive **600 segundos**. Armar el documento en el momento de firmar,
   no al pintar la página.
3. Un nonce por orden, y `buildLifecycleTypedData` ya lo genera fresco.

`lifecycleDeadline` se ignora al lado de un `lifecycleAuth`: la orden ya trae
el deadline con el que se firmó, y chequear acá un reloj que no es el que firmó
solo agregaría un rechazo local a algo que el facilitador hoy acepta.

## [2.86.0] - 2026-09-06

**`release` and `refundInEscrow` can now be signed**, so moving money that is
already escrowed stops depending on who happens to be calling. This is the
TypeScript half of the parity with the Python SDK's
[0.78.0](https://github.com/UltravioletaDAO/uvd-x402-sdk-python/pull/12);
byte-for-byte, mirrored rather than reinvented.

### Added

- **`buildLifecycleAuth()` — the EIP-712 order the facilitator verifies.**
  Both lifecycle actions move funds that are ALREADY deposited, so neither
  carries an ERC-3009 signature: there is no transfer left to authorize. That
  left the other half of the question unanswered — *who is entitled to ask for
  the move* — and the de-facto answer was "whoever calls". On 2026-08-30 a
  third party probed exactly that: five calls with a fabricated `paymentInfo`,
  two of them mined, gas spent.

  ```ts
  const auth = await buildLifecycleAuth({
    action: 'release',            // or 'refundInEscrow'
    paymentInfo: pi,              // the SAME object that is sent
    payer: payerAddress,          // payload.payer, NOT inside paymentInfo
    amount: '1000000',            // the SAME as payload.amount
    chainId: 8453,
    wallet: signer,               // injected; the SDK reads no keys
  });
  ```

  The signer is **injected**, never fetched: `EnvKeyAdapter` server-side,
  `OWSWalletAdapter`, a KMS, or `wagmiLifecycleSigner(walletClient)` when the
  PAYER signs in their own browser with the same wallet they paid with and the
  marketplace only transports the block.

- **`releaseViaFacilitator` / `refundViaFacilitator` accept a third argument**,
  `{ lifecycleSigner, lifecycleDeadline }`. **Without it the request goes out
  byte-for-byte as before** — pinned whole in
  `src/backend/lifecycle-wiring.test.ts`, because every caller in production
  today passes no signer.

- **`wagmiLifecycleSigner()`** wraps a wagmi/viem wallet client. It exists
  because a lifecycle domain has **no `verifyingContract`**, so this SDK's
  payment `WalletClient` type — which requires one — cannot sign these orders.

- **`buildLifecycleTypedData()`**, `LIFECYCLE_ORDER_TYPES` and the constants,
  for callers that need the raw document.

### Accepted signers (the facilitator's rule, not this SDK's)

| action | who may sign |
|---|---|
| `release` | the payer; the operator owner (`FEE_RECIPIENT()`) |
| `refundInEscrow` | the receiver; the operator owner; the payer, but only once `authorizationExpiry` has passed |

The receiver may never `release` (self-payment is what escrow exists to stop)
and the payer may never refund early (that is the chargeback). Anything else is
`unauthorized_role`.

### The three traps, each a rejection the caller cannot see

1. **`salt` is `bytes32` on the wire and `uint256` in the signature.** The
   facilitator converts it with `U256::from_be_bytes` (`types.rs:288`). A bare
   hex string without `0x` read as decimal is a different digest and a mute
   `bad_signature` whose only symptom is that no order ever verifies.
2. **The signed `amount` is the amount SENT.** Signing `maxAmount` and
   submitting a partial never verifies — and the partial is the normal case of
   a stream, which emits one order and one nonce per delta.
3. **`deadline` has a 900 s ceiling.** The default signs `now + 600`: signing
   the full 900 lets a facilitator clock five seconds behind decide the verdict
   (`deadline_too_far`).

### Verified

- **Byte parity with Python**, pinned by `src/lifecycle-auth.vectors.json` and
  by phase 8 of the cross-language conformance run, where both runtimes sign
  the same four orders live and the signatures are compared byte to byte —
  and to the vector `lifecycle_auth.rs` fixes. `390 checks across 8 phases`.
- **Against the live facilitator** (`escrowLifecycleAuth: log`): an order
  signed by this SDK logged `verdict="ok" role=payer` at
  `2026-09-06T15:47:17.670Z`. No funds and no gas were involved — base-sepolia
  with a deliberately invalid `tokenCollector`, so the gate runs and logs and
  `validate_addresses` then kills the request before a transaction exists.

## [2.85.0] - 2026-09-05

**XRPL charged in XRP what the integrator wrote in dollars**, and the mainnet
travelled under a name the facilitator publishes nowhere. Both defects are the
ones the Python SDK closed in
[0.77.0](https://github.com/UltravioletaDAO/uvd-x402-sdk-python/pull/11); this
is the TypeScript half of that parity, mirrored rather than reinvented.

### Fixed

- **A price written in USD is refused on a chain that does not settle in
  dollars, instead of being billed in the native asset.**
  `buildPaymentRequirements({ amount: '10.00', chainName: 'xrpl' })` returned
  `maxAmountRequired: '10000000'` — measured — which on XRPL is **10 XRP**, not
  ten dollars.

  The bug is **unit, not scale**, which is why `decimals` never rescued it.
  Scaling a price by the token's decimals turns dollars into base units only
  when one whole unit IS one dollar; that holds for all 23 stablecoin networks
  and fails for a chain settling in its own floating asset. XRP genuinely has
  six decimals — and six decimals of XRP are still XRP.

  The contradiction lived inside this repo: `PaymentInfo.amount` was documented
  as USD while the SDK's own XRPL provider read the same field as whole XRP
  (`xrpToDrops`). The type and its only XRPL consumer disagreed about the unit,
  and the consumer won.

  `TokenConfig.usdPegged` (absent = pegged, so every other network is byte-for-
  byte unchanged) now marks native XRP as unpegged, and the SDK **refuses**
  rather than converting at a rate nobody agreed to. The message names the
  asset, states what the old code would have charged, and points at
  `GET /supported` — refusing without saying where to look only moves the dead
  end one layer up.

  `generatePaymentOptions()` **skips** the unpriceable pair instead of throwing:
  it builds the `accepts` of ONE 402 spanning MANY chains, so failing loudly
  there would cost the seller every chain that was fine. The loud path is
  `buildPaymentRequirements`, which names a single chain.

- **The XRPL mainnet is now `xrpl`, the only spelling the facilitator puts on
  the wire.** It was registered as `xrpl-mainnet`, which the facilitator accepts
  in its `FromStr` and nowhere else, under a comment calling that spelling
  *"right for a lookup and wrong for a wire format"*
  (`x402-rs/src/network.rs:189,251,719`). The SDK was emitting the lookup
  spelling.

  `xrpl-mainnet` **keeps working as an input alias** (new `CHAIN_ALIASES`,
  mirroring the Python SDK's `_NETWORK_ALIASES`) without becoming a second
  network: counts and listings stay at 25.

- **`chainToCAIP2()` no longer manufactures an identifier out of an alias.** It
  resolves through the registry first, so an alias answers with the canonical
  chain's id. Without this the new alias fell into the
  `${networkType}:${name}` fallback and produced `xrpl:xrpl-mainnet` — a string
  no facilitator accepts that nonetheless **passes the colon test every v2 guard
  in this SDK uses**. A fabricated id is worse than a missing one: the missing
  one is refused loudly, the fabricated one ships.

### Added

- **Phase 7 of the cross-language conformance run: the price.** Phases 1-6
  compare how the two SDKs *shape* a request and never once asked what either
  would *charge* — which is how both languages billed `$10.00` as 10 XRP with
  every check green. The run is now **367 checks across 7 phases** (was 347/6),
  and it is discriminating: with the guard removed it reports
  `ts=billed 10000000 py=refused`.

### Not changed, on purpose

- **XRPL still carries no CAIP-2 id, so a v2 body for it is refused rather than
  built.** The facilitator does publish `xrpl:0` / `xrpl:1`
  (`x402-rs/src/network.rs:613`), but the Python SDK deliberately withheld those
  ids and the conformance run compares the two SDKs' envelope decisions live —
  adding them here alone was measured as
  `FAIL ... ts=built py=refused`. XRPL travels on v1, where it now carries the
  correct name. Adding the ids is a coordinated, two-SDK change; see
  `docs/handoffs/2026-09-05-xrpl-cobro-y-nombre-de-red.md`.

## [2.84.0] - 2026-09-05

Three defects found by the first real client audit of this SDK before it picked
a rail (a limousine company integrating x402). All three are upstream-first:
the project reported them, the SDK fixes them, and only then does the project
consume the fix.

### Added

- **`buildUnavailableResponse()` — the no-verdict refusal, without a framework.**
  `verify` returns invalid for two different things: a payment that was
  REJECTED, and a facilitator that never reached a verdict (`retryable`).
  Answering `402` in the second case tells the buyer to sign a NEW
  authorization while the first one is still live and still spendable — **the
  buyer pays twice.** The correct answer is `503` + `Retry-After`, which asks
  for the SAME credential again.

  The SDK already got this right, but only inside two private functions, one
  per framework (`respondUnavailable` for Express, `honoUnavailable` for Hono).
  An integrator writing the handler by hand — Lambda, a Next route, Fastify, a
  bare `Response` — could reach neither, so they re-derived the rule, and
  re-derived it wrong. It is now public, framework-agnostic data, and **both
  built-in middlewares build their reply from it**, so the two can no longer
  drift apart.

  ```ts
  const verifyResult = await client.verify(payment, requirements);
  if (!verifyResult.isValid && verifyResult.retryable) {
    const r = buildUnavailableResponse('Payment verification unavailable', verifyResult);
    return { statusCode: r.status, headers: r.headers, body: JSON.stringify(r.body) };
  }
  ```

  Also exported: the `UnavailableResponse` and `UnavailableBody` types.

- **`X402Client.connect()` now routes SVM chains to the Phantom provider.**
  The registry declares Solana and Fogo as `networkType: 'svm'`, but `connect()`
  switched on `case 'solana'` — a value no chain has ever carried. The branch was
  dead, so Solana fell through to `default:` and the caller got
  `"Unknown network type for chain solana"`, not even that branch's own message.
  `NetworkType` lists **both** `'svm'` and `'solana'`, which is why the compiler
  never flagged it. The provider it should have reached, `SVMProvider`, with
  Phantom detection and gasless USDC transfers, was in the SDK the whole time.

  `disconnect()`, `getBalance()` and `createPayment()` route through the adapter
  too, so a connected SVM wallet is not a dead end. `@solana/web3.js` and
  `@solana/spl-token` stay OPTIONAL peer dependencies: the provider is imported
  lazily, only once an SVM chain is actually requested, so EVM-only consumers
  pay nothing.

- **`MAX_PROTOCOL_FEE_BPS`, `DEFAULT_MIN_FEE_BPS`, `DEFAULT_MAX_FEE_BPS`** are
  exported, and `buildPaymentInfo` accepts `minFeeBps` / `maxFeeBps` overrides.

### Fixed

- **The escrow fee bound had two sources that disagreed, and one of them could
  not open a deposit.** `escrow-preauth.ts` declares `OPERATOR_FEE_BPS = 1300`
  and refuses to sign a bound that cannot cover it; `AdvancedEscrowClient`
  hardcoded `maxFeeBps: 800`. That is not a cheaper fee — `PaymentOperator`
  compares `protocolFee + operatorFee` against the signed ceiling and reverts
  with `FeeBoundsIncompatible` **on the way in**, so against an operator
  charging 13% the escrow never opens and nobody is paid.

  There is now one source, and it is **derived rather than typed**:

  ```ts
  DEFAULT_MAX_FEE_BPS = OPERATOR_FEE_BPS + MAX_PROTOCOL_FEE_BPS  // 1300 + 500
  ```

  500 is `ProtocolFeeConfig.MAX_PROTOCOL_FEE_BPS`, the on-chain hard cap on the
  protocol's slice, read live on Base mainnet. Because the contract compares the
  SUM, that sum is the only bound guaranteed never to revert. `buildPaymentInfo`
  now also throws when an override cannot cover the operator fee — where the
  caller can still react, instead of on-chain after the payer signed.

  **This changes a signed value: `AdvancedEscrowClient`'s default `maxFeeBps`
  goes 800 → 1800.** `maxFeeBps` is a ceiling, so this widens what the payer
  accepts. It is the value this SDK already called canonical, and 800 could not
  transact at all against a 13% operator, but it is a money-path change and is
  called out here on purpose.

### Documented

- **The `operator` addresses in `ESCROW_CONTRACTS` are factories, not
  operators.** Measured 2026-09-05 on Base mainnet, Base Sepolia and Arbitrum:
  they answer `ESCROW()` and `operators(bytes32)` and revert on
  `FEE_CALCULATOR()`, `FEE_RECIPIENT()` and `release(...)` — the exact shape of
  `PaymentOperatorFactory`, which x402-rs `docs/X402R_MULTICHAIN_DEPLOYMENT.md`
  labels them as. A factory has no `release`/`charge`, so the direct on-chain
  paths cannot execute against these addresses as written. Resolve the real
  operator from the marketplace's escrow config and pass it via
  `options.contracts`. **Documented, not fixed** — changing how the operator is
  resolved is a money-path redesign, not a defect fix.

- **The protocol fee is 0 bps today.** Base mainnet `ProtocolFeeConfig`
  `calculator()` is the zero address and no change is queued, so
  `getProtocolFeeBps` returns 0. The operator fee remains per-instance and
  unknowable from the SDK: it is an immutable chosen from
  `OperatorConfig.feeCalculator` when the factory deploys an operator.

- **Ethereum L1's 960s escrow timeout is a product constraint**, not just a
  number: 960s against 90s for every L2. A buyer will not wait sixteen minutes
  in a browser, so human-facing checkouts should offer the L2s. Noted at the
  definition of `ESCROW_TIMEOUT_MS`, where the network is chosen.

## [2.83.0] - 2026-09-05

### Added

- **`generatePaymentOptions()` can offer more than one stablecoin per chain.**
  It emitted `chain.usdc` and nothing else, so a chain the registry knows two
  stablecoins for still produced exactly one option — measured against the
  published 2.81.0 build, `generatePaymentOptions([base], '5')` returned 1
  entry while `base.tokens` listed `['usdc', 'eurc']`. tumblrfi calls it from
  `tokens.ts` and `x402.ts` believing it is multi-token; it never was.

  ```ts
  // Dollars only — the default, and byte-for-byte what it did before.
  generatePaymentOptions([base], '5.00');

  // Dollars or euros, both genuinely accepted.
  generatePaymentOptions([base], '5.00', undefined, ['usdc', 'eurc']);
  ```

  **The new `tokens` parameter is opt-in, and that is a money decision.** The
  obvious fix — emit every token the registry knows — is a regression, not a
  fix: this array becomes the `accepts` of a `402`, so every entry is a
  currency the seller has publicly agreed to be paid in, at `amount` units of
  it. A seller who priced in dollars and silently started accepting `5` EURC
  would be selling at a 1:1 EUR/USD rate nobody agreed to. So the caller names
  the tokens it accepts, `amount` is read as units of each named token with no
  conversion between them, and the default stays `['usdc']`.

  Each token is priced in **its own** decimals rather than the chain's USDC
  decimals — the same distinction that matters on BSC, where USDC has 18.
  A named token a chain does not have is skipped rather than invented.

  Verified unchanged for existing callers: over the 25 x402-enabled chains the
  default still returns 25 options, all USDC.

## [2.82.0] - 2026-09-05

### Added

- **`X402Client.fetch()` — the buyer loop.** This client could sign a payment
  and never ask for one. The half that was missing is the one every consumer
  in the stack wrote by hand: probe the URL, read the `402`, pick an offer,
  sign, retry with the header. Python shipped it first (`client.fetch`); this
  is the TypeScript side of that parity.

  ```ts
  await client.connectWithPrivateKey(key, 'base');
  const res = await client.fetch('https://api.example.com/data', {
    maxAmount: '0.05',
  });
  ```

  **`maxAmount` is a hard ceiling, and that is the point.** Each hand-rolled
  copy of this loop invented its own answer to "how much is too much", and the
  cheapest answer to write is *none*. A `402` asking for more than the ceiling
  throws `PAYMENT_EXCEEDS_MAX` and signs nothing — the probe happened, the
  paid retry did not. Omitting `maxAmount` means paying whatever is asked,
  which is only safe for a resource you already trust.

  What the loop handles:

  - **Both `402` dialects.** v1 spells the price `maxAmountRequired` and names
    the chain `base`; v2 spells it `amount` and names it `eip155:8453`. A buyer
    that learned one dialect silently ignores half the offers. The non-spec
    shape, where a lone requirement sits at the top level with no `accepts`
    array, is read too.
  - **The version the resource asked for.** `x402Version: 'auto'` was the
    documented default and detected nothing — every header came out v1. The
    version is now read off the challenge and carried down through
    `PaymentInfo.x402Version`, so a v2 resource gets a v2 envelope. A v2 retry
    carries the payload under **both** `X-PAYMENT` and `PAYMENT-SIGNATURE`
    (identical base64), so the caller never has to guess which name the
    resource implemented.
  - **Decimals per chain when comparing offers.** BSC USDC has 18 decimals and
    everyone else's has 6. Reading every atomic price at 6 makes a BSC offer
    look 10^12 times cheaper than it is, and the "cheapest" offer is chosen
    wrong. Each offer is read at its own token's decimals and compared at a
    common scale with `BigInt`, so the comparison is exact rather than
    floating-point.
  - **Chain switching.** The chosen offer's chain is switched to before signing.
  - **Passthrough.** A non-`402` response — a first-try `200`, a `500`, a `404`
    — is returned untouched and unsigned. This pays only when payment is what
    was asked for.

  New: `X402FetchOptions` (with `select` to override the cheapest-offer
  default, and `fetchImpl` to inject a `fetch`), `X402PaymentOffer` (a
  normalised offer), the `PaymentExceedsMax` / `NoAcceptablePayment` error
  codes, and `PaymentInfo.x402Version`. All additive; no existing call changes
  shape.

## [2.81.0] - 2026-09-05

### Reconstructed

- `9a4c9f8` feat(react): NetworkPicker y PaymentMethodPicker, con entrypoint sin firma (2.81.0)
- `8d0d56a` docs(react): disenar un carrusel de pago compartido para todo el stack

## [2.80.0] - 2026-09-04

### Fixed

- **A `502 settlement_unconfirmed` is no longer retried — retrying it charged
  the buyer twice.** The facilitator now answers, when a settle is broadcast and
  no receipt ever arrives:

      502 {"error":"settlement_unconfirmed","transaction":"0x...",
           "paymentId":"0x...","retryable":false}

  The transaction MAY BE MINED. Retrying signs a **new** authorization with a
  **fresh nonce**, which the chain accepts as a second, perfectly valid payment
  for the same purchase — EIP-3009's `authorizationState` does not stop it,
  because the second authorization is genuinely new.

  The SDK was being reasonable: until now the only `502` on `/settle` was
  `upstream_rpc_unavailable`, which carries `Retry-After: 30` and where nothing
  was ever broadcast. Both are `502`. **The status cannot tell them apart, so
  this SDK now branches on the body.**

  Two places decided retries by status, and both are fixed:

  - `readFacilitatorError` — the source of the `retryable` flag that
    `failureFields` copies onto every response. From there it reached the
    Express and Hono middleware, which answered **503 + `Retry-After`**: a
    literal instruction to the buyer to send the payment again.
  - `Erc8004LookupError.retryable` — `POST /register` goes through the same EVM
    `send_transaction_from` as a settle, so a mint can come back unconfirmed
    too, and re-POSTing one that may already have landed is the sequence that
    minted five duplicate agents.

  An explicit `retryable: false` in a facilitator body now wins over the status.
  It only ever **downgrades**: a body claiming `retryable: true` on a `402` will
  not make this SDK resend a credential the facilitator genuinely refused.

  **The other `502` is untouched** — still retryable, still with its wait
  clamped to 15s, still answered as `503` + `Retry-After` by the middleware.

### Added

- **`transaction`, `paymentId` and `errorCode` on every facilitator failure.**
  An error that says "do not retry" and hands back nothing to look up rebuilds
  the same dead end one layer up. They now travel on `FacilitatorFailureFields`
  — so on `SettleResponse`, `VerifyResponse`, the gasless escrow calls and every
  ERC-8004 write — and as getters on `Erc8004LookupError`. The middleware
  repeats them in its `500`, **without** a `Retry-After`, because "stop" is the
  correct instruction when the transfer may be mining.

  The hash is passed through **verbatim**: Algorand prints base32 and Solana
  base58, and reformatting it makes it unpasteable in an explorer — which is the
  entire remedy on offer. `paymentId` is the same id a successful settle would
  have printed, so a payment later found confirmed reconciles cleanly.

- **Adopted from the Python SDK: any 5xx carrying a transaction hash is not
  retryable.** `uvd-x402-sdk` (PyPI) has had this as its anti-double-settle
  guard in `_is_retryable_settle_error` — *"a 5xx whose body already contains a
  transaction hash is NOT retryable"* — while this SDK had only the status to go
  on. It is the general form of the rule above: a hash in a **failure** body
  means the facilitator got as far as broadcasting, whatever it called the
  error, so it holds for codes that do not exist yet.

  It is kept **alongside** the named code and the explicit flag rather than
  replacing them — a facilitator that answers `retryable: false` with no hash
  must still be obeyed — giving three independent reasons to stop.

  The error path also now reads all five spellings the facilitator uses for a
  hash (`transaction`, `transaction.hash`, `txHash`, `tx_hash`,
  `transaction_hash`), matching what `settle()` already did on the success path.

- **`SETTLEMENT_UNCONFIRMED`, `isSettlementUnconfirmed()` and
  `parseFacilitatorErrorBody()`**, exported from the package root.

  ```typescript
  if (!result.success && isSettlementUnconfirmed(result)) {
    await reconcileOnChain(result.transaction);   // never re-send
  }
  ```

  Shapes pinned from x402-rs `SettlementUnconfirmedResponse` (`src/types.rs`),
  built in the `IntoResponse` of `FacilitatorLocalError` (`src/handlers.rs`).

## [2.79.0] - 2026-09-04

### Fixed

- **The top-level `x402Version` now names the ENVELOPE, not the payer.**
  `buildVerifyRequest` / `buildSettleRequest` copied
  `paymentHeader.x402Version` into the top level of the **v1** envelope, so a
  buyer who declared `2` -- legal, and what this SDK's own 402 invites as soon
  as it advertises CAIP-2 -- produced a body saying `2` around a
  `paymentRequirements`, which is the v1 shape.

  It was served correctly then and still is: the facilitator's envelope enum is
  untagged and matches on shape. But the facilitator already reads that marker
  for one thing -- picking the hint in its `400`:

  > `This body declares \`x402Version: 2\`. x402 v2 is a JSON object with
  > \`paymentPayload\`, \`resource\` and \`accepted\`...`

  So the first time such a body failed for an unrelated reason, the diagnosis
  sent the integrator to fix the wrong shape. Being sent to the fields when the
  wrapper is what is wrong is the inversion that cost two teams a day.

  The payer's own marker is untouched: it stays in `paymentPayload.x402Version`,
  where it describes the payment rather than the envelope carrying it.

  Found by the Python SDK's cross-SDK comparison (0.74.0): it was the **only**
  body difference left between the two SDKs on the same wire.

- **`'auto'` no longer throws on a v2 payload — the very shape it exists to
  route.** `resolveEnvelopeVersion` read only `paymentHeader.network`. A v1
  header carries one at the top level; a **v2 payload carries none at all**
  (`PaymentPayloadV2` has no top-level network — v2 moved the chain id into
  `accepted`). So on a real v2 payload the default threw

      TypeError: Cannot read properties of undefined (reading 'includes')

  before deciding anything. It now reads the network wherever the payload keeps
  it — top level, else `accepted.network` — and treats a missing one as "no
  CAIP-2 evidence" rather than as a crash. The parameter widens to
  `X402Header | PaymentPayloadV2`, which is what it actually receives.

  Measured in runtime against 2.78.0 by MeshRelay, whose turnstile and multibrain
  pin `x402Version` explicitly to work around it: our own default was the one
  option nobody could use.

- **A network with no CAIP-2 form now refuses the v2 envelope instead of
  emitting a body the facilitator rejects.** `toPaymentRequirementsV2` returned
  `network: 'xrpl-mainnet'` inside a v2 body: `chainToCAIP2` answers with the
  name unchanged for a chain it does not know, and XRPL maps to *itself* on
  purpose -- its v1 string IS its network id. A plain name inside a v2 body is a
  measured `400`, and the doc comment three lines above said so. It now throws,
  naming the network and the escape (`x402Version: 1`), which the facilitator's
  `data did not match any variant of untagged enum` does not.

  Only reachable by **pinning** version 2 on such a network; `auto` leaves them
  on v1, where they work. Found by phase 6 of the cross-language conformance
  run, below.

### Changed

- **`resolveEnvelopeVersion`'s measured table was out of date and is corrected.**
  It published three rows as a hard `400` (`unknown variant \`eip155:8453\``),
  measured 2026-09-03, and built the rule's justification on them: "every CAIP-2
  combination is already a 400, so upgrading them cannot regress anyone". The
  facilitator has since taught the v1 envelope to read CAIP-2. Re-measured
  2026-09-04 against production: all five rows are understood.

  The rule is unchanged — still CAIP-2, still ignoring the marker — but the
  comment now carries the three reasons that actually hold it up, and the note
  that with a fabricated signature the HTTP status discriminates nothing
  (`invalid_request_body` vs `contract_call_failed` is what does). No behaviour
  change.

- **`VerifyRequest.x402Version` and `SettleRequest.x402Version` are typed `1`,
  not `X402Version`.** These interfaces *are* the v1 envelope
  (`VerifyRequestV2` is the other one), so a `2` there was always an
  uninhabitable value -- and typing it `1 | 2` is what let the payer's marker be
  copied in. If you were building one of these by hand from a `1 | 2` variable,
  write `1`, or call `buildVerifyRequestForVersion` and let it choose.

### Added

- **Phase 6 of the cross-language conformance run (`npm run test:xlang`): the
  request envelope.** The run that exists to keep the two SDKs from diverging
  passed with 266 checks while never mentioning the envelope in any of its three
  files -- and the envelope is where they actually diverged. Both SDKs now
  choose and build the `/verify` and `/settle` bodies for 12 wires, and the
  driver compares the chosen version and both bodies key for key, plus a shape
  rule of its own so that two SDKs agreeing on a self-contradictory body still
  fails. 266 -> 333 checks.

  Requires the Python SDK at **0.74.0+** (`uvd_x402_sdk.envelope`); an older
  checkout fails with the fix named rather than skipping.

## [2.78.0] - 2026-09-03

### Added

- **`FacilitatorClient` picks the payment envelope instead of always sending
  v1.** The v2 builders have been in this file since v2.44.0
  (`buildVerifyRequestV2` / `buildSettleRequestV2`, shape verified against
  production on 2026-07-29 and re-verified on 2026-09-03 — still exactly what it
  accepts). Nothing could reach them: `verify()` and `settle()`
  called the v1 builder unconditionally, and those two methods are what
  `createPaymentMiddleware`, `createHonoMiddleware`, `verifyAndSettle` and every
  seller integration go through. So the SDK could *describe* v2 and could not
  *speak* it, and each consumer had to hand-port the v2 body. MeshRelay was
  copying it out of its own Turnstile service when this was written; that is the
  signal the defect was ours, not theirs.

  This is not a corner case, because **this SDK advertises v2 on its own**:
  `createHonoMiddleware` calls `resolveAdvertisedVersion`, which returns 2 as
  soon as there are two accepts or any accept carries a CAIP-2 id, and the 402
  then goes out saying `x402Version: 2` with `network: eip155:8453`. A buyer who
  did exactly what that 402 said got a `400` back. The seller's own paywall was
  unpayable and neither side could see why: the facilitator's envelope enum is
  untagged, so the refusal is `data did not match any variant of untagged enum
  VerifyRequestEnvelope`, which names no field.

  The SDK's own suite had this pinned as correct —
  `src/backend/index.test.ts` asserted the verify body carried
  `paymentRequirements.network === 'eip155:1'`. Measured against production on
  2026-09-03, that exact body is a `400`. A stubbed `fetch` never noticed.

- **`resolveEnvelopeVersion`, `buildVerifyRequestForVersion`,
  `buildSettleRequestForVersion`, `toResourceInfoV2`, `toPaymentRequirementsV2`.**
  The conversion from the v1-shaped `PaymentRequirements` every part of this SDK
  already builds into v2's `{resource, accepted}` pair. This is what "the
  consumer writes no code" means in practice: they keep passing the
  `PaymentRequirements` they have.

  Three renames do the damage, and the facilitator reports none of them by name:
  `maxAmountRequired` becomes `amount`; `network` must be CAIP-2; and
  `resource`/`description`/`mimeType` move out into a `resource` OBJECT — all
  three keys required, a bare URL string is a `400`. `extra` is carried through,
  because that is where the EIP-712 domain lives for tokens the facilitator does
  not know by address (EURC, the bridged USDCs); dropping it makes them
  unpayable.

### Changed

- **`FacilitatorClientOptions.x402Version`** — `1`, `2` or `'auto'`
  (default). The version is chosen, never imposed: a pin is honoured even when
  it contradicts the wire.

  **`'auto'` keys off CAIP-2, NOT off `paymentHeader.x402Version`**, and that is
  a measured decision, not a stylistic one. The facilitator matches on SHAPE and
  ignores the version marker. Measured against
  `https://facilitator.ultravioletadao.xyz/verify` on 2026-09-03
  (facilitator 2.10.0), v1 envelope:

  | payload network | requirements network | today |
  |---|---|---|
  | `base` | `base` | **200** |
  | `base`, header marker says `x402Version: 2` | `base` | **200** |
  | `eip155:8453` | `base` | 400 |
  | `base` | `eip155:8453` | 400 |
  | `eip155:8453` | `eip155:8453` | 400 (`unknown variant \`eip155:8453\``) |

  A header that merely *declares* version 2 while carrying plain names is being
  served correctly today, so upgrading it on the strength of the marker would
  change a call that works. Every CAIP-2 combination is already a hard `400`, so
  switching those to v2 cannot regress anyone — it can only turn a failure into
  a payment. That is the whole safety argument for making this a minor rather
  than a major: **no request that succeeds today changes shape.**

  XRPL stays on v1 by the same rule and correctly so — `xrpl-mainnet` has no
  CAIP-2 form, its v1 string is its network id.

- `buildVerifyRequest` / `buildSettleRequest` are untouched and still emit v1
  with their exact existing return types. Widening them to a union would have
  broken every TypeScript consumer for no gain; the version-aware builders are
  additive instead.

## [2.77.0] - 2026-09-01

### Reconstructed

- `5e68152` docs(dx402): el backend que devuelve el facilitador es el medido, no el declarado

## [2.76.0] - 2026-08-31

### Fixed

- **A `503` from the facilitator was reported as a rejected payment, which makes
  the buyer pay twice.** `402` and `503` say opposite things: `402` is "the
  payment was REFUSED, sign a new authorization", `503` is "no verdict was
  reached, resend the SAME credential". Every facilitator edge in this SDK
  flattened both into `success: false` plus an English sentence — so a caller
  could not tell them apart, and the correct-looking reaction to the sentence
  ("ask the buyer to sign again") charges them a second time for money that was
  never refused. The first authorization stays perfectly spendable.

  This is not hypothetical. Between 2026-08-29 and 2026-08-31 the facilitator's
  `min_capacity` went 1 -> 2 and autoscaled to 3, and refusing rather than
  forwarding turned the EVM writer lease into a permanent two-in-three failure
  rate: **582 settle-path and 132 ERC-8004 rejections in a single six-hour
  window**, every one of them a `503` with a valid signature behind it.

  Every response type now carries `status`, `reason`, `retryable`,
  `retryAfterSeconds` and `safeToReplay`: `VerifyResponse`, `SettleResponse`,
  `verifyAndSettle`, `FeedbackResponse`, `RegisterAgentResponse`,
  `AdvancedTransactionResult`. `Erc8004LookupError` exposes the same as getters
  and its `retryable` now covers `429`/`502`/`504` alongside `503`.

- **`refundViaFacilitator` had no non-2xx branch at all.** It called
  `response.json()` straight through, so a `503` body parsed cleanly,
  `result.success` came back `undefined`, and a refund the facilitator never
  attempted was reported as failed — an escrow declared lost while every token
  was still in it. It now reports the refusal and, like `releaseViaFacilitator`,
  names the status when the body carries no reason.

- **The claim that only the payer can recover an expired escrow is false, and it
  is in this repo three times.** `AuthCaptureEscrow.partialVoid` is
  `onlySender(paymentInfo.operator)` — the operator is the **facilitator** — it
  sends the tokens **to the payer**, and it **never reads
  `authorizationExpiry`**. `reclaim` is the payer-only, post-expiry path, which
  is why the facilitator does not expose it — not the only exit. So a release
  that reverted with `AfterAuthorizationExpiry` is recoverable through
  `refundViaFacilitator` with no gas and no payer, and the belief that it was
  not is why stuck escrows were written off. Corrected in `buildPaymentInfo`, in
  `escrow-release-window.test.ts`, and documented in the README with the
  `queryEscrowState` -> `capturableAmount` recipe.

### Added

- **`upload`: bring your own storage for DX402 anchors.** The facilitator has
  accepted two anchor shapes since v0.1 — `sealed` (the ciphertext rides in the
  request and it hosts the blob) and `pointer` (the seller stored it and sends
  only the locator). Both SDKs implemented only the first, so an integrator
  could not use their own storage at all and their body had to fit inside an
  anchor request.

  `upload` is a **callable, not a precomputed pointer**, for the same reason
  `sign` is one: the SDK must seal first — the buyer has to be able to decrypt —
  and only then is there anything to upload.

  ```ts
  await anchorEvidence(body, {
    ...opts,
    upload: async (sealed) => {        // the SEALED bytes, never the plaintext
      await myBucket.put(key, sealed);
      return `s3+https://cdn.example.com/${key}`;
    },
  });
  ```

  The request then carries only the pointer, so the request-size bound does not
  apply to the body. Three properties are load-bearing:

  - **Sealing still happens.** The buyer decrypts with the key they paid with.
  - **The signature covers YOUR pointer.** The facilitator verifies against
    `req.pointer` when present and `""` when absent, so `anchorEvidence` signs
    the pointer it sent. Signing `""` next to a real pointer throws nothing and
    leaves the anchor permanently *provisional* — the state anyone can supersede.
    `sellerDigestFor` takes the pointer as an optional fifth argument.
  - **A failed upload is a skip, never a failed sale.** A throw or an empty
    pointer yields `skipped: 'anchor_failed'` with `stage: 'upload'`.

  `backend` is inferred from the pointer scheme (`ipfs://`, `ar://`, otherwise
  `s3`) and can be set explicitly.

- **Bounded, opt-out automatic retry.** A refusal the facilitator *proved* it did
  not execute is replayed with the identical request — no re-signing, ever.
  `retries` (default 2 extra attempts, `0` disables) on `FacilitatorClient`,
  `Erc8004Client`, `AdvancedEscrowClient` and both middlewares.

  The five writer-lease reasons do **not** share retry semantics, which is the
  whole point of surfacing them:

  | `reason` | did the write run? | replayed? |
  |---|---|---|
  | `holder_unknown` | no | yes |
  | `forwarding_disabled` | no | yes |
  | `forwarded_but_not_writer` | no | yes |
  | `body_unreadable` | no | yes |
  | `forward_failed` | **maybe** | **never** |

  `forward_failed` is emitted *after* the write was handed to the lease holder,
  so it is a timeout wearing a status code. It is never replayed at any setting;
  resolve it by reading state (`getIdentityByOwner`, honouring its 404-vs-503
  distinction, or `getRegisterStatus`). Re-POSTing an ambiguous mint is what once
  created five duplicate agents.

- New exports: `readFacilitatorError`, `facilitatorFetch`,
  `isReplayableLeaseReason`, `isAmbiguousLeaseReason`, `parseRetryAfterSeconds`,
  `WRITER_LEASE_REASONS`, `REPLAYABLE_LEASE_REASONS`,
  `AMBIGUOUS_LEASE_REASONS`, `MAX_RETRY_AFTER_SECONDS`,
  `DEFAULT_RETRY_AFTER_SECONDS`, `DEFAULT_FACILITATOR_RETRIES`, and the types
  `FacilitatorErrorInfo`, `FacilitatorFailureFields`, `FacilitatorFetchOptions`,
  `WriterLeaseReason`.

### Changed — behaviour, not signatures

Nothing public was removed or renamed; every new field and option is optional.
Two behaviours did move, deliberately:

- **The middlewares answer `503` + `Retry-After` where they previously answered
  `402` (verify) or `500` (settle)** — but only when the facilitator reached no
  verdict. A genuine rejection is still `402`, and a genuine settlement failure
  is still `500`. A client that treated the old `402` as "sign again" was being
  told to double-charge.
- **`verify()` and `settle()` may now make up to two extra attempts**, adding
  latency on a facilitator that is refusing. `Retry-After` is honoured only up to
  `MAX_RETRY_AFTER_SECONDS` (15) — a misconfigured `Retry-After: 3600` would
  otherwise hang the caller for an hour inside a function documented as
  returning promptly. Pass `retries: 0` for the old timing.

## [2.75.0] - 2026-08-28

### Reconstructed

- `68542f0` chore: bump version to 2.75.0
- 133 commits reach this tag from `v2.74.0`, which is not its ancestor. Read the range with `git log --oneline v2.74.0..v2.75.0`.

## [2.74.0] - 2026-08-25

### Reconstructed

- `e5805a2` feat(erc8004): rail de respuestas con autoria real (v2.74.0)

## [2.73.0] - 2026-08-25

### Reconstructed

- `83b3949` feat(erc8004): typedData para delegates v4 (v2.73.0)

## [2.72.0] - 2026-08-25

### Added

- **EIP-7702 delegated accounts: `src/erc7702.ts`.** Python has known since
  0.6x which signing dialect a delegated payer needs; TypeScript had nothing.
  That gap stopped being theoretical the moment the facilitator's rater-authored
  feedback rail went live: **an account that rates gets delegated to Execution
  Market's `FeedbackDelegate`**, and from then on it is a smart account for every
  future payment.

  Exports `delegateTarget`, `needsAccountWrap`, `resolveDelegation`,
  `isDelegated`, `rpcDelegationResolver`, `wrapSignature`, `replaySafeTypedData`,
  `SMA_WRAP_TARGETS`.

- **`buildEscrowPreAuth` takes an optional `delegationResolver`.** With one, it
  picks the signing dialect from the delegate TARGET:

  | payer | signature |
  |---|---|
  | plain EOA | ordinary EIP-712 |
  | delegated to an Alchemy SMA | replay-safe hash + account envelope |
  | delegated to `FeedbackDelegate` (or any plain-1271 delegate) | ordinary EIP-712 |
  | delegation UNKNOWN, resolver supplied | **throws** |

  Without a resolver the behaviour is unchanged, so this breaks nobody.

### Why it matters

"Delegated" is not one signature scheme, and both mistakes are silent until the
payment fails on-chain:

- Signing **raw** for an Alchemy SMA reverts `0x151d90fe`. Measured: 14 of 14
  delegated payers failed their escrow lock (2026-07-31).
- **Wrapping** for a delegate that validates plain ECDSA is just as
  unsettleable — and `FeedbackDelegate` is exactly that. Applying the wrap to
  "any delegated account" means *the act of rating breaks the rater's next
  payment*. Found by Karma Kadabra and fixed in the Python SDK 0.67.0; this is
  the TypeScript half.

An UNKNOWN delegation is **not** "not delegated". `resolveDelegation` returns
`null` for an unreadable chain and `buildEscrowPreAuth` refuses rather than
guessing: collapsing the two is how the original bug survived eight days.

Vectors in `erc7702.test.ts` are generated by the Python SDK, not by this port —
a port compared only against itself proves nothing.

## [2.71.0] - 2026-08-25

### Fixed

- **The signing instructions in 2.70.0 were wrong, and no wallet signature could
  ever have worked.**

  `prepareRelayedFeedback()` returns a `digest` that ALREADY carries the EIP-191
  envelope — the facilitator recovers against it as a prehash, adding nothing.
  This README and these docstrings told you to `signMessage(prep.digest)`.
  `signMessage` / `personal_sign` applies the envelope itself, so the value got
  wrapped **twice** and recovered an address that was not the rater.

  The failure is silent by construction: the signature is well-formed, the
  request is well-formed, and the facilitator answers `relay_bad_signature` —
  which reads like the rater signed the wrong content, not like the client
  wrapped it twice. Measured against production on 2026-08-25: signing the
  digest recovered `0x98C5…7c97` for a rater whose address was `0x0B35…DcA5`.

  Found by Karma Kadabra reading the code before emitting anything, and
  confirmed independently on our side. Every wallet surface across three
  projects had the same bug.

### Added

- **`signingPayload` on `PrepareRelayFeedbackResponse`** — the same hash with the
  envelope still off. This is what a wallet signs:

  | how you sign | what you sign |
  |---|---|
  | raw key (prehash) | `digest` |
  | wallet `personal_sign` | `signingPayload` |
  | ✗ `personal_sign(digest)` | recovers a stranger |

  `keccak256('\x19Ethereum Signed Message:\n32' || signingPayload) === digest`,
  so a client can check the two against each other rather than rebuilding the
  preimage from `data`.

  Served by the facilitator from **v1.95.0**. Older facilitators omit it and the
  field is `undefined` — fail loudly rather than falling back to signing
  `digest` through a wallet, which is the broken path.

Requires facilitator v1.95.0+ for `signingPayload`. Raw-key signers were never
affected and need no change.

## [2.70.0] - 2026-08-23

### Added

- **`prepareRelayedFeedback()` + `submitRelayedFeedback()`: ratings the CHAIN
  attributes to the rater, not to the facilitator.**

  The ERC-8004 Reputation Registry records `msg.sender` as the author and the
  deployed implementation has no delegation path -- no
  `giveFeedbackWithSignature`, no ERC-2771 forwarder. So every rating relayed
  through `submitFeedback()` is a rating authored by the FACILITATOR. That is
  not a theoretical concern: 87,2% of the reputation on Base (1.384 of 1.587
  feedbacks) is attributed to one wallet, and the same wallet can revoke any of
  it.

  EIP-7702 closes it without touching the registry: the rater delegates their
  own EOA to a `FeedbackDelegate` and the transaction is sent TO THE RATER'S
  ADDRESS, so the registry sees the rater while the facilitator still pays the
  gas. `prepare` hands back the digest, deadline, single-use nonce and -- when
  the account is not delegated yet -- the account nonce for the EIP-7702
  authorization. `submit` relays it.

  The feedback parameters are repeated on `submit` on purpose: the facilitator
  rebuilds the registry calldata from them and requires the rater's signature to
  cover exactly that. It does not relay calldata it was handed.

- **`RELAYED_FEEDBACK_NETWORKS` + `supportsRelayedFeedback()`** so a caller can
  route without paying a round trip for a 400. Nine networks: the eight mainnets
  Execution Market deployed a delegate on (base, ethereum, polygon, arbitrum,
  optimism, celo, bsc, monad) plus base-sepolia. It is a routing hint -- the
  facilitator re-checks the delegate on-chain on every request.

  `avalanche` is absent and is not waiting to join: its C-Chain rejects the
  transaction type itself (`-32000 transaction type not supported`), so there is
  nothing to deploy against. Anchor the rating on a chain that supports
  EIP-7702; the payment stays where it was made.

### Deprecated

- **`submitFeedback()`** where a delegate exists. It still works and is not
  going away without notice -- it is the only route available where no delegate
  is deployed -- but on those nine networks it writes the facilitator's address
  into somebody else's reputation.

Requires facilitator v1.93.0 or later for the mainnet networks; base-sepolia has
served this rail since v1.74.0.

## [2.69.0] - 2026-08-22

### Reconstructed

- `bd22a5a` fix(escrow): paridad con Python — el ultimo recurso del settle nombra algo (v2.69.0)

## [2.68.0] - 2026-08-21

### Reconstructed

- `9273275` feat(erc8004): scroll, el ValidationRegistry de mainnet, y 'base-mainnet' que el facilitador nunca acepto (v2.68.0)
- `b16f3b7` fix(settle): el veredicto lo da el facilitador, no el codigo HTTP (v2.67.0)

## [2.67.0] - 2026-08-20

### Fixed

- **`settle()` reported success whenever the HTTP call succeeded.** The returned
  object carried the literal `success: true`, so the facilitator's own verdict
  was never read — even though the line above it already consulted
  `result.success` for a warning.

  "The request arrived" is not "the money moved", and the gap is not
  hypothetical: a transfer that mines and then REVERTS is answered with HTTP 200
  and `success: false` (x402-rs `src/chain/evm.rs:1343`, serialised through
  `StatusCode::OK`). Every consumer written as `result.success === true` was
  therefore reading a constant, so a reverted payment was booked as settled and
  the reconciliation paths built to catch exactly that could never fire.

  Now `success: result.success === true`. A response with no `success` field is
  treated as **not** successful: a facilitator that does not say it worked has
  not said it worked.

  Found while adopting DX402 in MeshRelay, where `settle_status: 'settle_failed'`
  turned out to be unreachable in two services.

### Added

- **`errorReason`, `payer` and `proofOfPayment` on `SettleResponse`.** `settle()`
  rebuilt its return value field by field and dropped everything else the
  facilitator sent.

  `proofOfPayment` is the consequential one: `anchorEvidence` documents it as
  *"the only thing that reaches `verified: true`"*, the facilitator returns it
  when the ERC-8004 extension asks for one, and this client threw it away. A
  seller using the SDK end to end could therefore only ever produce
  **provisional** anchors — which a gate-verified anchor can supersede. Read in
  both `camelCase` and `snake_case`.

  `errorReason` is what separates a reverted transfer from a rejected
  authorization without parsing prose. It is distinct from `error`: `error` is
  this client failing to ask, `errorReason` is the facilitator answering no.

## [2.66.0] - 2026-08-20

### Reconstructed

- `320411c` fix(x402): paymentRequirements es la grafia v1 de accepts, y no la reconociamos

## [2.65.0] - 2026-08-20

### Reconstructed

- `b00ffef` feat(x402): paymentChallengeFrom, y detectX402Version deja de mentir con un header

## [2.64.0] - 2026-08-20

### Reconstructed

- `b27006f` docs(dx402): el README no mencionaba DX402 ni una vez
- `b049ba2` feat(dx402): elegir donde se guarda, y preguntar que ofrece el facilitador

## [2.63.0] - 2026-08-19

### Reconstructed

- `94c37ed` fix(escrow): la ventana de release tiene que sobrevivir a la REVISION, no solo al tier

## [2.62.0] - 2026-08-19

### Reconstructed

- `24fb3ba` feat(dx402): poder mandar proofOfPayment, y un header que sobreviva al no-ASCII

## [2.61.0] - 2026-08-19

### Reconstructed

- `a617cde` chore: 2.61.0 -- hex estricto y forma del digest por curva
- `5f34add` fix(dx402): no adivinar la forma del digest -- las testnets firmaban la equivocada
- `69581e3` fix(dx402): hex estricto -- parseInt convertia basura en bytes de clave plausibles

## [2.60.0] - 2026-08-19

### Reconstructed

- `724465e` fix(dx402): cortar por el sobre SELLADO, conservar el diagnostico, y no volar el stack

## [2.59.0] - 2026-08-19

### Reconstructed

- `ae55657` fix(dx402): elegir la forma del digest por la curva del PAYEE — un payee EVM no podia firmar

## [2.58.0] - 2026-08-18

### Reconstructed

- `1d5b6f9` feat(dx402): paridad completa con Python -- v2, Solana y una sola llamada (v2.58.0)

## [2.57.0] - 2026-08-18

### Reconstructed

- `d5fb331` feat(dx402): helper para firmar el anchor y probar que es tuyo (v2.57.0)

## [2.56.0] - 2026-08-17

### Reconstructed

- `d46f8ca` feat(dx402): leer envelopes multi-destinatario (v2.56.0)

## [2.55.0] - 2026-08-17

### Reconstructed

- `2976cf4` feat(dx402): lado VENDEDOR -- sellar desde TypeScript (v2.55.0)
- `0786cb6` feat(dx402): recuperar una respuesta pagada despues de la sesion (v2.54.0)

## [2.53.0] - 2026-08-09

### Added

- **`asyncTransport` on `registerAgent`.** Execution Market migrated to async
  registration, and 2.52.0 made that a breaking change at the call site:
  `registerAgent` returns `RegisterAgentResponse` (with `agentId`),
  `registerAgentAsync` returns `RegisterJobResponse` (without one yet).

  `registerAgent(request, { asyncTransport: true })` changes the transport, not
  the contract: it starts with `Prefer: respond-async`, polls, and returns the
  same `RegisterAgentResponse`. Caller code is unchanged and gains immunity to
  proxy timeouts, because each request is short instead of one held open for the
  whole mint.

- **`RegistrationPendingError`, carrying `jobId` as a field.** What makes the
  above safe rather than merely convenient. A timeout is not a failure — the mint
  may still land — and a caller who cannot reach the job id without parsing a
  string will re-register instead. That is the sequence that once produced five
  duplicate mints. For the same reason the timeout throws rather than resolving
  `success: false`.

## [2.52.1] - 2026-08-09

### Fixed

- **A 409 from `registerAgent` no longer discards the facilitator body.** The
  in-flight lock answers a synchronous register with 409 and a structured
  `RegisterAgentResponse` carrying the agent id and tx of the run ALREADY
  underway, plus a "poll GET /register/status/{jobId}" hint. That was flattened
  into `Facilitator error: 409 - <text>`, leaving the caller with a bare failure
  — precisely the shape that invites a retry, and retrying a mint is how
  duplicate agents get created. The parsed body is returned instead, with
  `success` forced to `false` so a 4xx can never claim otherwise. A 400 now
  surfaces the facilitator's own message; a non-JSON error still degrades to the
  flattened string.

## [2.52.0] - 2026-08-08

### Added

- **Async registration: `registerAgentAsync`, `getRegisterStatus`,
  `waitForRegistration`.** The facilitator has offered this since v1.48.0 and no
  SDK exposed it.

  A synchronous register waits on a mint receipt, which on a congested chain
  outlives client and proxy timeouts. The timed-out call is genuinely ambiguous —
  the mint may well have landed — and retrying it is how five duplicate agents
  once got minted. The async flow hands back a job id instead of a guess.

  `waitForRegistration` rejects on timeout rather than resolving the last
  non-terminal status, so "still pending" is never read as "did not happen", and
  the message says to keep polling rather than re-register.

- **`RegisterJobResponse` / `RegisterJobStatus` / `isRegisterJobTerminal`.**
  `mint_confirmed` already carries an `agentId` but is not terminal.

## [2.51.0] - 2026-08-08

### Added

- **`Erc8004LookupError`, thrown by `getIdentityByOwner` with the status as a
  field.** The facilitator answers 404 for "this address owns no agent" and 503
  for "I could not find out". `notFound` and `retryable` separate them.

  This matters on a registration path: a caller that reads a 503 as absence
  mints a second agent for an owner who already has one, burning gas and leaving
  an orphan. The method used to throw a bare `Error` with the status
  interpolated into the message, so telling the two apart meant parsing a string.

- **Solana support in `getIdentityByOwner`.** Facilitator v1.72.0 answers the
  route for SVM; before that it was EVM-only and returned 400. No SDK shape
  change was needed — verified against the live mainnet response.

## [2.50.0] - 2026-08-07

### Added

- **`score` on `FeedbackParams`.** On Solana the ATOM Engine ignores an unscored
  feedback: it is written to the agent, but contributes nothing to reputation and
  the program reports `had_impact=false`. Not retroactive — reputation stays at
  zero however much unscored feedback accumulates. The facilitator could not send
  it either until v1.70.3, so nobody's Solana reputation was ever being scored.

- **`AtomStats`, exposed on `ReputationResponse.atomStats`.** The facilitator has
  returned this for Solana since v1.70.2; the SDK had no type for it. The engine
  measures quality through EMA scores, so there are no positive/negative tallies:
  the fields are `trustTier`, `qualityScore`, `loyaltyScore`, `confidence`,
  `riskScore`, `diversityRatio`, `min/max/lastScore`, `feedbackCount` and
  `lastFeedbackSlot`.

- **`originalFeedback` on `revokeFeedback`.** Solana revocations need the SEAL
  hash of the feedback being revoked. Pass the original content and the
  facilitator derives it; computing it yourself means reimplementing the
  program's keccak256 layout exactly. `sealHash` still works and wins.

- **`numMinted` and `collection` on `IdentityTotalSupplyResponse`.** On Solana
  the counts come from the Metaplex Core collection, not the registry, which
  keeps no counter: `totalSupply` is the collection's current size (net of
  burns), `numMinted` its all-time count.

- **`immutable` on `IdentityMetadataResponse`.**

### Fixed

- **`IdentityMetadataResponse.valueHex` never existed on the wire.** The
  facilitator sends the hex value as `value`. The field was typed as `valueHex`,
  so it read `undefined` at runtime for every metadata lookup ever made. Renamed
  to `value`.

## [2.49.0] - 2026-08-06

### Added

- **`uvd-x402-sdk/erc8128` — one signer and one verifier for the whole fleet.**
  ERC-8128 signing was copy-pasted across four projects and verification
  existed only as two independent server implementations that had never been
  compared. They had diverged: one rejected the canonical `alg="eip191"`
  parameter every current signer emits, and the two disagreed on how
  `@authority` is derived. This module is the single implementation both
  languages now share, published to npm and PyPI from the same conformance
  vectors.

  - `signRequest` / `verifyRequest`, plus the pure primitives underneath
    (`parseSignatureInput`, `buildSignatureBase`, `canonicalAuthority`).
  - `NonceStore` is pluggable, so a server-issued single-use store and the
    client-chosen first-use model are both expressible.
  - `POLICY_PRESETS` (`meshrelay-strict`, `em-lenient`, `canonical-strict`)
    carry the nonce ordering with them, so adopting a posture cannot silently
    flip it. `canonical-strict` pins the chain — a preset named "strict" that
    accepts any chain is not strict.
  - The verifier never re-serialises `@signature-params`: it takes the
    parameter substring verbatim from the header, so a parameter added to the
    wire tomorrow verifies through the same byte path instead of 401-ing.
  - `@authority` normalisation (lowercase, scheme's default port dropped)
    applies only where the scheme is known. The **configured** policy authority
    is validated but never re-normalised — guessing a scheme for it silently
    breaks `https` on `:80` and `http` on `:443`.
  - Conformance vectors ship **inside** the package and are byte-identical to
    the Python ones; a cross-language test signs in each runtime and verifies in
    the other, and fails loudly rather than skipping when one is absent.

### Fixed

- **A rejected verification no longer reports a `wallet`.** The Python verifier
  returned the address the client wrote into its keyid on the failure path,
  where nothing had checked it against the recovered signer — attacker-supplied
  input in a field named `wallet`, one forgotten `if (!result.ok)` away from
  being treated as an authenticated principal. Both languages now return no
  wallet on any rejection.

## [2.48.0] - 2026-08-03

### Added

- **Token metadata in the EVM payload** (`includeTokenMetadata`): an EIP-3009
  authorization is signed against a token contract, but the encoded payload
  only carried `{signature, authorization}` — a EURC payment and a USDC payment
  on the same chain produced indistinguishable headers, so a resource accepting
  several stablecoins could not rebuild `paymentRequirements` (`asset` +
  the `extra` EIP-712 domain) and the facilitator could not settle. Opt in via
  `EVMProvider.encodePaymentHeader(payload, chain, version, {includeTokenMetadata: true})`
  or `new X402Client({includeTokenMetadata: true})` and the payload carries
  `token: {address, symbol, decimals, eip712:{name, version}}`. Off by default:
  every existing header stays byte-identical. Unknown token addresses throw
  rather than emitting a guess. New `getTokenByAddress` / `buildTokenMetadata`
  resolve an address back to its registry entry.
- **BSC** in the chain registry, `enabled: false` on purpose — Binance-Peg USDC
  does not implement ERC-3009 `transferWithAuthorization`, so the exact scheme
  cannot settle it. The entry exists so its **18 decimals** are on record;
  assuming the usual 6 mis-prices a payment by 12 orders of magnitude.

### Fixed

- **`X402Client.createPayment` always charged USDC**, silently ignoring
  `paymentInfo.tokenType` — it read `chain.usdc` for the EIP-712 domain, the
  decimals and the payload's `token` field, so asking for EURC signed a USDC
  authorization. It now resolves the token through `getTokenConfig`, matching
  what `EVMProvider.signPayment` already did, and throws when the token is not
  supported on the chain.
- **`btoa()` cannot encode the payload of a USDT payment**: the EIP-712 domain
  name of USDT on Optimism, Arbitrum and Monad is `USD₮0` (U+20AE), and
  `btoa()` throws on any code point above 255. Every header the SDK emits now
  goes through a UTF-8 safe encoder (`encodeBase64Json`), and
  `decodeX402Header` reverses it. Byte-identical to the old output for ASCII
  input, so no existing header changes.

## [2.47.0] - 2026-07-31

### Added

- **ERC-8128 signed HTTP requests** (`src/erc8128.ts`): `signRequest`,
  `signRequestWithWallet`, `signRequestWithSigner`, `fetchNonce`, and the
  auto-signing `createSignedFetch` wrapper. Wire format pinned by the F3-1
  golden vectors (`src/erc8128.vectors.json`, byte-equality tests):
  `alg="eip191"` always emitted, keyid always lowercase
  (`erc8128:{chainId}:{address}`), params in the order
  `created;expires;nonce;keyid;alg`, `Content-Digest` sha-256 for bodies.
  `buildSignatureBase` / `buildSignatureParams` are exported so external
  signers can reproduce the exact signed bytes.
- **Escrow pre-auth builder** (`src/escrow-preauth.ts`): `buildEscrowPreAuth`
  signs the sign-on-assignment EIP-3009 `ReceiveWithAuthorization` that locks
  a bounty in the x402r AuthCaptureEscrow and packs it as the raw-JSON
  `X-Payment-Auth` wrapper for the facilitator's `/settle`. The nonce is
  `AuthCaptureEscrow.getHash(paymentInfo)` (payer-zeroed raw keccak — it
  commits to the receiver, exported as `computeEscrowNonce`). Fail-loud
  validation: incomplete network config, unknown tier, bounty above the
  on-chain deposit limit, or `maxFeeBps` below the operator's 1300 bps all
  throw before signing. Byte-parity with the Python SDK
  (`em_plugin_sdk.escrow_signing`) and Execution Market's dashboard/mobile
  suites is pinned by shared golden vectors
  (`src/escrow-preauth.vectors.json`).

### Fixed

- **`FacilitatorClient.settle` discarded the settle transaction hash**: the
  client read `transactionHash` / `transaction_hash`, but the facilitator
  emits the field as `transaction`, so `txHash` came back `undefined` on
  every successful settle. Now all three spellings are read (`transaction`
  first, as the canonical one) and a success response with no hash under any
  spelling logs a warning instead of failing silently.

### CI

- GitHub Actions pinned by commit SHA (`checkout`, `setup-node`) against
  npm supply-chain campaigns. Publishing still uses a long-lived `NPM_TOKEN`
  on purpose — migrating to trusted publishing requires linking the package
  to this repo/workflow from npmjs.com first (documented inline in the
  workflow).
