// @vitest-environment node
import { readFileSync } from 'node:fs'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createRealSources } from '../../../../api/_lib/hpi-runner/sources.js'
import { _resetRetrySpacingForTest } from '../../../../api/_lib/retry-with-backoff.js'
import { hashRecord } from '../../../../api/_lib/jcs.js'

const mocks = vi.hoisted(() => ({ finmind: vi.fn() }))
vi.mock('../../../../api/_lib/finmind-governor.js', () => ({
  queryFinMindDataset: mocks.finmind,
}))
const fixture = (name) =>
  JSON.parse(
    readFileSync(
      new URL(`../../../fixtures/corporate-actions/${name}.json`, import.meta.url),
      'utf8'
    )
  )
const tables = {
  exDailyQ: fixture('tpex/exdailyq-2024-12-26'),
  revivt: fixture('tpex/revivt-2024'),
  pvChgRslt: fixture('tpex/pvchgrslt-2020-2026'),
}
const dividends = fixture('finmind/TaiwanStockDividend-5543').data
// Oracle literals are independent of the URL builder, cache and spacing implementation.
const expectedUrls = [
  'https://www.tpex.org.tw/www/zh-tw/bulletin/exDailyQ?startDate=113%2F12%2F25&endDate=113%2F12%2F26',
  'https://www.tpex.org.tw/www/zh-tw/bulletin/revivt?startDate=2024%2F12%2F25&endDate=2024%2F12%2F26',
  'https://www.tpex.org.tw/www/zh-tw/bulletin/pvChgRslt?startDate=2024%2F12%2F25&endDate=2024%2F12%2F26',
  'https://www.tpex.org.tw/www/zh-tw/bulletin/exDailyQ?startDate=113%2F12%2F24&endDate=113%2F12%2F26',
  'https://www.tpex.org.tw/www/zh-tw/bulletin/revivt?startDate=2024%2F12%2F24&endDate=2024%2F12%2F26',
  'https://www.tpex.org.tw/www/zh-tw/bulletin/pvChgRslt?startDate=2024%2F12%2F24&endDate=2024%2F12%2F26',
]
function harness() {
  let time = 0
  const sent = []
  // Outside the wrapper, builder and adapter: every actual network send is counted here.
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url) => {
      const text = String(url)
      sent.push({ url: text, at: time })
      const index = expectedUrls.indexOf(text)
      if (index < 0) throw new Error(`unexpected external URL: ${text}`)
      const endpoint = ['exDailyQ', 'revivt', 'pvChgRslt'][index % 3]
      const payload = tables[endpoint]
      // Offline range replay: keep the source fields and dividend row; these December windows
      // contain none of the archived reduction/par events. This is not a live TPEx response.
      const data = endpoint === 'exDailyQ' ? payload.tables[0].data : []
      return new Response(
        JSON.stringify({
          ...payload,
          date: index < 3 ? '20241225~20241226' : '20241224~20241226',
          tables: [{ ...payload.tables[0], data, totalCount: data.length }],
        })
      )
    })
  )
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
      sourceKey: `corporate-action-manifests/${manifest.market}/${manifest.code}/${manifest.periodStart}_${manifest.periodEnd}/${manifest.source}/v1.json`,
      sourceRecordHash: hashRecord(manifest),
    })),
  }
  const certificateFor = async (sources, code, periodStart = '2024-12-25') => {
    const result = await sources.certificateFor(
      {
        code,
        market: 'tpex',
        instrumentType: 'equity',
        periodStart,
        periodEnd: '2024-12-26',
        store,
      },
      { signal: new AbortController().signal }
    )
    expect(result).toMatchObject({ status: 'complete', problems: [], certificate: { code } })
    if (code === '5543')
      expect(result.corporateActions).toMatchObject([
        {
          code: '5543',
          family: 'stockDividend',
          effectiveDate: '2024-12-26',
          numerator: '102820593851',
          denominator: '100000000000',
        },
      ])
    else expect(result.corporateActions).toEqual([])
    return result
  }
  return { sent, options, certificateFor }
}
beforeEach(() => {
  _resetRetrySpacingForTest()
  mocks.finmind.mockReset().mockImplementation(async (dataset, { code }) => ({
    data: dataset === 'dividend' && code === '5543' ? dividends : [],
  }))
})
afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

describe('#1393 real sources TPEx fetch witness', () => {
  it('multiple OTC codes × two windows send each exact bulletin URL once, spaced; next run refetches', async () => {
    const h = harness()
    const sources = createRealSources(h.options)
    for (const start of ['2024-12-25', '2024-12-24'])
      for (const code of ['5543', '5314']) await h.certificateFor(sources, code, start)
    expect(h.sent.map(({ url }) => url)).toEqual(expectedUrls)
    expect(h.sent.map(({ at }) => at)).toEqual([0, 1000, 2000, 3000, 4000, 5000])
    const secondRun = createRealSources(h.options)
    await h.certificateFor(secondRun, '5543')
    await h.certificateFor(secondRun, '5314')
    expect(h.sent.map(({ url }) => url)).toEqual([...expectedUrls, ...expectedUrls.slice(0, 3)])
    expect(h.sent.slice(6).map(({ at }) => at)).toEqual([6000, 7000, 8000])
  })
})
