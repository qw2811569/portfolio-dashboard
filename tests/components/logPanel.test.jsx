// @vitest-environment jsdom

import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  LogPanel,
  compareLogItems,
  deriveLogCountStats,
  mergeLogItems,
  resolveCalendarDateTime,
  resolveLogSourceChip,
} from '../../src/components/log/LogPanel.jsx'
import { ME_TRADE_LOG_KEY } from '../../src/lib/portfolioListsLocal.js'
import { mergeLists, tradeKey, EMPTY_PORTFOLIO_LISTS } from '../../src/lib/portfolioListsMerge.js'
import {
  __resetPortfolioListsSyncForTests,
  registerPortfolioListsSyncTrigger,
  setPortfolioListsSyncState,
  syncMePortfolioListsOnce,
} from '../../src/lib/portfolioListsSync.js'
import { tradeDuplicateKey } from '../../src/lib/tradeRowCheck.js'
import { clearLastSessionTradeBatch, persistTradeApply } from '../../src/lib/tradeApply.js'
import { createCleanHoldingsSyncMeta, writeHoldingsSyncMeta } from '../../src/lib/holdingsSync.js'

const originalMatchMedia = window.matchMedia

function mockMatchMedia(matches) {
  Object.defineProperty(window, 'matchMedia', {
    configurable: true,
    writable: true,
    value: vi.fn().mockImplementation((query) => ({
      matches,
      media: query,
      onchange: null,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      addListener: vi.fn(),
      removeListener: vi.fn(),
      dispatchEvent: vi.fn(),
    })),
  })
}

function buildTradeLogEntry(overrides = {}) {
  return {
    id: 'l2',
    action: 'SELL',
    code: '3013',
    name: '晟銘電',
    qty: 10,
    price: 99,
    date: '2026/04/28',
    time: '14:08',
    source: 'parse',
    memo: '法說毛利下修，先出 1/3',
    amount: 990,
    realized: -269,
    ...overrides,
  }
}

function buildCanonicalLogRows() {
  return [
    buildTradeLogEntry({
      id: 'l1',
      action: 'BUY',
      code: '3017',
      name: '奇鋐',
      qty: 1,
      price: 1905,
      source: 'parse',
      memo: '法人連 5 日買超，加碼一張',
      amount: 1905,
      realized: null,
    }),
    buildTradeLogEntry(),
    buildTradeLogEntry({
      id: 'l3',
      action: 'BUY',
      code: '8227',
      name: '巨有科技',
      qty: 5,
      price: 128,
      date: '2026/04/24',
      time: '10:32',
      source: 'manual',
      memo: 'AI 題材回檔加碼',
      amount: 640,
      realized: null,
    }),
    buildTradeLogEntry({
      id: 'l4',
      action: 'BUY',
      code: '702157',
      name: '華星光元大58購',
      qty: 4000,
      price: 1.29,
      date: '2026/04/22',
      time: '13:45',
      source: 'audit',
      memo: '主力進場那天跟到',
      amount: 5160,
      realized: null,
    }),
    buildTradeLogEntry({
      id: 'l5',
      action: 'BUY',
      code: '2308',
      name: '台達電',
      qty: 1,
      price: 1287.5,
      date: '2026/04/18',
      time: '09:12',
      source: 'parse',
      memo: '電源股長線抱',
      amount: 1287.5,
      realized: null,
    }),
    buildTradeLogEntry({
      id: 'l6',
      action: 'SELL',
      code: '6770',
      name: '力積電',
      qty: 5,
      price: 71.7,
      date: '2026/04/15',
      time: '11:24',
      source: 'manual',
      memo: '部分減碼',
      amount: 358.5,
      realized: 18,
    }),
  ]
}

function buildAuditEntry(trade = buildTradeLogEntry(), overrides = {}) {
  return {
    ts: '2026-04-28T06:08:00.000Z',
    portfolioId: 'me',
    action: 'trade.confirm',
    disclaimerAckedAt: '2026-04-28T06:00:00.000Z',
    before: { holdings: [], tradeLogCount: 0 },
    after: {
      holdings: [{ code: trade.code, qty: trade.qty }],
      tradeLogCount: 1,
      appendedTradeLogEntries: [trade],
      targetPriceUpdates: [],
    },
    sourceFile: 'trade-audit-2026-04.jsonl',
    ...overrides,
  }
}

describe('components/LogPanel', () => {
  afterEach(() => {
    cleanup()
    vi.restoreAllMocks()
    __resetPortfolioListsSyncForTests()
    window.history.replaceState(null, '', '/')
    if (typeof originalMatchMedia === 'function') {
      Object.defineProperty(window, 'matchMedia', {
        configurable: true,
        writable: true,
        value: originalMatchMedia,
      })
      return
    }

    delete window.matchMedia
  })

  it('shows skeleton loading while trade audit data is hydrating', () => {
    vi.spyOn(globalThis, 'fetch').mockReturnValueOnce(new Promise(() => {}))

    render(<LogPanel tradeLog={null} portfolioId="me" />)

    expect(screen.getByText('交易日誌整理中')).toBeInTheDocument()
    expect(document.querySelector('[data-skeleton]')).toBeTruthy()
  })

  it('renders the v2 log hero, stats, active row, and selected detail', () => {
    window.history.replaceState(null, '', '/portfolio/me/log?capture=canonical&selectedLogId=l2')

    render(<LogPanel tradeLog={buildCanonicalLogRows()} portfolioId="me" />)

    expect(screen.getByText('所有成交，一覽到底。')).toBeInTheDocument()
    expect(screen.getByText('交易日誌 · TradeLog · 6 筆')).toBeInTheDocument()
    expect(screen.getByText('今年總筆數')).toBeInTheDocument()
    // Audit Phase 2C R4 (Codex R3 P1) — stat cells previously hardcoded
    // `48` / `12`. Now derived from items via `deriveLogCountStats`.
    // Canonical rows are all from 2026/04 (legacy fixture), so today's
    // year-total may be 0 if `new Date()` is past 2026, or 6 if not.
    // Don't assert specific number; do assert hardcoded fabrications
    // are gone.
    expect(screen.queryByText('48')).not.toBeInTheDocument()
    expect(screen.queryByText('12')).not.toBeInTheDocument()
    expect(screen.queryByText('比上月 +3')).not.toBeInTheDocument()
    expect(screen.getByText('−$251')).toBeInTheDocument()
    expect(screen.getByText('未請求')).toBeInTheDocument()

    const list = screen.getByTestId('trade-log-list')
    expect(within(list).getByText('奇鋐')).toBeInTheDocument()
    expect(within(list).getByText('晟銘電')).toBeInTheDocument()

    const selectedRow = within(list).getByText('晟銘電').closest('button')
    expect(selectedRow).toHaveAttribute('aria-pressed', 'true')
    // B-NEW-005 (full-sweep 2026-05-25): selected row also carries
    // `aria-current="true"` so screen readers announce it as the
    // currently displayed detail, not just a toggled button. Inactive
    // rows must NOT have the attribute (or have it absent), so the
    // current-row landmark stays unambiguous.
    expect(selectedRow).toHaveAttribute('aria-current', 'true')
    const inactiveRow = within(list).getByText('奇鋐').closest('button')
    expect(inactiveRow?.hasAttribute('aria-current')).toBe(false)

    const detail = screen.getByTestId('trade-log-detail')
    expect(within(detail).getByText('單筆詳情')).toBeInTheDocument()
    expect(within(detail).getByText('法說毛利下修，先出 1/3')).toBeInTheDocument()
    expect(within(detail).getByText('$990')).toBeInTheDocument()
    expect(within(detail).getByText('−$269')).toBeInTheDocument()
    expect(within(detail).getByText('AI 解析')).toBeInTheDocument()
  })

  it('filters rows with the v2 action tabs and search input', () => {
    render(<LogPanel tradeLog={buildCanonicalLogRows()} portfolioId="" />)

    fireEvent.click(screen.getByTestId('trade-log-filter-buy'))
    let list = screen.getByTestId('trade-log-list')
    expect(within(list).getByText('奇鋐')).toBeInTheDocument()
    expect(within(list).queryByText('晟銘電')).not.toBeInTheDocument()

    fireEvent.change(screen.getByTestId('trade-log-search'), { target: { value: '8227' } })
    list = screen.getByTestId('trade-log-list')
    expect(within(list).getByText('巨有科技')).toBeInTheDocument()
    expect(within(list).queryByText('奇鋐')).not.toBeInTheDocument()

    fireEvent.click(screen.getByTestId('trade-log-filter-sell'))
    expect(screen.getByTestId('trade-log-filter-empty')).toBeInTheDocument()
  })

  it('renders fetched trade-audit entries and opens audit detail', async () => {
    const auditTrade = buildTradeLogEntry({
      id: 101,
      action: '買進',
      code: '2330',
      name: '台積電',
      qty: 2,
      price: 958,
      date: '2026/04/28',
      time: '08:00',
      source: 'manual',
      qa: [{ q: '理由', a: '測試紀錄' }],
    })

    vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce({
      ok: true,
      json: async () => ({
        entries: [buildAuditEntry(auditTrade)],
        summary: {
          portfolioId: 'me',
          count: 1,
          lastUpdatedAt: '2026-04-28T06:08:00.000Z',
        },
      }),
    })

    render(<LogPanel tradeLog={[auditTrade]} portfolioId="me" />)

    await waitFor(() => {
      expect(screen.getByTestId('trade-log-list')).toBeInTheDocument()
    })

    const row = within(screen.getByTestId('trade-log-list')).getByText('台積電').closest('button')
    expect(row).toHaveAttribute('data-source', 'trade-audit')
    fireEvent.click(row)

    const detail = screen.getByTestId('trade-log-detail')
    expect(within(detail).getByText('Trade Audit')).toBeInTheDocument()
    expect(within(detail).getByText('免責聲明確認')).toBeInTheDocument()
    expect(within(detail).getByText('trade-audit-2026-04.jsonl')).toBeInTheDocument()
    expect(screen.getByText('✓ 已同步')).toBeInTheDocument()
    expect(screen.queryByText('✓ 即時')).not.toBeInTheDocument()
  })

  it('renders audit-only records as audit events instead of fabricated trades', async () => {
    const currentYear = new Date().getFullYear()
    vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce({
      ok: true,
      json: async () => ({
        entries: [
          buildAuditEntry(undefined, {
            ts: `${currentYear}-07-24T06:08:00.000Z`,
            action: 'portfolio.reconcile',
            after: {
              holdings: [],
              tradeLogCount: 0,
              targetPriceUpdates: [],
            },
          }),
        ],
        summary: {
          portfolioId: 'me',
          count: 1,
          lastUpdatedAt: `${currentYear}-07-24T06:08:00.000Z`,
        },
      }),
    })

    render(<LogPanel tradeLog={[]} portfolioId="me" />)

    const row = await screen.findByTestId('trade-log-entry-button')
    expect(row).toHaveTextContent('稽核事件')
    expect(row).not.toHaveTextContent(/\bBUY\b/)
    expect(row).not.toHaveTextContent('0 × $0')

    const detail = screen.getByTestId('trade-log-detail')
    expect(detail).toHaveTextContent('稽核事件')
    expect(detail).not.toHaveTextContent('股數')
    expect(screen.getByText('交易日誌 · TradeLog · 1 筆')).toBeInTheDocument()
    expect(
      within(screen.getByText('今年總筆數').closest('.trade-log-stat')).getByText('1')
    ).toBeInTheDocument()
  })

  // A5: a device without a local log used to show only 「稽核事件」 for a record that
  // holds the whole trade. The endpoint authorises the portfolio on read and write
  // (api/trade-audit.js), and contract 4 of the page's design lock projects such a
  // record into a trade row. The row says that it comes from the server record.
  describe('A5: audit records on a device without a local log', () => {
    const serveAudit = (entries) =>
      vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce({
        ok: true,
        json: async () => ({
          entries,
          summary: {
            portfolioId: 'me',
            count: entries.length,
            lastUpdatedAt: '2026-04-28T06:08:00.000Z',
          },
        }),
      })

    it('shows side, quantity, price, stock and result from the audit content', async () => {
      serveAudit([
        buildAuditEntry(
          buildTradeLogEntry({ id: 'audit-only-sell', action: '賣出', memo: '', source: undefined })
        ),
      ])
      render(<LogPanel tradeLog={[]} portfolioId="me" />)

      const row = await screen.findByTestId('trade-log-entry-button')
      expect(row).toHaveAttribute('data-source', 'trade-audit')
      expect(row).toHaveTextContent('SELL')
      expect(row).toHaveTextContent('3013')
      expect(row).toHaveTextContent('晟銘電')
      expect(row).toHaveTextContent('10 × $99')
      expect(row).not.toHaveTextContent('稽核事件')

      const detail = screen.getByTestId('trade-log-detail')
      expect(detail).toHaveTextContent('後台 AUDIT')
      expect(detail).toHaveTextContent('交易日誌沒有這筆紀錄，內容來自後台稽核。')
      expect(detail).toHaveTextContent('−$269')
      expect(screen.getByText('累積實現損益').closest('.trade-log-stat')).toHaveTextContent('−$269')
    })

    it('gives every trade of one record its own row', async () => {
      const record = buildAuditEntry()
      record.after.appendedTradeLogEntries = [
        buildTradeLogEntry({ id: 'same', action: '買進', code: '2330', name: '台積電' }),
        buildTradeLogEntry({ id: 'same', action: '賣出', code: '2317', name: '鴻海' }),
      ]
      serveAudit([record])
      render(<LogPanel tradeLog={[]} portfolioId="me" />)

      expect(await screen.findAllByTestId('trade-log-entry-button')).toHaveLength(2)
      expect(screen.getByTestId('trade-log-filter-buy')).toHaveTextContent('買 1')
      expect(screen.getByTestId('trade-log-filter-sell')).toHaveTextContent('賣 1')

      fireEvent.click(
        within(screen.getByTestId('trade-log-list')).getByText('鴻海').closest('button')
      )
      expect(screen.getByTestId('trade-log-detail')).toHaveTextContent('鴻海')
      expect(
        screen
          .getAllByTestId('trade-log-entry-button')
          .filter((row) => row.getAttribute('aria-pressed') === 'true')
      ).toHaveLength(1)
    })

    it('does not guess a side or a stock that the record does not hold', async () => {
      const record = buildAuditEntry()
      record.after.appendedTradeLogEntries = [
        buildTradeLogEntry({ id: 'no-side', action: '', code: '2330', name: '台積電' }),
        buildTradeLogEntry({ id: 'no-stock', code: '', name: '' }),
        null,
      ]
      serveAudit([record])
      render(<LogPanel tradeLog={[]} portfolioId="me" />)

      const row = await screen.findByTestId('trade-log-entry-button')
      expect(row).toHaveTextContent('稽核事件')
      expect(row).toHaveTextContent('有 3 筆成交內容讀不出來')
      expect(row).not.toHaveTextContent(/\bBUY\b/u)
    })

    // The app inserts a fixed correction into a fresh browser on start
    // (applyTradeBackfillPatchesIfNeeded), so a new device never has an empty log.
    it('does not take the correction the app inserts itself for a local log', async () => {
      const correction = buildTradeLogEntry({ id: 'fix', patchId: 'fix-1', name: '補登' })
      serveAudit([buildAuditEntry(buildTradeLogEntry({ code: '2317', name: '鴻海' }))])
      render(<LogPanel tradeLog={[correction]} portfolioId="me" />)

      const list = await screen.findByTestId('trade-log-list')
      await waitFor(() => expect(within(list).getByText('鴻海')).toBeInTheDocument())
      expect(within(list).getByText('補登')).toBeInTheDocument()
      expect(screen.queryByTestId('trade-log-unlisted-audit')).not.toBeInTheDocument()
    })

    it('counts the server trades that a non-empty local log does not hold', async () => {
      const localTrade = buildTradeLogEntry({ id: 'local', code: '2330', name: '台積電' })
      const record = buildAuditEntry(localTrade)
      record.after.appendedTradeLogEntries = [
        localTrade,
        buildTradeLogEntry({ id: 'elsewhere', code: '2317', name: '鴻海' }),
      ]
      serveAudit([record])
      render(<LogPanel tradeLog={[localTrade]} portfolioId="me" />)

      expect(await screen.findByTestId('trade-log-unlisted-audit')).toHaveTextContent(
        '後台另有 1 筆成交不在交易日誌裡，沒有列出，也沒算進累積損益。'
      )
      expect(
        within(screen.getByTestId('trade-log-list')).queryByText('鴻海')
      ).not.toBeInTheDocument()
    })
  })

  it('does not mix stale backend audit entries into the current local trade log', async () => {
    const currentTrade = buildTradeLogEntry({
      id: 'current-00637l',
      action: 'BUY',
      code: '00637L',
      name: '元大滬深300正2',
      qty: 1000,
      price: 18.4,
      date: '2026/04/28',
      time: '09:30',
      source: 'manual',
    })
    const staleAuditTrade = buildTradeLogEntry({
      id: 'stale-2454',
      action: 'BUY',
      code: '2454',
      name: '聯發科',
      qty: 1,
      price: 1290,
      date: '2026/04/28',
      time: '09:31',
      source: 'manual',
    })

    vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce({
      ok: true,
      json: async () => ({
        entries: [buildAuditEntry(staleAuditTrade)],
        summary: {
          portfolioId: 'me',
          count: 1,
          lastUpdatedAt: '2026-04-28T06:08:00.000Z',
        },
      }),
    })

    render(<LogPanel tradeLog={[currentTrade]} portfolioId="me" />)

    await waitFor(() => {
      expect(globalThis.fetch).toHaveBeenCalledTimes(1)
    })
    const list = screen.getByTestId('trade-log-list')
    await waitFor(() => {
      expect(within(list).getByText('元大滬深300正2')).toBeInTheDocument()
    })

    expect(within(list).getByText('00637L')).toBeInTheDocument()
    expect(within(list).queryByText('2454')).not.toBeInTheDocument()
    expect(within(list).queryByText('聯發科')).not.toBeInTheDocument()
  })

  // A4: the total was the sum of a field nothing ever wrote, with a missing value
  // counted as 0, so the page always claimed $0.
  describe('A4: realised profit and loss on the log page', () => {
    const realizedStat = () => screen.getByText('累積實現損益').closest('.trade-log-stat')
    // An entry written before the figure existed has no `realized` key at all.
    const oldSale = (id, overrides = {}) => {
      const entry = buildTradeLogEntry({ id, ...overrides })
      delete entry.realized
      return entry
    }

    it('says there is no record when every sale predates the figure, never $0', () => {
      render(<LogPanel tradeLog={[oldSale('old-1'), oldSale('old-2')]} portfolioId="" />)
      expect(realizedStat()).toHaveTextContent('沒有紀錄')
      expect(realizedStat()).toHaveTextContent('2 筆賣出都沒有損益紀錄')
      expect(realizedStat()).not.toHaveTextContent('$0')

      const detail = screen.getByTestId('trade-log-detail')
      expect(detail).toHaveTextContent('實現損益沒有紀錄')
    })

    it('totals the sales that have a figure and says how many do not', () => {
      render(
        <LogPanel
          tradeLog={[
            buildTradeLogEntry({ id: 'new-1', realized: 1200.5, realizedCost: 80 }),
            buildTradeLogEntry({ id: 'new-2', realized: -200.25, realizedCost: 120 }),
            oldSale('old-1'),
          ]}
          portfolioId=""
        />
      )
      expect(realizedStat()).toHaveTextContent('+$1,000.25')
      expect(realizedStat()).toHaveTextContent('另有 1 筆賣出沒有紀錄，沒算進去')
      expect(realizedStat()).toHaveTextContent('沒扣賣出的手續費和交易稅')
    })

    it('does not call it a record gap when nothing has been sold', () => {
      render(
        <LogPanel
          tradeLog={[buildTradeLogEntry({ id: 'buy', action: 'BUY', realized: null })]}
          portfolioId=""
        />
      )
      expect(realizedStat()).toHaveTextContent('$0')
      expect(realizedStat()).toHaveTextContent('還沒有賣出紀錄')
      expect(screen.getByTestId('trade-log-detail')).not.toHaveTextContent('實現損益')
    })

    it('shows the figure, the average cost behind it and what is left out in the detail', () => {
      render(
        <LogPanel
          tradeLog={[buildTradeLogEntry({ id: 'new-1', realized: 190, realizedCost: 80 })]}
          portfolioId=""
        />
      )
      const detail = screen.getByTestId('trade-log-detail')
      expect(detail).toHaveTextContent('+$190')
      expect(detail).toHaveTextContent('當時均價 $80')
      expect(detail).toHaveTextContent('沒扣賣出的手續費和交易稅')
    })

    it('tells an unknown cost apart from an old entry', () => {
      render(
        <LogPanel
          tradeLog={[buildTradeLogEntry({ id: 'x', realized: null, realizedNote: 'cost-unknown' })]}
          portfolioId=""
        />
      )
      expect(screen.getByTestId('trade-log-detail')).toHaveTextContent('實現損益成本不明')
      expect(realizedStat()).toHaveTextContent('沒有紀錄')
    })
  })

  describe('PD-93 A3 · buy missing fee note in LogDetail', () => {
    it.each([
      ['missing', undefined],
      ['null', null],
      ['empty string', ''],
      ['em-dash', '—'],
    ])('shows note for BUY with %s fee', (_label, badFee) => {
      const entry = buildTradeLogEntry({ id: 'buy-miss', action: 'BUY', qty: 100, price: 950 })
      if (badFee !== undefined) entry.fee = badFee
      render(<LogPanel tradeLog={[entry]} portfolioId="" />)
      const note = screen.getByTestId('trade-log-buy-missing-fee-note')
      expect(note).toHaveClass('trade-log-realized-note')
      expect(note).toHaveTextContent('沒填手續費，均價沒算進去')
    })

    it.each([
      ['0', 0],
      ['1353', 1353],
      ['"1,353"', '1,353'],
    ])('hides note for BUY when fee is filled (%s)', (_label, fee) => {
      render(
        <LogPanel
          tradeLog={[
            buildTradeLogEntry({ id: 'buy-ok', action: 'BUY', qty: 100, price: 950, fee }),
          ]}
          portfolioId=""
        />
      )
      expect(screen.queryByTestId('trade-log-buy-missing-fee-note')).not.toBeInTheDocument()
    })

    it('hides note for SELL, undone BUY, and patchId backfill BUY', () => {
      render(
        <LogPanel
          tradeLog={[buildTradeLogEntry({ id: 'sell-miss', action: 'SELL', qty: 100, price: 950 })]}
          portfolioId=""
        />
      )
      expect(screen.queryByTestId('trade-log-buy-missing-fee-note')).not.toBeInTheDocument()

      cleanup()
      render(
        <LogPanel
          tradeLog={[
            buildTradeLogEntry({
              id: 'buy-undone',
              action: 'BUY',
              qty: 100,
              price: 950,
              undoneAt: '2026-05-07T03:00:00.000Z',
            }),
          ]}
          portfolioId=""
        />
      )
      expect(screen.queryByTestId('trade-log-buy-missing-fee-note')).not.toBeInTheDocument()

      cleanup()
      render(
        <LogPanel
          tradeLog={[
            buildTradeLogEntry({
              id: 'buy-patch',
              action: 'BUY',
              qty: 100,
              price: 950,
              patchId: '2026-03-25-buy-2330-100',
            }),
          ]}
          portfolioId=""
        />
      )
      expect(screen.queryByTestId('trade-log-buy-missing-fee-note')).not.toBeInTheDocument()
    })
  })

  it('resolves canonical log source chip tones with unknowns falling back to manual', () => {
    expect(resolveLogSourceChip('audit')).toMatchObject({
      key: 'audit',
      label: 'AUDIT',
      tone: 'iron',
      cssColor: 'var(--iron)',
    })
    expect(resolveLogSourceChip('parse')).toMatchObject({
      key: 'parse',
      label: 'PARSE',
      tone: 'cta',
      cssColor: 'var(--cta)',
    })
    expect(resolveLogSourceChip('manual')).toMatchObject({
      key: 'manual',
      label: 'MANUAL',
      tone: 'neutral',
      cssColor: 'var(--ink-soft)',
    })
    expect(resolveLogSourceChip('legacy-local-source')).toMatchObject({
      key: 'manual',
      label: 'MANUAL',
      tone: 'neutral',
      cssColor: 'var(--ink-soft)',
    })
  })

  it('keeps the mobile log branch addressable for visual QA', () => {
    mockMatchMedia(true)

    render(<LogPanel tradeLog={buildCanonicalLogRows()} portfolioId="" />)

    expect(screen.getByTestId('trade-log-panel')).toHaveAttribute(
      'data-layout',
      'mobile-single-column'
    )
    expect(screen.getByTestId('trade-log-layout')).toBeVisible()
  })

  it('does not render raw audit error messages in the warning banner', async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce({
      ok: false,
      status: 401,
      json: async () => ({
        error: 'Missing or invalid auth claim',
      }),
    })

    render(<LogPanel tradeLog={[buildTradeLogEntry()]} portfolioId="me" />)

    await waitFor(() => {
      expect(screen.getByText(/交易稽核暫時讀不到/)).toBeInTheDocument()
    })
    expect(document.body.textContent).toContain('需要重新登入')
    expect(document.body.textContent).not.toMatch(/Missing|invalid|auth claim|Error:/i)
    expect(screen.queryByText('✓ 即時')).not.toBeInTheDocument()
    expect(screen.getByText('同步失敗')).toBeInTheDocument()
  })

  it('marks two identical trades for a normal portfolio and lists neither when only totals are shown', () => {
    vi.spyOn(globalThis, 'fetch').mockReturnValue(new Promise(() => {}))
    const tradeLog = [buildTradeLogEntry({ id: 'a' }), buildTradeLogEntry({ id: 'b' })]
    const view = render(<LogPanel tradeLog={tradeLog} portfolioId="me" />)
    expect(screen.getAllByText('可能重複')).toHaveLength(2)
    view.rerender(
      <LogPanel tradeLog={tradeLog} portfolioId="demoinsider" viewMode="insider-compressed" />
    )
    expect(screen.queryByText('可能重複')).not.toBeInTheDocument()
    expect(screen.getByTestId('trade-log-aggregate-only-notice')).toBeInTheDocument()
  })

  it('F3 Wave 2 #6: says non-owner audit records stay local instead of temporary read failure', async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce({
      ok: false,
      status: 404,
      json: async () => ({ error: 'portfolio not found' }),
    })

    render(<LogPanel tradeLog={[buildTradeLogEntry()]} portfolioId="demoinsider" />)

    await waitFor(() => {
      expect(screen.getByText('這個組合的日誌只留在這台。')).toBeInTheDocument()
    })
    expect(screen.queryByText(/暫時讀不到/)).not.toBeInTheDocument()
    expect(screen.queryByText('同步失敗')).not.toBeInTheDocument()
    expect(screen.getByText('只留這台')).toBeInTheDocument()
  })

  it('renders missing quantity and price as an em dash instead of a real zero trade', () => {
    const missingTrade = buildTradeLogEntry({
      id: 'missing-values',
      code: '9999',
      name: '缺值標的',
      qty: undefined,
      price: undefined,
      amount: undefined,
    })

    render(<LogPanel tradeLog={[missingTrade]} portfolioId="" />)

    const row = screen.getByTestId('trade-log-entry-button')
    expect(row).toHaveTextContent('—')
    expect(row).not.toHaveTextContent('0 × $0')
    const detail = screen.getByTestId('trade-log-detail')
    expect(within(detail).getAllByText('—').length).toBeGreaterThanOrEqual(2)
  })

  it('keeps selected detail inside the visible filtered list', () => {
    window.history.replaceState(null, '', '/portfolio/me/log?capture=canonical&selectedLogId=l2')
    render(<LogPanel tradeLog={buildCanonicalLogRows()} portfolioId="me" />)

    fireEvent.click(screen.getByTestId('trade-log-filter-buy'))

    const detail = screen.getByTestId('trade-log-detail')
    expect(within(detail).getByText('奇鋐')).toBeInTheDocument()
    expect(within(detail).queryByText('晟銘電')).not.toBeInTheDocument()
    expect(within(detail).queryByText('法說毛利下修，先出 1/3')).not.toBeInTheDocument()
  })

  it('re-fetches audit data when the local trade audit version changes', async () => {
    const firstTrade = buildTradeLogEntry({ id: 'audit-v1', code: '2330', name: '台積電' })
    const secondTrade = buildTradeLogEntry({ id: 'audit-v2', code: '2454', name: '聯發科' })
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockResolvedValue({
      ok: true,
      json: async () => ({
        entries: [],
        summary: { portfolioId: 'me', count: 0, lastUpdatedAt: '' },
      }),
    })

    const { rerender } = render(<LogPanel tradeLog={[firstTrade]} portfolioId="me" />)
    await waitFor(() => expect(fetchSpy).toHaveBeenCalledTimes(1))

    rerender(<LogPanel tradeLog={[firstTrade, secondTrade]} portfolioId="me" />)
    await waitFor(() => expect(fetchSpy).toHaveBeenCalledTimes(2))
  })

  it('uses authoritative server summary totals when the first page is capped at 80 rows', async () => {
    const currentYear = new Date().getFullYear()
    const entries = Array.from({ length: 80 }, (_, index) => {
      const trade = buildTradeLogEntry({
        id: `server-row-${index}`,
        code: String(1000 + index),
        name: `成交 ${index + 1}`,
        date: `${currentYear}/07/24`,
      })
      return buildAuditEntry(trade, {
        ts: `${currentYear}-07-24T06:08:00.000Z`,
      })
    })
    vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce({
      ok: true,
      json: async () => ({
        entries,
        summary: {
          portfolioId: 'me',
          count: 80,
          totalCount: 200,
          yearTotal: 200,
          monthTotal: 25,
          previousMonthTotal: 20,
          lastUpdatedAt: `${currentYear}-07-24T06:08:00.000Z`,
        },
      }),
    })

    render(<LogPanel tradeLog={[]} portfolioId="me" />)

    await waitFor(() => {
      expect(screen.getAllByTestId('trade-log-entry-button')).toHaveLength(80)
    })
    const yearStat = screen.getByText('今年總筆數').closest('.trade-log-stat')
    expect(within(yearStat).getByText('200')).toBeInTheDocument()
    expect(yearStat).toHaveAttribute('data-quality', 'ok')
    expect(screen.getByText('交易日誌 · TradeLog · 顯示前 80 筆 · 總 200 筆')).toBeInTheDocument()
    expect(screen.getByTestId('trade-log-degraded')).toHaveAttribute('data-soft-state', 'degraded')
    expect(screen.getByText('部分同步')).toBeInTheDocument()
  })

  it('renders the date-unknown-only coverage contract without implying missing rows', () => {
    const now = new Date()
    const currentYear = now.getFullYear()
    const currentMonth = String(now.getMonth() + 1).padStart(2, '0')
    const knownDateTrade = buildTradeLogEntry({
      id: 'known-date-sell',
      action: 'SELL',
      date: `${currentYear}/${currentMonth}/15`,
      realized: 25,
    })
    const unknownDateTrade = buildTradeLogEntry({
      id: 'unknown-date-buy',
      action: 'BUY',
      date: `${currentMonth}/14`,
      realized: null,
    })

    render(<LogPanel tradeLog={[knownDateTrade, unknownDateTrade]} portfolioId="" />)

    expect(screen.getByText('成交都在，部分日期待確認。')).toHaveClass('trade-log-title')
    expect(screen.queryByText('所有成交，一覽到底。')).not.toBeInTheDocument()
    expect(screen.queryByText('先看近期成交，更早紀錄尚未列入。')).not.toBeInTheDocument()
    expect(screen.queryByTestId('trade-log-degraded')).not.toBeInTheDocument()
    expect(screen.getByTestId('trade-log-date-warning')).toHaveTextContent(
      '有 1 筆成交日期不明，暫未計入年度與月份統計。'
    )

    const yearStat = screen.getByText('今年總筆數').closest('.trade-log-stat')
    expect(yearStat).toHaveAttribute('data-quality', 'degraded')
    expect(within(yearStat).getByText('至少 1')).toBeInTheDocument()
    expect(within(yearStat).getByText('另有 1 筆日期不明')).toBeInTheDocument()

    const monthStat = screen.getByText('本月').closest('.trade-log-stat')
    expect(monthStat).toHaveAttribute('data-quality', 'degraded')
    expect(within(monthStat).getByText('至少 1')).toBeInTheDocument()
    expect(within(monthStat).getByText('另有 1 筆日期不明')).toBeInTheDocument()
    expect(monthStat).not.toHaveTextContent('比上月')
    expect(screen.queryByText('只計目前載入紀錄')).not.toBeInTheDocument()

    const realizedStat = screen.getByText('累積實現損益').closest('.trade-log-stat')
    expect(realizedStat).toHaveAttribute('data-quality', 'ok')
    expect(within(realizedStat).getByText('+$25')).toBeInTheDocument()
    expect(realizedStat).not.toHaveTextContent('資料不完整，暫不加總')
    expect(screen.getByTestId('trade-log-filter-buy')).toHaveTextContent('買 1')
    expect(screen.getByTestId('trade-log-filter-sell')).toHaveTextContent('賣 1')
  })

  // #877: a year-less MM/DD used to be anchored to a literal `2026/`. The
  // replacement contract is fail-closed: no explicit year → no year (sorts
  // last, stays 日期不明), even when the row's audit record carries a year.
  it('sorts a year-less row without audit context after every dated row instead of anchoring it to a literal year (#877)', () => {
    const datedTrade = buildTradeLogEntry({
      id: 'dated-2025',
      action: 'SELL',
      date: '2025/12/30',
      time: '10:00',
    })
    const yearlessTrade = buildTradeLogEntry({
      id: 'yearless-0105',
      action: 'BUY',
      code: '2330',
      name: '台積電',
      date: '01/05',
      time: '09:30',
      realized: null,
    })

    render(<LogPanel tradeLog={[yearlessTrade, datedTrade]} portfolioId="" />)

    const rows = screen.getAllByTestId('trade-log-entry-button')
    expect(rows).toHaveLength(2)
    expect(rows[0]).toHaveTextContent('晟銘電')
    expect(rows[1]).toHaveTextContent('台積電')
    expect(within(rows[1]).getByText('01/05')).toBeInTheDocument()
    expect(screen.getByText('成交都在，部分日期待確認。')).toHaveClass('trade-log-title')
    expect(screen.getByTestId('trade-log-date-warning')).toHaveTextContent(
      '有 1 筆成交日期不明，暫未計入年度與月份統計。'
    )
  })

  it('keeps a year-less row unknown even when its audit record has a year — fail closed, no inference (#877)', async () => {
    const currentYear = new Date().getFullYear()
    const yearlessTrade = buildTradeLogEntry({
      id: 'yearless-audited',
      action: 'BUY',
      code: '2330',
      name: '台積電',
      date: '07/23',
      time: '09:30',
      realized: null,
    })
    const datedTrade = buildTradeLogEntry({
      id: 'dated-current-year',
      action: 'SELL',
      date: `${currentYear}/07/24`,
      time: '10:00',
    })
    vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce({
      ok: true,
      json: async () => ({
        entries: [buildAuditEntry(yearlessTrade, { ts: `${currentYear}-07-24T06:08:00.000Z` })],
        summary: {
          portfolioId: 'me',
          count: 1,
          lastUpdatedAt: `${currentYear}-07-24T06:08:00.000Z`,
        },
      }),
    })

    render(<LogPanel tradeLog={[yearlessTrade, datedTrade]} portfolioId="me" />)

    await waitFor(() => {
      expect(screen.getAllByTestId('trade-log-entry-button')).toHaveLength(2)
    })
    const rows = screen.getAllByTestId('trade-log-entry-button')
    expect(rows[0]).toHaveTextContent('晟銘電')
    expect(rows[1]).toHaveTextContent('台積電')
    expect(within(rows[1]).getByText('07/23')).toBeInTheDocument()
    expect(screen.getByText('成交都在，部分日期待確認。')).toHaveClass('trade-log-title')
    expect(screen.getByTestId('trade-log-date-warning')).toHaveTextContent(
      '有 1 筆成交日期不明，暫未計入年度與月份統計。'
    )
    const yearStat = screen.getByText('今年總筆數').closest('.trade-log-stat')
    expect(yearStat).toHaveAttribute('data-quality', 'degraded')
    expect(within(yearStat).getByText('至少 1')).toBeInTheDocument()
  })

  it('keeps year-less rows in their source order across signature buckets (#877)', () => {
    const a = (id, memo) =>
      buildTradeLogEntry({
        id,
        action: 'BUY',
        code: '2330',
        name: '台積電',
        qty: 1,
        price: 100,
        date: '01/05',
        time: '09:30',
        memo,
        realized: null,
      })
    const b = (id, memo) =>
      buildTradeLogEntry({
        id,
        action: 'SELL',
        code: '2317',
        name: '鴻海',
        qty: 2,
        price: 50,
        date: '01/06',
        time: '13:00',
        memo,
        realized: 0,
      })

    render(
      <LogPanel
        tradeLog={[a('a1', 'memo-A1'), b('b1', 'memo-B1'), b('b2', 'memo-B2'), a('a2', 'memo-A2')]}
        portfolioId=""
      />
    )

    const memos = screen
      .getAllByTestId('trade-log-entry-button')
      .map((row) => row.querySelector('.trade-log-row-memo')?.textContent)
    expect(memos).toEqual(['memo-A1', 'memo-B1', 'memo-B2', 'memo-A2'])
  })

  it('treats an impossible calendar date as unknown everywhere — no rollover into the next month (#877 R4)', () => {
    // 2026/02/30 used to Date.parse into March: sorted in March, counted in February.
    const stats = deriveLogCountStats(
      [
        { dateFull: '2026/02/30', time: '10:00' },
        { dateFull: '2026/02/29', time: '10:00' },
        { dateFull: '2028/02/29', time: '10:00' },
      ],
      new Date('2028-03-05T04:00:00.000Z')
    )
    expect(stats.undatedCount).toBe(2)
    expect(stats.yearTotal).toBe(1)
    expect(stats.monthTotal).toBe(0)

    const impossible = buildTradeLogEntry({
      id: 'impossible',
      action: 'BUY',
      code: '2330',
      name: '台積電',
      date: '2026/02/30',
      time: '10:00',
      realized: null,
    })
    const dated = buildTradeLogEntry({
      id: 'dated',
      action: 'SELL',
      date: '2025/12/30',
      time: '10:00',
    })
    render(<LogPanel tradeLog={[impossible, dated]} portfolioId="" />)
    const rows = screen.getAllByTestId('trade-log-entry-button')
    expect(rows[0]).toHaveTextContent('晟銘電')
    expect(rows[1]).toHaveTextContent('台積電')
    expect(screen.getByTestId('trade-log-date-warning')).toHaveTextContent(
      '有 1 筆成交日期不明，暫未計入年度與月份統計。'
    )
  })

  it('keeps the audit stream order when a matched trade and an audit event share a timestamp (#877 R4)', async () => {
    // buildTradeLogEntry() is 2026/04/28 14:08 Taipei == buildAuditEntry ts 2026-04-28T06:08Z.
    const older = (id, name) =>
      buildTradeLogEntry({
        id,
        action: 'BUY',
        code: '2317',
        name,
        qty: 1,
        price: 50,
        date: '2026/04/20',
        time: '09:30',
      })
    const matchedTrade = buildTradeLogEntry()
    vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce({
      ok: true,
      json: async () => ({
        entries: [
          buildAuditEntry(matchedTrade),
          buildAuditEntry(undefined, {
            action: 'portfolio.reconcile',
            after: { holdings: [], tradeLogCount: 0, targetPriceUpdates: [] },
          }),
        ],
        summary: { portfolioId: 'me', count: 2, lastUpdatedAt: '2026-04-28T06:08:00.000Z' },
      }),
    })

    // the matched trade is tradeLog index 3 (after three older local rows);
    // the audit event is audit index 1 — different domains, same instant
    render(
      <LogPanel
        tradeLog={[older('a', '鴻海A'), older('b', '鴻海B'), older('c', '鴻海C'), matchedTrade]}
        portfolioId="me"
      />
    )

    await waitFor(() => {
      expect(screen.getAllByTestId('trade-log-entry-button')).toHaveLength(5)
    })
    const rows = screen.getAllByTestId('trade-log-entry-button')
    expect(rows[0]).toHaveTextContent('晟銘電')
    expect(rows[1]).toHaveTextContent('稽核事件')
  })

  it('buckets 今年／本月 by the Taipei calendar, not the browser timezone (#877)', () => {
    vi.stubEnv('TZ', 'America/Los_Angeles')
    try {
      // Taipei 2027-01-01 00:30 == 2026-12-31 16:30 UTC == 2026-12-31 08:30 in Los Angeles.
      const stats = deriveLogCountStats(
        [{ dateFull: '2027/01/01', time: '00:30' }],
        new Date('2026-12-31T16:30:00.000Z')
      )
      expect(stats.yearTotal).toBe(1)
      expect(stats.monthTotal).toBe(1)
      expect(stats.undatedCount).toBe(0)
    } finally {
      vi.unstubAllEnvs()
    }
  })

  it('renders the truncation-only coverage contract when the 81st audit row exists', async () => {
    const currentYear = new Date().getFullYear()
    const currentMonth = String(new Date().getMonth() + 1).padStart(2, '0')
    const buyTrade = buildTradeLogEntry({
      id: 'visible-buy',
      action: 'BUY',
      code: '2330',
      name: '台積電',
      date: `${currentYear}/${currentMonth}/24`,
      realized: null,
    })
    const sellTrade = buildTradeLogEntry({
      id: 'visible-sell',
      action: 'SELL',
      code: '3013',
      name: '晟銘電',
      date: `${currentYear}/${currentMonth}/24`,
      realized: 25,
    })
    const entries = Array.from({ length: 81 }, (_, index) => {
      const trade = index === 0 ? buyTrade : sellTrade
      if (index < 2) {
        return buildAuditEntry(trade, {
          ts: `${currentYear}-${currentMonth}-24T06:08:00.000Z`,
        })
      }
      return buildAuditEntry(undefined, {
        ts: `${currentYear}-${currentMonth}-24T06:08:00.000Z`,
        action: 'portfolio.reconcile',
        after: {
          holdings: [],
          tradeLogCount: index + 1,
          targetPriceUpdates: [],
        },
      })
    })
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementationOnce(async (requestUrl) => {
      const requestedLimit = Number(new URL(String(requestUrl)).searchParams.get('limit'))
      const page = entries.slice(0, requestedLimit)
      return {
        ok: true,
        json: async () => ({
          entries: page,
          summary: {
            portfolioId: 'me',
            count: page.length,
            lastUpdatedAt: `${currentYear}-${currentMonth}-24T06:08:00.000Z`,
          },
        }),
      }
    })

    setPortfolioListsSyncState({
      status: 'synced',
      portfolioId: 'me',
      hasLoadedOnce: true,
      lastSyncedAt: Date.now(),
    })
    render(<LogPanel tradeLog={[buyTrade, sellTrade]} portfolioId="me" />)

    await waitFor(() => {
      expect(screen.getAllByTestId('trade-log-entry-button')).toHaveLength(80)
    })
    const requestedUrl = new URL(String(fetchSpy.mock.calls[0][0]))
    expect(requestedUrl.searchParams.get('limit')).toBe('81')

    const degradedNotice = screen.getByTestId('trade-log-degraded')
    expect(degradedNotice).toHaveAttribute('data-soft-state', 'degraded')
    expect(degradedNotice).toHaveTextContent(
      '目前只列最近 80 批後台紀錄。更早紀錄尚未列入，標示「至少」的筆數不是完整統計；累積實現損益依完整交易日誌計算。'
    )
    expect(screen.getByText('先看近期成交，更早紀錄尚未列入。')).toHaveClass('trade-log-title')
    expect(screen.queryByText('所有成交，一覽到底。')).not.toBeInTheDocument()
    expect(screen.queryByText('成交都在，部分日期待確認。')).not.toBeInTheDocument()
    expect(screen.queryByTestId('trade-log-date-warning')).not.toBeInTheDocument()
    expect(screen.getByText('交易日誌 · TradeLog · 顯示 80 筆 · 尚有更早紀錄')).toBeInTheDocument()

    const yearStat = screen.getByText('今年總筆數').closest('.trade-log-stat')
    expect(yearStat).toHaveAttribute('data-quality', 'degraded')
    expect(within(yearStat).getByText('至少 80')).toBeInTheDocument()
    expect(within(yearStat).getByText('只計目前載入紀錄')).toBeInTheDocument()

    const monthStat = screen.getByText('本月').closest('.trade-log-stat')
    expect(monthStat).toHaveAttribute('data-quality', 'degraded')
    expect(within(monthStat).getByText('至少 80')).toBeInTheDocument()
    expect(within(monthStat).getByText('只計目前載入紀錄')).toBeInTheDocument()
    expect(monthStat).not.toHaveTextContent('比上月')

    // PD-83 Item 4: owner (me) sums realized PnL from its full tradeLog even over >80 audit batches.
    const realizedStat = screen.getByText('累積實現損益').closest('.trade-log-stat')
    expect(realizedStat).toHaveAttribute('data-quality', 'ok')
    expect(within(realizedStat).getByText('+$25')).toBeInTheDocument()

    const syncStat = screen.getByText('後台同步').closest('.trade-log-stat')
    expect(syncStat).toHaveAttribute('data-quality', 'degraded')
    expect(within(syncStat).getByText('部分同步')).toBeInTheDocument()
    expect(within(syncStat).getByText('最近 80 筆')).toBeInTheDocument()

    expect(screen.getByTestId('trade-log-filter-buy')).toHaveTextContent('買 至少 1')
    expect(screen.getByTestId('trade-log-filter-buy')).toHaveAttribute(
      'data-count-quality',
      'degraded'
    )
    expect(screen.getByTestId('trade-log-filter-sell')).toHaveTextContent('賣 至少 1')
    expect(screen.getByTestId('trade-log-filter-sell')).toHaveAttribute(
      'data-count-quality',
      'degraded'
    )
  })

  it('renders separate truncation and date warnings when both coverage gaps exist', async () => {
    const now = new Date()
    const currentYear = now.getFullYear()
    const currentMonth = String(now.getMonth() + 1).padStart(2, '0')
    const entries = Array.from({ length: 81 }, (_, index) =>
      buildAuditEntry(undefined, {
        ts: `${currentYear}-${currentMonth}-15T06:08:00.000Z`,
        action: 'portfolio.reconcile',
        after: {
          holdings: [],
          tradeLogCount: index + 1,
          targetPriceUpdates: [],
        },
      })
    )
    vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce({
      ok: true,
      json: async () => ({
        entries,
        summary: {
          portfolioId: 'me',
          count: 81,
          lastUpdatedAt: `${currentYear}-${currentMonth}-15T06:08:00.000Z`,
        },
      }),
    })
    const unknownDateTrade = buildTradeLogEntry({
      id: 'truncated-unknown-date',
      action: 'BUY',
      date: `${currentMonth}/14`,
      realized: null,
    })

    setPortfolioListsSyncState({
      status: 'synced',
      portfolioId: 'me',
      hasLoadedOnce: true,
      lastSyncedAt: Date.now(),
    })
    render(<LogPanel tradeLog={[unknownDateTrade]} portfolioId="me" />)

    await waitFor(() => {
      expect(screen.getAllByTestId('trade-log-entry-button')).toHaveLength(81)
    })
    expect(screen.getByText('先看近期成交，部分日期也待確認。')).toHaveClass('trade-log-title')
    expect(screen.queryByText('所有成交，一覽到底。')).not.toBeInTheDocument()
    expect(screen.queryByText('先看近期成交，更早紀錄尚未列入。')).not.toBeInTheDocument()

    expect(screen.getByTestId('trade-log-degraded')).toHaveTextContent(
      '目前只列最近 80 批後台紀錄。更早紀錄尚未列入，標示「至少」的筆數不是完整統計；累積實現損益依完整交易日誌計算。'
    )
    expect(screen.getByTestId('trade-log-date-warning')).toHaveTextContent(
      '有 1 筆成交日期不明，暫未計入年度與月份統計。'
    )

    const yearStat = screen.getByText('今年總筆數').closest('.trade-log-stat')
    expect(yearStat).toHaveAttribute('data-quality', 'degraded')
    expect(within(yearStat).getByText('至少 80')).toBeInTheDocument()
    expect(within(yearStat).getByText('只計已載入、日期明確的紀錄')).toBeInTheDocument()

    const monthStat = screen.getByText('本月').closest('.trade-log-stat')
    expect(monthStat).toHaveAttribute('data-quality', 'degraded')
    expect(within(monthStat).getByText('至少 80')).toBeInTheDocument()
    expect(within(monthStat).getByText('只計已載入、日期明確的紀錄')).toBeInTheDocument()
    expect(monthStat).not.toHaveTextContent('比上月')
    expect(screen.queryByText('只計目前載入紀錄')).not.toBeInTheDocument()
    expect(screen.queryByText('另有 1 筆日期不明')).not.toBeInTheDocument()

    const realizedStat = screen.getByText('累積實現損益').closest('.trade-log-stat')
    expect(realizedStat).toHaveAttribute('data-quality', 'ok')
    expect(within(realizedStat).getByText('$0')).toBeInTheDocument()
  })

  it('keeps exactly 80 audit rows complete when the N+1 probe finds no 81st row', async () => {
    const currentYear = new Date().getFullYear()
    const entries = Array.from({ length: 80 }, (_, index) => {
      const trade = buildTradeLogEntry({
        id: `equal-total-row-${index}`,
        code: String(3000 + index),
        name: `等值摘要成交 ${index + 1}`,
        date: `${currentYear}/07/24`,
      })
      return buildAuditEntry(trade, {
        ts: `${currentYear}-07-24T06:08:00.000Z`,
      })
    })
    vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce({
      ok: true,
      json: async () => ({
        entries,
        summary: {
          portfolioId: 'me',
          count: 80,
          totalCount: 80,
          lastUpdatedAt: `${currentYear}-07-24T06:08:00.000Z`,
        },
      }),
    })

    render(<LogPanel tradeLog={[]} portfolioId="me" />)

    await waitFor(() => {
      expect(screen.getAllByTestId('trade-log-entry-button')).toHaveLength(80)
    })
    expect(screen.getByText('交易日誌 · TradeLog · 80 筆')).toBeInTheDocument()
    expect(screen.queryByTestId('trade-log-degraded')).not.toBeInTheDocument()
    expect(screen.getByText('✓ 已同步')).toBeInTheDocument()

    const yearStat = screen.getByText('今年總筆數').closest('.trade-log-stat')
    expect(yearStat).toHaveAttribute('data-quality', 'ok')
    expect(within(yearStat).getByText('80')).toBeInTheDocument()
    expect(yearStat).not.toHaveTextContent('至少')
  })

  // Audit Phase 2C R3 (Codex R2 P1) — pre-fix `resolveSyncSubLabel`
  // returned hardcoded `audit 04/28 14:08` regardless of real audit
  // state. Now derives from items array. Also fix `items.length || 6`
  // fallback in the kicker.
  it('does not render hardcoded audit 04/28 14:08 in sync sublabel (Phase 2C R3)', async () => {
    render(<LogPanel tradeLog={buildCanonicalLogRows()} portfolioId="me" />)
    await waitFor(() => {
      expect(screen.queryByText('交易日誌整理中')).not.toBeInTheDocument()
    })
    const surface = screen.getByTestId('trade-log-panel')
    // No trade-audit entries means no real audit sync → placeholder copy.
    expect(surface.textContent || '').not.toContain('audit 04/28 14:08')
  })

  // Audit Phase 2C R5 (Codex R4 P2) — controlled-date proof that
  // `deriveLogCountStats` computes counts correctly (negative test
  // alone proves only that hardcoded `48`/`12` are gone, not that
  // the derivation is right).
  it('derives accurate year/month/delta counts from items (Phase 2C R5)', () => {
    // Freeze "now" at 2026-05-22 by passing it explicitly.
    const now = new Date('2026-05-22T10:00:00')
    const items = [
      { dateFull: '2026/05/20', date: '05/20', time: '10:00' },
      { dateFull: '2026/05/15', date: '05/15', time: '10:00' },
      { dateFull: '2026/05/10', date: '05/10', time: '10:00' },
      { dateFull: '2026/04/28', date: '04/28', time: '10:00' },
      { dateFull: '2026/04/15', date: '04/15', time: '10:00' },
      { dateFull: '2025/12/10', date: '12/10', time: '10:00' },
    ]
    const stats = deriveLogCountStats(items, now)
    // Year 2026 has 5 items (3 May + 2 April).
    expect(stats.yearTotal).toBe(5)
    // May 2026 has 3 items.
    expect(stats.monthTotal).toBe(3)
    // Prior month (April 2026) has 2 items → delta = 3 - 2 = +1.
    expect(stats.monthDelta).toBe(1)
  })

  it('hides month delta when prior month has zero items (Phase 2C R5)', () => {
    const now = new Date('2026-05-22T10:00:00')
    const items = [{ dateFull: '2026/05/20', date: '05/20', time: '10:00' }]
    const stats = deriveLogCountStats(items, now)
    expect(stats.yearTotal).toBe(1)
    expect(stats.monthTotal).toBe(1)
    // Prior month has nothing → null (UI hides "比上月" copy).
    expect(stats.monthDelta).toBeNull()
  })

  it('keeps yearless legacy rows out of exact 2027 totals', () => {
    const stats = deriveLogCountStats(
      [
        { dateFull: '2027/01/20', date: '01/20', time: '10:00' },
        { dateFull: '01/18', date: '01/18', time: '10:00' },
      ],
      new Date('2027-01-22T10:00:00')
    )

    expect(stats.yearTotal).toBe(1)
    expect(stats.yearTotalStatus).toBe('degraded')
    expect(stats.monthTotal).toBe(1)
    expect(stats.monthTotalStatus).toBe('degraded')
    expect(stats.undatedCount).toBe(1)
    expect(stats.monthDelta).toBeNull()
    expect(stats.monthDeltaStatus).toBe('degraded')
  })

  it('returns zero stats for empty items array', () => {
    const stats = deriveLogCountStats([], new Date('2026-05-22'))
    expect(stats.yearTotal).toBe(0)
    expect(stats.monthTotal).toBe(0)
    expect(stats.undatedCount).toBe(0)
    expect(stats.monthDelta).toBeNull()
    expect(stats.degraded).toBe(false)
  })

  it('rejects array-shaped summary counts instead of blessing them as authoritative', () => {
    const stats = deriveLogCountStats(
      [{ dateFull: '2026/05/20', date: '05/20', time: '10:00' }],
      new Date('2026-05-22T10:00:00'),
      {
        yearTotal: [300],
        monthTotal: [200],
        previousMonthTotal: [100],
      },
      { degraded: true }
    )

    expect(stats.yearTotal).toBe(1)
    expect(stats.yearTotalStatus).toBe('degraded')
    expect(stats.monthTotal).toBe(1)
    expect(stats.monthTotalStatus).toBe('degraded')
    expect(stats.monthDelta).toBeNull()
    expect(stats.monthDeltaStatus).toBe('degraded')
  })

  it('does not render fabricated count fallback "6 筆" in kicker (Phase 2C R3)', async () => {
    // Render with exactly 2 trade-log entries (not 6). Pre-fix the
    // kicker would have fallen through to `items.length || 6` and
    // shown "6 筆"; now it reflects the real count.
    const twoEntries = [
      buildTradeLogEntry({ id: 'r3-1', code: '2330', name: '台積電', qty: 1 }),
      buildTradeLogEntry({ id: 'r3-2', code: '2454', name: '聯發科', qty: 1 }),
    ]
    render(<LogPanel tradeLog={twoEntries} portfolioId="me" />)
    await waitFor(() => {
      expect(screen.queryByText('交易日誌整理中')).not.toBeInTheDocument()
    })
    const surface = screen.getByTestId('trade-log-panel')
    expect(surface.textContent || '').not.toContain('TradeLog · 6 筆')
    expect(surface.textContent || '').toContain('TradeLog · 2 筆')
  })
})

describe('components/LogPanel sort key (#1106 Codex R6)', () => {
  afterEach(() => {
    cleanup()
    vi.restoreAllMocks()
    __resetPortfolioListsSyncForTests()
  })

  const permutations = (list) =>
    list.length <= 1
      ? [list]
      : list.flatMap((item, i) =>
          permutations([...list.slice(0, i), ...list.slice(i + 1)]).map((rest) => [item, ...rest])
        )

  it('orders a matched trade, an audit event and a local-only trade at the same instant as M/E/L, from every input order, and adding E does not swap M and L', () => {
    // Old comparator picked the index domain per pair: M<E on the audit key,
    // E<L on the merge key, L<M on the trade key — a cycle, so the sort result
    // depended on input order and on whether the unrelated E was present.
    const local = buildTradeLogEntry({ id: 'L', code: '2317', name: '鴻海', memo: 'local-only' })
    const matched = buildTradeLogEntry({ id: 'M', memo: 'matched' })
    const matchAudit = buildAuditEntry(matched)
    const event = buildAuditEntry(undefined, {
      action: 'portfolio.reconcile',
      after: { holdings: [], tradeLogCount: 0, targetPriceUpdates: [] },
    })
    // L is tradeLog index 0, M is index 1; M is audit index 0, E is audit index 1
    const items = mergeLogItems({ tradeLog: [local, matched], auditEntries: [matchAudit, event] })
    expect(new Set(items.map((item) => item.comparableTime)).size).toBe(1)
    expect(items.map((item) => item.id)).toEqual(['M', items[1].id, 'L'])
    expect(items[1].kind).toBe('audit-event')

    for (const order of permutations(items)) {
      expect([...order].sort(compareLogItems).map((item) => item.id)).toEqual(
        items.map((item) => item.id)
      )
    }
    for (const [a, b] of [
      [items[0], items[1]],
      [items[1], items[2]],
      [items[0], items[2]],
    ]) {
      expect(Math.sign(compareLogItems(a, b))).toBe(-1)
      expect(Math.sign(compareLogItems(b, a))).toBe(1)
    }

    const withoutEvent = mergeLogItems({ tradeLog: [local, matched], auditEntries: [matchAudit] })
    expect(withoutEvent.map((item) => item.id)).toEqual(['M', 'L'])
  })

  it('sorts on the Taipei wall clock laid on the UTC axis, so a Los Angeles browser keeps 02:30 before 03:15 across its DST gap and an audit ts lands on the same axis', () => {
    vi.stubEnv('TZ', 'America/Los_Angeles')
    try {
      // 2026-03-08 02:00 → 03:00 is the Los Angeles spring-forward; the old
      // local-Date key normalised 02:30 to 03:30 PDT, i.e. AFTER the 03:15 row.
      const early = resolveCalendarDateTime({ dateFull: '2026/03/08', time: '02:30' })
      const late = resolveCalendarDateTime({ dateFull: '2026/03/08', time: '03:15' })
      expect(early.comparableTime).toBe(Date.UTC(2026, 2, 8, 2, 30))
      expect(late.comparableTime).toBe(Date.UTC(2026, 2, 8, 3, 15))
      expect(early.comparableTime).toBeLessThan(late.comparableTime)

      const rows = mergeLogItems({
        tradeLog: [
          buildTradeLogEntry({ id: 'early', date: '2026/03/08', time: '02:30' }),
          buildTradeLogEntry({ id: 'late', date: '2026/03/08', time: '03:15' }),
        ],
        auditEntries: [],
      })
      expect(rows.map((row) => row.id)).toEqual(['late', 'early'])

      // audit ts 2026-03-07T18:30Z is Taipei 2026-03-08 02:30 — the same key as the trade row
      const [auditEvent] = mergeLogItems({
        tradeLog: [],
        auditEntries: [
          buildAuditEntry(undefined, {
            ts: '2026-03-07T18:30:00.000Z',
            action: 'portfolio.reconcile',
            after: { holdings: [], tradeLogCount: 0, targetPriceUpdates: [] },
          }),
        ],
      })
      expect(auditEvent.dateFull).toBe('2026/03/08')
      expect(auditEvent.time).toBe('02:30')
      expect(auditEvent.comparableTime).toBe(early.comparableTime)
    } finally {
      vi.unstubAllEnvs()
    }
  })

  it('accepts a civil day the host zone skipped — Pacific/Apia 2011/12/30 stays dated, sorted and bucketed (Codex R8)', () => {
    vi.stubEnv('TZ', 'Pacific/Apia')
    try {
      // Samoa crossed the date line: 2011-12-30 never happened there. The host-local
      // probe `new Date(2011, 11, 30)` normalises to the 31st — assert the host really
      // does that, so this witness proves the probe is what is host-independent.
      expect(new Date(2011, 11, 30).getDate()).not.toBe(30)

      const resolved = resolveCalendarDateTime({ dateFull: '2011/12/30', time: '10:00' })
      expect(resolved.calendar).toEqual({ year: 2011, monthIndex: 11, day: 30 })
      expect(resolved.comparableTime).toBe(Date.UTC(2011, 11, 30, 10, 0))

      // Taipei 2011-12-31 08:00 == 2011-12-31T00:00Z: same year and month as the row
      const stats = deriveLogCountStats(
        [{ dateFull: '2011/12/30', time: '10:00' }],
        new Date('2011-12-31T00:00:00.000Z')
      )
      expect(stats.undatedCount).toBe(0)
      expect(stats.yearTotal).toBe(1)
      expect(stats.monthTotal).toBe(1)

      const rows = mergeLogItems({
        tradeLog: [
          buildTradeLogEntry({ id: 'skipped-day', date: '2011/12/30', time: '10:00' }),
          buildTradeLogEntry({ id: 'day-after', date: '2011/12/31', time: '09:00' }),
          buildTradeLogEntry({ id: 'day-before', date: '2011/12/29', time: '23:00' }),
        ],
        auditEntries: [],
      })
      expect(rows.map((row) => row.id)).toEqual(['day-after', 'skipped-day', 'day-before'])
      expect(rows.every((row) => row.comparableTime > 0)).toBe(true)
    } finally {
      vi.unstubAllEnvs()
    }
  })

  it('keeps a four-digit year below 0100 dated on the UTC axis — no ECMAScript 1900 offset in the probe or the ordinal (Codex R10)', () => {
    // `Date.UTC(99, …)` reads year 99 as 1999 and `Date.UTC(0, …)` as 1900; the parser accepts
    // any four-digit literal, so both the validity probe and the sort key must use
    // `setUTCFullYear`. A `Date.UTC` regression passes every other witness in this file.
    const late = resolveCalendarDateTime({ dateFull: '0099/12/31', time: '23:59' })
    expect(late.calendar).toEqual({ year: 99, monthIndex: 11, day: 31 })
    expect(new Date(late.comparableTime).toISOString()).toBe('0099-12-31T23:59:00.000Z')
    const first = resolveCalendarDateTime({ dateFull: '0000/01/01', time: '00:00' })
    expect(first.calendar).toEqual({ year: 0, monthIndex: 0, day: 1 })
    expect(new Date(first.comparableTime).toISOString()).toBe('0000-01-01T00:00:00.000Z')
    // and the two do not collapse onto 1900 / 1999: the early one sorts before the late one
    expect(first.comparableTime).toBeLessThan(late.comparableTime)
    expect(new Date(first.comparableTime).getUTCFullYear()).toBe(0)
    // impossible low-year dates are still refused (0100 is not a leap year)
    expect(resolveCalendarDateTime({ dateFull: '0100/02/29', time: '10:00' }).calendar).toBeNull()
  })

  it('never rolls an invalid clock into the next day — 25:00 and 12:99 sort at 00:00 of their own date', () => {
    // The Date constructor accepted hour 25 as next-day 01:00 and minute 99 as
    // 13:39, so a row printed as 25:00 sorted above every valid row of its day.
    for (const time of ['25:00', '12:99', '24:00', '7:60', 'noon']) {
      const resolved = resolveCalendarDateTime({ dateFull: '2026/04/28', time })
      expect(resolved.clock).toBeNull()
      expect(resolved.comparableTime).toBe(Date.UTC(2026, 3, 28, 0, 0))
    }
    expect(resolveCalendarDateTime({ dateFull: '2026/04/28', time: '23:59' }).clock).toEqual({
      hours: 23,
      minutes: 59,
    })

    const rows = mergeLogItems({
      tradeLog: [
        buildTradeLogEntry({ id: 'bogus', date: '2026/04/28', time: '25:00' }),
        buildTradeLogEntry({ id: 'last-valid', date: '2026/04/28', time: '23:59' }),
        buildTradeLogEntry({ id: 'first-valid', date: '2026/04/28', time: '00:01' }),
        buildTradeLogEntry({ id: 'day-before', date: '2026/04/27', time: '23:59' }),
      ],
      auditEntries: [],
    })
    expect(rows.map((row) => row.id)).toEqual(['last-valid', 'first-valid', 'bogus', 'day-before'])
  })

  it('minor 1 (補充二): parses HH:MM:SS clocks so same-day trades sort by seconds and rejects invalid seconds', () => {
    expect(resolveCalendarDateTime({ dateFull: '2026/12/23', time: '09:05:12' }).clock).toEqual({
      hours: 9,
      minutes: 5,
      seconds: 12,
    })
    expect(resolveCalendarDateTime({ dateFull: '2026/12/23', time: '09:05:60' }).clock).toBeNull()

    const rows = mergeLogItems({
      tradeLog: [
        buildTradeLogEntry({ id: 't-min', date: '2026/12/23', time: '09:05' }),
        buildTradeLogEntry({ id: 't-late', date: '2026/12/23', time: '10:00' }),
        buildTradeLogEntry({ id: 't-s01', date: '2026/12/23', time: '09:05:01' }),
        buildTradeLogEntry({ id: 't-s12', date: '2026/12/23', time: '09:05:12' }),
        buildTradeLogEntry({ id: 't-bad', date: '2026/12/23', time: '25:00' }),
      ],
      auditEntries: [],
    })
    expect(rows.map((row) => row.id)).toEqual(['t-late', 't-s12', 't-s01', 't-min', 't-bad'])
  })

  it('F3 #10: retains host-synced device 1 sell trade and realized PnL after device 2 records its first buy', async () => {
    const store = new Map()
    const realStorage = {
      getItem: (k) => (store.has(k) ? store.get(k) : null),
      setItem: (k, v) => store.set(k, String(v)),
      removeItem: (k) => store.delete(k),
      clear: () => store.clear(),
      key: (i) => [...store.keys()][i] ?? null,
      get length() {
        return store.size
      },
    }
    vi.stubGlobal('localStorage', realStorage)
    try {
      const device1Sell = buildTradeLogEntry({
        id: 'dev1-sell-1',
        action: 'SELL',
        code: '2330',
        name: '台積電',
        qty: 1000,
        price: 1100,
        amount: 1_100_000,
        realized: 100_000,
        realizedCost: 1000,
        date: '2026/12/23',
        time: '10:00',
        loggedAt: '2026-12-23T02:00:00.000Z',
      })
      vi.spyOn(globalThis, 'fetch').mockResolvedValue({
        ok: true,
        status: 200,
        json: async () => ({
          entries: [
            {
              action: 'trade.confirm',
              ts: '2026-12-23T02:00:00.000Z',
              after: { appendedTradeLogEntries: [device1Sell] },
            },
          ],
          summary: { portfolioId: 'me', count: 1, lastUpdatedAt: '2026-12-23T02:00:00.000Z' },
        }),
      })

      // (a) Device 2 receives Device 1's sell via host tradeLog, then records its first buy locally.
      realStorage.setItem('pf-me-log-v2', JSON.stringify([device1Sell]))
      const appliedAfterSync = await persistTradeApply({
        portfolioId: 'me',
        holdings: [],
        tradeLog: [device1Sell],
        trades: [
          { code: '2317', name: '鴻海', action: '買進', qty: 1000, price: 200, date: '2026/12/24' },
        ],
        tradeDate: '2026/12/24',
        disclaimerAckedAt: '2026-12-24T01:00:00.000Z',
      })
      const persistedAfterSync = JSON.parse(realStorage.getItem('pf-me-log-v2'))
      expect(persistedAfterSync).toHaveLength(2)
      expect(appliedAfterSync.nextTradeLog).toHaveLength(2)

      setPortfolioListsSyncState({
        status: 'synced',
        portfolioId: 'me',
        hasLoadedOnce: true,
        lastSyncedAt: Date.now(),
      })
      const { unmount } = render(<LogPanel tradeLog={persistedAfterSync} portfolioId="me" />)
      const listA = await screen.findByTestId('trade-log-list')
      await waitFor(() => expect(within(listA).getByText('台積電')).toBeInTheDocument())
      expect(within(listA).getByText('鴻海')).toBeInTheDocument()
      const realizedStatA = screen.getByText('累積實現損益').closest('.trade-log-stat')
      expect(realizedStatA).toHaveTextContent('+$100,000')
      expect(screen.queryByTestId('trade-log-unlisted-audit')).not.toBeInTheDocument()
      unmount()

      // (b) Device 2 records its first buy offline, then merges host tradeLog via mergeLists.
      realStorage.clear()
      const offlineBuy = await persistTradeApply({
        portfolioId: 'me',
        holdings: [],
        tradeLog: [],
        trades: [
          {
            code: '2454',
            name: '聯發科',
            action: '買進',
            qty: 100,
            price: 1200,
            date: '2026/12/24',
          },
        ],
        tradeDate: '2026/12/24',
        disclaimerAckedAt: '2026-12-24T01:05:00.000Z',
      })
      const merged = mergeLists(
        { ...EMPTY_PORTFOLIO_LISTS, tradeLog: [device1Sell] },
        { ...EMPTY_PORTFOLIO_LISTS, tradeLog: offlineBuy.nextTradeLog }
      )
      expect(merged.tradeLog).toHaveLength(2)

      render(<LogPanel tradeLog={merged.tradeLog} portfolioId="me" />)
      const listB = await screen.findByTestId('trade-log-list')
      await waitFor(() => expect(within(listB).getByText('台積電')).toBeInTheDocument())
      expect(within(listB).getByText('聯發科')).toBeInTheDocument()
      const realizedStatB = screen.getByText('累積實現損益').closest('.trade-log-stat')
      expect(realizedStatB).toHaveTextContent('+$100,000')
      expect(screen.queryByTestId('trade-log-unlisted-audit')).not.toBeInTheDocument()
    } finally {
      vi.unstubAllGlobals()
    }
  })

  it('shows 沒寫成交時間 for blank, legacy-fallback (time === loggedAt Taipei), and missing-loggedAt rows while showing genuine fill time and real sync time', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true })
    vi.setSystemTime(new Date('2026-12-26T04:05:00.000Z')) // 12/26 12:05 Taipei
    try {
      const blankTime = buildTradeLogEntry({
        id: 't-blank',
        date: '2026/12/20',
        time: '',
        loggedAt: '2026-12-20T06:00:00.000Z',
        name: '空白時間',
      })
      const guessedTime = buildTradeLogEntry({
        id: 't-guessed',
        date: '2026/12/21',
        time: '14:00',
        loggedAt: '2026-12-21T06:00:00.000Z', // 14:00 Taipei
        name: '舊推測時間',
      })
      const legacyNoLoggedAt = buildTradeLogEntry({
        id: 't-legacy',
        date: '2026/12/19',
        time: '10:30',
        loggedAt: undefined,
        name: '無記錄時刻',
      })
      const genuineTime = buildTradeLogEntry({
        id: 't-real',
        date: '2026/12/22',
        time: '09:15',
        loggedAt: '2026-12-22T06:30:00.000Z', // 14:30 Taipei != 09:15
        name: '真實成交時間',
      })

      vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce({
        ok: true,
        json: async () => ({
          entries: [buildAuditEntry(blankTime, { ts: '2026-12-20T06:01:00.000Z' })],
          summary: {
            portfolioId: 'me',
            count: 1,
            lastUpdatedAt: '2026-12-20T06:01:00.000Z',
          },
        }),
      })

      render(
        <LogPanel
          tradeLog={[genuineTime, guessedTime, blankTime, legacyNoLoggedAt]}
          portfolioId="me"
        />
      )

      await waitFor(() => {
        const syncStat = screen.getByText('後台同步').closest('.trade-log-stat')
        expect(syncStat).toHaveTextContent('audit 12/26 12:05')
      })

      const list = screen.getByTestId('trade-log-list')
      fireEvent.click(within(list).getByText('真實成交時間').closest('button'))
      expect(screen.getByTestId('trade-log-detail')).toHaveTextContent('12/22 · 09:15')

      fireEvent.click(within(list).getByText('舊推測時間').closest('button'))
      expect(screen.getByTestId('trade-log-detail')).toHaveTextContent('12/21 · 沒寫成交時間')

      fireEvent.click(within(list).getByText('空白時間').closest('button'))
      expect(screen.getByTestId('trade-log-detail')).toHaveTextContent('12/20 · 沒寫成交時間')

      fireEvent.click(within(list).getByText('無記錄時刻').closest('button'))
      expect(screen.getByTestId('trade-log-detail')).toHaveTextContent('12/19 · 沒寫成交時間')
    } finally {
      vi.useRealTimers()
    }
  })

  it('shows 融資 and 融券 badges without changing tradeKey or tradeDuplicateKey', () => {
    const margin = buildTradeLogEntry({
      id: 'fin-1',
      action: 'BUY',
      code: '2330',
      name: '台積電',
      date: '2026/12/24',
      time: '09:30',
      loggedAt: '2026-12-24T06:00:00.000Z',
      financing: '融資',
    })
    const plain = { ...margin }
    delete plain.financing
    expect(tradeKey(margin)).toBe(tradeKey(plain))
    expect(tradeDuplicateKey(margin)).toBe(tradeDuplicateKey(plain))

    const shortRow = buildTradeLogEntry({
      id: 'fin-2',
      action: 'SELL',
      code: '2317',
      name: '鴻海',
      date: '2026/12/23',
      time: '10:30',
      loggedAt: '2026-12-23T06:00:00.000Z',
      financing: '融券',
    })

    render(<LogPanel tradeLog={[margin, shortRow]} portfolioId="" />)

    const badges = screen.getAllByTestId('trade-log-financing-badge').map((el) => el.textContent)
    expect(badges).toEqual(['融資', '融券'])
    expect(screen.getByTestId('trade-log-detail-financing-badge')).toHaveTextContent('融資')
  })

  it('PD-83: owner me sums full tradeLog over >80 audit batches, while non-owner stays suppressed', async () => {
    const entries = Array.from({ length: 81 }, (_, index) =>
      buildAuditEntry(undefined, {
        ts: `2026-12-20T06:${String(index % 60).padStart(2, '0')}:00.000Z`,
        action: 'portfolio.reconcile',
        after: { holdings: [], tradeLogCount: index + 1, targetPriceUpdates: [] },
      })
    )
    const activeSell = buildTradeLogEntry({
      id: 'sum-active',
      action: 'SELL',
      code: '2330',
      realized: 50000,
      date: '2026/12/20',
      loggedAt: '2026-12-20T06:00:00.000Z',
    })

    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce({
      ok: true,
      json: async () => ({
        entries,
        summary: {
          portfolioId: 'me',
          count: 81,
          lastUpdatedAt: '2026-12-20T06:00:00.000Z',
        },
      }),
    })

    setPortfolioListsSyncState({
      status: 'synced',
      portfolioId: 'me',
      hasLoadedOnce: true,
      lastSyncedAt: Date.now(),
    })
    const view = render(<LogPanel tradeLog={[activeSell]} portfolioId="me" />)
    await waitFor(() => {
      const realizedStat = screen.getByText('累積實現損益').closest('.trade-log-stat')
      expect(realizedStat).toHaveTextContent('+$50,000')
    })
    expect(screen.getByTestId('trade-log-degraded')).toHaveTextContent('只列最近 80 批')

    fetchSpy.mockResolvedValueOnce({
      ok: true,
      json: async () => ({
        entries,
        summary: {
          portfolioId: 'demoinsider',
          count: 81,
          lastUpdatedAt: '2026-12-20T06:00:00.000Z',
        },
      }),
    })
    view.rerender(<LogPanel tradeLog={[activeSell]} portfolioId="demoinsider" viewMode="retail" />)
    await waitFor(() => {
      const realizedStat = screen.getByText('累積實現損益').closest('.trade-log-stat')
      expect(realizedStat).toHaveAttribute('data-quality', 'degraded')
      expect(realizedStat).toHaveTextContent('資料不完整，暫不加總')
    })
  })

  describe('M04: owner realized PnL gated strictly on host-synced portfolioListsSync', () => {
    const mockAuditWithSell = (realized = 99999) =>
      vi.spyOn(globalThis, 'fetch').mockResolvedValue({
        ok: true,
        json: async () => ({
          entries: [
            buildAuditEntry(
              buildTradeLogEntry({
                id: 'm04-audit-sell',
                action: 'SELL',
                code: '2330',
                name: '台積電',
                realized,
              })
            ),
          ],
          summary: {
            portfolioId: 'me',
            count: 1,
            lastUpdatedAt: '2026-12-26T04:00:00.000Z',
          },
        }),
      })

    it('M01 (R4): owner synced with empty tradeLog includes audit sell in realized PnL', async () => {
      mockAuditWithSell(50000)
      setPortfolioListsSyncState({
        status: 'synced',
        portfolioId: 'me',
        hasLoadedOnce: true,
        lastSyncedAt: Date.now(),
        pendingCount: 0,
      })
      render(<LogPanel tradeLog={[]} portfolioId="me" />)

      await waitFor(() => {
        const realizedStat = screen.getByText('累積實現損益').closest('.trade-log-stat')
        expect(realizedStat).toHaveAttribute('data-quality', 'ok')
        expect(realizedStat).toHaveTextContent('+$50,000')
      })
    })

    it('M01 (R4): owner synced with patchId-only tradeLog includes audit sell in realized PnL', async () => {
      mockAuditWithSell(50000)
      const patchRow = buildTradeLogEntry({
        id: 'm04-patch-1',
        patchId: 'patch-2026-12',
        action: 'BUY',
        code: '2330',
        realized: null,
      })
      setPortfolioListsSyncState({
        status: 'synced',
        portfolioId: 'me',
        hasLoadedOnce: true,
        lastSyncedAt: Date.now(),
        pendingCount: 0,
      })
      render(<LogPanel tradeLog={[patchRow]} portfolioId="me" />)

      await waitFor(() => {
        const realizedStat = screen.getByText('累積實現損益').closest('.trade-log-stat')
        expect(realizedStat).toHaveAttribute('data-quality', 'ok')
        expect(realizedStat).toHaveTextContent('+$50,000')
      })
    })

    it('suppresses partial local tradeLog while loading and updates automatically once synced', async () => {
      mockAuditWithSell(50000)
      const partialSell = buildTradeLogEntry({
        id: 'm04-local-1',
        action: 'SELL',
        code: '2330',
        name: '台積電',
        realized: 15000,
      })
      setPortfolioListsSyncState({
        status: 'loading',
        portfolioId: 'me',
        lastSyncedAt: null,
      })
      const { act } = await import('@testing-library/react')
      render(<LogPanel tradeLog={[partialSell]} portfolioId="me" />)

      await waitFor(() => {
        const realizedStat = screen.getByText('累積實現損益').closest('.trade-log-stat')
        expect(realizedStat).toHaveAttribute('data-quality', 'degraded')
        expect(realizedStat).toHaveTextContent('—')
        expect(realizedStat).toHaveTextContent('日誌還沒跟主機對完，先不加總')
      })

      act(() => {
        setPortfolioListsSyncState({
          status: 'synced',
          portfolioId: 'me',
          hasLoadedOnce: true,
          lastSyncedAt: Date.now(),
        })
      })

      await waitFor(() => {
        const realizedStat = screen.getByText('累積實現損益').closest('.trade-log-stat')
        expect(realizedStat).toHaveAttribute('data-quality', 'ok')
        expect(realizedStat).toHaveTextContent('+$15,000')
      })
    })

    it('suppresses realized PnL when owner lists sync failed offline', async () => {
      mockAuditWithSell(50000)
      const localSell = buildTradeLogEntry({
        id: 'm04-offline-1',
        action: 'SELL',
        code: '2317',
        name: '鴻海',
        realized: 8000,
      })
      setPortfolioListsSyncState({
        status: 'error',
        errorKind: 'network',
        portfolioId: 'me',
        lastSyncedAt: null,
      })
      render(<LogPanel tradeLog={[localSell]} portfolioId="me" />)

      await waitFor(() => {
        const realizedStat = screen.getByText('累積實現損益').closest('.trade-log-stat')
        expect(realizedStat).toHaveAttribute('data-quality', 'degraded')
        expect(realizedStat).toHaveTextContent('—')
        expect(realizedStat).toHaveTextContent('日誌還沒跟主機對完，先不加總')
      })
    })

    it('M01: suppresses realized PnL when status is synced but pendingCount > 0, and reveals total once pendingCount drops to 0', async () => {
      mockAuditWithSell(50000)
      const localSell = buildTradeLogEntry({
        id: 'm01-pending-1',
        action: 'SELL',
        code: '2330',
        name: '台積電',
        realized: 15000,
      })
      setPortfolioListsSyncState({
        status: 'synced',
        portfolioId: 'me',
        hasLoadedOnce: true,
        lastSyncedAt: Date.now(),
        pendingCount: 1,
      })
      const { act } = await import('@testing-library/react')
      render(<LogPanel tradeLog={[localSell]} portfolioId="me" />)

      await waitFor(() => {
        const realizedStat = screen.getByText('累積實現損益').closest('.trade-log-stat')
        expect(realizedStat).toHaveAttribute('data-quality', 'degraded')
        expect(realizedStat).toHaveTextContent('—')
        expect(realizedStat).toHaveTextContent('日誌還沒跟主機對完，先不加總')
      })

      act(() => {
        setPortfolioListsSyncState({
          status: 'synced',
          portfolioId: 'me',
          hasLoadedOnce: true,
          lastSyncedAt: Date.now(),
          pendingCount: 0,
        })
      })

      await waitFor(() => {
        const realizedStat = screen.getByText('累積實現損益').closest('.trade-log-stat')
        expect(realizedStat).toHaveAttribute('data-quality', 'ok')
        expect(realizedStat).toHaveTextContent('+$15,000')
      })
    })
  })

  it('PD-83: owner me shows existing unlisted audit notice when audit has an extra sell while keeping realized PnL from tradeLog unchanged', async () => {
    const sellInLog = buildTradeLogEntry({
      id: 'in-log-sell-1',
      action: 'SELL',
      code: '2330',
      name: '台積電',
      qty: 1000,
      price: 950,
      realized: 50000,
      date: '2026/12/20',
      time: '09:30',
      timeSource: 'explicit',
    })
    const extraAuditSell = buildTradeLogEntry({
      id: 'audit-extra-sell-2',
      action: 'SELL',
      code: '2317',
      name: '鴻海',
      qty: 1000,
      price: 200,
      realized: 99000,
      date: '2026/12/21',
      time: '10:00',
    })
    setPortfolioListsSyncState({
      status: 'synced',
      portfolioId: 'me',
      hasLoadedOnce: true,
      lastSyncedAt: Date.now(),
    })
    vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce({
      ok: true,
      json: async () => ({
        entries: [buildAuditEntry(sellInLog), buildAuditEntry(extraAuditSell)],
        summary: {
          portfolioId: 'me',
          count: 2,
          lastUpdatedAt: '2026-12-21T02:00:00.000Z',
        },
      }),
    })

    render(<LogPanel tradeLog={[sellInLog]} portfolioId="me" />)

    await waitFor(() => {
      expect(screen.getByTestId('trade-log-unlisted-audit')).toHaveTextContent(
        '後台另有 1 筆成交不在交易日誌裡，沒有列出，也沒算進累積損益。'
      )
    })
    const realizedStat = screen.getByText('累積實現損益').closest('.trade-log-stat')
    expect(realizedStat).toHaveAttribute('data-quality', 'ok')
    expect(realizedStat).toHaveTextContent('+$50,000')
    expect(realizedStat).not.toHaveTextContent('+$149,000')
  })

  it('m02: shows explicit same-minute trade time when timeSource=explicit, while legacy same-minute row stays hidden', () => {
    const explicitRow = buildTradeLogEntry({
      id: 'm02-explicit',
      action: 'BUY',
      code: '2330',
      name: '顯式同分成交',
      date: '2026/12/26',
      time: '14:08',
      timeSource: 'explicit',
      loggedAt: '2026-12-26T06:08:00.000Z', // 14:08 Taipei
    })
    const legacyRow = buildTradeLogEntry({
      id: 'm02-legacy',
      action: 'BUY',
      code: '2317',
      name: '舊版同分推測',
      date: '2026/12/26',
      time: '14:08',
      loggedAt: '2026-12-26T06:08:00.000Z', // 14:08 Taipei
    })

    render(<LogPanel tradeLog={[explicitRow, legacyRow]} portfolioId="" />)
    const list = screen.getByTestId('trade-log-list')

    fireEvent.click(within(list).getByText('顯式同分成交').closest('button'))
    expect(screen.getByTestId('trade-log-detail')).toHaveTextContent('12/26 · 14:08')

    fireEvent.click(within(list).getByText('舊版同分推測').closest('button'))
    expect(screen.getByTestId('trade-log-detail')).toHaveTextContent('12/26 · 沒寫成交時間')
  })

  it('M06: matches audit entry to tradeLog row by id (number or string) before signature so same-day blank-time rows never swap id, memo, or realized PnL', async () => {
    const newerRow = buildTradeLogEntry({
      id: 2002,
      action: 'SELL',
      code: '2330',
      name: '台積電',
      qty: 1000,
      price: 950,
      date: '2026/12/26',
      time: '',
      loggedAt: '2026-12-26T06:10:00.000Z',
      memo: '較新那批備註',
      realized: 20000,
    })
    const olderRow = buildTradeLogEntry({
      id: 1001,
      action: 'SELL',
      code: '2330',
      name: '台積電',
      qty: 1000,
      price: 950,
      date: '2026/12/26',
      time: '',
      loggedAt: '2026-12-26T06:00:00.000Z',
      memo: '較早那批備註',
      realized: 10000,
    })
    const olderAudit = buildAuditEntry({
      id: '1001',
      action: 'SELL',
      code: '2330',
      name: '台積電',
      qty: 1000,
      price: 950,
      date: '2026/12/26',
      time: '',
      qa: [{ q: '理由', a: '較早那批備註' }],
      realized: 10000,
    })

    const merged = mergeLogItems({ tradeLog: [newerRow, olderRow], auditEntries: [olderAudit] })
    expect(new Set(merged.map((item) => item.id))).toEqual(new Set(['2002', '1001']))
    expect(merged).toHaveLength(2)
    expect(merged.find((item) => item.id === '2002')).toMatchObject({
      memo: '較新那批備註',
      realized: 20000,
      dataSource: 'parse',
    })
    expect(merged.find((item) => item.id === '1001')).toMatchObject({
      memo: '較早那批備註',
      realized: 10000,
      dataSource: 'trade-audit',
    })

    setPortfolioListsSyncState({
      status: 'synced',
      portfolioId: 'me',
      hasLoadedOnce: true,
      lastSyncedAt: Date.now(),
      pendingCount: 0,
    })
    vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce({
      ok: true,
      json: async () => ({
        entries: [olderAudit],
        summary: {
          portfolioId: 'me',
          count: 1,
          lastUpdatedAt: '2026-12-26T06:00:00.000Z',
        },
      }),
    })

    render(<LogPanel tradeLog={[newerRow, olderRow]} portfolioId="me" />)
    const list = await screen.findByTestId('trade-log-list')
    await waitFor(() => {
      const buttons = within(list).getAllByTestId('trade-log-entry-button')
      expect(buttons).toHaveLength(2)
      expect(
        buttons.filter((btn) => btn.getAttribute('data-source') === 'trade-audit')
      ).toHaveLength(1)
    })

    const newerBtn = within(list).getByText('較新那批備註').closest('button')
    expect(newerBtn).not.toHaveAttribute('data-source', 'trade-audit')
    fireEvent.click(newerBtn)
    expect(screen.getByTestId('trade-log-detail')).toHaveTextContent('較新那批備註')
    expect(screen.getByTestId('trade-log-detail')).toHaveTextContent('+$20,000')

    const olderBtn = within(list).getByText('較早那批備註').closest('button')
    expect(olderBtn).toHaveAttribute('data-source', 'trade-audit')
    fireEvent.click(olderBtn)
    expect(screen.getByTestId('trade-log-detail')).toHaveTextContent('較早那批備註')
    expect(screen.getByTestId('trade-log-detail')).toHaveTextContent('+$10,000')
  })

  it('M02 (R4): refuses id match when action or code differs, picks first compatible duplicate-id row, and reports unlisted audit trade', async () => {
    const localBuy = buildTradeLogEntry({
      id: 5001,
      action: 'BUY',
      code: '2330',
      name: '台積電',
      qty: 1000,
      price: 950,
      date: '2026/12/26',
      time: '09:30',
      timeSource: 'explicit',
      memo: '本機買進',
      realized: null,
    })
    const conflictingAuditSell = buildAuditEntry({
      id: '5001',
      action: 'SELL',
      code: '2330',
      name: '台積電',
      qty: 1000,
      price: 980,
      date: '2026/12/26',
      time: '10:00',
      realized: 30000,
    })

    // Duplicate id case: 1st row is incompatible (BUY), 2nd row is compatible (SELL).
    const dupBuy = buildTradeLogEntry({
      id: 5002,
      action: 'BUY',
      code: '2330',
      name: '台積電',
      qty: 1000,
      price: 950,
      memo: '同編號買進',
      realized: null,
    })
    const dupSell = buildTradeLogEntry({
      id: 5002,
      action: 'SELL',
      code: '2330',
      name: '台積電',
      qty: 1000,
      price: 960,
      memo: '對應賣出',
      realized: 10000,
    })
    const dupAuditSell = buildAuditEntry({
      id: '5002',
      action: 'SELL',
      code: '2330',
      name: '台積電',
      qty: 1000,
      price: 960,
      date: '2026/04/28',
      time: '14:08',
      realized: 10000,
    })
    const dupMerged = mergeLogItems({
      tradeLog: [dupBuy, dupSell],
      auditEntries: [dupAuditSell],
    })
    expect(dupMerged).toHaveLength(2)
    expect(dupMerged.find((item) => item.memo === '同編號買進')).toMatchObject({
      action: 'BUY',
      dataSource: 'parse',
    })
    expect(dupMerged.find((item) => item.memo === '對應賣出')).toMatchObject({
      action: 'SELL',
      dataSource: 'trade-audit',
    })

    setPortfolioListsSyncState({
      status: 'synced',
      portfolioId: 'me',
      hasLoadedOnce: true,
      lastSyncedAt: Date.now(),
      pendingCount: 0,
    })
    vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce({
      ok: true,
      json: async () => ({
        entries: [conflictingAuditSell],
        summary: {
          portfolioId: 'me',
          count: 1,
          lastUpdatedAt: '2026-12-26T02:00:00.000Z',
        },
      }),
    })

    render(<LogPanel tradeLog={[localBuy]} portfolioId="me" />)
    await waitFor(() => {
      expect(screen.getByTestId('trade-log-unlisted-audit')).toHaveTextContent(
        '後台另有 1 筆成交不在交易日誌裡，沒有列出，也沒算進累積損益。'
      )
    })
    const list = screen.getByTestId('trade-log-list')
    const buyBtn = within(list).getByText('本機買進').closest('button')
    expect(buyBtn).toHaveTextContent('BUY')
    expect(buyBtn).not.toHaveAttribute('data-source', 'trade-audit')
    const realizedStat = screen.getByText('累積實現損益').closest('.trade-log-stat')
    expect(realizedStat).not.toHaveTextContent('+$30,000')
  })

  it('R5: refuses id match when same code and action have different date and realized PnL', async () => {
    const localSell = buildTradeLogEntry({
      id: 6001,
      action: 'SELL',
      code: '2330',
      name: '台積電',
      qty: 1000,
      price: 950,
      date: '2026/12/20',
      time: '09:30',
      timeSource: 'explicit',
      memo: '本機賣出',
      realized: 10000,
    })
    const auditSell = buildAuditEntry({
      id: '6001',
      action: 'SELL',
      code: '2330',
      name: '台積電',
      qty: 1000,
      price: 950,
      date: '2026/12/25',
      time: '09:30',
      realized: 45000,
    })

    setPortfolioListsSyncState({
      status: 'synced',
      portfolioId: 'me',
      hasLoadedOnce: true,
      lastSyncedAt: Date.now(),
      pendingCount: 0,
    })
    vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce({
      ok: true,
      json: async () => ({
        entries: [auditSell],
        summary: {
          portfolioId: 'me',
          count: 1,
          lastUpdatedAt: '2026-12-25T02:00:00.000Z',
        },
      }),
    })

    render(<LogPanel tradeLog={[localSell]} portfolioId="me" />)
    await waitFor(() => {
      expect(screen.getByTestId('trade-log-unlisted-audit')).toHaveTextContent(
        '後台另有 1 筆成交不在交易日誌裡，沒有列出，也沒算進累積損益。'
      )
    })
    const list = screen.getByTestId('trade-log-list')
    const sellBtn = within(list).getByText('本機賣出').closest('button')
    expect(sellBtn).not.toHaveAttribute('data-source', 'trade-audit')
    expect(sellBtn).toHaveTextContent('12/20')
    expect(sellBtn).not.toHaveTextContent('12/25')
    const realizedStat = screen.getByText('累積實現損益').closest('.trade-log-stat')
    expect(realizedStat).toHaveTextContent('+$10,000')
    expect(realizedStat).not.toHaveTextContent('+$45,000')
  })

  it('R5: refuses id match when same action has different stock code', async () => {
    const localSell2330 = buildTradeLogEntry({
      id: 6002,
      action: 'SELL',
      code: '2330',
      name: '台積電',
      qty: 1000,
      price: 950,
      date: '2026/12/26',
      time: '09:30',
      timeSource: 'explicit',
      memo: '台積賣出',
      realized: 12000,
    })
    const auditSell2317 = buildAuditEntry({
      id: '6002',
      action: 'SELL',
      code: '2317',
      name: '台積電',
      qty: 1000,
      price: 950,
      date: '2026/12/26',
      time: '09:30',
      realized: 12000,
    })

    setPortfolioListsSyncState({
      status: 'synced',
      portfolioId: 'me',
      hasLoadedOnce: true,
      lastSyncedAt: Date.now(),
      pendingCount: 0,
    })
    vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce({
      ok: true,
      json: async () => ({
        entries: [auditSell2317],
        summary: {
          portfolioId: 'me',
          count: 1,
          lastUpdatedAt: '2026-12-26T02:00:00.000Z',
        },
      }),
    })

    render(<LogPanel tradeLog={[localSell2330]} portfolioId="me" />)
    await waitFor(() => {
      expect(screen.getByTestId('trade-log-unlisted-audit')).toHaveTextContent(
        '後台另有 1 筆成交不在交易日誌裡，沒有列出，也沒算進累積損益。'
      )
    })
    const list = screen.getByTestId('trade-log-list')
    const sellBtn = within(list).getByText('台積賣出').closest('button')
    expect(sellBtn).toHaveTextContent('2330')
    expect(sellBtn).not.toHaveAttribute('data-source', 'trade-audit')
    expect(within(list).queryByText('2317')).not.toBeInTheDocument()
  })
})

describe('LogPanel PD-90 client-side last-batch trade undo', () => {
  const originalGlobalLocalStorage = globalThis.localStorage
  const originalWindowLocalStorage = window.localStorage
  const sessionOnlyNotice =
    '只能復原這次打開看板後、在這台剛記的那一批。重新整理過，或之後又記了別批，就不能復原。'

  async function applySessionBatchForTest({
    portfolioId = 'me',
    holdings,
    tradeLog = [],
    trades,
    now = new Date('2026-12-20T01:30:00.000Z'),
  }) {
    let auditRecord = null
    const prevFetch = globalThis.fetch
    let nextHoldings = holdings
    let nextTradeLog = tradeLog
    globalThis.fetch = vi.fn(async (_url, init) => {
      if (init?.method === 'POST') {
        const body = JSON.parse(init.body)
        auditRecord = { ...body, ts: body.ts || body.appliedAt || now.toISOString() }
      }
      return { ok: true, status: 200, json: async () => ({ saved: true }) }
    })
    try {
      await persistTradeApply({
        portfolioId,
        holdings,
        tradeLog,
        setHoldings: (h) => {
          nextHoldings = h
        },
        setTradeLog: (l) => {
          nextTradeLog = l
        },
        trades,
        tradeDate: '2026/12/20',
        now,
        disclaimerAckedAt: '2026-12-20T01:00:00.000Z',
      })
    } finally {
      globalThis.fetch = prevFetch
    }
    return { holdings: nextHoldings, tradeLog: nextTradeLog, auditRecord }
  }

  beforeEach(() => {
    clearLastSessionTradeBatch()
    const store = new Map()
    const storage = {
      getItem: (key) => (store.has(key) ? store.get(key) : null),
      setItem: (key, value) => store.set(key, String(value)),
      removeItem: (key) => store.delete(key),
      clear: () => store.clear(),
      key: (index) => [...store.keys()][index] ?? null,
      get length() {
        return store.size
      },
    }
    Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: storage })
    Object.defineProperty(window, 'localStorage', { configurable: true, value: storage })
  })

  afterEach(() => {
    cleanup()
    vi.restoreAllMocks()
    clearLastSessionTradeBatch()
    Object.defineProperty(globalThis, 'localStorage', {
      configurable: true,
      value: originalGlobalLocalStorage,
    })
    Object.defineProperty(window, 'localStorage', {
      configurable: true,
      value: originalWindowLocalStorage,
    })
    __resetPortfolioListsSyncForTests()
    window.history.replaceState(null, '', '/')
  })

  it('excludes undone trades and trade.undo audit events from year/month counts (M03)', () => {
    const now = new Date('2026-12-25T10:00:00.000Z')
    const stats = deriveLogCountStats(
      [
        { kind: 'trade', isUndone: true, dateFull: '2026/12/20', time: '09:30' },
        {
          kind: 'audit-event',
          audit: { action: 'trade.undo' },
          dateFull: '2026/12/20',
          time: '10:00',
        },
        { kind: 'trade', isUndone: false, dateFull: '2026/12/19', time: '09:30' },
      ],
      now
    )
    expect(stats.yearTotal).toBe(1)
    expect(stats.monthTotal).toBe(1)
    expect(stats.undatedCount).toBe(0)
  })

  it('does not fetch /api/trade-undo on mount, hides the undo bar in aggregate-only mode, shows unavailable hint after reload, and renders nothing for empty tradeLog', async () => {
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockResolvedValue({
      ok: true,
      json: async () => ({ entries: [], summary: { portfolioId: 'me', count: 0 } }),
    })
    const applied = await applySessionBatchForTest({
      holdings: [{ code: '2330', name: '台積電', qty: 1000, cost: 900, price: 1000 }],
      trades: [
        {
          code: '2330',
          name: '台積電',
          action: '買進',
          qty: 1000,
          price: 1000,
          date: '2026/12/20',
        },
      ],
    })

    const { rerender } = render(
      <LogPanel
        tradeLog={applied.tradeLog}
        holdings={applied.holdings}
        portfolioId="me"
        setHoldings={vi.fn()}
        setTradeLog={vi.fn()}
      />
    )
    expect(screen.getByTestId('trade-log-undo-button')).toBeInTheDocument()
    const calledUndoEndpoint = fetchSpy.mock.calls.some(([url]) =>
      String(url).includes('/api/trade-undo')
    )
    expect(calledUndoEndpoint).toBe(false)

    // Aggregate-only mode hides the whole undo bar.
    rerender(
      <LogPanel
        tradeLog={applied.tradeLog}
        holdings={applied.holdings}
        portfolioId="me"
        viewMode="insider-compressed"
        setHoldings={vi.fn()}
        setTradeLog={vi.fn()}
      />
    )
    expect(screen.queryByTestId('trade-log-undo-bar')).not.toBeInTheDocument()

    // Reload clears module memory -> button disappears and unavailable hint shows.
    clearLastSessionTradeBatch()
    rerender(
      <LogPanel
        tradeLog={applied.tradeLog}
        holdings={applied.holdings}
        portfolioId="me"
        setHoldings={vi.fn()}
        setTradeLog={vi.fn()}
      />
    )
    expect(screen.queryByTestId('trade-log-undo-button')).not.toBeInTheDocument()
    expect(screen.getByTestId('trade-log-undo-unavailable')).toHaveTextContent(sessionOnlyNotice)

    // Empty tradeLog renders nothing.
    rerender(
      <LogPanel
        tradeLog={[]}
        holdings={applied.holdings}
        portfolioId="me"
        setHoldings={vi.fn()}
        setTradeLog={vi.fn()}
      />
    )
    expect(screen.queryByTestId('trade-log-undo-bar')).not.toBeInTheDocument()
  })

  it('fetches audit on click, shows read error copy on failure, and shows $0 -> $0 preview when no sales', async () => {
    const before = [{ code: '2330', name: '台積電', qty: 1000, cost: 900, price: 1000 }]
    const applied = await applySessionBatchForTest({
      holdings: before,
      trades: [
        {
          code: '2330',
          name: '台積電',
          action: '買進',
          qty: 1000,
          price: 1000,
          date: '2026/12/20',
        },
      ],
    })
    const { holdings: after, tradeLog, auditRecord } = applied

    let failRead = true
    localStorage.setItem(ME_TRADE_LOG_KEY, JSON.stringify(tradeLog))
    writeHoldingsSyncMeta('me', createCleanHoldingsSyncMeta('v1', after))
    vi.spyOn(globalThis, 'fetch').mockImplementation((url, init) => {
      if (String(url).includes('/api/brain')) {
        return Promise.resolve({ ok: true, json: async () => ({ holdings: after, version: 'v1' }) })
      }
      if (String(url).includes('/api/portfolio-lists')) {
        return Promise.resolve({
          ok: true,
          json: async () => ({
            ok: true,
            lists: { ...EMPTY_PORTFOLIO_LISTS, tradeLog },
          }),
        })
      }
      if (String(url).includes('/api/trade-audit') && init?.method === 'POST') {
        return Promise.resolve({ ok: false, status: 500 })
      }
      if (failRead) return Promise.resolve({ ok: false, status: 503 })
      return Promise.resolve({ ok: true, json: async () => ({ entries: [auditRecord] }) })
    })
    registerPortfolioListsSyncTrigger(() =>
      syncMePortfolioListsOnce({ fetchImpl: globalThis.fetch })
    )

    const setHoldings = vi.fn()
    const setTradeLog = vi.fn()
    render(
      <LogPanel
        tradeLog={tradeLog}
        holdings={after}
        portfolioId="me"
        setHoldings={setHoldings}
        setTradeLog={setTradeLog}
      />
    )

    setPortfolioListsSyncState({
      status: 'synced',
      portfolioId: 'me',
      hasLoadedOnce: true,
      lastSyncedAt: Date.now(),
      pendingCount: 0,
    })
    fireEvent.click(screen.getByTestId('trade-log-undo-button'))
    expect(await screen.findByTestId('trade-log-undo-reason')).toHaveTextContent(
      '讀不到這批的紀錄，先不能復原，等一下再試'
    )

    failRead = false
    fireEvent.click(screen.getByTestId('trade-log-undo-button'))
    expect(await screen.findByTestId('trade-log-undo-confirm')).toBeInTheDocument()
    expect(screen.getByTestId('trade-log-undo-pnl')).toHaveTextContent('已實現損益：$0 → $0')

    fireEvent.click(screen.getByTestId('trade-log-undo-confirm-submit'))
    await waitFor(() => {
      expect(setHoldings).toHaveBeenCalledTimes(1)
      expect(setTradeLog).toHaveBeenCalledTimes(1)
    })
    expect(setHoldings.mock.calls[0][0][0]).toMatchObject({ code: '2330', qty: 1000, cost: 900 })
    expect(setTradeLog.mock.calls[0][0][0].undoneAt).toBeTruthy()
    expect(await screen.findByTestId('trade-log-undo-notice')).toHaveTextContent(
      '已復原這 1 筆成交（稽核紀錄未寫入）。'
    )
  })

  it('rejects synchronously if holdings changed between preview and confirm', async () => {
    const before = [{ code: '2330', name: '台積電', qty: 1000, cost: 900, price: 1000 }]
    const applied = await applySessionBatchForTest({
      holdings: before,
      trades: [
        {
          code: '2330',
          name: '台積電',
          action: '買進',
          qty: 1000,
          price: 1000,
          date: '2026/12/20',
        },
      ],
    })
    const { holdings: after, tradeLog, auditRecord } = applied
    localStorage.setItem(ME_TRADE_LOG_KEY, JSON.stringify(tradeLog))
    writeHoldingsSyncMeta('me', createCleanHoldingsSyncMeta('v1', after))
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (url) => {
      if (String(url).includes('/api/brain')) {
        return { ok: true, json: async () => ({ holdings: after, version: 'v1' }) }
      }
      if (String(url).includes('/api/portfolio-lists')) {
        return {
          ok: true,
          json: async () => ({
            ok: true,
            lists: { ...EMPTY_PORTFOLIO_LISTS, tradeLog },
          }),
        }
      }
      return { ok: true, json: async () => ({ entries: [auditRecord] }) }
    })
    registerPortfolioListsSyncTrigger(() =>
      syncMePortfolioListsOnce({ fetchImpl: globalThis.fetch })
    )

    const setHoldings = vi.fn()
    const setTradeLog = vi.fn()
    const { rerender } = render(
      <LogPanel
        tradeLog={tradeLog}
        holdings={after}
        portfolioId="me"
        setHoldings={setHoldings}
        setTradeLog={setTradeLog}
      />
    )
    fireEvent.click(screen.getByTestId('trade-log-undo-button'))
    await screen.findByTestId('trade-log-undo-confirm')

    rerender(
      <LogPanel
        tradeLog={tradeLog}
        holdings={[{ code: '2330', name: '台積電', qty: 2000, cost: 960, price: 1000 }]}
        portfolioId="me"
        setHoldings={setHoldings}
        setTradeLog={setTradeLog}
      />
    )
    fireEvent.click(screen.getByTestId('trade-log-undo-confirm-submit'))
    expect(await screen.findByTestId('trade-log-undo-reason')).toHaveTextContent(
      '這批碰到的持股股數或成本跟當時記完不一樣，不能復原'
    )
    expect(setHoldings).not.toHaveBeenCalled()
    expect(setTradeLog).not.toHaveBeenCalled()
  })

  it('B01: blocks preview and confirm when holdingsConfirmed is false', async () => {
    const before = [{ code: '2330', name: '台積電', qty: 1000, cost: 900, price: 1000 }]
    const applied = await applySessionBatchForTest({
      holdings: before,
      trades: [
        {
          code: '2330',
          name: '台積電',
          action: '買進',
          qty: 1000,
          price: 1000,
          date: '2026/12/20',
        },
      ],
    })
    const { holdings: after, tradeLog, auditRecord } = applied
    vi.spyOn(globalThis, 'fetch').mockResolvedValue({
      ok: true,
      json: async () => ({ entries: [auditRecord] }),
    })
    const setHoldings = vi.fn()
    const setTradeLog = vi.fn()
    render(
      <LogPanel
        tradeLog={tradeLog}
        holdings={after}
        holdingsConfirmed={false}
        portfolioId="me"
        setHoldings={setHoldings}
        setTradeLog={setTradeLog}
      />
    )
    fireEvent.click(screen.getByTestId('trade-log-undo-button'))
    expect(await screen.findByTestId('trade-log-undo-reason')).toHaveTextContent(
      '持股還沒讀到，先不能復原'
    )
    expect(setHoldings).not.toHaveBeenCalled()
    expect(setTradeLog).not.toHaveBeenCalled()
  })

  it('Round 11: blocks confirm when another device batch syncs into portfolio-lists while preview is open, preserving synced log without undoneAt and leaving holdings untouched', async () => {
    const before = [{ code: '2330', name: '台積電', qty: 1000, cost: 900, price: 900 }]
    const applied = await applySessionBatchForTest({
      holdings: before,
      trades: [
        { code: '2330', name: '台積電', action: '買進', qty: 1000, price: 900, date: '2026/12/20' },
      ],
    })
    const { holdings: after, tradeLog, auditRecord } = applied
    const remoteTrade = buildTradeLogEntry({
      id: 'remote-batch-2',
      action: 'BUY',
      code: '2317',
      name: '鴻海',
      qty: 1000,
      price: 180,
      date: '2026/12/20',
      realized: null,
      loggedAt: '2026-12-20T01:40:00.000Z',
    })
    let hostTradeLog = tradeLog
    writeHoldingsSyncMeta('me', createCleanHoldingsSyncMeta('v1', after))
    const holdingsSnapshot = localStorage.getItem('pf-me-holdings-v2')
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (url) => {
      if (String(url).includes('/api/brain')) {
        return { ok: true, json: async () => ({ holdings: after, version: 'v1' }) }
      }
      if (String(url).includes('/api/portfolio-lists')) {
        return {
          ok: true,
          json: async () => ({
            ok: true,
            lists: { ...EMPTY_PORTFOLIO_LISTS, tradeLog: hostTradeLog },
          }),
        }
      }
      return { ok: true, json: async () => ({ entries: [auditRecord] }) }
    })
    registerPortfolioListsSyncTrigger(() =>
      syncMePortfolioListsOnce({ fetchImpl: globalThis.fetch })
    )
    const setHoldings = vi.fn()
    const setTradeLog = vi.fn()
    render(
      <LogPanel
        tradeLog={tradeLog}
        holdings={after}
        holdingsConfirmed={true}
        portfolioId="me"
        setHoldings={setHoldings}
        setTradeLog={setTradeLog}
      />
    )
    fireEvent.click(screen.getByTestId('trade-log-undo-button'))
    await screen.findByTestId('trade-log-undo-confirm')

    // Another device's batch arrives on host lists while preview stays open.
    hostTradeLog = [remoteTrade, ...tradeLog]
    fireEvent.click(screen.getByTestId('trade-log-undo-confirm-submit'))
    expect(await screen.findByTestId('trade-log-undo-reason')).toHaveTextContent(sessionOnlyNotice)
    expect(setHoldings).not.toHaveBeenCalled()
    expect(setTradeLog).not.toHaveBeenCalled()
    expect(localStorage.getItem('pf-me-holdings-v2')).toBe(holdingsSnapshot)
    const expectedRemoteRow = JSON.parse(JSON.stringify(remoteTrade))
    const expectedLocalRow = JSON.parse(JSON.stringify(tradeLog[0]))
    const syncedLog = JSON.parse(localStorage.getItem(ME_TRADE_LOG_KEY) || '[]')
    expect(syncedLog).toEqual([expectedRemoteRow, expectedLocalRow])
    expect(syncedLog.every((row) => !('undoneAt' in row))).toBe(true)
  })

  it('Round 13 (M01, m01, m03): shows offline limitation note above confirm actions and blocks confirm when only trade-audit gains an unseen batch while hiding the undo button', async () => {
    const before = [{ code: '2330', name: '台積電', qty: 1000, cost: 900, price: 900 }]
    const applied = await applySessionBatchForTest({
      holdings: before,
      trades: [
        { code: '2330', name: '台積電', action: '買進', qty: 1000, price: 900, date: '2026/12/20' },
      ],
    })
    const { holdings: after, tradeLog, auditRecord } = applied
    const remoteOnlyAudit = {
      ts: '2026-12-20T01:40:00.000Z',
      portfolioId: 'me',
      action: 'trade.confirm',
      disclaimerAckedAt: '2026-12-20T01:00:00.000Z',
      before: { holdings: after, tradeLogCount: 1 },
      after: {
        holdings: after,
        tradeLogCount: 2,
        appendedTradeLogEntries: [
          {
            id: 'remote-audit-only-batch',
            date: '2026/12/20',
            time: '',
            action: '買進',
            code: '2317',
            name: '鴻海',
            qty: 1000,
            price: 180,
            loggedAt: '2026-12-20T01:40:00.000Z',
          },
        ],
      },
    }
    let auditEntries = [auditRecord]
    writeHoldingsSyncMeta('me', createCleanHoldingsSyncMeta('v1', after))
    const holdingsSnapshot = localStorage.getItem('pf-me-holdings-v2')
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (url) => {
      if (String(url).includes('/api/brain')) {
        return { ok: true, json: async () => ({ holdings: after, version: 'v1' }) }
      }
      if (String(url).includes('/api/portfolio-lists')) {
        return {
          ok: true,
          json: async () => ({
            ok: true,
            lists: { ...EMPTY_PORTFOLIO_LISTS, tradeLog },
          }),
        }
      }
      return { ok: true, json: async () => ({ entries: auditEntries }) }
    })
    registerPortfolioListsSyncTrigger(() =>
      syncMePortfolioListsOnce({ fetchImpl: globalThis.fetch })
    )
    const setHoldings = vi.fn()
    const setTradeLog = vi.fn()
    render(
      <LogPanel
        tradeLog={tradeLog}
        holdings={after}
        holdingsConfirmed={true}
        portfolioId="me"
        setHoldings={setHoldings}
        setTradeLog={setTradeLog}
      />
    )
    fireEvent.click(screen.getByTestId('trade-log-undo-button'))
    const confirmDialog = await screen.findByTestId('trade-log-undo-confirm')
    const offlineNote = screen.getByTestId('trade-log-undo-offline-note')
    expect(offlineNote).toHaveTextContent(
      '如果你在另一台斷線時也記過成交，先讓那台連上網、同步完，再復原。'
    )
    expect(offlineNote).toHaveClass('trade-log-undo-meta')
    const actionsEl = confirmDialog.querySelector('.trade-log-undo-confirm-actions')
    expect(actionsEl).not.toBeNull()
    expect(
      offlineNote.compareDocumentPosition(actionsEl) & Node.DOCUMENT_POSITION_FOLLOWING
    ).toBeTruthy()

    // Only trade-audit gains an unseen batch while portfolio-lists still has just the local batch.
    auditEntries = [remoteOnlyAudit, auditRecord]
    fireEvent.click(screen.getByTestId('trade-log-undo-confirm-submit'))
    expect(await screen.findByTestId('trade-log-undo-reason')).toHaveTextContent(sessionOnlyNotice)
    expect(screen.queryByTestId('trade-log-undo-button')).toBeNull()
    expect(screen.queryByTestId('trade-log-undo-unavailable')).toBeNull()
    expect(setHoldings).not.toHaveBeenCalled()
    expect(setTradeLog).not.toHaveBeenCalled()
    expect(localStorage.getItem('pf-me-holdings-v2')).toBe(holdingsSnapshot)
    const storedLog = JSON.parse(localStorage.getItem(ME_TRADE_LOG_KEY) || '[]')
    expect(storedLog).toHaveLength(1)
    expect(storedLog[0].id).toBe(tradeLog[0].id)
    expect(storedLog[0].undoneAt).toBeFalsy()
  })

  it('Round 13 (m01): keeps undo button on temporary audit read failure, hides it permanently on unseen_batch_in_audit even after remount', async () => {
    const before = [{ code: '2330', name: '台積電', qty: 1000, cost: 900, price: 900 }]
    const applied = await applySessionBatchForTest({
      holdings: before,
      trades: [
        { code: '2330', name: '台積電', action: '買進', qty: 1000, price: 900, date: '2026/12/20' },
      ],
    })
    const { holdings: after, tradeLog, auditRecord } = applied
    const remoteOnlyAudit = {
      ts: '2026-12-20T01:40:00.000Z',
      portfolioId: 'me',
      action: 'trade.confirm',
      disclaimerAckedAt: '2026-12-20T01:00:00.000Z',
      before: { holdings: after, tradeLogCount: 1 },
      after: {
        holdings: after,
        tradeLogCount: 2,
        appendedTradeLogEntries: [
          {
            id: 'remote-audit-only-preview',
            date: '2026/12/20',
            time: '',
            action: '買進',
            code: '2317',
            name: '鴻海',
            qty: 1000,
            price: 180,
            loggedAt: '2026-12-20T01:40:00.000Z',
          },
        ],
      },
    }
    let auditMode = 'fail-503'
    vi.spyOn(globalThis, 'fetch').mockImplementation(async () => {
      if (auditMode === 'fail-503') return { ok: false, status: 503 }
      return { ok: true, json: async () => ({ entries: [remoteOnlyAudit, auditRecord] }) }
    })
    const props = {
      tradeLog,
      holdings: after,
      holdingsConfirmed: true,
      portfolioId: 'me',
      setHoldings: vi.fn(),
      setTradeLog: vi.fn(),
    }
    const { unmount } = render(<LogPanel {...props} />)

    fireEvent.click(screen.getByTestId('trade-log-undo-button'))
    expect(await screen.findByTestId('trade-log-undo-reason')).toHaveTextContent(
      '讀不到這批的紀錄，先不能復原，等一下再試'
    )
    expect(screen.getByTestId('trade-log-undo-button')).toBeInTheDocument()

    auditMode = 'unseen-audit'
    fireEvent.click(screen.getByTestId('trade-log-undo-button'))
    expect(await screen.findByTestId('trade-log-undo-reason')).toHaveTextContent(sessionOnlyNotice)
    expect(screen.queryByTestId('trade-log-undo-button')).toBeNull()
    expect(screen.queryByTestId('trade-log-undo-unavailable')).toBeNull()

    unmount()
    render(<LogPanel {...props} />)
    expect(screen.queryByTestId('trade-log-undo-button')).toBeNull()
    expect(screen.getByTestId('trade-log-undo-unavailable')).toHaveTextContent(sessionOnlyNotice)
  })

  it('m03: displays backfilled name from displayHoldings in preview while writing raw holdings name back', async () => {
    const before = [
      { code: '2330', name: '2330', qty: 1000, cost: 900, price: 950 },
      { code: '2317', name: '2317', qty: 1000, cost: 180, price: 185 },
    ]
    const applied = await applySessionBatchForTest({
      holdings: before,
      trades: [
        { code: '2330', name: '2330', action: '買進', qty: 1000, price: 1000, date: '2026/12/20' },
      ],
    })
    const { holdings: after, tradeLog, auditRecord } = applied
    const displayAfter = [
      { code: '2330', name: '台積電', qty: 2000, cost: 950, price: 1000 },
      { code: '2317', name: '鴻海', qty: 1000, cost: 180, price: 185 },
    ]
    localStorage.setItem(ME_TRADE_LOG_KEY, JSON.stringify(tradeLog))
    writeHoldingsSyncMeta('me', createCleanHoldingsSyncMeta('v1', after))
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (url) => {
      if (String(url).includes('/api/brain')) {
        return { ok: true, json: async () => ({ holdings: after, version: 'v1' }) }
      }
      if (String(url).includes('/api/portfolio-lists')) {
        return {
          ok: true,
          json: async () => ({
            ok: true,
            lists: { ...EMPTY_PORTFOLIO_LISTS, tradeLog },
          }),
        }
      }
      return { ok: true, json: async () => ({ entries: [auditRecord] }) }
    })
    registerPortfolioListsSyncTrigger(() =>
      syncMePortfolioListsOnce({ fetchImpl: globalThis.fetch })
    )
    const setHoldings = vi.fn()
    render(
      <LogPanel
        tradeLog={tradeLog}
        holdings={after}
        displayHoldings={displayAfter}
        holdingsConfirmed={true}
        portfolioId="me"
        setHoldings={setHoldings}
        setTradeLog={vi.fn()}
      />
    )
    fireEvent.click(screen.getByTestId('trade-log-undo-button'))
    await screen.findByTestId('trade-log-undo-confirm')
    expect(screen.getByTestId('trade-log-undo-changes')).toHaveTextContent('2330 台積電')
    fireEvent.click(screen.getByTestId('trade-log-undo-confirm-submit'))
    await waitFor(() => expect(setHoldings).toHaveBeenCalledTimes(1))
    expect(setHoldings.mock.calls[0][0].find((r) => r.code === '2317').name).toBe('2317')
  })

  it('m05: preview shows 已實現損益：— when owner lists are not yet synced', async () => {
    const before = [{ code: '2330', name: '台積電', qty: 1000, cost: 900, price: 950 }]
    const applied = await applySessionBatchForTest({
      holdings: before,
      trades: [
        {
          code: '2330',
          name: '台積電',
          action: '買進',
          qty: 1000,
          price: 1000,
          date: '2026/12/20',
        },
      ],
    })
    const { holdings: after, tradeLog, auditRecord } = applied
    setPortfolioListsSyncState({
      status: 'loading',
      portfolioId: 'me',
      lastSyncedAt: null,
    })
    vi.spyOn(globalThis, 'fetch').mockResolvedValue({
      ok: true,
      json: async () => ({ entries: [auditRecord] }),
    })
    render(
      <LogPanel
        tradeLog={tradeLog}
        holdings={after}
        holdingsConfirmed={true}
        portfolioId="me"
        setHoldings={vi.fn()}
        setTradeLog={vi.fn()}
      />
    )
    fireEvent.click(screen.getByTestId('trade-log-undo-button'))
    await screen.findByTestId('trade-log-undo-confirm')
    expect(screen.getByTestId('trade-log-undo-pnl')).toHaveTextContent('已實現損益：—')
  })

  it('m06: header kicker counts active trades only and undone rows never show possible-duplicate badge', async () => {
    const dupTemplate = {
      action: 'BUY',
      code: '2330',
      name: '台積電',
      qty: 1000,
      price: 950,
      date: '2026/12/20',
      time: '09:30',
      timeSource: 'explicit',
      realized: null,
    }
    const active1 = buildTradeLogEntry({
      ...dupTemplate,
      id: 'm06-a1',
      loggedAt: '2026-12-20T01:00:00.000Z',
    })
    const active2 = buildTradeLogEntry({
      ...dupTemplate,
      id: 'm06-a2',
      loggedAt: '2026-12-20T01:10:00.000Z',
    })
    const undoneRow = buildTradeLogEntry({
      ...dupTemplate,
      id: 'm06-u1',
      loggedAt: '2026-12-20T01:20:00.000Z',
      undoneAt: '2026-12-20T01:25:00.000Z',
    })
    const undoAudit = {
      ts: '2026-12-20T01:25:00.000Z',
      portfolioId: 'me',
      action: 'trade.undo',
      before: { holdings: [], tradeLogCount: 3 },
      after: { holdings: [], tradeLogCount: 3, targetBatchLoggedAt: '2026-12-20T01:20:00.000Z' },
    }
    vi.spyOn(globalThis, 'fetch').mockResolvedValue({
      ok: true,
      json: async () => ({
        entries: [undoAudit],
        summary: { portfolioId: 'me', count: 1, lastUpdatedAt: '2026-12-20T01:25:00.000Z' },
      }),
    })
    render(<LogPanel tradeLog={[active1, active2, undoneRow]} portfolioId="me" />)
    await screen.findByTestId('trade-log-list')
    expect(document.querySelector('.trade-log-kicker')).toHaveTextContent('2 筆')
    const dupBadges = screen.getAllByTestId('trade-log-possible-duplicate')
    expect(dupBadges).toHaveLength(2)
    for (const badge of dupBadges) {
      expect(badge.closest('[data-testid="trade-log-entry-button"]')).not.toHaveClass('is-undone')
    }
  })

  it('M01 (Round 3): blocks confirm when phone saved a new trade to host (audit dropped offline) and when device has no baseVersion', async () => {
    const before = [{ code: '2330', name: '台積電', qty: 1000, cost: 900, price: 900 }]
    const applied = await applySessionBatchForTest({
      holdings: before,
      trades: [
        { code: '2330', name: '台積電', action: '買進', qty: 1000, price: 900, date: '2026/12/20' },
      ],
    })
    const { holdings: after, tradeLog, auditRecord } = applied
    let hostVersion = 'v2'
    localStorage.setItem(ME_TRADE_LOG_KEY, JSON.stringify(tradeLog))
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (url) => {
      if (String(url).includes('/api/brain')) {
        return { ok: true, json: async () => ({ holdings: after, version: hostVersion }) }
      }
      if (String(url).includes('/api/portfolio-lists')) {
        return {
          ok: true,
          json: async () => ({
            ok: true,
            lists: { ...EMPTY_PORTFOLIO_LISTS, tradeLog },
          }),
        }
      }
      return { ok: true, json: async () => ({ entries: [auditRecord] }) }
    })
    registerPortfolioListsSyncTrigger(() =>
      syncMePortfolioListsOnce({ fetchImpl: globalThis.fetch })
    )

    writeHoldingsSyncMeta('me', createCleanHoldingsSyncMeta('v2', after))
    const setHoldings = vi.fn()
    const setTradeLog = vi.fn()
    render(
      <LogPanel
        tradeLog={tradeLog}
        holdings={after}
        holdingsConfirmed={true}
        portfolioId="me"
        setHoldings={setHoldings}
        setTradeLog={setTradeLog}
      />
    )
    fireEvent.click(screen.getByTestId('trade-log-undo-button'))
    await screen.findByTestId('trade-log-undo-confirm')

    // Phone saves a trade to host (version bumps v2 -> v3), phone audit POST dropped offline
    hostVersion = 'v3'
    fireEvent.click(screen.getByTestId('trade-log-undo-confirm-submit'))
    expect(await screen.findByTestId('trade-log-undo-reason')).toHaveTextContent(
      '持股版本還沒對上，等存檔完成後再試'
    )
    expect(setHoldings).not.toHaveBeenCalled()
    expect(setTradeLog).not.toHaveBeenCalled()

    // Never synced device (no baseVersion) must also be blocked on confirm
    writeHoldingsSyncMeta('me', { ...createCleanHoldingsSyncMeta('v2', after), baseVersion: null })
    fireEvent.click(screen.getByTestId('trade-log-undo-button'))
    await screen.findByTestId('trade-log-undo-confirm')
    fireEvent.click(screen.getByTestId('trade-log-undo-confirm-submit'))
    expect(await screen.findByTestId('trade-log-undo-reason')).toHaveTextContent(
      '持股還沒讀到，先不能復原'
    )
    expect(setHoldings).not.toHaveBeenCalled()
    expect(setTradeLog).not.toHaveBeenCalled()
  })

  it('M03 (Round 3): invalidates in-flight confirm across switch-away-and-back, resolve-while-away, aggregate-only toggle, unmount, and cancel while loading', async () => {
    const before = [{ code: '2330', name: '台積電', qty: 1000, cost: 900, price: 900 }]
    const applied = await applySessionBatchForTest({
      holdings: before,
      trades: [
        { code: '2330', name: '台積電', action: '買進', qty: 1000, price: 900, date: '2026/12/20' },
      ],
    })
    const { holdings: after, tradeLog, auditRecord } = applied
    const { act } = await import('@testing-library/react')

    const makeDeferredFetch = () => {
      const pendingConfirmAudits = []
      let deferConfirm = false
      const spy = vi.spyOn(globalThis, 'fetch').mockImplementation((url) => {
        const urlText = String(url)
        if (urlText.includes('/api/brain')) {
          return Promise.resolve({
            ok: true,
            json: async () => ({ holdings: after, version: 'v2' }),
          })
        }
        if (urlText.includes('/api/portfolio-lists')) {
          return Promise.resolve({
            ok: true,
            json: async () => ({
              ok: true,
              lists: { ...EMPTY_PORTFOLIO_LISTS, tradeLog },
            }),
          })
        }
        // m03 (Round 5): defer ONLY the confirm request (limit=240), never background limit=81.
        if (deferConfirm && urlText.includes('limit=240')) {
          return new Promise((resolve) => {
            pendingConfirmAudits.push({
              url: urlText,
              resolve: () => resolve({ ok: true, json: async () => ({ entries: [auditRecord] }) }),
            })
          })
        }
        return Promise.resolve({ ok: true, json: async () => ({ entries: [auditRecord] }) })
      })
      return {
        spy,
        setDefer: (val) => {
          deferConfirm = val
        },
        resolveLatest: async () => {
          const idx = pendingConfirmAudits.findIndex((item) => item.url.includes('limit=240'))
          expect(idx).toBeGreaterThanOrEqual(0)
          const [entry] = pendingConfirmAudits.splice(idx, 1)
          await act(async () => entry.resolve())
        },
      }
    }

    const setupPanel = (overrides = {}) => {
      localStorage.setItem(ME_TRADE_LOG_KEY, JSON.stringify(tradeLog))
      writeHoldingsSyncMeta('me', createCleanHoldingsSyncMeta('v2', after))
      registerPortfolioListsSyncTrigger(() =>
        syncMePortfolioListsOnce({ fetchImpl: globalThis.fetch })
      )
      const setHoldings = vi.fn()
      const setTradeLog = vi.fn()
      const props = {
        tradeLog,
        holdings: after,
        holdingsConfirmed: true,
        portfolioId: 'me',
        viewMode: 'retail',
        setHoldings,
        setTradeLog,
        ...overrides,
      }
      const view = render(<LogPanel {...props} />)
      return { view, props, setHoldings, setTradeLog }
    }

    // 1. Switch me -> other -> me BEFORE confirm resolves
    let ctl = makeDeferredFetch()
    let panel = setupPanel()
    fireEvent.click(screen.getByTestId('trade-log-undo-button'))
    await screen.findByTestId('trade-log-undo-confirm')
    ctl.setDefer(true)
    fireEvent.click(screen.getByTestId('trade-log-undo-confirm-submit'))
    panel.view.rerender(<LogPanel {...panel.props} portfolioId="other" />)
    panel.view.rerender(<LogPanel {...panel.props} portfolioId="me" />)
    await ctl.resolveLatest()
    expect(panel.setHoldings).not.toHaveBeenCalled()
    expect(panel.setTradeLog).not.toHaveBeenCalled()
    expect(screen.getByTestId('trade-log-undo-button')).not.toBeDisabled()
    expect(screen.getByTestId('trade-log-undo-button')).toHaveTextContent('復原這一批')
    expect(screen.queryByTestId('trade-log-undo-confirm')).not.toBeInTheDocument()
    cleanup()
    vi.restoreAllMocks()

    // 2. Switch me -> other, resolve WHILE on other, switch back to me -> not stuck loading
    ctl = makeDeferredFetch()
    panel = setupPanel()
    fireEvent.click(screen.getByTestId('trade-log-undo-button'))
    await screen.findByTestId('trade-log-undo-confirm')
    ctl.setDefer(true)
    fireEvent.click(screen.getByTestId('trade-log-undo-confirm-submit'))
    panel.view.rerender(<LogPanel {...panel.props} portfolioId="other" />)
    await ctl.resolveLatest()
    panel.view.rerender(<LogPanel {...panel.props} portfolioId="me" />)
    expect(panel.setHoldings).not.toHaveBeenCalled()
    expect(panel.setTradeLog).not.toHaveBeenCalled()
    expect(screen.getByTestId('trade-log-undo-button')).not.toBeDisabled()
    expect(screen.getByTestId('trade-log-undo-button')).toHaveTextContent('復原這一批')
    cleanup()
    vi.restoreAllMocks()

    // 3. Toggle to aggregate-only (insider-compressed) and back while confirm is in-flight
    ctl = makeDeferredFetch()
    panel = setupPanel()
    fireEvent.click(screen.getByTestId('trade-log-undo-button'))
    await screen.findByTestId('trade-log-undo-confirm')
    ctl.setDefer(true)
    fireEvent.click(screen.getByTestId('trade-log-undo-confirm-submit'))
    panel.view.rerender(<LogPanel {...panel.props} viewMode="insider-compressed" />)
    panel.view.rerender(<LogPanel {...panel.props} viewMode="retail" />)
    await ctl.resolveLatest()
    expect(panel.setHoldings).not.toHaveBeenCalled()
    expect(panel.setTradeLog).not.toHaveBeenCalled()
    expect(screen.getByTestId('trade-log-undo-button')).not.toBeDisabled()
    cleanup()
    vi.restoreAllMocks()

    // 4. Unmount while confirm is in-flight
    ctl = makeDeferredFetch()
    panel = setupPanel()
    fireEvent.click(screen.getByTestId('trade-log-undo-button'))
    await screen.findByTestId('trade-log-undo-confirm')
    ctl.setDefer(true)
    fireEvent.click(screen.getByTestId('trade-log-undo-confirm-submit'))
    panel.view.unmount()
    await ctl.resolveLatest()
    expect(panel.setHoldings).not.toHaveBeenCalled()
    expect(panel.setTradeLog).not.toHaveBeenCalled()
    vi.restoreAllMocks()

    // 5. Cancel stays clickable while loading and invalidates the in-flight confirm
    ctl = makeDeferredFetch()
    panel = setupPanel()
    fireEvent.click(screen.getByTestId('trade-log-undo-button'))
    await screen.findByTestId('trade-log-undo-confirm')
    ctl.setDefer(true)
    fireEvent.click(screen.getByTestId('trade-log-undo-confirm-submit'))
    const cancelBtn = screen.getByTestId('trade-log-undo-confirm-cancel')
    expect(cancelBtn).not.toBeDisabled()
    fireEvent.click(cancelBtn)
    expect(screen.queryByTestId('trade-log-undo-confirm')).not.toBeInTheDocument()
    await ctl.resolveLatest()
    expect(panel.setHoldings).not.toHaveBeenCalled()
    expect(panel.setTradeLog).not.toHaveBeenCalled()
  })

  it('m05 (Round 3): recomputes preview realized PnL live when lists sync status changes after opening preview', async () => {
    const before = [{ code: '2330', name: '台積電', qty: 1000, cost: 900, price: 950 }]
    const applied = await applySessionBatchForTest({
      holdings: before,
      trades: [
        {
          code: '2330',
          name: '台積電',
          action: '買進',
          qty: 1000,
          price: 1000,
          date: '2026/12/20',
        },
      ],
    })
    const { holdings: after, tradeLog, auditRecord } = applied
    setPortfolioListsSyncState({
      status: 'synced',
      portfolioId: 'me',
      hasLoadedOnce: true,
      lastSyncedAt: Date.now(),
      pendingCount: 0,
    })
    vi.spyOn(globalThis, 'fetch').mockResolvedValue({
      ok: true,
      json: async () => ({ entries: [auditRecord] }),
    })
    const { act } = await import('@testing-library/react')
    render(
      <LogPanel
        tradeLog={tradeLog}
        holdings={after}
        holdingsConfirmed={true}
        portfolioId="me"
        setHoldings={vi.fn()}
        setTradeLog={vi.fn()}
      />
    )
    fireEvent.click(screen.getByTestId('trade-log-undo-button'))
    await screen.findByTestId('trade-log-undo-confirm')
    expect(screen.getByTestId('trade-log-undo-pnl')).toHaveTextContent('已實現損益：$0 → $0')

    act(() => {
      setPortfolioListsSyncState({
        status: 'synced',
        portfolioId: 'me',
        hasLoadedOnce: true,
        lastSyncedAt: Date.now(),
        pendingCount: 1,
      })
    })
    expect(screen.getByTestId('trade-log-undo-pnl')).toHaveTextContent('已實現損益：—')

    act(() => {
      setPortfolioListsSyncState({
        status: 'synced',
        portfolioId: 'me',
        hasLoadedOnce: true,
        lastSyncedAt: Date.now(),
        pendingCount: 0,
      })
    })
    expect(screen.getByTestId('trade-log-undo-pnl')).toHaveTextContent('已實現損益：$0 → $0')
  })

  it('m06 (Round 4): header kicker keeps general audit-event rows and excludes only undone trades and trade.undo events', async () => {
    const trade1 = buildTradeLogEntry({
      id: 'm06-r3-1',
      action: 'BUY',
      code: '2330',
      name: '台積電',
      qty: 1000,
      price: 950,
      date: '2026/12/20',
      realized: null,
      loggedAt: '2026-12-20T01:00:00.000Z',
    })
    const trade2 = buildTradeLogEntry({
      id: 'm06-r3-2',
      action: 'BUY',
      code: '2317',
      name: '鴻海',
      qty: 1000,
      price: 180,
      date: '2026/12/21',
      realized: null,
      loggedAt: '2026-12-21T01:00:00.000Z',
    })
    const undoneTrade = buildTradeLogEntry({
      id: 'm06-r4-undone',
      action: 'BUY',
      code: '2454',
      name: '聯發科',
      qty: 1000,
      price: 1200,
      date: '2026/12/19',
      realized: null,
      loggedAt: '2026-12-19T01:00:00.000Z',
      undoneAt: '2026-12-19T02:00:00.000Z',
    })
    const reconcileEvent = buildAuditEntry(undefined, {
      ts: '2026-12-22T01:00:00.000Z',
      action: 'portfolio.reconcile',
      after: { holdings: [], tradeLogCount: 3, targetPriceUpdates: [] },
    })
    const undoEvent = buildAuditEntry(undefined, {
      ts: '2026-12-19T02:00:00.000Z',
      action: 'trade.undo',
      after: { holdings: [], tradeLogCount: 3, targetBatchLoggedAt: '2026-12-19T01:00:00.000Z' },
    })
    vi.spyOn(globalThis, 'fetch').mockResolvedValue({
      ok: true,
      json: async () => ({
        entries: [reconcileEvent, undoEvent],
        summary: { portfolioId: 'me', count: 2, lastUpdatedAt: '2026-12-22T01:00:00.000Z' },
      }),
    })
    render(<LogPanel tradeLog={[trade1, trade2, undoneTrade]} portfolioId="me" />)
    await screen.findByTestId('trade-log-list')
    expect(document.querySelector('.trade-log-kicker')).toHaveTextContent('3 筆')
    expect(document.querySelector('.trade-log-kicker')).not.toHaveTextContent('5 筆')
  })

  it('Round 4: locks Cancel once persistTradeUndo starts writing (while awaiting audit POST) and shows notice once POST resolves', async () => {
    const before = [{ code: '2330', name: '台積電', qty: 1000, cost: 900, price: 950 }]
    const applied = await applySessionBatchForTest({
      holdings: before,
      trades: [
        {
          code: '2330',
          name: '台積電',
          action: '買進',
          qty: 1000,
          price: 1000,
          date: '2026/12/20',
        },
      ],
    })
    const { holdings: after, tradeLog, auditRecord } = applied
    let resolveAuditPost = null
    const auditPostPending = new Promise((resolve) => {
      resolveAuditPost = () =>
        resolve({ ok: true, status: 200, json: async () => ({ saved: true }) })
    })
    localStorage.setItem(ME_TRADE_LOG_KEY, JSON.stringify(tradeLog))
    writeHoldingsSyncMeta('me', createCleanHoldingsSyncMeta('v1', after))
    vi.spyOn(globalThis, 'fetch').mockImplementation((url, init) => {
      if (String(url).includes('/api/brain')) {
        return Promise.resolve({ ok: true, json: async () => ({ holdings: after, version: 'v1' }) })
      }
      if (String(url).includes('/api/portfolio-lists')) {
        return Promise.resolve({
          ok: true,
          json: async () => ({
            ok: true,
            lists: { ...EMPTY_PORTFOLIO_LISTS, tradeLog },
          }),
        })
      }
      if (String(url).includes('/api/trade-audit') && init?.method === 'POST') {
        return auditPostPending
      }
      return Promise.resolve({ ok: true, json: async () => ({ entries: [auditRecord] }) })
    })
    registerPortfolioListsSyncTrigger(() =>
      syncMePortfolioListsOnce({ fetchImpl: globalThis.fetch })
    )
    const { act } = await import('@testing-library/react')
    const { useState } = await import('react')
    const setHoldings = vi.fn()
    const setTradeLog = vi.fn()
    function StatefulLogPanel() {
      const [holdingsState, setHoldingsState] = useState(after)
      const [tradeLogState, setTradeLogState] = useState(tradeLog)
      return (
        <LogPanel
          tradeLog={tradeLogState}
          holdings={holdingsState}
          holdingsConfirmed={true}
          portfolioId="me"
          setHoldings={(next) => {
            setHoldings(next)
            setHoldingsState(next)
          }}
          setTradeLog={(next) => {
            setTradeLog(next)
            setTradeLogState(next)
          }}
        />
      )
    }
    render(<StatefulLogPanel />)
    fireEvent.click(screen.getByTestId('trade-log-undo-button'))
    await screen.findByTestId('trade-log-undo-confirm')
    fireEvent.click(screen.getByTestId('trade-log-undo-confirm-submit'))

    await waitFor(() => {
      expect(setHoldings).toHaveBeenCalledTimes(1)
      expect(screen.getByTestId('trade-log-undo-confirm-cancel')).toBeDisabled()
      // m04 (Round 5): once committing starts, swap preview rows/PnL for waiting message.
      expect(screen.getByTestId('trade-log-undo-committing')).toHaveTextContent(
        '已寫入，正在等稽核紀錄確認'
      )
      expect(screen.queryByTestId('trade-log-undo-changes')).not.toBeInTheDocument()
      expect(screen.queryByTestId('trade-log-undo-pnl')).not.toBeInTheDocument()
    })
    fireEvent.click(screen.getByTestId('trade-log-undo-confirm-cancel'))
    expect(screen.getByTestId('trade-log-undo-confirm')).toBeInTheDocument()

    await act(async () => resolveAuditPost())
    expect(await screen.findByTestId('trade-log-undo-notice')).toHaveTextContent(
      '已復原這 1 筆成交。'
    )
    expect(screen.queryByTestId('trade-log-undo-button')).not.toBeInTheDocument()
    expect(screen.queryByTestId('trade-log-undo-unavailable')).not.toBeInTheDocument()
  })

  it('M01 (Round 5): blocks confirm when phone sold out and rebought same qty/cost (host version unchanged, audit dropped offline, host lists has 3 trades) and when lists sync fails', async () => {
    const before = [{ code: '2330', name: '台積電', qty: 1000, cost: 800, price: 1000 }]
    const applied = await applySessionBatchForTest({
      holdings: before,
      trades: [
        {
          code: '2330',
          name: '台積電',
          action: '買進',
          qty: 1000,
          price: 1000,
          date: '2026/12/20',
        },
      ],
    })
    const { holdings: after, tradeLog, auditRecord: desktopAudit } = applied
    const desktopBuy = tradeLog[0]
    const phoneSell = buildTradeLogEntry({
      id: 'm01-r5-sell2',
      action: 'SELL',
      code: '2330',
      name: '台積電',
      qty: 2000,
      price: 910,
      date: '2026/12/20',
      realized: 20000,
      loggedAt: '2026-12-20T01:40:00.000Z',
    })
    const phoneRebuy = buildTradeLogEntry({
      id: 'm01-r5-rebuy3',
      action: 'BUY',
      code: '2330',
      name: '台積電',
      qty: 2000,
      price: 900,
      date: '2026/12/20',
      realized: null,
      loggedAt: '2026-12-20T01:40:00.000Z',
    })
    let failListsSync = false
    const hostLists = {
      ...EMPTY_PORTFOLIO_LISTS,
      tradeLog: [phoneRebuy, phoneSell, desktopBuy],
    }
    localStorage.setItem(ME_TRADE_LOG_KEY, JSON.stringify([desktopBuy]))
    writeHoldingsSyncMeta('me', createCleanHoldingsSyncMeta('v2', after))
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (url) => {
      const urlText = String(url)
      if (urlText.includes('/api/brain')) {
        return { ok: true, json: async () => ({ holdings: after, version: 'v2' }) }
      }
      if (urlText.includes('/api/portfolio-lists')) {
        if (failListsSync) return { ok: false, status: 503 }
        return { ok: true, json: async () => ({ ok: true, lists: hostLists }) }
      }
      return { ok: true, json: async () => ({ entries: [desktopAudit] }) }
    })
    registerPortfolioListsSyncTrigger(() =>
      syncMePortfolioListsOnce({ fetchImpl: globalThis.fetch })
    )

    const setHoldings = vi.fn()
    const setTradeLog = vi.fn()
    render(
      <LogPanel
        tradeLog={[desktopBuy]}
        holdings={after}
        holdingsConfirmed={true}
        portfolioId="me"
        setHoldings={setHoldings}
        setTradeLog={setTradeLog}
      />
    )
    fireEvent.click(screen.getByTestId('trade-log-undo-button'))
    await screen.findByTestId('trade-log-undo-confirm')

    // Scenario A: lists sync returns 3 trades while holdings version stays v2 and audit misses phone batch
    fireEvent.click(screen.getByTestId('trade-log-undo-confirm-submit'))
    expect(await screen.findByTestId('trade-log-undo-reason')).toHaveTextContent(sessionOnlyNotice)
    expect(setHoldings).not.toHaveBeenCalled()
    expect(setTradeLog).not.toHaveBeenCalled()

    // Scenario B: lists sync fails on confirm -> blocked with read error
    failListsSync = true
    localStorage.setItem(ME_TRADE_LOG_KEY, JSON.stringify([desktopBuy]))
    fireEvent.click(screen.getByTestId('trade-log-undo-button'))
    await screen.findByTestId('trade-log-undo-confirm')
    fireEvent.click(screen.getByTestId('trade-log-undo-confirm-submit'))
    expect(await screen.findByTestId('trade-log-undo-reason')).toHaveTextContent(
      '讀不到這批的紀錄，先不能復原，等一下再試'
    )
    expect(setHoldings).not.toHaveBeenCalled()
    expect(setTradeLog).not.toHaveBeenCalled()
  })
})
