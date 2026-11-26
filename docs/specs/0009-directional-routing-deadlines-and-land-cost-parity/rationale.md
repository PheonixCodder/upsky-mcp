# 0009. Directional Sector Anchoring, Return Deadlines, Hotel Blacklists & Implied Land-Cost Evaluator: Decision Record

**Spec**: [index.md](./index.md)
**Date**: 2026-11-25

## Rationale

1. Origin-anchoring multi-segment sector queries (`sectorParts[0..k-1] === queryParts[0..k-1]`) eliminates false positives where inbound `JED-LHE` matched the tail of outbound round-trip `LHE-JED-LHE`, while keeping single-city queries (`"Jeddah"`, `"Lahore"`, `"Pindi"`) flexible.
2. Exposing `upsky_package_vs_ticket` as a dedicated 10th MCP tool gives Al Ramlah Travels instant visibility into how much UpSky is charging for Visa + Hotels + Transport above its own published airline group ticket on the exact same route and date.
