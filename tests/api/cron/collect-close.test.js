// @ts-check

import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { createHash } from 'node:crypto'
import os from 'node:os'
import path from 'node:path'

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { COLLECTOR_BUG } from '../../../api/_lib/close-price-store.js'

import {
  buildClosePricePayload,
  buildCloseUniverse,
  chunkCodes,
  collectClosePrices,
  handleCollectClose,
  runPythonCollector,
} from '../../../api/cron/collect-close.js'

const originalEnv = { ...process.env }

function createCronRequest({ authorization = `Bearer ${process.env.CRON_SECRET || ''}` } = {}) {
  const req = {
    method: 'GET',
    headers: {
      'x-forwarded-proto': 'http',
      host: 'localhost:3002',
    },
  }
  if (authorization !== null) req.headers.authorization = authorization
  return req
}

function createMockResponse() {
  return {
    statusCode: 200,
    payload: null,
    headers: {},
    setHeader(key, value) {
      this.headers[key] = value
    },
    status(code) {
      this.statusCode = code
      return this
    },
    json(payload) {
      this.payload = payload
      return this
    },
    end() {},
  }
}

function pricePayload(codes, errors = []) {
  const prices = Object.fromEntries(
    codes.map((code) => [
      code,
      {
        close: Number(String(code).slice(-3)) || 1,
        ts: '2026-06-18T13:30:00+08:00',
        exchange: String(code).startsWith('7') ? 'OTC' : 'TSE',
      },
    ])
  )
  return {
    date: '2026-06-18',
    asOf: '2026-06-18T13:30:00+08:00',
    prices,
    errors,
  }
}

const trackedResult = {
  source: 'unit-test',
  activePortfolioIds: ['me'],
  records: [
    {
      portfolioId: 'me',
      trackedStocks: [
        { code: '1503', name: '士電', type: '股票' },
        { code: '2308', name: '台達電', type: '股票' },
        { code: '702157', name: '權證', type: '權證' },
        { code: '1503', name: '士電', type: '股票' },
      ],
    },
    {
      portfolioId: 'stale',
      trackedStocks: [{ code: '9999', name: '舊組合', type: '股票' }],
    },
  ],
  trackedStocks: [
    { code: '3443', name: '創意', type: '股票' },
    { code: '9999', name: '舊組合彙總', type: '股票' },
  ],
}

// PR-HPI-1: the collector seals holdings evidence before it prices. These
// legacy cases have NO active portfolio, so the universe is tracked-stocks only
// and coverage is `complete` with empty lists (the evidence paths have their own
// witnesses below). HPI §2.2 v13 (Codex R10): an EMPTY registry admits no
// pid-scoped record (those include retired / test portfolios), so the tracked-only
// fixtures below are the pid-less legacy blob shape.
const legacyTrackedResult = {
  source: 'legacy-global-blob',
  trackedStocks: trackedResult.records[0].trackedStocks,
}
function noEvidencePortfolios() {
  return {
    // the fixtures price 2026-06-18; evidence(t) may only bind to close(t) (HPI §2.2 v12)
    now: new Date('2026-06-18T14:05:00.000Z'),
    loadActivePortfolioIdsImpl: async () => [],
    loadPortfolioHoldingsImpl: async () => {
      throw new Error('not expected: no active portfolio')
    },
    sealEvidenceImpl: async () => {
      throw new Error('not expected: no active portfolio')
    },
    readEvidenceImpl: async () => null,
  }
}
function noEvidencePortfoliosHandler() {
  return {
    now: new Date('2026-06-18T14:05:00.000Z'),
    loadActivePortfolioIds: async () => [],
    loadPortfolioHoldings: async () => {
      throw new Error('not expected: no active portfolio')
    },
    sealEvidence: async () => {
      throw new Error('not expected: no active portfolio')
    },
    readEvidence: async () => null,
  }
}

describe('api/cron/collect-close', () => {
  let tmpDirs = []

  beforeEach(() => {
    process.env = { ...originalEnv, CRON_SECRET: 'unit-cron-secret' }
  })

  afterEach(async () => {
    process.env = { ...originalEnv }
    await Promise.all(tmpDirs.map((dir) => rm(dir, { recursive: true, force: true })))
    tmpDirs = []
  })

  it('builds the close universe only from active records when records exist', () => {
    expect(buildCloseUniverse(trackedResult).map((stock) => stock.code)).toEqual([
      '1503',
      '2308',
      '702157',
    ])
    // v13: an EMPTY active set filters every pid record (retired / test portfolios);
    // only an ABSENT active set (no registry shape at all) leaves the records unfiltered
    expect(buildCloseUniverse({ ...trackedResult, activePortfolioIds: [] })).toEqual([])
    expect(
      buildCloseUniverse({ ...trackedResult, activePortfolioIds: undefined }).map((s) => s.code)
    ).toEqual(['1503', '2308', '702157', '9999'])
  })

  it('uses trackedStocks only as the legacy fallback when no records exist', () => {
    expect(
      buildCloseUniverse({
        source: 'legacy-global-blob',
        records: [],
        trackedStocks: [
          { code: '3443', name: '創意', type: '股票' },
          { code: '702157', name: '權證', type: '權證' },
        ],
      }).map((stock) => stock.code)
    ).toEqual(['3443', '702157'])
  })

  it('chunks collector calls at 200 codes', () => {
    expect(
      chunkCodes(
        Array.from({ length: 401 }, (_, index) => String(index)),
        200
      ).map((c) => c.length)
    ).toEqual([200, 200, 1])
  })

  it.each([undefined, '', '0', 'true', '2', '01', ' 1', '1 '])(
    'S4 write flag %s stays byte-identical to executed base golden',
    async (flag) => {
      if (flag === undefined) delete process.env.CLOSE_PRICE_EVIDENCE_WRITE
      else process.env.CLOSE_PRICE_EVIDENCE_WRITE = flag
      const fixture = path.resolve('tests/fixtures/close-price')
      const expected = await readFile(path.join(fixture, 's3-base-c937aafb.golden'), 'utf8')
      const input = JSON.parse(
        await readFile(path.join(fixture, 's3-base-c937aafb-input.json'), 'utf8')
      )
      const provenance = JSON.parse(
        await readFile(path.join(fixture, 's3-base-c937aafb-provenance.json'), 'utf8')
      )
      // Node must remove Python-only observation even while its writer sleeps.
      for (const row of Object.values(input.merged.prices)) row.observation = { raw: 'ignored' }
      const payload = buildClosePricePayload(input)
      const actual = JSON.stringify(payload)
      expect(Object.hasOwn(payload.meta, 'closeEvidence')).toBe(false)
      expect(actual).toBe(expected)
      expect(createHash('sha256').update(actual).digest('hex')).toBe(provenance.expectedSHA256)
    }
  )

  it('S4 write flag exact 1 emits bound unverified proofs', async () => {
    process.env.CLOSE_PRICE_EVIDENCE_WRITE = '1'
    const input = JSON.parse(
      await readFile(path.resolve('tests/fixtures/close-price/s3-base-c937aafb-input.json'), 'utf8')
    )
    const payload = buildClosePricePayload(input)
    expect(Object.keys(payload.meta.closeEvidence.rows)).toEqual(['1503', '2308'])
    expect(payload.meta.closeEvidence.rows['1503'].certification.status).toBe('unverified')
  })

  it('keeps row acquisition through batches and uses a real finish clock across midnight', async () => {
    process.env.CLOSE_PRICE_EVIDENCE_WRITE = '1'
    let written
    await collectClosePrices({
      ...noEvidencePortfolios(),
      trackedResult: legacyTrackedResult,
      batchSize: 1,
      acquisitionClock: () => new Date('2026-06-19T00:00:02+08:00'),
      runCollector: async (codes) => {
        const payload = pricePayload(codes)
        for (const row of Object.values(payload.prices))
          row.observation = {
            rawTimestampIdentity: { kind: 'string', value: '2026-06-18 10:00:00' },
            timestampPrecision: 'second',
            normalizedTimestamp: '2026-06-18T10:00:00+08:00',
            requestedFrom: '2026-06-04',
            requestedTo: '2026-06-18',
            requestStartedAt: '2026-06-18T23:59:59+08:00',
            requestFinishedAt: '2026-06-19T00:00:01+08:00',
          }
        for (const row of Object.values(payload.prices)) row.ts = '2026-06-18T10:00:00+08:00'
        return payload
      },
      writeSnapshotCreateOnly: async (_, payload) => {
        written = payload
        return { outcome: 'sealed' }
      },
      pruneSnapshots: async () => [],
      logger: { info() {}, warn() {} },
    })
    expect(written.date).toBe('2026-06-18')
    expect(written.meta.collectedAt).toBe('2026-06-18T16:00:02.000Z')
    for (const [code, row] of Object.entries(written.prices)) {
      expect(row.observation).toBeUndefined()
      expect(row.ts).toBe('2026-06-18T10:00:00+08:00')
      expect(written.meta.closeEvidence.rows[code].observation).toMatchObject({
        code,
        sessionDate: '2026-06-18',
        requestFinishedAt: '2026-06-19T00:00:01+08:00',
      })
      expect(written.meta.closeEvidence.rows[code].certification.status).toBe('unverified')
    }
  })

  it.each([
    null,
    [],
    NaN,
    Infinity,
    { close: NaN, ts: '2026-06-18T13:30:00+08:00', exchange: 'TSE' },
    { close: Infinity, ts: '2026-06-18T13:30:00+08:00', exchange: 'TSE' },
  ])('malformed raw row %s stays collector_bug with zero writes', async (rawRow) => {
    const write = vi.fn()
    await expect(
      collectClosePrices({
        ...noEvidencePortfolios(),
        trackedResult: legacyTrackedResult,
        runCollector: async () => ({
          date: '2026-06-18',
          asOf: '2026-06-18T13:30:00+08:00',
          prices: { 1503: rawRow },
          errors: [],
        }),
        writeSnapshotCreateOnly: write,
        pruneSnapshots: async () => [],
        logger: { info() {}, warn() {} },
      })
    ).rejects.toMatchObject({ reason: COLLECTOR_BUG, summary: { degradedReason: COLLECTOR_BUG } })
    expect(write).not.toHaveBeenCalled()
  })

  it('collects, writes close-price payload, prunes, and returns success summary', async () => {
    const runCollector = vi.fn(async (codes) => pricePayload(codes))
    const writeSnapshot = vi.fn(async () => undefined)
    const pruneSnapshots = vi.fn(async () => ({
      deleted: ['2020-01-01.json'],
      immutableRetained: ['2018-01-02.json', '2019-01-02.json'],
      tombstonesSwept: 1,
    }))

    const summary = await collectClosePrices({
      ...noEvidencePortfolios(),
      trackedResult: legacyTrackedResult,
      runCollector,
      writeSnapshotCreateOnly: writeSnapshot,
      pruneSnapshots,
      now: new Date('2026-06-18T14:05:00.000Z'),
    })

    // 702157 (權證) is excluded from the close-price universe — Shioaji has no
    // retail daily kbar for warrants, so it must not reach the collector.
    expect(runCollector).toHaveBeenCalledWith(['1503', '2308'])
    expect(writeSnapshot).toHaveBeenCalledWith(
      '2026-06-18',
      expect.objectContaining({
        date: '2026-06-18',
        asOf: '2026-06-18T13:30:00+08:00',
        basis: 'shioaji-raw',
        prices: expect.objectContaining({
          1503: expect.objectContaining({ close: 503 }),
          2308: expect.objectContaining({ close: 308 }),
        }),
        meta: expect.objectContaining({
          source: 'shioaji',
          sourceUniverse: 'legacy-global-blob',
          universeCount: 2,
          trackedTotal: 3,
          skippedNonEquity: 1,
          noDataSkips: 0,
          priceCount: 2,
          errorCount: 0,
          readOnly: {
            SHIOAJI_READONLY: 'true',
            SHIOAJI_ALLOW_ORDER: 'false',
          },
        }),
      })
    )
    expect(writeSnapshot.mock.calls[0][1].prices).not.toHaveProperty('702157')
    expect(pruneSnapshots).toHaveBeenCalled()
    expect(summary).toMatchObject({
      status: 'ok',
      total: 2,
      trackedTotal: 3,
      skippedNonEquity: 1,
      noDataSkips: 0,
      priceCount: 2,
      errorCount: 0,
      pruned: 1,
      // v13 receipt: what the (non-)prune saw (Codex R12)
      immutableRetained: 2,
      tombstonesSwept: 1,
    })
  })

  it('excludes warrant/index/bond instruments from the close-price universe but keeps ETFs', async () => {
    const runCollector = vi.fn(async (codes) => pricePayload(codes))
    const summary = await collectClosePrices({
      ...noEvidencePortfolios(),
      trackedResult: {
        source: 'legacy-global-blob',
        trackedStocks: [
          { code: '2330', name: '台積電', type: '股票' },
          { code: '0050', name: '元大台灣50', type: 'ETF' },
          { code: '705200', name: '加百裕國票58購01', type: '權證' },
          { code: '999999', name: '某指數', type: '指數' },
          { code: '888888', name: '某債券', type: '債券' },
        ],
      },
      runCollector,
      writeSnapshotCreateOnly: vi.fn(async () => ({ outcome: 'sealed', sourceRecordHash: 'x' })),
      pruneSnapshots: vi.fn(async () => ({ deleted: [] })),
      now: new Date('2026-06-18T14:05:00.000Z'),
    })

    // ETF kept (報酬 needs it); warrant/index/bond excluded.
    expect(runCollector).toHaveBeenCalledWith(['2330', '0050'])
    expect(summary).toMatchObject({
      status: 'ok',
      total: 2,
      trackedTotal: 5,
      skippedNonEquity: 3,
      priceCount: 2,
      errorCount: 0,
    })
  })

  it('excludes a warrant whose type is mislabeled 股票 by matching its name', async () => {
    // tracked-stocks defaults untyped instruments to 股票, so a warrant can slip
    // the type filter. The name heuristic (購NN suffix) must still exclude it.
    const runCollector = vi.fn(async (codes) => pricePayload(codes))
    const summary = await collectClosePrices({
      ...noEvidencePortfolios(),
      trackedResult: {
        source: 'legacy-global-blob',
        trackedStocks: [
          { code: '2330', name: '台積電', type: '股票' },
          { code: '705200', name: '加百裕國票58購01', type: '股票' },
        ],
      },
      runCollector,
      writeSnapshotCreateOnly: vi.fn(async () => ({ outcome: 'sealed', sourceRecordHash: 'x' })),
      pruneSnapshots: vi.fn(async () => ({ deleted: [] })),
      now: new Date('2026-06-18T14:05:00.000Z'),
    })

    expect(runCollector).toHaveBeenCalledWith(['2330'])
    expect(summary).toMatchObject({ status: 'ok', total: 1, skippedNonEquity: 1 })
  })

  it('returns a successful no-op (no collector, no write) when every tracked instrument is non-equity', async () => {
    const runCollector = vi.fn(async (codes) => pricePayload(codes))
    const writeSnapshot = vi.fn(async () => undefined)
    const summary = await collectClosePrices({
      ...noEvidencePortfolios(),
      trackedResult: {
        source: 'legacy-global-blob',
        trackedStocks: [{ code: '705200', name: '加百裕國票58購01', type: '權證' }],
      },
      runCollector,
      writeSnapshotCreateOnly: writeSnapshot,
      pruneSnapshots: vi.fn(async () => ({ deleted: [] })),
    })

    expect(runCollector).not.toHaveBeenCalled()
    expect(writeSnapshot).not.toHaveBeenCalled()
    expect(summary).toMatchObject({
      status: 'ok',
      noOp: 'all_non_equity',
      total: 0,
      trackedTotal: 1,
      skippedNonEquity: 1,
      priceCount: 0,
      errorCount: 0,
    })
  })

  it('throws empty_universe when the tracked source returns zero instruments', async () => {
    const runCollector = vi.fn(async (codes) => pricePayload(codes))
    await expect(
      collectClosePrices({
        ...noEvidencePortfolios(),
        trackedResult: {
          source: 'unit-test',
          activePortfolioIds: [],
          records: [],
          acquisition: {},
        },
        runCollector,
        writeSnapshotCreateOnly: vi.fn(async () => ({ outcome: 'sealed', sourceRecordHash: 'x' })),
        pruneSnapshots: vi.fn(async () => ({ deleted: [] })),
      })
    ).rejects.toMatchObject({ reason: 'empty_universe' })
    expect(runCollector).not.toHaveBeenCalled()
  })

  it('tolerates per-symbol no-data outcomes up to half the collectible universe without degrading', async () => {
    const writeSnapshot = vi.fn(async () => undefined)
    // HA 12/24 & asst-pd decision: pure no-data outcomes also count toward the
    // over-half rejection gate, so 3 priced + 3 no-data (exact half of 6) writes.
    const summary = await collectClosePrices({
      ...noEvidencePortfolios(),
      trackedResult: {
        source: 'legacy-global-blob',
        trackedStocks: [
          { code: '1503', name: '士電', type: '股票' },
          { code: '2330', name: '台積電', type: '股票' },
          { code: '2317', name: '鴻海', type: '股票' },
          { code: '3443', name: '創意', type: '股票' },
          { code: '4946', name: '辣台北', type: '股票' },
          { code: '6488', name: '環球晶', type: '股票' },
        ],
      },
      runCollector: vi.fn(async () =>
        pricePayload(
          ['1503', '2330', '2317'],
          [
            // structural reason tag (new collector)
            { code: '3443', stage: 'kbars', reason: 'no_data', message: '[redacted]' },
            // legacy no-reason payload, "no Close values" marker
            { code: '4946', stage: 'kbars', message: 'kbars returned no Close values' },
            // legacy no-reason payload, pure-index "contract not found" marker
            {
              code: '6488',
              stage: 'kbars',
              message: 'contract not found in Stocks.TSE/Stocks.OTC',
            },
          ]
        )
      ),
      writeSnapshotCreateOnly: writeSnapshot,
      pruneSnapshots: vi.fn(async () => ({ deleted: [] })),
      now: new Date('2026-06-18T14:05:00.000Z'),
    })

    expect(writeSnapshot).toHaveBeenCalledOnce()
    expect(summary).toMatchObject({
      status: 'ok',
      priceCount: 3,
      errorCount: 0,
      noDataSkips: 3,
    })
    expect(summary.noDataSkipCodes.sort()).toEqual(['3443', '4946', '6488'])
  })

  it('rejects with too_many_missing_prices when pure no-data skips exceed half the universe', async () => {
    const writeSnapshot = vi.fn(async () => undefined)
    // HA 12/24 & asst-pd decision: 3 of 4 missing (even with 0 off-date rows) must
    // refuse to seal so an incomplete contract list does not permanently lock a day.
    await expect(
      collectClosePrices({
        ...noEvidencePortfolios(),
        trackedResult: {
          source: 'legacy-global-blob',
          trackedStocks: [
            { code: '1503', name: '士電', type: '股票' },
            { code: '3443', name: '創意', type: '股票' },
            { code: '4946', name: '辣台北', type: '股票' },
            { code: '6488', name: '環球晶', type: '股票' },
          ],
        },
        runCollector: vi.fn(async () =>
          pricePayload(
            ['1503'],
            [
              { code: '3443', stage: 'kbars', reason: 'no_data', message: '[redacted]' },
              { code: '4946', stage: 'kbars', message: 'kbars returned no Close values' },
              {
                code: '6488',
                stage: 'kbars',
                message: 'contract not found in Stocks.TSE/Stocks.OTC',
              },
            ]
          )
        ),
        writeSnapshotCreateOnly: writeSnapshot,
        pruneSnapshots: vi.fn(async () => ({ deleted: [] })),
        now: new Date('2026-06-18T14:05:00.000Z'),
      })
    ).rejects.toMatchObject({
      reason: 'too_many_missing_prices',
      summary: { degradedReason: 'too_many_missing_prices' },
    })
    expect(writeSnapshot).not.toHaveBeenCalled()
  })

  it('treats a post-collection logout failure as diagnostic, not a degraded cron', async () => {
    const req = createCronRequest()
    const res = createMockResponse()
    const writeSnapshot = vi.fn(async () => undefined)
    const markCronFailureImpl = vi.fn(async () => undefined)
    const markCronSuccessImpl = vi.fn(async () => undefined)
    const notifyAlertImpl = vi.fn(async () => ({ ok: true }))

    await handleCollectClose(req, res, {
      ...noEvidencePortfoliosHandler(),
      trackedResult: {
        source: 'legacy-global-blob',
        trackedStocks: [{ code: '1503', name: '士電', type: '股票' }],
      },
      // Prices collected fine; the only error is a logout cleanup failure.
      runCollector: vi.fn(async () =>
        pricePayload(['1503'], [{ code: null, stage: 'logout', message: 'logout failed' }])
      ),
      writeSnapshotCreateOnly: writeSnapshot,
      pruneSnapshots: vi.fn(async () => ({ deleted: [] })),
      markCronFailureImpl,
      markCronSuccessImpl,
      notifyAlertImpl,
      logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
    })

    expect(res.statusCode).toBe(200)
    expect(res.payload).toMatchObject({
      status: 'ok',
      priceCount: 1,
      errorCount: 0,
      diagnostics: 1,
    })
    expect(writeSnapshot).toHaveBeenCalledOnce()
    expect(markCronSuccessImpl).toHaveBeenCalledOnce()
    expect(markCronFailureImpl).not.toHaveBeenCalled()
    expect(notifyAlertImpl).not.toHaveBeenCalled()
  })

  it('forces read-only flags into the child collector environment', async () => {
    const tmpDir = await mkdtemp(path.join(os.tmpdir(), 'collect-close-child-'))
    tmpDirs.push(tmpDir)
    const stub = path.join(tmpDir, 'collector-stub.mjs')
    const envLog = path.join(tmpDir, 'env-log.json')
    await writeFile(
      stub,
      `
import { writeFileSync } from 'node:fs'
writeFileSync(process.env.ENV_LOG, JSON.stringify({
  readonly: process.env.SHIOAJI_READONLY,
  allowOrder: process.env.SHIOAJI_ALLOW_ORDER,
  args: process.argv.slice(2),
}))
console.log(JSON.stringify({
  date: '2026-06-18',
  asOf: '2026-06-18T13:30:00+08:00',
  prices: { '1503': { close: 241.5, ts: '2026-06-18T13:30:00+08:00', exchange: 'TSE' } },
  errors: [],
}))
`,
      'utf8'
    )

    const payload = await runPythonCollector(['1503'], {
      python: process.execPath,
      script: stub,
      env: {
        ENV_LOG: envLog,
        SHIOAJI_READONLY: 'false',
        SHIOAJI_ALLOW_ORDER: 'true',
      },
    })

    const childEnv = JSON.parse(await readFile(envLog, 'utf8'))
    expect(payload.prices['1503'].close).toBe(241.5)
    expect(childEnv).toMatchObject({
      readonly: 'true',
      allowOrder: 'false',
    })
    expect(childEnv.args).toContain('--codes')
  })

  it('parses collector stdout when native Shioaji messages precede the final JSON', async () => {
    const tmpDir = await mkdtemp(path.join(os.tmpdir(), 'collect-close-stdout-noise-'))
    tmpDirs.push(tmpDir)
    const stub = path.join(tmpDir, 'collector-stdout-noise-stub.mjs')
    await writeFile(
      stub,
      `
process.stdout.write('Response Code: 0 | Event Code: 0 | Info: Session up\\n')
process.stdout.write('Response Code: 200 | Event Code: 16 | Info: kbars\\n')
process.stdout.write(JSON.stringify({
  date: '2026-06-18',
  asOf: '2026-06-18T13:30:00+08:00',
  prices: { '1503': { close: 241.5, ts: '2026-06-18T13:30:00+08:00', exchange: 'TSE' } },
  errors: [],
}) + '\\n')
`,
      'utf8'
    )

    const payload = await runPythonCollector(['1503'], {
      python: process.execPath,
      script: stub,
    })

    expect(payload.prices['1503'].close).toBe(241.5)
    expect(payload.errors).toEqual([])
  })

  it('redacts broker cert-password and account-like values from child collector errors', async () => {
    const tmpDir = await mkdtemp(path.join(os.tmpdir(), 'collect-close-redact-'))
    tmpDirs.push(tmpDir)
    const stub = path.join(tmpDir, 'collector-redact-stub.mjs')
    const sentinels = {
      SHIOAJI_API_KEY: 'SENTINEL_ALPHA_1234',
      SHIOAJI_SECRET_KEY: 'SENTINEL_BRAVO_1234',
      SHIOAJI_CERT_PATH: 'SENTINEL_CHARLIE_1234',
      SHIOAJI_CERT_PASSWORD: 'SENTINEL_DELTA_1234',
      SHIOAJI_ACCOUNT: 'SENTINEL_ECHO_1234',
      SHIOAJI_PERSON_ID: 'SENTINEL_FOXTROT_1234',
    }
    await writeFile(
      stub,
      `
console.error([
  process.env.SHIOAJI_CERT_PASSWORD,
  process.env.SHIOAJI_ACCOUNT,
  process.env.SHIOAJI_PERSON_ID,
].join(' '))
process.exit(9)
`,
      'utf8'
    )

    let caught = null
    try {
      await runPythonCollector(['1503'], {
        python: process.execPath,
        script: stub,
        env: sentinels,
      })
    } catch (error) {
      caught = error
    }

    expect(caught?.message).toContain('[REDACTED:SHIOAJI_CERT_PASSWORD]')
    expect(caught?.message).toContain('[REDACTED:SHIOAJI_ACCOUNT]')
    expect(caught?.message).toContain('[REDACTED:SHIOAJI_PERSON_ID]')
    for (const value of Object.values(sentinels)) {
      expect(
        `${caught?.message}\n${caught?.stderr}\n${caught?.stdout}\n${caught?.cause?.message}`
      ).not.toContain(value)
    }
  })

  it('rejects requests when CRON_SECRET is not configured', async () => {
    process.env.CRON_SECRET = ''
    const req = createCronRequest({ authorization: null })
    const res = createMockResponse()
    const runCollector = vi.fn(async () => pricePayload(['1503']))

    await handleCollectClose(req, res, {
      ...noEvidencePortfoliosHandler(),
      runCollector,
      logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
    })

    expect(res.statusCode).toBe(401)
    expect(res.payload).toEqual({ error: 'Unauthorized' })
    expect(runCollector).not.toHaveBeenCalled()
  })

  it('collector failure degrades the cron response, writes failure marker, and does not throw', async () => {
    const req = createCronRequest()
    const res = createMockResponse()
    const markCronFailureImpl = vi.fn(async () => undefined)
    const markCronSuccessImpl = vi.fn(async () => undefined)
    const notifyAlertImpl = vi.fn(async () => ({ ok: true }))

    await handleCollectClose(req, res, {
      ...noEvidencePortfoliosHandler(),
      trackedResult: {
        source: 'legacy-global-blob',
        trackedStocks: [{ code: '1503', name: '士電', type: '股票' }],
      },
      runCollector: vi.fn(async () => {
        throw new Error('collector down')
      }),
      writeSnapshotCreateOnly: vi.fn(async () => ({ outcome: 'sealed', sourceRecordHash: 'x' })),
      pruneSnapshots: vi.fn(async () => ({ deleted: [] })),
      markCronFailureImpl,
      markCronSuccessImpl,
      notifyAlertImpl,
      logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
    })

    expect(res.statusCode).toBe(200)
    expect(res.payload).toMatchObject({
      status: 'degraded',
      degradedReason: 'no_prices',
    })
    expect(markCronFailureImpl).toHaveBeenCalledOnce()
    expect(markCronSuccessImpl).not.toHaveBeenCalled()
    expect(notifyAlertImpl).toHaveBeenCalledOnce()
  })

  it('unknown/transient per-symbol errors still write the snapshot but mark the cron degraded', async () => {
    const req = createCronRequest()
    const res = createMockResponse()
    const writeSnapshot = vi.fn(async () => undefined)
    const markCronFailureImpl = vi.fn(async () => undefined)
    const markCronSuccessImpl = vi.fn(async () => undefined)

    await handleCollectClose(req, res, {
      ...noEvidencePortfoliosHandler(),
      trackedResult: {
        source: 'legacy-global-blob',
        trackedStocks: [
          { code: '1503', name: '士電', type: '股票' },
          { code: '9999', name: '怪股', type: '股票' },
        ],
      },
      // An unrecognized kbars error (not a known no-data outcome) is treated as a
      // possibly-transient real-equity failure and MUST degrade so it is surfaced.
      runCollector: vi.fn(async () =>
        pricePayload(
          ['1503'],
          [{ code: '9999', stage: 'kbars', message: 'connection reset by peer' }]
        )
      ),
      writeSnapshotCreateOnly: writeSnapshot,
      pruneSnapshots: vi.fn(async () => ({ deleted: [] })),
      markCronFailureImpl,
      markCronSuccessImpl,
      notifyAlertImpl: vi.fn(async () => ({ ok: true })),
      logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
    })

    expect(res.statusCode).toBe(200)
    expect(res.payload).toMatchObject({
      status: 'degraded',
      degradedReason: 'collector_errors',
      priceCount: 1,
      errorCount: 1,
    })
    expect(writeSnapshot).toHaveBeenCalledOnce()
    expect(markCronFailureImpl).toHaveBeenCalledOnce()
    expect(markCronSuccessImpl).not.toHaveBeenCalled()
  })

  it('remote close-price write errors mark failure and never mark cron success', async () => {
    process.env.STORAGE_PRIMARY_CLOSE_PRICE = 'gcs'
    const req = createCronRequest()
    const res = createMockResponse()
    const remoteFailure = new Error('gcs write failed')
    const markCronFailureImpl = vi.fn(async () => undefined)
    const markCronSuccessImpl = vi.fn(async () => undefined)

    await handleCollectClose(req, res, {
      ...noEvidencePortfoliosHandler(),
      trackedResult: {
        source: 'legacy-global-blob',
        trackedStocks: [{ code: '1503', name: '士電', type: '股票' }],
      },
      runCollector: vi.fn(async () => pricePayload(['1503'])),
      writeSnapshot: vi.fn(async () => ({
        key: 'close-price/2026-06-18.json',
        remoteResults: [],
        remoteErrors: [{ backend: 'gcs', error: remoteFailure }],
      })),
      pruneSnapshots: vi.fn(async () => ({ deleted: [] })),
      markCronFailureImpl,
      markCronSuccessImpl,
      notifyAlertImpl: vi.fn(async () => ({ ok: true })),
      logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
    })

    expect(res.statusCode).toBe(200)
    expect(res.payload).toMatchObject({
      status: 'degraded',
      degradedReason: 'snapshot_write_failed',
      priceCount: 1,
    })
    expect(markCronFailureImpl).toHaveBeenCalledOnce()
    expect(markCronSuccessImpl).not.toHaveBeenCalled()
  })

  it('stops starting new collector batches when the wall-clock budget is spent', async () => {
    const runCollector = vi.fn(async (codes) => pricePayload(codes))
    const writeSnapshot = vi.fn(async () => undefined)
    const ticks = [0, 0, 50, 120]
    const clock = () => ticks.shift() ?? 120

    const summary = await collectClosePrices({
      ...noEvidencePortfolios(),
      trackedResult: {
        source: 'legacy-global-blob',
        trackedStocks: ['1000', '1001', '1002', '1003', '1004'].map((code) => ({
          code,
          name: code,
          type: '股票',
        })),
      },
      runCollector,
      writeSnapshotCreateOnly: writeSnapshot,
      pruneSnapshots: vi.fn(async () => ({ deleted: [] })),
      batchSize: 2,
      maxJobMs: 100,
      clock,
      logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
    })

    expect(runCollector).toHaveBeenCalledTimes(2)
    expect(runCollector).toHaveBeenNthCalledWith(1, ['1000', '1001'])
    expect(runCollector).toHaveBeenNthCalledWith(2, ['1002', '1003'])
    expect(writeSnapshot).toHaveBeenCalledOnce()
    expect(summary).toMatchObject({
      status: 'degraded',
      degradedReason: 'time_budget',
      priceCount: 4,
      errorCount: 1,
      skippedTimeBudget: 1,
    })
  })
})
