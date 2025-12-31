import { afterEach, describe, expect, it, vi } from 'vitest'
import { buildOverviewDashboardHeadline } from '../../src/lib/overviewCompare.js'

// OVERVIEW LOCK contract 5 and the BOUNDARY_MATRIX in
// docs/decisions/2026-10-01-overview-cross-portfolio-today-verdict-withheld.md §5. The builder reads only
// the pending-item and duplicate counts; everything else fed in below is what the retired compare strip
// used to read, so none of it can find its way back into the headline.

// what the retired strip printed (comparison, gap, update promise, closed/pre-open copy) and the fillers
const FORBIDDEN =
  /今天比|更穩|節奏接近|差距|\d+(\.\d+)?pp|還在更新|補齊後|休市|盤前|先擺一起看|跨組合節奏/u

const CLOCKS = {
  盤中: '2026-04-21T10:00:00.000+08:00', // Tuesday, market open
  收盤後: '2026-04-21T14:30:00.000+08:00',
  假日: '2026-04-18T10:00:00.000+08:00', // Saturday
}

const pf = (id, over) => ({ id, name: id === 'me' ? '我' : `組合 ${id}`, ...over })
const TODAY_STATES = {
  'both, me ahead': [pf('me', { todayRetPct: 0.72 }), pf('9990', { todayRetPct: 0.61 })],
  'both, me behind': [pf('me', { todayRetPct: -0.2 }), pf('9990', { todayRetPct: 0.15 })],
  'both equal': [pf('me', { todayRetPct: 0 }), pf('9990', { todayRetPct: 0 })],
  'both, gap under 0.05': [pf('me', { todayRetPct: 0.31 }), pf('9990', { todayRetPct: 0.29 })],
  'one without price data': [
    pf('me', { todayRetPct: 0.4 }),
    pf('9990', { todayHasPriceData: false, todayRetPct: null }),
  ],
  'both null': [pf('me', { todayRetPct: null }), pf('9990', { todayRetPct: null })],
  "string '1.5'": [pf('me', { todayRetPct: '1.5' }), pf('9990', { todayRetPct: 0.2 })],
  'boolean true': [pf('me', { todayRetPct: true }), pf('9990', { todayRetPct: 0.2 })],
  'array [1.5]': [pf('me', { todayRetPct: [1.5] }), pf('9990', { todayRetPct: 0.2 })],
  Date: [pf('me', { todayRetPct: new Date(0) }), pf('9990', { todayRetPct: 0.2 })],
  NaN: [pf('me', { todayRetPct: NaN }), pf('9990', { todayRetPct: 0.2 })],
  Infinity: [pf('me', { todayRetPct: Infinity }), pf('9990', { todayRetPct: 0.2 })],
  'empty string': [pf('me', { todayRetPct: '' }), pf('9990', { todayRetPct: 0.2 })],
  'missing field': [pf('me', {}), pf('9990', { todayRetPct: 0.2 })],
}

// the inputs the retired strip used to be built from, plus a stale strip itself
const legacyInputs = (portfolios) => ({
  portfolios,
  portfolioCount: portfolios.length,
  activePortfolioId: '9990',
  compareStrip: { insightText: '我 今天比 組合 9990 快 +0.1pp', tone: 'watch' },
})

// The LOCK pins source, order and meaning, not wording: check the count as a standalone number, the
// subject word, and that nothing but the winning count changes the result — never the whole sentence.
const numberToken = (n) => new RegExp(`(?<![\\d.])${n}(?![\\d.])`, 'u')
const eventsOnly = (n) => buildOverviewDashboardHeadline({ pendingItemsCount: n })
const duplicatesOnly = (n) => buildOverviewDashboardHeadline({ duplicateHoldingsCount: n })

describe('lib/overviewCompare · buildOverviewDashboardHeadline (OVERVIEW LOCK contract 5)', () => {
  afterEach(() => vi.useRealTimers())

  it('comes only from pending events, then duplicates, else null — in every today-data state, clock and portfolio count', () => {
    let cells = 0
    for (const [clockName, iso] of Object.entries(CLOCKS)) {
      vi.useFakeTimers()
      vi.setSystemTime(new Date(iso))
      for (const [stateName, pair] of Object.entries(TODAY_STATES)) {
        for (const count of [1, 2, 3]) {
          const portfolios = [...pair, pf('p3', { todayRetPct: 0.1 })].slice(0, count)
          for (const pendingItemsCount of [0, 1, 7]) {
            for (const duplicateHoldingsCount of [0, 19]) {
              const cell = `${clockName} / ${stateName} / ${count} portfolios / events ${pendingItemsCount} / duplicates ${duplicateHoldingsCount}`
              const out = buildOverviewDashboardHeadline({
                ...legacyInputs(portfolios),
                pendingItemsCount,
                duplicateHoldingsCount,
              })
              cells += 1
              if (pendingItemsCount > 0) {
                // duplicates, today returns, portfolios and a stale strip change nothing
                expect(out, cell).toEqual(eventsOnly(pendingItemsCount))
                expect(out.headline, cell).toMatch(numberToken(pendingItemsCount))
                expect(out.headline, cell).toMatch(/事件/u)
                if (duplicateHoldingsCount > 0)
                  expect(out.headline, cell).not.toMatch(numberToken(duplicateHoldingsCount))
                expect(out.tone, cell).toBe('watch')
              } else if (duplicateHoldingsCount > 0) {
                expect(out, cell).toEqual(duplicatesOnly(duplicateHoldingsCount))
                expect(out.headline, cell).toMatch(numberToken(duplicateHoldingsCount))
                expect(out.headline, cell).toMatch(/重複/u)
                expect(out.tone, cell).toBe('watch')
              } else {
                expect(out, cell).toBeNull()
              }
              if (out) expect(out.headline, cell).not.toMatch(FORBIDDEN)
            }
          }
        }
      }
      vi.useRealTimers()
    }
    expect(cells).toBe(3 * 14 * 3 * 3 * 2)
  })

  it('the events-only and duplicates-only results are different headlines', () => {
    // guards the equivalence checks above: if both branches built the same text they would prove nothing
    expect(eventsOnly(7)?.headline).toBeTruthy()
    expect(duplicatesOnly(7)?.headline).toBeTruthy()
    expect(eventsOnly(7).headline).not.toBe(duplicatesOnly(7).headline)
  })

  it('has no headline by default', () => {
    expect(buildOverviewDashboardHeadline()).toBeNull()
    expect(buildOverviewDashboardHeadline({})).toBeNull()
  })

  it('treats zero, negative or non-numeric counts as nothing to report', () => {
    for (const count of [0, -1, NaN, null, undefined]) {
      expect(
        buildOverviewDashboardHeadline({ pendingItemsCount: count, duplicateHoldingsCount: count }),
        String(count)
      ).toBeNull()
    }
  })

  it('exports only the headline builder; the compare strip builder is retired', async () => {
    const mod = await import('../../src/lib/overviewCompare.js')
    expect(Object.keys(mod)).toEqual(['buildOverviewDashboardHeadline'])
  })
})
