// @ts-check
/**
 * Fixture: macOS case-insensitive filename collision probe.
 * HFS+ and APFS (default macOS) are case-insensitive but case-preserving.
 * This means `warmer.lock` and `WARMER.lock` collide on macOS but NOT on Linux.
 *
 * On Linux (ext4, xfs), case matters — different filenames = different files.
 * This test probes the behavior on the current OS and documents the divergence.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { rm, writeFile, readFile, readdir } from 'node:fs/promises'
import path from 'node:path'

import { acquireLock, getLockStatus, CRON_LOCK_INTERNAL } from '../../../api/_lib/cron-lock.js'

const { LOCK_DIR, lockPath } = CRON_LOCK_INTERNAL

async function cleanupLocks() {
  try {
    await rm(LOCK_DIR, { recursive: true, force: true })
  } catch {
    /* best-effort */
  }
}

describe('cron-lock: case sensitivity probe', () => {
  beforeEach(cleanupLocks)
  afterEach(cleanupLocks)

  it('acquireLock("warmer") and acquireLock("WARMER") on this OS', async () => {
    const h1 = await acquireLock('warmer', { ttlMs: 5000 })
    expect(h1.token).toBeDefined()

    // Try to acquire the "same" lock with different case
    let h2
    let collision = false
    try {
      h2 = await acquireLock('WARMER', { ttlMs: 5000 })
      // If we got here, the OS treats them as DIFFERENT files
      collision = false
    } catch (err) {
      // ELOCKED means they collided (same file on case-insensitive FS)
      if (err.code === 'ELOCKED') {
        collision = true
      } else {
        throw err
      }
    }

    // Check how many files exist in the lock dir
    const files = await readdir(LOCK_DIR)
    console.log(`[case-sensitivity] lock dir contains: ${JSON.stringify(files)}`)
    console.log(`[case-sensitivity] collision=${collision} (case-insensitive FS: ${collision})`)

    // On macOS (APFS case-insensitive): collision=true, 1 file
    // On Linux (ext4): collision=false, 2 files
    if (collision) {
      expect(files).toHaveLength(1)
      console.log(`  → This IS a case-insensitive filesystem (macOS default)`)
    } else {
      expect(files).toHaveLength(2)
      console.log(`  → This IS a case-sensitive filesystem (Linux default)`)
    }
  })

  it('lockPath sanitization preserves case', async () => {
    // The sanitizer only replaces [^0-9A-Za-z._-] → _
    // It does NOT lowercase, so case is preserved
    const p1 = lockPath('myLock')
    const p2 = lockPath('MYLOCK')
    expect(p1).not.toBe(p2) // Different paths at the code level
    // Whether they collide depends on the OS filesystem
  })
})
