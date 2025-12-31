// @ts-check
// @vitest-environment node

import { afterEach, describe, expect, it, vi } from 'vitest'

describe('api/_lib/research-store.js boot guard', () => {
  afterEach(() => {
    vi.unstubAllEnvs()
    vi.restoreAllMocks()
    vi.resetModules()
  })

  it('warns outside test when remote authority is configured without GCS primary', async () => {
    vi.resetModules()
    vi.stubEnv('NODE_ENV', 'production')
    vi.stubEnv('STORAGE_PRIMARY_RESEARCH', 'vercel')
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})

    await import('../../api/_lib/research-store.js')

    expect(warn).toHaveBeenCalledWith(expect.stringContaining('STORAGE_PRIMARY_RESEARCH!=gcs'))
  })

  it('does not warn in test env when storage primary is not GCS', async () => {
    vi.resetModules()
    vi.stubEnv('NODE_ENV', 'test')
    vi.stubEnv('STORAGE_PRIMARY_RESEARCH', 'vercel')
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})

    await import('../../api/_lib/research-store.js')

    expect(warn).not.toHaveBeenCalled()
  })
})
