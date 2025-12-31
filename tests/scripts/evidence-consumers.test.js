// @ts-check
// #18 (decision 2026-10-03-e2e-evidence-output, D2 / D3; Codex R6 F4): the consumer steps the hero spec and the UX
// measurement report call — locked here because those specs do not run in CI (hero is test.skip; the UX lane is
// local-only). Expected values are written out, not derived from the functions.
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { compareThenCapture, measurementLink } from '../e2e/support/evidenceConsumers.mjs'

describe('compareThenCapture (D2: the receipt lists this run’s actual image, never the baseline)', () => {
  it('chromium: compares first, then captures the actual — the receipt is the capture', async () => {
    const order = []
    const compare = vi.fn(async (target, name) => order.push(`compare ${target} ${name}`))
    const save = vi.fn(async (target, name) => {
      order.push(`save ${target} ${name}`)
      return `.playwright-artifacts/hero-chromium/screenshots/${name}`
    })
    const receipt = await compareThenCapture('hero', { fileName: 'desktop.png', compare, save })
    expect(order).toEqual(['compare hero desktop.png', 'save hero desktop.png'])
    expect(receipt).toBe('.playwright-artifacts/hero-chromium/screenshots/desktop.png')
    expect(receipt).not.toMatch(/tests\/e2e\/snapshots/u)
  })

  it('other projects: no comparison, still the actual capture', async () => {
    const save = vi.fn(async () => 'actual.png')
    expect(await compareThenCapture('hero', { fileName: 'm.png', compare: null, save })).toBe(
      'actual.png'
    )
    expect(save).toHaveBeenCalledTimes(1)
  })

  it('a failed comparison throws before anything is captured', async () => {
    const save = vi.fn(async () => 'actual.png')
    const compare = vi.fn(async () => {
      throw new Error('Screenshot comparison failed')
    })
    await expect(compareThenCapture('hero', { fileName: 'd.png', compare, save })).rejects.toThrow(
      /comparison failed/u
    )
    expect(save).not.toHaveBeenCalled()
  })
})

describe('measurementLink (D3: computed from where the Markdown lives)', () => {
  let root = ''
  let outside = ''
  beforeEach(() => {
    root = mkdtempSync(path.join(os.tmpdir(), 'measurement-link-root-'))
    outside = mkdtempSync(path.join(os.tmpdir(), 'measurement-link-out-'))
  })
  afterEach(() => {
    rmSync(root, { recursive: true, force: true })
    rmSync(outside, { recursive: true, force: true })
  })
  /**
   * The file a Markdown link opens (Codex R15b N4: resolving the raw text with path.resolve passed links a reader could
   * not follow). The destination may only hold `A-Z a-z 0-9 - . _ ~ % /` — with no space, `#`, `?`, `<` or parenthesis,
   * CommonMark reads it as one destination — and is then resolved as a URL from the Markdown's own file URL and decoded.
   */
  const resolveLink = (markdownPath, link) => {
    const href = /^\[shot\]\(([A-Za-z0-9\-._~%/]+)\)$/u.exec(link)?.[1]
    if (!href) throw new Error(`not a single safe link destination: ${link}`)
    return fileURLToPath(new URL(href, pathToFileURL(markdownPath)))
  }
  const touch = (file) => {
    mkdirSync(path.dirname(file), { recursive: true })
    writeFileSync(file, 'PNG')
    return file
  }

  it.each([['.tmp/ux-21-mobile-header/after-measurements.md'], ['.tmp/a/b/c/deep.md'], ['top.md']])(
    'a repo-relative receipt resolves to the real file from %s',
    (mdRel) => {
      const markdown = path.join(root, mdRel)
      const receipt = '.playwright-artifacts/ux-chromium/screenshots/ux-21-verify/shot.png'
      const file = touch(path.join(root, receipt))
      const link = measurementLink(markdown, receipt, root)
      expect(resolveLink(markdown, link)).toBe(file)
      expect(existsSync(resolveLink(markdown, link))).toBe(true)
    }
  )

  it('an absolute receipt (an output outside the repo) resolves to that file', () => {
    const markdown = path.join(root, '.tmp/ux-21-mobile-header/after-measurements.md')
    const file = touch(path.join(outside, 'screenshots', 'shot.png'))
    expect(resolveLink(markdown, measurementLink(markdown, file, root))).toBe(file)
  })

  it.each([
    ['a space', 'export receipts/shot.png'],
    ['a #', 'export#1/shot.png'],
    ['a ?', 'run?2/shot.png'],
    ['parentheses', 'a (b)/c).png'],
    ['a literal %', '100%/x%20y.png'],
    ['CJK', '證據 截圖/圖一.png'],
  ])('a receipt path with %s still opens exactly that file (Codex R15b N4)', (_label, tail) => {
    const markdown = path.join(root, '.tmp', 'ux 21', 'after.md')
    const receipt = `.playwright-artifacts/${tail}`
    const file = touch(path.join(root, receipt))
    expect(resolveLink(markdown, measurementLink(markdown, receipt, root))).toBe(file)
  })

  it('no receipt → no link', () => {
    expect(measurementLink(path.join(root, 'x.md'), '', root)).toBe('')
  })
})
