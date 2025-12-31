#!/usr/bin/env bash
# Run before env/key loaders, help, status, or provider exec. Normal argv is untouched.
launcher_deny_intent() {
  local entry="$1" root="$2" arg intent=0 marker=0 input=0 stdin_arg=0
  shift 2
  for arg in "$@"; do
    if [[ "$arg" == - ]]; then stdin_arg=1; fi
    case "$arg" in --manifest|--manifest=*|--deny-read|--deny-read=*) intent=1 ;; esac
    if [[ "$arg" == *'JCV_DENY_READ_REQUIRED'* ]]; then marker=1; fi
    if [[ "$arg" != -* && -f "$arg" && -r "$arg" ]]; then
      if LC_ALL=C /usr/bin/grep -q 'JCV_DENY_READ_REQUIRED' "$arg"; then marker=1; fi
      input=1
    elif [[ "$arg" != -* ]]; then input=1
    fi
  done
  if [[ "$intent" == 1 ]]; then
    if [[ "$entry" != codex ]]; then
      echo 'DENY_UNSUPPORTED_MODE: only Linux Codex local file dispatch is supported' >&2
      exit 2
    fi
    exec /usr/bin/python3 -I "$root/scripts/launcher-deny-read.py" run "$@"
  fi
  if [[ "$marker" == 1 ]]; then
    echo 'DENY_MANIFEST_REQUIRED: deny marker requires a valid manifest' >&2
    exit 2
  fi
  # Match launcher dispatch before deciding whether inherited stdin is consumed.
  # Codex exec appends non-TTY stdin even with option values/inline/empty prompts.
  # A sole brief file replaces it with composed input; diagnostics do not read it.
  local forwarded=() first="" item remote="${AGENT_BRIDGE_REMOTE_DEFAULT:-0}"
  for item in "$@"; do
    case "$item" in
      --local) remote=0; continue ;;
      --remote-vm) remote=1; continue ;;
    esac
    forwarded+=("$item")
  done
  if [[ "${#forwarded[@]}" -gt 0 ]]; then first="${forwarded[0]}"; fi
  case "$first" in --help|-h|--version|-v) return 0 ;; esac
  if [[ "$entry" == codex ]]; then
    # The remote dispatcher consumes argv/files only; route flags are last-wins.
    if [[ "$remote" == 1 ]]; then return 0; fi
    if [[ "${#forwarded[@]}" -eq 1 && -f "$first" && -r "$first" ]]; then return 0; fi
    input=0
  fi
  # Check fd0 BEFORE command substitution: a closed fd could be reused for its
  # stdout pipe and cause the scanner to read its own output forever.
  if [[ ( "$input" == 0 || "$stdin_arg" == 1 ) && ! -t 0 ]] && [[ -e /dev/fd/0 ]]; then
    local encoded scan_rc
    # A complete brief must arrive within 2 seconds and fit in 16 MiB. Fail
    # closed before side effects on timeout/overflow; never pass a partial brief.
    # Base64 preserves NULs and trailing newlines without a raw temp file.
    if encoded="$(/usr/bin/python3 -I -c '
import base64, os, select, signal, stat, sys, time
try:
    kind = os.fstat(0)
    null_device = os.stat("/dev/null")
    if not (stat.S_ISREG(kind.st_mode) or stat.S_ISFIFO(kind.st_mode) or stat.S_ISSOCK(kind.st_mode) or
            (stat.S_ISCHR(kind.st_mode) and kind.st_rdev == null_device.st_rdev)):
        raise ValueError("unsupported stdin type")
    def timeout(signum, frame):
        raise TimeoutError("stdin deadline exceeded")
    signal.signal(signal.SIGALRM, timeout)
    signal.setitimer(signal.ITIMER_REAL, 2)
    deadline = time.monotonic() + 2
    data = bytearray()
    try:
        while True:
            left = deadline - time.monotonic()
            if left <= 0 or not select.select([0], [], [], left)[0]:
                raise ValueError("stdin deadline exceeded")
            chunk = os.read(0, 65536)
            if not chunk:
                break
            data.extend(chunk)
            if b"JCV_DENY_READ_REQUIRED" in data[-len(chunk)-21:]:
                print("DENY_MANIFEST_REQUIRED: deny stdin brief requires a manifest", file=sys.stderr)
                sys.exit(2)
            if len(data) > 16 * 1024 * 1024:
                raise ValueError("stdin exceeds 16 MiB")
    finally:
        signal.setitimer(signal.ITIMER_REAL, 0)
    sys.stdout.buffer.write(base64.b64encode(data))
except (OSError, ValueError) as error:
    print("DENY_INPUT_UNVERIFIABLE: " + str(error), file=sys.stderr)
    sys.exit(3)
')"; then
      exec 0< <(printf '%s' "$encoded" | /usr/bin/python3 -I -c 'import base64,sys;sys.stdout.buffer.write(base64.b64decode(sys.stdin.buffer.read()))')
    else
      scan_rc=$?
      exit "$scan_rc"
    fi
  fi
}
