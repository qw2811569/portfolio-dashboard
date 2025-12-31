import { describe, expect, it } from 'vitest'
import { buildHoldingDetailDossier } from '../../src/lib/holdingDetailDossier.js'

// #1105: /api/research used to write each report's `date` from the server's own calendar, which
// on the VM (UTC) is a day early for a report built between Taipei 00:00 and 08:00. The holding
// drawer corrects only that exact shape, from the report's own timestamp; everything else keeps
// its stored date. Each fixture below leaves every condition true except the one it is about,
// so dropping that one condition from the code changes what the drawer shows.

const NOW = new Date(Date.parse('2026-09-28T18:00:00+08:00'))
const at = (iso) => Date.parse(iso)

// A portfolio report from /api/research; its stock summary is what the drawer shows for 2330.
function apiReport({ timestamp, date, mode = 'portfolio', roundMode = 'local-fast', summary }) {
  return {
    code: 'PORTFOLIO',
    name: '全組合研究',
    date,
    timestamp,
    mode,
    roundMode,
    stockSummaries: [{ code: '2330', summary: summary || '台積電研究摘要' }],
  }
}

function latestSlice(researchHistory) {
  return buildHoldingDetailDossier({
    code: '2330',
    holdings: [{ code: '2330', name: '台積電', qty: 10, cost: 900, price: 950, type: '股票' }],
    researchHistory,
    now: NOW,
  }).latestResearchSlice
}

describe('holding drawer: research dates written by /api/research before #1105', () => {
  it('corrects a report built at Taipei 00:30 whose stored date is its UTC day', () => {
    const slice = latestSlice([
      apiReport({ timestamp: at('2026-09-28T00:30:00+08:00'), date: '2026/9/27' }),
    ])
    expect(slice.date).toBe('2026-09-28')
  })

  it('corrects across the year boundary', () => {
    const slice = latestSlice([
      apiReport({ timestamp: at('2026-01-01T00:30:00+08:00'), date: '2025/12/31' }),
    ])
    expect(slice.date).toBe('2026-01-01')
  })

  it('①a keeps a real Unix-seconds timestamp with its real date', () => {
    const slice = latestSlice([apiReport({ timestamp: 1_700_000_000, date: '2023-11-14' })])
    expect(slice.date).toBe('2023-11-14')
  })

  it('①b keeps a seconds value whose stored date matches it read as milliseconds', () => {
    // 1_700_000_000 read as ms is 1970-01-20 UTC / 1970-01-21 Taipei; only the ms-scale check stops it.
    const slice = latestSlice([apiReport({ timestamp: 1_700_000_000, date: '1970-01-20' })])
    expect(slice.date).toBe('1970-01-20')
  })

  it('keeps a timestamp more than a day in the future', () => {
    // 2026-10-01 00:30 Taipei: UTC day 2026-09-30, Taipei day 2026-10-01; only the upper bound stops it.
    const slice = latestSlice([
      apiReport({ timestamp: at('2026-10-01T00:30:00+08:00'), date: '2026-09-30' }),
    ])
    expect(slice.date).toBe('2026-09-30')
  })

  it('② keeps a stored date two days early (not the UTC-day bug)', () => {
    const slice = latestSlice([
      apiReport({ timestamp: at('2026-09-28T00:30:00+08:00'), date: '2026-09-26' }),
    ])
    expect(slice.date).toBe('2026-09-26')
  })

  it('③ a corrected date decides which report is latest', () => {
    const a = apiReport({
      timestamp: at('2026-09-27T10:00:00+08:00'),
      date: '2026-09-27',
      summary: 'A 研究摘要',
    })
    const b = apiReport({
      timestamp: at('2026-09-28T00:30:00+08:00'),
      date: '2026-09-27',
      summary: 'B 研究摘要',
    })
    // Uncorrected, the two tie on 2026-09-27 and the first one in the input wins.
    const uncorrectedB = { ...b, mode: 'not-this-api' }
    expect(latestSlice([a, uncorrectedB]).summary).toContain('A 研究摘要')

    const slice = latestSlice([a, b])
    expect(slice.summary).toContain('B 研究摘要')
    expect(slice.date).toBe('2026-09-28')
  })

  it('④ keeps a same-day stored date exactly as written (no reformatting)', () => {
    const slice = latestSlice([
      apiReport({ timestamp: at('2026-09-28T12:00:00+08:00'), date: '2026/09/28' }),
    ])
    expect(slice.date).toBe('2026/09/28')
  })

  it('⑤ keeps a report whose mode this API does not write', () => {
    const slice = latestSlice([
      apiReport({
        timestamp: at('2026-09-28T00:30:00+08:00'),
        date: '2026-09-27',
        mode: 'weekly-digest',
      }),
    ])
    expect(slice.date).toBe('2026-09-27')
  })

  it('⑥ keeps a date one day early when the UTC and Taipei days are the same', () => {
    const slice = latestSlice([
      apiReport({ timestamp: at('2026-09-28T12:00:00+08:00'), date: '2026-09-27' }),
    ])
    expect(slice.date).toBe('2026-09-27')
  })

  it('keeps a stored date that is not a real calendar day', () => {
    // 2026 has no Feb 29. Rolled over leniently it would be 2026-03-01, which is this
    // timestamp's UTC day (Taipei 2026-03-02 00:30), so only strict parsing keeps it.
    const slice = latestSlice([
      apiReport({ timestamp: at('2026-03-02T00:30:00+08:00'), date: '2026-02-29' }),
    ])
    expect(slice.date).toBe('2026-02-29')
  })
})
