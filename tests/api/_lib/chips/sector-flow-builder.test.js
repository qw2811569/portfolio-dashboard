// @vitest-environment node

import { describe, expect, it, vi } from 'vitest'
import { fetchInstitutionalInvestors } from '../../../../api/_lib/twse-market-data.js'
import {
  computeSectorFlow,
  fetchFinMindListedClosesForDate,
} from '../../../../api/_lib/chips/sector-flow-builder.js'

function catalogRow(code, industryCode = '24', shortName = code) {
  return {
    code,
    name: `${shortName}股份有限公司`,
    shortName,
    industryCode,
  }
}

function closeMap(entries) {
  return new Map(entries)
}

function t86Rows(entries) {
  return entries.map(([code, totalNet]) => ({ code, totalNet }))
}

describe('fetchFinMindListedClosesForDate', () => {
  it('fetches FinMind all-stock price rows once for the date and trims to listed finite closes', async () => {
    const listedByCode = new Map([
      ['2330', catalogRow('2330', '24', '台積電')],
      ['1301', catalogRow('1301', '03', '台塑')],
      ['0050', catalogRow('0050', '24', '元大台灣50')],
      ['2330A', catalogRow('2330A', '24', '台積甲')],
      ['9105', catalogRow('9105', '91', '泰金寶-DR')],
    ])
    const query = vi.fn(async () => [
      { date: '2026-06-12', stock_id: '2330', close: '2310' },
      { date: '2026-06-12', stock_id: '1301', close: 'NaN' },
      { date: '2026-06-12', stock_id: '0050', close: 100 },
      { date: '2026-06-12', stock_id: '2330A', close: 10 },
      { date: '2026-06-12', stock_id: '9105', close: 8 },
      { date: '2026-06-12', stock_id: '9999', close: 1 },
    ])

    const closes = await fetchFinMindListedClosesForDate('2026-06-12', {
      listedByCode,
      query,
    })

    expect(query).toHaveBeenCalledWith('price', {
      startDate: '2026-06-12',
      endDate: '2026-06-12',
    })
    expect([...closes.entries()]).toEqual([['2330', 2310]])
  })
})

describe('computeSectorFlow', () => {
  it('joins same-date T86 net shares to same-date close and converts to 億元 without x1000', async () => {
    const listedCatalog = [
      catalogRow('2330', '24', '台積電'),
      catalogRow('2303', '24', '聯電'),
      catalogRow('2002', '10', '中鋼'),
    ]
    const result = await computeSectorFlow({
      targetDates: ['2026-06-12'],
      listedCatalog,
      fetchCloses: vi.fn(async () =>
        closeMap([
          ['2330', 100],
          ['2303', 50],
          ['2002', 20],
        ])
      ),
      fetchT86: vi.fn(async () =>
        t86Rows([
          ['2330', 1_000_000],
          ['2303', 2_000_000],
          ['2002', -5_000_000],
        ])
      ),
      now: () => new Date('2026-06-13T08:00:00.000Z'),
    })

    const semi = result.rows.find((row) => row.sectorCode === '24')
    const steel = result.rows.find((row) => row.sectorCode === '10')
    expect(result.asOf).toBe('2026-06-13T08:00:00.000Z')
    expect(result.provenance.contributingDates.actual).toEqual(['2026-06-12'])
    expect(semi.amt).toBe(2)
    expect(semi.top).toEqual([
      { code: '2330', name: '台積電', amt: 1, pct: 50 },
      { code: '2303', name: '聯電', amt: 1, pct: 50 },
    ])
    expect(steel.amt).toBe(-1)
    expect(steel.top).toEqual([{ code: '2002', name: '中鋼', amt: -1, pct: 100 }])
  })

  it('drops a whole date when close or T86 is missing and records provenance', async () => {
    const fetchT86 = vi.fn(async (date) =>
      date === '2026-06-11' ? [] : t86Rows([['2330', 1_000_000]])
    )
    const result = await computeSectorFlow({
      targetDates: ['2026-06-10', '2026-06-11', '2026-06-12'],
      listedCatalog: [catalogRow('2330', '24', '台積電')],
      fetchCloses: vi.fn(async (date) =>
        date === '2026-06-10' ? closeMap([]) : closeMap([['2330', 100]])
      ),
      fetchT86,
      now: () => new Date('2026-06-13T00:00:00.000Z'),
    })

    expect(fetchT86).toHaveBeenCalledTimes(2)
    expect(result.provenance.contributingDates).toEqual({
      expected: ['2026-06-10', '2026-06-11', '2026-06-12'],
      actual: ['2026-06-12'],
      dropped: [
        { date: '2026-06-10', reason: 'missing_close' },
        { date: '2026-06-11', reason: 'missing_t86' },
      ],
    })
    expect(result.rows[0].amt).toBe(1)
  })

  it('#1054: a T86 shape mismatch is dropped under its own reason, never as missing_t86', async () => {
    // End-to-end on purpose: the day goes through the REAL producer with an
    // injected fetch that answers with the wrong shape, so this witness is bound
    // to twse-market-data.js (throw + code), not to a hand-built error.
    const fetchImpl = vi.fn(async () => ({
      ok: true,
      status: 200,
      json: async () => ({ stat: 'OK', date: '20260611', unexpected: true }),
    }))
    const silentDropRecorder = vi.fn().mockResolvedValue(undefined)
    const result = await computeSectorFlow({
      targetDates: ['2026-06-11', '2026-06-12'],
      listedCatalog: [catalogRow('2330', '24', '台積電')],
      fetchCloses: vi.fn(async () => closeMap([['2330', 100]])),
      fetchT86: vi.fn(async (date) => {
        if (date === '2026-06-11') {
          return fetchInstitutionalInvestors(date, {
            fetchImpl,
            silentDropRecorder,
            retryOptions: { maxAttempts: 1, minSpacingMs: 0 },
          })
        }
        return t86Rows([['2330', 1_000_000]])
      }),
      now: () => new Date('2026-06-13T00:00:00.000Z'),
    })

    expect(result.provenance.contributingDates).toEqual({
      expected: ['2026-06-11', '2026-06-12'],
      actual: ['2026-06-12'],
      dropped: [{ date: '2026-06-11', reason: 'shape_mismatch' }],
    })
    expect(result.provenance.contributingDates.dropped[0].reason).not.toBe('missing_t86')
  })

  it('builds top-3 contributors, pct, net othersAmt, and high concentration risk', async () => {
    const listedCatalog = [
      catalogRow('2330', '24', '台積電'),
      catalogRow('2303', '24', '聯電'),
      catalogRow('2408', '24', '南亞科'),
      catalogRow('2454', '24', '聯發科'),
    ]
    const result = await computeSectorFlow({
      targetDates: ['2026-06-12'],
      listedCatalog,
      fetchCloses: vi.fn(async () =>
        closeMap([
          ['2330', 100],
          ['2303', 100],
          ['2408', 100],
          ['2454', 100],
        ])
      ),
      fetchT86: vi.fn(async () =>
        t86Rows([
          ['2330', 8_000_000],
          ['2303', 1_000_000],
          ['2408', 1_000_000],
          ['2454', 500_000],
        ])
      ),
      now: () => new Date('2026-06-13T00:00:00.000Z'),
    })

    const semi = result.rows[0]
    expect(semi).toMatchObject({
      sectorCode: '24',
      sector: '半導體業',
      amt: 10.5,
      stockCount: 4,
      othersAmt: 0.5,
      concentrationRisk: 'high',
    })
    expect(semi.top).toEqual([
      { code: '2330', name: '台積電', amt: 8, pct: 76.2 },
      { code: '2303', name: '聯電', amt: 1, pct: 9.5 },
      { code: '2408', name: '南亞科', amt: 1, pct: 9.5 },
    ])
  })

  it('mixed-direction sector: pct uses gross same-direction sum, never exceeds 100% (Qwen #1)', async () => {
    // 2330 +8.5億 inflow, 2303 -1億 outflow → sector net +7.5億. A |net| denominator
    // would print 2330 as 8.5/7.5 = 113% (confusing). The gross same-direction sum
    // (only the +8.5億 inflow) caps it at 100%, and othersAmt discloses the -1億.
    const listedCatalog = [catalogRow('2330', '24', '台積電'), catalogRow('2303', '24', '聯電')]
    const result = await computeSectorFlow({
      targetDates: ['2026-06-12'],
      listedCatalog,
      fetchCloses: vi.fn(async () =>
        closeMap([
          ['2330', 100],
          ['2303', 100],
        ])
      ),
      fetchT86: vi.fn(async () =>
        t86Rows([
          ['2330', 8_500_000],
          ['2303', -1_000_000],
        ])
      ),
      now: () => new Date('2026-06-13T00:00:00.000Z'),
    })
    const semi = result.rows.find((row) => row.sectorCode === '24')
    expect(semi.amt).toBe(7.5)
    expect(semi.top).toEqual([{ code: '2330', name: '台積電', amt: 8.5, pct: 100 }])
    expect(semi.top.every((t) => t.pct <= 100)).toBe(true)
    expect(semi.othersAmt).toBe(-1)
    expect(semi.concentrationRisk).toBe('high')
  })

  it('drops a near-zero-net sector (heavy bull/bear cancellation) from top-N (Qwen #2)', async () => {
    // 2330 +5億, 2303 -4.6億 → sector 24 nets +0.4億 < MIN_SECTOR_NET_AMT (1億): a
    // balanced sector must not masquerade as a "top inflow". Finance (+3億) keeps
    // rows non-empty.
    const listedCatalog = [
      catalogRow('2330', '24', '台積電'),
      catalogRow('2303', '24', '聯電'),
      catalogRow('2881', '17', '富邦金'),
    ]
    const result = await computeSectorFlow({
      targetDates: ['2026-06-12'],
      listedCatalog,
      fetchCloses: vi.fn(async () =>
        closeMap([
          ['2330', 100],
          ['2303', 100],
          ['2881', 100],
        ])
      ),
      fetchT86: vi.fn(async () =>
        t86Rows([
          ['2330', 5_000_000],
          ['2303', -4_600_000],
          ['2881', 3_000_000],
        ])
      ),
      now: () => new Date('2026-06-13T00:00:00.000Z'),
    })
    expect(result.rows.find((row) => row.sectorCode === '24')).toBeUndefined()
    expect(result.rows.find((row) => row.sectorCode === '17')).toMatchObject({ amt: 3 })
    expect(result.sectorIndex).toMatchObject({ 17: 3, 24: 0.4 })
  })

  it('keeps sectorIndex for all sectors even when rows are sliced to top 4 per side', async () => {
    const listedCatalog = [
      catalogRow('1001', '24', '一號'),
      catalogRow('1002', '25', '二號'),
      catalogRow('1003', '26', '三號'),
      catalogRow('1004', '27', '四號'),
      catalogRow('1005', '28', '五號'),
    ]
    const result = await computeSectorFlow({
      targetDates: ['2026-06-12'],
      listedCatalog,
      fetchCloses: vi.fn(async () => closeMap(listedCatalog.map((row) => [row.code, 100]))),
      fetchT86: vi.fn(async () =>
        t86Rows([
          ['1001', 5_000_000],
          ['1002', 4_000_000],
          ['1003', 3_000_000],
          ['1004', 2_000_000],
          ['1005', 1_000_000],
        ])
      ),
      now: () => new Date('2026-06-13T00:00:00.000Z'),
    })

    expect(result.rows.map((row) => row.sectorCode)).toEqual(['24', '25', '26', '27'])
    expect(result.sectorIndex).toEqual({
      24: 5,
      25: 4,
      26: 3,
      27: 2,
      28: 1,
    })
  })

  it('uses unknown-code fallback for future TWSE industry codes', async () => {
    const result = await computeSectorFlow({
      targetDates: ['2026-06-12'],
      listedCatalog: [catalogRow('9999', '99', '新產業')],
      fetchCloses: vi.fn(async () => closeMap([['9999', 100]])),
      fetchT86: vi.fn(async () => t86Rows([['9999', 1_000_000]])),
      now: () => new Date('2026-06-13T00:00:00.000Z'),
    })

    expect(result.rows[0]).toMatchObject({
      sectorCode: '99',
      sector: '未分類產業(99)',
      unknownCode: true,
      amt: 1,
    })
  })

  it('excludes 91 TDR rows before sector aggregation', async () => {
    const result = await computeSectorFlow({
      targetDates: ['2026-06-12'],
      listedCatalog: [catalogRow('2330', '24', '台積電'), catalogRow('9105', '91', '泰金寶-DR')],
      fetchCloses: vi.fn(async () =>
        closeMap([
          ['2330', 100],
          ['9105', 100],
        ])
      ),
      fetchT86: vi.fn(async () =>
        t86Rows([
          ['2330', 1_000_000],
          ['9105', 99_000_000],
        ])
      ),
      now: () => new Date('2026-06-13T00:00:00.000Z'),
    })

    expect(result.rows).toHaveLength(1)
    expect(result.rows[0].sectorCode).toBe('24')
    expect(result.rows[0].amt).toBe(1)
    expect(result.provenance.coverage.excludedCatalogCounts).toEqual({ tdr_91: 1 })
  })

  it('marks partial_missing_stocks when joined-code drops exceed 5% of eligible catalog', async () => {
    const listedCatalog = Array.from({ length: 20 }, (_, i) =>
      catalogRow(String(1000 + i), '24', `測試${i}`)
    )
    const presentCodes = listedCatalog.slice(0, 18).map((row) => row.code)
    const result = await computeSectorFlow({
      targetDates: ['2026-06-12'],
      listedCatalog,
      fetchCloses: vi.fn(async () => closeMap(presentCodes.map((code) => [code, 100]))),
      fetchT86: vi.fn(async () => t86Rows(presentCodes.map((code) => [code, 1_000_000]))),
      now: () => new Date('2026-06-13T00:00:00.000Z'),
    })

    expect(result.provenance.coverage.mode).toBe('partial_missing_stocks')
    expect(result.provenance.coverage.droppedCodeCount).toBe(2)
    expect(result.provenance.coverage.droppedCodeRatio).toBe(10)
  })

  it('C7: treats listed stocks omitted from a fetched T86 table as zero flow (not missing)', async () => {
    const listedCatalog = Array.from({ length: 20 }, (_, i) =>
      catalogRow(String(1000 + i), '24', `測試${i}`)
    )
    const t86Present = listedCatalog.slice(0, 18).map((row) => row.code)
    const result = await computeSectorFlow({
      targetDates: ['2026-12-23'],
      listedCatalog,
      fetchCloses: vi.fn(async () => closeMap(listedCatalog.map((row) => [row.code, 100]))),
      fetchT86: vi.fn(async () => t86Rows(t86Present.map((code) => [code, 1_000_000]))),
      now: () => new Date('2026-12-23T14:00:00.000Z'),
    })

    expect(result.provenance.coverage.mode).toBe('full')
    expect(result.provenance.coverage.droppedCodeCount).toBe(0)
    expect(result.provenance.coverage.droppedCodeRatio).toBe(0)
    expect(result.provenance.coverage.byDate).toEqual([
      { date: '2026-12-23', joinedCodeCount: 20, missingCodeCount: 0 },
    ])
    // 18 stocks * 1M shares * 100 / 1e8 = 18 億; the 2 omitted stocks add 0.
    expect(result.rows[0].amt).toBe(18)
  })

  it('C7: never treats failed or empty whole T86 tables or malformed rows as zero', async () => {
    const listedCatalog = [catalogRow('2330', '24', '台積電'), catalogRow('2303', '24', '聯電')]

    const failedTable = await computeSectorFlow({
      targetDates: ['2026-12-22', '2026-12-23'],
      listedCatalog,
      fetchCloses: vi.fn(async () =>
        closeMap([
          ['2330', 100],
          ['2303', 50],
        ])
      ),
      fetchT86: vi.fn(async (date) => {
        if (date === '2026-12-22') throw new Error('network down')
        return t86Rows([['2330', 1_000_000]])
      }),
      now: () => new Date('2026-12-23T14:00:00.000Z'),
    })
    expect(failedTable.provenance.contributingDates.actual).toEqual(['2026-12-23'])
    expect(failedTable.provenance.contributingDates.dropped).toEqual([
      { date: '2026-12-22', reason: 't86_fetch_failed' },
    ])

    const emptyTable = await computeSectorFlow({
      targetDates: ['2026-12-23'],
      listedCatalog,
      fetchCloses: vi.fn(async () =>
        closeMap([
          ['2330', 100],
          ['2303', 50],
        ])
      ),
      fetchT86: vi.fn(async () => []),
      now: () => new Date('2026-12-23T14:00:00.000Z'),
    })
    expect(emptyTable.provenance.coverage.mode).toBe('no_contributing_dates')
    expect(emptyTable.provenance.contributingDates.dropped).toEqual([
      { date: '2026-12-23', reason: 'missing_t86' },
    ])

    const malformedRow = await computeSectorFlow({
      targetDates: ['2026-12-23'],
      listedCatalog,
      fetchCloses: vi.fn(async () =>
        closeMap([
          ['2330', 100],
          ['2303', 50],
        ])
      ),
      fetchT86: vi.fn(async () => [
        { code: '2330', totalNet: 1_000_000 },
        { code: '2303', totalNet: 'bad-number' },
      ]),
      now: () => new Date('2026-12-23T14:00:00.000Z'),
    })
    expect(malformedRow.provenance.coverage.droppedCodeCount).toBe(1)
    expect(malformedRow.provenance.coverage.mode).toBe('partial_missing_stocks')
  })

  it('handles empty input without throwing', async () => {
    const result = await computeSectorFlow({
      targetDates: [],
      listedCatalog: [],
      fetchCloses: vi.fn(),
      fetchT86: vi.fn(),
      now: () => new Date('2026-06-13T00:00:00.000Z'),
    })

    expect(result.window).toEqual({
      start: null,
      end: null,
      dates: [],
      expected: 0,
      actual: 0,
    })
    expect(result.rows).toEqual([])
    expect(result.sectorIndex).toEqual({})
    expect(result.provenance.coverage.mode).toBe('empty')
  })
})
