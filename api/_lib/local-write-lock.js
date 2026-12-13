import { createHash } from 'node:crypto'
import { setTimeout as delay } from 'node:timers/promises'
import { withLock } from './cron-lock.js'

// API and collector are separate processes. Serialize the version check AND
// atomic replacement with the same per-path lock, including competing plain writes.
export async function withLocalWriteLock(file, action) {
  const name = 'storage-' + createHash('sha256').update(file).digest('hex')
  for (let retry = 0; ; retry++) {
    try {
      return await withLock(name, { ttlMs: 120000 }, action)
    } catch (error) {
      if (error?.code !== 'ELOCKED') throw error
      if (retry >= 100) {
        throw Object.assign(new Error('Storage write lock busy', { cause: error }), {
          code: 'ESTORAGELOCK',
        })
      }
      await delay(20)
    }
  }
}
