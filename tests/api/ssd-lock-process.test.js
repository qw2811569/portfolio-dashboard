// @vitest-environment node
import { spawnSync } from 'node:child_process'
import { mkdtemp, rm } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { expect, it, vi } from 'vitest'
import { withLock } from '../../api/_lib/cron-lock.js'

it('shares the SSD lock across processes despite different CRON_LOCK_DIR values', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'ssd-lock-'))
  vi.stubEnv('STORAGE_LOCAL_DATA_DIR', root)
  vi.stubEnv('PD_STORAGE_LOCAL_ONLY', '1')
  vi.stubEnv('CRON_LOCK_DIR', path.join(root, 'api'))
  const attempt = () => {
    const child = spawnSync(
      process.execPath,
      [
        '--input-type=module',
        '-e',
        `
      import { withLock } from './api/_lib/cron-lock.js'
      try {
        await withLock('storage-same-key', {}, async () => console.log('acquired'))
      } catch (err) {
        if (err.code !== 'ELOCKED') throw err
        console.log('busy')
      }
    `,
      ],
      {
        encoding: 'utf8',
        timeout: 3000,
        env: {
          PD_STORAGE_LOCAL_ONLY: '1',
          STORAGE_LOCAL_DATA_DIR: root,
          CRON_LOCK_DIR: path.join(root, 'cli'),
        },
      }
    )
    expect(child.status).toBe(0)
    return child.stdout.trim()
  }
  try {
    await withLock('storage-same-key', {}, async () => expect(attempt()).toBe('busy'))
    expect(attempt()).toBe('acquired')
  } finally {
    vi.unstubAllEnvs()
    await rm(root, { recursive: true, force: true })
  }
})
