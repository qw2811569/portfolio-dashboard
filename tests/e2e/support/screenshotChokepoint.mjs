// @ts-check
// #18 R20 (decision 2026-10-03-e2e-evidence-output, D6): the one place every screenshot with a path goes through.
//
// The static gate kept answering "can this code reach Page#screenshot without the guard?" one spelling at a time — a
// name in a variable, a constant in a shared module, an object key, a method taken off and `.call`ed, a module loaded
// through a renamed `createRequire` (Codex R11 → R17c, the same class six times). In JavaScript that question has no
// closed answer. So the screenshot method itself is wrapped: Page, Locator and ElementHandle — the Playwright client
// classes whose instances take screenshots — run `guardScreenshotOptions` on any call that writes a file, however the
// caller got hold of the method. Every Playwright config imports this module FIRST; this module loads nothing but Node
// built-ins, the guard and the three client classes, and the guard loads nothing but Node built-ins — no loader of its
// own (scripts/check-e2e-evidence-output.mjs holds both — Codex R21 F2, R23 N2/N3: a module evaluated before the wrapper
// could keep the original method).
//
// What it does NOT cover (decision D6): Playwright's other public outputs — toHaveScreenshot's own baseline writing (D2
// keeps that flow), tracing.stop({ path }), video.saveAs(), page.screencast, and the runner's automatic trace / video
// on failure. Those are not screenshot calls. And a reference to the original method taken before this module ran is not
// wrapped — the bootstrap boundary is what keeps that from happening.
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { dirname, join } from 'node:path'

import { guardScreenshotOptions } from './evidenceOutput.mjs'

const require = createRequire(import.meta.url)
const MARK = Symbol.for('jcv.e2e-evidence.screenshot-chokepoint')

/**
 * The playwright-core version whose client source the field lists below were read from. Another version may read other
 * fields, or read them differently; the wrapper refuses to run until someone re-reads lib/client/{page,locator,
 * elementHandle}.js and updates both.
 */
export const AUDITED_PLAYWRIGHT_CORE = '1.59.1'

/**
 * The client classes whose instances take screenshots: [file under lib/client, export name, the option fields its
 * screenshot reads straight off the object (so inherited, non-enumerable or getter values count)]. From 1.59.1:
 * Page / ElementHandle read `mask`, `timeout`, `type` (determineScreenshotType) and `path` (where the file goes);
 * Locator reads `mask` and `timeout` and spreads the rest into ElementHandle#screenshot — which drops an inherited
 * `type` or `path`, so it never wrote one (Codex R21 F1, R23 N1).
 */
export const CHOKEPOINT_CLASSES = Object.freeze([
  ['page.js', 'Page', Object.freeze(['mask', 'timeout', 'type', 'path'])],
  ['locator.js', 'Locator', Object.freeze(['mask', 'timeout'])],
  ['elementHandle.js', 'ElementHandle', Object.freeze(['mask', 'timeout', 'type', 'path'])],
])

/**
 * The options the original method receives, every field read ONCE (Codex R21 F1 — the value checked is the value the
 * method then uses) and laid out so the method sees exactly what it would have seen (R25 N5): the own enumerable fields
 * on the snapshot itself, as Playwright's own spread copies them; each field the class reads straight off the object
 * that was NOT an own enumerable one (inherited, non-enumerable, a getter) on the snapshot's prototype — still readable
 * as `options.type`, still left out of `{ ...options }`. That keeps Playwright's order of precedence: an own `type`
 * wins, otherwise the path's extension, otherwise an inherited `type` (determineScreenshotType). Promoting an inherited
 * `type` to an own field turned a `.png` path into a JPEG. A callable property bag is a property bag too (R23 N4). A
 * path, wherever it sits, goes through the guard, which refuses a protected final path and a non-string alike; the
 * checked value goes back to the same layer.
 * @param {unknown} options
 * @param {readonly string[]} [reads] the fields the class reads off the object (default: Page's)
 */
export function guardedScreenshotOptions(options, reads = CHOKEPOINT_CLASSES[0][2]) {
  if (options === null || (typeof options !== 'object' && typeof options !== 'function'))
    return options
  /** @type {Record<string, unknown>} */
  const own = { ...options }
  /** @type {Record<string, unknown>} */
  const behind = {}
  for (const key of reads)
    if (!Object.hasOwn(own, key)) {
      const value = /** @type {Record<string, unknown>} */ (options)[key]
      if (value !== undefined) behind[key] = value
    }
  const snapshot = Object.assign(Object.create(behind), own)
  const layer = Object.hasOwn(own, 'path') ? own : behind
  if (layer.path === undefined) return snapshot
  const { path } = guardScreenshotOptions({ path: layer.path })
  if (layer === own) snapshot.path = path
  else behind.path = path
  return snapshot
}

/**
 * Refuse to wrap anything on a playwright-core whose client source the field lists were not read from (R24; R25 V2:
 * this is checked before any prototype is touched, so a refused version leaves none half-wrapped).
 * @param {unknown} version
 */
export function assertAuditedPlaywrightCore(version) {
  if (version !== AUDITED_PLAYWRIGHT_CORE)
    throw new Error(
      `[screenshot-chokepoint] playwright-core is ${version}, the wrapper was audited against ${AUDITED_PLAYWRIGHT_CORE}: re-read lib/client/{page,locator,elementHandle}.js, update CHOKEPOINT_CLASSES and AUDITED_PLAYWRIGHT_CORE`
    )
}

/**
 * Wrap `screenshot` on the three prototypes, once. The classes come from playwright-core's own files: its package
 * exports hide lib/client, so they are required by absolute path, which is the same module instance the runner uses
 * (CommonJS caches by file name). The wrapper cannot be reassigned or redefined.
 * @returns {object[]} the prototypes now wrapped
 */
export function installScreenshotChokepoint() {
  const manifest = require.resolve('playwright-core/package.json')
  const coreDir = dirname(manifest)
  assertAuditedPlaywrightCore(JSON.parse(readFileSync(manifest, 'utf8')).version)
  return CHOKEPOINT_CLASSES.map(([file, name, reads]) => {
    const proto = require(join(coreDir, 'lib', 'client', file))[name]?.prototype
    if (typeof proto?.screenshot !== 'function')
      throw new Error(
        `[screenshot-chokepoint] playwright-core lib/client/${file} has no ${name}.prototype.screenshot — refusing to run without the guard`
      )
    if (!Object.hasOwn(proto, MARK)) {
      const original = proto.screenshot
      Object.defineProperty(proto, 'screenshot', {
        value: async function screenshot(/** @type {unknown} */ options) {
          return original.call(this, guardedScreenshotOptions(options, reads))
        },
        writable: false,
        configurable: false,
        enumerable: false,
      })
      Object.defineProperty(proto, MARK, { value: true })
    }
    return proto
  })
}

/** @param {object} proto */
export const isChokepointInstalled = (proto) => Object.hasOwn(proto, MARK)

installScreenshotChokepoint()
