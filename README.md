# AAA-Software-Development-standards-dashboard

<!-- AUTHORITATIVE-DIRECTION-START -->
> [!IMPORTANT]
> **Authoritative Direction (`2026-11-25`):** **Open-Source 100% Passive Read-Only Compliance Scoreboard (`Apache-2.0`)** — See [PROJECT_DIRECTION.md](PROJECT_DIRECTION.md) for the locked product scope, read-only boundaries, synthetic-fixture rules, and Hetzner EU hosting target.
>
> - **Scope:** Passive read-only scoreboard for CI health, security advisories, docs/license/Hetzner drift, ProjectV2 & unlabeled-issue visibility, and 4-Pillar snapshot import (`Node 22 + Fastify 5 + SQLite + React 19 + Caddy`) — **ZERO GitHub write permissions, ZERO issue creation, ZERO coding-agent orchestration**.
> - **Pricing / Governance:** Non-commercial open-source engineering compliance scoreboard (`Apache-2.0`).
> - **Key Decision:** Stays **Public (`Apache-2.0`)** strictly validated against synthetic fixtures with zero private repo names, IPs, Drive links, or personal emails in source control; self-hosted behind operator auth on Hetzner EU.
<!-- AUTHORITATIVE-DIRECTION-END -->

## Overview

`AAA-Software-Development-standards-dashboard` aggregates deterministic 4-Pillar compliance telemetry across a repository portfolio into a single, calm, passive **read-only** web interface, CLI (`standardsctl`), and scoped read-only MCP endpoint (`/mcp`).

### Architecture & Monorepo Packages

- `packages/schema`: Zod contracts, YAML policy parser, EOL catalog, secret redaction, formula-safe CSV sanitization, and deterministic 25-repo synthetic generator (`example-org/*`).
- `apps/server`: Node 22 + Fastify 5 + `better-sqlite3` WAL API server, Argon2id and scrypt + CSRF sessions, SSE live stream, Prometheus `/metrics`, OpenTelemetry hooks, OOXML `.xlsx` + `PortfolioSnapshotImportV1` ingestion, 3-way reconciler, topology DAG, and read-only MCP JSON-RPC 2.0.
- `packages/cli`: `aaa-cli` (`dev:synthetic`, `seed:synthetic`, `sync:once`, `import:snapshot`) and `standardsctl` (`check-repo`, `check-pr` SARIF/Markdown/JSON, `gates`, `export`).
- `apps/web`: React 19 + Vite bilingual (`EN`/`NL`) responsive compliance matrix, drilldowns, Command Palette (`Ctrl/Cmd+K`), YAML policy dry-run editor, and print briefs.
- `ops/hetzner` & `deploy/hetzner`: Non-root multi-stage Dockerfile (`USER 10001`), hardened Docker Compose, Caddy 2 HTTP/3 reverse proxy, and SQLite WAL online backup/restore verification scripts.

## Quickstart (Synthetic Sandbox Mode)

```bash
npm ci
npm run build
npm run dev:synthetic
```

Open `http://127.0.0.1:8080` to explore the seeded `25`-repository `example-org/*` synthetic portfolio (`180` days of snapshots) with zero GitHub credentials required.

## CLI Usage (`standardsctl`)

```bash
node packages/cli/dist/standardsctl.js check-repo --path . --format markdown --min-score 75
node packages/cli/dist/standardsctl.js check-pr --path . --format sarif > standards.sarif
```

## Documentation & Single Source of Truth

- **Canonical Master Plan & Technical Spec:** [docs/MASTER_PLAN.md](docs/MASTER_PLAN.md)
- **Architecture Decision Record 0001:** [docs/adr/0001-runtime-stack.md](docs/adr/0001-runtime-stack.md)
- **2026 Modern Speed Standards:** [docs/SPEED_STANDARDS_2026.md](docs/SPEED_STANDARDS_2026.md)
- **Hetzner EU Deployment Guide:** [docs/HETZNER_DEPLOY.md](docs/HETZNER_DEPLOY.md)
- **Hetzner EU Edge Template:** [deploy/hetzner/Caddyfile.hetzner](deploy/hetzner/Caddyfile.hetzner)
- **Release Checklist:** [docs/RELEASE_CHECKLIST.md](docs/RELEASE_CHECKLIST.md)
- **Governance:** [Contributing](CONTRIBUTING.md) · [Security Policy](SECURITY.md)

[Feature checklist](dev/FEATURES.md) · [Test reports](dev/TEST-RESULTS.md)
