import { existsSync } from 'node:fs'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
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
  listMorningNotePortfolioKeys,
  MORNING_NOTE_PORTFOLIOS,
  readMorningNoteSnapshot,
} from '../../api/_lib/morning-note.js'
import { writeNewsFeed } from '../../api/_lib/news-feed-store.js'
import { writeValuationSnapshot } from '../../api/_lib/valuation-store.js'
import { readDayValuation } from '../../src/lib/dayValuation.js'
import { renderFixedMarketNotePlainText } from '../../src/lib/fixedMarketNote.js'
import { makeDailyEventsSourcesFailedFixture } from '../fixtures/dailyEventsCoverageFixtures.js'
import {
  generateMorningNoteSnapshot,
  runMorningNoteWorker,
} from '../../agent-bridge-standalone/workers/morning-note-worker.mjs'

const TMP_PREFIX = 'pd-60-worker-'
const RUN_NOW = new Date('2026-12-23T00:30:00.000Z') // 2026-12-23 08:30 Asia/Taipei (Wed)
const MARKET_DATE = '2026-12-23'
const PREV_TRADING_DAY = '2026-12-22'
const PREV_PREV_TRADING_DAY = '2026-12-21'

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

const SAMPLE_HOLDINGS = [
  { code: '2330', name: '台積電', qty: 1000, cost: 900, type: '股票' },
  { code: '2317', name: '鴻海', qty: 2000, cost: 180, type: '股票' },
  { code: '030001', name: '示範權證', qty: 10000, cost: 1.5, type: '權證' },
]

const SAMPLE_CLOSES = {
  2330: { close: 1020, previousClose: 1000 },
  2317: { close: 195, previousClose: 200 },
}

describe('morning-note-worker (fixed format, no AI)', () => {
  let tempDir
  let origHome

  beforeEach(async () => {
    const tmpRoot = os.tmpdir()
    fs.mkdirSync(tmpRoot, { recursive: true })
    tempDir = await mkdtemp(path.join(tmpRoot, TMP_PREFIX))
    origHome = process.env.HOME
    vi.stubEnv('HOME', tempDir)
    vi.stubEnv('PD_STORAGE_LOCAL_ONLY', '1')
    vi.stubEnv('STORAGE_LOCAL_DATA_DIR', tempDir)
    vi.stubEnv('AI_API_KEY', '')
    vi.stubEnv('ANTHROPIC_API_KEY', '')
    vi.stubEnv('OPENAI_API_KEY', '')
    vi.stubEnv('GEMINI_API_KEY', '')
    vi.stubEnv('BLOB_READ_WRITE_TOKEN', '')
    vi.stubEnv('PUB_BLOB_READ_WRITE_TOKEN', '')
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => {
        throw new Error('network disabled')
      })
    )
  })

  afterEach(async () => {
    vi.unstubAllEnvs()
    vi.unstubAllGlobals()
    vi.restoreAllMocks()
    process.env.HOME = origHome
    if (tempDir) {
      await rm(tempDir, { recursive: true, force: true })
      tempDir = undefined
    }
  })

  async function seedCompleteStore() {
    await portfolioHoldingsStore.write(LEGACY_HOLDINGS_KEY, SAMPLE_HOLDINGS)
    await backupHoldingsBeforeWrite({
      portfolioId: 'me',
      previousHoldings: [{ code: '2330', name: '台積電', qty: 500, cost: 850, type: '股票' }],
      nextHoldings: SAMPLE_HOLDINGS,
      now: new Date('2026-12-01T02:00:00Z'),
    })
    await writeClosePrices(PREV_TRADING_DAY, buildClosePayload(PREV_TRADING_DAY, SAMPLE_CLOSES))
    await writeChipsSnapshot(PREV_PREV_TRADING_DAY, {
      date: PREV_PREV_TRADING_DAY,
      generatedAt: `${PREV_PREV_TRADING_DAY}T14:00:00Z`,
      holdings: {
        2330: { verdict: '偏多', reason: '外資買超' },
        2317: { verdict: '偏多', reason: '外資買超' },
      },
    })
    await writeChipsSnapshot(PREV_TRADING_DAY, {
      date: PREV_TRADING_DAY,
      generatedAt: `${PREV_TRADING_DAY}T14:00:00Z`,
      holdings: {
        2330: { verdict: '偏多', reason: '外資連買' },
        2317: { verdict: '偏空', reason: '外資轉賣' },
      },
    })
    await writeValuationSnapshot('2330', {
      code: '2330',
      computedAt: `${MARKET_DATE}T07:15:00+08:00`,
      lowerBound: 700,
      upperBound: 1000,
      confidence: 'high',
    })
    await writeValuationSnapshot('2317', {
      code: '2317',
      computedAt: `${MARKET_DATE}T07:15:00+08:00`,
      lowerBound: 200,
      upperBound: 280,
      confidence: 'high',
    })
    await writeNewsFeed({
      collectedAt: `${PREV_TRADING_DAY}T10:00:00Z`,
      items: [
        {
          title: '台積電最新產能 - 經濟日報',
          link: 'https://example.com/2330',
          qualityTier: 'clean',
          publishedAt: `${PREV_TRADING_DAY}T09:00:00+08:00`,
          relatedStocks: ['2330'],
          source: 'rss-udn',
        },
      ],
    })
    await writeDailyEventsSnapshot({
      generatedAt: `${PREV_TRADING_DAY}T08:10:00Z`,
      events: [
        { date: MARKET_DATE, title: '央行理監事會議紀要', impact: 'medium', catalystType: 'macro' },
      ],
    })
  }

  it('succeeds without AI keys or network, builds all 9 blocks deterministically, and matches dayValuation', async () => {
    await seedCompleteStore()
    const logger = { info: vi.fn(), warn: vi.fn() }

    const first = await runMorningNoteWorker({ now: RUN_NOW, logger })
    const second = await generateMorningNoteSnapshot({
      now: new Date('2026-12-23T00:35:00.000Z'),
      logger,
    })

    expect(first.status).toBe('fresh')
    expect(existsSync(path.join(tempDir, 'snapshot', 'morning-note', `${MARKET_DATE}.json`))).toBe(
      true
    )
    expect(globalThis.fetch).not.toHaveBeenCalled()

    const me = first.portfolios.me
    expect(me.format).toBe('fixed-blocks')
    expect(me.dataDate).toBe(PREV_TRADING_DAY)
    expect(me.blocks.map((b) => b.id)).toEqual([
      'summary',
      'stats',
      'holdings-stale',
      'top-movers',
      'chips-flips',
      'valuation-outliers',
      'news',
      'events',
      'missing',
    ])

    // Determinism across repeated runs (excluding generatedAt)
    expect({ ...first.portfolios.me, generatedAt: null }).toEqual({
      ...second.portfolios.me,
      generatedAt: null,
    })

    // Exact parity with Dashboard readDayValuation
    const expectedVal = readDayValuation(SAMPLE_HOLDINGS, {
      marketDate: PREV_TRADING_DAY,
      prices: Object.fromEntries(
        Object.entries(SAMPLE_CLOSES).map(([code, row]) => [
          code,
          {
            price: row.close,
            yesterday: row.previousClose,
            change: row.close - row.previousClose,
            asOf: PREV_TRADING_DAY,
          },
        ])
      ),
    })
    const stats = me.blocks.find((b) => b.id === 'stats')
    expect(stats.items[0].rawValue).toBe(expectedVal.today.todayTotalPnl)
    expect(stats.items[1].rawValue).toBe(expectedVal.totalPnl)
    expect(stats.items[2].rawValue).toBe(expectedVal.totalValue)
    expect(me.blocks.find((b) => b.id === 'events').items).toContain(
      '12/23 央行理監事會議紀要（中影響）'
    )
    expect(me.blocks.find((b) => b.id === 'missing').items).toContain(
      '美股和台指期夜盤還沒接，所以這份只講到 12/22 收盤。'
    )

    // Second portfolio has no stored holdings yet: marked missing (no sample data),
    // and must not fail or block the owner's morning note.
    const otherKey = listMorningNotePortfolioKeys().find((key) => key !== 'me')
    expect(otherKey).toBeTruthy()
    const otherNote = first.portfolios[otherKey]
    expect(otherNote.complianceMode).toBe('insider')
    expect(otherNote.staleStatus).toBe('missing')
    expect(otherNote.staleReasons).toContain('holdings_missing')
    expect(otherNote.blocks).toBeUndefined()
    expect(JSON.stringify(otherNote)).not.toContain('台積電')
    expect(JSON.stringify(otherNote)).not.toContain('示範權證')

    const marker = JSON.parse(
      await readFile(path.join(tempDir, 'last-success-morning-note.json'), 'utf8')
    )
    expect(marker.lastAttemptStatus).toBe('success')
    expect(marker.lastSuccessAt).toBe(RUN_NOW.toISOString())
  })

  it('builds fixed-format insider note when scoped non-owner holdings exist without owner leakage', async () => {
    await seedCompleteStore()
    const otherKey = listMorningNotePortfolioKeys().find((key) => key !== 'me')
    expect(otherKey).toBeTruthy()
    const scopedDir = path.join(tempDir, 'portfolios', otherKey, 'holdings')
    fs.mkdirSync(scopedDir, { recursive: true })
    fs.writeFileSync(
      path.join(scopedDir, 'latest.json'),
      JSON.stringify({
        holdings: [{ code: '2454', name: '聯發科', qty: 100, cost: 1200, type: '股票' }],
      }),
      'utf8'
    )
    await writeClosePrices(
      PREV_TRADING_DAY,
      buildClosePayload(PREV_TRADING_DAY, {
        ...SAMPLE_CLOSES,
        2454: { close: 1320, previousClose: 1300 },
      })
    )

    const snapshot = await runMorningNoteWorker({
      now: RUN_NOW,
      logger: { info: vi.fn(), warn: vi.fn() },
    })
    expect(snapshot.status).toBe('fresh')
    const otherNote = snapshot.portfolios[otherKey]
    expect(otherNote.staleStatus).toBe('fresh')
    expect(otherNote.complianceMode).toBe('insider')
    expect(otherNote.format).toBe('fixed-blocks')
    expect(otherNote.blocks.map((b) => b.id)).toEqual([
      'summary',
      'stats',
      'top-movers',
      'chips-flips',
      'valuation-outliers',
      'news',
      'events',
      'missing',
    ])
    expect(JSON.stringify(otherNote)).not.toContain('台積電')
    expect(JSON.stringify(otherNote)).not.toContain('示範權證')
    expect(JSON.stringify(otherNote)).not.toContain('聯發科')
  })

  it('fails with close_prices_missing without leaking holdings when close prices are absent', async () => {
    await portfolioHoldingsStore.write(LEGACY_HOLDINGS_KEY, SAMPLE_HOLDINGS)
    const snapshot = await runMorningNoteWorker({
      now: RUN_NOW,
      logger: { info: vi.fn(), warn: vi.fn() },
    })

    expect(snapshot.status).toBe('failed')
    expect(snapshot.portfolios.me.staleReasons).toContain('close_prices_missing')
    expect(existsSync(path.join(tempDir, 'snapshot', 'morning-note', `${MARKET_DATE}.json`))).toBe(
      false
    )
    const marker = JSON.parse(
      await readFile(path.join(tempDir, 'last-success-morning-note.json'), 'utf8')
    )
    expect(marker.reason).toBe('close_prices_missing')
    expect(marker.error).not.toContain('台積電')
    expect(marker.error).not.toContain('2330')
  })

  it('succeeds and discloses missing chips', async () => {
    await portfolioHoldingsStore.write(LEGACY_HOLDINGS_KEY, SAMPLE_HOLDINGS)
    await writeClosePrices(PREV_TRADING_DAY, buildClosePayload(PREV_TRADING_DAY, SAMPLE_CLOSES))

    const snapshot = await generateMorningNoteSnapshot({
      now: RUN_NOW,
      logger: { info: vi.fn(), warn: vi.fn() },
    })
    expect(snapshot.status).toBe('fresh')
    const missing = snapshot.portfolios.me.blocks.find((b) => b.id === 'missing')
    expect(missing.items.some((line) => line.includes('籌碼'))).toBe(true)
  })

  it('succeeds and discloses missing valuations', async () => {
    await portfolioHoldingsStore.write(LEGACY_HOLDINGS_KEY, SAMPLE_HOLDINGS)
    await writeClosePrices(PREV_TRADING_DAY, buildClosePayload(PREV_TRADING_DAY, SAMPLE_CLOSES))

    const snapshot = await generateMorningNoteSnapshot({
      now: RUN_NOW,
      logger: { info: vi.fn(), warn: vi.fn() },
    })
    expect(snapshot.status).toBe('fresh')
    const missing = snapshot.portfolios.me.blocks.find((b) => b.id === 'missing')
    expect(missing.items.some((line) => line.includes('估值'))).toBe(true)
  })

  it('succeeds and discloses missing news', async () => {
    await portfolioHoldingsStore.write(LEGACY_HOLDINGS_KEY, SAMPLE_HOLDINGS)
    await writeClosePrices(PREV_TRADING_DAY, buildClosePayload(PREV_TRADING_DAY, SAMPLE_CLOSES))

    const snapshot = await generateMorningNoteSnapshot({
      now: RUN_NOW,
      logger: { info: vi.fn(), warn: vi.fn() },
    })
    expect(snapshot.status).toBe('fresh')
    const missing = snapshot.portfolios.me.blocks.find((b) => b.id === 'missing')
    expect(missing.items).toContain('缺少新聞資料。')
  })

  it('fails with holdings_missing when owner has 0 holdings', async () => {
    await portfolioHoldingsStore.write(LEGACY_HOLDINGS_KEY, [])
    await writeClosePrices(PREV_TRADING_DAY, buildClosePayload(PREV_TRADING_DAY, SAMPLE_CLOSES))

    const snapshot = await runMorningNoteWorker({
      now: RUN_NOW,
      logger: { info: vi.fn(), warn: vi.fn() },
    })
    expect(snapshot.status).toBe('failed')
    expect(snapshot.portfolios.me.staleReasons).toContain('holdings_missing')
  })

  it('succeeds with — totals when all holdings are unpriced warrants', async () => {
    await portfolioHoldingsStore.write(LEGACY_HOLDINGS_KEY, [
      { code: '030001', name: '示範權證', qty: 10000, cost: 1.5, type: '權證' },
    ])
    await writeClosePrices(PREV_TRADING_DAY, buildClosePayload(PREV_TRADING_DAY, SAMPLE_CLOSES))

    const snapshot = await generateMorningNoteSnapshot({
      now: RUN_NOW,
      logger: { info: vi.fn(), warn: vi.fn() },
    })
    expect(snapshot.status).toBe('fresh')
    const stats = snapshot.portfolios.me.blocks.find((b) => b.id === 'stats')
    expect(stats.items.map((i) => i.value)).toEqual(['—', '—', '—'])
    const missing = snapshot.portfolios.me.blocks.find((b) => b.id === 'missing')
    expect(missing.items.some((line) => line.includes('1 檔權證沒有'))).toBe(true)
  })

  it('skips market holidays and walks back across prior holiday when running the next trading day', async () => {
    const holidayResult = await generateMorningNoteSnapshot({
      now: new Date('2026-12-25T00:30:00.000Z'), // 2026-12-25 Constitution Day holiday
      logger: { info: vi.fn(), warn: vi.fn() },
    })
    expect(holidayResult).toMatchObject({ skipped: true, reason: 'market_holiday' })

    const newYearResult = await generateMorningNoteSnapshot({
      now: new Date('2026-01-01T00:30:00.000Z'),
      logger: { info: vi.fn(), warn: vi.fn() },
    })
    expect(newYearResult).toMatchObject({ skipped: true, reason: 'market_holiday' })

    await portfolioHoldingsStore.write(LEGACY_HOLDINGS_KEY, SAMPLE_HOLDINGS)
    await writeClosePrices('2026-12-24', buildClosePayload('2026-12-24', SAMPLE_CLOSES))
    const mondayResult = await generateMorningNoteSnapshot({
      now: new Date('2026-12-28T00:30:00.000Z'), // Monday after 12/25 holiday
      logger: { info: vi.fn(), warn: vi.fn() },
    })
    expect(mondayResult.status).toBe('fresh')
    expect(mondayResult.portfolios.me.dataDate).toBe('2026-12-24')
  })

  it('discloses walked-back close day, saves owner note when non-owner file is corrupt or degraded with alert, and wires freshness dates', async () => {
    await seedCompleteStore()
    // Remove 12/22 close so morning note walks back to 12/21; also make news/events stale at 12/18
    await rm(path.join(tempDir, 'close-price', `${PREV_TRADING_DAY}.json`))
    await writeClosePrices(
      PREV_PREV_TRADING_DAY,
      buildClosePayload(PREV_PREV_TRADING_DAY, SAMPLE_CLOSES)
    )
    await writeNewsFeed({
      collectedAt: '2026-12-18T18:00:00+08:00',
      items: [],
    })
    await writeDailyEventsSnapshot({
      generatedAt: '2026-12-18T16:10:00+08:00',
      events: [],
    })
    const walked = await runMorningNoteWorker({
      now: RUN_NOW,
      logger: { info: vi.fn(), warn: vi.fn() },
    })
    expect(walked.status).toBe('stale')
    const walkedSaved = await readMorningNoteSnapshot(MARKET_DATE)
    const walkedMissing = walkedSaved.portfolios.me.blocks.find((b) => b.id === 'missing').items
    expect(walkedMissing[0]).toBe('缺少 12/22 收盤價，改用 12/21 收盤。')
    expect(walkedMissing).toContain('新聞只到 12/18。')
    expect(walkedMissing).toContain('事件資料停在 12/18，這幾天有沒有事件不知道。')

    // Restore 12/22 close and test non-owner policyId path + corrupt + degraded:
    // owner's healthy note MUST still be persisted and readable, while non-owner is
    // marked failed/holdings_unreadable and an alert is appended.
    await writeClosePrices(PREV_TRADING_DAY, buildClosePayload(PREV_TRADING_DAY, SAMPLE_CLOSES))
    const otherKey = listMorningNotePortfolioKeys().find((key) => key !== 'me')
    const policyId = MORNING_NOTE_PORTFOLIOS[otherKey].policyId
    const policyDir = path.join(tempDir, 'portfolios', policyId, 'holdings')
    fs.mkdirSync(policyDir, { recursive: true })
    fs.writeFileSync(path.join(policyDir, 'latest.json'), '{broken', 'utf8')

    const brokenSnap = await runMorningNoteWorker({
      now: RUN_NOW,
      logger: { info: vi.fn(), warn: vi.fn() },
    })
    expect(brokenSnap.status).toBe('fresh')
    expect(brokenSnap.portfolios.me.staleStatus).toBe('fresh')
    expect(brokenSnap.portfolios[otherKey].staleStatus).toBe('failed')
    expect(brokenSnap.portfolios[otherKey].staleReasons).toContain('holdings_unreadable')
    const savedAfterBroken = await readMorningNoteSnapshot(MARKET_DATE)
    expect(savedAfterBroken.portfolios.me.blocks.length).toBeGreaterThan(0)
    expect(savedAfterBroken.portfolios[otherKey].staleStatus).toBe('failed')
    const alertsTextBroken = await readFile(path.join(tempDir, 'alerts.jsonl'), 'utf8')
    expect(alertsTextBroken).toContain('holdings_unreadable')

    fs.writeFileSync(
      path.join(policyDir, 'latest.json'),
      JSON.stringify({ degraded: true, holdings: [] }),
      'utf8'
    )
    const degradedSnap = await runMorningNoteWorker({
      now: RUN_NOW,
      logger: { info: vi.fn(), warn: vi.fn() },
    })
    expect(degradedSnap.status).toBe('fresh')
    expect(degradedSnap.portfolios.me.staleStatus).toBe('fresh')
    expect(degradedSnap.portfolios[otherKey].staleStatus).toBe('failed')
    expect(degradedSnap.portfolios[otherKey].staleReasons).toContain('holdings_unreadable')
    const savedAfterDegraded = await readMorningNoteSnapshot(MARKET_DATE)
    expect(savedAfterDegraded.portfolios.me.blocks.length).toBeGreaterThan(0)
    expect(savedAfterDegraded.portfolios[otherKey].staleStatus).toBe('failed')

    // All rows genuinely unreadable (e.g. '—') -> treated as unreadable, owner saved, alert logged
    fs.writeFileSync(
      path.join(policyDir, 'latest.json'),
      JSON.stringify({ holdings: [{ code: '9901', name: '測試甲', qty: '—', cost: 180 }] }),
      'utf8'
    )
    const invalidRowsSnap = await runMorningNoteWorker({
      now: RUN_NOW,
      logger: { info: vi.fn(), warn: vi.fn() },
    })
    expect(invalidRowsSnap.status).toBe('fresh')
    expect(invalidRowsSnap.portfolios.me.staleStatus).toBe('fresh')
    expect(invalidRowsSnap.portfolios[otherKey].staleStatus).toBe('failed')
    expect(invalidRowsSnap.portfolios[otherKey].staleReasons).toContain('holdings_unreadable')
    const savedAfterInvalid = await readMorningNoteSnapshot(MARKET_DATE)
    expect(savedAfterInvalid.portfolios.me.blocks.length).toBeGreaterThan(0)
    expect(savedAfterInvalid.portfolios[otherKey].staleStatus).toBe('failed')

    // Formatted qty ('1,000') succeeds instead of being flagged holdings_unreadable
    fs.writeFileSync(
      path.join(policyDir, 'latest.json'),
      JSON.stringify({
        holdings: [{ code: '9901', name: '測試甲', qty: '1,000', cost: '180', type: '股票' }],
      }),
      'utf8'
    )
    const formattedSnap = await runMorningNoteWorker({
      now: RUN_NOW,
      logger: { info: vi.fn(), warn: vi.fn() },
    })
    expect(formattedSnap.status).toBe('fresh')
    expect(formattedSnap.portfolios[otherKey].staleStatus).toBe('fresh')

    // Two rows with one unreadable ('—'): portfolio still renders fresh and discloses count only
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
    const partialSnap = await runMorningNoteWorker({
      now: RUN_NOW,
      logger: { info: vi.fn(), warn: vi.fn() },
    })
    expect(partialSnap.status).toBe('fresh')
    expect(partialSnap.portfolios[otherKey].staleStatus).toBe('fresh')
    const savedAfterPartial = await readMorningNoteSnapshot(MARKET_DATE)
    const partialText = renderFixedMarketNotePlainText(savedAfterPartial.portfolios[otherKey])
    expect(partialText).toContain('1 檔持股股數無法判讀，沒算進市值與損益。')
    expect(partialText).not.toContain('測試乙')
    expect(partialText).not.toContain('9902')
  })

  it('persists honest event-source failure copy in morning note snapshot without claiming no events', async () => {
    await seedCompleteStore()
    await writeDailyEventsSnapshot(makeDailyEventsSourcesFailedFixture(PREV_TRADING_DAY))

    const snap = await runMorningNoteWorker({
      now: RUN_NOW,
      logger: { info: vi.fn(), warn: vi.fn() },
    })
    expect(snap.status).toBe('fresh')

    const saved = await readMorningNoteSnapshot(MARKET_DATE)
    const plainText = renderFixedMarketNotePlainText(saved.portfolios.me)
    expect(plainText).toContain(
      '事件有來源沒抓到：主計總處、央行外匯存底、證交所除權息、財政部，可能有漏。'
    )
    expect(plainText).not.toContain('天沒有事件')
  })

  it('forwards newsCollectedAt and sameDayCorporateActions into fixed morning note snapshot', async () => {
    await seedCompleteStore()
    await writeDailyEventsSnapshot({
      generatedAt: '2026-12-22T16:10:00+08:00',
      events: [
        {
          date: PREV_TRADING_DAY,
          title: '台積電(2330) 除息',
          type: 'ex-dividend',
          stocks: ['2330'],
        },
      ],
      sourceStatus: { cbc: { status: 'ok', label: '央行' } },
    })
    const snap = await runMorningNoteWorker({
      now: RUN_NOW,
      logger: { info: vi.fn(), warn: vi.fn() },
    })
    expect(snap.status).toBe('fresh')
    const newsBlock = snap.portfolios.me.blocks.find((b) => b.id === 'news')
    expect(newsBlock.title).toContain('收到 ')
    const missingItems = snap.portfolios.me.blocks.find((b) => b.id === 'missing').items
    expect(missingItems.some((line) => line.includes('除息，漲跌和損益是跟除息前比的'))).toBe(true)
  })
})
