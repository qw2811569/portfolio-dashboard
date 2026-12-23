// @vitest-environment node
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  LEGACY_EVENTS_KEY,
  LEGACY_HOLDINGS_KEY,
  portfolioHoldingsStore,
  readBrainObjectWithMeta,
  writeBrainObject,
} from '../../../api/_lib/brain-store.js'
import { writeChipsSnapshot } from '../../../api/_lib/chips-snapshot-store.js'
import { writeClosePrices } from '../../../api/_lib/close-price-store.js'
import { writeDailyEventsSnapshot } from '../../../api/_lib/daily-events-store.js'
import {
  readRecentAnalysisHistory,
  saveAnalysisHistoryReport,
} from '../../../api/_lib/analysis-history.js'
import { loadFixedMarketNoteData } from '../../../api/_lib/fixed-market-note-data.js'
import { writeNewsFeed } from '../../../api/_lib/news-feed-store.js'
import { writeValuationSnapshot } from '../../../api/_lib/valuation-store.js'
import {
  generateDailyAnalyses,
  generateFixedDailyAnalysisForPortfolio,
} from '../../../api/cron/generate-daily-analysis.js'
import { confirmDailyReports } from '../../../api/cron/confirm-daily-report.js'
import { buildFixedMarketNote } from '../../../src/lib/fixedMarketNote.js'
import { normalizeDailyReportEntry } from '../../../src/lib/reportUtils.js'
import { composeDailyReportRitual } from '../../../src/lib/dailyReportComposer.js'
import { isFixedFormatDailyReport } from '../../../src/lib/fixedClosingReport.js'

let dataDir
let origHome

const HOLDINGS = [
  { code: '2330', name: '台積電', qty: 1000, cost: 900, type: '股票' },
  { code: '2317', name: '鴻海', qty: 2000, cost: 180, type: '股票' },
  { code: '2454', name: '聯發科', qty: 1000, cost: 1200, type: '股票' },
]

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

async function seedFullDay(date, prevDate, { includeTodayChips = true } = {}) {
  await portfolioHoldingsStore.write(LEGACY_HOLDINGS_KEY, HOLDINGS)
  await writeClosePrices(
    date,
    buildClosePayload(date, {
      2330: { close: 1020, previousClose: 1000 },
      2317: { close: 190, previousClose: 185 },
      2454: { close: 1180, previousClose: 1200 },
    })
  )
  await writeChipsSnapshot(prevDate, {
    date: prevDate,
    generatedAt: `${prevDate}T14:00:00Z`,
    holdings: {
      2330: { verdict: '中性', reason: '量縮' },
      2317: { verdict: '偏多', reason: '投信買' },
      2454: { verdict: '中性', reason: '觀望' },
    },
  })
  if (includeTodayChips) {
    await writeChipsSnapshot(date, {
      date,
      generatedAt: `${date}T14:00:00Z`,
      holdings: {
        2330: { verdict: '外資買超', reason: '連 3 買' },
        2317: { verdict: '偏多', reason: '續抱' },
        2454: { verdict: '中性', reason: '量縮' },
      },
    })
  }
  await writeValuationSnapshot('2330', {
    code: '2330',
    computedAt: `${date}T00:15:00Z`,
    confidence: 'high',
    lowerBound: 800,
    upperBound: 1000,
  })
  await writeNewsFeed({
    collectedAt: `${date}T10:00:00Z`,
    items: [
      {
        title: '台積電先進製程產能滿載',
        link: 'https://example.com/tsmc-20261223',
        qualityTier: 'clean',
        publishedAt: `${date}T09:00:00+08:00`,
        relatedStocks: ['2330'],
        source: '經濟日報',
      },
    ],
  })
  await writeDailyEventsSnapshot({
    generatedAt: `${date}T08:10:00Z`,
    events: [
      {
        date: '2026-12-24',
        title: '法說會',
        impact: 'HIGH',
        stocks: ['2330'],
      },
    ],
  })
}

beforeEach(() => {
  dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'pd59-fixed-closing-'))
  origHome = process.env.HOME
  vi.stubEnv('HOME', dataDir)
  vi.stubEnv('PD_STORAGE_LOCAL_ONLY', '1')
  vi.stubEnv('STORAGE_LOCAL_DATA_DIR', dataDir)
  vi.stubEnv('AI_API_KEY', '')
  vi.stubEnv('ANTHROPIC_API_KEY', '')
  vi.stubGlobal(
    'fetch',
    vi.fn(async () => {
      throw new Error('network disabled in fixed closing test')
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

describe('fixed-format closing analysis end-to-end (offline, no AI key)', () => {
  it('runs real writers -> closing generation -> history read -> UI ritual without AI or network', async () => {
    await seedFullDay('2026-12-23', '2026-12-22')
    const now = new Date('2026-12-23T22:35:00+08:00')

    const summary = await generateDailyAnalyses({
      now,
      token: '',
      loadActivePortfolioIdsFn: async () => ['me'],
      loadLatestSnapshot: async () => ({ resolvedDate: '2026-12-23', storage: {} }),
      logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
    })

    expect(summary.failed).toBe(0)
    expect(summary.generated).toBe(1)
    expect(summary.results[0]).toMatchObject({
      portfolioId: 'me',
      status: 'generated',
      reportFormat: 'fixed',
      dataDate: '2026-12-23',
      analysisStatus: 'succeeded',
    })

    const history = await readRecentAnalysisHistory()
    expect(history).toHaveLength(1)
    const stored = normalizeDailyReportEntry(history[0])
    expect(isFixedFormatDailyReport(stored)).toBe(true)
    expect(stored.analysisStage).toBe('t1-confirmed')
    expect(stored.aiInsight).toBe('')
    expect(stored.predictionScores).toBeNull()
    expect(stored.hitRate).toBeNull()
    expect(stored.confidence).toBeNull()
    expect(stored.stockSignalMeta).toBeNull()
    expect(stored.stockBreakdownRows).toEqual([])
    expect(stored.fixedMarketNote?.kind).toBe('closing')
    expect(stored.plainText).toContain('沒有用 AI')

    const ritual = composeDailyReportRitual({
      dailyReport: stored,
      analysisHistory: history,
      holdings: HOLDINGS,
    })
    expect(ritual.holdingActions).toEqual([])
    expect(ritual.canShowHitRate).toBe(false)
    expect(ritual.copyText).toContain('沒有用 AI')
    expect(fetch).not.toHaveBeenCalled()
  })

  it('produces identical 3 stats and top-6 movers ranking for closing day D and morning day D+1', async () => {
    await seedFullDay('2026-12-23', '2026-12-22')
    const closingData = await loadFixedMarketNoteData({
      portfolioKey: 'me',
      targetDate: '2026-12-23',
      kind: 'closing',
    })
    const morningData = await loadFixedMarketNoteData({
      portfolioKey: 'me',
      targetDate: '2026-12-24',
      kind: 'morning',
    })
    expect(closingData.ok).toBe(true)
    expect(morningData.ok).toBe(true)
    expect(closingData.dataDate).toBe(morningData.dataDate)

    const closingNote = buildFixedMarketNote({ kind: 'closing', ...closingData })
    const morningNote = buildFixedMarketNote({ kind: 'morning', ...morningData })

    const closingStats = closingNote.blocks.find((b) => b.id === 'stats')
    const morningStats = morningNote.blocks.find((b) => b.id === 'stats')
    expect(closingStats).toEqual(morningStats)

    const closingTop = closingNote.blocks.find((b) => b.id === 'top-movers')
    const morningTop = morningNote.blocks.find((b) => b.id === 'top-movers')
    expect(closingTop).toEqual(morningTop)
  })

  it('degrades to t0-preliminary with stop-date when today chips are missing, then upgrades offline on confirm', async () => {
    await seedFullDay('2026-12-23', '2026-12-22', { includeTodayChips: false })

    const gen = await generateDailyAnalyses({
      now: new Date('2026-12-23T22:35:00+08:00'),
      token: '',
      loadActivePortfolioIdsFn: async () => ['me'],
      loadLatestSnapshot: async () => ({ resolvedDate: '2026-12-23', storage: {} }),
      logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
    })
    expect(gen.results[0]).toMatchObject({ status: 'generated', analysisStatus: 'partial' })

    const beforeHistory = await readRecentAnalysisHistory()
    const prelim = beforeHistory[0]
    expect(prelim.analysisStage).toBe('t0-preliminary')
    const missingBlock = prelim.fixedMarketNote.blocks.find((b) => b.id === 'missing')
    expect(missingBlock.items.join('\n')).toContain('盤後籌碼停在 12/22')

    // Confirm before chips land -> stays t0 offline
    const stillT0 = await confirmDailyReports({
      now: new Date('2026-12-23T22:45:00+08:00'),
      token: '',
      loadActivePortfolioIdsFn: async () => ['me'],
      logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
    })
    expect(stillT0.results[0]).toMatchObject({ status: 'still_t0', reason: 'datasets_not_ready' })

    // Chips finish arriving before 22:55 confirm
    await writeChipsSnapshot('2026-12-23', {
      date: '2026-12-23',
      generatedAt: '2026-12-23T14:50:00Z',
      holdings: {
        2330: { verdict: '外資買超', reason: '連 3 買' },
        2317: { verdict: '偏多', reason: '續抱' },
        2454: { verdict: '中性', reason: '量縮' },
      },
    })
    const confirmed = await confirmDailyReports({
      now: new Date('2026-12-23T22:55:00+08:00'),
      token: '',
      loadActivePortfolioIdsFn: async () => ['me'],
      logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
    })
    expect(confirmed.results[0]).toMatchObject({ status: 'upgraded', reason: 'confirmed' })

    const afterHistory = await readRecentAnalysisHistory()
    const upgraded = afterHistory.find((r) => r.analysisStage === 't1-confirmed')
    expect(upgraded).toBeDefined()
    expect(upgraded.reportFormat).toBe('fixed')
    expect(fetch).not.toHaveBeenCalled()
  })

  it('falls back to current holdings with explicit stop-date when daily-snapshot is missing or stale', async () => {
    await seedFullDay('2026-12-23', '2026-12-22')

    const staleSnapSummary = await generateDailyAnalyses({
      now: new Date('2026-12-23T22:35:00+08:00'),
      token: '',
      loadActivePortfolioIdsFn: async () => ['me'],
      loadLatestSnapshot: async () => ({ resolvedDate: '2026-12-18', storage: {} }),
      logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
    })
    expect(staleSnapSummary.generated).toBe(1)

    const [report] = await readRecentAnalysisHistory()
    expect(report.snapshotAvailable).toBe(false)
    expect(report.holdingsSource).toBe('current-holdings-fallback')
    const missingBlock = report.fixedMarketNote.blocks.find((b) => b.id === 'missing')
    expect(missingBlock.items.join('\n')).toContain('持倉快照停在 12/18')
  })

  it('refuses to save a walked-back prior day close price as today', async () => {
    // Only 2026-12-22 exists, today is 2026-12-23
    await portfolioHoldingsStore.write(LEGACY_HOLDINGS_KEY, HOLDINGS)
    await writeClosePrices(
      '2026-12-22',
      buildClosePayload('2026-12-22', {
        2330: { close: 1000, previousClose: 990 },
      })
    )

    const result = await generateFixedDailyAnalysisForPortfolio('me', {
      now: new Date('2026-12-23T22:35:00+08:00'),
      history: [],
      logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
    })
    expect(result).toMatchObject({
      portfolioId: 'me',
      status: 'skipped',
      reason: 'close_price_not_today',
      expectedDataDate: '2026-12-23',
      lastCloseDate: '2026-12-22',
    })
    expect(await readRecentAnalysisHistory()).toEqual([])
  })

  it('is deterministic on same-day rerun and refuses to overwrite a better existing report', async () => {
    await seedFullDay('2026-12-23', '2026-12-22')
    const logger = { info: vi.fn(), warn: vi.fn(), error: vi.fn() }

    await generateDailyAnalyses({
      now: new Date('2026-12-23T22:35:00+08:00'),
      token: '',
      loadActivePortfolioIdsFn: async () => ['me'],
      loadLatestSnapshot: async () => ({ resolvedDate: '2026-12-23', storage: {} }),
      logger,
    })
    const firstHistory = await readRecentAnalysisHistory()
    const rerun = await generateDailyAnalyses({
      now: new Date('2026-12-23T22:40:00+08:00'),
      token: '',
      loadActivePortfolioIdsFn: async () => ['me'],
      loadLatestSnapshot: async () => ({ resolvedDate: '2026-12-23', storage: {} }),
      logger,
    })
    expect(rerun.results[0]).toMatchObject({
      status: 'skipped',
      reason: 'already_generated',
      reportId: firstHistory[0].id,
    })

    // A legacy AI report on the same day must not be overwritten by a fixed rerun.
    const aiReport = {
      id: Date.parse('2026-12-23T22:45:00+08:00'),
      date: '2026/12/23',
      marketDate: '2026-12-23',
      time: '22:45',
      aiInsight: '完整舊版 AI 收盤分析',
      analysisStatus: 'succeeded',
      analysisStage: 't1-confirmed',
      aiError: null,
    }
    await saveAnalysisHistoryReport(aiReport)
    const afterAi = await readRecentAnalysisHistory()
    const guardResult = await generateFixedDailyAnalysisForPortfolio('me', {
      now: new Date('2026-12-23T22:50:00+08:00'),
      history: afterAi,
      logger,
    })
    expect(guardResult).toMatchObject({
      status: 'skipped',
      reason: 'existing_report_better',
    })
  })

  it.each([
    ['2026-12-25', 'market_holiday'],
    ['2027-01-01', 'market_holiday'],
    ['2026-12-26', 'weekend'],
    ['2026-10-23', 'market_holiday'],
  ])('skips closed market date %s (%s)', async (date, expectedReason) => {
    const summary = await generateDailyAnalyses({
      now: new Date(`${date}T22:35:00+08:00`),
      token: '',
      loadActivePortfolioIdsFn: async () => ['me'],
      logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
    })
    expect(summary.processed).toBe(0)
    expect(summary.skipped).toBe(1)
    expect(summary.results[0].reason).toMatch(
      expectedReason === 'market_holiday' ? /market_holiday|market_closed_day/ : /weekend/
    )
  })

  it('never mutates pending events or prediction correctness in events store', async () => {
    await seedFullDay('2026-12-23', '2026-12-22')
    const eventsBefore = [
      {
        id: 'evt-1',
        date: '2026-12-24',
        title: '台積電法說',
        status: 'pending',
        pred: 'up',
        correct: null,
      },
      {
        id: 'evt-2',
        date: '2026-12-20',
        title: '鴻海營收',
        status: 'past',
        pred: 'up',
        correct: true,
      },
    ]
    await writeBrainObject(LEGACY_EVENTS_KEY, eventsBefore)

    await generateDailyAnalyses({
      now: new Date('2026-12-23T22:35:00+08:00'),
      token: '',
      loadActivePortfolioIdsFn: async () => ['me'],
      loadLatestSnapshot: async () => ({ resolvedDate: '2026-12-23', storage: {} }),
      logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
    })

    const eventsAfter = await readBrainObjectWithMeta(LEGACY_EVENTS_KEY)
    expect(eventsAfter.payload).toEqual(eventsBefore)
  })
})
