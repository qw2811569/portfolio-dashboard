// @vitest-environment jsdom

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { appendKnowledgeFeedback } from '../../src/lib/dailyReportHelpers.js'

describe('appendKnowledgeFeedback', () => {
  beforeEach(() => {
    localStorage.getItem.mockReset()
    localStorage.setItem.mockReset()
    vi.spyOn(Date, 'now').mockReturnValue(1_784_764_800_000)
  })

  afterEach(() => {
    vi.restoreAllMocks()
  })

  it.each(['not json', '{}'])(
    'rebuilds a corrupt or non-array feedback log from %j',
    (storedValue) => {
      localStorage.getItem.mockReturnValue(storedValue)

      expect(() =>
        appendKnowledgeFeedback({
          analysisId: 'analysis-7',
          signal: 'helpful',
          date: '2026-07-23',
          injectedKnowledgeIds: ['knowledge-1'],
        })
      ).not.toThrow()

      const written = JSON.parse(localStorage.setItem.mock.calls.at(-1)[1])
      expect(written).toEqual([
        {
          analysisId: 'analysis-7',
          signal: 'helpful',
          timestamp: 1_784_764_800_000,
          date: '2026-07-23',
          injectedKnowledgeIds: ['knowledge-1'],
        },
      ])
    }
  )
})
