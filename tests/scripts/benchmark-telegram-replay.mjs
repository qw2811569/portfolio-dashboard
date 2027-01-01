import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { isMainModule } from '../../scripts/lib/is-main-module.mjs'

// Exercise the CLI loader, the actual scheduled job, SSD receipts and Telegram transport.
// The child inherits no credentials. Only the clock and outbound HTTP are replaced.
export function benchmarkJob(
  root,
  {
    delivery = true,
    readFailure = false,
    load = true,
    blank = false,
    config = 'local',
    quiet = false,
  } = {}
) {
  const verifyDir = path.join(root, 'benchmark-verify')
  const snapshotDir = path.join(root, 'benchmark-snapshots')
  fs.mkdirSync(verifyDir)
  fs.mkdirSync(snapshotDir)
  const dates = [
    '2026-09-30',
    ...Array.from({ length: 24 }, (_, i) => '2026-10-' + String(i + 1).padStart(2, '0')),
  ]
  const entries = {}
  for (const [i, date] of dates.entries()) {
    if (i < 5) {
      fs.writeFileSync(
        path.join(snapshotDir, 'snapshot__benchmark__' + date + '.json'),
        JSON.stringify({ date, priceReturn: null })
      )
    }
    entries[date] = {
      lastVerdict: i < 5 ? 'missing_lane' : 'missing_key',
      badScheduledRuns: quiet ? 0 : 1,
      lastCountedScheduledSlot: '2026-10-24',
      alertOpen: false,
      pendingResolve: false,
    }
  }
  fs.writeFileSync(
    path.join(verifyDir, 'snapshot__benchmark-verify__state.json'),
    JSON.stringify({ schemaVersion: 1, entries })
  )
  // Today's first miss would not be eligible. An unreadable key must still fail this run.
  if (readFailure) fs.mkdirSync(path.join(snapshotDir, 'snapshot__benchmark__2026-10-25.json'))
  const local = ['TELEGRAM_API_BASE=http://telegram.invalid', 'TELEGRAM_ALERT_ENABLED=1']
  if (config === 'local' || config === 'both') {
    local.push(
      blank ? 'TELEGRAM_BOT_TOKEN=' : 'TELEGRAM_BOT_TOKEN=fixture',
      'TELEGRAM_CHAT_ID=fixture'
    )
  }
  fs.writeFileSync(path.join(root, '.env.local'), local.join('\n'))
  if (['runtime', 'partial', 'both', 'process'].includes(config)) {
    const lines = [
      'TELEGRAM_API_BASE=http://ignored.invalid',
      'IGNORE_RUNTIME_SETTING=fixture-private',
      'TELEGRAM_BOT_TOKEN=' + (config === 'runtime' ? 'fixture' : 'fixture-private'),
    ]
    if (config !== 'partial') {
      lines.push('TELEGRAM_CHAT_ID=' + (config === 'both' ? 'fixture-private' : 'fixture'))
    }
    fs.writeFileSync(path.join(root, 'portfolio-runtime.env'), lines.join('\n'))
  }
  const preload = path.join(root, 'offline.mjs')
  fs.writeFileSync(
    preload,
    `
    globalThis.Date = class extends Date {
      constructor(...args) { super(...(args.length ? args : ['2026-10-25T16:10:00+08:00'])) }
    }
    globalThis.fetch = async (url, options) => {
      const endpoint = new URL(url)
      if (endpoint.hostname === 'api.finmindtrade.com') {
        return Response.json({ status: 200, msg: 'success', data: [] })
      }
      if (endpoint.origin !== 'http://telegram.invalid') throw new Error('offline')
      if (endpoint.pathname !== '/botfixture/sendMessage' || JSON.parse(options.body).chat_id !== 'fixture')
        throw new Error('unexpected credentials')
      if (process.env.IGNORE_RUNTIME_SETTING) throw new Error('unexpected setting')
      console.log(JSON.stringify({ telegram: JSON.parse(options.body).text }))
      return Response.json({ ok: ${delivery} })
    }
  `
  )
  const child = spawnSync(
    process.execPath,
    ['--import', preload, 'scripts/cron/run-cron.mjs', 'benchmark-lane-verify'],
    {
      env: {
        HOME: root,
        ...(config === 'process' ? { TELEGRAM_BOT_TOKEN: 'fixture' } : {}),
        PD_STORAGE_LOCAL_ONLY: '1',
        STORAGE_LOCAL_DATA_DIR: root,
        DEPLOY_ENV_DIR: root,
        LOAD_LOCAL_DOTENV: load ? '1' : '0',
      },
      encoding: 'utf8',
      timeout: 180000,
    }
  )
  if (child.error) throw child.error
  const messages = child.stdout
    .split('\n')
    .filter((line) => line.startsWith('{"telegram":'))
    .map((line) => JSON.parse(line).telegram)
  const file = fs
    .readdirSync(verifyDir)
    .find((name) => name.startsWith('snapshot__benchmark-verify__receipts__'))
  if (!file) throw new Error('Missing verification receipt, exit ' + child.status)
  const receipt = JSON.parse(fs.readFileSync(path.join(verifyDir, file), 'utf8'))
  return { child, messages, receipt }
}

if (isMainModule(import.meta.url)) {
  fs.mkdirSync('.tmp', { recursive: true })
  for (const [id, options] of [
    ['a', {}],
    ['b', { delivery: false }],
    ['c', { readFailure: true }],
    ['d', { delivery: false, readFailure: true }],
    ['loader-off', { load: false }],
    ['empty-key', { blank: true }],
    ['runtime', { config: 'runtime' }],
    ['partial', { config: 'partial' }],
    ['absent', { config: 'absent' }],
    ['both', { config: 'both' }],
    ['process', { config: 'process' }],
  ]) {
    const root = fs.mkdtempSync(path.resolve('.tmp', 'benchmark-replay-'))
    try {
      const { child, messages, receipt } = benchmarkJob(root, options)
      const warnings = child.stderr
        .split('\n')
        .filter((line) => line.includes('benchmark-lane-verify warn'))
      console.log(
        id,
        'send=' + messages.length,
        'allWarn=' + warnings.length,
        'telegramWarn=' + warnings.filter((line) => line.includes('Telegram')).length,
        'fail=' + receipt.failures.length,
        'exit=' + child.status,
        receipt.alerts[0]?.reason ?? ''
      )
      if (id === 'a' && messages.length === 1) console.log(messages[0])
    } finally {
      fs.rmSync(root, { recursive: true, force: true })
    }
  }
}
