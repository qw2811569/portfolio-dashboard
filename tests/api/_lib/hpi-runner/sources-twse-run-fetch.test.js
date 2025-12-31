// @vitest-environment node
import { readFileSync } from 'node:fs'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createRealSources, realSources } from '../../../../api/_lib/hpi-runner/sources.js'
import { _resetRetrySpacingForTest } from '../../../../api/_lib/retry-with-backoff.js'
import { hashRecord } from '../../../../api/_lib/jcs.js'

const mocks = vi.hoisted(() => ({ finmind: vi.fn() }))
vi.mock('../../../../api/_lib/finmind-governor.js', () => ({
  queryFinMindDataset: mocks.finmind,
}))

// Real builder + ETF adapter; only external I/O is replaced. This window has no fixture events.
const periodStart = '2026-06-01'
const periodEnd = '2026-06-02'
const expectedUrl =
  'https://www.twse.com.tw/rwd/zh/split/TWTCAU?response=json&startDate=20260601&endDate=20260602'
const table = JSON.parse(
  readFileSync(
    new URL('../../../fixtures/corporate-actions/twse/twtcau-2025-05-06.json', import.meta.url),
    'utf8'
  )
)
const rawText = JSON.stringify({ ...table, startDate: '20260601', endDate: '20260602' })

function harness() {
  let time = 0
  const sent = []
  const network = vi.fn(async (url) => {
    sent.push({ url: String(url), at: time })
    if (String(url) !== expectedUrl) throw new Error(`unexpected external URL: ${url}`)
    return new Response(rawText)
  })
  vi.stubGlobal('fetch', network)
  const options = {
    spacingOptions: {
      now: () => time,
      sleep: async (ms) => {
        time += ms
      },
    },
  }
  const store = {
    putRawObject: vi.fn(async () => {}),
    readManifestHead: vi.fn(async () => null),
    publishManifest: vi.fn(async (manifest) => ({
      sourceKey: `corporate-action-manifests/${manifest.market}/${manifest.code}/${periodStart}_${periodEnd}/${manifest.source}/v1.json`,
      sourceRecordHash: hashRecord(manifest),
    })),
  }
  const certificateFor = async (sources, code) => {
    const result = await sources.certificateFor(
      { code, market: 'twse', instrumentType: 'etf', periodStart, periodEnd, store },
      { signal: new AbortController().signal }
    )
    expect(result).toMatchObject({
      status: 'complete',
      problems: [],
      corporateActions: [],
      certificate: { code },
    })
    return result
  }
  return { options, sent, certificateFor }
}

beforeEach(() => {
  _resetRetrySpacingForTest()
  mocks.finmind.mockReset().mockResolvedValue({ data: [] })
})
afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

describe('#1390 real sources TWSE cache ownership', () => {
  it('P3: two ETF codes in the same window share one TWTCAU send across certificate calls', async () => {
    const h = harness()
    const sources = createRealSources(h.options)
    await h.certificateFor(sources, '0050')
    await h.certificateFor(sources, '00662')
    expect(h.sent).toEqual([{ url: expectedUrl, at: 0 }])
    expect(mocks.finmind).toHaveBeenCalled()
    await h.certificateFor(createRealSources(h.options), '0050')
    expect(h.sent).toEqual([
      { url: expectedUrl, at: 0 },
      { url: expectedUrl, at: 1000 },
    ])
  })

  it('C4: direct realSources consumers fetch the same URL again for each certificate call', async () => {
    const h = harness()
    // Direct consumers use the default real spacing clock, not a worker-owned injected clock.
    await h.certificateFor(realSources, '0050')
    await h.certificateFor(realSources, '0050')
    expect(h.sent.map(({ url }) => url)).toEqual([expectedUrl, expectedUrl])
  })
})
