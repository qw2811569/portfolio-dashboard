// @ts-check
/**
 * Disposable PM2 homes for the opt-in replay tests carry an OWNER marker, and every
 * run reaps the homes whose owner is gone before it starts (Codex R6 on #1114, 鐵律 16:
 * cleanup must be reachable from outside the failure it cleans up). `afterEach` /
 * `finally` stay the fast path; a hard-cancelled or OOM-killed run leaves a PM2 daemon
 * and a temp root behind, and the NEXT run — not an operator — kills that daemon with
 * the pinned binary and removes the root.
 */
import { execFileSync } from 'node:child_process'
import { mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import path from 'node:path'

/**
 * The RAW `ps -o lstart=` text for a PID (second resolution), or null when the OS
 * cannot report one. A PID alone is not an identity — it can be reused — so the
 * owner marker records the start time and the reaper compares both (Codex R8 on
 * #1114). The comparison is EXACT on the raw text (Codex R10: `ps` reports the same
 * text for the same process every time, so a tolerance only widens the window a
 * reused PID can slip through). This is best-effort identity: a PID reused within
 * the same second is indistinguishable, and when `ps` cannot answer the marker's
 * liveness check falls back to the PID alone.
 */
export function processStartedAtRaw(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return null
  try {
    const raw = execFileSync('ps', ['-o', 'lstart=', '-p', String(pid)], {
      encoding: 'utf8',
    }).trim()
    return raw || null
  } catch {
    return null
  }
}

/** The same start time as epoch ms (for humans reading a marker), or null. */
export function processStartedAt(pid) {
  const raw = processStartedAtRaw(pid)
  if (!raw) return null
  const parsed = Date.parse(raw)
  return Number.isFinite(parsed) ? parsed : null
}

export const OWNER_MARKER = 'owner.json'
export const HOME_PREFIXES = Object.freeze(['jcv-pm2-v-', 'jcv-pm2-t-'])
/** an unmarked home (older tooling) is only reaped once it is clearly stale */
export const UNMARKED_GRACE_MS = 10 * 60 * 1000

export function isPidAlive(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return false
  try {
    process.kill(pid, 0)
    return true
  } catch (error) {
    return error?.code === 'EPERM'
  }
}

/**
 * Is the process that WROTE the marker still the one behind that PID? Alive and,
 * when the marker recorded a start time and the OS can report one, started at
 * EXACTLY that time: the raw `lstart` text when the marker carries it, else the
 * epoch ms with no tolerance. A reused PID with a different start is not the owner;
 * one reused within the same second cannot be told apart (documented limit).
 */
export function isOwnerAlive(
  owner,
  { isAlive = isPidAlive, startedAt = processStartedAt, startedAtRaw = processStartedAtRaw } = {}
) {
  if (!owner || !isAlive(owner.pid)) return false
  if (typeof owner.startedAtRaw === 'string' && owner.startedAtRaw) {
    const currentRaw = startedAtRaw(owner.pid)
    if (currentRaw != null) return currentRaw === owner.startedAtRaw
  }
  if (!Number.isFinite(owner.startedAt)) return true
  const current = startedAt(owner.pid)
  if (current == null) return true
  return current === owner.startedAt
}

/**
 * Kill the daemon behind `home` with the pinned binary and remove the root ONLY
 * when the kill succeeded (Codex R8: a failed kill — missing / wrong binary,
 * timeout — must keep the home, because the socket under it is the only handle
 * the next run has to retry `pm2 kill`; deleting it leaves a live daemon that can
 * no longer be addressed). Returns whether the root is gone.
 */
export function killAndRemoveHome(home, { pm2Bin = 'pm2', killImpl = defaultKill } = {}) {
  try {
    killImpl(home, pm2Bin)
  } catch (error) {
    return { removed: false, killed: false, error: String(error?.message || error) }
  }
  rmSync(home, { recursive: true, force: true })
  return { removed: true, killed: true, error: null }
}

/** mkdtemp under `root` with the given prefix and write the owner marker. */
export function createOwnedPm2Home(
  root,
  prefix,
  { pid = process.pid, now = Date.now(), startedAt, startedAtRaw } = {}
) {
  const home = mkdtempSync(path.join(root, prefix))
  const raw = startedAtRaw === undefined ? processStartedAtRaw(pid) : startedAtRaw
  const started =
    startedAt === undefined
      ? raw && Number.isFinite(Date.parse(raw))
        ? Date.parse(raw)
        : null
      : startedAt
  writeFileSync(
    path.join(home, OWNER_MARKER),
    JSON.stringify({
      pid,
      startedAt: started ?? null,
      startedAtRaw: raw ?? null,
      createdAt: new Date(now).toISOString(),
    })
  )
  return home
}

export function readOwner(home) {
  try {
    const parsed = JSON.parse(readFileSync(path.join(home, OWNER_MARKER), 'utf8'))
    return Number.isInteger(parsed?.pid) ? parsed : null
  } catch {
    return null
  }
}

export function defaultKill(home, pm2Bin) {
  execFileSync(pm2Bin, ['kill'], {
    env: { ...process.env, PM2_HOME: home },
    stdio: 'ignore',
    timeout: 30_000,
  })
}

/**
 * @param {string} root
 * @param {{ pm2Bin?: string, killImpl?: (home: string, pm2Bin: string) => void,
 *   isAlive?: (pid: number) => boolean, startedAt?: (pid: number) => number | null,
 *   startedAtRaw?: (pid: number) => string | null, now?: number, prefixes?: readonly string[] }} [options]
 * @returns {{ reaped: { home: string, ownerPid: number | null, killed: boolean }[], kept: string[],
 *   killFailed: { home: string, ownerPid: number | null, error: string | null }[] }} — the same
 *   shape whether or not `root` exists
 */
export function reapOrphanPm2Homes(
  root,
  {
    pm2Bin = 'pm2',
    killImpl = defaultKill,
    isAlive = isPidAlive,
    startedAt = processStartedAt,
    startedAtRaw = processStartedAtRaw,
    now = Date.now(),
    prefixes = HOME_PREFIXES,
  } = {}
) {
  const reaped = []
  const kept = []
  /** orphans whose daemon could not be killed: the home is KEPT for the next attempt */
  const killFailed = []
  let entries
  try {
    entries = readdirSync(root, { withFileTypes: true })
  } catch {
    return { reaped, kept, killFailed }
  }
  for (const entry of entries) {
    if (!entry.isDirectory() || !prefixes.some((prefix) => entry.name.startsWith(prefix))) continue
    const home = path.join(root, entry.name)
    const owner = readOwner(home)
    let orphan
    if (owner) {
      orphan = !isOwnerAlive(owner, { isAlive, startedAt, startedAtRaw })
    } else {
      let age = 0
      try {
        age = now - statSync(home).mtimeMs
      } catch {
        continue
      }
      orphan = age > UNMARKED_GRACE_MS
    }
    if (!orphan) {
      kept.push(home)
      continue
    }
    const result = killAndRemoveHome(home, { pm2Bin, killImpl })
    if (!result.removed) {
      killFailed.push({ home, ownerPid: owner?.pid ?? null, error: result.error })
      continue
    }
    reaped.push({ home, ownerPid: owner?.pid ?? null, killed: true })
  }
  return { reaped, kept, killFailed }
}
