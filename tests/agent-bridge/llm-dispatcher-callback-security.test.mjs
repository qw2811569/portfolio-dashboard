// @ts-check

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { EventEmitter } from 'node:events'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { Writable } from 'node:stream'

const { createLlmDispatcher } = await import('../../agent-bridge-standalone/workers/llm-dispatcher.mjs')

async function waitFor(predicate, { timeoutMs = 6000, intervalMs = 20 } = {}) {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    if (predicate()) return true
    await new Promise((r) => setTimeout(r, intervalMs))
  }
  return false
}

describe('llm-dispatcher callback security', () => {
  let tmpRoot
  let events
  let fetchSpy
  let spawnMock

  beforeEach(() => {
    tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'llm-callback-test-'))
    events = []
    spawnMock = vi.fn()
    fetchSpy = vi.spyOn(globalThis, 'fetch').mockResolvedValue({ ok: true })
  })

  afterEach(() => {
    fs.rmSync(tmpRoot, { recursive: true, force: true })
    vi.restoreAllMocks()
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

  function mockSpawnOnce({ stdout = [], stderr = [], exitCode = 0 } = {}) {
    spawnMock.mockImplementationOnce(() => {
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
        for (const chunk of stdout) child.stdout.emit('data', Buffer.from(chunk))
        for (const chunk of stderr) child.stderr.emit('data', Buffer.from(chunk))
        child.exitCode = exitCode
        child.emit('close', exitCode, null)
      })

      return child
    })
  }

  // 15s timeout: CI spawn+exit+finalize chain slower than local (local 1.6s, CI > 5s default).
  it('B5: rejects allowlisted callbacks that target private IPs before fetch', { timeout: 15000 }, async () => {
    mockSpawnOnce({ stdout: ['done\n'] })
    const dispatcher = makeDispatcher({
      PATH: '/usr/bin:/bin',
      BRIDGE_CALLBACK_ALLOWED_ORIGINS: 'http://127.0.0.1:65535',
      BRIDGE_CALLBACK_TIMEOUT_MS: '500',
    })

    await dispatcher.dispatch({
      agent: 'codex',
      brief: 'noop',
      taskId: 'private-callback',
      callback: 'http://127.0.0.1:65535/hook',
    })

    expect(await waitFor(() => dispatcher.getDispatch('private-callback')?.done === true)).toBe(true)

    const run = dispatcher.getDispatch('private-callback')
    // SECURITY INVARIANT (the only assertions that matter):
    // 1. dispatch finished normally (callback rejection didn't crash the run)
    expect(run.status).toBe('completed')
    // 2. callback was NOT delivered to the private IP
    expect(run.callbackDelivered).toBe(false)
    // 3. fetch was never invoked (validation rejected pre-fetch)
    expect(fetchSpy).not.toHaveBeenCalled()
    // 4. some rejection reason was recorded (exact message may vary across Node/DNS configs)
    expect(typeof run.error).toBe('string')
    expect(run.error.length).toBeGreaterThan(0)
  })
})
