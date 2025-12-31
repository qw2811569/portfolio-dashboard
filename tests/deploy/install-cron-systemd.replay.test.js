// @ts-check
/**
 * Installer REPLAY (Codex R6 on PR-HPI-2b): actually execute deploy/install-cron-systemd.sh under a
 * temp DEST_DIR with a fake `sudo` (execs its arguments) and a fake `systemctl` (logs every call,
 * answers list-timers from FAKE_ACTIVE_TIMERS, fails `enable --now` of FAKE_FAIL_UNIT). The source
 * parse in cron-systemd-syntax.test.js says what the script SAYS; this says what it DOES: every
 * unit pair is installed, daemon-reload precedes enable, the new preannouncement timer is enabled,
 * and a mid-run failure rolls back only the timers this run enabled — never a pre-active one.
 */
import { execFileSync, spawn, spawnSync } from 'node:child_process'
import { chmodSync, existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'

const here = path.dirname(fileURLToPath(import.meta.url))
const repoRoot = path.resolve(here, '../..')
const installer = path.join(repoRoot, 'deploy/install-cron-systemd.sh')
const unitsDir = path.join(repoRoot, 'deploy/systemd')
const NEW_TIMER = 'jcv-collect-corporate-action-preannouncements.timer'
const HPI_TIMER = 'jcv-holdings-price-index.timer'
const VERIFY_TIMER = 'jcv-benchmark-lane-verify.timer'
const ALERT_TEMPLATE = 'jcv-unit-failure-alert@.service'

function makeFakeBin(root) {
  const bin = path.join(root, 'bin')
  execFileSync('mkdir', ['-p', bin])
  // sudo: run the command as-is
  // sudo: run the command as-is; with FAKE_PAUSE_INSTALL, the first `install` touches a marker and sleeps (a window to signal the installer)
  writeFileSync(path.join(bin, 'sudo'), '#!/usr/bin/env bash\nif [[ "$1" == install && -n "${FAKE_PAUSE_INSTALL:-}" && ! -e "$FAKE_PAUSE_INSTALL" ]]; then touch "$FAKE_PAUSE_INSTALL"; sleep 2; fi\nexec "$@"\n')
  // systemctl: log + canned answers
  writeFileSync(
    path.join(bin, 'systemctl'),
    `#!/usr/bin/env bash
printf '%s\\n' "$*" >> "$SYSTEMCTL_LOG"
case "$1" in
  list-timers)
    if [[ "$2" == "--no-legend" ]]; then
      for t in \${FAKE_ACTIVE_TIMERS:-}; do
        printf 'Thu 2026-09-10 23:30:00 UTC 1h left n/a n/a %s %s\\n' "$t" "\${t%.timer}.service"
      done
      # Codex R8 P1-C fixtures: a failing inventory read, with or without partial stdout
      if [[ -n "\${FAKE_LIST_TIMERS_PARTIAL:-}" ]]; then printf 'Thu 2026-09-10 23:30:00 UTC 1h left n/a n/a %s %s\\n' "$FAKE_LIST_TIMERS_PARTIAL" "\${FAKE_LIST_TIMERS_PARTIAL%.timer}.service"; fi
      # Codex R10 P1-B fixtures: raw rows (blank lines / malformed rows) and producer stderr
      if [[ -n "\${FAKE_LIST_TIMERS_RAW:-}" ]]; then printf '%b' "$FAKE_LIST_TIMERS_RAW"; fi
      if [[ -n "\${FAKE_LIST_TIMERS_STDERR:-}" ]]; then echo "$FAKE_LIST_TIMERS_STDERR" >&2; fi
      if [[ -n "\${FAKE_LIST_TIMERS_EXIT:-}" ]]; then exit "$FAKE_LIST_TIMERS_EXIT"; fi
    elif [[ -n "\${FAKE_PAUSE_FINAL_LIST:-}" && -n "\${FAKE_PAUSE_MARKER:-}" && ! -e "$FAKE_PAUSE_MARKER" ]]; then
      # Codex R16 m70: pause on the FINAL list-timers (the done-phase observation) so the test can signal there
      touch "$FAKE_PAUSE_MARKER"; sleep 2
    fi
    exit 0 ;;
  daemon-reload)
    # Codex R16 m71: pause on the FIRST daemon-reload (between the copy and enable phases) so the test can signal there
    if [[ -n "\${FAKE_PAUSE_RELOAD:-}" && -n "\${FAKE_PAUSE_MARKER:-}" && ! -e "$FAKE_PAUSE_MARKER" ]]; then touch "$FAKE_PAUSE_MARKER"; sleep 2; fi
    exit 0 ;;
  enable)
    for arg in "$@"; do
      if [[ -n "\${FAKE_FAIL_UNIT:-}" && "$arg" == "$FAKE_FAIL_UNIT" ]]; then
        echo "Failed to enable unit: $arg" >&2
        exit 1
      fi
      # Codex R14 P1: pause on a given unit so the test can signal the installer during the enable phase
      if [[ -n "\${FAKE_PAUSE_ENABLE_UNIT:-}" && "$arg" == "$FAKE_PAUSE_ENABLE_UNIT" && -n "\${FAKE_PAUSE_MARKER:-}" ]]; then touch "$FAKE_PAUSE_MARKER"; sleep 2; fi
    done
    exit 0 ;;
  *) exit 0 ;;
esac
`
  )
  // cat: real cat unless FAKE_CAT_EXIT asks it to fail (Codex R12 P2-C: a `set -e` stop AFTER mktemp)
  writeFileSync(path.join(bin, 'cat'), '#!/usr/bin/env bash\nif [[ -n "${FAKE_CAT_EXIT:-}" ]]; then exit "$FAKE_CAT_EXIT"; fi\nexec /bin/cat "$@"\n')
  chmodSync(path.join(bin, 'sudo'), 0o755)
  chmodSync(path.join(bin, 'systemctl'), 0o755)
  chmodSync(path.join(bin, 'cat'), 0o755)
  return bin
}

function runInstaller(root, env = {}) {
  const dest = path.join(root, 'etc-systemd')
  execFileSync('mkdir', ['-p', dest])
  const log = path.join(root, 'systemctl.log')
  writeFileSync(log, '')
  // the installer is bash-3 compatible (the VM runs bash 5); prefer a modern bash when present, else the system one
  const bash = process.env.INSTALLER_BASH || (existsSync('/opt/homebrew/bin/bash') ? '/opt/homebrew/bin/bash' : 'bash')
  const tmpDir = path.join(root, 'tmpdir')
  execFileSync('mkdir', ['-p', tmpDir])
  const result = spawnSync(bash, [installer], {
    cwd: repoRoot,
    encoding: 'utf8',
    env: { ...process.env, TMPDIR: tmpDir, FAKE_CAT_EXIT: '', PATH: `${makeFakeBin(root)}:${process.env.PATH}`, DEST_DIR: dest, SYSTEMCTL_LOG: log, FAKE_ACTIVE_TIMERS: '', FAKE_FAIL_UNIT: '', FAKE_LIST_TIMERS_EXIT: '', FAKE_LIST_TIMERS_PARTIAL: '', FAKE_LIST_TIMERS_RAW: '', FAKE_LIST_TIMERS_STDERR: '', ...env },
  })
  const calls = readFileSync(log, 'utf8').split('\n').filter(Boolean)
  // Codex R12 P2-C: whatever path the run took, the stderr temp file must not be left behind
  expect(readdirSync(tmpDir), 'temp leftovers').toEqual([])
  return { result, dest, calls }
}

const sourceTimers = () => readdirSync(unitsDir).filter((name) => name.endsWith('.timer'))

/** spawn the installer, wait for the pause marker, send `signal` to the installer shell, return its exit */
async function runInstallerAndSignal(root, env, signal) {
  const dest = path.join(root, 'etc-systemd')
  execFileSync('mkdir', ['-p', dest])
  const log = path.join(root, 'systemctl.log')
  writeFileSync(log, '')
  const tmpDir = path.join(root, 'tmpdir')
  execFileSync('mkdir', ['-p', tmpDir])
  const marker = path.join(root, 'pause.marker')
  const bash = process.env.INSTALLER_BASH || (existsSync('/opt/homebrew/bin/bash') ? '/opt/homebrew/bin/bash' : 'bash')
  const child = spawn(bash, [installer], {
    cwd: repoRoot,
    env: { ...process.env, TMPDIR: tmpDir, FAKE_CAT_EXIT: '', PATH: `${makeFakeBin(root)}:${process.env.PATH}`, DEST_DIR: dest, SYSTEMCTL_LOG: log, FAKE_ACTIVE_TIMERS: '', FAKE_FAIL_UNIT: '', FAKE_LIST_TIMERS_EXIT: '', FAKE_LIST_TIMERS_PARTIAL: '', FAKE_LIST_TIMERS_RAW: '', FAKE_LIST_TIMERS_STDERR: '', FAKE_PAUSE_MARKER: marker, ...env },
  })
  let stderr = ''
  child.stderr.on('data', (chunk) => { stderr += String(chunk) })
  const started = Date.now()
  while (!existsSync(marker)) {
    if (Date.now() - started > 8000) throw new Error('the installer never reached the pause point')
    await new Promise((resolve) => setTimeout(resolve, 25))
  }
  child.kill(signal)
  const exit = await new Promise((resolve) => child.on('close', (code, sig) => resolve({ code, signal: sig })))
  const calls = readFileSync(log, 'utf8').split('\n').filter(Boolean)
  expect(readdirSync(tmpDir), 'temp leftovers').toEqual([])
  return { exit, dest, calls, stderr }
}

describe('deploy/install-cron-systemd.sh replay', () => {
  let root = ''
  beforeEach(() => {
    root = mkdtempSync(path.join(os.tmpdir(), 'install-cron-replay-'))
  })
  afterEach(() => {
    rmSync(root, { recursive: true, force: true })
  })

  it('installs 18 normal pairs, the warmer fleet, and the service-only alert; enables only 23 timers', () => {
    const { result, dest, calls } = runInstaller(root)
    expect(result.status, result.stderr).toBe(0)
    const installed = readdirSync(dest).sort()
    for (const timer of sourceTimers()) expect(installed, timer).toContain(timer)
    expect(installed).toContain('jcv-collect-corporate-action-preannouncements.service')
    expect(installed).toContain(NEW_TIMER)
    expect(installed).toContain('jcv-holdings-price-index.service')
    expect(installed).toContain(HPI_TIMER)
    expect(installed).toContain('jcv-benchmark-lane-verify.service')
    expect(installed).toContain(VERIFY_TIMER)
    expect(installed).toContain('jcv-warm-finmind-dataset@.service')
    expect(installed).toContain(ALERT_TEMPLATE)
    expect(installed.filter((name) => name.endsWith('.timer'))).toHaveLength(23) // 18 + 5
    expect(installed.filter((name) => name.endsWith('.service'))).toHaveLength(20) // 18 + 2 templates
    expect(installed).toHaveLength(43)
    // the installed bytes are the source bytes
    expect(readFileSync(path.join(dest, NEW_TIMER), 'utf8')).toBe(readFileSync(path.join(unitsDir, NEW_TIMER), 'utf8'))
    expect(readFileSync(path.join(dest, VERIFY_TIMER), 'utf8')).toBe(readFileSync(path.join(unitsDir, VERIFY_TIMER), 'utf8'))
    const reload = calls.indexOf('daemon-reload')
    const enableNew = calls.indexOf(`enable --now ${NEW_TIMER}`)
    const enableHpi = calls.indexOf(`enable --now ${HPI_TIMER}`)
    const enableVerifier = calls.indexOf(`enable --now ${VERIFY_TIMER}`)
    expect(reload).toBeGreaterThan(-1)
    expect(enableNew).toBeGreaterThan(reload)
    expect(enableHpi).toBeGreaterThan(reload)
    expect(enableVerifier).toBeGreaterThan(reload)
    expect(calls.filter((call) => call.startsWith('enable --now '))).toHaveLength(23)
    expect(calls.some((call) => call.includes(ALERT_TEMPLATE))).toBe(false)
    expect(calls.some((call) => call.startsWith('disable'))).toBe(false)
  })

  it('a failure while enabling the new timer rolls back ONLY the timers this run enabled — a pre-active timer is left alone — and exits non-zero', () => {
    const { result, calls } = runInstaller(root, { FAKE_ACTIVE_TIMERS: 'jcv-collect-close.timer jcv-finmind-health.timer', FAKE_FAIL_UNIT: NEW_TIMER })
    expect(result.status).not.toBe(0)
    expect(result.stderr).toMatch(/Install failed\.\nDisabling timers newly enabled by this run\./u)
    const disabled = calls.filter((call) => call.startsWith('disable --now ')).map((call) => call.replace('disable --now ', ''))
    expect(disabled).not.toContain('jcv-collect-close.timer')
    expect(disabled).not.toContain('jcv-finmind-health.timer')
    // everything enabled before the failure (in TIMERS order) was rolled back; the failing unit itself was attempted
    const enabledBeforeFailure = calls.filter((call) => call.startsWith('enable --now ')).map((call) => call.replace('enable --now ', ''))
    expect(enabledBeforeFailure[enabledBeforeFailure.length - 1]).toBe(NEW_TIMER)
    for (const unit of enabledBeforeFailure) {
      if (unit === 'jcv-collect-close.timer' || unit === 'jcv-finmind-health.timer') continue
      expect(disabled, unit).toContain(unit)
    }
    expect(calls[calls.length - 1]).toBe('daemon-reload') // the rollback ends with a reload
  })

  it.each([
    ['nonzero with no stdout', { FAKE_LIST_TIMERS_EXIT: '9' }],
    ['nonzero with PARTIAL stdout (a real active timer in it)', { FAKE_LIST_TIMERS_EXIT: '9', FAKE_LIST_TIMERS_PARTIAL: 'jcv-collect-close.timer' }],
  ])('Codex R8 P1-C: an inventory read that fails %s stops the run before ANY install / reload / enable / disable', (_label, env) => {
    const { result, dest, calls } = runInstaller(root, env)
    expect(result.status).not.toBe(0)
    expect(result.stderr).toMatch(/Cannot read the active jcv-\* timer inventory .*exit 9.*refusing to install/u)
    expect(readdirSync(dest)).toEqual([]) // nothing copied
    expect(calls.filter((call) => call !== "list-timers --no-legend --plain jcv-*")).toEqual([]) // only the inventory read happened
  })

  it('Codex R10 P1-B: a successful EMPTY inventory is parsed cleanly (no awk field error on stderr) and installs', () => {
    const { result, calls } = runInstaller(root, { FAKE_ACTIVE_TIMERS: '' })
    expect(result.status, result.stderr).toBe(0)
    expect(result.stderr).not.toMatch(/awk/u)
    expect(calls.filter((call) => call.startsWith('enable --now '))).toHaveLength(23)
  })

  it('Codex R10 P1-B: rows separated by BLANK lines are all in the baseline — a later enable failure disables neither pre-active timer', () => {
    const raw = 'Thu 2026-09-10 23:30:00 UTC 1h left n/a n/a jcv-collect-close.timer jcv-collect-close.service\\n\\nThu 2026-09-11 06:00:00 UTC 7h left n/a n/a jcv-finmind-health.timer jcv-finmind-health.service\\n'
    const { result, calls } = runInstaller(root, { FAKE_LIST_TIMERS_RAW: raw, FAKE_FAIL_UNIT: NEW_TIMER })
    expect(result.status).not.toBe(0)
    const disabled = calls.filter((call) => call.startsWith('disable --now ')).map((call) => call.replace('disable --now ', ''))
    expect(disabled).not.toContain('jcv-collect-close.timer')
    expect(disabled).not.toContain('jcv-finmind-health.timer')
    expect(disabled.length).toBeGreaterThan(0)
  })

  it.each([
    ['one field', 'garbage-row\\n'],
    ['two-column garbage (Codex R12 P1-B)', 'garbage row\\n'],
    ['a valid row, two-column garbage, a valid row', 'Thu 2026-09-10 23:30:00 UTC 1h left n/a n/a jcv-collect-close.timer jcv-collect-close.service\\ngarbage row\\nThu 2026-09-11 06:00:00 UTC 7h left n/a n/a jcv-finmind-health.timer jcv-finmind-health.service\\n'],
    ['a row whose last field is not a .service', 'Thu 2026-09-10 23:30:00 UTC 1h left n/a n/a jcv-collect-close.timer nope\\n'],
  ])('Codex R10/R12 P1-B: a non-empty MALFORMED row (%s) refuses the run before anything is touched', (_label, raw) => {
    const { result, dest, calls } = runInstaller(root, { FAKE_LIST_TIMERS_RAW: raw })
    expect(result.status).not.toBe(0)
    expect(result.stderr).toMatch(/Malformed active jcv-\* timer inventory \(parser exit 3\); refusing to install/u)
    expect(readdirSync(dest)).toEqual([])
    expect(calls.filter((call) => call !== "list-timers --no-legend --plain jcv-*")).toEqual([])
  })

  it('Codex R12 P2-C: a `set -e` stop AFTER mktemp (the stderr replay itself fails) still leaves no temp file behind (trap), installs nothing', () => {
    const { result, dest } = runInstaller(root, { FAKE_LIST_TIMERS_EXIT: '1', FAKE_LIST_TIMERS_STDERR: 'bus down', FAKE_CAT_EXIT: '23' })
    expect(result.status).toBe(23) // the interrupted step's own status, not masked
    expect(readdirSync(dest)).toEqual([])
    // the TMPDIR leftover assertion inside runInstaller is the tooth (ledger m61: without the trap the file stays)
  })

  it('Codex R10 P1-B: a failing inventory read replays the producer\'s own stderr (the D-Bus reason) before the refusal', () => {
    const { result } = runInstaller(root, { FAKE_LIST_TIMERS_EXIT: '1', FAKE_LIST_TIMERS_STDERR: 'Failed to connect to bus: No such file or directory' })
    expect(result.status).not.toBe(0)
    expect(result.stderr).toMatch(/Failed to connect to bus: No such file or directory[\s\S]*Cannot read the active jcv-\* timer inventory \(systemctl list-timers exit 1\)/u)
  })

  it.each([
    ['SIGHUP', 129],
    ['SIGINT', 130],
    ['SIGTERM', 143],
  ])('Codex R14 P1: %s during the COPY phase stops the run (exit %i), no enable ever happens', async (signal, code) => {
    const { exit, calls, stderr } = await runInstallerAndSignal(root, { FAKE_PAUSE_INSTALL: path.join(root, 'pause.marker') }, signal)
    expect(exit.code).toBe(code)
    expect(stderr).toMatch(new RegExp(`Stopped by ${signal} during phase 'install'`, 'u'))
    expect(calls.some((call) => call.startsWith('enable') || call === 'daemon-reload')).toBe(false)
  })

  it('Codex R14 P1: SIGTERM during the ENABLE phase rolls back only the timers this run enabled, leaves a pre-active one, exits 143', async () => {
    const { exit, calls, stderr } = await runInstallerAndSignal(root, { FAKE_ACTIVE_TIMERS: 'jcv-collect-close.timer', FAKE_PAUSE_ENABLE_UNIT: 'jcv-collect-news.timer' }, 'SIGTERM')
    expect(exit.code).toBe(143)
    expect(stderr).toMatch(/Stopped by SIGTERM during phase 'enable'/u)
    const enabled = calls.filter((call) => call.startsWith('enable --now ')).map((call) => call.replace('enable --now ', ''))
    const disabled = calls.filter((call) => call.startsWith('disable --now ')).map((call) => call.replace('disable --now ', ''))
    expect(enabled).toContain('jcv-collect-news.timer')
    expect(enabled.length).toBeLessThan(23) // it did not finish
    expect(disabled).not.toContain('jcv-collect-close.timer') // pre-active: left alone
    for (const unit of enabled) if (unit !== 'jcv-collect-close.timer') expect(disabled, unit).toContain(unit)
    expect(calls[calls.length - 1]).toBe('daemon-reload')
  })

  it('Codex R16 m71: SIGTERM during the FIRST daemon-reload is still phase \'install\' — every file copied, nothing enabled, no rollback, exactly one reload, exits 143', async () => {
    const { exit, dest, calls, stderr } = await runInstallerAndSignal(root, { FAKE_ACTIVE_TIMERS: 'jcv-collect-close.timer', FAKE_PAUSE_RELOAD: '1' }, 'SIGTERM')
    expect(exit.code).toBe(143)
    expect(stderr).toMatch(/Stopped by SIGTERM during phase 'install'/u)
    expect(readdirSync(dest)).toHaveLength(43) // 18 pairs + warmer template/timers + alert template
    expect(calls.filter((call) => call === 'daemon-reload')).toHaveLength(1) // the interrupted reload itself; no rollback reload
    expect(calls.some((call) => call.startsWith('enable'))).toBe(false)
    expect(calls.some((call) => call.startsWith('disable'))).toBe(false)
    expect(calls[calls.length - 1]).toBe('daemon-reload')
  })

  it('Codex R16 m70: SIGTERM during the FINAL list-timers is phase \'done\' — all 23 enabled stay enabled (no rollback, pre-active untouched), exits 143', async () => {
    const { exit, calls, stderr } = await runInstallerAndSignal(root, { FAKE_ACTIVE_TIMERS: 'jcv-collect-close.timer', FAKE_PAUSE_FINAL_LIST: '1' }, 'SIGTERM')
    expect(exit.code).toBe(143)
    expect(stderr).toMatch(/Stopped by SIGTERM during phase 'done'/u)
    expect(calls.filter((call) => call.startsWith('enable --now '))).toHaveLength(23)
    expect(calls.some((call) => call.startsWith('disable'))).toBe(false)
    expect(calls.filter((call) => call === 'daemon-reload')).toHaveLength(1)
    expect(calls[calls.length - 1]).toMatch(/^list-timers jcv-/u) // the final observation, not a rollback reload
    expect(calls[calls.length - 1]).not.toContain('--no-legend')
  })

  it('Codex R8 P1-C: a SUCCESSFUL but empty inventory is a real baseline — a later enable failure rolls back every timer this run enabled', () => {
    const { result, calls } = runInstaller(root, { FAKE_ACTIVE_TIMERS: '', FAKE_FAIL_UNIT: 'jcv-warm-finmind-dataset@price.timer' })
    expect(result.status).not.toBe(0)
    const enabled = calls.filter((call) => call.startsWith('enable --now ')).map((call) => call.replace('enable --now ', ''))
    const disabled = calls.filter((call) => call.startsWith('disable --now ')).map((call) => call.replace('disable --now ', ''))
    expect(enabled[enabled.length - 1]).toBe('jcv-warm-finmind-dataset@price.timer')
    expect(disabled.sort()).toEqual([...enabled].sort()) // every attempted enable rolled back, including the failing one
    expect(calls[calls.length - 1]).toBe('daemon-reload')
  })
})
