// @ts-check
/**
 * The production oracle shared by `check:unreachable-src-modules` and
 * `check:global-tap-target-inventory` (Codex R12 on #1117: two hand-written
 * walkers were each pierced by an edge only the bundler resolves — root-absolute
 * specifiers, a computed `resolve.alias`, a second `<script type="module">`, a
 * config extension the regex did not list). What production ships is what Vite
 * resolves, so both gates read the same `vite build({ write:false })` graph.
 */
import { existsSync, realpathSync } from 'node:fs'
import { join, relative, resolve, dirname, sep } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { classifyImportQuery } from './live-import-graph.mjs'

/**
 * The production oracle: Vite's resolved module graph for this root, with the
 * EXECUTION kind of every file kept apart (Codex R16 on #1117: one flat set let the
 * tap-target inventory parse a `?raw` JSX fixture as live UI):
 *   `code`   — module ids the page build and every worker sub-build EXECUTE;
 *   `assets` — files consumed as data: ids carrying `?raw` / `?url` (per
 *              `classifyImportQuery`, the same token authority as the walker) and the
 *              ORIGINAL file of every emitted asset (`new URL(…)`, CSS `url()`);
 *   `all`    — the union (what the unreachable-module gate calls "resolved").
 * A file reached both ways is code.
 * @param {string} root
 * @param {{ viteImpl?: { build: Function } }} [options]
 * @returns {Promise<{ code: Set<string>, assets: Set<string>, all: Set<string> }>}
 *   root-relative `src/` paths
 */
export async function viteResolvedSrcModules(root, { viteImpl } = {}) {
  // the REAL path: Vite names html chunks relative to the root it realpaths, so a
  // symlinked root (macOS /tmp, /var/folders) would otherwise escape as `../../private/...`
  const absoluteRoot = realpathSync(resolve(root))
  const vite = viteImpl || (await import(pathToFileURL(resolveViteEntry(absoluteRoot)).href))
  /** @type {Array<{ id: string, kind: 'code' | 'asset' }>} */
  const ids = []
  let mainGraphSeen = false
  // one collector for the page build and one per worker sub-build: a module worker
  // (`new Worker(new URL('./w.js', import.meta.url), { type: 'module' })`) is bundled
  // by a separate Rollup run whose ids never appear in the page build's graph.
  // A file production consumes as an ASSET (`new URL('./x.js', import.meta.url)`,
  // CSS `url()`) is no module id either: it is read from the emitted asset's
  // original file name (Codex R8 on #1117: a manifest'd dead module rewired that way
  // stayed "unreachable" and the gate was green). Inlining is disabled for the oracle
  // build so every asset is emitted and can be named.
  const collector = (tag) => ({
    name: `jcv-unreachable-src-collect-ids:${tag}`,
    buildEnd() {
      if (tag === 'page') mainGraphSeen = true
      for (const id of this.getModuleIds()) ids.push({ id, kind: classifyImportQuery(id) })
    },
    generateBundle(_options, bundle) {
      for (const output of Object.values(bundle)) {
        if (output.type !== 'asset') continue
        const originals = Array.isArray(output.originalFileNames)
          ? output.originalFileNames
          : output.originalFileName
            ? [output.originalFileName]
            : []
        for (const original of originals)
          ids.push({ id: resolve(absoluteRoot, String(original)), kind: 'asset' })
      }
    },
  })
  await vite.build({
    root: absoluteRoot,
    logLevel: 'silent',
    build: {
      write: false,
      minify: false,
      reportCompressedSize: false,
      sourcemap: false,
      assetsInlineLimit: 0,
    },
    plugins: [collector('page')],
    worker: { plugins: () => [collector('worker')] },
  })
  if (!mainGraphSeen) throw new Error('[vite-oracle] Vite build produced no module graph')
  const srcPrefix = join(absoluteRoot, 'src') + sep
  const code = new Set()
  const assets = new Set()
  for (const { id, kind } of ids) {
    const clean = String(id).replace(/[?#].*$/u, '')
    if (!clean.startsWith(srcPrefix)) continue
    const rel = relative(absoluteRoot, clean)
    if (kind === 'code') code.add(rel)
    else assets.add(rel)
  }
  for (const rel of code) assets.delete(rel)
  return { code, assets, all: new Set([...code, ...assets]) }
}

export function resolveViteEntry(root) {
  // the root's own vite (fixture roots may not have one: fall back to this repo's)
  const candidates = [
    join(root, 'node_modules', 'vite', 'dist', 'node', 'index.js'),
    join(
      dirname(fileURLToPath(import.meta.url)),
      '..',
      '..',
      'node_modules',
      'vite',
      'dist',
      'node',
      'index.js'
    ),
  ]
  const found = candidates.find((c) => existsSync(c))
  if (!found) throw new Error('[vite-oracle] vite is not installed; the oracle cannot run')
  return found
}
