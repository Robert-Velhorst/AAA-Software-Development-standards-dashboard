# AAA 2026 Modern Speed Standards

> **Scope:** Engineering performance budgets and verification gates for `AAA-Software-Development-standards-dashboard` and compliant `example-org/*` services. Strictly synthetic examples only.

## 1. Frontend Zero-Wait UI (`p2_browser`)

| Standard | Target Budget | Required Technique |
| --- | --- | --- |
| **Initial JS Payload** | `<= 250 KB` gzipped (`<= 15 KB` for static docs pages) | Route/chunk code splitting (`manualChunks`), tree-shaking, zero unused runtime dependencies |
| **Critical Path Discovery** | `0` render-blocking external scripts/fonts | `<link rel="preload" as="style">`, `<link rel="modulepreload">`, `font-display: swap` or zero-latency system font stacks |
| **Below-the-Fold Render Cost** | `< 16ms` initial paint & frame budget | `content-visibility: auto` + `contain-intrinsic-size` on off-screen sections; `contain: layout style` on cards |
| **Interaction Latency** | `< 16ms` optimistic UI response | Delegated event listeners (`O(1)` vs per-row `O(N)` rebinding), `Map`-indexed lookups, immediate optimistic state updates |
| **Freshness Without Reloads** | `0ms` perceived repeat navigation | Stale-while-revalidate (`SWR`) client cache + authenticated `EventSource` SSE live push (`repo_updated`, `sync_completed`) |

## 2. Backend Sub-10ms Data & Async Offloading (`p2_backend`, `p2_database`)

| Standard | Target Budget | Required Technique |
| --- | --- | --- |
| **SQLite Hot-Path Reads** | `p95 <= 10ms` over `18,000+` rows | `PRAGMA journal_mode = WAL`, `synchronous = NORMAL`, `temp_store = MEMORY`, `busy_timeout = 5000`, covering composite indexes, pooled read connections |
| **Hot-Path Disk I/O** | `0` synchronous file reads/writes on request thread | Preloaded/in-memory cached static assets invalidated via `PRAGMA data_version` or startup hash; async worker offloading for exports/scans |
| **HTTP Caching & Compression** | `304` on unchanged state; `>= 60%` wire reduction | Weak `ETag` (`If-None-Match` -> `304 Not Modified`), `gzip`/`zstd` compression with `Vary: Accept-Encoding` |
| **Long-Running Jobs** | Non-blocking request acceptance (`<= 50ms`) | Background worker queue + SSE/progress streaming instead of blocking HTTP request-response cycles |

## 3. Edge Transport (`deploy/hetzner/Caddyfile.hetzner`)

- **Protocols:** Enable HTTP/1.1, HTTP/2, and HTTP/3 QUIC (`protocols h1 h2 h3` over TCP/UDP `443`).
- **Compression:** Enable edge `encode zstd gzip` for all compressible text, JSON, SVG, and JS/CSS assets.
- **Cache Policy:**
  - Immutable hashed assets (`/assets/*`): `Cache-Control: public, max-age=31536000, immutable`.
  - Unhashed static docs/pages (`/*.html`, `/*.css`): `Cache-Control: public, max-age=300, must-revalidate` with ETag pass-through.
  - Dynamic API (`/api/*`): `Cache-Control: no-store`.
  - SSE streams (`/api/v1/events/stream`): `flush_interval -1` for zero-buffering push delivery.
- **Security Headers:** `Strict-Transport-Security`, `X-Content-Type-Options: nosniff`, `Referrer-Policy: strict-origin-when-cross-origin`, `Permissions-Policy`.

## 4. Algorithmic Efficiency & Automated Regression Gates

- Replace `O(N^2)` nested scans and full-DOM rebuilds with `Map`/`Set` indexing and streaming JSON/NDJSON serialization for large snapshots.
- Every repository must include automated speed regression tests (`node --test`, `python -m unittest`, or `vitest bench`) asserting:
  1. Payload byte/gzip budgets and critical-path preload/render-hygiene invariants.
  2. Weak `ETag` / `304` and compression header behavior.
  3. Sub-10ms `p95` read latency on indexed local queries and zero synchronous hot-path disk I/O.
