// @vitest-environment jsdom
// Daily ritual 3-state fuzz · JSDOM cross-state render comparison
// Phase 04-enum · Qwen audit

import { render, screen } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import { DailyWaitingState } from '../../src/components/reports/DailyWaitingState.jsx'
import { DailyPartialState } from '../../src/components/reports/DailyPartialState.jsx'
import { DailyReadyState } from '../../src/components/reports/DailyReadyState.jsx'

// ── Shared fixtures ──────────────────────────────────────────────

const yesterdayReport = {
  date: '2026/04/28',
  eventAssessments: [
    {
      code: '2330',
      name: '台積電',
      judgment: '順風 · 主升段未走完',
      today_outcome: '收 1,045',
      today_pct: 3.2,
      correct: true,
    },
    {
      code: '3017',
      name: '奇鋐',
      judgment: '熱風險 · 不建議追價',
      today_outcome: '一日噴 5%',
      today_pct: 5.4,
      correct: false,
    },
    {
      code: '2891',
      name: '中信金',
      judgment: '穩風 · 持續持有',
      today_outcome: '配息題材發酵',
      today_pct: 1.22,
      correct: true,
    },
    {
      code: '2454',
      name: '聯發科',
      judgment: '逆風 · 留意停損',
      today_outcome: '外資賣超 14 億',
      today_pct: -2.71,
      correct: true,
    },
    {
      code: '3013',
      name: '晟銘電',
      judgment: '危險 · 建議停損',
      today_outcome: '已破停損線',
      today_pct: -3.1,
      correct: true,
    },
  ],
}

const holdings = [
  { code: '2330', name: '台積電', todayPct: 3.2, weight: 0.28, signal: '順風 · 加碼有理' },
  { code: '3017', name: '奇鋐', todayPct: 5.4, weight: 0.16, signal: '熱 · 不建議追價' },
  { code: '2891', name: '中信金', todayPct: 1.22, weight: 0.18, signal: '順風 · 加碼有理' },
  { code: '2454', name: '聯發科', todayPct: -2.71, weight: 0.2, signal: '逆風 · 留意停損' },
  { code: '3013', name: '晟銘電', todayPct: -3.1, weight: 0.1, signal: '危險 · 建議停損' },
]

const dailyReport = {
  date: '2026/04/28',
  time: '13:42',
  analysisStage: 't1-confirmed',
  signalSummary: '大盤站穩季線，半導體權值股再度引領反彈。',
  aiInsight: '外資 96 億回流，連 3 日買超。',
  aggregateStats: { confidence: 0.88 },
  perfRows: holdings.slice(0, 5),
  stockBreakdownRows: holdings.slice(0, 5),
}

const weeklyAccountability = [
  { date: '2026/04/28', judgment: '熱風險 · 不建議追價', result: '奇鋐仍噴 5.4%', correct: false },
  { date: '2026/04/27', judgment: '順風 · 主升段未走完', result: '台積電站穩季線', correct: true },
  { date: '2026/04/26', judgment: '穩風 · 持續持有', result: '金融股配息延續', correct: true },
  { date: '2026/04/25', judgment: '逆風 · 留意停損', result: '聯發科跌破季線', correct: true },
  { date: '2026/04/24', judgment: '危險 · 建議停損', result: '晟銘電續弱', correct: true },
]

const previewEvents = [
  { ord: 1, tag: '法人', body: '外資從連 3 賣轉買超 96.4 億', weight: '高' },
  { ord: 2, tag: '指數', body: '加權指數站回 21,500', weight: '中' },
  { ord: 3, tag: '個股', body: '奇鋐量放大 2.3 倍', weight: '低' },
  { ord: 4, tag: '風險', body: '聯發科跌破季線', weight: '高' },
  { ord: 5, tag: '部位', body: '兩檔持倉偏離原本 thesis', weight: '中' },
]

const marketSnapshot = {
  taiexValue: 21540,
  taiexPct: 0.82,
  foreignNetBuy: 96.4,
  foreignNetBuyChange: '連 3 賣轉買',
  portfolioFloat: 18420,
  portfolioFloatPct: 0.61,
  anomalyCount: 2,
  anomalySummary: '聯發科 / 3013',
}

// ── Tests ────────────────────────────────────────────────────────

describe('3-state cross-component fuzz', () => {
  // ── 1. Kicker copy unified (Phase 4A fix) ────────────────────
  it('All 3 states render identical "每日儀式" kicker (Phase 4A unified)', () => {
    const { container: w } = render(
      <DailyWaitingState
        dailyReport={dailyReport}
        yesterdayReport={yesterdayReport}
        holdings={holdings}
      />
    )
    const { container: p } = render(
      <DailyPartialState
        dailyReport={dailyReport}
        weeklyAccountability={weeklyAccountability}
        previewEvents={previewEvents}
      />
    )
    const { container: r } = render(
      <DailyReadyState dailyReport={dailyReport} holdings={holdings} />
    )

    const waitingKicker = w.querySelector('.daily-ritual-section-kicker')?.textContent
    const partialKicker = p.querySelector('.daily-ritual-section-kicker')?.textContent
    const readyKicker = r.querySelector('.daily-ritual-section-kicker')?.textContent

    // Phase 4A R2: shared RITUAL_KICKER from dailyRitualCopy.js — all 3
    // unified on the zh-TW form `每日儀式`. R1 originally went majority
    // (`每日 ritual`); Codex + Qwen R1 review converged on flipping to
    // all-zh for locale-coherent brand voice. R1 drift now closed.
    expect(waitingKicker).toBe('收盤分析 · 每日儀式 · 約 8 分鐘')
    expect(partialKicker).toBe('收盤分析 · 每日儀式 · 約 8 分鐘')
    expect(readyKicker).toBe('收盤分析 · 每日儀式 · 約 8 分鐘')

    // Phase 4A: all 3 kickers now identical (drift closed)
    expect(waitingKicker).toBe(partialKicker)
    expect(waitingKicker).toBe(readyKicker)
  })

  // ── 2. Pullquote duplication ─────────────────────────────────
  it('WAITING + PARTIAL share identical brand pullquote string (separate const def)', () => {
    const { container: w } = render(
      <DailyWaitingState
        dailyReport={dailyReport}
        yesterdayReport={yesterdayReport}
        holdings={holdings}
      />
    )
    const { container: p } = render(
      <DailyPartialState
        dailyReport={dailyReport}
        weeklyAccountability={weeklyAccountability}
        previewEvents={previewEvents}
      />
    )

    // WAITING has 1 .editorial-pullquote; PARTIAL has 2 (self-statement + brand pullquote)
    const waitingPq = w.querySelector('.daily-waiting-pullquote')?.textContent
    const partialPq = p.querySelector('.daily-partial-pullquote')?.textContent

    expect(waitingPq).toBe('每天一次的儀式，比一天看十次的 feed 更接近真相。')
    expect(partialPq).toBe(waitingPq)
    // PARTIAL also has a SECOND .editorial-pullquote (self-statement) with different content
    const partialSelf = p.querySelector('.daily-partial-self-statement')?.textContent
    expect(partialSelf).not.toBe(waitingPq)
  })

  // ── 3. Percent parsing unified (Phase 4A R2 fix) ─────────────
  it('parseNullablePercent unifies "85%" → 85 across all consumers', async () => {
    const { parseNullablePercent } = await import('../../src/lib/numericUtils.js')
    const { parseConfidencePct } = await import('../../src/lib/dailyRitualHelpers.js')
    // Pre-Phase-4A: only READY had a local `%`-suffix branch in its
    // own numeric coercer. WAITING/PARTIAL silently lost `%` strings.
    // Phase 4A R2 (Codex R1 P1): canonical `parseNullablePercent` lives
    // in `numericUtils.js`; `parseConfidencePct` is a thin wrapper so
    // confidence call sites read self-documenting.
    expect(parseNullablePercent('85%')).toBe(85)
    expect(parseNullablePercent(' +5.4% ')).toBe(5.4)
    expect(parseConfidencePct('85%')).toBe(85)
    // Rejects: boolean, array, doubled-percent garbage
    expect(parseNullablePercent(true)).toBeNull()
    expect(parseNullablePercent([])).toBeNull()
    expect(parseNullablePercent('85%%')).toBeNull()
  })

  // ── 4. Accountability row normalizer (Phase 4A R5 — row-level cells) ──
  // Codex R4 coverage #6: pre-R5 the test relied on `.toHaveTextContent`
  // substring matches + a global ✓/✗ glyph count. A regression that
  // swaps outcomes between rows, renders the right strings in the wrong
  // row, or pairs the miss glyph with the wrong judgment would still
  // pass. R5 queries row DOM nodes and asserts per-cell content.
  it('WAITING vs PARTIAL — row-level cell assertions per state', () => {
    const { container: w } = render(
      <DailyWaitingState
        dailyReport={dailyReport}
        yesterdayReport={yesterdayReport}
        holdings={holdings}
      />
    )
    const { container: p } = render(
      <DailyPartialState
        dailyReport={dailyReport}
        weeklyAccountability={weeklyAccountability}
        previewEvents={previewEvents}
      />
    )

    // ── WAITING rows: yesterdayReport.eventAssessments ──
    const waitingRows = w.querySelectorAll('.daily-waiting-table-row')
    expect(waitingRows).toHaveLength(5)

    // Row 1: 2330 台積電 / 順風 · 主升段未走完 / 收 1,045 / +3.20% / ✓
    const r1Cells = waitingRows[0].querySelectorAll('[role="cell"]')
    expect(r1Cells).toHaveLength(5)
    expect(r1Cells[0]).toHaveTextContent('2330台積電')
    expect(r1Cells[1]).toHaveTextContent('順風 · 主升段未走完')
    expect(r1Cells[2]).toHaveTextContent('收 1,045')
    expect(r1Cells[3]).toHaveTextContent('+3.20%')
    expect(r1Cells[4]).toHaveTextContent('✓')

    // Row 2: 3017 奇鋐 / 熱風險 · 不建議追價 / 一日噴 5% / +5.40% / ✗ (the miss)
    const r2Cells = waitingRows[1].querySelectorAll('[role="cell"]')
    expect(r2Cells[0]).toHaveTextContent('3017奇鋐')
    expect(r2Cells[1]).toHaveTextContent('熱風險 · 不建議追價')
    expect(r2Cells[3]).toHaveTextContent('+5.40%')
    expect(r2Cells[4]).toHaveTextContent('✗')

    // WAITING summary header (`assessmentSummary.label` from summarizeAccountability)
    expect(w.querySelector('.daily-waiting-section-head')?.textContent).toContain('4 / 5 中')

    // ── PARTIAL rows: weeklyAccountability ──
    const partialRows = p.querySelectorAll('.daily-partial-table-row')
    expect(partialRows).toHaveLength(5)

    // Row 1: 4/28 / 熱風險 · 不建議追價 / 奇鋐仍噴 5.4% / ✗ (the miss)
    const p1Cells = partialRows[0].querySelectorAll('[role="cell"]')
    expect(p1Cells).toHaveLength(4)
    expect(p1Cells[0]).toHaveTextContent('4/28')
    expect(p1Cells[1]).toHaveTextContent('熱風險 · 不建議追價')
    expect(p1Cells[2]).toHaveTextContent('奇鋐仍噴 5.4%')
    expect(p1Cells[3]).toHaveTextContent('✗')

    // Row 2: 4/27 / 順風 · 主升段未走完 / 台積電站穩季線 / ✓
    const p2Cells = partialRows[1].querySelectorAll('[role="cell"]')
    expect(p2Cells[0]).toHaveTextContent('4/27')
    expect(p2Cells[1]).toHaveTextContent('順風 · 主升段未走完')
    expect(p2Cells[2]).toHaveTextContent('台積電站穩季線')
    expect(p2Cells[3]).toHaveTextContent('✓')

    // Hit-glyph pairing — row with miss-judgment carries ✗, row with
    // win-judgment carries ✓. Locks per-row pairing to prevent
    // "right strings in wrong row" regressions.
    expect(partialRows[0]).toHaveTextContent('熱風險')
    expect(partialRows[0]).toHaveTextContent('✗')
    expect(partialRows[1]).toHaveTextContent('順風')
    expect(partialRows[1]).toHaveTextContent('✓')
  })

  // ── 5. Status pill inconsistency ─────────────────────────────
  it('3 states produce differently formatted status pills', () => {
    const { container: w } = render(
      <DailyWaitingState
        dailyReport={dailyReport}
        yesterdayReport={yesterdayReport}
        holdings={holdings}
      />
    )
    const { container: p } = render(
      <DailyPartialState
        dailyReport={dailyReport}
        weeklyAccountability={weeklyAccountability}
        previewEvents={previewEvents}
      />
    )
    const { container: r } = render(
      <DailyReadyState dailyReport={dailyReport} holdings={holdings} />
    )

    const waitingStatus = w.querySelector('.daily-waiting-status')?.textContent
    const partialStatus = p.querySelector('.daily-partial-status')?.textContent
    const readyStatus = r.querySelector('.daily-ready-status')?.textContent

    // WAITING: "WAITING · 4/28（二）13:42" (weekday computed)
    // PARTIAL: "PARTIAL · 4/28 13:42" (no weekday)
    // READY: "READY · 4/28 13:42" (no weekday, same as PARTIAL)
    expect(waitingStatus).toMatch(/^WAITING · /)
    expect(partialStatus).toMatch(/^PARTIAL · /)
    expect(readyStatus).toMatch(/^READY · /)

    // WAITING includes weekday, PARTIAL/READY do not
    expect(waitingStatus).toContain('（')
    expect(partialStatus).not.toContain('（')
    expect(readyStatus).not.toContain('（')
  })

  // ── 6. Semi-space typo (Phase 4A fix) ───────────────────────
  it('PARTIAL conclusion typo fixed: no half-width space between 的 and 是', () => {
    const { container } = render(
      <DailyPartialState dailyReport={dailyReport} weeklyAccountability={[]} previewEvents={[]} />
    )
    const copy = container.querySelector('.daily-partial-conclusion-copy')?.textContent
    // Phase 4A: shared PARTIAL_CONCLUSION from dailyRitualCopy.js. Typo closed.
    expect(copy).toBe('先看已有的部分，再決定要不要花 8 分鐘。')
    expect(copy).not.toContain('的 是')
  })

  // ── 7. Locale unified (Phase 4A fix) ────────────────────────
  it('PARTIAL teaser label is now Chinese "僅預覽" — English "teaser only" removed', () => {
    const { container } = render(
      <DailyPartialState
        dailyReport={dailyReport}
        weeklyAccountability={weeklyAccountability}
        previewEvents={previewEvents}
      />
    )
    // Phase 4A: shared TEASER_PREVIEW_LABEL from dailyRitualCopy.js.
    expect(container).toHaveTextContent('僅預覽')
    expect(container).not.toHaveTextContent('teaser only')
  })

  // ── 8. Shared data-testid overlap ────────────────────────────
  it('All 3 states share "daily-ritual-hero" testid — ambiguous in cross-state tests', () => {
    const { container: w } = render(
      <DailyWaitingState
        dailyReport={dailyReport}
        yesterdayReport={yesterdayReport}
        holdings={holdings}
      />
    )
    const { container: p } = render(
      <DailyPartialState
        dailyReport={dailyReport}
        weeklyAccountability={weeklyAccountability}
        previewEvents={previewEvents}
      />
    )
    const { container: r } = render(
      <DailyReadyState dailyReport={dailyReport} holdings={holdings} />
    )

    // All 3 use data-testid="daily-ritual-hero" — this is intentional (shared component pattern)
    // but makes cross-state debugging harder when looking at a single page with toggle
    expect(w.querySelector('[data-testid="daily-ritual-hero"]')).toBeInTheDocument()
    expect(p.querySelector('[data-testid="daily-ritual-hero"]')).toBeInTheDocument()
    expect(r.querySelector('[data-testid="daily-ritual-hero"]')).toBeInTheDocument()
  })

  // ── 9. Hit detection unified across UI + dashboard (Phase 4A R2 F6 fix) ─
  it('resolveAccountabilityHit + dashboard scoreEntry now share `mark` semantics', async () => {
    // Pre-Phase-4A: WAITING `resolveAssessmentHit` ignored `mark` field;
    // PARTIAL `resolveHit` honoured it; `dashboardWeeklyHitRate.scoreEntry`
    // only read `correct`. Same `{ mark: '✓' }` row produced 3 different
    // verdicts depending on caller — silent cross-system drift.
    // Phase 4A R2 (Codex R1 P1 F6): one shared `resolveAccountabilityHit`
    // is consumed by both row normalizers AND dashboard scoring.
    const { resolveAccountabilityHit } = await import('../../src/lib/accountabilityRow.js')
    const { scoreEntry } = await import('../../src/lib/dashboardWeeklyHitRate.js')

    expect(resolveAccountabilityHit({ mark: '✓' })).toBe(true)
    expect(resolveAccountabilityHit({ mark: '✗' })).toBe(false)

    // Dashboard now counts `mark`-only rows (was 0 before R2)
    const score = scoreEntry({
      eventAssessments: [{ mark: '✓' }, { mark: '✗' }, { mark: '✓' }],
    })
    expect(score).toEqual({ assessmentHits: 2, assessmentTotal: 3, fallbackRate: null })
  })

  // ── 10. Empty portfolio float ────────────────────────────────
  it('WAITING shows "—" for float when holdings=[] even with valid portfolioFloat', () => {
    render(
      <DailyWaitingState
        dailyReport={dailyReport}
        yesterdayReport={yesterdayReport}
        holdings={[]}
        portfolioFloat={12840}
        portfolioFloatPct={0.42}
      />
    )
    const heroCard = screen.getByTestId('daily-waiting-countdown-card')
    const floatLabel = screen.getByText('持倉浮動')
    expect(floatLabel.nextSibling?.textContent).toBe('—')
  })

  // ── 11. Button aria-label coverage ───────────────────────────
  it('WAITING buttons lack aria-label (3/3 no label)', () => {
    const { container } = render(
      <DailyWaitingState
        dailyReport={dailyReport}
        yesterdayReport={yesterdayReport}
        holdings={holdings}
      />
    )
    const buttons = container.querySelectorAll('.daily-waiting-action-buttons button')
    expect(buttons).toHaveLength(3)
    buttons.forEach((btn) => {
      expect(btn.getAttribute('aria-label')).toBeNull()
    })
  })

  it('PARTIAL: only 1/4 buttons has aria-label (action-start)', () => {
    const { container } = render(
      <DailyPartialState
        dailyReport={dailyReport}
        weeklyAccountability={weeklyAccountability}
        previewEvents={previewEvents}
      />
    )
    const buttons = container.querySelectorAll(
      '.daily-partial-action-buttons button, .daily-partial-hero-actions button'
    )
    expect(buttons.length).toBeGreaterThanOrEqual(3)
    const withLabel = Array.from(buttons).filter((btn) => btn.getAttribute('aria-label'))
    expect(withLabel.length).toBeLessThan(buttons.length)
  })

  it('READY: export button has aria-label only via title, not aria-label', () => {
    const { container } = render(<DailyReadyState dailyReport={dailyReport} holdings={holdings} />)
    const exportBtn = container.querySelector('.daily-ready-export')
    expect(exportBtn?.getAttribute('title')).toBeTruthy()
    expect(exportBtn?.getAttribute('aria-label')).toBeNull()
  })
})
