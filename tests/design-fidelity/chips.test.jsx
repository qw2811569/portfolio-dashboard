import { completeResponse } from '../fixtures/chips-complete-day.js'
// @vitest-environment jsdom

/**
 * Chips 籌碼 v2.1 視覺契約 lock tests.
 *
 * Authority:
 *   docs/design-handoff/2026-06-09設計交接檔/project/v2/CHIPS-PAGE-DESIGN-LOCK.md
 *   🜕 .tmp/chips-design-v2/untitled/project/v2/chips.jsx —— 此路徑未進版控且已不存在。
 *   tracked bundle 的 docs/design-handoff/2026-06-09設計交接檔/project/v2/chips.jsx
 *   是**另一版**（CHIPS LOCK 記的是 399 行，tracked 為 511 行），不可當同一份；
 *   本測試的契約以同目錄的 *-DESIGN-LOCK.md 為準。
 *
 * Covers §「契約 1-7」. The 4 production screenshots the user sent on
 * 2026-06-11 drive the assertions — every visual element shown there is
 * locked here so a future regression flips CI red.
 *
 * B13b A-minus lock (2026-07-26):
 *   The base-content lock anchor is enforced by
 *   scripts/check-chips-lock-anchor.mjs. The B13b UI surface predicate and
 *   deadline below are enforced by scripts/check-fidelity-skips.mjs.
 *   Tier 1/2/3/4 assertions are active in the B13b UI implementation.
 */

import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { render, screen, within, waitFor } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ChipsPanel } from '../../src/components/chips/ChipsPanel.jsx'
import { ChipFlowSpine } from '../../src/components/chips/ChipFlowSpine.jsx'
import { ChipMiniCols } from '../../src/components/chips/ChipMiniCols.jsx'
import { ChipDivergeChart } from '../../src/components/chips/ChipDivergeChart.jsx'
import { ChipMetricCell } from '../../src/components/chips/ChipMetricCell.jsx'
import { ChipRadarCard } from '../../src/components/chips/ChipRadarCard.jsx'
import { ChipFocusCard } from '../../src/components/chips/ChipFocusCard.jsx'
import { ChipHoldingRow } from '../../src/components/chips/ChipHoldingRow.jsx'
import { CHIP_FLOW, CHIP_RADAR, CHIP_WEEKLY_VERDICT } from '../fixtures/chips/chipsMockData.js'
import { CHIP_FOCUS, CHIP_HOLDINGS } from '../fixtures/chips/chipsDemoFixtures.js'

const ALL_STOCK_CODES = Object.keys(CHIP_HOLDINGS)
const DEMO_DATA = {
  flow: CHIP_FLOW,
  weeklyVerdict: CHIP_WEEKLY_VERDICT,
  radarCards: CHIP_RADAR,
  focusCards: CHIP_FOCUS,
  holdingsByCode: CHIP_HOLDINGS,
}

// WP3 R2 lifted chips typography/chrome from inline style to CSS classes in
// src/index.css. jsdom's getComputedStyle does not resolve external-stylesheet
// rules, so the LOCK can no longer read `element.style.X`. Instead we read the
// CSS source and assert the rule body carries the exact values — keeping the
// fidelity guarantee at the values' new home (a className-presence-only check
// would let the values silently drift).
// vitest runs with cwd = project root, so src/index.css resolves from there.
const INDEX_CSS = readFileSync(resolve(process.cwd(), 'src/index.css'), 'utf8')
/** Extract the `{ ... }` body of the first CSS rule whose selector matches. */
function cssRuleBody(selector) {
  const idx = INDEX_CSS.indexOf(selector)
  if (idx === -1) return ''
  const open = INDEX_CSS.indexOf('{', idx)
  const close = INDEX_CSS.indexOf('}', open)
  if (open === -1 || close === -1) return ''
  return INDEX_CSS.slice(open + 1, close)
}

function makeHoldings(extra = []) {
  return [
    ...ALL_STOCK_CODES.map((code) => ({ code, name: `Stock ${code}`, kind: 'stock' })),
    ...extra,
  ]
}

function renderWithQuery(ui) {
  const implementation = fetchSpy?.getMockImplementation()
  if (implementation)
    fetchSpy.mockImplementation(async (...args) => {
      const response = await implementation(...args)
      return response
        ? { ...response, json: async () => completeResponse(await response.json()) }
        : response
    })
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  return render(<QueryClientProvider client={client}>{ui}</QueryClientProvider>)
}

function renderDemoChipsPanel() {
  return renderWithQuery(
    <ChipsPanel holdings={makeHoldings()} isDemo={true} demoData={DEMO_DATA} />
  )
}

let fetchSpy
beforeEach(() => {
  // Hang the fetch so panel tests exercise loading/unavailable states unless a
  // test explicitly opts into demo fixtures for visual contracts.
  fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(() => new Promise(() => {}))
})
afterEach(() => {
  fetchSpy?.mockRestore()
  vi.clearAllMocks()
})

// Direct ChipFlowSpine mounts are the explicit design-review surface for the
// verified/demo visual. They do not authorize CHIP_FLOW as a production fallback.
describe('Chips · 契約 1 §1 資金光譜 (verified/demo FlowSpine — single axis)', () => {
  it('renders ONE spine chart with all 8 rows, not 2 separate column lists', () => {
    render(<ChipFlowSpine flow={CHIP_FLOW} />)
    expect(screen.getByTestId('chips-flow-spine')).toBeInTheDocument()
    expect(screen.getByTestId('chips-flow-chart')).toBeInTheDocument()
    expect(screen.getAllByTestId('chips-flow-row')).toHaveLength(CHIP_FLOW.length)
    // 紅線: never split into v1's two flow-col divs.
    expect(document.querySelector('.chips-flow-col')).toBeNull()
  })

  it('sorts rows desc by amt (top = biggest inflow, bottom = biggest outflow)', () => {
    render(<ChipFlowSpine flow={CHIP_FLOW} />)
    const rows = screen.getAllByTestId('chips-flow-row')
    const directions = rows.map((r) => r.getAttribute('data-flow-direction'))
    // First row must be 'in' (biggest amt is +86 散熱) and last 'out' (-47 金融).
    expect(directions[0]).toBe('in')
    expect(directions[directions.length - 1]).toBe('out')
  })

  it('outflow bars use the 135° hatched OUT_STRIPE pattern, NOT solid grey', () => {
    render(<ChipFlowSpine flow={CHIP_FLOW} />)
    const outBars = document.querySelectorAll('[data-flow-bar-direction="out"]')
    expect(outBars.length).toBeGreaterThan(0)
    for (const bar of outBars) {
      const bgImage = bar.style.backgroundImage
      // Must use the repeating-linear-gradient stripe pattern.
      expect(bgImage).toMatch(/repeating-linear-gradient\(135deg/i)
      // Background must NOT be a solid color.
      expect(bar.style.background).not.toContain('rgb(60, 60, 60)')
    }
  })

  it('inflow bars use solid var(--cta), no stripe pattern', () => {
    render(<ChipFlowSpine flow={CHIP_FLOW} />)
    const inBars = document.querySelectorAll('[data-flow-bar-direction="in"]')
    expect(inBars.length).toBeGreaterThan(0)
    for (const bar of inBars) {
      expect(bar.style.background).toContain('var(--cta)')
      expect(bar.style.backgroundImage).toBe('none')
    }
  })

  it('every flow bar locks to 18px height (Tufte-density choice matching screenshot)', () => {
    // Qwen R2 dimension 1 gap: bar height was an implementation choice
    // (18px) not asserted anywhere. Lock it now so a future tweak from
    // 18→14 or 18→22 flips CI.
    render(<ChipFlowSpine flow={CHIP_FLOW} />)
    const bars = document.querySelectorAll('[data-flow-bar-direction]')
    expect(bars.length).toBeGreaterThan(0)
    for (const bar of bars) {
      expect(bar.style.height).toBe('18px')
    }
  })

  it('shows the 持倉 orange dot on every held row, only on held rows', () => {
    render(<ChipFlowSpine flow={CHIP_FLOW} />)
    const heldRows = CHIP_FLOW.filter((d) => d.held).length
    const dots = screen.getAllByTestId('chips-flow-holding-dot')
    expect(dots).toHaveLength(heldRows)
  })

  it('header has 3 caps groups in order: ← 資金流出 / 單位 · 億元 / 資金流入 →', () => {
    render(<ChipFlowSpine flow={CHIP_FLOW} />)
    const spine = screen.getByTestId('chips-flow-spine')
    const capsLabels = within(spine)
      .getAllByText(/資金流出|資金流入|單位/)
      .map((n) => n.textContent.trim())
    expect(capsLabels).toEqual(expect.arrayContaining(['← 資金流出', '單位 · 億元', '資金流入 →']))
  })

  it('long TWSE sector labels ellipsize at 375px without weakening the bar-width contract', () => {
    render(
      <div style={{ width: 375 }}>
        <ChipFlowSpine
          flow={[
            { sector: '電腦及週邊設備業', amt: 100, held: true },
            { sector: '電子零組件業', amt: -75, held: false },
          ]}
        />
      </div>
    )

    const label = screen.getByText('電腦及週邊設備業').closest('.flow-label')
    expect(label).not.toBeNull()
    const labelRule = cssRuleBody('.flow-label {')
    expect(labelRule).toMatch(/min-width:\s*0/)
    expect(labelRule).toMatch(/max-width:\s*min\(42vw,\s*12rem\)/)
    expect(labelRule).toMatch(/overflow:\s*hidden/)
    expect(labelRule).toMatch(/text-overflow:\s*ellipsis/)
    expect(labelRule).toMatch(/white-space:\s*nowrap/)
    const labelTextRule = cssRuleBody('.flow-label > span:last-child {')
    expect(labelTextRule).toMatch(/min-width:\s*0/)
    expect(labelTextRule).toMatch(/overflow:\s*hidden/)
    expect(labelTextRule).toMatch(/text-overflow:\s*ellipsis/)
    expect(labelTextRule).toMatch(/white-space:\s*nowrap/)

    const bars = document.querySelectorAll('[data-flow-bar-direction]')
    expect(bars).toHaveLength(2)
    for (const bar of bars) {
      expect(Number.parseFloat(bar.style.width)).toBeGreaterThanOrEqual(60)
    }
  })
})

describe('Chips · 契約 2 §1 provenance-gated held-sector stat', () => {
  describe('B13b A-minus production tiers', () => {
    // @fidelity-contract b13b-tier3-zero-verified
    it('tier 3 · zero verified rows removes every directional/mock shell', async () => {
      fetchSpy.mockResolvedValue({
        ok: true,
        status: 200,
        json: async () => ({
          date: '2026-07-25',
          holdings: [],
          sectorFlow: null,
          focusSeries: { cards: [], asOf: '2026-07-25' },
          provenance: {
            status: 'unavailable',
            portfolioId: 'b13b-tier3',
            resolvedTradingDay: null,
            version: 'b13b-lock-tier3',
            coverage: { requested: 1, resolved: 0, unavailable: 1 },
          },
          meta: {
            storage: { degraded: false },
            sections: {
              sectorFlow: {
                tier: 3,
                reason: 'no-verified-sector-history',
                historyStatus: 'zero-history',
              },
            },
          },
        }),
        text: async () => '',
      })

      renderWithQuery(<ChipsPanel holdings={makeHoldings()} portfolioId="b13b-tier3" />)

      const unavailable = await screen.findByTestId('chips-flow-unavailable')
      expect(unavailable).toHaveAttribute('role', 'status')
      await waitFor(() => expect(unavailable).toHaveTextContent('市場級資金流暫無可驗證資料。'))
      expect(screen.queryByTestId('chips-flow-spine')).toBeNull()
      expect(screen.queryByText('← 資金流出')).toBeNull()
      expect(screen.queryByText('單位 · 億元')).toBeNull()
      expect(screen.queryByText('資金流入 →')).toBeNull()
      expect(document.querySelectorAll('[data-flow-amt]')).toHaveLength(0)

      const pageText = document.body.textContent || ''
      expect(pageText).not.toMatch(/[+−-]?\d+(?:\.\d+)?\s*億/)
      expect(pageText).not.toMatch(/4\s*\/\s*4/)
      expect(pageText).not.toMatch(/—\s*\/\s*—/)
      expect(pageText).not.toContain('示意資料')
      expect(document.querySelector('.daily-ritual-section-lead')?.textContent || '').not.toMatch(
        /接通前|接通後|自動補正|自動補上/
      )
      for (const row of CHIP_FLOW) {
        expect(pageText).not.toContain(row.sector)
      }

      expect(screen.queryByTestId('chips-flow-source-mock')).toBeNull()
      expect(screen.queryByTestId('chips-ink-hero-source-mock')).toBeNull()
      const hero = screen.getByTestId('chips-ink-hero')
      expect(hero).toHaveTextContent('近 5 個交易日資金流暫無可驗證資料。')
      expect(hero).toHaveTextContent('目前沒有可驗證的產業資金流；不以示意數字代替。')
      expect(hero).not.toHaveTextContent('主流還沒換邊')
      expect(hero).not.toHaveTextContent('錢還在你的場子裡')
      expect(hero).not.toHaveTextContent('持倉族群在流入側')
      expect(hero).not.toHaveTextContent('近 5 個交易日判讀')
      expect(hero.querySelector('.chips-ink-hero-dot')).toBeNull()
      expect(hero.querySelector('[style*="var(--cta)"]')).toBeNull()
      expect(within(hero).queryByTestId('chips-ink-hero-stat')).toBeNull()
      expect(within(hero).queryByTestId('chips-ink-hero-stat-caption')).toBeNull()
    })

    // @fidelity-contract b13b-tier2-lkg-neutral
    it('tier 2 · verified degraded LKG renders true historical rows + as-of + neutral hero', async () => {
      fetchSpy.mockResolvedValue({
        ok: true,
        status: 200,
        json: async () => ({
          date: '2026-07-27',
          holdings: [
            {
              code: ALL_STOCK_CODES[0],
              inst: 1200,
              big: 1.2,
              margin: -1,
              status: 'ok',
              asOf: { inst: '2026-07-27', margin: '2026-07-27', big: '2026-07-24' },
              sources: { institutional: 'ok', margin: 'ok', tdcc: 'ok' },
            },
          ],
          sectorFlow: {
            rows: [
              { sectorCode: '24', sector: '半導體業', amt: 18, held: false },
              { sectorCode: '16', sector: '電子零組件業', amt: -7, held: false },
            ],
            resolvedTradingDay: '2026-07-24',
            heldHero: null,
          },
          focusSeries: { cards: [], asOf: '2026-07-27' },
          provenance: {
            status: 'degraded',
            portfolioId: 'b13b-tier2',
            resolvedTradingDay: '2026-07-27',
            version: 'b13b-lock-tier2',
            coverage: { requested: 1, resolved: 1, unavailable: 0 },
          },
          meta: {
            snapshotDate: '2026-07-27',
            freshness: {
              status: 'stale',
              action: 'serve',
              asOf: '2026-07-24',
              reason: 'sector-flow-lkg',
            },
            storage: {
              source: 'local-cache',
              degraded: true,
              degradedReason: 'remote-unavailable',
            },
            sections: {
              sectorFlow: {
                tier: 2,
                status: 'degraded',
                resolvedTradingDay: '2026-07-24',
              },
            },
          },
        }),
        text: async () => '',
      })

      renderWithQuery(<ChipsPanel holdings={makeHoldings()} portfolioId="b13b-tier2" />)

      const spine = await screen.findByTestId('chips-flow-spine')
      expect(within(spine).getByText('半導體業')).toBeInTheDocument()
      expect(within(spine).getByText('電子零組件業')).toBeInTheDocument()
      expect(spine).toHaveTextContent('+18億')
      expect(spine).toHaveTextContent('−7億')
      expect(document.body).toHaveTextContent('截至 7/24')
      const badge = screen.getByTestId('chips-storage-degraded-badge')
      // §1 sector day is independent from the daily retained payload's owning day.
      expect(badge).toHaveTextContent('顯示最近一次成功快取，非即時；截至 7/27')
      expect(badge.getAttribute('title')).toBe(badge.textContent)
      expect(badge.getAttribute('aria-label')).toBe(badge.textContent)
      expect(badge.textContent).not.toMatch(/接通後|自動補正|自動補上|下一次排程檢查/)

      const hero = screen.getByTestId('chips-ink-hero')
      expect(hero).toHaveTextContent('非即時')
      expect(hero).not.toHaveTextContent('主流還沒換邊')
      expect(hero).not.toHaveTextContent('錢還在你的場子裡')
      expect(hero).not.toHaveTextContent('持倉族群在流入側')
      expect(within(hero).queryByTestId('chips-ink-hero-stat')).toBeNull()
      expect(within(hero).queryByTestId('chips-ink-hero-stat-caption')).toBeNull()
      expect(screen.queryByTestId('chips-flow-source-mock')).toBeNull()
      expect(screen.queryByTestId('chips-ink-hero-source-mock')).toBeNull()
      expect(document.body).not.toHaveTextContent('示意資料')
    })

    // @fidelity-contract b13b-tier1-live-derived
    it('tier 1 · verified live rows render exact values + live-derived hero', async () => {
      fetchSpy.mockResolvedValue({
        ok: true,
        status: 200,
        json: async () => ({
          date: '2026-07-27',
          holdings: [],
          sectorFlow: {
            rows: [
              {
                sectorCode: '25',
                sector: '電腦及週邊設備業',
                amt: 62,
                held: true,
              },
              { sectorCode: '24', sector: '半導體業', amt: -17, held: true },
            ],
            resolvedTradingDay: '2026-07-27',
            heldHero: { inflow: 1, total: 2 },
          },
          focusSeries: { cards: [], asOf: '2026-07-27' },
          provenance: {
            status: 'live',
            portfolioId: 'b13b-tier1',
            resolvedTradingDay: '2026-07-27',
            version: 'b13b-lock-tier1',
            coverage: { requested: 1, resolved: 1, unavailable: 0 },
          },
          meta: {
            snapshotDate: '2026-07-27',
            freshness: { status: 'fresh' },
            storage: { degraded: false },
            sections: {
              sectorFlow: {
                tier: 1,
                status: 'live',
                resolvedTradingDay: '2026-07-27',
              },
            },
          },
        }),
        text: async () => '',
      })

      renderWithQuery(<ChipsPanel holdings={makeHoldings()} portfolioId="b13b-tier1" />)

      const spine = await screen.findByTestId('chips-flow-spine')
      expect(within(spine).getByText('電腦及週邊設備業')).toBeInTheDocument()
      expect(within(spine).getByText('半導體業')).toBeInTheDocument()
      expect(spine).toHaveTextContent('+62億')
      expect(spine).toHaveTextContent('−17億')

      const hero = screen.getByTestId('chips-ink-hero')
      expect(within(hero).getByTestId('chips-ink-hero-headline')).toHaveTextContent(
        '持倉資金出現分歧，部分族群的錢正在離開。'
      )
      expect(within(hero).getByTestId('chips-ink-hero-stat')).toHaveTextContent('1/2')
      expect(hero).toHaveTextContent('你的 2 個持倉族群中，有 1 個近 5 個交易日在上市資金流入側')
      expect(screen.queryByTestId('chips-flow-source-mock')).toBeNull()
      expect(screen.queryByTestId('chips-ink-hero-source-mock')).toBeNull()
      expect(document.body).not.toHaveTextContent('示意資料')
    })
  })

  // @fidelity-contract b13b-tier4-demo-disclosure
  it('tier 4 · explicit demo preserves the locked mock and requires disclosure', () => {
    renderDemoChipsPanel()
    expect(screen.getByTestId('chips-flow-source-mock')).toHaveTextContent('示意資料')
    expect(screen.getByTestId('chips-ink-hero-source-mock')).toHaveTextContent('示意資料')
    expect(screen.getByTestId('chips-flow-spine')).toBeInTheDocument()
    expect(document.querySelectorAll('[data-flow-amt]').length).toBeGreaterThan(0)
    expect(screen.getByTestId('chips-ink-hero-stat')).toHaveTextContent('4/4')
  })

  it('ink hero has black ink background (the editorial anchor stays locked)', () => {
    renderDemoChipsPanel()
    const hero = screen.getByTestId('chips-ink-hero')
    expect(hero.style.background).toContain('var(--ink)')
  })

  it('375px stacks a stat-bearing hero so the headline keeps a readable full-width track', () => {
    renderDemoChipsPanel()
    const layout = screen.getByTestId('chips-ink-hero').querySelector('.chips-ink-hero-layout')
    expect(layout).toHaveAttribute('data-has-stat', 'true')
    expect(layout.style.gridTemplateColumns).toBe('')
    expect(INDEX_CSS).toMatch(
      /@media \(max-width: 640px\)[\s\S]*?\.chips-ink-hero-layout\[data-has-stat='true'\]\s*\{[\s\S]*?grid-template-columns:\s*minmax\(0,\s*1fr\)/
    )
  })
})

describe('Chips · 契約 3 §2 radar card v2 (watermark + histogram + 4 stat rows)', () => {
  it('production §2 shows an honest backtesting state with no named mock radar stocks', () => {
    renderWithQuery(<ChipsPanel holdings={[]} />)

    const state = screen.getByTestId('chips-radar-unavailable')
    expect(state.dataset.radarSource).toBe('backtesting')
    expect(state.textContent).toContain('偵測演算法回測中')
    expect(state.textContent).toContain('即將推出')
    expect(screen.queryByTestId('chips-radar-grid')).toBeNull()
    expect(screen.queryByTestId('chips-radar-source-mock')).toBeNull()

    for (const card of CHIP_RADAR) {
      expect(screen.queryByTestId(`chip-radar-card-${card.code}`)).toBeNull()
      expect(document.body.textContent).not.toContain(card.code)
      expect(document.body.textContent).not.toContain(card.name)
    }
  })

  it('demo/design mode keeps the locked named mock radar cards behind the gate', () => {
    renderDemoChipsPanel()

    expect(screen.getByTestId('chips-radar-source-mock').textContent).toContain('示意資料')
    expect(screen.queryByTestId('chips-radar-unavailable')).toBeNull()
    for (const card of CHIP_RADAR) {
      const article = screen.getByTestId(`chip-radar-card-${card.code}`)
      expect(article.textContent).toContain(`${card.code} ${card.name}`)
      expect(article.textContent).toContain(card.headline)
    }
  })

  it('every radar card has the ghost watermark "0N" in serif', () => {
    renderDemoChipsPanel()
    const watermarks = screen.getAllByTestId('chip-radar-watermark')
    expect(watermarks).toHaveLength(CHIP_RADAR.length)
    expect(watermarks[0].textContent).toBe('01')
    expect(watermarks[1].textContent).toBe('02')
    expect(watermarks[2].textContent).toBe('03')
  })

  it('radar card has tile chrome (bone-soft bg, 24 padding, 18 radius, 1px border)', () => {
    // WP3 R2: tile chrome moved from inline to the .chip-radar-card CSS class.
    // Lock BOTH the wiring (class applied to every card) AND the values (CSS
    // rule body) so neither the class nor the numbers can silently regress.
    renderDemoChipsPanel()
    for (const card of screen.getAllByTestId(/^chip-radar-card-/)) {
      expect(card.className).toContain('chip-radar-card')
    }
    const rule = cssRuleBody('.chip-radar-card {')
    expect(rule).toMatch(/padding:\s*24px/)
    expect(rule).toMatch(/border-radius:\s*18px/)
    expect(rule).toMatch(/border:\s*1px solid rgba\(11,\s*18,\s*14,\s*0\.06\)/)
    expect(rule).toMatch(/background:\s*var\(--bone-soft/)
  })

  it('watermark is non-interactive (pointerEvents none + userSelect none)', () => {
    // Per chips.jsx:188 the watermark is decorative — must NOT capture
    // clicks or be selectable. Qwen R2 dimension 3 gap, fixed by lock.
    renderDemoChipsPanel()
    for (const wm of screen.getAllByTestId('chip-radar-watermark')) {
      expect(wm.style.pointerEvents).toBe('none')
      expect(wm.style.userSelect).toBe('none')
      expect(wm.getAttribute('aria-hidden')).toBe('true')
    }
  })

  it('every radar card has a MiniCols histogram, NOT a bullet list of signals', () => {
    renderDemoChipsPanel()
    expect(screen.getAllByTestId('chip-radar-minicols')).toHaveLength(CHIP_RADAR.length)
    // 紅線: v1 used <ul class="chip-radar-signals"> bullet list — remove.
    expect(document.querySelector('.chip-radar-signals')).toBeNull()
  })

  it('every radar card has exactly 4 stat rows (caps left + num right)', () => {
    renderDemoChipsPanel()
    const card = screen.getByTestId(`chip-radar-card-${CHIP_RADAR[0].code}`)
    const rows = within(card).getAllByTestId('chip-radar-stat-row')
    expect(rows).toHaveLength(4)
  })

  it('MiniCols emphasises the LAST column with solid cta; earlier positives use 55% cta', () => {
    render(<ChipMiniCols values={[100, 200, 300, 400]} />)
    const cols = document.querySelectorAll('[data-mini-col-index]')
    expect(cols).toHaveLength(4)
    expect(cols[3].getAttribute('data-mini-col-last')).toBe('true')
    expect(cols[3].style.background).toContain('var(--cta)')
    // Earlier ones should NOT be solid var(--cta).
    expect(cols[0].style.background).toContain('rgba(236')
  })

  it('MiniCols negative columns use OUT_STRIPE hatched pattern', () => {
    render(<ChipMiniCols values={[-100, 200, -50, 300]} />)
    const negCol = document.querySelector('[data-mini-col-sign="neg"]')
    expect(negCol).not.toBeNull()
    expect(negCol.style.backgroundImage).toMatch(/repeating-linear-gradient\(135deg/i)
  })

  it('relation footer renders as iron grey 12.5px paragraph (the 降焦慮 anchor)', () => {
    renderDemoChipsPanel()
    const relations = screen.getAllByTestId('chip-radar-relation')
    expect(relations).toHaveLength(CHIP_RADAR.length)
    for (const rel of relations) {
      expect(rel.style.color).toBe('var(--iron)')
    }
  })
})

describe('Chips · 契約 4 §3 focus card (雙線背離圖)', () => {
  it('every focus card has a DivergeChart with both price and chips paths', () => {
    renderWithQuery(<ChipsPanel holdings={makeHoldings()} isDemo={true} demoData={DEMO_DATA} />)
    const charts = screen.getAllByTestId('chip-focus-diverge-chart')
    expect(charts).toHaveLength(CHIP_FOCUS.length)
    for (const chart of charts) {
      const pricePath = chart.querySelector('path[data-line="price"]')
      const chipsPath = chart.querySelector('path[data-line="chips"]')
      expect(pricePath).not.toBeNull()
      expect(chipsPath).not.toBeNull()
      // 紅線: price MUST be solid (no dasharray); chips MUST be dashed.
      expect(pricePath.getAttribute('stroke-dasharray')).toBeNull()
      expect(chipsPath.getAttribute('stroke-dasharray')).toBe('5 4')
    }
  })

  it('end dots are present at the right edge of both lines', () => {
    render(<ChipDivergeChart price={[10, 20, 30]} chips={[5, 15, 25]} label="大戶持股" />)
    const priceEnd = document.querySelector('circle[data-end-dot="price"]')
    const chipsEnd = document.querySelector('circle[data-end-dot="chips"]')
    expect(priceEnd).not.toBeNull()
    expect(chipsEnd).not.toBeNull()
  })

  it('legend uses solid ink line for 股價 + dashed cta swatch for chartLabel', () => {
    render(<ChipDivergeChart price={[1, 2, 3]} chips={[3, 2, 1]} label="大戶持股" />)
    const priceLegend = screen.getByTestId('chip-focus-legend-price')
    const chipsLegend = screen.getByTestId('chip-focus-legend-chips')
    expect(priceLegend.textContent).toContain('股價')
    expect(chipsLegend.textContent).toContain('大戶持股')
    // The chips legend swatch must be the dashed-render variant.
    expect(chipsLegend.querySelector('[data-dashed="true"]')).not.toBeNull()
  })

  it('focus card tone toggles pill bg/color (warn=grey/negative · good=orange/cta)', () => {
    renderWithQuery(<ChipsPanel holdings={makeHoldings()} isDemo={true} demoData={DEMO_DATA} />)
    const warnCard = screen.getByTestId('chip-focus-3017') // 出貨嫌疑
    const goodCard = screen.getByTestId('chip-focus-2313') // 籌碼健康
    expect(warnCard.getAttribute('data-tone')).toBe('warn')
    expect(goodCard.getAttribute('data-tone')).toBe('good')
    const warnPill = within(warnCard).getByTestId('chip-focus-pill')
    const goodPill = within(goodCard).getByTestId('chip-focus-pill')
    // WP3 R2: pill color moved to CSS `.chip-focus-pill[data-tone='…']` rules.
    // Lock the wiring (data-tone drives it) AND the values (CSS source), so the
    // 紅線 — warn must be 灰/negative, good must be 橘/cta — cannot drift.
    expect(warnPill.getAttribute('data-tone')).toBe('warn')
    expect(goodPill.getAttribute('data-tone')).toBe('good')
    expect(warnPill.className).toContain('chip-focus-pill')
    expect(goodPill.className).toContain('chip-focus-pill')
    const warnRule = cssRuleBody(".chip-focus-pill[data-tone='warn']")
    const goodRule = cssRuleBody(".chip-focus-pill[data-tone='good']")
    expect(warnRule).toMatch(/color:\s*var\(--negative/)
    expect(warnRule).not.toMatch(/color:\s*var\(--cta/) // warn must NOT be orange
    expect(goodRule).toMatch(/color:\s*var\(--cta/)
  })
})

describe('Chips · 契約 5 §3 holdings table (MetricCell mini-axis + verdict dot)', () => {
  it('MetricCell renders value + 64px inline axis with center divider', () => {
    render(<ChipMetricCell value={1.2} unit="pp" max={5} />)
    expect(document.querySelector('[data-metric-cell]')).not.toBeNull()
    expect(document.querySelector('[data-metric-axis]')).not.toBeNull()
    expect(document.querySelector('[data-metric-axis-center]')).not.toBeNull()
    expect(document.querySelector('[data-metric-axis-fill]')).not.toBeNull()
  })

  it('positive value pushes fill right of center; negative pushes left', () => {
    const { rerender } = render(<ChipMetricCell value={2} unit="pp" max={5} />)
    let fill = document.querySelector('[data-metric-axis-fill]')
    expect(fill.style.left).toBe('50%')
    expect(fill.style.right).toBe('')
    rerender(<ChipMetricCell value={-2} unit="pp" max={5} />)
    fill = document.querySelector('[data-metric-axis-fill]')
    expect(fill.style.right).toBe('50%')
    expect(fill.style.left).toBe('')
  })

  it('null value renders em-dash and no fill (honest about missing data)', () => {
    render(<ChipMetricCell value={null} unit="pp" max={5} />)
    const cell = document.querySelector('[data-metric-cell]')
    expect(cell.textContent).toContain('—')
    // Axis exists but has no fill div.
    expect(document.querySelector('[data-metric-axis]')).not.toBeNull()
    expect(document.querySelector('[data-metric-axis-fill]')).toBeNull()
  })

  it('融資 healthSign=-1 inverts color so reduction reads as healthy orange', () => {
    // value=-3 with healthSign=-1 → v*healthSign = +3 > 0 → cta (healthy)
    render(<ChipMetricCell value={-3} unit="%" max={10} healthSign={-1} />)
    const num = document.querySelector('[data-metric-cell] .num')
    expect(num.style.color).toBe('var(--cta)')
  })

  it('verdict cell renders 6px dot + word with tone-matching color', () => {
    render(
      <ChipHoldingRow
        h={{ code: '2313', name: '華通' }}
        c={{ inst: 5200, big: 1.2, margin: -3.2, verdict: '集中' }}
        maxes={{ inst: 5200, big: 2, margin: 12 }}
        verdictTone="cta"
      />
    )
    const verdict = screen.getByTestId('chip-holding-verdict')
    expect(verdict.getAttribute('data-verdict-tone')).toBe('cta')
    expect(verdict.textContent).toContain('集中')
    const dot = verdict.querySelector('[data-verdict-dot]')
    expect(dot).not.toBeNull()
    expect(dot.style.background).toBe('var(--cta)')
  })

  it('§5.1 isFallback row renders 推估結果 hint with title; non-fallback row does NOT', () => {
    const { rerender } = render(
      <ChipHoldingRow
        h={{ code: '3017', name: '奇鋐' }}
        c={{ inst: 1820, big: null, margin: 8.4, verdict: '背離' }}
        maxes={{ inst: 5200, big: 2, margin: 12 }}
        verdictTone="negative"
        isFallback={true}
      />
    )
    const hint = screen.getByTestId('chip-holding-fallback-hint')
    expect(hint).not.toBeNull()
    expect(hint.getAttribute('title')).toBe('推估結果，僅供參考')
    expect(hint.getAttribute('aria-label')).toBe('推估結果，僅供參考')

    // A measured (non-fallback) row must NOT render the hint.
    rerender(
      <ChipHoldingRow
        h={{ code: '2313', name: '華通' }}
        c={{ inst: 5200, big: 1.2, margin: -3.2, verdict: '集中' }}
        maxes={{ inst: 5200, big: 2, margin: 12 }}
        verdictTone="cta"
        isFallback={false}
      />
    )
    expect(screen.queryByTestId('chip-holding-fallback-hint')).toBeNull()
  })

  it('§5.1 G-#205 · mobile keeps the per-row 推估 hint in the 64px verdict track (marker may wrap)', () => {
    render(
      <ChipHoldingRow
        h={{ code: '3017', name: '奇鋐' }}
        c={{ inst: 1820, big: null, margin: 8.4, verdict: '背離' }}
        maxes={{ inst: 5200, big: 2, margin: 12 }}
        verdictTone="negative"
        isFallback={true}
        isMobile={true}
      />
    )
    const hint = screen.getByTestId('chip-holding-fallback-hint')
    expect(hint).toHaveAttribute('title', '推估結果，僅供參考')
    expect(hint).toHaveAttribute('aria-label', '推估結果，僅供參考')
    // Exact value: `toContain('64px')` also matched the desktop code track.
    expect(screen.getByTestId('chip-holding-row-3017').style.gridTemplateColumns).toBe(
      '56px minmax(0, 1fr) minmax(0, 1fr) 64px'
    )
    const verdict = screen.getByTestId('chip-holding-verdict')
    expect(verdict.style.whiteSpace).toBe('nowrap')
    expect(verdict.style.flexWrap).toBe('wrap')
  })

  it('§5 #1318 · desktop row uses the 92px verdict track and the verdict cell never wraps', () => {
    render(
      <ChipHoldingRow
        h={{ code: '2330', name: '台積電' }}
        c={{ inst: 1200, big: null, margin: -2, verdict: '資料未齊' }}
        maxes={{ inst: 5200, big: 2, margin: 12 }}
        verdictTone="iron"
        isFallback={true}
      />
    )
    expect(screen.getByTestId('chip-holding-row-2330').style.gridTemplateColumns).toBe(
      '64px 1fr 110px 92px 92px 92px'
    )
    const verdict = screen.getByTestId('chip-holding-verdict')
    expect(verdict.style.whiteSpace).toBe('nowrap')
    expect(verdict.textContent).toBe('資料未齊推估')
  })

  it('§5.1 · mobile non-fallback row does not render the fallback hint DOM', () => {
    render(
      <div style={{ width: 375 }}>
        <ChipHoldingRow
          h={{ code: '2313', name: '華通' }}
          c={{ inst: 5200, big: 1.2, margin: -3.2, verdict: '集中' }}
          maxes={{ inst: 5200, big: 2, margin: 12 }}
          verdictTone="cta"
          isFallback={false}
          isMobile={true}
        />
      </div>
    )
    const row = screen.getByTestId('chip-holding-row-2313')
    expect(within(row).queryByTestId('chip-holding-fallback-hint')).not.toBeInTheDocument()
  })

  it('5 verdict tones map to expected colors (集中/沉澱 orange-family · 背離/鬆動 negative · 觀察 iron)', () => {
    const cases = [
      { verdict: '集中', tone: 'cta', color: 'var(--cta)' },
      { verdict: '背離', tone: 'negative', color: 'var(--negative' },
      { verdict: '鬆動', tone: 'negative', color: 'var(--negative' },
      { verdict: '觀察', tone: 'iron', color: 'var(--iron)' },
    ]
    for (const tc of cases) {
      const { unmount } = render(
        <ChipHoldingRow
          h={{ code: 'X', name: 'x' }}
          c={{ inst: 0, big: 0, margin: 0, verdict: tc.verdict }}
          maxes={{ inst: 1, big: 1, margin: 1 }}
          verdictTone={tc.tone}
        />
      )
      const verdict = screen.getByTestId('chip-holding-verdict')
      expect(verdict.style.color).toContain(tc.color)
      unmount()
    }
  })
})

describe('Chips · 契約 6 section narrative order (§1 → §2 → §3)', () => {
  it('#1516 §1 lead describes five trading days and preserves TDCC weekly copy', () => {
    renderDemoChipsPanel()
    expect(document.querySelector('.daily-ritual-section-lead').textContent).toBe(
      '三大法人近 5 個交易日的買賣超（上市），攤成一條資金光譜——軸線右邊是錢進來的地方，左邊的斜紋是錢離開的。橘點代表你有持倉。'
    )
    expect(screen.getByText((c) => c.includes('大戶資料集保每週五更新'))).toBeInTheDocument()
  })

  it('section titles render in the locked order', () => {
    renderWithQuery(<ChipsPanel holdings={makeHoldings()} />)
    const headings = screen.getAllByRole('heading', { level: 2 })
    const titles = headings.map((h) => h.textContent || '')
    // First H2 is §1, second is §2, third is §3.
    expect(titles[0]).toContain('錢往哪裡跑')
    expect(titles[1]).toContain('誰在悄悄買')
    expect(titles[2]).toContain('你的股票，誰在買賣')
  })

  it('§3 大戶 kicker keeps the LOCK prefix「持倉籌碼 · 大戶資料集保每週五更新」(契約 6)', () => {
    // Mock-only render (fetch hung in beforeEach) → no live meta.bigAsOf, so the
    // honest form shows the LOCK prefix WITHOUT a fabricated 本期 date. The
    // weekly date only appears when the API resolves a single 大戶 week
    // (covered by tests/components/chips/ChipsPanel.test.jsx). The prefix copy
    // itself is the locked contract.
    renderWithQuery(<ChipsPanel holdings={makeHoldings()} />)
    const kicker = screen.getByText((c) => c.includes('大戶資料集保每週五更新'))
    expect(kicker.textContent).toContain('持倉籌碼 · 大戶資料集保每週五更新')
    // No live week resolved → no 本期 parenthetical, no fabricated date.
    expect(kicker.textContent).not.toContain('本期')
  })
})

describe('Chips · Qwen R1 fix battery (R2 regression locks)', () => {
  it('R1 #3 · watermark does NOT inline a font-family override (rely on .serif class)', () => {
    renderDemoChipsPanel()
    for (const wm of screen.getAllByTestId('chip-radar-watermark')) {
      expect(wm.style.fontFamily).toBe('')
      expect(wm.className).toContain('serif')
    }
  })

  it('R1 #7 · ink hero headline renders 主流還沒換邊，<br/>錢還在你的場子裡。 with the comma kept', () => {
    // This exact optimistic fixture headline is a tier 4 demo contract. Live
    // production may earn the same words from heldHero, but unavailable must not.
    renderDemoChipsPanel()
    const headline = screen.getByTestId('chips-ink-hero-headline')
    const text = headline.textContent.replace(/\s+/g, '')
    // Comma must sit between the highlight and the line break and must
    // not be dropped or duplicated.
    expect(text).toContain('主流還沒換邊，錢還在你的場子裡。')
    expect(text).not.toContain('，，')
    // The <br/> must actually render between highlight and remainder.
    expect(headline.querySelector('br')).not.toBeNull()
  })

  it('R1 #5 · null MetricCell keeps em-dash inside `.num` font slot', () => {
    render(<ChipMetricCell value={null} unit="pp" max={5} />)
    const cell = document.querySelector('[data-metric-cell]')
    const display = cell.querySelector('.num')
    expect(display).not.toBeNull()
    expect(display.textContent).toBe('—')
  })

  it('R1 #8 · mobile drops 大戶 + 融資 header columns (matchMedia matches)', () => {
    // jsdom doesn't ship matchMedia — define it as a configurable property
    // so useIsMobile() resolves true.
    const mql = {
      matches: true,
      media: '',
      onchange: null,
      addEventListener: () => {},
      removeEventListener: () => {},
      addListener: () => {},
      removeListener: () => {},
      dispatchEvent: () => false,
    }
    const original = Object.getOwnPropertyDescriptor(window, 'matchMedia')
    Object.defineProperty(window, 'matchMedia', {
      configurable: true,
      writable: true,
      value: () => mql,
    })
    try {
      renderWithQuery(<ChipsPanel holdings={makeHoldings()} />)
      const header = screen.getByTestId('chips-holdings-header')
      expect(header.getAttribute('data-mobile')).toBe('true')
      expect(header.style.gridTemplateColumns).toBe('56px minmax(0, 1fr) minmax(0, 1fr) 64px')
      expect(header.textContent).not.toContain('大戶 3 週')
      expect(header.textContent).not.toContain('融資 5 日')
      const row = screen.getByTestId(`chip-holding-row-${ALL_STOCK_CODES[0]}`)
      expect(row.querySelectorAll('[data-chip-col="big"]')).toHaveLength(0)
      expect(row.querySelectorAll('[data-chip-col="margin"]')).toHaveLength(0)
      // #1318: header and rows are two separate grids; they align only if both
      // carry the same track list.
      expect(row.style.gridTemplateColumns).toBe(header.style.gridTemplateColumns)
    } finally {
      if (original) Object.defineProperty(window, 'matchMedia', original)
      else delete window.matchMedia
    }
  })

  it('§5 #1318 · desktop header carries the same 92px verdict track as every row', () => {
    renderWithQuery(<ChipsPanel holdings={makeHoldings()} />)
    const header = screen.getByTestId('chips-holdings-header')
    expect(header.getAttribute('data-mobile')).toBe('false')
    expect(header.style.gridTemplateColumns).toBe('64px 1fr 110px 92px 92px 92px')
    const rows = screen.getAllByTestId(/^chip-holding-row-/)
    expect(rows.length).toBeGreaterThan(0)
    for (const row of rows) {
      expect(row.style.gridTemplateColumns).toBe(header.style.gridTemplateColumns)
    }
  })

  it('R1 Section A · MiniCols with values=[] does not crash, renders an empty placeholder', () => {
    render(<ChipMiniCols values={[]} />)
    const cols = document.querySelector('[data-testid="chip-radar-minicols"]')
    expect(cols).not.toBeNull()
  })

  it('R1 Section A · DivergeChart with chips=[] returns the SVG shell without throwing', () => {
    expect(() => render(<ChipDivergeChart price={[]} chips={[]} label="大戶持股" />)).not.toThrow()
    expect(document.querySelector('[data-testid="chip-focus-diverge-chart"]')).not.toBeNull()
  })

  it('R1 Section A · ChipMetricCell with max=0 stays bounded (no NaN width)', () => {
    render(<ChipMetricCell value={2} unit="pp" max={0} />)
    const fill = document.querySelector('[data-metric-axis-fill]')
    expect(fill).not.toBeNull()
    const w = fill.style.width
    expect(w).toMatch(/^\d+/)
    expect(w).not.toContain('NaN')
  })
})

describe('Chips · 紅線 no red color anywhere on the page', () => {
  it('no inline style references a red hex/rgb in any chips component', () => {
    renderWithQuery(<ChipsPanel holdings={makeHoldings()} />)
    const all = document.querySelectorAll('[style]')
    const redPattern =
      /rgb\(\s*(2[2-5]\d|255)\s*,\s*(0|[1-7]\d)\s*,\s*(0|[1-7]\d)\s*\)|#ff[0-3][0-9a-f]{3}|#e[0-3][0-9a-f]{3}/i
    for (const el of all) {
      const inline = el.getAttribute('style') || ''
      expect(inline).not.toMatch(redPattern)
    }
  })
})

// 桌機內容不可貼齊邊緣（user 2026-06-12）：.chips-panel-shell 必須有左右 gutter
// （對齊 news-canonical-shell 的 padding:0 32px），手機收成 20px。讀 CSS 源碼鎖死。
describe('Chips · 桌機內容 gutter（不貼邊）', () => {
  it('.chips-panel-shell carries a 32px horizontal gutter on desktop', () => {
    const rule = cssRuleBody('.chips-panel-shell {')
    expect(rule).toMatch(/padding:\s*0\s+32px/)
    expect(rule).toMatch(/box-sizing:\s*border-box/)
  })
})

// SCAN-R4 #1: the focus card used to carry an inline grid that duplicated `.chip-focus` and, being inline,
// overrode the ≤640px single-column media query — so cards stayed crammed 2-up at 375px. jsdom has no
// layout, so these lock the CSS contract that ENABLES the mobile collapse; the actual 375px visual is a
// Codex Playwright check.
describe('Chips · SCAN-R4 chip-focus 手機單欄（inline grid 不覆蓋 media query）', () => {
  it('the chip-focus card no longer carries an inline grid/display/gap that would beat the media query', () => {
    render(<ChipFocusCard item={CHIP_FOCUS[0]} idx={0} />)
    const card = screen.getByTestId(`chip-focus-${CHIP_FOCUS[0].code}`)
    expect(card.style.gridTemplateColumns).toBe('')
    expect(card.style.display).toBe('')
    expect(card.style.gap).toBe('')
    expect(card.className).toContain('chip-focus')
  })

  it('.chip-focus keeps its 2-column desktop grid AND a ≤640px single-column override in the stylesheet', () => {
    // Desktop layout preserved at its canonical home (the base class the inline style used to duplicate).
    expect(cssRuleBody('.chip-focus {')).toMatch(
      /grid-template-columns:\s*minmax\(0,\s*1fr\)\s+minmax\(0,\s*1\.5fr\)/
    )
    // The mobile override still exists (single column + gap 12px) — it only lives inside the 640px media
    // query, and with the inline style gone it can finally win.
    expect(INDEX_CSS).toMatch(
      /\.chip-focus\s*\{\s*grid-template-columns:\s*minmax\(0,\s*1fr\)\s*;\s*gap:\s*12px/
    )
  })
})
