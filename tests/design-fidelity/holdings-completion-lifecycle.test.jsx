/**
 * Authority:
 *   docs/design-handoff/2026-06-09設計交接檔/project/v2/HOLDINGS-PAGE-DESIGN-LOCK.md
 *
 * Covers §13.1 / §13.3: preserve manual expansion across same-page recalculation.
 * Regression cases also distinguish unconfirmed rereads from confirmed new holding sets.
 */

import { expect, it } from 'vitest'
import { fireEvent, render, screen, within } from '@testing-library/react'
import Completion from '../../src/components/holdings/HoldingCompletionDetails.jsx'
import { buildHoldingCompletion } from '../../src/lib/holdingCompletion.js'
import { completionReadings, holding, history } from '../fixtures/holding-completion.js'

it('manual expansion survives a same-codes holdings revision on the same page (HOLDINGS 13.1)', () => {
  const rows = [holding('2330', { price: 100 })]
  const build = (version, price) =>
    buildHoldingCompletion({
      portfolioId: 'me',
      readings: completionReadings([holding('2330', { price })], 'me', version),
      history: history(),
    })
  const { rerender } = render(<Completion data={build(1, 100)} viewMode="retail" />)
  const section = screen.getByTestId('holdings-completion-details')
  fireEvent.click(within(section).getByTestId('holdings-completion-toggle'))
  expect(within(section).getAllByTestId('holding-completion-row')).toHaveLength(rows.length)
  // useMarketData -> setHoldings(applyMarketQuotesToHoldings) -> readings reserveEdit/finishEdit: version 2
  rerender(<Completion data={build(2, 101)} viewMode="retail" />)
  expect(within(section).getByTestId('holdings-completion-toggle')).toHaveAttribute(
    'aria-expanded',
    'true'
  )
})

it('holds expansion through an unconfirmed reread, then resets only for a confirmed new holding set', () => {
  const build = (rows, version = 1) =>
    buildHoldingCompletion({
      portfolioId: 'me',
      readings: rows && completionReadings(rows, 'me', version),
      history: history(),
    })
  const { rerender } = render(<Completion data={build([holding('2330')])} viewMode="retail" />)
  const toggle = screen.getByTestId('holdings-completion-toggle')
  fireEvent.click(toggle)
  rerender(<Completion data={build(null)} viewMode="retail" />)
  expect(toggle).toHaveAttribute('aria-expanded', 'true')
  expect(screen.queryAllByTestId('holding-completion-row')).toHaveLength(0)
  rerender(<Completion data={build([holding('2330', { qty: 3 })], 2)} viewMode="retail" />)
  expect(toggle).toHaveAttribute('aria-expanded', 'true')
  rerender(<Completion data={build([holding('2317')], 3)} viewMode="retail" />)
  expect(toggle).toHaveAttribute('aria-expanded', 'false')
})
