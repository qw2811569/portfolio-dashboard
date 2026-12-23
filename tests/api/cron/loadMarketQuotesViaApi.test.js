import { describe, expect, it, vi } from 'vitest'
import { loadMarketQuotesViaApi } from '../../../api/cron/generate-daily-analysis.js'

// Regression for the 2026-06-19 holdings「本日」「—」bug (dogfooded on the live VM):
// the daily-report cron's quote loader only queried `tse_${code}.tw`, so every
// 上櫃 (OTC) holding (昇達科 3491 / 台燿 6274 / 巨有 8227 ...) returned no quote →
// buildDailyChanges set their change/todayPnl to null → 「本日」mode rendered「—」.
// The client sync (src/hooks/useMarketData.js:199) correctly fans out to BOTH
// `tse_` and `otc_`; the cron diverged. These tests lock the cron to the same
// two-exchange contract.
describe('loadMarketQuotesViaApi · exchange fan-out (OTC 上櫃 quotes)', () => {
  it('requests BOTH tse_ and otc_ for every code', async () => {
    const requested = []
    const fetchImpl = vi.fn(async (url) => {
      requested.push(new URL(url).searchParams.get('ex_ch') || '')
      return { ok: true, json: async () => ({ msgArray: [] }) }
    })
    await loadMarketQuotesViaApi(['6274', '2330'], { fetchImpl })
    const allExCh = requested.join('|')
    expect(allExCh).toContain('tse_2330.tw') // 上市
    expect(allExCh).toContain('tse_6274.tw')
    expect(allExCh).toContain('otc_2330.tw') // 上櫃 channel must also be asked
    expect(allExCh).toContain('otc_6274.tw') // ← the bug: never requested before
  })

  it('accepts an OTC quote into the result map (keyed by item.c)', async () => {
    const fetchImpl = vi.fn(async (url) => {
      const exCh = new URL(url).searchParams.get('ex_ch') || ''
      // TWSE mis returns the 上櫃 row only when the otc_ channel is queried.
      const msgArray = exCh.includes('otc_6274.tw')
        ? [{ c: '6274', z: '1835.00', y: '1670.00', d: '20260618' }]
        : []
      return { ok: true, json: async () => ({ msgArray }) }
    })
    const { quotes } = await loadMarketQuotesViaApi(['6274'], { fetchImpl })
    expect(quotes['6274']).toBeTruthy()
    expect(quotes['6274'].price).toBeCloseTo(1835, 2)
    expect(quotes['6274'].change).toBeCloseTo(165, 2) // 1835 - 1670
  })

  it('B-2: ignores intraday h/o when z is missing, and still allows same-day Shioaji Tier-1 override', async () => {
    const fetchImpl = vi.fn(async (url) => {
      if (String(url).includes('/api/twse')) {
        return {
          ok: true,
          json: async () => ({
            msgArray: [{ c: '2330', d: '20261228', z: '-', h: '1050', o: '1005', y: '1000' }],
          }),
        }
      }
      return { ok: true, json: async () => ({ status: 'unavailable' }) }
    })
    const result = await loadMarketQuotesViaApi(['2330'], { fetchImpl })
    expect(result.quotes['2330']).toMatchObject({
      price: 1000,
      yesterday: 1000,
      change: null,
      changePct: null,
    })
    expect(result.priceRows['2330'].asOf).toBeNull()

    const fetchWithOfficial = vi.fn(async (url) => {
      if (String(url).includes('/api/twse')) {
        return {
          ok: true,
          json: async () => ({
            msgArray: [{ c: '2330', d: '20261228', z: '-', h: '1050', o: '1005', y: '1000' }],
          }),
        }
      }
      return {
        ok: true,
        json: async () => ({
          status: 'resolved',
          asOf: '2026-12-28',
          prices: { 2330: { close: 1010, previousClose: 1000 } },
        }),
      }
    })
    const overridden = await loadMarketQuotesViaApi(['2330'], { fetchImpl: fetchWithOfficial })
    expect(overridden.quotes['2330']).toMatchObject({
      price: 1010,
      yesterday: 1000,
      change: 10,
      officialClose: true,
    })
  })
})
