# Verify: Stack, Single-Owner Coordinator & MCP Timeout Shield · spec 0001 · 2026-11-25

## Commands

- [ ] `npm run cdd:check` -> `8/8` governance gates pass -> AC-1..AC-4
- [ ] `npm run typecheck && npm run lint` -> `0` TS or ESLint errors -> AC-4
- [ ] `npm test` -> coordinator owner/client election, constant-time token auth, `patient()` handoff, and secret redaction tests pass -> AC-1..AC-4
- [ ] `npm run build` -> compiles ESM output cleanly to `dist/` -> AC-1..AC-4
