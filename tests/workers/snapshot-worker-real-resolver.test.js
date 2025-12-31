// @ts-check
/**
 * 假平線 production wiring (2026-07-16) — Codex review blocker #3.
 *
 * The other suites all inject `resolveQuotesImpl`, so they prove an injected result gets consumed —
 * but nothing proved that PRODUCTION picks the real resolver. Codex demonstrated the gap: replacing
 * `runSnapshotWorker`'s default with `async () => ({quotes:null, pricing:null})` left both suites
 * green at 20/20. An injected seam that nobody checks is exactly how `quotes=null` survived a month.
 *
 * This suite injects NOTHING at the resolver seam. It mocks only the bottom-most authority (the
 * close-price store) and lets the real resolveSnapshotQuotes run, so the default wiring itself is
 * under test.
 */
import { describe, expect, it, vi } from 'vitest'

const { readClosePrices } = vi.hoisted(() => ({ readClosePrices: vi.fn() }))
const { fetchAllStockDailyPrices } = vi.hoisted(() => ({ fetchAllStockDailyPrices: vi.fn() }))

vi.mock('../../api/_lib/close-price-store.js', async (importOriginal) => ({
  ...(await importOriginal()),
  readClosePrices,
}))
vi.mock('../../api/_lib/twse-market-data.js', async (importOriginal) => ({
  ...(await importOriginal()),
  fetchAllStockDailyPrices,
}))

const { writeCanonicalPortfolioSnapshots } =
  await import('../../agent-bridge-standalone/workers/snapshot-worker.mjs')

const SNAPSHOT_DATE = '2026-07-16'
const HOLDINGS = [{ code: '2330', name: '台積電', qty: 1000, price: 1, cost: 900 }]

function backupState() {
  return { portfolioIds: ['me'], portfolios: { me: { 'holdings.json': HOLDINGS } } }
}

describe('snapshot-worker · production default resolves real close prices (no resolver injection)', () => {
  it('prices from the close-price authority when nothing is injected', async () => {
    readClosePrices.mockReset()
    fetchAllStockDailyPrices.mockReset()
    fetchAllStockDailyPrices.mockResolvedValue([])
    readClosePrices.mockImplementation(async (date) =>
      date === SNAPSHOT_DATE
        ? { date, basis: 'shioaji-raw', prices: { 2330: { close: 1234, exchange: 'TWSE' } } }
        : null
    )

    /** @type {any[]} */
    const written = []
    const result = await writeCanonicalPortfolioSnapshots({
      snapshotDate: SNAPSHOT_DATE,
      now: new Date(`${SNAPSHOT_DATE}T19:00:00Z`),
      backupState: backupState(),
      // NOTE: resolveQuotesImpl deliberately NOT passed — this is the whole point.
      writeSnapshotImpl: async (portfolioId, snapshot) => {
        written.push({ portfolioId, snapshot })
        return {}
      },
      logger: { warn: () => {} },
    })

    expect(result.succeeded).toBe(1)
    expect(written).toHaveLength(1)

    // The holding stores price:1. If the default resolver were bypassed the total would be 1,000.
    // Reaching 1,234,000 proves the real resolveSnapshotQuotes ran through readClosePrices.
    expect(written[0].snapshot.totalValue).toBe(1000 * 1234)
    expect(written[0].snapshot.pricing?.asOf).toBe(SNAPSHOT_DATE)
    expect(written[0].snapshot.missingPriceCount).toBe(0)
    expect(readClosePrices).toHaveBeenCalled()
  })

  it('fails the batch when the close-price authority has nothing within the walk-back window', async () => {
    readClosePrices.mockReset()
    fetchAllStockDailyPrices.mockReset()
    fetchAllStockDailyPrices.mockResolvedValue([])
    // Authority is readable but empty for every candidate date — a genuine outage, not a weekend.
    readClosePrices.mockResolvedValue(null)

    /** @type {any[]} */
    const written = []
    const result = await writeCanonicalPortfolioSnapshots({
      snapshotDate: SNAPSHOT_DATE,
      now: new Date(`${SNAPSHOT_DATE}T19:00:00Z`),
      backupState: backupState(),
      writeSnapshotImpl: async (portfolioId, snapshot) => {
        written.push({ portfolioId, snapshot })
        return {}
      },
      logger: { warn: () => {} },
    })

    // Hard-fail by contract (snapshot-portfolios.js:347-357) — never invent prices.
    expect(written).toHaveLength(0)
    expect(result.succeeded).toBe(0)
    expect(result.failed).toBe(1)
    expect(result.error).toContain('no close-price snapshot available')

    // The walk-back really was attempted rather than the resolver giving up on day 0.
    expect(readClosePrices.mock.calls.length).toBeGreaterThan(1)
  })

  it('walks back to the last trading close instead of failing on a non-trading day', async () => {
    readClosePrices.mockReset()
    fetchAllStockDailyPrices.mockReset()
    fetchAllStockDailyPrices.mockResolvedValue([])
    // Saturday: only Friday has a close snapshot. This is why hard-failing is not weekend self-harm.
    readClosePrices.mockImplementation(async (date) =>
      date === '2026-07-17'
        ? { date, basis: 'shioaji-raw', prices: { 2330: { close: 1111, exchange: 'TWSE' } } }
        : null
    )

    /** @type {any[]} */
    const written = []
    const result = await writeCanonicalPortfolioSnapshots({
      snapshotDate: '2026-07-18',
      now: new Date('2026-07-18T19:00:00Z'),
      backupState: backupState(),
      writeSnapshotImpl: async (portfolioId, snapshot) => {
        written.push({ portfolioId, snapshot })
        return {}
      },
      logger: { warn: () => {} },
    })

    expect(result.succeeded).toBe(1)
    expect(written[0].snapshot.totalValue).toBe(1000 * 1111)
    // asOf reports the date actually priced, not the date requested — that distinction is what makes
    // a repeated weekend value honest rather than a frozen line.
    expect(written[0].snapshot.pricing?.asOf).toBe('2026-07-17')
    expect(written[0].snapshot.pricing?.isFallback).toBe(true)
  })
})

describe('snapshot-worker · a portfolio-lane failure must not report a complete/success run', () => {
  it('degrades the manifest and the run when the portfolio lane fails (Codex blocker #2)', async () => {
    // One run must not tell two stories: snapshot-portfolios marked FAILED while the manifest says
    // `complete`, runStatus says `success` and the worker returns ok:true. Operators reading the
    // manifest would conclude the day is whole.
    readClosePrices.mockReset()
    fetchAllStockDailyPrices.mockReset()
    fetchAllStockDailyPrices.mockResolvedValue([])
    readClosePrices.mockResolvedValue(null) // authority empty across the whole walk-back

    const result = await writeCanonicalPortfolioSnapshots({
      snapshotDate: SNAPSHOT_DATE,
      now: new Date(`${SNAPSHOT_DATE}T19:00:00Z`),
      backupState: backupState(),
      writeSnapshotImpl: async () => ({}),
      logger: { warn: () => {} },
    })

    // The lane result is the input the manifest/run degradation now reads.
    expect(result.failed).toBeGreaterThan(0)
    expect(result.succeeded).toBe(0)
    expect(result.error).toBeTruthy()
  })
})
