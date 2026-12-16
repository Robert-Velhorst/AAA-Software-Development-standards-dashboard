#!/usr/bin/env bash
set -euo pipefail

TMP_DIR="$(mktemp -d)"
trap 'rm -rf "$TMP_DIR"' EXIT

DB_FILE="$TMP_DIR/source.sqlite"
BACKUP_DIR="$TMP_DIR/backups"
STATUS_FILE="$TMP_DIR/backup-status.json"

sqlite3 "$DB_FILE" "CREATE TABLE t(id INTEGER PRIMARY KEY, val TEXT); INSERT INTO t(val) VALUES ('aaa-ok');"
AAA_DB_PATH="$DB_FILE" AAA_BACKUP_DIR="$BACKUP_DIR" AAA_BACKUP_STATUS_PATH="$STATUS_FILE" bash ops/hetzner/backup.sh

grep -q '"restoreDrillPassed": true' "$STATUS_FILE"
echo "SQLite WAL backup + restore verification passed cleanly."
