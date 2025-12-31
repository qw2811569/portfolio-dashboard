import { describe, expect, it, vi } from 'vitest'

import {
  readAnalystReportsSnapshot,
  writeAnalystReportsSnapshot,
} from '../../api/_lib/analyst-reports-store.js'

describe('api/_lib/analyst-reports-store.js', () => {
  it('keeps the public list+fetch read path and exact write key', async () => {
    const listImpl = vi.fn().mockResolvedValue({
      blobs: [{ url: 'https://blob.example/analyst-reports/2330.json' }],
    })
    const fetchImpl = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({ code: '2330', items: [] }),
    })
    const putImpl = vi.fn().mockResolvedValue({ ok: true })

    const payload = await readAnalystReportsSnapshot('2330', {
      token: 'blob-token',
      listImpl,
      fetchImpl,
    })
    // guardStale:false = the explicit unconditional write path (blob wiring under test; the generation guard /
    // CAS is covered in snapshot-generation.test.js). A GUARDED publish requires the GCS primary and fail-closes
    // on the default vercel primary — asserted separately below.
    await writeAnalystReportsSnapshot(
      '2330',
      { code: '2330' },
      { token: 'blob-token', putImpl, guardStale: false }
    )

    expect(listImpl).toHaveBeenCalledWith({
      prefix: 'analyst-reports/2330.json',
      limit: 1,
      token: 'blob-token',
    })
    expect(fetchImpl).toHaveBeenCalledWith(
      'https://blob.example/analyst-reports/2330.json',
      // RC3: the public list-fetch read is now bounded by an AbortSignal deadline.
      expect.objectContaining({ signal: expect.any(AbortSignal) })
    )
    expect(putImpl).toHaveBeenCalledWith(
      'analyst-reports/2330.json',
      expect.any(String),
      expect.objectContaining({ access: 'public', token: 'blob-token' })
    )
    expect(payload).toMatchObject({ code: '2330' })
  })

  it('A1 fail-closed: a GUARDED publish on the non-GCS (vercel) default primary throws instead of a silent unconditional write', async () => {
    const putImpl = vi.fn().mockResolvedValue({ ok: true })
    const listImpl = vi.fn().mockResolvedValue({ blobs: [] }) // no existing snapshot → guard proceeds to write attempt

    await expect(
      writeAnalystReportsSnapshot(
        '2330',
        { code: '2330', fetchedAt: '2026-04-15T09:00:00Z' }, // valid generation → isolates the A1 fail-closed
        { token: 'blob-token', putImpl, listImpl }
      )
    ).rejects.toThrow(/CAS.*not supported|conditional write/i)
    expect(putImpl).not.toHaveBeenCalled() // fail-closed: never wrote
  })

  it('stores a worker date candidate as raw data instead of an analyst report date', async () => {
    const putImpl = vi.fn().mockResolvedValue({ ok: true })
    await writeAnalystReportsSnapshot(
      'SYNTH',
      {
        items: [
          {
            target: 120,
            reportDate: '2026-10-09',
            date: '2026-10-11',
            publishedAt: '2026-10-11',
            url: 'https://example.test/news',
          },
        ],
      },
      { token: 'fixture-only', putImpl, guardStale: false }
    )
    const [item] = JSON.parse(putImpl.mock.calls[0][1]).items
    expect(item).toMatchObject({
      date: null,
      rawReportDate: '2026-10-09',
      publishedAt: '2026-10-11',
      sourceUrl: 'https://example.test/news',
    })
    expect(item).not.toHaveProperty('reportDate')
  })
})
