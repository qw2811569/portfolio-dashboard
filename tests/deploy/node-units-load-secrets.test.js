/**
 * Every node service that sends ops alerts loads the ops secrets file as its last EnvironmentFile,
 * so neither a missing file line nor a later `.env.local` can hide the token.
 *
 * notify-alert only reads GITHUB_TOKEN. On jcv-dev the token lives in /etc/agent-bridge/secrets.env
 * (root 600) and deliberately not in `.env.local`, which the API server also reads. Three units
 * sent alerts without loading it — the failure-alert template, deep-scan and server-health — so
 * every alert they raised was `skipped:missing_github_token`.
 *
 * Which services alert is a declaration, not an analysis: every static JS reachability scan Codex
 * reviewed had an executable false green, so each node service is classified by hand in ALERTING
 * or NOT_ALERTING, and an unclassified node service fails. NOT_ALERTING is a reviewed claim about
 * one entry script, so it is pinned to that script's path: a unit that starts running anything else
 * must be reclassified. The gate guarantees unit commands and environment files only — it does not
 * re-read that script or what it imports. If a NOT_ALERTING entry (or anything it imports) starts
 * sending alerts, the same PR must move it to ALERTING; that is PR review, not an automatic closure
 * (Codex R10: same path, new `import { notifyAlert }` passes both checkers). NOT_ALERTING is not required to load the file and is not forbidden from it (both load
 * it today; separating the token from them is a follow-up). "Runs node" uses the inventory's systemd line model (`unitAssignments`), so
 * `ExecStart = …` and node in ExecStartPre/ExecStartPost count too; other node spellings are refused
 * by scripts/check-systemd-inventory.mjs.
 *
 * Curl-driven units (collect-close and friends) run their alerting code inside the API server, not
 * in the unit, and are out of scope on purpose.
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterEach, describe, expect, it } from 'vitest'
import { unitAssignments } from '../../scripts/check-systemd-inventory.mjs'

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..')
const SECRETS_FILE = '-/etc/agent-bridge/secrets.env'
const NODE_COMMAND = /^(?:\/usr\/bin\/node|\/usr\/bin\/env[ \t]+node)[ \t]/u

/**
 * services with a GitHub alert path: the notify-alert importers (Codex secrets-units R2 inventory),
 * plus podcast, whose scripts/lib/podcast-cron-notify.mjs opens issues through `gh` (Codex R8)
 */
const ALERTING = Object.freeze([
  'jcv-benchmark-lane-verify.service',
  'jcv-chips-correctness-gate.service',
  'jcv-daily-snapshot.service',
  'jcv-deep-scan.service',
  'jcv-holdings-price-index.service',
  'jcv-podcast-snapshot.service',
  'jcv-server-health.service',
  'jcv-unit-failure-alert@.service',
])
/** node services with no GitHub alert path, each pinned to the entry script that claim is about */
const NOT_ALERTING = Object.freeze({
  'jcv-collect-corporate-action-preannouncements.service':
    '/var/www/app/current/scripts/collect-corporate-action-preannouncements.mjs',
  'jcv-morning-note.service':
    '/var/www/app/current/agent-bridge-standalone/workers/morning-note-worker.mjs',
})

/** the script a node command runs: `/usr/bin/node X` and `/usr/bin/env node X` both give X */
function nodeScript(command) {
  const tokens = command.split(/[ \t]+/u)
  return (tokens[0] === '/usr/bin/env' ? tokens[2] : tokens[1]) ?? ''
}

/** @returns {string[]} */
function secretsProblems(systemdDir, alerting = ALERTING, notAlerting = NOT_ALERTING) {
  const problems = []
  const nodeServices = new Set()
  for (const name of fs
    .readdirSync(systemdDir)
    .filter((n) => n.endsWith('.service'))
    .sort()) {
    const assignments = unitAssignments(fs.readFileSync(path.join(systemdDir, name), 'utf8'))
    const nodeCommands = assignments.filter(
      (a) => a.section === '[Service]' && /^Exec/u.test(a.key ?? '') && NODE_COMMAND.test(a.value)
    )
    if (nodeCommands.length === 0) continue
    nodeServices.add(name)
    if (alerting.includes(name)) {
      const files = assignments.filter((a) => a.key === 'EnvironmentFile').map((a) => a.value)
      if (files.at(-1) !== SECRETS_FILE) {
        problems.push(`${name}: sends alerts, so its last EnvironmentFile must be ${SECRETS_FILE}`)
      }
    } else if (Object.hasOwn(notAlerting, name)) {
      const scripts = nodeCommands.map((a) => nodeScript(a.value))
      if (scripts.some((script) => script !== notAlerting[name])) {
        problems.push(
          `${name}: NOT_ALERTING was declared for ${notAlerting[name]}; it now runs ${scripts.join(', ')} — reclassify`
        )
      }
    } else {
      problems.push(`${name}: runs node but is in neither ALERTING nor NOT_ALERTING`)
    }
  }
  for (const name of [...alerting, ...Object.keys(notAlerting)]) {
    if (!nodeServices.has(name)) problems.push(`${name}: classified but is not a node service here`)
  }
  return problems
}

describe('alerting node services load the ops secrets file last', () => {
  it('every node service is classified, and every alerting one loads secrets.env last', () => {
    expect(secretsProblems(path.join(repoRoot, 'deploy/systemd'))).toEqual([])
  })

  describe('negative controls on a copy of deploy/systemd (Codex R8)', () => {
    let copy = ''
    afterEach(() => {
      if (copy) fs.rmSync(copy, { recursive: true, force: true })
      copy = ''
    })

    function mutated(unit, transform) {
      copy = fs.mkdtempSync(path.join(os.tmpdir(), 'node-units-secrets-copy-'))
      const source = path.join(repoRoot, 'deploy/systemd')
      for (const name of fs.readdirSync(source)) {
        if (/\.(?:service|timer)$/u.test(name))
          fs.copyFileSync(path.join(source, name), path.join(copy, name))
      }
      const before = fs.readFileSync(path.join(copy, unit), 'utf8')
      const after = transform(before)
      expect(after, `${unit} mutation must change bytes`).not.toBe(before)
      fs.writeFileSync(path.join(copy, unit), after)
      return secretsProblems(copy)
    }

    it('podcast without secrets.env is red (it opens GitHub issues through gh)', () => {
      expect(
        mutated('jcv-podcast-snapshot.service', (s) =>
          s.replace('EnvironmentFile=-/etc/agent-bridge/secrets.env\n', '')
        )
      ).toEqual([
        `jcv-podcast-snapshot.service: sends alerts, so its last EnvironmentFile must be ${SECRETS_FILE}`,
      ])
    })

    it('morning-note switched to another entry is red even with secrets.env removed', () => {
      expect(
        mutated('jcv-morning-note.service', (s) =>
          s
            .replace(
              'agent-bridge-standalone/workers/morning-note-worker.mjs',
              'scripts/deep-scan.mjs'
            )
            .replace('EnvironmentFile=-/etc/agent-bridge/secrets.env\n', '')
        )
      ).toEqual([
        'jcv-morning-note.service: NOT_ALERTING was declared for /var/www/app/current/agent-bridge-standalone/workers/morning-note-worker.mjs; it now runs /var/www/app/current/scripts/deep-scan.mjs — reclassify',
      ])
    })
  })

  describe('negative controls on a fixture directory', () => {
    let dir = ''
    afterEach(() => {
      if (dir) fs.rmSync(dir, { recursive: true, force: true })
      dir = ''
    })

    const ENV_LOCAL = 'EnvironmentFile=/home/chenkuichen/app/portfolio-dashboard/.env.local'
    const NODE = '/usr/bin/node /var/www/app/current/scripts/x.mjs'

    function check(lines, alerting = [], notAlerting = {}) {
      dir = fs.mkdtempSync(path.join(os.tmpdir(), 'node-units-secrets-'))
      fs.writeFileSync(
        path.join(dir, 'jcv-fixture.service'),
        ['[Service]', ...lines, ''].join('\n')
      )
      return secretsProblems(dir, alerting, notAlerting)
    }

    it.each([
      ['ExecStart=', [ENV_LOCAL, `ExecStart=${NODE}`]],
      ['ExecStart = (Codex R6 A)', [ENV_LOCAL, `ExecStart = ${NODE}`]],
      [
        '/usr/bin/env node',
        [ENV_LOCAL, 'ExecStart=/usr/bin/env node /var/www/app/current/scripts/x.mjs'],
      ],
      [
        'node in ExecStartPre of a curl unit (Codex R6 B)',
        [
          ENV_LOCAL,
          `ExecStartPre=${NODE}`,
          'ExecStart=/usr/bin/curl -fsS http://127.0.0.1:3000/healthz',
        ],
      ],
    ])('an unclassified node service is red: %s', (_label, lines) => {
      expect(check(lines)).toEqual([
        'jcv-fixture.service: runs node but is in neither ALERTING nor NOT_ALERTING',
      ])
    })

    it('an alerting service without secrets.env is red', () => {
      expect(check([ENV_LOCAL, `ExecStart=${NODE}`], ['jcv-fixture.service'])).toEqual([
        `jcv-fixture.service: sends alerts, so its last EnvironmentFile must be ${SECRETS_FILE}`,
      ])
    })

    it('an .env.local loaded after secrets.env is red (Codex R6 order case)', () => {
      const lines = [ENV_LOCAL, `EnvironmentFile=${SECRETS_FILE}`, ENV_LOCAL, `ExecStart=${NODE}`]
      expect(check(lines, ['jcv-fixture.service'])).toEqual([
        `jcv-fixture.service: sends alerts, so its last EnvironmentFile must be ${SECRETS_FILE}`,
      ])
    })

    it('a not-alerting node service may go without secrets.env', () => {
      expect(
        check([ENV_LOCAL, `ExecStart=${NODE}`], [], {
          'jcv-fixture.service': '/var/www/app/current/scripts/x.mjs',
        })
      ).toEqual([])
    })

    it('a not-alerting service that now runs a different entry is red (Codex R8 entry pin)', () => {
      expect(
        check([ENV_LOCAL, `ExecStart=${NODE}`], [], {
          'jcv-fixture.service': '/var/www/app/current/scripts/y.mjs',
        })
      ).toEqual([
        'jcv-fixture.service: NOT_ALERTING was declared for /var/www/app/current/scripts/y.mjs; it now runs /var/www/app/current/scripts/x.mjs — reclassify',
      ])
    })

    it('a classification for a service that is not a node service here is red', () => {
      expect(
        check(
          ['ExecStart=/usr/bin/curl -fsS http://127.0.0.1:3000/healthz'],
          ['jcv-fixture.service']
        )
      ).toEqual(['jcv-fixture.service: classified but is not a node service here'])
    })
  })
})
