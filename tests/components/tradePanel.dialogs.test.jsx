// @vitest-environment jsdom

import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { useState } from 'react'
import { ParseResults, TradePanel, UploadDropzone } from '../../src/components/trade/TradePanel.jsx'

function TradeParseProbe() {
  const [parsed, setParsed] = useState({
    trades: [{ action: '買進', name: '台積電', code: '2330', qty: 10, price: 950 }],
  })

  return (
    <ParseResults
      parsed={parsed}
      setParsed={setParsed}
      qs={['為什麼買進？']}
      memoAns={[]}
      memoIn=""
      setMemoIn={() => {}}
      memoStep={0}
      submitMemo={() => {}}
    />
  )
}

function TradeWarningIdentityProbe() {
  const [parsed, setParsed] = useState({
    confidence: 'high',
    trades: [
      {
        sourceRowId: 'csv-row-2',
        sourceIndex: 0,
        action: '買進',
        name: '台積電',
        code: '2330',
        qty: 10,
        price: 950,
      },
      {
        sourceRowId: 'csv-row-4',
        sourceIndex: 2,
        action: '買進',
        name: '聯發科',
        code: '2454',
        qty: 20,
        price: 0,
      },
    ],
    rowWarnings: [
      {
        index: 2,
        sourceIndex: 2,
        sourceRowId: 'csv-row-4',
        code: '2454',
        name: '聯發科',
        issues: ['成交日期需人工確認'],
      },
    ],
  })

  return (
    <ParseResults
      parsed={parsed}
      setParsed={setParsed}
      qs={[]}
      memoAns={[]}
      memoIn=""
      setMemoIn={() => {}}
      memoStep={0}
      submitMemo={() => {}}
    />
  )
}

describe('components/TradePanel dialogs', () => {
  afterEach(() => {
    cleanup()
    vi.restoreAllMocks()
  })

  it('edits parsed trade fields through modal dialog without prompt()', async () => {
    const promptSpy = vi.spyOn(window, 'prompt')

    render(<TradeParseProbe />)

    fireEvent.click(screen.getByText('台積電'))
    expect(screen.getByRole('dialog', { name: '修正名稱' })).toBeInTheDocument()

    fireEvent.change(screen.getByLabelText('新的名稱'), {
      target: { value: '台積電 ADR' },
    })
    fireEvent.click(screen.getByRole('button', { name: '套用修正' }))

    expect(promptSpy).not.toHaveBeenCalled()
    expect(await screen.findByText('台積電 ADR', {}, { timeout: 10000 })).toBeInTheDocument()
  }, 10000)

  it('renders every warning for its sourceRowId after earlier source rows were filtered out', () => {
    render(<TradeWarningIdentityProbe />)

    const explicitWarning = screen.getByText('請確認：成交日期需人工確認')
    const fieldWarning = screen.getByText('請確認：成交價異常')
    expect(explicitWarning.parentElement).toBe(fieldWarning.parentElement)
    expect(explicitWarning.parentElement).toHaveTextContent('2454')
    expect(explicitWarning.parentElement).toHaveTextContent('聯發科')
    expect(explicitWarning.parentElement).not.toHaveTextContent('2330')
    expect(explicitWarning.parentElement).not.toHaveTextContent('台積電')
  })

  it('keeps current holdings visible on the trade upload surface', () => {
    render(
      <TradePanel
        portfolioId="me"
        holdings={[
          { code: '00637L', name: '元大滬深300正2' },
          { code: '702157', name: '華星光元大58購' },
        ]}
        tradeLog={[]}
        marketQuotes={{}}
        setHoldings={vi.fn()}
        setTradeLog={vi.fn()}
        tradeDisclaimer={{ open: false, checked: false, ackedAt: '' }}
        setTradeDisclaimerChecked={vi.fn()}
        acknowledgeTradeDisclaimer={vi.fn()}
        dismissTradeDisclaimer={vi.fn()}
        toSlashDate={() => '2026/05/10'}
        flashSaved={vi.fn()}
      />
    )

    const scope = screen.getByTestId('trade-holding-scope')
    expect(scope).toHaveTextContent('2 檔')
    expect(scope).toHaveTextContent('00637L')
    expect(scope).toHaveTextContent('702157')
  })

  // Phase 7 (Option A): route-shell sets readOnly=true; TradePanel must
  // hide the wizard and show a read-only banner instead.
  it('hides TradeWizard and shows read-only banner when readOnly=true', () => {
    render(
      <TradePanel
        portfolioId="me"
        holdings={[{ code: '2330', name: '台積電' }]}
        tradeLog={[]}
        marketQuotes={{}}
        setHoldings={vi.fn()}
        setTradeLog={vi.fn()}
        tradeDisclaimer={{ open: false, checked: false, ackedAt: '' }}
        setTradeDisclaimerChecked={vi.fn()}
        acknowledgeTradeDisclaimer={vi.fn()}
        dismissTradeDisclaimer={vi.fn()}
        toSlashDate={() => '2026/05/23'}
        flashSaved={vi.fn()}
        readOnly
      />
    )

    expect(screen.queryByTestId('trade-wizard')).not.toBeInTheDocument()
    expect(screen.getByText('本頁為唯讀視圖。')).toBeInTheDocument()
    expect(screen.getByText(/請從主面板新增成交/)).toBeInTheDocument()
    // Holding scope still visible (read-only display preserved)
    expect(screen.getByTestId('trade-holding-scope')).toBeInTheDocument()
    // Phase 7 R2 (Codex+Qwen P2): kicker copy must NOT promise the
    // suppressed workflow in readOnly mode (pre-R2 it still said
    // "上傳成交 · TradeCapture · 4 步驟" directly above the read-only banner).
    expect(screen.queryByText('上傳成交 · TradeCapture · 4 步驟')).not.toBeInTheDocument()
    // Neutral read-only kicker replaces it
    expect(screen.getByText('成交檢視 · 唯讀視圖')).toBeInTheDocument()
  })

  it('hides the last-upload card for read-only observers but shows it for the owner', () => {
    const tradeLog = [
      {
        loggedAt: '2026-06-14T01:00:00.000Z',
        date: '2026/06/14',
        action: '賣出',
        code: '2330',
        name: '台積電',
        qty: 1000,
        price: 950,
      },
    ]
    const baseProps = {
      portfolioId: 'me',
      holdings: [{ code: '2330', name: '台積電' }],
      tradeLog,
      marketQuotes: {},
      setHoldings: vi.fn(),
      setTradeLog: vi.fn(),
      tradeDisclaimer: { open: false, checked: false, ackedAt: '' },
      setTradeDisclaimerChecked: vi.fn(),
      acknowledgeTradeDisclaimer: vi.fn(),
      dismissTradeDisclaimer: vi.fn(),
      toSlashDate: () => '2026/06/14',
      flashSaved: vi.fn(),
    }

    // Read-only observer: the uploader's nudge is hidden (no trade-timing leak).
    const { rerender } = render(<TradePanel {...baseProps} readOnly />)
    expect(screen.queryByTestId('trade-last-upload')).not.toBeInTheDocument()

    // Owner: the card appears with the real last-upload content.
    rerender(<TradePanel {...baseProps} readOnly={false} />)
    expect(screen.getByTestId('trade-last-upload')).toBeInTheDocument()
    expect(screen.getByTestId('trade-last-upload-what')).toHaveTextContent('1 賣')
  })

  it('renders TradeWizard normally when readOnly is unset', () => {
    render(
      <TradePanel
        portfolioId="me"
        holdings={[{ code: '2330', name: '台積電' }]}
        tradeLog={[]}
        marketQuotes={{}}
        setHoldings={vi.fn()}
        setTradeLog={vi.fn()}
        tradeDisclaimer={{ open: false, checked: false, ackedAt: '' }}
        setTradeDisclaimerChecked={vi.fn()}
        acknowledgeTradeDisclaimer={vi.fn()}
        dismissTradeDisclaimer={vi.fn()}
        toSlashDate={() => '2026/05/23'}
        flashSaved={vi.fn()}
      />
    )

    expect(screen.getByTestId('trade-wizard')).toBeInTheDocument()
    expect(screen.getByText('把今天的成交放進來。')).toBeInTheDocument()
    expect(screen.queryByText('本頁為唯讀視圖。')).not.toBeInTheDocument()
  })

  it('keeps UploadDropzone queue props live when the legacy runtime supplies uploads', () => {
    const selectUpload = vi.fn()
    const removeUpload = vi.fn()
    const clearUploads = vi.fn()

    render(
      <UploadDropzone
        img="blob:trade-upload"
        dragOver={false}
        setDragOver={vi.fn()}
        processFile={vi.fn()}
        parseShot={vi.fn()}
        parsing={false}
        uploads={[
          { id: 'upload-1', name: '第一張.png', parsed: { trades: [{ code: '2330' }] } },
          { id: 'upload-2', name: '第二張.png', parsed: null },
        ]}
        activeUploadId="upload-2"
        activeUploadIndex={1}
        selectUpload={selectUpload}
        removeUpload={removeUpload}
        clearUploads={clearUploads}
      />
    )

    expect(screen.getByText('待處理截圖佇列')).toBeInTheDocument()
    expect(screen.getByText('第 2 / 2 張，補登完成後會自動切下一張')).toBeInTheDocument()

    fireEvent.click(screen.getByRole('button', { name: '2. 第二張.png' }))
    expect(selectUpload).toHaveBeenCalledWith('upload-2')

    fireEvent.click(screen.getByRole('button', { name: '移除 第一張.png' }))
    expect(removeUpload).toHaveBeenCalledWith('upload-1')

    fireEvent.click(screen.getByRole('button', { name: '清空全部' }))
    expect(clearUploads).toHaveBeenCalledTimes(1)
  })

  it('renders only the entry disclaimer modal when TradePanel receives an open entry disclaimer', () => {
    render(
      <TradePanel
        portfolioId="me"
        holdings={[{ code: '2330', name: '台積電' }]}
        tradeLog={[]}
        marketQuotes={{}}
        setHoldings={vi.fn()}
        setTradeLog={vi.fn()}
        tradeDisclaimer={{ open: true, checked: false, ackedAt: '', mode: 'entry' }}
        setTradeDisclaimerChecked={vi.fn()}
        acknowledgeTradeDisclaimer={vi.fn()}
        dismissTradeDisclaimer={vi.fn()}
        toSlashDate={() => '2026/05/23'}
        flashSaved={vi.fn()}
      />
    )

    expect(screen.getAllByTestId('trade-disclaimer-modal')).toHaveLength(1)
    expect(screen.getByTestId('trade-disclaimer-enter-btn')).toHaveTextContent('同意並進入')
    expect(screen.queryByText('同意並套用')).not.toBeInTheDocument()
  })

  // B-030 (Wave 5, full-sweep 2026-05-25): TradeHoldingScope renders
  // holdings as a vertical list on mobile (data-trade-holding-layout
  // ="list") and the original flex-wrap chip layout on desktop
  // (data-trade-holding-layout="chips"). Each row taps clear ≥36px
  // on mobile so a thumb-tap on iPhone SE doesn't fat-finger an
  // adjacent code.
  describe('B-030 TradeHoldingScope mobile list view', () => {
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

    const baseTradePanelProps = {
      portfolioId: 'me',
      holdings: [
        { code: '00637L', name: '元大滬深300正2', qty: 200, cost: 28 },
        { code: '702157', name: '台積電 ADR', qty: 300, cost: 1000 },
      ],
      tradeLog: [],
      marketQuotes: {},
      setHoldings: vi.fn(),
      setTradeLog: vi.fn(),
      tradeDisclaimer: { open: false, checked: false, ackedAt: '' },
      setTradeDisclaimerChecked: vi.fn(),
      acknowledgeTradeDisclaimer: vi.fn(),
      dismissTradeDisclaimer: vi.fn(),
      toSlashDate: () => '2026/05/26',
      flashSaved: vi.fn(),
    }

    it('mobile: data-trade-holding-layout="list" + each row ≥36px minHeight', () => {
      mockMatchMedia(true)
      render(<TradePanel {...baseTradePanelProps} />)
      const scope = screen.getByTestId('trade-holding-scope')
      expect(scope.getAttribute('data-trade-holding-layout')).toBe('list')
      const rows = scope.querySelectorAll('[data-trade-holding-code]')
      expect(rows.length).toBe(2)
      for (const row of rows) {
        expect(row.style.minHeight).toBe('36px')
      }
    })

    // R2 (Codex Wave 5 P2): R1 only asserted inline minHeight; the
    // rendered row actually expanded to ~59px when names were long
    // because the name span was allowed to wrap. R2 added
    // overflow/ellipsis on the name and a maxHeight cap so rows
    // stay one-line.
    it('R2 mobile: long zh-TW names truncate (do NOT wrap to a multi-line row)', () => {
      mockMatchMedia(true)
      const longNameProps = {
        ...baseTradePanelProps,
        holdings: [
          {
            code: '00637L',
            name: '元大滬深300正2 ETF (備註長標的)',
            qty: 200,
            cost: 28,
          },
        ],
      }
      render(<TradePanel {...longNameProps} />)
      const rows = screen
        .getByTestId('trade-holding-scope')
        .querySelectorAll('[data-trade-holding-code]')
      expect(rows.length).toBe(1)
      const row = rows[0]
      // maxHeight caps the row so the layout can't sprout into a
      // ~59px multi-line card on long names.
      expect(row.style.maxHeight).toBe('44px')
      // Name span carries the no-wrap + ellipsis policy.
      const nameSpan = row.querySelectorAll('span')[1]
      expect(nameSpan).toBeTruthy()
      expect(nameSpan.style.whiteSpace).toBe('nowrap')
      expect(nameSpan.style.overflow).toBe('hidden')
      expect(nameSpan.style.textOverflow).toBe('ellipsis')
      // Code stays unshrunk on the left.
      const codeSpan = row.querySelectorAll('span')[0]
      expect(codeSpan.style.flexShrink).toBe('0')
    })

    // R3 (Codex Wave 5 R2 P2): R2 still let the row grow past the
    // card on a genuinely long name because the grid item itself
    // didn't have a width/minWidth constraint — the ellipsis on the
    // name span never fired. R3 adds the row-level container
    // constraints (boxSizing/width:100%/minWidth:0/overflow:hidden)
    // plus a grid `minmax(0, 1fr)` column track so the row can
    // actually shrink to the card width.
    it('R3 mobile: row container has the layout-shrink contract (boxSizing + width + minWidth + overflow)', () => {
      mockMatchMedia(true)
      const stressName = {
        code: '00637L',
        name: '元大滬深300正2 ETF 備註長標的超長中文名稱測試測試測試',
        qty: 200,
        cost: 28,
      }
      render(<TradePanel {...baseTradePanelProps} holdings={[stressName]} />)
      const scope = screen.getByTestId('trade-holding-scope')
      const row = scope.querySelector('[data-trade-holding-code]')
      // Row IS the grid item and must collapse to track width.
      expect(row.style.boxSizing).toBe('border-box')
      expect(row.style.width).toBe('100%')
      expect(row.style.minWidth).toBe('0px')
      expect(row.style.overflow).toBe('hidden')
    })

    it('R3 mobile: grid CONTAINER uses minmax(0, 1fr) so tracks shrink to card width', () => {
      mockMatchMedia(true)
      render(<TradePanel {...baseTradePanelProps} />)
      const scope = screen.getByTestId('trade-holding-scope')
      const rowContainer = scope.querySelector('[data-trade-holding-code]')?.parentElement
      expect(rowContainer).toBeTruthy()
      expect(rowContainer.style.gridTemplateColumns).toBe('minmax(0, 1fr)')
      expect(rowContainer.style.width).toBe('100%')
      expect(rowContainer.style.minWidth).toBe('0px')
    })

    it('R2 desktop: no truncation rules (chip layout absorbs width via flex-wrap)', () => {
      mockMatchMedia(false)
      render(<TradePanel {...baseTradePanelProps} />)
      const row = screen
        .getByTestId('trade-holding-scope')
        .querySelector('[data-trade-holding-code]')
      // Desktop chips don't enforce nowrap / ellipsis (no longer the
      // mobile-list contract).
      const nameSpan = row.querySelectorAll('span')[1]
      expect(nameSpan.style.whiteSpace).toBe('')
      expect(nameSpan.style.overflow).toBe('')
    })

    it('desktop: data-trade-holding-layout="chips" + each row min 28px (legacy)', () => {
      mockMatchMedia(false)
      render(<TradePanel {...baseTradePanelProps} />)
      const scope = screen.getByTestId('trade-holding-scope')
      expect(scope.getAttribute('data-trade-holding-layout')).toBe('chips')
      const rows = scope.querySelectorAll('[data-trade-holding-code]')
      expect(rows.length).toBe(2)
      for (const row of rows) {
        expect(row.style.minHeight).toBe('28px')
      }
    })
  })
})
