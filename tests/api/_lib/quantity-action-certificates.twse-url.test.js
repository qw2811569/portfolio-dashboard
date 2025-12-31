// @ts-check
// #1384: exercise the certificate fetch boundary, not only the URL builder.
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { fileURLToPath } from 'node:url'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  buildQuantityActionCertificate,
  buildTwseSummaryUrl,
  CORPORATE_ACTION_UNCERTIFIED,
} from '../../../api/_lib/quantity-action-certificates.js'
import {
  __resetCorporateActionManifestsStoreForTest,
  readManifestVersion,
  readRawObject,
} from '../../../api/_lib/corporate-action-manifests-store.js'

const fixtures = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  '../../fixtures/corporate-actions'
)
const readText = (name) => readFileSync(path.join(fixtures, name), 'utf8')
const readJson = (name) => JSON.parse(readText(name))
const window = { startDate: '2025-06-01', endDate: '2025-06-30' }
// Independent literals: neither the fixture routing nor the expected capture keys use a builder.
const summaryUrls = [
  'https://www.twse.com.tw/rwd/zh/exRight/TWT49U?startDate=20250601&endDate=20250630&response=json',
  'https://www.twse.com.tw/rwd/zh/reducation/TWTAUU?startDate=20250601&endDate=20250630&response=json',
  'https://www.twse.com.tw/rwd/zh/change/TWTB8U?startDate=20250601&endDate=20250630&response=json',
]
const detailUrl =
  'https://www.twse.com.tw/rwd/zh/exRight/TWT49UDetail?STK_NO=1773&T1=20250613&response=json'

function capturedResponses() {
  // The dividend summary/detail and FinMind event are unmodified captured fixtures.
  // The other two coverages are SYNTHETIC empty tables with fixture-derived schemas;
  // they test transport/coverage behavior and make no claim about live market history.
  return new Map([
    [summaryUrls[0], { status: 200, body: readText('twse/twt49u-2025-06.json') }],
    [
      summaryUrls[1],
      {
        status: 200,
        body: JSON.stringify({
          stat: 'OK',
          fields: readJson('twse/twtauu-2024.json').fields,
          data: [],
          strDate: '20250601',
          endDate: '20250630',
        }),
      },
    ],
    [
      summaryUrls[2],
      {
        status: 200,
        body: JSON.stringify({
          stat: 'OK',
          fields: readJson('twse/twtb8u-2019-2026.json').fields,
          data: [],
          params: { startDate: '20250601', endDate: '20250630' },
        }),
      },
    ],
    [detailUrl, { status: 200, body: readText('twse/twt49u-detail-1773-2025-06-13.json') }],
  ])
}

function fakeStoreOptions() {
  const objects = new Map()
  let generation = 1000
  return {
    storagePolicyOverride: { primary: 'gcs', shadowRead: false, shadowWrite: false },
    gcsWriteIfGenerationImpl: vi.fn(async (_bucket, key, body, expected) => {
      if (Number(expected) !== (objects.get(key)?.generation ?? 0))
        throw Object.assign(new Error(`412 ${key}`), { code: 412 })
      generation += 1
      objects.set(key, { body: String(body), generation })
      return { generation }
    }),
    gcsReadWithVersionImpl: vi.fn(async (_bucket, key) => {
      const stored = objects.get(key)
      return stored ? { body: Buffer.from(stored.body), generation: stored.generation } : null
    }),
  }
}

async function buildCertificate(mode, responses = capturedResponses()) {
  const fetched = []
  const fetchImpl = vi.fn(async (url) => {
    fetched.push(url)
    // Native URL parsing without network I/O: strings and URL objects are valid;
    // the plain {url,start,end} descriptor fails before transport.
    if (mode === 'strict') new Request(url)
    // Same key shape as #1118's offline capture lookup, without importing its worker.
    const response = responses.get(String(url))
    if (!response) throw new Error('http_capture_missing')
    return new Response(response.body, { status: response.status })
  })
  const storeOptions = fakeStoreOptions()
  const result = await buildQuantityActionCertificate({
    code: '1773',
    market: 'twse',
    instrumentType: 'equity',
    periodStart: window.startDate,
    periodEnd: window.endDate,
    fetchImpl,
    queryFinMindDatasetImpl: async (dataset, { startDate, endDate }) => ({
      data:
        dataset === 'dividend'
          ? readJson('finmind/TaiwanStockDividend-1773.json').data.filter(
              (row) => row.date >= startDate && row.date <= endDate
            )
          : [],
    }),
    storeOptions,
  })
  return { result, fetched, storeOptions }
}

describe('#1384 TWSE equity certificate URL boundary', () => {
  let localDir
  beforeEach(() => {
    vi.stubEnv('GCS_BUCKET_PRIVATE', 'jcv-test-private')
    localDir = mkdtempSync(path.join(tmpdir(), 'quantity-twse-url-'))
    vi.stubEnv('STORAGE_LOCAL_DATA_DIR', localDir)
    __resetCorporateActionManifestsStoreForTest()
  })
  afterEach(() => {
    vi.unstubAllEnvs()
    rmSync(localDir, { recursive: true, force: true })
    __resetCorporateActionManifestsStoreForTest()
  })

  it.each(['strict', 'capture'])('%s fetch produces a complete 1773 certificate', async (mode) => {
    const { result, fetched, storeOptions } = await buildCertificate(mode)
    // Mutation tooth is certificate DATA: the old descriptor is caught as three
    // failed coverage problems, rather than escaping as TypeError or timeout.
    expect(result.problems, `certificate status=${result.status}`).toEqual([])
    expect(result.status).toBe('complete')
    expect(result.certificate).toMatchObject({ code: '1773', market: 'twse', status: 'complete' })
    expect(result.certificate.sources).toHaveLength(2)
    expect(result.certificate.sources.map((pin) => pin.sourceKey)).toEqual([
      'corporate-action-manifests/twse/1773/2025-06-01_2025-06-30/finmind/v1.json',
      'corporate-action-manifests/twse/1773/2025-06-01_2025-06-30/official/v1.json',
    ])
    expect(result.corporateActions).toHaveLength(1)
    expect(result.corporateActions[0]).toMatchObject({
      family: 'stockDividend',
      effectiveDate: '2025-06-13',
      numerator: '6',
      denominator: '5',
    })
    const fetchedUrls = fetched.map(String)
    expect(fetchedUrls.filter((url) => url !== detailUrl)).toEqual(summaryUrls)
    expect(new Set(fetched.map(String)).size).toBe(4)
    expect(fetched.map(String)).toContain(detailUrl)
    const source = result.certificate.sources.find((pin) => pin.sourceKey.includes('/official/'))
    const stored = await readManifestVersion(source.sourceKey, {
      ...storeOptions,
      expectedHash: source.sourceRecordHash,
    })
    expect(stored.manifest.coverages.map((coverage) => coverage.endpointOrDataset)).toEqual([
      'TWTAUU',
      'TWTB8U',
      'TWT49U',
    ])
    expect(stored.manifest.coverages.map((coverage) => coverage.zeroEventAssertion)).toEqual([
      true,
      true,
      false,
    ])
    for (const coverage of stored.manifest.coverages) {
      expect(coverage.echoedRange).toEqual({ start: window.startDate, end: window.endDate })
      const hash = coverage.coverageObjectKey.split('/').at(-1).slice(0, -5)
      const raw = await readRawObject(hash, storeOptions)
      const url = summaryUrls.find((url) =>
        new URL(url).pathname.endsWith(`/${coverage.endpointOrDataset}`)
      )
      expect(raw.body).toBe(capturedResponses().get(url).body)
    }
    const finmindPin = result.certificate.sources[0]
    const finmind = await readManifestVersion(finmindPin.sourceKey, {
      ...storeOptions,
      expectedHash: finmindPin.sourceRecordHash,
    })
    expect(finmind.manifest.coverages.map((coverage) => coverage.family)).toEqual([
      'capitalReduction',
      'parValueChange',
      'stockDividend',
    ])
    expect(finmind.manifest.coverages.map((coverage) => coverage.zeroEventAssertion)).toEqual([
      true,
      true,
      false,
    ])
    const eventSourceHashes = result.corporateActions[0].sources.map((pin) => pin.sourceRecordHash)
    for (const manifest of [stored.manifest, finmind.manifest]) {
      const rowHashes = manifest.coverages.flatMap((coverage) => coverage.orderedRowHashes)
      expect(rowHashes).toHaveLength(1)
      expect(eventSourceHashes).toContain(rowHashes[0])
    }
  })

  it.each([
    ['HTTP failure', { status: 503, body: 'unavailable' }, 'HTTP 503'],
    ['non-JSON', { status: 200, body: '<html>error</html>' }, 'response is not JSON'],
    [
      'wrong echo',
      {
        status: 200,
        body: JSON.stringify({ ...readJson('twse/twt49u-2025-06.json'), strDate: '20250501' }),
      },
      'range-mismatch',
    ],
  ])('%s summary stays incomplete with its problem', async (_label, response, problem) => {
    const responses = capturedResponses()
    responses.set(summaryUrls[0], response)
    const { result } = await buildCertificate('strict', responses)
    expect(result.status).toBe('incomplete')
    expect(result.reason).toBe(CORPORATE_ACTION_UNCERTIFIED)
    expect(result.problems.join('\n')).toContain('stockDividend/TWT49U:')
    expect(result.problems.join('\n')).toContain(problem)
  })

  it('missing detail stays incomplete after the summaries become reachable', async () => {
    const responses = capturedResponses()
    responses.set(detailUrl, { status: 503, body: 'unavailable' })
    const { result, fetched } = await buildCertificate('strict', responses)
    expect(fetched.map(String)).toContain(detailUrl)
    expect(result.status).toBe('incomplete')
    expect(result.problems.join('\n')).toContain('detail missing or malformed')
    expect(result.corporateActions).toEqual([])
  })

  it.each(['TWT49U', 'TWTAUU', 'TWTB8U'])('preserves the %s builder descriptor', (endpoint) => {
    const built = buildTwseSummaryUrl(endpoint, window)
    expect(built).toEqual({
      url: summaryUrls[['TWT49U', 'TWTAUU', 'TWTB8U'].indexOf(endpoint)],
      start: '20250601',
      end: '20250630',
    })
  })
})
