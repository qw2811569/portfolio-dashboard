// @ts-check
// #18 (decision 2026-10-03-e2e-evidence-output, D2 / D3; Codex R6 F4): the two consumer steps the browser specs share,
// as plain functions the unit tests load directly (no Playwright import here — the specs pass `expect` / the helpers).
import { dirname, relative, resolve, sep } from 'node:path'

/**
 * D2: compare against the tracked baseline (when a comparison applies), THEN capture this run's actual image. The
 * receipt therefore lists only what this run wrote — never the baseline path. A failed comparison throws before the
 * capture.
 * @template T
 * @param {T} target
 * @param {{ fileName: string, compare?: ((target: T, fileName: string) => Promise<unknown>) | null, save: (target: T, fileName: string) => Promise<string> }} steps
 * @returns {Promise<string>} the receipt path of the actual capture
 */
export async function compareThenCapture(target, { fileName, compare = null, save }) {
  if (compare) await compare(target, fileName)
  return save(target, fileName)
}

/**
 * One path segment as part of a link destination: everything outside `A-Z a-z 0-9 - . _ ~` percent-encoded, so the
 * destination has no space, `#`, `?` or parenthesis — CommonMark reads it as one destination, and a URL resolver opens
 * exactly that file (Codex R15b N4: `export receipts/` ended the link at the space, `export#1/` became a fragment).
 */
const encodeSegment = (/** @type {string} */ segment) =>
  encodeURIComponent(segment).replace(
    /[!'()*]/gu,
    (char) => `%${char.charCodeAt(0).toString(16).toUpperCase()}`
  )

/**
 * D3: a Markdown link from `markdownPath` to the evidence file a receipt cites — repo-relative (resolved against
 * `rootDir`) or absolute (an output outside the repo) — computed from where the Markdown actually lives.
 * @param {string} markdownPath absolute
 * @param {string} receiptPath
 * @param {string} [rootDir]
 */
export function measurementLink(markdownPath, receiptPath, rootDir = process.cwd()) {
  if (!receiptPath) return ''
  const target = resolve(rootDir, receiptPath)
  const href = relative(dirname(markdownPath), target).split(sep).map(encodeSegment).join('/')
  return `[shot](${href})`
}
