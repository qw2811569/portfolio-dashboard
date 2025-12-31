// @vitest-environment jsdom
import React, { useState } from 'react'
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { ManualUpdateForms, TradePanel } from '../../src/components/trade/TradePanel.jsx'
import { usePortfolioDossierActions } from '../../src/hooks/usePortfolioDossierActions.js'
import { useTradeCaptureRuntime } from '../../src/hooks/useTradeCaptureRuntime.js'
import {
  createTargetReportStore,
  projectTargetConflicts,
  mergeTargetConflictLedger,
} from '../../src/lib/targetReportMerge.js'
import {
  buildOwnerTargetReport,
  manualTargetTransactionMessage,
} from '../../src/lib/ownerTargetReport.js'
import { TargetReferenceRows } from '../../src/components/holdings/HoldingDrillPane.jsx'
import { buildHoldingDossiers, normalizeHoldingDossiers } from '../../src/lib/dossierUtils.js'
import { summarizeTargetReadForPrompt } from '../../src/lib/targetEligibility.js'
import { computeTargetConsensus } from '../../src/lib/targetConsensus.js'
const today = '2026-10-24'
const attested = (target, date = today) =>
  buildOwnerTargetReport(
    {
      code: 'SYNTH',
      firm: '元大投顧',
      target,
      date,
      sourceUrl: `https://reports.example/${target}`,
    },
    { today }
  ).row
// What an older build stored: it compared every dated row, proven or not.
const oldRecord = (...observations) => ({
  key: JSON.stringify(['SYNTH', '元大投顧', today]),
  code: 'SYNTH',
  firm: '元大投顧',
  date: today,
  resolved: false,
  observations,
})
afterEach(() => {
  cleanup()
  vi.useRealTimers()
})
function Harness({
  store,
  flashSaved,
  targetDossiers = [],
  portfolioId = 'me',
  save = async (r) => ({ ...r, persistenceStatus: 'saved', persistedCount: 1 }),
}) {
  const [tpCode, setTpCode] = useState('SYNTH')
  const [tpFirm, setTpFirm] = useState('元大投顧')
  const [tpVal, setTpVal] = useState('120')
  const actions = usePortfolioDossierActions({
    targetStore: store,
    flashSaved,
    activePortfolioId: portfolioId,
    persistTargetTransaction: save,
  })
  return (
    <ManualUpdateForms
      {...{ tpCode, setTpCode, tpFirm, setTpFirm, tpVal, setTpVal }}
      {...actions}
      targetDossiers={targetDossiers}
      portfolioId={portfolioId}
      targetOnly
    />
  )
}
function fill(date = '', source = '') {
  fireEvent.change(screen.getByLabelText('報告發布日（可留空）'), { target: { value: date } })
  fireEvent.change(screen.getByLabelText('報告來源連結（可留空）'), { target: { value: source } })
}
function RuntimeHarness({ store, save, flashSaved, portfolioId }) {
  const actions = usePortfolioDossierActions({
    targetStore: store,
    flashSaved,
    activePortfolioId: portfolioId,
    persistTargetTransaction: save,
  })
  const capture = useTradeCaptureRuntime({ portfolioId, ...actions })
  return <TradePanel {...capture} />
}
async function submit() {
  await act(async () => fireEvent.click(screen.getByText('新增 / 更新目標價')))
}
function setup(options = {}) {
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(new Date(`${today}T04:00:00Z`))
  const store = createTargetReportStore({}, 'me')
  render(<Harness store={store} {...options} />)
  return store
}
describe('PR3a real manual form -> action -> store -> common consensus reader', () => {
  it.each([
    ['', ''],
    [today, ''],
    ['', 'https://reports.example/original'],
  ])('keeps partial evidence as a visible reference (%s,%s)', async (date, source) => {
    const store = setup()
    fill(date, source)
    await submit()
    const row = store.getState().SYNTH.reports[0]
    expect(row.date).toBe(date || null)
    expect(row.provenance).toBeUndefined()
    expect(screen.getByTestId('manual-target-report-result')).toHaveTextContent(
      '已保存為參考，報告日期或來源尚未核對'
    )
    expect(
      computeTargetConsensus({ code: 'SYNTH', targets: [row] }, { today, currentPrice: 100 })
    ).toBeNull()
  })
  it('attests the exact binding, saves ISO and only clears after persistence', async () => {
    let done
    const store = setup({
      save: (r) =>
        new Promise((resolve) => {
          done = () => resolve({ ...r, persistenceStatus: 'saved', persistedCount: 1 })
        }),
    })
    fill(today, 'https://reports.example/original')
    await submit()
    expect(screen.getByLabelText('報告發布日（可留空）').value).toBe(today)
    expect(screen.getByTestId('manual-target-report-result')).toHaveTextContent(
      '已提交，保存待確認'
    )
    const row = store.getState().SYNTH.reports[0]
    expect(row.provenance.binding).toEqual({
      code: 'SYNTH',
      firm: '元大投顧',
      target: 120,
      reportDate: today,
      source: 'https://reports.example/original',
    })
    const consensus = computeTargetConsensus({
      code: 'SYNTH',
      targets: [row],
      today,
      currentPrice: 100,
      currentPriceAsOf: today,
    })
    expect(consensus).toMatchObject({
      avgTarget: 120,
      coverageCount: 1,
      upside: 20,
      ownerAttestedFirmCount: 1,
    })
    await act(async () => done())
    expect(screen.getByTestId('manual-target-report-result')).toHaveTextContent(
      '已保存，已納入券商資料'
    )
    expect(screen.getByLabelText('報告發布日（可留空）').value).toBe('')
    expect(screen.getByLabelText('報告來源連結（可留空）').value).toBe('')
  })
  it.each([
    ['2026-10-25', 'https://reports.example/a', '報告發布日需為今天或更早的完整日期，未提交'],
    [today, 'javascript:alert(1)', '報告來源需為 http:// 或 https:// 開頭的連結，未提交'],
    [today, 'https://a.test https://b.test', '報告來源需為 http:// 或 https:// 開頭的連結，未提交'],
  ])('rejects invalid evidence without writing (%s,%s)', async (date, source, message) => {
    const store = setup()
    fill(date, source)
    await submit()
    expect(store.getState()).toEqual({})
    expect(screen.getByTestId('manual-target-report-result')).toHaveTextContent(message)
    expect(screen.getByLabelText('報告來源連結（可留空）').value).toBe(source)
  })
  it('rejects a native unfinished date (badInput) rather than treating it as empty', async () => {
    const store = setup()
    const input = screen.getByLabelText('報告發布日（可留空）')
    Object.defineProperty(input, 'validity', { value: { badInput: true }, configurable: true })
    await submit()
    expect(store.getState()).toEqual({})
    expect(screen.getByTestId('manual-target-report-result')).toHaveTextContent(
      '報告發布日需為今天或更早的完整日期，未提交'
    )
  })
  it('keeps edits to new evidence fields while prior persistence completes', async () => {
    let done
    setup({
      save: (r) =>
        new Promise((resolve) => {
          done = () => resolve({ ...r, persistenceStatus: 'saved', persistedCount: 1 })
        }),
    })
    fill(today, 'https://reports.example/original')
    await submit()
    fill('2026-10-23', 'https://reports.example/new')
    await act(async () => done())
    expect(screen.getByLabelText('報告發布日（可留空）').value).toBe('2026-10-23')
    expect(screen.getByLabelText('報告來源連結（可留空）').value).toBe(
      'https://reports.example/new'
    )
    expect(screen.getByTestId('manual-target-report-result')).toHaveTextContent(
      '前次提交：已保存，已納入券商資料'
    )
  })
  it('recognizes unknown firm and an isolated firm using structured reader results', async () => {
    const store = setup()
    fill(today, 'https://reports.example/original')
    fireEvent.change(screen.getByLabelText('券商'), { target: { value: '外資' } })
    await submit()
    expect(screen.getByTestId('manual-target-report-result')).toHaveTextContent('券商名稱無法辨識')
    expect(store.getState().SYNTH.reports[0].firm).toBe('外資')
  })
  it('mounts exactly one broker card after wizard, never fundamentals, and respects readOnly', () => {
    const { rerender } = render(<TradePanel holdings={[]} tradeLog={[]} />)
    expect(screen.getAllByTestId('manual-target-report-form')).toHaveLength(1)
    expect(screen.queryByText('手動更新財報 / 營收')).toBeNull()
    expect(
      screen
        .getByTestId('trade-wizard')
        .compareDocumentPosition(screen.getByTestId('manual-target-report-form')) & 4
    ).toBeTruthy()
    rerender(<TradePanel holdings={[]} tradeLog={[]} readOnly />)
    expect(screen.queryByTestId('manual-target-report-form')).toBeNull()
  })
})
it('validates calendar dates and finite numbers without permissive parseFloat', () => {
  for (const date of ['2026-02-30', '2026-10', '2026-10-25'])
    expect(buildOwnerTargetReport({ code: 'SYNTH', target: 120, date }, { today }).error).toContain(
      '報告發布日'
    )
  for (const target of [true, [], '120oops', 0, -1, Infinity])
    expect(buildOwnerTargetReport({ code: 'SYNTH', target }, { today }).error).toBeTruthy()
})
it('never invents a reason if a successful receipt has no structured qualification', () => {
  expect(manualTargetTransactionMessage({ status: 'saved', persistenceStatus: 'saved' })).toBe(
    '已保存為參考，未納入券商資料'
  )
})

it('explicit owner submission preserves a reference and adds evidence once, with idempotent retries', async () => {
  const store = setup()
  store.setState({
    SYNTH: {
      reports: [
        {
          code: 'SYNTH',
          firm: '元大投顧',
          target: 120,
          date: today,
          sourceUrl: 'https://reports.example/original',
        },
      ],
    },
  })
  fill(today, 'https://reports.example/original')
  await submit()
  expect(store.getState().SYNTH.reports).toHaveLength(2)
  expect(screen.getByTestId('manual-target-report-result')).toHaveTextContent(
    '已保存，已納入券商資料'
  )
  fireEvent.change(screen.getByLabelText('股票代碼'), { target: { value: 'SYNTH' } })
  fireEvent.change(screen.getByLabelText('券商'), { target: { value: '元大投顧' } })
  fireEvent.change(screen.getByLabelText('目標價（元）'), { target: { value: '120' } })
  fill(today, 'https://reports.example/original')
  await submit()
  expect(store.getState().SYNTH.reports).toHaveLength(2)
  expect(screen.getByTestId('manual-target-report-result')).toHaveTextContent('資料相同，未新增')
})
it('an older qualified report is accepted but a newer same-firm report contributes to consensus', async () => {
  const store = setup()
  const newer = buildOwnerTargetReport(
    {
      code: 'SYNTH',
      firm: '元大投顧',
      target: 140,
      date: today,
      sourceUrl: 'https://reports.example/newer',
    },
    { today }
  ).row
  store.setState({ SYNTH: { reports: [newer] } })
  fill('2026-10-23', 'https://reports.example/original')
  await submit()
  expect(screen.getByTestId('manual-target-report-result')).toHaveTextContent(
    '已保存，已納入券商資料'
  )
  expect(
    computeTargetConsensus({ code: 'SYNTH', targets: store.getState().SYNTH.reports, today })
      .avgTarget
  ).toBe(140)
})
it('a known same-firm conflict isolates an otherwise complete new report', async () => {
  const store = setup()
  store.setState({
    SYNTH: {
      reports: [],
      targetConflicts: [{ firm: '元大投顧', resolved: false, observations: [] }],
    },
  })
  fill(today, 'https://reports.example/original')
  await submit()
  expect(screen.getByTestId('manual-target-report-result')).toHaveTextContent(
    '已保存為參考；這家券商有同日報告數值衝突，待釐清'
  )
})

it('projects a newly stored manual report over an older enrichment result without dropping references', () => {
  const row = buildOwnerTargetReport(
    {
      code: 'SYNTH',
      firm: '元大投顧',
      target: 120,
      date: today,
      sourceUrl: 'https://reports.example/original',
    },
    { today }
  ).row
  const projected = projectTargetConflicts({ code: 'SYNTH', targets: [] }, { reports: [row] })
  expect(
    computeTargetConsensus({ ...projected, today, currentPrice: 100, currentPriceAsOf: today })
  ).toMatchObject({ avgTarget: 120, upside: 20 })
  expect(projectTargetConflicts(projected, { reports: [row] }).targets).toHaveLength(1)
})

it('global notification and form agree on qualified saved data', async () => {
  const flashSaved = vi.fn()
  setup({ flashSaved })
  fill(today, 'https://reports.example/original')
  await submit()
  expect(flashSaved.mock.calls.at(-1)[0]).toBe('已保存，已納入券商資料')
})

it.each([
  { code: 'SYNTH', firm: '手動輸入', target: 120, date: null },
  { code: 'SYNTH', firm: '元大投顧', target: 120, date: null, sourceUrl: '' },
  { code: 'SYNTH', firm: '元大投顧', target: 120, date: today, sourceUrl: '' },
  {
    code: 'SYNTH',
    firm: '元大投顧',
    target: 120,
    date: null,
    sourceUrl: 'https://reports.example/a',
  },
])(
  'keeps unknown multiplicity through persistence, hydration and repeated projection: %j',
  (row) => {
    const entry = { reports: [row, { ...row }] }
    const dossier = buildHoldingDossiers({
      holdings: [{ code: 'SYNTH', name: '合成資料', qty: 1, price: 100 }],
      targets: { SYNTH: entry },
    })[0]
    const persisted = projectTargetConflicts(dossier, entry)
    expect(persisted.targets).toHaveLength(2)
    const hydrated = normalizeHoldingDossiers(JSON.parse(JSON.stringify([persisted])))[0]
    const projected = projectTargetConflicts(hydrated, entry)
    expect(projected.targets).toHaveLength(2)
    expect(projectTargetConflicts(projected, entry).targets).toHaveLength(2)
  }
)
it('renders a projected conflict as a conflict without claiming the known date is unknown', () => {
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(new Date(`${today}T04:00:00Z`))
  const row = buildOwnerTargetReport(
    {
      code: 'SYNTH',
      firm: '元大投顧',
      target: 120,
      date: today,
      sourceUrl: 'https://reports.example/a',
    },
    { today }
  ).row
  const projected = projectTargetConflicts(
    { code: 'SYNTH', targets: [row] },
    { targetConflicts: [{ firm: '元大投顧', resolved: false, observations: [] }] }
  )
  render(
    <TargetReferenceRows dossier={projected} holding={{ code: 'SYNTH', price: 100, asOf: today }} />
  )
  expect(screen.getByTestId('holding-target-date-status')).toHaveTextContent(
    '同日報告數值衝突，待釐清'
  )
  expect(screen.getByTestId('holding-target-date-status')).not.toHaveTextContent(
    '原登錄日期（未核對）'
  )
  expect(screen.queryByTestId('holding-target-distance')).toBeNull()
  const prompt = summarizeTargetReadForPrompt(projected, { today })
  expect(prompt).toContain('同日報告數值衝突，待釐清')
  expect(prompt).not.toContain('報告日期不明')
})
it('rejects a same-day report whose proven conflict is only visible in the portfolio', async () => {
  const store = setup({
    targetDossiers: [
      {
        code: 'SYNTH',
        targets: [attested(150)],
      },
    ],
  })
  fill(today, 'https://reports.example/a')
  await submit()
  expect(store.getState().SYNTH.reports || []).toHaveLength(0)
  expect(store.getState().SYNTH.targetConflicts).toHaveLength(1)
  expect(screen.getByTestId('manual-target-report-result')).toHaveTextContent(
    '同日報告數值衝突，待釐清'
  )
  expect(screen.getByLabelText('報告發布日（可留空）').value).toBe(today)
})
it('saves next to a dated snapshot observation that no source proves', async () => {
  const store = setup({
    targetDossiers: [
      {
        code: 'SYNTH',
        targets: [
          {
            firm: '元大投顧',
            target: 150,
            date: today,
            sourceUrl: 'https://reports.example/snapshot',
          },
        ],
      },
    ],
  })
  fill(today, 'https://reports.example/a')
  await submit()
  expect(store.getState().SYNTH.reports.map((row) => row.target)).toEqual([120])
  expect(store.getState().SYNTH.targetConflicts).toBeUndefined()
  expect(screen.getByTestId('manual-target-report-result')).toHaveTextContent(
    '已保存，已納入券商資料'
  )
})
it('rejects two URL schemes in an authority, permits an embedded URL in a single path', () => {
  expect(
    buildOwnerTargetReport(
      { code: 'SYNTH', target: 120, sourceUrl: 'http://a.test,https://b.test' },
      { today }
    ).error
  ).toContain('報告來源')
  expect(
    buildOwnerTargetReport(
      { code: 'SYNTH', target: 120, sourceUrl: 'https://a.test/https://b.test' },
      { today }
    ).error
  ).toBeUndefined()
})

it('retains an already isolated snapshot firm across a new dated submission and reload', async () => {
  const prior = {
    firm: '元大投顧',
    resolved: false,
    observations: [
      { code: 'SYNTH', firm: '元大投顧', target: 140, date: '2026-10-23' },
      { code: 'SYNTH', firm: '元大投顧', target: 150, date: '2026-10-23' },
    ],
  }
  const store = setup({
    targetDossiers: [{ code: 'SYNTH', targets: prior.observations, targetConflicts: [prior] }],
  })
  fill(today, 'https://reports.example/a')
  await submit()
  expect(store.getState().SYNTH.targetConflicts).toHaveLength(1)
  expect(screen.getByTestId('manual-target-report-result')).toHaveTextContent(
    '已保存為參考；這家券商有同日報告數值衝突，待釐清'
  )
  const reloaded = JSON.parse(JSON.stringify(store.getState()))
  expect(
    computeTargetConsensus({
      code: 'SYNTH',
      targets: reloaded.SYNTH.reports,
      targetConflicts: reloaded.SYNTH.targetConflicts,
      today,
    })
  ).toBeNull()
})

it('clears every report field on portfolio change and ignores an older receipt', async () => {
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(new Date(`${today}T04:00:00Z`))
  const store = createTargetReportStore({}, 'me')
  let done
  const save = (r) =>
    new Promise((resolve) => {
      done = () => resolve({ ...r, persistenceStatus: 'saved', persistedCount: 1 })
    })
  const flashSaved = vi.fn()
  const { rerender } = render(
    <RuntimeHarness store={store} save={save} flashSaved={flashSaved} portfolioId="me" />
  )
  for (const [label, value] of [
    ['股票代碼', 'SYNTH'],
    ['券商', '元大投顧'],
    ['目標價（元）', '120'],
  ])
    fireEvent.change(screen.getByLabelText(label), { target: { value } })
  fill(today, 'https://reports.example/a')
  await submit()
  act(() => store.hydrate('other', {}))
  rerender(<RuntimeHarness store={store} save={save} flashSaved={flashSaved} portfolioId="other" />)
  for (const label of [
    '股票代碼',
    '券商',
    '目標價（元）',
    '報告發布日（可留空）',
    '報告來源連結（可留空）',
  ])
    expect(screen.getByLabelText(label).value).toBe('')
  const nextDraft = [
    ['股票代碼', 'NEXT'],
    ['券商', '國泰證券'],
    ['目標價（元）', '180'],
    ['報告發布日（可留空）', '2026-10-23'],
    ['報告來源連結（可留空）', 'https://reports.example/next'],
  ]
  for (const [label, value] of nextDraft)
    fireEvent.change(screen.getByLabelText(label), { target: { value } })
  await act(async () => done())
  for (const [label, value] of nextDraft) expect(screen.getByLabelText(label).value).toBe(value)
  expect(screen.getByTestId('manual-target-report-result').textContent).toBe('')
  expect(flashSaved).toHaveBeenCalledTimes(1)
  expect(flashSaved.mock.calls[0][0]).toBe('已提交，保存待確認')
  act(() => store.hydrate('me', {}))
  rerender(<RuntimeHarness store={store} save={save} flashSaved={flashSaved} portfolioId="me" />)
  for (const label of [
    '股票代碼',
    '券商',
    '目標價（元）',
    '報告發布日（可留空）',
    '報告來源連結（可留空）',
  ])
    expect(screen.getByLabelText(label).value).toBe('')
})

it('old ledger observations stay idempotent across repeated projection/context/writeback; an unproven submission is only a reference', () => {
  const unknown = { code: 'SYNTH', firm: '元大投顧', target: 150, date: today }
  const store = createTargetReportStore(
    { SYNTH: { targetConflicts: [oldRecord(unknown, attested(120))] } },
    'me'
  )
  for (let i = 0; i < 4; i++) {
    const entry = store.getState().SYNTH
    const projected = projectTargetConflicts(
      { code: 'SYNTH', targets: [unknown], targetConflicts: entry.targetConflicts },
      entry
    )
    expect(projected.targetConflicts[0].observations).toHaveLength(2)
    store.commitBatch([attested(120, '2026-10-23')], {
      portfolioId: 'me',
      observedDossiersByCode: { SYNTH: projected },
    })
    expect(store.getState().SYNTH.targetConflicts[0].observations).toHaveLength(2)
  }
  // It has no stable evidence ID, so it is one more stored occurrence, never one more conflict.
  expect(store.commitBatch([unknown], { portfolioId: 'me' }).status).toBe('saved')
  expect(store.getState().SYNTH.reports.map((row) => row.target)).toEqual([120, 150])
  expect(store.getState().SYNTH.targetConflicts[0].observations).toHaveLength(2)
  const reproject = projectTargetConflicts({ code: 'SYNTH', targets: [] }, store.getState().SYNTH)
  expect(reproject.targetConflicts[0].observations).toHaveLength(2)
})
it('reprojecting an identically resolved ledger does not reopen it', () => {
  const ledger = [
    {
      key: 'closed',
      code: 'SYNTH',
      firm: '元大投顧',
      resolved: true,
      observations: [{ firm: '元大投顧', target: 120, date: today }],
    },
  ]
  expect(mergeTargetConflictLedger(ledger, JSON.parse(JSON.stringify(ledger)))[0].resolved).toBe(
    true
  )
})

it('counts an existing report and its old ledger copy once before adding a real unknown submission', () => {
  const unknown = { code: 'SYNTH', firm: '元大投顧', target: 150, date: today }
  const store = createTargetReportStore(
    { SYNTH: { reports: [unknown], targetConflicts: [oldRecord(unknown, attested(120))] } },
    'me'
  )
  expect(store.commitBatch([attested(130)]).status).toBe('conflict')
  expect(store.getState().SYNTH.targetConflicts[0].observations.map((row) => row.target)).toEqual([
    150, 120, 130,
  ])
  expect(store.commitBatch([unknown]).status).toBe('saved')
  expect(store.getState().SYNTH.targetConflicts[0].observations).toHaveLength(3)
  expect(store.getState().SYNTH.reports.map((row) => row.target)).toEqual([150, 150])
})
it('rejects a same-day new value even if the only existing evidence is in the projected ledger', async () => {
  const ledger = oldRecord(attested(120), attested(150))
  const store = setup({
    targetDossiers: [{ code: 'SYNTH', targets: [], targetConflicts: [ledger] }],
  })
  fireEvent.change(screen.getByLabelText('目標價（元）'), { target: { value: '140' } })
  fill(today, 'https://reports.example/new')
  await submit()
  expect(store.getState().SYNTH.reports || []).toHaveLength(0)
  expect(store.getState().SYNTH.targetConflicts[0].observations).toHaveLength(3)
  expect(screen.getByTestId('manual-target-report-result')).toHaveTextContent(
    '同日報告數值衝突，待釐清'
  )
  expect(screen.getByLabelText('目標價（元）').value).toBe('140')
})

it('keeps the unverified registration date alongside conflict for a date-only reference', () => {
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(new Date(`${today}T04:00:00Z`))
  const reference = { code: 'SYNTH', firm: '元大投顧', target: 125, date: '2026-10-22' }
  const projected = projectTargetConflicts(
    { code: 'SYNTH', targets: [reference] },
    {
      targetConflicts: [
        {
          key: 'isolated',
          code: 'SYNTH',
          firm: '元大投顧',
          date: '2026-10-23',
          resolved: false,
          observations: [],
        },
      ],
    }
  )
  render(
    <TargetReferenceRows dossier={projected} holding={{ code: 'SYNTH', price: 100, asOf: today }} />
  )
  const status = screen.getByTestId('holding-target-date-status')
  expect(status).toHaveTextContent('同日報告數值衝突，待釐清')
  expect(status).toHaveTextContent('原登錄日期（未核對）2026-10-22')
  expect(screen.queryByTestId('holding-target-distance')).toBeNull()
})
it('keeps the shared unknown observation once across successive new conflicting owner submissions', () => {
  const unknown = { code: 'SYNTH', firm: '元大投顧', target: 150, date: today }
  const store = createTargetReportStore(
    { SYNTH: { reports: [unknown], targetConflicts: [oldRecord(unknown, attested(110))] } },
    'me'
  )
  for (const [index, target] of [120, 130, 140].entries()) {
    expect(store.commitBatch([attested(target)]).status).toBe('conflict')
    const observations = store.getState().SYNTH.targetConflicts[0].observations
    expect(observations).toHaveLength(index + 3)
    expect(observations.filter((item) => item.target === 150)).toHaveLength(1)
  }
})

it.each(['enrichment-with-url', 'mismatched-owner-binding'])(
  'keeps the unverified date for %s even though a source URL exists',
  (kind) => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(new Date(`${today}T04:00:00Z`))
    const reference = {
      code: 'SYNTH',
      firm: '元大投顧',
      target: 125,
      date: '2026-10-22',
      sourceUrl: 'https://reports.example/reference',
    }
    const row =
      kind === 'enrichment-with-url'
        ? reference
        : {
            ...buildOwnerTargetReport(reference, { today }).row,
            target: 126,
          }
    const projected = projectTargetConflicts(
      { code: 'SYNTH', targets: [row] },
      {
        targetConflicts: [
          {
            key: 'isolated',
            code: 'SYNTH',
            firm: '元大投顧',
            date: '2026-10-23',
            resolved: false,
            observations: [],
          },
        ],
      }
    )
    render(
      <TargetReferenceRows
        dossier={projected}
        holding={{ code: 'SYNTH', price: 100, asOf: today }}
      />
    )
    const status = screen.getByTestId('holding-target-date-status')
    expect(status).toHaveTextContent('同日報告數值衝突，待釐清')
    expect(status).toHaveTextContent('原登錄日期（未核對）2026-10-22')
    expect(
      screen.getByTestId('holding-target-source').querySelector('a')?.getAttribute('href')
    ).toBe(reference.sourceUrl)
    expect(screen.queryByTestId('holding-target-distance')).toBeNull()
  }
)
