// @ts-check
// @vitest-environment node

import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const BUCKET = 'report-remote-gcs'
const BRAIN_KEY = 'strategy-brain.json'
const EVENTS_KEY = 'events.json'
const HOLDINGS_KEY = 'holdings.json'

const gcs = vi.hoisted(() => {
  const objects = new Map()
  const readErrors = new Map()
  const gcsDeleteMany = vi.fn()
  const gcsListPrefix = vi.fn()
  const gcsRead = vi.fn()
  const gcsReadWithVersion = vi.fn()
  const gcsWrite = vi.fn()
  const gcsWriteIfGeneration = vi.fn()
  let nextGeneration = 1

  function objectId(bucketName, key) {
    return `${bucketName}/${key}`
  }

  function normalizeGeneration(value) {
    const generation = String(value ?? nextGeneration).trim() || String(nextGeneration)
    const numeric = Number(generation)
    nextGeneration = Math.max(
      nextGeneration,
      Number.isFinite(numeric) ? numeric + 1 : nextGeneration + 1
    )
    return generation
  }

  function createTransientError(message = 'service unavailable') {
    const error = new Error(message)
    error.code = 503
    error.status = 503
    return error
  }

  function setObject(bucketName, key, payload, { generation, updatedAt } = {}) {
    objects.set(objectId(bucketName, key), {
      body: Buffer.from(JSON.stringify(payload)),
      contentType: 'application/json',
      generation: normalizeGeneration(generation),
      updatedAt: updatedAt || new Date().toISOString(),
    })
    readErrors.delete(objectId(bucketName, key))
  }

  function setReadError(bucketName, key, error) {
    readErrors.set(objectId(bucketName, key), error)
  }

  function readObject(bucketName, key) {
    const error = readErrors.get(objectId(bucketName, key))
    if (error) throw error
    const object = objects.get(objectId(bucketName, key))
    if (!object) return null
    return {
      body: Buffer.from(object.body),
      contentType: object.contentType,
      generation: object.generation,
    }
  }

  async function writeImpl(bucketName, key, body, opts = {}) {
    const generation = String(nextGeneration)
    nextGeneration += 1
    objects.set(objectId(bucketName, key), {
      body: Buffer.from(String(body)),
      contentType: opts.contentType || 'application/json',
      generation,
      updatedAt: new Date().toISOString(),
    })
    return { bucketName, key, generation }
  }

  function reset() {
    objects.clear()
    readErrors.clear()
    nextGeneration = 1
    gcsDeleteMany.mockReset()
    gcsDeleteMany.mockResolvedValue({ deletedKeys: [], missingKeys: [], failedKeys: [] })
    gcsListPrefix.mockReset()
    gcsListPrefix.mockResolvedValue({ items: [], cursor: null })
    gcsRead.mockReset()
    gcsRead.mockImplementation(async (bucketName, key) => readObject(bucketName, key))
    gcsReadWithVersion.mockReset()
    gcsReadWithVersion.mockImplementation(async (bucketName, key) => readObject(bucketName, key))
    gcsWrite.mockReset()
    gcsWrite.mockImplementation(writeImpl)
    gcsWriteIfGeneration.mockReset()
    gcsWriteIfGeneration.mockImplementation(writeImpl)
  }

  reset()

  return {
    createTransientError,
    gcsDeleteMany,
    gcsListPrefix,
    gcsRead,
    gcsReadWithVersion,
    gcsWrite,
    gcsWriteIfGeneration,
    reset,
    setObject,
    setReadError,
  }
})

vi.mock('../../api/_lib/gcs-storage.js', async (importOriginal) => ({
  ...(await importOriginal()),
  gcsDeleteMany: gcs.gcsDeleteMany,
  gcsListPrefix: gcs.gcsListPrefix,
  gcsRead: gcs.gcsRead,
  gcsReadWithVersion: gcs.gcsReadWithVersion,
  gcsWrite: gcs.gcsWrite,
  gcsWriteIfGeneration: gcs.gcsWriteIfGeneration,
}))

const { ANALYSIS_HISTORY_INDEX_KEY, buildAnalysisHistoryIndexPayload, getAnalysisHistoryKey } =
  await import('../../api/_lib/analysis-history-store.js')
const { createFlatDataPathResolver } = await import('../../api/_lib/hybrid-store.js')
const { writeLocalSidecar } = await import('../../api/_lib/local-json-store.js')
const { default: handler } = await import('../../api/report.js')
const { getTaipeiClock } = await import('../../src/lib/datetime.js')
const { resolveLastTradingDayKey } = await import('../../src/lib/market.js')

const originalCwd = process.cwd()
const originalEnv = {
  GCS_BUCKET_PRIVATE: process.env.GCS_BUCKET_PRIVATE,
  STORAGE_PRIMARY_BRAIN: process.env.STORAGE_PRIMARY_BRAIN,
  STORAGE_SHADOW_READ_BRAIN: process.env.STORAGE_SHADOW_READ_BRAIN,
  STORAGE_SHADOW_WRITE_BRAIN: process.env.STORAGE_SHADOW_WRITE_BRAIN,
  STORAGE_PRIMARY_PORTFOLIO_EVENTS: process.env.STORAGE_PRIMARY_PORTFOLIO_EVENTS,
  STORAGE_SHADOW_READ_PORTFOLIO_EVENTS: process.env.STORAGE_SHADOW_READ_PORTFOLIO_EVENTS,
  STORAGE_SHADOW_WRITE_PORTFOLIO_EVENTS: process.env.STORAGE_SHADOW_WRITE_PORTFOLIO_EVENTS,
  STORAGE_PRIMARY_PORTFOLIO_HOLDINGS: process.env.STORAGE_PRIMARY_PORTFOLIO_HOLDINGS,
  STORAGE_SHADOW_READ_PORTFOLIO_HOLDINGS: process.env.STORAGE_SHADOW_READ_PORTFOLIO_HOLDINGS,
  STORAGE_SHADOW_WRITE_PORTFOLIO_HOLDINGS: process.env.STORAGE_SHADOW_WRITE_PORTFOLIO_HOLDINGS,
  STORAGE_PRIMARY_ANALYSIS_HISTORY: process.env.STORAGE_PRIMARY_ANALYSIS_HISTORY,
  STORAGE_SHADOW_READ_ANALYSIS_HISTORY: process.env.STORAGE_SHADOW_READ_ANALYSIS_HISTORY,
  STORAGE_SHADOW_WRITE_ANALYSIS_HISTORY: process.env.STORAGE_SHADOW_WRITE_ANALYSIS_HISTORY,
  STORAGE_PRIMARY_CLOSE_PRICE: process.env.STORAGE_PRIMARY_CLOSE_PRICE,
  STORAGE_SHADOW_READ_CLOSE_PRICE: process.env.STORAGE_SHADOW_READ_CLOSE_PRICE,
  STORAGE_SHADOW_WRITE_CLOSE_PRICE: process.env.STORAGE_SHADOW_WRITE_CLOSE_PRICE,
  CLOSE_PRICE_DATA_DIR: process.env.CLOSE_PRICE_DATA_DIR,
}

function restoreEnv() {
  for (const [key, value] of Object.entries(originalEnv)) {
    if (value === undefined) delete process.env[key]
    else process.env[key] = value
  }
}

function localPathForKey(key) {
  return createFlatDataPathResolver(path.join(process.cwd(), 'data'))(key)
}

async function writeLocalPayload(key, payload) {
  const filePath = localPathForKey(key)
  await mkdir(path.dirname(filePath), { recursive: true })
  await writeFile(filePath, JSON.stringify(payload, null, 2), 'utf8')
  return filePath
}

async function writeCorruptLocalPayload(key) {
  const filePath = localPathForKey(key)
  await mkdir(path.dirname(filePath), { recursive: true })
  await writeFile(filePath, '{not-json', 'utf8')
  return filePath
}

async function writeSidecar(key, { remoteGeneration = '7', updatedAt } = {}) {
  await writeLocalSidecar(localPathForKey(key), {
    remoteBackend: 'gcs',
    remoteGeneration,
    updatedAt: updatedAt || '2026-06-16T01:02:03.000Z',
    gcsKey: key,
    bucketName: BUCKET,
  })
}

function createMockResponse() {
  return {
    headers: {},
    payload: null,
    statusCode: 200,
    end() {},
    send(payload) {
      this.payload = payload
      return payload
    },
    setHeader(key, value) {
      this.headers[key] = value
    },
    status(code) {
      this.statusCode = code
      return this
    },
  }
}

async function callReport() {
  const res = createMockResponse()
  await handler({ method: 'GET', query: {}, headers: {} }, res)
  return res
}

function buildBrain(overrides = {}) {
  return {
    stats: { totalAnalyses: 3, hitRate: '67%' },
    lastUpdate: '2026-06-16',
    rules: ['只買看得懂的'],
    commonMistakes: ['追高'],
    lessons: [{ date: '2026-06-15', text: '按規則減碼' }],
    ...overrides,
  }
}

function buildHoldings(overrides = {}) {
  return [
    {
      name: '台積電',
      code: '2330',
      type: 'stock',
      qty: 10,
      cost: 900,
      price: 1000,
      value: 10000,
      pnl: 1000,
      pct: 11.11,
      ...overrides,
    },
  ]
}

function buildEvents() {
  return [
    {
      date: '2026-06-15',
      title: '法說會',
      pred: 'up',
      status: 'past',
      correct: true,
      actualNote: '收盤上漲',
    },
    {
      date: '2026-06-20',
      title: '除息',
      pred: 'flat',
      status: 'pending',
      correct: null,
      predReason: '等待價量確認',
    },
  ]
}

function buildHistoryReport(overrides = {}) {
  return {
    id: 7101,
    date: '2026/06/16',
    time: '14:30',
    generatedAt: '2026-06-16T06:30:00.000Z',
    totalTodayPnl: 1234,
    aiInsight: '遠端週報 insight',
    ...overrides,
  }
}

/**
 * The page now values close-eligible holdings against the latest close-price snapshot resolved
 * through the canonical trading-day resolver, so the fixtures that render holdings numbers need a
 * snapshot under today's requested trading day (real clock — these tests do not freeze time).
 */
// The suite clock is frozen on a complete trading day, post-close, so the requested trading day
// is deterministic (2026-06-12 Fri) and never depends on the wall clock or the holiday calendar's
// coverage window.
const FROZEN_CLOCK = '2026-06-12T15:00:00.000+08:00'

function requestedTradingDay() {
  return resolveLastTradingDayKey(getTaipeiClock(new Date()).marketDate)
}

function seedTodayClose(
  prices = { 2330: { close: 1000, ts: 't', exchange: 'TSE' } },
  payloadDate = null
) {
  const date = requestedTradingDay()
  gcs.setObject(
    BUCKET,
    `close-price/${date}.json`,
    {
      date: payloadDate || date,
      asOf: `${date}T13:30:00+08:00`,
      basis: 'shioaji-raw',
      prices,
      // the S0 shape a pre-2026-06-18 collector wrote (READ is a finite shape union, HPI §2.2 v12)
      meta: {
        source: 'shioaji',
        sourceUniverse: 'tracked-stocks',
        collector: 'shioaji_close.py',
        collectedAt: `${date}T14:00:00.000Z`,
        universeCount: Object.keys(prices).length,
        priceCount: Object.keys(prices).length,
        errorCount: 0,
        readOnly: { SHIOAJI_READONLY: 'true', SHIOAJI_ALLOW_ORDER: 'false' },
      },
    },
    { generation: '40' }
  )
  return date
}

function seedRemoteHistory(report = buildHistoryReport()) {
  gcs.setObject(
    BUCKET,
    ANALYSIS_HISTORY_INDEX_KEY,
    buildAnalysisHistoryIndexPayload([report], {
      now: new Date('2026-06-16T07:00:00.000Z'),
    }),
    { generation: '30' }
  )
  gcs.setObject(BUCKET, getAnalysisHistoryKey(report), report, { generation: '31' })
}

describe('api/report remote GCS store reads', () => {
  let tempDir = null

  beforeEach(async () => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date(FROZEN_CLOCK))
    gcs.reset()
    tempDir = await mkdtemp(path.join(os.tmpdir(), 'report-remote-gcs-'))
    process.chdir(tempDir)
    vi.stubEnv('STORAGE_LOCAL_DATA_DIR', '')
    process.env.GCS_BUCKET_PRIVATE = BUCKET
    process.env.STORAGE_PRIMARY_BRAIN = 'gcs'
    process.env.STORAGE_SHADOW_READ_BRAIN = 'false'
    process.env.STORAGE_SHADOW_WRITE_BRAIN = 'false'
    process.env.STORAGE_PRIMARY_PORTFOLIO_EVENTS = 'gcs'
    process.env.STORAGE_SHADOW_READ_PORTFOLIO_EVENTS = 'false'
    process.env.STORAGE_SHADOW_WRITE_PORTFOLIO_EVENTS = 'false'
    process.env.STORAGE_PRIMARY_PORTFOLIO_HOLDINGS = 'gcs'
    process.env.STORAGE_SHADOW_READ_PORTFOLIO_HOLDINGS = 'false'
    process.env.STORAGE_SHADOW_WRITE_PORTFOLIO_HOLDINGS = 'false'
    process.env.STORAGE_PRIMARY_ANALYSIS_HISTORY = 'gcs'
    process.env.STORAGE_SHADOW_READ_ANALYSIS_HISTORY = 'false'
    process.env.STORAGE_SHADOW_WRITE_ANALYSIS_HISTORY = 'false'
    process.env.STORAGE_PRIMARY_CLOSE_PRICE = 'gcs'
    process.env.STORAGE_SHADOW_READ_CLOSE_PRICE = 'false'
    process.env.STORAGE_SHADOW_WRITE_CLOSE_PRICE = 'false'
    process.env.CLOSE_PRICE_DATA_DIR = path.join(tempDir, 'close-price')
    seedTodayClose()
    vi.spyOn(console, 'warn').mockImplementation(() => {})
  })

  afterEach(async () => {
    vi.unstubAllEnvs()
    vi.useRealTimers()
    process.chdir(originalCwd)
    restoreEnv()
    if (tempDir) await rm(tempDir, { recursive: true, force: true })
    tempDir = null
    vi.restoreAllMocks()
  })

  it('serves all report sections from successful remote GCS reads without a degraded banner', async () => {
    gcs.setObject(BUCKET, BRAIN_KEY, buildBrain(), { generation: '10' })
    gcs.setObject(BUCKET, EVENTS_KEY, buildEvents(), { generation: '11' })
    gcs.setObject(BUCKET, HOLDINGS_KEY, buildHoldings(), { generation: '12' })
    seedRemoteHistory()

    const res = await callReport()

    expect(res.statusCode).toBe(200)
    expect(res.payload).toContain('投資組合總覽')
    expect(res.payload).toContain('台積電(2330)')
    expect(res.payload).toContain('策略大腦')
    expect(res.payload).toContain('累計分析：3 次')
    expect(res.payload).toContain('事件預測')
    expect(res.payload).toContain('法說會')
    expect(res.payload).toContain('近 7 日分析')
    expect(res.payload).toContain('遠端週報 insight')
    expect(res.payload).not.toContain('部分資料暫以最近成功快取顯示')
  })

  it('renders an all-missing daily P&L as honest missing data, not 損益+null', async () => {
    // generate-daily-analysis persists `totalTodayPnl: null` when every holding
    // lacks a quote, deliberately refusing to fabricate a complete-looking 0.
    // `null >= 0` is true, so the unguarded renderer turned that canonical record
    // into 損益+null on the weekly material page.
    gcs.setObject(BUCKET, BRAIN_KEY, buildBrain(), { generation: '10' })
    gcs.setObject(BUCKET, EVENTS_KEY, buildEvents(), { generation: '11' })
    gcs.setObject(BUCKET, HOLDINGS_KEY, buildHoldings(), { generation: '12' })
    seedRemoteHistory(buildHistoryReport({ totalTodayPnl: null }))

    const res = await callReport()

    expect(res.statusCode).toBe(200)
    expect(res.payload).toContain('損益—（資料缺失）')
    expect(res.payload).not.toContain('損益+null')
    expect(res.payload).not.toContain('損益null')
    expect(res.payload).not.toContain('損益undefined')
  })

  it('still prints a real zero daily P&L as a number', async () => {
    // The guard must not swallow a genuine 0 — that is a measured value, not missing.
    gcs.setObject(BUCKET, BRAIN_KEY, buildBrain(), { generation: '10' })
    gcs.setObject(BUCKET, EVENTS_KEY, buildEvents(), { generation: '11' })
    gcs.setObject(BUCKET, HOLDINGS_KEY, buildHoldings(), { generation: '12' })
    seedRemoteHistory(buildHistoryReport({ totalTodayPnl: 0 }))

    const res = await callReport()

    expect(res.payload).toContain('損益+0')
    expect(res.payload).not.toContain('資料缺失')
  })

  it('PD-93 A1: surfaces legacy missing coverage (all-missing and partial) on report HTML', async () => {
    gcs.setObject(BUCKET, BRAIN_KEY, buildBrain(), { generation: '10' })
    gcs.setObject(BUCKET, EVENTS_KEY, buildEvents(), { generation: '11' })
    gcs.setObject(BUCKET, HOLDINGS_KEY, buildHoldings(), { generation: '12' })
    seedRemoteHistory(
      buildHistoryReport({
        date: '2026/05/07',
        totalTodayPnl: 0,
        changes: Array.from({ length: 20 }, (_, i) => ({
          code: String(2300 + i),
          todayPnl: null,
        })),
      })
    )

    const resAllMissing = await callReport()
    expect(resAllMissing.payload).toContain('損益—（資料缺失：20 檔今日無報價，未計入）')

    seedRemoteHistory(
      buildHistoryReport({
        date: '2026/05/06',
        totalTodayPnl: 1700,
        changes: Array.from({ length: 20 }, (_, i) => ({
          code: String(2300 + i),
          todayPnl: i < 5 ? null : 110,
        })),
      })
    )

    const resPartial = await callReport()
    expect(resPartial.payload).toContain('損益+1700（5 檔今日無報價，未計入）')
  })

  it('separates generation time, valuation as-of and storage provenance — three different facts', async () => {
    // `price`/`value`/`pnl`/`pct` are baked into the stored holdings object at an unknown date.
    // On jcv-dev the stored object was last written 2026-07-17 while the page printed only that
    // day's generation date, so a five-week-old snapshot read as current material. The page now
    // re-prices against the resolved close-price snapshot (integration path: real close-price
    // store schema through the GCS mock) and says which fact is which.
    gcs.setObject(BUCKET, BRAIN_KEY, buildBrain(), { generation: '10' })
    gcs.setObject(BUCKET, EVENTS_KEY, buildEvents(), { generation: '11' })
    gcs.setObject(BUCKET, HOLDINGS_KEY, buildHoldings(), { generation: '12' })
    seedRemoteHistory()
    const date = seedTodayClose({ 2330: { close: 1234, ts: 't', exchange: 'TSE' } })

    const res = await callReport()

    expect(res.statusCode).toBe(200)
    expect(res.headers['x-report-data-status']).toBe('ok')
    expect(res.payload).toContain('生成時間：')
    expect(date).toBe('2026-06-12')
    expect(res.payload).toContain('持股估值價格截至：2026-06-12(週五) 收盤')
    expect(res.payload).toContain('口徑 shioaji-raw · 覆蓋 1/1 檔')
    expect(res.payload).toMatch(/<td>1234<\/td>/)
    expect(res.payload).not.toMatch(/<td>1000<\/td>/)
    expect(res.payload).toContain('持股清單資料日：未知')
    expect(res.payload).toContain('持股資料儲存層觀測時間（非市場截至日）')
    // The storage timestamp is never dressed up as a market date.
    expect(res.payload).not.toContain('持股快照寫入時間')
  })

  it('refuses a close object whose payload.date is not its key date — invalid-snapshot, no valuation', async () => {
    // hybrid-store validates on write only; an object stored under 2026-06-12 that says it is
    // 2026-06-05 must not be priced as Friday. Read path through the real GCS mock.
    gcs.setObject(BUCKET, HOLDINGS_KEY, buildHoldings(), { generation: '12' })
    seedTodayClose({ 2330: { close: 1234, ts: 't', exchange: 'TSE' } }, '2026-06-05')

    const res = await callReport()

    expect(res.statusCode).toBe(200)
    expect(res.headers['x-report-data-status']).toBe('invalid-snapshot')
    expect(res.payload).toContain('狀態：invalid-snapshot')
    expect(res.payload).not.toContain('持股估值價格截至')
    expect(res.payload).not.toMatch(/<td>1234<\/td>|<td>1000<\/td>/)
    expect(res.payload).not.toContain('投資組合總覽')
  })

  it('refuses a close object that fails the store schema at read time', async () => {
    gcs.setObject(BUCKET, HOLDINGS_KEY, buildHoldings(), { generation: '12' })
    // missing `ts`/`exchange` on the price row — assertClosePricePayload rejects it
    seedTodayClose({ 2330: { close: 1234 } })

    const res = await callReport()

    expect(res.headers['x-report-data-status']).toBe('invalid-snapshot')
    expect(res.payload).not.toMatch(/<td>1234<\/td>/)
  })

  it('renders dual missing price and cost honestly in the HTML report', async () => {
    // A snapshot exists for the requested day but does not carry 2330 → the row is 無收盤價.
    seedTodayClose({ 1503: { close: 241.5, ts: 't', exchange: 'TSE' } })
    gcs.setObject(
      BUCKET,
      HOLDINGS_KEY,
      buildHoldings({
        cost: null,
        price: null,
        value: null,
        pnl: null,
        pct: null,
      })
    )

    const res = await callReport()

    expect(res.statusCode).toBe(200)
    expect(res.payload).toContain('<td>資料缺失</td><td>無收盤價</td>')
    expect(res.payload).toContain('其中 1 檔也缺成本')
    expect(res.payload).not.toContain('>null<')
  })

  it('serves last-good brain and holdings on transient GCS failures with a degraded banner', async () => {
    const cachedBrain = buildBrain({ rules: ['last-good rule'] })
    const cachedHoldings = buildHoldings({ name: '快取持倉', code: '9999' })
    await writeLocalPayload(BRAIN_KEY, cachedBrain)
    await writeSidecar(BRAIN_KEY, {
      remoteGeneration: '21',
      updatedAt: '2026-06-16T01:00:00.000Z',
    })
    await writeLocalPayload(HOLDINGS_KEY, cachedHoldings)
    await writeSidecar(HOLDINGS_KEY, {
      remoteGeneration: '22',
      updatedAt: '2026-06-16T02:00:00.000Z',
    })

    gcs.setReadError(BUCKET, BRAIN_KEY, gcs.createTransientError('brain timeout'))
    gcs.setReadError(BUCKET, HOLDINGS_KEY, gcs.createTransientError('holdings timeout'))
    gcs.setObject(BUCKET, EVENTS_KEY, buildEvents(), { generation: '23' })
    seedRemoteHistory(buildHistoryReport({ id: 7102, aiInsight: 'history still remote' }))

    const res = await callReport()

    expect(res.statusCode).toBe(200)
    expect(res.payload).toContain('部分資料暫以最近成功快取顯示')
    expect(res.payload).toContain('GCS 短暫不可用')
    expect(res.payload).toContain('2026-06-16T01:00:00.000Z')
    expect(res.payload).toContain('快取持倉(9999)')
    expect(res.payload).toContain('last-good rule')
    expect(res.payload).toContain('history still remote')
  })

  it('treats clean misses as normal empty report state without a degraded banner', async () => {
    const res = await callReport()

    expect(res.statusCode).toBe(200)
    expect(res.payload).toContain('持倉明細')
    expect(res.payload).toContain('（尚未同步）')
    expect(res.payload).toContain('策略大腦')
    expect(res.payload).toContain('（尚未建立）')
    expect(res.payload).not.toContain('部分資料暫以最近成功快取顯示')
  })

  it('keeps the report at 200 when a degraded section has corrupt local JSON', async () => {
    await writeCorruptLocalPayload(BRAIN_KEY)
    gcs.setReadError(BUCKET, BRAIN_KEY, gcs.createTransientError('brain timeout'))
    gcs.setObject(BUCKET, EVENTS_KEY, buildEvents(), { generation: '41' })
    gcs.setObject(BUCKET, HOLDINGS_KEY, buildHoldings(), { generation: '42' })
    seedRemoteHistory(buildHistoryReport({ id: 7201, aiInsight: 'history survived corrupt brain' }))

    const res = await callReport()

    expect(res.statusCode).toBe(200)
    expect(res.payload).toContain('GCS 短暫不可用')
    expect(res.payload).toContain('台積電(2330)')
    expect(res.payload).toContain('法說會')
    expect(res.payload).toContain('history survived corrupt brain')
    expect(res.payload).toContain('策略大腦')
    expect(res.payload).toContain('（尚未建立）')
    expect(res.payload).not.toContain('錯誤:')
  })

  it('skips malformed history index entries and still renders valid records', async () => {
    const malformedRef = {
      id: 9999,
      generatedAt: '2026-06-17T06:45:00.000Z',
      aiInsight: 'malformed entry should not render',
    }
    const validReport = buildHistoryReport({
      id: 7202,
      generatedAt: '2026-06-16T06:30:00.000Z',
      aiInsight: 'valid history still renders',
    })

    gcs.setObject(BUCKET, BRAIN_KEY, buildBrain(), { generation: '51' })
    gcs.setObject(BUCKET, EVENTS_KEY, buildEvents(), { generation: '52' })
    gcs.setObject(BUCKET, HOLDINGS_KEY, buildHoldings(), { generation: '53' })
    gcs.setObject(
      BUCKET,
      ANALYSIS_HISTORY_INDEX_KEY,
      buildAnalysisHistoryIndexPayload([malformedRef, validReport], {
        now: new Date('2026-06-16T07:00:00.000Z'),
      }),
      { generation: '54' }
    )
    gcs.setObject(BUCKET, getAnalysisHistoryKey(validReport), validReport, { generation: '55' })

    const res = await callReport()

    expect(res.statusCode).toBe(200)
    expect(res.payload).toContain('近 7 日分析')
    expect(res.payload).toContain('valid history still renders')
    expect(res.payload).not.toContain('malformed entry should not render')
    expect(res.payload).not.toContain('錯誤:')
  })

  it('uses a no-cache degraded banner when transient GCS failures have no local cache', async () => {
    gcs.setReadError(BUCKET, BRAIN_KEY, gcs.createTransientError('brain timeout'))
    gcs.setReadError(BUCKET, EVENTS_KEY, gcs.createTransientError('events timeout'))
    gcs.setReadError(BUCKET, HOLDINGS_KEY, gcs.createTransientError('holdings timeout'))
    gcs.setReadError(
      BUCKET,
      ANALYSIS_HISTORY_INDEX_KEY,
      gcs.createTransientError('history index timeout')
    )

    const res = await callReport()

    expect(res.statusCode).toBe(200)
    expect(res.payload).toContain('資料暫時無法載入（GCS 短暫不可用），請稍後重整')
    expect(res.payload).not.toContain('快取')
    expect(res.payload).toContain('（尚未同步）')
    expect(res.payload).toContain('（尚未建立）')
    expect(res.payload).not.toContain('錯誤:')
  })
})
