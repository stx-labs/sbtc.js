---
'sbtc': minor
---

Add V2 deposit builders, registry signer-key-set discovery, and the recipient and maximum-fee metadata required by Emily.

V2 reclaims use the original deposit and reclaim scripts rather than the current registry signer set. V1 builders and aggregate-key methods remain available for existing integrations but are deprecated; use the explicit V2 APIs for new deposits.
