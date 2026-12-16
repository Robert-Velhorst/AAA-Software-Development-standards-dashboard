# Hetzner EU Deployment, Operations & Disaster Recovery Guide

> **Authoritative Policy:** Production deployments run strictly on self-hosted **Hetzner EU** infrastructure behind **Caddy 2** TLS/HTTP3 (`DEPLOYMENT_TARGET.md`, `PROJECT_DIRECTION.md`). Vercel and public-tunnel deployments are permanently prohibited.

## 1. Architecture & Resource Footprint

- **Compute Profile:** Colocated on an existing Hetzner EU Docker host (`EUR 0.00 / month` incremental) or dedicated entry VPS (`CX22`/`CPX11`, `~EUR 4–7/mo` + Storage Box backup slice `<= EUR 3.81/mo`; total ceiling `<= EUR 20.00/mo`).
- **Container Limits:** Multi-stage `node:22-alpine` runtime running as unprivileged **`USER 10001`**, `read_only: true` root filesystem, `cap_drop: [ALL]`, `no-new-privileges: true`, `NODE_OPTIONS="--max-old-space-size=192"`, Docker `mem_limit: 256m`, binding `127.0.0.1:8080` strictly inside the private `aaa_internal` Docker network.
- **Edge Reverse Proxy (`Caddyfile`):** Caddy 2 terminates TLS 1.3 and HTTP/3 (`443/udp`, `443/tcp`), enforces HSTS, CSP (`default-src 'self'; frame-ancestors 'none'`), `X-Frame-Options: DENY`, `X-Content-Type-Options: nosniff`, `zstd`/`gzip` compression, and `flush_interval -1` on `/api/v1/events/stream`.

## 2. Host Prerequisites, Firewall & Secret Injection (`0600`)

1. Configure host firewall (`ufw` / Hetzner Cloud Firewall) allowing only `22/tcp` (SSH key-only), `80/tcp`, and `443/tcp` + `443/udp`. Never expose container port `8080` directly.
2. Create runtime directories outside git with strict `0600` / `0700` ownership for UID `10001`:

   ```bash
   sudo install -d -m 0700 -o 10001 -g 10001 /srv/aaa/data /srv/aaa/backups
   sudo install -d -m 0700 -o root -g root /srv/aaa/secrets
   ```

3. Generate secrets (`openssl rand -hex 32` for `AAA_SESSION_SECRET`, scrypt/Argon2id hash for `AAA_OPERATOR_PASSWORD_HASH`, SHA-256 hex for `AAA_SNAPSHOT_IMPORT_TOKEN_HASH`, and read-only GitHub fine-grained PAT with `metadata:read`, `actions:read`, `contents:read`, `security_events:read` only).
4. Create `/srv/aaa/secrets/targets.yaml` (`chmod 0600`) following `ops/hetzner/targets.example.yaml`.

## 3. Initial Deployment & Zero-Downtime Upgrades

```bash
docker compose -f ops/hetzner/compose.hetzner.yml config
docker compose -f ops/hetzner/compose.hetzner.yml pull
docker compose -f ops/hetzner/compose.hetzner.yml up -d
curl -fsS http://127.0.0.1:8080/api/healthz
```

- SQLite migrations (`0001_init.sql`) apply atomically inside `BEGIN IMMEDIATE` transactions on boot, verifying SHA-256 digests in `schema_migrations` before opening HTTP listeners.
- Zero-downtime Caddy configuration reloads: `docker exec aaa-caddy caddy reload --config /etc/caddy/Caddyfile`.

## 4. Observability, Heap Diagnostics & Prometheus `/metrics`

- `/api/healthz` returns minimal unauthenticated liveness (`{"status":"ok","db":"ok"}`).
- `/api/readyz` checks `SELECT 1`, migration integrity, and disk free space (`<15%` triggers warning).
- `/metrics` is gated by internal network isolation or `Authorization: Bearer <AAA_METRICS_TOKEN>`, exposing `aaa_http_request_duration_seconds`, `aaa_sync_duration_seconds`, `aaa_github_ratelimit_remaining`, `aaa_repos_quarantined`, `aaa_backup_last_success_timestamp_seconds`, and `aaa_backup_age_seconds`.
- Grafana dashboard and alert rules ship in `ops/hetzner/monitoring/grafana-dashboard.json` and `ops/hetzner/monitoring/prometheus-alerts.yml`.
- For live memory diagnostics on Node 22, send `SIGUSR2` when booted with `--heapsnapshot-signal=SIGUSR2` into `/tmp` inside the container, inspect offline, and never expose snapshots over HTTP.

## 5. Automated Encrypted SQLite `.backup` & Restore Drill

1. Never copy active `.sqlite`/`.sqlite-wal` files with `cp`. `ops/hetzner/backup.sh` executes:
   - `sqlite3 /data/aaa.sqlite ".backup '$STAGE_FILE'"`
   - `sqlite3 "$STAGE_FILE" "PRAGMA integrity_check;"` (aborts if not `ok`)
   - `zstd -T0 -19` compression + `age` (or `restic`) public-key encryption (private key kept strictly off-box)
   - SHA-256 verification and `14d` local / `30d` off-box pruning (retaining >=1 newest verified archive).
2. Install nightly systemd units from `ops/hetzner/systemd/aaa-backup.{service,timer}` (`02:15 UTC`).
3. Verify restore readiness with `scripts/verify-sqlite-restore.sh` (decrypts archive into a clean container `/data` volume, verifies `PRAGMA integrity_check`, boots server, and asserts `/api/readyz` `200` + exact row counts).

## 6. Rollback Procedure

1. Pin the previous immutable GHCR image digest in `ops/hetzner/compose.hetzner.yml`.
2. Stop the app container (`docker compose -f ops/hetzner/compose.hetzner.yml stop aaa-app`), restore the latest verified pre-upgrade `.backup` archive into `/srv/aaa/data/aaa.sqlite` if schema changed, and run `docker compose -f ops/hetzner/compose.hetzner.yml up -d`.
3. Confirm `/api/healthz` (`200`), `/api/readyz` (`200`), and `PRAGMA quick_check`.
