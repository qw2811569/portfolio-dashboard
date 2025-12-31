#!/usr/bin/env bash
set -euo pipefail

SCRIPT_DIR="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
SYSTEMD_DIR="${SCRIPT_DIR}/systemd"
# DEST_DIR is overridable so the installer can be REPLAYED under a temp root with fake sudo/systemctl
# (tests/deploy/install-cron-systemd.replay.test.js); production leaves it unset.
DEST_DIR="${DEST_DIR:-/etc/systemd/system}"

TIMERS=(
  jcv-compute-valuations
  jcv-collect-daily-events
  jcv-collect-target-prices
  jcv-collect-close
  jcv-collect-chips
  jcv-chips-correctness-gate
  jcv-collect-news
  jcv-confirm-daily-report
  jcv-generate-daily-analysis
  jcv-daily-snapshot
  jcv-morning-note
  jcv-server-health
  jcv-finmind-health
  jcv-deep-scan
  jcv-podcast-snapshot
  jcv-collect-corporate-action-preannouncements
  jcv-holdings-price-index
  jcv-benchmark-lane-verify
)

# Wave 6.2.3 — parameterized warmer template + per-dataset timer instances.
# The template `jcv-warm-finmind-dataset@.service` is installed once; each
# entry below corresponds to a `jcv-warm-finmind-dataset@<dataset>.timer`
# whose `Unit=` activates the matching template instance with `%i=<dataset>`.
WARMER_TEMPLATE="jcv-warm-finmind-dataset@.service"
WARMER_DATASETS=(
  price
  institutional
  shareholding
  valuation
  margin
)

# Services with no timer owner. Install these unit definitions, but never add them to TIMER_UNITS:
# systemd starts the alert template only through a runner unit's OnFailure= dependency.
SERVICE_ONLY_UNITS=(
  jcv-unit-failure-alert@.service
)

TIMER_UNITS=()
ROLLBACK_TIMER_UNITS=()
# The active-timer inventory decides what a failed run may roll back, so it must be COMPLETE or the
# run must stop before touching anything: a systemctl failure (even with partial stdout) is not an
# empty inventory (Codex R8 P1-C). Command substitution keeps the producer's exit status; the read loop
# is bash-3 compatible (no `mapfile`) so the replay test runs on macOS too.
# (`set +e` around the substitution rather than `|| var=$?`: the repo's `verify || <rhs>` corpus gate
# pins every `||` right-hand side in the tree, and this is a status capture, not a guard)
# the producer's stderr goes to a temp file that is removed on EVERY exit path (trap: a `set -e` stop or a
# signal after mktemp must not leave it behind — Codex R12 P2-C)
inventory_stderr=""
cleanup_inventory_stderr() {
  if [[ -n "${inventory_stderr}" ]]; then
    rm -f "${inventory_stderr}"
    inventory_stderr=""
  fi
}
# EXIT: cleanup only. The stop signals get their own handler below (they must TERMINATE, not just clean).
trap cleanup_inventory_stderr EXIT

INSTALL_PHASE="inventory"   # inventory → install → enable → done (what a stop signal must undo)

was_active_before() {
  local timer="$1"
  local active_timer

  # `${arr[@]+"${arr[@]}"}`: an EMPTY array under `set -u` is an error in bash 3 (the replay test's bash)
  for active_timer in ${ACTIVE_TIMERS_BEFORE[@]+"${ACTIVE_TIMERS_BEFORE[@]}"}; do
    [[ "${active_timer}" == "${timer}" ]] && return 0
  done

  return 1
}

# Undo only what THIS run enabled (never a timer that was active before the run). Shared by the
# ERR path and the stop-signal path.
rollback_newly_enabled() {
  local timer_unit
  echo "Disabling timers newly enabled by this run." >&2
  for timer_unit in ${ROLLBACK_TIMER_UNITS[@]+"${ROLLBACK_TIMER_UNITS[@]}"}; do
    if ! was_active_before "${timer_unit}"; then
      sudo systemctl disable --now "${timer_unit}" >&2
    fi
  done
  sudo systemctl daemon-reload >&2
}

rollback_enabled_timers() {
  local status=$?

  trap - ERR
  set +e

  echo "Install failed." >&2
  rollback_newly_enabled

  exit "${status}"
}

# A catchable stop signal (HUP / INT / TERM) is an operator's STOP, not a cleanup hint (Codex R14 P1):
# clean the temp file, undo this run's enables if we were in the enable phase, and exit with the
# signal's conventional status (128 + signum) — never continue the install.
on_stop_signal() {
  local name="$1" status="$2"
  trap - ERR HUP INT TERM
  set +e
  cleanup_inventory_stderr
  echo "Stopped by SIG${name} during phase '${INSTALL_PHASE}'." >&2
  if [[ "${INSTALL_PHASE}" == "enable" ]]; then
    rollback_newly_enabled
  fi
  exit "${status}"
}

# (the ERR trap is armed only from the install phase on: the inventory block below reports its own
# failures — and an ERR trap fires on a failing command even under `set +e`)
trap 'on_stop_signal HUP 129' HUP
trap 'on_stop_signal INT 130' INT
trap 'on_stop_signal TERM 143' TERM
# explicit template under TMPDIR: BSD mktemp ignores TMPDIR without one (the replay test asserts no leftovers there)
inventory_stderr="$(mktemp "${TMPDIR:-/tmp}/jcv-install-inventory.XXXXXX")"
set +e
inventory_raw="$(systemctl list-timers --no-legend --plain 'jcv-*' 2>"${inventory_stderr}")"
inventory_status=$?
set -e
if [[ "${inventory_status}" -ne 0 ]]; then
  # replay the producer's own reason before the generic refusal (Codex R10: `2>/dev/null` hid the D-Bus error)
  cat "${inventory_stderr}" >&2
  cleanup_inventory_stderr
  echo "Cannot read the active jcv-* timer inventory (systemctl list-timers exit ${inventory_status}); refusing to install." >&2
  exit 1
fi
cleanup_inventory_stderr
# The parser runs in the MAIN shell with its status checked (a process substitution's pipeline status is
# never collected — Codex R10 P1-B): blank lines are skipped; a non-empty row is only a row of THIS table
# when its last two fields are `<jcv-…>.timer <…>.service` (the row grammar; two-column garbage is not an
# inventory — Codex R12 P1-B); anything else exits 3 and refuses the run; `pipefail` makes any stage's
# failure the status.
set +e
inventory_units="$(printf '%s\n' "${inventory_raw}" \
  | awk 'NF == 0 { next } NF < 2 { exit 3 } $(NF-1) !~ /^jcv-.*\.timer$/ { exit 3 } $NF !~ /\.service$/ { exit 3 } { print $(NF-1) }' \
  | sed 's#^.*/##' \
  | sort -u)"
parser_status=$?
set -e
if [[ "${parser_status}" -ne 0 ]]; then
  echo "Malformed active jcv-* timer inventory (parser exit ${parser_status}); refusing to install." >&2
  exit 1
fi
ACTIVE_TIMERS_BEFORE=()
while IFS= read -r active_timer_line; do
  [[ -n "${active_timer_line}" ]] && ACTIVE_TIMERS_BEFORE+=("${active_timer_line}")
done <<< "${inventory_units}"


for timer in "${TIMERS[@]}"; do
  service_file="${SYSTEMD_DIR}/${timer}.service"
  timer_file="${SYSTEMD_DIR}/${timer}.timer"

  if [[ ! -f "${service_file}" || ! -f "${timer_file}" ]]; then
    echo "Missing systemd unit pair for ${timer}" >&2
    exit 1
  fi

  TIMER_UNITS+=("${timer}.timer")
done

# Verify the warmer template and each per-dataset timer file exists.
warmer_template_file="${SYSTEMD_DIR}/${WARMER_TEMPLATE}"
if [[ ! -f "${warmer_template_file}" ]]; then
  echo "Missing systemd template ${WARMER_TEMPLATE}" >&2
  exit 1
fi
for dataset in "${WARMER_DATASETS[@]}"; do
  warmer_timer_file="${SYSTEMD_DIR}/jcv-warm-finmind-dataset@${dataset}.timer"
  if [[ ! -f "${warmer_timer_file}" ]]; then
    echo "Missing systemd timer for warmer dataset ${dataset}" >&2
    exit 1
  fi
  TIMER_UNITS+=("jcv-warm-finmind-dataset@${dataset}.timer")
done

# Verify every explicit service-only owner exists. These files are copied below but intentionally
# never enabled, so a failed install's rollback ledger remains limited to timers this run enabled.
for service_only_unit in "${SERVICE_ONLY_UNITS[@]}"; do
  service_only_file="${SYSTEMD_DIR}/${service_only_unit}"
  if [[ ! -f "${service_only_file}" ]]; then
    echo "Missing service-only systemd unit ${service_only_unit}" >&2
    exit 1
  fi
done

trap rollback_enabled_timers ERR
INSTALL_PHASE="install"
for timer in "${TIMERS[@]}"; do
  sudo install -m 0644 "${SYSTEMD_DIR}/${timer}.service" "${DEST_DIR}/${timer}.service"
  sudo install -m 0644 "${SYSTEMD_DIR}/${timer}.timer" "${DEST_DIR}/${timer}.timer"
done

# Install warmer template once; install each per-dataset timer file.
sudo install -m 0644 "${warmer_template_file}" "${DEST_DIR}/${WARMER_TEMPLATE}"
for dataset in "${WARMER_DATASETS[@]}"; do
  sudo install -m 0644 \
    "${SYSTEMD_DIR}/jcv-warm-finmind-dataset@${dataset}.timer" \
    "${DEST_DIR}/jcv-warm-finmind-dataset@${dataset}.timer"
done
for service_only_unit in "${SERVICE_ONLY_UNITS[@]}"; do
  sudo install -m 0644 \
    "${SYSTEMD_DIR}/${service_only_unit}" \
    "${DEST_DIR}/${service_only_unit}"
done

sudo systemctl daemon-reload
INSTALL_PHASE="enable"
for timer_unit in "${TIMER_UNITS[@]}"; do
  ROLLBACK_TIMER_UNITS+=("${timer_unit}")
  sudo systemctl enable --now "${timer_unit}"
done
INSTALL_PHASE="done"
systemctl list-timers "${TIMER_UNITS[@]}"
