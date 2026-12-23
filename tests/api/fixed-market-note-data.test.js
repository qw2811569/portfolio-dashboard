// @vitest-environment node
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  backupHoldingsBeforeWrite,
  LEGACY_HOLDINGS_KEY,
  portfolioHoldingsStore,
} from '../../api/_lib/brain-store.js'
import { writeChipsSnapshot } from '../../api/_lib/chips-snapshot-store.js'
import { writeClosePrices } from '../../api/_lib/close-price-store.js'
import { writeDailyEventsSnapshot } from '../../api/_lib/daily-events-store.js'
import {
  loadFixedMarketNoteData,
  resolveHoldingsLastChangedDate,
} from '../../api/_lib/fixed-market-note-data.js'
import { listMorningNotePortfolioKeys } from '../../api/_lib/morning-note.js'
import { writeNewsFeed } from '../../api/_lib/news-feed-store.js'
import { writeValuationSnapshot } from '../../api/_lib/valuation-store.js'

const TMP_PREFIX = 'pd-60-data-loader-'
let dataDir
let origHome

function buildClosePayload(date, prices) {
  const ts = `${date}T13:30:00+08:00`
  return {
    date,
    asOf: ts,
    basis: 'shioaji-raw',
    prices: Object.fromEntries(
      Object.entries(prices).map(([code, row]) => [
        code,
        { close: row.close, previousClose: row.previousClose, ts, exchange: 'TSE' },
      ])
    ),
    errors: [],
    meta: {
      source: 'shioaji',
      sourceUniverse: 'active',
      collector: 'fixture',
      collectedAt: `${date}T14:00:00.000Z`,
      universeCount: Object.keys(prices).length,
      trackedTotal: Object.keys(prices).length,
      skippedNonEquity: 0,
      noDataSkips: 0,
      noDataSkipCodes: [],
      diagnostics: 0,
      priceCount: Object.keys(prices).length,
      errorCount: 0,
      readOnly: { SHIOAJI_READONLY: 'true', SHIOAJI_ALLOW_ORDER: 'false' },
    },
  }
}

beforeEach(() => {
  const tmpRoot = os.tmpdir()
  fs.mkdirSync(tmpRoot, { recursive: true })
  dataDir = fs.mkdtempSync(path.join(tmpRoot, TMP_PREFIX))
  origHome = process.env.HOME
  vi.stubEnv('HOME', dataDir)
  vi.stubEnv('PD_STORAGE_LOCAL_ONLY', '1')
  vi.stubEnv('STORAGE_LOCAL_DATA_DIR', dataDir)
  vi.stubGlobal(
    'fetch',
    vi.fn(async () => {
      throw new Error('network disabled in test')
    })
  )
})

afterEach(() => {
  vi.unstubAllEnvs()
  vi.unstubAllGlobals()
  process.env.HOME = origHome
  if (dataDir && fs.existsSync(dataDir)) {
    fs.rmSync(dataDir, { recursive: true, force: true })
  }
})

describe('api/_lib/fixed-market-note-data', () => {
  it('loads data from real stores with zero network calls and detects exact holdings change date', async () => {
    const oldHoldings = [{ code: '2330', name: '台積電', qty: 500, cost: 800, type: '股票' }]
    const currentHoldings = [
      { code: '2330', name: '台積電', qty: 1000, cost: 900, type: '股票' },
      { code: '2317', name: '鴻海', qty: 1000, cost: 180, type: '股票' },
    ]
    await portfolioHoldingsStore.write(LEGACY_HOLDINGS_KEY, currentHoldings)
    // Earlier backup actually changed the book to currentHoldings on 2026-12-01
    await backupHoldingsBeforeWrite({
      portfolioId: 'me',
      previousHoldings: oldHoldings,
      nextHoldings: currentHoldings,
      now: new Date('2026-12-01T02:00:00Z'),
    })
    // Later no-op backup saved the exact same book on 2026-12-10
    await backupHoldingsBeforeWrite({
      portfolioId: 'me',
      previousHoldings: currentHoldings,
      nextHoldings: currentHoldings,
      now: new Date('2026-12-10T02:00:00Z'),
    })

    await writeClosePrices(
      '2026-12-22',
      buildClosePayload('2026-12-22', {
        2330: { close: 1020, previousClose: 1000 },
        2317: { close: 195, previousClose: 200 },
      })
    )
    await writeChipsSnapshot('2026-12-21', {
      date: '2026-12-21',
      generatedAt: '2026-12-21T14:00:00Z',
      holdings: { 2330: { verdict: '中性', reason: '量縮' } },
    })
    await writeChipsSnapshot('2026-12-22', {
      date: '2026-12-22',
      generatedAt: '2026-12-22T14:00:00Z',
      holdings: { 2330: { verdict: '偏多', reason: '外資連買' } },
    })
    await writeValuationSnapshot('2330', {
      code: '2330',
      computedAt: '2026-12-23T07:15:00+08:00',
      lowerBound: 700,
      upperBound: 1000,
      confidence: 'high',
    })
    await writeNewsFeed({
      items: [
        {
          title: '台積電擴產消息 - 經濟日報',
          link: 'https://example.com/2330',
          qualityTier: 'clean',
          publishedAt: '2026-12-22T09:00:00+08:00',
          relatedStocks: ['2330'],
          source: 'rss-udn',
        },
      ],
      collectedAt: '2026-12-22T10:00:00Z',
    })
    await writeDailyEventsSnapshot({
      generatedAt: '2026-12-22T08:10:00Z',
      events: [
        { date: '2026-12-23', title: '央行紀錄', impact: 'medium', catalystType: 'macro' },
        { date: '2027-01-20', title: '太遠的事件', impact: 'low', catalystType: 'macro' },
      ],
    })

    const changed = await resolveHoldingsLastChangedDate('me', currentHoldings)
    expect(changed).toEqual({ date: '2026-12-01', exact: true })

    const loaded = await loadFixedMarketNoteData({
      portfolioKey: 'me',
      targetDate: '2026-12-23',
      kind: 'morning',
    })

    expect(loaded.ok).toBe(true)
    expect(loaded.dataDate).toBe('2026-12-22')
    expect(loaded.closeIsStale).toBe(false)
    expect(loaded.holdingsLastChangedDate).toBe('2026-12-01')
    expect(loaded.holdingsLastChangedExact).toBe(true)
    expect(loaded.chipsDate).toBe('2026-12-22')
    expect(loaded.previousChipsDate).toBe('2026-12-21')
    expect(loaded.valuations['2330'].upperBound).toBe(1000)
    expect(loaded.newsItems).toHaveLength(1)
    expect(loaded.events.map((e) => e.title)).toEqual(['央行紀錄'])
    expect(globalThis.fetch).not.toHaveBeenCalled()
  })

  it('walks back across weekends and holidays for morning close data', async () => {
    await portfolioHoldingsStore.write(LEGACY_HOLDINGS_KEY, [
      { code: '2330', name: '台積電', qty: 100, cost: 900, type: '股票' },
    ])
    // 2026-12-24 (Thu) before 2026-12-25 holiday and weekend
    await writeClosePrices(
      '2026-12-24',
      buildClosePayload('2026-12-24', { 2330: { close: 1010, previousClose: 1000 } })
    )

    const loaded = await loadFixedMarketNoteData({
      portfolioKey: 'me',
      targetDate: '2026-12-28', // Monday
      kind: 'morning',
    })

    expect(loaded.ok).toBe(true)
    expect(loaded.expectedDataDate).toBe('2026-12-24')
    expect(loaded.dataDate).toBe('2026-12-24')
    expect(loaded.closeIsStale).toBe(false)
  })

  it('fails closed with fixed codes when holdings or close prices are missing', async () => {
    const noHoldings = await loadFixedMarketNoteData({
      portfolioKey: 'me',
      targetDate: '2026-12-23',
      kind: 'morning',
    })
    expect(noHoldings).toMatchObject({ ok: false, failureCode: 'holdings_missing' })

    await portfolioHoldingsStore.write(LEGACY_HOLDINGS_KEY, [
      { code: '2330', name: '台積電', qty: 100, cost: 900, type: '股票' },
    ])
    const noClose = await loadFixedMarketNoteData({
      portfolioKey: 'me',
      targetDate: '2026-12-23',
      kind: 'morning',
    })
    expect(noClose).toMatchObject({ ok: false, failureCode: 'close_prices_missing' })
  })

  it('returns holdings_missing for a non-owner portfolio without stored holdings instead of sample data', async () => {
    const otherKey = listMorningNotePortfolioKeys().find((key) => key !== 'me')
    expect(otherKey).toBeTruthy()

    await portfolioHoldingsStore.write(LEGACY_HOLDINGS_KEY, [
      { code: '2330', name: '台積電', qty: 1000, cost: 900, type: '股票' },
    ])
    await writeClosePrices(
      '2026-12-22',
      buildClosePayload('2026-12-22', {
        2330: { close: 1020, previousClose: 1000 },
        2454: { close: 1320, previousClose: 1300 },
      })
    )

    const missing = await loadFixedMarketNoteData({
      portfolioKey: otherKey,
      targetDate: '2026-12-23',
      kind: 'morning',
    })
    expect(missing).toMatchObject({
      ok: false,
      failureCode: 'holdings_missing',
      portfolioKey: otherKey,
      complianceMode: 'insider',
    })
    expect(missing.holdings).toBeUndefined()
  })

  it('loads scoped non-owner holdings without mixing owner data', async () => {
    const otherKey = listMorningNotePortfolioKeys().find((key) => key !== 'me')
    expect(otherKey).toBeTruthy()

    await portfolioHoldingsStore.write(LEGACY_HOLDINGS_KEY, [
      { code: '2330', name: '台積電', qty: 1000, cost: 900, type: '股票' },
    ])
    const scopedDir = path.join(dataDir, 'portfolios', otherKey, 'holdings')
    fs.mkdirSync(scopedDir, { recursive: true })
    fs.writeFileSync(
      path.join(scopedDir, 'latest.json'),
      JSON.stringify({
        holdings: [{ code: '2454', name: '聯發科', qty: 100, cost: 1200, type: '股票' }],
      }),
      'utf8'
    )
    await writeClosePrices(
      '2026-12-22',
      buildClosePayload('2026-12-22', {
        2330: { close: 1020, previousClose: 1000 },
        2454: { close: 1320, previousClose: 1300 },
      })
    )

    const loaded = await loadFixedMarketNoteData({
      portfolioKey: otherKey,
      targetDate: '2026-12-23',
      kind: 'morning',
    })
    expect(loaded.ok).toBe(true)
    expect(loaded.complianceMode).toBe('insider')
    expect(loaded.holdingsSource).toBe('portfolio-holdings')
    expect(loaded.holdings.map((row) => row.code)).toEqual(['2454'])
  })
})
