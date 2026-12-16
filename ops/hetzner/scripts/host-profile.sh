#!/usr/bin/env bash
set -euo pipefail

echo "=== AAA Hetzner EU Passive Host Profile ==="
uname -srm
nproc || true
free -m || true
df -h /opt/aaa/data || df -h .
