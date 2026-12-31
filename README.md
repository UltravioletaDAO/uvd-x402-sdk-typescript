# uvd-x402-sdk

Gasless crypto payments across 31 enabled blockchain networks using the x402 protocol.

Users sign a message or transaction, and the Ultravioleta facilitator handles on-chain settlement. No gas fees for users.

**Arc EURC**: EURC on Arc mainnet and testnet, six-decimal euro amounts and token-specific signatures. Gas remains USDC. Funded EURC payments confirmed on Arc mainnet (x402 v1 and v2, 2026-09-22); Arc testnet funded acceptance pending. [Arc EURC guide](docs/networks/arc.md#eurc-prices-in-euros).

**Native Hedera**: Hedera mainnet and testnet accept native USDC payments only, with offline signing and buyer/merchant helpers. HBAR funds sponsor network fees and is rejected as payment. [Hedera guide](docs/networks/hedera.md).

See the [CHANGELOG](CHANGELOG.md) for release history.

## Features

**NEAR ERC-8004:** separate identity NFTs and reputation registries, payment-backed Arras feedback, config-bound wallet transactions and strict offline outcome parsing on mainnet and testnet. [Execution Market integration guide](docs/near-erc8004.md).

**Arras NEAR escrow:** offline local-key NEP-366 authorization, canonical Rust payment IDs and pull lifecycle helpers through `uvd-x402-sdk/near`. [Guide and agent example](docs/near-escrow.md). As of 2026-11-08, the production facilitator advertises escrow on mainnet (`near` / `near:mainnet`) for `v1.arras-escrow.near` and on testnet for `arras-v1b-1101.testnet`, with operator `em` on both. These are also the SDK's registered escrow contracts; check [`/supported`](https://facilitator.ultravioletadao.xyz/supported) before use. Since 2.115.0 the SDK also signs for Arras v2 on mainnet (`v2.arras-escrow.near`): `signOperatorTicket` / `verifyOperatorTicket` and the optional `dispute_deadline` and `operator_ticket` of the v2 msg. The facilitator does not relay v2 yet.

- **31 Enabled Payment Networks**: EVM (19), SVM (2: Solana and Fogo), Stellar (1), NEAR (1), Algorand (2), Sui (2), XRP Ledger (2), native Hedera (2). Mainnets and registered testnets are counted separately; aliases and disabled entries are excluded.
- **Multi-Stablecoin**: USDC, EURC, AUSD, PYUSD, USDT, USDG (Robinhood Chain)
- **x402 v1 & v2**: Protocol auto-detection; native Hedera supports v2/exact only
- **Gasless**: Facilitator pays all network fees
- **Buyer Policy**: Per-payment and cumulative budgets, payee allowlist and offer expiry, evaluated against the offer in hand **before signing** — six closed refusal codes in a fixed order
- **Type-Safe**: Full TypeScript support
- **React & Wagmi**: First-class integrations
- **Signing Wallet Adapters**: EnvKeyAdapter (server/CLI), OWSWalletAdapter (Open Wallet Standard vault, Node), or bring your own
- **ERC-8128 Signed Requests**: Authenticate HTTP requests with a wallet (RFC 9421 + EIP-191) — no API keys
- **ERC-8004 Trustless Agents**: On-chain reputation and identity across 25 networks (23 EVM + 2 Solana)
- **Escrow & Refunds**: Hold payments with dispute resolution
- **Advanced Escrow**: Full escrow lifecycle (authorize, release, refund, charge) with SigningWalletAdapter support
- **Escrow Pre-Auth**: Sign-on-assignment `X-Payment-Auth` builder (`buildEscrowPreAuth`) — vector-pinned parity with the Python SDK and Execution Market
- **Batch Settlement (buyer)**: `uvd-x402-sdk/batch-settlement` — one ERC-3009 deposit opens a channel, each later request pays with a cumulative voucher; capped deposits, vector-pinned parity with the Python SDK
- **Reputation (rater-authored ERC-8004)**: `uvd-x402-sdk/reputation` — anchor payment, checked prepare, low-s signatures, a persistent outbox that never prepares twice, caps and a circuit breaker, evidence without chat text; vector-pinned parity with the Python SDK
- **Commerce Scheme**: `'commerce'` scheme alias for marketplace integrations (identical to `'escrow'` on-chain)
- **`/accepts` Negotiation**: Discover facilitator capabilities before constructing payments
- **Bazaar Discovery**: Register and discover paid resources across the x402 network
- **Live Traffic Stream**: Subscribe to `GET /events` (SSE) for settlements as they happen — lossy live hint, not a ledger
- **Facilitator Info**: Query version, supported networks, blacklist, and health

## Installation

```bash
npm install uvd-x402-sdk
```

### Peer Dependencies

```bash
# EVM (included by default)
npm install ethers@^6

# Solana/Fogo
npm install @solana/web3.js @solana/spl-token

# Stellar
npm install @stellar/stellar-sdk @stellar/freighter-api

# NEAR
npm install @near-wallet-selector/core @near-wallet-selector/my-near-wallet

# Algorand
npm install algosdk lute-connect

# Sui
npm install @mysten/sui

# XRPL (XRP Ledger)
npm install xrpl
```

## Quick Start

### Server + Client (Private Key)

The fastest way to get up and running. No browser wallet needed — works in Node.js, scripts, and agents.

**.env**

```bash
RECEIVING_ADDRESS=0xYourWalletAddress
PRIVATE_KEY=0xYourPrivateKey
```

**Server (Hono)**

```bash
npm install hono @hono/node-server uvd-x402-sdk dotenv
```

```typescript
import { Hono } from 'hono';
import { serve } from '@hono/node-server';
import { createHonoMiddleware } from 'uvd-x402-sdk';
import 'dotenv/config';

const app = new Hono();
const receiver = process.env.RECEIVING_ADDRESS as string;

// x402 payment middleware — handles 402, verify, and settle automatically
const paywall = createHonoMiddleware({
  accepts: [{
    network: 'skale-base',
    asset: '0x85889c8c714505E0c94b30fcfcF64fE3Ac8FCb20',
    amount: '1000000', // $1.00 USDC.e (6 decimals)
    payTo: receiver,
    extra: {
      name: 'Bridged USDC (SKALE Bridge)',
      version: '2',
    },
  }],
});

app.get('/api/free', (c) => c.json({ message: 'This endpoint is free!' }));

app.get('/api/premium', paywall, (c) => {
  return c.json({ message: 'Payment verified and settled!', timestamp: new Date().toISOString() });
});

serve({ fetch: app.fetch, port: 3000 });
console.log('Server running on http://localhost:3000');
```

**Client (Private Key)**

```bash
npm install uvd-x402-sdk ethers dotenv
```

```typescript
import { X402Client } from 'uvd-x402-sdk';
import 'dotenv/config';

const client = new X402Client({ defaultChain: 'skale-base' });
await client.connectWithPrivateKey(process.env.PRIVATE_KEY as string);

const result = await client.createPayment({
  recipient: process.env.RECEIVING_ADDRESS as string,
  amount: '1.00',
});

const response = await fetch('http://localhost:3000/api/premium', {
  headers: { 'X-PAYMENT': result.paymentHeader },
});

const data = await response.json();
console.log('Response:', data);
```

This example uses SKALE Base (zero gas costs). Replace `network`, `asset`, and `extra` to use any supported chain — see [Supported Networks](#supported-networks).

### EVM Chains (Browser Wallet)

```typescript
import { X402Client } from 'uvd-x402-sdk';

const client = new X402Client({ defaultChain: 'base' });
const address = await client.connect('base');

const result = await client.createPayment({
  recipient: '0x...',
  amount: '10.00',
});

await fetch('/api/purchase', {
  headers: { 'X-PAYMENT': result.paymentHeader },
});
```

### Solana

```typescript
import { SVMProvider } from 'uvd-x402-sdk/solana';
import { getChainByName } from 'uvd-x402-sdk';

const svm = new SVMProvider();
const address = await svm.connect();
const chainConfig = getChainByName('solana')!;

const payload = await svm.signPayment({
  recipient: '5Y32Dk6weq1LrMRdujpJyDbTN3SjwXGoQS9QN39WQ9Cq',
  amount: '10.00',
}, chainConfig);

const header = svm.encodePaymentHeader(payload, chainConfig);
```

### Algorand

```typescript
import { AlgorandProvider } from 'uvd-x402-sdk/algorand';
import { getChainByName } from 'uvd-x402-sdk';

const algorand = new AlgorandProvider();
const address = await algorand.connect(); // Lute or Pera wallet
const chainConfig = getChainByName('algorand')!;

const payload = await algorand.signPayment({
  recipient: 'NCDSNUQ2QLXDMJXRALAW4CRUSSKG4IS37MVOFDQQPC45SE4EBZO42U6ZX4',
  amount: '10.00',
}, chainConfig);

const header = algorand.encodePaymentHeader(payload, chainConfig);
```

Algorand uses atomic transaction groups:
- Transaction 0: Fee payment (unsigned, facilitator signs)
- Transaction 1: USDC ASA transfer (signed by user)

### Sui

```typescript
import { SuiProvider } from 'uvd-x402-sdk/sui';
import { getChainByName } from 'uvd-x402-sdk';

const sui = new SuiProvider();
const address = await sui.connect(); // Sui Wallet
const chainConfig = getChainByName('sui')!;

const payload = await sui.signPayment({
  recipient: '0x1234...', // 66-char Sui address
  amount: '10.00',
}, chainConfig);

const header = sui.encodePaymentHeader(payload, chainConfig);
```

Sui uses sponsored transactions:
- User creates and signs a programmable transaction block
- Facilitator sponsors gas (pays in SUI)
- User pays zero gas fees

### XRPL (XRP Ledger)

```typescript
import { XRPLProvider } from 'uvd-x402-sdk/xrpl';
import { getChainByName } from 'uvd-x402-sdk';

// Seed-based signer (Node.js / server-side)
const xrpl = new XRPLProvider({ seed: process.env.XRPL_SEED });
const address = await xrpl.connect(); // classic r-address
const chainConfig = getChainByName('xrpl-mainnet')!;

// Build + FULLY sign the Payment off-chain. Returns JSON: { signedTxBlob }
const payload = await xrpl.signPayment({
  recipient: 'rfADKkVXBNqK3z72tVSS3LVzAR3psYkonp', // classic r-address
  amount: '10.00',
}, chainConfig);

const header = xrpl.encodePaymentHeader(payload);
```

XRPL uses the **t54 "pre-signed Payment blob"** scheme:
- The client builds and FULLY signs a native XRP `Payment` off-chain (paying its own XRP fee)
- Only one field is sent to the facilitator: `{ "signedTxBlob": "<hex tx blob>" }`
- The facilitator decodes the blob to re-derive payer/amount/destination and submits it
- The Payment sets `LastLedgerSequence`, must NOT set `tfPartialPayment`, and must NOT use `SendMax`
- All payment-level fields (destination, amount, InvoiceID, SourceTag, Memo) come from the requirements

> Requires the optional peer dependency `xrpl` (`npm install xrpl`).

### Stellar

```typescript
import { StellarProvider } from 'uvd-x402-sdk/stellar';
import { getChainByName } from 'uvd-x402-sdk';

const stellar = new StellarProvider();
const address = await stellar.connect(); // Freighter wallet
const chainConfig = getChainByName('stellar')!;

const payload = await stellar.signPayment({
  recipient: 'GD3FWQ4QFSCO2F2KVXZPQWOC27CQHXHYCRCRRZBMWU3DNOZW2IIGOU54',
  amount: '10.00',
}, chainConfig);

const header = stellar.encodePaymentHeader(payload);
```

### NEAR

> **Important:** The SDK's `NEARProvider.signPayment()` only works with **injected wallets** (browser extensions).
> For **browser-redirect wallets** like MyNearWallet via `@near-wallet-selector`, you must use the popup flow below.

#### Option 1: Injected Wallet (Browser Extension)

```typescript
import { NEARProvider } from 'uvd-x402-sdk/near';
import { getChainByName } from 'uvd-x402-sdk';

const near = new NEARProvider();
const accountId = await near.connect(); // MyNearWallet browser extension
const chainConfig = getChainByName('near')!;

const payload = await near.signPayment({
  recipient: 'merchant.near',
  amount: '10.00',
}, chainConfig);

const header = near.encodePaymentHeader(payload);
```

#### Option 2: Browser-Redirect Wallet (Popup Flow) - Recommended

MyNearWallet via `@near-wallet-selector` is a browser-redirect wallet that requires a popup flow.
This is the recommended approach and works with the custom MyNearWallet deployment that supports NEP-366.

```typescript
import { setupWalletSelector } from '@near-wallet-selector/core';
import { setupModal } from '@near-wallet-selector/modal-ui';
import { setupMyNearWallet } from '@near-wallet-selector/my-near-wallet';
import '@near-wallet-selector/modal-ui/styles.css';

// Configuration
const NEAR_CONFIG = {
  usdcContract: '17208628f84f5d6ad33f0da3bbbeb27ffcb398eac501a31bd6ad2011e36133a1',
  recipientAccount: 'merchant.near',
  // Custom MyNearWallet with NEP-366 signDelegateAction support
  walletUrl: 'https://mynearwallet.ultravioletadao.xyz',
};

// Step 1: Initialize wallet selector
const selector = await setupWalletSelector({
  network: 'mainnet',
  modules: [
    setupMyNearWallet({ walletUrl: NEAR_CONFIG.walletUrl }),
  ],
});

const modal = setupModal(selector, {
  contractId: NEAR_CONFIG.usdcContract,
});

// Step 2: Connect wallet
modal.show(); // User selects wallet
// Wait for connection via selector.store.observable.subscribe()
const state = selector.store.getState();
const accountId = state.accounts[0].accountId;

// Step 3: Create payment with popup flow
async function createNearPayment(amount: string): Promise<string> {
  const amountRaw = Math.floor(parseFloat(amount) * 1_000_000); // 6 decimals

  // Get access key info and block height from RPC
  const [accessKeyInfo, blockInfo] = await Promise.all([
    getNearAccessKeyInfo(accountId),
    getNearBlockHeight(),
  ]);

  const nonce = accessKeyInfo.nonce + 1;
  const maxBlockHeight = blockInfo.blockHeight + 1000; // ~17 minutes

  // Build wallet URL for signDelegateAction
  const popupUrl = new URL(NEAR_CONFIG.walletUrl);
  popupUrl.pathname = '/sign-delegate-action';
  popupUrl.searchParams.set('receiverId', NEAR_CONFIG.usdcContract);
  popupUrl.searchParams.set('actions', JSON.stringify([{
    methodName: 'ft_transfer',
    args: {
      receiver_id: NEAR_CONFIG.recipientAccount,
      amount: amountRaw.toString(),
      memo: 'x402 payment',
    },
    gas: '30000000000000', // 30 TGas
    deposit: '1', // 1 yoctoNEAR
  }]));
  popupUrl.searchParams.set('callbackUrl', window.location.origin + '/near-callback');
  popupUrl.searchParams.set('meta', JSON.stringify({
    sender: accountId,
    nonce,
    maxBlockHeight,
    publicKey: accessKeyInfo.publicKey,
  }));

  // Open popup
  const popup = window.open(popupUrl.toString(), 'nearWallet', 'width=500,height=700');
  if (!popup) throw new Error('Popup blocked. Please allow popups.');

  // Wait for redirect with signedDelegateAction
  const signedDelegateAction = await new Promise<string>((resolve, reject) => {
    const checkInterval = setInterval(() => {
      if (popup.closed) {
        clearInterval(checkInterval);
        reject(new Error('Wallet popup closed'));
        return;
      }
      try {
        const url = popup.location.href;
        if (url.includes('signedDelegateAction=')) {
          clearInterval(checkInterval);
          popup.close();
          const params = new URLSearchParams(new URL(url).search);
          const errorCode = params.get('errorCode');
          if (errorCode) {
            reject(new Error(params.get('errorMessage') || errorCode));
            return;
          }
          resolve(params.get('signedDelegateAction')!);
        }
      } catch { /* cross-origin, keep waiting */ }
    }, 500);

    setTimeout(() => {
      clearInterval(checkInterval);
      if (!popup.closed) popup.close();
      reject(new Error('Popup timeout'));
    }, 300000); // 5 min timeout
  });

  // Return x402 payload
  return JSON.stringify({
    signedDelegateAction,
    network: 'near',
  });
}

// Helper: Get access key info from NEAR RPC
async function getNearAccessKeyInfo(accountId: string) {
  const rpcUrls = [
    'https://near.drpc.org',
    'https://rpc.mainnet.near.org',
  ];

  for (const rpcUrl of rpcUrls) {
    try {
      const response = await fetch(rpcUrl, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          jsonrpc: '2.0',
          id: 'dontcare',
          method: 'query',
          params: {
            request_type: 'view_access_key_list',
            finality: 'final',
            account_id: accountId,
          },
        }),
      });
      const data = await response.json();
      if (data.error) continue;

      const fullAccessKey = data.result.keys.find(
        (k: any) => k.access_key.permission === 'FullAccess'
      );
      return {
        nonce: fullAccessKey.access_key.nonce,
        publicKey: fullAccessKey.public_key,
      };
    } catch { continue; }
  }
  throw new Error('Failed to get NEAR access key info');
}

// Helper: Get block height from NEAR RPC
async function getNearBlockHeight() {
  const rpcUrls = [
    'https://near.drpc.org',
    'https://rpc.mainnet.near.org',
  ];

  for (const rpcUrl of rpcUrls) {
    try {
      const response = await fetch(rpcUrl, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          jsonrpc: '2.0',
          id: 'dontcare',
          method: 'block',
          params: { finality: 'final' },
        }),
      });
      const data = await response.json();
      if (data.error) continue;
      return { blockHeight: data.result.header.height };
    } catch { continue; }
  }
  throw new Error('Failed to get NEAR block height');
}

// Step 4: Encode payment header
function encodeNearPaymentHeader(payload: string): string {
  const parsed = JSON.parse(payload);
  const x402Payload = {
    x402Version: 1,
    scheme: 'exact',
    network: 'near',
    payload: {
      signedDelegateAction: parsed.signedDelegateAction,
    },
  };
  return btoa(JSON.stringify(x402Payload));
}

// Usage
const payload = await createNearPayment('10.00');
const header = encodeNearPaymentHeader(payload);
await fetch('/api/purchase', {
  headers: { 'X-PAYMENT': header },
});
```

See [402milly's full implementation](https://github.com/UltravioletaDAO/402milly/blob/main/frontend/src/services/x402-sdk.ts) for a production-ready example.

## Wagmi/RainbowKit

```typescript
import { useWalletClient } from 'wagmi';
import { createPaymentFromWalletClient } from 'uvd-x402-sdk/wagmi';

function PayButton() {
  const { data: walletClient } = useWalletClient();

  const handlePay = async () => {
    const paymentHeader = await createPaymentFromWalletClient(walletClient, {
      recipient: '0x...',
      amount: '10.00',
      chainName: 'base',
    });

    await fetch('/api/purchase', {
      headers: { 'X-PAYMENT': paymentHeader },
    });
  };

  return <button onClick={handlePay}>Pay $10</button>;
}
```

## Signing Wallet Adapters

Low-level signing primitives for server-side agents, CLI tools, and Open Wallet Standard wallets. These adapters implement EIP-191, EIP-712, and EIP-3009 (gasless USDC transfers).

### EnvKeyAdapter (Server / CLI / Agents)

Signs with a raw private key from the environment or constructor. **Never use in browser contexts.**

```typescript
import { EnvKeyAdapter } from 'uvd-x402-sdk';

// Option 1: Reads process.env.WALLET_PRIVATE_KEY
const wallet = new EnvKeyAdapter();

// Option 2: Explicit key
const wallet = new EnvKeyAdapter(process.env.MY_AGENT_KEY!);

console.log(wallet.getAddress()); // 0x...

// Sign EIP-3009 gasless USDC transfer
const auth = await wallet.signEIP3009({
  to: '0xRecipient...',
  amountUsdc: 1.00,
  network: 'base',
});
// auth contains: from, to, value, nonce, v, r, s, signature

// Sign arbitrary message (EIP-191)
const sig = await wallet.signMessage('Hello x402');

// Sign EIP-712 typed data
const result = await wallet.signTypedData(JSON.stringify({
  domain: { name: 'MyApp', version: '1', chainId: 8453 },
  types: { Order: [{ name: 'id', type: 'uint256' }] },
  primaryType: 'Order',
  message: { id: 42 },
}));
```

### OWSWalletAdapter (Open Wallet Standard)

Signs with a wallet kept in an [Open Wallet Standard](https://github.com/open-wallet-standard/core) vault. OWS stores the keys encrypted on disk and signs inside the library, so the key never reaches your process. Node only: `@open-wallet-standard/core` is a native module with prebuilt binaries for Linux (glibc) and macOS, x64 and arm64.

```bash
npm install @open-wallet-standard/core  # optional peer dependency, 1.4.2 or later 1.x
```

```typescript
import * as ows from '@open-wallet-standard/core';
import { OWSWalletAdapter } from 'uvd-x402-sdk';

const wallet = new OWSWalletAdapter(ows, {
  wallet: 'agent-treasury',               // name or id of the wallet in the vault
  passphrase: process.env.OWS_PASSPHRASE,  // or an OWS API key; this is also the default
  network: 'base',                         // chain used when the payload names none
  // vaultPath: '/path/to/vault',          // default: the OWS default (~/.ows)
});

const auth = await wallet.signEIP3009({
  to: '0xRecipient...',
  amountUsdc: 0.50,
  network: 'base',
});
```

What it guarantees, tested against `@open-wallet-standard/core` 1.4.2 with an ephemeral key imported into a temporary vault:

- For inputs `EnvKeyAdapter` signs, it signs the same bytes: messages, EIP-3009 on every EVM network of the registry, typed data with uint256 up to `2**256 - 1` given as numbers, decimal strings or hex (the lifecycle order's `salt` included), and EIP-1559, EIP-2930 and legacy transactions (EIP-155 or not).
- Integers are checked against their EIP-712 type before anything is signed. OWS itself signs `2**256` as a uint256 as if it were `0`; the adapter throws `INVALID_AMOUNT` instead.
- Every signature is recovered with ethers over the digest `EnvKeyAdapter` signs. One that does not recover to `getAddress()` is not returned.
- `signTransaction` takes the hex ethers serializes, an `ethers.Transaction`, or a transaction object with `from`. A `from` that is not this wallet is refused before signing. A transaction without a `chainId` is signed pre-EIP-155, as `EnvKeyAdapter` signs it.
- The passphrase is never in the adapter's `JSON.stringify` / `util.inspect` output nor in its errors.

It refuses (`INVALID_CONFIG`, nothing signed) some inputs that ethers signs:

- Typed data: an integer string with spaces; a bool that is not a boolean (`1`, `0`, `"true"`, `"false"`; ethers signs `"false"` as true); `uint` / `int` without a width; a `primaryType` that is not the root struct (ethers ignores `primaryType` and signs the root).
- Transaction objects (`ethers.Wallet` signs these): a `type` given as `'0x2'`, `'2'` or a bigint; `to: ''`; `data: ''`; and any key ethers' `Transaction.from` does not read, other than `from` and `hash`. The error names the key, and for `input` / `gas` it names the ethers field (`data` / `gasLimit`).

A `vaultPath` that does not exist is created by OWS, so a typo gives "wallet not found".

**Migrating from the old form.** Up to 2.100.0 the adapter took a wallet object with `accounts` (the `OWSWallet` type). That shape never worked with `@open-wallet-standard/core` 1.x. It still compiles but is deprecated, and `new OWSWalletAdapter(wallet)` now throws `INVALID_CONFIG`. If you wrapped the library in such an object, drop the wrapper and pass the module and the wallet:

```typescript
// before: new OWSWalletAdapter(createOWSWalletBridge(walletName, passphrase))
import * as ows from '@open-wallet-standard/core';
const wallet = new OWSWalletAdapter(ows, { wallet: walletName, passphrase });
```

### Custom Adapter

Implement the `SigningWalletAdapter` interface for your own signer:

```typescript
import type { SigningWalletAdapter, EIP3009Params, EIP3009Authorization } from 'uvd-x402-sdk';

class MyAdapter implements SigningWalletAdapter {
  getAddress(): string { /* ... */ }
  async signMessage(message: string): Promise<string> { /* ... */ }
  async signTypedData(typedData: string): Promise<{ signature: string; v: number; r: string; s: string }> { /* ... */ }
  async signEIP3009(params: EIP3009Params): Promise<EIP3009Authorization> { /* ... */ }
}
```

## ERC-8128 Signed Requests

Authenticate HTTP requests with a wallet instead of an API key. The SDK builds the RFC 9421 signature base, signs it with EIP-191 personal_sign, and produces the `Signature`, `Signature-Input`, and (for bodies) `Content-Digest` headers. Used by APIs that only accept wallet signing, like [Execution Market](https://execution.market).

Wire format is pinned by golden vectors (`src/erc8128.vectors.json`): `alg="eip191"`, keyid always lowercase (`erc8128:{chainId}:{address}`), params in the order `created;expires;nonce;keyid;alg`.

```typescript
import { createSignedFetch, EnvKeyAdapter } from 'uvd-x402-sdk';

// Auto-signing fetch: fetches a fresh nonce and signs every request
const signedFetch = createSignedFetch({
  wallet: new EnvKeyAdapter(),           // or privateKey: process.env.KEY!
  apiBase: 'https://api.execution.market',
  chainId: 8453,                          // Base (default)
});

const resp = await signedFetch('/api/v1/tasks', {
  method: 'POST',
  body: JSON.stringify({ title: 'test' }),
});
```

For manual control, sign a single request (the nonce is single-use — fetch one per request):

```typescript
import { fetchNonce, signRequestWithWallet, EnvKeyAdapter } from 'uvd-x402-sdk';

const wallet = new EnvKeyAdapter();
const nonce = await fetchNonce('https://api.execution.market');
const headers = await signRequestWithWallet(wallet, {
  method: 'POST',
  url: 'https://api.execution.market/api/v1/tasks',
  body: '{"title":"test"}',
  nonce,
});
// headers = { Signature, 'Signature-Input', 'Content-Digest' } — merge into your request
```

Also available: `signRequest` (raw private key) and `signRequestWithSigner` (callback-based, for browser wallets / out-of-process signers where the key never leaves the signer), plus `buildSignatureBase` / `buildSignatureParams` to reproduce the exact signed bytes externally.

## Escrow Pre-Auth (sign-on-assignment)

Build and sign the EIP-3009 `ReceiveWithAuthorization` that locks a bounty in the x402r AuthCaptureEscrow, packed as the raw-JSON `X-Payment-Auth` wrapper the facilitator's `/settle` expects. Used by marketplaces on the escrow rail (e.g. [Execution Market](https://execution.market)'s universal escrow).

The EIP-3009 nonce is `AuthCaptureEscrow.getHash(paymentInfo)`, which **includes the receiver** — the signature cryptographically commits to the chosen worker, so it can only be created AT ASSIGNMENT. The wire format is pinned by golden vectors (`src/escrow-preauth.vectors.json`) shared with the Python SDK and Execution Market's dashboard/mobile suites.

```typescript
import { buildEscrowPreAuth, EnvKeyAdapter } from 'uvd-x402-sdk';

// Escrow config as published by the marketplace server
// (e.g. Execution Market's GET /api/v1/h2a/payment-config).
const paymentAuth = await buildEscrowPreAuth(new EnvKeyAdapter(), {
  networkConfig: config.escrow.networks.base,
  network: 'base',                    // its chain_id must be the chain this SDK registers for it
  payerWallet: '0xPublisher...',
  workerWallet: '0xWorker...',        // escrow receiver — committed by the nonce
  bountyAtomic: '100000',             // $0.10 in 6-decimal USDC
  reviewDeadlineSec: taskDeadline,    // release window outlasts it
});
// Send as the X-Payment-Auth header (raw JSON, NOT base64).
```

Any `SigningWalletAdapter` works as the signer (only `signTypedData` is used); browser wallets can pass a minimal `{ signTypedData }` wrapper. Validation fails loud instead of falling back: incomplete network config, unknown tier, bounty outside the on-chain deposit limit ($100), or a `maxFeeBps` below the operator's 1300 bps all throw before anything is signed. What the config asserts is also checked against the SDK's own tables before signing, as in the Python SDK: the `chain_id` against the `network` you name (a registry name or `eip155:<id>`), the escrow, token collector and USDC against `ESCROW_CONTRACTS`, the operator against `ESCROW_OPERATORS`, `maxFeeBps` against the chain's ceiling in `ESCROW_MAX_FEE_BPS`, and the USDC EIP-712 domain (`usdc_domain_name` / `usdc_domain_version`) against the token's on-chain domain in `VERIFIED_USDC_DOMAINS`. A contradiction throws `INVALID_CONFIG`, and so do a `network` the SDK does not register and a chain without a row in each of the four tables, with or without `network`; name the network you expect to pay on, from your own code, never one read from the config. A server-published tier window must be an integer from 0 to its `ESCROW_TIER_WINDOW_MAX`, and `authorizationExpiry` at most `ESCROW_MAX_AUTHORIZATION_SEC` after now: past either, the SDK refuses, it never clamps. `computeEscrowNonce` is exported to reproduce `AuthCaptureEscrow.getHash` externally. It, the lifecycle order and `AdvancedEscrowClient` read `paymentInfo.salt` through `canonicalEscrowSalt` (also exported), so one escrow has one nonce and the wire always carries the salt as `0x` + 64 lowercase hex: a bigint, a safe integer, up to 32 bytes or a `0x`-hex string (a short or odd one is left-padded) are accepted, and a string with no `0x` (hex letters or not) or with whitespace around it is refused rather than guessed or trimmed.

On Robinhood Chain (`network: 'robinhood'` or `'eip155:4663'`) the escrow moves Paxos USDG, not USDC: the config's `usdc` is USDG (`0x5fc5360D0400a0Fd4f2af552ADD042D716F1d168`, 6 decimals) and its domain is `Global Dollar` / `1`, the row `VERIFIED_USDC_DOMAINS[4663]` holds. The escrow, token collector and operator are Arc's (x402r canonical escrow). Robinhood testnet (`46630`) has no escrow and is refused like any chain without rows.

## Batch Settlement (buyer)

The buyer side of the x402 `batch-settlement` scheme on EVM ([spec](https://github.com/coinbase/x402/tree/main/specs/schemes/batch-settlement)): the first paid request signs an ERC-3009 deposit into a payment channel plus a voucher, and every later request on that channel signs only the next cumulative voucher. Same API and the same golden vectors as the Python SDK's `uvd_x402_sdk.batch_settlement`.

```typescript
import { EnvKeyAdapter } from 'uvd-x402-sdk';
import { BatchSettlementClient, FileChannelStorage } from 'uvd-x402-sdk/batch-settlement';

const client = new BatchSettlementClient(new EnvKeyAdapter(), {
  storage: new FileChannelStorage('./channels.json'), // Node; MemoryChannelStorage by default
  maxDeposit: 1_000_000n,                             // the default: 1 USDC in atomic units
});

const prepared = await client.createPayment(accepted, { url }); // accepted = the 402's batch-settlement accept
const res = await fetch(url, { headers: { 'PAYMENT-SIGNATURE': prepared.header() } });
if (res.ok) await client.confirm(prepared, settleResponse.extra); // from the PAYMENT-RESPONSE header
```

A deposit is never above `maxDeposit`: the seller's `extra.minDeposit` is a target, and a deposit the next voucher needs above the cap throws `BatchSettlementError` with nothing signed. Only `eip155:*` networks and the ERC-3009 deposit are signed (`assetTransferMethod: 'permit2'` throws). `confirm` records previous cumulative + `chargedAmount` and never copies the seller's `channelState`; a mismatch leaves the local state untouched and resolves to `false`. If the payer may be an EIP-7702 delegated account (a Paybox wallet), pass `delegationResolver` (e.g. `rpcDelegationResolver(rpcUrl)`): the deposit authorization is then wrapped for ERC-1271 when the delegate needs it, and an unreadable chain refuses instead of signing plain. Not included: Permit2 deposits, the cooperative refund and the corrective-402 resync.

## Reputation (rater-authored ERC-8004)

Ratings the chain records as authored by your program's own rater wallet, relayed by the facilitator, each anchored by a small USDC payment from the rater to the rated wallet. One module for every program, the same contract and shared vectors as the Python SDK's `uvd_x402_sdk.reputation`. Integration in fifteen lines, the money rules, the outbox states and `!forgetme`: [`src/reputation/README.md`](src/reputation/README.md).

```typescript
import { Erc8004Client } from 'uvd-x402-sdk/backend';
import { Governor, SqliteRatingOutbox, describeNetHealth, messageRef, processRating } from 'uvd-x402-sdk/reputation';

const outbox = new SqliteRatingOutbox(db); // a better-sqlite3 Database (optional peer dependency), synchronous = FULL
const governor = new Governor(caps, describeNetHealth(), { store: outbox }); // caps: eight parameters, no defaults
const ref = messageRef('my-app:v1', streamId, messageId);
await outbox.enqueue({ ref, network: 'base', subject: wallet, streamId, value: 90, amount: 1000, viewerId });
await processRating(ref, { outbox, governor, client: new Erc8004Client(), rpc, signer, resolveAgent, buildFeedback });
```

The module never reads a key (it signs through the `signer` you pass), never pays a wallet whose agent it has not resolved and checked, refuses to sign any prepare that is not the exact rating asked for, stores the signed payment before broadcasting it and the signed rating before sending it, and once a rating is signed it only reads the chain until the deadline, and the delegate's own spent-nonce cell in the rater's storage, prove it did not land.

## Multi-Stablecoin (EVM)

```typescript
// Pay with EURC instead of USDC
const result = await client.createPayment({
  recipient: '0x...',
  amount: '10.00',
  tokenType: 'eurc', // 'usdc' | 'eurc' | 'ausd' | 'pyusd' | 'usdt'
});

// Check token availability
import { getSupportedTokens, isTokenSupported } from 'uvd-x402-sdk';

getSupportedTokens('ethereum'); // ['usdc', 'eurc', 'ausd', 'pyusd']
getSupportedTokens('base');     // ['usdc', 'eurc']
isTokenSupported('base', 'eurc'); // true
```

## Validity window (`validitySeconds`)

An EIP-3009 authorization can only be settled until `validBefore = now + validitySeconds`. A seller that settles **after** handing over the resource needs the authorization alive long enough for that settlement to land.

| Where | Scope | Default |
|---|---|---|
| `X402ClientConfig.validitySeconds` | every payment this client signs | `300` |
| `PaymentInfo.validitySeconds` | one payment; wins over the client | — |
| `maxTimeoutSeconds` in the seller's 402 | `client.fetch()` signs the seller's declared window | — |

```typescript
import { X402Client, DEFAULT_VALIDITY_SECONDS, MAX_VALIDITY_SECONDS } from 'uvd-x402-sdk';

// Every payment from this client stays settleable for 10 minutes...
const client = new X402Client({ defaultChain: 'avalanche', validitySeconds: 600 });

// ...except this one, which the seller settles in batches
const result = await client.createPayment({
  recipient: '0x...',
  amount: '1.00',
  validitySeconds: 1800,
});

DEFAULT_VALIDITY_SECONDS; // 300
MAX_VALIDITY_SECONDS;     // 3600
```

- A value that is not a whole number between 1 and `MAX_VALIDITY_SECONDS` throws `INVALID_CONFIG`: from the constructor for the client config, and before anything is signed for a single payment.
- `client.fetch()` signs the `maxTimeoutSeconds` the seller's 402 declares, clamped to 1–3600 s. When the 402 declares none, the client's window applies.
- The facilitator keeps a 6 s clock-skew grace, so the payer really has `validitySeconds - 6` seconds. It never rejects a window for being long.
- Before 2.91.0 the window was 300 s on Base and 60 s on every other EVM network, and there was no way to change it.

## AUSD on Solana (Token2022)

```typescript
import { SVMProvider } from 'uvd-x402-sdk/solana';
import { getChainByName } from 'uvd-x402-sdk';

const svm = new SVMProvider();
const chainConfig = getChainByName('solana')!;

// AUSD uses Token2022 program
const payload = await svm.signPayment({
  recipient: '5Y32Dk...',
  amount: '10.00',
  token: 'ausd', // Token2022 AUSD
}, chainConfig);

const header = svm.encodePaymentHeader(payload, chainConfig);
```

## Supported Networks

The tables list the 31 enabled entries returned by `getEnabledChains()` from
[`src/chains/index.ts`](src/chains/index.ts). BSC is registered but disabled and
is excluded; aliases do not add networks. This payment-network count is separate
from the ERC-8004 registry count. The NEAR escrow helpers additionally support
`near:testnet`, which is not a separate entry in this chain registry. Facilitator
availability is deployment-specific: check [`/supported`](https://facilitator.ultravioletadao.xyz/supported).

### EVM (19)

| Network | Chain ID | Tokens |
|---------|----------|--------|
| Base | 8453 | USDC, EURC |
| Ethereum | 1 | USDC, EURC, AUSD, PYUSD |
| Polygon | 137 | USDC, AUSD |
| Arbitrum | 42161 | USDC, AUSD, USDT |
| Optimism | 10 | USDC, USDT |
| Avalanche | 43114 | USDC, EURC, AUSD |
| Celo | 42220 | USDC, USDT |
| HyperEVM | 999 | USDC |
| Unichain | 130 | USDC |
| Monad | 143 | USDC, AUSD, USDT |
| Scroll | 534352 | USDC |
| SKALE Base | 1187947933 | USDC.e |
| SKALE Base Sepolia | 324705682 | USDC.e |
| HashKey Chain | 177 | USDC |
| HashKey Chain Testnet | 133 | USDC |
| Robinhood Chain | 4663 | USDG |
| Robinhood Chain Testnet | 46630 | USDG |
| Arc | 5042 | USDC, EURC |
| Arc Testnet | 5042002 | USDC, EURC |

> **Arc mainnet and testnet:** payment amounts use 6 decimals. USDC signs with the `USDC` / `2` domain; EURC (`0xbEf5…21c1` mainnet, `0x89B5…D72a` testnet) signs with `EURC` / `2` and its amounts are **euros**, not dollars (`tokenType: 'eurc'`, `usdPegged: false`). Native gas uses 18 decimals on the same balance. Use `arc` / `eip155:5042` for mainnet and `arc-testnet` / `eip155:5042002` for testnet. See [Arc usage and validation](docs/networks/arc.md).

> **HashKey Chain / USDC:** Use `hashkey` (177) or `hashkey-testnet` (133). Gas is HSK; payments use 6-decimal USDC. Mainnet's EIP-712 name is `Bridged USDC` and testnet's is `USD Coin`, both version `2`. HashKey USDT is unsupported because it has no EIP-3009. [Network configuration and measured domains](docs/networks/hashkey.md).

> **Robinhood Chain / USDG:** Robinhood Chain has no USDC — the settlement stablecoin is Paxos **USDG** (Global Dollar, 6 decimals, EIP-3009). Its on-chain `version()` getter reverts, so the EIP-712 domain `{ name: "Global Dollar", version: "1" }` can never be resolved on-chain. The SDK carries this domain in the chain config; when constructing `PaymentRequirements` yourself, send it in `extra`: `{ "name": "Global Dollar", "version": "1" }`. Use `tokenType: 'usdg'` (or the default, which resolves to USDG on these networks).

### SVM (2)

| Network | Tokens | Wallet |
|---------|--------|--------|
| Solana | USDC, AUSD | Phantom |
| Fogo | USDC | Phantom |

### Algorand

| Network | USDC ASA | Wallet |
|---------|----------|--------|
| Algorand | 31566704 | Lute, Pera |
| Algorand Testnet | 10458941 | Lute, Pera |

### Sui

| Network | Tokens | Wallet |
|---------|--------|--------|
| Sui | USDC, AUSD | Sui Wallet |
| Sui Testnet | USDC | Sui Wallet |

### XRPL

XRP Ledger settles in **native XRP** (6 decimals / drops) using the **t54 pre-signed Payment blob** scheme. The client builds and fully signs the Payment off-chain and sends `{ signedTxBlob }` to the facilitator. There is no stablecoin/token contract on XRPL. Use network ids `xrpl` (alias `xrpl-mainnet`) and `xrpl-testnet`. See [XRPL (XRP Ledger)](#xrpl-xrp-ledger) above for the `uvd-x402-sdk/xrpl` provider usage.

| Network | Asset | Network ID | Provider |
|---------|-------|------------|----------|
| XRP Ledger | XRP (native) | xrpl | `uvd-x402-sdk/xrpl` |
| XRP Ledger Testnet | XRP (native) | xrpl-testnet | `uvd-x402-sdk/xrpl` |

### Native Hedera (2)

| Network | Network ID | USDC token | Provider |
|---------|------------|------------|----------|
| Hedera | `hedera:mainnet` | `0.0.456858` | `uvd-x402-sdk/hedera` |
| Hedera Testnet | `hedera:testnet` | `0.0.429274` | `uvd-x402-sdk/hedera` |

Native Hedera supports x402 v2/exact with six-decimal USDC payments. HBAR pays
sponsor network fees only; these are native ledgers, not EVM chains 295/296.
See the [Hedera guide](docs/networks/hedera.md).

### Other

| Network | Wallet |
|---------|--------|
| Stellar | Freighter |
| NEAR | MyNearWallet |

## Facilitator Addresses

The SDK includes built-in facilitator addresses. You don't need to configure them.

```typescript
import { FACILITATOR_ADDRESSES, getFacilitatorAddress } from 'uvd-x402-sdk';

// Built-in addresses
FACILITATOR_ADDRESSES.evm;      // 0x103040545AC5031A11E8C03dd11324C7333a13C7
FACILITATOR_ADDRESSES.solana;   // F742C4VfFLQ9zRQyithoj5229ZgtX2WqKCSFKgH2EThq
FACILITATOR_ADDRESSES.algorand; // KIMS5H6QLCUDL65L5UBTOXDPWLMTS7N3AAC3I6B2NCONEI5QIVK7LH2C2I
FACILITATOR_ADDRESSES.stellar;  // GCHPGXJT2WFFRFCA5TV4G4E3PMMXLNIDUH27PKDYA4QJ2XGYZWGFZNHB
FACILITATOR_ADDRESSES.near;     // uvd-facilitator.near
FACILITATOR_ADDRESSES.sui;      // 0xe7bbf2b13f7d72714760aa16e024fa1b35a978793f9893d0568a4fbf356a764a
FACILITATOR_ADDRESSES['xrpl-mainnet']; // rfADKkVXBNqK3z72tVSS3LVzAR3psYkonp

// Or get by chain name
getFacilitatorAddress('algorand'); // KIMS5H6...
getFacilitatorAddress('base', 'evm'); // 0x1030...
getFacilitatorAddress('sui'); // 0xe7bbf...
getFacilitatorAddress('xrpl-mainnet'); // rfADKk...
```

## Backend

Payment headers follow one rule in Express, Hono and `createFetchPaywall`: send `X-PAYMENT`, `PAYMENT-SIGNATURE`, or both with the same value. Names are case-insensitive and surrounding HTTP spaces/tabs are ignored. Distinct values return **400** (`Conflicting payment headers`) before verification or settlement. Empty or malformed payment headers, including payments with no network in either `network` or `accepted.network`, return **400**; absent payment headers return **402**. The extractor returns `null` for invalid or conflicting headers. Standard v2 payments carry their network in `accepted.network`; a top-level string `network` takes precedence when present. Empty or whitespace-padded networks are invalid. Verification and settlement use the same parsed payment, including manual settlement.

```typescript
import {
  FacilitatorClient,
  create402Response,
  extractPaymentFromHeaders,
  buildPaymentRequirements,
} from 'uvd-x402-sdk/backend';

// Return 402 if no payment
app.post('/api/premium', async (req, res) => {
  const payment = extractPaymentFromHeaders(req.headers);

  if (!payment) {
    const { status, headers, body } = create402Response({
      amount: '1.00',
      recipient: process.env.RECIPIENT,
      resource: 'https://api.example.com/premium',
      chainName: 'base',
    });
    return res.status(status).set(headers).json(body);
  }

  // Verify first, then settle when you're ready to fulfill the request
  const client = new FacilitatorClient();
  const requirements = buildPaymentRequirements({
    amount: '1.00',
    recipient: process.env.RECIPIENT,
    resource: 'https://api.example.com/premium',
    chainName: 'base',
    x402Version: payment.x402Version,
  });

  const verifyResult = await client.verify(payment, requirements);
  if (!verifyResult.isValid) {
    return res.status(402).json({ error: verifyResult.invalidReason });
  }

  const settleResult = await client.settle(payment, requirements);
  if (!settleResult.success) {
    return res.status(500).json({ error: settleResult.error });
  }

  res.json({ data: 'premium content', txHash: settleResult.transactionHash });
});
```

To be listed in the facilitator's Bazaar after a paid call, flag the accepts as discoverable: `discoverable: true` in the options of `createHonoMiddleware()` or `createFetchPaywall()` writes `extra.discoverable: true` on every accept, in the 402 and in the requirements sent to `/verify` and `/settle`; the other `extra` fields (`name`, `version`) stay. `false` writes `discoverable: false`, overriding a hand-written `true`, as the Python SDK's `False` does (for the facilitator, `false` and no flag both mean "not listed"); without the option the accepts go out as given. Native Hedera accepts go out as given with either value: the facilitator allows only `feePayer` in their `extra`, so a Hedera settle is never listed. For one accept, or for `create402Response`, use `withDiscoverable(accept)` (`withDiscoverable(accept, false)` to opt out); it throws for a native Hedera accept. Neither modifies the object it is given. A `discoverable` that is not a boolean and an `extra` that is not a plain object throw when the paywall is built, before any request.

`createPaymentMiddleware()`, `createHonoMiddleware()` and `createFetchPaywall()` verify and settle automatically by default (`before-handler`). Use `settlementStrategy: 'manual'` if you need to control when settlement happens (e.g., settle only after confirming you can fulfill the request).

A buyer in a browser on another origin reads the terms of a v2 402, in the `PAYMENT-REQUIRED` header, only if the app's CORS exposes that header: list it in `Access-Control-Expose-Headers` (with `hono/cors`, `exposeHeaders: ['PAYMENT-REQUIRED']`) and send `Access-Control-Allow-Origin`. The 402 of `createHonoMiddleware` and `createFetchPaywall` sets no CORS header of its own; `create402Response` lists the header in its `headers` but sets no `Access-Control-Allow-Origin` (spread `getCorsHeaders(origin)` too).

### Astro, Next.js, Vercel and Cloudflare (`createFetchPaywall`)

A route that takes a `Request` and returns a `Response` gets the same paywall as `createHonoMiddleware`: same options, same answers, same code underneath. `createFetchPaywall(options)` returns a wrapper; the route it wraps runs only for a verified payment (settled first, unless `settlementStrategy: 'manual'`) and receives it as its second argument. Without a payment the route answers `402` with the accepts, and it never runs for a refused, unverifiable or already used one.

**Astro** (`src/pages/api/premium/[id].ts`, on-demand rendering with any adapter, e.g. `@astrojs/vercel`):

```typescript
import type { APIRoute } from 'astro';
import { createFetchPaywall } from 'uvd-x402-sdk/backend';

// Run on every request: a prerendered endpoint is called once, at build time, without a payment.
export const prerender = false;

const paywall = createFetchPaywall({
  accepts: [{
    network: 'base',
    asset: '0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913', // USDC on Base
    amount: '10000', // $0.01 (6 decimals)
    payTo: process.env.RECEIVING_ADDRESS as string,
  }],
});

export const GET: APIRoute = paywall(async (context, x402) => {
  return Response.json({ id: context.params.id, payer: x402.verifyResult.payer });
});
```

**Next.js** (App Router, `app/api/articles/[slug]/route.ts`):

```typescript
import { createFetchPaywall } from 'uvd-x402-sdk/backend';

const paywall = createFetchPaywall({ accepts: [/* as above */] });

export const GET = paywall(async (request: Request, x402, { params }: { params: Promise<{ slug: string }> }) => {
  const { slug } = await params;
  const settled = await x402.settle(); // the settle already made before the handler ran
  return Response.json({ slug, transaction: settled.transactionHash });
});
```

**Vercel Functions and Cloudflare Workers** take the `Request` itself; whatever else the platform passes (`env`, `ctx`) comes after the payment:

```typescript
import { createFetchPaywall } from 'uvd-x402-sdk/backend';

const paywall = createFetchPaywall({
  accepts: [{ network: 'base', asset: '0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913', amount: '10000', payTo: '0xYourWallet' }],
});

export default {
  fetch: paywall(async (request: Request, x402, env: Env, ctx: ExecutionContext) => new Response('paid content')),
};
```

- The route's first argument is the `Request`, or an object that carries it as `request` (Astro, SvelteKit, React Router). The handler gets that same first argument back, then the payment, then the rest.
- The advertised `resource` is `request.url`. Behind a proxy that rewrites the host, set `resource` in the accept.
- A facilitator receipt goes out as `PAYMENT-RESPONSE` on the response the handler returns, added to its own `Access-Control-Expose-Headers` and `Cache-Control` rather than replacing them; a `Response.redirect()` works too. In `'manual'` mode, a `settle()` that ends after the handler returned changes nothing in the response.
- Once a receipt exists, a handler that throws an `Error` gets a `500` that keeps the receipt headers, as Hono's default error handler answers one, and the error goes to `console.error`: the buyer may have paid, and the receipt is their proof. Such an error does not reach the framework's error reporting (Next.js `onRequestError`, a Sentry wrapper); catch it inside the handler if it must. The framework's own control flow passes through untouched: a thrown `Response` (React Router, Remix) is rethrown with the receipt headers, and SvelteKit's `redirect()` / `error()` and Next.js' `redirect()` / `notFound()` are rethrown as they are, so the receipt does not ride on them; to send it with a redirect, return `Response.redirect()` instead. Without a receipt every error reaches the framework as usual.
- The paywall answers every request that reaches it, `OPTIONS` included. If browsers on another origin pay, answer the preflight before the paywall (an `OPTIONS` export in Astro or Next.js, a method check in a Worker) and add `Access-Control-Allow-Origin` to what the route returns (`getCorsHeaders(origin)`).

### Stack key (services run by Ultravioleta DAO)

Services run by Ultravioleta DAO carry a per-service credential, the stack key, so that the facilitator's rate-limit policy does not answer them `429`. Everything in this SDK that calls the facilitator sends it as `X-UVD-Stack-Key`: the clients `FacilitatorClient` (and the two middlewares and `createFetchPaywall`), `Erc8004Client`, `BazaarClient`, `EscrowClient` and `AdvancedEscrowClient`, and the functions `anchorEvidence`, `availableBackends`, `streamTrafficEvents` and `getFacilitatorReceipt`, which take the same `stackKey` / `stackKeyHosts` options. It changes nothing else about a payment, and a facilitator that does not know the header ignores it.

- **Where it comes from:** the facilitator's operator issues one per service: `uvdsk_` followed by 43-128 base64url characters. The process receives it as `UVD_STACK_KEY` (read by default) or as the `stackKey` option, from a secret store, never from code.
- **Not for third parties:** if you integrate this SDK in your own product you have no key and need none. Leave both unset and no header is sent.
- **Only to a house facilitator:** the key goes over `https://` to `facilitator.ultravioletadao.xyz` and nowhere else, checked on the URL of every request. A request to any other host, or over plain `http://`, carries no header, whether the key came from the option or from `UVD_STACK_KEY`, and warns once, naming the host and never the key. `stackKeyHosts: ['facilitator-staging.example']` ADDS hosts (hostnames only, matched exactly); `facilitator.ultravioletadao.xyz` stays in. Plain `http://` is accepted only for `127.0.0.1` or `localhost`, and only when listed there. `EscrowClient`'s default base URL, `escrow.ultravioletadao.xyz`, is not the facilitator and gets the key only if listed.
- **The key does not follow redirects:** a redirect answered to a request that carries it fails with `StackKeyRedirectError` (exported), and the key is not sent again. Point the client at the facilitator's final URL.
- **A bad key never breaks a payment:** one leading BOM (U+FEFF), then spaces, tabs, CR and LF at both ends, are removed, and nothing else. A value that still does not match is not sent: the client warns once, without the value, and pays like any other client. The key never appears in a result, an error, a log line or a printed client.

## React

```tsx
import { X402Provider, useX402, usePayment } from 'uvd-x402-sdk/react';

function App() {
  return (
    <X402Provider config={{ defaultChain: 'base' }}>
      <PaymentPage />
    </X402Provider>
  );
}

function PaymentPage() {
  const { connect, isConnected, address } = useX402();
  const { pay, isPaying } = usePayment();

  if (!isConnected) {
    return <button onClick={() => connect('base')}>Connect</button>;
  }

  return (
    <button onClick={() => pay({ recipient: '0x...', amount: '10.00' })} disabled={isPaying}>
      {isPaying ? 'Processing...' : 'Pay $10'}
    </button>
  );
}
```

## Error Handling

```typescript
import { X402Error } from 'uvd-x402-sdk';

try {
  await client.createPayment(paymentInfo);
} catch (error) {
  if (error instanceof X402Error) {
    switch (error.code) {
      case 'WALLET_NOT_FOUND': // Install wallet
      case 'WALLET_CONNECTION_REJECTED': // User rejected
      case 'INSUFFICIENT_BALANCE': // Not enough USDC
      case 'SIGNATURE_REJECTED': // User cancelled
      case 'CHAIN_NOT_SUPPORTED': // Unsupported network
    }
  }
}
```

## Buyer policy — what this buyer is allowed to sign, decided before it signs

A catalog listing is a claim somebody else made about their own price. The `402`
that comes back from the actual request is the offer, and they can differ
legitimately: a seller may have repriced, and the listing may be a copy of a
copy. So the buying decision is made against **the offer in hand**, every time,
before anything is signed. Same contract the facilitator fixed in Rust
(`x402-reqwest`, release 2.25.0), so a buyer in either language refuses the same
payments for the same stated reasons.

```ts
import { X402Client, PurchasePolicy, PolicyRefusedError } from 'uvd-x402-sdk';

const USDC_BASE = {
  network: 'base',
  address: '0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913',
};

// create() DENIES any asset it was not given a ceiling for.
const policy = PurchasePolicy.create()
  .perPayment(USDC_BASE, 50_000n)      // 0.05 USDC, atomic units, bigint
  .cumulative(USDC_BASE, 1_000_000n)   // 1 USDC total, for this policy's life
  .onlyPay(['0xe4dc963c56979E0260fc146b87eE24F18220e545']);

const client = new X402Client({ defaultChain: 'base', policy });
await client.connectWithPrivateKey(process.env.PRIVATE_KEY!, 'base');

try {
  const res = await client.fetch('https://api.example.com/data', {
    // What the catalog advertised, if you read one. It is REPORTED, never a gate.
    advertised: { asset: USDC_BASE, amount: 10_000n },
    // Evaluating does not spend. This is where a settled payment gets recorded.
    onPaid: (approval) => client.policy.recordSpend(approval.asset, approval.amount),
  });
  const data = await res.json();
} catch (err) {
  if (err instanceof PolicyRefusedError) {
    switch (err.refusal.code) {
      case 'offer-expired':           // ask the seller for new terms
      case 'asset-not-budgeted':      // budget that asset
      case 'per-payment-limit':       // one payment is too big
      case 'cumulative-limit':        // the budget is spent
      case 'recipient-not-permitted': // not a payee you allowed
      case 'no-readable-offer':       // err.refusal.offered names the schemes
    }
  }
}
```

**Nothing changes for a caller who never writes a policy.** A client without one
holds `PurchasePolicy.permissive()`: this SDK had no budget before 2.89.0 and
switching one on silently would refuse payments consumers are making today. The
asymmetry is deliberate — whoever sits down to **write** a policy gets the
deny-by-default one. `maxAmount` is untouched and still runs before the policy.

### The fields

| field | type | meaning |
|---|---|---|
| `perPayment(asset, amount)` | `bigint`, atomic units | most this policy pays in ONE payment of that asset |
| `cumulative(asset, amount)` | `bigint`, atomic units | most it pays in that asset in TOTAL, for as long as it lives |
| `spent(asset)` | `bigint` | what has been recorded; **only `recordSpend` moves it** |
| `onlyPay([...])` | addresses | permitted recipients, canonicalised **by family** |
| `allowUnlistedAssets()` | boolean, **false by default** | whether an asset with no declared ceiling may be paid |

An `asset` is a `{ network, address }` pair, and both halves matter: the same
contract address on two networks is two different assets. Use the SDK chain name
(`'base'`), not the CAIP-2 string — the client resolves a v2 challenge's
`eip155:8453` to it, so one written policy covers both 402 dialects.

### The order of evaluation is part of the contract

The FIRST failing check is the one reported, because a caller branches on it.
Reporting `per-payment-limit` for an expired offer to a payee nobody allowed
would tell the caller to raise a ceiling when the real fix is to ask the seller
for new terms.

```
no-readable-offer → offer-expired → recipient-not-permitted
                  → asset-not-budgeted → per-payment-limit → cumulative-limit
```

The six are a closed kebab-case vocabulary (`PolicyRefusalCode`), typed as a
literal union so you branch without parsing English. There is no `other`: a
refusal a caller cannot interpret is one it will paper over. Each carries the
numbers that caused it — `requested`, `allowed`, `spent`, `wouldTotal`, `asset`,
`payTo`, `validUntil`, `now`, `offered[]`.

`asset-not-budgeted` runs **before** the ceilings on purpose. The ceilings are a
map, and a map has no opinion about a key it does not hold — which is exactly how
an unlisted token sails past a budget that looks complete. And the EVM signer
would have signed it: it takes its EIP-712 domain from the seller's own `extra`,
for a token and a network it has never seen.

### The seven rules

1. **Evaluating does not spend.** Signing can fail and a settlement can be
   refused; a limit that counted attempts would lock you out of money you never
   spent. `recordSpend` is a separate call, after the settlement resolved — use
   `onPaid` for it.
2. **A policy is never widened from inside an evaluation.** No method raises a
   ceiling: every builder returns a NEW policy and leaves the receiver exactly as
   strict as it was.
3. **No human confirmation when the policy already covers the operation.** A
   divergence from the listing is not, by itself, a refusal: an offer that costs
   more than the catalog said but sits inside an authorised policy is paid.
   Halting there would turn every ordinary reprice into a stop, and an agent that
   halts on ordinary commerce is one nobody can leave running. There is no
   confirmation hook on this path.
4. **A different asset is not the same price.** No numbers are compared across
   assets. An asset with no declared ceiling is **denied by default**; the
   permissive mode has to be asked for by name.
5. **A network name's case never decides anything** (`'Base'` and `'base'` are one
   network written twice), and **addresses are canonicalised by family, never with
   `toLowerCase()`.** Hex is
   folded; base58 (Solana, XRPL) is compared exactly. Folding a base58 address
   does not produce the same address spelled differently — it produces a string
   that is not an address, so an allowlist written in the seller's own spelling
   would never match. And in the dangerous direction, two distinct base58
   addresses can fold to the same lowercase string, letting in one nobody listed.
6. **`validUntil` is read from `extensions["offer-receipt/1"].info.validUntil`**,
   in Unix seconds. Absent means no declared expiry. Unreadable means absent,
   **never zero**: "the seller said something we could not read" must not become
   "this offer expired in 1970".
7. **`validUntil === now` still stands** — it is the last instant the offer is up.
   And an `accepts` with one unreadable entry **keeps** the readable ones and
   counts the others by scheme name, so a refusal says what the seller offered:
   `offered: ["batch-settlement","agent-pay"]`. Discovering a service keeps
   working even when buying it automatically does not.

Two more worth knowing: **a copy of a policy spends from the same purse** (a
client is copied per request, and a per-copy total would make a cumulative limit
meaningless), and **a corrupt purse reports the ceiling, never zero** — for money
the safe direction is to refuse.

### The scheme decides, and so does the asset

Two checks sit beside the policy on the buyer path, because approving a payment you
cannot honestly present is not an approval:

**Schemes.** `KNOWN_SCHEMES` is the vocabulary shared with the Rust facilitator's
closed `Scheme` enum and the Python SDK: `exact`, `upto`, `escrow`, `commerce`,
`fhe-transfer`. `CLIENT_PAYABLE_SCHEMES` is the subset this buyer path can sign —
`exact` alone, because the payload builder stamps `scheme: 'exact'` into everything
it produces. **Recognising a scheme is not being able to pay it:** a well-formed
`escrow` offer read as payable would be signed as `exact`, offering the seller a
payment under a scheme it never asked for. Either way the entry is excluded and
counted by its scheme name, which is what lets a refusal say where to go look.

**A missing `scheme` is unreadable, not `exact`.** Rust requires the field, and a
buyer that guessed would sign under a scheme the seller never named. This is
deliberately asymmetric with the **seller** side of this SDK, where a missing scheme
reads as `exact`: a seller is lenient about what it accepts, a buyer is strict about
what it signs.

**Assets.** The policy judges the offer's own `asset`, but the signature is built for
whatever `tokenType` resolves to on that chain, at that token's decimals. With USDC on
both sides they coincide. They do not have to — so an offer naming a different token
is refused rather than silently re-pointed, because which token to pay with is your
decision and guessing it from the seller's 402 is how a wallet signs for a token
nobody chose. Pass the `tokenType` that matches the offer.

### Deciding without a network stack

`decideOnChallenge(policy, challenge, offer, { now })` runs all six steps and is
callable directly, which is the point: a decision that can only be exercised by
driving a real HTTP client is a decision nobody tests. It takes the challenge
WHOLE — passing the offers alone is exactly what dropped a seller's `validUntil`
on the floor in Rust for a full commit with every unit test green. `now` is
passed rather than read, so a money decision can be pinned to an exact instant.

## `503` is not `402` — read the refusal before you re-sign

`402` and `503` say opposite things, and the difference is the buyer's money:

| status | meaning | what the caller must do |
|---|---|---|
| **402** | the payment was **rejected** | sign a **new** authorization |
| **503** | **no verdict was reached** | resend the **same** credential |
| **502** `upstream_rpc_unavailable` | the node never answered; nothing was broadcast | resend the **same** credential |
| **502** `settlement_unconfirmed` | broadcast, **and it may be mined** | **send nothing** — look up the hash |

Charging a `503` as a `402` makes the buyer sign and broadcast a second payment
for money that was never refused — and the first authorization is still
perfectly spendable. Every facilitator edge in this SDK therefore reports the
refusal as data:

```typescript
const result = await client.settle(payment, requirements);

if (!result.success) {
  if (result.retryable) {
    // Nothing was rejected. Do NOT ask for another signature.
    // result.status            -> 503
    // result.reason            -> 'holder_unknown' | 'forward_failed' | ...
    // result.retryAfterSeconds -> already clamped, never an hour
    // result.safeToReplay      -> true only if the facilitator proved nothing ran
  } else if (isSettlementUnconfirmed(result)) {
    // NOT a refusal: the transfer was broadcast and may already be mined.
    // Reconcile — never re-send.
    // result.transaction -> the hash, in that chain's own encoding
    // result.paymentId   -> the same id a successful settle would have printed
  } else {
    // A real refusal. result.errorReason says why.
  }
}
```

The same fields appear on `verify()`, `verifyAndSettle()`, every `Erc8004Client`
write, and the gasless escrow calls. `Erc8004LookupError` carries them as
getters.

### Why `reason` matters: the five are not interchangeable

The facilitator serialises every EVM write through one process — they share a
gas wallet whose nonce is allocated in memory. A task that does not hold that
lease forwards the write; when it cannot, it answers `503` + `Retry-After: 5` +
a `reason`.

| `reason` | did the write run? | replay the same request? |
|---|---|---|
| `holder_unknown` | no | yes |
| `forwarding_disabled` | no | yes |
| `forwarded_but_not_writer` | no | yes |
| `body_unreadable` | no | yes |
| `forward_failed` | **maybe** | **no** |

`forward_failed` is emitted *after* the write was handed over: the holder may
have executed it and the response been lost coming back. It is a timeout wearing
a status code. The SDK replays the first four automatically and never that one —
resolve it by **reading state**, with `getIdentityByOwner` (respecting its
404-vs-503 distinction) or `getRegisterStatus`. Re-POSTing an ambiguous mint is
what once created five duplicate agents.

Automatic replay is bounded and configurable:

```typescript
new FacilitatorClient({ retries: 0 });   // never replay; default is 2 extra attempts
```

`Retry-After` is honoured only up to `MAX_RETRY_AFTER_SECONDS` (15). A
misconfigured facilitator answering `Retry-After: 3600` would otherwise hang the
request for an hour.

### The two `502`s mean opposite things — branch on the body, not the status

`POST /settle` answers `502` for two situations that call for opposite moves:

| body `error` | `Retry-After` | did the money move? | retry? |
|---|---|---|---|
| `upstream_rpc_unavailable` | `30` | no, nothing was broadcast | **yes** |
| `settlement_unconfirmed` | **absent** | **maybe — it may be mined** | **never** |

`settlement_unconfirmed` is emitted when the transaction went out and no receipt
ever came back. Retrying it re-signs a **new** authorization with a **fresh
nonce**, which the chain accepts as a second, perfectly valid payment for the
same purchase — the buyer pays twice, in exactly the case the facilitator emits
this error to prevent. `authorizationState` does not stop it: the second
authorization is genuinely new.

So the status alone cannot decide. This SDK reads the body:

```typescript
import { isSettlementUnconfirmed, SETTLEMENT_UNCONFIRMED } from 'uvd-x402-sdk';

const result = await client.settle(payment, requirements);

if (!result.success && isSettlementUnconfirmed(result)) {
  // result.retryable  -> false. Do not resend, and do not ask for a signature.
  // result.transaction -> what to look up on chain
  // result.paymentId   -> matches the id a successful settle prints, so a
  //                       payment later found confirmed reconciles cleanly
  await reconcileOnChain(result.transaction);
}
```

`result.transaction` is **not always `0x`-prefixed** — Algorand prints base32 and
Solana base58. Pass it through verbatim; reformatting it makes it unpasteable in
an explorer, and pasting it is the entire remedy on offer.

The same reading applies to `Erc8004LookupError` (`POST /register` goes through
the same EVM path, so a mint can come back unconfirmed too) and to every gasless
escrow call. An explicit `retryable: false` in a facilitator body always wins
over the status — but only ever **downgrades**: a body claiming `retryable: true`
on a `402` will not make this SDK resend a genuinely refused credential. The one
exception is named, not read from a flag: `409 authorization_in_flight` is
`retryable` (see [Portable facilitator receipts](#portable-facilitator-receipts)).

Three independent signals stop a retry, because the cost of missing one is a
second payment: the explicit `retryable: false`, the named
`settlement_unconfirmed`, and — the general rule — **any 5xx body carrying a
transaction hash at all**, under any of `transaction`, `transaction.hash`,
`txHash`, `tx_hash` or `transaction_hash`. A hash in a *failure* means the
facilitator got as far as broadcasting, whatever it called the error, so that
last rule holds for codes that do not exist yet. It is the Python SDK's
anti-double-settle guard, adopted here.

### Middleware

`createPaymentMiddleware`, `createHonoMiddleware` and `createFetchPaywall` answer **503 with a
`Retry-After` header** — not `402`, not `500` — whenever the facilitator reached
no verdict, and keep answering `402` for genuine rejections.

An unconfirmed settlement is the one 5xx that goes out as **`500`, with no
`Retry-After`**: "stop" is the correct instruction when the transfer may already
be mining. The body carries `transaction`, `paymentId` and `retryable: false`, so
the buyer's client can reconcile instead of paying again.

An X-PAYMENT the facilitator already admitted for another request is answered
**`409`** (`authorization_already_settled`, `receipt_request_conflict`: it was
used, the handler does not run) or **`503` + `Retry-After`** while it is
`authorization_in_flight` — never `402` and never `500`. All three add
`PAYMENT-RESPONSE` to an existing `Access-Control-Expose-Headers` and `no-store`
to an existing `Cache-Control` instead of replacing them, and in `'manual'` mode
a `settle()` after the handler already answered no longer touches the sent
response.

## ERC-8004 Trustless Agents

Build verifiable on-chain reputation for AI agents and services. Supports **25 networks** (23 EVM + 2 Solana).

> Name Base as `'base'`. The old `'base-mainnet'` spelling is rejected by the facilitator
> (`400 Invalid network`); the SDK now rewrites it for you, but new code should use `'base'`.

On EVM networks, agent IDs are sequential numbers. On Solana, agent IDs are base58 pubkey strings. The `AgentId` type (`number | string`) handles both.

### EVM Networks (23)

ethereum, base, polygon, arbitrum, optimism, celo, bsc, monad, avalanche, scroll, skale-base, arc, ethereum-sepolia, base-sepolia, polygon-amoy, arbitrum-sepolia, optimism-sepolia, celo-sepolia, avalanche-fuji, skale-base-sepolia, arc-testnet, robinhood, robinhood-testnet

Arc (`arc`, `arc-testnet`) since 2.98.0, with the canonical registries on both; see
[ERC-8004 on Arc](docs/networks/arc.md#erc-8004-on-arc-2980).

Robinhood Chain accepts `robinhood` / `eip155:4663` and
`robinhood-testnet` / `eip155:46630` in `Erc8004Client` methods. Both spellings
resolve through `getContracts` and `isAvailable`; requests use the short name.
`ERC8004_CONTRACTS` is indexed by short name. Every EVM network in that table
also accepts its CAIP-2 identifier (for example `eip155:8453` for Base and
`eip155:5042` for Arc); only registered networks resolve locally.

| Network | Identity registry | Reputation registry | Validation registry |
| --- | --- | --- | --- |
| Robinhood (4663) | `0x8004A169FB4a3325136EB29fA0ceB6D2e539a432` | `0x8004BAa17C55a88189AE136b182e5fdA19dE9b63` | `0x8004Cc8439f36fd5F9F049D9fF86523Df6dAAB58` |
| Robinhood testnet (46630) | `0x8004A818BFB912233c491871b3d84c89A494BD9e` | `0x8004B663056A597Dffe9eCcC1965A193B7388713` | `0x8004Cb1BF31DAf7788923b405b754f57acEB4272` |

These registry deployments were measured on 2026-11-04. They do not establish a
FeedbackDelegate deployment: neither Robinhood network is advertised by
`supportsRelayedFeedback`. x402r escrow runs on Robinhood Chain (4663) only, with
USDG; see [Advanced Escrow](#advanced-escrow-advancedescrowclient). Robinhood
testnet has no escrow.

### Solana Networks (2)

solana, solana-devnet

### Usage

```typescript
import { Erc8004Client, AgentId } from 'uvd-x402-sdk/backend';

const erc8004 = new Erc8004Client();

// EVM: agent ID is a number
const identity = await erc8004.getIdentity('ethereum', 42);
console.log(identity.agentUri);

// Solana: agent ID is a base58 pubkey string
const solIdentity = await erc8004.getIdentity('solana', '8oo4dC4JvBLwy5...');
console.log(solIdentity.agentUri);

// Look up agent by wallet owner address
const byOwner = await erc8004.getIdentityByOwner('base-mainnet', '0xOwnerAddress...');
console.log(byOwner.agentId, byOwner.identity.agentUri);

// Get agent reputation
const reputation = await erc8004.getReputation('ethereum', 42);
console.log(`Score: ${reputation.summary.summaryValue}`);

// Submit feedback after payment
const result = await erc8004.submitFeedback({
  x402Version: 1,
  network: 'ethereum',
  feedback: {
    agentId: 42,
    value: 95,
    valueDecimals: 0,
    tag1: 'quality',
    proof: settleResponse.proofOfPayment,
  },
});
```

To respond to feedback, see
[Responses the chain attributes to the responder](#responses-the-chain-attributes-to-the-responder).

### Ratings the chain attributes to the rater

`submitFeedback()` above works, but the registry records `msg.sender` as the
author -- and on that route `msg.sender` is the **facilitator**. It is why 87,2%
of the reputation on Base (1.384 of 1.587 feedbacks) is attributed to one
wallet, which can also revoke it.

EIP-7702 fixes it without touching the registry: the rater delegates their own
EOA to a `FeedbackDelegate`, and the transaction is sent **to the rater's
address**, so the registry sees the rater while the facilitator still pays the
gas.

```typescript
import { Erc8004Client, supportsRelayedFeedback } from 'uvd-x402-sdk/backend';

const erc8004 = new Erc8004Client();

if (!supportsRelayedFeedback('base')) {
  // fall back to submitFeedback(); the facilitator is the author there
}

const prep = await erc8004.prepareRelayedFeedback({
  x402Version: 1,
  network: 'base',
  feedback: {
    agentId: 18896,
    value: 95,
    tag1: 'quality',
    rater: raterAddress, // who the chain will record as the author
  },
});

// 1. Sign with the RATER's key. WHICH value you sign depends on HOW you sign
//    it — get this wrong and you produce a well-formed signature that
//    authorises nobody, and the only symptom is `relay_bad_signature`.
//
//    `prep.digest` already carries the EIP-191 envelope. A raw key signs it as
//    a prehash; a wallet's personal_sign would add the envelope a SECOND time,
//    so wallets sign `prep.signingPayload` instead.
const signature = await account.sign({ hash: prep.digest! });   // raw key
// ...or, from a browser wallet:
//   const signature = await walletClient.signMessage({
//     account, message: { raw: prep.signingPayload! },
//   });

// 2. Only the first time this rater rates: point their EOA at the delegate.
const authorization = prep.delegated
  ? undefined
  : {
      chainId: prep.chainId, // 0 is EIP-7702's wildcard: valid on every chain
      address: prep.delegate!,
      nonce: prep.accountNonce!,
      ...(await signAuthorization(prep.chainId, prep.delegate!, prep.accountNonce!)),
    };

const result = await erc8004.submitRelayedFeedback({
  x402Version: 1,
  network: 'base',
  feedback: { agentId: 18896, value: 95, tag1: 'quality', rater: raterAddress },
  deadline: prep.deadline!, // short by design; past it, refused
  nonce: prep.nonce!,
  signature,
  authorization,
});
```

Pass the **same** feedback parameters, `deadline` and `nonce` back to
`submitRelayedFeedback()`. They are not redundant: the facilitator rebuilds the
registry calldata from them and refuses to relay anything the rater's signature
does not cover.

Available on the ten networks in `RELAYED_FEEDBACK_NETWORKS` -- the nine
mainnets with a deployed `FeedbackDelegate` (base, ethereum, polygon, arbitrum,
optimism, celo, bsc, monad, arc) plus base-sepolia. **Avalanche is not one of them
and is not waiting to become one**: its C-Chain rejects the transaction type
itself (`-32000 transaction type not supported`), so anchor the rating on a
chain that supports EIP-7702 -- the payment stays where it was made.
`arc-testnet` serves ERC-8004 reads but not this rail: no delegate is deployed
there, and `prepare` answers 400.

Requires facilitator v1.93.0+ for the mainnets (2.38.0+ for arc); base-sepolia since v1.74.0.

### Responses the chain attributes to the responder

A response to feedback goes through the same rail: the responder signs, the
facilitator pays the gas, and the registry records the responder.

```typescript
import type { TypedDataDefinition } from 'viem';
import { Erc8004Client } from 'uvd-x402-sdk/backend';
import { reputationChain } from 'uvd-x402-sdk/reputation';

const erc8004 = new Erc8004Client();
const chain = reputationChain('base')!; // the chain id and the delegate this SDK knows

const response = {
  x402Version: 1 as const,
  network: 'base' as const,
  agentId: 18896,
  responder: account.address,  // who the chain will record as the author
  clientAddress: raterAddress, // whose feedback is being answered
  feedbackIndex: 1,
  responseUri: 'ipfs://QmResponse',
};

const prep = await erc8004.prepareRelayedResponse(response);
if (!prep.success) throw new Error(prep.error); // e.g. 400 relay_response_needs_v4

// Read it before signing it: a wrong facilitator could send a token Permit, or
// somebody else's response. Integers come as strings and addresses checksummed,
// so account.address and raterAddress have to be checksummed.
const typedData = prep.typedData as unknown as TypedDataDefinition;
const message = typedData.message as Record<string, unknown>;
const asked = {
  registry: chain.reputationRegistry,
  agentId: String(response.agentId),
  clientAddress: response.clientAddress,
  feedbackIndex: String(response.feedbackIndex),
  responseURI: response.responseUri,
  responseHash: '0x' + '00'.repeat(32), // no responseHash was asked for
};
if (
  typedData.primaryType !== 'RelayedAppendResponse' ||
  typedData.domain?.chainId !== chain.chainId ||
  typedData.domain.verifyingContract !== response.responder ||
  Object.entries(asked).some(([field, value]) => message[field] !== value) ||
  !(Number(message.deadline) <= Date.now() / 1000 + 3600)
) {
  throw new Error('the facilitator asks to sign something else');
}
const signature = await account.signTypedData(typedData);

// Only while the responder's account is not delegated yet. It hands the account's
// code to the delegate: sign the chain and the address this SDK knows, never
// prep.chainId and prep.delegate.
const authorization = prep.delegated
  ? undefined
  : {
      chainId: chain.chainId,
      address: chain.delegate,
      nonce: prep.accountNonce!,
      ...(await signAuthorization(chain.chainId, chain.delegate, prep.accountNonce!)),
    };

const result = await erc8004.submitRelayedResponse({
  ...response, // the same parameters that went to prepare
  deadline: prep.deadline!,
  nonce: prep.nonce!,
  signature,
  authorization,
});
```

The example takes `delegated` and `accountNonce` from the facilitator. A program
that signs on its own should read the account's code and nonce from its own RPC
first.

It needs an EVM network whose `FeedbackDelegate` is v4; one still on v3 answers
`400 relay_response_needs_v4`. Anywhere else, Solana included, call the
registry's `appendResponse` from your own wallet.

`appendResponse()` is deprecated since 2.74.0 and never worked: the facilitator
requires `clientAddress` and the method has no parameter for it. Since 2.118.3 it
sends nothing. It still returns a `FeedbackResponse` with `success: false`, with
an `error` that names the two methods above and no `status`.

### The same thing on Solana, without a delegate

Solana reaches the same place by a shorter road, so it is a **different pair of
calls and a different network list**. The program's `give_feedback` instruction
already declares account 0 as `[signer, writable] client (feedback author)`, and
a Solana transaction carries several signatures natively: the rater signs as
`client`, the facilitator co-signs as fee payer. Nothing is delegated because
nothing has to be.

**`solana` never goes in `RELAYED_FEEDBACK_NETWORKS`.** That list drives
`/feedback/evm/*` and names chains with a deployed `FeedbackDelegate`; a Solana
rating sent there is a 400, and the entry would assert a delegate that was never
deployed and is not missing. Use `SOLANA_FEEDBACK_NETWORKS` /
`supportsSolanaFeedback()`.

```typescript
import { Erc8004Client, supportsSolanaFeedback } from 'uvd-x402-sdk/backend';
import { Transaction } from '@solana/web3.js';

const erc8004 = new Erc8004Client();

if (!supportsSolanaFeedback('solana')) {
  // fall back to submitFeedback(); the facilitator is the author there
}

const prep = await erc8004.prepareSolanaFeedback({
  x402Version: 1,
  network: 'solana',
  feedback: {
    agentId: '7xKXtg2CW87d97TXJSDpbD5jBkheTqA83TZRuJosgHkv', // the agent asset
    rater: raterPubkey,   // base58: who the chain will record as the author
    value: 87,
    valueDecimals: 0,
    score: 95,            // WITHOUT THIS the rating counts for nothing
    tag1: 'quality',
  },
});

// Sign the message as it came. Re-encoding it changes bytes the facilitator
// will compare, and it refuses to co-sign anything it did not build. It is a
// LEGACY transaction: `Transaction.from()`, not `VersionedTransaction`.
const tx = Transaction.from(Buffer.from(prep.transaction!, 'base64'));
tx.partialSign(raterKeypair);   // ...or a wallet: await wallet.signTransaction(tx)

const result = await erc8004.submitSolanaFeedback({
  x402Version: 1,
  network: 'solana',
  feedback: { /* exactly what went to prepare, rater included */ },
  transaction: tx.serialize({ requireAllSignatures: false }).toString('base64'),
});
```

`prep.feePayer` is the facilitator and `prep.rater` is the rater — that split is
the whole point. Submit before `prep.lastValidBlockHeight`: past it the network
drops the transaction, nothing is written and nothing is charged, and a resend
needs a fresh `prepare()` because the blockhash the rater signed over is gone.

**Set `score`.** It is optional on the wire and the ATOM Engine ignores an
unscored feedback: the transaction succeeds, the record lands on the agent, and
reputation stays at zero (`had_impact=false`) — and it is not retroactive.

Available on `solana` and `solana-devnet`. Requires facilitator v2.16.0+.

## `/accepts` Negotiation

Discover what the facilitator can settle before constructing payment authorizations. Used by Faremeter middleware and clients.

```typescript
import { FacilitatorClient } from 'uvd-x402-sdk/backend';

const client = new FacilitatorClient();

// Ask facilitator what it can settle
const enriched = await client.accepts([
  {
    scheme: 'exact',
    network: 'base-mainnet',
    maxAmountRequired: '1000000',
    resource: 'https://api.example.com/data',
    payTo: '0xMerchant...',
  },
]);
// enriched[0].extra now has feePayer, tokens, escrow config
```

## Escrow & Refunds

Hold payments in escrow with dispute resolution.

```typescript
import { EscrowClient } from 'uvd-x402-sdk/backend';

const escrow = new EscrowClient();

// Create escrow payment
const escrowPayment = await escrow.createEscrow({
  paymentHeader: req.headers['x-payment'],
  requirements: paymentRequirements,
  escrowDuration: 86400, // 24 hours
});

// Release after service delivery
await escrow.release(escrowPayment.id);

// Or request refund if service failed
await escrow.requestRefund({
  escrowId: escrowPayment.id,
  reason: 'Service not delivered',
});

// Query on-chain escrow state
const state = await escrow.getEscrowState({
  network: 'base-mainnet',
  payer: '0xPayer...',
  recipient: '0xRecipient...',
  nonce: '0x1234...',
});
```

## Advanced Escrow (AdvancedEscrowClient)

Full escrow lifecycle management for EVM chains. Supports both `ethers.Signer` and `SigningWalletAdapter` (EnvKey, OWS) for signing.

The SDK registers 14 EVM escrow networks in `ESCROW_CONTRACTS`: Base, Base Sepolia, Ethereum, Ethereum Sepolia, Polygon, Arbitrum, Optimism, Celo, Monad, Avalanche, SKALE Base, Arc, Arc Testnet and Robinhood Chain. SKALE Base (`1187947933`) uses the CREATE3 operator (`'v2'`). Arc and Arc Testnet use the x402r canonical escrow: there `release` sends `capture` and `refundInEscrow` sends `void`, which only returns the whole capturable amount. See [Escrow on Arc](docs/networks/arc.md#escrow-on-arc-2990). Robinhood Chain (chain ID `4663`) runs the same canonical escrow, with Arc's addresses and operator (`'v3'`); its token is Paxos USDG (`0x5fc5360D0400a0Fd4f2af552ADD042D716F1d168`), and `authorize` signs it under USDG's EIP-712 domain, `Global Dollar` / `1` (`USDC_DOMAIN_NAME` / `USDC_DOMAIN_VERSION`). Robinhood testnet (`46630`) has no escrow.

### With Private Key (ethers.Signer)

```typescript
import { AdvancedEscrowClient } from 'uvd-x402-sdk/backend';

const client = new AdvancedEscrowClient(process.env.PRIVATE_KEY!, {
  chainId: 8453, // Base
});
await client.init();

// Build payment info
const paymentInfo = client.buildPaymentInfo(
  '0xWorkerAddress...', // receiver
  '5000000',           // amount in atomic units ($5.00 USDC)
  'standard',          // tier: 'standard' | 'express' | 'premium'
);

// Authorize: lock funds in escrow
const auth = await client.authorize(paymentInfo);

// Release: capture escrowed funds to receiver
await client.release(paymentInfo);

// Or refund: return escrowed funds to payer
await client.refundInEscrow(paymentInfo);

// Query escrow state on-chain
const state = await client.queryEscrowState(paymentInfo);
```

### With SigningWalletAdapter (OWS)

```typescript
import * as ows from '@open-wallet-standard/core';
import { AdvancedEscrowClient } from 'uvd-x402-sdk/backend';
import { OWSWalletAdapter } from 'uvd-x402-sdk';

const wallet = new OWSWalletAdapter(ows, { wallet: 'agent-treasury', network: 'base' });
const client = new AdvancedEscrowClient(null, {
  wallet,
  rpcUrl: 'https://mainnet.base.org',
  chainId: 8453,
});
await client.init();

const paymentInfo = client.buildPaymentInfo('0xWorker...', '5000000', 'standard');
const auth = await client.authorize(paymentInfo);
```

### Gasless Operations via Facilitator

Release and refund can be executed through the facilitator (no gas required):

```typescript
// Gasless release
await client.releaseViaFacilitator(paymentInfo);

// Gasless refund
await client.refundViaFacilitator(paymentInfo);
```

Check `result.success` for the outcome. A failed release or refund can include
`transactionHash` when the facilitator supplies a valid EVM hash. Use it to look
up the receipt before treating the operation as complete or retrying it.

### Recovering an EXPIRED escrow

A release attempted after `authorizationExpiry` reverts with
`AfterAuthorizationExpiry`. It is widely believed — and this SDK's own comments
said so until now — that the funds are then movable only by the payer's
`reclaim()`. **That is false, and it is why stuck escrows were written off.**

From `AuthCaptureEscrow.sol`:

- `partialVoid` is `onlySender(paymentInfo.operator)` — the operator is the
  **facilitator**, not the payer — it sends the tokens **to the payer**, and it
  **never reads `authorizationExpiry`**. It works before expiry and after it.
- `reclaim` is `onlySender(paymentInfo.payer)` and gated on expiry. It is a
  payer's self-service escape hatch, which is why the facilitator does not
  expose it — not the only exit.

`refundViaFacilitator` sends `action: "refundInEscrow"`, which reaches
`partialVoid`. So a stuck escrow is recoverable with no gas, no payer, and no
regard for the expiry:

```typescript
const state = await client.queryEscrowState(paymentInfo);
if (state.capturableAmount !== '0') {
  const result = await client.refundViaFacilitator(paymentInfo, state.capturableAmount);
  if (!result.success && result.retryable) {
    // No verdict. The tokens are still in escrow — send it again.
  }
}
```

Widening the release window still matters: it is what pays the **worker**, and a
refund does not.

### Direct Charge (No Escrow)

```typescript
// Instant payment without escrow hold
await client.charge(paymentInfo);
```

## Commerce Scheme

The `'commerce'` scheme is a semantic alias for `'escrow'`, introduced for marketplace integrations (Execution Market, arbiter workflows). It uses the same contracts, ABI, and ERC-3009 flow as `'escrow'`.

```typescript
import type { X402Scheme } from 'uvd-x402-sdk';

// All three schemes are valid
const scheme: X402Scheme = 'commerce'; // or 'exact' or 'escrow'

// PaymentRequirements and X402 headers accept all schemes
const header = {
  x402Version: 2,
  scheme: 'commerce',
  network: 'eip155:8453',
  payload: { /* ... */ },
};

// Default behavior unchanged: buildPaymentRequirements() defaults to 'exact'
```

The facilitator's `/supported` endpoint advertises both `'escrow'` and `'commerce'` entries for all 11 escrow-capable networks (14 entries each).

## Bazaar Discovery

Register and discover paid x402 resources across the network.

The Bazaar is served by the facilitator itself under `/discovery/*`. No API key, no separate host.

```typescript
import { BazaarClient, bazaarExtension, isAlive } from 'uvd-x402-sdk/backend';

const bazaar = new BazaarClient();

// List resources. Every filter is applied server-side over the whole catalog,
// so `pagination.total` is the real number of matches -- filtering one page
// locally is not the same thing and will under-report.
const page = await bazaar.listResources({
  network: 'eip155:8453',
  health: 'alive',   // only endpoints a probe actually reached
  tier: 'vip',       // first_party | vip | verified | listed
  limit: 20,
});

for (const r of page.items) {
  console.log(r.url, r.health?.status, `${r.health?.latencyMs}ms`, r.curation?.label);
}
console.log(`${page.items.length} of ${page.pagination.total}`);

// Free-text search. The parameter is `q`; anything else is rejected with a 400.
const hits = await bazaar.listResources({ q: 'logs' });

// Routing filters. Each one is sent only when you pass it.
const posts = await bazaar.listResources({
  q: 'look up who owns a phone number, callable by an agent with a POST',
  method: 'POST',            // GET | POST | PUT | PATCH, sent uppercased
  maxPriceUsd: 0.05,         // price at most 5 cents
  hasInputSchema: true,      // only resources that declare their input
  kind: 'api',               // 'api' | 'content'
  excludeHost: 'tenjin.blog' // host names, comma-separated; not a URL, no port
});

// Walk the whole filtered catalog, one page at a time
for await (const r of bazaar.iterateResources({ health: 'alive' })) {
  if (isAlive(r)) console.log(r.url);
}

// Register a resource. Registration is open and rate limited.
await bazaar.registerResource({
  url: 'https://api.example.com/v1/generate',
  description: 'Generate images with AI',
  accepts: [{
    scheme: 'exact',
    network: 'eip155:8453',
    asset: '0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913',
    amount: '50000',
    payTo: '0x1234...',
    maxTimeoutSeconds: 60,
  }],
  metadata: { category: 'ai', tags: ['image'] },
  // How to call it (see bazaarExtension below). Without it the listing
  // says hasInputSchema: false.
  extensions: bazaarExtension({ method: 'POST', body: { prompt: 'a red fox' } }),
});

// Aggregate catalog metrics
const stats = await bazaar.getStats();
console.log(stats.total, stats.visible, stats.byHealth.alive);
```

Timestamps (`firstSeen`, `lastSeen`, `lastUpdated`, `health.lastChecked`) are Unix epoch **seconds**. Use `epochToDate()` to get a `Date`.

**Search length.** `q` can be up to 400 characters (`DEFAULT_MAX_SEARCH_LEN`), long enough for a request in natural language. Characters are counted as the facilitator counts them (code points: an emoji is one, not two). A longer `q` is refused before the request. Change the cap with `new BazaarClient({ maxSearchLen })`; against an older facilitator whose substring search takes at most 128 (up to 2.46.1, and some 2.47.0 builds), pass `maxSearchLen: MAX_SEARCH_LEN` to fail before the request instead of getting its 400. `getResourceByUrl()` searches with the URL's first 128 characters, which every facilitator accepts.

**Routing filters** (`maxPriceUsd`, `method`, `hasInputSchema`, `kind`, `excludeHost`) need facilitator 2.48.0 or later (some 2.47.0 builds have them and some do not). A facilitator without them (every one up to 2.46.1) answers each, as any query parameter it does not know, with a 400 that names it, so the client sends each of these only when you pass it: a call that sets none of them sends exactly what it sent before. A value you pass is sent or refused before the request, never dropped, by the rules the facilitator reads it with: `maxPriceUsd` is a number `>= 0`, sent in decimal (`1e-7` goes out as `0.0000001`) and refused if that takes more than 32 characters; `method` is `GET`, `POST`, `PUT` or `PATCH` in any case; `kind` is `api` or `content`; `excludeHost` is a host name, or up to 20 separated by commas, each matched with its subdomains, with no scheme, path or port. `null` counts as not passed.

**Registering with `extensions`.** `registerResource({ ..., extensions })` sends the object as the body's `extensions`, which the facilitator keeps as it comes: from `extensions.bazaar.info.input` the listing gets `hasInputSchema: true`, and it is found by `method: 'POST'` when that is what it declares. Pass the same `bazaarExtension(...)` you put in your 402. It must be a plain object of at most 16 KiB as JSON and 64 levels deep (the facilitator drops a bigger one without an error, so the client refuses it before the request). Without `extensions` the request body is exactly what it was. `extensions` only counts on a URL's first registration: registering a URL that is already in the catalog is answered with a 409 (`registerResource` throws) and leaves its record as it was, and the facilitator serves no public route that updates one. A URL listed without `extensions` does not gain them by registering again, so pass them the first time.

### Declaring your endpoint to the Bazaar (`bazaarExtension`)

A seller can tell the facilitator how its endpoint is called inside the 402 itself, with the `bazaar` extension of x402 v2 ([spec](https://github.com/coinbase/x402/blob/main/specs/extensions/bazaar.md)). The facilitator catalogs the endpoint from it. The method travels in `info.input.method` and the example body in `info.input.body`: that is what a facilitator needs to probe a POST endpoint with a POST instead of a GET. Pass the same object as `extensions` to `BazaarClient.registerResource()` (above) when you register the endpoint yourself.

```typescript
import { bazaarExtension, create402Response } from 'uvd-x402-sdk';

// POST (or PUT / PATCH) with a JSON body
const { status, headers, body } = create402Response(
  {
    amount: '0.05',
    recipient: '0xYourWallet...',
    resource: 'https://api.example.com/phone-lookup',
    chainName: 'base',
    x402Version: 2,
  },
  {
    extensions: bazaarExtension({
      method: 'POST',
      body: { phone: '+573001234567' },          // example body, required for POST/PUT/PATCH
      bodySchema: {                              // optional JSON Schema of the body
        type: 'object',
        properties: { phone: { type: 'string' } },
        required: ['phone'],
      },
      output: { example: { owner: 'ACME S.A.S.', carrier: 'Claro' } },
    }),
  }
);

// GET (or HEAD / DELETE) with query parameters
bazaarExtension({
  method: 'GET',
  queryParams: { city: 'Bogota' },
  output: { example: { city: 'Bogota', temperature: 18 } },
});
```

The result is `{ bazaar: { info, schema } }`: `info.input` (`type: "http"`, `method`, then `bodyType` and `body` for a body method, or `queryParams` for a query method, plus optional `headers`), `info.output` (`type`, default `json`, and `example`), and `schema`, the JSON Schema (draft 2020-12) that `info` validates against. `bodyType` is `json` (default), `form-data` or `text` (then `body` is a string). A body method without `body`, a query method with one, or a method the spec does not name (`CONNECT`, `OPTIONS`, ...) throws. `extensions` is a v2 field: `create402Response` throws if the response would be v1 rather than dropping it, and without `extensions` the body has no `extensions` key.

## x402 v2 requests (`buildVerifyRequestV2` / `buildSettleRequestV2`)

If your 402 advertises CAIP-2 networks (`eip155:8453`), you are speaking v2 and
must send the **v2 envelope**. `buildVerifyRequest` emits the v1 one and cannot
express v2:

```typescript
import { buildVerifyRequestV2 } from 'uvd-x402-sdk';

const body = buildVerifyRequestV2(
  payment.payload,
  { url: 'https://api.example.com/thing', description: 'Thing', mimeType: 'application/json' },
  { scheme: 'exact', network: 'eip155:8453', asset: '0x8335...', amount: '100000',
    payTo: '0xabc...', maxTimeoutSeconds: 300 }
);
```

| | v1 envelope | v2 envelope |
|---|---|---|
| top level | `{x402Version, paymentPayload, paymentRequirements}` | `{x402Version, paymentPayload, resource, accepted}` |
| network | plain name — `base` | CAIP-2 — `eip155:8453` |
| amount field | `maxAmountRequired` | `amount` |
| `resource` | URL **string** | **object** `{url, description, mimeType}` |

> **Do not mix levels.** Each version demands its own network format and its own
> envelope. A v2 payload inside a v1 envelope — or a plain network name inside a
> v2 request — matches no variant at the facilitator and fails with
> `data did not match any variant of untagged enum VerifyRequestEnvelope`, an
> error that names no field. If you see it, check the envelope shape first, not
> the fields inside it.

### The top-level `x402Version` names the ENVELOPE

`VerifyRequest.x402Version` is typed `1`, not `1 | 2`: it says which of the two
shapes above the body has, and `VerifyRequest` **is** the v1 shape. The payer's
own version stays where the payer put it, in `paymentPayload.x402Version`, and
the SDK never rewrites it.

```typescript
// A buyer that declares v2 while carrying plain network names — legal, and what
// a 402 advertising CAIP-2 invites.
const body = buildVerifyRequest({ x402Version: 2, scheme: 'exact', network: 'base', payload }, reqs);

body.x402Version;                 // 1  — the envelope is v1
body.paymentPayload.x402Version;  // 2  — the payer's marker, untouched
```

`resolveEnvelopeVersion` (and therefore the `'auto'` default) accepts a **v2
payload** as well as a v1 header. A v2 payload has no top-level `network` at all
— v2 moved the chain id into `accepted` — so `auto` reads it from there. Before
**2.79.0** it read only the top level and threw
`Cannot read properties of undefined` on exactly that shape, which is why
integrators were pinning `x402Version` instead of using the default.

A network with **no CAIP-2 form** cannot travel in a v2 body at all, so pinning
version 2 on one throws instead of building it — `xrpl-mainnet` is the case: its
v1 string *is* its network id. `auto` leaves those on v1, where they work, so
you only reach the throw by pinning. It names the network and the escape, which
the facilitator's `400` (`data did not match any variant of untagged enum`) does
not.

Until **2.79.0** the top level inherited `paymentHeader.x402Version`, so that
call emitted a body declaring `2` around a `paymentRequirements` — a v1 shape.
It was served correctly then and it is served correctly now: the facilitator's
envelope enum is untagged and matches on shape. But the facilitator already
reads that marker for one thing — choosing the hint in its `400`:

> `This body declares `x402Version: 2`. x402 v2 is a JSON object with
> `paymentPayload`, `resource` and `accepted`…`

So the first time such a body failed for an unrelated reason, the diagnosis sent
you to fix the wrong shape. If you were constructing a `VerifyRequest` by hand
with a `1 | 2` variable, that no longer type-checks — write `1`, or use
`buildVerifyRequestForVersion` and let it pick.

## Metrics and history (`getStats` / `getTransactions`)

```typescript
const stats = await client.getStats();
for (const row of stats.byNetworkAndAsset) {
  // Use the row's OWN decimals. USDC is 6 nearly everywhere and 18 on BSC —
  // scaling by a constant 6 overstates BSC volume by 10^12.
  console.log(row.network, row.settlesOk, row.volumeAtomic, row.decimals);
}

const recent = await client.getTransactions({ limit: 20, network: 'base' });
```

> **An index, not a ledger.** Records are written best-effort *after*
> settlement, so an outage loses rows while payments proceed — verify anything
> that matters against the transaction hash. Counting starts when the operator
> enabled the store, so earlier operations are **unknown, not zero**. And unless
> failure publishing is on, operations that error are not recorded at all, so a
> 100% success rate means "no failures were recorded".
>
> `getTransactions` has **no pagination**: it returns the newest N (capped at
> 200), walking back at most 30 days.

## Live Traffic Stream (`GET /events`)

The facilitator emits one Server-Sent Event per operation it handles, so you can
render or react to live traffic without polling. Works in Node 18+ and browsers —
it uses `fetch` and the response body stream rather than `EventSource`, so custom
headers work too.

```typescript
import { streamTrafficEvents } from 'uvd-x402-sdk';

for await (const event of streamTrafficEvents()) {
  console.log(event.kind, event.network, event.ok, event.tx);
}

// Only settlements on the chains you care about. The facilitator has NO
// server-side filter by network, so this runs client-side.
const controller = new AbortController();
const stream = streamTrafficEvents({
  networks: ['base', 'polygon'],
  kinds: ['settle'],
  signal: controller.signal,
});
for await (const event of stream) console.log(event.tx, new Date(event.ts));
```

Three properties decide how you should use this:

**It is lossy by design.** The facilitator will never slow down or fail a payment
to keep an observer in sync, so an event you were not connected for is gone.
Treat it as a live hint and use the chain as the source of truth — and note that
*absence of events is not evidence that nothing happened*. On a quiet rail the
only thing on the wire for minutes is a keepalive.

**Failed operations are not published.** Only operations that resolved emit an
event, so `ok: false` means "resolved and came back negative", never "blew up". A
stream that looks healthy is not proof that the rail is.

**Admission is bounded.** `/events` is public and unauthenticated, so it sheds
with HTTP 503 + `Retry-After` at subscriber capacity, and returns 404 when the
operator disabled it. Both throw `TrafficStreamError`, which carries `status` and
`retryAfter`. Iteration does **not** reconnect on its own: reconnect policy
belongs to you, because only you know whether a gap matters.

> **Match the canonical network slug.** `network` is the name `/supported` uses,
> which is not always the alias you may *send*. `skale` is accepted inbound, but
> events always say `skale-base`. Keying on the alias silently drops every event
> for that chain.

| Field | Notes |
|-------|-------|
| `ts` | Unix epoch **milliseconds** (not seconds) |
| `kind` | `'verify'` or `'settle'` |
| `network` | Canonical slug, same as `/supported` |
| `ok` | Resolved successfully? |
| `payer` / `amount` / `asset` | Omitted in `minimal` detail mode |
| `tx` | Present on `settle`, absent on `verify` — nothing settled yet |

## Facilitator Info

Query the facilitator for version, supported networks, and compliance data.

```typescript
import { FacilitatorClient } from 'uvd-x402-sdk/backend';

const client = new FacilitatorClient();

// Check version
const { version } = await client.getVersion();
console.log(`Facilitator: v${version}`);

// List supported networks
const supported = await client.getSupported();
for (const kind of supported.kinds) {
  console.log(`  ${kind.network} - ${kind.scheme}`);
}

// Check blacklist
const bl = await client.getBlacklist();
console.log(`Blocked addresses: ${bl.totalBlocked}`);

// Health check
const isHealthy = await client.healthCheck();
```

## Links

- [x402 Protocol](https://x402.org)
- [Ultravioleta DAO](https://ultravioletadao.xyz)
- [npm](https://www.npmjs.com/package/uvd-x402-sdk)
- [GitHub](https://github.com/UltravioletaDAO/uvd-x402-sdk-typescript)

## License

MIT

## DX402 — evidence that outlives the session

x402 settles payment on-chain forever but delivers the resource **once** and
keeps nothing. DX402 seals a copy of the response to the payer's own public key
— recovered from the payment signature itself — and anchors it. No registration,
no extra round trip: paying *is* publishing your encryption key.

### Seller: one call

```ts
import { anchorEvidence, evidenceHeader } from 'uvd-x402-sdk';

const result = await anchorEvidence(body, {
  paymentId, network: 'base', txHash,
  payer: payerAddr, payee: myAddr, payerKey: payerPubkey,
  sign: (digest) => myCustodian.sign(digest),   // a callable, not a key
});
res.setHeader('X-Durable-Evidence', evidenceHeader(result));
```

### Seller: from the paywall itself (`durable`)

`createFetchPaywall`, `createHonoMiddleware` and `createPaymentMiddleware`
(Express) take an opt-in `durable`. With it, a paid `2xx` answer that the
handler did not anchor itself is captured once, sealed and anchored through
`anchorEvidence`, and goes out with `X-Durable-Evidence`:

```ts
import { TypedDataEncoder, getBytes } from 'ethers';
import { createFetchPaywall, type DurableEvidenceContext } from 'uvd-x402-sdk/backend';
import { caip2ToChain, getChainByName, payerKeyFromEvmSignature } from 'uvd-x402-sdk';

const TRANSFER_WITH_AUTHORIZATION = {
  TransferWithAuthorization: [
    { name: 'from', type: 'address' }, { name: 'to', type: 'address' },
    { name: 'value', type: 'uint256' }, { name: 'validAfter', type: 'uint256' },
    { name: 'validBefore', type: 'uint256' }, { name: 'nonce', type: 'bytes32' },
  ],
};

// The key behind an EIP-3009 USDC payment: recovered from the signature over the
// digest the buyer signed, with the token domain of the chain registry.
const evmPayerKey = ({ payment }: DurableEvidenceContext) => {
  const payload = payment.payment.payload;
  if (!('authorization' in payload)) return undefined; // not an EVM payment: skipped
  const network = payment.requirements.network;
  const chain = getChainByName(caip2ToChain(network) ?? network);
  if (!chain) return undefined;
  const digest = TypedDataEncoder.hash(
    { name: chain.usdc.name, version: chain.usdc.version, chainId: chain.chainId, verifyingContract: payment.requirements.asset },
    TRANSFER_WITH_AUTHORIZATION,
    payload.authorization,
  );
  return payerKeyFromEvmSignature(payload.signature, getBytes(digest));
};

const paywall = createFetchPaywall({
  accepts,
  durable: {
    payerKey: evmPayerKey,   // Solana: ({ payment }) => payerKeyFromSolanaAddress(payment.verifyResult.payer!)
    maxBodyBytes: 64 * 1024, // default ANCHOR_MAX_REQUEST_BYTES
    timeoutMs: 5000,         // default DURABLE_DEFAULT_TIMEOUT_MS
  },
});
```

A wrong digest does not throw: it recovers another valid key, and the evidence
would be sealed to it. `src/backend/durable-evidence.test.ts` checks this
derivation against a signature made with a synthetic key.

Without `durable` nothing changes and nothing is anchored. It anchors only a
payment this request settled with a transaction hash (`'manual'`: once
`x402.settle()` resolved successfully before the answer); a replayed settle, or
one whose receipt is `pending`, `unknown` or `rejected`, is not anchored. The body is read once
and held at most `maxBodyBytes`; past that, past `timeoutMs`, for an event
stream, for a body already locked or read, or when the handler's own stream
fails, the response goes out whole and unchanged except for a skip notice in
the header, and nothing is anchored. A failed anchor is a skip notice too: the
response and the payment stand. A `HEAD`, a non-`2xx` answer and a response that
already has `X-Durable-Evidence` are left alone. Every field of `durable` but
`payerKey`, `maxBodyBytes` and `timeoutMs` is the `anchorEvidence` option of the
same name; `facilitator` defaults to the paywall's facilitator.

The skip notices the paywall adds, besides those of `anchorEvidence`:

| `skipped` | When |
|---|---|
| `no_payer_key` | `payerKey` returned `undefined` or an empty key, or threw |
| `too_large` | the body is over `maxBodyBytes` (declared or read) |
| `not_capturable` | an event stream, a body already sent, a chunk that is not bytes, or a handler stream that failed |
| `timeout` | capture, `payerKey`, upload or anchor did not finish within `timeoutMs` |
| `anchor_failed` | the anchor failed |

In Express, the answer is held from the handler's `end()` until the anchor
returns (at most `timeoutMs`). In that window `res.headersSent` and
`res.writableEnded` are `true`, a further `write()` is refused as a write after
end, a further `end()` only queues its callback, and headers can no longer be
set: the paid answer goes out as the handler ended it. A close the server asks
for in that window without an error (`res.destroy()` or `req.socket.destroy()`,
which is what Express's final handler does on an error once headers are sent)
waits until the body is written and then closes the connection. A close with an
error, or one once the connection can no longer write, is not held. A client
that hangs up its side during the window does not get the body: the window
lengthens (up to `timeoutMs`) the time in which that happens.

**It never throws.** Every failure resolves to `result.skipped`, because
evidence is an addition to the payment path and must never be a gate in front of
it. An unreachable facilitator costs the receipt, never the sale.

`sign` takes a **callable rather than a private key** so a custodian can sign:
it receives the 32-byte digest and returns a signature without the seed ever
leaving it.

### Buyer: come back months later

```ts
import { recoverEvidence, evidenceFromHeaders } from 'uvd-x402-sdk';

const evidence = evidenceFromHeaders(res.headers);
const body = await recoverEvidence(evidence, myPrivateKey);
```

This needs permission from nobody. The ciphertext was sealed to the wallet that
paid, so recovery is arithmetic rather than an access-control decision anyone
could refuse. The `contentHash` check runs automatically and throws
`ContentHashMismatch` — it is what catches a seller who anchored something other
than what it served.

### `verified` vs `signed` — read this before you branch on either

Since facilitator **1.87.0** a signature alone does not make an anchor final:

| field | means | supersedable by |
|---|---|---|
| `verified: true` | the **chain** confirmed this address is the payee | nothing — final |
| `signed: true` | the claimant controls the address it *declared* | a verified anchor |
| neither | anyone could have written it | either of the above |

To reach `verified` you must send `proofOfPayment`. Without it the facilitator
has checked no chain and answers `notVerifiedReason: "dx402_proof_missing"` —
your signature was still accepted (`signed: true`), authorship simply was not
certified.

Why the split: `verified` was previously decided against the `payee` field *in
the request*, which the caller supplies. Proving "I control the address I typed
into my own request" was enough to own a stranger's evidence permanently.

### Choosing where evidence is stored

```ts
import { availableBackends } from 'uvd-x402-sdk';

for (const b of await availableBackends()) {
  console.log(b.id, b.retention, b.revocable ? 'deletable' : 'IRREVERSIBLE');
}

await anchorEvidence(body, { ...opts, storage: 'ipfs-private' });
```

Ask rather than assume: what exists depends on the deployment, and you may be
pointed at a facilitator that is not ours. `revocable: false` means the
`retentionUntil` in the **signed** receipt cannot be honoured — on public IPFS,
unpinning removes the facilitator's copy, not the network's.

### Bringing your own storage

By default the sealed envelope travels **inside** the anchor request and the
facilitator stores it — nothing to set up, and bounded by the request limit
below. Pass `upload` and the ciphertext goes to your own sink instead; the
request then carries only the pointer, so that request limit no longer applies
to your body.

```ts
await anchorEvidence(body, {
  ...opts,
  // called with the SEALED bytes, never the plaintext
  upload: async (sealed) => {
    await myBucket.put(key, sealed);
    return `s3+https://cdn.example.com/${key}`;   // what the buyer dereferences
  },
});
```

`upload` is a **callable, not a precomputed pointer**, for the same reason
`sign` is: the SDK has to seal first — the buyer must be able to decrypt — and
only then is there anything to upload.

Three things worth knowing:

- **Sealing is not skipped.** You receive real ciphertext, not the body. The
  facilitator still cannot read a `direct`-mode envelope either way; what
  changes is who pays for durability and who can delete it.
- **The signature covers your pointer.** The facilitator verifies against the
  pointer in the request, so `anchorEvidence` signs the one you returned. Doing
  this by hand with `sellerDigestFor` means passing the pointer as its fifth
  argument — signing `''` next to a real pointer throws nothing and leaves the
  anchor permanently *provisional*.
- **A failed upload is a skip, never a failed sale.** If your sink throws or
  hands back an empty pointer, the result is `skipped: 'anchor_failed'` with
  `stage: 'upload'` and the payment is untouched.

### Limits

- Inline anchors cap at **64 KiB of request** (~47 KB of plaintext); the SDK
  returns `skipped: 'too_large'` before touching the network. This bound is a
  property of the *request*, so it does not apply when you supply your own
  storage with `upload` — the ciphertext never travels through the anchor call.
- Anchoring with `retention: 'permanent'` is **irrevocable**.
- On Solana, `verified` is not reachable yet — the on-chain gate cannot read
  that payment, so `signed: true` is the honest maximum.

Full guide: [DX402.md](https://github.com/UltravioletaDAO/x402-rs/blob/main/docs/DX402.md)

## Portable facilitator receipts

Arc mainnet/testnet exact USDC/EURC and native Hedera USDC v2 support additive
facilitator receipts: network, asset, atomic amount, payTo, request hash,
settlement ID, status and refusal reason. Persist purchase context before sending
the authorization and reuse it after uncertainty. Payment confirmation does not
prove merchant delivery. See [the receipt guide](docs/facilitator-receipts.md).

Every `/verify` and `/settle` carries an `Idempotency-Key`, the same one for both
calls of a payment and for their retries: `verifyAndSettle`, both middlewares and
`createFetchPaywall` create one per payment, and `verify`/`settle` accept `{ idempotencyKey }`
(`createIdempotencyKey()`). The facilitator returns an admitted payment's original
answer (`SettleResponse.replayed`, from `Idempotent-Replayed: true`) only to that
key or to the buyer's `X-UVD-Purchase`; a resend without them is
`authorization_already_settled`, `authorization_in_flight` or
`receipt_request_conflict`, and the SDK never serves it again.
Funded EURC payments settled on Arc mainnet (x402 v1/v2, 2026-09-22); Arc testnet funded acceptance is pending.
