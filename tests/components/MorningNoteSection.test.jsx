// @vitest-environment jsdom
// Phase 4C F8 — null-guard against malformed morning-note payloads.
// Codex design: harden MorningNoteSection so a remote payload missing
// `sections` doesn't crash the daily panel via TypeError.

import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { MorningNoteSection } from '../../src/components/reports/MorningNoteSection.jsx'
import { buildMorningNote, renderMorningNotePlainText } from '../../src/lib/morningNoteBuilder.js'
import { buildWeeklyReportTemplate } from '../../src/lib/promptTemplateCatalog.js'
import { formatWatchlistReferenceSegment } from '../../src/lib/watchlistReference.js'

describe('components/MorningNoteSection · F8 null-guard', () => {
  afterEach(() => cleanup())

  it('returns null when morningNote is null/undefined', () => {
    const { container: c1 } = render(<MorningNoteSection morningNote={null} />)
    expect(c1.textContent).toBe('')

    const { container: c2 } = render(<MorningNoteSection morningNote={undefined} />)
    expect(c2.textContent).toBe('')
  })

  it('returns null when morningNote has no sections (does NOT crash)', () => {
    // Pre-F8: `const { sections } = morningNote` then `sections.todayEvents?.length`
    // → TypeError when sections is undefined. R1 defaults sections to {}.
    expect(() => render(<MorningNoteSection morningNote={{}} />)).not.toThrow()
    const { container } = render(<MorningNoteSection morningNote={{}} />)
    expect(container.textContent).toBe('')
  })

  it('returns null when sections is empty object (no content)', () => {
    const { container } = render(<MorningNoteSection morningNote={{ sections: {} }} />)
    expect(container.textContent).toBe('')
  })

  it('returns null when all section arrays are empty', () => {
    const { container } = render(
      <MorningNoteSection
        morningNote={{
          sections: {
            todayEvents: [],
            holdingStatus: [],
            watchlistAlerts: [],
            announcements: [],
          },
        }}
      />
    )
    expect(container.textContent).toBe('')
  })

  it('renders quiet day headline without claiming no events when events were not verified empty', () => {
    const { container } = render(
      <MorningNoteSection
        morningNote={{
          headline: '今天市場平靜',
          sections: {
            todayEvents: [],
            holdingStatus: [],
            watchlistAlerts: [],
            announcements: [],
          },
        }}
      />
    )
    expect(container.textContent).not.toBe('')
    expect(container.textContent).toContain('今天市場平靜')
    expect(container.textContent.match(/今天市場平靜/g)).toHaveLength(1)
    expect(container.textContent).not.toContain('今天沒有需要特別留意的事件')
  })

  it('D-17: never claims no events when summary exists or events are missing, and shows it only when verified empty', () => {
    const { container, rerender } = render(
      <MorningNoteSection
        morningNote={{
          headline: '甲股法說在即，乙股先看停損',
          summary: '甲股下午兩點法說，看毛利率。',
          sections: {
            todayEvents: [],
            holdingStatus: [],
            watchlistAlerts: [],
            announcements: [],
          },
        }}
      />
    )
    expect(container.textContent).toContain('甲股下午兩點法說，看毛利率。')
    expect(container.textContent).not.toContain('今天沒有需要特別留意的事件')

    rerender(
      <MorningNoteSection
        morningNote={{
          headline: '甲股法說在即',
          eventsStatus: 'missing',
          sections: {
            todayEvents: [],
            holdingStatus: [],
            watchlistAlerts: [],
            announcements: [],
          },
        }}
      />
    )
    expect(container.textContent).not.toContain('今天沒有需要特別留意的事件')

    rerender(
      <MorningNoteSection
        morningNote={{
          headline: '今天市場平靜',
          eventsStatus: 'available',
          sections: {
            todayEvents: [],
            holdingStatus: [],
            watchlistAlerts: [],
            announcements: [],
          },
        }}
      />
    )
    expect(container.textContent).toContain('今天沒有需要特別留意的事件，先看持倉與觀察清單即可。')
  })

  it('renders markdown-stripped summary cleanly when headline is absent', () => {
    const { container } = render(
      <MorningNoteSection
        morningNote={{
          summary: '# 標題\n**量縮整理** 與 [經濟日報](https://example.com) 的 `2330`\n- 靜待方向',
          sections: {
            todayEvents: [],
            holdingStatus: [],
            watchlistAlerts: [],
            announcements: [],
          },
        }}
      />
    )
    expect(container.textContent).toContain('標題')
    expect(container.textContent).toContain('量縮整理')
    expect(container.textContent).toContain('經濟日報')
    expect(container.textContent).toContain('2330')
    expect(container.textContent).toContain('靜待方向')
    expect(container.textContent).not.toContain('**')
    expect(container.textContent).not.toContain('#')
    expect(container.textContent).not.toContain('`')
    expect(container.textContent).not.toContain('https://example.com')
    expect(container.textContent).not.toContain('今天沒有需要特別留意的事件')
  })

  it('D-16: renders legacy headline, stripped summary, focusPoints and drops blank holdingStatus rows', () => {
    const { container } = render(
      <MorningNoteSection
        morningNote={{
          date: '2026/06/15',
          headline: '甲股法說在即，乙股先看停損',
          summary: '**重點甲** [中央社](https://example.com/a) `9901`\n- 留意毛利率',
          focusPoints: ['丙股量縮整理'],
          sections: {
            todayEvents: [],
            holdingStatus: [
              {
                code: '9901',
                name: '空列甲',
                price: 100,
                conviction: null,
                pillarSummary: '',
                stopLoss: null,
                stopLossDistance: null,
              },
              {
                code: '9902',
                name: '有內容乙',
                conviction: 'high',
                pillarSummary: '1/1 on_track',
                stopLossDistance: null,
              },
            ],
            watchlistAlerts: [],
            announcements: [],
          },
        }}
      />
    )
    expect(screen.getByTestId('morning-note-headline')).toHaveTextContent(
      '甲股法說在即，乙股先看停損'
    )
    expect(screen.getByTestId('morning-note-summary')).toHaveTextContent(
      '重點甲 中央社 9901 留意毛利率'
    )
    expect(screen.getByTestId('morning-note-focus-points')).toHaveTextContent('丙股量縮整理')
    expect(screen.queryByTestId('morning-note-holding-9901')).toBeNull()
    expect(screen.getByTestId('morning-note-holding-9902')).toHaveTextContent('有內容乙')
    expect(container.textContent).not.toContain('**')
    expect(container.textContent).not.toContain('`')
  })

  it('returns null only for a true zero-history missing note', () => {
    // buildMorningNoteFallbackNote yields staleStatus missing/failed + empty headline + only
    // a fallbackMessage. The parent (DashboardPanel v3 homepage) suppresses that retired copy,
    // so MorningNoteSection must render NOTHING, not a quiet-day card (Qwen PR #484 D-1/E-1).
    const { container } = render(
      <MorningNoteSection
        morningNote={{
          staleStatus: 'missing',
          loadAvailability: 'zero-history',
          headline: '',
          fallbackMessage: '今天還沒到開盤時間 · 09:00 開盤後會有早盤摘要',
          sections: {
            todayEvents: [],
            holdingStatus: [],
            watchlistAlerts: [],
            announcements: [],
          },
        }}
      />
    )
    expect(container.textContent).toBe('')
  })

  it('renders last-known-good content with a muted temporary load label', () => {
    render(
      <MorningNoteSection
        morningNote={{
          resolvedTradingDay: '2026-06-12',
          isFallback: true,
          loadAvailability: 'temporarily-unavailable',
          headline: '上一份晨報',
          sections: {
            todayEvents: [{ title: '台積電法說會' }],
            holdingStatus: [],
            watchlistAlerts: [],
            announcements: [],
          },
        }}
      />
    )

    expect(screen.getByText('台積電法說會')).toBeInTheDocument()
    expect(screen.getByText(/每日交易備忘 — 截至 6\/12/)).toHaveTextContent(
      '每日交易備忘 — 截至 6/12 · 暫時無法載入'
    )
    expect(screen.getByText('· 暫時無法載入')).toHaveStyle({ opacity: '0.72' })
  })

  it('renders card when at least one section has content', () => {
    render(
      <MorningNoteSection
        morningNote={{
          sections: {
            todayEvents: [{ title: '台積電法說會', pillar: '營收' }],
            holdingStatus: [],
            watchlistAlerts: [],
            announcements: [],
          },
        }}
      />
    )
    // Section heading present — the morning note card actually rendered
    expect(screen.getByText(/今晨備忘|今早備忘|Morning|備忘/i)).toBeInTheDocument()
  })

  it('does not render a fake +0.0% stop-loss distance when the built note has no stop loss', () => {
    const morningNote = buildMorningNote({
      holdings: [{ code: '2330', name: '台積電', price: 950 }],
      theses: [{ stockId: '2330', conviction: 'high' }],
      today: '2026/06/20',
    })

    expect(morningNote.sections.holdingStatus[0].stopLossDistance).toBeNull()

    render(<MorningNoteSection morningNote={morningNote} />)

    const row = screen.getByTestId('morning-note-holding-2330')
    expect(row).toHaveTextContent('台積電')
    expect(row).not.toHaveTextContent('距停損 +0.0%')
    expect(row).not.toHaveTextContent('距停損')
  })

  it('keeps a real zero stop-loss distance visible', () => {
    const morningNote = buildMorningNote({
      holdings: [{ code: '2330', name: '台積電', price: 950 }],
      theses: [{ stockId: '2330', stopLoss: 950 }],
      today: '2026/06/20',
    })

    expect(morningNote.sections.holdingStatus[0].stopLossDistance).toBe(0)

    render(<MorningNoteSection morningNote={morningNote} />)

    expect(screen.getByTestId('morning-note-holding-2330')).toHaveTextContent('距停損 +0.0%')
  })

  it('renders a dated manual watchlist price as provenance beside the distance', () => {
    const morningNote = buildMorningNote({
      watchlist: [
        {
          code: '2454',
          name: '聯發科',
          entryPrice: 100,
          currentPrice: 102,
          asOf: '2026-07-18',
        },
      ],
      today: '2026/07/20',
    })

    render(<MorningNoteSection morningNote={morningNote} />)

    const alert = screen.getByText(/^聯發科\(2454\) 接近進場價/)
    expect(alert).toHaveTextContent(
      '聯發科(2454) 接近進場價 100（距離 +2.0% · 手動參考價102（截至 2026-07-18，偏舊））'
    )
    expect(alert).toHaveTextContent('手動參考價')
    expect(alert).toHaveTextContent('截至 2026-07-18')
    expect(alert).toHaveTextContent('偏舊')
    expect(alert.textContent).not.toMatch(/（距離 \+2\.0%）$/)
  })

  it('labels an undated manual watchlist price as stale without inventing a date', () => {
    const morningNote = buildMorningNote({
      watchlist: [
        {
          code: '3037',
          name: '欣興',
          entryPrice: 100,
          currentPrice: 98,
        },
      ],
      today: '2026/07/20',
    })

    render(<MorningNoteSection morningNote={morningNote} />)

    const alert = screen.getByText(/^欣興\(3037\) 接近進場價/)
    expect(alert).toHaveTextContent(
      '欣興(3037) 接近進場價 100（距離 -2.0% · 手動參考價98（截至 日期未記錄，偏舊））'
    )
    expect(alert).toHaveTextContent('手動參考價98')
    expect(alert).toHaveTextContent('截至 日期未記錄')
    expect(alert).toHaveTextContent('偏舊')
    expect(alert.textContent).not.toMatch(/（距離 -2\.0%）$/)
  })

  it('does not claim present-tense proximity when a malformed alert has no reference price', () => {
    render(
      <MorningNoteSection
        morningNote={{
          sections: {
            watchlistAlerts: [
              {
                code: '2317',
                name: '鴻海',
                entryPrice: 100,
                distance: 0.5,
              },
            ],
          },
        }}
      />
    )

    const alert = screen.getByText(/^鴻海\(2317\)/)
    expect(alert).toHaveTextContent('鴻海(2317) 進場價 100（報價未取得）')
    expect(alert).not.toHaveTextContent('接近')
    expect(alert).not.toHaveTextContent('距離')
    expect(alert).not.toHaveTextContent('undefined')
  })

  it('keeps the canonical reference segment byte-identical across all three surfaces', () => {
    const row = {
      code: '2454',
      name: '聯發科',
      entryPrice: 100,
      currentPrice: 102,
      asOf: '2026-07-18',
      distance: 2,
    }
    const referenceSegment = formatWatchlistReferenceSegment(row)
    const weeklyPrompt = buildWeeklyReportTemplate({ watchlist: [row] })
    const plainText = renderMorningNotePlainText({
      date: '2026/07/20',
      sections: { watchlistAlerts: [row] },
    })

    const { container } = render(
      <MorningNoteSection morningNote={{ sections: { watchlistAlerts: [row] } }} />
    )

    expect(referenceSegment).toBe('手動參考價102（截至 2026-07-18，偏舊）')
    expect(weeklyPrompt).toContain(referenceSegment)
    expect(plainText).toContain(referenceSegment)
    expect(container.textContent).toContain(referenceSegment)
  })

  // buildWatchlistAlerts strips priceSource, so this directly tests the render-surface contract.
  it('directly keeps a positive market reference byte-identical across all three surfaces', () => {
    const row = {
      code: '2330',
      name: '台積電',
      entryPrice: 1450,
      currentPrice: 1500,
      asOf: '2026-07-18',
      distance: 3.45,
      priceSource: 'market',
    }
    const referenceSegment = formatWatchlistReferenceSegment(row)
    const weeklyPrompt = buildWeeklyReportTemplate({ watchlist: [row] })
    const plainText = renderMorningNotePlainText({
      date: '2026/07/20',
      sections: { watchlistAlerts: [row] },
    })

    const { container } = render(
      <MorningNoteSection morningNote={{ sections: { watchlistAlerts: [row] } }} />
    )

    expect(referenceSegment).toBe('收盤價1500（截至 2026-07-18）')
    expect(weeklyPrompt).toContain(referenceSegment)
    expect(plainText).toContain(referenceSegment)
    expect(container.textContent).toContain(referenceSegment)
  })

  it('rejects market plus zero across the helper and all three direct render surfaces', () => {
    const row = {
      code: '2330',
      name: '台積電',
      entryPrice: 1450,
      currentPrice: 0,
      asOf: '2026-07-18',
      distance: 3.45,
      priceSource: 'market',
    }
    const referenceSegment = formatWatchlistReferenceSegment(row)
    const weeklyPrompt = buildWeeklyReportTemplate({ watchlist: [row] })
    const plainText = renderMorningNotePlainText({
      date: '2026/07/20',
      sections: { watchlistAlerts: [row] },
    })

    const { container } = render(
      <MorningNoteSection morningNote={{ sections: { watchlistAlerts: [row] } }} />
    )
    const renderedSurfaces = [referenceSegment, weeklyPrompt, plainText, container.textContent]

    expect(referenceSegment).toBe('報價未取得')
    renderedSurfaces.forEach((surface) => {
      expect(surface).toContain('報價未取得')
      expect(surface).not.toContain('收盤價0')
    })
    expect(plainText).not.toContain('接近')
    expect(plainText).not.toContain('距離')
    expect(container.textContent).not.toContain('接近')
    expect(container.textContent).not.toContain('距離')
  })

  it('labels fallback notes by resolvedTradingDay instead of the requested date echo', () => {
    render(
      <MorningNoteSection
        morningNote={{
          date: '2026/06/14',
          requestedTradingDay: '2026-06-14',
          resolvedTradingDay: '2026-06-12',
          isFallback: true,
          sections: {
            todayEvents: [{ title: '台積電法說會' }],
            holdingStatus: [],
            watchlistAlerts: [],
            announcements: [],
          },
        }}
      />
    )

    expect(screen.getByText('每日交易備忘 — 截至 6/12')).toBeInTheDocument()
    expect(screen.queryByText(/2026\/06\/14/)).not.toBeInTheDocument()
  })

  it('renders fixed-format blocks and flags outdated fallback dates explicitly', () => {
    render(
      <MorningNoteSection
        morningNote={{
          format: 'fixed-blocks',
          schemaVersion: 1,
          kind: 'morning',
          dataDate: '2026-12-18',
          marketDate: '2026-12-21',
          requestedTradingDay: '2026-12-22',
          resolvedTradingDay: '2026-12-21',
          isFallback: true,
          staleStatus: 'fresh',
          blocks: [
            { id: 'summary', type: 'summary', text: '2/2 檔有報價，沒有用 AI。' },
            {
              id: 'stats',
              type: 'stats',
              coverage: '2/2 檔有報價',
              items: [
                {
                  key: 'dayPnl',
                  label: '當日損益',
                  value: '+1,000',
                  rawValue: 1000,
                  note: '+1.00%',
                  rawPct: 1,
                  tone: 'positive',
                },
              ],
            },
          ],
        }}
      />
    )

    expect(screen.getByText('每日交易備忘 — 截至 12/18')).toBeInTheDocument()
    expect(screen.getByTestId('morning-note-outdated-notice')).toHaveTextContent(
      '這份是 12/21 的晨報（資料日 12/18），12/22 的還沒產生。'
    )
    expect(screen.getByTestId('fixed-market-note-blocks-summary')).toHaveTextContent(
      '2/2 檔有報價，沒有用 AI。'
    )
    expect(screen.getByTestId('fixed-market-note-blocks-stats')).toHaveTextContent('+1,000')
  })

  it('shows exact missing day before 08:30 and hides outdated notice on holidays, missing requestedTradingDay, or temporary load errors', () => {
    const baseFixed = {
      format: 'fixed-blocks',
      schemaVersion: 1,
      kind: 'morning',
      dataDate: '2026-12-22',
      marketDate: '2026-12-23',
      resolvedTradingDay: '2026-12-23',
      isFallback: true,
      staleStatus: 'fresh',
      blocks: [{ id: 'summary', type: 'summary', text: '2/2 檔有報價，沒有用 AI。' }],
    }

    const { rerender } = render(
      <MorningNoteSection morningNote={{ ...baseFixed, requestedTradingDay: '2026-12-24' }} />
    )
    expect(screen.getByTestId('morning-note-outdated-notice')).toHaveTextContent(
      '這份是 12/23 的晨報（資料日 12/22），12/24 的還沒產生。'
    )

    // Holiday 12/25: expected trading day is 12/24 -> viewing 12/24 note is NOT outdated
    rerender(
      <MorningNoteSection
        morningNote={{
          ...baseFixed,
          dataDate: '2026-12-23',
          marketDate: '2026-12-24',
          resolvedTradingDay: '2026-12-24',
          requestedTradingDay: '2026-12-25',
        }}
      />
    )
    expect(screen.queryByTestId('morning-note-outdated-notice')).not.toBeInTheDocument()

    // Missing requestedTradingDay -> hide notice
    rerender(<MorningNoteSection morningNote={{ ...baseFixed, requestedTradingDay: undefined }} />)
    expect(screen.queryByTestId('morning-note-outdated-notice')).not.toBeInTheDocument()

    // Temporary load error -> hide notice
    rerender(
      <MorningNoteSection
        morningNote={{
          ...baseFixed,
          requestedTradingDay: '2026-12-24',
          loadAvailability: 'temporarily-unavailable',
        }}
      />
    )
    expect(screen.queryByTestId('morning-note-outdated-notice')).not.toBeInTheDocument()
  })

  it('suppresses per-stock fixed blocks in insider-compressed mode', () => {
    const { container } = render(
      <MorningNoteSection
        viewMode="insider-compressed"
        morningNote={{
          format: 'fixed-blocks',
          schemaVersion: 1,
          kind: 'morning',
          dataDate: '2026-12-22',
          resolvedTradingDay: '2026-12-23',
          staleStatus: 'fresh',
          blocks: [
            { id: 'summary', type: 'summary', text: '2/2 檔有報價，沒有用 AI。' },
            {
              id: 'top-movers',
              type: 'table',
              title: '影響最大的六檔',
              columns: ['股票'],
              rows: [['台積電']],
              emptyText: '沒有。',
            },
          ],
        }}
      />
    )

    expect(container.textContent).not.toContain('台積電')
    expect(container.textContent).toContain('這個組合只看合計，不列個股明細。')
  })

  it('renders exactly one daily handoff button without aria-describedby in fixed format and navigates to daily on click', () => {
    const onHandoff = vi.fn()
    render(
      <MorningNoteSection
        onHandoff={onHandoff}
        dailyReport={{
          id: 'r1',
          date: '2026/12/23',
          aiInsight: '摘要',
          analysisStatus: 'succeeded',
        }}
        morningNote={{
          format: 'fixed-blocks',
          schemaVersion: 1,
          kind: 'morning',
          dataDate: '2026-12-22',
          resolvedTradingDay: '2026-12-23',
          staleStatus: 'fresh',
          blocks: [{ id: 'summary', type: 'summary', text: '2/2 檔有報價，沒有用 AI。' }],
        }}
      />
    )

    const buttons = screen.getAllByTestId('morning-note-daily-handoff')
    expect(buttons).toHaveLength(1)
    expect(buttons[0].getAttribute('aria-describedby')).toBeNull()
    fireEvent.click(buttons[0])
    expect(onHandoff).toHaveBeenCalledTimes(1)
    expect(onHandoff).toHaveBeenCalledWith({ target: 'daily' })
  })

  it('renders exactly one daily handoff button with a resolving aria-describedby in legacy format and navigates to daily on click', () => {
    const onHandoff = vi.fn()
    render(
      <MorningNoteSection
        onHandoff={onHandoff}
        dailyReport={{
          id: 'r1',
          date: '2026/12/23',
          aiInsight: '摘要',
          analysisStatus: 'succeeded',
        }}
        morningNote={{
          date: '2026/12/23',
          sections: {
            todayEvents: [{ title: '台積電法說', stocks: ['2330'] }],
            holdingStatus: [],
            watchlistAlerts: [],
            announcements: [],
          },
        }}
      />
    )

    const buttons = screen.getAllByTestId('morning-note-daily-handoff')
    expect(buttons).toHaveLength(1)
    const describedBy = buttons[0].getAttribute('aria-describedby')
    expect(describedBy).toBeTruthy()
    const target = document.getElementById(describedBy)
    expect(target).not.toBeNull()
    expect(target?.textContent || '').toContain('1 條事件')
    fireEvent.click(buttons[0])
    expect(onHandoff).toHaveBeenCalledTimes(1)
    expect(onHandoff).toHaveBeenCalledWith({ target: 'daily' })
  })
})
