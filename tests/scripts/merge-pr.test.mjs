import { executeQueue, parseArgs as parseQueueArgs } from '../../scripts/merge-queue.mjs'
import { spawn, spawnSync } from 'node:child_process'
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import {
  DEFAULT_WAIT_MINUTES,
  evaluateRequiredCheckInventory,
  MERGE_STATE_REREADS,
  mergeRequiredChecks,
  parseWaitMinutes,
} from '../../scripts/merge-pr.mjs'

import { LaneStore, laneHash } from '../../scripts/lib/global-path-lane.mjs'
import { legacyMergeToolsRoot } from './helpers/legacy-merge-tools.mjs'

const ROOT = process.cwd()
const NATIVE_GIT = spawnSync('sh', ['-c', 'command -v git'], { encoding: 'utf8' }).stdout.trim()
const legacyRoot = legacyMergeToolsRoot()
afterAll(() => rmSync(legacyRoot, { recursive: true, force: true }))
const SCRIPT = resolve(legacyRoot, 'scripts/merge-pr.mjs')
const HEAD = 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa'
const BASE = 'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb'
const EXPECTED_APP_ID = 15368
const DEFAULT_REPOSITORY = 'qw2811569/portfolio-dashboard'
const CUSTOM_REPOSITORY = 'qw2811569/jcv-self-media'
const fixtureRoots = []

/** GraphQL connections carry `pageInfo` (#1139 C‴): the projection refuses a policy with a next page. */
const LAST_PAGE = Object.freeze({ hasNextPage: false })

/** A ruleset query that was read completely and declares no required check (jcv-self-media's shape). */
function emptyRuleset() {
  return { data: { repository: { rulesets: { pageInfo: LAST_PAGE, nodes: [] } } } }
}

function requiredRuleset(integrationId = EXPECTED_APP_ID, context = 'verify-local') {
  return {
    data: {
      repository: {
        rulesets: {
          pageInfo: LAST_PAGE,
          nodes: [
            {
              enforcement: 'ACTIVE',
              rules: {
                pageInfo: LAST_PAGE,
                nodes: [
                  {
                    parameters: {
                      __typename: 'RequiredStatusChecksParameters',
                      requiredStatusChecks: [{ context, integrationId }],
                    },
                  },
                ],
              },
            },
          ],
        },
      },
    },
  }
}

function successfulCheck(overrides = {}) {
  return {
    id: 101,
    name: 'verify-local',
    status: 'completed',
    conclusion: 'success',
    started_at: '2026-07-29T01:00:00Z',
    completed_at: '2026-07-29T01:05:00Z',
    app: { id: EXPECTED_APP_ID, slug: 'github-actions' },
    ...overrides,
  }
}

/**
 * `pr-scope` 的成功 check-run。它不在 ruleset 裡（GitHub 的方案擋住我們改 ruleset），
 * 是 `merge-pr.mjs` 的 LOCAL_REQUIRED_CHECKS 自己加上去的下限——所以每個
 * 「應該要能合」的 fixture 都得提供它，否則合不了的原因會是這個而不是測試想測的那件事。
 */
function scopeCheck(overrides = {}) {
  return successfulCheck({ id: 901, name: 'pr-scope', ...overrides })
}

function defaultFixture(overrides = {}) {
  const defaultGit = {
    ancestor: true,
    baseHead: BASE,
    behind: '0',
    originUrl: `git@github.com:${DEFAULT_REPOSITORY}.git`,
  }
  return {
    view: {
      headRefOid: HEAD,
      baseRefOid: BASE,
      baseRefName: 'main',
      headRefName: 'fixture-head',
      state: 'OPEN',
      mergeable: 'MERGEABLE',
      mergeStateStatus: 'CLEAN',
    },
    rulesets: requiredRuleset(),
    checkRuns: { check_runs: [successfulCheck(), scopeCheck()] },
    combinedStatus: { state: 'success', statuses: [] },
    mergeCommit: 'cccccccccccccccccccccccccccccccccccccccc',
    ...overrides,
    git: { ...defaultGit, ...(overrides.git || {}) },
  }
}

function fakeGhSource() {
  return `#!/usr/bin/env node
import { appendFileSync, existsSync, readFileSync, writeFileSync } from 'node:fs'

const fixture = JSON.parse(readFileSync(process.env.MERGE_PR_FIXTURE, 'utf8'))
const args = process.argv.slice(2)
appendFileSync(process.env.MERGE_PR_CALLS, JSON.stringify(args) + '\\n')

function reply(value) {
  process.stdout.write(typeof value === 'string' ? value : JSON.stringify(value))
}

// GitHub's list endpoints always send total_count. Legacy fixtures that do not care get the consistent value; a
// test about completeness states it explicitly through fixture.routes (#1139 R27).
function counted(value, listKey) {
  if (value && typeof value === 'object' && !Array.isArray(value) && Array.isArray(value[listKey]) && !('total_count' in value))
    return { ...value, total_count: value[listKey].length }
  return value
}

// #1139: \`fixture.routes[key]\` is a per-route sequence of answers; call k gets entry k (the last one
// repeats). An entry is { exit, stderr, json | raw | repeat, marker, sleepMs }: \`raw\` is written as
// the exact bytes (so duplicate keys and number lexemes survive), \`marker\` records that the merge
// happened, \`sleepMs\` blocks after that (a merge whose response is lost). It ends naturally
// (exitCode) instead of process.exit so a large stdout is fully flushed.
function routeKey() {
  if (args[0] === 'api' && args[1] === 'graphql') return 'graphql'
  if (args[0] === 'api' && String(args[1]).includes('/check-runs')) return 'check-runs'
  if (args[0] === 'api' && String(args[1]).split('?')[0].endsWith('/status')) return 'status'
  if (args[0] === 'pr' && args[1] === 'view') return 'pr view ' + String(args[args.indexOf('--json') + 1] || '')
  if (args[0] === 'pr' && args[1] === 'merge') return 'pr merge'
  return null
}
const key = routeKey()
if (key === 'pr view headRefOid,body,state,baseRefName' && args[2] === '999' && !fixture.routes?.[key + ' #999']) { reply({headRefOid:fixture.view.headRefOid,body:'candidate',state:'OPEN',baseRefName:'main'}); process.exit(0) }
const route = key !== null && fixture.routes ? (fixture.routes[key + ' #' + args[2]] ?? fixture.routes[key]) : undefined

if (Array.isArray(route)) {
  const log = process.env.MERGE_PR_CALLS + '.routes'
  appendFileSync(log, key + '\\n')
  const seen = readFileSync(log, 'utf8').split('\\n').filter((line) => line === key).length
  const step = route[Math.min(seen - 1, route.length - 1)]
  if (step.marker) writeFileSync(process.env.MERGE_PR_MERGED, 'merged\\n')
  if (step.stderr) process.stderr.write(step.stderr + '\\n')
  if (step.raw !== undefined) process.stdout.write(step.raw)
  else if (step.json !== undefined) process.stdout.write(JSON.stringify(step.json))
  else if (step.repeat) process.stdout.write('x'.repeat(step.repeat))
  if (step.sleepMs) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, step.sleepMs)
  process.exitCode = step.exit ?? 0
} else {

if (args[0] === 'api' && args[1] === 'user') { reply({login:'fixture-owner'}); process.exit(0) }
if (args[0] === 'api' && args[1].endsWith('/git/ref/heads/main')) { reply({object:{sha:fixture.git.baseHead}}); process.exit(0) }
if (args[0] === 'api' && args[1] === 'graphql') {
  if (fixture.rulesetError) {
    process.stderr.write(String(fixture.rulesetError) + '\\n')
    process.exit(1)
  }
  reply(fixture.rulesets)
  process.exit(0)
}

if (args[0] === 'api' && String(args[1]).includes('/check-runs')) {
  // checkRunsSequence lets a test model "in progress, then done": each call consumes the next
  // entry and the last one repeats. Without it a poll loop can only ever see one state.
  if (Array.isArray(fixture.checkRunsSequence)) {
    const seen = readFileSync(process.env.MERGE_PR_CALLS, 'utf8')
      .split('\\n')
      .filter((line) => line.includes('/check-runs')).length
    const idx = Math.min(seen - 1, fixture.checkRunsSequence.length - 1)
    reply(counted(fixture.checkRunsSequence[Math.max(idx, 0)], 'check_runs'))
    process.exit(0)
  }
  reply(counted(fixture.checkRuns, 'check_runs'))
  process.exit(0)
}

if (args[0] === 'api' && String(args[1]).split('?')[0].endsWith('/status')) {
  reply(counted(fixture.combinedStatus, 'statuses'))
  process.exit(0)
}

if (args[0] === 'pr' && args[1] === 'view') {
  const fields = String(args[args.indexOf('--json') + 1] || '')
  if (fields.includes('mergeCommit')) {
    const merged = existsSync(process.env.MERGE_PR_MERGED)
    reply(
      merged
        ? { state: 'MERGED', mergeCommit: { oid: fixture.mergeCommit } }
        : { state: 'OPEN', mergeCommit: null }
    )
  } else if (fields.trim() === 'headRefOid,mergeStateStatus') {
    // 判定前的重讀。mergeStateSequence 每讀一次往下走一格、最後一格重複；mergeStateHead 模擬 head 變了
    if (fixture.mergeStateGhFails) {
      process.stderr.write('fixture: gh pr view failed\\n')
      process.exit(1)
    }
    const sequence = Array.isArray(fixture.mergeStateSequence)
      ? fixture.mergeStateSequence
      : [fixture.view.mergeStateStatus]
    const seen = readFileSync(process.env.MERGE_PR_CALLS, 'utf8')
      .split('\\n')
      .filter((line) => line.includes('headRefOid,mergeStateStatus')).length
    const fresh = {
      headRefOid: fixture.mergeStateHead || fixture.view.headRefOid,
      mergeStateStatus: sequence[Math.min(Math.max(seen - 1, 0), sequence.length - 1)],
    }
    if (fixture.mergeStateShape?.omit) delete fresh.mergeStateStatus
    else if (fixture.mergeStateShape && 'value' in fixture.mergeStateShape) {
      fresh.mergeStateStatus = fixture.mergeStateShape.value
    }
    reply(fresh)
  } else if (
    ['headRefOid', 'headRefOid,baseRefOid'].includes(fields.trim()) &&
    (Array.isArray(fixture.headSequence) || Array.isArray(fixture.baseSequence))
  ) {
    const seen = readFileSync(process.env.MERGE_PR_CALLS, 'utf8')
      .split('\\n')
      .filter((line) => line.includes('headRefOid') && !line.includes('mergeCommit')).length
    const headSequence = fixture.headSequence || [fixture.view.headRefOid]
    const baseSequence = fixture.baseSequence || [fixture.view.baseRefOid]
    const headIdx = Math.min(seen - 1, headSequence.length - 1)
    const baseIdx = Math.min(seen - 1, baseSequence.length - 1)
    reply({
      headRefOid: headSequence[Math.max(headIdx, 0)],
      baseRefOid: baseSequence[Math.max(baseIdx, 0)],
    })
  } else {
    reply(fixture.view)
  }
  process.exit(0)
}

if (args[0] === 'pr' && args[1] === 'merge') {
  const matchIndex = args.indexOf('--match-head-commit')
  const guardedHead = matchIndex >= 0 ? args[matchIndex + 1] : null
  if (fixture.headChanged && guardedHead === fixture.view.headRefOid) {
    process.stderr.write('fixture: head commit no longer matches the checked SHA\\n')
    process.exit(1)
  }
  writeFileSync(process.env.MERGE_PR_MERGED, 'merged\\n')
  reply('fixture: merge accepted')
  process.exit(0)
}

process.stderr.write('unexpected fake gh call: ' + JSON.stringify(args) + '\\n')
process.exit(97)
}
`
}

function fakeGitSource() {
  return `#!/usr/bin/env node
import { appendFileSync, readFileSync } from 'node:fs'
import { spawnSync } from 'node:child_process'
import { join } from 'node:path'

const fixture = JSON.parse(readFileSync(process.env.MERGE_PR_FIXTURE, 'utf8'))
const args = process.argv.slice(2)
appendFileSync(process.env.MERGE_PR_GIT_CALLS, JSON.stringify(args) + '\\n')

function sequenceValue(name, fallback) {
  const sequence = fixture.git[name]
  if (!Array.isArray(sequence)) return fallback
  const command = args[0]
  const seen = readFileSync(process.env.MERGE_PR_GIT_CALLS, 'utf8')
    .split('\\n')
    .filter((line) => line.includes('"' + command + '"') && (name !== 'baseHeadSequence' || line.includes('"origin/main"'))).length
  return sequence[Math.min(Math.max(seen - 1, 0), sequence.length - 1)]
}

if (args[0] === 'fetch') process.exit(fixture.git.fetchFails ? 1 : 0)
if (args[0] === 'rev-parse' && args[1] === '--show-toplevel') { process.stdout.write(process.env.MERGE_PR_TOOL_ROOT); process.exit(0) }
if (args[0] === 'show') {
  const [commit, path] = args[1].split(':')
  if (commit !== fixture.git.baseHead && !fixture.git.baseHeadSequence?.includes(commit)) { process.stderr.write('wrong main SHA in tool identity'); process.exit(98) }
  process.stdout.write(fixture.git.toolMainBytes?.[path] ?? (fixture.git.toolDriftPath === path ? 'old main tool' : readFileSync(join(process.env.MERGE_PR_TOOL_ROOT, path), 'utf8')))
  process.exit(0)
}
if (args[0] === 'remote' && args[1] === 'get-url' && args[2] === 'origin') {
  process.stdout.write(String(fixture.git.originUrl) + '\\n')
  process.exit(0)
}
if (fixture.git.realGraphRoot && ((args[0] === 'merge-base' && args.includes('--all')) || args[0] === 'diff-tree' || (args[0] === 'rev-list' && !args.includes('--count')))) {
  const r = spawnSync(${JSON.stringify(NATIVE_GIT)}, args, {cwd:fixture.git.realGraphRoot,encoding:'utf8',timeout:10000})
  process.stdout.write(r.stdout || '');process.stderr.write(r.stderr || '');process.exit(r.status ?? 98)
}
if (args[0] === 'merge-base') {
  if(args.includes('--all')) {
    if (args[2] !== fixture.view.headRefOid || !(args[3] === fixture.git.baseHead || fixture.git.baseHeadSequence?.includes(args[3]))) {
      process.stderr.write('wrong proof head/main argument order'); process.exit(98)
    }
    process.stdout.write((fixture.git.mergeBases || ['c'.repeat(40)]).join('\\n')+'\\n');process.exit(0)
  }
  if(args[2]===args[3]) process.exit(0)
  if(fixture.git.ancestorPairs)process.exit(fixture.git.ancestorPairs.includes(args[2]+':'+args[3])?0:1)
  process.exit(sequenceValue('ancestorSequence', fixture.git.ancestor) ? 0 : 1)
}
if (args[0] === 'rev-list') {
  if(!args.includes('--count')) {process.stdout.write((fixture.git.mainCommitsByRange?.[args[1]] || 'd'.repeat(40))+'\\n');process.exit(0)}
  if(args.includes('--first-parent') && fixture.git.unverifiedCount !== undefined) { process.stdout.write(String(fixture.git.unverifiedCount));process.exit(0) }
  const range=args.at(-1).split('..'); if(range.length===2&&range[0]===range[1]) {process.stdout.write('0\\n');process.exit(0)}
  process.stdout.write(String(sequenceValue('behindSequence', fixture.git.behind ?? '?')) + '\\n')
  process.exit(0)
}
if (args[0] === 'diff' || args[0] === 'diff-tree') {
  const prSide = args[0] === 'diff' || args.includes(fixture.view.headRefOid)
  if (prSide && args.at(-2) !== fixture.view.headRefOid) {process.stderr.write('wrong PR diff head');process.exit(98)}
  const paths=prSide?(fixture.git.prPaths||['src/a.js']):(fixture.git.mainPathsByCommit?.[args.at(-2)] || fixture.git.mainPaths||['src/b.js'])
  process.stdout.write(paths.join(String.fromCharCode(0))+String.fromCharCode(0));process.exit(0)
}
if (args[0] === 'rev-parse') {
  process.stdout.write(String(sequenceValue('baseHeadSequence', fixture.git.baseHead)) + '\\n')
  process.exit(0)
}

process.stderr.write('unexpected fake git call: ' + JSON.stringify(args) + '\\n')
process.exit(98)
`
}

function runFixture(overrides = {}, args = ['--pr', '999', '--check-only'], env = {}) {
  const fixture = defaultFixture(overrides)
  const directory = mkdtempSync(join(tmpdir(), 'merge-pr-test-'))
  fixtureRoots.push(directory)

  const fixturePath = join(directory, 'fixture.json')
  const callsPath = join(directory, 'gh-calls.jsonl')
  const gitCallsPath = join(directory, 'git-calls.jsonl')
  const mergedPath = join(directory, 'merged')
  const ghPath = join(directory, 'fake-gh.mjs')
  const gitPath = join(directory, 'git')

  writeFileSync(fixturePath, JSON.stringify(fixture))
  writeFileSync(callsPath, '')
  writeFileSync(gitCallsPath, '')
  writeFileSync(ghPath, fakeGhSource())
  writeFileSync(gitPath, fakeGitSource())
  chmodSync(ghPath, 0o755)
  chmodSync(gitPath, 0o755)

  const result = spawnSync(process.execPath, [SCRIPT, ...args], {
    cwd: ROOT,
    timeout: 60000,
    encoding: 'utf8',
    env: {
      ...process.env,
      // This child loads a private cloned toolroot, not the Vitest parent live journal.
      VITEST: undefined,
      GH_BIN: ghPath,
      GIT_BIN: gitPath,
      PATH: `${directory}:${process.env.PATH}`,
      MERGE_PR_TOOL_ROOT: legacyRoot,
      MERGE_PR_FIXTURE: fixturePath,
      MERGE_PR_CALLS: callsPath,
      MERGE_PR_GIT_CALLS: gitCallsPath,
      MERGE_PR_MERGED: mergedPath,
      // The poll interval is the one thing these fixtures cannot fake away, so the harness
      // pins it. Leaving it to the caller means the suite only passes for whoever remembers
      // to export it — a test whose result depends on undocumented ambient state is not a
      // test. Production keeps the 30s default; nothing here changes it.
      MERGE_PR_WAIT_SLEEP_SECONDS: '0',
      MERGE_PR_MERGE_STATE_SLEEP_SECONDS: '0',
      // #1139: read retries and the post-merge read-back pauses are wall-clock too.
      MERGE_PR_READ_RETRY_SLEEP_SECONDS: '0',
      MERGE_PR_AFTER_MERGE_SLEEP_SECONDS: '0',
      ...env,
    },
  })

  const calls = readFileSync(callsPath, 'utf8')
    .split('\n')
    .filter(Boolean)
    .map((line) => JSON.parse(line))
  const gitCalls = readFileSync(gitCallsPath, 'utf8')
    .split('\n')
    .filter(Boolean)
    .map((line) => JSON.parse(line))

  return {
    status: result.status,
    output: `${result.stdout}${result.stderr}`,
    stdout: result.stdout,
    stderr: result.stderr,
    calls,
    gitCalls,
    merged: existsSync(mergedPath),
  }
}

afterEach(() => {
  while (fixtureRoots.length) {
    rmSync(fixtureRoots.pop(), { recursive: true, force: true })
  }
})

async function stopFixtureLease(child) {
  if (!child?.pid || child.exitCode !== null || child.signalCode !== null) return
  const exited = new Promise((done) => child.once('exit', done))
  try {
    process.kill(-child.pid, 'SIGTERM')
  } catch (error) {
    if (error.code !== 'ESRCH') throw error
  }
  let timer
  try {
    await Promise.race([
      exited,
      new Promise((done) => {
        timer = setTimeout(done, 1000)
      }),
    ])
    if (child.exitCode === null && child.signalCode === null) {
      process.kill(-child.pid, 'SIGKILL')
      await waitForFixtureState(
        () => child.exitCode !== null || child.signalCode !== null,
        () => `fixture lease cleanup timed out: pid=${child.pid}`
      )
    }
  } finally {
    clearTimeout(timer)
  }
}

async function waitForFixtureState(predicate, diagnostic, timeoutMs = 5000) {
  const deadline = performance.now() + timeoutMs
  while (!predicate()) {
    if (performance.now() >= deadline) throw new Error(diagnostic())
    await new Promise((done) => setTimeout(done, 10))
  }
}

// Only the command inside flock can publish readiness. A probe cannot impersonate
// the holder, and blocking acquisition cannot lose to a transient competing probe.
async function startFixtureLease(lockPath, options = {}) {
  const ready = lockPath + '.ready-' + fixtureLeaseSequence++
  const command = options.command || [
    process.execPath,
    '-e',
    `require('node:fs').writeFileSync(process.env.FIXTURE_LEASE_READY, 'ready'); setTimeout(() => {}, ${options.holdMs || 120000})`,
  ]
  const child = spawn('flock', ['--exclusive', lockPath, ...command], {
    detached: true,
    stdio: 'ignore',
    env: { ...process.env, FIXTURE_LEASE_READY: ready },
  })
  let spawnError
  child.on('error', (error) => {
    spawnError = error
  })
  const diagnostic = () =>
    `fixture lease startup failed: pid=${child.pid} exit=${child.exitCode} signal=${child.signalCode} ready=${existsSync(ready)} error=${spawnError?.message || 'none'}`
  try {
    options.onSpawn?.(child)
    await waitForFixtureState(
      () => {
        if (spawnError || child.exitCode !== null || child.signalCode !== null)
          throw new Error(diagnostic())
        return existsSync(ready)
      },
      () => `fixture lease readiness timeout: ${diagnostic()}`,
      options.timeoutMs
    )
    process.kill(child.pid, 0)
    const lease = spawnSync('flock', ['--nonblock', lockPath, 'true'], { timeout: 5000 })
    expect(lease.status, diagnostic()).toBe(1)
    return child
  } catch (error) {
    await stopFixtureLease(child)
    throw error
  } finally {
    rmSync(ready, { force: true })
  }
}
let fixtureLeaseSequence = 0

async function startContendedFixtureLease(lockPath, options = {}) {
  const contender = await startFixtureLease(lockPath)
  let watcher, pending, waitEvidence, lastWchan
  try {
    pending = startFixtureLease(lockPath, {
      ...options,
      onSpawn: (child) => {
        watcher = child
        options.onSpawn?.(child)
      },
    })
    pending.catch(() => {}) // Awaiting it below still propagates the original failure.
    // Observe the kernel lock wait instead of releasing after an arbitrary sleep.
    await waitForFixtureState(
      () => {
        if (watcher.exitCode !== null || watcher.signalCode !== null)
          throw new Error(`primary exited before lock: ${watcher.exitCode}/${watcher.signalCode}`)
        try {
          lastWchan = readFileSync(`/proc/${watcher.pid}/wchan`, 'utf8').trim()
        } catch (error) {
          if (error.code !== 'ENOENT') throw error
          lastWchan = 'process-missing'
        }
        if (!['locks_lock_inode_wait', 'flock_lock_inode_wait'].includes(lastWchan)) return false
        waitEvidence = { primaryPid: watcher.pid, contenderPid: contender.pid, wchan: lastWchan }
        return true
      },
      () => `primary did not wait on the competing lease: pid=${watcher.pid} wchan=${lastWchan}`
    )
    await stopFixtureLease(contender)
    return { watcher: await pending, waitEvidence }
  } catch (error) {
    await stopFixtureLease(contender)
    await pending?.catch(() => {})
    await stopFixtureLease(watcher)
    throw error
  }
}

async function activeFixture(overrides = {}, args = ['--pr', '999'], safety = {}) {
  const directory = mkdtempSync(join(tmpdir(), 'active-merge-'))
  fixtureRoots.push(directory)
  const state = safety.canonical
      ? join(legacyRoot, '.git/jcv-main-safety.json')
      : join(directory, 'safety.json'),
    config = join(legacyRoot, 'config/optimistic-merge-policy.json')
  let watcher, holder, waitEvidence
  try {
    mkdirSync(join(legacyRoot, 'config'), { recursive: true })
    writeFileSync(
      config,
      JSON.stringify({
        schema: 'optimistic-merge-policy/v1',
        scope: DEFAULT_REPOSITORY + ':main',
        maxUnverifiedMerges: 3,
      })
    )
    const digest = spawnSync(
      process.execPath,
      [
        '--input-type=module',
        '-e',
        `import {toolDigest} from ${JSON.stringify(join(legacyRoot, 'scripts/lib/main-ci-safety.mjs'))}; console.log(toolDigest())`,
      ],
      { encoding: 'utf8' }
    )
    expect(digest.status, digest.stderr).toBe(0)
    writeFileSync(
      state,
      JSON.stringify({
        schema: 'main-ci-safety/v1',
        repo: DEFAULT_REPOSITORY,
        phase: safety.phase || 'ARMED',
        baseline: overrides.git?.baseHead || BASE,
        owner: 'fixture-owner',
        toolRoot: legacyRoot,
        toolDigest: digest.stdout.trim(),
        events: [],
        pending: {},
      })
    )
    if (safety.contendedWatch) {
      const lease = await startContendedFixtureLease(state + '.watch-lock', safety.watcher || {})
      watcher = lease.watcher
      waitEvidence = lease.waitEvidence
    } else {
      watcher = await startFixtureLease(state + '.watch-lock', safety.watcher || {})
    }
    writeFileSync(
      state + '.heartbeat',
      JSON.stringify({
        repo: DEFAULT_REPOSITORY,
        pid: watcher.pid,
        toolDigest: digest.stdout.trim(),
        at: Date.now() - (safety.heartbeatAgeMs || 0),
        invocationId: '1'.repeat(32),
      })
    )
    if (safety.holdLockMs) {
      holder = await startFixtureLease(state + '.lock', { holdMs: safety.holdLockMs })
    }
    if (safety.deadWatcher) await stopFixtureLease(watcher)
    if (safety.releaseWatchLease) {
      await stopFixtureLease(watcher)
      const heartbeat = JSON.parse(readFileSync(state + '.heartbeat', 'utf8'))
      writeFileSync(state + '.heartbeat', JSON.stringify({ ...heartbeat, pid: process.pid }))
    }
    const commandArgs =
      args.includes('--poll-once') && !args.includes('--expect-head')
        ? [...args, '--expect-head', overrides.view?.headRefOid || HEAD]
        : args
    if (safety.execute) return safety.execute({ MERGE_SAFETY_STATE: state })
    return { ...runFixture(overrides, commandArgs, { MERGE_SAFETY_STATE: state }), waitEvidence }
  } finally {
    await stopFixtureLease(holder)
    await stopFixtureLease(watcher)
    rmSync(config, { force: true })
  }
}

function realCliHistory(kind) {
  const root = mkdtempSync(join(tmpdir(), 'optimistic-cli-git-'))
  fixtureRoots.push(root)
  const git = (args) => {
    const r = spawnSync('git', args, { cwd: root, encoding: 'utf8' })
    expect(r.status, r.stderr).toBe(0)
    return r.stdout.trim()
  }
  git(['init', '-b', 'main'])
  git(['config', 'user.name', 'Fixture'])
  git(['config', 'user.email', 'fixture@example.invalid'])
  const commit = (name) => {
    git(['add', '.'])
    git(['commit', '-m', name])
    return git(['rev-parse', 'HEAD'])
  }
  writeFileSync(join(root, 'a.txt'), 'original\n')
  writeFileSync(join(root, 'b.txt'), 'original\n')
  commit('base')
  git(['checkout', '-b', 'pr'])
  if (kind === 'rename') git(['mv', 'a.txt', 'renamed.txt'])
  else writeFileSync(join(root, 'a.txt'), 'PR\n')
  const head = commit('PR exact head')
  git(['checkout', 'main'])
  if (kind === 'restore') {
    writeFileSync(join(root, 'a.txt'), 'temporary\n')
    commit('temporary')
    writeFileSync(join(root, 'a.txt'), 'original\n')
    commit('restore')
    writeFileSync(join(root, 'b.txt'), 'main\n')
    commit('disjoint net change')
  } else if (kind === 'rename') {
    writeFileSync(join(root, 'a.txt'), 'main\n')
    commit('main old name')
  } else {
    git(['checkout', '-b', 'side'])
    writeFileSync(join(root, 'b.txt'), 'side\n')
    commit('side')
    git(['checkout', 'main'])
    writeFileSync(join(root, 'c.txt'), 'main\n')
    commit('main')
    git(['merge', '--no-ff', '--no-commit', 'side'])
    writeFileSync(join(root, 'a.txt'), 'merge-only resolution\n')
    commit('merge resolution')
  }
  const main = git(['rev-parse', 'HEAD'])
  return {
    git: { ancestor: false, baseHead: main, realGraphRoot: root },
    view: { ...defaultFixture().view, headRefOid: head, baseRefOid: main },
  }
}

// Native Git + watch-lease fixtures need cleanup to finish before the next policy fixture.
// Keep production clocks and assertions intact; allow host scheduling beyond the 15s unit budget.
describe('activated optimistic CLI', { timeout: 60_000 }, () => {
  it('activated check-only releases the kernel lease and exits without a merge', async () => {
    const r = await activeFixture({ git: { ancestor: false } }, ['--pr', '999', '--check-only'])
    expect(r.status, r.output).toBe(0)
    expect(r.output).toContain('--check-only: not merging.')
    expect(r.merged).toBe(false)
  })

  it('allows main progress, but refuses a changed PR target before optimistic mutation', async () => {
    const r = await activeFixture({
      git: { ancestor: false },
      routes: {
        'pr view headRefOid,baseRefName,headRefName,state': [
          {
            json: {
              headRefOid: HEAD,
              baseRefName: 'other',
              headRefName: 'fixture-head',
              state: 'OPEN',
            },
          },
        ],
      },
    })
    expect(r.status, r.output).toBe(1)
    expect(r.output).toContain('PR target/head/state changed')
    expect(r.merged).toBe(false)
  })

  it('three unverified main commits yield retryable exit 4 without reading or merging a PR', async () => {
    const r = await activeFixture({ git: { unverifiedCount: 3 } }, ['--pr', '999', '--poll-once'])
    expect(r.status, r.output).toBe(4)
    expect(r.output).toContain('three main merges')
    expect(r.calls.filter((a) => a[0] === 'pr')).toEqual([])
    expect(r.merged).toBe(false)
  })
  it('a stale watcher heartbeat yields retryable exit 4', async () => {
    const r = await activeFixture({}, ['--pr', '999', '--poll-once'], { heartbeatAgeMs: 100000 })
    expect(r.status, r.output).toBe(4)
    expect(r.output).toContain('heartbeat missing, stale, or mismatched')
    expect(r.merged).toBe(false)
  })

  it('a genuinely widened executing policy cannot judge its own stale PR', async () => {
    const path = 'scripts/lib/optimistic-merge-policy.mjs'
    const file = join(legacyRoot, path)
    const original = readFileSync(file, 'utf8')
    expect(original).toContain("  'scripts/lib/',")
    try {
      writeFileSync(file, original.replace("  'scripts/lib/',\n", ''))
      const r = await activeFixture({
        git: { ancestor: false, prPaths: [path], toolMainBytes: { [path]: original } },
      })
      expect(r.status, r.output).toBe(1)
      expect(r.output).toContain('executing optimistic tool differs from fresh main')
      expect(r.merged).toBe(false)
    } finally {
      writeFileSync(file, original)
    }
  })

  it('real kernel lock contention releases naturally and the CLI merges once', async () => {
    const r = await activeFixture({ git: { ancestor: false } }, ['--pr', '999', '--poll-once'], {
      holdLockMs: 700,
    })
    expect(r.status, r.output).toBe(0)
    expect(r.calls.filter((a) => a[0] === 'pr' && a[1] === 'merge')).toHaveLength(1)
  })

  it.each(['restore', 'rename', 'merge-resolution'])(
    'real-git CLI refuses historical overlap (%s)',
    async (kind) => {
      const r = await activeFixture(realCliHistory(kind), ['--pr', '999', '--poll-once'])
      expect(r.status, r.output).toBe(1)
      expect(r.output).toContain('optimistic overlap refused')
      expect(r.output).toContain('a.txt')
      expect(r.merged).toBe(false)
    }
  )

  const modes = [[], ['--wait=1'], ['--poll-once']]
  it.each(modes.map((args) => [args]))(
    'rejects failed exact checks under activation (%j)',
    async (mode) => {
      const r = await activeFixture(
        {
          git: { ancestor: false },
          view: { ...defaultFixture().view, mergeStateStatus: 'BEHIND' },
          checkRuns: { check_runs: [successfulCheck({ conclusion: 'failure' }), scopeCheck()] },
        },
        ['--pr', '999', ...mode]
      )
      expect(r.status, r.output).toBe(1)
      expect(r.merged).toBe(false)
      expect(r.output).toContain('failure')
    }
  )
  it('pending optimistic --poll-once exits 3 without mutation', async () => {
    const r = await activeFixture(
      {
        git: { ancestor: false },
        view: { ...defaultFixture().view, mergeStateStatus: 'BEHIND' },
        checkRuns: {
          check_runs: [successfulCheck({ status: 'in_progress', conclusion: null }), scopeCheck()],
        },
      },
      ['--pr', '999', '--poll-once']
    )
    expect(r.status, r.output).toBe(3)
    expect(r.merged).toBe(false)
  })
  it.each(['BLOCKED', 'DIRTY', 'CONFLICTING'])(
    'refuses optimistic mergeState %s',
    async (state) => {
      const r = await activeFixture({
        git: { ancestor: false },
        view: { ...defaultFixture().view, mergeStateStatus: state },
      })
      expect(r.status, r.output).toBe(1)
      expect(r.merged).toBe(false)
      expect(r.output).toContain(`mergeStateStatus is ${state}`)
    }
  )
  it('optimistic CLEAN merges once without automatic admin', async () => {
    const r = await activeFixture({ git: { ancestor: false } }, ['--pr', '999', '--poll-once'])
    expect(r.status, r.output).toBe(0)
    const merges = r.calls.filter((a) => a[0] === 'pr' && a[1] === 'merge')
    expect(merges).toHaveLength(1)
    expect(merges[0]).not.toContain('--admin')
    expect(r.gitCalls).toContainEqual(['merge-base', '--all', HEAD, BASE])
    expect(r.gitCalls).toContainEqual([
      'diff-tree',
      '-r',
      '--name-only',
      '-z',
      '--no-renames',
      'c'.repeat(40),
      HEAD,
      '--',
    ])
  })
  it.each([false, true])('strict CLEAN keeps only explicit admin=%s', async (admin) => {
    const r = await activeFixture({}, ['--pr', '999', ...(admin ? ['--admin'] : [])])
    expect(r.status, r.output).toBe(0)
    const merge = r.calls.find((a) => a[0] === 'pr' && a[1] === 'merge')
    expect(merge.includes('--admin')).toBe(admin)
  })
  it.each(['failure', 'pending'])(
    'rechecks exact checks inside the optimistic lease: %s',
    async (kind) => {
      const good = { check_runs: [successfulCheck(), scopeCheck()] }
      const bad = {
        check_runs: [
          successfulCheck(
            kind === 'failure'
              ? { conclusion: 'failure' }
              : { status: 'in_progress', conclusion: null }
          ),
          scopeCheck(),
        ],
      }
      const r = await activeFixture({
        git: { ancestor: false },
        view: { ...defaultFixture().view, mergeStateStatus: 'BEHIND' },
        checkRunsSequence: [good, bad],
      })
      expect(r.status, r.output).toBe(1)
      expect(r.merged).toBe(false)
    }
  )
  it('rechecks mergeState inside the optimistic lease', async () => {
    const r = await activeFixture({
      git: { ancestor: false },
      mergeStateSequence: ['BEHIND', 'BLOCKED'],
    })
    expect(r.status, r.output).toBe(1)
    expect(r.output).toContain('mergeStateStatus is BLOCKED')
    expect(r.merged).toBe(false)
  })
  it.each([
    'scripts/merge-pr.mjs',
    'scripts/lib/optimistic-merge-policy.mjs',
    'config/optimistic-merge-policy.json',
  ])('refuses self-assessment with changed executing %s', async (path) => {
    const r = await activeFixture({ git: { ancestor: false, toolDriftPath: path } })
    expect(r.status, r.output).toBe(1)
    expect(r.output).toContain('differs from fresh main')
    expect(r.merged).toBe(false)
  })
  it.each([{ mergeBases: ['c'.repeat(40), 'd'.repeat(40)] }, { prPaths: [] }])(
    'unavailable proof is REFUSED, never internal error: %j',
    async (history) => {
      const r = await activeFixture({ git: { ancestor: false, ...history } })
      expect(r.status, r.output).toBe(1)
      expect(r.output).toContain('optimistic proof unavailable')
      expect(r.output).not.toContain('INTERNAL ERROR')
      expect(r.merged).toBe(false)
    }
  )
  it('overlap after base progress during wait is still refused', async () => {
    const r = await activeFixture(
      {
        git: {
          ancestor: false,
          baseHeadSequence: [BASE, 'e'.repeat(40)],
          prPaths: ['src/a.js'],
          mainPaths: ['src/b.js'],
          mainCommitsByRange: { ['c'.repeat(40) + '..' + 'e'.repeat(40)]: 'f'.repeat(40) },
          mainPathsByCommit: { ['f'.repeat(40)]: ['src/a.js'] },
        },
        baseSequence: [BASE, BASE, 'e'.repeat(40)],
        checkRunsSequence: [
          {
            check_runs: [
              successfulCheck({ status: 'in_progress', conclusion: null }),
              scopeCheck(),
            ],
          },
          { check_runs: [successfulCheck(), scopeCheck()] },
        ],
      },
      ['--pr', '999', '--wait=1']
    )
    expect(r.status, r.output).toBe(1)
    expect(r.output).toContain('optimistic overlap refused')
    expect(r.merged).toBe(false)
  })
  it.each(['PAUSED', 'VERIFYING', 'BLOCKED'])(
    'temporary safety %s has the right retry contract',
    async (phase) => {
      const r = await activeFixture({}, ['--pr', '999', '--poll-once'], { phase })
      expect(r.status, r.output).toBe(phase === 'BLOCKED' ? 1 : 4)
      expect(r.merged).toBe(false)
      expect(r.calls).toHaveLength(0)
    }
  )

  it('allows base progress during --wait and decides with the final disjoint proof', async () => {
    const result = await activeFixture(
      {
        git: { ancestor: false, baseHeadSequence: [BASE, 'e'.repeat(40)] },
        baseSequence: [BASE, BASE, 'e'.repeat(40)],
        checkRunsSequence: [
          {
            check_runs: [
              successfulCheck({ status: 'in_progress', conclusion: null }),
              scopeCheck(),
            ],
          },
          { check_runs: [successfulCheck(), scopeCheck()] },
        ],
      },
      ['--pr', '999', '--wait=1']
    )
    expect(result.status, result.output).toBe(0)
    expect(result.merged).toBe(true)
    expect(result.output).toContain('e'.repeat(40))
    expect(result.gitCalls).toContainEqual(['merge-base', '--all', HEAD, 'e'.repeat(40)])
  })

  it('actually merges a stale but disjoint exact green head, including GitHub BEHIND with local guards intact', async () => {
    const result = await activeFixture({
      git: { ancestor: false, prPaths: ['src/a.js'], mainPaths: ['src/b.js'] },
      view: { ...defaultFixture().view, mergeStateStatus: 'BEHIND' },
    })
    expect(result.status, result.output).toBe(0)
    expect(result.merged).toBe(true)
    const merges = result.calls.filter((args) => args[0] === 'pr' && args[1] === 'merge')
    expect(merges).toHaveLength(1)
    expect(merges[0]).toContain('--admin')
    expect(merges[0]).toContain(HEAD)
    expect(result.output).toContain('disjoint files')
  })
  it.each([
    { prPaths: ['src/a.js'], mainPaths: ['src/a.js'] },
    { prPaths: ['package.json'], mainPaths: ['src/b.js'] },
  ])('refuses overlapping or registry history before mutation: %j', async (paths) => {
    const result = await activeFixture({ git: { ancestor: false, ...paths } })
    expect(result.status, result.output).toBe(1)
    expect(result.merged).toBe(false)
    expect(result.output).toContain('rebase onto current main')
    expect(result.calls.filter((args) => args[0] === 'pr' && args[1] === 'merge')).toHaveLength(0)
  })
})

describe('scripts/merge-pr.mjs', () => {
  it('uses the portfolio-dashboard repo explicitly when --repo is omitted', () => {
    const result = runFixture()
    const prCalls = result.calls.filter((args) => args[0] === 'pr')
    const graphQlCall = result.calls.find((args) => args[0] === 'api' && args[1] === 'graphql')
    const repositoryApiCalls = result.calls.filter(
      (args) => args[0] === 'api' && String(args[1]).startsWith('repos/')
    )

    expect(result.status, result.output).toBe(0)
    expect(prCalls.length).toBeGreaterThan(0)
    for (const args of prCalls) {
      expect(args).toEqual(expect.arrayContaining(['--repo', DEFAULT_REPOSITORY]))
    }
    expect(graphQlCall).toEqual(
      expect.arrayContaining(['owner=qw2811569', 'name=portfolio-dashboard'])
    )
    expect(repositoryApiCalls.length).toBeGreaterThan(0)
    for (const args of repositoryApiCalls) {
      expect(args[1]).toMatch(new RegExp(`^repos/${DEFAULT_REPOSITORY}/`))
    }
  })

  it('passes --repo through every gh boundary when a custom repository is selected', () => {
    const result = runFixture(
      {
        git: {
          ancestor: true,
          baseHead: BASE,
          behind: '0',
          originUrl: `https://github.com/${CUSTOM_REPOSITORY}.git`,
        },
      },
      ['--pr', '999', '--repo', CUSTOM_REPOSITORY, '--wait=1']
    )
    const prCalls = result.calls.filter((args) => args[0] === 'pr')
    const graphQlCall = result.calls.find((args) => args[0] === 'api' && args[1] === 'graphql')
    const repositoryApiCalls = result.calls.filter(
      (args) => args[0] === 'api' && String(args[1]).startsWith('repos/')
    )

    expect(result.status, result.output).toBe(0)
    expect(prCalls.length).toBeGreaterThanOrEqual(4)
    for (const args of prCalls) {
      expect(args).toEqual(expect.arrayContaining(['--repo', CUSTOM_REPOSITORY]))
    }
    expect(graphQlCall).toEqual(expect.arrayContaining(['owner=qw2811569', 'name=jcv-self-media']))
    expect(repositoryApiCalls.length).toBeGreaterThan(0)
    for (const args of repositoryApiCalls) {
      expect(args[1]).toMatch(new RegExp(`^repos/${CUSTOM_REPOSITORY}/`))
    }
    expect(result.calls.flat().join(' ')).not.toContain(DEFAULT_REPOSITORY)
  })

  it('refuses before ancestor checks when cwd belongs to a different repository', () => {
    const result = runFixture({}, ['--pr', '999', '--repo', CUSTOM_REPOSITORY, '--check-only'])

    expect(result.status, result.output).toBe(1)
    expect(result.output).toContain('current git worktree belongs to')
    expect(result.output).toContain(DEFAULT_REPOSITORY)
    expect(result.output).toContain(CUSTOM_REPOSITORY)
    expect(result.gitCalls.some((args) => args[0] === 'fetch')).toBe(false)
  })

  it('uses a custom repo ruleset without inheriting portfolio-dashboard local checks', () => {
    const result = runFixture(
      {
        rulesets: requiredRuleset(EXPECTED_APP_ID, 'test'),
        checkRuns: { check_runs: [successfulCheck({ name: 'test' })] },
        git: {
          ancestor: true,
          baseHead: BASE,
          behind: '0',
          originUrl: `https://github.com/${CUSTOM_REPOSITORY}.git`,
        },
      },
      ['--pr', '999', '--repo', CUSTOM_REPOSITORY, '--check-only']
    )

    expect(result.status, result.output).toBe(0)
    expect(result.output).toContain('required check(s) green on this exact SHA: test')
    expect(result.output).not.toContain('required check "pr-scope"')
  })

  it('uses one explicit --require check when a custom repo exposes no ruleset policy', () => {
    const result = runFixture(
      {
        rulesets: emptyRuleset(),
        checkRuns: { check_runs: [successfulCheck({ name: 'test' })] },
        git: {
          ancestor: true,
          baseHead: BASE,
          behind: '0',
          originUrl: `https://github.com/${CUSTOM_REPOSITORY}.git`,
        },
      },
      ['--pr', '999', '--repo', CUSTOM_REPOSITORY, '--require', 'test', '--check-only']
    )

    expect(result.status, result.output).toBe(0)
    expect(result.output).toContain('required check(s) green on this exact SHA: test')
  })

  it('requires every check named by repeatable --require flags', () => {
    const result = runFixture(
      {
        rulesets: emptyRuleset(),
        checkRuns: {
          check_runs: [
            successfulCheck({ name: 'test' }),
            successfulCheck({ id: 202, name: 'lint' }),
          ],
        },
        git: {
          ancestor: true,
          baseHead: BASE,
          behind: '0',
          originUrl: `https://github.com/${CUSTOM_REPOSITORY}.git`,
        },
      },
      [
        '--pr',
        '999',
        '--repo',
        CUSTOM_REPOSITORY,
        '--require',
        'test',
        '--require',
        'lint',
        '--check-only',
      ]
    )

    expect(result.status, result.output).toBe(0)
    expect(result.output).toContain('required check(s) green on this exact SHA: test, lint')
  })

  it('#1139 C: refuses even with --require when the ruleset query itself fails', () => {
    // Behaviour change signed in the design (Codex R5): a FAILED read cannot prove that no
    // server-required check exists, so `--require` no longer turns it into an explicit policy.
    // Only a complete, valid, empty projection may (the jcv-self-media test above).
    const result = runFixture(
      {
        rulesetError: 'fixture: rulesets are unavailable on this plan',
        checkRuns: { check_runs: [successfulCheck({ name: 'test' })] },
        git: {
          ancestor: true,
          baseHead: BASE,
          behind: '0',
          originUrl: `https://github.com/${CUSTOM_REPOSITORY}.git`,
        },
      },
      ['--pr', '999', '--repo', CUSTOM_REPOSITORY, '--require', 'test', '--check-only']
    )

    expect(result.status, result.output).toBe(1)
    expect(result.output).toContain('REFUSED #999 — gh 讀取失敗')
    expect(result.output).toContain('rulesets are unavailable on this plan')
    expect(result.output).not.toContain('OK #999')
    expect(
      result.calls.some((args) => args[0] === 'api' && String(args[1]).includes('/check-runs'))
    ).toBe(false)
  })

  it('unions explicit --require checks with a readable ruleset policy', () => {
    const result = runFixture(
      {
        rulesets: requiredRuleset(EXPECTED_APP_ID, 'policy-check'),
        checkRuns: {
          check_runs: [
            successfulCheck({ name: 'policy-check' }),
            successfulCheck({ id: 202, name: 'test' }),
          ],
        },
        git: {
          ancestor: true,
          baseHead: BASE,
          behind: '0',
          originUrl: `https://github.com/${CUSTOM_REPOSITORY}.git`,
        },
      },
      ['--pr', '999', '--repo', CUSTOM_REPOSITORY, '--require', 'test', '--check-only']
    )

    expect(result.status, result.output).toBe(0)
    expect(result.output).toContain('required check(s) green on this exact SHA: policy-check, test')
  })

  it.each(['ABSENT', 'deferred', 'skipped'])(
    'PD-23 refuses merge when verify-local has not run: %s',
    (kind) => {
      const checks = [scopeCheck()]
      if (kind !== 'ABSENT')
        checks.push(
          successfulCheck({
            name: kind === 'deferred' ? 'verify-local-deferred' : 'verify-local',
            conclusion: 'skipped',
          })
        )
      const result = runFixture(
        {
          rulesets: emptyRuleset(),
          checkRuns: { check_runs: checks },
        },
        ['--pr', '999', '--require', 'pr-scope']
      )
      expect(result.status, result.output).toBe(1)
      expect(result.output).toContain('verify-local')
      expect(result.calls.some((args) => args[0] === 'pr' && args[1] === 'merge')).toBe(false)
    }
  )

  it('does not let explicit --require replace the default repository local floor', () => {
    const result = runFixture(
      {
        rulesets: emptyRuleset(),
        checkRuns: { check_runs: [successfulCheck({ name: 'test' })] },
      },
      ['--pr', '999', '--require', 'test', '--check-only']
    )

    expect(result.status, result.output).toBe(1)
    expect(result.output).toMatch(/required check "pr-scope".*expected app 15368/s)
    expect(result.output).not.toContain('OK #999')
  })

  it('refuses a misspelled explicit check name as ABSENT on the exact head SHA', () => {
    const result = runFixture(
      {
        rulesets: emptyRuleset(),
        checkRuns: { check_runs: [successfulCheck({ name: 'test' })] },
        git: {
          ancestor: true,
          baseHead: BASE,
          behind: '0',
          originUrl: `https://github.com/${CUSTOM_REPOSITORY}.git`,
        },
      },
      ['--pr', '999', '--repo', CUSTOM_REPOSITORY, '--require', 'tests', '--check-only']
    )

    expect(result.status, result.output).toBe(1)
    expect(result.output).toContain(`required context "tests" is ABSENT on ${HEAD.slice(0, 8)}`)
    expect(result.output).not.toContain('OK #999')
  })

  it.each(['skipped', 'cancelled', 'timed_out'])(
    'refuses an explicit check whose conclusion is %s',
    (conclusion) => {
      const check = successfulCheck({ name: 'test', conclusion })
      const message = new RegExp(
        `required check "test".*completed/${conclusion}.*need completed/success`,
        's'
      )
      if (conclusion !== 'skipped') {
        const verdict = evaluateRequiredCheckInventory(
          HEAD,
          [{ context: 'test', integrationId: null }],
          [check],
          []
        )
        expect(verdict.failures.join('\n')).toMatch(message)
        return
      }
      // One representative still proves the real --require CLI turns this verdict into exit 1.
      const result = runFixture(
        {
          rulesets: emptyRuleset(),
          checkRuns: { check_runs: [check] },
          git: {
            ancestor: true,
            baseHead: BASE,
            behind: '0',
            originUrl: `https://github.com/${CUSTOM_REPOSITORY}.git`,
          },
        },
        ['--pr', '999', '--repo', CUSTOM_REPOSITORY, '--require', 'test', '--check-only']
      )

      expect(result.status, result.output).toBe(1)
      expect(result.output).toMatch(message)
    }
  )

  it.each([
    ['missing value', ['--pr', '999', '--require']],
    ['empty argv value', ['--pr', '999', '--require', '', '--check-only']],
    ['empty inline value', ['--pr', '999', '--require=', '--check-only']],
  ])('treats --require with %s as a usage error', (_label, args) => {
    const result = runFixture({}, args)

    expect(result.status, result.output).toBe(1)
    expect(result.output).toMatch(/usage:[\s\S]*--require <check-name>/)
    expect(result.output).toContain('--require needs a non-empty check name')
    expect(result.calls).toHaveLength(0)
  })

  it('never lets explicit --require bypass the base-ancestor gate', () => {
    const result = runFixture(
      {
        rulesets: emptyRuleset(),
        checkRuns: { check_runs: [successfulCheck({ name: 'test' })] },
        git: {
          ancestor: false,
          baseHead: BASE,
          behind: '2',
          originUrl: `https://github.com/${CUSTOM_REPOSITORY}.git`,
        },
      },
      ['--pr', '999', '--repo', CUSTOM_REPOSITORY, '--require', 'test', '--check-only']
    )

    expect(result.status, result.output).toBe(1)
    expect(result.output).toContain('origin/main is NOT an ancestor')
    expect(result.calls.some((args) => args[0] === 'api')).toBe(false)
  })

  it('F1 refuses when the newest duplicate check-run failed even if an older success is last in the API array', () => {
    const newestFailure = successfulCheck({
      id: 202,
      conclusion: 'failure',
      started_at: '2026-07-29T02:00:00Z',
      completed_at: '2026-07-29T02:05:00Z',
    })
    const olderSuccess = successfulCheck({
      id: 101,
      started_at: '2026-07-29T01:00:00Z',
      completed_at: '2026-07-29T01:05:00Z',
    })

    const result = runFixture({
      checkRuns: { check_runs: [newestFailure, olderSuccess, scopeCheck()] },
    })

    expect(result.status).toBe(1)
    expect(result.output).toContain('同名 2 筆')
    expect(result.output).toMatch(/required check "verify-local".*completed\/failure/s)
  })

  it('F1 accepts the newest successful rerun instead of permanently blocking on an older failure', () => {
    const newestSuccess = successfulCheck({
      id: 202,
      started_at: '2026-07-29T02:00:00Z',
      completed_at: '2026-07-29T02:05:00Z',
    })
    const olderFailure = successfulCheck({
      id: 101,
      conclusion: 'failure',
      started_at: '2026-07-29T01:00:00Z',
      completed_at: '2026-07-29T01:05:00Z',
    })

    const result = runFixture({
      checkRuns: { check_runs: [newestSuccess, olderFailure, scopeCheck()] },
    })

    expect(result.status).toBe(0)
    expect(result.output).toContain('同名 2 筆')
    expect(result.output).toContain('取最新 id=202')
  })

  // followups #31 (Codex #1139 R27 witness): a re-run queued after an old success has no times, so choosing the latest
  // by time picked the old success, judged green and merged — on main before this fix too
  it.each([
    [
      'queued, no times at all',
      { status: 'queued', conclusion: null, started_at: null, completed_at: null },
    ],
    [
      'in progress, started but not completed',
      {
        status: 'in_progress',
        conclusion: null,
        started_at: '2026-07-29T03:00:00Z',
        completed_at: null,
      },
    ],
    ['waiting', { status: 'waiting', conclusion: null, started_at: null, completed_at: null }],
    // Codex #31 R2: the Checks API lifecycle also has requested and pending (M01 narrowed the rule to three and survived)
    ['requested', { status: 'requested', conclusion: null, started_at: null, completed_at: null }],
    ['pending', { status: 'pending', conclusion: null, started_at: null, completed_at: null }],
    // a defensive, inconsistent payload: not completed yet carrying a success conclusion (M02 trusted it and survived)
    [
      'queued but already carrying a success conclusion',
      { status: 'queued', conclusion: 'success', started_at: null, completed_at: null },
    ],
  ])(
    '#31 refuses and does not merge while a newer attempt is %s, even with an older success',
    (_label, attempt) => {
      const olderSuccess = successfulCheck({ id: 101 })
      const newer = successfulCheck({ id: 202, ...attempt })
      const result = runFixture(
        { checkRuns: { check_runs: [olderSuccess, newer, scopeCheck()] } },
        ['--pr', '999']
      )
      expect(result.status, result.output).toBe(1)
      expect(result.output).toContain(`id=202 ${attempt.status}`)
      expect(result.output).toContain('not finished')
      expect(result.output).not.toContain('取最新 id=101')
      expect(result.calls.some((args) => args[0] === 'pr' && args[1] === 'merge')).toBe(false)
    }
  )

  // Codex #31 R2: any unfinished attempt vetoes, wherever it sits in time and in the response
  it.each([
    ['an OLDER unfinished attempt next to a newer success', [101, 202], 'id=101 queued'],
    ['the API order swapped', [202, 101], 'id=101 queued'],
  ])('#31 refuses with %s', (_label, order, message) => {
    const byId = {
      101: successfulCheck({
        id: 101,
        status: 'queued',
        conclusion: null,
        started_at: null,
        completed_at: null,
      }),
      202: successfulCheck({
        id: 202,
        started_at: '2026-07-29T02:00:00Z',
        completed_at: '2026-07-29T02:05:00Z',
      }),
    }
    const result = runFixture(
      { checkRuns: { check_runs: [...order.map((id) => byId[id]), scopeCheck()] } },
      ['--pr', '999']
    )
    expect(result.status, result.output).toBe(1)
    expect(result.output).toContain(message)
    expect(result.calls.some((args) => args[0] === 'pr' && args[1] === 'merge')).toBe(false)
  })

  it('#31 refuses while one attempt of several is still unfinished, and names only that one', () => {
    const result = runFixture(
      {
        checkRuns: {
          check_runs: [
            successfulCheck({ id: 101, conclusion: 'failure' }),
            successfulCheck({
              id: 202,
              started_at: '2026-07-29T02:00:00Z',
              completed_at: '2026-07-29T02:05:00Z',
            }),
            successfulCheck({
              id: 303,
              status: 'in_progress',
              conclusion: null,
              started_at: '2026-07-29T03:00:00Z',
              completed_at: null,
            }),
            scopeCheck(),
          ],
        },
      },
      ['--pr', '999']
    )
    expect(result.status, result.output).toBe(1)
    expect(result.output).toContain('has 1 attempt(s) not finished')
    expect(result.output).toContain('id=303 in_progress')
    expect(result.calls.some((args) => args[0] === 'pr' && args[1] === 'merge')).toBe(false)
  })

  // an unfinished run with no App (app: null) cannot be the bound App's run; unbound, every same-name run counts (M06)
  it('#31 app:null — bound: not the expected App, does not block; unbound: blocks', () => {
    const nullAppQueued = successfulCheck({
      name: 'unbound-fixture',
      id: 404,
      status: 'queued',
      conclusion: null,
      started_at: null,
      completed_at: null,
      app: null,
    })
    const bound = runFixture(
      {
        rulesets: requiredRuleset(EXPECTED_APP_ID, 'unbound-fixture'),
        checkRuns: {
          check_runs: [
            successfulCheck(),
            successfulCheck({ name: 'unbound-fixture', id: 501 }),
            nullAppQueued,
            scopeCheck(),
          ],
        },
      },
      ['--pr', '999']
    )
    expect(bound.status, bound.output).toBe(0)
    expect(bound.calls.filter((args) => args[0] === 'pr' && args[1] === 'merge')).toHaveLength(1)
    const unbound = runFixture(
      {
        rulesets: requiredRuleset(null, 'unbound-fixture'),
        checkRuns: {
          check_runs: [
            successfulCheck(),
            successfulCheck({ name: 'unbound-fixture', id: 501 }),
            nullAppQueued,
            scopeCheck(),
          ],
        },
      },
      ['--pr', '999']
    )
    expect(unbound.status, unbound.output).toBe(1)
    expect(unbound.output).toContain('id=404 queued')
    expect(unbound.calls.some((args) => args[0] === 'pr' && args[1] === 'merge')).toBe(false)
  })

  it('#31 control: an only-null-App success cannot satisfy a check bound to the expected App', () => {
    const result = runFixture({
      checkRuns: { check_runs: [successfulCheck({ id: 101, app: null }), scopeCheck()] },
    })
    expect(result.status, result.output).toBe(1)
    expect(result.output).toMatch(/has no run from expected app 15368/u)
  })

  // the same-name commit status keeps its own rule — the latest one decides — and a pending latest is not green (M05)
  it.each([
    ['older success first', [401, 402]],
    ['the API order swapped', [402, 401]],
  ])('#31 a same-name commit status whose latest is pending refuses (%s)', (_label, order) => {
    const byId = {
      401: {
        id: 401,
        context: 'verify-local',
        state: 'success',
        created_at: '2026-07-29T01:00:00Z',
        updated_at: '2026-07-29T01:01:00Z',
      },
      402: {
        id: 402,
        context: 'verify-local',
        state: 'pending',
        created_at: '2026-07-29T02:00:00Z',
        updated_at: '2026-07-29T02:00:00Z',
      },
    }
    const result = runFixture(
      { combinedStatus: { state: 'pending', statuses: order.map((id) => byId[id]) } },
      ['--pr', '999']
    )
    expect(result.status, result.output).toBe(1)
    expect(result.output).toContain('commit status "verify-local" is pending')
    expect(result.calls.some((args) => args[0] === 'pr' && args[1] === 'merge')).toBe(false)
  })

  // Codex #31 R4 N01: only the favourable order was here, so dropping the id tie-break survived
  it.each([
    ['newer first', [402, 401]],
    ['older first', [401, 402]],
  ])(
    '#31 a same-name commit status with no times: the higher id decides (%s), and pending refuses',
    (_label, order) => {
      const byId = {
        401: {
          id: 401,
          context: 'verify-local',
          state: 'success',
          created_at: null,
          updated_at: null,
        },
        402: {
          id: 402,
          context: 'verify-local',
          state: 'pending',
          created_at: null,
          updated_at: null,
        },
      }
      const result = runFixture(
        { combinedStatus: { state: 'pending', statuses: order.map((id) => byId[id]) } },
        ['--pr', '999']
      )
      expect(result.status, result.output).toBe(1)
      expect(result.output).toContain('取最新 id=402 (pending)')
      expect(result.calls.some((args) => args[0] === 'pr' && args[1] === 'merge')).toBe(false)
    }
  )

  // Codex #31 R4 N02: the commit status keeps "the latest decides" — an OLDER pending under a newer success is history,
  // not a veto (the check-run rule "any unfinished vetoes" does not carry over to statuses)
  it('#31 control: an older pending commit status under a newer success merges', () => {
    const result = runFixture(
      {
        combinedStatus: {
          state: 'success',
          statuses: [
            {
              id: 401,
              context: 'verify-local',
              state: 'pending',
              created_at: '2026-07-29T01:00:00Z',
              updated_at: '2026-07-29T01:00:00Z',
            },
            {
              id: 402,
              context: 'verify-local',
              state: 'success',
              created_at: '2026-07-29T02:00:00Z',
              updated_at: '2026-07-29T02:01:00Z',
            },
          ],
        },
      },
      ['--pr', '999']
    )
    expect(result.status, result.output).toBe(0)
    expect(result.output).toContain('取最新 id=402 (success)')
    expect(result.calls.filter((args) => args[0] === 'pr' && args[1] === 'merge')).toHaveLength(1)
  })

  // the wait saw everything finished; between its last read and the verdict's own read a re-run was queued
  it('#31 race: --wait settles, the verdict re-reads and finds a new queued attempt → refuses, no merge', () => {
    const settled = { check_runs: [successfulCheck({ id: 101 }), scopeCheck()], total_count: 2 }
    const requeued = {
      check_runs: [
        successfulCheck({ id: 101 }),
        successfulCheck({
          id: 202,
          status: 'queued',
          conclusion: null,
          started_at: null,
          completed_at: null,
        }),
        scopeCheck(),
      ],
      total_count: 3,
    }
    const result = runFixture(
      { routes: { 'check-runs': [{ json: settled }, { json: requeued }] } },
      ['--pr', '999', '--wait=1']
    )
    expect(result.status, result.output).toBe(1)
    expect(result.output).toContain('id=202 queued')
    expect(result.calls.some((args) => args[0] === 'pr' && args[1] === 'merge')).toBe(false)
    expect(
      result.calls.filter((args) => args[0] === 'api' && String(args[1]).includes('/check-runs'))
        .length
    ).toBe(2)
  })

  it('#31 control: every attempt completed and the newest succeeded → merges', () => {
    const result = runFixture(
      {
        checkRuns: {
          check_runs: [
            successfulCheck({ id: 101, conclusion: 'failure' }),
            successfulCheck({
              id: 202,
              started_at: '2026-07-29T02:00:00Z',
              completed_at: '2026-07-29T02:05:00Z',
            }),
            scopeCheck(),
          ],
        },
      },
      ['--pr', '999']
    )
    expect(result.status, result.output).toBe(0)
    expect(result.calls.filter((args) => args[0] === 'pr' && args[1] === 'merge')).toHaveLength(1)
  })

  it('#31 control: an unfinished run from another App does not block a check bound to the expected App', () => {
    const result = runFixture({
      checkRuns: {
        check_runs: [
          successfulCheck({ id: 101 }),
          successfulCheck({
            id: 303,
            status: 'queued',
            conclusion: null,
            started_at: null,
            completed_at: null,
            app: { id: 99999, slug: 'other-app' },
          }),
          scopeCheck(),
        ],
      },
    })
    expect(result.status, result.output).toBe(0)
  })

  it('#31 an unbound context counts every same-name run: an unfinished one from any App blocks', () => {
    const result = runFixture({
      rulesets: requiredRuleset(null, 'unbound-fixture'),
      checkRuns: {
        check_runs: [
          successfulCheck(),
          successfulCheck({ name: 'unbound-fixture', id: 501 }),
          successfulCheck({
            name: 'unbound-fixture',
            id: 303,
            status: 'queued',
            conclusion: null,
            started_at: null,
            completed_at: null,
            app: { id: 99999, slug: 'other-app' },
          }),
          scopeCheck(),
        ],
      },
    })
    expect(result.status, result.output).toBe(1)
    expect(result.output).toContain('id=303 queued')
  })

  it('F2 refuses a failing commit status that shares the required check name', () => {
    const result = runFixture({
      combinedStatus: {
        state: 'failure',
        statuses: [
          {
            id: 301,
            context: 'verify-local',
            state: 'failure',
            created_at: '2026-07-29T02:00:00Z',
            updated_at: '2026-07-29T02:01:00Z',
          },
        ],
      },
    })

    expect(result.status).toBe(1)
    expect(result.output).toMatch(/commit status "verify-local".*failure/s)
  })

  it('F3 refuses a same-name success posted by the wrong GitHub App', () => {
    const result = runFixture({
      checkRuns: {
        check_runs: [
          successfulCheck({
            app: { id: 99999, slug: 'wrong-app' },
          }),
          scopeCheck(),
        ],
      },
    })

    expect(result.status).toBe(1)
    expect(result.output).toMatch(/expected app 15368/)
  })

  it('F3 says explicitly when a required context is not bound to an App', () => {
    const result = runFixture({
      rulesets: requiredRuleset(null, 'unbound-fixture'),
      checkRuns: {
        check_runs: [
          successfulCheck(),
          successfulCheck({ name: 'unbound-fixture', app: { id: 99999, slug: 'unverified-app' } }),
          scopeCheck(),
        ],
      },
    })

    expect(result.status).toBe(0)
    expect(result.output).toContain('此 context 未綁 app，無法驗來源')
  })

  it('F4 binds the merge to the checked head and refuses when the head changed', () => {
    const result = runFixture({ headChanged: true }, ['--pr', '999'])
    const mergeCall = result.calls.find((args) => args[0] === 'pr' && args[1] === 'merge')

    expect(mergeCall).toEqual([
      'pr',
      'merge',
      '999',
      '--squash',
      '--match-head-commit',
      HEAD,
      '--repo',
      DEFAULT_REPOSITORY,
    ])
    expect(result.status).toBe(1)
    expect(result.merged).toBe(false)
    expect(result.output).toContain('head commit no longer matches the checked SHA')
  })

  it('refuses a non-OPEN PR before loading policy or entering --wait', () => {
    const result = runFixture(
      {
        view: {
          headRefOid: HEAD,
          baseRefOid: BASE,
          baseRefName: 'main',
          headRefName: 'fixture-head',
          state: 'MERGED',
          mergeable: 'UNKNOWN',
          mergeStateStatus: 'UNKNOWN',
        },
      },
      ['--pr', '999', '--check-only', '--wait=1']
    )

    expect(result.status, result.output).toBe(1)
    expect(result.output).toContain('PR #999 is MERGED, not OPEN')
    expect(result.output).not.toContain('[merge-pr] --wait:')
    expect(
      result.calls.some((args) => args[0] === 'api'),
      'a terminal PR state needs no ruleset or CI lookup'
    ).toBe(false)
  })

  it('prints the convention-only protection level for every --check-only run', () => {
    const result = runFixture()

    expect(result.status).toBe(0)
    expect(result.output).toContain('保護等級：約定（convention），非強制（enforcement）。')

    // Pin the invariant, not the prose. Qwen's independent review found the first wording
    // ("直接執行 gh pr merge 可完全繞過本工具") named ONE bypass path when there are at least
    // eight — web UI, mobile app, REST PUT /pulls/:n/merge, GraphQL mergePullRequest, other
    // machines, and any doc still teaching the old path all merge without this script. A test
    // that pins the exact sentence makes the cheapest way to green a red tooth "edit the
    // sentence", which is how a label quietly shrinks back to understating its own gap.
    // So: require that several distinct bypass routes are still named.
    const namedBypassRoutes = ['gh pr merge', 'web UI', 'mobile app', 'REST', 'GraphQL'].filter(
      (route) => result.output.includes(route)
    )
    expect(
      namedBypassRoutes.length,
      `the protection-level notice must keep naming multiple bypass routes (found: ${
        namedBypassRoutes.join(', ') || 'none'
      })`
    ).toBeGreaterThanOrEqual(4)
  })

  it('prints the checked head/base snapshot and the remaining base race after a merge', () => {
    const result = runFixture({}, ['--pr', '999'])

    expect(result.status).toBe(0)
    expect(result.merged).toBe(true)
    expect(result.output).toContain(`已驗 head=${HEAD}、最後一次 ancestor 檢查的 base=${BASE}`)
    expect(result.output).toContain('base 若在最後一次檢查與 GitHub merge 之間前進')
  })
})

describe('--wait binds the wait to a specific head', () => {
  it('refuses before waiting when the head is already behind the base', () => {
    const result = runFixture(
      {
        git: { ancestor: false, baseHead: BASE, behind: '2' },
      },
      ['--pr', '999', '--check-only', '--wait=1']
    )

    expect(result.status, result.output).toBe(1)
    expect(result.output).toContain('head is 2 commit(s) behind')
    expect(result.output).toMatch(/wait.*cannot.*usable/i)
    expect(result.output.toLowerCase()).toContain('rebase')
    expect(result.output.toLowerCase()).toContain('push')
    expect(result.output).not.toContain('[merge-pr] --wait:')
    expect(
      result.calls.some(
        (args) => args[0] === 'api' && String(args[1] || '').includes('/check-runs')
      ),
      'an already-stale head must be refused before polling CI'
    ).toBe(false)
  })

  it('aborts when the head moves mid-wait instead of reporting on the new commit', () => {
    const result = runFixture(
      {
        // First read is the head we start waiting on; the second is someone else's push.
        headSequence: [HEAD, 'f'.repeat(40)],
        checkRunsSequence: [
          {
            check_runs: [
              successfulCheck({ status: 'in_progress', conclusion: null }),
              scopeCheck(),
            ],
          },
          { check_runs: [successfulCheck(), scopeCheck()] },
        ],
      },
      ['--pr', '999', '--check-only', '--wait=1']
    )

    expect(result.status, result.output).toBe(1)
    expect(
      result.output,
      'a wait that silently switches commits hands back a verdict for something it never watched'
    ).toContain('head moved while waiting')
    expect(result.output).not.toContain('OK #999')
  })

  it('aborts within the poll loop when the base moves mid-wait', () => {
    const movedBase = 'd'.repeat(40)
    const result = runFixture(
      {
        // The initial PR read is part of the recorded identity sequence. The first wait poll
        // still sees BASE; the second sees the base move while HEAD remains unchanged.
        headSequence: [HEAD, HEAD, HEAD],
        baseSequence: [BASE, BASE, movedBase],
        checkRunsSequence: [
          {
            check_runs: [
              successfulCheck({ status: 'in_progress', conclusion: null }),
              scopeCheck(),
            ],
          },
          { check_runs: [successfulCheck(), scopeCheck()] },
        ],
      },
      ['--pr', '999', '--check-only', '--wait=1']
    )

    expect(result.status, result.output).toBe(1)
    expect(result.output).toContain('base moved while waiting')
    expect(result.output).toContain(`${BASE.slice(0, 8)} → ${movedBase.slice(0, 8)}`)
    expect(result.output).not.toContain('OK #999')
  })

  it('proceeds once the required context settles on the same head', () => {
    const result = runFixture(
      {
        headSequence: [HEAD, HEAD, HEAD],
        checkRunsSequence: [
          { check_runs: [successfulCheck({ status: 'queued', conclusion: null }), scopeCheck()] },
          {
            check_runs: [
              successfulCheck({ status: 'in_progress', conclusion: null }),
              scopeCheck(),
            ],
          },
          { check_runs: [successfulCheck(), scopeCheck()] },
        ],
      },
      ['--pr', '999', '--check-only', '--wait=1']
    )

    expect(result.status, result.output).toBe(0)
    expect(result.output).toContain('OK #999')
  })

  it('re-checks the shared ancestor predicate after waiting', () => {
    const result = runFixture(
      {
        git: {
          ancestor: true,
          ancestorSequence: [true, false],
          baseHead: BASE,
          baseHeadSequence: [BASE, 'e'.repeat(40)],
          behind: '1',
        },
      },
      ['--pr', '999', '--check-only', '--wait=1']
    )

    expect(result.status, result.output).toBe(1)
    expect(result.output).toContain('head is 1 commit(s) behind')
    expect(result.output).not.toContain('OK #999')
    expect(result.gitCalls.filter((args) => args[0] === 'merge-base')).toHaveLength(2)
  })

  it('refuses when pr-scope failed even though the ruleset does not require it', () => {
    const result = runFixture({
      checkRuns: {
        check_runs: [successfulCheck(), scopeCheck({ conclusion: 'failure' })],
      },
    })

    expect(result.status, result.output).toBe(1)
    expect(result.output).toMatch(/required check "pr-scope".*completed\/failure/s)
    expect(result.output).not.toContain('OK #999')
  })

  it('refuses when pr-scope never reported at all', () => {
    // 這是 2026-08-01 的真實形狀：ruleset 只列 `verify-local`，`pr-scope` 是拆出來的
    // 獨立 workflow。沒有本地下限的話，這個 fixture 會 OK。
    const result = runFixture({
      checkRuns: { check_runs: [successfulCheck()] },
    })

    expect(result.status, result.output).toBe(1)
    expect(result.output).toContain('pr-scope')
    expect(result.output).not.toContain('OK #999')
  })

  it('refuses a pr-scope success posted by the wrong GitHub App', () => {
    // `pr-scope` 的 integrationId 只寫在 LOCAL_REQUIRED_CHECKS 裡，沒有 ruleset 幫忙釘。
    // Qwen 的 mutation（把它改成 null）在補這條之前是 18/18 全綠——也就是那個防
    // app-spoofing 的欄位可以被無聲拔掉。有了這條，拔掉就會紅。
    const result = runFixture({
      checkRuns: {
        check_runs: [successfulCheck(), scopeCheck({ app: { id: 99999, slug: 'wrong-app' } })],
      },
    })

    expect(result.status, result.output).toBe(1)
    expect(result.output).toMatch(/pr-scope[\s\S]*expected app 15368/)
    expect(result.output).not.toContain('OK #999')
  })

  it('still refuses when the ruleset is unreadable, and never asks for check-runs at all', () => {
    // 下限是「加碼」不是「替代」。ruleset 讀不到代表我們不知道 GitHub 會擋什麼，那就該拒絕。
    //
    // 這條原本只斷言「會拒絕」，而那在**兩種順序下都成立**——`failures.push()` 已經
    // 記過了，就算下限讓 `required` 變成非空也還是 exit 1。Qwen 把聯集移到空值檢查
    // 之前，18/18 全綠，證明這條測試沒守住它註解宣稱的東西。
    //
    // 順序真正決定的是「還會不會繼續去問 check-runs」。ruleset 讀不到時就不該問——
    // 那是拿本地下限當作「我們知道 GitHub 要什麼」在用。所以斷言改成釘那個。
    const result = runFixture({
      rulesets: emptyRuleset(),
    })

    expect(result.status, result.output).toBe(1)
    expect(result.output).toContain('could not read any required status check from the ruleset')
    expect(result.output).toContain(DEFAULT_REPOSITORY)
    expect(result.output).toContain('GitHub plan limitation')
    expect(result.output).toContain('--require <name>')
    expect(
      result.calls.filter((args) => args[0] === 'api' && String(args[1]).includes('/check-runs')),
      'ruleset 讀不到就不該再去問 check-runs —— 那等於用本地下限冒充 GitHub 的清單'
    ).toHaveLength(0)
  })

  it('custom repo also fails closed when its ruleset declares no required checks', () => {
    // `jcv-self-media` currently has this exact GraphQL shape (`rulesets.nodes=[]`). A green
    // check named `test` exists on some PRs, but "a check exists" is not a required policy.
    // The custom repo path must therefore refuse before reading check-runs, just like default.
    const result = runFixture(
      {
        rulesets: emptyRuleset(),
        checkRuns: { check_runs: [successfulCheck({ name: 'test' })] },
        git: {
          ancestor: true,
          baseHead: BASE,
          behind: '0',
          originUrl: `https://github.com/${CUSTOM_REPOSITORY}.git`,
        },
      },
      ['--pr', '999', '--repo', CUSTOM_REPOSITORY, '--check-only']
    )

    expect(result.status, result.output).toBe(1)
    expect(result.output).toContain('could not read any required status check from the ruleset')
    expect(result.output).toContain(CUSTOM_REPOSITORY)
    expect(result.output).toContain('GitHub plan limitation')
    expect(result.output).toContain('--require <name>')
    expect(
      result.calls.filter((args) => args[0] === 'api' && String(args[1]).includes('/check-runs'))
    ).toHaveLength(0)
  })

  it('labels which green checks only this tool enforces, on the merge path too', () => {
    // Qwen review #937 F4：convention banner 只在 `--check-only` 印，所以 merge 路徑上
    // 操作者看到的是「兩個都綠」，沒有線索說其中一個 GitHub 端根本不擋。
    const result = runFixture({}, ['--pr', '999'])

    expect(result.status, result.output).toBe(0)
    expect(result.output).toContain('pr-scope（本工具擋，GitHub 端不擋）')
    // ruleset 真的有列的那個不能被貼上同樣的標籤，否則標註沒有區分力
    expect(result.output).not.toContain('verify-local（本工具擋')
  })

  it('ruleset 收錄 pr-scope 但沒綁 App 時，不得把本地釘的 App 綁定丟掉', () => {
    // 窮舉 sweep 抓到：第一版寫「同名以 ruleset 為準」，而 GitHub UI 加
    // required check 的預設來源是 **Any source**（integrationId null）。
    // 於是「把 pr-scope 加進 ruleset」這個加強保護的動作，反而會把本地釘的
    // App 綁定拆掉——任何 App 貼一個叫 pr-scope 的假綠燈都過得去。
    const merged = mergeRequiredChecks([
      { context: 'verify-local', integrationId: 15368 },
      { context: 'pr-scope', integrationId: null },
    ])
    const scope = merged.find((check) => check.context === 'pr-scope')

    expect(scope?.integrationId, 'App 綁定被 ruleset 的 Any source 洗掉了').toBe(15368)
    expect(merged).toHaveLength(2)
  })

  it('端到端：ruleset 的 pr-scope 沒綁 App 時，錯的 App 貼的綠燈仍然被拒', () => {
    // 上一條驗合併結果，這條驗那個結果真的被拿去擋。
    const result = runFixture({
      rulesets: {
        data: {
          repository: {
            rulesets: {
              pageInfo: LAST_PAGE,
              nodes: [
                {
                  enforcement: 'ACTIVE',
                  rules: {
                    pageInfo: LAST_PAGE,
                    nodes: [
                      {
                        parameters: {
                          __typename: 'RequiredStatusChecksParameters',
                          requiredStatusChecks: [
                            { context: 'verify-local', integrationId: EXPECTED_APP_ID },
                            { context: 'pr-scope', integrationId: null },
                          ],
                        },
                      },
                    ],
                  },
                },
              ],
            },
          },
        },
      },
      checkRuns: {
        check_runs: [successfulCheck(), scopeCheck({ app: { id: 99999, slug: 'wrong-app' } })],
      },
    })

    expect(result.status, result.output).toBe(1)
    expect(result.output).toMatch(/pr-scope[\s\S]*expected app 15368/)
  })

  it('ruleset 與本地釘不同的 App 時直接拋，不猜', () => {
    expect(() => mergeRequiredChecks([{ context: 'pr-scope', integrationId: 12345 }])).toThrow(
      /App 綁定衝突/
    )
  })

  it('gives up on its own budget rather than waiting forever', () => {
    const result = runFixture(
      {
        headSequence: [HEAD, HEAD],
        checkRuns: {
          check_runs: [successfulCheck({ status: 'in_progress', conclusion: null }), scopeCheck()],
        },
      },
      ['--pr', '999', '--check-only', '--wait=0.001']
    )

    expect(result.status, result.output).toBe(1)
    expect(result.output).toContain('exhausted')
  })
})

describe('--poll-once reads the settle oracle exactly once and never spins', () => {
  // Why this mode exists: an agent's shell tool caps one command at 10 minutes while a CI run
  // takes ~30, so `--wait` cannot be driven from there. `--poll-once` must be the SAME oracle
  // as `--wait` (identity tripwire + exact-head check runs), just without the loop — a poll that
  // is more lenient than the wait would be a second, weaker merge gate.
  const pollArgs = (...extra) => ['--pr', '999', '--poll-once', '--expect-head', HEAD, ...extra]

  it('refuses --poll-once without --expect-head before any gh call', () => {
    const result = runFixture({}, ['--pr', '999', '--poll-once'])

    expect(result.status, result.output).toBe(1)
    expect(result.output).toContain('--poll-once requires --expect-head')
    expect(result.calls, 'usage errors must not touch GitHub').toEqual([])
  })

  it('refuses --poll-once combined with --wait', () => {
    const result = runFixture({}, [...pollArgs(), '--wait=1'])

    expect(result.status, result.output).toBe(1)
    expect(result.output).toContain('--poll-once and --wait are exclusive')
    expect(result.calls).toEqual([])
  })

  it('refuses a malformed --expect-head', () => {
    const result = runFixture({}, ['--pr', '999', '--poll-once', '--expect-head', 'abc123'])

    expect(result.status, result.output).toBe(1)
    expect(result.output).toContain('--expect-head needs a full 40-hex commit SHA')
    expect(result.calls).toEqual([])
  })

  it('refuses when the PR head is not the expected head, before polling CI', () => {
    const result = runFixture({}, ['--pr', '999', '--poll-once', '--expect-head', 'f'.repeat(40)])

    expect(result.status, result.output).toBe(1)
    expect(result.output).toContain('--expect-head named ffffffff')
    expect(result.output).toContain('the head moved since you verified it')
    expect(
      result.calls.some(
        (args) => args[0] === 'api' && String(args[1] || '').includes('/check-runs')
      ),
      'a mismatched head must be refused before any check-run read'
    ).toBe(false)
    expect(result.merged).toBe(false)
  })

  it('exits 3 PENDING and merges nothing while a required check is still running', () => {
    const result = runFixture(
      {
        checkRunsSequence: [
          {
            check_runs: [
              successfulCheck({ status: 'in_progress', conclusion: null }),
              scopeCheck(),
            ],
          },
        ],
      },
      pollArgs()
    )

    expect(result.status, result.output).toBe(3)
    expect(result.output).toContain('PENDING #999')
    expect(result.output).toContain('verify-local')
    expect(result.output).toContain('nothing merged')
    expect(result.merged, 'pending must never merge').toBe(false)
    expect(result.output).not.toContain('MERGED')
    // Exactly one settle read: the whole point is that this process does not loop.
    const checkRunReads = result.calls.filter(
      (args) => args[0] === 'api' && String(args[1] || '').includes('/check-runs')
    )
    expect(checkRunReads).toHaveLength(1)
  })

  it('merges once a single poll finds every required check settled and green', () => {
    const result = runFixture(
      { checkRunsSequence: [{ check_runs: [successfulCheck(), scopeCheck()] }] },
      pollArgs()
    )

    expect(result.status, result.output).toBe(0)
    expect(result.output).toContain('--poll-once: required checks settled')
    expect(result.output).toContain('MERGED #999')
    expect(result.merged).toBe(true)
  })

  it('still refuses a settled-but-failed check — settled is not green', () => {
    const result = runFixture(
      {
        checkRunsSequence: [
          {
            check_runs: [
              successfulCheck({ status: 'completed', conclusion: 'failure' }),
              scopeCheck(),
            ],
          },
        ],
      },
      pollArgs()
    )

    expect(result.status, result.output).toBe(1)
    expect(result.output).toContain('completed/failure')
    expect(result.merged).toBe(false)
  })

  it('aborts when the head moves between the caller verifying it and the poll', () => {
    const result = runFixture(
      {
        // The initial `pr view` still shows HEAD (so --expect-head passes); the identity read
        // inside the poll sees someone else's push.
        headSequence: [HEAD, 'f'.repeat(40)],
        checkRunsSequence: [{ check_runs: [successfulCheck(), scopeCheck()] }],
      },
      pollArgs()
    )

    expect(result.status, result.output).toBe(1)
    expect(result.output).toContain('head moved while waiting')
    expect(result.merged).toBe(false)
  })

  it('re-checks the ancestor predicate after a settled poll, like --wait does', () => {
    const result = runFixture(
      {
        git: { ancestorSequence: [true, false], behindSequence: ['0', '1'] },
        checkRunsSequence: [{ check_runs: [successfulCheck(), scopeCheck()] }],
      },
      pollArgs()
    )

    expect(result.status, result.output).toBe(1)
    expect(result.output).toContain('behind')
    expect(result.merged).toBe(false)
  })
})

describe('--poll-once fails closed on near-miss spellings (Codex R19)', () => {
  it('rejects --poll-once=true instead of silently running a plain merge', () => {
    const result = runFixture(
      { checkRunsSequence: [{ check_runs: [successfulCheck(), scopeCheck()] }] },
      ['--pr', '999', '--poll-once=true', '--expect-head', HEAD]
    )

    expect(result.status, result.output).toBe(1)
    expect(result.output).toContain('--poll-once takes no value')
    expect(result.calls, 'must refuse before any GitHub I/O').toEqual([])
    expect(result.merged).toBe(false)
  })

  it('rejects --expect-head without --poll-once — the pin is not a standalone mode', () => {
    const result = runFixture(
      { checkRunsSequence: [{ check_runs: [successfulCheck(), scopeCheck()] }] },
      ['--pr', '999', '--expect-head', HEAD]
    )

    expect(result.status, result.output).toBe(1)
    expect(result.output).toContain('--expect-head is only meaningful with --poll-once')
    expect(result.calls).toEqual([])
    expect(result.merged).toBe(false)
  })
})

describe('--poll-once hostile inputs (Codex R19)', () => {
  const pollArgs = (...extra) => ['--pr', '999', '--poll-once', '--expect-head', HEAD, ...extra]

  it('accepts an upper-case --expect-head and still merges on the same head', () => {
    const result = runFixture(
      { checkRunsSequence: [{ check_runs: [successfulCheck(), scopeCheck()] }] },
      ['--pr', '999', '--poll-once', '--expect-head', HEAD.toUpperCase()]
    )

    expect(result.status, result.output).toBe(0)
    expect(result.merged).toBe(true)
  })

  it('refuses when --expect-head names the base commit, before any check-run read', () => {
    const result = runFixture({}, ['--pr', '999', '--poll-once', '--expect-head', BASE])

    expect(result.status, result.output).toBe(1)
    expect(result.output).toContain('the head moved since you verified it')
    expect(
      result.calls.some(
        (args) => args[0] === 'api' && String(args[1] || '').includes('/check-runs')
      )
    ).toBe(false)
    expect(result.merged).toBe(false)
  })

  it('--check-only with a settled poll reports OK and merges nothing', () => {
    const result = runFixture(
      { checkRunsSequence: [{ check_runs: [successfulCheck(), scopeCheck()] }] },
      pollArgs('--check-only')
    )

    expect(result.status, result.output).toBe(0)
    expect(result.output).toContain('OK #999')
    expect(result.merged).toBe(false)
  })

  it('--check-only with a pending poll still exits 3 and merges nothing', () => {
    const result = runFixture(
      {
        checkRunsSequence: [
          {
            check_runs: [
              successfulCheck({ status: 'in_progress', conclusion: null }),
              scopeCheck(),
            ],
          },
        ],
      },
      pollArgs('--check-only')
    )

    expect(result.status, result.output).toBe(3)
    expect(result.merged).toBe(false)
  })
})

describe('waitForSettled has exactly one settle oracle (Codex R19 M-P6 fence)', () => {
  // The module snapshots GH_BIN at import time (`const GH = process.env.GH_BIN || ...`), so the
  // sentinel has to be in place BEFORE a fresh import — setting it afterwards guards nothing
  // (Codex R21). Each test therefore resets the module registry and imports its own instance.
  const ORACLE_ARGS = [
    '999',
    'qw2811569/portfolio-dashboard',
    HEAD,
    'main',
    BASE,
    [{ context: 'verify-local', integrationId: null }],
  ]

  /** a clock with plenty of budget; the oracle tests never sleep (sleepSeconds 0) */
  const CLOCK = Object.freeze({ label: 'test', remainingMs: () => 60_000, sleep: () => {} })

  async function freshWaitForSettled() {
    vi.resetModules()
    const mod = await import('../../scripts/merge-pr.mjs')
    return mod.waitForSettled
  }

  let savedGh
  beforeEach(() => {
    savedGh = process.env.GH_BIN
    // Any gh call inside the loop would spawn this path: spawnSync sets `error`, status stays
    // null, and gh() throws — so a direct read cannot hide behind the stub's answers.
    process.env.GH_BIN = '/nonexistent/gh-must-not-be-called'
  })
  afterEach(() => {
    if (savedGh === undefined) delete process.env.GH_BIN
    else process.env.GH_BIN = savedGh
    vi.resetModules()
  })

  it('never reads GitHub on its own — every sample goes through the injected pollSettledOnce', async () => {
    const waitForSettled = await freshWaitForSettled()
    const seen = []
    const script = [
      { state: 'pending', unsettled: ['verify-local'] },
      { state: 'pending', unsettled: ['verify-local'] },
      { state: 'settled' },
    ]
    const pollImpl = (...args) => {
      seen.push(args)
      return script.shift()
    }

    const result = waitForSettled(...ORACLE_ARGS, CLOCK, 0, pollImpl)

    expect(result).toEqual({ ok: true })
    // Three samples, each with the exact identity the wait was started on — not just the first —
    // and the same single clock (#1139 design B: the wait does not start a deadline of its own).
    const sample = [...ORACLE_ARGS, CLOCK]
    expect(seen).toEqual([sample, sample, sample])
  })

  it('surfaces a refused poll as a refused wait with the same reason', async () => {
    const waitForSettled = await freshWaitForSettled()
    const result = waitForSettled(...ORACLE_ARGS, CLOCK, 0, () => ({
      state: 'refused',
      reason: 'head moved while waiting: test',
    }))
    expect(result).toEqual({ ok: false, reason: 'head moved while waiting: test' })
  })

  it('the sentinel is live: a direct gh call under it throws instead of answering', async () => {
    // Guards the guard. If this ever passes silently, the two tests above prove nothing.
    vi.resetModules()
    const { pollSettledOnce } = await import('../../scripts/merge-pr.mjs')
    // Lock the oracle to the EXACT sentinel binary, not to "some gh failed": an ambient gh that is
    // offline or logged out would also fail, and a production `const GH = '/bin/false'` that
    // ignores GH_BIN altogether would pass a loose regex (Codex R23 M-G1).
    expect(() => pollSettledOnce(...ORACLE_ARGS, CLOCK)).toThrow(
      /spawnSync \/nonexistent\/gh-must-not-be-called ENOENT/
    )
  })
})

// followup #20：verify-local 在單一 self-hosted runner 上 2026-10-01 約 50 分鐘（run 36770519026），
// 舊的 45 分鐘預設讓 queue 在 PR 轉綠前幾分鐘就 STOP 兩次。釘的是「撐得過一次 CI」這個性質，不是某個數字。
describe('--wait budget', () => {
  it('a bare --wait outlasts one ~50-minute CI run with margin; explicit minutes still win; absent is null', () => {
    expect(parseWaitMinutes(['--pr', '1', '--wait'])).toBe(DEFAULT_WAIT_MINUTES)
    expect(DEFAULT_WAIT_MINUTES).toBeGreaterThanOrEqual(60)
    expect(parseWaitMinutes(['--pr', '1', '--wait=30'])).toBe(30)
    expect(parseWaitMinutes(['--pr', '1', '--wait', '30'])).toBe(30)
    expect(parseWaitMinutes(['--pr', '1'])).toBeNull()
  })
})

// followups #28：開頭那次 `pr view` 是等 CI 之前讀的。#1224（2026-10-01）剛 push 完讀到 UNKNOWN，
// 等完 CI（verify-local 全綠）還拿那份舊值判，REFUSED；一分鐘後同一個 head 是 CLEAN。
describe('mergeStateStatus 在判定前重讀（followups #28）', () => {
  const rereads = (result) =>
    result.calls.filter((args) => args.includes('headRefOid,mergeStateStatus')).length

  it('#1224：等 CI 前是 UNKNOWN、判定前重讀是 CLEAN → 合併', () => {
    const result = runFixture(
      {
        view: { ...defaultFixture().view, mergeStateStatus: 'UNKNOWN' },
        mergeStateSequence: ['CLEAN'],
      },
      ['--pr', '999', '--wait=1']
    )
    expect(result.status, result.output).toBe(0)
    expect(result.merged).toBe(true)
    expect(rereads(result)).toBe(1)
  })

  it('重讀到 UNKNOWN 就隔幾秒再讀，變 CLEAN 才合（沒有 --wait 也一樣）', () => {
    const result = runFixture({ mergeStateSequence: ['UNKNOWN', 'UNKNOWN', 'CLEAN'] }, [
      '--pr',
      '999',
    ])
    expect(result.status, result.output).toBe(0)
    expect(result.merged).toBe(true)
    expect(rereads(result)).toBe(3)
    expect(result.output).toContain('mergeStateStatus 讀了 3 次')
  })

  it('一直是 UNKNOWN → 重讀用完就拒絕、不合', () => {
    const result = runFixture({ mergeStateSequence: ['UNKNOWN'] }, ['--pr', '999'])
    expect(result.status).toBe(1)
    expect(result.merged).toBe(false)
    expect(result.output).toContain('mergeStateStatus is UNKNOWN')
    expect(rereads(result)).toBe(MERGE_STATE_REREADS + 1)
  })

  it.each(['BLOCKED', 'BEHIND', 'DIRTY', 'CONFLICTING'])('%s 不重讀，直接拒絕', (state) => {
    const result = runFixture({ mergeStateSequence: [state] }, ['--pr', '999'])
    expect(result.status).toBe(1)
    expect(result.merged).toBe(false)
    expect(result.output).toContain(`mergeStateStatus is ${state}`)
    expect(rereads(result)).toBe(1)
  })

  it('等待前是 CLEAN、判定前變成 BLOCKED → 拒絕（不沿用舊值）', () => {
    const result = runFixture({ mergeStateSequence: ['BLOCKED'] }, ['--pr', '999', '--wait=1'])
    expect(result.status).toBe(1)
    expect(result.merged).toBe(false)
    expect(result.output).toContain('mergeStateStatus is BLOCKED')
  })

  // ── Codex R2 的反例 ──
  it.each([
    // #1139: missing / null are now rejected by the MERGE_STATE projection itself.
    ['缺欄位', { omit: true }, '$.mergeStateStatus 缺欄位'],
    ['null', { value: null }, '$.mergeStateStatus 應為字串，實際是null'],
    ['沒見過的值', { value: 'SOMETHING_NEW' }, 'mergeStateStatus is SOMETHING_NEW'],
  ])('重讀回來的 mergeStateStatus %s → 拒絕，不放行', (_, shape, message) => {
    const result = runFixture({ mergeStateShape: shape }, ['--pr', '999'])
    expect(result.status).toBe(1)
    expect(result.merged).toBe(false)
    expect(result.output).toContain(message)
  })

  it('沒有 --wait：重讀期間 base 前進 → 判定前再驗 ancestor，拒絕', () => {
    const result = runFixture(
      {
        mergeStateSequence: ['UNKNOWN', 'CLEAN'],
        git: { ancestorSequence: [true, false], behindSequence: ['0', '1'] },
      },
      ['--pr', '999']
    )
    expect(result.status).toBe(1)
    expect(result.merged).toBe(false)
    expect(result.output).toContain('origin/main is NOT an ancestor')
  })

  it('重讀時 gh 失敗 → REFUSED 並說明，不合', () => {
    const result = runFixture({ mergeStateGhFails: true }, ['--pr', '999'])
    expect(result.status).toBe(1)
    expect(result.merged).toBe(false)
    expect(result.output).toContain('REFUSED #999 — gh 讀取失敗：判定前重讀 mergeStateStatus')
  })

  it('--poll-once 的「只讀一次」只指 CI：pending 不讀 merge state、exit 3', () => {
    const pending = runFixture(
      {
        checkRuns: {
          check_runs: [successfulCheck({ status: 'in_progress', conclusion: null }), scopeCheck()],
        },
        mergeStateSequence: ['UNKNOWN'],
      },
      ['--pr', '999', '--poll-once', '--expect-head', HEAD]
    )
    expect(pending.status, pending.output).toBe(3)
    expect(rereads(pending)).toBe(0)
  })

  it('--poll-once settled 但 merge state 一直 UNKNOWN → 讀滿重讀次數後拒絕（不是只讀一次）', () => {
    const settled = runFixture({ mergeStateSequence: ['UNKNOWN'] }, [
      '--pr',
      '999',
      '--poll-once',
      '--expect-head',
      HEAD,
    ])
    expect(settled.status).toBe(1)
    expect(rereads(settled)).toBe(MERGE_STATE_REREADS + 1)
  })

  it('判定前 head 變了 → 拒絕，不拿舊 head 的綠燈合新 head', () => {
    const result = runFixture({ mergeStateHead: 'f'.repeat(40) }, ['--pr', '999'])
    expect(result.status).toBe(1)
    expect(result.merged).toBe(false)
    expect(result.output).toContain('PR head is now ffffffff')
  })
})

// ── #1139：讀取的有限重試、嚴格形狀、合併只送一次（design `.tmp/merge-pr-transient` R4–R24，Codex R25 GO）──
// 全部走真 subprocess＋假 gh（`fixture.routes`）：斷言的是 merge-pr 的 exit、輸出與呼叫序列，不是 fixture 自己。
describe('#1139 reads: bounded retry, strict shapes, one merge', () => {
  const SHA_C = 'c'.repeat(40)
  const VIEW = 'pr view headRefOid,baseRefName,headRefName,state,mergeable,mergeStateStatus'
  const IDENTITY = 'pr view headRefOid,baseRefOid'
  const AFTER = 'pr view state,mergeCommit'
  const TLS = 'Post "https://api.github.com/graphql": net/http: TLS handshake timeout'
  const RESET = 'read tcp 192.0.2.1:50000->140.82.112.6:443: read: connection reset by peer'
  const BACKSLASH = String.fromCharCode(92)

  const ok = (json) => ({ json })
  const raw = (text) => ({ raw: text })
  const fail = (stderr, exit = 1) => ({ exit, stderr })

  /** same routing as the fake gh, applied to the recorded argv */
  function routeOf(args) {
    if (args[0] === 'api' && args[1] === 'graphql') return 'graphql'
    if (args[0] === 'api' && String(args[1]).includes('/check-runs')) return 'check-runs'
    if (args[0] === 'api' && /\/status(\?|$)/.test(String(args[1]))) return 'status'
    if (args[0] === 'pr' && args[1] === 'view') return `pr view ${args[args.indexOf('--json') + 1]}`
    if (args[0] === 'pr' && args[1] === 'merge') return 'pr merge'
    return null
  }
  const callsTo = (result, key) => result.calls.filter((args) => routeOf(args) === key).length
  const mergeCalls = (result) => callsTo(result, 'pr merge')

  const customGit = {
    ancestor: true,
    baseHead: BASE,
    behind: '0',
    originUrl: `https://github.com/${CUSTOM_REPOSITORY}.git`,
  }
  const requireArgs = [
    '--pr',
    '999',
    '--repo',
    CUSTOM_REPOSITORY,
    '--require',
    'test',
    '--check-only',
  ]
  const runRequire = (rulesetStep) =>
    runFixture(
      {
        routes: { graphql: [rulesetStep] },
        checkRuns: { check_runs: [successfulCheck({ name: 'test' })] },
        git: customGit,
      },
      requireArgs
    )

  /** a ruleset response bound to 'server-required', mutated by `edit` */
  function ruleset(edit = () => {}) {
    const response = requiredRuleset(null, 'server-required')
    edit(response, response.data.repository.rulesets.nodes[0])
    return response
  }
  const params = (node) => node.rules.nodes[0].parameters

  function expectRefusedBeforePolicy(result) {
    expect(result.status, result.output).toBe(1)
    expect(result.output).toContain('REFUSED #999 — 回應形狀不對')
    expect(result.output).not.toContain('OK #999')
    expect(
      callsTo(result, 'check-runs'),
      'a malformed policy must stop before any check-run read'
    ).toBe(0)
    expect(mergeCalls(result)).toBe(0)
  }

  function expectShapeRefusalNoMerge(result, path) {
    expect(result.status, result.output).toBe(1)
    expect(result.output).toContain('REFUSED #999 — 回應形狀不對')
    if (path) expect(result.output).toContain(path)
    expect(result.output).not.toContain('OK #999')
    expect(mergeCalls(result)).toBe(0)
    expect(result.merged).toBe(false)
  }

  describe('A · a transient error is retried, then every normal guard still runs', () => {
    it('起手 pr view：TLS 瞬斷一次後成功', () => {
      const result = runFixture({ routes: { [VIEW]: [fail(TLS), ok(defaultFixture().view)] } })
      expect(result.status, result.output).toBe(0)
      expect(callsTo(result, VIEW)).toBe(2)
      expect(result.output).toContain('起手 pr view：暫時性網路錯誤（第 1 次')
      expect(result.output).toContain('OK #999')
    })

    it('ruleset：connection reset 兩次後成功（呼叫次數＝失敗數＋1）', () => {
      const result = runFixture({
        routes: { graphql: [fail(RESET), fail(RESET), ok(requiredRuleset())] },
      })
      expect(result.status, result.output).toBe(0)
      expect(callsTo(result, 'graphql')).toBe(3)
    })

    it('wait 身分讀取：gh: HTTP 503 一次後成功', () => {
      const result = runFixture(
        {
          routes: {
            [IDENTITY]: [fail('gh: HTTP 503'), ok({ headRefOid: HEAD, baseRefOid: BASE })],
          },
        },
        ['--pr', '999', '--check-only', '--wait=1']
      )
      expect(result.status, result.output).toBe(0)
      expect(callsTo(result, IDENTITY)).toBe(2)
    })

    it('重試成功後 head／base 保護照樣生效：讀回的是別的 head → head moved', () => {
      const result = runFixture(
        {
          routes: { [IDENTITY]: [fail(TLS), ok({ headRefOid: 'f'.repeat(40), baseRefOid: BASE })] },
        },
        ['--pr', '999', '--check-only', '--wait=1']
      )
      expect(result.status, result.output).toBe(1)
      expect(result.output).toContain('head moved while waiting')
    })

    it('判定 check-runs：(HTTP 502) 一次後成功', () => {
      const result = runFixture({
        routes: {
          'check-runs': [
            fail('gh: Server Error (HTTP 502)'),
            ok({ check_runs: [successfulCheck(), scopeCheck()], total_count: 2 }),
          ],
        },
      })
      expect(result.status, result.output).toBe(0)
      expect(callsTo(result, 'check-runs')).toBe(2)
    })

    it('合併後讀回：i/o timeout 一次後讀到 MERGED；pr merge 恰好一次', () => {
      const result = runFixture(
        {
          routes: {
            [AFTER]: [
              fail('dial tcp 140.82.112.6:443: i/o timeout'),
              ok({ state: 'MERGED', mergeCommit: { oid: SHA_C } }),
            ],
          },
        },
        ['--pr', '999']
      )
      expect(result.status, result.output).toBe(0)
      expect(result.output).toContain('[merge-pr] MERGED #999')
      expect(callsTo(result, AFTER)).toBe(2)
      expect(mergeCalls(result)).toBe(1)
    })
  })

  it.each([
    ['TLS handshake timeout（已觀察：#1136）', TLS],
    ['connection reset by peer（已觀察：#1233）', RESET],
    [
      'timeout awaiting response headers',
      'Get "https://api.github.com/x": net/http: timeout awaiting response headers',
    ],
    ['i/o timeout', 'dial tcp 140.82.112.6:443: i/o timeout'],
    ['(HTTP 502)', 'gh: Server Error (HTTP 502)'],
    ['gh: HTTP 503', 'gh: HTTP 503'],
    ['(HTTP 504)', 'gh: Gateway Timeout (HTTP 504)'],
  ])('B · 暫時性字樣 %s → 重試', (_label, stderr) => {
    const result = runFixture({ routes: { graphql: [fail(stderr), ok(requiredRuleset())] } })
    expect(result.status, result.output).toBe(0)
    expect(callsTo(result, 'graphql')).toBe(2)
  })

  it.each([
    ['404', fail('gh: Not Found (HTTP 404)'), 'gh exit 1：gh: Not Found (HTTP 404)'],
    [
      '一般 403（不是限流）',
      fail('gh: Resource not accessible by integration (HTTP 403)'),
      '(HTTP 403)',
    ],
    [
      'auth exit 4',
      fail('To get started with GitHub CLI, please run:  gh auth login', 4),
      '認證失敗（exit 4）',
    ],
    [
      '業務訊息裡的裸 503',
      fail('gh: validation failed: field 503 is not allowed (HTTP 422)'),
      '(HTTP 422)',
    ],
    ['單字 EOF', fail('gh: unexpected EOF'), 'gh: unexpected EOF'],
  ])('C · 永久錯誤 %s → 只呼叫一次、拒絕並保留原因', (_label, step, cause) => {
    const result = runFixture({ routes: { graphql: [step] } }, ['--pr', '999'])
    expect(result.status, result.output).toBe(1)
    expect(result.output).toContain('REFUSED #999 — gh 讀取失敗')
    expect(result.output).toContain(cause)
    expect(result.output).not.toContain('限流')
    expect(callsTo(result, 'graphql')).toBe(1)
    expect(callsTo(result, 'check-runs')).toBe(0)
    expect(mergeCalls(result)).toBe(0)
  })

  it.each([
    'gh: API rate limit exceeded for user ID 1. (HTTP 403)',
    'gh: You have exceeded a secondary rate limit. Please wait a few minutes. (HTTP 403)',
    'gh: HTTP 429',
  ])('D · 限流 %s → 只呼叫一次、說是限流', (stderr) => {
    const result = runFixture({ routes: { graphql: [fail(stderr)] } }, ['--pr', '999'])
    expect(result.status, result.output).toBe(1)
    expect(result.output).toContain('REFUSED #999 — 被 GitHub 限流')
    expect(callsTo(result, 'graphql')).toBe(1)
    expect(mergeCalls(result)).toBe(0)
  })

  it('E · 同一個讀取 4 次都是暫時錯誤 → 以「連續 4 次」拒絕（不是預算用完）', () => {
    const result = runFixture({ routes: { graphql: [fail(TLS)] } }, ['--pr', '999'])
    expect(result.status, result.output).toBe(1)
    expect(result.output).toContain('REFUSED #999 — 暫時性網路錯誤')
    expect(result.output).toContain('連續 4 次暫時性網路錯誤')
    expect(result.output).not.toContain('budget exhausted')
    expect(callsTo(result, 'graphql')).toBe(4)
    expect(mergeCalls(result)).toBe(0)
  })

  it('F · --poll-once：暫時錯誤用完 → exit 1，不是代表 pending 的 3', () => {
    const result = runFixture({ routes: { [IDENTITY]: [fail(RESET)] } }, [
      '--pr',
      '999',
      '--poll-once',
      '--expect-head',
      HEAD,
    ])
    expect(result.status, result.output).toBe(1)
    expect(result.output).toContain('REFUSED #999 — 暫時性網路錯誤')
    expect(result.output).not.toContain('PENDING')
    expect(callsTo(result, IDENTITY)).toBe(4)
  })

  describe('G · 等待中讀到壞形狀：是形狀錯，不是 moved／pending', () => {
    it('identity 的 headRefOid 是單元素陣列', () => {
      const result = runFixture(
        { routes: { [IDENTITY]: [ok({ headRefOid: [HEAD], baseRefOid: BASE })] } },
        ['--pr', '999', '--check-only', '--wait=1']
      )
      expectShapeRefusalNoMerge(result, '$.headRefOid')
      expect(result.output).not.toContain('head moved')
    })

    it('check_runs 不是陣列', () => {
      const result = runFixture({ routes: { 'check-runs': [ok({ check_runs: {} })] } }, [
        '--pr',
        '999',
        '--check-only',
        '--wait=1',
      ])
      expectShapeRefusalNoMerge(result, '$.check_runs')
      expect(result.output).not.toContain('exhausted')
    })
  })

  describe('H · 單一預算：重試與睡眠都扣它', () => {
    it('--wait=0.05（3 秒）＋ruleset 一直暫時錯誤 → 預算用完拒絕、沒有合併、不超時', () => {
      const started = Date.now()
      const result = runFixture(
        { routes: { graphql: [fail(TLS)] } },
        ['--pr', '999', '--wait=0.05'],
        {
          MERGE_PR_READ_RETRY_SLEEP_SECONDS: '2',
        }
      )
      const elapsed = Date.now() - started
      expect(result.status, result.output).toBe(1)
      expect(result.output).toContain('REFUSED #999 — 讀取預算用完')
      expect(result.output).toContain('--wait 0.05 分鐘')
      expect(callsTo(result, 'graphql')).toBeLessThan(4)
      expect(mergeCalls(result)).toBe(0)
      expect(elapsed).toBeLessThan(3000 + 2500)
    }, 15_000)

    it('沒有 --wait：MERGE_PR_READ_BUDGET_SECONDS 同樣是上限', () => {
      const started = Date.now()
      const result = runFixture({ routes: { graphql: [fail(TLS)] } }, ['--pr', '999'], {
        MERGE_PR_READ_BUDGET_SECONDS: '3',
        MERGE_PR_READ_RETRY_SLEEP_SECONDS: '2',
      })
      const elapsed = Date.now() - started
      expect(result.status, result.output).toBe(1)
      expect(result.output).toContain('REFUSED #999 — 讀取預算用完')
      expect(result.output).toContain('3 秒（沒有 --wait）')
      expect(mergeCalls(result)).toBe(0)
      expect(elapsed).toBeLessThan(3000 + 2500)
    }, 15_000)
  })

  describe('I · 合併只送一次，成敗只看讀回', () => {
    const mergeArgs = ['--pr', '999']

    it('gh pr merge 回 exit 1 但其實合了（回應丟失）→ 讀回 MERGED，exit 0', () => {
      const result = runFixture(
        {
          routes: {
            'pr merge': [
              { marker: true, exit: 1, stderr: 'gh: GraphQL: request failed after merge' },
            ],
          },
        },
        mergeArgs
      )
      expect(result.status, result.output).toBe(0)
      expect(result.output).toContain('[merge-pr] MERGED #999')
      expect(result.output).toContain('讀回已是 MERGED，以讀回為準')
      expect(mergeCalls(result)).toBe(1)
    })

    it('gh pr merge 回 exit 1 且沒合 → 讀回 3 次仍 OPEN，exit 1「未證實、不要重送」', () => {
      const result = runFixture(
        { routes: { 'pr merge': [{ exit: 1, stderr: 'gh: Pull request is not mergeable' }] } },
        mergeArgs
      )
      expect(result.status, result.output).toBe(1)
      expect(result.output).toContain('合併結果未證實；不要重送')
      expect(result.output).toContain('讀回 3 次仍是 OPEN')
      expect(result.output).toContain('gh pr merge 的原始回應（未驗證）：exit 1')
      expect(result.output).not.toContain('[merge-pr] MERGED')
      expect(callsTo(result, AFTER)).toBe(3)
      expect(mergeCalls(result)).toBe(1)
    })

    it.each([
      ['讀回一直暫時錯誤', fail(TLS)],
      ['讀回不是 JSON', raw('<html>bad gateway</html>')],
      ['讀回缺 state', ok({ mergeCommit: null })],
    ])(
      'merge 回 0、stdout 說合了，但%s → exit 1，成功字樣只出現在「未驗證」那行',
      (_label, step) => {
        const result = runFixture(
          { routes: { 'pr merge': [{ raw: 'Merged pull request #999\n' }], [AFTER]: [step] } },
          mergeArgs
        )
        expect(result.status, result.output).toBe(1)
        expect(result.output).toContain('合併結果未證實；不要重送')
        expect(result.output).not.toContain('[merge-pr] MERGED')
        const claims = result.output
          .split('\n')
          .filter((line) => line.includes('Merged pull request'))
        expect(claims.length).toBeGreaterThan(0)
        for (const line of claims) expect(line).toContain('（未驗證）')
        expect(mergeCalls(result)).toBe(1)
      }
    )

    it('OPEN 之後才收斂成 MERGED → exit 0，仍只送一次', () => {
      const result = runFixture(
        {
          routes: {
            [AFTER]: [
              ok({ state: 'OPEN', mergeCommit: null }),
              ok({ state: 'MERGED', mergeCommit: { oid: SHA_C } }),
            ],
          },
        },
        mergeArgs
      )
      expect(result.status, result.output).toBe(0)
      expect(callsTo(result, AFTER)).toBe(2)
      expect(mergeCalls(result)).toBe(1)
    })

    it('讀回 CLOSED → exit 1「PR 已關閉，沒有合併」', () => {
      const result = runFixture(
        { routes: { [AFTER]: [ok({ state: 'CLOSED', mergeCommit: null })] } },
        mergeArgs
      )
      expect(result.status, result.output).toBe(1)
      expect(result.output).toContain('PR 已關閉，沒有合併')
      expect(result.output).not.toContain('[merge-pr] MERGED')
      expect(mergeCalls(result)).toBe(1)
    })

    it('剩餘預算不足 30 秒 → 不送合併、也不印 OK；--check-only 不受這條限制', () => {
      const env = { MERGE_PR_READ_BUDGET_SECONDS: '20' }
      const merge = runFixture({}, mergeArgs, env)
      expect(merge.status, merge.output).toBe(1)
      expect(merge.output).toContain('剩餘預算不足 30 秒，不送出合併')
      expect(merge.output).not.toContain('OK #999')
      expect(mergeCalls(merge)).toBe(0)

      const checkOnly = runFixture({}, ['--pr', '999', '--check-only'], env)
      expect(checkOnly.status, checkOnly.output).toBe(0)
    })

    it('讀回 MERGED 之後才印 gh 的原文，而且在 [merge-pr] MERGED 之前', () => {
      const said = '✓ Squashed and merged pull request #999 (fixture)'
      const result = runFixture(
        { routes: { 'pr merge': [{ marker: true, raw: `${said}\n` }] } },
        mergeArgs
      )
      expect(result.status, result.output).toBe(0)
      const printed = result.output.indexOf(said)
      expect(printed).toBeGreaterThanOrEqual(0)
      expect(printed).toBeLessThan(result.output.indexOf('[merge-pr] MERGED'))
    })

    // 預算原本 33 秒＝送出前只有 3 秒餘裕：CI 的 VM 一慢就在送出前被「剩餘不足 30 秒」擋掉，
    // 測不到逾時那條路（PR #1255 run 37245083372 attempt 2）。給 15 秒餘裕；卡住 50 秒仍長過合併逾時（≤30 秒）
    describe('合併呼叫逾時（預算 45 秒：比固定的 30 秒下限多 15 秒餘裕，合併呼叫逾時＝剩餘−15 秒）', () => {
      const env = { MERGE_PR_READ_BUDGET_SECONDS: '45' }

      it('合了但回應卡住 → 逾時中止、讀回 MERGED → exit 0，stdout／stderr 一個片段都不印（R27 ②′）', () => {
        const result = runFixture(
          {
            routes: {
              'pr merge': [
                {
                  marker: true,
                  raw: 'partial-output',
                  stderr: 'PARTIAL_STDERR_MARK',
                  sleepMs: 50_000,
                },
              ],
            },
          },
          mergeArgs,
          env
        )
        expect(result.status, result.output).toBe(0)
        expect(result.output).toContain(
          'gh pr merge 逾時被中止，輸出沒有完整保留；合併已由讀回確認'
        )
        expect(result.output).not.toContain('partial-output')
        expect(result.output).not.toContain('PARTIAL_STDERR_MARK')
        expect(mergeCalls(result)).toBe(1)
      }, 75_000)

      it('沒合、回應卡住 → 逾時中止、讀回 OPEN×3 → exit 1 未證實', () => {
        const result = runFixture(
          { routes: { 'pr merge': [{ raw: 'partial-output', sleepMs: 50_000 }] } },
          mergeArgs,
          env
        )
        expect(result.status, result.output).toBe(1)
        expect(result.output).toContain('合併結果未證實；不要重送')
        expect(result.output).toContain('（逾時中止）')
        // 逾時之後要真的讀回三次、三次都是 OPEN——只讀一次就把預算耗盡也會印「未證實」（Codex #37 R1-F1）
        expect(callsTo(result, AFTER)).toBe(3)
        expect(result.output).toContain('[merge-pr] 原因：讀回 3 次仍是 OPEN')
        expect(mergeCalls(result)).toBe(1)
      }, 75_000)
    })

    it('gh pr merge 吐 17 MB → 讀回 MERGED，exit 0，只說「沒有完整保留」不印任何片段', () => {
      const result = runFixture(
        { routes: { 'pr merge': [{ marker: true, repeat: 17 * 1024 * 1024 }] } },
        mergeArgs
      )
      expect(result.status, result.output.slice(-2000)).toBe(0)
      expect(result.output).toContain(
        'gh pr merge 的輸出沒有完整保留（超過 16 MB 上限，或程序沒有正常結束）；合併已由讀回確認'
      )
      expect(result.output.length).toBeLessThan(100_000)
      expect(mergeCalls(result)).toBe(1)
    }, 30_000)
  })

  describe('J · ruleset 的任何形狀錯誤都不會變成「空政策＋--require 放行」', () => {
    // R11 的原文 payload：rulesets 裡 nodes 出現兩次，前者有 server-required、後者空。
    const DUP_NODES =
      '{"data":{"repository":{"rulesets":{"pageInfo":{"hasNextPage":false},"nodes":[{"enforcement":"ACTIVE",' +
      '"rules":{"pageInfo":{"hasNextPage":false},"nodes":[{"parameters":{"__typename":"RequiredStatusChecksParameters",' +
      '"requiredStatusChecks":[{"context":"server-required","integrationId":null}]}}]}}],"nodes":[]}}}}'
    // 第二個鍵在原始 JSON 裡是 nodes（一個反斜線），解碼後才等於 nodes（Codex R13／R15／R17）。
    const ESCAPED_DUP = DUP_NODES.replace('],"nodes":[]', `],"n${BACKSLASH}u006fdes":[]`)

    it('witness 本身有牙：兩個 payload 用 JSON.parse 讀都會變成空政策', () => {
      expect(ESCAPED_DUP).toContain(`${BACKSLASH}u006f`)
      expect(ESCAPED_DUP).not.toBe(DUP_NODES)
      for (const text of [DUP_NODES, ESCAPED_DUP]) {
        expect(JSON.parse(text).data.repository.rulesets.nodes).toEqual([])
      }
    })

    const withId = (lexeme) =>
      JSON.stringify(
        ruleset((_r, node) => (params(node).requiredStatusChecks[0].integrationId = '__ID__'))
      ).replace('"__ID__"', lexeme)

    it.each([
      [
        'rulesets.nodes: [null]',
        ok({ data: { repository: { rulesets: { pageInfo: LAST_PAGE, nodes: [null] } } } }),
      ],
      ['ACTIVE 的 rules.nodes: [null]', ok(ruleset((_r, node) => (node.rules.nodes = [null])))],
      [
        'context 是空白',
        ok(ruleset((_r, node) => (params(node).requiredStatusChecks[0].context = '  '))),
      ],
      ['缺 enforcement', ok(ruleset((_r, node) => delete node.enforcement))],
      ['parameters: {}', ok(ruleset((_r, node) => (node.rules.nodes[0].parameters = {})))],
      [
        'OtherParameters 卻帶 requiredStatusChecks',
        ok(ruleset((_r, node) => (params(node).__typename = 'OtherParameters'))),
      ],
      [
        '__typename 尾端空白',
        ok(ruleset((_r, node) => (params(node).__typename = 'RequiredStatusChecksParameters '))),
      ],
      ['ruleset node 多一個鍵', ok(ruleset((_r, node) => (node.name = 'main')))],
      [
        'rulesets 還有下一頁',
        ok(ruleset((r) => (r.data.repository.rulesets.pageInfo = { hasNextPage: true }))),
      ],
      [
        'rules 還有下一頁',
        ok(ruleset((_r, node) => (node.rules.pageInfo = { hasNextPage: true }))),
      ],
      ['缺 pageInfo', ok(ruleset((r) => delete r.data.repository.rulesets.pageInfo))],
      ['頂層同時有 data 與 errors', ok({ ...ruleset(), errors: [{ message: 'partial result' }] })],
      ['repository: null', ok({ data: { repository: null } })],
      [
        'nodes 不是陣列',
        ok({ data: { repository: { rulesets: { pageInfo: LAST_PAGE, nodes: {} } } } }),
      ],
      ['不是 JSON', raw('<html>bad gateway</html>')],
      ['extensions 不是物件', ok({ ...ruleset(), extensions: 'x' })],
      ['頂層多一個鍵', ok({ ...ruleset(), foo: 1 })],
      [
        'integrationId 是字串',
        ok(ruleset((_r, node) => (params(node).requiredStatusChecks[0].integrationId = '15368'))),
      ],
      [
        'integrationId 超過 32 位元',
        ok(
          ruleset((_r, node) => (params(node).requiredStatusChecks[0].integrationId = 2147483648))
        ),
      ],
      ['integrationId 15368.0000000000001（原始 lexeme）', raw(withId('15368.0000000000001'))],
      ['integrationId 1e0（原始 lexeme）', raw(withId('1e0'))],
      ['nodes 鍵重複（原始 bytes）', raw(DUP_NODES)],
      ['用跳脫寫的重複鍵（原始 bytes）', raw(ESCAPED_DUP)],
    ])('%s ＋ --require test → 拒絕，沒有 check-runs、沒有 merge', (_label, step) => {
      expectRefusedBeforePolicy(runRequire(step))
    })

    it.each([
      ['nodes 鍵重複', DUP_NODES],
      ['用跳脫寫的重複鍵', ESCAPED_DUP],
    ])('%s：拒絕的理由是「重複鍵」，不是靠精確鍵集合碰巧擋下', (_label, text) => {
      // Without escape decoding, `n\u006fdes` would differ from `nodes` and only the exact-key rule
      // would stop it ("多了沒宣告的鍵") — the same exit for the wrong reason (self-mutation M11).
      const result = runRequire(raw(text))
      expectRefusedBeforePolicy(result)
      expect(result.output).toContain('"nodes" 重複')
      expect(result.output).not.toContain('多了沒宣告的鍵')
    })

    // Codex R31_D: only EVALUATE was here, so an enum that dropped the valid DISABLED refused the whole policy unseen
    it.each(['EVALUATE', 'DISABLED'])(
      '對照：明確的 %s ruleset 帶 required check ＋ --require → 照有效空政策走 explicit',
      (enforcement) => {
        const result = runRequire(ok(ruleset((_r, node) => (node.enforcement = enforcement))))
        expect(result.status, result.output).toBe(0)
        expect(result.output).toContain('declares no required check')
        expect(result.output).toContain('required check(s) green on this exact SHA: test')
        expect(result.output).toContain('[merge-pr] OK #999')
      }
    )

    it('對照：頂層帶 extensions 物件＋精確形狀 → 照 ruleset 收集', () => {
      const result = runRequire(
        ok({ ...requiredRuleset(EXPECTED_APP_ID, 'test'), extensions: { cost: 1 } })
      )
      expect(result.status, result.output).toBe(0)
      expect(result.output).not.toContain('declares no required check')
      expect(result.output).toContain('required check(s) green on this exact SHA: test')
    })
  })

  describe('K · REST 回應的錯型值不會被轉型成同名、已完成或成功', () => {
    const mergeArgs = ['--pr', '999']
    const runsWithMarker = (marker, lexeme, extra = {}) =>
      JSON.stringify({
        check_runs: [successfulCheck({ app: { id: '__ID__' }, ...extra }), scopeCheck()],
      }).replace(`"${marker}"`, lexeme)

    it.each([
      [
        'App 綁定的 run，app.id 是字串 "15368"',
        ok({ check_runs: [successfulCheck({ app: { id: '15368' } }), scopeCheck()] }),
        '$.check_runs[0].app.id',
      ],
      [
        'app.id 是 ["15368"]（會進 observedApps 診斷的那條）',
        ok({ check_runs: [successfulCheck({ app: { id: ['15368'] } }), scopeCheck()] }),
        '$.check_runs[0].app.id',
      ],
      [
        'app.id 15368.0000000000001（原始 lexeme）',
        raw(runsWithMarker('__ID__', '15368.0000000000001')),
        '$.check_runs[0].app.id',
      ],
      [
        'status ["completed"]＋conclusion ["success"]',
        ok({
          check_runs: [
            successfulCheck({ status: ['completed'], conclusion: ['success'] }),
            scopeCheck(),
          ],
        }),
        '$.check_runs[0].status',
      ],
      [
        'name ["pr-scope"]',
        ok({ check_runs: [successfulCheck(), scopeCheck({ name: ['pr-scope'] })] }),
        '$.check_runs[1].name',
      ],
      [
        '同名兩筆：最新是 failure，舊 success 的 completed_at 是陣列（會被讀成 2099 年）',
        ok({
          check_runs: [
            successfulCheck({
              id: 202,
              conclusion: 'failure',
              started_at: '2026-07-29T02:00:00Z',
              completed_at: '2026-07-29T02:05:00Z',
            }),
            successfulCheck({ id: 101, completed_at: ['2099-01-01T00:00:00Z'] }),
            scopeCheck(),
          ],
        }),
        '$.check_runs[1].completed_at',
      ],
      ['check-runs 根值是陣列', ok([]), '$ 應為物件'],
      [
        'check_runs 鍵重複（原始 bytes）',
        raw(`{"check_runs":${JSON.stringify([successfulCheck(), scopeCheck()])},"check_runs":[]}`),
        '"check_runs" 重複',
      ],
    ])('check-runs：%s → 形狀錯，不合併', (_label, step, path) => {
      expectShapeRefusalNoMerge(runFixture({ routes: { 'check-runs': [step] } }, mergeArgs), path)
    })

    it('status／conclusion 是陣列時 --poll-once 也是 exit 1（不是 3、不是 settled）', () => {
      const result = runFixture(
        {
          routes: {
            'check-runs': [
              ok({
                check_runs: [
                  successfulCheck({ status: ['completed'], conclusion: ['success'] }),
                  scopeCheck(),
                ],
              }),
            ],
          },
        },
        ['--pr', '999', '--poll-once', '--expect-head', HEAD]
      )
      expectShapeRefusalNoMerge(result, '$.check_runs[0].status')
      expect(result.output).not.toContain('PENDING')
      expect(result.output).not.toContain('--poll-once: required checks settled')
    })

    it.each([
      [
        'statuses[0].context 是 ["pr-scope"]',
        ok({
          state: 'success',
          statuses: [
            {
              id: 1,
              context: ['pr-scope'],
              state: 'success',
              created_at: '2026-07-29T01:00:00Z',
              updated_at: '2026-07-29T01:00:00Z',
            },
          ],
        }),
        '$.statuses[0].context',
      ],
      ['commit status 根值是陣列', ok([]), '$ 應為物件'],
    ])('commit status：%s → 形狀錯，不合併', (_label, step, path) => {
      expectShapeRefusalNoMerge(runFixture({ routes: { status: [step] } }, mergeArgs), path)
    })

    it.each([
      ['headRefOid 是單元素陣列', [HEAD]],
      ['headRefOid 只有 39 位', 'a'.repeat(39)],
      ['headRefOid 是大寫', HEAD.toUpperCase()],
    ])('起手 pr view：%s → 形狀錯，不合併', (_label, headRefOid) => {
      const result = runFixture(
        { routes: { [VIEW]: [ok({ ...defaultFixture().view, headRefOid })] } },
        mergeArgs
      )
      expectShapeRefusalNoMerge(result, '$.headRefOid')
      expect(callsTo(result, 'graphql')).toBe(0)
    })

    it.each([
      ['根值是字串 "x"', raw('"x"'), '$ 應為物件'],
      [
        'headRefOid 鍵重複（原始 bytes）',
        raw(
          `{"headRefOid":"${HEAD}","headRefOid":"${'f'.repeat(40)}","baseRefName":"main","headRefName":"x",` +
            '"state":"OPEN","mergeable":"MERGEABLE","mergeStateStatus":"CLEAN"}'
        ),
        '"headRefOid" 重複',
      ],
    ])('起手 pr view：%s → 形狀錯', (_label, step, path) => {
      expectShapeRefusalNoMerge(runFixture({ routes: { [VIEW]: [step] } }, mergeArgs), path)
    })

    it('對照：check-run 底下多一個沒被用到的小數欄位 → 照常合併（不是見到小數就整份拒絕）', () => {
      const text = JSON.stringify({
        check_runs: [
          successfulCheck({ score: '__SCORE__', output: { title: 'fine' } }),
          scopeCheck(),
        ],
        total_count: 2,
      }).replace('"__SCORE__"', '0.5')
      const result = runFixture({ routes: { 'check-runs': [raw(text)] } }, mergeArgs)
      expect(result.status, result.output).toBe(0)
      expect(result.merged).toBe(true)
    })
  })
})

// ── #1139 Codex R27：固定 30／15、時間變數先驗、清單完整性、合併原文逐位元組 ──
describe('#1139 R27 fixes', () => {
  const TLS = 'Post "https://api.github.com/graphql": net/http: TLS handshake timeout'
  const ok = (json) => ({ json })
  const fail = (stderr, exit = 1) => ({ exit, stderr })
  const mergeArgs = ['--pr', '999']
  const routeCalls = (result, predicate) => result.calls.filter(predicate).length
  const mergeCalls = (result) => routeCalls(result, (a) => a[0] === 'pr' && a[1] === 'merge')
  const checkRunCalls = (result) =>
    routeCalls(result, (a) => a[0] === 'api' && String(a[1]).includes('/check-runs'))

  describe('the 30 / 15 floor cannot be switched off from the environment (R27 #2)', () => {
    it.each([
      ['NaN', 'NaN'],
      ['zero', '0'],
      ['negative', '-5'],
    ])(
      'MERGE_PR_MERGE_MIN_REMAINING_SECONDS=%s is ignored: a 5-second budget still refuses to merge',
      (_l, value) => {
        const result = runFixture({}, mergeArgs, {
          MERGE_PR_READ_BUDGET_SECONDS: '5',
          MERGE_PR_MERGE_MIN_REMAINING_SECONDS: value,
          MERGE_PR_MERGE_READBACK_RESERVE_SECONDS: value,
        })
        expect(result.status, result.output).toBe(1)
        expect(result.output).toContain('剩餘預算不足 30 秒，不送出合併')
        expect(mergeCalls(result)).toBe(0)
      }
    )

    it.each([
      ['MERGE_PR_READ_BUDGET_SECONDS', 'NaN'],
      ['MERGE_PR_READ_BUDGET_SECONDS', '0'],
      ['MERGE_PR_READ_BUDGET_SECONDS', ''],
      ['MERGE_PR_READ_RETRY_SLEEP_SECONDS', 'abc'],
      ['MERGE_PR_READ_RETRY_SLEEP_SECONDS', '-1'],
      ['MERGE_PR_WAIT_SLEEP_SECONDS', 'Infinity'],
      ['MERGE_PR_MERGE_STATE_SLEEP_SECONDS', 'x'],
      ['MERGE_PR_AFTER_MERGE_SLEEP_SECONDS', '-1'],
    ])('%s=%s is a configuration error before any GitHub read', (name, value) => {
      const result = runFixture({}, mergeArgs, { [name]: value })
      expect(result.status, result.output).toBe(1)
      expect(result.output).toContain(`[merge-pr] ${name} must be a`)
      expect(result.calls).toEqual([])
    })
  })

  describe('a list page that is not the whole list is refused (R27 #11)', () => {
    const runs = (extra) => ({ check_runs: [successfulCheck(), scopeCheck()], ...extra })
    it.each([
      ['more runs than this page (3 / read 2)', ok(runs({ total_count: 3 }))],
      ['fewer runs than this page (1 / read 2)', ok(runs({ total_count: 1 }))],
      ['a negative count', ok(runs({ total_count: -1 }))],
      ['a count that is a string', ok(runs({ total_count: '2' }))],
      ['no count at all', ok(runs({}))],
    ])('check-runs: %s → exit 1, no merge', (_label, step) => {
      const result = runFixture({ routes: { 'check-runs': [step] } }, mergeArgs)
      expect(result.status, result.output).toBe(1)
      expect(result.output).toContain('REFUSED #999 — 回應形狀不對')
      expect(mergeCalls(result)).toBe(0)
    })

    it('commit status: 31 contexts but 30 on this page → exit 1, no merge', () => {
      const statuses = Array.from({ length: 30 }, (_, i) => ({
        id: 1000 + i,
        context: `other-${i}`,
        state: 'success',
        created_at: '2026-07-29T01:00:00Z',
        updated_at: '2026-07-29T01:00:00Z',
      }))
      const result = runFixture(
        { routes: { status: [ok({ state: 'success', statuses, total_count: 31 })] } },
        mergeArgs
      )
      expect(result.status, result.output).toBe(1)
      expect(result.output).toContain('total_count 31 與這一頁的 30 筆不符')
      expect(mergeCalls(result)).toBe(0)
    })

    it('--poll-once with an incomplete check-runs page exits 1, not the pending 3', () => {
      const result = runFixture({ routes: { 'check-runs': [ok(runs({ total_count: 5 }))] } }, [
        '--pr',
        '999',
        '--poll-once',
        '--expect-head',
        HEAD,
      ])
      expect(result.status, result.output).toBe(1)
      expect(result.output).toContain('wait check-runs：total_count 5')
      expect(result.output).not.toContain('PENDING')
      expect(checkRunCalls(result)).toBe(1)
      expect(mergeCalls(result)).toBe(0)
    })

    it('controls: a complete page merges — 0 / 0 statuses and 2 / 2 runs', () => {
      const result = runFixture(
        {
          routes: {
            'check-runs': [ok(runs({ total_count: 2 }))],
            status: [ok({ state: 'pending', statuses: [], total_count: 0 })],
          },
        },
        mergeArgs
      )
      expect(result.status, result.output).toBe(0)
      expect(mergeCalls(result)).toBe(1)
      expect(result.calls.find((a) => String(a[1]).endsWith('/status?per_page=100'))).toBeTruthy()
    })
  })

  // Codex R29 Q04: the field's type is fixed by the contract, not by how the schema happens to declare it
  it('a null baseRefName in the first pr view is refused before any policy read, and nothing is merged', () => {
    const view = { ...defaultFixture().view, baseRefName: null }
    const result = runFixture(
      {
        routes: {
          'pr view headRefOid,baseRefName,headRefName,state,mergeable,mergeStateStatus': [ok(view)],
        },
      },
      mergeArgs
    )
    expect(result.status, result.output).toBe(1)
    expect(result.output).toContain('REFUSED #999 — 回應形狀不對')
    expect(result.output).toContain('$.baseRefName')
    expect(routeCalls(result, (a) => a[0] === 'api' && a[1] === 'graphql')).toBe(0)
    expect(mergeCalls(result)).toBe(0)
  })

  describe('gh pr merge output after a confirmed merge is printed byte for byte (R27 E′)', () => {
    it('stdout keeps its trailing tab, space and two newlines; stderr keeps its trailing spaces', () => {
      const stdoutRaw = 'R27_COMPLETE_OUTPUT\t \n\n'
      const result = runFixture(
        { routes: { 'pr merge': [{ marker: true, raw: stdoutRaw, stderr: 'gh notice: kept  ' }] } },
        mergeArgs
      )
      expect(result.status, result.output).toBe(0)
      expect(result.stdout).toContain(`${stdoutRaw}[merge-pr] MERGED #999`)
      expect(result.stderr).toContain('gh notice: kept  \n')
    })

    it('a whitespace-only stdout is printed too, not dropped', () => {
      const result = runFixture(
        { routes: { 'pr merge': [{ marker: true, raw: '   \n' }] } },
        mergeArgs
      )
      expect(result.status, result.output).toBe(0)
      expect(result.stdout).toContain('   \n[merge-pr] MERGED #999')
    })

    it('a non-zero exit with a confirmed merge names the status, not a stderr line', () => {
      const result = runFixture(
        { routes: { 'pr merge': [{ marker: true, exit: 1, stderr: 'ONLY_IN_RAW_STDERR' }] } },
        mergeArgs
      )
      expect(result.status, result.output).toBe(0)
      expect(result.stdout).toContain('gh pr merge 回 exit 1；讀回已是 MERGED，以讀回為準')
      expect(result.stdout).not.toContain('ONLY_IN_RAW_STDERR')
      expect(result.stderr).toContain('ONLY_IN_RAW_STDERR\n')
    })
  })
})

describe('durable overlap refusal producer', () => {
  it.each([
    { prPaths: ['src/a.js'], mainPaths: ['src/a.js'] },
    { prPaths: ['package.json'], mainPaths: ['src/b.js'] },
  ])('writes a pinned machine receipt only for actual overlap %j', async (paths) => {
    const path = join(legacyRoot, '.tmp', 'overlap-refusal.json')
    rmSync(path, { force: true })
    const result = await activeFixture({ git: { ancestor: false, ...paths } }, [
      '--pr',
      '999',
      '--poll-once',
      '--expect-head',
      HEAD,
      '--overlap-receipt',
      path,
    ])
    expect(result.status, result.output).toBe(1)
    expect(result.merged).toBe(false)
    const proof = JSON.parse(readFileSync(path, 'utf8'))
    expect(proof).toMatchObject({
      schema: 'optimistic-overlap-refusal/v1',
      repo: DEFAULT_REPOSITORY,
      pr: 999,
      head: HEAD,
      main: BASE,
      base: 'main',
      branch: defaultFixture().view.headRefName,
      proof: { ok: false, mode: 'optimistic', head: HEAD, main: BASE },
    })
    expect(proof.proof.overlap.length + proof.proof.global.length).toBeGreaterThan(0)
  })
  it('never emits an overlap receipt for a failed required check', async () => {
    const path = join(legacyRoot, '.tmp', 'ci-only-refusal.json')
    rmSync(path, { force: true })
    const result = await activeFixture(
      { checkRuns: { check_runs: [successfulCheck({ conclusion: 'failure' }), scopeCheck()] } },
      ['--pr', '999', '--poll-once', '--expect-head', HEAD, '--overlap-receipt', path]
    )
    expect(result.status, result.output).toBe(1)
    expect(existsSync(path)).toBe(false)
    expect(result.merged).toBe(false)
  })
  it('rejects receipt paths outside the fixed toolroot before GitHub reads', () => {
    const result = runFixture({}, [
      '--pr',
      '999',
      '--poll-once',
      '--expect-head',
      HEAD,
      '--overlap-receipt',
      '/tmp/untrusted-overlap.json',
    ])
    expect(result.status).toBe(1)
    expect(result.output).toContain('trusted toolroot .tmp')
    expect(result.calls).toEqual([])
  })
})

describe('R2 source refusal and non-main scope boundaries', () => {
  it('M30 activated P1 release target remains strict and cannot use a disjoint exception', async () => {
    const r = await activeFixture(
      {
        view: { ...defaultFixture().view, baseRefName: 'release' },
        git: { ancestor: false, prPaths: ['src/a.js'], mainPaths: ['src/b.js'] },
      },
      ['--pr', '999']
    )
    expect(r.status, r.output).toBe(1)
    expect(r.output).toContain('NOT an ancestor')
    expect(r.gitCalls.some((args) => args[0] === 'merge-base' && args.includes('--all'))).toBe(
      false
    )
    expect(r.merged).toBe(false)
  })
  it.each([{ mergeBases: ['c'.repeat(40), 'd'.repeat(40)] }, { fetchFails: true }])(
    'M17 unavailable proof never creates a durable overlap receipt: %j',
    async (git) => {
      const path = join(legacyRoot, '.tmp', 'unavailable-proof-refusal.json')
      rmSync(path, { force: true })
      const r = await activeFixture({ git: { ancestor: false, ...git } }, [
        '--pr',
        '999',
        '--poll-once',
        '--expect-head',
        HEAD,
        '--overlap-receipt',
        path,
      ])
      expect(r.status, r.output).toBe(1)
      expect(existsSync(path)).toBe(false)
      expect(r.merged).toBe(false)
    }
  )
})

it.each(['.github/workflows/ci.yml', 'config/ci-verify-local-steps.json'])(
  'profile drift blocks even an ancestor-contained exact head: %s',
  async (path) => {
    const currentMainBytes = readFileSync(join(legacyRoot, path), 'utf8') + '\n'
    const r = await activeFixture(
      { git: { ancestor: true, toolMainBytes: { [path]: currentMainBytes } } },
      ['--pr', '999']
    )
    expect(r.status, r.output).toBe(1)
    expect(r.output).toContain('main CI profile differs from pinned watch: ' + path)
    expect(r.merged).toBe(false)
  }
)

describe('active fixture lease lifecycle', () => {
  it.each(['.github/workflows/ci.yml', 'config/ci-verify-local-steps.json'])(
    'profile drift after a competing probe held the lease still exits 1: %s',
    async (path) => {
      const currentMainBytes = readFileSync(join(legacyRoot, path), 'utf8') + '\n'
      const r = await activeFixture(
        { git: { ancestor: true, toolMainBytes: { [path]: currentMainBytes } } },
        ['--pr', '999'],
        { contendedWatch: true }
      )
      expect(r.waitEvidence).toEqual({
        primaryPid: expect.any(Number),
        contenderPid: expect.any(Number),
        wchan: expect.stringMatching(/^(locks_lock_inode_wait|flock_lock_inode_wait)$/),
      })
      expect(r.waitEvidence.primaryPid).not.toBe(r.waitEvidence.contenderPid)
      expect(r.status, r.output).toBe(1)
      expect(r.output).toContain('main CI profile differs from pinned watch: ' + path)
      expect(r.merged).toBe(false)
    }
  )
  it.each([0, 7])(
    'rejects a primary that exits %i before readiness with its exit diagnostic',
    async (code) => {
      await expect(
        activeFixture({}, ['--pr', '999'], {
          watcher: { command: [process.execPath, '-e', `process.exit(${code})`] },
        })
      ).rejects.toThrow(
        new RegExp(
          `^fixture lease startup failed: pid=\\d+ exit=${code} signal=null ready=false error=none$`
        )
      )
    }
  )
  it('rejects a primary that never publishes readiness', async () => {
    await expect(
      activeFixture({}, ['--pr', '999'], {
        watcher: {
          command: [process.execPath, '-e', 'setTimeout(() => {}, 120000)'],
          timeoutMs: 100,
        },
      })
    ).rejects.toThrow(
      /^fixture lease readiness timeout: fixture lease startup failed:.*ready=false error=none$/
    )
  })
  it('reports an early contended primary failure without an unhandled rejection', async () => {
    const unhandled = []
    const capture = (error) => unhandled.push(error)
    process.on('unhandledRejection', capture)
    try {
      await expect(
        activeFixture({}, ['--pr', '999'], {
          contendedWatch: true,
          watcher: { onSpawn: (child) => process.kill(-child.pid, 'SIGKILL') },
        })
      ).rejects.toThrow(/primary exited before lock|fixture lease startup failed/)
      await new Promise(setImmediate)
      expect(unhandled).toEqual([])
    } finally {
      process.off('unhandledRejection', capture)
    }
  })
  it('keeps the safety refusal for a primary that dies after readiness', async () => {
    const r = await activeFixture({}, ['--pr', '999'], { deadWatcher: true })
    expect(r.status, r.output).toBe(4)
    expect(r.output).toContain('kill ESRCH')
    expect(r.merged).toBe(false)
  })
  it('keeps the safety refusal for a live heartbeat without a held lease', async () => {
    const r = await activeFixture({}, ['--pr', '999'], { releaseWatchLease: true })
    expect(r.status, r.output).toBe(4)
    expect(r.output).toContain('main safety kernel watch lease is not held')
    expect(r.merged).toBe(false)
  })
  it('keeps the stale heartbeat refusal with a live holder', async () => {
    const r = await activeFixture({}, ['--pr', '999'], { heartbeatAgeMs: 90001 })
    expect(r.status, r.output).toBe(4)
    expect(r.output).toContain('heartbeat missing, stale, or mismatched')
    expect(r.merged).toBe(false)
  })
})

describe('actual merge CLI lane admission and source identity', { timeout: 60_000 }, () => {
  async function withLane(
    owner,
    fn,
    mode = 'PASS',
    pending = false,
    unbound = false,
    boundHead = HEAD
  ) {
    const store = new LaneStore({
      path: join(legacyRoot, '.git/global-path-lane/state.json'),
      safety: () => ({ release() {} }),
      verifyMain: () => true,
    })
    try {
      store.init()
      const a = store.reserve(
        { pr: 123, head: BASE, bodyDigest: laneHash('approved source') },
        BASE,
        '/fixture-attempt',
        undefined,
        mode,
        undefined,
        boundHead
      )
      if (!unbound)
        store.bind(a.lane.generation, {
          pr: owner,
          head: boundHead,
          bodyDigest: laneHash('candidate'),
          machineDigest: laneHash('proof'),
        })
      if (mode === 'PASS' && !pending)
        store.activate(a.lane.generation, { pr: owner, head: HEAD, main: BASE }, { armed: true })
      return await fn(store)
    } finally {
      rmSync(join(legacyRoot, '.git/global-path-lane'), { recursive: true, force: true })
    }
  }
  it('published but unbound prepared head cannot use the ordinary merge path', () =>
    withLane(
      999,
      async (store) => {
        const before = store.inspect().digest
        const r = await activeFixture({}, ['--pr', '999'], { canonical: true })
        expect(r.status, r.output).toBe(5)
        expect(r.merged).toBe(false)
        expect(store.inspect().digest).toBe(before)
        expect(store.inspect().state.active).toBeNull()
      },
      'PASS',
      true,
      true
    ))
  it('bound replacement changed head cannot use the ordinary merge CLI', () =>
    withLane(
      999,
      async (store) => {
        const before = store.inspect().digest
        const r = await activeFixture({}, ['--pr', '999'], { canonical: true })
        expect(r.status, r.output).toBe(5)
        expect(r.output).toContain('registered replacement head changed')
        expect(r.merged).toBe(false)
        expect(store.inspect().digest).toBe(before)
        expect(store.inspect().state.active).toBeNull()
      },
      'PASS',
      true,
      false,
      'c'.repeat(40)
    ))
  it.each(['direct', 'queue'])(
    'replacement alias via %s cannot bypass the actual merge CLI',
    (entry) =>
      withLane(
        999,
        async (store) => {
          const before = store.inspect().digest
          const config = { git: { ancestorPairs: [BASE + ':' + HEAD] } }
          const merges = []
          let status
          if (entry === 'direct') {
            const r = await activeFixture(config, ['--pr', '1000'], { canonical: true })
            status = r.status
            merges.push(r)
          } else {
            mkdirSync(join(legacyRoot, '.tmp'), { recursive: true })
            status = await activeFixture({}, [], {
              canonical: true,
              execute: (env) =>
                executeQueue(parseQueueArgs(['--pr', '1000']), {
                  laneStore: store,
                  receiptDir: join(legacyRoot, '.tmp'),
                  acquireMergeSafety: () => ({ release() {} }),
                  toolIdentity: () => ({ ok: true }),
                  optimisticPolicyEnabled: () => true,
                  mainHealth: () => ({ ok: true }),
                  writeReceipt: () => {},
                  preflight: () => ({
                    ok: true,
                    branch: 'fixture-head',
                    base: 'main',
                    worktree: ROOT,
                  }),
                  run: (bin, args) => {
                    if (args[0] === 'fetch') return { status: 0, out: '', err: '' }
                    if (args[0] === 'rev-parse')
                      return { status: 0, out: args[1] === 'HEAD' ? HEAD : BASE, err: '' }
                    if (args[0] === 'ls-remote')
                      return { status: 0, out: HEAD + '\t' + args.at(-1), err: '' }
                    if (args[0] === 'pr' && args[1] === 'view')
                      return {
                        status: 0,
                        out: JSON.stringify({
                          headRefOid: HEAD,
                          body: '## Authorized scope\n- `src/a.js`\n',
                        }),
                        err: '',
                      }
                    throw Error('unexpected alias queue ' + args)
                  },
                  reverify: () => {
                    throw Error('alias must not create a new replacement')
                  },
                  merge: (args) => {
                    const r = runFixture(config, args, env)
                    merges.push(r)
                    return { status: r.status, out: r.stdout, err: r.stderr }
                  },
                }),
            })
          }
          expect(status, merges.map((r) => r.output).join('\n')).toBe(entry === 'queue' ? 1 : 5)
          expect(merges[0].status).toBe(5)
          expect(merges).toHaveLength(1)
          expect(merges[0].merged).toBe(false)
          expect(store.inspect().digest).toBe(before)
          expect(store.inspect().state.active).toBeNull()
        },
        'PASS',
        true
      )
  )
  it('requested stale generation cannot activate the current owner in the actual merge CLI', () =>
    withLane(
      999,
      async (store) => {
        const before = store.inspect().digest
        const r = await activeFixture(
          {
            routes: {
              'pr view headRefOid,body,state,baseRefName': [
                {
                  json: {
                    headRefOid: BASE,
                    body: 'approved source',
                    state: 'OPEN',
                    baseRefName: 'main',
                  },
                },
              ],
            },
          },
          ['--pr', '999', '--lane-generation', 'stale-generation'],
          { canonical: true }
        )
        expect(r.status, r.output).toBe(5)
        expect(r.merged).toBe(false)
        expect(store.inspect().digest).toBe(before)
        expect(store.inspect().state.active).toBeNull()
      },
      'PASS',
      true
    ))
  it.each([
    'queued',
    'in_progress',
    'ABSENT',
    'cancelled',
    'skipped',
    'failure',
    'wrong-sha',
    'wrong-app',
    'old-attempt',
  ])('awaiting owner never activates for %s CI', (kind) =>
    withLane(
      999,
      async (store) => {
        const check = successfulCheck(
          kind === 'wrong-app'
            ? { app: { id: 99, slug: 'wrong' } }
            : kind === 'wrong-sha'
              ? { conclusion: 'success' }
              : ['queued', 'in_progress'].includes(kind)
                ? { status: kind, conclusion: null }
                : { conclusion: kind === 'old-attempt' ? 'success' : kind }
        )
        const runs = kind === 'ABSENT' ? [] : [check, scopeCheck()]
        if (kind === 'old-attempt')
          runs.push(
            successfulCheck({
              id: 102,
              status: 'queued',
              conclusion: null,
              started_at: null,
              completed_at: null,
            })
          )
        const before = store.inspect().digest
        const r = await activeFixture(
          {
            checkRuns: { check_runs: runs },
            ...(kind === 'wrong-sha'
              ? { view: { ...defaultFixture().view, headRefOid: 'c'.repeat(40) } }
              : {}),
          },
          ['--pr', '999', '--poll-once', '--expect-head', HEAD],
          { canonical: true }
        )
        expect(r.status, r.output).not.toBe(0)
        expect(r.merged).toBe(false)
        expect(store.inspect().state.active).toBeNull()
        expect(store.inspect().state.entries[0]).toMatchObject({
          status: ['cancelled', 'skipped', 'failure', 'wrong-app'].includes(kind)
            ? 'needs-human'
            : 'awaitingCi',
          attempts: 1,
        })
        if (['cancelled', 'skipped', 'failure', 'wrong-app'].includes(kind)) {
          expect(store.inspect().state.cooldownUntil).toBeGreaterThan(store.now())
        } else {
          expect(store.inspect().digest).toBe(before)
        }
      },
      'PASS',
      true
    )
  )
  it.each(['queued', 'in_progress', 'ABSENT'])(
    'direct first pending verdict %s preserves the reservation without wait or poll flags',
    (kind) =>
      withLane(
        999,
        async (store) => {
          const before = store.inspect().digest
          const result = await activeFixture(
            {
              checkRuns: {
                check_runs:
                  kind === 'ABSENT'
                    ? []
                    : [successfulCheck({ status: kind, conclusion: null }), scopeCheck()],
              },
            },
            ['--pr', '999'],
            { canonical: true }
          )
          expect(result.status, result.output).toBe(3)
          expect(result.merged).toBe(false)
          expect(store.inspect().digest).toBe(before)
          expect(store.inspect().state.active).toBeNull()
          expect(store.inspect().state.entries[0]).toMatchObject({
            status: 'awaitingCi',
            attempts: 1,
          })
        },
        'PASS',
        true
      )
  )
  it('awaiting owner requires 45 seconds for final readback before activation', () =>
    withLane(
      999,
      async (store) => {
        const r = await activeFixture({}, [], {
          canonical: true,
          execute: (env) =>
            runFixture(
              {
                routes: {
                  'pr view headRefOid,body,state,baseRefName': [
                    {
                      json: {
                        headRefOid: BASE,
                        body: 'approved source',
                        state: 'OPEN',
                        baseRefName: 'main',
                      },
                    },
                  ],
                },
              },
              ['--pr', '999'],
              { ...env, MERGE_PR_READ_BUDGET_SECONDS: '44' }
            ),
        })
        expect(r.status, r.output).toBe(1)
        expect(r.output).toContain('45 seconds readback')
        expect(r.merged).toBe(false)
        expect(store.inspect().state.active).toBeNull()
      },
      'PASS',
      true
    ))
  it('awaiting owner refuses a changed required policy even when its new set is green', () =>
    withLane(
      999,
      async (store) => {
        const r = await activeFixture(
          {
            checkRuns: {
              check_runs: [
                successfulCheck(),
                scopeCheck(),
                successfulCheck({ name: 'new-policy' }),
              ],
            },
            routes: {
              graphql: [
                { json: requiredRuleset() },
                { json: requiredRuleset(EXPECTED_APP_ID, 'new-policy') },
              ],
              'pr view headRefOid,body,state,baseRefName': [
                {
                  json: {
                    headRefOid: BASE,
                    body: 'approved source',
                    state: 'OPEN',
                    baseRefName: 'main',
                  },
                },
              ],
            },
          },
          ['--pr', '999'],
          { canonical: true }
        )
        expect(r.status, r.output).toBe(1)
        expect(r.output).toContain('required policy changed')
        expect(r.merged).toBe(false)
        expect(store.inspect().state.active).toBeNull()
      },
      'PASS',
      true
    ))
  it('unknown owner merge result preserves intent and a restarted CLI never resends', () =>
    withLane(
      999,
      async (store) => {
        const sourceRoute = {
          'pr view headRefOid,body,state,baseRefName': [
            {
              json: {
                headRefOid: BASE,
                body: 'approved source',
                state: 'OPEN',
                baseRefName: 'main',
              },
            },
          ],
        }
        const r = await activeFixture(
          {
            routes: {
              ...sourceRoute,
              'pr merge': [{ exit: 1, raw: 'transport response lost' }],
              'pr view state,mergeCommit': [{ json: { state: 'OPEN', mergeCommit: null } }],
            },
          },
          ['--pr', '999'],
          { canonical: true }
        )
        expect(r.status, r.output).toBe(1)
        expect(r.calls.filter((a) => a[0] === 'pr' && a[1] === 'merge')).toHaveLength(1)
        expect(store.inspect().state.entries[0]).toMatchObject({
          mergeIntent: true,
          stopAutomatic: true,
        })
        const again = await activeFixture({ routes: sourceRoute }, ['--pr', '999'], {
          canonical: true,
        })
        expect(again.status, again.output).toBe(1)
        expect(again.calls.filter((a) => a[0] === 'pr' && a[1] === 'merge')).toHaveLength(0)
        expect(store.inspect().state.entries[0].attempts).toBe(1)
      },
      'PASS',
      true
    ))
  it('awaiting owner check-only leaves the canonical state byte-identical with zero activation', () =>
    withLane(
      999,
      async (store) => {
        const before = store.inspect().digest
        const result = await activeFixture(
          {
            routes: {
              'pr view headRefOid,body,state,baseRefName': [
                {
                  json: {
                    headRefOid: BASE,
                    body: 'approved source',
                    state: 'OPEN',
                    baseRefName: 'main',
                  },
                },
              ],
            },
          },
          ['--pr', '999', '--check-only'],
          { canonical: true }
        )
        expect(result.status, result.output).toBe(0)
        expect(result.merged).toBe(false)
        expect(store.inspect().digest).toBe(before)
        expect(store.inspect().state.active).toBeNull()
      },
      'PASS',
      true
    ))
  it('awaiting owner activates only after real armed final admission and completes once', () =>
    withLane(
      999,
      async (store) => {
        const result = await activeFixture(
          {
            routes: {
              'pr view headRefOid,body,state,baseRefName': [
                {
                  json: {
                    headRefOid: BASE,
                    body: 'approved source',
                    state: 'OPEN',
                    baseRefName: 'main',
                  },
                },
              ],
            },
          },
          [
            '--pr',
            '999',
            '--lane-generation',
            store.inspect().state.entries[0].history[0].generation,
          ],
          { canonical: true }
        )
        expect(result.status, result.output).toBe(0)
        expect(result.merged).toBe(true)
        const entry = store.inspect().state.entries[0]
        expect(entry).toMatchObject({ status: 'done', attempts: 1 })
        expect(entry.history[0].mergeExpires - entry.history[0].mergeStartedAt).toBe(60 * 60_000)
      },
      'PASS',
      true
    ))
  it('latest exact-head red CI cannot activate after an earlier green observation', () =>
    withLane(
      999,
      async (store) => {
        const r = await activeFixture(
          {
            checkRunsSequence: [
              { check_runs: [successfulCheck(), scopeCheck()] },
              { check_runs: [successfulCheck({ conclusion: 'failure' }), scopeCheck()] },
            ],
            routes: {
              'pr view headRefOid,body,state,baseRefName': [
                {
                  json: {
                    headRefOid: BASE,
                    body: 'approved source',
                    state: 'OPEN',
                    baseRefName: 'main',
                  },
                },
              ],
            },
          },
          ['--pr', '999'],
          { canonical: true }
        )
        expect(r.status, r.output).toBe(1)
        expect(r.merged).toBe(false)
        expect(store.inspect().state.active).toBeNull()
        const terminal = store.inspect().state
        expect(terminal.entries[0]).toMatchObject({
          status: 'needs-human',
          attempts: 1,
          claim: null,
        })
        expect(terminal.cooldownUntil).toBeGreaterThan(store.now())
        const peer = { pr: 124, head: 'd'.repeat(40), bodyDigest: laneHash('peer') }
        expect(store.reserve(peer, BASE, '/peer').code).toBe(5)
        store.now = () => terminal.cooldownUntil
        expect(store.reserve(peer, BASE, '/peer').code).toBe(0)
      },
      'PASS',
      true
    ))
  it('awaiting owner red check-only refuses without changing canonical state', () =>
    withLane(
      999,
      async (store) => {
        const before = store.inspect().digest
        const r = await activeFixture(
          {
            checkRunsSequence: [
              { check_runs: [successfulCheck({ conclusion: 'failure' }), scopeCheck()] },
              { check_runs: [successfulCheck({ conclusion: 'failure' }), scopeCheck()] },
            ],
            routes: {
              'pr view headRefOid,body,state,baseRefName': [
                {
                  json: {
                    headRefOid: BASE,
                    body: 'approved source',
                    state: 'OPEN',
                    baseRefName: 'main',
                  },
                },
              ],
            },
          },
          ['--pr', '999', '--check-only'],
          { canonical: true }
        )
        expect(r.status, r.output).toBe(1)
        expect(r.merged).toBe(false)
        expect(store.inspect().state.active).toBeNull()
        expect(store.inspect().digest).toBe(before)
      },
      'PASS',
      true
    ))
  it('latest exact-head pending CI preserves the same unactivated reservation', () =>
    withLane(
      999,
      async (store) => {
        const before = store.inspect().digest
        const r = await activeFixture(
          {
            checkRunsSequence: [
              { check_runs: [successfulCheck(), scopeCheck()] },
              {
                check_runs: [
                  successfulCheck({ status: 'in_progress', conclusion: null }),
                  scopeCheck(),
                ],
              },
            ],
            routes: {
              'pr view headRefOid,body,state,baseRefName': [
                {
                  json: {
                    headRefOid: BASE,
                    body: 'approved source',
                    state: 'OPEN',
                    baseRefName: 'main',
                  },
                },
              ],
            },
          },
          ['--pr', '999'],
          { canonical: true }
        )
        expect(r.status, r.output).toBe(3)
        expect(r.merged).toBe(false)
        expect(store.inspect().state.active).toBeNull()
        expect(store.inspect().digest).toBe(before)
      },
      'PASS',
      true
    ))
  it('candidate body drift releases the reservation and unarmed safety never submits', () =>
    withLane(
      999,
      async (store) => {
        const r = await activeFixture(
          {
            routes: {
              'pr view headRefOid,body,state,baseRefName': [
                {
                  json: {
                    headRefOid: BASE,
                    body: 'approved source',
                    state: 'OPEN',
                    baseRefName: 'main',
                  },
                },
              ],
              'pr view headRefOid,body,state,baseRefName #999': [
                {
                  json: {
                    headRefOid: HEAD,
                    body: 'changed candidate',
                    state: 'OPEN',
                    baseRefName: 'main',
                  },
                },
              ],
            },
          },
          ['--pr', '999'],
          { canonical: true }
        )
        expect(r.status, r.output).toBe(1)
        expect(r.merged).toBe(false)
        expect(store.inspect().state.active).toBeNull()
        expect(store.inspect().state.entries[0].status).toBe('needs-human')
        const unarmed = runFixture(
          {
            routes: {
              'pr view headRefOid,body,state,baseRefName': [
                {
                  json: {
                    headRefOid: BASE,
                    body: 'approved source',
                    state: 'OPEN',
                    baseRefName: 'main',
                  },
                },
              ],
            },
          },
          ['--pr', '999']
        )
        expect(unarmed.status, unarmed.output).toBe(4)
        expect(unarmed.merged).toBe(false)
        expect(store.inspect().state.active).toBeNull()
      },
      'PASS',
      true
    ))
  it('busy window blocks an otherwise green ordinary PR before the actual merge transport', () =>
    withLane(998, () => {
      const r = runFixture({}, ['--pr', '999'])
      expect(r.status, r.output).toBe(4)
      expect(r.merged).toBe(false)
      expect(r.calls.some((a) => a[0] === 'pr' && a[1] === 'merge')).toBe(false)
    }))
  it('owner cannot consume a proof after source body approval changed', () =>
    withLane(999, async () => {
      const r = await activeFixture(
        {
          routes: {
            'pr view headRefOid,body,state,baseRefName': [
              { json: { headRefOid: BASE, body: 'changed', state: 'OPEN', baseRefName: 'main' } },
            ],
          },
        },
        ['--pr', '999'],
        { canonical: true }
      )
      expect(r.status, r.output).toBe(1)
      expect(r.output).toContain('source identity/approval changed')
      expect(r.merged).toBe(false)
    }))
  it('same exact owner with stable source approval still uses the complete original CI/merge oracle', () =>
    withLane(999, async (store) => {
      const r = await activeFixture(
        {
          routes: {
            'pr view headRefOid,body,state,baseRefName': [
              {
                json: {
                  headRefOid: BASE,
                  body: 'approved source',
                  state: 'OPEN',
                  baseRefName: 'main',
                },
              },
            ],
          },
        },
        ['--pr', '999'],
        { canonical: true }
      )
      expect(r.status, r.output).toBe(0)
      expect(r.merged).toBe(true)
    }))
  it('explicit MANUAL owner uses the direct merge CLI and releases after confirmed readback', () =>
    withLane(
      999,
      async (store) => {
        const r = await activeFixture(
          {
            routes: {
              'pr view headRefOid,body,state,baseRefName': [
                {
                  json: {
                    headRefOid: BASE,
                    body: 'approved source',
                    state: 'OPEN',
                    baseRefName: 'main',
                  },
                },
              ],
            },
          },
          ['--pr', '999', '--wait'],
          { canonical: true }
        )
        expect(r.status, r.output).toBe(0)
        expect(r.merged).toBe(true)
        expect(store.inspect().state.active).toBeNull()
        expect(store.inspect().state.entries[0].status).toBe('done')
      },
      'MANUAL'
    ))
  it('explicit MANUAL candidate direct queue delegates to the real merge CLI and releases', () =>
    withLane(
      999,
      async (store) => {
        const receipts = [],
          merges = []
        mkdirSync(join(legacyRoot, '.tmp'), { recursive: true })
        const result = await activeFixture({}, [], {
          canonical: true,
          execute: (env) =>
            executeQueue(parseQueueArgs(['--pr', '999']), {
              laneStore: store,
              receiptDir: join(legacyRoot, '.tmp'),
              acquireMergeSafety: () => ({ release() {} }),
              toolIdentity: () => ({ ok: true }),
              optimisticPolicyEnabled: () => true,
              mainHealth: () => ({ ok: true }),
              writeReceipt: (r) => receipts.push(r),
              preflight: () => ({ ok: true, branch: 'fixture-head', base: 'main', worktree: ROOT }),
              run: (bin, args) => {
                if (args[0] === 'fetch') return { status: 0, out: '', err: '' }
                if (args[0] === 'rev-parse')
                  return { status: 0, out: args[1] === 'HEAD' ? HEAD : BASE, err: '' }
                if (args[0] === 'ls-remote')
                  return { status: 0, out: HEAD + '\t' + args.at(-1), err: '' }
                if (args[0] === 'pr' && args[1] === 'view')
                  return {
                    status: 0,
                    out: JSON.stringify({
                      headRefOid: HEAD,
                      body: '## Authorized scope\n- `src/a.js`\n',
                    }),
                    err: '',
                  }
                throw Error('unexpected queue adapter ' + args)
              },
              reverify: () => {
                throw Error('MANUAL candidate must not enter replacement builder')
              },
              merge: (args) => {
                const r = runFixture(
                  {
                    routes: {
                      'pr view headRefOid,body,state,baseRefName': [
                        {
                          json: {
                            headRefOid: BASE,
                            body: 'approved source',
                            state: 'OPEN',
                            baseRefName: 'main',
                          },
                        },
                      ],
                    },
                  },
                  args,
                  env
                )
                merges.push(r)
                return { status: r.status, out: r.stdout, err: r.stderr }
              },
            }),
        })
        expect(result).toBe(0)
        expect(merges).toHaveLength(1)
        expect(merges[0].merged, merges[0].output).toBe(true)
        expect(store.inspect().state.active).toBeNull()
        expect(store.inspect().state.entries[0].status).toBe('done')
      },
      'MANUAL'
    ))
  it('expired MANUAL candidate retains the direct current-base merge path without a new window', () =>
    withLane(
      999,
      async (store) => {
        const state = store.inspect().state,
          history = state.entries[0].history[0]
        history.started -= 60 * 60_000
        history.expires -= 60 * 60_000
        history.mergeStartedAt = history.started
        history.mergeExpires = history.expires
        Object.assign(state.active, {
          started: history.started,
          expires: history.expires,
          mergeStartedAt: history.started,
          mergeExpires: history.expires,
        })
        store.persist(state)
        const r = await activeFixture(
          {
            routes: {
              'pr view headRefOid,body,state,baseRefName': [
                {
                  json: {
                    headRefOid: BASE,
                    body: 'approved source',
                    state: 'OPEN',
                    baseRefName: 'main',
                  },
                },
              ],
            },
          },
          ['--pr', '999'],
          { canonical: true }
        )
        expect(r.status, r.output).toBe(0)
        expect(r.merged).toBe(true)
        expect(store.inspect().state.entries[0].attempts).toBe(1)
        expect(store.inspect().state.entries[0].history[0].started).toBe(history.started)
      },
      'MANUAL'
    ))
  it('owner direct release lets a busy peer through before expiry with the SAME real safety lock', async () => {
    const store = new LaneStore({
      path: join(legacyRoot, '.git/global-path-lane/state.json'),
      safety: () => ({ release() {} }),
      verifyMain: () => true,
    })
    try {
      store.init()
      const a = store.reserve(
        { pr: 123, head: BASE, bodyDigest: laneHash('approved source') },
        BASE,
        '/fixture',
        undefined,
        'MANUAL'
      )
      store.bind(a.lane.generation, {
        pr: 999,
        head: HEAD,
        bodyDigest: laneHash('candidate'),
        machineDigest: laneHash('manual'),
      })
      const peer = await activeFixture({}, ['--pr', '1000', '--poll-once'], { canonical: true })
      expect(peer.status, peer.output).toBe(4)
      expect(peer.merged).toBe(false)
      const owner = await activeFixture(
        {
          routes: {
            'pr view headRefOid,body,state,baseRefName': [
              {
                json: {
                  headRefOid: BASE,
                  body: 'approved source',
                  state: 'OPEN',
                  baseRefName: 'main',
                },
              },
            ],
          },
        },
        ['--pr', '999', '--wait'],
        { canonical: true }
      )
      expect(owner.status, owner.output).toBe(0)
      expect(owner.merged).toBe(true)
      const completedAt = Date.now()
      const after = await activeFixture({}, ['--pr', '1000', '--poll-once'], { canonical: true })
      // This is the acceptance oracle for the drop-owner-complete mutant.
      expect(after.status, after.output).toBe(0)
      expect(after.merged).toBe(true)
      expect(Date.now() - completedAt).toBeLessThan(35000)
      expect(Date.now()).toBeLessThan(a.lane.expires)
      expect(store.inspect().state.active).toBeNull()
    } finally {
      rmSync(join(legacyRoot, '.git/global-path-lane'), { recursive: true, force: true })
      for (const p of readdirSync(join(legacyRoot, '.git')))
        if (p.startsWith('jcv-main-safety.json'))
          rmSync(join(legacyRoot, '.git', p), { force: true })
    }
  }, 60000)
})

describe('read-only CI observation uses the original exact-head policy oracle', () => {
  const mergeCalls = (result) =>
    result.calls.filter((a) => a[0] === 'pr' && a[1] === 'merge').length
  const args = ['--pr', '999', '--observe-ci-once', '--expect-head', HEAD]
  it.each([
    'queued',
    'in_progress',
    'ABSENT',
    'cancelled',
    'skipped',
    'failure',
    'timed_out',
    'wrong-app',
    'old-attempt',
    'success',
  ])('CI observation %s never reaches merge or admission', (kind) => {
    const check = successfulCheck(
      kind === 'wrong-app'
        ? { app: { id: 99, slug: 'wrong' } }
        : ['queued', 'in_progress'].includes(kind)
          ? { status: kind, conclusion: null }
          : { conclusion: kind === 'success' || kind === 'old-attempt' ? 'success' : kind }
    )
    const runs = kind === 'ABSENT' ? [] : [check, scopeCheck()]
    if (kind === 'old-attempt')
      runs.push(
        successfulCheck({
          id: 102,
          status: 'queued',
          conclusion: null,
          started_at: null,
          completed_at: null,
        })
      )
    const r = runFixture({ checkRuns: { check_runs: runs } }, args)
    expect(mergeCalls(r)).toBe(0)
    const value = JSON.parse(r.stdout)
    expect(value.schema).toBe('merge-pr-ci-observation/v1')
    expect(value.candidateHead).toBe(HEAD)
    expect(value.status).toBe(
      kind === 'success'
        ? 'success'
        : ['queued', 'in_progress', 'ABSENT', 'old-attempt'].includes(kind)
          ? 'pending'
          : 'refused'
    )
    expect(mergeCalls(r)).toBe(0)
    expect(r.gitCalls.some((a) => a[0] === 'fetch')).toBe(false)
  })
  it('wrong SHA and unreadable policy stay structured and never merge', () => {
    const wrong = runFixture(
      { view: { ...defaultFixture().view, headRefOid: 'c'.repeat(40) } },
      args
    )
    expect(JSON.parse(wrong.stdout).status).toBe('refused')
    const unreadable = runFixture({ rulesetError: 'unavailable' }, args)
    expect(JSON.parse(unreadable.stdout).status).toBe('unverified')
    expect(mergeCalls(unreadable)).toBe(0)
  })
  it.each(['--wait=1', '--check-only', '--poll-once', '--observe-ci-once=true'])(
    'invalid observer combination %j is rejected before GitHub reads',
    (extra) => {
      const r = runFixture({}, [...args, extra])
      expect(r.status).toBe(1)
      expect(r.calls).toEqual([])
    }
  )
})
