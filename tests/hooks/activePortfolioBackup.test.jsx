// #1387: active-portfolio backup must not replace a valid cipher with a placeholder, and an
// import must disclose, then write-before-remove, any device cipher it replaces. Every
// expected value below is a literal; nothing is derived from the owner, reader or download.
import { act, renderHook } from '@testing-library/react'
import { webcrypto } from 'node:crypto'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  readPortfolioFieldWithMigration,
  writeEncryptedPortfolioField,
  encryptLocalStorageValue,
} from '../../src/lib/localStorageCrypto.js'
import { strictJsonEqual } from '../../src/lib/backupImportPlan.js'
import { buildOwnerTargetReport } from '../../src/lib/ownerTargetReport.js'
import { computeTargetConsensus } from '../../src/lib/targetConsensus.js'
import { readTargetEligibility } from '../../src/lib/targetEligibility.js'
import { projectTargetConflicts } from '../../src/lib/targetReportMerge.js'
import { useBackupImportHarness, HARNESS_PORTFOLIOS } from '../support/backupImportHarness.js'
import { createReportStorage } from '../support/dailyReportStorage.mjs'
import { buildTargetPriceSnapshot } from '../../api/_lib/target-price-snapshot.js'

const setCrypto = (value) =>
  Object.defineProperty(globalThis, 'crypto', { value, configurable: true, writable: true })
const SUFFIXES = ['notes-v1', 'analysis-history-v1', 'daily-report-v1']
const ME_NOTES = { riskProfile: '積極', customNotes: 'ME-NOTES-CIPHER-MARKER' }
const ME_HIST = [{ id: 'h1', date: '2026/10/01', aiInsight: 'ME-HISTORY-CIPHER-MARKER' }]
const ME_DAILY = { id: 'd1', date: '2026/10/09', aiInsight: 'ME-DAILY-CIPHER-MARKER' }
const CIPHER_MARKERS = {
  'notes-v1': ME_NOTES,
  'analysis-history-v1': ME_HIST,
  'daily-report-v1': ME_DAILY,
}
const P2_PLACEHOLDERS = {
  'notes-v1': { riskProfile: '', preferences: '', customNotes: '' },
  'analysis-history-v1': [],
  'daily-report-v1': null,
}

let downloads
let flashes
beforeEach(() => {
  vi.stubGlobal('localStorage', createReportStorage())
  setCrypto(webcrypto)
  downloads = []
  flashes = []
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
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  vi.useRealTimers()
  setCrypto(webcrypto)
})

function seedGlobals(active = 'me', portfolios = HARNESS_PORTFOLIOS) {
  localStorage.setItem('pf-portfolios-v1', JSON.stringify(portfolios))
  localStorage.setItem('pf-active-portfolio-v1', JSON.stringify(active))
  localStorage.setItem('pf-view-mode-v1', JSON.stringify('portfolio'))
  localStorage.setItem('pf-schema-version', JSON.stringify(3))
}
const setPlain = (key, value) => localStorage.setItem(key, JSON.stringify(value))
async function seedCipher(pid, suffix, value, identity = pid) {
  const plainKey = `pf-${pid}-${suffix}`
  const envelope = await encryptLocalStorageValue(value, { userIdentity: identity, aad: plainKey })
  localStorage.setItem(`${plainKey}.encrypted`, JSON.stringify(envelope))
  return localStorage.getItem(`${plainKey}.encrypted`)
}
async function seedCipherOnly(pid) {
  for (const suffix of SUFFIXES) {
    await writeEncryptedPortfolioField({
      plainKey: `pf-${pid}-${suffix}`,
      userIdentity: pid,
      value: CIPHER_MARKERS[suffix],
      removePlaintext: true,
    })
  }
}
function storageDump() {
  const out = {}
  for (let i = 0; i < localStorage.length; i++) {
    const key = localStorage.key(i)
    out[key] = localStorage.getItem(key)
  }
  return out
}
function backupFile(storage, extra = {}) {
  return new File(
    [JSON.stringify({ version: 1, app: 'portfolio-dashboard', storage, ...extra })],
    'backup-1387.json',
    { type: 'application/json' }
  )
}
const incomingGlobals = (active = 'me') => ({
  'pf-portfolios-v1': HARNESS_PORTFOLIOS,
  'pf-active-portfolio-v1': active,
  'pf-view-mode-v1': 'portfolio',
  'pf-schema-version': 3,
})

async function mount(options = {}) {
  const harnessOptions = {
    flashSaved: (message) => flashes.push(message),
    ...options,
  }
  const hook = renderHook(() => useBackupImportHarness(harnessOptions))
  await act(async () => {
    await hook.result.current.rt.loadPortfolio(options.initialPid || 'me')
  })
  return hook
}
async function runExport(result) {
  const before = downloads.length
  await act(async () => {
    await result.current.backup.exportLocalBackup()
  })
  return downloads.length > before ? downloads.at(-1) : null
}
async function runImport(result, file) {
  await act(async () => {
    await result.current.backup.importLocalBackup({ target: { files: [file], value: 'x' } })
  })
}
async function decryptMe(suffix, pid = 'me') {
  return readPortfolioFieldWithMigration({ plainKey: `pf-${pid}-${suffix}`, userIdentity: pid })
}

it('exports and reimports an undated snapshot target and an existing owner-attested report', async () => {
  seedGlobals()
  const targetKey = 'pf-me-targets-v1'
  const snapshot = buildTargetPriceSnapshot({
    stock: { code: 'SYNTH' },
    analystPayload: {
      items: [
        {
          firm: 'Feed Firm',
          target: 120,
          publishedAt: '2026-10-11',
          url: 'https://example.test/news',
          tags: ['rss-merged'],
        },
      ],
    },
    now: new Date('2026-10-12T01:00:00Z'),
  })
  const { row: existingReport } = buildOwnerTargetReport(
    {
      code: 'SYNTH',
      firm: 'Dated Firm',
      target: 140,
      date: '2026-10-09',
      sourceUrl: 'https://example.test/report',
    },
    { today: '2026-10-12' }
  )
  const expected = {
    SYNTH: {
      reports: [
        {
          firm: 'Feed Firm',
          target: 120,
          date: null,
          sourceUrl: 'https://example.test/news',
          provenance: { evidenceKind: 'unknown', ingestionChannel: 'rss' },
        },
        {
          code: 'SYNTH',
          firm: 'Dated Firm',
          target: 140,
          date: '2026-10-09',
          sourceUrl: 'https://example.test/report',
          provenance: {
            evidenceKind: 'owner-attested',
            ingestionChannel: 'owner-form',
            attestedBy: 'owner',
            attestationId: '["SYNTH","Dated Firm",140,"2026-10-09","https://example.test/report"]',
            binding: {
              code: 'SYNTH',
              firm: 'Dated Firm',
              target: 140,
              reportDate: '2026-10-09',
              source: 'https://example.test/report',
            },
          },
        },
      ],
    },
  }
  setPlain(targetKey, { SYNTH: { reports: [...snapshot.targets.reports, existingReport] } })
  const source = await mount({ targetStore: true })
  expect(source.result.current.targetStore.getState()).toEqual(expected)
  const exported = await runExport(source.result)
  expect(exported.storage[targetKey]).toEqual(expected)
  source.unmount()

  setPlain(targetKey, {})
  const destination = await mount({ targetStore: true })
  const targetStore = destination.result.current.targetStore
  expect(targetStore.getState()).toEqual({})
  const hydrate = vi.spyOn(targetStore, 'hydrate')
  const legacyDate = '2026-10-11'
  const dossierKey = 'pf-me-holding-dossiers-v1'
  const [external, manual] = exported.storage[targetKey].SYNTH.reports
  const legacyReports = [{ ...external, date: legacyDate }, manual]
  const legacyStorage = {
    ...exported.storage,
    [targetKey]: { SYNTH: { reports: legacyReports } },
    [dossierKey]: [{ code: 'SYNTH', targets: legacyReports }],
  }
  const restored = {
    SYNTH: {
      reports: [
        { ...expected.SYNTH.reports[0], rawReportDate: legacyDate },
        expected.SYNTH.reports[1],
      ],
    },
  }
  await runImport(destination.result, backupFile(legacyStorage))
  expect(flashes.at(-1)).toMatch(/^✅ 已匯入 /)
  expect(JSON.parse(localStorage.getItem(targetKey))).toEqual(restored)
  expect(hydrate).toHaveBeenCalledWith('me', restored)
  expect(targetStore.getState()).toEqual(restored)
  const reexported = await runExport(destination.result)
  expect(reexported.storage[targetKey]).toEqual(restored)
  expect(reexported.storage[dossierKey]).toEqual([
    { code: 'SYNTH', targets: restored.SYNTH.reports },
  ])
})

it('imports an old mixed backup with its rows unchanged and returns the owner report (PD-51)', async () => {
  seedGlobals()
  const targetKey = 'pf-me-targets-v1'
  const ownerReport = (target, firm = 'Example Research') =>
    buildOwnerTargetReport(
      {
        code: 'SYNTH',
        firm,
        target,
        date: '2026-10-11',
        sourceUrl: `https://example.test/report-${target}`,
      },
      { today: '2026-10-12' }
    ).row
  // Before #1360 automatic, manual and OCR writers all stored these three fields.
  const oldAutomatic = { firm: 'Bare Research', target: 120, date: '2026/10/11' }
  const oldManual = { firm: 'Bare Research', target: 130, date: '2026/10/11' }
  const reports = [
    oldAutomatic,
    oldManual,
    ownerReport(140, 'Bare Research'),
    ownerReport(140),
    ownerReport(150, 'Disputed Research'),
    ownerReport(160, 'Disputed Research'),
  ]
  // Literal output of findTargetConflicts at 1bbd96eb0 for a tagged RSS 120 and the owner 140.
  const oldConflict = {
    key: '["SYNTH","ExampleResearch","2026-10-11"]',
    code: 'SYNTH',
    firm: 'ExampleResearch',
    date: '2026-10-11',
    resolved: false,
    observations: [
      {
        code: 'SYNTH',
        firm: 'Example Research',
        target: 120,
        date: '2026-10-11',
        publishedAt: '2026-10-11',
        source: 'Example Research',
        tags: ['rss-merged'],
        url: 'https://example.test/news',
        sourceUrl: 'https://example.test/news',
      },
      ownerReport(140),
    ],
  }
  const derivedConflict = (firm, observations) => ({
    key: JSON.stringify(['SYNTH', firm, '2026-10-11']),
    code: 'SYNTH',
    firm,
    date: '2026-10-11',
    resolved: false,
    observations,
  })
  const destination = await mount({ targetStore: true })
  const { targetStore } = destination.result.current
  await runImport(
    destination.result,
    backupFile({
      ...incomingGlobals(),
      [targetKey]: { SYNTH: { reports, targetConflicts: [oldConflict] } },
      // projectTargetConflicts at 1bbd96eb0 on these rows and this ledger: every row marked,
      // the ledger record plus one derived record per firm whose rows share a day.
      'pf-me-holding-dossiers-v1': [
        {
          code: 'SYNTH',
          name: '合成資料',
          targets: reports.map((row) => ({ ...row, conflict: true })),
          targetConflicts: [
            oldConflict,
            derivedConflict('BareResearch', reports.slice(0, 3)),
            derivedConflict('DisputedResearch', reports.slice(4)),
          ],
        },
      ],
    })
  )
  const [dossier] = destination.result.current.holdingDossiers
  expect(
    dossier.targetConflicts.map(({ firm, resolved, resolvedReason }) => [
      firm,
      resolved,
      resolvedReason,
    ])
  ).toEqual([
    ['ExampleResearch', true, 'automatic-report-date'],
    ['DisputedResearch', false, undefined],
  ])
  expect(dossier.targets).toEqual([
    ...reports.slice(0, 4),
    ...reports.slice(4).map((row) => ({ ...row, conflict: true })),
  ])
  expect(
    readTargetEligibility(dossier, { today: '2026-10-12' }).contributions.map((row) => [
      row.firm,
      row.value,
    ])
  ).toEqual([
    ['BareResearch', 140],
    ['ExampleResearch', 140],
  ])
  expect(flashes.at(-1)).toMatch(/^✅ 已匯入 /)
  const restored = {
    SYNTH: {
      reports,
      targetConflicts: [
        { ...oldConflict, resolved: true, resolvedReason: 'automatic-report-date' },
      ],
    },
  }
  expect(JSON.parse(localStorage.getItem(targetKey))).toEqual(restored)
  expect(targetStore.getState()).toEqual(restored)

  const projected = projectTargetConflicts(
    { code: 'SYNTH', targets: [] },
    targetStore.getState().SYNTH
  )
  expect(
    computeTargetConsensus({
      ...projected,
      today: '2026-10-12',
      currentPrice: 100,
      currentPriceAsOf: '2026-10-12',
    })
  ).toMatchObject({ avgTarget: 140, upside: 40, coverageCount: 2 })
  expect(
    projected.targetConflicts.filter((item) => !item.resolved).map((item) => item.firm)
  ).toEqual(['DisputedResearch'])
  expect((await runExport(destination.result)).storage[targetKey]).toEqual(restored)
})

describe('#1387 export: active readings authorize from the same owner record', () => {
  it('#1387 P2/E1/E6/E9: no crypto keeps the active cipher-only fields instead of screen placeholders', async () => {
    seedGlobals()
    await seedCipherOnly('me')
    const rawBefore = Object.fromEntries(
      SUFFIXES.map((s) => [s, localStorage.getItem(`pf-me-${s}.encrypted`)])
    )
    setCrypto({})
    const { result } = await mount()
    expect(result.current.owner.canPersist('me', 'portfolioNotes')).toBe(false)
    expect(result.current.owner.canPersist('me', 'analysisHistory')).toBe(false)
    expect(result.current.dailyReportWrite.source).toBe('projection')
    const payload = await runExport(result)
    for (const suffix of SUFFIXES) {
      expect(payload.storage, suffix).not.toHaveProperty(`pf-me-${suffix}`)
      expect(payload.storage[`pf-me-${suffix}.encrypted`], suffix).toEqual(
        JSON.parse(rawBefore[suffix])
      )
    }
    expect(storageDump()[`pf-me-notes-v1.encrypted`]).toBe(rawBefore['notes-v1'])
  })

  it('#1387 P4: export then re-import on the same device keeps the active cipher bytes (no crypto)', async () => {
    seedGlobals()
    await seedCipherOnly('me')
    const rawBefore = Object.fromEntries(
      SUFFIXES.map((s) => [s, localStorage.getItem(`pf-me-${s}.encrypted`)])
    )
    setCrypto({})
    const { result } = await mount()
    const payload = await runExport(result)
    await runImport(result, backupFile(payload.storage))
    expect(flashes.at(-1)).toMatch(/^✅ 已匯入 /)
    setCrypto(webcrypto)
    for (const suffix of SUFFIXES) {
      expect(localStorage.getItem(`pf-me-${suffix}.encrypted`), suffix).toBe(rawBefore[suffix])
      expect(localStorage.getItem(`pf-me-${suffix}`), suffix).toBeNull()
      expect(await decryptMe(suffix), suffix).toMatchObject({
        status: 'decrypted',
        value: CIPHER_MARKERS[suffix],
      })
    }
  })

  it('#1387 E9: archive and warnings of an unverifiable inactive cipher survive the export', async () => {
    seedGlobals()
    setPlain('pf-b-1-notes-v1', { customNotes: 'B-PLAIN-NOTES' })
    const bRaw = await seedCipher('b-1', 'notes-v1', { customNotes: 'B-CIPHER-NOTES' })
    setCrypto({})
    const { result } = await mount()
    const payload = await runExport(result)
    expect(payload.storage['pf-b-1-notes-v1']).toEqual({ customNotes: 'B-PLAIN-NOTES' })
    expect(payload.storage).not.toHaveProperty('pf-b-1-notes-v1.encrypted')
    expect(payload.unverifiedEncryptedSidecars).toHaveProperty(
      ['pf-b-1-notes-v1.encrypted', 'raw'],
      bRaw
    )
    expect(payload.warnings).toContainEqual(
      expect.objectContaining({ portfolioId: 'b-1', field: 'portfolioNotes' })
    )
  })

  it('#1387 E2: an edited projection whose latest attempt is loading still exports the local edit', async () => {
    seedGlobals()
    setPlain('pf-me-notes-v1', { customNotes: 'STORAGE-NOTES-C' })
    const { result } = await mount()
    const local = { customNotes: 'LOCAL-EDIT-NOTES-O' }
    act(() => {
      result.current.owner.edit('me', 'portfolioNotes', local)
      result.current.setPortfolioNotes(local)
    })
    act(() => {
      result.current.owner.begin('me', ['portfolioNotes'], { reason: 'read' })
    })
    expect(result.current.owner.getPortfolio('me').fields.portfolioNotes).toMatchObject({
      projectionKind: 'edited',
      latestAttempt: { status: 'loading' },
    })
    const payload = await runExport(result)
    expect(payload.storage['pf-me-notes-v1']).toEqual({ customNotes: 'LOCAL-EDIT-NOTES-O' })
  })

  it('#1387 E3: legal edited empties and a local null daily report replace the stored values', async () => {
    seedGlobals()
    setPlain('pf-me-notes-v1', { customNotes: 'STORAGE-NOTES-C' })
    setPlain('pf-me-analysis-history-v1', [{ id: 'c1', date: '2026/10/01', aiInsight: 'HIST-C' }])
    await seedCipher('me', 'daily-report-v1', {
      id: 'dc',
      date: '2026/10/09',
      aiInsight: 'DAILY-C',
    })
    const { result } = await mount()
    expect(result.current.dailyReport).toMatchObject({ id: 'dc', aiInsight: 'DAILY-C' })
    act(() => {
      result.current.owner.edit('me', 'portfolioNotes', {})
      result.current.setPortfolioNotes({})
      result.current.owner.edit('me', 'analysisHistory', [])
      result.current.setAnalysisHistory([])
      result.current.setLocalDailyReport(null)
    })
    expect(result.current.dailyReportWrite).toEqual({
      value: null,
      portfolioId: 'me',
      source: 'local',
    })
    const payload = await runExport(result)
    expect(payload.storage['pf-me-notes-v1']).toEqual({})
    expect(payload.storage['pf-me-analysis-history-v1']).toEqual([])
    expect(payload.storage).toHaveProperty('pf-me-daily-report-v1', null)
    expect(payload.storage).not.toHaveProperty('pf-me-daily-report-v1.encrypted')
  })

  it('#1387 E4: per-field matrix — six readings by owner grant, daily by entry, others overlay', async () => {
    seedGlobals()
    setPlain('pf-me-holdings-v2', { marker: 'HOLDINGS-C-INVALID' })
    setPlain('pf-me-log-v2', { marker: 'TRADELOG-C-INVALID' })
    setPlain('pf-me-news-events-v1', { marker: 'NEWS-C-INVALID' })
    setPlain('pf-me-research-history-v1', { marker: 'RESEARCH-C-INVALID' })
    setPlain('pf-me-watchlist-v1', [{ code: '1111', name: 'WATCH-C' }])
    const { result } = await mount()
    for (const field of ['holdings', 'tradeLog', 'newsEvents', 'researchHistory'])
      expect(result.current.owner.canPersist('me', field), field).toBe(false)
    act(() => {
      result.current.setHoldings([{ code: '2330', qty: 9, marker: 'SCREEN-HOLDINGS' }])
      result.current.setTradeLog([{ id: 'screen-trade' }])
      result.current.setNewsEvents([{ id: 'screen-news' }])
      result.current.setResearchHistory([{ timestamp: 1, marker: 'SCREEN-RESEARCH' }])
      result.current.setWatchlist([{ code: '2222', name: 'WATCH-O' }])
    })
    const payload = await runExport(result)
    expect(payload.storage['pf-me-holdings-v2']).toEqual({ marker: 'HOLDINGS-C-INVALID' })
    expect(payload.storage['pf-me-log-v2']).toEqual({ marker: 'TRADELOG-C-INVALID' })
    expect(payload.storage['pf-me-news-events-v1']).toEqual({ marker: 'NEWS-C-INVALID' })
    expect(payload.storage['pf-me-research-history-v1']).toEqual({ marker: 'RESEARCH-C-INVALID' })
    expect(payload.storage['pf-me-watchlist-v1']).toEqual([{ code: '2222', name: 'WATCH-O' }])
  })

  it('#1387 E4: confirmed and edited readings export the authorized values', async () => {
    seedGlobals()
    setPlain('pf-me-log-v2', [{ id: 'trade-c' }])
    setPlain('pf-me-news-events-v1', [{ id: 'news-c' }])
    setPlain('pf-me-research-history-v1', [{ timestamp: 2, marker: 'RESEARCH-C' }])
    setPlain('pf-me-notes-v1', { customNotes: 'NOTES-C' })
    setPlain('pf-me-analysis-history-v1', [{ id: 'hc', date: '2026/10/01', aiInsight: 'HIST-C' }])
    const { result } = await mount()
    act(() => {
      for (const [field, setter, value] of [
        ['tradeLog', 'setTradeLog', [{ id: 'trade-o' }]],
        ['newsEvents', 'setNewsEvents', [{ id: 'news-o' }]],
        ['researchHistory', 'setResearchHistory', [{ timestamp: 3, marker: 'RESEARCH-O' }]],
        ['portfolioNotes', 'setPortfolioNotes', { customNotes: 'NOTES-O' }],
        [
          'analysisHistory',
          'setAnalysisHistory',
          [{ id: 'ho', date: '2026/10/02', aiInsight: 'HIST-O' }],
        ],
      ]) {
        result.current.owner.edit('me', field, value)
        result.current[setter](value)
      }
    })
    const payload = await runExport(result)
    expect(payload.storage['pf-me-log-v2']).toEqual([{ id: 'trade-o' }])
    expect(payload.storage['pf-me-news-events-v1']).toEqual([{ id: 'news-o' }])
    expect(payload.storage['pf-me-research-history-v1']).toEqual([
      { timestamp: 3, marker: 'RESEARCH-O' },
    ])
    expect(payload.storage['pf-me-notes-v1']).toEqual({ customNotes: 'NOTES-O' })
    expect(payload.storage['pf-me-analysis-history-v1']).toEqual([
      { id: 'ho', date: '2026/10/02', aiInsight: 'HIST-O' },
    ])
  })

  it('#1387 E5: portfolio A local daily report never lands on the B key', async () => {
    seedGlobals()
    setPlain('pf-b-1-daily-report-v1', { id: 'b-daily', date: '2026/10/08', aiInsight: 'B-DAILY' })
    const { result } = await mount()
    act(() => {
      result.current.setLocalDailyReport({
        id: 'a-local',
        date: '2026/10/09',
        aiInsight: 'A-LOCAL',
      })
    })
    act(() => {
      result.current.setActivePortfolioId('b-1')
    })
    expect(result.current.dailyReportWrite).toMatchObject({ portfolioId: 'me', source: 'local' })
    const payload = await runExport(result)
    expect(payload.storage['pf-active-portfolio-v1']).toBe('b-1')
    expect(payload.storage['pf-b-1-daily-report-v1']).toEqual({
      id: 'b-daily',
      date: '2026/10/08',
      aiInsight: 'B-DAILY',
    })
  })

  it('#1387 E7: authorization is captured at click, before the collector await (failed → edited)', async () => {
    seedGlobals()
    setPlain('pf-b-1-notes-v1', { customNotes: 'B-PLAIN' })
    await seedCipher('b-1', 'notes-v1', { customNotes: 'B-CIPHER' })
    const meRaw = await seedCipher('me', 'notes-v1', { customNotes: 'ME-WRONG-PID' }, 'other-pid')
    const { result } = await mount()
    expect(result.current.owner.canPersist('me', 'portfolioNotes')).toBe(false)
    let release
    const gate = new Promise((resolve) => (release = resolve))
    const subtle = webcrypto.subtle
    setCrypto({
      getRandomValues: (array) => webcrypto.getRandomValues(array),
      subtle: new Proxy(subtle, {
        get(target, key) {
          if (key === 'decrypt')
            return async (...args) => {
              await gate
              return target.decrypt(...args)
            }
          const value = target[key]
          return typeof value === 'function' ? value.bind(target) : value
        },
      }),
    })
    let pending
    act(() => {
      pending = result.current.backup.exportLocalBackup()
    })
    act(() => {
      result.current.owner.edit('me', 'portfolioNotes', { customNotes: 'LATE-EDIT' })
      result.current.setPortfolioNotes({ customNotes: 'LATE-EDIT' })
    })
    release()
    await act(async () => {
      await pending
    })
    const payload = downloads.at(-1)
    expect(payload.storage).not.toHaveProperty('pf-me-notes-v1')
    expect(payload.storage['pf-me-notes-v1.encrypted']).toEqual(JSON.parse(meRaw))
  })

  it('#1387 E7: authorization is captured at click, before the collector await (edited → edited)', async () => {
    seedGlobals()
    setPlain('pf-b-1-notes-v1', { customNotes: 'B-PLAIN' })
    await seedCipher('b-1', 'notes-v1', { customNotes: 'B-CIPHER' })
    setPlain('pf-me-notes-v1', { customNotes: 'ME-STORAGE' })
    const { result } = await mount()
    act(() => {
      result.current.owner.edit('me', 'portfolioNotes', { customNotes: 'CLICK-EDIT' })
      result.current.setPortfolioNotes({ customNotes: 'CLICK-EDIT' })
    })
    let release
    const gate = new Promise((resolve) => (release = resolve))
    const subtle = webcrypto.subtle
    setCrypto({
      getRandomValues: (array) => webcrypto.getRandomValues(array),
      subtle: new Proxy(subtle, {
        get(target, key) {
          if (key === 'decrypt')
            return async (...args) => {
              await gate
              return target.decrypt(...args)
            }
          const value = target[key]
          return typeof value === 'function' ? value.bind(target) : value
        },
      }),
    })
    let pending
    act(() => {
      pending = result.current.backup.exportLocalBackup()
    })
    act(() => {
      result.current.owner.edit('me', 'portfolioNotes', { customNotes: 'LATE-EDIT' })
      result.current.setPortfolioNotes({ customNotes: 'LATE-EDIT' })
    })
    release()
    await act(async () => {
      await pending
    })
    expect(downloads.at(-1).storage['pf-me-notes-v1']).toEqual({ customNotes: 'CLICK-EDIT' })
  })

  it('#1387 E8a/Q1b: owner settled ahead of React exports the owner value, not the stale screen', async () => {
    seedGlobals()
    const { result } = await mount()
    const CLOUD = [{ id: 'cloud-1', date: '2026/10/03', aiInsight: 'CLOUD-HISTORY' }]
    act(() => {
      const token = result.current.owner.begin('me', ['analysisHistory'], { reason: 'cloud' })
      result.current.owner.acceptEvent(token, 'analysisHistory', CLOUD, 'cloud')
    })
    // The window: owner grants the CLOUD value while the committed screen still shows the old one.
    expect(result.current.owner.canPersist('me', 'analysisHistory')).toBe(true)
    expect(result.current.rt.livePortfolioSnapshot.analysisHistory).not.toEqual(CLOUD)
    const payload = await runExport(result)
    expect(payload.storage['pf-me-analysis-history-v1']).toEqual([
      { id: 'cloud-1', date: '2026/10/03', aiInsight: 'CLOUD-HISTORY' },
    ])
  })

  it('#1387 E8b/Q1c: owner active pid ahead of the screen still keys, grants and values by the screen pid', async () => {
    seedGlobals()
    await seedCipherOnly('me')
    const meRaw = localStorage.getItem('pf-me-notes-v1.encrypted')
    setPlain('pf-b-1-notes-v1', { customNotes: 'B-NOTES-CONFIRMED' })
    setCrypto({})
    const { result } = await mount()
    await act(async () => {
      await result.current.owner.load('b-1', { foreground: true })
    })
    expect(result.current.owner.getSnapshot().activePortfolioId).toBe('b-1')
    expect(result.current.activePortfolioId).toBe('me')
    const payload = await runExport(result)
    expect(payload.storage['pf-active-portfolio-v1']).toBe('me')
    expect(payload.storage).not.toHaveProperty('pf-me-notes-v1')
    expect(payload.storage['pf-me-notes-v1.encrypted']).toEqual(JSON.parse(meRaw))
  })

  it('#1387 E10/C3: export never creates an owner record for an unread pid', async () => {
    seedGlobals()
    const { result } = await mount()
    act(() => {
      result.current.setActivePortfolioId('ghost-pid')
    })
    const before = result.current.owner.getSnapshot().byPortfolio
    const shape = (byPortfolio) =>
      Object.fromEntries(
        Object.entries(byPortfolio).map(([pid, record]) => [
          pid,
          Object.fromEntries(
            Object.entries(record.fields).map(([field, value]) => [
              field,
              [value.projectionKind, value.dataVersion],
            ])
          ),
        ])
      )
    const shapeBefore = shape(before)
    await runExport(result)
    act(() => {
      result.current.owner.publish()
    })
    const after = result.current.owner.getSnapshot().byPortfolio
    expect(Object.keys(after)).toEqual(['me'])
    expect(shape(after)).toEqual(shapeBefore)
  })
})

describe('#1387 import: concrete review, drift abort and checked write-before-remove', () => {
  const p2File = () =>
    backupFile({
      ...incomingGlobals(),
      'pf-me-notes-v1': P2_PLACEHOLDERS['notes-v1'],
      'pf-me-analysis-history-v1': P2_PLACEHOLDERS['analysis-history-v1'],
      'pf-me-daily-report-v1': P2_PLACEHOLDERS['daily-report-v1'],
    })

  it.each(['secure', 'no-crypto'])(
    '#1387 I1/I2/I4/I3: old P2 placeholders over a %s device cipher are listed, cancel writes nothing',
    async (mode) => {
      seedGlobals()
      await seedCipherOnly('me')
      if (mode === 'no-crypto') setCrypto({})
      const requestConfirmation = vi.fn().mockResolvedValueOnce(true).mockResolvedValueOnce(false)
      const setCloudSync = vi.fn()
      const applied = []
      const { result } = await mount({
        requestConfirmation,
        setCloudSync,
        wrapApply: (apply) => (snapshot) => {
          applied.push(snapshot)
          return apply(snapshot)
        },
      })
      const before = storageDump()
      await runImport(result, p2File())
      const review = requestConfirmation.mock.calls[1][0]
      expect(review.confirmLabel).toBe('覆蓋這些欄位並匯入')
      expect(review.cancelLabel).toBe('取消，保留本機')
      expect(review.message).toContain('・我：筆記、分析歷史、日報')
      expect(review.message).toContain(
        '其中 「我／筆記」、「我／分析歷史」、「我／日報」 在備份檔裡是空的。'
      )
      expect(review.message).not.toContain('ME-NOTES-CIPHER-MARKER')
      expect(review.message).not.toContain('AES-GCM')
      expect(storageDump()).toEqual(before)
      expect(applied).toHaveLength(0)
      expect(setCloudSync).not.toHaveBeenCalled()
      expect(flashes.some((message) => message.includes('已匯入'))).toBe(false)
      expect(result.current.pause.paused).toBe(false)
    }
  )

  it('#1387 I3/R1: the same old file, explicitly confirmed, replaces the cipher only after readback', async () => {
    seedGlobals()
    await seedCipherOnly('me')
    const order = []
    const storage = localStorage
    vi.stubGlobal('localStorage', {
      getItem: (key) => storage.getItem(key),
      setItem: (key, value) => {
        order.push(['set', key])
        storage.setItem(key, value)
      },
      removeItem: (key) => {
        order.push(['remove', key])
        storage.removeItem(key)
      },
      key: (i) => storage.key(i),
      get length() {
        return storage.length
      },
      clear: () => storage.clear(),
    })
    const { result } = await mount()
    order.length = 0
    await runImport(result, p2File())
    expect(flashes.at(-1)).toMatch(/^✅ 已匯入 /)
    for (const suffix of SUFFIXES) {
      const key = `pf-me-${suffix}`
      expect(localStorage.getItem(`${key}.encrypted`), suffix).toBeNull()
      expect(JSON.parse(localStorage.getItem(key)), suffix).toEqual(P2_PLACEHOLDERS[suffix])
      const setAt = order.findIndex(([op, k]) => op === 'set' && k === key)
      const removeAt = order.findIndex(([op, k]) => op === 'remove' && k === `${key}.encrypted`)
      expect(setAt, suffix).toBeGreaterThanOrEqual(0)
      expect(removeAt, suffix).toBeGreaterThan(setAt)
    }
  })

  it('#1387 I5: a missing key leaves its pair untouched and archive-only data is not adopted', async () => {
    seedGlobals()
    await seedCipherOnly('me')
    const before = storageDump()
    const { result } = await mount()
    const archived = await encryptLocalStorageValue(
      { customNotes: 'ARCHIVE-ONLY' },
      { userIdentity: 'me', aad: 'pf-me-notes-v1' }
    )
    await runImport(
      result,
      backupFile(
        { ...incomingGlobals(), 'pf-me-log-v2': [{ id: 'imported-trade' }] },
        {
          unverifiedEncryptedSidecars: {
            'pf-me-notes-v1.encrypted': { raw: JSON.stringify(archived), reason: 'unsupported' },
          },
        }
      )
    )
    expect(flashes.at(-1)).toMatch(/^✅ 已匯入 /)
    for (const suffix of SUFFIXES) {
      expect(localStorage.getItem(`pf-me-${suffix}.encrypted`), suffix).toBe(
        before[`pf-me-${suffix}.encrypted`]
      )
      expect(localStorage.getItem(`pf-me-${suffix}`), suffix).toBeNull()
    }
  })

  it.each([
    ['pair', () => localStorage.setItem('pf-me-notes-v1.encrypted', '{"v":1,"tampered":true}')],
    ['global', () => localStorage.setItem('pf-view-mode-v1', JSON.stringify('overview'))],
    ['active', () => localStorage.setItem('pf-active-portfolio-v1', JSON.stringify('b-1'))],
  ])('#1387 I6: a %s change during review aborts before any write', async (_name, mutate) => {
    seedGlobals()
    await seedCipherOnly('me')
    let afterMutation
    const requestConfirmation = vi
      .fn()
      .mockResolvedValueOnce(true)
      .mockImplementationOnce(async () => {
        mutate()
        afterMutation = storageDump()
        return true
      })
    const { result } = await mount({ requestConfirmation })
    await runImport(result, p2File())
    expect(storageDump()).toEqual(afterMutation)
    expect(flashes.at(-1)).toBe('❌ 確認期間本機資料有變動或尚在編輯，本次尚未匯入；請稍後重新匯入')
    expect(result.current.pause.paused).toBe(false)
  })

  it('#1387 I6: an owner scope change during review aborts before any write', async () => {
    seedGlobals()
    setPlain('pf-b-1-notes-v1', { customNotes: 'B' })
    let result
    const requestConfirmation = vi
      .fn()
      .mockResolvedValueOnce(true)
      .mockImplementationOnce(async () => {
        await result.current.owner.load('b-1', { foreground: true })
        return true
      })
    ;({ result } = await mount({ requestConfirmation }))
    const before = storageDump()
    await runImport(
      result,
      backupFile({ ...incomingGlobals(), 'pf-me-notes-v1': { customNotes: 'IMPORTED' } })
    )
    expect(storageDump()).toEqual(before)
    expect(flashes.at(-1)).toContain('本次尚未匯入')
  })

  function faultyStorage(fault) {
    const storage = localStorage
    return {
      getItem: (key) => storage.getItem(key),
      setItem: (key, value) => {
        if (fault.set?.(key)) throw new Error('QuotaExceededError (fixture)')
        storage.setItem(key, fault.corrupt?.(key) ? `${value} ` : value)
      },
      removeItem: (key) => {
        if (fault.remove?.(key)) throw new Error('remove failed (fixture)')
        storage.removeItem(key)
      },
      key: (i) => storage.key(i),
      get length() {
        return storage.length
      },
      clear: () => storage.clear(),
    }
  }

  it.each([
    ['setItem throws', { set: () => true }],
    ['readback mismatch', { corrupt: (key) => key === 'pf-me-notes-v1' }],
    ['removeItem throws', { remove: (key) => key === 'pf-me-notes-v1.encrypted' }],
  ])(
    '#1387 I7 (storage fixture): %s keeps the original cipher and reports failure',
    async (_n, fault) => {
      seedGlobals()
      await seedCipherOnly('me')
      const notesRaw = localStorage.getItem('pf-me-notes-v1.encrypted')
      const setCloudSync = vi.fn()
      const applied = []
      const { result } = await mount({
        setCloudSync,
        wrapApply: (apply) => (snapshot) => {
          applied.push(snapshot)
          return apply(snapshot)
        },
      })
      vi.stubGlobal('localStorage', faultyStorage(fault))
      await runImport(
        result,
        backupFile({ ...incomingGlobals(), 'pf-me-notes-v1': { customNotes: 'IMPORTED' } })
      )
      expect(localStorage.getItem('pf-me-notes-v1.encrypted')).toBe(notesRaw)
      expect(flashes.at(-1)).toBe('❌ 可能部分匯入，畫面還沒套用；請重新整理後再操作')
      expect(flashes.some((message) => message.includes('已匯入'))).toBe(false)
      expect(applied).toHaveLength(0)
      expect(setCloudSync).not.toHaveBeenCalled()
      expect(result.current.pause.paused).toBe(true)
    }
  )

  it('#1387 I8 (storage fixture): incoming cipher keeps the device plain when its write fails', async () => {
    seedGlobals()
    setPlain('pf-me-notes-v1', { customNotes: 'DEVICE-PLAIN' })
    const plainRaw = localStorage.getItem('pf-me-notes-v1')
    const envelope = await encryptLocalStorageValue(
      { customNotes: 'INCOMING-CIPHER' },
      { userIdentity: 'me', aad: 'pf-me-notes-v1' }
    )
    const { result } = await mount()
    vi.stubGlobal(
      'localStorage',
      faultyStorage({ set: (key) => key === 'pf-me-notes-v1.encrypted' })
    )
    await runImport(
      result,
      backupFile({ ...incomingGlobals(), 'pf-me-notes-v1.encrypted': envelope })
    )
    expect(localStorage.getItem('pf-me-notes-v1')).toBe(plainRaw)
    expect(flashes.at(-1)).toBe('❌ 可能部分匯入，畫面還沒套用；請重新整理後再操作')
  })
})

describe('#1387 A: import rehydrates through the owner reader, under the import pause', () => {
  const PRE_NOTES = { riskProfile: '', preferences: '', customNotes: 'PRE-IMPORT-NOTES' }
  const PRE_HIST = [{ id: 'old-1', date: '2026/10/01', aiInsight: 'PRE-IMPORT-HISTORY' }]
  const NEW_NOTES = { riskProfile: '', preferences: '', customNotes: 'IMPORTED-NOTES' }
  const NEW_HIST = [{ id: 'new-1', date: '2026/10/02', aiInsight: 'IMPORTED-HISTORY' }]
  const importFile = () =>
    backupFile({
      ...incomingGlobals(),
      'pf-me-notes-v1': NEW_NOTES,
      'pf-me-analysis-history-v1': NEW_HIST,
    })
  function seedPre() {
    seedGlobals()
    setPlain('pf-me-notes-v1', PRE_NOTES)
    setPlain('pf-me-analysis-history-v1', PRE_HIST)
  }

  it.each(['secure', 'no-crypto'])(
    '#1387 A1 (%s): import then export without reload downloads the imported values',
    async (mode) => {
      seedPre()
      if (mode === 'no-crypto') setCrypto({})
      const { result } = await mount()
      expect(result.current.owner.getPortfolio('me').legacy.portfolioNotes.customNotes).toBe(
        'PRE-IMPORT-NOTES'
      )
      await runImport(result, importFile())
      expect(flashes.at(-1)).toMatch(/^✅ 已匯入 /)
      expect(JSON.parse(localStorage.getItem('pf-me-notes-v1'))).toEqual({
        riskProfile: '',
        preferences: '',
        customNotes: 'IMPORTED-NOTES',
      })
      const owner = result.current.owner.getPortfolio('me')
      expect(owner.fields.portfolioNotes.projectionKind).toBe('confirmed')
      expect(owner.legacy.portfolioNotes.customNotes).toBe('IMPORTED-NOTES')
      expect(owner.legacy.analysisHistory[0].aiInsight).toBe('IMPORTED-HISTORY')
      expect(result.current.portfolioNotes.customNotes).toBe('IMPORTED-NOTES')
      expect(result.current.analysisHistory.map((row) => row.aiInsight)).toEqual([
        'IMPORTED-HISTORY',
      ])
      expect(result.current.pause.paused).toBe(false)
      const payload = await runExport(result)
      expect(payload.storage['pf-me-notes-v1']).toEqual({
        riskProfile: '',
        preferences: '',
        customNotes: 'IMPORTED-NOTES',
      })
      expect(payload.storage['pf-me-analysis-history-v1']).toEqual([
        { id: 'new-1', date: '2026/10/02', aiInsight: 'IMPORTED-HISTORY' },
      ])
    }
  )

  it('#1387 A2: a pending edit reservation found before the first write aborts with nothing written', async () => {
    seedPre()
    let reservation
    let result
    const requestConfirmation = vi
      .fn()
      .mockResolvedValueOnce(true)
      .mockImplementationOnce(async () => {
        reservation = result.current.owner.reserveEdit('me', 'portfolioNotes')
        result.current.pendingEditsRef.current.set('me:portfolioNotes', {
          token: reservation,
          computed: false,
        })
        return true
      })
    ;({ result } = await mount({ requestConfirmation }))
    const before = storageDump()
    await runImport(result, importFile())
    expect(storageDump()).toEqual(before)
    expect(flashes.at(-1)).toContain('本次尚未匯入')
    expect(result.current.pause.paused).toBe(false)
    // The unfinished edit is preserved, not cleared by the abort.
    expect(result.current.owner.finishEdit(reservation, { customNotes: 'USER-EDIT' })).toBe(true)
  })

  it('#1387 A3: a completed edited projection is overwritten by the explicit import', async () => {
    seedPre()
    const { result } = await mount()
    act(() => {
      result.current.owner.edit('me', 'portfolioNotes', { customNotes: 'UNSAVED-EDIT' })
      result.current.setPortfolioNotes({ customNotes: 'UNSAVED-EDIT' })
    })
    await runImport(result, importFile())
    expect(flashes.at(-1)).toMatch(/^✅ 已匯入 /)
    expect(result.current.owner.getPortfolio('me').fields.portfolioNotes.projectionKind).toBe(
      'confirmed'
    )
    expect(result.current.portfolioNotes.customNotes).toBe('IMPORTED-NOTES')
  })

  const postWriteFailures = [
    ['reader returns null', { wrapReader: () => async () => null }],
    [
      'reader throws',
      {
        wrapReader: () => async () => {
          throw new Error('reader failed (fixture)')
        },
      },
    ],
    [
      'token invalidated between read and apply',
      {
        wrapReader: (read, owner) => async (pid) => {
          const snapshot = await read(pid)
          owner.edit(pid, 'tradeLog', [{ id: 'racing-edit' }])
          return snapshot
        },
      },
    ],
    [
      'reader blocked by an edit that arrived after the writes',
      {
        wrapReader: (read, owner) => async (pid) => {
          owner.reserveEdit(pid, 'portfolioNotes')
          return read(pid)
        },
      },
    ],
    ['apply rejects', { wrapApply: () => () => false }],
  ]
  for (const mode of ['secure', 'no-crypto']) {
    it.each(postWriteFailures)(
      `#1387 A4 (${mode}): %s keeps the pause, no fallback, no success, no cloud`,
      async (_name, wrap) => {
        seedPre()
        if (mode === 'no-crypto') setCrypto({})
        const setCloudSync = vi.fn()
        const { result } = await mount({ setCloudSync, ...wrap })
        const cloudBefore = { ...result.current.cloudSyncStateRef.current }
        await runImport(result, importFile())
        expect(flashes.at(-1)).toBe('⚠️ 備份資料已寫入，但畫面還沒套用；請重新整理後再操作')
        expect(flashes.some((message) => message.includes('已匯入'))).toBe(false)
        expect(JSON.parse(localStorage.getItem('pf-me-notes-v1')).customNotes).toBe(
          'IMPORTED-NOTES'
        )
        expect(result.current.portfolioNotes.customNotes).toBe('PRE-IMPORT-NOTES')
        expect(setCloudSync).not.toHaveBeenCalled()
        expect(result.current.cloudSyncStateRef.current).toEqual(cloudBefore)
        expect(result.current.pause.paused).toBe(true)
        expect(result.current.pause.controller.isPaused()).toBe(true)
        // Export refuses instead of downloading the pre-import screen.
        expect(await runExport(result)).toBeNull()
        expect(flashes.at(-1)).toBe('⚠️ 上一次匯入的畫面還沒套用；請重新整理後再備份或匯入')
        await runImport(result, importFile())
        expect(flashes.at(-1)).toBe('⚠️ 上一次匯入的畫面還沒套用；請重新整理後再備份或匯入')
      }
    )
  }
})

describe('#1387 X: strict-equality exemption from the overwrite review', () => {
  const SAME = { riskProfile: '', preferences: '', customNotes: 'SAME-CONTENT' }
  async function reviewFor(incoming, seed, options = {}) {
    seedGlobals()
    await seed()
    if (options.noCrypto) setCrypto({})
    const requestConfirmation = vi
      .fn()
      .mockResolvedValueOnce(true)
      .mockImplementationOnce(options.duringReview || (async () => true))
    const { result } = await mount({ requestConfirmation })
    await runImport(result, backupFile({ ...incomingGlobals(), ...incoming }))
    return { review: requestConfirmation.mock.calls[1]?.[0], result }
  }

  it('#1387 X1: a secure cipher equal to the incoming value raises no overwrite review', async () => {
    const { review } = await reviewFor({ 'pf-me-notes-v1': SAME }, () =>
      seedCipher('me', 'notes-v1', SAME)
    )
    expect(review.confirmLabel).toBe('確認匯入')
    expect(review.message).not.toContain('加密副本')
    expect(flashes.at(-1)).toMatch(/^✅ 已匯入 /)
    expect(localStorage.getItem('pf-me-notes-v1.encrypted')).toBeNull()
    expect(JSON.parse(localStorage.getItem('pf-me-notes-v1'))).toEqual(SAME)
  })

  it('#1387 X1: legal empties that are truly equal are exempt too', async () => {
    const { review } = await reviewFor(
      { 'pf-me-analysis-history-v1': [], 'pf-me-daily-report-v1': null },
      async () => {
        await seedCipher('me', 'analysis-history-v1', [])
        await seedCipher('me', 'daily-report-v1', null)
      }
    )
    expect(review.confirmLabel).toBe('確認匯入')
  })

  it.each([
    ['decrypt-failed (other pid)', () => seedCipher('me', 'notes-v1', SAME, 'b-1'), {}],
    ['no crypto', () => seedCipher('me', 'notes-v1', SAME), { noCrypto: true }],
    [
      'plaintext fallback beside a corrupt cipher',
      async () => {
        setPlain('pf-me-notes-v1', SAME)
        localStorage.setItem('pf-me-notes-v1.encrypted', '{broken')
      },
      {},
    ],
    [
      'empty raw',
      async () => {
        setPlain('pf-me-notes-v1', SAME)
        localStorage.setItem('pf-me-notes-v1.encrypted', '')
      },
      {},
    ],
    [
      'AAD of another key',
      async () => {
        const envelope = await encryptLocalStorageValue(SAME, {
          userIdentity: 'me',
          aad: 'pf-b-1-notes-v1',
        })
        localStorage.setItem('pf-me-notes-v1.encrypted', JSON.stringify(envelope))
      },
      {},
    ],
  ])('#1387 X2: %s keeps the overwrite review', async (_name, seed, options) => {
    const { review } = await reviewFor({ 'pf-me-notes-v1': SAME }, seed, options)
    expect(review.confirmLabel).toBe('覆蓋這些欄位並匯入')
    expect(review.message).toContain('・我：筆記')
  })

  it.each([
    ['an extra key', { ...SAME, extra: 'x' }, SAME],
    [
      'a type change',
      [{ id: 'h1', date: '2026/10/01', score: '1' }],
      [{ id: 'h1', date: '2026/10/01', score: 1 }],
    ],
    [
      'array order',
      [
        { id: 'h1', date: '2026/10/01' },
        { id: 'h2', date: '2026/10/02' },
      ],
      [
        { id: 'h2', date: '2026/10/02' },
        { id: 'h1', date: '2026/10/01' },
      ],
    ],
    [
      'rows equal only after history normalization',
      [
        { id: 'h1', date: '2026/10/01', aiInsight: 'A' },
        { id: 'h1', date: '2026/10/01', aiInsight: 'A' },
      ],
      [{ id: 'h1', date: '2026/10/01', aiInsight: 'A' }],
    ],
  ])('#1387 X2: %s is not equal', async (_name, device, incoming) => {
    const isNotes = !Array.isArray(device)
    const suffix = isNotes ? 'notes-v1' : 'analysis-history-v1'
    const { review } = await reviewFor({ [`pf-me-${suffix}`]: incoming }, () =>
      seedCipher('me', suffix, device)
    )
    expect(review.confirmLabel).toBe('覆蓋這些欄位並匯入')
    expect(review.message).toContain(isNotes ? '・我：筆記' : '・我：分析歷史')
  })

  it('#1387 X2: mixed equal and unknown lists only the unknown field', async () => {
    const { review } = await reviewFor(
      { 'pf-me-notes-v1': SAME, 'pf-me-analysis-history-v1': [{ id: 'x' }] },
      async () => {
        await seedCipher('me', 'notes-v1', SAME)
        await seedCipher('me', 'analysis-history-v1', [{ id: 'y' }])
      }
    )
    expect(review.confirmLabel).toBe('覆蓋這些欄位並匯入')
    expect(review.message).toContain('・我：分析歷史')
    expect(review.message).not.toContain('筆記')
  })

  it('#1387 X2: an exempted cipher that changes during review voids the proof and aborts', async () => {
    let tampered
    await reviewFor({ 'pf-me-notes-v1': SAME }, () => seedCipher('me', 'notes-v1', SAME), {
      duringReview: async () => {
        tampered = await seedCipher('me', 'notes-v1', { customNotes: 'CHANGED' })
        return true
      },
    })
    expect(flashes.at(-1)).toContain('本次尚未匯入')
    expect(localStorage.getItem('pf-me-notes-v1.encrypted')).toBe(tampered)
    expect(localStorage.getItem('pf-me-notes-v1')).toBeNull()
  })

  it('#1387 X: strictJsonEqual keeps every JSON difference and rejects non-JSON values', () => {
    expect(strictJsonEqual({ a: [1, { b: null }] }, { a: [1, { b: null }] })).toBe(true)
    expect(strictJsonEqual({ a: 1, b: 2 }, { b: 2, a: 1 })).toBe(true)
    expect(strictJsonEqual({ a: 1 }, { a: 1, b: undefined })).toBe(false)
    expect(strictJsonEqual([1, 2], [2, 1])).toBe(false)
    expect(strictJsonEqual(null, {})).toBe(false)
    expect(strictJsonEqual(0, -0)).toBe(false)
    expect(strictJsonEqual(NaN, NaN)).toBe(false)
    expect(strictJsonEqual(new Date(0), new Date(0))).toBe(false)
    // eslint-disable-next-line no-sparse-arrays
    expect(strictJsonEqual([1, , 3], [1, undefined, 3])).toBe(false)
  })
})
