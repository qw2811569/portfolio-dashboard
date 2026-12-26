// @ts-check

import { createHash, randomUUID } from 'node:crypto'
import { chmod, mkdir, readdir, readFile, rename, stat, unlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'

const PRIVATE_FILE_MODE = 0o600
const PRIVATE_DIR_MODE = 0o700
const ensuredDataDirPerms = new Set()
const tightenedWriteDirs = new Set()

export function createLocalCorruptError(filePath, error, loggerPrefix = 'hybrid-store') {
  const corrupt = new Error(`[${loggerPrefix}] local JSON is corrupt for ${filePath}`)
  corrupt.name = 'LocalCorruptError'
  corrupt.code = 'LOCAL_CORRUPT'
  corrupt.cause = error
  return corrupt
}

function normalizePathKey(value, { allowEmpty = false, loggerPrefix = 'local-json-store' } = {}) {
  const normalized = String(value || '')
    .trim()
    .replace(/^\/+/, '')
    .replace(/\\/g, '/')

  if (!normalized && !allowEmpty) {
    throw new Error(`[${loggerPrefix}] local key is required`)
  }

  const parts = normalized.split('/').filter(Boolean)
  if (parts.some((part) => part === '.' || part === '..')) {
    throw new Error(`[${loggerPrefix}] local key must not contain "." or "..": ${value}`)
  }

  return normalized
}

function assertInsideRoot(rootPath, targetPath, loggerPrefix = 'local-json-store') {
  const relative = path.relative(rootPath, targetPath)
  if (relative && (relative.startsWith('..') || path.isAbsolute(relative))) {
    throw new Error(`[${loggerPrefix}] local path escapes dataDir: ${targetPath}`)
  }
}

export function serializeJsonPayload(payload) {
  return JSON.stringify(payload, null, 2)
}

export function createLocalVersionToken(raw) {
  return `local:${createHash('sha256').update(raw).digest('hex')}`
}

function shouldSkipDirectoryTighten(dirPath) {
  const resolved = path.resolve(dirPath)
  return (
    resolved === path.parse(resolved).root ||
    resolved === path.resolve(tmpdir()) ||
    resolved === path.resolve(process.cwd())
  )
}

async function chmodPathBestEffort(
  targetPath,
  mode,
  {
    logger = console,
    loggerPrefix = 'local-json-store',
    chmodImpl = chmod,
    suppressMissing = false,
  } = {}
) {
  try {
    await chmodImpl(targetPath, mode)
  } catch (error) {
    if (suppressMissing && error?.code === 'ENOENT') return
    logger.warn?.(
      `[${loggerPrefix}] local chmod ${mode.toString(8)} failed for ${targetPath}:`,
      error
    )
  }
}

async function tightenWriteDirectoryPermsOnce(
  dirPath,
  { logger = console, loggerPrefix = 'local-json-store', chmodImpl = chmod } = {}
) {
  const resolved = path.resolve(dirPath)
  if (shouldSkipDirectoryTighten(resolved)) return
  if (tightenedWriteDirs.has(resolved)) return
  tightenedWriteDirs.add(resolved)
  await chmodPathBestEffort(resolved, PRIVATE_DIR_MODE, { logger, loggerPrefix, chmodImpl })
}

export async function ensureDataDirPerms(
  dataDir,
  {
    logger = console,
    loggerPrefix = 'local-json-store',
    chmodImpl = chmod,
    readdirImpl = readdir,
  } = {}
) {
  const normalizedDataDir = String(dataDir || '').trim()
  if (!normalizedDataDir) {
    return {
      status: 'skipped',
      dataDir: null,
    }
  }

  const rootPath = path.resolve(normalizedDataDir)
  if (ensuredDataDirPerms.has(rootPath)) {
    return {
      status: 'already-ensured',
      dataDir: rootPath,
    }
  }
  ensuredDataDirPerms.add(rootPath)

  tightenedWriteDirs.add(rootPath)
  await chmodPathBestEffort(rootPath, PRIVATE_DIR_MODE, {
    logger,
    loggerPrefix,
    chmodImpl,
    suppressMissing: true,
  })

  let entries = []
  try {
    entries = await readdirImpl(rootPath, { withFileTypes: true })
  } catch (error) {
    if (error?.code !== 'ENOENT') {
      logger.warn?.(`[${loggerPrefix}] local data dir scan failed for ${rootPath}:`, error)
    }
    return {
      status: 'ensured',
      dataDir: rootPath,
    }
  }

  for (const entry of entries) {
    if (!entry.isDirectory()) continue
    const childPath = path.join(rootPath, entry.name)
    if (shouldSkipDirectoryTighten(childPath)) continue
    tightenedWriteDirs.add(path.resolve(childPath))
    await chmodPathBestEffort(childPath, PRIVATE_DIR_MODE, { logger, loggerPrefix, chmodImpl })
  }

  return {
    status: 'ensured',
    dataDir: rootPath,
  }
}

export function tagLocalWriteError(error, { filePath } = {}) {
  if (error && typeof error === 'object' && error.code === 'ENOSPC') {
    error.isDiskFull = true
    error.diskFull = true
    error.storageFailureReason = 'disk-full'
    error.localWritePath = filePath || null
  }
  return error
}

export function createFlatDataPathResolver(dataDir) {
  const normalizedDataDir = String(dataDir || '').trim()
  if (!normalizedDataDir) {
    throw new Error('[hybrid-store] dataDir is required for createFlatDataPathResolver')
  }
  void ensureDataDirPerms(path.resolve(normalizedDataDir))

  return function resolveFlatDataPath(key = '') {
    return path.join(
      normalizedDataDir,
      String(key || '')
        .trim()
        .replace(/\//g, '__')
    )
  }
}

export function createNestedDataPathResolver(dataDir) {
  const normalizedDataDir = String(dataDir || '').trim()
  if (!normalizedDataDir) {
    throw new Error('[local-json-store] dataDir is required for createNestedDataPathResolver')
  }

  const rootPath = path.resolve(normalizedDataDir)
  void ensureDataDirPerms(rootPath)

  return function resolveNestedDataPath(key = '') {
    const normalizedKey = normalizePathKey(key, {
      allowEmpty: true,
      loggerPrefix: 'local-json-store',
    })
    if (!normalizedKey) return rootPath

    const targetPath = path.resolve(rootPath, normalizedKey)
    assertInsideRoot(rootPath, targetPath, 'local-json-store')
    return targetPath
  }
}

export async function readTextFileWithVersion(
  filePath,
  { logger = console, loggerPrefix = 'local-json-store' } = {}
) {
  try {
    const rawBody = await readFile(filePath, 'utf8')
    return {
      rawBody,
      versionToken: createLocalVersionToken(rawBody),
    }
  } catch (error) {
    if (error?.code === 'ENOENT') return null
    logger.warn?.(`[${loggerPrefix}] local read failed for ${filePath}:`, error)
    throw error
  }
}

export async function readJsonFileWithVersion(
  filePath,
  { logger = console, loggerPrefix = 'hybrid-store' } = {}
) {
  const result = await readTextFileWithVersion(filePath, { logger, loggerPrefix })
  if (!result) return null

  try {
    return {
      payload: JSON.parse(result.rawBody),
      rawBody: result.rawBody,
      versionToken: result.versionToken,
    }
  } catch (error) {
    throw createLocalCorruptError(filePath, error, loggerPrefix)
  }
}

export async function readJsonFile(filePath, options = {}) {
  const result = await readJsonFileWithVersion(filePath, options)
  return result?.payload ?? null
}

export async function writeTextFile(
  filePath,
  rawBody,
  {
    logger = console,
    loggerPrefix = 'local-json-store',
    mkdirImpl = mkdir,
    writeFileImpl = writeFile,
    renameImpl = rename,
    unlinkImpl = unlink,
    chmodImpl = chmod,
  } = {}
) {
  const body = String(rawBody ?? '')
  const tmpPath = `${filePath}.${process.pid}.${randomUUID()}.tmp`

  try {
    const parentDir = path.dirname(filePath)
    await mkdirImpl(parentDir, { recursive: true, mode: PRIVATE_DIR_MODE })
    await tightenWriteDirectoryPermsOnce(parentDir, { logger, loggerPrefix, chmodImpl })
    await writeFileImpl(tmpPath, body, { encoding: 'utf8', mode: PRIVATE_FILE_MODE })
    await chmodPathBestEffort(tmpPath, PRIVATE_FILE_MODE, { logger, loggerPrefix, chmodImpl })
    await renameImpl(tmpPath, filePath)
    return {
      status: 'written',
      filePath,
      versionToken: createLocalVersionToken(body),
    }
  } catch (error) {
    await unlinkImpl(tmpPath).catch(() => {})
    const taggedError = tagLocalWriteError(error, { filePath })
    logger.warn?.(`[${loggerPrefix}] local write failed for ${filePath}:`, taggedError)
    throw taggedError
  }
}

export async function writeJsonFile(filePath, payload, options = {}) {
  return writeTextFile(filePath, serializeJsonPayload(payload), options)
}

/**
 * Write JSON exclusively without overwriting an existing file (`flag: 'wx'`).
 * Throws an error with `code: 'EEXIST'` if `filePath` already exists.
 */
export async function writeJsonFileExclusive(
  filePath,
  payload,
  {
    logger = console,
    loggerPrefix = 'local-json-store',
    mkdirImpl = mkdir,
    writeFileImpl = writeFile,
    chmodImpl = chmod,
  } = {}
) {
  const body = serializeJsonPayload(payload)
  const parentDir = path.dirname(filePath)
  await mkdirImpl(parentDir, { recursive: true, mode: PRIVATE_DIR_MODE })
  await tightenWriteDirectoryPermsOnce(parentDir, { logger, loggerPrefix, chmodImpl })
  try {
    await writeFileImpl(filePath, body, { encoding: 'utf8', mode: PRIVATE_FILE_MODE, flag: 'wx' })
    await chmodPathBestEffort(filePath, PRIVATE_FILE_MODE, { logger, loggerPrefix, chmodImpl })
    return {
      status: 'written',
      filePath,
      versionToken: createLocalVersionToken(body),
    }
  } catch (error) {
    if (error?.code === 'EEXIST') throw error
    const taggedError = tagLocalWriteError(error, { filePath })
    logger.warn?.(`[${loggerPrefix}] local exclusive write failed for ${filePath}:`, taggedError)
    throw taggedError
  }
}

export async function deleteLocalFile(
  filePath,
  { logger = console, loggerPrefix = 'local-json-store' } = {}
) {
  try {
    await unlink(filePath)
    return {
      status: 'deleted',
      filePath,
    }
  } catch (error) {
    if (error?.code === 'ENOENT') {
      return {
        status: 'missing',
        filePath,
      }
    }
    logger.warn?.(`[${loggerPrefix}] local delete failed for ${filePath}:`, error)
    throw error
  }
}

export async function headLocalFile(
  filePath,
  { key, pathname = key, contentType = 'application/json', source = 'local' } = {}
) {
  try {
    const metadata = await stat(filePath)
    return {
      key,
      pathname,
      filePath,
      uploadedAt: metadata.mtime.toISOString(),
      size: metadata.size,
      sizeBytes: metadata.size,
      contentType,
      source,
      etag: `local:${Math.trunc(metadata.mtimeMs)}:${metadata.size}`,
    }
  } catch (error) {
    if (error?.code === 'ENOENT') return null
    throw error
  }
}

export function getTombstonePath(filePath) {
  return `${filePath}.tombstone`
}

export function getSidecarPath(filePath) {
  return `${filePath}.gcsmeta`
}

export async function hasLocalTombstone(filePath) {
  try {
    await stat(getTombstonePath(filePath))
    return true
  } catch (error) {
    if (error?.code === 'ENOENT') return false
    throw error
  }
}

export async function writeLocalTombstone(
  filePath,
  {
    logger = console,
    loggerPrefix = 'local-json-store',
    mkdirImpl = mkdir,
    writeFileImpl = writeFile,
    renameImpl = rename,
    unlinkImpl = unlink,
    chmodImpl = chmod,
  } = {}
) {
  const tombstonePath = getTombstonePath(filePath)
  const body = JSON.stringify({ deletedAt: new Date().toISOString() }, null, 2)
  const tmpPath = `${tombstonePath}.${process.pid}.${randomUUID()}.tmp`

  try {
    const parentDir = path.dirname(tombstonePath)
    await mkdirImpl(parentDir, { recursive: true, mode: PRIVATE_DIR_MODE })
    await tightenWriteDirectoryPermsOnce(parentDir, { logger, loggerPrefix, chmodImpl })
    await writeFileImpl(tmpPath, body, { encoding: 'utf8', mode: PRIVATE_FILE_MODE })
    await chmodPathBestEffort(tmpPath, PRIVATE_FILE_MODE, { logger, loggerPrefix, chmodImpl })
    await renameImpl(tmpPath, tombstonePath)
    return {
      status: 'written',
      filePath: tombstonePath,
    }
  } catch (error) {
    await unlinkImpl(tmpPath).catch(() => {})
    const taggedError = tagLocalWriteError(error, { filePath: tombstonePath })
    logger.warn?.(`[${loggerPrefix}] local tombstone write failed for ${filePath}:`, taggedError)
    throw taggedError
  }
}

export async function clearLocalTombstone(filePath) {
  try {
    await unlink(getTombstonePath(filePath))
    return {
      status: 'deleted',
      filePath: getTombstonePath(filePath),
    }
  } catch (error) {
    if (error?.code === 'ENOENT') {
      return {
        status: 'missing',
        filePath: getTombstonePath(filePath),
      }
    }
    throw error
  }
}

export async function readLocalSidecar(filePath) {
  try {
    const rawBody = await readFile(getSidecarPath(filePath), 'utf8')
    const metadata = JSON.parse(rawBody)
    return metadata && typeof metadata === 'object' && !Array.isArray(metadata) ? metadata : null
  } catch (error) {
    if (error?.code === 'ENOENT' || error instanceof SyntaxError) return null
    throw error
  }
}

export async function writeLocalSidecar(
  filePath,
  metadata,
  { logger = console, loggerPrefix = 'local-json-store' } = {}
) {
  return writeTextFile(getSidecarPath(filePath), JSON.stringify(metadata, null, 2), {
    logger,
    loggerPrefix,
  })
}

export async function clearLocalSidecar(filePath) {
  try {
    await unlink(getSidecarPath(filePath))
    return {
      status: 'deleted',
      filePath: getSidecarPath(filePath),
    }
  } catch (error) {
    return {
      status: error?.code === 'ENOENT' ? 'missing' : 'error',
      filePath: getSidecarPath(filePath),
      error,
    }
  }
}

export async function walkLocalFiles(rootPath) {
  const entries = await readdir(rootPath, { withFileTypes: true }).catch((error) => {
    if (error?.code === 'ENOENT') return []
    throw error
  })

  const files = []
  for (const entry of entries) {
    const target = path.join(rootPath, entry.name)
    if (entry.isDirectory()) {
      if (
        entry.name.endsWith('.gcsmeta') ||
        entry.name.endsWith('.tombstone') ||
        entry.name.endsWith('.tmp')
      )
        continue
      files.push(...(await walkLocalFiles(target)))
      continue
    }
    if (entry.isFile() && !entry.name.endsWith('.tmp')) files.push(target)
  }
  return files
}

export async function listLocalFiles(
  dataDir,
  {
    prefix = '',
    matcher,
    contentType = 'application/json',
    source = 'local',
    loggerPrefix = 'local-json-store',
  } = {}
) {
  const resolveDataPath = createNestedDataPathResolver(dataDir)
  const rootPath = resolveDataPath('')
  const normalizedPrefix = normalizePathKey(prefix, { allowEmpty: true, loggerPrefix })
  const prefixDirectory =
    normalizedPrefix && normalizedPrefix.endsWith('/')
      ? normalizedPrefix
      : normalizedPrefix && normalizedPrefix.includes('/')
        ? path.dirname(normalizedPrefix)
        : ''
  const scanRoot = prefixDirectory ? resolveDataPath(prefixDirectory) : rootPath
  const files = await walkLocalFiles(scanRoot)
  const items = []

  for (const filePath of files) {
    if (filePath.endsWith('.tombstone')) continue
    if (filePath.endsWith('.gcsmeta')) continue

    const key = path.relative(rootPath, filePath).replace(/\\/g, '/')
    if (normalizedPrefix && !key.startsWith(normalizedPrefix)) continue
    if (matcher instanceof RegExp && !matcher.test(key)) continue
    if (typeof matcher === 'function' && !matcher(key)) continue

    const item = await headLocalFile(filePath, {
      key,
      pathname: key,
      contentType,
      source,
    })
    if (item) items.push(item)
  }

  return items.sort((left, right) => left.key.localeCompare(right.key))
}
