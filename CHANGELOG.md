# sbtc

## 0.4.0

### Minor Changes

- 8be3b43: sbtc 0.4.0 is the first release from the stx-labs/sbtc.js repository. For valid V1 inputs, deposit and reclaim scripts, addresses and deposit transactions are byte-identical to sbtc 0.3.2.

  Breaking changes:

  - sbtc 0.4.0 requires Node.js `>=22.12.0`.
  - sbtc 0.4.0 depends on @scure/btc-signer `~2.4.1` and micro-packed `~0.11.1` (sbtc 0.3.2 used @scure/btc-signer 1.x and micro-packed 0.6). @scure/btc-signer changes transaction-building behaviour in minor releases, so sbtc accepts only patch updates and adopts each new minor in a tested sbtc release. If your code passes a `Transaction` to sbtc or receives one from sbtc, use @scure/btc-signer 2.4.x yourself: TypeScript rejects a `Transaction` from @scure/btc-signer 1.x, and two copies of @scure/btc-signer give mismatched types.
  - The package has an `exports` map. Only `sbtc` and `sbtc/package.json` resolve; deep imports such as `sbtc/dist/...` fail.
  - TypeScript older than 5.7 needs `skipLibCheck`. A CommonJS project (no `"type": "module"`) with `module: node16` also needs `skipLibCheck`: TypeScript reports error TS1479 in `sbtc/dist/index.d.cts`, because @scure/btc-signer 2.4.1 and micro-packed 0.11.1 are ES modules.
  - sbtc 0.4.0 no longer installs @btc-helpers/rpc, @stacks/encryption, @noble/secp256k1 2.x or @scure/base 1.x. Add them to your own dependencies if you import them.

  Behaviour changes, all from @scure/btc-signer 2.4:

  - `toPSBT(2)` (PSBT v2) output differs: it has two more global fields (fallback locktime and transaction modifiable flags), and it writes each input txid in reversed byte order compared to sbtc 0.3.2, the same order as PSBT v0. `toPSBT()` (PSBT v0) is unchanged.
  - `transaction.id` and `transaction.hash` no longer throw `Transaction is not finalized` for a transaction that is not finalized. @scure/btc-signer 2.4.1 returns the value for the transaction as it is at that moment, and the value changes when finalizing adds a `scriptSig`, as for P2SH inputs. `notifySbtc` still throws for a transaction that is not finalized.
  - UTXO selection accepts a UTXO whose previous transaction has another output with an invalid public key (a pay-to-public-key, bare multisig or Taproot output). sbtc 0.3.2 skipped such a UTXO, because @scure/btc-signer 1.8.1 failed to parse the previous transaction.
  - Error messages from @scure/btc-signer and micro-packed have different text.

- a40eae9: Add V2 deposit builders, registry signer-key-set discovery, and the recipient and maximum-fee metadata required by Emily.

  V2 reclaims use the original deposit and reclaim scripts rather than the current registry signer set. V1 builders and aggregate-key methods remain available for existing integrations but are deprecated; use the explicit V2 APIs for new deposits. `fetchSignersPublicKey` and `fetchSignersAddress` throw on mainnet, where the registry no longer holds a V1 key.

  The V2 reclaim script uses `OP_VERIFY` where V1 uses `OP_DROP`, so a V2 deposit address can be written as a Miniscript descriptor. `buildSbtcReclaimTxV2` accepts both forms. V2 builders reject a `reclaimLockTime` below 4 and recipient contract names longer than 40 bytes, which the signers would not sweep.

### Patch Changes

- 5c89460: Use the configured sBTC token identifier for balance lookups, defaulting to `sbtc-token` when only a deployer address is supplied. Reject malformed or noncanonical contract references before HTTP, and reject unsuccessful deposit-status HTTP responses instead of returning their error bodies.

  `broadcastTx` throws on an HTTP error instead of returning the error text as the transaction ID. `notifySbtc` accepts transaction hex with an `OP_RETURN` output.

- 5c89460: Size reclaim fees using the actual script-path witness and destination output, assuming a 64-byte `SIGHASH_DEFAULT` signature. Validate the relative reclaim delay of new V1 deposits as an integer from 0 to 65_535 Bitcoin blocks, retaining the 950-block default.

## 0.3.2

### Patch Changes

- Accept a `Transaction` or raw transaction hex in `notifySbtc`, replacing the `txid` input, and include `transactionHex` in the deposit notification.
- Increase the default reclaim lock time from 12 to 950 blocks.

## 0.3.1

### Patch Changes

- Share defaults across deposit and reclaim helpers: a 12-block reclaim lock time and an 80,000-satoshi maximum signer fee.
- Fix the fee-estimate endpoint, request headers and plain-text broadcast response handling.

## 0.3.0

### Minor Changes

- Add `SbtcApiClientMainnet` and default deposit and reclaim helpers to Bitcoin mainnet.

## 0.2.6

### Patch Changes

- Add `buildSbtcReclaimTx` and support a separate reclaim public key.

## 0.2.5

### Patch Changes

- Send Bitcoin transaction broadcasts with `Content-Type: text/plain`.

## 0.2.4

### Patch Changes

- Add `fetchDeposit` and the `SbtcApiNotifyResponse` type.
- Add JSON headers to deposit notifications and update the development Bitcoin API URL.

## 0.2.3

### Patch Changes

- Configure the testnet Bitcoin API URL.

## 0.2.2

### Patch Changes

- Add `buildSbtcDepositAddress` and update deposit documentation.

## 0.2.1

### Patch Changes

- Breaking: rename the `maxFee` option to `maxSignerFee`.

## 0.2.0

### Minor Changes

- Update deposit scripts and API helpers for the new sBTC testnet specification.
