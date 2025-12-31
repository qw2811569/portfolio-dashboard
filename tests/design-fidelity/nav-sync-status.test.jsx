// @vitest-environment jsdom
// Authority: docs/design-handoff/2026-06-09設計交接檔/project/v2/NAV-HEADER-DESIGN-LOCK.md · 契約 10
import { createElement as h, useState } from 'react'
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import Header from '../../src/components/Header.jsx'
import { useMarketData } from '../../src/hooks/useMarketData.js'
import { useAppRuntimeHeaderProps } from '../../src/hooks/useAppRuntimeHeaderProps.js'
import {
  createPriceAttempt,
  reconcilePriceEnvelope,
  selectCompletePrices,
} from '../../src/lib/priceEnvelope.js'
import { buildOfficialPriceRows } from '../../src/lib/officialCloseOverlay.js'
import { PRICE_ENVELOPE_STORAGE_KEY } from '../../src/lib/priceEnvelopeStorage.js'
import { MARKET_PRICE_CACHE_KEY, MARKET_PRICE_SYNC_KEY } from '../../src/constants.js'
import { MARKET_SYNC_BUDGET_KEY } from '../../src/lib/marketSyncBudget.js'
import { officialFixture, response } from '../fixtures/price-envelope.js'
import * as fallback from '../../src/lib/marketQuoteFallback.js'

// Synthetic dates/prices, real storage IO, producer, calendar, envelope, composer and Header.
// API subcases explicitly use the producer; Header cases click the actual action.
const CODES = ['2317', '2330']
const HOLDINGS = CODES.map((code) => ({ code, name: code, qty: 1, cost: 90, price: 100 }))
let current, notices, dialogs, confirm, mobile, output, stored, blockedPing, loadingIdentity
function packet(day = '2026-10-08', codes = CODES, at = '2026-10-11T10:00:00+08:00') {
  const prices = Object.fromEntries(codes.map((code) => [code, 100]))
  const identity = { requestId: `old-${day}`, generation: `old-${day}` }
  const attempt = createPriceAttempt({
    ...identity,
    requestedCodes: codes,
    rows: buildOfficialPriceRows(officialFixture(prices, day), codes),
    settledAt: at,
  })
  return reconcilePriceEnvelope(null, attempt, identity)
}
function seed({
  day = '2026-10-08',
  at = '2026-10-11T10:00:00+08:00',
  scope = CODES,
  stamp = day,
  status = 'success',
  complete = true,
  legacy = true,
  failedAt,
} = {}) {
  if (legacy)
    localStorage.setItem(
      MARKET_PRICE_CACHE_KEY,
      JSON.stringify({
        marketDate: day,
        syncedAt: at,
        prices: Object.fromEntries(CODES.map((code) => [code, { price: 100, yesterday: 99 }])),
      })
    )
  localStorage.setItem(
    MARKET_PRICE_SYNC_KEY,
    JSON.stringify({ marketDate: stamp, syncedAt: failedAt || at, status })
  )
  if (complete) {
    const record = packet(day, scope, at)
    if (failedAt) {
      const failed = createPriceAttempt({
        requestId: 'failed',
        generation: 'failed',
        requestedCodes: scope,
        rows: {},
        settledAt: failedAt,
      })
      Object.assign(record, {
        generation: failed.generation,
        latestAttempt: failed,
        lastVerifiedCandidate: null,
      })
    }
    localStorage.setItem(PRICE_ENVELOPE_STORAGE_KEY, JSON.stringify(record))
  }
}
function budget(at = '14:30', start = '14:20', last = '14:29') {
  localStorage.setItem(
    MARKET_SYNC_BUDGET_KEY,
    JSON.stringify({
      windowStartedAt: `2026-10-12T${start}:00+08:00`,
      lastAttemptAt: `2026-10-12T${last}:00+08:00`,
      attempts: 4,
    })
  )
}
function clock(value) {
  vi.setSystemTime(new Date(value))
}
function Harness() {
  const [saved, setSaved] = useState('')
  current = useMarketData({
    holdings: HOLDINGS,
    portfoliosRef: { current: [{ id: 'me' }] },
    activePortfolioIdRef: { current: 'me' },
    viewModeRef: { current: 'portfolio' },
    notifySaved: (...args) => {
      notices.push(args)
      setSaved(args[0])
    },
    requestConfirmation: async (dialog) => {
      dialogs.push(dialog)
      return confirm
    },
  })
  if (current.priceRead.status === 'loading')
    loadingIdentity = {
      requestId: current.priceRead.requestId,
      generation: current.priceRead.generation,
    }
  const props = useAppRuntimeHeaderProps({
    theme: {},
    sync: { ...current, saved },
    pnl: {},
    portfolio: { activePortfolioId: 'me', ready: true, portfolioSummaries: [] },
    overview: {},
    notes: { portfolioNotes: {} },
    tabs: { tab: 'holdings' },
    dialogs: {},
    constants: { PORTFOLIO_VIEW_MODE: 'portfolio', OVERVIEW_VIEW_MODE: 'overview' },
  })
  return h(Header, props)
}
function mount() {
  const view = render(h(Harness))
  expect(screen.getByTestId('header-root')).toBeInTheDocument()
  if (mobile) fireEvent.click(screen.getByTestId('header-mobile-overflow-toggle'))
  return view
}
function assertStatus(expected, saved = null, loading = false) {
  const live = screen.getByTestId('header-price-sync-status')
  for (const id of ['header-price-sync-status', 'header-saved-status']) {
    expect(screen.getByTestId(id)).toHaveAttribute('role', 'status')
    expect(screen.getByTestId(id)).toHaveAttribute('aria-live', 'polite')
  }
  expect(live.textContent).toBe(loading ? '同步中…' : expected)
  if (mobile) {
    expect(screen.getByTestId('header-price-sync-meta')).toBeVisible()
    expect(screen.getByTestId('header-price-sync-meta').textContent).toBe(expected)
  } else expect(screen.queryByTestId('header-price-sync-meta')).not.toBeInTheDocument()
  if (saved !== null) {
    expect(screen.getByTestId('header-saved-status').textContent).toBe(saved)
    if (mobile) {
      const visible = screen
        .getAllByText(saved)
        .filter((node) => node.getAttribute('aria-hidden') === 'true')
      expect(visible).toHaveLength(1)
      expect(visible[0]).toBeVisible()
    }
    expect(notices.at(-1)?.[0]).toBe(saved)
  }
}
async function click() {
  loadingIdentity = null
  await act(async () => {
    fireEvent.click(screen.getByRole('button', { name: '同步收盤價' }))
  })
}
async function api(options) {
  loadingIdentity = null
  await act(async () => {
    await current.syncPostClosePrices(options)
  })
}
function identity(status, codes = CODES, requireLoading = false) {
  if (requireLoading)
    expect(loadingIdentity).toEqual({
      requestId: expect.any(String),
      generation: expect.any(String),
    })
  const read = current.priceRead
  expect(read).toMatchObject({ status, requestedCodes: codes, settledAt: new Date().toISOString() })
  if (loadingIdentity)
    expect({ requestId: read.requestId, generation: read.generation }).toEqual(loadingIdentity)
  expect(read.requestId).toEqual(expect.any(String))
  expect(read.generation).toEqual(expect.any(String))
  expect(read.rows).toBeDefined()
  if (stored.has(PRICE_ENVELOPE_STORAGE_KEY)) {
    const durable = JSON.parse(stored.get(PRICE_ENVELOPE_STORAGE_KEY))
    if (durable.latestAttempt.requestId === read.requestId)
      expect(durable.latestAttempt).toEqual(read)
  }
}
function deferred() {
  let resolve, reject
  const promise = new Promise((a, b) => {
    resolve = a
    reject = b
  })
  return { promise, resolve, reject }
}
beforeEach(() => {
  vi.useFakeTimers()
  clock('2026-10-12T14:00:00+08:00')
  notices = []
  dialogs = []
  confirm = true
  mobile = true
  output = { prices: { 2330: 110, 2317: 120 }, day: '2026-10-08' }
  stored = new Map()
  blockedPing = null
  loadingIdentity = null
  vi.stubGlobal('localStorage', {
    getItem: vi.fn((key) => stored.get(key) ?? null),
    setItem: vi.fn((key, val) => stored.set(key, val)),
    removeItem: (key) => stored.delete(key),
  })
  Object.defineProperty(window, 'matchMedia', {
    configurable: true,
    value: vi.fn((query) => ({
      matches: mobile,
      media: query,
      addEventListener() {},
      removeEventListener() {},
      addListener() {},
      removeListener() {},
    })),
  })
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url) => {
      if (String(url).includes('/api/twse')) {
        if (blockedPing) await blockedPing.promise
        return response({
          msgArray: [],
          serverToday: new Intl.DateTimeFormat('en-CA', {
            timeZone: 'Asia/Taipei',
            year: 'numeric',
            month: '2-digit',
            day: '2-digit',
          }).format(new Date()),
        })
      }
      if (String(url).includes('/api/close-price'))
        return response(
          output.mixed || output.intraday
            ? { status: 'unavailable', prices: {} }
            : officialFixture(output.prices, output.day)
        )
      return response({ data: [] })
    })
  )
  vi.spyOn(fallback, 'fetchMarketQuotesWithDegradedFallback').mockImplementation(async (codes) => {
    const rows = buildOfficialPriceRows(officialFixture(output.prices, output.day), codes)
    if (output.mixed)
      rows['2317'] = buildOfficialPriceRows(officialFixture({ 2317: 120 }, '2026-10-08'), ['2317'])[
        '2317'
      ]
    if (output.intraday) for (const row of Object.values(rows)) row.priceKind = 'intraday'
    return {
      quotes: Object.fromEntries(
        Object.entries(output.prices).map(([code, price]) => [code, { price, yesterday: 99 }])
      ),
      failedCodes: codes.filter((code) => !output.prices[code]),
      marketDate: output.day,
      serverToday: output.day,
      priceRows: rows,
    }
  })
})
afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  vi.useRealTimers()
})

describe('NAV-HEADER contract 10 · 18 main rows, synthetic 2026 dates', () => {
  it.each([
    [
      '1',
      '2026-10-11T10:00:00+08:00',
      null,
      { prices: { 2330: 110, 2317: 120 }, day: '2026-10-08' },
      '已同步 10/11 10:00 · 收盤價截至 10/8',
      '✅ 收盤價已同步（2 檔）',
      'success',
    ],
    [
      '3',
      '2026-10-12T14:00:00+08:00',
      {},
      { prices: { 2330: 110, 2317: 120 }, day: '2026-10-08' },
      '已同步 10/12 14:00 · 收盤價截至 10/8 · 停在前一交易日',
      '✅ 收盤價已同步（2 檔）',
      'success',
    ],
    [
      '4a',
      '2026-10-09T14:00:00+08:00',
      { day: '2026-10-07', at: '2026-10-07T14:00:00+08:00' },
      { prices: { 2330: 110, 2317: 120 }, day: '2026-10-08' },
      '已同步 10/9 14:00 · 收盤價截至 10/8',
      '✅ 收盤價已同步（2 檔）',
      'success',
    ],
    [
      '5',
      '2026-10-13T14:00:00+08:00',
      {},
      { prices: {}, day: '2026-10-13' },
      '同步失敗 10/13 14:00 · 收盤價截至 10/8 · 資料停在 2 個交易日前',
      '⚠️ 收盤價同步失敗',
      'failed',
    ],
    [
      '6',
      '2026-10-12T14:00:00+08:00',
      {},
      { prices: { 2330: 110 }, day: '2026-10-12' },
      '部分成功 10/12 14:00 · 收盤價截至 10/8 · 停在前一交易日 · 部分價格較新',
      '⚠️ 收盤價部分同步（1/2 檔）',
      'partial',
    ],
    [
      '7a',
      '2026-10-12T14:00:00+08:00',
      {},
      { prices: { 2330: 110, 2317: 120 }, day: '2026-10-12', mixed: true },
      '已同步 10/12 14:00 · 收盤價截至 10/8 · 停在前一交易日 · 部分價格較新',
      '⚠️ 已取得 2 檔價格，但還不是同一天的完整收盤價',
      'success',
    ],
    [
      '7b',
      '2026-10-12T14:00:00+08:00',
      {},
      { prices: { 2330: 110, 2317: 120 }, day: '2026-10-12', intraday: true },
      '已同步 10/12 14:00 · 收盤價截至 10/8 · 停在前一交易日 · 部分價格較新',
      '⚠️ 已取得 2 檔價格，但還不是同一天的完整收盤價',
      'success',
    ],
    [
      '8a',
      '2026-10-12T14:00:00+08:00',
      null,
      { prices: {}, day: '2026-10-12' },
      '同步失敗 10/12 14:00 · 尚無收盤價資料',
      '⚠️ 收盤價同步失敗',
      'failed',
    ],
    [
      '8b',
      '2026-10-12T14:00:00+08:00',
      { complete: false },
      { prices: {}, day: '2026-10-12' },
      '同步失敗 10/12 14:00 · 收盤價日期尚未確認',
      '⚠️ 收盤價同步失敗',
      'failed',
    ],
  ])('row %s · Header click', async (id, time, initial, next, status, message, outcome) => {
    clock(time)
    if (initial) seed(initial)
    output = next
    mount()
    await click()
    assertStatus(status, message)
    expect(fallback.fetchMarketQuotesWithDegradedFallback).toHaveBeenCalledTimes(1)
    identity(outcome)
    if (id === '6') expect(current.marketPriceSync.marketDate.replaceAll('-', '')).toBe('20261012')
  })
  it('row 2 · load ping, forced read, loading snapshot and new settled date', async () => {
    clock('2026-10-12T10:00:00+08:00')
    seed()
    mount()
    await api({ silent: true, force: false })
    assertStatus('已同步 10/11 10:00 · 收盤價截至 10/8')
    expect(fallback.fetchMarketQuotesWithDegradedFallback).not.toHaveBeenCalled()
    expect(notices).toHaveLength(0)
    const hold = deferred(),
      actual = fallback.fetchMarketQuotesWithDegradedFallback.getMockImplementation()
    fallback.fetchMarketQuotesWithDegradedFallback.mockImplementation(async (...args) => {
      await hold.promise
      return actual(...args)
    })
    act(() => {
      fireEvent.click(screen.getByRole('button', { name: '同步收盤價' }))
    })
    assertStatus('已同步 10/11 10:00 · 收盤價截至 10/8', null, true)
    await act(async () => {
      hold.resolve()
      await Promise.resolve()
    })
    assertStatus('已同步 10/12 10:00 · 收盤價截至 10/8', '✅ 收盤價已同步（2 檔）')
    expect(JSON.parse(stored.get(MARKET_SYNC_BUDGET_KEY)).attempts).toBe(1)
    identity('success', CODES, true)
  })
  it('row 4b · silent weekday holiday only pings', async () => {
    clock('2026-10-09T14:00:00+08:00')
    seed({ day: '2026-10-07', at: '2026-10-07T14:00:00+08:00' })
    mount()
    await api({ silent: true, force: false })
    assertStatus('已同步 10/7 14:00 · 收盤價截至 10/7 · 停在前一交易日')
    expect(notices).toHaveLength(0)
    expect(fallback.fetchMarketQuotesWithDegradedFallback).not.toHaveBeenCalled()
  })
  it.each([
    ['9', false],
    ['10a', true],
  ])('row %s · confirm current complete packet', async (id, accepted) => {
    clock('2026-10-12T14:30:00+08:00')
    seed({ day: '2026-10-12', at: '2026-10-12T14:00:00+08:00' })
    confirm = accepted
    output.day = '2026-10-12'
    mount()
    await click()
    expect(dialogs[0]).toMatchObject({
      title: '收盤價已同步',
      message:
        '收盤價已同步（截至 10/12）。\n\n確認後會強制重新抓取最新收盤價；取消則繼續使用既有快取。',
    })
    assertStatus(
      accepted ? '已同步 10/12 14:30 · 收盤價截至 10/12' : '已同步 10/12 14:00 · 收盤價截至 10/12',
      accepted ? '✅ 收盤價已同步（2 檔）' : '✅ 使用既有收盤價快取'
    )
    expect(fallback.fetchMarketQuotesWithDegradedFallback).toHaveBeenCalledTimes(accepted ? 1 : 0)
    if (accepted) identity('success')
  })
  it('row 10b · old packet date in confirmation; forced attempt 5 bypasses silent backoff', async () => {
    clock('2026-10-12T14:30:00+08:00')
    seed({ stamp: '2026-10-12', status: 'failed', failedAt: '2026-10-12T14:29:00+08:00' })
    budget()
    output = { prices: {}, day: '2026-10-12' }
    mount()
    await click()
    expect(dialogs[0].title).toBe('收盤價已同步')
    expect(dialogs[0].message.split('\n')[0]).toBe('收盤價已同步（截至 10/8）。')
    assertStatus('同步失敗 10/12 14:30 · 收盤價截至 10/8 · 停在前一交易日', '⚠️ 收盤價同步失敗')
    expect(JSON.parse(stored.get(MARKET_SYNC_BUDGET_KEY)).attempts).toBe(5)
    identity('failed')
  })
  it.each(['success', 'partial', 'failed', 'reject'])(
    'row 11a · silent read joined by Header + manual subscriber (%s)',
    async (kind) => {
      seed()
      output = {
        prices:
          kind === 'success' ? { 2330: 110, 2317: 120 } : kind === 'partial' ? { 2330: 110 } : {},
        day: '2026-10-12',
      }
      mount()
      const hold = deferred(),
        actual = fallback.fetchMarketQuotesWithDegradedFallback.getMockImplementation()
      fallback.fetchMarketQuotesWithDegradedFallback.mockImplementation(async (...args) => {
        await hold.promise
        return actual(...args)
      })
      let silent, other
      act(() => {
        silent = current.syncPostClosePrices({ silent: true })
        silent.catch(() => {})
        fireEvent.click(screen.getByRole('button', { name: '同步收盤價' }))
        other = current.syncPostClosePrices({ silent: false })
        other.catch(() => {})
      })
      assertStatus('已同步 10/11 10:00 · 收盤價截至 10/8 · 停在前一交易日', null, true)
      await act(async () => {
        kind === 'reject' ? hold.reject(new Error('synthetic read rejection')) : hold.resolve()
        await Promise.allSettled([silent, other])
      })
      const label =
        kind === 'success'
          ? '已同步 10/12 14:00 · 收盤價截至 10/12'
          : kind === 'partial'
            ? '部分成功 10/12 14:00 · 收盤價截至 10/8 · 停在前一交易日 · 部分價格較新'
            : '同步失敗 10/12 14:00 · 收盤價截至 10/8 · 停在前一交易日'
      const message =
        kind === 'success'
          ? '✅ 收盤價已同步（2 檔）'
          : kind === 'partial'
            ? '⚠️ 收盤價部分同步（1/2 檔）'
            : kind === 'reject'
              ? '❌ 收盤價同步失敗，請稍後再試'
              : '⚠️ 收盤價同步失敗'
      assertStatus(label, message)
      expect(notices.map((x) => x[0])).toEqual([message, message])
      expect(fallback.fetchMarketQuotesWithDegradedFallback).toHaveBeenCalledTimes(1)
      identity(kind === 'reject' ? 'failed' : kind, CODES, true)
    }
  )
  it('row 11b · forced Header waits for real ping then starts exactly one price read', async () => {
    clock('2026-10-12T10:00:00+08:00')
    seed()
    mount()
    blockedPing = deferred()
    let silent
    act(() => {
      silent = current.syncPostClosePrices({ silent: true, force: false })
    })
    const before = current.priceRead
    expect(stored.has(MARKET_SYNC_BUDGET_KEY)).toBe(false)
    act(() => {
      fireEvent.click(screen.getByRole('button', { name: '同步收盤價' }))
    })
    assertStatus('已同步 10/11 10:00 · 收盤價截至 10/8')
    expect(current.priceRead).toBe(before)
    const hold = deferred(),
      actual = fallback.fetchMarketQuotesWithDegradedFallback.getMockImplementation()
    fallback.fetchMarketQuotesWithDegradedFallback.mockImplementation(async (...args) => {
      await hold.promise
      return actual(...args)
    })
    await act(async () => {
      blockedPing.resolve()
      await silent
    })
    assertStatus('已同步 10/11 10:00 · 收盤價截至 10/8', null, true)
    await act(async () => {
      hold.resolve()
    })
    assertStatus('已同步 10/12 10:00 · 收盤價截至 10/8', '✅ 收盤價已同步（2 檔）')
    expect(JSON.parse(stored.get(MARKET_SYNC_BUDGET_KEY)).attempts).toBe(1)
    expect(fallback.fetchMarketQuotesWithDegradedFallback).toHaveBeenCalledTimes(1)
    identity('success', CODES, true)
  })
  it.each([
    ['same', CODES, '收盤價截至 10/12'],
    ['different', ['2330'], '收盤價日期尚未確認'],
  ])('row 12 · write failure %s scope then reload', async (kind, scope, date) => {
    clock('2026-10-12T14:30:00+08:00')
    seed({ day: '2026-10-12', at: '2026-10-12T14:00:00+08:00', scope })
    output = { prices: {}, day: '2026-10-12' }
    const view = mount()
    const old = stored.get(PRICE_ENVELOPE_STORAGE_KEY),
      write = localStorage.setItem.getMockImplementation()
    localStorage.setItem.mockImplementation((key, val) => {
      if (key === PRICE_ENVELOPE_STORAGE_KEY) throw new Error('synthetic quota')
      write(key, val)
    })
    await click()
    expect(dialogs[0].title).toBe('收盤價已同步')
    expect(dialogs[0].message.split('\n')[0]).toBe('收盤價已同步（截至 10/12）。')
    assertStatus(`同步失敗 10/12 14:30 · ${date}`, '⚠️ 收盤價同步失敗')
    identity('failed')
    expect(stored.get(PRICE_ENVELOPE_STORAGE_KEY)).toBe(old)
    if (kind === 'different') expect(selectCompletePrices(current.priceEvidence, CODES)).toBeNull()
    view.unmount()
    mount()
    assertStatus('已同步 10/12 14:00 · 收盤價截至 10/12')
    expect(notices).toHaveLength(1)
    if (kind === 'different') expect(selectCompletePrices(current.priceEvidence, CODES)).toBeNull()
  })
  it.each(['same', 'different'])(
    'live failure remains authoritative for next loading, dialog and gate (%s scope)',
    async (kind) => {
      clock('2026-10-12T14:30:00+08:00')
      seed({
        day: '2026-10-12',
        at: '2026-10-12T14:00:00+08:00',
        scope: kind === 'same' ? CODES : ['2330'],
      })
      output = { prices: {}, day: '2026-10-12' }
      mount()
      const write = localStorage.setItem.getMockImplementation()
      localStorage.setItem.mockImplementation((key, value) => {
        if (key === PRICE_ENVELOPE_STORAGE_KEY) throw new Error('synthetic quota')
        write(key, value)
      })
      await click()
      const label =
        kind === 'same'
          ? '同步失敗 10/12 14:30 · 收盤價截至 10/12'
          : '同步失敗 10/12 14:30 · 收盤價日期尚未確認'
      assertStatus(label, '⚠️ 收盤價同步失敗')
      // A nonforced gate must use the live failure, not persisted success.
      await api({ silent: false, force: false })
      assertStatus(label, '⚠️ 今日已嘗試同步收盤價，本次未重新抓取')
      confirm = false
      await click()
      expect(dialogs).toHaveLength(2)
      expect(notices.at(-1)[0]).toBe(
        kind === 'same' ? '✅ 使用既有收盤價快取' : '✅ 使用既有價格快取（收盤價日期尚未確認）'
      )
      expect(dialogs.at(-1).title).toBe(kind === 'same' ? '收盤價已同步' : '價格快取已存在')
      expect(dialogs.at(-1).message.split('\n')[0]).toBe(
        kind === 'same' ? '收盤價已同步（截至 10/12）。' : '價格快取已存在（收盤價日期尚未確認）。'
      )
      confirm = true
      const hold = deferred(),
        actual = fallback.fetchMarketQuotesWithDegradedFallback.getMockImplementation()
      fallback.fetchMarketQuotesWithDegradedFallback.mockImplementation(async (...args) => {
        await hold.promise
        return actual(...args)
      })
      await act(async () => {
        fireEvent.click(screen.getByRole('button', { name: '同步收盤價' }))
        await Promise.resolve()
      })
      expect(dialogs).toHaveLength(3)
      assertStatus(label, null, true)
      const started = structuredClone(current.priceRead)
      await act(async () => {
        hold.resolve()
      })
      expect(current.priceRead).toMatchObject({
        requestId: started.requestId,
        generation: started.generation,
        requestedCodes: CODES,
        status: 'failed',
        rows: {},
      })
      assertStatus(label, '⚠️ 收盤價同步失敗')
    }
  )
  it.each(['partial', 'mixed', 'intraday'])(
    'newer hint describes live rows only, never reload (%s)',
    async (kind) => {
      seed()
      output = {
        prices: kind === 'partial' ? { 2330: 110 } : { 2330: 110, 2317: 120 },
        day: '2026-10-12',
        mixed: kind === 'mixed',
        intraday: kind === 'intraday',
      }
      const view = mount()
      await click()
      const base =
        kind === 'partial'
          ? '部分成功 10/12 14:00 · 收盤價截至 10/8 · 停在前一交易日'
          : '已同步 10/12 14:00 · 收盤價截至 10/8 · 停在前一交易日'
      assertStatus(base + ' · 部分價格較新')
      view.unmount()
      mount()
      assertStatus(base)
    }
  )
  it('row 13 · torn durable failure preserved through load ping and budget backoff', async () => {
    seed({ stamp: '2026-10-12', status: 'failed', failedAt: '2026-10-12T13:50:00+08:00' })
    const cache = JSON.parse(stored.get(MARKET_PRICE_CACHE_KEY))
    cache.marketDate = '2026-10-12'
    stored.set(MARKET_PRICE_CACHE_KEY, JSON.stringify(cache))
    budget('14:00', '13:50', '13:59')
    mount()
    await api({ silent: true, force: false })
    assertStatus('同步失敗 10/12 13:50 · 收盤價截至 10/8 · 停在前一交易日')
    expect(current.syncPostClosePrices.getPriceRetryDecision().reason).toBe('backoff')
    expect(notices).toHaveLength(0)
    expect(fallback.fetchMarketQuotesWithDegradedFallback).not.toHaveBeenCalled()
  })
})

describe('required producer subcases and channels', () => {
  it.each([
    [
      '2026-10-12T10:00:00+08:00',
      '⚠️ 收盤價僅在台北時間 13:35 後同步',
      '已同步 10/11 10:00 · 收盤價截至 10/8',
    ],
    [
      '2026-10-09T14:00:00+08:00',
      '⚠️ 非交易日，本次未重新抓取',
      '已同步 10/7 14:00 · 收盤價截至 10/7 · 停在前一交易日',
    ],
  ])('rows 2/4b · nonforced API gate at %s', async (time, message, label) => {
    clock(time)
    seed(time.includes('10-09') ? { day: '2026-10-07', at: '2026-10-07T14:00:00+08:00' } : {})
    mount()
    await api({ silent: false, force: false })
    assertStatus(label, message)
    expect(fallback.fetchMarketQuotesWithDegradedFallback).not.toHaveBeenCalled()
  })
  it('row 4b weekend counterpart remains silent and does not read', async () => {
    clock('2026-10-10T14:00:00+08:00')
    seed({ day: '2026-10-07', at: '2026-10-07T14:00:00+08:00' })
    mount()
    await api({ silent: true })
    assertStatus('已同步 10/7 14:00 · 收盤價截至 10/7 · 停在前一交易日')
    expect(notices).toHaveLength(0)
    expect(fallback.fetchMarketQuotesWithDegradedFallback).not.toHaveBeenCalled()
  })
  it.each(['success', 'partial', 'failed'])(
    'rows 10a/10b · already-synced %s API subscriber joins pending ping',
    async (status) => {
      clock('2026-10-12T14:30:00+08:00')
      seed({
        day: status === 'failed' ? '2026-10-08' : '2026-10-12',
        stamp: '2026-10-12',
        status,
        at: status === 'failed' ? '2026-10-12T14:29:00+08:00' : '2026-10-12T14:00:00+08:00',
        failedAt: status === 'failed' ? '2026-10-12T14:29:00+08:00' : null,
      })
      if (status === 'partial') {
        const record = JSON.parse(stored.get(PRICE_ENVELOPE_STORAGE_KEY))
        record.latestAttempt = createPriceAttempt({
          ...record.latestAttempt,
          requestedCodes: CODES,
          rows: { 2330: record.latestAttempt.rows['2330'] },
        })
        stored.set(PRICE_ENVELOPE_STORAGE_KEY, JSON.stringify(record))
      }
      mount()
      blockedPing = deferred()
      let silent, manual
      act(() => {
        silent = current.syncPostClosePrices({ silent: true })
        manual = current.syncPostClosePrices({ silent: false, force: false })
      })
      await act(async () => {
        blockedPing.resolve()
        await Promise.all([silent, manual])
      })
      const expected =
        status === 'failed'
          ? '同步失敗 10/12 14:29 · 收盤價截至 10/8 · 停在前一交易日'
          : `${status === 'partial' ? '部分成功' : '已同步'} 10/12 14:00 · 收盤價截至 10/12`
      assertStatus(
        expected,
        status === 'failed'
          ? '⚠️ 今日已嘗試同步收盤價，本次未重新抓取'
          : 'ℹ️ 今天已執行過同步，本次未重新抓取'
      )
      expect(notices).toHaveLength(1)
      expect(fallback.fetchMarketQuotesWithDegradedFallback).not.toHaveBeenCalled()
    }
  )
  it('row 10b reason split · budget no-op join uses neutral notification', async () => {
    clock('2026-10-12T14:30:00+08:00')
    seed({ status: 'failed', failedAt: '2026-10-12T14:29:00+08:00' })
    budget()
    mount()
    let silent, manual
    act(() => {
      silent = current.syncPostClosePrices({ silent: true })
      manual = current.syncPostClosePrices({ silent: false, force: false })
    })
    await act(async () => {
      await Promise.all([silent, manual])
    })
    assertStatus('同步失敗 10/12 14:29 · 收盤價截至 10/8 · 停在前一交易日', 'ℹ️ 本次未重新抓取')
    expect(fallback.fetchMarketQuotesWithDegradedFallback).not.toHaveBeenCalled()
  })
  it('row 10b budget no-op is followed by a forced manual join read', async () => {
    clock('2026-10-12T14:30:00+08:00')
    seed({ status: 'failed', failedAt: '2026-10-12T14:29:00+08:00' })
    budget()
    output = { prices: {}, day: '2026-10-12' }
    mount()
    let silent, manual
    act(() => {
      silent = current.syncPostClosePrices({ silent: true })
      manual = current.syncPostClosePrices({ silent: false, force: true })
    })
    await act(async () => {
      await Promise.all([silent, manual])
    })
    expect(fallback.fetchMarketQuotesWithDegradedFallback).toHaveBeenCalledTimes(1)
    expect(JSON.parse(stored.get(MARKET_SYNC_BUDGET_KEY)).attempts).toBe(5)
    assertStatus('同步失敗 10/12 14:30 · 收盤價截至 10/8 · 停在前一交易日', '⚠️ 收盤價同步失敗')
    identity('failed')
  })
  it('storage reservation no-op is neutral for a nonforced manual joiner', async () => {
    seed()
    mount()
    const write = localStorage.setItem.getMockImplementation()
    localStorage.setItem.mockImplementation((key, value) => {
      if (key === MARKET_SYNC_BUDGET_KEY) throw new Error('synthetic budget storage failure')
      write(key, value)
    })
    let silent, manual
    act(() => {
      silent = current.syncPostClosePrices({ silent: true })
      manual = current.syncPostClosePrices({ silent: false, force: false })
    })
    await act(async () => {
      await Promise.all([silent, manual])
    })
    assertStatus('已同步 10/11 10:00 · 收盤價截至 10/8 · 停在前一交易日', 'ℹ️ 本次未重新抓取')
    expect(fallback.fetchMarketQuotesWithDegradedFallback).not.toHaveBeenCalled()
    expect(current.priceRead.status).toBe('idle')
  })
  it('row 9 unverified cache confirmation and cancellation', async () => {
    clock('2026-10-12T14:30:00+08:00')
    seed({ day: '2026-10-12', at: '2026-10-12T14:00:00+08:00', complete: false })
    const record = packet('2026-10-12', CODES, '2026-10-12T14:00:00+08:00')
    record.latestAttempt.rows = Object.fromEntries(
      CODES.map((code) => [code, { code, price: 100, source: 'legacy', priceKind: 'unverified' }])
    )
    record.lastComplete = null
    record.lastVerifiedCandidate = null
    stored.set(PRICE_ENVELOPE_STORAGE_KEY, JSON.stringify(record))
    confirm = false
    mount()
    await click()
    expect(dialogs[0]).toMatchObject({ title: '價格快取已存在' })
    expect(dialogs[0].message.split('\n')[0]).toBe('價格快取已存在（收盤價日期尚未確認）。')
    assertStatus(
      '已同步 10/12 14:00 · 收盤價日期尚未確認',
      '✅ 使用既有價格快取（收盤價日期尚未確認）'
    )
    expect(fallback.fetchMarketQuotesWithDegradedFallback).not.toHaveBeenCalled()
  })
  it.each([false, true])('row 11a pre-fetch getItem rejection, silent=%s', async (silent) => {
    seed()
    mount()
    const before = structuredClone(current.priceRead),
      get = localStorage.getItem.getMockImplementation()
    localStorage.getItem.mockImplementation((key) => {
      if (key === MARKET_PRICE_SYNC_KEY) throw new Error('synthetic pre-fetch getItem')
      return get(key)
    })
    await act(async () => {
      await current.syncPostClosePrices({ silent, force: true }).catch(() => {})
    })
    expect(current.priceRead).toEqual(before)
    expect(stored.has(MARKET_SYNC_BUDGET_KEY)).toBe(false)
    expect(fallback.fetchMarketQuotesWithDegradedFallback).not.toHaveBeenCalled()
    expect(current.syncPostClosePrices.getPriceRetryDecision().reason).toBe(
      'task-rejected-before-fetch'
    )
    assertStatus(
      '已同步 10/11 10:00 · 收盤價截至 10/8 · 停在前一交易日',
      silent ? null : '❌ 收盤價同步失敗，請稍後再試'
    )
    expect(notices).toHaveLength(silent ? 0 : 1)
  })
  it('desktop has two live regions, real silent loading and settled content', async () => {
    mobile = false
    seed()
    mount()
    const hold = deferred(),
      actual = fallback.fetchMarketQuotesWithDegradedFallback.getMockImplementation()
    fallback.fetchMarketQuotesWithDegradedFallback.mockImplementation(async (...args) => {
      await hold.promise
      return actual(...args)
    })
    let task
    act(() => {
      task = current.syncPostClosePrices({ silent: true, force: true })
    })
    assertStatus('已同步 10/11 10:00 · 收盤價截至 10/8 · 停在前一交易日', null, true)
    await act(async () => {
      hold.resolve()
      await task
    })
    assertStatus('已同步 10/12 14:00 · 收盤價截至 10/8 · 停在前一交易日')
    expect(notices).toHaveLength(0)
  })
})
