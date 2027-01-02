import { afterEach, describe, expect, it, vi } from 'vitest'

const { recordSilentDrop } = vi.hoisted(() => ({
  recordSilentDrop: vi.fn(async () => ({ skipped: false })),
}))

vi.mock('../../api/_lib/silentDropLog.js', () => ({
  recordSilentDrop,
}))

import { parseTpexDate, serializeTpexDate } from '../../api/_lib/adapters/tpex-corporate-actions.js'
import { parseRocDate as parseTwseEtfSplitRocDate } from '../../api/_lib/adapters/twse-etf-split.js'
import {
  makeMeetingDateToIso,
  readMeetingDate,
  tokenizeHeadline,
} from '../../api/_lib/meeting-date.js'
import { fetchListedStocksCatalog } from '../../api/_lib/twse-market-data.js'
import { officialDate } from '../../api/_lib/valuation-official-b1.js'
import { extractIsoDateFromText, parseRocDateString } from '../../api/event-calendar.js'
import { handler as finmindHandler } from '../../api/finmind.js'
import { parseRwdDate } from '../../scripts/lib/official-corporate-actions.mjs'
import {
  fetchTpexDailyClose,
  rocToIso as podcastCloseRocToIso,
} from '../../scripts/lib/podcast-official-close.mjs'
import {
  isWithinRequestedRange,
  normalizeOfficialDate,
  resolveQueryDate,
} from '../../src/lib/dataAdapters/twseOfficialUtils.js'
import { fetchRiskFromOfficial } from '../../src/lib/dataAdapters/twseRiskAdapter.js'
import { fetchShareholdingFromOfficial } from '../../src/lib/dataAdapters/twseShareholdingAdapter.js'
import { fetchValuationFromOfficial } from '../../src/lib/dataAdapters/twseValuationAdapter.js'
import { buildHoldingDetailDossier } from '../../src/lib/holdingDetailDossier.js'
import { normalizeReportDateKey } from '../../src/lib/reportUtils.js'
import { normalizeTradeParseResult } from '../../src/lib/tradeParseUtils.js'

const NINE_INPUTS = [
  '115/1/5',
  '115/01/05',
  '1150105',
  '99/12/31',
  '26/12/22',
  '115/02/30',
  '2026/01/05',
  '',
  null,
]

const A = '2026-01-05'
const B = '2010-12-31'
const C = '1937-12-22'
const D = '2026-02-30'

const noRetryOptions = { maxAttempts: 1, minSpacingMs: 0 }

function mockJsonResponse(payload, { ok = true, status = 200 } = {}) {
  return {
    ok,
    status,
    json: async () => payload,
  }
}

describe('ROC date 9-input base-parity matrix (exact e5f08851 behavior)', () => {
  const originalFetch = global.fetch

  afterEach(() => {
    vi.useRealTimers()
    vi.restoreAllMocks()
    global.fetch = originalFetch
  })

  it('api/_lib/adapters/tpex-corporate-actions.js parseTpexDate & serializeTpexDate', () => {
    expect(NINE_INPUTS.map((v) => parseTpexDate(v))).toEqual([null, A, A, B, C, D, A, null, null])
    expect(serializeTpexDate('2026-02-30', 'roc-slash')).toBe('115/02/30')
  })

  it('api/_lib/adapters/twse-etf-split.js parseRocDate', () => {
    expect(NINE_INPUTS.map((v) => parseTwseEtfSplitRocDate(v))).toEqual([
      null,
      A,
      null,
      B,
      C,
      D,
      null,
      null,
      null,
    ])
  })

  it('api/_lib/meeting-date.js tokenizeHeadline date token', () => {
    const toIso = makeMeetingDateToIso('2026-12-31')
    const actual = NINE_INPUTS.map((v) => {
      if (v == null) return null
      const tok = tokenizeHeadline(v, [], 'conference', toIso).find((t) => t.type === 'D')
      return tok ? (tok.date === undefined ? 'EMPTY_DATE_TOKEN' : tok.date) : null
    })
    expect(actual).toEqual([A, A, null, null, null, 'EMPTY_DATE_TOKEN', A, null, null])
  })

  it('api/_lib/twse-market-data.js normalizeTwseDate via fetchListedStocksCatalog', async () => {
    const actual = []
    for (const v of NINE_INPUTS) {
      if (v === null) {
        // Non-string 出表日期 is rejected by isCatalogPayload; verify null via normalizeRequestedDate
        const res = await fetchListedStocksCatalog({
          fetchImpl: async () => mockJsonResponse([]),
          retryOptions: noRetryOptions,
        })
        expect(res).toEqual([])
        actual.push(null)
        continue
      }
      const rows = await fetchListedStocksCatalog({
        fetchImpl: async () =>
          mockJsonResponse([
            {
              公司代號: '2330',
              公司名稱: '台積電',
              公司簡稱: '台積電',
              出表日期: v,
              產業別: '24',
              上市日期: v,
            },
          ]),
        retryOptions: noRetryOptions,
      })
      actual.push(rows[0]?.date ?? null)
    }
    expect(actual).toEqual([null, A, A, B, C, D, A, null, null])
  })

  it('api/_lib/valuation-official-b1.js officialDate', () => {
    expect(NINE_INPUTS.map((v) => officialDate(v))).toEqual([
      A,
      A,
      A,
      null,
      null,
      null,
      A,
      null,
      null,
    ])
  })

  it('api/event-calendar.js parseRocDateString & extractIsoDateFromText', () => {
    const base = new Date('2026-12-31T00:00:00Z')
    expect(NINE_INPUTS.map((v) => parseRocDateString(v))).toEqual([
      null,
      null,
      A,
      null,
      null,
      null,
      null,
      null,
      null,
    ])
    expect(NINE_INPUTS.map((v) => extractIsoDateFromText(v ?? '', base))).toEqual([
      A,
      A,
      null,
      B,
      C,
      '2026-02-28',
      A,
      null,
      null,
    ])
  })

  it('api/finmind.js parseTwseRocDate via TWSE STOCK_DAY fallback', async () => {
    const actual = []
    for (const v of NINE_INPUTS) {
      global.fetch = vi.fn(async (url) => {
        if (String(url).includes('STOCK_DAY')) {
          return mockJsonResponse({
            stat: 'OK',
            data: [[v, '1,000', '100,000', '100', '101', '99', '100', '+1', '10']],
          })
        }
        return mockJsonResponse({}, { ok: false, status: 503 })
      })
      let body = null
      const req = {
        method: 'GET',
        query: {
          dataset: 'price',
          code: '2330',
          start_date: '1900-01-01',
          end_date: '4000-12-31',
        },
        headers: {},
      }
      const res = {
        setHeader() {},
        status() {
          return this
        },
        json(payload) {
          body = payload
          return this
        },
      }
      await finmindHandler(req, res)
      actual.push(body?.data?.[0]?.date ?? '')
    }
    expect(actual).toEqual([A, A, '', B, C, D, '3937-01-05', '', ''])
  })

  it('scripts/lib/official-corporate-actions.mjs parseRwdDate', () => {
    expect(NINE_INPUTS.map((v) => parseRwdDate(v))).toEqual([A, A, A, B, C, null, A, null, null])
  })

  it('scripts/lib/podcast-official-close.mjs rocToIso', () => {
    expect(NINE_INPUTS.map((v) => podcastCloseRocToIso(v))).toEqual([
      '',
      '',
      A,
      '',
      '',
      '',
      '',
      '',
      '',
    ])
  })

  it('src/lib/dataAdapters/twseOfficialUtils.js normalizeOfficialDate', () => {
    expect(NINE_INPUTS.map((v) => normalizeOfficialDate(v))).toEqual([
      A,
      A,
      A,
      B,
      C,
      D,
      A,
      null,
      null,
    ])
  })

  it('src/lib/dataAdapters/twseShareholdingAdapter.js normalizeOfficialDate via declaredAt', async () => {
    const actual = []
    for (const v of NINE_INPUTS) {
      global.fetch = vi.fn().mockResolvedValue(
        mockJsonResponse({
          stat: 'OK',
          date: '20260511',
          data: [
            ['2330', '台積電', 'TW0002330008', '1000', '500', '500', '50', '50', '100', '0', '', v],
          ],
        })
      )
      const rows = await fetchShareholdingFromOfficial('2330', {
        startDate: '2026-05-11',
        endDate: '2026-05-11',
        market: 'listed',
        retryOptions: noRetryOptions,
      })
      actual.push(rows[0]?.declaredAt ?? null)
    }
    expect(actual).toEqual([A, A, A, B, C, D, A, null, null])
  })

  it('src/lib/reportUtils.js normalizeReportDateKey', () => {
    expect(NINE_INPUTS.map((v) => normalizeReportDateKey(v ?? ''))).toEqual([
      '2026/01/05',
      '2026/01/05',
      '',
      '',
      '',
      '',
      '2026/01/05',
      '',
      '',
    ])
  })

  it('src/lib/tradeParseUtils.js normalizeDateCandidate (keeps 26/12/22 as 2026/12/22)', () => {
    const actual = NINE_INPUTS.map((v) => {
      const r1 = normalizeTradeParseResult(
        {
          trades: [
            { code: '2330', name: '台積電', action: '買進', qty: 1000, price: 100, date: v },
          ],
        },
        '2026/12/31'
      )
      const r2 = normalizeTradeParseResult(
        {
          trades: [
            { code: '2330', name: '台積電', action: '買進', qty: 1000, price: 100, date: v },
          ],
        },
        '2026/12/30'
      )
      return r1.trades[0]?.date !== r2.trades[0]?.date ? null : (r1.trades[0]?.date ?? null)
    })
    expect(actual).toEqual([
      '2026/01/05',
      '2026/01/05',
      '2026/01/05',
      '2010/12/31',
      '2026/12/22',
      null,
      '2026/01/05',
      null,
      null,
    ])
  })
})

describe('Report M1–M5 exact base-parity regressions', () => {
  const originalFetch = global.fetch

  afterEach(() => {
    vi.useRealTimers()
    vi.restoreAllMocks()
    global.fetch = originalFetch
  })

  it('M1: one invalid ROC date row does not fail the TPEx daily close batch', async () => {
    const map = await fetchTpexDailyClose('2026-01-05', {
      fetchImpl: async () =>
        mockJsonResponse([
          { Code: 'A', Date: '1150105', Close: '10' },
          { Code: 'B', Date: '1150230', Close: '20' },
        ]),
    })
    expect(map).toEqual(new Map([['A', 10]]))
  })

  it('M2: invalid ROC query date keeps 2026-02-30 and never matches today or other dates', async () => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2027-01-02T04:00:00Z'))

    const options = { startDate: '115/02/30', endDate: '115/02/30' }
    expect(resolveQueryDate(options)).toBe('2026-02-30')
    expect(isWithinRequestedRange('2027-01-02', options)).toBe(false)

    global.fetch = vi.fn().mockResolvedValue(
      mockJsonResponse([
        {
          Date: '1151231',
          Code: '2330',
          Name: '台積電',
          PEratio: '20',
          DividendYield: '2.5',
          PBratio: '5',
        },
      ])
    )
    const rows = await fetchValuationFromOfficial('2330', {
      ...options,
      market: 'listed',
      retryOptions: noRetryOptions,
    })
    expect(rows).toEqual([])
  })

  it('M3: official response with 115/02/30 is never relabeled onto queryDate 2026-02-27', async () => {
    global.fetch = vi.fn().mockResolvedValue(
      mockJsonResponse({
        stat: 'OK',
        date: '115/02/30',
        data: [
          ['2330', '台積電', 'TW0002330008', '1000', '500', '500', '50', '50', '100', '0', '', ''],
        ],
      })
    )
    const shareRows = await fetchShareholdingFromOfficial('2330', {
      market: 'listed',
      startDate: '2026-02-27',
      endDate: '2026-02-27',
      retryOptions: noRetryOptions,
    })
    expect(shareRows).toEqual([])

    global.fetch = vi.fn().mockResolvedValue(
      mockJsonResponse({
        stat: 'ok',
        date: '115/02/30',
        tables: [
          {
            date: '115/02/30',
            fields: ['股票代號', '名稱', '本益比', '每股股利', '殖利率(%)', '股價淨值比'],
            data: [['6488', '環球晶', '15', '5', '2.5', '3']],
          },
        ],
      })
    )
    const valRows = await fetchValuationFromOfficial('6488', {
      market: 'otc',
      startDate: '2026-02-27',
      endDate: '2026-02-27',
      retryOptions: noRetryOptions,
    })
    expect(valRows).toEqual([])
  })

  it('M4: expired attention and disposition notices with 1150230 / 115/02/30 stay inactive', async () => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2027-01-02T04:00:00Z'))

    global.fetch = vi.fn(async (url) => {
      const s = String(url)
      if (s.includes('notice')) {
        return mockJsonResponse([{ Code: '2330', Date: '1150230', Reason: '樣本' }])
      }
      if (s.includes('punish')) {
        return mockJsonResponse([
          { Code: '2330', DispositionPeriod: '115/02/18~115/02/30', Reason: '樣本' },
        ])
      }
      return mockJsonResponse([])
    })

    const riskRows = await fetchRiskFromOfficial('2330', {
      market: 'listed',
      retryOptions: noRetryOptions,
    })
    const dossier = buildHoldingDetailDossier({
      code: '2330',
      holdings: [{ code: '2330', name: '台積電', qty: 1000, cost: 500, price: 600 }],
      dossier: { finmind: { risk: riskRows } },
    })
    expect(dossier.risk.active).toEqual([])
  })

  it('M5: invalid ROC leap-day headlines stay null and are never re-parsed as yearless dates', () => {
    expect(
      readMeetingDate('示例法說會116/ 2/29登場', {
        aliases: ['示例'],
        kind: 'conference',
        toIso: makeMeetingDateToIso('2027-01-02'),
      })
    ).toBeNull()
    expect(
      readMeetingDate('示例法說會112/ 2/29登場', {
        aliases: ['示例'],
        kind: 'conference',
        toIso: makeMeetingDateToIso('2024-02-01'),
      })
    ).toBeNull()
  })
})
