import { mkdtemp, readFile, readdir, rm, stat, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import {
  backupHoldingsBeforeWrite,
  backupPersistentStateBeforeWrite,
  buildHoldingsBackupKey,
  DEFAULT_HOLDINGS_BACKUP_RETENTION_DAYS,
  DEFAULT_PERSISTENT_STATE_BACKUP_RETENTION_DAYS,
  hasHoldingsBackupForPortfolio,
  isHoldingsRemoteAuthorityMisconfigured,
  LEGACY_EVENTS_KEY,
  LEGACY_HOLDINGS_KEY,
  parseHoldingsBackupTime,
  readBrain,
  readBrainObject,
  readPortfolioHoldingsWithVersion,
  writeBrain,
  writeBrainObject,
  writePortfolioHoldingsIfVersion,
} from '../../api/_lib/brain-store.js'
import { validateHoldingsOverwrite } from '../../api/brain.js'
import { createJsonStream } from './store-test-helpers.js'

describe('api/_lib/brain-store.js', () => {
  beforeEach(() => {
    process.env.GCS_BUCKET_PRIVATE = 'jcv-dev-private'
    process.env.STORAGE_PRIMARY_BRAIN = 'gcs'
    process.env.STORAGE_SHADOW_READ_BRAIN = 'false'
    process.env.STORAGE_SHADOW_WRITE_BRAIN = 'false'
  })

  afterEach(() => {
    vi.unstubAllEnvs()
    delete process.env.GCS_BUCKET_PRIVATE
    delete process.env.STORAGE_PRIMARY_BRAIN
    delete process.env.STORAGE_SHADOW_READ_BRAIN
    delete process.env.STORAGE_SHADOW_WRITE_BRAIN
    delete process.env.STORAGE_PRIMARY_PORTFOLIO_EVENTS
    delete process.env.STORAGE_SHADOW_READ_PORTFOLIO_EVENTS
    delete process.env.STORAGE_SHADOW_WRITE_PORTFOLIO_EVENTS
    delete process.env.STORAGE_PRIMARY_PORTFOLIO_HOLDINGS
    delete process.env.STORAGE_SHADOW_READ_PORTFOLIO_HOLDINGS
    delete process.env.STORAGE_SHADOW_WRITE_PORTFOLIO_HOLDINGS
    delete process.env.HOLDINGS_BACKUP_RETENTION_DAYS
    delete process.env.PERSISTENT_STATE_BACKUP_RETENTION_DAYS
  })

  it('routes strategy-brain reads and writes through the brain env prefix', async () => {
    const tempDir = await mkdtemp(path.join(os.tmpdir(), 'brain-store-'))
    const originalCwd = process.cwd()
    process.chdir(tempDir)
    vi.stubEnv('STORAGE_LOCAL_DATA_DIR', '')

    try {
      const gcsReadImpl = vi.fn().mockResolvedValue({
        body: Buffer.from('{"version":4}'),
      })
      const gcsWriteImpl = vi.fn().mockResolvedValue({ generation: '1' })

      const brain = await readBrain({ gcsReadImpl })
      await writeBrain({ version: 5 }, { gcsWriteImpl })

      expect(brain).toEqual({ version: 4 })
      expect(gcsReadImpl).toHaveBeenCalledWith('jcv-dev-private', 'strategy-brain.json')
      expect(gcsWriteImpl).toHaveBeenCalledWith(
        'jcv-dev-private',
        'strategy-brain.json',
        expect.any(String),
        expect.objectContaining({
          public: false,
        })
      )
    } finally {
      process.chdir(originalCwd)
    }
  })

  it('routes legacy events and holdings through separate portfolio env prefixes', async () => {
    const tempDir = await mkdtemp(path.join(os.tmpdir(), 'brain-portfolio-store-'))
    const originalCwd = process.cwd()
    process.chdir(tempDir)
    vi.stubEnv('STORAGE_LOCAL_DATA_DIR', '')

    try {
      process.env.STORAGE_PRIMARY_BRAIN = 'vercel'
      process.env.STORAGE_PRIMARY_PORTFOLIO_EVENTS = 'gcs'
      process.env.STORAGE_PRIMARY_PORTFOLIO_HOLDINGS = 'gcs'
      const brainPutImpl = vi.fn().mockResolvedValue({ ok: true })
      const gcsWriteImpl = vi.fn().mockResolvedValue({ generation: '1' })

      await writeBrain({ version: 6 }, { putImpl: brainPutImpl, token: 'blob-token' })
      await writeBrainObject(LEGACY_EVENTS_KEY, [{ id: 'event-1' }], { gcsWriteImpl })
      await writeBrainObject(LEGACY_HOLDINGS_KEY, [{ code: '2330' }], { gcsWriteImpl })

      expect(brainPutImpl).toHaveBeenCalledWith(
        'strategy-brain.json',
        expect.any(String),
        expect.objectContaining({ access: 'private' })
      )
      expect(gcsWriteImpl).toHaveBeenCalledWith(
        'jcv-dev-private',
        'events.json',
        expect.any(String),
        expect.objectContaining({ public: false })
      )
      expect(gcsWriteImpl).toHaveBeenCalledWith(
        'jcv-dev-private',
        'holdings.json',
        expect.any(String),
        expect.objectContaining({ public: false })
      )
    } finally {
      process.chdir(originalCwd)
    }
  })

  it('routes holdings versioned reads and CAS writes through the holdings store', async () => {
    const tempDir = await mkdtemp(path.join(os.tmpdir(), 'brain-holdings-cas-store-'))
    const originalCwd = process.cwd()
    process.chdir(tempDir)
    vi.stubEnv('STORAGE_LOCAL_DATA_DIR', '')

    try {
      process.env.STORAGE_PRIMARY_PORTFOLIO_HOLDINGS = 'gcs'
      process.env.STORAGE_SHADOW_READ_PORTFOLIO_HOLDINGS = 'false'
      process.env.STORAGE_SHADOW_WRITE_PORTFOLIO_HOLDINGS = 'false'
      const gcsReadWithVersionImpl = vi.fn().mockResolvedValue({
        body: Buffer.from('[{"code":"2330","qty":1}]'),
        generation: '7',
      })
      const gcsWriteIfGenerationImpl = vi.fn().mockResolvedValue({ generation: '8' })

      const current = await readPortfolioHoldingsWithVersion({ gcsReadWithVersionImpl })
      const result = await writePortfolioHoldingsIfVersion(
        [{ code: '2330', qty: 2 }],
        current.versionToken,
        { gcsWriteIfGenerationImpl }
      )

      expect(current).toEqual({
        payload: [{ code: '2330', qty: 1 }],
        versionToken: '7',
      })
      expect(gcsReadWithVersionImpl).toHaveBeenCalledWith('jcv-dev-private', LEGACY_HOLDINGS_KEY)
      expect(gcsWriteIfGenerationImpl).toHaveBeenCalledWith(
        'jcv-dev-private',
        LEGACY_HOLDINGS_KEY,
        expect.any(String),
        7,
        expect.objectContaining({ public: false })
      )
      expect(result.versionToken).toBe('8')
    } finally {
      process.chdir(originalCwd)
    }
  })

  it('detects holdings remote-authority misconfiguration from injected env', () => {
    expect(
      isHoldingsRemoteAuthorityMisconfigured({
        env: { NODE_ENV: 'test' },
      })
    ).toBe(false)
    expect(
      isHoldingsRemoteAuthorityMisconfigured({
        env: { NODE_ENV: 'test', STORAGE_PRIMARY_PORTFOLIO_HOLDINGS: 'vercel' },
      })
    ).toBe(true)
    expect(
      isHoldingsRemoteAuthorityMisconfigured({
        env: { NODE_ENV: 'test', STORAGE_PRIMARY_PORTFOLIO_HOLDINGS: 'gcs' },
      })
    ).toBe(false)
  })

  it('does not promote holdings/events remote fallback reads into local cache', async () => {
    const tempDir = await mkdtemp(path.join(os.tmpdir(), 'brain-portfolio-no-promote-'))
    const originalCwd = process.cwd()
    process.chdir(tempDir)
    vi.stubEnv('STORAGE_LOCAL_DATA_DIR', '')

    try {
      process.env.STORAGE_PRIMARY_PORTFOLIO_EVENTS = 'vercel'
      process.env.STORAGE_SHADOW_READ_PORTFOLIO_EVENTS = 'false'
      process.env.STORAGE_SHADOW_WRITE_PORTFOLIO_EVENTS = 'false'
      process.env.STORAGE_PRIMARY_PORTFOLIO_HOLDINGS = 'vercel'
      process.env.STORAGE_SHADOW_READ_PORTFOLIO_HOLDINGS = 'false'
      process.env.STORAGE_SHADOW_WRITE_PORTFOLIO_HOLDINGS = 'false'
      const getImpl = vi.fn(async (key) => ({
        stream: createJsonStream(
          key === LEGACY_EVENTS_KEY ? [{ id: 'event-remote' }] : [{ code: '2330', qty: 1 }]
        ),
      }))

      await expect(
        readBrainObject(LEGACY_EVENTS_KEY, { getImpl, token: 'blob-token' })
      ).resolves.toEqual([{ id: 'event-remote' }])
      await expect(
        readBrainObject(LEGACY_HOLDINGS_KEY, { getImpl, token: 'blob-token' })
      ).resolves.toEqual([{ code: '2330', qty: 1 }])

      await expect(stat(path.join(tempDir, 'data', LEGACY_EVENTS_KEY))).rejects.toMatchObject({
        code: 'ENOENT',
      })
      await expect(stat(path.join(tempDir, 'data', LEGACY_HOLDINGS_KEY))).rejects.toMatchObject({
        code: 'ENOENT',
      })
    } finally {
      process.chdir(originalCwd)
    }
  })

  it('rejects empty, partial, and seed fallback holdings writes unless explicitly confirmed', () => {
    const previousHoldings = [
      { code: '2308', qty: 1 },
      { code: '2330', qty: 1 },
      { code: '2454', qty: 1 },
      { code: '2317', qty: 1 },
    ]

    expect(() => validateHoldingsOverwrite([], { previousHoldings })).toThrow(/confirmOverwrite/)
    expect(() =>
      validateHoldingsOverwrite([{ code: '2308', qty: 1 }], { previousHoldings })
    ).toThrow(/drops from 4 to 1/)

    expect(() =>
      validateHoldingsOverwrite([{ code: '2308', qty: 1, __seedFallback: true }], {
        previousHoldings,
        confirmOverwrite: true,
      })
    ).toThrow(/seed fallback/)

    expect(
      validateHoldingsOverwrite([], {
        previousHoldings,
        confirmOverwrite: true,
      })
    ).toMatchObject({
      destructive: true,
      incomingCount: 0,
      previousCount: 4,
    })
  })

  it('writes a dated holdings backup and purges expired backups through the holdings store adapter', async () => {
    const now = new Date('2026-05-31T00:00:15+08:00')
    const store = {
      write: vi.fn().mockResolvedValue({ ok: true }),
      list: vi
        .fn()
        .mockResolvedValue([
          { key: 'holdings-backup/2026-01/2026-01-01-000000-me.json' },
          { key: 'holdings-backup/2026-05/2026-05-30-000000-me.json' },
        ]),
      delete: vi.fn().mockResolvedValue({ ok: true }),
    }

    const result = await backupHoldingsBeforeWrite({
      portfolioId: 'me',
      previousHoldings: [{ code: '2308', qty: 1 }],
      nextHoldings: [{ code: '2308', qty: 2 }],
      now,
      retentionDays: 90,
      store,
      logger: { warn: vi.fn() },
    })

    expect(result).toMatchObject({
      ok: true,
      key: buildHoldingsBackupKey({ portfolioId: 'me', now }),
    })
    expect(store.write).toHaveBeenCalledWith(
      'holdings-backup/2026-05/2026-05-31-000015.000-me.json',
      expect.objectContaining({
        type: 'holdings-prewrite-backup',
        previousHoldings: [{ code: '2308', qty: 1 }],
        nextHoldingsCount: 1,
      }),
      expect.any(Object)
    )
    expect(store.list).toHaveBeenCalledWith('holdings-backup/', expect.any(Object))
    expect(store.delete).toHaveBeenCalledWith(
      'holdings-backup/2026-01/2026-01-01-000000-me.json',
      expect.any(Object)
    )
    expect(store.delete).not.toHaveBeenCalledWith(
      'holdings-backup/2026-05/2026-05-30-000000-me.json',
      expect.any(Object)
    )
  })

  it('round-trips Taipei backup timestamps to the originating UTC epoch (new + legacy)', () => {
    const now = new Date('2026-05-31T00:00:15.234+08:00')
    const key = buildHoldingsBackupKey({ portfolioId: 'me', now })
    expect(key).toBe('holdings-backup/2026-05/2026-05-31-000015.234-me.json')
    expect(parseHoldingsBackupTime(key)).toBe(now.getTime())

    const seqKey = buildHoldingsBackupKey({ portfolioId: 'me', now, collisionSeq: 1 })
    expect(seqKey).toBe('holdings-backup/2026-05/2026-05-31-000015.234.01-me.json')
    expect(parseHoldingsBackupTime(seqKey)).toBe(now.getTime())

    // Legacy key without milliseconds still parses cleanly.
    expect(parseHoldingsBackupTime('holdings-backup/2026-05/2026-05-31-000015-me.json')).toBe(
      Math.floor(now.getTime() / 1000) * 1000
    )
  })

  it('backs up the exact prior persistent-state payload before overwrite', async () => {
    const store = {
      write: vi.fn().mockResolvedValue({
        remoteErrors: [],
        remoteResults: [{ backend: 'gcs' }],
      }),
      list: vi.fn().mockResolvedValue([]),
      delete: vi.fn().mockResolvedValue({ ok: true }),
    }
    const previousPayload = [{ id: 'event-old', title: '舊事件' }]
    const now = new Date('2026-05-31T00:00:15+08:00')

    const result = await backupPersistentStateBeforeWrite({
      sourceKey: LEGACY_EVENTS_KEY,
      previousPayload,
      now,
      store,
    })

    expect(result.ok).toBe(true)
    expect(store.write).toHaveBeenCalledWith(
      expect.stringMatching(
        /^persistent-state-backup\/events\/2026-05\/2026-05-31-000015-\d+-[a-zA-Z0-9_-]+\.json$/
      ),
      {
        version: 1,
        type: 'persistent-state-prewrite-backup',
        sourceKey: LEGACY_EVENTS_KEY,
        createdAt: now.toISOString(),
        retentionDays: DEFAULT_PERSISTENT_STATE_BACKUP_RETENTION_DAYS,
        previousPayload,
      },
      expect.any(Object)
    )
    expect(result.payload).not.toHaveProperty('nextPayload')
  })

  it('keeps 200-day-old holdings backups by default and still purges them when HOLDINGS_BACKUP_RETENTION_DAYS is 90', async () => {
    const oldBackupKey = 'holdings-backup/2026-06/2026-06-07-100000-me.json'
    const objects = new Map([[oldBackupKey, { type: 'holdings-prewrite-backup' }]])
    const store = {
      write: vi.fn(async (key, payload) => {
        objects.set(key, payload)
        return { ok: true }
      }),
      list: vi.fn(async (prefix = '') =>
        Array.from(objects.keys())
          .filter((key) => key.startsWith(prefix))
          .map((key) => ({ key }))
      ),
      delete: vi.fn(async (key) => {
        objects.delete(key)
        return { ok: true }
      }),
    }
    const logger = { warn: vi.fn() }
    delete process.env.HOLDINGS_BACKUP_RETENTION_DAYS

    const defaultResult = await backupHoldingsBeforeWrite({
      portfolioId: 'me',
      previousHoldings: [{ code: '2330', qty: 1 }],
      nextHoldings: [{ code: '2330', qty: 2 }],
      now: new Date('2026-12-24T22:10:00+08:00'),
      store,
      logger,
    })

    expect(defaultResult.ok).toBe(true)
    expect(store.delete).not.toHaveBeenCalled()
    expect(objects.has(oldBackupKey)).toBe(true)
    expect(DEFAULT_HOLDINGS_BACKUP_RETENTION_DAYS).toBe(3650)
    expect(DEFAULT_PERSISTENT_STATE_BACKUP_RETENTION_DAYS).toBe(3650)

    process.env.HOLDINGS_BACKUP_RETENTION_DAYS = '90'
    const envResult = await backupHoldingsBeforeWrite({
      portfolioId: 'me',
      previousHoldings: [{ code: '2330', qty: 2 }],
      nextHoldings: [{ code: '2330', qty: 3 }],
      now: new Date('2026-12-24T22:11:00+08:00'),
      store,
      logger,
    })

    expect(envResult.ok).toBe(true)
    expect(store.delete).toHaveBeenCalledWith(oldBackupKey, expect.any(Object))
    expect(objects.has(oldBackupKey)).toBe(false)
    expect(objects.has(defaultResult.key)).toBe(true)
    expect(objects.has(envResult.key)).toBe(true)
  })

  it('deletes zero holdings backups when HOLDINGS_BACKUP_RETENTION_DAYS is blank or whitespace, and still purges on explicit 0', async () => {
    const oldBackupKey = 'holdings-backup/2026-06/2026-06-07-100000-me.json'
    const objects = new Map([[oldBackupKey, { type: 'holdings-prewrite-backup' }]])
    const store = {
      write: vi.fn(async (key, payload) => {
        objects.set(key, payload)
        return { ok: true }
      }),
      list: vi.fn(async (prefix = '') =>
        Array.from(objects.keys())
          .filter((key) => key.startsWith(prefix))
          .map((key) => ({ key }))
      ),
      delete: vi.fn(async (key) => {
        objects.delete(key)
        return { ok: true }
      }),
    }
    const logger = { warn: vi.fn() }

    for (const raw of ['', '   ', 'abc', '-1']) {
      process.env.HOLDINGS_BACKUP_RETENTION_DAYS = raw
      const result = await backupHoldingsBeforeWrite({
        portfolioId: 'me',
        previousHoldings: [{ code: '9901', qty: 1 }],
        nextHoldings: [{ code: '9901', qty: 2 }],
        now: new Date('2026-12-24T22:10:00+08:00'),
        store,
        logger,
      })
      expect(result.ok).toBe(true)
      expect(store.delete).not.toHaveBeenCalled()
      expect(objects.has(oldBackupKey)).toBe(true)
    }

    process.env.HOLDINGS_BACKUP_RETENTION_DAYS = '0'
    const zeroResult = await backupHoldingsBeforeWrite({
      portfolioId: 'me',
      previousHoldings: [{ code: '9901', qty: 2 }],
      nextHoldings: [{ code: '9901', qty: 3 }],
      now: new Date('2026-12-24T22:11:00+08:00'),
      store,
      logger,
    })
    expect(zeroResult.ok).toBe(true)
    expect(store.delete).toHaveBeenCalledWith(oldBackupKey, expect.any(Object))
    expect(objects.has(oldBackupKey)).toBe(false)
  })

  it('deletes zero persistent-state backups when PERSISTENT_STATE_BACKUP_RETENTION_DAYS is blank', async () => {
    const oldTs = Date.parse('2026-06-07T02:00:00.000Z')
    const oldBackupKey = `persistent-state-backup/events/2026-06/2026-06-07-100000-${oldTs}-old.json`
    const objects = new Map([[oldBackupKey, { type: 'persistent-state-prewrite-backup' }]])
    const store = {
      write: vi.fn(async (key, payload) => {
        objects.set(key, payload)
        return { ok: true }
      }),
      list: vi.fn(async (prefix = '') =>
        Array.from(objects.keys())
          .filter((key) => key.startsWith(prefix))
          .map((key) => ({ key }))
      ),
      delete: vi.fn(async (key) => {
        objects.delete(key)
        return { ok: true }
      }),
    }
    const logger = { warn: vi.fn() }

    process.env.PERSISTENT_STATE_BACKUP_RETENTION_DAYS = ''
    const result = await backupPersistentStateBeforeWrite({
      sourceKey: LEGACY_EVENTS_KEY,
      previousPayload: [{ id: 'evt-1' }],
      now: new Date('2026-12-24T22:10:00+08:00'),
      store,
      logger,
    })

    expect(result.ok).toBe(true)
    expect(store.delete).not.toHaveBeenCalled()
    expect(objects.has(oldBackupKey)).toBe(true)
  })

  it('writes distinct non-overwriting holdings backup files when called twice in the same millisecond (local-only)', async () => {
    const tempDir = await mkdtemp(path.join(os.tmpdir(), 'brain-backup-collision-'))
    vi.stubEnv('PD_STORAGE_LOCAL_ONLY', '1')
    vi.stubEnv('STORAGE_LOCAL_DATA_DIR', tempDir)
    const now = new Date('2026-12-26T12:00:00.500+08:00')

    const first = await backupHoldingsBeforeWrite({
      portfolioId: 'me',
      previousHoldings: [{ code: '2330', qty: 1000, cost: 900 }],
      nextHoldings: [{ code: '2330', qty: 2000, cost: 950 }],
      now,
      logger: { warn: vi.fn() },
    })
    const second = await backupHoldingsBeforeWrite({
      portfolioId: 'me',
      previousHoldings: [{ code: '2330', qty: 2000, cost: 950 }],
      nextHoldings: [{ code: '2330', qty: 1000, cost: 950 }],
      now,
      logger: { warn: vi.fn() },
    })

    expect(first.ok).toBe(true)
    expect(second.ok).toBe(true)
    expect(first.key).not.toBe(second.key)
    expect(first.key.endsWith('-me.json')).toBe(true)
    expect(second.key.endsWith('-me.json')).toBe(true)

    const files = (await readdir(tempDir)).filter((name) => name.endsWith('-me.json'))
    expect(files).toHaveLength(2)
    const contents = await Promise.all(
      files.map(async (name) => JSON.parse(await readFile(path.join(tempDir, name), 'utf8')))
    )
    const qtys = contents.map((item) => item.previousHoldings[0].qty).sort((a, b) => a - b)
    expect(qtys).toEqual([1000, 2000])
  })

  it('M04: ignores empty previousHoldings backups, stops at newest non-empty backup, and fails closed on corrupt backup', async () => {
    const tempDir = await mkdtemp(path.join(os.tmpdir(), 'brain-backup-m04-'))
    vi.stubEnv('PD_STORAGE_LOCAL_ONLY', '1')
    vi.stubEnv('STORAGE_LOCAL_DATA_DIR', tempDir)
    try {
      // Only an empty previousHoldings backup -> NOT considered prior holdings.
      await backupHoldingsBeforeWrite({
        portfolioId: 'me',
        previousHoldings: [],
        nextHoldings: [{ code: '2330', qty: 1000, cost: 900 }],
        now: new Date('2026-12-26T10:00:00.000+08:00'),
        logger: { warn: vi.fn() },
      })
      expect(await hasHoldingsBackupForPortfolio('me')).toBe(false)

      // Add an older non-empty backup -> MUST return true.
      await backupHoldingsBeforeWrite({
        portfolioId: 'me',
        previousHoldings: [{ code: '2330', qty: 1000, cost: 900 }],
        nextHoldings: [{ code: '2330', qty: 2000, cost: 950 }],
        now: new Date('2026-12-25T10:00:00.000+08:00'),
        logger: { warn: vi.fn() },
      })
      expect(await hasHoldingsBackupForPortfolio('me')).toBe(true)

      // Replace with a corrupt/unreadable JSON backup -> fail closed (true).
      const corruptDir = await mkdtemp(path.join(os.tmpdir(), 'brain-backup-corrupt-'))
      vi.stubEnv('STORAGE_LOCAL_DATA_DIR', corruptDir)
      try {
        await writeFile(
          path.join(corruptDir, 'holdings-backup__2026-12__2026-12-26-120000.000-me.json'),
          '{not valid json',
          'utf8'
        )
        expect(await hasHoldingsBackupForPortfolio('me')).toBe(true)
      } finally {
        await rm(corruptDir, { recursive: true, force: true })
      }
    } finally {
      await rm(tempDir, { recursive: true, force: true })
    }
  })

  it('M04: first-save backup-ok / primary-write-fail still loads empty list and retries save cleanly, while vanished holdings with non-empty backup returns 503', async () => {
    const tempDir = await mkdtemp(path.join(os.tmpdir(), 'brain-first-save-m04-'))
    vi.stubEnv('PD_STORAGE_LOCAL_ONLY', '1')
    vi.stubEnv('STORAGE_LOCAL_DATA_DIR', tempDir)
    const createMockRes = () => ({
      statusCode: 200,
      payload: null,
      setHeader() {},
      status(code) {
        this.statusCode = code
        return this
      },
      json(body) {
        this.payload = body
        return this
      },
      end(body) {
        this.payload = body
        return this
      },
    })
    try {
      const { default: brainHandler } = await import('../../api/brain.js')
      // Step 1: simulate first save where pre-write backup succeeded (previousHoldings: [])
      // but primary holdings.json write failed.
      const firstBackup = await backupHoldingsBeforeWrite({
        portfolioId: 'me',
        previousHoldings: [],
        nextHoldings: [{ code: '2330', qty: 1000, cost: 900 }],
        now: new Date('2026-12-26T09:00:00.000+08:00'),
        logger: { warn: vi.fn() },
      })
      expect(firstBackup.ok).toBe(true)

      // Step 2: load-holdings returns 200 [] (not 503).
      const loadRes = createMockRes()
      await brainHandler(
        {
          method: 'POST',
          headers: { host: 'localhost:3002' },
          body: { action: 'load-holdings' },
          query: {},
        },
        loadRes
      )
      expect(loadRes.statusCode).toBe(200)
      expect(loadRes.payload).toEqual({ holdings: [], version: null, tradeReceipts: [] })

      // Step 3: retry save-holdings succeeds.
      const saveRes = createMockRes()
      await brainHandler(
        {
          method: 'POST',
          headers: { host: 'localhost:3002' },
          body: {
            action: 'save-holdings',
            expectedVersion: null,
            data: { holdings: [{ code: '2330', qty: 1000, cost: 900 }] },
          },
          query: {},
        },
        saveRes
      )
      expect(saveRes.statusCode).toBe(200)
      expect(saveRes.payload.ok).toBe(true)
      expect(saveRes.payload.version).toBeTruthy()

      // Step 4: non-empty backup exists while holdings.json vanished -> both read & write 503.
      await backupHoldingsBeforeWrite({
        portfolioId: 'me',
        previousHoldings: [{ code: '2330', qty: 1000, cost: 900 }],
        nextHoldings: [{ code: '2330', qty: 2000, cost: 950 }],
        now: new Date('2026-12-26T09:05:00.000+08:00'),
        logger: { warn: vi.fn() },
      })
      const entries = await readdir(tempDir)
      for (const name of entries) {
        if (name.endsWith('.json') && !name.startsWith('holdings-backup__')) {
          await rm(path.join(tempDir, name), { force: true })
        }
      }

      const vanishedLoadRes = createMockRes()
      await brainHandler(
        {
          method: 'POST',
          headers: { host: 'localhost:3002' },
          body: { action: 'load-holdings' },
          query: {},
        },
        vanishedLoadRes
      )
      expect(vanishedLoadRes.statusCode).toBe(503)

      const vanishedSaveRes = createMockRes()
      await brainHandler(
        {
          method: 'POST',
          headers: { host: 'localhost:3002' },
          body: {
            action: 'save-holdings',
            expectedVersion: null,
            data: { holdings: [{ code: '2330', qty: 1000, cost: 900 }] },
          },
          query: {},
        },
        vanishedSaveRes
      )
      expect(vanishedSaveRes.statusCode).toBe(503)
    } finally {
      await rm(tempDir, { recursive: true, force: true })
    }
  })
})
