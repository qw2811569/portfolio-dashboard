// @ts-check
// #18 (decision 2026-10-03-e2e-evidence-output): where an E2E evidence screenshot may be written. No Playwright
// import — the unit tests load this module directly.
//
// Evidence is a per-run artifact: it goes under the Playwright output directory (`testInfo.outputPath`), never into
// a tracked tree. Inside the repo that directory must be git-ignored and hold no tracked file, and it must not sit
// under a comparison-baseline or published root; outside the repo (an explicit `--output /tmp/...`) it is allowed.
import { execFileSync } from 'node:child_process'
import { lstatSync, mkdirSync, realpathSync } from 'node:fs'
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path'

/** repo-relative roots no evidence writer may touch: the two pixel-baseline trees and the published docs */
export const PROTECTED_EVIDENCE_ROOTS = Object.freeze([
  'tests/e2e/snapshots',
  'tests/visual/canonical-baselines',
  'docs',
])

const toPosix = (value) => value.split(sep).join('/')

/**
 * `absolutePath` relative to `rootDir` in POSIX form, or null when it is outside the repo.
 * @param {string} absolutePath
 * @param {string} rootDir
 */
export function repoRelative(absolutePath, rootDir) {
  const rel = relative(rootDir, resolve(absolutePath))
  if (rel === '' || rel.startsWith('..') || isAbsolute(rel)) return rel === '' ? '' : null
  return toPosix(rel)
}

/**
 * `absolutePath` with every EXISTING ancestor resolved through symlinks; the not-yet-created tail is kept as written.
 * Judging the lexical path let an outside-the-repo symlink that points back into `docs/` pass as "outside the repo"
 * (Codex #18 R9: the guarded call then wrote a real PNG into docs). The verdict is about where bytes would land.
 * @param {string} absolutePath
 */
export function canonicalPath(absolutePath) {
  let existing = resolve(absolutePath)
  /** @type {string[]} */
  const tail = []
  for (;;) {
    try {
      return join(realpathSync(existing), ...tail)
    } catch (error) {
      const code = /** @type {NodeJS.ErrnoException} */ (error).code
      if (code !== 'ENOENT' && code !== 'ENOTDIR') throw error
      const parent = dirname(existing)
      if (parent === existing) return resolve(absolutePath)
      tail.unshift(basename(existing))
      existing = parent
    }
  }
}

/** @param {string} rootDir */
function gitIsIgnored(rootDir) {
  return (relDir) => {
    try {
      // a probe file inside the directory: is it ignored by .gitignore rules (index state not consulted)?
      execFileSync(
        'git',
        ['check-ignore', '-q', '--no-index', '--', `${relDir}/__evidence_probe__.png`],
        {
          cwd: rootDir,
          stdio: 'ignore',
        }
      )
      return true
    } catch (error) {
      if (/** @type {any} */ (error)?.status === 1) return false
      throw new Error(`[evidence-output] cannot ask git whether ${relDir} is ignored: ${error}`)
    }
  }
}

/** @param {string} rootDir */
function gitHasTracked(rootDir) {
  return (relDir) =>
    execFileSync('git', ['ls-files', '-z', '--', relDir], { cwd: rootDir, encoding: 'utf8' }) !== ''
}

/**
 * May the output directory `outputDir` receive evidence files? Judged on the CANONICAL path of both the directory and
 * the repository root (`canonicalPath`): "outside the repo" means the bytes really land outside it.
 * @param {string} outputDir absolute
 * @param {{ rootDir?: string, isIgnored?: (relDir: string) => boolean, hasTracked?: (relDir: string) => boolean }} [deps]
 * @returns {{ ok: true, inRepo: boolean } | { ok: false, reason: string }}
 */
export function evidenceRootVerdict(outputDir, deps = {}) {
  const rootDir = canonicalPath(deps.rootDir ?? process.cwd())
  const rel = repoRelative(canonicalPath(outputDir), rootDir)
  if (rel === null) return { ok: true, inRepo: false }
  if (rel === '') return { ok: false, reason: 'the output directory is the repository root' }
  const hit = PROTECTED_EVIDENCE_ROOTS.find((root) => rel === root || rel.startsWith(`${root}/`))
  if (hit) return { ok: false, reason: `${rel} is under the protected root ${hit}` }
  const isIgnored = deps.isIgnored ?? gitIsIgnored(rootDir)
  if (!isIgnored(rel)) return { ok: false, reason: `${rel} is not git-ignored` }
  const hasTracked = deps.hasTracked ?? gitHasTracked(rootDir)
  if (hasTracked(rel)) return { ok: false, reason: `${rel} holds tracked files` }
  return { ok: true, inRepo: true }
}

const verdictByRoot = new Map()

/**
 * Throw unless `outputDir` may receive evidence (one git check per directory per process).
 * @param {string} outputDir
 * @param {Parameters<typeof evidenceRootVerdict>[1]} [deps]
 */
export function assertEvidenceRoot(outputDir, deps) {
  const key = resolve(outputDir)
  let verdict = deps ? null : verdictByRoot.get(key)
  if (!verdict) {
    verdict = evidenceRootVerdict(key, deps)
    if (!deps) verdictByRoot.set(key, verdict)
  }
  if (!verdict.ok)
    throw new Error(`[evidence-output] refusing to write evidence: ${verdict.reason}`)
}

/**
 * The path a receipt records for an evidence file: repo-relative when inside the repo, absolute otherwise.
 * @param {string} absolutePath
 * @param {string} [rootDir]
 */
export function evidenceReceiptPath(absolutePath, rootDir = process.cwd()) {
  return repoRelative(absolutePath, rootDir) ?? resolve(absolutePath)
}

/**
 * The file itself must not be an alias. A symlink at the final path, or a regular file there that has more than one
 * hard link, makes the write land in whatever it points at — Codex #18 R11: a legitimate output directory holding a
 * final-file symlink or hard link into docs/ still got the docs file overwritten, because only the DIRECTORY was
 * judged. A path that does not exist yet, or a plain single-link file (a rerun overwriting its own shot), is fine.
 * @param {string} absolutePath
 */
export function assertUnaliasedTarget(absolutePath) {
  let stats
  try {
    stats = lstatSync(absolutePath)
  } catch (error) {
    if (/** @type {NodeJS.ErrnoException} */ (error).code === 'ENOENT') return
    throw error
  }
  const refuse = (why) => {
    throw new Error(`[evidence-output] refusing to write evidence: ${absolutePath} ${why}`)
  }
  if (stats.isSymbolicLink()) refuse('is a symlink (the write would land in its target)')
  if (!stats.isFile()) refuse('exists and is not a regular file')
  if (stats.nlink > 1)
    refuse(`is a file with ${stats.nlink} hard links (the write would change the others too)`)
}

/**
 * The absolute target for `fileName` (which may carry a relative grouping such as `ux-06/x.png`) under the test's
 * output: `<outputPath('screenshots')>/<fileName>`, which must stay inside `outputRoot`.
 * @param {{ outputPath: (...segments: string[]) => string }} testInfo
 * @param {string} outputRoot the project output directory the result must stay inside
 * @param {string} fileName
 */
export function evidenceTarget(testInfo, outputRoot, fileName) {
  const name = String(fileName ?? '')
  if (!name || isAbsolute(name) || name.split(/[\\/]/u).includes('..'))
    throw new TypeError(
      `[evidence-output] evidence file name must be relative and stay inside: ${name}`
    )
  const target = resolve(testInfo.outputPath('screenshots', name))
  const inside = relative(resolve(outputRoot), target)
  if (inside === '' || inside.startsWith('..') || isAbsolute(inside))
    throw new Error(`[evidence-output] ${target} escapes the output directory ${outputRoot}`)
  return target
}

/**
 * The options for a direct `X.screenshot(guardScreenshotOptions({ path, ... }))` call (#18 R6 F2): the FINAL path —
 * after any env override the caller applied — must land where evidence may (outside the repo, or an ignored,
 * untracked directory that is not a baseline / published root). Returns the options with the path resolved and its
 * directory created; throws before anything is written otherwise. Every `.screenshot` that passes a `path` goes
 * through this (scripts/check-e2e-evidence-output.mjs enforces it).
 * @template {{ path?: unknown }} T
 * @param {T} options
 * @param {Parameters<typeof evidenceRootVerdict>[1]} [deps]
 * @returns {T & { path: string }}
 */
export function guardScreenshotOptions(options, deps) {
  if (typeof options?.path !== 'string' || options.path === '')
    throw new TypeError('[evidence-output] guardScreenshotOptions needs a string path')
  const absolutePath = resolve(options.path)
  assertEvidenceRoot(dirname(absolutePath), deps)
  assertUnaliasedTarget(absolutePath)
  mkdirSync(dirname(absolutePath), { recursive: true })
  return { ...options, path: absolutePath }
}

/**
 * Write one evidence file: the helper alone chooses the path (`options.path` is refused), the output directory must
 * pass `assertEvidenceRoot`, and `record` receives exactly the receipt path of the file written.
 * @param {{ outputPath: (...segments: string[]) => string, project: { outputDir: string } }} testInfo
 * @param {string} fileName
 * @param {Record<string, unknown> | undefined} options the caller's screenshot options
 * @param {(absolutePath: string) => Promise<unknown>} capture writes the file at the given path
 * @param {(receiptPath: string) => void} record
 * @param {{ rootDir?: string, rootDeps?: Parameters<typeof evidenceRootVerdict>[1] }} [env]
 */
export async function captureEvidence(testInfo, fileName, options, capture, record, env = {}) {
  if (options && Object.hasOwn(options, 'path'))
    throw new TypeError(
      '[evidence-output] evidence screenshots choose their own path; options.path is refused'
    )
  const rootDir = env.rootDir ?? process.cwd()
  assertEvidenceRoot(testInfo.project.outputDir, env.rootDeps)
  const absolutePath = evidenceTarget(testInfo, testInfo.project.outputDir, fileName)
  // the file's own directory too: a symlink below the output root could still point into a protected tree (R9)
  assertEvidenceRoot(dirname(absolutePath), env.rootDeps)
  assertUnaliasedTarget(absolutePath)
  mkdirSync(dirname(absolutePath), { recursive: true })
  await capture(absolutePath)
  const receiptPath = evidenceReceiptPath(absolutePath, rootDir)
  record(receiptPath)
  return receiptPath
}
