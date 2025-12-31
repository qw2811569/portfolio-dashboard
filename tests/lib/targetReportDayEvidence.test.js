// @vitest-environment jsdom
// #1170 PR3c follow-up (PD-51): a date no source proves is a candidate, never a report day.
// Legacy shapes are copied from history, not invented:
//   9145892c2^ reportRefreshRuntime.buildAnalystTargetUpserts + usePortfolioDossierActions
//     .upsertTargetReport stored every automatic, manual and OCR target as { firm, target, date };
//   31e2afe41^ target-price-snapshot.buildTargetPriceSnapshot is the pre-cutover GET body.
import { afterEach, describe, expect, it, vi } from 'vitest'
import { buildOwnerTargetReport } from '../../src/lib/ownerTargetReport.js'
import {
  createTargetReportStore,
  findTargetConflicts,
  mergeTargetConflictLedger,
  projectTargetConflicts,
  provenTargetReportDay,
} from '../../src/lib/targetReportMerge.js'
import {
  projectHydratedDossierConflicts,
  projectStoredPortfolioTargetDates,
} from '../../src/lib/portfolioReadings.js'
import {
  loadPortfolioData,
  normalizeBackupStorage,
  sanitizePortfolioField,
} from '../../src/lib/portfolioUtils.js'
import { buildHoldingDossiers } from '../../src/lib/dossierUtils.js'
import { averageTargetFromEntry } from '../../src/lib/reportUtils.js'
import { readTargetEligibility } from '../../src/lib/targetEligibility.js'
import { resolveOperationalTarget } from '../../src/lib/targetConsensus.js'
import { buildAnalystTargetUpserts } from '../../src/lib/reportRefreshRuntime.js'
import { normalizeTradeParseResult } from '../../src/lib/tradeParseUtils.js'
import { readCompletionHistory } from '../../src/lib/holdingCompletion.js'
import { fetchCronTargets } from '../../src/lib/dataAdapters/cronTargetsAdapter.js'

const code = 'SYNTH'
const today = '2026-10-12'
const day = '2026-10-11'
const holding = { code, name: '合成資料', qty: 1, price: 100, asOf: today }
const FIRM = 'Example Research'
const DISPUTED = 'Disputed Research'

const owner = (target, patch = {}) =>
  buildOwnerTargetReport(
    {
      code,
      firm: FIRM,
      target,
      date: day,
      sourceUrl: `https://example.test/report-${target}`,
      ...patch,
    },
    { today }
  ).row
// The shapes the old writers stored; nothing on the row says who wrote it.
const oldAutomatic = { firm: FIRM, target: 120, date: '2026/10/11' }
const oldManual = { firm: FIRM, target: 130, date: '2026/10/11' }
const sourceMatched = (target, binding = {}) => ({
  code,
  firm: FIRM,
  target,
  date: day,
  sourceDocumentId: `doc-${target}`,
  provenance: {
    evidenceKind: 'original-source-matched',
    binding: { code, firm: FIRM, target, reportDate: day, source: `doc-${target}`, ...binding },
  },
})
// Between #1360 and #1808 the automatic writer kept the whole item, tags included.
const taggedAutomatic = {
  code,
  firm: FIRM,
  target: 120,
  date: day,
  publishedAt: day,
  source: FIRM,
  tags: ['rss-merged'],
  url: 'https://example.test/news',
  sourceUrl: 'https://example.test/news',
}
const ocr = (target, patch = {}) => ({
  code,
  firm: FIRM,
  target,
  date: day,
  source: 'OCR',
  provenance: { evidenceKind: 'unknown', ingestionChannel: 'ocr' },
  ...patch,
})

function readBack(entry, storedDossiers = null) {
  const storage = { 'pf-me-targets-v1': { [code]: entry } }
  if (storedDossiers) storage['pf-me-holding-dossiers-v1'] = storedDossiers
  const before = JSON.stringify(storage)
  const imported = normalizeBackupStorage({ version: 1, storage })
  const hydrated = sanitizePortfolioField('targets-v1', imported['pf-me-targets-v1'])
  expect(JSON.stringify(storage)).toBe(before)
  const store = createTargetReportStore(null, 'me')
  store.hydrate('me', hydrated)
  return { imported, store }
}
const dossierOf = (store) =>
  projectTargetConflicts(
    buildHoldingDossiers({ holdings: [holding], targets: store.getState() })[0],
    store.getState()[code]
  )
const contributions = (dossier) =>
  readTargetEligibility(dossier, { today }).contributions.map(({ value }) => value)
const distance = (dossier) => {
  const target = resolveOperationalTarget(holding, dossier, { today })
  return target ? { value: target.value, upside: target.consensus.upside } : null
}

afterEach(() => vi.unstubAllGlobals())

describe('gap 1: unmarked rows in old mixed backups', () => {
  const reports = () => [
    oldAutomatic,
    oldManual,
    owner(140),
    owner(150, { firm: DISPUTED }),
    owner(160, { firm: DISPUTED }),
  ]

  it('keeps the stored values, returns the owner 140 with its distance and isolates the real conflict', () => {
    const { imported, store } = readBack({ reports: reports() })
    expect(imported['pf-me-targets-v1'][code].reports).toEqual(reports())
    expect(store.getState()[code].reports).toEqual(reports())

    const dossier = dossierOf(store)
    expect(contributions(dossier)).toEqual([140])
    expect(distance(dossier)).toEqual({ value: 140, upside: 40 })
    expect(
      dossier.targetConflicts.map(({ firm, date, resolved }) => [firm, date, resolved])
    ).toEqual([['DisputedResearch', day, false]])
    expect(
      dossier.targets.filter((row) => row.conflict).map(({ firm, target }) => [firm, target])
    ).toEqual([
      [DISPUTED, 150],
      [DISPUTED, 160],
    ])
    // Both legacy rows stay visible, with the date the store has, as references only.
    expect(
      readTargetEligibility(dossier, { today })
        .rows.filter(({ value }) => value === 120 || value === 130)
        .map(({ value, date, dateStatus, eligible }) => [value, date, dateStatus, eligible])
    ).toEqual([
      [120, day, 'unknown', false],
      [130, day, 'unknown', false],
    ])
  })

  it.each([
    ['old automatic row', oldAutomatic],
    ['old manual row', oldManual],
    ['old row with a news link but no marker', { ...oldAutomatic, sourceUrl: 'https://a.test/n' }],
    [
      'date-only manual row',
      buildOwnerTargetReport({ code, firm: FIRM, target: 120, date: day }, { today }).row,
    ],
    ['row whose owner binding names another value', { ...owner(120), target: 121 }],
    ['OCR row: the prompt does not say whose day it read', ocr(120)],
  ])('registers the owner 140 next to one %s', (_label, legacy) => {
    const { store } = readBack({ reports: [legacy] })
    const result = store.commitBatch([owner(140)], {
      portfolioId: 'me',
      observedDossiersByCode: { [code]: dossierOf(store) },
    })
    expect(result).toMatchObject({ status: 'saved', committedCount: 1, conflicts: [] })
    expect(store.getState()[code].targetConflicts).toBeUndefined()
    expect(store.getState()[code].reports).toEqual([legacy, owner(140)])
    expect(contributions(dossierOf(store))).toEqual([140])
  })

  it('a refresh response that still carries a date cannot push the owner report out', () => {
    const { store } = readBack({ reports: [owner(140)] })
    const batch = buildAnalystTargetUpserts(code, [
      { firm: FIRM, target: 120, date: day, url: 'https://example.test/news' },
    ])
    expect(store.commitBatch(batch)).toMatchObject({ status: 'saved', conflicts: [] })
    expect(contributions(dossierOf(store))).toEqual([140])
  })

  describe('a dossier an older build saved with a record derived from those rows', () => {
    const derived = {
      key: JSON.stringify([code, 'ExampleResearch', day]),
      code,
      firm: 'ExampleResearch',
      date: day,
      resolved: false,
      observations: [oldAutomatic, owner(140)],
    }
    const disputed = {
      key: JSON.stringify([code, 'DisputedResearch', day]),
      code,
      firm: 'DisputedResearch',
      date: day,
      resolved: false,
      observations: [owner(150, { firm: DISPUTED }), owner(160, { firm: DISPUTED })],
    }
    const stored = () => [
      {
        code,
        name: '合成資料',
        targets: [oldAutomatic, owner(140), owner(150, { firm: DISPUTED })].map((row) => ({
          ...row,
          conflict: true,
        })),
        targetConflicts: [derived, disputed],
      },
    ]

    it.each([
      ['the ledger holds the proven dispute', [disputed]],
      ['the ledger lost it: the saved record of two proven values is kept', []],
    ])('drops only the record the bare row made when %s', (_label, targetConflicts) => {
      const input = stored()
      const [dossier] = projectHydratedDossierConflicts(input, {
        [code]: { reports: [oldAutomatic, owner(140)], targetConflicts },
      })
      expect(input).toEqual(stored())
      expect(dossier.targetConflicts).toEqual([disputed])
      expect(dossier.targets.map((row) => row.conflict === true)).toEqual([false, false, true])
      expect(contributions(dossier)).toEqual([140])
    })

    it('keeps the record when the targets ledger holds it: nothing proves either side', () => {
      const [dossier] = projectHydratedDossierConflicts(stored(), {
        [code]: { reports: [oldAutomatic, owner(140)], targetConflicts: [derived, disputed] },
      })
      expect(dossier).toEqual(stored()[0])
      expect(contributions(dossier)).toEqual([])
    })

    it.each([
      ['null', null],
      ['array', []],
      ['text', 'x'],
    ])('changes nothing without a readable targets store (%s)', (_label, targets) => {
      expect(projectHydratedDossierConflicts(stored(), targets)).toEqual(stored())
    })

    it.each([
      ['not a list', { a: 1 }, { a: 1 }],
      ['odd rows', [null, 'x', { code }], [null, 'x', { code }]],
    ])('passes dossiers through when they are %s', (_label, dossiers, expected) => {
      expect(projectHydratedDossierConflicts(dossiers, { [code]: {} })).toEqual(expected)
    })

    it.each([
      ['an empty store', {}],
      ['a seed-fallback store', { __seedFallback: true }],
      ['a store without this stock', { OTHER: { targetConflicts: [derived] } }],
      ['a ledger that is not a list', { [code]: { targetConflicts: { key: derived.key } } }],
    ])('on load, %s holds no copy of the derived record', (_label, targets) => {
      const [dossier] = projectHydratedDossierConflicts(stored(), targets)
      expect(dossier.targetConflicts).toEqual([disputed])
      expect(contributions(dossier)).toEqual([140])
    })

    it.each([
      ['two OCR rows', [ocr(150), ocr(170)]],
      ['one proven value twice and an OCR row', [owner(140), owner(140), ocr(170)]],
      ['two unmarked rows', [oldAutomatic, oldManual]],
      ['no observations', undefined],
      ['observations that are not rows', [null, 'x']],
    ])('drops a derived record of %s', (_label, observations) => {
      const [dossier] = projectHydratedDossierConflicts(
        [{ code, targets: [], targetConflicts: [{ ...derived, observations }] }],
        { [code]: {} }
      )
      expect(dossier.targetConflicts).toEqual([])
    })

    it('the projection derives a conflict again when the rows still prove one', () => {
      const entry = { reports: [owner(140), owner(150)] }
      const [dossier] = projectHydratedDossierConflicts(
        [{ code, name: '合成資料', targets: entry.reports, targetConflicts: [derived] }],
        { [code]: entry }
      )
      expect(dossier.targetConflicts).toEqual([])
      expect(contributions(dossier)).toEqual([])
      expect(projectTargetConflicts(dossier, entry).targetConflicts).toHaveLength(1)
    })

    it('the completion list does not contradict itself', async () => {
      const raw = new Map([
        ['pf-me-holding-dossiers-v1', JSON.stringify(stored())],
        ['pf-me-targets-v1', JSON.stringify({ [code]: { reports: [oldAutomatic, owner(140)] } })],
        ['pf-me-fundamentals-v1', '{}'],
      ])
      const read = () => readCompletionHistory('me', { getItem: (key) => raw.get(key) ?? null })
      const [dossier] = (await read()).holdingDossiers.value
      expect(readTargetEligibility(dossier, { today }).rows.map((row) => row.dateStatus)).toEqual([
        'unknown',
        'verified',
        'conflict',
      ])
      // An unreadable or seed-fallback targets store proves nothing about the saved records.
      for (const unproven of ['{', JSON.stringify({ __seedFallback: true })]) {
        raw.set('pf-me-targets-v1', unproven)
        const [kept] = (await read()).holdingDossiers.value
        expect(kept.targetConflicts).toEqual([derived, disputed])
      }
    })
  })

  it('a row whose record is not at hand keeps the mark it came with', () => {
    const marked = { ...owner(140), conflict: true }
    const other = {
      key: 'other',
      code,
      firm: 'Other',
      date: day,
      resolved: false,
      observations: [],
    }
    for (const entry of [{ reports: [marked] }, { reports: [marked], targetConflicts: [other] }])
      expect(projectTargetConflicts({ code, targets: [marked] }, entry).targets).toEqual([marked])
  })
})

describe('the rule keeps every date that carries its own evidence', () => {
  const ocrWriterRow = (target) =>
    normalizeTradeParseResult({
      trades: [],
      targetPriceUpdates: [{ code, firm: FIRM, target, date: day }],
    }).targetPriceUpdates[0]

  it.each([
    ['owner-attested', owner(120), day],
    ['slash owner day', owner(120, { date: '2026/10/11' }), day],
    ['OCR row with a document reference', ocr(120, { sourceUrl: 'https://a.test/scan' }), null],
    ['OCR writer output', ocrWriterRow(120), null],
    ['original source match', sourceMatched(120), day],
    ['source match bound to another day', sourceMatched(120, { reportDate: '2026-10-10' }), null],
    ['source match bound to another stock', sourceMatched(120, { code: 'OTHER' }), null],
    ['source match bound to another firm', sourceMatched(120, { firm: 'Another' }), null],
    ['source match bound to another value', sourceMatched(120, { target: 999 }), null],
    ['source match bound to another document', sourceMatched(120, { source: 'doc-x' }), null],
    [
      'source match with no binding',
      { ...sourceMatched(120), provenance: { evidenceKind: 'original-source-matched' } },
      null,
    ],
    [
      'source match with no source',
      { ...sourceMatched(120, { source: '' }), sourceDocumentId: '' },
      null,
    ],
    ['owner binding of another value', { ...owner(120), target: 121 }, null],
    ['owner binding of another stock', { ...owner(120), code: 'OTHER' }, null],
    ['tagged automatic row', taggedAutomatic, null],
    ['rss provenance', { ...taggedAutomatic, provenance: { ingestionChannel: 'rss' } }, null],
    ['old three-field row', oldAutomatic, null],
    ['null', null, null],
    ['date true', { ...owner(120), date: true }, null],
    ['date array', { ...owner(120), date: [day] }, null],
    ['date object', { ...owner(120), date: new Date(`${day}T00:00:00Z`) }, null],
    ['month only', { ...owner(120), date: '2026/10' }, null],
    ['impossible day', { ...owner(120), date: '2026-02-30' }, null],
    ['empty date', { ...owner(120), date: '' }, null],
  ])('%s', (_label, row, expected) => {
    expect(provenTargetReportDay(row, row?.code || code)).toBe(expected)
  })

  it.each([
    ['owner and owner', owner(140), owner(150)],
    ['owner and original source', owner(140), sourceMatched(150)],
  ])('still isolates %s reports of one day with different values', (_label, left, right) => {
    const { store } = readBack({ reports: [left, right] })
    const dossier = dossierOf(store)
    expect(dossier.targetConflicts).toHaveLength(1)
    expect(contributions(dossier)).toEqual([])
    const registering = createTargetReportStore({ [code]: { reports: [left] } })
    expect(registering.commitBatch([right])).toMatchObject({
      status: 'conflict',
      committedCount: 0,
    })
  })

  it('does not depend on the wall clock: a proven pair conflicts on a device whose clock is behind', () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(new Date('2026-01-02T04:00:00Z'))
    try {
      expect(findTargetConflicts([owner(140), owner(150)], code)).toHaveLength(1)
    } finally {
      vi.useRealTimers()
    }
  })

  it('a row that names its own stock needs no caller code (PD-59, X5)', () => {
    expect(findTargetConflicts([sourceMatched(140), sourceMatched(150)])).toHaveLength(1)
  })

  it('an unproven same-day row neither joins nor is rejected by a proven conflict', () => {
    const conflicts = findTargetConflicts([oldAutomatic, owner(140), owner(150)], code)
    expect(conflicts).toHaveLength(1)
    expect(conflicts[0].observations.map((row) => row.target)).toEqual([140, 150])

    const store = createTargetReportStore({ [code]: { reports: [owner(140)] } })
    expect(store.commitBatch([owner(150)]).status).toBe('conflict')
    const reference = buildOwnerTargetReport(
      { code, firm: FIRM, target: 145, date: day },
      { today }
    ).row
    expect(store.commitBatch([reference])).toMatchObject({ status: 'saved', committedCount: 1 })
    expect(store.getState()[code].targetConflicts[0].observations.map((r) => r.target)).toEqual([
      140, 150,
    ])
    // A batch holding both reports the reference as another report that was not written.
    const mixed = store.commitBatch([owner(155), { ...reference, target: 146 }])
    expect(mixed).toMatchObject({ status: 'conflict', committedCount: 0, deferredCount: 1 })
    expect(contributions(dossierOf(store))).toEqual([])
  })
})

describe('gap 2: an old conflict record', () => {
  // The record an older build wrote: it compared every dated row, so build it from dated rows.
  const record = (...observations) => ({
    key: JSON.stringify([code, 'ExampleResearch', day]),
    code,
    firm: 'ExampleResearch',
    date: day,
    resolved: false,
    observations,
  })
  const rssRecord = () => record(taggedAutomatic, owner(140))

  it('findTargetConflicts still writes exactly this record shape', () => {
    const [built] = findTargetConflicts([owner(130), owner(140)], code)
    expect(built).toEqual(record(owner(130), owner(140)))
  })

  it('stops quarantining when an automatic date made it, and keeps the record', () => {
    const { imported, store } = readBack({
      reports: [taggedAutomatic, owner(140)],
      targetConflicts: [rssRecord()],
    })
    const kept = { ...rssRecord(), resolved: true, resolvedReason: 'automatic-report-date' }
    expect(imported['pf-me-targets-v1'][code].targetConflicts).toEqual([kept])
    expect(store.getState()[code].targetConflicts).toEqual([kept])
    expect(store.getState()[code].reports[0]).toMatchObject({ date: null, rawReportDate: day })
    const dossier = dossierOf(store)
    expect(dossier.targetConflicts).toEqual([kept])
    expect(contributions(dossier)).toEqual([140])
    expect(distance(dossier)).toEqual({ value: 140, upside: 40 })
    expect(averageTargetFromEntry({ ...store.getState()[code], code })).toBe(140)
    // Reading the saved state again changes nothing.
    expect(sanitizePortfolioField('targets-v1', store.getState())).toEqual(store.getState())
  })

  it('lets the owner register the 140 that the old conflict rejected', () => {
    const { store } = readBack({ reports: [taggedAutomatic], targetConflicts: [rssRecord()] })
    expect(contributions(dossierOf(store))).toEqual([])
    const result = store.commitBatch([owner(140)], {
      portfolioId: 'me',
      observedDossiersByCode: { [code]: dossierOf(store) },
    })
    expect(result).toMatchObject({ status: 'saved', committedCount: 1, conflicts: [] })
    expect(store.getState()[code].targetConflicts).toHaveLength(1)
    expect(contributions(dossierOf(store))).toEqual([140])
  })

  it('still compares the rejected 140 with a different proven value for that day', () => {
    const { store } = readBack({ reports: [taggedAutomatic], targetConflicts: [rssRecord()] })
    expect(store.commitBatch([owner(150)])).toMatchObject({ status: 'conflict', committedCount: 0 })
    const [reopened] = store.getState()[code].targetConflicts
    expect(reopened.resolved).toBe(false)
    expect(reopened.observations.map((row) => row.target)).toEqual([120, 140, 150])
    // Another day is not the same-day question.
    const { store: other } = readBack({ reports: [], targetConflicts: [rssRecord()] })
    expect(other.commitBatch([owner(150, { date: '2026-10-10' })]).status).toBe('saved')
    expect(contributions(dossierOf(other))).toEqual([150])
  })

  it('clears the mark in a stored dossier without touching the firm that really conflicts', () => {
    const disputed = {
      ...record(owner(150, { firm: DISPUTED }), owner(160, { firm: DISPUTED })),
      key: JSON.stringify([code, 'DisputedResearch', day]),
      firm: 'DisputedResearch',
    }
    const stored = [
      {
        code,
        name: '合成資料',
        targets: [
          { ...taggedAutomatic, conflict: true },
          { ...owner(140), conflict: true },
          ...disputed.observations.map((row) => ({ ...row, conflict: true })),
        ],
        targetConflicts: [rssRecord(), disputed],
      },
    ]
    const before = JSON.stringify(stored)
    const [dossier] = projectStoredPortfolioTargetDates('holding-dossiers-v1', stored)
    expect(JSON.stringify(stored)).toBe(before)
    expect(dossier.targetConflicts.map(({ firm, resolved }) => [firm, resolved])).toEqual([
      ['ExampleResearch', true],
      ['DisputedResearch', false],
    ])
    expect(contributions(dossier)).toEqual([140])
    expect(dossier.targets.map((row) => [row.firm, row.conflict === true])).toEqual([
      [FIRM, false],
      [FIRM, false],
      [DISPUTED, true],
      [DISPUTED, true],
    ])
  })

  it.each([
    ['two proven reports', record(owner(140), owner(150))],
    ['an OCR report', record(ocr(120), owner(140))],
    [
      'an OCR report that names an automatic source',
      record(ocr(120, { source: 'rss' }), owner(140)),
    ],
    ['an unmarked row: neither side is provable', record(oldAutomatic, owner(140))],
    ['an automatic row beside two proven reports', record(taggedAutomatic, owner(140), owner(150))],
    ['an automatic row beside an unmarked row', record(taggedAutomatic, oldManual, owner(140))],
    [
      'an owner row that also carries an automatic tag',
      record(owner(140, { target: 150 }), { ...owner(140), tags: ['rss-merged'] }),
    ],
    [
      'an owner-form row that lost its evidence but names an automatic source',
      record(owner(150), {
        ...owner(140),
        source: 'rss',
        provenance: { ingestionChannel: 'owner-form' },
      }),
    ],
    [
      'a source-matched row that also carries an automatic tag',
      record({ ...sourceMatched(150), tags: ['gemini-merged'] }, owner(140)),
    ],
    ['no observations', record()],
    ['missing observations', { ...record(), observations: undefined }],
    ['observations that are not rows', { ...record(), observations: [null, 'rss', 120] }],
  ])('keeps quarantining %s', (_label, item) => {
    const { store } = readBack({ reports: [owner(140)], targetConflicts: [item] })
    expect(store.getState()[code].targetConflicts).toEqual([item])
    expect(contributions(dossierOf(store))).toEqual([])
    expect(distance(dossierOf(store))).toBeNull()
  })

  // Independent verification (PD-59): the owner already has the old record in localStorage, so no
  // backup import runs. W10/W10b are red when the browser read skips the stored projection (X10).
  describe('read by the browser from localStorage', () => {
    const load = async (suffix, value) => {
      const raw = new Map([[`pf-me-${suffix}`, JSON.stringify(value)]])
      vi.stubGlobal('localStorage', {
        getItem: (key) => raw.get(key) ?? null,
        setItem: (key, text) => raw.set(key, String(text)),
        removeItem: (key) => raw.delete(key),
      })
      return loadPortfolioData('me', suffix, null)
    }

    it('W10 lifts the old record of the targets store', async () => {
      const store = createTargetReportStore(null, 'me')
      store.hydrate(
        'me',
        await load('targets-v1', {
          [code]: { reports: [taggedAutomatic, owner(140)], targetConflicts: [rssRecord()] },
        })
      )
      expect(store.getState()[code].targetConflicts).toEqual([
        { ...rssRecord(), resolved: true, resolvedReason: 'automatic-report-date' },
      ])
      expect(contributions(dossierOf(store))).toEqual([140])
    })

    it('W10b lifts the old record and the marks of a stored dossier', async () => {
      const [dossier] = await load('holding-dossiers-v1', [
        {
          code,
          targets: [taggedAutomatic, owner(140)].map((row) => ({ ...row, conflict: true })),
          targetConflicts: [rssRecord()],
        },
      ])
      expect(contributions(dossier)).toEqual([140])
    })
  })

  it('W3 a stale lifted dossier copy does not release a reopened proven conflict (PD-59, X3)', () => {
    const { store } = readBack({
      reports: [taggedAutomatic, owner(140)],
      targetConflicts: [rssRecord()],
    })
    const stale = dossierOf(store)
    expect(store.commitBatch([owner(150)]).status).toBe('conflict')
    // The same screen saves another firm's report before its dossier was rebuilt.
    store.commitBatch([owner(90, { firm: 'Other Research' })], {
      portfolioId: 'me',
      observedDossiersByCode: { [code]: stale },
    })
    expect(store.getState()[code].targetConflicts[0].resolved).toBe(false)
    expect(contributions(dossierOf(store))).toEqual([90])
  })

  it('a record resolved for another reason is neither relabelled nor compared again (PD-59, X4/X11)', () => {
    const other = {
      ...record(taggedAutomatic, owner(140)),
      resolved: true,
      resolvedReason: 'owner-decision',
    }
    const { store } = readBack({ reports: [], targetConflicts: [other] })
    expect(store.getState()[code].targetConflicts).toEqual([other])
    expect(store.commitBatch([owner(150)]).status).toBe('saved')
  })

  it('keeps a live conflict with a tagged source-matched report through a save and reload', () => {
    const tagged = { ...sourceMatched(150), tags: ['gemini-merged'] }
    const store = createTargetReportStore({ [code]: { reports: [owner(140)] } }, 'me')
    expect(store.commitBatch([tagged]).status).toBe('conflict')
    const reloaded = sanitizePortfolioField('targets-v1', store.getState())
    expect(reloaded).toEqual(store.getState())
    expect(reloaded[code].targetConflicts[0].resolved).toBe(false)
    // The same test decides whose stored date becomes a candidate.
    const stored = { [code]: { reports: [tagged] } }
    expect(sanitizePortfolioField('targets-v1', stored)).toEqual(stored)
  })

  it('the completion list reads the same lifted record from storage', async () => {
    const stored = [
      {
        code,
        name: '合成資料',
        targets: [
          { ...taggedAutomatic, conflict: true },
          { ...owner(140), conflict: true },
        ],
        targetConflicts: [rssRecord()],
      },
    ]
    const entry = { reports: [taggedAutomatic, owner(140)], targetConflicts: [rssRecord()] }
    const raw = new Map([
      ['pf-me-holding-dossiers-v1', JSON.stringify(stored)],
      ['pf-me-targets-v1', JSON.stringify({ [code]: entry })],
      ['pf-me-fundamentals-v1', '{}'],
    ])
    const history = await readCompletionHistory('me', { getItem: (key) => raw.get(key) ?? null })
    const [dossier] = history.holdingDossiers.value
    expect(contributions(dossier)).toEqual([140])
    expect(dossier.targetConflicts).toEqual([
      { ...rssRecord(), resolved: true, resolvedReason: 'automatic-report-date' },
    ])
    expect(history.targets.value[code].targetConflicts[0].resolved).toBe(true)
    expect(history.fundamentals.value).toEqual({})
  })

  it('reopens under the same key when two proven reports disagree later', () => {
    const { store } = readBack({
      reports: [taggedAutomatic, owner(140)],
      targetConflicts: [rssRecord()],
    })
    expect(store.commitBatch([owner(150)])).toMatchObject({ status: 'conflict' })
    const [reopened] = store.getState()[code].targetConflicts
    expect(reopened.resolved).toBe(false)
    expect(reopened.resolvedReason).toBeUndefined()
    expect(reopened.observations.map((row) => row.target)).toEqual([120, 140, 150])
    expect(contributions(dossierOf(store))).toEqual([])
    const again = sanitizePortfolioField('targets-v1', store.getState())
    expect(again[code].targetConflicts[0].resolved).toBe(false)
  })

  it('merging an already lifted view keeps it lifted', () => {
    const lifted = { ...rssRecord(), resolved: true, resolvedReason: 'automatic-report-date' }
    expect(mergeTargetConflictLedger([lifted], [JSON.parse(JSON.stringify(lifted))])).toEqual([
      lifted,
    ])
  })
})

describe('gap 3: an old-format GET response cached before the cutover', () => {
  const oldBody = (reports) => ({
    code,
    name: '合成資料',
    type: '股票',
    collectedAt: '2026-10-11T22:00:00.000Z',
    fetchedAt: '2026-10-11T22:00:00.000Z',
    totalFound: 1,
    newCount: 1,
    targets: {
      reports,
      aggregate: null,
      coverageState: 'firm-reports',
      updatedAt: '2026-10-11T22:00:00.000Z',
      source: 'rss',
    },
    analystReports: {
      items: [{ firm: FIRM, target: 120, date: day, publishedAt: day }],
      fetchedAt: '2026-10-11T22:00:00.000Z',
    },
  })

  it.each([
    ['three-field', oldAutomatic],
    ['news-linked', { ...oldAutomatic, date: day, sourceUrl: 'https://example.test/news' }],
  ])('saves the owner 140 and adds no conflict after a %s response', async (_label, report) => {
    const fetchMock = vi.fn(
      async () =>
        new Response(JSON.stringify(oldBody([report])), {
          status: 200,
          headers: { 'content-type': 'application/json', 'cache-control': 'public, max-age=300' },
        })
    )
    vi.stubGlobal('fetch', fetchMock)
    const snapshot = await fetchCronTargets(code)
    expect(fetchMock).toHaveBeenCalledTimes(1)
    expect(snapshot.targets.reports).toEqual([report])

    const store = createTargetReportStore({}, 'me')
    const observed = projectTargetConflicts({ code, targets: snapshot.targets.reports })
    const result = store.commitBatch([owner(140)], {
      portfolioId: 'me',
      observedDossiersByCode: { [code]: observed },
    })
    expect(result).toMatchObject({ status: 'saved', committedCount: 1, conflicts: [] })
    expect(store.getState()[code].targetConflicts).toBeUndefined()
    const dossier = projectTargetConflicts(observed, store.getState()[code])
    expect(dossier.targetConflicts).toBeUndefined()
    expect(contributions(dossier)).toEqual([140])
    expect(distance(dossier)).toEqual({ value: 140, upside: 40 })
  })
})
