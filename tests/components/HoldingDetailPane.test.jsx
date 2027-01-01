// @vitest-environment jsdom

import { readFileSync } from 'node:fs'
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import HoldingDetailPane from '../../src/components/holdings/HoldingDetailPane.jsx'
import {
  __resetBodyLockForTests,
  OverlayPortal,
  OverlayProvider,
} from '../../src/components/common/AppOverlay.jsx'
import { buildHoldingDetailDossier } from '../../src/lib/holdingDetailDossier.js'
import { __resetHoldingShareholdingCacheForTests } from '../../src/hooks/useHoldingShareholding.js'
import { __resetHoldingValuationCacheForTests } from '../../src/hooks/useHoldingValuation.js'

const cssSource = readFileSync('src/index.css', 'utf8')
const componentSource = readFileSync('src/components/holdings/HoldingDetailPane.jsx', 'utf8')
const originalMatchMedia = window.matchMedia

function mockMatchMedia(matches = false) {
  Object.defineProperty(window, 'matchMedia', {
    configurable: true,
    writable: true,
    value: vi.fn().mockImplementation((query) => ({
      matches,
      media: query,
      onchange: null,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      addListener: vi.fn(),
      removeListener: vi.fn(),
      dispatchEvent: vi.fn(),
    })),
  })
}

const canonicalDetail = {
  code: '702157',
  displayName: '華星光元大58購',
  pillarStatus: 'intact',
  position: {
    qty: 4000,
    cost: 1.29,
    price: 3.35,
    value: 13400,
    pnl: 8240,
    pct: 159.69,
    type: '權證',
  },
  valuation: {
    currentPrice: 3.35,
    targetPrice: 4.2,
    dividendYield: null,
  },
  freshness: {
    targets: '2026-05-08',
    fundamentals: '2026-05-05',
    daily: '2026-05-09',
    events: '2026-05-07',
    statuses: {
      targets: 'fresh',
      fundamentals: 'fresh',
      daily: 'fresh',
      events: 'fresh',
    },
  },
  thesis: {
    text: '主力在 4/15 進場後價量同步推升，距到期 3.5 個月、價內度高。',
    pillars: [
      { id: 'event', label: '事件', status: 'intact', trend: '主力站方' },
      { id: 'risk', label: '風險', status: 'intact', trend: '可接受' },
      { id: 'fundamental', label: '基本面', status: 'intact', trend: '訂單回升' },
    ],
  },
  recentDailyMentions: [
    { date: '2026-05-09', reportStage: '收盤摘要', mention: '主力沒收手，繼續抱' },
    { date: '2026-05-07', reportStage: '收盤摘要', mention: '量增 30%，站穩月線' },
  ],
  relatedEvents: [],
  institutionalFlow: {
    lastUpdated: '2026-05-09',
    total5d: 13,
    series: [
      { date: '2026-05-05', value: 2 },
      { date: '2026-05-06', value: -1 },
      { date: '2026-05-07', value: 3 },
      { date: '2026-05-08', value: 5 },
      { date: '2026-05-09', value: 4 },
    ],
  },
  shareholdingFlow: {
    lastUpdated: '2026-05-09',
    currentForeignRatio: 61.85,
    deltaForeignRatio5d: 0.55,
    upperLimitRatio: 100,
    proximity: 61.85,
    series: [
      { date: '2026-05-05', foreignShareRatio: 61.3 },
      { date: '2026-05-06', foreignShareRatio: 61.42 },
      { date: '2026-05-07', foreignShareRatio: 61.4 },
      { date: '2026-05-08', foreignShareRatio: 61.7 },
      { date: '2026-05-09', foreignShareRatio: 61.85 },
    ],
  },
}

// Independent synthetic owner source; no production eligibility factory supplies this fixture.
const TARGET_REPORT_DAY = '2026-07-15'
function useLegalTargetClock() {
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(new Date('2026-07-15T04:00:00Z'))
}
function attestedTargetRow(target, firm = 'Fixture brokerage') {
  const sourceUrl = 'https://reports.example/drawer-original'
  return {
    firm,
    target,
    date: TARGET_REPORT_DAY,
    sourceUrl,
    provenance: {
      evidenceKind: 'owner-attested',
      ingestionChannel: 'owner-form',
      attestedBy: 'owner',
      attestationId: 'drawer-source-proof',
      binding: {
        code: canonicalDetail.code,
        firm,
        target,
        reportDate: TARGET_REPORT_DAY,
        source: sourceUrl,
      },
    },
  }
}

function renderPane(detail = canonicalDetail, props = {}) {
  mockMatchMedia(false)
  return render(
    <HoldingDetailPane
      open
      detail={detail}
      portfolioTotalValue={93706.29}
      onClose={() => {}}
      {...props}
    />
  )
}

function StackedOverlay() {
  return (
    <OverlayPortal id="holding-stacked-overlay" kind="blocking">
      <div data-testid="holding-stacked-overlay">stacked</div>
    </OverlayPortal>
  )
}

function HoldingPaneStackHarness({ paneOpen = true, overlayOpen = false }) {
  return (
    <OverlayProvider>
      {paneOpen ? (
        <HoldingDetailPane
          open
          detail={canonicalDetail}
          portfolioTotalValue={93706.29}
          onClose={() => {}}
        />
      ) : null}
      {overlayOpen ? <StackedOverlay /> : null}
    </OverlayProvider>
  )
}

function recentNewsPubDate() {
  return new Date().toISOString()
}

function getVisibleFlowBarHeights() {
  return Array.from(document.querySelectorAll('.holding-drawer-flow-bar-cell')).map((cell) => {
    const positive = cell.querySelector('.holding-drawer-flow-bar.is-positive')
    const negative = cell.querySelector('.holding-drawer-flow-bar.is-negative')
    return Math.max(
      Number.parseFloat(positive?.style.height || '0') || 0,
      Number.parseFloat(negative?.style.height || '0') || 0
    )
  })
}

function getFreshnessChipIds() {
  return Array.from(
    document.querySelectorAll('[data-testid^="holding-drawer-freshness-chip-"]')
  ).map((chip) => chip.getAttribute('data-testid'))
}

function getCssRule(selector, { last = false } = {}) {
  const escapedSelector = selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  const matches = Array.from(
    cssSource.matchAll(
      new RegExp(`${escapedSelector}(?=[\\s,{.#:[>+~])[^{}]*\\{(?<rule>[\\s\\S]*?)\\}`, 'g')
    )
  )
  const match = last ? matches.at(-1) : matches[0]
  return match?.groups?.rule || ''
}

function getMobileCssRule(selector) {
  const escapedSelector = selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  return (
    cssSource.match(
      new RegExp(
        `@media \\(max-width: 640px\\)[\\s\\S]*?${escapedSelector}\\s*\\{(?<rule>[\\s\\S]*?)\\}`
      )
    )?.groups?.rule || ''
  )
}

describe('HoldingDetailPane canonical drawer first screen', () => {
  beforeEach(() => {
    document.body.style.overflow = ''
  })

  afterEach(() => {
    cleanup()
    vi.useRealTimers()
    __resetBodyLockForTests()
    __resetHoldingShareholdingCacheForTests()
    Object.defineProperty(window, 'matchMedia', {
      configurable: true,
      writable: true,
      value: originalMatchMedia,
    })
  })

  it('renders the large serif identity title and instrument sub kicker', () => {
    renderPane()

    expect(screen.getByTestId('holding-drawer-canonical-title')).toHaveTextContent('華星光元大58購')
    expect(screen.getByTestId('holding-drawer-canonical-subkicker')).toHaveTextContent(
      '權證 · 權證'
    )
    expect(cssSource).toMatch(
      /\.holding-drawer-canonical-title\s*\{[\s\S]*font-family:\s*var\(--font-headline/
    )
    expect(cssSource).toMatch(/\.holding-drawer-canonical-title\s*\{[\s\S]*font-weight:\s*900/)
  })

  it('renders positive P&L as the canonical CTA orange hero', () => {
    renderPane()

    const pnl = screen.getByTestId('holding-drawer-canonical-pnl')
    expect(pnl).toHaveTextContent('+$8,240')
    expect(pnl).toHaveClass('is-positive')
    expect(screen.getByTestId('holding-drawer-canonical-pnl-percent')).toHaveTextContent('+159.69%')

    const positiveRule =
      cssSource.match(
        /\.holding-drawer-canonical-pnl\.is-positive,[\s\S]*?\.holding-drawer-canonical-pnl-percent\.is-positive\s*\{[\s\S]*?\}/
      )?.[0] || ''
    expect(positiveRule).toContain('color: var(--cta')
  })

  it('renders negative P&L as the v2 editorial red negative token', () => {
    renderPane({
      ...canonicalDetail,
      position: {
        ...canonicalDetail.position,
        value: 1845,
        pnl: -227,
        pct: -10.99,
      },
    })

    const pnl = screen.getByTestId('holding-drawer-canonical-pnl')
    expect(pnl).toHaveTextContent('−$227')
    expect(pnl).toHaveClass('is-negative')
    expect(screen.getByTestId('holding-drawer-canonical-pnl-percent')).toHaveTextContent('−10.99%')

    const negativeRule =
      cssSource.match(
        /\.holding-drawer-canonical-pnl\.is-negative,[\s\S]*?\.holding-drawer-canonical-pnl-percent\.is-negative\s*\{[\s\S]*?\}/
      )?.[0] || ''
    expect(negativeRule).toContain('color: var(--negative')
  })

  it('SWEEP-38: drawer P&L that rounds to zero keeps the zero-positive money sign', () => {
    renderPane({
      ...canonicalDetail,
      position: {
        ...canonicalDetail.position,
        value: 1845,
        pnl: -0.3,
        pct: -0.001,
      },
    })

    const pnl = screen.getByTestId('holding-drawer-canonical-pnl')
    expect(pnl).toHaveTextContent('+$0')
    expect(pnl.textContent || '').not.toMatch(/−\$0|-\$0/)
  })

  it('SCAN-R4 part 2: a P&L% that rounds to zero shows +0.00%, never −0.00%', () => {
    // A holding fractionally below cost (pct ≈ -0.004) rounds to 0.00%. formatDrawerSignedPercent used to
    // pick the sign from the raw value → "−0.00%"; it now rounds first via the canonical primitive.
    renderPane({
      ...canonicalDetail,
      position: { ...canonicalDetail.position, value: 1845, pnl: -1, pct: -0.004 },
    })
    const pct = screen.getByTestId('holding-drawer-canonical-pnl-percent')
    expect(pct).toHaveTextContent('+0.00%')
    expect(pct.textContent).not.toMatch(/−0\.00|-0\.00/)
  })

  it('C1: a missing-price holding shows — for P&L, not a fabricated -100% wipeout', () => {
    // Normalized missing-price position: price=0 / value=0 / pnl=-cost / pct=-100, and no
    // valuation price to recover from. The drawer must surface — rather than −$60,000 / −100%.
    renderPane({
      ...canonicalDetail,
      code: '6488',
      displayName: '環球晶',
      position: { qty: 100, cost: 600, price: 0, value: 0, pnl: -60000, pct: -100, type: '股票' },
      valuation: { currentPrice: null, targetPrice: null, dividendYield: null },
    })

    expect(screen.getByTestId('holding-drawer-canonical-pnl')).toHaveTextContent('—')
    expect(screen.getByTestId('holding-drawer-canonical-pnl-percent')).toHaveTextContent('—')
    expect(screen.getByTestId('holding-drawer-canonical-pnl')).toHaveClass('is-neutral')
    expect(screen.getByTestId('holding-drawer-canonical-pnl')).not.toHaveClass('is-positive')
    expect(screen.getByTestId('holding-drawer-canonical-pnl-percent')).toHaveClass('is-neutral')
  })

  it('renders the POSITION four-cell grid with canonical labels and values', () => {
    renderPane()

    const grid = screen.getByTestId('holding-drawer-canonical-position-grid')
    expect(within(grid).getByText('持有股數')).toBeInTheDocument()
    expect(within(grid).getByText('4,000')).toBeInTheDocument()
    expect(within(grid).getByText('市值')).toBeInTheDocument()
    expect(within(grid).getByText('$13,400')).toBeInTheDocument()
    expect(within(grid).getByText('成本')).toBeInTheDocument()
    expect(within(grid).getByText('$1.29')).toBeInTheDocument()
    expect(within(grid).getByText('現價')).toBeInTheDocument()
    expect(within(grid).getByText('$3.35')).toBeInTheDocument()

    expect(cssSource).toMatch(
      /\.holding-drawer-canonical-position-grid\s*\{[\s\S]*grid-template-columns:\s*repeat\(2, minmax\(0, 1fr\)\)/
    )
    const mobilePositionRule =
      cssSource.match(
        /@media \(max-width: 640px\)[\s\S]*?\.holding-drawer-canonical-position-grid\s*\{(?<rule>[\s\S]*?)\}/
      )?.groups?.rule || ''
    expect(mobilePositionRule).toContain('gap: 18px')
    expect(mobilePositionRule).not.toContain('grid-template-columns')
  })

  it('renders the portfolio weight kicker', () => {
    renderPane()

    expect(screen.getByTestId('holding-drawer-canonical-weight')).toHaveTextContent(
      '佔總部位 14.3%'
    )
  })

  it('renders the drawer spec sections in the fixed decision order', () => {
    renderPane()

    const sections = screen.getAllByTestId('holding-drawer-section')
    expect(sections.map((section) => section.textContent)).toEqual([
      expect.stringContaining('部位'),
      expect.stringContaining('買進理由'),
      expect.stringContaining('估值'),
      expect.stringContaining('資料新鮮度'),
      expect.stringContaining('收盤判定 / 資料邊界'),
      expect.stringContaining('最近幾次收盤提及'),
      expect.stringContaining('法人動向 · 5 日'),
      expect.stringContaining('外資持股 · 5 日'),
      expect.stringContaining('產業新聞'),
    ])
  })

  it('SWEEP-38: compact evidence amount that rounds to zero does not carry a raw negative sign', () => {
    renderPane({
      ...canonicalDetail,
      closeBoundarySlice: {
        row: {
          code: canonicalDetail.code,
          verdict: '收盤判定資料已回填。',
        },
        byMetric: {
          revenue: {
            revenue: -0.0004,
            period: '2026/05',
          },
          balanceSheet: {
            shareholderEquity: -1_200_000,
          },
        },
        date: '2026/05/09',
      },
    })

    const chips = screen.getByTestId('holding-drawer-data-boundary-chips')
    expect(chips).toHaveTextContent('月營收 2026/05 NT$0')
    expect(chips).toHaveTextContent('股東權益=-1.2M')
    expect(chips.textContent || '').not.toMatch(/NT\$-0|NT\$−0/)
  })

  it('renders thesis, freshness chips, ritual mentions, flow bars, and only the two allowed actions', () => {
    renderPane()

    expect(screen.getByTestId('holding-drawer-thesis-text')).toHaveTextContent(
      '主力在 4/15 進場後價量同步推升'
    )
    expect(screen.queryByTestId('holding-drawer-pillars-grid')).not.toBeInTheDocument()
    const freshnessList = screen.getByTestId('holding-drawer-freshness-list')
    expect(freshnessList).toHaveAttribute('data-chip-phase', 'final')
    expect(freshnessList).toHaveTextContent('收盤摘要')
    expect(getFreshnessChipIds()).toEqual([
      'holding-drawer-freshness-chip-targets',
      'holding-drawer-freshness-chip-fundamentals',
      'holding-drawer-freshness-chip-daily',
      'holding-drawer-freshness-chip-events',
    ])
    expect(screen.getByTestId('holding-drawer-recent-list')).toHaveTextContent('主力沒收手')
    expect(screen.getByText('三大法人 5 日累計 +13 張')).toBeInTheDocument()
    expect(screen.getByTestId('holding-drawer-shareholding-flow')).toHaveAttribute(
      'data-state',
      'ready'
    )
    expect(screen.getByTestId('holding-drawer-shareholding-flow')).toHaveTextContent('61.85%')
    expect(screen.getByTestId('holding-drawer-shareholding-delta')).toHaveTextContent(
      '↑+0.55 個百分點'
    )
    expect(screen.getByTestId('holding-drawer-shareholding-delta')).toHaveAttribute(
      'aria-label',
      '外資持股 5 日上升 +0.55 個百分點'
    )
    expect(screen.getByRole('img', { name: /外資持股 5 日走勢/ })).toBeInTheDocument()
    expect(screen.getByTestId('holding-drawer-shareholding-meta')).toHaveTextContent(
      '上限 100.00% · 已使用 61.9% 空間'
    )

    const actions = screen.getByTestId('holding-drawer-actions')
    // V2 PR 3 (2026-06-01) drawer reconciliation: bottom action row removed
    // per drawer.jsx canonical (chat 4 landed: no broker-like bottom row).
    // 編輯論述 lives inside Thesis section now (holding-drawer-edit-thesis-primary).
    // 技術線圖 kept as a single subtle inline link (BUG-010 dogfood preserved).
    expect(within(actions).getByRole('link', { name: /技術線圖/ })).toBeInTheDocument()
    expect(within(actions).queryByRole('button', { name: '編輯買進理由' })).not.toBeInTheDocument()
    expect(within(actions).queryByRole('button', { name: '產業新聞' })).not.toBeInTheDocument()
    expect(actions).not.toHaveTextContent('加入觀察')
    expect(actions).not.toHaveTextContent('立即下單')
    expect(actions).not.toHaveTextContent('分享')
  })

  it('renders raw-share institutional rows from the dossier as lots', () => {
    const builtDetail = buildHoldingDetailDossier({
      code: '2330',
      holdings: [{ code: '2330', name: '台積電', qty: 1000, cost: 900, price: 950 }],
      holdingDossiers: [
        {
          code: '2330',
          name: '台積電',
          position: { qty: 1000, cost: 900, price: 950 },
          finmind: {
            institutional: [
              { date: '2026-05-08', foreign: 6_824_000, investment: 0, dealer: 0 },
              { date: '2026-05-07', foreign: 0, investment: 0, dealer: 0 },
              { date: '2026-05-06', foreign: 0, investment: 0, dealer: 0 },
              { date: '2026-05-05', foreign: 0, investment: 0, dealer: 0 },
              { date: '2026-05-04', foreign: 0, investment: 0, dealer: 0 },
            ],
          },
        },
      ],
    })

    renderPane({
      ...canonicalDetail,
      institutionalFlow: builtDetail.institutionalFlow,
    })

    expect(screen.getByText('三大法人 5 日累計 +6,824 張')).toBeInTheDocument()
    expect(screen.queryByText('三大法人 5 日累計 +6,824,000 張')).not.toBeInTheDocument()
  })

  it('SWEEP-38: institutional flow total that rounds to zero keeps the zero-positive lots sign', () => {
    renderPane({
      ...canonicalDetail,
      institutionalFlow: {
        ...canonicalDetail.institutionalFlow,
        total5d: -0.3,
        series: [
          { date: '2026-05-04', value: 0 },
          { date: '2026-05-05', value: 0 },
          { date: '2026-05-06', value: 0 },
          { date: '2026-05-07', value: 0 },
          { date: '2026-05-08', value: -0.3 },
        ],
      },
    })

    expect(screen.getByText('三大法人 5 日累計 +0 張')).toBeInTheDocument()
    expect(document.body.textContent || '').not.toMatch(/三大法人 5 日累計 [−-]0 張/)
  })

  it('PD-97 C2: sums 5x501 shares before rounding at display time (+3 張, not +5 張)', () => {
    const builtDetail = buildHoldingDetailDossier({
      code: '2330',
      holdings: [{ code: '2330', name: '台積電', qty: 1000, cost: 900, price: 950, type: '股票' }],
      holdingDossiers: [
        {
          code: '2330',
          name: '台積電',
          position: { qty: 1000, cost: 900, price: 950 },
          finmind: {
            institutional: [
              { date: '2026-05-08', foreign: 501, investment: 0, dealer: 0 },
              { date: '2026-05-07', foreign: 501, investment: 0, dealer: 0 },
              { date: '2026-05-06', foreign: 501, investment: 0, dealer: 0 },
              { date: '2026-05-05', foreign: 501, investment: 0, dealer: 0 },
              { date: '2026-05-04', foreign: 501, investment: 0, dealer: 0 },
            ],
          },
        },
      ],
    })

    renderPane({
      ...canonicalDetail,
      institutionalFlow: builtDetail.institutionalFlow,
    })

    expect(screen.getByText('三大法人 5 日累計 +3 張')).toBeInTheDocument()
    expect(screen.queryByText('三大法人 5 日累計 +5 張')).not.toBeInTheDocument()
  })

  it('PD-97 C2: [141,141,141,141,-64] shares sums to exact 0.5 lots and displays +1 張 (not +0 張 from float drift)', () => {
    const builtDetail = buildHoldingDetailDossier({
      code: '2330',
      holdings: [{ code: '2330', name: '台積電', qty: 1000, cost: 900, price: 950, type: '股票' }],
      holdingDossiers: [
        {
          code: '2330',
          name: '台積電',
          position: { qty: 1000, cost: 900, price: 950 },
          finmind: {
            institutional: [
              { date: '2026-05-08', foreign: -64, investment: 0, dealer: 0 },
              { date: '2026-05-07', foreign: 141, investment: 0, dealer: 0 },
              { date: '2026-05-06', foreign: 141, investment: 0, dealer: 0 },
              { date: '2026-05-05', foreign: 141, investment: 0, dealer: 0 },
              { date: '2026-05-04', foreign: 141, investment: 0, dealer: 0 },
            ],
          },
        },
      ],
    })

    renderPane({
      ...canonicalDetail,
      institutionalFlow: builtDetail.institutionalFlow,
    })

    expect(screen.getByText('三大法人 5 日累計 +1 張')).toBeInTheDocument()
    expect(screen.queryByText('三大法人 5 日累計 +0 張')).not.toBeInTheDocument()
  })

  it('renders freshness skeleton when freshness is null, not a latest/pending half-state', () => {
    renderPane({
      ...canonicalDetail,
      freshness: null,
    })

    const freshnessList = screen.getByTestId('holding-drawer-freshness-list')
    expect(freshnessList).toHaveAttribute('data-chip-phase', 'skeleton')
    expect(screen.getByTestId('holding-drawer-completeness-skeleton')).toBeInTheDocument()
    expect(
      document.querySelectorAll('[data-testid^="holding-drawer-freshness-skeleton-"]')
    ).toHaveLength(4)
    expect(getFreshnessChipIds()).toEqual([])
    expect(freshnessList).not.toHaveTextContent(/最新\s*(?:待補|未蒐集)/)
  })

  it('requires all four freshness status keys before rendering final chips', () => {
    renderPane({
      ...canonicalDetail,
      freshness: {
        ...canonicalDetail.freshness,
        statuses: {
          targets: 'fresh',
          fundamentals: 'aging',
          daily: 'fresh',
          research: 'fresh',
        },
      },
    })

    const freshnessList = screen.getByTestId('holding-drawer-freshness-list')
    expect(freshnessList).toHaveAttribute('data-chip-phase', 'skeleton')
    expect(getFreshnessChipIds()).toEqual([])
    expect(screen.getByTestId('holding-drawer-freshness-skeleton-events')).toBeInTheDocument()
  })

  it('renders aging freshness as its own 稍舊 chip state instead of stale', () => {
    expect(componentSource).toContain("if (grade === 'aging') return 'aging'")
    const agingRule = getCssRule('.holding-drawer-fresh-chip.is-aging')
    expect(agingRule).toContain('inset 3px')
    expect(agingRule).toContain('outline:')
    expect(
      getCssRule('.holding-drawer-fresh-chip.is-aging .holding-drawer-section-caps')
    ).toContain('#8a5f0a')

    renderPane({
      ...canonicalDetail,
      freshness: {
        ...canonicalDetail.freshness,
        statuses: {
          ...canonicalDetail.freshness.statuses,
          targets: 'aging',
        },
      },
    })

    const targetChip = screen.getByTestId('holding-drawer-freshness-chip-targets')
    expect(targetChip).toHaveClass('is-aging')
    expect(targetChip).not.toHaveClass('is-stale')
    expect(targetChip).toHaveTextContent('稍舊')
    expect(targetChip).not.toHaveTextContent('偏舊')
  })

  it('renders missing freshness copy as 未蒐集', () => {
    renderPane({
      ...canonicalDetail,
      freshness: {
        ...canonicalDetail.freshness,
        statuses: {
          ...canonicalDetail.freshness.statuses,
          targets: 'missing',
        },
      },
    })

    const targetChip = screen.getByTestId('holding-drawer-freshness-chip-targets')
    expect(targetChip).toHaveClass('is-missing')
    expect(targetChip).toHaveTextContent('未蒐集')
    expect(targetChip).not.toHaveTextContent('待補')
  })

  it('keeps the mapper boundary default at missing and gates undefined status values', () => {
    expect(componentSource).toMatch(
      /function mapFreshnessChipStatus\(grade\)[\s\S]*if \(grade === 'fresh'\) return 'fresh'[\s\S]*return 'missing'/
    )

    renderPane({
      ...canonicalDetail,
      freshness: {
        ...canonicalDetail.freshness,
        statuses: {
          ...canonicalDetail.freshness.statuses,
          events: undefined,
        },
      },
    })

    expect(screen.getByTestId('holding-drawer-freshness-list')).toHaveAttribute(
      'data-chip-phase',
      'skeleton'
    )
    expect(getFreshnessChipIds()).toEqual([])
  })

  it('locks Qwen Sprint 3 §5 drawer aesthetics without adding share actions', () => {
    renderPane()

    expect(screen.getByTestId('holding-drawer-canonical-topline')).toHaveTextContent('持倉詳情')
    expect(screen.getByTestId('holding-drawer-canonical-code')).toHaveTextContent('702157')
    expect(screen.getByTestId('holding-drawer-canonical-title')).toHaveClass('serif')
    expect(screen.getByTestId('holding-drawer-canonical-pnl-meta')).toHaveTextContent(
      '2026.05.09 · 權證'
    )

    expect(getCssRule('.holding-drawer-canonical-shell')).toContain('padding: 32px 36px 80px')
    expect(getCssRule('.holding-drawer-canonical-shell')).toContain(
      'background: var(--bone-soft, #fafaf7)'
    )
    expect(getCssRule('.holding-drawer-canonical-shell')).toContain(
      'border-left: 1px solid rgba(11, 18, 14, 0.1)'
    )
    expect(getCssRule('.holding-drawer-canonical-topline')).toContain('letter-spacing: 0.18em')
    expect(getCssRule('.holding-drawer-canonical-identity')).toContain('margin-top: 28px')
    expect(getCssRule('.holding-drawer-divider')).toContain('height: 1px')
    expect(getCssRule('.holding-drawer-divider')).toContain('background: var(--bone-deep')
    expect(getCssRule('.holding-drawer-canonical-pnl-block')).toContain('margin-top: 0')
    expect(getCssRule('.holding-drawer-canonical-code')).toContain('font-size: 11px')
    expect(getCssRule('.holding-drawer-canonical-code')).toContain('letter-spacing: 0.12em')
    expect(getCssRule('.holding-drawer-canonical-title')).toContain('letter-spacing: -0.02em')
    expect(getCssRule('.holding-drawer-canonical-subkicker', { last: true })).toContain(
      'letter-spacing: 0.18em'
    )
    expect(getCssRule('.holding-drawer-canonical-pnl')).toContain(
      'font-size: clamp(56px, 9vw, 96px)'
    )
    expect(getCssRule('.holding-drawer-canonical-pnl')).toContain('letter-spacing: -0.04em')
    // Sprint 3 Codex R1 fix — backdrop blur (was committed without the
    // line, even though the staging step ran post-edit). Re-asserted here
    // so the regression is locked.
    expect(getCssRule('.editorial-drawer-backdrop')).toContain('backdrop-filter: blur(2px)')
    expect(getCssRule('.editorial-drawer-backdrop')).toContain('-webkit-backdrop-filter: blur(2px)')
    // Mobile P&L clamp must scale DOWN from the desktop value, not match it.
    expect(getMobileCssRule('.holding-drawer-canonical-pnl')).toContain(
      'font-size: clamp(48px, 13vw, 72px)'
    )
    expect(getCssRule('.holding-drawer-canonical-pnl-percent')).toContain(
      'font-size: clamp(20px, 5vw, 28px)'
    )
    expect(getCssRule('.holding-drawer-canonical-pnl-percent')).toContain('opacity: 0.7')
    expect(getCssRule('.holding-drawer-canonical-pnl-meta')).toContain('letter-spacing: 0.04em')
    expect(getCssRule('.holding-drawer-section')).toContain('margin-top: 32px')
    expect(getCssRule('.holding-drawer-section')).toContain('padding-top: 24px')
    expect(getCssRule('.holding-drawer-section-body')).toContain('margin-top: 12px')
    expect(getCssRule('.holding-drawer-dcell')).toContain(
      'box-shadow: 0 4px 12px rgba(11, 18, 14, 0.06)'
    )
    expect(getCssRule('.holding-drawer-technical-chart-row')).toContain('margin-top: 32px')

    const actions = screen.getByTestId('holding-drawer-actions')
    // V2 PR 3 (2026-06-01): bottom row reduced to a single inline tech-chart
    // link only. 編輯論述 button moved into the Thesis section.
    expect(within(actions).queryAllByRole('button')).toHaveLength(0)
    expect(within(actions).getAllByRole('link')).toHaveLength(1)
    expect(within(actions).queryByRole('button', { name: /分享/ })).not.toBeInTheDocument()
    expect(within(actions).queryByRole('link', { name: /分享/ })).not.toBeInTheDocument()
  })

  // B3 chart deep-link wiring (per docs/research/2026-05-12-chart-provider-deeplink.md)
  // PR-B (2026-05-26): switched from window.open to <a target="_blank">
  // because window.open is silently blocked by popup blockers (BUG-010
  // dogfood report: "click does nothing"). Asserts now check the
  // anchor's href/target/rel instead of window.open spy.
  it('PR-B: renders Yahoo technical analysis anchor for normal stocks (no popup blocker dependency)', () => {
    renderPane({ ...canonicalDetail, code: '2330' })
    const link = screen.getByTestId('holding-drawer-technical-chart-action')
    expect(link.tagName).toBe('A')
    expect(link.getAttribute('href')).toBe(
      'https://tw.stock.yahoo.com/quote/2330/technical-analysis'
    )
    expect(link.getAttribute('target')).toBe('_blank')
    expect(link.getAttribute('rel')).toBe('noopener noreferrer')
  })

  it('PR-B: renders Yahoo technical analysis anchor for warrants too (R3 verified for 702157)', () => {
    renderPane({ ...canonicalDetail, code: '702157' })
    const link = screen.getByTestId('holding-drawer-technical-chart-action')
    expect(link.tagName).toBe('A')
    expect(link.getAttribute('href')).toBe(
      'https://tw.stock.yahoo.com/quote/702157/technical-analysis'
    )
    expect(link.getAttribute('target')).toBe('_blank')
  })

  it('V2 PR 3: hides the technical-chart row entirely when stock code is missing', () => {
    // PR 3 drawer reconciliation: single inline link only; when no usable
    // code, nothing renders rather than a disabled-button placeholder.
    renderPane({ ...canonicalDetail, code: '' })
    expect(screen.queryByTestId('holding-drawer-actions')).not.toBeInTheDocument()
    expect(screen.queryByTestId('holding-drawer-technical-chart-action')).not.toBeInTheDocument()
  })

  it('PR-B: window.open is NOT invoked on click (popup-blocker safe path)', () => {
    const originalOpen = window.open
    const openSpy = vi.fn()
    window.open = openSpy
    try {
      renderPane({ ...canonicalDetail, code: '2330' })
      fireEvent.click(screen.getByTestId('holding-drawer-technical-chart-action'))
      // Anchor navigation is handled by the browser, not by our JS.
      // window.open MUST NOT be called — that was the bug.
      expect(openSpy).not.toHaveBeenCalled()
    } finally {
      window.open = originalOpen
    }
  })

  it('renders IndustryNewsCard from newsEvents · empty when no related stocks match', () => {
    mockMatchMedia(false)
    const newsEvents = [
      {
        title: '不相關公司利多',
        source: '經濟日報',
        pubDate: recentNewsPubDate(),
        relatedStocks: [{ code: '9999', name: '其他股' }],
      },
    ]
    render(
      <HoldingDetailPane
        open
        detail={canonicalDetail}
        portfolioTotalValue={93706.29}
        onClose={() => {}}
        newsEvents={newsEvents}
      />
    )
    expect(screen.getByTestId('industry-news-card')).toHaveAttribute('data-state', 'empty')
  })

  it('renders IndustryNewsCard with items when newsEvents.relatedStocks matches the drawer stock', () => {
    mockMatchMedia(false)
    const newsEvents = [
      {
        title: '華星光元大58購 主力增持',
        source: '中央社',
        pubDate: recentNewsPubDate(),
        relatedStocks: [{ code: canonicalDetail.code, name: canonicalDetail.displayName }],
      },
    ]
    render(
      <HoldingDetailPane
        open
        detail={canonicalDetail}
        portfolioTotalValue={93706.29}
        onClose={() => {}}
        newsEvents={newsEvents}
      />
    )
    expect(screen.getByTestId('industry-news-card')).toHaveAttribute('data-state', 'ready')
    expect(screen.getByText('華星光元大58購 主力增持')).toBeInTheDocument()
  })

  // Sprint 3 commit 7 — 9-section drawer keeps section caps visible even
  // when the underlying data is empty; empty rows render a small grey
  // placeholder instead of the whole section disappearing.
  it('renders 法人動向 section with empty placeholder when institutionalFlow is missing', () => {
    const detailWithoutFlow = { ...canonicalDetail, institutionalFlow: null }
    render(
      <HoldingDetailPane
        open
        detail={detailWithoutFlow}
        portfolioTotalValue={93706.29}
        onClose={() => {}}
      />
    )
    expect(screen.getByText('法人動向 · 5 日')).toBeInTheDocument()
    // B-009 (full-sweep 2026-05-25): empty-state copy softened from
    // bureaucratic 「法人動向資料尚未到齊…」 to conversational
    // 「法人動向還在補，等齊了再給你看 5 日進出。」.
    expect(screen.getByTestId('holding-drawer-flow-empty')).toHaveTextContent('法人動向還在補')
    expect(screen.getByTestId('holding-drawer-flow-empty')).not.toHaveTextContent(
      '法人動向資料尚未到齊'
    )
    // The flow bars should not render in empty mode.
    expect(document.querySelector('.holding-drawer-flow-bar-cell')).toBeNull()
  })

  it('renders 外資持股 section with empty placeholder when shareholdingFlow is missing', async () => {
    __resetHoldingShareholdingCacheForTests()
    const originalFetch = globalThis.fetch
    globalThis.fetch = vi.fn().mockImplementation(async (url) => {
      if (String(url).includes('dataset=shareholding')) {
        return {
          ok: true,
          status: 200,
          json: async () => ({ success: true, data: [] }),
        }
      }
      return { ok: true, status: 304, json: async () => ({}) }
    })

    try {
      const detailWithoutShareholding = { ...canonicalDetail, shareholdingFlow: null }
      render(
        <HoldingDetailPane
          open
          detail={detailWithoutShareholding}
          portfolioTotalValue={93706.29}
          onClose={() => {}}
        />
      )
      expect(screen.getByText('外資持股 · 5 日')).toBeInTheDocument()
      await waitFor(() => {
        expect(screen.getByTestId('holding-drawer-shareholding-empty')).toHaveTextContent(
          '這一檔沒有外資持股資料'
        )
      })
      expect(screen.getByTestId('holding-drawer-shareholding-empty')).toHaveAttribute(
        'data-state',
        'empty'
      )
      expect(screen.queryByTestId('holding-drawer-shareholding-flow')).not.toBeInTheDocument()
    } finally {
      globalThis.fetch = originalFetch
      __resetHoldingShareholdingCacheForTests()
    }
  })

  it('renders loading copy while 外資持股 fetch is in flight and never claims empty', () => {
    __resetHoldingShareholdingCacheForTests()
    const originalFetch = globalThis.fetch
    globalThis.fetch = vi.fn().mockImplementation((url) => {
      if (String(url).includes('dataset=shareholding')) {
        return new Promise(() => {})
      }
      return Promise.resolve({ ok: true, status: 304, json: async () => ({}) })
    })

    try {
      const detailWithoutShareholding = { ...canonicalDetail, shareholdingFlow: null }
      render(
        <HoldingDetailPane
          open
          detail={detailWithoutShareholding}
          portfolioTotalValue={93706.29}
          onClose={() => {}}
        />
      )
      const loading = screen.getByTestId('holding-drawer-shareholding-loading')
      expect(loading).toHaveTextContent('正在讀外資持股')
      expect(loading).toHaveAttribute('data-state', 'loading')
      expect(screen.queryByTestId('holding-drawer-shareholding-empty')).toBeNull()
      expect(document.body.textContent || '').not.toContain('這一檔沒有外資持股資料')
    } finally {
      globalThis.fetch = originalFetch
      __resetHoldingShareholdingCacheForTests()
    }
  })

  it('renders error copy when 外資持股 fetch fails, never caches failure, and retries on reopen', async () => {
    __resetHoldingShareholdingCacheForTests()
    const originalFetch = globalThis.fetch
    let shareholdingCalls = 0
    globalThis.fetch = vi.fn().mockImplementation(async (url) => {
      if (String(url).includes('dataset=shareholding')) {
        shareholdingCalls += 1
        if (shareholdingCalls === 1) {
          return { ok: false, status: 500, json: async () => ({ error: 'upstream down' }) }
        }
        return {
          ok: true,
          status: 200,
          json: async () => ({
            success: true,
            data: [
              { date: '2026-05-05', foreignShareRatio: 61.3, foreignUpperLimitRatio: 100 },
              { date: '2026-05-09', foreignShareRatio: 61.85, foreignUpperLimitRatio: 100 },
            ],
          }),
        }
      }
      return { ok: true, status: 304, json: async () => ({}) }
    })

    try {
      const detailWithoutShareholding = { ...canonicalDetail, shareholdingFlow: null }
      const { rerender } = render(
        <HoldingDetailPane
          open
          detail={detailWithoutShareholding}
          portfolioTotalValue={93706.29}
          onClose={() => {}}
        />
      )
      await waitFor(() => {
        expect(screen.getByTestId('holding-drawer-shareholding-error')).toHaveTextContent(
          '外資持股沒讀到，關掉再開一次會重讀'
        )
      })
      expect(screen.getByTestId('holding-drawer-shareholding-error')).toHaveAttribute(
        'data-state',
        'error'
      )
      expect(document.body.textContent || '').not.toContain('這一檔沒有外資持股資料')

      rerender(
        <HoldingDetailPane
          open={false}
          detail={detailWithoutShareholding}
          portfolioTotalValue={93706.29}
          onClose={() => {}}
        />
      )
      rerender(
        <HoldingDetailPane
          open
          detail={detailWithoutShareholding}
          portfolioTotalValue={93706.29}
          onClose={() => {}}
        />
      )

      await waitFor(() => {
        expect(screen.getByTestId('holding-drawer-shareholding-flow')).toHaveTextContent('61.85%')
      })
      expect(shareholdingCalls).toBe(2)
    } finally {
      globalThis.fetch = originalFetch
      __resetHoldingShareholdingCacheForTests()
    }
  })

  it('locks the background scroll with body.drawer-open while mounted and restores it on close', () => {
    const { unmount } = renderPane()

    expect(document.body).toHaveClass('drawer-open')
    expect(document.body.style.overflow).toBe('hidden')

    unmount()

    expect(document.body).not.toHaveClass('drawer-open')
    expect(document.body.style.overflow).toBe('')
  })

  it('keeps the shared body lock while a stacked overlay outlives the holding drawer', () => {
    document.body.style.overflow = 'auto'

    const { rerender } = render(<HoldingPaneStackHarness paneOpen />)

    expect(document.body).toHaveClass('drawer-open')
    expect(document.body.style.overflow).toBe('hidden')

    rerender(<HoldingPaneStackHarness paneOpen overlayOpen />)

    expect(screen.getByTestId('holding-stacked-overlay')).toBeInTheDocument()
    expect(document.body.style.overflow).toBe('hidden')

    rerender(<HoldingPaneStackHarness paneOpen={false} overlayOpen />)

    expect(screen.queryByTestId('holding-detail-pane-overlay')).not.toBeInTheDocument()
    expect(screen.getByTestId('holding-stacked-overlay')).toBeInTheDocument()
    expect(document.body).toHaveClass('drawer-open')
    expect(document.body.style.overflow).toBe('hidden')

    rerender(<HoldingPaneStackHarness paneOpen={false} overlayOpen={false} />)

    expect(document.body).not.toHaveClass('drawer-open')
    expect(document.body.style.overflow).toBe('auto')
  })

  it('closes from top button, backdrop, and Escape without relying on row state', () => {
    const onClose = vi.fn()
    renderPane(canonicalDetail, { onClose })

    fireEvent.click(screen.getByTestId('holding-detail-pane-close-top'))
    fireEvent.click(screen.getByTestId('holding-detail-pane-overlay'))
    fireEvent.keyDown(document, { key: 'Escape' })

    expect(onClose).toHaveBeenCalledTimes(3)
  })

  it('applies DRAWER-SPEC §5.2 mobile drawer sizing, scroll, and touch target rules', () => {
    mockMatchMedia(true)
    render(<HoldingDetailPane open detail={canonicalDetail} onClose={() => {}} />)

    const panel = screen.getByTestId('holding-detail-pane-mobile')
    expect(panel.style.width).toBe('100vw')
    expect(panel.style.height).toBe('100%')
    expect(panel.style.maxHeight).toBe('100%')
    expect(panel.style.overflowY).toBe('auto')
    expect(componentSource).toContain("WebkitOverflowScrolling: 'touch'")

    expect(getMobileCssRule('.holding-drawer-canonical-shell')).toContain('padding: 24px 20px 96px')
    expect(getMobileCssRule('.holding-drawer-canonical-topbar')).toContain('position: static')
    expect(getMobileCssRule('.holding-drawer-canonical-close')).toContain('min-height: 44px')
    expect(getMobileCssRule('.holding-drawer-canonical-close')).toContain('font-size: 16px')
    // V2 PR 3 (2026-06-01): bottom row reduced to single inline 技術線圖 link.
    // Mobile rule shifts to padding for the link (44px touch target retained).
    expect(getMobileCssRule('.holding-drawer-technical-chart-link')).toContain('padding: 10px 0')
  })

  it('applies DRAWER-SPEC §5.2 mobile typography and section density rules', () => {
    expect(getMobileCssRule('.holding-drawer-canonical-title')).toContain(
      'font-size: clamp(28px, 7vw, 36px)'
    )
    expect(getMobileCssRule('.holding-drawer-canonical-pnl')).toContain(
      'font-size: clamp(48px, 13vw, 72px)'
    )
    expect(getMobileCssRule('.holding-drawer-canonical-pnl-percent')).toContain(
      'font-size: clamp(20px, 5vw, 28px)'
    )
    expect(getMobileCssRule('.holding-drawer-canonical-position-grid')).toContain('gap: 18px')
    expect(getMobileCssRule('.holding-drawer-dcell-value')).toContain('font-size: 19px')
    expect(getMobileCssRule('.holding-drawer-thesis-text')).toContain('max-width: none')
    expect(getMobileCssRule('.holding-drawer-thesis-text')).toContain('font-size: 15px')
    expect(getMobileCssRule('.holding-drawer-valuation-grid')).toContain('gap: 12px')
    expect(getMobileCssRule('.holding-drawer-completeness-chip')).toContain('padding: 8px 12px')
    expect(getMobileCssRule('.holding-drawer-recent-date')).toContain('width: 64px')
    expect(getMobileCssRule('.holding-drawer-flow-bars')).toContain('height: 56px')
  })

  it('closes the mobile drawer when the drag handle moves downward past threshold', () => {
    const onClose = vi.fn()
    mockMatchMedia(true)
    render(<HoldingDetailPane open detail={canonicalDetail} onClose={onClose} />)

    fireEvent.pointerDown(screen.getByTestId('holding-detail-pane-drag-handle'), {
      button: 0,
      pointerType: 'touch',
      clientY: 12,
    })
    fireEvent.pointerMove(window, { clientY: 126 })
    fireEvent.pointerUp(window)

    expect(onClose).toHaveBeenCalledTimes(1)
  })

  it('prefers institutionalFlow.total5d for the flow summary when supplied in lots', () => {
    renderPane({
      ...canonicalDetail,
      institutionalFlow: {
        total5d: 42,
        series: [1, 1, 1, 1, 1],
      },
    })

    expect(screen.getByText('三大法人 5 日累計 +42 張')).toBeInTheDocument()
    expect(screen.queryByText('三大法人 5 日累計 +5 張')).not.toBeInTheDocument()
  })

  it('flow bar heights are proportional to max abs value (not clamped at 60)', () => {
    renderPane({
      ...canonicalDetail,
      institutionalFlow: {
        total5d: 30000,
        series: [
          { value: 100000 },
          { value: 50000 },
          { value: 0 },
          { value: -200000 },
          { value: 80000 },
        ],
      },
    })

    expect(getVisibleFlowBarHeights()).toEqual([30, 15, 2, 60, 24])
  })

  it('flow bar shows min 2px even when value is 0', () => {
    renderPane({
      ...canonicalDetail,
      institutionalFlow: {
        total5d: 0,
        series: [0, 0, 0, 0, 0],
      },
    })

    expect(getVisibleFlowBarHeights()).toEqual([2, 2, 2, 2, 2])
  })

  it('opens the thesis editor from the Thesis-section edit button', () => {
    // V2 PR 3: bottom-row 編輯論述 dup removed; only the in-Thesis button
    // (holding-drawer-edit-thesis-primary) opens the editor now.
    const onOpenThesisEditor = vi.fn()
    renderPane(canonicalDetail, {
      thesisWriteEnabled: true,
      onOpenThesisEditor,
    })

    fireEvent.click(screen.getByTestId('holding-drawer-edit-thesis-primary'))

    expect(onOpenThesisEditor).toHaveBeenCalledTimes(1)
    expect(onOpenThesisEditor).toHaveBeenCalledWith('702157')
  })

  it('F3 P-13: shows honest empty copy without false auto-observe promises and removes unused pillars section', () => {
    renderPane({
      ...canonicalDetail,
      thesis: { text: '', pillars: [] },
      recentDailyMentions: [],
      institutionalFlow: null,
    })

    expect(screen.getByTestId('holding-drawer-thesis-text')).toHaveTextContent('還沒寫買進理由。')
    expect(screen.getByTestId('holding-drawer-thesis-text')).not.toHaveTextContent('自動觀察')
    expect(screen.getByTestId('holding-drawer-edit-thesis-primary')).toHaveTextContent(
      '去寫買進理由 →'
    )
    expect(screen.queryByText('論述支柱')).not.toBeInTheDocument()
    expect(screen.queryByTestId('holding-drawer-pillars-empty')).not.toBeInTheDocument()
    expect(screen.getByTestId('holding-drawer-recent-empty')).toHaveTextContent(
      '最近幾次收盤分析還沒提到這檔。'
    )
    expect(screen.getByTestId('holding-drawer-recent-empty')).not.toHaveTextContent(
      '等資料補齊就會把這檔放進觀察'
    )
    expect(screen.queryByText(/三大法人 5 日累計/)).not.toBeInTheDocument()
  })

  // Sprint C / B11 (2026-05-11): fresh /api/valuation overrides stale dossier
  it('merges fresh /api/valuation data over stale dossier valuation cells', async () => {
    useLegalTargetClock()

    __resetHoldingValuationCacheForTests()
    const originalFetch = globalThis.fetch
    globalThis.fetch = vi.fn().mockResolvedValue({
      ok: true,
      status: 200,
      json: async () => ({
        targetPrice: 5.5,
        currentPrice: 4.0,
        dividendYield: 3.45,
        currentPriceAsOf: TARGET_REPORT_DAY,
      }),
    })

    try {
      renderPane({
        ...canonicalDetail,
        valuation: {
          currentPrice: 3.35,
          targetPrice: 4.2,
          dividendYield: null,
        },
        targetDossier: {
          code: canonicalDetail.code,
          position: { ...canonicalDetail.position, asOf: TARGET_REPORT_DAY },
          targets: [attestedTargetRow(4.2, 'Fixture brokerage')],
        },
      })

      // The dossier `targetPrice: 4.2` should be overridden by fresh `5.5`.
      // Scope to the valuation grid because the target price now also appears
      // as a labeled tick in the PricePositionBar (Phase 6.4 UI spec wired into
      // the drawer). The valuation grid is the canonical surface for this assert.
      // Phase 6.4 R6: target cell now uses formatDrawerPrice (2 decimals
      // when |value| < 10) instead of formatDrawerMoney (always 0 decimals),
      // so 5.5 → `$5.50` not `$6`. Closes Codex R5 P2 tiny-positive `$0`.
      expect(
        within(screen.getByTestId('holding-drawer-valuation-grid')).getByText('$4.20')
      ).toBeInTheDocument()
      const valuationGrid = await screen.findByTestId('holding-drawer-valuation-grid')
      await waitFor(() => {
        expect(within(valuationGrid).getByText('3.45%')).toBeInTheDocument()
      })
      expect(within(valuationGrid).getByText('3.45%')).toBeInTheDocument()
      // distance: (5.5 - 4) / 4 = +37.5%
      expect(within(valuationGrid).getByText('$4.20')).toBeInTheDocument()
      expect(within(valuationGrid).queryByText('$5.50')).not.toBeInTheDocument()
      expect(within(valuationGrid).queryByText('+37.5%')).not.toBeInTheDocument()
      expect(within(valuationGrid).getByText('+5.0%')).toBeInTheDocument()
      expect(globalThis.fetch).toHaveBeenCalledWith(
        expect.stringContaining('code=702157'),
        expect.any(Object)
      )
    } finally {
      globalThis.fetch = originalFetch
      __resetHoldingValuationCacheForTests()
    }
  })

  it('falls back to dossier valuation when /api/valuation fetch fails', async () => {
    useLegalTargetClock()

    __resetHoldingValuationCacheForTests()
    const originalFetch = globalThis.fetch
    globalThis.fetch = vi.fn().mockResolvedValue({
      ok: false,
      status: 500,
      json: async () => ({}),
    })

    try {
      renderPane({
        ...canonicalDetail,
        valuation: {
          currentPrice: 3.35,
          targetPrice: 4.2,
          dividendYield: 2.1,
        },
        targetDossier: {
          code: canonicalDetail.code,
          position: { ...canonicalDetail.position, asOf: TARGET_REPORT_DAY },
          targets: [attestedTargetRow(4.2, 'Fixture brokerage')],
        },
      })

      // Dossier values remain since fresh fetch failed. Scope to the valuation
      // grid because the dossier targetPrice now also surfaces in the bar.
      // R6 formatter change: 4.2 → `$4.20` (formatDrawerPrice 2 decimals).
      const valuationGrid = await screen.findByTestId('holding-drawer-valuation-grid')
      expect(within(valuationGrid).getByText('$4.20')).toBeInTheDocument()
      expect(within(valuationGrid).getByText('2.10%')).toBeInTheDocument()
    } finally {
      globalThis.fetch = originalFetch
      __resetHoldingValuationCacheForTests()
    }
  })

  // Phase 6.4 R5 (Codex R4 P1 fix): zero-sentinel fallthrough test.
  // R4 version was a false positive — `券商均目標 $4` was rendered from
  // dossier alone during the initial loading render (before the fresh
  // fetch resolved), so the assertion passed even if `fresh.targetPrice=0`
  // never landed. R5 fixes by waiting for a FRESH-ONLY signal first:
  // `1.50%` dividend yield (dossier has dividendYield: null, so this text
  // only appears AFTER fresh resolves). Also asserts the fetch was
  // actually called so a future change that breaks the mock infrastructure
  // surfaces as a test failure.
  it('R5: fresh.targetPrice=0 zero-sentinel falls through to dossier target (locked by fresh-only signal)', async () => {
    useLegalTargetClock()

    __resetHoldingValuationCacheForTests()
    const originalFetch = globalThis.fetch
    globalThis.fetch = vi.fn().mockResolvedValue({
      ok: true,
      status: 200,
      json: async () => ({
        targetPrice: 0, // sentinel: "no analyst coverage from fresh source"
        currentPrice: 4.0,
        dividendYield: 1.5, // fresh-only signal (dossier has null)
        currentPriceAsOf: TARGET_REPORT_DAY,
      }),
    })

    try {
      renderPane({
        ...canonicalDetail,
        valuation: {
          currentPrice: 3.35,
          targetPrice: 4.2,
          dividendYield: null, // forces 1.50% to only appear if fresh lands
        },
        targetDossier: {
          code: canonicalDetail.code,
          position: { ...canonicalDetail.position, asOf: TARGET_REPORT_DAY },
          targets: [attestedTargetRow(4.2, 'Fixture brokerage')],
        },
      })

      const valuationGrid = await screen.findByTestId('holding-drawer-valuation-grid')

      // Gate 1 — wait for fresh fetch to actually land. `1.50%` only
      // renders after `fresh.dividendYield: 1.5` is applied. If this
      // never appears, the mock infrastructure or fetch wiring is broken
      // and the next assertion would be meaningless.
      await waitFor(() => {
        expect(within(valuationGrid).getByText('1.50%')).toBeInTheDocument()
      })

      // Gate 2 — prove the fetch was actually called (test-infra robustness;
      // covers Qwen R4 F2 hardening).
      expect(globalThis.fetch).toHaveBeenCalled()

      // Now the real assertion: under R5/`firstPositiveNumber` semantics
      // the fresh `targetPrice: 0` is skipped, dossier `4.2` wins, valuation
      // cell renders. Pre-R3 (R2 semantics) would have suppressed the cell
      // entirely (fresh=0 stops at the > 0 guard returning null).
      // R6 formatter change: 4.2 → `$4.20` (formatDrawerPrice 2 decimals).
      expect(within(valuationGrid).getByText('單一來源')).toBeInTheDocument()
      expect(within(valuationGrid).getByText('$4.20')).toBeInTheDocument()
    } finally {
      globalThis.fetch = originalFetch
      __resetHoldingValuationCacheForTests()
    }
  })

  // Phase 6.4 R10 (Codex R9 P1 fix): when a dossier carries BOTH thesis and
  // broker targets, the drawer must promote thesis above broker (per
  // user-class > broker-class priority). Pre-R10 the dossier builder
  // erased the thesis target upstream so the drawer never saw it.
  // This test feeds the coexistence shape directly to renderPane via a
  // pre-shaped `valuation.thesisTargetPrice` (the new field R10 added).
  // A separate dossier-builder test in tests/lib/holdingDetailDossier.test.js
  // covers the upstream pipeline.
  it('R10: thesisTargetPrice wins over coexisting broker dossier target', () => {
    useLegalTargetClock()

    renderPane({
      ...canonicalDetail,
      position: { ...canonicalDetail.position, targetPrice: null },
      valuation: {
        currentPrice: 3.35,
        // Broker won the headline collapse upstream …
        targetPrice: 1200,
        targetSource: 'firm-X',
        // … but R10 also surfaces the user planning target on a separate field.
        thesisTargetPrice: 5000,
        dividendYield: null,
      },
      targetDossier: {
        code: canonicalDetail.code,
        position: {
          ...{ ...canonicalDetail.position, targetPrice: null },
          asOf: TARGET_REPORT_DAY,
        },
        targets: [attestedTargetRow(1200, 'firm-X')],
        thesis: { targetPrice: 5000 },
      },
    })

    const valuationGrid = screen.getByTestId('holding-drawer-valuation-grid')
    // Thesis (user-class) ranks above broker dossier → drawer displays 5000
    // under the user-class label, NOT 1200 under broker label.
    expect(within(valuationGrid).getByText('論述目標價')).toBeInTheDocument()
    expect(within(valuationGrid).getByText('$5,000')).toBeInTheDocument()
    expect(within(valuationGrid).queryByText('券商均目標')).not.toBeInTheDocument()
    expect(within(valuationGrid).queryByText('$1,200')).not.toBeInTheDocument()
  })

  // Phase 6.4 R9 (Codex R8 F1 fix): thesis-origin targets must NOT render
  // under the broker `券商均目標` label. `dossierValuation.targetSource === 'thesis'`
  // marks the value as user planning (per holdingDetailDossier.js:182-186),
  // not a broker target. R9 split the dossier slot — thesis flows above
  // fresh, dossier(broker) flows below fresh.
  it('R9: dossier thesis target renders as 論述目標價 (user planning) NOT 券商均目標', () => {
    renderPane({
      ...canonicalDetail,
      position: {
        ...canonicalDetail.position,
        targetPrice: null, // no manual
      },
      valuation: {
        currentPrice: 3.35,
        targetPrice: 4.5,
        targetSource: 'thesis', // user planning origin
        dividendYield: null,
      },
      targetDossier: {
        code: canonicalDetail.code,
        position: {
          ...{
            ...canonicalDetail.position,
            targetPrice: null, // no manual
          },
          asOf: TARGET_REPORT_DAY,
        },
        targets: [],
        thesis: { targetPrice: 4.5 },
      },
    })

    const valuationGrid = screen.getByTestId('holding-drawer-valuation-grid')
    // R9 fix: thesis source rendered with its own label
    expect(within(valuationGrid).getByText('論述目標價')).toBeInTheDocument()
    // NOT under the broker label
    expect(within(valuationGrid).queryByText('券商均目標')).not.toBeInTheDocument()
    expect(within(valuationGrid).getByText('$4.50')).toBeInTheDocument()
  })

  // Phase 6.4 R9 → R10 → R11 (Codex R8 F2 + R9 + R10 F2 test-fidelity fix):
  // distancePct must always recompute from the displayed target. The R10
  // version waited only for `globalThis.fetch.toHaveBeenCalled()` which
  // Codex R10 showed false-passes — the initial dossier-only render
  // already computes +10.0% before fresh state lands, so `fetch was called`
  // doesn't prove `fresh state was applied`. R11 gates on a FRESH-ONLY
  // RENDERED signal: dossier `dividendYield: null`, fresh response includes
  // `dividendYield: 1.5` → `1.50%` cell text only appears AFTER fresh
  // resolves into React state. THEN we assert the upside contract.
  it('R11: dossier target + stale fresh.targetUpside recomputes upside from displayed target', async () => {
    useLegalTargetClock()

    __resetHoldingValuationCacheForTests()
    const originalFetch = globalThis.fetch
    globalThis.fetch = vi.fn().mockResolvedValue({
      ok: true,
      status: 200,
      json: async () => ({
        targetPrice: 0, // sentinel — resolver skips, falls to dossier
        currentPrice: 1000,
        targetUpside: 6.1, // stale precomputed; pre-R9 would have borrowed this
        dividendYield: 1.5, // FRESH-ONLY SIGNAL — dossier has null
        currentPriceAsOf: TARGET_REPORT_DAY,
      }),
    })

    try {
      renderPane({
        ...canonicalDetail,
        position: { ...canonicalDetail.position, targetPrice: null, price: 1000 },
        valuation: {
          currentPrice: 1000,
          targetPrice: 1100, // dossier broker target
          targetSource: 'broker-firm-x',
          targetUpside: null,
          dividendYield: null, // forces 1.50% to ONLY appear after fresh lands
        },
        targetDossier: {
          code: canonicalDetail.code,
          position: {
            ...{ ...canonicalDetail.position, targetPrice: null, price: 1000 },
            asOf: TARGET_REPORT_DAY,
          },
          targets: [attestedTargetRow(1100, 'broker-firm-x')],
        },
      })

      const valuationGrid = await screen.findByTestId('holding-drawer-valuation-grid')

      // Gate 1 (R11 strict fresh-only signal): wait for fresh state to be
      // applied. `1.50%` is computed from `fresh.dividendYield: 1.5` and
      // dossier `dividendYield: null` — appears ONLY after fresh resolves.
      // Without this gate the upside assertion below would pass on the
      // initial dossier-only render (+10.0% from 1100/1000 = +10%).
      await waitFor(() => {
        expect(within(valuationGrid).getByText('1.50%')).toBeInTheDocument()
      })

      // Gate 2: prove the fetch actually fired (catches mock-infra regression).
      expect(globalThis.fetch).toHaveBeenCalled()

      // Now the real assertion. Even though fresh.targetUpside=6.1 was applied,
      // the displayed target is dossier 1100 (fresh.targetPrice=0 skipped).
      // R10/R11 distancePct = (1100-1000)/1000*100 = +10.0%.
      // Pre-R9 pooled-upside path would have borrowed +6.1% from fresh.
      expect(within(valuationGrid).getByText(/\+10\.0%/)).toBeInTheDocument()
      expect(within(valuationGrid).queryByText(/\+6\.1%/)).not.toBeInTheDocument()
    } finally {
      globalThis.fetch = originalFetch
      __resetHoldingValuationCacheForTests()
    }
  })

  // Phase 6.4 R7+R8 (Codex R6 F3 + Codex/Qwen R7 F1+F2 fix): drawer must
  // consume manual target (detail.position.targetPrice) BEFORE broker
  // consensus/dossier values AND label it correctly + compute its own
  // upside (not borrowing broker upside that describes a different target).
  it('R8: drawer manual target wins, labels as 手動目標價, recomputes upside from manual', () => {
    useLegalTargetClock()

    renderPane({
      ...canonicalDetail,
      position: {
        ...canonicalDetail.position,
        price: 1000, // current price
        targetPrice: 1100, // user-entered manual target
        targetOrigin: {
          kind: 'owner-personal',
          code: canonicalDetail.code,
          value: 1100,
          entryPoint: 'personal-target-field',
        },
      },
      valuation: {
        ...canonicalDetail.valuation,
        currentPrice: 1000,
        // Broker consensus that would have hidden the manual target pre-R7.
        targetConsensus: { avgTarget: 9999, upside: 6.1 }, // broker upside for 9999
        targetPrice: null,
        targetUpside: null,
      },
      targetDossier: {
        code: canonicalDetail.code,
        position: {
          ...{
            ...canonicalDetail.position,
            price: 1000, // current price
            targetPrice: 1100, // user-entered manual target
          },
          asOf: TARGET_REPORT_DAY,
        },
        targets: [attestedTargetRow(9999, 'Fixture brokerage')],
      },
    })

    const valuationGrid = screen.getByTestId('holding-drawer-valuation-grid')

    // R8 F1 fix: label is 手動目標價 (manual) NOT 券商均目標 (broker consensus).
    expect(within(valuationGrid).getByText('個人目標價')).toBeInTheDocument()
    expect(within(valuationGrid).queryByText('券商均目標')).not.toBeInTheDocument()

    // Value: manual 1100 (formatDrawerPrice digits=0 because >=10 → "$1,100")
    expect(within(valuationGrid).getByText('$1,100')).toBeInTheDocument()
    expect(within(valuationGrid).queryByText('$9,999')).not.toBeInTheDocument()

    // R8 F2 fix: upside is computed from manual target (1100-1000)/1000 = +10.0%,
    // NOT the broker upside 6.1 (which described consensus 9999). Pre-R8 this
    // showed +6.1% (broker-sourced) while the displayed target was the manual
    // 1100 — contradictory numbers.
    expect(within(valuationGrid).getByText(/\+10\.0%/)).toBeInTheDocument()
    expect(within(valuationGrid).queryByText(/\+?6\.1%/)).not.toBeInTheDocument()
  })

  // Phase 6.4 R7 (Codex R6 F2 fix): the drawer bar guard tightened from
  // `Math.round(x) >= 1` (admitted 0.5-0.99 as `$1`) to strict `x >= 1`.
  // Sub-1 targets that round to 1 must now also be suppressed from the bar.
  it('R7/P-10: target=0.7 renders bar tick with $0.70 (never rounded to $1)', () => {
    useLegalTargetClock()

    renderPane({
      ...canonicalDetail,
      valuation: {
        currentPrice: 3.35,
        targetPrice: 0.7,
        dividendYield: null,
      },
      targetDossier: {
        code: canonicalDetail.code,
        position: { ...canonicalDetail.position, asOf: TARGET_REPORT_DAY },
        targets: [attestedTargetRow(0.7, 'Fixture brokerage')],
      },
    })

    // Valuation cell still surfaces the value with decimal precision.
    const valuationGrid = screen.getByTestId('holding-drawer-valuation-grid')
    expect(within(valuationGrid).getByText('$0.70')).toBeInTheDocument()

    // P-10: bar preserves exact decimal label for sub-1 targets instead of rounding to $1.
    const barWrap = screen.getByTestId('holding-drawer-price-position-702157')
    const innerBar = barWrap.querySelector('[data-testid="price-position-bar"]')
    expect(innerBar?.querySelector('[data-marker="target"]')).toBeTruthy()
    expect(innerBar?.textContent || '').toContain('$0.70')
    expect(innerBar?.textContent || '').not.toMatch(/\$1(?![.\d])/)
  })

  // Phase 6.4 R6 (Codex R5 P2 fix): tiny-positive target regression test.
  // Codex showed production write paths accept sub-1 targets (manual input
  // at HoldingsTable line 604 has no minimum; trade-capture OCR + route
  // persistence + holdings normalizer all preserve any value > 0). Pre-R6,
  // formatDrawerMoney(0.4, digits=0) rendered `$0` — misleading false zero.
  // R6 switches the target cell to formatDrawerPrice (2 decimals < 10) and
  // guards the bar's target tick from sub-1 inputs that would Math.round to 0.
  it('P-10: sub-1 broker target (e.g. 0.4) renders as $0.40 in valuation cell and bar tick', () => {
    useLegalTargetClock()

    renderPane({
      ...canonicalDetail,
      valuation: {
        currentPrice: 3.35,
        targetPrice: 0.4, // legitimate manual / OCR input below 1 TWD
        dividendYield: null,
      },
      targetDossier: {
        code: canonicalDetail.code,
        position: { ...canonicalDetail.position, asOf: TARGET_REPORT_DAY },
        targets: [attestedTargetRow(0.4, 'Fixture brokerage')],
      },
    })

    const valuationGrid = screen.getByTestId('holding-drawer-valuation-grid')
    expect(within(valuationGrid).getByText('單一來源')).toBeInTheDocument()
    expect(within(valuationGrid).getByText('$0.40')).toBeInTheDocument()
    expect(within(valuationGrid).queryByText('$0')).not.toBeInTheDocument()

    const barWrap = screen.getByTestId('holding-drawer-price-position-702157')
    const innerBar = barWrap.querySelector('[data-testid="price-position-bar"]')
    expect(innerBar?.querySelector('[data-marker="target"]')).toBeTruthy()
    expect(innerBar?.textContent || '').toContain('$0.40')
    expect(innerBar?.textContent || '').not.toMatch(/\$0(?![.\d])/)
  })

  // Phase 6.4 R5 (Codex R4 P2 finding): zero-cost regression test.
  // resolveDrawerPositionMetrics preserves cost=0 as a finite value
  // (intentional — holdings.test.js:182-193 documents gifted shares as
  // legitimate input). PricePositionBar only short-circuits on `null` cost
  // and would otherwise divide by it → `+Infinity% 超過成本` render.
  // R4 added a `cost > 0 ? cost : null` defensive guard at the drawer JSX
  // call-site. This test locks that guard: a future refactor that removes
  // the ternary would surface as a test failure here.
  it('R5: zero-cost holding (gifted shares) renders bar incomplete instead of +Infinity%', () => {
    renderPane({
      ...canonicalDetail,
      position: {
        ...canonicalDetail.position,
        cost: 0, // gifted share — legitimate per holdings.test.js
        price: 3.35,
      },
    })

    const barWrap = screen.getByTestId('holding-drawer-price-position-702157')
    expect(barWrap).toBeInTheDocument()
    const innerBar = barWrap.querySelector('[data-testid="price-position-bar"]')
    expect(innerBar).not.toBeNull()
    expect(innerBar?.getAttribute('data-state')).toBe('incomplete')
    expect(innerBar?.textContent || '').not.toContain('Infinity')
    expect(innerBar?.textContent || '').toContain('價格資料不完整')
  })

  it('renders fresh currentPrice from valuationState when available', async () => {
    __resetHoldingValuationCacheForTests()
    const originalFetch = globalThis.fetch
    globalThis.fetch = vi.fn().mockResolvedValue({
      ok: true,
      status: 200,
      json: async () => ({
        currentPrice: 4.12,
        currentPriceAsOf: TARGET_REPORT_DAY,
      }),
    })

    try {
      renderPane({
        ...canonicalDetail,
        position: {
          ...canonicalDetail.position,
          price: 3.35,
        },
        valuation: {
          ...canonicalDetail.valuation,
          currentPrice: 3.35,
        },
      })

      const grid = screen.getByTestId('holding-drawer-canonical-position-grid')
      await waitFor(() => {
        expect(within(grid).getByText('$4.12')).toBeInTheDocument()
      })
      expect(within(grid).queryByText('$3.35')).not.toBeInTheDocument()
    } finally {
      globalThis.fetch = originalFetch
      __resetHoldingValuationCacheForTests()
    }
  })

  it('ignores fresh currentPrice from valuationState when it lacks its own price date', async () => {
    __resetHoldingValuationCacheForTests()
    const originalFetch = globalThis.fetch
    globalThis.fetch = vi.fn().mockResolvedValue({
      ok: true,
      status: 200,
      json: async () => ({
        currentPrice: 4.12,
        dividendYield: 3.21,
        updatedAt: '2026-06-14T07:15:00+08:00',
      }),
    })

    try {
      renderPane({
        ...canonicalDetail,
        position: {
          ...canonicalDetail.position,
          price: 3.35,
        },
        valuation: {
          ...canonicalDetail.valuation,
          currentPrice: 3.35,
          dividendYield: null,
        },
      })

      await waitFor(() => {
        expect(
          within(screen.getByTestId('holding-drawer-valuation-grid')).getByText('3.21%')
        ).toBeInTheDocument()
      })
      const grid = screen.getByTestId('holding-drawer-canonical-position-grid')
      expect(within(grid).getByText('$3.35')).toBeInTheDocument()
      expect(within(grid).queryByText('$4.12')).not.toBeInTheDocument()
    } finally {
      globalThis.fetch = originalFetch
      __resetHoldingValuationCacheForTests()
    }
  })

  it('falls back to detail.position.price when valuationState has no fresh', () => {
    __resetHoldingValuationCacheForTests()
    const originalFetch = globalThis.fetch
    globalThis.fetch = vi.fn(() => new Promise(() => {}))

    try {
      renderPane({
        ...canonicalDetail,
        position: {
          ...canonicalDetail.position,
          price: 3.35,
        },
        valuation: {
          ...canonicalDetail.valuation,
          currentPrice: 9.99,
        },
      })

      const grid = screen.getByTestId('holding-drawer-canonical-position-grid')
      expect(within(grid).getByText('$3.35')).toBeInTheDocument()
      expect(within(grid).queryByText('$9.99')).not.toBeInTheDocument()
    } finally {
      globalThis.fetch = originalFetch
      __resetHoldingValuationCacheForTests()
    }
  })

  it('renders 距目標價 using fresh price not stale detail price', async () => {
    useLegalTargetClock()

    __resetHoldingValuationCacheForTests()
    const originalFetch = globalThis.fetch
    globalThis.fetch = vi.fn().mockResolvedValue({
      ok: true,
      status: 200,
      json: async () => ({
        currentPrice: 4.0,
        currentPriceAsOf: TARGET_REPORT_DAY,
      }),
    })

    try {
      renderPane({
        ...canonicalDetail,
        position: {
          ...canonicalDetail.position,
          price: 3.35,
        },
        valuation: {
          ...canonicalDetail.valuation,
          currentPrice: 3.35,
          targetPrice: 5.5,
        },
        targetDossier: {
          code: canonicalDetail.code,
          position: {
            ...{
              ...canonicalDetail.position,
              price: 3.35,
            },
            asOf: TARGET_REPORT_DAY,
          },
          targets: [attestedTargetRow(5.5, 'Fixture brokerage')],
        },
      })

      await waitFor(() => {
        expect(
          within(screen.getByTestId('holding-drawer-valuation-grid')).getByText('+37.5%')
        ).toBeInTheDocument()
      })
      expect(screen.getByTestId('holding-target-distance')).toHaveTextContent('+37.5%')
      expect(screen.queryByText('+64.2%')).not.toBeInTheDocument()
    } finally {
      globalThis.fetch = originalFetch
      __resetHoldingValuationCacheForTests()
    }
  })

  it('SWEEP-38: target distance that rounds to zero shows +0.0%, never −0.0%', () => {
    useLegalTargetClock()

    renderPane({
      ...canonicalDetail,
      position: {
        ...canonicalDetail.position,
        price: 1000,
        currentPrice: 1000,
      },
      valuation: {
        ...canonicalDetail.valuation,
        currentPrice: 1000,
        targetPrice: 999.6,
      },
      targetDossier: {
        code: canonicalDetail.code,
        position: {
          ...{
            ...canonicalDetail.position,
            price: 1000,
            currentPrice: 1000,
          },
          asOf: TARGET_REPORT_DAY,
        },
        targets: [attestedTargetRow(999.6, 'Fixture brokerage')],
      },
    })

    const grid = screen.getByTestId('holding-drawer-valuation-grid')
    expect(grid).toHaveTextContent('距目標價+0.0%')
    expect(grid.textContent || '').not.toMatch(/[−-]0\.0%/)
  })

  it('PR-η: renders historicalPerBand cell when dossier provides band stats', () => {
    const detailWithBand = {
      ...canonicalDetail,
      valuation: {
        ...canonicalDetail.valuation,
        pe: 18.2,
        historicalPerBand: {
          method: 'historical-per-band',
          lowerBound: 142,
          midPoint: 178,
          upperBound: 215,
          perLow: 14.5,
          perMid: 18.0,
          perHigh: 22.5,
          sampleSize: 60,
          confidence: 'high',
          note: '',
        },
      },
    }
    renderPane(detailWithBand)
    const grid = document.querySelector('.holding-drawer-valuation-grid')
    expect(grid).not.toBeNull()
    expect(grid.textContent).toContain('PER 5 年分位')
    expect(grid.textContent).toContain('18.0x')
    expect(grid.textContent).toContain('142-178-215')
  })

  it('PR-η: renders dividend yield self-percentile when dossier provides it', () => {
    const detailWithYield = {
      ...canonicalDetail,
      valuation: {
        ...canonicalDetail.valuation,
        dividendYield: 4.6,
        dividendYieldPercentile: {
          method: 'historical-percentile',
          current: 4.6,
          percentile: 88,
          p20: 1.5,
          p50: 2.9,
          p80: 4.2,
          sampleSize: 100,
          confidence: 'high',
          note: '',
        },
      },
    }
    renderPane(detailWithYield)
    const grid = document.querySelector('.holding-drawer-valuation-grid')
    expect(grid.textContent).toContain('殖利率分位')
    expect(grid.textContent).toContain('4.60% · 5 年 88 分位')
    expect(grid.textContent).toContain('便宜')
  })

  it('PR-η: hides 券商均目標 cells when no broker coverage and renders honest empty state', () => {
    const detailWarrant = {
      ...canonicalDetail,
      valuation: {
        currentPrice: 3.35,
        targetPrice: null,
        dividendYield: null,
        historicalPerBand: null,
        dividendYieldPercentile: null,
        pbrBand: null,
      },
    }
    renderPane(detailWarrant)
    const grid = document.querySelector('.holding-drawer-valuation-grid')
    expect(grid).toBeNull()
    const emptyCopy = document.querySelector('[data-testid="holding-drawer-valuation-empty"]')
    expect(emptyCopy).not.toBeNull()
    expect(emptyCopy?.textContent).toContain('估值資料尚待券商更新')
  })

  // Charter P4 R3 (Codex R2 §P1e): integration tests for the ≥2-band drawer
  // render gate, target overlay wiring, and source-aware target labels.
  describe('Charter P4 · ValuationNumberLine drawer integration', () => {
    const usableBand = {
      method: 'historical-percentile',
      lowerBound: 140,
      midPoint: 160,
      upperBound: 185,
      p20: 12,
      p50: 16,
      p80: 22,
      sampleSize: 100,
      confidence: 'high',
    }

    function makeDetail(bands, targetPrice = null, targetSource = null) {
      return {
        ...canonicalDetail,
        valuation: {
          currentPrice: 160,
          targetPrice,
          targetSource,
          dividendYield: 4.5,
          historicalPerBand: bands.includes('per') ? usableBand : null,
          pbrBand: bands.includes('pbr')
            ? { ...usableBand, lowerBound: 130, midPoint: 150, upperBound: 175 }
            : null,
          yieldBand: bands.includes('yield')
            ? { ...usableBand, lowerBound: 125, midPoint: 148, upperBound: 165 }
            : null,
        },
      }
    }

    it('does NOT render the number-line when 0 usable bands', () => {
      renderPane(makeDetail([]))
      expect(document.querySelector('[data-testid="valuation-numberline"]')).toBeNull()
    })

    it('does NOT render the number-line when only 1 usable band (cells-only fallback)', () => {
      renderPane(makeDetail(['per']))
      expect(document.querySelector('[data-testid="valuation-numberline"]')).toBeNull()
    })

    it('renders the number-line when 2 usable bands', () => {
      renderPane(makeDetail(['per', 'pbr']))
      const root = document.querySelector('[data-testid="valuation-numberline"]')
      expect(root).not.toBeNull()
      expect(root.getAttribute('data-band-count')).toBe('2')
    })

    it('renders the number-line when all 3 usable bands', () => {
      renderPane(makeDetail(['per', 'pbr', 'yield']))
      const root = document.querySelector('[data-testid="valuation-numberline"]')
      expect(root).not.toBeNull()
      expect(root.getAttribute('data-band-count')).toBe('3')
    })

    it('omits broker target marker on ValuationNumberLine per contract 9', () => {
      useLegalTargetClock()

      const detail = makeDetail(['per', 'pbr'], 180)
      detail.targetDossier = {
        code: canonicalDetail.code,
        position: { ...detail.position, asOf: TARGET_REPORT_DAY },
        targets: [attestedTargetRow(180, 'Fixture brokerage')],
      }
      renderPane(detail)
      expect(document.querySelector('[data-testid="valuation-numberline-target-price"]')).toBeNull()
    })

    it('uses 手動目標價 label when target source is manual', () => {
      const detail = makeDetail(['per', 'pbr'], 180)
      // Manual target on the position
      detail.position = { ...detail.position, targetPrice: 180 }
      detail.valuation.targetPrice = null
      detail.valuation.targetSource = null
      detail.position.targetOrigin = {
        kind: 'owner-personal',
        code: canonicalDetail.code,
        value: 180,
        entryPoint: 'personal-target-field',
      }
      detail.targetDossier = {
        code: canonicalDetail.code,
        position: { ...detail.position, asOf: TARGET_REPORT_DAY },
        targets: [],
      }
      renderPane(detail)
      const marker = document.querySelector('[data-testid="valuation-numberline-target-price"]')
      expect(marker).not.toBeNull()
      expect(marker.getAttribute('aria-label')).toContain('個人目標價')
    })

    it('uses 論述目標價 label when target source is thesis', () => {
      const detail = makeDetail(['per', 'pbr'], 180, 'thesis')
      detail.valuation.thesisTargetPrice = 180
      detail.targetDossier = {
        code: canonicalDetail.code,
        position: { ...detail.position, asOf: TARGET_REPORT_DAY },
        targets: [],
        thesis: { targetPrice: 180 },
      }
      renderPane(detail)
      const marker = document.querySelector('[data-testid="valuation-numberline-target-price"]')
      expect(marker).not.toBeNull()
      expect(marker.getAttribute('aria-label')).toContain('論述目標價')
    })

    it('omits target marker when targetPrice is null/zero', () => {
      renderPane(makeDetail(['per', 'pbr'], null))
      expect(document.querySelector('[data-testid="valuation-numberline-target-price"]')).toBeNull()
    })

    it('uses dossierValuation.currentPrice for hairline (coord match with bands)', () => {
      // The bands were derived from currentPrice = 160 (the dossier anchor).
      // Hairline should also use 160, NOT some other source.
      renderPane(makeDetail(['per', 'pbr', 'yield']))
      const hairline = document.querySelector('[data-testid="valuation-numberline-current-price"]')
      expect(hairline).not.toBeNull()
      expect(hairline.getAttribute('aria-label')).toContain('$160')
    })

    it('falls back to position.price when dossierValuation.currentPrice is missing', () => {
      // R3 (Codex R2 §P1b): cached/cold detail shape with bands + position.price
      // but no valuation.currentPrice should still render hairline.
      const detail = makeDetail(['per', 'pbr', 'yield'])
      detail.valuation.currentPrice = null
      detail.position = { ...detail.position, price: 160 }
      renderPane(detail)
      const hairline = document.querySelector('[data-testid="valuation-numberline-current-price"]')
      expect(hairline).not.toBeNull()
    })

    // R5 fix (Codex R4 §P1): position.lastPrice is NOT in resolveCurrentPrice's
    // chain, so the drawer must not use it as a hairline fallback. When only
    // lastPrice is available, the hairline should be omitted (no source can
    // guarantee coord-compatibility with the bands).
    it('R5: does NOT render hairline when only position.lastPrice is available', () => {
      const detail = makeDetail(['per', 'pbr', 'yield'])
      detail.valuation.currentPrice = null
      detail.currentPrice = null
      detail.position = {
        ...detail.position,
        price: null,
        currentPrice: null,
        lastPrice: 100, // lastPrice exists but is NOT in builder chain
      }
      renderPane(detail)
      // Bands still render (they have bounds)
      expect(document.querySelector('[data-testid="valuation-numberline"]')).not.toBeNull()
      // But the hairline must NOT render — lastPrice can't be trusted as anchor
      expect(
        document.querySelector('[data-testid="valuation-numberline-current-price"]')
      ).toBeNull()
    })

    // R4 fix (Codex R3 §2): fallback must match buildValuationSlice's
    // resolveCurrentPrice priority. position.price wins over a stale
    // detail.currentPrice that may have come from a different snapshot.
    it('R4: prefers position.price over stale detail.currentPrice (coord match)', () => {
      const detail = makeDetail(['per', 'pbr', 'yield'])
      detail.valuation.currentPrice = null
      detail.currentPrice = 100 // stale legacy top-level field
      detail.position = { ...detail.position, price: 160 } // band anchor
      renderPane(detail)
      const hairline = document.querySelector('[data-testid="valuation-numberline-current-price"]')
      expect(hairline).not.toBeNull()
      // Must announce $160, NOT $100
      expect(hairline.getAttribute('aria-label')).toContain('$160')
      expect(hairline.getAttribute('aria-label')).not.toContain('$100')
    })

    // R4 (Codex R3 §R3f gap): 1-band cells-only fallback shows the cells
    it('R4: 1-band drawer shows valuation cells (not just absent number-line)', () => {
      useLegalTargetClock()

      const detail = makeDetail(['per'])
      detail.valuation.targetPrice = 180 // give a broker target to populate cells
      detail.targetDossier = {
        code: canonicalDetail.code,
        position: { ...detail.position, asOf: TARGET_REPORT_DAY },
        targets: [attestedTargetRow(180, 'Fixture brokerage')],
      }
      renderPane(detail)
      expect(document.querySelector('[data-testid="valuation-numberline"]')).toBeNull()
      const grid = document.querySelector('[data-testid="holding-drawer-valuation-grid"]')
      expect(grid).not.toBeNull()
      expect(grid.textContent).toContain('單一來源')
    })

    // R4/R5 (Codex R3 §R3b + Codex R4 §P1 regex too loose): target far outside
    // actually clamps to edge. CSSOM normalizes `calc(48px + X * (100% - ...))`.
    // R5: parse the exact coefficient instead of regex matching (which
    // accepted '0.1 *' for the '1 *' assertion).
    function extractClampCoefficient(leftStyle) {
      const m = leftStyle.match(/calc\(48px\s*\+\s*([0-9.]+)\s*\*/)
      return m ? parseFloat(m[1]) : null
    }

    it('R5: target far above bands clamps marker to coefficient exactly 1 (right edge)', () => {
      useLegalTargetClock()

      const detail = makeDetail(['per', 'pbr'], null)
      detail.position = {
        ...detail.position,
        targetPrice: 10000,
        targetOrigin: {
          kind: 'owner-personal',
          code: canonicalDetail.code,
          value: 10000,
          entryPoint: 'personal-target-field',
        },
      }
      detail.targetDossier = {
        code: canonicalDetail.code,
        position: { ...detail.position, asOf: TARGET_REPORT_DAY },
        targets: [],
      }
      renderPane(detail)
      const marker = document.querySelector('[data-testid="valuation-numberline-target-price"]')
      expect(marker).not.toBeNull()
      // priceToPercent clamps to 100 → currentPct/100 = 1 (NOT 0.1, NOT 0.99)
      expect(extractClampCoefficient(marker.style.left)).toBe(1)
    })

    it('R5: target far below bands clamps marker to coefficient exactly 0 (left edge)', () => {
      useLegalTargetClock()

      const detail = makeDetail(['per', 'pbr'], null)
      detail.position = {
        ...detail.position,
        targetPrice: 1,
        targetOrigin: {
          kind: 'owner-personal',
          code: canonicalDetail.code,
          value: 1,
          entryPoint: 'personal-target-field',
        },
      }
      detail.targetDossier = {
        code: canonicalDetail.code,
        position: { ...detail.position, asOf: TARGET_REPORT_DAY },
        targets: [],
      }
      renderPane(detail)
      const marker = document.querySelector('[data-testid="valuation-numberline-target-price"]')
      expect(marker).not.toBeNull()
      // priceToPercent clamps to 0 → currentPct/100 = 0
      expect(extractClampCoefficient(marker.style.left)).toBe(0)
    })

    it('W1: reference-only sources never become a canonical target marker or distance', () => {
      useLegalTargetClock()
      const detail = makeDetail(['per', 'pbr'], 120)
      detail.targetDossier = {
        code: canonicalDetail.code,
        position: { ...detail.position, asOf: TARGET_REPORT_DAY },
        targets: [
          {
            firm: 'Reference brokerage',
            target: 120,
            date: TARGET_REPORT_DAY,
            sourceUrl: 'https://reports.example/reference',
          },
        ],
      }
      renderPane(detail)
      expect(document.querySelector('[data-testid="valuation-numberline-target-price"]')).toBeNull()
      const grid = screen.queryByTestId('holding-drawer-valuation-grid')
      expect(grid?.textContent || '').not.toMatch(/單一來源|券商均目標|距目標價/)
      expect(screen.queryAllByTestId('holding-target-distance')).toHaveLength(0)
      const rows = screen.getAllByTestId('holding-target-reference-row')
      expect(rows).toHaveLength(1)
      expect(rows[0]).toHaveAttribute('data-date-status', 'unknown')
      expect(rows[0]).toHaveTextContent('報告日期不明，已留作參考')
    })
    it('W2: personal scalar without its bound origin stays reference-only', () => {
      const detail = makeDetail(['per', 'pbr'], null)
      detail.position = { ...detail.position, targetPrice: 150 }
      detail.targetDossier = {
        code: canonicalDetail.code,
        position: { ...detail.position, asOf: TARGET_REPORT_DAY },
        targets: [],
      }
      renderPane(detail)
      expect(document.querySelector('[data-testid="valuation-numberline-target-price"]')).toBeNull()
      const grid = screen.queryByTestId('holding-drawer-valuation-grid')
      expect(grid?.textContent || '').not.toMatch(/個人目標價|距目標價/)
      expect(screen.getByTestId('holding-personal-target-reference')).toHaveTextContent(
        '來源未確認'
      )
    })
    it('W3: bound personal target survives an applied dated fresh price observation', async () => {
      useLegalTargetClock()
      __resetHoldingValuationCacheForTests()
      const originalFetch = globalThis.fetch
      globalThis.fetch = vi.fn().mockResolvedValue({
        ok: true,
        status: 200,
        json: async () => ({
          currentPrice: 110,
          currentPriceAsOf: TARGET_REPORT_DAY,
          dividendYield: 3.17,
        }),
      })
      try {
        const detail = makeDetail(['per', 'pbr'], null)
        detail.position = {
          ...detail.position,
          targetPrice: 150,
          targetOrigin: {
            kind: 'owner-personal',
            code: canonicalDetail.code,
            value: 150,
            entryPoint: 'personal-target-field',
          },
        }
        detail.valuation.dividendYield = null
        detail.valuation.dividendYieldPercentile = null
        detail.targetDossier = {
          code: canonicalDetail.code,
          position: { ...detail.position, asOf: TARGET_REPORT_DAY },
          targets: [],
        }
        renderPane(detail)
        await waitFor(() =>
          expect(
            within(screen.getByTestId('holding-drawer-valuation-grid')).getByText('3.17%')
          ).toBeInTheDocument()
        )
        const grid = screen.getByTestId('holding-drawer-valuation-grid')
        expect(within(grid).getByText('個人目標價')).toBeInTheDocument()
        expect(within(grid).getByText('$150')).toBeInTheDocument()
      } finally {
        globalThis.fetch = originalFetch
        __resetHoldingValuationCacheForTests()
      }
    })
    it('W4: an applied fresh price without its own as-of never acquires a target distance', async () => {
      useLegalTargetClock()
      __resetHoldingValuationCacheForTests()
      const originalFetch = globalThis.fetch
      globalThis.fetch = vi.fn().mockResolvedValue({
        ok: true,
        status: 200,
        json: async () => ({ currentPrice: 140, dividendYield: 3.21 }),
      })
      try {
        const detail = makeDetail(['per', 'pbr'], 120)
        detail.position = { ...detail.position, asOf: TARGET_REPORT_DAY }
        detail.valuation.dividendYield = null
        detail.valuation.dividendYieldPercentile = null
        detail.targetDossier = {
          code: canonicalDetail.code,
          position: { ...detail.position, asOf: TARGET_REPORT_DAY },
          targets: [attestedTargetRow(120)],
        }
        const { rerender } = renderPane(detail)
        await waitFor(() =>
          expect(
            within(screen.getByTestId('holding-drawer-valuation-grid')).getByText('3.21%')
          ).toBeInTheDocument()
        )
        const grid = screen.getByTestId('holding-drawer-canonical-position-grid')
        expect(within(grid).getByText('$3.35')).toBeInTheDocument()
        expect(within(grid).queryByText('$140')).not.toBeInTheDocument()

        const missingPriceDetail = {
          ...detail,
          position: {
            ...detail.position,
            price: null,
            currentPrice: null,
            asOf: TARGET_REPORT_DAY,
          },
          targetDossier: {
            code: canonicalDetail.code,
            position: {
              ...detail.position,
              price: null,
              currentPrice: null,
              asOf: TARGET_REPORT_DAY,
            },
            targets: [attestedTargetRow(120)],
          },
        }
        rerender(
          <HoldingDetailPane
            open
            detail={missingPriceDetail}
            portfolioTotalValue={93706.29}
            onClose={() => {}}
          />
        )
        await waitFor(() =>
          expect(
            within(screen.getByTestId('holding-drawer-valuation-grid')).getByText('3.21%')
          ).toBeInTheDocument()
        )
        expect(
          within(screen.getByTestId('holding-drawer-canonical-position-grid')).queryByText('$140')
        ).not.toBeInTheDocument()
        expect(screen.queryAllByTestId('holding-target-distance')).toHaveLength(0)
        expect(document.body.textContent).not.toContain('距目標價')
      } finally {
        globalThis.fetch = originalFetch
        __resetHoldingValuationCacheForTests()
      }
    })
  })

  // Charter P5 #3 (SA §10.3 entry point · 2026-05-25): the 近 7 日收盤提及
  // section is the dossier-derived "detail pane AI summary" surface.
  // AccuracyGate must replace the mention list when insider-compressed
  // mode would leak action language to non-owners.
  describe('P5 #3: AccuracyGate on 近 7 日收盤提及', () => {
    it('retail mode renders the mention list unchanged (no gate)', () => {
      renderPane(canonicalDetail) // retail default
      expect(screen.getByTestId('holding-drawer-recent-list')).toBeInTheDocument()
      expect(screen.queryByTestId('accuracy-gate-block')).toBeNull()
    })

    it('insider-compressed mode + action language replaces list with AccuracyGateBlock', () => {
      const detail = {
        ...canonicalDetail,
        recentDailyMentions: [
          {
            date: '2026-05-09',
            reportStage: '收盤摘要',
            mention: '建議先減碼，等拉回再買進',
          },
        ],
      }
      renderPane(detail, { viewMode: 'insider-compressed' })
      const gate = screen.getByTestId('accuracy-gate-block')
      expect(gate).toBeInTheDocument()
      expect(gate.getAttribute('data-reason')).toBe('insider-compliance')
      expect(gate.getAttribute('data-resource')).toBe('detail')
      // Mention list MUST be hidden when gated.
      expect(screen.queryByTestId('holding-drawer-recent-list')).toBeNull()
    })

    it('insider-compressed mode + neutral mention text renders list normally', () => {
      // 'cot' / fact-only language should not trigger the insider gate.
      const detail = {
        ...canonicalDetail,
        recentDailyMentions: [
          { date: '2026-05-09', reportStage: '收盤摘要', mention: '量增 30%，站穩月線' },
        ],
      }
      renderPane(detail, { viewMode: 'insider-compressed' })
      expect(screen.queryByTestId('accuracy-gate-block')).toBeNull()
      expect(screen.getByTestId('holding-drawer-recent-list')).toBeInTheDocument()
    })

    // R2 (Codex hostile-UX P1) — mandatory compliance gate must NOT
    // render the dead `晚一點再看` dismiss button.
    it('R2: gate does NOT render the dismiss button (mandatory compliance)', () => {
      const detail = {
        ...canonicalDetail,
        recentDailyMentions: [
          { date: '2026-05-09', reportStage: '收盤摘要', mention: '建議先減碼，等拉回再買進' },
        ],
      }
      renderPane(detail, { viewMode: 'insider-compressed' })
      expect(screen.getByTestId('accuracy-gate-block')).toBeInTheDocument()
      expect(screen.queryByTestId('accuracy-gate-dismiss')).toBeNull()
    })

    // R2 (Codex hostile-UX P1 `布局` regex tightening) — factual company
    // operations text must NOT gate.
    it('R2: factual `布局` mention does NOT trigger insider gate', () => {
      const detail = {
        ...canonicalDetail,
        recentDailyMentions: [
          {
            date: '2026-05-09',
            reportStage: '收盤摘要',
            mention: '公司 AI 伺服器布局完整，營收占比持續提升',
          },
        ],
      }
      renderPane(detail, { viewMode: 'insider-compressed' })
      expect(screen.queryByTestId('accuracy-gate-block')).toBeNull()
      expect(screen.getByTestId('holding-drawer-recent-list')).toBeInTheDocument()
    })
  })

  // SWEEP-55 (SCAN-R5 #4) — relatedEvents links come from untrusted AI/feed
  // sources (MOPS / gemini-research / news RSS <link>). A javascript:/data:
  // href must never become a live <a> that runs script in the app origin; the
  // sink already renders the label as inert text when the sanitized link is ''.
  describe('SWEEP-55: related-event link scheme sanitization', () => {
    it('drops javascript:/data:/vbscript: (any case) to inert text but keeps http(s)', () => {
      const detail = {
        ...canonicalDetail,
        relatedEvents: [
          { date: '2026-05-09', label: '惡意 JS', link: 'javascript:alert(document.cookie)' },
          { date: '2026-05-08', label: '大小寫混淆', link: 'JaVaScRiPt:alert(1)' },
          {
            date: '2026-05-07',
            label: '惡意 data',
            link: 'data:text/html,<script>alert(1)</script>',
          },
          { date: '2026-05-06', label: 'VBScript', link: 'vbscript:MsgBox(1)' },
          {
            date: '2026-05-05',
            label: '正常公告',
            link: 'https://mops.twse.com.tw/mops/web/t05st01',
          },
        ],
      }
      renderPane(detail)
      const section = screen.getByTestId('holding-drawer-related-events')

      // Only the genuine http(s) link is a live anchor; every dangerous scheme
      // (incl. mixed-case) is stripped to inert text.
      const links = within(section).getAllByRole('link')
      expect(links).toHaveLength(1)
      expect(links[0]).toHaveAttribute('href', 'https://mops.twse.com.tw/mops/web/t05st01')
      expect(links[0].getAttribute('rel')).toContain('noopener')
      for (const label of ['惡意 JS', '大小寫混淆', '惡意 data', 'VBScript']) {
        expect(within(section).getByText(label)).toBeInTheDocument()
      }
    })

    it('strips C0 control chars (tab/newline/CR/null) that browsers collapse into a live scheme', () => {
      const variants = [
        ['tab', 'java\tscript:alert(1)'],
        ['newline', 'java\nscript:alert(1)'],
        ['carriage-return', 'java\rscript:alert(1)'],
        ['null-byte', 'java\x00script:alert(1)'],
      ]
      for (const [name, link] of variants) {
        const detail = {
          ...canonicalDetail,
          relatedEvents: [{ date: '2026-05-09', label: `混淆-${name}`, link }],
        }
        const { unmount } = renderPane(detail)
        const section = screen.getByTestId('holding-drawer-related-events')
        expect(section.querySelector('a')).toBeNull()
        expect(within(section).getByText(`混淆-${name}`)).toBeInTheDocument()
        unmount()
      }
    })

    it('keeps a root-relative /path but drops //host and /\\ backslash confusion', () => {
      // WHATWG URL resolves "/\\host", "/\\\\host" and "//host" to
      // https://host — a supposedly same-origin link silently going off-origin.
      const detail = {
        ...canonicalDetail,
        relatedEvents: [
          { date: '2026-05-09', label: '站內連結', link: '/portfolio/me/events/123' },
          { date: '2026-05-08', label: '協定相對', link: '//evil.example.com/phish' },
          { date: '2026-05-07', label: '反斜線', link: '/\\evil.example.com/phish' },
          { date: '2026-05-06', label: '雙反斜線', link: '/\\\\evil.com' },
        ],
      }
      renderPane(detail)
      const section = screen.getByTestId('holding-drawer-related-events')

      // Only the genuine root-relative link is a live anchor.
      const links = within(section).getAllByRole('link')
      expect(links).toHaveLength(1)
      expect(links[0]).toHaveAttribute('href', '/portfolio/me/events/123')
      // Every off-origin confusion variant is inert text.
      for (const label of ['協定相對', '反斜線', '雙反斜線']) {
        expect(within(section).getByText(label)).toBeInTheDocument()
      }
    })

    it('drops C0-authority confusion (/\\t/, /\\n/, /\\r/) — locking the control-char strip', () => {
      // These lock the SECURITY purpose of the control-char strip: without it,
      // "/\t/evil" survives the ^\/(?![\\/]) guard (2nd char is a tab, not / or \)
      // and the browser then collapses it to //evil.example.com. So the strip —
      // not the regex alone — is what keeps these same-origin-looking links inert.
      const detail = {
        ...canonicalDetail,
        relatedEvents: [
          { date: '2026-05-09', label: '站內連結', link: '/portfolio/me/events/123' },
          { date: '2026-05-08', label: 'tab夾斜線', link: '/\t/evil.example.com/phish' },
          { date: '2026-05-07', label: 'newline夾斜線', link: '/\n/evil.example.com/phish' },
          { date: '2026-05-06', label: 'cr夾斜線', link: '/\r/evil.example.com/phish' },
        ],
      }
      renderPane(detail)
      const section = screen.getByTestId('holding-drawer-related-events')

      const links = within(section).getAllByRole('link')
      expect(links).toHaveLength(1)
      expect(links[0]).toHaveAttribute('href', '/portfolio/me/events/123')
      for (const label of ['tab夾斜線', 'newline夾斜線', 'cr夾斜線']) {
        expect(within(section).getByText(label)).toBeInTheDocument()
      }
    })

    it('keeps legit http(s) links: port, IDN domain, and javascript-in-query', () => {
      const detail = {
        ...canonicalDetail,
        relatedEvents: [
          { date: '2026-05-09', label: '帶埠', link: 'https://mops.twse.com.tw:8443/x' },
          { date: '2026-05-08', label: '中文網域', link: 'https://例子.測試/路徑' },
          {
            date: '2026-05-07',
            label: '查詢字串',
            link: 'https://mops.twse.com.tw/x?q=javascript:alert(1)',
          },
        ],
      }
      renderPane(detail)
      const section = screen.getByTestId('holding-drawer-related-events')

      const links = within(section).getAllByRole('link')
      expect(links).toHaveLength(3)
      expect(within(section).getByRole('link', { name: '帶埠' })).toHaveAttribute(
        'href',
        'https://mops.twse.com.tw:8443/x'
      )
      expect(within(section).getByRole('link', { name: '中文網域' })).toHaveAttribute(
        'href',
        'https://例子.測試/路徑'
      )
      // A javascript: substring INSIDE the query must not trip the scheme guard.
      expect(within(section).getByRole('link', { name: '查詢字串' })).toHaveAttribute(
        'href',
        'https://mops.twse.com.tw/x?q=javascript:alert(1)'
      )
    })
  })

  describe('B-3 drawer weight share with unquoted holdings', () => {
    it('shows — for an unquoted holding even when stored price > 0 (never 209.6%)', () => {
      renderPane(
        {
          ...canonicalDetail,
          code: '2330',
          displayName: '甲',
          position: {
            code: '2330',
            name: '甲',
            qty: 1000,
            cost: 150,
            price: 200,
            value: 200000,
            dayQuote: { day: '2026-12-24', current: false, price: null, change: null },
          },
        },
        { portfolioTotalValue: 95_400, hasUnquotedHoldings: true }
      )
      expect(screen.getByTestId('holding-drawer-canonical-weight')).toHaveTextContent('佔總部位 —')
      expect(screen.getByTestId('holding-drawer-canonical-weight').textContent).not.toContain(
        '209.6'
      )
    })

    it('appends 只算有報價的 for a quoted holding when portfolio has unquoted holdings', () => {
      renderPane(
        {
          ...canonicalDetail,
          code: '2317',
          displayName: '乙',
          position: {
            code: '2317',
            name: '乙',
            qty: 1000,
            cost: 90,
            price: 100,
            value: 100000,
            dayQuote: { day: '2026-12-24', current: true, price: 100, change: 1 },
          },
        },
        { portfolioTotalValue: 1_700_000, hasUnquotedHoldings: true }
      )
      expect(screen.getByTestId('holding-drawer-canonical-weight')).toHaveTextContent(
        '佔總部位 5.9%（只算有報價的）'
      )
    })

    it('omits the note when every holding is quoted', () => {
      renderPane(
        {
          ...canonicalDetail,
          code: '2317',
          displayName: '乙',
          position: {
            code: '2317',
            name: '乙',
            qty: 1000,
            cost: 90,
            price: 100,
            value: 100000,
            dayQuote: { day: '2026-12-24', current: true, price: 100, change: 1 },
          },
        },
        { portfolioTotalValue: 1_700_000, hasUnquotedHoldings: false }
      )
      expect(screen.getByTestId('holding-drawer-canonical-weight')).toHaveTextContent(
        '佔總部位 5.9%'
      )
      expect(screen.getByTestId('holding-drawer-canonical-weight').textContent).not.toContain(
        '只算有報價的'
      )
    })
  })
})

describe('PD-92 · FlowBars incomplete 5d copy and no client-side summing', () => {
  it('renders identical summary for 5 complete trading days', () => {
    renderPane({
      ...canonicalDetail,
      institutionalFlow: {
        lastUpdated: '2026-11-12',
        total5d: 1750,
        windowDays: 5,
        presentDays: 5,
        series: [
          { date: '2026-11-06', value: 20 },
          { date: '2026-11-09', value: 260 },
          { date: '2026-11-10', value: 500 },
          { date: '2026-11-11', value: -180 },
          { date: '2026-11-12', value: 1150 },
        ],
      },
    })

    expect(screen.getByText('三大法人 5 日累計 +1,750 張')).toBeInTheDocument()
    expect(screen.getByTestId('holding-drawer-flow-as-of')).toHaveTextContent('（截至 11/12）')
  })

  it('shows 只有 4 天 copy with as-of when 4 days present and total5d is null', () => {
    renderPane({
      ...canonicalDetail,
      institutionalFlow: {
        lastUpdated: '2026-11-12',
        total5d: null,
        windowDays: 5,
        presentDays: 4,
        series: [
          { date: '2026-11-09', value: 260 },
          { date: '2026-11-10', value: 500 },
          { date: '2026-11-11', value: -180 },
          { date: '2026-11-12', value: 1150 },
        ],
      },
    })

    expect(screen.getByText('近 5 個交易日只有 4 天資料，不算累計')).toBeInTheDocument()
    expect(screen.getByTestId('holding-drawer-flow-as-of')).toHaveTextContent('（截至 11/12）')
    expect(screen.queryByText(/三大法人 5 日累計/)).not.toBeInTheDocument()
    expect(getVisibleFlowBarHeights()).toHaveLength(4)
  })

  it('shows 只有 3 天 copy for a new listing with 3 trading days', () => {
    renderPane({
      ...canonicalDetail,
      institutionalFlow: {
        lastUpdated: '2027-01-04',
        total5d: null,
        windowDays: 5,
        presentDays: 3,
        series: [
          { date: '2026-12-30', value: 100 },
          { date: '2026-12-31', value: 200 },
          { date: '2027-01-04', value: 300 },
        ],
      },
    })

    expect(screen.getByText('近 5 個交易日只有 3 天資料，不算累計')).toBeInTheDocument()
    expect(screen.getByTestId('holding-drawer-flow-as-of')).toHaveTextContent('（截至 1/4）')
    expect(getVisibleFlowBarHeights()).toHaveLength(3)
  })

  it('never sums bars itself when total5d is null or omitted even with 5 bars', () => {
    for (const total5d of [null, undefined]) {
      const { unmount } = renderPane({
        ...canonicalDetail,
        institutionalFlow: {
          lastUpdated: '2026-11-12',
          ...(total5d === null ? { total5d: null } : {}),
          series: [
            { date: '2026-11-06', value: 20 },
            { date: '2026-11-09', value: 260 },
            { date: '2026-11-10', value: 500 },
            { date: '2026-11-11', value: -180 },
            { date: '2026-11-12', value: 1150 },
          ],
        },
      })

      expect(screen.getByText('近 5 個交易日資料不齊，不算累計')).toBeInTheDocument()
      expect(screen.getByTestId('holding-drawer-flow-as-of')).toHaveTextContent('（截至 11/12）')
      expect(screen.queryByText(/三大法人 5 日累計/)).not.toBeInTheDocument()
      unmount()
    }
  })

  it('rejects a stale numeric total5d when fewer than 5 bars are present', () => {
    renderPane({
      ...canonicalDetail,
      institutionalFlow: {
        lastUpdated: '2026-11-12',
        total5d: 99,
        series: [
          { date: '2026-11-09', value: 20 },
          { date: '2026-11-10', value: 25 },
          { date: '2026-11-11', value: 24 },
          { date: '2026-11-12', value: 30 },
        ],
      },
    })

    expect(screen.getByText('近 5 個交易日只有 4 天資料，不算累計')).toBeInTheDocument()
    expect(screen.queryByText(/三大法人 5 日累計/)).not.toBeInTheDocument()
  })

  it('keeps existing empty copy when institutionalFlow has zero valid days', () => {
    renderPane({
      ...canonicalDetail,
      institutionalFlow: null,
    })

    expect(screen.getByTestId('holding-drawer-flow-empty')).toHaveTextContent(
      '法人動向還在補，等齊了再給你看 5 日進出。'
    )
  })
})
