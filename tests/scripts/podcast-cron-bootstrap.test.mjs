// @ts-check
import { describe, it, expect } from 'vitest'
import { readFile, mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import {
  resolveRunIdInline,
  resolveBootstrapPublishPath,
  writeLoadCrashHealth,
} from '../../scripts/podcast-cron-bootstrap.mjs'

const execFileP = promisify(execFile)
const __filename = fileURLToPath(import.meta.url)
const ROOT = path.resolve(path.dirname(__filename), '../..')

describe('resolveRunIdInline (bootstrap, dependency-free)', () => {
  it('matches the schema run_id pattern in Asia/Taipei', () => {
    // 2026-06-03T05:35Z = Taipei 13:35
    expect(resolveRunIdInline(new Date('2026-06-03T05:35:00Z'))).toBe('20260603-1335')
    expect(resolveRunIdInline(new Date('2026-06-03T05:35:00Z'))).toMatch(/^[0-9]{8}-[0-9]{4}$/)
  })
})

describe('resolveBootstrapPublishPath', () => {
  it('env wins; vm-default only when dir exists and not a test process', () => {
    expect(resolveBootstrapPublishPath({ env: '/var/www/podcast-dashboard/index.html' })).toBe(
      '/var/www/podcast-dashboard/index.html'
    )
    expect(resolveBootstrapPublishPath({ vmDefaultDir: '/no/such/dir', isTest: false })).toBe(null)
    expect(resolveBootstrapPublishPath({ vmDefaultDir: process.cwd(), isTest: true })).toBe(null)
    expect(resolveBootstrapPublishPath({ vmDefaultDir: process.cwd(), isTest: false })).toBe(
      path.join(process.cwd(), 'index.html')
    )
  })
})

describe('writeLoadCrashHealth (pure helper)', () => {
  it('writes a schema-valid instantly-stale crashed marker; never throws on bad path', async () => {
    const tmp = await mkdtemp(path.join(tmpdir(), 'bootstrap-crash-'))
    try {
      const healthPath = path.join(tmp, 'h.json')
      const res = await writeLoadCrashHealth(new Date('2026-06-03T05:35:00Z'), new Error('Cannot find module xyz'), {
        healthPath,
        publishPath: null,
      })
      expect(res.healthWritten).toBe(true)
      const marker = JSON.parse(await readFile(healthPath, 'utf8'))
      expect(marker.crashed).toBe(true)
      expect(marker.level).toBe('BLOCK')
      expect(marker.max_age_sec).toBe(0)
      expect(marker.attempt_id).toMatch(/^[0-9]{8}-[0-9]{4}-a00$/)
      expect(marker.last_error).toContain('module-load:')
      expect(marker.last_error).toContain('Cannot find module xyz')
    } finally {
      await rm(tmp, { recursive: true, force: true })
    }
  })

  it('unwritable health path → false flag, no throw', async () => {
    const res = await writeLoadCrashHealth(new Date('2026-06-03T05:35:00Z'), new Error('x'), {
      healthPath: '/dev/null/nope/h.json',
      publishPath: null,
    })
    expect(res.healthWritten).toBe(false)
  })
})

describe('bootstrap subprocess — module-LOAD failure writes a crash marker (the P0 fix)', () => {
  it('a broken cron module import → exit 1 AND crash-health marker on disk', async () => {
    const tmp = await mkdtemp(path.join(tmpdir(), 'bootstrap-subproc-'))
    try {
      const healthPath = path.join(tmp, 'health.json')
      let exitCode = 0
      try {
        await execFileP(process.execPath, ['scripts/podcast-cron-bootstrap.mjs'], {
          cwd: ROOT,
          env: {
            ...process.env,
            // Simulate a bad deploy: the cron module cannot be loaded.
            PODCAST_CRON_MODULE: './this-module-does-not-exist-zzz.mjs',
            PODCAST_BOOTSTRAP_HEALTH_PATH: healthPath,
            PODCAST_DASHBOARD_PUBLISH_PATH: '', // do not publish to a real path
            CI: 'true', // suppress vm-default auto-detect
            PODCAST_SKIP_DOTENV: '1',
          },
        })
        // Should have thrown (non-zero exit).
        throw new Error('expected non-zero exit')
      } catch (e) {
        exitCode = typeof e?.code === 'number' ? e.code : 1
      }
      expect(exitCode).toBe(1)
      // The whole point: even though the module failed to LOAD, a crash marker exists.
      const marker = JSON.parse(await readFile(healthPath, 'utf8'))
      expect(marker.crashed).toBe(true)
      expect(marker.level).toBe('BLOCK')
      expect(marker.last_error).toContain('module-load:')
    } finally {
      await rm(tmp, { recursive: true, force: true })
    }
  }, 20000)
})
