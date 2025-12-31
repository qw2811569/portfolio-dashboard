// @ts-check
/**
 * Deploy self-reload — the real implementation (2026-07-16 review, Codex blockers #5 and #6).
 *
 * The deployment suite injects a fake `scheduleWebhookReloadImpl` everywhere, so it proves the call
 * site and its ordering — and nothing about the thing that actually runs in production. Codex
 * demonstrated the hole: inserting `return undefined` at the top of the real scheduleWebhookReload
 * left that suite green at 19/19. This file drives the real function with an injected spawn.
 *
 * The observability asymmetry it pins: a SUCCESSFUL reload SIGINTs the caller, so success can never
 * be acknowledged. Only failure is observable — reaching an exit handler at all means we were not
 * replaced. Modelling that as `scheduled` + failure-on-nonzero (rather than "confirmed") is the
 * whole contract.
 */
import { EventEmitter } from 'node:events'
import { describe, expect, it, vi } from 'vitest'

// Skip the module's top-level app.listen(3010) on import — the same guard the sibling
// vmDeployWebhook.test.js uses. Without it, importing vm-deploy-webhook.mjs binds port 3010, which
// collides in CI when both webhook suites run in parallel: EADDRINUSE surfaces as an unhandled error
// and fails the run with exit 1 even though every assertion passes (it passed locally only because
// 3010 happened to be free). A DYNAMIC import is required so these env vars are set BEFORE the
// module's top-level listen runs — a static import is hoisted above them.
process.env.WEBHOOK_TEST_MODE = '1'
process.env.WEBHOOK_PORT = String(54000 + Math.floor(Math.random() * 1000))

const { scheduleWebhookReload } = await import('../../scripts/vm-deploy-webhook.mjs')

/** Minimal ChildProcess stand-in: emits like the real thing, records unref(). */
function fakeChild() {
  const child = /** @type {any} */ (new EventEmitter())
  child.unref = vi.fn()
  return child
}

function makeSpawn(child) {
  return vi.fn(() => child)
}

describe('scheduleWebhookReload · the real detached handoff', () => {
  it('spawns pm2 detached, ignores stdio, and unrefs so it outlives this process', () => {
    const child = fakeChild()
    const spawnImpl = makeSpawn(child)

    const result = scheduleWebhookReload({
      pm2Bin: '/usr/local/bin/pm2',
      ecosystem: '/repo/deploy/pm2-ecosystem.config.cjs',
      appName: 'jcv-deploy-webhook',
      cwd: '/repo',
      spawnImpl,
    })

    // Deleting the body (Codex's `return undefined` mutation) fails here.
    expect(spawnImpl).toHaveBeenCalledTimes(1)
    const [bin, argv, opts] = spawnImpl.mock.calls[0]
    expect(bin).toBe('/usr/local/bin/pm2')
    expect(argv).toEqual([
      'startOrReload',
      '/repo/deploy/pm2-ecosystem.config.cjs',
      '--only',
      'jcv-deploy-webhook',
      '--update-env',
    ])
    // --only must name ONLY the webhook: the whole point is that services were already reloaded in
    // the awaited command, and pm2 batches by process list rather than by --only order.
    expect(argv).not.toContain('jcv-api')

    expect(opts).toMatchObject({ cwd: '/repo', detached: true, stdio: 'ignore' })
    // Without unref() the deploy process would stay alive waiting on the child that is about to
    // kill it.
    expect(child.unref).toHaveBeenCalledTimes(1)

    // Never claim confirmation — success is structurally unobservable here.
    expect(result).toEqual({ status: 'scheduled' })
  })

  it('reports a durable failure when pm2 exits non-zero (this is the silent path)', () => {
    const child = fakeChild()
    const onOutcome = vi.fn()

    scheduleWebhookReload({ pm2Bin: 'pm2', onOutcome, spawnImpl: makeSpawn(child) })

    // spawn() succeeded; pm2 itself rejected the command (bad ecosystem file / daemon refusal).
    // That emits 'exit', NOT 'error' — the case the original code could not see.
    child.emit('exit', 1, null)

    expect(onOutcome).toHaveBeenCalledTimes(1)
    expect(onOutcome).toHaveBeenCalledWith(
      expect.objectContaining({ status: 'failed', reason: 'pm2-nonzero-exit', exitCode: 1 })
    )
  })

  it('reports a durable failure when the launch itself fails', () => {
    const child = fakeChild()
    const onOutcome = vi.fn()

    scheduleWebhookReload({ pm2Bin: '/nope/pm2', onOutcome, spawnImpl: makeSpawn(child) })
    child.emit('error', new Error('spawn /nope/pm2 ENOENT'))

    expect(onOutcome).toHaveBeenCalledWith(
      expect.objectContaining({ status: 'failed', reason: 'spawn-error', exitCode: null })
    )
  })

  it('does not report failure on a clean exit(0, null)', () => {
    const clean = fakeChild()
    const onClean = vi.fn()
    scheduleWebhookReload({ pm2Bin: 'pm2', onOutcome: onClean, spawnImpl: makeSpawn(clean) })
    // The CLI issued the reload and returned before the daemon swapped us out — benign race.
    clean.emit('exit', 0, null)
    expect(onClean).not.toHaveBeenCalled()
  })

  it('reports failure when the pm2 CLI child is killed by a signal (Codex R3)', () => {
    // A SUCCESSFUL reload SIGINTs THIS webhook, not the CLI child. So a signalled child we are still
    // alive to observe (operator kill / OOM / service-manager SIGTERM) means the reload did NOT
    // complete — the old webhook keeps running. Treating it as benign (the previous behaviour) left
    // the deployment silently recorded succeeded. Reverting to `code === 0 || signal` reds this.
    const signalled = fakeChild()
    const onSignal = vi.fn()
    scheduleWebhookReload({ pm2Bin: 'pm2', onOutcome: onSignal, spawnImpl: makeSpawn(signalled) })
    signalled.emit('exit', null, 'SIGTERM')
    expect(onSignal).toHaveBeenCalledWith(
      expect.objectContaining({ status: 'failed', reason: 'reload-killed-by-signal' })
    )
  })

  it('survives having no onOutcome callback', () => {
    const child = fakeChild()
    expect(() => {
      scheduleWebhookReload({ pm2Bin: 'pm2', spawnImpl: makeSpawn(child) })
      child.emit('exit', 1, null)
    }).not.toThrow()
  })
})

describe('scheduleWebhookReload · watchdog for a wedged pm2 daemon (Codex R2 #2)', () => {
  it('reports reload-timeout when the child neither exits nor errors within the deadline', () => {
    const child = fakeChild()
    child.kill = vi.fn()
    const onOutcome = vi.fn()
    let fire = null
    const setTimeoutImpl = vi.fn((cb) => {
      fire = cb
      return { unref: vi.fn() }
    })
    const clearTimeoutImpl = vi.fn()

    scheduleWebhookReload({
      pm2Bin: 'pm2',
      onOutcome,
      spawnImpl: makeSpawn(child),
      timeoutMs: 60000,
      setTimeoutImpl,
      clearTimeoutImpl,
    })

    // No 'exit', no 'error' — the daemon is hung. Trip the watchdog.
    expect(onOutcome).not.toHaveBeenCalled()
    fire()

    expect(child.kill).toHaveBeenCalledWith('SIGKILL')
    expect(onOutcome).toHaveBeenCalledWith(
      expect.objectContaining({ status: 'failed', reason: 'reload-timeout', exitCode: null })
    )
  })

  it('clears the watchdog on a clean exit so it cannot double-report', () => {
    const child = fakeChild()
    const onOutcome = vi.fn()
    let fire = null
    const timerHandle = { unref: vi.fn() }
    const setTimeoutImpl = vi.fn((cb) => {
      fire = cb
      return timerHandle
    })
    const clearTimeoutImpl = vi.fn()

    scheduleWebhookReload({
      pm2Bin: 'pm2',
      onOutcome,
      spawnImpl: makeSpawn(child),
      setTimeoutImpl,
      clearTimeoutImpl,
    })

    child.emit('exit', 0, null) // benign success race
    expect(clearTimeoutImpl).toHaveBeenCalledWith(timerHandle)
    expect(onOutcome).not.toHaveBeenCalled()

    // Even if a stale watchdog somehow fired afterwards, `settled` must swallow it.
    if (fire) fire()
    expect(onOutcome).not.toHaveBeenCalled()
  })

  it('a non-zero exit clears the watchdog and reports exactly once', () => {
    const child = fakeChild()
    const onOutcome = vi.fn()
    let fire = null
    const clearTimeoutImpl = vi.fn()

    scheduleWebhookReload({
      pm2Bin: 'pm2',
      onOutcome,
      spawnImpl: makeSpawn(child),
      setTimeoutImpl: (cb) => {
        fire = cb
        return { unref: vi.fn() }
      },
      clearTimeoutImpl,
    })

    child.emit('exit', 1, null)
    expect(clearTimeoutImpl).toHaveBeenCalled()
    expect(onOutcome).toHaveBeenCalledTimes(1)

    if (fire) fire() // a late watchdog must not add a second report
    expect(onOutcome).toHaveBeenCalledTimes(1)
  })
})
