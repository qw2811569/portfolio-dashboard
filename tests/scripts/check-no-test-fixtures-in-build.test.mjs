// @vitest-environment node
/**
 * Witness for `check:no-test-fixtures-in-build` (#1126 FIX2/FIX3). The oracle is a real Vite
 * production build with the repo's own `vite.config.js` (plugins incl. the module manifest,
 * minifier, chunking): each probe is written as `src/components/AppPanels.jsx` of a throwaway
 * root next to copies of the two real fixtures, built to disk, and the gate CLI is run on that
 * output as a separate process — so what is asserted is the gate's exit code, observed from
 * outside. Each bypass must also be named by the module-manifest layer (layer 1), not only by
 * the marker scan, so removing the manifest's worker or asset coverage turns this red.
 *
 * The R3 inline-worker counterexample is additionally loaded in real Chromium from the same
 * dist: the worker must hand the page the fixture's data, so the probe is a live bypass and
 * not a build that silently dropped it. Chromium: Playwright's default, or
 * `PLAYWRIGHT_CHROMIUM_EXECUTABLE` when the installed browser build differs.
 */
import { spawnSync } from 'node:child_process'
import { createServer } from 'node:http'
import {
  copyFileSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  realpathSync,
  renameSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, extname, join, resolve } from 'node:path'
import { chromium } from 'playwright'
import { build } from 'vite'
import { afterEach, describe, expect, it } from 'vitest'
import {
  GUARDED_FIXTURES,
  fixtureMarkerProblems,
  markerFor,
  scanBuildOutput,
} from '../../scripts/check-no-test-fixtures-in-build.mjs'
import { MANIFEST_FILE, moduleManifestPlugin } from '../../scripts/lib/vite-module-manifest.mjs'
import { CHIP_FLOW } from '../fixtures/chips/chipsMockData.js'

const ROOT = process.cwd()
const GATE = resolve(ROOT, 'scripts/check-no-test-fixtures-in-build.mjs')
const VITE_CONFIG = resolve(ROOT, 'vite.config.js')
const [MOCK_FIXTURE, STOCK_FIXTURE] = GUARDED_FIXTURES
const MATRIX_BUDGET_MS = 240_000

const roots = []
afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true })
})

/** a throwaway root laid out like this repo: the two real fixtures, one probe at AppPanels' depth */
function makeRoot(probe, { symlink = false, extraFiles = {}, fixtureText = {} } = {}) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'fixture-build-gate-')))
  roots.push(root)
  for (const fixture of GUARDED_FIXTURES) {
    mkdirSync(dirname(join(root, fixture)), { recursive: true })
    if (fixture in fixtureText) writeFileSync(join(root, fixture), fixtureText[fixture])
    else copyFileSync(resolve(ROOT, fixture), join(root, fixture))
  }
  for (const [path, text] of Object.entries(extraFiles)) {
    mkdirSync(dirname(join(root, path)), { recursive: true })
    writeFileSync(join(root, path), text)
  }
  mkdirSync(join(root, 'src/components'), { recursive: true })
  writeFileSync(
    join(root, 'index.html'),
    '<!doctype html>\n<script type="module" src="/src/components/AppPanels.jsx"></script>\n'
  )
  writeFileSync(join(root, 'src/components/AppPanels.jsx'), probe(root))
  if (symlink) symlinkSync(`../../${MOCK_FIXTURE}`, join(root, 'src/components/chipsFlow.js'))
  return root
}

/** production build with the repo's vite.config.js (or a derived one), written to <root>/dist */
async function productionBuild(root, configFile = VITE_CONFIG) {
  await build({
    root,
    configFile,
    logLevel: 'silent',
    build: { outDir: join(root, 'dist'), emptyOutDir: true, reportCompressedSize: false },
    worker: { rollupOptions: { onwarn() {} } },
  })
}

function runGate(root, args = []) {
  const run = spawnSync(process.execPath, [GATE, '--root', root, ...args], { encoding: 'utf8' })
  return { status: run.status, output: `${run.stdout}${run.stderr}` }
}

/** a config file in `root` that imports the repo's vite.config.js and changes one thing */
function derivedConfig(root, body) {
  const file = join(root, 'mutated.vite.config.mjs')
  writeFileSync(file, `import config from ${JSON.stringify(VITE_CONFIG)}\nexport default ${body}\n`)
  return file
}

const escapeRe = (text) => text.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&')
/** layer 1 named `fixture` as a loaded module or emitted asset */
const manifestNames = (fixture) =>
  new RegExp(`test module in build · [^\\n]*(?:module|asset): ${escapeRe(fixture)}\\n`, 'u')

const MOCK = `../../${MOCK_FIXTURE}`
const STOCK = `../../${STOCK_FIXTURE}`
const DEMO_PROPS =
  'export const research = { props: { isDemo: true, demoData: { flow: fixtureFlow } } }\n'
// [form, probe(root), fixtures the gate must name, options]
const R3_INLINE_PROBE = () =>
  "import Worker from '../../tests/fixtures/chips/r3-worker.js?worker&inline'\n" +
  'const w = new Worker()\n' +
  'w.onmessage = (e) => { globalThis.r3Flow = e.data }\n' +
  "w.postMessage('get')\n"
const R3_RELAY = {
  'tests/fixtures/chips/r3-worker.js':
    "import { CHIP_FLOW } from './chipsMockData.js'\nself.onmessage = () => self.postMessage(CHIP_FLOW)\n",
}
// a worker entry inside src/: the main build sees only src/…?worker, so only the worker
// build's own module list (worker.plugins) can name the fixture
const SRC_WORKER = {
  'src/components/flowWorker.js':
    "import { CHIP_FLOW } from '../../tests/fixtures/chips/chipsMockData.js'\nself.onmessage = () => self.postMessage(CHIP_FLOW)\n",
}
const SRC_INLINE_PROBE = () =>
  "import SrcWorker from './flowWorker.js?worker&inline'\n" +
  'const srcWorker = new SrcWorker()\n' +
  'srcWorker.onmessage = (e) => { globalThis.r3SrcFlow = e.data }\n' +
  "srcWorker.postMessage('get')\n"

const BYPASSES = [
  [
    'R3 F1: ?worker&inline, relay entry under tests/',
    R3_INLINE_PROBE,
    [MOCK_FIXTURE],
    { extraFiles: R3_RELAY },
  ],
  [
    '?worker&inline, entry in src/ importing the fixture',
    SRC_INLINE_PROBE,
    [MOCK_FIXTURE],
    { extraFiles: SRC_WORKER },
  ],
  [
    '?sharedworker&inline, entry in src/ importing the fixture',
    () => "import W from './flowWorker.js?sharedworker&inline'\nglobalThis.probe = new W()\n",
    [MOCK_FIXTURE],
    { extraFiles: SRC_WORKER },
  ],
  [
    'new Worker(new URL(src entry)) importing the fixture',
    () =>
      "export const w = new Worker(new URL('./flowWorker.js', import.meta.url), { type: 'module' })\n",
    [MOCK_FIXTURE],
    { extraFiles: SRC_WORKER },
  ],
  // chipsDemoFixtures.js is under Vite's 4096-byte assetsInlineLimit: without the manifest
  // plugin's no-inline rule these two become base64 data: URIs
  [
    'small fixture via new URL(…, import.meta.url)',
    () => `export const url = new URL('${STOCK}', import.meta.url)\n`,
    [STOCK_FIXTURE],
  ],
  [
    'small fixture via ?url',
    () => `import url from '${STOCK}?url'\nexport { url }\n`,
    [STOCK_FIXTURE],
  ],
  [
    '?url&inline forced data: URI',
    () => `import url from '${MOCK}?url&inline'\nexport { url }\n`,
    [MOCK_FIXTURE],
  ],
  // the manifest counts a module loaded and then tree-shaken out
  [
    '?raw text, unused',
    () => `import text from '${MOCK}?raw'\nexport const x = 1\n`,
    [MOCK_FIXTURE],
  ],
  [
    'R2 A5: relay outside src/ + research demo props',
    () =>
      `import { CHIP_FLOW as fixtureFlow } from '../../tests/fixtures/chips/relay-r2.js'\n${DEMO_PROPS}`,
    [MOCK_FIXTURE],
    {
      extraFiles: {
        'tests/fixtures/chips/relay-r2.js': "export { CHIP_FLOW } from './chipsMockData.js'\n",
      },
    },
  ],
  [
    'R2 A6: /@fs absolute literal + research demo props',
    (root) =>
      `import { CHIP_FLOW as fixtureFlow } from '/@fs${root}/${MOCK_FIXTURE}'\n${DEMO_PROPS}`,
    [MOCK_FIXTURE],
  ],
  [
    'R1 C5: ?query suffix + research demo props',
    () => `import { CHIP_FLOW as fixtureFlow } from '${MOCK}?fixture'\n${DEMO_PROPS}`,
    [MOCK_FIXTURE],
  ],
  [
    '#hash suffix',
    () => `import { CHIP_FLOW } from '${MOCK}#flow'\nexport { CHIP_FLOW }\n`,
    [MOCK_FIXTURE],
  ],
  [
    'root-absolute with ?query',
    () => `import { CHIP_FLOW } from '/${MOCK_FIXTURE}?fixture'\nexport { CHIP_FLOW }\n`,
    [MOCK_FIXTURE],
  ],
  [
    'R1 C6: a comment between import and (',
    () => `export const p = import /* c */ ('${STOCK}')\n`,
    [STOCK_FIXTURE],
  ],
  [
    '/* @vite-ignore */ inside import()',
    () => `export const p = import(/* @vite-ignore */ '${STOCK}')\n`,
    [STOCK_FIXTURE],
  ],
  [
    'a comment between from and the specifier',
    () => `import { CHIP_FOCUS } from /* c */ '${STOCK}'\nexport { CHIP_FOCUS }\n`,
    [STOCK_FIXTURE],
  ],
  [
    'a line comment and a newline between from and the specifier',
    () => `import { CHIP_FOCUS } from // c\n  '${STOCK}'\nexport { CHIP_FOCUS }\n`,
    [STOCK_FIXTURE],
  ],
  [
    'import() split over lines',
    () => `export const p = import(\n  '${STOCK}'\n)\n`,
    [STOCK_FIXTURE],
  ],
  ['export * from', () => `export * from '${MOCK}'\n`, [MOCK_FIXTURE]],
  [
    'bare side-effect import, no binding used',
    () => `import '${STOCK}'\nexport const x = 1\n`,
    [STOCK_FIXTURE],
  ],
  ['re-export with ?query', () => `export { CHIP_FOCUS } from '${STOCK}?x=1'\n`, [STOCK_FIXTURE]],
  // these probes use the value, as production code would; the unused `?raw` form above shows
  // layer 1 is red even when the value is tree-shaken out
  [
    '?raw text, used',
    () => `import text from '${MOCK}?raw'\nglobalThis.probe = text\n`,
    [MOCK_FIXTURE],
  ],
  [
    '?url asset (4140 bytes, over the inline limit: its own .js file)',
    () => `import url from '${MOCK}?url'\nexport { url }\n`,
    [MOCK_FIXTURE],
  ],
  [
    'new URL(…, import.meta.url) asset',
    () => `export const url = new URL('${MOCK}', import.meta.url)\n`,
    [MOCK_FIXTURE],
  ],
  [
    'module worker',
    () => `export const w = new Worker(new URL('${MOCK}', import.meta.url), { type: 'module' })\n`,
    [MOCK_FIXTURE],
  ],
  [
    'a symlink inside src/',
    () => "import { CHIP_FLOW } from './chipsFlow.js'\nexport { CHIP_FLOW }\n",
    [MOCK_FIXTURE],
    { symlink: true },
  ],
  [
    'string concatenation',
    () => "export const p = import('../../tests/fixtures/chips/' + 'chipsMockData.js')\n",
    [MOCK_FIXTURE],
  ],
  [
    'template with ${}',
    () =>
      "const name = 'chipsMockData'\nexport const p = import(`../../tests/fixtures/chips/${name}.js`)\n",
    [MOCK_FIXTURE],
  ],
  ['backtick literal', () => `export const p = import(\`${MOCK}\`)\n`, [MOCK_FIXTURE]],
  ['parenthesised literal', () => `export const p = import(('${MOCK}'))\n`, [MOCK_FIXTURE]],
  [
    'import.meta.glob, used',
    () => "globalThis.probe = import.meta.glob('../../tests/fixtures/chips/*.js')\n",
    GUARDED_FIXTURES,
  ],
]

describe('check:no-test-fixtures-in-build · fixture markers', () => {
  it('both guarded fixtures carry their top-level marker statement in the repo', () => {
    expect(GUARDED_FIXTURES).toEqual([
      'tests/fixtures/chips/chipsMockData.js',
      'tests/fixtures/chips/chipsDemoFixtures.js',
    ])
    expect(fixtureMarkerProblems(ROOT)).toEqual([])
  })

  it.each([
    ['marker statement deleted', (text) => text.replace(/Reflect\.set\([\s\S]*?\)\n/u, '')],
    [
      'marker moved into a function',
      (text) => text.replace(/Reflect\.set\(/u, 'export const f = () => Reflect.set('),
    ],
    [
      'marker names the other fixture',
      (text) => text.replace('chipsMockData.js', 'chipsDemoFixtures.js'),
    ],
  ])('%s → the gate fails before it scans', (_name, mutate) => {
    const text = readFileSync(resolve(ROOT, MOCK_FIXTURE), 'utf8')
    const mutated = mutate(text)
    expect(mutated).not.toBe(text)
    const root = makeRoot(() => 'export const x = 1\n', {
      fixtureText: { [MOCK_FIXTURE]: mutated },
    })
    expect(fixtureMarkerProblems(root)).toEqual([expect.stringContaining(`${MOCK_FIXTURE}:`)])
  })
})

describe('check:no-test-fixtures-in-build · real Vite production build', () => {
  it(
    'a clean build passes; every bypass form that ships a fixture fails and names it',
    async () => {
      const clean = makeRoot(() => 'export const research = { props: {} }\n')
      await productionBuild(clean)
      const cleanRun = runGate(clean)
      expect(cleanRun, 'clean root').toMatchObject({ status: 0 })
      expect(cleanRun.output).toContain('PASS')

      for (const [form, probe, expected, options] of BYPASSES) {
        const root = makeRoot(probe, options)
        await productionBuild(root)
        const { status, output } = runGate(root)
        // soft, so a regression lists every form it reopens
        expect.soft(status, `${form}\n${output}`).toBe(1)
        for (const fixture of expected) {
          expect.soft(output, `${form}: layer 1 names it`).toMatch(manifestNames(fixture))
        }
      }
    },
    MATRIX_BUDGET_MS
  )

  it(
    'without the marker the relay still fails — layer 1 does not depend on the marker',
    async () => {
      const unmarked = readFileSync(resolve(ROOT, MOCK_FIXTURE), 'utf8').replace(
        /Reflect\.set\([\s\S]*?\)\n/u,
        ''
      )
      const [, probe, , options] = BYPASSES.find(([form]) => form.startsWith('R2 A5'))
      const root = makeRoot(probe, { ...options, fixtureText: { [MOCK_FIXTURE]: unmarked } })
      await productionBuild(root)
      const { status, output } = runGate(root)
      expect(status).toBe(1)
      expect(output).toContain(`${MOCK_FIXTURE}: no top-level Reflect.set`)
      expect(output).toMatch(manifestNames(MOCK_FIXTURE))
      expect(output).not.toContain('test fixture shipped')
    },
    MATRIX_BUDGET_MS
  )

  it(
    'layer 2 alone decodes the R3 inline-worker payload (base64) and finds the marker',
    async () => {
      const root = makeRoot(R3_INLINE_PROBE, { extraFiles: R3_RELAY })
      await productionBuild(root)
      const { hits } = scanBuildOutput(join(root, 'dist'))
      expect(hits).toEqual(
        expect.arrayContaining([expect.stringContaining(`${markerFor(MOCK_FIXTURE)} (base64)`)])
      )
      // the plain-text scan of FIX2 saw nothing: the marker exists only inside the payload
      expect(hits.every((hit) => hit.endsWith('(base64)'))).toBe(true)
    },
    MATRIX_BUDGET_MS
  )
})

describe('check:no-test-fixtures-in-build · module manifest fails closed', () => {
  it(
    'the repo config records main and worker builds; a clean worker passes',
    async () => {
      const root = makeRoot(SRC_INLINE_PROBE, {
        extraFiles: {
          'src/components/flowWorker.js': 'self.onmessage = () => self.postMessage(1)\n',
        },
      })
      await productionBuild(root)
      expect(runGate(root)).toMatchObject({ status: 0 })
      const manifest = JSON.parse(readFileSync(join(root, 'dist', MANIFEST_FILE), 'utf8'))
      expect(manifest).toMatchObject({
        version: 1,
        workerPluginWired: true,
        main: { workerImports: ['src/components/flowWorker.js'] },
        workers: [
          { entry: 'src/components/flowWorker.js', moduleIds: ['src/components/flowWorker.js'] },
        ],
      })
      expect(manifest.main.moduleIds).toContain('src/components/AppPanels.jsx')
      // no absolute build-machine path is written into dist/
      expect(JSON.stringify(manifest)).not.toContain(root)
    },
    MATRIX_BUDGET_MS
  )

  it(
    'moduleManifestPlugin() missing from plugins → no manifest → red',
    async () => {
      const root = makeRoot(() => 'export const x = 1\n')
      await productionBuild(
        root,
        derivedConfig(
          root,
          "{ ...config, plugins: config.plugins.filter((p) => p.name !== 'module-manifest') }"
        )
      )
      const { status, output } = runGate(root)
      expect(status).toBe(1)
      expect(output).toContain(`${MANIFEST_FILE}: missing or unreadable`)
    },
    MATRIX_BUDGET_MS
  )

  it(
    'worker plugin missing from worker.plugins → red, and the src-entry worker goes unrecorded',
    async () => {
      const root = makeRoot(SRC_INLINE_PROBE, { extraFiles: SRC_WORKER })
      await productionBuild(
        root,
        derivedConfig(root, '{ ...config, worker: { plugins: () => [] } }')
      )
      const { status, output } = runGate(root)
      expect(status).toBe(1)
      expect(output).toContain('worker.plugins does not declare moduleManifestWorkerPlugin()')
      expect(output).toContain(
        'worker src/components/flowWorker.js was bundled but its build is not recorded'
      )
      // only the worker build could name the fixture; without it layer 1 is blind
      expect(output).not.toMatch(manifestNames(MOCK_FIXTURE))
    },
    MATRIX_BUDGET_MS
  )

  it(
    'a manifest that is empty, from another version, missing a worker record, or holds a malformed list is red',
    async () => {
      const root = makeRoot(SRC_INLINE_PROBE, {
        extraFiles: {
          'src/components/flowWorker.js': 'self.onmessage = () => self.postMessage(1)\n',
        },
      })
      await productionBuild(root)
      const file = join(root, 'dist', MANIFEST_FILE)
      const good = JSON.parse(readFileSync(file, 'utf8'))
      const SRC_ENTRY = 'src/components/flowWorker.js'
      expect(good.workers).toEqual([{ entry: SRC_ENTRY, moduleIds: [SRC_ENTRY] }])
      /** the one recorded worker with `fields` replaced (`undefined` deletes the field) */
      const workerWith = (fields) => {
        const worker = { ...good.workers[0], ...fields }
        for (const key of Object.keys(fields)) if (fields[key] === undefined) delete worker[key]
        return { ...good, workers: [worker] }
      }
      // the untampered record of this real build passes
      expect(runGate(root)).toMatchObject({ status: 0 })
      const cases = [
        [{ ...good, main: { ...good.main, moduleIds: [] } }, 'main build lists no module'],
        [{ ...good, version: 0 }, 'version 0, expected 1'],
        [
          { ...good, workers: [] },
          'worker src/components/flowWorker.js was bundled but its build is not recorded',
        ],
        [{ ...good, workerPluginWired: false }, 'worker.plugins does not declare'],
        // R4-F2: a worker record whose module list is absent or empty is no evidence of
        // that worker's graph — each of these passed while only the entry was cross-checked
        [
          workerWith({ moduleIds: [] }),
          `worker ${SRC_ENTRY} lists no module — the record is empty`,
        ],
        [workerWith({ moduleIds: undefined }), `worker ${SRC_ENTRY}: moduleIds is missing`],
        [workerWith({ moduleIds: null }), `worker ${SRC_ENTRY}: moduleIds is null`],
        [
          workerWith({ entry: 42 }),
          'workers[0]: entry is 42, expected a non-empty root-relative path',
        ],
        [
          workerWith({ moduleIds: [SRC_ENTRY, 7] }),
          `worker ${SRC_ENTRY}: moduleIds[1] is 7, expected a non-empty root-relative path`,
        ],
        [
          workerWith({ moduleIds: ['src/components/AppPanels.jsx'] }),
          `worker ${SRC_ENTRY}: moduleIds does not include its own entry`,
        ],
        [
          workerWith({ moduleIds: [SRC_ENTRY, `${root}/tests/fixtures/chips/x.js`] }),
          `worker ${SRC_ENTRY}: moduleIds[1] is "${root}/tests/fixtures/chips/x.js", expected a non-empty root-relative path`,
        ],
        [{ ...good, workers: {} }, 'workers is an object, expected an array'],
        [{ ...good, main: { ...good.main, moduleIds: null } }, 'main build: moduleIds is null'],
        [{ ...good, main: { ...good.main, assets: undefined } }, 'main build: assets is missing'],
        [
          { ...good, main: { ...good.main, workerImports: 'x' } },
          'main build: workerImports is a string, expected an array',
        ],
      ]
      for (const [manifest, message] of cases) {
        writeFileSync(file, JSON.stringify(manifest))
        const run = runGate(root)
        expect.soft(run.status, message).toBe(1)
        expect.soft(run.output, message).toContain(`${MANIFEST_FILE}: ${message}`)
      }
      writeFileSync(file, '{')
      expect(runGate(root).output).toContain('missing or unreadable')
      rmSync(file)
      expect(runGate(root)).toMatchObject({ status: 1 })
    },
    MATRIX_BUDGET_MS
  )

  it('a missing, empty or wrong build directory fails closed', () => {
    const root = makeRoot(() => 'export const x = 1\n')
    expect(runGate(root).output).toContain('build directory missing')
    expect(runGate(root).status).toBe(1)
    const wrongDir = runGate(root, ['--dist', 'src'])
    expect(wrongDir.status).toBe(1)
    expect(wrongDir.output).toContain('no index.html')
    mkdirSync(join(root, 'empty'))
    writeFileSync(join(root, 'empty/index.html'), '<!doctype html>\n')
    const empty = runGate(root, ['--dist', 'empty'])
    expect(empty.status).toBe(1)
    expect(empty.output).toContain('no .js file')
  })
})

// '.svg' must be image/svg+xml: served as anything else, <use href> renders nothing on either
// side and the R4-F1 rendering assertion below would lose its teeth
const MIME = {
  '.html': 'text/html',
  '.js': 'text/javascript',
  '.json': 'application/json',
  '.svg': 'image/svg+xml',
}

/** serve one dist directory on 127.0.0.1; nothing else */
async function serveDist(dist) {
  const server = createServer((req, res) => {
    const path = new URL(req.url, 'http://x').pathname
    try {
      const body = readFileSync(join(dist, path === '/' ? 'index.html' : path))
      res.writeHead(200, { 'content-type': MIME[extname(path)] ?? 'text/html' }).end(body)
    } catch {
      res.writeHead(404).end()
    }
  })
  await new Promise((done) => server.listen(0, '127.0.0.1', done))
  return { server, origin: `http://127.0.0.1:${server.address().port}` }
}

describe('check:no-test-fixtures-in-build · Chromium loads the counterexample', () => {
  it(
    'the R3 inline worker hands the page the fixture data from the production dist, and the gate is red',
    async () => {
      const probe = () => `${R3_INLINE_PROBE()}${SRC_INLINE_PROBE()}`
      const root = makeRoot(probe, { extraFiles: { ...R3_RELAY, ...SRC_WORKER } })
      await productionBuild(root)
      const { server, origin } = await serveDist(join(root, 'dist'))
      const browser = await chromium.launch({
        executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE || undefined,
      })
      try {
        const page = await browser.newPage()
        const pageErrors = []
        page.on('pageerror', (error) => pageErrors.push(error.message))
        await page.route('**/*', (route) =>
          route.request().url().startsWith(origin) ? route.continue() : route.abort()
        )
        await page.goto(origin)
        await page.waitForFunction(() => globalThis.r3Flow && globalThis.r3SrcFlow, null, {
          timeout: 20_000,
        })
        const flows = await page.evaluate(() => [globalThis.r3Flow, globalThis.r3SrcFlow])
        // a live bypass: both workers really carried the fixture's 8 records
        expect(CHIP_FLOW).toHaveLength(8)
        expect(flows).toEqual([CHIP_FLOW, CHIP_FLOW])
        expect(pageErrors).toEqual([])
        // the marker ran in the worker realm, not the page's
        expect(await page.evaluate(() => globalThis.__TEST_FIXTURE_ONLY__ ?? null)).toBeNull()
      } finally {
        await browser.close()
        await new Promise((done) => server.close(done))
      }
      const { status, output } = runGate(root)
      expect(status).toBe(1)
      expect(output).toContain(`worker tests/fixtures/chips/r3-worker.js module: ${MOCK_FIXTURE}`)
      expect(output).toContain(`worker src/components/flowWorker.js module: ${MOCK_FIXTURE}`)
    },
    MATRIX_BUDGET_MS
  )
})

/** the `assetsInlineLimit` the manifest plugin installs for a given user setting */
function inlineDecision(userLimit, root = '/repo') {
  const plugin = moduleManifestPlugin()
  const result = plugin.config({ build: { assetsInlineLimit: userLimit } })
  plugin.configResolved({ root })
  return result.build.assetsInlineLimit
}

describe('check:no-test-fixtures-in-build · normal assets keep Vite’s own inline decision', () => {
  const small = Buffer.from('x')

  it('tests/ files are never inlined; any other file is handed back to Vite (undefined)', () => {
    for (const userLimit of [undefined, null, 4096]) {
      const decide = inlineDecision(userLimit)
      expect(decide('/repo/tests/fixtures/chips/chipsDemoFixtures.js', small)).toBe(false)
      // undefined, not `content.length < limit`: only Vite sees the import id, so only Vite
      // can apply its .html / .svg#fragment / Git LFS rules
      for (const file of ['/repo/src/sprite.svg', '/repo/src/doc.html', '/repo/src/lfs.png'])
        expect(decide(file, small), `${userLimit} ${file}`).toBeUndefined()
    }
  })

  it('a user function is called and its answer returned as is, undefined included', () => {
    const answers = { '/repo/src/a.png': true, '/repo/src/b.png': false }
    const seen = []
    const decide = inlineDecision((file, content) => {
      seen.push([file, content])
      return answers[file]
    })
    expect(decide('/repo/src/a.png', small)).toBe(true)
    expect(decide('/repo/src/b.png', small)).toBe(false)
    expect(decide('/repo/src/c.png', small)).toBeUndefined()
    expect(decide('/repo/tests/x.png', small)).toBe(false)
    // the tests/ rule wins before the user function runs
    expect(seen).toEqual([
      ['/repo/src/a.png', small],
      ['/repo/src/b.png', small],
      ['/repo/src/c.png', small],
    ])
  })

  it.each([0, 2048, '2048', 4096])(
    'a numeric limit ≤ 4096 (%j) is kept: at or over it no, under it Vite decides',
    (userLimit) => {
      const size = Number(userLimit)
      const decide = inlineDecision(userLimit)
      expect(decide('/repo/tests/x.png', Buffer.alloc(0))).toBe(false)
      for (const length of [0, 1, 2047, 2048, 2049, 4095, 4096, 5000]) {
        expect(decide('/repo/src/a.png', Buffer.alloc(length)), `${userLimit} @ ${length}`).toBe(
          length >= size ? false : undefined
        )
      }
    }
  )

  it.each([8192, 4097, '4097', 'many', Number.NaN])(
    'a limit over 4096 or not a number (%j) fails the build: above 4096 the answer needs the import id',
    (userLimit) => {
      expect(() => inlineDecision(userLimit)).toThrow(
        /build\.assetsInlineLimit = .* is not supported: .*\.html.*\.svg#fragment.*Git LFS/su
      )
    }
  )

  it(
    'a real build with the repo config and another numeric limit is refused',
    async () => {
      const root = makeRoot(() => 'export const x = 1\n')
      await expect(
        productionBuild(
          root,
          derivedConfig(root, '{ ...config, build: { ...config.build, assetsInlineLimit: 8192 } }')
        )
      ).rejects.toThrow('build.assetsInlineLimit = 8192 is not supported')
    },
    MATRIX_BUDGET_MS
  )

  // the repo's own default, the 0 that vite-resolved-src-modules.mjs passes, and one between
  it.each([
    ['the default', undefined],
    ['assetsInlineLimit 0', 0],
    ['assetsInlineLimit 2048', 2048],
  ])(
    '%s: an SVG #fragment, a small .html and a Git LFS placeholder build exactly as without the plugins, and the SVG still renders',
    async (_label, userLimit) => {
      const assets = {
        'src/sprite.svg':
          '<svg xmlns="http://www.w3.org/2000/svg"><symbol id="icon"><rect width="10" height="10" fill="red"/></symbol></svg>',
        'src/doc.html': '<!doctype html><p>R4 normal asset</p>',
        'src/lfs.png': `version https://git-lfs.github.com/spec/v1\noid sha256:${'a'.repeat(64)}\nsize 12345\n`,
        // no exception applies to these two: only the size limit decides
        'src/tiny.txt': 'x'.repeat(100),
        'src/mid.txt': 'x'.repeat(3000),
      }
      // every one is under 4096 bytes: only Vite's exception rules keep the first three out
      // of data: URIs
      for (const text of Object.values(assets)) expect(text.length).toBeLessThan(4096)
      const probe = () =>
        'globalThis.r4AssetUrls = [' +
        ['sprite.svg#icon', 'doc.html', 'lfs.png', 'tiny.txt', 'mid.txt']
          .map((file) => `new URL('../${file}', import.meta.url).href`)
          .join(', ') +
        ']\n'
      const root = makeRoot(probe, { extraFiles: assets })
      const build =
        userLimit === undefined
          ? ''
          : `, build: { ...config.build, assetsInlineLimit: ${userLimit} }`
      await productionBuild(
        root,
        derivedConfig(
          root,
          `{ ...config, plugins: config.plugins.filter((p) => p.name !== 'module-manifest'), worker: { plugins: () => [] }${build} }`
        )
      )
      renameSync(join(root, 'dist'), join(root, 'dist-off'))
      await productionBuild(root, derivedConfig(root, `{ ...config${build} }`))

      const files = (dir) =>
        Object.fromEntries(
          readdirSync(dir, { recursive: true })
            .map(String)
            .filter((name) => statSync(join(dir, name)).isFile())
            .sort()
            .map((name) => [
              name.split('\\').join('/'),
              readFileSync(join(dir, name)).toString('base64'),
            ])
        )
      const off = files(join(root, 'dist-off'))
      const on = files(join(root, 'dist'))
      expect(on[MANIFEST_FILE]).toBeDefined()
      delete on[MANIFEST_FILE]
      // same file set, same bytes: the plugins added only the manifest (soft, so a regression
      // still reaches the URL and rendering checks below)
      expect.soft(Object.keys(on)).toEqual(Object.keys(off))
      expect.soft(on).toEqual(off)
      expect
        .soft(Object.keys(on).filter((name) => name.startsWith('assets/')))
        .toEqual(
          expect.arrayContaining([
            expect.stringMatching(/^assets\/sprite-[\w-]+\.svg$/u),
            expect.stringMatching(/^assets\/doc-[\w-]+\.html$/u),
            expect.stringMatching(/^assets\/lfs-[\w-]+\.png$/u),
          ])
        )

      const browser = await chromium.launch({
        executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE || undefined,
      })
      const seen = {}
      try {
        for (const [side, dist] of [
          ['off', 'dist-off'],
          ['on', 'dist'],
        ]) {
          const { server, origin } = await serveDist(join(root, dist))
          try {
            const page = await browser.newPage()
            const pageErrors = []
            page.on('pageerror', (error) => pageErrors.push(error.message))
            await page.route('**/*', (route) =>
              route.request().url().startsWith(origin) ? route.continue() : route.abort()
            )
            await page.goto(origin)
            await page.waitForFunction(() => globalThis.r4AssetUrls, null, { timeout: 20_000 })
            const urls = await page.evaluate(() => globalThis.r4AssetUrls)
            const bbox = await page.evaluate(async (href) => {
              const ns = 'http://www.w3.org/2000/svg'
              const svg = document.createElementNS(ns, 'svg')
              const use = document.createElementNS(ns, 'use')
              use.setAttribute('href', href)
              svg.append(use)
              document.body.append(svg)
              // the referenced document loads asynchronously
              for (let i = 0; i < 50 && use.getBBox().width === 0; i += 1)
                await new Promise((done) => setTimeout(done, 100))
              const { width, height } = use.getBBox()
              return { width, height }
            }, urls[0])
            seen[side] = {
              urls: urls.map((url) => url.replace(origin, '<origin>')),
              bbox,
              pageErrors,
            }
          } finally {
            await new Promise((done) => server.close(done))
          }
        }
      } finally {
        await browser.close()
      }
      // the size rule alone: inlined under the limit, emitted at or over it
      const size = userLimit ?? 4096
      const expectedTxt = (file, length) =>
        length < size
          ? /^data:text\/plain;base64,/u
          : new RegExp(`^<origin>/assets/${file}-[\\w-]+\\.txt$`, 'u')
      for (const side of ['off', 'on']) {
        const [sprite, doc, lfs, tiny, mid] = seen[side].urls
        expect.soft(tiny, side).toMatch(expectedTxt('tiny', 100))
        expect.soft(mid, side).toMatch(expectedTxt('mid', 3000))
        expect.soft(sprite, side).toMatch(/^<origin>\/assets\/sprite-[\w-]+\.svg#icon$/u)
        expect.soft(doc, side).toMatch(/^<origin>\/assets\/doc-[\w-]+\.html$/u)
        expect.soft(lfs, side).toMatch(/^<origin>\/assets\/lfs-[\w-]+\.png$/u)
        expect
          .soft(
            [sprite, doc, lfs].some((url) => url.startsWith('data:')),
            side
          )
          .toBe(false)
        // the symbol is drawn: 10×10, not the 0×0 of a data: URI that lost #icon
        expect.soft(seen[side].bbox, side).toEqual({ width: 10, height: 10 })
        expect.soft(seen[side].pageErrors, side).toEqual([])
      }
      expect(seen.on.urls).toEqual(seen.off.urls)
      // tests/ assets stay out of data: URIs — the 'small fixture via new URL' bypass above
      // must still be named by layer 1 (that assertion lives in the matrix test)
    },
    MATRIX_BUDGET_MS
  )
})
