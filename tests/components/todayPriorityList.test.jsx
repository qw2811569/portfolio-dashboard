// @vitest-environment jsdom

import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { TodayPriorityList } from '../../src/components/overview/TodayPriorityList.jsx'
import * as rankingModule from '../../src/lib/todayPriorityRanking.js'

/**
 * B-014 Wave 4c implementation: TodayPriorityList consumes the
 * `rankTodayPriority` snapshot from Wave 4b and renders the 3-item
 * priority surface. Tests cover the four render branches (fixture
 * off / insider-compressed aggregate / empty / live ranking) plus
 * the navigation contract on action chips.
 */

const makeHolding = (code, qty, price, name = code) => ({
  code,
  name,
  qty,
  price,
  cost: price * 0.8,
})

const makeDossier = (code, overrides = {}) => ({
  code,
  name: code,
  thesis: null,
  targetAggregate: null,
  freshness: { targets: 'fresh' },
  ...overrides,
})

describe('components/TodayPriorityList · B-014 Wave 4c', () => {
  beforeEach(() => {
    window.history.replaceState({}, '', '/')
  })

  afterEach(() => {
    vi.useRealTimers()
    cleanup()
    window.history.replaceState({}, '', '/')
  })

  it('renders the empty state shell when no signals fire', () => {
    render(
      <TodayPriorityList
        holdings={[makeHolding('2330', 100, 950)]}
        holdingDossiers={[makeDossier('2330', { thesis: { pillars: [{ status: 'stable' }] } })]}
        totalVal={95000}
      />
    )
    expect(screen.getByTestId('today-priority-empty')).toBeInTheDocument()
    const empty = screen.getByTestId('today-priority-empty-message')
    expect(empty.getAttribute('data-soft-state')).toBe('empty')
    expect(empty.getAttribute('data-soft-surface')).toBe('overview')
    expect(empty.textContent || '').toContain('組合訊號不足')
  })

  it('renders the 3-row priority list when signals fire', () => {
    render(
      <TodayPriorityList
        holdings={[
          makeHolding('2330', 100, 1000, '台積電'),
          makeHolding('2454', 50, 1000, '聯發科'),
          makeHolding('3008', 30, 1000, '大立光'),
        ]}
        holdingDossiers={[
          makeDossier('2330', {
            name: '台積電',
            thesis: { pillars: [{ status: 'broken', label: '製程毛利率' }] },
          }),
          makeDossier('2454', {
            name: '聯發科',
            targetAggregate: { upperBound: 800, lowerBound: 500 },
          }),
          makeDossier('3008', { name: '大立光' }),
        ]}
        newsEvents={[
          {
            code: '3008',
            date: new Date().toISOString().slice(0, 10),
            priorityTier: 'holding',
            title: '外資調升評等',
          },
        ]}
        totalVal={180000}
      />
    )
    expect(screen.getByTestId('today-priority-list')).toBeInTheDocument()
    expect(screen.getByTestId('today-priority-rows')).toBeInTheDocument()
    expect(screen.getByTestId('today-priority-row-0')).toBeInTheDocument()
    // Broken-thesis on 2330 should be row 0 (highest base score).
    expect(screen.getByTestId('today-priority-row-0').getAttribute('data-priority-code')).toBe(
      '2330'
    )
    expect(screen.getByTestId('today-priority-row-0').getAttribute('data-priority-kind')).toBe(
      'broken-thesis'
    )
    // Wave 4c R2 (hostile-UX B4): row title now uses `code · name`.
    expect(screen.getByText('2330 · 台積電')).toBeInTheDocument()
  })

  it('insider-compressed view renders aggregate-only summary (no per-code leak)', () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(new Date('2026-06-10T04:00:00Z'))
    render(
      <TodayPriorityList
        holdings={[
          makeHolding('2330', 100, 1000),
          { ...makeHolding('2454', 50, 1000), asOf: '2026-06-01' },
        ]}
        holdingDossiers={[
          makeDossier('2330', { thesis: { pillars: [{ status: 'broken', label: 'a' }] } }),
          makeDossier('2454', {
            targets: [
              {
                code: '2454',
                firm: '測試券商',
                target: 500,
                date: '2026-06-01',
                sourceUrl: 'https://reports.example/2454',
                provenance: {
                  evidenceKind: 'owner-attested',
                  ingestionChannel: 'owner-form',
                  attestedBy: 'owner',
                  attestationId: 'test-2454-500',
                  binding: {
                    code: '2454',
                    firm: '測試券商',
                    target: 500,
                    reportDate: '2026-06-01',
                    source: 'https://reports.example/2454',
                  },
                },
              },
            ],
          }),
        ]}
        totalVal={150000}
        viewMode="insider-compressed"
      />
    )
    expect(screen.getByTestId('today-priority-insider')).toBeInTheDocument()
    const summary = screen.getByTestId('today-priority-insider-summary')
    // Wave 4c R2 (hostile-UX C4): aggregate now breaks down by
    // severity instead of flat "X 檔需要注意."
    expect(summary.textContent || '').toContain('投資理由亮燈')
    expect(summary.textContent || '').toContain('價格越界')
    // Wave 4c R2 (hostile-UX D4): summary advertises live politeness.
    expect(summary.getAttribute('role')).toBe('status')
    expect(summary.getAttribute('aria-live')).toBe('polite')
    // Codes/names must NOT appear anywhere in the rendered output.
    expect(screen.queryByText(/2330/)).toBeNull()
    expect(screen.queryByText(/2454/)).toBeNull()
    expect(screen.queryByText('台積電', { exact: false })).toBeNull()
    expect(screen.queryByText('聯發科', { exact: false })).toBeNull()
    vi.useRealTimers()
  })

  it('insider-compressed with no signals renders nothing (suppresses mount)', () => {
    const { container } = render(
      <TodayPriorityList
        holdings={[makeHolding('2330', 100, 950)]}
        holdingDossiers={[makeDossier('2330', { thesis: { pillars: [{ status: 'stable' }] } })]}
        totalVal={95000}
        viewMode="insider-compressed"
      />
    )
    expect(container.firstChild).toBeNull()
  })

  it('?todayPriority=off URL flag suppresses the entire mount', () => {
    window.history.replaceState({}, '', '/?todayPriority=off')
    const { container } = render(
      <TodayPriorityList
        holdings={[makeHolding('2330', 100, 1000, '台積電')]}
        holdingDossiers={[
          makeDossier('2330', { thesis: { pillars: [{ status: 'broken', label: 'a' }] } }),
        ]}
        totalVal={100000}
      />
    )
    expect(container.firstChild).toBeNull()
  })

  it('?todayPriority=demo renders the 3 deterministic demo items', () => {
    window.history.replaceState({}, '', '/?todayPriority=demo')
    render(<TodayPriorityList />)
    expect(screen.getByTestId('today-priority-list')).toBeInTheDocument()
    // Wave 4c R2 (hostile-UX E2): demo fixture uses anonymised
    // `DEMO_*` codes + `範例 X` names so screenshots cannot be
    // mistaken for a real holding.
    expect(screen.getByText('DEMO_A · 範例 A · 半導體')).toBeInTheDocument()
    expect(screen.getByText('DEMO_B · 範例 B · IC 設計')).toBeInTheDocument()
    expect(screen.getByText('DEMO_C · 範例 C · 光學')).toBeInTheDocument()
    // Negative assertion: real Taiwan codes must NOT render under the
    // demo flag.
    expect(screen.queryByText('台積電', { exact: false })).toBeNull()
    expect(screen.queryByText(/2330/)).toBeNull()
  })

  it('?todayPriority=empty renders the empty state branch', () => {
    window.history.replaceState({}, '', '/?todayPriority=empty')
    render(
      <TodayPriorityList
        holdings={[makeHolding('2330', 100, 1000, '台積電')]}
        holdingDossiers={[
          makeDossier('2330', { thesis: { pillars: [{ status: 'broken', label: 'a' }] } }),
        ]}
        totalVal={100000}
      />
    )
    expect(screen.getByTestId('today-priority-empty')).toBeInTheDocument()
  })

  it('row action chip calls onNavigate with the holding code', () => {
    const onNavigate = vi.fn()
    render(
      <TodayPriorityList
        holdings={[makeHolding('2330', 100, 1000, '台積電')]}
        holdingDossiers={[
          makeDossier('2330', { thesis: { pillars: [{ status: 'broken', label: 'a' }] } }),
        ]}
        totalVal={100000}
        onNavigate={onNavigate}
      />
    )
    fireEvent.click(screen.getByTestId('today-priority-action-0'))
    expect(onNavigate).toHaveBeenCalledWith('holdings', { code: '2330' })
  })

  it('insider CTA calls onNavigate("holdings") without exposing codes', () => {
    const onNavigate = vi.fn()
    render(
      <TodayPriorityList
        holdings={[makeHolding('2330', 100, 1000)]}
        holdingDossiers={[
          makeDossier('2330', { thesis: { pillars: [{ status: 'broken', label: 'a' }] } }),
        ]}
        totalVal={100000}
        viewMode="insider-compressed"
        onNavigate={onNavigate}
      />
    )
    fireEvent.click(screen.getByTestId('today-priority-insider-cta'))
    expect(onNavigate).toHaveBeenCalledWith('holdings')
    // Argument list MUST NOT contain a holding code.
    const calls = onNavigate.mock.calls[0]
    expect(JSON.stringify(calls)).not.toContain('2330')
  })

  // R2 (Codex Wave 4c R1 P2): `?todayPriority=off` must short-circuit
  // BEFORE invoking `rankTodayPriority`. Pre-fix, the DOM was hidden
  // but the ranking still ran on every Dashboard re-render.
  it('R2: ?todayPriority=off does NOT invoke rankTodayPriority (skips work)', () => {
    window.history.replaceState({}, '', '/?todayPriority=off')
    const rankSpy = vi.spyOn(rankingModule, 'rankTodayPriority')
    render(
      <TodayPriorityList
        holdings={[makeHolding('2330', 100, 1000, '台積電')]}
        holdingDossiers={[
          makeDossier('2330', { thesis: { pillars: [{ status: 'broken', label: 'a' }] } }),
        ]}
        totalVal={100000}
      />
    )
    expect(rankSpy).not.toHaveBeenCalled()
    rankSpy.mockRestore()
  })

  // Control: confirm rankTodayPriority IS invoked when no fixture flag
  // is set — proves the spy works.
  it('R2 control: no fixture flag DOES invoke rankTodayPriority', () => {
    const rankSpy = vi.spyOn(rankingModule, 'rankTodayPriority')
    render(
      <TodayPriorityList
        holdings={[makeHolding('2330', 100, 1000, '台積電')]}
        holdingDossiers={[
          makeDossier('2330', { thesis: { pillars: [{ status: 'broken', label: 'a' }] } }),
        ]}
        totalVal={100000}
      />
    )
    expect(rankSpy).toHaveBeenCalled()
    rankSpy.mockRestore()
  })

  // Wave 4c R2 (hostile-UX D3): row carries role + aria-label so
  // screen readers don't get a text-blob of chip + title + evidence.
  it('R2: each row has role=article and aria-label with rank+name+kind+evidence', () => {
    render(
      <TodayPriorityList
        holdings={[makeHolding('2330', 100, 1000, '台積電')]}
        holdingDossiers={[
          makeDossier('2330', { thesis: { pillars: [{ status: 'broken', label: '製程毛利率' }] } }),
        ]}
        totalVal={100000}
      />
    )
    const row = screen.getByTestId('today-priority-row-0')
    expect(row.getAttribute('role')).toBe('article')
    const label = row.getAttribute('aria-label') || ''
    expect(label).toContain('第 1 名')
    expect(label).toContain('台積電')
    expect(label).toContain('理由亮燈')
  })

  // Wave 4c R2 (hostile-UX B2/B3): tone for news-impact is now
  // `positive`, not `neutral`. The kind chip carries the tone so the
  // taxonomy is visually distinct from broken/warning/muted rows.
  it('R2: news-impact row uses positive-tone chip (not neutral)', () => {
    render(
      <TodayPriorityList
        holdings={[makeHolding('2330', 100, 1000, '台積電')]}
        holdingDossiers={[makeDossier('2330')]}
        newsEvents={[
          {
            code: '2330',
            date: new Date().toISOString().slice(0, 10),
            priorityTier: 'holding',
            title: 'news',
          },
        ]}
        totalVal={100000}
      />
    )
    const row = screen.getByTestId('today-priority-row-0')
    expect(row.getAttribute('data-priority-kind')).toBe('news-impact')
    expect(screen.getByTestId('today-priority-kind-0').textContent).toBe('持股動態')
  })

  it('D-12: collapses missing targets to one line and prints honest ranking subtitle', () => {
    render(
      <TodayPriorityList
        holdings={[
          { code: '1102', name: '乙股', qty: 1000, cost: 100, price: 79 },
          { code: '1103', name: '丙股', qty: 1000, cost: 100, price: 81 },
        ]}
        holdingDossiers={[
          makeDossier('1102', { freshness: { targets: 'missing' } }),
          makeDossier('1103', { freshness: { targets: 'missing' } }),
        ]}
        totalVal={160000}
      />
    )
    expect(
      screen.getByText('先看停損（賠多在前）與大漲大跌（影響金額大在前），再看越界與近 3 天消息')
    ).toBeInTheDocument()
    expect(screen.getByTestId('today-priority-row-0').getAttribute('data-priority-kind')).toBe(
      'stop-loss'
    )
    expect(screen.getByTestId('today-priority-stale-summary').textContent).toContain(
      '目標價還沒補齊：2 檔'
    )
    expect(screen.getAllByTestId(/^today-priority-row-/)).toHaveLength(2)
    expect(screen.queryByTestId('today-priority-overflow')).toBeNull()
  })

  it('F1-fix-1: renders clickable overflow summary when extra stop-loss or daily-move rows exist', () => {
    const onNavigate = vi.fn()
    render(
      <TodayPriorityList
        holdings={[
          { code: '1101', name: '甲', qty: 100, cost: 100, price: 80 },
          { code: '1102', name: '乙', qty: 1000, cost: 100, price: 85 },
          { code: '1103', name: '丙', qty: 200, cost: 100, price: 70 },
          {
            code: '2330',
            name: '丁',
            qty: 1000,
            cost: 90,
            price: 106,
            dayQuote: { day: '2026-12-24', current: true, price: 106, change: 6 },
          },
          {
            code: '2317',
            name: '戊',
            qty: 100,
            cost: 90,
            price: 110,
            dayQuote: { day: '2026-12-24', current: true, price: 110, change: 10 },
          },
        ]}
        totalVal={240000}
        onNavigate={onNavigate}
      />
    )
    const overflow = screen.getByTestId('today-priority-overflow')
    expect(overflow.textContent).toContain('另外還有停損 1 檔、大漲大跌 1 檔')
    const btn = screen.getByTestId('today-priority-overflow-action')
    expect(btn.style.minHeight).toBe('44px')
    fireEvent.click(btn)
    expect(onNavigate).toHaveBeenCalledWith('holdings')
  })

  it('F1-fix-3 minor 5: shows deferred stop-loss subtitle when allQuotesStale is true', () => {
    render(
      <TodayPriorityList
        holdings={[{ code: '1102', name: '乙股', qty: 1000, cost: 100, price: 79 }]}
        holdingDossiers={[makeDossier('1102', { freshness: { targets: 'missing' } })]}
        totalVal={79000}
        allQuotesStale
      />
    )
    expect(screen.getByText('收盤價還沒更新，先不判停損')).toBeInTheDocument()
    expect(screen.queryByText(/先看停損/)).toBeNull()
  })

  it('renders each row with kind chip (broken-thesis tone) and evidence line', () => {
    render(
      <TodayPriorityList
        holdings={[makeHolding('2330', 100, 1000, '台積電')]}
        holdingDossiers={[
          makeDossier('2330', { thesis: { pillars: [{ status: 'broken', label: '製程毛利率' }] } }),
        ]}
        totalVal={100000}
      />
    )
    const kindChip = screen.getByTestId('today-priority-kind-0')
    // Wave 4c R2 (hostile-UX C1): retail-friendly chip label.
    expect(kindChip.textContent || '').toBe('理由亮燈')
    expect(screen.getByText(/投資理由亮紅燈/)).toBeInTheDocument()
    expect(screen.getByText(/製程毛利率/)).toBeInTheDocument()
  })
})
