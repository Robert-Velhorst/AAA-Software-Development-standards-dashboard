# ADR-0001: Runtime Stack, Passive Boundaries, and Non-AI Invariants

- **Status:** Accepted (`2026-12-16`)
- **Resolves:** `#5`, `#31`, `#90`, `#100`, `#104`, `#106`, `#107`, `#109`

## Context

`AAA-Software-Development-standards-dashboard` requires a reproducible, low-footprint (`<= 256 MB` steady-state RAM) compliance scoreboard deployed on self-hosted Hetzner EU infrastructure (`DEPLOYMENT_TARGET.md`) while remaining public (`Apache-2.0`) and 100% passive read-only (`PROJECT_DIRECTION.md`).

## Decision

1. **Primary Runtime Stack:**
   - **Monorepo & Tooling:** `npm` workspaces (`packages/schema`, `packages/cli`, `apps/server`, `apps/web`) targeting **Node.js 22 LTS** (`>=22.0.0`), **TypeScript 5.8** (`strict`, `noUncheckedIndexedAccess`, `exactOptionalPropertyTypes`, ESM `NodeNext`), **ESLint 9**, **Prettier**, **Stylelint**, and **Knip**.
   - **Backend API & Worker:** **Fastify 5** with native `prom-client` metrics, `@fastify/helmet` security headers, `@fastify/cookie`, `@fastify/multipart`, and bounded-concurrency in-process sync scheduling (zero Redis/RabbitMQ dependency).
   - **Persistence Engine:** Embedded **SQLite 3** via `better-sqlite3` configured with `PRAGMA journal_mode = WAL`, `PRAGMA foreign_keys = ON`, `PRAGMA busy_timeout = 5000`, `PRAGMA synchronous = NORMAL`, and checksum-verified transactional SQL migrations (`apps/server/src/db/migrations/0001_init.sql`).
   - **Frontend UI:** **React 19** + **Vite** + **TypeScript** served as static immutable assets behind Fastify and **Caddy 2** (`HTTP/3`, TLS, `zstd`/`gzip`).
   - **Validation & Testing:** Shared **Zod** schemas in `@aaa/schema`, **Vitest** (`>=80%` coverage threshold), and **Playwright** + `@axe-core/playwright` (`WCAG 2.2 AA`).

2. **Optional Go Backend Swap Parity Contract (`p1_go` Explicit `N/A` Lock):**
   - `AAA` contains **zero `.go` files** and enforces a `check:zero-go` CI invariant (`#107`). Pillar 1 Go checks (`golangci-lint`, `deadcode`, `gofumpt`, `goimports`, `nilaway`, `go test -race`, `gotestsum`) are explicitly **`N/A`** unless a future ADR introduces Go services and activates a Go CI job.
   - Any hypothetical future Go backend (`chi` + `modernc.org/sqlite`) must preserve the identical SQLite schema (`0001_init.sql`) and HTTP/SSE contracts (`/api/v1/*`).

3. **Python Boundary Lock (`#109`):**
   - `AAA` contains **zero Python application services**. Only the portfolio's standardized maintenance utility `scripts/monthly_version_updater.py` (with unit tests under `scripts/tests/`) uses Python stdlib, verified cleanly in CI via `ruff`, `mypy`, and `pytest-cov`.

4. **Strict Non-Mutation & Public Privacy Invariants (`#90`, `PROJECT_DIRECTION.md`):**
   - GitHub client modules are strictly restricted to read-only `GET` endpoints and read-only GraphQL queries. Any attempt to call GitHub `POST`/`PUT`/`PATCH`/`DELETE` repository mutation endpoints throws an invariant error before network I/O.
   - Public fixtures exclusively use synthetic `example-org/*` identifiers (`DIR-00`).

5. **Deterministic Non-AI Scoring Invariant (`#106`):**
   - Core rule evaluation (`apps/server/src/eval/engine.ts`) is **100% deterministic** rule logic (`default-rules.yaml`, `EUR 0.00/month` LLM cost). No runtime dependencies on Ollama, llama.cpp, LiteLLM, OpenAI, or external LLM APIs exist in `@aaa/schema`, `apps/server`, or `apps/web`, enforced by `check:invariants` in CI.
   - Optional `/mcp` endpoints serve read-only SQLite-backed JSON structures only, with `promptfoo`-verified indirect prompt-injection resistance (`#118`).

6. **SQLite WAL vs. Future PostgreSQL Migration Criteria (`#100`) & Leak Profiling (`#104`):**
   - Single-node SQLite WAL with covering composite indexes keeps summary and history queries `p95 <= 10 ms` well past `100` repos x `365` daily snapshots (`36,500+` rows).
   - Migration to PostgreSQL (with `pg_stat_statements` / `pgbench` parity) is deferred unless concurrent multi-node write scaling or `> 500` active repositories with multi-writer HA is approved via a subsequent ADR.
   - Memory-leak profiling uses Node.js `--expose-gc` heap snapshot soak checks (`npm run soak:heap`) and `--heapsnapshot-signal` diagnostics instead of Go (`goleak`) or Python (`py-spy`, `Scalene`, `memray`) profilers.
