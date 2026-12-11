// @vitest-environment node
import { createHash } from 'node:crypto'
import { spawnSync } from 'node:child_process'
import {
  chmodSync,
  mkdtempSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { afterEach, describe, expect, it } from 'vitest'

import { APPEND_LOG_KEYSPACES } from '../../api/_lib/append-log-store.js'
import { HPI_KEYSPACES } from '../../api/_lib/holdings-price-index-store.js'
import { getLastSuccessStorageMode } from '../../api/_lib/last-success-store.js'
import { STORAGE_KEYSPACES } from '../../api/_lib/storage-keyspace-registry.js'
import { resolvePortfolioReadBackend } from '../../api/cron/snapshot-portfolios.js'
import {
  discoverDirectNotConfiguredEnvNames,
  discoverRequiredStorageEnvSpec,
} from '../../scripts/check-storage-env-names.mjs'
import {
  FACTORY_BODY_EXCLUSIONS,
  GATE_SELF_EXCLUSIONS,
  analyzeFactoryProvenance,
  discoverConstructionSites,
  discoverEnvPrefixLiterals,
  parseSource,
  repoFileAccess,
} from '../../scripts/lib/storage-keyspace-discovery.mjs'

const REPO_ROOT = process.cwd()
const SCRIPT_PATH = path.join(REPO_ROOT, 'scripts/check-storage-env-names.mjs')

const tempDirs = []
const protectedFiles = []

function makeTempDir(prefix = 'check-storage-env-names-') {
  const dir = mkdtempSync(path.join(os.tmpdir(), prefix))
  tempDirs.push(dir)
  return dir
}

function writeEnvLocal(dir, content) {
  const filePath = path.join(dir, '.env.local')
  writeFileSync(filePath, content, 'utf8')
  return filePath
}

function runChecker(args) {
  return spawnSync(process.execPath, [SCRIPT_PATH, ...args], {
    cwd: REPO_ROOT,
    env: { PATH: process.env.PATH || '' },
    encoding: 'utf8',
    timeout: 15000,
  })
}

function fakeSecretFor(tag, index) {
  return `fake-secret-value-${tag}-${String(index).padStart(3, '0')}-do-not-leak`
}

function assertNoSecretLeak({ stdout, stderr }, fakeValues, forbiddenNames = []) {
  const combined = `${stdout}\n${stderr}`
  const outputTokens = new Set(combined.split(/[\s=:()]+/u).filter(Boolean))
  for (const value of fakeValues) {
    if (!value) continue
    const sha256Hex = createHash('sha256').update(value, 'utf8').digest('hex')
    const base64Val = Buffer.from(value, 'utf8').toString('base64')
    expect(combined).not.toContain(value)
    expect(combined).not.toContain(sha256Hex)
    expect(combined).not.toContain(base64Val)
  }
  for (const name of forbiddenNames) {
    expect(outputTokens.has(name), `Unexpected forbidden env name "${name}" in output`).toBe(false)
  }
}

function buildCompleteEnvLines(spec, { omitNames = [], useLegacyLastSuccess = false } = {}) {
  const omit = new Set(omitNames)
  const lastSuccessSet = new Set(spec.lastSuccess.primaryNames)
  const allRequired = [...spec.errorNames, ...spec.silentNames]
  const lines = []
  const fakeValues = []
  const presentNames = []

  let index = 0
  if (
    useLegacyLastSuccess &&
    spec.lastSuccess.legacyName &&
    !omit.has(spec.lastSuccess.legacyName)
  ) {
    const val = fakeSecretFor('legacy', index++)
    lines.push(`${spec.lastSuccess.legacyName}=${val}`)
    fakeValues.push(val)
    presentNames.push(spec.lastSuccess.legacyName)
  }

  for (const name of allRequired) {
    if (useLegacyLastSuccess && lastSuccessSet.has(name)) continue
    if (omit.has(name)) continue
    const val = fakeSecretFor(name, index++)
    lines.push(`${name}=${val}`)
    fakeValues.push(val)
    presentNames.push(name)
  }

  return { lines, fakeValues, presentNames }
}

function parseMissingSections(stdout) {
  const lines = stdout.trim().split('\n').filter(Boolean)
  const missingError = []
  const missingSilent = []
  let section = null
  for (const line of lines) {
    if (line === 'MISSING_ERROR' || line === 'MISSING_SILENT') {
      section = line
      continue
    }
    if (section === 'MISSING_ERROR') missingError.push(line)
    else if (section === 'MISSING_SILENT') missingSilent.push(line)
    else throw new Error(`Unexpected output line outside section: ${line}`)
  }
  return { missingError, missingSilent }
}

function listApiJsFiles(apiDir, rootDir) {
  const files = []
  function walk(dir) {
    const entries = readdirSync(dir, { withFileTypes: true }).sort((a, b) =>
      a.name.localeCompare(b.name)
    )
    for (const entry of entries) {
      const fullPath = path.join(dir, entry.name)
      if (entry.isDirectory()) {
        walk(fullPath)
      } else if (entry.isFile() && /\.(?:js|mjs|cjs)$/u.test(entry.name)) {
        const rel = path.relative(rootDir, fullPath).replace(/\\/g, '/')
        files.push(rel)
      }
    }
  }
  walk(apiDir)
  return files
}

function collectUncoveredApiStorePrefixes(sources, { repoRoot, spec }) {
  const excluded = new Set(Object.keys(FACTORY_BODY_EXCLUSIONS))
  const provenance = analyzeFactoryProvenance(sources, repoFileAccess(repoRoot))
  const { sites } = discoverConstructionSites(
    sources.filter((source) => !excluded.has(source.file)),
    provenance
  )
  const envPrefixLiterals = discoverEnvPrefixLiterals(sources)

  const tablePrefixes = new Map([
    [
      'api/_lib/append-log-store.js',
      Object.values(APPEND_LOG_KEYSPACES).map((entry) => entry.envPrefix),
    ],
    [
      'api/_lib/holdings-price-index-store.js',
      Object.values(HPI_KEYSPACES).map((entry) => entry.envPrefix),
    ],
  ])

  const discoveredPrefixes = new Set()
  for (const site of sites) {
    if (site.envPrefix) {
      discoveredPrefixes.add(site.envPrefix)
    } else if (tablePrefixes.has(site.file)) {
      for (const prefix of tablePrefixes.get(site.file)) discoveredPrefixes.add(prefix)
    }
  }
  for (const literal of envPrefixLiterals) {
    discoveredPrefixes.add(literal.value)
  }
  for (const row of STORAGE_KEYSPACES) {
    discoveredPrefixes.add(row.envPrefix)
  }

  const gcsDefaultPrefixes = new Set(
    STORAGE_KEYSPACES.filter((row) => row.effectivePrimaryDefault === 'gcs').map(
      (row) => row.envPrefix
    )
  )
  const registeredPrefixes = new Set(STORAGE_KEYSPACES.map((row) => row.envPrefix))
  const coveredEnvNames = new Set([...spec.errorNames, ...spec.silentNames])

  const unregistered = []
  const uncovered = []
  for (const prefix of [...discoveredPrefixes].sort()) {
    if (!registeredPrefixes.has(prefix)) unregistered.push(prefix)
    const envName = `STORAGE_PRIMARY_${prefix}`
    if (!coveredEnvNames.has(envName) && !gcsDefaultPrefixes.has(prefix)) {
      uncovered.push(prefix)
    }
  }

  return { unregistered, uncovered, discoveredPrefixes }
}

afterEach(() => {
  while (protectedFiles.length > 0) {
    const filePath = protectedFiles.pop()
    try {
      chmodSync(filePath, 0o600)
    } catch {
      // already removed
    }
  }
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()
    rmSync(dir, { recursive: true, force: true })
  }
})

describe('check-storage-env-names CLI & value protection', () => {
  const spec = discoverRequiredStorageEnvSpec()

  it('returns exit 0 and OK when all required names are set (split last-success) while optional gcs-default names are omitted', () => {
    const dir = makeTempDir()
    const { lines, fakeValues, presentNames } = buildCompleteEnvLines(spec)
    const unrelatedSecret = fakeSecretFor('unrelated', 901)
    const tokenSecret = fakeSecretFor('token', 902)
    lines.push(`UNRELATED_SECRET=${unrelatedSecret}`)
    lines.push(`BLOB_READ_WRITE_TOKEN=${tokenSecret}`)
    writeEnvLocal(dir, `${lines.join('\n')}\n`)

    const res = runChecker(['--env-dir', dir])
    expect(res.status, res.stderr).toBe(0)
    expect(res.stdout).toBe('OK\n')
    expect(res.stderr).toBe('')
    assertNoSecretLeak(
      res,
      [...fakeValues, unrelatedSecret, tokenSecret],
      [...presentNames, 'UNRELATED_SECRET', 'BLOB_READ_WRITE_TOKEN']
    )
  })

  it('accepts --env-dir=<dir> syntax and legacy STORAGE_PRIMARY_OPS_LAST_SUCCESS when split keys are absent', () => {
    const dir = makeTempDir()
    const { lines, fakeValues, presentNames } = buildCompleteEnvLines(spec, {
      useLegacyLastSuccess: true,
    })
    writeEnvLocal(dir, `${lines.join('\n')}\n`)

    const res = runChecker([`--env-dir=${dir}`])
    expect(res.status, res.stderr).toBe(0)
    expect(res.stdout).toBe('OK\n')
    expect(res.stderr).toBe('')
    assertNoSecretLeak(res, fakeValues, presentNames)
  })

  it('requires both split OPS_LAST_SUCCESS_PUBLIC/_PRIVATE when shadow toggles are set even if legacy is set', () => {
    const dir = makeTempDir()
    const { lines, fakeValues, presentNames } = buildCompleteEnvLines(spec, {
      useLegacyLastSuccess: true,
    })
    const shadowVal = fakeSecretFor('shadow-read', 910)
    lines.push(`STORAGE_SHADOW_READ_OPS_LAST_SUCCESS=${shadowVal}`)
    writeEnvLocal(dir, `${lines.join('\n')}\n`)

    const res = runChecker(['--env-dir', dir])
    expect(res.status).toBe(1)
    expect(res.stderr).toBe('')
    const { missingError, missingSilent } = parseMissingSections(res.stdout)
    expect(missingError).toEqual([
      'STORAGE_PRIMARY_OPS_LAST_SUCCESS_PRIVATE',
      'STORAGE_PRIMARY_OPS_LAST_SUCCESS_PUBLIC',
    ])
    expect(missingSilent).toEqual([])
    assertNoSecretLeak(
      res,
      [...fakeValues, shadowVal],
      [...presentNames, 'STORAGE_SHADOW_READ_OPS_LAST_SUCCESS']
    )
  })

  it('requires OPS_LAST_SUCCESS_PRIVATE when only OPS_LAST_SUCCESS_PUBLIC and legacy are set', () => {
    const dir = makeTempDir()
    const { lines, fakeValues, presentNames } = buildCompleteEnvLines(spec, {
      omitNames: ['STORAGE_PRIMARY_OPS_LAST_SUCCESS_PRIVATE'],
    })
    const legacyVal = fakeSecretFor('legacy-ignored', 911)
    lines.push(`STORAGE_PRIMARY_OPS_LAST_SUCCESS=${legacyVal}`)
    writeEnvLocal(dir, `${lines.join('\n')}\n`)

    const res = runChecker(['--env-dir', dir])
    expect(res.status).toBe(1)
    expect(res.stderr).toBe('')
    const { missingError, missingSilent } = parseMissingSections(res.stdout)
    expect(missingError).toEqual(['STORAGE_PRIMARY_OPS_LAST_SUCCESS_PRIVATE'])
    expect(missingSilent).toEqual([])
    assertNoSecretLeak(res, [...fakeValues, legacyVal], presentNames)
  })

  it('reports both OPS_LAST_SUCCESS_PUBLIC/_PRIVATE (never the deprecated legacy name) when all last-success envs are absent', () => {
    const dir = makeTempDir()
    const { lines, fakeValues, presentNames } = buildCompleteEnvLines(spec, {
      omitNames: [
        'STORAGE_PRIMARY_OPS_LAST_SUCCESS_PUBLIC',
        'STORAGE_PRIMARY_OPS_LAST_SUCCESS_PRIVATE',
      ],
    })
    writeEnvLocal(dir, `${lines.join('\n')}\n`)

    const res = runChecker(['--env-dir', dir])
    expect(res.status).toBe(1)
    expect(res.stderr).toBe('')
    const { missingError, missingSilent } = parseMissingSections(res.stdout)
    expect(missingError).toEqual([
      'STORAGE_PRIMARY_OPS_LAST_SUCCESS_PRIVATE',
      'STORAGE_PRIMARY_OPS_LAST_SUCCESS_PUBLIC',
    ])
    expect(missingSilent).toEqual([])
    assertNoSecretLeak(res, fakeValues, [...presentNames, 'STORAGE_PRIMARY_OPS_LAST_SUCCESS'])
  })

  it('reports single missing MISSING_ERROR names (NEWS_FEED and PORTFOLIO_HOLDINGS)', () => {
    for (const target of ['STORAGE_PRIMARY_NEWS_FEED', 'STORAGE_PRIMARY_PORTFOLIO_HOLDINGS']) {
      const dir = makeTempDir()
      const { lines, fakeValues, presentNames } = buildCompleteEnvLines(spec, {
        omitNames: [target],
      })
      writeEnvLocal(dir, `${lines.join('\n')}\n`)

      const res = runChecker(['--env-dir', dir])
      expect(res.status).toBe(1)
      expect(res.stderr).toBe('')
      expect(res.stdout).toBe(`MISSING_ERROR\n${target}\n`)
      assertNoSecretLeak(res, fakeValues, presentNames)
    }
  })

  it('reports single missing MISSING_SILENT name without MISSING_ERROR header', () => {
    const dir = makeTempDir()
    const { lines, fakeValues, presentNames } = buildCompleteEnvLines(spec, {
      omitNames: ['STORAGE_PRIMARY_PORTFOLIO_TRACKED_STOCKS'],
    })
    writeEnvLocal(dir, `${lines.join('\n')}\n`)

    const res = runChecker(['--env-dir', dir])
    expect(res.status).toBe(1)
    expect(res.stderr).toBe('')
    expect(res.stdout).toBe('MISSING_SILENT\nSTORAGE_PRIMARY_PORTFOLIO_TRACKED_STOCKS\n')
    assertNoSecretLeak(res, fakeValues, presentNames)
  })

  it('reports both MISSING_ERROR and MISSING_SILENT groups when both have missing entries', () => {
    const dir = makeTempDir()
    const { lines, fakeValues, presentNames } = buildCompleteEnvLines(spec, {
      omitNames: ['STORAGE_PRIMARY_MORNING_NOTE', 'STORAGE_PRIMARY_PORTFOLIO_TRACKED_STOCKS'],
    })
    writeEnvLocal(dir, `${lines.join('\n')}\n`)

    const res = runChecker(['--env-dir', dir])
    expect(res.status).toBe(1)
    expect(res.stderr).toBe('')
    expect(res.stdout).toBe(
      'MISSING_ERROR\nSTORAGE_PRIMARY_MORNING_NOTE\nMISSING_SILENT\nSTORAGE_PRIMARY_PORTFOLIO_TRACKED_STOCKS\n'
    )
    assertNoSecretLeak(res, fakeValues, presentNames)
  })

  it('treats empty values and empty or whitespace-only quotes as missing, while accepting quoted non-empty values', () => {
    const dir = makeTempDir()
    const { lines, fakeValues, presentNames } = buildCompleteEnvLines(spec, {
      omitNames: [
        'STORAGE_PRIMARY_DAILY_EVENTS',
        'STORAGE_PRIMARY_MORNING_NOTE',
        'STORAGE_PRIMARY_NEWS_FEED',
        'STORAGE_PRIMARY_RESEARCH',
        'STORAGE_PRIMARY_TELEMETRY',
        'STORAGE_PRIMARY_VALUATION',
        'STORAGE_PRIMARY_TDCC_CACHE',
        'STORAGE_PRIMARY_FINMIND_HEALTH',
      ],
    })
    const quotedSecretA = fakeSecretFor('quoted-double', 920)
    const quotedSecretB = fakeSecretFor('quoted-single', 921)
    lines.push(
      'STORAGE_PRIMARY_DAILY_EVENTS=',
      'STORAGE_PRIMARY_MORNING_NOTE=""',
      "STORAGE_PRIMARY_NEWS_FEED=''",
      'STORAGE_PRIMARY_RESEARCH="   "',
      "STORAGE_PRIMARY_TELEMETRY='   '",
      'STORAGE_PRIMARY_VALUATION="',
      `STORAGE_PRIMARY_TDCC_CACHE="${quotedSecretA}"`,
      `STORAGE_PRIMARY_FINMIND_HEALTH='${quotedSecretB}'`
    )
    writeEnvLocal(dir, `${lines.join('\n')}\n`)

    const res = runChecker(['--env-dir', dir])
    expect(res.status).toBe(1)
    expect(res.stderr).toBe('')
    const { missingError, missingSilent } = parseMissingSections(res.stdout)
    expect(missingError).toEqual([
      'STORAGE_PRIMARY_DAILY_EVENTS',
      'STORAGE_PRIMARY_MORNING_NOTE',
      'STORAGE_PRIMARY_NEWS_FEED',
      'STORAGE_PRIMARY_RESEARCH',
      'STORAGE_PRIMARY_TELEMETRY',
      'STORAGE_PRIMARY_VALUATION',
    ])
    expect(missingSilent).toEqual([])
    assertNoSecretLeak(
      res,
      [...fakeValues, quotedSecretA, quotedSecretB],
      [...presentNames, 'STORAGE_PRIMARY_TDCC_CACHE', 'STORAGE_PRIMARY_FINMIND_HEALTH']
    )
  })

  it('matches loadDotEnvLocal duplicate-line semantics exactly', () => {
    const dir = makeTempDir()
    const { lines, fakeValues, presentNames } = buildCompleteEnvLines(spec, {
      omitNames: [
        'STORAGE_PRIMARY_DAILY_EVENTS',
        'STORAGE_PRIMARY_NEWS_FEED',
        'STORAGE_PRIMARY_RESEARCH',
        'STORAGE_PRIMARY_VALUATION',
      ],
    })
    const firstVal = fakeSecretFor('dup-first', 930)
    const secondVal = fakeSecretFor('dup-second', 931)
    const thirdVal = fakeSecretFor('dup-third', 932)
    const blockedVal = fakeSecretFor('dup-blocked', 933)
    lines.push(
      // non-empty then empty -> first wins (present)
      `STORAGE_PRIMARY_DAILY_EVENTS=${firstVal}`,
      'STORAGE_PRIMARY_DAILY_EVENTS=',
      // empty unquoted then non-empty -> later non-empty fills it (present)
      'STORAGE_PRIMARY_NEWS_FEED=',
      `STORAGE_PRIMARY_NEWS_FEED=${secondVal}`,
      // empty quoted ("") then non-empty -> loadDotEnvLocal evaluates "" to '' so later fills it (present)
      'STORAGE_PRIMARY_RESEARCH=""',
      `STORAGE_PRIMARY_RESEARCH=${thirdVal}`,
      // quoted whitespace ("   ") then non-empty -> loadDotEnvLocal keeps '   ' (non-empty raw), parsePrimaryStore trims to '' (missing!)
      'STORAGE_PRIMARY_VALUATION="   "',
      `STORAGE_PRIMARY_VALUATION=${blockedVal}`
    )
    writeEnvLocal(dir, `${lines.join('\n')}\n`)

    const res = runChecker(['--env-dir', dir])
    expect(res.status).toBe(1)
    expect(res.stderr).toBe('')
    expect(res.stdout).toBe('MISSING_ERROR\nSTORAGE_PRIMARY_VALUATION\n')
    assertNoSecretLeak(
      res,
      [...fakeValues, firstVal, secondVal, thirdVal, blockedVal],
      [
        ...presentNames,
        'STORAGE_PRIMARY_DAILY_EVENTS',
        'STORAGE_PRIMARY_NEWS_FEED',
        'STORAGE_PRIMARY_RESEARCH',
      ]
    )
  })

  it('ignores comments and malformed lines without leaking their contents', () => {
    const dir = makeTempDir()
    const { lines, fakeValues, presentNames } = buildCompleteEnvLines(spec, {
      omitNames: ['STORAGE_PRIMARY_NEWS_FEED'],
    })
    const commentSecret = fakeSecretFor('comment', 940)
    const exportSecret = fakeSecretFor('export', 941)
    const spacedSecret = fakeSecretFor('spaced', 942)
    const lowerSecret = fakeSecretFor('lower', 943)
    const bareGarbage = fakeSecretFor('garbage', 944)
    lines.push(
      `# STORAGE_PRIMARY_NEWS_FEED=${commentSecret}`,
      `export STORAGE_PRIMARY_NEWS_FEED=${exportSecret}`,
      `STORAGE_PRIMARY_NEWS_FEED =${spacedSecret}`,
      `lowercase_key=${lowerSecret}`,
      `MALFORMED_LINE_WITHOUT_EQUALS_${bareGarbage}`
    )
    writeEnvLocal(dir, `${lines.join('\n')}\n`)

    const res = runChecker(['--env-dir', dir])
    expect(res.status).toBe(1)
    expect(res.stderr).toBe('')
    expect(res.stdout).toBe('MISSING_ERROR\nSTORAGE_PRIMARY_NEWS_FEED\n')
    assertNoSecretLeak(
      res,
      [...fakeValues, commentSecret, exportSecret, spacedSecret, lowerSecret, bareGarbage],
      [...presentNames, 'lowercase_key']
    )
  })

  it('fails with exit 2 and fixed ENOENT code when .env.local does not exist', () => {
    const dir = makeTempDir()
    const res = runChecker(['--env-dir', dir])
    expect(res.status).toBe(2)
    expect(res.stdout).toBe('')
    expect(res.stderr).toBe('ERROR: ENV_READ_FAILED (ENOENT)\n')
    expect(res.stderr).not.toContain(dir)
  })

  it('fails with exit 2 and fixed EACCES code without leaking file contents when .env.local is unreadable', () => {
    if (process.getuid?.() === 0) return
    const dir = makeTempDir()
    const { lines, fakeValues } = buildCompleteEnvLines(spec)
    const envPath = writeEnvLocal(dir, `${lines.join('\n')}\n`)
    chmodSync(envPath, 0o000)
    protectedFiles.push(envPath)

    const res = runChecker(['--env-dir', dir])
    expect(res.status).toBe(2)
    expect(res.stdout).toBe('')
    expect(res.stderr).toBe('ERROR: ENV_READ_FAILED (EACCES)\n')
    expect(res.stderr).not.toContain(dir)
    assertNoSecretLeak(res, fakeValues)
  })

  it('fails with exit 2 and fixed EISDIR code when .env.local is a directory', () => {
    const dir = makeTempDir()
    mkdirSync(path.join(dir, '.env.local'))

    const res = runChecker(['--env-dir', dir])
    expect(res.status).toBe(2)
    expect(res.stdout).toBe('')
    expect(res.stderr).toBe('ERROR: ENV_READ_FAILED (EISDIR)\n')
    expect(res.stderr).not.toContain(dir)
  })

  it('fails with exit 2 and fixed INVALID_ARGS on invalid CLI arguments without echoing argument values', () => {
    const fakeArgSecret = fakeSecretFor('cli-arg', 950)
    const badInvocations = [
      [],
      ['--env-dir'],
      ['--env-dir='],
      ['--env-dir', '   '],
      [`--unknown=${fakeArgSecret}`],
      ['--env-dir', '/tmp', '--env-dir', '/tmp'],
      ['--env-dir', '/tmp', fakeArgSecret],
    ]

    for (const args of badInvocations) {
      const res = runChecker(args)
      expect(res.status).toBe(2)
      expect(res.stdout).toBe('')
      expect(res.stderr).toBe('ERROR: INVALID_ARGS\n')
      assertNoSecretLeak(res, [fakeArgSecret])
    }
  })

  it('fails closed in discovery when registry is empty, malformed, or api scan finds no files', () => {
    expect(() => discoverRequiredStorageEnvSpec({ keyspaces: [] })).toThrow('EMPTY_REGISTRY')
    expect(() =>
      discoverRequiredStorageEnvSpec({
        keyspaces: [
          {
            envPrefix: 'BAD_ONE',
            factory: 'unknown-factory',
            effectivePrimaryDefault: 'vercel',
          },
        ],
      })
    ).toThrow('INVALID_REGISTRY')

    const emptyApiRoot = makeTempDir('empty-api-')
    mkdirSync(path.join(emptyApiRoot, 'api'))
    expect(() => discoverRequiredStorageEnvSpec({ repoRoot: emptyApiRoot })).toThrow(
      'EMPTY_API_SCAN'
    )
  })
})

describe('check-storage-env-names production throw proof & new-store drift guard', () => {
  const spec = discoverRequiredStorageEnvSpec()

  async function probeRowInProduction(row) {
    const observe = row.observe
    const mod = await import(pathToFileURL(path.join(REPO_ROOT, observe.module)).href)
    const target = mod[observe.export]

    if (observe.kind === 'hybrid-store') {
      return target.resolveStoragePolicy({})
    }
    if (observe.kind === 'hybrid-factory') {
      return target(...(observe.args || [])).resolveStoragePolicy({})
    }
    if (observe.kind === 'mode-fn') {
      const result = target(...(observe.args || []))
      return observe.pick ? result[observe.pick] : result
    }
    if (observe.kind === 'injected-backend') {
      const spyBackend = {
        async read() {
          return null
        },
        async write() {
          return {}
        },
      }
      return await target.read(observe.params, {
        gcsBackend: spyBackend,
        vercelBackend: spyBackend,
        localBackend: spyBackend,
        logger: { warn() {}, info() {}, error() {}, log() {}, debug() {} },
      })
    }
    throw new Error(`Unsupported observe kind: ${observe.kind}`)
  }

  it('proves every MISSING_ERROR name throws STORAGE_PRIMARY_NOT_CONFIGURED under NODE_ENV=production', async () => {
    const savedEnv = { ...process.env }
    const rowByPrimaryName = new Map(
      STORAGE_KEYSPACES.map((row) => [`STORAGE_PRIMARY_${row.envPrefix}`, row])
    )
    const directErrorSet = new Set(spec.directErrorNames)

    try {
      for (const errorName of spec.errorNames) {
        for (const key of Object.keys(process.env)) {
          if (
            key.startsWith('STORAGE_') ||
            key === 'VERCEL' ||
            key === 'APP_ENV' ||
            key === 'VERCEL_ENV'
          ) {
            delete process.env[key]
          }
        }
        process.env.NODE_ENV = 'production'

        // Isolate split last-success checks so each row triggers its own missing env error.
        if (errorName === 'STORAGE_PRIMARY_OPS_LAST_SUCCESS_PUBLIC') {
          process.env.STORAGE_PRIMARY_OPS_LAST_SUCCESS_PRIVATE = 'gcs'
        } else if (errorName === 'STORAGE_PRIMARY_OPS_LAST_SUCCESS_PRIVATE') {
          process.env.STORAGE_PRIMARY_OPS_LAST_SUCCESS_PUBLIC = 'gcs'
        }

        let caught = null
        if (errorName === 'STORAGE_PRIMARY_PORTFOLIO_HOLDINGS') {
          try {
            resolvePortfolioReadBackend()
          } catch (error) {
            caught = error
          }
        } else if (directErrorSet.has(errorName)) {
          throw new Error(`Missing production probe for direct error name: ${errorName}`)
        } else {
          const row = rowByPrimaryName.get(errorName)
          expect(row, `Missing registry row for ${errorName}`).toBeDefined()
          try {
            await probeRowInProduction(row)
          } catch (error) {
            caught = error
          }
        }

        expect(caught, `${errorName} must throw in NODE_ENV=production`).not.toBeNull()
        expect(caught.code, `${errorName} must throw STORAGE_PRIMARY_NOT_CONFIGURED`).toBe(
          'STORAGE_PRIMARY_NOT_CONFIGURED'
        )
        expect(caught.message, `${errorName} error message must name ${errorName}`).toContain(
          errorName
        )
      }
    } finally {
      for (const key of Object.keys(process.env)) delete process.env[key]
      Object.assign(process.env, savedEnv)
    }
  })

  it('proves MISSING_SILENT falls back to vercel and excluded gcs-default rows default to gcs without throwing in production', async () => {
    const savedEnv = { ...process.env }

    try {
      for (const key of Object.keys(process.env)) {
        if (
          key.startsWith('STORAGE_') ||
          key === 'VERCEL' ||
          key === 'APP_ENV' ||
          key === 'VERCEL_ENV'
        ) {
          delete process.env[key]
        }
      }
      process.env.NODE_ENV = 'production'

      for (const row of STORAGE_KEYSPACES) {
        const envName = `STORAGE_PRIMARY_${row.envPrefix}`
        if (spec.silentNames.includes(envName)) {
          const policy = await probeRowInProduction(row)
          expect(policy.primary).toBe('vercel')
          continue
        }
        if (row.effectivePrimaryDefault === 'gcs') {
          const policy = await probeRowInProduction(row)
          expect(policy.primary).toBe('gcs')
          if (!spec.directErrorNames.includes(envName)) {
            expect(spec.errorNames).not.toContain(envName)
          }
        }
      }

      // Verify last-success-store legacy-only vs split-shadow behavior in production.
      process.env.STORAGE_PRIMARY_OPS_LAST_SUCCESS = 'gcs-only'
      const legacyMode = getLastSuccessStorageMode()
      expect(legacyMode.public.primary).toBe('gcs')
      expect(legacyMode.private.primary).toBe('gcs')

      process.env.STORAGE_SHADOW_READ_OPS_LAST_SUCCESS = 'false'
      expect(() => getLastSuccessStorageMode()).toThrow(
        /STORAGE_PRIMARY_NOT_CONFIGURED|explicitly configured/
      )
    } finally {
      for (const key of Object.keys(process.env)) delete process.env[key]
      Object.assign(process.env, savedEnv)
    }
  })

  it('covers every store construction site in api/ and fails if an uncovered store is introduced', () => {
    const apiFiles = listApiJsFiles(path.join(REPO_ROOT, 'api'), REPO_ROOT).filter(
      (file) => !Object.hasOwn(GATE_SELF_EXCLUSIONS, file)
    )
    const sources = apiFiles.map((file) => {
      const source = readFileSync(path.join(REPO_ROOT, file), 'utf8')
      return { file, source, ast: parseSource(source, file) }
    })

    const { unregistered, uncovered, discoveredPrefixes } = collectUncoveredApiStorePrefixes(
      sources,
      { repoRoot: REPO_ROOT, spec }
    )
    expect(discoveredPrefixes.size).toBe(STORAGE_KEYSPACES.length)
    expect(unregistered).toEqual([])
    expect(uncovered).toEqual([])

    // Negative test: adding a new singleton store in api/_lib that is not covered
    // by STORAGE_KEYSPACES/spec MUST turn this check red.
    const fakeStoreCode = [
      "import { createSingletonStore } from './singleton-store.js'",
      "export const uncoveredTestStore = createSingletonStore({ keyspaceId: 'test.uncovered', envPrefix: 'UNCOVERED_TEST_STORE' })",
    ].join('\n')
    const augmentedSources = [
      ...sources,
      {
        file: 'api/_lib/uncovered-test-store.js',
        source: fakeStoreCode,
        ast: parseSource(fakeStoreCode, 'api/_lib/uncovered-test-store.js'),
      },
    ]
    const drift = collectUncoveredApiStorePrefixes(augmentedSources, {
      repoRoot: REPO_ROOT,
      spec,
    })
    expect(drift.unregistered).toContain('UNCOVERED_TEST_STORE')
    expect(drift.uncovered).toContain('UNCOVERED_TEST_STORE')
  })

  it('discovers direct createPrimaryStoreNotConfiguredError calls while ignoring comments and regexes', () => {
    const tmpApi = makeTempDir('api-direct-scan-')
    mkdirSync(path.join(tmpApi, 'cron'), { recursive: true })
    mkdirSync(path.join(tmpApi, '_lib'), { recursive: true })
    writeFileSync(
      path.join(tmpApi, '_lib/singleton-store.js'),
      'export function createPrimaryStoreNotConfiguredError(envName) { return new Error(envName) }\n',
      'utf8'
    )
    writeFileSync(
      path.join(tmpApi, 'cron/example.js'),
      [
        "// createPrimaryStoreNotConfiguredError('STORAGE_PRIMARY_COMMENTED_OUT')",
        "/* createPrimaryStoreNotConfiguredError('STORAGE_PRIMARY_BLOCK_COMMENT') */",
        "const re = /createPrimaryStoreNotConfiguredError\\('STORAGE_PRIMARY_REGEX_FAKE'\\)/",
        "const s = '/* not a comment */'",
        "export function check() { throw createPrimaryStoreNotConfiguredError('STORAGE_PRIMARY_NEW_DIRECT') }",
      ].join('\n'),
      'utf8'
    )

    expect(discoverDirectNotConfiguredEnvNames(tmpApi)).toEqual(['STORAGE_PRIMARY_NEW_DIRECT'])
  })
})
