---
'sbtc': minor
---

Add V2 deposit builders, registry signer-key-set discovery, and the recipient and maximum-fee metadata required by Emily.

V2 reclaims use the original deposit and reclaim scripts rather than the current registry signer set. V1 builders and aggregate-key methods remain available for existing integrations but are deprecated; use the explicit V2 APIs for new deposits. `fetchSignersPublicKey` and `fetchSignersAddress` throw on mainnet, where the registry no longer holds a V1 key.

The V2 reclaim script uses `OP_VERIFY` where V1 uses `OP_DROP`, so a V2 deposit address can be written as a Miniscript descriptor. `buildSbtcReclaimTxV2` accepts both forms. V2 builders reject a `reclaimLockTime` below 4 and recipient contract names longer than 40 bytes, which the signers would not sweep.
