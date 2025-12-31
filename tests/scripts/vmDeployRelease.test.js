// @ts-check

import { readFileSync } from 'node:fs'
import { cp, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createReleaseDeployEffects } from '../../scripts/vm-deploy-release.mjs'

process.env.WEBHOOK_TEST_MODE = '1'
const { runDeployment } = await import('../../scripts/vm-deploy-webhook.mjs')

const SHA_A = 'a'.repeat(40)
const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..')
const tempDirs = []

async function tempDir() {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'b3b-release-wiring-'))
  tempDirs.push(directory)
  return directory
}

function releaseConfig(overrides = {}) {
  return {
    stateRoot: '/state',
    sourceRepoDir: '/runtime/repo',
    targetRoot: '/var/www/app',
    remote: 'origin',
    branch: 'main',
    installCommand: 'npm install',
    buildCommand: 'npm run build',
    atomicDeployScript: '/runtime/repo/scripts/vm-atomic-deploy.sh',
    pm2Bin: '/bin/pm2',
    serviceTargets: ['jcv-api', 'agent-bridge'],
    managedTargets: ['jcv-api', 'agent-bridge', 'jcv-deploy-webhook'],
    healthUrls: ['http://127.0.0.1:3000/healthz', 'https://public/healthz'],
    minUptimeMs: 30_000,
    verifyTimeoutMs: 180_000,
    verifyPollIntervalMs: 1_000,
    nginxSyncRequired: false,
    keepReleases: 5,
    deepScanReportPath: '/runtime/repo/.tmp/deep-scan/latest.json',
    ...overrides,
  }
}

function releaseDependencies(overrides = {}) {
  return {
    runCommandImpl: vi.fn(async () => {}),
    runCommandCapturedImpl: vi.fn(async (command) => ({
      stdout:
        command === 'git rev-parse HEAD'
          ? SHA_A
          : command.startsWith('git remote get-url')
            ? 'git@github.com:example/repo.git'
            : '',
      stderr: '',
      code: 0,
    })),
    checkDeepScanGateImpl: vi.fn(async () => ({ gated: false, reason: 'pass' })),
    scheduleWebhookReloadImpl: vi.fn(),
    httpGetImpl: vi.fn(),
    sleep: vi.fn(async () => {}),
    fsPromisesImpl: {
      mkdir: vi.fn(async () => {}),
      rm: vi.fn(async () => {}),
      readlink: vi.fn(async () => {
        const error = new Error('missing')
        error.code = 'ENOENT'
        throw error
      }),
    },
    ...overrides,
  }
}

function legacyHarness(stateRoot) {
  const commands = []
  const scheduleWebhookReloadImpl = vi.fn(({ appName }) =>
    commands.push(`scheduleWebhookReload:${appName}`)
  )
  return {
    commands,
    dependencies: {
      v2Active: false,
      stateRoot,
      checkDeepScanGateImpl: vi.fn(async () => ({ gated: false, reason: 'pass' })),
      runCommandCapturedImpl: vi.fn(async (command) => {
        commands.push(command)
        return { stdout: '', stderr: '', code: 0 }
      }),
      runCommandImpl: vi.fn(async (command) => {
        commands.push(command)
      }),
      atomicDeployImpl: vi.fn(async () => commands.push('atomicDeploy')),
      scheduleWebhookReloadImpl,
    },
  }
}

afterEach(async () => {
  vi.restoreAllMocks()
  await Promise.all(
    tempDirs.splice(0).map((directory) => rm(directory, { recursive: true, force: true }))
  )
})

describe('isolated release effects', () => {
  it('builds in a dedicated checkout outside the mutable runtime repo', async () => {
    const dependencies = releaseDependencies()
    const effects = createReleaseDeployEffects(releaseConfig(), dependencies)
    const result = await effects.prepareCheckout({ runId: 'run-1', targetSha: SHA_A })

    expect(result.stagingDir).toBe('/state/checkouts/run-1')
    expect(dependencies.runCommandImpl).toHaveBeenNthCalledWith(
      1,
      "git clone --no-checkout --local '/runtime/repo' '/state/checkouts/run-1'",
      { cwd: '/state/checkouts' }
    )
    expect(dependencies.runCommandImpl).toHaveBeenCalledWith(`git checkout --detach '${SHA_A}'`, {
      cwd: '/state/checkouts/run-1',
    })
    expect(
      dependencies.runCommandImpl.mock.calls.some(([, options]) => options?.cwd === '/runtime/repo')
    ).toBe(false)
  })

  it('fails an exact-SHA mismatch before install or build', async () => {
    const dependencies = releaseDependencies({
      runCommandCapturedImpl: vi.fn(async (command) => ({
        stdout:
          command === 'git rev-parse HEAD'
            ? `${'b'.repeat(40)}\n`
            : command.startsWith('git remote get-url')
              ? 'git@github.com:example/repo.git\n'
              : '',
        stderr: '',
        code: 0,
      })),
    })
    const effects = createReleaseDeployEffects(releaseConfig(), dependencies)
    await expect(effects.prepareCheckout({ runId: 'run-1', targetSha: SHA_A })).rejects.toThrow(
      /isolated checkout SHA mismatch/u
    )
  })

  it('retries one classified network failure during install, then succeeds', async () => {
    const networkError = Object.assign(new Error('npm fetch failed: ETIMEDOUT'), {
      code: 'ETIMEDOUT',
    })
    const dependencies = releaseDependencies({
      runCommandImpl: vi.fn().mockRejectedValueOnce(networkError).mockResolvedValueOnce(undefined),
    })
    const effects = createReleaseDeployEffects(releaseConfig(), dependencies)
    await effects.installDependencies({ stagingDir: '/state/checkouts/run-1' })
    expect(dependencies.runCommandImpl).toHaveBeenCalledTimes(2)
    expect(dependencies.sleep).toHaveBeenCalledWith(1_000)
  })

  it('does not retry a deterministic install/build failure', async () => {
    const dependencies = releaseDependencies({
      runCommandImpl: vi.fn(async () => {
        throw new Error('package integrity mismatch')
      }),
    })
    const effects = createReleaseDeployEffects(releaseConfig(), dependencies)
    await expect(
      effects.installDependencies({ stagingDir: '/state/checkouts/run-1' })
    ).rejects.toThrow(/integrity mismatch/u)
    expect(dependencies.runCommandImpl).toHaveBeenCalledTimes(1)
  })

  it('refuses a build that mutates the exact-SHA tracked checkout', async () => {
    const dependencies = releaseDependencies({
      runCommandCapturedImpl: vi.fn(async (command) => ({
        stdout:
          command === 'git status --porcelain --untracked-files=no' ? ' M package-lock.json\n' : '',
        stderr: '',
        code: 0,
      })),
    })
    const effects = createReleaseDeployEffects(releaseConfig(), dependencies)
    await expect(effects.build({ stagingDir: '/state/checkouts/run-1' })).rejects.toThrow(
      /build mutated exact-SHA tracked input/u
    )
  })

  it('disk-full during release copy cannot write or activate a manifest', async () => {
    const diskError = Object.assign(new Error('rsync: No space left on device'), { code: 'ENOSPC' })
    const dependencies = releaseDependencies({
      runCommandImpl: vi.fn(async () => {
        throw diskError
      }),
    })
    const effects = createReleaseDeployEffects(releaseConfig(), dependencies)
    await expect(
      effects.prepareRelease({
        runId: 'run-1',
        targetSha: SHA_A,
        stagingDir: '/state/checkouts/run-1',
      })
    ).rejects.toMatchObject({ code: 'ENOSPC' })
    expect(dependencies.runCommandImpl).toHaveBeenCalledTimes(1)
  })

  it('integrates bigstock prepare, manifest, activate, reload, and 30s verification', async () => {
    const root = await tempDir()
    const stagingDir = path.join(root, 'checkout')
    const targetRoot = path.join(root, 'www')
    const candidateRelease = path.join(targetRoot, 'releases', `run-1-${SHA_A.slice(0, 12)}`)
    await mkdir(path.join(stagingDir, 'dist'), { recursive: true })
    await mkdir(path.join(stagingDir, 'api'), { recursive: true })
    await mkdir(path.join(stagingDir, 'deploy'), { recursive: true })
    await writeFile(path.join(stagingDir, 'dist', 'index.html'), '<html>bigstock</html>')
    await writeFile(path.join(stagingDir, 'api', 'health.js'), 'export default true')
    await writeFile(
      path.join(stagingDir, 'deploy', 'pm2-ecosystem.config.cjs'),
      'module.exports={}'
    )
    let nowMs = 0
    const events = []
    const runCommandImpl = vi.fn(async (command) => {
      events.push(command)
      if (command.includes(' prepare ')) {
        await mkdir(path.dirname(candidateRelease), { recursive: true })
        await cp(stagingDir, candidateRelease, { recursive: true })
      }
    })
    const httpGetImpl = vi.fn(async (url) => {
      events.push(`GET ${url}`)
      if (url.endsWith('/release-manifest.json')) {
        return {
          status: 200,
          body: JSON.parse(
            readFileSync(path.join(candidateRelease, 'dist', 'release-manifest.json'), 'utf8')
          ),
        }
      }
      return {
        status: 200,
        body: {
          ok: true,
          gitCommit: SHA_A,
          releasePath: candidateRelease,
          routeCount: 3,
          pid: 22,
          startedAt: '2026-07-20T00:00:00.000Z',
        },
      }
    })
    const effects = createReleaseDeployEffects(
      releaseConfig({ targetRoot, sourceRepoDir: root, atomicDeployScript: '/mock/atomic' }),
      {
        runCommandImpl,
        runCommandCapturedImpl: vi.fn(),
        checkDeepScanGateImpl: vi.fn(),
        scheduleWebhookReloadImpl: vi.fn(),
        httpGetImpl,
        now: () => nowMs,
        sleep: async (ms) => {
          nowMs += ms
        },
      }
    )
    const state = {
      runId: 'run-1',
      targetSha: SHA_A,
      stagingDir,
      candidateRelease,
      deadlineAt: new Date(40_000).toISOString(),
      oldServiceIdentity: { pid: 10, startedAt: 'old-worker' },
      reloadStartedAt: new Date(0).toISOString(),
      verification: { healthySince: null },
    }

    const prepared = await effects.prepareRelease(state)
    expect(prepared).toEqual({ candidateRelease })
    expect(effects.validateRelease(state)).toMatchObject({ runId: 'run-1', targetSha: SHA_A })
    await effects.activateRelease(state)
    await effects.reloadServices(state)
    const verified = await effects.verifyRelease(state, { onProgress: vi.fn() })

    expect(verified).toMatchObject({ ok: true, identity: { pid: 22 } })
    expect(nowMs).toBe(30_000)
    expect(events.findIndex((event) => event.includes(' prepare '))).toBeLessThan(
      events.findIndex((event) => event.includes(' activate '))
    )
    expect(events.findIndex((event) => event.includes(' activate '))).toBeLessThan(
      events.findIndex((event) => event.includes('startOrReload'))
    )
    expect(events.some((event) => event === 'GET https://public/healthz')).toBe(true)
    expect(events.some((event) => event === 'GET https://public/release-manifest.json')).toBe(true)
    const bigstock = readFileSync(path.join(repoRoot, 'deploy/nginx-jcv.conf'), 'utf8')
    expect(bigstock).toMatch(/root\s+\/var\/www\/app\/current\/dist;/u)
    expect(bigstock).toMatch(/location\s+=\s+\/release-manifest\.json/u)

    // `pm2 save` must follow the reload, or ~/.pm2/dump.pm2 keeps whatever
    // release was current the last time someone saved by hand. The 2026-07-20
    // outage began exactly there: dump frozen at 07-21, pinned release later
    // removed by cleanup, reboot on 08-20 resurrected the dead pin.
    const reloadAt = events.findIndex((event) => event.includes('startOrReload'))
    const saveAt = events.findIndex((event) => /pm2[^ ]* save\b/u.test(event))
    expect(saveAt).toBeGreaterThan(-1)
    expect(saveAt).toBeGreaterThan(reloadAt)
  })

  it('passes candidate/previous release roots with one stable runtime link', async () => {
    const dependencies = releaseDependencies()
    const effects = createReleaseDeployEffects(releaseConfig(), dependencies)
    const candidateRelease = '/var/www/app/releases/candidate'
    const previousRelease = '/var/www/app/releases/previous'

    await effects.reloadServices({ candidateRelease, targetSha: SHA_A })
    await effects.reloadPreviousServices({
      previousRelease,
      previousVerifiedSha: 'b'.repeat(40),
    })

    // Select by command text, not call index: reloadForRelease now also issues
    // `pm2 save`, and any future step added between these would silently shift
    // positional lookups onto the wrong call.
    const reloadCalls = dependencies.runCommandImpl.mock.calls.filter(([command]) =>
      String(command).includes('startOrReload')
    )
    expect(reloadCalls).toHaveLength(2)
    const candidateOptions = reloadCalls[0][1]
    const rollbackOptions = reloadCalls[1][1]
    expect(candidateOptions.env).toMatchObject({
      DEPLOY_REPO_DIR: candidateRelease,
      DEPLOY_RUNTIME_DIR: '/var/www/app/current',
      APP_BUILD_SHA: SHA_A,
    })
    expect(rollbackOptions.env).toMatchObject({
      DEPLOY_REPO_DIR: previousRelease,
      DEPLOY_RUNTIME_DIR: '/var/www/app/current',
      APP_BUILD_SHA: 'b'.repeat(40),
    })

    effects.scheduleWebhookReload({ candidateRelease, targetSha: SHA_A })
    expect(dependencies.scheduleWebhookReloadImpl).toHaveBeenCalledWith(
      expect.objectContaining({
        ecosystem: path.join(candidateRelease, 'deploy', 'pm2-ecosystem.config.cjs'),
        appName: 'jcv-deploy-webhook',
        cwd: candidateRelease,
        env: expect.objectContaining({
          DEPLOY_REPO_DIR: candidateRelease,
          DEPLOY_RUNTIME_DIR: '/var/www/app/current',
        }),
      })
    )
  })

  it('requires both the previous release directory and canonical manifest before rollback', async () => {
    const root = await tempDir()
    const previousRelease = path.join(root, 'previous')
    await mkdir(previousRelease, { recursive: true })
    const effects = createReleaseDeployEffects(
      releaseConfig({ targetRoot: root }),
      releaseDependencies()
    )

    expect(effects.previousReleaseAvailable({ previousRelease })).toBe(false)
    await writeFile(
      path.join(previousRelease, '.jcv-release-manifest.json'),
      JSON.stringify({ targetSha: SHA_A })
    )
    expect(effects.previousReleaseAvailable({ previousRelease })).toBe(true)
  })

  it('checks stored PM2 runtime keys for all three managed apps without changing identity', async () => {
    const runtime = '/var/www/app/current'
    const jlist = [
      ['jcv-api', path.join(runtime, 'scripts', 'vercel-api-server.mjs')],
      ['agent-bridge', path.join(runtime, 'agent-bridge-standalone', 'server.mjs')],
      ['jcv-deploy-webhook', path.join(runtime, 'scripts', 'vm-deploy-webhook.mjs')],
    ].map(([name, pmExecPath]) => ({
      name,
      pm2_env: { name, pm_cwd: runtime, pm_exec_path: pmExecPath },
    }))
    const dependencies = releaseDependencies({
      runCommandCapturedImpl: vi.fn(async () => ({
        stdout: JSON.stringify(jlist),
        stderr: '',
        code: 0,
      })),
    })
    const effects = createReleaseDeployEffects(releaseConfig(), dependencies)

    await expect(effects.assertRuntimeReady()).resolves.toEqual({
      runtimeLink: runtime,
      managedTargets: ['jcv-api', 'agent-bridge', 'jcv-deploy-webhook'],
    })
    expect(dependencies.runCommandCapturedImpl).toHaveBeenCalledWith("'/bin/pm2' jlist", {
      cwd: '/runtime/repo',
    })
    expect(dependencies.runCommandImpl).not.toHaveBeenCalled()

    jlist[0].pm2_env.pm_cwd = '/var/www/app/releases/stale-a'
    await expect(effects.assertRuntimeReady()).rejects.toThrow(/runtime indirection mismatch/u)
    expect(dependencies.runCommandImpl).not.toHaveBeenCalled()
  })
})

describe('feature-flag dormant and self-deploy regression gates', () => {
  it('cold-start with no state directory takes the exact clean legacy command path', async () => {
    const parent = await tempDir()
    const stateRoot = path.join(parent, 'missing-state-root')
    const { commands, dependencies } = legacyHarness(stateRoot)
    await runDeployment(
      { branch: 'main', commit: SHA_A, delivery: 'delivery-1', commitMessage: '' },
      dependencies
    )

    expect(commands).toEqual([
      'git fetch origin main',
      'git checkout main',
      'git status --porcelain',
      'git pull --ff-only origin main',
      'npm ci --include=dev',
      'npm run build',
      'atomicDeploy',
      expect.stringContaining('--only "jcv-api,agent-bridge"'),
      'bash deploy/sync-nginx-podcast-cron.sh',
      'scheduleWebhookReload:jcv-deploy-webhook',
    ])
    expect(readFileSync(path.join(stateRoot, 'state.json'), 'utf8')).toContain('succeeded-legacy')
  })

  it('feature flag absent never constructs or runs the release-model controller', async () => {
    const parent = await tempDir()
    const { dependencies } = legacyHarness(path.join(parent, 'state'))
    const durableController = { accept: vi.fn(), run: vi.fn() }
    await runDeployment(
      { branch: 'main', commit: SHA_A, delivery: 'delivery-1' },
      { ...dependencies, durableController, v2Active: false }
    )
    expect(durableController.accept).not.toHaveBeenCalled()
    expect(durableController.run).not.toHaveBeenCalled()
  })

  it('feature flag present exclusively selects the durable release controller', async () => {
    const durableController = {
      accept: vi.fn(() => ({ runId: 'run-1' })),
      run: vi.fn(async () => ({ status: 'idle' })),
    }
    const runCommandImpl = vi.fn()
    await runDeployment(
      { branch: 'main', commit: SHA_A, delivery: 'delivery-1' },
      { v2Active: true, durableController, runCommandImpl }
    )
    expect(durableController.accept).toHaveBeenCalledWith(
      expect.objectContaining({ commit: SHA_A, delivery: 'delivery-1' })
    )
    expect(durableController.run).toHaveBeenCalledTimes(1)
    expect(runCommandImpl).not.toHaveBeenCalled()
  })

  it('mutation gate fails if the awaited PM2 command is changed back to PM2_TARGETS', () => {
    const source = readFileSync(path.join(repoRoot, 'scripts/vm-deploy-webhook.mjs'), 'utf8')
    const legacyBody = source.slice(
      source.indexOf('export async function runLegacyDeployment'),
      source.indexOf('export async function runDeployment')
    )
    const invariant = (body) =>
      body.includes('if (PM2_SERVICE_TARGETS.length > 0)') &&
      body.includes('PM2_SERVICE_TARGETS.join') &&
      body.indexOf('legacyObserver.succeed') < body.indexOf('scheduleWebhookReloadImpl({')
    expect(invariant(legacyBody)).toBe(true)
    expect(invariant(legacyBody.replace('PM2_SERVICE_TARGETS.join', 'PM2_TARGETS.join'))).toBe(
      false
    )
    const v2Invariant = (body) =>
      body.includes('serviceTargets: PM2_SERVICE_TARGETS') &&
      body.includes('managedTargets: PM2_TARGETS') &&
      !body.includes('serviceTargets: PM2_TARGETS,')
    expect(v2Invariant(source)).toBe(true)
    expect(
      v2Invariant(
        source.replace('serviceTargets: PM2_SERVICE_TARGETS', 'serviceTargets: PM2_TARGETS,')
      )
    ).toBe(false)
  })

  it('fail-on-revert gates keep the v2 build path stash-free and require durable staging', () => {
    const release = readFileSync(path.join(repoRoot, 'scripts/vm-deploy-release.mjs'), 'utf8')
    const controller = readFileSync(
      path.join(repoRoot, 'scripts/vm-deploy-state-machine.mjs'),
      'utf8'
    )
    const state = readFileSync(path.join(repoRoot, 'scripts/vm-deploy-state.mjs'), 'utf8')
    const atomic = readFileSync(path.join(repoRoot, 'scripts/vm-atomic-deploy.sh'), 'utf8')
    expect(`${release}\n${controller}`).not.toContain('git stash push')
    expect(controller).toContain('prepare-isolated-checkout')
    expect(release).toContain('isolated checkout is unexpectedly dirty')
    expect(state).toContain('fsImpl.fsyncSync(fd)')
    expect(atomic).toContain('.partial')
    expect(atomic.indexOf('mv "$partial_dir" "$release_dir"')).toBeGreaterThan(
      atomic.indexOf('rsync -a --delete')
    )
  })

  it('every executable sudo call is noninteractive', () => {
    const source = readFileSync(path.join(repoRoot, 'deploy/sync-nginx-podcast-cron.sh'), 'utf8')
    const sudoLines = source
      .split('\n')
      .map((line) => line.trim())
      .filter(
        (line) =>
          !line.startsWith('#') && /^(?:if\s+!\s+)?sudo\s|&&\s+sudo\s|\|\|\s+sudo\s/u.test(line)
      )
    expect(sudoLines.length).toBeGreaterThan(0)
    for (const line of sudoLines) expect(line).toMatch(/(?:^|\s)sudo\s+-n\s/u)
    expect(source).toMatch(/source missing[\s\S]*DEPLOY_NGINX_SYNC_REQUIRED[\s\S]*exit 1/u)
    expect(source).toMatch(
      /if ! sudo -n \/bin\/systemctl reload nginx; then[\s\S]{0,200}cleanup_on_fail/u
    )
  })

  it('all newly added JavaScript modules and tests start with @ts-check', () => {
    for (const relative of [
      'scripts/vm-deploy-state.mjs',
      'scripts/vm-deploy-state-machine.mjs',
      'scripts/vm-deploy-release.mjs',
      'tests/scripts/vmDeployStateMachine.test.js',
      'tests/scripts/vmDeployRelease.test.js',
    ]) {
      expect(readFileSync(path.join(repoRoot, relative), 'utf8').split('\n')[0]).toBe(
        '// @ts-check'
      )
    }
  })
})

describe('release cleanup protects live PM2 pins', () => {
  /**
   * 2026-07-20: cleanup ran with only current+previous protected while the
   * webhook was still pinned to a commissioning-era release matching neither.
   * It was deleted, every later deploy died at exit 127, the API refused to
   * boot, and nobody noticed for 32 days. The state machine still runs cleanup
   * BEFORE the webhook reload, so the live pin at cleanup time is by definition
   * the older one.
   */
  const PINNED = '/var/www/app/releases/pinned-by-webhook'

  function jlistDependencies(jlistPayload, { existing = null } = {}) {
    const dependencies = releaseDependencies()
    // Fixtures describe a releases tree without creating it. `existing` names the
    // paths that should count as present; default is "all of them".
    dependencies.releaseExistsImpl = existing
      ? (candidate) => existing.includes(candidate)
      : () => true
    dependencies.runCommandCapturedImpl = vi.fn(async (command) => {
      if (command.includes('jlist')) {
        if (jlistPayload instanceof Error) throw jlistPayload
        return { stdout: jlistPayload, stderr: '', code: 0 }
      }
      if (command === 'git rev-parse HEAD') return { stdout: SHA_A, stderr: '', code: 0 }
      if (command.startsWith('git remote get-url')) {
        return { stdout: 'git@github.com:example/repo.git', stderr: '', code: 0 }
      }
      return { stdout: '', stderr: '', code: 0 }
    })
    return dependencies
  }

  it('passes releases-dir pins from live PM2 into the cleanup call', async () => {
    const dependencies = jlistDependencies(
      JSON.stringify([
        {
          name: 'jcv-deploy-webhook',
          pm2_env: {
            DEPLOY_REPO_DIR: PINNED,
            VERCEL_API_ROOT: `${PINNED}/api`,
            pm_exec_path: `${PINNED}/scripts/vm-deploy-webhook.mjs`,
            STORAGE_LOCAL_DATA_DIR: '/home/chenkuichen/app/portfolio-dashboard/data',
          },
        },
      ])
    )
    const effects = createReleaseDeployEffects(releaseConfig(), dependencies)
    await effects.cleanupReleases({
      candidateRelease: '/var/www/app/releases/candidate',
      previousRelease: '/var/www/app/releases/previous',
    })
    const cleanupCall = dependencies.runCommandImpl.mock.calls.find(([command]) =>
      String(command).includes(' cleanup ')
    )
    expect(cleanupCall).toBeDefined()
    expect(cleanupCall[0]).toContain(PINNED)
    // Paths outside the releases dir are not the cleanup's business.
    expect(cleanupCall[0]).not.toContain('/home/chenkuichen/app/portfolio-dashboard/data')
    // A file inside a release protects the release root, not the file.
    expect(cleanupCall[0]).not.toContain(`${PINNED}/api`)
  })

  it('drops pins that already point at a deleted release', async () => {
    // A PM2 entry not reloaded since its release rotated out still carries the
    // stale path. Observed live 2026-08-22: jcv-api's DEPLOY_REPO_DIR named a
    // release deleted days earlier while EXPECTED_REPO_DIR was current. Passing
    // it down as "protected" makes the post-cleanup witness assert on something
    // cleanup never touched — the guard would become the outage it prevents.
    const dependencies = jlistDependencies(
      JSON.stringify([
        {
          name: 'jcv-api',
          pm2_env: {
            DEPLOY_REPO_DIR: '/var/www/app/releases/deleted-long-ago',
            EXPECTED_REPO_DIR: PINNED,
          },
        },
      ]),
      { existing: [PINNED] }
    )
    const effects = createReleaseDeployEffects(releaseConfig(), dependencies)
    await effects.cleanupReleases({
      candidateRelease: '/var/www/app/releases/candidate',
      previousRelease: '',
    })
    const cleanupCall = dependencies.runCommandImpl.mock.calls.find(([command]) =>
      String(command).includes(' cleanup ')
    )
    expect(cleanupCall).toBeDefined()
    expect(cleanupCall[0]).not.toContain('deleted-long-ago')
  })

  it('skips cleanup entirely when PM2 state cannot be read', async () => {
    // Asymmetric on purpose: skipping cleanup fills disk slowly and the health
    // report already watches free space; deleting a pinned release is a P0.
    const dependencies = jlistDependencies(new Error('pm2 daemon unreachable'))
    const effects = createReleaseDeployEffects(releaseConfig(), dependencies)
    await effects.cleanupReleases({
      candidateRelease: '/var/www/app/releases/candidate',
      previousRelease: '',
    })
    const cleanupCall = dependencies.runCommandImpl.mock.calls.find(([command]) =>
      String(command).includes(' cleanup ')
    )
    expect(cleanupCall).toBeUndefined()
  })

  // Codex #1257 R7-F1: the pin list is joined with ':' into one argv. A live pin whose path
  // contains ':' arrives at the shell split in two, loses its protection, and is deleted (rc 0).
  it.each([
    ['a colon', `${PINNED}:tag`],
    ['a newline', `${PINNED}\nx`],
  ])(
    'skips cleanup when a live pin contains %s (cannot be passed losslessly)',
    async (_name, pin) => {
      const dependencies = jlistDependencies(
        JSON.stringify([{ name: 'jcv-api', pm2_env: { DEPLOY_REPO_DIR: pin } }])
      )
      const effects = createReleaseDeployEffects(releaseConfig(), dependencies)
      await effects.cleanupReleases({
        candidateRelease: '/var/www/app/releases/candidate',
        previousRelease: '',
      })
      expect(
        dependencies.runCommandImpl.mock.calls.find(([command]) =>
          String(command).includes(' cleanup ')
        )
      ).toBeUndefined()
    }
  )
  it('a stale pin containing a colon does not block cleanup (it is not passed down anyway)', async () => {
    const dependencies = jlistDependencies(
      JSON.stringify([
        {
          name: 'jcv-api',
          pm2_env: { DEPLOY_REPO_DIR: `${PINNED}:old`, EXPECTED_REPO_DIR: PINNED },
        },
      ]),
      { existing: [PINNED] }
    )
    const effects = createReleaseDeployEffects(releaseConfig(), dependencies)
    await effects.cleanupReleases({
      candidateRelease: '/var/www/app/releases/candidate',
      previousRelease: '',
    })
    const cleanupCall = dependencies.runCommandImpl.mock.calls.find(([command]) =>
      String(command).includes(' cleanup ')
    )
    expect(cleanupCall).toBeDefined()
    expect(cleanupCall[0]).toContain(PINNED)
    expect(cleanupCall[0]).not.toContain(':old')
  })

  it('skips cleanup when jlist is not parseable JSON', async () => {
    const dependencies = jlistDependencies('not json at all')
    const effects = createReleaseDeployEffects(releaseConfig(), dependencies)
    await effects.cleanupReleases({
      candidateRelease: '/var/www/app/releases/candidate',
      previousRelease: '',
    })
    expect(
      dependencies.runCommandImpl.mock.calls.find(([command]) =>
        String(command).includes(' cleanup ')
      )
    ).toBeUndefined()
  })
})
