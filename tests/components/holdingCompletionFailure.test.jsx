// @vitest-environment jsdom
import { cleanup, fireEvent, render, within } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import HoldingCompletionDetails from '../../src/components/holdings/HoldingCompletionDetails.jsx'
import {
  buildHoldingCompletion,
  completionAggregates,
  completionBook,
  readCompletionFinancialErrors,
} from '../../src/lib/holdingCompletion.js'
import { completionReadings, holding, history } from '../fixtures/holding-completion.js'

afterEach(() => cleanup())

describe('HoldingCompletionDetails · H-15 generic FinMind fetch failure', () => {
  it('surfaces generic 502/analysis-unavailable failures as failed with retry instead of missing', () => {
    const errors = readCompletionFinancialErrors(
      { datasets: { financials: { error: { status: 502 } } } },
      ['financials']
    )
    expect(errors).toEqual({ financials: { reason: 'fetch-failed' } })

    const withReturnedData = readCompletionFinancialErrors(
      {
        data: { revenue: [{ revenue: 1 }] },
        datasets: { revenue: { error: { reason: 'analysis-unavailable' } } },
      },
      ['revenue']
    )
    expect(withReturnedData).toEqual({})

    const readings = completionReadings([holding('2330'), holding('2317')])
    const scope = completionBook(readings, 'me').scope
    const data = buildHoldingCompletion({
      portfolioId: 'me',
      readings,
      history: history(),
      live: {
        portfolioId: 'me',
        scope,
        targets: {},
        fundamentals: {},
        dossiers: [
          { code: '2330', completionScope: scope, completionFinancialErrors: errors },
          { code: '2317', completionScope: scope, completionFinancialErrors: errors },
        ],
      },
    })

    expect(data.financialCount).toBe(0)
    expect(data.financialFailedCount).toBe(2)
    expect(completionAggregates(data)).toContain('財報這次沒抓到 2 檔')

    const onRetry = vi.fn()
    const { container } = render(
      <HoldingCompletionDetails data={data} viewMode="retail" onRetry={onRetry} />
    )
    fireEvent.click(within(container).getByTestId('holdings-completion-toggle'))
    const fundamentalsNodes = within(container)
      .getAllByTestId('holding-completion-dataset')
      .filter((node) => node.getAttribute('data-dataset') === 'fundamentals')

    expect(fundamentalsNodes).toHaveLength(2)
    for (const node of fundamentalsNodes) {
      expect(node.getAttribute('data-state')).toBe('failed')
      expect(node.textContent).toContain('財報：這次沒抓到，按重試')
      expect(node.textContent).not.toContain('缺少可用資料')
    }

    fireEvent.click(within(fundamentalsNodes[0]).getByTestId('holding-completion-retry'))
    expect(onRetry).toHaveBeenCalledTimes(1)
  })

  it('uses shared btn ghost classes on toggle and detail buttons (M-5)', () => {
    const readings = completionReadings([holding('2330')])
    const data = buildHoldingCompletion({
      portfolioId: 'me',
      readings,
      history: history(),
    })
    const { container } = render(<HoldingCompletionDetails data={data} viewMode="retail" />)
    const toggle = within(container).getByTestId('holdings-completion-toggle')
    expect(toggle.classList.contains('btn')).toBe(true)
    expect(toggle.classList.contains('ghost')).toBe(true)
    expect(toggle.classList.contains('ui-btn')).toBe(false)

    fireEvent.click(toggle)
    const detailBtn = within(container).getByTestId('holding-completion-open-detail')
    expect(detailBtn.classList.contains('btn')).toBe(true)
    expect(detailBtn.classList.contains('ghost')).toBe(true)
    expect(detailBtn.classList.contains('ui-btn')).toBe(false)
  })
})
