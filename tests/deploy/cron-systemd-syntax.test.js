import { describe, expect, it } from 'vitest'
import { execFileSync, spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..')
const systemdDir = path.join(repoRoot, 'deploy/systemd')
const installScript = fs.readFileSync(path.join(repoRoot, 'deploy/install-cron-systemd.sh'), 'utf8')
const installHttpsScript = fs.readFileSync(path.join(repoRoot, 'deploy/install-https.sh'), 'utf8')
const dashboardAuthSnippet = fs.readFileSync(
  path.join(repoRoot, 'deploy/nginx-jcv-dashboard-basic-auth.conf'),
  'utf8'
)
const nginxConfigs = [
  ['deploy/nginx-jcv.conf', fs.readFileSync(path.join(repoRoot, 'deploy/nginx-jcv.conf'), 'utf8')],
  [
    'deploy/nginx-jcv-https.conf',
    fs.readFileSync(path.join(repoRoot, 'deploy/nginx-jcv-https.conf'), 'utf8'),
  ],
]
const canonicalVmRoot = '/home/chenkuichen/app/portfolio-dashboard'
// deploy v2 起，程式碼來自已部署的 release，狀態留在 runtime repo。兩者刻意分開：
// 資料、.env.local 與各 *_OUTPUT_DIR 都住在 canonicalVmRoot，而 ExecStart 走
// releaseRoot 才拿得到當下部署的程式碼。見
// docs/decisions/2026-08-22-timer-fleet-stranded-on-pre-v2-tree.md
const releaseRoot = '/var/www/app/current'
const staleLocalRoot = '/home/chenkuichen/app/test'
const dashboardAuthInclude = 'include /etc/nginx/snippets/jcv-dashboard-basic-auth.conf;'
const installedVmTimers = [
  'jcv-compute-valuations',
  'jcv-collect-daily-events',
  'jcv-collect-target-prices',
  'jcv-collect-close',
  'jcv-collect-chips',
  'jcv-chips-correctness-gate',
  'jcv-collect-news',
  'jcv-confirm-daily-report',
  'jcv-generate-daily-analysis',
  'jcv-daily-snapshot',
  'jcv-morning-note',
  'jcv-server-health',
  'jcv-finmind-health',
  'jcv-deep-scan',
  'jcv-podcast-snapshot',
  'jcv-collect-corporate-action-preannouncements',
  'jcv-holdings-price-index',
  'jcv-benchmark-lane-verify',
]
const marketCronUnits = [
  { name: 'compute-valuations', path: '/api/cron/compute-valuations', schedule: '0 22 * * *' },
  {
    name: 'collect-daily-events',
    path: '/api/cron/collect-daily-events',
    schedule: '0 8 * * 1-5',
  },
  {
    name: 'collect-target-prices',
    path: '/api/cron/collect-target-prices',
    schedule: '30 9 * * 1-5',
  },
  { name: 'collect-close', path: '/api/cron/collect-close', schedule: '0 14 * * 1-5' },
  { name: 'collect-chips', path: '/api/cron/collect-chips', schedule: '0 14 * * 1-5' },
  { name: 'collect-news', path: '/api/cron/collect-news', schedule: '0 10 * * 1-5' },
]

const cronScheduleToOnCalendar = {
  '0 22 * * *': '*-*-* 22:00:00 UTC',
  '0 8 * * 1-5': 'Mon..Fri *-*-* 08:00:00 UTC',
  '30 9 * * 1-5': 'Mon..Fri *-*-* 09:30:00 UTC',
  '0 14 * * 1-5': 'Mon..Fri *-*-* 14:00:00 UTC',
  '0 10 * * 1-5': 'Mon..Fri *-*-* 10:00:00 UTC',
}

function parseSystemdUnit(source) {
  const parsed = {}
  let currentSection = null
  let currentKey = null

  source.split(/\r?\n/).forEach((line, index) => {
    const trimmed = line.trim()
    if (!trimmed || trimmed.startsWith('#') || trimmed.startsWith(';')) return

    const sectionMatch = trimmed.match(/^\[([A-Za-z][A-Za-z0-9]*)\]$/)
    if (sectionMatch) {
      currentSection = sectionMatch[1]
      parsed[currentSection] ||= {}
      currentKey = null
      return
    }

    expect(currentSection, `line ${index + 1} must be inside a section`).toBeTruthy()

    if (/^\s/.test(line)) {
      expect(
        source.split(/\r?\n/)[index - 1]?.trim().endsWith('\\'),
        `line ${index + 1} continuations must follow a trailing backslash`
      ).toBe(true)
      expect(currentKey, `line ${index + 1} continuations must follow a key`).toBeTruthy()
      parsed[currentSection][currentKey] =
        `${parsed[currentSection][currentKey].replace(/\\$/, '').trim()} ${trimmed}`
      return
    }

    expect(trimmed, `line ${index + 1} must be key=value`).toMatch(/^[A-Za-z][A-Za-z0-9]*=/)
    const [key, ...valueParts] = trimmed.split('=')
    parsed[currentSection][key] = valueParts.join('=')
    currentKey = key
  })

  return parsed
}

describe('cron systemd units', () => {
  it('defines one service and timer per VM cron', () => {
    for (const cron of marketCronUnits) {
      const cronName = cron.name
      const servicePath = path.join(systemdDir, `jcv-${cronName}.service`)
      const timerPath = path.join(systemdDir, `jcv-${cronName}.timer`)

      expect(fs.existsSync(servicePath), `${servicePath} exists`).toBe(true)
      expect(fs.existsSync(timerPath), `${timerPath} exists`).toBe(true)
    }
  })

  it('has valid service/timer sections and key=value syntax', () => {
    for (const cron of marketCronUnits) {
      const cronName = cron.name
      const service = parseSystemdUnit(
        fs.readFileSync(path.join(systemdDir, `jcv-${cronName}.service`), 'utf8')
      )
      const timer = parseSystemdUnit(
        fs.readFileSync(path.join(systemdDir, `jcv-${cronName}.timer`), 'utf8')
      )

      expect(Object.keys(service)).toEqual(['Unit', 'Service'])
      expect(Object.keys(timer)).toEqual(['Unit', 'Timer', 'Install'])
      expect(service.Unit.Description).toBe(`JCV cron · ${cronName}`)
      expect(service.Service.Type).toBe('oneshot')
      expect(service.Service.User).toBe('chenkuichen')
      expect(service.Service.WorkingDirectory).toBe(canonicalVmRoot)
      expect(service.Service.EnvironmentFile).toBe(`${canonicalVmRoot}/.env.local`)
      expect(service.Service.ExecStart).toContain(`http://127.0.0.1:3000${cron.path}`)
      expect(service.Service.ExecStart).toContain('/usr/bin/curl -fsSL --max-time 300')
      expect(service.Service.ExecStart).toContain('Authorization: Bearer ${CRON_SECRET}')
      expect(timer.Timer.Unit).toBe(`jcv-${cronName}.service`)
      expect(timer.Timer.Persistent).toBe('false')
      expect(timer.Timer.AccuracySec).toBe('1m')
      expect(timer.Install.WantedBy).toBe('timers.target')
    }
  })

  it('keeps the FinMind warmer restart-rate limit in [Unit]', () => {
    const source = fs.readFileSync(
      path.join(systemdDir, 'jcv-warm-finmind-dataset@.service'),
      'utf8'
    )
    const service = parseSystemdUnit(source)

    expect(service.Unit.StartLimitIntervalSec).toBe('3600')
    expect(service.Unit.StartLimitBurst).toBe('3')
    expect(service.Service.StartLimitIntervalSec).toBeUndefined()
    expect(service.Service.StartLimitBurst).toBeUndefined()
  })

  it('translates cron schedules to systemd OnCalendar', () => {
    for (const cron of marketCronUnits) {
      const cronName = cron.name
      const timer = parseSystemdUnit(
        fs.readFileSync(path.join(systemdDir, `jcv-${cronName}.timer`), 'utf8')
      )

      expect(timer.Timer.OnCalendar).toBe(cronScheduleToOnCalendar[cron.schedule])
      expect(timer.Timer.OnCalendar).toMatch(/ UTC$/)
    }
  })

  it('waits for the local API before triggering collect-close', () => {
    const source = fs.readFileSync(path.join(systemdDir, 'jcv-collect-close.service'), 'utf8')
    const service = parseSystemdUnit(source)

    expect(service.Service.ExecStartPre).toContain('http://127.0.0.1:3000/healthz')
    expect(service.Service.ExecStartPre).toContain('--retry 30')
    expect(service.Service.ExecStartPre).toContain('--retry-connrefused')
    expect(source.indexOf('ExecStartPre=')).toBeGreaterThan(-1)
    expect(source.indexOf('ExecStartPre=')).toBeLessThan(source.indexOf('ExecStart='))
  })

  it('RC2: collect-news runner uses curl -f so a total-outage HTTP 500 fails the unit', () => {
    // collect-news returns HTTP 500 on a total news-fetch outage (see api/cron/collect-news.js) precisely so
    // systemd surfaces it operationally. That only works if the runner fails on HTTP >= 400 — i.e. `curl -f`.
    // If this ever regresses to a plain `curl` (or -sSL without -f), the outage would look healthy to systemd.
    const service = parseSystemdUnit(
      fs.readFileSync(path.join(systemdDir, 'jcv-collect-news.service'), 'utf8')
    )
    expect(service.Service.ExecStart).toMatch(/curl\s+-fsSL/)
  })

  it('installs all VM cron timers', () => {
    const timersBlock = installScript.match(/TIMERS=\(\n(?<body>[\s\S]*?)\n\)/)?.groups?.body
    expect(timersBlock).toBeTruthy()
    expect(timersBlock.trim().split(/\s+/)).toEqual(installedVmTimers)
    expect(installScript).toContain('rollback_enabled_timers')
    expect(installScript).toContain('ROLLBACK_TIMER_UNITS+=("${timer_unit}")')
    expect(installScript).toContain('sudo systemctl disable --now "${timer_unit}"')
    expect(installScript).toContain("systemctl list-timers --no-legend --plain 'jcv-*'")
    // Codex R10 P1-B: the parser skips blank rows and refuses a non-empty row without two fields
    // Codex R12 P1-B: a non-empty row is only inventory when its last two fields are `<jcv-…>.timer <…>.service`
    expect(installScript).toContain(
      "awk 'NF == 0 { next } NF < 2 { exit 3 } $(NF-1) !~ /^jcv-.*\\.timer$/ { exit 3 } $NF !~ /\\.service$/ { exit 3 } { print $(NF-1) }'"
    )
    expect(installScript).not.toMatch(/install[^\n]*\$\{SYSTEMD_DIR\}\/jcv-\*/)

    for (const timer of installedVmTimers) {
      expect(installScript).toContain('"${SYSTEMD_DIR}/${timer}.service"')
      expect(installScript).toContain('"${SYSTEMD_DIR}/${timer}.timer"')
      expect(fs.existsSync(path.join(systemdDir, `${timer}.service`)), `${timer}.service`).toBe(
        true
      )
      expect(fs.existsSync(path.join(systemdDir, `${timer}.timer`)), `${timer}.timer`).toBe(true)
    }
  })

  // v31 G6: only the timer's run counts toward the alert threshold. The runbook's manual path
  // must not reuse the unit (it passes --scheduled), or a hand-run re-check counts as a slot.
  it('the runbook manual verifier path runs the CLI without --scheduled, never systemctl start', () => {
    const runbook = fs.readFileSync(
      path.join(repoRoot, 'docs/runbooks/vm-full-stack-sync.md'),
      'utf8'
    )
    const manual = runbook
      .split('\n')
      .filter((line) => line.includes('verify-benchmark-price-return.mjs'))
    expect(manual.length).toBeGreaterThan(0)
    for (const line of manual) expect(line).not.toContain('--scheduled')
    expect(runbook).not.toMatch(/^\s*sudo systemctl start jcv-benchmark-lane-verify\.service/mu)
    const unit = fs.readFileSync(
      path.join(repoRoot, 'deploy/systemd/jcv-benchmark-lane-verify.service'),
      'utf8'
    )
    expect(unit).toMatch(/^ExecStart=.*verify-benchmark-price-return\.mjs --scheduled$/mu)
  })

  it('runs the benchmark lane verifier daily at 04:30 Taipei time with failure alerting', () => {
    const serviceSource = fs.readFileSync(
      path.join(systemdDir, 'jcv-benchmark-lane-verify.service'),
      'utf8'
    )
    const timerSource = fs.readFileSync(
      path.join(systemdDir, 'jcv-benchmark-lane-verify.timer'),
      'utf8'
    )
    const service = parseSystemdUnit(serviceSource)
    const timer = parseSystemdUnit(timerSource)

    expect(service.Unit.OnFailure).toBe('jcv-unit-failure-alert@%p.service')
    expect(service.Unit.After).toBeUndefined()
    expect(service.Unit.Wants).toBeUndefined()
    expect(service.Service.Type).toBe('oneshot')
    expect(service.Service.User).toBe('chenkuichen')
    expect(service.Service.WorkingDirectory).toBe(canonicalVmRoot)
    expect(service.Service.Environment).toBe(`WORKSPACE_ROOT=${canonicalVmRoot}`)
    expect(serviceSource).toContain(`EnvironmentFile=${canonicalVmRoot}/.env.local`)
    expect(serviceSource).toContain('EnvironmentFile=-/etc/agent-bridge/secrets.env')
    expect(service.Service.ExecStart).toBe(
      `/usr/bin/node ${releaseRoot}/scripts/verify-benchmark-price-return.mjs --scheduled`
    )
    expect(service.Service.TimeoutStartSec).toBe('900')
    expect(service.Service.Restart).toBeUndefined()
    expect(service.Service.StandardOutput).toBe('journal')
    expect(service.Service.StandardError).toBe('journal')
    expect(timer.Timer.Unit).toBe('jcv-benchmark-lane-verify.service')
    expect(timer.Timer.OnCalendar).toBe('*-*-* 04:30:00 Asia/Taipei')
    expect(timer.Timer.Persistent).toBe('true')
    expect(timer.Timer.AccuracySec).toBe('1m')
    expect(timer.Install.WantedBy).toBe('timers.target')
  })

  it('parses active systemd timer names for rollback protection', () => {
    const awkProgram = installScript.match(/\|\s*awk '([^']+)'/)?.[1]
    const fakeListTimersOutput = [
      'Wed 2026-05-13 18:00:00 UTC 45min left n/a n/a jcv-server-health.timer jcv-server-health.service',
      'Thu 2026-05-14 09:30:00 UTC 16h left Wed 2026-05-13 09:30:01 UTC 7h ago jcv-collect-target-prices.timer jcv-collect-target-prices.service',
    ].join('\n')

    expect(awkProgram).toBeTruthy()
    const parsed = execFileSync('awk', [awkProgram], {
      input: fakeListTimersOutput,
      encoding: 'utf8',
    })
      .trim()
      .split(/\s+/)

    expect(parsed).toEqual(['jcv-server-health.timer', 'jcv-collect-target-prices.timer'])
  })

  it('splits podcast-snapshot between release code and runtime-repo state', () => {
    // 這支原本沒有 ExecStart 斷言。它的 import chain 走到
    // render-podcast-dashboard.mjs，那支寫的 .tmp/podcast-dashboard/index.html
    // 正是下面 ExecStartPost 要複製到 /var/www/podcast-dashboard/ 的檔案 ——
    // 兩側任何一邊搬錯，對外看板就會停在舊的一份。
    const source = fs.readFileSync(path.join(systemdDir, 'jcv-podcast-snapshot.service'), 'utf8')
    const service = parseSystemdUnit(source)

    expect(service.Service.ExecStart).toBe(
      `/usr/bin/env node ${releaseRoot}/scripts/podcast-cron-bootstrap.mjs`
    )
    expect(service.Service.ExecStart).not.toContain(canonicalVmRoot)
    expect(service.Service.WorkingDirectory).toBe(canonicalVmRoot)
    expect(source).toContain(`Environment=WORKSPACE_ROOT=${canonicalVmRoot}`)
    // 產出物與發佈來源都必須留在 runtime repo。
    expect(source).toContain(`${canonicalVmRoot}/.tmp/podcast-dashboard/index.html`)
    expect(source).not.toContain(`${releaseRoot}/.tmp/`)
    expect(source).not.toContain(staleLocalRoot)
  })

  it('PR-HPI-2b: the preannouncement archive runs from the release root, keeps state in the runtime repo, weekdays before the open', () => {
    const source = fs.readFileSync(
      path.join(systemdDir, 'jcv-collect-corporate-action-preannouncements.service'),
      'utf8'
    )
    const service = parseSystemdUnit(source)
    const timer = parseSystemdUnit(
      fs.readFileSync(
        path.join(systemdDir, 'jcv-collect-corporate-action-preannouncements.timer'),
        'utf8'
      )
    )
    expect(service.Service.ExecStart).toBe(
      `/usr/bin/node ${releaseRoot}/scripts/collect-corporate-action-preannouncements.mjs --run-kind scheduled-slot`
    ) // Codex R6: run kind is an explicit flag, not ambient INVOCATION_ID
    expect(service.Service.ExecStart).not.toContain(canonicalVmRoot)
    expect(service.Service.Type).toBe('oneshot')
    expect(service.Service.User).toBe('chenkuichen')
    expect(service.Service.WorkingDirectory).toBe(canonicalVmRoot)
    expect(source).toContain(`EnvironmentFile=${canonicalVmRoot}/.env.local`) // two EnvironmentFile lines: the parser keeps the last
    expect(source).toContain(`Environment=WORKSPACE_ROOT=${canonicalVmRoot}`)
    expect(source).not.toContain(staleLocalRoot)
    expect(timer.Timer.Unit).toBe('jcv-collect-corporate-action-preannouncements.service')
    // Codex R2 (PR-HPI-2b): `Mon..Fri … 23:30:00 UTC` would be Tue–Sat 07:30 in Taipei — the weekday filter
    // and the wall-clock time must be stated in the same zone
    expect(timer.Timer.OnCalendar).toBe('Mon..Fri *-*-* 07:30:00 Asia/Taipei')
    expect(timer.Timer.OnCalendar).not.toMatch(/UTC/u)
    expect(timer.Timer.Persistent).toBe('false')
    expect(timer.Install.WantedBy).toBe('timers.target')
  })

  it('PR-HPI-3e: runs HPI at 03:30 Asia/Taipei with the exact retry and process-group contract', () => {
    const serviceSource = fs.readFileSync(
      path.join(systemdDir, 'jcv-holdings-price-index.service'),
      'utf8'
    )
    const timerSource = fs.readFileSync(
      path.join(systemdDir, 'jcv-holdings-price-index.timer'),
      'utf8'
    )
    const service = parseSystemdUnit(serviceSource)
    const timer = parseSystemdUnit(timerSource)

    expect(service.Unit.Wants).toBe('jcv-daily-snapshot.service')
    expect(service.Unit.After).toBe('jcv-daily-snapshot.service')
    expect(service.Unit.StartLimitIntervalSec).toBe('43200')
    expect(service.Unit.StartLimitBurst).toBe('6')
    expect(service.Unit.OnFailure).toBe('jcv-unit-failure-alert@%p.service')
    expect(service.Service.Type).toBe('oneshot')
    expect(service.Service.User).toBe('chenkuichen')
    expect(service.Service.WorkingDirectory).toBe(canonicalVmRoot)
    expect(serviceSource).toContain(`Environment=WORKSPACE_ROOT=${canonicalVmRoot}`)
    expect(serviceSource).toContain(`EnvironmentFile=${canonicalVmRoot}/.env.local`)
    expect(service.Service.ExecStart).toBe(
      `/usr/bin/node ${releaseRoot}/scripts/compute-holdings-price-index.mjs --mode shadow`
    )
    expect(service.Service.Restart).toBe('on-failure')
    expect(service.Service.RestartSec).toBe('300s')
    expect(service.Service.TimeoutStartSec).toBe('1800')
    expect(service.Service.TimeoutStopSec).toBe('60')
    expect(service.Service.RestartPreventExitStatus).toBe('1')
    expect(service.Service.KillMode).toBe('mixed')
    expect(service.Service.RuntimeMaxSec).toBeUndefined()
    expect(timer.Timer.Unit).toBe('jcv-holdings-price-index.service')
    expect(timer.Timer.OnCalendar).toBe('*-*-* 03:30:00 Asia/Taipei')
    expect(timer.Timer.Persistent).toBe('true')
    expect(timer.Timer.AccuracySec).toBe('1m')
    expect(timer.Install.WantedBy).toBe('timers.target')
  })

  it('PR-HPI-3e: alert template is service-only, non-restarting, and has the documented dry-run drop-in', () => {
    const alertSource = fs.readFileSync(
      path.join(systemdDir, 'jcv-unit-failure-alert@.service'),
      'utf8'
    )
    const alert = parseSystemdUnit(alertSource)
    const dropIn = fs.readFileSync(
      path.join(systemdDir, 'jcv-unit-failure-alert@.service.d', 'dry-run.conf.example'),
      'utf8'
    )

    expect(alert.Service.Type).toBe('oneshot')
    expect(alert.Service.User).toBe('chenkuichen')
    expect(alert.Service.WorkingDirectory).toBe(canonicalVmRoot)
    // both env files, in order (the parser keeps only the last duplicate, so read the source)
    expect(alertSource).toContain(
      `EnvironmentFile=${canonicalVmRoot}/.env.local\nEnvironmentFile=-/etc/agent-bridge/secrets.env\n`
    )
    // the script runs from the deployed release: the workspace checkout on jcv-dev is a stale clone
    // without it (every alert died with MODULE_NOT_FOUND on 2026-09-30)
    expect(alert.Service.ExecStart).toBe(
      '/usr/bin/node /var/www/app/current/scripts/notify-unit-failure.mjs %i'
    )
    expect(alert.Service.Restart).toBeUndefined()
    expect(alert.Unit.OnFailure).toBeUndefined()
    expect(fs.existsSync(path.join(systemdDir, 'jcv-unit-failure-alert@.timer'))).toBe(false)
    expect(dropIn).toContain('[Service]')
    expect(dropIn).toContain('Environment=HPI_ALERT_DRY_RUN=1')
  })

  const systemdAnalyzeProbe = spawnSync('systemd-analyze', ['--version'], { encoding: 'utf8' })
  if (systemdAnalyzeProbe.error?.code === 'ENOENT') {
    console.warn('[cron-systemd-syntax] systemd-analyze unavailable; verify witness skipped')
  }
  it.skipIf(systemdAnalyzeProbe.error?.code === 'ENOENT')(
    'systemd-analyze verifies the HPI runner, lane verifier, timers, and alert template',
    () => {
      // The production /usr/bin/node path is asserted above. Grammar verification
      // uses the real CI runtime, which can live outside /usr/bin in an isolated task.
      const verifyDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cron-unit-verify-'))
      const names = [
        'jcv-holdings-price-index.service',
        'jcv-holdings-price-index.timer',
        'jcv-benchmark-lane-verify.service',
        'jcv-benchmark-lane-verify.timer',
        'jcv-unit-failure-alert@.service',
      ]
      let result
      try {
        for (const name of names) {
          const source = fs.readFileSync(path.join(systemdDir, name), 'utf8')
          fs.writeFileSync(
            path.join(verifyDir, name),
            source.replace(
              /^ExecStart=\/usr\/bin\/node(?= )/gmu,
              `ExecStart=${JSON.stringify(process.execPath)}`
            )
          )
        }
        result = spawnSync(
          'systemd-analyze',
          ['verify', ...names.map((name) => path.join(verifyDir, name))],
          {
            encoding: 'utf8',
            // A trailing ':' retains the host's standard sysinit.target dependencies.
            env: { ...process.env, SYSTEMD_UNIT_PATH: `${verifyDir}:` },
          }
        )
      } finally {
        fs.rmSync(verifyDir, { recursive: true, force: true })
      }
      expect(result.status, `${result.stdout}\n${result.stderr}`).toBe(0)
      // verify exits 0 on a parse warning ("Failed to parse service type, ignoring"): a warning about
      // one of our units is a failure too. Warnings about the host's own units are not ours to judge.
      const ours = `${result.stdout}\n${result.stderr}`
        .split('\n')
        .filter((line) =>
          /jcv-(?:holdings-price-index|benchmark-lane-verify)\.(service|timer)|jcv-unit-failure-alert@/u.test(
            line
          )
        )
      expect(ours).toEqual([])
    }
  )

  it('uses canonical VM paths for snapshot and morning note workers', () => {
    for (const serviceName of ['jcv-daily-snapshot', 'jcv-morning-note']) {
      const source = fs.readFileSync(path.join(systemdDir, `${serviceName}.service`), 'utf8')
      const service = parseSystemdUnit(source)

      expect(service.Service.User).toBe('chenkuichen')
      expect(service.Service.WorkingDirectory).toBe(canonicalVmRoot)
      expect(source).toContain(`Environment=WORKSPACE_ROOT=${canonicalVmRoot}`)
      if (serviceName === 'jcv-daily-snapshot') {
        expect(source).toContain('Environment=SNAPSHOT_WORKER_API_ORIGIN=http://127.0.0.1:3000')
      }
      expect(source).toContain(`EnvironmentFile=${canonicalVmRoot}/.env.local`)
      expect(source).toContain('EnvironmentFile=-/etc/agent-bridge/secrets.env')
      // 程式碼走 release、狀態留 runtime repo。上面已斷言 WorkingDirectory 與
      // WORKSPACE_ROOT 仍是 canonicalVmRoot；ExecStart 這側必須反過來。
      expect(service.Service.ExecStart).toContain(`${releaseRoot}/agent-bridge-standalone/`)
      expect(service.Service.ExecStart).not.toContain(canonicalVmRoot)
      expect(service.Service.StandardOutput).toBe('journal')
      expect(service.Service.StandardError).toBe('journal')
      expect(source).not.toContain(staleLocalRoot)
    }
  })

  it('runs server health as a report-only 02:00 Asia/Taipei timer', () => {
    const serviceSource = fs.readFileSync(
      path.join(systemdDir, 'jcv-server-health.service'),
      'utf8'
    )
    const timerSource = fs.readFileSync(path.join(systemdDir, 'jcv-server-health.timer'), 'utf8')
    const service = parseSystemdUnit(serviceSource)
    const timer = parseSystemdUnit(timerSource)

    expect(fs.existsSync(path.join(repoRoot, 'scripts/server-health-report.mjs'))).toBe(true)
    expect(service.Service.Type).toBe('oneshot')
    expect(service.Service.User).toBe('chenkuichen')
    expect(service.Service.WorkingDirectory).toBe(canonicalVmRoot)
    // secrets.env after .env.local: notify-alert reads GITHUB_TOKEN, which lives only there
    expect(serviceSource).toContain(
      `EnvironmentFile=-${canonicalVmRoot}/.env.local\nEnvironmentFile=-/etc/agent-bridge/secrets.env\n`
    )
    expect(service.Service.ExecStart).toBe(
      `/usr/bin/env node ${releaseRoot}/scripts/server-health-report.mjs`
    )
    expect(service.Service.ExecStart).not.toContain(canonicalVmRoot)
    expect(serviceSource).toContain(
      `Environment=SERVER_HEALTH_OUTPUT_DIR=${canonicalVmRoot}/.tmp/server-health`
    )
    expect(serviceSource).toContain('Environment=JCV_API_ORIGIN=http://127.0.0.1:3000')
    expect(serviceSource).toContain('Environment=JCV_PUBLIC_ORIGIN=http://34.80.207.76')
    expect(service.Service.StandardOutput).toBe('journal')
    expect(service.Service.StandardError).toBe('journal')
    expect(serviceSource).not.toContain(staleLocalRoot)
    expect(serviceSource).not.toContain('jiucaivoice-dashboard.vercel.app')
    expect(timer.Timer.Unit).toBe('jcv-server-health.service')
    expect(timer.Timer.OnCalendar).toBe('*-*-* 02:00:00 Asia/Taipei')
    expect(timer.Timer.Persistent).toBe('true')
    expect(timer.Install.WantedBy).toBe('timers.target')
  })

  it('runs daily analysis generation at 14:30 Asia/Taipei weekdays', () => {
    const serviceSource = fs.readFileSync(
      path.join(systemdDir, 'jcv-generate-daily-analysis.service'),
      'utf8'
    )
    const timerSource = fs.readFileSync(
      path.join(systemdDir, 'jcv-generate-daily-analysis.timer'),
      'utf8'
    )
    const service = parseSystemdUnit(serviceSource)
    const timer = parseSystemdUnit(timerSource)

    expect(service.Unit.Description).toBe('JCV cron · generate-daily-analysis')
    expect(service.Service.Type).toBe('oneshot')
    expect(service.Service.User).toBe('chenkuichen')
    expect(service.Service.WorkingDirectory).toBe(canonicalVmRoot)
    expect(service.Service.EnvironmentFile).toBe(`${canonicalVmRoot}/.env.local`)
    expect(service.Service.ExecStart).toContain(
      'http://127.0.0.1:3000/api/cron/generate-daily-analysis'
    )
    expect(service.Service.ExecStart).toContain('Authorization: Bearer ${CRON_SECRET}')
    expect(serviceSource).not.toContain(staleLocalRoot)
    expect(timer.Timer.Unit).toBe('jcv-generate-daily-analysis.service')
    expect(timer.Timer.OnCalendar).toBe('Mon..Fri *-*-* 14:30:00 Asia/Taipei')
    expect(timer.Timer.Persistent).toBe('true')
    expect(timer.Timer.AccuracySec).toBe('1m')
    expect(timer.Install.WantedBy).toBe('timers.target')
  })

  it('runs FinMind health daily at 06:00 Asia/Taipei', () => {
    const serviceSource = fs.readFileSync(
      path.join(systemdDir, 'jcv-finmind-health.service'),
      'utf8'
    )
    const timerSource = fs.readFileSync(path.join(systemdDir, 'jcv-finmind-health.timer'), 'utf8')
    const service = parseSystemdUnit(serviceSource)
    const timer = parseSystemdUnit(timerSource)

    expect(service.Unit.Description).toBe('JCV cron · finmind-health')
    expect(service.Service.Type).toBe('oneshot')
    expect(service.Service.User).toBe('chenkuichen')
    expect(service.Service.WorkingDirectory).toBe(canonicalVmRoot)
    expect(service.Service.EnvironmentFile).toBe(`${canonicalVmRoot}/.env.local`)
    expect(service.Service.ExecStart).toContain('http://127.0.0.1:3000/api/cron/finmind-health')
    expect(service.Service.ExecStart).toContain('Authorization: Bearer ${CRON_SECRET}')
    expect(serviceSource).not.toContain(staleLocalRoot)
    expect(timer.Timer.Unit).toBe('jcv-finmind-health.service')
    expect(timer.Timer.OnCalendar).toBe('*-*-* 06:00:00 Asia/Taipei')
    expect(timer.Timer.Persistent).toBe('true')
    expect(timer.Timer.AccuracySec).toBe('1m')
    expect(timer.Install.WantedBy).toBe('timers.target')
  })

  it('runs deep scan as a report-only weekly Monday 02:30 Asia/Taipei timer', () => {
    const serviceSource = fs.readFileSync(path.join(systemdDir, 'jcv-deep-scan.service'), 'utf8')
    const timerSource = fs.readFileSync(path.join(systemdDir, 'jcv-deep-scan.timer'), 'utf8')
    const service = parseSystemdUnit(serviceSource)
    const timer = parseSystemdUnit(timerSource)

    expect(fs.existsSync(path.join(repoRoot, 'scripts/deep-scan.mjs'))).toBe(true)
    expect(service.Service.Type).toBe('oneshot')
    expect(service.Service.User).toBe('chenkuichen')
    expect(service.Service.WorkingDirectory).toBe(canonicalVmRoot)
    // secrets.env after .env.local: notify-alert reads GITHUB_TOKEN, which lives only there
    expect(serviceSource).toContain(
      `EnvironmentFile=${canonicalVmRoot}/.env.local\nEnvironmentFile=-/etc/agent-bridge/secrets.env\n`
    )
    // 程式碼走 release、狀態留 runtime repo —— 兩邊都要斷言，只鎖一邊的話
    // 「整個 unit 被搬去 release」與「整個 unit 被搬回舊樹」都抓不到。
    expect(service.Service.ExecStart).toBe(`/usr/bin/env node ${releaseRoot}/scripts/deep-scan.mjs`)
    expect(service.Service.ExecStart).not.toContain(canonicalVmRoot)
    expect(serviceSource).toContain(
      `Environment=DEEP_SCAN_OUTPUT_DIR=${canonicalVmRoot}/.tmp/deep-scan`
    )
    expect(serviceSource).toContain('Environment=JCV_API_ORIGIN=http://127.0.0.1:3000')
    expect(serviceSource).toContain('Environment=JCV_PUBLIC_ORIGIN=http://34.80.207.76')
    expect(service.Service.StandardOutput).toBe('journal')
    expect(service.Service.StandardError).toBe('journal')
    expect(serviceSource).not.toContain(staleLocalRoot)
    expect(serviceSource).not.toContain('jiucaivoice-dashboard.vercel.app')
    expect(timer.Timer.Unit).toBe('jcv-deep-scan.service')
    expect(timer.Timer.OnCalendar).toBe('Mon *-*-* 02:30:00 Asia/Taipei')
    expect(timer.Timer.Persistent).toBe('true')
    expect(timer.Timer.AccuracySec).toBe('1m')
    expect(timer.Install.WantedBy).toBe('timers.target')
  })

  it('runs chips correctness gate as a node worker after collect-chips', () => {
    const serviceSource = fs.readFileSync(
      path.join(systemdDir, 'jcv-chips-correctness-gate.service'),
      'utf8'
    )
    const timerSource = fs.readFileSync(
      path.join(systemdDir, 'jcv-chips-correctness-gate.timer'),
      'utf8'
    )
    const service = parseSystemdUnit(serviceSource)
    const timer = parseSystemdUnit(timerSource)

    expect(fs.existsSync(path.join(repoRoot, 'scripts/chips-correctness-cron.mjs'))).toBe(true)
    expect(service.Service.Type).toBe('oneshot')
    expect(service.Service.User).toBe('chenkuichen')
    expect(service.Service.WorkingDirectory).toBe(canonicalVmRoot)
    expect(serviceSource).toContain(`Environment=WORKSPACE_ROOT=${canonicalVmRoot}`)
    expect(serviceSource).toContain(`EnvironmentFile=${canonicalVmRoot}/.env.local`)
    expect(serviceSource).toContain('EnvironmentFile=-/etc/agent-bridge/secrets.env')
    expect(service.Service.ExecStart).toBe(
      `/usr/bin/node ${releaseRoot}/scripts/chips-correctness-cron.mjs`
    )
    expect(service.Service.ExecStart).not.toContain(canonicalVmRoot)
    expect(service.Service.ExecStart).not.toContain('/usr/bin/curl')
    expect(service.Service.StandardOutput).toBe('journal')
    expect(service.Service.StandardError).toBe('journal')
    expect(serviceSource).not.toContain(staleLocalRoot)
    expect(timer.Timer.Unit).toBe('jcv-chips-correctness-gate.service')
    expect(timer.Timer.OnCalendar).toBe('Mon..Fri *-*-* 14:30:00 UTC')
    expect(timer.Timer.Persistent).toBe('false')
    expect(timer.Timer.AccuracySec).toBe('1m')
    expect(timer.Install.WantedBy).toBe('timers.target')
  })

  it('proxies public /healthz to the loopback API before the SPA fallback', () => {
    for (const [name, source] of nginxConfigs) {
      const healthIndex = source.indexOf('location = /healthz')
      const spaIndex = source.indexOf('location / {', healthIndex)
      const healthBlock = source.match(/location = \/healthz \{\n(?<body>[\s\S]*?)\n  \}/)?.groups
        ?.body

      expect(healthIndex, `${name} has exact /healthz location`).toBeGreaterThan(-1)
      expect(spaIndex, `${name} keeps /healthz before SPA fallback`).toBeGreaterThan(healthIndex)
      expect(healthBlock, `${name} health block`).toBeTruthy()
      expect(healthBlock).toContain('proxy_pass http://127.0.0.1:3000/healthz;')
      expect(healthBlock).toContain('proxy_set_header X-Forwarded-Proto $scheme;')
      expect(healthBlock).not.toContain('try_files')
    }
  })

  it('protects the SPA document before JavaScript while exempt routes keep their contracts', () => {
    expect(dashboardAuthSnippet).toContain('auth_basic "jcv dashboard";')
    expect(dashboardAuthSnippet).toContain(
      'auth_basic_user_file /etc/nginx/auth/jcv-dashboard.htpasswd;'
    )
    expect(dashboardAuthSnippet).not.toContain('X-JCV-Proxy-Secret')
    expect(installHttpsScript).toContain('nginx-jcv-dashboard-basic-auth.conf')
    expect(installHttpsScript).toContain(
      'AUTH_CONFIG_TARGET:-/etc/nginx/snippets/jcv-dashboard-basic-auth.conf'
    )

    for (const [name, source] of nginxConfigs) {
      const rootBlocks = [...source.matchAll(/location \/ \{\n(?<body>[\s\S]*?)\n  \}/g)]
      const spaRoot = rootBlocks.find((match) => match.groups?.body.includes('try_files'))?.groups
        ?.body

      expect(spaRoot, `${name} SPA root location`).toBeTruthy()
      expect(spaRoot, `${name} challenges the document before JavaScript`).toContain(
        dashboardAuthInclude
      )

      for (const locationPattern of [
        'location = /healthz',
        'location = /github/webhook',
        'location = /agent-bridge',
        'location ^~ /agent-bridge/',
      ]) {
        const locationIndex = source.indexOf(`${locationPattern} {`)
        if (locationIndex < 0) continue
        const nextLocationIndex = source.indexOf('\n  location ', locationIndex + 1)
        const block = source.slice(
          locationIndex,
          nextLocationIndex < 0 ? source.length : nextLocationIndex
        )
        expect(block, `${name} ${locationPattern} stays exempt`).not.toContain(dashboardAuthInclude)
        expect(block, `${name} ${locationPattern} has no active inline Basic auth`).not.toMatch(
          /\bauth_basic\s+(?!off\s*;)[^;]+;/u
        )
      }
    }
  })
})
