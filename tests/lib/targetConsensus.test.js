import { describe, expect, it } from 'vitest'
import { computeTargetConsensus as readConsensus } from '../../src/lib/targetConsensus.js'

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

function computeTargetConsensus(input) {
  return readConsensus(attestedInputs(input))
}

describe('lib/targetConsensus', () => {
  it('computes avg target + upside vs current price', () => {
    const result = computeTargetConsensus({
      targets: [
        { firm: 'A', target: 1100, date: '2026-05-01' },
        { firm: 'B', target: 1260, date: '2026-05-10' },
      ],
      currentPrice: 1030,
      today: '2026-05-17',
    })

    expect(result).toMatchObject({
      avgTarget: 1180,
      coverageCount: 2,
      source: 'reports',
      latestTargetDate: '2026-05-10',
      freshnessDays: 7,
      isStale: false,
    })
    expect(result.upside).toBeCloseTo(14.5631, 4)
  })

  it('excludes every over-age contribution from operational consensus', () => {
    expect(
      computeTargetConsensus({
        targets: [{ firm: 'Old', target: 150, date: '2026-01-01' }],
        today: '2026-10-10',
      })
    ).toBeNull()
  })

  it('keeps target consensus fresh at and below the 90 day threshold', () => {
    const thirtyDays = computeTargetConsensus({
      targets: [{ firm: 'A', target: 120, date: '2026-04-17' }],
      currentPrice: 100,
      today: '2026-05-17',
    })
    const ninetyDays = computeTargetConsensus({
      targets: [{ firm: 'A', target: 120, date: '2026-02-16' }],
      currentPrice: 100,
      today: '2026-05-17',
    })

    expect(thirtyDays).toMatchObject({ freshnessDays: 30, isStale: false })
    expect(ninetyDays).toMatchObject({ freshnessDays: 90, isStale: false })
  })

  it('requires bound source, sample and as-of for statistics', () => {
    const aggregate = {
      avgTarget: 150,
      coverageCount: 5,
      rateDate: '2026-10-09',
      sourceUrl: 'https://reports.example/stat',
      provenance: {
        evidenceKind: 'verified-statistic',
        sampleScope: 'five identified firms',
        binding: {
          code: 'SYNTH',
          source: 'https://reports.example/stat',
          asOf: '2026-10-09',
          value: 150,
          sampleCount: 5,
        },
      },
    }
    expect(
      readConsensus({ code: 'SYNTH', targetAggregate: aggregate, today: '2026-10-10' })
    ).toMatchObject({ source: 'aggregate', coverageCount: 5, latestTargetDate: '2026-10-09' })
    expect(
      readConsensus({ code: 'OTHER', targetAggregate: aggregate, today: '2026-10-10' })
    ).toBeNull()
  })

  it('returns null when no targets', () => {
    expect(
      computeTargetConsensus({
        targets: [],
        targetAggregate: null,
        currentPrice: 1030,
      })
    ).toBeNull()
  })

  describe('outlier trim (G5)', () => {
    it('trims a wild outlier when N>=4 so avgTarget/upside are not inflated', () => {
      // 4 broker targets clustered ~88 + one wild 1150 (the live 力積電 case). currentPrice 86.
      const r = computeTargetConsensus({
        targets: [{ target: 82 }, { target: 86 }, { target: 90 }, { target: 95 }, { target: 1150 }],
        currentPrice: 86,
        today: '2026-07-01',
      })
      expect(r.rawCount).toBe(5)
      expect(r.keptCount).toBe(4)
      expect(r.excludedOutliers).toBe(1)
      expect(r.outlierRemoved).toBe(true)
      expect(r.consensusQuality).toBe('trimmed')
      expect(Math.round(r.avgTarget)).toBe(88) // was ~301 with the 1150 included
      expect(r.upside).toBeLessThan(10) // was +311.9%
    })

    it('does NOT trim with a small sample (N<4) — IQR degenerates', () => {
      const r = computeTargetConsensus({
        targets: [{ target: 86 }, { target: 1150 }],
        currentPrice: 86,
        today: '2026-07-01',
      })
      expect(r.rawCount).toBe(2)
      expect(r.excludedOutliers).toBe(0)
      expect(r.outlierRemoved).toBe(false)
      expect(r.consensusQuality).toBe('sparse')
      expect(Math.round(r.avgTarget)).toBe(618) // (86+1150)/2 kept, but flagged sparse not consensus
    })

    it('flags a single source as not-a-consensus', () => {
      const r = computeTargetConsensus({
        targets: [{ target: 100 }],
        currentPrice: 86,
        today: '2026-07-01',
      })
      expect(r.consensusQuality).toBe('single')
      expect(r.isSingleSource).toBe(true)
    })

    it('keeps consensusQuality=full when N>=4 with no outliers', () => {
      const r = computeTargetConsensus({
        targets: [{ target: 82 }, { target: 86 }, { target: 90 }, { target: 95 }],
        currentPrice: 86,
        today: '2026-07-01',
      })
      expect(r.excludedOutliers).toBe(0)
      expect(r.consensusQuality).toBe('full')
      expect(r.isSingleSource).toBe(false)
    })

    it('suppresses upside + flags a high-dispersion sparse pair (Codex G5 blocker: 86/1150)', () => {
      const r = computeTargetConsensus({
        targets: [{ target: 86 }, { target: 1150 }],
        currentPrice: 86,
        today: '2026-07-01',
      })
      expect(r.consensusQuality).toBe('sparse')
      expect(r.highDispersion).toBe(true)
      expect(r.upside).toBeNull() // no fabricated +618% into the AI prompt
      expect(r.isSingleSource).toBe(false)
    })

    it('keeps upside for a tight sparse sample (low dispersion 86/92/88)', () => {
      const r = computeTargetConsensus({
        targets: [{ target: 86 }, { target: 92 }, { target: 88 }],
        currentPrice: 86,
        today: '2026-07-01',
      })
      expect(r.consensusQuality).toBe('sparse')
      expect(r.highDispersion).toBe(false)
      expect(r.upside).toBeGreaterThan(0) // tight sparse still shows a meaningful upside
    })

    it('computes freshness from a KEPT target, not the excluded outlier date (B2)', () => {
      // 4 clustered targets dated 2026-01-02; one wild outlier dated much later (2026-06-30).
      // After the outlier is trimmed, freshness must reflect the OLD kept dates, not the excluded
      // outlier's recent date (else a stale consensus looks fresh).
      const r = computeTargetConsensus({
        freshnessDaysThreshold: 365,
        targets: [
          { target: 82, date: '2026-01-02' },
          { target: 86, date: '2026-01-02' },
          { target: 90, date: '2026-01-02' },
          { target: 95, date: '2026-01-02' },
          { target: 1150, date: '2026-06-30' },
        ],
        currentPrice: 86,
        today: '2026-07-01',
      })
      expect(r.excludedOutliers).toBe(1)
      expect(r.latestTargetDate).toBe('2026-01-02') // NOT '2026-06-30' (the excluded outlier)
      expect(r.freshnessDays).toBeGreaterThan(150) // stale, per the kept Jan dates
    })

    it('keeps a target sitting exactly on the IQR fence (inclusive boundary)', () => {
      // 10/20/30/40 → Q1=17.5, Q3=32.5, IQR=15, hi=55. 40 and a 55 both stay (<= hi).
      const r = computeTargetConsensus({
        targets: [{ target: 10 }, { target: 20 }, { target: 30 }, { target: 40 }, { target: 55 }],
        currentPrice: 30,
        today: '2026-07-01',
      })
      expect(r.excludedOutliers).toBe(0)
      expect(r.keptCount).toBe(5)
    })

    it('a wide bimodal spread is not over-trimmed (IQR self-widens)', () => {
      const r = computeTargetConsensus({
        targets: [{ target: 10 }, { target: 12 }, { target: 500 }, { target: 1000 }],
        currentPrice: 100,
        today: '2026-07-01',
      })
      expect(r.excludedOutliers).toBe(0) // IQR huge → nothing trimmed (not the floor, the math)
      expect(r.keptCount).toBe(4)
    })
  })
})
