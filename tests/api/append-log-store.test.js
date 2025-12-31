import { describe, expect, it, vi } from 'vitest'

const { blobGet, blobHead, blobList, blobPut } = vi.hoisted(() => ({
  blobGet: vi.fn(),
  blobHead: vi.fn(),
  blobList: vi.fn(),
  blobPut: vi.fn(),
}))

vi.mock('../../api/_lib/vercel-blob-store.js', () => ({
  blobGet,
  blobHead,
  blobList,
  blobPut,
}))

import { createAppendLogStore, inferAppendLogKeyspaceId } from '../../api/_lib/append-log-store.js'
import {
  appendBlobJsonLine,
  getDailySnapshotLogKey,
  getRestoreRehearsalLogKey,
} from '../../api/_lib/daily-snapshot.js'
import { appendMorningNoteLog, getMorningNoteLogKey } from '../../api/_lib/morning-note.js'

function createConflictError() {
  const error = new Error('version conflict')
  error.code = 'VERSION_CONFLICT'
  return error
}

function createCasBackend({
  body = '',
  versionToken = null,
  conflictOnce = false,
  conflictBody = '',
} = {}) {
  const state = {
    body,
    versionToken,
    readCount: 0,
    writeCount: 0,
    conflictOnce,
  }

  return {
    state,
    backend: {
      async readWithVersion() {
        state.readCount += 1
        return state.versionToken == null
          ? null
          : {
              body: state.body,
              versionToken: state.versionToken,
            }
      },
      async writeIfVersion(_descriptor, nextBody, expectedVersionToken) {
        state.writeCount += 1
        if (state.conflictOnce) {
          state.conflictOnce = false
          state.body = conflictBody
          state.versionToken = 'v2'
          throw createConflictError()
        }
        if (expectedVersionToken !== state.versionToken) {
          throw createConflictError()
        }
        state.body = nextBody
        state.versionToken = `v${Number(String(state.versionToken || 'v0').slice(1)) + 1}`
        return {
          body: nextBody,
          versionToken: state.versionToken,
        }
      },
    },
  }
}

describe('api/_lib/append-log-store.js', () => {
  it('routes default Vercel operations through the blob store wrapper', async () => {
    const store = createAppendLogStore('daily_snapshot_log')
    const policy = {
      primary: 'vercel',
      shadowRead: false,
      shadowWrite: false,
    }

    blobHead.mockResolvedValueOnce({ etag: 'etag-1' })
    blobGet.mockResolvedValueOnce({
      stream: new Response('{"line":"a"}\n').body,
    })
    blobPut.mockResolvedValueOnce({ etag: 'etag-2' })
    blobList.mockResolvedValueOnce({
      blobs: [
        {
          pathname: 'logs/daily-snapshot-2026-04.jsonl',
          uploadedAt: '2026-04-25T00:00:00.000Z',
          size: 12,
        },
      ],
      cursor: null,
    })

    await expect(
      store.readWithVersion('logs/daily-snapshot-2026-04.jsonl', {
        token: 'blob-token',
        storagePolicyOverride: policy,
      })
    ).resolves.toEqual({
      body: '{"line":"a"}\n',
      versionToken: 'etag-1',
    })
    await expect(
      store.writeIfVersion('logs/daily-snapshot-2026-04.jsonl', '{"line":"b"}\n', 'etag-1', {
        token: 'blob-token',
        storagePolicyOverride: policy,
      })
    ).resolves.toMatchObject({
      key: 'logs/daily-snapshot-2026-04.jsonl',
      versionToken: 'etag-2',
    })
    await expect(
      store.list({
        token: 'blob-token',
        storagePolicyOverride: policy,
      })
    ).resolves.toEqual([
      expect.objectContaining({ key: 'logs/daily-snapshot-2026-04.jsonl', source: 'vercel' }),
    ])

    expect(blobHead).toHaveBeenCalledWith(
      'logs/daily-snapshot-2026-04.jsonl',
      expect.objectContaining({ access: 'private', token: 'blob-token' })
    )
    expect(blobGet).toHaveBeenCalledWith(
      'logs/daily-snapshot-2026-04.jsonl',
      expect.objectContaining({ access: 'private', token: 'blob-token' })
    )
    expect(blobPut).toHaveBeenCalledWith(
      'logs/daily-snapshot-2026-04.jsonl',
      '{"line":"b"}\n',
      expect.objectContaining({ access: 'private', token: 'blob-token', ifMatch: 'etag-1' })
    )
    expect(blobList).toHaveBeenCalledWith(
      expect.objectContaining({ prefix: 'logs/daily-snapshot', token: 'blob-token' })
    )
  })

  it('retries a CAS conflict and preserves the concurrently appended line', async () => {
    const { backend, state } = createCasBackend({
      body: '{"line":"a"}\n',
      versionToken: 'v1',
      conflictOnce: true,
      conflictBody: '{"line":"a"}\n{"line":"b"}\n',
    })
    const store = createAppendLogStore('daily_snapshot_log')

    const result = await store.appendLine('logs/daily-snapshot-2026-04.jsonl', '{"line":"c"}', {
      storagePolicyOverride: { primary: 'gcs', shadowRead: false, shadowWrite: false },
      gcsBackend: backend,
      retryDelayMs: 0,
    })

    expect(result.attempts).toBe(2)
    expect(state.body).toBe('{"line":"a"}\n{"line":"b"}\n{"line":"c"}\n')
    expect(state.writeCount).toBe(2)
  })

  it('fails fast after configured retries on repeated CAS conflicts', async () => {
    const store = createAppendLogStore('daily_snapshot_log')
    const backend = {
      readWithVersion: vi.fn().mockResolvedValue({ body: '', versionToken: 'v1' }),
      writeIfVersion: vi.fn().mockRejectedValue(createConflictError()),
    }

    await expect(
      store.appendLine('logs/daily-snapshot-2026-04.jsonl', '{"line":"x"}', {
        storagePolicyOverride: { primary: 'gcs', shadowRead: false, shadowWrite: false },
        gcsBackend: backend,
        maxRetries: 3,
        retryDelayMs: 0,
      })
    ).rejects.toMatchObject({ code: 'VERSION_CONFLICT' })

    expect(backend.readWithVersion).toHaveBeenCalledTimes(4)
    expect(backend.writeIfVersion).toHaveBeenCalledTimes(4)
  })

  it('uses default maxRetries as five retries after the initial attempt', async () => {
    const store = createAppendLogStore('daily_snapshot_log')
    const backend = {
      readWithVersion: vi.fn().mockResolvedValue({ body: '', versionToken: 'v1' }),
      writeIfVersion: vi.fn().mockRejectedValue(createConflictError()),
    }

    await expect(
      store.appendLine('logs/daily-snapshot-2026-04.jsonl', '{"line":"x"}', {
        storagePolicyOverride: { primary: 'gcs', shadowRead: false, shadowWrite: false },
        gcsBackend: backend,
        retryDelayMs: 0,
      })
    ).rejects.toMatchObject({ code: 'VERSION_CONFLICT' })

    expect(backend.readWithVersion).toHaveBeenCalledTimes(6)
    expect(backend.writeIfVersion).toHaveBeenCalledTimes(6)
  })

  it('succeeds when the fifth retry resolves the CAS conflict', async () => {
    const store = createAppendLogStore('daily_snapshot_log')
    const backend = {
      readWithVersion: vi.fn().mockResolvedValue({ body: '', versionToken: 'v1' }),
      writeIfVersion: vi
        .fn()
        .mockRejectedValueOnce(createConflictError())
        .mockRejectedValueOnce(createConflictError())
        .mockRejectedValueOnce(createConflictError())
        .mockRejectedValueOnce(createConflictError())
        .mockRejectedValueOnce(createConflictError())
        .mockResolvedValueOnce({ body: '{"line":"x"}\n', versionToken: 'v2' }),
    }

    const result = await store.appendLine('logs/daily-snapshot-2026-04.jsonl', '{"line":"x"}', {
      storagePolicyOverride: { primary: 'gcs', shadowRead: false, shadowWrite: false },
      gcsBackend: backend,
      retryDelayMs: 0,
    })

    expect(result.attempts).toBe(6)
    expect(backend.readWithVersion).toHaveBeenCalledTimes(6)
    expect(backend.writeIfVersion).toHaveBeenCalledTimes(6)
  })

  it('uses monthly rotation keys for Class 3 wrappers', () => {
    const now = new Date('2026-04-26T03:00:00.000Z')

    expect(getDailySnapshotLogKey(now)).toBe('logs/daily-snapshot-2026-04.jsonl')
    expect(getRestoreRehearsalLogKey(now)).toBe('logs/restore-rehearsal-2026-04.jsonl')
    expect(getMorningNoteLogKey(now)).toBe('logs/morning-note-2026-04.jsonl')
    expect(inferAppendLogKeyspaceId('logs/daily-snapshot-2026-04.jsonl')).toBe('daily_snapshot_log')
  })

  it('routes daily snapshot appends through the append-log store wrapper', async () => {
    const { backend, state } = createCasBackend()

    const result = await appendBlobJsonLine(
      'logs/daily-snapshot-2026-04.jsonl',
      { ts: '2026-04-26T00:00:00.000Z', status: 'success' },
      {
        token: 'blob-token',
        storagePolicyOverride: { primary: 'gcs', shadowRead: false, shadowWrite: false },
        gcsBackend: backend,
        retryDelayMs: 0,
      }
    )

    expect(result).toEqual({
      key: 'logs/daily-snapshot-2026-04.jsonl',
      line: '{"ts":"2026-04-26T00:00:00.000Z","status":"success"}',
    })
    expect(state.body).toBe('{"ts":"2026-04-26T00:00:00.000Z","status":"success"}\n')
  })

  it('routes morning note appends through the append-log store wrapper', async () => {
    const { backend, state } = createCasBackend()

    const result = await appendMorningNoteLog(
      { ts: '2026-04-26T00:00:00.000Z', status: 'fresh' },
      {
        token: 'blob-token',
        storagePolicyOverride: { primary: 'gcs', shadowRead: false, shadowWrite: false },
        gcsBackend: backend,
        retryDelayMs: 0,
      }
    )

    expect(result).toEqual({
      key: 'logs/morning-note-2026-04.jsonl',
      line: '{"ts":"2026-04-26T00:00:00.000Z","status":"fresh"}',
    })
    expect(state.body).toBe('{"ts":"2026-04-26T00:00:00.000Z","status":"fresh"}\n')
  })
})
