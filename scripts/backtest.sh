#!/usr/bin/env bash
set -euo pipefail

DATE=""
CODE="all"
ROUNDS="10"

while [[ $# -gt 0 ]]; do
  case "$1" in
    --date)
      DATE="$2"
      shift 2
      ;;
    --code)
      CODE="$2"
      shift 2
      ;;
    --rounds)
      ROUNDS="$2"
      shift 2
      ;;
    *)
      echo "Unknown argument: $1" >&2
      exit 1
      ;;
  esac
done

BACKTEST_DATE="$DATE" BACKTEST_CODE="$CODE" BACKTEST_ROUNDS="$ROUNDS" node "$(dirname "$0")/backtest.mjs"
