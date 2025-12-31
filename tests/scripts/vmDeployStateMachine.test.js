// @ts-check

import { spawn } from 'node:child_process'
import fs from 'node:fs'
import { spawnSync } from 'node:child_process'
import { pathToFileURL } from 'node:url'
import { appendFile, chmod, mkdtemp, mkdir, rm, symlink, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  DEPLOY_STATES,
  DurableDeployStore,
  acquireDeploySingleFlightLock,
  atomicWriteJson,
  buildReleaseManifest,
  createIdleDeployState,
  isValidTransition,
  pollCommitAwareHealth,
  validateHealthResponse,
  validateReleaseManifest,
  writeReleaseManifest,
} from '../../scripts/vm-deploy-state.mjs'
import {
  acceptDurableDeployment,
  DeployCrashInjectionError,
  DurableDeployStateMachine,
} from '../../scripts/vm-deploy-state-machine.mjs'
import { createReleaseDeployEffects } from '../../scripts/vm-deploy-release.mjs'

const SHA_A = 'a'.repeat(40)
const SHA_B = 'b'.repeat(40)
const SHA_OLD = 'c'.repeat(40)
const tempDirs = []

async function tempDir(prefix = 'b3b-state-') {
  const directory = await mkdtemp(path.join(os.tmpdir(), prefix))
  tempDirs.push(directory)
  return directory
}

function clone(value) {
  return structuredClone(value)
}

class MemoryStore {
  constructor(initial = createIdleDeployState(0)) {
    this.state = clone(initial)
    this.events = []
    this.transitions = []
    this.rollbackCount = 0
    this.root = '/mock/state'
  }

  read() {
    return clone(this.state)
  }

  transition(toState, patch = {}) {
    this.state = {
      ...this.state,
      ...clone(patch),
      state: toState,
      sequence: this.state.sequence + 1,
      updatedAt: new Date(this.state.sequence + 1).toISOString(),
    }
    this.transitions.push({ state: toState, action: this.state.action?.name || null })
    return this.read()
  }

  append(event) {
    this.events.push(clone(event))
    if (event.rollback === true) this.rollbackCount += 1
    return event
  }

  countRollbacksSince() {
    return this.rollbackCount
  }
}

function effectHarness({
  previousRelease = null,
  previousReleaseMissing = false,
  fail = {},
  crash = {},
} = {}) {
  let currentRelease = previousRelease
  const calls = []
  const call = async (name, fn = () => undefined) => {
    calls.push(name)
    const result = fn()
    if (crash[name]) throw new DeployCrashInjectionError(`crash after ${name}`)
    if (fail[name]) {
      const error = new Error(`${name} failed`)
      if (fail[name] === 'network') error.code = 'ENETUNREACH'
      throw error
    }
    return result
  }
  const effects = {
    nginxSyncRequired: fail.syncNginx === 'required',
    checkDeepScan: () => call('checkDeepScan', () => ({ gated: false })),
    captureCurrentIdentity: () =>
      call('captureCurrentIdentity', () => ({
        pid: currentRelease === previousRelease ? 10 : 20,
        startedAt: currentRelease === previousRelease ? 'old' : 'new',
      })),
    prepareCheckout: (state) =>
      call('prepareCheckout', () => ({ stagingDir: `/mock/checkouts/${state.runId}` })),
    installDependencies: () => call('installDependencies'),
    build: () => call('build'),
    prepareRelease: (state) =>
      call('prepareRelease', () => ({ candidateRelease: `/mock/releases/${state.targetSha}` })),
    validateRelease: () => call('validateRelease'),
    assertRuntimeReady: () => call('assertRuntimeReady'),
    currentRelease: async () => currentRelease,
    activateRelease: (state) =>
      call('activateRelease', () => {
        currentRelease = state.candidateRelease
      }),
    targetIsRunning: () => call('targetIsRunning', () => false),
    reloadServices: () => call('reloadServices'),
    syncNginx: () => call('syncNginx'),
    verifyRelease: (_state, { onProgress }) =>
      call('verifyRelease', async () => {
        await onProgress?.({ healthySince: '2026-07-20T00:00:00.000Z' })
        return { verifiedAt: '2026-07-20T00:00:31.000Z' }
      }),
    commitSuccess: () => call('commitSuccess'),
    cleanupReleases: () => call('cleanupReleases'),
    cleanupStaging: () => call('cleanupStaging'),
    previousReleaseAvailable: () => call('previousReleaseAvailable', () => !previousReleaseMissing),
    restorePreviousRelease: (state) =>
      call('restorePreviousRelease', () => {
        currentRelease = state.previousRelease
      }),
    reloadPreviousServices: () => call('reloadPreviousServices'),
    verifyRollback: () =>
      call('verifyRollback', () => ({ verifiedAt: '2026-07-20T00:01:00.000Z' })),
    scheduleWebhookReload: () => call('scheduleWebhookReload'),
  }
  return { effects, calls, getCurrentRelease: () => currentRelease }
}

function controllerHarness(options = {}) {
  const initial = createIdleDeployState(0)
  initial.lastVerifiedSha = options.previousSha || null
  const store = new MemoryStore(initial)
  const harness = effectHarness(options)
  let nextId = 0
  const controller = new DurableDeployStateMachine({
    store,
    effects: harness.effects,
    now: () => 1_700_000_000_000 + nextId,
    randomUUID: () => `run-${++nextId}`,
    lockFactory: () => ({ release: vi.fn() }),
  })
  return { controller, store, ...harness }
}

afterEach(async () => {
  vi.restoreAllMocks()
  await Promise.all(
    tempDirs.splice(0).map((directory) => rm(directory, { recursive: true, force: true }))
  )
})

describe('B3-b durable state and journal', () => {
  it('has nine named states including startup reconciliation', () => {
    expect(DEPLOY_STATES).toEqual([
      'idle',
      'reconciling',
      'pulling',
      'building',
      'swapping',
      'reloading',
      'verifying',
      'failed',
      'recovering',
    ])
  })

  it('enforces the transition table and rejects backwards jumps', () => {
    expect(isValidTransition('idle', 'pulling')).toBe(true)
    expect(isValidTransition('pulling', 'building')).toBe(true)
    expect(isValidTransition('building', 'swapping')).toBe(true)
    expect(isValidTransition('swapping', 'reloading')).toBe(true)
    expect(isValidTransition('reloading', 'verifying')).toBe(true)
    expect(isValidTransition('verifying', 'idle')).toBe(true)
    expect(isValidTransition('verifying', 'recovering')).toBe(true)
    expect(isValidTransition('building', 'idle')).toBe(false)
    expect(isValidTransition('verifying', 'building')).toBe(false)
  })

  it('reads an empty state without creating a missing state directory', async () => {
    const parent = await tempDir('b3b-state-readonly-')
    const root = path.join(parent, 'missing-state-root')
    const store = new DurableDeployStore({ root, now: () => 1000 })

    expect(store.read()).toMatchObject({ state: 'idle', sequence: 0 })
    expect(fs.existsSync(root)).toBe(false)
  })

  it('keeps controller startup write-intent by creating the state root for its lock', async () => {
    const parent = await tempDir('b3b-state-resume-')
    const root = path.join(parent, 'missing-state-root')
    const store = new DurableDeployStore({ root, now: () => 1000 })
    const controller = new DurableDeployStateMachine({
      store,
      effects: {},
      lockFactory: ({ root: lockRoot }) =>
        acquireDeploySingleFlightLock({
          root: lockRoot,
          spawnSyncImpl: vi.fn(() => ({ status: 0, error: null })),
        }),
    })

    await expect(controller.run()).resolves.toMatchObject({ status: 'idle' })
    expect(fs.existsSync(root)).toBe(true)
  })

  it('explicitly fsyncs the file before rename and the parent directory after rename', () => {
    const operations = []
    let fd = 10
    const fsImpl = {
      mkdirSync: vi.fn(),
      openSync: vi.fn(() => fd++),
      fchmodSync: vi.fn((value, mode) => {
        expect([value, mode]).toEqual([10, 0o600])
        operations.push('mode')
      }),
      writeFileSync: vi.fn(() => operations.push('write')),
      fsyncSync: vi.fn((value) => operations.push(value === 10 ? 'file-fsync' : 'dir-fsync')),
      closeSync: vi.fn(),
      renameSync: vi.fn(() => operations.push('rename')),
      unlinkSync: vi.fn(),
    }

    atomicWriteJson('/state/state.json', { ok: true }, { fsImpl })

    expect(operations).toEqual(['mode', 'write', 'file-fsync', 'rename', 'dir-fsync'])
  })

  it('preserves explicit public and private JSON permissions under umask 0077', async () => {
    const root = await tempDir('b3b-state-mode-')
    const moduleUrl = pathToFileURL(path.join(process.cwd(), 'scripts/vm-deploy-state.mjs')).href
    const child = spawnSync(
      process.execPath,
      [
        '--input-type=module',
        '-e',
        `import { atomicWriteJson } from ${JSON.stringify(moduleUrl)};
         process.umask(0o077);
         atomicWriteJson(process.argv[1] + '/private.json', { ok: true });
         atomicWriteJson(process.argv[1] + '/public.json', { ok: true }, { mode: 0o644 });`,
        root,
      ],
      { encoding: 'utf8' }
    )
    expect(child.status, `${child.stdout}\n${child.stderr}`).toBe(0)
    expect(fs.statSync(path.join(root, 'private.json')).mode & 0o777).toBe(0o600)
    expect(fs.statSync(path.join(root, 'public.json')).mode & 0o777).toBe(0o644)
  })

  it('persists state atomically and rejects a stale sequence writer', async () => {
    const root = await tempDir()
    const store = new DurableDeployStore({ root, now: () => 1000 })
    const pulling = store.transition('pulling', { runId: 'run-1', targetSha: SHA_A })

    expect(new DurableDeployStore({ root }).read()).toMatchObject({
      state: 'pulling',
      runId: 'run-1',
      targetSha: SHA_A,
      sequence: pulling.sequence,
    })
    expect(() => store.transition('building', {}, { expectedSequence: 0 })).toThrow(
      /stale deploy transition/u
    )
  })

  it('redacts journal messages and never serializes payload or env fields', async () => {
    const root = await tempDir()
    const store = new DurableDeployStore({ root })
    store.append({
      type: 'failure',
      runId: 'run-1',
      targetSha: SHA_A,
      state: 'failed',
      message:
        'Authorization: Bearer super-secret-token password=hunter2 SERVICE_API_KEY=visible-key',
      payload: { secret: 'must-not-appear' },
      env: { API_KEY: 'must-not-appear' },
    })

    const journal = fs.readFileSync(path.join(root, 'runs.jsonl'), 'utf8')
    expect(journal).toContain('[REDACTED]')
    expect(journal).not.toContain('super-secret-token')
    expect(journal).not.toContain('hunter2')
    expect(journal).not.toContain('visible-key')
    expect(journal).not.toContain('payload')
    expect(journal).not.toContain('API_KEY')
  })

  it('counts a torn journal tail conservatively against the rollback circuit breaker', async () => {
    const root = await tempDir()
    const store = new DurableDeployStore({ root })
    store.append({ type: 'transition', runId: 'run-1', targetSha: SHA_A, state: 'verifying' })
    await appendFile(path.join(root, 'runs.jsonl'), '{"type":"rollback-attempt"')
    expect(store.countRollbacksSince(0)).toBe(1)
  })

  it('counts rollback attempts, not rollback completion records, against the hourly bound', async () => {
    const root = await tempDir()
    const store = new DurableDeployStore({ root })
    store.append({ type: 'rollback-attempt', rollback: true })
    store.append({ type: 'rollback-complete', rollback: true })
    expect(store.countRollbacksSince(0)).toBe(1)
  })

  it('fails closed on disk-full before rename', () => {
    const renameSync = vi.fn()
    const fsImpl = {
      mkdirSync: vi.fn(),
      openSync: vi.fn(() => 10),
      fchmodSync: vi.fn(),
      writeFileSync: vi.fn(),
      fsyncSync: vi.fn(() => {
        const error = new Error('no space')
        error.code = 'ENOSPC'
        throw error
      }),
      closeSync: vi.fn(),
      renameSync,
      unlinkSync: vi.fn(),
    }

    expect(() => atomicWriteJson('/state/state.json', { state: 'pulling' }, { fsImpl })).toThrow(
      /no space/u
    )
    expect(renameSync).not.toHaveBeenCalled()
  })

  it('fails closed when the declared mode cannot be applied', () => {
    const failure = Object.assign(new Error('fchmod denied'), { code: 'EPERM' })
    const fsImpl = {
      mkdirSync: vi.fn(),
      openSync: vi.fn(() => 10),
      fchmodSync: vi.fn(() => {
        throw failure
      }),
      writeFileSync: vi.fn(),
      fsyncSync: vi.fn(),
      closeSync: vi.fn(),
      renameSync: vi.fn(),
      unlinkSync: vi.fn(),
    }

    expect(() =>
      atomicWriteJson('/state/public.json', { ok: true }, { fsImpl, mode: 0o644 })
    ).toThrow(failure)
    expect(fsImpl.writeFileSync).not.toHaveBeenCalled()
    expect(fsImpl.renameSync).not.toHaveBeenCalled()
    expect(fsImpl.closeSync).toHaveBeenCalledWith(10)
    expect(fsImpl.unlinkSync).toHaveBeenCalledTimes(1)
  })

  it('uses a nonblocking OS flock and overwrites stale metadata after takeover', async () => {
    const root = await tempDir()
    await writeFile(path.join(root, 'deploy.lock'), '{"pid":999999,"acquiredAt":"old"}\n')
    const spawnSyncImpl = vi.fn(() => ({ status: 0, error: null }))
    const lock = acquireDeploySingleFlightLock({ root, spawnSyncImpl })

    expect(spawnSyncImpl).toHaveBeenCalledWith(
      'flock',
      ['-n', '3'],
      expect.objectContaining({ stdio: expect.arrayContaining([expect.any(Number)]) })
    )
    expect(fs.readFileSync(path.join(root, 'deploy.lock'), 'utf8')).toContain(
      `"pid":${process.pid}`
    )
    lock.release()
    expect(() => lock.release()).not.toThrow()
  })

  it('does not steal a live OS lock', async () => {
    const root = await tempDir()
    const lock = acquireDeploySingleFlightLock({
      root,
      spawnSyncImpl: vi.fn(() => ({ status: 1, error: null })),
    })
    expect(lock).toBeNull()
  })
})

describe('B3-b release manifest and commit-aware verification', () => {
  it('writes artifact hashes and rejects a partial or modified release', async () => {
    const release = await tempDir('b3b-release-')
    await mkdir(path.join(release, 'dist'), { recursive: true })
    await mkdir(path.join(release, 'api'), { recursive: true })
    await writeFile(path.join(release, 'dist', 'index.html'), '<html>ok</html>')
    await writeFile(path.join(release, 'api', 'health.js'), 'export default true')
    const manifest = buildReleaseManifest(release, { runId: 'run-1', targetSha: SHA_A })
    writeReleaseManifest(release, manifest)

    expect(validateReleaseManifest(release, { runId: 'run-1', targetSha: SHA_A })).toMatchObject({
      runId: 'run-1',
      targetSha: SHA_A,
      artifacts: expect.arrayContaining([
        expect.objectContaining({ path: 'dist/index.html', bytes: 15 }),
        expect.objectContaining({ path: 'api/health.js' }),
      ]),
    })
    const publicManifest = fs.readFileSync(
      path.join(release, 'dist', 'release-manifest.json'),
      'utf8'
    )
    expect(publicManifest).toContain('artifactRootHash')
    expect(publicManifest).not.toContain('api/health.js')
    // The public manifest is served by nginx (www-data) for the commit-aware verifier, so it must be
    // world-readable (0644); the canonical manifest stays owner-only (0600), read only by the app.
    expect(fs.statSync(path.join(release, 'dist', 'release-manifest.json')).mode & 0o777).toBe(
      0o644
    )
    expect(fs.statSync(path.join(release, '.jcv-release-manifest.json')).mode & 0o777).toBe(0o600)
    await writeFile(path.join(release, 'dist', 'index.html'), 'partial')
    expect(() => validateReleaseManifest(release, { targetSha: SHA_A })).toThrow(
      /artifact hash mismatch/u
    )
  })

  it('rsync-killed partial copy cannot advance without a complete manifest', async () => {
    const release = await tempDir('b3b-partial-')
    await mkdir(path.join(release, 'dist'), { recursive: true })
    await writeFile(path.join(release, 'dist', 'index.html'), 'half-copy')
    expect(() => validateReleaseManifest(release, { targetSha: SHA_A })).toThrow()
  })

  it('rejects PM2-online style HTTP 500, SHA mismatch, empty routes, and an old PID', () => {
    const healthy = {
      status: 200,
      body: {
        ok: true,
        gitCommit: SHA_A,
        releasePath: '/release/a',
        routeCount: 2,
        pid: 22,
        startedAt: '2026-07-20T00:00:00Z',
      },
    }
    expect(() =>
      validateHealthResponse({
        response: { ...healthy, status: 500 },
        targetSha: SHA_A,
        expectedRelease: '/release/a',
        realpathImpl: path.resolve,
      })
    ).toThrow(/HTTP 500/u)
    expect(() =>
      validateHealthResponse({
        response: healthy,
        targetSha: SHA_B,
        expectedRelease: '/release/a',
        realpathImpl: path.resolve,
      })
    ).toThrow(/SHA mismatch/u)
    expect(() =>
      validateHealthResponse({
        response: {
          ...healthy,
          body: { ...healthy.body, releasePath: '/release/b' },
        },
        targetSha: SHA_A,
        expectedRelease: '/release/a',
        realpathImpl: path.resolve,
      })
    ).toThrow(/releasePath mismatch/u)
    expect(() =>
      validateHealthResponse({
        response: { ...healthy, body: { ...healthy.body, routeCount: 0 } },
        targetSha: SHA_A,
        expectedRelease: '/release/a',
        realpathImpl: path.resolve,
      })
    ).toThrow(/routeCount/u)
    expect(() =>
      validateHealthResponse({
        response: healthy,
        targetSha: SHA_A,
        expectedRelease: '/release/a',
        oldIdentity: { pid: 22, startedAt: 'old' },
        realpathImpl: path.resolve,
      })
    ).toThrow(/generation did not change/u)
    expect(() =>
      validateHealthResponse({
        response: healthy,
        targetSha: SHA_A,
        expectedRelease: '/release/a',
        minimumStartedAtMs: Date.parse('2026-07-20T00:00:01Z'),
        realpathImpl: path.resolve,
      })
    ).toThrow(/started before reload intent/u)
  })

  it('polls loopback and public health across the full 30-second min_uptime window', async () => {
    let nowMs = 0
    const urls = []
    const result = await pollCommitAwareHealth({
      targetSha: SHA_A,
      expectedRelease: '/release/a',
      oldIdentity: { pid: 1, startedAt: 'old' },
      healthUrls: ['http://127.0.0.1/healthz', 'https://public/healthz'],
      manifestPath: '/release/manifest.json',
      staticManifestUrl: 'https://public/release-manifest.json',
      readManifestImpl: vi.fn(async () => ({ targetSha: SHA_A })),
      httpGetImpl: vi.fn(async (url) => {
        urls.push(url)
        if (url.endsWith('/release-manifest.json')) {
          return { status: 200, body: { targetSha: SHA_A } }
        }
        return {
          status: 200,
          body: {
            ok: true,
            gitCommit: SHA_A,
            releasePath: '/release/a',
            routeCount: 5,
            pid: 2,
            startedAt: '2026-07-20T00:00:00Z',
          },
        }
      }),
      minUptimeMs: 30_000,
      pollIntervalMs: 10_000,
      deadlineAt: 40_000,
      now: () => nowMs,
      sleep: async (ms) => {
        nowMs += ms
      },
      realpathImpl: path.resolve,
    })

    expect(result.ok).toBe(true)
    expect(nowMs).toBe(30_000)
    expect(urls.filter((url) => url === 'http://127.0.0.1/healthz').length).toBe(4)
    expect(urls.filter((url) => url === 'https://public/healthz').length).toBe(4)
    expect(urls.filter((url) => url.endsWith('/release-manifest.json')).length).toBe(4)
  })

  it('rejects loopback/public workers that report different release paths', async () => {
    let nowMs = 0
    let healthCall = 0
    await expect(
      pollCommitAwareHealth({
        targetSha: SHA_A,
        expectedRelease: '/release/a',
        healthUrls: ['http://127.0.0.1/healthz', 'https://public/healthz'],
        manifestPath: '/release/a/.jcv-release-manifest.json',
        readManifestImpl: vi.fn(async () => ({ targetSha: SHA_A })),
        httpGetImpl: vi.fn(async () => {
          healthCall += 1
          return {
            status: 200,
            body: {
              ok: true,
              gitCommit: SHA_A,
              releasePath: healthCall === 1 ? '/release/a' : '/release/b',
              routeCount: 5,
              pid: 2,
              startedAt: '2026-07-20T00:00:00Z',
            },
          }
        }),
        minUptimeMs: 0,
        pollIntervalMs: 1,
        deadlineAt: 0,
        now: () => nowMs,
        sleep: async (ms) => {
          nowMs += ms
        },
        realpathImpl: path.resolve,
      })
    ).rejects.toThrow(/releasePath mismatch/u)
  })
})

describe('B3-b controller failure and recovery matrix', () => {
  it('CAS-retries durable acceptance when another writer wins the idle transition', async () => {
    const root = await tempDir('b3b-accept-race-')
    const store = new DurableDeployStore({ root })
    const originalTransition = store.transition.bind(store)
    let injected = false
    store.transition = (toState, patch, options) => {
      if (!injected && options?.expectedSequence === 0) {
        injected = true
        originalTransition(
          'pulling',
          { runId: 'racing-run', targetSha: SHA_A, deliveryId: 'delivery-a' },
          { expectedSequence: 0 }
        )
      }
      return originalTransition(toState, patch, options)
    }

    const accepted = acceptDurableDeployment(
      store,
      { branch: 'main', commit: SHA_B, delivery: 'delivery-b' },
      { randomUUID: () => 'run-b' }
    )

    expect(accepted).toMatchObject({ runId: 'racing-run', targetSha: SHA_B, queued: true })
    expect(store.read()).toMatchObject({
      runId: 'racing-run',
      targetSha: SHA_A,
      pendingSha: SHA_B,
      pendingDeliveryId: 'delivery-b',
    })
  })

  it('deduplicates an accepted delivery before and after its verified run', async () => {
    const { controller, store, calls } = controllerHarness()
    const first = controller.accept({ branch: 'main', commit: SHA_A, delivery: 'delivery-a' })
    const activeDuplicate = controller.accept({
      branch: 'main',
      commit: SHA_A,
      delivery: 'delivery-a',
    })
    expect(activeDuplicate).toMatchObject({
      runId: first.runId,
      queued: true,
      duplicate: true,
    })
    expect(store.read().pendingSha).toBeNull()

    await controller.run()
    const completedDuplicate = controller.accept({
      branch: 'main',
      commit: SHA_A,
      delivery: 'delivery-a',
    })
    expect(completedDuplicate).toMatchObject({
      runId: first.runId,
      queued: false,
      duplicate: true,
    })
    expect(calls.filter((call) => call === 'prepareCheckout')).toHaveLength(1)
  })

  it('does not lose a newer pending SHA racing verify finalization', async () => {
    const root = await tempDir('b3b-finalize-race-')
    const store = new DurableDeployStore({ root })
    store.transition('pulling', { runId: 'run-a', targetSha: SHA_A, deliveryId: 'delivery-a' })
    store.transition('building')
    store.transition('swapping')
    store.transition('reloading')
    const stale = store.transition('verifying', {
      pendingSha: SHA_B,
      pendingDeliveryId: 'delivery-b',
      pendingBranch: 'main',
    })
    const originalTransition = store.transition.bind(store)
    let injected = false
    store.transition = (toState, patch, options) => {
      if (!injected && toState === 'pulling' && options?.expectedSequence === stale.sequence) {
        injected = true
        originalTransition(
          'verifying',
          {
            pendingSha: SHA_OLD,
            pendingDeliveryId: 'delivery-c',
            pendingBranch: 'main',
          },
          { expectedSequence: stale.sequence }
        )
      }
      return originalTransition(toState, patch, options)
    }
    const controller = new DurableDeployStateMachine({
      store,
      effects: {},
      randomUUID: () => 'run-c',
      lockFactory: () => ({ release: vi.fn() }),
    })

    controller.finishIdle(stale, { outcome: 'succeeded', verifiedSha: SHA_A })

    expect(store.read()).toMatchObject({
      state: 'pulling',
      runId: 'run-c',
      targetSha: SHA_OLD,
      deliveryId: 'delivery-c',
      pendingSha: null,
      lastVerifiedSha: SHA_A,
    })
  })

  it('boots an empty real durable store and completes the first v2 release', async () => {
    const root = await tempDir('b3b-controller-store-')
    const store = new DurableDeployStore({ root })
    const harness = effectHarness()
    const controller = new DurableDeployStateMachine({
      store,
      effects: harness.effects,
      randomUUID: () => 'run-real-store',
      lockFactory: () => ({ release: vi.fn() }),
    })
    controller.accept({ branch: 'main', commit: SHA_A, delivery: 'first-v2' })
    await controller.run()
    expect(new DurableDeployStore({ root }).read()).toMatchObject({
      state: 'idle',
      lastVerifiedSha: SHA_A,
      lastOutcome: 'succeeded',
    })
  })

  it('persists a verified rollback through the real transition guard', async () => {
    const root = await tempDir('b3b-controller-rollback-')
    const store = new DurableDeployStore({ root })
    store.transition('idle', { lastVerifiedSha: SHA_OLD })
    const harness = effectHarness({
      previousRelease: '/mock/releases/old',
      fail: { verifyRelease: true },
    })
    const controller = new DurableDeployStateMachine({
      store,
      effects: harness.effects,
      randomUUID: () => 'run-real-rollback',
      lockFactory: () => ({ release: vi.fn() }),
    })
    controller.accept({ branch: 'main', commit: SHA_A })
    await controller.run()
    expect(store.read()).toMatchObject({
      state: 'idle',
      lastVerifiedSha: SHA_OLD,
      lastOutcome: 'failed-recovered',
    })
  })

  it('runs the isolated release path and moves honest history/cleanup after verification', async () => {
    const { controller, store, calls } = controllerHarness()
    controller.accept({ branch: 'main', commit: SHA_A, delivery: 'delivery-1' })
    await controller.run()

    expect(store.read()).toMatchObject({
      state: 'idle',
      lastVerifiedSha: SHA_A,
      lastOutcome: 'succeeded',
    })
    expect(calls.indexOf('prepareCheckout')).toBeLessThan(calls.indexOf('installDependencies'))
    expect(calls.indexOf('assertRuntimeReady')).toBeLessThan(calls.indexOf('activateRelease'))
    expect(calls.indexOf('verifyRelease')).toBeLessThan(calls.indexOf('commitSuccess'))
    expect(calls.indexOf('commitSuccess')).toBeLessThan(calls.indexOf('cleanupReleases'))
    expect(calls.indexOf('cleanupReleases')).toBeLessThan(calls.indexOf('scheduleWebhookReload'))
  })

  it('coalesces two rapid pushes and automatically promotes pendingSha after the first verify', async () => {
    const { controller, store, calls } = controllerHarness()
    controller.accept({ branch: 'main', commit: SHA_A, delivery: 'delivery-a' })
    controller.accept({ branch: 'main', commit: SHA_B, delivery: 'delivery-b' })
    expect(store.read()).toMatchObject({ targetSha: SHA_A, pendingSha: SHA_B })

    await controller.run()

    expect(store.read()).toMatchObject({ state: 'idle', lastVerifiedSha: SHA_B, pendingSha: null })
    expect(calls.filter((call) => call === 'prepareCheckout')).toHaveLength(2)
    expect(store.events.filter((event) => event.outcome === 'promoted-pending')).toHaveLength(1)
  })

  it('resumes a webhook killed during verifying instead of resetting idle', async () => {
    const state = {
      ...createIdleDeployState(0),
      state: 'verifying',
      runId: 'run-resume',
      targetSha: SHA_A,
      candidateRelease: `/mock/releases/${SHA_A}`,
      deadlineAt: '2099-01-01T00:00:00.000Z',
      oldServiceIdentity: { pid: 1, startedAt: 'old' },
    }
    const store = new MemoryStore(state)
    const { effects, calls } = effectHarness()
    const controller = new DurableDeployStateMachine({
      store,
      effects,
      lockFactory: () => ({ release: vi.fn() }),
    })

    await controller.run()

    expect(calls[0]).toBe('verifyRelease')
    expect(calls).not.toContain('prepareCheckout')
    expect(store.read()).toMatchObject({ state: 'idle', lastVerifiedSha: SHA_A })
  })

  it('resumes verifying from a real durable store after controller process recreation', async () => {
    const root = await tempDir('b3b-controller-crash-resume-')
    const firstStore = new DurableDeployStore({ root })
    const firstHarness = effectHarness()
    const firstController = new DurableDeployStateMachine({
      store: firstStore,
      effects: firstHarness.effects,
      randomUUID: () => 'run-cross-process-resume',
      lockFactory: () => ({ release: vi.fn() }),
    })
    firstController.accept({ branch: 'main', commit: SHA_A, delivery: 'delivery-resume' })

    while (firstStore.read().state !== 'verifying') {
      await firstController.runState(firstStore.read())
    }

    const persistedAtCrash = new DurableDeployStore({ root }).read()
    expect(persistedAtCrash).toMatchObject({
      state: 'verifying',
      runId: 'run-cross-process-resume',
      targetSha: SHA_A,
      candidateRelease: `/mock/releases/${SHA_A}`,
    })
    expect(firstHarness.calls).not.toContain('verifyRelease')

    const resumedStore = new DurableDeployStore({ root })
    const resumedHarness = effectHarness()
    const resumedController = new DurableDeployStateMachine({
      store: resumedStore,
      effects: resumedHarness.effects,
      lockFactory: () => ({ release: vi.fn() }),
    })
    await resumedController.run()

    expect(resumedHarness.calls[0]).toBe('verifyRelease')
    expect(resumedHarness.calls).not.toEqual(
      expect.arrayContaining([
        'prepareCheckout',
        'installDependencies',
        'build',
        'prepareRelease',
        'activateRelease',
        'reloadServices',
      ])
    )
    expect(
      [...firstHarness.calls, ...resumedHarness.calls].filter((call) => call === 'activateRelease')
    ).toHaveLength(1)
    expect(
      [...firstHarness.calls, ...resumedHarness.calls].filter((call) => call === 'reloadServices')
    ).toHaveLength(1)
    expect(new DurableDeployStore({ root }).read()).toMatchObject({
      state: 'idle',
      lastRunId: 'run-cross-process-resume',
      lastVerifiedSha: SHA_A,
      lastOutcome: 'succeeded',
    })
  })

  it('reconciles a reloading crash by observing the target before deciding to reload again', async () => {
    const state = {
      ...createIdleDeployState(0),
      state: 'reloading',
      runId: 'run-reload-resume',
      targetSha: SHA_A,
      candidateRelease: `/mock/releases/${SHA_A}`,
      deadlineAt: '2099-01-01T00:00:00.000Z',
    }
    const store = new MemoryStore(state)
    const harness = effectHarness()
    harness.effects.targetIsRunning = async () => true
    const controller = new DurableDeployStateMachine({
      store,
      effects: harness.effects,
      lockFactory: () => ({ release: vi.fn() }),
    })
    await controller.run()
    expect(harness.calls).not.toContain('reloadServices')
    expect(store.read().state).toBe('idle')
  })

  it.each(['prepareCheckout', 'installDependencies', 'build', 'prepareRelease'])(
    'build-fail-before-swap at %s leaves the live release untouched',
    async (failure) => {
      const { controller, store, getCurrentRelease } = controllerHarness({
        previousRelease: '/mock/releases/old',
        previousSha: SHA_OLD,
        fail: { [failure]: true },
      })
      controller.accept({ branch: 'main', commit: SHA_A })
      await controller.run()
      expect(getCurrentRelease()).toBe('/mock/releases/old')
      expect(store.read()).toMatchObject({ state: 'idle', lastOutcome: 'failed-pre-swap' })
    }
  )

  it('runtime-indirection failure is pre-swap and never restores or reloads identity', async () => {
    const harness = controllerHarness({
      previousRelease: '/mock/releases/old',
      previousSha: SHA_OLD,
      fail: { assertRuntimeReady: true },
    })
    harness.controller.accept({ branch: 'main', commit: SHA_A })
    await harness.controller.run()

    expect(harness.getCurrentRelease()).toBe('/mock/releases/old')
    expect(harness.calls).toContain('assertRuntimeReady')
    expect(harness.calls).not.toContain('activateRelease')
    expect(harness.calls).not.toContain('restorePreviousRelease')
    expect(harness.calls).not.toContain('reloadPreviousServices')
    expect(harness.store.read()).toMatchObject({
      state: 'idle',
      lastOutcome: 'failed-pre-swap',
    })
  })

  it('reload failure restores, reloads, and verifies the previous release exactly once', async () => {
    const harness = controllerHarness({
      previousRelease: '/mock/releases/old',
      previousSha: SHA_OLD,
      fail: { reloadServices: true },
    })
    // Only the candidate reload fails; rollback reload must be allowed.
    harness.effects.reloadServices = vi.fn(async () => {
      harness.calls.push('reloadServices')
      throw new Error('reload failed')
    })
    harness.controller.accept({ branch: 'main', commit: SHA_A })
    await harness.controller.run()

    expect(harness.getCurrentRelease()).toBe('/mock/releases/old')
    expect(harness.calls).toContain('restorePreviousRelease')
    expect(harness.calls).toContain('reloadPreviousServices')
    expect(harness.calls).toContain('verifyRollback')
    expect(harness.store.read()).toMatchObject({
      state: 'idle',
      lastVerifiedSha: SHA_OLD,
      lastOutcome: 'failed-recovered',
    })
    expect(harness.store.events.filter((event) => event.type === 'rollback-attempt')).toHaveLength(
      1
    )
  })

  it('verify failure rolls back and never records target success', async () => {
    const harness = controllerHarness({
      previousRelease: '/mock/releases/old',
      previousSha: SHA_OLD,
      fail: { verifyRelease: true },
    })
    harness.controller.accept({ branch: 'main', commit: SHA_A })
    await harness.controller.run()

    expect(harness.getCurrentRelease()).toBe('/mock/releases/old')
    expect(harness.store.read().lastVerifiedSha).toBe(SHA_OLD)
    expect(
      harness.store.events.some(
        (event) => event.type === 'run-complete' && event.targetSha === SHA_A
      )
    ).toBe(false)
  })

  it('blocks rollback before restore when the previous release or manifest is missing', async () => {
    const harness = controllerHarness({
      previousRelease: '/mock/releases/missing',
      previousReleaseMissing: true,
      previousSha: SHA_OLD,
      fail: { verifyRelease: true },
    })
    harness.controller.accept({ branch: 'main', commit: SHA_A })
    await harness.controller.run()

    expect(harness.calls).toContain('previousReleaseAvailable')
    expect(harness.calls).not.toContain('restorePreviousRelease')
    expect(harness.store.read()).toMatchObject({
      state: 'failed',
      rollback: expect.objectContaining({
        status: 'blocked',
        reason: 'previous release missing',
      }),
      error: expect.objectContaining({ redactedMessage: 'previous release missing' }),
    })
  })

  it('per-hour rollback limit stops recovery without a loop', async () => {
    const harness = controllerHarness({
      previousRelease: '/mock/releases/old',
      previousSha: SHA_OLD,
      fail: { verifyRelease: true },
    })
    harness.store.rollbackCount = 2
    harness.controller.accept({ branch: 'main', commit: SHA_A })
    await harness.controller.run()
    expect(harness.store.read()).toMatchObject({
      state: 'failed',
      rollback: expect.objectContaining({ status: 'blocked' }),
    })
    expect(harness.calls).not.toContain('restorePreviousRelease')
  })

  it('a distinct pending SHA proceeds after a bounded rollback terminal state', async () => {
    const harness = controllerHarness({
      previousRelease: '/mock/releases/old',
      previousSha: SHA_OLD,
    })
    let verifications = 0
    harness.effects.verifyRelease = async () => {
      verifications += 1
      if (verifications === 1) throw new Error('first target unhealthy')
      return { verifiedAt: '2026-07-20T00:00:31.000Z' }
    }
    harness.store.rollbackCount = 2
    harness.controller.accept({ branch: 'main', commit: SHA_A, delivery: 'delivery-a' })
    harness.controller.accept({ branch: 'main', commit: SHA_B, delivery: 'delivery-b' })

    await harness.controller.run()

    expect(harness.store.read()).toMatchObject({
      state: 'idle',
      lastVerifiedSha: SHA_B,
      lastOutcome: 'succeeded',
      pendingSha: null,
    })
    expect(verifications).toBe(2)
  })

  it('optional nginx failure becomes degraded success while required failure recovers', async () => {
    const optional = controllerHarness({ fail: { syncNginx: true } })
    optional.controller.accept({ branch: 'main', commit: SHA_A })
    await optional.controller.run()
    expect(optional.store.read().lastOutcome).toBe('succeeded-degraded')

    const required = controllerHarness({
      previousRelease: '/mock/releases/old',
      previousSha: SHA_OLD,
      fail: { syncNginx: 'required' },
    })
    required.controller.accept({ branch: 'main', commit: SHA_A })
    await required.controller.run()
    expect(required.store.read()).toMatchObject({
      lastOutcome: 'failed-recovered',
      lastVerifiedSha: SHA_OLD,
    })
  })

  it('post-verify history or retention failure degrades without rolling back healthy live code', async () => {
    const harness = controllerHarness({ fail: { cleanupReleases: true } })
    harness.controller.accept({ branch: 'main', commit: SHA_A })
    await harness.controller.run()
    expect(harness.getCurrentRelease()).toBe(`/mock/releases/${SHA_A}`)
    expect(harness.store.read()).toMatchObject({
      state: 'idle',
      lastVerifiedSha: SHA_A,
      lastOutcome: 'succeeded-degraded',
    })
    expect(harness.calls).not.toContain('restorePreviousRelease')
  })

  // #1257（Codex #1042 R3）：cleanup 的 75 要真的一路傳到 durable warning 與 succeeded-degraded。
  // 真的 vm-atomic-deploy.sh＋真的 createReleaseDeployEffects().cleanupReleases＋真的狀態機；
  // 只有 runCommand 照 vm-deploy-webhook.mjs 的 runCommand 語意複製（那支模組一 import 就 listen 3010，
  // 不能在測試裡載入）：spawn shell、exit 0 才 resolve、否則 reject `Command failed (${code}): …`——
  // 75 在 error.message 裡，不是 error.code。差別只有 stdio 改成 pipe 收 stderr 當 log 見證。
  it('#1257：候選 release 解析不出來 → shell exit 75 → postVerify 記 warning、succeeded-degraded、候選留著', async () => {
    const box = await tempDir('b1257-cleanup-chain-')
    const target = path.join(box, 'target')
    const releases = path.join(target, 'releases')
    for (const name of ['r1', 'r2', 'r3', 'r4', 'r5'])
      await mkdir(path.join(releases, name, 'dist'), { recursive: true })
    await symlink(path.join(releases, 'r5'), path.join(target, 'current'))
    await chmod(path.join(releases, 'r1'), 0o000)
    /** @type {Array<{ command: string, code: number | null, stderr: string }>} */
    const children = []
    const runCommandImpl = (/** @type {string} */ command, /** @type {any} */ { cwd } = {}) =>
      new Promise((resolve, reject) => {
        const child = spawn(command, { cwd, shell: true, stdio: ['ignore', 'pipe', 'pipe'] })
        let stderr = ''
        child.stderr.on('data', (b) => (stderr += b))
        child.on('exit', (code) => {
          children.push({ command, code, stderr })
          if (code === 0) return resolve(undefined)
          reject(new Error(`Command failed (${code}): ${command}`))
        })
        child.on('error', reject)
      })
    const real = createReleaseDeployEffects(
      {
        stateRoot: path.join(box, 'state'),
        sourceRepoDir: process.cwd(),
        targetRoot: target,
        atomicDeployScript: path.resolve('scripts/vm-atomic-deploy.sh'),
        pm2Bin: 'pm2',
        serviceTargets: [],
        healthUrls: [],
        keepReleases: 2,
      },
      {
        runCommandImpl,
        // PM2 沒有任何 entry 指在 releases 底下：受保護的只有 candidate 與 previous
        runCommandCapturedImpl: async () => ({ stdout: '[]', stderr: '' }),
        checkDeepScanGateImpl: async () => ({ gated: false }),
        scheduleWebhookReloadImpl: async () => undefined,
      }
    )
    const harness = controllerHarness()
    harness.effects.cleanupReleases = (/** @type {any} */ state) =>
      real.cleanupReleases({
        ...state,
        candidateRelease: path.join(releases, 'r5'),
        previousRelease: path.join(releases, 'r4'),
      })
    try {
      harness.controller.accept({ branch: 'main', commit: SHA_A })
      await harness.controller.run()
    } finally {
      await chmod(path.join(releases, 'r1'), 0o755)
    }
    const cleanup = children.find((c) => / cleanup /u.test(c.command))
    expect(cleanup?.code).toBe(75)
    expect(cleanup?.stderr).toContain('解析不出 release 路徑')
    const final = harness.store.read()
    expect(final).toMatchObject({
      state: 'idle',
      lastVerifiedSha: SHA_A,
      lastOutcome: 'succeeded-degraded',
    })
    const events = /** @type {any[]} */ (harness.store.events)
    expect(events.find((e) => e.type === 'run-complete')?.outcome).toBe('succeeded-degraded')
    const warned = events.filter((e) => e.type === 'warning')
    expect(warned.map((e) => e.warning).join('\n')).toContain(
      'cleanup-verified-releases failed after health verification: Command failed (75)'
    )
    expect(harness.calls).not.toContain('restorePreviousRelease')
    // keep 2、removable 3：r1 解析不出（留著、不扣額度）、r2 r3 刪、r4 r5 受保護
    expect(fs.readdirSync(releases).sort()).toEqual(['r1', 'r4', 'r5'])
  })

  it.each([
    'prepareCheckout',
    'installDependencies',
    'build',
    'prepareRelease',
    'activateRelease',
    'reloadServices',
    'verifyRelease',
    'commitSuccess',
    'cleanupReleases',
  ])('crash injection after %s leaves write-ahead intended state durable', async (sideEffect) => {
    const harness = controllerHarness({ crash: { [sideEffect]: true } })
    harness.controller.accept({ branch: 'main', commit: SHA_A })
    await expect(harness.controller.run()).rejects.toBeInstanceOf(DeployCrashInjectionError)
    expect(harness.store.read()).toMatchObject({
      action: expect.objectContaining({
        name: sideEffect === 'prepareCheckout' ? 'prepare-isolated-checkout' : expect.any(String),
        status: 'intended',
      }),
    })
    expect(harness.store.read().state).not.toBe('idle')
  })

  it.each(['restorePreviousRelease', 'reloadPreviousServices', 'verifyRollback'])(
    'crash injection after rollback side effect %s remains recoverable and bounded',
    async (sideEffect) => {
      const crash = { [sideEffect]: true }
      const harness = controllerHarness({
        previousRelease: '/mock/releases/old',
        previousSha: SHA_OLD,
        fail: { verifyRelease: true },
        crash,
      })
      harness.controller.accept({ branch: 'main', commit: SHA_A })
      await expect(harness.controller.run()).rejects.toBeInstanceOf(DeployCrashInjectionError)
      expect(harness.store.read()).toMatchObject({
        state: 'recovering',
        action: expect.objectContaining({ status: 'intended' }),
      })
      expect(
        harness.store.events.filter((event) => event.type === 'rollback-attempt')
      ).toHaveLength(1)

      delete crash[sideEffect]
      // A torn append can be counted conservatively twice; it must not turn resuming the
      // already-started logical rollback into a second per-hour attempt.
      harness.store.rollbackCount = 2
      await harness.controller.run()
      expect(harness.store.read()).toMatchObject({
        state: 'idle',
        lastVerifiedSha: SHA_OLD,
        lastOutcome: 'failed-recovered',
      })
      expect(
        harness.store.events.filter((event) => event.type === 'rollback-attempt')
      ).toHaveLength(1)
    }
  )
})
