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
import {
  listMorningNotePortfolioKeys,
  MORNING_NOTE_PORTFOLIOS,
} from '../../api/_lib/morning-note.js'
import { writeNewsFeed } from '../../api/_lib/news-feed-store.js'
import { writeValuationSnapshot } from '../../api/_lib/valuation-store.js'
import { buildFixedMarketNote } from '../../src/lib/fixedMarketNote.js'
import {
  makeDailyEventsAllOkFixture,
  makeDailyEventsOldFormatFixture,
  makeDailyEventsSourcesFailedFixture,
} from '../fixtures/dailyEventsCoverageFixtures.js'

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
    expect(loaded.events.map((e) => e.title)).toEqual(['央行紀錄', '台股休市｜行憲紀念日'])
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

  it('discloses stale chips fallback, news, events, and filters stale valuations using real store writers', async () => {
    await portfolioHoldingsStore.write(LEGACY_HOLDINGS_KEY, [
      { code: '2330', name: '台積電', qty: 1000, cost: 900, type: '股票' },
      { code: '2317', name: '鴻海', qty: 1000, cost: 180, type: '股票' },
    ])
    await writeClosePrices(
      '2026-12-22',
      buildClosePayload('2026-12-22', {
        2330: { close: 1020, previousClose: 1000 },
        2317: { close: 195, previousClose: 200 },
      })
    )
    // Chips only on 2026-12-22 and 2026-12-15 (missing 12/21, 12/18)
    await writeChipsSnapshot('2026-12-15', {
      date: '2026-12-15',
      generatedAt: '2026-12-15T14:00:00Z',
      holdings: { 2330: { verdict: '中性', reason: '量縮' } },
    })
    await writeChipsSnapshot('2026-12-22', {
      date: '2026-12-22',
      generatedAt: '2026-12-22T14:00:00Z',
      holdings: { 2330: { verdict: '偏多', reason: '外資連買' } },
    })
    // News stopped at 2026-12-17
    await writeNewsFeed({
      items: [],
      collectedAt: '2026-12-17T10:00:00Z',
    })
    // Events stopped at 2026-12-10
    await writeDailyEventsSnapshot({
      generatedAt: '2026-12-10T08:10:00Z',
      events: [],
    })
    // 2330 valuation fresh; 2317 valuation stale (stopped 2026-06-14)
    await writeValuationSnapshot('2330', {
      code: '2330',
      computedAt: '2026-12-23T07:15:00+08:00',
      lowerBound: 700,
      upperBound: 1000,
      confidence: 'high',
    })
    await writeValuationSnapshot('2317', {
      code: '2317',
      computedAt: '2026-06-14T23:15:00Z',
      lowerBound: 200,
      upperBound: 280,
      confidence: 'high',
    })

    const loaded = await loadFixedMarketNoteData({
      portfolioKey: 'me',
      targetDate: '2026-12-23',
      kind: 'morning',
    })
    expect(loaded.ok).toBe(true)
    expect(loaded.previousChipsDate).toBe('2026-12-15')
    expect(loaded.newsCollectedDate).toBe('2026-12-17')
    expect(loaded.eventsGeneratedDate).toBe('2026-12-10')
    expect(Object.keys(loaded.valuations)).toEqual(['2330'])

    const note = buildFixedMarketNote({
      kind: 'morning',
      dataDate: loaded.dataDate,
      closeDate: loaded.closeDate,
      complianceMode: loaded.complianceMode,
      holdings: loaded.holdings,
      closePrices: loaded.closePrices,
      chips: loaded.chips,
      chipsDate: loaded.chipsDate,
      previousChips: loaded.previousChips,
      previousChipsDate: loaded.previousChipsDate,
      valuations: loaded.valuations,
      newsItems: loaded.newsItems,
      newsCollectedDate: loaded.newsCollectedDate,
      events: loaded.events,
      eventsGeneratedDate: loaded.eventsGeneratedDate,
      eventsStatus: loaded.eventsStatus,
    })

    expect(note.blocks.find((b) => b.id === 'chips-flips').columns[1]).toBe('12/15')
    expect(note.blocks.find((b) => b.id === 'news').emptyText).toBe('新聞只到 12/17。')
    expect(note.blocks.find((b) => b.id === 'events').emptyText).toBe(
      '事件資料停在 12/10，這幾天有沒有事件不知道。'
    )
    expect(note.blocks.find((b) => b.id === 'valuation-outliers').rows.map((r) => r[0])).toEqual([
      '台積電',
    ])
    const missing = note.blocks.find((b) => b.id === 'missing').items
    expect(missing).toContain('前一個交易日（12/21）沒有籌碼，改跟 12/15 比。')
    expect(missing).toContain('新聞只到 12/17。')
    expect(missing).toContain('事件資料停在 12/10，這幾天有沒有事件不知道。')
    expect(missing).toContain('1 檔持股缺少可用估值，未納入區間比對。')
    expect(missing).toContain('美股和台指期夜盤還沒接，所以這份只講到 12/22 收盤。')
  })

  it('rejects unknown portfolios, excludes news rows and closing-day events, reads policyId first, and flags corrupt or degraded files', async () => {
    await portfolioHoldingsStore.write(LEGACY_HOLDINGS_KEY, [
      { code: '2330', name: '台積電', qty: 1000, cost: 900, type: '股票' },
    ])
    await writeClosePrices(
      '2026-12-22',
      buildClosePayload('2026-12-22', {
        2330: { close: 1020, previousClose: 1000 },
        2317: { close: 195, previousClose: 200 },
      })
    )

    // Unknown/empty portfolio keys must never fall back to owner holdings
    for (const badKey of ['p-other', '']) {
      const res = await loadFixedMarketNoteData({
        portfolioKey: badKey,
        targetDate: '2026-12-23',
        kind: 'morning',
      })
      expect(res).toMatchObject({ ok: false, failureCode: 'unknown_portfolio' })
      expect(res.holdings).toBeUndefined()
    }

    // News rows filtered out and closing excludes targetDate itself
    await writeDailyEventsSnapshot({
      generatedAt: '2026-12-22T08:10:00Z',
      events: [
        {
          date: '2026-12-22',
          title: '台積電 今天的新聞',
          type: 'news',
          recordType: 'news',
          impact: 'medium',
          stocks: ['2330'],
        },
        {
          date: '2026-12-22',
          title: '當天的法說',
          type: 'conference',
          impact: 'high',
          stocks: ['2330'],
        },
        {
          date: '2026-12-24',
          title: '鴻海法說',
          type: 'conference',
          impact: 'high',
          stocks: ['2317'],
        },
      ],
    })
    const closingLoaded = await loadFixedMarketNoteData({
      portfolioKey: 'me',
      targetDate: '2026-12-22',
      kind: 'closing',
    })
    expect(closingLoaded.events.map((e) => e.title)).toEqual(['鴻海法說', '台股休市｜行憲紀念日'])
    expect(closingLoaded.events.map((e) => e.title)).not.toContain('當天的法說')

    // Non-owner reads policyId path first, then flags corrupt JSON or degraded payloads
    const otherKey = listMorningNotePortfolioKeys().find((key) => key !== 'me')
    const policyId = MORNING_NOTE_PORTFOLIOS[otherKey].policyId
    const policyDir = path.join(dataDir, 'portfolios', policyId, 'holdings')
    fs.mkdirSync(policyDir, { recursive: true })
    fs.writeFileSync(
      path.join(policyDir, 'latest.json'),
      JSON.stringify({
        holdings: [{ code: '2317', name: '鴻海', qty: 100, cost: 180, type: '股票' }],
      }),
      'utf8'
    )
    const fromPolicy = await loadFixedMarketNoteData({
      portfolioKey: otherKey,
      targetDate: '2026-12-23',
      kind: 'morning',
    })
    expect(fromPolicy.ok).toBe(true)
    expect(fromPolicy.holdings.map((row) => row.code)).toEqual(['2317'])

    fs.writeFileSync(path.join(policyDir, 'latest.json'), '{broken', 'utf8')
    const broken = await loadFixedMarketNoteData({
      portfolioKey: otherKey,
      targetDate: '2026-12-23',
      kind: 'morning',
    })
    expect(broken).toMatchObject({ ok: false, failureCode: 'holdings_unreadable' })

    fs.writeFileSync(
      path.join(policyDir, 'latest.json'),
      JSON.stringify({ degraded: true, holdings: [] }),
      'utf8'
    )
    const degraded = await loadFixedMarketNoteData({
      portfolioKey: otherKey,
      targetDate: '2026-12-23',
      kind: 'morning',
    })
    expect(degraded).toMatchObject({ ok: false, failureCode: 'holdings_unreadable' })

    // File with rows where every row is genuinely unreadable (e.g. '—') is unreadable, not missing
    fs.writeFileSync(
      path.join(policyDir, 'latest.json'),
      JSON.stringify({ holdings: [{ code: '9901', name: '測試甲', qty: '—', cost: 180 }] }),
      'utf8'
    )
    const invalidRows = await loadFixedMarketNoteData({
      portfolioKey: otherKey,
      targetDate: '2026-12-23',
      kind: 'morning',
    })
    expect(invalidRows).toMatchObject({ ok: false, failureCode: 'holdings_unreadable' })

    // Comma-formatted qty and cost are readable and normalized to numbers.
    fs.writeFileSync(
      path.join(policyDir, 'latest.json'),
      JSON.stringify({
        holdings: [{ code: '9901', name: '測試甲', qty: '1,000', cost: '180', type: '股票' }],
      }),
      'utf8'
    )
    const formattedRows = await loadFixedMarketNoteData({
      portfolioKey: otherKey,
      targetDate: '2026-12-23',
      kind: 'morning',
    })
    expect(formattedRows.ok).toBe(true)
    expect(formattedRows.holdings).toHaveLength(1)
    expect(formattedRows.holdings[0]).toMatchObject({ code: '9901', qty: 1000, cost: 180 })

    // One readable row + one unreadable row: readable row stays, unreadable row is disclosed in Block 9
    // (insider/compressed mode discloses count only without leaking stock name/code).
    fs.writeFileSync(
      path.join(policyDir, 'latest.json'),
      JSON.stringify({
        holdings: [
          { code: '9901', name: '測試甲', qty: '1,000', cost: '180', type: '股票' },
          { code: '9902', name: '測試乙', qty: '—', cost: 100, type: '股票' },
        ],
      }),
      'utf8'
    )
    const partialRows = await loadFixedMarketNoteData({
      portfolioKey: otherKey,
      targetDate: '2026-12-23',
      kind: 'morning',
    })
    expect(partialRows.ok).toBe(true)
    expect(partialRows.holdings).toHaveLength(2)
    expect(partialRows.holdings[1]).toMatchObject({
      code: '9902',
      qty: '—',
      integrityIssue: 'invalid-qty',
    })
    const insiderNote = buildFixedMarketNote({
      ...partialRows,
      kind: 'morning',
    })
    const insiderMissing = insiderNote.blocks.find((b) => b.id === 'missing')?.items || []
    expect(insiderMissing).toContain('1 檔持股股數無法判讀，沒算進市值與損益。')
    expect(insiderMissing.join('\n')).not.toContain('測試乙')
    expect(insiderMissing.join('\n')).not.toContain('9902')
  })

  it('seeds chips walkback from expectedDataDate even when close walks back, and skips code-only ETF valuations', async () => {
    await portfolioHoldingsStore.write(LEGACY_HOLDINGS_KEY, [
      { code: '2330', name: '台積電', qty: 100, cost: 900, type: '股票' },
      { code: '0050', name: '元大台灣50', qty: 100, cost: 180, type: '股票' },
    ])
    await writeClosePrices(
      '2026-12-21',
      buildClosePayload('2026-12-21', {
        2330: { close: 1000, previousClose: 990 },
        '0050': { close: 190, previousClose: 188 },
      })
    )
    await writeChipsSnapshot('2026-12-22', {
      date: '2026-12-22',
      generatedAt: '2026-12-22T14:00:00Z',
      holdings: { 2330: { verdict: '集中', reason: 'ok' } },
    })
    await writeValuationSnapshot('0050', {
      code: '0050',
      computedAt: '2026-12-23T07:15:00+08:00',
      lowerBound: 150,
      upperBound: 220,
      confidence: 'high',
    })

    const loaded = await loadFixedMarketNoteData({
      portfolioKey: 'me',
      targetDate: '2026-12-23',
      kind: 'morning',
    })
    expect(loaded.ok).toBe(true)
    expect(loaded.closeDate).toBe('2026-12-21')
    expect(loaded.chipsDate).toBe('2026-12-22')
    expect(loaded.valuations).toBeNull()
  })

  it('returns null for missing, corrupt, or numeric news/events timestamps, while accepting newer backfill dates', async () => {
    await portfolioHoldingsStore.write(LEGACY_HOLDINGS_KEY, [
      { code: '2330', name: '台積電', qty: 100, cost: 900, type: '股票' },
    ])
    await writeClosePrices(
      '2026-12-22',
      buildClosePayload('2026-12-22', { 2330: { close: 1020, previousClose: 1000 } })
    )

    for (const badValue of ['', undefined, null, 'not-a-date', 1766400000000]) {
      await writeNewsFeed({ items: [], collectedAt: badValue })
      await writeDailyEventsSnapshot({ generatedAt: badValue, events: [] })
      const loaded = await loadFixedMarketNoteData({
        portfolioKey: 'me',
        targetDate: '2026-12-23',
        kind: 'morning',
      })
      expect(loaded.ok).toBe(true)
      expect(loaded.newsCollectedDate).toBeNull()
      expect(loaded.eventsGeneratedDate).toBeNull()

      const note = buildFixedMarketNote({
        kind: 'morning',
        targetDate: loaded.targetDate,
        expectedDataDate: loaded.expectedDataDate,
        dataDate: loaded.dataDate,
        closeDate: loaded.closeDate,
        holdings: loaded.holdings,
        closePrices: loaded.closePrices,
        newsItems: loaded.newsItems,
        newsCollectedDate: loaded.newsCollectedDate,
        events: loaded.events,
        eventsGeneratedDate: loaded.eventsGeneratedDate,
        eventsStatus: loaded.eventsStatus,
      })
      expect(note.blocks.find((b) => b.id === 'news').emptyText).toBe(
        '新聞檔沒有收集日期，不確定是哪天的。'
      )
      expect(note.blocks.find((b) => b.id === 'events').emptyText).toBe(
        '事件檔沒有產生日期，這幾天有沒有事件不知道。'
      )
    }

    // Backfill run for 2026-12-23 when news/events files are already at 2026-12-24
    await writeNewsFeed({ items: [], collectedAt: '2026-12-24T10:00:00Z' })
    await writeDailyEventsSnapshot({ generatedAt: '2026-12-24T08:10:00Z', events: [] })
    const backfillLoaded = await loadFixedMarketNoteData({
      portfolioKey: 'me',
      targetDate: '2026-12-23',
      kind: 'morning',
    })
    expect(backfillLoaded.newsCollectedDate).toBe('2026-12-24')
    expect(backfillLoaded.eventsGeneratedDate).toBe('2026-12-24')
  })

  it('filters out valuation snapshots whose computedAt is in the future relative to targetDate', async () => {
    await portfolioHoldingsStore.write(LEGACY_HOLDINGS_KEY, [
      { code: '2330', name: '台積電', qty: 100, cost: 900, type: '股票' },
    ])
    await writeClosePrices(
      '2026-12-22',
      buildClosePayload('2026-12-22', { 2330: { close: 1020, previousClose: 1000 } })
    )
    await writeValuationSnapshot('2330', {
      code: '2330',
      computedAt: '2027-03-01T07:15:00+08:00',
      lowerBound: 700,
      upperBound: 1000,
      confidence: 'high',
    })

    const loaded = await loadFixedMarketNoteData({
      portfolioKey: 'me',
      targetDate: '2026-12-23',
      kind: 'morning',
    })
    expect(loaded.ok).toBe(true)
    expect(loaded.valuations).toBeNull()
  })

  it('extracts eventsCoverage honestly from all-ok, old-format, failed-source, and ignored-key event snapshots', async () => {
    await portfolioHoldingsStore.write(LEGACY_HOLDINGS_KEY, [
      { code: '2330', name: '台積電', qty: 100, cost: 900, type: '股票' },
    ])
    await writeClosePrices(
      '2026-12-22',
      buildClosePayload('2026-12-22', { 2330: { close: 1020, previousClose: 1000 } })
    )

    // 1. All official sources ok/empty, mops not_checked
    await writeDailyEventsSnapshot(makeDailyEventsAllOkFixture('2026-12-22'))
    const allOk = await loadFixedMarketNoteData({
      portfolioKey: 'me',
      targetDate: '2026-12-23',
      kind: 'morning',
    })
    expect(allOk.eventsCoverage).toEqual({
      failedSources: [],
      officialMissing: false,
      conferencesChecked: false,
    })

    // 2. Old format (no sourceStatus) and empty sourceStatus object
    await writeDailyEventsSnapshot(makeDailyEventsOldFormatFixture('2026-12-22'))
    const oldFmt = await loadFixedMarketNoteData({
      portfolioKey: 'me',
      targetDate: '2026-12-23',
      kind: 'morning',
    })
    expect(oldFmt.eventsCoverage).toEqual({
      failedSources: [],
      officialMissing: true,
      conferencesChecked: false,
    })

    await writeDailyEventsSnapshot({
      ...makeDailyEventsOldFormatFixture('2026-12-22'),
      sourceStatus: {},
    })
    const emptyStatus = await loadFixedMarketNoteData({
      portfolioKey: 'me',
      targetDate: '2026-12-23',
      kind: 'morning',
    })
    expect(emptyStatus.eventsCoverage).toEqual({
      failedSources: [],
      officialMissing: true,
      conferencesChecked: false,
    })

    // 3. Sources failed fixture (excludes fsc-rss and finmind-news)
    await writeDailyEventsSnapshot(makeDailyEventsSourcesFailedFixture('2026-12-22'))
    const failed = await loadFixedMarketNoteData({
      portfolioKey: 'me',
      targetDate: '2026-12-23',
      kind: 'morning',
    })
    expect(failed.eventsCoverage).toEqual({
      failedSources: ['主計總處', '央行外匯存底', '證交所除權息', '財政部'],
      officialMissing: false,
      conferencesChecked: false,
    })

    // 4. All 4 ignored keys failing -> failedSources is empty; mops ok/empty -> conferencesChecked true
    for (const mopsStatus of ['ok', 'empty']) {
      await writeDailyEventsSnapshot({
        ...makeDailyEventsAllOkFixture('2026-12-22'),
        sourceStatus: {
          'finmind-news': { status: 'failed', label: 'FinMind 新聞' },
          'cbc-news': { status: 'failed', label: '央行新聞' },
          'fsc-rss': { status: 'failed', label: '金管會' },
          mops: { status: mopsStatus, label: 'MOPS 公告' },
        },
      })
      const checked = await loadFixedMarketNoteData({
        portfolioKey: 'me',
        targetDate: '2026-12-23',
        kind: 'morning',
      })
      expect(checked.eventsCoverage).toEqual({
        failedSources: [],
        officialMissing: false,
        conferencesChecked: true,
      })
    }

    await writeDailyEventsSnapshot({
      ...makeDailyEventsAllOkFixture('2026-12-22'),
      sourceStatus: {
        'finmind-news': { status: 'failed', label: 'FinMind 新聞' },
        'cbc-news': { status: 'failed', label: '央行新聞' },
        'fsc-rss': { status: 'failed', label: '金管會' },
        mops: { status: 'failed', label: 'MOPS 公告' },
      },
    })
    const allIgnoredFailed = await loadFixedMarketNoteData({
      portfolioKey: 'me',
      targetDate: '2026-12-23',
      kind: 'morning',
    })
    expect(allIgnoredFailed.eventsCoverage).toEqual({
      failedSources: [],
      officialMissing: false,
      conferencesChecked: false,
    })

    // 5. Failed non-ignored source without label -> '其他來源' (deduped)
    await writeDailyEventsSnapshot({
      ...makeDailyEventsAllOkFixture('2026-12-22'),
      sourceStatus: {
        'custom-a': { status: 'failed' },
        'custom-b': { status: 'failed', label: '  ' },
        'twse-a': { status: 'failed', label: '證交所除權息' },
        'twse-b': { status: 'failed', label: '證交所除權息' },
        mops: { status: 'not_checked', label: 'MOPS 公告' },
      },
    })
    const unlabeled = await loadFixedMarketNoteData({
      portfolioKey: 'me',
      targetDate: '2026-12-23',
      kind: 'morning',
    })
    expect(unlabeled.eventsCoverage).toEqual({
      failedSources: ['其他來源', '證交所除權息'],
      officialMissing: false,
      conferencesChecked: false,
    })

    // 6. Caller-supplied events -> undefined
    const callerSupplied = await loadFixedMarketNoteData({
      portfolioKey: 'me',
      targetDate: '2026-12-23',
      kind: 'morning',
      events: [],
    })
    expect(callerSupplied.eventsCoverage).toBeUndefined()

    // 7. Missing events file -> undefined
    fs.rmSync(path.join(dataDir, 'daily-events', 'latest.json'), { force: true })
    const missingFile = await loadFixedMarketNoteData({
      portfolioKey: 'me',
      targetDate: '2026-12-23',
      kind: 'morning',
    })
    expect(missingFile.eventsStatus).toBe('unavailable')
    expect(missingFile.eventsCoverage).toBeUndefined()
  })

  it('extracts newsCollectedAt, sameDayCorporateActions (without changing closing filter), partial_failed sources, and built-in calendar events when officialMissing', async () => {
    await portfolioHoldingsStore.write(LEGACY_HOLDINGS_KEY, [
      { code: '2330', name: '台積電', qty: 100, cost: 900, type: '股票' },
    ])
    await writeClosePrices(
      '2026-12-22',
      buildClosePayload('2026-12-22', { 2330: { close: 1020, previousClose: 1000 } })
    )
    await writeNewsFeed({
      collectedAt: '2026-12-22T18:00:00+08:00',
      items: [],
    })
    await writeDailyEventsSnapshot({
      generatedAt: '2026-12-22T16:10:00+08:00',
      events: [
        { date: '2026-12-22', title: '台積電(2330) 除息', type: 'ex-dividend', stocks: ['2330'] },
        { date: '2026-12-24', title: '鴻海(2317) 法說', type: 'conference', stocks: ['2317'] },
      ],
      sourceStatus: {
        cbc: { status: 'ok', reason: 'partial_failed:1', label: '央行理監事會' },
      },
    })
    const closingLoaded = await loadFixedMarketNoteData({
      portfolioKey: 'me',
      targetDate: '2026-12-22',
      kind: 'closing',
    })
    expect(closingLoaded.newsCollectedAt).toBe('2026-12-22T18:00:00+08:00')
    expect(closingLoaded.sameDayCorporateActions).toHaveLength(1)
    expect(closingLoaded.sameDayCorporateActions[0].title).toContain('除息')
    // Closing upcoming filter still excludes targetDate (2026-12-22)
    expect(closingLoaded.events.every((e) => e.date > '2026-12-22')).toBe(true)
    expect(closingLoaded.eventsCoverage.failedSources).toContain('央行理監事會')

    // Old events file without sourceStatus -> officialMissing: true merges built-in calendar events (12/25 holiday)
    await writeDailyEventsSnapshot({
      generatedAt: '2026-12-22T16:10:00+08:00',
      events: [],
    })
    const legacyEventsLoaded = await loadFixedMarketNoteData({
      portfolioKey: 'me',
      targetDate: '2026-12-23',
      kind: 'morning',
    })
    expect(legacyEventsLoaded.eventsCoverage.officialMissing).toBe(true)
    expect(legacyEventsLoaded.eventsStatus).toBe('ok')
    expect(legacyEventsLoaded.events.some((e) => e.date === '2026-12-25')).toBe(true)
  })

  it('PD-69: exposes meetingsFromNews and meetingNewsFailedCount when daily snapshot carries meetingMentions', async () => {
    await portfolioHoldingsStore.write(LEGACY_HOLDINGS_KEY, [
      { code: '2330', name: '台積電', qty: 1000, cost: 900, type: '股票' },
    ])
    await writeClosePrices(
      '2026-12-22',
      buildClosePayload('2026-12-22', { 2330: { close: 1020, previousClose: 1000 } })
    )
    await writeDailyEventsSnapshot({
      generatedAt: '2026-12-22T08:10:00.000Z',
      stockCodes: ['2330'],
      meetingMentions: [],
      events: [],
      stats: { finmindFailed: 2 },
      sourceStatus: {
        'twse-ex-rights': { status: 'ok', count: 0, label: '證交所除權息' },
        'finmind-news': { status: 'failed', count: 0, failedCount: 2, totalCount: 10 },
        mops: { status: 'not_checked', label: 'MOPS 公告' },
      },
    })
    const loaded = await loadFixedMarketNoteData({
      portfolioKey: 'me',
      targetDate: '2026-12-23',
      kind: 'morning',
    })
    expect(loaded.ok).toBe(true)
    expect(loaded.eventsCoverage).toEqual({
      failedSources: [],
      officialMissing: false,
      conferencesChecked: false,
      meetingsFromNews: true,
      meetingNewsFailedCount: 2,
    })
  })

  it('recognizes both legacy and millisecond-suffixed flat backup files in resolveHoldingsLastChangedDate', async () => {
    const oldHoldings = [{ code: '2330', name: '台積電', qty: 1000, cost: 900, type: '股票' }]
    const currentHoldings = [{ code: '2330', name: '台積電', qty: 2000, cost: 950, type: '股票' }]

    // Legacy key (no milliseconds) on 2026-12-05
    fs.writeFileSync(
      path.join(dataDir, 'holdings-backup__2026-12__2026-12-05-100000-me.json'),
      JSON.stringify({
        version: 1,
        type: 'holdings-prewrite-backup',
        portfolioId: 'me',
        createdAt: '2026-12-05T02:00:00.000Z',
        previousHoldings: oldHoldings,
      })
    )
    // New millisecond-suffixed key with collision sequence on 2026-12-10
    fs.writeFileSync(
      path.join(dataDir, 'holdings-backup__2026-12__2026-12-10-100000.250.01-me.json'),
      JSON.stringify({
        version: 1,
        type: 'holdings-prewrite-backup',
        portfolioId: 'me',
        createdAt: '2026-12-10T02:00:00.250Z',
        previousHoldings: currentHoldings,
      })
    )

    const legacyResult = await resolveHoldingsLastChangedDate('me', currentHoldings)
    expect(legacyResult).toEqual({ date: '2026-12-05', exact: true })

    // When a newer ms-suffixed backup records the change, it wins as the exact date.
    fs.writeFileSync(
      path.join(dataDir, 'holdings-backup__2026-12__2026-12-12-100000.750-me.json'),
      JSON.stringify({
        version: 1,
        type: 'holdings-prewrite-backup',
        portfolioId: 'me',
        createdAt: '2026-12-12T02:00:00.750Z',
        previousHoldings: oldHoldings,
      })
    )
    const newResult = await resolveHoldingsLastChangedDate('me', currentHoldings)
    expect(newResult).toEqual({ date: '2026-12-12', exact: true })
  })
})
