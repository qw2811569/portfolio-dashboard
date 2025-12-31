// @ts-check
import { chmod, mkdir, mkdtemp, readdir, readFile, rm, stat, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  ensureDataDirPerms,
  getSidecarPath,
  getTombstonePath,
  writeJsonFile,
  writeLocalSidecar,
  writeLocalTombstone,
  writeTextFile,
} from '../../../api/_lib/local-json-store.js'

const MODE_MASK = 0o777

/** @type {string[]} */
const tempRoots = []

async function makeTempRoot() {
  const tempRoot = await mkdtemp(path.join(os.tmpdir(), 'local-json-store-perms-'))
  tempRoots.push(tempRoot)
  return tempRoot
}

async function statMode(targetPath) {
  return (await stat(targetPath)).mode & MODE_MASK
}

async function writeLegacyPublicFile(filePath, contents) {
  await mkdir(path.dirname(filePath), { recursive: true })
  await writeFile(filePath, contents, { encoding: 'utf8', mode: 0o644 })
  await chmod(filePath, 0o644)
  expect(await statMode(filePath)).toBe(0o644)
}

afterEach(async () => {
  await Promise.all(
    tempRoots.splice(0).map((tempRoot) => rm(tempRoot, { recursive: true, force: true }))
  )
})

describe('api/_lib/local-json-store.js permissions', () => {
  it('writes delegated local files as owner-only files in owner-only directories', async () => {
    const tempRoot = await makeTempRoot()

    const textPath = path.join(tempRoot, 'text', 'note.txt')
    await writeTextFile(textPath, 'secret')
    expect(await statMode(textPath)).toBe(0o600)
    expect(await statMode(path.dirname(textPath))).toBe(0o700)

    const jsonPath = path.join(tempRoot, 'json', 'payload.json')
    await writeJsonFile(jsonPath, { ok: true })
    expect(await statMode(jsonPath)).toBe(0o600)
    expect(await statMode(path.dirname(jsonPath))).toBe(0o700)

    const sidecarTargetPath = path.join(tempRoot, 'sidecar', 'payload.json')
    await writeLocalSidecar(sidecarTargetPath, { remoteGeneration: '1' })
    const sidecarPath = getSidecarPath(sidecarTargetPath)
    expect(await statMode(sidecarPath)).toBe(0o600)
    expect(await statMode(path.dirname(sidecarPath))).toBe(0o700)
  })

  it('writes local tombstones as owner-only files in owner-only directories', async () => {
    const tempRoot = await makeTempRoot()
    const targetPath = path.join(tempRoot, 'tombstone', 'payload.json')

    await writeLocalTombstone(targetPath)

    const tombstonePath = getTombstonePath(targetPath)
    expect(await statMode(tombstonePath)).toBe(0o600)
    expect(await statMode(path.dirname(tombstonePath))).toBe(0o700)
    const tombstoneEntries = await readdir(path.dirname(tombstonePath))
    expect(tombstoneEntries.filter((name) => name.endsWith('.tmp'))).toEqual([])
  })

  it('commits local tombstones through a private tmp file and atomic rename', async () => {
    const targetPath = path.join(os.tmpdir(), `local-json-store-${Date.now()}`, 'payload.json')
    const tombstonePath = getTombstonePath(targetPath)
    const mkdirImpl = vi.fn(async () => undefined)
    const writeFileImpl = vi.fn(async () => undefined)
    const chmodImpl = vi.fn(async () => undefined)
    const renameImpl = vi.fn(async () => undefined)
    const unlinkImpl = vi.fn(async () => undefined)

    await expect(
      writeLocalTombstone(targetPath, {
        mkdirImpl,
        writeFileImpl,
        chmodImpl,
        renameImpl,
        unlinkImpl,
      })
    ).resolves.toEqual({ status: 'written', filePath: tombstonePath })

    expect(mkdirImpl).toHaveBeenCalledWith(path.dirname(tombstonePath), {
      recursive: true,
      mode: 0o700,
    })
    expect(writeFileImpl).toHaveBeenCalledTimes(1)
    const [tmpPath, body, writeOptions] = writeFileImpl.mock.calls[0]
    expect(tmpPath.startsWith(`${tombstonePath}.${process.pid}.`)).toBe(true)
    expect(tmpPath.endsWith('.tmp')).toBe(true)
    expect(JSON.parse(body)).toEqual({ deletedAt: expect.any(String) })
    expect(writeOptions).toEqual({ encoding: 'utf8', mode: 0o600 })
    expect(chmodImpl).toHaveBeenCalledWith(tmpPath, 0o600)
    expect(renameImpl).toHaveBeenCalledWith(tmpPath, tombstonePath)
    expect(unlinkImpl).not.toHaveBeenCalled()
  })

  it('cleans local tombstone tmp files and tags disk-full failures', async () => {
    const targetPath = path.join(
      os.tmpdir(),
      `local-json-store-${process.pid}-${Date.now()}`,
      'payload.json'
    )
    const tombstonePath = getTombstonePath(targetPath)
    const writeFileImpl = vi.fn(async () => undefined)
    const renameError = new Error('no space left on device')
    renameError.code = 'ENOSPC'
    const renameImpl = vi.fn(async () => {
      throw renameError
    })
    const unlinkImpl = vi.fn(async () => undefined)
    const warn = vi.fn()

    await expect(
      writeLocalTombstone(targetPath, {
        writeFileImpl,
        renameImpl,
        unlinkImpl,
        logger: { warn },
      })
    ).rejects.toMatchObject({
      code: 'ENOSPC',
      isDiskFull: true,
      localWritePath: tombstonePath,
    })

    const tmpPath = writeFileImpl.mock.calls[0][0]
    expect(unlinkImpl).toHaveBeenCalledWith(tmpPath)
    expect(warn).toHaveBeenCalledWith(
      expect.stringContaining('[local-json-store] local tombstone write failed'),
      expect.objectContaining({ isDiskFull: true, localWritePath: tombstonePath })
    )
  })

  it('lazy-tightens an existing data root and direct cache child from 0755 to 0700', async () => {
    const tempRoot = await makeTempRoot()
    const cacheDir = path.join(tempRoot, 'finmind-cache')
    await mkdir(cacheDir, { recursive: true })
    await chmod(tempRoot, 0o755)
    await chmod(cacheDir, 0o755)

    await ensureDataDirPerms(tempRoot, { logger: { warn: vi.fn() } })

    expect(await statMode(tempRoot)).toBe(0o700)
    expect(await statMode(cacheDir)).toBe(0o700)
  })

  it('keeps writing when permission tightening fails best-effort', async () => {
    const tempRoot = await makeTempRoot()
    const filePath = path.join(tempRoot, 'best-effort', 'payload.txt')
    const warn = vi.fn()
    const chmodImpl = vi.fn(async () => {
      throw new Error('chmod denied')
    })

    await expect(
      writeTextFile(filePath, 'still writes', {
        logger: { warn },
        chmodImpl,
      })
    ).resolves.toMatchObject({
      status: 'written',
      filePath,
    })

    expect(await readFile(filePath, 'utf8')).toBe('still writes')
    expect(chmodImpl).toHaveBeenCalled()
    expect(warn).toHaveBeenCalled()
  })

  it('replaces legacy 0644 files with owner-only files when overwriting', async () => {
    const tempRoot = await makeTempRoot()

    const textPath = path.join(tempRoot, 'overwrite-text', 'payload.txt')
    await writeLegacyPublicFile(textPath, 'legacy text')
    await writeTextFile(textPath, 'private text')
    expect(await statMode(textPath)).toBe(0o600)
    expect(await readFile(textPath, 'utf8')).toBe('private text')

    const jsonPath = path.join(tempRoot, 'overwrite-json', 'payload.json')
    await writeLegacyPublicFile(jsonPath, '{"legacy":true}')
    await writeJsonFile(jsonPath, { private: true })
    expect(await statMode(jsonPath)).toBe(0o600)
    expect(JSON.parse(await readFile(jsonPath, 'utf8'))).toEqual({ private: true })
  })

  it('writes owner-only files and directories under a permissive umask', async () => {
    const tempRoot = await makeTempRoot()
    const originalUmask = process.umask(0o000)

    try {
      const filePath = path.join(tempRoot, 'umask-wide', 'payload.txt')
      await writeTextFile(filePath, 'private under wide umask')

      expect(await statMode(filePath)).toBe(0o600)
      expect(await statMode(path.dirname(filePath))).toBe(0o700)
    } finally {
      process.umask(originalUmask)
    }
  })

  it('ensures data dir permissions idempotently and handles missing dirs gracefully', async () => {
    const tempRoot = await makeTempRoot()
    const dataDir = path.join(tempRoot, 'data-root')
    await mkdir(dataDir, { recursive: true })
    await chmod(dataDir, 0o755)

    const warn = vi.fn()
    const chmodImpl = vi.fn(chmod)

    await expect(
      ensureDataDirPerms(dataDir, { logger: { warn }, chmodImpl })
    ).resolves.toMatchObject({
      status: 'ensured',
      dataDir,
    })
    expect(chmodImpl).toHaveBeenCalledTimes(1)

    await expect(
      ensureDataDirPerms(dataDir, { logger: { warn }, chmodImpl })
    ).resolves.toMatchObject({
      status: 'already-ensured',
      dataDir,
    })
    expect(chmodImpl).toHaveBeenCalledTimes(1)
    expect(await statMode(dataDir)).toBe(0o700)

    const missingDir = path.join(tempRoot, 'missing-root')
    await expect(ensureDataDirPerms(missingDir, { logger: { warn } })).resolves.toMatchObject({
      status: 'ensured',
      dataDir: missingDir,
    })
    expect(warn).not.toHaveBeenCalled()
  })
})
