// @ts-check
import { describe, expect, it } from 'vitest'

import {
  buildAdjustedBenchmarkSnapshot,
  buildBenchmarkReturnSeries,
} from '../../api/_lib/benchmark-snapshots.js'

describe('0050 adjusted benchmark snapshot contract', () => {
  it('persists an ex-dividend adjusted 100→100 move as exactly 0% total return', () => {
    const snapshot = buildAdjustedBenchmarkSnapshot({
      snapshotDate: '2026-07-15',
      fetchedAt: '2026-07-15T08:00:00.000Z',
      rows: [
        { date: '2026-07-14', close: 100 },
        { date: '2026-07-15', close: 100 },
      ],
    })

    expect(snapshot).toMatchObject({
      previousDate: '2026-07-14',
      basis: 'total-return',
      inputBasis: 'adjusted',
      returnPct: 0,
    })
    expect(buildBenchmarkReturnSeries([snapshot])).toEqual([
      expect.objectContaining({
        date: '2026-07-15',
        previousDate: '2026-07-14',
        returnPct: 0,
        basis: 'total-return',
        inputBasis: 'adjusted',
      }),
    ])
  })

  it('does not admit an unlabeled legacy raw -2% snapshot into the return series', () => {
    expect(
      buildBenchmarkReturnSeries([
        {
          date: '2026-07-15',
          previousDate: '2026-07-14',
          close: 98,
          prevClose: 100,
          returnPct: -2,
        },
      ])
    ).toEqual([])
  })

  it('does not coerce a missing adjusted endpoint into a fabricated 0% return', () => {
    const snapshot = buildAdjustedBenchmarkSnapshot({
      snapshotDate: '2026-07-15',
      rows: [
        { date: '2026-07-14', close: null },
        { date: '2026-07-15', close: 100 },
      ],
    })

    expect(snapshot).toMatchObject({
      previousDate: '2026-07-14',
      prevClose: null,
      returnPct: null,
    })
    expect(buildBenchmarkReturnSeries([snapshot])).toEqual([])
  })
})
