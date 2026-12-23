---
'sbtc': minor
---

sbtc 0.4.0 is the first release from the stx-labs/sbtc.js repository.

Breaking changes:

- V1 deposits are removed: `buildSbtcDepositScript`, `buildSbtcDepositTr`, `buildSbtcDepositAddress`, `buildSbtcDepositTx`, `sbtcDepositHelper`, `buildSbtcReclaimScript`, `fetchSignersPublicKey` and `fetchSignersAddress`. Use the V2 builders and `fetchSignerKeySet`. `buildSbtcReclaimTx` still reclaims existing V1 deposits; take `signersPublicKey` from the original deposit script. If you have V1 deposits that still need `notifySbtc`, save their scripts before upgrading, because 0.4.0 can't rebuild them.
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
