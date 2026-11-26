# 0006. Multi-Harness MCP Wiring, Live Verification & Certification: Decision Record

**Spec**: [index.md](./index.md)
**Date**: 2026-11-25

## Rationale

Mirroring every `Core` method in `shapes`, `LocalCore`, `RemoteCore`, and `McpServer` guarantees that multiple concurrent AI agent tabs share the single authenticated Chrome window (`:9334`) safely through `127.0.0.1:8788` without profile lock collisions or MCP 60s timeouts.
