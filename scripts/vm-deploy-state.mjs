// @ts-check

import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { spawnSync } from 'node:child_process'

export const DEPLOY_SCHEMA_VERSION = 2
export const DEPLOY_STATES = Object.freeze([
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

const STATE_SET = new Set(DEPLOY_STATES)
const ALLOWED_TRANSITIONS = Object.freeze({
  idle: new Set(['idle', 'reconciling', 'pulling']),
  reconciling: new Set(DEPLOY_STATES),
  pulling: new Set(['pulling', 'building', 'failed', 'recovering']),
  building: new Set(['building', 'swapping', 'failed', 'recovering']),
  swapping: new Set(['swapping', 'reloading', 'failed', 'recovering']),
  reloading: new Set(['reloading', 'verifying', 'failed', 'recovering']),
  verifying: new Set(['verifying', 'idle', 'pulling', 'failed', 'recovering']),
  failed: new Set(['failed', 'idle', 'recovering', 'pulling']),
  recovering: new Set(['recovering', 'pulling', 'reloading', 'verifying', 'failed', 'idle']),
})

const REDACT_PATTERNS = [
  /\b(?:Bearer|Basic)\s+[A-Za-z0-9+/=._-]+/giu,
  /\b(?:[A-Za-z][A-Za-z0-9_]*(?:API_?KEY|TOKEN|SECRET|PASSWORD|CREDENTIAL|SIGNATURE)|api[-_]?key)\s*[:=]\s*[^\s,;]+/giu,
  /(?:authorization|cookie|secret|token|password|signature)\s*[:=]\s*[^\s,;]+/giu,
  /https?:\/\/[^\s/@:]+:[^\s/@]+@/giu,
  /\b(?:gh[oprsu]_[A-Za-z0-9_]{20,}|github_pat_[A-Za-z0-9_]{20,})\b/gu,
]

function isoNow(now = Date.now()) {
  return new Date(now).toISOString()
}

function checksumFor(value) {
  const copy = { ...value }
  delete copy.checksum
  return crypto.createHash('sha256').update(JSON.stringify(copy)).digest('hex')
}

export function redactDeployMessage(value) {
  let message = String(value ?? 'unknown error')
    .replace(/[\r\n\t]+/gu, ' ')
    .slice(0, 1000)
  for (const pattern of REDACT_PATTERNS) message = message.replace(pattern, '[REDACTED]')
  return message
}

export function createIdleDeployState(now = Date.now()) {
  return {
    schemaVersion: DEPLOY_SCHEMA_VERSION,
    sequence: 0,
    state: 'idle',
    runId: null,
    targetSha: null,
    pendingSha: null,
    pendingDeliveryId: null,
    pendingBranch: null,
    pendingSkipDeepScan: false,
    lastRunId: null,
    lastDeliveryId: null,
    lastVerifiedSha: null,
    lastOutcome: null,
    createdAt: isoNow(now),
    updatedAt: isoNow(now),
    phaseStartedAt: isoNow(now),
    deadlineAt: null,
    lastCompletedStep: null,
    stagingDir: null,
    candidateRelease: null,
    previousRelease: null,
    previousVerifiedSha: null,
    oldServiceIdentity: null,
    verification: null,
    action: null,
    rollback: { attempts: 0, status: 'none', reason: null, release: null, verifiedAt: null },
    warnings: [],
    error: null,
  }
}

export function isValidTransition(fromState, toState) {
  return Boolean(ALLOWED_TRANSITIONS[fromState]?.has(toState))
}

export function assertDeployState(state) {
  if (!state || typeof state !== 'object') throw new TypeError('deploy state must be an object')
  if (state.schemaVersion !== DEPLOY_SCHEMA_VERSION) {
    throw new Error(`unsupported deploy state schema: ${state.schemaVersion}`)
  }
  if (!STATE_SET.has(state.state)) throw new Error(`unknown deploy state: ${state.state}`)
  if (!Number.isSafeInteger(state.sequence) || state.sequence < 0) {
    throw new Error(`invalid deploy state sequence: ${state.sequence}`)
  }
  if (state.state !== 'idle' && state.state !== 'reconciling' && !state.runId) {
    throw new Error(`${state.state} requires runId`)
  }
  if (
    ['pulling', 'building', 'swapping', 'reloading', 'verifying', 'recovering'].includes(
      state.state
    ) &&
    !/^[0-9a-f]{40}$/u.test(String(state.targetSha || ''))
  ) {
    throw new Error(`${state.state} requires a full 40-character targetSha`)
  }
  return state
}

function openAndSyncDirectory(directory, fsImpl = fs) {
  const directoryFd = fsImpl.openSync(directory, fs.constants.O_RDONLY)
  try {
    fsImpl.fsyncSync(directoryFd)
  } finally {
    fsImpl.closeSync(directoryFd)
  }
}

export function atomicWriteJson(filePath, value, { fsImpl = fs, mode = 0o600 } = {}) {
  const directory = path.dirname(filePath)
  fsImpl.mkdirSync(directory, { recursive: true, mode: 0o750 })
  const tempPath = path.join(
    directory,
    `.${path.basename(filePath)}.${process.pid}.${crypto.randomUUID()}.tmp`
  )
  const data = `${JSON.stringify(value)}\n`
  let fd = null
  try {
    fd = fsImpl.openSync(
      tempPath,
      fs.constants.O_WRONLY | fs.constants.O_CREAT | fs.constants.O_EXCL,
      mode
    )
    // Apply the declared public/private mode even under a restrictive CI umask.
    fsImpl.fchmodSync(fd, mode)
    fsImpl.writeFileSync(fd, data, 'utf8')
    // writeFileSync only reaches the page cache. The explicit fsync is the durability gate.
    fsImpl.fsyncSync(fd)
    fsImpl.closeSync(fd)
    fd = null
    fsImpl.renameSync(tempPath, filePath)
    // Persist the directory entry containing the rename as well as the file contents.
    openAndSyncDirectory(directory, fsImpl)
  } catch (error) {
    if (fd != null) {
      try {
        fsImpl.closeSync(fd)
      } catch {
        // Preserve the original storage error.
      }
    }
    try {
      fsImpl.unlinkSync(tempPath)
    } catch {
      // The rename may already have completed, or creation may have failed.
    }
    throw error
  }
}

function readJsonFile(filePath, fsImpl = fs) {
  return JSON.parse(fsImpl.readFileSync(filePath, 'utf8'))
}

function processIsAlive(pid) {
  if (!Number.isSafeInteger(pid) || pid <= 0) return false
  try {
    process.kill(pid, 0)
    return true
  } catch (error) {
    return error?.code === 'EPERM'
  }
}

function acquireStateWriteMutex(root, { fsImpl = fs, isProcessAlive = processIsAlive } = {}) {
  const lockPath = path.join(root, '.state-write.lock')
  fsImpl.mkdirSync(root, { recursive: true, mode: 0o750 })
  if (process.platform === 'linux' && fsImpl === fs) {
    const fd = fsImpl.openSync(lockPath, fs.constants.O_RDWR | fs.constants.O_CREAT, 0o600)
    const result = spawnSync('flock', ['-w', '5', '3'], {
      stdio: ['ignore', 'ignore', 'pipe', fd],
      encoding: 'utf8',
    })
    if (result.error || result.status !== 0) {
      fsImpl.closeSync(fd)
      throw Object.assign(new Error('timed out acquiring deploy state writer flock'), {
        code: 'ELOCKED',
      })
    }
    // The flock belongs to the inherited open-file description and stays held until this fd closes.
    return () => fsImpl.closeSync(fd)
  }
  // Non-Linux developer/test fallback. Production jcv-dev uses the flock branch above.
  for (let attempt = 0; attempt < 3; attempt += 1) {
    try {
      const fd = fsImpl.openSync(
        lockPath,
        fs.constants.O_WRONLY | fs.constants.O_CREAT | fs.constants.O_EXCL,
        0o600
      )
      const metadata = `${JSON.stringify({ pid: process.pid, createdAt: isoNow() })}\n`
      fsImpl.writeFileSync(fd, metadata, 'utf8')
      fsImpl.fsyncSync(fd)
      fsImpl.closeSync(fd)
      return () => {
        try {
          fsImpl.unlinkSync(lockPath)
        } catch (error) {
          if (error?.code !== 'ENOENT') throw error
        }
      }
    } catch (error) {
      if (error?.code !== 'EEXIST') throw error
      let holder = null
      try {
        holder = readJsonFile(lockPath, fsImpl)
      } catch {
        // A torn short-lived mutex is stale by definition.
      }
      if (holder && isProcessAlive(Number(holder.pid))) {
        throw Object.assign(new Error(`deploy state writer busy (pid ${holder.pid})`), {
          code: 'ELOCKED',
        })
      }
      const stalePath = `${lockPath}.stale.${process.pid}.${crypto.randomUUID()}`
      try {
        fsImpl.renameSync(lockPath, stalePath)
        fsImpl.unlinkSync(stalePath)
      } catch (staleError) {
        if (!['ENOENT', 'EEXIST'].includes(staleError?.code)) throw staleError
      }
    }
  }
  throw Object.assign(new Error('could not acquire deploy state writer mutex'), { code: 'ELOCKED' })
}

export class DurableDeployStore {
  constructor({ root = '/var/lib/jcv-deploy', fsImpl = fs, now = Date.now } = {}) {
    this.root = path.resolve(root)
    this.fs = fsImpl
    this.now = now
    this.statePath = path.join(this.root, 'state.json')
    this.journalPath = path.join(this.root, 'runs.jsonl')
  }

  ensureRoot() {
    try {
      this.fs.mkdirSync(this.root, { recursive: true, mode: 0o750 })
    } catch (error) {
      if (!['EACCES', 'EPERM'].includes(error?.code)) throw error
      const uid = typeof process.getuid === 'function' ? process.getuid() : null
      const gid = typeof process.getgid === 'function' ? process.getgid() : null
      if (uid == null || gid == null) throw error
      const result = spawnSync(
        'sudo',
        [
          '-n',
          '/usr/bin/install',
          '-d',
          '-m',
          '0750',
          '-o',
          String(uid),
          '-g',
          String(gid),
          '--',
          this.root,
        ],
        { encoding: 'utf8' }
      )
      if (result.error || result.status !== 0) {
        throw new Error(
          `could not create deploy state root: ${redactDeployMessage(result.stderr || error.message)}`
        )
      }
      this.fs.mkdirSync(this.root, { recursive: true, mode: 0o750 })
    }
    return this.root
  }

  exists() {
    return this.fs.existsSync(this.statePath)
  }

  read() {
    if (!this.fs.existsSync(this.statePath)) return createIdleDeployState(this.now())
    const state = readJsonFile(this.statePath, this.fs)
    assertDeployState(state)
    if (state.checksum !== checksumFor(state)) throw new Error('deploy state checksum mismatch')
    return state
  }

  write(nextState, { expectedSequence = null } = {}) {
    this.ensureRoot()
    const releaseMutex = acquireStateWriteMutex(this.root, { fsImpl: this.fs })
    try {
      const current = this.fs.existsSync(this.statePath)
        ? this.read()
        : createIdleDeployState(this.now())
      if (expectedSequence != null && current.sequence !== expectedSequence) {
        throw Object.assign(
          new Error(
            `stale deploy transition: expected sequence ${expectedSequence}, got ${current.sequence}`
          ),
          { code: 'ESTALESTATE' }
        )
      }
      if (!isValidTransition(current.state, nextState.state)) {
        throw new Error(`invalid deploy transition: ${current.state} -> ${nextState.state}`)
      }
      if (current.runId && nextState.runId && current.runId !== nextState.runId) {
        const startsPromotedRun =
          nextState.state === 'pulling' &&
          (['idle', 'failed'].includes(current.state) || nextState.promotedFromPending === true)
        if (!startsPromotedRun) {
          throw new Error(
            `runId changed inside active transition: ${current.runId} -> ${nextState.runId}`
          )
        }
      }
      if (
        current.targetSha &&
        nextState.targetSha &&
        current.runId === nextState.runId &&
        current.targetSha !== nextState.targetSha
      ) {
        throw new Error(`targetSha is immutable within run ${current.runId}`)
      }
      const persisted = {
        ...nextState,
        schemaVersion: DEPLOY_SCHEMA_VERSION,
        sequence: current.sequence + 1,
        updatedAt: isoNow(this.now()),
      }
      persisted.checksum = checksumFor(persisted)
      assertDeployState(persisted)
      atomicWriteJson(this.statePath, persisted, { fsImpl: this.fs })
      return persisted
    } finally {
      releaseMutex()
    }
  }

  transition(toState, patch = {}, { expectedSequence = null } = {}) {
    const current = this.read()
    return this.write(
      {
        ...current,
        ...patch,
        state: toState,
        phaseStartedAt: toState === current.state ? current.phaseStartedAt : isoNow(this.now()),
      },
      { expectedSequence: expectedSequence ?? current.sequence }
    )
  }

  append(event) {
    this.ensureRoot()
    const safeEvent = {
      at: isoNow(this.now()),
      type: String(event.type || 'event').slice(0, 80),
      runId: event.runId ? String(event.runId).slice(0, 100) : null,
      targetSha: /^[0-9a-f]{40}$/u.test(String(event.targetSha || ''))
        ? String(event.targetSha)
        : null,
      state: STATE_SET.has(event.state) ? event.state : null,
      release: event.release ? String(event.release).slice(0, 512) : null,
      outcome: event.outcome ? String(event.outcome).slice(0, 80) : null,
      phase: event.phase ? String(event.phase).slice(0, 80) : null,
      errorClass: event.errorClass ? String(event.errorClass).slice(0, 80) : null,
      exitCode: Number.isInteger(event.exitCode) ? event.exitCode : null,
      message: event.message ? redactDeployMessage(event.message) : null,
      warning: event.warning ? redactDeployMessage(event.warning) : null,
      rollback: event.rollback === true,
    }
    const fd = this.fs.openSync(
      this.journalPath,
      fs.constants.O_WRONLY | fs.constants.O_CREAT | fs.constants.O_APPEND,
      0o600
    )
    try {
      this.fs.writeFileSync(fd, `${JSON.stringify(safeEvent)}\n`, 'utf8')
      this.fs.fsyncSync(fd)
    } finally {
      this.fs.closeSync(fd)
    }
    openAndSyncDirectory(this.root, this.fs)
    return safeEvent
  }

  countRollbacksSince(sinceMs) {
    if (!this.fs.existsSync(this.journalPath)) return 0
    const lines = this.fs.readFileSync(this.journalPath, 'utf8').split('\n').filter(Boolean)
    return lines.reduce((count, line) => {
      try {
        const event = JSON.parse(line)
        return event.type === 'rollback-attempt' && Date.parse(event.at) >= sinceMs
          ? count + 1
          : count
      } catch {
        // A torn tail may itself have been the latest rollback-attempt record. Count it
        // conservatively so power loss cannot reset the hourly rollback circuit breaker.
        return count + 1
      }
    }, 0)
  }
}

export function acquireDeploySingleFlightLock({
  root = '/var/lib/jcv-deploy',
  fsImpl = fs,
  spawnSyncImpl = spawnSync,
  now = Date.now,
} = {}) {
  fsImpl.mkdirSync(root, { recursive: true, mode: 0o750 })
  const lockPath = path.join(root, 'deploy.lock')
  const fd = fsImpl.openSync(lockPath, fs.constants.O_RDWR | fs.constants.O_CREAT, 0o600)
  const result = spawnSyncImpl('flock', ['-n', '3'], {
    stdio: ['ignore', 'ignore', 'pipe', fd],
    encoding: 'utf8',
  })
  if (result.error) {
    fsImpl.closeSync(fd)
    throw new Error(`deploy flock unavailable: ${redactDeployMessage(result.error.message)}`)
  }
  if (result.status !== 0) {
    fsImpl.closeSync(fd)
    return null
  }
  fsImpl.ftruncateSync(fd, 0)
  fsImpl.writeFileSync(
    fd,
    `${JSON.stringify({ pid: process.pid, acquiredAt: isoNow(now()), token: crypto.randomUUID() })}\n`,
    'utf8'
  )
  fsImpl.fsyncSync(fd)
  let released = false
  return {
    path: lockPath,
    release() {
      if (released) return
      released = true
      // flock is tied to the inherited open-file description and releases on close/process death.
      fsImpl.closeSync(fd)
    },
  }
}

function listArtifactFiles(root, fsImpl = fs) {
  const files = []
  const skippedDirectories = new Set(['.git', '.tmp', 'coverage', 'node_modules'])
  const visit = (directory) => {
    for (const entry of fsImpl.readdirSync(directory, { withFileTypes: true })) {
      const absolute = path.join(directory, entry.name)
      if (entry.isDirectory() && !skippedDirectories.has(entry.name)) visit(absolute)
      else if (entry.isFile()) files.push(absolute)
      else if (entry.isSymbolicLink())
        throw new Error(`release artifact symlink rejected: ${absolute}`)
    }
  }
  visit(root)
  return files.sort()
}

export function buildReleaseManifest(
  releaseDir,
  { runId, targetSha, builtAt = isoNow(), fsImpl = fs } = {}
) {
  if (!runId) throw new Error('release manifest requires runId')
  if (!/^[0-9a-f]{40}$/u.test(String(targetSha || ''))) {
    throw new Error('release manifest requires full targetSha')
  }
  const distDir = path.join(releaseDir, 'dist')
  if (!fsImpl.statSync(distDir).isDirectory()) throw new Error(`release dist missing: ${distDir}`)
  const artifacts = listArtifactFiles(releaseDir, fsImpl)
    .filter(
      (file) =>
        path.basename(file) !== 'release-manifest.json' &&
        path.basename(file) !== '.jcv-release-manifest.json'
    )
    .map((file) => ({
      path: path.relative(releaseDir, file).split(path.sep).join('/'),
      bytes: fsImpl.statSync(file).size,
      sha256: crypto.createHash('sha256').update(fsImpl.readFileSync(file)).digest('hex'),
    }))
  if (artifacts.length === 0) throw new Error('release manifest has no artifacts')
  return {
    schemaVersion: 1,
    runId,
    targetSha,
    builtAt,
    artifacts,
  }
}

export function writeReleaseManifest(releaseDir, manifest, { fsImpl = fs } = {}) {
  const canonicalPath = path.join(releaseDir, '.jcv-release-manifest.json')
  const publicPath = path.join(releaseDir, 'dist', 'release-manifest.json')
  const artifactRootHash = crypto
    .createHash('sha256')
    .update(JSON.stringify(manifest.artifacts))
    .digest('hex')
  atomicWriteJson(canonicalPath, manifest, { fsImpl })
  // The public manifest is served by nginx (www-data) at /release-manifest.json for the
  // commit-aware deploy verifier, so it must be world-readable. The canonical manifest above
  // stays owner-only (0600) — it is only read by the app process, never by nginx.
  atomicWriteJson(
    publicPath,
    {
      schemaVersion: manifest.schemaVersion,
      runId: manifest.runId,
      targetSha: manifest.targetSha,
      builtAt: manifest.builtAt,
      artifactRootHash,
    },
    { fsImpl, mode: 0o644 }
  )
  return canonicalPath
}

export function validateReleaseManifest(
  releaseDir,
  { targetSha = null, runId = null, verifyArtifacts = true, fsImpl = fs } = {}
) {
  const manifestPath = path.join(releaseDir, '.jcv-release-manifest.json')
  const publicManifestPath = path.join(releaseDir, 'dist', 'release-manifest.json')
  const manifest = readJsonFile(manifestPath, fsImpl)
  const publicManifest = readJsonFile(publicManifestPath, fsImpl)
  if (manifest.schemaVersion !== 1) throw new Error('unsupported release manifest schema')
  if (targetSha && manifest.targetSha !== targetSha)
    throw new Error('release manifest SHA mismatch')
  if (runId && manifest.runId !== runId) throw new Error('release manifest runId mismatch')
  if (
    publicManifest.targetSha !== manifest.targetSha ||
    publicManifest.runId !== manifest.runId ||
    publicManifest.artifactRootHash !==
      crypto.createHash('sha256').update(JSON.stringify(manifest.artifacts)).digest('hex')
  ) {
    throw new Error('public release manifest mismatch')
  }
  if (!Array.isArray(manifest.artifacts) || manifest.artifacts.length === 0) {
    throw new Error('release manifest incomplete')
  }
  if (verifyArtifacts) {
    for (const artifact of manifest.artifacts) {
      const absolute = path.resolve(releaseDir, artifact.path)
      if (!absolute.startsWith(`${path.resolve(releaseDir)}${path.sep}`)) {
        throw new Error(`release artifact escapes root: ${artifact.path}`)
      }
      const stat = fsImpl.statSync(absolute)
      const digest = crypto.createHash('sha256').update(fsImpl.readFileSync(absolute)).digest('hex')
      if (!stat.isFile() || stat.size !== artifact.bytes || digest !== artifact.sha256) {
        throw new Error(`release artifact hash mismatch: ${artifact.path}`)
      }
    }
  }
  return manifest
}

export function validateHealthResponse({
  response,
  targetSha,
  expectedRelease,
  oldIdentity = null,
  minimumStartedAtMs = null,
  realpathImpl = fs.realpathSync,
}) {
  if (!response || response.status !== 200)
    throw new Error(`health HTTP ${response?.status ?? 'none'}`)
  const body = response.body
  if (!body || body.ok !== true) throw new Error('health body not ok')
  if (body.gitCommit !== targetSha) {
    throw new Error(
      `health SHA mismatch: expected ${targetSha}, got ${body.gitCommit || 'missing'}`
    )
  }
  if (!expectedRelease) throw new Error('health expected release missing')
  if (!body.releasePath) throw new Error('health releasePath missing')
  let actualReleasePath
  let expectedReleasePath
  try {
    actualReleasePath = realpathImpl(body.releasePath)
    expectedReleasePath = realpathImpl(expectedRelease)
  } catch (error) {
    throw new Error(`health releasePath cannot be resolved: ${error?.message || error}`)
  }
  if (actualReleasePath !== expectedReleasePath) {
    throw new Error(
      `health releasePath mismatch: expected ${expectedReleasePath}, got ${actualReleasePath}`
    )
  }
  if (!Number.isFinite(Number(body.routeCount)) || Number(body.routeCount) <= 0) {
    throw new Error('health routeCount is not positive')
  }
  if (!Number.isInteger(Number(body.pid)) || Number(body.pid) <= 0) {
    throw new Error('health pid missing')
  }
  const startedAtMs = Date.parse(body.startedAt)
  if (!Number.isFinite(startedAtMs)) throw new Error('health startedAt missing')
  if (oldIdentity) {
    const samePid = Number(body.pid) === Number(oldIdentity.pid)
    const sameStart = body.startedAt === oldIdentity.startedAt
    if (samePid || sameStart) throw new Error('health worker generation did not change')
  } else if (Number.isFinite(minimumStartedAtMs) && startedAtMs < minimumStartedAtMs) {
    throw new Error('health worker started before reload intent')
  }
  return {
    pid: Number(body.pid),
    startedAt: body.startedAt,
    startedAtMs,
    releasePath: actualReleasePath,
  }
}

export async function pollCommitAwareHealth({
  targetSha,
  expectedRelease,
  oldIdentity = null,
  healthUrls,
  manifestPath,
  staticManifestUrl = null,
  readManifestImpl = (file) => readJsonFile(file),
  httpGetImpl,
  minUptimeMs = 30_000,
  pollIntervalMs = 1_000,
  deadlineAt,
  healthySince = null,
  reloadStartedAt = null,
  now = Date.now,
  sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
  onProgress = null,
  realpathImpl = fs.realpathSync,
}) {
  if (!Array.isArray(healthUrls) || healthUrls.length < 2) {
    throw new Error('commit-aware verify requires loopback and public health URLs')
  }
  if (typeof httpGetImpl !== 'function') throw new Error('commit-aware verify requires httpGetImpl')
  let consecutiveSince = healthySince ? Date.parse(healthySince) : null
  let lastError = null
  while (now() <= deadlineAt) {
    try {
      const manifest = await readManifestImpl(manifestPath)
      if (manifest.targetSha !== targetSha) throw new Error('static manifest SHA mismatch')
      if (staticManifestUrl) {
        const staticResponse = await httpGetImpl(staticManifestUrl)
        if (staticResponse?.status !== 200 || staticResponse?.body?.targetSha !== targetSha) {
          throw new Error('public static manifest SHA mismatch')
        }
      }
      const responses = []
      for (const url of healthUrls) responses.push(await httpGetImpl(url))
      const identities = responses.map((response) =>
        validateHealthResponse({
          response,
          targetSha,
          expectedRelease,
          oldIdentity,
          minimumStartedAtMs: reloadStartedAt ? Date.parse(reloadStartedAt) : null,
          realpathImpl,
        })
      )
      const firstIdentity = identities[0]
      if (
        identities.some(
          (identity) =>
            identity.pid !== firstIdentity.pid ||
            identity.startedAt !== firstIdentity.startedAt ||
            identity.releasePath !== firstIdentity.releasePath
        )
      ) {
        throw new Error('loopback/public health worker identity mismatch')
      }
      if (consecutiveSince == null) consecutiveSince = now()
      await onProgress?.({
        healthySince: isoNow(consecutiveSince),
        pid: firstIdentity.pid,
        startedAt: firstIdentity.startedAt,
        releasePath: firstIdentity.releasePath,
      })
      if (now() - consecutiveSince >= minUptimeMs) {
        return {
          ok: true,
          healthySince: isoNow(consecutiveSince),
          verifiedAt: isoNow(now()),
          identity: firstIdentity,
        }
      }
      lastError = null
    } catch (error) {
      lastError = error
      consecutiveSince = null
      await onProgress?.({ healthySince: null, error: redactDeployMessage(error?.message) })
    }
    await sleep(pollIntervalMs)
  }
  throw new Error(`commit-aware verification timed out: ${lastError?.message || 'not stable'}`)
}
