// @ts-check
import { describe, expect, it, vi } from 'vitest'

import {
  aggregateByStock,
  compareLargeHolderMetas,
  currentWeekIso,
  fetchTdccSnapshot,
  getTdccSnapshotCached,
  parseTdccCsv,
  toFinMindHoldingRows,
} from '../../../src/lib/dataAdapters/tdccLargeHolderAdapter.js'

const BOM = '\ufeff'

function responseText(text, { ok = true, status = 200 } = {}) {
  return {
    ok,
    status,
    text: async () => text,
  }
}

describe('tdccLargeHolderAdapter parser', () => {
  it('strips BOM, parses Chinese headers, trims stock ids, and normalizes dates', () => {
    const rows = parseTdccCsv(
      `${BOM}資料日期,證券代號,持股分級,人數,股數,占集保庫存數比例%\r\n` +
        '20260605,2330  ,15,1499,22151774520,61.68\r\n'
    )

    expect(rows).toEqual([
      {
        asOf: '2026-06-05',
        stockId: '2330',
        level: 15,
        people: 1499,
        shares: 22151774520,
        pctOfDeposit: 61.68,
      },
    ])
  })

  it('treats level 15 as large holder and excludes level 16 adjustment and 17 total', () => {
    const rows = parseTdccCsv(
      [
        '資料日期,證券代號,持股分級,人數,股數,占集保庫存數比例%',
        '20260605,3231,14,100,100000,2.1',
        '20260605,3231,15,80,900000,61.68',
        '20260605,3231,16,1,1,9.99',
        '20260605,3231,17,181,1000001,100',
      ].join('\n')
    )

    const [stock] = aggregateByStock(rows)
    expect(stock).toMatchObject({
      asOf: '2026-06-05',
      stockId: '3231',
      largeHolderPct: 61.68,
    })
    expect(stock.levelBreakdown.map((row) => row.level)).toEqual([14, 15])
  })

  it('treats only level === 15 as large holder, not future >=15 levels', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const rows = [
      { stockId: '2330', asOf: '2026-06-05', level: 14, people: 1, shares: 100, pctOfDeposit: 5 },
      {
        stockId: '2330',
        asOf: '2026-06-05',
        level: 15,
        people: 1,
        shares: 100,
        pctOfDeposit: 61.68,
      },
      { stockId: '2330', asOf: '2026-06-05', level: 18, people: 1, shares: 100, pctOfDeposit: 10 },
    ]

    try {
      const [stock] = aggregateByStock(rows)
      expect(stock.largeHolderPct).toBe(61.68)
      expect(stock.levelBreakdown.map((row) => row.level)).toEqual([14, 15, 18])
      expect(warn).toHaveBeenCalledWith(
        '[tdcc-large-holder] unknown TDCC level 18 for 2330/2026-06-05'
      )
    } finally {
      warn.mockRestore()
    }
  })

  it('normalizes TDCC aggregated rows to FinMind holdingDistribution row shape', () => {
    const [stock] = aggregateByStock(
      parseTdccCsv(
        [
          '資料日期,證券代號,持股分級,人數,股數,占集保庫存數比例%',
          '20260605,2330,15,1499,22151774520,61.68',
        ].join('\n')
      )
    )

    expect(toFinMindHoldingRows([stock])).toEqual([
      {
        date: '2026-06-05',
        stock_id: '2330',
        HoldingSharesLevel: 15,
        people: 1499,
        percent: 61.68,
        largeHolderPct: 61.68,
        unit: 22151774520,
        source: 'tdcc',
      },
    ])
  })
})

describe('tdccLargeHolderAdapter fetch/cache', () => {
  it('fetches live snapshot text via injected fetch and parses rows', async () => {
    const fetchImpl = vi.fn(async () =>
      responseText(
        [
          `${BOM}資料日期,證券代號,持股分級,人數,股數,占集保庫存數比例%`,
          '20260605,2330,15,1499,22151774520,61.68',
        ].join('\n')
      )
    )

    const rows = await fetchTdccSnapshot({ fetchImpl })
    expect(fetchImpl).toHaveBeenCalledTimes(1)
    expect(rows).toHaveLength(1)
    expect(rows[0].stockId).toBe('2330')
  })

  it('uses a 24h cache TTL and refreshes same-week stale snapshots', async () => {
    let cache = null
    const readCache = vi.fn(async () => cache)
    const writeCache = vi.fn(async (next) => {
      cache = next
      return { ok: true }
    })
    const fetchSnapshot = vi
      .fn()
      .mockResolvedValueOnce([
        {
          asOf: '2026-06-05',
          stockId: '2330',
          level: 15,
          people: 1,
          shares: 1000,
          pctOfDeposit: 61.68,
        },
      ])
      .mockResolvedValueOnce([
        {
          asOf: '2026-06-12',
          stockId: '2330',
          level: 15,
          people: 1,
          shares: 1000,
          pctOfDeposit: 62,
        },
      ])
      .mockResolvedValueOnce([
        {
          asOf: '2026-06-19',
          stockId: '2330',
          level: 15,
          people: 1,
          shares: 1000,
          pctOfDeposit: 63,
        },
      ])

    await expect(
      getTdccSnapshotCached({
        now: new Date('2026-06-08T06:00:00+08:00'),
        readCache,
        writeCache,
        fetchSnapshot,
      })
    ).resolves.toHaveLength(1)
    await getTdccSnapshotCached({
      now: new Date('2026-06-08T18:00:00+08:00'),
      readCache,
      writeCache,
      fetchSnapshot,
    })
    expect(fetchSnapshot).toHaveBeenCalledTimes(1)

    await getTdccSnapshotCached({
      now: new Date('2026-06-13T06:00:01+08:00'),
      readCache,
      writeCache,
      fetchSnapshot,
    })
    expect(fetchSnapshot).toHaveBeenCalledTimes(2)

    await getTdccSnapshotCached({
      now: new Date('2026-06-15T00:00:00+08:00'),
      readCache,
      writeCache,
      fetchSnapshot,
    })
    expect(fetchSnapshot).toHaveBeenCalledTimes(3)
    expect(cache.lastFetchWeekIso).toBe(currentWeekIso(new Date('2026-06-15T00:00:00+08:00')))
    expect(cache.snapshots).toHaveLength(3)
  })

  it('revalidates stale cache and returns stale rows when TDCC refresh fails', async () => {
    const cachedRows = [
      {
        asOf: '2026-06-05',
        stockId: '2330',
        level: 15,
        people: 1,
        shares: 1000,
        pctOfDeposit: 61.68,
      },
    ]
    const readCache = vi.fn(async () => ({
      schemaVersion: 1,
      updatedAt: '2026-06-08T00:00:00.000Z',
      lastFetchWeekIso: currentWeekIso(new Date('2026-06-08T08:00:00+08:00')),
      snapshots: [
        {
          weekIso: currentWeekIso(new Date('2026-06-05T00:00:00+08:00')),
          asOf: '2026-06-05',
          fetchedAt: '2026-06-08T00:00:00.000Z',
          rows: cachedRows,
        },
      ],
    }))
    const logger = { warn: vi.fn() }
    const fetchSnapshot = vi.fn(async () => {
      throw new Error('TDCC unavailable')
    })

    await expect(
      getTdccSnapshotCached({
        now: new Date('2026-06-13T00:00:01.000Z'),
        readCache,
        writeCache: vi.fn(),
        fetchSnapshot,
        logger,
      })
    ).resolves.toBe(cachedRows)
    expect(fetchSnapshot).toHaveBeenCalledTimes(1)
    expect(logger.warn).toHaveBeenCalledWith(
      '[tdcc-large-holder] fetch failed',
      expect.stringContaining('TDCC unavailable')
    )
  })

  it('returns null gracefully when TDCC is down and no cache is available', async () => {
    const rows = await getTdccSnapshotCached({
      now: new Date('2026-06-08T00:00:00+08:00'),
      readCache: vi.fn(async () => null),
      writeCache: vi.fn(),
      fetchSnapshot: vi.fn(async () => {
        throw new Error('TDCC unavailable')
      }),
      logger: { warn: vi.fn() },
    })

    expect(rows).toBeNull()
  })
})

describe('tdccLargeHolderAdapter source comparison', () => {
  it('does not source-conflict when FinMind and TDCC latest dates are different ISO weeks', () => {
    expect(
      compareLargeHolderMetas(
        { latest_as_of: '2026-06-05', latest_pct: 61.68 },
        { latest_as_of: '2026-05-29', latest_pct: 55 },
        { tolerancePct: 2 }
      )
    ).toMatchObject({
      comparable: false,
      sourceConflict: false,
      reason: 'date_mismatch',
      finmindDate: '2026-06-05',
      tdccDate: '2026-05-29',
    })
  })

  it('source-conflicts only when same-week percentages differ beyond tolerance', () => {
    expect(
      compareLargeHolderMetas(
        { latest_as_of: '2026-06-05', latest_pct: 61.68 },
        { latest_as_of: '2026-06-06', latest_pct: 55 },
        { tolerancePct: 2 }
      )
    ).toMatchObject({
      comparable: true,
      sourceConflict: true,
      diffPct: 6.68,
    })
  })
})
