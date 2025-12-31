// @ts-check
import { describe, expect, it, vi } from 'vitest'

import { snapshotGeneration, writeSnapshotIfNotStale } from '../../api/_lib/snapshot-generation.js'

// A store with the CAS surface: readWithVersion returns {body, versionToken}; writeIfVersion is the conditional
// (compare-and-swap) write; write is the unconditional escape hatch.
function makeCasStore({ body = null, versionToken = null } = {}) {
  return {
    readWithVersion: vi.fn().mockResolvedValue({ body, versionToken }),
    writeIfVersion: vi.fn().mockResolvedValue({ ok: true }),
    write: vi.fn().mockResolvedValue({ ok: true }),
  }
}

describe('snapshot generation CAS guard', () => {
  it('derives a generation from analystReports.fetchedAt / fetchedAt / collectedAt', () => {
    expect(snapshotGeneration({ analystReports: { fetchedAt: '2026-04-15T10:00:00Z' } })).toBe(
      Date.parse('2026-04-15T10:00:00Z')
    )
    expect(snapshotGeneration({ fetchedAt: '2026-04-15T09:00:00Z' })).toBe(
      Date.parse('2026-04-15T09:00:00Z')
    )
    expect(snapshotGeneration({ collectedAt: '2026-04-15T08:00:00Z' })).toBe(
      Date.parse('2026-04-15T08:00:00Z')
    )
    expect(Number.isNaN(snapshotGeneration(null))).toBe(true)
  })

  it('SKIPS the write when the stored snapshot is a NEWER generation (older refresh cannot clobber it)', async () => {
    const store = makeCasStore({ body: { fetchedAt: '2026-04-15T10:00:00Z' }, versionToken: '42' })

    const result = await writeSnapshotIfNotStale(
      store,
      { code: '2330' },
      { fetchedAt: '2026-04-15T09:00:00Z' } // older
    )

    expect(store.writeIfVersion).not.toHaveBeenCalled()
    expect(store.write).not.toHaveBeenCalled()
    expect(result).toMatchObject({ skipped: true, reason: 'stale-generation' })
  })

  it('writes CONDITIONALLY on the read version when the new snapshot is at least as fresh', async () => {
    const store = makeCasStore({ body: { fetchedAt: '2026-04-15T09:00:00Z' }, versionToken: '42' })

    await writeSnapshotIfNotStale(store, { code: '2330' }, { fetchedAt: '2026-04-15T11:00:00Z' })

    expect(store.writeIfVersion).toHaveBeenCalledWith(
      { code: '2330' },
      { fetchedAt: '2026-04-15T11:00:00Z' },
      '42', // the version read is threaded as the CAS precondition
      { requireNativeCas: true } // guarded production publish must fail closed on a non-CAS backend
    )
  })

  it('writes (create) with a null version when there is no existing snapshot', async () => {
    const store = makeCasStore({ body: null, versionToken: null })

    await writeSnapshotIfNotStale(store, { code: '2330' }, { fetchedAt: '2026-04-15T09:00:00Z' })

    expect(store.writeIfVersion).toHaveBeenCalledWith(
      { code: '2330' },
      expect.any(Object),
      null,
      { requireNativeCas: true } // guarded production publish must fail closed on a non-CAS backend
    )
  })

  it('RETRIES on a version conflict (concurrent write), re-reading the authoritative version', async () => {
    const store = makeCasStore({ body: { fetchedAt: '2026-04-15T09:00:00Z' }, versionToken: '42' })
    store.writeIfVersion
      .mockRejectedValueOnce(
        Object.assign(new Error('precondition failed'), {
          name: 'ConditionFailed',
          code: 'PRECONDITION_FAILED',
        })
      )
      .mockResolvedValueOnce({ ok: true })
    // On the retry, the store returns the new authoritative version.
    store.readWithVersion
      .mockResolvedValueOnce({ body: { fetchedAt: '2026-04-15T09:00:00Z' }, versionToken: '42' })
      .mockResolvedValueOnce({ body: { fetchedAt: '2026-04-15T09:30:00Z' }, versionToken: '43' })

    await writeSnapshotIfNotStale(store, { code: '2330' }, { fetchedAt: '2026-04-15T11:00:00Z' })

    // Two write attempts (conflict then success), each preceded by a fresh read of the authoritative version.
    expect(store.writeIfVersion).toHaveBeenCalledTimes(2)
    expect(store.readWithVersion).toHaveBeenCalledTimes(2)
    expect(store.writeIfVersion.mock.calls[1][2]).toBe('43') // retry used the RE-READ version
  })

  it('gives up (throws) if the retry re-read shows the stored snapshot is now fresher', async () => {
    const store = makeCasStore()
    store.readWithVersion.mockResolvedValueOnce({
      body: { fetchedAt: '2026-04-15T12:00:00Z' }, // newer than our payload
      versionToken: '43',
    })

    const result = await writeSnapshotIfNotStale(
      store,
      { code: '2330' },
      { fetchedAt: '2026-04-15T11:00:00Z' }
    )

    expect(result).toMatchObject({ skipped: true, reason: 'stale-generation' })
    expect(store.writeIfVersion).not.toHaveBeenCalled()
  })

  it('bypasses the guard (unconditional write) when guardStale:false', async () => {
    const store = makeCasStore({ body: { fetchedAt: '2026-04-15T10:00:00Z' }, versionToken: '42' })

    await writeSnapshotIfNotStale(
      store,
      { code: '2330' },
      { fetchedAt: '2026-04-15T09:00:00Z' },
      { guardStale: false }
    )

    expect(store.readWithVersion).not.toHaveBeenCalled()
    expect(store.write).toHaveBeenCalledTimes(1)
    expect(store.writeIfVersion).not.toHaveBeenCalled()
  })

  it('is FAIL-CLOSED: a version-read error throws (does not blindly overwrite unvalidated data)', async () => {
    const store = makeCasStore()
    store.readWithVersion.mockRejectedValue(new Error('gcs read failed'))

    await expect(
      writeSnapshotIfNotStale(store, { code: '2330' }, { fetchedAt: '2026-04-15T09:00:00Z' })
    ).rejects.toThrow()
    expect(store.writeIfVersion).not.toHaveBeenCalled()
  })

  it('is FAIL-CLOSED on an UNORDERABLE write: an EXISTING snapshot with an invalid generation throws', async () => {
    // The stored snapshot's fetchedAt is unparseable → we cannot prove the incoming write is not older → refuse
    // to overwrite rather than silently clobber.
    const store = makeCasStore({ body: { fetchedAt: 'not-a-date' }, versionToken: '42' })

    await expect(
      writeSnapshotIfNotStale(store, { code: '2330' }, { fetchedAt: '2026-04-15T09:00:00Z' })
    ).rejects.toThrow(/unorderable/i)
    expect(store.writeIfVersion).not.toHaveBeenCalled()
  })

  it('is FAIL-CLOSED: an INCOMING payload with no parseable generation cannot overwrite an existing snapshot', async () => {
    const store = makeCasStore({ body: { fetchedAt: '2026-04-15T09:00:00Z' }, versionToken: '42' })

    await expect(
      writeSnapshotIfNotStale(store, { code: '2330' }, { note: 'no fetchedAt/collectedAt' })
    ).rejects.toThrow(/incoming generation invalid/i)
    expect(store.writeIfVersion).not.toHaveBeenCalled()
  })

  it('is FAIL-CLOSED: an invalid incoming generation is REJECTED even as a first create (no poison state)', async () => {
    // Regression for the F4 poison bug: writing an unorderable first snapshot would make every later valid
    // refresh read an invalid stored generation and throw forever. An invalid incoming generation must be
    // rejected regardless of whether an object already exists.
    const store = makeCasStore({ body: null, versionToken: null })

    await expect(
      writeSnapshotIfNotStale(store, { code: '2330' }, { fetchedAt: 'not-a-date' })
    ).rejects.toThrow(/incoming generation invalid/i)
    expect(store.writeIfVersion).not.toHaveBeenCalled()
  })

  it('allows a first CREATE with a VALID generation when there is no existing snapshot', async () => {
    const store = makeCasStore({ body: null, versionToken: null })

    await writeSnapshotIfNotStale(store, { code: '2330' }, { fetchedAt: '2026-04-15T09:00:00Z' })

    expect(store.writeIfVersion).toHaveBeenCalledTimes(1)
  })
})
