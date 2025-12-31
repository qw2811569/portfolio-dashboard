// @vitest-environment node
import { afterEach, expect, it, vi } from 'vitest'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { acquireLock, lockOwnerSnapshot } from '../../scripts/lib/main-ci-safety.mjs'

const roots = []
afterEach(() => roots.splice(0).forEach((root) => rmSync(root, { recursive: true, force: true })))
it('bounded contention reports a kernel verified holder and minimum holding time', () => {
  const root = mkdtempSync(join(tmpdir(), 'lock-diagnostics-'))
  roots.push(root)
  const path = join(root, 'private.lock'),
    release = acquireLock(path, 1000)
  const log = vi.spyOn(console, 'error').mockImplementation(() => {})
  try {
    const owner = lockOwnerSnapshot(path)
    expect(owner).toMatchObject({ verified: true, parentPid: process.pid })
    expect(owner.kernelPid).toBeGreaterThan(0)
    expect(owner.holderPid).toBeGreaterThan(0)
    expect(owner.heldForAtLeastMs).toBeGreaterThanOrEqual(0)
    expect(() => acquireLock(path, 100)).toThrow(
      'main safety mutation lock unavailable after bounded wait'
    )
    const row = log.mock.calls
      .map(([line]) => String(line))
      .find((line) => line.startsWith('[main-ci-safety] lock-wait '))
    const diagnostic = JSON.parse(row.slice('[main-ci-safety] lock-wait '.length))
    expect(diagnostic).toMatchObject({
      waitMs: 100,
      contenderPid: process.pid,
      owner: { verified: true, parentPid: process.pid },
    })
    expect(diagnostic.waitedMs).toBeGreaterThanOrEqual(100)
    expect(diagnostic.owner.heldForAtLeastMs).toBeGreaterThanOrEqual(owner.heldForAtLeastMs)
  } finally {
    release()
    log.mockRestore()
  }
  expect(lockOwnerSnapshot(path).verified).toBe(false)
  // Failure did not steal, unlink or poison the lock; normal acquisition still works.
  acquireLock(path, 1000)()
})

it('missing kernel ownership and stale ready receipts remain unknown', () => {
  const root = mkdtempSync(join(tmpdir(), 'lock-unknown-'))
  roots.push(root)
  const path = join(root, 'private.lock')
  writeFileSync(path, '')
  writeFileSync(
    path + '.stale.ready',
    JSON.stringify({
      nonce: 'stale',
      parentPid: process.pid,
      holderPid: process.pid,
      lockerPid: process.pid,
      acquiredAt: 0,
    })
  )
  expect(lockOwnerSnapshot(path)).toEqual({
    verified: false,
    kernelPid: null,
    parentPid: null,
    holderPid: null,
    heldForAtLeastMs: null,
  })
  expect(lockOwnerSnapshot(path + '.absent').verified).toBe(false)
})
