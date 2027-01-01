// @vitest-environment jsdom

import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { DailyReportSummary } from '../../src/components/reports/DailyReportSummary.jsx'
import { redactReportForAggregateOnly } from '../../src/lib/aggregateOnlyView.js'
import { composeDailyReportRitual } from '../../src/lib/dailyReportComposer.js'
import { normalizeDailyPrintPayload } from '../../src/lib/dailyPrintPayload.js'
import { sanitizeDailyReportForHoldings } from '../../src/lib/dailyReportVisibility.js'
import { C } from '../../src/theme.js'

function buildReport(overrides = {}) {
  return {
    id: 'daily-summary',
    date: '2026/05/16',
    time: '18:40',
    totalTodayPnl: 1200,
    eventCorrelations: [],
    anomalies: [],
    needsReview: [],
    injectedKnowledgeIds: ['fa-001'],
    injectedKnowledgeItems: [
      {
        id: 'fa-001',
        title: '營收成長率解讀',
        body: '第一句。第二句。第三句需要 more 展開。',
        sourceTag: '財報分析實務',
      },
    ],
    finmindDataCount: 3,
    analysisStage: 't1-confirmed',
    analysisStageLabel: '資料確認版',
    ...overrides,
  }
}

describe('components/DailyReportSummary', () => {
  afterEach(() => {
    cleanup()
    vi.restoreAllMocks()
  })

  it('a11y: the 展開逐筆驗證 toggle is a real <button> (keyboard-operable) with aria-expanded', () => {
    // fail-on-old: the toggle used to be a non-interactive <span> inside a click-only Card, so a
    // keyboard/screen-reader user could not focus or activate it. It is now a real <button> with an
    // accessible name + aria-expanded (native Enter/Space handling in the browser).
    const onToggle = vi.fn()
    render(<DailyReportSummary report={buildReport()} expanded={false} onToggle={onToggle} />)

    const toggle = screen.getByRole('button', { name: '展開逐筆驗證明細' })
    expect(toggle).toHaveAttribute('aria-expanded', 'false')
    fireEvent.click(toggle)
    expect(onToggle).toHaveBeenCalledTimes(1)
  })

  it('a11y: the toggle reflects the expanded state in its accessible name + aria-expanded', () => {
    render(<DailyReportSummary report={buildReport()} expanded onToggle={vi.fn()} />)
    const toggle = screen.getByRole('button', { name: '收起逐筆驗證明細' })
    expect(toggle).toHaveAttribute('aria-expanded', 'true')
  })

  it('clicking the card body (not the toggle button) still toggles via the Card handler', () => {
    // The mouse convenience path is preserved: the toggle button stopPropagation only prevents a
    // DOUBLE toggle when the button itself is clicked; clicking elsewhere on the card still fires the
    // Card onClick once.
    const onToggle = vi.fn()
    render(<DailyReportSummary report={buildReport()} expanded={false} onToggle={onToggle} />)
    fireEvent.click(screen.getByText(/收盤分析/))
    expect(onToggle).toHaveBeenCalledTimes(1)
  })

  it('expands injected KB items list', () => {
    const onToggle = vi.fn()
    render(<DailyReportSummary report={buildReport()} expanded onToggle={onToggle} />)

    fireEvent.click(screen.getByRole('button', { name: '展開引用' }))

    expect(onToggle).not.toHaveBeenCalled()
    expect(screen.getByTestId('daily-kb-items-list')).toHaveTextContent('營收成長率解讀')
    expect(screen.getByText('財報分析實務')).toBeInTheDocument()
    expect(screen.getByText(/第一句。第二句。/)).toBeInTheDocument()
    expect(screen.queryByText(/第三句需要/)).not.toBeInTheDocument()

    fireEvent.click(screen.getByRole('button', { name: 'more' }))

    expect(screen.getByText(/第三句需要 more 展開。/)).toBeInTheDocument()
  })

  it('renders fallback when archive lacks injectedKnowledgeItems', () => {
    render(
      <DailyReportSummary
        report={buildReport({ injectedKnowledgeItems: undefined })}
        expanded
        onToggle={vi.fn()}
      />
    )

    fireEvent.click(screen.getByRole('button', { name: '展開引用' }))

    expect(screen.getByRole('status')).toHaveTextContent('歷史資料未保留條目')
  })

  it('SWEEP-38c: rounds tiny negative totalTodayPnl before choosing the sign', () => {
    render(
      <DailyReportSummary
        report={buildReport({ totalTodayPnl: -0.3 })}
        expanded={false}
        onToggle={vi.fn()}
      />
    )

    expect(screen.getByText('+0（沒存幾檔沒報價）')).toBeInTheDocument()
    expect(document.body.textContent || '').not.toContain('-0')
  })

  it('marks a partial today P&L with the number of holdings excluded (B6a)', () => {
    render(
      <DailyReportSummary
        report={buildReport({
          totalTodayPnl: 2000,
          missingTodayPnlCount: 5,
          pricedTodayPnlCount: 25,
        })}
        expanded={false}
        onToggle={vi.fn()}
      />
    )

    expect(screen.getByText(/\+2,000/)).toHaveTextContent('5 檔今日無報價，未計入')
  })

  it('shows 無法計算 instead of +0 when every holding lacks today P&L (B6a)', () => {
    render(
      <DailyReportSummary
        report={buildReport({
          totalTodayPnl: 0,
          missingTodayPnlCount: 5,
          pricedTodayPnlCount: 0,
        })}
        expanded={false}
        onToggle={vi.fn()}
      />
    )

    expect(screen.getByText(/無法計算/)).toHaveTextContent('5 檔今日無報價，未計入')
    expect(screen.queryByText('+0')).not.toBeInTheDocument()
  })

  it('keeps the legacy scalar fallback when completeness fields are absent', () => {
    render(
      <DailyReportSummary
        report={buildReport({ totalTodayPnl: 2000 })}
        expanded={false}
        onToggle={vi.fn()}
      />
    )

    expect(screen.getByText('+2,000（沒存幾檔沒報價）')).toBeInTheDocument()
    expect(document.body.textContent || '').not.toContain('未計入')
  })

  // B6a QA fix #1 (Qwen §3.1): a genuine flat day with SOME missing holdings must stay a real
  // signed +0 with the "未計入" disclaimer — NOT the 無法計算 path (that is reserved for
  // pricedCount===0). Pins §2 table row 4 so a future refactor can't collapse the two branches.
  it('keeps a real +0 (with 未計入 note) on a flat day that still has priced holdings (B6a)', () => {
    render(
      <DailyReportSummary
        report={buildReport({
          totalTodayPnl: 0,
          missingTodayPnlCount: 2,
          pricedTodayPnlCount: 3,
        })}
        expanded={false}
        onToggle={vi.fn()}
      />
    )

    expect(screen.getByText(/\+0/)).toHaveTextContent('2 檔今日無報價，未計入')
    expect(document.body.textContent || '').not.toContain('無法計算')
  })

  // B6a QA fix #2 (Qwen §3.3): a legacy report whose totalTodayPnl is null must render the
  // em-dash placeholder, never a fabricated +0.
  it('renders — (not +0) when a legacy report carries a null totalTodayPnl (B6a)', () => {
    render(
      <DailyReportSummary
        report={buildReport({ totalTodayPnl: null })}
        expanded={false}
        onToggle={vi.fn()}
      />
    )

    expect(screen.getByText('—')).toBeInTheDocument()
    expect(screen.queryByText('+0')).not.toBeInTheDocument()
  })

  // B6a QA fix #3 (Qwen §3.2): the 無法計算 value must render in the muted color, not up/down —
  // asserting text alone would let a future refactor restore pc(0) green/red silently.
  it('paints the 無法計算 value in the muted color, not up/down (B6a)', () => {
    render(
      <DailyReportSummary
        report={buildReport({
          totalTodayPnl: 0,
          missingTodayPnlCount: 5,
          pricedTodayPnlCount: 0,
        })}
        expanded={false}
        onToggle={vi.fn()}
      />
    )

    // jsdom normalises 8-digit hex to rgba(), so compare through a probe that
    // normalises each token the same way rather than against the raw hex string.
    const normalizeColor = (token) => {
      const probe = document.createElement('span')
      probe.style.color = token
      return probe.style.color
    }
    const valueNode = screen.getByText(/無法計算/)
    expect(valueNode.style.color).toBe(normalizeColor(C.textMute))
    expect(valueNode.style.color).not.toBe(normalizeColor(C.up))
    expect(valueNode.style.color).not.toBe(normalizeColor(C.down))
  })

  it.each([
    ['missing', undefined],
    ['null', null],
    ['empty string', ''],
    ['em-dash', '—'],
    ['decimal string 0.0001', '0.0001'],
    ['decimal 3.5', 3.5],
  ])('PD-85 #12: renders FinMind 數據筆數不明 when finmindDataCount is %s', (_label, badCount) => {
    const report = buildReport()
    if (badCount === undefined) delete report.finmindDataCount
    else report.finmindDataCount = badCount
    render(<DailyReportSummary report={report} expanded onToggle={vi.fn()} />)

    expect(screen.getByText('FinMind 數據筆數不明')).toBeInTheDocument()
    expect(screen.queryByText('0 筆 FinMind 數據')).not.toBeInTheDocument()
  })

  it('PD-85 #12: renders formatted 1,234, genuine 0, and normal 3 for finmindDataCount', () => {
    const { rerender } = render(
      <DailyReportSummary
        report={buildReport({ finmindDataCount: '1,234' })}
        expanded
        onToggle={vi.fn()}
      />
    )
    expect(screen.getByText('1,234 筆 FinMind 數據')).toBeInTheDocument()

    rerender(
      <DailyReportSummary
        report={buildReport({ finmindDataCount: 0 })}
        expanded
        onToggle={vi.fn()}
      />
    )
    expect(screen.getByText('0 筆 FinMind 數據')).toBeInTheDocument()

    rerender(
      <DailyReportSummary
        report={buildReport({ finmindDataCount: 3 })}
        expanded
        onToggle={vi.fn()}
      />
    )
    expect(screen.getByText('3 筆 FinMind 數據')).toBeInTheDocument()
  })

  describe('PD-93 A1 · legacy missing todayPnl coverage', () => {
    it.each([
      ['missing', undefined],
      ['null', null],
      ['empty string', ''],
      ['em-dash', '—'],
    ])('對照：totalTodayPnl 為 %s 且缺檔數欄時仍維持 —（不變）', (_label, badTotal) => {
      const report = buildReport()
      if (badTotal === undefined) delete report.totalTodayPnl
      else report.totalTodayPnl = badTotal
      render(<DailyReportSummary report={report} expanded={false} onToggle={vi.fn()} />)
      expect(screen.getByText('—')).toBeInTheDocument()
    })

    it('parses formatted "1,080" totalTodayPnl with complete counts as +1,080', () => {
      render(
        <DailyReportSummary
          report={buildReport({
            totalTodayPnl: '1,080',
            pricedTodayPnlCount: 2,
            missingTodayPnlCount: 0,
          })}
          expanded={false}
          onToggle={vi.fn()}
        />
      )
      expect(screen.getByText('+1,080')).toBeInTheDocument()
      expect(document.body.textContent || '').not.toContain('未計入')
    })

    it('對照：檔數齊全且今日損益為真 0 時仍維持 +0（不變）', () => {
      render(
        <DailyReportSummary
          report={buildReport({
            totalTodayPnl: 0,
            pricedTodayPnlCount: 5,
            missingTodayPnlCount: 0,
          })}
          expanded={false}
          onToggle={vi.fn()}
        />
      )
      expect(screen.getByText('+0')).toBeInTheDocument()
      expect(document.body.textContent || '').not.toContain('未計入')
      expect(document.body.textContent || '').not.toContain('沒存幾檔沒報價')
    })

    it('renders 無法計算 for legacy 20-holding all-missing report with stored 0 without mutating report', () => {
      const report = buildReport({
        totalTodayPnl: 0,
        changes: Array.from({ length: 20 }, (_, i) => ({
          code: String(2300 + i),
          name: `股${i}`,
          todayPnl: null,
        })),
      })
      const snapshot = structuredClone(report)
      render(<DailyReportSummary report={report} expanded={false} onToggle={vi.fn()} />)
      expect(screen.getByText('無法計算（20 檔今日無報價，未計入）')).toBeInTheDocument()
      expect(screen.queryByText('+0')).not.toBeInTheDocument()
      expect(report).toEqual(snapshot)
    })

    it('keeps stored total and flags 5 missing on legacy partial-missing report (non-zero and zero)', () => {
      const changes5Missing = Array.from({ length: 20 }, (_, i) => ({
        code: String(2300 + i),
        name: `股${i}`,
        todayPnl: i < 5 ? null : 110,
      }))
      const { rerender } = render(
        <DailyReportSummary
          report={buildReport({ totalTodayPnl: 1700, changes: changes5Missing })}
          expanded={false}
          onToggle={vi.fn()}
        />
      )
      expect(screen.getByText('+1,700（5 檔今日無報價，未計入）')).toBeInTheDocument()

      rerender(
        <DailyReportSummary
          report={buildReport({
            totalTodayPnl: 0,
            changes: Array.from({ length: 20 }, (_, i) => ({
              code: String(2300 + i),
              name: `股${i}`,
              todayPnl: i < 5 ? null : 0,
            })),
          })}
          expanded={false}
          onToggle={vi.fn()}
        />
      )
      expect(screen.getByText('+0（5 檔今日無報價，未計入）')).toBeInTheDocument()
    })

    it('recounts from changes when only one count field is missing', () => {
      render(
        <DailyReportSummary
          report={buildReport({
            totalTodayPnl: 1700,
            pricedTodayPnlCount: 5,
            changes: Array.from({ length: 8 }, (_, i) => ({
              code: String(2300 + i),
              name: `股${i}`,
              todayPnl: i < 3 ? null : 100,
            })),
          })}
          expanded={false}
          onToggle={vi.fn()}
        />
      )
      expect(screen.getByText('+1,700（3 檔今日無報價，未計入）')).toBeInTheDocument()
    })

    it('notes missing coverage counts when both counts and changes are absent', () => {
      render(
        <DailyReportSummary
          report={buildReport({ totalTodayPnl: 1700 })}
          expanded={false}
          onToggle={vi.fn()}
        />
      )
      expect(screen.getByText('+1,700（沒存幾檔沒報價）')).toBeInTheDocument()
    })

    it('PD-93 fix-1: renders 無法計算 for real legacy 20-row shape (change/changePct null, todayPnl: 0)', () => {
      const report = buildReport({
        totalTodayPnl: 0,
        changes: Array.from({ length: 20 }, (_, i) => ({
          code: String(2300 + i),
          name: `股${i}`,
          change: null,
          changePct: null,
          todayPnl: 0,
        })),
      })
      render(<DailyReportSummary report={report} expanded={false} onToggle={vi.fn()} />)
      expect(screen.getByText('無法計算（20 檔今日無報價，未計入）')).toBeInTheDocument()
      expect(screen.queryByText('+0')).not.toBeInTheDocument()
    })

    describe('PD-93 fix-1 M1 · composeDailyReportRitual → DailyReportSummary matches PDF', () => {
      function makePricedChanges(count, { flat = false } = {}) {
        return Array.from({ length: count }, (_, i) => ({
          code: String(2300 + i),
          name: `股${i}`,
          change: flat ? 0 : 1,
          changePct: flat ? 0 : 0.5,
          todayPnl: flat ? 0 : 100,
        }))
      }
      function makeUnquotedZeroChanges(count, start = 2400) {
        return Array.from({ length: count }, (_, i) => ({
          code: String(start + i),
          name: `缺${i}`,
          change: null,
          changePct: null,
          todayPnl: 0,
        }))
      }

      function makeUsableReport(overrides = {}) {
        return buildReport({
          analysisStatus: 'succeeded',
          aiInsight: '收盤分析完成。',
          ...overrides,
        })
      }

      it.each([
        [
          '20 all-missing legacy rows (change/changePct null, todayPnl: 0), filtered to unrelated holdings',
          makeUsableReport({
            totalTodayPnl: 0,
            changes: makeUnquotedZeroChanges(20, 2300),
          }),
          [{ code: '9999', name: '其他' }],
          '無法計算（20 檔今日無報價，未計入）',
          null,
          '20 檔今日無報價，未計入',
        ],
        [
          '15 priced + 5 missing, current holdings only hold the 15 priced stocks',
          makeUsableReport({
            totalTodayPnl: 1700,
            changes: [...makePricedChanges(15), ...makeUnquotedZeroChanges(5)],
          }),
          makePricedChanges(15).map((r) => ({ code: r.code, name: r.name })),
          '+1,700（5 檔今日無報價，未計入）',
          1700,
          '5 檔今日無報價，未計入',
        ],
        [
          '15 priced + 5 missing, current holdings only hold the 5 missing stocks',
          makeUsableReport({
            totalTodayPnl: 1700,
            changes: [...makePricedChanges(15), ...makeUnquotedZeroChanges(5)],
          }),
          makeUnquotedZeroChanges(5).map((r) => ({ code: r.code, name: r.name })),
          '+1,700（5 檔今日無報價，未計入）',
          1700,
          '5 檔今日無報價，未計入',
        ],
        [
          '20 all-priced (genuine flats), filtered to subset',
          makeUsableReport({
            totalTodayPnl: 1700,
            changes: [...makePricedChanges(15), ...makePricedChanges(5, { flat: true })],
          }),
          [{ code: '2300', name: '股0' }],
          '+1,700',
          1700,
          '',
        ],
        [
          'no counts and no changes',
          makeUsableReport({
            totalTodayPnl: 1700,
            changes: undefined,
          }),
          [{ code: '2330', name: '台積電' }],
          '+1,700（沒存幾檔沒報價）',
          1700,
          '沒存幾檔沒報價',
        ],
      ])('%s', (_label, rawReport, holdings, expectedSummary, expectedPdfPnl, expectedPdfNote) => {
        const snapshot = structuredClone(rawReport)
        const ritual = composeDailyReportRitual({
          dailyReport: rawReport,
          holdings,
          selectedDate: rawReport.date,
        })
        const pdfPayload = normalizeDailyPrintPayload({ dailyReport: rawReport, holdings })
        render(<DailyReportSummary report={ritual.report} expanded={false} onToggle={vi.fn()} />)
        expect(screen.getByText(expectedSummary)).toBeInTheDocument()
        expect(pdfPayload.totalTodayPnl).toBe(expectedPdfPnl)
        expect(pdfPayload.todayPnlCoverageNote).toBe(expectedPdfNote)
        expect(rawReport).toEqual(snapshot)
      })

      it('preserves coverage counts after redactReportForAggregateOnly without leaking stock codes', () => {
        const rawReport = buildReport({
          totalTodayPnl: 1700,
          changes: [...makePricedChanges(15), ...makeUnquotedZeroChanges(5)],
        })
        const holdings = [{ code: '2400', name: '缺0' }]
        const sanitized = sanitizeDailyReportForHoldings(rawReport, holdings)
        const redacted = redactReportForAggregateOnly(sanitized)
        render(<DailyReportSummary report={redacted} expanded={false} onToggle={vi.fn()} />)
        expect(screen.getByText('+1,700（5 檔今日無報價，未計入）')).toBeInTheDocument()
        expect(document.body.textContent || '').not.toContain('2300')
        expect(document.body.textContent || '').not.toContain('2400')
      })
    })
  })
})
