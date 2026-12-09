import { describe, expect, it, vi } from 'vitest'

import {
  CONFIG_EXIT_CODE,
  assertExpectedRepoDir,
  createBuildShaHeaderMiddleware,
  evaluateExpectedRepoDir,
  loadDotEnvLocal,
  resolveBuildSha,
  resolveRuntimeReleaseIdentity,
  shouldLoadLocalDotEnv,
} from '../../scripts/vercel-api-server-runtime.mjs'

describe('vercel API server runtime guards', () => {
  const SHA_A = 'a'.repeat(40)
  const SHA_B = 'b'.repeat(40)

  function manifestFs({ manifest = null, realpath = '/releases/a' } = {}) {
    return {
      existsSync: vi.fn(() => manifest != null),
      readFileSync: vi.fn(() => JSON.stringify(manifest)),
      realpathSync: vi.fn(() => realpath),
    }
  }

  it('fails closed when release manifest A disagrees with env B', () => {
    expect(() =>
      resolveRuntimeReleaseIdentity({
        cwd: '/current',
        env: { APP_BUILD_SHA: SHA_B },
        fs: manifestFs({ manifest: { targetSha: SHA_A } }),
      })
    ).toThrow(/runtime release identity mismatch/u)
  })

  it('uses manifest A and the real release path when env also says A', () => {
    expect(
      resolveRuntimeReleaseIdentity({
        cwd: '/current',
        env: { APP_BUILD_SHA: SHA_A, GIT_SHA: SHA_A },
        fs: manifestFs({ manifest: { targetSha: SHA_A } }),
      })
    ).toEqual({ gitCommit: SHA_A, releasePath: '/releases/a' })
  })

  it('returns overlayDigest when present in release manifest and validates APP_OVERLAY_DIGEST', () => {
    const digest = 'c'.repeat(64)
    expect(
      resolveRuntimeReleaseIdentity({
        cwd: '/current',
        env: { APP_BUILD_SHA: SHA_A, APP_OVERLAY_DIGEST: digest },
        fs: manifestFs({ manifest: { targetSha: SHA_A, overlayDigest: digest } }),
      })
    ).toEqual({ gitCommit: SHA_A, releasePath: '/releases/a', overlayDigest: digest })

    expect(() =>
      resolveRuntimeReleaseIdentity({
        cwd: '/current',
        env: { APP_BUILD_SHA: SHA_A },
        fs: manifestFs({ manifest: { targetSha: SHA_A, overlayDigest: 'not-a-sha256' } }),
      })
    ).toThrow(/overlayDigest invalid/u)

    expect(() =>
      resolveRuntimeReleaseIdentity({
        cwd: '/current',
        env: { APP_BUILD_SHA: SHA_A, APP_OVERLAY_DIGEST: 'd'.repeat(64) },
        fs: manifestFs({ manifest: { targetSha: SHA_A, overlayDigest: digest } }),
      })
    ).toThrow(/overlayDigest mismatch/u)

    expect(() =>
      resolveRuntimeReleaseIdentity({
        cwd: '/current',
        env: { APP_BUILD_SHA: SHA_A, APP_OVERLAY_DIGEST: digest },
        fs: manifestFs({ manifest: { targetSha: SHA_A } }),
      })
    ).toThrow(/overlayDigest mismatch/u)
  })

  it('preserves legacy env/git fallback when no release manifest exists', () => {
    const execFileSyncImpl = vi.fn()
    expect(
      resolveRuntimeReleaseIdentity({
        cwd: '/legacy/source',
        env: { APP_BUILD_SHA: 'legacy-sha' },
        fs: manifestFs({ manifest: null, realpath: '/legacy/source' }),
        execFileSyncImpl,
      })
    ).toEqual({ gitCommit: 'legacy-sha', releasePath: '/legacy/source' })
    expect(execFileSyncImpl).not.toHaveBeenCalled()
  })

  it('accepts an empty expected repo dir for local and cold-backup usage', () => {
    expect(
      evaluateExpectedRepoDir({
        cwd: '/tmp/repo',
        expectedRepoDir: '',
      })
    ).toEqual({
      ok: true,
      actual: '/tmp/repo',
      expected: null,
      exitCode: CONFIG_EXIT_CODE,
    })
  })

  it('accepts the canonical repo cwd', () => {
    expect(
      evaluateExpectedRepoDir({
        cwd: '/home/chenkuichen/app/portfolio-dashboard',
        expectedRepoDir: '/home/chenkuichen/app/portfolio-dashboard',
      }).ok
    ).toBe(true)
  })

  it('rejects an orphan repo cwd before pm2 can serve stale handlers', () => {
    const result = evaluateExpectedRepoDir({
      cwd: '/home/chenkuichen/app',
      expectedRepoDir: '/home/chenkuichen/app/portfolio-dashboard',
    })

    expect(result).toMatchObject({
      ok: false,
      actual: '/home/chenkuichen/app',
      expected: '/home/chenkuichen/app/portfolio-dashboard',
      exitCode: 78,
    })
  })

  it('exits with a config error when the live cwd guard fails', () => {
    const exitSpy = vi.spyOn(process, 'exit').mockImplementation((code) => {
      throw new Error(`exit:${code}`)
    })
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {})

    expect(() =>
      assertExpectedRepoDir({
        cwd: '/home/chenkuichen/app',
        expectedRepoDir: '/home/chenkuichen/app/portfolio-dashboard',
      })
    ).toThrow('exit:78')

    expect(errorSpy).toHaveBeenCalledWith(
      expect.stringContaining('refusing to boot from /home/chenkuichen/app')
    )
    exitSpy.mockRestore()
    errorSpy.mockRestore()
  })

  it('prefers explicit build sha env over git', () => {
    const execFileSyncImpl = vi.fn()

    expect(
      resolveBuildSha({
        env: { APP_BUILD_SHA: 'abc123' },
        execFileSyncImpl,
      })
    ).toBe('abc123')
    expect(execFileSyncImpl).not.toHaveBeenCalled()
  })

  it('falls back to unknown when git sha cannot be resolved', () => {
    expect(
      resolveBuildSha({
        env: {},
        execFileSyncImpl: () => {
          throw new Error('git unavailable')
        },
      })
    ).toBe('unknown')
  })

  it('adds X-Build-SHA and optional X-Overlay-Digest through middleware', () => {
    const setHeader = vi.fn()
    const next = vi.fn()

    createBuildShaHeaderMiddleware('sha-test')({}, { setHeader }, next)

    expect(setHeader).toHaveBeenCalledWith('X-Build-SHA', 'sha-test')
    expect(setHeader).toHaveBeenCalledTimes(1)
    expect(next).toHaveBeenCalled()

    const setHeaderWithOverlay = vi.fn()
    const nextOverlay = vi.fn()
    createBuildShaHeaderMiddleware('sha-test', { overlayDigest: 'e'.repeat(64) })(
      {},
      { setHeader: setHeaderWithOverlay },
      nextOverlay
    )
    expect(setHeaderWithOverlay).toHaveBeenCalledWith('X-Build-SHA', 'sha-test')
    expect(setHeaderWithOverlay).toHaveBeenCalledWith('X-Overlay-Digest', 'e'.repeat(64))
    expect(nextOverlay).toHaveBeenCalled()
  })

  it('opts into .env.local loading under PM2-shaped argv', () => {
    expect(
      shouldLoadLocalDotEnv({
        env: { LOAD_LOCAL_DOTENV: '1' },
        importMetaUrl: 'file:///repo/scripts/vercel-api-server.mjs',
        argv1: '/usr/lib/node_modules/pm2/lib/ProcessContainerFork.js',
      })
    ).toBe(true)
  })

  it('does not load .env.local on import without explicit opt-in', () => {
    expect(
      shouldLoadLocalDotEnv({
        env: {},
        importMetaUrl: 'file:///repo/scripts/vercel-api-server.mjs',
        argv1: '/repo/tests/importer.mjs',
      })
    ).toBe(false)
  })

  it('loads missing values from .env.local without overriding process env', () => {
    const env = { STORAGE_DIAG_TOKEN: 'already-set' }
    const loaded = loadDotEnvLocal({
      repoDir: '/repo',
      env,
      existsSyncImpl: () => true,
      readFileSyncImpl: () => `
STORAGE_DIAG_TOKEN=from-file
DIAG_TOKEN='fallback-from-file'
# comment
BROKEN LINE
`,
    })

    expect(env.STORAGE_DIAG_TOKEN).toBe('already-set')
    expect(env.DIAG_TOKEN).toBe('fallback-from-file')
    expect(loaded).toEqual(['DIAG_TOKEN'])
  })
})
