// @ts-check
// @vitest-environment node

import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const START = [{ code: '2330', name: '台積電', qty: 2000, cost: 900, price: 980 }]
const AFTER_SELL = [{ code: '2330', name: '台積電', qty: 1500, cost: 900, price: 980 }]

let tempDir
let brainHandler
let signAuthClaim
let brainStore

function createMockRes() {
  return {
    statusCode: 200,
    payload: null,
    headers: {},
    setHeader(key, value) {
      this.headers[key] = value
    },
    status(code) {
      this.statusCode = code
      return this
    },
    json(payload) {
      this.payload = payload
      return payload
    },
    end(payload) {
      this.payload = payload
    },
  }
}

async function callBrain(body) {
  const res = createMockRes()
  const token = signAuthClaim(
    { userId: 'xiaokui', role: 'user' },
    { secret: process.env.PORTFOLIO_AUTH_SECRET }
  )
  await brainHandler(
    {
      method: 'POST',
      query: {},
      headers: {
        cookie: `pf_auth_claim=${encodeURIComponent(token)}`,
        host: 'localhost',
        'content-type': 'application/json',
      },
      body,
    },
    res
  )
  return res
}

describe('api/brain holdings trade receipts', () => {
  beforeEach(async () => {
    vi.resetModules()
    tempDir = await mkdtemp(path.join(os.tmpdir(), 'pd91-receipts-'))
    vi.stubEnv('STORAGE_LOCAL_DATA_DIR', tempDir)
    vi.stubEnv('PD_STORAGE_LOCAL_ONLY', '1')
    vi.stubEnv('PORTFOLIO_AUTH_SECRET', 'test-only')
    vi.stubEnv('NODE_ENV', 'production')
    brainHandler = (await import('../../api/brain.js')).default
    signAuthClaim = (await import('../../api/_lib/portfolio-policy.js')).signAuthClaim
    brainStore = await import('../../api/_lib/brain-store.js')
  })

  afterEach(async () => {
    vi.restoreAllMocks()
    vi.unstubAllEnvs()
    if (tempDir) {
      await rm(tempDir, { recursive: true, force: true })
      tempDir = null
    }
  })

  it('appends a receipt on save-holdings with tradeBatches and returns it on load-holdings', async () => {
    const seed = await callBrain({ action: 'save-holdings', data: START, expectedVersion: null })
    expect(seed.statusCode).toBe(200)

    const emptyLoad = await callBrain({ action: 'load-holdings' })
    expect(emptyLoad.statusCode).toBe(200)
    expect(emptyLoad.payload.tradeReceipts).toEqual([])

    const saved = await callBrain({
      action: 'save-holdings',
      data: AFTER_SELL,
      expectedVersion: seed.payload.version,
      tradeBatches: ['2026-12-30T02:00:00.000Z'],
    })
    expect(saved.statusCode).toBe(200)
    expect(saved.payload.ok).toBe(true)

    const loaded = await callBrain({ action: 'load-holdings' })
    expect(loaded.statusCode).toBe(200)
    expect(loaded.payload.holdings).toEqual(AFTER_SELL)
    expect(loaded.payload.version).toBe(saved.payload.version)
    expect(loaded.payload.tradeReceipts).toHaveLength(1)
    expect(loaded.payload.tradeReceipts[0]).toMatchObject({
      batches: ['2026-12-30T02:00:00.000Z'],
      version: saved.payload.version,
    })
    expect(typeof loaded.payload.tradeReceipts[0].savedAt).toBe('string')
  })

  it('does not write a receipt file when tradeBatches is omitted', async () => {
    const seed = await callBrain({ action: 'save-holdings', data: START, expectedVersion: null })
    expect(seed.statusCode).toBe(200)

    await expect(
      readFile(path.join(tempDir, 'holdings-trade-receipts.json'), 'utf8')
    ).rejects.toMatchObject({ code: 'ENOENT' })

    const loaded = await callBrain({ action: 'load-holdings' })
    expect(loaded.statusCode).toBe(200)
    expect(loaded.payload.tradeReceipts).toEqual([])
  })

  it('ignores malformed tradeBatches without failing save-holdings', async () => {
    const seed = await callBrain({ action: 'save-holdings', data: START, expectedVersion: null })
    let expectedVersion = seed.payload.version
    const badInputs = [
      '2026-12-30T02:00:00.000Z',
      { batches: ['2026-12-30T02:00:00.000Z'] },
      [],
      [''],
      ['   '],
      [123],
      ['2026-12-30T02:00:00.000Z', 123],
      ['x'.repeat(41)],
      Array.from({ length: 201 }, (_, i) => `2026-12-30T02:${String(i).padStart(3, '0')}:00Z`),
    ]

    for (let i = 0; i < badInputs.length; i += 1) {
      const rows = [{ ...START[0], qty: 2000 - i }]
      const res = await callBrain({
        action: 'save-holdings',
        data: rows,
        expectedVersion,
        tradeBatches: badInputs[i],
      })
      expect(res.statusCode).toBe(200)
      expectedVersion = res.payload.version
    }

    const loaded = await callBrain({ action: 'load-holdings' })
    expect(loaded.statusCode).toBe(200)
    expect(loaded.payload.tradeReceipts).toEqual([])
  })

  it('keeps only the newest 500 receipt entries in chronological order', async () => {
    const seed = await callBrain({ action: 'save-holdings', data: START, expectedVersion: null })
    const prefill = Array.from({ length: 500 }, (_, i) => ({
      batches: [`batch-${String(i).padStart(4, '0')}`],
      version: `pre-${i}`,
      savedAt: '2026-12-30T01:00:00.000Z',
    }))
    await writeFile(
      path.join(tempDir, 'holdings-trade-receipts.json'),
      JSON.stringify({ schemaVersion: 1, entries: prefill }),
      'utf8'
    )

    const saved = await callBrain({
      action: 'save-holdings',
      data: AFTER_SELL,
      expectedVersion: seed.payload.version,
      tradeBatches: ['batch-0500'],
    })
    expect(saved.statusCode).toBe(200)

    const loaded = await callBrain({ action: 'load-holdings' })
    expect(loaded.statusCode).toBe(200)
    expect(loaded.payload.tradeReceipts).toHaveLength(500)
    expect(loaded.payload.tradeReceipts[0].batches).toEqual(['batch-0001'])
    expect(loaded.payload.tradeReceipts[499].batches).toEqual(['batch-0500'])
  })

  it('returns tradeReceipts: null on corrupt receipt file without altering holdings or version', async () => {
    const seed = await callBrain({ action: 'save-holdings', data: START, expectedVersion: null })
    expect(seed.statusCode).toBe(200)

    await writeFile(path.join(tempDir, 'holdings-trade-receipts.json'), '{not-valid-json', 'utf8')

    const loaded = await callBrain({ action: 'load-holdings' })
    expect(loaded.statusCode).toBe(200)
    expect(loaded.payload.holdings).toEqual(START)
    expect(loaded.payload.version).toBe(seed.payload.version)
    expect(loaded.payload.tradeReceipts).toBeNull()
    expect(loaded.payload.degraded).toBeUndefined()
    expect(loaded.payload.storage).toBeUndefined()
  })

  it('returns 200 and logs warning without stock code or qty when receipt write fails', async () => {
    const seed = await callBrain({ action: 'save-holdings', data: START, expectedVersion: null })
    expect(seed.statusCode).toBe(200)

    // Replace the receipt file target with a directory so atomic rename fails.
    await mkdir(path.join(tempDir, 'holdings-trade-receipts.json'))
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {})

    const saved = await callBrain({
      action: 'save-holdings',
      data: AFTER_SELL,
      expectedVersion: seed.payload.version,
      tradeBatches: ['2026-12-30T02:00:00.000Z'],
    })
    expect(saved.statusCode).toBe(200)
    expect(saved.payload.ok).toBe(true)
    expect(warnSpy).toHaveBeenCalled()
    const loggedText = warnSpy.mock.calls.flat().map(String).join(' ')
    expect(loggedText).not.toContain('2330')
    expect(loggedText).not.toContain('1500')
    expect(loggedText).not.toContain('台積電')

    const loaded = await callBrain({ action: 'load-holdings' })
    expect(loaded.statusCode).toBe(200)
    expect(loaded.payload.holdings).toEqual(AFTER_SELL)
    expect(loaded.payload.version).toBe(saved.payload.version)
    expect(loaded.payload.tradeReceipts).toBeNull()
  })

  it('retries receipt CAS conflict up to 3 attempts and gives up cleanly after 3 conflicts', async () => {
    let attempts = 0
    const mockStore = {
      readWithVersion: vi.fn(async () => ({
        payload: { schemaVersion: 1, entries: [] },
        versionToken: `v${attempts}`,
      })),
      writeIfVersion: vi.fn(async () => {
        attempts += 1
        if (attempts < 3) {
          const err = new Error('conflict')
          err.code = 'VERSION_CONFLICT'
          throw err
        }
        return { versionToken: 'v3' }
      }),
    }

    const okResult = await brainStore.appendHoldingsTradeReceipt({
      batches: ['2026-12-30T02:00:00.000Z'],
      version: 'h2',
      savedAt: '2026-12-30T02:00:01.000Z',
      store: mockStore,
    })
    expect(okResult).toMatchObject({ ok: true })
    expect(attempts).toBe(3)

    let failAttempts = 0
    const alwaysConflictStore = {
      readWithVersion: vi.fn(async () => ({
        payload: { schemaVersion: 1, entries: [] },
        versionToken: `v${failAttempts}`,
      })),
      writeIfVersion: vi.fn(async () => {
        failAttempts += 1
        const err = new Error('conflict')
        err.code = 'VERSION_CONFLICT'
        throw err
      }),
    }

    await expect(
      brainStore.appendHoldingsTradeReceipt({
        batches: ['2026-12-30T02:01:00.000Z'],
        version: 'h3',
        savedAt: '2026-12-30T02:01:01.000Z',
        store: alwaysConflictStore,
      })
    ).rejects.toMatchObject({ code: 'VERSION_CONFLICT' })
    expect(failAttempts).toBe(3)
  })

  it('Fix-4 m2: rejects structurally invalid receipt files on read and refuses to overwrite them on write', async () => {
    const seed = await callBrain({ action: 'save-holdings', data: START, expectedVersion: null })
    expect(seed.statusCode).toBe(200)
    const receiptPath = path.join(tempDir, 'holdings-trade-receipts.json')

    const badPayloads = [
      { schemaVersion: 2, entries: [] },
      { schemaVersion: 1, entries: [{ batches: ['b1'] }] },
      { schemaVersion: 1, entries: [{ batches: ['b1'], version: 'v1' }] },
      {
        schemaVersion: 1,
        entries: [{ batches: ['b1'], version: 'v1', savedAt: 'not-a-date' }],
      },
      {
        schemaVersion: 1,
        entries: [{ batches: [], version: 'v1', savedAt: '2026-12-30T02:00:00.000Z' }],
      },
      {
        schemaVersion: 1,
        entries: [{ batches: ['b1', 123], version: 'v1', savedAt: '2026-12-30T02:00:00.000Z' }],
      },
    ]

    for (const bad of badPayloads) {
      await writeFile(receiptPath, JSON.stringify(bad), 'utf8')
      const loaded = await callBrain({ action: 'load-holdings' })
      expect(loaded.statusCode).toBe(200)
      expect(loaded.payload.holdings).toEqual(START)
      expect(loaded.payload.version).toBe(seed.payload.version)
      expect(loaded.payload.tradeReceipts).toBeNull()
    }

    const corruptRaw = JSON.stringify({ schemaVersion: 1, entries: [{ batches: ['b1'] }] })
    await writeFile(receiptPath, corruptRaw, 'utf8')
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const saved = await callBrain({
      action: 'save-holdings',
      data: AFTER_SELL,
      expectedVersion: seed.payload.version,
      tradeBatches: ['2026-12-30T02:00:00.000Z'],
    })
    expect(saved.statusCode).toBe(200)
    expect(warnSpy).toHaveBeenCalled()
    const logged = warnSpy.mock.calls.flat().map(String).join(' ')
    expect(logged).not.toContain('2330')
    expect(logged).not.toContain('1500')
    expect(await readFile(receiptPath, 'utf8')).toBe(corruptRaw)
  })
})
