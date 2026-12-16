#!/usr/bin/env bash
set -euo pipefail

BASE_URL="${1:-http://127.0.0.1:8080}"
echo "Probing AAA health endpoint at $BASE_URL/healthz ..."
curl -fsS "$BASE_URL/healthz" | grep -q '"status":"ok"'
echo "Health check OK at $BASE_URL/healthz"
