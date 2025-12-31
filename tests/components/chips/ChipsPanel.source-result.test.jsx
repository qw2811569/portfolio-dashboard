import { completeFixture } from '../../fixtures/chips-complete-day.js'
// @ts-check
// @vitest-environment jsdom
import { beforeEach, afterEach, expect, it, vi } from 'vitest'
import { cleanup, render, screen, waitFor } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { reasonProductionPayload, WINDOW } from '../../fixtures/chipsReasonProduction.mjs'
import { ChipsPanel } from '../../../src/components/chips/ChipsPanel.jsx'

beforeEach(() => {
  const values = new Map()
  localStorage.getItem.mockImplementation((key) => values.get(key) ?? null)
  localStorage.setItem.mockImplementation((key, value) => values.set(key, String(value)))
  localStorage.clear.mockImplementation(() => values.clear())
})

// #1109 FIX3: the hook reuses a stored holdings row only on its own current-aggregation domain
// (decision 2026-10-11 §2.1 第 3 點). Literal v2 domain for last-good fixtures.
function currentCoreDomain(code, day) {
  return {
    schemaVersion: 1,
    snapshotDay: day,
    code,
    requestedStartDate: day,
    requestedEndDate: day,
    aggregationVersion: 'chips-core-v2',
    includePriceSanity: false,
    priceStartDate: null,
    priceEndDate: null,
    priceAggregationVersion: 'chips-price-sanity-v1',
  }
}
const complete = { status: 'ok', isPartial: false, source: 'twse', freshness: 'live', errors: [] }
const base = {
  inst: 0,
  margin: 0,
  big: 1,
  verdict: '集中',
  tone: 'cta',
  status: 'ok',
  sources: { institutional: complete, margin: complete },
}
function mount(rows, sectorPayload = {}) {
  vi.stubGlobal(
    'fetch',
    vi.fn(async () => ({
      ok: true,
      status: 200,
      json: async () => ({
        date: '2026-06-10',
        holdings: rows,
        provenance: {
          status: 'live',
          portfolioId: 'me',
          resolvedTradingDay: '2026-06-09',
          version: 'fixture-v1',
          coverage: { requested: rows.length, resolved: rows.length },
        },
        meta: { status: 'ok', snapshotDate: '2026-06-09' },
        ...sectorPayload,
      }),
    }))
  )
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  return render(
    <QueryClientProvider client={queryClient}>
      <ChipsPanel
        portfolioId="me"
        resolvedTradingDay={sectorPayload.date}
        holdings={rows.map((r) => ({ code: r.code, name: r.code, kind: 'stock' }))}
      />
    </QueryClientProvider>
  )
}
afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
  localStorage.clear()
})

it('#1385 non-DC core gaps stay incomplete; verified TDCC-only remains disjoint', async () => {
  mount([
    {
      ...base,
      code: '2330',
      status: 'partial',
      sources: {
        ...base.sources,
        institutional: {
          ...complete,
          status: 'partial',
          isPartial: true,
          errors: [{ reason: 'shape-mismatch' }],
        },
      },
    },
    {
      ...base,
      code: '2454',
      status: 'partial',
      big: null,
      sources: { ...base.sources, margin: { ...complete, status: 'partial', isPartial: true } },
    },
    completeFixture({ ...base, code: '2308', status: 'partial', big: null }, '2026-06-09'),
    {
      ...base,
      code: '2317',
      status: 'partial',
      big: null,
      sources: { institutional: 'ok', margin: 'ok' },
    },
    { ...base, code: '6505', status: 'fetch_failed', sources: {} },
  ])
  await waitFor(() =>
    expect(screen.getByTestId('chips-holdings-footnote')).toHaveTextContent('4 檔籌碼資料未齊。')
  )
  expect(screen.getByTestId('chips-holdings-footnote')).toHaveTextContent(
    '1 檔大戶資料補齊中（TDCC 週更）。'
  )
  expect(screen.getByTestId('chips-holdings-footnote')).toHaveTextContent('4 檔籌碼資料未齊')
  expect(screen.queryAllByTestId(/^chips-source-/)).toHaveLength(0)
  expect(screen.getByTestId('chip-holding-row-2330')).toHaveTextContent('推估')
})
it('#1385 legacy and FinMind HTTP rows cannot claim verified DC metrics', async () => {
  mount([
    {
      ...base,
      code: '2330',
      sources: {
        ...base.sources,
        institutional: {
          ...complete,
          status: 'fallback',
          source: 'finmind',
          freshness: 'fallback',
          fallbackReason: 'twse-failed',
        },
      },
    },
    { ...base, code: '2454', sources: { institutional: 'ok', margin: 'ok' } },
  ])
  await waitFor(() =>
    expect(screen.getByTestId('chip-holding-row-2330')).toHaveTextContent('資料未齊')
  )
  const footnote = screen.getByTestId('chips-holdings-footnote')
  expect(footnote).toHaveTextContent('2 檔籌碼資料未齊')
  expect(footnote).not.toHaveTextContent('來源完整度未確認')
  expect(footnote).not.toHaveTextContent('大戶資料補齊中')
  expect(screen.getByTestId('chip-holding-row-2330')).toHaveTextContent('資料未齊')
})
it('#1385 raw reason/URL never leaks; non-DC HTTP row is not persisted or revived', async () => {
  const row = {
    ...base,
    code: '2330',
    coreBuild: { domain: currentCoreDomain('2330', '2026-06-10') },
    status: 'partial',
    sources: {
      ...base.sources,
      institutional: {
        ...complete,
        status: 'partial',
        isPartial: true,
        errors: [{ date: '2026-06-09', reason: 'https://secret.example/token?bearer=secret' }],
      },
    },
  }
  const view = mount([JSON.parse(JSON.stringify(row))])
  await waitFor(() =>
    expect(screen.getByTestId('chips-holdings-footnote')).toHaveTextContent('1 檔籌碼資料未齊。')
  )
  expect(document.body.textContent).not.toContain('secret')
  const saved = JSON.parse(localStorage.getItem('pf-chips-overview-lkg-v1') || '{}')
  expect(saved).toEqual({}) // no DC rows or reusable sections: nothing is persisted
  view.unmount()
  vi.stubGlobal(
    'fetch',
    vi.fn(async () => ({
      ok: true,
      status: 200,
      json: async () => ({
        // A real server response always carries the request day (api/chips-overview.js);
        // server-today LKG is only borrowed for that same day (#1335 PR-C J2).
        date: '2026-06-10',
        holdings: [],
        provenance: {
          status: 'degraded',
          portfolioId: 'me',
          resolvedTradingDay: '2026-06-09',
          version: 'offline-fixture',
          coverage: { requested: 1, resolved: 0 },
        },
        meta: { status: 'degraded' },
      }),
    }))
  )
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  render(
    <QueryClientProvider client={client}>
      <ChipsPanel portfolioId="me" holdings={[{ code: '2330', kind: 'stock' }]} />
    </QueryClientProvider>
  )
  await waitFor(() =>
    expect(screen.getByTestId('chips-holdings-footnote')).toHaveTextContent('1 檔籌碼資料未齊')
  )
})

it('F2 duplicate holding codes count once across core, TDCC-only and failures', async () => {
  const core = {
    ...base,
    code: '2330',
    status: 'partial',
    big: null,
    sources: { ...base.sources, margin: { status: 'empty', isPartial: false, errors: [] } },
  }
  const tdcc = completeFixture(
    { ...base, code: '2454', status: 'partial', big: null },
    '2026-06-09'
  )
  const failed = {
    ...base,
    code: '6505',
    status: 'fetch_failed',
    inst: null,
    margin: null,
    big: null,
  }
  mount([core, core, tdcc, tdcc, failed, failed])
  await waitFor(() =>
    expect(screen.getByTestId('chips-holdings-footnote')).toHaveTextContent('2 檔籌碼資料未齊。')
  )
  const footnote = screen.getByTestId('chips-holdings-footnote')
  expect(footnote).toHaveTextContent('1 檔大戶資料補齊中（TDCC 週更）。')
  expect(footnote).toHaveTextContent('2 檔籌碼資料未齊')
  expect(footnote).not.toHaveTextContent('4 檔')
  expect(footnote).not.toHaveTextContent('來源暫時無法取得')
  expect(screen.queryAllByTestId(/^chips-source-/)).toHaveLength(0)
})

// #1525: consumer is the real mounted panel + hook, not an extracted helper.
it.each([
  ['shape_mismatch', '抓取失敗'],
  ['upstream_payload_malformed', '抓取失敗'],
  ['upstream_schema_error', '抓取失敗'],
  ['missing_close', '沒有可用資料'],
  ['missing_t86', '沒有可用資料'],
  ['no_joined_rows', '沒有可用資料'],
  ['future_runtime_code', '原因不明'],
])(
  'production fixture %s survives builder and adapter with distinct consumer copy',
  async (reason, copy) => {
    const payload = await reasonProductionPayload(reason)
    expect(payload.sectorFlow.provenance.contributingDates.expected).toEqual(WINDOW)
    expect(payload.sectorFlow.provenance.contributingDates.dropped).toEqual([
      { date: WINDOW[0], reason },
    ])
    mount(payload.holdings, payload)
    const note = await screen.findByTestId('chips-flow-coverage-note')
    expect(note.textContent).toBe(
      `近 5 個交易日只有 4 天有資料（6/4 ${copy}）${reason === 'no_joined_rows' ? '；本期有 2 檔股票至少一天資料不齊' : ''}`
    )
    expect(note.textContent).not.toMatch(/[A-Za-z_]/)
    expect(document.body.textContent).not.toContain(reason)
    expect(document.querySelector('.chips-ink-hero-kicker').textContent).toBe('近 5 個交易日判讀')
    expect(document.querySelector('.chips-ink-hero-body').textContent).toBe(
      '你的 1 個持倉族群近 5 個交易日都在上市資金流入側。橘點代表你有持倉，先看它們是否集中在軸線右邊。'
    )
  }
)
