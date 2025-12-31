// @ts-check
// PR-HPI-3e · head reducer witnesses (§3.5 series rule; §3.7 A extend / switch proofs)
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { RunnerBug } from '../../../../api/_lib/hpi-runner/state-machine.js'
import { headAfterRecord, reduceGeneration } from '../../../../api/_lib/hpi-runner/head.js'
import { virtualHead } from '../../../../api/_lib/holdings-price-index-store.js'

const chain = JSON.parse(
  readFileSync(path.join(process.cwd(), 'tests/fixtures/hpi/golden-chain-30d-v1.json'), 'utf8')
)
const records = chain.observations.map((o) => o.expectedRecord)
const PLAN = 'ab'.repeat(32)
const NOW = '2026-09-13T00:00:00.000Z'
const rejected = (observationDate) => ({
  kind: 'rejected',
  inputHash: 'cd'.repeat(32),
  recordHash: 'ef'.repeat(32),
  payload: {
    observationDate,
    reason: 'holdings_missing',
    codeDetails: [],
    globalDetail: null,
    coverage: {},
  },
})

describe('hpi-runner/head · the observation-chain reducer', () => {
  it('a seed candidate starts the series on a virtual head; linked candidates extend it; the fold over 30 golden days lands on the last record', () => {
    const h1 = headAfterRecord(virtualHead(PLAN), records[0], NOW)
    expect(h1).toEqual({
      planHash: PLAN,
      latestObservationDate: '2026-06-01',
      latestRecordKind: 'candidate',
      latestRecordHash: records[0].recordHash,
      seriesId: records[0].payload.seriesId,
      seriesStartDate: '2026-06-01',
      previousSeriesCount: 0,
      stalePending: false,
      updatedAt: NOW,
    })
    const h2 = headAfterRecord(h1, records[1], NOW)
    expect(h2.seriesId).toBe(records[0].payload.seriesId)
    expect(h2.seriesStartDate).toBe('2026-06-01')
    expect(h2.latestObservationDate).toBe('2026-06-02')
    const folded = reduceGeneration({ planHash: PLAN, supersedes: null }, records, NOW)
    expect(folded.latestObservationDate).toBe(chain.economicDates[29])
    expect(folded.latestRecordHash).toBe(records[29].recordHash)
    expect(folded.previousSeriesCount).toBe(0)
  })

  it('a rejected record keeps the series fields; a later seed counts the previous series; supersedes seeds the count', () => {
    const h1 = headAfterRecord(virtualHead(PLAN), records[0], NOW)
    const h2 = headAfterRecord(h1, rejected('2026-06-02'), NOW)
    expect(h2).toMatchObject({
      latestRecordKind: 'rejected',
      seriesId: h1.seriesId,
      seriesStartDate: '2026-06-01',
      previousSeriesCount: 0,
    })
    // a new seed on 06-03 (previousDate null) starts series 2
    const seed2 = {
      ...records[0],
      payload: { ...records[0].payload, observationDate: '2026-06-03', seriesId: 'f'.repeat(16) },
    }
    const h3 = headAfterRecord(h2, seed2, NOW)
    expect(h3).toMatchObject({
      seriesId: 'f'.repeat(16),
      seriesStartDate: '2026-06-03',
      previousSeriesCount: 1,
    })
    const upgraded = reduceGeneration(
      { planHash: PLAN, supersedes: { oldPlanHash: 'cd'.repeat(32), previousSeriesCount: 4 } },
      [records[0]],
      NOW
    )
    expect(upgraded.previousSeriesCount).toBe(4)
    // a rejected first record: no series yet
    const onlyRejected = reduceGeneration(
      { planHash: PLAN, supersedes: null },
      [rejected('2026-06-01')],
      NOW
    )
    expect(onlyRejected).toMatchObject({
      latestRecordKind: 'rejected',
      seriesId: null,
      seriesStartDate: null,
    })
  })

  it('a record that does not extend the head, or a linked record in another series, is a runner bug', () => {
    // a linked record cannot land on a virtual head (no series yet)
    expect(() => headAfterRecord(virtualHead(PLAN), records[1], NOW)).toThrow(RunnerBug)
    const h1 = headAfterRecord(headAfterRecord(virtualHead(PLAN), records[0], NOW), records[1], NOW)
    expect(() => headAfterRecord(h1, records[0], NOW)).toThrow(RunnerBug)
    expect(() => headAfterRecord(h1, records[1], NOW)).toThrow(RunnerBug)
    const foreign = { ...records[2], payload: { ...records[2].payload, seriesId: 'f'.repeat(16) } }
    expect(() => headAfterRecord(h1, foreign, NOW)).toThrow(/carries series/u)
  })
})
