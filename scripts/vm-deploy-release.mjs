// @ts-check

import fs from 'node:fs'
import fsPromises from 'node:fs/promises'
import path from 'node:path'
import {
  buildReleaseManifest,
  pollCommitAwareHealth,
  validateHealthResponse,
  validateReleaseManifest,
  writeReleaseManifest,
} from './vm-deploy-state.mjs'

export function quoteShellArg(value) {
  return `'${String(value).replaceAll("'", "'\\''")}'`
}

function assertOwnedPath(root, candidate) {
  const resolvedRoot = path.resolve(root)
  const resolvedCandidate = path.resolve(candidate)
  if (!resolvedCandidate.startsWith(`${resolvedRoot}${path.sep}`)) {
    throw new Error(`deploy path escapes owned root: ${resolvedCandidate}`)
  }
  return resolvedCandidate
}

function isNetworkFailure(error) {
  return /(?:ENETUNREACH|ECONNRESET|ETIMEDOUT|EAI_AGAIN|network|socket hang up|fetch failed)/iu.test(
    String(error?.message || '')
  )
}

export async function httpGetJson(url, { fetchImpl = fetch, timeoutMs = 5_000 } = {}) {
  const controller = new AbortController()
  const timeout = setTimeout(() => controller.abort(), timeoutMs)
  timeout.unref?.()
  try {
    const response = await fetchImpl(url, {
      method: 'GET',
      headers: { accept: 'application/json', 'cache-control': 'no-cache' },
      signal: controller.signal,
      redirect: 'error',
    })
    let body = null
    try {
      body = await response.json()
    } catch {
      // The status is still reported to the verifier; a non-JSON 200 is not healthy.
    }
    return { status: response.status, body }
  } finally {
    clearTimeout(timeout)
  }
}

export function createReleaseDeployEffects(config, dependencies) {
  const {
    stateRoot,
    sourceRepoDir,
    targetRoot,
    remote,
    branch,
    installCommand,
    buildCommand,
    atomicDeployScript,
    pm2Bin,
    serviceTargets,
    managedTargets = serviceTargets,
    healthUrls,
    minUptimeMs,
    verifyPollIntervalMs,
    nginxSyncRequired,
    keepReleases,
    recordSelfReloadOutcome,
  } = config
  const {
    runCommandImpl,
    runCommandCapturedImpl,
    checkDeepScanGateImpl,
    scheduleWebhookReloadImpl,
    // Injected so tests can describe a releases tree without creating it on
    // disk; production always uses the real filesystem.
    releaseExistsImpl = fs.existsSync,
    httpGetImpl = httpGetJson,
    now = Date.now,
    sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
    fsImpl = fs,
    fsPromisesImpl = fsPromises,
  } = dependencies
  const checkoutsRoot = path.join(stateRoot, 'checkouts')
  const runtimeLink = path.join(targetRoot, 'current')
  const runtimeEntries = Object.freeze({
    'jcv-api': path.join('scripts', 'vercel-api-server.mjs'),
    'agent-bridge': path.join('agent-bridge-standalone', 'server.mjs'),
    'jcv-deploy-webhook': path.join('scripts', 'vm-deploy-webhook.mjs'),
  })

  function ecosystemFor(release) {
    return path.join(release, 'deploy', 'pm2-ecosystem.config.cjs')
  }

  function releaseEnv(release, targetSha = '') {
    return {
      ...process.env,
      DEPLOY_REPO_DIR: release,
      DEPLOY_RUNTIME_DIR: runtimeLink,
      DEPLOY_SOURCE_REPO_DIR: sourceRepoDir,
      DEPLOY_ENV_DIR: sourceRepoDir,
      DEPLOY_NGINX_SYNC_REQUIRED: nginxSyncRequired ? '1' : '0',
      ...(targetSha ? { APP_BUILD_SHA: targetSha, GIT_SHA: targetSha } : {}),
    }
  }

  async function reloadForRelease(release, targetSha) {
    if (!release) throw new Error('reload requires release path')
    if (serviceTargets.length === 0) return
    const ecosystem = ecosystemFor(release)
    await runCommandImpl(
      `${quoteShellArg(pm2Bin)} startOrReload ${quoteShellArg(ecosystem)} --only ${quoteShellArg(serviceTargets.join(','))} --update-env`,
      { cwd: release, env: releaseEnv(release, targetSha) }
    )
    // Persist the new pins to ~/.pm2/dump.pm2. Without this the dump keeps
    // whatever release was current the last time someone ran `pm2 save` by hand,
    // and a VM reboot resurrects those stale pins. That is exactly how the
    // 2026-07-20 outage started: the dump was frozen at 2026-07-21 02:15, the
    // pinned release was later removed by cleanup, and the 2026-08-20 reboot
    // brought the dead pin back — 32 days of 502.
    //
    // Deliberately non-fatal: the reload already succeeded and the service is
    // serving. Failing the deploy here would trigger a rollback of a working
    // release over a persistence problem. It is loud instead, and
    // `docs/decisions/2026-08-21-jcv-api-crash-loop-outage.md` records that a
    // drifted dump is a P1 on its own.
    try {
      await runCommandImpl(`${quoteShellArg(pm2Bin)} save`, {
        cwd: release,
        env: releaseEnv(release, targetSha),
      })
    } catch (error) {
      console.error(
        `[vm-deploy-release] pm2 save failed after reload — ~/.pm2/dump.pm2 now lags the live pins, ` +
          `so a reboot would resurrect the previous release: ${error?.message || error}`
      )
    }
  }

  /**
   * Every releases-dir path any managed PM2 entry still depends on.
   *
   * The whitelist covers control-plane pins AND data roots. Data roots are here
   * because `deploy/pm2-ecosystem.config.cjs` falls back to `RELEASE_ROOT` when
   * `DEPLOY_SOURCE_REPO_DIR` is unset — a hand-run `pm2 start` without that
   * variable puts live data inside a rotating release. Deploy itself always sets
   * it, so this is a guard against the manual path, not the deploy path.
   *
   * @returns {Promise<string[]>} absolute paths under `<targetRoot>/releases/`
   * @throws when PM2 state cannot be read or parsed — the caller must then skip
   *   cleanup entirely rather than guess.
   */
  async function collectControlPlanePins(existsImpl = fs.existsSync) {
    const result = await runCommandCapturedImpl(`${quoteShellArg(pm2Bin)} jlist`, {
      cwd: sourceRepoDir,
    })
    let processes
    try {
      processes = JSON.parse(result.stdout)
    } catch {
      throw new Error('pm2 jlist returned invalid JSON')
    }
    if (!Array.isArray(processes)) throw new Error('pm2 jlist response is not an array')

    const PIN_KEYS = [
      'DEPLOY_REPO_DIR',
      'EXPECTED_REPO_DIR',
      'DEPLOY_SOURCE_REPO_DIR',
      'DEPLOY_RUNTIME_DIR',
      'DEPLOY_ENV_DIR',
      'WORKSPACE_ROOT',
      'VM_PROJECT_PATH',
      'AGENT_BRIDGE_DATA_ROOT',
      'STORAGE_LOCAL_DATA_DIR',
      'VERCEL_API_ROOT',
    ]
    const releasesPrefix = `${String(targetRoot).replace(/\/$/, '')}/releases/`
    const found = new Set()
    for (const proc of processes) {
      const env = proc?.pm2_env || {}
      const values = [...PIN_KEYS.map((key) => env[key]), env.pm_cwd, env.pm_exec_path]
      for (const raw of values) {
        if (typeof raw !== 'string' || !raw) continue
        if (!raw.startsWith(releasesPrefix)) continue
        // Keep the release root, not the file inside it: pm_exec_path and
        // VERCEL_API_ROOT point at `<release>/scripts/x.mjs` and `<release>/api`.
        const rest = raw.slice(releasesPrefix.length)
        const releaseName = rest.split('/')[0]
        if (!releaseName) continue
        const releaseRoot = `${releasesPrefix}${releaseName}`
        // Skip pins that already point at nothing. A PM2 entry that has not been
        // reloaded since its release rotated out still carries the stale value —
        // observed live on 2026-08-22, where jcv-api's DEPLOY_REPO_DIR named a
        // release deleted days earlier while EXPECTED_REPO_DIR was current.
        // Passing a non-existent path down as "protected" is noise at best, and
        // it makes the post-cleanup witness assert on something cleanup never
        // touched.
        if (!existsImpl(releaseRoot)) continue
        // The pin list reaches the shell as ONE argv joined with ':' (see cleanupReleases), and
        // the shell rejects newlines but cannot see a ':' that was inside a path — `r1:tag` arrives
        // as two pins, neither of which exists, so r1:tag loses its protection and is deleted with
        // rc 0 (Codex #1257 R7-F1, reproduced on main too). Producer-named releases never contain
        // either character; anything that does cannot be transported losslessly, so refuse here and
        // let the caller skip this round of cleanup (the same fail-closed path as unreadable PM2 state).
        if (releaseRoot.includes(':') || releaseRoot.includes('\n')) {
          throw new Error(
            `pin ${JSON.stringify(releaseRoot)} contains ':' or a newline and cannot be passed to cleanup losslessly`
          )
        }
        found.add(releaseRoot)
      }
    }
    return [...found]
  }

  async function assertPm2RuntimeIndirection() {
    const result = await runCommandCapturedImpl(`${quoteShellArg(pm2Bin)} jlist`, {
      cwd: sourceRepoDir,
    })
    let processes
    try {
      processes = JSON.parse(result.stdout)
    } catch {
      throw new Error('PM2 runtime indirection check returned invalid jlist JSON')
    }
    if (!Array.isArray(processes)) throw new Error('PM2 jlist response is not an array')

    for (const name of managedTargets) {
      const relativeEntry = runtimeEntries[name]
      if (!relativeEntry)
        throw new Error(`PM2 runtime indirection has no entry contract for ${name}`)
      const processEntry = processes.find(
        (candidate) => candidate?.name === name || candidate?.pm2_env?.name === name
      )
      if (!processEntry) throw new Error(`PM2 runtime indirection missing managed app ${name}`)
      const actualCwd = processEntry.pm2_env?.pm_cwd
      const actualExecPath = processEntry.pm2_env?.pm_exec_path
      const expectedExecPath = path.join(runtimeLink, relativeEntry)
      if (actualCwd !== runtimeLink || actualExecPath !== expectedExecPath) {
        throw new Error(
          `PM2 runtime indirection mismatch for ${name}: expected pm_cwd=${runtimeLink} pm_exec_path=${expectedExecPath}, got pm_cwd=${actualCwd || 'missing'} pm_exec_path=${actualExecPath || 'missing'}`
        )
      }
    }
    return { runtimeLink, managedTargets: [...managedTargets] }
  }

  async function verifyForRelease(
    state,
    { targetSha, release, oldIdentity, reloadStartedAt = null, onProgress = null }
  ) {
    validateReleaseManifest(release, {
      targetSha,
      verifyArtifacts: true,
      fsImpl,
    })
    return pollCommitAwareHealth({
      targetSha,
      expectedRelease: release,
      oldIdentity,
      healthUrls,
      manifestPath: path.join(release, '.jcv-release-manifest.json'),
      staticManifestUrl: healthUrls[1].replace(/\/healthz(?:\?.*)?$/u, '/release-manifest.json'),
      readManifestImpl: async (manifestPath) =>
        JSON.parse(fsImpl.readFileSync(manifestPath, 'utf8')),
      httpGetImpl,
      minUptimeMs,
      pollIntervalMs: verifyPollIntervalMs,
      deadlineAt: Date.parse(state.deadlineAt),
      healthySince: state.verification?.healthySince || null,
      reloadStartedAt,
      now,
      sleep,
      onProgress,
    })
  }

  return {
    nginxSyncRequired,

    checkDeepScan: () => checkDeepScanGateImpl(config.deepScanReportPath),

    async captureCurrentIdentity() {
      try {
        const response = await httpGetImpl(healthUrls[0])
        if (response?.status !== 200 || !response.body) return null
        return { pid: Number(response.body.pid), startedAt: response.body.startedAt || null }
      } catch {
        return null
      }
    },

    async prepareCheckout(state) {
      const stagingDir = assertOwnedPath(checkoutsRoot, path.join(checkoutsRoot, state.runId))
      await fsPromisesImpl.mkdir(checkoutsRoot, { recursive: true, mode: 0o750 })
      await fsPromisesImpl.rm(stagingDir, { recursive: true, force: true })
      const remoteUrlResult = await runCommandCapturedImpl(
        `git remote get-url ${quoteShellArg(remote)}`,
        { cwd: sourceRepoDir }
      )
      const remoteUrl = remoteUrlResult.stdout.trim()
      if (!remoteUrl || /[\r\n]/u.test(remoteUrl)) throw new Error('deploy remote URL unavailable')
      await runCommandImpl(
        `git clone --no-checkout --local ${quoteShellArg(sourceRepoDir)} ${quoteShellArg(stagingDir)}`,
        { cwd: checkoutsRoot }
      )
      await runCommandImpl(
        `git remote set-url ${quoteShellArg(remote)} ${quoteShellArg(remoteUrl)}`,
        { cwd: stagingDir }
      )
      await runCommandImpl(`git fetch ${quoteShellArg(remote)} ${quoteShellArg(state.targetSha)}`, {
        cwd: stagingDir,
      })
      await runCommandImpl(`git checkout --detach ${quoteShellArg(state.targetSha)}`, {
        cwd: stagingDir,
      })
      const revision = await runCommandCapturedImpl('git rev-parse HEAD', { cwd: stagingDir })
      if (revision.stdout.trim() !== state.targetSha) {
        throw new Error(
          `isolated checkout SHA mismatch: expected ${state.targetSha}, got ${revision.stdout.trim()}`
        )
      }
      const dirty = await runCommandCapturedImpl('git status --porcelain', { cwd: stagingDir })
      if (dirty.stdout.trim()) throw new Error('isolated checkout is unexpectedly dirty')
      return { stagingDir }
    },

    async installDependencies(state) {
      for (let attempt = 1; attempt <= 2; attempt += 1) {
        try {
          await runCommandImpl(installCommand, { cwd: state.stagingDir })
          return
        } catch (error) {
          if (attempt === 2 || !isNetworkFailure(error)) throw error
          await sleep(1_000)
        }
      }
    },

    async build(state) {
      await runCommandImpl(buildCommand, { cwd: state.stagingDir })
      const trackedChanges = await runCommandCapturedImpl(
        'git status --porcelain --untracked-files=no',
        {
          cwd: state.stagingDir,
        }
      )
      if (trackedChanges.stdout.trim()) {
        throw new Error(`build mutated exact-SHA tracked input: ${trackedChanges.stdout.trim()}`)
      }
    },

    async prepareRelease(state) {
      const releaseName = `${state.runId}-${state.targetSha.slice(0, 12)}`
      const candidateRelease = assertOwnedPath(
        path.join(targetRoot, 'releases'),
        path.join(targetRoot, 'releases', releaseName)
      )
      await runCommandImpl(
        `${quoteShellArg(atomicDeployScript)} prepare ${quoteShellArg(state.stagingDir)} ${quoteShellArg(targetRoot)} ${quoteShellArg(releaseName)}`,
        { cwd: sourceRepoDir }
      )
      const manifest = buildReleaseManifest(candidateRelease, {
        runId: state.runId,
        targetSha: state.targetSha,
        fsImpl,
      })
      writeReleaseManifest(candidateRelease, manifest, { fsImpl })
      return { candidateRelease }
    },

    validateRelease: (state) =>
      validateReleaseManifest(state.candidateRelease, {
        targetSha: state.targetSha,
        runId: state.runId,
        verifyArtifacts: true,
        fsImpl,
      }),

    assertRuntimeReady: assertPm2RuntimeIndirection,

    async currentRelease() {
      const currentLink = path.join(targetRoot, 'current')
      try {
        const linked = await fsPromisesImpl.readlink(currentLink)
        return path.resolve(path.dirname(currentLink), linked)
      } catch (error) {
        if (error?.code === 'ENOENT' || error?.code === 'EINVAL') return null
        throw error
      }
    },

    activateRelease: (state) =>
      runCommandImpl(
        `${quoteShellArg(atomicDeployScript)} activate ${quoteShellArg(state.candidateRelease)} ${quoteShellArg(targetRoot)}`,
        { cwd: sourceRepoDir }
      ),

    async targetIsRunning(state) {
      try {
        const response = await httpGetImpl(healthUrls[0])
        validateHealthResponse({
          response,
          targetSha: state.targetSha,
          expectedRelease: state.candidateRelease,
          oldIdentity: state.oldServiceIdentity,
          minimumStartedAtMs: state.reloadStartedAt ? Date.parse(state.reloadStartedAt) : null,
        })
        return true
      } catch {
        return false
      }
    },

    reloadServices: (state) => reloadForRelease(state.candidateRelease, state.targetSha),

    syncNginx: (state) =>
      runCommandImpl('bash deploy/sync-nginx-podcast-cron.sh', {
        cwd: state.candidateRelease,
        env: releaseEnv(state.candidateRelease, state.targetSha),
      }),

    verifyRelease: (state, { onProgress }) =>
      verifyForRelease(state, {
        targetSha: state.targetSha,
        release: state.candidateRelease,
        oldIdentity: state.oldServiceIdentity,
        reloadStartedAt: state.reloadStartedAt,
        onProgress,
      }),

    commitSuccess: (state) =>
      runCommandImpl(
        `${quoteShellArg(atomicDeployScript)} commit ${quoteShellArg(state.candidateRelease)} ${quoteShellArg(targetRoot)} ${quoteShellArg(state.runId)}`,
        { cwd: sourceRepoDir }
      ),

    async cleanupReleases(state) {
      // Protect every release a running PM2 entry still points at. bash cannot
      // see PM2, so the set is computed here and passed down.
      //
      // Why this is not just current+previous: the state machine runs cleanup
      // BEFORE the webhook reload, so at cleanup time the live pin is by
      // definition the previous generation — and if it drifted further back
      // (a dump resurrect, a skipped reload) it matches neither. On 2026-07-20
      // that is exactly what happened, the pinned release was deleted, and the
      // deploy chain plus the API died for 32 days.
      let protectedPaths = []
      try {
        protectedPaths = await collectControlPlanePins(releaseExistsImpl)
      } catch (error) {
        // Fail closed, and the asymmetry is deliberate: skipping cleanup means
        // disk fills slowly (the health report already checks data-partition
        // free space and will say so), while deleting a pinned release is a P0
        // outage. Cleanup is a capacity optimisation and never outranks safety.
        console.error(
          `[vm-deploy-release] cannot read PM2 pins, skipping release cleanup this round: ${error?.message || error}`
        )
        return
      }
      await runCommandImpl(
        `${quoteShellArg(atomicDeployScript)} cleanup ${quoteShellArg(targetRoot)} ${quoteShellArg(state.candidateRelease)} ${quoteShellArg(state.previousRelease || '')} ${quoteShellArg(String(keepReleases))} ${quoteShellArg(protectedPaths.join(':'))}`,
        { cwd: sourceRepoDir }
      )
    },

    async cleanupStaging(state) {
      if (!state.stagingDir) return
      const stagingDir = assertOwnedPath(checkoutsRoot, state.stagingDir)
      await fsPromisesImpl.rm(stagingDir, { recursive: true, force: true })
      const releaseName = `${state.runId}-${state.targetSha.slice(0, 12)}`
      await runCommandImpl(
        `${quoteShellArg(atomicDeployScript)} discard-partial ${quoteShellArg(targetRoot)} ${quoteShellArg(releaseName)}`,
        { cwd: sourceRepoDir }
      )
    },

    restorePreviousRelease: (state) =>
      runCommandImpl(
        `${quoteShellArg(atomicDeployScript)} activate ${quoteShellArg(state.previousRelease)} ${quoteShellArg(targetRoot)}`,
        { cwd: sourceRepoDir }
      ),

    previousReleaseAvailable(state) {
      if (!state.previousRelease) return false
      try {
        return (
          fsImpl.statSync(state.previousRelease).isDirectory() &&
          fsImpl.statSync(path.join(state.previousRelease, '.jcv-release-manifest.json')).isFile()
        )
      } catch {
        return false
      }
    },

    reloadPreviousServices: (state) =>
      reloadForRelease(state.previousRelease, state.previousVerifiedSha),

    verifyRollback: (state, options) =>
      verifyForRelease(
        {
          ...state,
          deadlineAt: state.deadlineAt || new Date(now() + config.verifyTimeoutMs).toISOString(),
          verification: { healthySince: null },
        },
        {
          targetSha: options.targetSha,
          release: options.release,
          oldIdentity: options.oldIdentity,
          reloadStartedAt: state.rollbackReloadStartedAt,
        }
      ),

    scheduleWebhookReload(state) {
      return scheduleWebhookReloadImpl({
        pm2Bin,
        ecosystem: ecosystemFor(state.candidateRelease),
        appName: 'jcv-deploy-webhook',
        cwd: state.candidateRelease,
        env: releaseEnv(state.candidateRelease, state.targetSha),
        onOutcome: (outcome) => recordSelfReloadOutcome?.(state, outcome),
      })
    },
  }
}
