// @vitest-environment jsdom

import { readFileSync } from 'node:fs'
import { useEffect, useRef, useState } from 'react'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  HoldingsTable,
  resolveDefaultExpandedCode,
} from '../../src/components/holdings/HoldingsTable.jsx'
import { __resetBodyLockForTests } from '../../src/components/common/AppOverlay.jsx'
import HoldingDetailPane from '../../src/components/holdings/HoldingDetailPane.jsx'
import { buildHoldingDetailDossier } from '../../src/lib/holdingDetailDossier.js'
import { isViewModeEnabled } from '../../src/lib/viewModeContract.js'
import { C } from '../../src/theme.js'

// Test-local attestation: bind the original row, including malformed raw values.
function attestedTargetRow({
  code,
  firm,
  target,
  date,
  source = 'https://reports.example/synthetic-a',
}) {
  return {
    firm,
    target,
    date,
    sourceUrl: source,
    provenance: {
      evidenceKind: 'owner-attested',
      ingestionChannel: 'owner-form',
      attestedBy: 'owner',
      attestationId: 'att-synthetic-1',
      binding: { code, firm, target, reportDate: date, source },
    },
  }
}

const originalMatchMedia = window.matchMedia
const cssSource = readFileSync('src/index.css', 'utf8')

function mockMatchMedia(matches) {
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

function HoldingsTableHarness(props) {
  const [expandedStock, setExpandedStock] = useState(null)
  // B-019 R3 (Codex R2 finding): the harness now accepts an
  // `initialDetailStockCode` prop so URL-deep-link drawer-bypass
  // tests can simulate a non-null state without manually opening it
  // (production reads this directly from `location.search`).
  const [detailStockCode, setDetailStockCode] = useState(props.initialDetailStockCode || null)
  const detailTriggerRefs = useRef(new Map())
  const lastDetailTriggerCodeRef = useRef('')
  const pendingDetailFocusReturnRef = useRef(false)
  const detailDossier = buildHoldingDetailDossier({
    code: detailStockCode,
    holdings: props.holdings,
    holdingDossiers: Array.from((props.dossierByCode || new Map()).values()),
    dailyReport: props.dailyReport || null,
    analysisHistory: props.analysisHistory || [],
    researchHistory: props.researchHistory || [],
    newsEvents: props.newsEvents || [],
    strategyBrain: props.strategyBrain || null,
  })
  const showHoldingsRows = isViewModeEnabled('showHoldingsRows', props.viewMode || 'retail')
  const registerDetailTriggerRef = (code) => (node) => {
    const normalizedCode = String(code || '').trim()
    if (!normalizedCode) return
    if (!node) {
      detailTriggerRefs.current.delete(normalizedCode)
      return
    }
    detailTriggerRefs.current.set(normalizedCode, node)
  }
  const handleOpenDetail = (code) => {
    const normalizedCode = String(code || '').trim()
    if (!normalizedCode) return
    lastDetailTriggerCodeRef.current = normalizedCode
    pendingDetailFocusReturnRef.current = true
    setDetailStockCode(normalizedCode)
  }
  const handleCloseDetail = () => {
    const normalizedCode = String(detailStockCode || '').trim()
    if (normalizedCode) {
      lastDetailTriggerCodeRef.current = normalizedCode
      pendingDetailFocusReturnRef.current = true
    }
    setDetailStockCode(null)
  }

  useEffect(() => {
    if (detailStockCode || !pendingDetailFocusReturnRef.current) return

    pendingDetailFocusReturnRef.current = false
    const node = detailTriggerRefs.current.get(lastDetailTriggerCodeRef.current)
    if (node && typeof node.focus === 'function') {
      window.requestAnimationFrame(() => node.focus())
    }
  }, [detailStockCode])

  return (
    <>
      <HoldingsTable
        {...props}
        expandedStock={expandedStock}
        setExpandedStock={setExpandedStock}
        onOpenDetail={handleOpenDetail}
        registerDetailTriggerRef={registerDetailTriggerRef}
      />
      <HoldingDetailPane
        open={showHoldingsRows && Boolean(detailStockCode && detailDossier)}
        detail={detailDossier}
        portfolioTotalValue={props.portfolioTotalValue || 0}
        onClose={handleCloseDetail}
        thesisWriteEnabled={props.thesisWriteEnabled === true}
        onOpenThesisEditor={(code) => {
          handleCloseDetail()
          props.onOpenDirectThesisEditor?.({ code })
        }}
        hiddenByFilters={false}
        onClearFilters={props.onClearFilters || (() => {})}
        newsEvents={props.newsEvents || null}
        viewMode={props.viewMode || 'retail'}
      />
    </>
  )
}

describe('components/HoldingsTable', () => {
  afterEach(() => {
    vi.useRealTimers()
    cleanup()
    __resetBodyLockForTests()
    if (typeof originalMatchMedia === 'function') {
      Object.defineProperty(window, 'matchMedia', {
        configurable: true,
        writable: true,
        value: originalMatchMedia,
      })
    } else {
      delete window.matchMedia
    }
  })

  it('renders a readable mobile editorial row list instead of the legacy card stack', () => {
    mockMatchMedia(true)

    render(
      <HoldingsTableHarness
        holdings={[
          {
            code: '2330',
            name: '台積電',
            qty: 10,
            cost: 900,
            price: 950,
            value: 9500,
            type: '股票',
            priceHistory: [
              { date: '2026-05-12', close: 910 },
              { date: '2026-05-13', close: 918 },
              { date: '2026-05-14', close: 928 },
              { date: '2026-05-15', close: 940 },
              { date: '2026-05-18', close: 950 },
            ],
          },
          {
            code: '2454',
            name: '聯發科',
            qty: 2,
            cost: 1200,
            price: 1280,
            value: 2560,
            type: '股票',
            priceHistory: [
              { date: '2026-05-12', close: 1210 },
              { date: '2026-05-13', close: 1228 },
              { date: '2026-05-14', close: 1240 },
              { date: '2026-05-15', close: 1270 },
              { date: '2026-05-18', close: 1280 },
            ],
          },
        ]}
        dossierByCode={new Map()}
      />
    )

    const list = screen.getByTestId('holdings-mobile-row-list')
    expect(list).toBeInTheDocument()
    expect(list.querySelectorAll('[data-holding-code]')).toHaveLength(2)
    expect(list.querySelectorAll('.row-spark')).toHaveLength(0)
    expect(list.querySelectorAll('.row-spark-mobile svg.holding-sparkline')).toHaveLength(2)
    expect(list.querySelector('[data-source="endpoint-estimate"]')).not.toBeInTheDocument()
    expect(screen.queryByTestId('holdings-mobile-card')).not.toBeInTheDocument()
    expect(screen.getByText('台積電')).toBeInTheDocument()
    expect(screen.getByText('聯發科')).toBeInTheDocument()
    expect(screen.getByTestId('holding-row-2330')).toHaveStyle({
      gridTemplateColumns: '8px minmax(0, 1fr) auto 24px',
      minHeight: '56px',
    })
  })

  it('SWEEP-38: row P&L money and pct round before choosing their signs', () => {
    mockMatchMedia(false)

    render(
      <HoldingsTableHarness
        holdings={[
          {
            code: '9999',
            name: '貼平股',
            qty: 1,
            cost: 1000,
            price: 1000,
            value: 1000,
            pnl: -0.3,
            pct: -0.004,
          },
          {
            code: '8888',
            name: '真虧股',
            qty: 1,
            cost: 1000,
            price: 900,
            value: 900,
            pnl: -100,
            pct: -10,
          },
        ]}
        dossierByCode={new Map()}
      />
    )

    const zeroRow = screen.getByTestId('holding-row-9999')
    const zeroPct = zeroRow.querySelector('.holdings-canonical-pnl-percent')
    // Operator-preserving: both the money and pct cells kept their original `>= 0`
    // operator, so a rounds-to-zero value renders '+$0' / '+0.00%' (consistent
    // positive-zero). The fix only kills the misleading NEGATIVE zero.
    expect(zeroRow).toHaveTextContent('+$0')
    expect(zeroPct?.textContent).toBe('+0.00%')
    expect(zeroRow.textContent || '').not.toMatch(/−\$0|-\$0|[−-]0\.00%/)

    const realRow = screen.getByTestId('holding-row-8888')
    expect(realRow).toHaveTextContent('−$100')
    expect(realRow).toHaveTextContent('-10.00%')
  })

  // B-019 (full-sweep 2026-05-25): insider-compressed mode replaces
  // the per-stock rows with the aggregate-only panel on both mobile
  // and desktop. The compliance-sensitive surface must NOT leak
  // individual code / name / valuation when the portfolio is in
  // insider mode.
  it('B-019: insider-compressed mode on desktop renders aggregate-only panel, no per-stock rows', () => {
    mockMatchMedia(false)
    render(
      <HoldingsTableHarness
        holdings={[
          {
            code: '9990',
            name: '示範乙',
            qty: 1000,
            cost: 80,
            price: 90,
            value: 90000,
            pnl: 10000,
          },
          { code: '2330', name: '台積電', qty: 5, cost: 950, price: 920, value: 4600, pnl: -150 },
        ]}
        dossierByCode={new Map()}
        viewMode="insider-compressed"
      />
    )
    // Aggregate panel renders.
    const aggregate = screen.getByTestId('holdings-aggregate-only-panel')
    expect(aggregate).toBeInTheDocument()
    expect(screen.getByTestId('aggregate-holding-count').textContent).toBe('2')
    expect(screen.getByTestId('aggregate-total-value').textContent).toContain('$94,600')
    // Per-stock identity MUST NOT leak.
    expect(screen.queryByText('示範乙')).toBeNull()
    expect(screen.queryByText('台積電')).toBeNull()
    expect(document.querySelector('[data-holding-code]')).toBeNull()
  })

  it('B-019: insider-compressed mode on mobile also renders aggregate-only (no row list)', () => {
    mockMatchMedia(true)
    render(
      <HoldingsTableHarness
        holdings={[{ code: '9990', name: '示範乙', qty: 1000, cost: 80, price: 90, value: 90000 }]}
        dossierByCode={new Map()}
        viewMode="insider-compressed"
      />
    )
    expect(screen.getByTestId('holdings-aggregate-only-panel')).toBeInTheDocument()
    expect(document.querySelector('[data-holding-code]')).toBeNull()
    expect(screen.queryByText('示範乙')).toBeNull()
  })

  // B-019 R2+R3 (Codex R1 P1 #1 + Codex R2 follow-up): `?stock=2330`
  // URL deep-link must NOT open HoldingDetailPane in insider mode —
  // pre-R2 the drawer mounted with full per-stock identity. R2
  // fixed mobile branch; R3 fixed desktop branch + this test now
  // ACTUALLY exercises the non-null detailStockCode state via the
  // harness `initialDetailStockCode` prop.
  it('B-019 R3: URL deep-link detailStockCode does NOT open HoldingDetailPane in insider DESKTOP mode', () => {
    mockMatchMedia(false)
    render(
      <HoldingsTableHarness
        holdings={[{ code: '2330', name: '台積電', qty: 5, cost: 950, price: 920, value: 4600 }]}
        dossierByCode={new Map()}
        viewMode="insider-compressed"
        initialDetailStockCode="2330"
      />
    )
    expect(screen.getByTestId('holdings-aggregate-only-panel')).toBeInTheDocument()
    // The drawer-title testid only exists when the drawer mounts.
    // Both per-stock identity AND drawer-only structures must be absent.
    expect(screen.queryByTestId('holding-drawer-canonical-title')).toBeNull()
    expect(screen.queryByText('台積電')).toBeNull()
  })

  it('B-019 R3: URL deep-link detailStockCode does NOT open HoldingDetailPane in insider MOBILE mode', () => {
    mockMatchMedia(true)
    render(
      <HoldingsTableHarness
        holdings={[{ code: '2330', name: '台積電', qty: 5, cost: 950, price: 920, value: 4600 }]}
        dossierByCode={new Map()}
        viewMode="insider-compressed"
        initialDetailStockCode="2330"
      />
    )
    expect(screen.getByTestId('holdings-aggregate-only-panel')).toBeInTheDocument()
    expect(screen.queryByTestId('holding-drawer-canonical-title')).toBeNull()
    expect(screen.queryByText('台積電')).toBeNull()
  })

  it('B-019 R3: URL deep-link detailStockCode DOES open drawer in retail mode (no false-positive gate)', () => {
    mockMatchMedia(false)
    render(
      <HoldingsTableHarness
        holdings={[{ code: '2330', name: '台積電', qty: 5, cost: 950, price: 920, value: 4600 }]}
        dossierByCode={new Map()}
        viewMode="retail"
        initialDetailStockCode="2330"
      />
    )
    // Retail mode: drawer SHOULD mount, exposing the canonical title.
    expect(screen.getByTestId('holding-drawer-canonical-title')).toBeInTheDocument()
  })

  it('B-019: retail viewMode still renders per-stock rows (no regression)', () => {
    mockMatchMedia(false)
    render(
      <HoldingsTableHarness
        holdings={[{ code: '2330', name: '台積電', qty: 10, cost: 900, price: 950, value: 9500 }]}
        dossierByCode={new Map()}
        viewMode="retail"
      />
    )
    expect(screen.queryByTestId('holdings-aggregate-only-panel')).toBeNull()
    expect(screen.getByText('台積電')).toBeInTheDocument()
  })

  it('list today mode renders and sorts rows from the resolved daily report, not cumulative pnl', () => {
    mockMatchMedia(false)
    render(
      <HoldingsTableHarness
        holdings={[
          {
            code: '2308',
            name: '台達電',
            qty: 5,
            cost: 300,
            price: 320,
            value: 1600,
            pnl: 5000,
          },
          {
            code: '1503',
            name: '士電',
            qty: 10,
            cost: 100,
            price: 110,
            value: 1100,
            pnl: -9999,
          },
        ]}
        dossierByCode={new Map()}
        sortBy="pnl"
        sortDir="desc"
        metricMode="today"
        dailyReport={{
          id: 'daily-2026-06-17-confirmed',
          date: '2026/06/17',
          changes: [
            { code: '1503', name: '士電', todayPnl: 108, changePct: 1.2 },
            { code: '2308', name: '台達電', todayPnl: -130, changePct: -0.7 },
          ],
        }}
      />
    )

    const rows = Array.from(document.querySelectorAll('[data-holding-code]'))
    expect(rows.map((row) => row.getAttribute('data-holding-code'))).toEqual(['1503', '2308'])
    expect(screen.getByTestId('holding-pnl-hero-1503')).toHaveTextContent('+$108')
    expect(screen.getByTestId('holding-pnl-hero-1503')).toHaveTextContent('+1.20%')
    expect(screen.getByTestId('holding-pnl-hero-1503')).not.toHaveTextContent('9,999')
    expect(screen.getByTestId('holding-pnl-hero-2308')).toHaveTextContent('−$130')
    expect(screen.getByTestId('holding-pnl-hero-2308')).toHaveTextContent('-0.70%')
    expect(screen.getByTestId('holding-pnl-hero-2308')).not.toHaveTextContent('5,000')
  })

  it('list today mode renders pct=null as missing and keeps it out of true flat pct sorting', () => {
    mockMatchMedia(false)
    render(
      <HoldingsTableHarness
        holdings={[
          { code: '1001', name: '無百分比', qty: 1, cost: 100, price: 100, value: 100 },
          { code: '1002', name: '真平盤', qty: 1, cost: 100, price: 100, value: 100 },
          { code: '1003', name: '上漲', qty: 1, cost: 100, price: 102, value: 102 },
        ]}
        dossierByCode={new Map()}
        sortBy="pct"
        sortDir="desc"
        metricMode="today"
        dailyReport={{
          id: 'daily-2026-06-20-confirmed',
          date: '2026/06/20',
          changes: [
            { code: '1001', name: '無百分比', todayPnl: 0, changePct: null },
            { code: '1002', name: '真平盤', todayPnl: 0, changePct: 0 },
            { code: '1003', name: '上漲', todayPnl: 2, changePct: 2 },
          ],
        }}
      />
    )

    const rows = Array.from(document.querySelectorAll('[data-holding-code]'))
    expect(rows.map((row) => row.getAttribute('data-holding-code'))).toEqual([
      '1003',
      '1002',
      '1001',
    ])
    expect(screen.getByTestId('holding-pnl-hero-1001')).toHaveTextContent('—')
    expect(screen.getByTestId('holding-pnl-hero-1001')).not.toHaveTextContent('+0.00%')
    // Operator-preserving: hero pct keeps its original `>= 0` operator, so a
    // rounds-to-zero value renders '+0.00%' (restored from a weakened substring
    // assertion — the migration must not loosen this positive-zero lock).
    expect(screen.getByTestId('holding-pnl-hero-1002')).toHaveTextContent('+0.00%')
  })

  it('list cumulative mode keeps unrealized holding pnl unchanged', () => {
    mockMatchMedia(false)
    render(
      <HoldingsTableHarness
        holdings={[
          {
            code: '1503',
            name: '士電',
            qty: 10,
            cost: 100,
            price: 110,
            value: 1100,
            pnl: 100,
          },
        ]}
        dossierByCode={new Map()}
        metricMode="cumulative"
        dailyReport={{
          changes: [{ code: '1503', name: '士電', todayPnl: 9999, changePct: 99 }],
        }}
      />
    )

    expect(screen.getByTestId('holding-pnl-hero-1503')).toHaveTextContent('+$100')
    expect(screen.getByTestId('holding-pnl-hero-1503')).toHaveTextContent('+10.00%')
    expect(screen.getByTestId('holding-pnl-hero-1503')).not.toHaveTextContent('9,999')
  })

  it('mobile list today mode also renders HoldingRow from daily report metrics', () => {
    mockMatchMedia(true)
    render(
      <HoldingsTableHarness
        holdings={[
          {
            code: '1503',
            name: '士電',
            qty: 10,
            cost: 100,
            price: 110,
            value: 1100,
            pnl: -9999,
          },
        ]}
        dossierByCode={new Map()}
        metricMode="today"
        dailyReport={{
          id: 'daily-2026-06-17-confirmed',
          date: '2026/06/17',
          changes: [{ code: '1503', name: '士電', todayPnl: 108, changePct: 1.2 }],
        }}
      />
    )

    expect(screen.getByTestId('holding-pnl-hero-1503')).toHaveTextContent('+$108')
    expect(screen.getByTestId('holding-pnl-hero-1503')).toHaveTextContent('+1.20%')
    expect(screen.getByTestId('holding-pnl-hero-1503')).not.toHaveTextContent('9,999')
  })

  it('aggregate-only today mode uses daily-report totals and labels the body as 本日', () => {
    mockMatchMedia(false)
    render(
      <HoldingsTableHarness
        holdings={[
          { code: '1503', name: '士電', qty: 10, cost: 100, price: 110, value: 1100, pnl: 10000 },
          { code: '2308', name: '台達電', qty: 5, cost: 300, price: 320, value: 1600, pnl: -150 },
        ]}
        dossierByCode={new Map()}
        viewMode="insider-compressed"
        metricMode="today"
        dailyReport={{
          id: 'daily-2026-06-17-confirmed',
          date: '2026/06/17',
          changes: [
            { code: '1503', name: '士電', todayPnl: 108, changePct: 1.2 },
            { code: '2308', name: '台達電', todayPnl: -130, changePct: -0.7 },
          ],
        }}
      />
    )

    const aggregate = screen.getByTestId('holdings-aggregate-only-panel')
    // The report is from 6/17, not from the day this test runs.
    expect(aggregate).toHaveTextContent('保守模式 · 6/17 組合層級')
    expect(aggregate).toHaveTextContent('6/17 損益')
    expect(screen.getByTestId('aggregate-total-pnl')).toHaveTextContent('−$22')
    expect(screen.getByTestId('aggregate-total-pnl')).not.toHaveTextContent('9,850')
  })

  it('keeps mobile expanded details single-column with a full-width detail CTA and column footer', () => {
    mockMatchMedia(true)

    render(
      <HoldingsTableHarness
        holdings={[
          {
            code: '2330',
            name: '台積電',
            qty: 10,
            cost: 900,
            price: 950,
            value: 9500,
            type: '股票',
          },
        ]}
        dossierByCode={new Map()}
      />
    )

    expect(screen.getByTestId('holding-expanded-detail-2330')).toHaveStyle({
      width: '100%',
      padding: '14px 20px',
    })
    expect(screen.getByTestId('holdings-canonical-footer')).toHaveStyle({
      flexDirection: 'column',
      alignItems: 'stretch',
    })
    expect(cssSource).toMatch(/\.holdings-canonical-insight-quote\s*\{[\s\S]*font-size:\s*15px/)
  })

  // Phase 8b: regression test for the CTA-intercept bug Phase 8a discovered.
  // Phase 8a found that when `scrollIntoView` (or keyboard nav) placed
  // `holding-expanded-detail-<code>` flush at the viewport top or bottom,
  // mobile fixed chrome intercepted the pointer event:
  //   - Top:    mobile top header `Header.jsx:1722-1731` (position:fixed,
  //             zIndex:10, ~68px including spacer)
  //   - Bottom: mobile-bottom-tab-bar `Header.jsx:1456-1482` (position:fixed,
  //             zIndex:50, with safe-area inset)
  // Fix: inline `scrollMarginTop` + `scrollMarginBottom` referencing CSS
  // custom properties so the offset is one source of truth and breakpoint /
  // safe-area adjustments live in stylesheets, not JS. Fallbacks (96px / 88px)
  // baked into the var() expression keep JSDOM (no full CSS cascade) honest
  // and survive index.css load order changes.
  // Scope: this fix closes the TOP and BOTTOM fixed-chrome interceptors.
  // Sibling-row pointer interception (R1 Codex / Qwen finding) is a
  // separate concern — tracked for a future round.
  // (Live-browser regression coverage: `tests/e2e/mobileOverlayContract.spec.mjs`.)
  it('applies scrollMargin offsets on the detail CTA so fixed chrome (top header + bottom nav) does not intercept tap (Phase 8b)', () => {
    mockMatchMedia(true)
    render(
      <HoldingsTableHarness
        holdings={[
          {
            code: '2330',
            name: '台積電',
            qty: 10,
            cost: 900,
            price: 950,
            value: 9500,
            type: '股票',
          },
        ]}
        dossierByCode={new Map()}
      />
    )

    const cta = screen.getByTestId('holding-expanded-detail-2330')
    // Both axes offset via CSS custom property with literal fallback so
    // the contract survives index.css load order and per-breakpoint overrides.
    expect(cta.style.scrollMarginTop).toBe('var(--cta-scroll-safe-margin-top, 96px)')
    expect(cta.style.scrollMarginBottom).toBe('var(--cta-scroll-safe-margin-bottom, 88px)')
  })

  it('labels drawdown rows as verification candidates instead of manual review chores', () => {
    mockMatchMedia(false)

    render(
      <HoldingsTableHarness
        holdings={[
          {
            code: '3443',
            name: '創意',
            qty: 1,
            cost: 1000,
            price: 930,
            value: 930,
            type: '股票',
          },
        ]}
        dossierByCode={new Map()}
      />
    )

    expect(screen.getByText('驗證')).toBeInTheDocument()
    expect(screen.queryByText('復盤')).not.toBeInTheDocument()
  })

  it('renders a zero-match empty state with a clear-filters CTA when filters hide every holding', () => {
    mockMatchMedia(false)
    const onClearFilters = vi.fn()

    render(
      <HoldingsTableHarness
        holdings={[]}
        totalHoldingsCount={4}
        hasActiveFilters
        onClearFilters={onClearFilters}
        dossierByCode={new Map()}
      />
    )

    expect(screen.getByTestId('holdings-filtered-empty-state')).toBeInTheDocument()
    expect(screen.getByText('目前篩選沒符合')).toBeInTheDocument()
    expect(screen.queryByText('還沒加股')).not.toBeInTheDocument()

    fireEvent.click(screen.getByTestId('holdings-filtered-empty-clear'))
    expect(onClearFilters).toHaveBeenCalledTimes(1)
  })

  it('renders the canonical P&L hero in cta orange with the price-position bar', () => {
    mockMatchMedia(false)

    render(
      <HoldingsTableHarness
        holdings={[
          {
            code: '2330',
            name: '台積電',
            qty: 10,
            cost: 900,
            price: 990,
            value: 9900,
            type: '股票',
          },
        ]}
        dossierByCode={new Map()}
      />
    )

    expect(screen.getByTestId('holding-pnl-hero-2330')).toHaveStyle({ color: C.cta })
    expect(screen.getByTestId('holding-pnl-hero-2330')).toHaveClass('holdings-canonical-pnl-panel')
    // First in the list and up 10% is not a signal: no tag may claim one.
    expect(screen.queryByText('本週主力')).toBeNull()
    expect(document.querySelector('.holdings-canonical-signal-chip')).toBeNull()

    // Cost VS Price legacy bar replaced by PricePositionBar (PR #150 follow-up).
    // Assert the new section testid is present in the inline expanded row.
    expect(screen.getByTestId('holding-price-position-2330')).toBeInTheDocument()
  })

  it('renders a complete PricePositionBar when 52w fetch resolves with rows (Codex R1 fix)', async () => {
    mockMatchMedia(false)
    // Stub the /api/finmind fetch so useHolding52wRange resolves with usable
    // data instead of falling through to the incomplete state.
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(() =>
      Promise.resolve(
        /** @type {Response} */ ({
          ok: true,
          status: 200,
          json: () =>
            Promise.resolve({
              data: [
                { date: '2025-06-01', close: 700, low: 690, high: 710 },
                { date: '2026-01-15', close: 850, low: 840, high: 870 },
                { date: '2026-05-15', close: 980, low: 975, high: 1000 },
              ],
            }),
        })
      )
    )

    render(
      <HoldingsTableHarness
        holdings={[
          {
            code: '2330',
            name: '台積電',
            qty: 10,
            cost: 900,
            price: 990,
            value: 9900,
            type: '股票',
            targetPrice: 1200,
          },
        ]}
        dossierByCode={new Map()}
      />
    )

    expect(screen.getByTestId('holding-price-position-2330')).toBeInTheDocument()
    const bar = await screen.findByTestId('price-position-bar')
    expect(bar).toBeInTheDocument()
    expect(['up', 'down']).toContain(bar.getAttribute('data-state'))
    fetchSpy.mockRestore()
  })

  it('B7c Z-28: carries a close-only 52w basis through the hook into the visible label', async () => {
    mockMatchMedia(false)
    const closeOnlyRows = Array.from({ length: 210 }, (_, idx) => {
      const d = new Date('2026-05-15T00:00:00Z')
      d.setUTCDate(d.getUTCDate() - idx)
      return {
        date: d.toISOString().slice(0, 10),
        close: idx === 0 ? 98 : idx === 209 ? 70 : 85,
      }
    }).reverse()
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(() =>
      Promise.resolve(
        /** @type {Response} */ ({
          ok: true,
          status: 200,
          json: () =>
            Promise.resolve({
              source: 'tpex',
              degraded: true,
              data: closeOnlyRows,
            }),
        })
      )
    )

    render(
      <HoldingsTableHarness
        holdings={[
          {
            code: '6488',
            name: '環球晶',
            qty: 10,
            cost: 90,
            price: 99,
            value: 990,
            type: '股票',
            targetPrice: 120,
          },
        ]}
        dossierByCode={new Map()}
      />
    )

    expect(await screen.findByText('52週收盤區間')).toBeInTheDocument()
    fetchSpy.mockRestore()
  })

  it('B7c Z-28 (F2-fix-1): labels close-only range under 200 days as 近 N 天收盤區間', async () => {
    mockMatchMedia(false)
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(() =>
      Promise.resolve(
        /** @type {Response} */ ({
          ok: true,
          status: 200,
          json: () =>
            Promise.resolve({
              source: 'tpex',
              degraded: true,
              data: [
                { date: '2026-05-13', close: 70 },
                { date: '2026-05-14', close: 85 },
                { date: '2026-05-15', close: 98 },
              ],
            }),
        })
      )
    )

    render(
      <HoldingsTableHarness
        holdings={[
          {
            code: '6489',
            name: '測試短窗',
            qty: 10,
            cost: 90,
            price: 99,
            value: 990,
            type: '股票',
            targetPrice: 120,
          },
        ]}
        dossierByCode={new Map()}
      />
    )

    expect(await screen.findByText('近 3 天收盤區間')).toBeInTheDocument()
    expect(screen.queryByText('52週收盤區間')).toBeNull()
    fetchSpy.mockRestore()
  })

  // Phase 6.4 R6 (Codex R5 P2 fix): target priority regression test.
  // R5 changed the row's target resolution from `dossier ?? holding ?? null`
  // to `[dossier.targetPrice, consensus.avgTarget, holding.targetPrice]` —
  // which let consensus silently HIDE the user's manual target.
  // Action-rail (canonical convention at src/lib/holdingsActionRail.js:22)
  // puts `holding.targetPrice` FIRST. R6 restores that ordering for the row.
  it('R6: manual targetPrice on the holding wins over dossier targetConsensus.avgTarget', async () => {
    mockMatchMedia(false)
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(new Date('2026-06-10T04:00:00Z'))
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(() =>
      Promise.resolve(
        /** @type {Response} */ ({
          ok: true,
          status: 200,
          json: () => Promise.resolve({ data: [] }),
        })
      )
    )

    const element = (
      <HoldingsTableHarness
        holdings={[
          {
            code: '2330',
            name: '台積電',
            qty: 10,
            cost: 900,
            price: 990,
            value: 9900,
            type: '股票',
            // User-entered manual target via the "手動目標價" input.
            targetPrice: 1100,
            asOf: '2026-06-01',
            targetOrigin: {
              kind: 'owner-personal',
              code: '2330',
              value: 1100,
              entryPoint: 'personal-target-field',
            },
          },
        ]}
        dossierByCode={
          new Map([
            [
              '2330',
              {
                code: '2330',
                targets: [
                  attestedTargetRow({
                    code: '2330',
                    firm: '合成券商',
                    target: 9999,
                    date: '2026-06-01',
                  }),
                ],
                valuation: {
                  // Pre-R6 with R5 ordering, consensus 9999 would have hidden
                  // the user's manual 1100. Post-R6, manual wins.
                  targetConsensus: { avgTarget: 9999 },
                },
              },
            ],
          ])
        }
      />
    )

    render(element)
    const bar = await screen.findByTestId('price-position-bar')
    expect(bar).toBeInTheDocument()
    // PricePositionBar renders the target price as a label span sibling
    // to the `data-marker="target"` tick (line ~470 of PricePositionBar.jsx
    // — `<span>{formatPrice(target)}</span>` where target=1100 → `$1,100`).
    // The bar's overall textContent must contain the manual 1,100 and NOT
    // the consensus 9,999 — proves R6 priority is `[holding, dossier, consensus]`.
    expect(bar.textContent || '').toMatch(/1,100/)
    expect(bar.textContent || '').not.toMatch(/9,999/)

    // Establish that the qualified competing source is reachable without the personal origin.
    cleanup()
    render(
      <HoldingsTableHarness
        {...element.props}
        holdings={element.props.holdings.map(({ targetOrigin, ...holding }) => holding)}
      />
    )
    const competingBar = await screen.findByTestId('price-position-bar')
    expect(competingBar.textContent || '').toMatch(/9,999/)

    fetchSpy.mockRestore()
  })

  // Phase 6.4 R7 (Codex R6 F1 fix): the HoldingsTable inline expanded row
  // must also sanitize sub-1 manual targets before passing to PricePositionBar.
  // Pre-R7, the row had no guard while the drawer did, so the same `0.4`
  // manual target rendered as `$0.40` in the drawer cell but `$0` in the row's
  // bar. R7 applies sanitizeTargetForRoundedBar at the row's bar callsite too.
  it('P-10: sub-1 manual targetPrice renders target marker with exact decimal ($0.40, never $0)', async () => {
    mockMatchMedia(false)
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(() =>
      Promise.resolve(
        /** @type {Response} */ ({
          ok: true,
          status: 200,
          json: () => Promise.resolve({ data: [] }),
        })
      )
    )

    render(
      <HoldingsTableHarness
        holdings={[
          {
            code: '2330',
            name: '台積電',
            qty: 10,
            cost: 900,
            price: 990,
            value: 9900,
            type: '股票',
            targetPrice: 0.4,
            asOf: '2026-06-01',
            targetOrigin: {
              kind: 'owner-personal',
              code: '2330',
              value: 0.4,
              entryPoint: 'personal-target-field',
            },
          },
        ]}
        dossierByCode={new Map()}
      />
    )

    const bar = await screen.findByTestId('price-position-bar')
    expect(bar).toBeInTheDocument()
    expect(bar.querySelector('[data-marker="target"]')).toBeTruthy()
    expect(bar.textContent || '').toContain('$0.40')
    expect(bar.textContent || '').not.toMatch(/\$0(?![.\d])/)

    fetchSpy.mockRestore()
  })

  it('does not present a fake AccuracyGate confidence in the expanded row insight kicker', () => {
    mockMatchMedia(false)

    render(
      <HoldingsTableHarness
        holdings={[
          {
            code: '2330',
            name: '台積電',
            qty: 10,
            cost: 900,
            price: 990,
            value: 9900,
            type: '股票',
          },
        ]}
        dossierByCode={new Map()}
      />
    )

    // The text below it is the owner's thesis or the plain result, never an AI reading.
    expect(screen.queryByText(/AI 觀察/)).toBeNull()
    expect(screen.getByText('買進理由')).toBeInTheDocument()
    expect(document.querySelector('.holdings-canonical-insight-quote')).toHaveTextContent(
      /^台積電 還沒寫買進理由。從買進到現在 \+10\.00%。$/
    )
    expect(screen.queryByText(/信心 88%/)).not.toBeInTheDocument()
    expect(screen.queryByText(/ACCURACYGATE/)).not.toBeInTheDocument()
  })

  it('resolves the default expansion from the first sorted row only', () => {
    expect(resolveDefaultExpandedCode([{ code: '1001' }, { code: '702157' }])).toBe('1001')
    expect(resolveDefaultExpandedCode([{ code: '702157' }, { code: '1001' }])).toBe('702157')
    expect(resolveDefaultExpandedCode([])).toBe('')
  })

  it('defaults the accordion to the first sorted row when holdings do not include 702157', () => {
    mockMatchMedia(false)

    render(
      <HoldingsTableHarness
        holdings={[
          {
            code: '1001',
            name: '第一檔',
            qty: 10,
            cost: 900,
            price: 950,
            value: 9500,
            type: '股票',
          },
          {
            code: '9001',
            name: '第二檔',
            qty: 1,
            cost: 100,
            price: 110,
            value: 110,
            type: '股票',
          },
        ]}
        sortBy="code"
        sortDir="asc"
        dossierByCode={new Map()}
      />
    )

    expect(screen.getByTestId('holding-row-1001')).toHaveAttribute('aria-expanded', 'true')
    expect(screen.getByTestId('holding-row-9001')).toHaveAttribute('aria-expanded', 'false')
  })

  it('does not privilege 702157 when a different holding is first in sort order', () => {
    mockMatchMedia(false)

    render(
      <HoldingsTableHarness
        holdings={[
          {
            code: '1001',
            name: '第一檔',
            qty: 10,
            cost: 900,
            price: 950,
            value: 9500,
            type: '股票',
          },
          {
            code: '702157',
            name: '歷史權證',
            qty: 4000,
            cost: 1.29,
            price: 3.35,
            value: 13400,
            type: '權證',
          },
        ]}
        sortBy="code"
        sortDir="asc"
        dossierByCode={new Map()}
      />
    )

    expect(screen.getByTestId('holding-row-1001')).toHaveAttribute('aria-expanded', 'true')
    expect(screen.getByTestId('holding-row-702157')).toHaveAttribute('aria-expanded', 'false')
  })

  it('expands 702157 only when that holding is first in sort order', () => {
    mockMatchMedia(false)

    render(
      <HoldingsTableHarness
        holdings={[
          {
            code: '1001',
            name: '第一檔',
            qty: 1,
            cost: 100,
            price: 100,
            value: 100,
            type: '股票',
          },
          {
            code: '702157',
            name: '歷史權證',
            qty: 1,
            cost: 100,
            price: 250,
            value: 250,
            type: '權證',
          },
        ]}
        sortBy="value"
        sortDir="desc"
        dossierByCode={new Map()}
      />
    )

    expect(screen.getByTestId('holding-row-702157')).toHaveAttribute('aria-expanded', 'true')
    expect(screen.getByTestId('holding-row-1001')).toHaveAttribute('aria-expanded', 'false')
  })

  it('hides manual target and alert fields when the table is read-only', () => {
    mockMatchMedia(false)
    const onUpdateTarget = vi.fn()
    const onUpdateAlert = vi.fn()
    const holdings = [
      {
        code: '1001',
        name: '第一檔',
        qty: 10,
        cost: 900,
        price: 950,
        value: 9500,
        type: '股票',
        targetPrice: 1000,
        alert: '跌破月線',
      },
    ]

    const { rerender } = render(
      <HoldingsTableHarness
        holdings={holdings}
        dossierByCode={new Map()}
        onUpdateTarget={onUpdateTarget}
        onUpdateAlert={onUpdateAlert}
        readOnly
      />
    )

    expect(screen.getByTestId('holding-row-1001')).toHaveAttribute('aria-expanded', 'true')
    expect(screen.queryByPlaceholderText('輸入目標價')).not.toBeInTheDocument()
    expect(screen.queryByPlaceholderText('如：跌破月線')).not.toBeInTheDocument()
    expect(onUpdateTarget).not.toHaveBeenCalled()
    expect(onUpdateAlert).not.toHaveBeenCalled()

    rerender(
      <HoldingsTableHarness
        holdings={holdings}
        dossierByCode={new Map()}
        onUpdateTarget={onUpdateTarget}
        onUpdateAlert={onUpdateAlert}
      />
    )

    fireEvent.change(screen.getByPlaceholderText('輸入目標價'), { target: { value: '1200' } })
    fireEvent.change(screen.getByPlaceholderText('如：跌破月線'), { target: { value: '跌破季線' } })
    expect(onUpdateTarget).toHaveBeenCalledWith('1001', 1200)
    expect(onUpdateAlert).toHaveBeenCalledWith('1001', '跌破季線')
  })

  // Phase 5a R2 (Claude review feedback): readOnly must also suppress
  // edit affordances on the mobile-row path, not just desktop. The
  // readOnly prop threads through both desktop + mobile renderers in
  // HoldingsTable.jsx — explicit mobile assertion closes the gap.
  it('hides manual target and alert fields on the mobile-row path when readOnly', () => {
    mockMatchMedia(true)
    const onUpdateTarget = vi.fn()
    const onUpdateAlert = vi.fn()
    const holdings = [
      {
        code: '1001',
        name: '第一檔',
        qty: 10,
        cost: 900,
        price: 950,
        value: 9500,
        type: '股票',
        targetPrice: 1000,
        alert: '跌破月線',
      },
    ]

    render(
      <HoldingsTableHarness
        holdings={holdings}
        dossierByCode={new Map()}
        onUpdateTarget={onUpdateTarget}
        onUpdateAlert={onUpdateAlert}
        readOnly
      />
    )

    expect(screen.queryByPlaceholderText('輸入目標價')).not.toBeInTheDocument()
    expect(screen.queryByPlaceholderText('如：跌破月線')).not.toBeInTheDocument()
    expect(onUpdateTarget).not.toHaveBeenCalled()
    expect(onUpdateAlert).not.toHaveBeenCalled()
  })

  it('keeps user collapse intent after the default expanded row is manually closed', async () => {
    mockMatchMedia(false)

    render(
      <HoldingsTableHarness
        holdings={[
          {
            code: '2330',
            name: '台積電',
            qty: 10,
            cost: 900,
            price: 950,
            value: 9500,
            type: '股票',
          },
          {
            code: '702157',
            name: '華星光元大58購',
            qty: 4000,
            cost: 1.29,
            price: 3.35,
            value: 13400,
            type: '權證',
          },
        ]}
        sortBy="code"
        sortDir="asc"
        dossierByCode={new Map()}
      />
    )

    expect(screen.getByTestId('holding-row-2330')).toHaveAttribute('aria-expanded', 'true')

    fireEvent.click(screen.getByTestId('holding-row-2330'))

    await waitFor(() =>
      expect(screen.getByTestId('holding-row-2330')).toHaveAttribute('aria-expanded', 'false')
    )
    expect(screen.getByTestId('holding-row-702157')).toHaveAttribute('aria-expanded', 'false')
  })

  it('locks the expanded row chevron to a 90 degree rotation', () => {
    expect(cssSource).toMatch(
      /\.holding-row-expanded\s+\.holdings-canonical-row-chevron\s*\{[\s\S]*transform:\s*rotate\(90deg\)/
    )
  })

  it('locks the v2 §7.4 mobile RowDetail gap: real-mobile (isCompact) uses 24, not 32', () => {
    mockMatchMedia(true)

    render(
      <HoldingsTableHarness
        holdings={[
          {
            code: '2330',
            name: '台積電',
            qty: 1000,
            cost: 800,
            price: 850,
            value: 850000,
            type: '股票',
          },
        ]}
        dossierByCode={new Map()}
      />
    )

    const expanded = screen.getByTestId('holding-editorial-expanded-2330')
    expect(expanded).not.toBeNull()
    expect(expanded).toHaveStyle({ gap: '24px' })
  })

  it('locks the v2 §5 RowDetail layout: auto-fit grid + AI insight spans full row + 17px serif body', () => {
    mockMatchMedia(false)

    render(
      <HoldingsTableHarness
        holdings={[
          {
            code: '2330',
            name: '台積電',
            qty: 1000,
            cost: 800,
            price: 850,
            value: 850000,
            type: '股票',
          },
        ]}
        dossierByCode={new Map()}
      />
    )

    const expanded = screen.getByTestId('holding-editorial-expanded-2330')
    expect(expanded).not.toBeNull()
    expect(expanded).toHaveStyle({
      display: 'grid',
      gridTemplateColumns: 'repeat(auto-fit, minmax(260px, 1fr))',
      gap: '32px',
    })

    const insight = expanded.querySelector('.holdings-canonical-insight')
    expect(insight).not.toBeNull()
    expect(insight).toHaveStyle({ gridColumn: '1 / -1' })

    expect(cssSource).toMatch(
      /\.holdings-canonical-insight-quote\s*\{[\s\S]*font-size:\s*17px[\s\S]*line-height:\s*1\.65/
    )
    const quote = expanded.querySelector('.holdings-canonical-insight-quote')
    expect(quote).not.toBeNull()
    expect(quote).toHaveStyle({ maxWidth: '680px' })

    const marketValue = expanded.querySelector('.holdings-canonical-market-value')
    expect(marketValue).not.toBeNull()
    expect(marketValue).toHaveStyle({ fontSize: '12px' })

    const marketWeight = expanded.querySelector('.holdings-canonical-market-weight')
    expect(marketWeight?.className || '').toMatch(/\bdisplay-md\b/)
  })

  it('locks the v2 §4 compact-mode anatomy: code cell hidden, position-meta stays mono with iron color', () => {
    mockMatchMedia(true)

    render(
      <HoldingsTableHarness
        holdings={[
          {
            code: '2330',
            name: '台積電',
            qty: 1000,
            cost: 800,
            price: 850,
            value: 850000,
            type: '股票',
            tag: '順風',
          },
        ]}
        dossierByCode={new Map()}
      />
    )

    const row = screen.getByTestId('holding-row-2330')
    const codeCell = row.querySelector('.holdings-canonical-code')
    expect(codeCell).not.toBeNull()
    expect(codeCell).toHaveStyle({ display: 'none' })

    const positionMeta = row.querySelector('.holdings-canonical-position-meta')
    expect(positionMeta).not.toBeNull()
    expect(positionMeta?.className || '').toMatch(/\bnum\b/)
    expect(positionMeta).toHaveStyle({ color: C.iron })
  })

  it('locks the v2 §4.1.2/§4.1.3 anatomy: code = num 13px iron, position-meta = num 12px iron', () => {
    mockMatchMedia(false)

    render(
      <HoldingsTableHarness
        holdings={[
          {
            code: '2330',
            name: '台積電',
            qty: 1000,
            cost: 800,
            price: 850,
            value: 850000,
            type: '股票',
            tag: '順風',
          },
        ]}
        dossierByCode={new Map()}
      />
    )

    const row = screen.getByTestId('holding-row-2330')
    const codeCell = row.querySelector('.holdings-canonical-code')
    expect(codeCell).not.toBeNull()
    expect(codeCell?.className || '').toMatch(/\bnum\b/)
    expect(codeCell).toHaveStyle({ color: C.iron, fontSize: '13px' })
    expect(codeCell?.textContent).toBe('2330')

    const positionMeta = row.querySelector('.holdings-canonical-position-meta')
    expect(positionMeta).not.toBeNull()
    expect(positionMeta?.className || '').toMatch(/\bnum\b/)
    expect(positionMeta).toHaveStyle({ color: C.iron, fontSize: '12px' })
  })

  it('SWEEP-43 (NEW-G): compact position-meta wraps (whiteSpace normal) so 現價 is not clipped; desktop stays nowrap', () => {
    // At 375px the compact meta packs code · qty · 成本 · 現價 into the narrow minmax(0,1fr) col-2; with
    // nowrap+ellipsis the LAST token (the 現價 value) was clipped off-screen. The fix lets compact wrap to
    // a 2nd line (HOLDINGS-PAGE-SPEC §4.1.3 「排版：flex-row + flex-wrap（手機 2 行排）」). jsdom has no
    // layout, so this locks the CSS property that ENABLES the wrap; the actual "no clip at 375px" proof is
    // a Codex Playwright viewport check (jsdom textContent returns the full string regardless of clipping).
    const holdings = [
      {
        code: '2330',
        name: '台積電',
        qty: 1000,
        cost: 800,
        price: 850,
        value: 850000,
        type: '股票',
        tag: '順風',
      },
    ]

    mockMatchMedia(true) // compact / mobile
    const { unmount } = render(
      <HoldingsTableHarness holdings={holdings} dossierByCode={new Map()} />
    )
    const compactMeta = screen
      .getByTestId('holding-row-2330')
      .querySelector('.holdings-canonical-position-meta')
    expect(compactMeta).toHaveStyle({ whiteSpace: 'normal' })
    unmount()

    mockMatchMedia(false) // desktop keeps the single-line nowrap+ellipsis (wider dedicated column)
    render(<HoldingsTableHarness holdings={holdings} dossierByCode={new Map()} />)
    const desktopMeta = screen
      .getByTestId('holding-row-2330')
      .querySelector('.holdings-canonical-position-meta')
    expect(desktopMeta).toHaveStyle({ whiteSpace: 'nowrap' })
  })

  it('maps canonical row tone bars and signal pills from pnl plus signal', () => {
    mockMatchMedia(false)

    render(
      <HoldingsTableHarness
        holdings={[
          {
            code: '1001',
            name: '順風股',
            qty: 1,
            cost: 100,
            price: 110,
            value: 110,
            type: '股票',
            tag: '順風',
          },
          {
            code: '1002',
            name: '回落股',
            qty: 1,
            cost: 100,
            price: 90,
            value: 90,
            type: '股票',
            signal: 'hold',
            tag: '驗證',
          },
          {
            code: '1003',
            name: '停損股',
            qty: 1,
            cost: 100,
            price: 90,
            value: 90,
            type: '股票',
            signal: 'cut',
            tag: '停損',
          },
          {
            code: '1004',
            name: '持平股',
            qty: 1,
            cost: 100,
            price: 100,
            value: 100,
            type: '股票',
          },
        ]}
        dossierByCode={new Map()}
      />
    )

    expect(screen.getByTestId('holding-row-1001')).toHaveAttribute('data-row-tone', 'up')
    expect(screen.getByTestId('holding-row-1002')).toHaveAttribute('data-row-tone', 'down')
    expect(screen.getByTestId('holding-row-1003')).toHaveAttribute('data-row-tone', 'warning')
    expect(screen.getByTestId('holding-row-1004')).toHaveAttribute('data-row-tone', 'flat')
    expect(
      screen.getByTestId('holding-row-1003').querySelector('[data-row-tone-bar="warning"]')
    ).toHaveStyle({ background: C.ctaSoft })
    expect(
      screen.getByTestId('holding-row-1003').querySelector('[data-signal-tone="cut"]')
    ).toHaveTextContent('停損')
  })

  it('C1: a missing-price holding shows flat tone, no derived 停損, and — for 市值 (not $0)', () => {
    mockMatchMedia(false)

    render(
      <HoldingsTableHarness
        holdings={[
          {
            code: '6488',
            name: '環球晶',
            qty: 100,
            cost: 600,
            price: 0,
            value: 0,
            pnl: -60000,
            pct: -100,
            type: '股票',
            integrityIssue: 'missing-price',
          },
        ]}
        dossierByCode={new Map()}
      />
    )

    // The fabricated pct=-100 / pnl=-60000 must not paint the row red/warning or derive a
    // 停損 signal pill, and 市值 must read — instead of $0 (formatPlainMoney(0) === '$0').
    expect(screen.getByTestId('holding-row-6488')).toHaveAttribute('data-row-tone', 'flat')
    expect(
      screen.getByTestId('holding-row-6488').querySelector('[data-signal-tone="cut"]')
    ).toBeNull()
    expect(screen.getByTestId('holding-pnl-hero-6488')).toHaveTextContent('—')
    const expanded = screen.getByTestId('holding-editorial-expanded-6488')
    expect(expanded.querySelector('.holdings-canonical-market-value')).toHaveTextContent('—')
  })

  it('G2: a cut-signalled holding with no explicit tag shows 停損 even above -6% (card matches header)', () => {
    mockMatchMedia(false)

    render(
      <HoldingsTableHarness
        holdings={[
          {
            code: '1006',
            name: '訊號停損股',
            qty: 1,
            cost: 100,
            price: 98, // pct -2% — above both the -6 驗證 and -12 停損 drawdown thresholds
            value: 98,
            type: '股票',
            signal: 'cut', // no explicit tag — derivation must now honor the signal
          },
        ]}
        dossierByCode={new Map()}
      />
    )

    // Before G2 the card ignored `signal` and painted no pill at -2%; now the shared stop-loss
    // contract makes a cut/danger signal a triggered stop-loss, matching the glance header.
    expect(
      screen.getByTestId('holding-row-1006').querySelector('[data-signal-tone="cut"]')
    ).toHaveTextContent('停損')
  })

  it('C1: value sort keeps missing-price holdings last instead of treating null as zero', () => {
    mockMatchMedia(false)

    render(
      <HoldingsTableHarness
        sortBy="value"
        sortDir="desc"
        holdings={[
          {
            code: '6488',
            name: '環球晶',
            qty: 100,
            cost: 600,
            price: 0,
            value: 0,
            pnl: -60000,
            pct: -100,
            type: '股票',
            integrityIssue: 'missing-price',
          },
          {
            code: '2317',
            name: '鴻海',
            qty: 10,
            cost: 100,
            price: 120,
            value: 1200,
            pnl: 200,
            pct: 20,
            type: '股票',
          },
          {
            code: '2330',
            name: '台積電',
            qty: 1,
            cost: 900,
            price: 950,
            value: 950,
            pnl: 50,
            pct: 5.56,
            type: '股票',
          },
        ]}
        dossierByCode={new Map()}
      />
    )

    expect(
      Array.from(document.querySelectorAll('[data-holding-code]')).map((node) =>
        node.getAttribute('data-holding-code')
      )
    ).toEqual(['2317', '2330', '6488'])
  })

  it('keeps the onboarding empty state only for truly empty portfolios', () => {
    mockMatchMedia(false)

    render(<HoldingsTableHarness holdings={[]} totalHoldingsCount={0} dossierByCode={new Map()} />)

    expect(screen.getByText('還沒加股')).toBeInTheDocument()
    expect(screen.queryByTestId('holdings-filtered-empty-state')).not.toBeInTheDocument()
  })

  it('keeps thesis writing out of the expanded row even when write-enabled and thesis is empty', () => {
    mockMatchMedia(false)
    const onOpenDirectThesisEditor = vi.fn()

    render(
      <HoldingsTableHarness
        holdings={[
          {
            code: '2330',
            name: '台積電',
            qty: 10,
            cost: 900,
            price: 950,
            value: 9500,
            type: '股票',
          },
        ]}
        dossierByCode={
          new Map([
            [
              '2330',
              {
                code: '2330',
                name: '台積電',
                thesis: null,
                fundamentals: { updatedAt: '2026-04-24T01:00:00.000Z' },
              },
            ],
          ])
        }
        thesisWriteEnabled
        onOpenDirectThesisEditor={onOpenDirectThesisEditor}
      />
    )

    const row = screen.getByTestId('holding-row-2330')
    const wrapper = row.parentElement
    const buttons = Array.from(wrapper.querySelectorAll('button')).map((button) =>
      String(button.textContent || '').trim()
    )

    expect(screen.queryByTestId('holding-write-thesis-2330')).not.toBeInTheDocument()
    expect(buttons).toEqual(['展開完整詳情 →'])
    expect(onOpenDirectThesisEditor).not.toHaveBeenCalled()
    expect(screen.queryByTestId('holding-thesis-quick-form-2330')).not.toBeInTheDocument()
  })

  it('routes the detail drawer edit action to the external thesis opener', async () => {
    mockMatchMedia(false)
    const onOpenDirectThesisEditor = vi.fn()

    render(
      <HoldingsTableHarness
        holdings={[
          {
            code: '2330',
            name: '台積電',
            qty: 10,
            cost: 900,
            price: 950,
            value: 9500,
            type: '股票',
          },
        ]}
        dossierByCode={
          new Map([
            [
              '2330',
              {
                code: '2330',
                name: '台積電',
                thesis: { summary: 'AI 需求延續' },
                fundamentals: { updatedAt: '2026-04-24T01:00:00.000Z' },
                freshness: { targets: 'fresh', fundamentals: 'fresh' },
              },
            ],
          ])
        }
        thesisWriteEnabled
        onOpenDirectThesisEditor={onOpenDirectThesisEditor}
      />
    )

    fireEvent.click(screen.getByTestId('holding-expanded-detail-2330'))
    expect(screen.getByRole('dialog', { name: '台積電' })).toBeInTheDocument()

    fireEvent.click(screen.getByTestId('holding-drawer-edit-thesis-primary'))

    await waitFor(() =>
      expect(screen.queryByRole('dialog', { name: '台積電' })).not.toBeInTheDocument()
    )
    expect(onOpenDirectThesisEditor).toHaveBeenCalledTimes(1)
    expect(onOpenDirectThesisEditor).toHaveBeenCalledWith({ code: '2330' })
    expect(screen.queryByTestId('holding-thesis-quick-form-2330')).not.toBeInTheDocument()
  })

  it('opens the detail pane and returns focus to the trigger when closed', async () => {
    mockMatchMedia(false)

    render(
      <HoldingsTableHarness
        holdings={[
          {
            code: '2330',
            name: '台積電',
            qty: 10,
            cost: 900,
            price: 950,
            value: 9500,
            type: '股票',
          },
        ]}
        dossierByCode={
          new Map([
            [
              '2330',
              {
                code: '2330',
                name: '台積電',
                thesis: { summary: 'AI 需求延續' },
                fundamentals: { updatedAt: '2026-04-24T01:00:00.000Z' },
                freshness: { targets: 'fresh', fundamentals: 'fresh' },
              },
            ],
          ])
        }
        dailyReport={{
          date: '2026-04-24',
          changes: [{ code: '2330', price: 950, changePct: 1.2 }],
        }}
      />
    )

    const openButton = screen.getByTestId('holding-expanded-detail-2330')
    openButton.focus()
    fireEvent.click(openButton)

    expect(screen.getByRole('dialog', { name: '台積電' })).toBeInTheDocument()

    fireEvent.click(screen.getByTestId('holding-detail-pane-close-top'))

    await waitFor(() =>
      expect(screen.queryByRole('dialog', { name: '台積電' })).not.toBeInTheDocument()
    )
    await waitFor(() => expect(openButton).toHaveFocus())
  })

  it('opens the detail pane from the canonical expanded detail button', async () => {
    mockMatchMedia(false)

    render(
      <HoldingsTableHarness
        holdings={[
          {
            code: '2330',
            name: '台積電',
            qty: 10,
            cost: 900,
            price: 950,
            value: 9500,
            type: '股票',
          },
        ]}
        dossierByCode={
          new Map([
            [
              '2330',
              {
                code: '2330',
                name: '台積電',
                thesis: { summary: 'AI 需求延續' },
                fundamentals: { updatedAt: '2026-04-24T01:00:00.000Z' },
                freshness: { targets: 'fresh', fundamentals: 'fresh' },
              },
            ],
          ])
        }
      />
    )

    fireEvent.click(screen.getByTestId('holding-expanded-detail-2330'))

    expect(screen.getByRole('dialog', { name: '台積電' })).toBeInTheDocument()
  })

  it('does not collapse the expanded holding when a nested action receives keyboard input', () => {
    mockMatchMedia(false)

    render(
      <HoldingsTableHarness
        holdings={[
          {
            code: '2330',
            name: '台積電',
            qty: 10,
            cost: 900,
            price: 950,
            value: 9500,
            type: '股票',
          },
        ]}
        dossierByCode={
          new Map([
            [
              '2330',
              {
                code: '2330',
                name: '台積電',
                thesis: { summary: 'AI 需求延續' },
                fundamentals: { updatedAt: '2026-04-24T01:00:00.000Z' },
                freshness: { targets: 'fresh', fundamentals: 'fresh' },
              },
            ],
          ])
        }
      />
    )

    fireEvent.keyDown(screen.getByTestId('holding-expanded-detail-2330'), { key: 'Enter' })

    expect(screen.getByTestId('holding-row-2330')).toHaveAttribute('aria-expanded', 'true')
  })

  it('closes the detail pane on Escape', async () => {
    mockMatchMedia(false)

    render(
      <HoldingsTableHarness
        holdings={[
          {
            code: '2330',
            name: '台積電',
            qty: 10,
            cost: 900,
            price: 950,
            value: 9500,
            type: '股票',
          },
        ]}
        dossierByCode={
          new Map([
            [
              '2330',
              {
                code: '2330',
                name: '台積電',
                thesis: { summary: 'AI 需求延續' },
                fundamentals: { updatedAt: '2026-04-24T01:00:00.000Z' },
                freshness: { targets: 'fresh', fundamentals: 'fresh' },
              },
            ],
          ])
        }
      />
    )

    fireEvent.click(screen.getByTestId('holding-expanded-detail-2330'))
    expect(screen.getByRole('dialog', { name: '台積電' })).toBeInTheDocument()

    fireEvent.keyDown(document, { key: 'Escape' })

    await waitFor(() =>
      expect(screen.queryByRole('dialog', { name: '台積電' })).not.toBeInTheDocument()
    )
  })

  describe('holding-acc-inner ghost-padding (2026-06-10 expand/collapse layout fix)', () => {
    // Bug: when an expanded row is collapsed, the previous structure left
    // ~36 px of vertical padding visible between rows because the padding
    // lived on the same DOM node as `overflow: hidden`. `overflow: hidden`
    // clips child content but NOT the element's own padding box, so the
    // grid-template-rows 0fr → 1fr animation could not fully erase the
    // expanded subtree's vertical footprint.
    //
    // Fix: wrap the padded subtree in a child `<div class="holding-acc-
    // padding">` so the padding now lives INSIDE the overflow:hidden
    // container's content box and is correctly clipped to zero when
    // collapsed. These tests lock the new DOM structure so a future
    // refactor cannot silently re-merge the layers and reintroduce the
    // ghost padding.
    const stockFixture = {
      code: '2330',
      name: '台積電',
      qty: 10,
      cost: 990,
      price: 1015,
      value: 10_150,
      type: '股票',
      industry: '半導體',
      priceHistory: [
        { date: '2026-05-12', close: 990 },
        { date: '2026-05-13', close: 998 },
        { date: '2026-05-14', close: 1006 },
        { date: '2026-05-15', close: 1010 },
        { date: '2026-05-18', close: 1015 },
      ],
    }

    it('renders the new `.holding-acc-padding` wrapper inside `.holding-acc-inner`', () => {
      render(<HoldingsTableHarness holdings={[stockFixture]} dossierByCode={new Map()} />)

      // `.holding-acc` is a sibling of the row inside the row's outer
      // wrapper, so look for it from the row's parent.
      const row = screen.getByTestId('holding-row-2330')
      const rowWrapper = row.parentElement
      const acc = rowWrapper.querySelector('.holding-acc')
      expect(acc).not.toBeNull()
      const inner = acc.querySelector('.holding-acc-inner')
      expect(inner).not.toBeNull()
      // The padded wrapper must be a child of the overflow:hidden inner.
      const padded = inner.querySelector('.holding-acc-padding')
      expect(padded).not.toBeNull()
      // And the padding wrapper must NOT itself be the overflow:hidden
      // container — otherwise its own padding box leaks again.
      expect(padded.classList.contains('holding-acc-inner')).toBe(false)
    })

    it('.holding-acc-inner carries no inline padding (padding lives on the inner wrapper now)', () => {
      render(<HoldingsTableHarness holdings={[stockFixture]} dossierByCode={new Map()} />)

      const row = screen.getByTestId('holding-row-2330')
      const rowWrapper = row.parentElement
      const inner = rowWrapper.querySelector('.holding-acc-inner')
      expect(inner).not.toBeNull()
      // No padding on the overflow:hidden node — that was the bug.
      const styleAttr = inner.getAttribute('style') || ''
      expect(styleAttr).not.toMatch(/padding/i)
    })
  })

  describe('row meta line thousand-separator (2026-06-10 inline UI repair)', () => {
    // Bug: `holding.cost` / `holding.price` were interpolated raw into the
    // meta line, so a stock priced at 21,400 rendered "21400" while `qty`
    // (already `.toLocaleString('zh-TW')`'d) showed "1,000". The visual
    // drift between the columns was the original tell.
    //
    // Per the 2026-06-10 user directive "順帶一提ui有bug，不要盲目複製貼上，
    // 要維修" — discovered while verifying the holding-acc fix, repaired
    // inline in the same sweep.
    it('formats cost + price + qty with zh-TW thousand separator', () => {
      render(
        <HoldingsTableHarness
          holdings={[
            {
              code: '3017',
              name: '奇鋐',
              qty: 1_000,
              cost: 1_400,
              price: 21_400,
              value: 21_400_000,
              type: '股票',
              priceHistory: [
                { date: '2026-05-12', close: 20000 },
                { date: '2026-05-13', close: 20500 },
                { date: '2026-05-14', close: 21000 },
                { date: '2026-05-15', close: 21200 },
                { date: '2026-05-18', close: 21400 },
              ],
            },
          ]}
          dossierByCode={new Map()}
        />
      )
      const row = screen.getByTestId('holding-row-3017')
      const text = row.textContent || ''
      expect(text).toContain('1,000 股')
      expect(text).toContain('成本 1,400')
      expect(text).toContain('現價 21,400')
      // The unformatted strings must NOT appear — regression guard.
      expect(text).not.toContain('成本 1400 ')
      expect(text).not.toContain('現價 21400')
    })

    it('handles fractional prices up to 2 decimals (e.g. 1,276.67)', () => {
      render(
        <HoldingsTableHarness
          holdings={[
            {
              code: '3491',
              name: '昇達科',
              qty: 3,
              cost: 1_276.67,
              price: 1_810,
              value: 5_430,
              type: '股票',
              priceHistory: [
                { date: '2026-05-12', close: 1700 },
                { date: '2026-05-13', close: 1750 },
                { date: '2026-05-14', close: 1780 },
                { date: '2026-05-15', close: 1800 },
                { date: '2026-05-18', close: 1810 },
              ],
            },
          ]}
          dossierByCode={new Map()}
        />
      )
      const row = screen.getByTestId('holding-row-3491')
      expect(row.textContent || '').toContain('成本 1,276.67')
      expect(row.textContent || '').toContain('現價 1,810')
    })
  })

  describe('B-3 market value weight with unquoted holdings', () => {
    it('shows — for unquoted holdings (even with stored price > 0) and notes 只算有報價的 for quoted holdings summing to 100%', () => {
      mockMatchMedia(false)
      // 20 holdings × 100,000 each; 3 unquoted (stored price still > 0), 17 quoted (total = 1,700,000)
      const twenty = Array.from({ length: 20 }, (_, index) => {
        const current = index < 17
        return {
          code: String(2001 + index),
          name: `股${index + 1}`,
          qty: 1000,
          cost: 90,
          price: 100,
          value: 100000,
          dayQuote: {
            day: '2026-12-24',
            current,
            price: current ? 100 : null,
            change: current ? 1 : null,
          },
        }
      })

      render(
        <HoldingsTableHarness
          holdings={twenty}
          portfolioTotalValue={1_700_000}
          dossierByCode={new Map()}
        />
      )

      // Expand a quoted holding (2001)
      const quotedExpanded = screen.getByTestId('holding-editorial-expanded-2001')
      expect(quotedExpanded.querySelector('.holdings-canonical-market-weight')?.textContent).toBe(
        '5.9%'
      )
      expect(quotedExpanded.textContent).toContain('只算有報價的')

      // Expand an unquoted holding (2018)
      fireEvent.click(screen.getByTestId('holding-row-2018'))
      const unquotedExpanded = screen.getByTestId('holding-editorial-expanded-2018')
      expect(unquotedExpanded.querySelector('.holdings-canonical-market-weight')?.textContent).toBe(
        '—'
      )
      expect(unquotedExpanded.textContent).not.toContain('只算有報價的')

      // Exact weights across the 17 quoted rows sum to 100%
      const sumQuoted = twenty
        .filter((item) => item.dayQuote.current)
        .reduce((sum, item) => sum + ((item.qty * item.dayQuote.price) / 1_700_000) * 100, 0)
      expect(sumQuoted).toBeCloseTo(100, 6)
    })

    it('shows — instead of 209.6% when the largest of 3 holdings has no day quote', () => {
      mockMatchMedia(false)
      const three = [
        {
          code: '2330',
          name: '甲',
          qty: 1000,
          cost: 150,
          price: 200,
          value: 200000,
          dayQuote: { day: '2026-12-24', current: false, price: null, change: null },
        },
        {
          code: '2317',
          name: '乙',
          qty: 1000,
          cost: 40,
          price: 47.7,
          value: 47700,
          dayQuote: { day: '2026-12-24', current: true, price: 47.7, change: 0.7 },
        },
        {
          code: '2454',
          name: '丙',
          qty: 100,
          cost: 400,
          price: 477,
          value: 47700,
          dayQuote: { day: '2026-12-24', current: true, price: 477, change: 7 },
        },
      ]

      render(
        <HoldingsTableHarness
          holdings={three}
          portfolioTotalValue={95_400}
          dossierByCode={new Map()}
        />
      )

      fireEvent.click(screen.getByTestId('holding-row-2330'))
      const unquotedExpanded = screen.getByTestId('holding-editorial-expanded-2330')
      expect(unquotedExpanded.querySelector('.holdings-canonical-market-weight')?.textContent).toBe(
        '—'
      )
      expect(unquotedExpanded.textContent).not.toContain('209.6')

      // 2317 sorts first by code and is expanded by default
      const quotedExpanded = screen.getByTestId('holding-editorial-expanded-2317')
      expect(quotedExpanded.querySelector('.holdings-canonical-market-weight')?.textContent).toBe(
        '50.0%'
      )
      expect(quotedExpanded.textContent).toContain('只算有報價的')
    })

    it('omits 只算有報價的 when every holding has a day quote', () => {
      mockMatchMedia(false)
      render(
        <HoldingsTableHarness
          holdings={[
            {
              code: '2330',
              name: '甲',
              qty: 1000,
              cost: 500,
              price: 960,
              value: 960000,
              dayQuote: { day: '2026-12-24', current: true, price: 960, change: 4 },
            },
          ]}
          portfolioTotalValue={960_000}
          dossierByCode={new Map()}
        />
      )
      const expanded = screen.getByTestId('holding-editorial-expanded-2330')
      expect(expanded.querySelector('.holdings-canonical-market-weight')?.textContent).toBe(
        '100.0%'
      )
      expect(expanded.textContent).not.toContain('只算有報價的')
    })

    it('keeps showing the stale price and date for an unquoted row while weight stays —', () => {
      mockMatchMedia(false)
      render(
        <HoldingsTableHarness
          holdings={[
            {
              code: '2317',
              name: '乙',
              qty: 100,
              cost: 80,
              price: 150,
              asOf: '2026-12-18',
              value: 15000,
              dayQuote: { day: '2026-12-23', current: false, price: null, change: null },
            },
            {
              code: '2330',
              name: '甲',
              qty: 100,
              cost: 80,
              price: 100,
              asOf: '2026-12-23',
              value: 10000,
              dayQuote: { day: '2026-12-23', current: true, price: 100, change: 5 },
            },
          ]}
          portfolioTotalValue={10_000}
          dossierByCode={new Map()}
        />
      )
      const row = screen.getByTestId('holding-row-2317')
      expect(row.textContent || '').toContain('現價 150')
      expect(row.textContent || '').toContain('12/18')
      const expanded = screen.getByTestId('holding-editorial-expanded-2317')
      expect(expanded.querySelector('.holdings-canonical-market-weight')?.textContent).toBe('—')
      expect(expanded.textContent || '').toContain('12/18')
    })
  })
})
