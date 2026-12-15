---
'sbtc': patch
---

Use the configured sBTC token identifier for balance lookups, defaulting to `sbtc-token` when only a deployer address is supplied. Reject malformed or noncanonical contract references before HTTP, and reject unsuccessful deposit-status HTTP responses instead of returning their error bodies.
