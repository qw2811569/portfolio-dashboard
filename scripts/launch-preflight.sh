#!/usr/bin/env bash

# A warning receipt belongs only to this process or its immediate launcher parent.
# Carry it through exec/pipelines so nested Cloud/remote launchers do not re-emit
# warnings into a combined provider stdout stream. Unrelated invocations reset it.
if [[ "${_launch_preflight_warning_pid:-}" != "$$" && "${_launch_preflight_warning_pid:-}" != "$PPID" ]]; then
  unset _launch_preflight_warning_pid
fi

launch_preflight_die() {
  echo "$1" >&2
  exit 1
}

# Admission only, not a reservation. GB in these legacy issue-1078 knobs means
# GiB (1024^3 bytes). Fake availability can only LOWER the real df measurement.
# Keep this before env loading, status writes, temp files and provider startup.
# Warn once per dispatch chain inside validated require_disk, before df,
# including low-space rejection. Rechecks still execute the full admission gate.
launch_preflight_require_disk() {
  local minimum="${GC_MIN_GB-10}" fake="${GC_FAKE_AVAIL_GB-}"
  local value path probe report available
  for value in "$minimum" "${fake:-0}"; do
    if [[ ! "$value" =~ ^[0-9]{1,6}(\.[0-9]{1,6})?$ ]]; then
      launch_preflight_die 'launch-preflight: GC_MIN_GB / GC_FAKE_AVAIL_GB must be non-negative decimal GiB (up to 6 digits each side)'
    fi
  done
  if ! LC_ALL=C awk -v n="$minimum" 'BEGIN { exit !(n > 0) }'; then
    launch_preflight_die 'launch-preflight: GC_MIN_GB must be greater than zero'
  fi
  if LC_ALL=C awk -v n="$minimum" 'BEGIN { exit !(n < 10) }'; then
    if [[ -z "${_launch_preflight_warning_pid:-}" ]]; then
      printf 'launch-preflight WARNING lowered-disk-threshold: GC_MIN_GB=%s GiB; default=10 GiB\n' "$minimum" >&2
    fi
    export _launch_preflight_warning_pid="$$"
  fi
  for path in "$@"; do
    [[ -n "$path" ]] || continue
    # For not-yet-created outputs measure the nearest existing ancestor without
    # creating anything. df follows existing symlinks, including output files.
    case "$path" in /*) probe="$path" ;; *) probe="$PWD/$path" ;; esac
    while [[ ! -e "$probe" ]]; do
      if [[ -L "$probe" ]]; then
        launch_preflight_die "launch-preflight: cannot resolve disk path $path (dangling symlink); provider not started"
      fi
      if ! probe="$(dirname "$probe")"; then
        launch_preflight_die 'launch-preflight: cannot resolve disk path'
      fi
    done
    if ! report="$(LC_ALL=C df -Pk "$probe" 2>/dev/null)"; then
      launch_preflight_die "launch-preflight: df failed for $path (probe $probe); provider not started. Run npm run sandbox:gc to inspect reclaimable worktrees"
    fi
    # POSIX -P emits one header and one data line; reject ambiguous/malformed
    # output instead of silently treating an empty field as zero or success.
    if ! available="$(printf '%s\n' "$report" | LC_ALL=C awk '
      NR == 2 && NF >= 6 && $2 ~ /^[0-9]+$/ && $3 ~ /^[0-9]+$/ &&
        $4 ~ /^[0-9]+$/ && length($4) <= 18 && $5 ~ /^[0-9]+%$/ { n = $4; valid = 1 }
      END { if (NR != 2) exit 1; if (!valid) exit 1; print n }')"; then
      launch_preflight_die "launch-preflight: invalid df availability for $path; provider not started"
    fi
    if ! LC_ALL=C awk -v k="$available" -v min="$minimum" -v fake="$fake" '
      BEGIN { gb = k / 1048576; if (fake != "" && fake + 0 < gb) gb = fake + 0;
        exit !(gb >= min) }'; then
      LC_ALL=C awk -v k="$available" -v min="$minimum" -v fake="$fake" -v p="$path" '
        BEGIN { gb = k / 1048576; if (fake != "" && fake + 0 < gb) gb = fake + 0;
          printf "launch-preflight: low disk for %s: available %.6f GiB < required %.6f GiB; provider not started. Run npm run sandbox:gc (dry-run first), reclaim space, then retry.\n", p, gb, min }' >&2
      exit 1
    fi
  done
}

launch_preflight_dispatch_disk() {
  local root
  for root in "$@"; do
    launch_preflight_require_disk "$root" "$root/.tmp" || return 1
  done
  launch_preflight_require_disk "$(pwd -P)" "${TMPDIR:-/tmp}" "${HOME:?}" \
    "${CODEX_HOME:-$HOME/.codex}" "${CLAUDE_CONFIG_DIR:-$HOME/.claude}" \
    "${XDG_CACHE_HOME:-$HOME/.cache}" "${CODEX_LAST_MESSAGE:-}" \
    "${CODEX_CLOUD_LEDGER:-}" "${MODEL_HANDOFF_EXECUTION_ROOT:-}" \
    "${MODEL_HANDOFF_WORKSPACE_ROOT:-}" "${AI_ACTIVITY_FILE:-}" "${AI_ACTIVITY_LOG_FILE:-}"
}

launch_preflight_require_command() {
  local cmd="${1:-}"
  local label="${2:-$cmd}"
  if [[ -z "$cmd" ]]; then
    launch_preflight_die "launch-preflight: missing command name"
  fi
  if ! command -v "$cmd" >/dev/null 2>&1; then
    launch_preflight_die "launch-preflight: ${label} not found in PATH"
  fi
}

# Load repo-root .env.local into the environment without clobbering explicit values.
#
# `dispatch-agents` SKILL.md documents `.env.local` as the source for
# AGENT_BRIDGE_REMOTE_URL / AGENT_BRIDGE_REMOTE_TOKEN, but nothing ever read it:
# the launchers only checked whether the variables were already exported, and a
# non-interactive shell exports nothing. So `--remote-vm` failed the preflight on
# a correctly-configured repo, and the documented canonical path never ran.
#
# Values already present in the environment win, so an explicit
# `AGENT_BRIDGE_REMOTE_URL=... bash scripts/launch-codex.sh` still overrides the file.
launch_preflight_load_env_local() {
  local root="${1:-}"
  [[ -n "$root" ]] || return 0
  local env_file="${root%/}/.env.local"
  [[ -f "$env_file" ]] || return 0

  local -a preset_names=() preset_values=()
  local name
  while IFS= read -r name; do
    [[ -n "$name" ]] || continue
    if [[ -n "${!name+x}" ]]; then
      preset_names+=("$name")
      preset_values+=("${!name}")
    fi
  done < <(sed -n 's/^\([A-Za-z_][A-Za-z0-9_]*\)=.*/\1/p' "$env_file")

  set -a
  # shellcheck disable=SC1090
  source "$env_file"
  set +a

  local i
  for i in "${!preset_names[@]}"; do
    export "${preset_names[$i]}=${preset_values[$i]}"
  done
}

launch_preflight_require_env() {
  local name="${1:-}"
  local hint="${2:-}"
  if [[ -z "$name" ]]; then
    launch_preflight_die "launch-preflight: missing env name"
  fi
  if [[ -n "${!name:-}" ]]; then
    return 0
  fi
  if [[ -n "$hint" ]]; then
    launch_preflight_die "launch-preflight: ${name} is required. ${hint}"
  fi
  launch_preflight_die "launch-preflight: ${name} is required"
}

launch_preflight_require_file() {
  local path="${1:-}"
  local hint="${2:-}"
  if [[ -z "$path" ]]; then
    launch_preflight_die "launch-preflight: missing file path"
  fi
  if [[ -r "$path" ]]; then
    return 0
  fi
  if [[ -n "$hint" ]]; then
    launch_preflight_die "launch-preflight: missing file ${path}. ${hint}"
  fi
  launch_preflight_die "launch-preflight: missing file ${path}"
}

launch_preflight_require_env_or_file() {
  local env_name="${1:-}"
  local file_path="${2:-}"
  local hint="${3:-}"
  if [[ -n "${env_name}" && -n "${!env_name:-}" ]]; then
    return 0
  fi
  if [[ -n "$file_path" && -r "$file_path" ]]; then
    return 0
  fi
  if [[ -n "$hint" ]]; then
    launch_preflight_die \
      "launch-preflight: ${env_name} or ${file_path} is required. ${hint}"
  fi
  launch_preflight_die "launch-preflight: ${env_name} or ${file_path} is required"
}
