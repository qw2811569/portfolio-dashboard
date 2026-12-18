// @vitest-environment node
// @ts-check
// #1384/#1390: real runner, certificate builder and stores; synthetic TWSE bytes, no live I/O.
import { readFileSync } from 'node:fs'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { runPortfolio } from '../../../../api/_lib/hpi-runner/runner.js'
import { createRealSources } from '../../../../api/_lib/hpi-runner/sources.js'
import * as store from '../../../../api/_lib/holdings-price-index-store.js'
import * as manifests from '../../../../api/_lib/corporate-action-manifests-store.js'
import {
  ECONOMIC_DATES,
  chain,
  createFakeGcs,
  goldenSources,
  storeOptionsFor,
  useIsolatedStore,
} from './helpers/fake-store.js'

// Replace only FinMind I/O; keep createRealSources and the TWSE run-fetch ownership real.
vi.mock('../../../../api/_lib/finmind-governor.js', () => ({
  queryFinMindDataset: async () => ({ data: [] }),
}))

beforeEach(() => manifests.__resetCorporateActionManifestsStoreForTest())
afterEach(() => {
  vi.unstubAllGlobals()
  manifests.__resetCorporateActionManifestsStoreForTest()
})

const read = (name) =>
  JSON.parse(readFileSync(`tests/fixtures/corporate-actions/twse/${name}`, 'utf8'))
const noTimers = { setInterval: () => 0, clearInterval: () => {} }
const WINDOW_KEYS = [
  '20260601:20260601',
  '20260601:20260602',
  '20260602:20260603',
  '20260603:20260604',
  '20260604:20260605',
  '20260605:20260608',
  '20260603:20260603',
  '20260605:20260605',
]
const urlsFor = (windows) =>
  windows
    .flatMap((w) => {
      const [start, end] = w.split(':')
      return [
        `https://www.twse.com.tw/rwd/zh/exRight/TWT49U?startDate=${start}&endDate=${end}&response=json`,
        `https://www.twse.com.tw/rwd/zh/reducation/TWTAUU?startDate=${start}&endDate=${end}&response=json`,
        `https://www.twse.com.tw/rwd/zh/change/TWTB8U?startDate=${start}&endDate=${end}&response=json`,
      ]
    })
    .concat([
      'https://www.twse.com.tw/rwd/zh/exRight/TWT49UDetail?STK_NO=0050&T1=20260602&response=json',
      'https://www.twse.com.tw/rwd/zh/exRight/TWT49UDetail?STK_NO=2330&T1=20260602&response=json',
    ])
    .sort()
const EXPECTED_URLS = urlsFor(WINDOW_KEYS)
const NEXT_URLS = urlsFor([
  '20260601:20260601',
  '20260601:20260602',
  '20260602:20260603',
  '20260603:20260604',
  '20260604:20260605',
  '20260605:20260608',
])

// All dates/rows below are synthetic; captured fixtures supply table schemas only.
function network(clock, sent) {
  const summaries = {
    TWT49U: read('twt49u-2025-06.json'),
    TWTAUU: read('twtauu-2024.json'),
    TWTB8U: read('twtb8u-2019-2026.json'),
  }
  return async (input) => {
    const url = new URL(String(input))
    expect(url.hostname).toBe('www.twse.com.tw')
    sent.push({ url: String(input), at: clock.time })
    const endpoint = url.pathname.split('/').at(-1)
    if (endpoint === 'TWT49UDetail') {
      const detail = read('twt49u-detail-1773-2025-06-13.json')
      detail.data[0][detail.fields.indexOf('股票代號')] = url.searchParams.get('STK_NO')
      detail.data[0][detail.fields.indexOf('A. 按普通股股東持股比例每千股無償配股')] = '0 股'
      return new Response(JSON.stringify(detail))
    }
    expect(Object.hasOwn(summaries, endpoint)).toBe(true)
    const start = url.searchParams.get('startDate'),
      end = url.searchParams.get('endDate')
    const payload = {
      ...summaries[endpoint],
      strDate: start,
      endDate: end,
      params: { startDate: start, endDate: end },
      data: [],
    }
    if (endpoint === 'TWT49U' && start <= '20260602' && end >= '20260602') {
      payload.data = ['0050', '2330'].map((code) =>
        payload.fields.map(
          (field) =>
            ({
              資料日期: '115年06月02日',
              股票代號: code,
              '權/息': '息',
              詳細資料: `${code},20260602`,
              除權息前收盤價: '100',
              除權息參考價: '99',
            })[field] ?? '--'
        )
      )
    }
    return new Response(JSON.stringify(payload))
  }
}

function manifestStore(gcs) {
  const manifestOptions = storeOptionsFor(gcs)
  return Object.fromEntries(
    ['putRawObject', 'publishManifest', 'readManifestHead'].map((name) => [
      name,
      (input, options = {}) => manifests[name](input, { ...options, ...manifestOptions }),
    ])
  )
}

function inputs(gcs, sources, date, startedAt, pid = 'golden') {
  return {
    mode: 'shadow',
    pid,
    targetDate: date,
    runId: store.runIdFrom(date, new Date(startedAt).toISOString()),
    now: () => Date.parse(startedAt),
    storeOptions: storeOptionsFor(gcs),
    sources,
    timers: noTimers,
  }
}

describe('#1384/#1390 real runner TWSE fetch witness', () => {
  useIsolatedStore()
  it('fixed coverage bytes keep their immutable pins and stop revising the same two days', async () => {
    const gcs = createFakeGcs()
    const { deps } = goldenSources()
    const key = store.headKey('shadow', 'golden')
    const [start, prior, target] = ECONOMIC_DATES
    await runPortfolio(inputs(gcs, deps, start, '2026-09-10T00:00:00Z'))
    await runPortfolio(inputs(gcs, deps, prior, '2026-09-11T00:00:00Z'))
    const initial = gcs.read(key)
    expect(initial.latestObservationDate).toBe(prior)

    // One genuine correction from fixture pins to the real builder. Each worker then
    // sees identical bytes, with a fresh run cache and the same durable manifest store.
    const identities = chain.observations[0].envelope.instrumentIdentities.map((row) => ({
      ...row,
      instrumentType: 'equity',
    }))
    deps.certifyIdentities = async () => ({ status: 'certified', instrumentIdentities: identities })
    const clock = { time: Date.parse('2026-10-13T00:00:00Z') }
    const isolatedStore = manifestStore(gcs)
    const rows = []
    const pins = []
    for (const day of [12, 13, 14]) {
      const real = createRealSources({
        fetchImpl: network(clock, []),
        spacingOptions: {
          now: () => clock.time,
          sleep: async (ms) => {
            clock.time += ms
          },
        },
      })
      const sources = {
        ...deps,
        certificateFor: async (input, options) => {
          const result = await real.certificateFor(
            {
              ...input,
              store: isolatedStore,
            },
            options
          )
          if (input.code === '2330' && input.periodEnd === start)
            pins.push(result.certificate.sources)
          return result
        },
      }
      const entry = await runPortfolio(inputs(gcs, sources, target, `2026-09-${day}T00:00:00Z`))
      const head = gcs.read(key)
      rows.push([
        entry.outcome,
        head.latestObservationDate,
        entry.dates.map((d) => d.observationDate),
      ])
    }
    console.log(
      'fixed bytes',
      JSON.stringify(rows),
      'pins',
      pins.map((pair) => pair.map((pin) => pin.sourceKey.split('/').at(-1)))
    )
    expect.soft(rows).toEqual([
      ['written', target, [start, prior, target]],
      ['up_to_date', target, []],
      ['up_to_date', target, []],
    ])
    expect(pins[0]).toHaveLength(2)
    expect(pins).toEqual(Array(4).fill(pins[0]))
    const head = gcs.read(key)
    expect(gcs.read(store.planKey('shadow', 'golden', head.planHash)).revisionOf.oldPlanHash).toBe(
      initial.planHash
    )
    expect(gcs.read(store.observationKey('shadow', 'golden', head.planHash, target)).kind).toBe(
      'candidate'
    )
  })

  it('revises two portfolios with one send per URL per run, spaced starts and complete equity certificates', async () => {
    const gcs = createFakeGcs()
    const golden = goldenSources()
    // Distinct HPI heads share this controlled holdings/close input, just as worker sources do.
    const readEvidence = golden.deps.readEvidence
    golden.deps.readEvidence = (_pid, date) => readEvidence('golden', date)
    const identities = structuredClone(chain.observations[0].envelope.instrumentIdentities).map(
      (identity) => ({ ...identity, instrumentType: 'equity' })
    )
    golden.deps.certifyIdentities = async () => ({
      status: 'certified',
      instrumentIdentities: identities,
    })
    const certificates = chain.observations[0].envelope.coverageCertificates
    golden.deps.certificateFor = async ({ code }) => ({
      certificate: {
        ...certificates.find((certificate) => certificate.code === code),
        status: 'incomplete',
      },
      corporateActions: [],
    })
    const oldPlans = new Map()
    for (const pid of ['golden', 'other']) {
      for (const date of [ECONOMIC_DATES[0], ECONOMIC_DATES[4]]) {
        expect(
          (
            await runPortfolio(
              inputs(
                gcs,
                golden.deps,
                date,
                date === ECONOMIC_DATES[0] ? '2026-09-10T00:00:00Z' : '2026-09-10T01:00:00Z',
                pid
              )
            )
          ).outcome
        ).toBe('written')
      }
      const oldPlan = gcs.read(store.headKey('shadow', pid)).planHash
      oldPlans.set(pid, oldPlan)
      expect(
        gcs.read(store.observationKey('shadow', pid, oldPlan, ECONOMIC_DATES[1]))
      ).toMatchObject({ kind: 'rejected', payload: { reason: 'corporate_action_uncertified' } })
    }
    const sent = []
    const certCalls = []
    const clock = { time: Date.parse('2026-10-13T00:00:00Z') }
    const fetchImpl = network(clock, sent)
    // Unexpected default fetches also hit this strict fake; no test path can call real TWSE.
    vi.stubGlobal('fetch', fetchImpl)
    const spacingOptions = {
      now: () => clock.time,
      sleep: async (ms) => {
        clock.time += ms
      },
    }
    const isolatedStore = manifestStore(gcs)
    const install = () => {
      // One factory per worker execution, outside its portfolio/date/certificate loops.
      const real = createRealSources({ fetchImpl, spacingOptions })
      golden.deps.certificateFor = async (input, options) => {
        certCalls.push(input)
        const result = await real.certificateFor({ ...input, store: isolatedStore }, options)
        expect(result.problems).toEqual([])
        expect(result.status).toBe('complete')
        expect(result.certificate).toMatchObject({ code: input.code, status: 'complete' })
        return result
      }
    }
    const assertSpacing = () => {
      for (let index = 1; index < sent.length; index += 1) {
        expect(sent[index].at - sent[index - 1].at).toBeGreaterThanOrEqual(1000)
      }
    }
    install()
    for (const pid of ['golden', 'other']) {
      const callsBefore = certCalls.length
      const sendsBefore = sent.length
      const result = await runPortfolio(
        inputs(gcs, golden.deps, ECONOMIC_DATES[5], '2026-09-12T00:00:00Z', pid)
      )
      const head = gcs.read(store.headKey('shadow', pid))
      const plan = gcs.read(store.planKey('shadow', pid, head.planHash))
      expect(result.outcome).toBe('written')
      expect(head.planHash).not.toBe(oldPlans.get(pid))
      expect(plan.revisionOf).toMatchObject({
        oldPlanHash: oldPlans.get(pid),
        rootObservationDate: '2026-06-01',
      })
      expect(result.dates.map((date) => [date.observationDate, date.stage])).toEqual(
        ECONOMIC_DATES.slice(0, 6).map((date) => [date, 'written'])
      )
      // Store readback proves the prior rejection becomes a candidate, not just "written".
      for (const date of ECONOMIC_DATES.slice(1, 6)) {
        expect(gcs.read(store.observationKey('shadow', pid, head.planHash, date)).kind).toBe(
          'candidate'
        )
      }
      expect(certCalls.slice(callsBefore)).toHaveLength(22)
      expect(new Set(certCalls.slice(callsBefore).map((call) => call.code))).toEqual(
        new Set(['0050', '2330'])
      )
      // Independent exact oracle from fixed economic windows, not builder/cache/actual output.
      expect(
        sent
          .slice(sendsBefore)
          .map((send) => send.url)
          .sort()
      ).toEqual(pid === 'golden' ? EXPECTED_URLS : [])
      assertSpacing()
    }
    const revised = gcs.read(store.headKey('shadow', 'golden'))
    const firstRunCount = sent.length
    certCalls.length = 0
    install()
    const next = await runPortfolio(
      inputs(gcs, golden.deps, ECONOMIC_DATES[5], '2026-09-13T00:00:00Z')
    )
    expect(next).toMatchObject({ outcome: 'up_to_date', dates: [] })
    expect(gcs.read(store.headKey('shadow', 'golden'))).toEqual(revised)
    expect(certCalls).toHaveLength(12)
    expect(
      sent
        .slice(firstRunCount)
        .map((send) => send.url)
        .sort()
    ).toEqual(NEXT_URLS)
    assertSpacing()
  })
})
