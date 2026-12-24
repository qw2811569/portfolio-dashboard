// @vitest-environment node
import { describe, expect, it } from 'vitest'
import {
  AGGREGATE_ONLY_REPORT_REDACTED_COPY,
  redactMorningNoteForAggregateOnly,
  redactReportForAggregateOnly,
} from '../../src/lib/aggregateOnlyView.js'

const said = '巳午報文股（9915）'
const unlisted = {
  someNewCodeList: ['9915'],
  someNewText: said,
  someNewRows: [{ code: '9915', name: '巳午報文股' }],
  someNewObject: { note: said },
}

describe('what an aggregate-only page may receive', () => {
  it('drops report text and lists nobody listed, and keeps numbers, flags and stage', () => {
    const report = {
      id: 'r1',
      date: '2026/12/29',
      analysisStage: 't1-confirmed',
      totalTodayPnl: -1200,
      someNewCount: 4,
      someNewFlag: true,
      aiInsight: said,
      crossPortfolioEvents: [{ title: said }],
      ...unlisted,
    }
    const once = redactReportForAggregateOnly(report)
    expect(JSON.stringify(once)).not.toMatch(/9915|巳午報文股/)
    expect(once).toMatchObject({
      id: 'r1',
      date: '2026/12/29',
      analysisStage: 't1-confirmed',
      totalTodayPnl: -1200,
      someNewCount: 4,
      someNewFlag: true,
      aiInsight: AGGREGATE_ONLY_REPORT_REDACTED_COPY,
      aggregateOnlyRedacted: true,
    })
    // The page redacts the picked report again; that must change nothing.
    expect(redactReportForAggregateOnly(once)).toEqual(once)
    expect(report.aiInsight).toBe(said)
  })

  it('drops morning-note text and lists nobody listed', () => {
    const note = { date: '2026/12/29', isFallback: true, headline: said, sections: {}, ...unlisted }
    const redacted = redactMorningNoteForAggregateOnly(note)
    expect(JSON.stringify(redacted)).not.toMatch(/9915|巳午報文股/)
    expect(redacted).toMatchObject({ date: '2026/12/29', isFallback: true, sections: {} })
  })
})
