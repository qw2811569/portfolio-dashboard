// @vitest-environment node
// Boundary doubles: HTTP body, cron lock, snapshot/marker writes and downstream
// closes/T86. Catalog, held cache, sector builder and cron control flow are real.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('../../api/_lib/cron-lock.js', async (importOriginal) => ({
  ...(await importOriginal()),
  withCronLock: async (_name, _options, fn) => fn(),
}))

import { fetchListedStocksCatalog, fetchValuationMetrics } from '../../api/_lib/twse-market-data.js'
import { _resetRetrySpacingForTest } from '../../api/_lib/retry-with-backoff.js'
import {
  deriveSectorFlowForRequest,
  _resetHeldCatalogCacheForTest,
} from '../../api/chips-overview.js'
import { buildSectorFlow } from '../../api/_lib/chips/sector-flow-builder.js'
import { resolveInstrumentIdentity } from '../../api/_lib/adapters/security-master.js'
import { handleCollectChips } from '../../api/cron/collect-chips.js'

const URL = 'https://openapi.twse.com.tw/v1/opendata/t187ap03_L'
const ROW = {
  公司代號: '2330',
  公司名稱: '台灣積體電路製造股份有限公司',
  公司簡稱: '台積電',
  出表日期: '1151007',
  產業別: '24',
  上市日期: '830905',
}
const SHAPE = {
  name: 'ShapeMismatchError',
  reason: 'shape-mismatch',
  code: 'shape_mismatch',
  url: URL,
}
const noWait = { maxAttempts: 1, minSpacingMs: 0 }
const reply = (payload) => ({ ok: true, status: 200, json: async () => payload })
const readCatalog = (fetchImpl, extra = {}) =>
  fetchListedStocksCatalog({ fetchImpl, retryOptions: noWait, ...extra })

beforeEach(() => {
  _resetRetrySpacingForTest()
  _resetHeldCatalogCacheForTest()
})
afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
  _resetHeldCatalogCacheForTest()
  _resetRetrySpacingForTest()
})

describe('catalog producer raw schema', () => {
  it('catalog-normal: extra keys, leading zero/long codes, whitespace and leap dates survive', async () => {
    const rows = await readCatalog(
      vi.fn(async () =>
        reply([
          { ...ROW, 公司代號: ' 006208 ', 公司簡稱: ' 示例 ', 出表日期: '1130229', extra: true },
          { ...ROW, 公司代號: '12345A' },
        ])
      )
    )
    expect(rows).toEqual([
      {
        code: '006208',
        name: ROW.公司名稱,
        shortName: '示例',
        date: '2024-02-29',
        industryCode: '24',
        listedAt: '1994-09-05',
      },
      {
        code: '12345A',
        name: ROW.公司名稱,
        shortName: '台積電',
        date: '2026-10-07',
        industryCode: '24',
        listedAt: '1994-09-05',
      },
    ])
  })

  it('catalog-empty: bare [] remains legal without a ledger entry', async () => {
    const silentDropRecorder = vi.fn()
    await expect(
      readCatalog(
        vi.fn(async () => reply([])),
        { silentDropRecorder }
      )
    ).resolves.toEqual([])
    expect(silentDropRecorder).not.toHaveBeenCalled()
  })

  it.each([
    null,
    undefined,
    {},
    { data: [] },
    { data: [ROW] },
    { stat: 'OK', data: [] },
    true,
    '[]',
    0,
  ])('catalog-envelope: %j rejects once with endpoint ledger', async (payload) => {
    const silentDropRecorder = vi.fn()
    const fetchImpl = vi.fn(async () => reply(payload))
    await expect(readCatalog(fetchImpl, { silentDropRecorder })).rejects.toMatchObject(SHAPE)
    expect(fetchImpl).toHaveBeenCalledOnce()
    expect(silentDropRecorder).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({
        source: 'twse',
        reason: 'shape-mismatch',
        dataset: 'twse-listed-stocks-catalog',
        endpoint: URL,
        attempts: 1,
        error: expect.objectContaining({ ...SHAPE, silentDropLogged: true }),
      }),
      { quiet: true }
    )
  })

  it('catalog-json: SyntaxError stays typed even with strictShape:false supplied', async () => {
    const cause = new SyntaxError('bad JSON')
    const silentDropRecorder = vi.fn()
    const fetchImpl = vi.fn(async () => ({
      ...reply(null),
      json: async () => {
        throw cause
      },
    }))
    await expect(
      readCatalog(fetchImpl, { strictShape: false, silentDropRecorder })
    ).rejects.toMatchObject({ ...SHAPE, cause })
    expect(silentDropRecorder).toHaveBeenCalledOnce()
  })

  const fields = Object.keys(ROW)
  const invalidRows = [
    ['null row', null],
    ['tuple row', Object.values(ROW)],
    ['primitive row', true],
    ...fields.map((key) => {
      const row = { ...ROW }
      delete row[key]
      return [`missing ${key}`, row]
    }),
    ...fields.flatMap((key) =>
      [null, true, 0, [], [1500], {}, new Date('2026-10-07T00:00:00Z')].map((value) => [
        `${key}=${JSON.stringify(value)}`,
        { ...ROW, [key]: value },
      ])
    ),
    ...['公司代號', '產業別'].flatMap((key) =>
      [' ', ''].map((value) => [`${key}=${JSON.stringify(value)}`, { ...ROW, [key]: value }])
    ),
    ['bad identity', { ...ROW, 公司代號: '[2330]' }],
  ]
  it.each(invalidRows)(
    'catalog-row: %s fails the whole batch before coercion',
    async (_name, row) => {
      const silentDropRecorder = vi.fn()
      await expect(
        readCatalog(
          vi.fn(async () => reply([ROW, row])),
          { silentDropRecorder }
        )
      ).rejects.toMatchObject(SHAPE)
      expect(silentDropRecorder).toHaveBeenCalledOnce()
    }
  )

  it('catalog-industry-unknown: nonnumeric codes remain usable for held-sector matching', async () => {
    const rows = await readCatalog(vi.fn(async () => reply([{ ...ROW, 產業別: 'semiconductor' }])))
    expect(rows[0].industryCode).toBe('semiconductor')
    const flow = { ...marketFlow, rows: [{ sectorCode: 'semiconductor', amt: 10 }] }
    const overlay = await deriveSectorFlowForRequest(
      flow,
      heldOptions(async () => rows)
    )
    expect(overlay.rows[0].held).toBe(true)
  })

  it('catalog-listing-empty: one empty listing date preserves the whole batch and held overlay', async () => {
    const payload = [ROW, { ...ROW, 公司代號: '2317', 上市日期: '' }]
    const silentDropRecorder = vi.fn()
    const rows = await readCatalog(
      vi.fn(async () => reply(payload)),
      { silentDropRecorder }
    )
    expect(rows).toHaveLength(2)
    expect(rows[1]).toMatchObject({ code: '2317', listedAt: null })
    expect(silentDropRecorder).not.toHaveBeenCalled()
    const overlay = await deriveSectorFlowForRequest(
      marketFlow,
      heldOptions(() => readCatalog(vi.fn(async () => reply(payload))))
    )
    expect(overlay.rows[0].held).toBe(true)
  })

  it.each([
    ['公司名稱', ''],
    ['公司簡稱', ' '],
    ['出表日期', ''],
    ['出表日期', 'yesterday'],
    ['出表日期', '1150229'],
    ['上市日期', ''],
    ['上市日期', '830931'],
  ])(
    'catalog-metadata: %s=%j preserves identity but changes the source hash',
    async (key, value) => {
      const fetchRows = (row) => readCatalog(vi.fn(async () => reply([row])))
      const sources = {
        stockInfoRows: [
          { stock_id: '2330', type: 'twse', industry_category: '半導體業', date: '2026-10-07' },
        ],
        warrantRows: [],
      }
      const original = resolveInstrumentIdentity('2330', {
        ...sources,
        twseCatalogRows: await fetchRows(ROW),
      })
      const changed = resolveInstrumentIdentity('2330', {
        ...sources,
        twseCatalogRows: await fetchRows({ ...ROW, [key]: value }),
      })
      expect(original.status).toBe('certified')
      expect(changed.status).toBe('certified')
      expect(changed.identity.sourceRecordHash).not.toBe(original.identity.sourceRecordHash)
      expect({ ...changed.identity, sourceRecordHash: null }).toEqual({
        ...original.identity,
        sourceRecordHash: null,
      })
    }
  )

  it('catalog-all-bad: renamed code in every row cannot be filtered into []', async () => {
    const { 公司代號: code, ...withoutCode } = ROW
    const payload = [
      { ...withoutCode, Code: code },
      { ...withoutCode, Code: '2454' },
    ]
    await expect(readCatalog(vi.fn(async () => reply(payload)))).rejects.toMatchObject(SHAPE)
  })

  it.each(['ECONNRESET', 'AbortError'])(
    'catalog-transport: caller body %s preserves original error and ledger class',
    async (kind) => {
      const error = Object.assign(
        new Error('body transport'),
        kind === 'AbortError' ? { name: kind } : { code: kind }
      )
      const controller = new AbortController()
      // Caller cancellation propagates its own reason, not the attempt timeout.
      if (kind === 'AbortError') controller.abort(error)
      const fetchImpl = vi.fn(async () => ({
        ...reply(null),
        json: async () => {
          throw error
        },
      }))
      const silentDropRecorder = vi.fn()
      await expect(
        readCatalog(fetchImpl, { signal: controller.signal, silentDropRecorder })
      ).rejects.toBe(error)
      expect(silentDropRecorder).toHaveBeenCalledOnce()
      expect(silentDropRecorder.mock.calls[0][0].reason).not.toBe('shape-mismatch')
    }
  )

  it('catalog-recorder: a failing ledger cannot replace the typed error', async () => {
    await expect(
      readCatalog(
        vi.fn(async () => reply([{}])),
        {
          silentDropRecorder: vi.fn(async () => {
            throw new Error('ledger offline')
          }),
        }
      )
    ).rejects.toMatchObject(SHAPE)
  })

  it('catalog-sibling-policy: valuation follows its strict contract and preserves empty', async () => {
    for (const payload of [{ data: [] }, {}]) {
      await expect(
        fetchValuationMetrics('2026-10-07', {
          fetchImpl: async () => reply(payload),
          retryOptions: noWait,
        })
      ).rejects.toMatchObject({ reason: 'shape-mismatch' })
    }
    await expect(
      fetchValuationMetrics('2026-10-07', {
        fetchImpl: async () => reply([]),
        retryOptions: noWait,
      })
    ).resolves.toEqual([])
  })
})

const marketFlow = {
  version: 1,
  rows: [{ sectorCode: '24', sector: '半導體業', amt: 10, held: true }],
  heldHero: { inflow: 1, total: 1 },
}
const heldOptions = (fetchCatalog) => ({
  codes: ['2330'],
  holdings: [{ code: '2330' }],
  fetchCatalog,
})

describe('catalog real held-cache consumer', () => {
  it.each([
    ['empty', []],
    ['malformed', {}],
    ['all-bad', [{ ...ROW, 公司代號: '' }]],
    ['mixed', [ROW, { ...ROW, 公司代號: '' }]],
    ['invalid-json', 'INVALID_JSON'],
  ])(
    'catalog-held-retry: %s is not memoized and next real producer call repairs overlay',
    async (_name, payload) => {
      const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
      const failedReply =
        payload === 'INVALID_JSON'
          ? {
              ...reply(null),
              json: async () => {
                throw new SyntaxError('bad JSON')
              },
            }
          : reply(payload)
      const fetchImpl = vi
        .fn()
        .mockResolvedValueOnce(failedReply)
        .mockResolvedValue(reply([ROW]))
      const fetchCatalog = () => readCatalog(fetchImpl)
      const first = await deriveSectorFlowForRequest(marketFlow, heldOptions(fetchCatalog))
      expect(first).not.toHaveProperty('heldHero')
      expect(first.rows[0]).not.toHaveProperty('held')
      expect(warn).toHaveBeenCalledOnce()
      const second = await deriveSectorFlowForRequest(marketFlow, heldOptions(fetchCatalog))
      expect(second.rows[0].held).toBe(true)
      const third = await deriveSectorFlowForRequest(marketFlow, heldOptions(fetchCatalog))
      expect(third.rows[0].held).toBe(true)
      expect(fetchImpl).toHaveBeenCalledTimes(2)
    }
  )

  it('catalog-held-flight: failed shared fetch releases in-flight and allows refetch', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    let release
    const waiting = new Promise((resolve) => {
      release = resolve
    })
    const fetchImpl = vi
      .fn()
      .mockReturnValueOnce(waiting)
      .mockResolvedValue(reply([ROW]))
    const opts = heldOptions(() => readCatalog(fetchImpl))
    const a = deriveSectorFlowForRequest(marketFlow, opts)
    const b = deriveSectorFlowForRequest(marketFlow, opts)
    release(reply([]))
    const results = await Promise.all([a, b])
    expect(results.every((r) => !Object.hasOwn(r, 'heldHero'))).toBe(true)
    expect(fetchImpl).toHaveBeenCalledOnce()
    expect((await deriveSectorFlowForRequest(marketFlow, opts)).rows[0].held).toBe(true)
    expect(fetchImpl).toHaveBeenCalledTimes(2)
  })
})

describe('catalog real cron → real sector builder', () => {
  it.each([
    ['empty', []],
    ['malformed', {}],
    ['all-bad', [{ ...ROW, 公司代號: '' }]],
  ])(
    'catalog-cron-no-patch: %s preserves prior sectorFlow and core marker',
    async (_name, payload) => {
      const originalSecret = process.env.CRON_SECRET
      process.env.CRON_SECRET = 'catalog-witness-secret'
      const fetchImpl = vi.fn(async (url) => {
        expect(String(url)).toBe(URL)
        return reply(payload)
      })
      vi.stubGlobal('fetch', fetchImpl)
      const fetchCloses = vi.fn(async () => new Map())
      const fetchT86 = vi.fn(async () => [])
      const previous = { version: 1, rows: [{ sectorCode: '24', amt: 99 }] }
      let persisted = previous
      const patchSnapshot = vi.fn(async (_date, patch) => {
        if (patch.sectorFlow) persisted = patch.sectorFlow
      })
      const markCronSuccessImpl = vi.fn(async () => {})
      const writeSnapshot = vi.fn(async () => {})
      let body
      const res = {
        setHeader() {},
        status: vi.fn().mockReturnThis(),
        json: (value) => {
          body = value
        },
        end() {},
      }
      try {
        await handleCollectChips(
          { method: 'POST', headers: { authorization: 'Bearer catalog-witness-secret' } },
          res,
          {
            logger: { info() {}, warn() {}, error() {} },
            loadTrackedStocks: async () => ({
              trackedStocks: [{ code: '2330', name: '台積電' }],
              records: [],
              source: 'test',
            }),
            buildRecord: async (code) => ({
              code,
              inst: 1000,
              big: 1,
              margin: -2,
              status: 'ok',
              sources: { institutional: 'ok', margin: 'ok', tdcc: 'ok' },
            }),
            writeSnapshot,
            pruneSnapshots: async () => ({ deleted: [] }),
            markCronSuccessImpl,
            // Only downstream I/O is replaced; the builder executes its real
            // catalog await and real compute path if a mutation removes the guard.
            buildSectorFlow: (options) => buildSectorFlow({ ...options, fetchCloses, fetchT86 }),
            patchSnapshot,
            date: '2026-06-12',
            startDate: '2026-06-01',
            endDate: '2026-06-12',
          }
        )
      } finally {
        if (originalSecret === undefined) delete process.env.CRON_SECRET
        else process.env.CRON_SECRET = originalSecret
      }
      expect(res.status).toHaveBeenCalledWith(200)
      expect(body.sectorFlowError).toBe(_name === 'empty' ? 'catalog-empty' : 'shape-mismatch')
      expect(fetchImpl).toHaveBeenCalledOnce()
      expect(fetchCloses).not.toHaveBeenCalled()
      expect(fetchT86).not.toHaveBeenCalled()
      expect(patchSnapshot).toHaveBeenCalledOnce()
      expect(patchSnapshot.mock.calls[0][1]).toEqual({
        sectorFlowSource: expect.objectContaining({ status: 'failed', failedStage: 'catalog' }),
      })
      expect(persisted).toBe(previous)
      expect(writeSnapshot).toHaveBeenCalledOnce()
      expect(markCronSuccessImpl).toHaveBeenCalledOnce()
    }
  )
})
