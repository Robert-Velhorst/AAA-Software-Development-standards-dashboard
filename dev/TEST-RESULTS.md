# Test reports · AAA-Software-Development-standards-dashboard

Evidence verified 2026-12-16 on `main` at commit `3a3116e1238cbeef4649e8842778a47ee590f81e` (with active branch-protection ruleset `29669827`, GHCR container published at `ghcr.io/robert-velhorst/aaa-software-development-standards-dashboard:latest`, and live GitHub Pages deployed). All automated test, build, security, license, `k6`, and container suites ran cleanly on GitHub Actions `ubuntu-latest` runners against synthetic fixtures (`example-org/*`) and local SQLite WAL databases.

## Runs for the reviewed revision (`3a3116e1238c`)

| Workflow / Job | Status | Run / Job Link | Observed Result |
| --- | --- | --- | --- |
| **CI — Build, Typecheck, Lint & Unit/Integration Tests** | Passed | [CI Run 49736924052](https://github.com/Robert-Velhorst/AAA-Software-Development-standards-dashboard/actions/runs/49736924052) (`153216131421`) | `npm ci`, `npm run build`, `tsc -b`, ESLint 9 + Stylelint, Knip, DepCruise, `node --test test/speed-hygiene.test.mjs` (`5/5` passed), Vitest (`6` files, `19/19` tests passed; `86.16%` stmts, `70.35%` branch, `88.25%` funcs, `87.21%` lines), Vite bundle budget, `check-licenses` (`691` Apache-2.0 compatible packages), `check-notices` (`123` runtime packages), `check-sanitization`, `check-doc-links`, `check-features-links`, `check-invariants`, and `standardsctl check-repo --min-score 75` passed. |
| **CI — Playwright E2E, Axe WCAG 2.2 AA, SQLite Restore & Heap Soak** | Passed | [CI Run 49736924052](https://github.com/Robert-Velhorst/AAA-Software-Development-standards-dashboard/actions/runs/49736924052) (`153216524177`) | Chromium Playwright + `@axe-core/playwright` (`2/2` tests passed), `sqlite3` clean `0001_init.sql` + `PRAGMA integrity_check`, `ops/hetzner/scripts/host-profile.sh`, `scripts/verify-sqlite-restore.sh`, `bench:db` (`1/1`), `soak:heap`, `profile:cpu`, and `grafana/k6` `perf/k6-smoke.js` (`740/740` checks on `9c49a6afe75c`) passed. |
| **CI — Python Gate (`ruff`, `mypy`, `pytest-cov`)** | Passed | [CI Run 49736924052](https://github.com/Robert-Velhorst/AAA-Software-Development-standards-dashboard/actions/runs/49736924052) (`153216131381`) | `ruff`, `mypy`, and `pytest` clean for `scripts/monthly_version_updater.py` (`3/3` tests). |
| **CI — Infra & Docs Quality** | Passed | [CI Run 49736924052](https://github.com/Robert-Velhorst/AAA-Software-Development-standards-dashboard/actions/runs/49736924052) (`153216130925`) | `shellcheck`, `yamllint`, `hadolint`, `actionlint`, `markdownlint-cli2`, and `jscpd` passed cleanly. |
| **Security (4-Pillar SAST, SCA & Secret Hygiene)** | Passed | [Security Run 49736923915](https://github.com/Robert-Velhorst/AAA-Software-Development-standards-dashboard/actions/runs/49736923915) | `Gitleaks`, `TruffleHog`, `npm audit --omit=dev --audit-level=high`, `OSV-Scanner` (`691` lockfile packages, `0` CVEs), `Trivy` filesystem scan, and `Semgrep` SAST all passed. |
| **Container Build, Security Scan & GHCR Publish** | Passed | [Container Run 49736923909](https://github.com/Robert-Velhorst/AAA-Software-Development-standards-dashboard/actions/runs/49736923909) (`153216130183`) | Multi-stage non-root `Dockerfile` (`USER 10001:10001`, `~90.6 MB`) passed `Trivy`, `Dockle`, `Syft` CycloneDX SBOM, live `--memory=256m` `/healthz` smoke test, and pushed `ghcr.io/robert-velhorst/aaa-software-development-standards-dashboard:latest`. |

## Verified test suites and quality gates

- **Unit, integration & benchmark suites (`vitest.config.ts`):** `packages/schema/tests/schema.test.ts` (`6` tests), `packages/cli/tests/cli.test.ts` (`1` comprehensive test covering `localScanner`, `standardsctl`, and `aaa-cli`), `apps/server/tests/unit/eval-and-collectors.test.ts` (`5` tests), `apps/server/tests/integration/api-and-sync.test.ts` (`3` tests covering Argon2id/scrypt auth, CSRF, ETag, waivers, CSV/JSON/XLSX imports, webhooks, alert SSRF/cooldown, and read-only MCP), `apps/server/tests/perf/sqlite-wal.bench.ts` (`1` benchmark), and `apps/web/tests/unit/web-i18n-and-components.test.tsx` (`3` tests).
- **Speed & edge proxy hygiene (`test/speed-hygiene.test.mjs`):** `5/5` tests passed (`docs/index.html` preload/CSP, `docs/site.css` `content-visibility`, `deploy/hetzner/Caddyfile.hetzner` HTTP/3/SSE, alignment with `docs/SPEED_STANDARDS_2026.md`, and zero raw private IPv4 literals).
- **End-to-end browser & WCAG 2.2 AA (`apps/web/e2e/dashboard.spec.ts`):** `2/2` tests passed against real built server + SQLite WAL + synthetic fixtures (`1440px` desktop and `375px` mobile viewports with zero Axe accessibility violations).

## Acceptance still to verify

The following live-environment validations require external infrastructure credentials and are intentionally kept distinct from synthetic CI verification:

- **`[P4-4.5]` DAST & `/readyz` Readiness:** Added in follow-up hardening PR (OWASP ZAP baseline/OpenAPI + Nuclei DAST against synthetic Fastify + Caddy runtime and `/api/readyz` verification) — pending post-merge run evidence in the next revision entry.
- **`[LIVE-01]` & `[LIVE-02]` (`#120`, `#121`):** Live read-only GitHub App/PAT `ETag`/`304` collection and `PortfolioSnapshotImportV1` + GraphQL `ProjectV2` roundtrip against a real sandbox/target GitHub organization.
- **`[LIVE-03]` & `[LIVE-04]` (`#122`, `#123`):** Live Hetzner EU VPS deployment, DNS/Caddy TLS HTTP/3 cutover, live `/healthz` smoke verification under production secrets, and live encrypted `sqlite3 .backup` off-box StorageBox replication/restore drill.
- **`OPS-01` (`#27`):** Live external webhook/SMTP delivery transport beyond the verified alert channel config, SSRF guard, and cooldown deduplication store.
