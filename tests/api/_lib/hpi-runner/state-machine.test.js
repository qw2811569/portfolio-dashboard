import { describe, expect, it } from 'vitest'
import {
  abandonReasonFor,
  ambiguousHeadCasVerdict,
  classifyHeadEdge,
  outcomeFromRows,
  representativeOf,
  resolveLocator,
  selectAbandonTarget,
  selectRetireTarget,
  REPRESENTATIVE_ORDER,
} from '../../../../api/_lib/hpi-runner/state-machine.js'
import { OUTCOME_CLASSES } from '../../../../api/_lib/holdings-price-index-store.js'

const G = 'aa'.repeat(32)
const G1 = 'bb'.repeat(32)
const G2 = 'cc'.repeat(32)
const R = 'dd'.repeat(32)
const head = (over = {}) => ({
  planHash: G,
  latestObservationDate: '2026-06-02',
  latestRecordKind: 'candidate',
  latestRecordHash: R,
  seriesId: '0123456789abcdef',
  seriesStartDate: '2026-06-01',
  previousSeriesCount: 0,
  stalePending: false,
  updatedAt: '2026-09-13T00:00:00.000Z',
  ...over,
})

describe('hpi-runner · state machine (pure)', () => {
  it('I2: extend / mark_stale / switch are the only head edges; a regression, a stale mark without its marker, a skip-generation switch are runner bugs', () => {
    expect(
      classifyHeadEdge({
        previous: head(),
        next: head({ latestObservationDate: '2026-06-03', latestRecordHash: 'ee'.repeat(32) }),
      })
    ).toBe('extend')
    expect(
      classifyHeadEdge({ previous: head(), next: head({ stalePending: true }), markerBound: true })
    ).toBe('mark_stale')
    expect(() =>
      classifyHeadEdge({ previous: head(), next: head({ stalePending: true }), markerBound: false })
    ).toThrow(/mark_stale without/u)
    expect(() =>
      classifyHeadEdge({ previous: head(), next: head({ latestObservationDate: '2026-06-01' }) })
    ).toThrow(/neither an extension/u)
    expect(() =>
      classifyHeadEdge({
        previous: head(),
        next: head({ latestObservationDate: '2026-06-03', stalePending: true }),
      })
    ).toThrow(/neither an extension/u)
    const revision = { planHash: G1, revisionOf: { oldPlanHash: G }, supersedes: null }
    expect(
      classifyHeadEdge({ previous: head(), next: head({ planHash: G1 }), desiredPlan: revision })
    ).toBe('switch')
    expect(() =>
      classifyHeadEdge({
        previous: head(),
        next: head({ planHash: G1, stalePending: true }),
        desiredPlan: revision,
      })
    ).toThrow(/stalePending:false/u)
    expect(() =>
      classifyHeadEdge({
        previous: head({ planHash: G2 }),
        next: head({ planHash: G1 }),
        desiredPlan: revision,
      })
    ).toThrow(/predecessor/u)
    expect(classifyHeadEdge({ previous: null, next: head() })).toBe('create')
  })

  it('locator: empty → attempt 1; the max-attempt marker of the current digest is reused unless abandoned (then M+1); another digest at the max → M+1; done → runner bug; MAX_SAFE_INTEGER only bites when incrementing', () => {
    const cur = 'ff'.repeat(32)
    const other = '11'.repeat(32)
    expect(resolveLocator({ markers: [], currentDigest: cur })).toEqual({
      kind: 'create',
      attempt: 1,
    })
    const m = (scanDigest, attempt, planStatus) => ({
      scanDigest,
      attempt,
      planStatus,
      marker: { newPlanHash: G1, scanDigest, attempt },
    })
    expect(resolveLocator({ markers: [m(cur, 1, 'active')], currentDigest: cur })).toMatchObject({
      kind: 'reuse',
      attempt: 1,
      planStatus: 'active',
    })
    expect(resolveLocator({ markers: [m(cur, 1, null)], currentDigest: cur })).toMatchObject({
      kind: 'reuse',
      attempt: 1,
      planStatus: null,
    })
    expect(
      resolveLocator({
        markers: [m(cur, 2, 'abandoned'), m(other, 1, 'active')],
        currentDigest: cur,
      })
    ).toEqual({ kind: 'create', attempt: 3 })
    expect(
      resolveLocator({ markers: [m(other, 2, 'active'), m(cur, 1, 'active')], currentDigest: cur })
    ).toEqual({ kind: 'create', attempt: 3 }) // the max is another digest
    expect(
      resolveLocator({ markers: [m(cur, 1, 'active'), m(other, 1, 'active')], currentDigest: cur })
    ).toMatchObject({ kind: 'reuse', attempt: 1 }) // tie at the max: the current digest wins
    expect(() => resolveLocator({ markers: [m(cur, 1, 'done')], currentDigest: cur })).toThrow(
      /done/u
    )
    expect(() =>
      resolveLocator({ markers: [m(cur, 1, 'active'), m(cur, 1, 'active')], currentDigest: cur })
    ).toThrow(/two markers/u)
    const top = Number.MAX_SAFE_INTEGER
    expect(resolveLocator({ markers: [m(cur, top, 'active')], currentDigest: cur })).toMatchObject({
      kind: 'reuse',
      attempt: top,
    })
    expect(() =>
      resolveLocator({ markers: [m(cur, top, 'abandoned')], currentDigest: cur })
    ).toThrow(/MAX_SAFE_INTEGER/u)
    expect(() =>
      resolveLocator({ markers: [m(other, top, 'active')], currentDigest: cur })
    ).toThrow(/MAX_SAFE_INTEGER/u)
  })

  it('ambiguous head CAS: exact desired with a moved token → committed; same-plan dominated successor → committed; exact pre-CAS bytes with the same token → unknown; anything else → restart', () => {
    const pre = head()
    const desired = head({ latestObservationDate: '2026-06-03', latestRecordHash: 'ee'.repeat(32) })
    expect(
      ambiguousHeadCasVerdict({
        desired,
        pre,
        expectedToken: '4',
        readback: { payload: desired, versionToken: '5' },
      })
    ).toBe('committed')
    expect(
      ambiguousHeadCasVerdict({
        desired,
        pre,
        expectedToken: '4',
        readback: {
          payload: head({ latestObservationDate: '2026-06-04', latestRecordHash: 'ab'.repeat(32) }),
          versionToken: '6',
        },
      })
    ).toBe('committed')
    expect(
      ambiguousHeadCasVerdict({
        desired,
        pre,
        expectedToken: '4',
        readback: { payload: pre, versionToken: '4' },
      })
    ).toBe('unknown')
    expect(
      ambiguousHeadCasVerdict({
        desired,
        pre,
        expectedToken: '4',
        readback: { payload: head({ stalePending: true }), versionToken: '5' },
      })
    ).toBe('restart') // same planHash, not a successor of desired
    expect(
      ambiguousHeadCasVerdict({
        desired,
        pre,
        expectedToken: '4',
        readback: { payload: head({ planHash: G2 }), versionToken: '5' },
      })
    ).toBe('restart')
    // virtual create: absent readback with no token is unknown; a stored head is a restart unless it is exactly desired
    expect(
      ambiguousHeadCasVerdict({
        desired,
        pre: null,
        expectedToken: null,
        readback: { payload: null, versionToken: null },
      })
    ).toBe('unknown')
    expect(
      ambiguousHeadCasVerdict({
        desired,
        pre: null,
        expectedToken: null,
        readback: { payload: desired, versionToken: '1' },
      })
    ).toBe('committed')
  })

  it('repair selection: retire = first active ancestor (terminal ancestors are walked through, a dangling one is a bug); abandon = active siblings by (depth, root, digest, attempt)', () => {
    expect(
      selectRetireTarget([
        { planHash: G1, status: 'done' },
        { planHash: G2, status: 'active' },
      ])
    ).toBe(G2)
    expect(selectRetireTarget([{ planHash: G1, status: 'abandoned' }])).toBe(null)
    expect(() => selectRetireTarget([{ planHash: G1, status: undefined }])).toThrow(/dangling/u)
    const c = (over) => ({
      planHash: G1,
      status: 'active',
      depth: 1,
      rootObservationDate: '2026-06-01',
      scanDigest: 'aa',
      attempt: 1,
      ...over,
    })
    expect(
      selectAbandonTarget([
        c({ depth: 2, planHash: 'x' }),
        c({ depth: 1, attempt: 2, planHash: 'y' }),
        c({ depth: 1, attempt: 1, planHash: 'z' }),
        c({ status: 'abandoned', depth: 0, planHash: 'w' }),
      ]).planHash
    ).toBe('z')
    expect(selectAbandonTarget([])).toBe(null)
    expect(abandonReasonFor({ revisionOf: { oldPlanHash: G } })).toBe(
      'evidence_changed_mid_rebuild'
    )
    expect(abandonReasonFor({ supersedes: { oldPlanHash: G } })).toBe(
      'superseded_by_version_upgrade'
    )
    expect(() => abandonReasonFor({ revisionOf: null, supersedes: null })).toThrow(/no lineage/u)
  })

  it('representative: max class first, then the twelve-value total order (an escalated success ranks below every native class-2 outcome); rows → outcome precedence', () => {
    expect(REPRESENTATIVE_ORDER).toHaveLength(12)
    expect(new Set(REPRESENTATIVE_ORDER)).toEqual(new Set(Object.keys(OUTCOME_CLASSES)))
    expect(representativeOf([])).toEqual({ outcome: 'ok', exitCode: 0 })
    expect(
      representativeOf([
        { outcome: 'written', outcomeClass: 0 },
        { outcome: 'same_day_input_conflict', outcomeClass: 0 },
      ])
    ).toEqual({ outcome: 'same_day_input_conflict', exitCode: 0 })
    expect(
      representativeOf([
        { outcome: 'written', outcomeClass: 2 },
        { outcome: 'plan_busy', outcomeClass: 2 },
        { outcome: 'runner_bug', outcomeClass: 1 },
      ])
    ).toEqual({ outcome: 'plan_busy', exitCode: 2 })
    expect(representativeOf([{ outcome: 'written', outcomeClass: 2 }])).toEqual({
      outcome: 'written',
      exitCode: 2,
    })
    expect(outcomeFromRows([{ stage: 'same_input_noop' }, { stage: 'written' }])).toBe('written')
    expect(outcomeFromRows([{ stage: 'resumed' }, { stage: 'same_input_noop' }])).toBe('resumed')
    expect(outcomeFromRows([{ stage: 'same_input_noop' }])).toBe('same_input_noop')
    expect(outcomeFromRows([{ stage: 'written' }, { stage: 'storage_error' }])).toBe(
      'storage_unavailable'
    )
    expect(outcomeFromRows([{ stage: 'written' }, { stage: 'builder_abort' }])).toBe(
      'builder_abort'
    )
  })
})
