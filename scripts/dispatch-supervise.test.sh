#!/usr/bin/env bash
# Regression test for scripts/dispatch-supervise.sh
# Run: bash scripts/dispatch-supervise.test.sh
#
# The claims under test are dynamic (did the group actually die, was a receipt
# actually written), so they are witnessed from OUTSIDE the supervised process:
# grandchild liveness is probed with `kill -0` from this shell, not asserted
# from anything the fake launcher printed about itself.
#
# No real agent is invoked. The test builds a throwaway ROOT_DIR containing a
# copy of the script plus a fake `launch-codex.sh`, so the production script
# needs no test-only override hook.

set -uo pipefail

REAL_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
SCRIPT="$REAL_ROOT/scripts/dispatch-supervise.sh"

PASS=0
FAIL=0
FAIL_DETAILS=()

ok() { PASS=$((PASS + 1)); printf '  ✓ %s\n' "$1"; }
bad() { FAIL=$((FAIL + 1)); FAIL_DETAILS+=("$1: $2"); printf '  ✗ %s\n' "$1"; }

check() { # name expected actual
  if [ "$2" = "$3" ]; then ok "$1"; else bad "$1" "expected [$2] got [$3]"; fi
}

# A pid read back from a fixture file. `0` and anything non-numeric are refused:
# `kill -0 0` succeeds and `kill -9 0` hits this test's own process group.
is_pid() { case "$1" in '' | *[!0-9]* | 0*) return 1 ;; esac; }

# One external PGID probe for both branches. A missing, dead or unreadable pid
# never becomes a member merely because an empty comparison happens to match.
pid_group_kind() { # pid
  local pgid
  if ! is_pid "$1"; then echo invalid; return; fi
  if ! kill -0 "$1" 2>/dev/null; then echo invalid; return; fi
  if [ "$(proc_state "$1")" != alive ]; then echo invalid; return; fi
  if ! pgid="$(ps -o pgid= -p "$1" 2>/dev/null)"; then echo invalid; return; fi
  pgid="${pgid//[[:space:]]/}"
  if ! is_pid "$pgid"; then echo invalid
  elif [ "$pgid" = "$1" ]; then echo "leader:$pgid"
  else echo "member-of:$pgid"; fi
}

# ps identity is a process-group number plus the complete lstart field. Both
# are re-read immediately before a watchdog signal; missing/malformed is unsafe.
pid_identity() { # pid
  local row pgid dow mon day clock year extra
  if ! is_pid "$1"; then return 1; fi
  if [ "$(proc_state "$1")" != alive ]; then return 1; fi
  if ! row="$(ps -o pgid=,lstart= -p "$1" 2>/dev/null)"; then return 1; fi
  read -r pgid dow mon day clock year extra <<< "$row"
  if ! is_pid "$pgid"; then return 1; fi
  if ! [[ "$dow" =~ ^[A-Za-z]{3}$ && "$mon" =~ ^[A-Za-z]{3}$ && "$day" =~ ^[0-9]{1,2}$ && "$clock" =~ ^[0-9]{2}:[0-9]{2}:[0-9]{2}$ && "$year" =~ ^[0-9]{4}$ ]]; then return 1; fi
  if [ -n "$extra" ]; then return 1; fi
  printf '%s|%s %s %s %s %s\n' "$pgid" "$dow" "$mon" "$day" "$clock" "$year"
}

# The paused cases' disposition trace has one line per event in the
# supervisor: step (before a command, from the DEBUG trap) or return (a
# function returning, from the RETURN trap), the function, the command (its
# tabs and newlines turned into spaces: they separate the fields and lines),
# I when HUP, INT and TERM were all ignored at that point, and the call depth.
# The command is only for messages, and only bash 3.2 gives the current one:
# bash 4 and later report, inside a trap, the command the trap interrupted
# (the supervisor's `sleep 5`). Nothing below decides on it.
# With `set -T` the first step in on_fatal_signal is the function-entry event
# (its command is the call, or for INT the previous command), so the second
# is the handler's first command. If that command calls a function, the next
# step is that function's entry event one level deeper, and the function's
# first command takes its place -- at any depth, so a helper that ignores
# first passes and one that waits first does not. ok when every event after
# that command -- the first one shows its effect -- has all three ignored,
# through the return of the EXIT trap's cleanup, so the state after
# cleanup's last command is seen too. Which command installs the ignore, and
# in which signal order, is not checked.
trace_check() { # trace-file
  awk -F '\t' '
    started == 0 && $1 == "step" && $2 == "on_fatal_signal" {
      seen++
      if (seen == 1) next
      first = $3
      depth = $5 + 0
      started = 1
      next
    }
    started == 1 && after == 0 && $1 == "step" && $5 + 0 > depth {
      depth = $5 + 0
      entered = 1
      next
    }
    started == 1 && after == 0 && entered == 1 && $1 == "step" {
      first = $3
      entered = 0
      next
    }
    started == 1 && $4 != "I" {
      if (after == 0) print "not all ignored after the first command in the handler [" first "]"
      else print "not all ignored at " $1 " [" $3 "] in " $2
      failed = 1
      exit
    }
    started == 1 { after = 1 }
    started == 1 && $1 == "return" && $2 == "cleanup_supervisor_snapshot" { cleanup = 1 }
    END {
      if (failed == 1) exit
      if (started == 0) print "no handler command in the trace"
      else if (cleanup == 0) print "trace stops before the EXIT trap cleanup returned"
      else print "ok"
    }' "$1" 2>&1
}

# Whether a process still runs, read from outside with ps: a zombie (exited,
# not yet reaped) and a reaped pid both count as gone. Kept out of `$(...)`:
# bash 3.2 ends a command substitution at a case pattern's `)`.
proc_state() { # pid
  case "$(ps -o stat= -p "$1" 2>/dev/null)" in
    '' | Z*) echo gone ;;
    *) echo alive ;;
  esac
}

check_alive_before_term() { # name pid role
  if ! is_pid "$2"; then
    bad "$1" "no $3 pid captured (got [$2])"
  elif kill -0 "$2" 2>/dev/null; then
    ok "$1"
  else
    bad "$1" "$3 $2 already gone before TERM"
  fi
}

check_reaped() { # name pid role when
  if ! is_pid "$2"; then
    bad "$1" "no $3 pid to probe (got [$2])"
  elif kill -0 "$2" 2>/dev/null; then
    bad "$1" "$3 $2 still alive $4"
    kill -9 "$2" 2>/dev/null
  else
    ok "$1"
  fi
}

# A signalled run's receipt against a full typed spec: the exact key set, and
# for every key its JSON type and value. Each expected value is a constant of
# the signal path, an argument of this invocation, a file size measured after
# the run, or (duration) a range this shell timed from outside -- never
# something the supervisor printed. Prints `ok` or every mismatch.
#
# The duration range has two ends, each timed on the side of its observation
# that makes a slow test shell widen it, never narrow it (#1172). `hi` is
# t1 - t0: t0 is read before the supervisor starts (STARTED_EPOCH >= t0) and t1
# after `wait` returns (ended <= t1). `lo` is t_sig + 2 - t_up: t_up is read
# after this shell saw the launcher's child pid, which the supervisor starts
# after reading STARTED_EPOCH (STARTED_EPOCH <= t_up); t_sig is read before the
# first signal is sent, and the handler starts only after that signal arrives,
# then sends TERM, sleeps its 2 s grace and sends KILL before it reads `ended`
# (ended >= t_sig + 2) -- the same grace the `v >= 2` below stands on. Nothing
# here depends on when the launcher actually dies. Each case waits between
# t_up and t_sig (3 s; 12 s in TERM-late), so lo >= 5 (>= 14 in TERM-late): a
# receipt that reports only the grace (or any constant below that) fails. In
# the normal fixture the supervisor is running through that wait; if this shell
# is descheduled long enough for the deadline or a paused hook's poll limit to
# fire first, there is no signalled receipt and the other checks fail. Seconds
# from `date +%s` keep these orders, so no tolerance is added. This assumes the
# wall clock is not stepped during the case. The old single `elapsed` with a 5s
# allowance below it counted whatever this shell did after the receipt was
# written against the supervisor. `lo` is `missing` when an anchor was not
# observed; that fails.
#
# What one range cannot see: a misreport that stays inside that case's
# [lo, hi] is not guaranteed to be caught, and every short case has about the
# same real duration, so one constant can sit inside all of their ranges
# (#1172 R16: a receipt hard-wired to 5 or 6 passed). TERM-late waits longer,
# and duration_separation below reports whether this run's ranges came apart:
# when TERM-late's lo is above every other case's hi, no constant fits them
# all, so any unconditional constant fails at least one case. It is reported,
# not checked -- load can close the gap, and failing on load is the #1172 false
# red -- and a run that does not show `separated=yes` proves nothing about
# constants. Not covered at all: a constant written only on some signal's or
# the paused path, `real mod k`, or a value capped outside the tested durations.
receipt_check() { # receipt.json label agent brief signal deadline outdir lo hi
  node -e '
    const fs = require("fs")
    const [file, label, agent, brief, signal, deadline, outdir, lo, hi] = process.argv.slice(1)
    let r
    try {
      r = JSON.parse(fs.readFileSync(file, "utf8"))
    } catch (e) {
      console.log("unreadable receipt: " + e.message)
      process.exit(0)
    }
    const size = (p) => (fs.existsSync(p) ? fs.statSync(p).size : 0)
    const within = (v) => Number.isInteger(v) && v >= 2 && lo !== "missing" && v >= Number(lo) && v <= Number(hi)
    const spec = {
      label, agent, brief,
      status: "signalled", signal, exitCode: 143, launcherExit: null, timedOut: false,
      deadlineSeconds: Number(deadline),
      durationSeconds: within,
      deliveryFile: outdir + "/delivery.md",
      deliveryBytes: size(outdir + "/delivery.md"),
      logBytes: size(outdir + "/run.log"),
      networkErrorSeen: false, quotaErrorSeen: false, stallSeconds: null,
    }
    const bad = []
    const want = Object.keys(spec).sort().join(" ")
    const have = Object.keys(r).sort().join(" ")
    if (want !== have) bad.push("keys: expected [" + want + "] got [" + have + "]")
    for (const [k, e] of Object.entries(spec)) {
      const v = r[k]
      if (typeof e === "function") {
        if (!e(v)) bad.push(k + ": expected an integer >= 2, >= lo " + lo + " and <= hi " + hi + ", got " + JSON.stringify(v))
      } else if (JSON.stringify(v) !== JSON.stringify(e)) {
        bad.push(k + ": expected " + JSON.stringify(e) + " got " + JSON.stringify(v))
      }
    }
    console.log(bad.length ? bad.join("; ") : "ok")
  ' "$@"
}

# A receipt's key set, sorted, plus any extra names given.
receipt_keys() { # receipt.json [extra-key...]
  node -e '
    let r
    try {
      r = JSON.parse(require("fs").readFileSync(process.argv[1], "utf8"))
    } catch (e) {
      console.log("unreadable receipt: " + e.message)
      process.exit(0)
    }
    console.log(Object.keys(r).concat(process.argv.slice(2)).sort().join(" "))
  ' "$@"
}

SANDBOX="$(mktemp -d)"
trap 'rm -rf "$SANDBOX"' EXIT

# Throwaway ROOT_DIR: scripts/ holds the real supervisor plus fake launchers.
mkdir -p "$SANDBOX/scripts"
cp "$SCRIPT" "$SANDBOX/scripts/dispatch-supervise.sh"
SUP="$SANDBOX/scripts/dispatch-supervise.sh"

make_launcher() { # name body
  cat > "$SANDBOX/scripts/launch-$1.sh" <<EOF
#!/usr/bin/env bash
$2
EOF
  chmod +x "$SANDBOX/scripts/launch-$1.sh"
}

BRIEF="$SANDBOX/brief.md"
printf 'fake brief\n' > "$BRIEF"

# A directory named with a quote, a backslash, every byte below 0x20 and a
# trailing backslash. The signal cases and 12g keep their brief and outdirs
# in it, so a writer that changes any of those bytes in a path shows up
# (#1158).
ODD_DIR="$SANDBOX/odd \"q\" \\"
for ((odd_b = 1; odd_b < 32; odd_b++)); do
  printf -v odd_ch "\\$(printf '%03o' "$odd_b")"
  ODD_DIR+="$odd_ch"
done
ODD_DIR+='\'
mkdir -p "$ODD_DIR"
ODD_BRIEF="$ODD_DIR/brief.md"
printf 'fake brief\n' > "$ODD_BRIEF"

echo "dispatch-supervise.sh regression tests"
echo "--------------------------------------"

# 0. Startup signals (#1164). DEBUG pauses only sandbox processes; the Node
# parent sends real signals and reads receipt bytes and process state itself.
# No hook starts background work except the unrelated-pid control, captured
# before supervisor initialization. The watchdog contains failures only.
node --input-type=commonjs - "$SANDBOX" "$SUP" <<'JS'
const fs = require('node:fs');
const path = require('node:path');
const { spawn, spawnSync } = require('node:child_process');
const assert = require('node:assert/strict');
const [sandbox, sup] = process.argv.slice(2);
const sleep = ms => new Promise(r => setTimeout(r, ms));
const alive = pid => {
  if (!pid) return false;
  const result = spawnSync('ps', ['-o', 'stat=', '-p', String(pid)], { encoding: 'utf8' });
  return result.status === 0 && result.stdout.trim() !== '' && !result.stdout.trim().startsWith('Z');
};
const pidAt = file => fs.existsSync(file) ? Number(fs.readFileSync(file, 'utf8').trim()) : 0;
const perlLookup = spawnSync('bash', ['-c', 'command -v perl'], { encoding: 'utf8' });
const realPerl = perlLookup.status === 0 ? perlLookup.stdout.trim() : '';
assert.ok(realPerl, 'EARLY_PROBE_ENV_UNSUPPORTED: perl required for external signal observer');
assert.ok(alive(process.pid), 'EARLY_PROBE_ENV_UNSUPPORTED: ps cannot observe the test parent');
const bin = path.join(sandbox, 'early-bin');
fs.mkdirSync(bin);
fs.writeFileSync(path.join(bin, 'perl'), `#!/usr/bin/env bash
if [ "$EARLY_PHASE" = group-pending ]; then
  echo $$ > "$EARLY_DIR/group-pending.pid"
  # Wait in this PID. A separate sleep child can make Bash log "Terminated"
  # when the supervisor signals descendants before their parent.
  exec "$EARLY_REAL_PERL" -e 'sleep'
fi
exec "$EARLY_REAL_PERL" "$@"
`, { mode: 0o755 });
const hook = path.join(sandbox, 'early-hooks.sh');
fs.writeFileSync(hook, `
# Bash <5.2 exposes the bash executable as $0 while sourcing BASH_ENV.
# Install unconditionally; identify the snapshot only when the hook runs.
printf '%s\\n' "$BASH_VERSION" > "$EARLY_DIR/hook-loaded"
early_pause() {
  builtin trap - DEBUG
  echo paused > "$EARLY_DIR/paused"
  while [ ! -f "$EARLY_DIR/release" ]; do sleep 0.05; done
}
early_step() {
  if [ "$0" != "\${DISPATCH_SUPERVISE_SNAPSHOT_PATH:-}" ]; then return 0; fi
  if [ "$BASH_SUBSHELL" != 0 ]; then return 0; fi
  if [ "\${EARLY_INITIALIZED:-0}" != 1 ]; then
    EARLY_INITIALIZED=1
    if [ "$EARLY_PREVIOUS" = live ]; then
      sleep 90 &
      echo $! > "$EARLY_DIR/unrelated.pid"
    fi
    EARLY_ASYNC0="\${!:-}"
    printf '%s\\n' "$DISPATCH_SUPERVISE_SNAPSHOT_PATH" > "$EARLY_DIR/snapshot"
    printf '%s\\n' "$BASH_COMMAND" > "$EARLY_DIR/activation-command"
    printf '%s\\n' "$BASH_VERSION" >> "$EARLY_DIR/activated"
  fi
  if [ "$EARLY_PHASE" = capture ] && [ "\${!:-}" != "$EARLY_ASYNC0" ]; then early_pause; return 0; fi
  case "$EARLY_PHASE:$BASH_COMMAND" in
    'unknown:mkdir -p "$OUTDIR"'|'json:json_escape "$LABEL"'|'prespawn:command -v perl'*|'child:TIMED_OUT=0'|'group-pending:CHILD=$!'|'write-failed:json_escape "$LABEL"') early_pause ;;
  esac
  return 0
}
builtin trap early_step DEBUG
`);
// Exercise the same hook in a short-lived process before any lifecycle case.
// A successful exit without activation is a missing capability, not a skip.
const capabilityDir = path.join(sandbox, 'early-capability');
fs.mkdirSync(capabilityDir);
const capabilityScript = path.join(capabilityDir, 'runtime.sh');
fs.writeFileSync(capabilityScript, 'printf %s runtime-completed\n');
const capability = spawnSync('bash', [capabilityScript], {
  env: { ...process.env, BASH_ENV: hook, EARLY_DIR: capabilityDir, EARLY_PHASE: 'capability', EARLY_PREVIOUS: 'none', DISPATCH_SUPERVISE_SNAPSHOT_PATH: capabilityScript },
  encoding: 'utf8', timeout: 5000,
});
const loaded = path.join(capabilityDir, 'hook-loaded');
const activated = path.join(capabilityDir, 'activated');
const bashVersion = fs.existsSync(loaded) ? fs.readFileSync(loaded, 'utf8').trim() : 'unknown';
assert.equal(capability.status, 0, `EARLY_PROBE_ENV_UNSUPPORTED: runtime capability process failed (${capability.error ? capability.error.code : capability.signal})`);
assert.ok(fs.existsSync(loaded), 'EARLY_PROBE_ENV_UNSUPPORTED: BASH_ENV hook not loaded');
assert.ok(fs.existsSync(activated), `EARLY_PROBE_ENV_UNSUPPORTED: DEBUG hook not activated; Bash=${bashVersion}`);
assert.equal(capability.stdout, 'runtime-completed', 'capability hook must not pollute stdout');
assert.equal(fs.readFileSync(activated, 'utf8'), bashVersion + '\n', 'capability hook initializes exactly once');
console.log(`early-probe environment: Bash=${bashVersion} Node=${process.version}; BASH_ENV/DEBUG/ps available`);
const launcher = path.join(sandbox, 'scripts', 'launch-codex.sh');
fs.writeFileSync(launcher, `#!/usr/bin/env bash
trap '' TERM
printf 'launch log\\n'
printf 'partial delivery\\n' > "$CODEX_LAST_MESSAGE"
echo $$ > "$EARLY_DIR/launcher.pid"
bash -c 'trap "" TERM; echo $$ > "$EARLY_DIR/kid.pid"; while :; do sleep 1; done' &
( bash -c 'trap "" TERM; echo $$ > "$EARLY_DIR/detached.pid"; while :; do sleep 1; done' & )
while :; do sleep 1; done
`);
(async () => {
  let passed = 0;
  let failed = 0;
  const phases = ['unknown', 'json', 'prespawn', 'capture', 'child', 'group-pending', 'write-failed'];
  const selected = process.env.DISPATCH_SUPERVISE_TEST_EARLY_PHASE;
  assert.ok(selected ? phases.includes(selected) : true, 'unknown startup test phase');
  for (const phase of phases.filter(p => selected ? p === selected : true)) {
    const signals = ['HUP', 'INT', 'TERM'];
    const selectedSignal = process.env.DISPATCH_SUPERVISE_TEST_EARLY_SIGNAL;
    assert.ok(selectedSignal ? signals.includes(selectedSignal) : true, 'unknown startup test signal');
    for (const signal of signals.filter(s => selectedSignal ? s === selectedSignal : true)) {
      const dir = path.join(sandbox, `early-${phase}-${signal}`);
      fs.mkdirSync(dir);
      const out = path.join(dir, 'out "q"\\\t');
      const brief = path.join(dir, 'brief "q"\\\n.md');
      const label = `early-${phase}-"\\\t\n`;
      fs.writeFileSync(brief, 'fake brief');
      // JSON preparation is before stale-output removal. These sizes must not
      // be attributed to a launcher that never ran.
      if (['json', 'write-failed'].includes(phase)) {
        fs.mkdirSync(out);
        fs.writeFileSync(path.join(out, 'delivery.md'), 'stale delivery');
        fs.writeFileSync(path.join(out, 'run.log'), 'stale log');
        if (phase === 'write-failed') fs.mkdirSync(path.join(out, 'receipt.json'));
      }
      const err = fs.openSync(path.join(dir, 'stderr'), 'w');
      const t0 = Math.floor(Date.now() / 1000);
      const child = spawn(realPerl, ['-e', 'setpgrp(0,0); $SIG{$_}="DEFAULT" for qw(INT HUP TERM); exec @ARGV or die "exec failed";',
        'bash', sup, '--label', label, '--agent', 'codex', '--brief', brief, '--outdir', out, '--deadline', '30'], {
        env: { ...process.env, BASH_ENV: hook, EARLY_DIR: dir, EARLY_PHASE: phase, EARLY_PREVIOUS: 'live', EARLY_REAL_PERL: realPerl, PATH: bin + path.delimiter + process.env.PATH },
        stdio: ['ignore', 'ignore', err],
      });
      fs.closeSync(err);
      const exited = new Promise(r => child.on('exit', (code, signal) => r({ code, signal })));
      try {
        const until = Date.now() + 15000;
        while (!fs.existsSync(path.join(dir, 'paused')) && Date.now() < until && alive(child.pid)) await sleep(25);
        assert.ok(fs.existsSync(path.join(dir, 'hook-loaded')), `EARLY_PROBE_ENV_UNSUPPORTED: ${phase}/${signal}: BASH_ENV hook not loaded`);
        assert.ok(fs.existsSync(path.join(dir, 'activated')), `EARLY_PROBE_ENV_UNSUPPORTED: ${phase}/${signal}: snapshot DEBUG hook not activated; Bash=${bashVersion}`);
        assert.ok(fs.existsSync(path.join(dir, 'paused')), `EARLY_PROBE_BOUNDARY_NOT_OBSERVED: ${phase}/${signal}; Bash=${bashVersion}; supervisorAlive=${alive(child.pid)}; stderr=${JSON.stringify(fs.readFileSync(path.join(dir, 'stderr'), 'utf8'))}`);
        assert.equal(fs.readFileSync(path.join(dir, 'activated'), 'utf8'), bashVersion + '\n', 'snapshot hook initializes exactly once before the lifecycle boundary');
        assert.equal(fs.readFileSync(path.join(dir, 'activation-command'), 'utf8'), 'set -uo pipefail\n', 'fixture initializes at snapshot entry before production async spawn');
        const started = ['capture', 'child'].includes(phase);
        if (started) {
          while (!(pidAt(path.join(dir, 'kid.pid')) && pidAt(path.join(dir, 'detached.pid'))) && Date.now() < until) await sleep(25);
          assert.ok(alive(pidAt(path.join(dir, 'launcher.pid'))), 'launcher must be alive before signal');
          assert.ok(alive(pidAt(path.join(dir, 'kid.pid'))), 'grandchild must be alive before signal');
          assert.ok(alive(pidAt(path.join(dir, 'detached.pid'))), 'reparented grandchild must be alive before signal');
        } else {
          if (phase === 'group-pending') {
            while (!pidAt(path.join(dir, 'group-pending.pid')) && Date.now() < until) await sleep(25);
            assert.ok(alive(pidAt(path.join(dir, 'group-pending.pid'))), 'child exists before group establishment');
          }
          assert.equal(pidAt(path.join(dir, 'launcher.pid')), 0, 'launcher started too early');
        }
        child.kill('SIG' + signal);
        // Release only the DEBUG hook's synchronous wait, after the signal
        // has been delivered. The production command is then interrupted.
        fs.writeFileSync(path.join(dir, 'release'), 'release');
        let watchdog;
        const result = await Promise.race([exited, new Promise(r => { watchdog = setTimeout(() => r({ watchdog: true }), 10000); })]);
        clearTimeout(watchdog);
        assert.equal(alive(pidAt(path.join(dir, 'launcher.pid'))), false, 'launcher orphan after signal');
        assert.equal(alive(pidAt(path.join(dir, 'kid.pid'))), false, 'grandchild orphan after signal');
        assert.equal(alive(pidAt(path.join(dir, 'detached.pid'))), false, 'reparented grandchild orphan after signal');
        assert.equal(alive(pidAt(path.join(dir, 'group-pending.pid'))), false, 'pre-group child orphan after signal');
        assert.deepEqual(result, { code: 143, signal: null }, 'caught signal must exit 143');
        const t1 = Math.floor(Date.now() / 1000);
        assert.ok(alive(pidAt(path.join(dir, 'unrelated.pid'))), 'unrelated background pid was killed');
        const snapshot = fs.readFileSync(path.join(dir, 'snapshot'), 'utf8').trim();
        assert.equal(fs.existsSync(snapshot), false, 'private snapshot must be cleaned');
        const receipt = path.join(out, 'receipt.json');
        if (phase === 'unknown') {
          assert.equal(fs.existsSync(receipt), false, 'unknown path must not fabricate receipt');
          assert.match(fs.readFileSync(path.join(dir, 'stderr'), 'utf8'), /receipt unavailable before output path initialization/);
          assert.equal(fs.existsSync(out), false, 'unknown path must not create output directory');
        } else if (phase === 'write-failed') {
          assert.match(fs.readFileSync(path.join(dir, 'stderr'), 'utf8'), /receipt write failed:/, 'write failure must be reported explicitly');
        } else {
          assert.equal(fs.existsSync(receipt), true, 'signalled receipt must exist');
          const actual = JSON.parse(fs.readFileSync(receipt, 'utf8'));
          assert.ok(Number.isInteger(actual.durationSeconds) && actual.durationSeconds >= 0 && actual.durationSeconds <= t1 - t0, 'external duration bound');
          const size = name => started ? fs.statSync(path.join(out, name)).size : 0;
          assert.deepEqual(actual, {
            label, agent: 'codex', brief, status: 'signalled', signal, exitCode: 143,
            launcherExit: null, timedOut: false, deadlineSeconds: 30,
            durationSeconds: actual.durationSeconds, deliveryFile: path.join(out, 'delivery.md'),
            deliveryBytes: size('delivery.md'), logBytes: size('run.log'),
            networkErrorSeen: false, quotaErrorSeen: false, stallSeconds: null,
          }, 'typed receipt compared with invocation inputs and external file sizes');
        }
        console.log(`  ✓ early-${phase}-${signal}`);
        passed++;
      } catch (error) {
        console.log(`  ✗ early-${phase}-${signal}: ${error.message}`);
        failed++;
      } finally {
        // Failure-domain cleanup stays outside the supervisor. Never signal a
        // group obtained from fixture data; only the parent's own spawn pid.
        try { process.kill(-child.pid, 'SIGKILL'); } catch {}
        const snapshotFile = path.join(dir, 'snapshot');
        if (fs.existsSync(snapshotFile)) {
          const snapshot = fs.readFileSync(snapshotFile, 'utf8').trim();
          if (/^dispatch-supervise\.[A-Za-z0-9]{6}$/.test(path.basename(path.dirname(snapshot))) && path.basename(snapshot) === 'dispatch-supervise.sh') {
            fs.rmSync(snapshot, { force: true });
            try { fs.rmdirSync(path.dirname(snapshot)); } catch {}
          }
        }
        for (const file of ['launcher.pid', 'kid.pid', 'detached.pid', 'unrelated.pid', 'group-pending.pid']) {
          const pid = pidAt(path.join(dir, file));
          if (Number.isInteger(pid) && pid > 1 && alive(pid)) { try { process.kill(pid, 'SIGKILL'); } catch {} }
        }
      }
    }
  }
  console.log(`early-startup PASS=${passed} FAIL=${failed}`);
  process.exitCode = failed ? 1 : 0;
})();
JS
check "early-startup-external-probes" "0" "$?"
# Narrow mutation reruns use the same committed observer and sandbox, without
# spending time on the unrelated heartbeat/quoting cases below.
if [ "${DISPATCH_SUPERVISE_TEST_EARLY_ONLY:-0}" = 1 ]; then
  echo "PASS=$PASS FAIL=$FAIL"
  [ "$FAIL" = 0 ] && exit 0
  exit 1
fi

# 1. Happy path: launcher writes CODEX_LAST_MESSAGE and exits 0.
make_launcher codex 'printf "delivered\n" > "$CODEX_LAST_MESSAGE"; echo "some log"; exit 0'
OUT1="$SANDBOX/out1"
bash "$SUP" --label T1 --agent codex --brief "$BRIEF" --outdir "$OUT1" --deadline 30 >/dev/null 2>&1
check "happy-path-exit-0" "0" "$?"
check "happy-path-status-ok" "ok" "$(grep -o '"status": "[a-z_]*"' "$OUT1/receipt.json" | cut -d'"' -f4)"
[ -s "$OUT1/delivery.md" ] && ok "happy-path-delivery-written" || bad "happy-path-delivery-written" "delivery.md empty"

# 2. Launcher exits 0 but writes nothing → must fail closed, not report success.
#    This is the "green PR with no artifact" shape the repo has been burned by.
make_launcher codex 'echo "chatty but produced nothing"; exit 0'
OUT2="$SANDBOX/out2"
bash "$SUP" --label T2 --agent codex --brief "$BRIEF" --outdir "$OUT2" --deadline 30 >/dev/null 2>&1
check "no-delivery-exit-3" "3" "$?"
check "no-delivery-status" "no_delivery" "$(grep -o '"status": "[a-z_]*"' "$OUT2/receipt.json" | cut -d'"' -f4)"

# 3. Launcher fails → status launcher_failed, receipt still written.
make_launcher codex 'echo "boom" >&2; exit 7'
OUT3="$SANDBOX/out3"
bash "$SUP" --label T3 --agent codex --brief "$BRIEF" --outdir "$OUT3" --deadline 30 >/dev/null 2>&1
check "launcher-failed-exit-1" "1" "$?"
check "launcher-failed-status" "launcher_failed" "$(grep -o '"status": "[a-z_]*"' "$OUT3/receipt.json" | cut -d'"' -f4)"
check "launcher-failed-records-child-exit" "7" "$(grep -o '"launcherExit": [0-9]*' "$OUT3/receipt.json" | awk '{print $2}')"

# 4. Deadline: the grandchild must die too. Witnessed from this shell via kill -0
#    on the pid the fake launcher parked on disk — not from the launcher's own
#    claim about itself.
make_launcher codex 'sleep 600 & echo $! > "$OUTDIR_PROBE"; wait'
OUT4="$SANDBOX/out4"
export OUTDIR_PROBE="$SANDBOX/grandchild.pid"
bash "$SUP" --label T4 --agent codex --brief "$BRIEF" --outdir "$OUT4" --deadline 5 >/dev/null 2>&1
RC4=$?
check "deadline-exit-124" "124" "$RC4"
check "deadline-status" "timeout" "$(grep -o '"status": "[a-z_]*"' "$OUT4/receipt.json" | cut -d'"' -f4)"
check "deadline-timedOut-flag" "true" "$(grep -o '"timedOut": [a-z]*' "$OUT4/receipt.json" | awk '{print $2}')"
sleep 2
GPID="$(cat "$SANDBOX/grandchild.pid" 2>/dev/null || echo '')"
if [ -z "$GPID" ]; then
  bad "deadline-kills-grandchild" "fake launcher never recorded a grandchild pid"
elif kill -0 "$GPID" 2>/dev/null; then
  kill -KILL "$GPID" 2>/dev/null
  bad "deadline-kills-grandchild" "grandchild $GPID survived the deadline"
else
  ok "deadline-kills-grandchild"
fi
unset OUTDIR_PROBE

# 5. Stale delivery from a previous attempt must not be inherited.
OUT5="$SANDBOX/out5"
mkdir -p "$OUT5"
printf 'STALE FROM EARLIER RUN\n' > "$OUT5/delivery.md"
make_launcher codex 'echo "produced nothing this time"; exit 0'
bash "$SUP" --label T5 --agent codex --brief "$BRIEF" --outdir "$OUT5" --deadline 30 >/dev/null 2>&1
check "stale-delivery-not-inherited-exit" "3" "$?"
if grep -q 'STALE FROM EARLIER RUN' "$OUT5/delivery.md" 2>/dev/null; then
  bad "stale-delivery-removed" "old delivery.md survived and would be read as this run's output"
else
  ok "stale-delivery-removed"
fi

# 6. Network failure is recorded rather than silently retried.
make_launcher qwen 'echo "request failed: EHOSTUNREACH"; exit 1'
OUT6="$SANDBOX/out6"
bash "$SUP" --label T6 --agent qwen --brief "$BRIEF" --outdir "$OUT6" --deadline 30 >/dev/null 2>&1
check "network-error-flagged" "true" "$(grep -o '"networkErrorSeen": [a-z]*' "$OUT6/receipt.json" | awk '{print $2}')"

# 7-11. Delivery-path injection for non-codex agents. A qwen run on 2026-08-07
#    produced 13 KB of real analysis and still scored `no_delivery` because the
#    brief never said where to write. The instruction is now injected by the
#    supervisor, so a brief author cannot forget it.
make_launcher qwen 'cp "$2" "$SEEN_BRIEF"; echo ok; exit 0'
OUT11="$SANDBOX/out11"
export SEEN_BRIEF="$SANDBOX/seen-brief.md"
bash "$SUP" --label T11 --agent qwen --brief "$BRIEF" --outdir "$OUT11" --deadline 30 >/dev/null 2>&1
if grep -qF "$OUT11/delivery.md" "$SEEN_BRIEF" 2>/dev/null; then
  ok "qwen-brief-carries-delivery-path"
else
  bad "qwen-brief-carries-delivery-path" "injected brief never mentions $OUT11/delivery.md"
fi
grep -q 'fake brief' "$SEEN_BRIEF" 2>/dev/null \
  && ok "qwen-brief-keeps-original-content" \
  || bad "qwen-brief-keeps-original-content" "original brief text was dropped"
[ "$(head -1 "$SEEN_BRIEF" 2>/dev/null)" = "fake brief" ] \
  && ok "qwen-injection-is-appended-not-prepended" \
  || bad "qwen-injection-is-appended-not-prepended" "first line is not the original brief's"

# Codex must NOT get the injection — it already has CODEX_LAST_MESSAGE, and a
# second set of instructions is a chance to write the file twice.
make_launcher codex 'cp "$2" "$SEEN_BRIEF"; printf "d\n" > "$CODEX_LAST_MESSAGE"; exit 0'
OUT12="$SANDBOX/out12"
bash "$SUP" --label T12 --agent codex --brief "$BRIEF" --outdir "$OUT12" --deadline 30 >/dev/null 2>&1
if grep -q '派工監督器注入' "$SEEN_BRIEF" 2>/dev/null; then
  bad "codex-brief-not-injected" "codex brief was rewritten; it uses CODEX_LAST_MESSAGE"
else
  ok "codex-brief-not-injected"
fi
[ "$(cat "$SEEN_BRIEF" 2>/dev/null)" = "$(cat "$BRIEF")" ] \
  && ok "codex-gets-original-brief-unchanged" \
  || bad "codex-gets-original-brief-unchanged" "codex received a modified brief"
unset SEEN_BRIEF

# 12a-12c. Provider quota exhaustion is its own retry class. On 2026-08-19 a codex
#    run died in 10s with "You've hit your usage limit ... try again at Aug 20th",
#    and the receipt recorded networkErrorSeen:false with nothing else to go on —
#    a caller could not tell "retry in a minute" from "retry tomorrow". The two
#    flags must be independent, so these assert both directions, not just the
#    positive case: a quota failure must NOT look like a network failure, and a
#    network failure must NOT look like a quota failure.
make_launcher codex 'echo "ERROR: You'"'"'ve hit your usage limit. Visit https://example/usage to purchase more credits or try again at Aug 20th, 2026 11:29 AM."; exit 1'
OUTQ1="$SANDBOX/out18"
bash "$SUP" --label TQ1 --agent codex --brief "$BRIEF" --outdir "$OUTQ1" --deadline 30 >/dev/null 2>&1
check "quota-error-flagged" "true" "$(grep -o '"quotaErrorSeen": [a-z]*' "$OUTQ1/receipt.json" | awk '{print $2}')"
check "quota-not-mislabelled-network" "false" "$(grep -o '"networkErrorSeen": [a-z]*' "$OUTQ1/receipt.json" | awk '{print $2}')"

make_launcher qwen 'echo "request failed: EHOSTUNREACH"; exit 1'
OUTQ2="$SANDBOX/out19"
bash "$SUP" --label TQ2 --agent qwen --brief "$BRIEF" --outdir "$OUTQ2" --deadline 30 >/dev/null 2>&1
check "network-not-mislabelled-quota" "false" "$(grep -o '"quotaErrorSeen": [a-z]*' "$OUTQ2/receipt.json" | awk '{print $2}')"

# A launcher that merely MENTIONS quota in its own analysis must not trip the flag.
# The grep runs over the whole log, so a bare-word pattern would fire on any agent
# that happens to discuss rate limits — a false flag here sends the caller to wait
# out a window that was never exhausted.
make_launcher qwen 'echo "analysis: the FinMind quota is 1600 req/hr, rate limiting looks fine"; exit 0'
OUTQ3="$SANDBOX/out20"
bash "$SUP" --label TQ3 --agent qwen --brief "$BRIEF" --outdir "$OUTQ3" --deadline 30 >/dev/null 2>&1
check "quota-word-in-analysis-does-not-flag" "false" "$(grep -o '"quotaErrorSeen": [a-z]*' "$OUTQ3/receipt.json" | awk '{print $2}')"

# 12c-bis. A SUCCESSFUL run that quotes a provider quota string must not be
#    flagged. Witnessed 2026-08-20: the Codex verification run read this very
#    file, its transcript picked up the fixture string 49 times, and the receipt
#    came back status:"ok" with quotaErrorSeen:true. The earlier
#    "quota word in analysis" case missed it because its sample phrase happened
#    not to contain any of the patterns.
make_launcher qwen 'echo "ERROR: You'"'"'ve hit your usage limit"; echo "insufficient_quota RESOURCE_EXHAUSTED"; exit 0'
OUTQ4="$SANDBOX/outq4"
bash "$SUP" --label TQ4 --agent qwen --brief "$BRIEF" --outdir "$OUTQ4" --deadline 30 >/dev/null 2>&1
check "successful-run-quoting-quota-not-flagged" "false" "$(grep -o '"quotaErrorSeen": [a-z]*' "$OUTQ4/receipt.json" | awk '{print $2}')"

# 12e. Signal contract. Witnessed 2026-08-20: a TERM to the supervisor left the
#    child running and wrote no receipt, contradicting the docblock. Both facts
#    are asserted from OUTSIDE the supervised process — child liveness with
#    `kill -0` from this shell, receipt by reading the file.
#    The fixture has to make every part of that contract observable (#1082):
#    - the launcher records its own pid and its `sleep` grandchild's, and both
#      are probed, so a supervisor that kills only its direct child, or only
#      the descendants, leaves a live pid behind;
#    - the launcher survives TERM (it only records that TERM arrived) and keeps
#      looping after the grandchild dies, so only the KILL escalation ends it;
#    - that loop runs only while this test shell is alive, so a launcher that a
#      broken supervisor left behind exits by itself within a second of the
#      test ending, however it ends (an EXIT trap would not run on SIGKILL);
#    - the body is single-quoted with no backslashes and the paths reach it
#      through the environment. make_launcher writes the body through an
#      unquoted heredoc, which expands `$2` once and writes the result
#      verbatim, so an escaped `\$` survives into the launcher. Until #1082
#      this body used `\$\$` and `\$SIG_CHILD_PID`: the launcher wrote the
#      literal text `$$` into a file literally named `$SIG_CHILD_PID` in the
#      cwd, the pid stayed empty and the reap check took its ok branch without
#      probing anything.
#    Every value the receipt has to pass through or measure is drawn at run
#    time, so no writer can match the fixture by hard-coding it: with one
#    fixed delivery length, `delb > 0 ? 29 : 0` passed. The delivery and
#    run.log sizes come from disjoint ranges, so swapping the two byte counts
#    always shows, and no range contains the old fixed values.
#    The label is drawn too: a fixed core in which each of its characters
#    appears twice in a row (both cases, a digit, `_`, `.`, `-`, a space and a
#    non-ASCII letter), then a random tail, with a space at each end and at
#    least 38 characters in all. The core alone changes under each rewrite the
#    receipt check was calibrated against: upper- or lower-casing, dropping
#    punctuation, whitespace or non-ASCII, trimming either end, truncating to
#    24 characters, and squeezing a repeated `a`, `Z`, `9`, `_`, `.`, `-`,
#    space or `é` (the core's characters). Squeezing a character only the tail
#    uses (`b`, `X`, `Y`, `0`, `7`) is caught only when the tail happens to
#    repeat it. The core also holds `""`, `\\` and every byte from 0x01 to
#    0x1f once, so the signal writer's label field is tested with them: until
#    #1158 the supervisor wrote the label into the receipt unescaped, so this
#    label left them out.
sig_random_label() {
  local chars=(a b X Y 0 7 _ . - " " é) out=" aaZZ99__..--  éé\"\"\\\\" n=$((20 + RANDOM % 30)) i c
  for ((i = 1; i < 32; i++)); do printf -v c "\\$(printf '%03o' "$i")"; out+="$c"; done
  for ((i = 0; i < n; i++)); do out+="${chars[RANDOM % ${#chars[@]}]}"; done
  printf '%s ' "$out"
}
export SIG_TEST_PID="$$"
make_launcher qwen 'on_term() { echo term >> "$SIG_TERM_SEEN"; }; trap on_term TERM; printf "%${SIG_LOG_PAD}s" ""; echo; echo $$ > "$SIG_LAUNCHER_PID"; sleep 60 & echo $! > "$SIG_CHILD_PID"; while kill -0 "$SIG_TEST_PID" 2>/dev/null; do sleep 1; done; exit 0'

#    Duration ranges across cases (#1172). Every signal case below appends its
#    name to DURATION_STARTED when it starts and `name wait lo hi` to
#    DURATION_RANGES before its receipt check. duration_separation reads both
#    and prints one line: `separated=yes` when TERM-late's lo is above the
#    lowest hi of every other case (then no single constant fits every range),
#    `no` when it is not, `unknown` when the two files do not describe the same
#    complete set of cases. For `no` and `unknown` it prints a second line saying
#    the run is no witness for constant misreports. It never counts as PASS or
#    FAIL: the gap closes under load. The fixed inputs right after it are the
#    checked part: each state and each `unknown` reason, from files written here.
#    Each case also appends its name to DURATION_DONE right after its receipt
#    check; signal-roster-complete reads that one.
DURATION_STARTED="$SANDBOX/duration-started"
DURATION_RANGES="$SANDBOX/duration-ranges"
DURATION_DONE="$SANDBOX/duration-done"
duration_separation() { # started-file ranges-file
  node -e '
    const fs = require("fs")
    const read = (f) => {
      try {
        return fs.readFileSync(f, "utf8").split("\n").filter((l) => l !== "")
      } catch (e) {
        return null
      }
    }
    const started = read(process.argv[1])
    const lines = read(process.argv[2])
    const out = (state, reason, extra = "") => {
      console.log(`duration-separation: separated=${state} reason=${reason}${extra}`)
      if (state !== "yes")
        console.log("constant-discrimination witness: INCONCLUSIVE (this run proves nothing about constant misreports)")
      process.exit(0)
    }
    if (started === null) out("unknown", "unreadable")
    if (lines === null) out("unknown", "unreadable")
    const rows = lines.map((l) => l.split(" "))
    const names = rows.map((r) => r[0])
    if (new Set(started).size !== started.length) out("unknown", "duplicate")
    if (new Set(names).size !== names.length) out("unknown", "duplicate")
    for (const n of started) if (!names.includes(n)) out("unknown", "started-without-range")
    for (const n of names) if (!started.includes(n)) out("unknown", "range-without-start")
    const int = (v) => /^-?[0-9]+$/.test(v ?? "")
    for (const r of rows) if (r.length !== 4) out("unknown", "malformed")
    for (const r of rows) if (!int(r[2])) out("unknown", "non-integer")
    for (const r of rows) if (!int(r[3])) out("unknown", "non-integer")
    for (const r of rows) if (Number(r[3]) < Number(r[2])) out("unknown", "hi-below-lo")
    const late = rows.find((r) => r[0] === "TERM-late")
    if (late === undefined) out("unknown", "no-late-case")
    const short = rows.filter((r) => r[0] !== "TERM-late")
    if (short.length === 0) out("unknown", "no-short-case")
    const min = short.reduce((m, r) => (Number(r[3]) < Number(m[3]) ? r : m))
    const extra = ` late-lo=${late[2]} min-short-hi=${min[3]} min-short-case=${min[0]}`
    if (Number(late[2]) > Number(min[3])) out("yes", "late-above-short", extra)
    out("no", "late-not-above-short", extra)
  ' "$1" "$2"
}
# The cases the separation and the checks below need, written separately from
# the calls: a call deleted by mistake, or a case that returns before its
# receipt check has run, fails signal-roster-complete, which looks for each
# name in DURATION_DONE (written right after the receipt check). A diff that
# deletes both a call and its name here is not caught; that is left to review.
# Extra cases are allowed.
REQUIRED_SIGNAL_CASES=(TERM HUP INT INT-then-TERM TERM-then-INT TERM-then-HUP INT-then-HUP HUP-then-TERM HUP-then-INT TERM-late TERM-paused HUP-paused INT-paused)
dsep_fixture() { # name expected-state expected-reason started-names ranges-lines
  local dir="$SANDBOX/dsep-$1" got inconclusive=yes
  if [ "$2" = yes ]; then inconclusive=no; fi
  mkdir -p "$dir"
  printf '%s\n' $4 > "$dir/started"
  printf '%s' "$5" > "$dir/ranges"
  got="$(duration_separation "$dir/started" "$dir/ranges")"
  check "duration-separation-fixture-$1" \
    "separated=$2 reason=$3 inconclusive=$inconclusive" \
    "$(printf '%s\n' "$got" | head -1 | sed -E 's/^duration-separation: (separated=[a-z]+ reason=[a-z-]+).*/\1/') inconclusive=$(if printf '%s\n' "$got" | grep '^constant-discrimination witness: INCONCLUSIVE' >/dev/null; then echo yes; else echo no; fi)"
}
DSEP_SHORT="TERM HUP INT INT-then-TERM TERM-then-INT TERM-then-HUP INT-then-HUP HUP-then-TERM HUP-then-INT TERM-paused HUP-paused INT-paused"
DSEP_SHORT_RANGES='TERM 3 5 6
HUP 3 5 7
INT 3 5 8
INT-then-TERM 3 5 9
TERM-then-INT 3 5 10
TERM-then-HUP 3 5 10
INT-then-HUP 3 5 10
HUP-then-TERM 3 5 9
HUP-then-INT 3 5 8
TERM-paused 3 5 7
HUP-paused 3 5 6
INT-paused 3 5 10
'
dsep_fixture yes yes late-above-short "$DSEP_SHORT TERM-late" "${DSEP_SHORT_RANGES}TERM-late 12 14 16
"
dsep_fixture no no late-not-above-short "$DSEP_SHORT TERM-late" "${DSEP_SHORT_RANGES}TERM-late 12 6 8
"
dsep_fixture started-without-range unknown started-without-range "$DSEP_SHORT TERM-late" "$(printf '%s' "$DSEP_SHORT_RANGES" | sed '/^HUP /d')
TERM-late 12 14 16
"
dsep_fixture duplicate unknown duplicate "$DSEP_SHORT TERM-late" "${DSEP_SHORT_RANGES}HUP 3 5 7
TERM-late 12 14 16
"
dsep_fixture non-integer unknown non-integer "$DSEP_SHORT TERM-late" "$(printf '%s' "$DSEP_SHORT_RANGES" | sed 's/^HUP 3 5 7$/HUP 3 missing 7/')
TERM-late 12 14 16
"
dsep_fixture hi-below-lo unknown hi-below-lo "$DSEP_SHORT TERM-late" "$(printf '%s' "$DSEP_SHORT_RANGES" | sed 's/^HUP 3 5 7$/HUP 3 9 7/')
TERM-late 12 14 16
"
dsep_fixture no-late-case unknown no-late-case "$DSEP_SHORT" "$DSEP_SHORT_RANGES"
# TERM-late's lo between the lowest and the highest short hi: only the lowest decides (#1172 R26).
dsep_fixture midpoint yes late-above-short "$DSEP_SHORT TERM-late" "${DSEP_SHORT_RANGES}TERM-late 12 8 10
"

#    Signals (#1157). Each case starts the supervisor as its own process-group
#    leader with SIGINT at its default action: a background job of a
#    non-interactive shell starts with SIGINT ignored, and bash cannot trap a
#    signal that was ignored on entry. HUP and TERM are reset too, so a caller
#    running this suite under nohup (HUP ignored) does not turn the HUP cases
#    into deadline timeouts. TERM and HUP go to the supervisor's pid;
#    INT goes to its process group, as a terminal's Ctrl-C does -- bash acts on
#    an INT that arrives while it waits for a foreground command only if that
#    command died of it too. This needs perl, as the supervisor itself does.
#    A second, different signal is sent once the launcher has recorded the
#    first TERM, i.e. inside the handler's grace period. Until #1157 the handler
#    reset all three traps on entry, so that second signal killed the
#    supervisor outright: no receipt, no KILL escalation, the launcher left
#    running. All six ordered pairs of distinct signals are run -- the whole
#    domain, so a handler that ignores only some signals, or only after some
#    first signal, fails too.
send_signal() { # signal pid
  case "$1" in
    INT) kill -INT -"$2" 2>/dev/null ;;
    *) kill -"$1" "$2" 2>/dev/null ;;
  esac
}

run_signal_case() { # name first-signal [second-signal] [wait-before-signal]
  local name="$1" first="$2" second="${3:-}" wait="${4:-3}" out="$ODD_DIR/outsig-$1"
  local label deadline t0 t1 t_up t_sig t_alive lo hi sup rc launcher kid i sent failed
  printf '%s\n' "$name" >> "$DURATION_STARTED"
  label="$(sig_random_label)"
  deadline=$((130 + RANDOM % 60))
  export SIG_LOG_PAD=$((100 + RANDOM % 800))
  export SIG_LAUNCHER_PID="$SANDBOX/sig-$name-launcher.pid" SIG_CHILD_PID="$SANDBOX/sig-$name-child.pid" SIG_TERM_SEEN="$SANDBOX/sig-$name-term-seen"
  t0=$(date +%s)
  perl -e 'setpgrp(0, 0); $SIG{$_} = "DEFAULT" for qw(INT HUP TERM); exec @ARGV or die "exec failed: $!\n"' \
    bash "$SUP" --label "$label" --agent qwen --brief "$ODD_BRIEF" --outdir "$out" --deadline "$deadline" >/dev/null 2>&1 &
  sup=$!
  for i in 1 2 3 4 5 6 7 8 9 10; do [ -s "$SIG_CHILD_PID" ] && break; sleep 1; done
  # Read only after the child pid was seen: the lower end of the duration
  # range needs STARTED_EPOCH <= t_up (receipt_check).
  t_up=
  if [ -s "$SIG_CHILD_PID" ]; then t_up=$(date +%s); fi
  kid="$(cat "$SIG_CHILD_PID" 2>/dev/null || true)"
  launcher="$(cat "$SIG_LAUNCHER_PID" 2>/dev/null)"
  if [ "$name" = TERM ]; then
    check "signal-TERM-group-launcher-leader" "leader:$launcher" "$(pid_group_kind "$launcher")"
  fi
  # Precondition for the reap checks: they only prove something if they probe
  # real pids that were alive when the first signal went out.
  check_alive_before_term "signal-$name-launcher-alive-before" "$launcher" launcher
  check_alive_before_term "signal-$name-grandchild-alive-before" "$kid" grandchild
  # A partial delivery before the signal, of a length drawn here. With an
  # empty delivery a writer that always reports `deliveryBytes: 0` is right by
  # accident.
  printf "%$((2000 + RANDOM % 1000))s" "" > "$out/delivery.md"
  # Read before the send: the handler reads `ended` only after this signal
  # arrives. A send that fails anchors nothing. The wait before it lifts the
  # lower end of the duration range above the grace alone (receipt_check).
  sleep "$wait"
  t_sig=$(date +%s)
  t_alive=
  if send_signal "$first" "$sup"; then
    t_alive=$t_sig
  else
    bad "signal-$name-first-signal-sent" "sending $first to the supervisor failed"
  fi
  if [ -n "$second" ]; then
    for i in $(seq 1 100); do [ -s "$SIG_TERM_SEEN" ] && break; sleep 0.1; done
    # The second signal proves something only if the handler is already
    # running when it lands; before that, both would just be pending.
    check "signal-$name-handler-running-before-second" "term" "$(head -1 "$SIG_TERM_SEEN" 2>/dev/null)"
    # One early send only covers the start of the grace period: a handler that
    # restored a default action half-way through still passed (#1157 review).
    # So the second signal keeps coming every 0.1 s for 4 s. There is no
    # receipt when the sends start; when they stop the launcher, which only
    # KILL ends, is dead and the receipt is there: the sends spanned the grace,
    # the KILL and the receipt write. (The launcher's TERM marker is not a
    # clock for this: on the no-process-group path the launcher records TERM
    # only after its current `sleep 1` ends, up to a second into the grace.)
    # The start of cleanup and the `exit` are covered by the paused cases below.
    check "signal-$name-no-receipt-before-second" "absent" "$(if [ -e "$out/receipt.json" ]; then echo present; else echo absent; fi)"
    sent=0 failed=0
    for i in $(seq 1 40); do
      if kill -0 "$launcher" 2>/dev/null; then
        # Still inside the grace (only KILL ends the launcher): every send here
        # has to reach the supervisor, or it survives for the wrong reason.
        if send_signal "$second" "$sup"; then sent=$((sent + 1)); else failed=$((failed + 1)); fi
      else
        send_signal "$second" "$sup"
      fi
      sleep 0.1
    done
    check "signal-$name-second-signal-sent-through-grace" "sent>=5 failed=0" \
      "$(if [ "$sent" -ge 5 ]; then echo "sent>=5"; else echo "sent=$sent"; fi) failed=$failed"
    check "signal-$name-kill-sent-before-sends-stop" "dead" "$(if kill -0 "$launcher" 2>/dev/null; then echo alive; else echo dead; fi)"
    check "signal-$name-receipt-written-before-sends-stop" "yes" "$([ -s "$out/receipt.json" ] && echo yes)"
  fi
  lo=missing
  if [ -n "$t_alive" ] && [ -n "$t_up" ]; then lo=$((t_alive + 2 - t_up)); fi
  wait "$sup" 2>/dev/null
  rc=$?
  t1=$(date +%s)
  hi=$((t1 - t0))
  printf '%s %s %s %s\n' "$name" "$wait" "$lo" "$hi" >> "$DURATION_RANGES"
  check "signal-$name-supervisor-exit-143" "143" "$rc"
  check "signal-$name-receipt" "ok" \
    "$(receipt_check "$out/receipt.json" "$label" qwen "$ODD_BRIEF" "$first" "$deadline" "$out" "$lo" "$hi")"
  printf '%s\n' "$name" >> "$DURATION_DONE"
  # Diagnostic on top of the spec: the same key set as a normal run's receipt
  # (case 1) plus `signal`, so a key added to the normal path but not to the
  # signal path shows up even before the spec above is updated.
  check "signal-$name-receipt-keys-match-normal-receipt" \
    "$(receipt_keys "$OUT1/receipt.json" signal)" \
    "$(receipt_keys "$out/receipt.json")"
  sleep 3
  check_reaped "signal-$name-launcher-reaped" "$launcher" launcher "after supervisor $first${second:+ then $second}"
  check_reaped "signal-$name-child-tree-reaped" "$kid" grandchild "after supervisor $first${second:+ then $second}"
  # The launcher only dies to KILL, so this also shows the tree got TERM first.
  check "signal-$name-launcher-got-term" "term" "$(head -1 "$SIG_TERM_SEEN" 2>/dev/null)"
}

run_signal_case TERM TERM
run_signal_case HUP HUP
run_signal_case INT INT
run_signal_case INT-then-TERM INT TERM
run_signal_case TERM-then-INT TERM INT
run_signal_case TERM-then-HUP TERM HUP
run_signal_case INT-then-HUP INT HUP
run_signal_case HUP-then-TERM HUP TERM
run_signal_case HUP-then-INT HUP INT
# The long case duration_separation needs: same as TERM, 12 s before the signal.
run_signal_case TERM-late TERM '' 12

#    Three instants the sends above cannot aim at: the start of cleanup,
#    before the first TERM reaches the tree; the `exit` after the receipt; and
#    the EXIT trap after it, which removes the supervisor's snapshot.
#    signal-hooks.sh, loaded through BASH_ENV, pauses the supervisor at its
#    first `kill -TERM`, at `exit` and at the EXIT trap's `rm` until this shell
#    has sent the other two signals. Every bash the case starts loads it, so
#    each hook checks `$0` when it is called: while BASH_ENV is being sourced,
#    bash 3.2 still reports `$0` as `bash`. A handler that starts ignoring
#    them only after its first kill, or restores them before `exit`, dies of
#    them. Each of the three signals comes first in one case, so doing that
#    only for some first signal fails too. The same file also puts a DEBUG
#    trap on the supervisor that records, before each of its commands,
#    whether HUP, INT and TERM are all ignored: the pauses only probe three
#    instants, the trace checks every command from the handler's first one
#    through the EXIT trap's cleanup.
#    Steps inside the hooks' own functions are left out, since the `trap`
#    wrapper runs before the builtin it wraps. They are told apart by the
#    file that defined them (`BASH_SOURCE`), not by name, so a supervisor
#    helper called `sig_*` is traced like any other. The wrappers' returns are
#    kept, so a `trap` that restores a signal is seen even as the EXIT trap's
#    last command (a return records `-` as its command: bash still holds the
#    previous one). The trace only sees what the supervisor leaves switched
#    on, so a step taken with functrace (`set -T`) off counts as not ignored
#    -- without it the DEBUG trap stops firing inside functions -- and the
#    `trap` wrapper records every DEBUG or RETURN trap the supervisor sets or
#    resets (observer-untouched; `trap -p` only reads), however the name is
#    spelled or passed. `builtin trap`, `command trap` and `unset -f trap`
#    get past the wrapper; the claim does not cover a supervisor written to
#    dodge its own test. A supervisor that defines its own `kill`, `exit`,
#    `rm` or `trap` replaces the hook (bash keeps the later definition); the
#    trace sees that function come from the supervisor's file and records it
#    as `shadowed <name>`, so observer-untouched fails. The production script
#    is untouched; the hooks wrap the `kill`, `exit` and `trap` builtins and
#    `rm`.
printf '%s\n' \
  '# Sourced through BASH_ENV by every bash the paused signal cases start.' \
  'sig_hook_on() { case "$0" in */dispatch-supervise.sh) return 0 ;; esac; return 1; }' \
  'sig_hook_pause() { local n=0 limit=600 reason; if [ "${SIG_HOOK_SHORT_PHASE:-}" = "$1" ]; then limit=${SIG_HOOK_POLL_LIMIT:-600}; fi; : > "$SIG_HOOK.$1.hit"; while :; do if [ -e "$SIG_HOOK.$1.go" ]; then reason=go; break; elif ! kill -0 "$SIG_TEST_PID" 2>/dev/null; then reason=test-gone; break; elif [ "$n" -ge "$limit" ]; then reason=timeout; break; fi; sleep 0.05; n=$((n + 1)); done; printf "%s\n" "$reason" > "$SIG_HOOK.$1.left.tmp"; command mv "$SIG_HOOK.$1.left.tmp" "$SIG_HOOK.$1.left"; }' \
  'kill() { if sig_hook_on && [ "$1" = -TERM ] && [ ! -e "$SIG_HOOK.kill.hit" ]; then sig_hook_pause kill; fi; builtin kill "$@"; }' \
  'exit() { if sig_hook_on && [ -e "$SIG_HOOK.kill.hit" ]; then sig_hook_pause exit; fi; builtin exit "$@"; }' \
  'sleep() { if sig_hook_on && [ "$1" = 5 ] && [ ! -e "$SIG_HOOK.sleeping" ]; then command sh -c "echo \$\$ > \"\$1\"; n=0; while [ ! -e \"\$2\" ] && kill -0 \"\$3\" 2>/dev/null && [ \$n -lt \$5 ]; do sleep 0.05; n=\$((n + 1)); done; if [ -e \"\$2\" ]; then s=\$(cat \"\$2\"); trap \"\" INT; case \$s in INT) kill -INT 0 ;; *) kill -\$s \$PPID ;; esac && echo \$s > \"\$4\"; fi" _ "$SIG_HOOK.sleeping" "$SIG_HOOK.request" "$SIG_TEST_PID" "$SIG_HOOK.ack" "$SIG_HEARTBEAT_POLL_LIMIT"; else command sleep "$@"; fi; }' \
  'rm() { if sig_hook_on && [ -e "$SIG_HOOK.exit.hit" ] && [ ! -e "$SIG_HOOK.cleanup.hit" ]; then printf "%s\n" "$@" > "$SIG_HOOK.cleanup.args"; sig_hook_pause cleanup; fi; command rm "$@"; }' \
  'sig_q=$(printf "\047")' \
  'sig_nl=$(printf "\n."); sig_nl=${sig_nl%.}' \
  'sig_tab=$(printf "\t")' \
  'sig_ignored() { [ "$(builtin trap -p HUP)" = "trap -- $sig_q$sig_q SIGHUP" ] && [ "$(builtin trap -p INT)" = "trap -- $sig_q$sig_q SIGINT" ] && [ "$(builtin trap -p TERM)" = "trap -- $sig_q$sig_q SIGTERM" ]; }' \
  'sig_step() { if [ "${BASH_SOURCE[1]}" = "${BASH_SOURCE[0]}" ]; then case "$1:${FUNCNAME[1]}" in return:trap | return:kill | return:rm) ;; *) return ;; esac; fi; if sig_hook_on; then if [ "${BASH_SOURCE[1]}" != "${BASH_SOURCE[0]}" ]; then case "${FUNCNAME[1]}" in trap | kill | exit | rm) printf "shadowed %s\n" "${FUNCNAME[1]}" >> "$SIG_HOOK.observer" ;; esac; fi; if sig_ignored; then sig_s=I; else sig_s=-; fi; case $- in *T*) ;; *) sig_s=- ;; esac; sig_c=${BASH_COMMAND//$sig_nl/ }; sig_c=${sig_c//$sig_tab/ }; [ "$1" = return ] && sig_c=-; printf "%s\t%s\t%s\t%s\t%s\n" "$1" "${FUNCNAME[1]:-main}" "$sig_c" "$sig_s" "${#FUNCNAME[@]}" >> "$SIG_HOOK.trace"; fi; }' \
  'set -T' \
  'trap "sig_step step" DEBUG' \
  'trap "sig_step return" RETURN' \
  'sig_trap_check() { local a; case "$1" in -p|-l) return ;; --) shift; [ "$#" -gt 1 ] && shift ;; *) [ "$#" -gt 1 ] && shift ;; esac; for a in "$@"; do case "$(printf %s "$a" | tr "[:lower:]" "[:upper:]")" in DEBUG|RETURN|SIGDEBUG|SIGRETURN) printf "trap %s\n" "$*" >> "$SIG_HOOK.observer" ;; esac; done; }' \
  'trap() { if sig_hook_on; then sig_trap_check "$@"; fi; builtin trap "$@"; }' \
  > "$SANDBOX/signal-hooks.sh"

# A hit is historical evidence. Reject a case whose pause ended before the
# observations completed, even when it is still alive in a later pause (#1180).
# This rejects invalid evidence; it cannot prevent a timeout between a probe
# and a signal send. No phase-dependent conclusions after a rejected pause.
check_pause_held() { # name hook phase
  local reason=not-hit
  if [ -e "$2.$3.hit" ]; then
    if [ ! -e "$2.$3.left" ]; then
      ok "signal-$1-still-paused-at-$3"
      return 0
    fi
    reason="$(cat "$2.$3.left")"
  fi
  bad "signal-$1-still-paused-at-$3" "HARNESS_INVALID: phase=$3 left=$reason; phase observations are invalid, remaining case assertions skipped (normal budget: 600 polls x 0.05s)"
  return 1
}

abort_paused_signal_case() { # supervisor launcher grandchild
  kill -KILL -- "-$1" 2>/dev/null
  if is_pid "$2"; then kill -KILL -- "-$2" "$2" 2>/dev/null; fi
  if is_pid "$3"; then kill -KILL "$3" 2>/dev/null; fi
  wait "$1" 2>/dev/null
}

# Poll all three startup witnesses with the same progress policy. These are
# harness limits, not a promise about scheduler latency: growing DEBUG output
# can be useless work, so a separate cap still bounds every wait. Missing or
# truncated trace never resets last_growth; only a new byte high-water mark does.
# SECONDS has one-second resolution (Bash 3.2 too). The caller reads the result
# variables directly; command substitution would lose them in a subshell.
SIG_WAIT_STALL_SECONDS=${SIG_WAIT_STALL_SECONDS:-30}
SIG_WAIT_CAP_SECONDS=${SIG_WAIT_CAP_SECONDS:-300}
wait_paused_progress() { # supervisor hook predicate [predicate-args...]
  local sup="$1" hook="$2" predicate="$3" start=$SECONDS last_growth=$SECONDS
  local high_water=0 bytes=0 now stall
  shift 3
  WAIT_REASON= WAIT_ELAPSED=0 WAIT_TRACE_BYTES=0 WAIT_MAX_TRACE_STALL=0
  while :; do
    if [ -f "$hook.trace" ]; then
      if ! bytes=$(wc -c < "$hook.trace" | tr -d ' '); then bytes=$high_water; fi
    else
      bytes=$high_water
    fi
    now=$SECONDS
    stall=$((now - last_growth))
    if [ "$stall" -gt "$WAIT_MAX_TRACE_STALL" ]; then WAIT_MAX_TRACE_STALL=$stall; fi
    if [ "$bytes" -gt "$high_water" ]; then high_water=$bytes; last_growth=$now; fi
    WAIT_ELAPSED=$((now - start))
    WAIT_TRACE_BYTES=$bytes
    # A stale marker never makes an exited/zombie supervisor ready. This is an
    # external witness, not an atomic liveness guarantee across the next command.
    if ! kill -0 "$sup" 2>/dev/null; then WAIT_REASON=supervisor-exited; return 1; fi
    if [ "$(proc_state "$sup")" != alive ]; then WAIT_REASON=supervisor-exited; return 1; fi
    if "$predicate" "$@"; then return 0; fi
    if [ "$WAIT_ELAPSED" -ge "$SIG_WAIT_CAP_SECONDS" ]; then
      WAIT_REASON="cap-${SIG_WAIT_CAP_SECONDS}s"; return 1
    fi
    if [ "$((now - last_growth))" -ge "$SIG_WAIT_STALL_SECONDS" ]; then
      WAIT_REASON="no-trace-progress-${SIG_WAIT_STALL_SECONDS}s"; return 1
    fi
    sleep 0.1
  done
}

paused_children_ready() { # sets caller's launcher and kid only on success
  local observed_launcher observed_kid
  # read requires a newline; a partially written numeric prefix is not a PID.
  if read -r observed_launcher 2>/dev/null < "$SIG_LAUNCHER_PID" &&
    read -r observed_kid 2>/dev/null < "$SIG_CHILD_PID" &&
    is_pid "$observed_launcher" && is_pid "$observed_kid" &&
    kill -0 "$observed_launcher" 2>/dev/null && kill -0 "$observed_kid" 2>/dev/null &&
    [ "$(proc_state "$observed_launcher")" = alive ] && [ "$(proc_state "$observed_kid")" = alive ]; then
    launcher=$observed_launcher
    kid=$observed_kid
    return 0
  fi
  return 1
}

wait_paused_children() { # supervisor hook
  wait_paused_progress "$1" "$2" paused_children_ready
}

paused_marker_ready() { [ -s "$1" ]; }

paused_wait_invalid() { # case witness
  bad "signal-$1-$2" "HARNESS_INVALID: $WAIT_REASON elapsed=${WAIT_ELAPSED}s trace_bytes=$WAIT_TRACE_BYTES max_trace_stall=${WAIT_MAX_TRACE_STALL}s"
}

run_paused_signal_case() { # name first-signal other-signal other-signal [timeout-phase]
  local name="$1" first="$2" out="$ODD_DIR/outsig-$1" hook="$SANDBOX/hook-$1"
  local label deadline t0 t1 t_up t_sig t_alive lo hi sup rc launcher kid i s phase delivered snapshot
  printf '%s\n' "$name" >> "$DURATION_STARTED"
  label="$(sig_random_label)"
  deadline=$((130 + RANDOM % 60))
  export SIG_LOG_PAD=$((100 + RANDOM % 800))
  export SIG_LAUNCHER_PID="$SANDBOX/sig-$name-launcher.pid" SIG_CHILD_PID="$SANDBOX/sig-$name-child.pid" SIG_TERM_SEEN="$SANDBOX/sig-$name-term-seen"
  export SIG_HEARTBEAT_POLL_LIMIT=$((2 * SIG_WAIT_CAP_SECONDS * 20))
  t0=$(date +%s)
  BASH_ENV="$SANDBOX/signal-hooks.sh" SIG_HOOK="$hook" SIG_HOOK_SHORT_PHASE="${5:-}" SIG_HOOK_POLL_LIMIT=20 \
    perl -e 'setpgrp(0, 0); $SIG{$_} = "DEFAULT" for qw(INT HUP TERM); exec @ARGV or die "exec failed: $!\n"' \
    bash "$SUP" --label "$label" --agent qwen --brief "$ODD_BRIEF" --outdir "$out" --deadline "$deadline" >/dev/null 2>&1 &
  sup=$!
  launcher= kid= t_up=
  if wait_paused_children "$sup" "$hook"; then
    # As in run_signal_case: anchor only after both live child PIDs were seen.
    t_up=$(date +%s)
    ok "signal-$name-children-ready ready_after=${WAIT_ELAPSED}s trace_bytes=$WAIT_TRACE_BYTES max_trace_stall=${WAIT_MAX_TRACE_STALL}s"
  else
    paused_wait_invalid "$name" children-ready
    # Keep the original signal/ack cleanup path: the supervisor owns the
    # launcher group even when this shell could not read its PID. Killing
    # only the supervisor group here would strand that separate group.
    # Missing PIDs and t_up still fail the existing data assertions below.
  fi
  check_alive_before_term "signal-$name-launcher-alive-before" "$launcher" launcher
  check_alive_before_term "signal-$name-grandchild-alive-before" "$kid" grandchild
  printf "%$((2000 + RANDOM % 1000))s" "" > "$out/delivery.md"
  # The first signal is sent by the heartbeat child itself (it stands in for
  # the supervisor's first `sleep 5`): it waits for this shell's request,
  # sends the signal while the supervisor is still waiting on it -- INT to the
  # process group it shares with the supervisor, as a terminal's Ctrl-C does
  # (the child gets it too and ignores it), the others to the supervisor's
  # pid -- writes an ack and exits. So in a case that gets the ack, the signal
  # did not land while the supervisor ran the DEBUG or RETURN trap, however
  # late the request came. A signal that lands inside one of those traps gets
  # its handler run there, where the trap does not fire again, and the trace
  # loses the handler or cleanup's return (#1165). The child -- like the kill,
  # exit and cleanup pauses -- gives up on its own once this shell is gone or
  # after 2 * SIG_WAIT_CAP_SECONDS / 0.05 polls (600s of requested sleeps
  # with the default 300s cap). It spans children-ready and sleeping-marker;
  # ack happens after the request, when this child exits. Poll work and scheduler
  # delay add to this bound; parent-liveness still ends an abandoned run.
  # The kill/exit/cleanup hooks retain their separate 600-poll budgets and
  # the expiry fixture retains its 20-poll budget.
  if ! wait_paused_progress "$sup" "$hook" paused_marker_ready "$hook.sleeping"; then
    paused_wait_invalid "$name" sleeping-ready
  else
    ok "signal-$name-sleeping-ready ready_after=${WAIT_ELAPSED}s trace_bytes=$WAIT_TRACE_BYTES max_trace_stall=${WAIT_MAX_TRACE_STALL}s"
  fi
  # Read before the request: the child sends the first signal only after
  # reading it, and the handler reads `ended` after that. The ack below is
  # what makes this an anchor; without it the case stops. The 3 s before it
  # lifts the lower end of the duration range, as in run_signal_case.
  sleep 3
  t_sig=$(date +%s)
  printf '%s' "$first" > "$hook.request.tmp"
  mv "$hook.request.tmp" "$hook.request"
  if ! wait_paused_progress "$sup" "$hook" paused_marker_ready "$hook.ack"; then
    paused_wait_invalid "$name" ack-ready
  else
    ok "signal-$name-ack-ready ready_after=${WAIT_ELAPSED}s trace_bytes=$WAIT_TRACE_BYTES max_trace_stall=${WAIT_MAX_TRACE_STALL}s"
  fi
  s="$(cat "$hook.ack" 2>/dev/null)"
  t_alive=
  if [ "$s" = "$first" ]; then
    t_alive=$t_sig
    ok "signal-$name-first-signal-sent-by-waiting-child"
  else
    bad "signal-$name-first-signal-sent-by-waiting-child" "the heartbeat child did not send $first (ack [$s])"
    kill -KILL -- "-$sup" 2>/dev/null
    if is_pid "$launcher"; then kill -KILL -- "-$launcher" "$launcher" 2>/dev/null; fi
    if is_pid "$kid"; then kill -KILL "$kid" 2>/dev/null; fi
    wait "$sup" 2>/dev/null
    return
  fi
  for phase in kill exit cleanup; do
    for i in $(seq 1 100); do [ -e "$hook.$phase.hit" ] && break; sleep 0.1; done
    check "signal-$name-paused-at-$phase" "yes" "$([ -e "$hook.$phase.hit" ] && echo yes)"
    if ! check_pause_held "$name" "$hook" "$phase"; then
      abort_paused_signal_case "$sup" "$launcher" "$kid"
      return
    fi
    # The negative fixture deliberately withholds go until the hook has
    # timed out. Observe left, rather than assuming a fixed sleep expired it.
    if [ "${5:-}" = "$phase" ]; then
      for i in $(seq 1 100); do [ -e "$hook.$phase.left" ] && break; sleep 0.1; done
      if [ "$phase" = kill ]; then
        for i in $(seq 1 100); do [ -e "$hook.exit.hit" ] && break; sleep 0.1; done
      fi
    fi
    delivered=0
    for s in "$3" "$4"; do send_signal "$s" "$sup" && delivered=$((delivered + 1)); done
    # The liveness check below means nothing if a send failed.
    check "signal-$name-others-sent-at-$phase" "2" "$delivered"
    sleep 0.5
    # Checked while it is still paused, not from its exit status: death by
    # SIGTERM reports 143 too, the same code the handler exits with.
    check "signal-$name-survives-others-at-$phase" "alive" "$(proc_state "$sup")"
    if ! check_pause_held "$name" "$hook" "$phase"; then
      abort_paused_signal_case "$sup" "$launcher" "$kid"
      return
    fi
    : > "$hook.$phase.go"
  done
  lo=missing
  if [ -n "$t_alive" ] && [ -n "$t_up" ]; then lo=$((t_alive + 2 - t_up)); fi
  wait "$sup" 2>/dev/null
  rc=$?
  t1=$(date +%s)
  hi=$((t1 - t0))
  printf '%s %s %s %s\n' "$name" 3 "$lo" "$hi" >> "$DURATION_RANGES"
  check "signal-$name-supervisor-exit-143" "143" "$rc"
  check "signal-$name-receipt" "ok" \
    "$(receipt_check "$out/receipt.json" "$label" qwen "$ODD_BRIEF" "$first" "$deadline" "$out" "$lo" "$hi")"
  printf '%s\n' "$name" >> "$DURATION_DONE"
  check "signal-$name-disposition-trace" "ok" "$(trace_check "$hook.trace")"
  # The trace only sees what the DEBUG and RETURN traps report. The hooks wrap
  # the `trap` builtin, so any call the supervisor makes on DEBUG or RETURN --
  # however the source spells or splits it; bash has parsed the arguments by
  # then -- is recorded, and trace events carry the functrace flag (`$-`).
  check "signal-$name-observer-untouched" "none" \
    "$(if [ -s "$hook.observer" ]; then head -1 "$hook.observer"; else echo none; fi)"
  # The cleanup the EXIT trap was paused in still has to happen.
  snapshot="$(tail -1 "$hook.cleanup.args" 2>/dev/null)"
  check "signal-$name-snapshot-removed" "removed" \
    "$(if [ -z "$snapshot" ]; then echo unknown; elif [ -e "$snapshot" ]; then echo present; else echo removed; fi)"
  sleep 3
  check_reaped "signal-$name-launcher-reaped" "$launcher" launcher "after supervisor $first"
  check_reaped "signal-$name-child-tree-reaped" "$kid" grandchild "after supervisor $first"
  check "signal-$name-launcher-got-term" "term" "$(head -1 "$SIG_TERM_SEEN" 2>/dev/null)"
}

run_paused_signal_case TERM-paused TERM HUP INT
run_paused_signal_case HUP-paused HUP TERM INT
run_paused_signal_case INT-paused INT HUP TERM

# Run the real paused case in a subshell: timeout must fail that case, while
# this suite passes only if the expected failure and early return are seen.
# The short budget applies only to kill; exit must remain held so removing
# the guards recreates the old "alive at kill" false green at the exit pause.
HOOK_TIMEOUT_LOG="$SANDBOX/hook-timeout.log"
(
  PASS=0 FAIL=0 FAIL_DETAILS=()
  DURATION_STARTED="$SANDBOX/hook-timeout-started"
  DURATION_RANGES="$SANDBOX/hook-timeout-ranges"
  DURATION_DONE="$SANDBOX/hook-timeout-done"
  run_paused_signal_case TERM-hook-timeout TERM HUP INT kill
  printf 'PASS=%s FAIL=%s\n' "$PASS" "$FAIL"
  printf '%s\n' "${FAIL_DETAILS[@]}"
  if [ "$FAIL" -gt 0 ]; then exit 1; fi
  exit 0
) > "$HOOK_TIMEOUT_LOG" 2>&1
check hook-timeout-case-fails 1 "$?"
check hook-timeout-reason timeout "$(cat "$SANDBOX/hook-TERM-hook-timeout.kill.left" 2>/dev/null)"
if grep -q 'HARNESS_INVALID: phase=kill left=timeout' "$HOOK_TIMEOUT_LOG"; then
  ok hook-timeout-diagnostic
else
  bad hook-timeout-diagnostic "missing phase-specific invalid-evidence diagnostic"
fi
if grep -Eq 'signal-TERM-hook-timeout-(paused-at-(exit|cleanup)|receipt|supervisor-exit|disposition-trace|observer-untouched|snapshot-removed|launcher-reaped|child-tree-reaped|launcher-got-term)' "$HOOK_TIMEOUT_LOG"; then
  bad hook-timeout-skips-rest "assertions ran after the kill pause timed out"
else
  ok hook-timeout-skips-rest
fi


# Negative evidence for the progress policy itself: stale success after exit,
# silence, and continuing (but useless) trace that must still reach the cap.
# These use real processes and files; no outer timeout is a success oracle.
PROGRESS_HOOK="$SANDBOX/progress-policy"
printf 'stale\n' > "$PROGRESS_HOOK.marker"
true & PROGRESS_SUP=$!
wait "$PROGRESS_SUP"
SIG_WAIT_STALL_SECONDS=2 SIG_WAIT_CAP_SECONDS=3 \
  wait_paused_progress "$PROGRESS_SUP" "$PROGRESS_HOOK" paused_marker_ready "$PROGRESS_HOOK.marker"
check progress-exited-rejects-stale-marker 1 "$?"
check progress-exited-reason supervisor-exited "$WAIT_REASON"
sleep 10 & PROGRESS_SUP=$!
SIG_WAIT_STALL_SECONDS=1 SIG_WAIT_CAP_SECONDS=3 \
  wait_paused_progress "$PROGRESS_SUP" "$PROGRESS_HOOK" paused_marker_ready "$PROGRESS_HOOK.missing"
check progress-stall-case-fails 1 "$?"
check progress-stall-reason no-trace-progress-1s "$WAIT_REASON"
kill "$PROGRESS_SUP" 2>/dev/null
wait "$PROGRESS_SUP" 2>/dev/null
# This producer naturally stops after 4s, so even a removed-cap mutant reaches
# a data assertion (stall rather than cap), without a test-runner timeout.
(
  for i in $(seq 1 40); do printf 'tick\n' >> "$PROGRESS_HOOK.trace"; sleep 0.1; done
  sleep 10
) & PROGRESS_SUP=$!
SIG_WAIT_STALL_SECONDS=2 SIG_WAIT_CAP_SECONDS=3 \
  wait_paused_progress "$PROGRESS_SUP" "$PROGRESS_HOOK" paused_marker_ready "$PROGRESS_HOOK.missing"
check progress-cap-case-fails 1 "$?"
check progress-cap-reason cap-3s "$WAIT_REASON"
kill "$PROGRESS_SUP" 2>/dev/null
wait "$PROGRESS_SUP" 2>/dev/null

# The real readiness failure, tracked and run by test:launcher-smoke. The fake
# launcher withholds both readiness PIDs. Its separate witness is read ONLY by
# this outer observer; run_paused_signal_case never uses it for cleanup.
INVALID_READY_LOG="$SANDBOX/invalid-ready.log"
export INVALID_READY_WITNESS="$SANDBOX/invalid-ready-witness"
(
  PASS=0 FAIL=0 FAIL_DETAILS=()
  DURATION_STARTED="$SANDBOX/invalid-ready-started"
  DURATION_RANGES="$SANDBOX/invalid-ready-ranges"
  DURATION_DONE="$SANDBOX/invalid-ready-done"
  make_launcher qwen '
    on_term() { echo term >> "$SIG_TERM_SEEN"; }; trap on_term TERM
    sleep 600 & child=$!
    printf "%s %s %s\n" "$$" "$child" "$PPID" > "$INVALID_READY_WITNESS.tmp"
    mv "$INVALID_READY_WITNESS.tmp" "$INVALID_READY_WITNESS"
    while kill -0 "$SIG_TEST_PID" 2>/dev/null; do sleep 1; done'
  SIG_WAIT_STALL_SECONDS=3 run_paused_signal_case TERM-invalid-ready TERM HUP INT
  printf 'PASS=%s FAIL=%s\n' "$PASS" "$FAIL"
  printf '%s\n' "${FAIL_DETAILS[@]}"
  if [ "$FAIL" -gt 0 ]; then exit 1; fi
  exit 0
) > "$INVALID_READY_LOG" 2>&1 &
INVALID_READY_CASE=$!
INVALID_LAUNCHER= INVALID_CHILD= INVALID_SUP= INVALID_PGID= INVALID_SUP_PGID=
INVALID_WITNESS_UNTIL=$((SECONDS + SIG_WAIT_CAP_SECONDS))
while [ "$SECONDS" -lt "$INVALID_WITNESS_UNTIL" ]; do
  if read -r INVALID_LAUNCHER INVALID_CHILD INVALID_SUP 2>/dev/null < "$INVALID_READY_WITNESS"; then break; fi
  if [ "$(proc_state "$INVALID_READY_CASE")" != alive ]; then break; fi
  sleep 0.1
done
# Observe both actual PGIDs before the case can remove them. PID text alone
# cannot prove the launcher was in a different group than its supervisor.
if is_pid "$INVALID_LAUNCHER" && is_pid "$INVALID_CHILD" && is_pid "$INVALID_SUP"; then
  INVALID_PGID="$(ps -o pgid= -p "$INVALID_LAUNCHER" 2>/dev/null)"
  INVALID_PGID="${INVALID_PGID//[[:space:]]/}"
  INVALID_SUP_PGID="$(ps -o pgid= -p "$INVALID_SUP" 2>/dev/null)"
  INVALID_SUP_PGID="${INVALID_SUP_PGID//[[:space:]]/}"
  check invalid-ready-launcher-live alive "$(proc_state "$INVALID_LAUNCHER")"
  check invalid-ready-grandchild-live alive "$(proc_state "$INVALID_CHILD")"
  check invalid-ready-launcher-group-leader "leader:$INVALID_LAUNCHER" "$(pid_group_kind "$INVALID_LAUNCHER")"
  if is_pid "$INVALID_SUP_PGID" && [ "$INVALID_PGID" != "$INVALID_SUP_PGID" ]; then
    ok invalid-ready-independent-launcher-group
  else
    bad invalid-ready-independent-launcher-group "launcher=$INVALID_PGID supervisor=$INVALID_SUP_PGID"
  fi
else
  bad invalid-ready-external-witness "missing launcher/grandchild/supervisor PID record"
fi
wait "$INVALID_READY_CASE"
check invalid-ready-case-fails 1 "$?"
grep 'signal-TERM-invalid-ready-children-ready: HARNESS_INVALID:' "$INVALID_READY_LOG" | sed 's/^/  invalid-ready-observed: /'
if grep -Eq 'signal-TERM-invalid-ready-children-ready: HARNESS_INVALID: no-trace-progress-3s elapsed=[0-9]+s trace_bytes=[0-9]+ max_trace_stall=[0-9]+s' "$INVALID_READY_LOG"; then
  ok invalid-ready-diagnostic
else
  bad invalid-ready-diagnostic "missing named progress-stall readiness failure"
fi
# No safety cleanup before these assertions: otherwise the early-abort mutant
# could leave a live launcher group and still look green.
INVALID_MEMBERS=unwitnessed
if is_pid "$INVALID_PGID"; then
  INVALID_MEMBERS="$(ps -axo pid=,pgid=,stat= | awk -v g="$INVALID_PGID" '$2 == g && $3 !~ /^Z/ {print $1 ":" $3}')"
fi
check invalid-ready-launcher-group-gone '' "$INVALID_MEMBERS"
check invalid-ready-launcher-gone gone "$(proc_state "$INVALID_LAUNCHER")"
check invalid-ready-grandchild-gone gone "$(proc_state "$INVALID_CHILD")"
# Fixture-only safety net AFTER the leak oracle; only these witnessed PIDs.
if [ -n "$INVALID_MEMBERS" ] && is_pid "$INVALID_PGID"; then kill -KILL -- "-$INVALID_PGID" 2>/dev/null; fi
if is_pid "$INVALID_CHILD"; then kill -KILL "$INVALID_CHILD" 2>/dev/null; fi
unset INVALID_READY_WITNESS

# Every required case ran its receipt check (extra cases are fine), then this
# run's separation, printed and not counted.
check "signal-roster-complete" "ok" "$(missing=; for n in "${REQUIRED_SIGNAL_CASES[@]}"; do grep -qxF -e "$n" "$DURATION_DONE" 2>/dev/null && continue; missing="$missing $n"; done; if [ -n "$missing" ]; then echo "missing:$missing"; else echo ok; fi)"
duration_separation "$DURATION_STARTED" "$DURATION_RANGES" | sed 's/^/  /'
sed 's/^/  duration-range (name wait lo hi): /' "$DURATION_RANGES" 2>/dev/null

# 12e-bis (#1156): force GROUP_LEADER=0 without changing the test shell's PATH.
# The launcher is rebuilt here because later heartbeat cases replace qwen.
# This block deliberately never writes DURATION_*: #1172's classifier covers
# only run_signal_case and run_paused_signal_case.
nogroup_shim() {
  local dir candidate name dest
  local -a path_dirs
  IFS=: read -r -a path_dirs <<< "$PATH"
  if ! mkdir -p "$SANDBOX/nogroup-bin"; then return 1; fi
  for dir in "${path_dirs[@]}"; do
    if [ ! -d "$dir" ]; then continue; fi
    for candidate in "$dir"/*; do
      if [ ! -x "$candidate" ]; then continue; fi
      if [ -d "$candidate" ]; then continue; fi
      name="${candidate##*/}"
      case "$name" in perl* | setsid) continue ;; esac
      dest="$SANDBOX/nogroup-bin/$name"
      if [ -e "$dest" ]; then continue; fi
      if [ -L "$dest" ]; then continue; fi
      if ! ln -s "$candidate" "$dest"; then return 1; fi
    done
  done
}

# Four separately falsifiable premises. The caller obtains every observation
# afresh; this function only decides whether a negative-PGID signal is allowed.
# PGID plus lstart is not a unique identity: between baseline and recheck, a
# PID may be reused with the same PGID in lstart's one-second resolution.
# Between either recheck and its group or individual kill, exit and PID reuse
# can still race us. Rechecking narrows neither window to zero; its rate has
# not been measured.
nogroup_group_ok() { # sup baseline-identity current-identity helper-result shell-pgid
  local base_pgid="${2%%|*}" current_pgid="${3%%|*}"
  [ -n "$2" ] && [ "$2" = "$3" ] && [ "$base_pgid" = "$1" ] && [ "$current_pgid" = "$1" ] \
    && [ "$4" = "leader:$1" ] && is_pid "$5" && [ "$5" != "$1" ]
}

nogroup_group_signal() { kill -KILL -- "-$1" 2>/dev/null; }

nogroup_pid_cleanup() { # marker pid:baseline ...
  local marker="$1" entry pid base now
  shift
  for entry in "$@"; do
    pid="${entry%%:*}"; base="${entry#*:}"
    if ! is_pid "$pid"; then
      printf '%s %s missing-baseline\n' "$marker" "$pid" >> "$marker.watchdog-uncleaned"
      continue
    fi
    if [ -z "$base" ]; then
      printf '%s %s missing-baseline\n' "$marker" "$pid" >> "$marker.watchdog-uncleaned"
      continue
    fi
    now="$(pid_identity "$pid")"
    if [ -z "$now" ]; then
      printf '%s %s identity-mismatch\n' "$marker" "$pid" >> "$marker.watchdog-uncleaned"
    elif [ "$now" != "$base" ]; then
      printf '%s %s identity-mismatch\n' "$marker" "$pid" >> "$marker.watchdog-uncleaned"
    elif ! kill -KILL "$pid" 2>/dev/null; then
      printf '%s %s kill-failed\n' "$marker" "$pid" >> "$marker.watchdog-uncleaned"
    fi
  done
}

nogroup_watchdog_decide() { # sup baseline current kind shell-pgid marker pid:baseline ...
  local sup="$1" base="$2" current="$3" kind="$4" shell_pgid="$5" marker="$6"
  shift 6
  : > "$marker.watchdog-fired"
  if nogroup_group_ok "$sup" "$base" "$current" "$kind" "$shell_pgid" \
      && nogroup_group_signal "$sup"; then
    printf 'group-signal-sent\n' > "$marker.watchdog-route"
  else
    printf 'pid-fallback\n' > "$marker.watchdog-route"
    nogroup_pid_cleanup "$marker" "$@"
  fi
}

nogroup_watchdog() { # sup baseline marker pid:baseline ...
  local sup="$1" base="$2" marker="$3" current kind shell_pgid
  shift 3
  sleep 45
  current="$(pid_identity "$sup")"
  kind="$(pid_group_kind "$sup")"
  shell_pgid="$(ps -o pgid= -p "$SIG_TEST_PID" 2>/dev/null)"
  shell_pgid="${shell_pgid//[[:space:]]/}"
  nogroup_watchdog_decide "$sup" "$base" "$current" "$kind" "$shell_pgid" "$marker" "$@"
}

# Probe the actual decision function. Each fixture changes exactly one of the
# four R13 premises, and spies on both possible cleanup routes.
nogroup_group_fixture() { # name baseline current kind shell-pgid
  local name="$1" log="$SANDBOX/nogroup-fixture-$1" sup=987654
  (
    nogroup_group_signal() { echo group >> "$log"; return 0; }
    nogroup_pid_cleanup() { echo pid >> "$log"; }
    nogroup_watchdog_decide "$sup" "$2" "$3" "$4" "$5" "$log" "123:123|Mon Sep 28 17:53:49 2026"
  )
  check "nogroup-group-ok-$name-falls-back" "pid-fallback" "$(cat "$log.watchdog-route" 2>/dev/null)"
  check "nogroup-group-ok-$name-no-group-kill" "pid" "$(cat "$log" 2>/dev/null)"
  check "nogroup-group-ok-$name-watchdog-marker" "yes" "$(if [ -e "$log.watchdog-fired" ]; then echo yes; else echo no; fi)"
}

nogroup_group_fixture pgid '987654|Mon Sep 28 17:53:49 2026' '987655|Mon Sep 28 17:53:49 2026' leader:987654 987653
nogroup_group_fixture lstart '987654|Mon Sep 28 17:53:49 2026' '987654|Mon Sep 28 17:53:50 2026' leader:987654 987653
nogroup_group_fixture helper '987654|Mon Sep 28 17:53:49 2026' '987654|Mon Sep 28 17:53:49 2026' invalid 987653
nogroup_group_fixture shell-pgid '987654|Mon Sep 28 17:53:49 2026' '987654|Mon Sep 28 17:53:49 2026' leader:987654 987654

run_nogroup_case() { # name first-signal [second-signal]
  local name="$1" first="${2:-}" second="${3:-}" out="$SANDBOX/nogroup-out-$1"
  local marker="$SANDBOX/nogroup-$1" label="NOGROUP-$1" deadline=5 sup watcher launcher kid
  local sup_id launcher_id kid_id shell_pgid kind isolated rc t0 t_up t_sig t1 lo hi i
  export SIG_LAUNCHER_PID="$marker.launcher.pid" SIG_CHILD_PID="$marker.child.pid" SIG_TERM_SEEN="$marker.term-seen" SIG_LOG_PAD=255
  t0=$(date +%s)
  if [ -n "$first" ]; then deadline=60; fi
  perl -e 'setpgrp(0, 0); $SIG{$_} = "DEFAULT" for qw(INT HUP TERM); exec @ARGV or die "exec failed: $!\n"' \
    env PATH="$SANDBOX/nogroup-bin" bash "$SUP" --label "$label" --agent qwen --brief "$ODD_BRIEF" --outdir "$out" --deadline "$deadline" >/dev/null 2>&1 &
  sup=$!
  for i in 1 2 3 4 5 6 7 8 9 10; do [ -s "$SIG_CHILD_PID" ] && break; sleep 1; done
  t_up=
  if [ -s "$SIG_CHILD_PID" ]; then t_up=$(date +%s); fi
  launcher="$(cat "$SIG_LAUNCHER_PID" 2>/dev/null)"
  kid="$(cat "$SIG_CHILD_PID" 2>/dev/null)"
  sup_id="$(pid_identity "$sup")"
  launcher_id="$(pid_identity "$launcher")"
  kid_id="$(pid_identity "$kid")"
  nogroup_watchdog "$sup" "$sup_id" "$marker" "$sup:$sup_id" "$launcher:$launcher_id" "$kid:$kid_id" &
  watcher=$!
  kind="$(pid_group_kind "$sup")"
  shell_pgid="$(ps -o pgid= -p "$SIG_TEST_PID" 2>/dev/null)"
  shell_pgid="${shell_pgid//[[:space:]]/}"
  isolated=yes
  if [ "$kind" != "leader:$sup" ]; then isolated=no; fi
  if ! is_pid "$shell_pgid"; then isolated=no; fi
  if [ "$shell_pgid" = "$sup" ]; then isolated=no; fi
  if [ -z "$sup_id" ]; then isolated=no; fi
  if [ "$isolated" = no ]; then
    bad "nogroup-$name-supervisor-isolated" "kind=$kind shell-pgid=$shell_pgid baseline=$sup_id"
    nogroup_pid_cleanup "$marker" "$sup:$sup_id" "$launcher:$launcher_id" "$kid:$kid_id"
    kill "$watcher" 2>/dev/null; wait "$watcher" 2>/dev/null
    return
  fi
  check "nogroup-$name-launcher-member" "member-of:$sup" "$(pid_group_kind "$launcher")"
  check_alive_before_term "nogroup-$name-launcher-alive-before" "$launcher" launcher
  check_alive_before_term "nogroup-$name-grandchild-alive-before" "$kid" grandchild
  if [ -n "$first" ]; then
    printf 'some delivery\n' > "$out/delivery.md"
    sleep 3
    t_sig=$(date +%s)
    if ! send_signal "$first" "$sup"; then bad "nogroup-$name-first-signal" "send failed"; fi
    if [ -n "$second" ]; then
      for i in $(seq 1 100); do [ -s "$SIG_TERM_SEEN" ] && break; sleep 0.1; done
      check "nogroup-$name-handler-running-before-second" term "$(head -1 "$SIG_TERM_SEEN" 2>/dev/null)"
      if ! send_signal "$second" "$sup"; then bad "nogroup-$name-second-signal" "send failed"; fi
    fi
  fi
  wait "$sup" 2>/dev/null; rc=$?
  kill "$watcher" 2>/dev/null; wait "$watcher" 2>/dev/null
  t1=$(date +%s); hi=$((t1 - t0))
  check "nogroup-$name-watchdog-not-fired" absent "$(if [ -e "$marker.watchdog-fired" ]; then echo fired; else echo absent; fi)"
  if [ -n "$first" ]; then
    lo=missing
    if [ -n "$t_up" ]; then lo=$((t_sig + 2 - t_up)); fi
    check "nogroup-$name-exit" 143 "$rc"
    check "nogroup-$name-receipt" ok "$(receipt_check "$out/receipt.json" "$label" qwen "$ODD_BRIEF" "$first" 60 "$out" "$lo" "$hi")"
    check "nogroup-$name-launcher-got-term" term "$(head -1 "$SIG_TERM_SEEN" 2>/dev/null)"
  else
    check "nogroup-$name-exit" 124 "$rc"
    check "nogroup-$name-status" timeout "$(grep -o '"status": "[a-z_]*"' "$out/receipt.json" 2>/dev/null | cut -d'"' -f4)"
  fi
  sleep 2
  check_reaped "nogroup-$name-launcher-reaped" "$launcher" launcher "after supervisor"
  check_reaped "nogroup-$name-grandchild-reaped" "$kid" grandchild "after supervisor"
  echo "  nogroup-duration $name $hi seconds"
}

if ! cmp -s "$SUP" "$SCRIPT"; then
  bad nogroup-precondition-sup-is-real "the sandbox copy differs from the real supervisor"
elif ! nogroup_shim; then
  bad nogroup-precondition-shim "could not build complete denylist shim"
else
  nogroup_ready=yes
  for cmd in bash ps awk env; do
    if ! PATH="$SANDBOX/nogroup-bin" command -v "$cmd" >/dev/null 2>&1; then
      bad "nogroup-precondition-$cmd" "required command missing from shim"; nogroup_ready=no
    fi
  done
  for cmd in perl setsid; do
    if PATH="$SANDBOX/nogroup-bin" command -v "$cmd" >/dev/null 2>&1; then
      bad "nogroup-precondition-$cmd" "forbidden command visible in shim"; nogroup_ready=no
    fi
  done
  if [ "$nogroup_ready" = yes ]; then
    make_launcher qwen 'on_term() { echo term >> "$SIG_TERM_SEEN"; }; trap on_term TERM; printf "%${SIG_LOG_PAD}s" ""; echo; echo $$ > "$SIG_LAUNCHER_PID"; sleep 600 & echo $! > "$SIG_CHILD_PID"; while kill -0 "$SIG_TEST_PID" 2>/dev/null; do sleep 1; done; exit 0'
    run_nogroup_case deadline
    run_nogroup_case TERM TERM
    run_nogroup_case INT-then-TERM INT TERM
  fi
fi

# 12f. Fixture lifetime, witnessed from outside the process it depends on. The
#    launcher above loops only while SIG_TEST_PID is alive; that is what stops
#    a launcher that a broken supervisor left behind from outliving an aborted
#    run. An inner shell plays the aborted test: it starts the same launcher
#    under the supervisor, confirms it is alive and exits without signalling
#    anything. This shell then expects the launcher to be gone within a few
#    seconds. Nothing signals the `sleep` grandchild here, so it is killed by
#    pid afterwards.
export SIG_LAUNCHER_PID="$SANDBOX/siga-launcher.pid" SIG_CHILD_PID="$SANDBOX/siga-child.pid" SIG_TERM_SEEN="$SANDBOX/siga-term-seen"
bash -c '
  export SIG_TEST_PID=$$
  bash "$1" --label TSIGA --agent qwen --brief "$2" --outdir "$3" --deadline 60 >/dev/null 2>&1 &
  for _ in 1 2 3 4 5 6 7 8 9 10; do [ -s "$SIG_CHILD_PID" ] && break; sleep 1; done
  kill -0 "$(cat "$SIG_LAUNCHER_PID" 2>/dev/null)" 2>/dev/null && echo alive > "$4"
  exit 0
' _ "$SUP" "$BRIEF" "$SANDBOX/outsig-abort" "$SANDBOX/siga-alive"
SIGA_LAUNCHER="$(cat "$SIG_LAUNCHER_PID" 2>/dev/null)"
SIGA_KID="$(cat "$SIG_CHILD_PID" 2>/dev/null)"
check "signal-abort-launcher-alive-at-abort" "alive" "$(cat "$SANDBOX/siga-alive" 2>/dev/null)"
for _ in 1 2 3 4 5; do
  if is_pid "$SIGA_LAUNCHER" && kill -0 "$SIGA_LAUNCHER" 2>/dev/null; then sleep 1; else break; fi
done
check_reaped "signal-abort-launcher-exits-with-test" "$SIGA_LAUNCHER" launcher "5s after the test shell exited"
is_pid "$SIGA_KID" && kill -9 "$SIGA_KID" 2>/dev/null
unset SIG_TEST_PID SIG_LAUNCHER_PID SIG_CHILD_PID SIG_TERM_SEEN SIG_LOG_PAD

# 12d. Heartbeat. The docblock claimed "log size over time" for months while the
#    implementation measured it once at the end — a run that died silently at
#    minute two looked identical to one that worked until the deadline. This
#    asserts the silence is actually measured: the launcher writes once, then
#    sleeps well past one sampling interval before exiting.
make_launcher qwen 'echo "first and only output"; sleep 13; exit 0'
OUTHB="$SANDBOX/outhb"
bash "$SUP" --label THB --agent qwen --brief "$BRIEF" --outdir "$OUTHB" --deadline 60 >/dev/null 2>&1
HB_STALL="$(grep -o '"stallSeconds": [0-9]*' "$OUTHB/receipt.json" | awk '{print $2}')"
if [ -n "$HB_STALL" ] && [ "$HB_STALL" -ge 10 ]; then
  ok "heartbeat-measures-silence"
else
  bad "heartbeat-measures-silence" "expected stallSeconds >= 10, got [${HB_STALL:-missing}]"
fi

# A launcher that keeps writing must NOT look stalled — otherwise the field is
# just a proxy for duration and tells the caller nothing.
make_launcher qwen 'for i in 1 2 3 4 5 6 7; do echo "tick $i"; sleep 2; done; exit 0'
OUTHB2="$SANDBOX/outhb2"
bash "$SUP" --label THB2 --agent qwen --brief "$BRIEF" --outdir "$OUTHB2" --deadline 60 >/dev/null 2>&1
HB2_STALL="$(grep -o '"stallSeconds": [0-9]*' "$OUTHB2/receipt.json" | awk '{print $2}')"
if [ -n "$HB2_STALL" ] && [ "$HB2_STALL" -le 5 ]; then
  ok "heartbeat-active-run-not-stalled"
else
  bad "heartbeat-active-run-not-stalled" "expected stallSeconds <= 5, got [${HB2_STALL:-missing}]"
fi

# 12. Usage errors.
bash "$SUP" --label T7 --agent codex --outdir "$SANDBOX/out7" >/dev/null 2>&1
check "missing-brief-arg-exit-2" "2" "$?"
bash "$SUP" --label T8 --agent notanagent --brief "$BRIEF" --outdir "$SANDBOX/out8" >/dev/null 2>&1
check "bad-agent-exit-2" "2" "$?"
bash "$SUP" --label T9 --agent codex --brief "$SANDBOX/nope.md" --outdir "$SANDBOX/out9" >/dev/null 2>&1
check "missing-brief-file-exit-2" "2" "$?"
bash "$SUP" --label T10 --agent codex --brief "$BRIEF" --outdir "$SANDBOX/out10" --deadline abc >/dev/null 2>&1
check "bad-deadline-exit-2" "2" "$?"

# 12g. Receipt strings and numbers (#1158). The supervisor used to write label,
#      brief and outdir into the receipt unescaped, so a quote, a backslash or
#      a control character made both writers emit invalid JSON, and so did
#      `--deadline 007` (JSON numbers take no leading zeros). Each receipt here
#      is parsed and its three strings compared with the arguments this shell
#      passed -- the expected values come from the command line, never from the
#      receipt. One label carries every byte below 0x20, 0x7f, quotes,
#      backslashes and non-ASCII, and ends in a backslash; each control byte
#      also gets a label of its own (further down). Brief and outdirs sit in
#      ODD_DIR, whose name holds a quote, a backslash and every control byte.
#      It runs under C and under en_US.UTF-8: on macOS bash 3.2 a bracket range
#      of control bytes misses tab through CR in a UTF-8 locale unless the
#      escaper switches to C first. The launcher records the LC_ALL it
#      inherited, so an escaper that leaks its LC_ALL=C into the supervisor
#      shows up in the agent's environment, and whether the escaper's
#      variables reached it: one case exports them beforehand, as a caller
#      might. The signal writer is covered by the signal cases (12e, above):
#      their label includes `"` and `\`, and their brief and outdirs sit in
#      ODD_DIR too.
receipt_strings() { # receipt.json label brief outdir
  node -e '
    const fs = require("fs")
    const [file, label, brief, outdir] = process.argv.slice(1)
    let r
    try {
      r = JSON.parse(fs.readFileSync(file, "utf8"))
    } catch (e) {
      console.log("unreadable receipt: " + e.message)
      process.exit(0)
    }
    const bad = []
    for (const [k, e] of [["label", label], ["brief", brief], ["deliveryFile", outdir + "/delivery.md"]]) {
      if (r[k] !== e) bad.push(k + ": expected " + JSON.stringify(e) + " got " + JSON.stringify(r[k]))
    }
    console.log(bad.length ? bad.join("; ") : "ok")
  ' "$@"
}
receipt_field() { # receipt.json key
  node -e '
    try {
      console.log(JSON.stringify(JSON.parse(require("fs").readFileSync(process.argv[1], "utf8"))[process.argv[2]]))
    } catch (e) {
      console.log("unreadable receipt: " + e.message)
    }
  ' "$@"
}
check "json-utf8-locale-available" "1" "$(LC_ALL=en_US.UTF-8 bash -c 'x=中; printf %s "${#x}"' 2>/dev/null)"
J_LABEL='x "q" \ back\\slash 中文 '
for ((j_b = 1; j_b < 32; j_b++)); do
  printf -v j_ch "\\$(printf '%03o' "$j_b")"
  J_LABEL+="$j_ch"
done
J_LABEL+=$'\177 end\\'
J_BRIEF="$ODD_BRIEF"
export J_LOCALE_SEEN="$SANDBOX/j-locale-seen"
J_SEEN='printf "%s|%s|%s" "${LC_ALL-<unset>}" "${JSON_ESCAPED-<unset>}" "${LABEL_JSON-<unset>}" > "$J_LOCALE_SEEN"'
json_case() { # name locale(or -) launcher-writes-delivery(1/0) status label [NAME=value...]
  local out="$ODD_DIR/jout-$1" lc name="$1" loc="$2" del="$3" status="$4" label="$5"
  shift 5
  if [ "$del" = 1 ]; then
    make_launcher codex "$J_SEEN; printf 'delivered\n' > \"\$CODEX_LAST_MESSAGE\"; exit 0"
  else
    make_launcher codex "$J_SEEN; exit 0"
  fi
  if [ "$loc" = - ]; then
    env -u LC_ALL "$@" bash "$SUP" --label "$label" --agent codex --brief "$J_BRIEF" --outdir "$out" --deadline 30 >/dev/null 2>&1
  else
    env LC_ALL="$loc" "$@" bash "$SUP" --label "$label" --agent codex --brief "$J_BRIEF" --outdir "$out" --deadline 30 >/dev/null 2>&1
  fi
  check "json-$name-strings" "ok" "$(receipt_strings "$out/receipt.json" "$label" "$J_BRIEF" "$out")"
  check "json-$name-status" "\"$status\"" "$(receipt_field "$out/receipt.json" status)"
  if [ "$loc" = - ]; then lc="<unset>"; else lc="$loc"; fi
  check "json-$name-launcher-env" "$lc|<unset>|<unset>" "$(cat "$J_LOCALE_SEEN" 2>/dev/null)"
}
json_case utf8-ok en_US.UTF-8 1 ok "$J_LABEL" JSON_ESCAPED=parent LABEL_JSON=parent
json_case c-no-delivery C 0 no_delivery "$J_LABEL"
json_case unset-ok - 1 ok "$J_LABEL"
J_LONG="$J_LABEL"
while [ "${#J_LONG}" -lt 4096 ]; do J_LONG+="$J_LABEL"; done
json_case long-ok en_US.UTF-8 1 ok "$J_LONG"
# One control byte per label, each its own run: the label above holds all of
# them, so it always takes the escaper's slow path, and a fast-path check
# that misses one byte (a label with only a CR, say) would pass it. The 31
# runs go in parallel.
make_launcher codex "printf 'delivered\n' > \"\$CODEX_LAST_MESSAGE\"; exit 0"
j_pids=()
for ((j_b = 1; j_b < 32; j_b++)); do
  printf -v j_ch "\\$(printf '%03o' "$j_b")"
  LC_ALL=en_US.UTF-8 bash "$SUP" --label "b${j_ch}e" --agent codex --brief "$ODD_BRIEF" --outdir "$ODD_DIR/jbyte-$j_b" --deadline 30 >/dev/null 2>&1 &
  j_pids+=("$!")
done
wait "${j_pids[@]}"
j_bad=""
for ((j_b = 1; j_b < 32; j_b++)); do
  printf -v j_ch "\\$(printf '%03o' "$j_b")"
  if [ "$(receipt_strings "$ODD_DIR/jbyte-$j_b/receipt.json" "b${j_ch}e" "$ODD_BRIEF" "$ODD_DIR/jbyte-$j_b")" != ok ]; then
    j_bad+=" $j_b"
  fi
done
check "json-each-control-byte-alone" "" "$j_bad"
# Control bytes at the very start and end of each string, with a relative
# brief and outdir, through both writers: ODD_DIR only puts them mid-path, and
# trimming the ends is how a writer would most likely lose them. One pair (CR
# then tab at each end), then every control byte at both ends, once with the
# same byte at the other end and once with a different one -- 62 runs per
# writer, in parallel. Rewrites conditioned on how the sampled values relate
# (drop a byte only at offset k, or only when the other end holds some
# particular byte) are not claimed: any finite sample can be dodged that way.
make_launcher codex "printf 'delivered\n' > \"\$CODEX_LAST_MESSAGE\"; exit 0"
j_edge=$'\r\t'
j_eout="${j_edge}out${j_edge}"
j_ebrief="${j_edge}brief${j_edge}"
printf 'fake brief\n' > "$ODD_DIR/$j_ebrief"
(cd "$ODD_DIR" && bash "$SUP" --label "${j_edge}L${j_edge}" --agent codex --brief "$j_ebrief" --outdir "$j_eout" --deadline 30 >/dev/null 2>&1)
check "json-edges-strings" "ok" "$(cd "$ODD_DIR" && receipt_strings "$j_eout/receipt.json" "${j_edge}L${j_edge}" "$j_ebrief" "$j_eout")"
# Runs 1-31 put byte b at both ends; runs 32-62 put b at the start and the
# next control byte (b+1, wrapping 31 to 1) at the end, so each byte is also
# seen at either end next to a different one. A failing run is named by its
# number.
j_lead=("") j_tail=("")
for ((j_b = 1; j_b < 32; j_b++)); do
  printf -v j_ch "\\$(printf '%03o' "$j_b")"
  j_lead[j_b]="$j_ch"
  j_tail[j_b]="$j_ch"
done
for ((j_b = 1; j_b < 32; j_b++)); do
  j_lead[j_b + 31]="${j_lead[j_b]}"
  j_tail[j_b + 31]="${j_lead[j_b % 31 + 1]}"
done
j_pids=()
for ((j_b = 1; j_b < 63; j_b++)); do
  printf 'fake brief\n' > "$ODD_DIR/${j_lead[j_b]}brief${j_tail[j_b]}"
  (cd "$ODD_DIR" && bash "$SUP" --label "${j_lead[j_b]}E${j_tail[j_b]}" --agent codex --brief "${j_lead[j_b]}brief${j_tail[j_b]}" --outdir "${j_lead[j_b]}n$j_b${j_tail[j_b]}" --deadline 30 >/dev/null 2>&1) &
  j_pids+=("$!")
done
wait "${j_pids[@]}"
j_bad=""
for ((j_b = 1; j_b < 63; j_b++)); do
  if [ "$(cd "$ODD_DIR" && receipt_strings "${j_lead[j_b]}n$j_b${j_tail[j_b]}/receipt.json" "${j_lead[j_b]}E${j_tail[j_b]}" "${j_lead[j_b]}brief${j_tail[j_b]}" "${j_lead[j_b]}n$j_b${j_tail[j_b]}")" != ok ]; then
    j_bad+=" $j_b"
  fi
done
check "json-each-byte-at-both-ends" "" "$j_bad"
# The same through the signal writer: run 0 is the CR+tab pair, runs 1-62 as
# above. TERM goes to each supervisor only once every launcher has put its pid
# on record and is alive. The signal cases above start and end their label
# with a space, so without this a trim that only the handler's receipt does
# would pass.
make_launcher codex 'echo $$ > "$J_EDGE_PID"; sleep 30; exit 0'
j_slabel=("${j_edge}S${j_edge}") j_sbrief=("$j_ebrief") j_sout=("${j_edge}sig${j_edge}") j_spid=() j_sfile=()
for ((j_b = 1; j_b < 63; j_b++)); do
  j_slabel[j_b]="${j_lead[j_b]}S${j_tail[j_b]}"
  j_sbrief[j_b]="${j_lead[j_b]}brief${j_tail[j_b]}"
  j_sout[j_b]="${j_lead[j_b]}s$j_b${j_tail[j_b]}"
done
for ((j_b = 0; j_b < 63; j_b++)); do
  j_sfile[j_b]="$SANDBOX/j-edge-$j_b.pid"
  (cd "$ODD_DIR" && exec env J_EDGE_PID="${j_sfile[j_b]}" perl -e 'setpgrp(0, 0); $SIG{$_} = "DEFAULT" for qw(INT HUP TERM); exec @ARGV or die "exec failed: $!\n"' \
    bash "$SUP" --label "${j_slabel[j_b]}" --agent codex --brief "${j_sbrief[j_b]}" --outdir "${j_sout[j_b]}" --deadline 60 >/dev/null 2>&1) &
  j_spid[j_b]=$!
done
for ((j_i = 0; j_i < 200; j_i++)); do
  j_waiting=0
  for ((j_b = 0; j_b < 63; j_b++)); do
    if [ ! -s "${j_sfile[j_b]}" ]; then j_waiting=1; fi
  done
  [ "$j_waiting" = 0 ] && break
  sleep 0.1
done
j_idle=""
for ((j_b = 0; j_b < 63; j_b++)); do
  j_lp="$(cat "${j_sfile[j_b]}" 2>/dev/null)"
  if is_pid "$j_lp" && kill -0 "$j_lp" 2>/dev/null; then :; else j_idle+=" $j_b"; fi
done
check "json-edges-signal-launchers-running" "" "$j_idle"
for ((j_b = 0; j_b < 63; j_b++)); do kill -TERM "${j_spid[j_b]}" 2>/dev/null; done
j_bad_rc=""
for ((j_b = 0; j_b < 63; j_b++)); do
  wait "${j_spid[j_b]}"
  j_rc=$?
  if [ "$j_rc" != 143 ]; then j_bad_rc+=" $j_b:$j_rc"; fi
done
check "json-edges-signal-exit-143" "" "$j_bad_rc"
j_bad=""
j_bad_status=""
for ((j_b = 0; j_b < 63; j_b++)); do
  if [ "$(cd "$ODD_DIR" && receipt_field "${j_sout[j_b]}/receipt.json" status)" != '"signalled"' ]; then
    j_bad_status+=" $j_b"
  fi
  if [ "$(cd "$ODD_DIR" && receipt_strings "${j_sout[j_b]}/receipt.json" "${j_slabel[j_b]}" "${j_sbrief[j_b]}" "${j_sout[j_b]}")" != ok ]; then
    j_bad+=" $j_b"
  fi
done
check "json-edges-signal-status" "" "$j_bad_status"
check "json-edges-signal-strings" "" "$j_bad"
# Bytes that are not valid UTF-8 are written as they are; nothing is claimed
# about reading them back, so this only checks they reached the file intact.
make_launcher codex "printf 'delivered\n' > \"\$CODEX_LAST_MESSAGE\"; exit 0"
bash "$SUP" --label $'bad \xc0\x80 utf8' --agent codex --brief "$BRIEF" --outdir "$SANDBOX/jout-bad" --deadline 30 >/dev/null 2>&1
check "json-invalid-utf8-bytes-kept" "yes" "$(node -e 'const b=require("fs").readFileSync(process.argv[1]); console.log(b.includes(Buffer.from([0x62,0x61,0x64,0x20,0xc0,0x80,0x20])) ? "yes" : "no")' "$SANDBOX/jout-bad/receipt.json" 2>/dev/null)"
unset J_LOCALE_SEEN
for j_d in 0:0 00:0 007:7 999999999:999999999; do
  bash "$SUP" --label "T-deadline-${j_d%%:*}" --agent codex --brief "$BRIEF" --outdir "$SANDBOX/jout-d${j_d%%:*}" --deadline "${j_d%%:*}" >/dev/null 2>&1
  check "json-deadline-${j_d%%:*}-value" "${j_d#*:}" "$(receipt_field "$SANDBOX/jout-d${j_d%%:*}/receipt.json" deadlineSeconds)"
done
j_err="$(bash "$SUP" --label T-deadline-10 --agent codex --brief "$BRIEF" --outdir "$SANDBOX/jout-d10" --deadline 1000000000 2>&1 >/dev/null)"
check "json-deadline-10-digits-exit-2" "2" "$?"
case "$j_err" in
  *'at most 9 digits (policy)'*) ok "json-deadline-10-digits-says-policy" ;;
  *) bad "json-deadline-10-digits-says-policy" "stderr was [$j_err]" ;;
esac

# 13-16. Target HEAD preflight. The stale case must be witnessed from outside:
#        the fake launcher leaves a marker when it starts, and that marker must
#        not exist when the target is two commits (or even one SHA) behind.
TARGET_REPO="$SANDBOX/target-repo"
mkdir -p "$TARGET_REPO"
git -C "$TARGET_REPO" init -q
printf 'target\n' > "$TARGET_REPO/tracked.txt"
git -C "$TARGET_REPO" add tracked.txt
git -C "$TARGET_REPO" -c user.name='Dispatch Test' -c user.email='dispatch-test@example.invalid' \
  commit -q -m 'target fixture'
TARGET_HEAD="$(git -C "$TARGET_REPO" rev-parse HEAD)"
WRONG_HEAD="0000000000000000000000000000000000000000"
LAUNCH_MARKER="$SANDBOX/launcher-started"
export LAUNCH_MARKER
make_launcher codex 'printf "started\n" > "$LAUNCH_MARKER"; printf "delivered\n" > "$CODEX_LAST_MESSAGE"; exit 0'

OUT13="$SANDBOX/out13"
bash "$SUP" --label T13 --agent codex --brief "$BRIEF" --outdir "$OUT13" \
  --expect-head "$WRONG_HEAD" --target-worktree "$TARGET_REPO" >/dev/null 2>&1
check "stale-target-head-exit-2" "2" "$?"
if [ -e "$LAUNCH_MARKER" ]; then
  bad "stale-target-never-launches-child" "fake launcher started despite HEAD mismatch"
else
  ok "stale-target-never-launches-child"
fi

OUT14="$SANDBOX/out14"
bash "$SUP" --label T14 --agent codex --brief "$BRIEF" --outdir "$OUT14" \
  --expect-head "$TARGET_HEAD" --target-worktree "$TARGET_REPO" --deadline 30 >/dev/null 2>&1
check "matching-target-head-exit-0" "0" "$?"
[ -s "$OUT14/delivery.md" ] \
  && ok "matching-target-launches-child" \
  || bad "matching-target-launches-child" "delivery missing after exact HEAD match"

bash "$SUP" --label T15 --agent codex --brief "$BRIEF" --outdir "$SANDBOX/out15" \
  --target-worktree "$TARGET_REPO" >/dev/null 2>&1
check "target-worktree-without-expect-head-exit-2" "2" "$?"
bash "$SUP" --label T16 --agent codex --brief "$BRIEF" --outdir "$SANDBOX/out16" \
  --expect-head deadbeef --target-worktree "$TARGET_REPO" >/dev/null 2>&1
check "short-expect-head-exit-2" "2" "$?"
unset LAUNCH_MARKER

# A caller-provided marker must not turn the original source into a cleanup
# target. Only a canonical mktemp snapshot path may enter the active branch.
SUP_CANONICAL="$(cd "$(dirname "$SUP")" && pwd -P)/$(basename "$SUP")"
DISPATCH_SUPERVISE_SNAPSHOT_PATH="$SUP_CANONICAL" \
DISPATCH_SUPERVISE_SNAPSHOT_DIR="$(dirname "$SUP_CANONICAL")" \
DISPATCH_SUPERVISE_ORIGINAL_ROOT="$SANDBOX" \
  bash "$SUP" --label T16B --agent codex --brief "$BRIEF" --outdir "$SANDBOX/out16b" \
  >/dev/null 2>&1
check "unsafe-self-freeze-marker-exit-1" "1" "$?"
[ -f "$SUP" ] \
  && ok "unsafe-self-freeze-marker-does-not-delete-source" \
  || bad "unsafe-self-freeze-marker-does-not-delete-source" "original supervisor was removed"

# 17. Self-freeze witness. Make this fixture much larger than Bash's read-ahead
#     buffer immediately before `wait "$CHILD"`, start it, then truncate the
#     original source while the child is blocked. The active snapshot must still
#     reach receipt generation; invoking the mutated source afterward exits 97,
#     proving the original really did change during the run.
PADDED_SUP="$SANDBOX/dispatch-supervise.padded.sh"
awk '
  $0 == "wait \"$CHILD\" 2>/dev/null" {
    for (i = 0; i < 50000; i++) print "# self-freeze read-ahead padding"
  }
  { print }
' "$SCRIPT" > "$PADDED_SUP"
mv "$PADDED_SUP" "$SUP"
chmod +x "$SUP"

FREEZE_STARTED="$SANDBOX/freeze-started"
FREEZE_RELEASE="$SANDBOX/freeze-release"
FREEZE_SNAPSHOT_WITNESS="$SANDBOX/freeze-snapshot-path"
export FREEZE_STARTED FREEZE_RELEASE FREEZE_SNAPSHOT_WITNESS
make_launcher codex '
printf "%s\n" "$DISPATCH_SUPERVISE_SNAPSHOT_PATH" > "$FREEZE_SNAPSHOT_WITNESS"
printf "started\n" > "$FREEZE_STARTED"
while [ ! -e "$FREEZE_RELEASE" ]; do sleep 0.05; done
printf "delivered after source mutation\n" > "$CODEX_LAST_MESSAGE"
exit 0'

OUT17="$SANDBOX/out17"
bash "$SUP" --label T17 --agent codex --brief "$BRIEF" --outdir "$OUT17" --deadline 30 \
  >"$SANDBOX/out17.stdout" 2>"$SANDBOX/out17.stderr" &
SUPERVISOR_PID=$!
for _ in $(seq 1 200); do
  [ -s "$FREEZE_STARTED" ] && break
  sleep 0.05
done
if [ -s "$FREEZE_STARTED" ]; then
  ok "self-freeze-child-started"
else
  bad "self-freeze-child-started" "launcher did not reach the blocking witness"
fi

FREEZE_SNAPSHOT_PATH="$(cat "$FREEZE_SNAPSHOT_WITNESS" 2>/dev/null || true)"
if [ -n "$FREEZE_SNAPSHOT_PATH" ] && [ -f "$FREEZE_SNAPSHOT_PATH" ]; then
  ok "self-freeze-snapshot-exists-while-running"
else
  bad "self-freeze-snapshot-exists-while-running" "active snapshot path is missing"
fi
if [ -n "$FREEZE_SNAPSHOT_PATH" ] && cmp -s "$SUP" "$FREEZE_SNAPSHOT_PATH"; then
  ok "self-freeze-snapshot-matches-start-source"
else
  bad "self-freeze-snapshot-matches-start-source" "snapshot differs before source mutation"
fi

printf '#!/usr/bin/env bash\nexit 97\n' > "$SUP"
chmod +x "$SUP"
touch "$FREEZE_RELEASE"
wait "$SUPERVISOR_PID"
RC17=$?
check "self-freeze-active-run-exit-0" "0" "$RC17"
check "self-freeze-active-run-status-ok" "ok" "$(grep -o '"status": "[a-z_]*"' "$OUT17/receipt.json" | cut -d'"' -f4)"
[ -s "$OUT17/delivery.md" ] \
  && ok "self-freeze-active-run-delivery-written" \
  || bad "self-freeze-active-run-delivery-written" "delivery missing after source mutation"
if [ -n "$FREEZE_SNAPSHOT_PATH" ] && [ ! -e "$FREEZE_SNAPSHOT_PATH" ]; then
  ok "self-freeze-snapshot-cleaned"
else
  bad "self-freeze-snapshot-cleaned" "snapshot remains after supervisor exit"
fi
bash "$SUP" >/dev/null 2>&1
check "self-freeze-original-really-mutated" "97" "$?"
unset FREEZE_STARTED FREEZE_RELEASE FREEZE_SNAPSHOT_WITNESS

echo "--------------------------------------"
echo "PASS=$PASS FAIL=$FAIL"
if [ "$FAIL" -gt 0 ]; then
  printf '\nFailure details:\n'
  for d in "${FAIL_DETAILS[@]}"; do printf '  - %s\n' "$d"; done
  exit 1
fi
exit 0
