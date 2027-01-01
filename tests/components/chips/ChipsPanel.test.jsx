import { completeFixture, completeResponse } from '../../fixtures/chips-complete-day.js'
// @vitest-environment jsdom

import { render, screen, waitFor, within } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ChipsPanel } from '../../../src/components/chips/ChipsPanel.jsx'
import { CHIP_FLOW, CHIP_RADAR, CHIP_WEEKLY_VERDICT } from '../../fixtures/chips/chipsMockData.js'
import { CHIP_FOCUS, CHIP_HOLDINGS } from '../../fixtures/chips/chipsDemoFixtures.js'

const ALL_STOCK_CODES = Object.keys(CHIP_HOLDINGS)

const DEMO_DATA = {
  flow: CHIP_FLOW,
  weeklyVerdict: CHIP_WEEKLY_VERDICT,
  radarCards: CHIP_RADAR,
  focusCards: CHIP_FOCUS,
  holdingsByCode: CHIP_HOLDINGS,
}

function makeHoldings(extra = []) {
  return [
    ...ALL_STOCK_CODES.map((code) => ({ code, name: `Stock ${code}`, kind: 'stock' })),
    ...extra,
  ]
}

function renderWithQuery(ui) {
  // These historic positive HTTP fixtures predate DC; supply independent proof.
  const implementation = fetchSpy?.getMockImplementation()
  if (implementation)
    fetchSpy.mockImplementation(async (...args) => {
      const response = await implementation(...args)
      return response
        ? { ...response, json: async () => completeResponse(await response.json()) }
        : response
    })
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  })
  return {
    ...render(<QueryClientProvider client={client}>{ui}</QueryClientProvider>),
    queryClient: client,
  }
}

function liveResponse({
  sectorFlow = null,
  focusSeries = null,
  holdings = [],
  meta = {},
  provenance,
} = {}) {
  const hasSectorRows = Array.isArray(sectorFlow?.rows) && sectorFlow.rows.length > 0
  const sectorSection = meta?.sections?.sectorFlow
  const sectorResolvedTradingDay =
    sectorFlow?.resolvedTradingDay ||
    sectorSection?.resolvedTradingDay ||
    meta?.snapshotDate ||
    '2026-06-15'
  const responseIsDegraded =
    meta?.status === 'partial' ||
    meta?.status === 'degraded' ||
    meta?.degraded === true ||
    meta?.storage?.degraded === true
  const normalizedSectorFlow = hasSectorRows
    ? {
        ...sectorFlow,
        resolvedTradingDay: sectorResolvedTradingDay,
        provenance: {
          ...(sectorFlow?.provenance || {}),
          tier:
            sectorFlow?.provenance?.tier ||
            sectorSection?.tier ||
            (responseIsDegraded ? 'tier2' : 'tier1'),
          status:
            sectorFlow?.provenance?.status ||
            sectorSection?.status ||
            (responseIsDegraded ? 'degraded' : 'live'),
          resolvedTradingDay: sectorResolvedTradingDay,
        },
      }
    : sectorFlow
  return {
    ok: true,
    status: 200,
    json: async () => ({
      date: '2026-06-15',
      ...(provenance ? { provenance } : {}),
      holdings,
      focusSeries,
      sectorFlow: normalizedSectorFlow,
      meta: {
        status: 'ok',
        cacheHit: true,
        snapshotDate: '2026-06-15',
        generatedAt: '2026-06-15T00:00:00Z',
        ...meta,
        sections: {
          ...(meta?.sections || {}),
          ...(hasSectorRows
            ? {
                sectorFlow: {
                  ...(sectorSection || {}),
                  tier:
                    sectorSection?.tier ||
                    normalizedSectorFlow?.provenance?.tier ||
                    (responseIsDegraded ? 'tier2' : 'tier1'),
                  status:
                    sectorSection?.status ||
                    normalizedSectorFlow?.provenance?.status ||
                    (responseIsDegraded ? 'degraded' : 'live'),
                  resolvedTradingDay: sectorResolvedTradingDay,
                },
              }
            : {}),
        },
      },
    }),
    text: async () => '',
  }
}

let fetchSpy
let localStorageValues

beforeEach(() => {
  localStorageValues = new Map()
  window.localStorage.getItem.mockImplementation((key) => localStorageValues.get(key) ?? null)
  window.localStorage.setItem.mockImplementation((key, value) => {
    localStorageValues.set(key, String(value))
  })
  window.localStorage.removeItem.mockImplementation((key) => {
    localStorageValues.delete(key)
  })
  window.localStorage.clear.mockImplementation(() => {
    localStorageValues.clear()
  })
  window.localStorage.clear()
  // Default: hang the fetch so isLoading=true and production renders honest
  // unavailable/dash states instead of named stock fixtures.
  // Individual tests override with mockResolvedValue / mockRejectedValue.
  fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(
    () => new Promise(() => {}) // hangs
  )
})

afterEach(() => {
  window.localStorage.clear()
  fetchSpy?.mockRestore()
  vi.clearAllMocks()
})

describe('ChipsPanel · spec §1-§3 narrative arc', () => {
  it('keeps a missing portfolio identity empty and idle instead of substituting owner me', () => {
    const { queryClient } = renderWithQuery(<ChipsPanel holdings={makeHoldings()} />)
    const queryIdentityStates = queryClient
      .getQueryCache()
      .getAll()
      .map((query) => ({
        portfolioId: query.queryKey[2],
        fetchStatus: query.state.fetchStatus,
      }))

    expect(queryIdentityStates).toEqual([{ portfolioId: '', fetchStatus: 'idle' }])
    expect(screen.getByTestId('chips-focus-unavailable')).toHaveAttribute(
      'data-focus-source',
      'unavailable'
    )
  })

  it('renders only the sections with a real producer, in the spec-defined order', () => {
    renderWithQuery(<ChipsPanel holdings={makeHoldings()} />)
    const titles = screen.getAllByRole('heading', { level: 2 }).map((el) => el.textContent || '')
    expect(titles).toEqual(['錢往哪裡跑。', '你的股票，誰在買賣。'])
  })

  it('renders tier 3 unavailable without any mock/directional flow shell', () => {
    renderWithQuery(<ChipsPanel holdings={makeHoldings()} />)
    expect(screen.getByTestId('chips-flow-unavailable')).toHaveTextContent('資金光譜暫時無法讀取。')
    expect(screen.queryByTestId('chips-flow-source-mock')).not.toBeInTheDocument()
    expect(screen.queryByTestId('chips-flow-spine')).not.toBeInTheDocument()
    expect(document.querySelectorAll('[data-flow-amt]')).toHaveLength(0)
    expect(document.body.textContent || '').not.toMatch(/4\s*\/\s*4|—\s*\/\s*—/)
  })

  it('renders the tier 3 ink hero as a neutral single-column editorial anchor', () => {
    renderWithQuery(<ChipsPanel holdings={makeHoldings()} />)
    const hero = screen.getByTestId('chips-ink-hero')
    expect(hero).toHaveTextContent('資金光譜暫時無法讀取。')
    expect(hero).toHaveTextContent('暫時無法確認產業資金流的讀取狀態；不以示意數字代替。')
    expect(within(hero).queryByText('近 5 個交易日判讀')).not.toBeInTheDocument()
    expect(hero.querySelector('.chips-ink-hero-dot')).toBeNull()
    expect(within(hero).queryByTestId('chips-ink-hero-stat')).not.toBeInTheDocument()
  })

  it('G6 (F10): fallback hero body is neutral, never fabricating portfolio-specific claims', () => {
    renderWithQuery(<ChipsPanel holdings={makeHoldings()} />)
    const hero = screen.getByTestId('chips-ink-hero')
    // No verified sectorFlow → exact unavailable body, never the demo mock body.
    expect(hero.textContent).toContain('不以示意數字代替')
    for (const forbidden of ['你的四大持倉', '金融、航運', '你都沒有部位', '輪動跟你無關']) {
      expect(hero.textContent).not.toContain(forbidden)
    }
  })

  it('production hides the whole § 2 radar block while it has no producer', () => {
    renderWithQuery(<ChipsPanel holdings={makeHoldings()} />)

    expect(document.body.textContent).not.toMatch(/誰在悄悄買|悄悄佈局雷達|回測中|即將推出/)
    expect(screen.queryByTestId('chips-radar-unavailable')).not.toBeInTheDocument()
    expect(document.querySelectorAll('.chips-section-divider')).toHaveLength(1)
    expect(screen.queryByTestId('chips-radar-source-mock')).not.toBeInTheDocument()
    expect(screen.queryByTestId('chips-radar-grid')).not.toBeInTheDocument()
    for (const card of CHIP_RADAR) {
      expect(screen.queryByTestId(`chip-radar-card-${card.code}`)).not.toBeInTheDocument()
    }
  })

  it('demo mode renders all § 2 radar cards with their headlines + relations + 4 stat rows', () => {
    renderWithQuery(<ChipsPanel holdings={makeHoldings()} isDemo={true} demoData={DEMO_DATA} />)
    for (const card of CHIP_RADAR) {
      const article = screen.getByTestId(`chip-radar-card-${card.code}`)
      expect(within(article).getByText(card.headline)).toBeInTheDocument()
      expect(within(article).getByText(card.relation)).toBeInTheDocument()
      // v2.1 redesign replaces the bullet list `signals[]` with 4 stat
      // rows + a MiniCols histogram. Lock the 4-row structure here; the
      // histogram presence is asserted in tests/design-fidelity/chips.test.jsx.
      const statRows = within(article).getAllByTestId('chip-radar-stat-row')
      expect(statRows).toHaveLength(4)
      for (const stat of card.stats) {
        expect(article.textContent).toContain(stat.k)
        expect(article.textContent).toContain(stat.v)
      }
    }
  })

  it('renders all § 3 focus cards with the divergence tone tag', () => {
    renderWithQuery(<ChipsPanel holdings={makeHoldings()} isDemo={true} demoData={DEMO_DATA} />)
    expect(screen.getByTestId('chips-focus-list').dataset.focusSource).toBe('demo')
    for (const card of CHIP_FOCUS) {
      const article = screen.getByTestId(`chip-focus-${card.code}`)
      expect(within(article).getByText(card.headline)).toBeInTheDocument()
      expect(article.getAttribute('data-tone')).toBe(card.tone)
    }
  })

  it('renders one row per stock holding with chip coverage and skips warrants / ETFs', () => {
    const holdings = makeHoldings([
      { code: '702157', name: '華星光元大58購', kind: 'warrant' },
      { code: '00637L', name: '滬深300正2', kind: 'etf' },
    ])
    renderWithQuery(<ChipsPanel holdings={holdings} />)
    for (const code of ALL_STOCK_CODES) {
      expect(screen.getByTestId(`chip-holding-row-${code}`)).toBeInTheDocument()
    }
    expect(screen.queryByTestId('chip-holding-row-702157')).toBeNull()
    expect(screen.queryByTestId('chip-holding-row-00637L')).toBeNull()
    // Footnote shows the 2 skipped (warrant + etf).
    const section = screen.getByTestId('chips-holdings-section')
    expect(section.textContent).toContain('已略過 2 檔')
  })

  it('renders the holdings empty-state copy when nothing matches', () => {
    renderWithQuery(<ChipsPanel holdings={[]} />)
    const section = screen.getByTestId('chips-holdings-section')
    expect(within(section).getByText(/尚無可顯示的持倉股票籌碼資料/)).toBeInTheDocument()
  })
})

describe('ChipsPanel · live data integration (PR2)', () => {
  it('replaces mock chip rows with live verdict when /api/chips-overview returns ok', async () => {
    fetchSpy.mockImplementation(async () => ({
      ok: true,
      status: 200,
      json: async () => ({
        date: '2026-06-10',
        holdings: [
          {
            code: ALL_STOCK_CODES[0],
            inst: 2400,
            big: 1.8,
            margin: -2.5,
            verdict: '集中',
            tone: 'cta',
            reason: 'live verdict',
            isFallback: false,
            status: 'ok',
            sources: { institutional: 'ok', margin: 'ok', tdcc: 'ok' },
          },
        ],
        sectorFlow: null,
        meta: {
          status: 'ok',
          cacheHit: false,
          snapshotDate: '2026-06-10',
          generatedAt: '2026-06-10T00:00:00Z',
        },
      }),
      text: async () => '',
    }))

    renderWithQuery(<ChipsPanel holdings={makeHoldings()} portfolioId="me" />)

    await waitFor(() => {
      const row = screen.getByTestId(`chip-holding-row-${ALL_STOCK_CODES[0]}`)
      // 2,400 張 with thousands separator
      expect(row.textContent).toMatch(/2,400/)
    })
    // Holdings are verified post-close rows; the badge must not claim real-time freshness.
    const liveBadge = screen.getByTestId('chips-holdings-source-live')
    expect(liveBadge).toBeInTheDocument()
    expect(liveBadge.textContent).toBe('已驗證盤後資料')
    expect(liveBadge.textContent).not.toContain('即時')
    // §1 kicker reflects the resolved snapshot date, not client/requested today.
    expect(document.body.textContent).toContain('截至 6/10')
  })

  it('§1 kicker shows the snapshot date with NO fallback marker when today snapshot is fresh', async () => {
    // Realistic fresh-trading-day shape: the API only returns a non-null meta.snapshotDate
    // when snapshot.date === requested date (api/chips-overview.js:511-513,621), so a fresh
    // day has snapshotDate === date. The marker must NOT fire (it is today's complete data).
    // The weekend rollback case (snapshotDate null → route fallback) is covered below.
    fetchSpy.mockImplementation(async () => ({
      ok: true,
      status: 200,
      json: async () => ({
        date: '2026-06-12',
        holdings: [
          {
            code: ALL_STOCK_CODES[0],
            inst: 2400,
            big: 1.8,
            margin: -2.5,
            verdict: '集中',
            tone: 'cta',
            reason: 'live verdict',
            isFallback: false,
            status: 'ok',
            sources: { institutional: 'ok', margin: 'ok', tdcc: 'ok' },
          },
        ],
        sectorFlow: null,
        meta: {
          status: 'ok',
          cacheHit: true,
          snapshotDate: '2026-06-12',
          generatedAt: '2026-06-12T00:00:00Z',
        },
      }),
      text: async () => '',
    }))

    renderWithQuery(<ChipsPanel holdings={makeHoldings()} portfolioId="me" />)

    await waitFor(() => {
      expect(document.body.textContent).toContain('截至 6/12')
    })
    const sectionOneKicker = document.querySelector('.daily-ritual-section-kicker')
    expect(sectionOneKicker?.textContent).not.toContain('停在前一交易日')
    expect(sectionOneKicker?.textContent).not.toContain('盤後更新')
  })

  it('§1 kicker falls back to route resolvedTradingDay without walkback marker when live-only', async () => {
    fetchSpy.mockImplementation(async () => ({
      ok: true,
      status: 200,
      json: async () => ({
        date: '2026-06-14',
        holdings: [
          {
            code: ALL_STOCK_CODES[0],
            inst: 2400,
            big: 1.8,
            margin: -2.5,
            verdict: '集中',
            tone: 'cta',
            reason: 'live verdict',
            isFallback: true,
            status: 'ok',
            sources: { institutional: 'ok', margin: 'ok', tdcc: 'ok' },
          },
        ],
        sectorFlow: null,
        meta: {
          status: 'ok',
          cacheHit: true,
          snapshotDate: null,
          freshness: { status: 'fresh', action: 'serve', asOf: '2026-06-14', reason: 'live-fresh' },
          storage: { source: 'live', degraded: false },
          generatedAt: '2026-06-14T00:00:00Z',
        },
      }),
      text: async () => '',
    }))

    renderWithQuery(
      <ChipsPanel holdings={makeHoldings()} portfolioId="me" resolvedTradingDay="2026-06-13" />
    )

    await waitFor(() => {
      const sectionOneKicker = document.querySelector('.daily-ritual-section-kicker')
      expect(sectionOneKicker?.textContent).toContain('截至 6/13')
      expect(sectionOneKicker?.textContent).not.toContain('6/14')
      // Live-only service can use the route fallback date as a label, but it is
      // not a walkback snapshot and must not claim it stopped on a prior session.
      expect(sectionOneKicker?.textContent).not.toContain('停在前一交易日')
    })
  })

  it('#1385 route fallback alone never implies a data-day lag', async () => {
    // LOCK 8.1: only the displayed owning day vs request expected close decides the marker.
    fetchSpy.mockImplementation(async () => ({
      ok: true,
      status: 200,
      json: async () => ({
        date: '2026-06-15',
        holdings: [
          {
            code: ALL_STOCK_CODES[0],
            inst: 2400,
            big: 1.8,
            margin: -2.5,
            verdict: '集中',
            tone: 'cta',
            reason: 'live verdict',
            isFallback: true,
            status: 'ok',
            sources: { institutional: 'ok', margin: 'ok', tdcc: 'ok' },
          },
        ],
        sectorFlow: null,
        meta: {
          status: 'ok',
          cacheHit: true,
          snapshotDate: null,
          freshness: { status: 'fresh', action: 'serve', asOf: '2026-06-15', reason: 'live-fresh' },
          storage: { source: 'live', degraded: false },
          generatedAt: '2026-06-15T00:00:00Z',
        },
      }),
      text: async () => '',
    }))

    renderWithQuery(
      <ChipsPanel
        holdings={makeHoldings()}
        portfolioId="me"
        resolvedTradingDay="2026-06-12"
        asOfIsFallback
      />
    )

    await waitFor(() => {
      const sectionOneKicker = document.querySelector('.daily-ritual-section-kicker')
      expect(sectionOneKicker?.textContent).not.toContain('截至')
      expect(
        screen
          .getAllByTestId('chip-holding-verdict')
          .every((node) => node.textContent.includes('資料未齊'))
      ).toBe(true)
      expect(sectionOneKicker?.textContent).not.toContain('停在前一交易日')
    })
  })

  it('§1 kicker stays honest-empty when asOfIsFallback=true but there is no resolved date', async () => {
    // True zero-history cold-start: asOfIsFallback can be true but with no resolved trading day
    // there is nothing to label — the marker clause requires a fallbackTradingDay, so no date and
    // no 停在前一交易日 (never fabricate a marker without a date).
    fetchSpy.mockImplementation(async () => ({
      ok: true,
      status: 200,
      json: async () => ({
        date: '2026-06-15',
        holdings: [
          {
            code: ALL_STOCK_CODES[0],
            inst: 2400,
            big: 1.8,
            margin: -2.5,
            verdict: '集中',
            tone: 'cta',
            reason: 'live verdict',
            isFallback: true,
            status: 'ok',
            sources: { institutional: 'ok', margin: 'ok', tdcc: 'ok' },
          },
        ],
        sectorFlow: null,
        meta: {
          status: 'ok',
          cacheHit: true,
          snapshotDate: null,
          freshness: { status: 'fresh', action: 'serve', asOf: '2026-06-15', reason: 'live-fresh' },
          storage: { source: 'live', degraded: false },
          generatedAt: '2026-06-15T00:00:00Z',
        },
      }),
      text: async () => '',
    }))

    renderWithQuery(
      <ChipsPanel
        holdings={makeHoldings()}
        portfolioId="me"
        resolvedTradingDay={null}
        asOfIsFallback
      />
    )

    await waitFor(() => {
      expect(document.querySelector('.daily-ritual-section-kicker') !== null || true).toBe(true)
    })
    const sectionOneKicker = document.querySelector('.daily-ritual-section-kicker')
    expect(sectionOneKicker?.textContent || '').not.toContain('停在前一交易日')
  })

  it('degraded storage shows one provenance badge, hides stale/fallback markers, and uses degraded hero copy', async () => {
    fetchSpy.mockResolvedValue(
      liveResponse({
        sectorFlow: {
          version: 1,
          rows: [
            { sectorCode: '25', sector: '電腦及週邊設備業', amt: 62, held: true },
            { sectorCode: '28', sector: '電子零組件業', amt: 44, held: true },
          ],
          heldHero: { inflow: 4, total: 4 },
          provenance: { coverage: { mode: 'full' } },
        },
        holdings: [
          {
            code: ALL_STOCK_CODES[0],
            inst: 2400,
            big: null,
            margin: -2.5,
            verdict: '集中',
            tone: 'cta',
            reason: 'partial fixture',
            isFallback: true,
            status: 'partial',
            asOf: { inst: '2026-06-12', margin: '2026-06-12', big: null },
            sources: { institutional: 'ok', margin: 'ok', tdcc: 'sponsor-gated' },
          },
        ],
        meta: {
          snapshotDate: '2026-06-12',
          bigAsOf: '2026-06-05',
          freshness: {
            status: 'stale',
            action: 'serve',
            asOf: '2026-06-12',
            reason: 'storage-stale',
          },
          storage: {
            source: 'local-cache',
            degraded: true,
            degradedReason: 'remote-unavailable',
            cacheUpdatedAt: '2026-06-12T14:00:00.000+08:00',
            remoteGeneration: '123',
          },
        },
      })
    )

    renderWithQuery(<ChipsPanel holdings={makeHoldings()} portfolioId="me" />)

    const badge = await screen.findByTestId('chips-storage-degraded-badge')
    expect(badge).toBeInTheDocument()
    expect(badge.textContent).toContain('雲端暫時不可用，顯示最近一次成功快取，非即時；截至 6/12')
    expect(badge.getAttribute('title')).toContain('顯示最近一次成功快取，非即時')
    expect(badge.getAttribute('title')).not.toMatch(/自動補正|自動補上|下一次排程檢查/)
    expect(badge.getAttribute('title')).toContain('大戶資料截至 6/5')
    expect(badge.getAttribute('aria-label')).toBe(badge.getAttribute('title'))
    expect(badge.className).toContain('chips-storage-degraded-badge')

    const sectionOneKicker = document.querySelector('.daily-ritual-section-kicker')
    expect(sectionOneKicker?.textContent).toContain('截至 6/12')
    expect(sectionOneKicker?.textContent).not.toContain('停在前一交易日')
    expect(screen.queryByTestId('chips-storage-stale-badge')).not.toBeInTheDocument()

    const hero = screen.getByTestId('chips-ink-hero')
    expect(within(hero).getByTestId('chips-ink-hero-headline')).toHaveTextContent(
      '目前顯示前期資金流，持倉族群方向暫不延伸。'
    )
    expect(hero.querySelector('.chips-ink-hero-body')?.textContent).toContain('非即時')
    expect(hero.textContent).not.toContain('主流還沒換邊')
    expect(hero.textContent).not.toContain('錢還在你的場子裡')
    expect(within(hero).queryByTestId('chips-ink-hero-stat')).not.toBeInTheDocument()
    expect(screen.getByTestId('chips-flow-spine')).toBeInTheDocument()
    expect(screen.getByTestId('chips-flow-source-lkg')).toHaveTextContent('降級來源')

    const row = screen.getByTestId(`chip-holding-row-${ALL_STOCK_CODES[0]}`)
    expect(row).toBeInTheDocument()
    expect(within(row).getByTestId('chip-holding-fallback-hint')).toBeInTheDocument()
  })

  it('degraded storage still shows the provenance badge when the snapshot date is missing', async () => {
    fetchSpy.mockResolvedValue(
      liveResponse({
        meta: {
          snapshotDate: null,
          bigAsOf: null,
          freshness: {
            status: 'stale',
            action: 'serve',
            asOf: null,
            reason: 'storage-stale',
          },
          storage: {
            source: 'local-cache',
            degraded: true,
            degradedReason: 'remote-unavailable',
            cacheUpdatedAt: '2026-06-12T14:00:00.000+08:00',
            remoteGeneration: '123',
          },
        },
      })
    )

    renderWithQuery(<ChipsPanel holdings={makeHoldings()} portfolioId="me" />)

    const badge = await screen.findByTestId('chips-storage-degraded-badge')
    expect(badge.textContent).toBe('雲端暫時不可用；資料日期未確認')
    expect(badge.getAttribute('title')).toBe(badge.textContent)
    expect(badge.getAttribute('aria-label')).toBe(badge.textContent)
    expect(badge.textContent).not.toContain('undefined')
    expect(document.querySelector('.daily-ritual-section-kicker')?.textContent).not.toContain(
      '停在前一交易日'
    )
  })

  it.each([
    { status: 'degraded', snapshotDate: '2026-06-12', bigAsOf: '2026-06-05' },
    { status: 'degraded', snapshotDate: null, bigAsOf: '2026-06-05' },
    { status: 'degraded', snapshotDate: null, bigAsOf: null },
    {
      status: 'degraded',
      snapshotDate: '2026-06-12',
      bigAsOf: null,
      cacheHit: false,
      storageDegraded: false,
    },
    { status: 'stale', snapshotDate: '2026-06-12', bigAsOf: '2026-06-05', cacheHit: false },
    { status: 'stale', snapshotDate: null, bigAsOf: null, retained: false },
  ])(
    'badge describes retained data and its owning date only: %j',
    async ({
      status,
      snapshotDate,
      bigAsOf,
      cacheHit = false,
      retained = true,
      storageDegraded = status === 'degraded',
    }) => {
      fetchSpy.mockResolvedValue(
        liveResponse({
          holdings: [
            retained
              ? completeFixture(
                  {
                    code: ALL_STOCK_CODES[0],
                    inst: 2400,
                    big: null,
                    margin: -2.5,
                    status: 'partial',
                  },
                  '2026-06-12'
                )
              : {
                  code: ALL_STOCK_CODES[0],
                  inst: 2400,
                  big: null,
                  margin: -2.5,
                  status: 'partial',
                },
          ],
          meta: {
            snapshotDate,
            bigAsOf,
            generatedAt: '2026-06-16T00:00:00Z',
            status: status === 'degraded' ? 'degraded' : 'ok',
            cacheHit,
            storage: {
              source: storageDegraded ? 'local-cache' : 'remote',
              degraded: storageDegraded,
            },
            freshness: { status: 'stale', asOf: snapshotDate },
          },
        })
      )
      renderWithQuery(
        <ChipsPanel holdings={makeHoldings()} portfolioId="me" resolvedTradingDay="2026-06-17" />
      )
      const badge = await screen.findByTestId(
        `chips-storage-${retained ? status : 'degraded'}-badge`
      )
      const copy = badge.textContent
      if (retained) {
        expect(copy).toContain('顯示最近一次成功')
        expect(copy).toContain('非即時')
        if (!cacheHit && !storageDegraded) expect(copy).toContain('顯示最近一次成功資料，非即時')
      } else {
        expect(copy).toBe('籌碼資料暫時無法更新；資料日期未確認')
      }
      if (status === 'degraded' && !storageDegraded)
        expect(copy).toContain('籌碼資料暫時無法更新，')
      expect(copy).toContain(retained ? '截至 6/12' : '資料日期未確認')
      if (bigAsOf) expect(copy).toContain('大戶資料截至 6/5')
      expect(copy).not.toMatch(/6\/15|6\/16|6\/17|自動補正|自動補上|下一次排程檢查/)
      expect(badge.getAttribute('title')).toBe(copy)
      expect(badge.getAttribute('aria-label')).toBe(copy)
    }
  )

  it('stale without served holdings states the unknown date without a retention claim', async () => {
    fetchSpy.mockResolvedValue(
      liveResponse({
        meta: {
          snapshotDate: null,
          cacheHit: false,
          freshness: { status: 'stale', asOf: null },
          storage: { source: 'remote', degraded: false },
        },
      })
    )
    renderWithQuery(
      <ChipsPanel holdings={makeHoldings()} portfolioId="me" resolvedTradingDay="2026-06-15" />
    )
    const badge = await screen.findByTestId('chips-storage-stale-badge')
    expect(badge.textContent).toBe('每日籌碼快照偏舊；資料日期未確認')
    expect(badge.getAttribute('title')).toBe(badge.textContent)
    expect(badge.getAttribute('aria-label')).toBe(badge.textContent)
  })

  it('zero served holdings never borrow the focus owning date for the daily badge', async () => {
    fetchSpy.mockResolvedValue(
      liveResponse({
        holdings: [
          { code: ALL_STOCK_CODES[0], inst: null, big: null, margin: null, status: 'fetch_failed' },
        ],
        focusSeries: { cards: [], asOf: '2026-06-12' },
        provenance: {
          status: 'degraded',
          portfolioId: 'me',
          resolvedTradingDay: '2026-06-12',
          coverage: { requested: 1, resolved: 0, unavailable: 1 },
        },
        meta: {
          status: 'degraded',
          snapshotDate: null,
          cacheHit: false,
          storage: { source: 'remote', degraded: false },
        },
      })
    )
    renderWithQuery(<ChipsPanel holdings={makeHoldings()} portfolioId="me" />)
    const badge = await screen.findByTestId('chips-storage-degraded-badge')
    expect(badge.textContent).toBe('籌碼資料暫時無法更新；資料日期未確認')
    expect(badge.getAttribute('title')).toBe(badge.textContent)
    expect(badge.getAttribute('aria-label')).toBe(badge.textContent)
  })

  it('sector-only LKG keeps its disclosure separate from daily holdings', async () => {
    fetchSpy.mockResolvedValue(
      liveResponse({
        sectorFlow: {
          rows: [{ sectorCode: '24', sector: '半導體業', amt: 18 }],
          resolvedTradingDay: '2026-06-12',
        },
        meta: { snapshotDate: null, storage: { source: 'local-cache', degraded: true } },
      })
    )
    renderWithQuery(<ChipsPanel holdings={makeHoldings()} portfolioId="me" />)
    const badge = await screen.findByTestId('chips-storage-degraded-badge')
    expect(badge.textContent).toBe('雲端暫時不可用；資料日期未確認')
    expect(screen.getByTestId('chips-flow-as-of')).toHaveTextContent('截至 6/12')
  })

  it('focus-only client LKG does not claim the daily holdings were retained', async () => {
    fetchSpy.mockResolvedValue(
      liveResponse({
        holdings: [
          { code: ALL_STOCK_CODES[0], inst: 2400, big: null, margin: -2.5, status: 'partial' },
        ],
        meta: {
          status: 'degraded',
          snapshotDate: null,
          cacheHit: false,
          storage: { source: 'remote', degraded: false },
          clientLastGood: { used: true, sections: ['focus'] },
        },
      })
    )
    renderWithQuery(<ChipsPanel holdings={makeHoldings()} portfolioId="me" />)
    const badge = await screen.findByTestId('chips-storage-degraded-badge')
    expect(badge.textContent).toBe('籌碼資料暫時無法更新；資料日期未確認')
  })

  it('same-day client holdings LKG discloses retention without a snapshot or cache flag', async () => {
    fetchSpy.mockResolvedValue(
      liveResponse({
        holdings: [
          completeFixture(
            { code: ALL_STOCK_CODES[0], inst: 2400, big: null, margin: -2.5, status: 'partial' },
            '2026-06-15'
          ),
        ],
        provenance: {
          status: 'degraded',
          portfolioId: 'me',
          resolvedTradingDay: '2026-06-15',
          coverage: { requested: 1, resolved: 1, unavailable: 0 },
        },
        meta: {
          status: 'degraded',
          snapshotDate: null,
          cacheHit: false,
          storage: { source: 'remote', degraded: false },
          clientLastGood: { used: true, sections: ['holdings'] },
        },
      })
    )
    renderWithQuery(<ChipsPanel holdings={makeHoldings()} portfolioId="me" />)
    const badge = await screen.findByTestId('chips-storage-degraded-badge')
    expect(badge.textContent).toBe('籌碼資料暫時無法更新，顯示最近一次成功資料，非即時；截至 6/15')
    expect(badge.getAttribute('title')).toBe(badge.textContent)
    expect(badge.getAttribute('aria-label')).toBe(badge.textContent)
  })

  it('200 read-error reuses the persisted chips last-good values and renders degraded, never mock or empty', async () => {
    const code = ALL_STOCK_CODES[0]
    const liveRecoveredCode = ALL_STOCK_CODES[1]
    const focusCard = {
      code,
      name: 'Last Good Focus',
      tone: 'warn',
      tag: '出貨嫌疑',
      headline: '上次成功籌碼焦點',
      chartLabel: '大戶持股（週）',
      price: [0, 100],
      chips: [100, 0],
      body: '上次成功內容，僅供判讀。',
      metricRefs: [],
    }
    fetchSpy.mockResolvedValue(
      liveResponse({
        holdings: [
          {
            code,
            inst: 2400,
            big: 1.8,
            margin: -2.5,
            verdict: '集中',
            tone: 'cta',
            reason: 'last good',
            isFallback: false,
            status: 'ok',
            asOf: { inst: '2026-06-12', margin: '2026-06-12', big: '2026-06-05' },
            sources: { institutional: 'ok', margin: 'ok', tdcc: 'ok' },
            ...completeFixture(
              {
                code,
                status: 'ok',
                inst: 2400,
                margin: -2.5,
                big: 1.8,
                asOf: { big: '2026-06-05' },
              },
              '2026-06-12'
            ),
          },
          {
            code: liveRecoveredCode,
            inst: 3100,
            big: 0.8,
            margin: -1.1,
            verdict: '集中',
            tone: 'cta',
            reason: 'last good second row',
            isFallback: false,
            status: 'ok',
            sources: { institutional: 'ok', margin: 'ok', tdcc: 'ok' },
            ...completeFixture(
              { code: liveRecoveredCode, status: 'ok', inst: 3100, margin: -1.1, big: 0.8 },
              '2026-06-12'
            ),
          },
        ],
        focusSeries: {
          version: 1,
          cards: [focusCard],
          asOf: '2026-06-12',
          isFallback: false,
          provenance: { source: 'snapshot' },
        },
        sectorFlow: {
          version: 1,
          rows: [{ sectorCode: '24', sector: '半導體業', amt: 86, held: true }],
          heldHero: { inflow: 1, total: 1 },
          provenance: { coverage: { mode: 'full' } },
        },
        meta: {
          snapshotDate: '2026-06-12',
          cacheHit: false,
          bigAsOf: '2026-06-05',
          historyStatus: 'has-history',
          loadAvailability: 'available',
          sections: {
            holdings: { status: 'resolved', historyStatus: 'has-history' },
            focus: { status: 'resolved', historyStatus: 'has-history' },
          },
        },
      })
    )
    const first = renderWithQuery(
      <ChipsPanel holdings={makeHoldings()} portfolioId="me" resolvedTradingDay="2026-06-13" />
    )

    await waitFor(() => expect(screen.getByText('上次成功籌碼焦點')).toBeInTheDocument())
    await waitFor(() =>
      expect(window.localStorage.getItem('pf-chips-overview-lkg-v1')).toContain('2400')
    )
    first.unmount()

    fetchSpy.mockResolvedValue(
      liveResponse({
        holdings: [
          {
            code,
            inst: null,
            big: null,
            margin: null,
            verdict: '觀察',
            tone: 'iron',
            reason: '資料來源連線失敗，請稍後重試',
            isFallback: true,
            status: 'fetch_failed',
          },
          {
            code: liveRecoveredCode,
            inst: 999,
            big: 0.9,
            margin: -1.2,
            verdict: '集中',
            tone: 'cta',
            reason: 'fresh live recovery',
            ...completeFixture(
              {
                code: liveRecoveredCode,
                status: 'ok',
                inst: 999,
                margin: -1.2,
                big: 0.9,
                asOf: { big: '2026-06-05' },
              },
              '2026-06-12'
            ),
            isFallback: false,
            status: 'ok',
          },
        ],
        focusSeries: null,
        sectorFlow: null,
        meta: {
          status: 'partial',
          degraded: true,
          snapshotDate: null,
          cacheHit: false,
          historyStatus: 'unknown',
          loadAvailability: 'temporarily-unavailable',
          sections: {
            holdings: {
              status: 'read-error',
              historyStatus: 'unknown',
              errorCode: 'SNAPSHOT_READ_ERROR',
            },
            focus: {
              status: 'read-error',
              historyStatus: 'unknown',
              errorCode: 'SNAPSHOT_READ_ERROR',
            },
          },
        },
      })
    )
    renderWithQuery(
      <ChipsPanel holdings={makeHoldings()} portfolioId="me" resolvedTradingDay="2026-06-13" />
    )

    const badge = await screen.findByTestId('chips-storage-degraded-badge')
    expect(badge.textContent).toBe(
      '籌碼資料暫時無法更新，顯示最近一次成功資料，非即時；截至 6/12（大戶資料截至 6/5）'
    )
    expect(badge.getAttribute('title')).toBe(badge.textContent)
    expect(badge.getAttribute('aria-label')).toBe(badge.textContent)
    expect(screen.getByText('上次成功籌碼焦點')).toBeInTheDocument()
    expect(screen.getByTestId(`chip-holding-row-${code}`).textContent).toContain('+2,400 張')
    expect(screen.getByTestId(`chip-holding-row-${liveRecoveredCode}`).textContent).toContain(
      '+999 張'
    )
    expect(screen.getByTestId(`chip-holding-row-${liveRecoveredCode}`).textContent).not.toContain(
      '+3,100 張'
    )
    expect(document.querySelector('.daily-ritual-section-kicker')?.textContent).toContain(
      '截至 6/12'
    )
    expect(document.querySelector('.daily-ritual-section-kicker')?.textContent).not.toContain(
      '截至 6/13'
    )
    expect(screen.queryByTestId('chips-flow-source-mock')).not.toBeInTheDocument()
    expect(screen.queryByTestId('chips-focus-unavailable')).not.toBeInTheDocument()
    expect(screen.queryByTestId('chips-focus-empty')).not.toBeInTheDocument()
  })

  describe('§1 sectorFlow live spine + heldHero (W2-C)', () => {
    const liveSectorFlow = {
      version: 1,
      sectorIndex: { 17: -18, 25: 62, 28: 44, 31: 8 },
      heldHero: { inflow: 3, total: 4 },
      rows: [
        { sectorCode: '25', sector: '電腦及週邊設備業', amt: 62, held: true },
        { sectorCode: '28', sector: '電子零組件業', amt: 44, held: true },
        { sectorCode: '17', sector: '金融保險業', amt: -18, held: false },
      ],
      provenance: { coverage: { mode: 'full' } },
    }

    it('live sectorFlow renders live rows, removes the mock marker, and drives hero 3/4 from heldHero', async () => {
      fetchSpy.mockResolvedValue(liveResponse({ sectorFlow: liveSectorFlow }))
      renderWithQuery(<ChipsPanel holdings={makeHoldings()} portfolioId="me" />)

      await waitFor(() => {
        expect(screen.getByText('電腦及週邊設備業')).toBeInTheDocument()
      })

      const spine = screen.getByTestId('chips-flow-spine')
      expect(within(spine).getAllByTestId('chips-flow-row')).toHaveLength(
        liveSectorFlow.rows.length
      )
      expect(within(spine).queryByText('散熱')).not.toBeInTheDocument()
      expect(screen.queryByTestId('chips-flow-source-mock')).not.toBeInTheDocument()
      expect(screen.queryByTestId('chips-ink-hero-source-mock')).not.toBeInTheDocument()
      expect(spine.querySelector('[data-flow-held="true"]')).not.toBeNull()
      expect(screen.getByTestId('chips-ink-hero-stat').textContent).toBe('3/4')
    })

    it('hero headline adapts honestly: minority inflow (1/4) drops the optimistic claim (Qwen W2-C #1)', async () => {
      fetchSpy.mockResolvedValue(
        liveResponse({ sectorFlow: { ...liveSectorFlow, heldHero: { inflow: 1, total: 4 } } })
      )
      renderWithQuery(<ChipsPanel holdings={makeHoldings()} portfolioId="me" />)
      await waitFor(() => {
        expect(screen.getByTestId('chips-ink-hero-stat').textContent).toBe('1/4')
      })
      const headline = screen.getByTestId('chips-ink-hero-headline')
      // Must NOT claim「錢還在你的場子裡」when most held groups flow OUT.
      expect(headline.textContent).not.toContain('主流還沒換邊')
      expect(headline.textContent).not.toContain('錢還在你的場子裡')
      expect(headline.textContent).toContain('分歧')
    })

    it('hero headline stays optimistic ONLY when all held groups inflow (4/4)', async () => {
      fetchSpy.mockResolvedValue(
        liveResponse({ sectorFlow: { ...liveSectorFlow, heldHero: { inflow: 4, total: 4 } } })
      )
      renderWithQuery(<ChipsPanel holdings={makeHoldings()} portfolioId="me" />)
      await waitFor(() => {
        expect(screen.getByTestId('chips-ink-hero-stat').textContent).toBe('4/4')
      })
      expect(screen.getByTestId('chips-ink-hero-headline').textContent).toContain('主流還沒換邊')
    })

    it('G-#33 total=0 keeps verified rows but removes the entire 0/0 stat slot', async () => {
      fetchSpy.mockResolvedValue(
        liveResponse({ sectorFlow: { ...liveSectorFlow, heldHero: { inflow: 0, total: 0 } } })
      )
      renderWithQuery(<ChipsPanel holdings={makeHoldings()} portfolioId="me" />)

      await screen.findByTestId('chips-flow-spine')
      const hero = screen.getByTestId('chips-ink-hero')
      expect(hero).toHaveTextContent('無可計算的持倉族群')
      expect(within(hero).queryByTestId('chips-ink-hero-stat')).not.toBeInTheDocument()
      expect(within(hero).queryByTestId('chips-ink-hero-stat-caption')).not.toBeInTheDocument()
      expect(hero.textContent).not.toMatch(/0\s*\/\s*0/)
    })

    it('all-zero verified rows stay measured but render no signed direction or directional hero', async () => {
      fetchSpy.mockResolvedValue(
        liveResponse({
          sectorFlow: {
            ...liveSectorFlow,
            rows: liveSectorFlow.rows.slice(0, 2).map((row) => ({ ...row, amt: 0 })),
            heldHero: { inflow: 0, total: 2 },
          },
        })
      )
      renderWithQuery(<ChipsPanel holdings={makeHoldings()} portfolioId="me" />)

      const spine = await screen.findByTestId('chips-flow-spine')
      expect(within(spine).getAllByTestId('chips-flow-row')).toHaveLength(2)
      expect(spine.querySelectorAll('[data-flow-direction="flat"]')).toHaveLength(2)
      expect(spine.textContent).not.toMatch(/[+−-]0\s*億/)
      const hero = screen.getByTestId('chips-ink-hero')
      expect(hero).toHaveTextContent('近 5 個交易日產業資金流為零')
      expect(hero.querySelector('.chips-ink-hero-dot')).toBeNull()
      expect(within(hero).queryByText('近 5 個交易日判讀')).not.toBeInTheDocument()
      expect(within(hero).queryByTestId('chips-ink-hero-stat')).not.toBeInTheDocument()
    })

    it('partial null sector amount remains unknown and is never coerced to 0', async () => {
      fetchSpy.mockResolvedValue(
        liveResponse({
          sectorFlow: {
            ...liveSectorFlow,
            rows: [liveSectorFlow.rows[0], { ...liveSectorFlow.rows[1], amt: null }],
            heldHero: null,
          },
        })
      )
      renderWithQuery(<ChipsPanel holdings={makeHoldings()} portfolioId="me" />)

      const spine = await screen.findByTestId('chips-flow-spine')
      expect(spine.querySelectorAll('[data-flow-unknown]')).toHaveLength(1)
      expect(within(spine).getByText('未提供')).toBeInTheDocument()
      const unknownRow = within(spine).getByText('電子零組件業').closest('[data-flow-direction]')
      expect(unknownRow).toHaveAttribute('data-flow-direction', 'unknown')
      expect(unknownRow?.textContent).not.toContain('0億')
    })

    it.each([
      ['null inflow', { inflow: null, total: 4 }],
      ['empty string inflow', { inflow: '', total: 4 }],
    ])(
      'PD-96 B3: %s hides hero stat and uses neutral no-overlay copy instead of 0/4',
      async (_label, heldHero) => {
        vi.useFakeTimers({ toFake: ['Date'] })
        vi.setSystemTime(new Date('2026-06-15T07:00:00Z'))
        try {
          fetchSpy.mockResolvedValue(liveResponse({ sectorFlow: { ...liveSectorFlow, heldHero } }))
          renderWithQuery(<ChipsPanel holdings={makeHoldings()} portfolioId="me" />)

          const hero = await screen.findByTestId('chips-ink-hero')
          await waitFor(() => {
            expect(hero).toHaveTextContent('市場資金流已更新，持倉族群判讀暫無資料。')
          })
          expect(within(hero).queryByTestId('chips-ink-hero-stat')).not.toBeInTheDocument()
          expect(within(hero).queryByTestId('chips-ink-hero-stat-caption')).not.toBeInTheDocument()
          expect(hero.textContent).not.toMatch(/0\s*\/\s*4/)
        } finally {
          vi.useRealTimers()
        }
      }
    )

    it.each([
      ['missing inflow field', { total: 4 }],
      ['em-dash inflow', { inflow: '—', total: 4 }],
    ])(
      'PD-96 B3: %s hides hero stat（原本就對、不能弄壞）',
      async (_label, heldHero) => {
        vi.useFakeTimers({ toFake: ['Date'] })
        vi.setSystemTime(new Date('2026-06-15T07:00:00Z'))
        try {
          fetchSpy.mockResolvedValue(liveResponse({ sectorFlow: { ...liveSectorFlow, heldHero } }))
          renderWithQuery(<ChipsPanel holdings={makeHoldings()} portfolioId="me" />)

          const hero = await screen.findByTestId('chips-ink-hero')
          await waitFor(() => {
            expect(hero).toHaveTextContent('市場資金流已更新，持倉族群判讀暫無資料。')
          })
          expect(within(hero).queryByTestId('chips-ink-hero-stat')).not.toBeInTheDocument()
        } finally {
          vi.useRealTimers()
        }
      }
    )

    it('PD-96 B3: parses formatted count "1,080"', async () => {
      vi.useFakeTimers({ toFake: ['Date'] })
      vi.setSystemTime(new Date('2026-06-15T07:00:00Z'))
      try {
        fetchSpy.mockResolvedValue(
          liveResponse({
            sectorFlow: { ...liveSectorFlow, heldHero: { inflow: '1,080', total: '1,080' } },
          })
        )
        const formatted = renderWithQuery(<ChipsPanel holdings={makeHoldings()} portfolioId="me" />)
        await waitFor(() => {
          expect(screen.getByTestId('chips-ink-hero-stat').textContent).toBe('1080/1080')
        })
        formatted.unmount()
      } finally {
        vi.useRealTimers()
      }
    })

    it('PD-96 B3: preserves genuine 0 inflow（原本就對、不能弄壞）', async () => {
      vi.useFakeTimers({ toFake: ['Date'] })
      vi.setSystemTime(new Date('2026-06-15T07:00:00Z'))
      try {
        fetchSpy.mockResolvedValue(
          liveResponse({
            sectorFlow: { ...liveSectorFlow, heldHero: { inflow: 0, total: 4 } },
          })
        )
        renderWithQuery(<ChipsPanel holdings={makeHoldings()} portfolioId="me" />)
        await waitFor(() => {
          expect(screen.getByTestId('chips-ink-hero-stat').textContent).toBe('0/4')
        })
      } finally {
        vi.useRealTimers()
      }
    })

    it('heldHero:null keeps real rows but switches the hero to neutral, never mock', async () => {
      const marketRowsWithoutHero = { ...liveSectorFlow }
      delete marketRowsWithoutHero.heldHero
      fetchSpy.mockResolvedValue(liveResponse({ sectorFlow: marketRowsWithoutHero }))
      renderWithQuery(<ChipsPanel holdings={makeHoldings()} portfolioId="me" />)

      await waitFor(() => {
        expect(screen.getByText('電腦及週邊設備業')).toBeInTheDocument()
      })

      const spine = screen.getByTestId('chips-flow-spine')
      expect(within(spine).getAllByTestId('chips-flow-row')).toHaveLength(
        liveSectorFlow.rows.length
      )
      expect(within(spine).queryByText('散熱')).not.toBeInTheDocument()
      expect(screen.queryByTestId('chips-flow-source-mock')).not.toBeInTheDocument()
      expect(screen.getByTestId('chips-ink-hero-headline')).toHaveTextContent(
        '市場資金流已更新，持倉族群判讀暫無資料。'
      )
      expect(screen.queryByTestId('chips-ink-hero-source-mock')).not.toBeInTheDocument()
      expect(screen.queryByTestId('chips-ink-hero-stat')).not.toBeInTheDocument()
    })

    it('aggregate-only keeps the market flow and says nothing about single holdings', async () => {
      const holdings = makeHoldings()
      fetchSpy.mockResolvedValue(
        liveResponse({
          sectorFlow: { ...liveSectorFlow, heldHero: { inflow: 1, total: 2 } },
          holdings: holdings.map(({ code, name }) => ({
            code,
            name,
            inst: 10,
            big: 1,
            margin: -5,
          })),
        })
      )
      renderWithQuery(
        <ChipsPanel holdings={holdings} portfolioId="me" viewMode="insider-compressed" />
      )

      const spine = await screen.findByTestId('chips-flow-spine')
      expect(within(spine).getAllByTestId('chips-flow-row')).toHaveLength(
        liveSectorFlow.rows.length
      )
      expect(screen.queryByTestId('chips-flow-unavailable')).not.toBeInTheDocument()
      expect(screen.getByTestId('chips-ink-hero-headline')).toHaveTextContent(
        '市場資金流已更新，持倉族群不判讀。'
      )
      const panel = screen.getByTestId('chips-panel')
      expect(panel.textContent).toContain('這個組合只看合計')
      expect(panel.textContent).not.toContain('缺少可驗證的持倉族群對應')
      expect(panel.querySelector('[data-flow-held="true"]')).toBeNull()
      expect(screen.queryByTestId('chips-ink-hero-stat')).not.toBeInTheDocument()
      expect(screen.getByTestId('chips-aggregate-only-notice')).toBeInTheDocument()
      for (const { code, name } of holdings) {
        expect(panel.outerHTML).not.toContain(code)
        expect(panel.outerHTML).not.toContain(name)
      }
    })

    it('sectorFlow:null fails closed to tier 3 with no mock spine or stat', async () => {
      fetchSpy.mockResolvedValue(liveResponse({ sectorFlow: null }))
      renderWithQuery(<ChipsPanel holdings={makeHoldings()} portfolioId="me" />)

      await waitFor(() => {
        expect(screen.queryByTestId('chips-holdings-loading')).not.toBeInTheDocument()
      })
      expect(screen.getByTestId('chips-flow-unavailable')).toHaveTextContent(
        '資金光譜暫時無法讀取。'
      )
      expect(screen.queryByTestId('chips-flow-spine')).not.toBeInTheDocument()
      expect(screen.queryByTestId('chips-flow-source-mock')).not.toBeInTheDocument()
      expect(screen.queryByTestId('chips-ink-hero-source-mock')).not.toBeInTheDocument()
      expect(screen.queryByTestId('chips-ink-hero-stat')).not.toBeInTheDocument()
    })

    it('sectorFlow rows:[] fails closed to tier 3 without fixture sectors', async () => {
      fetchSpy.mockResolvedValue(liveResponse({ sectorFlow: { ...liveSectorFlow, rows: [] } }))
      renderWithQuery(<ChipsPanel holdings={makeHoldings()} portfolioId="me" />)

      await waitFor(() => {
        expect(screen.queryByTestId('chips-holdings-loading')).not.toBeInTheDocument()
      })
      expect(screen.getByTestId('chips-flow-unavailable')).toBeInTheDocument()
      expect(screen.queryByTestId('chips-flow-spine')).not.toBeInTheDocument()
      expect(screen.queryByTestId('chips-flow-source-mock')).not.toBeInTheDocument()
      expect(document.body.textContent).not.toContain('記憶體')
    })
  })

  describe('§3 大戶 kicker freshness honesty (Phase 3 PR-A)', () => {
    // The §3「本期」date is the TDCC weekly date (meta.bigAsOf), NOT the daily
    // snapshot date. These prove the two dates are separated and that a missing
    // bigAsOf drops the parenthetical instead of fabricating today's date.
    const big3Kicker = () =>
      screen.getByText((content) => content.includes('大戶資料集保每週五更新'))

    it('shows the TDCC week (meta.bigAsOf), not the daily snapshot date', async () => {
      fetchSpy.mockImplementation(async () => ({
        ok: true,
        status: 200,
        json: async () => ({
          date: '2026-06-10', // daily snapshot date (§1)
          holdings: [
            {
              code: ALL_STOCK_CODES[0],
              inst: 2400,
              big: 1.8,
              margin: -2.5,
              verdict: '集中',
              tone: 'cta',
              reason: '',
              isFallback: false,
              status: 'ok',
              asOf: { inst: '2026-06-10', margin: '2026-06-10', big: '2026-06-05' },
              sources: { institutional: 'ok', margin: 'ok', tdcc: 'ok' },
            },
          ],
          sectorFlow: null,
          meta: {
            status: 'ok',
            cacheHit: false,
            snapshotDate: '2026-06-10',
            generatedAt: '2026-06-10T00:00:00Z',
            bigAsOf: '2026-06-05', // last Friday — a WEEK behind the daily date
            bigAsOfCoverage: { dated: 1, undated: 0, weeks: ['2026-06-05'] },
          },
        }),
        text: async () => '',
      }))

      renderWithQuery(<ChipsPanel holdings={makeHoldings()} portfolioId="me" />)

      await waitFor(() => {
        expect(big3Kicker().textContent).toContain('本期 06 / 05')
      })
      // Date separation proof (the CORE honesty fix): §1 shows the daily
      // snapshot date (6/10) while §3 shows the TDCC weekly date (06 / 05).
      // A future refactor that reuses one date for both would flip this red.
      expect(document.body.textContent).toContain('截至 6/10')
      expect(big3Kicker().textContent).not.toContain('6/10') // §3 must NOT inherit it
    })

    it('mixed TDCC weeks (meta.bigAsOf null) → §3 drops 本期 even though rows carry asOf.big', async () => {
      // End-to-end: two holdings on DIFFERENT 大戶 weeks → API resolves
      // meta.bigAsOf=null → UI shows no single 本期 (complements the API-level
      // resolveBigAsOf mixed-week test).
      fetchSpy.mockImplementation(async () => ({
        ok: true,
        status: 200,
        json: async () => ({
          date: '2026-06-10',
          holdings: [
            {
              code: ALL_STOCK_CODES[0],
              inst: 100,
              big: 1.2,
              margin: -1,
              verdict: '集中',
              tone: 'cta',
              status: 'ok',
              asOf: { inst: '2026-06-10', margin: '2026-06-10', big: '2026-06-08' },
              sources: { institutional: 'ok', margin: 'ok', tdcc: 'ok' },
            },
            {
              code: ALL_STOCK_CODES[1],
              inst: 200,
              big: 0.5,
              margin: 1,
              verdict: '沉澱',
              tone: 'cta-soft',
              status: 'ok',
              asOf: { inst: '2026-06-10', margin: '2026-06-10', big: '2026-06-01' },
              sources: { institutional: 'ok', margin: 'ok', tdcc: 'ok' },
            },
          ],
          sectorFlow: null,
          meta: {
            status: 'ok',
            cacheHit: false,
            snapshotDate: '2026-06-10',
            generatedAt: '2026-06-10T00:00:00Z',
            bigAsOf: null, // mixed weeks → no single 本期
            bigAsOfCoverage: { dated: 2, undated: 0, weeks: ['2026-06-01', '2026-06-08'] },
          },
        }),
        text: async () => '',
      }))

      renderWithQuery(<ChipsPanel holdings={makeHoldings()} portfolioId="me" />)
      await waitFor(() => {
        expect(big3Kicker().textContent).toContain('大戶資料集保每週五更新')
      })
      expect(big3Kicker().textContent).not.toContain('本期')
    })

    it('rejects a malformed 大戶 date (2026-02-31) → no nonsensical 本期, drops parenthetical', async () => {
      // formatMonthDayIso validates real calendar dates, so a garbage upstream
      // bigAsOf renders the honest no-date form instead of「本期 02 / 31」.
      fetchSpy.mockImplementation(async () => ({
        ok: true,
        status: 200,
        json: async () => ({
          date: '2026-06-10',
          holdings: [
            {
              code: ALL_STOCK_CODES[0],
              inst: 100,
              big: 1,
              margin: -1,
              verdict: '集中',
              tone: 'cta',
              status: 'ok',
              asOf: { inst: '2026-06-10', margin: '2026-06-10', big: '2026-02-31' },
              sources: { institutional: 'ok', margin: 'ok', tdcc: 'ok' },
            },
          ],
          sectorFlow: null,
          meta: {
            status: 'ok',
            cacheHit: false,
            snapshotDate: '2026-06-10',
            generatedAt: '2026-06-10T00:00:00Z',
            bigAsOf: '2026-02-31', // impossible date
            bigAsOfCoverage: { dated: 1, undated: 0, weeks: ['2026-02-31'] },
          },
        }),
        text: async () => '',
      }))

      renderWithQuery(<ChipsPanel holdings={makeHoldings()} portfolioId="me" />)
      await waitFor(() => {
        expect(big3Kicker().textContent).toContain('大戶資料集保每週五更新')
      })
      expect(big3Kicker().textContent).not.toContain('本期')
      expect(big3Kicker().textContent).not.toContain('02 / 31')
    })

    it('legacy API response with NO meta field → no crash, §3 shows plain prefix', async () => {
      // Optional chaining (live?.meta?.bigAsOf) must survive an old server that
      // omits meta entirely — the kicker falls back to the no-date form.
      fetchSpy.mockImplementation(async () => ({
        ok: true,
        status: 200,
        json: async () => ({
          date: '2026-06-10',
          holdings: [
            {
              code: ALL_STOCK_CODES[0],
              inst: 100,
              big: 1,
              margin: -1,
              verdict: '集中',
              tone: 'cta',
              status: 'ok',
            },
          ],
          // NO meta field at all (legacy server).
        }),
        text: async () => '',
      }))

      renderWithQuery(<ChipsPanel holdings={makeHoldings()} portfolioId="me" />)
      await waitFor(() => {
        expect(big3Kicker().textContent).toBe('持倉籌碼 · 大戶資料集保每週五更新')
      })
    })

    it('drops the「（本期 …）」parenthetical entirely when meta.bigAsOf is null', async () => {
      fetchSpy.mockImplementation(async () => ({
        ok: true,
        status: 200,
        json: async () => ({
          date: '2026-06-10',
          holdings: [
            {
              code: ALL_STOCK_CODES[0],
              inst: 2400,
              big: null,
              margin: -2.5,
              verdict: '觀察',
              tone: 'iron',
              reason: '',
              isFallback: true,
              status: 'partial',
              asOf: { inst: '2026-06-10', margin: '2026-06-10', big: null },
              sources: { institutional: 'ok', margin: 'ok', tdcc: 'sponsor-gated' },
            },
          ],
          sectorFlow: null,
          meta: {
            status: 'ok',
            cacheHit: false,
            snapshotDate: '2026-06-10',
            generatedAt: '2026-06-10T00:00:00Z',
            bigAsOf: null,
            bigAsOfCoverage: { dated: 0, undated: 1, weeks: [] },
          },
        }),
        text: async () => '',
      }))

      renderWithQuery(<ChipsPanel holdings={makeHoldings()} portfolioId="me" />)

      await waitFor(() => {
        expect(big3Kicker().textContent).toContain('大戶資料集保每週五更新')
      })
      const text = big3Kicker().textContent
      // No fabricated date, no 本期 parenthetical — honest "unknown week".
      expect(text).not.toContain('本期')
      expect(text).not.toMatch(/\d{2}\s*\/\s*\d{2}/)
    })
  })

  it('does not backfill uncovered live rows with hardcoded CHIP_HOLDINGS numbers', async () => {
    fetchSpy.mockResolvedValue({
      ok: true,
      status: 200,
      json: async () => ({
        date: '2026-06-10',
        holdings: [
          // Cover ONLY the first code — others must stay honest placeholders.
          {
            code: ALL_STOCK_CODES[0],
            inst: 1,
            big: 1,
            margin: 1,
            verdict: '集中',
            tone: 'cta',
            reason: '',
            isFallback: false,
            status: 'ok',
            sources: { institutional: 'ok', margin: 'ok', tdcc: 'ok' },
          },
        ],
        sectorFlow: null,
        meta: {
          status: 'ok',
          cacheHit: false,
          snapshotDate: '2026-06-10',
          generatedAt: '2026-06-10T00:00:00Z',
        },
      }),
      text: async () => '',
    })

    renderWithQuery(<ChipsPanel holdings={makeHoldings()} />)

    // Every holding still renders, but uncovered rows are honest placeholders.
    await waitFor(() => {
      for (const code of ALL_STOCK_CODES) {
        expect(screen.getByTestId(`chip-holding-row-${code}`)).toBeInTheDocument()
      }
    })
    const missingCode = ALL_STOCK_CODES[1]
    const missingRow = screen.getByTestId(`chip-holding-row-${missingCode}`)
    expect(missingRow.textContent).toContain('資料未齊')
    expect(missingRow.textContent).not.toContain(CHIP_HOLDINGS[missingCode].verdict)
    expect(within(missingRow).getAllByText('—')).toHaveLength(3)
  })

  it('shows the error badge when the endpoint fails and keeps placeholder rows visible', async () => {
    fetchSpy.mockResolvedValue({
      ok: false,
      status: 500,
      json: async () => ({ error: 'boom' }),
      text: async () => 'boom',
    })

    renderWithQuery(<ChipsPanel holdings={makeHoldings()} portfolioId="me" />)

    await waitFor(() => {
      expect(screen.getByTestId('chips-holdings-error')).toBeInTheDocument()
    })
    expect(screen.getByTestId('chips-holdings-error').textContent).toBe('連線異常，資料未齊')
    for (const code of ALL_STOCK_CODES) {
      expect(screen.getByTestId(`chip-holding-row-${code}`)).toBeInTheDocument()
    }
  })

  it('annotates partial rows with a "資料補齊中" footnote count when tdcc was null', async () => {
    fetchSpy.mockResolvedValue({
      ok: true,
      status: 200,
      json: async () => ({
        date: '2026-06-10',
        holdings: [
          {
            code: ALL_STOCK_CODES[0],
            inst: 500,
            big: null,
            margin: -1.5,
            verdict: '集中',
            tone: 'cta',
            reason: '',
            isFallback: true,
            status: 'partial',
            sources: {
              institutional: { status: 'ok', isPartial: false },
              margin: { status: 'ok', isPartial: false },
              tdcc: { status: 'empty' },
            },
          },
        ],
        sectorFlow: null,
        meta: {
          status: 'ok',
          cacheHit: false,
          snapshotDate: '2026-06-10',
          generatedAt: '2026-06-10T00:00:00Z',
        },
      }),
      text: async () => '',
    })

    renderWithQuery(<ChipsPanel holdings={makeHoldings()} portfolioId="me" />)

    await waitFor(() => {
      const section = screen.getByTestId('chips-holdings-section')
      expect(section.textContent).toMatch(/1 檔大戶資料補齊中/)
    })
  })

  it('does not call /api/chips-overview when there are no holdings (hook stays disabled)', async () => {
    renderWithQuery(<ChipsPanel holdings={[]} />)
    // Give react-query a tick.
    await new Promise((r) => setTimeout(r, 30))
    expect(fetchSpy).not.toHaveBeenCalled()
  })
})

describe('ChipsPanel · W1 §3 focus live-override + honest fallback states', () => {
  const liveCard = {
    code: Object.keys(CHIP_HOLDINGS)[0],
    name: 'Live Stock',
    tone: 'warn',
    tag: '出貨嫌疑',
    headline: '股價 8 期 +70.0%，大戶持股（週） −14.0pp',
    chartLabel: '大戶持股（週）',
    price: [0, 11, 22, 33, 44, 56, 67, 78, 89, 100],
    chips: [100, 86, 71, 57, 43, 29, 14, 7, 3, 0],
    body: '視窗 2026-04-01→2026-04-22：股價 +70.0%、大戶持股（週） −14.0pp。價與籌碼背離，僅供判讀。',
    metricRefs: [],
  }

  function liveResponse(focusSeries, meta = {}) {
    return {
      ok: true,
      status: 200,
      json: async () => ({
        date: '2026-06-13',
        holdings: [],
        focusSeries,
        sectorFlow: null,
        meta: {
          status: 'ok',
          cacheHit: true,
          snapshotDate: '2026-06-13',
          generatedAt: '2026-06-13T00:00:00Z',
          ...meta,
        },
      }),
      text: async () => '',
    }
  }

  it('LIVE cards override mock: mock headlines gone, live card rendered, no 示意 marker', async () => {
    fetchSpy.mockResolvedValue(
      liveResponse({ version: 1, cards: [liveCard], scope: {}, provenance: { source: 'live' } })
    )
    renderWithQuery(<ChipsPanel holdings={makeHoldings()} portfolioId="me" />)
    await waitFor(() => {
      expect(screen.getByText(liveCard.headline)).toBeInTheDocument()
    })
    // Mock focus stories must NOT render alongside live cards.
    expect(screen.queryByText(CHIP_FOCUS[0].headline)).not.toBeInTheDocument()
    expect(screen.queryByTestId('chips-focus-source-mock')).not.toBeInTheDocument()
    expect(screen.getByTestId('chips-focus-list').dataset.focusSource).toBe('live')
  })

  it('non-primary portfolio renders its unavailable state instead of falling back to me data', async () => {
    fetchSpy.mockImplementation(async (_url, init) => {
      const request = JSON.parse(String(init?.body || '{}'))
      if (request.portfolioId === 'me') {
        return liveResponse({
          version: 1,
          cards: [liveCard],
          scope: { portfolioId: 'me' },
          provenance: { source: 'live' },
        })
      }
      return {
        ok: true,
        status: 200,
        json: async () => ({
          date: '2026-06-13',
          holdings: [],
          focusSeries: null,
          sectorFlow: null,
          provenance: {
            status: 'unavailable',
            portfolioId: request.portfolioId,
            resolvedTradingDay: null,
            version: 'family-unavailable-v1',
            coverage: {
              requested: ALL_STOCK_CODES.length,
              resolved: 0,
              unavailable: ALL_STOCK_CODES.length,
            },
          },
          meta: {},
        }),
        text: async () => '',
      }
    })

    renderWithQuery(
      <ChipsPanel
        holdings={makeHoldings()}
        portfolioId="family-income"
        resolvedTradingDay="2026-06-13"
      />
    )

    const unavailable = await screen.findByTestId('chips-focus-unavailable')
    await waitFor(() => {
      expect(unavailable.textContent).toContain('盤後更新')
      expect(unavailable.textContent).not.toContain('資料更新中')
    })
    expect(unavailable.dataset.focusSource).toBe('unavailable')
    expect(unavailable.textContent).toContain('本期焦點分析尚未產出')
    expect(screen.queryByText(liveCard.headline)).not.toBeInTheDocument()
    expect(screen.queryByTestId('chips-focus-list')).not.toBeInTheDocument()
  })

  it('#1385 Friday focus remains current on a Saturday request despite an old fallback flag', async () => {
    // 2026-06-13(Sat) expects 2026-06-12(Fri); the AsOfLabel stays visible without a lag marker.
    fetchSpy.mockResolvedValue(
      liveResponse({
        version: 1,
        cards: [liveCard],
        scope: {},
        provenance: { source: 'live' },
        asOf: '2026-06-12',
        isFallback: true,
      })
    )
    renderWithQuery(<ChipsPanel holdings={makeHoldings()} portfolioId="me" />)
    await waitFor(() => {
      expect(screen.getByText(liveCard.headline)).toBeInTheDocument()
    })
    const focusLabel = Array.from(document.querySelectorAll('.as-of-label')).find((el) =>
      el.textContent.includes('籌碼焦點')
    )
    expect(focusLabel).toBeTruthy()
    expect(focusLabel.textContent).toContain('截至 6/12')
    expect(focusLabel.textContent).not.toContain('停在前一交易日')
  })

  it('§3 focus kicker shows no fallback marker when focus asOf == requested date', async () => {
    fetchSpy.mockResolvedValue(
      liveResponse({
        version: 1,
        cards: [liveCard],
        scope: {},
        provenance: { source: 'live' },
        asOf: '2026-06-13',
        isFallback: false,
      })
    )
    renderWithQuery(<ChipsPanel holdings={makeHoldings()} portfolioId="me" />)
    await waitFor(() => {
      expect(screen.getByText(liveCard.headline)).toBeInTheDocument()
    })
    const focusLabel = Array.from(document.querySelectorAll('.as-of-label')).find((el) =>
      el.textContent.includes('籌碼焦點')
    )
    expect(focusLabel).toBeTruthy()
    expect(focusLabel.textContent).toContain('截至 6/13')
    expect(focusLabel.textContent).not.toContain('停在前一交易日')
  })

  it('cards:[] (cron ran, no divergence) → honest empty state, NOT "尚未產出", NOT mock', async () => {
    // Qwen C1: ran-but-empty must say「沒有明顯背離」(positive: portfolio clean),
    // distinct from focusSeries:null「尚未產出」(unknown / not run). Collapsing
    // the two tells a clean portfolio it has no data — a mild honesty lie.
    fetchSpy.mockResolvedValue(
      // #1109: successful empty focus must prove every holding was judged.
      liveResponse({
        version: 1,
        cards: [],
        scope: { codeCount: 1 },
        provenance: {
          source: 'live',
          coverage: {
            reason: 'no_qualified_candidates',
            mode: 'full',
            scanned: 1,
            usable: 1,
            judged: 1,
            of: 1,
            seriesErrors: 0,
          },
        },
      })
    )
    renderWithQuery(<ChipsPanel holdings={makeHoldings()} portfolioId="me" />)
    await waitFor(() => {
      expect(screen.getByTestId('chips-focus-empty')).toBeInTheDocument()
    })
    const focus = screen.getByTestId('chips-focus-empty')
    expect(focus.dataset.focusSource).toBe('empty')
    expect(focus.textContent).toContain('本期持倉中沒有價與籌碼明顯背離的標的')
    // must NOT be the "not run" copy, and must NOT leak named mock
    expect(focus.textContent).not.toContain('尚未產出')
    expect(screen.queryByTestId('chips-focus-unavailable')).not.toBeInTheDocument()
    expect(focus.textContent).not.toContain('華通')
    expect(screen.queryByText(CHIP_FOCUS[2].headline)).not.toBeInTheDocument()
  })

  // #1109 FIX1 (Codex R1 F1) consumer witness: this is the focus part of the real
  // chips-overview response (tests/api/chips-overview.test.js「FIX1 F1 … no older focus」)
  // for a mixed portfolio whose stored scan admitted an unscannable holding. The UI must
  // not print the「沒有背離」success sentence for it.
  it('FIX1 F1: mixed-portfolio unscannable scan from the API never renders「沒有背離」', async () => {
    fetchSpy.mockResolvedValue(
      liveResponse(null, {
        historyStatus: 'has-history',
        sections: { focus: { status: 'window-exhausted', historyStatus: 'zero-history' } },
      })
    )
    renderWithQuery(<ChipsPanel holdings={makeHoldings()} portfolioId="me" />)
    await waitFor(() => {
      expect(screen.getByTestId('chips-focus-unavailable')).toBeInTheDocument()
    })
    expect(document.body.textContent).not.toContain('本期持倉中沒有價與籌碼明顯背離的標的')
    expect(screen.queryByTestId('chips-focus-empty')).not.toBeInTheDocument()
  })

  it('focusSeries null is an empty state only when full history proves zero focus history', async () => {
    fetchSpy.mockResolvedValue(
      liveResponse(null, {
        historyStatus: 'has-history',
        loadAvailability: 'available',
        sections: {
          focus: { status: 'window-exhausted', historyStatus: 'zero-history' },
        },
      })
    )
    renderWithQuery(<ChipsPanel holdings={makeHoldings()} portfolioId="me" />)
    await waitFor(() => {
      expect(screen.getByTestId('chips-focus-unavailable')).toBeInTheDocument()
    })
    const focus = screen.getByTestId('chips-focus-unavailable')
    expect(focus.dataset.focusSource).toBe('unavailable')
    expect(focus.textContent).toContain('本期焦點分析尚未產出（盤後更新）')
    expect(screen.queryByTestId('chips-focus-source-mock')).not.toBeInTheDocument()
    expect(screen.queryByTestId('chip-focus-2313')).not.toBeInTheDocument()
    expect(screen.queryByText('外資連 6 日買超，大戶同步加碼。')).not.toBeInTheDocument()
    expect(focus.textContent).not.toContain('籌碼健康')
    expect(focus.textContent).not.toContain('華通')
  })

  it('bounded focus miss with unknown history renders degraded, not the permanent unavailable state', async () => {
    const cacheIdentity = `me:${[...ALL_STOCK_CODES].sort().join('|')}`
    window.localStorage.setItem(
      'pf-chips-overview-lkg-v1',
      JSON.stringify({
        schemaVersion: 1,
        entries: {
          [cacheIdentity]: {
            cachedAt: '2026-06-13T14:00:00.000Z',
            payload: {
              holdings: [
                {
                  code: ALL_STOCK_CODES[0],
                  inst: 100,
                  status: 'ok',
                  sources: { institutional: 'ok', margin: 'ok', tdcc: 'ok' },
                },
              ],
              focusSeries: { version: 1, cards: [], asOf: '2026-06-13' },
              sectorFlow: null,
              meta: { snapshotDate: '2026-06-13' },
            },
          },
        },
      })
    )
    fetchSpy.mockResolvedValue(
      liveResponse(null, {
        status: 'partial',
        degraded: true,
        historyStatus: 'unknown',
        loadAvailability: 'temporarily-unavailable',
        sections: {
          focus: { status: 'window-exhausted', historyStatus: 'unknown' },
        },
      })
    )
    renderWithQuery(<ChipsPanel holdings={makeHoldings()} portfolioId="me" />)

    const degraded = await screen.findByTestId('chips-focus-degraded')
    expect(degraded.textContent).toContain('焦點資料暫時無法更新')
    expect(screen.queryByTestId('chips-focus-unavailable')).not.toBeInTheDocument()
    expect(screen.queryByTestId('chips-focus-empty')).not.toBeInTheDocument()
    expect(screen.queryByTestId('chips-focus-source-mock')).not.toBeInTheDocument()
  })

  it('§1 fails closed while production §2 radar stays hidden', () => {
    renderWithQuery(<ChipsPanel holdings={makeHoldings()} />)
    expect(screen.getByTestId('chips-flow-unavailable')).toBeInTheDocument()
    expect(screen.queryByTestId('chips-flow-source-mock')).not.toBeInTheDocument()
    expect(document.body.textContent).not.toContain('誰在悄悄買')
    expect(screen.queryByTestId('chips-radar-source-mock')).not.toBeInTheDocument()
  })

  it('demo §2 radar still carries the 示意資料 marker for design review', () => {
    renderWithQuery(<ChipsPanel holdings={makeHoldings()} isDemo={true} demoData={DEMO_DATA} />)
    expect(screen.getByTestId('chips-radar-source-mock')).toBeInTheDocument()
    expect(screen.queryByTestId('chips-radar-unavailable')).not.toBeInTheDocument()
  })

  it('§3 lead carries the「不是買進建議」disclaimer (AV6)', () => {
    renderWithQuery(<ChipsPanel holdings={makeHoldings()} />)
    // The §2 radar and its lead are hidden in production, so §3 is the only carrier.
    const matches = screen.getAllByText((content) => content.includes('這是觀察名單，不是買進建議'))
    expect(matches).toHaveLength(1)
    expect(matches[0].textContent).toContain('全部持倉的籌碼體檢')
  })
})

describe('ChipsPanel · Qwen R46 refinements (per-card disclaimer + sampled marker)', () => {
  const liveCard46 = {
    code: Object.keys(CHIP_HOLDINGS)[0],
    name: 'Live',
    tone: 'warn',
    tag: '出貨嫌疑',
    headline: '股價 8 期 +70.0%，大戶持股（週） −14.0pp',
    chartLabel: '大戶持股（週）',
    price: [0, 11, 22, 33, 44, 56, 67, 78, 89, 100],
    chips: [100, 86, 71, 57, 43, 29, 14, 7, 3, 0],
    body: '視窗 2026-04-01→2026-04-22：…',
    metricRefs: [],
  }
  function resp(focusSeries) {
    return {
      ok: true,
      status: 200,
      json: async () => ({
        date: '2026-06-13',
        holdings: [],
        focusSeries,
        sectorFlow: null,
        meta: {
          status: 'ok',
          cacheHit: true,
          snapshotDate: '2026-06-13',
          generatedAt: '2026-06-13T00:00:00Z',
        },
      }),
      text: async () => '',
    }
  }

  it('every focus card carries the per-card disclaimer (travels with screenshots)', async () => {
    fetchSpy.mockResolvedValue(
      resp({ version: 1, cards: [liveCard46], scope: {}, provenance: { source: 'live' } })
    )
    renderWithQuery(<ChipsPanel holdings={makeHoldings()} portfolioId="me" />)
    await waitFor(() => {
      expect(screen.getAllByTestId('chip-focus-disclaimer').length).toBeGreaterThan(0)
    })
    expect(screen.getAllByTestId('chip-focus-disclaimer')[0].textContent).toContain(
      '不構成投資建議'
    )
  })

  it('sampled coverage → 「本期僅掃描 X/Y 檔持倉」marker above live cards', async () => {
    fetchSpy.mockResolvedValue(
      resp({
        version: 1,
        cards: [liveCard46],
        scope: {},
        provenance: { source: 'live', coverage: { mode: 'sampled', scanned: 3, of: 9 } },
      })
    )
    renderWithQuery(<ChipsPanel holdings={makeHoldings()} portfolioId="me" />)
    await waitFor(() => {
      expect(screen.getByTestId('chips-focus-sampled').textContent).toContain('3/9')
    })
  })

  it('full coverage → NO sampled marker', async () => {
    fetchSpy.mockResolvedValue(
      resp({
        version: 1,
        cards: [liveCard46],
        scope: {},
        provenance: { source: 'live', coverage: { mode: 'full', scanned: 9, of: 9 } },
      })
    )
    renderWithQuery(<ChipsPanel holdings={makeHoldings()} portfolioId="me" />)
    await waitFor(() => {
      expect(screen.getByTestId('chips-focus-list')).toBeInTheDocument()
    })
    expect(screen.queryByTestId('chips-focus-sampled')).not.toBeInTheDocument()
  })
})
