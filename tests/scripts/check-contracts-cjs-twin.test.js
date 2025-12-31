// @ts-check
/**
 * Calibration for `check:contracts-cjs-twin` (Codex R12 on #1117): the CommonJS
 * operator surface is a fixed transform of the ESM authority, never a second body.
 */
import { afterEach, describe, expect, it } from 'vitest'
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { CJS_BANNER, cjsFromEsmSource } from '../../scripts/lib/contracts-cjs-from-esm.mjs'
import {
  CJS_PATH,
  ESM_PATH,
  checkContractsCjsTwin,
} from '../../scripts/check-contracts-cjs-twin.mjs'

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..')
const script = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  '../../scripts/check-contracts-cjs-twin.mjs'
)
const ESM =
  "import { z } from 'zod'\n\nconst Inner = z.string()\nexport const A = z.object({ inner: Inner })\nexport function project(x) {\n  return x\n}\n\nexport default {\n  A,\n  project,\n}\n"

/** every temp root is registered and removed in afterEach — also when the test fails (Codex R14) */
const roots = []
function cleanupRoots() {
  for (const root of roots.splice(0)) fs.rmSync(root, { recursive: true, force: true })
}
afterEach(cleanupRoots)

function makeRoot(esm, cjs) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'contracts-cjs-twin-'))
  roots.push(root)
  fs.mkdirSync(path.join(root, 'src/lib/contracts'), { recursive: true })
  fs.writeFileSync(path.join(root, ESM_PATH), esm)
  if (cjs != null) fs.writeFileSync(path.join(root, CJS_PATH), cjs)
  return root
}

describe('cjsFromEsmSource', () => {
  it('rewrites the zod import, strips export keywords, validates (does not emit) the default re-list, appends the terminated exports trailer in source order', () => {
    expect(cjsFromEsmSource(ESM)).toBe(
      `${CJS_BANNER}\n'use strict';\nconst { z } = require('zod');\n\nconst Inner = z.string()\nconst A = z.object({ inner: Inner })\nfunction project(x) {\n  return x\n}\n\nexports.A = A;\nexports.project = project;\n`
    )
  })

  it('Codex R16: semantics, not just syntax — export let / var, any reassignment of an exported binding, a default re-list that is not exactly the named exports, and a non-shorthand re-list are refused', () => {
    const head = "import { z } from 'zod'\n"
    const cases = [
      [
        'export let A = 1\n',
        /index.mjs:2: export let \(a live binding has no CommonJS snapshot\)/u,
      ],
      ['export var A = 1\n', /index.mjs:2: export var/u],
      [
        'export const A = z\nexport function bump() {\n  A = 2\n}\n',
        /reassignment of exported binding A/u,
      ],
      [
        'export function f() {}\nfunction g() {\n  f = null\n}\n',
        /reassignment of exported binding f/u,
      ],
      ['export const A = 1\nfunction g() {\n  A++\n}\n', /reassignment of exported binding A/u],
      // Codex R18: a destructuring assignment is a write too (the identifier-only scan let it
      // through and the generated CJS kept `A() === 1` while the ESM answered 2)
      [
        'export function A() {\n  return 1\n}\nexport function bump() {\n  ;({ A } = { A: () => 2 })\n}\n',
        /reassignment of exported binding A/u,
      ],
      [
        'export const A = 1\nexport function f(rows) {\n  for (A of rows) {\n  }\n}\n',
        /reassignment of exported binding A/u,
      ],
      // Codex R20: direct eval rebinds an exported binding from a string no scope analysis
      // reads — ESM `A()` answered 2 after `bump()`, the CJS snapshot still 1
      [
        "export function A() {\n  return 1\n}\nexport function bump() {\n  eval('A = () => 2')\n}\n",
        /index.mjs:6: direct eval\(\)/u,
      ],
      // Codex R20: the CommonJS wrapper's ambient names read differently in the twin
      [
        'export const A = typeof arguments\n',
        /index.mjs:2: CommonJS wrapper ambient name arguments/u,
      ],
      ['export const A = this\n', /index.mjs:2: module-level this/u],
      ['export const A = () => this\n', /index.mjs:2: module-level this/u],
      ['export const A = typeof require\n', /index.mjs:2: CommonJS wrapper ambient name require/u],
      ['export const A = typeof module\n', /index.mjs:2: CommonJS wrapper ambient name module/u],
      ['export const A = typeof exports\n', /index.mjs:2: CommonJS wrapper ambient name exports/u],
      ['export const A = __filename\n', /index.mjs:2: CommonJS wrapper ambient name __filename/u],
      [
        'export const A = () => __dirname\n',
        /index.mjs:2: CommonJS wrapper ambient name __dirname/u,
      ],
      // Codex R22: a class field's COMPUTED KEY is evaluated outside the instance — module `this`
      ['export class A {\n  [this.x] = 1\n}\n', /index.mjs:3: module-level this/u],
      // Codex R22: a module-scope BINDING named like a wrapper name collides with the wrapper
      // (`const exports` redeclares the parameter; a hoisted local `require` shadows the header's)
      [
        'export const exports = { tag: 1 }\n',
        /index.mjs:2: module-scope binding named like a CommonJS wrapper name: exports/u,
      ],
      [
        'function require() {\n  return 1\n}\nexport const A = z.string()\n',
        /index.mjs:2: module-scope binding named like a CommonJS wrapper name: require/u,
      ],
      [
        'export function module() {}\n',
        /index.mjs:2: module-scope binding named like a CommonJS wrapper name: module/u,
      ],
      [
        'class __dirname {}\nexport const A = 1\n',
        /index.mjs:2: module-scope binding named like a CommonJS wrapper name: __dirname/u,
      ],
      [
        'var __filename = 1\nexport const A = 1\n',
        /index.mjs:2: module-scope binding named like a CommonJS wrapper name: __filename/u,
      ],
      [
        'export const A = 1\nexport const B = 2\nexport default {\n  A,\n}\n',
        /default export re-list \[A\] is not the named exports \[A,B\]/u,
      ],
      [
        'export const A = 1\nexport default {\n  A: A,\n}\n',
        /re-list must be shorthand identifiers only/u,
      ],
    ]
    for (const [body, pattern] of cases)
      expect(() => cjsFromEsmSource(head + body)).toThrow(pattern)
    // an assignment to a NON-exported binding is fine, and so is an INNER binding that
    // happens to share the name (Codex R18: resolved by scope, not by spelling)
    expect(
      cjsFromEsmSource(head + 'let n = 0\nexport function bump() {\n  n += 1\n  return n\n}\n')
    ).toContain('exports.bump = bump;')
    expect(
      cjsFromEsmSource(
        head +
          'export function A() {\n  function inner() {\n    let A = 0\n    A++\n    return A\n  }\n  return inner\n}\n'
      )
    ).toContain('exports.A = A;')
    // Codex R20 positive controls: a function's OWN `arguments` / `this`, a class static
    // block's `this`, a class field's `this`, and an indirect `(0, eval)` (global scope,
    // cannot reach module bindings) — none is a wrapper ambient name
    expect(
      cjsFromEsmSource(
        head +
          "export function count() {\n  return arguments.length + (this ? 1 : 0)\n}\nexport class K {\n  static {\n    this.x = 1\n  }\n  y = this.constructor.x\n}\nexport const g = (0, eval)('1')\n"
      )
    ).toContain('exports.count = count;')
    // an inner function-scoped `require` (a parameter) is a binding of this file, not the wrapper's
    expect(
      cjsFromEsmSource(head + 'export function load(require) {\n  return require\n}\n')
    ).toContain('exports.load = load;')
    // Codex R22 boundary matrix: a field INITIALIZER's `this`, a plain getter's `this` and a
    // computed METHOD key that does not touch `this` all stay allowed
    expect(
      cjsFromEsmSource(
        head +
          "export class K {\n  x = this\n  get y() {\n    return this\n  }\n  ['z' + 1]() {\n    return 1\n  }\n}\n"
      )
    ).toContain('exports.K = K;')
  })

  it('refuses any other module syntax and an ESM that exports nothing', () => {
    expect(() => cjsFromEsmSource("import x from './x.mjs'\nexport const A = 1\n")).toThrow(
      /unsupported module syntax at index.mjs:1/u
    )
    expect(() =>
      cjsFromEsmSource("import { z } from 'zod'\nexport const A = 1\nexport { A as B }\n")
    ).toThrow(/unsupported module syntax at index.mjs:3/u)
    expect(() => cjsFromEsmSource("import { z } from 'zod'\nconst A = 1\n")).toThrow(
      /exports nothing/u
    )
    expect(() => cjsFromEsmSource('export const A = 1\n')).toThrow(/exactly one `import/u)
  })

  it('the allowed subset is decided by the parser (Codex R14): a compound export, import.meta, top-level await, export *, import(), a second zod import and a non-object default are refused; an await inside a function is not', () => {
    const head = "import { z } from 'zod'\n"
    const cases = [
      ['export const A = 1, B = 2\n', /index.mjs:2: compound export \(2 declarators\)/u],
      ['export const { A } = z\n', /index.mjs:2: destructured export/u],
      ['export const A = import.meta.url\n', /index.mjs:2: import.meta/u],
      ['export const A = await z\n', /index.mjs:2: top-level await/u],
      ["export * from './x.mjs'\n", /index.mjs:2: export \* from/u],
      ["export const A = import('./x.mjs')\n", /index.mjs:2: dynamic import\(\)/u],
      // a second zod import redeclares `z`: the parser itself refuses it
      ["import { z } from 'zod'\nexport const A = 1\n", /does not parse/u],
      [
        'export const A = 1\nexport default A\n',
        /index.mjs:3: default export that is not the object re-list/u,
      ],
      ['export const A = 1\nexport const A = 2\n', /does not parse/u],
    ]
    for (const [body, pattern] of cases)
      expect(() => cjsFromEsmSource(head + body)).toThrow(pattern)
    // a compound `const` that is NOT exported is fine, and an await inside a function is fine
    expect(
      cjsFromEsmSource(
        head + 'const A = 1,\n  B = 2\nexport async function f() {\n  return await z\n}\n'
      )
    ).toBe(
      `${CJS_BANNER}\n'use strict';\nconst { z } = require('zod');\nconst A = 1,\n  B = 2\nasync function f() {\n  return await z\n}\n\nexports.f = f;\n`
    )
  })
})

describe('check:contracts-cjs-twin', () => {
  it('is green only when the CJS file IS the transform; a hand edit in either file is red; the CLI exit says so from outside', () => {
    const good = makeRoot(ESM, cjsFromEsmSource(ESM))
    expect(checkContractsCjsTwin(good).ok).toBe(true)
    expect(
      spawnSync(process.execPath, [script, '--root', good], { encoding: 'utf8' })
    ).toMatchObject({
      status: 0,
    })

    // a transform-callback drift in the CJS body (Codex R12's mutation shape)
    const drifted = makeRoot(ESM, cjsFromEsmSource(ESM).replace('return x', 'return x.slice(0, 2)'))
    expect(checkContractsCjsTwin(drifted).ok).toBe(false)
    const red = spawnSync(process.execPath, [script, '--root', drifted], { encoding: 'utf8' })
    expect(red.status).toBe(1)
    expect(red.stdout).toMatch(/FAIL · src\/lib\/contracts\/index\.js is not the transform/u)

    // the ESM changed and the CJS was not regenerated
    const stale = makeRoot(ESM.replace('z.string()', 'z.string().min(2)'), cjsFromEsmSource(ESM))
    expect(checkContractsCjsTwin(stale).ok).toBe(false)

    // --write regenerates and the check is green again
    const written = spawnSync(process.execPath, [script, '--root', stale, '--write'], {
      encoding: 'utf8',
    })
    expect(written.status).toBe(0)
    expect(checkContractsCjsTwin(stale).ok).toBe(true)
  })

  it('a MISSING generated file is red (not a crash) and --write regenerates it from the authority alone (Codex R14: the check read the generated file first, so a deleted index.js could not be rebuilt)', () => {
    const missing = makeRoot(ESM, null)
    expect(checkContractsCjsTwin(missing)).toMatchObject({ ok: false, actual: null })
    const red = spawnSync(process.execPath, [script, '--root', missing], { encoding: 'utf8' })
    expect(red.status).toBe(1)
    expect(red.stdout).toMatch(/FAIL · src\/lib\/contracts\/index\.js is missing/u)
    const written = spawnSync(process.execPath, [script, '--root', missing, '--write'], {
      encoding: 'utf8',
    })
    expect(written.status).toBe(0)
    expect(fs.readFileSync(path.join(missing, CJS_PATH), 'utf8')).toBe(cjsFromEsmSource(ESM))
    expect(checkContractsCjsTwin(missing).ok).toBe(true)
  })

  it('an authority the transform cannot express is red in BOTH modes from outside — nothing is written', () => {
    const bad = makeRoot("import { z } from 'zod'\nexport const A = 1, B = z\n", null)
    const red = spawnSync(process.execPath, [script, '--root', bad], { encoding: 'utf8' })
    expect(red.status).toBe(1)
    expect(red.stdout).toMatch(
      /FAIL · \[contracts-cjs-twin\] unsupported module syntax at index.mjs:2: compound export/u
    )
    const write = spawnSync(process.execPath, [script, '--root', bad, '--write'], {
      encoding: 'utf8',
    })
    expect(write.status).toBe(1)
    expect(fs.existsSync(path.join(bad, CJS_PATH))).toBe(false)
  })

  it('Codex R16: the two modules EXECUTE the same — an ESM whose next statement starts with `(` right after the import runs in both formats and exposes the same named surface (the generated require is terminated)', () => {
    const esm =
      "import { z } from 'zod'\n;(function () {})()\nexport const A = z.string()\nexport function project(x) {\n  return x\n}\nexport default {\n  A,\n  project,\n}\n".replace(
        '\n;(function',
        '\n(function'
      )
    const cjs = cjsFromEsmSource(esm)
    expect(cjs).toContain("const { z } = require('zod');\n(function () {})()")
    const root = makeRoot(esm, cjs)
    // both modules resolve `zod` from this repo
    fs.symlinkSync(path.resolve(repoRoot, 'node_modules'), path.join(root, 'node_modules'), 'dir')
    const esmRun = spawnSync(
      process.execPath,
      [
        '--input-type=module',
        '-e',
        `import * as m from '${path.join(root, ESM_PATH)}'; process.stdout.write(Object.keys(m).filter((k) => k !== 'default').sort().join(','))`,
      ],
      { cwd: root, encoding: 'utf8' }
    )
    const cjsRun = spawnSync(
      process.execPath,
      [
        '-e',
        `const m = require('${path.join(root, CJS_PATH)}'); process.stdout.write(Object.keys(m).sort().join(','))`,
      ],
      { cwd: root, encoding: 'utf8' }
    )
    expect([esmRun.status, esmRun.stderr]).toEqual([0, ''])
    expect([cjsRun.status, cjsRun.stderr]).toEqual([0, ''])
    expect(cjsRun.stdout).toBe(esmRun.stdout)
    expect(cjsRun.stdout).toBe('A,project')
  })

  // Codex R22 on #1117: dynamic claims are witnessed from OUTSIDE the module — the two
  // formats are executed in child processes and compared, not only their bytes
  const runModule = (root, file, expression, { esm }) =>
    spawnSync(
      process.execPath,
      esm
        ? [
            '--input-type=module',
            '-e',
            `import * as m from '${path.join(root, file)}'; process.stdout.write(String(${expression}))`,
          ]
        : [
            '-e',
            `const m = require('${path.join(root, file)}'); process.stdout.write(String(${expression}))`,
          ],
      { cwd: root, encoding: 'utf8' }
    )
  const withZod = (root) =>
    fs.symlinkSync(path.resolve(repoRoot, 'node_modules'), path.join(root, 'node_modules'), 'dir')

  it("Codex R22: `'use strict'` is a runtime fact — a bare call inside an exported function sees `undefined` as `this` in BOTH formats (the sloppy CommonJS wrapper would hand it globalThis)", () => {
    const esm =
      "import { z } from 'zod'\nexport function bareThis() {\n  return this\n}\nexport const A = z.string()\n"
    const cjs = cjsFromEsmSource(esm)
    expect(cjs).toContain("'use strict';")
    const root = makeRoot(esm, cjs)
    withZod(root)
    const esmRun = runModule(root, ESM_PATH, '(0, m.bareThis)() === undefined', { esm: true })
    const cjsRun = runModule(root, CJS_PATH, '(0, m.bareThis)() === undefined', { esm: false })
    expect([esmRun.status, esmRun.stderr, esmRun.stdout]).toEqual([0, '', 'true'])
    expect([cjsRun.status, cjsRun.stderr, cjsRun.stdout]).toEqual([0, '', 'true'])
    // a BARE call (`(0, f)()`, no receiver — `m.f()` would hand the namespace as `this`)
    // the counter-witness: the same CJS WITHOUT the directive answers differently
    const sloppy = makeRoot(esm, cjs.replace("'use strict';\n", ''))
    withZod(sloppy)
    const sloppyRun = runModule(sloppy, CJS_PATH, '(0, m.bareThis)() === undefined', { esm: false })
    expect([sloppyRun.status, sloppyRun.stdout]).toEqual([0, 'false'])
  })

  it('Codex R22: the two refused shapes really diverge — the ESM of a computed-key class field fails at load while a naive CJS would load; an ESM that declares `exports` loads while its CJS could not — so no twin is generated for either', () => {
    // computed class-field key: `this` is the module's (undefined) → TypeError in ESM
    const computedKey =
      "import { z } from 'zod'\nexport class A {\n  [this.x] = 1\n}\nexport const B = z.string()\n"
    expect(() => cjsFromEsmSource(computedKey)).toThrow(/module-level this/u)
    const root = makeRoot(computedKey, null)
    withZod(root)
    const esmRun = runModule(root, ESM_PATH, 'Object.keys(m).length', { esm: true })
    expect(esmRun.status).not.toBe(0)
    expect(esmRun.stderr).toMatch(/TypeError: Cannot read properties of undefined/u)
    // `export const exports`: legal ESM (loads), impossible CJS (redeclares the wrapper parameter)
    const declaresExports =
      "import { z } from 'zod'\nexport const exports = { tag: 1 }\nexport const B = z.string()\n"
    expect(() => cjsFromEsmSource(declaresExports)).toThrow(/wrapper name: exports/u)
    const root2 = makeRoot(declaresExports, null)
    withZod(root2)
    const esmRun2 = runModule(root2, ESM_PATH, 'm.exports.tag', { esm: true })
    expect([esmRun2.status, esmRun2.stdout]).toEqual([0, '1'])
    // and the naive CJS the pre-R22 transform would have written cannot even load
    const naiveCjs = `${CJS_BANNER}\n'use strict';\nconst { z } = require('zod');\nconst exports = { tag: 1 }\nconst B = z.string()\n\nexports.exports = exports;\nexports.B = B;\n`
    fs.writeFileSync(path.join(root2, CJS_PATH), naiveCjs)
    // (on this Node the wrapper accepts the redeclaration and the trailer then writes to the
    // LOCAL `exports`, so the module surface is empty — a different failure than a SyntaxError,
    // the same divergence: the ESM answers 1, the naive CJS cannot)
    const cjsRun2 = runModule(root2, CJS_PATH, 'm.exports.tag', { esm: false })
    expect(cjsRun2.status).not.toBe(0)
    expect(cjsRun2.stdout).not.toBe('1')
    expect(cjsRun2.stderr).toMatch(/TypeError|SyntaxError/u)
  })

  it('cleanupRoots removes every registered root (the helper the afterEach hook calls)', () => {
    const root = makeRoot(ESM, null)
    expect(fs.existsSync(root)).toBe(true)
    cleanupRoots()
    expect(fs.existsSync(root)).toBe(false)
  })

  it('Codex R16: the registry + afterEach pattern removes a root when the test body THROWS — observed from outside through a child vitest that fails on purpose', () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'contracts-cjs-twin-witness-'))
    roots.push(root)
    fs.symlinkSync(path.resolve(repoRoot, 'node_modules'), path.join(root, 'node_modules'), 'dir')
    const marker = path.join(root, 'child-root.txt')
    fs.writeFileSync(
      path.join(root, 'w.test.mjs'),
      [
        "import fs from 'node:fs'",
        "import os from 'node:os'",
        "import path from 'node:path'",
        "import { afterEach, it } from 'vitest'",
        'const roots = []',
        'afterEach(() => {',
        '  for (const r of roots.splice(0)) fs.rmSync(r, { recursive: true, force: true })',
        '})',
        "it('fails on purpose after registering a temp root', () => {",
        "  const r = fs.mkdtempSync(path.join(os.tmpdir(), 'twin-child-'))",
        '  roots.push(r)',
        `  fs.writeFileSync(${JSON.stringify(marker)}, r)`,
        "  throw new Error('deliberate')",
        '})',
        '',
      ].join('\n')
    )
    const child = spawnSync(
      process.execPath,
      [
        path.resolve(repoRoot, 'node_modules/vitest/vitest.mjs'),
        'run',
        '--root',
        root,
        '--dir',
        root,
        'w.test.mjs',
      ],
      { cwd: root, encoding: 'utf8', env: { ...process.env, CI: '1' } }
    )
    expect(child.status, child.stdout + child.stderr).toBe(1)
    const childRoot = fs.readFileSync(marker, 'utf8')
    expect(childRoot).toMatch(/twin-child-/u)
    expect(fs.existsSync(childRoot)).toBe(false)
  })

  it('the real tree is green', () => {
    expect(checkContractsCjsTwin(process.cwd()).ok).toBe(true)
  })
})
