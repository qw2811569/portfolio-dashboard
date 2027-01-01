// @ts-check
/**
 * Cron lock primitive · Wave 6.0a R9.
 *
 * File-based mutual exclusion for VM cron jobs. Prevents overlap when
 * (a) the prior cron run is still in-flight when systemd fires the next timer,
 * (b) a manual ops invocation collides with the scheduled run.
 *
 * Lock files live under data/cron-locks/{name}.lock and persist on the VM
 * filesystem (per Wave 6.1 convention; ephemeral on serverless — same caveat
 * as api/finmind.js server cache). Override the directory via env
 * CRON_LOCK_DIR for test isolation or alternate VM layouts.
 *
 * **Scope**: this primitive provides **per-VM** mutual exclusion. It does NOT
 * coordinate between hosts (jcv-dev and bigstock each maintain their own lock
 * directory). Cross-host coordination requires a shared lock service (Redis /
 * GCS / DB), which is out of Wave 6.0a scope by design.
 *
 * Each entry stores { pid, hostname, acquiredAt, expiresAt, token }. A lock is
 * stale when expiresAt < now OR the recorded pid is no longer alive on this
 * host (cross-host pids are always treated as alive). Stale locks are
 * reclaimed atomically by the next acquirer via the link(2) syscall, which
 * makes acquisition a single-winner CAS even under OS-level fork races.
 *
 * R9 adds dead-PID fast recovery (instant reclaim when sentinel holder is
 * SIGKILL'd, without waiting for the 10 s TTL) and directory-at-sentinel
 * detection (recursive rm when ops accidentally mkdir'd at the sentinel path).
 */
import { mkdir, readFile, writeFile, unlink, link, rename, rm, stat } from 'node:fs/promises'
import path from 'node:path'
import os from 'node:os'
import { randomUUID } from 'node:crypto'
import { localOnly } from './local-authority.js'
import { resolveStorageLocalDataDir } from './local-data-root.js'

const DEFAULT_TTL_MS = 30 * 60 * 1000
const MAX_RECLAIM_ATTEMPTS = 10
const RECLAIM_SENTINEL_TTL_MS = 10_000
const RECLAIM_BACKOFF_MS = 25

function getLockDir() {
  // API and cron workers must lock the same SSD file even with stale per-process overrides.
  const shared = path.join(resolveStorageLocalDataDir(), 'cron-locks')
  return localOnly() ? shared : String(process.env.CRON_LOCK_DIR || '').trim() || shared
}

/** @typedef {{ pid: number, hostname: string, acquiredAt: number, expiresAt: number, token: string, name: string }} LockEntry */
/** @typedef {{ name: string, token: string, expiresAt: number }} LockHandle */

function lockPath(name) {
  const safe = String(name || '')
    .trim()
    .replace(/[^0-9A-Za-z._-]/g, '_')
  if (!safe) throw new Error('cron-lock: name required')
  return path.join(getLockDir(), `${safe}.lock`)
}

function isPidAlive(pid, hostname) {
  if (!Number.isFinite(pid) || pid <= 0) return false
  if (hostname && hostname !== os.hostname()) return true
  try {
    process.kill(pid, 0)
    return true
  } catch (error) {
    return error?.code === 'EPERM'
  }
}

/**
 * @param {string} name
 * @returns {Promise<LockEntry | null>}
 */
async function readLockEntry(name) {
  try {
    const raw = await readFile(lockPath(name), 'utf8')
    const parsed = JSON.parse(raw)
    if (!parsed || typeof parsed !== 'object') return null
    const pid = Number(parsed.pid)
    const acquiredAt = Number(parsed.acquiredAt)
    const expiresAt = Number(parsed.expiresAt)
    if (!Number.isFinite(pid) || !Number.isFinite(acquiredAt) || !Number.isFinite(expiresAt)) {
      return null
    }
    return {
      pid,
      hostname: String(parsed.hostname || ''),
      acquiredAt,
      expiresAt,
      token: String(parsed.token || ''),
      name: String(parsed.name || name),
    }
  } catch (error) {
    if (error?.code === 'ENOENT') return null
    return null
  }
}

/**
 * @param {LockEntry | null} entry
 * @param {number} [now]
 * @returns {boolean}
 */
export function isLockStale(entry, now = Date.now()) {
  if (!entry) return true
  if (entry.expiresAt <= now) return true
  return !isPidAlive(entry.pid, entry.hostname)
}

async function ensureLockDir() {
  await mkdir(getLockDir(), { recursive: true })
}

function createELOCKED(existing, name) {
  const err = new Error(
    `cron-lock: "${name}" already held by pid ${existing?.pid} on ${existing?.hostname} until ${new Date(
      existing?.expiresAt || 0
    ).toISOString()}`
  )
  // @ts-expect-error attach code for callers
  err.code = 'ELOCKED'
  // @ts-expect-error attach for diagnostics
  err.holder = existing
  return err
}

async function readSentinelHolder(sentinelPath) {
  const raw = await readFile(sentinelPath, 'utf8').catch(() => null)
  if (!raw) return null
  try {
    const parsed = JSON.parse(raw)
    const pid = Number(parsed?.pid)
    if (!Number.isFinite(pid) || pid <= 0) return null
    return { pid, hostname: String(parsed?.hostname || '') }
  } catch {
    return null
  }
}

async function isActiveSentinel(sentinelPath) {
  const meta = await stat(sentinelPath).catch(() => null)
  if (!meta) return false
  if (meta.isDirectory()) return false
  if (Date.now() - meta.mtimeMs > RECLAIM_SENTINEL_TTL_MS) return false
  const holder = await readSentinelHolder(sentinelPath)
  if (holder && !isPidAlive(holder.pid, holder.hostname)) return false
  return true
}

async function verifySentinelOwnership(sentinelPath, expectedInode) {
  if (expectedInode == null) return false
  const meta = await stat(sentinelPath).catch(() => null)
  if (!meta) return false
  return meta.ino === expectedInode
}

/**
 * Try to acquire a named lock. Throws if already held by a live process and
 * not yet expired.
 *
 * Reclaim algorithm (Wave 6.0a R9 · sentinel + inode-verified rename +
 * dead-PID fast recovery + dir-at-sentinel handling):
 *
 *   1. **Pre-check active sentinel** — if `{filePath}.reclaim` exists and is
 *      not orphaned (mtime < TTL), back off and retry. This closes the
 *      "fast-path link succeeds during sentinel holder's rm-then-rename gap"
 *      race that pure-link CAS cannot prevent on its own.
 *   2. **Fast-path acquire** — `link(temp, filePath)`. POSIX link(2) is
 *      atomic single-winner CAS at the VFS layer.
 *   3. On EEXIST + fresh entry: throw ELOCKED.
 *   4. On EEXIST + stale or corrupt:
 *      a. Force-unlink orphaned sentinels (mtime > TTL OR sentinel-payload
 *         pid is dead on this host).
 *      b. `link(temp, sentinelPath)` — atomic CAS for the right to reclaim.
 *         Losers back off; only one process enters the reclaim branch.
 *      c. Capture sentinel inode for ownership verification.
 *      d. Tear down corrupt directory at filePath (if any).
 *      e. **Verify sentinel still owned (inode unchanged)** before rename.
 *         A SIGSTOPed sentinel holder past the TTL may have had its sentinel
 *         force-unlinked and replaced by another acquirer; the inode check
 *         detects this and aborts the rename to avoid overwriting a fresh
 *         lock.
 *      f. `rename(temp, filePath)` — atomic content replacement.
 *      g. Release sentinel (only if still ours by inode).
 *
 * @param {string} name
 * @param {{ ttlMs?: number }} [options]
 * @returns {Promise<LockHandle>}
 */
export async function acquireLock(name, { ttlMs = DEFAULT_TTL_MS } = {}) {
  if (!Number.isFinite(ttlMs) || ttlMs <= 0) {
    throw new Error('cron-lock: ttlMs must be a positive finite number')
  }
  await ensureLockDir()
  const filePath = lockPath(name)
  const tempPath = `${filePath}.${randomUUID()}.tmp`

  const now = Date.now()
  const entry = {
    name,
    pid: process.pid,
    hostname: os.hostname(),
    acquiredAt: now,
    expiresAt: now + ttlMs,
    token: randomUUID(),
  }
  await writeFile(tempPath, JSON.stringify(entry), 'utf8')

  const sentinelPath = `${filePath}.reclaim`

  try {
    for (let attempt = 0; attempt < MAX_RECLAIM_ATTEMPTS; attempt += 1) {
      // Pre-check: if another process is mid-reclaim (active sentinel),
      // don't race them on the fast path. Wait for them to finish — they
      // will either succeed (we'll see their fresh entry and throw ELOCKED)
      // or fail (we'll retry the reclaim).
      if (await isActiveSentinel(sentinelPath)) {
        await new Promise((resolve) => setTimeout(resolve, RECLAIM_BACKOFF_MS))
        continue
      }

      // Fast path: link is atomic single-winner CAS for fresh acquisition.
      try {
        await link(tempPath, filePath)
        return { name, token: entry.token, expiresAt: entry.expiresAt }
      } catch (error) {
        if (error?.code !== 'EEXIST') throw error
      }

      // EEXIST: read existing. If fresh, lock is held; throw.
      const existing = await readLockEntry(name)
      if (existing && !isLockStale(existing, Date.now())) {
        throw createELOCKED(existing, name)
      }

      // Stale (or corrupt). Force-clear a sentinel that is itself orphaned:
      //   - directory at sentinel path (corrupt state · ops mkdir mistake)
      //   - mtime past TTL (process crashed mid-reclaim)
      //   - holder pid is dead on this host (fast recovery vs waiting TTL)
      const sentinelMeta = await stat(sentinelPath).catch(() => null)
      if (sentinelMeta) {
        if (sentinelMeta.isDirectory()) {
          await rm(sentinelPath, { recursive: true, force: true }).catch(() => {})
        } else {
          let mustClear = Date.now() - sentinelMeta.mtimeMs > RECLAIM_SENTINEL_TTL_MS
          if (!mustClear) {
            const holder = await readSentinelHolder(sentinelPath)
            if (holder && !isPidAlive(holder.pid, holder.hostname)) {
              mustClear = true
            }
          }
          if (mustClear) {
            await unlink(sentinelPath).catch(() => {})
          }
        }
      }

      // Acquire the reclaim sentinel via link(2) — atomic single-winner CAS
      // for the right to replace the stale entry.
      let sentinelHeld = false
      let sentinelInode = null
      try {
        await link(tempPath, sentinelPath)
        sentinelHeld = true
        const heldMeta = await stat(sentinelPath).catch(() => null)
        sentinelInode = heldMeta?.ino ?? null
      } catch (sentinelErr) {
        if (sentinelErr?.code === 'EISDIR') {
          // Corrupt: directory at sentinel path. Tear down and retry.
          await rm(sentinelPath, { recursive: true, force: true }).catch(() => {})
          continue
        }
        if (sentinelErr?.code !== 'EEXIST') throw sentinelErr
        await new Promise((resolve) => setTimeout(resolve, RECLAIM_BACKOFF_MS))
        continue
      }

      try {
        // Re-verify under the sentinel: lock might have been reclaimed by
        // someone who finished their reclaim before we entered this branch.
        const reverify = await readLockEntry(name)
        if (reverify && !isLockStale(reverify, Date.now())) {
          throw createELOCKED(reverify, name)
        }

        // If the target is a corrupt directory (ops mistake), tear it down
        // before rename — POSIX rename(file, dir) is not a defined operation.
        const targetMeta = await stat(filePath).catch(() => null)
        if (targetMeta?.isDirectory()) {
          await rm(filePath, { recursive: true, force: true }).catch(() => {})
        }

        // SIGSTOP false-death guard: if our sentinel was suspended past the
        // orphan TTL, another acquirer may have force-unlinked it and linked
        // their own. Verify our sentinel inode is still on disk before the
        // rename so we never overwrite a fresh lock placed during our pause.
        if (!(await verifySentinelOwnership(sentinelPath, sentinelInode))) {
          sentinelHeld = false
          continue
        }

        // Atomic replace: rename moves tempPath's inode to filePath,
        // replacing whatever was there. Because we hold the sentinel, no
        // other process can be in this branch concurrently for this lock,
        // so there is no overwrite race.
        await rename(tempPath, filePath)
        return { name, token: entry.token, expiresAt: entry.expiresAt }
      } finally {
        if (sentinelHeld) {
          // Only unlink the sentinel if it is still ours (inode unchanged);
          // otherwise another process owns it now and we must not steal it.
          if (await verifySentinelOwnership(sentinelPath, sentinelInode)) {
            await unlink(sentinelPath).catch(() => {})
          }
        }
      }
    }

    const existing = await readLockEntry(name)
    throw createELOCKED(existing, name)
  } finally {
    await unlink(tempPath).catch(() => {})
  }
}

/**
 * Release a previously acquired lock. No-op if the lock file is absent or now
 * owned by a different token (e.g. another process reclaimed it after expiry).
 *
 * @param {LockHandle | null | undefined} handle
 * @returns {Promise<void>}
 */
export async function releaseLock(handle) {
  if (!handle?.name || !handle?.token) return
  const existing = await readLockEntry(handle.name)
  if (!existing) return
  if (existing.token !== handle.token) return
  try {
    await unlink(lockPath(handle.name))
  } catch (error) {
    if (error?.code !== 'ENOENT') throw error
  }
}

/**
 * Acquire a lock, run fn, and release on completion (success or error).
 *
 * @template T
 * @param {string} name
 * @param {{ ttlMs?: number }} options
 * @param {() => Promise<T>} fn
 * @returns {Promise<T>}
 */
export async function withLock(name, options, fn) {
  const handle = await acquireLock(name, options)
  try {
    return await fn()
  } finally {
    await releaseLock(handle)
  }
}

/**
 * Collection-cron spelling for the shared lock primitive. Keep `withLock` as
 * the backwards-compatible low-level API while cron handlers use the explicit
 * name required by the control-plane contract.
 *
 * @template T
 * @param {string} name
 * @param {{ ttlMs?: number }} options
 * @param {() => Promise<T>} fn
 * @returns {Promise<T>}
 */
export async function withCronLock(name, options, fn) {
  return withLock(name, options, fn)
}

/**
 * Inspect lock state for status endpoints. Does not mutate the lock.
 *
 * Returns a point-in-time snapshot — the result is informational only and
 * NOT a synchronization primitive. Callers must NOT `if (held) doX()` to
 * guard mutation: another process can acquire the lock between the read and
 * the action. Use `acquireLock` / `withLock` for mutual exclusion.
 *
 * @param {string} name
 * @returns {Promise<{ held: boolean, stale: boolean, entry: LockEntry | null, ageMs: number | null, expiresInMs: number | null }>}
 */
export async function getLockStatus(name) {
  const entry = await readLockEntry(name)
  const now = Date.now()
  const stale = isLockStale(entry, now)
  return {
    held: Boolean(entry) && !stale,
    stale: Boolean(entry) && stale,
    entry,
    ageMs: entry ? now - entry.acquiredAt : null,
    expiresInMs: entry ? entry.expiresAt - now : null,
  }
}

/**
 * Force-release any lock by name. Use only from ops tooling — never from
 * production code paths. Returns true if a lock existed (live or stale).
 *
 * @param {string} name
 * @returns {Promise<boolean>}
 */
export async function forceReleaseLock(name) {
  try {
    await unlink(lockPath(name))
    return true
  } catch (error) {
    if (error?.code === 'ENOENT') return false
    throw error
  }
}

export const CRON_LOCK_INTERNAL = Object.freeze({
  get LOCK_DIR() {
    return getLockDir()
  },
  getLockDir,
  DEFAULT_TTL_MS,
  lockPath,
  isPidAlive,
  isLockStale,
  readLockEntry,
})
