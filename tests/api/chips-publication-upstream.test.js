// @vitest-environment node
// Existing official fetchers/parsers/limiter with synthetic HTTP payloads only.
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import {
  fetchListedChipsPublication,
  _resetT86CacheForTest,
  _resetMarginCacheForTest,
} from '../../api/_lib/twse-market-data.js'
import { fetchOtcChipsPublication } from '../../api/_lib/chips/publication-upstream.js'
import { _resetTpexInstiCacheForTest } from '../../src/lib/dataAdapters/twseInstitutionalAdapter.js'
const fetchOtcInstitutionalPublication = (date) => fetchOtcChipsPublication('institutional', date)
const fetchOtcMarginPublication = (date) => fetchOtcChipsPublication('margin', date)
import {
  _resetOfficialDailyLimiterForTest,
  _getOfficialDailyLimiterStateForTest,
} from '../../api/_lib/twse-official-daily-limiter.js'
import { _resetRetrySpacingForTest } from '../../api/_lib/retry-with-backoff.js'
import { t86Payload, t86Row } from '../fixtures/twse-t86.js'
import { marginPayload, marginRow, marginNoData } from '../fixtures/twse-margin.js'
const D = '2026-06-12' // Friday.
function reset() {
  _resetT86CacheForTest()
  _resetMarginCacheForTest()
  _resetTpexInstiCacheForTest()
  _resetOfficialDailyLimiterForTest()
  _resetRetrySpacingForTest()
}
function http(payload) {
  const fetcher = vi.fn(async () => ({ ok: true, json: async () => structuredClone(payload) }))
  vi.stubGlobal('fetch', fetcher)
  return fetcher
}
beforeEach(reset)
afterEach(() => {
  reset()
  vi.unstubAllGlobals()
})
for (const dataset of ['institutional', 'margin']) {
  const payload = (date, rows) =>
    dataset === 'institutional' ? t86Payload(date, rows) : marginPayload(date, rows)
  const row = () => (dataset === 'institutional' ? t86Row() : marginRow())
  it(`${dataset}: existing official date and nonempty schema certify published`, async () => {
    const fetcher = http(payload('20260612', [row()]))
    expect(await fetchListedChipsPublication(dataset, D)).toBe('published')
    expect(await fetchListedChipsPublication(dataset, D)).toBe('published')
    expect(fetcher).toHaveBeenCalledTimes(1)
  })
  it(`${dataset}: verified no-data sentinel remains unpublished through all-stock cache`, async () => {
    http(
      dataset === 'institutional' ? { stat: '很抱歉，沒有符合條件的資料!', total: 0 } : marginNoData
    )
    expect(await fetchListedChipsPublication(dataset, D)).toBe('unpublished')
    expect(await fetchListedChipsPublication(dataset, D)).toBe('unpublished')
  })
  it.each(['empty', 'missing-date', 'wrong-date', 'bad-shape', 'bad-json', 'transport'])(
    `${dataset}: %s cannot attest publication`,
    async (kind) => {
      const value = payload(
        kind === 'wrong-date' ? '20260611' : '20260612',
        kind === 'empty' ? [] : [row()]
      )
      if (kind === 'missing-date') delete value.date
      if (kind === 'bad-shape') value.stat = 'unexpected'
      const fetcher = http(value)
      if (kind === 'bad-json')
        fetcher.mockResolvedValue({
          ok: true,
          json: async () => {
            throw new SyntaxError('json')
          },
        })
      if (kind === 'transport') fetcher.mockRejectedValue(new Error('offline'))
      // The controller maps parser/transport rejection to unknown; no guessed absence.
      expect(await fetchListedChipsPublication(dataset, D).catch(() => 'unknown')).toBe('unknown')
    }
  )
}
for (const [dataset, read, width] of [
  ['institutional', fetchOtcInstitutionalPublication, 24],
  ['margin', fetchOtcMarginPublication, 20],
]) {
  it.each([
    'published',
    'empty',
    'missing-date',
    'wrong-date',
    'conflicting-date',
    'bad-width',
    'bad-cell',
    'non-ok',
    'bad-json',
  ])(`otc ${dataset}: %s uses actual payload dates, no invented absence`, async (kind) => {
    const row = ['2330', ...Array(width - 1).fill('0')]
    const table = { date: '20260612', data: kind === 'empty' ? [] : [row] }
    const payload = { stat: 'ok', date: '20260612', tables: [table] }
    if (kind === 'missing-date') {
      delete payload.date
      delete table.date
    }
    if (kind === 'wrong-date') payload.date = table.date = '20260611'
    if (kind === 'conflicting-date') table.date = '20260611'
    if (kind === 'bad-width') row.pop()
    if (kind === 'bad-cell') row[3] = {}
    if (kind === 'non-ok') payload.stat = 'no data'
    const fetcher = http(payload)
    if (kind === 'bad-json')
      fetcher.mockResolvedValue({
        ok: true,
        json: async () => {
          throw new SyntaxError('json')
        },
      })
    expect(await read(D).catch(() => 'unknown')).toBe(
      kind === 'published' ? 'published' : 'unknown'
    )
    expect(fetcher.mock.calls[0][0]).toContain(
      dataset === 'institutional' ? '/insti/dailyTrade?' : '/margin/balance?'
    )
    expect(_getOfficialDailyLimiterStateForTest().inFlight).toBe(0)
  })
}

it.each(['listed-institutional', 'listed-margin', 'otc-institutional', 'otc-margin'])(
  '%s publication never multiplies its hourly bound through transport retries',
  async (key) => {
    const fetcher = vi.fn(async () => ({ ok: false, status: 503, headers: { get: () => null } }))
    vi.stubGlobal('fetch', fetcher)
    const read = key.startsWith('listed')
      ? () =>
          fetchListedChipsPublication(key.endsWith('institutional') ? 'institutional' : 'margin', D)
      : () =>
          key.endsWith('institutional')
            ? fetchOtcInstitutionalPublication(D)
            : fetchOtcMarginPublication(D)
    expect(await read().catch(() => 'unknown')).toBe('unknown')
    expect(fetcher).toHaveBeenCalledTimes(1)
  }
)
