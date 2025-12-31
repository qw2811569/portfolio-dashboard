// @ts-check

import { readFile, readdir, stat, unlink } from 'node:fs/promises'
import path from 'node:path'

export const FINMIND_SERVER_CACHE_STALE_MS = 6 * 60 * 60 * 1000
export const FINMIND_SERVER_CACHE_PRUNE_STALE_MS = 7 * 24 * 60 * 60 * 1000

function isServerCacheFileName(name = '') {
  return /^api-[^/]+\.json$/u.test(String(name || ''))
}

function normalizeNow(value) {
  if (value instanceof Date && Number.isFinite(value.getTime())) return value
  return new Date()
}

async function readPayloadTimestamp(filePath) {
  try {
    const raw = await readFile(filePath, 'utf8')
    const parsed = JSON.parse(raw)
    const ts = Number(parsed?.ts)
    return Number.isFinite(ts) ? ts : null
  } catch {
    return null
  }
}

/**
 * Prune stale flat FinMind range-cache files:
 *   data/finmind-cache/api-{dataset}-{code}-{start}-{end}.json
 *
 * This deliberately ignores price-{code}.json because that family is bounded by
 * overwrite semantics. Best-effort: scan/delete failures are reported but never
 * thrown into the caller.
 *
 * @param {string} baseDir
 * @param {{ staleMs?: number, now?: Date }} [options]
 * @returns {Promise<{ deleted: string[], bytesFreed: number, failures: Array<{ file: string, error: string }> }>}
 */
export async function pruneStaleServerCache(baseDir, options = {}) {
  const now = normalizeNow(options.now)
  const staleMs =
    Number.isFinite(options.staleMs) && Number(options.staleMs) >= 0
      ? Number(options.staleMs)
      : FINMIND_SERVER_CACHE_PRUNE_STALE_MS
  /** @type {string[]} */
  const deleted = []
  /** @type {Array<{ file: string, error: string }>} */
  const failures = []
  let bytesFreed = 0
  let entries = []

  try {
    entries = await readdir(baseDir)
  } catch (error) {
    if (error?.code !== 'ENOENT') {
      failures.push({ file: baseDir, error: String(error?.message || error || '') })
    }
    return { deleted, bytesFreed, failures }
  }

  for (const name of entries) {
    if (!isServerCacheFileName(name)) continue
    const filePath = path.join(baseDir, name)
    let meta
    try {
      meta = await stat(filePath)
      if (!meta.isFile()) continue
    } catch (error) {
      failures.push({ file: name, error: String(error?.message || error || '') })
      continue
    }

    const payloadTs = await readPayloadTimestamp(filePath)
    const ageBaseMs = Number.isFinite(payloadTs) ? Number(payloadTs) : meta.mtimeMs
    if (now.getTime() - ageBaseMs <= staleMs) continue

    try {
      await unlink(filePath)
      deleted.push(name)
      bytesFreed += meta.size
    } catch (error) {
      failures.push({ file: name, error: String(error?.message || error || '') })
    }
  }

  return { deleted, bytesFreed, failures }
}

export const FINMIND_SERVER_CACHE_INTERNAL = Object.freeze({
  isServerCacheFileName,
})
