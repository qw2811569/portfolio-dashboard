// @vitest-environment jsdom

// Audit Phase 2C E2 — resolveSelfStatement fuzz tests.
// JSDOM-rendered fuzz scenarios probing accountability edge cases.

import { cleanup, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { DailyPartialState } from '../../src/components/reports/DailyPartialState.jsx'

const dailyReport = {
  id: 'daily-partial',
  date: '2026/04/28',
  time: '13:36',
  generationMs: 2400,
  analysisStage: 'partial',
}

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

const previewEvents = [{ ord: 1, tag: '法人', body: '外資從連 3 賣轉買超 96.4 億', weight: '高' }]

function renderPartial(overrides = {}) {
  return render(
    <DailyPartialState
      dailyReport={dailyReport}
      weeklyAccountability={[]}
      analysisHistory={[]}
      weeklyHitRate={80}
      marketSnapshot={marketSnapshot}
      previewEvents={previewEvents}
      onStartAnalysis={vi.fn()}
      onReviewHoldings={vi.fn()}
      analyzing={false}
      {...overrides}
    />
  )
}

afterEach(() => {
  cleanup()
  window.history.replaceState({}, '', '/')
})

// Helper: grab just the self-statement element, not the full surface
function getSelfStatement(surface) {
  return surface.querySelector('.daily-partial-self-statement')
}

describe('Phase 2C E2 fuzz · resolveSelfStatement edge cases', () => {
  // --- Fuzz 1: all rows hit: true (no miss) → fallback line ---
  it('shows fallback when all accountability rows are hits (no miss)', () => {
    renderPartial({
      weeklyAccountability: [
        { date: '2026/05/10', claim: '看多', outcome: '漲 2%', hit: true },
        { date: '2026/05/09', claim: '看空', outcome: '跌 1%', hit: true },
      ],
    })

    const surface = screen.getByTestId('daily-partial-state')
    const stmt = getSelfStatement(surface)
    expect(stmt).toHaveTextContent('AI 不藏錯。這裡沒有可引用的誤判紀錄。')
    expect(stmt).not.toHaveTextContent('4/28 把奇鋐')
  })

  // --- Fuzz 2: all rows hit: null (unscored) → fallback line ---
  it('shows fallback when all rows are unscored (hit: null)', () => {
    renderPartial({
      weeklyAccountability: [
        { date: '2026/05/10', claim: '看多', outcome: '待觀察', hit: null },
        { date: '2026/05/09', claim: '看空', outcome: '尚無結果', hit: null },
      ],
    })

    const surface = screen.getByTestId('daily-partial-state')
    const stmt = getSelfStatement(surface)
    expect(stmt).toHaveTextContent('AI 不藏錯。這裡沒有可引用的誤判紀錄。')
    expect(stmt).not.toHaveTextContent('4/28 把奇鋐')
  })

  // --- Fuzz 3: empty judgment + result filled → fall back (tightened in R2) ---
  // Phase 2C R2 (Codex R1 P2) tightened: result-only with no usable
  // judgment is STILL fabrication (the "miss" has no cited AI claim).
  // Now falls back to honest "still accumulating" line.
  it('falls back when judgment is empty even if result is filled on a miss', () => {
    renderPartial({
      weeklyAccountability: [{ date: '2026/05/10', claim: '', outcome: '仍噴 3.2%', hit: false }],
    })

    const surface = screen.getByTestId('daily-partial-state')
    const stmt = getSelfStatement(surface)
    expect(stmt).toHaveTextContent('AI 不藏錯。這裡沒有可引用的誤判紀錄。')
    expect(stmt).not.toHaveTextContent('結果是仍噴 3.2%')
    expect(stmt).not.toHaveTextContent('4/28 把奇鋐')
    // Also shouldn't leak the sentinel value into the visible copy.
    expect(stmt).not.toHaveTextContent('尚無判斷文字')
  })

  // --- Fuzz 4: empty both → fallback ---
  it('falls back when both judgment and result are empty on a miss', () => {
    renderPartial({
      weeklyAccountability: [{ date: '2026/05/10', claim: '', outcome: '', hit: false }],
    })

    const surface = screen.getByTestId('daily-partial-state')
    const stmt = getSelfStatement(surface)
    // normalizeAccountabilityRow: judgment → '尚無判斷文字', result → '沒有結果文字'
    // hasUsableJudgment = false, hasUsableResult = false → SELF_STATEMENT_FALLBACK
    expect(stmt).toHaveTextContent('AI 不藏錯。這裡沒有可引用的誤判紀錄。')
    // The self-statement should NOT leak the normalizer sentinels
    expect(stmt).not.toHaveTextContent('尚無判斷文字')
    expect(stmt).not.toHaveTextContent('沒有結果文字')
  })

  // --- Fuzz 5: date as null → normalizeAccountabilityRow → formatDateShort → DASH ---
  it('handles null date on miss row gracefully', () => {
    renderPartial({
      weeklyAccountability: [{ date: null, claim: '看空', outcome: '仍跌 2%', hit: false }],
    })

    const surface = screen.getByTestId('daily-partial-state')
    const stmt = getSelfStatement(surface)
    // formatDateShort(null) → '' → || DASH → '—' → skipped from pieces
    expect(stmt).toHaveTextContent('AI 不藏錯')
    expect(stmt).toHaveTextContent('看空')
    expect(stmt).not.toHaveTextContent('null')
    expect(stmt).not.toHaveTextContent('undefined')
  })

  // --- Fuzz 6: date as empty string → same as null ---
  it('handles empty string date on miss row', () => {
    renderPartial({
      weeklyAccountability: [{ date: '', claim: '看多', outcome: '噴 4%', hit: false }],
    })

    const surface = screen.getByTestId('daily-partial-state')
    const stmt = getSelfStatement(surface)
    expect(stmt).toHaveTextContent('AI 不藏錯')
    expect(stmt).toHaveTextContent('看多')
    expect(stmt).not.toHaveTextContent('4/28 把奇鋐')
  })

  // --- Fuzz 7: date as invalid date string → formatDateShort behavior ---
  it('handles invalid date string on miss row', () => {
    renderPartial({
      weeklyAccountability: [{ date: 'not-a-date', claim: '看空', outcome: '仍弱 3%', hit: false }],
    })

    const surface = screen.getByTestId('daily-partial-state')
    const stmt = getSelfStatement(surface)
    // formatDateShort('not-a-date') → Invalid Date → '' → || DASH → '—' → skipped
    expect(stmt).toHaveTextContent('AI 不藏錯')
    expect(stmt).toHaveTextContent('看空')
    expect(stmt).not.toHaveTextContent('Invalid Date')
    expect(stmt).not.toHaveTextContent('NaN')
  })

  // --- Fuzz 8: empty accountabilityRows array → fallback ---
  it('shows fallback with empty accountability array', () => {
    renderPartial({
      weeklyAccountability: [],
      analysisHistory: [],
    })

    const surface = screen.getByTestId('daily-partial-state')
    const stmt = getSelfStatement(surface)
    expect(stmt).toHaveTextContent('AI 不藏錯。這裡沒有可引用的誤判紀錄。')
  })

  // --- Fuzz 9: undefined accountabilityRows → fallback ---
  it('shows fallback when accountability rows are undefined', () => {
    renderPartial({
      weeklyAccountability: undefined,
    })

    const surface = screen.getByTestId('daily-partial-state')
    const stmt = getSelfStatement(surface)
    expect(stmt).toHaveTextContent('AI 不藏錯。這裡沒有可引用的誤判紀錄。')
  })

  // --- Fuzz 10: mixed hit types, miss is deeper in array ---
  it('finds miss row even when not first in array', () => {
    renderPartial({
      weeklyAccountability: [
        { date: '2026/05/12', claim: '看多', outcome: '漲 1%', hit: true },
        { date: '2026/05/11', claim: '看空', outcome: '漲 2%', hit: false },
        { date: '2026/05/10', claim: '穩風', outcome: '持平', hit: true },
      ],
    })

    const surface = screen.getByTestId('daily-partial-state')
    const stmt = getSelfStatement(surface)
    expect(stmt).toHaveTextContent('AI 不藏錯')
    expect(stmt).toHaveTextContent('看空')
    expect(stmt).toHaveTextContent('漲 2%')
    // The self-statement should only cite the miss, not the hit rows
    expect(stmt).not.toHaveTextContent('看多')
  })

  // --- Fuzz 11: row with hit: undefined (not false) → not a miss ---
  it('does not treat hit: undefined as a miss', () => {
    renderPartial({
      weeklyAccountability: [
        { date: '2026/05/10', claim: '看多', outcome: '漲 1%', hit: undefined },
      ],
    })

    const surface = screen.getByTestId('daily-partial-state')
    const stmt = getSelfStatement(surface)
    expect(stmt).toHaveTextContent('AI 不藏錯。這裡沒有可引用的誤判紀錄。')
  })

  // --- Fuzz 12: row is not an object (primitive in array) ---
  it('handles non-object rows gracefully', () => {
    renderPartial({
      weeklyAccountability: [
        'not-an-object',
        42,
        { date: '2026/05/10', claim: '看空', outcome: '跌 3%', hit: false },
      ],
    })

    const surface = screen.getByTestId('daily-partial-state')
    const stmt = getSelfStatement(surface)
    // asRecord('not-a-object') → {} → all fields fall to defaults → skip
    // asRecord(42) → {} → same
    // Third row is valid miss
    expect(stmt).toHaveTextContent('AI 不藏錯')
    expect(stmt).toHaveTextContent('看空')
  })
})
