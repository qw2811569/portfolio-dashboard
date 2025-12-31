import { mkdir, writeFile, rmdir } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { sealRawArtifact } from './valuation-raw-ledger.js'
import { B1_SCHEMA, projectHistories, rawHash, validateCalendar } from './valuation-official-b1.js'

// One durable batch owner. A crash leaves the lock for explicit recovery; no TTL
// silently steals ownership from an active process. Completed day chunks survive.
export async function runOfficialBackfill({
  collector,
  root,
  market,
  start,
  end,
  calendar,
  codes,
  absences = [],
  maxDays = Infinity,
  signal,
}) {
  if (
    !Array.isArray(codes) ||
    !codes.length ||
    (!Number.isInteger(maxDays) && maxDays !== Infinity) ||
    maxDays < 0
  )
    throw new Error('invalid-backfill-options')
  if (resolve(root) !== collector.root) throw new Error('collector-root-mismatch')
  const days = validateCalendar(calendar, market, start, end)
  await mkdir(root, { recursive: true })
  const lock = join(root, 'batch-owner.lock')
  try {
    await mkdir(lock)
  } catch (error) {
    if (error.code === 'EEXIST') throw new Error('batch-owner-locked')
    throw error
  }
  try {
    await sealRawArtifact(root, calendar.rawBytes)
    for (const absence of absences) {
      if (typeof absence.rawBytes === 'string') await sealRawArtifact(root, absence.rawBytes)
    }
    const chunks = []
    const attempts = []
    let fetchedDays = 0
    for (const day of days) {
      let cached
      try {
        cached = await collector.read(market, 'history', day.date)
      } catch (error) {
        attempts.push({ date: day.date, status: 'failed', reason: error.message })
        continue
      }
      if (day.status === 'closed') {
        if (cached) {
          chunks.push(cached)
          attempts.push({
            date: day.date,
            status: 'calendar-conflict',
            receiptId: cached.receipt.receiptId,
          })
        }
        continue
      }
      if (cached) {
        chunks.push(cached)
        attempts.push({ date: day.date, status: 'cached', receiptId: cached.receipt.receiptId })
        continue
      }
      if (signal?.aborted || fetchedDays >= maxDays) {
        attempts.push({ date: day.date, status: 'unrequested' })
        continue
      }
      fetchedDays += 1
      try {
        const chunk = await collector.fetch(market, 'history', day.date)
        chunks.push(chunk)
        attempts.push({ date: day.date, status: 'acquired', receiptId: chunk.receipt.receiptId })
      } catch (error) {
        attempts.push({ date: day.date, status: 'failed', reason: error.message })
      }
    }
    const securities = codes.map((code) => ({
      code,
      ...projectHistories({ code, market, start, end, calendar, chunks, absences }),
    }))
    const body = {
      schemaVersion: B1_SCHEMA,
      market,
      requestedRange: { start, end },
      requestedAsOf: end,
      resolvedAsOf: null,
      snapshotResolution: 'not-performed-by-B1',
      calendarVersion: calendar.version,
      calendarSource: calendar.source,
      calendarRawHash: calendar.rawHash,
      windowPolicy: 'last-240-valid',
      qualification: 'official-acquisition-only; not FinMind qualification',
      attempts,
      securities,
      coverageComplete: securities.every((security) =>
        Object.values(security.histories).every((history) => history.coverageComplete)
      ),
    }
    const bytes = JSON.stringify(body)
    const receiptId = rawHash(bytes)
    await mkdir(join(root, 'runs'), { recursive: true })
    await writeFile(join(root, 'runs', `${receiptId}.json`), bytes)
    return { receiptId, ...body }
  } finally {
    await rmdir(lock)
  }
}
