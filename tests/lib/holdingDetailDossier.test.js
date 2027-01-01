import { describe, expect, it } from 'vitest'
import {
  buildValuationSlice,
  buildHoldingDetailDossier,
  normalizeHoldingDetailPillarStatus,
} from '../../src/lib/holdingDetailDossier.js'

// Test-local attestation: bind the original row, including malformed raw values.
function attestedTargetRow({
  code,
  firm,
  target,
  date,
  source = 'https://reports.example/synthetic-a',
}) {
  return {
    firm,
    target,
    date,
    sourceUrl: source,
    provenance: {
      evidenceKind: 'owner-attested',
      ingestionChannel: 'owner-form',
      attestedBy: 'owner',
      attestationId: 'att-synthetic-1',
      binding: { code, firm, target, reportDate: date, source },
    },
  }
}

const TAIPEI_OFFSET_MS = 8 * 60 * 60 * 1000
function formatDateDaysAgo(days) {
  return new Date(Date.now() + TAIPEI_OFFSET_MS - days * 24 * 60 * 60 * 1000)
    .toISOString()
    .slice(0, 10)
}

describe('lib/holdingDetailDossier', () => {
  // Phase 6.4 R10 (Codex R9 P1 fix): when a raw dossier carries BOTH a
  // user-planning `thesis.targetPrice` AND broker `targets[]`, the legacy
  // `buildTargetSnapshot` collapses to one source (broker wins on early
  // return). Pre-R10 the thesis target was LOST upstream — the drawer's
  // source-aware resolver never saw it. Codex repro: thesis=5000 + broker
  // firm-X=1200 → valuation.targetPrice=1200 / targetSource='firm-X'.
  //
  // R10 adds `thesisTargetPrice` as a separate scalar on the valuation
  // slice so the drawer can promote the user planning target above broker
  // sources independent of the headline target collapse.
  // Phase 6.4 R12 (Codex R11 P1+P2 fix): the dossier builder + targetConsensus
  // now use the canonical `toNullableNumber` from numericUtils.js. Pre-R12,
  // malformed broker target inputs like `targets:[{target: true}]` minted
  // `targetConsensus.avgTarget = 1` (Number(true) === 1) and the drawer
  // surfaced "$1" as a real broker target. R12 closes the boundary so all
  // non-scalar inputs return null at the canonical boundary.
  it('R12: malformed broker target (true / [1200] / object) does not mint a fake target', () => {
    const buildWith = (rawTarget) =>
      buildHoldingDetailDossier({
        now: new Date('2026-05-03T04:00:00Z'),
        code: '2330',
        holdings: [{ code: '2330', name: '台積電', qty: 10, cost: 900, price: 950, type: '股票' }],
        holdingDossiers: [
          {
            code: '2330',
            name: '台積電',
            position: { price: 950 },
            targets: [
              attestedTargetRow({
                code: '2330',
                firm: 'firm-X',
                target: rawTarget,
                date: '2026-05-02',
              }),
            ],
          },
        ],
        dailyReports: [],
        researchHistory: [],
      })

    // boolean true would have minted 1 via Number(true)
    expect(buildWith(true).valuation.targetPrice).toBeNull()
    expect(buildWith(true).valuation.targetConsensus?.avgTarget ?? null).toBeNull()

    // array [1200] would have minted 1200 via Number([1200])
    expect(buildWith([1200]).valuation.targetPrice).toBeNull()
    expect(buildWith([1200]).valuation.targetConsensus?.avgTarget ?? null).toBeNull()

    // object with valueOf would have minted 2 via Number({valueOf: () => 2})
    expect(buildWith({ valueOf: () => 2 }).valuation.targetPrice).toBeNull()

    // Date object would have minted epoch-ms
    expect(buildWith(new Date('2026-01-01')).valuation.targetPrice).toBeNull()

    // Sanity: legitimate scalar inputs still pass
    expect(buildWith(1200).valuation.targetPrice).toBe(1200)
    expect(buildWith('1200').valuation.targetPrice).toBe(1200)
  })

  // Phase 6.4 R12 (Codex R11 P1 fix): same hardening applied to the legacy
  // `buildTargetSnapshot` thesis-only path. Pre-R12 `dossier.thesis.targetPrice: true`
  // minted `targetPrice: 1, targetSource: 'thesis'` via the local Number()
  // helper, and the drawer resolver's legacy fallback path promoted it as
  // a real user thesis target.
  it('R12: malformed thesis.targetPrice does not mint a fake thesis target (legacy path)', () => {
    const build = (rawThesisTarget) =>
      buildHoldingDetailDossier({
        code: '2330',
        holdings: [{ code: '2330', name: '台積電', qty: 10, cost: 900, price: 950, type: '股票' }],
        holdingDossiers: [
          {
            code: '2330',
            name: '台積電',
            position: { price: 950 },
            thesis: { summary: 'AI 需求延續', targetPrice: rawThesisTarget, pillars: [] },
            // No broker targets — legacy thesis path is the headline source
          },
        ],
        dailyReports: [],
        researchHistory: [],
      })

    expect(build(true).valuation.targetPrice).toBeNull()
    expect(build(true).valuation.thesisTargetPrice).toBeNull()

    expect(build([1100]).valuation.targetPrice).toBeNull()
    expect(build([1100]).valuation.thesisTargetPrice).toBeNull()

    // A valid thesis remains available without entering the broker headline or consensus.
    expect(build(1100).valuation.targetPrice).toBeNull()
    expect(build(1100).valuation.targetSource).toBeNull()
    expect(build(1100).valuation.thesisTargetPrice).toBe(1100)
    expect(build(1100).valuation.targetConsensus ?? null).toBeNull()
  })

  // Phase 6.4 R14 (Codex R13 P1 REAL fix): metadata mismatch when consensus
  // overrides individual target. R13's row filter wasn't enough — even
  // with all-valid rows, `buildValuationSlice` set `targetPrice = consensus
  // avg` while `targetSource = latest firm`. So 3 valid brokers (1000, 1100,
  // 1200) showed avg=1100 under firm 'C' (the latest by date) — value
  // misattributed.
  // R14: when consensus.avgTarget wins AND coverageCount > 1, mark source
  // as 'consensus' so the metadata matches the averaged value. Codex R13
  // empirical trace was 3 rows → 1166.67 / 'latest' / 2026-05-21.
  it('R14: 3 valid broker rows render consensus avg under consensus source (not the latest firm name)', () => {
    const result = buildHoldingDetailDossier({
      now: new Date('2026-05-22T04:00:00Z'),
      code: '2330',
      holdings: [{ code: '2330', name: '台積電', qty: 10, cost: 900, price: 950, type: '股票' }],
      holdingDossiers: [
        {
          code: '2330',
          name: '台積電',
          position: { price: 950 },
          targets: [
            attestedTargetRow({
              code: '2330',
              firm: 'old',
              target: 1000,
              date: '2026-05-01',
              source: 'https://reports.example/old',
            }),
            attestedTargetRow({
              code: '2330',
              firm: 'latest',
              target: 1300,
              date: '2026-05-21',
              source: 'https://reports.example/latest',
            }),
            attestedTargetRow({
              code: '2330',
              firm: 'middle',
              target: 1200,
              date: '2026-05-10',
              source: 'https://reports.example/middle',
            }),
          ],
        },
      ],
      dailyReports: [],
      researchHistory: [],
    })

    // Consensus avgTarget = (1000+1300+1200)/3 = 1166.67 (computed via
    // computeTargetConsensus). Headline value should be that average AND
    // the metadata should reflect consensus, NOT 'latest' firm name.
    expect(result.valuation.targetPrice).toBeCloseTo(1166.67, 1)
    expect(result.valuation.targetSource).toBe('consensus')
    expect(result.valuation.targetSource).not.toBe('latest')
    expect(result.valuation.targetCoverageCount).toBe(3)
    // R15 Codex+Qwen mutual-QA finding: a `targetDate` assertion here
    // would be a structural no-op false-positive lock. Both
    // `buildTargetSnapshot.targetDate` (`holdingDetailDossier.js:175-187`)
    // and `targetConsensus.latestTargetDate` (`targetConsensus.js:86`)
    // filter the SAME `dossier.targets` array via the same
    // canonical numeric predicate and sort by date desc,
    // so they always agree on the latest valid row's date. There is no
    // input shape (with shared `dossier.targets`) where the
    // `latestTargetDate ?? target.targetDate` fallback observably matters.
    // The `targetSource` assertion above is the MEANINGFUL R14 lock —
    // pre-R14 it would be `'latest'` (the firm name), post-R14 it is
    // `'consensus'`. That's the regression bisector for this fix.
  })

  // Phase 6.4 R14: single-broker consensus (coverage = 1) means
  // avgTarget === the single firm's target, so firm-level metadata is
  // still accurate and should be preserved (not overridden to 'consensus').
  it('R14: single broker row preserves firm name metadata (not promoted to consensus)', () => {
    const result = buildHoldingDetailDossier({
      now: new Date('2026-05-19T04:00:00Z'),
      code: '2330',
      holdings: [{ code: '2330', name: '台積電', qty: 10, cost: 900, price: 950, type: '股票' }],
      holdingDossiers: [
        {
          code: '2330',
          name: '台積電',
          position: { price: 950 },
          targets: [
            attestedTargetRow({ code: '2330', firm: 'firm-A', target: 1100, date: '2026-05-18' }),
          ],
        },
      ],
      dailyReports: [],
      researchHistory: [],
    })

    expect(result.valuation.targetPrice).toBe(1100)
    // Single-broker → preserve firm name (no consensus marker).
    expect(result.valuation.targetSource).toBe('firm-A')
    expect(result.valuation.targetCoverageCount).toBe(1)
  })

  it('SWEEP-4: valuation epsTtm returns null when the latest four EPS rows are not consecutive quarters', () => {
    const valuation = buildValuationSlice(
      { price: 120 },
      {
        finmind: {
          valuation: [{ date: '2026-03-31', per: 15, pbr: 2, dividendYield: 3 }],
          financials: [
            { date: '2026-03-31', quarter: '2026Q1', EPS: 2.5 },
            { date: '2025-12-31', quarter: '2025Q4', EPS: 2.4 },
            { date: '2025-06-30', quarter: '2025Q2', EPS: 2.2 },
            { date: '2025-03-31', quarter: '2025Q1', EPS: 2.1 },
          ],
        },
      },
      '2330'
    )

    expect(valuation.epsTtm).toBeNull()
  })

  // Second surface of finding #146. The consecutiveness rule above passes just as happily on four
  // quarters from 2019, and the drawer then draws a PER band off them with no hint of their age —
  // fixing only the targets mapper would have left this one printing the same stale valuation.
  it('#146: valuation epsTtm is withheld when the newest quarter is years behind `now`', () => {
    const valuation = buildValuationSlice(
      { price: 120 },
      {
        finmind: {
          valuation: [{ date: '2026-03-31', per: 15, pbr: 2, dividendYield: 3 }],
          financials: [
            { date: '2019-12-31', quarter: '2019Q4', EPS: 2.5 },
            { date: '2019-09-30', quarter: '2019Q3', EPS: 2.4 },
            { date: '2019-06-30', quarter: '2019Q2', EPS: 2.3 },
            { date: '2019-03-31', quarter: '2019Q1', EPS: 2.2 },
          ],
        },
      },
      '2330',
      { now: new Date('2026-07-30T00:00:00+08:00') }
    )

    expect(valuation.epsTtm).toBeNull()
    expect(valuation.historicalPerBand).toBeNull()
  })

  it('#146: a normal filing lag still produces a band', () => {
    const valuation = buildValuationSlice(
      { price: 120 },
      {
        finmind: {
          valuation: [{ date: '2026-03-31', per: 15, pbr: 2, dividendYield: 3 }],
          financials: [
            { date: '2026-03-31', quarter: '2026Q1', EPS: 2.5 },
            { date: '2025-12-31', quarter: '2025Q4', EPS: 2.4 },
            { date: '2025-09-30', quarter: '2025Q3', EPS: 2.3 },
            { date: '2025-06-30', quarter: '2025Q2', EPS: 2.2 },
          ],
        },
      },
      '2330',
      { now: new Date('2026-07-30T00:00:00+08:00') }
    )

    expect(valuation.epsTtm).toBeCloseTo(9.4, 6)
  })

  it('SWEEP-4: valuation epsTtm sums the latest four consecutive quarterly EPS rows', () => {
    const valuation = buildValuationSlice(
      { price: 120 },
      {
        finmind: {
          valuation: [{ date: '2026-03-31', per: 15, pbr: 2, dividendYield: 3 }],
          financials: [
            { date: '2026-03-31', quarter: '2026Q1', EPS: 2.5 },
            { date: '2025-12-31', quarter: '2025Q4', EPS: 2.4 },
            { date: '2025-09-30', quarter: '2025Q3', EPS: 2.3 },
            { date: '2025-06-30', quarter: '2025Q2', EPS: 2.2 },
            { date: '2025-03-31', quarter: '2025Q1', EPS: 2.1 },
          ],
        },
      },
      '2330'
    )

    expect(valuation.epsTtm).toBe(9.4)
  })

  // Phase 6.4 R13 (Codex R12 P2 fix): metadata mismatch. Pre-R13, when the
  // latest-by-date target row had a malformed `target` (filtered to null by
  // R12's hardened helper), `buildTargetSnapshot` still attributed
  // `targetDate`/`targetSource` to that rejected row while the value came
  // from aggregate fallback. UI showed e.g. "$1300" under "BadLatest"
  // firm name. R13 filters usable rows first so value + metadata come
  // from the same legitimate row.
  it('R13: target metadata + value come from the same row when latest is malformed (Codex R12 P2)', () => {
    const result = buildHoldingDetailDossier({
      now: new Date('2026-05-21T04:00:00Z'),
      code: '2330',
      holdings: [{ code: '2330', name: '台積電', qty: 10, cost: 900, price: 950, type: '股票' }],
      holdingDossiers: [
        {
          code: '2330',
          name: '台積電',
          position: { price: 950 },
          // Malformed latest-by-date + valid older firm + valid aggregate.
          // Pre-R13: latest row's firm/date pair with aggregate's value
          //          → "$1300" under "BadLatest" (wrong attribution).
          // R13:    malformed row filtered out → metadata + value both from
          //         the next usable row (valid firm-A).
          targets: [
            attestedTargetRow({
              code: '2330',
              firm: 'BadLatest',
              target: true,
              date: '2026-05-20',
              source: 'https://reports.example/bad',
            }), // malformed, latest by date
            attestedTargetRow({ code: '2330', firm: 'firm-A', target: 1100, date: '2026-05-18' }), // valid, older
          ],
          targetAggregate: {
            avgTarget: 1300,
            rateDate: '2026-05-15',
            firmsCount: 5,
            sourceUrl: 'https://stats.example/s',
            provenance: {
              evidenceKind: 'verified-statistic',
              sampleScope: 'synthetic',
              binding: {
                code: '2330',
                source: 'https://stats.example/s',
                asOf: '2026-05-15',
                value: 1300,
                sampleCount: 5,
              },
            },
          },
        },
      ],
      dailyReports: [],
      researchHistory: [],
    })

    // Value AND metadata both from the valid firm-A row, NOT a frankenstein
    // of aggregate value + rejected row's metadata.
    expect(result.valuation.targetPrice).toBe(1100)
    expect(result.valuation.targetSource).toBe('firm-A')
    expect(result.valuation.targetDate).toBe('2026-05-18')
    // 'BadLatest' must NOT surface anywhere.
    expect(result.valuation.targetSource).not.toBe('BadLatest')
  })

  // Phase 6.4 R13 (Qwen R12 P3-2 fix): integration-level proof of
  // targetAggregate malformed-input rejection.
  it('R13: targetAggregate malformed fields (Codex R11 P2 probe) do not mint a fake target', () => {
    const result = buildHoldingDetailDossier({
      code: '2330',
      holdings: [{ code: '2330', name: '台積電', qty: 10, cost: 900, price: 950, type: '股票' }],
      holdingDossiers: [
        {
          code: '2330',
          name: '台積電',
          position: { price: 950 },
          // No `targets[]` → force the aggregate fallback path
          targetAggregate: {
            avgTarget: [1300], // pre-R12 would mint 1300
            medianTarget: true, // pre-R12 would mint 1
            firmsCount: true, // pre-R12 would mint 1 (coverage count)
            numEst: [4], // pre-R12 would mint 4
            rateDate: '2026-05-15',
          },
        },
      ],
      dailyReports: [],
      researchHistory: [],
    })

    // All malformed aggregate fields filtered to null at the boundary.
    expect(result.valuation.targetPrice).toBeNull()
    expect(result.valuation.targetConsensus?.avgTarget ?? null).toBeNull()
  })

  it('bound verified-statistic with a malformed average does not mint a target', () => {
    const buildStat = (rawAverage) =>
      buildHoldingDetailDossier({
        now: new Date('2025-03-02T04:00:00Z'),
        code: '2330',
        holdings: [{ code: '2330', name: '台積電', qty: 10, cost: 900, price: 950, type: '股票' }],
        holdingDossiers: [
          {
            code: '2330',
            name: '合成',
            position: { price: 950 },
            targetAggregate: {
              avgTarget: rawAverage,
              firmsCount: 4,
              rateDate: '2025-03-01',
              sourceUrl: 'https://stats.example/bound',
              provenance: {
                evidenceKind: 'verified-statistic',
                sampleScope: 'synthetic',
                binding: {
                  code: '2330',
                  source: 'https://stats.example/bound',
                  asOf: '2025-03-01',
                  value: rawAverage,
                  sampleCount: 4,
                },
              },
            },
          },
        ],
        dailyReports: [],
        researchHistory: [],
      })
    expect(buildStat(true).valuation.targetPrice).toBeNull()
    expect(buildStat([77]).valuation.targetPrice).toBeNull()
    expect(buildStat({ valueOf: () => 77 }).valuation.targetPrice).toBeNull()
    expect(buildStat(new Date('2025-03-01')).valuation.targetPrice).toBeNull()
    expect(buildStat(77).valuation.targetPrice).toBe(77)
  })
  describe('verified-statistic rejects non-mirrored malformed values', () => {
    const buildStat = (rawAverage, boundAverage) =>
      buildHoldingDetailDossier({
        now: new Date('2025-03-02T04:00:00Z'),
        code: '2330',
        holdings: [{ code: '2330', name: '合成', qty: 10, cost: 900, price: 950, type: '股票' }],
        holdingDossiers: [
          {
            code: '2330',
            name: '合成',
            position: { price: 950 },
            targetAggregate: {
              avgTarget: rawAverage,
              firmsCount: 4,
              rateDate: '2025-03-01',
              sourceUrl: 'https://stats.example/non-mirrored',
              provenance: {
                evidenceKind: 'verified-statistic',
                sampleScope: 'synthetic',
                binding: {
                  code: '2330',
                  source: 'https://stats.example/non-mirrored',
                  asOf: '2025-03-01',
                  value: boundAverage,
                  sampleCount: 4,
                },
              },
            },
          },
        ],
        dailyReports: [],
        researchHistory: [],
      })

    const cases = [
      ['boolean', true, 1],
      ['array', [77], 77],
      ['valueOf object', { valueOf: () => 77 }, 77],
      ['Date', new Date('2025-03-01'), new Date('2025-03-01').getTime()],
    ]

    it.each(cases)(
      'rejects a malformed %s average with a valid numeric binding',
      (_, raw, numeric) => {
        expect(buildStat(numeric, numeric).valuation.targetPrice).toBe(numeric)
        expect(buildStat(raw, numeric).valuation.targetPrice).toBeNull()
      }
    )

    it.each(cases)(
      'rejects a malformed %s binding with a valid numeric average',
      (_, raw, numeric) => {
        expect(buildStat(numeric, numeric).valuation.targetPrice).toBe(numeric)
        expect(buildStat(numeric, raw).valuation.targetPrice).toBeNull()
      }
    )
  })

  it('R10: preserves thesis.targetPrice as valuation.thesisTargetPrice when broker targets coexist', () => {
    const result = buildHoldingDetailDossier({
      now: new Date('2026-05-03T04:00:00Z'),
      code: '2330',
      holdings: [{ code: '2330', name: '台積電', qty: 10, cost: 900, price: 950, type: '股票' }],
      holdingDossiers: [
        {
          code: '2330',
          name: '台積電',
          position: { price: 950 },
          thesis: {
            summary: 'AI 需求延續',
            targetPrice: 5000, // user planning target
            pillars: [],
          },
          // Coexisting broker target — pre-R10 would have erased thesis.
          targets: [
            attestedTargetRow({ code: '2330', firm: 'firm-X', target: 1200, date: '2026-05-02' }),
          ],
        },
      ],
      dailyReports: [],
      researchHistory: [],
    })

    // Headline collapse still picks the broker (legacy buildTargetSnapshot
    // ordering is preserved — old consumers see the same scalar):
    expect(result.valuation.targetPrice).toBe(1200)
    expect(result.valuation.targetSource).toBe('firm-X')
    // R10 fix: thesisTargetPrice surfaces the user planning target so
    // the drawer can prioritize it via its source-aware resolver.
    expect(result.valuation.thesisTargetPrice).toBe(5000)
  })

  it('normalizes pillar states into intact / wobbly / broken', () => {
    expect(normalizeHoldingDetailPillarStatus('on_track')).toBe('intact')
    expect(normalizeHoldingDetailPillarStatus('watch')).toBe('wobbly')
    expect(normalizeHoldingDetailPillarStatus('behind')).toBe('wobbly')
    expect(normalizeHoldingDetailPillarStatus('broken')).toBe('broken')
  })

  it('builds a canonical per-stock detail dossier from holdings + dossier + daily + research state', () => {
    const result = buildHoldingDetailDossier({
      // Pin the freshness clock to this fixture's implicit calibration date. fundamentals is dated
      // 2026-04-20 = exactly 90 calendar days back = the aging/stale boundary; without a fixed `now`
      // the grade flipped to 'stale' the instant the real calendar passed day 90.
      now: new Date('2026-07-19T12:00:00+08:00'),
      code: '2330',
      holdings: [{ code: '2330', name: '台積電', qty: 10, cost: 900, price: 950, type: '股票' }],
      holdingDossiers: [
        {
          code: '2330',
          name: '台積電',
          position: { price: 950 },
          thesis: {
            summary: 'AI 需求延續',
            updatedAt: '2026-04-24T08:30:00.000Z',
            pillars: [
              { id: 'p1', label: '先進製程需求', status: 'on_track', lastChecked: '2026-04-24' },
              { id: 'p2', label: 'CoWoS 產能', status: 'watch', lastChecked: '2026-04-23' },
            ],
          },
          freshness: {
            targets: 'fresh',
            fundamentals: 'aging',
          },
          fundamentals: {
            updatedAt: '2026-04-20T08:00:00.000Z',
          },
          targets: [
            attestedTargetRow({ code: '2330', firm: '元大', target: 1180, date: '2026-04-22' }),
          ],
          targetAggregate: {
            lowerBound: 900,
            upperBound: 1200,
            rateDate: '2026-04-22',
          },
          finmind: {
            valuation: [{ per: 24.5, pbr: 7.2, dividendYield: 0.021 }],
            institutional: [
              { date: '2026-04-24', foreign: 1_200_000, investment: 100_000, dealer: -80_000 },
              { date: '2026-04-23', foreign: 800_000, investment: 50_000, dealer: -20_000 },
              { date: '2026-04-22', foreign: -300_000, investment: 20_000, dealer: 10_000 },
            ],
          },
        },
      ],
      dailyReport: {
        id: 'daily-t1',
        date: '2026-04-24',
        analysisStage: 't1-confirmed',
        analysisStageLabel: '資料確認版',
        analysisStatus: 'succeeded',
        stockSignalMeta: { contractEnabled: true, targetCount: 1, validCount: 1 },
        stockBreakdownRows: [
          { code: '2330', name: '台積電', signal: '穩 · 按計畫檢查', rowKind: 'signal' },
        ],
        changes: [{ code: '2330', price: 950, changePct: 1.2, todayPnl: 128 }],
        eventAssessments: [
          {
            eventId: 'evt-1',
            title: '台積電法說後追蹤',
            summary: '台積電法說顯示先進製程需求仍穩。',
          },
        ],
        aiInsight: '2330 法說後先看先進製程與 CoWoS 動能是否延續。',
      },
      analysisHistory: [
        {
          id: 'daily-t0',
          date: '2026-04-23',
          analysisStage: 't0-preliminary',
          analysisStageLabel: '收盤快版',
          changes: [{ code: '2330', price: 940, changePct: -0.8, todayPnl: -80 }],
        },
      ],
      researchHistory: [
        {
          id: 'research-1',
          timestamp: Date.parse('2026-04-24T09:10:00.000Z'),
          title: '台積電研究',
          summary: '整體研究摘要',
          stockSummaries: [{ code: '2330', summary: '先進製程擴產節奏仍在主線上。' }],
        },
      ],
      newsEvents: [
        {
          id: 'evt-earnings',
          title: '台積電法說會',
          eventDate: '2026-04-25',
          status: 'pending',
          stocks: ['2330 台積電'],
          type: '法說',
        },
      ],
      strategyBrain: {
        lastUpdate: '2026-04-24',
        evolution: '先進製程主線穩，但要追蹤 CoWoS 產能。',
        rules: [],
        candidateRules: [],
      },
    })

    expect(result).toMatchObject({
      code: '2330',
      displayName: '台積電',
      pillarStatus: 'wobbly',
      thesis: {
        text: 'AI 需求延續',
        updatedAt: '2026-04-24T08:30:00.000Z',
      },
      valuation: {
        currentPrice: 950,
        pe: 24.5,
        pbr: 7.2,
        targetPrice: 1180,
        targetDate: '2026-04-22',
        // PR-η: bands compute as null when finmind valuation history has only 1 row
        historicalPerBand: null,
        dividendYieldPercentile: null,
        pbrBand: null,
        epsTtm: null,
      },
      latestResearchSlice: {
        headline: '台積電研究',
        summary: '先進製程擴產節奏仍在主線上。',
      },
    })

    expect(result.thesis.pillars).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ label: '先進製程需求', status: 'intact' }),
        expect.objectContaining({ label: 'CoWoS 產能', status: 'wobbly' }),
      ])
    )
    expect(result.recentDailyMentions).toHaveLength(1)
    expect(result.recentDailyMentions[0]).toMatchObject({
      date: '2026-04-24',
      reportStage: '資料確認版',
    })
    expect(result.recentDailyMentions[0].mention).toContain('收盤 950')
    expect(result.recentDailyMentions[0].mention).toContain('台積電法說顯示先進製程需求仍穩')
    expect(result.relatedEvents).toEqual([
      expect.objectContaining({
        type: 'earnings',
        date: '2026-04-25',
        label: '台積電法說會',
      }),
    ])
    expect(result.institutionalFlow).toMatchObject({
      lastUpdated: '2026-04-24',
      total5d: null,
      series: [
        { date: '2026-04-22', value: -270 },
        { date: '2026-04-23', value: 830 },
        { date: '2026-04-24', value: 1220 },
      ],
    })
    expect(result.freshness).toMatchObject({
      targets: '2026-04-22',
      fundamentals: '2026-04-20T08:00:00.000Z',
      statuses: {
        // 2026-04-22 is 88 calendar days before pinned now (2026-07-19); under the unified 90-day rule (<=90d aging, >90d stale), 88d is 'aging'.
        targets: 'aging',
        fundamentals: 'aging',
      },
    })
  })

  it('classifies owner-attested target at 90d as aging (usable) and 91d as stale (withheld)', () => {
    const pinnedNow = new Date('2026-07-19T12:00:00+08:00')
    const buildAt = (date) =>
      buildHoldingDetailDossier({
        now: pinnedNow,
        code: '2330',
        holdings: [{ code: '2330', name: '台積電', qty: 10, cost: 900, price: 950, type: '股票' }],
        holdingDossiers: [
          {
            code: '2330',
            name: '台積電',
            position: { price: 950 },
            targets: [attestedTargetRow({ code: '2330', firm: '元大', target: 1180, date })],
          },
        ],
        dailyReports: [],
        researchHistory: [],
      })

    const day90 = buildAt('2026-04-20') // exact 90 calendar days before 2026-07-19
    expect(day90.freshness.statuses.targets).toBe('aging')
    expect(day90.valuation.targetPrice).toBe(1180)

    const day91 = buildAt('2026-04-19') // exact 91 calendar days before 2026-07-19
    expect(day91.freshness.statuses.targets).toBe('stale')
    expect(day91.valuation.targetPrice).toBeNull()
  })

  it('SWEEP-38c: recent daily mention signs tiny rounded values from display precision', () => {
    const result = buildHoldingDetailDossier({
      code: '2330',
      holdings: [{ code: '2330', name: '台積電', qty: 10, cost: 900, price: 900, type: '股票' }],
      holdingDossiers: [{ code: '2330', name: '台積電', position: { price: 900 } }],
      dailyReport: {
        id: 'daily-t1',
        date: '2026-04-24',
        analysisStage: 't1-confirmed',
        analysisStageLabel: '資料確認版',
        analysisStatus: 'succeeded',
        stockSignalMeta: { contractEnabled: true, targetCount: 1, validCount: 1 },
        changes: [{ code: '2330', price: 900, changePct: -0.04, todayPnl: -0.3 }],
        aiInsight: '2330 今日收盤接近平盤。',
      },
      analysisHistory: [],
      researchHistory: [],
    })

    expect(result.recentDailyMentions[0].mention).toContain('日變動 +0.0%')
    expect(result.recentDailyMentions[0].mention).toContain('日損益 +0')
    expect(result.recentDailyMentions[0].mention).not.toContain('-0.0%')
    expect(result.recentDailyMentions[0].mention).not.toContain('-0')
  })

  it('institutionalFlow.total5d sums shares before converting to unrounded lots and matches series sum', () => {
    // PD-97 C2: sharesToLots no longer rounds per day, so 5×501 shares → 5 bars of 0.501 lots
    // and total5d = 2505 / 1000 = 2.505 lots (which rounds to +3 張 at display time in FlowBars,
    // matching the chips page instead of drifting to 5×round(0.501) = +5 張).
    const result = buildHoldingDetailDossier({
      code: '2330',
      holdings: [{ code: '2330', name: '台積電', qty: 1000, cost: 900, price: 950, type: '股票' }],
      holdingDossiers: [
        {
          code: '2330',
          name: '台積電',
          position: { qty: 1000, cost: 900, price: 950 },
          finmind: {
            institutional: [
              { date: '2026-05-04', foreign: 501, investment: 0, dealer: 0 },
              { date: '2026-05-05', foreign: 501, investment: 0, dealer: 0 },
              { date: '2026-05-06', foreign: 501, investment: 0, dealer: 0 },
              { date: '2026-05-07', foreign: 501, investment: 0, dealer: 0 },
              { date: '2026-05-08', foreign: 501, investment: 0, dealer: 0 },
            ],
          },
        },
      ],
    })
    const flow = result.institutionalFlow
    const seriesSum = flow.series.reduce((sum, row) => sum + row.value, 0)
    expect(flow.series.map((row) => row.value)).toEqual([0.501, 0.501, 0.501, 0.501, 0.501])
    expect(flow.total5d).toBeCloseTo(seriesSum, 10)
    expect(flow.total5d).toBe(2.505)
  })

  it('institutionalFlow.total5d sums integer shares before sharesToLots so [141,141,141,141,-64] stays exact 0.5 (not 0.49999999999999994)', () => {
    // sumInstitutionalWindowEntries walks newest→oldest (05-08..05-04), so placing -64 on
    // the oldest day (2026-05-04) makes per-day sharesToLots add 0.141*4 + (-0.064) =
    // 0.49999999999999994 (rounds to +0 張 instead of +1 張) if holdingDetailDossier.js:832
    // is reverted to per-day conversion.
    const result = buildHoldingDetailDossier({
      code: '2330',
      holdings: [{ code: '2330', name: '台積電', qty: 1000, cost: 900, price: 950, type: '股票' }],
      holdingDossiers: [
        {
          code: '2330',
          name: '台積電',
          position: { qty: 1000, cost: 900, price: 950 },
          finmind: {
            institutional: [
              { date: '2026-05-04', foreign: -64, investment: 0, dealer: 0 },
              { date: '2026-05-05', foreign: 141, investment: 0, dealer: 0 },
              { date: '2026-05-06', foreign: 141, investment: 0, dealer: 0 },
              { date: '2026-05-07', foreign: 141, investment: 0, dealer: 0 },
              { date: '2026-05-08', foreign: 141, investment: 0, dealer: 0 },
            ],
          },
        },
      ],
    })
    expect(result.institutionalFlow.total5d).toBe(0.5)
  })

  it('builds shareholdingFlow from the latest five existing shareholding rows', () => {
    const result = buildHoldingDetailDossier({
      code: '2330',
      holdings: [{ code: '2330', name: '台積電', qty: 10, cost: 900, price: 950, type: '股票' }],
      holdingDossiers: [
        {
          code: '2330',
          name: '台積電',
          shareholding: [
            { date: '2026-05-06', foreignShareRatio: '61.60%', foreignUpperLimitRatio: '100%' },
            { date: '2026-05-05', foreignShareRatio: 61.2, foreignUpperLimitRatio: 100 },
            { date: '2026-05-04', foreignShareRatio: 61.1, foreignUpperLimitRatio: 100 },
            { date: '2026-05-03', foreignShareRatio: 60.9, foreignUpperLimitRatio: 100 },
            { date: '2026-05-02', foreignShareRatio: 60.7, foreignUpperLimitRatio: 100 },
            { date: '2026-05-01', foreignShareRatio: 60.0, foreignUpperLimitRatio: 100 },
          ],
        },
      ],
      dailyReports: [],
      researchHistory: [],
    })

    expect(result.shareholdingFlow).toMatchObject({
      lastUpdated: '2026-05-06',
      currentForeignRatio: 61.6,
      upperLimitRatio: 100,
      proximity: 61.6,
      series: [
        { date: '2026-05-02', foreignShareRatio: 60.7 },
        { date: '2026-05-03', foreignShareRatio: 60.9 },
        { date: '2026-05-04', foreignShareRatio: 61.1 },
        { date: '2026-05-05', foreignShareRatio: 61.2 },
        { date: '2026-05-06', foreignShareRatio: 61.6 },
      ],
    })
    expect(result.shareholdingFlow.deltaForeignRatio5d).toBeCloseTo(0.9)
  })

  it('falls back to finmind.shareholding when the root shareholding slice is absent', () => {
    const result = buildHoldingDetailDossier({
      code: '2330',
      holdings: [{ code: '2330', name: '台積電', qty: 10, cost: 900, price: 950, type: '股票' }],
      holdingDossiers: [
        {
          code: '2330',
          name: '台積電',
          finmind: {
            shareholding: [
              { date: '2026-05-05', foreignShareRatio: 62, foreignUpperLimitRatio: 80 },
              { date: '2026-05-01', foreignShareRatio: 60, foreignUpperLimitRatio: 80 },
            ],
          },
        },
      ],
      dailyReports: [],
      researchHistory: [],
    })

    expect(result.shareholdingFlow).toMatchObject({
      lastUpdated: '2026-05-05',
      currentForeignRatio: 62,
      deltaForeignRatio5d: 2,
      upperLimitRatio: 80,
      proximity: 77.5,
    })
  })

  it('computes target and fundamentals freshness from parseable dates before stale presets', () => {
    const recentDate = formatDateDaysAgo(2)

    const result = buildHoldingDetailDossier({
      code: '2330',
      holdings: [{ code: '2330', name: '台積電', qty: 10, cost: 900, price: 950, type: '股票' }],
      holdingDossiers: [
        {
          code: '2330',
          name: '台積電',
          position: { price: 950 },
          freshness: {
            targets: 'stale',
            fundamentals: 'stale',
          },
          fundamentals: {
            updatedAt: recentDate,
          },
          targets: [
            attestedTargetRow({ code: '2330', firm: '元大', target: 1180, date: recentDate }),
          ],
        },
      ],
    })

    expect(result.freshness.statuses.targets).toBe('fresh')
    expect(result.freshness.statuses.fundamentals).toBe('fresh')
  })

  it('keeps unparseable target dates reference-only while preserving fundamentals fallback', () => {
    const result = buildHoldingDetailDossier({
      code: '2330',
      holdings: [{ code: '2330', name: '台積電', qty: 10, cost: 900, price: 950, type: '股票' }],
      holdingDossiers: [
        {
          code: '2330',
          name: '台積電',
          position: { price: 950 },
          freshness: {
            targets: 'stale',
            fundamentals: 'aging',
          },
          fundamentals: {
            updatedAt: 'not-a-date',
          },
          targets: [{ firm: '元大', target: 1180, date: 'not-a-date' }],
        },
      ],
    })

    expect(result.freshness.statuses.targets).toBe('unverified')
    expect(result.valuation.targetPresence).toBe('reference-only')
    expect(result.valuation.targetReferences).toHaveLength(1)
    expect(result.freshness.statuses.fundamentals).toBe('aging')
    expect(result.valuation.targetReferences[0]).toMatchObject({ value: 1180, eligible: false })
  })

  it('preserves PER percentile metadata when historical samples are insufficient', () => {
    const valuationRows = Array.from({ length: 30 }, (_, index) => ({
      date: `2026-03-${String(index + 1).padStart(2, '0')}`,
      per: 15 + index / 10,
      pbr: 2,
      dividendYield: 3,
    }))

    const result = buildHoldingDetailDossier({
      code: '2330',
      holdings: [{ code: '2330', name: '台積電', qty: 1, cost: 100, price: 120, type: '股票' }],
      holdingDossiers: [
        {
          code: '2330',
          name: '台積電',
          position: { price: 120 },
          finmind: {
            valuation: valuationRows,
          },
        },
      ],
    })

    expect(result.valuation.perPercentile).toMatchObject({
      percentile: null,
      method: 'insufficient-data',
      sampleSize: 30,
    })
  })

  it('falls back to strategy brain slice when research history has no direct entry', () => {
    const result = buildHoldingDetailDossier({
      code: '2308',
      holdings: [{ code: '2308', name: '台達電', qty: 1, cost: 320, price: 380 }],
      holdingDossiers: [{ code: '2308', name: '台達電', thesis: null }],
      strategyBrain: {
        lastUpdate: '2026-04-24',
        rules: [
          {
            id: 'brain-1',
            text: '台達電要先看 AI 電源訂單是否續強。',
            lastValidatedAt: '2026-04-24',
            evidenceRefs: [{ code: '2308', date: '2026-04-24' }],
          },
        ],
        candidateRules: [],
        evolution: '',
      },
    })

    expect(result.latestResearchSlice).toMatchObject({
      headline: '策略腦最近脈絡',
      sourceReportId: 'brain-1',
    })
    expect(result.latestResearchSlice.summary).toContain('台達電要先看 AI 電源訂單是否續強')
  })

  it('uses a current summary mention before an older full daily report', () => {
    const result = buildHoldingDetailDossier({
      code: '2330',
      holdings: [{ code: '2330', name: '台積電', qty: 1, cost: 900, price: 950 }],
      holdingDossiers: [{ code: '2330', name: '台積電' }],
      dailyReport: {
        id: 'summary-daily',
        date: '2026-04-25',
        analysisStage: 't1-confirmed',
        analysisStatus: 'partial',
        aiInsight: '2330 只有組合層摘要，個股判定尚未產出。',
        stockSignalMeta: { contractEnabled: true, targetCount: 1, validCount: 0 },
        stockBreakdownRows: [],
      },
      analysisHistory: [
        {
          id: 'full-daily',
          date: '2026-04-24',
          analysisStage: 't1-confirmed',
          analysisStatus: 'succeeded',
          aiInsight: '2330 個股判定已完成。',
          stockSignalMeta: { contractEnabled: true, targetCount: 1, validCount: 1 },
          stockBreakdownRows: [
            {
              code: '2330',
              name: '台積電',
              signal: '穩 · 按計畫檢查',
              verdict: '台積電今日維持原計畫。',
              rowKind: 'signal',
            },
          ],
        },
      ],
    })

    expect(result.recentDailyMentions).toHaveLength(2)
    expect(result.recentDailyMentions[0]).toMatchObject({ date: '2026-04-25' })
    expect(result.recentDailyMentions[0].mention).toContain('只有組合層摘要')
    expect(result.recentDailyMentions[1]).toMatchObject({ date: '2026-04-24' })
    expect(result.recentDailyMentions[1].mention).toContain('個股判定已完成')
  })

  it('walks back closeBoundarySlice per stock when the current report lacks that row', () => {
    const result = buildHoldingDetailDossier({
      code: '2330',
      holdings: [{ code: '2330', name: '台積電', qty: 1, cost: 900, price: 950 }],
      holdingDossiers: [{ code: '2330', name: '台積電' }],
      dailyReport: {
        id: 'current-report',
        date: '2026-06-18',
        stockBreakdownRows: [{ code: '2308', name: '台達電', verdict: '台達電今日維持原計畫。' }],
      },
      analysisHistory: [
        {
          id: 'prior-report',
          date: '2026-06-17',
          stockBreakdownRows: [
            {
              code: '2330.TW',
              name: '台積電',
              verdict: '台積電前一交易日收盤判定可沿用。',
              rowKind: 'ai',
            },
          ],
          analysisTrace: {
            steps: {
              fundamentalHydration: {
                byCode: {
                  2330: {
                    byMetric: {
                      revenue: { period: '2026-05', value: 1000 },
                    },
                  },
                },
              },
            },
          },
        },
      ],
    })

    expect(result.closeBoundarySlice).toMatchObject({
      date: '2026-06-17',
      isFallback: true,
      row: {
        code: '2330.TW',
        verdict: '台積電前一交易日收盤判定可沿用。',
      },
      byMetric: {
        revenue: { period: '2026-05', value: 1000 },
      },
    })
  })

  it('leaves closeBoundarySlice null when no report ever covered the stock row', () => {
    const result = buildHoldingDetailDossier({
      code: '1404',
      holdings: [{ code: '1404', name: '遠東新', qty: 1, cost: 30, price: 31 }],
      holdingDossiers: [{ code: '1404', name: '遠東新' }],
      dailyReport: {
        id: 'current-report',
        date: '2026-06-18',
        stockBreakdownRows: [{ code: '2330', name: '台積電', verdict: '台積電今日維持原計畫。' }],
      },
      analysisHistory: [
        {
          id: 'prior-report',
          date: '2026-06-17',
          stockBreakdownRows: [{ code: '2308', name: '台達電', verdict: '台達電維持原計畫。' }],
        },
      ],
    })

    expect(result.closeBoundarySlice).toBeNull()
  })

  it('maps VM news-feed records into holding drawer related events', () => {
    const result = buildHoldingDetailDossier({
      code: '2330',
      holdings: [{ code: '2330', name: '台積電', qty: 1, cost: 900, price: 950 }],
      holdingDossiers: [{ code: '2330', name: '台積電' }],
      newsEvents: [
        {
          id: 'news-feed-tsmc',
          recordType: 'news',
          eventType: 'informational',
          title: '台積電先進封裝接單升溫',
          date: '2026-05-10T07:30:00.000Z',
          source: '經濟日報',
          relatedStocks: [{ code: '2330', name: '台積電' }],
          stocks: ['台積電 2330'],
        },
      ],
    })

    expect(result.relatedEvents).toEqual([
      expect.objectContaining({
        type: 'informational',
        date: '2026-05-10T07:30:00.000Z',
        label: '台積電先進封裝接單升溫',
        source: '經濟日報',
      }),
    ])
  })

  it('returns null when the stock is not present in canonical state', () => {
    expect(buildHoldingDetailDossier({ code: '9999', holdings: [], holdingDossiers: [] })).toBe(
      null
    )
  })

  // Phase 6.7 R3 fix (Charter P4 P1 prerequisite for 3-method number-line):
  // pre-fix `buildValuationSlice` called `computeHistoricalPbrBand` without
  // `bookValuePerShare`, so the PBR band returned multiplier percentile
  // text only — no price `lowerBound/midPoint/upperBound`. R3 derives
  // book-value-per-share from the identity `BV = Price / PBR` and passes
  // it through, unlocking the price band the drawer number-line needs.
  it('R3 P4: pbrBand has price bounds (lowerBound/midPoint/upperBound) when sufficient samples', () => {
    // 100 historical PBR samples between 0.8 and 1.79.
    const valuationHistory = Array.from({ length: 100 }, (_, idx) => ({
      date: `2026-${String((idx % 12) + 1).padStart(2, '0')}-01`,
      per: 14 + idx * 0.05,
      pbr: 0.8 + idx * 0.01,
      dividendYield: 4,
    }))
    const result = buildHoldingDetailDossier({
      code: '2882',
      holdings: [{ code: '2882', name: '國泰金', qty: 100, cost: 50, price: 60, type: '股票' }],
      holdingDossiers: [
        {
          code: '2882',
          name: '國泰金',
          position: { price: 60 },
          finmind: {
            valuation: valuationHistory,
            price: [{ date: valuationHistory[0].date, close: 60 }],
          },
        },
      ],
      dailyReports: [],
      researchHistory: [],
    })
    const pbrBand = result.valuation.pbrBand
    expect(pbrBand).not.toBeNull()
    expect(pbrBand.method).toBe('historical-percentile')
    // Derived BV = 60 / 0.8 (same-day close at valuationHistory[0].date). lowerBound = BV * p20.
    // We just lock that all three bounds are finite positive numbers.
    expect(pbrBand.lowerBound).toBeGreaterThan(0)
    expect(pbrBand.midPoint).toBeGreaterThan(0)
    expect(pbrBand.upperBound).toBeGreaterThan(0)
    expect(pbrBand.lowerBound).toBeLessThan(pbrBand.midPoint)
    expect(pbrBand.midPoint).toBeLessThan(pbrBand.upperBound)
  })

  it('P-19: keeps pbrBand and yieldBand bounds null when same-day close price is missing, and constant across live prices', () => {
    const valuationHistory = Array.from({ length: 100 }, (_, idx) => ({
      date: idx === 0 ? '2026-12-23' : '2026-01-01',
      per: 14 + (idx % 20) * 0.1,
      pbr: idx === 0 ? 1.6 : 1.2 + (idx % 100) / 100,
      dividendYield: idx === 0 ? 4 : 3 + (idx % 100) / 50,
    }))
    const withoutSameDay = buildHoldingDetailDossier({
      code: '9901',
      holdings: [{ code: '9901', name: '測試甲', qty: 1000, cost: 100, price: 99, type: '股票' }],
      holdingDossiers: [
        {
          code: '9901',
          name: '測試甲',
          position: { price: 99 },
          finmind: { valuation: valuationHistory, price: [] },
        },
      ],
      dailyReports: [],
      researchHistory: [],
    })
    expect(withoutSameDay.valuation.pbrBand?.midPoint ?? null).toBeNull()
    expect(withoutSameDay.valuation.yieldBand?.midPoint ?? null).toBeNull()

    const medians = [110, 99, 121].map((px) => {
      const result = buildHoldingDetailDossier({
        code: '9901',
        holdings: [{ code: '9901', name: '測試甲', qty: 1000, cost: 100, price: px, type: '股票' }],
        holdingDossiers: [
          {
            code: '9901',
            name: '測試甲',
            position: { price: px },
            finmind: {
              valuation: valuationHistory,
              price: [{ date: '2026-12-23', close: 110 }],
            },
          },
        ],
        dailyReports: [],
        researchHistory: [],
      })
      return {
        pbrMid: result.valuation.pbrBand?.midPoint,
        yieldMid: result.valuation.yieldBand?.midPoint,
      }
    })
    expect(medians[1]).toEqual(medians[0])
    expect(medians[2]).toEqual(medians[0])
    expect(medians[0].pbrMid).toBeGreaterThan(0)
    expect(medians[0].yieldMid).toBeGreaterThan(0)
  })

  it('R3 P4: pbrBand bounds are null when current price or PBR missing (no fabrication)', () => {
    const valuationHistory = Array.from({ length: 100 }, (_, idx) => ({
      date: `2026-${String((idx % 12) + 1).padStart(2, '0')}-01`,
      per: 14 + idx * 0.05,
      pbr: 0.8 + idx * 0.01,
    }))
    // Position with no price → currentPrice null → cannot derive BV.
    const result = buildHoldingDetailDossier({
      code: '2882',
      holdings: [{ code: '2882', name: '國泰金', qty: 100, cost: 50, price: null, type: '股票' }],
      holdingDossiers: [
        {
          code: '2882',
          name: '國泰金',
          position: { price: null },
          finmind: { valuation: valuationHistory },
        },
      ],
      dailyReports: [],
      researchHistory: [],
    })
    const pbrBand = result.valuation.pbrBand
    // Percentile metadata may still be present, but price bounds must be null.
    expect(pbrBand?.lowerBound ?? null).toBeNull()
    expect(pbrBand?.midPoint ?? null).toBeNull()
    expect(pbrBand?.upperBound ?? null).toBeNull()
  })
})

describe('PD-92 · buildInstitutionalFlow 5 trading-day completeness window', () => {
  const ROWS_5 = [
    { date: '2026-11-12', foreign: 1_000_000, investment: 200_000, dealer: -50_000 },
    { date: '2026-11-11', foreign: -300_000, investment: 100_000, dealer: 20_000 },
    { date: '2026-11-10', foreign: 500_000, investment: 0, dealer: 0 },
    { date: '2026-11-09', foreign: 200_000, investment: 50_000, dealer: 10_000 },
    { date: '2026-11-06', foreign: -100_000, investment: 150_000, dealer: -30_000 },
  ]

  function buildFlow(institutional) {
    return buildHoldingDetailDossier({
      code: '2330',
      holdings: [{ code: '2330', name: '台積電', qty: 1000, cost: 900, price: 950, type: '股票' }],
      holdingDossiers: [
        {
          code: '2330',
          name: '台積電',
          position: { qty: 1000, cost: 900, price: 950 },
          finmind: { institutional },
        },
      ],
      dailyReports: [],
      researchHistory: [],
    }).institutionalFlow
  }

  it('matches pre-fix output exactly for 5 complete trading days (test 1)', () => {
    expect(buildFlow(ROWS_5)).toMatchObject({
      lastUpdated: '2026-11-12',
      total5d: 1750,
      windowDays: 5,
      presentDays: 5,
      missingDates: [],
      series: [
        { date: '2026-11-06', value: 20 },
        { date: '2026-11-09', value: 260 },
        { date: '2026-11-10', value: 500 },
        { date: '2026-11-11', value: -180 },
        { date: '2026-11-12', value: 1150 },
      ],
      foreignStreakDays: 1,
      trustStreakDays: 2,
      dealerStreakDays: -1,
      lastBuyDate: '2026-11-12',
    })
  })

  it('missing interior trading day sets total5d to null and never pulls day 6 (test 2)', () => {
    const missing1106 = [
      ...ROWS_5.slice(0, 4),
      { date: '2026-11-05', foreign: 900_000, investment: 0, dealer: 0 },
    ]
    const flow = buildFlow(missing1106)
    expect(flow.total5d).toBeNull()
    expect(flow.windowDays).toBe(5)
    expect(flow.presentDays).toBe(4)
    expect(flow.missingDates).toEqual(['2026-11-06'])
    expect(flow.series.map((row) => row.date)).toEqual([
      '2026-11-09',
      '2026-11-10',
      '2026-11-11',
      '2026-11-12',
    ])
  })

  it('blank component without official total drops that day and nulls total5d (test 3)', () => {
    const rows = ROWS_5.map((row, idx) => (idx === 2 ? { ...row, foreign: null } : row))
    const flow = buildFlow(rows)
    expect(flow.total5d).toBeNull()
    expect(flow.presentDays).toBe(4)
    expect(flow.missingDates).toEqual(['2026-11-10'])
    expect(flow.series.map((row) => row.date)).not.toContain('2026-11-10')
  })

  it('blank component with official total still completes the day using total (test 4)', () => {
    const rows = ROWS_5.map((row, idx) =>
      idx === 2 ? { ...row, foreign: null, total: 500_000 } : row
    )
    const flow = buildFlow(rows)
    expect(flow.total5d).toBe(1750)
    expect(flow.presentDays).toBe(5)
    expect(flow.missingDates).toEqual([])
  })

  it('cross-holiday and cross-year window excludes 2027-01-01 market closure (test 5)', () => {
    const rows = [
      { date: '2027-01-04', foreign: 100_000, investment: 0, dealer: 0 },
      { date: '2026-12-31', foreign: 200_000, investment: 0, dealer: 0 },
      { date: '2026-12-30', foreign: 300_000, investment: 0, dealer: 0 },
      { date: '2026-12-29', foreign: 400_000, investment: 0, dealer: 0 },
      { date: '2026-12-28', foreign: 500_000, investment: 0, dealer: 0 },
    ]
    const flow = buildFlow(rows)
    expect(flow.total5d).toBe(1500)
    expect(flow.presentDays).toBe(5)
    expect(flow.missingDates).toEqual([])
    expect(flow.series.map((row) => row.date)).toEqual([
      '2026-12-28',
      '2026-12-29',
      '2026-12-30',
      '2026-12-31',
      '2027-01-04',
    ])
  })

  it('new listing with only 3 trading days returns total5d null and 3 series entries (test 6)', () => {
    const flow = buildFlow(ROWS_5.slice(0, 3))
    expect(flow.total5d).toBeNull()
    expect(flow.windowDays).toBe(5)
    expect(flow.presentDays).toBe(3)
    expect(flow.series).toHaveLength(3)
    expect(flow.missingDates).toEqual(['2026-11-09', '2026-11-06'])
  })

  it('produces identical output regardless of input row order (test 7)', () => {
    const ordered = buildFlow(ROWS_5)
    const shuffled = buildFlow([ROWS_5[2], ROWS_5[4], ROWS_5[0], ROWS_5[3], ROWS_5[1]])
    expect(shuffled.lastUpdated).toBe(ordered.lastUpdated)
    expect(shuffled.total5d).toBe(ordered.total5d)
    expect(shuffled.series).toEqual(ordered.series)
    expect(shuffled.windowDays).toBe(ordered.windowDays)
    expect(shuffled.presentDays).toBe(ordered.presentDays)
    expect(shuffled.missingDates).toEqual(ordered.missingDates)
  })

  it('marks duplicate rows on the same date as unknown and nulls total5d', () => {
    const rows = [...ROWS_5, { date: '2026-11-10', foreign: 100_000, investment: 0, dealer: 0 }]
    const flow = buildFlow(rows)
    expect(flow.total5d).toBeNull()
    expect(flow.presentDays).toBe(4)
    expect(flow.missingDates).toEqual(['2026-11-10'])
    expect(flow.series.map((row) => row.date)).not.toContain('2026-11-10')
  })
})
