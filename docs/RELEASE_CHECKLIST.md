# Release & Gate 1–3 Verification Checklist

This checklist implements `[ROAD-05]` (`#94`) and `docs/MASTER_PLAN.md` §6.3 binary release gates (`G0`–`G6`) before tagging a SemVer release or deploying to Hetzner EU.

## Gate 1: Core Architecture, Schema & Synthetic Readiness (`DIR-00`–`DIR-04`)

- [ ] `docs/adr/0001-runtime-stack.md` ratified (`Node.js 22 + Fastify 5 + SQLite WAL + React 19 + Vite + Caddy 2`).
- [ ] `npm ci --ignore-scripts` (with clean `package-lock.json`) and `npm run build` succeed cleanly.
- [ ] `npm run check:sanitization` (`DIR-00`) passes with `0` private repo names, IPs, personal emails, or tokens.
- [ ] `npm run check:invariants` confirms `0` `.go` files, `0` unapproved AI SDK dependencies, valid SQL migration checksums, and read-only GitHub client methods (`GET` + read-only `/graphql` only).
- [ ] `npm run dev:synthetic` boots cleanly on isolated SQLite WAL storage using `example-org/*` fixtures with zero outbound network calls.

## Gate 2: CI, Security (4-Pillar) & Accessibility (`DIR-05`–`DIR-07`)

- [ ] `npm run lint`, `npm run format:check`, `npm run typecheck`, `npm run knip`, and `npm run depcruise` pass with `0` errors.
- [ ] `npm run test:coverage` achieves `>= 80%` statements/lines/functions across `@aaa/schema`, `@aaa/cli`, and `@aaa/server`.
- [ ] `npm run check:bundle-budget` verifies initial gzipped JS bundle `<= 250 KB`.
- [ ] `npm run test:e2e` passes Playwright desktop (`1440x900`) and mobile (`375x812`) flows with `0` `@axe-core/playwright` critical/serious WCAG 2.2 AA violations.
- [ ] `gitleaks`, `trufflehog`, `semgrep`, `npm audit`, `osv-scanner`, `trivy fs`, `syft` SBOM, `license-checker` (`Apache-2.0`), `actionlint`, `hadolint`, `shellcheck`, `yamllint`, `markdownlint`, `lychee`, and `typos` pass.

## Gate 3: Speed, Resource Bounds & Hetzner Container/Backup Drills (`DIR-06`, `DIR-08`)

- [ ] `npm run bench:db` (`EXPLAIN QUERY PLAN` + `18,000+` snapshot rows) executes hot queries in `p95 <= 10 ms` with zero full-table scans.
- [ ] `npm run soak:heap` confirms stable V8 heap delta after 500 synthetic sync + SSE cycles.
- [ ] `ops/hetzner/Dockerfile` builds non-root `UID 10001`, passes `trivy image`, `dockle`, and `dive --ci`, and boots in `ops/hetzner/compose.hetzner.yml` under `256 MB` RAM.
- [ ] `scripts/verify-sqlite-restore.sh` proves online `sqlite3 .backup` + `zstd` + `age` encryption + clean restore with `PRAGMA integrity_check == ok` and `/api/readyz == 200`.
- [ ] `dev/TEST-RESULTS.md` and `dev/FEATURES.md` record exact commit SHAs and verified outputs prior to cutting `v*.*.*`.
