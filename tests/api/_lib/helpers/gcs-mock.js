// @ts-check

import { vi } from 'vitest'

function objectId(bucketName, key) {
  return `${bucketName}/${key}`
}

function serializePayload(payload) {
  return Buffer.from(JSON.stringify(payload))
}

function normalizeGeneration(value, fallback) {
  const generation = String(value ?? fallback ?? '').trim()
  return generation || '1'
}

export function createGcsError(kind = 'transient', message = '') {
  if (kind === 'permission') {
    const error = new Error(message || 'permission denied')
    error.code = 403
    error.status = 403
    return error
  }

  if (kind === 'unauthorized') {
    const error = new Error(message || 'unauthorized')
    error.code = 401
    error.status = 401
    return error
  }

  if (kind === 'not-found') {
    const error = new Error(message || 'not found')
    error.code = 404
    error.status = 404
    return error
  }

  if (kind === 'precondition') {
    const error = new Error(message || 'precondition failed')
    error.code = 'PRECONDITION_FAILED'
    error.status = 412
    return error
  }

  const error = new Error(message || 'service unavailable')
  error.code = 503
  error.status = 503
  return error
}

export function createGcsReadResult(payload, generation = '1') {
  return {
    body: serializePayload(payload),
    contentType: 'application/json',
    generation: String(generation),
  }
}

export function createGcsMock({ initial = [] } = {}) {
  const objects = new Map()
  const readErrors = new Map()
  let nextGeneration = 1

  function setObject(bucketName, key, payload, { generation } = {}) {
    const resolvedGeneration = normalizeGeneration(generation, nextGeneration)
    nextGeneration = Math.max(nextGeneration, Number(resolvedGeneration) + 1 || nextGeneration + 1)
    objects.set(objectId(bucketName, key), {
      body: serializePayload(payload),
      contentType: 'application/json',
      generation: resolvedGeneration,
      updatedAt: new Date().toISOString(),
    })
  }

  function setRawObject(bucketName, key, rawBody, { generation = nextGeneration } = {}) {
    const resolvedGeneration = normalizeGeneration(generation, nextGeneration)
    nextGeneration = Math.max(nextGeneration, Number(resolvedGeneration) + 1 || nextGeneration + 1)
    objects.set(objectId(bucketName, key), {
      body: Buffer.from(String(rawBody)),
      contentType: 'application/json',
      generation: resolvedGeneration,
      updatedAt: new Date().toISOString(),
    })
  }

  for (const item of initial) {
    setObject(item.bucketName, item.key, item.payload, { generation: item.generation })
  }

  function setCleanMiss(bucketName, key) {
    objects.delete(objectId(bucketName, key))
    readErrors.delete(objectId(bucketName, key))
  }

  function setReadError(bucketName, key, error) {
    readErrors.set(objectId(bucketName, key), error)
  }

  function setCorruptJson(bucketName, key, { generation } = {}) {
    setRawObject(bucketName, key, '{not-json', { generation })
  }

  function clearReadError(bucketName, key) {
    readErrors.delete(objectId(bucketName, key))
  }

  function readObject(bucketName, key) {
    const error = readErrors.get(objectId(bucketName, key))
    if (error) throw error
    const object = objects.get(objectId(bucketName, key))
    if (!object) return null
    return {
      body: Buffer.from(object.body),
      contentType: object.contentType,
      generation: object.generation,
    }
  }

  const gcsReadImpl = vi.fn(async (bucketName, key) => readObject(bucketName, key))

  const gcsReadWithVersionImpl = vi.fn(async (bucketName, key) => readObject(bucketName, key))

  const gcsWriteImpl = vi.fn(async (bucketName, key, body, opts = {}) => {
    const generation = String(nextGeneration)
    nextGeneration += 1
    objects.set(objectId(bucketName, key), {
      body: Buffer.from(String(body)),
      contentType: opts.contentType || 'application/json',
      generation,
      updatedAt: new Date().toISOString(),
    })
    return {
      bucketName,
      key,
      contentType: opts.contentType || 'application/json',
      cacheControl: opts.cacheControl || null,
      public: Boolean(opts.public),
      generation,
    }
  })

  const gcsWriteIfGenerationImpl = vi.fn(
    async (bucketName, key, body, expectedGeneration, opts = {}) => {
      const id = objectId(bucketName, key)
      const existing = objects.get(id)
      const expected = Number(expectedGeneration)

      if (!existing && expected !== 0) throw createGcsError('precondition')
      if (existing && Number(existing.generation) !== expected) throw createGcsError('precondition')

      const generation = String(nextGeneration)
      nextGeneration += 1
      objects.set(id, {
        body: Buffer.from(String(body)),
        contentType: opts.contentType || 'application/json',
        generation,
        updatedAt: new Date().toISOString(),
      })

      return {
        bucketName,
        key,
        contentType: opts.contentType || 'application/json',
        cacheControl: opts.cacheControl || null,
        public: Boolean(opts.public),
        generation,
      }
    }
  )

  const gcsListPrefixImpl = vi.fn(
    async (bucketName, prefix = '', { cursor = null, limit = 1000 } = {}) => {
      const allItems = Array.from(objects.entries())
        .map(([id, object]) => {
          const bucketPrefix = `${bucketName}/`
          if (!id.startsWith(bucketPrefix)) return null
          const key = id.slice(bucketPrefix.length)
          if (!key.startsWith(prefix)) return null
          return {
            key,
            pathname: key,
            uploadedAt: object.updatedAt,
            sizeBytes: object.body.length,
            contentType: object.contentType,
          }
        })
        .filter(Boolean)
        .sort((left, right) => left.key.localeCompare(right.key))

      const offset = cursor ? Number(cursor) : 0
      const pageItems = allItems.slice(offset, offset + limit)
      const nextCursor = offset + limit < allItems.length ? String(offset + limit) : null

      return {
        items: pageItems,
        cursor: nextCursor,
      }
    }
  )

  const gcsDeleteManyImpl = vi.fn(async (bucketName, keys = []) => {
    const deletedKeys = []
    const missingKeys = []

    for (const key of keys) {
      const id = objectId(bucketName, key)
      if (objects.has(id)) {
        objects.delete(id)
        deletedKeys.push(key)
      } else {
        missingKeys.push(key)
      }
    }

    return {
      deletedKeys,
      missingKeys,
      failedKeys: [],
    }
  })

  return {
    objects,
    setObject,
    setRawObject,
    setCleanMiss,
    setReadError,
    setCorruptJson,
    clearReadError,
    readObject,
    gcsReadImpl,
    gcsReadWithVersionImpl,
    gcsWriteImpl,
    gcsWriteIfGenerationImpl,
    gcsListPrefixImpl,
    gcsDeleteManyImpl,
  }
}

/**
 * Stand-in for `api/_lib/gcs-storage.js` (use inside `vi.mock`) whose transport calls go to
 * `holder.current` — a `createGcsMock()` — while it is set, and to the real module otherwise.
 * Lets one test route all GCS traffic, including reads by handlers that take no per-call
 * options, through a generation-checking in-memory bucket without touching other tests.
 */
export function switchableGcsStorageModule(actual, holder) {
  const route =
    (name) =>
    (...args) =>
      holder.current ? holder.current[`${name}Impl`](...args) : actual[name](...args)
  return {
    ...actual,
    gcsRead: route('gcsRead'),
    gcsReadWithVersion: route('gcsReadWithVersion'),
    gcsWrite: route('gcsWrite'),
    gcsWriteIfGeneration: route('gcsWriteIfGeneration'),
    gcsListPrefix: route('gcsListPrefix'),
    gcsDeleteMany: route('gcsDeleteMany'),
  }
}
