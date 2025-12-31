#!/usr/bin/env node
// @ts-check

import { readFileSync, readdirSync } from 'node:fs'
import path from 'node:path'
import process from 'node:process'
import { fileURLToPath } from 'node:url'

const EXPECTED = Object.freeze({ timers: 23, services: 20, unitFiles: 43 })
const WARMER_DATASETS = Object.freeze([
  'institutional',
  'margin',
  'price',
  'shareholding',
  'valuation',
])
const WARMER_TEMPLATE = 'jcv-warm-finmind-dataset@.service'
const SERVICE_ONLY_ALLOWLIST = Object.freeze(['jcv-unit-failure-alert@.service'])
const RUNNER_SERVICE = 'jcv-holdings-price-index.service'
const ALERT_TEMPLATE = 'jcv-unit-failure-alert@.service'
const DEVELOPMENT_QUEUE = 'jcv-staging-ci-queue.service'

function sorted(values) {
  return [...values].sort((a, b) => a.localeCompare(b, 'en'))
}

function sameSet(actual, expected) {
  const left = sorted(actual)
  const right = sorted(expected)
  return left.length === right.length && left.every((value, index) => value === right[index])
}

function describeSet(values) {
  return sorted(values).join(', ') || '<empty>'
}

export const DEPLOYED_ROOT = '/var/www/app/current'

export function parseUnit(source) {
  /** @type {Record<string, Record<string, string[]>>} */
  const parsed = {}
  let section = ''
  for (const rawLine of source.split(/\r?\n/u)) {
    const line = rawLine.trim()
    if (!line || line.startsWith('#') || line.startsWith(';')) continue
    const sectionMatch = /^\[([A-Za-z][A-Za-z0-9]*)\]$/u.exec(line)
    if (sectionMatch) {
      section = sectionMatch[1]
      parsed[section] ||= {}
      continue
    }
    const directive = /^([A-Za-z][A-Za-z0-9]*)=(.*)$/u.exec(line)
    if (!section || !directive) throw new Error(`malformed unit line: ${rawLine}`)
    parsed[section][directive[1]] ||= []
    parsed[section][directive[1]].push(directive[2])
  }
  return parsed
}

function durationSeconds(value) {
  const match = /^([0-9]+)(ms|s|min|h)?$/u.exec(String(value || ''))
  if (!match) return null
  const amount = Number(match[1])
  const multiplier = { ms: 0.001, s: 1, min: 60, h: 3600 }[match[2] || 's']
  return amount * multiplier
}

function singleDirective(unit, section, key) {
  const values = unit?.[section]?.[key] || []
  return values.length === 1 ? values[0] : null
}

function requireExactDirective(problems, unit, section, key, expected) {
  const values = unit?.[section]?.[key] || []
  if (values.length !== 1 || values[0] !== expected) {
    problems.push(
      `${RUNNER_SERVICE}: [${section}] ${key} must appear exactly once as ${key}=${expected}; got ${
        values.length ? values.map((value) => `${key}=${value}`).join(', ') : '<missing>'
      }`
    )
  }
}

// systemd's WHITESPACE is ASCII " \t\n\r". JS `\s` and trim() also eat NBSP and friends, which
// systemd and sh treat as ordinary characters (Codex #1206 R6), so nothing here uses them.
const stripAscii = (text) => text.replace(/^[ \t\n\r]+|[ \t\n\r]+$/gu, '')
const ASCII_BLANKS = /[ \t]+/u

/**
 * systemd's line model: `#`/`;` comment lines, `[Section]` headers, a line ending in `\` joined to the
 * next with a space, and `key = value` split at the first `=` with ASCII whitespace stripped from both
 * sides (conf-parser.c `strstrip`), so `ExecStart = x` is an ExecStart. No `=` → key null.
 */
export function unitAssignments(source) {
  const assignments = []
  const lines = source.split('\n')
  let section = null
  for (let i = 0; i < lines.length; i += 1) {
    const lineNumber = i + 1
    let raw = lines[i].replace(/\r$/u, '')
    let line = stripAscii(raw)
    if (!line || line.startsWith('#') || line.startsWith(';')) continue
    if (line.startsWith('[')) {
      section = line
      continue
    }
    while (raw.endsWith('\\') && i + 1 < lines.length) {
      raw = lines[(i += 1)].replace(/\r$/u, '')
      line = `${line.slice(0, -1)} ${stripAscii(raw)}`
    }
    const eq = line.indexOf('=')
    assignments.push(
      eq === -1
        ? { section, key: null, value: line, line: lineNumber }
        : {
            section,
            key: stripAscii(line.slice(0, eq)),
            value: stripAscii(line.slice(eq + 1)),
            line: lineNumber,
          }
    )
  }
  return assignments
}

/** the keys a service may use, per section; anything else (BindPaths=, ExecSearchPath=, …) fails */
const SERVICE_KEYS = Object.freeze({
  '[Unit]': new Set([
    'Description',
    'After',
    'Wants',
    'OnFailure',
    'StartLimitBurst',
    'StartLimitIntervalSec',
  ]),
  '[Service]': new Set([
    'Type',
    'User',
    'WorkingDirectory',
    'EnvironmentFile',
    'Environment',
    'ExecStartPre',
    'ExecStart',
    'ExecStartPost',
    'StandardOutput',
    'StandardError',
    'TimeoutStartSec',
    'TimeoutStopSec',
    'Restart',
    'RestartSec',
    'RestartPreventExitStatus',
    'KillMode',
  ]),
  '[Install]': new Set(['WantedBy']),
})
const EXEC_KEYS = new Set(['ExecStartPre', 'ExecStart', 'ExecStartPost'])
const DECLARED_ENVIRONMENT_FILES = new Set([
  '/home/chenkuichen/app/portfolio-dashboard/.env.local',
  '-/home/chenkuichen/app/portfolio-dashboard/.env.local',
  '-/etc/agent-bridge/secrets.env',
])
/** Environment= names a service may set; NODE_OPTIONS, NODE_PATH, LD_PRELOAD, … are simply absent */
const DECLARED_ENVIRONMENT_NAMES = new Set([
  'WORKSPACE_ROOT',
  'JCV_API_ORIGIN',
  'JCV_PUBLIC_ORIGIN',
  'MORNING_NOTE_API_ORIGIN',
  'SNAPSHOT_WORKER_API_ORIGIN',
  'DEEP_SCAN_OUTPUT_DIR',
  'SERVER_HEALTH_OUTPUT_DIR',
  'PODCAST_DASHBOARD_PUBLISH_PATH',
  'PATH',
])
const DECLARED_PATH = '/home/chenkuichen/.npm-global/bin:/usr/local/bin:/usr/bin:/bin'
const ENVIRONMENT_ASSIGNMENT = /^([A-Za-z_][A-Za-z0-9_]*)=([A-Za-z0-9._:/@+-]*)$/u

const PLAIN_ARGUMENT = /^[A-Za-z0-9=._:/-]+$/u
const RELEASE_SCRIPT = /^\/var\/www\/app\/current\/[A-Za-z0-9._/-]+\.(?:mjs|cjs|js)$/u
const CRON_CURL =
  /^\/usr\/bin\/curl[ \t]+-fsSL[ \t]+--max-time[ \t]+[1-9][0-9]*[ \t]+-H[ \t]+"Authorization: Bearer \$\{CRON_SECRET\}"[ \t]+(\S+)$/u
/** command lines that are neither node nor a cron curl, byte-exact, each bound to its directive */
const DECLARED_COMMANDS = Object.freeze({
  ExecStartPre: new Set([
    '/usr/bin/curl -fsS --max-time 5 --retry 30 --retry-delay 2 --retry-connrefused http://127.0.0.1:3000/healthz',
  ]),
  ExecStartPost: new Set([
    "-/bin/sh -c 'cp /home/chenkuichen/app/portfolio-dashboard/.tmp/podcast-dashboard/index.html /var/www/podcast-dashboard/index.html 2>&1 | systemd-cat -t jcv-podcast-snapshot-publish'",
  ]),
})
const ALERT_ON_FAILURE = 'jcv-unit-failure-alert@%p.service'

/** the one endpoint a cron unit may call: its own name (`jcv-collect-news` → /api/cron/collect-news) */
function cronUrlFor(unitName) {
  if (unitName === 'jcv-warm-finmind-dataset@.service') {
    return '"http://127.0.0.1:3000/api/cron/warm-finmind-dataset?dataset=%i"'
  }
  return `http://127.0.0.1:3000/api/cron/${unitName.replace(/^jcv-/u, '').replace(/\.service$/u, '')}`
}

/**
 * Every command a service runs must be one of the declared forms, and nothing else:
 *   - node: `(/usr/bin/node | /usr/bin/env node) /var/www/app/current/<path>.{mjs,cjs,js} [plain arguments]`,
 *     no `.`/`..` segments, arguments `[A-Za-z0-9=._:/-]` plus `%i` in a template unit only;
 *   - as ExecStart only, a cron curl with a positive --max-time against the endpoint named after
 *     the unit (so the same curl command form cannot also sit in ExecStartPre/ExecStartPost; a
 *     release node script that makes the same request is not something this can see);
 *   - a line listed byte-exact in DECLARED_COMMANDS for that directive.
 * Codex #1206 kept finding forms that a "find node, then validate it" rule missed: a `--require`
 * preload, `current/../`, a second command after `;`, systemd's own `\x6f`/octal escapes, NBSP. So
 * nothing is searched for: a form that is not declared fails, whatever it runs. This proves the
 * command line only; which binary `/usr/bin/env node` resolves to on the VM, drop-ins and
 * EnvironmentFile contents are installer readback items.
 *
 * Scope (Codex #1206 R7): this is a lint for the failure classes that reached production or review —
 * a literal script path outside the release (the path string only — not its realpath through the
 * `current` symlink, not the file's contents), options or preloads ahead of it, undeclared keys,
 * environment names and environment file paths (not their contents). It is not an execution-contract
 * pin: which release script a unit runs, the values of User=, WorkingDirectory=, Type=, timeouts
 * and non-PATH Environment= values, and the exact --max-time are not checked here. Eight units'
 * exact ExecStart and the worker units' release root are asserted in
 * tests/deploy/cron-systemd-syntax.test.js; the rest is PR review.
 * @returns {string|null}
 */
export function execProblem(directive, value, unitName) {
  if (DECLARED_COMMANDS[directive]?.has(value)) return null
  const curl = directive === 'ExecStart' ? CRON_CURL.exec(value) : null
  if (curl) {
    return curl[1] === cronUrlFor(unitName)
      ? null
      : `${directive} calls ${curl[1]}; ${unitName} may only call ${cronUrlFor(unitName)}`
  }
  const tokens = value.split(ASCII_BLANKS)
  let index
  if (tokens[0] === '/usr/bin/node') index = 1
  else if (tokens[0] === '/usr/bin/env' && tokens[1] === 'node') index = 2
  else {
    return `${directive} is not a declared command form (${tokens.slice(0, 2).join(' ')}); node runs as ${directive}=/usr/bin/node <release script>, anything else is declared in scripts/check-systemd-inventory.mjs`
  }
  const script = tokens[index] || ''
  if (!script || script.startsWith('-')) {
    return `${directive} passes node options before the script (${script || 'none'}); use ${directive}=/usr/bin/node <script>`
  }
  const segments = script.split('/')
  if (!RELEASE_SCRIPT.test(script) || segments.includes('..') || segments.includes('.')) {
    return `${directive} runs ${script} outside ${DEPLOYED_ROOT}/ (only the deployed release is kept current)`
  }
  const template = unitName.includes('@.')
  const unsafe = tokens
    .slice(index + 1)
    .find((token) => !PLAIN_ARGUMENT.test(token) && !(template && token === '%i'))
  if (unsafe) {
    return `${directive} has a non-plain argument after the script (${unsafe}); only literal arguments may follow`
  }
  return null
}

/** @returns {string[]} */
export function serviceProblems(name, source) {
  const problems = []
  const assignments = unitAssignments(source)
  const execStarts = assignments.filter((a) => a.section === '[Service]' && a.key === 'ExecStart')
  if (execStarts.length !== 1) {
    problems.push(`${name}: must have exactly one ExecStart=; got ${execStarts.length}`)
  }
  for (const { section, key, value, line } of assignments) {
    const at = `${name}:${line}`
    if (key === null) {
      problems.push(`${at}: not a key=value line`)
      continue
    }
    const allowed = SERVICE_KEYS[section]
    if (!allowed) {
      problems.push(`${at}: section ${section} is not declared for services`)
      continue
    }
    if (!allowed.has(key)) {
      problems.push(`${at}: ${section} ${key}= is not a declared key`)
      continue
    }
    if (key === 'OnFailure' && value !== ALERT_ON_FAILURE) {
      problems.push(`${at}: OnFailure=${value}; the only failure hook is ${ALERT_ON_FAILURE}`)
    } else if (EXEC_KEYS.has(key)) {
      const problem = execProblem(key, value, name)
      if (problem) problems.push(`${name}: ${problem}`)
    } else if (key === 'EnvironmentFile' && !DECLARED_ENVIRONMENT_FILES.has(value)) {
      problems.push(`${name}: EnvironmentFile=${value} is not a declared environment file`)
    } else if (key === 'Environment') {
      const assignment = ENVIRONMENT_ASSIGNMENT.exec(value)
      if (!assignment || !DECLARED_ENVIRONMENT_NAMES.has(assignment[1])) {
        problems.push(
          `${at}: Environment=${value} is not one declared NAME=value (names: ${[...DECLARED_ENVIRONMENT_NAMES].join(', ')})`
        )
      } else if (assignment[1] === 'PATH' && assignment[2] !== DECLARED_PATH) {
        problems.push(`${at}: PATH must be ${DECLARED_PATH}`)
      }
    }
  }
  return problems
}

export function checkSystemdInventory(systemdDir) {
  const entries = readdirSync(systemdDir, { withFileTypes: true })
  const problems = []
  // This controller belongs to jcv-code-dev and is outside the production
  // cron installer's explicit arrays. Validate it before classifying it;
  // arbitrary extra services still fail the unchanged production inventory.
  if (entries.some((entry) => entry.isFile() && entry.name === DEVELOPMENT_QUEUE)) {
    try {
      const unit = parseUnit(readFileSync(path.join(systemdDir, DEVELOPMENT_QUEUE), 'utf8'))
      const exact = {
        Type: 'simple',
        User: 'chenkuichen',
        Group: 'chenkuichen',
        UMask: '0077',
        ProtectSystem: 'strict',
        ProtectHome: 'read-only',
        NoNewPrivileges: 'true',
        StateDirectory: 'jcv-staging-ci-queue',
        StateDirectoryMode: '0700',
        ReadWritePaths: '/var/lib/jcv-staging-ci-queue',
        BindPaths: '/var/lib/jcv-staging-ci-queue/ssh:/home/chenkuichen/.ssh',
        Restart: 'on-failure',
        RestartSec: '15',
        PrivateTmp: 'true',
        TimeoutStopSec: '30',
        Environment: 'CLOUDSDK_CONFIG=/var/lib/jcv-staging-ci-queue/gcloud',
        ExecStart:
          '/usr/bin/python3 -I -B /opt/jcv-staging-ci-queue/current/staging-ci-queue-consumer.py --policy /etc/jcv-staging-ci-queue/policy.json --policy-sha256 DISABLED_UNTIL_REVIEWED_POLICY_SHA256',
      }
      for (const [key, expected] of Object.entries(exact)) {
        if (singleDirective(unit, 'Service', key) !== expected) {
          problems.push(
            `${DEVELOPMENT_QUEUE}: development controller ${key} must equal ${expected}`
          )
        }
      }
      if (unit.Install)
        problems.push(`${DEVELOPMENT_QUEUE}: disabled candidate must not have [Install]`)
      if (Object.keys(unit.Service || {}).some((key) => !(key in exact))) {
        problems.push(`${DEVELOPMENT_QUEUE}: extra development controller directive is forbidden`)
      }
      const unitExact = {
        After: 'network-online.target',
        Wants: 'network-online.target',
        ConditionPathExists: '/opt/jcv-staging-ci-queue/current/controller.json',
      }
      for (const [key, value] of Object.entries(unitExact)) {
        if (singleDirective(unit, 'Unit', key) !== value)
          problems.push(`${DEVELOPMENT_QUEUE}: development controller ${key} must equal ${value}`)
      }
      if (
        Object.keys(unit.Unit || {}).some((key) => !(key in unitExact) && key !== 'Description') ||
        Object.keys(unit).some((key) => !['Unit', 'Service', 'Install'].includes(key))
      ) {
        problems.push(
          `${DEVELOPMENT_QUEUE}: extra development controller section/directive is forbidden`
        )
      }
    } catch (error) {
      problems.push(`${DEVELOPMENT_QUEUE}: cannot parse (${error.message})`)
    }
  }
  const unitFiles = sorted(
    entries
      .filter(
        (entry) =>
          entry.isFile() &&
          /\.(?:service|timer)$/u.test(entry.name) &&
          entry.name !== DEVELOPMENT_QUEUE
      )
      .map((entry) => entry.name)
  )
  const timers = unitFiles.filter((name) => name.endsWith('.timer'))
  const services = unitFiles.filter((name) => name.endsWith('.service'))

  if (
    timers.length !== EXPECTED.timers ||
    services.length !== EXPECTED.services ||
    unitFiles.length !== EXPECTED.unitFiles
  ) {
    problems.push(
      `unit counts must be ${EXPECTED.timers} timers / ${EXPECTED.services} services / ${EXPECTED.unitFiles} files; got ${timers.length}/${services.length}/${unitFiles.length}`
    )
  }

  const warmerTimers = timers.filter((name) => name.startsWith('jcv-warm-finmind-dataset@'))
  const expectedWarmerTimers = WARMER_DATASETS.map(
    (dataset) => `jcv-warm-finmind-dataset@${dataset}.timer`
  )
  if (!sameSet(warmerTimers, expectedWarmerTimers)) {
    problems.push(
      `warmer timer set mismatch: expected [${describeSet(expectedWarmerTimers)}], got [${describeSet(
        warmerTimers
      )}]`
    )
  }
  if (services.filter((name) => name === WARMER_TEMPLATE).length !== 1) {
    problems.push(`warmer service template must be exactly ${WARMER_TEMPLATE}`)
  }

  const normalTimers = timers.filter((name) => !name.startsWith('jcv-warm-finmind-dataset@'))
  const expectedPairServices = normalTimers.map((name) => name.replace(/\.timer$/u, '.service'))
  const actualPairServices = services.filter(
    (name) => name !== WARMER_TEMPLATE && !SERVICE_ONLY_ALLOWLIST.includes(name)
  )
  if (!sameSet(actualPairServices, expectedPairServices)) {
    problems.push(
      `normal timer/service bases must be set-equal: timers imply [${describeSet(
        expectedPairServices
      )}], services are [${describeSet(actualPairServices)}]`
    )
  }

  const serviceOnly = services.filter(
    (name) => name !== WARMER_TEMPLATE && !expectedPairServices.includes(name)
  )
  if (!sameSet(serviceOnly, SERVICE_ONLY_ALLOWLIST)) {
    problems.push(
      `service-only allowlist must be exactly [${describeSet(
        SERVICE_ONLY_ALLOWLIST
      )}]; got [${describeSet(serviceOnly)}]`
    )
  }

  const runnerPath = path.join(systemdDir, RUNNER_SERVICE)
  let runner = null
  try {
    runner = parseUnit(readFileSync(runnerPath, 'utf8'))
  } catch (error) {
    problems.push(`${RUNNER_SERVICE}: cannot parse (${error.message})`)
  }
  if (runner) {
    const exactDirectives = [
      ['Unit', 'StartLimitIntervalSec', '43200'],
      ['Unit', 'StartLimitBurst', '6'],
      ['Unit', 'OnFailure', 'jcv-unit-failure-alert@%p.service'],
      ['Service', 'Restart', 'on-failure'],
      ['Service', 'RestartSec', '300s'],
      ['Service', 'TimeoutStartSec', '1800'],
      ['Service', 'TimeoutStopSec', '60'],
      ['Service', 'RestartPreventExitStatus', '1'],
      ['Service', 'KillMode', 'mixed'],
    ]
    for (const [section, key, expected] of exactDirectives) {
      requireExactDirective(problems, runner, section, key, expected)
    }
    if ((runner.Service?.RuntimeMaxSec || []).length > 0) {
      problems.push(`${RUNNER_SERVICE}: [Service] RuntimeMaxSec must be absent for Type=oneshot`)
    }

    const burst = Number(singleDirective(runner, 'Unit', 'StartLimitBurst'))
    const interval = durationSeconds(singleDirective(runner, 'Unit', 'StartLimitIntervalSec'))
    const timeoutStart = durationSeconds(singleDirective(runner, 'Service', 'TimeoutStartSec'))
    const timeoutStop = durationSeconds(singleDirective(runner, 'Service', 'TimeoutStopSec'))
    const restartSec = durationSeconds(singleDirective(runner, 'Service', 'RestartSec'))
    if (
      !Number.isSafeInteger(burst) ||
      burst <= 0 ||
      interval === null ||
      timeoutStart === null ||
      timeoutStop === null ||
      restartSec === null
    ) {
      problems.push('restart inequality cannot be evaluated from the runner unit durations')
    } else {
      const left = burst * (timeoutStart + timeoutStop + restartSec)
      if (!(left < interval)) {
        problems.push(
          `restart inequality failed: ${burst} * (${timeoutStart} + ${timeoutStop} + ${restartSec}) = ${left} must be < ${interval}`
        )
      }
    }
  }

  // Every service is checked against the declared keys, command forms, environment files and
  // environment names (serviceProblems), so node entry points run from the deployed release. The
  // alert template used to point at the workspace checkout, which on jcv-dev is a stale clone
  // without the script: every failure alert died with MODULE_NOT_FOUND (2026-09-30,
  // jcv-unit-failure-alert@jcv-holdings-price-index).
  for (const name of services) {
    problems.push(...serviceProblems(name, readFileSync(path.join(systemdDir, name), 'utf8')))
  }

  const alertPath = path.join(systemdDir, ALERT_TEMPLATE)
  let alert = null
  try {
    alert = parseUnit(readFileSync(alertPath, 'utf8'))
  } catch (error) {
    problems.push(`${ALERT_TEMPLATE}: cannot parse (${error.message})`)
  }
  if (alert) {
    if ((alert.Service?.Restart || []).length > 0) {
      problems.push(`${ALERT_TEMPLATE}: [Service] Restart must be absent`)
    }
    if (Object.values(alert).some((section) => (section.OnFailure || []).length > 0)) {
      problems.push(`${ALERT_TEMPLATE}: OnFailure must be absent`)
    }
  }

  return {
    ok: problems.length === 0,
    counts: { timers: timers.length, services: services.length, unitFiles: unitFiles.length },
    problems,
  }
}

function parseArgs(argv) {
  const defaultDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../deploy/systemd')
  if (argv.length === 0) return defaultDir
  if (argv.length === 2 && argv[0] === '--systemd-dir' && argv[1]) return path.resolve(argv[1])
  throw new Error('usage: node scripts/check-systemd-inventory.mjs [--systemd-dir <path>]')
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)
if (isMain) {
  try {
    const result = checkSystemdInventory(parseArgs(process.argv.slice(2)))
    if (!result.ok) {
      console.error('[check-systemd-inventory] FAIL')
      for (const problem of result.problems) console.error(`  - ${problem}`)
      process.exitCode = 1
    } else {
      console.log(
        `[check-systemd-inventory] OK — ${result.counts.timers} timers / ${result.counts.services} services / ${result.counts.unitFiles} unit files; sets, runner restart contract, and alert template verified`
      )
    }
  } catch (error) {
    console.error(`[check-systemd-inventory] FAIL — ${error.message}`)
    process.exitCode = 1
  }
}
