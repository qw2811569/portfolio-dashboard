// @ts-check
/**
 * ROOT-A migration: AggregateDailySummary surfaces todayPnl completeness (canary triage cluster).
 *
 * The 組合今日損益 headline used summarizeDailyChanges().totalTodayPnl, which (pre-fix) folded a missing
 * daily delta in as 0 and reported a complete-looking, diluted total. summarizeDailyChanges now also
 * returns missingTodayPnlCount (converging on the AI-path PR-A1 aggregate), and this component appends
 * 「N 檔今日無報價，未計入」 so the displayed total is honest about partial data.
 */
import { describe, it, expect, afterEach } from 'vitest'
import { createElement } from 'react'
import { render, cleanup } from '@testing-library/react'

import { AggregateDailySummary } from '../../src/components/reports/AggregateDailySummary.jsx'

afterEach(cleanup)

const textOf = (props) =>
  render(createElement(AggregateDailySummary, props)).container.textContent ?? ''

describe('AggregateDailySummary · ROOT-A todayPnl completeness surfacing', () => {
  it('appends 「N 檔今日無報價，未計入」 when some holdings lack a quote today', () => {
    const text = textOf({ totalTodayPnl: 1200, missingTodayPnlCount: 2 })
    expect(text).toContain('組合今日損益 +1,200')
    expect(text).toContain('2 檔今日無報價，未計入')
  })

  it('shows a clean total with no note when nothing is missing', () => {
    const text = textOf({ totalTodayPnl: 1200, missingTodayPnlCount: 0 })
    expect(text).toContain('組合今日損益 +1,200')
    expect(text).not.toContain('未計入')
  })

  it('still renders a genuine total of 0 (with no missing) as a clean +0, no note', () => {
    const text = textOf({ totalTodayPnl: 0, missingTodayPnlCount: 0 })
    expect(text).toContain('組合今日損益 +0')
    expect(text).not.toContain('未計入')
  })

  it('renders an honest dash for all-missing coverage instead of hiding the aggregate or showing +0', () => {
    const text = textOf({
      totalStocks: 2,
      totalTodayPnl: null,
      pricedTodayPnlCount: 0,
      missingTodayPnlCount: 2,
    })
    expect(text).toContain('組合今日損益 —')
    expect(text).toContain('2 檔今日無報價，未計入')
    expect(text).not.toContain('組合今日損益 +0')
  })

  it('SWEEP-38c: rounds tiny negative totalTodayPnl before choosing the sign', () => {
    const text = textOf({ totalTodayPnl: -0.3, missingTodayPnlCount: 0 })
    expect(text).toContain('組合今日損益 +0')
    expect(text).not.toContain('-0')
  })
})
