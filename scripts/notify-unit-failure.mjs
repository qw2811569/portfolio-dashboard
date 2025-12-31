#!/usr/bin/env node
// @ts-check

import { execFile as nodeExecFile } from 'node:child_process'
import { constants as fsConstants } from 'node:fs'
import { access, mkdir, open } from 'node:fs/promises'
import path from 'node:path'
import process from 'node:process'

import { isMainModule } from './lib/is-main-module.mjs'
import { notifyAlert } from './notify-alert.mjs'

const SHOW_PROPERTIES = 'Result,NRestarts,ExecMainStatus,ActiveEnterTimestamp'
const SYSTEMCTL_TIMEOUT_MS = 15_000

function cleanOneLine(value) {
  return String(value || '')
    .replace(/\s+/gu, ' ')
    .trim()
}

export function getTaipeiDateKey(value = new Date()) {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Taipei',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(value)
  const byType = Object.fromEntries(parts.map((part) => [part.type, part.value]))
  return `${byType.year}-${byType.month}-${byType.day}`
}

function validInstance(value) {
  return /^jcv-[a-z0-9](?:[a-z0-9-]*[a-z0-9])?$/u.test(value) && !value.includes('..')
}

function execFileText(execFileImpl, command, args, options) {
  return new Promise((resolve, reject) => {
    execFileImpl(command, args, options, (error, stdout = '', stderr = '') => {
      if (error) {
        error.stdout = stdout
        error.stderr = stderr
        reject(error)
        return
      }
      resolve({ stdout: String(stdout), stderr: String(stderr) })
    })
  })
}

export function parseSystemctlShow(stdout) {
  const expected = new Set(['Result', 'NRestarts', 'ExecMainStatus', 'ActiveEnterTimestamp'])
  const values = {}
  for (const rawLine of String(stdout).split(/\r?\n/u)) {
    if (!rawLine) continue
    const match = /^([A-Za-z][A-Za-z0-9]*)=(.*)$/u.exec(rawLine)
    if (!match || !expected.has(match[1]) || Object.hasOwn(values, match[1])) return null
    values[match[1]] = match[2]
  }
  if ([...expected].some((key) => !Object.hasOwn(values, key))) return null
  if (!values.Result || !/^[0-9]+$/u.test(values.NRestarts)) return null
  if (!/^[0-9]+$/u.test(values.ExecMainStatus)) return null
  const nRestarts = Number(values.NRestarts)
  const execMainStatus = Number(values.ExecMainStatus)
  if (!Number.isSafeInteger(nRestarts) || !Number.isSafeInteger(execMainStatus)) return null
  return {
    classification: 'ok',
    result: values.Result,
    nRestarts,
    execMainStatus,
    activeEnterTimestamp: values.ActiveEnterTimestamp,
  }
}

function timeoutError(error) {
  return (
    error?.code === 'ETIMEDOUT' ||
    error?.code === 'ERR_CHILD_PROCESS_TIMEOUT' ||
    (error?.killed === true && error?.signal === 'SIGTERM')
  )
}

export async function inspectUnit(unit, deps = {}) {
  const execFileImpl = deps.execFileImpl || nodeExecFile
  try {
    const { stdout } = await execFileText(
      execFileImpl,
      'systemctl',
      ['show', unit, '-p', SHOW_PROPERTIES],
      {
        encoding: 'utf8',
        timeout: deps.systemctlTimeoutMs || SYSTEMCTL_TIMEOUT_MS,
        maxBuffer: 64 * 1024,
      }
    )
    const parsed = parseSystemctlShow(stdout)
    if (parsed) return parsed
    return {
      classification: 'systemctl_show_malformed',
      error: 'systemctl show did not return the four required properties',
    }
  } catch (error) {
    const detail = cleanOneLine(error?.stderr || error?.message || error)
    return {
      classification: timeoutError(error) ? 'systemctl_show_timeout' : 'systemctl_show_failed',
      error: detail || 'systemctl show failed without detail',
    }
  }
}

function renderInspection(inspection) {
  if (inspection.classification !== 'ok') {
    return [`- Inspection: \`${inspection.classification}\``, `- Detail: ${inspection.error}`]
  }
  return [
    `- Inspection: \`${inspection.classification}\``,
    `- Result: \`${inspection.result}\``,
    `- NRestarts: \`${inspection.nRestarts}\``,
    `- ExecMainStatus: \`${inspection.execMainStatus}\``,
    `- ActiveEnterTimestamp: \`${inspection.activeEnterTimestamp || '<empty>'}\``,
  ]
}

export function buildAlertPayload({ instance, unit, dateKey, inspection }) {
  return {
    title: `systemd unit failed: ${unit}`,
    severity: 'P1',
    source: 'systemd-unit-failure',
    topic: instance,
    failureMessage: `${unit} ${inspection.classification}`,
    dedupeKey: `systemd-unit-failure-${instance}-${dateKey}`,
    labels: ['systemd', 'holdings-price-index'],
    body: [
      '## Evidence',
      '',
      `- Unit: \`${unit}\``,
      `- Asia/Taipei date: \`${dateKey}\``,
      ...renderInspection(inspection),
      '',
      '## Operator action',
      '',
      '- Inspect the failed runner and its journal before resetting the unit.',
    ].join('\n'),
  }
}

async function pathExists(filePath) {
  try {
    await access(filePath, fsConstants.F_OK)
    return true
  } catch (error) {
    if (error?.code === 'ENOENT') return false
    throw error
  }
}

function defaultDataRoot(env) {
  return path.resolve(
    env.AGENT_BRIDGE_DATA_ROOT || path.join(process.cwd(), 'agent-bridge-standalone/data')
  )
}

export async function runUnitFailureAlert(argv, deps = {}) {
  const env = deps.env || process.env
  const now = deps.now || new Date()
  const writeOutput = deps.writeOutput || ((line) => console.log(line))
  const writeError = deps.writeError || ((line) => console.error(line))
  const notifyAlertImpl = deps.notifyAlertImpl || notifyAlert

  if (argv.length !== 1 || !validInstance(argv[0])) {
    writeError('[unit-failure-alert] invalid instance argument')
    return { exitCode: 2, outcome: 'invalid_argv' }
  }

  const instance = argv[0]
  const unit = `${instance}.service`
  const dateKey = getTaipeiDateKey(now)
  const markerDir = path.join(defaultDataRoot(env), 'unit-failure-alerts')
  const markerPath = path.join(markerDir, `${unit}-${dateKey}.json`)

  try {
    if (await pathExists(markerPath)) {
      writeOutput(JSON.stringify({ outcome: 'already-alerted', unit, markerPath }))
      return { exitCode: 0, outcome: 'already-alerted', markerPath }
    }
  } catch (error) {
    writeError(`[unit-failure-alert] marker check failed: ${cleanOneLine(error?.message || error)}`)
    return { exitCode: 1, outcome: 'marker_check_failed', markerPath }
  }

  const inspection = await inspectUnit(unit, deps)
  const payload = buildAlertPayload({ instance, unit, dateKey, inspection })

  if (env.HPI_ALERT_DRY_RUN === '1') {
    writeOutput(
      JSON.stringify({ schema: 'hpi-unit-failure-alert-dry-run-v1', payload, markerPath })
    )
    return { exitCode: 0, outcome: 'dry-run', markerPath, payload }
  }

  let notification
  try {
    notification = await notifyAlertImpl(payload)
  } catch (error) {
    writeError(`[unit-failure-alert] notifier threw: ${cleanOneLine(error?.message || error)}`)
    return { exitCode: 1, outcome: 'notify_failed', markerPath, payload }
  }
  if (notification?.ok !== true) {
    writeError('[unit-failure-alert] notifier did not confirm delivery')
    return { exitCode: 1, outcome: 'notify_not_delivered', markerPath, payload }
  }

  // This journal line is intentionally before the O_EXCL marker. A process-level witness kills the
  // child in this accepted duplicate window and proves that the next invocation sends again.
  writeOutput(JSON.stringify({ outcome: 'notification-delivered', unit, markerPath }))

  try {
    await mkdir(markerDir, { recursive: true })
    let handle
    try {
      handle = await open(markerPath, 'wx', 0o600)
      await handle.writeFile(
        `${JSON.stringify({
          schema: 'hpi-unit-failure-alert-marker-v1',
          unit,
          date: dateKey,
          deliveredAt: now.toISOString(),
        })}\n`,
        'utf8'
      )
    } finally {
      await handle?.close()
    }
  } catch (error) {
    if (error?.code === 'EEXIST') {
      writeOutput(JSON.stringify({ outcome: 'marker-collision', unit, markerPath }))
      return { exitCode: 0, outcome: 'marker-collision', markerPath, payload }
    }
    writeError(`[unit-failure-alert] marker write failed: ${cleanOneLine(error?.message || error)}`)
    return { exitCode: 1, outcome: 'marker_write_failed', markerPath, payload }
  }

  writeOutput(JSON.stringify({ outcome: 'alerted', unit, markerPath }))
  return { exitCode: 0, outcome: 'alerted', markerPath, payload }
}

// systemd may start this through a symlinked release path; a plain argv[1] comparison would skip main and exit 0
if (isMainModule(import.meta.url)) {
  runUnitFailureAlert(process.argv.slice(2)).then(
    (result) => {
      process.exitCode = result.exitCode
    },
    (error) => {
      console.error(
        `[unit-failure-alert] unexpected failure: ${cleanOneLine(error?.message || error)}`
      )
      process.exitCode = 1
    }
  )
}
