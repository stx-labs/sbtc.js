---
'sbtc': patch
---

Size reclaim fees using the actual script-path witness and destination output, assuming a 64-byte `SIGHASH_DEFAULT` signature. Validate the relative reclaim delay of new V1 deposits as an integer from 0 to 65_535 Bitcoin blocks, retaining the 950-block default.
