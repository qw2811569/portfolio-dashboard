import { spawn, spawnSync } from 'node:child_process'
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'

import { runUnitFailureAlert } from '../../scripts/notify-unit-failure.mjs'

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..')
const sourceScript = path.join(repoRoot, 'scripts/notify-unit-failure.mjs')
const sourceEntryGuard = path.join(repoRoot, 'scripts/lib/is-main-module.mjs')
const validShow = [
  'Result=exit-code',
  'NRestarts=5',
  'ExecMainStatus=2',
  'ActiveEnterTimestamp=Sun 2026-09-13 03:30:01 CST',
  '',
].join('\n')

function successfulSystemctl(calls = []) {
  return (command, args, options, callback) => {
    calls.push({ command, args, options })
    callback(null, validShow, '')
  }
}

function baseDeps(root, overrides = {}) {
  const stdout = []
  const stderr = []
  return {
    env: { ...process.env, AGENT_BRIDGE_DATA_ROOT: path.join(root, 'bridge-data') },
    now: new Date('2026-09-13T02:00:00.000Z'),
    execFileImpl: successfulSystemctl(),
    notifyAlertImpl: async () => ({ ok: true, action: 'created' }),
    writeOutput: (line) => stdout.push(line),
    writeError: (line) => stderr.push(line),
    stdout,
    stderr,
    ...overrides,
  }
}

async function waitUntil(predicate, timeoutMs = 5_000) {
  const started = Date.now()
  while (!predicate()) {
    if (Date.now() - started > timeoutMs) throw new Error('timed out waiting for child witness')
    await new Promise((resolve) => setTimeout(resolve, 10))
  }
}

describe('notify-unit-failure', () => {
  let root = ''

  // each test owns a fresh directory under the OS temp dir; no shared parent is created or removed
  beforeEach(() => {
    root = mkdtempSync(path.join(os.tmpdir(), 'notify-unit-failure-'))
  })
  afterEach(() => rmSync(root, { recursive: true, force: true }))

  it.each([
    [
      'systemctl_show_failed',
      (callback) => {
        const error = new Error('systemctl exited 1')
        error.code = 1
        callback(error, '', 'Failed to connect to bus')
      },
    ],
    [
      'systemctl_show_timeout',
      (callback) => {
        const error = new Error('systemctl timed out')
        error.code = 'ETIMEDOUT'
        callback(error, '', '')
      },
    ],
    ['systemctl_show_malformed', (callback) => callback(null, 'Result=exit-code\n', '')],
  ])(
    'classifies %s and still sends the best available evidence',
    async (classification, settle) => {
      let payload
      const calls = []
      const deps = baseDeps(root, {
        execFileImpl: (command, args, options, callback) => {
          calls.push({ command, args, options })
          settle(callback)
        },
        notifyAlertImpl: async (value) => {
          payload = value
          return { ok: true, action: 'created' }
        },
      })
      const result = await runUnitFailureAlert(['jcv-holdings-price-index'], deps)
      expect(result.exitCode).toBe(0)
      expect(payload.failureMessage).toContain(classification)
      expect(payload.body).toContain(`Inspection: \`${classification}\``)
      expect(calls).toHaveLength(1)
      expect(calls[0].command).toBe('systemctl')
      expect(calls[0].args).toEqual([
        'show',
        'jcv-holdings-price-index.service',
        '-p',
        'Result,NRestarts,ExecMainStatus,ActiveEnterTimestamp',
      ])
    }
  )

  it.each([
    { ok: true, action: 'created', url: 'https://example.test/issues/1' },
    { ok: true, action: 'commented', issueNumber: 1, url: 'https://example.test/issues/1' },
  ])(
    'treats both notifier delivery shapes as delivered and writes one marker: %j',
    async (shape) => {
      const deps = baseDeps(root, { notifyAlertImpl: async () => shape })
      const result = await runUnitFailureAlert(['jcv-holdings-price-index'], deps)
      expect(result).toMatchObject({ exitCode: 0, outcome: 'alerted' })
      expect(existsSync(result.markerPath)).toBe(true)
      const marker = JSON.parse(readFileSync(result.markerPath, 'utf8'))
      expect(marker).toMatchObject({
        schema: 'hpi-unit-failure-alert-marker-v1',
        unit: 'jcv-holdings-price-index.service',
        date: '2026-09-13',
      })
    }
  )

  it.each([
    ['skipped', async () => ({ skipped: true, reason: 'missing_token' })],
    ['empty object', async () => ({})],
    [
      'throw',
      async () => {
        throw new Error('transport failed')
      },
    ],
  ])(
    'does not write a marker and exits nonzero when notifier returns %s',
    async (_label, notify) => {
      const result = await runUnitFailureAlert(
        ['jcv-holdings-price-index'],
        baseDeps(root, { notifyAlertImpl: notify })
      )
      expect(result.exitCode).toBe(1)
      expect(existsSync(result.markerPath)).toBe(false)
    }
  )

  it('suppresses an already-marked unit/day before systemctl or notifier I/O', async () => {
    const markerDir = path.join(root, 'bridge-data/unit-failure-alerts')
    mkdirSync(markerDir, { recursive: true })
    writeFileSync(path.join(markerDir, 'jcv-holdings-price-index.service-2026-09-13.json'), '{}\n')
    let systemctlCalls = 0
    let notifyCalls = 0
    const result = await runUnitFailureAlert(
      ['jcv-holdings-price-index'],
      baseDeps(root, {
        execFileImpl: (...args) => {
          systemctlCalls += 1
          args.at(-1)(null, validShow, '')
        },
        notifyAlertImpl: async () => {
          notifyCalls += 1
          return { ok: true }
        },
      })
    )
    expect(result).toMatchObject({ exitCode: 0, outcome: 'already-alerted' })
    expect(systemctlCalls).toBe(0)
    expect(notifyCalls).toBe(0)
  })

  it('uses O_EXCL so a post-delivery marker collision leaves one marker and both invocations healthy', async () => {
    let notifyCalls = 0
    let release
    const bothAtNotifier = new Promise((resolve) => {
      release = resolve
    })
    const notifyAlertImpl = async () => {
      notifyCalls += 1
      if (notifyCalls === 2) release()
      await bothAtNotifier
      return { ok: true, action: 'commented' }
    }
    const deps = baseDeps(root, { notifyAlertImpl })
    const results = await Promise.all([
      runUnitFailureAlert(['jcv-holdings-price-index'], deps),
      runUnitFailureAlert(['jcv-holdings-price-index'], deps),
    ])
    expect(results.map((result) => result.exitCode)).toEqual([0, 0])
    expect(results.map((result) => result.outcome).sort()).toEqual(['alerted', 'marker-collision'])
    expect(notifyCalls).toBe(2)
    expect(readdirSync(path.join(root, 'bridge-data/unit-failure-alerts'))).toEqual([
      'jcv-holdings-price-index.service-2026-09-13.json',
    ])
  })

  it('derives marker dates across Asia/Taipei midnight without changing the unit key', async () => {
    const before = await runUnitFailureAlert(
      ['jcv-holdings-price-index'],
      baseDeps(root, { now: new Date('2026-09-12T15:59:59.000Z') })
    )
    const after = await runUnitFailureAlert(
      ['jcv-holdings-price-index'],
      baseDeps(root, { now: new Date('2026-09-12T16:00:00.000Z') })
    )
    expect(path.basename(before.markerPath)).toBe(
      'jcv-holdings-price-index.service-2026-09-12.json'
    )
    expect(path.basename(after.markerPath)).toBe('jcv-holdings-price-index.service-2026-09-13.json')
    expect(before.exitCode).toBe(0)
    expect(after.exitCode).toBe(0)
  })

  it.each([
    [[]],
    [['']],
    [['../jcv-holdings-price-index']],
    [['jcv-..-holdings']],
    [['/jcv-holdings-price-index']],
    [['jcv-holdings-price-index.service']],
    [['jcv-holdings-price-index', 'extra']],
  ])('rejects invalid argv with exit 2 and no filesystem or external I/O: %j', async (argv) => {
    let systemctlCalls = 0
    let notifyCalls = 0
    const dataRoot = path.join(root, 'must-not-exist')
    const result = await runUnitFailureAlert(
      argv,
      baseDeps(root, {
        env: { ...process.env, AGENT_BRIDGE_DATA_ROOT: dataRoot },
        execFileImpl: () => {
          systemctlCalls += 1
        },
        notifyAlertImpl: async () => {
          notifyCalls += 1
          return { ok: true }
        },
      })
    )
    expect(result).toEqual({ exitCode: 2, outcome: 'invalid_argv' })
    expect(systemctlCalls).toBe(0)
    expect(notifyCalls).toBe(0)
    expect(existsSync(dataRoot)).toBe(false)
  })

  it('dry-run only honors exact env value 1, prints payload, and writes no marker', async () => {
    let notifyCalls = 0
    const deps = baseDeps(root, {
      env: {
        ...process.env,
        AGENT_BRIDGE_DATA_ROOT: path.join(root, 'bridge-data'),
        HPI_ALERT_DRY_RUN: '1',
      },
      notifyAlertImpl: async () => {
        notifyCalls += 1
        return { ok: true }
      },
    })
    const result = await runUnitFailureAlert(['jcv-holdings-price-index'], deps)
    expect(result).toMatchObject({ exitCode: 0, outcome: 'dry-run' })
    expect(notifyCalls).toBe(0)
    expect(existsSync(result.markerPath)).toBe(false)
    expect(deps.stdout.join('\n')).toContain('hpi-unit-failure-alert-dry-run-v1')
    expect(deps.stdout.join('\n')).toContain('jcv-holdings-price-index.service')
  })

  it.each(['true', '01', 'yes', '0', ''])(
    'does not treat dry-run env %j as exact 1',
    async (value) => {
      let notifyCalls = 0
      const result = await runUnitFailureAlert(
        ['jcv-holdings-price-index'],
        baseDeps(root, {
          env: {
            ...process.env,
            AGENT_BRIDGE_DATA_ROOT: path.join(root, 'bridge-data'),
            HPI_ALERT_DRY_RUN: value,
          },
          notifyAlertImpl: async () => {
            notifyCalls += 1
            return { skipped: true }
          },
        })
      )
      expect(notifyCalls).toBe(1)
      expect(result).toMatchObject({ exitCode: 1, outcome: 'notify_not_delivered' })
      expect(existsSync(result.markerPath)).toBe(false)
    }
  )

  it('a real child killed after notifier return but before marker is retried by the next invocation', async () => {
    const harnessDir = path.join(root, 'harness')
    const binDir = path.join(root, 'bin')
    const dataRoot = path.join(root, 'bridge-data')
    const notifyLog = path.join(root, 'notify.log')
    mkdirSync(harnessDir, { recursive: true })
    mkdirSync(binDir, { recursive: true })
    writeFileSync(path.join(harnessDir, 'notify-unit-failure.mjs'), readFileSync(sourceScript))
    mkdirSync(path.join(harnessDir, 'lib'), { recursive: true })
    writeFileSync(path.join(harnessDir, 'lib/is-main-module.mjs'), readFileSync(sourceEntryGuard))
    writeFileSync(
      path.join(harnessDir, 'notify-alert.mjs'),
      `import { appendFileSync } from 'node:fs'
export async function notifyAlert() {
  appendFileSync(process.env.NOTIFY_LOG, 'notify-called\\n')
  const delivered = { action: 'created' }
  Object.defineProperty(delivered, 'ok', { enumerable: true, get() {
    appendFileSync(process.env.NOTIFY_LOG, 'notifier-returned-ok\\n')
    if (process.env.STOP_AFTER_OK === '1') {
      queueMicrotask(() => {
        appendFileSync(process.env.NOTIFY_LOG, 'stopped-after-ok\\n')
        process.kill(process.pid, 'SIGSTOP')
      })
    }
    return true
  } })
  return delivered
}
`
    )
    writeFileSync(
      path.join(binDir, 'systemctl'),
      `#!/usr/bin/env bash
printf '%s' '${validShow.replace(/'/gu, "'\\''")}'
`
    )
    chmodSync(path.join(binDir, 'systemctl'), 0o755)

    const script = path.join(harnessDir, 'notify-unit-failure.mjs')
    const env = {
      ...process.env,
      PATH: `${binDir}:${process.env.PATH}`,
      AGENT_BRIDGE_DATA_ROOT: dataRoot,
      NOTIFY_LOG: notifyLog,
      STOP_AFTER_OK: '1',
    }
    const child = spawn(process.execPath, [script, 'jcv-holdings-price-index'], {
      cwd: repoRoot,
      env,
      stdio: ['ignore', 'pipe', 'pipe'],
    })
    await waitUntil(
      () => existsSync(notifyLog) && readFileSync(notifyLog, 'utf8').includes('stopped-after-ok')
    )
    child.kill('SIGKILL')
    const killed = await new Promise((resolve) =>
      child.once('close', (code, signal) => resolve({ code, signal }))
    )
    expect(killed).toEqual({ code: null, signal: 'SIGKILL' })
    const dateParts = new Intl.DateTimeFormat('en-CA', {
      timeZone: 'Asia/Taipei',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    }).formatToParts(new Date())
    const dateByType = Object.fromEntries(dateParts.map((part) => [part.type, part.value]))
    const today = `${dateByType.year}-${dateByType.month}-${dateByType.day}`
    const marker = path.join(
      dataRoot,
      `unit-failure-alerts/jcv-holdings-price-index.service-${today}.json`
    )
    expect(existsSync(marker)).toBe(false)

    const retry = spawnSync(process.execPath, [script, 'jcv-holdings-price-index'], {
      cwd: repoRoot,
      encoding: 'utf8',
      env: { ...env, STOP_AFTER_OK: '0' },
    })
    expect(retry.status, retry.stderr).toBe(0)
    expect(existsSync(marker)).toBe(true)
    expect(readFileSync(notifyLog, 'utf8').match(/notify-called/gu)).toHaveLength(2)
  })

  it('runs main when systemd starts it through a symlinked release path', () => {
    // vm-atomic-deploy.sh points `current` at a release directory: import.meta.url is the real path,
    // argv[1] is the symlinked one — a plain comparison would skip main and exit 0 having done nothing
    const release = path.join(root, 'releases/r1')
    const current = path.join(root, 'current')
    const binDir = path.join(root, 'bin')
    const dataRoot = path.join(root, 'bridge-data')
    mkdirSync(path.join(release, 'lib'), { recursive: true })
    mkdirSync(binDir, { recursive: true })
    writeFileSync(path.join(release, 'notify-unit-failure.mjs'), readFileSync(sourceScript))
    writeFileSync(path.join(release, 'lib/is-main-module.mjs'), readFileSync(sourceEntryGuard))
    writeFileSync(
      path.join(release, 'notify-alert.mjs'),
      "export async function notifyAlert() { throw new Error('dry-run must not notify') }\n"
    )
    writeFileSync(
      path.join(binDir, 'systemctl'),
      `#!/usr/bin/env bash
printf '%s' '${validShow.replace(/'/gu, "'\\''")}'
`
    )
    chmodSync(path.join(binDir, 'systemctl'), 0o755)
    symlinkSync(release, current)

    const result = spawnSync(
      process.execPath,
      [path.join(current, 'notify-unit-failure.mjs'), 'jcv-holdings-price-index'],
      {
        cwd: repoRoot,
        encoding: 'utf8',
        env: {
          ...process.env,
          PATH: `${binDir}:${process.env.PATH}`,
          AGENT_BRIDGE_DATA_ROOT: dataRoot,
          HPI_ALERT_DRY_RUN: '1',
        },
      }
    )
    expect(result.status, result.stderr).toBe(0)
    expect(result.stdout).toContain('hpi-unit-failure-alert-dry-run-v1')
    expect(existsSync(dataRoot)).toBe(false)
  })
})
