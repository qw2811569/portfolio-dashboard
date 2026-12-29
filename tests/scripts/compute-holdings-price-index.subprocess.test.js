// Out-of-process witnesses for the HPI supervisor (§3.7 B, G1–G6). Every claim here is dynamic — does it
// exit, what does it print, are its children gone, did the pending socket close — so each is observed from
// outside the supervisor: exit code and stdout of the real process, `kill(pid, 0)` on the children, and the
// server end of the socket.
import { spawn, spawnSync } from 'node:child_process'
import { existsSync, mkdtempSync, readFileSync, rmSync, symlinkSync } from 'node:fs'
import net from 'node:net'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

import { afterEach, beforeEach, describe, expect, it } from 'vitest'

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..')
const entry = path.join(repoRoot, 'tests/scripts/fixtures/hpi-supervisor-entry.mjs')
const TARGET = '2026-09-24'
const TIMINGS = {
  authWatchdogMs: 1_500,
  enumeratorWatchdogMs: 1_500,
  rollingWatchdogMs: 20_000,
  killAfterTermMs: 400,
  workerExitWaitMs: 400,
  killAfterLateTermMs: 300,
}
const POLICY = { me: 'owner' }
const SHA = 'ab'.repeat(32)
const upToDate = {
  portfolioId: 'me',
  outcome: 'up_to_date',
  outcomeClass: 0,
  stage: 'done',
  detail: null,
  headObserved: true,
  head: { planHash: SHA, versionToken: '7', latestObservationDate: TARGET, latestRecordHash: SHA },
  headReadback: 'verified',
  basisHead: { planHash: SHA, versionToken: '7' },
  repair: { scan: 'complete', actions: [], cleanupClass: 0 },
  dates: [],
}
const frame = (type, stage, payload) => ({ frame: { type, stage, payload } })
const AUTH = frame('auth_ready', 'auth', null)
const SCOPE_ME = frame('scope_ready', 'scope', { roster: ['me'], scoped: ['me'], notScoped: [] })

let dir = ''
/** the supervisor under test, so afterEach can end one that never exited */
let current = null
beforeEach(() => {
  dir = mkdtempSync(path.join(os.tmpdir(), 'hpi-supervisor-'))
})
afterEach(() => {
  if (current && current.exitCode === null && current.signalCode === null) current.kill('SIGKILL')
  current = null
  // the SIGKILL case may leave a child on purpose; never leak one past the test
  for (const role of ['worker', 'enumerator']) {
    const pid = readPid(role)
    if (pid && alive(pid)) process.kill(pid, 'SIGKILL')
  }
  rmSync(dir, { recursive: true, force: true })
})

function readPid(role) {
  const file = path.join(dir, `${role}.pid`)
  return existsSync(file) ? Number(readFileSync(file, 'utf8')) : null
}
function alive(pid) {
  try {
    process.kill(pid, 0)
    return true
  } catch (error) {
    if (error.code === 'ESRCH') return false
    throw error
  }
}
const lines = (file) =>
  existsSync(file) ? readFileSync(file, 'utf8').split('\n').filter(Boolean) : []
async function waitFor(predicate, label, ms = 10_000) {
  const started = Date.now()
  while (!predicate()) {
    if (Date.now() - started > ms) throw new Error(`timed out waiting for ${label}`)
    await new Promise((resolve) => setTimeout(resolve, 20))
  }
}
async function waitGone(pid, ms = 5_000) {
  await waitFor(() => !alive(pid), `pid ${pid} to exit`, ms)
}

function start({
  args = [],
  steps = [],
  roster = null,
  onTerm = 'ignore',
  noise = false,
  env: extraEnv = {},
} = {}) {
  const acceptLog = path.join(dir, 'accepted.log')
  const env = {
    ...process.env,
    HPI_TEST_TIMINGS: JSON.stringify(TIMINGS),
    HPI_TEST_POLICY: JSON.stringify(POLICY),
    HPI_TEST_ACCEPT_LOG: acceptLog,
    HPI_FAKE_STEPS: JSON.stringify(steps),
    ...(roster ? { HPI_FAKE_ROSTER: JSON.stringify(roster) } : {}),
    HPI_FAKE_ON_TERM: onTerm,
    ...(noise ? { HPI_FAKE_STDOUT_NOISE: '1' } : {}),
    HPI_FAKE_PID_DIR: dir,
    HPI_FAKE_LOG: path.join(dir, 'fake.log'),
    ...extraEnv,
  }
  for (const [key, value] of Object.entries(env)) {
    if (value === undefined) delete env[key]
  }
  const child = spawn(
    process.execPath,
    [entry, '--mode', 'shadow', '--target-date', TARGET, ...args],
    {
      cwd: repoRoot,
      env,
      stdio: ['ignore', 'pipe', 'pipe'],
    }
  )
  current = child
  let stdout = ''
  let stderr = ''
  child.stdout.on('data', (chunk) => (stdout += chunk))
  child.stderr.on('data', (chunk) => (stderr += chunk))
  const startedAt = Date.now()
  // 'exit', then up to 3 s for the pipes to close: a child that outlives the supervisor holds its
  // inherited stderr open, so a pipe still open after that is itself the finding (pipesClosed: false)
  const exited = new Promise((resolve) =>
    child.on('exit', (code, signal) => resolve({ code, signal, stdout: () => stdout }))
  )
  const closed = new Promise((resolve) => child.on('close', () => resolve(true)))
  // a supervisor that never exits (e.g. an IPC channel to a child it failed to kill keeps its loop
  // alive) is reported as { timedOut: true } instead of letting the test time out without a reason
  const done = Promise.race([
    exited.then(async ({ code, signal }) => {
      const pipesClosed = await Promise.race([
        closed,
        new Promise((resolve) => setTimeout(() => resolve(false), 3_000)),
      ])
      return {
        timedOut: false,
        code,
        signal,
        stdout,
        stderr,
        pipesClosed,
        elapsedMs: Date.now() - startedAt,
      }
    }),
    new Promise((resolve) =>
      setTimeout(
        () => resolve({ timedOut: true, code: null, signal: null, stdout, stderr }),
        15_000
      )
    ),
  ])
  return { child, done, exited, accepted: () => lines(acceptLog), stderr: () => stderr }
}
const journalOf = (result) => {
  const out = result.stdout.split('\n').filter(Boolean)
  expect(out, result.stderr).toHaveLength(1)
  return JSON.parse(out[0])
}

describe('compute-holdings-price-index · CLI entry (W1)', () => {
  it('started through a symlinked release path, an invalid target still prints its one journal line', () => {
    // systemd runs `node /var/www/app/current/scripts/…` with `current` a symlink (vm-atomic-deploy.sh);
    // a plain argv[1] comparison would skip main and exit 0 having printed nothing
    const current = path.join(dir, 'current')
    symlinkSync(repoRoot, current)
    const result = spawnSync(
      process.execPath,
      [path.join(current, 'scripts/compute-holdings-price-index.mjs'), '--mode', 'bogus'],
      { cwd: repoRoot, encoding: 'utf8', timeout: 20_000 }
    )
    const out = result.stdout.split('\n').filter(Boolean)
    expect({ status: result.status, lines: out.length }).toEqual({ status: 1, lines: 1 })
    expect(JSON.parse(out[0])).toMatchObject({
      schema: 'hpi-journal-receipt-v1',
      runId: null,
      mode: null,
      stage: 'target',
      outcome: 'invalid_target',
      exitCode: 1,
      detail: '--mode: "bogus"',
    })
  })
})

describe('compute-holdings-price-index · SIGTERM to the supervisor only (G6 witness (i))', () => {
  it.each([
    {
      phase: 'auth',
      args: ['--portfolio', 'me'],
      steps: [{ hang: true }],
      ready: (run) => readPid('worker') !== null,
      roles: ['worker'],
      partition: { blockers: [], portfolios: [], interrupted: [] },
    },
    {
      phase: 'scope pending (ack never sent: the enumerator hangs)',
      args: [],
      steps: [AUTH, SCOPE_ME, { waitAck: true }, { hang: true }],
      roster: { hang: true },
      ready: (run) => run.accepted().includes('scope_ready') && readPid('enumerator') !== null,
      roles: ['worker', 'enumerator'],
      partition: { blockers: [], portfolios: [], interrupted: [] },
    },
    {
      phase: 'preflight',
      args: ['--portfolio', 'me'],
      steps: [AUTH, SCOPE_ME, { waitAck: true }, { hang: true }],
      ready: (run) => run.accepted().includes('scope_accepted'),
      roles: ['worker'],
      partition: { blockers: [], portfolios: [], interrupted: ['me'] },
    },
    {
      phase: 'run',
      args: ['--portfolio', 'me'],
      steps: [
        AUTH,
        SCOPE_ME,
        { waitAck: true },
        frame('preflight_done', 'preflight', { portfolioId: 'me', verdict: 'ok' }),
        frame('preflight_ok', 'preflight', { checked: ['me'], blockers: [] }),
        { hang: true },
      ],
      ready: (run) => run.accepted().includes('preflight_ok'),
      roles: ['worker'],
      partition: { blockers: [], portfolios: [], interrupted: ['me'] },
    },
  ])(
    '$phase: signal/interrupted/2, the phase partition, every child reaped',
    async (c) => {
      const run = start({ args: c.args, steps: c.steps, roster: c.roster })
      await waitFor(() => c.ready(run), `phase ${c.phase}`)
      const pids = c.roles.map((role) => readPid(role))
      expect(pids.every((pid) => pid && alive(pid))).toBe(true)
      run.child.kill('SIGTERM')
      const result = await run.done
      expect({ timedOut: result.timedOut, code: result.code, signal: result.signal }).toEqual({
        timedOut: false,
        code: 2,
        signal: null,
      })
      expect(result.pipesClosed, 'a child outlived the supervisor').toBe(true)
      expect(journalOf(result)).toMatchObject({
        stage: 'signal',
        outcome: 'interrupted',
        exitCode: 2,
        ...c.partition,
      })
      // the fake children ignore TERM: only the supervisor's KILL can have ended them
      for (const pid of pids) expect(alive(pid)).toBe(false)
    },
    30_000
  )
})

describe('compute-holdings-price-index · auth watchdog with a credential request that never answers (W12 shape)', () => {
  it('exit 2 within the auth window plus the kill grace; the pending socket is closed; no child left', async () => {
    let closed = false
    let connected = false
    const server = net.createServer((socket) => {
      connected = true
      socket.on('close', () => (closed = true))
      socket.on('error', () => {})
    })
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
    try {
      const { port } = server.address()
      const run = start({ steps: [{ socket: `127.0.0.1:${port}` }, { hang: true }] })
      await waitFor(() => connected, 'the worker to open its socket')
      const pid = readPid('worker')
      const result = await run.done
      expect({ timedOut: result.timedOut, code: result.code, signal: result.signal }).toEqual({
        timedOut: false,
        code: 2,
        signal: null,
      })
      expect(result.pipesClosed, 'a child outlived the supervisor').toBe(true)
      expect(journalOf(result)).toMatchObject({
        stage: 'auth',
        outcome: 'prerequisite_missing',
        exitCode: 2,
      })
      expect(result.elapsedMs).toBeGreaterThanOrEqual(TIMINGS.authWatchdogMs)
      expect(result.elapsedMs).toBeLessThan(
        TIMINGS.authWatchdogMs + TIMINGS.killAfterTermMs + 8_000
      )
      await waitFor(() => closed, 'the server to see the socket close', 3_000)
      expect(alive(pid)).toBe(false)
    } finally {
      await new Promise((resolve) => server.close(resolve))
    }
  }, 30_000)
})

describe('compute-holdings-price-index · SIGKILL of the supervisor (G6: the gap without systemd)', () => {
  it('prints no journal line; whether the child outlives it is observed, not promised', async () => {
    const run = start({ args: ['--portfolio', 'me'], steps: [{ hang: true }] })
    await waitFor(() => readPid('worker') !== null, 'the worker to start')
    run.child.kill('SIGKILL')
    const result = await run.exited
    expect(result.signal).toBe('SIGKILL')
    expect(result.stdout()).toBe('')
    // no assertion on the child: without a cgroup nothing guarantees its end (live charter covers
    // KillMode=mixed); afterEach kills it if it is still there
  }, 30_000)
})

describe('compute-holdings-price-index · a worker that ends right after its terminal', () => {
  it('is never taken for "exited without a terminal" (3 runs)', async () => {
    const terminal = {
      schema: 'hpi-journal-receipt-v1',
      runId: '$runId',
      mode: 'shadow',
      targetDate: TARGET,
      stage: 'run',
      exitCode: 0,
      outcome: 'up_to_date',
      blockers: [],
      portfolios: [upToDate],
      interrupted: [],
      detail: null,
    }
    const steps = [
      AUTH,
      SCOPE_ME,
      { waitAck: true },
      frame('preflight_done', 'preflight', { portfolioId: 'me', verdict: 'ok' }),
      frame('preflight_ok', 'preflight', { checked: ['me'], blockers: [] }),
      frame('portfolio_done', 'run', upToDate),
      frame('terminal', 'run', terminal),
      { exitCode: 0 },
    ]
    // the exit / message / close ordering itself is pinned deterministically in the orchestration test;
    // these real-process runs only confirm it end to end, and each one costs a full module load on CI
    for (let i = 0; i < 3; i += 1) {
      const result = await start({ args: ['--portfolio', 'me'], steps }).done
      expect({ timedOut: result.timedOut, code: result.code, signal: result.signal }).toEqual({
        timedOut: false,
        code: 0,
        signal: null,
      })
      const journal = journalOf(result)
      expect(journal).toMatchObject({ stage: 'run', outcome: 'up_to_date', portfolios: [upToDate] })
      expect(journal.runId).toMatch(/^2026-09-24-\d{4}-\d{2}-\d{2}T\d{9}Z$/u)
    }
  }, 60_000)
})

describe('compute-holdings-price-index · stdout carries only the journal', () => {
  it('children that write to their own stdout never reach it; the noise goes to stderr', async () => {
    const terminal = {
      schema: 'hpi-journal-receipt-v1',
      runId: '$runId',
      mode: 'shadow',
      targetDate: TARGET,
      stage: 'run',
      exitCode: 0,
      outcome: 'up_to_date',
      blockers: [],
      portfolios: [upToDate],
      interrupted: [],
      detail: null,
    }
    // no --portfolio: the enumerator is forked too, and both children write noise
    const result = await start({
      noise: true,
      steps: [
        AUTH,
        SCOPE_ME,
        { waitAck: true },
        frame('preflight_done', 'preflight', { portfolioId: 'me', verdict: 'ok' }),
        frame('preflight_ok', 'preflight', { checked: ['me'], blockers: [] }),
        frame('portfolio_done', 'run', upToDate),
        frame('terminal', 'run', terminal),
        { exitCode: 0 },
      ],
    }).done
    expect({ timedOut: result.timedOut, code: result.code }).toEqual({ timedOut: false, code: 0 })
    expect(result.stdout).not.toMatch(/NOISE/u)
    expect(journalOf(result)).toMatchObject({ stage: 'run', outcome: 'up_to_date' })
    expect(result.stderr).toMatch(/NOISE from worker/u)
    expect(result.stderr).toMatch(/NOISE from enumerator/u)
  }, 30_000)

  it.each([
    [
      'caller sets FINMIND_HOURLY_CAP=4000',
      '4000',
      { FINMIND_HOURLY_CAP: '4000', governorCapacity: 4000 },
    ],
    [
      'caller leaves FINMIND_HOURLY_CAP unset',
      undefined,
      { FINMIND_HOURLY_CAP: null, governorCapacity: 1600 },
    ],
  ])(
    'worker subprocess inherits caller FINMIND_HOURLY_CAP (%s)',
    async (_label, callerCap, expectedEnv) => {
      const terminal = {
        schema: 'hpi-journal-receipt-v1',
        runId: '$runId',
        mode: 'shadow',
        targetDate: TARGET,
        stage: 'run',
        exitCode: 0,
        outcome: 'up_to_date',
        blockers: [],
        portfolios: [upToDate],
        interrupted: [],
        detail: null,
      }
      const result = await start({
        env: { HPI_FAKE_ENV_DIR: dir, FINMIND_HOURLY_CAP: callerCap },
        steps: [
          AUTH,
          SCOPE_ME,
          { waitAck: true },
          frame('preflight_done', 'preflight', { portfolioId: 'me', verdict: 'ok' }),
          frame('preflight_ok', 'preflight', { checked: ['me'], blockers: [] }),
          frame('portfolio_done', 'run', upToDate),
          frame('terminal', 'run', terminal),
          { exitCode: 0 },
        ],
      }).done
      expect({ timedOut: result.timedOut, code: result.code }).toEqual({
        timedOut: false,
        code: 0,
      })
      const workerEnv = JSON.parse(readFileSync(path.join(dir, 'worker.env.json'), 'utf8'))
      expect(workerEnv).toEqual(expectedEnv)
    },
    30_000
  )

  it('cron path and supervisor never set FINMIND_HOURLY_CAP', () => {
    for (const rel of [
      'scripts/compute-holdings-price-index.mjs',
      'scripts/cron/run-cron.mjs',
      'scripts/cron/jobs.mjs',
    ]) {
      const source = readFileSync(path.join(repoRoot, rel), 'utf8')
      expect(source, rel).not.toContain('FINMIND_HOURLY_CAP')
    }
  })
})

describe('compute-holdings-price-index · canary flags from outside (G9)', () => {
  it('--force-exit 2: exit 2, one canary receipt, no child ever started', async () => {
    const result = await start({ args: ['--force-exit', '2'] }).done
    expect({ timedOut: result.timedOut, code: result.code }).toEqual({ timedOut: false, code: 2 })
    expect(journalOf(result)).toMatchObject({
      runId: null,
      stage: 'canary',
      outcome: 'forced_exit',
      exitCode: 2,
    })
    expect([readPid('worker'), readPid('enumerator')]).toEqual([null, null])
  }, 30_000)

  it('--hang: alive, silent and childless until a signal; then signal/interrupted/2 with runId null', async () => {
    const run = start({ args: ['--hang'] })
    // wait for the supervisor to say its handlers are in place: a fixed sleep lost the race on the CI
    // runner, where module loading took longer and the TERM killed the process before any handler existed
    await waitFor(
      () => run.stderr().includes('--hang: waiting for SIGTERM'),
      'the hang readiness line'
    )
    expect(run.child.exitCode).toBeNull()
    expect([readPid('worker'), readPid('enumerator')]).toEqual([null, null])
    run.child.kill('SIGTERM')
    const result = await run.done
    expect({ timedOut: result.timedOut, code: result.code }).toEqual({ timedOut: false, code: 2 })
    expect(journalOf(result)).toMatchObject({
      runId: null,
      mode: 'shadow',
      stage: 'signal',
      outcome: 'interrupted',
      exitCode: 2,
    })
  }, 30_000)
})
