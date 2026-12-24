// @ts-check
/**
 * HA 12/24 suspended close-price consumer regression suite.
 *
 * Writes a real partial snapshot produced by `collectClosePrices` (20 public
 * TW codes with 2454 carrying a prior-session timestamp → 19 prices written,
 * `meta.noDataSkipCodes: ['2454']`) to a temporary local directory, then reads
 * it back across every close-price consumer to prove none crashes, fabricates
 * a 0 price, or treats the suspended stock as delisted.
 */
import { writeFile } from 'node:fs/promises'
import { mkdtemp, rm } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { LEGACY_HOLDINGS_KEY, portfolioHoldingsStore } from '../../api/_lib/brain-store.js'
import { certifyClosePriceCandidate } from '../../api/_lib/close-price-read-guard.js'
import {
  assertClosePricePayload,
  readClosePrices,
  readClosePricesWithHash,
  readClosePricesWithMeta,
  writeClosePrices,
} from '../../api/_lib/close-price-store.js'
import { loadFixedMarketNoteData } from '../../api/_lib/fixed-market-note-data.js'
import {
  CALC_VERSION,
  HASH_SCHEMA,
  POLICY,
  build as buildHpiRecord,
} from '../../api/_lib/holdings-price-index-record.js'
import { priceSnapshotView } from '../../api/_lib/hpi-runner/envelope.js'
import { realSources } from '../../api/_lib/hpi-runner/sources.js'
import { hashRecord } from '../../api/_lib/jcs.js'
import { handler as closePriceHandler } from '../../api/close-price.js'
import { collectClosePrices } from '../../api/cron/collect-close.js'
import {
  collectValuationSnapshots,
  resolveValuationCurrentPriceSnapshot,
} from '../../api/cron/compute-valuations.js'
import {
  buildPortfolioSnapshot,
  resolveSnapshotQuotes,
} from '../../api/cron/snapshot-portfolios.js'
import {
  buildTrackedStocksSnapshot,
  writeTrackedStocksSnapshot,
} from '../../api/_lib/tracked-stocks.js'
import { executeJob } from '../../scripts/cron/jobs.mjs'
import { run as runSupersedeClose } from '../../scripts/hpi-supersede-close.mjs'
import { valueHoldingsFromCloseSnapshot } from '../../src/lib/closeSnapshotValuation.js'
import { buildFixedClosingReport } from '../../src/lib/fixedClosingReport.js'
import {
  buildFixedMarketNote,
  renderFixedMarketNotePlainText,
} from '../../src/lib/fixedMarketNote.js'
import { getHoldingDisplayMetric } from '../../src/lib/holdingDisplayMetrics.js'
import { formatWatchlistReferenceSegment } from '../../src/lib/watchlistReference.js'
import { projectWatchlistQuote } from '../../src/lib/watchlistUtils.js'
import { renderWeeklyReportText } from '../../src/lib/weeklyExportAdapters.js'
import {
  buildWeeklyExportViewModel,
  certifyClosePriceResponse,
} from '../../src/lib/weeklyExportViewModel.js'

const NOW = new Date('2026-09-09T14:05:00.000Z') // 22:05 Asia/Taipei Wed
const T = '2026-09-09'
const T_MINUS_1 = '2026-09-08'
const SUSPENDED = '2454'
const CODES_20 = [
  '2330',
  '2317',
  SUSPENDED,
  '2308',
  '2881',
  '2882',
  '2891',
  '2412',
  '3711',
  '2303',
  '2002',
  '1301',
  '1303',
  '1216',
  '2207',
  '2382',
  '2357',
  '3008',
  '2603',
  '0050',
]

function makeHoldings() {
  return CODES_20.map((code, idx) => ({
    code,
    name: `Stock${code}`,
    qty: 1000,
    cost: 100 + idx,
    type: '股票',
  }))
}

async function seedRealPartialSnapshot() {
  const objects = new Map()
  const holdings = makeHoldings()
  const trackedStocks = CODES_20.map((code) => ({ code, name: `Stock${code}`, type: '股票' }))
  const summary = await collectClosePrices({
    trackedResult: {
      source: 'unit-test',
      activePortfolioIds: ['me'],
      acquisition: { me: { state: 'live' } },
      records: [{ portfolioId: 'me', trackedStocks }],
    },
    runCollector: async (codes) => ({
      date: T,
      asOf: `${T}T13:30:00+08:00`,
      prices: Object.fromEntries(
        codes.map((code, idx) => [
          code,
          {
            close: 120 + idx,
            previousClose: 118 + idx,
            ts: code === SUSPENDED ? `${T_MINUS_1}T13:30:00+08:00` : `${T}T13:30:00+08:00`,
            exchange: 'TSE',
          },
        ])
      ),
      errors: [],
    }),
    writeSnapshotCreateOnly: async (date, payload) => {
      await writeClosePrices(date, payload, { storagePolicyOverride: { primary: 'local' } })
      return {
        outcome: 'sealed',
        sourceRecordHash: hashRecord(payload),
        existingSourceRecordHash: null,
        attemptedSourceRecordHash: hashRecord(payload),
      }
    },
    pruneSnapshots: async () => ({ deleted: [] }),
    now: NOW,
    origin: 'http://127.0.0.1:3000',
    loadActivePortfolioIdsImpl: async () => ['me'],
    loadPortfolioHoldingsImpl: async () => holdings.map(({ code, qty }) => ({ code, qty })),
    sealEvidenceImpl: async (payload) => {
      objects.set(`${payload.portfolioId}/${payload.economicDate}`, payload)
      return {
        outcome: 'sealed',
        sourceKey: `${payload.portfolioId}/${payload.economicDate}`,
        sourceRecordHash: hashRecord(payload),
        existingSourceRecordHash: null,
        attemptedSourceRecordHash: hashRecord(payload),
        rows: payload.rows,
      }
    },
    readEvidenceImpl: async (pid, date) => {
      const found = objects.get(`${pid}/${date}`)
      return found
        ? {
            sourceKey: `${pid}/${date}`,
            sourceRecordHash: hashRecord(found),
            payload: found,
            versionToken: '1',
          }
        : null
    },
    logger: { info() {}, warn() {}, error() {} },
  })
  return { summary, holdings }
}

function makeMockRes() {
  return {
    statusCode: 0,
    headers: {},
    payload: null,
    setHeader(k, v) {
      this.headers[k] = v
    },
    status(code) {
      this.statusCode = code
      return this
    },
    json(payload) {
      this.payload = payload
      return this
    },
  }
}

describe('close-price readers with a real partial snapshot (1 suspended stock)', () => {
  const savedEnv = { ...process.env }
  let tmpDir = ''

  beforeEach(async () => {
    tmpDir = await mkdtemp(path.join(os.tmpdir(), 'pd68-suspended-'))
    process.env.PD_STORAGE_LOCAL_ONLY = '1'
    process.env.STORAGE_PRIMARY_CLOSE_PRICE = 'local'
    process.env.CLOSE_PRICE_DATA_DIR = path.join(tmpDir, 'close-price')
    process.env.STORAGE_LOCAL_DATA_DIR = tmpDir
  })

  afterEach(async () => {
    vi.useRealTimers()
    process.env = { ...savedEnv }
    if (tmpDir) await rm(tmpDir, { recursive: true, force: true })
  })

  it('close-price-store.js reads back 19 prices with 2454 omitted and recorded in noDataSkipCodes', async () => {
    const { summary } = await seedRealPartialSnapshot()
    expect(summary).toMatchObject({ status: 'ok', priceCount: 19, noDataSkipCodes: [SUSPENDED] })

    const snap = await readClosePrices(T)
    expect(snap).not.toBeNull()
    assertClosePricePayload(snap)
    expect(Object.keys(snap.prices)).toHaveLength(19)
    expect(snap.prices[SUSPENDED]).toBeUndefined()
    expect(snap.meta.noDataSkips).toBe(1)
    expect(snap.meta.noDataSkipCodes).toEqual([SUSPENDED])

    const withMeta = await readClosePricesWithMeta(T)
    const withHash = await readClosePricesWithHash(T)
    expect(Object.keys(withMeta.payload.prices)).toHaveLength(19)
    expect(withHash.payload.prices[SUSPENDED]).toBeUndefined()
  })

  it('close-price-read-guard.js certifies the partial snapshot without fabricating 0', async () => {
    await seedRealPartialSnapshot()
    const certified = certifyClosePriceCandidate(await readClosePricesWithMeta(T), T, 'test')
    expect(certified.snapshot).not.toBeNull()
    expect(Object.keys(certified.snapshot.prices)).toHaveLength(19)
    expect(certified.snapshot.prices[SUSPENDED]).toBeUndefined()
  })

  it('api/close-price.js serves HTTP 200 resolved with 19 prices and 2454 absent', async () => {
    vi.useFakeTimers()
    vi.setSystemTime(NOW)
    await seedRealPartialSnapshot()

    const res = makeMockRes()
    await closePriceHandler({ method: 'GET', headers: {} }, res)
    expect(res.statusCode).toBe(200)
    expect(res.payload).toMatchObject({
      status: 'resolved',
      asOf: T,
      collectorErrorCount: 0,
    })
    expect(Object.keys(res.payload.prices)).toHaveLength(19)
    expect(res.payload.prices[SUSPENDED]).toBeUndefined()
  })

  it('fixed-market-note-data.js, fixedMarketNote.js, and fixedClosingReport.js disclose the missing close without 0', async () => {
    const { holdings } = await seedRealPartialSnapshot()
    await portfolioHoldingsStore.write(LEGACY_HOLDINGS_KEY, holdings)

    const loaded = await loadFixedMarketNoteData({
      portfolioKey: 'me',
      targetDate: T,
      kind: 'closing',
      logger: { info() {}, warn() {} },
    })
    expect(loaded.ok).toBe(true)
    expect(loaded.closeDate).toBe(T)
    expect(Object.keys(loaded.closePrices)).toHaveLength(19)
    expect(loaded.closePrices[SUSPENDED]).toBeUndefined()

    const note = buildFixedMarketNote({
      kind: 'closing',
      dataDate: loaded.dataDate,
      expectedDataDate: loaded.expectedDataDate,
      holdings: loaded.holdings,
      closePrices: loaded.closePrices,
    })
    expect(renderFixedMarketNotePlainText(note)).toContain('1 檔持股沒有 9/9 收盤價')

    const closingReport = buildFixedClosingReport({
      dataDate: loaded.dataDate,
      expectedDataDate: loaded.expectedDataDate,
      holdings: loaded.holdings,
      closePrices: loaded.closePrices,
    })
    const suspendedChange = closingReport.changes.find((c) => c.code === SUSPENDED)
    expect(suspendedChange).toMatchObject({ code: SUSPENDED, price: null, todayPnl: null })
    expect(closingReport.pricedTodayPnlCount).toBe(19)
    expect(closingReport.missingTodayPnlCount).toBe(1)
  })

  it('hpi-runner sources/envelope/record rejects only portfolios holding the suspended stock', async () => {
    await seedRealPartialSnapshot()
    const hpiClose = await realSources.readClose(T, { signal: new AbortController().signal })
    const priceView = priceSnapshotView(T, hpiClose, null)
    expect(priceView.rows).toHaveLength(19)

    const makeEnvelope = (codes) => ({
      hashSchema: HASH_SCHEMA,
      calcVersion: CALC_VERSION,
      portfolioId: 'me',
      observationDate: T,
      policy: POLICY,
      predecessor: null,
      holdings: {
        previous: null,
        current: {
          economicDate: T,
          sealedAt: '2026-09-09T14:05:00.000Z',
          sourceKey: `holdings-evidence/me/${T}.json`,
          sourceRecordHash: 'a'.repeat(64),
          supersession: null,
          rows: [...codes].sort().map((code) => ({ code, qty: '1000' })),
        },
      },
      prices: { previous: null, current: priceView },
      instrumentIdentities: [...codes].sort().map((code) => ({
        code,
        market: 'twse',
        instrumentType: 'equity',
        sourceKey: `security-master/${T}.json`,
        sourceRecordHash: 'b'.repeat(64),
      })),
      corporateActions: [],
      coverageCertificates: [],
    })

    const withSuspended = buildHpiRecord(makeEnvelope(['2330', SUSPENDED]))
    expect(withSuspended.kind).toBe('rejected')
    expect(withSuspended.payload.reason).toBe('price_evidence_incomplete')
    expect(withSuspended.payload.coverage.excluded).toEqual([
      { code: SUSPENDED, instrumentType: 'equity', reason: 'price-missing' },
    ])

    const withoutSuspended = buildHpiRecord(makeEnvelope(['2330', '2317']))
    expect(withoutSuspended.kind).toBe('candidate')
  })

  it('compute-valuations.js passes null currentPriceQuote for the suspended stock without crashing', async () => {
    await seedRealPartialSnapshot()
    const valSnap = await resolveValuationCurrentPriceSnapshot({ seedDate: T })
    expect(Object.keys(valSnap.quoteByCode)).toHaveLength(19)
    expect(valSnap.quoteByCode[SUSPENDED]).toBeUndefined()

    const seenQuotes = {}
    const valSummary = await collectValuationSnapshots({
      trackedStocks: [
        { code: '2330', name: 'Stock2330', type: '股票' },
        { code: SUSPENDED, name: `Stock${SUSPENDED}`, type: '股票' },
      ],
      now: NOW,
      pauseMs: 0,
      computeSnapshot: async (code, opts) => {
        seenQuotes[code] = opts.currentPriceQuote
        return { method: 'per-band', sampleSize: 10, confidence: 'high' }
      },
      writeSnapshot: async () => {},
      logger: { info() {}, warn() {}, error() {} },
    })
    expect(valSummary.succeeded).toBe(2)
    expect(seenQuotes[SUSPENDED]).toBeNull()
    expect(seenQuotes['2330']?.price).toBeGreaterThan(0)
  })

  it('snapshot-portfolios.js keeps 2454 in trackedStocks and excludes it from priced totals', async () => {
    const { holdings } = await seedRealPartialSnapshot()
    const quoteRes = await resolveSnapshotQuotes({
      seedDate: T,
      loadPrices: async () => [],
    })
    expect(Object.keys(quoteRes.quotes)).toHaveLength(19)
    expect(quoteRes.quotes[SUSPENDED]).toBeUndefined()

    const portSnap = buildPortfolioSnapshot('me', holdings, quoteRes.quotes, T, {
      pricing: quoteRes.pricing,
    })
    expect(portSnap).toMatchObject({
      holdingsCount: 20,
      pricedCount: 19,
      missingPriceCount: 1,
    })
    expect(portSnap.pricing.missingCodes).toEqual([SUSPENDED])
    expect(portSnap.trackedStocks.some((stock) => stock.code === SUSPENDED)).toBe(true)
    const expectedTotal = Object.values(quoteRes.quotes).reduce((sum, q) => sum + q.price * 1000, 0)
    expect(portSnap.totalValue).toBe(Math.round(expectedTotal))
  })

  it('closeSnapshotValuation.js (api/report.js) marks 2454 as no-close / missing-price with null metrics', async () => {
    const { holdings } = await seedRealPartialSnapshot()
    const snap = await readClosePrices(T)
    const priced = valueHoldingsFromCloseSnapshot(holdings, snap)

    expect(priced.coverage).toEqual({ eligible: 20, priced: 19 })
    expect(priced.excluded).toEqual([
      { code: SUSPENDED, name: `Stock${SUSPENDED}`, reason: 'no-close' },
    ])
    const row = priced.rows.find((item) => item.code === SUSPENDED)
    expect(row).toMatchObject({
      closeCoverage: 'no-close',
      integrityIssue: 'missing-price',
      value: null,
      pnl: null,
      pct: null,
    })
    expect(getHoldingDisplayMetric(row)).toMatchObject({
      hasMissingPrice: true,
      value: null,
      pnl: null,
      pct: null,
    })
  })

  it('scripts/cron/jobs.mjs executeJob(collect-close) writes 19 prices and records missingCloseCount=1', async () => {
    const holdings = makeHoldings()
    const savedWorkspace = process.env.WORKSPACE_ROOT
    const savedEvidenceDir = process.env.HOLDINGS_EVIDENCE_DATA_DIR
    const savedPython = process.env.SHIOAJI_COLLECTOR_PYTHON
    const collectorPath = path.join(tmpDir, 'collector-stub')
    process.env.WORKSPACE_ROOT = tmpDir
    process.env.HOLDINGS_EVIDENCE_DATA_DIR = ''
    process.env.SHIOAJI_COLLECTOR_PYTHON = collectorPath

    try {
      await writeFile(path.join(tmpDir, 'holdings.json'), JSON.stringify(holdings), 'utf8')
      await writeTrackedStocksSnapshot(
        'me',
        buildTrackedStocksSnapshot({
          portfolioId: 'me',
          stocks: CODES_20.map((code) => ({ code, name: `Stock${code}`, type: '股票' })),
          now: NOW,
        })
      )
      const collectorPayload = {
        date: T,
        asOf: `${T}T13:30:00+08:00`,
        prices: Object.fromEntries(
          CODES_20.map((code, idx) => [
            code,
            {
              close: 120 + idx,
              previousClose: 118 + idx,
              ts: code === SUSPENDED ? `${T_MINUS_1}T13:30:00+08:00` : `${T}T13:30:00+08:00`,
              exchange: 'TSE',
            },
          ])
        ),
        errors: [],
      }
      await writeFile(collectorPath, `#!/bin/sh\necho '${JSON.stringify(collectorPayload)}'\n`, {
        mode: 0o700,
      })

      const recordMissingCloseCount = vi.fn()
      const ok = await executeJob('collect-close', {
        day: T,
        now: NOW,
        root: tmpDir,
        recordMissingCloseCount,
      })
      expect(ok).toBe(true)
      expect(recordMissingCloseCount).toHaveBeenCalledWith(1)

      const written = await readClosePrices(T)
      expect(Object.keys(written.prices)).toHaveLength(19)
      expect(written.prices[SUSPENDED]).toBeUndefined()
      expect(written.meta.noDataSkipCodes).toEqual([SUSPENDED])
    } finally {
      if (savedWorkspace === undefined) delete process.env.WORKSPACE_ROOT
      else process.env.WORKSPACE_ROOT = savedWorkspace
      if (savedEvidenceDir === undefined) delete process.env.HOLDINGS_EVIDENCE_DATA_DIR
      else process.env.HOLDINGS_EVIDENCE_DATA_DIR = savedEvidenceDir
      if (savedPython === undefined) delete process.env.SHIOAJI_COLLECTOR_PYTHON
      else process.env.SHIOAJI_COLLECTOR_PYTHON = savedPython
    }
  })

  it('scripts/hpi-supersede-close.mjs dry-run binds the partial snapshot hash with priceCount 19', async () => {
    await seedRealPartialSnapshot()
    const withHash = await readClosePricesWithHash(T)
    const logs = []
    const res = await runSupersedeClose(['--date', T, '--reason', 'unit-dry-run'], {
      read: readClosePricesWithHash,
      write: async () => {
        throw new Error('dry-run must not write')
      },
      now: () => NOW,
      log: (line) => logs.push(line),
    })
    expect(res.written).toBe(false)
    expect(res.record.supersededSha256).toBe(withHash.sourceRecordHash)
    expect(logs.join('\n')).toContain('"priceCount": 19')
  })

  it('weekly export and watchlist surface missing-quote copy instead of 0 for the suspended stock', async () => {
    vi.useFakeTimers()
    vi.setSystemTime(NOW)
    const { holdings } = await seedRealPartialSnapshot()

    const res = makeMockRes()
    await closePriceHandler({ method: 'GET', headers: {} }, res)
    const certifiedResp = certifyClosePriceResponse({
      record: {
        kind: 'response',
        httpStatus: 200,
        fetchedAt: NOW.getTime(),
        body: res.payload,
      },
      now: NOW.getTime(),
    })
    expect(certifiedResp.state).toBe('certified')

    const vm = buildWeeklyExportViewModel({
      holdings,
      watchlist: [
        { code: SUSPENDED, name: `Stock${SUSPENDED}`, currentPrice: 0, priceSource: 'market' },
        { code: '2330', name: 'Stock2330', currentPrice: 0, priceSource: 'market' },
      ],
      closePrice: certifiedResp,
      now: NOW,
    })
    const wlRow = vm.watchlistRows.find((r) => r.code === SUSPENDED)
    expect(wlRow.currentPrice).toBeNull()
    expect(wlRow.segment).toContain('報價未取得')

    const weeklyText = renderWeeklyReportText(vm)
    expect(weeklyText).toContain(`Stock${SUSPENDED}(${SUSPENDED})`)
    expect(weeklyText).toContain('無收盤價')

    const projected = projectWatchlistQuote(
      { code: SUSPENDED, name: `Stock${SUSPENDED}`, currentPrice: 0 },
      { quote: null, asOf: T }
    )
    expect(projected.priceSource).toBe('missing')
    expect(formatWatchlistReferenceSegment(projected)).toBe('報價未取得')
  })
})
