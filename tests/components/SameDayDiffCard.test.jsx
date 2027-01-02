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
  ])(
    '#16 (updated by PD-107 F.1): discloses uncomparable 今日損益 instead of +0 or 本日無差異 when current totalTodayPnl is %s',
    (_label, badPnl) => {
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
      expect(screen.getByTestId('daily-diff-card')).toHaveTextContent(
        '今日損益：有一版沒有資料，沒辦法比'
      )
      expect(screen.getByTestId('daily-diff-card')).not.toHaveTextContent('本日無差異')
      fireEvent.click(screen.getByTestId('daily-diff-toggle'))
      expect(screen.getByTestId('daily-diff-pane')).toHaveTextContent(
        '今日損益：有一版沒有資料，沒辦法比'
      )
      expect(screen.getByTestId('daily-diff-pane')).not.toHaveTextContent('+0')
    }
  )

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
})
