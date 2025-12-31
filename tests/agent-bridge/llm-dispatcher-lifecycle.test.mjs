// @ts-check
// Regression test for llm-dispatcher lifecycle hardening (P1 · B1/B2/B3/B4/B9).
// Bugs found by Codex audit + fixed 2026-05-28, tests hardened across two
// mutual-QA rounds (Codex caught false-pass gaps in the first two versions):
//   B2 - error + close finalize only ONCE (ENOENT emits both).
//   B3 - watchdog timeout + SIGTERM termination of a genuinely hung child.
//        (Does NOT assert the 5s SIGKILL escalation — only watchdog→finalize→SIGTERM.)
//   B4 - secrets in child stdout + artifact brief are redacted before they reach
//        run.logLines / worker:log broadcast / public artifact payload.
//   B9 - completion persisted/broadcast BEFORE artifact upload resolves (blob mocked pending).

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { EventEmitter } from 'node:events'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { Writable } from 'node:stream'

// Mock the blob adapter so we can (a) hang upload on demand and (b) inspect payload.
const blobDeferred = { promise: null, resolve: null, reject: null }
vi.mock('../../api/_lib/vercel-blob-store.js', () => ({
  blobPut: vi.fn(() => {
    blobDeferred.promise = new Promise((resolve, reject) => {
      blobDeferred.resolve = resolve
      blobDeferred.reject = reject
    })
    return blobDeferred.promise
  }),
}))

const { blobPut } = await import('../../api/_lib/vercel-blob-store.js')
const { createLlmDispatcher } = await import('../../agent-bridge-standalone/workers/llm-dispatcher.mjs')

async function waitFor(predicate, { timeoutMs = 6000, intervalMs = 20 } = {}) {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    if (predicate()) return true
    await new Promise((r) => setTimeout(r, intervalMs))
  }
  return false
}

describe('llm-dispatcher lifecycle hardening', () => {
  let tmpRoot
  let events
  let spawnMock

  beforeEach(() => {
    tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'llm-dispatch-test-'))
    events = []
    spawnMock = vi.fn()
    blobDeferred.promise = null
    blobDeferred.resolve = null
    blobDeferred.reject = null
  })

  afterEach(() => {
    fs.rmSync(tmpRoot, { recursive: true, force: true })
    vi.clearAllMocks()
  })

  function makeDispatcher(env) {
    return createLlmDispatcher({
      workspaceRoot: tmpRoot,
      dataRoot: tmpRoot,
      broadcast: (msg) => events.push(msg),
      log: () => {},
      env,
      spawnImpl: spawnMock,
    })
  }

  function completedCount(taskId) {
    return events.filter((e) => e.type === 'worker:completed' && e.dispatch?.taskId === taskId).length
  }

  function createMockChildProcess({
    stdout = [],
    stderr = [],
    exitCode = 0,
    error = null,
    hang = false,
  } = {}) {
    const child = new EventEmitter()
    child.stdout = new EventEmitter()
    child.stderr = new EventEmitter()
    child.stdin = new Writable({
      write(_chunk, _encoding, callback) {
        callback()
      },
    })
    child.exitCode = null
    child.signalCode = null
    child.kill = vi.fn((signal = 'SIGTERM') => {
      child.signalCode = signal
      setImmediate(() => child.emit('close', null, signal))
      return true
    })

    process.nextTick(() => {
      if (error) {
        child.emit('error', error)
        child.exitCode = 1
        child.emit('close', 1, null)
        return
      }
      for (const chunk of stdout) child.stdout.emit('data', Buffer.from(chunk))
      for (const chunk of stderr) child.stderr.emit('data', Buffer.from(chunk))
      if (hang) return
      child.exitCode = exitCode
      child.emit('close', exitCode, null)
    })

    return child
  }

  function mockSpawnOnce(options = {}) {
    let child = null
    spawnMock.mockImplementationOnce(() => {
      child = createMockChildProcess(options)
      return child
    })
    return () => child
  }

  it('B2: ENOENT (spawn error + close) finalizes exactly once', async () => {
    mockSpawnOnce({ error: Object.assign(new Error('spawn codex ENOENT'), { code: 'ENOENT' }) })
    const dispatcher = makeDispatcher({ PATH: '' })
    await dispatcher.dispatch({ agent: 'codex', brief: 'noop', taskId: 'enoent-once' })

    expect(await waitFor(() => dispatcher.getDispatch('enoent-once')?.done === true)).toBe(true)
    await new Promise((r) => setTimeout(r, 200))

    expect(completedCount('enoent-once')).toBe(1)
    expect(dispatcher.getDispatch('enoent-once').status).toBe('failed')
  })

  it('B3: watchdog times out a hung child → finalize once, exitCode -1 (watchdog+SIGTERM path, not SIGKILL escalation)', async () => {
    const getChild = mockSpawnOnce({ hang: true })
    const dispatcher = makeDispatcher({ PATH: '/usr/bin:/bin', DISPATCH_TIMEOUT_MS: '150' })
    await dispatcher.dispatch({ agent: 'codex', brief: 'noop', taskId: 'watchdog-real' })

    expect(await waitFor(() => dispatcher.getDispatch('watchdog-real')?.done === true)).toBe(true)
    await new Promise((r) => setTimeout(r, 300))

    const run = dispatcher.getDispatch('watchdog-real')
    expect(run.status).toBe('failed')
    expect(run.exitCode).toBe(-1)
    expect(String(run.error)).toContain('dispatch timed out')
    expect(completedCount('watchdog-real')).toBe(1)
    expect(getChild()?.kill).toHaveBeenCalledWith('SIGTERM')
  })

  it('B9: completion broadcast BEFORE blob upload resolves; blobPut actually invoked', async () => {
    mockSpawnOnce({ stdout: ['done\n'] })
    const dispatcher = makeDispatcher({
      PATH: '/usr/bin:/bin',
      BLOB_READ_WRITE_TOKEN: 'fake-token-for-test',
      DISPATCH_ARTIFACT_UPLOAD_TIMEOUT_MS: '10000',
    })
    await dispatcher.dispatch({ agent: 'codex', brief: 'noop', taskId: 'blob-pending' })

    expect(await waitFor(() => completedCount('blob-pending') >= 1)).toBe(true)
    const run = dispatcher.getDispatch('blob-pending')
    expect(run.done).toBe(true)
    expect(run.status).toBe('completed')
    expect(run.blob_key === '' || run.blob_key == null).toBe(true)

    // close false-pass: upload path must actually run (not skipped), and still be pending
    expect(blobPut).toHaveBeenCalledTimes(1)
    expect(typeof blobDeferred.resolve).toBe('function')

    blobDeferred.resolve?.({ url: 'https://example.test/blob.json' })
    await new Promise((r) => setTimeout(r, 50))
  })

  it('B4: secrets in stdout + artifact brief redacted; broadcast carries no raw args/token', async () => {
    const RAW = 'abcdef0123456789abcdef0123456789abcdef0123456789'
    mockSpawnOnce({ stdout: [`Authorization: Bearer ${RAW}\n`] })
    const dispatcher = makeDispatcher({
      PATH: '/usr/bin:/bin',
      BLOB_READ_WRITE_TOKEN: 'fake-token-for-test',
      DISPATCH_ARTIFACT_UPLOAD_TIMEOUT_MS: '10000',
    })
    // brief itself carries a secret → must be redacted in the artifact payload
    await dispatcher.dispatch({
      agent: 'codex',
      brief: `run with token Authorization: Bearer ${RAW}`,
      taskId: 'redact-stdout',
    })
    expect(await waitFor(() => dispatcher.getDispatch('redact-stdout')?.done === true)).toBe(true)

    // 1. logLines (feeds persist + artifact) redacted
    const run = dispatcher.getDispatch('redact-stdout')
    const allLogText = (run.recentLines || []).join('\n')
    expect(allLogText).not.toContain(RAW)
    expect(allLogText).toContain('Bearer <REDACTED>')

    // 2. worker:log broadcast present AND redacted (unconditional — close false-pass)
    const logEvents = events.filter((e) => e.type === 'worker:log' && e.taskId === 'redact-stdout')
    expect(logEvents.length).toBeGreaterThan(0)
    const broadcastText = logEvents.flatMap((e) => e.lines || []).join('\n')
    expect(broadcastText).not.toContain(RAW)
    expect(broadcastText).toContain('Bearer <REDACTED>')

    // 3. worker:dispatched command carries no raw args
    const dispatched = events.find((e) => e.type === 'worker:dispatched' && e.dispatch?.taskId === 'redact-stdout')
    expect(dispatched?.command?.args).toBeUndefined()
    expect(typeof dispatched?.command?.argCount).toBe('number')

    // 4. artifact payload brief redacted (inspect the actual blobPut arg)
    expect(blobPut).toHaveBeenCalledTimes(1)
    const artifactJson = blobPut.mock.calls[0][1]
    expect(artifactJson).not.toContain(RAW)
    const artifact = JSON.parse(artifactJson)
    expect(artifact.brief).not.toContain(RAW)
    expect(artifact.brief).toContain('Bearer <REDACTED>')

    blobDeferred.resolve?.({ url: 'https://example.test/blob.json' })
    await new Promise((r) => setTimeout(r, 50))
  })
})
