#!/usr/bin/env bash
# DEPRECATED 2026-05-14 — auto-loop.sh 違反 P2 deep-scan VM-first report-only
# 紀律（自動派工、Vercel URL probe）。改用 scripts/deep-scan.mjs（VM-first，
# report-only）。詳 docs/specs/2026-05-13-daily-analysis-state-contract.md
# § 12.6 第 26 條 + .tmp/p2-deep-scan-vm-first/followups.md。
set -euo pipefail
echo "[DEPRECATED] scripts/auto-loop.sh is disabled. Use scripts/deep-scan.mjs instead." >&2
exit 1
