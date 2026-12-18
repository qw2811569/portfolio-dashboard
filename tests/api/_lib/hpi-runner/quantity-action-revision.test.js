// @ts-check
// Adapted from Claude #1384 R1 replay: real runner/store with controlled certificate states.
// This verifies downstream revision, not native TWSE transport or production request volume.
import { describe, expect, it } from 'vitest'
import { runPortfolio } from '../../../../api/_lib/hpi-runner/runner.js'
import * as store from '../../../../api/_lib/holdings-price-index-store.js'
import {
  ECONOMIC_DATES,
  createFakeGcs,
  goldenSources,
  storeOptionsFor,
  useIsolatedStore,
} from './helpers/fake-store.js'

const MODE = 'shadow'
const PID = 'golden'
const noTimers = { setInterval: () => 0, clearInterval: () => {} }
const run = (gcs, sources, targetDate, startedAt) =>
  runPortfolio({
    mode: MODE,
    pid: PID,
    targetDate,
    runId: store.runIdFrom(targetDate, startedAt),
    now: () => Date.parse(startedAt),
    storeOptions: storeOptionsFor(gcs),
    sources: sources.deps,
    timers: noTimers,
    onProgress: () => {},
  })

describe('#1384 HPI revision after bug-era incomplete certificates', () => {
  useIsolatedStore()
  it('first post-fix run revises the bug-era window', async () => {
    const gcs = createFakeGcs()
    const sources = goldenSources()
    const realCertificateFor = sources.deps.certificateFor
    let bugEra = true
    const calls = []
    sources.deps.certificateFor = async (input) => {
      calls.push(
        `${bugEra ? 'bug' : 'fixed'} ${input.code} ${input.periodStart}..${input.periodEnd}`
      )
      const result = await realCertificateFor(input)
      // bug era: the TWSE equity summary fetch fails locally → certificate status incomplete, no actions
      if (bugEra && input.code === '2330' && input.instrumentType === 'equity')
        return {
          certificate: { ...result.certificate, status: 'incomplete' },
          corporateActions: [],
        }
      return result
    }
    const r0 = await run(gcs, sources, ECONOMIC_DATES[0], '2026-09-10T00:00:00.000Z')
    const r4 = await run(gcs, sources, ECONOMIC_DATES[4], '2026-09-10T01:00:00.000Z')
    const G = gcs.read(store.headKey(MODE, PID)).planHash
    const bugRecords = ECONOMIC_DATES.slice(0, 5).map((d) =>
      gcs.read(store.observationKey(MODE, PID, G, d))
    )
    console.log('BUG-ERA r0', r0.outcome, 'r4', r4.outcome)
    console.log(
      'BUG-ERA records',
      JSON.stringify(
        bugRecords.map((r, i) => [
          ECONOMIC_DATES[i],
          r?.kind,
          JSON.stringify(r).includes('corporate_action_uncertified'),
        ])
      )
    )
    bugEra = false
    calls.length = 0
    const r5 = await run(gcs, sources, ECONOMIC_DATES[5], '2026-09-12T00:00:00.000Z')
    const head = gcs.read(store.headKey(MODE, PID))
    const plan = gcs.read(store.planKey(MODE, PID, head.planHash))
    console.log(
      'FIXED r5',
      r5.outcome,
      r5.stage,
      'head plan changed',
      head.planHash !== G,
      'stalePending',
      head.stalePending
    )
    console.log(
      'FIXED plan.revisionOf',
      JSON.stringify(
        plan.revisionOf && {
          root: plan.revisionOf.rootObservationDate,
          attempt: plan.revisionOf.attempt,
        }
      )
    )
    console.log('FIXED rows', JSON.stringify(r5.dates?.map((d) => [d.observationDate, d.stage])))
    console.log(
      'FIXED certificateFor calls for 2330',
      calls.filter((c) => c.includes(' 2330 ')).length,
      'total',
      calls.length
    )
    expect(r5.outcome).toBe('written')
    expect(r5.stage).toBe('done')
    // Both codes: scan five stored days, rebuild those five, then append day six once.
    const scan = ECONOMIC_DATES.slice(0, 5)
    const expectedDays = [...scan, ...scan, ECONOMIC_DATES[5]]
    expect(calls.map((call) => [call.split(' ')[1], call.split('..')[1]])).toEqual(
      expectedDays.flatMap((date) => ['0050', '2330'].map((code) => [code, date]))
    )
    expect(
      bugRecords.filter((r) => JSON.stringify(r).includes('corporate_action_uncertified')).length
    ).toBeGreaterThan(0)
    expect(head.planHash).not.toBe(G)
    expect(plan.revisionOf).toMatchObject({
      oldPlanHash: G,
      rootObservationDate: ECONOMIC_DATES[0],
    })
    expect(head.latestObservationDate).toBe(ECONOMIC_DATES[5])
    expect(r5.dates.map((d) => d.stage)).toEqual([
      'written',
      'written',
      'written',
      'written',
      'written',
      'written',
    ])
  })
})
