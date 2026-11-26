# Verify: Multi-Harness MCP Wiring, Live Verification & Certification · spec 0006 · 2026-11-25

## Final Gate Commands

- [x] `npm run cdd:check` -> `8/8` checks pass -> AC-3
- [x] `npm run typecheck` -> `0` TypeScript errors -> AC-1, AC-3
- [x] `npm run lint` -> `0` ESLint errors -> AC-1, AC-3
- [x] `npm test` -> all Vitest suites pass -> AC-1..AC-3
- [x] `npm run build` -> compiles cleanly to `dist/` -> AC-1, AC-3
