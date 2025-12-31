// @vitest-environment jsdom

import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { cleanup, render } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ChipHoldingRow } from '../../src/components/chips/ChipHoldingRow.jsx'
import { __resetBodyLockForTests } from '../../src/components/common/AppOverlay.jsx'
import { DailyRitualStateToggle } from '../../src/components/reports/DailyRitualStateToggle.jsx'
import HoldingDetailPane from '../../src/components/holdings/HoldingDetailPane.jsx'
import { HoldingsGlanceViews } from '../../src/components/holdings/HoldingsGlanceViews.jsx'
import { HoldingsPanel } from '../../src/components/holdings/HoldingsPanel.jsx'
import { LogPanel } from '../../src/components/log/LogPanel.jsx'
import { CanonicalNewsSurface } from '../../src/components/news/CanonicalNewsSurface.jsx'
import { SourceCompletenessBadge } from '../../src/components/reports/SourceCompletenessBadge.jsx'
import { StockBreakdownSection } from '../../src/components/reports/StockBreakdownSection.jsx'
import TradeWizard from '../../src/components/trade/TradeWizard.jsx'
import TradeWizardStep1Upload from '../../src/components/trade/TradeWizardStep1Upload.jsx'
import TradeWizardStep2Parse from '../../src/components/trade/TradeWizardStep2Parse.jsx'

const INDEX_CSS = readFileSync(resolve(process.cwd(), 'src/index.css'), 'utf8')
const VIEWPORTS = [320, 375]
const VIEWPORT_HEIGHT = 800
const INTERACTIVE_SELECTOR = [
  'a[href]',
  'button',
  "input:not([type='hidden'])",
  'select',
  'textarea',
  'summary',
  "[role='button']",
  "[role='link']",
  "[role='tab']",
  "[tabindex]:not([tabindex='-1'])",
].join(',')
const originalFetch = globalThis.fetch
const originalMatchMedia = window.matchMedia
const originalInnerWidth = window.innerWidth
const originalInnerHeight = window.innerHeight
let projectedStyle = null

function mediaQueryMatches(query, width, height = VIEWPORT_HEIGHT) {
  return String(query)
    .split(',')
    .some((alternative) => {
      const branch = alternative.trim().toLowerCase()
      if (!branch || branch.includes('prefers-reduced-motion')) return false

      const maxWidths = [...branch.matchAll(/max-width\s*:\s*(\d+(?:\.\d+)?)px/gu)]
      const minWidths = [...branch.matchAll(/min-width\s*:\s*(\d+(?:\.\d+)?)px/gu)]
      const maxHeights = [...branch.matchAll(/max-height\s*:\s*(\d+(?:\.\d+)?)px/gu)]
      const minHeights = [...branch.matchAll(/min-height\s*:\s*(\d+(?:\.\d+)?)px/gu)]

      return (
        maxWidths.every((match) => width <= Number(match[1])) &&
        minWidths.every((match) => width >= Number(match[1])) &&
        maxHeights.every((match) => height <= Number(match[1])) &&
        minHeights.every((match) => height >= Number(match[1])) &&
        (!branch.includes('hover: hover') || false) &&
        (!branch.includes('hover: none') || true) &&
        (!branch.includes('pointer: fine') || false) &&
        (!branch.includes('pointer: coarse') || true)
      )
    })
}

function flattenApplicableRules(ruleList, width) {
  const css = []
  for (const rule of Array.from(ruleList || [])) {
    if (rule.type === 1) {
      css.push(rule.cssText)
      continue
    }
    if (rule.type === 4) {
      if (mediaQueryMatches(rule.media?.mediaText || rule.conditionText, width)) {
        css.push(flattenApplicableRules(rule.cssRules, width))
      }
      continue
    }
    if (rule.cssRules) css.push(flattenApplicableRules(rule.cssRules, width))
  }
  return css.join('\n')
}

function installComputedCss(width) {
  Object.defineProperty(window, 'innerWidth', {
    configurable: true,
    writable: true,
    value: width,
  })
  Object.defineProperty(window, 'innerHeight', {
    configurable: true,
    writable: true,
    value: VIEWPORT_HEIGHT,
  })
  Object.defineProperty(window, 'matchMedia', {
    configurable: true,
    writable: true,
    value: vi.fn((query) => ({
      matches: mediaQueryMatches(query, width),
      media: query,
      onchange: null,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      addListener: vi.fn(),
      removeListener: vi.fn(),
      dispatchEvent: vi.fn(),
    })),
  })

  const parserStyle = document.createElement('style')
  parserStyle.textContent = INDEX_CSS
  document.head.append(parserStyle)
  const applicableCss = flattenApplicableRules(parserStyle.sheet?.cssRules, width)
  parserStyle.remove()

  projectedStyle = document.createElement('style')
  projectedStyle.dataset.testid = 'a11y-computed-css'
  projectedStyle.textContent = applicableCss
  document.head.append(projectedStyle)
}

function queryComputed(selector, expectedCount) {
  const nodes = Array.from(document.querySelectorAll(selector))
  expect(nodes, `selector count: ${selector}`).toHaveLength(expectedCount)
  return nodes.map((node) => window.getComputedStyle(node))
}

function expectPxAtLeast(styles, property, minimum) {
  for (const style of styles) {
    expect
      .soft(Number.parseFloat(style[property]), `${property}: ${style[property]}`)
      .toBeGreaterThanOrEqual(minimum)
  }
}

function describeInteractiveNode(node) {
  const testId = node.getAttribute('data-testid')
  if (testId) return `[data-testid="${testId}"]`
  if (node.id) return `#${node.id}`
  const classes = Array.from(node.classList)
  return `${node.tagName.toLowerCase()}${classes.map((className) => `.${className}`).join('')}`
}

function expectAllInteractiveMinimumSizes(root, label) {
  expect(root, `${label}: consumer root`).not.toBeNull()
  const nodes = [
    ...(root.matches(INTERACTIVE_SELECTOR) ? [root] : []),
    ...Array.from(root.querySelectorAll(INTERACTIVE_SELECTOR)),
  ].filter((node) => {
    const style = window.getComputedStyle(node)
    return style.display !== 'none' && style.visibility !== 'hidden'
  })

  expect(nodes.length, `${label}: interactive consumer count`).toBeGreaterThan(0)
  for (const node of nodes) {
    const style = window.getComputedStyle(node)
    for (const property of ['minWidth', 'minHeight']) {
      expect
        .soft(
          Number.parseFloat(style[property]) || 0,
          `${label} ${describeInteractiveNode(node)} computed ${property}: ${style[property]}`
        )
        .toBeGreaterThanOrEqual(44)
    }
  }
}

function clearRender() {
  cleanup()
  __resetBodyLockForTests()
}

const dangerHolding = {
  code: '2330',
  name: '台積電',
  industry: '半導體',
  type: '股票',
  qty: 100,
  cost: 100,
  price: 80,
  value: 8000,
}

const championHolding = {
  code: '2454',
  name: '聯發科',
  industry: '半導體',
  type: '股票',
  qty: 100,
  cost: 100,
  price: 120,
  value: 12000,
}

const drawerDetail = {
  code: '2330',
  displayName: '台積電',
  industry: '半導體',
  status: { tone: 'on_track', label: '進度中' },
  pillarStatus: 'on_track',
  thesis: { text: '主線仍在', pillars: [] },
  position: { qty: 100, cost: 100, price: 80 },
  valuation: { currentPrice: 80 },
  freshness: { statuses: {} },
  recentDailyMentions: [],
  institutionalFlow: null,
}

const newsEvent = {
  id: 'a11y-news-2330',
  dayOffset: 0,
  stockCodes: ['2330'],
  industry: '半導體',
  title: '台積電先進製程需求穩健',
  source: '測試來源',
  time: '13:42',
  raw: {
    id: 'a11y-news-2330',
    title: '台積電先進製程需求穩健',
    industry: '半導體',
  },
}

const parsedTrade = {
  id: 'a11y-trade-2330',
  date: '2026/07/26',
  code: '2330',
  name: '台積電',
  action: '買進',
  qty: 100,
  price: 950,
  confidence: 90,
}

const breakdownReport = {
  id: 'a11y-breakdown-report',
  analysisStatus: 'succeeded',
  aiInsight: '個股判定完成。',
  finmindDataCount: 1,
  stockSignalMeta: {
    contractEnabled: true,
    targetCount: 1,
    validCount: 1,
  },
  stockBreakdownRows: [
    {
      code: '2330',
      name: '台積電',
      signal: '順風 · 加碼有理',
      rowKind: 'ai',
      isAnomaly: true,
      todayPct: 3.2,
      weight: 0.28,
      verdict: '順風',
    },
  ],
}

const logTrade = {
  id: 'a11y-log-2330',
  action: 'BUY',
  code: '2330',
  name: '台積電',
  qty: 100,
  price: 950,
  amount: 95000,
  date: '2026/07/26',
  time: '09:12',
  source: 'manual',
  memo: '觸控目標 fixture',
}

beforeEach(() => {
  window.localStorage.clear()
  window.sessionStorage.clear()
  globalThis.fetch = vi.fn(() => new Promise(() => {}))
})

afterEach(() => {
  clearRender()
  projectedStyle?.remove()
  projectedStyle = null
  globalThis.fetch = originalFetch
  Object.defineProperty(window, 'matchMedia', {
    configurable: true,
    writable: true,
    value: originalMatchMedia,
  })
  Object.defineProperty(window, 'innerWidth', {
    configurable: true,
    writable: true,
    value: originalInnerWidth,
  })
  Object.defineProperty(window, 'innerHeight', {
    configurable: true,
    writable: true,
    value: originalInnerHeight,
  })
  vi.restoreAllMocks()
})

describe('Batch 17 · mobile a11y CSS uses live consumers and computed cascade', () => {
  it.each(VIEWPORTS)('holdings tap targets compute to at least 44px at %ipx', (width) => {
    installComputedCss(width)

    render(
      <HoldingsPanel holdings={[dangerHolding]} glanceViewMode="spectrum" metricMode="cumulative">
        <div />
      </HoldingsPanel>
    )
    expectPxAtLeast(queryComputed('.holdings-glance-segment-button', 5), 'minHeight', 44)
    clearRender()

    render(
      <HoldingsGlanceViews
        viewMode="spectrum"
        holdings={[dangerHolding, championHolding]}
        portfolioTotalValue={20000}
      />
    )
    expectPxAtLeast(queryComputed('.holdings-glance-spectrum-item', 2), 'minWidth', 44)
    clearRender()

    render(
      <HoldingsGlanceViews
        viewMode="agate"
        holdings={[dangerHolding, championHolding]}
        portfolioTotalValue={20000}
      />
    )
    expectPxAtLeast(queryComputed('.holdings-glance-agate-row', 2), 'minHeight', 44)
  })

  it.each(VIEWPORTS)('holdings data labels compute to legible sizes at %ipx', (width) => {
    installComputedCss(width)

    render(
      <HoldingsGlanceViews
        viewMode="spectrum"
        holdings={[dangerHolding, championHolding]}
        portfolioTotalValue={20000}
      />
    )
    expectPxAtLeast(queryComputed('.holdings-glance-danger-chip', 1), 'fontSize', 12)
    expectPxAtLeast(queryComputed('.holdings-glance-spectrum-balance', 1), 'fontSize', 10)
    expectPxAtLeast(queryComputed('.holdings-glance-spectrum-up', 1), 'fontSize', 10)
    expectPxAtLeast(queryComputed('.holdings-glance-spectrum-down', 1), 'fontSize', 10)
    clearRender()

    render(
      <HoldingsGlanceViews
        viewMode="agate"
        holdings={[dangerHolding, championHolding]}
        portfolioTotalValue={20000}
      />
    )
    expectPxAtLeast(queryComputed('.holdings-glance-agate-head .caps', 10), 'fontSize', 10)
    expectPxAtLeast(queryComputed('.holdings-glance-danger-chip', 1), 'fontSize', 12)
  })

  it.each(VIEWPORTS)('news scope target is 44px and ui-btn cascade stays 44px at %ipx', (width) => {
    window.sessionStorage.setItem('info-cta-banner-dismissed', '1')
    installComputedCss(width)
    render(
      <CanonicalNewsSurface
        informationView="stream"
        onInformationViewChange={() => {}}
        timelineLane="all"
        setTimelineLane={() => {}}
        filteredEvents={[newsEvent]}
        newsEvents={[newsEvent]}
        holdingCodes={[{ code: '2330', industry: '半導體' }]}
        activeHoldingCode="2330"
        activeIndustry="半導體"
        onClearIndustryScope={() => {}}
      />
    )

    const clearStyles = queryComputed('.news-canonical-scope-clear', 1)
    expectPxAtLeast(clearStyles, 'minWidth', 44)
    expectPxAtLeast(clearStyles, 'minHeight', 44)

    const helpStyles = queryComputed('.info-cta-help', 1)
    expectPxAtLeast(helpStyles, 'minWidth', 44)
    expectPxAtLeast(helpStyles, 'minHeight', 44)
  })

  it.each(VIEWPORTS)(
    'drawer drag target is 44px and mobile close override stays effective at %ipx',
    (width) => {
      installComputedCss(width)
      render(<HoldingDetailPane open detail={drawerDetail} onClose={() => {}} />)

      const dragStyles = queryComputed('.holding-drawer-drag-handle', 1)
      expectPxAtLeast(dragStyles, 'width', 44)
      expectPxAtLeast(dragStyles, 'height', 44)

      const closeStyles = queryComputed('.holding-drawer-canonical-close', 1)
      expectPxAtLeast(closeStyles, 'minWidth', 44)
      expectPxAtLeast(closeStyles, 'minHeight', 44)

      const chartLinkStyles = queryComputed('.holding-drawer-technical-chart-link', 1)
      expectPxAtLeast(chartLinkStyles, 'minWidth', 44)
      expectPxAtLeast(chartLinkStyles, 'minHeight', 44)
    }
  )

  it.each(VIEWPORTS)(
    'trade targets compute to 44px without depending on parse inline cascade at %ipx',
    (width) => {
      installComputedCss(width)
      render(<TradeWizard toSlashDate={() => '2026/07/26'} />)
      const stepStyles = queryComputed('.trade-step-chip', 4)
      expectPxAtLeast(stepStyles, 'minHeight', 44)
      clearRender()

      render(
        <TradeWizardStep1Upload
          onParseText={() => {}}
          onParseFile={() => {}}
          onManualTrade={() => {}}
          onDemoNext={() => {}}
          parsing={false}
          defaultTradeDate="2026/07/26"
        />
      )
      expectPxAtLeast(
        queryComputed('.trade-functional-panel input:not(.trade-hidden-input)', 5),
        'minHeight',
        44
      )
      expectPxAtLeast(queryComputed('.trade-functional-panel button', 3), 'minHeight', 44)
      clearRender()

      render(
        <TradeWizardStep2Parse
          trades={[parsedTrade]}
          onChangeTrade={() => {}}
          onNext={() => {}}
          onBack={() => {}}
        />
      )
      expectPxAtLeast(queryComputed('.trade-parse-date input', 1), 'minHeight', 44)
      for (const input of document.querySelectorAll('.trade-parse-number input')) {
        input.removeAttribute('style')
      }
      expectPxAtLeast(queryComputed('.trade-parse-number input', 2), 'minHeight', 44)
      expectPxAtLeast(queryComputed('.trade-parse-action select', 1), 'minHeight', 44)
    }
  )

  it.each(VIEWPORTS)(
    'enumerates every interactive consumer in previously missed dense-control groups at %ipx',
    (width) => {
      installComputedCss(width)

      render(<HoldingDetailPane open detail={drawerDetail} onClose={() => {}} />)
      expectAllInteractiveMinimumSizes(
        document.querySelector('.holding-drawer-technical-chart-row'),
        'drawer technical-chart row'
      )
      clearRender()

      render(<StockBreakdownSection holdings={[]} dailyReport={breakdownReport} />)
      expectAllInteractiveMinimumSizes(
        document.querySelector('.stock-breakdown-filter-row'),
        'daily stock-breakdown filters'
      )
      clearRender()

      render(<DailyRitualStateToggle currentState="waiting" onSelect={() => {}} enabled={true} />)
      expectAllInteractiveMinimumSizes(
        document.querySelector('.daily-ritual-state-toggle'),
        'daily ritual state toggle'
      )
      clearRender()

      render(<LogPanel tradeLog={[logTrade]} portfolioId="" />)
      expectAllInteractiveMinimumSizes(
        document.querySelector('.trade-log-tabs'),
        'trade log action tabs'
      )
    }
  )

  it.each(VIEWPORTS)('provenance labels compute to at least 10px at %ipx', (width) => {
    installComputedCss(width)
    render(
      <SourceCompletenessBadge
        tier="full"
        fundamentalsAvailable
        newsAvailable
        finmindAvailable="partial"
        aiInsightAvailable
      />
    )
    expectPxAtLeast(queryComputed('.source-completeness-dot.is-partial', 1), 'fontSize', 10)
    clearRender()

    render(
      <ChipHoldingRow
        h={{ code: '2330', name: '台積電' }}
        c={{ inst: 1000, big: 1.2, margin: -0.8, verdict: '偏多' }}
        maxes={{ inst: 1000, big: 2, margin: 2 }}
        verdictTone="cta"
        isMobile
        isFallback
      />
    )
    const hintStyles = queryComputed('.chip-holding-fallback-hint', 1)
    expectPxAtLeast(hintStyles, 'fontSize', 10)
    const hint = document.querySelector('.chip-holding-fallback-hint')
    expect(hint).toHaveAttribute('title', '推估結果，僅供參考')
    expect(hint).toHaveAttribute('aria-label', '推估結果，僅供參考')
  })
})
