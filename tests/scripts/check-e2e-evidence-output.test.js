// @ts-check
// #18 (decision 2026-10-03-e2e-evidence-output, D6): the static half of the evidence-output gate. Fixtures go through
// the real `scanFiles`; the last case replays the gate over the tracked tree.
import { trackedTreeTest } from './fixtures/tracked-tree-scan.mjs'
import { describe, expect, it } from 'vitest'
import {
  CLOSURE_WRITERS,
  COMPUTED_CALL_SITES,
  CONSUMER_WIRING,
  NAME_ALLOWED,
  scanFiles,
} from '../../scripts/check-e2e-evidence-output.mjs'

const HERO = 'tests/e2e/dashboardHeroPoster.spec.mjs'
const UX = 'tests/e2e/uxSimulation.spec.mjs'
/** the two consumers with their correct wiring (decision D2 / D3): one call into the executed support module */
const HERO_OK = [
  "import { expect, test } from '@playwright/test'",
  "import { captureHeroPosterEvidence } from './support/heroPosterEvidence.mjs'",
  'async function shoot(hero, testInfo, fileName) {',
  '  await captureHeroPosterEvidence(hero, testInfo, fileName)',
  '}',
  "test('hero', async ({ page }, testInfo) => {",
  "  await shoot(page.getByTestId('hero'), testInfo, 'hero.png')",
  '})',
].join('\n')
const UX_OK = [
  "import { persistMeasurementRows } from './support/uxMeasurementsReport.mjs'",
  'const ROOT_DIR = process.cwd()',
  "const UX21_RESULT_JSON_PATH = '.tmp/ux/after.json'",
  "const UX21_RESULT_MD_PATH = '.tmp/ux/after.md'",
  "const UX21_MEASUREMENT_PHASE = 'after'",
  'function persist(nextRows) {',
  '  persistMeasurementRows({',
  '    jsonPath: UX21_RESULT_JSON_PATH,',
  '    markdownPath: UX21_RESULT_MD_PATH,',
  '    phase: UX21_MEASUREMENT_PHASE,',
  '    rootDir: ROOT_DIR,',
  '    nextRows,',
  '  })',
  '}',
].join('\n')

/** the support modules the fixtures import (the gate follows every import of browser code — Codex R15b N3) */
const SUPPORT_STUBS = [
  'tests/e2e/support/heroPosterEvidence.mjs',
  'tests/e2e/support/uxMeasurementsReport.mjs',
  'tests/e2e/support/evidenceConsumers.mjs',
  'tests/e2e/support/other.mjs',
].map((path) => ({ path, text: 'export const stub = true\n' }))

/** the declared writer outside the tests and the spec that imports it (CLOSURE_WRITERS — Codex R17 P1) */
const CANONICAL = 'scripts/capture-canonical-baselines.mjs'
const CANONICAL_OK = [
  'export function loadRow(path) {',
  '  return { path }',
  '}',
  'async function captureViewport(page, target) {',
  '  await page.screenshot({ path: target.outputPath })',
  '}',
  'export async function captureCanonicalBaselines(page, target) {',
  '  await captureViewport(page, target)',
  '}',
].join('\n')
const CANONICAL_SPEC = {
  path: 'tests/visual/canonical/daily-waiting.spec.mjs',
  text: "import { loadRow } from '../../../scripts/capture-canonical-baselines.mjs'\nexport const row = loadRow('x')\n",
}

/** the declared product registry called by a computed name, and a spec that reaches it (COMPUTED_CALL_SITES — R17b) */
const FINMIND = 'src/lib/dataAdapters/finmindMethods.js'
const FINMIND_OK = [
  'export const finmindStateMethodRegistry = makeRegistry()',
  'export const run = (key, code) => finmindStateMethodRegistry[key](code)',
].join('\n')
const FINMIND_SPEC = {
  path: 'tests/e2e/finmind.spec.mjs',
  text: "import { run } from '../../src/lib/dataAdapters/finmindMethods.js'\nexport const go = () => run('price', '2330')\n",
}

/** a Playwright config wired to the chokepoint (rule 5 — #18 R20) */
const CHOKEPOINT = 'tests/e2e/support/screenshotChokepoint.mjs'
/** the chokepoint's loader, exactly where it does its job (rule 5's bootstrap boundary — Codex R23 N3) */
const CHOKEPOINT_OK = [
  "import { createRequire } from 'node:module'",
  "import { dirname, join } from 'node:path'",
  "import { guardScreenshotOptions } from './evidenceOutput.mjs'",
  'const require = createRequire(import.meta.url)',
  "const coreDir = dirname(require.resolve('playwright-core/package.json'))",
  "export const load = (file) => require(join(coreDir, 'lib', 'client', file))",
  'export const guard = guardScreenshotOptions',
  '',
].join('\n')
const CONFIG_OK =
  "import './tests/e2e/support/screenshotChokepoint.mjs'\nimport { defineConfig } from '@playwright/test'\nexport default defineConfig({})\n"

/** every allowed file, both consumers and the modules they import, so a fixture isolates the one rule it is about */
const baseline = () => [
  ...Object.keys(NAME_ALLOWED).map((file) => ({
    path: file,
    text: '// allowed to name the tree\n',
  })),
  ...SUPPORT_STUBS,
  { path: HERO, text: HERO_OK },
  { path: UX, text: UX_OK },
  CANONICAL_SPEC,
  { path: CANONICAL, text: CANONICAL_OK },
  FINMIND_SPEC,
  { path: FINMIND, text: FINMIND_OK },
  { path: 'playwright.config.mjs', text: CONFIG_OK },
  { path: CHOKEPOINT, text: CHOKEPOINT_OK },
]
/** the baseline plus extra modules (any path — the gate reads what browser code imports, wherever it lives) */
const withModules = (modules) => [
  ...baseline().filter((file) => !(file.path in modules)),
  ...Object.entries(modules).map(([path, text]) => ({ path, text })),
]
const withFile = (path, text) => [
  ...baseline().filter((file) => file.path !== path),
  { path, text },
]

describe('check-e2e-evidence-output · scanFiles', () => {
  it('nothing to report on the clean baseline', () => {
    expect(scanFiles(baseline()).violations).toEqual([])
  })

  it('a path built into the comparison-baseline tree is red, wherever it is', () => {
    const { violations } = scanFiles(
      withFile(
        'tests/e2e/newSpec.spec.mjs',
        "const p = resolve(ROOT, 'tests/e2e/snapshots', 'x.png')\n"
      )
    )
    expect(violations).toEqual([
      expect.stringMatching(/^tests\/e2e\/newSpec\.spec\.mjs:1 把路徑指進比對基準樹/u),
    ])
  })

  it('reading the retired PLAYWRIGHT_SNAPSHOT_DIR is red', () => {
    const { violations } = scanFiles(
      withFile('tests/e2e/support/other.mjs', 'const dir = process.env.PLAYWRIGHT_SNAPSHOT_DIR\n')
    )
    expect(violations).toEqual([expect.stringMatching(/讀已退役的 PLAYWRIGHT_SNAPSHOT_DIR/u)])
  })

  it('a .screenshot that passes a path without the guard — even across lines, even with a .tmp default — is red', () => {
    const { violations } = scanFiles(
      withFile(
        'tests/e2e/fresh.spec.mjs',
        "const OUT = process.env.X || '.tmp/shots'\nawait page.screenshot({\n  fullPage: true,\n  path: `${OUT}/a.png`,\n})\n"
      )
    )
    expect(violations).toEqual([
      expect.stringMatching(/^tests\/e2e\/fresh\.spec\.mjs:2 \.screenshot 帶 path 卻沒經過/u),
    ])
  })

  it('a guarded .screenshot passes; a buffer screenshot and toHaveScreenshot are not writers', () => {
    const { violations, guarded } = scanFiles(
      withFile(
        'tests/e2e/ok.spec.mjs',
        [
          "import { guardScreenshotOptions } from './support/evidenceOutput.mjs'",
          'await page.screenshot(guardScreenshotOptions({ path: out, fullPage: true }))',
          'await card',
          '  .screenshot(',
          '    guardScreenshotOptions({',
          "      path: resolve(DIR, 'x.png'),",
          '    })',
          '  )',
          'const png = await page.screenshot({ fullPage: true })',
          "await expect(hero).toHaveScreenshot('hero.png')",
        ].join('\n')
      )
    )
    expect(violations).toEqual([])
    expect(guarded).toBe(2)
  })

  it('unit-test fixtures outside the browser roots are not writers', () => {
    expect(
      scanFiles(
        withFile('tests/scripts/fake.test.js', "await page.screenshot({ path: 'x.png' })\n")
      ).violations
    ).toEqual([])
  })

  it('a stale NAME_ALLOWED entry (the file is gone) is red', () => {
    const [allowed] = Object.keys(NAME_ALLOWED)
    const { violations } = scanFiles(baseline().filter((entry) => entry.path !== allowed))
    expect(violations).toEqual([expect.stringContaining(`NAME_ALLOWED 的 ${allowed} 不存在`)])
  })

  it('NAME_ALLOWED files may name the tree; a non-source file is not scanned', () => {
    const [allowed] = Object.keys(NAME_ALLOWED)
    expect(scanFiles(withFile(allowed, "const t = 'tests/e2e/snapshots'\n")).violations).toEqual([])
    expect(
      scanFiles([
        ...baseline(),
        { path: 'tests/e2e/notes.md', text: 'tests/e2e/snapshots/chromium/01-home.png' },
      ]).violations
    ).toEqual([])
  })

  it(
    'the tracked tree passes, with every path-writing .screenshot on the guard',
    trackedTreeTest.run,
    trackedTreeTest.timeout
  )

  // Codex R9 F2: the argument text was judged by a `path` word, so `.screenshot(shotOptions)` passed and wrote a real
  // PNG into docs. On the syntax tree, anything that cannot be PROVEN harmless is red.
  const GUARD_IMPORT = "import { guardScreenshotOptions } from './support/evidenceOutput.mjs'\n"
  it.each([
    [
      'an options variable (R9 M12)',
      'const shotOptions = { path: p }\nawait page.screenshot(shotOptions)',
    ],
    ['a spread', 'await page.screenshot({ ...opts, fullPage: true })'],
    ['a computed path key', "await page.screenshot({ ['path']: p })"],
    ['a key computed from an expression', 'await page.screenshot({ [k]: p })'],
    ['a comment between the member and the call', 'await page.screenshot /* ( */ (opts)'],
    ['guard && another value', 'await page.screenshot(guardScreenshotOptions({ path: p }) && bad)'],
    [
      'a conditional argument',
      'await page.screenshot(x ? guardScreenshotOptions({ path: p }) : { path: p })',
    ],
    ['two arguments', 'await page.screenshot(guardScreenshotOptions({ path: p }), extra)'],
    ['an alias through bind', 'const shoot = page.screenshot.bind(page)\nawait shoot({ path: p })'],
    ['destructuring screenshot', 'const { screenshot } = page'],
    ["a computed ['screenshot'] member", "await page['screenshot']({ path: p })"],
    ['an optional call with a variable', 'await page?.screenshot(opts)'],
    // Codex R11
    ['a template-literal method name', 'await page[`screenshot`]({ path: p })'],
    ['a method name held in a variable', "const m = 'screenshot'\nawait page[m]({ path: p })"],
    ['destructuring with a template key', 'const { [`screenshot`]: s } = page'],
    ['destructuring with a computed key', 'const { [k]: s } = page'],
    // Codex R13 M19: the name held as a value, then taken off the page and bound
    [
      'a constant method name, taken off the page and bound',
      "const method = 'screenshot'\nconst shoot = page[method].bind(page)\nawait shoot({ path: p })",
    ],
    ['the name passed as an argument', "await callMethod(page, 'screenshot', { path: p })"],
    ['Reflect.get with the name', "const shoot = Reflect.get(page, 'screenshot')"],
  ])('%s is red', (_label, body) => {
    const { violations } = scanFiles(withFile('tests/e2e/bypass.spec.mjs', GUARD_IMPORT + body))
    expect(violations.length).toBeGreaterThan(0)
    for (const violation of violations)
      expect(violation).toMatch(/^tests\/e2e\/bypass\.spec\.mjs:\d+ /u)
  })

  it.each([
    [
      'a local function named like the guard',
      'function guardScreenshotOptions(o) { return o }\nawait page.screenshot(guardScreenshotOptions({ path: p }))',
    ],
    [
      'the guard imported from somewhere else',
      "import { guardScreenshotOptions } from './support/other.mjs'\nawait page.screenshot(guardScreenshotOptions({ path: p }))",
    ],
    [
      'the import shadowed by a parameter',
      `${GUARD_IMPORT}const f = async (guardScreenshotOptions) => page.screenshot(guardScreenshotOptions({ path: p }))`,
    ],
    ['no import at all', 'await page.screenshot(guardScreenshotOptions({ path: p }))'],
  ])('an untrusted guard binding is red: %s', (_label, body) => {
    const { violations } = scanFiles(withFile('tests/e2e/bypass.spec.mjs', body))
    expect(violations).toEqual([
      expect.stringMatching(/不是從 tests\/e2e\/support\/evidenceOutput\.mjs import 的那一個/u),
    ])
  })

  it('a numeric-index call and a guarded template-literal spelling are not flagged (R11 controls)', () => {
    const { violations, guarded } = scanFiles(
      withFile(
        'tests/e2e/ok.spec.mjs',
        `${GUARD_IMPORT}release[0]()\nawait page[\`screenshot\`](guardScreenshotOptions({ path: p }))`
      )
    )
    expect(violations).toEqual([])
    expect(guarded).toBe(1)
  })

  it('an unparsable browser source is red (fail closed), a comment mentioning .screenshot( is not a call', () => {
    expect(
      scanFiles(withFile('tests/e2e/broken.spec.mjs', 'await page.screenshot(')).violations
    ).toEqual([expect.stringMatching(/^tests\/e2e\/broken\.spec\.mjs 無法解析/u)])
    expect(
      scanFiles(
        withFile('tests/e2e/doc.spec.mjs', '// page.screenshot({ path: x }) is the old way\n')
      ).violations
    ).toEqual([])
  })

  it('a JSX fixture under the browser roots is parsed, not skipped', () => {
    const { violations } = scanFiles(
      withFile(
        'tests/e2e/fixtures/harness.jsx',
        'const a = <div />\nawait page.screenshot({ path: p })'
      )
    )
    expect(violations).toEqual([expect.stringMatching(/harness\.jsx:2 \.screenshot 帶 path/u)])
  })
})

// Codex R9 F4: the helper tests did not consume the original call sites; these lock the wiring itself.
// Codex R15b N3: the name kept in a constant of a shared module, imported and used as `page[NAME]`, reached the method
// with no check seeing the string. Every module the browser code imports is now read for the name.
describe('check-e2e-evidence-output · modules the browser code imports', () => {
  const SPEC = 'tests/visual/names.spec.mjs'
  // read off the page into a variable, then called: nothing in the spec itself is red, so only following the import
  // to where the name comes from can catch it (a direct `page[KEY](…)` / `.bind` / `.call` is red on its own — R17b)
  const takesFrom = (specifier, key = 'SHOT') =>
    `import { ${key} } from '${specifier}'\nexport const shoot = (page) => {\n  const take = page[${key}]\n  return take.call(page, {})\n}\n`

  it.each([
    [
      'a test module outside the browser roots',
      '../fixtures/evidenceNames.mjs',
      'tests/fixtures/evidenceNames.mjs',
    ],
    ['a product module', '../../src/lib/evidenceNames.js', 'src/lib/evidenceNames.js'],
    ['a module two imports away', '../fixtures/reexport.mjs', 'tests/fixtures/deep/names.mjs'],
  ])('R15b N3: the name in %s is red there', (_label, specifier, holder) => {
    const modules = {
      [SPEC]: takesFrom(specifier),
      'tests/fixtures/reexport.mjs': "export { SHOT } from './deep/names.mjs'\n",
      [holder]: "export const SHOT = 'screenshot'\n",
    }
    expect(scanFiles(withModules(modules)).violations).toEqual([
      expect.stringMatching(
        new RegExp(`^${holder.replaceAll('.', '\\.')}:1 字串 'screenshot' 被當成值使用`, 'u')
      ),
    ])
  })

  it('the same modules without the name are clean, and are counted', () => {
    const result = scanFiles(
      withModules({
        [SPEC]: takesFrom('../../src/lib/evidenceNames.js'),
        'src/lib/evidenceNames.js': "export const SHOT = 'click'\n",
      })
    )
    expect(result.violations).toEqual([])
    expect(result.reached).toBe(3) // and the two declared modules
  })

  it.each([
    ['a value', '{"shot":"screenshot"}', 'JSON 值是字串'],
    ['a key', '{"screenshot":1}', 'JSON 有鍵'],
    ['not JSON', '{oops', '無法解析成 JSON'],
  ])('a JSON module with the name as %s is red', (_label, json, message) => {
    const { violations } = scanFiles(
      withModules({
        [SPEC]:
          "import names from '../fixtures/names.json' with { type: 'json' }\nexport const k = names.shot\n",
        'tests/fixtures/names.json': json,
      })
    )
    expect(violations).toEqual([expect.stringContaining(message)])
  })

  it.each([
    [
      'a relative import that resolves to nothing',
      "import { x } from './missing.mjs'",
      '解析不到受版控的檔',
    ],
    [
      'an import out of the repository',
      "import { x } from '../../../../outside.mjs'",
      '指到 repository 外面',
    ],
    ['a URL import', "import { x } from 'file:///tmp/x.mjs'", 'URL 形式的載入'],
    [
      'import() of a variable',
      'const where = process.env.W\nexport const f = () => import(where)',
      'import() 的目標無法靜態列舉',
    ],
    [
      'require() of a variable',
      'const where = process.env.W\nexport const f = () => require(where)',
      'require() 的目標無法靜態列舉',
    ],
    [
      'a createRequire require of a variable',
      "import { createRequire } from 'node:module'\nconst req = createRequire(import.meta.url)\nexport const f = (w) => req(w)",
      'req() 的目標無法靜態列舉',
    ],
  ])('%s is red (fail closed)', (_label, text, message) => {
    expect(scanFiles(withModules({ [SPEC]: text })).violations).toEqual([
      expect.stringContaining(message),
    ])
  })

  it('import() of a same-file const object of strings follows every value', () => {
    const text = [
      "const ROUTES = { a: '../../src/routes/a.js', b: '../../src/routes/b.js' }",
      'export const load = (key) => import(ROUTES[key])',
    ].join('\n')
    const routes = {
      [SPEC]: text,
      'src/routes/a.js': 'export const a = 1\n',
      'src/routes/b.js': "export const b = 'screenshot'\n",
    }
    expect(scanFiles(withModules(routes)).violations).toEqual([
      expect.stringMatching(/^src\/routes\/b\.js:1 字串 'screenshot'/u),
    ])
    // the object rebound elsewhere in the file: no longer provably that object
    expect(
      scanFiles(withModules({ ...routes, [SPEC]: `${text}\nfunction f(ROUTES) { return ROUTES }` }))
        .violations
    ).toEqual([expect.stringContaining('import() 的目標無法靜態列舉')])
  })

  // Codex R17 P2: `const` does not freeze the object; a property reassigned after the initializer was never read
  it.each([
    ['R17 P2: a property reassigned', "ROUTES.a = '../../src/routes/b.js'"],
    ['a computed property reassigned', "ROUTES['a'] = '../../src/routes/b.js'"],
    ['Object.assign', "Object.assign(ROUTES, { a: '../../src/routes/b.js' })"],
    ['a property deleted', 'delete ROUTES.a'],
    ['an alias', 'const other = ROUTES'],
    ['passed to a function', 'register(ROUTES)'],
    ['a method called on it', 'ROUTES.set()'],
    // Codex R17b Q2: a write through a destructuring pattern
    ['R17b Q2: an object-pattern assignment', "({ a: ROUTES.a } = { a: '../../src/routes/b.js' })"],
    ['an array-pattern assignment', "[ROUTES.a] = ['../../src/routes/b.js']"],
    ['a for…of target', "for (ROUTES.a of ['../../src/routes/b.js']);"],
    ['a default inside a pattern', "({ a: ROUTES.a = '../../src/routes/b.js' } = {})"],
  ])('import() of a const registry that is changed or escapes — %s — is red', (_label, change) => {
    // explicit semicolons: a line starting with `(` or `[` would otherwise continue the object literal above it, and the
    // case would be red for the wrong reason (found by self-mutation in R19)
    const textWith = (line) =>
      [
        "const ROUTES = { a: '../../src/routes/a.js' };",
        line,
        'export const load = (key) => import(ROUTES[key]);',
      ].join('\n')
    const routes = { 'src/routes/a.js': 'export const a = 1\n' }
    // control: the same file without the change is enumerable and clean
    expect(scanFiles(withModules({ ...routes, [SPEC]: textWith('') })).violations).toEqual([])
    expect(
      scanFiles(withModules({ ...routes, [SPEC]: textWith(`${change};`) })).violations
    ).toEqual([expect.stringContaining('import() 的目標無法靜態列舉')])
  })

  it('an exported const registry is red; reading it with Object.keys / a spread / for…in is fine', () => {
    const load = 'export const load = (key) => import(ROUTES[key])'
    const routes = { 'src/routes/a.js': 'export const a = 1\n' }
    expect(
      scanFiles(
        withModules({
          ...routes,
          [SPEC]: `export const ROUTES = { a: '../../src/routes/a.js' }\n${load}`,
        })
      ).violations
    ).toEqual([expect.stringContaining('import() 的目標無法靜態列舉')])
    const reads = [
      "const ROUTES = { a: '../../src/routes/a.js' }",
      'const keys = Object.keys(ROUTES).sort()',
      'const copy = { ...ROUTES }',
      'for (const key in ROUTES) keys.push(key)',
      'const one = ROUTES.a',
      load,
    ].join('\n')
    expect(scanFiles(withModules({ ...routes, [SPEC]: reads })).violations).toEqual([])
  })

  // Codex R17b Q1: only the spelling `createRequire` was recognised
  it.each([
    [
      'R17b Q1: a renamed import',
      "import { createRequire as makeRequire } from 'node:module'\nconst requireLocal = makeRequire(import.meta.url)",
    ],
    [
      'a namespace import',
      "import * as nodeModule from 'node:module'\nconst requireLocal = nodeModule.createRequire(import.meta.url)",
    ],
    [
      'a default import of module',
      "import Module from 'module'\nconst requireLocal = Module.createRequire(import.meta.url)",
    ],
  ])('createRequire by %s: what it loads is followed', (_label, setup) => {
    const { violations } = scanFiles(
      withModules({
        [SPEC]: `${setup}\nexport const helper = requireLocal('../../src/lib/helper.cjs')\n`,
        'src/lib/helper.cjs': 'module.exports = (page, path) => page.screenshot({ path })\n',
      })
    )
    expect(violations).toEqual([
      expect.stringMatching(/^src\/lib\/helper\.cjs:1 \.screenshot 帶 path/u),
    ])
  })

  it('a local function that happens to be named createRequire is not Node’s; a Node require handed on is red', () => {
    const local = [
      'function createRequire() { return (name) => name.length }',
      'const measure = createRequire()',
      "export const n = measure('./anything')",
    ].join('\n')
    expect(scanFiles(withModules({ [SPEC]: local })).violations).toEqual([])
    const handedOn = [
      "import { createRequire } from 'node:module'",
      'const requireLocal = createRequire(import.meta.url)',
      'register(requireLocal)',
    ].join('\n')
    expect(scanFiles(withModules({ [SPEC]: handedOn })).violations).toEqual([
      expect.stringContaining('requireLocal（require）被傳出或另外使用'),
    ])
  })

  it('createRequire: a literal is followed, req(req.resolve(<package>)) is a package', () => {
    const { violations, packages } = scanFiles(
      withModules({
        [SPEC]: [
          "import { createRequire } from 'node:module'",
          'const req = createRequire(import.meta.url)',
          "export const mime = req(req.resolve('mime', { paths: [] }))",
          "export const local = req('./helper.cjs')",
        ].join('\n'),
        'tests/visual/helper.cjs': "module.exports = { name: 'screenshot' }\n",
      })
    )
    expect(violations).toEqual([
      expect.stringMatching(/^tests\/visual\/helper\.cjs:1 字串 'screenshot'/u),
    ])
    expect(packages).toEqual(expect.arrayContaining(['mime', 'node:module']))
  })

  it('a leading / is the repository root; assets and packages are not followed', () => {
    const { violations, reached, packages } = scanFiles(
      withModules({
        [SPEC]: [
          "import '../../src/index.css'",
          "import { test } from '@playwright/test'",
          "export const f = () => import('/src/hooks/useThing.js')",
        ].join('\n'),
        'src/hooks/useThing.js': 'export const useThing = () => 1\n',
      })
    )
    expect(violations).toEqual([])
    expect(reached).toBe(3) // and the two declared modules
    expect(packages).toEqual(['@playwright/test'])
  })

  // Codex R17 P1: exempting every non-test module let a helper moved to scripts/lib/ write test evidence into docs
  it.each([
    [
      'R17 P1: a helper in scripts/lib/',
      '../../scripts/lib/evidence-screenshot.mjs',
      'scripts/lib/evidence-screenshot.mjs',
    ],
    ['a helper in src/', '../../src/lib/shoot.js', 'src/lib/shoot.js'],
    ['a test helper', '../helpers/shoot.mjs', 'tests/helpers/shoot.mjs'],
  ])('%s that writes a screenshot to a path is judged like a spec', (_label, specifier, holder) => {
    const { violations } = scanFiles(
      withModules({
        [SPEC]: `import { shoot } from '${specifier}'\n`,
        [holder]: 'export const shoot = (page, path) => page.screenshot({ path })\n',
      })
    )
    expect(violations).toEqual([
      expect.stringMatching(
        new RegExp(`^${holder.replaceAll('.', '\\.')}:1 \\.screenshot 帶 path`, 'u')
      ),
    ])
  })

  it('the declared canonical writer: its one call inside captureViewport is not judged', () => {
    expect(Object.keys(CLOSURE_WRITERS)).toEqual([CANONICAL])
    expect(scanFiles(baseline()).violations).toEqual([])
  })

  it.each([
    [
      'a second call inside the declared function',
      (t) =>
        t.replace(
          '  await page.screenshot({ path: target.outputPath })',
          '  await page.screenshot({ path: target.outputPath })\n  await page.screenshot({ path: target.outputPath })'
        ),
      '實際 2 處',
    ],
    [
      'a call in another function of the same file',
      (t) => `${t}\nexport const extra = (page, path) => page.screenshot({ path })\n`,
      '.screenshot 帶 path',
    ],
    [
      'the declared call removed',
      (t) => t.replace('  await page.screenshot({ path: target.outputPath })', ''),
      '實際 0 處',
    ],
  ])('the declared canonical writer: %s is red', (_label, edit, message) => {
    const text = edit(CANONICAL_OK)
    expect(text).not.toBe(CANONICAL_OK)
    expect(scanFiles(withModules({ [CANONICAL]: text })).violations).toEqual([
      expect.stringContaining(message),
    ])
  })

  it('the declared canonical writer no browser code imports any more is red', () => {
    const files = baseline().filter((file) => file.path !== CANONICAL_SPEC.path)
    expect(scanFiles(files).violations).toEqual([
      expect.stringContaining(`CLOSURE_WRITERS 的 ${CANONICAL} 沒有被瀏覽器程式 import`),
    ])
  })

  // Codex R17b Q4: an ordinary object key supplied the name with no string anywhere; a product helper is not exempt
  it.each([
    ['a test module', '../helpers/run.mjs', 'tests/helpers/run.mjs'],
    ['a product module', '../../src/lib/run.js', 'src/lib/run.js'],
  ])('R17b Q4: a method called by a computed name is red in %s', (_label, specifier, holder) => {
    const actions = [
      'export async function act(page, options) {',
      '  const actions = { screenshot: options }',
      '  for (const [method, settings] of Object.entries(actions)) await page[method](settings)',
      '}',
    ].join('\n')
    expect(
      scanFiles(withModules({ [SPEC]: `import { act } from '${specifier}'\n`, [holder]: actions }))
        .violations
    ).toEqual([
      expect.stringMatching(
        new RegExp(`^${holder.replaceAll('.', '\\.')}:3 呼叫的方法名是計算出來的`, 'u')
      ),
    ])
  })

  it.each([
    ['.call', 'export const f = (page, m, o) => page[m].call(page, o)', '.call'],
    ['.apply', 'export const f = (page, m, o) => page[m].apply(page, [o])', '.apply'],
    ['.bind', 'export const f = (page, m) => page[m].bind(page)', '.bind'],
    [
      'Reflect.apply',
      'export const f = (page, m, o) => Reflect.apply(page[m], page, [o])',
      'Reflect.apply',
    ],
    ['Reflect.get', 'export const f = (page, m) => Reflect.get(page, m)', 'Reflect.get'],
  ])('a method taken off by a computed name with %s is red', (_label, text, message) => {
    expect(
      scanFiles(
        withModules({
          [SPEC]: "import { f } from '../../src/lib/f.js'\n",
          'src/lib/f.js': `${text}\n`,
        })
      ).violations
    ).toEqual([expect.stringContaining(message)])
  })

  it('the declared registry: computed calls on it are counted; on anything else, or a changed count, red', () => {
    expect(Object.keys(COMPUTED_CALL_SITES)).toEqual([FINMIND])
    expect(scanFiles(baseline()).violations).toEqual([])
    const other = `${FINMIND_OK}\nexport const act = (page, m) => page[m]()\n`
    expect(scanFiles(withModules({ [FINMIND]: other })).violations).toEqual([
      expect.stringMatching(/finmindMethods\.js:3 呼叫的方法名是計算出來的/u),
    ])
    const twice = `${FINMIND_OK}\nexport const again = (key) => finmindStateMethodRegistry[key]()\n`
    expect(scanFiles(withModules({ [FINMIND]: twice })).violations).toEqual([
      expect.stringContaining('實際 2 處'),
    ])
    expect(
      scanFiles(baseline().filter((file) => file.path !== FINMIND_SPEC.path)).violations
    ).toEqual([
      expect.stringContaining(`COMPUTED_CALL_SITES 的 ${FINMIND} 沒有被瀏覽器程式 import`),
    ])
  })

  it('a product module that aliases or destructures the method is red', () => {
    for (const text of [
      'export const shoot = (page) => page.screenshot.bind(page)\n',
      'export const take = ({ screenshot }) => screenshot\n',
    ])
      expect(
        scanFiles(
          withModules({ [SPEC]: "import * as m from '../../src/lib/m.js'\n", 'src/lib/m.js': text })
        ).violations
      ).toEqual([expect.stringMatching(/^src\/lib\/m\.js:1 /u)])
  })

  it('an import cycle terminates', () => {
    const { violations, reached } = scanFiles(
      withModules({
        [SPEC]: "import { a } from '../../src/a.js'\n",
        'src/a.js': "export { b as a } from './b.js'\n",
        'src/b.js': "import { a } from './a.js'\nexport const b = a\n",
      })
    )
    expect(violations).toEqual([])
    expect(reached).toBe(4) // a.js, b.js and the two declared modules
  })
})

// #18 R20: the static rule kept being passed by one more spelling of "reach the method"; the method itself is now wrapped
// at run time, and every Playwright config must load that wrapper before anything else
describe('check-e2e-evidence-output · every Playwright config loads the chokepoint first (rule 5)', () => {
  const WITNESS_CONFIG = 'tests/e2e-evidence-witness/playwright.config.mjs'
  it('the root config and a nested one, each importing it first by its own relative path, are clean', () => {
    const result = scanFiles(
      withModules({
        [WITNESS_CONFIG]:
          "import '../e2e/support/screenshotChokepoint.mjs'\nimport { defineConfig } from '@playwright/test'\nexport default defineConfig({})\n",
      })
    )
    expect(result.violations).toEqual([])
    expect(result.configs).toBe(2)
  })

  it.each([
    [
      'no import of it',
      "import { defineConfig } from '@playwright/test'\nexport default defineConfig({})\n",
      "第一個 import 是 '@playwright/test'",
    ],
    [
      'imported second',
      "import { defineConfig } from '@playwright/test'\nimport './tests/e2e/support/screenshotChokepoint.mjs'\nexport default defineConfig({})\n",
      "第一個 import 是 '@playwright/test'",
    ],
    [
      'imported with bindings',
      "import { installScreenshotChokepoint } from './tests/e2e/support/screenshotChokepoint.mjs'\nexport default {}\n",
      '必須是單純的 import',
    ],
    [
      'code before it',
      "process.env.X = '1'\nimport './tests/e2e/support/screenshotChokepoint.mjs'\nexport default {}\n",
      '第一個 import 之前還有程式',
    ],
    [
      'a look-alike module',
      "import './tests/e2e/support/otherChokepoint.mjs'\nexport default {}\n",
      "第一個 import 是 './tests/e2e/support/otherChokepoint.mjs'",
    ],
    ['no imports at all', 'export default {}\n', '沒有任何 import'],
  ])('a config with %s is red', (_label, text, message) => {
    expect(scanFiles(withModules({ 'playwright.config.mjs': text })).violations).toEqual([
      expect.stringContaining(message),
    ])
  })

  // Codex R21 F2: what the chokepoint or the guard imports runs before the wrapper exists and could keep the original
  it.each([
    [
      'the chokepoint imports a test helper',
      CHOKEPOINT,
      "import './qaHelpers.mjs'\n",
      "在包裝之前就會載入 './qaHelpers.mjs'",
    ],
    [
      'the chokepoint imports a package',
      CHOKEPOINT,
      "import '@playwright/test'\n",
      "在包裝之前就會載入 '@playwright/test'",
    ],
    [
      'the chokepoint uses import()',
      CHOKEPOINT,
      "export const later = () => import('./qaHelpers.mjs')\n",
      'import() 在包裝前後',
    ],
    [
      'the guard imports a repo module',
      'tests/e2e/support/evidenceOutput.mjs',
      "import { x } from './qaHelpers.mjs'\nexport const y = x\n",
      "在包裝之前就會載入 './qaHelpers.mjs'",
    ],
    [
      'the guard requires something',
      'tests/e2e/support/evidenceOutput.mjs',
      "import { createRequire } from 'node:module'\nconst req = createRequire(import.meta.url)\nexport const z = req('./x.cjs')\n",
      "載入 'node:module'：guard 不准有載入別的模組的能力",
    ],
  ])('bootstrap boundary: %s is red', (_label, file, text, message) => {
    expect(scanFiles(withModules({ [file]: text })).violations).toEqual(
      expect.arrayContaining([expect.stringContaining(message)])
    )
  })

  // Codex R23 N2 / N3: the guard renamed its loader; the chokepoint's require was exempt wholesale
  it.each([
    [
      'R23 N2: the guard imports createRequire under another name',
      'tests/e2e/support/evidenceOutput.mjs',
      "import { createRequire as makeRequire } from 'node:module'\nconst load = makeRequire(import.meta.url)\nexport const d = load('./defaults.cjs')\n",
      "載入 'node:module'",
    ],
    [
      'the guard uses the global require',
      'tests/e2e/support/evidenceOutput.mjs',
      "export const d = require('./defaults.cjs')\n",
      'require：guard 不准',
    ],
    [
      'R23 N3: the chokepoint requires one more module',
      CHOKEPOINT,
      `${CHOKEPOINT_OK}require('../../../.review-loader/defaults.cjs')\n`,
      'require 只准用在',
    ],
    [
      'the chokepoint aliases its require',
      CHOKEPOINT,
      `${CHOKEPOINT_OK}export const loader = require\n`,
      'require 只准用在',
    ],
    [
      'the chokepoint calls createRequire twice',
      CHOKEPOINT,
      `${CHOKEPOINT_OK}const again = createRequire(import.meta.url)\n`,
      'createRequire 只准用在',
    ],
    [
      'the chokepoint resolves something else',
      CHOKEPOINT,
      `${CHOKEPOINT_OK}export const other = require.resolve('./defaults.cjs')\n`,
      'require 只准用在',
    ],
    [
      'the chokepoint renames createRequire',
      CHOKEPOINT,
      CHOKEPOINT_OK.replace(
        "import { createRequire } from 'node:module'",
        "import { createRequire as make } from 'node:module'"
      ).replace('createRequire(import.meta.url)', 'make(import.meta.url)') +
        'export const extra = make(import.meta.url)\n',
      'make 只准用在',
    ],
    [
      'the chokepoint loses its class loader',
      CHOKEPOINT,
      CHOKEPOINT_OK.replace(
        "export const load = (file) => require(join(coreDir, 'lib', 'client', file))\n",
        ''
      ),
      "require(join(coreDir, 'lib', 'client', file)) 應恰好一處，實際 0 處",
    ],
  ])('bootstrap boundary: %s is red', (_label, file, text, message) => {
    expect(scanFiles(withModules({ [file]: text })).violations).toEqual(
      expect.arrayContaining([expect.stringContaining(message)])
    )
  })

  it('bootstrap boundary: node: built-ins, and the guard from the chokepoint, are fine', () => {
    const chokepoint = CHOKEPOINT_OK
    const guard =
      "import { mkdirSync } from 'node:fs'\nexport const guardScreenshotOptions = (o) => (mkdirSync, o)\n"
    expect(
      scanFiles(
        withModules({ [CHOKEPOINT]: chokepoint, 'tests/e2e/support/evidenceOutput.mjs': guard })
      ).violations
    ).toEqual([])
  })

  it('no config at all, or the chokepoint gone, is red', () => {
    expect(
      scanFiles(baseline().filter((file) => file.path !== 'playwright.config.mjs')).violations
    ).toEqual([expect.stringContaining('找不到任何受版控的 Playwright 設定檔')])
    expect(scanFiles(baseline().filter((file) => file.path !== CHOKEPOINT)).violations).toEqual(
      expect.arrayContaining([expect.stringContaining(`${CHOKEPOINT} 不存在`)])
    )
  })
})

// Codex R9 F4 / R13 F4: the consumers' logic lives in support modules that tests execute; these lock the call sites
// and keep the logic from growing back into the specs.
describe('check-e2e-evidence-output · consumer wiring (rule 4)', () => {
  const wiring = (file, text) => scanFiles(withFile(file, text)).violations

  it('both consumers are declared and the correct wiring is clean', () => {
    expect(Object.keys(CONSUMER_WIRING).sort()).toEqual([HERO, UX].sort())
    expect(wiring(HERO, HERO_OK)).toEqual([])
    expect(wiring(UX, UX_OK)).toEqual([])
  })

  it.each([
    [
      'R9 M8: comparison only, no adapter call',
      (t) =>
        t.replace(
          '  await captureHeroPosterEvidence(hero, testInfo, fileName)',
          "  if (testInfo.project.name === 'chromium') await expect(hero).toHaveScreenshot(fileName)"
        ),
    ],
    [
      'R13 M16: the old in-spec compareThenCapture with a spread after save',
      (t) =>
        t.replace(
          '  await captureHeroPosterEvidence(hero, testInfo, fileName)',
          '  await compareThenCapture(hero, { fileName, compare: null, save: (a, b) => saveLocatorScreenshot(a, testInfo, b), ...options })'
        ),
    ],
    [
      'the adapter called twice',
      (t) =>
        t.replace(
          '  await captureHeroPosterEvidence(hero, testInfo, fileName)',
          '  await captureHeroPosterEvidence(hero, testInfo, fileName)\n  await captureHeroPosterEvidence(hero, testInfo, fileName)'
        ),
    ],
    [
      'another testInfo',
      (t) =>
        t.replace(
          'captureHeroPosterEvidence(hero, testInfo, fileName)',
          'captureHeroPosterEvidence(hero, otherInfo, fileName)'
        ),
    ],
    [
      'the adapter from another module',
      (t) => t.replace("'./support/heroPosterEvidence.mjs'", "'./support/other.mjs'"),
    ],
    [
      'the adapter shadowed by a parameter',
      (t) =>
        t.replace(
          'async function shoot(hero, testInfo, fileName)',
          'async function shoot(hero, testInfo, fileName, captureHeroPosterEvidence)'
        ),
    ],
  ])('hero: %s → red', (_label, edit) => {
    const text = edit(HERO_OK)
    expect(text).not.toBe(HERO_OK)
    expect(wiring(HERO, text)).not.toEqual([])
  })

  // Codex R15b N1: without the await the test ended before the capture, and nothing turned red
  it.each([
    [
      'R15b N1: the adapter call not awaited',
      (t) => t.replace('  await captureHeroPosterEvidence(', '  captureHeroPosterEvidence('),
      '第 4 行的呼叫沒有被 await',
    ],
    [
      'the helper around it not awaited by the test',
      (t) => t.replace('  await shoot(', '  shoot('),
      'shoot 的呼叫：第 7 行的呼叫沒有被 await',
    ],
    [
      'the helper never called',
      (t) => t.replace("  await shoot(page.getByTestId('hero'), testInfo, 'hero.png')", ''),
      'shoot 沒有任何呼叫',
    ],
    [
      'awaited inside a callback nobody waits for',
      (t) =>
        t.replace(
          '  await captureHeroPosterEvidence(hero, testInfo, fileName)',
          '  setTimeout(async () => { await captureHeroPosterEvidence(hero, testInfo, fileName) })'
        ),
      '不是 test 的回呼，也不是具名函式',
    ],
    [
      'a test() that is not Playwright’s',
      (t) =>
        t.replace(
          "import { expect, test } from '@playwright/test'",
          "import { expect, test } from './support/other.mjs'"
        ),
      'shoot 的呼叫：第 7 行所在的函式不是 test 的回呼',
    ],
  ])('hero: %s → red', (_label, edit, message) => {
    const text = edit(HERO_OK)
    expect(text).not.toBe(HERO_OK)
    expect(wiring(HERO, text)).toEqual([expect.stringContaining(message)])
  })

  // Codex R17 P3: one helper awaited from two places was taken for recursion
  it('hero: a helper awaited twice through another helper is clean; a real cycle is red', () => {
    const shared = [
      "import { expect, test } from '@playwright/test'",
      "import { captureHeroPosterEvidence } from './support/heroPosterEvidence.mjs'",
      'async function expectPosterHero(hero, testInfo, fileName) {',
      '  await captureHeroPosterEvidence(hero, testInfo, fileName)',
      '}',
    ]
    const twice = [
      ...shared,
      'async function checkPosterLayouts(page, testInfo) {',
      "  await expectPosterHero(page.getByTestId('a'), testInfo, 'a.png')",
      "  await expectPosterHero(page.getByTestId('b'), testInfo, 'b.png')",
      '}',
      "test('hero', async ({ page }, testInfo) => {",
      '  await checkPosterLayouts(page, testInfo)',
      '})',
    ].join('\n')
    expect(wiring(HERO, twice)).toEqual([])
    const cycle = [
      ...shared.slice(0, 2),
      'async function expectPosterHero(hero, testInfo, fileName) {',
      '  await captureHeroPosterEvidence(hero, testInfo, fileName)',
      '  await again(hero, testInfo, fileName)',
      '}',
      'async function again(hero, testInfo, fileName) {',
      '  await expectPosterHero(hero, testInfo, fileName)',
      '}',
    ].join('\n')
    expect(wiring(HERO, cycle)).toEqual([expect.stringContaining('遞迴呼叫自己')])
  })

  it('hero: awaited directly in the test, or in test.skip / a hook, is clean', () => {
    for (const call of ['test', 'test.skip', 'test.afterEach'])
      expect(
        wiring(
          HERO,
          [
            "import { expect, test } from '@playwright/test'",
            "import { captureHeroPosterEvidence } from './support/heroPosterEvidence.mjs'",
            `${call}('hero', async ({ page }, testInfo) => {`,
            "  const hero = page.getByTestId('hero')",
            "  const fileName = 'hero.png'",
            '  await captureHeroPosterEvidence(hero, testInfo, fileName)',
            '})',
          ].join('\n')
        ),
        call
      ).toEqual([])
  })

  it.each([
    [
      'R9 M9: the spec builds its own link',
      (t) => `${t}\nconst link = (path) => ` + '`' + '[shot](../${path})' + '`',
    ],
    [
      'R13 M17: a same-named callback parameter shadows the report function',
      (t) =>
        t.replace(
          'function persist(nextRows)',
          'function persist(nextRows, persistMeasurementRows = () => {})'
        ),
    ],
    [
      'R13 M18: the spec writes the Markdown itself',
      (t) =>
        `import { writeFileSync } from 'node:fs'\n${t}\nwriteFileSync(UX21_RESULT_MD_PATH, JSON.stringify([]))`,
    ],
    [
      'the links anchored to another file',
      (t) => t.replace('markdownPath: UX21_RESULT_MD_PATH', "markdownPath: 'README.md'"),
    ],
    [
      'a spread after the fields',
      (t) => t.replace('    nextRows,\n', '    nextRows,\n    ...overrides,\n'),
    ],
    [
      'a duplicated key',
      (t) => t.replace('    nextRows,\n', "    nextRows,\n    markdownPath: 'README.md',\n"),
    ],
    [
      'an extra key',
      (t) => t.replace('    nextRows,\n', '    nextRows,\n    linkBase: ROOT_DIR,\n'),
    ],
    ['the report never written', (t) => t.replace('  persistMeasurementRows({', '  void ({')],
    [
      'the link helper used in the spec',
      (t) => `import { measurementLink } from './support/evidenceConsumers.mjs'\n${t}`,
    ],
  ])('ux: %s → red', (_label, edit) => {
    const text = edit(UX_OK)
    expect(text).not.toBe(UX_OK)
    expect(wiring(UX, text)).not.toEqual([])
  })

  // Codex R15b N2: `nextRows: []` wrote an empty table and nothing turned red
  it.each([
    [
      'R15b N2: an empty array instead of the rows',
      (t) => t.replace('    nextRows,\n', '    nextRows: [],\n'),
      '值必須就是 nextRows',
    ],
    [
      'the rows reassigned first',
      (t) => t.replace('  persistMeasurementRows({', '  nextRows = []\n  persistMeasurementRows({'),
      '函式裡另外動到 nextRows',
    ],
    [
      'the rows emptied in place',
      (t) =>
        t.replace(
          '  persistMeasurementRows({',
          '  nextRows.length = 0\n  persistMeasurementRows({'
        ),
      '函式裡另外動到 nextRows',
    ],
    [
      'the rows shadowed',
      (t) =>
        t.replace(
          '  persistMeasurementRows({',
          '  { const nextRows = [] }\n  persistMeasurementRows({'
        ),
      '函式裡另外動到 nextRows',
    ],
    [
      'rows that are not the wrapper’s parameter',
      (t) => t.replace('function persist(nextRows)', 'function persist(rows, nextRows)'),
      '第一個參數必須是 nextRows',
    ],
    [
      'another JSON path',
      (t) => t.replace('jsonPath: UX21_RESULT_JSON_PATH', "jsonPath: 'x.json'"),
      'jsonPath 必須是 UX21_RESULT_JSON_PATH',
    ],
    [
      'another phase',
      (t) => t.replace('phase: UX21_MEASUREMENT_PHASE', "phase: 'before'"),
      'phase 必須是 UX21_MEASUREMENT_PHASE',
    ],
  ])('ux: %s → red', (_label, edit, message) => {
    const text = edit(UX_OK)
    expect(text).not.toBe(UX_OK)
    expect(wiring(UX, text)).toEqual([expect.stringContaining(message)])
  })

  it('ux: a default for the rows parameter is clean', () => {
    expect(
      wiring(UX, UX_OK.replace('function persist(nextRows)', 'function persist(nextRows = [])'))
    ).toEqual([])
  })

  it('a consumer that disappeared is red until the table is updated', () => {
    expect(scanFiles(baseline().filter((file) => file.path !== UX)).violations).toEqual([
      expect.stringContaining(`CONSUMER_WIRING 的 ${UX} 不存在`),
    ])
  })
})
