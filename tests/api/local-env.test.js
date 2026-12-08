import { mkdtemp, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const ORIGINAL_ENV = { ...process.env }

async function seedEnvFile() {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'local-env-'))
  await writeFile(path.join(dir, '.env'), 'LOCAL_ONLY=loaded\n', 'utf8')
  return dir
}

async function loadLocalEnvModule() {
  vi.resetModules()
  return import('../../api/_lib/local-env.js')
}

describe('api/_lib/local-env', () => {
  beforeEach(() => {
    process.env = { ...ORIGINAL_ENV }
    delete process.env.VERCEL
    delete process.env.NODE_ENV
    delete process.env.APP_ENV
    delete process.env.VERCEL_ENV
    delete process.env.VITEST
    delete process.env.LOCAL_ONLY
  })

  afterEach(() => {
    process.env = { ...ORIGINAL_ENV }
    vi.resetModules()
  })

  it('skips local env loading when APP_ENV is production', async () => {
    const cwd = await seedEnvFile()
    process.env.APP_ENV = 'production'
    process.env.VERCEL_ENV = 'development'
    const { loadLocalEnvIfPresent } = await loadLocalEnvModule()

    loadLocalEnvIfPresent({ cwd, filename: '.env' })

    expect(process.env.LOCAL_ONLY).toBeUndefined()
  })

  it('loads local env when APP_ENV development overrides legacy production VERCEL_ENV', async () => {
    const cwd = await seedEnvFile()
    process.env.APP_ENV = 'development'
    process.env.VERCEL_ENV = 'production'
    const { loadLocalEnvIfPresent } = await loadLocalEnvModule()

    loadLocalEnvIfPresent({ cwd, filename: '.env' })

    expect(process.env.LOCAL_ONLY).toBe('loaded')
  })

  it('falls back to legacy VERCEL_ENV when APP_ENV is missing', async () => {
    const cwd = await seedEnvFile()
    process.env.VERCEL_ENV = 'production'
    const { loadLocalEnvIfPresent } = await loadLocalEnvModule()

    loadLocalEnvIfPresent({ cwd, filename: '.env' })

    expect(process.env.LOCAL_ONLY).toBeUndefined()
  })

  it('skips local env loading when NODE_ENV is production', async () => {
    const cwd = await seedEnvFile()
    process.env.NODE_ENV = 'production'
    const { loadLocalEnvIfPresent } = await loadLocalEnvModule()

    loadLocalEnvIfPresent({ cwd, filename: '.env' })

    expect(process.env.LOCAL_ONLY).toBeUndefined()
  })

  it('skips local env loading when NODE_ENV is production even if APP_ENV is development', async () => {
    const cwd = await seedEnvFile()
    process.env.NODE_ENV = 'production'
    process.env.APP_ENV = 'development'
    const { loadLocalEnvIfPresent } = await loadLocalEnvModule()

    loadLocalEnvIfPresent({ cwd, filename: '.env' })

    expect(process.env.LOCAL_ONLY).toBeUndefined()
  })

  it('treats falsy or blank VERCEL values as non-production while VERCEL=1 enters production', async () => {
    const { isProductionRuntimeEnv } = await loadLocalEnvModule()

    expect(isProductionRuntimeEnv({ VERCEL: '0' })).toBe(false)
    expect(isProductionRuntimeEnv({ VERCEL: 'false' })).toBe(false)
    expect(isProductionRuntimeEnv({ VERCEL: '   ' })).toBe(false)
    expect(isProductionRuntimeEnv({ VERCEL: '1' })).toBe(true)
  })
})
