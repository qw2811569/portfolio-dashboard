// W12 (§3.7 F): the real supervisor and the real worker, with a metadata server whose token request never
// answers. The credential library cannot cancel that request (v27 (f)), so only the process boundary can
// end it. Observed from outside both processes: the supervisor's exit code and its one journal line, the
// server end of the token socket, the count of GCS requests (must stay 0), and the worker PID afterwards.
// Timings are shrunk through the test entry; the production values are pinned by the TIMINGS test.
import { execFile, spawn } from 'node:child_process'
import { mkdtempSync, rmSync } from 'node:fs'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'

import { afterEach, beforeEach, describe, expect, it } from 'vitest'

import { tokenGatedTimers } from './fixtures/hpi-token-gated-timers.mjs'

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..')
const entry = path.join(repoRoot, 'tests/scripts/fixtures/hpi-supervisor-entry.mjs')
// Production still arms at fork. W12 injects timers through the existing supervisor seam:
// its short auth deadline starts only when this external server has seen the token socket.
// Baseline ended at 9771 ms before any metadata request: a censored lower bound, not
// measured boot time. Startup and the hung-credential deadline have separate budgets;
// loaded spawn-to-token observations are logged below. The journal/socket/reap data
// decide the hung-credential verdict.
// Codex: 24 burners / 12 CPUs peaked at 7922 ms; Claude R3: 8 burners pinned to
// 2 CPUs (base failed 3/3) peaked at 26216 ms. Startup gets 60 s, about 2.3x the
// latter observation, independently of the 1 s auth deadline. The 100 s test budget
// includes startup + gate 5 s + exit 20 s + pipes/socket 3 s each (~92 s with sampling).
// These samples do not guarantee every runner load; journal/socket/reap decide the verdict.
const TIMINGS = { authWatchdogMs: 1_000, killAfterTermMs: 500, workerExitWaitMs: 500 }
// the supervisor's own synthetic terminal when the auth window ends the run; a worker terminal from a
// later stage, or a runner_bug row with the same detail, is a different end
const SUPERVISOR_AUTH_TERMINAL = {
  stage: 'auth',
  outcome: 'prerequisite_missing',
  exitCode: 2,
  detail: 'no auth_ready within the auth window',
  blockers: [],
  portfolios: [],
  interrupted: [],
}
const isSupervisorAuthTerminal = (entry) =>
  Object.entries(SUPERVISOR_AUTH_TERMINAL).every(
    ([key, want]) => JSON.stringify(entry?.[key]) === JSON.stringify(want)
  )

// Historical ungated runs leave slow boot open. In W12 a pre-token auth terminal
// instead proves the token-gate contract failed; observations do not isolate its source.
const VERDICTS = {
  gateBypassed:
    'the supervisor auth deadline ended the run before any token request although the W12 token gate was on — the gate was bypassed (fixture wiring or timer regression)',
  otherEnd:
    'NOT the supervisor auth-window terminal — possible regression (early exit, another terminal or a signal)',
  noWorker:
    'the auth window ended the run and no worker process was ever observed — no fork, a worker that exited at once, or one the sampler missed; a slow boot is not excluded; this run cannot tell which',
  beforeMetadata:
    'the auth window ended the run while the worker was up but before it reached the metadata server — a boot slower than the window, or a regression before the credential starts (for example the IPC handshake); this run cannot tell which',
  afterMetadata:
    'the worker reached the metadata server but made no token request before the auth window ended the run — past boot; the credential flow stalled before its token request, in the worker or because this test answered late',
  samplerMissed:
    'the sampler never saw the worker, but its metadata requests show one ran — the observer missed it',
}

/**
 * The run ended before the metadata server saw a token request. Print what was observed and which
 * causes it leaves open; never name one cause the evidence cannot single out.
 */
function describeEndBeforeToken({
  code,
  signal,
  elapsedMs,
  journal,
  stderr,
  windowMs,
  workerSeen,
  metadataRequests,
  gated = false,
  armedAt = null,
}) {
  const authWindowEnd =
    signal === null &&
    code === 2 &&
    elapsedMs >= windowMs &&
    journal.length === 1 &&
    isSupervisorAuthTerminal(journal[0])
  // metadata requests are the stronger fact: they prove a worker ran, whatever the sampler saw
  const verdicts = !authWindowEnd
    ? [VERDICTS.otherEnd]
    : gated
      ? [VERDICTS.gateBypassed]
      : metadataRequests > 0
        ? [VERDICTS.afterMetadata, ...(workerSeen ? [] : [VERDICTS.samplerMissed])]
        : [workerSeen ? VERDICTS.beforeMetadata : VERDICTS.noWorker]
  const rows = journal.map((entry) => ({
    stage: entry?.stage,
    outcome: entry?.outcome,
    exitCode: entry?.exitCode,
    detail: entry?.detail,
  }))
  return (
    `the run ended before any token request (exit ${code}, signal ${signal}, ${elapsedMs} ms after ` +
    `spawn, worker seen: ${workerSeen}, metadata requests: ${metadataRequests}, journal ` +
    `${JSON.stringify(rows)}, token gate: ${gated}, armed at: ${armedAt}): ${verdicts.join('; ')}; the hung-credential case was not exercised. ` +
    `stderr: ${stderr.slice(-2000)}`
  )
}

function describeLiveObservation({
  label,
  startedAt,
  now = Date.now,
  workerPids,
  seen,
  supervisor,
  error,
  stderr,
}) {
  return (
    `${label}; elapsedMs=${now() - startedAt}, workerPids=${JSON.stringify([...workerPids])}, ` +
    `metadataRequests=${seen.metadataRequests}, tokenRequests=${seen.tokenSockets.length}, ` +
    `exit=${supervisor.exitCode}, signal=${supervisor.signalCode}, ` +
    `IPC connected=${supervisor.connected}, error=${error?.message ?? 'none'}; stderr: ${stderr.slice(-2000)}`
  )
}

let dir = ''
let server = null
let supervisor = null
let workerPids = new Set()
let stopSampler = async () => {}
let sockets = new Set()
beforeEach(() => {
  supervisor = null
  workerPids = new Set()
  sockets = new Set()
  stopSampler = async () => {}
  dir = mkdtempSync(path.join(os.tmpdir(), 'hpi-w12-'))
})
afterEach(async () => {
  await stopSampler()
  for (const pid of workerPids) {
    try {
      process.kill(pid, 'SIGKILL')
    } catch (error) {
      if (error.code !== 'ESRCH') throw error
    }
  }
  if (supervisor && supervisor.exitCode === null && supervisor.signalCode === null)
    supervisor.kill('SIGKILL')
  for (const socket of sockets) socket.destroy()
  if (server) await new Promise((resolve) => server.close(resolve))
  server = null
  rmSync(dir, { recursive: true, force: true })
})

/** metadata: the token request gets headers and never a body; everything else counts as a GCS request */
function startServer() {
  const seen = { tokenSockets: [], gcsRequests: [], metadataRequests: 0, tokenRequestedAt: null }
  server = http.createServer((req, res) => {
    const url = new URL(req.url || '/', 'http://127.0.0.1')
    if (url.pathname.startsWith('/computeMetadata/v1/')) {
      seen.metadataRequests += 1
      res.setHeader('metadata-flavor', 'Google')
      if (url.pathname.endsWith('/token')) {
        seen.tokenRequestedAt ??= Date.now()
        const record = { closed: false }
        req.socket.on('close', () => (record.closed = true))
        seen.tokenSockets.push(record)
        res.writeHead(200, { 'content-type': 'application/json' })
        return // never end: the credential request stays in flight
      }
      res.writeHead(200, { 'content-type': 'text/plain' })
      return res.end(url.pathname.endsWith('/project-id') ? 'w12-project' : 'w12')
    }
    seen.gcsRequests.push(`${req.method} ${url.pathname}`)
    res.writeHead(500)
    res.end()
  })
  server.on('connection', (socket) => {
    sockets.add(socket)
    socket.on('close', () => sockets.delete(socket))
  })
  return new Promise((resolve) =>
    server.listen(0, '127.0.0.1', () => resolve({ port: server.address().port, seen }))
  )
}

const execFileAsync = promisify(execFile)
async function childrenOf(pid) {
  const { stdout } = await execFileAsync('ps', ['-axo', 'pid=,ppid=,command='], {
    encoding: 'utf8',
    maxBuffer: 16 * 1024 * 1024,
  })
  return stdout
    .split('\n')
    .map((line) => line.trim().match(/^(\d+)\s+(\d+)\s+(.*)$/u))
    .filter((m) => m && Number(m[2]) === pid)
    .map((m) => ({ pid: Number(m[1]), command: m[3] }))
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
async function waitFor(predicate, label, ms = 15_000) {
  const started = Date.now()
  while (!predicate()) {
    if (Date.now() - started > ms)
      throw new Error(`timed out waiting for ${typeof label === 'function' ? label() : label}`)
    await new Promise((resolve) => setTimeout(resolve, 25))
  }
}

describe('compute-holdings-price-index · W12 real worker, credential that never answers', () => {
  it('exit 2 after the auth window, token socket closed, zero GCS requests, worker gone', async () => {
    const { port, seen } = await startServer()
    const env = { ...process.env }
    for (const name of [
      'GOOGLE_APPLICATION_CREDENTIALS',
      'GCE_METADATA_IP',
      'STORAGE_EMULATOR_HOST',
    ])
      delete env[name]
    Object.assign(env, {
      HPI_TEST_REAL_WORKER: '1',
      HPI_TEST_TOKEN_GATE: '1',
      HPI_TEST_TIMINGS: JSON.stringify(TIMINGS),
      HPI_TEST_POLICY: JSON.stringify({ me: 'owner' }),
      GCE_METADATA_HOST: `127.0.0.1:${port}`,
      STORAGE_EMULATOR_HOST: `http://127.0.0.1:${port}`,
      GCS_USE_AUTH_WITH_CUSTOM_ENDPOINT: '1',
      GCS_BUCKET_PRIVATE: 'hpi-w12-bucket',
      CLOUDSDK_CONFIG: dir,
      DETECT_GCP_RETRIES: '0',
    })
    const startedAt = Date.now()
    supervisor = spawn(
      process.execPath,
      [entry, '--mode', 'shadow', '--target-date', '2026-09-24', '--portfolio', 'me'],
      { cwd: repoRoot, env, stdio: ['ignore', 'pipe', 'pipe', 'ipc'] }
    )
    let supervisorError = null
    supervisor.on('error', (error) => {
      supervisorError = error
    })
    let armedAt = null
    supervisor.on('message', (message) => {
      if (message?.type === 'hpi-w12-auth-armed') armedAt = Date.now()
    })
    let stdout = ''
    let stderr = ''
    supervisor.stdout.on('data', (chunk) => (stdout += chunk))
    supervisor.stderr.on('data', (chunk) => (stderr += chunk))
    const exited = new Promise((resolve) =>
      supervisor.on('exit', (code, signal) =>
        resolve({ code, signal, elapsedMs: Date.now() - startedAt })
      )
    )
    const closed = new Promise((resolve) => supervisor.on('close', () => resolve(true)))

    // Record the worker while waiting, not only after the token request: it is forked at once and lives
    // until the run ends, but a request that comes late can be followed by the kill before `ps` runs.
    // The sampler loop is asynchronous so the metadata server in this process keeps answering.
    const sampleWorkers = async () => {
      const children = await childrenOf(supervisor.pid)
      for (const child of children) {
        if (!child.command.includes('hpi-runner/worker.js')) continue
        workerPids.add(child.pid)
      }
    }
    let sampling = true
    let samplerError = null
    const sampler = (async () => {
      while (sampling) {
        try {
          await sampleWorkers()
        } catch (error) {
          samplerError = error
          return
        }
        await new Promise((resolve) => setTimeout(resolve, 200))
      }
    })()
    stopSampler = async () => {
      sampling = false
      await sampler
    }
    const observation = (label) =>
      describeLiveObservation({
        label,
        startedAt,
        workerPids,
        seen,
        supervisor,
        error: supervisorError,
        stderr,
      })
    // A pre-token auth terminal violates the gate contract (gateBypassed); other
    // terminals/signals are otherEnd. Ungated diagnostics below classify historical runs.
    // A live startup stall gets its current observation in the bounded wait error.
    await waitFor(
      () =>
        samplerError !== null ||
        supervisorError !== null ||
        seen.tokenSockets.length > 0 ||
        supervisor.exitCode !== null ||
        supervisor.signalCode !== null,
      () => observation('W12 startup: the real worker to request a token'),
      60_000
    )
    sampling = false
    await sampler
    expect(samplerError, observation('W12 worker sampler failed')).toBeNull()
    expect(supervisorError, observation('W12 supervisor process error')).toBeNull()
    if (seen.tokenSockets.length === 0) {
      const ended = await exited
      await Promise.race([closed, new Promise((resolve) => setTimeout(resolve, 3_000))])
      const journal = stdout
        .split('\n')
        .filter(Boolean)
        .map((line) => {
          try {
            return JSON.parse(line)
          } catch {
            return { detail: `unparsed: ${line.slice(0, 200)}` }
          }
        })
      expect(
        seen.tokenSockets,
        describeEndBeforeToken({
          ...ended,
          journal,
          stderr,
          windowMs: TIMINGS.authWatchdogMs,
          gated: true,
          armedAt,
          workerSeen: workerPids.size > 0,
          metadataRequests: seen.metadataRequests,
        })
      ).not.toHaveLength(0)
    }
    await sampleWorkers()
    expect([...workerPids], stderr).toHaveLength(1)
    const [workerPid] = workerPids
    expect(armedAt, 'short auth deadline armed before the token observation').toBeNull()
    const tokenObservedAt = Date.now()
    expect(typeof seen.tokenRequestedAt, 'external token timestamp was not recorded').toBe('number')
    expect(
      seen.tokenRequestedAt,
      'external token timestamp was not recorded'
    ).toBeGreaterThanOrEqual(startedAt)
    expect(seen.tokenRequestedAt).toBeLessThanOrEqual(tokenObservedAt)
    expect(
      supervisor.connected,
      observation('W12 supervisor IPC closed before token observation')
    ).toBe(true)
    const sendError = await new Promise((resolve) =>
      supervisor.send({ type: 'hpi-w12-token-observed' }, (error) => resolve(error ?? null))
    )
    expect(sendError, observation('W12 token observation IPC failed')).toBeNull()
    await waitFor(
      () =>
        armedAt !== null ||
        supervisor.exitCode !== null ||
        supervisorError !== null ||
        !supervisor.connected,
      () => observation('W12 gate: supervisor auth timer armed'),
      5_000
    )
    expect(
      armedAt,
      observation('W12 supervisor did not arm the observed-token deadline')
    ).not.toBeNull()

    const result = await Promise.race([
      exited,
      new Promise((resolve) => setTimeout(() => resolve({ timedOut: true }), 20_000)),
    ])
    expect(result.timedOut, `supervisor did not exit; stderr: ${stderr}`).toBeUndefined()
    // W12 asks for zero GCS requests; with the token request hung, every GCS request would first need
    // auth headers, so this holds by construction here and does not by itself tell who ended the run
    expect(seen.gcsRequests, 'the worker reached GCS').toEqual([])
    // who ended the run: the supervisor's synthetic auth terminal, not a worker terminal from some later stage
    const journal = stdout
      .split('\n')
      .filter(Boolean)
      .map((line) => JSON.parse(line))
    expect(journal.map(({ stage, detail }) => ({ stage, detail }))).toEqual([
      { stage: SUPERVISOR_AUTH_TERMINAL.stage, detail: SUPERVISOR_AUTH_TERMINAL.detail },
    ])
    expect({ code: result.code, signal: result.signal }).toEqual({ code: 2, signal: null })
    expect(result.elapsedMs).toBeGreaterThanOrEqual(TIMINGS.authWatchdogMs)
    // Exclude startup entirely. This is only a coarse cleanup bound; exact journal and
    // process/socket data below prove that the supervisor ended the hung credential.
    const exitAt = startedAt + result.elapsedMs
    expect(exitAt - tokenObservedAt).toBeGreaterThanOrEqual(TIMINGS.authWatchdogMs)
    expect(exitAt - tokenObservedAt).toBeLessThan(
      TIMINGS.authWatchdogMs + 2 * TIMINGS.killAfterTermMs + 3_000
    )
    const pipesClosed = await Promise.race([
      closed,
      new Promise((resolve) => setTimeout(() => resolve(false), 3_000)),
    ])
    expect(pipesClosed, 'a child outlived the supervisor').toBe(true)

    const lines = stdout.split('\n').filter(Boolean)
    expect(lines).toHaveLength(1)
    // the supervisor's own synthetic terminal, not a worker terminal after the library timed out
    expect(JSON.parse(lines[0])).toMatchObject(SUPERVISOR_AUTH_TERMINAL)
    await waitFor(
      () => seen.tokenSockets.every((s) => s.closed),
      'the token socket to close',
      3_000
    )
    expect(alive(workerPid)).toBe(false)
    process.stdout.write(
      '[W12 witness] ' +
        JSON.stringify({
          spawnToTokenMs: seen.tokenRequestedAt - startedAt,
          tokenToGateMs: tokenObservedAt - seen.tokenRequestedAt,
          tokenToExitMs: exitAt - seen.tokenRequestedAt,
          workerPid,
          tokenRequests: seen.tokenSockets.length,
          gcsRequests: seen.gcsRequests.length,
          exitCode: result.code,
          socketClosed: seen.tokenSockets.every((socket) => socket.closed),
          workerGone: !alive(workerPid),
        }) +
        '\n'
    )
    workerPids.clear()
  }, 100_000)
})

describe('W12 diagnostic when the run ends before any token request', () => {
  const base = {
    code: 2,
    signal: null,
    elapsedMs: 6_200,
    journal: [SUPERVISOR_AUTH_TERMINAL],
    stderr: '',
    windowMs: 6_000,
    workerSeen: true,
    metadataRequests: 0,
  }
  const verdictsIn = (text) => Object.keys(VERDICTS).filter((key) => text.includes(VERDICTS[key]))

  it.each([
    ['the worker seen, no metadata request', {}, ['beforeMetadata']],
    ['metadata requests but no token request', { metadataRequests: 2 }, ['afterMetadata']],
    [
      'metadata requests from a worker the sampler missed',
      { workerSeen: false, metadataRequests: 1 },
      ['afterMetadata', 'samplerMissed'],
    ],
    ['no worker observed and no metadata request', { workerSeen: false }, ['noWorker']],
  ])('auth-window terminal, %s → %j', (_name, over, want) => {
    expect(verdictsIn(describeEndBeforeToken({ ...base, ...over }))).toEqual(want)
  })

  it.each([
    ['worker before metadata', {}],
    ['metadata already reached', { metadataRequests: 2 }],
    ['sampler missed the worker', { workerSeen: false }],
    ['an early armed receipt', { armedAt: 1200 }],
  ])('identifies a gated pre-token auth terminal: %s', (_name, over) => {
    const text = describeEndBeforeToken({ ...base, gated: true, ...over })
    expect(verdictsIn(text)).toEqual(['gateBypassed'])
    expect(text).toContain('gate was bypassed')
    expect(text).toContain(`token gate: true, armed at: ${over.armedAt ?? null}`)
    expect(text).not.toContain('a boot slower than the window')
    expect(text).not.toContain('a slow boot is not excluded')
  })

  it('does not attribute a gated non-auth terminal to gate bypass', () => {
    const text = describeEndBeforeToken({ ...base, gated: true, code: 99 })
    expect(verdictsIn(text)).toEqual(['otherEnd'])
  })

  it('leaves a slow boot open wherever nothing rules it out', () => {
    const seenWorker = describeEndBeforeToken(base)
    expect(seenWorker).toContain('a boot slower than the window, or a regression')
    expect(seenWorker).toContain('this run cannot tell which')
    // not seeing the worker is not evidence that it never booted slowly
    const unseenWorker = describeEndBeforeToken({ ...base, workerSeen: false })
    expect(unseenWorker).toContain('a slow boot is not excluded')
    expect(unseenWorker).toContain('this run cannot tell which')
  })

  it('prints what was observed', () => {
    const text = describeEndBeforeToken({ ...base, metadataRequests: 3 })
    expect(text).toContain('exit 2, signal null, 6200 ms after spawn')
    expect(text).toContain('worker seen: true, metadata requests: 3')
    expect(text).toContain(
      '[{"stage":"auth","outcome":"prerequisite_missing","exitCode":2,"detail":"no auth_ready within the auth window"}]'
    )
  })

  const terminal = (over) => [{ ...SUPERVISOR_AUTH_TERMINAL, ...over }]
  it.each([
    ['exit before the window elapsed', { elapsedMs: 900 }],
    ['the same detail under another stage', { journal: terminal({ stage: 'runner_bug' }) }],
    ['the same detail with another outcome', { journal: terminal({ outcome: 'runner_bug' }) }],
    ['a journal exit code other than 2', { journal: terminal({ exitCode: 1 }) }],
    ['a terminal that names blockers', { journal: terminal({ blockers: ['auth'] }) }],
    ['a terminal that lists portfolios', { journal: terminal({ portfolios: ['me'] }) }],
    ['a terminal with interrupted work', { journal: terminal({ interrupted: ['me'] }) }],
    [
      'a worker terminal from a later stage',
      { journal: [{ stage: 'run', outcome: 'runner_bug', exitCode: 2, detail: 'runner_bug' }] },
    ],
    ['two journal lines', { journal: [SUPERVISOR_AUTH_TERMINAL, SUPERVISOR_AUTH_TERMINAL] }],
    ['no journal line at all', { journal: [] }],
    ['an unparsed journal line', { journal: [{ detail: 'unparsed: {' }] }],
    ['a signal instead of exit 2', { code: null, signal: 'SIGKILL' }],
    ['exit 1', { code: 1 }],
  ])('flags %s as a possible regression', (_name, over) => {
    expect(verdictsIn(describeEndBeforeToken({ ...base, ...over }))).toEqual(['otherEnd'])
  })
})

// A manual scheduler gives data assertions for the gate, independent of machine load or
// test timeout. Restoring the fork-time timer changes scheduled/fired data immediately.
describe('W12 token-gated auth timer boundary', () => {
  function harness() {
    const scheduled = []
    const cancelled = []
    let armed = 0
    const timers = tokenGatedTimers(
      {
        setTimeout(callback, ms) {
          const job = { callback, ms }
          scheduled.push(job)
          return job
        },
        clearTimeout(job) {
          cancelled.push(job)
        },
      },
      () => {
        armed += 1
      }
    )
    return { timers, scheduled, cancelled, armed: () => armed }
  }

  it('keeps the short auth deadline unscheduled until the external token observation', () => {
    const h = harness()
    let fired = false
    h.timers.setTimeout(() => {
      fired = true
    }, 1000)
    for (const job of h.scheduled) job.callback()
    expect({ scheduled: h.scheduled.length, fired, armed: h.armed() }).toEqual({
      scheduled: 0,
      fired: false,
      armed: 0,
    })
    h.timers.open()
    expect(h.scheduled.map(({ ms }) => ms)).toEqual([1000])
    expect(h.armed()).toBe(1)
    h.scheduled[0].callback()
    expect(fired).toBe(true)
  })

  it('latches a token observation that arrives before timer registration', () => {
    const h = harness()
    h.timers.open()
    expect(h.scheduled).toEqual([])
    h.timers.setTimeout(() => {}, 1000)
    expect({ delays: h.scheduled.map(({ ms }) => ms), armed: h.armed() }).toEqual({
      delays: [1000],
      armed: 1,
    })
  })

  it('fails explicitly if the supervisor first-timer contract changes', () => {
    const h = harness()
    expect(() => h.timers.setTimeout(() => {}, 500)).toThrow(
      'W12 expected first timer to be auth (1000 ms), got 500'
    )
    expect(h.scheduled).toEqual([])
  })

  it('does not rearm on duplicate token observations', () => {
    const h = harness()
    h.timers.setTimeout(() => {}, 1000)
    h.timers.open()
    h.timers.open()
    expect({ scheduled: h.scheduled.length, armed: h.armed() }).toEqual({ scheduled: 1, armed: 1 })
  })

  it('cannot revive an auth timer cleared before the token arrived', () => {
    const h = harness()
    const auth = h.timers.setTimeout(() => {}, 1000)
    h.timers.clearTimeout(auth)
    h.timers.open()
    expect({ scheduled: h.scheduled.length, armed: h.armed() }).toEqual({ scheduled: 0, armed: 0 })
  })

  it('clears the armed auth handle and passes later cleanup timers through', () => {
    const h = harness()
    const auth = h.timers.setTimeout(() => {}, 1000)
    const reap = h.timers.setTimeout(() => {}, 500)
    expect(h.scheduled.map(({ ms }) => ms)).toEqual([500])
    h.timers.open()
    h.timers.clearTimeout(auth)
    h.timers.clearTimeout(reap)
    expect(h.cancelled.map(({ ms }) => ms)).toEqual([1000, 500])
  })
})

describe('W12 live startup diagnostic', () => {
  it('reports the observation at failure, including stderr, rather than only a wait label', async () => {
    const state = {
      label: 'W12 startup',
      startedAt: 1000,
      now: () => 1200,
      workerPids: new Set([17]),
      seen: { metadataRequests: 2, tokenSockets: [] },
      supervisor: { exitCode: 99, signalCode: null, connected: false },
      error: new Error('probe error'),
      stderr: 'probe stderr',
    }
    // A deliberately expired wait tests diagnostic data with no real-time scheduling race.
    await expect(
      waitFor(
        () => false,
        () => describeLiveObservation(state),
        -1
      )
    ).rejects.toThrow(
      'timed out waiting for W12 startup; elapsedMs=200, workerPids=[17], metadataRequests=2, tokenRequests=0, exit=99, signal=null, IPC connected=false, error=probe error; stderr: probe stderr'
    )
  })
})
