// @vitest-environment node
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  renameSync,
  rmSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs'
import { execFileSync } from 'node:child_process'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  DEFAULT_INVENTORY_PATH,
  DEFAULT_RETIREMENTS_PATH,
  INVENTORY_SCHEMA_VERSION,
  SCENARIOS_WITHOUT_STATIC_CANDIDATES,
  buildLiveImportGraph,
  checkGlobalTapTargetInventory,
  collectCandidatesFromSource,
  collectLiveCandidates,
  compareCandidateInventory,
  validateScenarioCandidateCoverage,
  writeInventory,
} from '../../scripts/check-global-tap-target-inventory.mjs'
import {
  GLOBAL_TAP_TARGET_RUNTIME_FIXTURES,
  GLOBAL_TAP_TARGET_SCENARIO_IDS,
  GLOBAL_TAP_TARGET_STATE_ROOTS,
  describeCheckpointCoverageMismatch,
} from '../e2e/helpers/globalTapTargetFixtures.mjs'

const temporaryRoots = []

afterEach(() => {
  for (const rootDir of temporaryRoots.splice(0)) {
    rmSync(rootDir, { recursive: true, force: true })
  }
})

async function createTemporaryInventoryWorkspace(mainSource, extraSources = {}) {
  const rootDir = mkdtempSync(join(tmpdir(), 'global-tap-target-inventory-'))
  temporaryRoots.push(rootDir)
  mkdirSync(resolve(rootDir, 'src'), { recursive: true })
  mkdirSync(resolve(rootDir, 'tests/e2e/fixtures'), { recursive: true })
  writeFileSync(resolve(rootDir, 'src/main.jsx'), mainSource)
  // the file set is Vite's: every fixture root is a Vite project with a page entry
  if (!extraSources['index.html']) {
    writeFileSync(
      resolve(rootDir, 'index.html'),
      '<!doctype html><html><body><script type="module" src="/src/main.jsx"></script></body></html>\n'
    )
  }
  for (const [relativePath, sourceText] of Object.entries(extraSources)) {
    const absolutePath = resolve(rootDir, relativePath)
    mkdirSync(resolve(absolutePath, '..'), { recursive: true })
    writeFileSync(absolutePath, sourceText)
  }

  const { files, candidates } = await collectLiveCandidates({ rootDir })
  const document = {
    schemaVersion: INVENTORY_SCHEMA_VERSION,
    entry: 'src/main.jsx',
    baseline: {
      reachableFiles: files.length,
      candidates: candidates.length,
      jsxCandidates: candidates.filter((candidate) => candidate.syntax === 'jsx').length,
      createElementCandidates: candidates.filter(
        (candidate) => candidate.syntax === 'createElement'
      ).length,
    },
    entries: candidates.map((candidate) => ({ ...candidate, scenarios: ['shell.base'] })),
  }
  const inventoryPath = resolve(rootDir, DEFAULT_INVENTORY_PATH)
  const retirementsPath = resolve(rootDir, DEFAULT_RETIREMENTS_PATH)
  writeFileSync(inventoryPath, `${JSON.stringify(document, null, 2)}\n`)
  writeFileSync(retirementsPath, '[]\n')
  return { rootDir, inventoryPath, retirementsPath, document }
}

// A synthetic workspace is not the app: the helper above maps its controls to shell.base only,
// so the checkpoint-coverage rule (#886 F4) sees every other checkpoint empty. Declaring them
// keeps the rule running on these workspaces instead of switching it off.
const SYNTHETIC_EMPTY_CHECKPOINT = Object.freeze({
  reason: 'synthetic workspace: no app surface renders this checkpoint',
  evidence: 'createTemporaryInventoryWorkspace maps every candidate to shell.base only',
  verifiedAt: '2026-10-15',
})
const declareEmpty = (scenarioIds) =>
  Object.fromEntries(scenarioIds.map((scenarioId) => [scenarioId, SYNTHETIC_EMPTY_CHECKPOINT]))

describe('collectLiveCandidates · only CODE is parsed for controls (Codex R16 on #1117)', () => {
  it('a <button> inside a `?raw` JSX fixture, or inside a file named only through new URL(…, import.meta.url), is a ghost — never a candidate; the same file imported as code is', async () => {
    const ghost = 'export function Ghost() {\n  return <button data-testid="ghost">x</button>\n}\n'
    const raw = await createTemporaryInventoryWorkspace(
      "import raw from './ghost.jsx?raw'\nconsole.log(raw)\n",
      { 'src/ghost.jsx': ghost }
    )
    expect(raw.document.entries.map((e) => e.file)).not.toContain('src/ghost.jsx')
    const url = await createTemporaryInventoryWorkspace(
      "const u = new URL('./ghost.jsx', import.meta.url)\nconsole.log(u)\n",
      { 'src/ghost.jsx': ghost }
    )
    expect(url.document.entries.map((e) => e.file)).not.toContain('src/ghost.jsx')
    // positive control: imported as code, the button is a live control
    const code = await createTemporaryInventoryWorkspace(
      "import { Ghost } from './ghost.jsx'\nconsole.log(Ghost)\n",
      { 'src/ghost.jsx': ghost }
    )
    expect(code.document.entries.map((e) => `${e.file}/${e.testId}`)).toContain(
      'src/ghost.jsx/ghost'
    )
    // Codex R18: `?raw=1` is a query PARAMETER, not Vite's bare `raw` flag — the file
    // executes and its button is a live control (the `=`-prefix classifier dropped it)
    const live =
      'export function Live() {\n  return <button data-testid="raw-param-live">x</button>\n}\n'
    const param = await createTemporaryInventoryWorkspace(
      "import { Live } from './live.jsx?raw=1'\nconsole.log(Live)\n",
      { 'src/live.jsx': live }
    )
    expect(param.document.entries.map((e) => `${e.file}/${e.testId}`)).toContain(
      'src/live.jsx/raw-param-live'
    )
    // Codex R20: `?raw#hash` is not the bare flag either (real Vite executes the file) —
    // the pre-`#` split read bare `raw` and this button vanished from the inventory
    const hashLive =
      'export function Live() {\n  return <button data-testid="raw-hash-live">x</button>\n}\n'
    const hash = await createTemporaryInventoryWorkspace(
      "import { Live } from './live.jsx?raw#hash'\nconsole.log(Live)\n",
      { 'src/live.jsx': hashLive }
    )
    expect(hash.document.entries.map((e) => `${e.file}/${e.testId}`)).toContain(
      'src/live.jsx/raw-hash-live'
    )
  })
})

// The live-repo walk (import graph + candidate scan over ~400 files) is deterministic: every
// no-argument call in this file returns the same answer, and this file made SIX of them. That was
// fine locally but crossed vitest's 15s PER-TEST timeout on the self-hosted runner, where this
// suite shares a loaded box with production — an intermittent red on PRs touching unrelated code.
// A false alarm erodes a gate faster than a missing one (issue #909).
//
// Memoize each walk SEPARATELY. A single combined cache would make whichever test runs first pay
// for all three at once — slower than before for that one test, which is exactly the number the
// per-test timeout measures.
const walkCache = new Map()
function memoWalk(key, compute) {
  if (!walkCache.has(key)) walkCache.set(key, compute())
  return walkCache.get(key)
}
const liveInventory = () => memoWalk('inventory', () => checkGlobalTapTargetInventory())
const liveGraph = () => memoWalk('graph', buildLiveImportGraph)

// Even one walk can take double-digit seconds on the loaded runner. The default 15s is a latency
// budget, not a correctness signal — raise it here rather than let a slow box report a false defect.
vi.setConfig({ testTimeout: 60_000 })

// These cases each invoke the Vite production-graph build. CI attempt 1 on runs
// 36708445897 and 37154523416 failed them at the 60 s limit; Vitest reported
// case durations of 70,392 ms and 60,165 ms, respectively. Give only these cases
// a conservative 180 s timeout; all other cases keep 60 s.
const PRODUCTION_BUILD_BUDGET_MS = 180_000

describe('global tap-target static inventory', () => {
  it(
    'derives coverage metadata from the current reachable graph',
    async () => {
      // One Vite build per case: checkGlobalTapTargetInventory() already runs
      // collectLiveCandidates() and returns its files/candidates. Calling both here made
      // this single case pay for two full production builds, which on the shared 4-core
      // runner under the full suite swung between 57 s and 78 s against the 60 s budget.
      // The direct no-argument call is checked in the next case, with its own budget.
      const result = await liveInventory()
      const { files, candidates } = result
      const relativeFiles = files.map((file) => file.replace(`${process.cwd()}/`, ''))
      const jsxCandidates = candidates.filter((candidate) => candidate.syntax === 'jsx').length

      expect(relativeFiles).toContain('src/main.jsx')
      expect(relativeFiles).not.toContain('src/App.routes.jsx')
      expect(relativeFiles.some((file) => file.startsWith('src/pages/'))).toBe(false)
      expect(result.document.baseline).toEqual({
        reachableFiles: files.length,
        candidates: candidates.length,
        jsxCandidates,
        createElementCandidates: candidates.length - jsxCandidates,
      })
      expect(result.document.baseline).not.toHaveProperty('minimumCandidates')
      expect(result.document).not.toHaveProperty('sourceFileRetirements')
      expect(result.sourceFileRetirements).toEqual(
        JSON.parse(readFileSync(resolve(DEFAULT_RETIREMENTS_PATH), 'utf8'))
      )
      expect(candidates.some((candidate) => candidate.syntax === 'jsx')).toBe(true)
      expect(candidates.some((candidate) => candidate.syntax === 'createElement')).toBe(true)
      expect(candidates.some((candidate) => candidate.tag === 'Button')).toBe(true)
      expect(candidates.some((candidate) => candidate.tag === 'a')).toBe(true)
      expect(candidates.some((candidate) => candidate.tag === 'summary')).toBe(true)
      expect(candidates.some((candidate) => ['div', 'span'].includes(candidate.tag))).toBe(true)
    },
    PRODUCTION_BUILD_BUDGET_MS
  )

  it(
    'the public collectLiveCandidates() default (rootDir = cwd) walks the real repo',
    async () => {
      // The coverage case above reads the inventory wrapper, which always passes rootDir.
      // This keeps the exported no-argument entry under test (Codex review on #1154: a
      // broken default rootDir left the whole file green). Expected values come from the
      // checked-in inventory JSON and git, never from a second live build: comparing against
      // liveInventory() cost a second Vite build whenever this case ran with a cold cache.
      const direct = await collectLiveCandidates()
      const inventory = JSON.parse(readFileSync(resolve(DEFAULT_INVENTORY_PATH), 'utf8'))
      const root = `${process.cwd()}/`
      const relativeFiles = direct.files.map((file) => file.replace(root, ''))

      // Candidates: every public field, entry by entry (not just the fingerprint).
      const FIELDS = ['fingerprint', 'file', 'component', 'tag', 'syntax', 'testId', 'identity']
      const project = (list) =>
        list
          .map((item) => Object.fromEntries(FIELDS.map((field) => [field, item[field]])))
          .sort((left, right) => left.fingerprint.localeCompare(right.fingerprint, 'en'))
      expect(project(direct.candidates)).toEqual(project(inventory.entries))

      // Files: the checked-in inventory records only the count, so check each path is a
      // real, tracked source file under src/ and that every candidate's file is in the set.
      // Residual limit: swapping one real, candidate-free file for another would still pass;
      // no independent stored oracle holds the full reachable set (main never checked it either).
      const jsx = direct.candidates.filter((candidate) => candidate.syntax === 'jsx').length
      expect({
        reachableFiles: direct.files.length,
        candidates: direct.candidates.length,
        jsxCandidates: jsx,
        createElementCandidates: direct.candidates.length - jsx,
      }).toEqual(inventory.baseline)
      const tracked = new Set(
        execFileSync('git', ['ls-files', '-z', '--', 'src'], { encoding: 'utf8' }).split('\0')
      )
      expect(
        relativeFiles.filter((file) => !file.startsWith('src/') || !tracked.has(file))
      ).toEqual([])
      expect(relativeFiles).toContain('src/main.jsx')
      const fileSet = new Set(relativeFiles)
      // Unique: with the count pinned, a duplicate path would silently stand in for a missing one.
      expect(fileSet.size).toBe(relativeFiles.length)
      expect(
        [...new Set(inventory.entries.map((entry) => entry.file))].filter(
          (file) => !fileSet.has(file)
        )
      ).toEqual([])
    },
    PRODUCTION_BUILD_BUDGET_MS
  )

  it('keeps fingerprints stable when only line positions change', async () => {
    const filePath = resolve('src/__tap-target-fingerprint-fixture.jsx')
    const source = `
      import { createElement as h } from 'react'
      export function Fixture() {
        return <button data-testid="stable-control">Save</button>
      }
      export function HFixture() {
        return h('a', { href: '/proof', 'data-testid': 'stable-link' }, 'Proof')
      }
    `
    const shifted = `\n\n\n${source.replace('return <button', '\n\nreturn <button')}`

    const before = collectCandidatesFromSource({ filePath, sourceText: source })
    const after = collectCandidatesFromSource({ filePath, sourceText: shifted })
    expect(after.map((candidate) => candidate.fingerprint)).toEqual(
      before.map((candidate) => candidate.fingerprint)
    )
    expect(before.every((candidate) => !/:\d+/u.test(candidate.fingerprint))).toBe(true)
  })

  it('keeps ARIA options in the interactive inventory after the CmdK semantic change', async () => {
    const candidates = collectCandidatesFromSource({
      filePath: resolve('src/components/__aria-option-control.jsx'),
      sourceText:
        'export function OptionControl(){return <div role="option" onClick={()=>{}}>Open</div>}',
    })

    expect(candidates.map((candidate) => candidate.fingerprint)).toEqual([
      'src/components/__aria-option-control.jsx::OptionControl::div::role=option',
    ])
  })

  it('makes a newly added unsized control fail the frozen mapping comparison', async () => {
    const { candidates, document } = await liveInventory()
    const synthetic = collectCandidatesFromSource({
      filePath: resolve('src/components/__new-unsized-control.jsx'),
      sourceText:
        'export function NewControl(){return <button data-testid="new-unsized">new</button>}',
    })
    const comparison = compareCandidateInventory([...candidates, ...synthetic], document.entries)

    expect(comparison.missing.map((candidate) => candidate.testId)).toContain('new-unsized')
    expect(comparison.stale).toHaveLength(0)
  })

  it('refuses to let --write erase a changed control from a surviving source file', async () => {
    const originalSource =
      'export function LiveControl(){return <button data-testid="surviving-control">Save</button>}\n'
    const { rootDir, inventoryPath, document } =
      await createTemporaryInventoryWorkspace(originalSource)
    writeFileSync(
      resolve(rootDir, 'src/main.jsx'),
      'export function LiveControl(){return <button>Save</button>}\n'
    )
    const beforeWrite = readFileSync(inventoryPath, 'utf8')

    await expect(writeInventory({ rootDir })).rejects.toThrow(
      new RegExp(document.entries[0].fingerprint.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&'), 'u')
    )
    expect(readFileSync(inventoryPath, 'utf8')).toBe(beforeWrite)

    await expect(
      writeInventory({ rootDir, acceptedRemovedFiles: ['src/main.jsx'] })
    ).rejects.toThrow(/cannot retire inventory controls from a source file that still exists/u)
    expect(readFileSync(inventoryPath, 'utf8')).toBe(beforeWrite)
  })

  it('allows an exact file rename but refuses one that drops an inventoried control', async () => {
    const originalSource = `
      export function RenamedControl() {
        return <>
          <button data-testid="kept-after-rename">Keep</button>
          <button data-testid="lost-during-rename">Lose</button>
        </>
      }
    `
    const { rootDir, inventoryPath } = await createTemporaryInventoryWorkspace(
      "import { RenamedControl } from './Original.jsx'\nexport default RenamedControl\n",
      { 'src/Original.jsx': originalSource }
    )
    renameSync(resolve(rootDir, 'src/Original.jsx'), resolve(rootDir, 'src/Renamed.jsx'))
    writeFileSync(
      resolve(rootDir, 'src/Renamed.jsx'),
      originalSource.replace(
        '\n          <button data-testid="lost-during-rename">Lose</button>',
        ''
      )
    )
    writeFileSync(
      resolve(rootDir, 'src/main.jsx'),
      "import { RenamedControl } from './Renamed.jsx'\nexport default RenamedControl\n"
    )
    const beforeWrite = readFileSync(inventoryPath, 'utf8')
    const renamedFiles = [{ from: 'src/Original.jsx', to: 'src/Renamed.jsx' }]

    await expect(writeInventory({ rootDir, renamedFiles })).rejects.toThrow(
      /rename src\/Original\.jsx -> src\/Renamed\.jsx would lose inventoried controls[\s\S]*lost-during-rename/u
    )
    expect(readFileSync(inventoryPath, 'utf8')).toBe(beforeWrite)

    writeFileSync(resolve(rootDir, 'src/Renamed.jsx'), originalSource)
    const document = await writeInventory({ rootDir, renamedFiles })
    expect(document.entries.map((entry) => entry.fingerprint)).toEqual([
      'src/Renamed.jsx::RenamedControl::button::data-testid=kept-after-rename',
      'src/Renamed.jsx::RenamedControl::button::data-testid=lost-during-rename',
    ])
    expect(document.sourceFileRetirements).toEqual([
      {
        file: 'src/Original.jsx',
        disposition: 'renamed',
        replacementFile: 'src/Renamed.jsx',
        authorization: '--rename-file=src/Original.jsx:src/Renamed.jsx',
        fingerprints: [
          'src/Original.jsx::RenamedControl::button::data-testid=kept-after-rename',
          'src/Original.jsx::RenamedControl::button::data-testid=lost-during-rename',
        ],
      },
    ])
  })

  it('treats an unreachable but still-present source file as graph regression', async () => {
    const { rootDir, inventoryPath } = await createTemporaryInventoryWorkspace(
      "import { ImportedControl } from './ImportedControl.jsx'\nexport default ImportedControl\n",
      {
        'src/ImportedControl.jsx':
          'export function ImportedControl(){return <button data-testid="graph-control">Graph</button>}\n',
      }
    )
    writeFileSync(resolve(rootDir, 'src/main.jsx'), 'export const appEntry = true\n')
    const beforeWrite = readFileSync(inventoryPath, 'utf8')

    await expect(
      writeInventory({
        rootDir,
        acceptedRemovedFiles: ['src/ImportedControl.jsx'],
      })
    ).rejects.toThrow(/cannot retire inventory controls from a source file that still exists/u)
    expect(readFileSync(inventoryPath, 'utf8')).toBe(beforeWrite)
  })

  it('refuses a rename disguised as --accept-removed-file when the controls reappear in a new file', async () => {
    const originalSource = `
      export function RenamedControl() {
        return <>
          <button data-testid="kept-after-rename">Keep</button>
          <button data-testid="lost-during-rename">Lose</button>
        </>
      }
    `
    const { rootDir, inventoryPath, retirementsPath } = await createTemporaryInventoryWorkspace(
      "import { RenamedControl } from './Original.jsx'\nexport default RenamedControl\n",
      { 'src/Original.jsx': originalSource }
    )
    renameSync(resolve(rootDir, 'src/Original.jsx'), resolve(rootDir, 'src/Renamed.jsx'))
    writeFileSync(
      resolve(rootDir, 'src/Renamed.jsx'),
      originalSource.replace(
        '\n          <button data-testid="lost-during-rename">Lose</button>',
        ''
      )
    )
    writeFileSync(
      resolve(rootDir, 'src/main.jsx'),
      "import { RenamedControl } from './Renamed.jsx'\nexport default RenamedControl\n"
    )
    const beforeWrite = readFileSync(inventoryPath, 'utf8')
    const beforeRetirements = readFileSync(retirementsPath, 'utf8')

    await expect(
      writeInventory({ rootDir, acceptedRemovedFiles: ['src/Original.jsx'] })
    ).rejects.toThrow(/looks like a rename, not a deletion/u)
    expect(readFileSync(inventoryPath, 'utf8')).toBe(beforeWrite)
    expect(readFileSync(retirementsPath, 'utf8')).toBe(beforeRetirements)
  })

  it('still accepts a genuine deletion when a new unrelated file adds different controls', async () => {
    const { rootDir } = await createTemporaryInventoryWorkspace(
      "import { DeletedControl } from './DeletedControl.jsx'\nexport default DeletedControl\n",
      {
        'src/DeletedControl.jsx':
          'export function DeletedControl(){return <button data-testid="deleted-control">Delete</button>}\n',
      }
    )
    unlinkSync(resolve(rootDir, 'src/DeletedControl.jsx'))
    writeFileSync(
      resolve(rootDir, 'src/main.jsx'),
      "import { FreshControl } from './FreshControl.jsx'\nexport default FreshControl\n"
    )
    writeFileSync(
      resolve(rootDir, 'src/FreshControl.jsx'),
      'export function FreshControl(){return <button data-testid="unrelated-fresh">Fresh</button>}\n'
    )

    const document = await writeInventory({
      rootDir,
      acceptedRemovedFiles: ['src/DeletedControl.jsx'],
    })
    expect(document.entries.map((entry) => entry.testId)).toEqual(['unrelated-fresh'])
    expect(document.sourceFileRetirements.map((retirement) => retirement.file)).toEqual([
      'src/DeletedControl.jsx',
    ])
  })

  it('records an exact, review-visible retirement before removing a deleted source file', async () => {
    const { rootDir, inventoryPath, retirementsPath } = await createTemporaryInventoryWorkspace(
      "import { DeletedControl } from './DeletedControl.jsx'\nexport default DeletedControl\n",
      {
        'src/DeletedControl.jsx':
          'export function DeletedControl(){return <button data-testid="deleted-control">Delete</button>}\n',
      }
    )
    unlinkSync(resolve(rootDir, 'src/DeletedControl.jsx'))
    writeFileSync(resolve(rootDir, 'src/main.jsx'), 'export const appEntry = true\n')

    await expect(writeInventory({ rootDir })).rejects.toThrow(
      /rerun with --accept-removed-file=src\/DeletedControl\.jsx/u
    )

    const document = await writeInventory({
      rootDir,
      acceptedRemovedFiles: ['src/DeletedControl.jsx'],
    })
    expect(document.entries).toHaveLength(0)
    expect(document.sourceFileRetirements).toEqual([
      {
        file: 'src/DeletedControl.jsx',
        disposition: 'deleted',
        authorization: '--accept-removed-file=src/DeletedControl.jsx',
        fingerprints: [
          'src/DeletedControl.jsx::DeletedControl::button::data-testid=deleted-control',
        ],
      },
    ])
    expect(JSON.parse(readFileSync(inventoryPath, 'utf8'))).not.toHaveProperty(
      'sourceFileRetirements'
    )
    expect(JSON.parse(readFileSync(retirementsPath, 'utf8'))).toEqual(
      document.sourceFileRetirements
    )
  })

  it('requires the checked-in fixture to exist before --write can update it', async () => {
    const { rootDir, inventoryPath } = await createTemporaryInventoryWorkspace(
      'export function LiveControl(){return <button data-testid="live-control">Live</button>}\n'
    )
    unlinkSync(inventoryPath)

    await expect(writeInventory({ rootDir })).rejects.toThrow(
      /cannot update a missing tap-target inventory/u
    )
  })

  it('requires the standalone retirement ledger before checking or writing', async () => {
    const { rootDir, retirementsPath } = await createTemporaryInventoryWorkspace(
      'export function LiveControl(){return <button data-testid="live-control">Live</button>}\n'
    )
    unlinkSync(retirementsPath)

    await expect(checkGlobalTapTargetInventory({ rootDir })).rejects.toThrow(
      /Tap-target retirement ledger does not exist/u
    )
    await expect(writeInventory({ rootDir })).rejects.toThrow(
      /cannot update a missing tap-target retirement ledger/u
    )
  })

  it('rejects a retirement ledger embedded back into the large inventory fixture', async () => {
    const { rootDir, inventoryPath } = await createTemporaryInventoryWorkspace(
      'export function LiveControl(){return <button data-testid="live-control">Live</button>}\n'
    )
    const document = JSON.parse(readFileSync(inventoryPath, 'utf8'))
    document.sourceFileRetirements = []
    writeFileSync(inventoryPath, `${JSON.stringify(document, null, 2)}\n`)

    await expect(checkGlobalTapTargetInventory({ rootDir })).rejects.toThrow(
      /inventory must not embed sourceFileRetirements/u
    )
  })

  it('keeps the checked-in inventory fully mapped to named runtime scenarios', async () => {
    const result = await liveInventory()
    expect(result.document.entries).toHaveLength(result.candidates.length)
    expect(
      result.document.entries.every(
        (entry) =>
          (Array.isArray(entry.scenarios) && entry.scenarios.length > 0) ||
          Boolean(entry.exclusion?.reason && entry.exclusion?.evidence)
      )
    ).toBe(true)
  })

  it('records the hidden duplicate Trade upload hook as an evidenced non-interactive control', async () => {
    const result = await liveInventory()
    const entry = result.document.entries.find(
      (candidate) =>
        candidate.fingerprint ===
        'src/components/trade/TradeWizardStep1Upload.jsx::TradeWizardStep1Upload::input::data-testid=trade-upload-input'
    )

    expect(entry?.scenarios).toBeUndefined()
    expect(entry?.exclusion?.reason).toContain('Hidden compatibility upload hook')
    expect(entry?.exclusion?.evidence).toContain('associated #fi input')
  })

  it('keeps at least 18 named state fixtures and executes every catalog checkpoint once', async () => {
    const fixtureScenarioIds = GLOBAL_TAP_TARGET_RUNTIME_FIXTURES.flatMap(
      (fixture) => fixture.scenarioIds
    )
    expect(GLOBAL_TAP_TARGET_RUNTIME_FIXTURES.length).toBeGreaterThanOrEqual(18)
    expect(new Set(fixtureScenarioIds).size).toBe(fixtureScenarioIds.length)
    expect([...fixtureScenarioIds].sort()).toEqual([...GLOBAL_TAP_TARGET_SCENARIO_IDS].sort())
  })

  it('Codex R12: the file set is what Vite resolves — a control behind a COMPUTED alias key or a .cjs config is inventoried, and a computed import() that production cannot load is not', async () => {
    const button = 'export const b = <button>go</button>\n'
    const aliasedMjs = await createTemporaryInventoryWorkspace("import '@/target.jsx'\n", {
      'src/target.jsx': button,
      'vite.config.mjs':
        "import { fileURLToPath } from 'node:url'\nconst key = ['alia', 's'].join('')\nexport default { resolve: { [key]: { '@': fileURLToPath(new URL('./src', import.meta.url)) } } }\n",
    })
    expect(aliasedMjs.document.entries.map((e) => e.file)).toContain('src/target.jsx')
    const aliasedCheck = await checkGlobalTapTargetInventory({
      rootDir: aliasedMjs.rootDir,
      scenariosWithoutCandidates: declareEmpty(
        GLOBAL_TAP_TARGET_SCENARIO_IDS.filter((scenarioId) => scenarioId !== 'shell.base')
      ),
    })
    expect(aliasedCheck.files).toContain(resolve(aliasedMjs.rootDir, 'src/target.jsx'))

    const aliasedCjs = await createTemporaryInventoryWorkspace("import '@/target.jsx'\n", {
      'src/target.jsx': button,
      'vite.config.cjs':
        "const path = require('node:path')\nmodule.exports = { resolve: { alias: { '@': path.resolve(__dirname, 'src') } } }\n",
    })
    expect(aliasedCjs.document.entries.map((e) => e.file)).toContain('src/target.jsx')

    // a computed import() is not an edge production can load either: Vite leaves it
    // unresolved, the file is not in the bundle, and it is (correctly) not inventoried
    const computed = await createTemporaryInventoryWorkspace(
      "const name = './target.jsx'\nexport const p = import(name)\n",
      { 'src/target.jsx': button }
    )
    expect(computed.document.entries.map((e) => e.file)).not.toContain('src/target.jsx')
  })

  it('resolves the same graph through the public graph helper', async () => {
    const graph = liveGraph()
    const mainSource = readFileSync(resolve('src/main.jsx'), 'utf8')
    expect(mainSource).toContain("import App from './App.jsx'")
    expect(graph).toContain(resolve('src/App.jsx'))
  })
})

describe('checkpoint coverage · every runtime checkpoint has a source control or a recorded reason (#886 F4)', () => {
  it('route.research is the one checkpoint without a static candidate, and dropping its record fails', async () => {
    const { document } = await liveInventory()
    expect(Object.keys(SCENARIOS_WITHOUT_STATIC_CANDIDATES)).toEqual(['route.research'])
    expect(validateScenarioCandidateCoverage(document.entries)).toEqual([])
    expect(validateScenarioCandidateCoverage(document.entries, {})).toEqual([
      expect.stringMatching(/^route\.research has no static candidate mapped to it/u),
    ])
  })

  it(
    'a control added under chips/ makes the recorded reason stale through the real --write mapping',
    async () => {
      const { rootDir } = await createTemporaryInventoryWorkspace(
        "import { FakeChips } from './components/chips/FakeChips.jsx'\nexport default FakeChips\n",
        {
          'src/components/chips/FakeChips.jsx':
            'export function FakeChips() {\n  return <div>chips</div>\n}\n',
        }
      )
      const scenariosWithoutCandidates = declareEmpty(GLOBAL_TAP_TARGET_SCENARIO_IDS)
      // positive control: the same declarations pass while chips has no control
      await checkGlobalTapTargetInventory({ rootDir, scenariosWithoutCandidates })

      writeFileSync(
        resolve(rootDir, 'src/components/chips/FakeChips.jsx'),
        'export function FakeChips() {\n  return <button data-testid="chips-new-control">Go</button>\n}\n'
      )
      const written = await writeInventory({ rootDir })
      expect(written.entries.map((entry) => [entry.testId, entry.scenarios])).toEqual([
        ['chips-new-control', ['route.research']],
      ])
      await expect(
        checkGlobalTapTargetInventory({ rootDir, scenariosWithoutCandidates })
      ).rejects.toThrow(
        /route\.research is declared to have no static candidates, but 1 now map to it[\s\S]*chips-new-control/u
      )
    },
    PRODUCTION_BUILD_BUDGET_MS
  )

  it('a declaration must name a catalog checkpoint and carry a reason, evidence and a real date', () => {
    expect(
      validateScenarioCandidateCoverage(
        [],
        {
          'route.nowhere': {
            reason: 'too short',
            evidence: 'long enough evidence text',
            verifiedAt: '2026-02-30',
          },
        },
        []
      )
    ).toEqual([
      'zero-candidate declaration names an unknown checkpoint: route.nowhere',
      'zero-candidate declaration for route.nowhere needs a reason and evidence',
      'zero-candidate declaration for route.nowhere needs verifiedAt as YYYY-MM-DD',
    ])
    // an unparseable month is reported, not thrown out of Date#toISOString
    expect(
      validateScenarioCandidateCoverage(
        [],
        {
          'route.research': {
            ...SCENARIOS_WITHOUT_STATIC_CANDIDATES['route.research'],
            verifiedAt: '2026-13-01',
          },
        },
        ['route.research']
      )
    ).toEqual(['zero-candidate declaration for route.research needs verifiedAt as YYYY-MM-DD'])
  })
})

describe('runtime checkpoint accounting (#886 F5)', () => {
  it('a fixture passes only when its handler audited every declared checkpoint exactly once', () => {
    const declared = ['daily.ready', 'daily.archive']
    expect(describeCheckpointCoverageMismatch('daily-ready', declared, declared)).toBeNull()
    expect(
      describeCheckpointCoverageMismatch('daily-ready', declared, ['daily.archive', 'daily.ready'])
    ).toBeNull()
    expect(describeCheckpointCoverageMismatch('daily-ready', declared, ['daily.ready'])).toContain(
      'declared but never audited: ["daily.archive"]'
    )
    expect(
      describeCheckpointCoverageMismatch('daily-ready', declared, [...declared, 'daily.archive'])
    ).toContain('audited but not declared, or audited again: ["daily.archive"]')
    expect(
      describeCheckpointCoverageMismatch('daily-ready', declared, [...declared, 'news.empty'])
    ).toContain('audited but not declared, or audited again: ["news.empty"]')
  })

  it('the checkpoints reached through a skippable interaction declare a state root', () => {
    expect(Object.keys(GLOBAL_TAP_TARGET_STATE_ROOTS)).toEqual(
      expect.arrayContaining([
        'news.timeline.tooltip',
        'daily.archive',
        'daily.breakdown.collapsed',
        'daily.breakdown.expanded',
      ])
    )
    for (const [scenarioId, stateRoot] of Object.entries(GLOBAL_TAP_TARGET_STATE_ROOTS)) {
      expect(GLOBAL_TAP_TARGET_SCENARIO_IDS).toContain(scenarioId)
      expect(typeof stateRoot === 'string' && stateRoot.trim().length > 0).toBe(true)
    }
  })
})
