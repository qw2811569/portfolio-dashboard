// #1387 K2 witnesses for the import apply of the target store (N1) and for the XA rule:
// external data fetched before the import merges into the post-import value, never the
// pre-import one. Real owner, snapshot runtime, target store, dossier actions, persistence
// and report-refresh workflow; only the network is held. Every expected value is a literal.
import { act, cleanup, renderHook } from '@testing-library/react'
import { webcrypto } from 'node:crypto'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { useReportRefreshWorkflow } from '../../src/hooks/useReportRefreshWorkflow.js'
import {
  HARNESS_PORTFOLIOS,
  mountRaceHarness,
  useBackupImportRaceHarness,
} from '../support/backupImportHarness.js'
import {
  backupFile,
  createFetchRecorder,
  deferred,
  jsonResponse,
  setCrypto,
} from '../support/backupImportRaceTools.js'
import { createReportStorage } from '../support/dailyReportStorage.mjs'

let flashes
let net
beforeEach(() => {
  vi.stubGlobal('localStorage', createReportStorage())
  setCrypto(webcrypto)
  flashes = []
  net = createFetchRecorder(() => jsonResponse({ ok: true }))
  vi.stubGlobal('fetch', net.fetchImpl)
})
afterEach(() => {
  // Unmount first: a hook left mounted keeps its window storage listener and timers.
  cleanup()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  setCrypto(webcrypto)
})

const globals = {
  'pf-portfolios-v1': HARNESS_PORTFOLIOS,
  'pf-active-portfolio-v1': 'me',
  'pf-view-mode-v1': 'portfolio',
  'pf-schema-version': 3,
}
const setPlain = (key, value) => localStorage.setItem(key, JSON.stringify(value))
function seedGlobals() {
  for (const [key, value] of Object.entries(globals)) setPlain(key, value)
}
async function runImport(result, file) {
  await act(async () => {
    await result.current.backup.importLocalBackup({ target: { files: [file], value: 'x' } })
  })
}

describe('#1387 K2 N1: a same-pid import hydrates the target store over a mid-read commit', () => {
  const TARGETS_KEY = 'pf-me-targets-v1'
  const PRE = { 2330: { reports: [{ code: '2330', firm: 'PRE-FIRM', target: 900 }] } }
  const IMPORTED = { 2454: { reports: [{ code: '2454', firm: 'IMPORTED-FIRM', target: 1500 }] } }
  const MID_READ_ROW = { code: '2317', firm: 'MID-READ-FIRM', target: 150, date: '2026/10/10' }

  // Counts target writes so the test can wait for the persistence effect that runs after resume.
  function countTargetWrites() {
    const writes = []
    const setItem = localStorage.setItem
    vi.spyOn(localStorage, 'setItem').mockImplementation((key, value) => {
      if (key === TARGETS_KEY) writes.push(value)
      return setItem.call(localStorage, key, value)
    })
    return writes
  }

  async function mount(options = {}) {
    seedGlobals()
    setPlain(TARGETS_KEY, PRE)
    const hook = await mountRaceHarness(renderHook, act, useBackupImportRaceHarness, {
      flashSaved: (message) => flashes.push(message),
      ...options,
    })
    expect(hook.result.current.targets).toEqual(PRE)
    return hook
  }

  it('#1387 W-N1: storage and React end on the imported targets; the mid-read save failed', async () => {
    const ctl = { duringRead: null, receipt: null }
    const wrapReader = (read) => (pid) => {
      const pending = read(pid)
      ctl.duringRead?.()
      return pending
    }
    const { result } = await mount({ wrapReader })
    ctl.duringRead = () => {
      ctl.duringRead = null
      ctl.receipt = result.current.dossier.upsertTargetReport(MID_READ_ROW, {
        silent: true,
      }).persistence
    }
    const writes = countTargetWrites()
    await runImport(result, backupFile({ ...globals, [TARGETS_KEY]: IMPORTED }))
    expect(flashes.at(-1)).toMatch(/^✅ 已匯入 /)
    await act(async () => {
      ctl.receipt = await ctl.receipt
    })
    // writes[0] is the import's checked write; writes[1] is the persistence effect after
    // resume, which saves whatever the store holds then (both versions reach it).
    await vi.waitFor(() => expect(writes.length).toBeGreaterThanOrEqual(2))
    expect(JSON.parse(writes[0])).toEqual(IMPORTED)
    await act(async () => {})
    expect(JSON.parse(localStorage.getItem(TARGETS_KEY))).toEqual({
      2454: { reports: [{ code: '2454', firm: 'IMPORTED-FIRM', target: 1500 }] },
    })
    expect(result.current.targets).toEqual({
      2454: { reports: [{ code: '2454', firm: 'IMPORTED-FIRM', target: 1500 }] },
    })
    expect(ctl.receipt.persistenceStatus).toBe('failed')
  })

  it('#1387 W-N1 control: a commit after the import lands on top of the imported targets', async () => {
    const { result } = await mount()
    await runImport(result, backupFile({ ...globals, [TARGETS_KEY]: IMPORTED }))
    expect(flashes.at(-1)).toMatch(/^✅ 已匯入 /)
    let receipt
    await act(async () => {
      receipt = await result.current.dossier.upsertTargetReport(MID_READ_ROW, { silent: true })
        .persistence
    })
    expect(receipt.persistenceStatus).toBe('saved')
    const stored = JSON.parse(localStorage.getItem(TARGETS_KEY))
    expect(Object.keys(stored).sort()).toEqual(['2317', '2454'])
    expect(stored[2454]).toEqual({
      reports: [{ code: '2454', firm: 'IMPORTED-FIRM', target: 1500 }],
    })
    expect(stored[2317].reports.map((row) => row.firm)).toEqual(['MID-READ-FIRM'])
  })
})

describe('#1387 W-A1 (XA): a report refresh answered after the import merges into the import', () => {
  const REPORTS_KEY = 'pf-me-analyst-reports-v1'
  const PRE = {
    2330: { items: [{ id: 'pre-1', title: 'PRE-IMPORT-REPORT', publishedAt: '2026-10-01' }] },
  }
  const IMPORTED = {
    2330: { items: [{ id: 'imp-1', title: 'IMPORTED-REPORT', publishedAt: '2026-10-02' }] },
  }
  const FETCHED = { items: [{ id: 'new-1', title: 'FETCHED-REPORT', publishedAt: '2026-10-03' }] }

  function useRefreshHarness(options) {
    const harness = useBackupImportRaceHarness(options)
    const refresh = useReportRefreshWorkflow({
      activePortfolioId: harness.activePortfolioId,
      holdings: [{ code: '2330', name: '台積電', qty: 1, cost: 500 }],
      analystReports: harness.analystReports,
      reportRefreshMeta: harness.reportRefreshMeta,
      reportRefreshCandidates: [{ holding: { code: '2330', name: '台積電' } }],
      todayRefreshKey: '2026-10-16',
      upsertTargetReport: harness.dossier.upsertTargetReport,
      setAnalystReports: harness.setAnalystReports,
      setReportRefreshMeta: harness.setReportRefreshMeta,
      flashSaved: options.flashSaved,
    })
    return { ...harness, refresh }
  }

  async function refreshInFlight() {
    const response = deferred()
    net = createFetchRecorder((request) =>
      request.url.includes('/api/analyst-reports') ? response.promise : jsonResponse({ ok: true })
    )
    vi.stubGlobal('fetch', net.fetchImpl)
    seedGlobals()
    setPlain(REPORTS_KEY, PRE)
    const hook = await mountRaceHarness(renderHook, act, useRefreshHarness, {
      flashSaved: (message) => flashes.push(message),
    })
    let refreshed
    await act(async () => {
      refreshed = hook.result.current.refresh.refreshAnalystReports({ silent: true, force: true })
    })
    await vi.waitFor(() =>
      expect(net.requests.some((request) => request.url.includes('/api/analyst-reports'))).toBe(
        true
      )
    )
    return { result: hook.result, response, refreshed }
  }
  const titles = (store) => store[2330].items.map((item) => item.title)

  it('#1387 W-A1: the fetched items join the imported ones, not the pre-import ones', async () => {
    const { result, response, refreshed } = await refreshInFlight()
    await runImport(result, backupFile({ ...globals, [REPORTS_KEY]: IMPORTED }))
    expect(flashes.at(-1)).toMatch(/^✅ 已匯入 /)
    response.resolve(jsonResponse({ ...FETCHED, newCount: 1 }))
    await act(async () => {
      await refreshed
    })
    expect(titles(result.current.analystReports)).toEqual(['FETCHED-REPORT', 'IMPORTED-REPORT'])
  })

  it('#1387 W-A1 control: without an import the fetched items join the pre-import ones', async () => {
    const { result, response, refreshed } = await refreshInFlight()
    response.resolve(jsonResponse({ ...FETCHED, newCount: 1 }))
    await act(async () => {
      await refreshed
    })
    expect(titles(result.current.analystReports)).toEqual(['FETCHED-REPORT', 'PRE-IMPORT-REPORT'])
  })
})
