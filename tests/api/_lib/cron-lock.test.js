// @ts-check
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { mkdir, rm, readFile, writeFile } from 'node:fs/promises'
import path from 'node:path'
import os from 'node:os'

import {
  acquireLock,
  releaseLock,
  withLock,
  getLockStatus,
  forceReleaseLock,
  CRON_LOCK_INTERNAL,
} from '../../../api/_lib/cron-lock.js'

const { LOCK_DIR, lockPath, isLockStale } = CRON_LOCK_INTERNAL

async function cleanupLocks() {
  try {
    await rm(LOCK_DIR, { recursive: true, force: true })
  } catch {
    /* best-effort */
  }
}

async function writeRawLock(name, payload) {
  await mkdir(LOCK_DIR, { recursive: true })
  await writeFile(lockPath(name), JSON.stringify(payload), 'utf8')
}

describe('cron-lock', () => {
  beforeEach(async () => {
    await cleanupLocks()
  })

  afterEach(async () => {
    await cleanupLocks()
    vi.restoreAllMocks()
  })

  it('acquireLock writes a lock file with pid, hostname, expiresAt', async () => {
    const handle = await acquireLock('test-warmer', { ttlMs: 5000 })
    expect(handle.name).toBe('test-warmer')
    expect(handle.token).toMatch(/[0-9a-f-]{36}/)
    expect(handle.expiresAt).toBeGreaterThan(Date.now())

    const raw = await readFile(lockPath('test-warmer'), 'utf8')
    const parsed = JSON.parse(raw)
    expect(parsed.pid).toBe(process.pid)
    expect(parsed.hostname).toBe(os.hostname())
    expect(parsed.name).toBe('test-warmer')
    expect(parsed.token).toBe(handle.token)
  })

  it('acquireLock throws ELOCKED when a live, fresh lock exists', async () => {
    await acquireLock('busy', { ttlMs: 5000 })
    await expect(acquireLock('busy', { ttlMs: 5000 })).rejects.toMatchObject({
      code: 'ELOCKED',
    })
  })

  it('acquireLock reclaims an expired lock', async () => {
    const past = Date.now() - 60_000
    await writeRawLock('stale-ttl', {
      pid: process.pid,
      hostname: os.hostname(),
      acquiredAt: past - 10_000,
      expiresAt: past,
      token: 'old-token',
      name: 'stale-ttl',
    })
    const handle = await acquireLock('stale-ttl', { ttlMs: 5000 })
    expect(handle.token).not.toBe('old-token')

    const status = await getLockStatus('stale-ttl')
    expect(status.held).toBe(true)
    expect(status.entry?.token).toBe(handle.token)
  })

  it('acquireLock reclaims a lock owned by a dead pid on the same host', async () => {
    await writeRawLock('dead-pid', {
      pid: 2_147_483_645,
      hostname: os.hostname(),
      acquiredAt: Date.now() - 1000,
      expiresAt: Date.now() + 60_000,
      token: 'ghost-token',
      name: 'dead-pid',
    })
    const handle = await acquireLock('dead-pid', { ttlMs: 5000 })
    expect(handle.token).not.toBe('ghost-token')
  })

  it('acquireLock does NOT reclaim a fresh lock from a different host', async () => {
    await writeRawLock('foreign-host', {
      pid: 2_147_483_645,
      hostname: 'other-vm.example',
      acquiredAt: Date.now() - 1000,
      expiresAt: Date.now() + 60_000,
      token: 'remote-token',
      name: 'foreign-host',
    })
    await expect(acquireLock('foreign-host', { ttlMs: 5000 })).rejects.toMatchObject({
      code: 'ELOCKED',
    })
  })

  it('releaseLock removes the lock file when token matches', async () => {
    const handle = await acquireLock('to-release', { ttlMs: 5000 })
    await releaseLock(handle)
    const status = await getLockStatus('to-release')
    expect(status.held).toBe(false)
    expect(status.entry).toBeNull()
  })

  it('releaseLock is a no-op when token does not match', async () => {
    await acquireLock('owned-elsewhere', { ttlMs: 5000 })
    await releaseLock({ name: 'owned-elsewhere', token: 'wrong', expiresAt: 0 })
    const status = await getLockStatus('owned-elsewhere')
    expect(status.held).toBe(true)
  })

  it('releaseLock is a no-op when handle is null/undefined', async () => {
    await expect(releaseLock(null)).resolves.toBeUndefined()
    await expect(releaseLock(undefined)).resolves.toBeUndefined()
  })

  it('withLock releases lock after fn resolves', async () => {
    const result = await withLock('with-success', { ttlMs: 5000 }, async () => 42)
    expect(result).toBe(42)
    const status = await getLockStatus('with-success')
    expect(status.held).toBe(false)
  })

  it('withLock releases lock when fn throws', async () => {
    await expect(
      withLock('with-throw', { ttlMs: 5000 }, async () => {
        throw new Error('boom')
      })
    ).rejects.toThrow('boom')
    const status = await getLockStatus('with-throw')
    expect(status.held).toBe(false)
  })

  it('getLockStatus returns held=false when no lock', async () => {
    const status = await getLockStatus('never-locked')
    expect(status).toEqual({
      held: false,
      stale: false,
      entry: null,
      ageMs: null,
      expiresInMs: null,
    })
  })

  it('getLockStatus reports stale=true for expired live-pid lock', async () => {
    await writeRawLock('expired', {
      pid: process.pid,
      hostname: os.hostname(),
      acquiredAt: Date.now() - 10_000,
      expiresAt: Date.now() - 1000,
      token: 'expired-token',
      name: 'expired',
    })
    const status = await getLockStatus('expired')
    expect(status.held).toBe(false)
    expect(status.stale).toBe(true)
  })

  it('forceReleaseLock returns true when removing existing lock', async () => {
    await acquireLock('force-me', { ttlMs: 5000 })
    expect(await forceReleaseLock('force-me')).toBe(true)
    expect(await forceReleaseLock('force-me')).toBe(false)
  })

  it('acquireLock rejects invalid ttlMs', async () => {
    await expect(acquireLock('bad-ttl', { ttlMs: 0 })).rejects.toThrow(/ttlMs/)
    await expect(acquireLock('bad-ttl', { ttlMs: -1 })).rejects.toThrow(/ttlMs/)
    await expect(acquireLock('bad-ttl', { ttlMs: Number.NaN })).rejects.toThrow(/ttlMs/)
  })

  it('acquireLock rejects empty name', async () => {
    await expect(acquireLock('', { ttlMs: 5000 })).rejects.toThrow(/name/)
    await expect(acquireLock('   ', { ttlMs: 5000 })).rejects.toThrow(/name/)
  })

  it('acquireLock sanitizes unsafe characters in name (path traversal safe)', async () => {
    const handle = await acquireLock('warmer/../etc/passwd', { ttlMs: 5000 })
    expect(handle.name).toBe('warmer/../etc/passwd')
    // Lock file path should be sanitized · not actually written to /etc/
    const status = await getLockStatus('warmer/../etc/passwd')
    expect(status.held).toBe(true)
    expect(status.entry?.name).toBe('warmer/../etc/passwd')
  })

  it('isLockStale internal returns true for null entry', () => {
    expect(isLockStale(null)).toBe(true)
  })

  it('concurrent acquireLock for the same name: only one wins', async () => {
    const results = await Promise.allSettled([
      acquireLock('race', { ttlMs: 5000 }),
      acquireLock('race', { ttlMs: 5000 }),
      acquireLock('race', { ttlMs: 5000 }),
    ])
    const fulfilled = results.filter((r) => r.status === 'fulfilled')
    const rejected = results.filter((r) => r.status === 'rejected')
    expect(fulfilled).toHaveLength(1)
    expect(rejected).toHaveLength(2)
    rejected.forEach((r) => expect(/** @type {any} */ (r).reason?.code).toBe('ELOCKED'))
  })
})
