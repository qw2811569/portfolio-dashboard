import { execFileSync } from 'node:child_process'
import nodeFs, { existsSync, readFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

export const CONFIG_EXIT_CODE = 78

export function normalizeFsPath(value) {
  return path.resolve(String(value || '').trim())
}

function resolveCanonicalPath(value, fsImpl = nodeFs) {
  const resolved = normalizeFsPath(value)
  try {
    return fsImpl.realpathSync(resolved)
  } catch {
    return resolved
  }
}

export function evaluateExpectedRepoDir({
  cwd = process.cwd(),
  expectedRepoDir = '',
  exitCode = CONFIG_EXIT_CODE,
  fs = nodeFs,
} = {}) {
  const expectedRaw = String(expectedRepoDir || '').trim()
  if (!expectedRaw) {
    return {
      ok: true,
      actual: normalizeFsPath(cwd),
      expected: null,
      exitCode,
    }
  }

  const actual = resolveCanonicalPath(cwd, fs)
  const expected = resolveCanonicalPath(expectedRaw, fs)
  return {
    ok: actual === expected,
    actual,
    expected,
    exitCode,
  }
}

export function assertExpectedRepoDir(options = {}) {
  const result = evaluateExpectedRepoDir(options)
  if (result.ok) return result
  console.error(`[vercel-api] refusing to boot from ${result.actual}; expected ${result.expected}`)
  process.exit(result.exitCode)
}

export function shouldLoadLocalDotEnv({
  env = process.env,
  importMetaUrl = '',
  argv1 = process.argv[1],
  fs = nodeFs,
} = {}) {
  if (String(env.LOAD_LOCAL_DOTENV || '').trim() === '1') return true
  if (!argv1 || !importMetaUrl) return false
  if (importMetaUrl === pathToFileURL(path.resolve(argv1)).href) return true
  try {
    const realArgv1 = fs.realpathSync(path.resolve(argv1))
    if (importMetaUrl === pathToFileURL(realArgv1).href) return true
    if (importMetaUrl.startsWith('file://')) {
      const realMeta = fs.realpathSync(fileURLToPath(importMetaUrl))
      return realMeta === realArgv1
    }
  } catch {
    // Entry path unresolvable — fail closed.
  }
  return false
}

// Match the pre-release check for this switch only. Never strip comments from secrets.
export const SSD_MODE_LINE =
  /^[ \t]*(?:export[ \t]+)?PD_STORAGE_LOCAL_ONLY=(?:1|"1"|'1')[ \t]*(?:#.*)?$/mu

export function loadDotEnvLocal({
  repoDir = process.cwd(),
  env = process.env,
  existsSyncImpl = existsSync,
  readFileSyncImpl = readFileSync,
} = {}) {
  const envFile = path.join(repoDir, '.env.local')
  if (!existsSyncImpl(envFile)) return []

  const loaded = []
  for (const rawLine of readFileSyncImpl(envFile, 'utf8').split('\n')) {
    const line = SSD_MODE_LINE.test(rawLine) ? 'PD_STORAGE_LOCAL_ONLY=1' : rawLine.trim()
    if (!line || line.startsWith('#')) continue
    const match = line.match(/^([A-Z][A-Z0-9_]*)=(.*)$/)
    if (!match) continue
    if (env[match[1]] != null && env[match[1]] !== '') continue
    let value = match[2]
    if (
      (value.startsWith('"') && value.endsWith('"')) ||
      (value.startsWith("'") && value.endsWith("'"))
    ) {
      value = value.slice(1, -1)
    }
    env[match[1]] = value
    loaded.push(match[1])
  }
  return loaded
}

export function resolveBuildSha({
  env = process.env,
  cwd = process.cwd(),
  execFileSyncImpl = execFileSync,
} = {}) {
  const envSha = String(env.APP_BUILD_SHA || env.GIT_SHA || '').trim()
  if (envSha) return envSha
  try {
    return execFileSyncImpl('git', ['rev-parse', 'HEAD'], {
      cwd,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
    }).trim()
  } catch {
    return 'unknown'
  }
}

export function resolveRuntimeReleaseIdentity({
  cwd = process.cwd(),
  env = process.env,
  fs = nodeFs,
  execFileSyncImpl = execFileSync,
} = {}) {
  const manifestPath = path.join(cwd, '.jcv-release-manifest.json')
  if (!fs.existsSync(manifestPath)) {
    return {
      gitCommit: resolveBuildSha({ env, cwd, execFileSyncImpl }),
      releasePath: fs.realpathSync(cwd),
    }
  }

  let manifest
  try {
    manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'))
  } catch (error) {
    throw new Error(`runtime release manifest unreadable: ${error?.message || error}`)
  }
  const targetSha = String(manifest?.targetSha || '').trim()
  if (!/^[0-9a-f]{40}$/u.test(targetSha)) {
    throw new Error('runtime release manifest targetSha invalid')
  }
  for (const envName of ['APP_BUILD_SHA', 'GIT_SHA']) {
    const envSha = String(env[envName] || '').trim()
    if (envSha && envSha !== targetSha) {
      throw new Error(
        `runtime release identity mismatch: ${envName}=${envSha} manifest=${targetSha}`
      )
    }
  }

  const envOverlayDigest = String(env.APP_OVERLAY_DIGEST || '').trim()
  const rawOverlayDigest = manifest?.overlayDigest
  if (rawOverlayDigest !== undefined) {
    const overlayDigest = String(rawOverlayDigest).trim()
    if (!/^[0-9a-f]{64}$/u.test(overlayDigest)) {
      throw new Error('runtime release manifest overlayDigest invalid')
    }
    if (envOverlayDigest && envOverlayDigest !== overlayDigest) {
      throw new Error(
        `runtime release overlayDigest mismatch: APP_OVERLAY_DIGEST=${envOverlayDigest} manifest=${overlayDigest}`
      )
    }
    return {
      gitCommit: targetSha,
      releasePath: fs.realpathSync(cwd),
      overlayDigest,
    }
  }

  if (envOverlayDigest) {
    throw new Error(
      `runtime release overlayDigest mismatch: APP_OVERLAY_DIGEST=${envOverlayDigest} manifest=absent`
    )
  }

  return {
    gitCommit: targetSha,
    releasePath: fs.realpathSync(cwd),
  }
}

export function createBuildShaHeaderMiddleware(buildSha, { overlayDigest = null } = {}) {
  const safeBuildSha = String(buildSha || '').trim() || 'unknown'
  const safeOverlayDigest = typeof overlayDigest === 'string' ? overlayDigest.trim() : ''
  return function buildShaHeaderMiddleware(_req, res, next) {
    res.setHeader('X-Build-SHA', safeBuildSha)
    if (safeOverlayDigest) {
      res.setHeader('X-Overlay-Digest', safeOverlayDigest)
    }
    next()
  }
}
