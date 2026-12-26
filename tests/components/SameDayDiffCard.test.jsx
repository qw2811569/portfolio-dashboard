// @ts-check
// @vitest-environment jsdom

import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it } from 'vitest'
import { SameDayDiffCard } from '../../src/components/reports/SameDayDiffCard.jsx'

describe('PD-85 · SameDayDiffCard', () => {
  afterEach(() => {
    cleanup()
  })

  it.each([
    ['empty string', ''],
    ['whitespace string', '   '],
    ['em-dash', '—'],
    ['null', null],
    ['undefined', undefined],
    ['boolean false', false],
  ])('#16: omits 今日損益 / +0 when current totalTodayPnl is %s', (_label, badPnl) => {
    const current = {
      id: 202,
      date: '2026/04/11',
      time: '18:40',
      analysisStage: 't1-confirmed',
      analysisStageLabel: '資料確認版',
      analysisVersion: 2,
      aiInsight: '結論相同',
    }
    if (badPnl !== undefined) current.totalTodayPnl = badPnl
    const previous = {
      id: 101,
      date: '2026/04/11',
      time: '14:03',
      analysisStage: 't0-preliminary',
      analysisStageLabel: '收盤快版',
      analysisVersion: 1,
      aiInsight: '結論相同',
      totalTodayPnl: 1500,
    }

    render(<SameDayDiffCard report={current} analysisHistory={[previous]} />)
    expect(screen.getByTestId('daily-diff-card')).toHaveTextContent('本日無差異')
    fireEvent.click(screen.getByTestId('daily-diff-toggle'))
    expect(screen.getByTestId('daily-diff-pane')).not.toHaveTextContent('今日損益')
    expect(screen.getByTestId('daily-diff-pane')).not.toHaveTextContent('+0')
  })

  it('#16: renders genuine 0 vs 1500 and formatted 1,200 vs 1,500', () => {
    const { rerender } = render(
      <SameDayDiffCard
        report={{
          id: 202,
          date: '2026/04/11',
          time: '18:40',
          analysisStage: 't1-confirmed',
          analysisStageLabel: '資料確認版',
          analysisVersion: 2,
          aiInsight: '結論相同',
          totalTodayPnl: 1500,
        }}
        analysisHistory={[
          {
            id: 101,
            date: '2026/04/11',
            time: '14:03',
            analysisStage: 't0-preliminary',
            analysisStageLabel: '收盤快版',
            analysisVersion: 1,
            aiInsight: '結論相同',
            totalTodayPnl: 0,
          },
        ]}
      />
    )
    fireEvent.click(screen.getByTestId('daily-diff-toggle'))
    expect(screen.getByTestId('daily-diff-pane')).toHaveTextContent('今日損益')
    expect(screen.getByTestId('daily-diff-pane')).toHaveTextContent('+0')
    expect(screen.getByTestId('daily-diff-pane')).toHaveTextContent('+1,500')

    rerender(
      <SameDayDiffCard
        report={{
          id: 202,
          date: '2026/04/11',
          time: '18:40',
          analysisStage: 't1-confirmed',
          analysisStageLabel: '資料確認版',
          analysisVersion: 2,
          aiInsight: '結論相同',
          totalTodayPnl: '1,500',
        }}
        analysisHistory={[
          {
            id: 101,
            date: '2026/04/11',
            time: '14:03',
            analysisStage: 't0-preliminary',
            analysisStageLabel: '收盤快版',
            analysisVersion: 1,
            aiInsight: '結論相同',
            totalTodayPnl: '1,200',
          },
        ]}
      />
    )
    expect(screen.getByTestId('daily-diff-pane')).toHaveTextContent('+1,200')
    expect(screen.getByTestId('daily-diff-pane')).toHaveTextContent('+1,500')
  })

  it.each([
    ['missing', undefined],
    ['null', null],
    ['empty string', ''],
    ['em-dash', '—'],
    ['formatted 1,234', '1,234'],
  ])('#14: renders 4 項更新 when one report has analysisVersion=%s', (_label, badVersion) => {
    const previous = {
      id: 101,
      date: '2026/04/11',
      time: '14:03',
      analysisStage: 't0-preliminary',
      analysisStageLabel: '收盤快版',
      analysisVersion: 1,
      aiInsight: '舊結論',
      finmindDataCount: 4,
      needsReview: [],
      totalTodayPnl: 100,
    }
    const current = {
      id: 202,
      date: '2026/04/11',
      time: '18:40',
      analysisStage: 't0-preliminary',
      analysisStageLabel: '收盤快版',
      aiInsight: '新結論',
      finmindDataCount: 12,
      needsReview: [{ id: 'rev-1' }],
      totalTodayPnl: 500,
    }
    if (badVersion !== undefined) current.analysisVersion = badVersion

    render(<SameDayDiffCard report={current} analysisHistory={[previous]} />)
    expect(screen.getByTestId('daily-diff-card')).toHaveTextContent('4 項更新')
    expect(screen.getByTestId('daily-diff-card')).not.toHaveTextContent('本日無差異')
  })

  it('#18: renders 收盤快版 -> 資料確認版 when both lack analysisVersion and id', () => {
    const t0 = {
      date: '2026/04/11',
      time: '14:03',
      analysisStage: 't0-preliminary',
      analysisStageLabel: '收盤快版',
      aiInsight: '快版',
    }
    const t1 = {
      date: '2026/04/11',
      time: '18:40',
      analysisStage: 't1-confirmed',
      analysisStageLabel: '資料確認版',
      aiInsight: '確認版',
    }

    const { rerender } = render(<SameDayDiffCard report={t0} analysisHistory={[t1]} />)
    expect(screen.getByTestId('daily-diff-card')).toHaveTextContent('收盤快版 -> 資料確認版')

    rerender(<SameDayDiffCard report={t1} analysisHistory={[t0]} />)
    expect(screen.getByTestId('daily-diff-card')).toHaveTextContent('收盤快版 -> 資料確認版')
  })

  it('#18: renders exact legacy labels for normal t0 v1 and t1 v2 control pair', () => {
    render(
      <SameDayDiffCard
        report={{
          id: 202,
          date: '2026/04/11',
          time: '18:40',
          analysisStage: 't1-confirmed',
          analysisStageLabel: '資料確認版',
          analysisVersion: 2,
          aiInsight: '確認版',
        }}
        analysisHistory={[
          {
            id: 101,
            date: '2026/04/11',
            time: '14:03',
            analysisStage: 't0-preliminary',
            analysisStageLabel: '收盤快版',
            analysisVersion: 1,
            aiInsight: '快版',
          },
        ]}
      />
    )
    expect(screen.getByTestId('daily-diff-card')).toHaveTextContent(
      '同日已從 收盤快版 · v1 · 14:03 升級到 資料確認版 · v2 · 18:40'
    )
  })
})
