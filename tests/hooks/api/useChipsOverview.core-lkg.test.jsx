// @vitest-environment jsdom
// @ts-check
// #1335 PR-C W-A: mocked raw transport → real official adapters/cache → real buildRecord →
// real /api/chips-overview handler JSON → real hook queryFn → localStorage bytes → fresh
// QueryClient reload. Synthetic archived shapes only; every expected value is a literal below,
// never computed by the winner helper. Proves the hook/storage projection, not browser layout
// (W-B, tests/e2e/chipsVerdictTrack.spec.mjs) and not production deploy/cron.
import { createElement } from 'react'
import { cleanup, render, renderHook, screen, waitFor } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { JSDOM } from 'jsdom'
import { t86Payload, t86Row } from '../../fixtures/twse-t86.js'
import { marginPayload, marginRow } from '../../fixtures/twse-margin.js'
import { useChipsOverview } from '../../../src/hooks/api/useChipsOverview.js'
import { ChipsPanel } from '../../../src/components/chips/ChipsPanel.jsx'
import handler from '../../../api/chips-overview.js'
import { _resetRetrySpacingForTest } from '../../../api/_lib/retry-with-backoff.js'
import * as raw from '../../../api/_lib/twse-market-data.js'
import * as instAdapter from '../../../src/lib/dataAdapters/twseInstitutionalAdapter.js'
import { chipsSnapshotStore, writeChipsSnapshot } from '../../../api/_lib/chips-snapshot-store.js'
import {
  buildSectorFlowAttempt,
  sectorFlowAttemptFields,
} from '../../../api/_lib/chips/sector-flow-attempt.js'
import { __internal, _resetHeldCatalogCacheForTest } from '../../../api/chips-overview.js'

// The observation clock is a per-test input. Resetting Date between cases must
// not poison the next case as a production clock rollback (covered in S2 suite).
vi.mock('../../../src/lib/chipsCoreObservation.js', async (original) => {
  const actual = await original()
  return {
    ...actual,
    chipsObservationCompletion: () => ({
      builtCompletedAt: new Date().toISOString(),
      clockAuthority: transport.clock,
    }),
    captureChipsRawObservation: (provider, usedDate, component) => ({
      schemaVersion: 1,
      provider,
      usedDate,
      component,
      observedAt: new Date().toISOString(),
      clockAuthority: transport.clock,
    }),
  }
})
const transport = vi.hoisted(() => ({
  revision: 1,
  clock: 'jcv-runtime-utc-v1:11111111-1111-1111-1111-111111111111',
  window: ['2026-09-14', '2026-09-15', '2026-09-16', '2026-09-17', '2026-09-18'],
  instMissing: new Set(),
  dropCodes: new Set(),
  tdcc: 'ok',
  marginDay: '2026-09-18',
}))
// 'short': two TDCC weeks — the builder cannot derive big (null) yet stamps asOf.big 2026-09-11.
vi.mock('../../../src/lib/dataAdapters/tdccLargeHolderAdapter.js', () => ({
  getTdccHoldingRowsForStock: async () =>
    transport.tdcc === 'empty'
      ? []
      : (transport.tdcc === 'short'
          ? ['2026-09-04', '2026-09-11']
          : ['2026-09-04', '2026-09-11', '2026-09-18']
        ).map((date) => ({ date, largeHolderPct: 60 })),
}))
vi.mock('../../../api/_lib/chips/focus-series.js', () => ({
  fetchChipPriceSeries: async () => ({ rows: [] }),
}))
vi.mock('../../../api/_lib/require-portfolio.js', () => ({
  requirePortfolioOrLocalDev: () => ({ id: 'fixture', role: 'admin' }),
  PortfolioAccessError: class extends Error {},
}))
// Freshness clock boundary only; store, resolver, JSON and hook lifecycle are real.
vi.mock('../../../src/lib/freshness.js', async (original) => ({
  ...(await original()),
  resolveDegradedFreshness: ({ payload }) =>
    payload
      ? { status: 'fresh', action: 'serve', asOf: payload.date }
      : { status: 'missing', action: 'reject', asOf: null },
}))

const DAY = '2026-09-18' // 2026-09-18(Fri)
const PRIOR = '2026-09-17' // 2026-09-17(Thu)
const DAY_WINDOW = ['2026-09-14', '2026-09-15', '2026-09-16', '2026-09-17', DAY]
const PRIOR_WINDOW = ['2026-09-11', '2026-09-14', '2026-09-15', '2026-09-16', PRIOR]
const SAT_CLOCK = '2026-09-19T02:00:00.000Z' // 2026-09-19(Sat) 10:00 Taipei: past-day request, no server write
const KEY = 'pf-chips-overview-lkg-v1'
const id = (codes = ['2330'], day = DAY, portfolio = 'me') =>
  `${portfolio}:${day}:chips-overview-v2:${codes.join('|')}`

// Independent literals (S2 synthetic transport: 120000 / 130000 shares per day).
const C_INST = 600 // five full T86 days, revision 1
const P_INST = 480 // 2026-09-15(Tue) T86 missing → four days, explicit partial
const C_T2_INST = 650 // revision 2
const MARGIN = 2

let root
let browser
const clients = []
const views = []

function isoFromParam(value) {
  const date = String(value || '')
    .replaceAll('/', '')
    .replaceAll('-', '')
  return date.length === 7
    ? `${Number(date.slice(0, 3)) + 1911}-${date.slice(3, 5)}-${date.slice(5)}`
    : `${date.slice(0, 4)}-${date.slice(4, 6)}-${date.slice(6)}`
}
function rawTransport(url) {
  const u = new URL(String(url))
  const iso = isoFromParam(u.searchParams.get('date'))
  const codes = ['2330', '2454'].filter((code) => !transport.dropCodes.has(code))
  let payload
  // A missing institutional day is a failed official request (explicit partial), not an empty day.
  if (u.pathname.includes('T86') && transport.instMissing.has(iso))
    return { ok: false, status: 503, json: async () => ({}), text: async () => 'fixture outage' }
  if (u.pathname.includes('T86'))
    payload = t86Payload(
      iso.replaceAll('-', ''),
      transport.window.includes(iso)
        ? codes.map((code) => {
            const r = t86Row(code)
            r[4] = String(transport.revision === 1 ? 120000 : 130000)
            r[18] = r[4]
            return r
          })
        : []
    )
  else if (u.pathname.includes('MI_MARGN'))
    payload = marginPayload(
      iso.replaceAll('-', ''),
      transport.window.includes(iso)
        ? codes.map((code) => {
            const r = marginRow(code)
            r[5] = '100'
            r[6] = iso === transport.marginDay ? '102' : '100'
            return r
          })
        : []
    )
  else if (u.pathname.includes('t187ap03_L'))
    payload = ['2330', '2454'].map((code) => ({
      公司代號: code,
      公司名稱: code,
      公司簡稱: code,
      出表日期: '1150918',
      產業別: '24',
      上市日期: '0830905',
    }))
  else throw new Error(`Unmocked external transport ${u.pathname}`)
  return { ok: true, status: 200, json: async () => payload }
}
async function serverJson(body) {
  let bytes
  let status = 200
  await handler(
    { method: 'POST', body },
    {
      setHeader() {},
      status(value) {
        status = value
        return this
      },
      json(value) {
        bytes = JSON.stringify(value)
      },
    }
  )
  // Drain the fire-and-forget snapshot merge before the next request observes the store.
  await __internal.waitForBackgroundMerges()
  return { status, bytes }
}
const served = []
function connect() {
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url, init) => {
      if (String(url) !== '/api/chips-overview') return rawTransport(url)
      const { status, bytes } = await serverJson(JSON.parse(String(init?.body || '{}')))
      served.push(JSON.parse(bytes))
      return {
        ok: status === 200,
        status,
        json: async () => JSON.parse(bytes),
        text: async () => bytes,
      }
    })
  )
}
function clearRawCaches() {
  raw._resetT86CacheForTest()
  raw._resetMarginCacheForTest()
  instAdapter._resetTpexInstiCacheForTest()
}
function setTransport(next = {}) {
  // Each archived transport image may move fake Date backwards. Publication
  // now uses the real shared spacing queue; an old timestamp must not sleep for
  // days in this fixture. Keep publication/attempt state and all data oracles.
  _resetRetrySpacingForTest()
  transport.revision = next.revision ?? 1
  transport.instMissing = new Set(next.instMissing || [])
  transport.dropCodes = new Set(next.dropCodes || [])
  transport.tdcc = next.tdcc || 'ok'
  transport.marginDay = next.marginDay || DAY
  transport.window = next.window || DAY_WINDOW
  clearRawCaches()
}
async function load({ portfolioId = 'me', codes = ['2330'], date = DAY } = {}) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  clients.push(client)
  const wrapper = ({ children }) => createElement(QueryClientProvider, { client }, children)
  const view = renderHook(() => useChipsOverview({ portfolioId, codes, date }), { wrapper })
  views.push(view)
  await waitFor(() => expect(view.result.current.isSuccess).toBe(true))
  const data = view.result.current.data
  view.unmount()
  return data
}
function storedEntry(identity) {
  const container = JSON.parse(localStorage.getItem(KEY) || 'null')
  return container?.entries?.[identity] ?? null
}
function storedRow(identity, code) {
  return storedEntry(identity)?.payload?.holdings?.find((row) => row?.code === code) ?? null
}
const row = (data, code) => data.holdings.find((r) => r?.code === code)

const { resetDayBuildAttemptsForTest } =
  await import('../../../api/_lib/chips/holdings-day-reader.js')
beforeEach(async () => {
  resetDayBuildAttemptsForTest()
  transport.clock = 'jcv-runtime-utc-v1:11111111-1111-1111-1111-111111111111'
  root = await mkdtemp(path.join(os.tmpdir(), 'chips-core-lkg-'))
  for (const [key, value] of Object.entries({
    CHIPS_SNAPSHOT_DATA_DIR: root,
    STORAGE_LOCAL_DATA_DIR: root,
    STORAGE_PRIMARY_CHIPS_SNAPSHOT: 'local',
    STORAGE_SHADOW_READ_CHIPS_SNAPSHOT: 'false',
    STORAGE_SHADOW_WRITE_CHIPS_SNAPSHOT: 'false',
    BLOB_READ_WRITE_TOKEN: '',
    GCS_BUCKET_PRIVATE: '',
  }))
    vi.stubEnv(key, value)
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(new Date(SAT_CLOCK))
  browser = new JSDOM('', { url: 'https://fixture.local/' })
  vi.stubGlobal('localStorage', browser.window.localStorage)
  localStorage.clear()
  served.length = 0
  _resetHeldCatalogCacheForTest()
  setTransport()
  connect()
})
afterEach(async () => {
  for (const view of views.splice(0)) view.unmount()
  cleanup()
  browser.window.close()
  for (const client of clients.splice(0)) client.clear()
  vi.useRealTimers()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  vi.unstubAllEnvs()
  await rm(root, { recursive: true, force: true })
})

describe('#1335 PR-C W-A same-slot winner: query return, storage and reload share one selection', () => {
  it('#1 LKG C6 then healthy same-slot P6: return, storage and two reloads stay on C', async () => {
    const first = await load()
    expect(row(first, '2330')).toMatchObject({ inst: C_INST, margin: MARGIN, status: 'ok' })
    expect(storedRow(id(), '2330')).toMatchObject({ inst: C_INST })

    setTransport({ instMissing: ['2026-09-15'] })
    const second = await load()
    expect(served.at(-1).holdings[0]).toMatchObject({ inst: null, status: 'fetch_failed' })
    expect(served.at(-1).provenance.status).toBe('degraded')
    expect(row(second, '2330').inst).toBe(C_INST)
    expect(row(second, '2330').sources.institutional.isPartial).toBe(false)
    expect(storedRow(id(), '2330').inst).toBe(C_INST)
    // Same owning day swap keeps the server's healthy envelope (brief J4) — no degraded badge.
    expect(second.provenance.status).toBe('degraded')
    expect(second.provenance.resolvedTradingDay).toBe(DAY)

    const third = await load()
    expect(row(third, '2330').inst).toBe(C_INST)
    expect(storedRow(id(), '2330').inst).toBe(C_INST)
  })

  it('#1 reverse order: LKG P6 then C6 takes C, and a later P6 cannot displace it', async () => {
    setTransport({ instMissing: ['2026-09-15'] })
    const first = await load()
    expect(row(first, '2330').inst).toBeNull()
    setTransport()
    // A new publication can only be fetched after the non-DC attempt backoff.
    vi.setSystemTime(new Date('2026-09-19T02:05:00.000Z'))
    const second = await load()
    expect(row(second, '2330').inst).toBe(C_INST)
    expect(storedRow(id(), '2330').inst).toBe(C_INST)
    setTransport({ instMissing: ['2026-09-15'] })
    const third = await load()
    expect(row(third, '2330').inst).toBe(C_INST)
    expect(storedRow(id(), '2330').inst).toBe(C_INST)
  })

  it('#2 TDCC-only C5 beats P6 through the real ChipsPanel counts', async () => {
    setTransport({ tdcc: 'empty' })
    const first = await load()
    expect(row(first, '2330')).toMatchObject({ inst: C_INST, big: null, status: 'partial' })
    setTransport({ instMissing: ['2026-09-15'] })
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    clients.push(client)
    render(
      createElement(
        QueryClientProvider,
        { client },
        createElement(ChipsPanel, {
          holdings: [{ code: '2330', name: '台積電', kind: 'stock' }],
          portfolioId: 'me',
          resolvedTradingDay: DAY,
        })
      )
    )
    await waitFor(() =>
      expect(screen.getByTestId('chips-holdings-footnote')).toHaveTextContent(
        '1 檔大戶資料補齊中（TDCC 週更）。'
      )
    )
    expect(served.at(-1).holdings[0]).toMatchObject({ inst: null })
    expect(screen.getByTestId('chips-holdings-footnote')).not.toHaveTextContent(
      '法人／融資資料未齊'
    )
    expect(screen.getByTestId('chip-holding-row-2330')).toHaveTextContent(`+${C_INST} 張`)
    expect(screen.getByTestId('chip-holding-row-2330')).not.toHaveTextContent(`+${P_INST} 張`)
    expect(storedRow(id(), '2330')).toMatchObject({ inst: C_INST, big: null })
    // 大戶 freshness is re-derived from the selected C5 row (no TDCC date), not the P6 response's.
    expect(served.at(-1).meta.bigAsOf).toBeNull()
    expect(document.body.textContent).toContain('持倉籌碼 · 大戶資料集保每週五更新')
    expect(document.body.textContent).not.toContain('（本期')
  })

  it('#5 same-runtime t2 correction replaces t1; a different server runtime abstains and keeps t1', async () => {
    const first = await load()
    expect(row(first, '2330').inst).toBe(C_INST)
    const t1Clock = row(first, '2330').coreBuild.clockAuthority

    setTransport({ revision: 2 })
    vi.setSystemTime(new Date('2026-09-19T02:00:10.000Z'))
    const corrected = await load()
    expect(row(corrected, '2330').inst).toBe(C_T2_INST)
    expect(row(corrected, '2330').coreBuild.clockAuthority).toBe(t1Clock)
    expect(storedRow(id(), '2330').inst).toBe(C_T2_INST)
    // Whole row moved together: verdict/reason/sources/coreBuild are the t2 server row's.
    expect(row(corrected, '2330')).toEqual(served.at(-1).holdings[0])

    transport.clock = 'jcv-runtime-utc-v1:22222222-2222-2222-2222-222222222222'
    // New producer runtime: a different clock authority cannot be ordered (S2 abstain).
    vi.resetModules()
    const restarted = await import('../../../api/chips-overview.js')
    const restartedRaw = await import('../../../api/_lib/twse-market-data.js')
    restartedRaw._resetT86CacheForTest()
    restartedRaw._resetMarginCacheForTest()
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url, init) => {
        if (String(url) !== '/api/chips-overview') return rawTransport(url)
        let bytes
        await restarted.default(
          { method: 'POST', body: JSON.parse(String(init?.body || '{}')) },
          {
            setHeader() {},
            status() {
              return this
            },
            json(value) {
              bytes = JSON.stringify(value)
            },
          }
        )
        served.push(JSON.parse(bytes))
        return { ok: true, status: 200, json: async () => JSON.parse(bytes) }
      })
    )
    transport.revision = 1
    vi.setSystemTime(new Date('2026-09-19T02:00:20.000Z'))
    const otherRuntime = await load()
    expect(served.at(-1).holdings[0].inst).toBe(C_INST)
    expect(served.at(-1).holdings[0].coreBuild.clockAuthority).not.toBe(t1Clock)
    expect(row(otherRuntime, '2330').inst).toBe(C_T2_INST)
    expect(storedRow(id(), '2330').inst).toBe(C_T2_INST)
  })
})

describe('#1335 PR-C W-A sections keep their own authority', () => {
  it('#14 same-slot swap keeps the server sector pair, its held overlay and tier', async () => {
    const built = {
      asOf: '2026-09-18T08:00:00.000Z',
      generatedAt: '2026-09-18T08:00:00.000Z',
      rows: [
        { sectorCode: '24', sector: '半導體業', amt: 12 },
        { sectorCode: '17', sector: '金融保險業', amt: -3 },
      ],
      sectorIndex: { 24: 12, 17: -3 },
      provenance: {
        sources: {
          catalog: 'twse:t187ap03_L',
          close: 'finmind:TaiwanStockPrice',
          institutional: 'twse:T86',
        },
        coverage: { mode: 'full' },
      },
    }
    const attempt = buildSectorFlowAttempt({
      attemptId: 'sector-A',
      requestedTradingDay: DAY,
      attemptedAt: '2026-09-18T08:00:00.000Z',
      completedAt: '2026-09-18T08:01:00.000Z',
      sectorFlow: built,
    })
    await writeChipsSnapshot(DAY, {
      date: DAY,
      generatedAt: '2026-09-18T09:00:00.000Z',
      holdings: {},
      ...sectorFlowAttemptFields(built, attempt),
    })
    const first = await load()
    expect(row(first, '2330').inst).toBe(C_INST)
    expect(first.sectorFlow.provenance.tier).toBe('tier1')
    expect(first.sectorFlow.rows.map((r) => r.held)).toEqual([true, false])

    setTransport({ instMissing: ['2026-09-15'] })
    const second = await load()
    const server = served.at(-1)
    expect(server.holdings[0].inst).toBeNull()
    expect(row(second, '2330').inst).toBe(C_INST)
    expect(second.sectorFlow).toEqual(server.sectorFlow)
    expect(second.sectorFlow.heldHero).toEqual(server.sectorFlow.heldHero)
    expect(second.meta.sections.sectorFlow).toEqual(server.meta.sections.sectorFlow)
    expect(second.meta.sections.focus).toEqual(server.meta.sections.focus)
    expect(second.provenance.status).toBe('degraded')
  })
})

describe('#1335 PR-C W-A F incoming backfill and dates', () => {
  it('#9 healthy F row is backfilled with the original LKG row, no isFallback injection', async () => {
    const codes = ['2330', '2454']
    const first = await load({ codes })
    const original = structuredClone(row(first, '2454'))
    expect(original.inst).toBe(C_INST)

    setTransport({ dropCodes: ['2454'] })
    const second = await load({ codes })
    expect(served.at(-1).holdings[1]).toMatchObject({ code: '2454', inst: null })
    expect(served.at(-1).provenance.status).toBe('degraded')
    expect(row(second, '2454')).toEqual(original)
    expect(row(second, '2330').inst).toBe(C_INST)
    expect(second.provenance.status).toBe('degraded')
    expect(second.provenance.resolvedTradingDay).toBe(DAY)
    expect(second.provenance.coverage).toEqual({ requested: 2, resolved: 2, unavailable: 0 })
    expect(second.meta.clientLastGood).toMatchObject({ used: true, persisted: 'saved' })
    expect(storedRow(id(codes), '2454')).toEqual(original)
  })

  it('#1385 F incoming never borrows a non-DC finite P row', async () => {
    const codes = ['2330', '2454']
    const archive = JSON.parse(await readFile(FIXTURE, 'utf8'))
    localStorage.setItem(
      KEY,
      JSON.stringify({
        schemaVersion: 4,
        entries: {
          [id(codes)]: { cachedAt: SAT_CLOCK, payload: archive.pairP6 },
        },
      })
    )
    setTransport({ instMissing: ['2026-09-15'], dropCodes: ['2454'] })
    const second = await load({ codes })
    expect(row(second, '2454')).toMatchObject({ inst: null, status: 'fetch_failed' })
    // No verified replacement: skip writing, but never serve the seeded non-DC row.
    expect(second.meta.clientLastGood).toBeUndefined() // quiet skipped-empty path
    expect(storedRow(id(codes), '2454').inst).toBe(P_INST)
  })

  it('#9 older walkback lineage: backfill reports the older served day, never the request day', async () => {
    const codes = ['2330', '2454']
    // Server store carries a PRIOR snapshot; today's 2454 live fetch fails, so the
    // server itself walks 2454 back to PRIOR and labels the response fallback/PRIOR.
    setTransport({ marginDay: PRIOR, window: PRIOR_WINDOW })
    const priorRow = await (async () => {
      const prior = await load({ codes, date: PRIOR })
      return structuredClone(row(prior, '2454'))
    })()
    localStorage.clear()
    await writeChipsSnapshot(PRIOR, {
      date: PRIOR,
      generatedAt: '2026-09-17T09:00:00.000Z',
      holdings: { 2454: priorRow },
    })
    setTransport({ dropCodes: ['2454'] })
    const walked = await load({ codes })
    expect(served.at(-1).provenance).toMatchObject({
      status: 'fallback',
      resolvedTradingDay: DAY,
    })
    expect(row(walked, '2454')).toEqual(priorRow)

    // Next visit: the server lost that history (zero-history live response, healthy).
    await rm(path.join(root, `${PRIOR}.json`), { force: true })
    const later = await load({ codes })
    expect(served.at(-1).provenance).toMatchObject({ status: 'degraded', resolvedTradingDay: DAY })
    expect(served.at(-1).holdings[1].inst).toBeNull()
    expect(row(later, '2454')).toEqual(priorRow)
    expect(later.provenance.resolvedTradingDay).toBe(DAY)
    expect(later.provenance.status).toBe('degraded')
    expect(later.meta.snapshotDate).toBeNull()
  })

  it('FIX1 F3 a healthy F never erases a usable C from a stale or unprovable read; reload keeps it', async () => {
    const codes = ['2330', '2454']
    const healthy = await load({ codes })
    const original = structuredClone(row(healthy, '2454'))
    expect(original.inst).toBe(C_INST)
    const cases = [
      // Only the archived response's read-channel evidence is changed (Codex R1-F3 / R1-F2).
      { meta: { freshness: { ...healthy.meta.freshness, status: 'stale' } }, status: 'fallback' },
      {
        meta: {
          storage: undefined,
          freshness: undefined,
          sections: { ...healthy.meta.sections, holdings: undefined },
        },
        status: 'degraded',
      },
    ]
    for (const { meta, status } of cases) {
      const seed = { ...healthy, meta: { ...healthy.meta, ...meta } }
      localStorage.setItem(
        KEY,
        JSON.stringify({
          schemaVersion: 4,
          entries: { [id(codes)]: { cachedAt: '2026-09-18T09:00:00.000Z', payload: seed } },
        })
      )
      setTransport({ dropCodes: ['2454'] })
      for (let reload = 0; reload < 2; reload += 1) {
        const data = await load({ codes })
        expect(served.at(-1).provenance.status).toBe('degraded')
        expect(served.at(-1).holdings[1]).toMatchObject({ code: '2454', inst: null })
        expect(row(data, '2454')).toEqual(original)
        expect(data.provenance.status).toBe('degraded')
        expect(storedRow(id(codes), '2454')).toEqual(original)
        const entry = storedEntry(id(codes))
        const envelope = entry.lineage.envelopes[entry.lineage.holdings['2454']]
        expect(envelope.meta.freshness?.status ?? null).toBe(status === 'fallback' ? 'stale' : null)
        expect(entry.lineage.holdings['2330']).toBe('self')
      }
      setTransport()
    }
  })

  it('FIX1 F4 a real TDCC-short C5 (big null, asOf.big stamped) never dates 本期 once projected', async () => {
    setTransport({ tdcc: 'short' })
    const first = await load()
    expect(row(first, '2330')).toMatchObject({
      inst: C_INST,
      big: null,
      status: 'partial',
      asOf: { big: '2026-09-11' },
    })
    setTransport({ instMissing: ['2026-09-15'] })
    const second = await load()
    expect(served.at(-1).holdings[0]).toMatchObject({ inst: null, big: null })
    expect(row(second, '2330')).toEqual(row(first, '2330'))
    expect(second.meta.bigAsOf).toBeNull()
    expect(second.meta.bigAsOfCoverage).toEqual({ dated: 0, undated: 0, weeks: [] })
    // Finite 0 still dates its week once the C6 row is the projected one.
    setTransport()
    vi.setSystemTime(new Date('2026-09-19T02:05:00.000Z'))
    await load()
    setTransport({ instMissing: ['2026-09-15'] })
    const third = await load()
    expect(row(third, '2330').inst).toBe(C_INST)
    expect(third.meta.bigAsOf).toBe(DAY)
    expect(third.meta.bigAsOfCoverage).toEqual({ dated: 1, undated: 0, weeks: [DAY] })
  })

  it('#10 server-today never borrows another request day: P stays, degraded F stays F', async () => {
    vi.setSystemTime(new Date('2026-09-17T08:00:00.000Z')) // 2026-09-17(Thu) 16:00 Taipei
    setTransport({ marginDay: PRIOR, window: PRIOR_WINDOW })
    const thursday = await load({ date: null })
    expect(thursday.date).toBe(PRIOR)
    expect(row(thursday, '2330').inst).toBe(C_INST)
    const todayKey = id(['2330'], 'server-today')
    expect(storedEntry(todayKey).payload.date).toBe(PRIOR)

    vi.setSystemTime(new Date('2026-09-18T08:00:00.000Z')) // 2026-09-18(Fri) 16:00 Taipei
    setTransport({ instMissing: ['2026-09-15'] })
    const friday = await load({ date: null })
    expect(friday.date).toBe(DAY)
    expect(row(friday, '2330').inst).toBe(C_INST)
    expect(friday.meta.sections.holdings.dayCompleteness.rowDays).toEqual({ 2330: PRIOR })

    // Degraded F on a third day while storage still holds an older request day.
    localStorage.setItem(
      KEY,
      JSON.stringify({
        schemaVersion: 4,
        entries: { [todayKey]: { cachedAt: 'x', payload: thursday } },
      })
    )
    const read = chipsSnapshotStore.readWithMeta.bind(chipsSnapshotStore)
    vi.spyOn(chipsSnapshotStore, 'readWithMeta').mockImplementation(async (key, options) => {
      if (key === `${DAY}.json`) throw new Error('read unavailable')
      return read(key, options)
    })
    await rm(path.join(root, `${PRIOR}.json`), { force: true })
    setTransport({ dropCodes: ['2330'] })
    const degraded = await load({ date: null })
    expect(served.at(-1).provenance.status).toBe('degraded')
    expect(row(degraded, '2330').inst).toBeNull()
    expect(storedEntry(todayKey).payload.date).toBe(PRIOR)
  })
})

describe('#1335 PR-C W-A storage boundaries', () => {
  it('#11 getItem error is read-error, not zero history, and never rewrites other entries', async () => {
    const codes = ['2330', '2454']
    setTransport({ dropCodes: ['2454'] })
    const setItem = vi.fn()
    vi.stubGlobal('localStorage', {
      getItem: () => {
        throw new Error('storage blocked')
      },
      setItem,
      removeItem: vi.fn(),
    })
    const data = await load({ codes })
    expect(row(data, '2454').inst).toBeNull()
    expect(data.meta.clientLastGood?.read).toBe('read-error')
    expect(data.meta.clientLastGood?.persisted).toBe('skipped-read-error')
    expect(setItem).not.toHaveBeenCalled()
  })

  it('#11 corrupt JSON and v1 containers are reported distinctly and not used', async () => {
    const codes = ['2330', '2454']
    setTransport({ dropCodes: ['2454'] })
    localStorage.setItem(KEY, '{not json')
    const corrupt = await load({ codes })
    expect(row(corrupt, '2454').inst).toBeNull()
    expect(corrupt.meta.clientLastGood?.read).toBe('corrupt')
    localStorage.setItem(
      KEY,
      JSON.stringify({
        schemaVersion: 1,
        entries: { [id(codes)]: { payload: { holdings: [{ code: '2454', inst: 1, margin: 1 }] } } },
      })
    )
    const v1 = await load({ codes })
    expect(row(v1, '2454').inst).toBeNull()
    expect(v1.meta.clientLastGood?.read).toBe('schema-unsupported')
  })

  it('#11 v4 DC entry stays readable and other v4 entries are carried byte-for-byte', async () => {
    const codes = ['2330', '2454']
    const healthy = await load({ codes })
    const v2Seed = { cachedAt: '2026-09-18T09:00:00.000Z', payload: healthy }
    const other = { cachedAt: '2026-09-18T08:00:00.000Z', payload: { date: DAY, holdings: [] } }
    localStorage.setItem(
      KEY,
      JSON.stringify({
        schemaVersion: 4,
        entries: { [id(codes)]: v2Seed, [id(['9999'])]: other },
      })
    )
    setTransport({ dropCodes: ['2454'] })
    const data = await load({ codes })
    expect(row(data, '2454')).toEqual(row(healthy, '2454'))
    expect(JSON.stringify(storedEntry(id(['9999'])))).toBe(JSON.stringify(other))
  })

  it('#12 setItem failure keeps the projection on screen but never claims it was saved', async () => {
    const codes = ['2330', '2454']
    await load({ codes })
    const before = localStorage.getItem(KEY)
    const realStorage = localStorage
    vi.stubGlobal('localStorage', {
      getItem: (key) => realStorage.getItem(key),
      setItem: () => {
        throw new DOMException('quota', 'QuotaExceededError')
      },
      removeItem: (key) => realStorage.removeItem(key),
    })
    setTransport({ dropCodes: ['2454'] })
    const data = await load({ codes })
    expect(row(data, '2454').inst).toBe(C_INST)
    expect(data.meta.clientLastGood?.persisted).toBe('failed')
    expect(realStorage.getItem(KEY)).toBe(before)
  })

  it('#13 portfolio / code scope / day switches never union LKG rows', async () => {
    const codes = ['2330', '2454']
    await load({ codes })
    // A tampered same-identity entry carrying a non-requested code must not leak it.
    const container = JSON.parse(localStorage.getItem(KEY))
    const entry = container.entries[id(codes)]
    const extra = { ...entry.payload.holdings[0], code: '2317' }
    entry.payload.holdings.push(extra)
    if (entry.lineage?.holdings) entry.lineage.holdings['2317'] = 'self'
    localStorage.setItem(KEY, JSON.stringify(container))

    setTransport({ dropCodes: ['2454'] })
    const other = await load({ codes, portfolioId: 'other' })
    expect(row(other, '2454').inst).toBeNull()
    const narrower = await load({ codes: ['2454'] })
    expect(row(narrower, '2454').inst).toBeNull()
    const earlier = await load({ codes, date: PRIOR })
    expect(row(earlier, '2454').inst).toBeNull()

    vi.spyOn(chipsSnapshotStore, 'list').mockRejectedValue(new Error('inventory unavailable'))
    const same = await load({ codes })
    expect(served.at(-1).provenance.status).toBe('degraded')
    expect(row(same, '2454').inst).toBe(C_INST)
    expect(same.holdings.map((r) => r.code)).toEqual(['2330', '2454'])
  })

  it('#15 the same incoming reloaded three times keeps return and storage bytes stable', async () => {
    const codes = ['2330', '2454']
    await load({ codes })
    setTransport({ dropCodes: ['2454'] })
    vi.setSystemTime(new Date('2026-09-19T02:00:10.000Z'))
    const strip = () => {
      const entry = storedEntry(id(codes))
      return JSON.stringify({ ...entry, cachedAt: null })
    }
    const attempt = await load({ codes })
    expect(served.at(-1).meta.sections.holdings.dayCompleteness.codes['2454'].reason).toBe(
      'build-not-day-complete'
    )
    expect(row(attempt, '2454').inst).toBe(C_INST)
    const a = await load({ codes })
    expect(served.at(-1).meta.sections.holdings.dayCompleteness.codes['2454'].reason).toBe(
      'backoff'
    )
    const storedA = strip()
    const b = await load({ codes })
    const c = await load({ codes })
    const ignoreAttempt = (data) =>
      JSON.stringify({
        ...data,
        holdings: data.holdings.map((r) => ({ ...r, coreBuild: { ...r.coreBuild, attemptId: 0 } })),
      })
    expect(ignoreAttempt(b)).toBe(ignoreAttempt(a))
    expect(ignoreAttempt(c)).toBe(ignoreAttempt(a))
    expect(strip().replace(/"attemptId":"[^"]+"/g, '')).toBe(
      storedA.replace(/"attemptId":"[^"]+"/g, '')
    )
    // Version lineage is composed per projection, never persisted back (it would grow per reload).
    expect(c.provenance.version).toBe('2026-09-19T02:00:10.000Z|lkg:2026-09-19T02:00:00.000Z')
    expect(storedEntry(id(codes)).payload.provenance.version).toBe(served.at(-1).provenance.version)
  })

  it('#16 nothing borrowed: the return is the server JSON, deep-equal', async () => {
    const codes = ['2330', '2454']
    await load({ codes })
    const again = await load({ codes })
    expect(again).toEqual(served.at(-1))
  })
})

// W-B (tests/e2e/chipsVerdictTrack.spec.mjs) replays these archived handler responses. They are
// archived before PR-1a. Its P rows remain consumer compatibility inputs, while
// the current real handler must reject those attempts. Do not overwrite this archive
// with post-DC responses; PR-C' owns browser admission/schema migration.
const FIXTURE = path.join(process.cwd(), 'tests/e2e/fixtures/chips-core-lkg-responses.json')
it('#1335 PR-C W-B fixture stays archived; current handler rejects its non-DC shapes', async () => {
  let counter = 0
  vi.spyOn(globalThis.crypto, 'randomUUID').mockImplementation(
    () => `00000000-0000-4000-8000-${String((counter += 1)).padStart(12, '0')}`
  )
  vi.resetModules()
  const fresh = await import('../../../api/chips-overview.js')
  const freshRaw = await import('../../../api/_lib/twse-market-data.js')
  const freshAttempts = await import('../../../api/_lib/chips/holdings-day-reader.js')
  const respond = async (body, next) => {
    // These are independent raw-shape fixtures, not a timed retry sequence.
    freshAttempts.resetDayBuildAttemptsForTest()
    setTransport(next)
    freshRaw._resetT86CacheForTest()
    freshRaw._resetMarginCacheForTest()
    let bytes
    await fresh.default(
      { method: 'POST', body },
      {
        setHeader() {},
        status() {
          return this
        },
        json(value) {
          bytes = JSON.stringify(value)
        },
      }
    )
    return JSON.parse(bytes)
  }
  const single = { portfolioId: 'me', codes: ['2330'] }
  const pair = { portfolioId: 'me', codes: ['2330', '2454'] }
  const responses = {
    c6: await respond(single, {}),
    p6: await respond(single, { instMissing: ['2026-09-15'] }),
    c5: await respond(single, { tdcc: 'empty' }),
    pairP6: await respond(pair, { instMissing: ['2026-09-15'] }),
    c5Short: await respond(single, { tdcc: 'short' }),
  }
  // Independent literals: the archived shapes are the C6 / P6 / C5 classes W-B asserts on.
  expect(responses.c6.date).toBe(DAY)
  expect(responses.c6.holdings[0]).toMatchObject({ inst: C_INST, status: 'ok' })
  expect(responses.p6.holdings[0]).toMatchObject({ inst: null, status: 'fetch_failed' })
  expect(responses.c5.holdings[0]).toMatchObject({ inst: C_INST, big: null, status: 'partial' })
  expect(responses.pairP6.holdings.map((r) => r.inst)).toEqual([null, null])
  expect(responses.c5Short.holdings[0]).toMatchObject({
    inst: C_INST,
    big: null,
    status: 'partial',
    asOf: { big: '2026-09-11' },
  })
  const frozenBytes = await readFile(FIXTURE, 'utf8')
  const archive = JSON.parse(frozenBytes)
  expect(archive.p6.holdings[0]).toMatchObject({ inst: P_INST, status: 'partial' })
  expect(archive.pairP6.holdings.map((r) => r.inst)).toEqual([P_INST, P_INST])
  expect(responses.p6.meta.sections.holdings.dayCompleteness.codes['2330']).toMatchObject({
    terminal: 'unresolved',
    reason: 'build-not-day-complete',
  })
})
