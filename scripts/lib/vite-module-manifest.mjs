// @ts-check
/**
 * Vite build module manifest — #1126 FIX3.
 *
 * `check:no-test-fixtures-in-build` used to scan the emitted bytes for a plain-text marker;
 * R3 showed an inline worker (`?worker&inline`) base64-encodes the fixture and the scan goes
 * blind. Any encoding (base64 worker, data: URI, compression) can do that again, so the gate
 * now reads the bundler's own answer instead: which modules did Rollup load.
 *
 * Two plugins share one record, keyed by the main resolved config:
 *   - `moduleManifestPlugin()` in `plugins` — records the main build's `getModuleIds()` and
 *     the `originalFileNames` of every emitted asset (a `new URL(…, import.meta.url)` asset or
 *     CSS `url()` is read by `fs`, not loaded as a module, so only the asset record names it),
 *     then emits the manifest as one more asset: `MANIFEST_FILE` under the build directory.
 *   - `moduleManifestWorkerPlugin()` in `worker.plugins` — every worker is its own Rollup
 *     build; this records each one's entry and `getModuleIds()` into the same manifest.
 *
 * It adds nothing to any chunk and changes no hook result. One config tweak: a file under a
 * `FORBIDDEN_ROOTS` root is never inlined as a `data:` URI (`build.assetsInlineLimit`), so it
 * is emitted and its `originalFileName` recorded. For every other file the callback returns
 * `undefined` (or the user's own function's answer), which hands the decision back to Vite:
 * its 4096-byte default plus the rules a callback cannot reproduce because it never sees the
 * import id — `.html` and `.svg#fragment` are never inlined, nor is a Git LFS placeholder
 * (#1126 R4-F1: answering `content.length < limit` here skipped all three). A numeric limit
 * `n` ≤ 4096 (e.g. the `0` of `vite-resolved-src-modules.mjs`) is kept exactly: `length >= n`
 * → `false` (Vite's exceptions only ever say no), `length < n` → `undefined` (Vite's
 * exceptions plus `length < 4096`, which is then true). A larger limit is refused at config
 * time: for `4096 <= length < n` the answer depends on the import id. That the rest of the
 * output is byte-identical is a measurement (this repo's clean build, plus the R4
 * SVG/HTML/LFS probe at limits 4096 / 0 / 2048 in the gate's test), not a guarantee for every
 * input.
 *
 * Fail-closed inputs the gate checks: `workerPluginWired` (the `worker.plugins` the user
 * config declares contains the worker plugin), and every `?worker` / `?sharedworker` module
 * the main build loaded (`main.workerImports`) has a recorded worker build. A
 * `new Worker(new URL(…))` worker is not a main-build module, so only `workerPluginWired`
 * vouches for it.
 */
import { relative, sep } from 'node:path'

export const MANIFEST_FILE = '.vite/module-ids.json'
export const MANIFEST_VERSION = 1
/** repo-relative roots production must never load from */
export const FORBIDDEN_ROOTS = ['tests/']

const MAIN_NAME = 'module-manifest'
const WORKER_NAME = 'module-manifest:worker'
const DEFAULT_ASSETS_INLINE_LIMIT = 4096

/** main resolved config → record shared with that build's worker builds */
const records = new WeakMap()

/**
 * A Rollup module id as a root-relative posix path: drops the `\0` virtual prefix and any
 * `?query` / `#hash`; ids outside the root stay `../…`, virtual ids stay as they are.
 * @param {string} root
 * @param {string} id
 */
export function toRootRelative(root, id) {
  const bare = id.replace(/^\0/u, '').replace(/[?#].*$/su, '')
  if (!bare.startsWith('/')) return bare
  return relative(root, bare).split(sep).join('/')
}

/** the `?worker` / `?sharedworker` import query Vite bundles as a separate worker build */
const WORKER_IMPORT_RE = /[?&](?:worker|sharedworker)(?:&|$)/u

/** @param {string} root @param {Iterable<string>} ids sorted, de-duplicated root-relative paths */
const relativeIds = (root, ids) =>
  [...new Set([...ids].map((id) => toRootRelative(root, id)))].sort()

/** @param {string} path root-relative posix path */
export const isForbidden = (path) => FORBIDDEN_ROOTS.some((root) => path.startsWith(root))

/** @param {unknown} plugins @returns {unknown[]} */
const flatten = (plugins) => (Array.isArray(plugins) ? plugins.flat(Infinity) : [plugins])

/**
 * @param {any} declared `worker.plugins` as the user config declares it (function or array)
 */
function declaresWorkerPlugin(declared) {
  const list = typeof declared === 'function' ? declared() : declared
  return flatten(list ?? []).some(
    (plugin) =>
      plugin && typeof plugin === 'object' && /** @type {any} */ (plugin).name === WORKER_NAME
  )
}

/** @returns {import('vite').Plugin} */
export function moduleManifestPlugin() {
  /** @type {any} */
  let record
  let root = ''
  let workerPluginWired = false
  return {
    name: MAIN_NAME,
    apply: 'build',
    config(userConfig) {
      workerPluginWired = declaresWorkerPlugin(userConfig.worker?.plugins)
      const limit = userConfig.build?.assetsInlineLimit
      // Vite reads a numeric limit as Number(limit) and a nullish one as its default
      const size = limit == null || typeof limit === 'function' ? null : Number(limit)
      if (size !== null && !(size <= DEFAULT_ASSETS_INLINE_LIMIT))
        throw new Error(
          `[${MAIN_NAME}] build.assetsInlineLimit = ${JSON.stringify(limit)} is not supported: ` +
            `the plugin's callback cannot see the import id, so above ` +
            `${DEFAULT_ASSETS_INLINE_LIMIT} bytes it cannot keep Vite's own .html, ` +
            `.svg#fragment and Git LFS placeholder exceptions. Use a limit of at most ` +
            `${DEFAULT_ASSETS_INLINE_LIMIT} or pass a function.`
        )
      return {
        build: {
          /** @param {string} file @param {Buffer} content */
          assetsInlineLimit(file, content) {
            if (root && isForbidden(toRootRelative(root, file))) return false
            if (typeof limit === 'function') return limit(file, content)
            // over the limit Vite says no whatever the id; under it, undefined = Vite decides
            // with its default 4096 (≥ size), exactly as without this plugin
            if (size !== null && content.length >= size) return false
            return undefined
          },
        },
      }
    },
    configResolved(config) {
      root = config.root
      record = { workers: [] }
      records.set(config, record)
    },
    generateBundle(_options, bundle) {
      const assets = Object.values(bundle).flatMap((output) =>
        output.type === 'asset' ? (output.originalFileNames ?? []) : []
      )
      const ids = [...this.getModuleIds()]
      const manifest = {
        version: MANIFEST_VERSION,
        workerPluginWired,
        main: {
          moduleIds: relativeIds(root, ids),
          assets: relativeIds(root, assets),
          workerImports: relativeIds(
            root,
            ids.filter((id) => WORKER_IMPORT_RE.test(id))
          ),
        },
        workers: [...record.workers].sort((a, b) => a.entry.localeCompare(b.entry)),
      }
      this.emitFile({
        type: 'asset',
        fileName: MANIFEST_FILE,
        source: `${JSON.stringify(manifest, null, 2)}\n`,
      })
    },
  }
}

/** @returns {import('vite').Plugin} */
export function moduleManifestWorkerPlugin() {
  /** @type {any} */
  let record
  let root = ''
  let entry = ''
  return {
    name: WORKER_NAME,
    apply: 'build',
    configResolved(config) {
      const worker = /** @type {any} */ (config)
      root = config.root
      record = records.get(worker.mainConfig)
      entry = toRootRelative(root, worker.bundleChain?.at(-1) ?? '')
    },
    buildEnd() {
      // no record = the main plugin is missing; the gate then fails on the absent manifest
      if (!record) return
      record.workers.push({
        entry,
        moduleIds: relativeIds(root, this.getModuleIds()),
      })
    },
  }
}
