#!/usr/bin/env node

import crypto from 'node:crypto'
import { spawn } from 'node:child_process'
import fs from 'node:fs/promises'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import express from 'express'
import { notifyAlert } from './notify-alert.mjs'
import { createReleaseDeployEffects } from './vm-deploy-release.mjs'
import { DurableDeployStateMachine } from './vm-deploy-state-machine.mjs'
import { DurableDeployStore, redactDeployMessage } from './vm-deploy-state.mjs'
import { validateControlPlanePin } from './vm-deploy-webhook-pin.mjs'

// R32+1: self-load .env.local from repo dir if present, so pm2 doesn't need GITHUB_WEBHOOK_SECRET
// in its env block. This avoids stale-pm2-env trap and keeps secrets out of pm2 dump files.
// Earlier versions silently 503'd because pm2 env didn't carry the secret.
function loadDotEnvLocal(repoDir) {
  const envFile = path.join(repoDir, '.env.local')
  if (!existsSync(envFile)) return
  for (const rawLine of readFileSync(envFile, 'utf8').split('\n')) {
    const line = rawLine.trim()
    if (!line || line.startsWith('#')) continue
    const m = line.match(/^([A-Z][A-Z0-9_]*)=(.*)$/)
    if (!m) continue
    if (process.env[m[1]] != null && process.env[m[1]] !== '') continue
    let value = m[2]
    if (
      (value.startsWith('"') && value.endsWith('"')) ||
      (value.startsWith("'") && value.endsWith("'"))
    ) {
      value = value.slice(1, -1)
    }
    process.env[m[1]] = value
  }
}

const HOST = process.env.WEBHOOK_HOST || '127.0.0.1'
const PORT = Number(process.env.WEBHOOK_PORT || 3010)
const WEBHOOK_PATH = process.env.WEBHOOK_PATH || '/github/webhook'
const _ENV_REPO_DIR = path.resolve(
  process.env.DEPLOY_ENV_DIR ||
    process.env.DEPLOY_SOURCE_REPO_DIR ||
    process.env.DEPLOY_REPO_DIR ||
    process.cwd()
)
loadDotEnvLocal(_ENV_REPO_DIR)
const WEBHOOK_SECRET = process.env.GITHUB_WEBHOOK_SECRET || ''
const DEPLOY_REPO_DIR = path.resolve(process.env.DEPLOY_REPO_DIR || process.cwd())
const DEPLOY_RUNTIME_DIR = path.resolve(process.env.DEPLOY_RUNTIME_DIR || DEPLOY_REPO_DIR)
const DEPLOY_SOURCE_REPO_DIR = path.resolve(process.env.DEPLOY_SOURCE_REPO_DIR || DEPLOY_REPO_DIR)
const DEPLOY_BRANCH = process.env.DEPLOY_BRANCH || 'main'
const DEPLOY_REMOTE = process.env.DEPLOY_REMOTE || 'origin'
// `--include=dev` is required because the webhook runs under PM2 with NODE_ENV=production
// (set by deploy/pm2-ecosystem.config.cjs). Without this flag npm 8+ silently omits
// devDependencies, so `vite` / `@vitejs/plugin-react` go missing and `vite build` fails.
// R31+1 incident: caused two days of "fix never deployed" because every webhook run
// silently failed at build-time without surfacing to git push exit status.
const INSTALL_COMMAND = process.env.DEPLOY_INSTALL_COMMAND || 'npm ci --include=dev'
const BUILD_COMMAND = process.env.DEPLOY_BUILD_COMMAND || 'npm run build'
const DIST_SOURCE_DIR = path.resolve(DEPLOY_REPO_DIR, process.env.DEPLOY_DIST_SOURCE_DIR || 'dist')
const DEPLOY_TARGET_ROOT = process.env.DEPLOY_TARGET_ROOT || '/var/www/app'
const ATOMIC_DEPLOY_SCRIPT = path.resolve(
  DEPLOY_REPO_DIR,
  process.env.ATOMIC_DEPLOY_SCRIPT || 'scripts/vm-atomic-deploy.sh'
)
const PM2_ECOSYSTEM = path.resolve(
  process.env.PM2_ECOSYSTEM || path.join(DEPLOY_REPO_DIR, 'deploy', 'pm2-ecosystem.config.cjs')
)
const PM2_ONLY = process.env.PM2_ONLY || 'jcv-api,agent-bridge,jcv-deploy-webhook'
const PM2_WEBHOOK_APP = 'jcv-deploy-webhook'
const PM2_TARGETS = PM2_ONLY.split(/,| /).filter(Boolean)
const PM2_SERVICE_TARGETS = PM2_TARGETS.filter((name) => name !== PM2_WEBHOOK_APP)
const PM2_RELOADS_WEBHOOK = PM2_TARGETS.includes(PM2_WEBHOOK_APP)
// A single-app `pm2 startOrReload` is seconds of work; if it has neither finished nor errored in this
// long, the daemon is wedged. Generous so a slow-but-healthy reload is never killed.
const RELOAD_WATCHDOG_MS = Number(process.env.PM2_RELOAD_WATCHDOG_MS) || 60_000
const DEEP_SCAN_REPORT = process.env.DEEP_SCAN_REPORT
  ? path.resolve(process.env.DEEP_SCAN_REPORT)
  : path.join(DEPLOY_SOURCE_REPO_DIR, '.tmp', 'deep-scan', 'latest.json')
const DEPLOY_STATE_ROOT = path.resolve(process.env.DEPLOY_STATE_ROOT || '/var/lib/jcv-deploy')

/**
 * Boot-time validation of the release this webhook is pinned to.
 *
 * `DEPLOY_REPO_DIR` was resolved with zero checks, and every deploy step uses it
 * as cwd and script root. When the pinned release is deleted, each step exits
 * 127 while `/healthz` still answered `ok:true` and POST still enqueued deploys
 * that could not possibly succeed. That combination is what let the 2026-07-20
 * outage run 32 days: loud enough in PM2 logs, silent everywhere a human or a
 * monitor would look.
 *
 * Markers are chosen to exist in BOTH legacy and v2 releases. `.git` is excluded
 * by the rsync that builds a release, and `release-manifest.json` only exists in
 * v2 — neither can be used.
 *
 * Deliberately does NOT `process.exit`: staying up is what makes the 503 and the
 * diagnostic payload reachable. Exiting would burn max_restarts into `errored`
 * and leave less information, not more.
 *
 * There is no env escape hatch. An escape hatch gets set once during an incident
 * and then quietly becomes the shape of the next one.
 */
const bootPinCheck = validateControlPlanePin(DEPLOY_REPO_DIR)
export const bootError = bootPinCheck.ok
  ? null
  : { ...bootPinCheck, at: new Date().toISOString() }

if (bootError) {
  console.error(
    `[deploy-webhook] FATAL: pinned release is unusable (${bootError.reason}): ${bootError.dir}. ` +
      `Missing: ${bootError.checkedMarkers.join(', ')}. Deploys are refused until this is repaired. ` +
      `This cannot self-heal — the webhook runs from the dead path, so no deploy can bootstrap it. ` +
      `Repair: docs/runbooks/vm-full-stack-sync.md (control-plane pin repair).`
  )
  try {
    mkdirSync(DEPLOY_STATE_ROOT, { recursive: true })
    writeFileSync(
      path.join(DEPLOY_STATE_ROOT, 'boot-error.json'),
      `${JSON.stringify(bootError, null, 2)}\n`
    )
  } catch (error) {
    console.error(`[deploy-webhook] could not persist boot-error.json: ${error?.message || error}`)
  }
}
const DEPLOY_V2_MARKER = path.resolve(
  process.env.DEPLOY_V2_MARKER || path.join(DEPLOY_STATE_ROOT, 'v2-active')
)
const DEPLOY_V2_ACTIVE = existsSync(DEPLOY_V2_MARKER)
const DEPLOY_LOOPBACK_HEALTH_URL =
  process.env.DEPLOY_LOOPBACK_HEALTH_URL || 'http://127.0.0.1:3000/healthz'
const DEPLOY_PUBLIC_HEALTH_URL =
  process.env.DEPLOY_PUBLIC_HEALTH_URL || 'https://34-80-207-76.sslip.io/healthz'
const DEPLOY_VERIFY_MIN_UPTIME_MS = Number(process.env.DEPLOY_VERIFY_MIN_UPTIME_MS || 30_000)
const DEPLOY_VERIFY_TIMEOUT_MS = Number(process.env.DEPLOY_VERIFY_TIMEOUT_MS || 180_000)
const DEPLOY_VERIFY_POLL_MS = Number(process.env.DEPLOY_VERIFY_POLL_MS || 1_000)
const DEPLOY_NGINX_SYNC_REQUIRED = process.env.DEPLOY_NGINX_SYNC_REQUIRED === '1'
const DEPLOY_KEEP_RELEASES = Number(process.env.DEPLOY_KEEP_RELEASES || 5)

let deploymentCounter = 0
let activeDeployment = null
export const recentDeployments = []
let deploymentChain = Promise.resolve()
let durableController = null

function log(message) {
  console.log(`[deploy-webhook] ${message}`)
}

function verifySignature(rawBody, signatureHeader) {
  if (!WEBHOOK_SECRET) {
    return { ok: false, status: 503, error: 'webhook secret not configured' }
  }
  if (!signatureHeader) {
    return { ok: false, status: 401, error: 'missing signature' }
  }
  const expected = `sha256=${crypto.createHmac('sha256', WEBHOOK_SECRET).update(rawBody).digest('hex')}`
  const received = Buffer.from(signatureHeader)
  const wanted = Buffer.from(expected)
  if (received.length !== wanted.length) {
    return { ok: false, status: 401, error: 'invalid signature' }
  }
  if (!crypto.timingSafeEqual(received, wanted)) {
    return { ok: false, status: 401, error: 'invalid signature' }
  }
  return { ok: true, status: 200, error: null }
}

export function runCommand(command, { cwd = DEPLOY_REPO_DIR, env = process.env } = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(command, {
      cwd,
      env,
      shell: true,
      stdio: 'inherit',
    })

    child.on('exit', (code) => {
      if (code === 0) return resolve()
      reject(new Error(`Command failed (${code}): ${command}`))
    })
    child.on('error', reject)
  })
}

export function runCommandCaptured(command, { cwd = DEPLOY_REPO_DIR, env = process.env } = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(command, {
      cwd,
      env,
      shell: true,
      stdio: ['ignore', 'pipe', 'pipe'],
    })
    let stdout = ''
    let stderr = ''

    child.stdout?.on('data', (chunk) => {
      stdout += chunk.toString()
    })
    child.stderr?.on('data', (chunk) => {
      stderr += chunk.toString()
    })
    child.on('exit', (code) => {
      if (code === 0) return resolve({ stdout, stderr, code })
      const error = new Error(`Command failed (${code}): ${command}`)
      error.stdout = stdout
      error.stderr = stderr
      error.code = code
      reject(error)
    })
    child.on('error', reject)
  })
}

/**
 * Hand the webhook's own reload to a detached child, after every fallible deploy step and the
 * success record are already durable.
 *
 * Asymmetry worth stating plainly: we can never observe this SUCCEEDING. A successful reload SIGINTs
 * this very process, so any acknowledgement dies with us. Only failure is observable — if the child
 * exits non-zero we are, by definition, still alive to record it. Hence the outcome is modelled as
 * `scheduled` plus durable failure-on-nonzero, never as "confirmed".
 *
 * 'error' only fires when the LAUNCH fails (ENOENT and friends). `pm2 startOrReload` itself exiting 1
 * — a pulled ecosystem file that no longer parses, a daemon that rejects the command — emits 'exit',
 * not 'error'. Without an exit listener that path was silent while the log had already announced the
 * deployment succeeded, and the webhook would keep serving old code with every later change
 * invisibly unloaded (2026-07-16 review, Codex blocker #5).
 */
export function scheduleWebhookReload({
  pm2Bin,
  ecosystem = PM2_ECOSYSTEM,
  appName = PM2_WEBHOOK_APP,
  cwd = DEPLOY_REPO_DIR,
  env = process.env,
  onOutcome = null,
  spawnImpl = spawn,
  timeoutMs = RELOAD_WATCHDOG_MS,
  setTimeoutImpl = setTimeout,
  clearTimeoutImpl = clearTimeout,
} = {}) {
  const child = spawnImpl(pm2Bin, ['startOrReload', ecosystem, '--only', appName, '--update-env'], {
    cwd,
    env,
    detached: true,
    stdio: 'ignore',
  })

  // Exactly one of {exit, error, watchdog} may report. `settled` guards double-report (e.g. a late
  // exit after the watchdog already fired).
  let settled = false
  const settle = (outcome) => {
    if (settled) return
    settled = true
    clearTimeoutImpl(watchdog)
    if (outcome) onOutcome?.(outcome)
  }

  // The hang that neither 'exit' nor 'error' covers: pm2's daemon/RPC wedged, so the CLI child never
  // returns. Codex R2 #2 — without this the function has already returned {status:'scheduled'} and
  // the deploy is recorded succeeded, while the old webhook keeps serving forever.
  //
  // Why a timer cannot false-positive: a SUCCESSFUL reload SIGINTs THIS process, so if we are still
  // alive to run this callback, the reload did not take. The timer is unref'd — the webhook's own
  // HTTP server keeps the loop alive, so unref only means the timer won't by itself extend process
  // life.
  const watchdog = setTimeoutImpl(() => {
    log(`[deploy-webhook] ${appName} self-reload timed out after ${timeoutMs}ms (pm2 unresponsive)`)
    try {
      child.kill?.('SIGKILL')
    } catch {
      // best effort — the child is detached and may already be gone
    }
    settle({ status: 'failed', reason: 'reload-timeout', error: null, exitCode: null })
  }, timeoutMs)
  if (typeof watchdog?.unref === 'function') watchdog.unref()

  child.once('error', (error) => {
    log(`[deploy-webhook] ${appName} self-reload could not launch: ${error.message}`)
    settle({ status: 'failed', reason: 'spawn-error', error: error.message, exitCode: null })
  })
  child.once('exit', (code, signal) => {
    // Reaching this handler at all means the reload did NOT replace us — a successful reload SIGINTs
    // THIS webhook, not the pm2 CLI child we spawned.
    //
    // Only a clean `exit(0, null)` is benign: the CLI issued the reload command and returned before
    // the daemon swapped us out.
    if (code === 0 && !signal) {
      settle(null) // nothing to report
      return
    }
    // A SIGNALLED child (Codex R3): the pm2 CLI was killed by SIGTERM/SIGKILL — operator, OOM killer,
    // or a service manager — NOT by a successful reload (that targets this webhook, not the CLI). So a
    // signalled child we are still alive to observe means the reload did not complete. Treating it as
    // benign left the deployment recorded succeeded while the old webhook kept running.
    if (signal) {
      log(`[deploy-webhook] ${appName} self-reload killed by ${signal} (reload did not complete)`)
      settle({ status: 'failed', reason: 'reload-killed-by-signal', error: null, exitCode: null })
      return
    }
    log(`[deploy-webhook] ${appName} self-reload failed: pm2 exited ${code}`)
    settle({ status: 'failed', reason: 'pm2-nonzero-exit', error: null, exitCode: code })
  })
  child.unref()
  return { status: 'scheduled' }
}

export async function checkDeepScanGate(deepScanPath) {
  try {
    const raw = await fs.readFile(deepScanPath, 'utf8')
    const report = JSON.parse(raw)
    const generatedAtMs = new Date(report.generatedAt).getTime()
    if (!Number.isFinite(generatedAtMs)) {
      throw new Error(`invalid generatedAt in deep-scan report: ${report.generatedAt}`)
    }
    const ageMs = Date.now() - generatedAtMs
    const ageHours = ageMs / 3_600_000
    if (ageHours > 168) {
      log(`deep-scan report at ${deepScanPath} is ${ageHours.toFixed(1)}h old; ignoring gate`)
      return { gated: false, reason: 'stale-report' }
    }
    if (report?.summary?.blocksDeploy === true) {
      const p0Count = report.summary.p0Count ?? 0
      return {
        gated: true,
        reason: `deep-scan blocksDeploy=true (${p0Count} P0 problems @ ${report.generatedAt})`,
        report,
      }
    }
    return { gated: false, reason: 'pass' }
  } catch (error) {
    if (error?.code === 'ENOENT') {
      log(`no deep-scan report at ${deepScanPath}; skipping gate (first run / fresh VM)`)
      return { gated: false, reason: 'missing-report' }
    }
    log(`deep-scan gate check failed (will not block): ${error.message}`)
    return { gated: false, reason: 'gate-check-error' }
  }
}

function quoteShellArg(value) {
  return `'${String(value).replaceAll("'", "'\\''")}'`
}

const LEGACY_STASH_LIST_COMMAND = "git stash list --format='%H%x09%gd%x09%gs'"
const LEGACY_STASH_HEAD_COMMAND = 'git rev-parse --verify refs/stash'

function buildLegacyStashRecovery({ label, oid, stashSelector = null, repoDir }) {
  if (!/^[0-9a-f]{40,64}$/u.test(oid || '')) {
    throw new Error(`invalid immutable recovery ref for legacy stash ${label || ''}`)
  }
  return {
    status: 'preserved',
    label: label || null,
    // `stash@{N}` is a moving selector. The immutable commit OID is the
    // recovery ref operators can safely retain and execute later.
    ref: oid,
    oid,
    stashSelector,
    command: `git -C ${quoteShellArg(repoDir)} stash apply ${oid}`,
  }
}

/**
 * Capture the stash created immediately before this call. `refs/stash` points
 * at the new stash after `git stash push`; if that lookup is unavailable, fall
 * back to the unique deploy label in the formatted stash list.
 */
export async function captureLegacyStashRecovery(
  { label },
  { runCommandCapturedImpl = runCommandCaptured, repoDir = DEPLOY_REPO_DIR } = {}
) {
  try {
    const head = await runCommandCapturedImpl(LEGACY_STASH_HEAD_COMMAND, { cwd: repoDir })
    const oid = String(head?.stdout || '')
      .trim()
      .split(/\s+/u)[0]
    return buildLegacyStashRecovery({ label, oid, repoDir })
  } catch {
    return resolveLegacyStashRecovery({ label }, { runCommandCapturedImpl, repoDir })
  }
}

/**
 * Resolve a legacy auto-stash to an immutable commit OID. `stash@{N}` moves
 * whenever another stash is created; the OID remains executable even then.
 */
export async function resolveLegacyStashRecovery(
  { label, oid = null },
  { runCommandCapturedImpl = runCommandCaptured, repoDir = DEPLOY_REPO_DIR } = {}
) {
  const listing = await runCommandCapturedImpl(LEGACY_STASH_LIST_COMMAND, { cwd: repoDir })
  const match = String(listing?.stdout || '')
    .split('\n')
    .map((line) => line.split('\t'))
    .find(([candidateOid, candidateRef, subject]) => {
      const oidMatches = oid && candidateOid === oid
      const labelMatches = label && String(subject || '').endsWith(label)
      return (oidMatches || labelMatches) && /^stash@\{\d+\}$/u.test(candidateRef || '')
    })
  const [resolvedOid, ref] = match || []
  if (!/^[0-9a-f]{40,64}$/u.test(resolvedOid || '') || !/^stash@\{\d+\}$/u.test(ref || '')) {
    throw new Error(
      `could not resolve immutable recovery ref for legacy stash ${label || oid || ''}`
    )
  }
  return buildLegacyStashRecovery({
    label,
    oid: resolvedOid,
    stashSelector: ref,
    repoDir,
  })
}

async function atomicDeploy() {
  await fs.mkdir(DEPLOY_TARGET_ROOT, { recursive: true })
  await runCommand(`"${ATOMIC_DEPLOY_SCRIPT}" "${DIST_SOURCE_DIR}" "${DEPLOY_TARGET_ROOT}"`)
}

function recordDeployment(record) {
  recentDeployments.unshift(record)
  recentDeployments.splice(10)
  activeDeployment = record.status === 'running' ? record : null
}

function resolvePm2Bin() {
  return (
    process.env.PM2_BIN ||
    (existsSync('/home/chenkuichen/.npm-global/bin/pm2')
      ? '/home/chenkuichen/.npm-global/bin/pm2'
      : 'pm2')
  )
}

/**
 * Disabled-v2 compatibility is deliberately fail-open: shadow persistence may never change the
 * proven legacy deploy result or the awaited-service -> cleanup/success -> detached-self-reload
 * ordering. Storage errors are visible in PM2 logs, while the legacy command path keeps running.
 */
function createLegacyDurableObserver(context, id, dependencies = {}) {
  const store =
    dependencies.durableStore ||
    new DurableDeployStore({ root: dependencies.stateRoot || DEPLOY_STATE_ROOT })
  const runId = `legacy-${Date.now()}-${id}`
  let active = false

  const bestEffort = (operation) => {
    try {
      return operation()
    } catch (error) {
      log(
        `durable shadow warning (legacy behavior preserved): ${redactDeployMessage(error?.message)}`
      )
      return null
    }
  }

  return {
    start() {
      if (!/^[0-9a-f]{40}$/u.test(String(context.commit || ''))) return
      bestEffort(() => {
        const current = store.read()
        if (current.state !== 'idle') {
          store.append({
            type: 'legacy-shadow-skipped',
            runId: current.runId,
            targetSha: context.commit,
            state: current.state,
            outcome: 'non-idle-state-preserved',
          })
          return
        }
        store.transition('pulling', {
          runId,
          targetSha: context.commit,
          branch: context.branch || DEPLOY_BRANCH,
          deliveryId: context.delivery || null,
          legacyShadow: true,
          createdAt: new Date().toISOString(),
          action: { name: 'legacy-pull', status: 'intended', intendedAt: new Date().toISOString() },
          error: null,
        })
        store.append({
          type: 'legacy-shadow-start',
          runId,
          targetSha: context.commit,
          state: 'pulling',
          outcome: 'observing',
        })
        active = true
      })
    },
    phase(state, action, status = 'intended') {
      if (!active) return
      bestEffort(() => {
        store.transition(state, {
          action: {
            name: action,
            status,
            [status === 'completed' ? 'completedAt' : 'intendedAt']: new Date().toISOString(),
          },
          lastCompletedStep: status === 'completed' ? action : store.read().lastCompletedStep,
        })
      })
    },
    succeed(warnings = []) {
      if (!active) return
      bestEffort(() => {
        const current = store.read()
        const outcome = warnings.length ? 'succeeded-degraded-legacy' : 'succeeded-legacy'
        store.transition('verifying', {
          warnings,
          action: {
            name: 'legacy-no-commit-aware-verification',
            status: 'completed',
            completedAt: new Date().toISOString(),
          },
        })
        store.append({
          type: 'run-complete',
          runId,
          targetSha: context.commit,
          state: 'verifying',
          outcome,
        })
        store.transition('idle', {
          runId: null,
          targetSha: null,
          lastVerifiedSha: current.lastVerifiedSha || null,
          lastOutcome: outcome,
          action: null,
          error: null,
        })
        active = false
      })
    },
    fail(error, stashRecovery = null) {
      if (!active) return
      bestEffort(() => {
        const current = store.read()
        const errorInfo = {
          phase: current.state,
          class: error?.code || error?.name || 'Error',
          exitCode: Number.isInteger(error?.code) ? error.code : null,
          redactedMessage: redactDeployMessage(error?.message),
          stashRecovery,
        }
        store.transition('failed', { error: errorInfo, action: null })
        store.append({
          type: 'run-failed',
          runId,
          targetSha: context.commit,
          state: 'failed',
          outcome: 'failed-legacy',
          phase: errorInfo.phase,
          errorClass: errorInfo.class,
          exitCode: errorInfo.exitCode,
          message: errorInfo.redactedMessage,
          stashRecovery,
        })
        store.transition('idle', {
          runId: null,
          targetSha: null,
          lastOutcome: 'failed-legacy',
          action: null,
          error: errorInfo,
        })
        active = false
      })
    },
  }
}

function createDurableController(dependencies = {}) {
  if (dependencies.durableController) return dependencies.durableController
  if (durableController && Object.keys(dependencies).length === 0) return durableController
  const store =
    dependencies.durableStore ||
    new DurableDeployStore({ root: dependencies.stateRoot || DEPLOY_STATE_ROOT })
  const pm2Bin = resolvePm2Bin()
  const effects =
    dependencies.releaseEffects ||
    createReleaseDeployEffects(
      {
        stateRoot: dependencies.stateRoot || DEPLOY_STATE_ROOT,
        sourceRepoDir: DEPLOY_SOURCE_REPO_DIR,
        targetRoot: DEPLOY_TARGET_ROOT,
        remote: DEPLOY_REMOTE,
        branch: DEPLOY_BRANCH,
        installCommand: INSTALL_COMMAND,
        buildCommand: BUILD_COMMAND,
        atomicDeployScript: ATOMIC_DEPLOY_SCRIPT,
        pm2Bin,
        serviceTargets: PM2_SERVICE_TARGETS,
        managedTargets: PM2_TARGETS,
        healthUrls: [DEPLOY_LOOPBACK_HEALTH_URL, DEPLOY_PUBLIC_HEALTH_URL],
        minUptimeMs: DEPLOY_VERIFY_MIN_UPTIME_MS,
        verifyTimeoutMs: DEPLOY_VERIFY_TIMEOUT_MS,
        verifyPollIntervalMs: DEPLOY_VERIFY_POLL_MS,
        nginxSyncRequired: DEPLOY_NGINX_SYNC_REQUIRED,
        keepReleases: DEPLOY_KEEP_RELEASES,
        deepScanReportPath: dependencies.deepScanReportPath || DEEP_SCAN_REPORT,
        recordSelfReloadOutcome: (state, outcome) => {
          store.append({
            type: 'self-reload',
            runId: state.runId,
            targetSha: state.targetSha,
            state: 'idle',
            outcome: outcome.status,
            phase: outcome.reason || null,
            exitCode: outcome.exitCode,
            message: outcome.error || null,
          })
        },
      },
      {
        runCommandImpl: dependencies.runCommandImpl || runCommand,
        runCommandCapturedImpl: dependencies.runCommandCapturedImpl || runCommandCaptured,
        checkDeepScanGateImpl: dependencies.checkDeepScanGateImpl || checkDeepScanGate,
        scheduleWebhookReloadImpl: dependencies.scheduleWebhookReloadImpl || scheduleWebhookReload,
        httpGetImpl: dependencies.httpGetImpl,
        now: dependencies.now,
        sleep: dependencies.sleep,
        fsImpl: dependencies.fsImpl,
        fsPromisesImpl: dependencies.fsPromisesImpl,
      }
    )
  const controller = new DurableDeployStateMachine({
    store,
    effects,
    stateRoot: dependencies.stateRoot || DEPLOY_STATE_ROOT,
    now: dependencies.now || Date.now,
    lockFactory: dependencies.lockFactory,
    verifyTimeoutMs: DEPLOY_VERIFY_TIMEOUT_MS,
  })
  if (Object.keys(dependencies).length === 0) durableController = controller
  return controller
}

export function readDurableStateForHealth(root = DEPLOY_STATE_ROOT) {
  const store = new DurableDeployStore({ root })
  return store.exists() ? store.read() : null
}

function renderWebhookGateAlertBody({ id, context, gate, deepScanReportPath }) {
  return [
    '## Summary',
    '',
    `- Deployment: #${id}`,
    `- Branch: ${context.branch || '(unknown)'}`,
    `- Commit: ${context.commit || '(unknown)'}`,
    `- Reason: ${gate.reason}`,
    '',
    '## Evidence',
    '',
    `- Deep-scan report: ${deepScanReportPath}`,
    '',
    '## Recommendation',
    '',
    '- Inspect the latest deep-scan report, fix the blocking P0 cause, rerun deep-scan, then retry deploy.',
  ].join('\n')
}

export async function runLegacyDeployment(context, dependencies = {}) {
  const {
    runCommandImpl = runCommand,
    runCommandCapturedImpl = runCommandCaptured,
    atomicDeployImpl = atomicDeploy,
    checkDeepScanGateImpl = checkDeepScanGate,
    notifyAlertImpl = notifyAlert,
    scheduleWebhookReloadImpl = scheduleWebhookReload,
    deepScanReportPath = DEEP_SCAN_REPORT,
  } = dependencies
  const id = ++deploymentCounter
  const startedAt = new Date().toISOString()
  const record = {
    id,
    status: 'running',
    startedAt,
    finishedAt: null,
    branch: context.branch,
    commit: context.commit,
    delivery: context.delivery,
    error: null,
    stashedAs: null,
    gatedBy: null,
    gateReason: null,
    warnings: [],
    stashRecovery: null,
  }
  // R32+1: resolve pm2 absolute path · webhook child env doesn't include ~/.npm-global/bin
  // (PATH inherited from pm2 daemon doesn't have npm-global). Falls back to bare `pm2`
  // for hosts where it's already on PATH.
  const pm2Bin = resolvePm2Bin()
  const legacyObserver = createLegacyDurableObserver(context, id, dependencies)
  recordDeployment(record)
  legacyObserver.start()

  try {
    log(`starting deployment #${id} for ${context.branch} @ ${context.commit}`)
    const skipMarkerInCommit =
      typeof context.commitMessage === 'string' &&
      context.commitMessage.includes('[skip deep-scan]')
    const gate = skipMarkerInCommit
      ? { gated: false, reason: 'skipped-by-commit-marker' }
      : await checkDeepScanGateImpl(deepScanReportPath)
    if (gate.gated) {
      log(`deployment #${id} BLOCKED by deep-scan gate: ${gate.reason}`)
      record.error = `blocked by deep-scan: ${gate.reason}`
      record.gatedBy = 'deep-scan'
      record.gateReason = gate.reason
      const commitShort = String(context.commit || '').slice(0, 7) || 'unknown'
      await notifyAlertImpl({
        title: `webhook deploy #${id} blocked by deep-scan gate`,
        body: renderWebhookGateAlertBody({ id, context, gate, deepScanReportPath }),
        severity: 'P1',
        source: 'webhook-gate',
        topic: 'block',
        failureMessage: gate.reason,
        dedupeKey: `webhook-gate-block-${commitShort}`,
        labels: ['ops-alert', 'P1', 'webhook-gate'],
      }).catch((error) => log(`notify failed: ${error.message}`))
      throw new Error(`deep-scan gate blocked deploy: ${gate.reason}`)
    }
    log(`deep-scan gate: ${gate.reason}`)

    legacyObserver.phase('pulling', 'legacy-fetch-and-fast-forward')
    await runCommandImpl(`git fetch ${DEPLOY_REMOTE} ${DEPLOY_BRANCH}`)
    await runCommandImpl(`git checkout ${DEPLOY_BRANCH}`)
    const dirtyCheck = await runCommandCapturedImpl('git status --porcelain')
    if (dirtyCheck.stdout.trim()) {
      const stashLabel = `webhook-deploy-${id}-${context.delivery || 'no-delivery'}-${context.commit.slice(0, 7)}`
      log(`worktree is dirty before deploy #${id}; auto-stashing to '${stashLabel}'`)
      log(`dirty files:\n${dirtyCheck.stdout.trim()}`)
      await runCommandImpl(`git stash push -u -m ${quoteShellArg(stashLabel)}`)
      record.stashedAs = stashLabel
      record.stashRecovery = await captureLegacyStashRecovery(
        { label: stashLabel },
        { runCommandCapturedImpl, repoDir: DEPLOY_REPO_DIR }
      )
    }

    await runCommandImpl(`git pull --ff-only ${DEPLOY_REMOTE} ${DEPLOY_BRANCH}`)
    legacyObserver.phase('pulling', 'legacy-fetch-and-fast-forward', 'completed')
    legacyObserver.phase('building', 'legacy-install-and-build')
    await runCommandImpl(INSTALL_COMMAND)
    await runCommandImpl(BUILD_COMMAND)
    legacyObserver.phase('building', 'legacy-install-and-build', 'completed')
    legacyObserver.phase('swapping', 'legacy-atomic-deploy')
    await atomicDeployImpl()
    legacyObserver.phase('swapping', 'legacy-atomic-deploy', 'completed')
    // Never include this webhook in an awaited PM2 command. PM2 reloads apps
    // in process-list batches, not PM2_ONLY order, and killing this process
    // also kills the in-flight PM2 CLI before later apps or cleanup can run.
    if (PM2_SERVICE_TARGETS.length > 0) {
      legacyObserver.phase('reloading', 'legacy-awaited-service-reload')
      await runCommandImpl(
        `"${pm2Bin}" startOrReload "${PM2_ECOSYSTEM}" --only "${PM2_SERVICE_TARGETS.join(',')}" --update-env`,
        { cwd: DEPLOY_REPO_DIR }
      )
      legacyObserver.phase('reloading', 'legacy-awaited-service-reload', 'completed')
    }

    // G7+G8 round 2 (Codex C1): sync the podcast-cron nginx snippet to
    // /etc/nginx/snippets/ so the security/auth + health-route changes
    // propagate automatically on `git push origin main` rather than
    // depending on operators following runbook Step 3 manually. The script
    // is idempotent (no-op when source == target), atomic-on-failure
    // (rolls back on `nginx -t` failure), and non-fatal when sudo
    // NOPASSWD is not provisioned — so existing webhook installs without
    // the sudoers entries keep working and the operator just sees a
    // warning log.
    try {
      await runCommandImpl('bash deploy/sync-nginx-podcast-cron.sh', {
        cwd: DEPLOY_REPO_DIR,
      })
    } catch (nginxSyncError) {
      const warning = `nginx-podcast-cron sync failed (non-fatal): ${nginxSyncError?.message || nginxSyncError}`
      log(warning)
      record.warnings.push(redactDeployMessage(warning))
    }
    if (record.stashedAs) {
      try {
        const recovery = await resolveLegacyStashRecovery(
          { label: record.stashedAs, oid: record.stashRecovery?.oid },
          { runCommandCapturedImpl, repoDir: DEPLOY_REPO_DIR }
        )
        await runCommandImpl(`git stash drop ${recovery.stashSelector}`)
        log(
          `dropped stash ${recovery.stashSelector} (${record.stashedAs}) after successful deploy #${id}`
        )
        record.stashedAs = null
        record.stashRecovery = { ...recovery, status: 'dropped', command: null }
      } catch (dropError) {
        log(`could not drop stash ${record.stashedAs}: ${dropError.message}`)
      }
    }

    record.status = 'succeeded'
    record.finishedAt = new Date().toISOString()
    log(`deployment #${id} succeeded`)
    legacyObserver.succeed(record.warnings)
  } catch (error) {
    record.status = 'failed'
    record.finishedAt = new Date().toISOString()
    record.error = record.error || error?.message || 'unknown error'
    if (record.stashRecovery?.oid) {
      record.stashRecovery = { ...record.stashRecovery, status: 'recovery-required' }
      log(
        `deployment #${id} preserved dirty worktree as ${record.stashRecovery.oid}; recovery: ${record.stashRecovery.command}`
      )
    }
    log(`deployment #${id} failed: ${record.error}`)
    legacyObserver.fail(error, record.stashRecovery)
    throw error
  } finally {
    recordDeployment(record)
    if (record.status === 'succeeded' && PM2_RELOADS_WEBHOOK) {
      // This is the final handoff: all fallible deploy work and the success
      // record are complete before PM2 is allowed to terminate this process.
      record.selfReload = { status: 'scheduled' }
      scheduleWebhookReloadImpl({
        pm2Bin,
        ecosystem: PM2_ECOSYSTEM,
        appName: PM2_WEBHOOK_APP,
        cwd: DEPLOY_REPO_DIR,
        // Only failure is observable (a successful reload kills us mid-sentence). On failure we
        // (a) log a line — the ONLY part that survives a webhook restart, via PM2/journal — and
        // (b) update this record + top-level status so a still-alive webhook reports it.
        //
        // Honest scope (Codex R2): `record` lives in the in-memory `recentDeployments` array, which
        // a PM2 restart clears, and `ops-snapshot.mjs` currently copies only the top-level fields
        // and drops nested `selfReload`. So the *structured* failure is NOT yet durable and NOT yet
        // visible on the ops dashboard — promoting selfReload.failed into the durable deploy journal
        // and ops normalization is fix ⑥. This callback is the producer half; ⑥ is the consumer.
        onOutcome: (outcome) => {
          record.selfReload = outcome
          if (outcome.status === 'failed') record.status = 'self-reload-failed'
          recordDeployment(record)
        },
      })
      recordDeployment(record)
    }
  }
}

export async function runDeployment(context, dependencies = {}) {
  const v2Active = dependencies.v2Active ?? DEPLOY_V2_ACTIVE
  if (!v2Active) return runLegacyDeployment(context, dependencies)
  const controller = createDurableController(dependencies)
  if (!dependencies.alreadyAccepted) {
    controller.accept({
      ...context,
      skipDeepScan:
        typeof context.commitMessage === 'string' &&
        context.commitMessage.includes('[skip deep-scan]'),
    })
  }
  return controller.run()
}

export function enqueueDeployment(context, dependencies = {}) {
  const v2Active = dependencies.v2Active ?? DEPLOY_V2_ACTIVE
  if (v2Active) {
    const controller = createDurableController(dependencies)
    const acceptance = controller.accept({
      ...context,
      skipDeepScan:
        typeof context.commitMessage === 'string' &&
        context.commitMessage.includes('[skip deep-scan]'),
    })
    deploymentChain = deploymentChain
      .then(() => controller.run())
      .catch((error) => {
        log(`durable queued deployment failed: ${redactDeployMessage(error?.message)}`)
      })
    deploymentChain.acceptance = acceptance
    return deploymentChain
  }
  deploymentChain = deploymentChain
    .then(() => runDeployment(context, dependencies))
    .catch((error) => {
      log(`queued deployment failed: ${error.message}`)
    })
  return deploymentChain
}

const app = express()
app.disable('x-powered-by')

app.get('/healthz', (_req, res) => {
  let durableState = null
  let durableStateError = null
  try {
    durableState = readDurableStateForHealth()
  } catch (error) {
    durableStateError = redactDeployMessage(error?.message)
  }
  if (bootError) {
    // 503 also steers server-health-report's webhook-deploy-freshness probe into
    // its localApiDown → FAIL branch, which is the shape this outage needed.
    return res.status(503).json({
      ok: false,
      bootError,
      activeDeployment,
      recentDeployments,
      deployRepoDir: DEPLOY_REPO_DIR,
      durableState,
      durableStateError,
    })
  }
  res.json({
    ok: true,
    activeDeployment,
    recentDeployments,
    deployRepoDir: DEPLOY_REPO_DIR,
    runtimeLink: DEPLOY_RUNTIME_DIR,
    controlRelease: DEPLOY_REPO_DIR,
    deployBranch: DEPLOY_BRANCH,
    deployTargetRoot: DEPLOY_TARGET_ROOT,
    currentRelease: path.join(DEPLOY_TARGET_ROOT, 'current'),
    deepScanReportPath: DEEP_SCAN_REPORT,
    deployV2Active: DEPLOY_V2_ACTIVE,
    durableState,
    durableStateError,
  })
})

app.post(WEBHOOK_PATH, express.raw({ type: '*/*', limit: '2mb' }), (req, res) => {
  if (bootError) {
    // Refuse rather than enqueue a deploy that is guaranteed to exit 127 at every
    // step. Queueing them buried the real failure under retry noise.
    return res.status(503).json({ ok: false, error: 'control plane pin unusable', bootError })
  }
  const rawBody = Buffer.isBuffer(req.body) ? req.body : Buffer.from(req.body || '')
  const signatureHeader = req.get('x-hub-signature-256') || ''
  const signatureCheck = verifySignature(rawBody, signatureHeader)
  if (!signatureCheck.ok) {
    return res.status(signatureCheck.status).json({ ok: false, error: signatureCheck.error })
  }

  const event = req.get('x-github-event') || 'unknown'
  const delivery = req.get('x-github-delivery') || ''

  let payload = {}
  try {
    payload = rawBody.length ? JSON.parse(rawBody.toString('utf8')) : {}
  } catch {
    return res.status(400).json({ ok: false, error: 'invalid json payload' })
  }

  if (event === 'ping') {
    return res.status(200).json({ ok: true, pong: true })
  }

  if (event !== 'push') {
    return res.status(202).json({ ok: true, ignored: `unsupported event ${event}` })
  }

  const branch = String(payload?.ref || '').replace(/^refs\/heads\//, '')
  if (branch !== DEPLOY_BRANCH) {
    return res.status(202).json({ ok: true, ignored: `push to ${branch}` })
  }

  if (payload?.deleted) {
    return res.status(202).json({ ok: true, ignored: 'deleted ref' })
  }

  const context = {
    branch,
    commit: payload?.after || '',
    commitMessage: payload?.head_commit?.message || '',
    delivery,
  }
  let queuedDeployment
  try {
    queuedDeployment = enqueueDeployment(context)
  } catch (error) {
    log(`could not durably accept deployment: ${redactDeployMessage(error?.message)}`)
    return res.status(503).json({ ok: false, error: 'deployment queue unavailable' })
  }

  return res.status(202).json({
    ok: true,
    queued: true,
    branch,
    commit: context.commit,
    delivery,
    ...(DEPLOY_V2_ACTIVE && queuedDeployment?.acceptance
      ? { runId: queuedDeployment.acceptance.runId }
      : {}),
  })
})

// Tests import this module without spawning the server by setting WEBHOOK_TEST_MODE=1.
// Production process managers, including PM2 fork mode, do not set that var, so app.listen
// still runs when PM2 launches user code through its ProcessContainerFork.js wrapper.
if (process.env.WEBHOOK_TEST_MODE !== '1') {
  app.listen(PORT, HOST, () => {
    log(`listening on http://${HOST}:${PORT}${WEBHOOK_PATH}`)
    log(`deep-scan gate report: ${DEEP_SCAN_REPORT}`)
    log(`deploy repo dir: ${DEPLOY_REPO_DIR}`)
    log(`repo=${DEPLOY_REPO_DIR} branch=${DEPLOY_BRANCH} target=${DEPLOY_TARGET_ROOT}`)
    log(`durable deploy v2: ${DEPLOY_V2_ACTIVE ? `active (${DEPLOY_V2_MARKER})` : 'dormant'}`)
    if (DEPLOY_V2_ACTIVE) {
      deploymentChain = deploymentChain
        .then(() => createDurableController().run())
        .catch((error) => log(`durable resume failed: ${redactDeployMessage(error?.message)}`))
    }
  })
}
