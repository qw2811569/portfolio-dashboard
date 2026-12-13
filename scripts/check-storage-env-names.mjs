#!/usr/bin/env node
// @ts-check
/**
 * Pre-release check: report missing STORAGE_PRIMARY_* env names in <dir>/.env.local
 * without ever storing, printing, hashing, or propagating any env values.
 *
 * Exit codes:
 *   0 — all required STORAGE_PRIMARY_* names are configured
 *   1 — one or more required names are missing (prints MISSING_ERROR / MISSING_SILENT)
 *   2 — check itself failed (invalid args, discovery failure, unreadable .env.local)
 */
import { readdirSync, readFileSync, realpathSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

import { SSD_MODE_LINE } from './vercel-api-server-runtime.mjs'
import { STORAGE_KEYSPACES } from '../api/_lib/storage-keyspace-registry.js'

const VALID_FACTORIES = new Set(['hybrid', 'singleton', 'prefix', 'append-log', 'tracked-stocks'])
const VALID_PRIMARIES = new Set(['vercel', 'gcs', 'local'])
const SAFE_CODE_RE = /^[A-Z][A-Z0-9_]*$/u
const ENV_NAME_RE = /^[A-Z][A-Z0-9_]*$/u
const PRIMARY_ENV_NAME_RE = /^STORAGE_PRIMARY_[A-Z0-9_]+$/u
const SHADOW_ENV_NAME_RE = /^STORAGE_SHADOW_(?:READ|WRITE)_[A-Z0-9_]+$/u
const DIRECT_NOT_CONFIGURED_RE =
  /\bcreatePrimaryStoreNotConfiguredError\s*\(\s*(['"])(STORAGE_PRIMARY_[A-Z0-9_]+)\1/gu
const LAST_SUCCESS_FILE = 'api/_lib/last-success-store.js'
const REGEX_PRECEDING_KEYWORDS = new Set([
  'await',
  'case',
  'default',
  'delete',
  'do',
  'else',
  'in',
  'instanceof',
  'new',
  'of',
  'return',
  'throw',
  'typeof',
  'void',
  'yield',
])

export class CodedError extends Error {
  /** @param {string} code */
  constructor(code) {
    super(code)
    this.name = 'CodedError'
    this.code = code
  }
}

/**
 * Only emit a fixed uppercase code token (never raw error messages or line content).
 * @param {unknown} error
 * @returns {string}
 */
export function safeErrorCode(error) {
  const code = /** @type {{ code?: unknown } | null} */ (error)?.code
  if (typeof code === 'string' && SAFE_CODE_RE.test(code)) return code
  return 'UNKNOWN'
}

/**
 * Keep the dynamic template expression inside one dedicated function so
 * check:storage-keyspace-registry G2 accounts for it cleanly.
 * @param {string} envPrefix
 * @returns {string}
 */
export function toPrimaryEnvName(envPrefix) {
  return `STORAGE_PRIMARY_${envPrefix}`
}

/**
 * @param {string[]} argv
 * @returns {{ envDir: string }}
 */
export function parseCliArgs(argv) {
  if (!Array.isArray(argv)) throw new CodedError('INVALID_ARGS')
  /** @type {string | null} */
  let envDir = null

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i]
    if (arg === '--env-dir') {
      if (envDir !== null || i + 1 >= argv.length) throw new CodedError('INVALID_ARGS')
      const next = argv[i + 1]
      if (typeof next !== 'string' || !next.trim() || next.startsWith('--')) {
        throw new CodedError('INVALID_ARGS')
      }
      envDir = next
      i += 1
    } else if (typeof arg === 'string' && arg.startsWith('--env-dir=')) {
      if (envDir !== null) throw new CodedError('INVALID_ARGS')
      const value = arg.slice('--env-dir='.length)
      if (!value.trim()) throw new CodedError('INVALID_ARGS')
      envDir = value
    } else {
      throw new CodedError('INVALID_ARGS')
    }
  }

  if (!envDir) throw new CodedError('INVALID_ARGS')
  return { envDir }
}

/**
 * Strip `//` and `/* ... * /` comments from JS source without treating comment-like
 * text inside string/template/regex literals as comments.
 * @param {string} source
 * @returns {string}
 */
export function stripJsComments(source) {
  let out = ''
  let i = 0
  const n = source.length
  let canStartRegex = true
  /** @type {number[]} */
  const templateBraceStack = []

  while (i < n) {
    const ch = source[i]
    const next = i + 1 < n ? source[i + 1] : ''

    if (ch === '/' && next === '/') {
      i += 2
      while (i < n && source[i] !== '\n') i += 1
      out += ' '
      continue
    }

    if (ch === '/' && next === '*') {
      i += 2
      while (i < n && !(source[i] === '*' && source[i + 1] === '/')) {
        if (source[i] === '\n') out += '\n'
        i += 1
      }
      i += 2
      out += ' '
      continue
    }

    if (ch === "'" || ch === '"') {
      const quote = ch
      out += ch
      i += 1
      while (i < n) {
        const c = source[i]
        out += c
        i += 1
        if (c === '\\' && i < n) {
          out += source[i]
          i += 1
          continue
        }
        if (c === quote) break
      }
      canStartRegex = false
      continue
    }

    if (ch === '`') {
      out += ch
      i += 1
      while (i < n) {
        const c = source[i]
        out += c
        i += 1
        if (c === '\\' && i < n) {
          out += source[i]
          i += 1
          continue
        }
        if (c === '$' && source[i] === '{') {
          out += '{'
          i += 1
          templateBraceStack.push(1)
          canStartRegex = true
          break
        }
        if (c === '`') {
          canStartRegex = false
          break
        }
      }
      continue
    }

    if (ch === '}' && templateBraceStack.length > 0) {
      const top = templateBraceStack[templateBraceStack.length - 1]
      if (top === 1) {
        templateBraceStack.pop()
        out += '}'
        i += 1
        while (i < n) {
          const c = source[i]
          out += c
          i += 1
          if (c === '\\' && i < n) {
            out += source[i]
            i += 1
            continue
          }
          if (c === '$' && source[i] === '{') {
            out += '{'
            i += 1
            templateBraceStack.push(1)
            canStartRegex = true
            break
          }
          if (c === '`') {
            canStartRegex = false
            break
          }
        }
        continue
      }
      templateBraceStack[templateBraceStack.length - 1] = top - 1
      out += ch
      i += 1
      canStartRegex = false
      continue
    }

    if (ch === '{' && templateBraceStack.length > 0) {
      templateBraceStack[templateBraceStack.length - 1] += 1
      out += ch
      i += 1
      canStartRegex = true
      continue
    }

    if (ch === '/' && canStartRegex) {
      out += ch
      i += 1
      let inCharClass = false
      while (i < n) {
        const c = source[i]
        out += c
        i += 1
        if (c === '\\' && i < n) {
          out += source[i]
          i += 1
          continue
        }
        if (c === '[' && !inCharClass) {
          inCharClass = true
          continue
        }
        if (c === ']' && inCharClass) {
          inCharClass = false
          continue
        }
        if (c === '/' && !inCharClass) break
        if (c === '\n') break
      }
      canStartRegex = false
      continue
    }

    if (/[A-Za-z0-9_$]/u.test(ch)) {
      let end = i + 1
      while (end < n && /[A-Za-z0-9_$]/u.test(source[end])) end += 1
      const word = source.slice(i, end)
      out += word
      i = end
      canStartRegex = REGEX_PRECEDING_KEYWORDS.has(word)
      continue
    }

    out += ch
    i += 1
    if (!/\s/u.test(ch)) {
      canStartRegex = ch !== ')' && ch !== ']'
    }
  }

  return out
}

/**
 * Scan `api/` for direct `createPrimaryStoreNotConfiguredError('STORAGE_PRIMARY_*')`
 * throw sites (e.g. `api/cron/snapshot-portfolios.js` checking `STORAGE_PRIMARY_PORTFOLIO_HOLDINGS`).
 * @param {string} apiDir
 * @returns {string[]}
 */
export function discoverDirectNotConfiguredEnvNames(apiDir) {
  /** @type {Set<string>} */
  const discovered = new Set()
  let scannedFileCount = 0

  /** @param {string} dir */
  function walk(dir) {
    const entries = readdirSync(dir, { withFileTypes: true }).sort((a, b) =>
      a.name.localeCompare(b.name)
    )
    for (const entry of entries) {
      const fullPath = path.join(dir, entry.name)
      if (entry.isDirectory()) {
        walk(fullPath)
        continue
      }
      if (!entry.isFile() || !/\.(?:js|mjs|cjs)$/u.test(entry.name)) continue
      const rel = path.relative(apiDir, fullPath).replace(/\\/g, '/')
      if (rel === '_lib/singleton-store.js') continue

      scannedFileCount += 1
      const source = readFileSync(fullPath, 'utf8')
      if (!source.includes('createPrimaryStoreNotConfiguredError')) continue

      const stripped = stripJsComments(source)
      DIRECT_NOT_CONFIGURED_RE.lastIndex = 0
      let match
      while ((match = DIRECT_NOT_CONFIGURED_RE.exec(stripped)) !== null) {
        discovered.add(match[2])
      }
    }
  }

  walk(apiDir)
  if (scannedFileCount === 0) throw new CodedError('EMPTY_API_SCAN')
  return [...discovered].sort()
}

/**
 * Derive required and silent-fallback `STORAGE_PRIMARY_*` names directly from
 * `api/_lib/storage-keyspace-registry.js` plus direct production-throw sites under `api/`.
 * @param {{ repoRoot?: string, keyspaces?: readonly any[] }} [options]
 */
export function discoverRequiredStorageEnvSpec({
  repoRoot = path.resolve(fileURLToPath(new URL('..', import.meta.url))),
  keyspaces = STORAGE_KEYSPACES,
} = {}) {
  if (!Array.isArray(keyspaces) || keyspaces.length === 0) {
    throw new CodedError('EMPTY_REGISTRY')
  }

  /** @type {Set<string>} */
  const errorNames = new Set()
  /** @type {Set<string>} */
  const silentNames = new Set()
  /** @type {Set<string>} */
  const lastSuccessPrimaryNames = new Set()
  /** @type {Set<string>} */
  const lastSuccessLegacyNames = new Set()
  /** @type {Set<string>} */
  const lastSuccessShadowNames = new Set()

  for (const row of keyspaces) {
    if (
      typeof row?.envPrefix !== 'string' ||
      !ENV_NAME_RE.test(row.envPrefix) ||
      !VALID_FACTORIES.has(row.factory) ||
      !VALID_PRIMARIES.has(row.effectivePrimaryDefault)
    ) {
      throw new CodedError('INVALID_REGISTRY')
    }

    const envName = toPrimaryEnvName(row.envPrefix)
    if (row.definedIn === LAST_SUCCESS_FILE) {
      lastSuccessPrimaryNames.add(envName)
      errorNames.add(envName)
      if (!Array.isArray(row.envAliases)) throw new CodedError('INVALID_LAST_SUCCESS_SPEC')
      for (const alias of row.envAliases) {
        if (typeof alias !== 'string') throw new CodedError('INVALID_LAST_SUCCESS_SPEC')
        if (PRIMARY_ENV_NAME_RE.test(alias)) lastSuccessLegacyNames.add(alias)
        else if (SHADOW_ENV_NAME_RE.test(alias)) lastSuccessShadowNames.add(alias)
      }
      continue
    }

    if (row.effectivePrimaryDefault === 'vercel') {
      if (row.factory === 'tracked-stocks') silentNames.add(envName)
      else errorNames.add(envName)
    }
  }

  if (
    lastSuccessPrimaryNames.size > 0 &&
    (lastSuccessLegacyNames.size !== 1 || lastSuccessShadowNames.size === 0)
  ) {
    throw new CodedError('INVALID_LAST_SUCCESS_SPEC')
  }

  const directErrorNames = discoverDirectNotConfiguredEnvNames(path.join(repoRoot, 'api'))
  for (const name of directErrorNames) {
    errorNames.add(name)
    silentNames.delete(name)
  }

  if (errorNames.size === 0) {
    throw new CodedError('EMPTY_REQUIRED_SET')
  }

  const watchedNames = new Set([
    ...errorNames,
    ...silentNames,
    ...lastSuccessLegacyNames,
    ...lastSuccessShadowNames,
  ])

  return Object.freeze({
    errorNames: Object.freeze([...errorNames].sort()),
    silentNames: Object.freeze([...silentNames].sort()),
    directErrorNames: Object.freeze([...directErrorNames].sort()),
    lastSuccess: Object.freeze({
      primaryNames: Object.freeze([...lastSuccessPrimaryNames].sort()),
      legacyName: [...lastSuccessLegacyNames][0] ?? null,
      shadowNames: Object.freeze([...lastSuccessShadowNames].sort()),
    }),
    watchedNames,
  })
}

/**
 * Parse `.env.local` using the exact semantics of `loadDotEnvLocal` in
 * `scripts/vercel-api-server-runtime.mjs` + `String(v || '').trim()` in
 * `parsePrimaryStore`, while retaining ONLY `boolean` presence per watched name.
 *
 * Values are never stored in collections, written to `process.env`, hashed, or printed.
 *
 * @param {string} text
 * @param {ReadonlySet<string>} watchedNames
 * @returns {Map<string, boolean>}
 */
export function scanEnvPresence(text, watchedNames) {
  /** @type {Map<string, boolean>} */
  const statusByName = new Map()
  let pos = 0

  while (pos <= text.length) {
    const nlIdx = text.indexOf('\n', pos)
    const endIdx = nlIdx === -1 ? text.length : nlIdx
    const line = text.slice(pos, endIdx).trim()

    if (line && !line.startsWith('#')) {
      const eqIdx = line.indexOf('=')
      if (eqIdx > 0) {
        const name = line.slice(0, eqIdx)
        if (ENV_NAME_RE.test(name) && watchedNames.has(name) && !statusByName.has(name)) {
          let valStart = eqIdx + 1
          let valEnd = line.length

          if (
            valEnd > valStart &&
            ((line[valStart] === '"' && line[valEnd - 1] === '"') ||
              (line[valStart] === "'" && line[valEnd - 1] === "'"))
          ) {
            valStart += 1
            valEnd = Math.max(valStart, valEnd - 1)
          }

          if (valEnd > valStart) {
            let hasNonWhitespace = false
            for (let i = valStart; i < valEnd; i += 1) {
              if (/\S/u.test(line[i])) {
                hasNonWhitespace = true
                break
              }
            }
            // Non-empty raw value locks the key in loadDotEnvLocal (preventing later
            // duplicate lines from overwriting it), while whitespace-only evaluates
            // to empty after parsePrimaryStore's `.trim()`.
            statusByName.set(name, hasNonWhitespace)
          }
        }
      }
    }

    if (nlIdx === -1) break
    pos = nlIdx + 1
  }

  return statusByName
}

/**
 * @param {ReadonlyMap<string, boolean>} statusByName
 * @param {ReturnType<typeof discoverRequiredStorageEnvSpec>} spec
 * @returns {{ missingError: string[], missingSilent: string[] }}
 */
export function evaluateMissingEnvNames(statusByName, spec) {
  /** @param {string} name */
  const isPresent = (name) => statusByName.get(name) === true

  const lastSuccessSet = new Set(spec.lastSuccess.primaryNames)
  const hasSplitConfig =
    spec.lastSuccess.primaryNames.some(isPresent) || spec.lastSuccess.shadowNames.some(isPresent)
  const legacySatisfiesLastSuccess =
    !hasSplitConfig &&
    Boolean(spec.lastSuccess.legacyName && isPresent(spec.lastSuccess.legacyName))

  const missingError = spec.errorNames.filter((name) => {
    if (lastSuccessSet.has(name) && legacySatisfiesLastSuccess) return false
    return !isPresent(name)
  })
  const missingSilent = spec.silentNames.filter((name) => !isPresent(name))

  return { missingError, missingSilent }
}

/**
 * @param {{ missingError: string[], missingSilent: string[] }} result
 * @returns {{ exitCode: 0 | 1, stdout: string }}
 */
export function formatCheckOutput({ missingError, missingSilent }) {
  if (missingError.length === 0 && missingSilent.length === 0) {
    return { exitCode: 0, stdout: 'OK\n' }
  }

  const lines = []
  if (missingError.length > 0) {
    lines.push('MISSING_ERROR', ...missingError)
  }
  if (missingSilent.length > 0) {
    lines.push('MISSING_SILENT', ...missingSilent)
  }
  return { exitCode: 1, stdout: `${lines.join('\n')}\n` }
}

/**
 * @param {string[]} argv
 * @param {{ writeStdout?: (s: string) => void, writeStderr?: (s: string) => void }} [io]
 * @returns {0 | 1 | 2}
 */
export function runCli(
  argv,
  {
    writeStdout = (s) => process.stdout.write(s),
    writeStderr = (s) => process.stderr.write(s),
  } = {}
) {
  try {
    /** @type {{ envDir: string }} */
    let parsed
    try {
      parsed = parseCliArgs(argv)
    } catch {
      writeStderr('ERROR: INVALID_ARGS\n')
      return 2
    }

    /** @type {ReturnType<typeof discoverRequiredStorageEnvSpec>} */
    let spec
    try {
      spec = discoverRequiredStorageEnvSpec()
    } catch (error) {
      writeStderr(`ERROR: DISCOVERY_FAILED (${safeErrorCode(error)})\n`)
      return 2
    }

    /** @type {string} */
    let envText
    try {
      envText = readFileSync(path.join(parsed.envDir, '.env.local'), 'utf8')
    } catch (error) {
      writeStderr(`ERROR: ENV_READ_FAILED (${safeErrorCode(error)})\n`)
      return 2
    }

    // The SSD profile also declares previously optional cloud-default names.
    const ssd = SSD_MODE_LINE.test(envText)
    if (ssd && /^[ \t]*(?:export[ \t]+)?CRON_LOCK_DIR[ \t]*=/mu.test(envText)) {
      writeStdout('INCOMPATIBLE_SSD_SETTING\nCRON_LOCK_DIR\n')
      return 1
    }
    const watched = new Set(spec.watchedNames)
    if (ssd) for (const row of STORAGE_KEYSPACES) watched.add(toPrimaryEnvName(row.envPrefix))
    const statusByName = scanEnvPresence(envText, watched)
    envText = ''
    const { missingError, missingSilent } = evaluateMissingEnvNames(statusByName, spec)
    if (ssd) {
      for (const row of STORAGE_KEYSPACES) {
        const name = toPrimaryEnvName(row.envPrefix)
        if (
          !statusByName.get(name) &&
          !missingError.includes(name) &&
          !missingSilent.includes(name)
        )
          missingError.push(name)
      }
    }
    const { exitCode, stdout } = formatCheckOutput({ missingError, missingSilent })
    writeStdout(stdout)
    return exitCode
  } catch (error) {
    writeStderr(`ERROR: INTERNAL_ERROR (${safeErrorCode(error)})\n`)
    return 2
  }
}

const isMain = (() => {
  const entry = process.argv[1]
  if (!entry) return false
  try {
    return realpathSync(fileURLToPath(import.meta.url)) === realpathSync(path.resolve(entry))
  } catch {
    return import.meta.url === pathToFileURL(path.resolve(entry)).href
  }
})()

if (isMain) {
  process.exit(runCli(process.argv.slice(2)))
}
