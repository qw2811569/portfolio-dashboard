// @vitest-environment node
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import { runCron } from '../../scripts/cron/run-cron.mjs'
import { executeJob } from '../../scripts/cron/jobs.mjs'
import {
  buildTrackedStocksSnapshot,
  writeTrackedStocksSnapshot,
} from '../../api/_lib/tracked-stocks.js'
import { warmFixture } from '../fixtures/finmind-warm.js'

const day = '2026-12-14'
const now = new Date(day + 'T22:00:00+08:00')
const code = '9999'
let root
const twt48uFixture = fs.readFileSync(
  path.resolve(process.cwd(), 'tests/fixtures/event-calendar/twt48u-20261223.json'),
  'utf8'
)
function stubOfficialTwseFetch() {
  fetch.mockImplementation(async (input) => {
    const href = String(input || '')
    if (href.includes('TWT49U')) {
      return new Response(JSON.stringify({ stat: '很抱歉，沒有符合條件的資料!' }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      })
    }
    if (href.includes('exDailyQ')) {
      const parsed = new URL(href)
      const toCompact = (raw) => {
        const [y, m, d] = String(raw || '').split('/')
        return `${parseInt(y, 10) + 1911}${m}${d}`
      }
      const dateRange = `${toCompact(parsed.searchParams.get('startDate'))}~${toCompact(parsed.searchParams.get('endDate'))}`
      return new Response(
        JSON.stringify({
          date: dateRange,
          stat: 'ok',
          tables: [
            {
              totalCount: 0,
              fields: [
                '除權息日期',
                '代號',
                '名稱',
                '現金股利',
                '每仟股無償配股',
                '現金增資股數',
                '按持股比例仟股認購',
                '權/息',
              ],
              data: [],
            },
          ],
        }),
        { status: 200, headers: { 'content-type': 'application/json' } }
      )
    }
    if (href.includes('twse.com.tw')) {
      return new Response(twt48uFixture, {
        status: 200,
        headers: { 'content-type': 'application/json' },
      })
    }
    throw new Error('offline')
  })
}
const read = (file) => fs.readFileSync(path.join(root, file), 'utf8')
function put(file, value) {
  const full = path.join(root, file)
  fs.mkdirSync(path.dirname(full), { recursive: true })
  fs.writeFileSync(full, JSON.stringify(value))
}
vi.mock('../../scripts/notify-alert.mjs', async (original) => ({
  resolveTelegramConfig: (await original()).resolveTelegramConfig,
  notifyAlert: vi.fn(async () => ({ delivered: true })),
  resolveAlert: vi.fn(),
  checkDailySnapshotFreshnessAlert: vi.fn(),
}))
vi.mock('../../api/_lib/finmind-governor.js', async (original) => ({
  ...(await original()),
  queryFinMindDataset: vi.fn(async (dataset, { code, startDate, endDate }) => {
    if (!startDate || !endDate || dataset === 'news') return []
    const input = new URL('https://fixture.invalid')
    input.search = new URLSearchParams({
      start_date: startDate,
      end_date: endDate,
      dataset,
      code,
    }).toString()
    return warmFixture(input).data.map(({ date }) => ({
      date,
      stock_id: code,
      close: 100,
      open: 100,
      max: 100,
      min: 100,
      Trading_Volume: 10,
      Trading_money: 1000,
      spread: 0,
      Trading_turnover: 10,
      PER: 10,
      PBR: 2,
      dividend_yield: 1,
      name: 'Foreign_Investor',
      buy: 3,
      sell: 2,
      MarginPurchaseYesterdayBalance: 10,
      ShortSaleYesterdayBalance: 11,
      MarginPurchaseTodayBalance: 12,
      ShortSaleTodayBalance: 10,
      ForeignInvestmentShares: 12,
      ForeignInvestmentSharesRatio: 4,
    }))
  }),
}))
vi.mock('../../src/lib/dataAdapters/twseMarginAdapter.js', async (original) => ({
  ...(await original()),
  fetchMarginFromOfficialSourceResult: async (code, { startDate, endDate }) => {
    const input = new URL('https://fixture.invalid')
    input.search = new URLSearchParams({
      start_date: startDate,
      end_date: endDate,
      dataset: 'margin',
      code,
    }).toString()
    const result = warmFixture(input)
    return {
      data: result.data.map((row) => ({ ...row, marginBalance: 12, shortBalance: 10 })),
      provenance: { ...result.provenance, source: 'twse' },
    }
  },
}))
vi.mock('../../api/analyst-reports.js', async (original) => ({
  ...(await original()),
  runAnalystReportsPipeline: vi.fn(async (stock) => ({
    ...stock,
    fetchedAt: now.toISOString(),
    reports: [],
    items: [],
  })),
}))
vi.mock('../../src/lib/dataAdapters/finmindValuationAdapter.js', async (original) => ({
  ...(await original()),
  fetchHistoricalPerBandValuation: vi.fn(async () => ({
    computedAt: new Date().toISOString(),
    method: 'fixture',
  })),
}))
beforeEach(async () => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'daily-'))
  vi.resetModules()
  vi.stubEnv('PD_STORAGE_LOCAL_ONLY', '1')
  vi.stubEnv('STORAGE_LOCAL_DATA_DIR', root)
  vi.stubEnv('WORKSPACE_ROOT', root)
  vi.stubEnv('FINMIND_CACHE_DIR', '')
  vi.stubEnv('HOLDINGS_EVIDENCE_DATA_DIR', '')
  vi.stubEnv('SHIOAJI_COLLECTOR_PYTHON', path.join(root, 'collector'))
  const stamp = day + 'T13:30:00+08:00'
  const payload = {
    date: day,
    asOf: stamp,
    prices: { [code]: { close: 100, ts: stamp, exchange: 'TSE' } },
    errors: [],
  }
  fs.writeFileSync(
    path.join(root, 'collector'),
    "#!/bin/sh\necho '" + JSON.stringify(payload) + "'\n",
    { mode: 0o700 }
  )
  vi.stubEnv('EVENT_COLLECTION_CODES', '')
  vi.stubGlobal(
    'fetch',
    vi.fn(async () => {
      throw new Error('offline')
    })
  )
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(now)
  put('holdings.json', [{ code, name: '測試', qty: 10, price: 100, cost: 90 }])
  await writeTrackedStocksSnapshot(
    'me',
    buildTrackedStocksSnapshot({
      portfolioId: 'me',
      stocks: [{ code, name: '測試', type: '股票' }],
      now,
    })
  )
})
afterEach(() => {
  const selfCalls = fetch.mock.calls.filter(
    ([url]) =>
      String(url).includes('/api/') &&
      /^https?:\/\/(localhost|127[.]|internal[.]invalid)/.test(String(url))
  )
  expect.soft(selfCalls).toHaveLength(0)
  vi.useRealTimers()
  vi.unstubAllEnvs()
  vi.unstubAllGlobals()
  fs.rmSync(root, { recursive: true, force: true })
})
async function twice(job, file, at = now) {
  const execute = vi.fn(executeJob)
  const run = () => runCron([job], { now: at, execute })
  const status = await run()
  if (status === 4) await execute.mock.results[0]?.value
  expect(status).toBe(0)
  const before = read(file)
  expect(before.length).toBeGreaterThan(1)
  expect(await run()).toBe(0)
  expect(read(file)).toBe(before)
  expect(execute).toHaveBeenCalledTimes(1)
}
it('collect-news writes feed and coverage', async () => {
  fetch.mockImplementation(async () => new Response('<rss><channel></channel></rss>'))
  await twice('collect-news', 'news-feed/latest.json')
  expect(JSON.parse(read('news-feed/coverage/latest.json'))).toBeTruthy()
})
it('collect-daily-events covers the local tracked roster', async () => {
  stubOfficialTwseFetch()
  await twice('collect-daily-events', 'daily-events/latest.json')
  const saved = JSON.parse(read('daily-events/latest.json'))
  expect(saved.stockCodes).toEqual([code])
  expect(saved.stats).toMatchObject({ stockCount: 1, finmindAttempted: 1, finmindFailed: 0 })
})
it('collect-daily-events preserves last-good and exits non-zero when news succeeds but every official source fails', async () => {
  const before = {
    generatedAt: day + 'T00:00:00Z',
    stockCodes: [code],
    events: [{ id: 'prev-good' }],
  }
  put('daily-events/latest.json', before)
  const { queryFinMindDataset } = await import('../../api/_lib/finmind-governor.js')
  queryFinMindDataset.mockResolvedValueOnce([
    { title: '測試法說會', date: day, link: 'https://example.com/a' },
  ])
  const status = await runCron(['collect-daily-events'], { now, execute: executeJob })
  expect(status).not.toBe(0)
  expect(JSON.parse(read('daily-events/latest.json'))).toEqual(before)
  expect(fs.existsSync(path.join(root, 'cron-runs/collect-daily-events', day + '.json'))).toBe(
    false
  )
  expect(JSON.parse(read('last-success-collect-daily-events.json')).lastAttemptStatus).toBe(
    'failed'
  )
})
it('collect-daily-events does not complete on an empty roster', async () => {
  const before = { generatedAt: day + 'T00:00:00Z', stockCodes: [code] }
  put('daily-events/latest.json', before)
  const roster = 'tracked-stocks__me__latest.json'
  put(roster, { ...JSON.parse(read(roster)), stocks: [], count: 0 })
  expect(await runCron(['collect-daily-events'], { now, execute: executeJob })).toBe(3)
  expect(JSON.parse(read('daily-events/latest.json'))).toEqual(before)
  expect(fs.existsSync(path.join(root, 'cron-runs/collect-daily-events', day + '.json'))).toBe(
    false
  )
  expect(JSON.parse(read('last-success-collect-daily-events.json')).lastAttemptStatus).toBe(
    'failed'
  )
})
it('collect-target-prices materializes the accepted analyst snapshot', async () => {
  await twice('collect-target-prices', 'target-prices/' + code + '.json')
  expect(JSON.parse(read('analyst-reports/' + code + '.json')).fetchedAt).toBe(now.toISOString())
})
it('compute-valuations uses the local roster', async () => {
  await close()
  await twice('compute-valuations', 'valuation/' + code + '.json')
})
it('finmind-health writes the tier check', async () => {
  vi.stubEnv('FINMIND_TOKEN', 'fixture')
  fetch.mockImplementation(async () =>
    Response.json({
      level_title: 'Backer',
      BackerInfo: { subscription_expired_date: '2027-06-01' },
    })
  )
  await twice('finmind-health', 'finmind-health/finmind-tier-health.json')
})
it('archives the four corporate action tables', async () => {
  const files = {
    TWTC9U: 'twse/twtc9u-current.json',
    TWTB7U: 'twse/twtb7u-current.json',
    pvChgAnn: 'tpex/pvchgann-current-2026-09-11.json',
    decap: 'tpex/decap-current-2026-09-11.json',
  }
  fetch.mockImplementation(
    async (url) =>
      new Response(
        fs.readFileSync(
          'tests/fixtures/corporate-actions/' +
            files[Object.keys(files).find((key) => String(url).includes('/' + key))]
        )
      )
  )
  await twice(
    'collect-corporate-action-preannouncements',
    'cron-runs/collect-corporate-action-preannouncements/' + day + '.json'
  )
  expect(
    fs
      .readdirSync(path.join(root, 'corporate-actions'), { recursive: true })
      .filter((f) => f.endsWith('index.json'))
  ).toHaveLength(4)
})
const warmDatasets = ['price', 'institutional', 'margin', 'shareholding', 'valuation']
it.each(
  warmDatasets.flatMap((dataset) => [
    [dataset, false],
    [dataset, true],
  ])
)(
  'warms %s through the real day cache (explicit FINMIND_CACHE_DIR: %s)',
  async (dataset, explicit) => {
    if (explicit) vi.stubEnv('FINMIND_CACHE_DIR', path.join(root, 'finmind-cache'))
    await twice(
      'warm-finmind-dataset@' + dataset,
      'finmind-cache/day/' + dataset + '/' + code + '/' + day + '.json'
    )
    const { readLastSuccess } = await import('../../api/_lib/last-success-store.js')
    expect(await readLastSuccess('warm-finmind-' + dataset, null)).toMatchObject({
      lastAttemptStatus: 'success',
      lastSuccessAt: now.toISOString(),
    })
  },
  30000
)
it('warm health accepts the actual five daily warm outputs in prod-check', async () => {
  for (const dataset of warmDatasets) {
    expect(await runCron(['warm-finmind-dataset@' + dataset], { now }), dataset).toBe(0)
    expect(fs.existsSync(path.join(root, 'finmind-cache/day', dataset, code, day + '.json'))).toBe(
      true
    )
  }
  const offline = "globalThis.fetch = async () => { throw new Error('offline') }"
  const { status, stdout, stderr } = spawnSync(
    process.execPath,
    [
      '--import',
      'data:text/javascript,' + encodeURIComponent(offline),
      'scripts/prod-check.mjs',
      '--data-dir',
      root,
      '--log-dir',
      path.join(root, 'logs'),
      // After every warm job is due, whatever its start time.
      '--now',
      day + 'T23:59:00+08:00',
    ],
    { env: { HOME: root }, encoding: 'utf8', timeout: 16000 }
  )
  expect(status, stderr).toBe(0)
  const item = JSON.parse(stdout).items.find((row) => row.id === 'finmind-day-cache')
  expect(item).toMatchObject({ status: 'ok', latest: day, expected: day, detail: '' })
}, 60000)

it('warm health passes anonymous gap counts through a real failure marker into local reports', async () => {
  const warmer = await import('../../api/cron/warm-finmind-dataset.js')
  const spy = vi.spyOn(warmer, 'runWarmer').mockResolvedValue({
    unknownEmpty: 1,
    unknowns: [{ code: 'PRIVATE_A', reason: 'PRIVATE_ERROR' }],
    incomplete: [{ code: 'PRIVATE_B', missingDays: [day] }],
    coverageGaps: [
      { code: 'PRIVATE_B', missingDays: [day] },
      { code: 'PRIVATE_C', missingDays: ['2026-12-11', day] },
    ],
  })
  try {
    expect(await runCron(['warm-finmind-dataset@shareholding'], { now })).toBe(3)
    const marker = JSON.parse(read('last-success-warm-finmind-shareholding.json'))
    expect(marker.lastAttemptStatus).toBe('failed')
    expect(marker.reason).toMatchObject({
      unknownEmpty: { count: 1, missingDays: [null] },
      incomplete: { count: 1, missingDays: [1] },
      coverageGaps: { count: 2, missingDays: [1, 2] },
    })
    expect(JSON.stringify(marker)).not.toContain('PRIVATE_')
    expect(await runCron(['server-health'], { now })).toBe(3)
    const report = JSON.parse(read('server-health/' + day + '.json'))
    const check = report.checks.find((row) => row.id === 'cron-marker-warm-finmind-shareholding')
    expect(check.details.gaps).toEqual(marker.reason)
    expect(read('server-health/latest.md')).toContain('coverageGaps')
    expect(JSON.stringify(report)).not.toContain('PRIVATE_')
  } finally {
    spy.mockRestore()
  }
})

it('warm health retains provider-confirmed empties in successful daily receipts', async () => {
  const warmer = await import('../../api/cron/warm-finmind-dataset.js')
  const evidence = [{ code, reason: 'provider-reported-empty' }]
  const spy = vi.spyOn(warmer, 'runWarmer').mockResolvedValue({
    confirmedEmpty: 1,
    confirmedEmptyEvidence: evidence,
  })
  try {
    const job = 'warm-finmind-dataset@institutional'
    expect(await runCron([job], { now })).toBe(0)
    expect(
      JSON.parse(read('cron-runs/' + job + '/' + day + '.json')).confirmedEmptyEvidence
    ).toEqual(evidence)
  } finally {
    spy.mockRestore()
  }
})

it.each(['deep-scan', 'server-health'])(
  'runs %s against previous-day products without VM probes',
  async (job) => {
    const date = '2026-12-11'
    put('close-price/' + date + '.json', { date })
    put('snapshot/daily-manifest/2026-12-13.json', { snapshotDate: '2026-12-13' })
    put('snapshot/morning-note/' + date + '.json', {
      marketDate: date,
      status: 'fresh',
      portfolios: {
        me: {
          format: 'fixed-blocks',
          staleStatus: 'fresh',
          blocks: [{ id: 'summary', type: 'summary', text: '1/1 檔有報價。' }],
        },
      },
    })
    put('analysis-history-index.json', {
      reports: [{ expectedMarketDate: date, analysisStatus: 'succeeded' }],
    })
    put('daily-events/latest.json', { generatedAt: now.toISOString(), stockCodes: [code] })
    put('news-feed/latest.json', { collectedAt: now.toISOString() })
    put('finmind-health/finmind-tier-health.json', { updatedAt: now.toISOString() })
    put('chips-correctness/latest.json', { targetDate: date, ran: true })
    for (const dataset of warmDatasets)
      put('last-success-warm-finmind-' + dataset + '.json', { lastSuccessAt: date + 'T12:00:00Z' })
    await twice(job, job + '/latest.md')
    expect(fetch).not.toHaveBeenCalled()
  }
)
it.each([
  ['missing portfolios', { status: 'fresh' }],
  [
    'owner failed while second portfolio is fresh',
    {
      status: 'fresh',
      portfolios: {
        me: { staleStatus: 'failed', blocks: [] },
        second: {
          staleStatus: 'fresh',
          blocks: [{ id: 'summary', type: 'summary', text: '1/1 檔有報價。' }],
        },
      },
    },
  ],
])('server-health fails morning-note when %s', async (_, saved) => {
  const date = '2026-12-11'
  put('snapshot/morning-note/' + date + '.json', { marketDate: date, ...saved })
  await executeJob('server-health', { now, root, day })
  const { checks } = JSON.parse(read('server-health/' + day + '.json'))
  expect(checks.find((item) => item.id === 'morning-note').status).toBe('fail')
})
it.each([
  ['no roster', { stockCodes: [] }],
  ['no usable fetch', { stockCodes: [code], stats: { finmindAttempted: 1, finmindFailed: 1 } }],
  [
    'a covered roster',
    { stockCodes: [code], stats: { finmindAttempted: 1, finmindFailed: 0 } },
    'pass',
  ],
])(
  'server-health judges a fresh events file with %s by its content',
  async (_, saved, status = 'fail') => {
    put('daily-events/latest.json', { generatedAt: now.toISOString(), ...saved })
    await executeJob('server-health', { now, root, day })
    const { checks } = JSON.parse(read('server-health/' + day + '.json'))
    expect(checks.find((item) => item.id === 'events').status).toBe(status)
  }
)
async function close() {
  await twice('collect-close', 'close-price/' + day + '.json')
  expect(JSON.parse(read('holdings-evidence/portfolios/me/' + day + '.json')).economicDate).toBe(
    day
  )
}
async function snapshot() {
  await close()
  put('research-index.json', { schemaVersion: 1, items: [] })
  put('strategy-brain.json', { schemaVersion: 4, rules: [] })
  put('analysis-history-index.json', { schemaVersion: 1, reports: [] })
  await twice('daily-snapshot', 'snapshot/daily-manifest/' + day + '.json')
  expect(
    JSON.parse(read('portfolio-snapshots/portfolios__me__snapshots__' + day + '.json')).date
  ).toBe(day)
}
it('seals close and holdings, publishes the snapshot and its portfolio', snapshot, 20000)
it('runs benchmark verification and saves the verdict state', async () => {
  await twice('benchmark-lane-verify', 'benchmark-verify/snapshot__benchmark-verify__state.json')
}, 30000)
vi.mock('../../api/_lib/ai-provider.js', async (original) => ({
  ...(await original()),
  ensureAiConfigured: () => {},
  callAiRaw: vi.fn(async (payload) => {
    if (!payload.messages[0].content.startsWith('{'))
      return {
        content: [
          {
            type: 'text',
            text: [
              '## 今日總結',
              '本日觀察摘要。',
              '## 📈 STOCK_SIGNALS',
              '```json',
              JSON.stringify({
                schemaVersion: 1,
                STOCK_SIGNALS: [
                  {
                    code,
                    name: '測試',
                    signal: '順風 · 加碼有理',
                    convictionTier: 'medium',
                    coverageStatus: 'ok',
                    verdict: '今日收盤高於前日，明天檢查量能。',
                    evidenceBullets: ['收盤價 100', '前日收盤 99'],
                    tags: ['測試'],
                    missingData: [],
                  },
                ],
              }),
              '```',
            ].join('\n'),
          },
        ],
      }
    const prompt = JSON.parse(payload.messages[0].content)
    return {
      content: [
        {
          type: 'text',
          text: JSON.stringify({
            accuracyStatus: 'pass',
            confidence: 0.9,
            headline: '先看公開資訊',
            summary: '今日公告摘要',
            lead: '留意公告日期與進度。',
            items: prompt.items.map((item) => ({
              sourceId: item.id,
              tone: 'watch',
              title: '公司公告',
              body: '留意公告日期。',
            })),
          }),
        },
      ],
    }
  }),
}))
it('writes a morning note without Blob or HTTP self calls', async () => {
  const prevDay = '2026-12-11'
  const ts = `${prevDay}T13:30:00+08:00`
  put(`close-price/${prevDay}.json`, {
    date: prevDay,
    asOf: ts,
    basis: 'shioaji-raw',
    prices: { [code]: { close: 100, previousClose: 98, ts, exchange: 'TSE' } },
    errors: [],
    meta: {
      source: 'shioaji',
      sourceUniverse: 'active',
      collector: 'fixture',
      collectedAt: `${prevDay}T14:00:00.000Z`,
      universeCount: 1,
      trackedTotal: 1,
      skippedNonEquity: 0,
      noDataSkips: 0,
      noDataSkipCodes: [],
      diagnostics: 0,
      priceCount: 1,
      errorCount: 0,
      readOnly: { SHIOAJI_READONLY: 'true', SHIOAJI_ALLOW_ORDER: 'false' },
    },
  })
  await twice('morning-note', 'snapshot/morning-note/' + day + '.json')
}, 20000)
it('checks the latest chips snapshot', async () => {
  const windowDates = ['2026-12-14', '2026-12-11', '2026-12-10', '2026-12-09', '2026-12-08']
  for (const [i, date] of [
    '2026-11-27',
    '2026-11-30',
    '2026-12-01',
    '2026-12-02',
    '2026-12-03',
    '2026-12-04',
    '2026-12-07',
    '2026-12-08',
    '2026-12-09',
    '2026-12-10',
    '2026-12-11',
    day,
  ].entries())
    put('chips-snapshot/' + date + '.json', {
      date,
      holdings: {
        [code]: {
          code,
          inst: 0,
          margin: 0,
          big: 10 + (i % 3),
          asOf: { inst: date, margin: date, big: date },
          asOfWindow: {
            inst: date === day ? windowDates : [date],
            margin: date === day ? [day, '2026-12-08'] : [date],
          },
        },
      },
      meta: {},
    })
  await twice('chips-correctness-gate', 'chips-correctness/latest.json')
})
it('generates a fixed-format closing analysis without AI keys, snapshot, or network', async () => {
  await close()
  await twice('generate-daily-analysis', 'analysis-history-index.json')
  const report = JSON.parse(read('analysis-history-index.json')).reports[0]
  expect(report.reportFormat).toBe('fixed')
  expect(report.analysisStatus).toMatch(/succeeded|partial/)
  expect(report.aiInsight).toBe('')
  expect(report).not.toHaveProperty('snapshotAvailable')
}, 30000)
it('confirms a preliminary fixed-format closing report offline', async () => {
  await close()
  put('chips-snapshot/' + day + '.json', {
    date: day,
    generatedAt: day + 'T14:50:00Z',
    holdings: { [code]: { verdict: '偏多', reason: '外資買超' } },
  })
  await twice('generate-daily-analysis', 'analysis-history-index.json')
  const generated = JSON.parse(read('analysis-history-index.json')).reports[0]
  put('analysis-history-index.json', {
    syncedAt: now.toISOString(),
    schemaVersion: 1,
    reports: [
      {
        ...generated,
        analysisStage: 't0-preliminary',
        analysisStatus: 'partial',
        finmindConfirmation: {
          ...generated.finmindConfirmation,
          status: 'preliminary',
          coreConfirmed: false,
          fullConfirmed: false,
        },
      },
    ],
  })
  await twice('confirm-daily-report', 'analysis-history-index.json')
  const confirmed = JSON.parse(read('analysis-history-index.json')).reports[0]
  expect(confirmed.reportFormat).toBe('fixed')
  expect(confirmed.analysisStage).toBe('t1-confirmed')
  expect(confirmed.id).toBe(generated.id)
}, 30000)
it('confirms a preliminary report', async () => {
  put('analysis-history-index.json', {
    syncedAt: now.toISOString(),
    schemaVersion: 1,
    reports: [
      {
        id: 101,
        date: '2026/12/14',
        time: '18:03',
        totalTodayPnl: 1200,
        changes: [{ code, name: '測試', type: '股票', price: 100 }],
        aiInsight: '測試',
        analysisStage: 't0-preliminary',
        analysisVersion: 1,
        finmindConfirmation: {
          expectedMarketDate: day,
          status: 'preliminary',
          applicableDatasets: 4,
          confirmedDatasets: 0,
          pendingCodes: [code],
        },
      },
    ],
  })
  await twice('confirm-daily-report', 'analysis-history-index.json')
  expect(JSON.parse(read('analysis-history-index.json')).reports[0].analysisStage).toBe(
    't1-confirmed'
  )
}, 30000)

it('runs HPI promote in a separate Node process without cloud credentials', async () => {
  await close()
  const runDay = '2026-12-15'
  const bootstrapDay = '2026-12-11'
  const { writeClosePrices } = await import('../../api/_lib/close-price-store.js')
  const { sealHoldingsEvidence } = await import('../../api/_lib/holdings-evidence-store.js')
  await writeClosePrices(bootstrapDay, {
    date: bootstrapDay,
    asOf: `${bootstrapDay}T13:30:00+08:00`,
    basis: 'shioaji-raw',
    prices: {
      [code]: { close: 100, previousClose: 99, ts: `${bootstrapDay}T13:30:00+08:00`, exchange: 'TSE' },
    },
    errors: [],
    meta: {
      source: 'shioaji',
      sourceUniverse: 'active',
      collector: 'fixture',
      collectedAt: `${bootstrapDay}T14:00:00.000Z`,
      universeCount: 1,
      trackedTotal: 1,
      skippedNonEquity: 0,
      noDataSkips: 0,
      noDataSkipCodes: [],
      diagnostics: 0,
      priceCount: 1,
      errorCount: 0,
      readOnly: { SHIOAJI_READONLY: 'true', SHIOAJI_ALLOW_ORDER: 'false' },
    },
  })
  await sealHoldingsEvidence({
    schemaVersion: 1,
    portfolioId: 'me',
    economicDate: bootstrapDay,
    rows: [{ code, qty: '10' }],
    sourceKind: 'brain',
    sourceSha256: '0'.repeat(64),
    runId: 'bootstrap-fixture',
    sealedAt: `${bootstrapDay}T14:00:00.000Z`,
  })
  const twt49uFields = JSON.parse(
    fs.readFileSync(
      path.resolve(process.cwd(), 'tests/fixtures/corporate-actions/twse/twt49u-2025-06.json'),
      'utf8'
    )
  ).fields
  const twtb8uFields = JSON.parse(
    fs.readFileSync(
      path.resolve(process.cwd(), 'tests/fixtures/corporate-actions/twse/twtb8u-2019-2026.json'),
      'utf8'
    )
  ).fields
  const { spawnSync } = await import('node:child_process')
  const preload = path.join(root, 'offline.mjs')
  fs.writeFileSync(
    preload,
    `
 const RealDate=Date
 const fixedNow=RealDate.parse(process.env.TEST_FIXED_NOW||'2026-12-15T23:25:00+08:00')
 globalThis.Date=class extends RealDate{
   constructor(...args){super(...(args.length?args:[fixedNow]))}
   static now(){return fixedNow}
 }
 const twt49uFields=${JSON.stringify(twt49uFields)}
 const twtb8uFields=${JSON.stringify(twtb8uFields)}
 globalThis.fetch=async input=>{
   const u=new URL(input)
   const dataset=u.searchParams.get('dataset')
   if(dataset==='TaiwanStockInfo'||dataset==='TaiwanStockInfoWithWarrant'){
     const warrant=dataset.endsWith('Warrant')
     return Response.json({status:200,msg:'success',data:[{stock_id:warrant?'999999':'9999',stock_name:'測試',type:'twse',industry_category:warrant?'權證':'測試產業'}]})
   }
   if(dataset==='TaiwanStockDividend'||dataset==='TaiwanStockCapitalReductionReferencePrice'||dataset==='TaiwanStockParValueChange'||dataset==='TaiwanStockSplitPrice'){
     return Response.json({status:200,msg:'success',data:[]})
   }
   if(u.pathname.endsWith('t187ap03_L'))return Response.json([{'公司代號':'9999','公司名稱':'測試','公司簡稱':'測試','出表日期':'1151214','產業別':'01','上市日期':'1090101'}])
   if(u.pathname.includes('TWT49U')){
     return Response.json({stat:'OK',strDate:u.searchParams.get('startDate'),endDate:u.searchParams.get('endDate'),fields:twt49uFields,data:[]})
   }
   if(u.pathname.includes('TWTAUU')){
     return new Response('{"stat":"很抱歉，沒有符合條件的資料!"}',{status:200})
   }
   if(u.pathname.includes('TWTB8U')){
     return Response.json({stat:'OK',params:{startDate:u.searchParams.get('startDate'),endDate:u.searchParams.get('endDate')},fields:twtb8uFields,data:[]})
   }
   throw new Error('offline')
 }
 `
  )
  const options = {
    env: {
      PD_STORAGE_LOCAL_ONLY: '1',
      STORAGE_LOCAL_DATA_DIR: root,
      NODE_OPTIONS: '--import=' + preload,
      PATH: root,
    },
    encoding: 'utf8',
    timeout: 30000,
  }
  const invoke = () =>
    spawnSync(
      process.execPath,
      ['scripts/cron/run-cron.mjs', 'holdings-price-index', '--date', runDay],
      options
    )
  // Empty canonical store: scheduled run must refuse to auto-bootstrap.
  const unbootstrapped = invoke()
  expect(unbootstrapped.status).toBe(3)
  expect(unbootstrapped.stderr).toContain('正式區還沒啟用，要先手動跑一次')
  expect(fs.existsSync(path.join(root, 'hpi-receipts', runDay + '.json'))).toBe(false)
  expect(
    fs.existsSync(path.join(root, 'holdings-price-index', 'portfolios', 'me', 'heads', 'current.json'))
  ).toBe(false)

  // Manual bootstrap on 2026-12-11 creates the canonical head (15m earlier so its lease expires).
  const bootstrap = spawnSync(
    process.execPath,
    ['scripts/compute-holdings-price-index.mjs', '--mode', 'promote', '--target-date', bootstrapDay],
    {
      ...options,
      env: { ...options.env, TEST_FIXED_NOW: '2026-12-15T23:10:00+08:00' },
    }
  )
  expect(bootstrap.status, `${bootstrap.stdout}\n${bootstrap.stderr}`).toBe(0)
  expect(
    JSON.parse(read('holdings-price-index/portfolios/me/heads/current.json')).latestObservationDate
  ).toBe(bootstrapDay)

  // Scheduled run now proceeds and advances head from 2026-12-11 to 2026-12-14.
  const result = invoke()
  const receiptText = fs.existsSync(path.join(root, 'hpi-receipts', runDay + '.json'))
    ? read('hpi-receipts/' + runDay + '.json')
    : 'NO_RECEIPT'
  expect(result.status, `${result.stdout}\n${result.stderr}\n${receiptText}`).toBe(0)
  expect(JSON.parse(read('hpi-receipts/' + runDay + '.json'))).toMatchObject({
    targetDate: day,
    mode: 'promote',
    exitCode: 0,
  })
  expect(invoke().stdout).toContain('already done')
  expect(
    JSON.parse(read('holdings-price-index/portfolios/me/heads/current.json')).latestObservationDate
  ).toBe(day)
}, 35000)

async function setupHpiOfflineEnv(dates) {
  const { writeClosePrices } = await import('../../api/_lib/close-price-store.js')
  const { sealHoldingsEvidence } = await import('../../api/_lib/holdings-evidence-store.js')
  for (const d of dates) {
    await writeClosePrices(d, {
      date: d,
      asOf: `${d}T13:30:00+08:00`,
      basis: 'shioaji-raw',
      prices: {
        [code]: { close: 100, previousClose: 99, ts: `${d}T13:30:00+08:00`, exchange: 'TSE' },
      },
      errors: [],
      meta: {
        source: 'shioaji',
        sourceUniverse: 'active',
        collector: 'fixture',
        collectedAt: `${d}T14:00:00.000Z`,
        universeCount: 1,
        trackedTotal: 1,
        skippedNonEquity: 0,
        noDataSkips: 0,
        noDataSkipCodes: [],
        diagnostics: 0,
        priceCount: 1,
        errorCount: 0,
        readOnly: { SHIOAJI_READONLY: 'true', SHIOAJI_ALLOW_ORDER: 'false' },
      },
    })
    await sealHoldingsEvidence({
      schemaVersion: 1,
      portfolioId: 'me',
      economicDate: d,
      rows: [{ code, qty: '10' }],
      sourceKind: 'brain',
      sourceSha256: '0'.repeat(64),
      runId: `hpi-fixture-${d}`,
      sealedAt: `${d}T14:00:00.000Z`,
    })
  }
  const twt49uFields = JSON.parse(
    fs.readFileSync(
      path.resolve(process.cwd(), 'tests/fixtures/corporate-actions/twse/twt49u-2025-06.json'),
      'utf8'
    )
  ).fields
  const twtb8uFields = JSON.parse(
    fs.readFileSync(
      path.resolve(process.cwd(), 'tests/fixtures/corporate-actions/twse/twtb8u-2019-2026.json'),
      'utf8'
    )
  ).fields
  const preload = path.join(root, 'hpi-offline-rollout.mjs')
  fs.writeFileSync(
    preload,
    `
 const RealDate=Date
 const fixedNow=RealDate.parse(process.env.TEST_FIXED_NOW||'2026-12-31T23:10:00+08:00')
 globalThis.Date=class extends RealDate{
   constructor(...args){super(...(args.length?args:[fixedNow]))}
   static now(){return fixedNow}
 }
 const twt49uFields=${JSON.stringify(twt49uFields)}
 const twtb8uFields=${JSON.stringify(twtb8uFields)}
 globalThis.fetch=async input=>{
   const u=new URL(input)
   const dataset=u.searchParams.get('dataset')
   if(dataset==='TaiwanStockInfo'||dataset==='TaiwanStockInfoWithWarrant'){
     const warrant=dataset.endsWith('Warrant')
     return Response.json({status:200,msg:'success',data:[{stock_id:warrant?'999999':'9999',stock_name:'測試',type:'twse',industry_category:warrant?'權證':'測試產業'}]})
   }
   if(dataset==='TaiwanStockDividend'||dataset==='TaiwanStockCapitalReductionReferencePrice'||dataset==='TaiwanStockParValueChange'||dataset==='TaiwanStockSplitPrice'){
     return Response.json({status:200,msg:'success',data:[]})
   }
   if(u.pathname.endsWith('t187ap03_L'))return Response.json([{'公司代號':'9999','公司名稱':'測試','公司簡稱':'測試','出表日期':'1151231','產業別':'01','上市日期':'1090101'}])
   if(u.pathname.includes('TWT49U')){
     return Response.json({stat:'OK',strDate:u.searchParams.get('startDate'),endDate:u.searchParams.get('endDate'),fields:twt49uFields,data:[]})
   }
   if(u.pathname.includes('TWTAUU')){
     return new Response('{"stat":"很抱歉，沒有符合條件的資料!"}',{status:200})
   }
   if(u.pathname.includes('TWTB8U')){
     return Response.json({stat:'OK',params:{startDate:u.searchParams.get('startDate'),endDate:u.searchParams.get('endDate')},fields:twtb8uFields,data:[]})
   }
   throw new Error('offline')
 }
 `
  )
  return (args, fixedNowIso) =>
    spawnSync(process.execPath, ['scripts/compute-holdings-price-index.mjs', ...args], {
      env: {
        PD_STORAGE_LOCAL_ONLY: '1',
        STORAGE_LOCAL_DATA_DIR: root,
        NODE_OPTIONS: '--import=' + preload,
        TEST_FIXED_NOW: fixedNowIso,
        PATH: root,
      },
      encoding: 'utf8',
      timeout: 30000,
    })
}

it('M4: shadow precheck on 12/31 requires --target-date 2026-12-31; omitting it hits target_behind_head', async () => {
  const runHpiCli = await setupHpiOfflineEnv(['2026-12-31'])

  // Simulate old 22:20 shadow run moving shadow head to 2026-12-31.
  const first = runHpiCli(['--mode', 'shadow', '--target-date', '2026-12-31'], '2026-12-31T22:20:00+08:00')
  expect(first.status, `${first.stdout}\n${first.stderr}`).toBe(0)
  expect(
    JSON.parse(read('holdings-price-index-shadow/portfolios/me/heads/current.json'))
      .latestObservationDate
  ).toBe('2026-12-31')

  // Without --target-date, default target is 2026-12-30 → target_behind_head / exit 1.
  const omitted = runHpiCli(['--mode', 'shadow'], '2026-12-31T23:10:00+08:00')
  expect(omitted.status).toBe(1)
  expect(JSON.parse(omitted.stdout.trim())).toMatchObject({
    mode: 'shadow',
    targetDate: '2026-12-30',
    exitCode: 1,
    outcome: 'target_behind_head',
  })

  // Explicit --target-date 2026-12-31 on an already-2026-12-31 shadow head → exit 0, up_to_date.
  const explicit = runHpiCli(['--mode', 'shadow', '--target-date', '2026-12-31'], '2026-12-31T23:10:00+08:00')
  expect(explicit.status, `${explicit.stdout}\n${explicit.stderr}`).toBe(0)
  const receipt = JSON.parse(explicit.stdout.trim())
  expect(receipt).toMatchObject({
    mode: 'shadow',
    targetDate: '2026-12-31',
    exitCode: 0,
    outcome: 'up_to_date',
  })
  expect(receipt.portfolios[0]).toMatchObject({
    portfolioId: 'me',
    headReadback: 'verified',
    head: expect.objectContaining({ latestObservationDate: '2026-12-31' }),
  })
}, 35000)

it('M5: immediate second promote returns plan_busy without changing canonical head; waiting 5m advances to 12/30 with N=6', async () => {
  const dates = [
    '2026-12-18',
    '2026-12-21',
    '2026-12-22',
    '2026-12-23',
    '2026-12-24',
    '2026-12-28',
    '2026-12-29',
    '2026-12-30',
  ]
  const runHpiCli = await setupHpiOfflineEnv(dates)

  // Step 2: bootstrap canonical head at 2026-12-18.
  const first = runHpiCli(
    ['--mode', 'promote', '--target-date', '2026-12-18'],
    '2026-12-31T23:10:00+08:00'
  )
  expect(first.status, `${first.stdout}\n${first.stderr}`).toBe(0)
  const headPath = 'holdings-price-index/portfolios/me/heads/current.json'
  const headAfterFirst = read(headPath)
  expect(JSON.parse(headAfterFirst).latestObservationDate).toBe('2026-12-18')

  // Immediately re-running (1m later, inside 240s + 30s lease window) → plan_busy, head untouched.
  const tooSoon = runHpiCli(
    ['--mode', 'promote', '--target-date', '2026-12-30'],
    '2026-12-31T23:11:00+08:00'
  )
  expect(tooSoon.status, `${tooSoon.stdout}\n${tooSoon.stderr}`).toBe(2)
  expect(JSON.parse(tooSoon.stdout.trim())).toMatchObject({
    mode: 'promote',
    targetDate: '2026-12-30',
    exitCode: 2,
    outcome: 'plan_busy',
  })
  expect(read(headPath)).toBe(headAfterFirst)

  // Waiting 5 minutes (23:15:00 >= 23:14:00 + 30s) → advances canonical head to 2026-12-30.
  const afterWait = runHpiCli(
    ['--mode', 'promote', '--target-date', '2026-12-30'],
    '2026-12-31T23:15:00+08:00'
  )
  expect(afterWait.status, `${afterWait.stdout}\n${afterWait.stderr}`).toBe(0)
  const headAfterWait = JSON.parse(read(headPath))
  expect(headAfterWait.latestObservationDate).toBe('2026-12-30')

  // Verify N = 6 with 5 verified benchmark links (12/22→12/23 .. 12/29→12/30).
  const { buildPayloadFromHead } = await import('../../api/_lib/holdings-price-index-reader.js')
  const { readObservation } = await import('../../api/_lib/holdings-price-index-store.js')
  const { buildPriceReturnLaneForTarget, normalizeBenchmarkSnapshot } =
    await import('../../api/_lib/benchmark-snapshots.js')
  const { mergeBenchmarkSnapshotForWrite } =
    await import('../../api/_lib/benchmark-price-return-writer.js')
  const { buildBenchmarkVerdict, classifyStorageDate } =
    await import('../../api/_lib/benchmark-lane-verifier.js')

  const checkedAt = '2026-12-31T23:16:00.000Z'
  const links = [
    ['2026-12-22', '2026-12-23', '2026-12-24'],
    ['2026-12-23', '2026-12-24', '2026-12-25'],
    ['2026-12-24', '2026-12-28', '2026-12-29'],
    ['2026-12-28', '2026-12-29', '2026-12-30'],
    ['2026-12-29', '2026-12-30', '2026-12-31'],
  ]
  const benchmarks = new Map()
  const verdicts = new Map()
  const identity = { releaseSha: 'a'.repeat(40), calendarFingerprint: null }
  const addDays = (d, n) =>
    new Date(Date.parse(`${d}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10)
  links.forEach(([previous, target, storageDate], i) => {
    const rows = [
      { date: previous, close: 100 },
      { date: target, close: 101 },
    ]
    const { lane } = buildPriceReturnLaneForTarget({ rows, target, previous })
    const incoming = normalizeBenchmarkSnapshot({
      schemaVersion: 1,
      date: storageDate,
      basis: 'total-return',
      inputBasis: 'adjusted',
      close: 101,
      prevClose: 100,
      returnPct: 1,
      fetchedAt: checkedAt,
    })
    const payload = mergeBenchmarkSnapshotForWrite({
      incoming,
      lane,
      observation: { target, previous },
      isCurrentDate: true,
      identity,
      attemptAt: checkedAt,
    }).payload
    const benchmark = {
      payload,
      versionToken: `local:${String(500 + i).padStart(64, '0')}`,
    }
    const calendar = {
      resolveLastTradingDay: (k) =>
        k === addDays(storageDate, -1) ? target : k === addDays(target, -1) ? previous : k,
      isTradingDayKey: () => true,
      coveredThrough: '2026-12-31',
    }
    const classified = classifyStorageDate({ storageDate, benchmark, raw: { rows }, calendar })
    const verdict = {
      payload: buildBenchmarkVerdict(classified, { runId: 'm5-test', checkedAt }),
      versionToken: `local:${String(900 + i).padStart(64, '0')}`,
    }
    expect(verdict.payload.verdict).toBe('verified')
    benchmarks.set(storageDate, benchmark)
    verdicts.set(storageDate, verdict)
  })

  const payload = await buildPayloadFromHead({
    portfolioId: 'me',
    head: headAfterWait,
    readObservation: (planHash, d) => readObservation('canonical', 'me', planHash, d),
    readBenchmark: async (storageDate) => benchmarks.get(storageDate) ?? null,
    readVerdict: async (storageDate) => verdicts.get(storageDate) ?? null,
    now: () => new Date('2026-12-31T23:20:00.000Z'),
    responseNow: () => new Date('2026-12-31T23:20:00.000Z'),
  })
  expect(payload.status).toBe('ready')
  expect(payload.index.alignedDayCount).toBe(6)
}, 60000)

it.each(warmDatasets)(
  'backfills %s without changing today’s success marker',
  async (dataset) => {
    vi.stubEnv('FINMIND_CACHE_DIR', path.join(root, 'finmind-cache'))
    const job = 'warm-finmind-dataset@' + dataset
    const args = [job, '--from', '2026-12-10', '--to', '2026-12-13']
    expect(await runCron(args, { now })).toBe(0)
    for (const target of ['2026-12-10', '2026-12-11']) {
      expect(read('finmind-cache/day/' + dataset + '/' + code + '/' + target + '.json')).toContain(
        target
      )
      expect(JSON.parse(read('cron-runs/' + job + '/' + target + '.json')).day).toBe(target)
    }
    expect(fs.existsSync(path.join(root, 'cron-runs', job, '2026-12-12.json'))).toBe(false)
    const { readLastSuccess } = await import('../../api/_lib/last-success-store.js')
    expect(await readLastSuccess('warm-finmind-' + dataset, null)).toBeNull()
    expect(await runCron(args, { now })).toBe(0)
  },
  30000
)
it('reports a stale local audit and allows a retry', async () => {
  expect(await runCron(['server-health'], { now })).toBe(3)
  expect(read('server-health/latest.md')).toContain('close-price')
  expect(fs.existsSync(path.join(root, 'cron-runs'))).toBe(false)
})

it('purges expired SSD snapshots across prefix, benchmark and raw stores', async () => {
  const files = (date) => [
    'snapshot/research/' + date + '/research-index.json',
    'snapshot/brain/' + date + '/strategy-brain.json',
    'snapshot/portfolio-state/' + date + '/me/holdings.json',
    'benchmark-snapshots/snapshot__benchmark__' + date + '.json',
    'snapshot/daily-manifest/' + date + '.json',
    'snapshot/localStorage-checkpoint/' + date + '.json',
    'last-success/daily-snapshot/' + date + '.txt',
  ]
  // Default retention is 3650 days: only the 2016 set is expired, the half-year-old set stays.
  for (const date of ['2016-06-01', '2026-06-01', '2026-12-11'])
    for (const file of files(date)) put(file, { date })
  await snapshot()
  for (const file of files('2016-06-01'))
    expect(fs.existsSync(path.join(root, file)), file).toBe(false)
  for (const date of ['2026-06-01', '2026-12-11'])
    for (const file of files(date))
      expect(fs.existsSync(path.join(root, file)), file).toBe(true)
}, 20000)

it('writes the daily event generation time independently of the calendar date', async () => {
  stubOfficialTwseFetch()
  const { runDailyEventsJob } = await import('../../api/cron/collect-daily-events.js')
  await runDailyEventsJob({
    today: new Date(day + 'T16:00:00+08:00'),
    blobToken: '',
    stockCodes: [code],
  })
  expect(JSON.parse(read('daily-events/latest.json')).generatedAt).toBe(now.toISOString())
})

it('coalesces identical concurrent internal shareholding queries', async () => {
  const { internalFetch } = await import('../../scripts/cron/in-process.mjs')
  const { queryFinMindDataset } = await import('../../api/_lib/finmind-governor.js')
  queryFinMindDataset.mockClear()
  const url =
    'https://internal.invalid/api/finmind?dataset=shareholding&code=' +
    code +
    '&start_date=' +
    day +
    '&end_date=' +
    day
  const result = await Promise.all([internalFetch(url), internalFetch(url)])
  expect(result.map((r) => r.status)).toEqual([200, 200])
  expect(await result[0].json()).toEqual(await result[1].json())
  expect(queryFinMindDataset).toHaveBeenCalledTimes(1)
})
it('keeps the original worker failure when the failure marker also fails', async () => {
  const closeJob = await import('../../api/cron/collect-close.js')
  const markers = await import('../../src/lib/cronLastSuccess.js')
  const { executeJob: execute } = await import('../../scripts/cron/jobs.mjs')
  const error = Object.assign(new Error('permission denied private-input 9999'), { code: 'EACCES' })
  const worker = vi.spyOn(closeJob, 'collectClosePrices').mockRejectedValue(error)
  const marker = vi
    .spyOn(markers, 'markCronOutcome')
    .mockRejectedValue(Object.assign(new Error('private-marker'), { code: 'ENOSPC' }))
  const output = vi.spyOn(process.stderr, 'write').mockReturnValue(true)
  try {
    await expect(execute('collect-close', { day, now, root })).rejects.toBe(error)
    const recorded = marker.mock.calls[0][1].error
    expect(recorded.message).toMatch(/permission denied/i)
    expect(recorded.message).not.toMatch(/private-input|9999/)
    const log = output.mock.calls.map(([line]) => String(line)).join('')
    expect(log).toMatch(/marker.*ENOSPC/)
    expect(log).not.toMatch(/private-|9999/)
  } finally {
    output.mockRestore()
    marker.mockRestore()
    worker.mockRestore()
  }
})

it('reads back the API-resolved FINMIND_CACHE_DIR even when the cache layout changes', async () => {
  // PD-35 currently rejects divergent SSD paths. Simulate a different accepted
  // layout at the shared resolver only, with real API writes and real readback.
  const paths = await import('../../api/_lib/local-data-root.js')
  const resolve = paths.resolveStorageDataDir
  const cache = path.join(root, 'alternate-cache')
  vi.stubEnv('FINMIND_CACHE_DIR', cache)
  const resolver = vi
    .spyOn(paths, 'resolveStorageDataDir')
    .mockImplementation((key, ...args) =>
      key === 'FINMIND_CACHE_DIR' ? process.env.FINMIND_CACHE_DIR : resolve(key, ...args)
    )
  try {
    await twice(
      'warm-finmind-dataset@price',
      'alternate-cache/day/price/' + code + '/' + day + '.json'
    )
    expect(fs.existsSync(path.join(root, 'finmind-cache'))).toBe(false)
  } finally {
    resolver.mockRestore()
  }
}, 30000)

it('refuses FINMIND_CACHE_DIR outside the shared SSD layout without recording success', async () => {
  vi.stubEnv('FINMIND_CACHE_DIR', path.join(root, 'other'))
  expect(await runCron(['warm-finmind-dataset@price'], { now })).toBe(4)
  expect(fs.existsSync(path.join(root, 'cron-runs'))).toBe(false)
  expect(fs.existsSync(path.join(root, 'other'))).toBe(false)
  const { readLastSuccess } = await import('../../api/_lib/last-success-store.js')
  expect(await readLastSuccess('warm-finmind-price', null)).toMatchObject({
    lastAttemptStatus: 'failed',
    lastSuccessAt: null,
  })
})

it('publishes Saturday snapshot and valuations using Friday close', async () => {
  const friday = '2026-12-18'
  const saturday = '2026-12-19'
  const at = new Date(saturday + 'T22:10:00+08:00')
  vi.setSystemTime(at)
  put('close-price/' + friday + '.json', { date: friday, prices: { [code]: { close: 100 } } })
  put('research-index.json', { schemaVersion: 1, items: [] })
  put('strategy-brain.json', { schemaVersion: 4, rules: [] })
  put('analysis-history-index.json', { schemaVersion: 1, reports: [] })
  await twice('daily-snapshot', 'snapshot/daily-manifest/' + saturday + '.json', at)
  const manifest = JSON.parse(read('snapshot/daily-manifest/' + saturday + '.json'))
  expect(manifest.benchmarkLane.keyWritten).toBe(true)
  expect(
    JSON.parse(read('portfolio-snapshots/portfolios__me__snapshots__' + saturday + '.json')).date
  ).toBe(saturday)
  await twice('compute-valuations', 'valuation/' + code + '.json', at)
  const { fetchHistoricalPerBandValuation } =
    await import('../../src/lib/dataAdapters/finmindValuationAdapter.js')
  expect(fetchHistoricalPerBandValuation).toHaveBeenCalledWith(
    code,
    expect.objectContaining({
      currentPriceResolvedDate: friday,
      currentPriceRequestedDate: saturday,
    })
  )
  expect(JSON.parse(read('valuation/' + code + '.json')).computedAt).toBe(at.toISOString())
}, 30000)
