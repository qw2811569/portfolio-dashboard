// @ts-check

import { describe, expect, it } from 'vitest'
import { __internal } from '../../../src/components/news/CanonicalNewsSurface.jsx'
import * as newsExports from '../../../src/components/news/index.js'

describe('components/news/CanonicalNewsSurface internals', () => {
  it('B12b #74 keeps the deprecated NewsFeedSection out of the public news barrel', () => {
    expect(newsExports).toHaveProperty('NewsAnalysisPanel')
    expect(newsExports).not.toHaveProperty('NewsFeedSection')
  })

  it('SWEEP-38: ticker pct rounds before choosing the sign', () => {
    expect(__internal.formatTickerPct(-0.004)).toBe('0.00%')
    expect(__internal.formatTickerPct(0.004)).toBe('0.00%')
    expect(__internal.formatTickerPct(-0.004)).not.toMatch(/[−-]0\.00%/)

    expect(__internal.formatTickerPct(1.234)).toBe('+1.23%')
    expect(__internal.formatTickerPct(-1.234)).toBe('−1.23%')
  })

  it('B12b #71 carries an explicit system-reminder item type into the stream contract', () => {
    const item = __internal.timelineEventToStreamItem({
      id: 'div-season-2026',
      source: 'auto-calendar',
      title: '2026 除權息旺季開始',
      dayOffset: 0,
      time: 9,
      stockCodes: ['2330'],
      genericSystemEvent: true,
    })

    expect(item).toMatchObject({
      itemType: 'system-reminder',
      genericSystemEvent: true,
    })
  })
})
