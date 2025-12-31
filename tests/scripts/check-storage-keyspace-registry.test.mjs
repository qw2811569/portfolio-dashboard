// @vitest-environment node
// #1119 A0 — check:storage-keyspace-registry. Every fixture below is one defect on top
// of a world that is green; each test asserts the baseline is green AND the defect is red.
import { execFileSync, spawnSync } from 'node:child_process'
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { describe, expect, it } from 'vitest'

import { buildProbeEnv, runProbe } from '../../scripts/check-storage-keyspace-registry.mjs'
import {
  APPROVED_USES,
  CONSTRUCT_SCENARIOS,
  DIAG_SCENARIOS,
  ENV_NAME_EXCLUSIONS,
  FACTORY_BODY_EXCLUSIONS,
  GATE_SELF_EXCLUSIONS,
  REVIEWED_DYNAMIC_LOADS,
  REVIEWED_UNOBSERVED,
  ROOT_FACTORY_MODULES,
  analyzeFactoryProvenance,
  checkRegistry,
  collectTestTitles,
  collectTopLevelConsts,
  discoverConstructionSites,
  discoverEnvNameSites,
  discoverEnvPrefixLiterals,
  indexFunctions,
  inspectTableProjections,
  isTestOrFixturePath,
  listCandidateFiles,
  loadSources,
  mayHoldEnvNames,
  parseSource,
  registryReferencedFiles,
  repoFileAccess,
} from '../../scripts/lib/storage-keyspace-discovery.mjs'

const REPO = process.cwd()
const CLI = join(REPO, 'scripts/check-storage-keyspace-registry.mjs')
const E2E_TIMEOUT_MS = 90_000

const A_STORE = `import { createHybridStore } from './hybrid-store.js'

const A_AUTHORITY = 'remote'
export const aStore = createHybridStore({
  keyspaceId: 'a.keyspace',
  envPrefix: 'AAA',
  authoritySource: A_AUTHORITY,
  promoteOnFallback: true,
  storagePolicyFallback: 'gcs',
})
function assertAPolicy(options) {
  if (aStore.resolveStoragePolicy(options).primary !== 'gcs') throw new Error('not gcs')
}
export async function writeAIfVersion(payload, token, options = {}) {
  assertAPolicy(options)
  return aStore.writeIfVersion('a.json', payload, token, options)
}
export async function writeAPlain(payload) {
  return aStore.write('a.json', payload)
}
export const configured = () => String(process.env.STORAGE_PRIMARY_AAA || '')
`
const B_STORE = `import { createSingletonStore } from './singleton-store.js'

export const bStore = createSingletonStore({
  keyspaceId: 'b.keyspace',
  envPrefix: 'BBB',
  vercelKey: () => 'b.json',
})
export async function writeB(payload) {
  return bStore.write({}, payload)
}
`
const A_TEST = `it('refuses a non-gcs primary', () => {})\n`
// stub root factory modules (ROOT_FACTORY_MODULES must find their exports; bodies are excluded)
const ROOT_STUBS = {
  'api/_lib/hybrid-store.js': 'export function createHybridStore(options) {\n  return options\n}\n',
  'api/_lib/singleton-store.js':
    'export function createSingletonStore(options) {\n  return options\n}\nexport function createEnvStoragePolicyResolver(options) {\n  return () => options\n}\nexport const DEFAULT_PRIMARY_STORE = "vercel"\n',
  'api/_lib/prefix-store.js': 'export function createPrefixStore(options) {\n  return options\n}\n',
}
const BASE_FILES = {
  ...ROOT_STUBS,
  'api/_lib/a-store.js': A_STORE,
  'api/_lib/b-store.js': B_STORE,
  'tests/a.test.js': A_TEST,
}

function baseRegistry() {
  return {
    ROLE_CONTRACTS: ['create-only', 'cas', 'append-cas', 'lww'],
    CAS_CONTRACTS: ['create-only', 'cas', 'append-cas'],
    A0_GUARD_STATUSES: ['pending', 'not-required'],
    REVIEWED_DYNAMIC_ENV_SITES: [],
    STORAGE_KEYSPACES: [
      {
        envPrefix: 'AAA',
        keyspaceId: 'a.keyspace',
        factory: 'hybrid',
        definedIn: 'api/_lib/a-store.js',
        sites: [{ file: 'api/_lib/a-store.js', factory: 'hybrid' }],
        observe: { kind: 'hybrid-store', module: 'api/_lib/a-store.js', export: 'aStore' },
        construction: {
          authoritySource: 'remote',
          promoteOnFallback: true,
          storagePolicyFallback: 'gcs',
        },
        effectivePrimaryDefault: 'gcs',
        envAliases: [],
        diag: {
          listed: true,
          knownMismatch: [
            'unset:primary',
            'last-success-shadow:primary',
            'last-success-legacy:primary',
          ],
        },
        roles: [
          {
            role: 'doc',
            contract: 'cas',
            writers: ['api/_lib/a-store.js#writeAIfVersion'],
            runtimeGuard: {
              status: 'pending',
              guardPresent: {
                guard: 'api/_lib/a-store.js#assertAPolicy',
                checks: 'resolveStoragePolicy',
                invokedFrom: [{ fn: 'api/_lib/a-store.js#writeAIfVersion' }],
                witness: { file: 'tests/a.test.js', testName: 'refuses a non-gcs primary' },
              },
            },
          },
          {
            role: 'doc-plain',
            contract: 'lww',
            writers: ['api/_lib/a-store.js#writeAPlain'],
            runtimeGuard: { status: 'not-required' },
            bypassOf: 'doc',
          },
        ],
        findings: [],
      },
      {
        envPrefix: 'BBB',
        keyspaceId: 'b.keyspace',
        factory: 'singleton',
        definedIn: 'api/_lib/b-store.js',
        sites: [{ file: 'api/_lib/b-store.js', factory: 'singleton' }],
        observe: {
          kind: 'injected-backend',
          module: 'api/_lib/b-store.js',
          export: 'bStore',
          params: {},
        },
        construction: null,
        effectivePrimaryDefault: 'vercel',
        envAliases: [],
        diag: { listed: false, knownMismatch: [] },
        roles: [
          {
            role: 'latest',
            contract: 'lww',
            writers: ['api/_lib/b-store.js#writeB'],
            runtimeGuard: { status: 'not-required' },
          },
        ],
        findings: [],
      },
    ],
  }
}

const policy = (primary, shadowRead = false, shadowWrite = false) => ({
  primary,
  shadowRead,
  shadowWrite,
})

function baseProbe() {
  const observations = { AAA: {}, BBB: {} }
  const diag = {}
  for (const scenario of DIAG_SCENARIOS) {
    observations.AAA[scenario.id] = policy('gcs')
    observations.BBB[scenario.id] = policy('vercel')
    // the fixture diag misreports AAA the way the real diag misreports CLOSE_PRICE (F6)
    diag[scenario.id] = [{ prefix: 'AAA', ...policy('vercel') }]
  }
  return { envKeys: ['NODE_ENV', 'PATH'], observations, diag, tables: {} }
}

/** Build the fixture tree, run discovery + checkRegistry, clean up. Returns problems. */
function run({
  files = {},
  registry: editRegistry,
  probe: editProbe,
  tracked: editTracked,
  reviewedUnobserved = {},
  reviewedDynamicLoads = {},
} = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'storage-keyspace-registry-'))
  try {
    const all = { ...BASE_FILES, ...files }
    const present = Object.keys(all).filter((file) => all[file] != null)
    for (const file of present) {
      mkdirSync(dirname(join(dir, file)), { recursive: true })
      writeFileSync(join(dir, file), all[file])
    }
    const allSources = loadSources(
      dir,
      present.filter((file) => !isTestOrFixturePath(file))
    )
    const provenance = analyzeFactoryProvenance(allSources, repoFileAccess(dir))
    const sources = allSources.filter(
      (source) => !Object.hasOwn(FACTORY_BODY_EXCLUSIONS, source.file)
    )
    const { sites, strayReferences, loaderProblems, dynamicLoads } = discoverConstructionSites(
      sources,
      provenance
    )
    const { names, dynamic } = discoverEnvNameSites(sources.filter(mayHoldEnvNames))
    const registry = baseRegistry()
    editRegistry?.(registry)
    let probe = baseProbe()
    // an edit returning a string replaces the probe with that failure message
    const replaced = editProbe?.(probe)
    if (typeof replaced === 'string') probe = replaced
    const { functionFiles, witnessFiles } = registryReferencedFiles(registry)
    const parse = (file) =>
      existsSync(join(dir, file)) ? parseSource(readFileSync(join(dir, file), 'utf8'), file) : null
    const functionIndexes = new Map(
      functionFiles.filter((f) => parse(f)).map((f) => [f, indexFunctions(parse(f))])
    )
    const testTitles = new Map(
      witnessFiles.filter((f) => parse(f)).map((f) => [f, collectTestTitles(parse(f))])
    )
    const trackedFiles = new Set(present)
    editTracked?.(trackedFiles)
    return checkRegistry({
      registry,
      sites,
      strayReferences,
      loaderProblems,
      dynamicLoads,
      provenanceProblems: provenance.problems,
      projectionProblems: inspectTableProjections(allSources, registry),
      reviewedDynamicLoads,
      envNames: names,
      envDynamic: dynamic,
      envPrefixLiterals: discoverEnvPrefixLiterals(sources),
      fileConsts: new Map(
        registry.STORAGE_KEYSPACES.flatMap((row) => row.sites)
          .filter((site) => site.keyspaceConst && parse(site.file))
          .map((site) => [site.file, collectTopLevelConsts(parse(site.file))])
      ),
      probe,
      functionIndexes,
      testTitles,
      trackedFiles,
      reviewedUnobserved,
    }).problems
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}

const expectRed = (problems, pattern) => {
  expect(
    problems.some((problem) => pattern.test(problem)),
    problems.join('\n')
  ).toBe(true)
}
const aRow = (registry) => registry.STORAGE_KEYSPACES[0]
const bRow = (registry) => registry.STORAGE_KEYSPACES[1]

describe('check:storage-keyspace-registry — fixture world', () => {
  it('baseline fixture is green', () => {
    expect(run()).toEqual([])
  })

  it('M1 an unregistered createHybridStore is red', () => {
    const problems = run({
      files: {
        'api/_lib/zz-store.js': `import { createHybridStore } from './hybrid-store.js'\nexport const zz = createHybridStore({ keyspaceId: 'zz', envPrefix: 'ZZ', authoritySource: 'remote' })\n`,
      },
    })
    expectRed(problems, /zz-store\.js:2 .*envPrefix 'ZZ' is not registered/)
  })

  it.each([
    [
      'injected parameter-default alias',
      `import { createHybridStore } from './hybrid-store.js'\nexport function make({ createHybridStoreImpl = createHybridStore } = {}) {\n  return createHybridStoreImpl({ keyspaceId: 'y', envPrefix: 'YY' })\n}\n`,
    ],
    [
      'import … as alias',
      `import { createHybridStore as mk } from './hybrid-store.js'\nexport const y = mk({ keyspaceId: 'y', envPrefix: 'YY' })\n`,
    ],
    [
      'namespace import',
      `import * as h from './hybrid-store.js'\nexport const y = h.createHybridStore({ keyspaceId: 'y', envPrefix: 'YY' })\n`,
    ],
  ])('M2 an unregistered construction through %s is red', (_label, source) => {
    expectRed(
      run({ files: { 'api/_lib/yy-store.js': source } }),
      /yy-store\.js:\d+ .*envPrefix 'YY' is not registered/
    )
  })

  it('M2b a factory passed around as a value is an unreviewed construction path', () => {
    const problems = run({
      files: {
        'api/_lib/yy-store.js': `import { createHybridStore } from './hybrid-store.js'\nexport const factories = [createHybridStore]\n`,
      },
    })
    expectRed(problems, /yy-store\.js:2 createHybridStore used as a value/)
  })

  it('M3 a computed envPrefix that is not a reviewed table site is red', () => {
    const problems = run({
      files: {
        'api/_lib/yy-store.js': `import { createHybridStore } from './hybrid-store.js'\nfunction pick() { return 'YY' }\nexport const y = createHybridStore({ keyspaceId: 'y', envPrefix: pick() })\n`,
      },
    })
    expectRed(problems, /computed envPrefix \(pick\(\)\) in <module> is not registered/)
  })

  it('M3b a computed authoritySource on a registered site fails closed', () => {
    const problems = run({
      files: {
        'api/_lib/a-store.js': A_STORE.replace(
          'authoritySource: A_AUTHORITY',
          'authoritySource: pickAuthority()'
        ),
      },
    })
    expectRed(
      problems,
      /a-store\.js:4: authoritySource is not a literal or same-file const \(pickAuthority\(\)\)/
    )
  })

  it('M4 a registry row whose construction is gone is stale', () => {
    expectRed(
      run({ files: { 'api/_lib/b-store.js': null } }),
      /\[BBB\]: no singleton construction found in api\/_lib\/b-store\.js — stale/
    )
    const problems = run({
      registry: (registry) =>
        registry.STORAGE_KEYSPACES.push({
          ...structuredClone(bRow(registry)),
          envPrefix: 'DDD',
          keyspaceId: 'd',
          roles: [],
        }),
      probe: (probe) => {
        probe.observations.DDD = structuredClone(probe.observations.BBB)
      },
    })
    expectRed(problems, /\[DDD\]: no singleton construction found .* — stale row\/site/)
  })

  it.each([
    [
      'authoritySource',
      'local',
      /authoritySource = "remote" but .*construction\.authoritySource = "local"/,
    ],
    [
      'promoteOnFallback',
      false,
      /promoteOnFallback = true but .*construction\.promoteOnFallback = false/,
    ],
    [
      'storagePolicyFallback',
      null,
      /storagePolicyFallback = "gcs" but .*construction\.storagePolicyFallback = null/,
    ],
  ])('M5 registry construction.%s disagreeing with the code is red', (field, value, pattern) => {
    expectRed(
      run({ registry: (registry) => (aRow(registry).construction[field] = value) }),
      pattern
    )
  })

  it('M5b a construction arg the call does not pass but the registry pins is red', () => {
    const problems = run({
      files: { 'api/_lib/a-store.js': A_STORE.replace("  storagePolicyFallback: 'gcs',\n", '') },
    })
    expectRed(problems, /storagePolicyFallback not passed \(factory default\) but .*= "gcs"/)
  })

  it('M6 CAS role with authoritySource local is red even when registry and code agree (#1119 item 3)', () => {
    const problems = run({
      files: {
        'api/_lib/a-store.js': A_STORE.replace(
          "const A_AUTHORITY = 'remote'",
          "const A_AUTHORITY = 'local'"
        ),
      },
      registry: (registry) => (aRow(registry).construction.authoritySource = 'local'),
    })
    expect(problems.filter((problem) => /construction\.authoritySource/.test(problem))).toEqual([])
    expectRed(
      problems,
      /\[AAA\] declares doc:cas but authoritySource is 'local' — #1119 item 3 requires 'remote'/
    )
  })

  it('M6b CAS role with authoritySource omitted (factory default local) is red', () => {
    const problems = run({
      files: { 'api/_lib/a-store.js': A_STORE.replace('  authoritySource: A_AUTHORITY,\n', '') },
      registry: (registry) => (aRow(registry).construction.authoritySource = null),
    })
    expectRed(problems, /authoritySource is 'local' \(factory default\)/)
  })

  it('M7 an observed effective primary that differs from the declaration is red', () => {
    const problems = run({ probe: (probe) => (probe.observations.AAA.unset = policy('vercel')) })
    expectRed(
      problems,
      /\[AAA\] with no env the store runs on 'vercel', but .*effectivePrimaryDefault = 'gcs'/
    )
    expectRed(
      run({ probe: (probe) => (probe.observations.BBB.unset = { error: 'boom' }) }),
      /\[BBB\] effective policy not observed: boom/
    )
    expectRed(run({ probe: () => 'probe exit 1: crash' }), /probe failed: probe exit 1: crash/)
  })

  it('M8 diag mismatch set must equal knownMismatch exactly (one more, one less)', () => {
    const fewer = run({ registry: (registry) => aRow(registry).diag.knownMismatch.shift() })
    expectRed(
      fewer,
      /\[AAA\] diag differs from the store on unset:primary — not in .*knownMismatch/
    )
    const more = run({
      registry: (registry) => aRow(registry).diag.knownMismatch.push('unset:shadowRead'),
    })
    expectRed(more, /\[AAA\] diag now agrees with the store on unset:shadowRead — remove it/)
    // a fixed diag (what A2 will do) turns every declared misreport red until it is removed
    const fixed = run({
      probe: (probe) => {
        for (const scenario of DIAG_SCENARIOS)
          probe.diag[scenario.id] = [{ prefix: 'AAA', ...policy('gcs') }]
      },
    })
    expectRed(fixed, /diag now agrees with the store on unset:primary/)
  })

  it('M9 diag rows must be registered and diag.listed must match what diag prints', () => {
    const unknown = run({
      probe: (probe) => {
        for (const scenario of DIAG_SCENARIOS)
          probe.diag[scenario.id].push({ prefix: 'QQQ', ...policy('vercel') })
      },
    })
    expectRed(unknown, /api\/__diag\/storage\.js lists 'QQQ', which is not registered/)
    expectRed(
      run({ registry: (registry) => (bRow(registry).diag.listed = true) }),
      /\[BBB\]\.diag\.listed = true but api\/__diag\/storage\.js does not list it/
    )
    expectRed(
      run({ registry: (registry) => (aRow(registry).diag.listed = false) }),
      /lists AAA but .*\[AAA\]\.diag\.listed = false/
    )
  })

  it('M10 A0 status vocabulary: enforced, CAS role not-required, pending without evidence are red', () => {
    expectRed(
      run({ registry: (registry) => (aRow(registry).roles[0].runtimeGuard.status = 'enforced') }),
      /'enforced' is forbidden in A0/
    )
    expectRed(
      run({
        registry: (registry) => (aRow(registry).roles[0].runtimeGuard = { status: 'not-required' }),
      }),
      /role doc: cas role must be runtimeGuard\.status 'pending'/
    )
    expectRed(
      run({
        registry: (registry) => (aRow(registry).roles[0].runtimeGuard = { status: 'pending' }),
      }),
      /role doc: pending needs a finding or guardPresent/
    )
    expectRed(
      run({
        registry: (registry) =>
          (aRow(registry).roles[1].runtimeGuard = { status: 'pending', finding: 'x' }),
      }),
      /role doc-plain: lww role must be runtimeGuard\.status 'not-required'/
    )
  })

  it('M11 guard / invocation / witness pointers are verified', () => {
    expectRed(
      run({
        registry: (registry) =>
          (aRow(registry).roles[0].runtimeGuard.guardPresent.guard = 'api/_lib/a-store.js#nope'),
      }),
      /guardPresent\.guard api\/_lib\/a-store\.js#nope not found/
    )
    expectRed(
      run({ files: { 'api/_lib/a-store.js': A_STORE.replace('  assertAPolicy(options)\n', '') } }),
      /invokedFrom api\/_lib\/a-store\.js#writeAIfVersion no longer calls assertAPolicy/
    )
    expectRed(
      run({
        registry: (registry) =>
          (aRow(registry).roles[0].runtimeGuard.guardPresent.witness.testName = 'renamed'),
      }),
      /no test titled "renamed" in tests\/a\.test\.js/
    )
    expectRed(
      run({ tracked: (tracked) => tracked.delete('tests/a.test.js') }),
      /witness tests\/a\.test\.js is not tracked/
    )
    expectRed(
      run({
        registry: (registry) =>
          (aRow(registry).roles[0].writers = ['api/_lib/a-store.js#writeGone']),
      }),
      /writers: api\/_lib\/a-store\.js#writeGone not found/
    )
  })

  it('M12 env names: unknown literal name and unreviewed dynamic name are red; reviewed list is exact', () => {
    const literal = run({
      files: {
        'api/_lib/raw.js': 'export const raw = () => process.env.STORAGE_PRIMARY_UNKNOWN\n',
      },
    })
    expectRed(
      literal,
      /raw\.js:1 STORAGE_PRIMARY_UNKNOWN \(in raw\) is not a registered keyspace env name/
    )
    const dynamicSource =
      'export function readPrimary(name) {\n  return process.env[`STORAGE_PRIMARY_${name}`]\n}\n'
    const dynamic = run({ files: { 'api/_lib/raw.js': dynamicSource } })
    expectRed(
      dynamic,
      /api\/_lib\/raw\.js readPrimary \(line 2\): STORAGE_\* env name assembled from an unpinned value/
    )
    const reviewed = (count) => (registry) =>
      registry.REVIEWED_DYNAMIC_ENV_SITES.push({
        file: 'api/_lib/raw.js',
        function: 'readPrimary',
        count,
        covers: ['AAA'],
      })
    expect(run({ files: { 'api/_lib/raw.js': dynamicSource }, registry: reviewed(1) })).toEqual([])
    expectRed(
      run({ files: { 'api/_lib/raw.js': dynamicSource }, registry: reviewed(2) }),
      /1 dynamic env-name site\(s\) .* says 2/
    )
    expectRed(
      run({ registry: reviewed(1) }),
      /REVIEWED_DYNAMIC_ENV_SITES api\/_lib\/raw\.js#readPrimary: no longer found/
    )
    const concatenated = run({
      files: {
        'api/_lib/raw.js': "export const raw = (x) => process.env['STORAGE_SHADOW_WRITE_' + x]\n",
      },
    })
    expectRed(concatenated, /api\/_lib\/raw\.js raw \(line 1\): STORAGE_\* env name assembled/)
    // a template the file pins through a top-level const is a literal name, not dynamic
    const pinned = run({
      files: {
        'api/_lib/raw.js':
          "const P = 'AAA'\nexport const raw = () => process.env[`STORAGE_SHADOW_READ_${P}`]\n",
      },
    })
    expect(pinned).toEqual([])
  })

  it('M12b an envPrefix literal in a keyspace table that the registry lacks is red', () => {
    const problems = run({
      files: {
        'scripts/migrate.mjs': "export const TABLE = [{ envPrefix: 'NEWKS', keyspace: 'new' }]\n",
      },
    })
    expectRed(
      problems,
      /scripts\/migrate\.mjs:1 envPrefix 'NEWKS' \(in <module>\) is not registered/
    )
  })

  it('M12c an envAlias nothing reads is stale', () => {
    const problems = run({
      registry: (registry) => aRow(registry).envAliases.push('STORAGE_PRIMARY_AAA_LEGACY'),
    })
    expectRed(problems, /envAliases 'STORAGE_PRIMARY_AAA_LEGACY' is read nowhere/)
  })

  it('table-backed rows must equal the runtime table both ways', () => {
    const tableRow = (registry) => {
      const row = structuredClone(bRow(registry))
      Object.assign(row, {
        envPrefix: 'TTT_LOG',
        keyspaceId: 't_log',
        factory: 'append-log',
        definedIn: 'api/_lib/t.js',
        sites: [
          {
            file: 'api/_lib/t.js',
            factory: 'append-log',
            table: { module: 'api/_lib/t.js', export: 'T' },
          },
        ],
        observe: { kind: 'mode-fn', module: 'api/_lib/t.js', export: 'mode', args: [] },
      })
      registry.STORAGE_KEYSPACES.push(row)
    }
    const probeWith = (entries) => (probe) => {
      probe.observations.TTT_LOG = structuredClone(probe.observations.BBB)
      probe.tables['api/_lib/t.js#T'] = entries
    }
    expect(
      run({ registry: tableRow, probe: probeWith([{ envPrefix: 'TTT_LOG', keyspaceId: 't_log' }]) })
    ).toEqual([])
    expectRed(
      run({
        registry: tableRow,
        probe: probeWith([
          { envPrefix: 'TTT_LOG', keyspaceId: 't_log' },
          { envPrefix: 'NEW_LOG', keyspaceId: 'n' },
        ]),
      }),
      /api\/_lib\/t\.js#T: envPrefix 'NEW_LOG' is not registered/
    )
    expectRed(
      run({ registry: tableRow, probe: probeWith([]) }),
      /\[TTT_LOG\]: not in api\/_lib\/t\.js#T — stale row/
    )
  })

  it('M13 the file list takes untracked-but-not-ignored files, skips ignored files and tests', () => {
    const dir = mkdtempSync(join(tmpdir(), 'storage-keyspace-git-'))
    try {
      execFileSync('git', ['init', '-q'], { cwd: dir })
      const write = (file, text) => {
        mkdirSync(dirname(join(dir, file)), { recursive: true })
        writeFileSync(join(dir, file), text)
      }
      write('.gitignore', 'api/ignored-store.js\n')
      write('api/_lib/new-store.js', A_STORE)
      write('api/ignored-store.js', A_STORE)
      write('api/_lib/new-store.test.js', A_STORE)
      write('scripts/fixtures/x.mjs', A_STORE)
      write('docs/elsewhere.js', A_STORE)
      expect(listCandidateFiles(dir)).toEqual(['api/_lib/new-store.js'])
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('R-via an explicit `via` must be called or set to literal true — a mention is not enough', () => {
    const viaEntry = (via) => (registry) =>
      aRow(registry).roles[0].runtimeGuard.guardPresent.invokedFrom.push({
        fn: 'api/_lib/c.js#callA',
        via,
      })
    const caller = (flag) =>
      `import { writeAIfVersion } from './a-store.js'\nexport function callA() {\n  return writeAIfVersion(1, null, { requireRemote: ${flag} })\n}\n`
    expect(
      run({ files: { 'api/_lib/c.js': caller('true') }, registry: viaEntry('requireRemote') })
    ).toEqual([])
    expectRed(
      run({ files: { 'api/_lib/c.js': caller('false') }, registry: viaEntry('requireRemote') }),
      /invokedFrom api\/_lib\/c\.js#callA no longer calls or sets requireRemote: true/
    )
    expect(
      run({ files: { 'api/_lib/c.js': caller('true') }, registry: viaEntry('writeAIfVersion') })
    ).toEqual([])
    expectRed(
      run({
        files: { 'api/_lib/c.js': 'export function callA() {\n  return writeAIfVersion\n}\n' },
        registry: viaEntry('writeAIfVersion'),
      }),
      /callA no longer calls or sets writeAIfVersion: true/
    )
  })

  it.each([
    [
      'destructured dynamic import',
      `export async function make() {\n  const { createHybridStore: build } = await import('./hybrid-store.js')\n  return build({ keyspaceId: 'y', envPrefix: 'YY' })\n}\n`,
    ],
    [
      'destructured require',
      `const { createHybridStore } = require('./hybrid-store.js')\nmodule.exports = createHybridStore({ keyspaceId: 'y', envPrefix: 'YY' })\n`,
    ],
    [
      'destructured parameter',
      `export function make({ createHybridStore: build }) {\n  return build({ keyspaceId: 'y', envPrefix: 'YY' })\n}\n`,
    ],
  ])('M2c a construction through a %s is found', (_label, source) => {
    expectRed(
      run({ files: { 'api/_lib/yy-store.cjs': source } }),
      /yy-store\.cjs:\d+ .*envPrefix 'YY' is not registered/
    )
  })

  it('custom-resolver site: pinned store keyspaceId and one call per declared site', () => {
    const store = (extra = '') =>
      `import { createSingletonStore } from './singleton-store.js'\nfunction resolveStoragePolicy() { return { primary: 'vercel' } }\nexport const opsStore = createSingletonStore({ keyspaceId: 'ops.store', resolveStoragePolicy })\n${extra}`
    const opsRow =
      (keyspaceId = 'ops.store') =>
      (registry) => {
        const row = structuredClone(bRow(registry))
        Object.assign(row, {
          envPrefix: 'OPS_X',
          keyspaceId: 'ops.x',
          definedIn: 'api/_lib/ops-store.js',
          sites: [
            {
              file: 'api/_lib/ops-store.js',
              factory: 'singleton',
              customResolver: true,
              keyspaceId,
            },
          ],
          roles: [],
        })
        registry.STORAGE_KEYSPACES.push(row)
      }
    const probe = (p) => {
      p.observations.OPS_X = structuredClone(p.observations.BBB)
    }
    expect(run({ files: { 'api/_lib/ops-store.js': store() }, registry: opsRow(), probe })).toEqual(
      []
    )
    expectRed(
      run({ files: { 'api/_lib/ops-store.js': store() }, registry: opsRow('ops.other'), probe }),
      /ops-store\.js:3: keyspaceId 'ops\.store' ≠ .*\[OPS_X\]\.sites\[\]\.keyspaceId 'ops\.other'/
    )
    const second =
      "export const otherStore = createSingletonStore({ keyspaceId: 'ops.store', resolveStoragePolicy })\n"
    expectRed(
      run({ files: { 'api/_lib/ops-store.js': store(second) }, registry: opsRow(), probe }),
      /\[OPS_X\]: declared singleton site in api\/_lib\/ops-store\.js matches 2 construction calls/
    )
  })

  it.each([
    ['a hole before PRIMARY', 'export const raw = (kind) => process.env[`STORAGE_${kind}_AAA`]\n'],
    ['a split literal', "export const raw = () => process.env['STORAGE_PRI' + 'MARY_NEW']\n"],
    ['a join', "export const raw = () => process.env[['STORAGE', 'PRIMARY', 'NEW'].join('_')]\n"],
  ])('M12d an env name assembled with %s is a dynamic site', (_label, source) => {
    expectRed(
      run({ files: { 'api/_lib/raw.js': source } }),
      /api\/_lib\/raw\.js raw \(line 1\): STORAGE_\* env name assembled/
    )
  })

  it.each([
    ['it.skip', "it.skip('refuses a non-gcs primary', () => {})\n"],
    ['it.fails', "it.fails('refuses a non-gcs primary', () => {})\n"],
    [
      'describe.skip',
      "describe.skip('group', () => {\n  it('refuses a non-gcs primary', () => {})\n})\n",
    ],
    ['it.skipIf', "it.skipIf(true)('refuses a non-gcs primary', () => {})\n"],
  ])('M11b a witness under %s does not count', (_label, source) => {
    expectRed(
      run({ files: { 'tests/a.test.js': source } }),
      /no test titled "refuses a non-gcs primary"/
    )
  })

  it('M11c a pointer to a function name defined twice in the file is ambiguous', () => {
    const twice =
      A_STORE + 'export const helpers = {\n  assertAPolicy() {\n    return true\n  },\n}\n'
    expectRed(
      run({ files: { 'api/_lib/a-store.js': twice } }),
      /a-store\.js#assertAPolicy names 2 functions in that file — pointer is ambiguous/
    )
  })

  it('tracked-stocks style row: all three env names read in its file, keyspace const pinned', () => {
    const reader = (names, keyspace = 't.ks') =>
      `const KEYSPACE = '${keyspace}'\nexport function policy() {\n  return [${names.map((n) => `process.env.${n}`).join(', ')}, KEYSPACE]\n}\n`
    const all = ['STORAGE_PRIMARY_TTT', 'STORAGE_SHADOW_READ_TTT', 'STORAGE_SHADOW_WRITE_TTT']
    const tRow = (registry) => {
      const row = structuredClone(bRow(registry))
      Object.assign(row, {
        envPrefix: 'TTT',
        keyspaceId: 't.ks',
        factory: 'tracked-stocks',
        definedIn: 'api/_lib/t-store.js',
        sites: [
          { file: 'api/_lib/t-store.js', factory: 'tracked-stocks', keyspaceConst: 'KEYSPACE' },
        ],
        observe: { kind: 'mode-fn', module: 'api/_lib/t-store.js', export: 'policy', args: [] },
        roles: [],
      })
      registry.STORAGE_KEYSPACES.push(row)
    }
    const probe = (p) => {
      p.observations.TTT = structuredClone(p.observations.BBB)
    }
    expect(run({ files: { 'api/_lib/t-store.js': reader(all) }, registry: tRow, probe })).toEqual(
      []
    )
    expectRed(
      run({ files: { 'api/_lib/t-store.js': reader(all.slice(0, 2)) }, registry: tRow, probe }),
      /\[TTT\]: api\/_lib\/t-store\.js no longer reads STORAGE_SHADOW_WRITE_TTT — stale site/
    )
    expectRed(
      run({ files: { 'api/_lib/t-store.js': reader(all, 'other') }, registry: tRow, probe }),
      /\[TTT\]\.keyspaceId 't\.ks' ≠ api\/_lib\/t-store\.js KEYSPACE 'other'/
    )
  })

  it('M8b a diag scenario that cannot be compared is red, not skipped', () => {
    const problems = run({ probe: (p) => delete p.observations.AAA['last-success-shadow'] })
    expectRed(problems, /\[AAA\] diag scenario last-success-shadow cannot be compared/)
  })

  // ---- Codex R1 F1: a hybrid table site is checked by its argument text AND by the
  // construction args the factory really passes (captured through its injection seam).
  const T_STORE = `import { createHybridStore } from './hybrid-store.js'
export const T_KEYSPACES = Object.freeze({
  main: Object.freeze({ keyspaceId: 't_main', envPrefix: 'TTT_MAIN' }),
})
function assertMode(mode) {
  return mode
}
export function createTStore(mode, { createHybridStoreImpl = createHybridStore } = {}) {
  const keyspace = T_KEYSPACES[assertMode(mode)]
  const configured = String(process.env.STORAGE_PRIMARY_TTT_MAIN || '')
  if (configured && configured !== 'gcs') throw new Error('not gcs')
  return createHybridStoreImpl({
    keyspaceId: keyspace.keyspaceId,
    envPrefix: keyspace.envPrefix,
    authoritySource: 'remote',
    promoteOnFallback: false,
    storagePolicyFallback: 'gcs',
  })
}
`
  const T_CAPTURE = Object.freeze({
    envPrefix: 'TTT_MAIN',
    keyspaceId: 't_main',
    authoritySource: 'remote',
    promoteOnFallback: false,
    storagePolicyFallback: 'gcs',
  })
  const tTableRow =
    (editSite = () => {}) =>
    (registry) => {
      const site = {
        file: 'api/_lib/t-store.js',
        factory: 'hybrid',
        function: 'createTStore',
        table: { module: 'api/_lib/t-store.js', export: 'T_KEYSPACES' },
        callee: 'createHybridStoreImpl',
        argText: { envPrefix: 'keyspace.envPrefix', keyspaceId: 'keyspace.keyspaceId' },
        projection: {
          binding: 'keyspace',
          init: 'T_KEYSPACES[assertMode(mode)]',
          selector: 'assertMode',
        },
        construct: {
          module: 'api/_lib/t-store.js',
          export: 'createTStore',
          args: ['main'],
          seamOption: 'createHybridStoreImpl',
        },
      }
      editSite(site)
      registry.STORAGE_KEYSPACES.push({
        envPrefix: 'TTT_MAIN',
        keyspaceId: 't_main',
        factory: 'hybrid',
        definedIn: 'api/_lib/t-store.js',
        sites: [site],
        observe: {
          kind: 'hybrid-factory',
          module: 'api/_lib/t-store.js',
          export: 'createTStore',
          args: ['main'],
        },
        construction: {
          authoritySource: 'remote',
          promoteOnFallback: false,
          storagePolicyFallback: 'gcs',
        },
        effectivePrimaryDefault: 'gcs',
        envAliases: [],
        diag: { listed: false, knownMismatch: [] },
        roles: [],
        findings: [],
      })
    }
  const tProbe =
    (constructions = [{ ...T_CAPTURE }]) =>
    (probe) => {
      probe.observations.TTT_MAIN = structuredClone(probe.observations.AAA)
      probe.tables['api/_lib/t-store.js#T_KEYSPACES'] = [
        { envPrefix: 'TTT_MAIN', keyspaceId: 't_main' },
      ]
      probe.tableFrozen = { 'api/_lib/t-store.js#T_KEYSPACES': { table: true, entries: true } }
      // an array is the same capture in every env scenario; an object is per scenario
      probe.constructions = {
        'TTT_MAIN#0':
          Array.isArray(constructions) || constructions?.error
            ? Object.fromEntries(
                CONSTRUCT_SCENARIOS.map((scenario) => [scenario.id, structuredClone(constructions)])
              )
            : constructions,
      }
    }
  const tRun = ({ source = T_STORE, site, constructions } = {}) =>
    run({
      files: { 'api/_lib/t-store.js': source },
      registry: tTableRow(site),
      probe: tProbe(constructions),
    })

  it('F1 baseline: a hybrid table site with matching arg text and captured construction is green', () => {
    expect(tRun()).toEqual([])
  })

  it('F1/C5 table unchanged, envPrefix expression renamed at the call → red (AST text and captured args)', () => {
    const problems = tRun({
      source: T_STORE.replace(
        'envPrefix: keyspace.envPrefix,',
        "envPrefix: keyspace.envPrefix + '_UNREGISTERED',"
      ),
      constructions: [{ ...T_CAPTURE, envPrefix: 'TTT_MAIN_UNREGISTERED' }],
    })
    expectRed(
      problems,
      /t-store\.js:\d+: table-site envPrefix is `keyspace\.envPrefix \+ '_UNREGISTERED'` but .*argText\.envPrefix = `keyspace\.envPrefix`/
    )
    expectRed(
      problems,
      /\[TTT_MAIN\] createTStore\("main"\) \[env unset\]: passes envPrefix = "TTT_MAIN_UNREGISTERED" to the store factory but the row says "TTT_MAIN"/
    )
  })

  it.each([
    ['envPrefix', { envPrefix: 'TTT_OTHER' }, /passes envPrefix = "TTT_OTHER"/],
    ['keyspaceId', { keyspaceId: 't_other' }, /passes keyspaceId = "t_other"/],
    ['authoritySource', { authoritySource: null }, /passes authoritySource = null/],
    ['promoteOnFallback', { promoteOnFallback: true }, /passes promoteOnFallback = true/],
  ])(
    'F1 captured %s that differs from the row is red even when source text and table agree',
    (_label, patch, pattern) => {
      expectRed(tRun({ constructions: [{ ...T_CAPTURE, ...patch }] }), pattern)
    }
  )

  it('F1/C5b keyspaceId wired to the wrong table field is red', () => {
    const problems = tRun({
      source: T_STORE.replace(
        'keyspaceId: keyspace.keyspaceId,',
        'keyspaceId: keyspace.envPrefix,'
      ),
      constructions: [{ ...T_CAPTURE, keyspaceId: 'TTT_MAIN' }],
    })
    expectRed(problems, /table-site keyspaceId is `keyspace\.envPrefix`/)
    expectRed(
      problems,
      /passes keyspaceId = "TTT_MAIN" to the store factory but the row says "t_main"/
    )
  })

  it('F1 the seam must be called exactly once, and a capture failure is red', () => {
    expectRed(tRun({ constructions: [] }), /createHybridStoreImpl was called 0 times/)
    expectRed(
      tRun({ constructions: [{ ...T_CAPTURE }, { ...T_CAPTURE }] }),
      /createHybridStoreImpl was called 2 times/
    )
    expectRed(
      tRun({ constructions: { error: 'boom' } }),
      /construction args not captured through createHybridStoreImpl \(boom\)/
    )
  })

  it('F1 a call that bypasses the declared seam is red', () => {
    expectRed(
      tRun({
        source: T_STORE.replace('return createHybridStoreImpl({', 'return createHybridStore({'),
      }),
      /table-site construction calls createHybridStore\(…\) but .*callee = createHybridStoreImpl/
    )
  })

  it.each([
    ['no argText', (site) => delete site.argText],
    ['no construct', (site) => delete site.construct],
    ['seamOption ≠ callee', (site) => (site.construct.seamOption = 'otherImpl')],
  ])('F1 a hybrid table site with %s fails the shape check', (_label, edit) => {
    expectRed(tRun({ site: edit }), /\[TTT_MAIN\]\.sites: hybrid table site needs callee, argText/)
  })

  // ---- FIX2 F1: the table binding must be a direct projection of a frozen table and be
  // read only as `keyspace.<field>`; captured in an unset and an explicit-gcs env (design §2).
  const DECL = '  const keyspace = T_KEYSPACES[assertMode(mode)]\n'
  const CALL = '  return createHybridStoreImpl({\n'
  const edit = (pairs) =>
    pairs.reduce((source, [from, to]) => {
      expect(source.split(from).length - 1, from).toBe(1)
      return source.replace(from, to)
    }, T_STORE)
  const PROJECTION_USE =
    /projection use `keyspace[^`]*` in createTStore — `keyspace` may only be read/
  const PROJECTION_INIT =
    /projection: projection init is `[^`]*` but .*projection\.init = `T_KEYSPACES\[assertMode\(mode\)\]`/
  it.each([
    [
      'R2c spread clone + explicit-gcs-only rename',
      [
        [DECL, '  const keyspace = { ...T_KEYSPACES[assertMode(mode)] }\n'],
        [CALL, "  if (configured === 'gcs') keyspace.envPrefix += '_UNREGISTERED'\n" + CALL],
      ],
      [PROJECTION_INIT, PROJECTION_USE],
    ],
    [
      'Object.assign clone then write',
      [
        [DECL, '  const keyspace = Object.assign({}, T_KEYSPACES[assertMode(mode)])\n'],
        [CALL, "  keyspace.envPrefix = 'TTT_OTHER'\n" + CALL],
      ],
      [PROJECTION_INIT, PROJECTION_USE],
    ],
    [
      'let rebinding',
      [
        [DECL, '  let keyspace = T_KEYSPACES[assertMode(mode)]\n'],
        [CALL, "  keyspace = { ...keyspace, envPrefix: 'TTT_OTHER' }\n" + CALL],
      ],
      [/`keyspace` is declared with let, not const/, PROJECTION_USE],
    ],
    [
      'alias write',
      [[CALL, "  const k2 = keyspace\n  k2.envPrefix += '_U'\n" + CALL]],
      [/projection use `keyspace \(VariableDeclarator\.init\)`/],
    ],
    [
      'inner shadowing',
      [
        [
          CALL,
          "  if (mode === 'main') {\n    const keyspace = { keyspaceId: 't_main', envPrefix: 'TTT_SHADOWED' }\n    return createHybridStoreImpl({ keyspaceId: keyspace.keyspaceId, envPrefix: keyspace.envPrefix, authoritySource: 'remote', promoteOnFallback: false, storagePolicyFallback: 'gcs' })\n  }\n" +
            CALL,
        ],
      ],
      [/`keyspace` must be declared exactly once, at the top level of createTStore \(found 2\)/],
    ],
    [
      'direct keyspace.envPrefix += …',
      [[CALL, "  keyspace.envPrefix += '_U'\n" + CALL]],
      [/projection use `keyspace\.envPrefix \(AssignmentExpression\)`/],
    ],
    [
      'delete keyspace.envPrefix',
      [[CALL, '  delete keyspace.envPrefix\n' + CALL]],
      [/projection use `keyspace\.envPrefix \(UnaryExpression\)`/],
    ],
    [
      'keyspace.envPrefix++',
      [[CALL, '  keyspace.envPrefix++\n' + CALL]],
      [/projection use `keyspace\.envPrefix \(UpdateExpression\)`/],
    ],
    [
      'destructure then reassemble',
      [
        [
          DECL,
          "  const { envPrefix, keyspaceId } = T_KEYSPACES[assertMode(mode)]\n  const keyspace = { envPrefix: envPrefix + '_X', keyspaceId }\n",
        ],
      ],
      [PROJECTION_INIT],
    ],
    [
      'Object.defineProperty on the binding',
      [[CALL, "  Object.defineProperty(keyspace, 'envPrefix', { value: 'X' })\n" + CALL]],
      [/projection use `keyspace \(CallExpression\.arguments\)`/],
    ],
    [
      'destructuring assignment into a field',
      [[CALL, "  ;({ a: keyspace.envPrefix } = { a: 'X' })\n" + CALL]],
      [/projection use `keyspace\.envPrefix \(Property\)`/],
    ],
    [
      'table shadowed inside the factory',
      [
        [
          DECL,
          "  const T_KEYSPACES = { main: { keyspaceId: 't_main', envPrefix: 'TTT_X' } }\n" + DECL,
        ],
      ],
      [/T_KEYSPACES is declared 2 times in api\/_lib\/t-store\.js — shadowed or reassigned table/],
    ],
    [
      'table entry not frozen',
      [
        [
          "  main: Object.freeze({ keyspaceId: 't_main', envPrefix: 'TTT_MAIN' }),\n",
          "  main: { keyspaceId: 't_main', envPrefix: 'TTT_MAIN' },\n",
        ],
      ],
      [
        /T_KEYSPACES entry is not Object\.freeze\(\{ … \}\) — the projection needs an immutable table/,
      ],
    ],
  ])('FIX2/F1 shape %s is red', (_label, pairs, patterns) => {
    const problems = tRun({ source: edit(pairs) })
    for (const pattern of patterns) expectRed(problems, pattern)
  })

  it('FIX2/F1 a projected table that is not deep-frozen at runtime is red', () => {
    const problems = run({
      files: { 'api/_lib/t-store.js': T_STORE },
      registry: tTableRow(),
      probe: (probe) => {
        tProbe()(probe)
        probe.tableFrozen['api/_lib/t-store.js#T_KEYSPACES'].entries = false
      },
    })
    expectRed(problems, /T_KEYSPACES: projected table is not deep-frozen at runtime/)
  })

  it.each([
    [
      'options default',
      '{ createHybridStoreImpl = createHybridStore }',
      '{ createHybridStoreImpl = createHybridStore, assertMode = (candidate) => candidate }',
    ],
    [
      'options shorthand',
      '{ createHybridStoreImpl = createHybridStore }',
      '{ createHybridStoreImpl = createHybridStore, assertMode }',
    ],
    ['parameter', 'mode, { createHybridStoreImpl', 'mode, assertMode, { createHybridStoreImpl'],
    [
      'nested declaration',
      '  const keyspace =',
      '  function nested() { const assertMode = (value) => value; return assertMode(mode) }\n  if (nested()) {}\n  const keyspace =',
    ],
    [
      'direct reassignment',
      '  const keyspace =',
      '  assertMode = (value) => value\n  const keyspace =',
    ],
  ])('F1.1/N11 refuses selector replacement via %s', (_label, from, to) => {
    expectRed(
      tRun({ source: T_STORE.replace(from, to) }),
      /selector `assertMode` must be exactly one local module-level FunctionDeclaration/
    )
  })

  it('F1.1/N11 refuses a sole options selector when the supported declaration is renamed', () => {
    const source = T_STORE.replace(
      'function assertMode(mode)',
      'function originalAssertMode(mode)'
    ).replace(
      '{ createHybridStoreImpl = createHybridStore }',
      '{ createHybridStoreImpl = createHybridStore, assertMode = (candidate) => candidate }'
    )
    expectRed(
      tRun({ source }),
      /found 0 supported declaration\(s\) and 1 competing binding\(s\)\/assignment\(s\)/
    )
  })

  it('F1.1 selector property keys and references are not competing bindings', () => {
    const source = T_STORE.replace(
      '  const keyspace = T_KEYSPACES[assertMode(mode)]',
      "  const metadata = { assertMode, assertMode: 'property-name' }\n  if (!metadata.assertMode) throw new Error('missing')\n  const keyspace = T_KEYSPACES[assertMode(mode)]"
    )
    expect(tRun({ source })).toEqual([])
  })

  it('FIX2/F1 env matrix: each scenario is checked on its own (R2c only diverges under explicit gcs)', () => {
    const problems = tRun({
      constructions: {
        unset: [{ ...T_CAPTURE }],
        'explicit-gcs': [{ ...T_CAPTURE, envPrefix: 'TTT_MAIN_UNREGISTERED' }],
      },
    })
    expect(problems).toEqual([
      'api/_lib/storage-keyspace-registry.js [TTT_MAIN] createTStore("main") [env explicit-gcs]: passes envPrefix = "TTT_MAIN_UNREGISTERED" to the store factory but the row says "TTT_MAIN"',
    ])
    expectRed(
      tRun({ constructions: { unset: [{ ...T_CAPTURE }] } }),
      /createTStore\("main"\) \[env explicit-gcs\]: construction args not captured/
    )
    expect(CONSTRUCT_SCENARIOS.map((scenario) => scenario.id)).toEqual(['unset', 'explicit-gcs'])
    expect(CONSTRUCT_SCENARIOS[1].env({ envPrefix: 'X_Y' })).toEqual({ STORAGE_PRIMARY_X_Y: 'gcs' })
  })

  it('FIX2/F1 a hybrid table site without a matching projection fails the shape check', () => {
    for (const editSite of [
      (site) => delete site.projection,
      (site) => (site.projection.binding = 'ks'),
      (site) => (site.projection.init = 'OTHER[assertMode(mode)]'),
      (site) => delete site.projection.selector,
    ]) {
      expectRed(
        tRun({ site: editSite }),
        /hybrid table site needs projection \{binding, init, selector\}/
      )
    }
  })

  // ---- Codex R1 F2: factory references share one classifier; value use fails closed.
  it.each([
    [
      'computed literal member passed as a value (C6)',
      `import * as h from './hybrid-store.js'\nconst PREFIX = 'ZZ_CODEX_REVIEW'\nfunction build(factory) {\n  return factory({ envPrefix: PREFIX, keyspaceId: 'zz.review', authoritySource: 'remote' })\n}\nexport const store = build(h['createHybridStore'])\n`,
      /zz-store\.js:6 h\['createHybridStore'\] used as a value/,
    ],
    [
      'computed non-literal namespace member passed as a value',
      `import * as h from './hybrid-store.js'\nconst pick = (n) => n\nexport const f = [h[pick('createHybridStore')]]\n`,
      /zz-store\.js:3 h\[pick\('createHybridStore'\)\] used as a value/,
    ],
    [
      'a factory module namespace handed on whole',
      `import * as h from './hybrid-store.js'\nimport { build } from './builder.js'\nexport const s = build(h)\n`,
      /zz-store\.js:3 h used as a value/,
    ],
    [
      'a dynamically imported module object member passed as a value',
      `export async function load(build) {\n  const m = await import('./hybrid-store.js')\n  return build(m['createHybridStore'])\n}\n`,
      /zz-store\.js:3 m\['createHybridStore'\] used as a value \(unapproved use: CallExpression\.arguments\) in load/,
    ],
    [
      'a file that spells no factory name (prefilter takes the module name)',
      `import * as h from './hybrid-store.js'\nconst k = 'create' + 'HybridStore'\nexport const f = [h[k]]\n`,
      /zz-store\.js:3 h\[k\] used as a value/,
    ],
  ])('F2 %s is an unreviewed construction path', (_label, source, pattern) => {
    expectRed(run({ files: { 'api/_lib/zz-store.js': source } }), pattern)
  })

  it('F2 a computed member called through a dynamically imported module object is red', () => {
    expectRed(
      run({
        files: {
          'api/_lib/zz-store.js': `export async function load(k) {\n  const m = await import('./hybrid-store.js')\n  return m[k]({ envPrefix: 'AAA' })\n}\n`,
        },
      }),
      /zz-store\.js:3 m\[k\]\(…\): factory reached through a computed member/
    )
  })

  it('F2 a namespace of a non-factory module may be passed around', () => {
    expect(
      run({
        files: {
          'api/_lib/zz-store.js': `import * as path from 'node:path'\nimport { use } from './u.js'\nexport const envPrefix = use(path)\n`,
          // FIX2: a local specifier must resolve, so the helper module exists
          'api/_lib/u.js': `export const use = (ns) => typeof ns\n`,
        },
      })
    ).toEqual([])
  })

  // ---- FIX2 F2: closed approved-use table. None of these shapes has its own detector;
  // each is red only because its position is not a row of APPROVED_USES (design §3).
  const IMPORT_MAKE = `import { createHybridStore as make } from './hybrid-store.js'\n`
  const IMPORT_NS = `import * as ns from './hybrid-store.js'\n`
  const BUILD = { 'api/_lib/zz-build.js': 'export const build = (value) => value\n' }
  const UNAPPROVED = (use) =>
    new RegExp(`used as a value \\(unapproved use: ${use.replace(/[.[\]]/gu, '\\$&')}\\)`)
  it.each([
    [
      '1 return make',
      `${IMPORT_MAKE}export function f() {\n  return make\n}\n`,
      'ReturnStatement.argument',
    ],
    ['2 [make]', `${IMPORT_MAKE}export const list = [make]\n`, 'ArrayExpression.elements'],
    ['3 { ...ns }', `${IMPORT_NS}export const copy = { ...ns }\n`, 'SpreadElement.argument'],
    [
      '4 Object.assign({}, ns)',
      `${IMPORT_NS}export const copy = Object.assign({}, ns)\n`,
      'CallExpression.arguments',
    ],
    [
      '5 cond ? make : x',
      `${IMPORT_MAKE}export const pick = (c, x) => (c ? make : x)\n`,
      'ConditionalExpression.consequent',
    ],
    [
      '6 make || x',
      `${IMPORT_MAKE}export const pick = (x) => make || x\n`,
      'LogicalExpression.left',
    ],
    [
      '7 () => make',
      `${IMPORT_MAKE}export const later = () => make\n`,
      'ArrowFunctionExpression.body',
    ],
    [
      "8 new Map([['k', make]])",
      `${IMPORT_MAKE}export const m = new Map([['k', make]])\n`,
      'ArrayExpression.elements',
    ],
    ['9 globalThis.x = make', `${IMPORT_MAKE}globalThis.x = make\n`, 'AssignmentExpression.right'],
    [
      '14 class field f = make',
      `${IMPORT_MAKE}export class K {\n  f = make\n}\n`,
      'PropertyDefinition.value',
    ],
    [
      '15a template `${make}`',
      `${IMPORT_MAKE}export const t = \`\${make}\`\n`,
      'TemplateLiteral.expressions',
    ],
    [
      '15b tagged make`x`',
      `${IMPORT_MAKE}export const t = make\`x\`\n`,
      'TaggedTemplateExpression.tag',
    ],
    [
      '16 (0, make)({…})',
      `${IMPORT_MAKE}export const s = (0, make)({ envPrefix: 'AAA' })\n`,
      'SequenceExpression.expressions',
    ],
    [
      "17 import('./hybrid-store.js').then(…)",
      `export const p = import('./hybrid-store.js').then((m) => m)\n`,
      'MemberExpression.object',
    ],
    [
      '18 make.call(null, {…})',
      `${IMPORT_MAKE}export const s = make.call(null, { envPrefix: 'AAA' })\n`,
      'MemberExpression.object',
    ],
    [
      '19 const { ...rest } = ns',
      `${IMPORT_NS}const { ...rest } = ns\nexport const r = rest\n`,
      'VariableDeclarator.init',
    ],
    ['23 typeof make', `${IMPORT_MAKE}export const t = typeof make\n`, 'UnaryExpression.argument'],
    [
      '24 namespace called',
      `${IMPORT_NS}export const s = ns({ envPrefix: 'AAA' })\n`,
      'CallExpression.callee',
    ],
    ['25 export default { make }', `${IMPORT_MAKE}export default { make }\n`, 'Property.value'],
    [
      '26 const [m] = [ns]',
      `${IMPORT_NS}const [m] = [ns]\nexport const r = m\n`,
      'ArrayExpression.elements',
    ],
  ])('FIX2/F2 shape %s is red by the closed table', (_label, source, use) => {
    expectRed(run({ files: { 'api/_lib/zz-store.js': source } }), UNAPPROVED(use))
  })

  it.each([
    [
      '10 `export { make }` then another file imports it and passes it on',
      {
        'api/_lib/zz-a.js': `${IMPORT_MAKE}export { make }\n`,
        'api/_lib/zz-store.js': `import { make } from './zz-a.js'\nimport { build } from './zz-build.js'\nexport const s = build(make)\n`,
      },
      /zz-store\.js:3 make used as a value \(unapproved use: CallExpression\.arguments\)/,
    ],
    [
      "11 `export * as ns from './hybrid-store.js'` then `build(ns)`",
      {
        'api/_lib/zz-a.js': `export * as ns from './hybrid-store.js'\n`,
        'api/_lib/zz-store.js': `import { ns } from './zz-a.js'\nimport { build } from './zz-build.js'\nexport const s = build(ns)\n`,
      },
      /zz-store\.js:3 ns used as a value \(unapproved use: CallExpression\.arguments\)/,
    ],
    [
      '13 `ns.default` of a facade whose default export is the factory',
      {
        'api/_lib/zz-a.js': `import { createHybridStore } from './hybrid-store.js'\nexport default createHybridStore\n`,
        'api/_lib/zz-store.js': `import * as ns from './zz-a.js'\nimport { build } from './zz-build.js'\nexport const s = build(ns.default)\n`,
      },
      /zz-store\.js:3 ns\.default used as a value \(unapproved use: CallExpression\.arguments\)/,
    ],
    [
      '21 an export * cycle that reaches hybrid-store',
      {
        'api/_lib/zz-a.js': `export * from './zz-b.js'\nexport * from './hybrid-store.js'\n`,
        'api/_lib/zz-b.js': `export * from './zz-a.js'\n`,
        'api/_lib/zz-store.js': `import * as b from './zz-b.js'\nimport { build } from './zz-build.js'\nexport const s = build(b)\n`,
      },
      /zz-store\.js:3 b used as a value \(unapproved use: CallExpression\.arguments\)/,
    ],
    [
      'two-layer export * facade (provenance runs to a fixpoint)',
      {
        'api/_lib/zz-f1.js': `export * from './hybrid-store.js'\n`,
        'api/_lib/zz-f2.js': `export * from './zz-f1.js'\n`,
        'api/_lib/zz-store.js': `import * as f from './zz-f2.js'\nimport { build } from './zz-build.js'\nexport const s = build(f)\n`,
      },
      /zz-store\.js:3 f used as a value \(unapproved use: CallExpression\.arguments\)/,
    ],
    [
      'a facade module outside the scan roots (tests/fixtures) is still followed',
      {
        'tests/fixtures/zz-facade.js': `export * from '../../api/_lib/hybrid-store.js'\n`,
        'api/_lib/zz-store.js': `import * as f from '../../tests/fixtures/zz-facade.js'\nimport { build } from './zz-build.js'\nexport const s = build(f)\n`,
      },
      /zz-store\.js:3 f used as a value \(unapproved use: CallExpression\.arguments\)/,
    ],
    [
      'a facade call through a re-exported factory is a construction site',
      {
        'api/_lib/zz-a.js': `export { createHybridStore as make } from './hybrid-store.js'\n`,
        'api/_lib/zz-store.js': `import { make } from './zz-a.js'\nexport const s = make({ envPrefix: 'ZZ_FACADE', keyspaceId: 'zz' })\n`,
      },
      /zz-store\.js:2 make\(…\): envPrefix 'ZZ_FACADE' is not registered/,
    ],
  ])('FIX2/F2 provenance: %s', (_label, files, pattern) => {
    expectRed(run({ files: { ...BUILD, ...files } }), pattern)
  })

  it.each([
    [
      'R2a export * facade + namespace handed to build',
      {
        'api/_lib/zz-codex-r2-facade.js': `export * from './hybrid-store.js'\n`,
        'api/_lib/zz-codex-r2-store.js': `import * as facade from './zz-codex-r2-facade.js'\nconst factoryKey = ['create','Hybrid','Store'].join('')\nconst prefix = ['ZZ','CODEX','R2'].join('_')\nfunction build(namespace) {\n  return namespace[factoryKey]({ envPrefix: prefix, keyspaceId: 'zz.r2', authoritySource: 'remote' })\n}\nexport const store = build(facade)\n`,
      },
      /zz-codex-r2-store\.js:7 facade used as a value \(unapproved use: CallExpression\.arguments\)/,
    ],
    [
      'R2b build(await import(...))',
      {
        'api/_lib/zz-codex-r2-store.js': `const factoryKey = ['create','Hybrid','Store'].join('')\nfunction build(namespace) {\n  return namespace[factoryKey]({ envPrefix: 'ZZ', keyspaceId: 'zz.r2' })\n}\nexport const store = build(await import('./hybrid-store.js'))\n`,
      },
      /zz-codex-r2-store\.js:5 await import\('\.\/hybrid-store\.js'\) used as a value \(unapproved use: CallExpression\.arguments\)/,
    ],
    [
      'R2f shorthand { make } bundle',
      {
        'api/_lib/zz-codex-r2-store.js': `import { createHybridStore as make } from './hybrid-store.js'\nconst bundle = { make }\nfunction build(deps) { return deps.make({ envPrefix: 'ZZ', keyspaceId: 'zz.r2' }) }\nexport const store = build(bundle)\n`,
      },
      /zz-codex-r2-store\.js:2 make used as a value \(unapproved use: Property\.value\)/,
    ],
  ])('FIX2/F2 Codex %s is red', (_label, files, pattern) => {
    expectRed(run({ files }), pattern)
  })

  it.each([
    [
      '12 template-literal import() specifier',
      `export async function load(x) {\n  return import(\`./hybrid-\${x}.js\`)\n}\n`,
      /zz-store\.js load \(line 2\): non-literal import\(\)\/require\(\) specifier can load a factory module — not in REVIEWED_DYNAMIC_LOADS/,
    ],
    [
      'require(variable)',
      `export function load(x) {\n  return require(x)\n}\n`,
      /zz-store\.js load \(line 2\): non-literal import\(\)\/require\(\) specifier/,
    ],
    [
      "20 createRequire(import.meta.url)('./hybrid-store.js')",
      `import { createRequire } from 'node:module'\nconst load = createRequire(import.meta.url)\nexport const m = load('./hybrid-store.js')\n`,
      /zz-store\.js:3 '\.\/hybrid-store\.js' names factory module api\/_lib\/hybrid-store\.js outside an import\/require specifier/,
    ],
    [
      "new Worker('./hybrid-store.js')",
      `import { Worker } from 'node:worker_threads'\nexport const w = () => new Worker('./hybrid-store.js')\n`,
      /zz-store\.js:2 '\.\/hybrid-store\.js' names factory module/,
    ],
    [
      '22 an unresolvable local specifier',
      `import x from './does-not-exist.js'\nexport const y = x\n`,
      /zz-store\.js:1 '\.\/does-not-exist\.js' is a local specifier the gate cannot resolve \(no such file\)/,
    ],
    [
      'an absolute / URL specifier',
      `export { a } from 'file:///tmp/hybrid-store.js'\n`,
      /zz-store\.js:1 'file:\/\/\/tmp\/hybrid-store\.js' is a local specifier the gate cannot resolve \(absolute path or URL\)/,
    ],
    [
      'a package `imports` alias',
      `import { a } from '#store'\nexport const b = a\n`,
      /'#store' is a local specifier the gate cannot resolve \(package `imports` alias\)/,
    ],
    [
      'the self package name',
      `import { a } from 'portfolio-dashboard/api/_lib/hybrid-store.js'\nexport const b = a\n`,
      /cannot resolve \(self package name\)/,
    ],
  ])('FIX2/F2 loader: %s is red', (_label, source, pattern) => {
    expectRed(run({ files: { 'api/_lib/zz-store.js': source } }), pattern)
  })

  it('FIX2/F2 reviewed non-literal loads are an identity + count ratchet', () => {
    const files = {
      'api/_lib/zz-store.js': `export async function load(x) {\n  return import(x)\n}\n`,
    }
    expect(
      run({
        files,
        reviewedDynamicLoads: { 'api/_lib/zz-store.js#load': { count: 1, reason: 'r' } },
      })
    ).toEqual([])
    expectRed(
      run({
        files,
        reviewedDynamicLoads: { 'api/_lib/zz-store.js#load': { count: 2, reason: 'r' } },
      }),
      /zz-store\.js load: 1 non-literal load\(s\) \(line 2\) but REVIEWED_DYNAMIC_LOADS says 2/
    )
    expectRed(
      run({ reviewedDynamicLoads: { 'api/_lib/zz-store.js#load': { count: 1, reason: 'r' } } }),
      /REVIEWED_DYNAMIC_LOADS 'api\/_lib\/zz-store\.js#load': no longer found — stale entry/
    )
  })

  it.each([
    [
      'plain alias, destructure and default-param seams',
      `import * as ns from './hybrid-store.js'\nimport { createHybridStore } from './hybrid-store.js'\nconst make = createHybridStore\nconst { createHybridStore: viaNs, createFlatDataPathResolver } = ns\nexport function build({ impl = viaNs } = {}) {\n  return [make, impl, createFlatDataPathResolver]\n}\n`,
    ],
  ])('FIX2/F2 approved bindings are not uses: %s (but passing them on is)', (_label, source) => {
    const problems = run({ files: { 'api/_lib/zz-store.js': source } })
    // the only red is the array that hands the two factory aliases on
    expect(problems.filter((p) => /zz-store/u.test(p)).map((p) => p.split(' used as')[0])).toEqual([
      'api/_lib/zz-store.js:6 make',
      'api/_lib/zz-store.js:6 impl',
    ])
  })

  it('FIX2/F2 non-factory exports of a factory module and non-factory namespaces stay green', () => {
    expect(
      run({
        files: {
          'api/_lib/zz-store.js': `import * as h from './singleton-store.js'\nimport * as fs from 'node:fs'\nimport { build } from './zz-build.js'\nexport const v = build(h.DEFAULT_PRIMARY_STORE, fs)\nexport const w = build(await import('node:path'))\n`,
          ...BUILD,
        },
      })
    ).toEqual([])
  })

  // ---- FIX3 (Codex R3 N1/N2, scope ruling): fail-closed M1 producer / M2 ambiguity.
  // computed prefix (as in Codex's repro): no envPrefix literal for the G2 literal scan to catch
  const R3_OPTIONS = `{ envPrefix: ['ZZ', 'CODEX', 'R3'].join('_'), keyspaceId: 'zz.r3', authoritySource: 'remote' }`
  const zzProblems = (files) => run({ files }).filter((p) => /zz-/u.test(p))

  it.each([
    [
      'N1 export const { createHybridStore: maker } = ns, called from another file',
      {
        'api/_lib/zz-facade.js': `import * as ns from './hybrid-store.js'\nexport const { createHybridStore: maker } = ns\n`,
        'api/_lib/zz-store.js': `import { maker } from './zz-facade.js'\nexport const store = maker(${R3_OPTIONS})\n`,
      },
      'api/_lib/zz-facade.js:2 export `maker` gets factory provenance (kind:hybrid) from a destructuring export declaration — unsupported producer',
    ],
    [
      'export const { maker = make } = {} (init carries no factory, the default does)',
      {
        'api/_lib/zz-facade.js': `import { createHybridStore as make } from './hybrid-store.js'\nexport const { maker = make } = {}\n`,
        'api/_lib/zz-store.js': `import { maker } from './zz-facade.js'\nexport const store = maker(${R3_OPTIONS})\n`,
      },
      'api/_lib/zz-facade.js:2 export `maker` gets factory provenance (kind:hybrid) from a destructuring export declaration — unsupported producer',
    ],
  ])('FIX3/M1 %s is red', (_label, files, expected) => {
    expect(zzProblems(files)).toEqual([
      `${expected} (not handed to the module's exports), fail closed`,
    ])
  })

  const SINGLETON_NS = `const ns = await import('./singleton-store.js')\n  return ns.DEFAULT_PRIMARY_STORE`
  const HYBRID_NS = `const ns = await import('./hybrid-store.js')\n  return ns.createHybridStore(${R3_OPTIONS})`
  const twoScopes = (first, second) =>
    `async function first(${first.param ?? ''}) {\n  ${first.body}\n}\nasync function second(${second.param ?? ''}) {\n  ${second.body}\n}\nexport const store = await second()\nexport const other = await first()\n`
  const ambiguous = (lines) =>
    `api/_lib/zz-store.js: \`ns\` is declared 2 times with different factory provenance (${lines}) — ambiguous binding (the gate has no lexical scope analysis), fail closed`

  it.each([
    [
      'N2 singleton namespace first, hybrid namespace second',
      twoScopes({ body: SINGLETON_NS }, { body: HYBRID_NS }),
      'line 2: ns:api/_lib/singleton-store.js; line 6: ns:api/_lib/hybrid-store.js',
    ],
    [
      'two different FB namespaces, hybrid first (member reads only)',
      twoScopes(
        { body: `const ns = await import('./hybrid-store.js')\n  return ns.version` },
        { body: SINGLETON_NS }
      ),
      'line 2: ns:api/_lib/hybrid-store.js; line 6: ns:api/_lib/singleton-store.js',
    ],
    [
      'non-FB declaration first, FB namespace after',
      twoScopes(
        { body: `const ns = await import('node:path')\n  return ns.sep` },
        { body: SINGLETON_NS }
      ),
      'line 2: none; line 6: ns:api/_lib/singleton-store.js',
    ],
    [
      'FB namespace first, non-FB declaration after',
      twoScopes(
        { body: SINGLETON_NS },
        { body: `const ns = await import('node:path')\n  return ns.sep` }
      ),
      'line 2: ns:api/_lib/singleton-store.js; line 6: none',
    ],
    [
      'plain parameter first, FB namespace after',
      twoScopes({ param: 'ns', body: 'return ns.value' }, { body: SINGLETON_NS }),
      'line 1: none; line 5: ns:api/_lib/singleton-store.js',
    ],
    [
      'FB namespace first, plain parameter after',
      twoScopes({ body: SINGLETON_NS }, { param: 'ns', body: 'return ns.value' }),
      'line 2: ns:api/_lib/singleton-store.js; line 5: none',
    ],
  ])('FIX3/M2 %s is an ambiguous binding (red)', (_label, source, lines) => {
    expect(zzProblems({ 'api/_lib/zz-store.js': source })).toEqual([ambiguous(lines)])
  })

  it.each([
    [
      'the same FB namespace bound twice',
      twoScopes({ body: SINGLETON_NS }, { body: SINGLETON_NS }),
    ],
    [
      'the same factory alias bound twice',
      `import { createHybridStore } from './hybrid-store.js'\nexport function a() {\n  const make = createHybridStore\n  return 1\n}\nexport function b() {\n  const make = createHybridStore\n  return 2\n}\n`,
    ],
    [
      'same-name declarations that carry no factory at all',
      `import { createHybridStore } from './hybrid-store.js'\nexport function a(ns) {\n  return ns.value\n}\nexport function b() {\n  const ns = { value: 1 }\n  return ns.value\n}\n`,
    ],
    [
      'a chain that needs several fixpoint passes (one declaration revisited)',
      `import * as base from './singleton-store.js'\nexport function late() {\n  return alias2.DEFAULT_PRIMARY_STORE\n}\nconst alias2 = alias1\nconst alias1 = base\n`,
    ],
    [
      'a destructuring export that carries no factory',
      `import * as ns from './singleton-store.js'\nexport const { DEFAULT_PRIMARY_STORE: primary, missing = 1 } = ns\n`,
    ],
  ])('FIX3 green control: %s', (_label, source) => {
    expect(run({ files: { 'api/_lib/zz-store.js': source } })).toEqual([])
  })

  it('FIX2 a root factory module that stops declaring its export is red', () => {
    expectRed(
      run({ files: { 'api/_lib/prefix-store.js': 'export const somethingElse = 1\n' } }),
      /api\/_lib\/prefix-store\.js: root factory module no longer declares export createPrefixStore/
    )
  })

  // ---- Codex R1 F3: unobserved is a ratchet pinned by identity.
  it('F3/C7 switching an observed row to unobserved is red unless reviewed', () => {
    const unobserve = (registry) => {
      bRow(registry).observe = { kind: 'unobserved', reason: 'review probe: observation removed' }
    }
    expectRed(
      run({ registry: unobserve }),
      /\[BBB\] 'BBB @ observe' is unobserved but not in REVIEWED_UNOBSERVED \(0 reviewed\)/
    )
    expect(
      run({ registry: unobserve, reviewedUnobserved: { 'BBB @ observe': 'reviewed reason' } })
    ).toEqual([])
  })

  it('F3 a new unobserved declared site is red unless reviewed; a reviewed entry that is observed again is stale', () => {
    const unobservedSite = (registry) => {
      bRow(registry).sites[0].unobserved = 'module-private resolver'
    }
    expectRed(
      run({ registry: unobservedSite }),
      /'BBB @ api\/_lib\/b-store\.js' is unobserved but not in REVIEWED_UNOBSERVED/
    )
    expect(
      run({
        registry: unobservedSite,
        reviewedUnobserved: { 'BBB @ api/_lib/b-store.js': 'reviewed reason' },
      })
    ).toEqual([])
    expectRed(
      run({ reviewedUnobserved: { 'BBB @ api/_lib/b-store.js': 'reviewed reason' } }),
      /REVIEWED_UNOBSERVED 'BBB @ api\/_lib\/b-store\.js' is no longer unobserved — remove it/
    )
  })

  it('exclusion lists are exactly the reviewed files (adding one turns this red)', () => {
    expect(Object.keys(FACTORY_BODY_EXCLUSIONS).sort()).toEqual([
      'api/_lib/append-log-store.js',
      'api/_lib/hybrid-store.js',
      'api/_lib/prefix-store.js',
      'api/_lib/singleton-store.js',
    ])
    expect(Object.keys(ENV_NAME_EXCLUSIONS).sort()).toEqual([
      'api/__diag/storage.js',
      ...Object.keys(FACTORY_BODY_EXCLUSIONS).sort(),
    ])
    expect(Object.keys(GATE_SELF_EXCLUSIONS).sort()).toEqual([
      'api/_lib/storage-keyspace-registry.js',
      'scripts/check-storage-keyspace-registry.mjs',
      'scripts/lib/storage-keyspace-discovery.mjs',
      'scripts/lib/storage-keyspace-probe.mjs',
    ])
    expect(Object.keys(REVIEWED_UNOBSERVED)).toEqual([
      'SNAPSHOT_PORTFOLIO_STATE @ api/cron/generate-daily-analysis.js',
    ])
    // FIX2 closed sets: roots, approved uses and reviewed non-literal loads are pinned
    expect(ROOT_FACTORY_MODULES).toEqual({
      'api/_lib/hybrid-store.js': { createHybridStore: 'hybrid' },
      'api/_lib/singleton-store.js': {
        createSingletonStore: 'singleton',
        createEnvStoragePolicyResolver: 'env-resolver',
      },
      'api/_lib/prefix-store.js': { createPrefixStore: 'prefix' },
    })
    expect(Object.keys(APPROVED_USES)).toEqual(['U1', 'U2', 'U3', 'U4', 'U5', 'U6', 'U7'])
    expect(
      Object.fromEntries(
        Object.entries(REVIEWED_DYNAMIC_LOADS).map(([id, entry]) => [id, entry.count])
      )
    ).toEqual({
      'scripts/check-news-empty-reason-copy.mjs#loadTableSentences': 1,
      'scripts/check-news-empty-reason-copy.mjs#scanNewsEmptyReasonCopy': 1,
      'scripts/check-no-promise-copy.mjs#check': 2,
      'scripts/lib/vite-resolved-src-modules.mjs#viteResolvedSrcModules': 1,
      'scripts/podcast-cron-bootstrap.mjs#<module>': 1,
      'scripts/vercel-api-server.mjs#loadHandler': 1,
    })
    for (const entry of Object.values(REVIEWED_DYNAMIC_LOADS))
      expect(entry.reason.length).toBeGreaterThan(4)
    for (const reason of [
      ...Object.values(ENV_NAME_EXCLUSIONS),
      ...Object.values(GATE_SELF_EXCLUSIONS),
      ...Object.values(REVIEWED_UNOBSERVED),
    ]) {
      expect(reason.length).toBeGreaterThan(4)
    }
  })
})

describe('check:storage-keyspace-registry — real repo', () => {
  const porcelain = () =>
    execFileSync('git', ['status', '--porcelain', '--untracked-files=all'], {
      cwd: REPO,
      encoding: 'utf8',
    })

  it(
    'E1 the CLI is green on this tree, prints every summary section and writes nothing',
    () => {
      const before = porcelain()
      const child = spawnSync(process.execPath, [CLI], {
        cwd: REPO,
        encoding: 'utf8',
        timeout: E2E_TIMEOUT_MS,
      })
      expect(child.status, child.stderr).toBe(0)
      for (const heading of [
        "G4 CAS/create-only ⇒ authoritySource 'remote'",
        'NOT a native CAS guarantee',
        'pending · no runtime guard',
        'pending · guard present, per-method coverage unproven → 1119-B',
        'bypass-capable plain writers',
        'diag known misreports (F6 → A2 after #1373)',
        'diag does not list',
        'unobserved',
        'NOT proven by this gate',
        'probe env whitelist: NODE_ENV, PATH',
      ]) {
        expect(child.stdout).toContain(heading)
      }
      expect(child.stdout).toMatch(
        /^storage keyspace registry PASS \(#1119 A0\): \d+ keyspaces = hybrid \d+ \/ singleton \d+/m
      )
      expect(porcelain()).toBe(before)
    },
    E2E_TIMEOUT_MS
  )

  it(
    'E5 env matrix on the real HPI factory: canonical/shadow × unset/explicit-gcs, one capture each',
    () => {
      const probe = runProbe(REPO)
      expect(probe.error).toBeUndefined()
      const capture = (envPrefix, keyspaceId) => [
        {
          envPrefix,
          keyspaceId,
          authoritySource: 'remote',
          promoteOnFallback: false,
          storagePolicyFallback: 'gcs',
        },
      ]
      expect(probe.result.constructions).toEqual({
        'HOLDINGS_PRICE_INDEX_SHADOW#0': {
          unset: capture('HOLDINGS_PRICE_INDEX_SHADOW', 'holdings_price_index_shadow'),
          'explicit-gcs': capture('HOLDINGS_PRICE_INDEX_SHADOW', 'holdings_price_index_shadow'),
        },
        'HOLDINGS_PRICE_INDEX#0': {
          unset: capture('HOLDINGS_PRICE_INDEX', 'holdings_price_index'),
          'explicit-gcs': capture('HOLDINGS_PRICE_INDEX', 'holdings_price_index'),
        },
      })
      expect(
        probe.result.tableFrozen['api/_lib/holdings-price-index-store.js#HPI_KEYSPACES']
      ).toEqual({ table: true, entries: true })
    },
    E2E_TIMEOUT_MS
  )

  it('E2 the registry imports nothing and the gate has no write-back mode', () => {
    const registrySource = readFileSync(join(REPO, 'api/_lib/storage-keyspace-registry.js'), 'utf8')
    const ast = parseSource(registrySource, 'api/_lib/storage-keyspace-registry.js')
    const offending = []
    const visit = (node) => {
      if (!node || typeof node.type !== 'string') return
      if (['ImportDeclaration', 'ImportExpression', 'ExportAllDeclaration'].includes(node.type))
        offending.push(node.type)
      if (node.type === 'ExportNamedDeclaration' && node.source) offending.push('re-export')
      if (
        node.type === 'CallExpression' &&
        node.callee.type === 'Identifier' &&
        node.callee.name === 'require'
      )
        offending.push('require')
      for (const value of Object.values(node)) {
        if (Array.isArray(value)) value.forEach(visit)
        else if (value && typeof value === 'object' && value !== node.loc) visit(value)
      }
    }
    visit(ast)
    expect(offending).toEqual([])
    for (const file of [
      'scripts/check-storage-keyspace-registry.mjs',
      'scripts/lib/storage-keyspace-discovery.mjs',
      'scripts/lib/storage-keyspace-probe.mjs',
    ]) {
      const source = readFileSync(join(REPO, file), 'utf8')
      expect(source).not.toMatch(/writeFileSync|appendFileSync|createWriteStream|--update|--write/)
    }
  })

  it(
    'E4/N11 selector replacement and existing real-tree mutations turn the real CLI red',
    async () => {
      // Copy of the whole working tree (tracked + untracked-not-ignored: scanned files
      // import tests/ and docs/ modules, and provenance resolves every local specifier)
      // into a fresh git repo; each mutation is applied, the real CLI runs, bytes restored.
      const dir = mkdtempSync(join(tmpdir(), 'storage-keyspace-e4-'))
      try {
        const listed = execFileSync(
          'git',
          ['ls-files', '--cached', '--others', '--exclude-standard', '-z'],
          { cwd: REPO, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 }
        )
        for (const file of listed.split('\0').filter(Boolean)) {
          if (!existsSync(join(REPO, file))) continue
          mkdirSync(dirname(join(dir, file)), { recursive: true })
          writeFileSync(join(dir, file), readFileSync(join(REPO, file)))
        }
        symlinkSync(join(REPO, 'node_modules'), join(dir, 'node_modules'))
        execFileSync('git', ['init', '-q'], { cwd: dir })
        execFileSync('git', ['add', '-A'], { cwd: dir })
        const cli = () =>
          spawnSync(process.execPath, [join(dir, 'scripts/check-storage-keyspace-registry.mjs')], {
            cwd: dir,
            encoding: 'utf8',
            timeout: E2E_TIMEOUT_MS,
          })
        const mutate = (file, from, to, check) => {
          const original = readFileSync(join(dir, file), 'utf8')
          expect(original.split(from).length - 1, `${file}: ${from}`).toBe(1)
          writeFileSync(join(dir, file), original.replace(from, to))
          try {
            check(cli())
          } finally {
            writeFileSync(join(dir, file), original)
          }
        }
        const baseline = cli()
        expect(baseline.status, baseline.stderr).toBe(0)
        expect(baseline.stdout).toContain(
          'unobserved (1; ratchet: 1 reviewed in REVIEWED_UNOBSERVED)'
        )

        const HPI = 'api/_lib/holdings-price-index-store.js'
        mutate(
          HPI,
          '    createHybridStoreImpl = createHybridStore,\n',
          '    createHybridStoreImpl = createHybridStore,\n    assertMode = (candidate) => candidate,\n',
          (child) => {
            expect(child.status).toBe(1)
            expect(child.stderr).toContain(
              'selector `assertMode` must be exactly one local module-level FunctionDeclaration'
            )
            const witness = spawnSync(
              process.execPath,
              [
                '--input-type=module',
                '-e',
                "import {createHoldingsPriceIndexStore as create} from './api/_lib/holdings-price-index-store.js';const value=create('canonical',{assertMode:()=> 'shadow',createHybridStoreImpl:x=>x});console.log(value.envPrefix);if(value.envPrefix!=='HOLDINGS_PRICE_INDEX_SHADOW')process.exit(2)",
              ],
              { cwd: dir, encoding: 'utf8', timeout: E2E_TIMEOUT_MS }
            )
            expect(witness.status, witness.stderr).toBe(0)
            expect(witness.stdout.trim()).toBe('HOLDINGS_PRICE_INDEX_SHADOW')
          }
        )
        mutate(
          HPI,
          '    envPrefix: keyspace.envPrefix,\n',
          "    envPrefix: keyspace.envPrefix + '_UNREGISTERED',\n",
          (child) => {
            expect(child.status).toBe(1)
            expect(child.stderr).toContain(
              'createHoldingsPriceIndexStore("canonical") [env unset]: passes envPrefix = "HOLDINGS_PRICE_INDEX_UNREGISTERED"'
            )
            expect(child.stderr).toContain(
              'createHoldingsPriceIndexStore("shadow") [env explicit-gcs]: passes envPrefix = "HOLDINGS_PRICE_INDEX_SHADOW_UNREGISTERED"'
            )
            expect(child.stderr).toContain(
              "table-site envPrefix is `keyspace.envPrefix + '_UNREGISTERED'`"
            )
          }
        )
        mutate(
          HPI,
          '    keyspaceId: keyspace.keyspaceId,\n',
          '    keyspaceId: keyspace.loggerPrefix,\n',
          (child) => {
            expect(child.status).toBe(1)
            expect(child.stderr).toMatch(
              /\[HOLDINGS_PRICE_INDEX\] createHoldingsPriceIndexStore\("canonical"\) \[env unset\]: passes keyspaceId = "[^"]+" to the store factory but the row says "holdings_price_index"/
            )
          }
        )
        const C6 = 'api/_lib/zz-codex-review-store.js'
        writeFileSync(
          join(dir, C6),
          `import * as h from './hybrid-store.js'\nconst PREFIX = 'ZZ_CODEX_REVIEW'\nfunction build(factory) {\n  return factory({\n    envPrefix: PREFIX,\n    keyspaceId: 'zz.review',\n    authoritySource: 'remote',\n    localPath: (key) => '/tmp/codex-review-no-io/' + key,\n    vercelKey: (key) => 'codex-review/' + key,\n  })\n}\nexport const store = build(h['createHybridStore'])\n`
        )
        try {
          for (const staged of [false, true]) {
            if (staged) execFileSync('git', ['add', C6], { cwd: dir })
            const child = cli()
            expect(child.status).toBe(1)
            expect(child.stderr).toContain(
              "api/_lib/zz-codex-review-store.js:12 h['createHybridStore'] used as a value"
            )
          }
        } finally {
          execFileSync('git', ['rm', '-q', '--cached', '--ignore-unmatch', C6], { cwd: dir })
          rmSync(join(dir, C6))
        }
        mutate(
          'api/_lib/storage-keyspace-registry.js',
          "      kind: 'hybrid-store',\n      module: 'api/_lib/finmind-health-store.js',\n      export: 'finmindHealthStore',\n",
          "      kind: 'unobserved',\n      reason: 'review probe: observation removed',\n",
          (child) => {
            expect(child.status).toBe(1)
            expect(child.stderr).toContain(
              "[FINMIND_HEALTH] 'FINMIND_HEALTH @ observe' is unobserved but not in REVIEWED_UNOBSERVED"
            )
          }
        )
        // ---- Codex R2 (FIX2): R2c on the real HPI factory, R2a/R2b/R2f as new files.
        const hpiOriginal = readFileSync(join(dir, HPI), 'utf8')
        const r2c = hpiOriginal
          .replace(
            '  const keyspace = HPI_KEYSPACES[assertMode(mode)]\n',
            '  const keyspace = { ...HPI_KEYSPACES[assertMode(mode)] }\n'
          )
          .replace(
            '  return createHybridStoreImpl({\n',
            "  if (configuredPrimary === 'gcs') keyspace.envPrefix += '_UNREGISTERED'\n  return createHybridStoreImpl({\n"
          )
        for (const anchor of [
          '  const keyspace = HPI_KEYSPACES[assertMode(mode)]\n',
          '  return createHybridStoreImpl({\n',
        ]) {
          expect(hpiOriginal.split(anchor).length - 1, anchor).toBe(1)
        }
        writeFileSync(join(dir, HPI), r2c)
        try {
          const child = cli()
          expect(child.status).toBe(1)
          for (const mode of ['', '_SHADOW']) {
            expect(child.stderr).toContain(
              `[env explicit-gcs]: passes envPrefix = "HOLDINGS_PRICE_INDEX${mode}_UNREGISTERED"`
            )
          }
          expect(child.stderr).not.toContain('[env unset]: passes envPrefix')
          expect(child.stderr).toContain(
            'projection init is `{ ...HPI_KEYSPACES[assertMode(mode)] }`'
          )
          expect(child.stderr).toContain(
            'projection use `keyspace.envPrefix (AssignmentExpression)`'
          )
        } finally {
          writeFileSync(join(dir, HPI), hpiOriginal)
        }
        const R2_STORE = 'api/_lib/zz-codex-r2-store.js'
        const R2_FACADE = 'api/_lib/zz-codex-r2-facade.js'
        const r2Build =
          "const factoryKey = ['create','Hybrid','Store'].join('')\nconst prefix = ['ZZ','CODEX','R2'].join('_')\nfunction build(namespace) {\n  return namespace[factoryKey]({\n    envPrefix: prefix,\n    keyspaceId: 'zz.r2',\n    authoritySource: 'remote',\n    localPath: key => '/tmp/codex-r2-no-io/' + key,\n    vercelKey: key => 'codex-r2/' + key,\n  })\n}\n"
        for (const [label, files, expected] of [
          [
            'R2a',
            {
              [R2_FACADE]: "export * from './hybrid-store.js'\n",
              [R2_STORE]: `import * as facade from './zz-codex-r2-facade.js'\n${r2Build}export const store = build(facade)\n`,
            },
            'api/_lib/zz-codex-r2-store.js:13 facade used as a value (unapproved use: CallExpression.arguments)',
          ],
          [
            'R2b',
            {
              [R2_STORE]: `${r2Build}export const store = build(await import('./hybrid-store.js'))\n`,
            },
            "api/_lib/zz-codex-r2-store.js:12 await import('./hybrid-store.js') used as a value (unapproved use: CallExpression.arguments)",
          ],
          [
            'R2f',
            {
              [R2_STORE]:
                "import { createHybridStore as make } from './hybrid-store.js'\nconst bundle = { make }\nconst prefix = ['ZZ','CODEX','R2'].join('_')\nfunction build(deps) { return deps.make({envPrefix: prefix, keyspaceId:'zz.r2', authoritySource:'remote', localPath:key=>'/tmp/codex-r2-no-io/'+key, vercelKey:key=>'codex-r2/'+key}) }\nexport const store = build(bundle)\n",
            },
            'api/_lib/zz-codex-r2-store.js:2 make used as a value (unapproved use: Property.value)',
          ],
          // ---- Codex R3 (FIX3): N1 destructuring export producer, N2 same-name namespaces.
          [
            'R3 N1',
            {
              'api/_lib/zz-codex-r3-facade.js':
                "import * as ns from './hybrid-store.js'\nexport const { createHybridStore: maker } = ns\n",
              'api/_lib/zz-codex-r3-store.js':
                "import { maker } from './zz-codex-r3-facade.js'\nexport const store = maker({envPrefix: ['ZZ','CODEX','R3'].join('_'), keyspaceId: 'zz.r3', authoritySource: 'remote', localPath: key => '/tmp/codex-r3-no-io/' + key, vercelKey: key => 'codex-r3/' + key})\n",
            },
            'api/_lib/zz-codex-r3-facade.js:2 export `maker` gets factory provenance (kind:hybrid) from a destructuring export declaration — unsupported producer',
          ],
          [
            'R3 N2',
            {
              'api/_lib/zz-codex-r3-store.js':
                "async function first() {\n  const ns = await import('./singleton-store.js')\n  return ns.DEFAULT_PRIMARY_STORE\n}\nasync function second() {\n  const ns = await import('./hybrid-store.js')\n  return ns.createHybridStore({envPrefix: ['ZZ','CODEX','R3'].join('_'), keyspaceId: 'zz.r3', authoritySource: 'remote', localPath: key => '/tmp/codex-r3-no-io/' + key, vercelKey: key => 'codex-r3/' + key})\n}\nexport const store = await second()\nexport const other = await first()\n",
            },
            'api/_lib/zz-codex-r3-store.js: `ns` is declared 2 times with different factory provenance (line 2: ns:api/_lib/singleton-store.js; line 6: ns:api/_lib/hybrid-store.js) — ambiguous binding',
          ],
        ]) {
          for (const [file, text] of Object.entries(files)) writeFileSync(join(dir, file), text)
          try {
            const child = cli()
            expect(child.status, label).toBe(1)
            expect(child.stderr, label).toContain(expected)
          } finally {
            for (const file of Object.keys(files)) rmSync(join(dir, file))
          }
        }

        const restored = cli()
        expect(restored.status, restored.stderr).toBe(0)
      } finally {
        rmSync(dir, { recursive: true, force: true })
      }
    },
    E2E_TIMEOUT_MS * 3
  )

  it(
    'E3 the probe child does not inherit the parent env (observed from outside the probe)',
    () => {
      const parentEnv = {
        PATH: process.env.PATH,
        STORAGE_PRIMARY_RESEARCH: 'gcs',
        STORAGE_PRIMARY_CLOSE_PRICE: 'vercel',
        GCS_BUCKET_PRIVATE: 'probe-dummy',
        BLOB_READ_WRITE_TOKEN: 'probe-dummy',
      }
      expect(Object.keys(buildProbeEnv(parentEnv)).sort()).toEqual(['NODE_ENV', 'PATH'])
      const probe = runProbe(REPO, { parentEnv })
      expect(probe.error).toBeUndefined()
      expect(probe.result.envKeys).toEqual(['NODE_ENV', 'PATH'])
      expect(probe.result.observations.RESEARCH.unset.primary).toBe('vercel')
      expect(probe.result.observations.CLOSE_PRICE.unset.primary).toBe('gcs')
      // and the whole CLI stays green when the parent carries those env values
      const child = spawnSync(process.execPath, [CLI], {
        cwd: REPO,
        env: { ...process.env, ...parentEnv },
        encoding: 'utf8',
        timeout: E2E_TIMEOUT_MS,
      })
      expect(child.status, child.stderr).toBe(0)
    },
    E2E_TIMEOUT_MS
  )
})
