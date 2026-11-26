# 0005. Safe Poster Export, Al Ramlah Formatters & CLI: Decision Record

**Spec**: [index.md](./index.md)
**Date**: 2026-11-25

## Rationale

`poster.php?id=<id>&mt=<percent|fixed>&mv=<value>` renders `#poster` client-side with selectable templates (`Classic`, `Royal Gold`, `Modern Dark`, `Clean Minimal`). Capturing `#poster` via Playwright element screenshot produces deterministic, crisp PNGs without popup/download races, while `whatsapp-quote.ts` enforces a post-generation redaction guard (`CONST-SEC-03`) so wholesale numbers or `AG#` / `UPV` codes can never leak to pilgrims.
