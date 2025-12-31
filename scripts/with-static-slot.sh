#!/usr/bin/env bash
# Run a heavy local check (full `npm run verify:local:static`, full vitest) in one of N machine-wide
# slots so concurrent agents queue instead of thrashing 12 vCPU into test timeouts.
# Usage: with-static-slot.sh <command...>     e.g. static-slot.sh npm run verify:local:static
# Uses the same two host-wide locks as the local static-slot launcher.
# User-level flock only (no root): it orders our own agents, it does not limit other users' load.
set -u
[ $# -gt 0 ] || { echo "usage: static-slot.sh <command...>" >&2; exit 2; }
SLOTS=2
DIR=/tmp/jcv-static-slots
mkdir -p "$DIR"
# Full static checks can hold a slot for minutes; refuse after 15min of contention.
# Tests/operators may shorten this limit, never extend the production maximum.
LIMIT=${STATIC_SLOT_WAIT_SECONDS:-900}
[[ "$LIMIT" =~ ^[1-9][0-9]{0,2}$ ]] && [ "$LIMIT" -le 900 ] || { echo "[static-slot] refuse: STATIC_SLOT_WAIT_SECONDS must be 1..900" >&2; exit 2; }
started=$SECONDS
waited=0
while true; do
  if [ $((SECONDS - started)) -ge "$LIMIT" ]; then
    echo "[static-slot] refuse: static slot acquisition timed out after ${LIMIT}s" >&2
    exit 124
  fi
  for i in $(seq 1 "$SLOTS"); do
    exec {fd}>"$DIR/slot-$i.lock"
    if flock -n "$fd"; then
      echo "[static-slot] slot $i/$SLOTS acquired after ${waited}s (pid $$)" >&2
      # Keep the lock FD, but deliver queue SIGTERM directly to the helper.
      exec "$@"
    fi
    exec {fd}>&-
  done
  if [ $((waited % 60)) -eq 0 ]; then echo "[static-slot] all $SLOTS slots busy, waiting (${waited}s)" >&2; fi
  waited=$((SECONDS - started))
  if [ "$waited" -ge "$LIMIT" ]; then
    echo "[static-slot] refuse: static slot acquisition timed out after ${LIMIT}s" >&2
    exit 124
  fi
  remaining=$((LIMIT - waited))
  delay=15
  [ "$remaining" -lt "$delay" ] && delay=$remaining
  sleep "$delay"
  waited=$((SECONDS - started))
done
