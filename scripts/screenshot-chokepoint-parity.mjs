#!/usr/bin/env node
// @ts-check
/**
 * #18 R25 N5 (decision 2026-10-03-e2e-evidence-output, D6): the screenshot chokepoint may refuse a protected path, but
 * for legitimate options it must not change what a screenshot call does — same files, same formats, same masks as
 * Playwright on its own. This runs one matrix of option shapes (own / inherited / non-enumerable type, path and mask,
 * on Page, Locator and ElementHandle) in a fresh process, either plain (`native`) or with the chokepoint loaded first
 * (`wrapped`), and prints what happened; scripts/e2e-evidence-witness.mjs runs both and requires them to match.
 * Every path is in a fresh temp directory outside the repository.
 */
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const mode = process.argv[2]
if (mode !== 'native' && mode !== 'wrapped') {
  console.error('usage: screenshot-chokepoint-parity.mjs native|wrapped')
  process.exit(2)
}
if (mode === 'wrapped') await import('../tests/e2e/support/screenshotChokepoint.mjs')
const { chromium } = await import('@playwright/test')

/** @param {Buffer} buffer */
const format = (buffer) =>
  buffer.subarray(0, 3).toString('hex') === 'ffd8ff'
    ? 'jpeg'
    : buffer.subarray(0, 4).toString('hex') === '89504e47'
      ? 'png'
      : 'other'
/** @param {Record<string, unknown>} fields */
const inherited = (fields) => Object.create(fields)
/** @param {Record<string, unknown>} fields */
const hidden = (fields) =>
  Object.defineProperties(
    {},
    Object.fromEntries(
      Object.entries(fields).map(([key, value]) => [key, { value, enumerable: false }])
    )
  )

const out = mkdtempSync(join(tmpdir(), `chokepoint-parity-${mode}-`))
const browser = await chromium.launch()
const results = []
try {
  const page = await browser.newPage({ viewport: { width: 80, height: 60 } })
  await page.setContent(
    '<body style="margin:0;background:#fff"><div id="box" style="width:40px;height:30px;background:#0a0"></div></body>'
  )
  const box = page.locator('#box')
  const handle = await page.$('#box')
  /** @type {Record<string, any>} */
  const targets = { page, locator: box, handle }
  for (const [name, target] of Object.entries(targets)) {
    const file = (/** @type {string} */ base) => join(out, `${name}-${base}`)
    /** @type {[string, () => any, string | null][]} */
    const shapes = []
    // every layer the type can sit in × both directions of type against the path's extension (Codex R27 N6: only
    // `jpeg` + `.png` was here, so promoting an inherited `png` default under a `.jpg` path went unseen)
    for (const [
      layer,
      put,
    ] of /** @type {[string, (fields: Record<string, unknown>) => any][]} */ ([
      ['own', (fields) => ({ ...fields })],
      ['inherited', inherited],
      ['non-enumerable', hidden],
    ]))
      for (const [type, extension] of [
        ['jpeg', 'png'],
        ['png', 'jpg'],
      ]) {
        const name = `${layer}-type-${type}.${extension}`
        shapes.push([
          `${layer} type ${type}, .${extension} path`,
          () => Object.assign(put({ type }), { path: file(name) }),
          name,
        ])
      }
    shapes.push(
      ['no type, .jpg path', () => ({ path: file('by-extension.jpg') }), 'by-extension.jpg'],
      [
        'inherited .jpg path',
        () => inherited({ path: file('inherited-path.jpg') }),
        'inherited-path.jpg',
      ],
      [
        'non-enumerable .png path',
        () => hidden({ path: file('hidden-path.png') }),
        'hidden-path.png',
      ],
      ['inherited type jpeg, no path', () => inherited({ type: 'jpeg' }), null],
      [
        'own type png, inherited .jpg path',
        () => Object.assign(inherited({ path: file('mixed.jpg') }), { type: 'png' }),
        'mixed.jpg',
      ]
    )
    for (const [shape, make, written] of shapes) {
      /** @type {Record<string, unknown>} */
      const row = { target: name, shape }
      try {
        row.returned = format(await target.screenshot(make()))
      } catch (error) {
        row.error = String(/** @type {Error} */ (error).message).split('\n')[0]
      }
      if (written) {
        const path = file(written)
        row.written = existsSync(path) ? format(readFileSync(path)) : null
      }
      results.push(row)
    }
    const plain = await target.screenshot()
    const ownMask = await target.screenshot({ mask: [box] })
    const inheritedMask = await target.screenshot(inherited({ mask: [box] }))
    const hiddenMask = await target.screenshot(hidden({ mask: [box] }))
    results.push({
      target: name,
      shape: 'mask',
      ownMaskChangesImage: !ownMask.equals(plain),
      inheritedMaskSameAsOwn: inheritedMask.equals(ownMask),
      hiddenMaskSameAsOwn: hiddenMask.equals(ownMask),
    })
  }
} finally {
  await browser.close()
  rmSync(out, { recursive: true, force: true })
}
console.log(JSON.stringify(results))
