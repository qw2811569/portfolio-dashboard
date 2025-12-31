// @ts-check
// #18 R20 (decision 2026-10-03-e2e-evidence-output, D6): the screenshot chokepoint, unit level. The behaviour in a real
// browser — every way of reaching the method refused for a protected path — is observed from outside by
// scripts/e2e-evidence-witness.mjs; this file locks the wrapper itself and the options rule.
import { spawnSync } from 'node:child_process'
import { copyFileSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import {
  AUDITED_PLAYWRIGHT_CORE,
  CHOKEPOINT_CLASSES,
  guardedScreenshotOptions,
  installScreenshotChokepoint,
  isChokepointInstalled,
} from '../e2e/support/screenshotChokepoint.mjs'

const require = createRequire(import.meta.url)
const coreDir = path.dirname(require.resolve('playwright-core/package.json'))
// written here, not taken from the module under test: a shortened CHOKEPOINT_CLASSES must not shorten this test too
const CLASSES = [
  ['page.js', 'Page'],
  ['locator.js', 'Locator'],
  ['elementHandle.js', 'ElementHandle'],
]
const prototypes = CLASSES.map(
  ([file, name]) => require(path.join(coreDir, 'lib', 'client', file))[name].prototype
)

// the fields each class reads off the options in playwright-core 1.59.1 (lib/client/page.js:462-476,
// elementHandle.js:150-162, locator.js:239-241), written here from that source — not taken from the module under test
const PAGE_READS = ['mask', 'timeout', 'type', 'path']
const LOCATOR_READS = ['mask', 'timeout']

/** where each field sits in a snapshot: on the snapshot itself (what `{ ...options }` copies) or on its prototype */
const layout = (snapshot) => ({
  own: { ...snapshot },
  behind: { ...Object.getPrototypeOf(snapshot) },
})

let outside = ''
afterEach(() => {
  if (outside) rmSync(outside, { recursive: true, force: true })
  outside = ''
})

describe('screenshot chokepoint', () => {
  it('wraps screenshot on Page, Locator and ElementHandle — the classes the runner uses — once', () => {
    expect(CHOKEPOINT_CLASSES.map(([, name]) => name)).toEqual(['Page', 'Locator', 'ElementHandle'])
    for (const proto of prototypes) expect(isChokepointInstalled(proto)).toBe(true)
    const before = prototypes.map((proto) => proto.screenshot)
    expect(installScreenshotChokepoint()).toEqual(prototypes)
    expect(prototypes.map((proto) => proto.screenshot)).toEqual(before)
  })

  it('the wrapper cannot be reassigned or redefined', () => {
    for (const proto of prototypes) {
      const descriptor = Object.getOwnPropertyDescriptor(proto, 'screenshot')
      expect(descriptor).toMatchObject({ writable: false, configurable: false })
      expect(() => {
        proto.screenshot = async () => 'bypass'
      }).toThrow(TypeError)
      expect(Reflect.defineProperty(proto, 'screenshot', { value: async () => 'bypass' })).toBe(
        false
      )
    }
  })

  it.each(prototypes.map((proto, index) => [CLASSES[index][1], proto]))(
    '%s#screenshot refuses a protected path before Playwright is touched',
    async (_name, proto) => {
      // `this` is not a real page: the guard must refuse before the original method ever runs
      await expect(proto.screenshot.call({}, { path: 'docs/chokepoint-unit.png' })).rejects.toThrow(
        /evidence-output/u
      )
    }
  )

  it('options without a path come back as a plain copy; a path is guarded, wherever it points', () => {
    for (const options of [undefined, null]) expect(guardedScreenshotOptions(options)).toBe(options)
    for (const options of [{}, { fullPage: true }, { path: undefined }]) {
      const copy = guardedScreenshotOptions(options)
      expect(copy).toEqual({ ...options })
      expect(copy).not.toBe(options)
    }
    expect(() => guardedScreenshotOptions({ path: 'docs/x.png' })).toThrow(/evidence-output/u)
    expect(() => guardedScreenshotOptions({ path: 'tests/e2e/snapshots/chromium/x.png' })).toThrow(
      /evidence-output/u
    )
    expect(() => guardedScreenshotOptions({ path: 42 })).toThrow(TypeError)
    outside = mkdtempSync(path.join(os.tmpdir(), 'chokepoint-unit-'))
    const target = path.join(outside, 'shots', 'ok.png')
    expect(guardedScreenshotOptions({ path: target, fullPage: true })).toEqual({
      path: target,
      fullPage: true,
    })
  })

  // Codex R21 F1: a path on the options' PROTOTYPE — Page and ElementHandle write to it, so it must be checked
  it('a path inherited from the prototype is checked where the class writes it, dropped where it does not', () => {
    const inherited = Object.create({ path: 'docs/inherited.png' })
    inherited.fullPage = true
    expect(() => guardedScreenshotOptions(inherited, PAGE_READS)).toThrow(/evidence-output/u)
    // Locator spreads the options first: an inherited path is not written, and the copy carries none
    expect(layout(guardedScreenshotOptions(inherited, LOCATOR_READS))).toEqual({
      own: { fullPage: true },
      behind: {},
    })
    outside = mkdtempSync(path.join(os.tmpdir(), 'chokepoint-unit-'))
    const legit = path.join(outside, 'inherited-ok.png')
    // the checked path goes back where it was: behind, so `{ ...options }` still leaves it out
    expect(layout(guardedScreenshotOptions(Object.create({ path: legit }), PAGE_READS))).toEqual({
      own: {},
      behind: { path: legit },
    })
  })

  it.each([
    ['Page', 0],
    ['ElementHandle', 2],
  ])(
    '%s#screenshot refuses a protected path it would inherit, before Playwright is touched',
    async (_name, index) => {
      await expect(
        prototypes[index].screenshot.call(
          {},
          Object.create({ path: 'docs/chokepoint-inherited.png' })
        )
      ).rejects.toThrow(/evidence-output/u)
    }
  )

  // Codex R21 F2: why the bootstrap boundary matters — a reference taken BEFORE the wrapper exists stays the original.
  // A fresh Node process takes it, then loads the chokepoint; the gate's rule 5 keeps the chokepoint and the guard from
  // importing anything that could do this.
  it('a reference taken before the chokepoint loads keeps the unwrapped method (the precondition rule 5 protects)', () => {
    const script = [
      "import { createRequire } from 'node:module'",
      "import { dirname, join } from 'node:path'",
      'const require = createRequire(import.meta.url)',
      "const coreDir = dirname(require.resolve('playwright-core/package.json'))",
      "const { Page } = require(join(coreDir, 'lib', 'client', 'page.js'))",
      'const early = Page.prototype.screenshot',
      `await import(${JSON.stringify(path.resolve('tests/e2e/support/screenshotChokepoint.mjs'))})`,
      'const late = Page.prototype.screenshot',
      'console.log(JSON.stringify({ changed: early !== late, earlyIsWrapper: early === late }))',
    ].join('\n')
    const run = spawnSync(process.execPath, ['--input-type=module', '-e', script], {
      cwd: process.cwd(),
      encoding: 'utf8',
    })
    expect(run.status, run.stderr).toBe(0)
    expect(JSON.parse(run.stdout.trim())).toEqual({ changed: true, earlyIsWrapper: false })
  })

  it('the field lists are the ones read from 1.59.1, and another playwright-core version is refused', () => {
    expect(AUDITED_PLAYWRIGHT_CORE).toBe('1.59.1')
    expect(require('playwright-core/package.json').version).toBe(AUDITED_PLAYWRIGHT_CORE)
    expect(CHOKEPOINT_CLASSES.map(([file, name, reads]) => [file, name, [...reads]])).toEqual([
      ['page.js', 'Page', PAGE_READS],
      ['locator.js', 'Locator', LOCATOR_READS],
      ['elementHandle.js', 'ElementHandle', PAGE_READS],
    ])
  })

  // Codex R23 N1: an inherited / non-enumerable mask, type or timeout is read by the original method, so the snapshot
  // keeps it — dropping it unmasked a screenshot, turned a JPEG into a PNG and changed the timeout
  it.each([
    ['inherited', (fields) => Object.create(fields)],
    [
      'non-enumerable',
      (fields) =>
        Object.defineProperties(
          {},
          Object.fromEntries(
            Object.entries(fields).map(([key, value]) => [key, { value, enumerable: false }])
          )
        ),
    ],
  ])('%s mask, type and timeout reach the method as the class reads them', (_label, make) => {
    const mask = [{ fake: 'locator' }]
    const options = make({ mask, type: 'jpeg', timeout: 50 })
    const page = guardedScreenshotOptions(options, PAGE_READS)
    // readable as the class reads them, but not own fields: Playwright's spread still leaves them out (R25 N5)
    expect([page.mask, page.type, page.timeout]).toEqual([mask, 'jpeg', 50])
    expect(layout(page)).toEqual({ own: {}, behind: { mask, type: 'jpeg', timeout: 50 } })
    // Locator reads mask and timeout itself; type it spreads, and an inherited one never took effect
    expect(layout(guardedScreenshotOptions(options, LOCATOR_READS))).toEqual({
      own: {},
      behind: { mask, timeout: 50 },
    })
  })

  // Codex R25 N5: Playwright picks the format by an OWN type first, then the path's extension, then an inherited type
  // (determineScreenshotType). An inherited type promoted to an own field turned a .png path into a JPEG.
  it('an own type stays own, an inherited type stays behind the path', () => {
    outside = mkdtempSync(path.join(os.tmpdir(), 'chokepoint-unit-'))
    const png = path.join(outside, 'shot.png')
    const ownType = guardedScreenshotOptions({ path: png, type: 'jpeg' }, PAGE_READS)
    expect(layout(ownType)).toEqual({ own: { path: png, type: 'jpeg' }, behind: {} })
    const inheritedType = Object.create({ type: 'jpeg' })
    inheritedType.path = png
    expect(layout(guardedScreenshotOptions(inheritedType, PAGE_READS))).toEqual({
      own: { path: png },
      behind: { type: 'jpeg' },
    })
  })

  // Codex R27 N6: the other direction — an inherited `png` default must stay behind a `.jpg` path
  it('an inherited png type stays behind a .jpg path', () => {
    outside = mkdtempSync(path.join(os.tmpdir(), 'chokepoint-unit-'))
    const jpg = path.join(outside, 'shot.jpg')
    const options = Object.create({ type: 'png' })
    options.path = jpg
    expect(layout(guardedScreenshotOptions(options, PAGE_READS))).toEqual({
      own: { path: jpg },
      behind: { type: 'png' },
    })
  })

  // Codex R23 N4: a callable property bag carrying a path went through unchecked
  it('a callable property bag is a property bag: copied, and its path guarded', () => {
    const bag = Object.assign(function defaults() {}, { path: 'docs/callable.png', fullPage: true })
    expect(() => guardedScreenshotOptions(bag, PAGE_READS)).toThrow(/evidence-output/u)
    const noPath = Object.assign(function defaults() {}, { fullPage: true })
    const copy = guardedScreenshotOptions(noPath, PAGE_READS)
    expect(copy).toEqual({ fullPage: true })
    expect(typeof copy).toBe('object')
  })

  // Codex R25 V2/V3: the version refusal, in a fresh process against a playwright-core whose package says another
  // version — refused before any prototype is touched; the same harness with 1.59.1 installs (so the refusal is not
  // the harness failing)
  it.each([
    ['another version', '9.9.9', false],
    ['the audited version', '1.59.1', true],
  ])('a fresh process with %s of playwright-core: %s', (_label, version, installs) => {
    outside = mkdtempSync(path.join(os.tmpdir(), 'chokepoint-version-'))
    const fakeCore = path.join(outside, 'node_modules', 'playwright-core')
    mkdirSync(fakeCore, { recursive: true })
    writeFileSync(
      path.join(fakeCore, 'package.json'),
      JSON.stringify({ name: 'playwright-core', version })
    )
    symlinkSync(path.join(coreDir, 'lib'), path.join(fakeCore, 'lib'))
    const support = path.join(outside, 'tests', 'e2e', 'support')
    mkdirSync(support, { recursive: true })
    for (const file of ['screenshotChokepoint.mjs', 'evidenceOutput.mjs'])
      copyFileSync(path.resolve('tests/e2e/support', file), path.join(support, file))
    const script = [
      "import { createRequire } from 'node:module'",
      `const require = createRequire(${JSON.stringify(path.join(support, 'x.mjs'))})`,
      "const MARK = Symbol.for('jcv.e2e-evidence.screenshot-chokepoint')",
      "const lib = require.resolve('playwright-core/package.json').replace(/package\\.json$/, 'lib/client/')",
      "const names = [['page.js', 'Page'], ['locator.js', 'Locator'], ['elementHandle.js', 'ElementHandle']]",
      'const protos = names.map(([file, name]) => require(lib + file)[name].prototype)',
      // Codex R27 V4: a refusal must leave the methods exactly as they were — not only unmarked
      "const before = protos.map((proto) => Object.getOwnPropertyDescriptor(proto, 'screenshot'))",
      'const keys = (proto) => Reflect.ownKeys(proto).map(String).sort().join("|")',
      'const keysBefore = protos.map(keys)',
      'let error = null',
      `try { await import(${JSON.stringify(path.join(support, 'screenshotChokepoint.mjs'))}) } catch (e) { error = e.message }`,
      'const marked = protos.map((proto) => Object.hasOwn(proto, MARK))',
      "const after = protos.map((proto) => Object.getOwnPropertyDescriptor(proto, 'screenshot'))",
      'const untouched = before.map((descriptor, i) => descriptor.value === after[i].value && descriptor.writable === after[i].writable && descriptor.configurable === after[i].configurable && descriptor.enumerable === after[i].enumerable)',
      'const sameKeys = protos.map((proto, i) => keys(proto) === keysBefore[i])',
      'console.log(JSON.stringify({ error, marked, untouched, sameKeys }))',
    ].join('\n')
    const run = spawnSync(process.execPath, ['--input-type=module', '-e', script], {
      cwd: outside,
      encoding: 'utf8',
    })
    expect(run.status, run.stderr).toBe(0)
    const result = JSON.parse(run.stdout.trim())
    if (installs)
      expect(result).toEqual({
        error: null,
        marked: [true, true, true],
        untouched: [false, false, false],
        sameKeys: [false, false, false],
      })
    else
      expect(result).toEqual({
        error: expect.stringMatching(
          /playwright-core is 9\.9\.9, the wrapper was audited against 1\.59\.1/u
        ),
        marked: [false, false, false],
        untouched: [true, true, true],
        sameKeys: [true, true, true],
      })
  })

  it('the value checked is the value written: a getter is read once', () => {
    outside = mkdtempSync(path.join(os.tmpdir(), 'chokepoint-unit-'))
    const legit = path.join(outside, 'first.png')
    let reads = 0
    const options = {
      get path() {
        reads += 1
        return reads === 1 ? legit : 'docs/second-read.png'
      },
    }
    const copy = guardedScreenshotOptions(options)
    expect(reads).toBe(1)
    expect(copy).toEqual({ path: legit })
    expect(Object.getOwnPropertyDescriptor(copy, 'path')).toMatchObject({
      value: legit,
      writable: true,
    })
  })
})
