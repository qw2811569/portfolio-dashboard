// @ts-check

import fsPromises from 'node:fs/promises'
import path from 'node:path'
import {
  LOCAL_ACTIVITY_PERSIST_PATH,
  LOCAL_ACTIVITY_RETENTION_MS,
  LOCAL_ACTIVITY_TTL_MS,
  LOCAL_ACTIVITY_WRITE_DEBOUNCE_MS,
} from './config.mjs'
import { localActivity, mutableState } from './state.mjs'
import { log } from './logging.mjs'

export function pruneLocalActivity(now = Date.now()) {
  for (const [agent, entry] of localActivity.entries()) {
    if (!entry?.timestamp || now - entry.timestamp >= LOCAL_ACTIVITY_RETENTION_MS) {
      localActivity.delete(agent)
    }
  }
}

export function serializeLocalActivity({ includeStale = false } = {}) {
  const now = Date.now()
  pruneLocalActivity(now)
  return Array.from(localActivity.values())
    .filter((entry) => includeStale || now - entry.timestamp < LOCAL_ACTIVITY_TTL_MS)
    .sort((a, b) => b.timestamp - a.timestamp)
}

export function recordLocalActivity({ agent, status = 'unknown', message = '', timestamp = Date.now(), host = 'unknown' }) {
  localActivity.set(agent, {
    agent,
    status,
    message,
    timestamp,
    host,
  })
  scheduleLocalActivityPersist()
}

export async function persistLocalActivity() {
  if (mutableState.localActivityPersistDisabled) return
  pruneLocalActivity()
  const dir = path.dirname(LOCAL_ACTIVITY_PERSIST_PATH)
  const payload = JSON.stringify(serializeLocalActivity({ includeStale: true }), null, 2)
  try {
    await fsPromises.mkdir(dir, { recursive: true })
    await fsPromises.writeFile(LOCAL_ACTIVITY_PERSIST_PATH, payload, 'utf-8')
  } catch (error) {
    if (error?.code === 'ENOSPC') {
      mutableState.localActivityPersistDisabled = true
      log(`ERROR localActivity persist disabled after ENOSPC: ${error.message}`)
      console.error(`[Agent Bridge] localActivity persist disabled after ENOSPC: ${error.message}`)
      return
    }
    log(`WARN localActivity persist failed: ${error.message}`)
  }
}

export function scheduleLocalActivityPersist() {
  if (mutableState.localActivityPersistDisabled) return
  if (mutableState.localActivityPersistTimer) clearTimeout(mutableState.localActivityPersistTimer)
  mutableState.localActivityPersistTimer = setTimeout(() => {
    mutableState.localActivityPersistTimer = null
    mutableState.localActivityPersistPromise = persistLocalActivity()
      .finally(() => { mutableState.localActivityPersistPromise = null })
  }, LOCAL_ACTIVITY_WRITE_DEBOUNCE_MS)
}

export async function flushLocalActivityPersist() {
  if (mutableState.localActivityPersistDisabled) return
  if (mutableState.localActivityPersistTimer) {
    clearTimeout(mutableState.localActivityPersistTimer)
    mutableState.localActivityPersistTimer = null
    mutableState.localActivityPersistPromise = persistLocalActivity()
      .finally(() => { mutableState.localActivityPersistPromise = null })
  }
  if (mutableState.localActivityPersistPromise) await mutableState.localActivityPersistPromise
}

export async function backupCorruptedLocalActivityFile() {
  const backupPath = `${LOCAL_ACTIVITY_PERSIST_PATH}.corrupted-${Date.now()}`
  await fsPromises.rename(LOCAL_ACTIVITY_PERSIST_PATH, backupPath)
  log(`ERROR localActivity corrupted file backed up to ${backupPath}`)
  return backupPath
}

export async function loadLocalActivity() {
  try {
    const raw = await fsPromises.readFile(LOCAL_ACTIVITY_PERSIST_PATH, 'utf-8')
    const parsed = JSON.parse(raw)
    if (!Array.isArray(parsed)) {
      throw Object.assign(new Error('expected array'), { code: 'EBADJSON' })
    }
    const now = Date.now()
    for (const entry of parsed) {
      if (!entry || typeof entry !== 'object' || !entry.agent) continue
      const timestamp = typeof entry.timestamp === 'number' ? entry.timestamp : now
      if (now - timestamp >= LOCAL_ACTIVITY_RETENTION_MS) continue
      localActivity.set(entry.agent, {
        agent: entry.agent,
        status: entry.status || 'unknown',
        message: entry.message || '',
        timestamp,
        host: entry.host || 'unknown',
      })
    }
    log(`Local activity restored: ${localActivity.size}`)
  } catch (error) {
    if (error?.code === 'ENOENT') {
      log('Local activity restore: no persisted file, starting empty')
      return
    }
    if (error instanceof SyntaxError || error?.code === 'EBADJSON') {
      localActivity.clear()
      try {
        await backupCorruptedLocalActivityFile()
      } catch (backupError) {
        log(`WARN localActivity corrupted backup failed: ${backupError.message}`)
      }
      log('Local activity restore: starting with empty map after corrupted file')
      return
    }
    log(`WARN localActivity restore failed: ${error.message}`)
  }
}

export function registerShutdownFlush(signal) {
  process.once(signal, () => {
    if (mutableState.isShuttingDown) return
    mutableState.isShuttingDown = true
    flushLocalActivityPersist()
      .catch((error) => log(`WARN localActivity flush failed on ${signal}: ${error.message}`))
      .finally(() => process.exit(0))
  })
}
