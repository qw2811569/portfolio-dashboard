// @vitest-environment jsdom
import { cleanup, render } from '@testing-library/react'
import { afterEach, describe, expect, it } from 'vitest'
import { CompletionDataset } from '../../src/components/holdings/HoldingCompletionDetails.jsx'
import {
  buildCompletionWorkflowCue,
  buildHoldingCompletion,
} from '../../src/lib/holdingCompletion.js'
import { completionReadings, holding, history } from '../fixtures/holding-completion.js'

afterEach(() => cleanup())

describe('holdingCompletion · S-3 revenue YoY formatting and period', () => {
  it('formats revenueYoY with percent sign and period in parens without unknown-date noise', () => {
    const data = buildHoldingCompletion({
      portfolioId: 'me',
      readings: completionReadings([holding('2330')]),
      history: history({
        holdingDossiers: {
          terminal: true,
          value: [
            {
              code: '2330',
              fundamentals: {
                code: '2330',
                revenueMonth: '2026-11',
                revenueYoY: 10,
              },
            },
          ],
        },
      }),
    })

    const fundamentals = data.rows[0].fundamentals
    expect(fundamentals.values).toEqual(['營收年增率 10%（2026-11）'])
    expect(fundamentals.sourceDay).toBeNull()

    const { container } = render(<CompletionDataset dataset="fundamentals" value={fundamentals} />)
    expect(container.textContent).toContain('營收年增率 10%（2026-11）')
    expect(container.textContent).not.toContain('來源日期未知')

    const cue = buildCompletionWorkflowCue(data)
    expect(cue.items[0].fundamentals.values).toEqual(['營收年增率 10%（2026-11）'])

    // Verify undated entry still discloses unknown date
    const undated = buildHoldingCompletion({
      portfolioId: 'me',
      readings: completionReadings([holding('2330')]),
      history: history({
        holdingDossiers: {
          terminal: true,
          value: [{ code: '2330', fundamentals: { code: '2330', revenueYoY: 10 } }],
        },
      }),
    })
    expect(undated.rows[0].fundamentals.values).toEqual(['營收年增率 10%', '來源日期未知'])
    const renderedUndated = render(
      <CompletionDataset dataset="fundamentals" value={undated.rows[0].fundamentals} />
    )
    expect(renderedUndated.container.textContent).toContain('營收年增率 10%')
    expect(renderedUndated.container.textContent).toContain('來源日期未知')
  })
})
