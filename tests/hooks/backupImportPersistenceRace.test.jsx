// #1387 K2 witnesses: persistence work that holds pre-import authority (cloud-save timers and
// their own checks before and after the holdings helper, the storage-event daily completion,
// the helper's metadata commit) never lands after an import paused, and current-value
// migrations never mutate while paused.
// Real owner, snapshot runtime, persistence, backup hook, pause controller and crypto; only
// the network and the crypto timing are held, from outside. Every expected value is a literal.
import { act, cleanup, renderHook } from '@testing-library/react'
import { webcrypto } from 'node:crypto'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { CLOUD_SAVE_DEBOUNCE } from '../../src/constants.js'
import {
  decryptLocalStorageValue,
  readPortfolioFieldWithMigration,
  writeEncryptedPortfolioField,
} from '../../src/lib/localStorageCrypto.js'
import {
  createCleanHoldingsSyncMeta,
  readHoldingsSyncMeta,
  writeHoldingsSyncMeta,
} from '../../src/lib/holdingsSync.js'
import { syncMePortfolioListsOnce } from '../../src/lib/portfolioListsSync.js'
import {
  HARNESS_PORTFOLIOS,
  mountRaceHarness,
  useBackupImportRaceHarness,
} from '../support/backupImportHarness.js'
import {
  backupFile,
  captureStorageListeners,
  captureTimers,
  createFetchRecorder,
  createGatedCrypto,
  deferred,
  faultyStorage,
  jsonResponse,
  setCrypto,
  storageDump,
} from '../support/backupImportRaceTools.js'
import { createReportStorage } from '../support/dailyReportStorage.mjs'

let flashes
let downloads
let net
beforeEach(() => {
  vi.stubGlobal('localStorage', createReportStorage())
  setCrypto(webcrypto)
  flashes = []
  downloads = []
  net = createFetchRecorder(() => jsonResponse({ ok: true }))
  vi.stubGlobal('fetch', net.fetchImpl)
  vi.stubGlobal(
    'Blob',
    class {
      constructor(parts) {
        downloads.push(JSON.parse(parts.join('')))
      }
    }
  )
  URL.createObjectURL = () => 'blob:1387'
  URL.revokeObjectURL = () => {}
  vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {})
})
afterEach(() => {
  // Unmount first: a hook left mounted keeps its window storage listener and timers.
  cleanup()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  setCrypto(webcrypto)
})

const globals = (active = 'me') => ({
  'pf-portfolios-v1': HARNESS_PORTFOLIOS,
  'pf-active-portfolio-v1': active,
  'pf-view-mode-v1': 'portfolio',
  'pf-schema-version': 3,
})
function seedGlobals() {
  for (const [key, value] of Object.entries(globals())) setPlain(key, value)
}
const setPlain = (key, value) => localStorage.setItem(key, JSON.stringify(value))
// The imported registry lists only portfolios that own a data key, so a switch carries one.
const B_NOTES = { 'pf-b-1-notes-v1': { riskProfile: '', preferences: '', customNotes: 'B-NOTES' } }
const pick = (value) => value && { id: value.id, date: value.date, aiInsight: value.aiInsight }

async function mount(options = {}) {
  return mountRaceHarness(renderHook, act, useBackupImportRaceHarness, {
    flashSaved: (message) => flashes.push(message),
    ...options,
  })
}
async function runImport(result, file) {
  await act(async () => {
    await result.current.backup.importLocalBackup({ target: { files: [file], value: 'x' } })
  })
}
async function runExport(result) {
  const before = downloads.length
  await act(async () => {
    await result.current.backup.exportLocalBackup()
  })
  return downloads.length > before ? downloads.at(-1) : null
}
async function downloadedValue(payload, plainKey) {
  if (payload.storage[plainKey] !== undefined) return payload.storage[plainKey]
  return decryptLocalStorageValue(payload.storage[`${plainKey}.encrypted`], {
    userIdentity: 'me',
    aad: plainKey,
  })
}
const lastFlashIsSuccess = () => expect(flashes.at(-1)).toMatch(/^✅ 已匯入 /)
// The exact partial copy is asserted in activePortfolioBackup.test.jsx; here only the phase.
const lastFlashIsPartial = () => expect(flashes.at(-1)).toMatch(/^❌ 可能部分匯入，畫面還沒套用/)

describe('#1387 K2 storage-event daily completion (W-S1)', () => {
  const DAILY_KEY = 'pf-me-daily-report-v1'
  const LOADED = { id: 'LOADED-DAILY', date: '2026/10/07', aiInsight: 'LOADED-DAILY-MARKER' }
  const OTHER_TAB = { id: 'OTHER-TAB-DAILY', date: '2026/10/08', aiInsight: 'OTHER-TAB-MARKER' }
  const IMPORTED = { id: 'IMPORTED-DAILY', date: '2026/10/09', aiInsight: 'IMPORTED-MARKER' }

  // Another tab writes a plaintext daily report; this tab's listener reads it and then waits
  // in the migration's encrypt, which the test holds.
  async function otherTabDailyInFlight() {
    const gated = createGatedCrypto()
    setCrypto(gated.crypto)
    seedGlobals()
    setPlain(DAILY_KEY, LOADED)
    const listeners = captureStorageListeners()
    const hook = await mount()
    await vi.waitFor(() => expect(localStorage.getItem(`${DAILY_KEY}.encrypted`)).not.toBeNull())
    const hold = gated.hold('encrypt', DAILY_KEY, { first: 1 })
    setPlain(DAILY_KEY, OTHER_TAB)
    localStorage.removeItem(`${DAILY_KEY}.encrypted`)
    const [listener] = listeners.dispatch(DAILY_KEY)
    await vi.waitFor(() => expect(hold.calls).toHaveLength(1))
    return { result: hook.result, hold, listener }
  }

  it('#1387 W-S1: the other-tab value read before a same-pid import is dropped after it', async () => {
    const { result, hold, listener } = await otherTabDailyInFlight()
    await runImport(result, backupFile({ ...globals(), [DAILY_KEY]: IMPORTED }))
    lastFlashIsSuccess()
    hold.release()
    await act(async () => {
      await listener
      await hold.settled()
    })
    expect(pick(result.current.dailyReport)).toEqual({
      id: 'IMPORTED-DAILY',
      date: '2026/10/09',
      aiInsight: 'IMPORTED-MARKER',
    })
    const stored = await readPortfolioFieldWithMigration({
      plainKey: DAILY_KEY,
      userIdentity: 'me',
    })
    expect(pick(stored.value)).toEqual({
      id: 'IMPORTED-DAILY',
      date: '2026/10/09',
      aiInsight: 'IMPORTED-MARKER',
    })
    const payload = await runExport(result)
    expect(pick(await downloadedValue(payload, DAILY_KEY))).toEqual({
      id: 'IMPORTED-DAILY',
      date: '2026/10/09',
      aiInsight: 'IMPORTED-MARKER',
    })
  })

  it('#1387 W-S1 control: without an import the same held read lands the other-tab value', async () => {
    const { result, hold, listener } = await otherTabDailyInFlight()
    hold.release()
    await act(async () => {
      await listener
      await hold.settled()
    })
    expect(pick(result.current.dailyReport)).toEqual({
      id: 'OTHER-TAB-DAILY',
      date: '2026/10/08',
      aiInsight: 'OTHER-TAB-MARKER',
    })
    expect(localStorage.getItem(DAILY_KEY)).toBeNull()
    expect(localStorage.getItem(`${DAILY_KEY}.encrypted`)).not.toBeNull()
  })
})

describe('#1387 K2 storage-event history branch keeps the owner token (W-S2)', () => {
  const HIST_KEY = 'pf-me-analysis-history-v1'
  const LOADED = [{ id: 'loaded-1', date: '2026/10/07', aiInsight: 'LOADED-HISTORY' }]
  const OTHER_TAB = [{ id: 'other-1', date: '2026/10/08', aiInsight: 'OTHER-TAB-HISTORY' }]
  const IMPORTED = [{ id: 'new-1', date: '2026/10/09', aiInsight: 'IMPORTED-HISTORY' }]
  const importFile = (extra = {}) => backupFile({ ...globals(), [HIST_KEY]: IMPORTED, ...extra })

  async function otherTabHistoryInFlight(options = {}) {
    const gated = createGatedCrypto()
    setCrypto(gated.crypto)
    seedGlobals()
    setPlain(HIST_KEY, LOADED)
    const listeners = captureStorageListeners()
    const hook = await mount(options)
    await writeEncryptedPortfolioField({
      plainKey: HIST_KEY,
      userIdentity: 'me',
      value: OTHER_TAB,
      removePlaintext: true,
    })
    const hold = gated.hold('decrypt', HIST_KEY, { first: 1 })
    const [listener] = listeners.dispatch(HIST_KEY)
    await vi.waitFor(() => expect(hold.calls).toHaveLength(1))
    return { result: hook.result, hold, listener }
  }
  const insights = (rows) => rows.map((row) => row.aiInsight)

  it('#1387 W-S2a: the listener read released after a successful import does not land', async () => {
    const { result, hold, listener } = await otherTabHistoryInFlight()
    await runImport(result, importFile())
    lastFlashIsSuccess()
    hold.release()
    await act(async () => {
      await listener
      await hold.settled()
    })
    expect(insights(result.current.analysisHistory)).toEqual(['IMPORTED-HISTORY'])
    expect(JSON.parse(localStorage.getItem(HIST_KEY))).toEqual([
      { id: 'new-1', date: '2026/10/09', aiInsight: 'IMPORTED-HISTORY' },
    ])
    expect(localStorage.getItem(`${HIST_KEY}.encrypted`)).toBeNull()
  })

  it('#1387 W-S2b: a listener read settled while paused is replaced by the import reader', async () => {
    const ctl = { beforeReader: null, observed: null }
    const wrapReader = (read) => async (pid) => {
      if (ctl.beforeReader) await ctl.beforeReader()
      return read(pid)
    }
    const { result, hold, listener } = await otherTabHistoryInFlight({ wrapReader })
    ctl.beforeReader = async () => {
      ctl.beforeReader = null
      hold.release()
      await listener
      ctl.observed = {
        paused: result.current.pause.controller.isPaused(),
        owner: insights(result.current.owner.getPortfolio('me').legacy.analysisHistory),
      }
    }
    await runImport(result, importFile())
    lastFlashIsSuccess()
    expect(ctl.observed).toEqual({ paused: true, owner: ['OTHER-TAB-HISTORY'] })
    expect(insights(result.current.analysisHistory)).toEqual(['IMPORTED-HISTORY'])
    expect(JSON.parse(localStorage.getItem(HIST_KEY))).toEqual([
      { id: 'new-1', date: '2026/10/09', aiInsight: 'IMPORTED-HISTORY' },
    ])
  })

  it('#1387 W-S2c: after a partial import the listener read writes nothing while paused', async () => {
    const { result, hold, listener } = await otherTabHistoryInFlight()
    vi.stubGlobal('localStorage', faultyStorage({ set: (key) => key === 'pf-me-notes-v1' }))
    await runImport(result, importFile({ 'pf-me-notes-v1': { customNotes: 'IMPORTED-NOTES' } }))
    lastFlashIsPartial()
    const afterPartial = storageDump()
    expect(JSON.parse(afterPartial[HIST_KEY])).toEqual([
      { id: 'new-1', date: '2026/10/09', aiInsight: 'IMPORTED-HISTORY' },
    ])
    hold.release()
    await act(async () => {
      await listener
      await hold.settled()
    })
    expect(storageDump()).toEqual(afterPartial)
    expect(result.current.pause.paused).toBe(true)
  })

  it('#1387 W-S2 control: without an import the held read lands the other-tab history', async () => {
    const { result, hold, listener } = await otherTabHistoryInFlight()
    hold.release()
    await act(async () => {
      await listener
      await hold.settled()
    })
    expect(insights(result.current.analysisHistory)).toEqual(['OTHER-TAB-HISTORY'])
  })
})

describe('#1387 K2 storage-event migration never mutates while paused (W-B2)', () => {
  const DAILY_KEY = 'pf-me-daily-report-v1'
  const OTHER_TAB = { id: 'OTHER-TAB-DAILY', date: '2026/10/08', aiInsight: 'OTHER-TAB-MARKER' }

  async function mountThenOtherTabWrites() {
    seedGlobals()
    const listeners = captureStorageListeners()
    const { result } = await mount()
    setPlain(DAILY_KEY, OTHER_TAB)
    return { result, listeners }
  }

  it('#1387 W-B2a: paused before the event, the migration leaves the plaintext alone', async () => {
    const { result, listeners } = await mountThenOtherTabWrites()
    act(() => {
      result.current.pause.controller.pause()
    })
    await act(async () => {
      await Promise.all(listeners.dispatch(DAILY_KEY))
    })
    expect(localStorage.getItem(DAILY_KEY)).toBe(
      '{"id":"OTHER-TAB-DAILY","date":"2026/10/08","aiInsight":"OTHER-TAB-MARKER"}'
    )
    expect(localStorage.getItem(`${DAILY_KEY}.encrypted`)).toBeNull()
  })

  it('#1387 W-B2c: paused right after the event started, the write-time check still holds', async () => {
    const { result, listeners } = await mountThenOtherTabWrites()
    let calls
    act(() => {
      calls = listeners.dispatch(DAILY_KEY)
      result.current.pause.controller.pause()
    })
    await act(async () => {
      await Promise.all(calls)
    })
    expect(localStorage.getItem(DAILY_KEY)).toBe(
      '{"id":"OTHER-TAB-DAILY","date":"2026/10/08","aiInsight":"OTHER-TAB-MARKER"}'
    )
    expect(localStorage.getItem(`${DAILY_KEY}.encrypted`)).toBeNull()
  })

  it('#1387 W-B2b control: not paused, the same event migrates to ciphertext', async () => {
    const { listeners } = await mountThenOtherTabWrites()
    await act(async () => {
      await Promise.all(listeners.dispatch(DAILY_KEY))
    })
    expect(localStorage.getItem(DAILY_KEY)).toBeNull()
    expect(localStorage.getItem(`${DAILY_KEY}.encrypted`)).not.toBeNull()
  })
})

describe('#1387 K2 cloud-save timers scheduled before the import (W-T, W-BT)', () => {
  const PRE_BRAIN = { rules: [], lessons: [{ date: '2026/10/01', text: 'PRE-IMPORT-BRAIN' }] }
  const IMPORTED_BRAIN = { rules: [], lessons: [{ date: '2026/10/02', text: 'IMPORTED-BRAIN' }] }
  const H0 = [{ code: '2330', name: '台積電', qty: 1, cost: 500 }]
  const H1 = [{ code: '2330', name: '台積電', qty: 2, cost: 510 }]
  const switchToB = () =>
    backupFile({ ...globals('b-1'), ...B_NOTES, 'pf-me-brain-v1': IMPORTED_BRAIN })
  const actions = () =>
    net.requests
      .filter((request) => request.url === '/api/brain' || request.url?.startsWith('/api/brain?'))
      .map((request) => request.action)

  async function brainSaveScheduled() {
    const timers = captureTimers(CLOUD_SAVE_DEBOUNCE)
    seedGlobals()
    const { result } = await mount()
    expect(result.current.cloudSyncStateRef.current.enabled).toBe(true)
    await act(async () => {
      result.current.setStrategyBrain(PRE_BRAIN)
    })
    return { result, timers }
  }

  it('#1387 W-T1: a brain save scheduled before a successful import never fires after it', async () => {
    const { result, timers } = await brainSaveScheduled()
    await runImport(result, switchToB())
    lastFlashIsSuccess()
    expect(result.current.activePortfolioId).toBe('b-1')
    expect(result.current.cloudSyncStateRef.current.enabled).toBe(false)
    expect(timers.pending.size).toBeGreaterThan(0)
    await act(async () => {
      await Promise.allSettled(timers.fireAll())
    })
    expect(actions()).not.toContain('save-brain')
  })

  it('#1387 W-T1 control: switching without an import leaves the old brain save to fire', async () => {
    const { result, timers } = await brainSaveScheduled()
    await act(async () => {
      await result.current.rt.loadPortfolio('b-1')
    })
    expect(result.current.cloudSyncStateRef.current.enabled).toBe(false)
    await act(async () => {
      await Promise.allSettled(timers.fireAll())
    })
    const saves = net.requests.filter((request) => request.action === 'save-brain')
    expect(saves.map((request) => request.body.data)).toEqual([
      { rules: [], lessons: [{ date: '2026/10/01', text: 'PRE-IMPORT-BRAIN' }] },
    ])
  })

  async function brainSaveInFlight() {
    const response = deferred()
    net = createFetchRecorder((request) =>
      request.action === 'save-brain' ? response.promise : jsonResponse({ ok: true })
    )
    vi.stubGlobal('fetch', net.fetchImpl)
    localStorage.setItem('pf-cloud-sync-at', '111')
    const { result, timers } = await brainSaveScheduled()
    let fired = []
    await act(async () => {
      fired = timers.fireAll()
    })
    expect(actions()).toContain('save-brain')
    return { result, response, fired }
  }

  it('#1387 W-BT: a brain save answered after the import does not stamp the sync time', async () => {
    const { result, response, fired } = await brainSaveInFlight()
    await runImport(result, switchToB())
    lastFlashIsSuccess()
    response.resolve(jsonResponse({ ok: true }))
    await act(async () => {
      await Promise.allSettled(fired)
    })
    expect(localStorage.getItem('pf-cloud-sync-at')).toBe('111')
  })

  it('#1387 W-BT control: without an import the answered save stamps the sync time', async () => {
    const { response, fired } = await brainSaveInFlight()
    response.resolve(jsonResponse({ ok: true }))
    await act(async () => {
      await Promise.allSettled(fired)
    })
    expect(localStorage.getItem('pf-cloud-sync-at')).not.toBe('111')
  })

  async function holdingsSaveScheduled({ meta = true } = {}) {
    const timers = captureTimers(CLOUD_SAVE_DEBOUNCE)
    seedGlobals()
    setPlain('pf-me-holdings-v2', H0)
    if (meta) writeHoldingsSyncMeta('me', createCleanHoldingsSyncMeta('V0', H0))
    const { result } = await mount()
    await act(async () => {
      result.current.setHoldings(H1)
    })
    expect(timers.pending.size).toBeGreaterThan(0)
    return { result, timers }
  }

  it('#1387 W-T2: a holdings save scheduled before a successful import never fires after it', async () => {
    const { result, timers } = await holdingsSaveScheduled()
    await runImport(result, switchToB())
    lastFlashIsSuccess()
    const metaBefore = localStorage.getItem('pf-me-holdings-sync-v1')
    await act(async () => {
      await Promise.allSettled(timers.fireAll())
    })
    expect(actions().filter((action) => /holdings/.test(String(action)))).toEqual([])
    expect(localStorage.getItem('pf-me-holdings-sync-v1')).toBe(metaBefore)
  })

  it('#1387 W-T2 control: switching without an import leaves the old holdings save to fire', async () => {
    const { result, timers } = await holdingsSaveScheduled()
    await act(async () => {
      await result.current.rt.loadPortfolio('b-1')
    })
    net.requests.length = 0
    await act(async () => {
      await Promise.allSettled(timers.fireAll())
    })
    expect(actions()).toEqual(['save-holdings'])
    expect(net.requests[0].body.data).toEqual([{ code: '2330', name: '台積電', qty: 2, cost: 510 }])
    expect(net.requests[0].body.expectedVersion).toBe('V0')
  })

  // The fire-time check sits before the helper: a stored conflict is put on screen there and
  // never reaches the helper's commit gate. The conflict is a literal fixture meta, not one
  // produced by a real 409.
  const writeOwnerConflict = () =>
    writeHoldingsSyncMeta('me', {
      ...createCleanHoldingsSyncMeta('V2', H1),
      dirty: true,
      conflict: {
        kind: 'concurrent',
        cloudVersion: 'V3',
        cloudFingerprint: 'OWNER-CONFLICT',
        detectedAt: 'fixture',
      },
    })

  it.each([false, true])(
    '#1527 F6 queued timer: switching to B preserves its own conflict state (conflict=%s)',
    async (hasConflict) => {
      const { result, timers } = await holdingsSaveScheduled()
      const bHoldings = [{ code: '2454', name: '聯發科', qty: 3, cost: 900 }]
      const bConflict = {
        kind: 'concurrent',
        cloudVersion: 'B-V2',
        cloudFingerprint: 'B-CONFLICT',
        detectedAt: 'fixture',
      }
      setPlain('pf-b-1-holdings-v2', bHoldings)
      writeHoldingsSyncMeta('b-1', {
        ...createCleanHoldingsSyncMeta('B-V1', bHoldings),
        ...(hasConflict ? { dirty: true, conflict: bConflict } : {}),
      })
      await act(async () => {
        await result.current.rt.loadPortfolio('b-1')
      })
      expect(result.current.activePortfolioId).toBe('b-1')
      expect(result.current.holdingsSyncConflict).toEqual(hasConflict ? bConflict : null)
      writeOwnerConflict()
      await act(async () => {
        await Promise.allSettled(timers.fireAll())
      })
      expect(result.current.holdingsSyncConflict).toEqual(hasConflict ? bConflict : null)
      expect(readHoldingsSyncMeta('me')).toMatchObject({
        conflict: { cloudFingerprint: 'OWNER-CONFLICT' },
      })
    }
  )

  it('#1527 F6 A-B-A: returning to A still displays its own conflict', async () => {
    const { result, timers } = await holdingsSaveScheduled()
    await act(async () => {
      await result.current.rt.loadPortfolio('b-1')
    })
    await act(async () => {
      await result.current.rt.loadPortfolio('me')
    })
    expect(result.current.activePortfolioId).toBe('me')
    expect(result.current.holdingsSyncConflict).toBe(null)
    expect(timers.pending.size).toBeGreaterThan(0)
    // Add the conflict after hydration: only the retained A timer can project it.
    writeOwnerConflict()
    await act(async () => {
      await Promise.allSettled(timers.fireAll())
    })
    expect(result.current.activePortfolioId).toBe('me')
    expect(result.current.holdingsSyncConflict).toEqual({
      kind: 'concurrent',
      cloudVersion: 'V3',
      cloudFingerprint: 'OWNER-CONFLICT',
      detectedAt: 'fixture',
    })
  })

  it('#1387 W-T2c: a holdings timer from before the import never puts the owner conflict on screen', async () => {
    const { result, timers } = await holdingsSaveScheduled()
    await runImport(result, switchToB())
    lastFlashIsSuccess()
    expect(result.current.activePortfolioId).toBe('b-1')
    expect(result.current.holdingsSyncConflict).toBe(null)
    writeOwnerConflict()
    await act(async () => {
      await Promise.allSettled(timers.fireAll())
    })
    expect(result.current.holdingsSyncConflict).toBe(null)
  })

  it('#1387 W-T2c control: without an import the timer puts the stored conflict on screen', async () => {
    const { result, timers } = await holdingsSaveScheduled()
    writeOwnerConflict()
    await act(async () => {
      await Promise.allSettled(timers.fireAll())
    })
    expect(result.current.holdingsSyncConflict).toEqual({
      kind: 'concurrent',
      cloudVersion: 'V3',
      cloudFingerprint: 'OWNER-CONFLICT',
      detectedAt: 'fixture',
    })
  })
})

describe('#1387 K2 holdings helper: a request answered after the import commits nothing (W-H1)', () => {
  const H0 = [{ code: '2330', name: '台積電', qty: 1, cost: 500 }]
  const H1 = [{ code: '2330', name: '台積電', qty: 2, cost: 510 }]
  const CLOUD = [{ code: '2317', name: '鴻海', qty: 9, cost: 100 }]
  const IMPORTED = [{ code: '2454', name: '聯發科', qty: 3, cost: 900 }]
  const META_KEY = 'pf-me-holdings-sync-v1'
  const actions = () =>
    net.requests
      .filter((request) => request.url === '/api/brain' || request.url?.startsWith('/api/brain?'))
      .map((request) => request.action)

  // The timer fires before any import, so the first request goes out under a current epoch.
  async function holdingsRequestInFlight({ meta, holdAction, cloudHoldings }) {
    const response = deferred()
    net = createFetchRecorder((request) =>
      request.action === holdAction
        ? response.promise
        : jsonResponse({
            ok: true,
            version: 'V9',
            ...(cloudHoldings ? { holdings: cloudHoldings } : {}),
          })
    )
    vi.stubGlobal('fetch', net.fetchImpl)
    const timers = captureTimers(CLOUD_SAVE_DEBOUNCE)
    seedGlobals()
    setPlain('pf-me-holdings-v2', H0)
    if (meta) writeHoldingsSyncMeta('me', createCleanHoldingsSyncMeta('V0', H0))
    localStorage.setItem('pf-cloud-sync-at', '111')
    const { result } = await mount()
    await act(async () => {
      result.current.setHoldings(H1)
    })
    let fired = []
    await act(async () => {
      fired = timers.fireAll()
    })
    await vi.waitFor(() => expect(actions()).toContain(holdAction))
    return { result, response, fired }
  }
  const importToB = (result) =>
    runImport(result, backupFile({ ...globals('b-1'), ...B_NOTES, 'pf-me-holdings-v2': IMPORTED }))
  const importPartial = async (result) => {
    vi.stubGlobal('localStorage', faultyStorage({ set: (key) => key === 'pf-me-notes-v1' }))
    await runImport(
      result,
      backupFile({
        ...globals(),
        'pf-me-holdings-v2': IMPORTED,
        'pf-me-notes-v1': { customNotes: 'IMPORTED-NOTES' },
      })
    )
  }
  async function settle(response, body, fired, status = 200) {
    response.resolve(jsonResponse(body, status))
    await act(async () => {
      await Promise.allSettled(fired)
    })
  }

  it('#1527 F6 late response: a save answered after switching to B keeps the conflict on A only', async () => {
    const { result, response, fired } = await holdingsRequestInFlight({
      meta: true,
      holdAction: 'save-holdings',
      cloudHoldings: CLOUD,
    })
    await act(async () => {
      await result.current.rt.loadPortfolio('b-1')
    })
    expect(result.current.activePortfolioId).toBe('b-1')
    expect(result.current.holdingsSyncConflict).toBe(null)
    await settle(response, { error: 'version-conflict' }, fired, 409)
    expect(actions()).toEqual(['save-holdings', 'load-holdings'])
    expect(readHoldingsSyncMeta('me')).toMatchObject({
      dirty: true,
      conflict: { kind: 'concurrent', cloudVersion: 'V9' },
    })
    expect(result.current.holdingsSyncConflict).toBe(null)
    expect(localStorage.getItem('pf-cloud-sync-at')).toBe('111')
  })

  it.each(['saved', 'clean', 'conflict'])(
    '#1527 F6 enqueue-before-render: A %s response cannot project after B is queued',
    async (outcome) => {
      const { result, response, fired } = await holdingsRequestInFlight({
        meta: true,
        holdAction: 'save-holdings',
        cloudHoldings: outcome === 'clean' ? H1 : CLOUD,
      })
      await act(async () => {
        await result.current.rt.loadPortfolio('b-1')
        // The owner already switched, but React still exposes the old render in this batch.
        expect(result.current.owner.getSnapshot().activePortfolioId).toBe('b-1')
        expect(result.current.activePortfolioId).toBe('me')
        expect(result.current.cloudSyncStateRef.current.syncedAt).toBe(0)
        response.resolve(
          outcome === 'saved'
            ? jsonResponse({ ok: true, version: 'V1' })
            : jsonResponse({ error: 'version-conflict' }, 409)
        )
        await Promise.allSettled(fired)
        expect(result.current.cloudSyncStateRef.current.syncedAt).toBe(0)
        expect(localStorage.getItem('pf-cloud-sync-at')).toBe('111')
      })
      expect(result.current.activePortfolioId).toBe('b-1')
      expect(result.current.holdingsSyncConflict).toBe(null)
      expect(result.current.cloudSyncStateRef.current.syncedAt).toBe(0)
      expect(localStorage.getItem('pf-cloud-sync-at')).toBe('111')
      expect(readHoldingsSyncMeta('me')).toMatchObject(
        outcome === 'conflict'
          ? { dirty: true, conflict: { kind: 'concurrent', cloudVersion: 'V9' } }
          : { baseVersion: outcome === 'saved' ? 'V1' : 'V9', dirty: false, conflict: null }
      )
      expect(actions()).toEqual(
        outcome === 'saved' ? ['save-holdings'] : ['save-holdings', 'load-holdings']
      )
    }
  )

  it.each([
    ['W-H1a', 'partial (still paused)', importPartial, lastFlashIsPartial],
    ['W-H1b', 'successful', importToB, lastFlashIsSuccess],
  ])(
    '#1387 %s: a missing-meta load answered after a %s import leaves meta and sync time alone',
    async (_id, _label, runImportCase, flashCheck) => {
      const { result, response, fired } = await holdingsRequestInFlight({
        meta: false,
        holdAction: 'load-holdings',
      })
      await runImportCase(result)
      flashCheck()
      const metaBefore = localStorage.getItem(META_KEY)
      await settle(response, { holdings: CLOUD, version: null }, fired)
      expect(actions()).toEqual(['load-holdings'])
      expect(localStorage.getItem(META_KEY)).toBe(metaBefore)
      expect(localStorage.getItem('pf-cloud-sync-at')).toBe('111')
    }
  )

  it('#1387 W-H1a/b control: without an import the same load leads to the old save', async () => {
    const { response, fired } = await holdingsRequestInFlight({
      meta: false,
      holdAction: 'load-holdings',
    })
    await settle(response, { holdings: CLOUD, version: null }, fired)
    expect(actions()).toEqual(['load-holdings', 'save-holdings'])
    expect(net.requests[1].body.data).toEqual([{ code: '2330', name: '台積電', qty: 2, cost: 510 }])
    expect(localStorage.getItem('pf-cloud-sync-at')).not.toBe('111')
  })

  it('#1387 W-H1e: a metadata-only load answered after the import writes no clean meta', async () => {
    const { result, response, fired } = await holdingsRequestInFlight({
      meta: false,
      holdAction: 'load-holdings',
    })
    await importToB(result)
    lastFlashIsSuccess()
    const metaBefore = localStorage.getItem(META_KEY)
    await settle(response, { holdings: H1, version: 'V1' }, fired)
    expect(localStorage.getItem(META_KEY)).toBe(metaBefore)
    expect(localStorage.getItem('pf-cloud-sync-at')).toBe('111')
  })

  it('#1387 W-H1e control: without an import the metadata-only load marks the rows clean', async () => {
    const { response, fired } = await holdingsRequestInFlight({
      meta: false,
      holdAction: 'load-holdings',
    })
    await settle(response, { holdings: H1, version: 'V1' }, fired)
    const meta = JSON.parse(localStorage.getItem(META_KEY))
    expect([meta.baseVersion, meta.dirty, meta.conflict]).toEqual(['V1', false, null])
    expect(localStorage.getItem('pf-cloud-sync-at')).not.toBe('111')
  })

  it('#1387 W-H1f: a save answered V1 after the import never overwrites a newer V2 meta', async () => {
    const { result, response, fired } = await holdingsRequestInFlight({
      meta: true,
      holdAction: 'save-holdings',
    })
    await importToB(result)
    lastFlashIsSuccess()
    // A valid save after the import already moved the active meta to V2 (fixture B).
    writeHoldingsSyncMeta('me', createCleanHoldingsSyncMeta('V2', IMPORTED))
    const v2 = localStorage.getItem(META_KEY)
    await settle(response, { ok: true, version: 'V1' }, fired)
    expect(localStorage.getItem(META_KEY)).toBe(v2)
    expect(JSON.parse(localStorage.getItem(META_KEY)).baseVersion).toBe('V2')
    expect(localStorage.getItem('pf-cloud-sync-at')).toBe('111')
  })

  it('#1387 W-H1f control: without an import the answered save records V1', async () => {
    const { response, fired } = await holdingsRequestInFlight({
      meta: true,
      holdAction: 'save-holdings',
    })
    await settle(response, { ok: true, version: 'V1' }, fired)
    const meta = JSON.parse(localStorage.getItem(META_KEY))
    expect([meta.baseVersion, meta.dirty, meta.conflict]).toEqual(['V1', false, null])
  })

  // The helper's last gate and its meta commit share one turn, but its return reaches the timer
  // only through a microtask. A pause queued at that commit lands in the gap, so the timer's own
  // check after the await is what keeps the sync stamp. Controlled scheduling: this is the
  // contract's counterexample, not a reproduction of a UI path.
  function queueAtV1Commit(result, { pause }) {
    const seen = { commit: false, paused: false }
    const setItem = localStorage.setItem
    vi.spyOn(localStorage, 'setItem').mockImplementation((key, value) => {
      setItem.call(localStorage, key, value)
      if (key !== META_KEY || seen.commit || JSON.parse(value).baseVersion !== 'V1') return
      seen.commit = true
      queueMicrotask(() => {
        if (pause) result.current.pause.controller.pause()
        seen.paused = pause
      })
    })
    return seen
  }

  it('#1387 W-HC: a pause landing after the helper commit still keeps the timer from stamping', async () => {
    const { result, response, fired } = await holdingsRequestInFlight({
      meta: true,
      holdAction: 'save-holdings',
    })
    const seen = queueAtV1Commit(result, { pause: true })
    await settle(response, { ok: true, version: 'V1' }, fired)
    expect(seen).toEqual({ commit: true, paused: true })
    // The helper committed while its epoch was still current; only the caller's check is left.
    expect(JSON.parse(localStorage.getItem(META_KEY)).baseVersion).toBe('V1')
    expect(localStorage.getItem('pf-cloud-sync-at')).toBe('111')
  })

  it('#1387 W-HC control: the same commit hook without a pause stamps the sync time', async () => {
    const { result, response, fired } = await holdingsRequestInFlight({
      meta: true,
      holdAction: 'save-holdings',
    })
    const seen = queueAtV1Commit(result, { pause: false })
    await settle(response, { ok: true, version: 'V1' }, fired)
    expect(seen).toEqual({ commit: true, paused: false })
    expect(JSON.parse(localStorage.getItem(META_KEY)).baseVersion).toBe('V1')
    expect(localStorage.getItem('pf-cloud-sync-at')).not.toBe('111')
  })

  it('#1387 W-H1g: a 409 answered after the import sends no reconcile request', async () => {
    const { result, response, fired } = await holdingsRequestInFlight({
      meta: true,
      holdAction: 'save-holdings',
    })
    await importToB(result)
    lastFlashIsSuccess()
    await settle(response, { error: 'version' }, fired, 409)
    expect(actions()).toEqual(['save-holdings'])
  })

  it('#1387 W-H1g control: without an import the 409 reloads the cloud rows', async () => {
    const { response, fired } = await holdingsRequestInFlight({
      meta: true,
      holdAction: 'save-holdings',
    })
    await settle(response, { error: 'version' }, fired, 409)
    expect(actions()).toEqual(['save-holdings', 'load-holdings'])
  })

  it('F3 fix 1 #9: sends zero /api/portfolio-lists requests while backup import is paused', async () => {
    const { result } = await holdingsRequestInFlight({
      meta: true,
      holdAction: 'save-holdings',
    })
    const beforeListsCount = net.requests.filter(
      (request) => request.url === '/api/portfolio-lists'
    ).length
    act(() => {
      result.current.pause.controller.pause()
    })
    const syncResult = await syncMePortfolioListsOnce({
      fetchImpl: net.fetchImpl,
      getActivePortfolioId: () => 'me',
      isPaused: () => result.current.pause.controller.isPaused(),
    })
    expect(syncResult).toMatchObject({ ok: false, skipped: 'backup-import-paused' })
    const afterListsCount = net.requests.filter(
      (request) => request.url === '/api/portfolio-lists'
    ).length
    expect(afterListsCount - beforeListsCount).toBe(0)
  })
})
