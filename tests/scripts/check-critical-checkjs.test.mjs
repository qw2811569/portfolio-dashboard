import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { pathToFileURL } from 'node:url'

import { afterEach, describe, expect, it } from 'vitest'

import * as criticalCheckJs from '../../scripts/check-critical-checkjs.mjs'

const { runCriticalCheckJs } = criticalCheckJs

const GATE = path.join(process.cwd(), 'scripts/check-critical-checkjs.mjs')
// Full compiler probes already allow a 30s child; the harness needs time to
// receive that result. A natural loaded-VM run completed in 23.6s, above 15s.
const COMPILER_CHILD_TIMEOUT_MS = 30_000
const COMPILER_TEST_TIMEOUT_MS = COMPILER_CHILD_TIMEOUT_MS + 5_000
const roots = []
const EXPECTED_ROOTS = [
  'scripts/lib/chips-correctness-gate.mjs',
  'scripts/lib/roster-group-policies.mjs',
  'scripts/check-roster-policy-parity.mjs',
  'scripts/lib/provider-identity-from-output.mjs',
  'scripts/model-handoff-identity-probe.mjs',
  'scripts/sandbox-gc.mjs',
  'scripts/check-test-output-isolation.mjs',
  'scripts/check-critical-checkjs.mjs',
  'scripts/worktree-new.mjs',
  'src/lib/analyzeRequest.js',
  'src/lib/holdingMath.js',
  'src/lib/safeErrorMessage.js',
  'src/lib/watchlistReference.js',
  'src/lib/weeklyPdfPrepare.js',
]
const STRICT_FAMILY = [
  'noImplicitAny',
  'strictNullChecks',
  'strictFunctionTypes',
  'strictBindCallApply',
  'strictPropertyInitialization',
  'strictBuiltinIteratorReturn',
  'noImplicitThis',
  'useUnknownInCatchVariables',
]

afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true })
})

function runFixture({
  expectedRoots = EXPECTED_ROOTS,
  compilerOptions = {},
  removedRoot = null,
  missingSource = null,
  additionalRoots = [],
  rawRoots = null,
  sources = {},
  prepare = null,
  configFields = {},
} = {}) {
  const root = mkdtempSync(path.join(tmpdir(), 'critical-checkjs-'))
  roots.push(root)
  const configPath = path.join(root, 'tsconfig.json')
  for (const relative of expectedRoots) {
    if (relative === removedRoot || relative === missingSource) continue
    const sourcePath = path.join(root, relative)
    mkdirSync(path.dirname(sourcePath), { recursive: true })
    writeFileSync(sourcePath, sources[relative] ?? '// @ts-check\nexport const value = 1\n')
  }
  for (const relative of additionalRoots) {
    const sourcePath = path.join(root, relative)
    mkdirSync(path.dirname(sourcePath), { recursive: true })
    writeFileSync(sourcePath, sources[relative] ?? '// @ts-check\nexport const value = 1\n')
  }
  for (const [relative, source] of Object.entries(sources)) {
    const sourcePath = path.join(root, relative)
    if (expectedRoots.includes(relative) || additionalRoots.includes(relative)) continue
    mkdirSync(path.dirname(sourcePath), { recursive: true })
    writeFileSync(sourcePath, source)
  }
  const prepared = prepare?.({ root }) ?? {}
  writeFileSync(configPath, JSON.stringify({
    compilerOptions: {
      allowJs: true,
      checkJs: true,
      noEmit: true,
      strict: true,
      noUncheckedSideEffectImports: true,
      skipLibCheck: true,
      types: [],
      module: 'NodeNext',
      moduleResolution: 'NodeNext',
      target: 'ES2022',
      ...compilerOptions,
      ...(prepared.compilerOptions ?? {}),
    },
    include: rawRoots ?? [
      ...expectedRoots.filter((relative) => relative !== removedRoot),
      ...additionalRoots,
    ],
    ...configFields,
  }))
  try {
    const result = runCriticalCheckJs({ repositoryRoot: root, configPath, expectedRoots })
    return {
      status: 0,
      stdout: `critical checkJS clean (${result.rootCount} exact roots, ${result.closureCount} first-party closure sources)`,
      stderr: '',
      result,
    }
  } catch (error) {
    return { status: 1, stdout: '', stderr: error instanceof Error ? error.message : String(error), result: null }
  }
}

function writeExternalHelper(root, label, source) {
  const file = `${root}-${label}.mjs`
  writeFileSync(file, source)
  roots.push(file)
  return file
}

function relativeImport(fromFile, toFile) {
  const relative = path.relative(path.dirname(fromFile), toFile).split(path.sep).join('/')
  return relative.startsWith('.') ? relative : `./${relative}`
}

describe('critical checkJs fail-closed compiler gate', () => {
  it('independently binds production roots and raw tsconfig membership to all current main paths plus the gate and wrapper', () => {
    const productionRoots = Reflect.get(criticalCheckJs, 'CRITICAL_CHECKJS_EXPECTED_ROOTS')
    expect(productionRoots).toEqual(EXPECTED_ROOTS)
    const config = JSON.parse(readFileSync(path.join(process.cwd(), 'tsconfig.checkjs.json'), 'utf8'))
    expect(config.include).toEqual(EXPECTED_ROOTS)
    const runProduction = Reflect.get(criticalCheckJs, 'runProductionCriticalCheckJs')
    expect(runProduction).toBeTypeOf('function')
    expect(runProduction().rootRelatives).toEqual(EXPECTED_ROOTS)
  }, COMPILER_TEST_TIMEOUT_MS)

  it('accepts the canonical production program and reports its exact root and first-party closure counts', () => {
    const result = spawnSync(process.execPath, [GATE], {
      cwd: process.cwd(), encoding: 'utf8', timeout: COMPILER_CHILD_TIMEOUT_MS,
    })
    expect(result.status, `${result.stdout}${result.stderr}`).toBe(0)
    expect(`${result.stdout}${result.stderr}`).toMatch(/14 exact roots.*19 first-party closure sources/i)
  }, COMPILER_TEST_TIMEOUT_MS)

  it('runs from an unrelated cwd while retaining the canonical config identity and critical program', () => {
    const externalCwd = mkdtempSync(path.join(tmpdir(), 'critical-checkjs-cwd-'))
    roots.push(externalCwd)
    const result = spawnSync(process.execPath, [GATE], {
      cwd: externalCwd, encoding: 'utf8', timeout: COMPILER_CHILD_TIMEOUT_MS,
    })
    expect(result.status, `${result.stdout}${result.stderr}`).toBe(0)
    expect(`${result.stdout}${result.stderr}`).toMatch(/14 exact roots.*19 first-party closure sources/i)
  }, COMPILER_TEST_TIMEOUT_MS)

  it('executes the production main through an external symlink instead of exiting empty', () => {
    const externalCwd = mkdtempSync(path.join(tmpdir(), 'critical-checkjs-link-'))
    roots.push(externalCwd)
    const linkedGate = path.join(externalCwd, 'critical-checkjs.mjs')
    symlinkSync(GATE, linkedGate)
    const result = spawnSync(process.execPath, [linkedGate], {
      cwd: externalCwd, encoding: 'utf8', timeout: COMPILER_CHILD_TIMEOUT_MS,
    })
    expect(result.status, `${result.stdout}${result.stderr}`).toBe(0)
    expect(`${result.stdout}${result.stderr}`).toMatch(/critical checkJS clean.*14 exact roots.*19 first-party closure sources/i)
  }, COMPILER_TEST_TIMEOUT_MS)

  it('rejects every production CLI argument instead of exposing a config/root override', () => {
    const result = spawnSync(process.execPath, [GATE, 'tsconfig.checkjs.json'], {
      cwd: process.cwd(), encoding: 'utf8', timeout: COMPILER_CHILD_TIMEOUT_MS,
    })
    expect(result.status).toBe(1)
    expect(`${result.stdout}${result.stderr}`).toMatch(/FAIL-CLOSED.*accepts no arguments/is)
  })

  it.each(EXPECTED_ROOTS)('rejects removal of exact critical root %s', (removedRoot) => {
    const result = runFixture({ removedRoot })
    expect(result.status).toBe(1)
    expect(`${result.stdout}${result.stderr}`).toMatch(/FAIL-CLOSED.*root (?:set|authority|list)/is)
  })

  it('rejects a stale extra include even when every expected root remains', () => {
    const result = runFixture({ additionalRoots: ['scripts/stale-critical-root.mjs'] })
    expect(result.status).toBe(1)
    expect(`${result.stdout}${result.stderr}`).toMatch(/FAIL-CLOSED.*root (?:set|authority|list)/is)
  })

  it('rejects a renamed root substituted for the missing expected path', () => {
    const result = runFixture({
      removedRoot: EXPECTED_ROOTS[0],
      additionalRoots: ['scripts/lib/renamed-critical-root.mjs'],
    })
    expect(result.status).toBe(1)
    expect(`${result.stdout}${result.stderr}`).toMatch(/FAIL-CLOSED.*root (?:set|authority|list)/is)
  })

  it('rejects a raw duplicate/alias even when TypeScript could deduplicate it', () => {
    const result = runFixture({ rawRoots: [...EXPECTED_ROOTS, EXPECTED_ROOTS[0]] })
    expect(result.status).toBe(1)
    expect(`${result.stdout}${result.stderr}`).toMatch(/FAIL-CLOSED.*raw tsconfig root authority/is)
  })

  it('rejects an expected include whose source is missing from the resolved compiler roots', () => {
    const result = runFixture({ missingSource: EXPECTED_ROOTS[0] })
    expect(result.status).toBe(1)
    expect(`${result.stdout}${result.stderr}`).toMatch(/FAIL-CLOSED.*resolved root set/is)
  })

  it.each([
    ['allowJs', false],
    ['checkJs', false],
    ['noEmit', false],
    ['strict', false],
    ['noCheck', true],
    ['noResolve', true],
    ['noUncheckedSideEffectImports', false],
  ])('rejects resolved top-level compiler opt-out %s=%s', (flag, value) => {
    const result = runFixture({ compilerOptions: { [flag]: value } })
    expect(result.status).toBe(1)
    expect(`${result.stdout}${result.stderr}`).toMatch(/FAIL-CLOSED/is)
    if (flag === 'noResolve') {
      expect(`${result.stdout}${result.stderr}`).toMatch(/noResolve/is)
    }
  })

  it.each(STRICT_FAMILY)('rejects explicit strict-family member %s=false under strict=true', (flag) => {
    const result = runFixture({ compilerOptions: { [flag]: false } })
    expect(result.status).toBe(1)
    expect(`${result.stdout}${result.stderr}`).toMatch(new RegExp(`FAIL-CLOSED.*${flag}`, 'is'))
  })

  it('rejects a strict-family opt-out inherited through extends', () => {
    const result = runFixture({
      configFields: { extends: './base.json' },
      prepare: ({ root }) => {
        writeFileSync(path.join(root, 'base.json'), JSON.stringify({ compilerOptions: { strictNullChecks: false } }))
      },
    })
    expect(result.status).toBe(1)
    expect(`${result.stdout}${result.stderr}`).toMatch(/FAIL-CLOSED.*strictNullChecks/is)
  })

  it('keeps the blocking package entry wired into the static verification chain', () => {
    const { scripts } = JSON.parse(readFileSync(path.join(process.cwd(), 'package.json'), 'utf8'))
    expect(scripts['typecheck:js-critical']).toBe('node scripts/check-critical-checkjs.mjs')
    expect(scripts['verify:local:static'].split(' && ')).toContain('npm run typecheck:js-critical')
  })

  it('rejects a real type error in an exact root without a no-check directive', () => {
    const result = runFixture({
      sources: { [EXPECTED_ROOTS[0]]: "// @ts-check\n/** @type {number} */ export const value = 'broken'\n" },
    })
    expect(result.status).toBe(1)
    expect(result.stderr).toMatch(/compiler diagnostic.*TS2322/is)
  })

  it('rejects a real type error in an imported helper without an opt-out', () => {
    const result = runFixture({
      sources: {
        [EXPECTED_ROOTS[0]]: "// @ts-check\nexport { value } from './typed-helper.mjs'\n",
        'scripts/lib/typed-helper.mjs': "/** @type {number} */ export const value = 'broken'\n",
      },
    })
    expect(result.status).toBe(1)
    expect(result.stderr).toMatch(/compiler diagnostic.*typed-helper.*TS2322/is)
  })

  it('rejects @ts-nocheck in an exact root', () => {
    const target = EXPECTED_ROOTS[0]
    const result = runFixture({ sources: { [target]: '// @ts-nocheck\nexport const value = 1\n' } })
    expect(result.status).toBe(1)
    expect(`${result.stdout}${result.stderr}`).toMatch(/FAIL-CLOSED.*@ts-nocheck/is)
  })

  it('rejects @ts-nocheck and a real type error in a first-party imported helper', () => {
    const entry = 'scripts/lib/chips-correctness-gate.mjs'
    const helper = 'scripts/lib/unchecked-helper.mjs'
    const result = runFixture({
      sources: {
        [entry]: "// @ts-check\nimport './unchecked-helper.mjs'\nexport const value = 1\n",
        [helper]: "// @ts-nocheck\n/** @type {number} */ export const broken = 'not-a-number'\n",
      },
    })
    expect(result.status).toBe(1)
    expect(`${result.stdout}${result.stderr}`).toMatch(/FAIL-CLOSED.*@ts-nocheck.*unchecked-helper/is)
  })

  it.each([
    ['.js', '.d.ts'],
    ['.mjs', '.d.mts'],
    ['.cjs', '.d.cts'],
    ['.jsx', '.d.ts'],
  ])('rejects a runtime %s edge shadowed out of the compiler graph by %s', (runtimeExtension, declarationExtension) => {
    const entry = 'scripts/lib/chips-correctness-gate.mjs'
    const helperBase = 'scripts/lib/runtime-shadow-helper'
    const helper = `${helperBase}${runtimeExtension}`
    const declaration = `${helperBase}${declarationExtension}`
    const result = runFixture({
      sources: {
        [entry]: `// @ts-check\nimport './runtime-shadow-helper${runtimeExtension}'\nexport const value = 1\n`,
        [helper]: "// @ts-nocheck\n/** @type {number} */ export const broken = 'runtime-string'\n",
        [declaration]: 'export const broken: number\n',
      },
    })
    expect(result.status, `${result.stdout}${result.stderr}`).toBe(1)
    expect(`${result.stdout}${result.stderr}`).toMatch(/FAIL-CLOSED.*runtime.*(?:edge|graph|shadow)/is)
  })

  it.each([
    ['export-from', "export { broken } from './runtime-edge-helper.js'"],
    ['literal import()', "void import(\n  './runtime-edge-helper.js'\n)"],
    ['literal require()', "/** @type {(id:string)=>unknown} */ const require = () => null\nrequire(\n  './runtime-edge-helper.js'\n)"],
  ])('uses the TypeScript AST to reject a declaration-shadowed %s edge', (_syntax, statement) => {
    const entry = 'scripts/lib/chips-correctness-gate.mjs'
    const result = runFixture({
      sources: {
        [entry]: `// @ts-check\n${statement}\nexport const value = 1\n`,
        'scripts/lib/runtime-edge-helper.js': "// @ts-nocheck\n/** @type {number} */ export const broken = 'runtime-string'\n",
        'scripts/lib/runtime-edge-helper.d.ts': 'export const broken: number\n',
      },
    })
    expect(result.status, `${result.stdout}${result.stderr}`).toBe(1)
    expect(`${result.stdout}${result.stderr}`).toMatch(/FAIL-CLOSED.*runtime.*(?:edge|graph|shadow)/is)
  })

  it('fails closed on computed require while leaving computed import outside the stated static graph', () => {
    const entry = 'scripts/lib/chips-correctness-gate.mjs'
    const result = runFixture({
      sources: {
        [entry]: "// @ts-check\n/** @type {(id:string)=>unknown} */ const require = () => null\nconst target = './helper.js'\nrequire(target)\nexport const value = 1\n",
      },
    })
    expect(result.status).toBe(1)
    expect(`${result.stdout}${result.stderr}`).toMatch(/FAIL-CLOSED.*computed.*require/is)
  })

  it('reports a computed import as an explicit static-graph nonclaim', () => {
    const entry = 'scripts/lib/chips-correctness-gate.mjs'
    const result = runFixture({
      sources: {
        [entry]: "// @ts-check\nconst target = './runtime-computed-target.js'\nvoid import(target)\nexport const value = 1\n",
      },
    })
    expect(result.status, `${result.stdout}${result.stderr}`).toBe(0)
    expect(result.result?.computedImportNonclaimCount).toBe(1)
  })

  it('rejects an adjacent first-party declaration even when its JavaScript target is a compiler root', () => {
    const entry = 'scripts/lib/chips-correctness-gate.mjs'
    const helper = 'scripts/lib/runtime-shadow-explicit.js'
    const result = runFixture({
      expectedRoots: [...EXPECTED_ROOTS, helper],
      sources: {
        [entry]: "// @ts-check\nimport './runtime-shadow-explicit.js'\nexport const value = 1\n",
        [helper]: '// @ts-check\nexport const runtimeValue = 1\n',
        'scripts/lib/runtime-shadow-explicit.d.ts': 'export const runtimeValue: number\n',
      },
    })
    expect(result.status, `${result.stdout}${result.stderr}`).toBe(1)
    expect(result.stderr).toMatch(/first-party declaration\/TypeScript shadows are unsupported/i)
  })

  it.each([
    ['.d.ts', {}],
    ['.ts', { module: 'ESNext', moduleResolution: 'Bundler' }],
  ])('rejects a lying first-party %s shadow while the runtime JS is also a root', (extension, compilerOptions) => {
    const helper = 'scripts/lib/lying-helper.js'
    const result = runFixture({
      expectedRoots: [...EXPECTED_ROOTS, helper],
      compilerOptions,
      sources: {
        [EXPECTED_ROOTS[0]]: "// @ts-check\nimport { amount } from './lying-helper.js'\nexport const formatted = amount.toFixed(2)\n",
        [helper]: "// @ts-check\nexport const amount = 'runtime-string'\n",
        [`scripts/lib/lying-helper${extension}`]: extension === '.ts' ? 'export const amount: number = 1\n' : 'export const amount: number\n',
      },
    })
    expect(result.status, `${result.stdout}${result.stderr}`).toBe(1)
    expect(result.stderr).toMatch(/first-party declaration\/TypeScript shadows are unsupported/i)
  })

  it.each([
    "import { createRequire } from 'node:module'; const load = createRequire(import.meta.url); load('./hidden.cjs')",
    "import { createRequire as makeLoader } from 'node:module'; const load = makeLoader(import.meta.url); load('./hidden.cjs')",
    "module.require('./hidden.cjs')",
    "module['require']('./hidden.cjs')",
    "require.call(null, './hidden.cjs')",
    "const load = require; load('./hidden.cjs')",
  ])('rejects an indirect CommonJS loader rather than omitting its runtime edge: %s', (statement) => {
    const result = runFixture({
      sources: { [EXPECTED_ROOTS[0]]: `// @ts-check\n${statement}\nexport const value = 1\n` },
    })
    expect(result.status, `${result.stdout}${result.stderr}`).toBe(1)
    expect(result.stderr).toMatch(/unsupported CommonJS.*indirect CommonJS loader/is)
  })

  it('rejects a moduleSuffixes JavaScript binding mismatch even when both targets are compiler roots', () => {
    const helper = 'scripts/lib/binding-helper.js'
    const native = 'scripts/lib/binding-helper.native.js'
    const result = runFixture({
      expectedRoots: [...EXPECTED_ROOTS, helper, native],
      compilerOptions: { moduleSuffixes: ['.native', ''] },
      sources: {
        [EXPECTED_ROOTS[0]]: "// @ts-check\nimport { amount } from './binding-helper.js'\nexport const formatted = amount.toFixed(2)\n",
        [helper]: "// @ts-check\nexport const amount = 'runtime-string'\n",
        [native]: '// @ts-check\nexport const amount = 1\n',
      },
    })
    expect(result.status, `${result.stdout}${result.stderr}`).toBe(1)
    expect(result.stderr).toMatch(/compiler binding differs from its Node target/i)
  })

  it('rejects a bare package whose compiler paths alias selects first-party JavaScript', () => {
    const shadow = 'scripts/lib/package-shadow.js'
    const result = runFixture({
      expectedRoots: [...EXPECTED_ROOTS, shadow],
      compilerOptions: { paths: { 'fixture-binding': ['./scripts/lib/package-shadow.js'] } },
      sources: {
        [EXPECTED_ROOTS[0]]: "// @ts-check\nimport { amount } from 'fixture-binding'\nexport const formatted = amount.toFixed(2)\n",
        [shadow]: '// @ts-check\nexport const amount = 1\n',
        'node_modules/fixture-binding/package.json': '{"name":"fixture-binding","type":"module","exports":"./index.js"}',
        'node_modules/fixture-binding/index.js': "export const amount = 'runtime-string'\n",
      },
    })
    expect(result.status, `${result.stdout}${result.stderr}`).toBe(1)
    expect(result.stderr).toMatch(/bare runtime dependency compiler binding escapes dependency authority/i)
  })

  it.each(['node:os', 'os'])('rejects a builtin compiler binding redirected to first-party JavaScript: %s', (specifier) => {
    const result = runFixture({
      compilerOptions: { module: 'ESNext', moduleResolution: 'Bundler', paths: { [specifier]: ['./scripts/lib/fake-os.mjs'] } },
      sources: {
        [EXPECTED_ROOTS[0]]: `// @ts-check\nimport { EOL } from '${specifier}'\nexport const value = EOL.toFixed(2)\n`,
        'scripts/lib/fake-os.mjs': '// @ts-check\nexport const EOL = 1\n',
      },
    })
    expect(result.status, `${result.stdout}${result.stderr}`).toBe(1)
    expect(result.stderr).toMatch(/builtin compiler binding escapes dependency authority/i)
  })

  it.each([
    "import mod from 'node:module'; const load = mod['createRequire'](import.meta.url)",
    "import Module from 'module'; const load = /** @type {any} */ (Module)._load",
    "const mod = process.getBuiltinModule('node:module'); const load = mod['createRequire'](import.meta.url)",
    "const get = process['getBuiltinModule']; const mod = get('node:module'); const load = mod['createRequire'](import.meta.url)",
  ])('rejects module loader API access across CommonJS acquisition forms: %s', (statement) => {
    const result = runFixture({
      compilerOptions: { types: ['node'] },
      prepare: ({ root }) => { symlinkSync(path.resolve('node_modules'), path.join(root, 'node_modules')) },
      sources: {
        [EXPECTED_ROOTS[0]]: `// @ts-check\n${statement}\n/** @type {{n:number}} */ const hidden = load('./hidden.cjs')\nexport const value = hidden.n.toFixed(2)\n`,
        'scripts/lib/hidden.cjs': "// @ts-nocheck\nmodule.exports = { n: 'runtime-string' }\n",
      },
    })
    expect(result.status, `${result.stdout}${result.stderr}`).toBe(1)
    expect(result.stderr).toMatch(/module loader API is unsupported|unsupported CommonJS.*indirect CommonJS loader/is)
  })

  it('rejects noResolve=true before an imported first-party opt-out can disappear from the closure', () => {
    const entry = 'scripts/lib/chips-correctness-gate.mjs'
    const helper = 'scripts/lib/no-resolve-hidden-helper.mjs'
    const result = runFixture({
      compilerOptions: { noResolve: true },
      sources: {
        [entry]: "// @ts-check\nimport './no-resolve-hidden-helper.mjs'\nexport const value = 1\n",
        [helper]: "// @ts-nocheck\n/** @type {number} */ export const broken = 'not-a-number'\n",
      },
    })
    expect(result.status, `${result.stdout}${result.stderr}`).toBe(1)
    expect(`${result.stdout}${result.stderr}`).toMatch(/FAIL-CLOSED.*noResolve/is)
  })

  it('rejects disabled unchecked side-effect imports before moduleSuffixes can hide an existing helper', () => {
    const entry = 'scripts/lib/chips-correctness-gate.mjs'
    const helper = 'scripts/lib/side-effect-helper.mjs'
    const result = runFixture({
      compilerOptions: {
        moduleSuffixes: ['.native'],
        noUncheckedSideEffectImports: false,
      },
      sources: {
        [entry]: "// @ts-check\nimport './side-effect-helper.mjs'\nexport const value = 1\n",
        [helper]: "// @ts-nocheck\n/** @type {number} */ export const broken = 'not-a-number'\n",
      },
    })
    expect(result.status, `${result.stdout}${result.stderr}`).toBe(1)
    expect(`${result.stdout}${result.stderr}`).toMatch(/FAIL-CLOSED.*noUncheckedSideEffectImports/is)
  })

  it('rejects project references before they can widen or substitute the compiler topology', () => {
    const result = runFixture({
      configFields: { references: [{ path: './referenced-project' }] },
      prepare: ({ root }) => {
        const referenced = path.join(root, 'referenced-project')
        mkdirSync(referenced)
        writeFileSync(path.join(referenced, 'tsconfig.json'), JSON.stringify({
          compilerOptions: { composite: true },
          files: [],
        }))
      },
    })
    expect(result.status).toBe(1)
    expect(`${result.stdout}${result.stderr}`).toMatch(/FAIL-CLOSED.*project references/is)
  })

  it('rejects a directly imported non-declaration JavaScript source outside the repository', () => {
    const entry = 'scripts/lib/chips-correctness-gate.mjs'
    const result = runFixture({
      prepare: ({ root }) => {
        const entryFile = path.join(root, entry)
        const external = writeExternalHelper(
          root,
          'direct-external',
          "// @ts-nocheck\n/** @type {number} */ export const broken = 'not-a-number'\n",
        )
        writeFileSync(entryFile, `// @ts-check\nimport '${relativeImport(entryFile, external)}'\nexport const value = 1\n`)
      },
    })
    expect(result.status).toBe(1)
    expect(`${result.stdout}${result.stderr}`).toMatch(/FAIL-CLOSED.*outside.*repository/is)
  })

  it('rejects a clean repo-lexical symlink whose physical JavaScript target escapes the repository', () => {
    const entry = 'scripts/lib/chips-correctness-gate.mjs'
    const helper = 'scripts/lib/linked-external-helper.mjs'
    const result = runFixture({
      prepare: ({ root }) => {
        const external = writeExternalHelper(root, 'linked-external', '// @ts-check\nexport const value = 1\n')
        symlinkSync(external, path.join(root, helper))
        writeFileSync(path.join(root, entry), "// @ts-check\nimport './linked-external-helper.mjs'\nexport const value = 1\n")
      },
    })
    expect(result.status).toBe(1)
    expect(`${result.stdout}${result.stderr}`).toMatch(/FAIL-CLOSED.*(?:symlink|physical|outside).*repository/is)
  })

  it('rejects a paths/baseUrl alias that resolves a JavaScript helper outside the repository', () => {
    const entry = 'scripts/lib/chips-correctness-gate.mjs'
    const result = runFixture({
      prepare: ({ root }) => {
        const external = writeExternalHelper(
          root,
          'alias-external',
          "// @ts-nocheck\n/** @type {number} */ export const broken = 'not-a-number'\n",
        )
        writeFileSync(path.join(root, entry), "// @ts-check\nimport '@fixture-external'\nexport const value = 1\n")
        return {
          compilerOptions: {
            baseUrl: '.',
            ignoreDeprecations: '6.0',
            paths: { '@fixture-external': [`../${path.basename(external)}`] },
          },
        }
      },
    })
    expect(result.status).toBe(1)
    expect(`${result.stdout}${result.stderr}`).toMatch(/FAIL-CLOSED.*outside.*repository/is)
  })

  it('accepts a clean dependency only when its lexical and physical JavaScript paths are both inside repo node_modules', () => {
    const entry = 'scripts/lib/chips-correctness-gate.mjs'
    const helper = 'node_modules/fixture-dependency/helper.mjs'
    const result = runFixture({
      sources: {
        [entry]: "// @ts-check\nimport 'fixture-dependency/helper.mjs'\nexport const value = 1\n",
        [helper]: '// @ts-check\nexport const dependencyValue = 1\n',
        'node_modules/fixture-dependency/package.json': '{"name":"fixture-dependency","type":"module","exports":{"./helper.mjs":"./helper.mjs"}}\n',
      },
    })
    expect(result.status, `${result.stdout}${result.stderr}`).toBe(0)
    expect(result.stdout).toMatch(/14 exact roots.*14 first-party closure sources/i)
  })

  it('rejects a node_modules lexical symlink whose physical JavaScript target escapes the repository', () => {
    const entry = 'scripts/lib/chips-correctness-gate.mjs'
    const helper = 'node_modules/fixture-dependency/helper.mjs'
    const result = runFixture({
      sources: {
        [entry]: "// @ts-check\nimport 'fixture-dependency/helper.mjs'\nexport const value = 1\n",
      },
      prepare: ({ root }) => {
        const external = writeExternalHelper(root, 'node-modules-escape', '// @ts-check\nexport const value = 1\n')
        const helperPath = path.join(root, helper)
        mkdirSync(path.dirname(helperPath), { recursive: true })
        writeFileSync(path.join(path.dirname(helperPath), 'package.json'), '{"name":"fixture-dependency","type":"module","exports":{"./helper.mjs":"./helper.mjs"}}\n')
        symlinkSync(external, helperPath)
      },
    })
    expect(result.status).toBe(1)
    expect(`${result.stdout}${result.stderr}`).toMatch(/FAIL-CLOSED.*(?:node_modules|outside).*repository/is)
  })

  it('does not treat a node_modules-prefix sibling as the dependency exception', () => {
    const entry = 'scripts/lib/chips-correctness-gate.mjs'
    const helper = 'node_modules-x/unchecked-helper.mjs'
    const result = runFixture({
      sources: {
        [entry]: "// @ts-check\nimport '../../node_modules-x/unchecked-helper.mjs'\nexport const value = 1\n",
        [helper]: "// @ts-nocheck\n/** @type {number} */ export const broken = 'not-a-number'\n",
      },
    })
    expect(result.status).toBe(1)
    expect(`${result.stdout}${result.stderr}`).toMatch(/FAIL-CLOSED.*@ts-nocheck.*node_modules-x/is)
  })

  it('accepts a bare dependency through a repo node_modules symlink only when the target stays inside its physical install root', () => {
    const entry = 'scripts/lib/chips-correctness-gate.mjs'
    const result = runFixture({
      sources: {
        [entry]: "// @ts-check\nimport 'fixture-symlinked-dependency/helper.mjs'\nexport const value = 1\n",
      },
      prepare: ({ root }) => {
        const nodeModules = path.join(root, 'node_modules')
        rmSync(nodeModules, { recursive: true, force: true })
        const physicalModules = mkdtempSync(path.join(tmpdir(), 'critical-node-modules-install-'))
        roots.push(physicalModules)
        const packageRoot = path.join(physicalModules, 'fixture-symlinked-dependency')
        mkdirSync(packageRoot)
        writeFileSync(path.join(packageRoot, 'package.json'), '{"name":"fixture-symlinked-dependency","type":"module","exports":{"./helper.mjs":"./helper.mjs"}}\n')
        writeFileSync(path.join(packageRoot, 'helper.mjs'), '// @ts-check\nexport const value = 1\n')
        symlinkSync(physicalModules, nodeModules, 'dir')
      },
    })
    expect(result.status, `${result.stdout}${result.stderr}`).toBe(0)
    expect(result.stdout).toMatch(/14 exact roots.*14 first-party closure sources/i)
  })

  it('does not grant the bare-dependency exception to a relative edge through symlinked node_modules', () => {
    const entry = 'scripts/lib/chips-correctness-gate.mjs'
    const result = runFixture({
      sources: {
        [entry]: "// @ts-check\nimport '../../node_modules/fixture-relative-dependency/helper.mjs'\nexport const value = 1\n",
      },
      prepare: ({ root }) => {
        const nodeModules = path.join(root, 'node_modules')
        rmSync(nodeModules, { recursive: true, force: true })
        const physicalModules = mkdtempSync(path.join(tmpdir(), 'critical-relative-modules-install-'))
        roots.push(physicalModules)
        const packageRoot = path.join(physicalModules, 'fixture-relative-dependency')
        mkdirSync(packageRoot)
        writeFileSync(path.join(packageRoot, 'helper.mjs'), "// @ts-nocheck\n/** @type {number} */ export const value = 'bad'\n")
        symlinkSync(physicalModules, nodeModules, 'dir')
      },
    })
    expect(result.status).toBe(1)
    expect(`${result.stdout}${result.stderr}`).toMatch(/FAIL-CLOSED.*(?:runtime|dependency|outside|compiler)/is)
  })

  it('rejects an external TypeScript runtime target under the portable supported-type policy', () => {
    const entry = 'scripts/lib/chips-correctness-gate.mjs'
    let external = ''
    const result = runFixture({
      compilerOptions: { allowImportingTsExtensions: true },
      prepare: ({ root }) => {
        external = `${root}-external-runtime.ts`
        roots.push(external)
        writeFileSync(external, "export const marker: string = 'EXTERNAL_TS_EXECUTED'\n")
        const entryFile = path.join(root, entry)
        writeFileSync(entryFile, `// @ts-check\nimport { marker } from '${relativeImport(entryFile, external)}'\nexport const value = marker\n`)
      },
    })
    expect(result.status, `${result.stdout}${result.stderr}`).toBe(1)
    expect(`${result.stdout}${result.stderr}`).toMatch(/FAIL-CLOSED.*unsupported runtime target.*\.ts/is)
    expect(`${result.stdout}${result.stderr}`).toMatch(/file-like runtime edge escapes repository authority/is)
  })

  it('rejects an external JSON runtime target imported with attributes', () => {
    const entry = 'scripts/lib/chips-correctness-gate.mjs'
    let external = ''
    const result = runFixture({
      compilerOptions: { resolveJsonModule: true, allowSyntheticDefaultImports: true },
      prepare: ({ root }) => {
        external = `${root}-external-runtime.json`
        roots.push(external)
        writeFileSync(external, '{"marker":"EXTERNAL_JSON_EXECUTED"}\n')
        const entryFile = path.join(root, entry)
        writeFileSync(entryFile, `// @ts-check\nimport payload from '${relativeImport(entryFile, external)}' with { type: 'json' }\nexport const value = payload.marker\n`)
      },
    })
    const runtime = spawnSync(process.execPath, [
      '--input-type=module', '--eval',
      `import payload from ${JSON.stringify(pathToFileURL(external).href)} with { type: 'json' }; process.stdout.write(payload.marker)`,
    ], { encoding: 'utf8' })
    expect(runtime.status, runtime.stderr).toBe(0)
    expect(runtime.stdout).toBe('EXTERNAL_JSON_EXECUTED')
    expect(result.status, `${result.stdout}${result.stderr}`).toBe(1)
    expect(`${result.stdout}${result.stderr}`).toMatch(/FAIL-CLOSED.*unsupported runtime target.*\.json/is)
    expect(`${result.stdout}${result.stderr}`).toMatch(/file-like runtime edge escapes repository authority/is)
  })

  it('rejects a bare JSON package entry whose symlink escapes the dependency authority', () => {
    const entry = 'scripts/lib/chips-correctness-gate.mjs'
    let runtimeProbe = ''
    const result = runFixture({
      compilerOptions: { resolveJsonModule: true, allowSyntheticDefaultImports: true },
      sources: {
        [entry]: "// @ts-check\nimport payload from 'fixture-json-escape' with { type: 'json' }\nexport const value = payload.marker\n",
      },
      prepare: ({ root }) => {
        const packageRoot = path.join(root, 'node_modules/fixture-json-escape')
        const external = `${root}-bare-json-escape.json`
        roots.push(external)
        writeFileSync(external, '{"marker":"BARE_JSON_ESCAPE_EXECUTED"}\n')
        mkdirSync(packageRoot, { recursive: true })
        writeFileSync(path.join(packageRoot, 'package.json'), '{"name":"fixture-json-escape","type":"module","exports":"./data.json"}\n')
        symlinkSync(external, path.join(packageRoot, 'data.json'))
        runtimeProbe = path.join(root, 'runtime-json-probe.mjs')
        writeFileSync(runtimeProbe, "import payload from 'fixture-json-escape' with { type: 'json' }; process.stdout.write(payload.marker)\n")
      },
    })
    const runtime = spawnSync(process.execPath, [runtimeProbe], { encoding: 'utf8' })
    expect(runtime.status, runtime.stderr).toBe(0)
    expect(runtime.stdout).toBe('BARE_JSON_ESCAPE_EXECUTED')
    expect(result.status, `${result.stdout}${result.stderr}`).toBe(1)
    expect(`${result.stdout}${result.stderr}`).toMatch(/FAIL-CLOSED.*unsupported runtime target.*\.json/is)
    expect(`${result.stdout}${result.stderr}`).toMatch(/bare runtime dependency escapes repository node_modules authority/is)
  })

  it('rejects a repository-local JSON runtime target as an unsupported policy type', () => {
    const entry = 'scripts/lib/chips-correctness-gate.mjs'
    const result = runFixture({
      compilerOptions: { resolveJsonModule: true, allowSyntheticDefaultImports: true },
      sources: {
        [entry]: "// @ts-check\nimport payload from './runtime-data.json' with { type: 'json' }\nexport const value = payload.marker\n",
        'scripts/lib/runtime-data.json': '{"marker":"LOCAL_JSON"}\n',
      },
    })
    expect(result.status, `${result.stdout}${result.stderr}`).toBe(1)
    expect(`${result.stdout}${result.stderr}`).toMatch(/FAIL-CLOSED.*unsupported runtime target.*\.json/is)
  })

  it('rejects a repository-local runtime directory as both unsupported and non-regular', () => {
    const entry = 'scripts/lib/chips-correctness-gate.mjs'
    const result = runFixture({
      prepare: ({ root }) => {
        mkdirSync(path.join(root, 'scripts/lib/runtime-directory'))
        writeFileSync(path.join(root, entry), "// @ts-check\nimport './runtime-directory'\nexport const value = 1\n")
      },
    })
    expect(result.status, `${result.stdout}${result.stderr}`).toBe(1)
    expect(`${result.stdout}${result.stderr}`).toMatch(/FAIL-CLOSED.*unsupported runtime target type/is)
    expect(`${result.stdout}${result.stderr}`).toMatch(/not a regular non-symlink file/is)
  })

  it('rejects a regular bare JSON package entry inside the dependency root', () => {
    const entry = 'scripts/lib/chips-correctness-gate.mjs'
    const result = runFixture({
      compilerOptions: { resolveJsonModule: true, allowSyntheticDefaultImports: true },
      sources: {
        [entry]: "// @ts-check\nimport payload from 'fixture-json-in-root' with { type: 'json' }\nexport const value = payload.marker\n",
        'node_modules/fixture-json-in-root/package.json': '{"name":"fixture-json-in-root","type":"module","exports":"./data.json"}\n',
        'node_modules/fixture-json-in-root/data.json': '{"marker":"IN_ROOT_JSON"}\n',
      },
    })
    expect(result.status, `${result.stdout}${result.stderr}`).toBe(1)
    expect(`${result.stdout}${result.stderr}`).toMatch(/FAIL-CLOSED.*unsupported runtime target.*\.json/is)
  })
})
