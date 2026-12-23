# `sbtc` 0.4.0

> **Migration notice:** Use [V2 deposits](#v2-deposits) for new deposits. Mainnet
> signers have moved the peg wallet to a protocol V2 signer key set.

A helper package for interacting with sBTC from JavaScript/TypeScript.

- [Installation](#installation)
- [V2 deposits](#v2-deposits)
  - [Migrating from V1](#migrating-from-v1)
- [Overview](#overview)
  - [sBTC](#sbtc)
    - [Architecture](#architecture)
    - [Deposit Flow](#deposit-flow)
    - [Withdraw Flow](#withdraw-flow)
  - [`sbtc` Package](#sbtc-package)
- [Examples](#examples)
  - [V2 deposits](#v2-deposits-1)
  - [`SbtcApiClientMainnet` / `SbtcApiClientTestnet` / `SbtcApiClientDevenv`](#sbtcapiclientmainnet--sbtcapiclienttestnet--sbtcapiclientdevenv)
- [API](#api)
  - [`buildSbtcDepositAddressV2`](#buildsbtcdepositaddressv2)
  - [`SbtcApiClientMainnet` / `SbtcApiClientTestnet` / `SbtcApiClientDevenv`](#sbtcapiclientmainnet--sbtcapiclienttestnet--sbtcapiclientdevenv-1)

## Installation

```bash
npm install sbtc
```

## V2 deposits

The V1 deposit builders were removed in 0.4.0. Use the explicit `V2` builders for new
deposits:

| Export | Purpose |
| ------ | ------- |
| `buildSbtcDepositScriptV2` | Build the deposit leaf from recipient metadata, signer identity keys and signature threshold. |
| `buildSbtcDepositTrV2` | Combine the deposit and reclaim leaves into a Taproot output. |
| `buildSbtcDepositAddressV2` | Build an address, original scripts and metadata for a wallet-funded deposit. |
| `buildSbtcDepositTxV2` | Build an unfunded transaction containing the deposit output. |
| `buildSbtcReclaimTxV2` | Build a reclaim transaction from the original deposit and reclaim scripts. |

Each builder exports its corresponding options type:
`SbtcDepositScriptV2Options`, `SbtcDepositTrV2Options`,
`SbtcDepositAddressV2Options`, `SbtcDepositTxV2Options`,
`SbtcReclaimTxV2Options`.

The clients add `fetchSignerKeySet()`, returning the exported `SbtcSignerKeySet`
shape: compressed `signerIdentityKeys` and `signaturesRequired`. Pass these to
the V2 builders instead of a V1 aggregate public key.

`notifySbtc()` accepts the V2 builders' recipient and maximum-fee metadata.
`SbtcApiNotifyResponse.version` optionally identifies a response as `'v1'` or `'v2'`.

See the [V2 deposit and reclaim examples](#v2-deposits-1).

### Migrating from V1

| V1 | V2 |
| -- | -- |
| `buildSbtcDepositScript`, `buildSbtcDepositTr`, `buildSbtcDepositAddress`, `buildSbtcDepositTx` | Use the corresponding function with a `V2` suffix. |
| `sbtcDepositHelper` selects UTXOs, fees and change. | Use `buildSbtcDepositAddressV2` and let the wallet fund the deposit. There is no V2 funding helper. |
| `fetchSignersPublicKey()` returns one aggregate `signersPublicKey`. | `fetchSignerKeySet()` returns `signerIdentityKeys` and `signaturesRequired`; the SDK derives the Bitcoin signing keys. |
| `fetchSignersAddress()`, `buildSbtcReclaimScript()` | No replacement. The V2 builders return the `reclaimScript`. |
| Recipient and maximum fee are embedded directly in the deposit script. | The script commits to their hash; retain `stacksAddress` and `maxSignerFee` and pass them to `notifySbtc()`. |
| `buildSbtcReclaimTx()` rebuilds the deposit from its parameters. | `buildSbtcReclaimTxV2()` takes the original `depositScript` and `reclaimScript`, not the current signer set. |

```diff
- import { buildSbtcDepositAddress } from 'sbtc';
+ import { buildSbtcDepositAddressV2 } from 'sbtc';

+ const signerSet = await client.fetchSignerKeySet();
+
- const deposit = buildSbtcDepositAddress({
+ const deposit = buildSbtcDepositAddressV2({
     ...commonDepositOptions,
-   signersPublicKey: await client.fetchSignersPublicKey(),
+   ...signerSet,
  });
```

`commonDepositOptions` contains the network, recipient and reclaim key.
Let the wallet fund and broadcast to `deposit.address`, then pass the finalized
transaction, actual deposit output index and builder metadata to `notifySbtc()`.
The reclaim delay remains relative to the deposit's Bitcoin confirmation, with
the same 950-block default.

Existing V1 deposits must still use the V1 reclaim builder, `buildSbtcReclaimTx`; changing
builder versions does not convert an already-funded deposit. Pass the values of the original
deposit, because the default `reclaimLockTime` changed between releases.
`fetchDeposit({ txid, vout })` returns them as `parameters.lockTime`, `parameters.maxFee` and
`depositScript`. Take `signersPublicKey` from that script (`depositScript.slice(-66, -2)`),
not from the registry.

## Overview

### sBTC

#### Architecture

- **Bitcoin:** The original funds are sourced from Bitcoin. A depositor sends these funds to a group of signers, which manage a (rotating) multisignature address formatted for sBTC transactions.
- **sBTC API (Emily):** This API is responsible for tracking deposits and notifying the signers about pending deposits.
- **Stacks:** The network where sBTC is minted. Once the deposit is confirmed, the signers mint the corresponding amount of sBTC to the depositor's specified address on the Stacks network.

#### Deposit Flow

- **Create Deposit (Bitcoin) Transaction:**
  - Structure a Bitcoin transaction to send funds to the group of signers.
  - Use a specialized format that includes:
    - **Deposit Script**: Identifies which _Stacks address_ the sBTC will be minted to and what the _maximum fee_ (in satoshis) the signers may take in exchange for minting.
    - **Reclaim Script**: Allows the sender to reclaim their funds if the transaction is not processed by the signers.
- **Sign and Broadcast the Transaction:**
  - Sign the transaction with the sender's private key.
  - Broadcast the transaction to the Bitcoin network (Bitcoin Regtest for Stacks Testnet).
- **Notify the sBTC API (Emily):**
  - Inform the API about the transaction by submitting its details.
    This step ensures that the signers are aware of the deposit and can track it.
- **Processing by Signers:** (_no action required_)
  - The signers retrieve and verify the deposit transaction from the Bitcoin blockchain.
  - Once verified, the signers mint the equivalent amount of sBTC on the Stacks network.
- **Receive sBTC (Stacks):** (_no action required_)
  - The minted sBTC is sent to the depositor's designated Stacks address, completing the deposit process.
  - sBTC is SIP-010 compatible and will show up in Stacks wallets and explorers.

#### Withdraw Flow

> _Coming soon_

---

### `sbtc` Package

The package exports high-level functions for building addresses and transactions.

**With wallets:**

- `buildSbtcDepositAddressV2` — build a deposit address and metadata.
- `buildSbtcDepositTxV2` — build a deposit transaction and metadata.

Wallet integrations typically handle UTXO selection, fees and change themselves.
V2 leaves funding to the wallet rather than duplicating that flow, so no V2 funding
helper is provided.

**HTTP Clients:**

Additionally, there are three API helpers, which make it easier to get all the data needed to create the above transactions:

- [`SbtcApiClientMainnet`](#sbtcapiclientmainnet-sbtcapiclienttestnet-sbtcapiclientdevenv) — a client for communicating with the sBTC deployment on Mainnet
- [`SbtcApiClientTestnet`](#sbtcapiclientmainnet-sbtcapiclienttestnet-sbtcapiclientdevenv) — a client for communicating with the sBTC deployment on Testnet
- [`SbtcApiClientDevenv`](#sbtcapiclientmainnet-sbtcapiclienttestnet-sbtcapiclientdevenv) — a client for developing against a [local deployment of sBTC](https://github.com/stacks-network/sbtc/blob/0ff9070ffdfde4a8c0fec025de5a182e2aedca2d/Makefile#L169-L173)

While the final adjustments are still being made in the pre-release phase, this package may change default URLs and contract addresses on every minor release.

| Version | Purpose                       | Functionality |
| ------- | ----------------------------- | ------------- |
| 0.1.x   | Developer release (hackathon) |               |
| 0.2.x   | Regtest/Testnet release       | Deposit only  |
| 0.3.x   | Mainnet pre-release           | Deposit only  |

---

## Examples

### V2 deposits

Use the `V2` builders with a deployment that supports V2 deposits.

V2 takes the registry's **compressed signer identity keys and threshold**, not a
V1 aggregate key or already-derived Bitcoin keys. The SDK performs the prescribed
BIP32 derivation and sorts/deduplicates the signing keys. V2 can be constructed
while the registry still contains a genuine V1 aggregate key.

#### Wallet-funded address

```ts
import { Transaction } from '@scure/btc-signer';
import { hexToBytes } from '@stacks/common';
import { buildSbtcDepositAddressV2, buildSbtcReclaimTxV2 } from 'sbtc';

// Configure client and BITCOIN_NETWORK for your verified V2 deployment.
// 1. BUILD THE DEPOSIT ADDRESS AND METADATA
const signerSet = await client.fetchSignerKeySet();
const deposit = buildSbtcDepositAddressV2({
  network: BITCOIN_NETWORK,
  ...signerSet,
  stacksAddress: TARGET_STX_ADDRESS,
  reclaimPublicKey: YOUR_X_ONLY_RECLAIM_PUBLIC_KEY,
  maxSignerFee: 20_000,
  reclaimLockTime: 950,
});

// 2. FUND AND BROADCAST USING YOUR WALLET
// Save `deposit` first: reclaiming needs its original scripts.
// Send 100_000 sats to deposit.address, then obtain the transaction ID and output index.
// The signers ignore deposits below their minimum, currently 10_000 sats.
const txid = DEPOSIT_TXID;
const transaction = Transaction.fromRaw(hexToBytes(await client.fetchTxHex(txid)), {
  allowUnknownOutputs: true, // Wallet transactions may include unrelated data outputs.
});
const vout = DEPOSIT_OUTPUT_INDEX;

// 3. NOTIFY THE SIGNERS
await client.notifySbtc({ ...deposit, transaction, vout });
```

`buildSbtcDepositTxV2` is the alternative for creating an output-only transaction.
Both builders return
the effective `stacksAddress` and `maxSignerFee` for `notifySbtc`, which sends
Emily's consensus-serialized recipient hex and maximum-fee metadata.

#### PSBT funding and signing

For wallets that support funding PSBTs, use this flow instead of the address flow.
`fundPsbtWithWallet` and `signPsbtWithWallet` below are application-provided adapters
to your wallet's API, **not `sbtc` functions**. They accept and return PSBT bytes.

```ts
import { Transaction } from '@scure/btc-signer';
import { buildSbtcDepositTxV2, buildSbtcReclaimTxV2 } from 'sbtc';

// 1. BUILD THE DEPOSIT OUTPUT AND METADATA
const signerSet = await client.fetchSignerKeySet();
const deposit = buildSbtcDepositTxV2({
  network: BITCOIN_NETWORK,
  ...signerSet,
  stacksAddress: TARGET_STX_ADDRESS,
  reclaimPublicKey: YOUR_X_ONLY_RECLAIM_PUBLIC_KEY,
  amountSats: 100_000,
  maxSignerFee: 20_000,
  reclaimLockTime: 950,
});

// 2. FUND VIA YOUR WALLET
// The builder has not added inputs, transaction fees or change.
const unfundedPsbtBytes = deposit.transaction.toPSBT();
const fundedPsbtBytes = await fundPsbtWithWallet(unfundedPsbtBytes);
```

The wallet must preserve the deposit output's script and amount. Verify those in
the funded transaction and obtain its actual output index; do not assume zero.
Choose **one** signing option:

```ts
// 3. SIGN THE FUNDED TRANSACTION LOCALLY
const transaction = Transaction.fromPSBT(fundedPsbtBytes, { allowUnknownOutputs: true });
transaction.sign(YOUR_BTC_PRIVATE_KEY);
transaction.finalize();
```

Or:

```ts
// 3. SIGN VIA EXTERNAL WALLET
const signedPsbtBytes = await signPsbtWithWallet(fundedPsbtBytes);
const transaction = Transaction.fromPSBT(signedPsbtBytes, { allowUnknownOutputs: true });
if (!transaction.isFinal) transaction.finalize();
```

Then:

```ts
// 4. BROADCAST THE TRANSACTION
const txid = (await client.broadcastTx(transaction)).trim();
if (txid !== transaction.id) throw new Error('Bitcoin broadcast did not return the transaction ID');

// 5. NOTIFY THE SIGNERS
const vout = DEPOSIT_OUTPUT_INDEX;
await client.notifySbtc({ ...deposit, transaction, vout });
```

#### Reclaiming a deposit

Persist that metadata, the **original** `depositScript` and `reclaimScript`, and
the funded output's transaction ID, index and amount. V2 metadata can be
reconstructed from the original inputs, but cannot be recovered from the deposit
script alone. Reclaim an unswept deposit after its
relative block lock matures using those original scripts—not today's registry:

```ts
const reclaim = buildSbtcReclaimTxV2({
  network: BITCOIN_NETWORK,
  depositScript: deposit.depositScript,
  reclaimScript: deposit.reclaimScript,
  txid,
  vout,
  amountSats: 100_000,
  bitcoinAddress: YOUR_BTC_ADDRESS,
  feeRate: 1,
});
reclaim.sign(YOUR_RECLAIM_PRIVATE_KEY);
reclaim.finalize();
```

This reclaim builder supports the SDK's standard single-key reclaim leaf and
sizes its fee for a 64-byte `SIGHASH_DEFAULT` signature.

### `SbtcApiClientMainnet` / `SbtcApiClientTestnet` / `SbtcApiClientDevenv`

```ts
import { SbtcApiClientMainnet, SbtcApiClientTestnet, SbtcApiClientDevenv } from 'sbtc';

const client = new SbtcApiClientMainnet();
// const client = new SbtcApiClientTestnet();
// const client = new SbtcApiClientDevenv();

// Bitcoin-related methods
const signerSet = await client.fetchSignerKeySet(); // signer identity keys and signature threshold
const feeRate = await client.fetchFeeRate('low'); // or 'medium', 'high'
const unspents = await client.fetchUtxos(BTC_ADDRESS);
const hex = await client.fetchTxHex(TXID);
const btcBalance = await client.fetchBalance(BTC_ADDRESS); // in satoshis

// Transaction-related methods
await client.broadcastTx(DEPOSIT_BTC_TX); // broadcast a deposit BTC transaction
await client.notifySbtc({ ...deposit, transaction, vout }); // finalized wallet transaction and V2 metadata
const depositStatus = await client.fetchDeposit({ txid: DEPOSIT_TXID, vout }); // actual deposit output index

// Stacks-related methods
const sbtcBalance = await client.fetchSbtcBalance(STX_ADDRESS); // fetch the sBTC balance of a Stacks address
const result = await client.fetchCallReadOnly({
  contractAddress: CONTRACT_ADDRESS,
  functionName: FUNCTION_NAME,
  args: [], // optional clarity values
  sender: SENDER_ADDRESS, // optional, defaults to zero address
});
```

`fetchDeposit` rejects non-success HTTP responses, including an unknown deposit (`404`).

## API

### `buildSbtcDepositAddressV2`

| Parameter | Description | Type | Default |
| --------- | ----------- | ---- | ------- |
| `signerIdentityKeys` | Compressed signer identity public keys from `fetchSignerKeySet()` | `readonly string[]` | — |
| `signaturesRequired` | Signature threshold, from 1 to the distinct signer count (at most 16) | `number` | — |
| `stacksAddress` | The deposit recipient Stacks address; a contract name may be at most 40 bytes | `string` | — |
| `reclaimPublicKey` | X-only Schnorr public key for reclaiming failed deposits | `string` | — |
| `reclaimLockTime` | Relative reclaim delay in Bitcoin blocks, an integer from 4 to 65_535 | `number` | `950` |
| `maxSignerFee` | Maximum fee to pay signers for the sBTC mint | `number` | `80_000` |
| `network` | Bitcoin network | `BitcoinNetwork` | `MAINNET` |

### `SbtcApiClientMainnet` / `SbtcApiClientTestnet` / `SbtcApiClientDevenv`

| Parameter      | Description                                       | Type     | Default                                              |
| -------------- | ------------------------------------------------- | -------- | ---------------------------------------------------- |
| `sbtcContract` | Bare canonical issuer or qualified token identifier (`issuer.token-name`) | `string` | Mainnet: `SM3VDXK3WZZSA84XXFKAFAF15NNZX32CTSG82JFQ4` |
|                |                                                   |          | Testnet: `SNGWPN3XDAQE673MXYXF81016M50NHF5X5PWWM70`  |
|                |                                                   |          | Devenv: `SN3R84XZYA63QS28932XQF3G1J8R9PC3W76P9CSQS`  |
| `sbtcApiUrl`   | The base URL of the sBTC API (Emily)              | `string` | Mainnet: `https://sbtc-emily.com`                    |
|                |                                                   |          | Testnet: `https://beta.sbtc-emily.com`               |
|                |                                                   |          | Devenv: `http://localhost:3031`                      |
| `btcApiUrl`    | The base URL of the Bitcoin mempool/electrs API   | `string` | Mainnet: `https://mempool.space/api`                 |
|                |                                                   |          | Testnet: `https://beta.sbtc-mempool.tech/api/proxy`  |
|                |                                                   |          | Devenv: `http://localhost:3010/api/proxy`            |
| `stxApiUrl`    | The base URL of the Stacks API                    | `string` | Mainnet: `https://api.hiro.so`                       |
|                |                                                   |          | Testnet: `https://api.testnet.hiro.so`               |
|                |                                                   |          | Devenv: `http://localhost:3999`                      |

`sbtcContract` accepts canonical `SP`, `SM`, `ST` and `SN` issuers. Balance lookups
use the supplied token name, or `sbtc-token` for a bare issuer. Signer lookups
validate the full reference but ignore its token name and use `sbtc-registry`.
`fetchCallReadOnly` requires an explicit qualified `issuer.contract-name`;
invalid or noncanonical references reject before HTTP without normalization.
