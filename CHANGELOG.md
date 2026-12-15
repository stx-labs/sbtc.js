# sbtc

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
