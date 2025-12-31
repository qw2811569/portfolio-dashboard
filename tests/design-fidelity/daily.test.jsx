// @vitest-environment jsdom

/**
 * Daily 收盤分析 視覺契約 lock test.
 *
 * Authoritative spec:
 *   docs/design-handoff/2026-06-09設計交接檔/project/v2/DAILY-PAGE-DESIGN-LOCK.md
 *
 * What this guards: every drift the user caught on 2026-06-10 when the
 * shipped Daily card showed {今日 P&L, ChgPct, 部位, 日期} instead of
 * the design's {外資買超 +39.4億 / 法人目標 $1,150 / 季線 $967} —
 * documented in docs/decisions/2026-06-11-design-fidelity-gate.md.
 *
 * Locks Contract 1 (KPI strip = market-data) AND Contract 2 (個股拆解 per-state
 * 4px left-border tone colour — added 2026-06-11 after the recurring monochrome
 * regression where every stock rendered the same grey in the degraded/fallback
 * state). Contracts 3–5 (verdict-word colour map, <em> emphasis, serif font)
 * follow per the rollout table in the decision doc.
 */

import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { beforeEach, afterEach, describe, expect, it, vi } from 'vitest'
import StockBreakdownSection, {
  normalizeStockBreakdownRows,
} from '../../src/components/reports/StockBreakdownSection.jsx'
import { AutoConfirmCard } from '../../src/components/reports/AutoConfirmCard.jsx'
import {
  composeDailyHitRateHistory,
  composeDailyReportRitual,
} from '../../src/lib/dailyReportComposer.js'
import * as dailyComposer from '../../src/lib/dailyReportComposer.js'
import * as snapshotWalkback from '../../api/_lib/snapshot-walkback.js'
import { normalizeAnalysisHistoryEntries } from '../../src/lib/reportUtils.js'
import { PortfolioPanelsProvider } from '../../src/contexts/PortfolioPanelsContext.jsx'
import { DailyReportPanel } from '../../src/components/reports/index.js'
import {
  BrainAuditSection,
  DailyReportPanel as DailyPanelEntry,
} from '../../src/components/reports/DailyReportPanel.jsx'
import { DailyHitRateHistorySection } from '../../src/components/reports/DailyHitRateHistory.jsx'
import { DailyReportStateRouter } from '../../src/components/reports/DailyReportStateRouter.jsx'

// Per-state tone colors live in src/index.css (.stock-breakdown-card[data-tone]).
// jsdom can't resolve external-stylesheet computed styles, so read the CSS
// source and assert the rule body — same technique as chips.test.jsx. Keeps the
// 契約 2 left-border colour locked at its source so it can't silently drift.
const INDEX_CSS = readFileSync(resolve(process.cwd(), 'src/index.css'), 'utf8')
function cssRuleBody(selector) {
  const idx = INDEX_CSS.indexOf(selector)
  if (idx === -1) return ''
  const open = INDEX_CSS.indexOf('{', idx)
  const close = INDEX_CSS.indexOf('}', open)
  if (open === -1 || close === -1) return ''
  return INDEX_CSS.slice(open + 1, close)
}

const ACCEPTED_ROW_KINDS = ['ai', 'fallback', 'error', 'legacy', 'data-evidence']

// Categorical bans per DESIGN-LOCK §「契約 1」.
const USER_ACCOUNT_LABELS_BANNED_FROM_KPI = ['今日 P&L', 'ChgPct', '部位', '日期']

// At least one of these market-data / AI-evidence labels must appear when
// the row has financialEvidence.
const MARKET_DATA_LABELS_REQUIRED = [
  '外資買超',
  '外資賣超',
  '法人目標',
  '殖利率',
  'PER',
  '估值',
  '外資買賣超', // null-fallback variant
]

function buildReport(stockBreakdownRows) {
  return {
    id: 'daily-design-lock-fixture',
    analysisStatus: 'succeeded',
    aiInsight: '個股判定完成。',
    finmindDataCount: stockBreakdownRows.length,
    stockSignalMeta: {
      contractEnabled: true,
      targetCount: stockBreakdownRows.length,
      validCount: stockBreakdownRows.length,
    },
    stockBreakdownRows,
  }
}

function renderWith(rows) {
  render(
    <StockBreakdownSection
      holdings={[]}
      dailyReport={buildReport(rows)}
      acceptedRowKinds={ACCEPTED_ROW_KINDS}
    />
  )
}

// Mirror the fixture pattern used by the existing canonical test
// (tests/components/StockBreakdownSection.test.jsx:199-220) so the row
// passes the panel's normalization gate.
function fixtureRow(overrides = {}) {
  return {
    code: '2330',
    name: '台積電',
    signal: '順風 · 加碼有理',
    rowKind: 'ai',
    isAnomaly: true,
    todayPct: 3.2,
    weight: 0.28,
    verdict: 'AI 判定為順風',
    ...overrides,
  }
}

describe('Daily · DESIGN-LOCK · 契約 1 KPI strip = market-data', () => {
  it('renders 3 KPI cells per stock (not 4, not 2)', () => {
    renderWith([
      fixtureRow({
        evidenceStrip: {
          targetConsensus: { avgTarget: 1150, coverageCount: 12 },
          institutionalStreak: { foreignStreakDays: 7 },
          valuation: { dividendYield: 1.8 },
        },
      }),
    ])
    const cells = screen.getAllByTestId('stock-breakdown-kpi-cell')
    expect(cells).toHaveLength(3)
  })

  it('uses market-data labels (外資/法人目標/估值) — NEVER user-account labels', () => {
    renderWith([
      fixtureRow({
        evidenceStrip: {
          targetConsensus: { avgTarget: 1150, coverageCount: 12 },
          institutionalStreak: { foreignStreakDays: 7 },
          valuation: { dividendYield: 1.8 },
        },
      }),
    ])
    const labels = screen
      .getAllByTestId('stock-breakdown-kpi-cell')
      .map((cell) => cell.querySelector('[data-kpi-label]')?.getAttribute('data-kpi-label'))
      .filter(Boolean)

    // No user-account labels allowed in the KPI strip.
    for (const banned of USER_ACCOUNT_LABELS_BANNED_FROM_KPI) {
      expect(labels).not.toContain(banned)
    }
    // At least one market-data label must appear.
    expect(labels.some((l) => MARKET_DATA_LABELS_REQUIRED.includes(l))).toBe(true)
  })

  it('shows 外資買超 with N-day streak when foreignStreakDays > 0', () => {
    renderWith([
      fixtureRow({
        evidenceStrip: {
          institutionalStreak: { foreignStreakDays: 7 },
        },
      }),
    ])
    const foreignCell = screen
      .getAllByTestId('stock-breakdown-kpi-cell')
      .find((c) => c.getAttribute('data-kpi-key') === 'foreignStreak')
    expect(foreignCell).toBeDefined()
    expect(foreignCell.querySelector('[data-kpi-label]').getAttribute('data-kpi-label')).toBe(
      '外資買超'
    )
    expect(foreignCell.textContent).toMatch(/連\s*7\s*買/)
  })

  it('flips 外資買超 → 外資賣超 with sell-day count when foreignStreakDays < 0', () => {
    renderWith([
      fixtureRow({
        code: '2454',
        name: '聯發科',
        signal: '逆風 · 檢查停損',
        evidenceStrip: { institutionalStreak: { foreignStreakDays: -3 } },
      }),
    ])
    const foreignCell = screen
      .getAllByTestId('stock-breakdown-kpi-cell')
      .find((c) => c.getAttribute('data-kpi-key') === 'foreignStreak')
    expect(foreignCell.querySelector('[data-kpi-label]').getAttribute('data-kpi-label')).toBe(
      '外資賣超'
    )
    expect(foreignCell.textContent).toMatch(/連\s*3\s*賣/)
  })

  it('renders 法人目標 with currency prefix and coverage count', () => {
    renderWith([
      fixtureRow({
        evidenceStrip: {
          targetConsensus: {
            code: '2330',
            contributions: Array.from({ length: 12 }, (_, i) => ({
              firm: `Firm ${i}`,
              target: 1150,
              date: '2026-10-10',
              sourceUrl: 'https://reports.example/daily',
              provenance: {
                evidenceKind: 'owner-attested',
                ingestionChannel: 'owner-form',
                attestedBy: 'owner',
                attestationId: `daily-${i}`,
                binding: {
                  code: '2330',
                  firm: `Firm ${i}`,
                  target: 1150,
                  reportDate: '2026-10-10',
                  source: 'https://reports.example/daily',
                },
              },
            })),
          },
        },
      }),
    ])
    const cell = screen
      .getAllByTestId('stock-breakdown-kpi-cell')
      .find((c) => c.getAttribute('data-kpi-key') === 'analystTarget')
    expect(cell).toBeDefined()
    expect(cell.textContent).toMatch(/\$1,150/)
    expect(cell.textContent).toMatch(/12\s*家/)
  })

  it('honest about missing data — shows 本期未涵蓋 (market-data placeholder), not user-account fallback', () => {
    renderWith([
      fixtureRow({
        code: '9999',
        name: '小型股',
        signal: '觀察 · 補資料',
        todayPct: 1.0,
        weight: 0.05,
        // No evidenceStrip on purpose.
      }),
    ])
    const cells = screen.getAllByTestId('stock-breakdown-kpi-cell')
    expect(cells).toHaveLength(3)
    // Every cell falls back to an honest market-data placeholder, NOT a synthesized
    // P&L value. Freshness contract: the placeholder is the neutral 本期未涵蓋, never
    // the banned "資料補齊中" (which falsely promises ongoing backfill on a resolved card).
    const subs = cells
      .map((c) => c.querySelector('[data-kpi-sub]')?.getAttribute('data-kpi-sub'))
      .filter(Boolean)
    expect(subs.filter((s) => s === '本期未涵蓋').length).toBeGreaterThanOrEqual(2)
    expect(subs.filter((s) => s === '資料補齊中').length).toBe(0)
    // No '今日 P&L' / 'ChgPct' / '部位' / '日期' label snuck back in via fallback.
    const labels = cells.map((c) =>
      c.querySelector('[data-kpi-label]')?.getAttribute('data-kpi-label')
    )
    for (const banned of USER_ACCOUNT_LABELS_BANNED_FROM_KPI) {
      expect(labels).not.toContain(banned)
    }
  })
})

describe('Daily · DESIGN-LOCK · 契約 4 lead `<em>` emphasis (PR-B)', () => {
  it('Markdown-style **bold** in the verdict renders as <em class="lead-em"> nodes', () => {
    renderWith([
      fixtureRow({
        verdict: '散熱題材一日噴 **+5.4%**，AI 判定為熱風險訊號。**不建議追價**。',
        evidenceStrip: { institutionalStreak: { foreignStreakDays: 5 } },
      }),
    ])
    const lead = screen.getByTestId('stock-breakdown-lead')
    const ems = lead.querySelectorAll('[data-testid="stock-breakdown-lead-em"]')
    expect(ems).toHaveLength(2)
    expect(ems[0].textContent).toBe('+5.4%')
    expect(ems[1].textContent).toBe('不建議追價')
    // 紅線: the `**` markers themselves must NOT appear in the rendered text.
    expect(lead.textContent).not.toContain('**')
  })

  it('plain verdict (no `**`) renders verbatim — no emphasis, no errors', () => {
    renderWith([
      fixtureRow({
        verdict: '法人連續買超且月營收仍新鮮。',
        evidenceStrip: { institutionalStreak: { foreignStreakDays: 3 } },
      }),
    ])
    const lead = screen.getByTestId('stock-breakdown-lead')
    expect(lead.textContent).toBe('法人連續買超且月營收仍新鮮。')
    expect(lead.querySelectorAll('[data-testid="stock-breakdown-lead-em"]')).toHaveLength(0)
  })

  it('XSS-safety: HTML tags in the verdict render as literal text, NOT live tags', () => {
    renderWith([
      fixtureRow({
        verdict: '<script>alert(1)</script> 純文字 **強調** 收尾。',
        evidenceStrip: { institutionalStreak: { foreignStreakDays: 1 } },
      }),
    ])
    const lead = screen.getByTestId('stock-breakdown-lead')
    // The script tag must appear as literal text (escaped).
    expect(lead.textContent).toContain('<script>')
    // No real <script> child element rendered.
    expect(lead.querySelector('script')).toBeNull()
    // The `**bold**` still works alongside.
    const ems = lead.querySelectorAll('[data-testid="stock-breakdown-lead-em"]')
    expect(ems).toHaveLength(1)
    expect(ems[0].textContent).toBe('強調')
  })
})

describe('Daily · DESIGN-LOCK · 契約 5 lead font + ink-soft + max-width (PR-B)', () => {
  it('lead <p> carries the .stock-breakdown-ai-body class for the canonical override', () => {
    renderWith([
      fixtureRow({
        verdict: '法人連續買超。',
        evidenceStrip: { institutionalStreak: { foreignStreakDays: 3 } },
      }),
    ])
    const lead = screen.getByTestId('stock-breakdown-lead')
    expect(lead.classList.contains('stock-breakdown-ai-body')).toBe(true)
    // The misleading `.serif` class is still applied (production wants
    // the cascade override) — confirm the OVERRIDE class is present.
    expect(lead.classList.contains('serif')).toBe(true)
  })
})

describe('Daily · DESIGN-LOCK · 契約 6 empty-filter copy is the canonical editorial line (PR-D)', () => {
  it('shows 「這個分類今天沒有異動 — 切換上方標籤看其他。」 NOT the 「本筆刻」 typo', async () => {
    // Qwen R1 STRICT Finding 2: the previous test used queryByTestId
    // which silently returned null when the empty state didn't render,
    // making it a no-op. Force-render the empty state by feeding a
    // non-anomaly row and clicking the 順風 filter (which doesn't match).
    const user = userEvent.setup()
    renderWith([
      fixtureRow({
        verdict: '無事',
        signal: '逆風 · 檢查停損', // explicit headwind, NOT tailwind
        isAnomaly: false,
        todayPct: 0.5, // below anomaly threshold
      }),
    ])
    // Click the 順風 filter chip — 0 rows match → empty state must render.
    const tailwindChip = screen.queryByTestId('stock-breakdown-filter-chip-tailwind')
    if (tailwindChip) {
      await user.click(tailwindChip)
    }
    const empty = screen.getByTestId('stock-breakdown-filter-empty')
    expect(empty.textContent).toContain('這個分類今天沒有異動')
    expect(empty.textContent).toContain('切換上方標籤')
    // 紅線: the typo must NEVER appear.
    expect(empty.textContent).not.toContain('本筆刻')
    expect(empty.textContent).not.toContain('本時刻')
  })
})

describe('Daily · DESIGN-LOCK · 契約 4 emphasis parser edge cases (Qwen R1 STRICT Finding 5)', () => {
  it('unclosed `**bold` strips the stray markers — no literal ** in output', () => {
    renderWith([
      fixtureRow({
        verdict: '法人連買 **未閉合的標籤 收尾。',
        evidenceStrip: { institutionalStreak: { foreignStreakDays: 5 } },
      }),
    ])
    const lead = screen.getByTestId('stock-breakdown-lead')
    // 紅線: `**` markers must NEVER appear in rendered text per LOCK §「契約 4」.
    expect(lead.textContent).not.toContain('**')
    // The text content is preserved (just without the markers).
    expect(lead.textContent).toContain('法人連買')
    expect(lead.textContent).toContain('未閉合的標籤')
  })

  it('multiple stray `**` outside well-formed pairs are stripped', () => {
    renderWith([
      fixtureRow({
        verdict: '**well** ** stray **good** ** more **',
        evidenceStrip: { institutionalStreak: { foreignStreakDays: 5 } },
      }),
    ])
    const lead = screen.getByTestId('stock-breakdown-lead')
    expect(lead.textContent).not.toContain('**')
    // Both `**well**` and `**good**` parse to em.
    const ems = lead.querySelectorAll('[data-testid="stock-breakdown-lead-em"]')
    expect(ems.length).toBeGreaterThanOrEqual(2)
  })
})

// DESIGN-LOCK 契約 2 · 個股拆解 per-state 左 4px border bar must carry colour.
// The user repeatedly reported 個股拆解 rendering monochrome (every stock the
// same grey) instead of per-state colours like the Claude design. Root cause:
// in the degraded/fallback state every row was flattened to the pending label
// (→ neutral grey), ignoring each stock's today move. Nothing locked the
// per-state colours, so it regressed silently. These tests make a monochrome
// 個股拆解 fail CI. See docs/decisions / panes.jsx:1331 borderColor authority.
describe('Daily · DESIGN-LOCK · 契約 2 個股拆解 renders per-state tone colours', () => {
  // Fallback rows (AI not yet run) for stocks that moved differently today.
  function mixedFallbackRows() {
    return [
      { code: '2330', name: '台積電', rowKind: 'fallback', todayPct: 3.2, weight: 0.3 }, // 順風 → pos
      { code: '2454', name: '聯發科', rowKind: 'fallback', todayPct: -2.1, weight: 0.2 }, // 逆風 → warn
      { code: '2317', name: '鴻海', rowKind: 'fallback', todayPct: 0.3, weight: 0.2 }, // 平盤 → neutral
    ]
  }

  it('mixed up/down/flat stocks render DIFFERENT data-tone (not all grey)', async () => {
    renderWith(mixedFallbackRows())
    // Section defaults to the 今日異常 filter; switch to 全部 so every row shows.
    await userEvent.click(screen.getByText('全部'))
    const cards = screen.getAllByTestId('stock-breakdown-card')
    expect(cards.length).toBe(3)
    const tones = cards.map((c) => c.getAttribute('data-tone'))
    // The monochrome bug → every tone identical. The fix → at least 3 distinct.
    expect(new Set(tones).size).toBeGreaterThan(1)
    expect(tones).toContain('pos') // 台積電 +3.2% 順風
    expect(tones).toContain('warn') // 聯發科 −2.1% 逆風
    expect(tones).toContain('neutral') // 鴻海 +0.3% 平盤
  })

  it('each of the 5 states has its OWN distinct left-border colour (DAILY-LOCK 契約 3)', () => {
    // The user's recurring bug: on a down day EVERY stock is 熱 or 逆風, and both
    // used to collapse into warn→ink (black) → monochrome. 契約 3 requires each
    // state distinct: 順風 cta · 熱 cta-soft · 逆風 ink · 危險 negative · 穩 iron.
    const border = (tone) =>
      cssRuleBody(`.stock-breakdown-card[data-tone='${tone}']`).match(
        /border-left-color:\s*(var\([^)]+\)|#[0-9a-fA-F]{3,6})/
      )?.[1]
    const pos = border('pos')
    const hot = border('hot')
    const warn = border('warn')
    const neg = border('neg')
    const neutral = border('neutral')
    expect(pos).toMatch(/var\(--cta\b/) // 順風 橘
    expect(hot).toMatch(/var\(--cta-soft\b/) // 熱 金 (was lumped into warn→black)
    expect(warn).toMatch(/var\(--ink\b/) // 逆風 黑
    expect(neg).toMatch(/var\(--negative\b/) // 危險 深灰 (was lumped into warn→black)
    expect(neutral).toMatch(/var\(--iron\b/) // 穩 灰
    // 紅線: the 5 colours must be mutually distinct — no two states share a colour.
    expect(new Set([pos, hot, warn, neg, neutral]).size).toBe(5)
  })

  it('the per-state colour holds on ALL THREE surfaces — border, signal text, verdict word', () => {
    // Codex review: locking only the border let a mutation (熱 signal → ink) slip
    // through. 契約 3 colours the verdict word AND the signal line too, so 熱 vs
    // 逆風 vs 危險 must stay distinct on every surface, not just the border.
    const colorOf = (tone, sub) =>
      cssRuleBody(`.stock-breakdown-card[data-tone='${tone}'] .stock-breakdown-${sub}`).match(
        /\bcolor:\s*(var\([^)]+\)|#[0-9a-fA-F]{3,6})/
      )?.[1]
    // Signal line: 熱 金 · 逆風 ink-soft · 危險 negative — all different.
    expect(colorOf('hot', 'signal')).toMatch(/var\(--cta-soft\b/)
    expect(colorOf('warn', 'signal')).toMatch(/var\(--ink-soft\b/)
    expect(colorOf('neg', 'signal')).toMatch(/var\(--negative\b/)
    expect(
      new Set([colorOf('hot', 'signal'), colorOf('warn', 'signal'), colorOf('neg', 'signal')]).size
    ).toBe(3)
    // Verdict word: 順風 cta · 熱 cta-soft · 逆風 ink · 危險 negative — all different.
    expect(colorOf('pos', 'verdict-word')).toMatch(/var\(--cta\b/)
    expect(colorOf('hot', 'verdict-word')).toMatch(/var\(--cta-soft\b/)
    expect(colorOf('warn', 'verdict-word')).toMatch(/var\(--ink\b/)
    expect(colorOf('neg', 'verdict-word')).toMatch(/var\(--negative\b/)
    expect(
      new Set([
        colorOf('pos', 'verdict-word'),
        colorOf('hot', 'verdict-word'),
        colorOf('warn', 'verdict-word'),
        colorOf('neg', 'verdict-word'),
      ]).size
    ).toBe(4)
  })

  it('a down day where every stock is 熱/逆風/危險 still renders DISTINCT tones (live bug)', async () => {
    // This is the exact case the user hit: AI ran, all signals are 熱 or 逆風 (no
    // 順風), and the page went all-black. Each must now get its own tone/colour.
    renderWith([
      fixtureRow({
        code: '2330',
        name: '台積電',
        signal: '熱 · 不建議追價',
        verdict: 'AI 判定為熱',
      }),
      fixtureRow({
        code: '2454',
        name: '聯發科',
        signal: '逆風 · 留意停損',
        verdict: 'AI 判定為逆風',
      }),
      fixtureRow({
        code: '2317',
        name: '鴻海',
        signal: '危險 · 建議停損',
        verdict: 'AI 判定為危險',
      }),
    ])
    await userEvent.click(screen.getByText('全部'))
    const tones = screen
      .getAllByTestId('stock-breakdown-card')
      .map((c) => c.getAttribute('data-tone'))
    expect(tones).toContain('hot') // 熱 → 金, NOT black
    expect(tones).toContain('warn') // 逆風 → 黑
    expect(tones).toContain('neg') // 危險 → 深灰
    expect(new Set(tones).size).toBe(3) // three distinct — not monochrome
  })
})

// Qualification reads have a fixed calendar; future CI dates must not expire this synthetic source.
beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(new Date('2026-10-10T04:00:00Z'))
})
afterEach(() => vi.useRealTimers())

const TODAY = '2026-11-04'
const INCOMPLETE = '部分紀錄未完成或屬診斷資料，未列入命中率'
const UNKNOWN_DAY = '部分紀錄來源日無法確認，未列入命中率'
const UNCONFIRMED_CLOSE = '部分紀錄盤後資格無法確認，未列入命中率'
function record(overrides = {}) {
  return {
    id: 'source-1',
    date: '2026/10/30',
    marketDate: '2026/10/30',
    analysisStage: 't1-confirmed',
    analysisStatus: 'succeeded',
    aiInsight: '組合盤後分析。',
    finmindConfirmation: { status: 'confirmed', confirmedDatasets: 1 },
    changes: [{ code: '2330', name: '台積電', changePct: 0, todayPnl: 0 }],
    stockSignalMeta: {
      contractEnabled: true,
      targetCount: 1,
      validCount: 1,
      source: 'ai-stock-signals-batched',
    },
    stockBreakdownRows: [
      { code: '2330', name: '台積電', signal: '穩 · 按計畫檢查', rowKind: 'ai', todayPct: 0 },
    ],
    eventAssessments: [{ correct: true, summary: '台積電 2330 私密逐項評語' }, { correct: false }],
    ...overrides,
  }
}
const project = (history, serverToday = TODAY) =>
  composeDailyHitRateHistory({ history, serverToday })
function transport(pid, value, status = 'confirmed', requestId = 1) {
  const selected = { portfolioId: pid, status: 'confirmed', value, requestId, dataVersion: 1 }
  return {
    activePortfolioId: pid,
    fields: {
      analysisHistory: {
        portfolioId: pid,
        selected,
        latestAttempt: {
          portfolioId: pid,
          status,
          requestId,
          reason: 'read',
          selectedRequestId: requestId,
          selectedDataVersion: 1,
        },
      },
    },
  }
}
function tree({
  pid = 'me',
  readings = transport(pid, [record()]),
  report = null,
  viewMode = 'retail',
  serverToday = TODAY,
} = {}) {
  return (
    <PortfolioPanelsProvider
      data={{ dashboard: { portfolioReadings: readings, marketPriceSync: { serverToday } } }}
      actions={{}}
    >
      <DailyReportPanel
        dailyReport={report}
        analysisHistory={[]}
        holdings={[]}
        newsEvents={[]}
        operatingContext={{ portfolio: { id: pid } }}
        viewMode={viewMode}
        weeklyHitRate={80}
        weeklyHitRateBreakdown={{ hits: 4, total: 5 }}
      />
    </PortfolioPanelsProvider>
  )
}
afterEach(() => {
  cleanup()
  window.history.replaceState({}, '', '/portfolio/me/daily')
})

describe('DAILY LOCK 9 — admitted projection', () => {
  it('uses item scoring first, preserves fraction precision, zero and null', async () => {
    const p = await project([
      record(),
      record({
        id: 'two',
        date: '2026/10/29',
        marketDate: '2026/10/29',
        eventAssessments: [],
        hitRate: '2/3',
      }),
      record({
        id: 'zero',
        date: '2026/10/28',
        marketDate: '2026/10/28',
        eventAssessments: [],
        hitRate: '0%',
      }),
      record({
        id: 'null',
        date: '2026/10/27',
        marketDate: '2026/10/27',
        eventAssessments: [],
        hitRate: null,
      }),
    ])
    expect(p.rows.map((x) => (x.rate === null ? null : Math.round(x.rate)))).toEqual([
      50,
      67,
      0,
      null,
    ])
    expect(p.rows[1].rate).toBeCloseTo(66.666666667)
    expect(p.scoredCount).toBe(3)
    expect(p.mean).toBe(39)
    expect(p.rows[0]).toMatchObject({
      hitCount: 1,
      scoredCount: 2,
      source: 'assessments',
      label: '2026-10-30(Fri)',
    })
    expect(p.rows[1]).toMatchObject({ source: 'summary', hitCount: null, scoredCount: null })
  })
  it.each([
    ['diagnostic', { historyVisibility: 'diagnostic' }, INCOMPLETE],
    ['pending', { analysisStatus: 'pending' }, INCOMPLETE],
    ['running', { analysisStatus: 'running' }, INCOMPLETE],
    ['date conflict', { date: '2026/10/29' }, UNKNOWN_DAY],
    [
      'only createdAt',
      { date: null, marketDate: null, createdAt: '2026-10-30T15:00:00Z' },
      UNKNOWN_DAY,
    ],
    ['invalid date', { date: '2026/02/31', marketDate: '2026/02/31' }, UNKNOWN_DAY],
    ['weekend', { date: '2026/11/01', marketDate: '2026/11/01' }, UNKNOWN_DAY],
    ['future', { date: '2026/11/05', marketDate: '2026/11/05' }, UNKNOWN_DAY],
    ['no close proof', { finmindConfirmation: null }, UNCONFIRMED_CLOSE],
  ])('blocks %s without publishing its numbers', async (_, change, limitation) => {
    const p = await project([record(change)])
    expect(p.rows).toEqual([])
    expect(p.resolvedTradingDay).toBeNull()
    expect(p.limitations).toEqual([limitation])
    expect(p.rawCount).toBe(1)
  })
  it('classifies pending with bad date once; suppresses blocked siblings of admitted dates', async () => {
    expect(
      (await project([record({ analysisStatus: 'pending', date: 'bad', marketDate: 'bad' })]))
        .limitations
    ).toEqual([INCOMPLETE])
    const p = await project([
      record({ analysisStatus: 'pending' }),
      record({ finmindConfirmation: null }),
      record(),
    ])
    expect(p.rows).toHaveLength(1)
    expect(p.limitations).toEqual([])
  })
  it('retains all applicable reason classes on a fully blocked date in table order', async () => {
    const p = await project([
      record({ analysisStatus: 'pending' }),
      record({ marketDate: '2026/10/29' }),
      record({ finmindConfirmation: null }),
    ])
    expect(p.limitations).toEqual([INCOMPLETE, UNKNOWN_DAY, UNCONFIRMED_CLOSE])
  })
  it.each([
    ['t0-preliminary', '初步'],
    ['t1-confirmed', '已確認'],
    ['legacy', '歷史紀錄'],
    [undefined, '歷史紀錄'],
  ])('stage %s and DATA_ONLY labels', async (stage, label) => {
    expect((await project([record({ analysisStage: stage })])).rows[0].status).toBe(label)
    const data = record({
      analysisStage: stage,
      analysisStatus: 'failed',
      aiInsight: '',
      aiError: 'failed',
      stockSignalMeta: null,
    })
    expect((await project([data])).rows[0].status).toBe(`${label} · 盤後數值完整，AI 分析失敗`)
  })
  it('dedupes by canonical tier before stage, preserving input order', async () => {
    const p = await project([
      record({
        id: 'summary',
        analysisStage: 't1-confirmed',
        stockSignalMeta: null,
        stockBreakdownRows: [],
        hitRate: 90,
        eventAssessments: [],
      }),
      record({ id: 'full', analysisStage: 't0-preliminary' }),
    ])
    expect(p.rows).toHaveLength(1)
    expect(p.rows[0]).toMatchObject({ status: '初步', rate: 50 })
  })
  it('finds maximum complete source date independently of order and score', async () => {
    const p = await project([
      record({ date: '2026/10/29', marketDate: '2026/10/29' }),
      record({ eventAssessments: [], hitRate: null }),
    ])
    expect(p.resolvedTradingDay).toBe('2026-10-30')
    expect(p.isFallback).toBe(true)
    expect(p.fallbackLag).toBe(3)
  })
  it('weekend resolves naturally without a false stale suffix', async () => {
    const p = await project([record()], '2026-11-01')
    expect(p.resolvedTradingDay).toBe('2026-10-30')
    expect(p.isFallback).toBe(false)
    expect(p.fallbackLag).toBe(0)
  })
  it('admission precedes cap, but real normalization does not recover entry 31', async () => {
    const blocked = Array.from({ length: 30 }, (_, i) =>
      record({
        id: 200 - i,
        date: `2026/07/${String(i + 1).padStart(2, '0')}`,
        marketDate: `2026/07/${String(i + 1).padStart(2, '0')}`,
        analysisStatus: 'pending',
      })
    )
    expect((await project([...blocked, record()])).rows).toHaveLength(1)
    const window = normalizeAnalysisHistoryEntries([
      ...blocked,
      record({ id: 99, date: '2026/06/30', marketDate: '2026/06/30' }),
    ])
    expect(window).toHaveLength(30)
    const p = await project(window)
    expect(p.rows).toEqual([])
    expect(p.rawCount).toBe(30)
  })
  it('caps at 30 admitted dates, including unscorable records', async () => {
    const dates = []
    for (
      let d = new Date('2026-07-01T00:00:00Z');
      dates.length < 31;
      d.setUTCDate(d.getUTCDate() + 1)
    ) {
      if (d.getUTCDay() !== 0 && d.getUTCDay() !== 6) dates.push(d.toISOString().slice(0, 10))
    }
    const p = await project(
      dates.map((date, i) =>
        record({
          id: i + 1,
          date,
          marketDate: date,
          eventAssessments: [],
          hitRate: i === 0 ? null : 50,
        })
      )
    )
    expect(p.rows).toHaveLength(30)
    expect(p.rows[0].rate).toBeNull()
    expect(p.scoredCount).toBe(29)
    expect(p.rows.at(-1).date).toBe(dates[29])
  })
})

describe('DAILY LOCK 9 — true entry shell and all router variants', () => {
  it.each([
    ['me', 'retail'],
    ['9990', 'insider-compressed'],
  ])('%s waiting can open raw nonzero history despite archive masking', async (pid, viewMode) => {
    window.history.replaceState({}, '', `/portfolio/${pid}/daily`)
    render(tree({ pid, viewMode }))
    const toggle = screen.getByTestId('daily-hit-history-toggle')
    const section = screen.getByTestId('daily-hit-history-section')
    expect(section.hidden).toBe(true)
    expect(toggle.getAttribute('aria-controls')).toBe(section.id)
    await userEvent.click(toggle)
    await waitFor(() =>
      expect(within(section).getAllByTestId('daily-hit-history-row')).toHaveLength(1)
    )
    expect(window.location.pathname).toBe(`/portfolio/${pid}/daily`)
    expect(document.activeElement).toBe(within(section).getByRole('heading'))
    expect(section.textContent).toContain('截至 10/30 · 資料停在 3 個交易日前')
    expect(section.innerHTML).not.toMatch(/2330|台積電|私密逐項評語/)
    expect(screen.getAllByTestId('daily-hit-rate-chart')).toHaveLength(1)
    expect(screen.getByText('5 日命中率')).toBeTruthy()
    await userEvent.click(toggle)
    expect(section.hidden).toBe(true)
    expect(document.activeElement).toBe(toggle)
  })
  it.each(['waiting', 'partial-gate', 'partial', 'ready', 'legacy'])(
    '%s has operable same-page toggle with a composer projection',
    async (variant) => {
      const projection = await project([record()])
      render(
        <DailyReportStateRouter
          variant={variant}
          ritual={{ hitHistory: { status: 'confirmed', projection, rawCount: 1 } }}
        />
      )
      const toggle = screen.getByTestId('daily-hit-history-toggle')
      toggle.focus()
      await userEvent.keyboard('{Enter}')
      const section = screen.getByTestId('daily-hit-history-section')
      expect(section.hidden).toBe(false)
      expect(document.activeElement).toBe(within(section).getByRole('heading'))
      expect(within(section).getAllByTestId('daily-hit-history-row')).toHaveLength(1)
      toggle.focus()
      await userEvent.keyboard(' ')
      expect(section.hidden).toBe(true)
    }
  )
  it('clears previous portfolio synchronously and ignores old request selection', async () => {
    const app = render(tree())
    await userEvent.click(screen.getByTestId('daily-hit-history-toggle'))
    await screen.findByTestId('daily-hit-history-row')
    app.rerender(
      tree({ pid: '9990', viewMode: 'insider-compressed', readings: transport('me', [record()]) })
    )
    expect(screen.queryByTestId('daily-hit-history-row')).toBeNull()
    expect(screen.getByTestId('daily-hit-history-section').hidden).toBe(false)
    expect(screen.getByTestId('daily-hit-history-toggle').getAttribute('aria-expanded')).toBe(
      'true'
    )
    expect(screen.getByText('歷史命中率讀取中')).toBeTruthy()
    expect(screen.queryByTestId('daily-hit-history-empty')).toBeNull()
  })
  it('ignores a pending old-portfolio projection after switching without remounting the panel', async () => {
    const app = render(tree())
    const toggle = screen.getByTestId('daily-hit-history-toggle')
    await userEvent.click(toggle)
    await screen.findByTestId('daily-hit-history-row')
    const oldProjection = await project([record()])
    let resolveOld
    const spy = vi.spyOn(dailyComposer, 'composeDailyHitRateHistory').mockImplementation(
      () =>
        new Promise((resolve) => {
          resolveOld = resolve
        })
    )
    try {
      app.rerender(tree({ readings: transport('me', [record()], 'confirmed', 2) }))
      await waitFor(() => expect(resolveOld).toBeTypeOf('function'))
      app.rerender(
        tree({ pid: '9990', viewMode: 'insider-compressed', readings: transport('me', [record()]) })
      )
      expect(screen.getByTestId('daily-hit-history-toggle')).toBe(toggle)
      expect(screen.getByTestId('daily-hit-history-section').hidden).toBe(false)
      expect(screen.queryByTestId('daily-hit-history-row')).toBeNull()
      expect(screen.queryByTestId('daily-hit-rate-chart')).toBeNull()
      expect(screen.getByTestId('daily-hit-history-section').textContent).not.toContain('截至')
      await act(async () => {
        resolveOld(oldProjection)
      })
      expect(screen.queryByTestId('daily-hit-history-row')).toBeNull()
      expect(screen.getByText('歷史命中率讀取中')).toBeTruthy()
      app.rerender(tree({ readings: transport('me', [], 'loading', 3) }))
      expect(screen.getByTestId('daily-hit-history-toggle')).toBe(toggle)
      expect(screen.queryByTestId('daily-hit-history-row')).toBeNull()
      expect(screen.queryByTestId('daily-hit-rate-chart')).toBeNull()
      expect(screen.queryByTestId('daily-hit-history-empty')).toBeNull()
      expect(screen.getByText('歷史命中率讀取中')).toBeTruthy()
    } finally {
      spy.mockRestore()
    }
  })
  it('shows confirmed zero only after successful scoped read', async () => {
    render(tree({ readings: transport('me', []) }))
    await userEvent.click(screen.getByTestId('daily-hit-history-toggle'))
    expect((await screen.findByTestId('daily-hit-history-empty')).textContent).toBe(
      '此組合尚無歷史命中率紀錄'
    )
  })
  it.each(['loading', 'failed'])('%s without confirmed cache is not zero', async (status) => {
    render(tree({ readings: transport('me', [], status) }))
    await userEvent.click(screen.getByTestId('daily-hit-history-toggle'))
    expect(screen.queryByTestId('daily-hit-history-empty')).toBeNull()
    expect(screen.getByTestId('daily-hit-history-section').textContent).toContain(
      status === 'loading' ? '歷史命中率讀取中' : '歷史命中率讀取失敗，無可確認的歷史紀錄'
    )
  })
  it('keeps a previously confirmed cache across loading and failure, with honest AsOfLabel', async () => {
    const app = render(tree())
    await userEvent.click(screen.getByTestId('daily-hit-history-toggle'))
    await screen.findByTestId('daily-hit-history-row')
    app.rerender(tree({ readings: transport('me', [], 'loading', 2) }))
    expect(screen.getByText('歷史命中率讀取中')).toBeTruthy()
    expect(screen.getByTestId('daily-hit-history-row')).toBeTruthy()
    expect(screen.getByTestId('daily-hit-history-section').textContent).toContain(
      '截至 10/30 · 資料停在 3 個交易日前'
    )
    app.rerender(tree({ readings: transport('me', [], 'failed', 2) }))
    expect(screen.getByText('歷史命中率讀取失敗，顯示已確認的歷史紀錄')).toBeTruthy()
    expect(screen.getByTestId('daily-hit-history-section').textContent).toContain('暫時無法更新')
    expect(screen.getByTestId('daily-hit-history-section').textContent).toContain(
      '截至 10/30 · 資料停在 3 個交易日前'
    )
  })
  it('all-null admitted records remain visible; average is an em dash', async () => {
    const projection = await project([record({ eventAssessments: [], hitRate: null })])
    render(
      <DailyHitRateHistorySection
        id="history"
        expanded
        history={{ status: 'confirmed', projection, rawCount: 1 }}
      />
    )
    expect(screen.getByText('無法評分')).toBeTruthy()
    expect(screen.getByText('平均 —')).toBeTruthy()
    expect(screen.queryByTestId('daily-hit-history-empty')).toBeNull()
  })
})

describe('DAILY LOCK 9 — review counterexamples', () => {
  it.each(['waiting', 'partial-gate', 'partial', 'ready', 'legacy'])(
    'does not refocus or scroll expanded history when switching to %s',
    async (variant) => {
      const scroll = vi.fn()
      const descriptor = Object.getOwnPropertyDescriptor(Element.prototype, 'scrollIntoView')
      Object.defineProperty(Element.prototype, 'scrollIntoView', {
        configurable: true,
        value: scroll,
      })
      const panel = (value) => (
        <>
          <button type="button">Keep reading here</button>
          <DailyReportStateRouter variant={value} />
        </>
      )
      try {
        const app = render(panel(variant === 'ready' ? 'waiting' : 'ready'))
        await userEvent.click(screen.getByTestId('daily-hit-history-toggle'))
        expect(document.activeElement).toBe(
          within(screen.getByTestId('daily-hit-history-section')).getByRole('heading')
        )
        expect(scroll).toHaveBeenCalledTimes(1)
        const otherAction = screen.getByRole('button', { name: 'Keep reading here' })
        otherAction.focus()
        app.rerender(panel(variant))
        const section = screen.getByTestId('daily-hit-history-section')
        expect(section.hidden).toBe(false)
        expect(document.activeElement).toBe(otherAction)
        expect(document.activeElement).not.toBe(within(section).getByRole('heading'))
        expect(scroll).toHaveBeenCalledTimes(1)
        fireEvent.click(screen.getByTestId('daily-hit-history-toggle'))
        expect(section.hidden).toBe(true)
        expect(document.activeElement).toBe(screen.getByTestId('daily-hit-history-toggle'))
      } finally {
        if (descriptor) Object.defineProperty(Element.prototype, 'scrollIntoView', descriptor)
        else delete Element.prototype.scrollIntoView
      }
    }
  )
  it('9990 insider ready keeps exactly one legacy data action and opens history in place', async () => {
    window.history.replaceState({}, '', '/portfolio/9990/daily')
    render(tree({ pid: '9990', viewMode: 'insider-compressed', report: record() }))
    expect(screen.getAllByTestId('daily-hit-history-toggle')).toHaveLength(1)
    const toggle = screen.getByTestId('daily-hit-history-toggle')
    expect(toggle.closest('.daily-ready-meta-actions')).not.toBeNull()
    toggle.focus()
    await userEvent.keyboard('{Enter}')
    const section = screen.getByTestId('daily-hit-history-section')
    expect(section.hidden).toBe(false)
    expect(document.activeElement).toBe(within(section).getByRole('heading'))
    await waitFor(() =>
      expect(within(section).getAllByTestId('daily-hit-history-row')).toHaveLength(1)
    )
    expect(window.location.pathname).toBe('/portfolio/9990/daily')
    expect(section.innerHTML).not.toMatch(/2330|台積電|私密逐項評語/)
    fireEvent.click(toggle)
    expect(section.hidden).toBe(true)
    expect(document.activeElement).toBe(toggle)
  })
  it('restores toggle focus when collapse is activated without moving DOM focus first', async () => {
    render(tree())
    const toggle = screen.getByTestId('daily-hit-history-toggle')
    await userEvent.click(toggle)
    const section = screen.getByTestId('daily-hit-history-section')
    expect(document.activeElement).toBe(within(section).getByRole('heading'))
    fireEvent.click(toggle)
    expect(section.hidden).toBe(true)
    expect(document.activeElement).toBe(toggle)
  })
  it('renders raw-fraction mean, correct scored count, and each score source', async () => {
    const projection = await project([
      record({ id: 'fraction', eventAssessments: [], hitRate: '1/6' }),
      record({
        id: 'zero',
        date: '2026/10/29',
        marketDate: '2026/10/29',
        eventAssessments: [{ correct: false }],
      }),
      record({
        id: 'unknown',
        date: '2026/10/28',
        marketDate: '2026/10/28',
        eventAssessments: [],
        hitRate: null,
      }),
    ])
    render(
      <DailyHitRateHistorySection
        id="history"
        expanded
        history={{ status: 'confirmed', projection, rawCount: 3 }}
      />
    )
    const section = screen.getByTestId('daily-hit-history-section')
    expect(within(section).getByText('共 3 筆，可評分 2 筆')).toBeTruthy()
    // (100/6 + 0)/2 rounds to 8. Averaging displayed 17 and 0 would wrongly give 9.
    expect(within(section).getByText('平均 8%')).toBeTruthy()
    const rows = within(section).getAllByTestId('daily-hit-history-row')
    expect(within(rows[0]).getByText('17%')).toBeTruthy()
    expect(within(rows[0]).getByText('摘要紀錄，無逐項核對')).toBeTruthy()
    expect(within(rows[1]).getByText('0%')).toBeTruthy()
    expect(within(rows[1]).getByText('命中數 0 ÷ 可評分項數 1')).toBeTruthy()
    expect(within(rows[2]).getByText('無法評分')).toBeTruthy()
  })
  it('renders blocked nonzero history and every applicable limitation without claiming zero', async () => {
    render(
      tree({
        readings: transport('me', [
          record({ id: 'unfinished', analysisStatus: 'pending' }),
          record({ id: 'bad-source', date: '2026/10/29', marketDate: '2026/10/28' }),
          record({
            id: 'unconfirmed',
            date: '2026/10/28',
            marketDate: '2026/10/28',
            finmindConfirmation: null,
          }),
        ]),
      })
    )
    await userEvent.click(screen.getByTestId('daily-hit-history-toggle'))
    const section = screen.getByTestId('daily-hit-history-section')
    await waitFor(() =>
      expect(within(section).getByText('歷史紀錄存在，但無可確認的完整盤後紀錄')).toBeTruthy()
    )
    for (const text of [INCOMPLETE, UNKNOWN_DAY, UNCONFIRMED_CLOSE]) {
      expect(within(section).getByText(text)).toBeTruthy()
    }
    expect(within(section).queryByTestId('daily-hit-history-empty')).toBeNull()
    expect(within(section).queryByTestId('daily-hit-history-row')).toBeNull()
    expect(within(section).queryByTestId('daily-hit-rate-chart')).toBeNull()
    expect(section.textContent).not.toContain('截至')
  })
  it('rejects an older same-portfolio projection that resolves after the confirmed replacement', async () => {
    const oldRecord = record({
      id: 'old',
      date: '2026/10/29',
      marketDate: '2026/10/29',
      eventAssessments: [{ correct: false }],
    })
    const newRecord = record({ id: 'new', eventAssessments: [{ correct: true }] })
    const oldProjection = await project([oldRecord])
    const newProjection = await project([newRecord])
    const pending = []
    const spy = vi
      .spyOn(dailyComposer, 'composeDailyHitRateHistory')
      .mockImplementation(() => new Promise((resolve) => pending.push(resolve)))
    try {
      const app = render(tree({ readings: transport('me', [oldRecord], 'confirmed', 1) }))
      await userEvent.click(screen.getByTestId('daily-hit-history-toggle'))
      await waitFor(() => expect(pending).toHaveLength(1))
      app.rerender(tree({ readings: transport('me', [newRecord], 'confirmed', 2) }))
      await waitFor(() => expect(pending).toHaveLength(2))
      await act(async () => {
        pending[1](newProjection)
      })
      const section = screen.getByTestId('daily-hit-history-section')
      expect(within(section).getByTestId('daily-hit-history-row').textContent).toContain(
        '2026-10-30(Fri)'
      )
      expect(within(section).getByText('平均 100%')).toBeTruthy()
      await act(async () => {
        pending[0](oldProjection)
      })
      expect(within(section).getByTestId('daily-hit-history-row').textContent).toContain(
        '2026-10-30(Fri)'
      )
      expect(within(section).getByText('平均 100%')).toBeTruthy()
      expect(section.textContent).not.toContain('2026-10-29(Thu)')
      expect(section.textContent).not.toContain('歷史命中率讀取中')
    } finally {
      spy.mockRestore()
    }
  })
  it('does not replace missing serverToday with the client calendar date', async () => {
    vi.setSystemTime(new Date('2026-11-04T04:00:00Z'))
    render(tree({ serverToday: null }))
    await userEvent.click(screen.getByTestId('daily-hit-history-toggle'))
    const section = screen.getByTestId('daily-hit-history-section')
    await waitFor(() =>
      expect(within(section).getByText('歷史紀錄存在，但無可確認的完整盤後紀錄')).toBeTruthy()
    )
    expect(within(section).getByText(UNKNOWN_DAY)).toBeTruthy()
    expect(within(section).queryByTestId('daily-hit-history-row')).toBeNull()
    expect(within(section).queryByTestId('daily-hit-history-empty')).toBeNull()
    expect(section.textContent).not.toContain('截至')
  })

  it('renders without readings and without a selected portfolio', () => {
    render(
      <PortfolioPanelsProvider data={{ dashboard: { portfolioReadings: null } }} actions={{}}>
        <DailyReportPanel holdings={[]} newsEvents={[]} analysisHistory={[]} />
      </PortfolioPanelsProvider>
    )
    expect(screen.getByTestId('daily-panel')).toBeTruthy()
    expect(screen.getByTestId('daily-hit-history-toggle')).toBeTruthy()
    expect(screen.getByTestId('daily-hit-history-section').hidden).toBe(true)
  })
  it.each(['ready', 'partial', 'partial-gate', 'legacy'])(
    'keeps the %s history toggle in its action row',
    (variant) => {
      render(<DailyReportStateRouter variant={variant} />)
      const toggle = screen.getByTestId('daily-hit-history-toggle')
      expect(
        toggle.closest(
          '.daily-ready-action-row, .daily-partial-action-row, .daily-ready-meta-actions'
        )
      ).not.toBeNull()
    }
  )
  it('walks across the new year and the exchange New Year holiday', async () => {
    const source = record({ date: '2025/12/31', marketDate: '2025/12/31' })
    const holiday = await project([source], '2026-01-01')
    expect(holiday.rows[0].label).toBe('2025-12-31(Wed)')
    expect(holiday).toMatchObject({
      resolvedTradingDay: '2025-12-31',
      isFallback: false,
      fallbackLag: 0,
    })
    const later = await project([source], '2026-01-05')
    expect(later).toMatchObject({
      resolvedTradingDay: '2025-12-31',
      isFallback: true,
      fallbackLag: 2,
    })
    const rejectedHoliday = await project(
      [record({ date: '2026/01/01', marketDate: '2026/01/01' })],
      '2026-01-05'
    )
    expect(rejectedHoliday.rows).toEqual([])
    expect(rejectedHoliday.limitations).toEqual([UNKNOWN_DAY])
  })
  it.each(['window-exhausted', 'invalid-request', 'read-error', 'invalid-snapshot'])(
    'does not invent an as-of date for walk-back %s',
    async (status) => {
      const spy = vi.spyOn(snapshotWalkback, 'readLatestAvailableSnapshot').mockResolvedValue({
        status,
        snapshot: null,
        resolvedDate: null,
        isFallback: false,
        scannedDates: [],
      })
      try {
        const projection = await project([record()])
        expect(projection.resolvedTradingDay).toBeNull()
        expect(projection.isFallback).toBe(false)
        expect(projection.fallbackLag).toBe(0)
      } finally {
        spy.mockRestore()
      }
    }
  )
  it('copies only the admitted history projection with full source dates, and no unconfirmed loading numbers', async () => {
    const source = record()
    const blocked = record({
      id: 'unfinished',
      date: '2026/10/29',
      marketDate: '2026/10/29',
      analysisStatus: 'running',
      hitRate: 99,
    })
    const history = [source, blocked]
    const projection = await project(history)
    const confirmed = composeDailyReportRitual({
      dailyReport: source,
      analysisHistory: history,
      hitHistoryProjection: projection,
    })
    expect(confirmed.copyText.split('\n').find((line) => line.startsWith('命中率：'))).toBe(
      '命中率：2026-10-30(Fri) 50%'
    )
    const loading = composeDailyReportRitual({
      dailyReport: source,
      analysisHistory: history,
      hitHistoryProjection: { rows: [] },
    })
    expect(loading.copyText).not.toContain('命中率：')
  })
})

// 契約 10：五種 variant 都從真入口（DailyReportPanel → router auto）進入。
const RETIRED_DAILY_COPY = JSON.parse(
  readFileSync(resolve(process.cwd(), 'config/no-promise-copy-retired.json'), 'utf8')
).entries
// 執行期帶入的值（U+FFFC）兩側各自比對；太短的片段交給 check:no-promise-copy 的整句規則。
const RETIRED_PROMISE_PIECES = RETIRED_DAILY_COPY.filter(
  (entry) => entry.mark === '承諾' && !entry.kept
).flatMap((entry) =>
  entry.text
    .split('￼')
    .map((piece) => piece.trim())
    .filter((piece) => piece.length >= 5)
)
const NOT_RECEIVED = '目前沒有可顯示的最新收盤分析。'
const NO_CONCLUSION = '收盤分析目前沒有 AI 結論。'
const NOT_FINAL = '這份不是完整的資料確認版。'
const contract10Props = {
  operatingContext: { portfolio: { id: 'me' }, portfolioLabel: '我的組合' },
  analysisHistory: [],
  newsEvents: [],
  setDailyExpanded: () => {},
  runDailyAnalysis: () => {},
  setTab: () => {},
  setExpandedNews: () => {},
  strategyBrain: {},
}
const partialReport = (overrides = {}) => ({
  id: 'contract10-partial',
  date: '2026/04/26',
  time: '14:40',
  analysisStage: 't0-preliminary',
  changes: [{ code: '2330', name: '台積電', changePct: 3.2, todayPnl: 0 }],
  anomalies: [],
  eventCorrelations: [],
  eventAssessments: [],
  needsReview: [],
  ...overrides,
})
const readyReport = (overrides = {}) => ({
  ...partialReport(),
  id: 'contract10-ready',
  analysisStage: 't1-confirmed',
  analysisStatus: 'succeeded',
  aiInsight: '今日收盤摘要：先確認事件，再看風險。',
  stockSignalMeta: { contractEnabled: true, targetCount: 1, validCount: 1 },
  stockBreakdownRows: [
    { code: '2330', name: '台積電', signal: '穩 · 按計畫檢查', rowKind: 'signal' },
  ],
  ...overrides,
})
const renderDaily = (props = {}) =>
  render(<DailyPanelEntry {...contract10Props} dailyReport={null} {...props} />)
const spoken = () => screen.getByTestId('daily-live-region').textContent
const everyPageString = (container) =>
  [
    container.textContent,
    ...[...container.querySelectorAll('[aria-label],[title]')].flatMap((node) => [
      node.getAttribute('aria-label') || '',
      node.getAttribute('title') || '',
    ]),
  ].join('\n')

describe('DAILY LOCK 10 — 只說現況，不承諾', () => {
  beforeEach(() => {
    window.localStorage.clear()
    window.history.replaceState({}, '', '/portfolio/me/daily')
  })
  afterEach(() => {
    cleanup()
    vi.unstubAllGlobals()
  })

  const VARIANTS = [
    {
      name: 'waiting',
      props: {},
      testId: 'daily-waiting-state',
      says: [
        NOT_RECEIVED,
        '現有資料不足以顯示判斷。',
        '尚未收到可用資料',
        '尚未收到可用結果',
        '沒有可顯示的判斷對照。',
        '沒有可顯示的課責紀錄。',
        '可以先把今天的成交補登好',
        '沒有可顯示的之前報告。',
        '距離下列時間 · 倒數',
      ],
      live: NOT_RECEIVED,
    },
    {
      name: 'partial',
      props: { dailyReport: partialReport() },
      testId: 'daily-partial-state',
      says: [
        '不是完整確認版。',
        '這份不是完整的資料確認版。可按下方按鈕開始 AI 分析。 最新一份報告只有資料確認版可輸出 PDF，且須有 AI 內容。',
        '已有報告內容',
        '可手動開始',
        '📈 收盤快版 · 資料確認尚未完成',
        '目前沒有列出值得看的事。',
        '可以從這裡手動開始 AI 分析。',
        '沒有可顯示的本週課責紀錄',
        '沒有可顯示的預備分析',
        '先看已有的部分，再決定要不要花 8 分鐘。',
        '今日儀式 · 可手動開始',
      ],
      live: NO_CONCLUSION,
    },
    {
      name: 'partial-gate',
      props: { dailyReport: partialReport(), morningNote: { date: '2026/04/26' } },
      testId: 'daily-partial-accuracy-gate-slot',
      says: [
        '準確性閘門未通過，原因見下方說明。',
        '狀態見下方',
        '準確性閘門未通過',
        '目前沒有列出值得看的事。',
        NOT_FINAL,
        '今日儀式 · 尚未完成',
      ],
      live: NO_CONCLUSION,
    },
    {
      name: 'ready',
      props: { dailyReport: readyReport() },
      testId: 'daily-ready-state',
      says: ['✅ 資料確認版已產出', '帶一份今日報告走。'],
      live: '已有收盤分析：2026/04/26。',
    },
    {
      name: 'legacy (analyzing)',
      props: { dailyReport: partialReport(), analyzing: true, analyzeStep: 'AI 策略分析中...' },
      testId: 'daily-panel',
      says: [
        '不是完整確認版。',
        NOT_FINAL,
        '有 AI 判定的檔數',
        '先別動 · 尚未收到',
        '半套 · 不是完整確認版',
        'AI 正在分析持股、事件與市場變化',
        '報告內沒有資料',
      ],
      live: 'AI 正在整理收盤資料：AI 策略分析中...。',
    },
    {
      name: 'legacy (insider-compressed ready)',
      props: { dailyReport: readyReport(), viewMode: 'insider-compressed' },
      testId: 'daily-panel',
      says: ['盤後兩步驟。'],
      live: '已有收盤分析：2026/04/26。',
    },
  ]
  it.each(VARIANTS)('$name：畫面、屬性與報讀都只說現況', ({ props, testId, says, live }) => {
    const { container } = renderDaily(props)
    expect(screen.getByTestId(testId)).toBeTruthy()
    const page = everyPageString(container)
    for (const sentence of says) expect(page).toContain(sentence)
    expect(spoken()).toBe(live)
    const leaked = RETIRED_PROMISE_PIECES.filter((piece) => page.includes(piece))
    expect(leaked).toEqual([])
  })

  it('報讀跟著畫面退回的那份報告，不讀空的 dailyReport prop', () => {
    renderDaily({ dailyReport: null, analysisHistory: [readyReport({ date: '2026/04/24' })] })
    expect(screen.getByTestId('daily-ready-state').textContent).toContain('今日收盤摘要')
    expect(spoken()).toBe('已有收盤分析：2026/04/24。')
  })

  it('報讀跟著使用者選的封存，不讀當日那份', () => {
    window.history.replaceState({}, '', '/portfolio/me/daily?date=2026-04-24')
    renderDaily({
      dailyReport: partialReport(),
      analysisHistory: [partialReport(), readyReport({ id: 'archive', date: '2026/04/24' })],
    })
    expect(screen.getByTestId('daily-ready-state')).toBeTruthy()
    expect(spoken()).toBe('已有收盤分析：2026/04/24。')
  })

  it('畫面有錯誤卡才靜音', () => {
    const { container } = renderDaily({
      dailyReport: partialReport({ aiError: { message: 'backend failed' } }),
    })
    expect(within(container).getByRole('alert').textContent).toContain('有一次 AI 分析沒有完成')
    expect(spoken()).toBe('')
  })

  it.each([
    ['授權', { message: 'unauthorized' }],
    ['額度', { message: 'quota exceeded' }],
    ['逾時', { message: 'timeout' }],
    ['輸入安全', { message: 'blocked prompt-injection' }],
  ])('%s錯誤印閘門卡、沒有 alert，報讀照說現況', (_label, aiError) => {
    renderDaily({ dailyReport: partialReport({ aiError }) })
    expect(screen.queryByTestId('daily-analysis-error')).toBeNull()
    expect(spoken()).toBe(NO_CONCLUSION)
  })

  it('waiting 不印錯誤卡，所以不靜音', () => {
    renderDaily({
      dailyReport: { id: 'w', date: '2026/04/26', aiError: { message: 'backend failed' } },
    })
    expect(screen.getByTestId('daily-waiting-state')).toBeTruthy()
    expect(screen.queryByTestId('daily-analysis-error')).toBeNull()
    expect(spoken()).toBe(NOT_RECEIVED)
  })

  it('預覽事件的件數等於畫面印的列數', () => {
    const previewEvents = Array.from({ length: 7 }, (_, index) => ({
      tag: '事件',
      body: `預覽內容 ${index + 1}`,
    }))
    renderDaily({ dailyReport: partialReport(), previewEvents })
    const rows = within(screen.getByTestId('daily-partial-preview-list')).getAllByRole('listitem')
    expect(rows).toHaveLength(5)
    expect(spoken()).toBe('預覽事件共 5 件。')
  })

  it.each([
    ['waiting', { dailyReport: null }, NOT_RECEIVED],
    [
      '合規壓縮 partial',
      { dailyReport: partialReport(), viewMode: 'insider-compressed' },
      NO_CONCLUSION,
    ],
    ['ready', { dailyReport: readyReport() }, '已有收盤分析：2026/04/26。'],
  ])('%s 畫面沒印預覽事件就不說', (_label, props, live) => {
    renderDaily({ ...props, previewEvents: [{ tag: '事件', body: '預覽內容' }] })
    expect(screen.queryByTestId('daily-partial-preview-list')).toBeNull()
    expect(spoken()).toBe(live)
  })

  it.each([
    [{ status: 'checking' }, '正在檢查 FinMind 收盤後資料。'],
    [
      { status: 'waiting', confirmation: { pendingCodes: ['2330', '2308'] } },
      '已檢查，仍有 2 檔尚未完成資料確認。',
    ],
    [{ status: 'waiting' }, '已檢查，尚未完成資料確認。'],
    [{ status: 'cooldown' }, '為了避免重複打 API，這次沒有再檢查。'],
    [{ status: 'error' }, '自動檢查 FinMind 日終資料時發生問題，這次沒有完成檢查。'],
  ])('自動確認卡 %j 只說這次檢查的結果', (state, sentence) => {
    render(<AutoConfirmCard state={state} />)
    expect(screen.getByText(sentence)).toBeTruthy()
  })

  it('沒有確認階段紀錄的舊報告不說成收盤快版', () => {
    renderDaily({ dailyReport: partialReport({ analysisStage: 'legacy' }) })
    expect(screen.getByTestId('daily-partial-state').textContent).toContain('確認狀態不明')
    expect(screen.getByTestId('daily-partial-state').textContent).not.toContain('收盤快版')
  })

  it('10.6 封存日報的舊句在印出時整句轉換，AI 寫的文字不動', () => {
    const stored = [
      ['個股判定待補（待 AI 升級補上）', '這檔沒有判定說明。'],
      ['AI 分析逾時，個股判定尚未產出 · 可在面板重試', '沒有個股 AI 判定。'],
      ['尚未跑收盤 AI · 點重新分析後補上個股判定', '沒有個股 AI 判定。'],
      ['AI 個股分析失敗，請點重試重新產出這批判定。', 'AI 個股分析失敗，沒有判定。'],
    ]
    for (const [before, after] of stored) {
      const { container, unmount } = render(
        <StockBreakdownSection
          holdings={[]}
          dailyReport={buildReport([fixtureRow({ verdict: before, verdictLine: before })])}
          acceptedRowKinds={ACCEPTED_ROW_KINDS}
        />
      )
      expect(container.textContent).not.toContain(before)
      expect(container.textContent).toContain(after)
      unmount()
      const ritual = composeDailyReportRitual({
        dailyReport: readyReport({
          changes: [{ code: '2330', name: '台積電', changePct: 1, verdict: before }],
        }),
      })
      expect(ritual.holdingActions[0].reason).toBe(after.replace(/。$/, ''))
      expect(ritual.copyText).not.toContain(before.replace(/。$/, ''))
    }
    // 舊句主要存在沒有 AI 判定的列：fallback 與錯誤列走同一支，待判定列走另一支。
    const kinds = [
      { rowKind: 'fallback', fallbackReason: 'timeout', todayPct: 0.8 },
      { signalStatus: 'legacy-missing-ai', todayPct: null },
      { rowKind: 'error', aiStatus: 'ai-batch-failed', todayPct: 1.2 },
    ]
    for (const [before, after] of stored)
      for (const kind of kinds) {
        const [row] = normalizeStockBreakdownRows(
          [],
          buildReport([
            { code: '2330', name: '台積電', verdict: before, verdictLine: before, ...kind },
          ])
        )
        expect([kind, row.verdict, row.verdictLine]).toEqual([kind, after, after])
      }
    const ruleReason =
      '今日分析未明確覆蓋此舊規則，先標記為待更新，避免在缺乏驗證時被當成仍然有效。'
    const { container } = render(
      <BrainAuditSection
        brainAudit={{ staleRules: [{ id: 'r1', text: '規則', reason: ruleReason }] }}
      />
    )
    expect(container.textContent).not.toContain('待更新')
    expect(container.textContent).toContain('先標記為未驗證')
    cleanup()
    const aiText = 'AI 說：個股判定待補（待 AI 升級補上），但先看營收。'
    renderWith([fixtureRow({ verdict: aiText })])
    expect(screen.getByTestId('stock-breakdown-section').textContent).toContain(aiText)
  })
})
