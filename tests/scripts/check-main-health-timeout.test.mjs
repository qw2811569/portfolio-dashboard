// @ts-check
import { execFileSync, spawnSync } from 'node:child_process'
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs'
import { join, resolve } from 'node:path'
import { describe, expect, it } from 'vitest'
import { MAIN_GATES, onlyVitestTimeouts, runGates } from '../../scripts/check-main-health.mjs'

const root = resolve(import.meta.dirname, '../..')
const timeout = (type = 'Hook') => ({ name: 'Error', message: `${type} timed out in 30ms` })
const assertion = { name: 'AssertionError', message: 'expected 1 to be 2' }
const task = (errors = [], children = [], state = 'fail') => ({ state, errors, children })
const report = (tasks, extra = {}) => ({
  schema: 'main-health-vitest/v1',
  complete: true,
  reason: 'failed',
  unhandledErrors: [],
  tasks,
  ...extra,
})
function temp(prefix) {
  mkdirSync(join(root, '.tmp'), { recursive: true })
  return mkdtempSync(join(root, '.tmp', prefix))
}

describe('structured Vitest timeout-only classification', () => {
  it.each([
    ['hook timeouts only', report([task([timeout()], [task(), task()])]), true],
    [
      'test timeouts only',
      report([task([], [task([timeout('Test')]), task([timeout('Test')])])]),
      true,
    ],
    [
      'a test timeout cannot explain a failed descendant',
      report([task([timeout('Test')], [task()])]),
      false,
    ],
    [
      'mixed assertion in another test',
      report([task([], [task([timeout()]), task([assertion])])]),
      false,
    ],
    [
      'nested afterAll second error',
      report([task([], [task([timeout(), assertion], [task()])])]),
      false,
    ],
    ['assertion only', report([task([assertion])]), false],
    [
      'assertion mentioning a timeout',
      report([task([{ ...assertion, message: 'Hook timed out in 30ms' }])]),
      false,
    ],
    [
      'timeout mention after another error',
      report([task([{ name: 'Error', message: 'boom\nHook timed out in 30ms' }])]),
      false,
    ],
    [
      'arbitrary timeout suffix',
      report([task([{ name: 'Error', message: 'Test timed out in 30ms; assertion failed' }])]),
      false,
    ],
    ['unexplained failed sibling', report([task([timeout()]), task()]), false],
    ['unhandled error', report([task([timeout()])], { unhandledErrors: [assertion] }), false],
    ['incomplete run', report([task([timeout()], [task([], [], 'run')])]), false],
    ['empty errors', report([task()]), false],
    ['empty task tree', report([]), false],
    ['missing completion', report([task([timeout()])], { complete: false }), false],
    ['cancelled run', report([task([timeout()])], { reason: 'interrupted' }), false],
    ['unknown format', {}, false],
  ])('%s', (_name, output, expected) => {
    expect(onlyVitestTimeouts(output)).toBe(expected)
  })

  it.each([
    ['pure timeout', report([task([timeout()])]), 'MAIN_HEALTH_UNVERIFIED'],
    ['timeout plus assertion', report([task([timeout(), assertion])]), 'MAIN_RED'],
    ['assertion', report([task([assertion])]), 'MAIN_RED'],
    [
      'assertion with an infrastructure keyword',
      report([task([{ ...assertion, message: 'expected ENOENT to be null' }])]),
      'MAIN_RED',
    ],
    ['truncated JSON', '{', 'MAIN_RED'],
    ['missing JSON', null, 'MAIN_RED'],
    [
      'runner watchdog',
      null,
      'MAIN_HEALTH_UNVERIFIED',
      { errorCode: 'ETIMEDOUT', signal: 'SIGTERM' },
    ],
    [
      'assertion then watchdog',
      report([task([timeout(), assertion])]),
      'MAIN_RED',
      { errorCode: 'ETIMEDOUT', signal: 'SIGTERM' },
    ],
    [
      'interrupted assertion then watchdog',
      report([task([timeout(), assertion])], { reason: 'interrupted' }),
      'MAIN_RED',
      { errorCode: 'ETIMEDOUT', signal: 'SIGTERM' },
    ],
    [
      'interrupted unhandled assertion then watchdog',
      report([task([timeout()])], { reason: 'interrupted', unhandledErrors: [assertion] }),
      'MAIN_RED',
      { errorCode: 'ETIMEDOUT', signal: 'SIGTERM' },
    ],
    [
      'incomplete assertion then watchdog',
      report([task([assertion])], { complete: false }),
      'MAIN_RED',
      { errorCode: 'ETIMEDOUT', signal: 'SIGTERM' },
    ],
  ])('runGates: %s', (_name, output, expected, processFailure = {}) => {
    const dir = temp('health-timeout-unit-')
    try {
      // A stale timeout report must never turn the missing-JSON case UNVERIFIED.
      writeFileSync(join(dir, 'vitest.json'), JSON.stringify(report([task([timeout()])])))
      const commands = []
      const runner = (bin, args) => {
        commands.push([bin, ...args])
        if (bin !== 'node_modules/.bin/vitest') return { status: 0, out: '', err: '' }
        const path = args
          .find((arg) => arg.startsWith('--outputFile='))
          .slice('--outputFile='.length)
        if (output !== null)
          writeFileSync(path, typeof output === 'string' ? output : JSON.stringify(output))
        return {
          status: 1,
          out: '',
          err:
            _name === 'assertion with an infrastructure keyword'
              ? 'expected ENOENT to be null'
              : 'Error: Hook timed out in 30ms',
          ...processFailure,
        }
      }
      const result = runGates('a'.repeat(40), dir, dir, runner)
      expect(result.ok).toBe(false)
      expect(result.kind).toBe(expected)
      expect(result.checks).toHaveLength(7)
      expect(commands.map((command) => command.slice(0, 2))).toEqual(
        MAIN_GATES.map((gate) => gate.slice(0, 2))
      )
      expect(commands.at(-1)).not.toContain('--hookTimeout')
      expect(commands.at(-1)).not.toContain('--testTimeout')
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('does not promote a non-Vitest gate that prints a timeout', () => {
    const dir = temp('health-non-vitest-')
    try {
      const result = runGates('a'.repeat(40), dir, dir, () => ({
        status: 1,
        out: 'Error: Hook timed out in 30ms',
        err: '',
      }))
      expect(result.kind).toBe('MAIN_RED')
      expect(result.checks).toHaveLength(1)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })
})

// The helper CLI, detached fixture worktree and actual Vitest run in separate
// processes. No fake Vitest executable, console matching or mocked reporter.
function cliWitness(
  mode,
  helperSource = readFileSync(join(root, 'scripts/check-main-health.mjs'), 'utf8')
) {
  const dir = temp('health-timeout-cli-')
  const repo = join(dir, 'repo')
  mkdirSync(join(repo, 'scripts'), { recursive: true })
  mkdirSync(join(repo, 'tests/scripts'), { recursive: true })
  const git = (...args) =>
    execFileSync('git', ['-c', 'user.name=fixture', '-c', 'user.email=f@invalid', ...args], {
      cwd: repo,
      encoding: 'utf8',
    }).trim()
  git('init', '-q', '-b', 'main')
  writeFileSync(join(repo, '.gitignore'), '.tmp/\nnode_modules\n')
  for (const gate of MAIN_GATES.slice(0, -1))
    writeFileSync(join(repo, gate[1]), '// fixture gate\n')
  writeFileSync(join(repo, 'scripts/check-main-health.mjs'), helperSource)
  writeFileSync(
    join(repo, 'vitest.config.mjs'),
    `export default { test: { environment: 'node', hookTimeout: 30, testTimeout: 30, maxWorkers: 1 } }\n`
  )
  const source = `import { beforeAll, afterAll, describe, it, expect } from 'vitest'
const wait = () => new Promise(resolve => setTimeout(resolve, 120))
describe('timeout witness', () => {
  ${mode !== 'test' && mode !== 'assertion' ? 'beforeAll(wait)' : ''}
  ${mode === 'mixed' ? 'afterAll(() => expect(1).toBe(2))' : ''}
  it('probe', ${mode === 'test' ? 'wait' : mode === 'assertion' ? '() => expect(1).toBe(2)' : '() => expect(true).toBe(true)'})
})\n`
  writeFileSync(join(repo, MAIN_GATES[6][2]), source)
  writeFileSync(
    join(repo, MAIN_GATES[6][3]),
    "import { it, expect } from 'vitest'; it('control', () => expect(true).toBe(true))\n"
  )
  git('add', '.')
  git('commit', '-qm', 'synthetic witness input')
  const sha = git('rev-parse', 'HEAD')
  mkdirSync(join(repo, '.tmp/tools'), { recursive: true })
  writeFileSync(join(repo, '.tmp/tools/static-slot.sh'), '#!/bin/bash\nexec "$@"\n')
  const shared = join(`${repo}.worktrees`, '_shared-deps-main')
  mkdirSync(shared, { recursive: true })
  symlinkSync(join(root, 'node_modules'), join(shared, 'node_modules'))
  const child = spawnSync(
    process.execPath,
    [join(repo, 'scripts/check-main-health.mjs'), '--base-sha', sha],
    {
      cwd: repo,
      encoding: 'utf8',
      timeout: 30_000,
      env: { ...process.env, MAIN_HEALTH_NOTICE_DIR: join(dir, 'notices') },
    }
  )
  const receipt = JSON.parse(child.stdout.trim())
  return { dir, repo, sha, child, receipt }
}

describe('real check-main-health CLI timeout witness', () => {
  it.each([
    ['hook', 'MAIN_HEALTH_UNVERIFIED'],
    ['test', 'MAIN_HEALTH_UNVERIFIED'],
    ['mixed', 'MAIN_RED'],
    ['assertion', 'MAIN_RED'],
  ])(
    '%s -> %s',
    (mode, kind) => {
      const f = cliWitness(mode)
      try {
        expect(f.child.status).toBe(1)
        expect(f.receipt.kind).toBe(kind)
        expect(f.receipt.mainSha).toBe(f.sha)
        expect(JSON.parse(readFileSync(f.receipt.receiptPath, 'utf8')).kind).toBe(kind)
        expect(f.receipt.checks).toHaveLength(7)
        expect(existsSync(f.receipt.worktree)).toBe(false)
        const data = JSON.parse(readFileSync(f.receipt.checks[6].reportPath, 'utf8'))
        expect(data.complete).toBe(true)
        if (kind === 'MAIN_HEALTH_UNVERIFIED')
          expect(f.receipt.failureClass).toBe('vitest-timeout-only')
      } finally {
        rmSync(f.dir, { recursive: true, force: true })
      }
    },
    30_000
  )
})
