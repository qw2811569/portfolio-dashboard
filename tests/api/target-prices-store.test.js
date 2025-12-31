import { describe, expect, it, vi } from 'vitest'

import {
  readTargetPriceSnapshot,
  targetPricesStore,
  writeTargetPriceSnapshot,
} from '../../api/_lib/target-prices-store.js'
import handler from '../../api/target-prices.js'
import { buildOwnerTargetReport } from '../../src/lib/ownerTargetReport.js'
import { readTargetEligibility } from '../../src/lib/targetEligibility.js'
import { resolveOperationalTarget } from '../../src/lib/targetConsensus.js'
import { createTargetReportStore, projectTargetConflicts } from '../../src/lib/targetReportMerge.js'
import { createJsonStream } from './store-test-helpers.js'

async function readPublishedSnapshot(snapshot) {
  const read = vi.spyOn(targetPricesStore, 'read').mockResolvedValue(snapshot)
  const res = {
    setHeader: vi.fn(),
    status: vi.fn().mockReturnThis(),
    json: vi.fn(),
  }
  try {
    await handler({ method: 'GET', query: { code: snapshot.code } }, res)
    expect(res.status).toHaveBeenCalledWith(200)
    return res.json.mock.calls[0][0]
  } finally {
    read.mockRestore()
  }
}

describe('api/_lib/target-prices-store.js', () => {
  it('wires target-price snapshots to the generic singleton store', async () => {
    const putImpl = vi.fn().mockResolvedValue({ ok: true })
    const getImpl = vi.fn().mockResolvedValue({
      stream: createJsonStream({ code: '2330', targets: { coverageState: 'firm-reports' } }),
    })

    // guardStale:false = the explicit unconditional write path (blob wiring under test here; the generation
    // guard / CAS is covered in snapshot-generation.test.js). A GUARDED publish requires the GCS primary and
    // fail-closes on the default vercel primary — asserted separately below.
    await writeTargetPriceSnapshot(
      '2330',
      { code: '2330' },
      { token: 'blob-token', putImpl, guardStale: false }
    )
    const payload = await readTargetPriceSnapshot('2330', { token: 'blob-token', getImpl })

    expect(putImpl).toHaveBeenCalledWith(
      'target-prices/2330.json',
      expect.any(String),
      expect.objectContaining({ access: 'private', token: 'blob-token' })
    )
    expect(getImpl).toHaveBeenCalledWith(
      'target-prices/2330.json',
      expect.objectContaining({ access: 'private', token: 'blob-token', useCache: false })
    )
    expect(payload).toMatchObject({ code: '2330', targets: { coverageState: 'firm-reports' } })
  })

  it('A1 fail-closed: a GUARDED publish on the non-GCS (vercel) default primary throws instead of a silent unconditional write', async () => {
    // The default primary is vercel (no native CAS). A guarded production publish must NOT silently downgrade to
    // a last-writer-wins write (two overlapping writers would both "succeed", the older clobbering the newer).
    const putImpl = vi.fn().mockResolvedValue({ ok: true })
    const getImpl = vi.fn().mockResolvedValue(null) // no existing snapshot → guard proceeds to the write attempt

    await expect(
      writeTargetPriceSnapshot(
        '2330',
        { code: '2330', fetchedAt: '2026-04-15T09:00:00Z' }, // valid generation → isolates the A1 fail-closed
        { token: 'blob-token', putImpl, getImpl }
      )
    ).rejects.toThrow(/CAS.*not supported|conditional write/i)
    expect(putImpl).not.toHaveBeenCalled() // fail-closed: never wrote
  })

  it('projects legacy snapshot dates as candidates before a holding display or manual registration', async () => {
    const code = 'SYNTH'
    const today = '2026-10-12'
    const { row } = buildOwnerTargetReport(
      {
        code,
        firm: 'Example Research',
        target: 140,
        date: '2026-10-11',
        sourceUrl: 'https://example.test/report',
      },
      { today }
    )
    const legacyReport = {
      firm: 'Example Research',
      target: 120,
      date: '2026-10-11',
      sourceUrl: 'https://example.test/news',
    }
    const raw = {
      code,
      targets: { source: 'rss', reports: [legacyReport] },
      analystReports: {
        items: [
          {
            target: 120,
            date: '2026-10-11',
            publishedAt: '2026-10-11',
            url: 'https://example.test/news',
          },
          { target: 125, url: 'https://example.test/undated' },
        ],
      },
    }
    const received = await readPublishedSnapshot(raw)
    const observed = projectTargetConflicts({ code, targets: received.targets.reports })
    const dossier = projectTargetConflicts(observed, { reports: [row] })
    expect(
      readTargetEligibility(dossier, { today }).contributions.map(({ value }) => value)
    ).toEqual([140])
    expect(
      resolveOperationalTarget({ code, price: 100, asOf: today }, dossier, { today })
    ).toMatchObject({ source: 'broker', value: 140, consensus: { upside: 40 } })

    const store = createTargetReportStore({})
    expect(
      store.commitBatch([row], { observedDossiersByCode: { [code]: observed } })
    ).toMatchObject({ status: 'saved', committedCount: 1, conflicts: [] })
    expect(store.getState()[code].targetConflicts).toBeUndefined()
    expect(received.targets.reports).toEqual([
      { ...legacyReport, date: null, rawReportDate: '2026-10-11' },
    ])
    expect(received.analystReports.items[0]).toMatchObject({
      date: null,
      rawReportDate: '2026-10-11',
      publishedAt: '2026-10-11',
      url: 'https://example.test/news',
    })
    expect(received.analystReports.items[1]).toEqual({
      target: 125,
      url: 'https://example.test/undated',
      date: null,
    })
    expect(raw.targets.reports[0].date).toBe('2026-10-11')

    const mixed = await readPublishedSnapshot({
      ...raw,
      targets: { ...raw.targets, reports: [legacyReport, row] },
    })
    expect(mixed.targets.reports[1]).toEqual(row)
  })
})
