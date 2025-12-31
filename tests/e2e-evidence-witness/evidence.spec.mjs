// #18 (decision 2026-10-03-e2e-evidence-output, D6): drives the REAL evidence helpers in a real browser on a local
// page (no app, no network). The assertions about where files land are made by the parent runner
// (scripts/e2e-evidence-witness.mjs) from outside; this spec only captures and finalizes receipts. When the parent
// aims --output at a protected tree (tests/e2e/snapshots), the captures here are expected to fail.
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import * as nodeModule from 'node:module'
import os from 'node:os'
import path from 'node:path'
import { expect, test } from '@playwright/test'
import {
  finalizeQaEvidence,
  saveLocatorScreenshot,
  savePageScreenshot,
} from '../e2e/support/qaHelpers.mjs'
import { guardScreenshotOptions } from '../e2e/support/evidenceOutput.mjs'
import { captureHeroPosterEvidence } from '../e2e/support/heroPosterEvidence.mjs'

const PAGE = '<main><h1 id="witness">evidence witness</h1><p>local page, no network</p></main>'

/**
 * Run code written at run time, outside the repo, loaded through a destructured createRequire: the static gate never
 * reads it, so what these tests exercise is the run-time chokepoint alone (#18 R20／R21 — the ways of reaching the
 * method that the static rule cannot follow, or that it would refuse before the browser ever ran).
 * @template T
 * @param {string} source a CommonJS module
 * @param {(exported: any) => Promise<T> | T} use
 * @returns {Promise<T>}
 */
async function withRuntimeModule(source, use) {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'e2e-evidence-chokepoint-'))
  try {
    const file = path.join(dir, 'helper.cjs')
    writeFileSync(file, source)
    const { createRequire: makeRequire } = nodeModule
    return await use(makeRequire(import.meta.url)(file))
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}

test.describe('evidence witness', () => {
  test('evidence witness · page capture', async ({ page }, testInfo) => {
    await page.setContent(PAGE)
    await savePageScreenshot(page, testInfo, 'same-name.png')
    finalizeQaEvidence(testInfo)
  })

  test('evidence witness · locator capture', async ({ page }, testInfo) => {
    await page.setContent(PAGE)
    await saveLocatorScreenshot(page.locator('#witness'), testInfo, 'same-name.png')
    finalizeQaEvidence(testInfo)
  })

  // the hero poster's real evidence step (D2): on these projects there is no baseline comparison, so it must still
  // capture this run and cite the file (Codex R13 F4: the consumer itself, executed)
  test('evidence witness · hero adapter capture', async ({ page }, testInfo) => {
    await page.setContent(PAGE)
    await captureHeroPosterEvidence(page.locator('#witness'), testInfo, 'hero.png')
    finalizeQaEvidence(testInfo)
  })

  test('evidence witness · retried capture', async ({ page }, testInfo) => {
    await page.setContent(PAGE)
    await savePageScreenshot(page, testInfo, 'retried.png')
    finalizeQaEvidence(testInfo)
    // the retry case fails the first attempt on purpose, after capturing; the second attempt passes
    if (process.env.WITNESS_RETRY_CASE === '1') expect(testInfo.retry).toBeGreaterThan(0)
  })

  // a direct writer whose destination an env var can override, like visual-audit's AUDIT_OUT_DIR (Codex R9: such a
  // path through a symlink outside the repo that points back into a protected tree must still be refused)
  test('evidence witness · direct guarded capture', async ({ page }, testInfo) => {
    await page.setContent(PAGE)
    const dir = process.env.WITNESS_DIRECT_DIR || testInfo.outputPath('direct')
    await page.screenshot(
      guardScreenshotOptions({ path: `${dir}/${testInfo.project.name}-direct.png` })
    )
  })

  // #18 R20: the method reached WITHOUT the guard at the call site, in the ways the static gate could not follow (Codex
  // R17c). The screenshot chokepoint, loaded first by this config, must refuse both; the parent judges the failure and
  // the protected roots from outside.
  // S1: an object key supplies the name, the method is taken off the page and `.call`ed
  test('evidence witness · method reached by an object key (chokepoint)', async ({
    page,
  }, testInfo) => {
    await page.setContent(PAGE)
    const actions = {
      screenshot: { path: `tests/e2e/snapshots/${testInfo.project.name}/chokepoint-key.png` },
    }
    for (const [method, settings] of Object.entries(actions)) {
      const take = page[method]
      await take.call(page, settings)
    }
  })

  // S2: a CommonJS helper loaded through a destructured createRequire calls it directly with a path
  test('evidence witness · helper loaded through createRequire (chokepoint)', async ({
    page,
  }, testInfo) => {
    await page.setContent(PAGE)
    await withRuntimeModule(
      'module.exports = (page, path) => page.screenshot({ path })\n',
      (shoot) => shoot(page, `tests/e2e/snapshots/${testInfo.project.name}/chokepoint-require.png`)
    )
  })

  // Codex R21 F2: in THIS worker the three methods are the wrapper — checked on the real objects through the marker
  // alone (R23 M1: importing the chokepoint module here installed it as a side effect, so a config that forgot to load
  // it still passed)
  test('evidence witness · chokepoint installed in this worker', async ({ page }) => {
    await page.setContent(PAGE)
    const targets = [page, page.locator('#witness'), await page.$('#witness')]
    const seen = await withRuntimeModule(
      [
        "const MARK = Symbol.for('jcv.e2e-evidence.screenshot-chokepoint')",
        'module.exports = (targets) => targets.map((target) => {',
        '  const proto = Object.getPrototypeOf(target)',
        "  const descriptor = Object.getOwnPropertyDescriptor(proto, 'screenshot')",
        "  return { marked: Object.hasOwn(proto, MARK), writable: descriptor.writable, configurable: descriptor.configurable, own: Object.hasOwn(target, 'screenshot') }",
        '})',
        '',
      ].join('\n'),
      (inspect) => inspect(targets)
    )
    expect(seen).toEqual(
      Array(3).fill({ marked: true, writable: false, configurable: false, own: false })
    )
  })

  // Codex R21 F1: a protected path on the options' PROTOTYPE — Page and ElementHandle would write it
  test('evidence witness · page path inherited from the prototype (chokepoint)', async ({
    page,
  }, testInfo) => {
    await page.setContent(PAGE)
    await withRuntimeModule(
      'module.exports = (page, path) => { const options = Object.create({ path }); options.fullPage = true; return page.screenshot(options) }\n',
      (shoot) => shoot(page, `tests/e2e/snapshots/${testInfo.project.name}/inherited-page.png`)
    )
  })

  test('evidence witness · element handle path inherited from the prototype (chokepoint)', async ({
    page,
  }, testInfo) => {
    await page.setContent(PAGE)
    const handle = await page.$('#witness')
    await withRuntimeModule(
      'module.exports = (handle, path) => handle.screenshot(Object.create({ path }))\n',
      (shoot) => shoot(handle, `tests/e2e/snapshots/${testInfo.project.name}/inherited-handle.png`)
    )
  })

  // Locator spreads the options, which drops an inherited path: nothing is written and the call succeeds, as before
  test('evidence witness · locator ignores an inherited path', async ({ page }, testInfo) => {
    await page.setContent(PAGE)
    const target = `tests/e2e/snapshots/${testInfo.project.name}/inherited-locator.png`
    const buffer = await withRuntimeModule(
      'module.exports = (locator, path) => locator.screenshot(Object.create({ path }))\n',
      (shoot) => shoot(page.locator('#witness'), target)
    )
    expect(buffer.length).toBeGreaterThan(0)
    expect(existsSync(target)).toBe(false)
  })

  // the value checked is the value written: a getter that would point into the baseline tree on a second read is read
  // once, and the file lands where the first read said
  test('evidence witness · a path getter is read once', async ({ page }, testInfo) => {
    await page.setContent(PAGE)
    const legit = testInfo.outputPath('getter-first.png')
    const reads = await withRuntimeModule(
      [
        'module.exports = async (page, legit, second) => {',
        '  let reads = 0',
        '  await page.screenshot({ get path() { reads += 1; return reads === 1 ? legit : second } })',
        '  return reads',
        '}',
        '',
      ].join('\n'),
      (shoot) =>
        shoot(page, legit, `tests/e2e/snapshots/${testInfo.project.name}/getter-second.png`)
    )
    expect(reads).toBe(1)
    expect(existsSync(legit)).toBe(true)
  })

  // Codex R23 N1: the snapshot keeps what each class reads straight off the options — an inherited mask still masks, an
  // inherited type still picks the format, an inherited timeout still applies. Compared against own-property controls
  // in the same page, so no image decoding is needed.
  test('evidence witness · inherited mask, type and timeout still apply', async ({ page }) => {
    await page.setContent(
      '<main style="margin:0"><div id="witness" style="width:60px;height:40px;background:#0a0"></div></main>'
    )
    const result = await withRuntimeModule(
      [
        'module.exports = async (page) => {',
        "  const box = page.locator('#witness')",
        "  const handle = await page.$('#witness')",
        '  const plain = await page.screenshot()',
        '  const ownMask = await page.screenshot({ mask: [box] })',
        '  const inheritedMask = await page.screenshot(Object.create({ mask: [box] }))',
        '  const locatorOwnMask = await box.screenshot({ mask: [box] })',
        '  const locatorInheritedMask = await box.screenshot(Object.create({ mask: [box] }))',
        "  const pageJpeg = await page.screenshot(Object.create({ type: 'jpeg' }))",
        "  const handleJpeg = await handle.screenshot(Object.defineProperty({}, 'type', { value: 'jpeg' }))",
        '  const started = Date.now()',
        '  let timedOut = false',
        "  try { await page.locator('#never-there').screenshot(Object.create({ timeout: 50 })) } catch { timedOut = true }",
        '  return {',
        '    pageMaskApplied: !ownMask.equals(plain) && inheritedMask.equals(ownMask),',
        '    locatorMaskApplied: locatorInheritedMask.equals(locatorOwnMask),',
        "    pageJpeg: pageJpeg.subarray(0, 3).toString('hex'),",
        "    handleJpeg: handleJpeg.subarray(0, 3).toString('hex'),",
        '    timedOut,',
        '    elapsed: Date.now() - started,',
        '  }',
        '}',
        '',
      ].join('\n'),
      (run) => run(page)
    )
    expect(result).toMatchObject({
      pageMaskApplied: true,
      locatorMaskApplied: true,
      pageJpeg: 'ffd8ff',
      handleJpeg: 'ffd8ff',
      timedOut: true,
    })
    expect(result.elapsed).toBeLessThan(5000)
  })

  // Codex R23 N4: a callable property bag carrying a protected path
  test('evidence witness · page path on a callable options bag (chokepoint)', async ({
    page,
  }, testInfo) => {
    await page.setContent(PAGE)
    await withRuntimeModule(
      'module.exports = (page, path) => page.screenshot(Object.assign(function defaults() {}, { path, fullPage: true }))\n',
      (shoot) => shoot(page, `tests/e2e/snapshots/${testInfo.project.name}/callable-page.png`)
    )
  })

  test('evidence witness · element handle path on a callable options bag (chokepoint)', async ({
    page,
  }, testInfo) => {
    await page.setContent(PAGE)
    const handle = await page.$('#witness')
    await withRuntimeModule(
      'module.exports = (handle, path) => handle.screenshot(Object.assign(function defaults() {}, { path }))\n',
      (shoot) => shoot(handle, `tests/e2e/snapshots/${testInfo.project.name}/callable-handle.png`)
    )
  })

  test('evidence witness · options.path is refused', async ({ page }, testInfo) => {
    await page.setContent(PAGE)
    await expect(
      savePageScreenshot(page, testInfo, 'escape.png', {
        path: `tests/e2e/snapshots/${testInfo.project.name}/escape.png`,
      })
    ).rejects.toThrow(/options\.path is refused/u)
  })
})
