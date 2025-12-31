// @ts-check
import { describe, expect, it } from 'vitest'
import { withMorningNoteQualityWarnings } from '../../src/lib/morningNoteRuntime.js'

describe('withMorningNoteQualityWarnings', () => {
  it('aggregates forbidden hedge in morningNote headline/summary/items', () => {
    const report = {
      headline: '今日：AI不確定走勢',
      summary: 'OK',
      items: [{ title: '台積電', body: '難以判斷' }],
    }

    const out = withMorningNoteQualityWarnings(report)

    expect(out.analysisTrace.steps.qualityWarnings).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          source: 'morningNote.headline',
          hits: expect.arrayContaining(['AI不確定']),
        }),
        expect.objectContaining({
          source: 'morningNote.items[0].body',
          hits: expect.arrayContaining(['難以判斷']),
        }),
      ])
    )
  })

  it('passes clean morningNote without warnings', () => {
    const report = { headline: '台積電 ROE 8.7%', summary: 'OK' }
    const out = withMorningNoteQualityWarnings(report)

    expect(out.analysisTrace?.steps?.qualityWarnings ?? []).toEqual([])
  })
})
