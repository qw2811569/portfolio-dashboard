import { describe, it, expect, vi } from 'vitest'

// Every RC3 cron/storage upstream fetch must carry a bounded AbortSignal so a stalled connection cannot pin the
// cron open past its systemd/Vercel budget (which would leave the freshness marker stale-green). These are
// fail-on-revert teeth: removing `withUpstreamTimeout(...)` at any wired call site drops the signal and reddens
// the matching case.

function okJson(body = {}) {
  return { ok: true, status: 200, json: async () => body, text: async () => JSON.stringify(body) }
}
const signalOf = (mock) => mock.mock.calls[0]?.[1]?.signal

describe('RC3 upstream-timeout wiring — every cron/storage fetch carries a bounded signal', () => {
  it('#1 finmind-health · fetchFinMindUserInfo', async () => {
    const { fetchFinMindUserInfo } = await import('../../api/cron/finmind-health.js')
    const fetchImpl = vi.fn(async () => okJson({ level_title: 'Backer' }))
    await fetchFinMindUserInfo({ token: 'tok', fetchImpl })
    expect(signalOf(fetchImpl)).toBeInstanceOf(AbortSignal)
  })

  it('warm-finmind-dataset · warmStock', async () => {
    const { _internal } = await import('../../api/cron/warm-finmind-dataset.js')
    const fetchImpl = vi.fn(async () => okJson({ success: true }))
    await _internal.warmStock('TaiwanStockPrice', '2330', {
      origin: 'http://127.0.0.1:3002',
      startDate: '2026-01-01',
      endDate: '2026-01-02',
      fetchImpl,
    })
    expect(signalOf(fetchImpl)).toBeInstanceOf(AbortSignal)
  })

  it('snapshot-portfolios · loadPortfolioHoldings (owner /api/brain)', async () => {
    const { loadPortfolioHoldings } = await import('../../api/cron/snapshot-portfolios.js')
    const fetchImpl = vi.fn(async () => okJson({ holdings: [] }))
    await loadPortfolioHoldings('me', { origin: 'http://127.0.0.1:3002', fetchImpl })
    expect(signalOf(fetchImpl)).toBeInstanceOf(AbortSignal)
  })

  it('confirm-daily-report · fetchDailyConfirmationDossier', async () => {
    const { fetchDailyConfirmationDossier } = await import('../../api/cron/confirm-daily-report.js')
    const fetchImpl = vi.fn(async () => okJson({ data: [] }))
    await fetchDailyConfirmationDossier('2330', {
      origin: 'http://127.0.0.1:3002',
      marketDate: '2026-01-01',
      report: {},
      fetchImpl,
    })
    expect(signalOf(fetchImpl)).toBeInstanceOf(AbortSignal)
  })

  it('signed-url · fetchSignedBlobJson', async () => {
    const { fetchSignedBlobJson } = await import('../../api/_lib/signed-url.js')
    const fetchImpl = vi.fn(async () => okJson({}))
    await fetchSignedBlobJson('portfolios/me/holdings/latest.json', {
      origin: 'http://127.0.0.1:3002',
      fetchImpl,
    })
    expect(signalOf(fetchImpl)).toBeInstanceOf(AbortSignal)
  })

  it('generate-daily-analysis · fetchJsonSafely (/api/twse quote + market-context share it)', async () => {
    // loadMarketQuotesViaApi AND loadMarketContextViaApi both fetch /api/twse through fetchJsonSafely; wrapping the
    // shared helper bounds both. Assert the /api/twse call carries a signal (dropping the wrap reddens this).
    const { loadMarketQuotesViaApi } = await import('../../api/cron/generate-daily-analysis.js')
    const fetchImpl = vi.fn(async () => okJson({ msgArray: [], data: [] }))
    await loadMarketQuotesViaApi(['2330'], { origin: 'http://127.0.0.1:3002', fetchImpl }).catch(
      () => {}
    )
    const twseCall = fetchImpl.mock.calls.find(([u]) => String(u).includes('/api/twse'))
    expect(twseCall?.[1]?.signal).toBeInstanceOf(AbortSignal)
  })
})
