import { spawn, spawnSync } from 'node:child_process'
import fs from 'node:fs'
import net from 'node:net'
import os from 'node:os'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { afterEach, describe, expect, it, vi } from 'vitest'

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

describe('vercel API server symlink launch (CD-5b)', () => {
  const cleanups = []
  afterEach(async () => {
    for (const fn of cleanups.splice(0).reverse()) {
      await fn()
    }
  })

  function makeTempDir(prefix) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix))
    cleanups.push(() => fs.rmSync(dir, { recursive: true, force: true }))
    return fs.realpathSync(dir)
  }

  async function freeLoopbackPort() {
    const srv = net.createServer()
    await new Promise((resolve) => srv.listen({ host: '127.0.0.1', port: 0 }, resolve))
    const addr = srv.address()
    const port = typeof addr === 'object' && addr ? addr.port : 0
    await new Promise((resolve) => srv.close(resolve))
    if (port === 3000 || port === 3002) return freeLoopbackPort()
    return port
  }

  it('evaluateExpectedRepoDir compares canonical realpaths across symlinks', () => {
    const root = makeTempDir('pd-eval-symlink-')
    const releaseDir = path.join(root, 'releases', 'a'.repeat(40))
    const otherDir = path.join(root, 'releases', 'b'.repeat(40))
    fs.mkdirSync(releaseDir, { recursive: true })
    fs.mkdirSync(otherDir, { recursive: true })
    const currentLink = path.join(root, 'current')
    fs.symlinkSync(releaseDir, currentLink)

    expect(
      evaluateExpectedRepoDir({
        cwd: releaseDir,
        expectedRepoDir: currentLink,
      })
    ).toMatchObject({
      ok: true,
      actual: releaseDir,
      expected: releaseDir,
      exitCode: 78,
    })

    const wrongLink = path.join(root, 'wrong')
    fs.symlinkSync(otherDir, wrongLink)
    expect(
      evaluateExpectedRepoDir({
        cwd: releaseDir,
        expectedRepoDir: wrongLink,
      })
    ).toMatchObject({
      ok: false,
      actual: releaseDir,
      expected: otherDir,
      exitCode: 78,
    })

    const danglingLink = path.join(root, 'dangling')
    fs.symlinkSync(path.join(root, 'missing'), danglingLink)
    expect(
      evaluateExpectedRepoDir({
        cwd: releaseDir,
        expectedRepoDir: danglingLink,
      }).ok
    ).toBe(false)
  })

  it('shouldLoadLocalDotEnv matches resolved realpath when launched through symlink', () => {
    const root = makeTempDir('pd-dotenv-symlink-')
    const releaseDir = path.join(root, 'releases', 'a'.repeat(40))
    const scriptsDir = path.join(releaseDir, 'scripts')
    fs.mkdirSync(scriptsDir, { recursive: true })
    const realEntry = path.join(scriptsDir, 'vercel-api-server.mjs')
    const otherEntry = path.join(scriptsDir, 'other.mjs')
    fs.writeFileSync(realEntry, '// entry\n', 'utf8')
    fs.writeFileSync(otherEntry, '// other\n', 'utf8')

    const currentLink = path.join(root, 'current')
    fs.symlinkSync(releaseDir, currentLink)
    const symlinkArgv1 = path.join(currentLink, 'scripts', 'vercel-api-server.mjs')

    expect(
      shouldLoadLocalDotEnv({
        env: {},
        importMetaUrl: pathToFileURL(realEntry).href,
        argv1: symlinkArgv1,
      })
    ).toBe(true)

    expect(
      shouldLoadLocalDotEnv({
        env: {},
        importMetaUrl: pathToFileURL(otherEntry).href,
        argv1: symlinkArgv1,
      })
    ).toBe(false)
  })

  it('boots real vercel-api-server.mjs from current symlink without LOAD_LOCAL_DOTENV=1 and loads .env.local', async () => {
    const repoRoot = process.cwd()
    const runtimeRoot = makeTempDir('pd-api-symlink-boot-')
    const sha = 'c'.repeat(40)
    const releaseDir = path.join(runtimeRoot, 'releases', sha)
    const configDir = path.join(runtimeRoot, 'config')
    fs.mkdirSync(path.join(releaseDir, 'scripts'), { recursive: true })
    fs.mkdirSync(path.join(releaseDir, 'agent-bridge-standalone', 'server'), { recursive: true })
    fs.mkdirSync(path.join(releaseDir, 'api'), { recursive: true })
    fs.mkdirSync(configDir, { recursive: true })

    for (const rel of [
      'scripts/vercel-api-server.mjs',
      'scripts/vercel-api-server-runtime.mjs',
      'scripts/vercel-api-server-topology.mjs',
      'agent-bridge-standalone/server/process-topology.mjs',
    ]) {
      fs.copyFileSync(path.join(repoRoot, rel), path.join(releaseDir, rel))
    }
    fs.symlinkSync(path.join(repoRoot, 'node_modules'), path.join(releaseDir, 'node_modules'))
    fs.writeFileSync(
      path.join(releaseDir, '.jcv-release-manifest.json'),
      `${JSON.stringify({ schemaVersion: 1, targetSha: sha, artifacts: [] })}\n`,
      'utf8'
    )
    fs.writeFileSync(
      path.join(releaseDir, 'api', 'probe-env.js'),
      'export default function handler(_req, res) {\n  res.json({ sentinel: process.env.PD_SYMLINK_DOTENV_SENTINEL || null })\n}\n',
      'utf8'
    )
    fs.writeFileSync(
      path.join(configDir, '.env.local'),
      'PD_SYMLINK_DOTENV_SENTINEL=loaded-via-symlink\n',
      'utf8'
    )

    const currentLink = path.join(runtimeRoot, 'current')
    fs.symlinkSync(releaseDir, currentLink)

    // Negative check: mismatched EXPECTED_REPO_DIR refuses to boot with exit 78
    const wrongDir = path.join(runtimeRoot, 'wrong-dir')
    fs.mkdirSync(wrongDir, { recursive: true })
    const refused = spawnSync(
      process.execPath,
      [path.join(currentLink, 'scripts', 'vercel-api-server.mjs')],
      {
        cwd: currentLink,
        encoding: 'utf8',
        env: {
          PATH: process.env.PATH || '/usr/bin:/bin',
          HOST: '127.0.0.1',
          PORT: String(await freeLoopbackPort()),
          EXPECTED_REPO_DIR: wrongDir,
          DEPLOY_ENV_DIR: configDir,
          VERCEL_API_ROOT: path.join(currentLink, 'api'),
        },
      }
    )
    expect(refused.status).toBe(78)
    expect(refused.stderr).toContain('refusing to boot')

    // Positive check: launch from current symlink WITHOUT LOAD_LOCAL_DOTENV or APP_BUILD_SHA
    const port = await freeLoopbackPort()
    const child = spawn(
      process.execPath,
      [path.join(currentLink, 'scripts', 'vercel-api-server.mjs')],
      {
        cwd: currentLink,
        stdio: ['ignore', 'pipe', 'pipe'],
        env: {
          PATH: process.env.PATH || '/usr/bin:/bin',
          HOST: '127.0.0.1',
          PORT: String(port),
          EXPECTED_REPO_DIR: currentLink,
          DEPLOY_ENV_DIR: configDir,
          VERCEL_API_ROOT: path.join(currentLink, 'api'),
        },
      }
    )
    cleanups.push(async () => {
      if (child.exitCode === null && child.signalCode === null) {
        child.kill('SIGTERM')
        await new Promise((resolve) => child.once('exit', resolve))
      }
    })

    await new Promise((resolve, reject) => {
      let output = ''
      const timer = setTimeout(() => reject(new Error(`api server start timeout: ${output}`)), 10_000)
      const onChunk = (chunk) => {
        output += chunk
        if (output.includes('listening on')) {
          clearTimeout(timer)
          resolve(undefined)
        }
      }
      child.stdout.setEncoding('utf8').on('data', onChunk)
      child.stderr.setEncoding('utf8').on('data', onChunk)
      child.once('exit', (code) => {
        clearTimeout(timer)
        reject(new Error(`api server exited early (${code}): ${output}`))
      })
    })

    const healthRes = await fetch(`http://127.0.0.1:${port}/healthz`)
    expect(healthRes.status).toBe(200)
    expect(healthRes.headers.get('x-build-sha')).toBe(sha)
    const healthJson = await healthRes.json()
    expect(healthJson).toMatchObject({
      ok: true,
      gitCommit: sha,
      releasePath: releaseDir,
    })

    const probeRes = await fetch(`http://127.0.0.1:${port}/api/probe-env`)
    expect(probeRes.status).toBe(200)
    expect(await probeRes.json()).toEqual({ sentinel: 'loaded-via-symlink' })
  })
})
