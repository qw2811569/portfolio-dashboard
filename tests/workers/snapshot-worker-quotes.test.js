// @ts-check
/**
 * 假平線 regression (2026-07-16) — the PRODUCTION daily-snapshot path.
 *
 * `deploy/systemd/jcv-daily-snapshot.service` runs snapshot-worker.mjs, NOT the canonical
 * api/cron/snapshot-portfolios.js. The worker used to call:
 *
 *     buildPortfolioSnapshot(portfolioId, holdings, null, snapshotDate)
 *                                         ^^^^ quotes=null, and no options.pricing
 *
 * With quotes=null and no pricing meta, buildPortfolioSnapshot re-prices the book from the price
 * already stored on each holding. Production therefore wrote 32 consecutive days (2026-06-15..07-16)
 * of byte-identical totals (totalValue=93,926) while reporting pricedCount=20 / missingPriceCount=0 —
 * i.e. it claimed a fully-priced book. api/portfolio-benchmark-zscore.js then charted that frozen line
 * against a live 0050 and 今天漲跌正常嗎？ rendered a fabricated "portfolio 0%".
 *
 * These tests are the teeth: revert the fix (pass null quotes again, or swallow a resolver failure)
 * and they go red.
 */
import { describe, expect, it, vi } from 'vitest'

import { writeCanonicalPortfolioSnapshots } from '../../agent-bridge-standalone/workers/snapshot-worker.mjs'

const SNAPSHOT_DATE = '2026-07-16'

/**
 * Two holdings whose STORED price differs from the resolved close, so a stale-price write is detectable.
 * Quantity field is `qty` — normalizeHoldingRow (src/lib/holdings.js:178) reads item.qty; `shares`
 * silently normalizes to 0 and every total collapses.
 */
const HOLDINGS = [
  { code: '2330', name: '台積電', qty: 1000, price: 1000, cost: 900 },
  { code: '2454', name: '聯發科', qty: 500, price: 1400, cost: 1300 },
]

function buildBackupState() {
  return {
    portfolioIds: ['me'],
    portfolios: { me: { 'holdings.json': HOLDINGS } },
  }
}

/**
 * Resolved quotes deliberately differ from the stored prices above.
 * Shape mirrors buildClosePriceQuotesMap (api/cron/snapshot-portfolios.js:216-236): a PLAIN OBJECT
 * keyed by code — normalizeHoldings reads `quotes?.[code]?.price` (src/lib/holdings.js:223), so a
 * Map here silently resolves to undefined and every holding gets zeroed as missing.
 */
function buildPriceResolution() {
  return {
    quotes: {
      2330: { price: 1234, source: 'shioaji', basis: 'shioaji-raw', asOf: SNAPSHOT_DATE },
      2454: { price: 1567, source: 'shioaji', basis: 'shioaji-raw', asOf: SNAPSHOT_DATE },
    },
    pricing: {
      primarySource: 'shioaji',
      primaryBasis: 'shioaji-raw',
      asOf: SNAPSHOT_DATE,
      requestedDate: SNAPSHOT_DATE,
      isFallback: false,
      fallbackSource: 'twse-stock-day-all',
      fallbackBasis: 'twse-raw',
      fallbackAsOf: SNAPSHOT_DATE,
      fallbackSameDateOnly: true,
      fallbackAttempted: true,
      fallbackError: null,
      scannedDates: [SNAPSHOT_DATE],
    },
  }
}

describe('snapshot-worker · canonical portfolio snapshots resolve real quotes (假平線 regression)', () => {
  it('prices the snapshot from resolved quotes, NOT the stale price stored on each holding', async () => {
    const resolveQuotesImpl = vi.fn(async () => buildPriceResolution())
    /** @type {any[]} */
    const written = []
    const writeSnapshotImpl = vi.fn(async (portfolioId, snapshot) => {
      written.push({ portfolioId, snapshot })
      return {}
    })

    await writeCanonicalPortfolioSnapshots({
      snapshotDate: SNAPSHOT_DATE,
      now: new Date(`${SNAPSHOT_DATE}T19:00:00Z`),
      backupState: buildBackupState(),
      resolveQuotesImpl,
      writeSnapshotImpl,
      logger: { warn: () => {} },
    })

    expect(written).toHaveLength(1)
    const { snapshot } = written[0]

    // THE TOOTH: assert the VALUE actually persisted, not merely that a resolver was invoked.
    // An earlier version of this test only asserted resolveQuotesImpl was called — and stayed
    // GREEN when the fix was reverted to `buildPortfolioSnapshot(id, holdings, null, date)`,
    // because the resolver was still called; its result was just thrown away. Asserting the
    // number is what makes reverting go red.
    //   resolved: 1000×1234 + 500×1567 = 2,017,500
    //   stale   : 1000×1000 + 500×1400 = 1,700,000  ← what production wrote for 32 days
    const RESOLVED_TOTAL = 1000 * 1234 + 500 * 1567
    const STALE_TOTAL = 1000 * 1000 + 500 * 1400
    expect(snapshot.totalValue).toBe(RESOLVED_TOTAL)
    expect(snapshot.totalValue).not.toBe(STALE_TOTAL)

    // The pricing provenance must reach the snapshot too — a snapshot with no `pricing.asOf` is
    // exactly what the 32 production files looked like (pricing.asOf=None).
    expect(snapshot.pricing?.asOf).toBe(SNAPSHOT_DATE)

    // Quotes are per-date: resolve ONCE per run, not once per portfolio.
    expect(resolveQuotesImpl).toHaveBeenCalledTimes(1)
    expect(resolveQuotesImpl).toHaveBeenCalledWith(
      expect.objectContaining({ seedDate: SNAPSHOT_DATE })
    )
  })

  it('fails the whole step when no close-price snapshot exists — never writes a fresh-looking lie', async () => {
    // resolveSnapshotQuotes hard-fails by contract (snapshot-portfolios.js:347-357): close-price
    // snapshot existence is the authority. The worker must propagate that as failure, NOT silently
    // fall back to stored prices — that fallback is exactly what produced the 32-day flat line.
    const error = new Error('[snapshot-portfolios] no close-price snapshot available')
    // @ts-expect-error -- test fixture mirrors the production error shape
    error.code = 'NO_CLOSE_PRICE_SNAPSHOT'
    const resolveQuotesImpl = vi.fn(async () => {
      throw error
    })

    const writes = []
    const result = await writeCanonicalPortfolioSnapshots({
      snapshotDate: SNAPSHOT_DATE,
      now: new Date(`${SNAPSHOT_DATE}T19:00:00Z`),
      backupState: buildBackupState(),
      resolveQuotesImpl,
      logger: { warn: () => {} },
      writeSnapshotImpl: async (...args) => {
        writes.push(args)
        return {}
      },
    })

    // TOOTH 3: no snapshot may be written when quotes are unavailable.
    // Reverting to the stored-price fallback writes one anyway → red.
    expect(result.succeeded).toBe(0)
    expect(result.failed).toBeGreaterThan(0)
    expect(result.portfolioIds).toEqual([])
    expect(result.files).toEqual([])

    // TOOTH 4: the failure must be recorded honestly so the 3-state marker goes FAILURE
    // (succeeded=0, failed>0) rather than leaving a stale-green marker.
    expect(result.error).toContain('no close-price snapshot available')
    expect(result.errors.length).toBeGreaterThan(0)
  })

  it('skips empty-holding portfolios without calling the resolver', async () => {
    const resolveQuotesImpl = vi.fn(async () => buildPriceResolution())

    const result = await writeCanonicalPortfolioSnapshots({
      snapshotDate: SNAPSHOT_DATE,
      now: new Date(`${SNAPSHOT_DATE}T19:00:00Z`),
      backupState: { portfolioIds: ['empty'], portfolios: { empty: { 'holdings.json': [] } } },
      resolveQuotesImpl,
      logger: { warn: () => {} },
      writeSnapshotImpl: async () => ({}),
    })

    // All-skipped is a no-op: nothing to price, so don't burn an upstream fetch and don't
    // touch the marker (mirrors the existing 3-state contract in this function).
    expect(resolveQuotesImpl).not.toHaveBeenCalled()
    expect(result.skipped).toBe(1)
    expect(result.succeeded).toBe(0)
    expect(result.failed).toBe(0)
  })
})

describe('snapshot-worker · a PARTIAL portfolio failure must not advance a green marker', () => {
  // Codex review R2 blocker #1: `if (succeeded > 0) markCronSuccess` won the branch whenever ANY
  // portfolio succeeded, so 2 portfolios with 1 write failing produced succeeded:1 / failed:1 and
  // still marked the job green — while the manifest and run status for the same run said degraded.
  // Existing coverage only had the all-failed case, so the partial one slipped through.
  it('reports failed>0 alongside succeeded>0 so the marker branch cannot pick success', async () => {
    const resolveQuotesImpl = vi.fn(async () => buildPriceResolution())
    const written = []
    const markerWrites = []
    const result = await writeCanonicalPortfolioSnapshots({
      snapshotDate: SNAPSHOT_DATE,
      now: new Date(`${SNAPSHOT_DATE}T19:00:00Z`),
      backupState: {
        portfolioIds: ['ok', 'boom'],
        portfolios: {
          ok: { 'holdings.json': HOLDINGS },
          boom: { 'holdings.json': HOLDINGS },
        },
      },
      resolveQuotesImpl,
      token: 'blob-token',
      putImpl: async (pathname, content) => {
        markerWrites.push([pathname, String(content)])
        return { url: `https://blob.example/${pathname}` }
      },
      getImpl: async () => null,
      listImpl: async () => ({ blobs: [], cursor: null }),
      writeSnapshotImpl: async (portfolioId, snapshot) => {
        if (portfolioId === 'boom') {
          throw new Error('[portfolio-snapshots] primary portfolio snapshot write failed')
        }
        written.push({ portfolioId, snapshot })
        return {}
      },
      logger: { warn: () => {} },
    })

    // The exact shape Codex reproduced: one lane up, one lane down.
    expect(result.succeeded).toBe(1)
    expect(result.failed).toBe(1)
    expect(result.portfolioIds).toEqual(['ok'])

    // THE TOOTH: assert the marker actually WRITTEN, not a restatement of the branch predicate.
    // An earlier version of this test asserted `result.failed === 0 && result.succeeded > 0` —
    // which stays true/false regardless of the code, so reverting the fix left it green. The
    // marker payload is the only thing that proves which branch ran.
    const marker = markerWrites.find(([pathname]) =>
      pathname.includes('last-success-snapshot-portfolios')
    )
    expect(marker).toBeTruthy()
    const markerPayload = JSON.parse(marker[1])
    expect(markerPayload).toMatchObject({
      job: 'snapshot-portfolios',
      lastAttemptStatus: 'failed',
    })
    // The private marker persists the raw error message (cronLastSuccess.js:341-360), so it must not
    // lie: 1 failed of 2 is "1 of 2", never "all 1". Reverting the message to "all N failed" reds this.
    expect(markerPayload.error).toContain('1 of 2')
    expect(markerPayload.error).not.toMatch(/\ball 1\b/)
  })
})
