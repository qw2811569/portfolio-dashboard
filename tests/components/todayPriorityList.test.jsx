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
        newsEvents={[{ code: '3008', priorityTier: 'holding', title: '外資調升評等' }]}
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
            targetAggregate: {
              upperBound: 500,
              avgTarget: 500,
              firmsCount: 5,
              rateDate: '2026-06-01',
              sourceUrl: 'https://stats.example/synthetic',
              provenance: {
                evidenceKind: 'verified-statistic',
                sampleScope: 'synthetic-sample',
                binding: {
                  code: '2454',
                  source: 'https://stats.example/synthetic',
                  asOf: '2026-06-01',
                  value: 500,
                  sampleCount: 5,
                  bounds: { upperBound: 500 },
                },
              },
            },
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
        newsEvents={[{ code: '2330', priorityTier: 'holding', title: 'news' }]}
        totalVal={100000}
      />
    )
    const row = screen.getByTestId('today-priority-row-0')
    expect(row.getAttribute('data-priority-kind')).toBe('news-impact')
    expect(screen.getByTestId('today-priority-kind-0').textContent).toBe('持股動態')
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
