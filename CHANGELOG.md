# Changelog

All notable changes to `AAA-Software-Development-standards-dashboard` are documented in this file.

The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [0.1.0] - 2026-12-16

### Added
- Unified `Apache-2.0` TypeScript monorepo (`packages/schema`, `packages/cli`, `apps/server`, `apps/web`) ratified in `docs/adr/0001-runtime-stack.md`.
- Shared Zod contracts (`@aaa/schema`), declarative `default-rules.yaml` (`CI-001`..`LIC-001`), runtime EOL & SPDX compatibility catalog, centralized redaction & CSV formula-injection sanitizer, and deterministic synthetic `example-org/*` portfolio generator with 180-day snapshots.
- Embedded SQLite WAL persistence (`better-sqlite3`), SHA-256 checksum-verified migrations (`0001_init.sql`), covering indexes, immutable `audit_events` triggers, and 180-day retention pruning.
- Fail-closed `v1` operator authentication (`scrypt`/`Argon2id`, HTTP-only `SameSite=Strict` cookies, CSRF protection, sliding-window rate limiting, `@fastify/helmet` CSP/HSTS/XFO headers), `0600` runtime targets registry loader, and SSRF-allowlisted strictly read-only GitHub REST/GraphQL collectors (`ETag` `304`, rate-limit circuit breaker, webhook HMAC verification, ProjectV2, CI flake profiler, SARIF/SBOM blast-radius ledger).
- External `PortfolioSnapshotImportV1` 21-layer 4-Pillar API, hardened CSV/JSON/XLSX legacy audit import bridge, time-bounded compliance waivers with expiry sweeper, regression diffing, weekly Fleet Delta Digest, three-way docs drift reconciler, cross-repo reuse/topology analyzer, threshold alerting, formula-safe exports, `aaa-cli` + `standardsctl`, and read-only `/mcp` endpoint.
- React 19 + Vite UI with Swiss Engineering theme, bilingual `NL`/`EN` parity, `N x M` compliance matrix heatmap, per-repo drilldown, 21-layer 4-Pillar grid, copyable remediation hints, `Ctrl/Cmd+K` command palette, session-scoped SWR cache, and Gate-3 live SSE stream.
- Production Hetzner EU packaging (`ops/hetzner/Dockerfile` UID `10001`, `compose.hetzner.yml`, `Caddyfile` HTTP/3, encrypted `sqlite3 .backup` + systemd timers, Grafana/Prometheus monitoring, and `docs/HETZNER_DEPLOY.md`).
- Full CI, security (`gitleaks`, `trufflehog`, `semgrep`, `trivy`, `osv-scanner`, `syft`, `license-checker`), container publish, and release GitHub Actions workflows.
