// @vitest-environment jsdom

import { cleanup, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it } from 'vitest'
import { DailyV3RitualSurface } from '../../src/components/reports/DailyV3RitualSurface.jsx'
import { normalizeDailyReportEntry } from '../../src/lib/reportUtils.js'

describe('components/DailyV3RitualSurface · v2 handoff §3.2 ritual stepper', () => {
  afterEach(() => cleanup())

  it.each(['waiting', 'partial', 'ready'])(
    '%s state renders exactly two ritual step cards and never includes 壓力測試',
    (state) => {
      render(<DailyV3RitualSurface state={state} />)

      // Per §3.2 + §5 line 239 the third step 「壓力測試」 was removed as an
      // anxiety source. The stable `data-testid="daily-ritual-step-card"`
      // (Codex Retro R2 #6) lets this assertion fail loudly if anyone
      // re-introduces a third step — even if they rename it from 壓力測試.
      const stepCards = screen.getAllByTestId('daily-ritual-step-card')
      expect(stepCards).toHaveLength(2)

      // The state-pill row keeps all three pills (waiting / partial / ready)
      // — that's just the segmented status indicator, not the stepper.
      // B-016 (full-sweep 2026-05-25): pill labels migrated from bare
      // `WAITING/PARTIAL/READY` English tokens to action-oriented
      // zh-TW labels via `RITUAL_STATE_LABELS.action`.
      expect(screen.getByText(/先別動/)).toBeInTheDocument()
      expect(screen.getByText(/半套/)).toBeInTheDocument()
      expect(screen.getByText(/齊了/)).toBeInTheDocument()
      // Belt-and-braces (Codex R1 coverage ask): the state-strip text
      // itself must not contain ANY of the bare-English tokens. Pre-
      // B-016 the strip rendered `WAITING · 等收盤` literally, so a
      // regression that re-hardcodes the old format would otherwise
      // pass the positive-only check. Scope the assertion to the
      // pill-row container to avoid colliding with `daily-waiting-
      // status` style status stamps (intentionally out of scope —
      // those still ship `meta.english`).
      const pillContainer = screen.getByText(/先別動/).closest('div')
      expect(pillContainer).not.toBeNull()
      expect(pillContainer?.textContent || '').not.toMatch(/WAITING|PARTIAL|READY/)
      expect(screen.queryByText(/^WAITING$/)).toBeNull()
      expect(screen.queryByText(/^PARTIAL$/)).toBeNull()
      expect(screen.queryByText(/^READY$/)).toBeNull()

      // Belt-and-braces against label drift: no rendered text should say 壓力測試.
      expect(screen.queryByText('壓力測試')).toBeNull()
    }
  )

  // Phase 4A-ext F1 R2 (Qwen R1 P0) — regression tests for the
  // `'20 / 20 檔'` hardcoded mock removal. Without these, the bug
  // could silently return.
  it('partial state with real stockSignalMeta renders validCount / targetCount', () => {
    render(
      <DailyV3RitualSurface state="partial" stockSignalMeta={{ validCount: 5, targetCount: 20 }} />
    )
    expect(screen.getByText('5 / 20 檔')).toBeInTheDocument()
    expect(screen.queryByText('20 / 20 檔')).toBeNull() // legacy mock must NOT return
  })

  it('partial state with missing stockSignalMeta falls back to 檔數不明', () => {
    render(<DailyV3RitualSurface state="partial" />)
    expect(screen.getByText('檔數不明')).toBeInTheDocument()
    expect(screen.queryByText('20 / 20 檔')).toBeNull()
  })

  it('partial state with targetCount=0 (empty contract) falls back to 檔數不明', () => {
    render(
      <DailyV3RitualSurface state="partial" stockSignalMeta={{ validCount: 0, targetCount: 0 }} />
    )
    expect(screen.getByText('檔數不明')).toBeInTheDocument()
  })

  // Phase 4A-ext F1 R3 (Codex R2 P1) — `validCount: 0, targetCount: 20`
  // is a REAL production state. `analysisStatus.js:44-48` classifies
  // this as `partial`; `dailyAnalysisRuntime.js:2679-2686` mints it
  // when targets exist but no signals have been written yet. The
  // surface MUST render `'0 / 20 檔'` (not fall back) to show real
  // progress. Without this test, someone could regress the condition
  // from `valid >= 0` to `valid > 0` and break the partial UX silently.
  it('partial state with zero validCount + positive targetCount renders 0 / targetCount (mid-analysis)', () => {
    render(
      <DailyV3RitualSurface state="partial" stockSignalMeta={{ validCount: 0, targetCount: 20 }} />
    )
    expect(screen.getByText('0 / 20 檔')).toBeInTheDocument()
    expect(screen.queryByText('檔數不明')).toBeNull()
    expect(screen.queryByText('20 / 20 檔')).toBeNull()
  })

  it('partial state with negative validCount falls back (Qwen R1 #2 guard)', () => {
    // Defensive: upstream bug producing -3 should not render `-3 / 20 檔`.
    render(
      <DailyV3RitualSurface state="partial" stockSignalMeta={{ validCount: -3, targetCount: 20 }} />
    )
    expect(screen.getByText('檔數不明')).toBeInTheDocument()
    expect(screen.queryByText('-3 / 20 檔')).toBeNull()
  })

  it.each([
    ['missing', undefined],
    ['null', null],
    ['empty string', ''],
    ['em-dash', '—'],
  ])(
    'PD-85 #13: renders 檔數不明 (not 0 / 5 檔) after normalizeDailyReportEntry when validCount is %s',
    (_label, badValidCount) => {
      const rawMeta = { contractEnabled: true, targetCount: 5, source: 'ai-stock-signals' }
      if (badValidCount !== undefined) rawMeta.validCount = badValidCount
      const normalized = normalizeDailyReportEntry({
        id: 'partial-bad-valid',
        date: '2026/05/20',
        analysisStage: 't0-preliminary',
        aiInsight: '摘要',
        stockSignalMeta: rawMeta,
      })
      render(<DailyV3RitualSurface state="partial" stockSignalMeta={normalized.stockSignalMeta} />)
      expect(screen.getByText('檔數不明')).toBeInTheDocument()
      expect(screen.queryByText('0 / 5 檔')).toBeNull()
    }
  )

  it('PD-85 #13: renders formatted 1,234 / 1,234 檔 after normalizeDailyReportEntry', () => {
    const normalized = normalizeDailyReportEntry({
      id: 'partial-formatted-valid',
      date: '2026/05/20',
      analysisStage: 't0-preliminary',
      aiInsight: '摘要',
      stockSignalMeta: {
        contractEnabled: true,
        targetCount: '1,234',
        validCount: '1,234',
        source: 'ai-stock-signals',
      },
    })
    render(<DailyV3RitualSurface state="partial" stockSignalMeta={normalized.stockSignalMeta} />)
    expect(screen.getByText('1,234 / 1,234 檔')).toBeInTheDocument()
  })
})
