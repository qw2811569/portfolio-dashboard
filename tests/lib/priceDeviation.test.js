import { beforeEach, afterEach, describe, expect, it, vi } from 'vitest'
import {
  buildPriceDeviationBadgeMeta,
  calculatePriceDeviation,
  resolveHoldingTargetCount,
  resolveHoldingTargetPrice,
} from '../../src/lib/priceDeviation.js'

// Independent source fixtures: no production eligibility helper supplies the oracle.
function attestedRow(row, code, day, index = 0) {
  const firm = row.firm || `Fixture firm ${index}`
  const date = row.date || day
  const sourceUrl = `https://reports.example/${code}/${index}`
  return {
    ...row,
    firm,
    date,
    sourceUrl,
    provenance: {
      evidenceKind: 'owner-attested',
      ingestionChannel: 'owner-form',
      attestedBy: 'owner',
      attestationId: `fixture-${index}`,
      binding: {
        code,
        firm,
        target: row.target,
        reportDate: date.replaceAll('/', '-'),
        source: sourceUrl,
      },
    },
  }
}
function attestedInputs(input) {
  const code = input.code || 'SYNTH'
  const today = input.today || '2026-10-10'
  return {
    ...input,
    code,
    currentPriceAsOf: today.replaceAll('/', '-'),
    targets: (input.targets || []).map((row, index) => attestedRow(row, code, today, index)),
  }
}

describe('lib/priceDeviation', () => {
  it('returns aligned when deviation is below 10%', () => {
    expect(
      calculatePriceDeviation({
        currentPrice: 100,
        targetPrice: 108,
        count: 3,
      })
    ).toEqual({
      deviation: 0.08,
      level: 'aligned',
      count: 3,
    })
  })

  it('returns moderate upside at 12%', () => {
    expect(
      calculatePriceDeviation({
        currentPrice: 100,
        targetPrice: 112,
        count: 2,
      })
    ).toEqual({
      deviation: 0.12,
      level: 'moderate',
      count: 2,
    })
  })

  it('returns moderate downside at 12%', () => {
    expect(
      calculatePriceDeviation({
        currentPrice: 100,
        targetPrice: 88,
        count: 4,
      })
    ).toEqual({
      deviation: -0.12,
      level: 'moderate',
      count: 4,
    })
  })

  it('returns significant upside at 25%', () => {
    expect(
      calculatePriceDeviation({
        currentPrice: 100,
        targetPrice: 125,
        count: 2,
      })
    ).toEqual({
      deviation: 0.25,
      level: 'significant',
      count: 2,
    })
  })

  it('returns significant downside at 30%', () => {
    expect(
      calculatePriceDeviation({
        currentPrice: 100,
        targetPrice: 70,
        count: 5,
      })
    ).toEqual({
      deviation: -0.3,
      level: 'significant',
      count: 5,
    })
  })

  it('returns no_consensus when count is 1', () => {
    expect(
      calculatePriceDeviation({
        currentPrice: 100,
        targetPrice: 130,
        count: 1,
      })
    ).toEqual({
      deviation: 0.3,
      level: 'no_consensus',
      count: 1,
    })
  })

  it('does not promote legacy mean/count scalars into a broker target', () => {
    const legacy = {
      code: 'SYNTH',
      price: 100,
      asOf: '2026-10-10',
      targetMeanPrice: 150,
      targetPrice: 120,
      firmsCount: 8,
    }
    expect(resolveHoldingTargetPrice(legacy)).toBeNull()
    expect(resolveHoldingTargetCount(legacy)).toBe(0)
    expect(buildPriceDeviationBadgeMeta(legacy)).toBeNull()
  })
  it('displays personal distance only for a value-bound origin', () => {
    const holding = {
      code: 'SYNTH',
      price: 100,
      asOf: '2026-10-10',
      targetPrice: 120,
      targetOrigin: {
        kind: 'owner-personal',
        code: 'SYNTH',
        value: 120,
        entryPoint: 'personal-target-field',
      },
    }
    const meta = buildPriceDeviationBadgeMeta(holding)
    expect(meta.text).toContain('個人目標距離')
    expect(meta.tooltip).not.toContain('券商共識')
    expect(buildPriceDeviationBadgeMeta({ ...holding, targetPrice: 130 })).toBeNull()
    expect(buildPriceDeviationBadgeMeta({ ...holding, asOf: null })).toBeNull()
  })
  it('keeps genuine distinct-firm consensus and owner composition', () => {
    const targets = Array.from({ length: 5 }, (_, i) =>
      attestedRow({ firm: `Firm ${i}`, target: 150, date: '2026-10-10' }, 'SYNTH', '2026-10-10', i)
    )
    const meta = buildPriceDeviationBadgeMeta({
      code: 'SYNTH',
      price: 100,
      asOf: '2026-10-10',
      targets,
    })
    expect(meta.tooltip).toContain('5 家券商共識')
    expect(meta.tooltip).toContain('含本人登錄 5 家')
    expect(meta.level).toBe('significant')
  })
  it('signs a rounded tiny downside consistently', () => {
    const meta = buildPriceDeviationBadgeMeta({
      code: 'SYNTH',
      price: 100,
      asOf: '2026-10-10',
      targetPrice: 99.999,
      targetOrigin: {
        kind: 'owner-personal',
        code: 'SYNTH',
        value: 99.999,
        entryPoint: 'personal-target-field',
      },
    })
    expect(meta.tooltip).toContain('偏離 +0%')
    expect(meta.tooltip).not.toContain('-0%')
  })
})

// Qualification reads have a fixed calendar; future CI dates must not expire this synthetic source.
beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(new Date('2026-10-10T04:00:00Z'))
})
afterEach(() => vi.useRealTimers())

// The per-stock label must count actual contributing firms at every coverage tier.
it.each([1, 2, 3, 4, 5])('retains owner composition at coverage tier %i', (count) => {
  const targets = Array.from({ length: count }, (_, index) =>
    attestedRow(
      { firm: `Coverage firm ${index}`, target: 140, date: '2026-10-10' },
      'SYNTH',
      '2026-10-10',
      index
    )
  )
  const meta = buildPriceDeviationBadgeMeta({
    code: 'SYNTH',
    price: 100,
    asOf: '2026-10-10',
    targets,
  })
  expect(meta.tooltip).toContain(`含本人登錄 ${count} 家`)
  if (count === 1) {
    expect(meta.tooltip).toContain('單一來源')
    expect(meta.tooltip).not.toContain('券商共識')
  } else if (count < 4) {
    expect(meta.tooltip).toContain(`${count} 家券商低覆蓋均值`)
    expect(meta.tooltip).not.toContain('家券商共識')
  } else {
    expect(meta.tooltip).toContain(`${count} 家券商共識`)
  }
})

it('M2: returns null for institutional statistics regardless of firm count or deviation', () => {
  const deviations = [
    { target: 105, price: 100 }, // +5%
    { target: 112, price: 100 }, // +12%
    { target: 125, price: 100 }, // +25%
    { target: 75, price: 100 }, // -25%
  ]
  for (const firmsCount of [1, 3, 6]) {
    for (const rateDate of ['2026-09-30', '2026-08-26']) {
      for (const { target, price } of deviations) {
        const sourceUrl = `https://reports.example/stat/${firmsCount}`
        const meta = buildPriceDeviationBadgeMeta({
          code: 'SYNTH',
          price,
          asOf: '2026-10-10',
          targetAggregate: {
            meanTarget: target,
            firmsCount,
            rateDate,
            sourceUrl,
            provenance: {
              evidenceKind: 'verified-statistic',
              sampleScope: `${firmsCount} firms`,
              binding: {
                code: 'SYNTH',
                source: sourceUrl,
                asOf: rateDate,
                value: target,
                sampleCount: firmsCount,
              },
            },
          },
        })
        expect(meta, `firms=${firmsCount} date=${rateDate} target=${target}`).toBeNull()
      }
    }
  }
})
