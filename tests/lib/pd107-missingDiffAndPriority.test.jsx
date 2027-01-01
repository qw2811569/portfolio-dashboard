// @ts-check
// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it } from 'vitest'
import { TodayPriorityList } from '../../src/components/overview/TodayPriorityList.jsx'
import { SameDayDiffCard } from '../../src/components/reports/SameDayDiffCard.jsx'
import { buildSameDayDailyReportDiff } from '../../src/lib/dailyReportDiff.js'
import { rankTodayPriority } from '../../src/lib/todayPriorityRanking.js'

const MISSING_VALUE_CASES = [
  { label: 'blank string', makeField: (key) => ({ [key]: '' }) },
  { label: 'em-dash', makeField: (key) => ({ [key]: '—' }) },
  { label: 'boolean true', makeField: (key) => ({ [key]: true }) },
  { label: 'missing key', makeField: () => ({}) },
]

afterEach(() => {
  cleanup()
})

describe('PD-107 Group F · honest missing-data disclosures instead of false all-clear', () => {
  describe('F.1 · dailyReportDiff + SameDayDiffCard one-sided missing todayPnl', () => {
    it.each(MISSING_VALUE_CASES)(
      'reports 今日損益：有一版沒有資料，沒辦法比 when previous todayPnl is $label',
      ({ makeField }) => {
        const previous = {
          id: 101,
          date: '2026/12/30',
          time: '14:03',
          analysisStage: 't0-preliminary',
          analysisStageLabel: '收盤快版',
          analysisVersion: 1,
          aiInsight: '論點不變',
          ...makeField('totalTodayPnl'),
        }
        const current = {
          id: 202,
          date: '2026/12/30',
          time: '18:40',
          analysisStage: 't1-confirmed',
          analysisStageLabel: '資料確認版',
          analysisVersion: 2,
          aiInsight: '論點不變',
          totalTodayPnl: 1500,
        }
        const diff = buildSameDayDailyReportDiff({
          currentReport: current,
          analysisHistory: [current, previous],
        })
        expect(diff).not.toBeNull()
        expect(diff?.summary).toContain('今日損益：有一版沒有資料，沒辦法比')
        expect(diff?.summary).not.toContain('目前沒有偵測到實質差異')
        expect(diff?.changes.map((c) => c.key)).not.toContain('totalTodayPnl')

        render(<SameDayDiffCard report={current} analysisHistory={[current, previous]} />)
        const card = screen.getByTestId('daily-diff-card')
        expect(card.textContent).toContain('今日損益：有一版沒有資料，沒辦法比')
        expect(card.textContent).not.toContain('目前沒有偵測到實質差異')
        expect(card.textContent).not.toContain('本日無差異')

        fireEvent.click(screen.getByTestId('daily-diff-toggle'))
        const pane = screen.getByTestId('daily-diff-pane')
        expect(pane.textContent).toContain('今日損益：有一版沒有資料，沒辦法比')
        expect(pane.textContent).not.toContain('無實質差異')
      }
    )

    it('reports 今日損益：有一版沒有資料，沒辦法比 when current todayPnl is missing while previous exists', () => {
      const previous = {
        id: 101,
        date: '2026/12/30',
        time: '14:03',
        analysisStage: 't0-preliminary',
        analysisStageLabel: '收盤快版',
        analysisVersion: 1,
        aiInsight: '論點不變',
        totalTodayPnl: 1500,
      }
      const current = {
        id: 202,
        date: '2026/12/30',
        time: '18:40',
        analysisStage: 't1-confirmed',
        analysisStageLabel: '資料確認版',
        analysisVersion: 2,
        aiInsight: '論點不變',
      }
      const diff = buildSameDayDailyReportDiff({
        currentReport: current,
        analysisHistory: [current, previous],
      })
      expect(diff?.summary).toContain('今日損益：有一版沒有資料，沒辦法比')
      expect(diff?.summary).not.toContain('目前沒有偵測到實質差異')
    })

    it.each(MISSING_VALUE_CASES)(
      'reports 今日損益：兩版都沒有資料，沒辦法比 when both reports have $label todayPnl',
      ({ makeField }) => {
        const previous = {
          id: 101,
          date: '2026/12/30',
          time: '14:03',
          analysisStage: 't0-preliminary',
          analysisStageLabel: '收盤快版',
          analysisVersion: 1,
          aiInsight: '論點不變',
          ...makeField('totalTodayPnl'),
        }
        const current = {
          id: 202,
          date: '2026/12/30',
          time: '18:40',
          analysisStage: 't1-confirmed',
          analysisStageLabel: '資料確認版',
          analysisVersion: 2,
          aiInsight: '論點不變',
          ...makeField('totalTodayPnl'),
        }
        const diff = buildSameDayDailyReportDiff({
          currentReport: current,
          analysisHistory: [current, previous],
        })
        expect(diff).not.toBeNull()
        expect(diff?.summary).toContain('今日損益：兩版都沒有資料，沒辦法比')
        expect(diff?.summary).not.toContain('目前沒有偵測到實質差異')
        expect(diff?.changes.map((c) => c.key)).not.toContain('totalTodayPnl')

        render(<SameDayDiffCard report={current} analysisHistory={[current, previous]} />)
        const card = screen.getByTestId('daily-diff-card')
        expect(card.textContent).toContain('今日損益：兩版都沒有資料，沒辦法比')
        expect(card.textContent).not.toContain('目前沒有偵測到實質差異')
        expect(card.textContent).not.toContain('本日無差異')

        fireEvent.click(screen.getByTestId('daily-diff-toggle'))
        const pane = screen.getByTestId('daily-diff-pane')
        expect(pane.textContent).toContain('今日損益：兩版都沒有資料，沒辦法比')
        expect(pane.textContent).not.toContain('無實質差異')
      }
    )

    it('control group: equal valid todayPnl still says 目前沒有偵測到實質差異', () => {
      const previous = {
        id: 101,
        date: '2026/12/30',
        time: '14:03',
        analysisStage: 't0-preliminary',
        analysisStageLabel: '收盤快版',
        analysisVersion: 1,
        aiInsight: '論點不變',
        totalTodayPnl: 1500,
      }
      const current = {
        id: 202,
        date: '2026/12/30',
        time: '18:40',
        analysisStage: 't1-confirmed',
        analysisStageLabel: '資料確認版',
        analysisVersion: 2,
        aiInsight: '論點不變',
        totalTodayPnl: 1500,
      }
      const diff = buildSameDayDailyReportDiff({
        currentReport: current,
        analysisHistory: [current, previous],
      })
      expect(diff?.summary).toContain('目前沒有偵測到實質差異')
      expect(diff?.summary).not.toContain('沒辦法比')
    })
  })

  describe('F.2 · todayPriorityRanking + TodayPriorityList missing changePct disclosure in empty list', () => {
    it.each(MISSING_VALUE_CASES)(
      'adds 另有 N 檔缺漲跌資料，沒有列入 when holding has current quote with $label changePct',
      ({ makeField }) => {
        const holdings = [
          {
            code: '2330',
            name: '台積電',
            qty: 100,
            price: 1000,
            cost: 950,
            dayQuote: {
              current: true,
              day: '2026-12-30',
              price: 1000,
              ...makeField('changePct'),
            },
          },
          {
            code: '2317',
            name: '鴻海',
            qty: 100,
            price: 160,
            cost: 155,
            dayQuote: {
              current: true,
              day: '2026-12-30',
              price: 160,
              change: 1,
              changePct: 0.63,
            },
          },
        ]
        const dossiers = [
          { code: '2330', name: '台積電', freshness: { targets: 'fresh' } },
          { code: '2317', name: '鴻海', freshness: { targets: 'fresh' } },
        ]
        const snapshot = rankTodayPriority({
          holdings,
          holdingDossiers: dossiers,
          totalVal: 116000,
          now: new Date('2026-12-30T08:00:00Z'),
        })
        expect(snapshot.items).toHaveLength(0)
        expect(snapshot.missingDailyMoveCount).toBe(1)

        render(
          <TodayPriorityList holdings={holdings} holdingDossiers={dossiers} totalVal={116000} />
        )
        const empty = screen.getByTestId('today-priority-empty')
        expect(empty.textContent).toContain('另有 1 檔缺漲跌資料，沒有列入')
      }
    )

    it('control group: omits missing-change note when all quoted holdings have valid changePct', () => {
      const holdings = [
        {
          code: '2330',
          name: '台積電',
          qty: 100,
          price: 1000,
          cost: 950,
          dayQuote: {
            current: true,
            day: '2026-12-30',
            price: 1000,
            change: 10,
            changePct: 1.01,
          },
        },
      ]
      const dossiers = [{ code: '2330', name: '台積電', freshness: { targets: 'fresh' } }]
      const snapshot = rankTodayPriority({
        holdings,
        holdingDossiers: dossiers,
        totalVal: 100000,
        now: new Date('2026-12-30T08:00:00Z'),
      })
      expect(snapshot.missingDailyMoveCount).toBe(0)

      render(<TodayPriorityList holdings={holdings} holdingDossiers={dossiers} totalVal={100000} />)
      expect(screen.queryByTestId('today-priority-missing-change-note')).toBeNull()
      expect(screen.getByTestId('today-priority-empty').textContent).not.toContain('缺漲跌資料')
    })

    it('counts held stocks without daily change regardless of quote day, and skips when allQuotesStale is true', () => {
      const holdings = [
        {
          code: '2330',
          name: '台積電',
          qty: 100,
          cost: 8,
          price: 10,
          dayQuote: { day: null, current: true, price: 10, change: null },
        },
        {
          code: '2317',
          name: '鴻海',
          qty: 100,
          cost: 150,
          price: 160,
        },
      ]
      const dossiers = [
        { code: '2330', name: '台積電', freshness: { targets: 'fresh' } },
        { code: '2317', name: '鴻海', freshness: { targets: 'fresh' } },
      ]
      const snapshot = rankTodayPriority({
        holdings,
        holdingDossiers: dossiers,
        totalVal: 17000,
        now: new Date('2026-12-30T08:00:00Z'),
      })
      expect(snapshot.items).toHaveLength(0)
      expect(snapshot.missingDailyMoveCount).toBe(2)

      const { unmount } = render(
        <TodayPriorityList holdings={holdings} holdingDossiers={dossiers} totalVal={17000} />
      )
      expect(screen.getByTestId('today-priority-empty').textContent).toContain(
        '另有 2 檔缺漲跌資料，沒有列入'
      )
      unmount()

      const staleSnapshot = rankTodayPriority({
        holdings,
        holdingDossiers: dossiers,
        totalVal: 17000,
        allQuotesStale: true,
        now: new Date('2026-12-30T08:00:00Z'),
      })
      expect(staleSnapshot.missingDailyMoveCount).toBe(0)
    })

    it('deduplicates missingDailyMoveCount by normalized code across split rows while keeping distinct codes separate', () => {
      const bothMissingSameCode = rankTodayPriority({
        holdings: [
          {
            code: '2330',
            name: '台積電',
            qty: 100,
            cost: 8,
            price: 10,
            dayQuote: { day: null, current: true, price: 10, change: null },
          },
          {
            code: ' 2330 ',
            name: '台積電',
            qty: 50,
            cost: 8,
            price: 10,
            dayQuote: { day: null, current: true, price: 10, change: null },
          },
        ],
        holdingDossiers: [{ code: '2330', name: '台積電', freshness: { targets: 'fresh' } }],
        totalVal: 1500,
        now: new Date('2026-12-30T08:00:00Z'),
      })
      expect(bothMissingSameCode.missingDailyMoveCount).toBe(1)

      const mixedGoodAndBadSameCode = rankTodayPriority({
        holdings: [
          {
            code: '2330',
            name: '台積電',
            qty: 100,
            cost: 8,
            price: 10,
            dayQuote: { day: '2026-12-30', current: true, price: 10, change: 0.1, changePct: 1.0 },
          },
          {
            code: '2330',
            name: '台積電',
            qty: 50,
            cost: 8,
            price: 10,
            dayQuote: { day: null, current: true, price: 10, change: null },
          },
        ],
        holdingDossiers: [{ code: '2330', name: '台積電', freshness: { targets: 'fresh' } }],
        totalVal: 1500,
        now: new Date('2026-12-30T08:00:00Z'),
      })
      expect(mixedGoodAndBadSameCode.missingDailyMoveCount).toBe(1)

      const twoDistinctCodes = rankTodayPriority({
        holdings: [
          {
            code: '2330',
            name: '台積電',
            qty: 100,
            cost: 8,
            price: 10,
            dayQuote: { day: null, current: true, price: 10, change: null },
          },
          {
            code: '2317',
            name: '鴻海',
            qty: 50,
            cost: 8,
            price: 10,
            dayQuote: { day: null, current: true, price: 10, change: null },
          },
        ],
        holdingDossiers: [
          { code: '2330', name: '台積電', freshness: { targets: 'fresh' } },
          { code: '2317', name: '鴻海', freshness: { targets: 'fresh' } },
        ],
        totalVal: 1500,
        now: new Date('2026-12-30T08:00:00Z'),
      })
      expect(twoDistinctCodes.missingDailyMoveCount).toBe(2)

      const staleDuplicate = rankTodayPriority({
        holdings: [
          {
            code: '2330',
            name: '台積電',
            qty: 100,
            cost: 8,
            price: 10,
            dayQuote: { day: null, current: true, price: 10, change: null },
          },
          {
            code: '2330',
            name: '台積電',
            qty: 50,
            cost: 8,
            price: 10,
            dayQuote: { day: null, current: true, price: 10, change: null },
          },
        ],
        holdingDossiers: [{ code: '2330', name: '台積電', freshness: { targets: 'fresh' } }],
        totalVal: 1500,
        allQuotesStale: true,
        now: new Date('2026-12-30T08:00:00Z'),
      })
      expect(staleDuplicate.missingDailyMoveCount).toBe(0)
    })
  })
})
