// #1387 K3 witnesses: the bootstrap's post-ready cloud phase (and the trade backfill it
// starts) holds authority captured before any import; none of it may land after an import
// paused — while paused (partial import) or after the import resumed (success).
// Real owner, snapshot runtime, persistence, backup hook, bootstrap, pause controller and
// holdings helper; only the network is held, from outside. Barrier: this run's terminal
// diagnostic (run-finished / import-superseded) plus every held response released.
import { act, cleanup, renderHook } from '@testing-library/react'
import { webcrypto } from 'node:crypto'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { TRADE_BACKFILL_PATCHES } from '../../src/constants.js'
import {
  applyTradeBackfillPatchesIfNeeded,
  getPortfolioFallback,
} from '../../src/lib/portfolioUtils.js'
import { normalizeHoldings } from '../../src/lib/holdings.js'
import { readHoldingsSyncMeta } from '../../src/lib/holdingsSync.js'
import { readEncryptedPortfolioField } from '../../src/lib/localStorageCrypto.js'
import { readClientDiagnostics } from '../../src/lib/runtimeLogger.js'
import { HARNESS_PORTFOLIOS, useBackupImportBootHarness } from '../support/backupImportHarness.js'
import {
  backupFile,
  createFetchRecorder,
  deferred,
  faultyStorage,
  jsonResponse,
  setCrypto,
  storageDump,
} from '../support/backupImportRaceTools.js'
import { createReportStorage } from '../support/dailyReportStorage.mjs'

const IMPORTED = {
  'pf-me-brain-v1': { rules: [], lessons: [{ date: '2026/10/02', text: 'IMPORTED-BRAIN' }] },
  'pf-me-news-events-v1': [{ id: 'imp-e1', title: 'IMPORTED-EVENT' }],
  'pf-me-analysis-history-v1': [{ id: 'imp-h1', date: '2026/10/02', aiInsight: 'IMPORTED-HIST' }],
  'pf-me-daily-report-v1': { id: 'imp-d1', date: '2026/10/02', aiInsight: 'IMPORTED-DAILY' },
  'pf-me-research-history-v1': [{ timestamp: 1790000000000, title: 'IMPORTED-RESEARCH' }],
  // Four rows, so the boot/import holdings repair keeps them (see LOCAL_HOLDINGS).
  'pf-me-holdings-v2': [
    { code: '2454', name: '聯發科', qty: 3, cost: 900 },
    { code: '3008', name: '大立光', qty: 1, cost: 2500 },
    { code: '2603', name: '長榮', qty: 5, cost: 150 },
    { code: '1301', name: '台塑', qty: 6, cost: 70 },
  ],
}
const CLOUD = {
  brain: { rules: [], lessons: [{ date: '2026/10/03', text: 'CLOUD-BRAIN' }] },
  events: [{ id: 'cloud-e1', title: 'CLOUD-EVENT' }],
  history: [{ id: 'cloud-h1', date: '2026/10/03', aiInsight: 'CLOUD-HIST' }],
  reports: [{ timestamp: 1790000500000, title: 'CLOUD-RESEARCH' }],
  holdings: [{ code: '2317', name: '鴻海', qty: 9, cost: 100 }],
}
// Four-row fixture historically avoided #1526's destructive registry repair.
// #1526 removes that replacement; retain the race fixture's distinct positions.
const LOCAL_HOLDINGS = [
  { code: '2330', name: '台積電', qty: 1, cost: 500 },
  { code: '2303', name: '聯電', qty: 2, cost: 50 },
  { code: '2412', name: '中華電', qty: 3, cost: 120 },
  { code: '2882', name: '國泰金', qty: 4, cost: 60 },
]
const LOCAL_CODES = ['2303', '2330', '2412', '2882']
const NOTES = { 'pf-me-notes-v1': { riskProfile: '', preferences: '', customNotes: 'IMP-NOTES' } }
const B_NOTES = { 'pf-b-1-notes-v1': { riskProfile: '', preferences: '', customNotes: 'B-NOTES' } }

let flashes
let net
let cloudSyncCalls
beforeEach(() => {
  vi.stubGlobal('localStorage', createReportStorage())
  window.sessionStorage.clear()
  window.__PORTFOLIO_BOOTSTRAP_RUN_COUNTER__ = 0
  setCrypto(webcrypto)
  flashes = []
  cloudSyncCalls = []
  net = createFetchRecorder(cloudRoute())
  vi.stubGlobal('fetch', net.fetchImpl)
})
afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  setCrypto(webcrypto)
})

const label = (request) => request.action || request.url
const isCloud = (request) => /^\/api\/(brain|research)/.test(request.url)
const cloudCalls = (from = 0) => net.requests.slice(from).filter(isCloud).map(label)

// A network answer arrives in a later task, never in the same microtask run.
const later = (response) => new Promise((resolve) => setTimeout(() => resolve(response), 0))

/** Default answers are the ones a fresh bootstrap adopts; `held[label]` answers later. */
function cloudRoute(held = {}) {
  return (request) => {
    const key = label(request)
    if (held[key]?.length) return held[key].shift().promise
    if (key === 'load-holdings')
      return later(jsonResponse({ holdings: CLOUD.holdings, version: 'V5' }))
    if (key === '/api/brain?action=brain') return later(jsonResponse({ brain: CLOUD.brain }))
    if (key === 'load-events') return later(jsonResponse({ events: CLOUD.events }))
    if (key === '/api/brain?action=history') return later(jsonResponse({ history: CLOUD.history }))
    if (key === '/api/research') return later(jsonResponse({ reports: CLOUD.reports }))
    if (key === 'save-holdings') return later(jsonResponse({ ok: true, version: 'V9' }))
    return later(jsonResponse({ ok: true }))
  }
}
function holdResponses(labels) {
  const held = {}
  const all = []
  for (const key of labels) {
    const gate = deferred()
    ;(held[key] ||= []).push(gate)
    all.push(gate)
  }
  net = createFetchRecorder(cloudRoute(held))
  vi.stubGlobal('fetch', net.fetchImpl)
  return all
}

const setPlain = (key, value) => localStorage.setItem(key, JSON.stringify(value))
function seedDevice({ active = 'me', holdings = LOCAL_HOLDINGS, synced = false } = {}) {
  setPlain('pf-portfolios-v1', HARNESS_PORTFOLIOS)
  setPlain('pf-active-portfolio-v1', active)
  setPlain('pf-view-mode-v1', 'portfolio')
  setPlain('pf-schema-version', 3)
  if (holdings) setPlain('pf-me-holdings-v2', holdings)
  setPlain('pf-me-news-events-v1', [])
  setPlain('pf-me-analysis-history-v1', [])
  setPlain('pf-me-research-history-v1', [])
  setPlain('pf-me-log-v2', [])
  if (synced) localStorage.setItem('pf-cloud-sync-at', String(Date.now()))
}

async function mountBoot(options = {}) {
  // Created once: the bootstrap effect depends on these identities, as in the App.
  const harnessOptions = {
    flashSaved: (message) => flashes.push(message),
    setCloudSync: (value) => cloudSyncCalls.push(value),
    ...options,
  }
  const hook = renderHook(() => useBackupImportBootHarness(harnessOptions))
  await vi.waitFor(() => expect(hook.result.current.ready).toBe(true))
  return hook
}
const importFile = (extra = {}) =>
  backupFile({
    'pf-portfolios-v1': HARNESS_PORTFOLIOS,
    'pf-active-portfolio-v1': 'me',
    'pf-view-mode-v1': 'portfolio',
    'pf-schema-version': 3,
    ...IMPORTED,
    ...extra,
  })
async function runImport(result, file) {
  await act(async () => {
    await result.current.backup.importLocalBackup({ target: { files: [file], value: 'x' } })
  })
}
async function importSuccess(result) {
  await runImport(result, importFile())
  expect(flashes.at(-1)).toMatch(/^✅ 已匯入 /)
}
async function importPartial(result) {
  vi.stubGlobal('localStorage', faultyStorage({ set: (key) => key === 'pf-me-notes-v1' }))
  await runImport(result, importFile(NOTES))
  expect(flashes.at(-1)).toMatch(/^❌ 可能部分匯入/)
  expect(result.current.pause.paused).toBe(true)
}
const IMPORTS = { partial: importPartial, success: importSuccess }

function terminalPhases(runId = 1) {
  return readClientDiagnostics()
    .filter((entry) => entry.kind === 'bootstrap-phase' && entry.context?.runId === runId)
    .map((entry) => entry.context.phase)
    .filter((phase) => phase === 'run-finished' || phase === 'import-superseded')
}
/** Releases every held response, then waits for this run's terminal diagnostic. */
async function releaseAndFinish(gates, bodies) {
  gates.forEach((gate, i) => gate.resolve(bodies[i]))
  await act(async () => {
    await vi.waitFor(() => expect(terminalPhases().length).toBeGreaterThan(0))
  })
  await act(async () => {})
}

function summary(
  dailyReport = JSON.parse(localStorage.getItem('pf-me-daily-report-v1') ?? 'null')
) {
  const read = (key) => JSON.parse(localStorage.getItem(key) ?? 'null')
  return {
    brain: read('pf-me-brain-v1')?.lessons?.map((row) => row.text),
    events: read('pf-me-news-events-v1')?.map((row) => row.title),
    history: read('pf-me-analysis-history-v1')?.map((row) => row.aiInsight),
    daily: dailyReport?.id,
    research: read('pf-me-research-history-v1')?.map((row) => row.title),
    holdings: read('pf-me-holdings-v2')
      ?.map((row) => row.code)
      .sort(),
  }
}
const IMPORTED_SUMMARY = {
  brain: ['IMPORTED-BRAIN'],
  events: ['IMPORTED-EVENT'],
  history: ['IMPORTED-HIST'],
  daily: 'imp-d1',
  research: ['IMPORTED-RESEARCH'],
  holdings: ['1301', '2454', '2603', '3008'],
}
const fullSyncBodies = () => [
  jsonResponse({ brain: CLOUD.brain }),
  jsonResponse({ events: CLOUD.events }),
  jsonResponse({ history: CLOUD.history }),
  jsonResponse({ reports: CLOUD.reports }),
]
const FULL_SYNC_LABELS = [
  '/api/brain?action=brain',
  'load-events',
  '/api/brain?action=history',
  '/api/research',
]

describe('#1387 K3 W-B1a: the import lands while the boot holdings load is in flight', () => {
  it.each(['partial', 'success'])(
    '#1387 W-B1a (%s): no brain/events/history/research request after the pause',
    async (mode) => {
      const [holdingsGate] = holdResponses(['load-holdings'])
      seedDevice()
      const { result } = await mountBoot()
      await vi.waitFor(() => expect(cloudCalls()).toEqual(['load-holdings']))
      await IMPORTS[mode](result)
      const afterImport = storageDump()
      const pauseMark = net.requests.length
      await releaseAndFinish(
        [holdingsGate],
        [jsonResponse({ holdings: CLOUD.holdings, version: 'V5' })]
      )
      expect(cloudCalls(pauseMark)).toEqual([])
      if (mode === 'partial') {
        expect(storageDump()).toEqual(afterImport)
        return
      }
      const owner = result.current.owner.getPortfolio('me')
      for (const field of ['newsEvents', 'analysisHistory', 'researchHistory'])
        expect(owner.fields[field].latestAttempt.status, field).toBe('confirmed')
      expect(owner.legacy.newsEvents.map((row) => row.title)).toEqual(['IMPORTED-EVENT'])
      expect(owner.legacy.analysisHistory.map((row) => row.aiInsight)).toEqual(['IMPORTED-HIST'])
      expect(owner.legacy.researchHistory.map((row) => row.title)).toEqual(['IMPORTED-RESEARCH'])
    }
  )

  it('#1387 W-B1a control: without an import the boot sends the four other loads', async () => {
    const [holdingsGate] = holdResponses(['load-holdings'])
    seedDevice()
    const { result } = await mountBoot()
    await vi.waitFor(() => expect(cloudCalls()).toEqual(['load-holdings']))
    await releaseAndFinish(
      [holdingsGate],
      [jsonResponse({ holdings: CLOUD.holdings, version: 'V5' })]
    )
    expect([...cloudCalls()].sort()).toEqual([...FULL_SYNC_LABELS, 'load-holdings'].sort())
    expect(result.current.cloudSync).toBe(true)
  })
})

describe('#1387 K3 W-B1b: the four boot loads are answered after the import', () => {
  it.each(['partial', 'success'])(
    '#1387 W-B1b (%s): no answer lands, no sync stamp, no cloud reopened',
    async (mode) => {
      const gates = holdResponses(FULL_SYNC_LABELS)
      seedDevice()
      const { result } = await mountBoot()
      await vi.waitFor(() =>
        expect([...cloudCalls()].sort()).toEqual([...FULL_SYNC_LABELS, 'load-holdings'].sort())
      )
      await IMPORTS[mode](result)
      const afterImport = storageDump()
      await releaseAndFinish(gates, fullSyncBodies())
      expect(localStorage.getItem('pf-cloud-sync-at')).toBeNull()
      expect(window.__PORTFOLIO_BOOTSTRAP_RUN_COUNTER__).toBe(1)
      if (mode === 'partial') {
        expect(storageDump()).toEqual(afterImport)
        expect(result.current.cloudSyncStateRef.current.enabled).toBe(false)
        expect(result.current.cloudSync).toBe(false)
        return
      }
      // Import completion and the bootstrap terminal do not finish the asynchronous
      // plaintext-to-encrypted migration. Observe its committed storage state.
      const dailyKey = 'pf-me-daily-report-v1'
      await act(async () => {
        await vi.waitFor(() => {
          expect(localStorage.getItem(`${dailyKey}.encrypted`)).not.toBeNull()
          expect(localStorage.getItem(dailyKey)).toBeNull()
        })
      })
      // Read through the real, read-only decryptor; a missing plaintext key is
      // expected after migration, not evidence that the import lost its report.
      const daily = await readEncryptedPortfolioField({ plainKey: dailyKey, userIdentity: 'me' })
      expect(daily).toEqual({ status: 'decrypted', value: IMPORTED[dailyKey] })
      expect(summary(daily.value)).toEqual(IMPORTED_SUMMARY)
    }
  )

  it('#1387 W-B1b control: without an import the answers are adopted and stamped', async () => {
    const gates = holdResponses(FULL_SYNC_LABELS)
    seedDevice()
    const { result } = await mountBoot()
    await vi.waitFor(() =>
      expect([...cloudCalls()].sort()).toEqual([...FULL_SYNC_LABELS, 'load-holdings'].sort())
    )
    await releaseAndFinish(gates, fullSyncBodies())
    const after = summary()
    expect([after.brain, after.events, after.history, after.research]).toEqual([
      ['CLOUD-BRAIN'],
      ['CLOUD-EVENT'],
      ['CLOUD-HIST'],
      ['CLOUD-RESEARCH'],
    ])
    expect(localStorage.getItem('pf-cloud-sync-at')).not.toBeNull()
    expect(result.current.cloudSync).toBe(true)
  })
})

describe('#1387 K3 W-B1d/W-H1d: an import during the new-device trade backfill', () => {
  // The backfill's holdings save first loads the cloud rows; that load is held.
  async function backfillInFlight() {
    const [backfillLoad] = holdResponses(['load-holdings'])
    seedDevice()
    const hook = await mountBoot({ backfill: applyTradeBackfillPatchesIfNeeded })
    await vi.waitFor(() => expect(cloudCalls()).toEqual(['load-holdings']))
    return { result: hook.result, backfillLoad }
  }

  it('#1387 W-B1d: the backfill saves nothing and the boot keeps the import cloud decision', async () => {
    const { result, backfillLoad } = await backfillInFlight()
    await importSuccess(result)
    expect(result.current.cloudSyncStateRef.current.enabled).toBe(true)
    const metaAfterImport = localStorage.getItem('pf-me-holdings-sync-v1')
    const pauseMark = net.requests.length
    await releaseAndFinish(
      [backfillLoad],
      [jsonResponse({ holdings: CLOUD.holdings, version: null })]
    )
    expect(cloudCalls(pauseMark)).toEqual([])
    expect(localStorage.getItem('pf-me-holdings-sync-v1')).toBe(metaAfterImport)
    expect(result.current.cloudSyncStateRef.current.enabled).toBe(true)
    expect(result.current.cloudSync).toBe(true)
    expect(terminalPhases()).toContain('import-superseded')
  })

  it('#1387 W-B1d control: without an import the backfill saves and the boot syncs', async () => {
    const { result, backfillLoad } = await backfillInFlight()
    await releaseAndFinish(
      [backfillLoad],
      [jsonResponse({ holdings: CLOUD.holdings, version: null })]
    )
    expect(cloudCalls()).toEqual(
      expect.arrayContaining(['load-holdings', 'save-holdings', ...FULL_SYNC_LABELS])
    )
    const backfillSave = net.requests.find((request) => request.action === 'save-holdings')
    expect(backfillSave.body.data.map((row) => row.code).sort()).toEqual(LOCAL_CODES)
    expect(result.current.cloudSync).toBe(true)
  })
})

describe('#1387 K3 W-B1e: the cached-TTL boot holdings answer arrives after a partial import', () => {
  async function cachedBootInFlight() {
    const [holdingsGate] = holdResponses(['load-holdings'])
    seedDevice({ holdings: null, synced: true })
    const hook = await mountBoot()
    await vi.waitFor(() => expect(cloudCalls()).toEqual(['load-holdings']))
    return { result: hook.result, holdingsGate }
  }
  const answer = () => jsonResponse({ holdings: CLOUD.holdings, version: 'V5' })

  it('#1387 W-B1e: the imported holdings stay and the cloud stays closed', async () => {
    const { result, holdingsGate } = await cachedBootInFlight()
    await importPartial(result)
    await releaseAndFinish([holdingsGate], [answer()])
    expect(summary().holdings).toEqual(['1301', '2454', '2603', '3008'])
    expect(result.current.cloudSyncStateRef.current.enabled).toBe(false)
    expect(result.current.cloudSync).toBe(false)
  })

  it('#1387 W-B1e control: without an import the cloud holdings are adopted, cloud opens', async () => {
    const { result, holdingsGate } = await cachedBootInFlight()
    await releaseAndFinish([holdingsGate], [answer()])
    expect(summary().holdings).toEqual(['2317'])
    expect(result.current.cloudSync).toBe(true)
  })
})

describe('#1387 K3 W-B1f: a non-owner boot whose backfill is in flight when the import opens the owner', () => {
  async function nonOwnerBootInFlight() {
    const [backfillLoad] = holdResponses(['load-holdings'])
    seedDevice({ active: 'b-1' })
    const hook = await mountBoot({ backfill: applyTradeBackfillPatchesIfNeeded })
    expect(hook.result.current.activePortfolioId).toBe('b-1')
    await vi.waitFor(() => expect(cloudCalls()).toEqual(['load-holdings']))
    return { result: hook.result, backfillLoad }
  }
  const answer = () => jsonResponse({ holdings: LOCAL_HOLDINGS, version: null })

  it('#1387 W-B1f: the boot does not close the cloud the import opened', async () => {
    const { result, backfillLoad } = await nonOwnerBootInFlight()
    await importSuccess(result)
    expect(result.current.activePortfolioId).toBe('me')
    expect(result.current.cloudSync).toBe(true)
    await releaseAndFinish([backfillLoad], [answer()])
    expect(result.current.cloudSync).toBe(true)
    expect(result.current.cloudSyncStateRef.current.enabled).toBe(true)
  })

  it('#1387 W-B1f control: without an import the non-owner boot closes the cloud', async () => {
    const { result, backfillLoad } = await nonOwnerBootInFlight()
    await releaseAndFinish([backfillLoad], [answer()])
    expect(cloudSyncCalls.at(-1)).toBe(false)
    expect(result.current.cloudSync).toBe(false)
  })
})

describe('#1387 K3 W-H1c: the boot auto-save load answered after the import', () => {
  // Stored meta from a dirty edit with no base: the boot arbitration auto-saves, and the
  // helper first loads the cloud rows; that second load is held.
  async function autoSaveInFlight() {
    const [bootLoad, helperLoad] = holdResponses(['load-holdings', 'load-holdings'])
    seedDevice({ synced: true })
    setPlain('pf-me-holdings-sync-v1', {
      schemaVersion: 1,
      baseVersion: null,
      baseFingerprint: null,
      dirty: true,
      conflict: null,
    })
    const hook = await mountBoot()
    // The boot load answers once the boot snapshot is on screen, as a real response would.
    await vi.waitFor(() => expect(cloudCalls()).toEqual(['load-holdings']))
    bootLoad.resolve(jsonResponse({ holdings: CLOUD.holdings, version: null }))
    await vi.waitFor(() => expect(cloudCalls()).toEqual(['load-holdings', 'load-holdings']))
    return { result: hook.result, gate: helperLoad }
  }
  const answer = () => jsonResponse({ holdings: CLOUD.holdings, version: null })

  it('#1387 W-H1c: no save request and no meta commit after the import', async () => {
    const { result, gate } = await autoSaveInFlight()
    await importSuccess(result)
    const metaAfterImport = localStorage.getItem('pf-me-holdings-sync-v1')
    const pauseMark = net.requests.length
    await releaseAndFinish([gate], [answer()])
    expect(cloudCalls(pauseMark)).toEqual([])
    expect(localStorage.getItem('pf-me-holdings-sync-v1')).toBe(metaAfterImport)
  })

  it('#1387 W-H1c control: without an import the boot auto-saves the local rows', async () => {
    const { gate } = await autoSaveInFlight()
    await releaseAndFinish([gate], [answer()])
    const save = net.requests.find((request) => request.action === 'save-holdings')
    expect(save.body.data.map((row) => row.code).sort()).toEqual(LOCAL_CODES)
  })
})

describe('#1387 K3 W-H2: with plaintext rows and no sidecar, the backfill writes precede two marks queued at ready', () => {
  it('#1387 W-H2: trade log and holdings writes precede the MessageChannel and 0 ms timer marks queued at ready', async () => {
    seedDevice()
    // A precondition, not a general claim: loadPortfolioData still reads through
    // readEncryptedPortfolioField, which awaits decryption whenever a `.encrypted` sidecar
    // exists for the key. Holdings and trade log not being registry encrypted fields does not
    // rule that out; here both rows are plaintext with no sidecar, so the reads settle in
    // microtasks. The claim is the order against these two marks only, not every task source.
    const sidecars = () => [
      localStorage.getItem('pf-me-log-v2.encrypted'),
      localStorage.getItem('pf-me-holdings-v2.encrypted'),
    ]
    expect(sidecars()).toEqual([null, null])
    const timeline = []
    const setItem = localStorage.setItem
    // Only the backfill's own writes count: the boot repair writes holdings before ready and
    // the persistence effects write both keys after ready, so the key alone is not the writer.
    vi.spyOn(localStorage, 'setItem').mockImplementation((key, value) => {
      if (
        (key === 'pf-me-log-v2' || key === 'pf-me-holdings-v2') &&
        new Error().stack.includes('applyTradeBackfillPatchesIfNeeded')
      )
        timeline.push(`backfill:${key}`)
      return setItem.call(localStorage, key, value)
    })
    // Two marks queued at ready: a backfill that yields to a message or a 0 ms timer before its
    // writes lands after at least one of them (timers with the same delay keep their order).
    const onReady = (value) => {
      if (!value) return
      const channel = new MessageChannel()
      channel.port1.onmessage = () => {
        timeline.push('message-after-ready')
        channel.port1.close()
      }
      channel.port2.postMessage(1)
      setTimeout(() => timeline.push('timer-after-ready'), 0)
    }
    await mountBoot({ backfill: applyTradeBackfillPatchesIfNeeded, onReady })
    await vi.waitFor(() =>
      expect(timeline).toEqual(expect.arrayContaining(['message-after-ready', 'timer-after-ready']))
    )
    await act(async () => {
      await vi.waitFor(() => expect(terminalPhases().length).toBeGreaterThan(0))
    })
    const firstMark = Math.min(
      timeline.indexOf('message-after-ready'),
      timeline.indexOf('timer-after-ready')
    )
    expect(timeline.indexOf('backfill:pf-me-log-v2')).toBeGreaterThan(-1)
    expect(timeline.indexOf('backfill:pf-me-holdings-v2')).toBeGreaterThan(-1)
    expect(timeline.indexOf('backfill:pf-me-log-v2')).toBeLessThan(firstMark)
    expect(timeline.indexOf('backfill:pf-me-holdings-v2')).toBeLessThan(firstMark)
    expect(sidecars()).toEqual([null, null])
  })

  it('#1387 W-tripwire: one backfill patch (a second one needs a canWrite before its writes)', () => {
    expect(
      TRADE_BACKFILL_PATCHES.length,
      'a second patch may read-modify-write after an import starts: wire canWrite into the backfill first'
    ).toBe(1)
  })
})

describe('#1387 K3 W-AW: the adopt-cloud branch without the await at :353', () => {
  it('#1387 W-AW: holdings, clean meta and screen rows are committed in the same turn as the gate', async () => {
    const order = []
    const setItem = localStorage.setItem
    vi.spyOn(localStorage, 'setItem').mockImplementation((key, value) => {
      if (key === 'pf-me-holdings-v2' || key === 'pf-me-holdings-sync-v1') order.push(key)
      return setItem.call(localStorage, key, value)
    })
    // A save whose promise settles late, as if the helper yielded; the boot must not wait for
    // it before committing the meta, or an import pause could land in between.
    const late = deferred()
    const lateSave = (pid, suffix, value) => {
      if (suffix !== 'holdings-v2') return Promise.resolve(value)
      setPlain(`pf-${pid}-${suffix}`, value)
      return late.promise.then(() => value)
    }
    seedDevice({ holdings: null, synced: true })
    const { result } = await mountBoot({ savePortfolioData: lateSave })
    await vi.waitFor(() => expect(order).toContain('pf-me-holdings-v2'))
    const metaBeforePause = order.includes('pf-me-holdings-sync-v1')
    act(() => {
      result.current.pause.controller.pause()
    })
    late.resolve()
    await act(async () => {
      await vi.waitFor(() => expect(terminalPhases().length).toBeGreaterThan(0))
    })
    expect(metaBeforePause).toBe(true)
    expect(order.indexOf('pf-me-holdings-v2')).toBeLessThan(order.indexOf('pf-me-holdings-sync-v1'))
    expect(JSON.parse(localStorage.getItem('pf-me-holdings-sync-v1')).baseVersion).toBe('V5')
    expect(result.current.holdings.map((row) => row.code)).toEqual(['2317'])
  })
})

describe('C-fix-9 Item 2: offline backup import marks owner holdings dirty', () => {
  it('writes dirty syncMeta on owner-holdings backup import while host returns 500, and next boot keeps imported rows with conflict banner', async () => {
    const builtInRows = normalizeHoldings(getPortfolioFallback('me', 'holdings-v2'), {})
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => jsonResponse({ error: 'down' }, 500))
    )
    seedDevice({ holdings: null, synced: false })
    const { result, unmount } = await mountBoot({
      applyTradeBackfillPatchesIfNeeded: async () => 0,
    })
    await act(async () => {
      await vi.waitFor(() => expect(terminalPhases().length).toBeGreaterThan(0))
    })

    const offlineBackup = backupFile({
      'pf-portfolios-v1': HARNESS_PORTFOLIOS,
      'pf-active-portfolio-v1': 'me',
      'pf-view-mode-v1': 'portfolio',
      'pf-schema-version': 3,
      'pf-me-holdings-v2': builtInRows,
    })
    await runImport(result, offlineBackup)
    expect(flashes.at(-1)).toMatch(/^✅ 已匯入 /)
    expect(readHoldingsSyncMeta('me')).toMatchObject({
      schemaVersion: 1,
      baseFingerprint: '[]',
      dirty: true,
    })
    unmount()

    // Reopen with host healthy and a different cloud holdings list: must ask instead of overwriting.
    net = createFetchRecorder(cloudRoute())
    vi.stubGlobal('fetch', net.fetchImpl)
    localStorage.removeItem('pf-cloud-sync-at')
    const reopened = await mountBoot({ applyTradeBackfillPatchesIfNeeded: async () => 0 })
    await act(async () => {
      await vi.waitFor(() => expect(reopened.result.current.holdingsSyncConflict).not.toBeNull())
    })
    expect(reopened.result.current.holdingsSyncConflict).toMatchObject({ kind: 'concurrent' })
    expect(reopened.result.current.holdings.length).toBe(builtInRows.length)
  })

  it('does not write holdings syncMeta when imported backup omits owner holdings', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => jsonResponse({ error: 'down' }, 500))
    )
    seedDevice({ holdings: null, synced: false })
    const { result } = await mountBoot({ applyTradeBackfillPatchesIfNeeded: async () => 0 })
    await act(async () => {
      await vi.waitFor(() => expect(terminalPhases().length).toBeGreaterThan(0))
    })
    localStorage.removeItem('pf-me-holdings-sync-v1')

    const notesOnlyBackup = backupFile({
      'pf-portfolios-v1': HARNESS_PORTFOLIOS,
      'pf-active-portfolio-v1': 'me',
      'pf-view-mode-v1': 'portfolio',
      'pf-schema-version': 3,
      ...NOTES,
    })
    await runImport(result, notesOnlyBackup)
    expect(readHoldingsSyncMeta('me')).toBeNull()
  })
})

describe('C-fix-16 minor 3: backup import review warns when owner holdings will overwrite cloud', () => {
  const WARNING_LINE = '主投組的持股接著也會存到主機，蓋掉主機那份。'

  it('warns when cloud sync is enabled and backup contains owner holdings', async () => {
    const confirmPrompts = []
    seedDevice({ holdings: LOCAL_HOLDINGS, synced: true })
    const { result, unmount } = await mountBoot({
      applyTradeBackfillPatchesIfNeeded: async () => 0,
      requestConfirmation: async (dialog) => {
        confirmPrompts.push(dialog)
        return dialog?.title === '匯入本機備份'
      },
    })
    await act(async () => {
      await vi.waitFor(() => expect(terminalPhases().length).toBeGreaterThan(0))
    })
    result.current.cloudSyncStateRef.current.enabled = true
    const ownerHoldingsBackup = backupFile({
      'pf-portfolios-v1': HARNESS_PORTFOLIOS,
      'pf-active-portfolio-v1': 'me',
      'pf-view-mode-v1': 'portfolio',
      'pf-schema-version': 3,
      ...IMPORTED,
    })
    await runImport(result, ownerHoldingsBackup)
    expect(confirmPrompts).toHaveLength(2)
    expect(confirmPrompts[1].message).toContain(WARNING_LINE)
    unmount()
  })

  it('omits cloud overwrite warning when cloud sync is disabled or owner holdings are absent', async () => {
    const disabledPrompts = []
    seedDevice({ holdings: LOCAL_HOLDINGS, synced: false })
    const disabledBoot = await mountBoot({
      applyTradeBackfillPatchesIfNeeded: async () => 0,
      requestConfirmation: async (dialog) => {
        disabledPrompts.push(dialog)
        return dialog?.title === '匯入本機備份'
      },
    })
    await act(async () => {
      await vi.waitFor(() => expect(terminalPhases().length).toBeGreaterThan(0))
    })
    disabledBoot.result.current.cloudSyncStateRef.current.enabled = false
    await runImport(
      disabledBoot.result,
      backupFile({
        'pf-portfolios-v1': HARNESS_PORTFOLIOS,
        'pf-active-portfolio-v1': 'me',
        'pf-view-mode-v1': 'portfolio',
        'pf-schema-version': 3,
        ...IMPORTED,
      })
    )
    expect(disabledPrompts).toHaveLength(2)
    expect(disabledPrompts[1].message).not.toContain(WARNING_LINE)
    disabledBoot.unmount()

    const notesPrompts = []
    const enabledNotesBoot = await mountBoot({
      applyTradeBackfillPatchesIfNeeded: async () => 0,
      requestConfirmation: async (dialog) => {
        notesPrompts.push(dialog)
        return dialog?.title === '匯入本機備份'
      },
    })
    await act(async () => {
      await vi.waitFor(() => expect(terminalPhases(2).length).toBeGreaterThan(0))
    })
    enabledNotesBoot.result.current.cloudSyncStateRef.current.enabled = true
    await runImport(
      enabledNotesBoot.result,
      backupFile({
        'pf-portfolios-v1': HARNESS_PORTFOLIOS,
        'pf-active-portfolio-v1': 'me',
        'pf-view-mode-v1': 'portfolio',
        'pf-schema-version': 3,
        ...NOTES,
      })
    )
    expect(notesPrompts).toHaveLength(2)
    expect(notesPrompts[1].message).not.toContain(WARNING_LINE)
    enabledNotesBoot.unmount()
  })
})
