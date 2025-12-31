import { carryCompletionLegacyTargets } from '../../src/lib/completionLegacyTargets.js'
import { describe, expect, it, vi } from 'vitest'
import { render, within, fireEvent } from '@testing-library/react'
import { buildHoldingCompletion } from '../../src/lib/holdingCompletion.js'
import { readTargetEligibility } from '../../src/lib/targetEligibility.js'
import HoldingCompletionDetails from '../../src/components/holdings/HoldingCompletionDetails.jsx'
import { completionReadings, holding, history } from '../fixtures/holding-completion.js'

const build = (dossier, position = {}) =>
  buildHoldingCompletion({
    portfolioId: 'me',
    readings: completionReadings([holding('2330', position)]),
    history: history({
      holdingDossiers: { terminal: true, value: [{ code: '2330', ...dossier }] },
    }),
  })
const instruction = '在手動目標價欄修改數值即設為個人目標；要保留原數字，可先調整再改回。'
const syntheticOwnerReport = (date, target) => ({
  targetPrice: target,
  firm: '合成券商',
  date,
  sourceUrl: 'https://example.test/synthetic-report',
  provenance: {
    evidenceKind: 'owner-attested',
    ingestionChannel: 'owner-form',
    attestedBy: 'owner',
    attestationId: 'synthetic-owner-report',
    binding: {
      code: '2330',
      firm: '合成券商',
      target,
      reportDate: date,
      source: 'https://example.test/synthetic-report',
    },
  },
})

describe('#1635 B02 legacy reference values, LOCK 9 / 13.2 option A', () => {
  it.each([
    [{ targetPrice: 150 }, '登錄目標（來源未確認） 150'],
    [{ targetMeanPrice: 150 }, '登錄目標（來源未確認） 150'],
    [{ targets: { targetPrice: 150 } }, '登錄目標（來源未確認） 150'],
    [{ targets: { avgTarget: 150 } }, '統計參考 · avgTarget 150'],
    [{ targetAggregate: { avgTarget: 150 } }, '統計參考 · avgTarget 150'],
    [{ targets: { aggregate: { avgTarget: 150 } } }, '統計參考 · avgTarget 150'],
  ])('retains %j as its own reference type, without qualification', (dossier, expected) => {
    const data = build(dossier)
    const target = data.rows[0].target
    expect([data.count, data.targetCount, data.financialCount]).toEqual([1, 0, 1])
    expect(target.state).toBe('reference-only')
    expect(readTargetEligibility({ code: '2330', ...dossier }).contributions).toHaveLength(0)
    const { container } = render(<HoldingCompletionDetails data={data} viewMode="retail" />)
    fireEvent.click(within(container).getByTestId('holdings-completion-toggle'))
    const node = within(container)
      .getByTestId('holding-completion-row')
      .querySelector('[data-dataset="target"]')
    expect(node).toHaveTextContent(expected)
    expect(node.textContent.match(/來源未確認，僅供參考，不可計算距離/g)).toHaveLength(1)
    expect(node.textContent).not.toMatch(/券商共識|距離.*%|本人設定/)
    if (expected.startsWith('登錄')) {
      expect(node).toHaveTextContent(instruction)
      expect(node).not.toHaveTextContent('報告日期不明')
    } else expect(node).toHaveTextContent('統計來源／截至日未確認')
  })
  it.each(['targetPrice', 'targetMeanPrice'])('preserves canonical holding %s', (key) => {
    expect(build({}, { [key]: 150 }).rows[0].target.values).toContain('登錄目標（來源未確認） 150')
  })
  it('preserves all distinct aggregate/scalar/report values without inventing a mean or date', () => {
    const target = build({
      targetPrice: 150,
      targets: {
        avgTarget: 160,
        max: 170,
        reports: [{ targetPrice: 180, firm: '測試券商', date: '2026-10-17' }],
      },
    }).rows[0].target
    expect(target.values.join(' ')).toContain('原登錄日期（未核對）2026-10-17(Sat)')
    for (const value of [150, 160, 170, 180])
      expect(target.values.join(' ')).toContain(String(value))
    expect(target.values).not.toContain('券商共識')
    expect(target.values.filter((v) => v === instruction)).toHaveLength(1)
  })
  it('keeps owner origin distinct without inventing one', () => {
    const target = build(
      {},
      {
        targetPrice: 150,
        targetOrigin: {
          kind: 'owner-personal',
          code: '2330',
          value: 150,
          entryPoint: 'personal-target-field',
        },
      }
    ).rows[0].target
    expect(target.values).toContain('個人目標 150')
    expect(target.values).not.toContain(instruction)
  })
  it.each([0, -1, null, undefined, NaN, Infinity, true, [1500], new Date('2026-10-17')])(
    'does not fabricate a reference from %s',
    (value) => {
      const data = build({ targetPrice: value })
      expect(data.targetCount).toBe(1)
      expect(data.rows[0].target.state).toBe('missing')
    }
  )
})

it('#1635 B02 projects retained legacy evidence without rewriting qualification', () => {
  for (const previous of [
    { targetMeanPrice: 150 },
    { targetPrice: 150 },
    { targets: { avgTarget: 150 } },
    { targetAggregate: { avgTarget: 150 } },
    { targets: { aggregate: { avgTarget: 150 } } },
    {
      targets: {
        avgTarget: 160,
        max: 170,
        reports: [{ targetPrice: 150, firm: '測試券商', date: '2026-10-17' }],
      },
    },
  ]) {
    const raw = { code: '2330', name: '合成測試股', ...previous }
    const original = JSON.stringify(raw)
    const rebuilt = carryCompletionLegacyTargets(
      { code: '2330', name: raw.name, targets: [], targetAggregate: null },
      raw
    )
    const data = build(rebuilt)
    expect(data.rows[0].target.values.join(' ')).toContain('150')
    expect(data.targetCount).toBe(0)
    expect(rebuilt.targets).toEqual([])
    expect(rebuilt.targetAggregate).toBeNull()
    expect(JSON.stringify(raw)).toBe(original)
    expect(carryCompletionLegacyTargets({ code: '2330' }, rebuilt).completionLegacyTarget).toEqual(
      rebuilt.completionLegacyTarget
    )
    expect(
      carryCompletionLegacyTargets({ code: '2317' }, raw).completionLegacyTarget
    ).toBeUndefined()
  }
})

it('#1635 R1 F5 a future-dated statistic in retained evidence stays reference-only as time passes', () => {
  const aggregate = {
    avgTarget: 150,
    firmsCount: 3,
    rateDate: '2026-11-05',
    sourceUrl: 'https://example.test/synthetic',
    provenance: {
      evidenceKind: 'verified-statistic',
      sampleScope: 'synthetic',
      binding: {
        code: '2330',
        source: 'https://example.test/synthetic',
        asOf: '2026-11-05',
        value: 150,
        sampleCount: 3,
      },
    },
  }
  vi.useFakeTimers({ toFake: ['Date'] })
  try {
    vi.setSystemTime(new Date('2026-11-01T12:00:00+08:00'))
    const rebuilt = carryCompletionLegacyTargets(
      { code: '2330', name: '合成測試股', targets: [], targetAggregate: null },
      { code: '2330', targetAggregate: aggregate }
    )
    const before = JSON.stringify(rebuilt)
    for (const day of ['2026-11-01', '2026-11-06']) {
      vi.setSystemTime(new Date(`${day}T12:00:00+08:00`))
      const data = build(rebuilt)
      expect(data.rows[0].target.state).toBe('reference-only')
      expect(data.targetCount).toBe(0)
      expect(data.rows[0].target.values.join(' ')).toContain('150')
      expect(data.rows[0].target.values.join(' ')).not.toContain('統計截至')
    }
    expect(JSON.stringify(rebuilt)).toBe(before)
  } finally {
    vi.useRealTimers()
  }
})

it('#1635 F4b retains the unqualified report beside an eligible owner report', () => {
  vi.useFakeTimers({ toFake: ['Date'] })
  try {
    vi.setSystemTime(new Date('2026-11-01T12:00:00+08:00'))
    const previous = {
      code: '2330',
      targets: {
        reports: [
          syntheticOwnerReport('2026-10-15', 200),
          { targetPrice: 180, firm: '未核對券商' },
        ],
      },
    }
    const original = JSON.stringify(previous)
    const rebuilt = carryCompletionLegacyTargets(
      { code: '2330', targets: [], targetAggregate: null },
      previous
    )
    expect(rebuilt.completionLegacyTarget).toEqual({
      code: '2330',
      targets: { reports: [{ targetPrice: 180, firm: '未核對券商' }] },
    })
    expect(JSON.stringify(rebuilt.completionLegacyTarget)).not.toContain('synthetic-owner-report')
    const data = build(rebuilt)
    expect([data.rows[0].target.state, data.targetCount]).toEqual(['reference-only', 0])
    const { container } = render(<HoldingCompletionDetails data={data} viewMode="retail" />)
    fireEvent.click(within(container).getByTestId('holdings-completion-toggle'))
    const node = within(container)
      .getByTestId('holding-completion-row')
      .querySelector('[data-dataset="target"]')
    expect(node).toHaveTextContent('未核對券商 · 180 · 報告日期不明，已留作參考')
    expect(node).not.toHaveTextContent('本人登錄')
    expect(node).not.toHaveTextContent('200')
    expect(JSON.stringify(previous)).toBe(original)
  } finally {
    vi.useRealTimers()
  }
})

it('#1635 F5b a retained future report never gains an owner label after its date passes', () => {
  vi.useFakeTimers({ toFake: ['Date'] })
  try {
    vi.setSystemTime(new Date('2026-11-01T12:00:00+08:00'))
    const rebuilt = carryCompletionLegacyTargets(
      { code: '2330', targets: [], targetAggregate: null },
      { code: '2330', targets: { reports: [syntheticOwnerReport('2026-11-05', 150)] } }
    )
    expect(rebuilt.completionLegacyTarget?.targets?.reports).toHaveLength(1)
    expect(rebuilt.completionLegacyTarget.targets.reports[0].provenance.attestationId).toBe(
      'synthetic-owner-report'
    )
    const stored = JSON.stringify(rebuilt)
    for (const day of ['2026-11-01', '2026-11-06']) {
      vi.setSystemTime(new Date(`${day}T12:00:00+08:00`))
      const data = build(rebuilt)
      expect([data.rows[0].target.state, data.targetCount]).toEqual(['reference-only', 0])
      const { container, unmount } = render(
        <HoldingCompletionDetails data={data} viewMode="retail" />
      )
      fireEvent.click(within(container).getByTestId('holdings-completion-toggle'))
      const node = within(container)
        .getByTestId('holding-completion-row')
        .querySelector('[data-dataset="target"]')
      expect(node).toHaveTextContent('合成券商 · 150 · 報告日期不明，已留作參考')
      expect(node).toHaveTextContent('原登錄日期（未核對）2026-11-05(Thu)')
      expect(node).not.toHaveTextContent('本人登錄')
      expect(node).toHaveTextContent('來源未確認，僅供參考，不可計算距離')
      expect(JSON.stringify(rebuilt)).toBe(stored)
      unmount()
    }
  } finally {
    vi.useRealTimers()
  }
})
