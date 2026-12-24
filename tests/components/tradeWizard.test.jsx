// @vitest-environment jsdom

import { useEffect, useState } from 'react'
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { MemoryRouter, Route, Routes, useLocation } from 'react-router-dom'
import { createReportStorage } from '../support/dailyReportStorage.mjs'
import TradeWizard from '../../src/components/trade/TradeWizard.jsx'
import TradeWizardStep2Parse from '../../src/components/trade/TradeWizardStep2Parse.jsx'
import TradeWizardStep3Preview from '../../src/components/trade/TradeWizardStep3Preview.jsx'
import TradeWizardStep4Apply from '../../src/components/trade/TradeWizardStep4Apply.jsx'
import {
  __resetTradeAuditCacheForTests,
  recordAuditTradeEntries,
} from '../../src/lib/tradeAuditCache.js'
import {
  TRADE_BLOCK_REASON_HUMAN,
  TRADE_BLOCK_REASON_UNCONFIRMED,
} from '../../src/components/trade/tradeMessages.js'
import {
  __resetHoldingsCloudSyncRuntimeForTests,
  publishHoldingsCloudSyncStatus,
  registerHoldingsCloudSaveRuntime,
} from '../../src/lib/holdingsSync.js'

const callAiImage = vi.fn()
const tradeApplyMockState = vi.hoisted(() => ({ persistTradeApplyImpl: null }))
vi.mock('../../api/_lib/ai-provider.js', async (importActual) => ({
  ...(await importActual()),
  callAiImage: (...args) => callAiImage(...args),
  ensureAiConfigured: () => ({ provider: 'anthropic' }),
}))
vi.mock('../../src/lib/tradeApply.js', async (importActual) => {
  const actual = await importActual()
  return {
    ...actual,
    persistTradeApply: (...args) =>
      tradeApplyMockState.persistTradeApplyImpl
        ? tradeApplyMockState.persistTradeApplyImpl(...args)
        : actual.persistTradeApply(...args),
  }
})

// These cases exercise an already-acknowledged wizard. A fixed calendar date
// silently turns into an expired acknowledgement once the 90-day window passes.
const ACKED_AT = new Date().toISOString()

function createDeferredAuditResponse() {
  let resolveAudit = () => {}
  const promise = new Promise((resolve) => {
    resolveAudit = () => resolve({ ok: true, json: () => Promise.resolve({}) })
  })
  return { promise, resolveAudit }
}

function LocationProbe() {
  const location = useLocation()
  return <div data-testid="location-path">{location.pathname}</div>
}

function mockMatchMedia(matches) {
  Object.defineProperty(window, 'matchMedia', {
    writable: true,
    configurable: true,
    value: () => ({
      matches,
      media: '',
      addEventListener: () => {},
      removeEventListener: () => {},
      addListener: () => {},
      removeListener: () => {},
      onchange: null,
      dispatchEvent: () => false,
    }),
  })
}

// The owner ticks the shared date and every row the check asks about, then goes on. Tests about something else use this.
function checkRowsAndPreview() {
  for (const testId of ['trade-batch-date-check', 'trade-row-check']) {
    for (const box of screen.queryAllByTestId(testId)) {
      if (!box.checked) fireEvent.click(box)
    }
  }
  fireEvent.click(screen.getByTestId('trade-wizard-to-preview'))
}

describe('components/TradeWizard', () => {
  beforeEach(() => {
    __resetHoldingsCloudSyncRuntimeForTests()
    window.localStorage.clear()
    window.localStorage.getItem?.mockClear?.()
    window.localStorage.setItem?.mockClear?.()
    window.localStorage.removeItem?.mockClear?.()
    window.localStorage.clear?.mockClear?.()
    global.fetch = vi.fn(() => Promise.resolve({ ok: true, json: () => Promise.resolve({}) }))
  })

  afterEach(() => {
    tradeApplyMockState.persistTradeApplyImpl = null
    __resetHoldingsCloudSyncRuntimeForTests()
    vi.useRealTimers()
    vi.unstubAllGlobals()
    delete window.__designState
    delete window.__screenshotParityState
    delete window.matchMedia
    window.history.pushState({}, '', '/')
  })

  it('runs manual upload to parse to preview to apply', async () => {
    const setHoldings = vi.fn()
    const setTradeLog = vi.fn()

    render(
      <TradeWizard
        portfolioId="me"
        holdings={[{ code: '2330', name: '台積電', qty: 10, cost: 900, price: 950, value: 9500 }]}
        tradeLog={[]}
        setHoldings={setHoldings}
        setTradeLog={setTradeLog}
        toSlashDate={() => '2026-04-26'}
        disclaimerAckedAt={ACKED_AT}
      />
    )

    fireEvent.change(screen.getByTestId('manual-trade-code-input'), { target: { value: '2454' } })
    fireEvent.change(screen.getByTestId('manual-trade-name-input'), { target: { value: '聯發科' } })
    fireEvent.change(screen.getByTestId('manual-trade-date-input'), {
      target: { value: '2026-06-13' },
    })
    fireEvent.change(screen.getByTestId('manual-trade-qty-input'), { target: { value: '2' } })
    fireEvent.change(screen.getByTestId('manual-trade-price-input'), { target: { value: '1250' } })
    fireEvent.click(screen.getByTestId('manual-trade-submit-btn'))

    expect(screen.getByTestId('trade-parse-results')).toBeInTheDocument()
    const parsedDateInput = screen.getByLabelText('第 1 筆成交日期')
    expect(parsedDateInput).toHaveValue('2026-06-13')
    fireEvent.change(parsedDateInput, { target: { value: '2026-06-14' } })
    checkRowsAndPreview()

    expect(screen.getByTestId('trade-preview-panel')).toBeInTheDocument()
    expect(screen.getByText('聯發科')).toBeInTheDocument()
    fireEvent.click(screen.getByTestId('trade-confirm-btn'))

    await waitFor(() => {
      expect(screen.getByTestId('trade-wizard-applied')).toBeInTheDocument()
    })
    expect(setHoldings).toHaveBeenCalled()
    expect(setTradeLog).toHaveBeenCalled()
    expect(setTradeLog).toHaveBeenCalledWith(
      expect.arrayContaining([expect.objectContaining({ code: '2454', date: '2026/06/14' })])
    )
    expect(window.localStorage.setItem).toHaveBeenCalledWith(
      'pf-me-log-v2',
      expect.stringContaining('2454')
    )
  })

  it('blocks Step 3 apply when a sell order exceeds available holdings', () => {
    const setHoldings = vi.fn()
    const setTradeLog = vi.fn()

    render(
      <TradeWizard
        portfolioId="me"
        holdings={[{ code: '2330', name: '台積電', qty: 100, cost: 900, price: 950, value: 95000 }]}
        tradeLog={[]}
        setHoldings={setHoldings}
        setTradeLog={setTradeLog}
        toSlashDate={() => '2026-06-13'}
        disclaimerAckedAt={ACKED_AT}
      />
    )

    fireEvent.change(screen.getByTestId('manual-trade-code-input'), { target: { value: '2330' } })
    fireEvent.change(screen.getByTestId('manual-trade-name-input'), { target: { value: '台積電' } })
    fireEvent.change(screen.getByTestId('manual-trade-action-select'), {
      target: { value: '賣出' },
    })
    fireEvent.change(screen.getByTestId('manual-trade-qty-input'), { target: { value: '120' } })
    fireEvent.change(screen.getByTestId('manual-trade-price-input'), { target: { value: '960' } })
    fireEvent.click(screen.getByTestId('manual-trade-submit-btn'))
    checkRowsAndPreview()

    expect(screen.getByTestId('trade-preview-block-reason')).toHaveTextContent(
      '2330 台積電 賣出 120 股，但目前持有 100 股。'
    )
    expect(screen.getByTestId('trade-confirm-btn')).toBeDisabled()
    fireEvent.click(screen.getByTestId('trade-confirm-btn'))
    expect(setHoldings).not.toHaveBeenCalled()
    expect(setTradeLog).not.toHaveBeenCalled()
  })

  it('requires explicit row selection and filtered-batch confirmation before applying valid rows', async () => {
    const setHoldings = vi.fn()
    const setTradeLog = vi.fn()
    const buyLines = Array.from(
      { length: 9 },
      (_, index) => `買進 ${2400 + index} 100 股 @ ${50 + index}`
    )

    render(
      <TradeWizard
        portfolioId="me"
        holdings={[]}
        tradeLog={[]}
        setHoldings={setHoldings}
        setTradeLog={setTradeLog}
        toSlashDate={() => '2026-07-24'}
        disclaimerAckedAt={ACKED_AT}
      />
    )

    fireEvent.change(screen.getByTestId('trade-wizard-text-input'), {
      target: {
        value: ['賣出 2330 台積電 100 股 @ 960', ...buyLines].join('\n'),
      },
    })
    fireEvent.click(screen.getByTestId('trade-wizard-parse-text-btn'))
    expect(screen.getAllByTestId('trade-wizard-trade-row')).toHaveLength(10)

    checkRowsAndPreview()

    const staleSellCheckbox = screen.getByRole('checkbox', {
      name: /排除.*2330.*台積電/,
    })
    expect(staleSellCheckbox).not.toBeChecked()
    expect(screen.getByTestId('trade-confirm-filtered-btn')).toBeDisabled()
    expect(setHoldings).not.toHaveBeenCalled()
    expect(setTradeLog).not.toHaveBeenCalled()

    fireEvent.click(staleSellCheckbox)
    fireEvent.click(screen.getByTestId('trade-confirm-filtered-btn'))

    // Filtering only changes the draft. It must not write any of the nine buys.
    expect(setHoldings).not.toHaveBeenCalled()
    expect(setTradeLog).not.toHaveBeenCalled()
    expect(global.fetch).not.toHaveBeenCalled()

    await waitFor(() => {
      expect(screen.queryByTestId('trade-apply-row-errors')).not.toBeInTheDocument()
      expect(screen.getByTestId('trade-confirm-btn')).toBeEnabled()
    })
    expect(screen.getByText('新增筆數').parentElement).toHaveTextContent('9')

    fireEvent.click(screen.getByTestId('trade-confirm-btn'))

    await waitFor(() => {
      expect(screen.getByTestId('trade-wizard-applied')).toBeInTheDocument()
    })
    expect(setHoldings).toHaveBeenCalledTimes(1)
    expect(setTradeLog).toHaveBeenCalledTimes(1)
    expect(setTradeLog.mock.calls[0][0]).toHaveLength(9)
    expect(global.fetch).toHaveBeenCalledTimes(1)
  })

  it('warns on zero-qty rows and counts only trades that preview will apply', () => {
    render(
      <TradeWizard
        portfolioId="me"
        holdings={[]}
        tradeLog={[]}
        setHoldings={vi.fn()}
        setTradeLog={vi.fn()}
        toSlashDate={() => '2026-06-13'}
        disclaimerAckedAt={ACKED_AT}
      />
    )

    fireEvent.change(screen.getByTestId('trade-wizard-text-input'), {
      target: {
        value: '買進 2330 台積電 100 股 @ 950\n買進 2454 聯發科 0 股 @ 1200',
      },
    })
    fireEvent.click(screen.getByTestId('trade-wizard-parse-text-btn'))

    expect(screen.getAllByTestId('trade-wizard-trade-row')).toHaveLength(2)
    // A2: the unread quantity is blank, not 0, and the row says what is missing.
    expect(screen.getByLabelText('第 2 筆股數')).toHaveValue('')
    expect(screen.getByTestId('trade-row-warning')).toHaveTextContent(
      '讀不出股數，請補上。沒補的話這筆不會套用。'
    )
    expect(screen.getByTestId('trade-parse-notice')).toHaveTextContent(
      '2454 聯發科：讀不出股數，請補上'
    )

    checkRowsAndPreview()

    const summaryCell = screen.getByText('新增筆數').parentElement
    expect(summaryCell).toHaveTextContent('1')
    expect(screen.getByText('台積電')).toBeInTheDocument()
    expect(screen.queryByText('聯發科')).not.toBeInTheDocument()
  })

  it('A2: pasted lots reach the preview as 1000 shares each, and an unread line is quoted back', () => {
    render(
      <TradeWizard
        portfolioId="me"
        holdings={[]}
        tradeLog={[]}
        setHoldings={vi.fn()}
        setTradeLog={vi.fn()}
        toSlashDate={() => '2026-06-13'}
        disclaimerAckedAt={ACKED_AT}
      />
    )

    fireEvent.change(screen.getByTestId('trade-wizard-text-input'), {
      target: { value: '買進 台積電(2330) 1張 @ 950\n買進 聯發科 1張 1200' },
    })
    fireEvent.click(screen.getByTestId('trade-wizard-parse-text-btn'))

    expect(screen.getAllByTestId('trade-wizard-trade-row')).toHaveLength(1)
    expect(screen.getByLabelText('第 1 筆股數')).toHaveValue('1000')
    expect(screen.getByLabelText('第 1 筆成交價')).toHaveValue('950')
    expect(screen.getByTestId('trade-parse-notice')).toHaveTextContent(
      '第 2 行讀不出來，沒有列入：「買進 聯發科 1張 1200」（看不出哪個數字是股票代號，請把代號寫在最前面，例如 2330 買進 1000股 950元）'
    )
  })

  it('A2: says which line could not be read when nothing could be read', () => {
    render(
      <TradeWizard
        portfolioId="me"
        holdings={[]}
        tradeLog={[]}
        setHoldings={vi.fn()}
        setTradeLog={vi.fn()}
        toSlashDate={() => '2026-06-13'}
        disclaimerAckedAt={ACKED_AT}
      />
    )

    fireEvent.change(screen.getByTestId('trade-wizard-text-input'), {
      target: { value: '買進 台積電 1張 950' },
    })
    fireEvent.click(screen.getByTestId('trade-wizard-parse-text-btn'))

    expect(screen.getByTestId('trade-wizard-error')).toHaveTextContent('第 1 行讀不出來')
    expect(screen.queryByTestId('trade-parse-results')).not.toBeInTheDocument()
  })

  it('lets Step 2 edit qty and price before preview and recomputes the diff', () => {
    render(
      <TradeWizard
        portfolioId="me"
        holdings={[]}
        tradeLog={[]}
        setHoldings={vi.fn()}
        setTradeLog={vi.fn()}
        toSlashDate={() => '2026-06-13'}
        disclaimerAckedAt={ACKED_AT}
      />
    )

    fireEvent.change(screen.getByTestId('trade-wizard-text-input'), {
      target: { value: '買進 2330 台積電 0 股 @ 950' },
    })
    fireEvent.click(screen.getByTestId('trade-wizard-parse-text-btn'))

    expect(screen.getByTestId('trade-row-warning')).toHaveTextContent('讀不出股數，請補上')
    expect(screen.getByTestId('trade-wizard-to-preview')).toBeDisabled()

    // A figure the owner typed that cannot be a trade keeps its own wording.
    fireEvent.change(screen.getByLabelText('第 1 筆股數'), { target: { value: '0' } })
    expect(screen.getByTestId('trade-row-warning')).toHaveTextContent(
      '股數格式不正確，請輸入正整數（可含千分位逗號）'
    )

    fireEvent.change(screen.getByLabelText('第 1 筆股數'), { target: { value: '200' } })
    fireEvent.change(screen.getByLabelText('第 1 筆成交價'), { target: { value: '960' } })

    expect(screen.queryByTestId('trade-row-warning')).not.toBeInTheDocument()
    checkRowsAndPreview()

    expect(screen.getByTestId('trade-preview-panel')).toBeInTheDocument()
    expect(screen.getByText('+200 股')).toBeInTheDocument()
    expect(screen.getByText('後：200 股 / 市值 192,000')).toBeInTheDocument()
    expect(screen.getByText('新增筆數').parentElement).toHaveTextContent('1')
  })

  // B-NEW-001 R2 (Codex R1 finding 1 · 2026-05-25): the Step 4
  // `再上傳一筆` reset must clear `tradeNote` state. Pre-R2 the note
  // survived across reset, silently attaching to the next trade
  // batch — real data-contamination class.
  it('B-NEW-001 R2: reset() clears tradeNote so the next batch does not inherit a stale note', async () => {
    const setHoldings = vi.fn()
    const setTradeLog = vi.fn()
    let capturedAuditBodies = []
    global.fetch = vi.fn((url, init) => {
      capturedAuditBodies.push(init?.body ? JSON.parse(init.body) : null)
      return Promise.resolve({ ok: true, json: () => Promise.resolve({}) })
    })

    render(
      <TradeWizard
        portfolioId="me"
        holdings={[{ code: '2330', name: '台積電', qty: 10, cost: 900, price: 950, value: 9500 }]}
        tradeLog={[]}
        setHoldings={setHoldings}
        setTradeLog={setTradeLog}
        toSlashDate={() => '2026-04-26'}
        disclaimerAckedAt={ACKED_AT}
      />
    )

    // First trade with a note.
    fireEvent.change(screen.getByTestId('manual-trade-code-input'), { target: { value: '2454' } })
    fireEvent.change(screen.getByTestId('manual-trade-name-input'), { target: { value: '聯發科' } })
    fireEvent.change(screen.getByTestId('manual-trade-qty-input'), { target: { value: '2' } })
    fireEvent.change(screen.getByTestId('manual-trade-price-input'), { target: { value: '1250' } })
    fireEvent.click(screen.getByTestId('manual-trade-submit-btn'))

    const noteTextarea = screen.getByTestId('trade-note-textarea')
    fireEvent.change(noteTextarea, { target: { value: 'A 號標的的關鍵理由' } })

    checkRowsAndPreview()
    fireEvent.click(screen.getByTestId('trade-confirm-btn'))

    await waitFor(() => {
      expect(screen.getByTestId('trade-wizard-applied')).toBeInTheDocument()
    })

    // Capture the first audit payload's memoAnswers as the baseline.
    const firstAudit = capturedAuditBodies.at(-1)
    expect(firstAudit?.after?.memoAnswers).toEqual(['A 號標的的關鍵理由'])

    // Reset and submit a second trade WITHOUT typing a new note.
    const resetBtn = document.querySelector('button.trade-done-reset')
    expect(resetBtn).not.toBeNull()
    fireEvent.click(/** @type {HTMLButtonElement} */ (resetBtn))

    fireEvent.change(screen.getByTestId('manual-trade-code-input'), { target: { value: '2891' } })
    fireEvent.change(screen.getByTestId('manual-trade-name-input'), { target: { value: '中信金' } })
    fireEvent.change(screen.getByTestId('manual-trade-qty-input'), { target: { value: '10' } })
    fireEvent.change(screen.getByTestId('manual-trade-price-input'), { target: { value: '40' } })
    fireEvent.click(screen.getByTestId('manual-trade-submit-btn'))

    // The textarea should now show an empty value (no stale carry-over).
    expect(
      /** @type {HTMLTextAreaElement} */ (screen.getByTestId('trade-note-textarea')).value
    ).toBe('')

    checkRowsAndPreview()
    fireEvent.click(screen.getByTestId('trade-confirm-btn'))

    await waitFor(() => {
      expect(screen.getByTestId('trade-wizard-applied')).toBeInTheDocument()
    })

    // Second batch's memoAnswers MUST be empty — no carry-over from
    // the first batch.
    const secondAudit = capturedAuditBodies.at(-1)
    expect(secondAudit?.after?.memoAnswers).toEqual([])
    // Belt-and-braces: no entry in the second batch carries the
    // first note text.
    const secondEntries = secondAudit?.after?.appendedTradeLogEntries || []
    for (const entry of secondEntries) {
      const flat = JSON.stringify(entry.qa || [])
      expect(flat).not.toContain('A 號標的的關鍵理由')
    }
  })

  it('accepts TW leveraged ETF codes with an L suffix in manual trade entry', async () => {
    const setHoldings = vi.fn()
    const setTradeLog = vi.fn()

    render(
      <TradeWizard
        portfolioId="me"
        holdings={[]}
        tradeLog={[]}
        setHoldings={setHoldings}
        setTradeLog={setTradeLog}
        toSlashDate={() => '2026-04-26'}
      />
    )

    fireEvent.change(screen.getByTestId('manual-trade-code-input'), {
      target: { value: '00637l' },
    })
    fireEvent.change(screen.getByTestId('manual-trade-name-input'), {
      target: { value: '滬深300正2' },
    })
    fireEvent.change(screen.getByTestId('manual-trade-qty-input'), { target: { value: '141' } })
    fireEvent.change(screen.getByTestId('manual-trade-price-input'), { target: { value: '18.99' } })

    expect(screen.getByTestId('manual-trade-submit-btn')).toBeEnabled()

    fireEvent.click(screen.getByTestId('manual-trade-submit-btn'))
    expect(screen.getByTestId('trade-parse-results')).toHaveTextContent('00637L')
  })

  it('accepts 5-digit numeric ETF codes (00878 高股息) in manual trade entry', () => {
    render(
      <TradeWizard
        portfolioId="me"
        holdings={[]}
        tradeLog={[]}
        setHoldings={vi.fn()}
        setTradeLog={vi.fn()}
        toSlashDate={() => '2026-04-26'}
      />
    )

    fireEvent.change(screen.getByTestId('manual-trade-code-input'), {
      target: { value: '00878' },
    })
    fireEvent.change(screen.getByTestId('manual-trade-name-input'), {
      target: { value: '國泰永續高股息' },
    })
    fireEvent.change(screen.getByTestId('manual-trade-qty-input'), { target: { value: '1000' } })
    fireEvent.change(screen.getByTestId('manual-trade-price-input'), { target: { value: '22.5' } })

    expect(screen.queryByTestId('manual-trade-code-error')).toBeNull()
    expect(screen.getByTestId('manual-trade-submit-btn')).toBeEnabled()
    fireEvent.click(screen.getByTestId('manual-trade-submit-btn'))
    expect(screen.getByTestId('trade-parse-results')).toHaveTextContent('00878')
  })

  it('accepts 4-digit + letter preferred-share codes (2891B 中信金特) in manual trade entry', () => {
    render(
      <TradeWizard
        portfolioId="me"
        holdings={[]}
        tradeLog={[]}
        setHoldings={vi.fn()}
        setTradeLog={vi.fn()}
        toSlashDate={() => '2026-04-26'}
      />
    )

    fireEvent.change(screen.getByTestId('manual-trade-code-input'), {
      target: { value: '2891B' },
    })
    fireEvent.change(screen.getByTestId('manual-trade-qty-input'), { target: { value: '10' } })
    fireEvent.change(screen.getByTestId('manual-trade-price-input'), { target: { value: '40' } })

    expect(screen.getByTestId('manual-trade-submit-btn')).toBeEnabled()
    fireEvent.click(screen.getByTestId('manual-trade-submit-btn'))
    expect(screen.getByTestId('trade-parse-results')).toHaveTextContent('2891B')
  })

  it('keeps submit disabled and surfaces a format hint for an invalid manual code', () => {
    render(
      <TradeWizard
        portfolioId="me"
        holdings={[]}
        tradeLog={[]}
        setHoldings={vi.fn()}
        setTradeLog={vi.fn()}
        toSlashDate={() => '2026-04-26'}
      />
    )

    // Two digits is not a valid TW instrument code — the old silent-disabled
    // button gave the user no clue why nothing happened.
    fireEvent.change(screen.getByTestId('manual-trade-code-input'), { target: { value: '12' } })
    fireEvent.change(screen.getByTestId('manual-trade-qty-input'), { target: { value: '100' } })
    fireEvent.change(screen.getByTestId('manual-trade-price-input'), { target: { value: '50' } })

    expect(screen.getByTestId('manual-trade-code-error')).toBeInTheDocument()
    expect(screen.getByTestId('manual-trade-submit-btn')).toBeDisabled()
  })

  it('routes CSV uploads through the text parser instead of OCR', async () => {
    render(
      <TradeWizard
        portfolioId="me"
        holdings={[]}
        tradeLog={[]}
        setHoldings={vi.fn()}
        setTradeLog={vi.fn()}
        toSlashDate={() => '2026-04-26'}
      />
    )

    expect(screen.getByTestId('trade-wizard-file-input')).toHaveAttribute(
      'accept',
      expect.stringContaining('.csv')
    )

    const file = new File(
      ['成交日期,買賣別,股票代號,股票名稱,成交股數,成交價\n115/06/13,買進,2330,台積電,1000,950'],
      'broker.csv',
      { type: 'text/csv' }
    )
    fireEvent.change(screen.getByTestId('trade-wizard-file-input'), {
      target: { files: [file] },
    })
    fireEvent.click(screen.getByRole('button', { name: '解析 CSV/文字' }))

    await waitFor(() => {
      expect(screen.getByTestId('trade-parse-results')).toBeInTheDocument()
    })
    expect(screen.getByTestId('trade-parse-results')).toHaveTextContent('台積電')
    expect(screen.getByLabelText('第 1 筆股數')).toHaveValue('1000')
    expect(screen.getByText('股')).toBeInTheDocument()
    expect(global.fetch).not.toHaveBeenCalled()
  })

  it('blocks Step 2 advance until every unspecified trade action is explicitly confirmed', async () => {
    render(
      <TradeWizard
        portfolioId="me"
        holdings={[{ code: 'TSMC', name: 'TSMC', qty: 10, cost: 900, price: 950, value: 9500 }]}
        tradeLog={[]}
        setHoldings={vi.fn()}
        setTradeLog={vi.fn()}
        toSlashDate={() => '2026-04-26'}
        disclaimerAckedAt={ACKED_AT}
      />
    )

    fireEvent.change(screen.getByTestId('trade-wizard-text-input'), {
      target: { value: 'TSMC 100 @ 950' },
    })
    fireEvent.click(screen.getByTestId('trade-wizard-parse-text-btn'))

    const nextButton = screen.getByTestId('trade-wizard-to-preview')
    expect(screen.getByTestId('trade-action-warning')).toHaveTextContent('未指定動作')
    expect(nextButton).toBeDisabled()
    expect(nextButton).toHaveAttribute('title', TRADE_BLOCK_REASON_HUMAN)

    fireEvent.change(screen.getByLabelText('第 1 筆方向'), { target: { value: '買進' } })

    expect(screen.queryByTestId('trade-action-warning')).not.toBeInTheDocument()
    // The direction is settled. The unknown code is a separate question, with its own box.
    expect(screen.getByTestId('trade-wizard-to-preview')).toBeDisabled()
    checkRowsAndPreview()

    expect(screen.getByTestId('trade-preview-panel')).toBeInTheDocument()
    expect(screen.getByTestId('trade-confirm-btn')).toBeEnabled()

    fireEvent.click(screen.getByTestId('trade-confirm-btn'))

    await waitFor(() => {
      expect(screen.getByTestId('trade-wizard-applied')).toBeInTheDocument()
    })
  })

  it('uses a counted block reason for multiple unspecified trade actions', () => {
    render(
      <TradeWizard
        portfolioId="me"
        holdings={[]}
        tradeLog={[]}
        setHoldings={vi.fn()}
        setTradeLog={vi.fn()}
        toSlashDate={() => '2026-06-13'}
        disclaimerAckedAt={ACKED_AT}
      />
    )

    fireEvent.change(screen.getByTestId('trade-wizard-text-input'), {
      target: {
        value: '2330 台積電 100 @ 950\n2454 聯發科 200 @ 1200',
      },
    })
    fireEvent.click(screen.getByTestId('trade-wizard-parse-text-btn'))

    const nextButton = screen.getByTestId('trade-wizard-to-preview')
    expect(nextButton).toBeDisabled()
    expect(nextButton).toHaveAttribute('title', '有 2 筆未指定買賣方向，請在解析表逐筆確認')
  })

  // PD wave 1 A1: the upload page used to lead with a button that loaded two invented trades
  // (3017 buy, 3013 sell) which could then be confirmed into the real holdings and log. The whole
  // path is gone, so no URL, design state or leftover storage row may bring a trade into the wizard.
  it('A1: nothing outside the three inputs can put a trade into the wizard', () => {
    window.__designState = { tradeStep: 'preview' }
    window.__screenshotParityState = { captureState: { tradeStep: 'done' } }
    window.history.pushState({}, '', '/trade?tradeStep=preview')
    window.localStorage.getItem.mockImplementation((key) =>
      key === 'screenshot-parity-trade-rows-v1'
        ? JSON.stringify([{ code: '3017', name: '奇鋐', action: 'BUY', qty: 1, price: 1905 }])
        : null
    )

    render(
      <TradeWizard
        portfolioId="me"
        holdings={[]}
        tradeLog={[]}
        setHoldings={vi.fn()}
        setTradeLog={vi.fn()}
        toSlashDate={() => '2026-06-13'}
        disclaimerAckedAt={ACKED_AT}
      />
    )

    expect(screen.getByTestId('trade-wizard-file-input')).toBeInTheDocument()
    expect(screen.queryByTestId('trade-parse-results')).not.toBeInTheDocument()
    expect(screen.queryByTestId('trade-preview-panel')).not.toBeInTheDocument()
    expect(screen.queryByTestId('trade-wizard-applied')).not.toBeInTheDocument()
    expect(document.body).not.toHaveTextContent('3017')
    expect(document.body).not.toHaveTextContent('奇鋐')
    window.localStorage.getItem.mockReset()
  })

  it('A1: no button on the untouched upload page can move the wizard past step 1', () => {
    render(
      <TradeWizard
        portfolioId="me"
        holdings={[]}
        tradeLog={[]}
        setHoldings={vi.fn()}
        setTradeLog={vi.fn()}
        toSlashDate={() => '2026-06-13'}
        disclaimerAckedAt={ACKED_AT}
      />
    )

    expect(screen.queryByText(/進入解析確認/)).not.toBeInTheDocument()
    expect(document.body).not.toHaveTextContent('示範')
    expect(document.body).not.toHaveTextContent('範例')
    for (const button of screen.getAllByRole('button')) fireEvent.click(button)
    expect(screen.queryByTestId('trade-parse-results')).not.toBeInTheDocument()
    expect(document.querySelector('[data-trade-step]')).toHaveAttribute('data-trade-step', 'upload')
  })

  it('A1: the three cards lead to the three real inputs', () => {
    render(
      <TradeWizard
        portfolioId="me"
        holdings={[]}
        tradeLog={[]}
        setHoldings={vi.fn()}
        setTradeLog={vi.fn()}
        toSlashDate={() => '2026-06-13'}
        disclaimerAckedAt={ACKED_AT}
      />
    )

    const targets = Array.from(
      document.querySelectorAll('.trade-upload-card-grid label.trade-upload-card')
    ).map((card) => document.getElementById(card.getAttribute('for') || '')?.dataset.testid)
    expect(targets).toEqual([
      'trade-wizard-file-input',
      'trade-wizard-text-input',
      'manual-trade-code-input',
    ])
  })

  it('keeps Step 2 mobile edit controls at a 44px touch target', () => {
    mockMatchMedia(true)

    render(
      <TradeWizardStep2Parse
        trades={[
          {
            action: '買進',
            code: '2330',
            name: '台積電',
            qty: 100,
            price: 950,
            date: '2026/06/13',
          },
        ]}
        onChangeTrade={vi.fn()}
        onBack={vi.fn()}
        onNext={vi.fn()}
      />
    )

    expect(screen.getByLabelText('第 1 筆方向').style.minHeight).toBe('44px')
    expect(screen.getByLabelText('第 1 筆股數').style.minHeight).toBe('44px')
    expect(screen.getByLabelText('第 1 筆成交價').style.minHeight).toBe('44px')
  })

  it('distinguishes explicit confidence 0 from missing confidence', () => {
    render(
      <TradeWizardStep2Parse
        trades={[
          {
            action: '買進',
            code: '2330',
            name: '台積電',
            qty: 100,
            price: 950,
            date: '2026/06/13',
            confidence: 0,
          },
          {
            action: '買進',
            code: '2454',
            name: '聯發科',
            qty: 200,
            price: 1200,
            date: '2026/06/13',
            confidence: 80,
          },
        ]}
        onChangeTrade={vi.fn()}
        onBack={vi.fn()}
        onNext={vi.fn()}
      />
    )

    expect(screen.getByText(/信心 40%/)).toBeInTheDocument()
    expect(screen.getByText('0%')).toBeInTheDocument()
    expect(screen.getByText('80%')).toBeInTheDocument()
  })

  it('surfaces a notice when OCR hold rows are skipped as non-trades', async () => {
    class MockFileReader {
      readAsDataURL() {
        this.onload?.({ target: { result: 'data:image/png;base64,abc123' } })
      }
    }

    vi.stubGlobal('FileReader', MockFileReader)
    global.fetch = vi.fn(() =>
      Promise.resolve({
        ok: true,
        json: () =>
          Promise.resolve({
            tradeDate: '2026/06/13',
            trades: [
              { action: 'hold', code: '2454', name: '聯發科', qty: 500, price: 1200 },
              { action: 'sell', code: '2330', name: '台積電', qty: 100, price: 950 },
            ],
          }),
      })
    )

    render(
      <TradeWizard
        portfolioId="me"
        holdings={[{ code: '2330', name: '台積電', qty: 100, cost: 900, price: 950, value: 95000 }]}
        tradeLog={[]}
        setHoldings={vi.fn()}
        setTradeLog={vi.fn()}
        toSlashDate={() => '2026-06-13'}
        disclaimerAckedAt={ACKED_AT}
      />
    )

    const file = new File(['fake'], 'trade.png', { type: 'image/png' })
    fireEvent.change(screen.getByTestId('trade-wizard-file-input'), {
      target: { files: [file] },
    })
    fireEvent.click(screen.getByRole('button', { name: '解析截圖' }))

    await waitFor(() => {
      expect(screen.getByTestId('trade-parse-notice')).toHaveTextContent('1 筆庫存(非成交)已略過')
    })
    expect(screen.getAllByTestId('trade-wizard-trade-row')).toHaveLength(1)
    expect(screen.getByText('台積電')).toBeInTheDocument()
    expect(screen.queryByText('聯發科')).not.toBeInTheDocument()
  })

  // 2026-05-24 (Charter P2 R3.1 + R4 Codex finding #1): regression-lock the
  // realized-P&L + total-value sentinel display. Pre-R3.1 the code did
  // `Number(preview?.realizedPnl || 0)`, which silently coerced missing
  // field to 0 and fabricated `$0 / 無實現損益` regardless of real trade.
  // R3.1 switched to a `—` sentinel when the field is missing.
  // This test locks the sentinel so any regression back to fabrication
  // (e.g., someone "simplifies" to `|| 0`) is caught by CI.
  it('renders sentinel — / 算不出來 when preview.realizedPnl is undefined (R3.1 regression lock)', () => {
    render(
      <TradeWizardStep3Preview
        preview={{
          trades: [{ code: 'TSMC', action: '買進' }],
          changes: [
            {
              code: 'TSMC',
              name: 'TSMC',
              beforeQty: 0,
              afterQty: 100,
              beforeValue: 0,
              afterValue: 95000,
            },
          ],
          // Intentionally omit `realizedPnl` to exercise the sentinel branch.
          // Also omit `after` to exercise the totalValue sentinel.
        }}
        onBack={vi.fn()}
        onApply={vi.fn()}
      />
    )
    expect(screen.getByText('成本不明，算不出來')).toBeInTheDocument()
    expect(screen.getByText('待計算')).toBeInTheDocument()
    // Sentinel `—` rendered for both realized + total cells. Both should
    // appear in the rendered output (we don't tie to specific cell because
    // both cells share the same sentinel character).
    expect(screen.getAllByText('—').length).toBeGreaterThanOrEqual(2)
    // CRITICAL: must NOT show the pre-R3.1 fabrication.
    expect(screen.queryByText('無實現損益')).not.toBeInTheDocument()
  })

  it('renders real realized P&L when preview.realizedPnl is a finite non-zero number (R3.1 control)', () => {
    render(
      <TradeWizardStep3Preview
        preview={{
          trades: [{ code: 'TSMC', action: '賣出' }],
          changes: [
            {
              code: 'TSMC',
              name: 'TSMC',
              beforeQty: 100,
              afterQty: 0,
              beforeValue: 95000,
              afterValue: 0,
            },
          ],
          realizedPnl: -2500,
          after: [],
        }}
        onBack={vi.fn()}
        onApply={vi.fn()}
      />
    )
    expect(screen.getByText('−$2,500')).toBeInTheDocument()
    expect(screen.getByText('沒扣賣出的手續費和交易稅')).toBeInTheDocument()
    expect(screen.queryByText('成本不明，算不出來')).not.toBeInTheDocument()
  })

  it('flags a brand-new position (前 0 股) as 新標的, not an existing one', () => {
    // Safety net for the widened manual-code regex: a mistyped code (02330)
    // shows up here as a NEW position so the user catches it before applying.
    render(
      <TradeWizardStep3Preview
        preview={{
          trades: [
            { code: '00878', action: '買進' },
            { code: '2330', action: '買進' },
          ],
          changes: [
            {
              code: '00878',
              name: '國泰永續高股息',
              beforeQty: 0,
              afterQty: 1000,
              beforeValue: 0,
              afterValue: 22000,
            },
            {
              code: '2330',
              name: '台積電',
              beforeQty: 1000,
              afterQty: 2000,
              beforeValue: 950000,
              afterValue: 1900000,
            },
          ],
        }}
        onBack={vi.fn()}
        onApply={vi.fn()}
      />
    )
    // Exactly one 新標的 badge — on the new 00878 card, not the existing 2330.
    expect(screen.getAllByTestId('trade-diff-new')).toHaveLength(1)
    const rows = screen.getAllByTestId('trade-wizard-diff-row')
    expect(rows[0]).toHaveTextContent('00878')
    expect(rows[0]).toHaveTextContent('新標的')
    expect(rows[1]).toHaveTextContent('2330')
    expect(rows[1]).not.toHaveTextContent('新標的')
  })

  it('keeps the disclaimer signature button on one line in Step 3', () => {
    render(
      <TradeWizardStep3Preview
        preview={{
          trades: [{ code: 'TSMC', action: '買進' }],
          changes: [
            {
              code: 'TSMC',
              name: 'TSMC',
              beforeQty: 0,
              afterQty: 100,
              beforeValue: 0,
              afterValue: 95000,
            },
          ],
        }}
        onBack={vi.fn()}
        onApply={vi.fn()}
        onRequestDisclaimer={vi.fn()}
      />
    )

    const signatureButton = screen.getByTestId('trade-disclaimer-open-btn')
    expect(signatureButton.style.whiteSpace).toBe('nowrap')
    expect(signatureButton.style.overflow).toBe('hidden')
    expect(signatureButton.style.textOverflow).toBe('ellipsis')
  })

  it('renders Step 4 timestamp from applyResult.appliedAt instead of render time', () => {
    const appliedAt = new Date(2026, 5, 13, 14, 8).toISOString()
    vi.useFakeTimers()
    vi.setSystemTime(new Date(2026, 5, 13, 15, 30))

    render(
      <TradeWizardStep4Apply
        portfolioId="me"
        result={{ entries: [{ code: '2330' }], appliedAt }}
        onReset={vi.fn()}
      />
    )

    const kicker = document.querySelector('.trade-done-kicker')
    expect(kicker).toHaveTextContent('套用完成 · 06/13 14:08')
    expect(kicker).not.toHaveTextContent('15:30')
  })

  // Z-#109. `persistTradeApply` has always returned `auditSaved`, but nothing in src/ or api/ read
  // it — the flag was produced and never wired, so Step 4 told the user 「日誌與部位都同步好了」even
  // when the compliance audit record never reached the server. The holdings DID apply; only the
  // audit write failed, and that split outcome is precisely what the screen has to say out loud.
  it('Z-#109: Step 4 says the audit record failed instead of claiming everything synced', () => {
    render(
      <TradeWizardStep4Apply
        portfolioId="me"
        result={{ entries: [{ code: '2330' }], applied: true, auditSaved: false, retryable: true }}
        onReset={vi.fn()}
      />
    )

    const applied = document.querySelector('[data-testid="trade-wizard-applied"]')
    expect(applied).toHaveTextContent('1 筆已記入')
    // The claim that everything is in sync is the part that was false.
    expect(applied).not.toHaveTextContent('日誌與部位都同步好了')

    const auditWarning = document.querySelector('[data-testid="trade-audit-unsaved"]')
    expect(auditWarning).toBeTruthy()
    expect(auditWarning).toHaveTextContent('稽核紀錄')
  })

  it('Z-#109: a saved audit keeps the plain success copy and shows no warning', () => {
    render(
      <TradeWizardStep4Apply
        portfolioId="me"
        result={{ entries: [{ code: '2330' }], applied: true, auditSaved: true }}
        onReset={vi.fn()}
      />
    )

    expect(document.querySelector('[data-testid="trade-wizard-applied"]')).toHaveTextContent(
      '日誌與部位都同步好了'
    )
    expect(document.querySelector('[data-testid="trade-audit-unsaved"]')).toBeNull()
  })

  it('C-fix-11 Item 2: Step 4 reflects real cloud sync status and exposes retry when failed', () => {
    __resetHoldingsCloudSyncRuntimeForTests()
    const retry = vi.fn()
    const unregister = registerHoldingsCloudSaveRuntime('me', { cloudEnabled: true, retry })
    try {
      publishHoldingsCloudSyncStatus('me', 'saving')
      const { rerender } = render(
        <TradeWizardStep4Apply
          portfolioId="me"
          result={{ entries: [{ code: '9901' }], applied: true, auditSaved: true }}
          onReset={vi.fn()}
        />
      )
      expect(screen.getByTestId('trade-wizard-applied')).toHaveTextContent(
        '已記在這台，正在送到主機…'
      )

      act(() => publishHoldingsCloudSyncStatus('me', 'failed'))
      expect(screen.getByTestId('trade-wizard-applied')).toHaveTextContent(
        '只記在這台，還沒送到主機。'
      )
      expect(screen.getByTestId('trade-wizard-applied')).not.toHaveTextContent('同步好了')
      fireEvent.click(screen.getByTestId('trade-sync-retry-btn'))
      expect(retry).toHaveBeenCalledTimes(1)

      act(() => publishHoldingsCloudSyncStatus('me', 'blocked'))
      expect(screen.getByTestId('trade-wizard-applied')).toHaveTextContent(
        '主機先擋下來了，請看上面的提示。'
      )

      act(() => publishHoldingsCloudSyncStatus('me', 'local-only'))
      expect(screen.getByTestId('trade-wizard-applied')).toHaveTextContent('日誌與部位已記在這台。')

      act(() => publishHoldingsCloudSyncStatus('me', 'saved'))
      rerender(
        <TradeWizardStep4Apply
          portfolioId="me"
          result={{ entries: [{ code: '9901' }], applied: true, auditSaved: true }}
          onReset={vi.fn()}
        />
      )
      expect(screen.getByTestId('trade-wizard-applied')).toHaveTextContent('日誌與部位都同步好了。')
    } finally {
      unregister()
      __resetHoldingsCloudSyncRuntimeForTests()
    }
  })

  it('disables Step 3 confirm when a defensive block reason is present', () => {
    const onApply = vi.fn()

    render(
      <TradeWizardStep3Preview
        preview={{
          trades: [{ code: 'TSMC', action: '買進' }],
          changes: [
            {
              code: 'TSMC',
              name: 'TSMC',
              beforeQty: 0,
              afterQty: 100,
              beforeValue: 0,
              afterValue: 95000,
            },
          ],
        }}
        onBack={vi.fn()}
        onApply={onApply}
        blockReason={TRADE_BLOCK_REASON_UNCONFIRMED}
      />
    )

    expect(screen.getByTestId('trade-preview-block-reason')).toHaveTextContent(
      TRADE_BLOCK_REASON_UNCONFIRMED
    )
    expect(screen.getByTestId('trade-confirm-btn')).toBeDisabled()

    fireEvent.click(screen.getByTestId('trade-confirm-btn'))
    expect(onApply).not.toHaveBeenCalled()
  })

  it('disables confirm while applying after confirmed unspecified actions advance', async () => {
    let resolveAudit
    global.fetch = vi.fn(
      () =>
        new Promise((resolve) => {
          resolveAudit = () => resolve({ ok: true, json: () => Promise.resolve({}) })
        })
    )

    render(
      <TradeWizard
        portfolioId="me"
        holdings={[{ code: 'TSMC', name: 'TSMC', qty: 10, cost: 900, price: 950, value: 9500 }]}
        tradeLog={[]}
        setHoldings={vi.fn()}
        setTradeLog={vi.fn()}
        toSlashDate={() => '2026-04-26'}
        disclaimerAckedAt={ACKED_AT}
      />
    )

    fireEvent.change(screen.getByTestId('trade-wizard-text-input'), {
      target: { value: 'TSMC 100 @ 950' },
    })
    fireEvent.click(screen.getByTestId('trade-wizard-parse-text-btn'))

    expect(screen.getByTestId('trade-action-warning')).toHaveTextContent('未指定動作')
    expect(screen.getByTestId('trade-wizard-to-preview')).toBeDisabled()

    fireEvent.change(screen.getByLabelText('第 1 筆方向'), { target: { value: '買進' } })

    checkRowsAndPreview()
    fireEvent.click(screen.getByTestId('trade-confirm-btn'))

    expect(screen.getByTestId('trade-confirm-btn')).toBeDisabled()
    expect(screen.getByTestId('trade-confirm-btn')).toHaveAttribute('data-applying', 'true')

    resolveAudit()
    await waitFor(() => {
      expect(screen.getByTestId('trade-wizard-applied')).toBeInTheDocument()
    })
  })

  it('guards synchronous double apply clicks so persistence and audit run once', async () => {
    const setHoldings = vi.fn()
    const setTradeLog = vi.fn()
    const audit = createDeferredAuditResponse()
    global.fetch = vi.fn(() => audit.promise)

    render(
      <TradeWizard
        portfolioId="me"
        holdings={[{ code: '2330', name: '台積電', qty: 10, cost: 900, price: 950, value: 9500 }]}
        tradeLog={[]}
        setHoldings={setHoldings}
        setTradeLog={setTradeLog}
        toSlashDate={() => '2026-04-26'}
        disclaimerAckedAt={ACKED_AT}
      />
    )

    fireEvent.change(screen.getByTestId('manual-trade-code-input'), { target: { value: '2454' } })
    fireEvent.change(screen.getByTestId('manual-trade-name-input'), { target: { value: '聯發科' } })
    fireEvent.change(screen.getByTestId('manual-trade-qty-input'), { target: { value: '2' } })
    fireEvent.change(screen.getByTestId('manual-trade-price-input'), { target: { value: '1250' } })
    fireEvent.click(screen.getByTestId('manual-trade-submit-btn'))
    checkRowsAndPreview()

    const confirmButton = screen.getByTestId('trade-confirm-btn')
    await act(async () => {
      confirmButton.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }))
      confirmButton.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }))
    })

    expect(setHoldings).toHaveBeenCalledTimes(1)
    expect(setTradeLog).toHaveBeenCalledTimes(1)
    expect(global.fetch).toHaveBeenCalledTimes(1)
    expect(
      window.localStorage.setItem.mock.calls.filter(([key]) => key === 'pf-me-holdings-v2')
    ).toHaveLength(1)
    expect(
      window.localStorage.setItem.mock.calls.filter(([key]) => key === 'pf-me-log-v2')
    ).toHaveLength(1)

    audit.resolveAudit()
    await waitFor(() => {
      expect(screen.getByTestId('trade-wizard-applied')).toBeInTheDocument()
    })
  })

  it('guards synchronous double disclaimer confirm clicks so apply runs once', async () => {
    const setHoldings = vi.fn()
    const setTradeLog = vi.fn()
    const audit = createDeferredAuditResponse()
    global.fetch = vi.fn(() => audit.promise)

    render(
      <TradeWizard
        portfolioId="me"
        holdings={[{ code: '2330', name: '台積電', qty: 10, cost: 900, price: 950, value: 9500 }]}
        tradeLog={[]}
        setHoldings={setHoldings}
        setTradeLog={setTradeLog}
        toSlashDate={() => '2026-04-26'}
      />
    )

    fireEvent.change(screen.getByTestId('manual-trade-code-input'), { target: { value: '2454' } })
    fireEvent.change(screen.getByTestId('manual-trade-name-input'), { target: { value: '聯發科' } })
    fireEvent.change(screen.getByTestId('manual-trade-qty-input'), { target: { value: '2' } })
    fireEvent.change(screen.getByTestId('manual-trade-price-input'), { target: { value: '1250' } })
    fireEvent.click(screen.getByTestId('manual-trade-submit-btn'))
    checkRowsAndPreview()
    fireEvent.click(screen.getByTestId('trade-disclaimer-open-btn'))
    fireEvent.click(screen.getByTestId('trade-disclaimer-checkbox'))

    const disclaimerConfirmButton = screen.getByTestId('trade-disclaimer-enter-btn')
    await act(async () => {
      disclaimerConfirmButton.dispatchEvent(
        new MouseEvent('click', { bubbles: true, cancelable: true })
      )
      disclaimerConfirmButton.dispatchEvent(
        new MouseEvent('click', { bubbles: true, cancelable: true })
      )
    })

    expect(setHoldings).toHaveBeenCalledTimes(1)
    expect(setTradeLog).toHaveBeenCalledTimes(1)
    expect(global.fetch).toHaveBeenCalledTimes(1)

    audit.resolveAudit()
    await waitFor(() => {
      expect(screen.getByTestId('trade-wizard-applied')).toBeInTheDocument()
    })
  })

  it('does not render raw auth errors when screenshot parsing fails', async () => {
    class MockFileReader {
      readAsDataURL() {
        this.onload?.({ target: { result: 'data:image/png;base64,abc123' } })
      }
    }

    vi.stubGlobal('FileReader', MockFileReader)
    global.fetch = vi.fn(() =>
      Promise.resolve({
        ok: false,
        status: 401,
        json: () => Promise.resolve({ detail: 'Missing or invalid auth claim' }),
      })
    )

    render(
      <TradeWizard
        portfolioId="me"
        holdings={[]}
        tradeLog={[]}
        setHoldings={vi.fn()}
        setTradeLog={vi.fn()}
        toSlashDate={() => '2026-04-26'}
      />
    )

    const file = new File(['fake'], 'trade.png', { type: 'image/png' })
    fireEvent.change(screen.getByTestId('trade-wizard-file-input'), {
      target: { files: [file] },
    })
    fireEvent.click(screen.getByRole('button', { name: '解析截圖' }))

    await waitFor(() => {
      expect(screen.getByTestId('trade-wizard-error')).toBeInTheDocument()
    })
    expect(screen.getByTestId('trade-wizard-error')).toHaveTextContent('需要重新登入')
    expect(document.body.textContent).not.toMatch(/Missing|invalid|auth claim|Error:/i)
  })

  // PD wave 1 A3: with no AI key every screenshot ended in "成交單解析失敗", and the picture was gone
  // from view as soon as the owner started typing it in by hand.
  describe('A3: screenshot reading is not available', () => {
    const SCREENSHOT = () => new File(['fake'], 'trade.png', { type: 'image/png' })
    let createObjectURL
    let revokeObjectURL

    beforeEach(() => {
      let count = 0
      createObjectURL = vi.fn(() => `blob:trade-${(count += 1)}`)
      revokeObjectURL = vi.fn()
      vi.stubGlobal(
        'URL',
        Object.assign(class extends URL {}, { createObjectURL, revokeObjectURL })
      )
      global.fetch = vi.fn(() =>
        Promise.resolve({
          ok: false,
          status: 503,
          json: () =>
            Promise.resolve({ code: 'screenshot_reading_unavailable', error: 'server wording' }),
        })
      )
    })

    async function uploadScreenshot() {
      render(
        <TradeWizard
          portfolioId="me"
          holdings={[]}
          tradeLog={[]}
          setHoldings={vi.fn()}
          setTradeLog={vi.fn()}
          toSlashDate={() => '2026-06-13'}
          disclaimerAckedAt={ACKED_AT}
        />
      )
      fireEvent.change(screen.getByTestId('trade-wizard-file-input'), {
        target: { files: [SCREENSHOT()] },
      })
      fireEvent.click(screen.getByRole('button', { name: '解析截圖' }))
      return screen.findByTestId('trade-screenshot-unavailable')
    }

    it('says so plainly and offers the two other ways, instead of a generic failure', async () => {
      const notice = await uploadScreenshot()
      expect(notice).toHaveTextContent('截圖辨識目前不能用')
      expect(screen.queryByTestId('trade-wizard-error')).not.toBeInTheDocument()

      fireEvent.click(screen.getByRole('button', { name: '改貼文字' }))
      expect(screen.getByTestId('trade-wizard-text-input')).toHaveFocus()
      fireEvent.click(screen.getByRole('button', { name: '改手動登' }))
      expect(screen.getByTestId('manual-trade-code-input')).toHaveFocus()
    })

    it('keeps the picture in view through typing, checking and going back', async () => {
      await uploadScreenshot()
      const picture = () => screen.getByRole('img', { name: '上傳的截圖 trade.png' })
      expect(picture()).toHaveAttribute('src', 'blob:trade-1')

      fireEvent.change(screen.getByTestId('trade-wizard-text-input'), {
        target: { value: '買進 2330 台積電 1張 950' },
      })
      fireEvent.click(screen.getByTestId('trade-wizard-parse-text-btn'))
      expect(screen.getByTestId('trade-parse-results')).toBeInTheDocument()
      expect(picture()).toBeInTheDocument()

      fireEvent.click(screen.getByRole('button', { name: '← 退回上傳' }))
      expect(picture()).toHaveAttribute('src', 'blob:trade-1')
      expect(revokeObjectURL).not.toHaveBeenCalled()
    })

    it('keeps the picture for the next trade on it, until the owner removes it', async () => {
      await uploadScreenshot()
      fireEvent.change(screen.getByTestId('trade-wizard-text-input'), {
        target: { value: '買進 2330 台積電 1張 950' },
      })
      fireEvent.click(screen.getByTestId('trade-wizard-parse-text-btn'))
      checkRowsAndPreview()
      global.fetch = vi.fn(() => Promise.resolve({ ok: true, json: () => Promise.resolve({}) }))
      fireEvent.click(screen.getByTestId('trade-confirm-btn'))
      await screen.findByTestId('trade-wizard-applied')
      fireEvent.click(screen.getByRole('button', { name: /再上傳一筆/ }))

      expect(screen.getByRole('img', { name: '上傳的截圖 trade.png' })).toBeInTheDocument()
      fireEvent.click(screen.getByRole('button', { name: '移除圖片' }))
      expect(screen.queryByRole('img')).not.toBeInTheDocument()
      expect(screen.queryByTestId('trade-screenshot-unavailable')).not.toBeInTheDocument()
      expect(revokeObjectURL).toHaveBeenCalledWith('blob:trade-1')
    })
  })

  describe('PR #45 review', () => {
    const parseText = (value) => {
      fireEvent.change(screen.getByTestId('trade-wizard-text-input'), { target: { value } })
      fireEvent.click(screen.getByTestId('trade-wizard-parse-text-btn'))
    }

    const HELD = [{ code: '2330', name: '台積電', qty: 5000, cost: 900, price: 950 }]

    function Host({ onChange, held = HELD, toSlashDate = () => '2026/12/24' }) {
      const [holdings, setHoldings] = useState(held)
      const [tradeLog, setTradeLog] = useState([])
      useEffect(() => onChange({ holdings, tradeLog }), [holdings, onChange, tradeLog])
      return (
        <TradeWizard
          portfolioId="me"
          holdings={holdings}
          tradeLog={tradeLog}
          setHoldings={setHoldings}
          setTradeLog={setTradeLog}
          toSlashDate={toSlashDate}
          disclaimerAckedAt={ACKED_AT}
        />
      )
    }

    it('m2: an applied batch cannot be confirmed a second time from an earlier step', async () => {
      const onChange = vi.fn()
      render(<Host onChange={onChange} />)
      const apply = async () => {
        parseText('賣出 2330 1張 950')
        checkRowsAndPreview()
        fireEvent.click(screen.getByTestId('trade-confirm-btn'))
        await screen.findByTestId('trade-wizard-applied')
      }
      await apply()

      for (const name of ['1 · 上傳', '2 · 解析', '3 · 預覽']) {
        const chip = screen.getByRole('button', { name })
        expect(chip).toBeDisabled()
        fireEvent.click(chip)
        expect(screen.getByTestId('trade-wizard-applied')).toBeInTheDocument()
      }
      expect(onChange.mock.lastCall[0].tradeLog).toHaveLength(1)
      expect(onChange.mock.lastCall[0].holdings[0].qty).toBe(4000)

      // A new upload starts a new batch, with the steps working again.
      fireEvent.click(screen.getByRole('button', { name: /再上傳一筆/ }))
      parseText('賣出 2330 1張 950')
      expect(screen.getByRole('button', { name: '1 · 上傳' })).toBeEnabled()
      fireEvent.click(screen.getByRole('button', { name: '1 · 上傳' }))
      await apply()
      expect(onChange.mock.lastCall[0].tradeLog).toHaveLength(2)
      expect(onChange.mock.lastCall[0].holdings[0].qty).toBe(3000)
    })

    it('M1: words that were not read put a visible warning on that row', () => {
      render(<Host onChange={vi.fn()} />)
      parseText('12/24 買進 2330 台積電 1張 950\n12/24 買進 2330 台積電 2張 951 老王推薦')
      const [clean, unread] = screen.getAllByTestId('trade-wizard-trade-row')
      expect(within(clean).queryByTestId('trade-row-read-warning')).not.toBeInTheDocument()
      expect(within(unread).getByTestId('trade-row-read-warning')).toHaveTextContent(
        '這行有沒讀懂的字，請核對股數和價格'
      )
      expect(screen.getByTestId('trade-parse-notice')).toHaveTextContent('沒讀懂的字')
    })

    describe('every row is read back and checked before it is applied', () => {
      const next = () => screen.getByTestId('trade-wizard-to-preview')

      it('says a row back in one sentence and asks nothing about a clear one', () => {
        render(<Host onChange={vi.fn()} />)
        parseText('12/23 買進 2330 台積電 1張 950')
        expect(screen.getByTestId('trade-row-readback')).toHaveTextContent(
          '12/23 買進 台積電 2330，1,000 股，每股 950 元，共 950,000 元'
        )
        expect(screen.queryByTestId('trade-row-check')).not.toBeInTheDocument()
        expect(next()).toBeEnabled()
      })

      it('blocks the batch until the row with a problem is ticked', async () => {
        const onChange = vi.fn()
        render(<Host onChange={onChange} />)
        parseText('12/23 買進 2330 1張 950\n12/23 買進 2330 2 @ 950')
        const [clear, asked] = screen.getAllByTestId('trade-wizard-trade-row')
        expect(within(clear).queryByTestId('trade-row-check')).not.toBeInTheDocument()
        expect(within(asked).getByTestId('trade-row-read-warning')).toHaveTextContent(
          '數量沒寫張或股，先當成 2 股（1 張是 1,000 股）'
        )
        expect(next()).toBeDisabled()
        expect(screen.getByTestId('trade-check-block-reason')).toHaveTextContent(
          '還有 1 筆要先核對'
        )

        fireEvent.click(within(asked).getByText('我核對過這筆'))
        expect(within(asked).getByTestId('trade-row-check')).toBeChecked()
        expect(screen.queryByTestId('trade-check-block-reason')).not.toBeInTheDocument()
        fireEvent.click(next())
        fireEvent.click(screen.getByTestId('trade-confirm-btn'))
        await screen.findByTestId('trade-wizard-applied')
        const { holdings, tradeLog } = onChange.mock.lastCall[0]
        expect(holdings[0].qty).toBe(6002)
        // The questions and the tick stay in the wizard. They are not part of the trade.
        for (const entry of tradeLog) {
          for (const note of ['checkedProblems', 'qtyUnitAssumed', 'dateAssumed', 'otherCodes']) {
            expect(entry).not.toHaveProperty(note)
          }
        }
      })

      it('checks an edited row again and takes the tick back', () => {
        render(<Host onChange={vi.fn()} />)
        parseText('12/23 買進 2330 2 @ 950')
        fireEvent.click(screen.getByTestId('trade-row-check'))
        expect(next()).toBeEnabled()

        fireEvent.change(screen.getByLabelText('第 1 筆成交價'), { target: { value: '9500' } })
        expect(screen.getByTestId('trade-row-check')).not.toBeChecked()
        expect(screen.getByTestId('trade-row-read-warning')).toHaveTextContent(
          '每股 9,500 元，和最近的價格 950 元差超過 25%'
        )
        expect(next()).toBeDisabled()

        // Correcting the values answers the questions, so the box goes away.
        fireEvent.change(screen.getByLabelText('第 1 筆成交價'), { target: { value: '950' } })
        fireEvent.change(screen.getByLabelText('第 1 筆股數'), { target: { value: '2000' } })
        expect(screen.queryByTestId('trade-row-check')).not.toBeInTheDocument()
        expect(screen.getByTestId('trade-row-readback')).toHaveTextContent('2,000 股')
        expect(next()).toBeEnabled()
      })

      it('checks the manual form as well', () => {
        render(<Host onChange={vi.fn()} />)
        const fill = (id, value) =>
          fireEvent.change(screen.getByTestId(`manual-trade-${id}-input`), { target: { value } })
        fill('code', '2330')
        fill('name', '鴻海')
        fill('qty', '1000')
        fill('price', '95')
        fireEvent.click(screen.getByTestId('manual-trade-submit-btn'))
        expect(screen.getByTestId('trade-row-read-warning')).toHaveTextContent(
          '鴻海 的代號是 2317，這筆寫的是 2330'
        )
        expect(screen.getByTestId('trade-row-read-warning')).toHaveTextContent('差超過 25%')
        expect(next()).toBeDisabled()
      })
    })

    describe('third review', () => {
      const next = () => screen.getByTestId('trade-wizard-to-preview')
      const boxes = () => screen.queryAllByRole('checkbox')
      const rows = () => screen.getAllByTestId('trade-wizard-trade-row')
      const apply = async (onChange) => {
        fireEvent.click(next())
        fireEvent.click(screen.getByTestId('trade-confirm-btn'))
        await screen.findByTestId('trade-wizard-applied')
        return onChange.mock.lastCall[0]
      }

      // The picture goes through the real server function. Only the AI behind it is made up.
      const readPicture = async (trades) => {
        vi.spyOn(console, 'debug').mockImplementation(() => {})
        const { default: handler } = await import('../../api/parse.js')
        callAiImage.mockResolvedValueOnce({
          content: [{ type: 'text', text: JSON.stringify({ trades }) }],
        })
        global.fetch = vi.fn(async (_url, { body }) => {
          const res = {
            statusCode: 200,
            setHeader() {},
            status(code) {
              this.statusCode = code
              return this
            },
            json(payload) {
              this.payload = JSON.stringify(payload)
            },
          }
          await handler({ method: 'POST', body: JSON.parse(body) }, res)
          return { ok: res.statusCode === 200, json: async () => JSON.parse(res.payload) }
        })
        fireEvent.change(screen.getByTestId('trade-wizard-file-input'), {
          target: { files: [new File(['fake'], 'trade.png', { type: 'image/png' })] },
        })
        fireEvent.click(screen.getByRole('button', { name: '解析截圖' }))
        await screen.findByTestId('trade-parse-results')
      }

      const FIVE = [
        ['2330', '台積電', 'buy', 950, 1, '張'],
        ['2317', '鴻海', 'sell', 230, 2, '張'],
        ['2454', '聯發科', 'buy', 1250, 100, '股'],
        ['00919', '群益台灣精選高息', 'buy', 23.1, 5000, '股'],
        ['2308', '台達電', 'sell', 1085, 3, '張'],
      ].map(([code, name, action, price, quantity, unit]) => ({
        ...{ code, name, action, price, quantity, unit, date: '12/23', amount: null },
      }))
      const HELD_FIVE = FIVE.map(({ code, name, price }) => ({
        ...{ code, name, price, qty: 5000, cost: price },
      }))

      beforeEach(() =>
        vi.useFakeTimers({ now: new Date('2026-12-24T06:00:00Z'), toFake: ['Date'] })
      )

      it('M-5: five trades with the date and the unit printed need no tick', async () => {
        const onChange = vi.fn()
        render(<Host onChange={onChange} held={HELD_FIVE} />)
        await readPicture(FIVE)
        expect(rows()).toHaveLength(5)
        expect(boxes()).toHaveLength(0)
        const { holdings } = await apply(onChange)
        expect(holdings.map(({ qty }) => qty)).toEqual([6000, 3000, 5100, 10000, 2000])
      })

      it('M-5: without a printed date, one date and one tick stand for all of them', async () => {
        const onChange = vi.fn()
        render(<Host onChange={onChange} held={HELD_FIVE} />)
        // The first row has a date of its own.
        await readPicture(FIVE.map((trade, index) => (index ? { ...trade, date: null } : trade)))
        expect(boxes()).toHaveLength(1)
        expect(screen.getByTestId('trade-batch-date')).toHaveTextContent(
          '有 4 筆沒寫成交日，先當成今天 2026/12/24'
        )
        expect(screen.getByTestId('trade-batch-date-input')).toHaveValue('2026-12-24')
        expect(next()).toBeDisabled()
        fireEvent.click(boxes()[0])
        expect(next()).toBeEnabled()

        // Another day is another question. A Saturday is asked about here too, not in every row.
        const pick = (value) =>
          fireEvent.change(screen.getByTestId('trade-batch-date-input'), { target: { value } })
        pick('2026-12-19')
        expect(screen.getByTestId('trade-batch-date')).toHaveTextContent('2026/12/19 是星期六')
        expect(boxes()).toHaveLength(1)
        expect(boxes()[0]).not.toBeChecked()
        expect(next()).toBeDisabled()
        pick('2026-12-22')
        fireEvent.click(boxes()[0])
        const { tradeLog } = await apply(onChange)
        expect(tradeLog.map(({ date }) => date).sort()).toEqual([
          ...Array(4).fill('2026/12/22'),
          '2026/12/23',
        ])
      })

      it('M-1: a quantity without a unit is still asked about after the server read it', async () => {
        render(<Host onChange={vi.fn()} />)
        await readPicture([{ ...FIVE[0], quantity: 2, unit: null }])
        expect(screen.getByTestId('trade-row-read-warning')).toHaveTextContent(
          '數量沒寫張或股，先當成 2 股（1 張是 1,000 股）'
        )
        expect(next()).toBeDisabled()
      })

      it('M-2: says why a cancelled row in a picture was left out', async () => {
        render(<Host onChange={vi.fn()} />)
        await readPicture([FIVE[0], { ...FIVE[0], note: '委託已取消' }])
        expect(rows()).toHaveLength(1)
        expect(screen.getByTestId('trade-parse-notice')).toHaveTextContent(
          '2330 台積電：寫著「委託已取消」，不是成交，沒有列入'
        )
      })

      it('M-4: two equal fills on one line are two trades', async () => {
        const onChange = vi.fn()
        render(<Host onChange={onChange} />)
        parseText('12/22 買進 2330 1張 950元、1張 950元')
        expect(rows()).toHaveLength(2)
        const { holdings, tradeLog } = await apply(onChange)
        expect(holdings[0].qty).toBe(7000)
        expect(tradeLog).toHaveLength(2)
      })

      it('m-4: a wrong code is corrected in the row, and the row is checked again', async () => {
        const onChange = vi.fn()
        render(<Host onChange={onChange} />)
        parseText('12/22 買進 2331 1張 950')
        expect(screen.getByTestId('trade-row-read-warning')).toHaveTextContent(
          '沒有這檔的價格可以比'
        )
        expect(screen.getByTestId('trade-check-block-reason')).toHaveTextContent(
          '代號、股數、價格、日期有錯可以直接改'
        )
        fireEvent.click(boxes()[0])
        const code = screen.getByLabelText('第 1 筆代號')
        code.focus()
        fireEvent.change(code, { target: { value: '23' } })
        expect(boxes()[0]).not.toBeChecked()
        expect(code).toHaveFocus()
        fireEvent.change(code, { target: { value: '' } })
        expect(screen.getByTestId('trade-row-warning')).toHaveTextContent('讀不出代號，請補上')
        expect(next()).toBeDisabled()
        fireEvent.change(code, { target: { value: '2330' } })
        expect(boxes()).toHaveLength(0)
        expect(screen.getByTestId('trade-row-readback')).toHaveTextContent('買進 台積電 2330')
        const { holdings } = await apply(onChange)
        expect(holdings.map(({ code: held, qty }) => [held, qty])).toEqual([['2330', 6000]])
      })

      it('m-5: a page left open past midnight takes the new day', () => {
        vi.useFakeTimers()
        let day = '2026/12/23'
        render(<Host onChange={vi.fn()} toSlashDate={() => day} />)
        expect(screen.getByTestId('manual-trade-date-input')).toHaveValue('2026-12-23')
        day = '2026/12/24'
        parseText('買進 2330 1張 950')
        expect(screen.getByTestId('trade-batch-date-input')).toHaveValue('2026-12-24')
        fireEvent.click(screen.getByRole('button', { name: '← 退回上傳' }))
        day = '2026/12/25'
        act(() => vi.advanceTimersByTime(60_000))
        expect(screen.getByTestId('manual-trade-date-input')).toHaveValue('2026-12-25')
      })

      it('shows what a tick cannot change, and what needs none, without a box', () => {
        render(<Host onChange={vi.fn()} />)
        parseText('日期 代號 買賣 張數 價格\n12/22 2330 賣 1 950\n12/23 2330 賣 5 950')
        const [sold, oversold] = rows()
        expect(within(sold).getByText('表頭寫的是張，已換算成股')).toBeInTheDocument()
        expect(within(oversold).getByTestId('trade-row-read-warning')).toHaveTextContent(
          '比持有的 4,000 股多，套用時會被擋下'
        )
        expect(boxes()).toHaveLength(0)
        expect(next()).toBeEnabled()
        fireEvent.click(next())
        expect(screen.getByTestId('trade-confirm-btn')).toBeDisabled()
      })
    })

    it('M1: every example shown next to the text box is one that parses', () => {
      const initial = render(<Host onChange={vi.fn()} />)
      const input = screen.getByTestId('trade-wizard-text-input')
      const examples = [
        input.getAttribute('placeholder'),
        input.nextElementSibling.textContent,
      ].map((copy) => copy.match(/例如：([^。]+)/)[1])
      initial.unmount()

      for (const example of examples) {
        const view = render(<Host onChange={vi.fn()} />)
        parseText(example)
        expect(screen.getAllByTestId('trade-wizard-trade-row')).toHaveLength(1)
        expect(screen.getByLabelText('第 1 筆股數')).toHaveValue('1000')
        expect(screen.getByLabelText('第 1 筆成交價')).toHaveValue('950')
        expect(screen.queryByTestId('trade-row-read-warning')).not.toBeInTheDocument()
        view.unmount()
      }
    })
  })

  it('does not render raw auth errors when trade apply fails', async () => {
    const setHoldings = vi.fn(() => {
      throw Object.assign(new Error('Missing or invalid auth claim'), { status: 401 })
    })

    render(
      <TradeWizard
        portfolioId="me"
        holdings={[]}
        tradeLog={[]}
        setHoldings={setHoldings}
        setTradeLog={vi.fn()}
        toSlashDate={() => '2026-04-26'}
        disclaimerAckedAt={ACKED_AT}
      />
    )

    fireEvent.change(screen.getByTestId('manual-trade-code-input'), { target: { value: '2454' } })
    fireEvent.change(screen.getByTestId('manual-trade-name-input'), { target: { value: '聯發科' } })
    fireEvent.change(screen.getByTestId('manual-trade-qty-input'), { target: { value: '2' } })
    fireEvent.change(screen.getByTestId('manual-trade-price-input'), { target: { value: '1250' } })
    fireEvent.click(screen.getByTestId('manual-trade-submit-btn'))
    checkRowsAndPreview()
    fireEvent.click(screen.getByTestId('trade-confirm-btn'))

    await waitFor(() => {
      expect(screen.getByTestId('trade-wizard-error')).toBeInTheDocument()
    })
    expect(screen.getByTestId('trade-wizard-error')).toHaveTextContent('需要重新登入')
    expect(document.body.textContent).not.toMatch(/Missing|invalid|auth claim|Error:/i)
  })

  // Audit Phase 2C R3 (Codex R2 P1) — pre-fix the parse kicker and
  // confidence cell hardcoded `04/28` / `信心 96%` / `2 筆` / `04/28 14:08`
  // regardless of real trade dates. Now derived from real data.
  it('does not render hardcoded 04/28 / 信心 96% in parse step (Phase 2C R3)', () => {
    const setHoldings = vi.fn()
    const setTradeLog = vi.fn()

    render(
      <TradeWizard
        portfolioId="me"
        holdings={[]}
        tradeLog={[]}
        setHoldings={setHoldings}
        setTradeLog={setTradeLog}
        toSlashDate={() => '2026-05-22'}
        disclaimerAckedAt={ACKED_AT}
      />
    )

    fireEvent.change(screen.getByTestId('manual-trade-code-input'), { target: { value: '2454' } })
    fireEvent.change(screen.getByTestId('manual-trade-name-input'), { target: { value: '聯發科' } })
    fireEvent.change(screen.getByTestId('manual-trade-qty-input'), { target: { value: '2' } })
    fireEvent.change(screen.getByTestId('manual-trade-price-input'), { target: { value: '1250' } })
    fireEvent.click(screen.getByTestId('manual-trade-submit-btn'))

    const parseResults = screen.getByTestId('trade-parse-results')
    // The hardcoded `04/28` and `信心 96%` MUST NOT appear.
    expect(parseResults.textContent || '').not.toContain('04/28')
    expect(parseResults.textContent || '').not.toContain('信心 96%')
    // The kicker should at least contain "解析結果" (generic prefix).
    expect(parseResults).toHaveTextContent('解析結果')
  })

  it('does not render hardcoded 04/28 14:08 in apply step (Phase 2C R3)', async () => {
    const setHoldings = vi.fn()
    const setTradeLog = vi.fn()

    render(
      <TradeWizard
        portfolioId="me"
        holdings={[]}
        tradeLog={[]}
        setHoldings={setHoldings}
        setTradeLog={setTradeLog}
        toSlashDate={() => '2026-05-22'}
        disclaimerAckedAt={ACKED_AT}
      />
    )

    fireEvent.change(screen.getByTestId('manual-trade-code-input'), { target: { value: '2454' } })
    fireEvent.change(screen.getByTestId('manual-trade-name-input'), { target: { value: '聯發科' } })
    fireEvent.change(screen.getByTestId('manual-trade-qty-input'), { target: { value: '2' } })
    fireEvent.change(screen.getByTestId('manual-trade-price-input'), { target: { value: '1250' } })
    fireEvent.click(screen.getByTestId('manual-trade-submit-btn'))

    checkRowsAndPreview()
    fireEvent.click(screen.getByTestId('trade-confirm-btn'))

    await waitFor(() => {
      expect(screen.getByTestId('trade-wizard-applied')).toBeInTheDocument()
    })

    const applied = screen.getByTestId('trade-wizard-applied').closest('.trade-done-step')
    expect(applied).not.toBeNull()
    const text = applied?.textContent || ''
    expect(text).not.toContain('04/28 14:08')
    // The applied row real count is 1 (one trade), not 2.
    expect(text).toContain('1 筆已記入')
    // Should NOT have "這 2 筆" since the real count is 1.
    expect(text).not.toContain('這 2 筆')
  })

  it('blocks apply until the disclaimer modal is acknowledged', async () => {
    const setHoldings = vi.fn()
    const setTradeLog = vi.fn()
    let capturedAuditBody = null
    global.fetch = vi.fn((url, init) => {
      capturedAuditBody = init?.body ? JSON.parse(init.body) : null
      return Promise.resolve({ ok: true, json: () => Promise.resolve({}) })
    })

    render(
      <TradeWizard
        portfolioId="me"
        holdings={[{ code: '2330', name: '台積電', qty: 10, cost: 900, price: 950, value: 9500 }]}
        tradeLog={[]}
        setHoldings={setHoldings}
        setTradeLog={setTradeLog}
        toSlashDate={() => '2026-04-26'}
      />
    )

    fireEvent.change(screen.getByTestId('manual-trade-code-input'), { target: { value: '2454' } })
    fireEvent.change(screen.getByTestId('manual-trade-name-input'), { target: { value: '聯發科' } })
    fireEvent.change(screen.getByTestId('manual-trade-qty-input'), { target: { value: '2' } })
    fireEvent.change(screen.getByTestId('manual-trade-price-input'), { target: { value: '1250' } })
    fireEvent.click(screen.getByTestId('manual-trade-submit-btn'))
    checkRowsAndPreview()

    const applyButton = screen.getByTestId('trade-confirm-btn')
    expect(applyButton).toBeDisabled()
    expect(applyButton).toHaveAttribute('title', '套用前需先簽署使用聲明。')
    fireEvent.click(applyButton)
    expect(setHoldings).not.toHaveBeenCalled()
    expect(setTradeLog).not.toHaveBeenCalled()

    fireEvent.click(screen.getByTestId('trade-disclaimer-open-btn'))
    expect(screen.getByTestId('trade-disclaimer-modal')).toBeInTheDocument()
    expect(screen.getByTestId('trade-disclaimer-enter-btn')).toBeDisabled()

    fireEvent.click(screen.getByTestId('trade-disclaimer-checkbox'))
    fireEvent.click(screen.getByTestId('trade-disclaimer-enter-btn'))

    await waitFor(() => {
      expect(screen.getByTestId('trade-wizard-applied')).toBeInTheDocument()
    })

    expect(setHoldings).toHaveBeenCalled()
    expect(setTradeLog).toHaveBeenCalled()
    expect(capturedAuditBody?.disclaimerAckedAt).toMatch(/^\d{4}-\d{2}-\d{2}T/)
  })

  it('navigates the Step 4 log CTA to the canonical portfolio log route', () => {
    render(
      <MemoryRouter initialEntries={['/portfolio/me/trade']}>
        <Routes>
          <Route
            path="/portfolio/:portfolioId/trade"
            element={
              <TradeWizardStep4Apply
                portfolioId="me"
                result={{ entries: [{ id: 't1' }] }}
                onReset={vi.fn()}
              />
            }
          />
          <Route path="/portfolio/:portfolioId/log" element={<LocationProbe />} />
        </Routes>
      </MemoryRouter>
    )

    fireEvent.click(screen.getByTestId('trade-go-log-btn'))

    expect(screen.getByTestId('location-path')).toHaveTextContent('/portfolio/me/log')
  })

  describe('PD-63: A-1 audit split outcome & timeout, A-2 same-day order, and minors 1-5', () => {
    const parseText = (value) => {
      fireEvent.change(screen.getByTestId('trade-wizard-text-input'), { target: { value } })
      fireEvent.click(screen.getByTestId('trade-wizard-parse-text-btn'))
    }

    function PD63Host({
      onChange = vi.fn(),
      held = [{ code: '2330', name: '台積電', qty: 1000, cost: 100, price: 115 }],
      toSlashDate = () => '2026/12/23',
      marketQuotes = { 2330: { price: 115, name: '台積電' }, 2303: { price: 50, name: '聯電' } },
    }) {
      const [holdings, setHoldings] = useState(held)
      const [tradeLog, setTradeLog] = useState([])
      useEffect(() => onChange({ holdings, tradeLog }), [holdings, onChange, tradeLog])
      return (
        <TradeWizard
          portfolioId="me"
          holdings={holdings}
          tradeLog={tradeLog}
          setHoldings={setHoldings}
          setTradeLog={setTradeLog}
          marketQuotes={marketQuotes}
          toSlashDate={toSlashDate}
          disclaimerAckedAt={ACKED_AT}
        />
      )
    }

    it('A-1: Step 4 warns not to re-upload when audit save fails', () => {
      render(
        <TradeWizardStep4Apply
          portfolioId="me"
          result={{
            entries: [{ code: '2330' }],
            applied: true,
            auditSaved: false,
            retryable: true,
          }}
          onReset={vi.fn()}
        />
      )

      const auditWarning = screen.getByTestId('trade-audit-unsaved')
      expect(auditWarning).toHaveTextContent('部位和日誌已經存好，不用再上傳；再上傳會重複計算')
      expect(auditWarning).not.toHaveTextContent('再上傳一次')
    })

    it('A-1: leaves 套用中 after 10s audit timeout without ever claiming 整批尚未套用', async () => {
      vi.useFakeTimers()
      const onChange = vi.fn()
      global.fetch = vi.fn(() => new Promise(() => {}))

      render(<PD63Host onChange={onChange} />)
      parseText('2026/12/23 買進 2330 台積電 1000股 110元')
      checkRowsAndPreview()
      fireEvent.click(screen.getByTestId('trade-confirm-btn'))

      expect(screen.getByTestId('trade-confirm-btn')).toHaveTextContent('套用中...')
      expect(screen.queryByTestId('trade-apply-row-errors')).not.toBeInTheDocument()
      expect(document.body.textContent).not.toContain('整批尚未套用')

      await act(async () => {
        await vi.advanceTimersByTimeAsync(10_000)
      })

      expect(screen.getByTestId('trade-wizard-applied')).toBeInTheDocument()
      const auditWarning = screen.getByTestId('trade-audit-unsaved')
      expect(auditWarning).toHaveTextContent('部位和日誌已經存好，不用再上傳；再上傳會重複計算')
      expect(auditWarning).not.toHaveTextContent('再上傳一次')
      expect(onChange.mock.lastCall[0].holdings[0]).toMatchObject({
        code: '2330',
        qty: 2000,
        cost: 105,
      })
      expect(onChange.mock.lastCall[0].tradeLog).toHaveLength(1)
    })

    it('A-1: full sell hanging on audit POST never flashes 整批尚未套用 after holdings drop to 0', async () => {
      vi.useFakeTimers()
      const onChange = vi.fn()
      global.fetch = vi.fn(() => new Promise(() => {}))

      render(<PD63Host onChange={onChange} />)
      parseText('2026/12/23 賣出 2330 台積電 1000股 120元')
      checkRowsAndPreview()
      fireEvent.click(screen.getByTestId('trade-confirm-btn'))

      expect(screen.getByTestId('trade-confirm-btn')).toHaveTextContent('套用中...')
      expect(screen.queryByTestId('trade-apply-row-errors')).not.toBeInTheDocument()
      expect(screen.queryByTestId('trade-preview-block-reason')).not.toBeInTheDocument()
      expect(document.body.textContent).not.toContain('整批尚未套用')
      expect(onChange.mock.lastCall[0].holdings).toEqual([])

      await act(async () => {
        await vi.advanceTimersByTimeAsync(10_000)
      })

      expect(screen.getByTestId('trade-wizard-applied')).toBeInTheDocument()
      const auditWarning = screen.getByTestId('trade-audit-unsaved')
      expect(auditWarning).toHaveTextContent('部位和日誌已經存好，不用再上傳；再上傳會重複計算')
      expect(onChange.mock.lastCall[0].tradeLog).toHaveLength(1)
    })

    it('A-2: shows pasted-order notice when same-day buy/sell lacks time, and hides it when both have time', async () => {
      const onChange = vi.fn()
      const { unmount } = render(<PD63Host onChange={onChange} />)
      parseText(
        [
          '2026/12/23 買進 2330 台積電 1000股 110元',
          '2026/12/23 賣出 2330 台積電 1000股 120元',
        ].join('\n')
      )
      expect(screen.getByTestId('trade-same-day-order-note')).toHaveTextContent('照貼上的順序算')
      checkRowsAndPreview()
      expect(screen.getByTestId('trade-preview-same-day-order-note')).toHaveTextContent(
        '照貼上的順序算'
      )
      unmount()

      const onChangeTimed = vi.fn()
      render(<PD63Host onChange={onChangeTimed} />)
      parseText(
        [
          '2026/12/23 13:00:05 買進 2330 台積電 1000股 110元',
          '2026/12/23 09:05:01 賣出 2330 台積電 1000股 120元',
        ].join('\n')
      )
      expect(screen.queryByTestId('trade-same-day-order-note')).not.toBeInTheDocument()
      checkRowsAndPreview()
      expect(screen.queryByTestId('trade-preview-same-day-order-note')).not.toBeInTheDocument()
      fireEvent.click(screen.getByTestId('trade-confirm-btn'))
      await screen.findByTestId('trade-wizard-applied')

      expect(onChangeTimed.mock.lastCall[0].holdings[0]).toMatchObject({
        code: '2330',
        qty: 1000,
        cost: 110,
      })
      const sellEntry = onChangeTimed.mock.lastCall[0].tradeLog.find((e) => e.action === '賣出')
      expect(sellEntry).toMatchObject({ realized: 20000, time: '09:05:01' })
    })

    it('Minor 1: negative qty typed in Step 2 warns and is skipped instead of applied as a sell', async () => {
      const onChange = vi.fn()
      render(<PD63Host onChange={onChange} />)
      parseText(
        [
          '2026/12/23 買進 2330 台積電 1000股 110元',
          '2026/12/23 買進 2330 台積電 1000股 115元',
        ].join('\n')
      )
      const [, secondRow] = screen.getAllByTestId('trade-wizard-trade-row')
      fireEvent.change(within(secondRow).getByTestId('trade-row-qty-input'), {
        target: { value: '-1000' },
      })
      expect(within(secondRow).getByTestId('trade-row-warning')).toHaveTextContent(
        '股數格式不正確，請輸入正整數（可含千分位逗號）'
      )

      checkRowsAndPreview()
      fireEvent.click(screen.getByTestId('trade-confirm-btn'))
      await screen.findByTestId('trade-wizard-applied')

      expect(onChange.mock.lastCall[0].holdings[0]).toMatchObject({ code: '2330', qty: 2000 })
      expect(onChange.mock.lastCall[0].tradeLog).toHaveLength(1)
    })

    it('Minor 2: changing action back to 選擇 warns and disables next step', () => {
      render(<PD63Host />)
      parseText('2026/12/23 買進 2330 台積電 1000股 110元')
      fireEvent.change(screen.getByLabelText('第 1 筆方向'), { target: { value: '' } })
      expect(screen.getByTestId('trade-action-warning')).toHaveTextContent('未指定動作')
      expect(screen.getByTestId('trade-wizard-to-preview')).toBeDisabled()
    })

    it('Minor 3: typing a partial year or clearing the shared batch date does not jump back to today', () => {
      render(<PD63Host />)
      parseText('買進 2330 台積電 1000股 110元')
      const input = screen.getByTestId('trade-batch-date-input')
      fireEvent.change(input, { target: { value: '0002-12-23' } })
      expect(input).toHaveValue('0002-12-23')
      fireEvent.change(input, { target: { value: '' } })
      expect(input).toHaveValue('')
    })

    it('Minor 4: entering ROC year 0115-12-23 warns it is not a Western year and blocks apply', () => {
      render(<PD63Host />)
      parseText('2026/12/23 買進 2330 台積電 1000股 110元')
      fireEvent.change(screen.getByTestId('trade-row-date-input'), {
        target: { value: '0115-12-23' },
      })
      const warning = screen.getByTestId('trade-row-read-warning')
      expect(warning).toHaveTextContent('0115/12/23')
      expect(warning).toHaveTextContent('2026')
      expect(warning).not.toHaveTextContent('會當成今天')
      fireEvent.click(screen.getByTestId('trade-wizard-to-preview'))
      expect(screen.getByTestId('trade-confirm-btn')).toBeDisabled()
    })

    it('Minor 5: changing code from 2330 to 2303 updates displayed and saved name', async () => {
      const onChange = vi.fn()
      render(<PD63Host onChange={onChange} />)
      parseText('2026/12/23 買進 2330 台積電 1000股 50元')
      fireEvent.change(screen.getByTestId('trade-row-code-input'), { target: { value: '2303' } })
      const row = screen.getByTestId('trade-wizard-trade-row')
      expect(row.querySelector('.trade-parse-name')?.textContent).toBe('聯電')
      expect(row.textContent).not.toContain('台積電')
      checkRowsAndPreview()
      fireEvent.click(screen.getByTestId('trade-confirm-btn'))
      await screen.findByTestId('trade-wizard-applied')
      expect(onChange.mock.lastCall[0].holdings.find((h) => h.code === '2303')?.name).toBe('聯電')
    })

    it('P-3: flags an already-logged duplicate trade when pasted again and blocks until ticked', async () => {
      const onChange = vi.fn()
      const table =
        '日期\t代號\t名稱\t買賣\t股數\t成交價\n2026/12/22\t2330\t台積電\t買進\t1000\t115'
      render(<PD63Host onChange={onChange} />)

      parseText(table)
      checkRowsAndPreview()
      fireEvent.click(screen.getByTestId('trade-confirm-btn'))
      await screen.findByTestId('trade-wizard-applied')
      expect(onChange.mock.lastCall[0].tradeLog).toHaveLength(1)

      fireEvent.click(screen.getByRole('button', { name: /再上傳一筆/ }))
      parseText(table)
      expect(screen.getByTestId('trade-row-read-warning')).toHaveTextContent(
        '日誌已經有一筆一樣的，請確認不是重複上傳'
      )
      expect(screen.getByTestId('trade-wizard-to-preview')).toBeDisabled()

      fireEvent.click(screen.getByTestId('trade-row-check'))
      expect(screen.getByTestId('trade-wizard-to-preview')).toBeEnabled()
      fireEvent.click(screen.getByTestId('trade-wizard-to-preview'))
      fireEvent.click(screen.getByTestId('trade-confirm-btn'))
      await screen.findByTestId('trade-wizard-applied')
      expect(onChange.mock.lastCall[0].tradeLog).toHaveLength(2)
    })

    it('F3 #5: flags same-batch duplicate rows and cached audit trades as possible duplicates without auto-deleting', async () => {
      const onChange = vi.fn()
      const duplicateBatch = [
        '日期\t代號\t名稱\t買賣\t股數\t成交價',
        '2026/12/22\t2330\t台積電\t買進\t1000\t115',
        '2026/12/22\t2330\t台積電\t買進\t1000\t115',
      ].join('\n')
      const { unmount } = render(<PD63Host onChange={onChange} />)

      parseText(duplicateBatch)
      const warnings = screen.getAllByTestId('trade-row-read-warning')
      expect(warnings).toHaveLength(2)
      warnings.forEach((node) => {
        expect(node).toHaveTextContent('這一批裡已經有一筆一樣的，可能重複，請確認不是重複貼上')
      })
      expect(screen.getByTestId('trade-wizard-to-preview')).toBeDisabled()
      screen.getAllByTestId('trade-row-check').forEach((checkbox) => fireEvent.click(checkbox))
      expect(screen.getByTestId('trade-wizard-to-preview')).toBeEnabled()
      fireEvent.click(screen.getByTestId('trade-wizard-to-preview'))
      fireEvent.click(screen.getByTestId('trade-confirm-btn'))
      await screen.findByTestId('trade-wizard-applied')
      expect(onChange.mock.lastCall[0].tradeLog).toHaveLength(2)
      unmount()

      __resetTradeAuditCacheForTests()
      recordAuditTradeEntries('me', [
        {
          after: {
            appendedTradeLogEntries: [
              {
                date: '2026/12/21',
                code: '2330',
                name: '台積電',
                action: '買進',
                qty: 1000,
                price: 115,
              },
            ],
          },
        },
      ])
      try {
        render(<PD63Host onChange={vi.fn()} />)
        parseText('日期\t代號\t名稱\t買賣\t股數\t成交價\n2026/12/21\t2330\t台積電\t買進\t1000\t115')
        expect(screen.getByTestId('trade-row-read-warning')).toHaveTextContent(
          '日誌已經有一筆一樣的，請確認不是重複上傳'
        )
      } finally {
        __resetTradeAuditCacheForTests()
      }
    })

    it('minor 7 (補充二): distinguishes audit timeout copy from confirmed server failure', () => {
      const { unmount } = render(
        <TradeWizardStep4Apply
          portfolioId="me"
          result={{
            entries: [{ code: '2330' }],
            applied: true,
            auditSaved: false,
            auditTimedOut: true,
            retryable: true,
          }}
          onReset={vi.fn()}
        />
      )
      const timedOutMsg = screen.getByTestId('trade-audit-unsaved')
      expect(timedOutMsg).toHaveTextContent('沒有收到伺服器確認')
      expect(timedOutMsg).not.toHaveTextContent('沒有寫進伺服器')
      unmount()

      const second = render(
        <TradeWizardStep4Apply
          portfolioId="me"
          result={{
            entries: [{ code: '2330' }],
            applied: true,
            auditSaved: false,
            auditTimedOut: false,
            retryable: false,
          }}
          onReset={vi.fn()}
        />
      )
      expect(screen.getByTestId('trade-audit-unsaved')).toHaveTextContent('沒有寫進伺服器')
      second.unmount()

      render(
        <TradeWizardStep4Apply
          portfolioId="demoinsider"
          result={{
            entries: [{ code: '2330' }],
            applied: true,
            auditSaved: false,
            auditTimedOut: false,
            retryable: false,
          }}
          onReset={vi.fn()}
        />
      )
      const nonOwnerMsg = screen.getByTestId('trade-audit-unsaved')
      expect(nonOwnerMsg).toHaveTextContent('這個組合的日誌只留在這台。')
      expect(nonOwnerMsg).toHaveTextContent('部位和日誌已經存好，不用再上傳；再上傳會重複計算。')
      expect(nonOwnerMsg).not.toHaveTextContent('沒有寫進伺服器')
    })

    it('Step 3 (補充二): counts one row once when the same row has both invalid-date and sell-overshoot errors', () => {
      render(<PD63Host />)
      parseText('2026/12/23 賣出 2330 台積電 2000股 115元')
      fireEvent.change(screen.getByTestId('trade-row-date-input'), {
        target: { value: '0115-12-23' },
      })
      fireEvent.click(screen.getByTestId('trade-wizard-to-preview'))
      const checkboxes = within(screen.getByTestId('trade-apply-row-errors')).getAllByRole(
        'checkbox'
      )
      expect(checkboxes).toHaveLength(1)
      const errorText = screen.getByTestId('trade-apply-row-errors').textContent
      expect(errorText).toContain('0115/12/23')
      expect(errorText).toContain('賣出 2,000 股')
      fireEvent.click(checkboxes[0])
      expect(screen.getByTestId('trade-confirm-filtered-btn')).toHaveTextContent(
        '確認排除 1 筆並重新預覽'
      )
    })

    it('scrolls the step stage into view once on every step transition and never on initial mount', async () => {
      const originalScrollIntoView = Element.prototype.scrollIntoView
      const scrollSpy = vi.fn()
      Element.prototype.scrollIntoView = scrollSpy
      try {
        render(<PD63Host />)
        // Initial mount on step 1 must not scroll.
        expect(scrollSpy).toHaveBeenCalledTimes(0)

        // Step 1 -> 2 (parse)
        parseText('2026/12/23 買進 2330 台積電 1000股 950元')
        expect(scrollSpy).toHaveBeenCalledTimes(1)

        // Step 2 -> 3 (preview)
        checkRowsAndPreview()
        expect(scrollSpy).toHaveBeenCalledTimes(2)

        // Step 3 -> 4 (apply)
        fireEvent.click(screen.getByTestId('trade-confirm-btn'))
        await screen.findByTestId('trade-wizard-applied')
        expect(scrollSpy).toHaveBeenCalledTimes(3)

        // Step 4 -> 1 (reset)
        fireEvent.click(screen.getByRole('button', { name: /再上傳一筆/ }))
        expect(scrollSpy).toHaveBeenCalledTimes(4)
      } finally {
        Element.prototype.scrollIntoView = originalScrollIntoView
      }
    })
  })

  describe('C-fix-16 portfolio isolation', () => {
    it('blocks apply and writes nothing when portfolioId is omitted', async () => {
      vi.stubGlobal('localStorage', createReportStorage())
      const seededHoldings = JSON.stringify([
        { code: '2330', name: '台積電', qty: 2000, cost: 900 },
      ])
      const seededLog = JSON.stringify([{ id: 'owner-log-1', code: '2330' }])
      window.localStorage.setItem('pf-me-holdings-v2', seededHoldings)
      window.localStorage.setItem('pf-me-log-v2', seededLog)
      expect(window.localStorage.getItem('pf-me-holdings-v2')).toBe(seededHoldings)
      expect(window.localStorage.getItem('pf-me-log-v2')).toBe(seededLog)
      const before = window.localStorage.getItem('pf-me-holdings-v2')
      const beforeLog = window.localStorage.getItem('pf-me-log-v2')
      render(
        <TradeWizard
          holdings={[]}
          tradeLog={[]}
          setHoldings={vi.fn()}
          setTradeLog={vi.fn()}
          toSlashDate={() => '2026/12/24'}
          disclaimerAckedAt={ACKED_AT}
        />
      )
      fireEvent.change(screen.getByTestId('manual-trade-code-input'), { target: { value: '9901' } })
      fireEvent.change(screen.getByTestId('manual-trade-name-input'), {
        target: { value: '測試甲' },
      })
      fireEvent.change(screen.getByTestId('manual-trade-date-input'), {
        target: { value: '2026-12-24' },
      })
      fireEvent.change(screen.getByTestId('manual-trade-qty-input'), { target: { value: '1' } })
      fireEvent.change(screen.getByTestId('manual-trade-price-input'), { target: { value: '50' } })
      fireEvent.click(screen.getByTestId('manual-trade-submit-btn'))
      expect(screen.getByTestId('trade-parse-results')).toBeInTheDocument()
      checkRowsAndPreview()
      expect(screen.getByTestId('trade-preview-panel')).toBeInTheDocument()
      fireEvent.click(screen.getByTestId('trade-confirm-btn'))

      expect(await screen.findByTestId('trade-wizard-error')).toHaveTextContent(
        '不知道要記到哪個組合，這筆沒有記'
      )
      expect(window.localStorage.getItem('pf-me-holdings-v2')).toBe(before)
      expect(window.localStorage.getItem('pf-me-log-v2')).toBe(beforeLog)
    })

    it('clears an in-progress draft and prompts re-entry when portfolioId switches mid-wizard', () => {
      const setHoldings = vi.fn()
      const setTradeLog = vi.fn()
      const props = {
        holdings: [],
        tradeLog: [],
        setHoldings,
        setTradeLog,
        toSlashDate: () => '2026/12/24',
        disclaimerAckedAt: ACKED_AT,
      }
      const { rerender } = render(<TradeWizard portfolioId="me" {...props} />)
      fireEvent.change(screen.getByTestId('manual-trade-code-input'), { target: { value: '9901' } })
      fireEvent.change(screen.getByTestId('manual-trade-name-input'), {
        target: { value: '測試甲' },
      })
      fireEvent.change(screen.getByTestId('manual-trade-date-input'), {
        target: { value: '2026-12-24' },
      })
      fireEvent.change(screen.getByTestId('manual-trade-qty-input'), { target: { value: '1' } })
      fireEvent.change(screen.getByTestId('manual-trade-price-input'), { target: { value: '50' } })
      fireEvent.click(screen.getByTestId('manual-trade-submit-btn'))
      expect(screen.getByTestId('trade-parse-results')).toBeInTheDocument()

      rerender(<TradeWizard portfolioId="demoinsider" {...props} />)
      expect(screen.getByTestId('trade-wizard-error')).toHaveTextContent(
        '已切換組合，剛才填到一半的交易已清空，請重新填單。'
      )
      expect(document.querySelector('[data-trade-step="upload"]')).toBeTruthy()
      expect(setHoldings).not.toHaveBeenCalled()
      expect(setTradeLog).not.toHaveBeenCalled()
    })

    it('shows local-only copy and hides retry for non-owner Step 4', () => {
      publishHoldingsCloudSyncStatus('demoinsider', 'failed')
      render(
        <TradeWizardStep4Apply
          portfolioId="demoinsider"
          result={{ entries: [{ code: '2330' }], applied: true, auditSaved: true }}
          onReset={vi.fn()}
        />
      )
      expect(screen.getByTestId('trade-wizard-applied')).toHaveTextContent(
        '已記在這台。這個組合不會存到主機，換裝置看不到。'
      )
      expect(screen.getByTestId('trade-wizard-applied')).not.toHaveTextContent('正在送到主機')
      expect(screen.queryByTestId('trade-sync-retry-btn')).toBeNull()
    })

    it('C-fix-16 minor 1: Step 4 replaces blocked copy after adopt or overwrite completes', () => {
      __resetHoldingsCloudSyncRuntimeForTests()
      try {
        publishHoldingsCloudSyncStatus('me', 'adopted')
        const { rerender } = render(
          <TradeWizardStep4Apply
            portfolioId="me"
            result={{ entries: [{ code: '2330' }], applied: true, auditSaved: true }}
            onReset={vi.fn()}
          />
        )
        expect(screen.getByTestId('trade-wizard-applied')).toHaveTextContent('已改回主機的持股。')
        expect(screen.getByTestId('trade-wizard-applied')).not.toHaveTextContent('主機先擋下來了')

        act(() => publishHoldingsCloudSyncStatus('me', 'saved'))
        rerender(
          <TradeWizardStep4Apply
            portfolioId="me"
            result={{ entries: [{ code: '2330' }], applied: true, auditSaved: true }}
            onReset={vi.fn()}
          />
        )
        expect(screen.getByTestId('trade-wizard-applied')).toHaveTextContent(
          '日誌與部位都同步好了。'
        )
        expect(screen.getByTestId('trade-wizard-applied')).not.toHaveTextContent('主機先擋下來了')
      } finally {
        __resetHoldingsCloudSyncRuntimeForTests()
      }
    })
  })

  describe('C-fix-17 item 1: switching portfolio while trade apply is in flight', () => {
    const fillManualBuy = ({ code, name, qty, price }) => {
      fireEvent.change(screen.getByTestId('manual-trade-code-input'), { target: { value: code } })
      fireEvent.change(screen.getByTestId('manual-trade-name-input'), { target: { value: name } })
      fireEvent.change(screen.getByTestId('manual-trade-date-input'), {
        target: { value: '2026-12-24' },
      })
      fireEvent.change(screen.getByTestId('manual-trade-qty-input'), { target: { value: qty } })
      fireEvent.change(screen.getByTestId('manual-trade-price-input'), { target: { value: price } })
      fireEvent.click(screen.getByTestId('manual-trade-submit-btn'))
      expect(screen.getByTestId('trade-parse-results')).toBeInTheDocument()
      checkRowsAndPreview()
      expect(screen.getByTestId('trade-preview-panel')).toBeInTheDocument()
    }

    it('keeps second portfolio editable, avoids duplicate re-entry prompt, and reports pre-switch success without showing Step 4 on the new portfolio', async () => {
      vi.stubGlobal('localStorage', createReportStorage())
      const ownerHoldings = JSON.stringify([{ code: '2330', name: '台積電', qty: 1000, cost: 900 }])
      const demoHoldings = JSON.stringify([{ code: '2317', name: '鴻海', qty: 1000, cost: 150 }])
      window.localStorage.setItem('pf-me-holdings-v2', ownerHoldings)
      window.localStorage.setItem('pf-me-log-v2', JSON.stringify([]))
      window.localStorage.setItem('pf-demoinsider-holdings-v2', demoHoldings)
      window.localStorage.setItem('pf-demoinsider-log-v2', JSON.stringify([]))
      expect(window.localStorage.getItem('pf-me-holdings-v2')).toBe(ownerHoldings)
      expect(window.localStorage.getItem('pf-demoinsider-holdings-v2')).toBe(demoHoldings)

      const audit = createDeferredAuditResponse()
      global.fetch = vi.fn(() => audit.promise)
      const flashSaved = vi.fn()
      const setMeHoldings = vi.fn()
      const setMeTradeLog = vi.fn()
      const setDemoHoldings = vi.fn()
      const setDemoTradeLog = vi.fn()
      const common = {
        toSlashDate: () => '2026/12/24',
        disclaimerAckedAt: ACKED_AT,
        flashSaved,
      }

      const { rerender } = render(
        <TradeWizard
          portfolioId="me"
          holdings={JSON.parse(ownerHoldings)}
          tradeLog={[]}
          setHoldings={setMeHoldings}
          setTradeLog={setMeTradeLog}
          {...common}
        />
      )
      fillManualBuy({ code: '9901', name: '測試甲', qty: '1000', price: '50' })
      fireEvent.click(screen.getByTestId('trade-confirm-btn'))

      rerender(
        <TradeWizard
          portfolioId="demoinsider"
          holdings={JSON.parse(demoHoldings)}
          tradeLog={[]}
          setHoldings={setDemoHoldings}
          setTradeLog={setDemoTradeLog}
          {...common}
        />
      )

      const duringNotice = screen.getByTestId('trade-wizard-error').textContent
      expect(duringNotice).toContain('不用重填')
      expect(duringNotice).not.toContain('重新填單')

      fillManualBuy({ code: '2330', name: '台積電', qty: '1000', price: '960' })
      expect(screen.getByTestId('trade-confirm-btn')).not.toBeDisabled()

      await act(async () => {
        audit.resolveAudit()
        await new Promise((resolve) => setTimeout(resolve, 0))
      })

      expect(screen.queryByTestId('trade-wizard-applied')).toBeNull()
      expect(screen.getByTestId('trade-preview-panel')).toBeInTheDocument()
      expect(screen.getByTestId('trade-wizard-error')).toHaveTextContent(
        '剛才那 1 筆已記進換組合前的那個組合，不用重填。'
      )
      expect(flashSaved).toHaveBeenCalledWith(
        expect.stringContaining('換組合前的那個組合'),
        expect.any(Number)
      )
      expect(JSON.parse(window.localStorage.getItem('pf-me-log-v2'))).toHaveLength(1)
      expect(window.localStorage.getItem('pf-demoinsider-holdings-v2')).toBe(demoHoldings)
      expect(JSON.parse(window.localStorage.getItem('pf-demoinsider-log-v2'))).toHaveLength(0)
      expect(setDemoHoldings).not.toHaveBeenCalled()
      expect(setDemoTradeLog).not.toHaveBeenCalled()
    })

    it('shows Step 4 normally when switching A -> B -> A before the audit resolves', async () => {
      vi.stubGlobal('localStorage', createReportStorage())
      const ownerHoldings = JSON.stringify([{ code: '2330', name: '台積電', qty: 1000, cost: 900 }])
      window.localStorage.setItem('pf-me-holdings-v2', ownerHoldings)
      window.localStorage.setItem('pf-me-log-v2', JSON.stringify([]))
      expect(window.localStorage.getItem('pf-me-holdings-v2')).toBe(ownerHoldings)

      const audit = createDeferredAuditResponse()
      global.fetch = vi.fn(() => audit.promise)
      const common = {
        holdings: JSON.parse(ownerHoldings),
        tradeLog: [],
        setHoldings: vi.fn(),
        setTradeLog: vi.fn(),
        toSlashDate: () => '2026/12/24',
        disclaimerAckedAt: ACKED_AT,
      }

      const { rerender } = render(<TradeWizard portfolioId="me" {...common} />)
      fillManualBuy({ code: '9901', name: '測試甲', qty: '1000', price: '50' })
      fireEvent.click(screen.getByTestId('trade-confirm-btn'))

      rerender(<TradeWizard portfolioId="demoinsider" {...common} />)
      rerender(<TradeWizard portfolioId="me" {...common} />)

      await act(async () => {
        audit.resolveAudit()
        await new Promise((resolve) => setTimeout(resolve, 0))
      })

      expect(await screen.findByTestId('trade-wizard-applied')).toBeInTheDocument()
      expect(JSON.parse(window.localStorage.getItem('pf-me-log-v2'))).toHaveLength(1)
    })

    it('reports pre-switch failure when persistence fails after switching portfolios and writes neither portfolio', async () => {
      vi.stubGlobal('localStorage', createReportStorage())
      const ownerHoldings = JSON.stringify([{ code: '2330', name: '台積電', qty: 1000, cost: 900 }])
      const demoHoldings = JSON.stringify([{ code: '2317', name: '鴻海', qty: 1000, cost: 150 }])
      window.localStorage.setItem('pf-me-holdings-v2', ownerHoldings)
      window.localStorage.setItem('pf-me-log-v2', JSON.stringify([]))
      window.localStorage.setItem('pf-demoinsider-holdings-v2', demoHoldings)
      window.localStorage.setItem('pf-demoinsider-log-v2', JSON.stringify([]))
      expect(window.localStorage.getItem('pf-me-holdings-v2')).toBe(ownerHoldings)
      expect(window.localStorage.getItem('pf-demoinsider-holdings-v2')).toBe(demoHoldings)

      let rejectPersist
      tradeApplyMockState.persistTradeApplyImpl = () =>
        new Promise((_resolve, reject) => {
          rejectPersist = reject
        })

      const common = {
        holdings: JSON.parse(ownerHoldings),
        tradeLog: [],
        setHoldings: vi.fn(),
        setTradeLog: vi.fn(),
        toSlashDate: () => '2026/12/24',
        disclaimerAckedAt: ACKED_AT,
      }

      const { rerender } = render(<TradeWizard portfolioId="me" {...common} />)
      fillManualBuy({ code: '9901', name: '測試甲', qty: '1000', price: '50' })
      fireEvent.click(screen.getByTestId('trade-confirm-btn'))

      rerender(<TradeWizard portfolioId="demoinsider" {...common} />)

      await act(async () => {
        rejectPersist(new Error('disk full'))
        await new Promise((resolve) => setTimeout(resolve, 0))
      })

      expect(screen.queryByTestId('trade-wizard-applied')).toBeNull()
      expect(screen.getByTestId('trade-wizard-error')).toHaveTextContent(
        '換組合前的那筆沒有記成功，請回那個組合看。'
      )
      expect(window.localStorage.getItem('pf-me-holdings-v2')).toBe(ownerHoldings)
      expect(JSON.parse(window.localStorage.getItem('pf-me-log-v2'))).toHaveLength(0)
      expect(window.localStorage.getItem('pf-demoinsider-holdings-v2')).toBe(demoHoldings)
      expect(JSON.parse(window.localStorage.getItem('pf-demoinsider-log-v2'))).toHaveLength(0)
    })

    it('F3 final minor 3: says 已寫入 after unmount/remount A -> B -> A and preserves active parse error on B', async () => {
      vi.stubGlobal('localStorage', createReportStorage())
      const ownerHoldings = JSON.stringify([{ code: '2330', name: '台積電', qty: 1000, cost: 900 }])
      const demoHoldings = JSON.stringify([{ code: '2317', name: '鴻海', qty: 1000, cost: 150 }])
      window.localStorage.setItem('pf-me-holdings-v2', ownerHoldings)
      window.localStorage.setItem('pf-me-log-v2', JSON.stringify([]))
      window.localStorage.setItem('pf-demoinsider-holdings-v2', demoHoldings)
      window.localStorage.setItem('pf-demoinsider-log-v2', JSON.stringify([]))

      // (a) A -> B -> A with unmount on B and remount on A before audit resolves.
      const auditA = createDeferredAuditResponse()
      global.fetch = vi.fn(() => auditA.promise)
      const flashA = vi.fn()
      const commonA = {
        holdings: JSON.parse(ownerHoldings),
        tradeLog: [],
        setHoldings: vi.fn(),
        setTradeLog: vi.fn(),
        toSlashDate: () => '2026/12/24',
        disclaimerAckedAt: ACKED_AT,
        flashSaved: flashA,
      }
      const firstMount = render(<TradeWizard portfolioId="me" {...commonA} />)
      fillManualBuy({ code: '9901', name: '測試甲', qty: '1000', price: '50' })
      fireEvent.click(screen.getByTestId('trade-confirm-btn'))
      firstMount.unmount()

      const remountA = render(<TradeWizard portfolioId="me" {...commonA} />)
      await act(async () => {
        auditA.resolveAudit()
        await new Promise((resolve) => setTimeout(resolve, 0))
      })
      expect(flashA).toHaveBeenCalledWith('已寫入 1 筆成交', expect.any(Number))
      expect(flashA.mock.calls[0][0]).not.toContain('換組合前的那個組合')
      remountA.unmount()

      // (b) A confirms -> switch to B -> parse error on B -> A resolves -> B parse error stays intact.
      const auditB = createDeferredAuditResponse()
      global.fetch = vi.fn(() => auditB.promise)
      const flashB = vi.fn()
      const commonB = {
        toSlashDate: () => '2026/12/24',
        disclaimerAckedAt: ACKED_AT,
        flashSaved: flashB,
      }
      const { rerender } = render(
        <TradeWizard
          portfolioId="me"
          holdings={JSON.parse(ownerHoldings)}
          tradeLog={[]}
          setHoldings={vi.fn()}
          setTradeLog={vi.fn()}
          {...commonB}
        />
      )
      fillManualBuy({ code: '9902', name: '測試乙', qty: '1000', price: '60' })
      fireEvent.click(screen.getByTestId('trade-confirm-btn'))

      rerender(
        <TradeWizard
          portfolioId="demoinsider"
          holdings={JSON.parse(demoHoldings)}
          tradeLog={[]}
          setHoldings={vi.fn()}
          setTradeLog={vi.fn()}
          {...commonB}
        />
      )
      fireEvent.change(screen.getByTestId('trade-wizard-text-input'), {
        target: { value: '這段完全看不懂' },
      })
      fireEvent.click(screen.getByTestId('trade-wizard-parse-text-btn'))
      expect(screen.getByTestId('trade-wizard-error')).toHaveTextContent(
        '沒有解析到有效交易，請改用手動填單。'
      )

      await act(async () => {
        auditB.resolveAudit()
        await new Promise((resolve) => setTimeout(resolve, 0))
      })
      expect(screen.getByTestId('trade-wizard-error')).toHaveTextContent(
        '沒有解析到有效交易，請改用手動填單。'
      )
      expect(screen.getByTestId('trade-wizard-error')).not.toHaveTextContent('換組合前的那個組合')
    })
  })
})
