// @ts-check
// @vitest-environment node
/**
 * Calibration for `check:unreachable-src-modules` (#894; Codex R2 / R4 / R6 on
 * #1117). The oracle is Vite's own build: a throwaway root with an `index.html`
 * is built for real where the question is "what does Vite resolve" (root-absolute
 * specifiers, a computed `resolve.alias`, a second `<script type="module">`, a
 * multi-page `rollupOptions.input`, `?raw` / `?url`, a module worker's sub-build,
 * files consumed as assets, a build that fails). Everything downstream of the resolved set — the manifest
 * grammar, evidence identity and verification, the lifecycle, the git-tracked
 * check — is driven through an injected `viteImpl` so those cases pin the gate's
 * logic and not Vite's speed.
 */
import { afterEach, describe, expect, it } from 'vitest'
import { execFileSync, spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import {
  MANIFEST_PATH,
  canonicalRepoPath,
  checkUnreachableSrcModules,
  computeUnreachableSrcModules,
  readManifest,
  trackedPaths,
  verifyManifestEvidence,
  viteResolvedSrcModules,
} from '../../scripts/check-unreachable-src-modules.mjs'
import { CJS_PATH, ESM_PATH } from '../../scripts/check-contracts-cjs-twin.mjs'
import { buildLiveImportGraph } from '../../scripts/lib/live-import-graph.mjs'
import { cjsFromEsmSource } from '../../scripts/lib/contracts-cjs-from-esm.mjs'

/** @type {string[]} */
const roots = []
afterEach(() => {
  for (const root of roots.splice(0)) fs.rmSync(root, { recursive: true, force: true })
})

const HTML = (...scripts) =>
  `<!doctype html>\n<html><body>\n${scripts
    .map((src) => `<script type="module" src="${src}"></script>`)
    .join('\n')}\n</body></html>\n`

/**
 * @param {Record<string, string>} files
 * @param {Array<Record<string, any>>} manifestModules
 */
function makeRoot(files, manifestModules) {
  // realpath: macOS tmp dirs are symlinks and Vite names html chunks from the real root
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'unreachable-src-')))
  roots.push(root)
  const all = {
    'index.html': HTML('/src/main.jsx'),
    'src/main.jsx': "import './live.js'\n",
    'src/live.js': 'export const live = 1\n',
    'src/types.d.ts': 'export {}\n',
    ...files,
  }
  for (const [rel, content] of Object.entries(all)) {
    const full = path.join(root, rel)
    fs.mkdirSync(path.dirname(full), { recursive: true })
    fs.writeFileSync(full, content)
  }
  fs.mkdirSync(path.join(root, 'config'), { recursive: true })
  fs.writeFileSync(path.join(root, MANIFEST_PATH), JSON.stringify({ modules: manifestModules }))
  return root
}

/**
 * A stand-in for `vite.build` that reports exactly the ids given (root-relative),
 * plus the noise a real build carries: query suffixes, virtual ids, node_modules.
 * @param {string} root
 * @param {string[]} resolved
 */
function fakeVite(root, resolved) {
  return {
    build: async ({ plugins }) => {
      const ids = [
        ...resolved.map((rel) => path.join(root, rel)),
        `${path.join(root, 'src/live.js')}?raw`,
        '\0vite/preload-helper.js',
        path.join(root, 'node_modules/react/index.js'),
      ]
      plugins[0].buildEnd.call({ getModuleIds: () => ids })
    },
  }
}

/** the page graph every fixture shares */
const PAGE = ['src/main.jsx', 'src/live.js']
const lifecycle = { trackingIssue: '#1126', disposition: 'delete', exitCriteria: 'module deleted' }
const orphan = { 'src/orphan.js': 'export const o = 1\n' }

describe('check:unreachable-src-modules · the oracle is Vite (real builds)', () => {
  it('resolves what Vite resolves: ?raw / ?url, a literal dynamic import, a module worker and its dependency, a second <script type="module">; never *.d.ts', async () => {
    const root = makeRoot(
      {
        'index.html': HTML('/src/main.jsx', '/src/second.js'),
        'src/main.jsx':
          "import './live.js'\nimport raw from './raw-target.js?raw'\nimport u from './url-target.js?url'\nexport const p = import('./dyn.js')\nexport const w = new Worker(new URL('./worker.js', import.meta.url), { type: 'module' })\nexport { raw, u }\n",
        'src/raw-target.js': 'export const r = 1\n',
        'src/url-target.js': 'export const u = 1\n',
        'src/dyn.js': 'export const d = 1\n',
        'src/worker.js': "import './worker-dep.js'\nself.onmessage = () => {}\n",
        'src/worker-dep.js': 'export const wd = 1\n',
        'src/second.js': 'export const s = 1\n',
        'src/still-orphan.js': 'export const s = 1\n',
      },
      []
    )
    expect([...(await viteResolvedSrcModules(root)).all].sort()).toEqual([
      'src/dyn.js',
      'src/live.js',
      'src/main.jsx',
      'src/raw-target.js',
      'src/second.js',
      'src/url-target.js',
      'src/worker-dep.js',
      'src/worker.js',
    ])
    expect(await computeUnreachableSrcModules(root)).toEqual(['src/still-orphan.js'])
  })

  it('a file production consumes as an ASSET — new URL(…, import.meta.url), CSS url() — is consumed: reachable, not a dead module (Codex R8)', async () => {
    const root = makeRoot(
      {
        'src/main.jsx':
          "import './live.js'\nimport './style.css'\nexport const asset = new URL('./asset-target.js', import.meta.url)\n",
        'src/style.css': '.x { background: url(./css-asset.js); }\n',
        'src/asset-target.js': 'export const a = 1\n',
        'src/css-asset.js': 'export const c = 1\n',
        'src/orphan.js': 'export const o = 1\n',
      },
      []
    )
    // (the stylesheet is a module id too; the inventory only counts JS/TS modules)
    expect([...(await viteResolvedSrcModules(root)).all].sort()).toEqual([
      'src/asset-target.js',
      'src/css-asset.js',
      'src/live.js',
      'src/main.jsx',
      'src/style.css',
    ])
    expect(await computeUnreachableSrcModules(root)).toEqual(['src/orphan.js'])
  })

  it('Codex R8 differential: a manifest\u2019d module re-wired through new URL(…, import.meta.url) is STALE, never a green tree', async () => {
    const declared = [
      { path: 'src/asset-target.js', reason: 'test-fed', tests: ['tests/w.test.js'], ...lifecycle },
    ]
    const files = {
      'src/asset-target.js': 'export const a = 1\n',
      'tests/w.test.js': "import * as m from '../src/asset-target.js'\nexport const t = m\n",
    }
    // before the rewire: declared, unreachable, evidence holds → green
    const before = await checkUnreachableSrcModules(makeRoot(files, declared))
    expect(before.ok).toBe(true)
    // after the rewire: production consumes it as an asset → the entry is stale → red
    const after = await checkUnreachableSrcModules(
      makeRoot(
        {
          ...files,
          'src/main.jsx':
            "import './live.js'\nexport const asset = new URL('./asset-target.js', import.meta.url)\n",
        },
        declared
      )
    )
    expect(after.ok).toBe(false)
    expect(after.stale.map((m) => `${m.path}:${m.why}`)).toEqual([
      'src/asset-target.js:now reachable',
    ])
  })

  it('Codex R6: a root-absolute /src import, a COMPUTED resolve.alias, a second script tag and a multi-page input are reachable — a manifest entry wired that way is stale, never a false green', async () => {
    const declared = (file) => [
      { path: file, reason: 'test-fed', tests: ['tests/w.test.js'], ...lifecycle },
    ]
    const witness = (file) => ({
      'tests/w.test.js': `import * as m from '../${file}'\nexport const t = m\n`,
    })
    const cases = {
      'root-absolute /src specifier': makeRoot(
        {
          'src/main.jsx': "import './live.js'\nimport '/src/target.js'\n",
          'src/target.js': 'export const t = 1\n',
          ...witness('src/target.js'),
        },
        declared('src/target.js')
      ),
      'computed resolve.alias key': makeRoot(
        {
          'vite.config.js':
            "import { fileURLToPath } from 'node:url'\nconst key = ['@'].join('')\nexport default { resolve: { alias: { [key]: fileURLToPath(new URL('./src', import.meta.url)) } } }\n",
          'src/main.jsx': "import './live.js'\nimport '@/target.js'\n",
          'src/target.js': 'export const t = 1\n',
          ...witness('src/target.js'),
        },
        declared('src/target.js')
      ),
      'second <script type="module"> in index.html': makeRoot(
        {
          'index.html': HTML('/src/main.jsx', '/src/target.js'),
          'src/target.js': 'export const t = 1\n',
          ...witness('src/target.js'),
        },
        declared('src/target.js')
      ),
      'multi-page rollupOptions.input': makeRoot(
        {
          'vite.config.js':
            "import { fileURLToPath } from 'node:url'\nconst page = (p) => fileURLToPath(new URL(p, import.meta.url))\nexport default { build: { rollupOptions: { input: { main: page('./index.html'), admin: page('./admin.html') } } } }\n",
          'admin.html': HTML('/src/target.js'),
          'src/target.js': 'export const t = 1\n',
          ...witness('src/target.js'),
        },
        declared('src/target.js')
      ),
    }
    for (const [kind, root] of Object.entries(cases)) {
      expect(await computeUnreachableSrcModules(root), kind).toEqual([])
      const result = await checkUnreachableSrcModules(root)
      expect(result.oracle, kind).toBe('vite')
      expect(result.ok, kind).toBe(false)
      expect(
        result.stale.map((m) => `${m.path}:${m.why}`),
        kind
      ).toEqual(['src/target.js:now reachable'])
    }
  })

  it('Codex R10: the module universe is every extension Vite resolves — a dead .cjs / .mts / .cts is undeclared, a .d.ts / .d.mts / .d.cts is never a module', async () => {
    const root = makeRoot(
      {
        'src/orphan.cjs': 'module.exports = 1\n',
        'src/orphan.mts': 'export const m = 1\n',
        'src/orphan.cts': 'export const c = 1\n',
        'src/types.d.mts': 'export {}\n',
        'src/types.d.cts': 'export {}\n',
      },
      []
    )
    expect(await computeUnreachableSrcModules(root)).toEqual([
      'src/orphan.cjs',
      'src/orphan.cts',
      'src/orphan.mts',
    ])
    const result = await checkUnreachableSrcModules(root)
    expect(result.ok).toBe(false)
    expect(result.undeclared).toEqual(['src/orphan.cjs', 'src/orphan.cts', 'src/orphan.mts'])
  })

  it('a root reached through a symlink (macOS /tmp, /var/folders) is realpath’ed first: Vite names its html chunk from the real root, so the build completes', async () => {
    const real = makeRoot({}, [])
    const linkDir = fs.mkdtempSync(path.join(os.tmpdir(), 'unreachable-src-link-'))
    roots.push(linkDir)
    const link = path.join(linkDir, 'root')
    fs.symlinkSync(real, link)
    expect(fs.realpathSync(link)).toBe(real)
    expect(link).not.toBe(real)
    expect([...(await viteResolvedSrcModules(link)).all].sort()).toEqual([
      'src/live.js',
      'src/main.jsx',
    ])
    expect(await computeUnreachableSrcModules(link)).toEqual([])
  })

  it('Codex R16: the query classifier is one token authority — real Vite vs the walker agree on every cell of the query matrix (worker anywhere → code; raw / url anywhere → asset; inline on a script → code)', async () => {
    const fixtureJs = "import './orphan.js'\nexport const f = 1\n"
    const fixtureTs = "import './orphan.js'\nexport const f: number = 1\n"
    const cells = [
      [
        '?v=1&raw (asset)',
        "import raw from './fixture.js?v=1&raw'\nconsole.log(raw)\n",
        { 'src/fixture.js': fixtureJs },
        false,
      ],
      [
        '?raw&inline (asset)',
        "import raw from './fixture.js?raw&inline'\nconsole.log(raw)\n",
        { 'src/fixture.js': fixtureJs },
        false,
      ],
      [
        '.ts?url (asset)',
        "import u from './fixture.ts?url'\nconsole.log(u)\n",
        { 'src/fixture.ts': fixtureTs },
        false,
      ],
      [
        '.ts?inline (code)',
        "import { f } from './fixture.ts?inline'\nconsole.log(f)\n",
        { 'src/fixture.ts': fixtureTs },
        true,
      ],
      [
        '?url&worker (code)',
        "import W from './fixture.js?url&worker'\nconsole.log(W)\n",
        { 'src/fixture.js': fixtureJs },
        true,
      ],
      [
        '?worker&url (code)',
        "import W from './fixture.js?worker&url'\nconsole.log(W)\n",
        { 'src/fixture.js': fixtureJs },
        true,
      ],
      [
        'new Worker(new URL(…), { type: module }) (code)',
        "const w = new Worker(new URL('./fixture.js', import.meta.url), { type: 'module' })\nconsole.log(w)\n",
        { 'src/fixture.js': fixtureJs },
        true,
      ],
      // Codex R18: Vite's flags are BARE tokens — `?raw=1` / `?url=1` are ordinary query
      // parameters and the file executes
      [
        '?raw=1 (code — a parameter, not the bare flag)',
        "import { f } from './fixture.js?raw=1'\nconsole.log(f)\n",
        { 'src/fixture.js': fixtureJs },
        true,
      ],
      [
        '?url=1 (code — a parameter, not the bare flag)',
        "import { f } from './fixture.js?url=1'\nconsole.log(f)\n",
        { 'src/fixture.js': fixtureJs },
        true,
      ],
      // Codex R20: Vite tests its flag regex on the WHOLE id — `raw` followed by `#` is not
      // the bare flag (the walker used to strip the fragment first and read bare `raw`)
      [
        '?raw#hash (code — the flag is not bounded by & or end)',
        "import { f } from './fixture.js?raw#hash'\nconsole.log(f)\n",
        { 'src/fixture.js': fixtureJs },
        true,
      ],
      [
        '?url#hash (code — the flag is not bounded by & or end)',
        "import { f } from './fixture.js?url#hash'\nconsole.log(f)\n",
        { 'src/fixture.js': fixtureJs },
        true,
      ],
      [
        '?raw&#hash (asset — the & closes the flag before the fragment)',
        "import raw from './fixture.js?raw&#hash'\nconsole.log(raw)\n",
        { 'src/fixture.js': fixtureJs },
        false,
      ],
    ]
    for (const [label, main, files, reached] of cells) {
      const root = makeRoot({ 'src/main.jsx': main, ...files, ...orphan }, [])
      const vite = await viteResolvedSrcModules(root)
      const walker = buildLiveImportGraph({ rootDir: root, entryPath: 'src/main.jsx' }).map((f) =>
        path.relative(root, f)
      )
      expect(vite.all.has('src/orphan.js'), `vite · ${label}`).toBe(reached)
      expect(walker.includes('src/orphan.js'), `walker · ${label}`).toBe(reached)
      // the fixture itself is reached either way; its KIND is what differs
      expect(vite.all.has(Object.keys(files)[0]), `vite fixture · ${label}`).toBe(true)
      expect(vite.code.has(Object.keys(files)[0]), `vite kind · ${label}`).toBe(reached)
    }
    // evidence RED: a test that only reads the module's text through `?v=1&raw` does not feed it
    const evidence = await checkUnreachableSrcModules(
      makeRoot(
        {
          ...orphan,
          'tests/fixture.js': "import '../src/orphan.js'\n",
          'tests/r.test.js': "import raw from './fixture.js?v=1&raw'\nexport const t = raw\n",
        },
        [{ path: 'src/orphan.js', reason: 'test-fed', tests: ['tests/r.test.js'], ...lifecycle }]
      ),
      { viteImpl: fakeVite(makeRoot({}, []), PAGE) }
    )
    expect(evidence.invalid.map((m) => m.why)).toEqual([
      'listed test(s) do not import it (transitively): tests/r.test.js',
    ])
  })

  it('a build Vite cannot complete is not an answer: the gate rejects instead of reporting a clean tree', async () => {
    const root = makeRoot({ 'src/main.jsx': "import './live.js'\nimport './missing.js'\n" }, [])
    await expect(checkUnreachableSrcModules(root)).rejects.toThrow(/missing\.js|resolve|Could not/u)
  })
})

describe('check:unreachable-src-modules · the CLI exit is observed from OUTSIDE (Codex R12: CI only reads the exit code)', () => {
  const script = path.resolve(
    path.dirname(fileURLToPath(import.meta.url)),
    '../../scripts/check-unreachable-src-modules.mjs'
  )
  const runCli = (root) =>
    spawnSync(process.execPath, [script, '--root', root], { encoding: 'utf8', timeout: 120_000 })

  it('exit 1 with the finding on an undeclared module, exit 0 with PASS on a clean tree, exit 1 when the build cannot answer', () => {
    const red = runCli(makeRoot(orphan, []))
    expect(red.status).toBe(1)
    expect(red.stdout).toMatch(/UNDECLARED src\/orphan\.js/u)
    expect(red.stdout).toMatch(/FAIL · undeclared=1/u)

    const green = runCli(makeRoot({}, []))
    expect(green.status).toBe(0)
    expect(green.stdout).toMatch(/PASS · 0 module\(s\) Vite does not resolve/u)

    const broken = runCli(
      makeRoot({ 'src/main.jsx': "import './live.js'\nimport './missing.js'\n" }, [])
    )
    expect(broken.status).toBe(1)
    expect(broken.stdout).toMatch(/FAIL · oracle or manifest error/u)
  })
})

describe('check:unreachable-src-modules · the resolved set is read strictly from the build', () => {
  it('strips query suffixes, keeps only this root’s src/ modules, and refuses a build that produced no graph', async () => {
    const root = makeRoot({}, [])
    const resolved = await viteResolvedSrcModules(root, { viteImpl: fakeVite(root, PAGE) })
    expect([...resolved.all].sort()).toEqual(['src/live.js', 'src/main.jsx'])
    // the `?raw` id the fake build carries is an ASSET, not code (Codex R16)
    expect([...resolved.code].sort()).toEqual(['src/live.js', 'src/main.jsx'])
    await expect(
      viteResolvedSrcModules(root, { viteImpl: { build: async () => {} } })
    ).rejects.toThrow(/produced no module graph/u)
  })
})

describe('check:unreachable-src-modules · manifest and evidence (injected oracle)', () => {
  const run = (root, resolved = PAGE, options = {}) =>
    checkUnreachableSrcModules(root, { viteImpl: fakeVite(root, resolved), ...options })

  it('is red on an undeclared unreachable module; a non-git root skips the tracked check and says so', async () => {
    const root = makeRoot(orphan, [])
    const result = await run(root)
    expect(result.ok).toBe(false)
    expect(result.undeclared).toEqual(['src/orphan.js'])
    expect(result.stale).toEqual([])
    expect(result.trackedCheck).toBe('skipped: not a git checkout')
  })

  it('is green when every unreachable module is declared with a reason whose evidence holds', async () => {
    const root = makeRoot(
      {
        ...orphan,
        'tests/orphan.test.js': "import { o } from '../src/orphan.js'\nexport const t = o\n",
      },
      [{ path: 'src/orphan.js', reason: 'test-fed', tests: ['tests/orphan.test.js'], ...lifecycle }]
    )
    const result = await run(root)
    expect(result.invalid).toEqual([])
    expect(result.ok).toBe(true)
  })

  it('is red on a stale entry: declared but now resolved by Vite, or the file is gone', async () => {
    const reachable = makeRoot(
      { 'src/wired.js': 'export const w = 1\n', 'tests/x.test.js': "import '../src/wired.js'\n" },
      [{ path: 'src/wired.js', reason: 'test-fed', tests: ['tests/x.test.js'], ...lifecycle }]
    )
    const r1 = await run(reachable, [...PAGE, 'src/wired.js'])
    expect(r1.ok).toBe(false)
    expect(r1.stale.map((m) => `${m.path}:${m.why}`)).toEqual(['src/wired.js:now reachable'])

    const gone = makeRoot({}, [
      { path: 'src/deleted.js', reason: 'test-fed', tests: ['tests/x.test.js'], ...lifecycle },
    ])
    const r2 = await run(gone)
    expect(r2.ok).toBe(false)
    expect(r2.stale.map((m) => `${m.path}:${m.why}`)).toEqual(['src/deleted.js:file missing'])
  })

  it('rejects a manifest entry without a known reason, without evidence, with a duplicate or a non-canonical path', () => {
    const reject = (modules, pattern) =>
      expect(() => readManifest(makeRoot(orphan, modules))).toThrow(pattern)
    reject([{ path: 'src/orphan.js', reason: 'because' }], /malformed/u)
    reject(
      [{ path: 'src/orphan.js', reason: 'test-fed', ...lifecycle }],
      /needs non-empty `tests`/u
    )
    reject(
      [{ path: 'src/orphan.js', reason: 'test-fed', tests: [], ...lifecycle }],
      /needs non-empty `tests`/u
    )
    reject([{ path: 'src/orphan.js', reason: 'runtime-import' }], /needs non-empty `importers`/u)
    reject(
      [{ path: 'src/orphan.js', reason: 'server-import', importers: ['api/x.js'] }],
      /malformed/u
    )
    reject(
      [{ path: 'src/orphan.js', reason: 'script-import', importers: ['scripts/x.mjs'] }],
      /malformed/u
    )
    reject([{ path: 'src/orphan.js', reason: 'cjs-twin' }], /needs non-empty `twin`/u)
    reject(
      [
        { path: 'src/orphan.js', reason: 'test-fed', tests: ['tests/a.test.js'], ...lifecycle },
        { path: 'src/orphan.js', reason: 'test-fed', tests: ['tests/b.test.js'], ...lifecycle },
      ],
      /duplicated/u
    )
    for (const bad of [
      './src/orphan.js',
      'src/../src/orphan.js',
      '/src/orphan.js',
      'src\\orphan.js',
    ]) {
      reject(
        [{ path: bad, reason: 'test-fed', tests: ['tests/a.test.js'], ...lifecycle }],
        /path must be canonical/u
      )
    }
  })

  it('Codex R6: a test importer is not a reason to keep a module — test-fed needs trackingIssue (#n), a disposition and exit criteria', () => {
    const base = { path: 'src/orphan.js', reason: 'test-fed', tests: ['tests/a.test.js'] }
    const reject = (entry, pattern) =>
      expect(() => readManifest(makeRoot(orphan, [entry]))).toThrow(pattern)
    reject(
      { ...base, disposition: 'delete', exitCriteria: 'x' },
      /needs `trackingIssue` like "#123"/u
    )
    reject(
      { ...base, trackingIssue: '1126', disposition: 'delete', exitCriteria: 'x' },
      /`trackingIssue`/u
    )
    reject(
      { ...base, trackingIssue: '#1126', exitCriteria: 'x' },
      /needs `disposition` in delete \| rewire \| move-fixture \| governance/u
    )
    reject(
      { ...base, trackingIssue: '#1126', disposition: 'keep', exitCriteria: 'x' },
      /`disposition`/u
    )
    reject({ ...base, trackingIssue: '#1126', disposition: 'rewire' }, /non-empty `exitCriteria`/u)
    reject(
      { ...base, trackingIssue: '#1126', disposition: 'rewire', exitCriteria: '  ' },
      /`exitCriteria`/u
    )
    expect(readManifest(makeRoot(orphan, [{ ...base, ...lifecycle }]))).toHaveLength(1)
    // the lifecycle is a test-fed obligation only
    expect(
      readManifest(
        makeRoot(orphan, [
          { path: 'src/orphan.js', reason: 'runtime-import', importers: ['api/x.js'] },
        ])
      )
    ).toHaveLength(1)
  })

  it('test-fed: a listed test must exist and must import the module (transitively; a computed import vouches for nothing)', async () => {
    const missing = await run(
      makeRoot(orphan, [
        {
          path: 'src/orphan.js',
          reason: 'test-fed',
          tests: ['tests/does-not-exist.test.js'],
          ...lifecycle,
        },
      ])
    )
    expect(missing.ok).toBe(false)
    expect(missing.invalid.map((m) => m.why)).toEqual([
      'test missing: tests/does-not-exist.test.js',
    ])

    const unrelated = await run(
      makeRoot({ ...orphan, 'tests/other.test.js': "import '../src/live.js'\n" }, [
        { path: 'src/orphan.js', reason: 'test-fed', tests: ['tests/other.test.js'], ...lifecycle },
      ])
    )
    expect(unrelated.invalid.map((m) => m.why)).toEqual([
      'listed test(s) do not import it (transitively): tests/other.test.js',
    ])

    const computed = await run(
      makeRoot(
        {
          ...orphan,
          'tests/computed.test.js': "const n = '../src/orphan.js'\nexport const p = import(n)\n",
        },
        [
          {
            path: 'src/orphan.js',
            reason: 'test-fed',
            tests: ['tests/computed.test.js'],
            ...lifecycle,
          },
        ]
      )
    )
    expect(computed.invalid.map((m) => m.why)).toEqual([
      'listed test(s) do not import it (transitively): tests/computed.test.js',
    ])

    // Codex R12: EVERY listed witness must reach — one true, one false is invalid, naming the false one
    const oneFalse = await run(
      makeRoot(
        {
          ...orphan,
          'tests/good.test.js': "import { o } from '../src/orphan.js'\nexport const t = o\n",
          'tests/unrelated.test.js': "import '../src/live.js'\n",
        },
        [
          {
            path: 'src/orphan.js',
            reason: 'test-fed',
            tests: ['tests/good.test.js', 'tests/unrelated.test.js'],
            ...lifecycle,
          },
        ]
      )
    )
    expect(oneFalse.invalid.map((m) => m.why)).toEqual([
      'listed test(s) do not import it (transitively): tests/unrelated.test.js',
    ])

    const transitive = await run(
      makeRoot(
        {
          ...orphan,
          'src/band.jsx': "import { o } from './orphan.js'\nexport const b = o\n",
          'tests/panel.test.jsx': "import { b } from '../src/band.jsx'\nexport const t = b\n",
        },
        [
          {
            path: 'src/orphan.js',
            reason: 'test-fed',
            tests: ['tests/panel.test.jsx'],
            ...lifecycle,
          },
          {
            path: 'src/band.jsx',
            reason: 'test-fed',
            tests: ['tests/panel.test.jsx'],
            ...lifecycle,
          },
        ]
      )
    )
    expect(transitive.invalid).toEqual([])
    expect(transitive.ok).toBe(true)
  })

  it('runtime-import: a listed importer must exist, be a source module under a runtime root, and import the module', async () => {
    const missing = await run(
      makeRoot(orphan, [
        { path: 'src/orphan.js', reason: 'runtime-import', importers: ['api/nope.js'] },
      ])
    )
    expect(missing.invalid.map((m) => m.why)).toEqual(['importer missing: api/nope.js'])

    const unrelated = await run(
      makeRoot({ ...orphan, 'api/x.js': "import '../src/live.js'\n" }, [
        { path: 'src/orphan.js', reason: 'runtime-import', importers: ['api/x.js'] },
      ])
    )
    expect(unrelated.invalid.map((m) => m.why)).toEqual([
      'listed importer(s) do not import it (transitively): api/x.js',
    ])
    // Codex R12: one true importer does not vouch for a false one beside it
    const oneFalse = await run(
      makeRoot(
        {
          ...orphan,
          'api/good.js': "import { o } from '../src/orphan.js'\nexport default o\n",
          'api/unrelated.js': "import '../src/live.js'\n",
        },
        [
          {
            path: 'src/orphan.js',
            reason: 'runtime-import',
            importers: ['api/good.js', 'api/unrelated.js'],
          },
        ]
      )
    )
    expect(oneFalse.ok).toBe(false)
    expect(oneFalse.invalid.map((m) => m.why)).toEqual([
      'listed importer(s) do not import it (transitively): api/unrelated.js',
    ])

    // Codex R4: a shell file is not an importer — any substring (even a comment) would pass
    const shell = await run(
      makeRoot(
        {
          ...orphan,
          'scripts/run.sh':
            '# see src/orphan.js\nnode --input-type=module -e "import(\'./src/orphan.js\')"\n',
        },
        [{ path: 'src/orphan.js', reason: 'runtime-import', importers: ['scripts/run.sh'] }]
      )
    )
    expect(shell.ok).toBe(false)
    expect(shell.invalid.map((m) => m.why)).toEqual([
      'importer scripts/run.sh is not a source module (shell / text files are not importers)',
    ])

    for (const importer of [
      'api/x.js',
      'scripts/run.mjs',
      'workers/w.js',
      'agent-bridge-standalone/b.js',
    ]) {
      const ok = await run(
        makeRoot(
          { ...orphan, [importer]: "import { o } from '../src/orphan.js'\nexport default o\n" },
          [{ path: 'src/orphan.js', reason: 'runtime-import', importers: [importer] }]
        )
      )
      expect(ok.invalid, importer).toEqual([])
      expect(ok.ok, importer).toBe(true)
    }
  })

  it('Codex R4 / R6: evidence has a CANONICAL identity — never the module itself, never under src/, never written with ../ or ./, only its own root', async () => {
    const cases = [
      [
        { path: 'src/orphan.js', reason: 'test-fed', tests: ['src/orphan.js'], ...lifecycle },
        'test src/orphan.js is the module itself',
      ],
      [
        { path: 'src/orphan.js', reason: 'test-fed', tests: ['src/other.js'], ...lifecycle },
        'test src/other.js is under src/ (a src module cannot vouch for a src module)',
      ],
      [
        {
          path: 'src/orphan.js',
          reason: 'test-fed',
          tests: ['tests/../src/orphan.js'],
          ...lifecycle,
        },
        'test tests/../src/orphan.js is not written canonically (tests/../src/orphan.js → src/orphan.js)',
      ],
      [
        { path: 'src/orphan.js', reason: 'test-fed', tests: ['./tests/x.test.js'], ...lifecycle },
        'test ./tests/x.test.js is not written canonically (./tests/x.test.js → tests/x.test.js)',
      ],
      [
        {
          path: 'src/orphan.js',
          reason: 'test-fed',
          tests: ['../outside/x.test.js'],
          ...lifecycle,
        },
        'test ../outside/x.test.js is not a canonical in-repo path',
      ],
      [
        { path: 'src/orphan.js', reason: 'runtime-import', importers: ['src/orphan.js'] },
        'importer src/orphan.js is the module itself',
      ],
      [
        { path: 'src/orphan.js', reason: 'runtime-import', importers: ['src/other.js'] },
        'importer src/other.js is under src/ (a src module cannot vouch for a src module)',
      ],
      [
        { path: 'src/orphan.js', reason: 'test-fed', tests: ['scripts/run.mjs'], ...lifecycle },
        'test scripts/run.mjs is outside the test-fed evidence roots (tests/)',
      ],
      [
        { path: 'src/orphan.js', reason: 'runtime-import', importers: ['tests/x.test.js'] },
        'importer tests/x.test.js is outside the runtime-import evidence roots (api/, scripts/, workers/, agent-bridge-standalone/)',
      ],
    ]
    for (const [entry, why] of cases) {
      const result = await run(
        makeRoot(
          {
            'src/orphan.js': 'export const o = 1\n',
            'src/other.js': "import { o } from './orphan.js'\nexport const x = o\n",
            'scripts/run.mjs': "import { o } from '../src/orphan.js'\nconsole.log(o)\n",
            'api/x.js': "import { o } from '../src/orphan.js'\nexport default o\n",
            'tests/x.test.js': "import { o } from '../src/orphan.js'\nexport const t = o\n",
          },
          [entry]
        )
      )
      expect(result.ok, why).toBe(false)
      expect(
        result.invalid.map((m) => m.why),
        why
      ).toEqual([why])
    }
  })

  it('canonicalRepoPath: normalises, refuses absolute / escaping / empty', () => {
    expect(canonicalRepoPath('tests/../src/orphan.js')).toBe('src/orphan.js')
    expect(canonicalRepoPath('./tests/x.test.js')).toBe('tests/x.test.js')
    expect(canonicalRepoPath('tests\\x.test.js')).toBe('tests/x.test.js')
    expect(canonicalRepoPath('../x.js')).toBeNull()
    expect(canonicalRepoPath('/abs/x.js')).toBeNull()
    expect(canonicalRepoPath('C:\\x.js')).toBeNull()
    expect(canonicalRepoPath('   ')).toBeNull()
    expect(canonicalRepoPath('.')).toBeNull()
  })

  it('cjs-twin is ONLY the generated contracts pair, verified by running its verifier (Codex R14: a twin that merely existed was an allowlist)', async () => {
    const esm = "import { z } from 'zod'\nexport const A = z\nexport default {\n  A,\n}\n"
    const pair = { [ESM_PATH]: esm, [CJS_PATH]: cjsFromEsmSource(esm) }
    const entry = { path: CJS_PATH, reason: 'cjs-twin', twin: ESM_PATH }
    const withEsm = [...PAGE, ESM_PATH]

    // Codex R14's hostile: an arbitrary orphan naming a production-reachable, unrelated .mjs
    const unrelated = await run(
      makeRoot(
        { 'src/orphan.cjs': 'module.exports = 1\n', 'src/unrelated.mjs': 'export const u = 1\n' },
        [{ path: 'src/orphan.cjs', reason: 'cjs-twin', twin: 'src/unrelated.mjs' }]
      ),
      [...PAGE, 'src/unrelated.mjs']
    )
    expect(unrelated.invalid.map((m) => m.why)).toEqual([
      `cjs-twin is only the generated pair ${CJS_PATH} ↔ ${ESM_PATH} (verifier: check:contracts-cjs-twin); another pair needs its own verifier, not this reason`,
    ])
    // the real CJS pointing at another twin (Codex R14 ran this on the live tree: it passed)
    const rewired = await run(
      makeRoot(pair, [{ path: CJS_PATH, reason: 'cjs-twin', twin: 'src/main.jsx' }]),
      withEsm
    )
    expect(rewired.invalid.map((m) => m.why.split(' (')[0])).toEqual([
      `cjs-twin is only the generated pair ${CJS_PATH} ↔ ${ESM_PATH}`,
    ])

    const twinMissing = await run(makeRoot({ [CJS_PATH]: pair[CJS_PATH] }, [entry]))
    expect(twinMissing.invalid.map((m) => m.why)).toEqual([`twin missing: ${ESM_PATH}`])

    // the pair exists but the generated file drifted (Codex R12's `slice(0, 2)` shape)
    const drifted = await run(
      makeRoot(
        { ...pair, [CJS_PATH]: pair[CJS_PATH].replace('const A = z', 'const A = z.slice(0, 2)') },
        [entry]
      ),
      withEsm
    )
    expect(drifted.invalid.map((m) => m.why)).toEqual([
      `${CJS_PATH} is not the transform of ${ESM_PATH} (check:contracts-cjs-twin is red)`,
    ])
    // the authority uses syntax the transform refuses: the verifier's error is the finding
    const unsupported = await run(
      makeRoot(
        { ...pair, [ESM_PATH]: esm.replace('export const A = z', 'export const A = z, B = 2') },
        [entry]
      ),
      withEsm
    )
    expect(unsupported.invalid.map((m) => m.why)).toEqual([
      'twin verifier failed: [contracts-cjs-twin] unsupported module syntax at index.mjs:2: compound export (2 declarators)',
    ])

    const ok = await run(makeRoot(pair, [entry]), withEsm)
    expect(ok.invalid).toEqual([])
    expect(ok.ok).toBe(true)
  })

  it('a witness reaches only what it EXECUTES (Codex R14): a type-only import and text imported as ?raw do not reach the module; a value import, and the module itself as the ?raw asset, do', async () => {
    const orphanTs = { 'src/orphan.ts': 'export const o = 1\nexport type OrphanType = number\n' }
    const declare = (tests) => [{ path: 'src/orphan.ts', reason: 'test-fed', tests, ...lifecycle }]
    const typeOnly = await run(
      makeRoot(
        {
          ...orphanTs,
          'tests/w.test.ts':
            "import type { OrphanType } from '../src/orphan.ts'\nexport const t: OrphanType = 1\n",
        },
        declare(['tests/w.test.ts'])
      )
    )
    expect(typeOnly.invalid.map((m) => m.why)).toEqual([
      'listed test(s) do not import it (transitively): tests/w.test.ts',
    ])
    const inlineTypeOnly = await run(
      makeRoot(
        {
          ...orphanTs,
          'tests/w.test.ts':
            "import { type OrphanType } from '../src/orphan.ts'\nexport const t: OrphanType = 1\n",
        },
        declare(['tests/w.test.ts'])
      )
    )
    expect(inlineTypeOnly.invalid.map((m) => m.why)).toEqual([
      'listed test(s) do not import it (transitively): tests/w.test.ts',
    ])
    // the test reads a fixture as TEXT; the fixture's text mentions the module
    const rawText = await run(
      makeRoot(
        {
          ...orphanTs,
          'tests/fixture.js': "import '../src/orphan.ts'\n",
          'tests/r.test.js': "import raw from './fixture.js?raw'\nexport const t = raw\n",
        },
        declare(['tests/r.test.js'])
      )
    )
    expect(rawText.invalid.map((m) => m.why)).toEqual([
      'listed test(s) do not import it (transitively): tests/r.test.js',
    ])
    // positive controls: a value import; the module itself consumed as the ?raw asset
    const value = await run(
      makeRoot(
        {
          ...orphanTs,
          'tests/v.test.ts': "import { o } from '../src/orphan.ts'\nexport const t = o\n",
        },
        declare(['tests/v.test.ts'])
      )
    )
    expect(value.invalid).toEqual([])
    const directRaw = await run(
      makeRoot(
        {
          ...orphanTs,
          'tests/d.test.js': "import raw from '../src/orphan.ts?raw'\nexport const t = raw\n",
        },
        declare(['tests/d.test.js'])
      )
    )
    expect(directRaw.invalid).toEqual([])
    // the same two false witnesses as runtime importers
    const runtime = await run(
      makeRoot(
        {
          ...orphanTs,
          'api/t.ts':
            "import type { OrphanType } from '../src/orphan.ts'\nexport const t: OrphanType = 1\n",
          'api/fixture.js': "import '../src/orphan.ts'\n",
          'api/r.js': "import raw from './fixture.js?raw'\nexport const t = raw\n",
          'api/v.js': "import { o } from '../src/orphan.ts'\nexport const t = o\n",
        },
        [
          {
            path: 'src/orphan.ts',
            reason: 'runtime-import',
            importers: ['api/t.ts', 'api/r.js', 'api/v.js'],
          },
        ]
      )
    )
    expect(runtime.invalid.map((m) => m.why)).toEqual([
      'listed importer(s) do not import it (transitively): api/t.ts, api/r.js',
    ])
  })

  it('the universe is the JS / TS source-module family: a dead src/*.json is out of scope by design (Codex R14), not a finding', async () => {
    const root = makeRoot({ 'src/orphan.json': '{"a":1}\n' }, [])
    expect(await computeUnreachableSrcModules(root, { viteImpl: fakeVite(root, PAGE) })).toEqual([])
    const result = await run(root)
    expect(result.ok).toBe(true)
    expect(result.undeclared).toEqual([])
  })

  it('on a git checkout every module and evidence path must be tracked; untracked is red, and the receipt says the check ran', async () => {
    const root = makeRoot(
      {
        ...orphan,
        'src/untracked.js': 'export const u = 1\n',
        'tests/orphan.test.js': "import { o } from '../src/orphan.js'\nexport const t = o\n",
        'tests/untracked.test.js': "import { u } from '../src/untracked.js'\nexport const t = u\n",
        [ESM_PATH]: "import { z } from 'zod'\nexport const A = z\n",
        [CJS_PATH]: cjsFromEsmSource("import { z } from 'zod'\nexport const A = z\n"),
      },
      [
        {
          path: 'src/orphan.js',
          reason: 'test-fed',
          tests: ['tests/orphan.test.js'],
          ...lifecycle,
        },
        {
          path: 'src/untracked.js',
          reason: 'test-fed',
          tests: ['tests/untracked.test.js'],
          ...lifecycle,
        },
        { path: CJS_PATH, reason: 'cjs-twin', twin: ESM_PATH },
      ]
    )
    execFileSync('git', ['init', '-q'], { cwd: root })
    execFileSync(
      'git',
      [
        'add',
        '--',
        'index.html',
        'src/main.jsx',
        'src/live.js',
        'src/orphan.js',
        'tests/orphan.test.js',
        CJS_PATH,
        'config',
      ],
      { cwd: root }
    )
    const tracked = trackedPaths(root)
    expect(tracked && tracked.has('src/orphan.js')).toBe(true)
    expect(tracked && tracked.has('src/untracked.js')).toBe(false)

    const result = await run(root, [...PAGE, ESM_PATH])
    expect(result.trackedCheck).toBe('checked')
    expect(result.ok).toBe(false)
    expect(result.invalid.map((m) => `${m.path}: ${m.why}`)).toEqual([
      'src/untracked.js: module is not tracked by git',
      `${CJS_PATH}: twin not tracked by git: ${ESM_PATH}`,
    ])

    // evidence itself untracked
    execFileSync('git', ['add', '--', 'src/untracked.js', ESM_PATH], { cwd: root })
    const evidence = await run(root, [...PAGE, ESM_PATH])
    expect(evidence.invalid.map((m) => `${m.path}: ${m.why}`)).toEqual([
      'src/untracked.js: test not tracked by git: tests/untracked.test.js',
    ])

    // an explicit `tracked: null` opts out and the receipt says so
    const skipped = await run(root, [...PAGE, ESM_PATH], { tracked: null })
    expect(skipped.trackedCheck).toBe('skipped: not a git checkout')
    expect(skipped.invalid).toEqual([])
    expect(verifyManifestEvidence(root, readManifest(root), { tracked: null })).toEqual([])
  })
})
