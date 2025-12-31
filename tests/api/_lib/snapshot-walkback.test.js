// @vitest-environment node

import { describe, expect, it, vi } from 'vitest'

import {
  assertNeverSnapshotWalkbackStatus,
  readLatestAvailableSnapshot,
  SnapshotValidationError,
} from '../../../api/_lib/snapshot-walkback.js'

describe('api/_lib/snapshot-walkback.js', () => {
  it('returns a resolved result for the exact-date snapshot', async () => {
    const read = vi.fn(async (date) => (date === '2026-06-14' ? { date, value: 1 } : null))

    const result = await readLatestAvailableSnapshot(read, '2026-06-14')

    expect(result).toEqual({
      status: 'resolved',
      snapshot: { date: '2026-06-14', value: 1 },
      resolvedDate: '2026-06-14',
      isFallback: false,
      scannedDates: ['2026-06-14'],
    })
    expect(read).toHaveBeenCalledTimes(1)
  })

  it('returns walkback-resolved for the latest available prior snapshot', async () => {
    const read = vi.fn(async (date) => (date === '2026-06-12' ? { date, value: 2 } : null))

    const result = await readLatestAvailableSnapshot(read, '2026-06-14', { maxBack: 5 })

    expect(result).toEqual({
      status: 'walkback-resolved',
      snapshot: { date: '2026-06-12', value: 2 },
      resolvedDate: '2026-06-12',
      isFallback: true,
      scannedDates: ['2026-06-14', '2026-06-13', '2026-06-12'],
    })
    expect(read).toHaveBeenCalledTimes(3)
  })

  it('returns window-exhausted only after the inclusive bounded scan misses every date', async () => {
    const read = vi.fn(async () => null)

    const result = await readLatestAvailableSnapshot(read, '2026-06-14', { maxBack: 2 })

    expect(result).toEqual({
      status: 'window-exhausted',
      snapshot: null,
      resolvedDate: null,
      isFallback: false,
      scannedDates: ['2026-06-14', '2026-06-13', '2026-06-12'],
    })
    expect(read).toHaveBeenCalledTimes(3)
  })

  it('returns invalid-request and does not scan when endDate is malformed', async () => {
    const read = vi.fn(async () => ({ ok: true }))

    const result = await readLatestAvailableSnapshot(read, 'not-a-date')

    expect(result).toEqual({
      status: 'invalid-request',
      snapshot: null,
      resolvedDate: null,
      isFallback: false,
      scannedDates: [],
      requestedDate: 'not-a-date',
    })
    expect(read).not.toHaveBeenCalled()
  })

  it.each(['2026-02-29', '2026-02-31', '2026-13-01', '2026-00-05', '2026-01-32', '2026-04-31'])(
    'round-trip rejects impossible endDate %s as invalid-request',
    async (badDate) => {
      const read = vi.fn(async () => ({ ok: true }))

      const result = await readLatestAvailableSnapshot(read, badDate)

      expect(result).toEqual({
        status: 'invalid-request',
        snapshot: null,
        resolvedDate: null,
        isFallback: false,
        scannedDates: [],
        requestedDate: badDate,
      })
      expect(read).not.toHaveBeenCalled()
    }
  )

  it('still accepts a valid leap-day and month boundary', async () => {
    const read = vi.fn(async (date) => (date === '2024-02-29' ? { date, ok: true } : null))

    const result = await readLatestAvailableSnapshot(read, '2024-02-29')

    expect(result.status).toBe('resolved')
    expect(result.resolvedDate).toBe('2024-02-29')
    expect(read).toHaveBeenCalledWith('2024-02-29')
  })

  it('returns read-error on the first candidate and stops without reading older dates', async () => {
    const cause = new Error('primary storage unavailable')
    cause.code = 'GCS_DOWN'
    const read = vi.fn(async () => {
      throw cause
    })

    const result = await readLatestAvailableSnapshot(read, '2026-06-14', { maxBack: 2 })

    expect(result).toEqual({
      status: 'read-error',
      snapshot: null,
      resolvedDate: null,
      isFallback: false,
      failedDate: '2026-06-14',
      scannedDates: ['2026-06-14'],
      errorCode: 'SNAPSHOT_READ_ERROR',
      cause,
    })
    expect(read).toHaveBeenCalledTimes(1)
    expect(read).not.toHaveBeenCalledWith('2026-06-13')
  })

  it('returns read-error at a middle candidate and does not continue to an older hit', async () => {
    const cause = new Error('snapshot read failed')
    const read = vi.fn(async (date) => {
      if (date === '2026-06-13') throw cause
      if (date === '2026-06-12') return { date, shouldNotResolve: true }
      return null
    })

    const result = await readLatestAvailableSnapshot(read, '2026-06-14', { maxBack: 2 })

    expect(result).toEqual({
      status: 'read-error',
      snapshot: null,
      resolvedDate: null,
      isFallback: false,
      failedDate: '2026-06-13',
      scannedDates: ['2026-06-14', '2026-06-13'],
      errorCode: 'SNAPSHOT_READ_ERROR',
      cause,
    })
    expect(read).toHaveBeenCalledTimes(2)
    expect(read).not.toHaveBeenCalledWith('2026-06-12')
  })

  it('preserves a non-Error throw as the read-error cause', async () => {
    const read = vi.fn(async () => {
      throw 'blob unavailable'
    })

    const result = await readLatestAvailableSnapshot(read, '2026-06-14', { maxBack: 2 })

    expect(result).toMatchObject({
      status: 'read-error',
      snapshot: null,
      resolvedDate: null,
      isFallback: false,
      failedDate: '2026-06-14',
      scannedDates: ['2026-06-14'],
      errorCode: 'SNAPSHOT_READ_ERROR',
      cause: 'blob unavailable',
    })
    expect(read).toHaveBeenCalledTimes(1)
  })

  it('returns invalid-snapshot for SnapshotValidationError and never degrades it to exhaustion', async () => {
    const cause = new SnapshotValidationError('prices payload is corrupt', {
      code: 'INVALID_CLOSE_PRICE_SNAPSHOT',
      date: '2026-06-13',
    })
    const read = vi.fn(async (date) => {
      if (date === '2026-06-13') throw cause
      if (date === '2026-06-12') return { date, shouldNotResolve: true }
      return null
    })

    const result = await readLatestAvailableSnapshot(read, '2026-06-14', { maxBack: 2 })

    expect(result).toEqual({
      status: 'invalid-snapshot',
      snapshot: null,
      resolvedDate: null,
      isFallback: false,
      failedDate: '2026-06-13',
      scannedDates: ['2026-06-14', '2026-06-13'],
      errorCode: 'INVALID_CLOSE_PRICE_SNAPSHOT',
      cause,
    })
    expect(cause).toMatchObject({
      name: 'SnapshotValidationError',
      code: 'INVALID_CLOSE_PRICE_SNAPSHOT',
      date: '2026-06-13',
    })
    expect(read).toHaveBeenCalledTimes(2)
    expect(read).not.toHaveBeenCalledWith('2026-06-12')
  })

  it('keeps a non-function readFn as a programmer TypeError', async () => {
    await expect(readLatestAvailableSnapshot(null, '2026-06-14')).rejects.toThrow(
      'readFn must be a function'
    )
  })

  it('keeps invalid maxBack as a programmer RangeError, even with an invalid request date', async () => {
    const read = vi.fn(async () => null)

    await expect(readLatestAvailableSnapshot(read, 'not-a-date', { maxBack: -1 })).rejects.toThrow(
      'maxBack must be a non-negative number'
    )
    expect(read).not.toHaveBeenCalled()
  })

  it('assertNever rejects an unknown future status instead of silently defaulting', () => {
    expect(() => assertNeverSnapshotWalkbackStatus('future-status', 'unit-test')).toThrow(
      '[unit-test] unexpected snapshot walkback status: future-status'
    )
  })
})
