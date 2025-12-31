// @vitest-environment node
import {
  copyFileSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  realpathSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, relative, resolve } from 'node:path'
import ts from 'typescript'
import { build } from 'vite'
import { afterEach, describe, expect, it } from 'vitest'
import {
  buildLiveImportGraphDetailed,
  importedEdge,
  isSourceFile,
  parseSource,
  resolveLocalImport,
  unsupportedEdge,
} from '../../../scripts/lib/live-import-graph.mjs'

const ROOT = process.cwd()
const PRODUCTION_ENTRY = 'src/components/chips/ChipsPanel.jsx'
const DEMO_FIXTURE = 'tests/fixtures/chips/chipsMockData.js'
const DEMO_STOCK_FIXTURE = 'tests/fixtures/chips/chipsDemoFixtures.js'
const DEMO_FIXTURES = [DEMO_FIXTURE, DEMO_STOCK_FIXTURE]
const FORBIDDEN_FIXTURE_SYMBOLS =
  /\b(?:CHIP_FLOW|CHIP_WEEKLY_VERDICT|CHIP_RADAR|CHIP_HOLDINGS|CHIP_FOCUS)\b/u
// Parsing every src module (433 files) takes 4.8 s standalone and 7.8 s under Vitest on
// the dev VM at load 20, against the 15 s default; the shared CI runner is slower. The
// whole-src scan and the Vite matrix get explicit budgets, the other cases keep 15 s.
const SRC_SCAN_BUDGET_MS = 60_000
const VITE_MATRIX_BUDGET_MS = 120_000

/**
 * What one source file loads, read by the TypeScript parser the unreachable-module gate
 * walks with (Codex R1 on #1126: a specifier regex missed a `?query` / `#hash` suffix and
 * a comment between `import` and `(`, and Vite bundled the fixture both times). This is a
 * fast development-time hint, not the production line: it reads direct src edges only and
 * does not resolve every specifier Vite does (R2: a relay outside src/, `/@fs/<absolute>`).
 * The production line is `check:no-test-fixtures-in-build`, which reads the module list Vite
 * itself resolved for the main and every worker build (plus a marker scan). `targets` strip query and hash, take root-absolute and
 * optional-extension paths, and are realpath'ed, so a symlink in src/ is followed; `computed` is what no static
 * reader can resolve (concatenation, a template or backtick specifier, `import.meta.glob`)
 * — Vite bundles those too, so the caller fails closed on them.
 */
function moduleEdges(root, file) {
  const sourceFile = parseSource(file, readFileSync(file, 'utf8'))
  const targets = []
  const computed = []
  const visit = (node) => {
    const kind = unsupportedEdge(node)
    if (kind) computed.push(`${kind}: ${node.getText(sourceFile)}`)
    const edge = importedEdge(node)
    const target = edge && resolveLocalImport(file, edge.specifier, root)
    if (target) targets.push({ specifier: edge.specifier, target: realpathSync(target) })
    ts.forEachChild(node, visit)
  }
  visit(sourceFile)
  return { targets, computed }
}

/** every src module that loads a demo fixture, and every specifier that cannot be checked */
function fixtureReferences(root) {
  const fixtures = DEMO_FIXTURES.map((fixture) => realpathSync(resolve(root, fixture)))
  const offenders = new Set()
  const computed = []
  const srcRoot = resolve(root, 'src')
  for (const entry of readdirSync(srcRoot, { recursive: true })) {
    const file = join(srcRoot, String(entry))
    if (!isSourceFile(file) || !statSync(file).isFile()) continue
    const name = relative(root, file)
    const edges = moduleEdges(root, file)
    for (const { specifier, target } of edges.targets) {
      if (fixtures.includes(target)) offenders.add(`${name} -> ${specifier}`)
    }
    for (const text of edges.computed) computed.push(`${name}: ${text}`)
  }
  return { offenders: [...offenders], computed }
}

describe('ChipsPanel production fixture import boundary', () => {
  it('keeps the chips demo fixtures and their symbols outside the production component graph', () => {
    const { files, unsupported } = buildLiveImportGraphDetailed({
      rootDir: ROOT,
      entryPath: PRODUCTION_ENTRY,
    })
    expect(unsupported).toEqual([])
    const closure = files.map((file) => realpathSync(file))
    for (const fixture of DEMO_FIXTURES) {
      expect(closure).not.toContain(realpathSync(resolve(ROOT, fixture)))
    }

    for (const file of closure) {
      expect(readFileSync(file, 'utf8'), file).not.toMatch(FORBIDDEN_FIXTURE_SYMBOLS)
    }
  })

  it(
    'keeps every src module off the moved chips demo fixtures (#1126: never wired into live chips)',
    () => {
      const { offenders, computed } = fixtureReferences(ROOT)
      expect(offenders).toEqual([])
      // a computed specifier can name a fixture and Vite still bundles it: write it as a literal
      expect(computed).toEqual([])
    },
    SRC_SCAN_BUDGET_MS
  )

  it('keeps the locked fixtures available only through explicit demo injection', () => {
    const panelSource = readFileSync(resolve(ROOT, PRODUCTION_ENTRY), 'utf8')
    const demoSource = readFileSync(resolve(ROOT, DEMO_FIXTURE), 'utf8')
    const stockSource = readFileSync(resolve(ROOT, DEMO_STOCK_FIXTURE), 'utf8')

    expect(panelSource).toContain('isDemo && Array.isArray(demoData?.flow)')
    expect(panelSource).toContain('demoData?.weeklyVerdict')
    expect(demoSource).toMatch(/\bCHIP_FLOW\b/u)
    expect(demoSource).toMatch(/\bCHIP_WEEKLY_VERDICT\b/u)
    expect(demoSource).toMatch(/\bCHIP_RADAR\b/u)
    expect(stockSource).toMatch(/\bCHIP_HOLDINGS\b/u)
    expect(stockSource).toMatch(/\bCHIP_FOCUS\b/u)
  })
})

describe('ChipsPanel fixture boundary · the scanner vs a real Vite build', () => {
  const roots = []
  afterEach(() => {
    for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true })
  })

  /** a throwaway root laid out like this repo: the two real fixtures, one probe at AppPanels' depth */
  function makeRoot(probe, { symlink = false } = {}) {
    const root = realpathSync(mkdtempSync(join(tmpdir(), 'chips-boundary-')))
    roots.push(root)
    for (const fixture of DEMO_FIXTURES) {
      mkdirSync(dirname(join(root, fixture)), { recursive: true })
      copyFileSync(resolve(ROOT, fixture), join(root, fixture))
    }
    mkdirSync(join(root, 'src/components'), { recursive: true })
    writeFileSync(
      join(root, 'index.html'),
      '<!doctype html>\n<script type="module" src="/src/components/AppPanels.jsx"></script>\n'
    )
    writeFileSync(join(root, 'src/components/AppPanels.jsx'), probe)
    if (symlink) symlinkSync(`../../${DEMO_FIXTURE}`, join(root, 'src/components/chipsFlow.js'))
    return root
  }

  /** the demo fixtures a production build pulls in: page and worker graphs, emitted assets */
  async function viteBundledFixtures(root) {
    const ids = new Set()
    const collector = () => ({
      name: 'chips-boundary-collect-ids',
      buildEnd() {
        for (const id of this.getModuleIds()) ids.add(id)
      },
      generateBundle(_options, bundle) {
        for (const output of Object.values(bundle)) {
          if (output.type !== 'asset') continue
          const originals = output.originalFileNames ?? [output.originalFileName]
          for (const original of originals) if (original) ids.add(resolve(root, original))
        }
      },
    })
    await build({
      root,
      configFile: false,
      logLevel: 'silent',
      build: { write: false, minify: false, reportCompressedSize: false, assetsInlineLimit: 0 },
      plugins: [collector()],
      worker: { plugins: () => [collector()], rollupOptions: { onwarn() {} } },
    })
    const bundled = [...ids].map((id) => relative(root, id.replace(/[?#].*$/u, '')))
    return DEMO_FIXTURES.filter((fixture) => bundled.includes(fixture))
  }

  const MOCK = `../../${DEMO_FIXTURE}`
  const STOCK = `../../${DEMO_STOCK_FIXTURE}`
  // [form, probe written as src/components/AppPanels.jsx, how the scanner must report it]
  const BYPASSES = [
    [
      'C5: ?query suffix, injected into the research panel as demoData',
      `import { CHIP_FLOW as fixtureFlow } from '${MOCK}?fixture'\nexport const research = { props: { isDemo: true, demoData: { flow: fixtureFlow } } }\n`,
      'named',
    ],
    ['#hash suffix', `import { CHIP_FLOW } from '${MOCK}#flow'\nexport { CHIP_FLOW }\n`, 'named'],
    [
      'root-absolute with ?query',
      `import { CHIP_FLOW } from '/${DEMO_FIXTURE}?fixture'\nexport { CHIP_FLOW }\n`,
      'named',
    ],
    [
      'C6: a comment between import and (',
      `export const p = import /* c */ ('${STOCK}')\n`,
      'named',
    ],
    [
      '/* @vite-ignore */ inside import()',
      `export const p = import(/* @vite-ignore */ '${STOCK}')\n`,
      'named',
    ],
    [
      'a comment between from and the specifier',
      `import { CHIP_FOCUS } from /* c */ '${STOCK}'\nexport { CHIP_FOCUS }\n`,
      'named',
    ],
    [
      'a line comment and a newline between from and the specifier',
      `import { CHIP_FOCUS } from // c\n  '${STOCK}'\nexport { CHIP_FOCUS }\n`,
      'named',
    ],
    ['import() split over lines', `export const p = import(\n  '${STOCK}'\n)\n`, 'named'],
    ['export * from', `export * from '${MOCK}'\n`, 'named'],
    ['re-export with ?query', `export { CHIP_FOCUS } from '${STOCK}?x=1'\n`, 'named'],
    ['?raw text', `import text from '${MOCK}?raw'\nexport { text }\n`, 'named'],
    [
      'new URL(…, import.meta.url) asset',
      `export const url = new URL('${MOCK}', import.meta.url)\n`,
      'named',
    ],
    [
      'module worker',
      `export const w = new Worker(new URL('${MOCK}', import.meta.url), { type: 'module' })\n`,
      'named',
    ],
    [
      'a symlink inside src/',
      "import { CHIP_FLOW } from './chipsFlow.js'\nexport { CHIP_FLOW }\n",
      'named',
      { symlink: true },
    ],
    [
      'string concatenation',
      "export const p = import('../../tests/fixtures/chips/' + 'chipsMockData.js')\n",
      'computed',
    ],
    [
      'template with ${}',
      "const name = 'chipsMockData'\nexport const p = import(`../../tests/fixtures/chips/${name}.js`)\n",
      'computed',
    ],
    ['backtick literal', `export const p = import(\`${MOCK}\`)\n`, 'computed'],
    ['parenthesised literal', `export const p = import(('${MOCK}'))\n`, 'computed'],
    [
      'import.meta.glob',
      "export const all = import.meta.glob('../../tests/fixtures/chips/*.js')\n",
      'computed',
    ],
  ]

  it(
    'every form Vite bundles a fixture through is reported; a clean root is clean on both sides',
    async () => {
      const clean = makeRoot('export const research = { props: {} }\n')
      expect(await viteBundledFixtures(clean)).toEqual([])
      expect(fixtureReferences(clean)).toEqual({ offenders: [], computed: [] })

      for (const [form, probe, reportedAs, options] of BYPASSES) {
        const root = makeRoot(probe, options)
        // the oracle is Vite, not the scanner: each form really puts a fixture in the build;
        // soft, so a regression lists every form it reopens
        expect.soft((await viteBundledFixtures(root)).length, `vite · ${form}`).toBeGreaterThan(0)
        const { offenders, computed } = fixtureReferences(root)
        const probeLine = expect.stringMatching(/^src\/components\/AppPanels\.jsx(?: -> |: )/u)
        expect
          .soft({ offenders, computed }, `scanner · ${form}`)
          .toEqual(
            reportedAs === 'named'
              ? { offenders: [probeLine], computed: [] }
              : { offenders: [], computed: [probeLine] }
          )
      }
    },
    VITE_MATRIX_BUDGET_MS
  )
})
