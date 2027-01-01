// @ts-check
// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createSourceResult } from '../../../../src/lib/dataAdapters/sourceAdapter.js'
import {
  classifyChipRecordGap,
  classifyChipSourceResult,
} from '../../../../src/lib/chipsSourceResult.js'

const io = vi.hoisted(() => ({ inst: vi.fn(), margin: vi.fn(), tdcc: vi.fn() }))
// Only the producer boundary is replaced: official wrappers and builder are real.
vi.mock('../../../../api/_lib/twse-market-data.js', async (original) => ({
  ...(await original()),
  fetchInstitutionalInvestorsDeduped: io.inst,
  fetchMarginTradingBalancesDeduped: io.margin,
}))
vi.mock('../../../../src/lib/dataAdapters/tdccLargeHolderAdapter.js', () => ({
  getTdccHoldingRowsForStock: io.tdcc,
}))
import {
  buildHoldingChipRecord,
  recordHasUsableCoreSignals,
} from '../../../../api/_lib/chips/build-record.js'
import { collectChipsSnapshots } from '../../../../api/cron/collect-chips.js'

const dates = ['2026-06-01', '2026-06-02', '2026-06-03', '2026-06-04', '2026-06-05', '2026-06-08']
const calendarDates = [
  '2026-06-01',
  '2026-06-02',
  '2026-06-03',
  '2026-06-04',
  '2026-06-05',
  '2026-06-06',
  '2026-06-07',
  '2026-06-08',
]
const options = {
  date: dates[5],
  startDate: dates[0],
  endDate: dates[5],
  includePriceSanity: false,
}
const complete = { status: 'ok', isPartial: false }
const full = {
  status: 'ok',
  inst: 0,
  margin: 0,
  big: 0,
  sources: { institutional: complete, margin: complete },
}
const result = (data, metadata = {}, provenance = {}) =>
  createSourceResult(
    data,
    { source: 'twse', freshness: 'live', fetchedAt: '2026-06-06T10:00:00Z', ...provenance },
    metadata
  )

beforeEach(() => {
  vi.clearAllMocks()
  io.inst.mockImplementation(async (date) => [
    { date, code: '2330', foreignNet: 1000, investmentTrustNet: 0, dealerNet: 0, totalNet: 1000 },
  ])
  io.margin.mockImplementation(async (date) => [
    { date, code: '2330', marginBalance: 100 + dates.indexOf(date), shortBalance: 1 },
  ])
  io.tdcc.mockResolvedValue([
    { date: '2026-05-29', HoldingSharesLevel: 15, percent: 51 },
    { date: '2026-05-22', HoldingSharesLevel: 15, percent: 50 },
    { date: '2026-05-15', HoldingSharesLevel: 15, percent: 49 },
  ])
})
afterEach(() => vi.restoreAllMocks())

describe('F2 real wrapper → builder → persisted snapshot', () => {
  it('range partial retains exact errors, metrics/window, JSON and finite core usability', async () => {
    const clean = await buildHoldingChipRecord('2330', options)
    expect(clean.status).toBe('ok')
    expect(clean.sources.institutional).toMatchObject({ status: 'ok', isPartial: false })
    expect(clean.sources.margin).toMatchObject({ status: 'ok', isPartial: false })
    expect(classifyChipRecordGap(clean)).toBeNull()
    io.inst.mockImplementation(async (date) => {
      if (date === dates[0])
        throw Object.assign(new Error('shape-mismatch'), { reason: 'shape-mismatch' })
      return [
        {
          date,
          code: '2330',
          foreignNet: 1000,
          investmentTrustNet: 0,
          dealerNet: 0,
          totalNet: 1000,
        },
      ]
    })
    const record = await buildHoldingChipRecord('2330', options)
    expect(record.status).toBe('partial')
    expect(record.sources.institutional).toMatchObject({
      status: 'partial',
      freshness: 'fallback',
      isPartial: true,
      errors: [{ date: dates[0], reason: 'shape-mismatch' }],
    })
    expect([record.inst, record.margin, record.big]).toEqual([clean.inst, clean.margin, clean.big])
    expect(record.asOf).toEqual(clean.asOf)
    expect(record.asOfWindow).toEqual(clean.asOfWindow)
    expect(recordHasUsableCoreSignals(record)).toBe(true)
    let stored
    const summary = await collectChipsSnapshots({
      trackedStocks: [{ code: '2330', name: '台積電' }],
      ...options,
      buildRecord: buildHoldingChipRecord,
      writeSnapshot: async (_date, payload) => {
        stored = JSON.parse(JSON.stringify(payload))
      },
      pruneSnapshots: async () => ({ deleted: [] }),
      pauseMs: 0,
      logger: { info() {}, warn() {}, error() {} },
    })
    expect(summary.succeeded).toBe(1)
    expect(stored.holdings['2330'].sources).toEqual(record.sources)
  })
  it('typed rejection resolves a real single-day wrapper to failed, not transport ok', async () => {
    io.inst.mockRejectedValue(
      Object.assign(new Error('shape-mismatch'), { reason: 'shape-mismatch' })
    )
    const record = await buildHoldingChipRecord('2330', {
      ...options,
      startDate: dates[5],
      market: 'listed',
    })
    expect(record.sources.institutional.status).toBe('failed')
    expect(record.sources.institutional.errors).not.toHaveLength(0)
    expect(record.inst).toBeNull()
    expect(record.big).not.toBeNull()
  })
  it('real auto/range margin rejection remains attributed while sibling inst survives', async () => {
    io.margin.mockRejectedValue(new Error('shape-mismatch'))
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => {
        throw new Error('shape-mismatch')
      })
    )
    try {
      const record = await buildHoldingChipRecord('2330', options)
      expect(record.sources.margin.status).toBe('failed')
      expect(record.margin).toBeNull()
      expect(record.inst).not.toBeNull()
    } finally {
      vi.unstubAllGlobals()
    }
  })
  it('F1 TWSE failed range reaches record and persisted snapshot with coverage', async () => {
    io.margin.mockImplementation(async (date) => {
      if (date === dates[0])
        throw Object.assign(new Error('bad schema'), { reason: 'shape-mismatch' })
      return [{ date, code: '2330', marginBalance: 100, shortBalance: 1 }]
    })
    const listedOptions = { ...options, market: 'listed' }
    const record = await buildHoldingChipRecord('2330', listedOptions)
    expect(record.margin).toBeNull()
    expect(record.inst).not.toBeNull()
    expect(recordHasUsableCoreSignals(record)).toBe(false)
    expect(record.sources.margin).toMatchObject({
      status: 'failed',
      errors: [{ date: dates[0], reason: 'shape-mismatch' }],
      rangeCoverage: {
        source: 'twse',
        requestedDays: calendarDates,
        failed: [dates[0]],
        stopReason: 'failfast',
      },
    })
    let stored
    await collectChipsSnapshots({
      trackedStocks: [
        { code: '2330', name: '台積電' },
        { code: '2454', name: '聯發科' },
      ],
      ...listedOptions,
      buildRecord: (code) =>
        code === '2330' ? buildHoldingChipRecord(code, listedOptions) : { ...full, code },
      writeSnapshot: async (_date, payload) => {
        stored = JSON.parse(JSON.stringify(payload))
      },
      pruneSnapshots: async () => ({ deleted: [] }),
      pauseMs: 0,
      logger: { info() {}, warn() {}, error() {} },
    })
    expect(stored.holdings['2330'].sources.margin).toEqual(record.sources.margin)
  })
  it('Claude D1 production auto: TWSE probe failure is not a core gap in complete TPEx rows', async () => {
    for (const mock of [io.inst, io.margin]) {
      mock.mockImplementation(async (date) => {
        if (date === dates[2])
          throw Object.assign(new Error('bad schema'), { reason: 'shape-mismatch' })
        return []
      })
    }
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input) => {
        const url = new URL(String(input))
        const date = String(url.searchParams.get('date') || '').replaceAll('/', '-')
        let row
        if (url.pathname.endsWith('/margin/balance')) {
          row = Array.from({ length: 20 }, () => '0')
          row[0] = '8299'
          row[1] = '群聯'
          row[2] = String(99 + dates.indexOf(date))
          row[6] = String(100 + dates.indexOf(date))
          row[14] = '1'
        } else if (url.pathname.endsWith('/insti/dailyTrade')) {
          row = Array.from({ length: 24 }, () => '0')
          row[0] = '8299'
          row[1] = '群聯'
          row[10] = '1000'
          row[23] = '1000'
        } else throw new Error(`unexpected fetch ${url}`)
        const payload = { stat: 'ok', tables: [{ date: date.replaceAll('-', ''), data: [row] }] }
        return {
          ok: true,
          status: 200,
          headers: { get: () => 'application/json' },
          json: async () => payload,
          text: async () => JSON.stringify(payload),
        }
      })
    )
    try {
      const record = await buildHoldingChipRecord('8299', options)
      expect(Number.isFinite(record.inst)).toBe(true)
      expect(Number.isFinite(record.margin)).toBe(true)
      expect(record.sources.margin).toMatchObject({
        source: 'tpex',
        status: 'ok',
        isPartial: false,
        errors: [],
        rangeCoverage: { source: 'twse', errors: [{ date: dates[2], reason: 'shape-mismatch' }] },
      })
      expect(record.status).toBe('ok')
      expect(classifyChipRecordGap(record)).toBeNull()
    } finally {
      vi.unstubAllGlobals()
    }
  })
  it('real clean empty margin wrapper data:null is empty, never confirmed no-data', async () => {
    io.margin.mockResolvedValue([])
    const record = await buildHoldingChipRecord('2330', {
      ...options,
      startDate: dates[5],
      market: 'listed',
    })
    expect(record.sources.margin).toMatchObject({
      status: 'empty',
      freshness: 'live',
      isPartial: false,
      errors: [],
    })
    expect(record.margin).toBeNull()
  })
  it('complete margin source with too few rows and missing TDCC is core, never TDCC-only', async () => {
    io.tdcc.mockResolvedValue(null)
    io.margin.mockImplementation(async (date) =>
      date >= dates[4]
        ? [{ date, code: '2330', marginBalance: 100 + dates.indexOf(date), shortBalance: 1 }]
        : []
    )
    const record = await buildHoldingChipRecord('2330', options)
    expect(record.sources.margin).toMatchObject({ status: 'ok', isPartial: false })
    expect(record.margin).toBeNull()
    expect(record.big).toBeNull()
    expect(Number.isFinite(record.inst)).toBe(true)
    expect(record.status).toBe('partial')
    expect(classifyChipRecordGap(record)).toBe('core')
  })
  it('all institutional range days failing stay failed through explicit errors', async () => {
    io.inst.mockRejectedValue(
      Object.assign(new Error('shape-mismatch'), { reason: 'shape-mismatch' })
    )
    // Auto market then reads the TPEx all-stock table, which never lists 2330: answer with
    // the clean-empty day TPEx returns instead of reaching www.tpex.org.tw (#1420).
    const tpex = vi.fn(async (input) => {
      const url = new URL(String(input))
      const date = String(url.searchParams.get('date') || '').replaceAll('/', '')
      const payload = { stat: 'ok', tables: [{ date, data: [] }] }
      return {
        ok: true,
        status: 200,
        headers: { get: () => 'application/json' },
        json: async () => payload,
        text: async () => JSON.stringify(payload),
      }
    })
    vi.stubGlobal('fetch', tpex)
    try {
      const record = await buildHoldingChipRecord('2330', options)
      expect(
        tpex.mock.calls.map(([input]) => {
          const url = new URL(String(input))
          return `${url.pathname} ${url.searchParams.get('date')}`
        })
      ).toEqual(
        calendarDates.map((date) => `/www/zh-tw/insti/dailyTrade ${date.replaceAll('-', '/')}`)
      )
      expect(record.sources.institutional).toMatchObject({
        status: 'failed',
        fallbackReason: 'twse-partial',
        isPartial: true,
      })
      expect(record.sources.institutional.errors).not.toHaveLength(0)
      expect(record.inst).toBeNull()
      expect(classifyChipRecordGap(record)).toBe('core')
    } finally {
      vi.unstubAllGlobals()
    }
  })
  it('cron catastrophic record has JSON structured failures', async () => {
    let stored
    await collectChipsSnapshots({
      trackedStocks: [
        { code: '2330', name: '台積電' },
        { code: '2454', name: '聯發科' },
      ],
      ...options,
      buildRecord: async (code) => {
        if (code === '2330') throw new Error('timeout')
        return { ...full, code }
      },
      writeSnapshot: async (_date, p) => {
        stored = JSON.parse(JSON.stringify(p))
      },
      pruneSnapshots: async () => ({ deleted: [] }),
      pauseMs: 0,
      logger: { info() {}, warn() {}, error() {} },
    })
    expect(stored.holdings['2330'].sources.margin).toMatchObject({
      status: 'failed',
      errors: [{ date: null, reason: 'timeout' }],
    })
  })
})

describe('F2 classifier contract fixtures (not live FinMind evidence)', () => {
  it('complete fallback is usable; reason/errors do not override explicit nonpartial nonempty', () => {
    const source = classifyChipSourceResult({
      ...result(
        [{ date: dates[0] }],
        {},
        { source: 'finmind', freshness: 'fallback', fallbackReason: 'twse-failed' }
      ),
      isPartial: false,
      errors: [{ date: dates[0], reason: 'shape-mismatch' }],
    })
    expect(source.source.status).toBe('fallback')
    expect(source.rows).toHaveLength(1)
    expect(
      classifyChipRecordGap({ ...full, sources: { ...full.sources, institutional: source.source } })
    ).toBeNull()
  })
  it('complete fallback core with only missing big on a partial row is TDCC-only', () => {
    expect(
      classifyChipRecordGap({
        ...full,
        status: 'partial',
        big: null,
        sources: { ...full.sources, institutional: { status: 'fallback', isPartial: false } },
      })
    ).toBe('tdcc')
  })
  it('canonical errors set partial even with metadata false; direct inconsistent false respects producer', () => {
    const canonical = result([{}], {
      isPartial: false,
      errors: [{ date: dates[0], reason: 'shape-mismatch' }],
    })
    expect(canonical.isPartial).toBe(true)
    expect(classifyChipSourceResult(canonical).source.status).toBe('partial')
    expect(classifyChipSourceResult({ ...canonical, isPartial: false }).source.status).toBe('ok')
  })
  it('empty fallback without failed reason stays empty; legacy nonempty stays unknown', () => {
    expect(
      classifyChipSourceResult({
        ...result([], {}, { freshness: 'fallback', fallbackReason: 'source-switch' }),
        errors: [],
      }).source
    ).toMatchObject({ status: 'empty', freshness: 'fallback' })
    expect(classifyChipSourceResult({ data: [{}] }).source.status).toBe('unknown')
  })
  it.each([undefined, { data: {} }, { data: [1], rows: [] }, { data: null, rows: [{}] }])(
    'invalid SourceResult is isolated: %j',
    (input) => {
      expect(classifyChipSourceResult(input)).toEqual({
        rows: [],
        source: { status: 'failed', errors: [{ date: null, reason: 'invalid-source-result' }] },
      })
    }
  )
  it('missing big without a partial row is a core classification gap', () => {
    expect(classifyChipRecordGap({ ...full, big: null })).toBe('core')
  })
  it.each(['inst', 'margin'])(
    'missing %s and big cannot be TDCC-only even with confirmed complete core sources',
    (metric) => {
      expect(classifyChipRecordGap({ ...full, status: 'partial', [metric]: null, big: null })).toBe(
        'core'
      )
    }
  )
  it('empty rows with explicit errors are failed without a failure-class fallback reason', () => {
    expect(
      classifyChipSourceResult({
        data: [],
        rows: [],
        isPartial: true,
        errors: [{ date: dates[0], reason: 'http-5xx' }],
        provenance: { source: 'twse', freshness: 'fallback', fallbackReason: 'twse-partial' },
      }).source.status
    ).toBe('failed')
  })
  it('isPartial alone overrides a structured ok source and finite metrics', () => {
    expect(
      classifyChipRecordGap({
        ...full,
        sources: { ...full.sources, institutional: { status: 'ok', isPartial: true } },
      })
    ).toBe('core')
  })
  it.each(['empty', 'failed'])(
    'structured %s counts even with an ok row and finite metrics',
    (status) => {
      expect(
        classifyChipRecordGap({
          ...full,
          sources: { ...full.sources, margin: { status, isPartial: false } },
        })
      ).toBe('core')
    }
  )
  it.each(['fetch_failed', 'no_coverage', 'demo'])(
    '%s null metrics are excluded from gap counts',
    (status) => {
      expect(classifyChipRecordGap({ status, inst: null, margin: null, big: null })).toBeNull()
    }
  )
  it('unknown status with nonpartial core is not positive TDCC-only evidence', () => {
    expect(
      classifyChipRecordGap({
        ...full,
        status: 'partial',
        big: null,
        sources: { institutional: { status: 'unknown', isPartial: false }, margin: complete },
      })
    ).toBe('core')
  })
  it('empty fallback with a failure reason is failed without canonical synthesized errors', () => {
    expect(
      classifyChipSourceResult({
        data: [],
        rows: [],
        isPartial: false,
        errors: [],
        provenance: { source: 'twse', freshness: 'fallback', fallbackReason: 'twse-failed' },
      })
    ).toEqual({
      rows: [],
      source: {
        status: 'failed',
        source: 'twse',
        freshness: 'fallback',
        fallbackReason: 'twse-failed',
        isPartial: false,
        errors: [],
      },
    })
  })
  it('missing isPartial stays unknown despite valid source and freshness', () => {
    expect(
      classifyChipSourceResult({
        data: [{}],
        rows: [{}],
        errors: [],
        provenance: { source: 'twse', freshness: 'live' },
      }).source.status
    ).toBe('unknown')
  })
  it('LOCK unknown exemption is narrow, explicit core gaps take precedence, TDCC-only needs positive evidence', () => {
    const legacy = { institutional: 'ok', margin: 'ok' }
    expect(classifyChipRecordGap({ ...full, sources: legacy })).toBeNull()
    expect(classifyChipRecordGap({ ...full, status: 'partial', sources: legacy, big: null })).toBe(
      'core'
    )
    expect(classifyChipRecordGap({ ...full, status: 'partial', big: null })).toBe('tdcc')
    expect(classifyChipRecordGap({ ...full, status: 'partial' })).toBe('core')
    expect(
      classifyChipRecordGap({
        ...full,
        sources: { ...full.sources, institutional: { ...complete, status: 'partial' } },
      })
    ).toBe('core')
    expect(
      classifyChipRecordGap({
        ...full,
        status: 'partial',
        big: null,
        sources: { institutional: { status: 'ok' }, margin: complete },
      })
    ).toBe('core')
    expect(classifyChipRecordGap({ ...full, status: 'fetch_failed' })).toBeNull()
  })
})

it('F2 unsupported provenance remains unknown and nonserializable rows stay isolated', () => {
  expect(
    classifyChipSourceResult({
      ...result([{}]),
      provenance: { source: 'invented', freshness: 'live' },
    }).source.status
  ).toBe('unknown')
  expect(
    classifyChipSourceResult({
      ...result([{}]),
      provenance: { source: 'twse', freshness: 'invented' },
    }).source.status
  ).toBe('unknown')
  const circular = {}
  circular.self = circular
  expect(classifyChipSourceResult({ data: [circular], rows: [circular] }).source.status).toBe(
    'failed'
  )
})
