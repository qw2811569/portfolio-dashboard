// @vitest-environment jsdom
import { describe, it, expect } from 'vitest'
import {
  createTargetReportStore,
  reduceTargetReportBatch,
  dedupeTargetObservations,
  projectTargetConflicts,
  targetTransactionMessage,
} from '../../src/lib/targetReportMerge.js'
import { computeTargetConsensus } from '../../src/lib/targetConsensus.js'
import { qualifyTargetReport } from '../../src/lib/targetEligibility.js'
// Only a row that proves its own report day can conflict, so fixtures carry the owner binding.
function row(patch = {}) {
  const report = {
    code: 'SYNTH',
    firm: 'Firm A',
    target: 120,
    date: '2026-10-09',
    sourceUrl: 'https://example.test/report',
    ...patch,
  }
  return {
    ...report,
    provenance: {
      evidenceKind: 'owner-attested',
      ingestionChannel: 'owner-form',
      attestedBy: 'owner',
      attestationId: 'fixture-owner',
      binding: {
        code: report.code,
        firm: report.firm,
        target: report.target,
        reportDate: report.date,
        source: report.sourceUrl,
      },
    },
  }
}
const attested = row
describe('target merge three independent keys', () => {
  it('exact identity includes stock, firm, strict day, value and full source identity', () => {
    const store = createTargetReportStore({})
    expect(store.commitBatch([row()]).status).toBe('saved')
    expect(store.commitBatch([row({ collectedAt: 'later' })]).status).toBe('unchanged')
    expect(
      store.commitBatch([
        row({ sourceUrl: 'https://example.test/another' }),
        row({ code: 'OTHER' }),
        row({ firm: 'Firm B' }),
      ]).committedCount
    ).toBe(3)
    expect(store.getState().SYNTH.reports).toHaveLength(3)
    expect(store.getState().OTHER.reports).toHaveLength(1)
  })
  it('null dates dedupe only with complete observation identity, never firm+null', () => {
    const a = row({ date: null, documentHash: 'doc-bytes', observationId: 'one' })
    const b = row({ date: null, documentHash: 'doc-bytes', observationId: 'two' })
    expect(dedupeTargetObservations([a, a, b])).toHaveLength(2)
    const anonymousObservation = row({ date: null, sourceUrl: null })
    expect(dedupeTargetObservations([anonymousObservation, anonymousObservation])).toHaveLength(2)
    const pageOnly = row({ date: null })
    expect(dedupeTargetObservations([pageOnly, pageOnly])).toHaveLength(2)
    const store = createTargetReportStore({})
    store.commitBatch([a, b, row({ date: null, target: 130, documentHash: 'different' })])
    expect(store.getState().SYNTH.reports).toHaveLength(3)
    expect(store.getState().SYNTH.reports.every((report) => report.date === null)).toBe(true)
  })
  it('a document hash proves identity, never the report day or provenance', () => {
    const report = row({ date: null, documentHash: 'hash' })
    expect(qualifyTargetReport(report, { code: 'SYNTH', today: '2026-10-11' }).eligible).toBe(false)
    expect(reduceTargetReportBatch({}, [row({ date: '2026-02-30' })]).status).toBe('invalid')
  })
  it('rejects the whole batch including unrelated stock; retains conflict raw evidence only', () => {
    for (const batch of [
      [row(), row({ target: 140 }), row({ code: 'OTHER' })],
      [row({ code: 'OTHER' }), row({ target: 140 }), row()],
    ]) {
      const store = createTargetReportStore({})
      const result = store.commitBatch(batch)
      expect(result).toMatchObject({ status: 'conflict', committedCount: 0 })
      expect(store.getState().SYNTH.reports).toBeUndefined()
      expect(store.getState().OTHER?.reports).toBeUndefined()
      expect(
        store
          .getState()
          .SYNTH.targetConflicts[0].observations.map((r) => r.target)
          .sort()
      ).toEqual([120, 140])
    }
  })
  it('two consecutive synchronous commits cannot both report saved for same-day different values', () => {
    const store = createTargetReportStore({})
    expect(store.commitBatch([row()]).status).toBe('saved')
    expect(store.commitBatch([row({ target: 140 })]).status).toBe('conflict')
    expect(store.getState().SYNTH.reports.map((report) => report.target)).toEqual([120])
    expect(store.commitBatch([row({ date: '2026-10-10', target: 150 })]).status).toBe('saved')
    expect(store.getState().SYNTH.reports).toHaveLength(2)
    const isolated = projectTargetConflicts(
      { code: 'SYNTH', targets: store.getState().SYNTH.reports },
      store.getState().SYNTH
    )
    expect(isolated.targets[0].conflict).toBe(true)
    expect(store.getState().SYNTH.reports[0].conflict).toBeUndefined()
  })
  it('consensus contributes only latest eligible per reviewed firm; ledger isolates stock+firm', () => {
    const targets = [
      attested({ date: '2026-10-08', target: 110 }),
      attested({ date: '2026-10-09' }),
      attested({ firm: '  Firm   A  ', sourceUrl: 'https://example.test/second' }),
      attested({ firm: 'Firm B', target: 140 }),
    ]
    const consensus = computeTargetConsensus({ code: 'SYNTH', targets, today: '2026-10-11' })
    expect(consensus).toMatchObject({ avgTarget: 130, coverageCount: 2 })
    const store = createTargetReportStore({ SYNTH: { reports: targets } })
    store.commitBatch([row({ target: 150 })])
    const projected = projectTargetConflicts({ code: 'SYNTH', targets }, store.getState().SYNTH)
    expect(projected.targets).toHaveLength(4)
    expect(computeTargetConsensus({ ...projected, today: '2026-10-11' })).toMatchObject({
      avgTarget: 140,
      coverageCount: 1,
    })
    expect(
      computeTargetConsensus({
        code: 'OTHER',
        targets: [attested({ code: 'OTHER' })],
        today: '2026-10-11',
      })?.avgTarget
    ).toBe(120)
  })
})

it('dated identity ignores wording and generated id; old and new whitespace detect conflict', () => {
  const store = createTargetReportStore({})
  store.commitBatch([row({ firm: '元大投顧', evidence: 'first', id: 'one' })])
  expect(
    store.commitBatch([row({ firm: '元大 投顧', evidence: 'reworded', id: 'two' })]).status
  ).toBe('unchanged')
  expect(store.getState().SYNTH.reports).toHaveLength(1)
  expect(store.commitBatch([row({ firm: '元大　投顧', target: 140 })]).status).toBe('conflict')
})
it('known conflicting history replay is unchanged and allows B; novel same-day conflict still rejects B', () => {
  const store = createTargetReportStore({})
  const history = [attested(), attested({ target: 140, sourceUrl: 'https://example.test/other' })]
  expect(store.commitBatch(history).status).toBe('conflict')
  expect(store.commitBatch(history).status).toBe('unchanged')
  expect(store.commitBatch([...history, attested({ firm: 'Firm B', target: 160 })])).toMatchObject({
    status: 'saved',
    committedCount: 1,
  })
  expect(store.getState().SYNTH.reports.map((r) => r.firm)).toEqual(['Firm B'])
  const projected = projectTargetConflicts(
    { code: 'SYNTH', targets: [...history, ...store.getState().SYNTH.reports] },
    store.getState().SYNTH
  )
  expect(projected.targets.filter((r) => r.conflict).map((r) => r.firm)).toEqual([
    'Firm A',
    'Firm A',
  ])
  expect(computeTargetConsensus({ ...projected, today: '2026-10-11' }).avgTarget).toBe(160)
  expect(store.commitBatch([attested({ target: 150 }), attested({ firm: 'Firm C' })]).status).toBe(
    'conflict'
  )
  expect(store.getState().SYNTH.reports.map((r) => r.firm)).toEqual(['Firm B'])
})

it('new syndication evidence joins the known conflict ledger; replay releases B then is unchanged', () => {
  const store = createTargetReportStore({})
  const history = [row(), row({ target: 140, sourceUrl: 'https://example.test/conflicting' })]
  expect(store.commitBatch(history).status).toBe('conflict')
  const article = row({ sourceUrl: 'https://example.test/syndicated' })
  const otherFirm = row({ firm: 'Firm B', target: 160 })
  const batch = [article, otherFirm]
  const first = store.commitBatch(batch)
  expect(first).toMatchObject({
    status: 'conflict',
    committedCount: 0,
    requestedCount: 2,
    deferredCount: 1,
  })
  expect(store.getState().SYNTH.reports).toBeUndefined()
  expect(store.getState().SYNTH.targetConflicts[0].observations.map((r) => r.sourceUrl)).toEqual([
    'https://example.test/report',
    'https://example.test/conflicting',
    'https://example.test/syndicated',
  ])
  expect(targetTransactionMessage(first)).toContain('SYNTH：同日報告數值衝突')
  expect(targetTransactionMessage(first)).toBe(
    'SYNTH：同日報告數值衝突，待釐清；這次沒有寫入任何目標（同批另有 1 筆其他券商的新報告也未寫入，之後刷新再取得時才會寫入，也可手動新增）'
  )
  expect(store.commitBatch(batch)).toMatchObject({ status: 'saved', committedCount: 1 })
  expect(store.getState().SYNTH.reports).toEqual([otherFirm])
  expect(store.commitBatch(batch)).toMatchObject({ status: 'unchanged', committedCount: 0 })
  expect(store.getState().SYNTH.targetConflicts[0].observations).toHaveLength(3)
})

// Fixed expectations come from the batch fixtures, not from receipt counts or the formatter.
describe('F12 conflict message distinguishes deferred new reports from replay and conflicts', () => {
  it.each([
    {
      name: 'only A has one novel conflicting value',
      existing: [row()],
      batch: [row({ target: 140 })],
      count: 0,
      message: 'SYNTH：同日報告數值衝突，待釐清；這次沒有寫入任何目標',
    },
    {
      name: 'only A has two conflicting sources in the first batch',
      existing: [],
      batch: [row(), row({ target: 140, sourceUrl: 'https://example.test/conflict' })],
      count: 0,
      message: 'SYNTH：同日報告數值衝突，待釐清；這次沒有寫入任何目標',
    },
    {
      name: 'A conflict defers one new B report',
      existing: [row()],
      batch: [row({ target: 140 }), row({ firm: 'Firm B', target: 160 })],
      count: 1,
      message:
        'SYNTH：同日報告數值衝突，待釐清；這次沒有寫入任何目標（同批另有 1 筆其他券商的新報告也未寫入，之後刷新再取得時才會寫入，也可手動新增）',
    },
    {
      name: 'F13 A conflict defers 外資 without claiming another firm',
      existing: [row()],
      batch: [row({ target: 140 }), row({ firm: '外資', target: 160 })],
      count: 1,
      message:
        'SYNTH：同日報告數值衝突，待釐清；這次沒有寫入任何目標（同批另有 1 筆其他新報告也未寫入，之後刷新再取得時才會寫入，也可手動新增）',
    },
    {
      name: 'F13 A conflict defers 公開報告 without claiming another firm',
      existing: [row()],
      batch: [row({ target: 140 }), row({ firm: '公開報告', target: 160 })],
      count: 1,
      message:
        'SYNTH：同日報告數值衝突，待釐清；這次沒有寫入任何目標（同批另有 1 筆其他新報告也未寫入，之後刷新再取得時才會寫入，也可手動新增）',
    },
    {
      name: 'F14 A conflict defers 外 資 without claiming another firm',
      existing: [row()],
      batch: [row({ target: 140 }), row({ firm: '外 資', target: 160 })],
      count: 1,
      message:
        'SYNTH：同日報告數值衝突，待釐清；這次沒有寫入任何目標（同批另有 1 筆其他新報告也未寫入，之後刷新再取得時才會寫入，也可手動新增）',
    },
    {
      name: 'F15 A conflict defers B and 外資 without claiming all are other firms',
      existing: [row()],
      batch: [
        row({ target: 140 }),
        row({ firm: 'Firm B', target: 160 }),
        row({ firm: '外資', target: 180 }),
      ],
      count: 2,
      message:
        'SYNTH：同日報告數值衝突，待釐清；這次沒有寫入任何目標（同批另有 2 筆其他新報告也未寫入，之後刷新再取得時才會寫入，也可手動新增）',
    },
    {
      name: 'F16 A conflict defers B, 外資 and C with a neutral source in the middle',
      existing: [row()],
      batch: [
        row({ target: 140 }),
        row({ firm: 'Firm B', target: 160 }),
        row({ firm: '外資', target: 180 }),
        row({ firm: 'Firm C', target: 200 }),
      ],
      count: 3,
      message:
        'SYNTH：同日報告數值衝突，待釐清；這次沒有寫入任何目標（同批另有 3 筆其他新報告也未寫入，之後刷新再取得時才會寫入，也可手動新增）',
    },
    {
      name: 'stored A replay plus A conflict still defers only one B',
      existing: [row()],
      batch: [row(), row({ target: 140 }), row({ firm: 'Firm B', target: 160 })],
      count: 1,
      message:
        'SYNTH：同日報告數值衝突，待釐清；這次沒有寫入任何目標（同批另有 1 筆其他券商的新報告也未寫入，之後刷新再取得時才會寫入，也可手動新增）',
    },
    {
      name: 'stored B replay is not a deferred new report',
      existing: [row(), row({ firm: 'Firm B', target: 160 })],
      batch: [row({ target: 140 }), row({ firm: 'Firm B', target: 160 })],
      count: 0,
      message: 'SYNTH：同日報告數值衝突，待釐清；這次沒有寫入任何目標',
    },
    {
      name: 'duplicate B observations count as one new report',
      existing: [row()],
      batch: [
        row({ target: 140 }),
        row({ firm: 'Firm B', target: 160 }),
        row({ firm: 'Firm B', target: 160 }),
      ],
      count: 1,
      message:
        'SYNTH：同日報告數值衝突，待釐清；這次沒有寫入任何目標（同批另有 1 筆其他券商的新報告也未寫入，之後刷新再取得時才會寫入，也可手動新增）',
    },
    {
      name: 'same firm on a different day is deferred without claiming another firm',
      existing: [row()],
      batch: [row({ target: 140 }), row({ date: '2026-10-10', target: 160 })],
      count: 1,
      message:
        'SYNTH：同日報告數值衝突，待釐清；這次沒有寫入任何目標（同批另有 1 筆其他新報告也未寫入，之後刷新再取得時才會寫入，也可手動新增）',
    },
    {
      name: 'same firm on another stock is deferred without claiming another firm',
      existing: [row()],
      batch: [row({ target: 140 }), row({ code: 'OTHER', target: 160 })],
      count: 1,
      message:
        'SYNTH：同日報告數值衝突，待釐清；這次沒有寫入任何目標（同批另有 1 筆其他新報告也未寫入，之後刷新再取得時才會寫入，也可手動新增）',
    },
    {
      name: 'every conflicting firm is excluded, only C is deferred',
      existing: [row(), row({ firm: 'Firm B', target: 160 })],
      batch: [
        row({ target: 140 }),
        row({ firm: 'Firm B', target: 180 }),
        row({ firm: 'Firm C', target: 200 }),
      ],
      count: 1,
      message:
        'SYNTH：同日報告數值衝突，待釐清；這次沒有寫入任何目標（同批另有 1 筆其他券商的新報告也未寫入，之後刷新再取得時才會寫入，也可手動新增）',
    },
  ])('$name', ({ existing, batch, count, message }) => {
    const initial = existing.length ? { SYNTH: { reports: existing } } : {}
    const result = createTargetReportStore(initial).commitBatch(batch)
    expect(result).toMatchObject({ status: 'conflict', committedCount: 0, deferredCount: count })
    expect(targetTransactionMessage(result)).toBe(message)
    expect(result.nextState.SYNTH.reports || []).toEqual(existing)
    expect(result.nextState.OTHER?.reports).toBeUndefined()
    if (count === 0) expect(targetTransactionMessage(result)).not.toContain('其他券商')
  })

  it('known ledger replay is excluded even when a new conflict blocks B again', () => {
    const store = createTargetReportStore({})
    store.commitBatch([row(), row({ target: 140 })])
    const receipt = store.commitBatch([
      row(),
      row({ target: 140 }),
      row({ target: 150 }),
      row({ firm: 'Firm B', target: 160 }),
    ])
    expect(receipt).toMatchObject({ status: 'conflict', deferredCount: 1, requestedCount: 4 })
    expect(targetTransactionMessage(receipt)).toBe(
      'SYNTH：同日報告數值衝突，待釐清；這次沒有寫入任何目標（同批另有 1 筆其他券商的新報告也未寫入，之後刷新再取得時才會寫入，也可手動新增）'
    )
    expect(store.getState().SYNTH.reports).toBeUndefined()
  })

  it('retains the failed conflict persistence warning after the corrected base message', () => {
    const receipt = createTargetReportStore({ SYNTH: { reports: [row()] } }).commitBatch([
      row({ target: 140 }),
    ])
    expect(targetTransactionMessage({ ...receipt, conflictPersistenceStatus: 'failed' })).toBe(
      'SYNTH：同日報告數值衝突，待釐清；這次沒有寫入任何目標；衝突紀錄保存未完成，請重試'
    )
  })
})
