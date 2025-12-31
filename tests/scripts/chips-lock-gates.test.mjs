// @vitest-environment node

import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import ts from 'typescript'
import { afterEach, describe, expect, it } from 'vitest'
import {
  collectChipsUiDependencyPaths,
  detectChipsUiChanges,
} from '../../scripts/lib/chips-ui-change-detector.mjs'
import {
  analyzeFidelitySkipRegistry,
  analyzeFidelitySource,
  collectVitestExecution,
  contractTokenDigest,
  EXPECTED_SKIP_REGISTRY_SHA256,
  MAX_SKIP_LIFETIME_DAYS,
  scanFidelityContracts,
  SKIP_REGISTRY_PATH,
  validateVitestRunScripts,
  vitestRuntimeFilterViolations,
} from '../../scripts/check-fidelity-skips.mjs'
import {
  analyzeChipsLock,
  EXPECTED_LOCK_DOCUMENT_SHA256,
  LOCK_PATH,
} from '../../scripts/check-chips-lock-anchor.mjs'

const temporaryRoots = []
const CONTRACT_MARKER = '@fidelity-' + 'contract'

function writeFiles(root, files) {
  for (const [file, source] of Object.entries(files)) {
    const absoluteFile = join(root, file)
    mkdirSync(dirname(absoluteFile), { recursive: true })
    writeFileSync(absoluteFile, source)
  }
}

function git(root, args) {
  return execFileSync('git', args, {
    cwd: root,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
  }).trim()
}

function makeGitFixture(files) {
  const root = mkdtempSync(join(tmpdir(), 'chips-ui-detector-'))
  temporaryRoots.push(root)
  git(root, ['init', '-b', 'main'])
  git(root, ['config', 'user.email', 'chips-gate@example.test'])
  git(root, ['config', 'user.name', 'Chips Gate Test'])
  writeFiles(root, files)
  git(root, ['add', '.'])
  git(root, ['commit', '-m', 'fixture baseline'])
  return { baseRef: git(root, ['rev-parse', 'HEAD']), root }
}

function makeTreeFixture(files) {
  const root = mkdtempSync(join(tmpdir(), 'chips-fidelity-gate-'))
  temporaryRoots.push(root)
  writeFiles(root, files)
  return root
}

function vitestExecution(files, violations = []) {
  return {
    collectedFiles: new Set(files),
    projectCount: 1,
    testFileCount: files.length,
    violations,
  }
}

function testCallDigest(file, source, title) {
  const sourceFile = ts.createSourceFile(
    file,
    source,
    ts.ScriptTarget.Latest,
    true,
    file.endsWith('.jsx') || file.endsWith('.tsx') ? ts.ScriptKind.TSX : ts.ScriptKind.TS
  )
  let match = null
  function visit(node) {
    if (
      match === null &&
      ts.isCallExpression(node) &&
      node.arguments[0] &&
      ts.isStringLiteral(node.arguments[0]) &&
      node.arguments[0].text === title
    ) {
      match = node
      return
    }
    ts.forEachChild(node, visit)
  }
  visit(sourceFile)
  if (!match) throw new Error(`test call ${JSON.stringify(title)} not found`)
  return contractTokenDigest(match, sourceFile)
}

afterEach(() => {
  while (temporaryRoots.length > 0) {
    rmSync(temporaryRoots.pop(), { recursive: true, force: true })
  }
})

const BASE_CSS = `
body { color: black; }
/* ── chips page (籌碼) */
.chips-panel { color: orange; }
/* Holdings generation-CAS conflict */
.holdings-panel { color: green; }
`

describe('B1 · chips UI detector gate-of-gate', () => {
  it('mutation tooth: a direct src/components/chips/** edit cannot return constant false', () => {
    const { baseRef, root } = makeGitFixture({
      'src/components/chips/ChipsPanel.jsx': 'export const ChipsPanel = () => null\n',
      'src/index.css': BASE_CSS,
    })
    writeFiles(root, {
      'src/components/chips/ChipsPanel.jsx': 'export const ChipsPanel = () => <main />\n',
    })

    const result = detectChipsUiChanges(root, { baseRef })

    expect(result.changed).toBe(true)
    expect(result.paths).toContain('src/components/chips/ChipsPanel.jsx')
  })

  it('mutation tooth: an edit inside the delimited chips CSS block is detected', () => {
    const { baseRef, root } = makeGitFixture({
      'src/components/chips/ChipsPanel.jsx': 'export const ChipsPanel = () => null\n',
      'src/index.css': BASE_CSS,
    })
    writeFiles(root, {
      'src/index.css': BASE_CSS.replace('color: orange', 'color: darkorange'),
    })

    const result = detectChipsUiChanges(root, { baseRef })

    expect(result.changed).toBe(true)
    expect(result.paths).toContain('src/index.css')
  })

  it('counts changed common components and hooks reachable from chips imports', () => {
    const { baseRef, root } = makeGitFixture({
      'src/components/chips/ChipsPanel.jsx': `
        import { ChipsFrame } from '../common/ChipsFrame.jsx'
        import { useChipsUi } from '../../hooks/useChipsUi.js'
        export const ChipsPanel = () => ChipsFrame(useChipsUi())
      `,
      'src/components/common/ChipsFrame.jsx': 'export const ChipsFrame = (value) => value\n',
      'src/hooks/useChipsUi.js': 'export const useChipsUi = () => null\n',
      'src/index.css': BASE_CSS,
    })
    writeFiles(root, {
      'src/components/common/ChipsFrame.jsx': 'export const ChipsFrame = (value) => ({ value })\n',
      'src/hooks/useChipsUi.js': 'export const useChipsUi = () => ({ ready: true })\n',
    })

    const result = detectChipsUiChanges(root, { baseRef })

    expect(result.changed).toBe(true)
    expect(result.dependencyPaths).toEqual(
      expect.arrayContaining(['src/components/common/ChipsFrame.jsx', 'src/hooks/useChipsUi.js'])
    )
  })

  it('counts changed reports/lib modules in the complete reachable source closure', () => {
    const { baseRef, root } = makeGitFixture({
      'src/components/chips/ChipsPanel.jsx': `
        import { DailyTitle } from '../reports/DailyTitle.jsx'
        export const ChipsPanel = () => DailyTitle()
      `,
      'src/components/reports/DailyTitle.jsx': `
        import { chipsProvenance } from '../../lib/chipsProvenance.js'
        export const DailyTitle = () => chipsProvenance
      `,
      'src/lib/chipsProvenance.js': `export const chipsProvenance = 'live'\n`,
      'src/index.css': BASE_CSS,
    })
    writeFiles(root, {
      'src/lib/chipsProvenance.js': `export const chipsProvenance = 'stale'\n`,
    })

    const result = detectChipsUiChanges(root, { baseRef })

    expect(result.changed).toBe(true)
    expect(result.dependencyClosure).toEqual(
      expect.arrayContaining([
        'src/components/reports/DailyTitle.jsx',
        'src/lib/chipsProvenance.js',
      ])
    )
    expect(result.dependencyPaths).toContain('src/lib/chipsProvenance.js')
  })

  it('documents the boundary: unrelated common/hook modules do not trigger chips', () => {
    const { baseRef, root } = makeGitFixture({
      'src/components/chips/ChipsPanel.jsx': 'export const ChipsPanel = () => null\n',
      'src/components/common/OtherPanel.jsx': 'export const OtherPanel = () => null\n',
      'src/hooks/useOtherPanel.js': 'export const useOtherPanel = () => null\n',
      'src/index.css': BASE_CSS,
    })
    writeFiles(root, {
      'src/components/common/OtherPanel.jsx': 'export const OtherPanel = () => <aside />\n',
      'src/hooks/useOtherPanel.js': 'export const useOtherPanel = () => true\n',
    })

    expect(collectChipsUiDependencyPaths(root)).toEqual([])
    expect(detectChipsUiChanges(root, { baseRef }).changed).toBe(false)
  })
})

describe('B2 · bounded skip expiry', () => {
  it('mutation tooth: a syntactically valid far-future @expires date is rejected', () => {
    const source = `
      // @unskip-when chips-ui-surface-changed
      // @expires 2099-01-01
      describe.skip('temporary lock-first suite', () => {})
    `

    const result = analyzeFidelitySource('tests/design-fidelity/probe.test.jsx', source, {
      requiredContracts: [],
      today: '2026-07-26',
    })

    expect(result.violations).toContainEqual(
      expect.stringContaining(
        '@expires 2099-01-01 exceeds max 90-day horizon; expected <= 2026-10-24, received 2099-01-01'
      )
    )
  })
})

describe('B2b · cumulative skip lifetime', () => {
  it('mutation tooth: rolling a deadline by 89 days cannot cross the 180-day registry cap', () => {
    const file = 'tests/design-fidelity/probe.test.jsx'
    const title = 'registered temporary suite'
    const contractTitle = 'registered probe contract'
    const source = `
      // @fidelity-skip registered-probe
      // @unskip-when chips-ui-surface-changed
      // @expires 2026-07-19
      describe.skip('${title}', () => {
        // ${CONTRACT_MARKER} b13b-registered-probe
        it('${contractTitle}', () => { expect(true).toBe(true) })
      })
    `
    const requiredContracts = [
      {
        id: 'b13b-registered-probe',
        title: contractTitle,
        digest: testCallDigest(file, source, contractTitle),
      },
    ]
    const skipRegistry = new Map([
      [
        'registered-probe',
        {
          contractIds: ['b13b-registered-probe'],
          firstSeen: '2026-01-01',
          title,
        },
      ],
    ])

    const result = analyzeFidelitySource(file, source, {
      requiredContracts,
      skipRegistry,
      today: '2026-06-20',
    })

    expect(MAX_SKIP_LIFETIME_DAYS).toBe(180)
    expect(result.horizon).toBe('2026-09-18')
    expect(result.violations).toContainEqual(
      expect.stringContaining(
        'registered-probe @expires exceeds cumulative 180-day lifetime; expected <= 2026-06-30, received 2026-07-19 (first seen 2026-01-01)'
      )
    )
    expect(result.violations).not.toContainEqual(
      expect.stringContaining('exceeds max 90-day horizon')
    )
  })

  it('mutation tooth: injecting a registry entry reports sealed expected/received digests', () => {
    const registrySource = readFileSync(join(process.cwd(), SKIP_REGISTRY_PATH), 'utf8')
    const mutated = JSON.stringify(
      {
        ...JSON.parse(registrySource),
        'mutation-probe': {
          firstSeen: '2026-07-26',
          title: 'mutation probe',
          contractIds: ['b13b-tier1-live-derived'],
        },
      },
      null,
      2
    )

    const baseline = analyzeFidelitySkipRegistry(registrySource)
    const result = analyzeFidelitySkipRegistry(mutated)

    expect(baseline.violations).toEqual([])
    expect(result.receivedDigest).not.toBe(EXPECTED_SKIP_REGISTRY_SHA256)
    expect(result.violations).toContainEqual(
      `${SKIP_REGISTRY_PATH} digest mismatch; expected ${EXPECTED_SKIP_REGISTRY_SHA256}, received ${result.receivedDigest}`
    )
  })
})

describe('B3 · inactive fidelity-contract syntax', () => {
  it('mutation tooth: skipIf(true) and runIf(false) are active skip bypasses', () => {
    for (const factory of ['describe.skipIf(true)', 'describe.runIf(false)']) {
      const source = `
        // @unskip-when chips-ui-surface-changed
        // @expires 2026-08-15
        ${factory}('hidden suite', () => {})
      `

      const result = analyzeFidelitySource('tests/design-fidelity/probe.test.jsx', source, {
        chipsUiChanged: true,
        requiredContracts: [],
        today: '2026-07-26',
      })

      expect(result.violations).toContainEqual(
        expect.stringContaining('@unskip-when chips-ui-surface-changed is satisfied')
      )
    }
  })

  it('mutation tooth: it.each([]) and it.for([]) are zero-case contracts', () => {
    for (const method of ['each', 'for']) {
      const source = `it.${method}([])('zero cases', () => {})`
      const result = analyzeFidelitySource('tests/design-fidelity/probe.test.jsx', source, {
        requiredContracts: [],
        today: '2026-07-26',
      })

      expect(result.violations).toContainEqual(
        expect.stringContaining(`it.${method}([]) has zero cases and silently disables a contract`)
      )
    }
  })

  it('mutation tooth: if (false) and if (0) cannot hide a design-fidelity suite', () => {
    for (const condition of ['false', '0', 'Boolean(false)']) {
      const source = `if (${condition}) { describe('hidden suite', () => {}) }`
      const result = analyzeFidelitySource('tests/design-fidelity/probe.test.jsx', source, {
        requiredContracts: [],
        today: '2026-07-26',
      })
      expect(result.violations).toContainEqual(
        expect.stringContaining('constant-false if statement disables a fidelity contract')
      )
    }
  })

  it('mutation tooth: a top-level environment return cannot abort contract registration', () => {
    const file = 'tests/components/probe.test.jsx'
    const title = 'top-level return probe'
    const source = `
      if (!process.env.RUN_CONTRACTS) return
      // ${CONTRACT_MARKER} b13b-top-level-return
      it('${title}', () => { expect(true).toBe(true) })
    `
    const requiredContracts = [
      {
        id: 'b13b-top-level-return',
        title,
        digest: testCallDigest(file, source, title),
      },
    ]

    const result = analyzeFidelitySource(file, source, {
      requiredContracts,
      today: '2026-07-26',
    })

    expect(result.violations).toContainEqual(
      expect.stringContaining(
        'top-level return can prevent Vitest from registering contracted tests'
      )
    )
  })

  it('mutation tooth: an outer describe.skip needs a registered, exact contract set', () => {
    const file = 'tests/components/probe.test.jsx'
    const title = 'outer skip probe'
    const source = `
      // @unskip-when chips-ui-surface-changed
      // @expires 2026-08-15
      describe.skip('unregistered outer skip', () => {
        // ${CONTRACT_MARKER} b13b-outer-skip
        it('${title}', () => { expect(true).toBe(true) })
      })
    `
    const requiredContracts = [
      {
        id: 'b13b-outer-skip',
        title,
        digest: testCallDigest(file, source, title),
      },
    ]

    const result = analyzeFidelitySource(file, source, {
      requiredContracts,
      today: '2026-07-26',
    })

    expect(result.violations).toContainEqual(
      expect.stringContaining('describe.skip requires exactly one adjacent @fidelity-skip <id>')
    )
  })

  it('does not accept a contract ID hidden inside an uncalled helper function', () => {
    const title = 'unregistered probe contract'
    const source = `
      function registerNever() {
        // ${CONTRACT_MARKER} b13b-unregistered-probe
        it('${title}', () => { expect(true).toBe(true) })
      }
    `
    const requiredContracts = [
      {
        id: 'b13b-unregistered-probe',
        title,
        digest: testCallDigest('tests/components/probe.test.jsx', source, title),
      },
    ]

    const result = analyzeFidelitySource('tests/components/probe.test.jsx', source, {
      requiredContracts,
      today: '2026-07-26',
    })

    expect(result.violations).toContainEqual(
      expect.stringContaining(
        'is nested under a non-test helper function; required contracts must register unconditionally'
      )
    )
  })

  it('mutation tooth: a contract inside an uncalled class method is not registered', () => {
    const file = 'tests/components/probe.test.jsx'
    const title = 'unregistered class-method probe'
    const source = `
      class NeverConstructed {
        registerNever() {
          // ${CONTRACT_MARKER} b13b-unregistered-method
          it('${title}', () => { expect(true).toBe(true) })
        }
      }
    `
    const requiredContracts = [
      {
        id: 'b13b-unregistered-method',
        title,
        digest: testCallDigest(file, source, title),
      },
    ]

    const result = analyzeFidelitySource(file, source, {
      requiredContracts,
      today: '2026-07-26',
    })

    expect(result.violations).toContainEqual(
      expect.stringContaining(
        'is nested under a non-test helper function; required contracts must register unconditionally'
      )
    )
  })

  it('mutation tooth: commenting out the complete contracted test makes its ID missing', () => {
    const title = 'probe contract'
    const liveSource = `
      // ${CONTRACT_MARKER} b13b-probe
      it('${title}', () => { expect(true).toBe(true) })
    `
    const requiredContracts = [
      {
        id: 'b13b-probe',
        title,
        digest: testCallDigest('tests/components/probe.test.jsx', liveSource, title),
      },
    ]
    const root = makeTreeFixture({
      'tests/components/probe.test.jsx': `/*
        // ${CONTRACT_MARKER} b13b-probe
        it('${title}', () => { expect(true).toBe(true) })
      */`,
    })

    const result = scanFidelityContracts(root, {
      requiredContracts,
      today: '2026-07-26',
    })

    expect(result.violations).toContainEqual(
      expect.stringContaining('missing required fidelity contract b13b-probe')
    )
  })
})

describe('B4 · contract-driven tests/** scope', () => {
  it.each([
    'tests/components/probe.spec.jsx',
    'tests/components/probe.test.tsx',
    'tests/components/probe.test.cjs',
    'tests/old/probe.test.jsx',
    'tests/components/probe.jsx',
  ])('mutation tooth: %s cannot satisfy a contract Vitest does not collect', (file) => {
    const title = 'uncollected probe contract'
    const source = `
      // ${CONTRACT_MARKER} b13b-uncollected-probe
      it('${title}', () => { expect('inventoried only').toBeTruthy() })
    `
    const requiredContracts = [
      {
        id: 'b13b-uncollected-probe',
        title,
        digest: testCallDigest(file, source, title),
      },
    ]
    const root = makeTreeFixture({ [file]: source })

    const result = scanFidelityContracts(root, {
      requiredContracts,
      today: '2026-07-26',
      vitestExecution: vitestExecution([]),
    })

    expect(result.violations).toContainEqual(
      `${file}:3 b13b-uncollected-probe exists in the gate inventory but is not collected by resolved Vitest projects; expected collected=true, received false`
    )
    expect(result.collectedContractCount).toBe(0)
  })

  it('mutation tooth: a contracted test moved to tests/components remains inventoried', () => {
    const title = 'moved probe contract'
    const source = `
      // ${CONTRACT_MARKER} b13b-moved-probe
      it('${title}', () => { expect('still scanned').toBeTruthy() })
    `
    const requiredContracts = [
      {
        id: 'b13b-moved-probe',
        title,
        digest: testCallDigest('tests/components/moved.test.jsx', source, title),
      },
    ]
    const root = makeTreeFixture({
      'tests/components/moved.test.jsx': source,
    })

    const result = scanFidelityContracts(root, {
      requiredContracts,
      today: '2026-07-26',
      vitestExecution: vitestExecution(['tests/components/moved.test.jsx']),
    })

    expect(result.violations).toEqual([])
    expect(result.collectedContractCount).toBe(1)
    expect(result.contracts).toEqual([
      expect.objectContaining({
        file: 'tests/components/moved.test.jsx',
        id: 'b13b-moved-probe',
      }),
    ])
  })

  it('mutation tooth: testNamePattern, project filtering, and bail are fail-closed', () => {
    const violations = vitestRuntimeFilterViolations(
      {
        bail: 1,
        project: ['unit-only'],
        testNamePattern: /unrelated test/u,
      },
      'Vitest project "mutant"'
    )

    expect(violations).toEqual([
      'Vitest project "mutant" sets testNamePattern=/unrelated test/u; contracted test collection must not be filtered by Vitest config',
      'Vitest project "mutant" sets project=["unit-only"]; contracted test collection must not be filtered by Vitest config',
      'Vitest project "mutant" sets bail=1; contracted tests require bail=0 so collection cannot stop before their files execute',
    ])
  })

  it('mutation tooth: package scripts cannot add a Vitest file/project filter', () => {
    const source = readFileSync(join(process.cwd(), 'package.json'), 'utf8')
    const parsed = JSON.parse(source)
    parsed.scripts['test:run'] = 'vitest run --project unit-only'

    expect(validateVitestRunScripts(source)).toEqual([])
    expect(validateVitestRunScripts(JSON.stringify(parsed))).toEqual([
      'package.json scripts.test:run must preserve its sealed command definition; expected "node scripts/check-test-output-isolation.mjs -- vitest run", received "vitest run --project unit-only"',
    ])
  })

  // The repo-scan test is excluded from the parallel run and rerun on its own. Keeping only
  // the first half would still pass everything else while that test silently stops running.
  it('mutation tooth: verify:local:tests cannot keep the exclusion and drop the isolated rerun', () => {
    const source = readFileSync(join(process.cwd(), 'package.json'), 'utf8')
    const parsed = JSON.parse(source)
    parsed.scripts['verify:local:tests'] =
      'vitest run --exclude tests/scripts/check-append-only-prettier-stable.test.mjs'

    expect(validateVitestRunScripts(source)).toEqual([])
    expect(validateVitestRunScripts(JSON.stringify(parsed))).toEqual([
      'package.json scripts.verify:local:tests must preserve its sealed command definition; expected "node scripts/check-test-output-isolation.mjs -- vitest run --exclude tests/scripts/check-append-only-prettier-stable.test.mjs && node scripts/check-test-output-isolation.mjs -- vitest run tests/scripts/check-append-only-prettier-stable.test.mjs --maxWorkers=1", received "vitest run --exclude tests/scripts/check-append-only-prettier-stable.test.mjs"',
    ])
  })

  it('NAV 9 browser witness cannot be removed from the executed build chain', () => {
    const source = readFileSync(join(process.cwd(), 'package.json'), 'utf8')
    const parsed = JSON.parse(source)
    expect(validateVitestRunScripts(source)).toEqual([])
    parsed.scripts['verify:local:build'] = parsed.scripts['verify:local:build']
      .split(' && ')
      .filter((cmd) => cmd !== 'npm run test:e2e:mobile-search-close-focus')
      .join(' && ')
    expect(validateVitestRunScripts(JSON.stringify(parsed))).toContain(
      'verify:local:build must execute the NAV 9 browser witness exactly once'
    )
  })

  it('NAV 9 browser command cannot be replaced by an echo', () => {
    const source = readFileSync(join(process.cwd(), 'package.json'), 'utf8')
    const parsed = JSON.parse(source)
    parsed.scripts['test:e2e:mobile-search-close-focus'] = 'echo green'
    expect(validateVitestRunScripts(JSON.stringify(parsed))).not.toEqual([])
  })

  // Hardcoded on purpose. Reading the list from the same constants the gate reads
  // would let a change delete the entry and its own guard in one move — which is
  // exactly what happened when the roster-parity gate was first wired in.
  it.each([
    'npm run check:chips-lock-anchor',
    'npm run check:fidelity-skips',
    'npm run check:roster-policy-parity',
    'npm run check:primary-account-store',
    'npm run typecheck:js-critical',
  ])('mutation tooth: verify:local:static cannot remove %s', (removedInvocation) => {
    const source = readFileSync(join(process.cwd(), 'package.json'), 'utf8')
    const parsed = JSON.parse(source)
    const receivedInvocations = parsed.scripts['verify:local:static']
      .split(/\s*&&\s*/u)
      .map((command) => command.trim().replace(/\s+/gu, ' '))
      .filter((command) => command && command !== removedInvocation)
    parsed.scripts['verify:local:static'] = receivedInvocations.join(' && ')

    expect(validateVitestRunScripts(source)).toEqual([])
    expect(validateVitestRunScripts(JSON.stringify(parsed))).toEqual([
      `package.json scripts.verify:local:static must include the required gate invocation exactly once; expected count 1 for ${JSON.stringify(removedInvocation)}, received count 0 in ${JSON.stringify(receivedInvocations)}`,
    ])
  })

  it.each([
    ['check:chips-lock-anchor', 'node scripts/check-chips-lock-anchor.mjs'],
    ['check:fidelity-skips', 'node scripts/check-fidelity-skips.mjs'],
    ['check:roster-policy-parity', 'node scripts/check-roster-policy-parity.mjs'],
    ['check:primary-account-store', 'node scripts/check-primary-account-store.mjs'],
    ['typecheck:js-critical', 'node scripts/check-critical-checkjs.mjs'],
  ])('mutation tooth: %s keeps its sealed command definition', (scriptName, sealedCommand) => {
    // Named here rather than derived, for the same reason as above: a gate whose
    // only witness is the gate's own registry can be removed together with it.
    const source = readFileSync(join(process.cwd(), 'package.json'), 'utf8')
    expect(JSON.parse(source).scripts[scriptName]).toBe(sealedCommand)

    const parsed = JSON.parse(source)
    parsed.scripts[scriptName] = `${sealedCommand} --skip`
    expect(validateVitestRunScripts(source)).toEqual([])
    expect(validateVitestRunScripts(JSON.stringify(parsed))).not.toEqual([])
  })

  it.each([
    'scripts/lib/chips-correctness-gate.mjs',
    'scripts/lib/roster-group-policies.mjs',
    'scripts/check-roster-policy-parity.mjs',
    'scripts/check-test-output-isolation.mjs',
    'scripts/check-critical-checkjs.mjs',
  ])('mutation tooth: %s stays inside the blocking typecheck program', (modulePath) => {
    // Named here, not read from the config being protected: dropping a module from
    // the include list otherwise removes the check and its only witness together,
    // and `typecheck:js-critical` keeps exiting 0 over a file it no longer reads.
    const config = JSON.parse(readFileSync(join(process.cwd(), 'tsconfig.checkjs.json'), 'utf8'))
    expect(config.include).toContain(modulePath)
  })

  it('resolved Vitest projects collect the canonical four-contract file without filters', async () => {
    const execution = await collectVitestExecution(process.cwd())

    expect(execution.violations).toEqual([])
    expect(execution.projectCount).toBeGreaterThan(0)
    expect(execution.collectedFiles.has('tests/design-fidelity/chips.test.jsx')).toBe(true)
  })
})

describe('B5 · sealed whole-document lock semantics', () => {
  it('mutation tooth: an override before the A-minus marker changes the digest', () => {
    const lockSource = readFileSync(join(process.cwd(), LOCK_PATH), 'utf8')
    const weakened = lockSource.replace(
      '**A-minus reconciliation**',
      '**例外**: A-minus 以下僅供參考，production 可保留 mock。\n\n**A-minus reconciliation**'
    )

    const baseline = analyzeChipsLock(lockSource)
    const result = analyzeChipsLock(weakened)

    expect(baseline.digestMatches).toBe(true)
    expect(result.missingClauses).toEqual([])
    expect(result.digestMatches).toBe(false)
    expect(result.receivedDigest).not.toBe(EXPECTED_LOCK_DOCUMENT_SHA256)
  })

  it('mutation tooth: an exception that preserves all nine regex anchors changes the digest', () => {
    const lockSource = readFileSync(join(process.cwd(), LOCK_PATH), 'utf8')
    const weakened = lockSource.replace(
      'MUST NOT leave `—/—`.',
      'MUST NOT leave `—/—`, unless product decides the empty page feels too sparse.'
    )

    const baseline = analyzeChipsLock(lockSource)
    const result = analyzeChipsLock(weakened)

    expect(baseline.digestMatches).toBe(true)
    expect(result.missingClauses).toEqual([])
    expect(result.digestMatches).toBe(false)
    expect(result.receivedDigest).not.toBe(EXPECTED_LOCK_DOCUMENT_SHA256)
  })
})

it('OVERLAY browser script authority rejects removal and duplicate execution', () => {
  const parsed = JSON.parse(readFileSync('package.json', 'utf8'))
  parsed.scripts['verify:local:build'] = parsed.scripts['verify:local:build'].replace(
    ' && npm run test:e2e:drawer-background-inert',
    ''
  )
  expect(validateVitestRunScripts(JSON.stringify(parsed))).toContain(
    'verify:local:build must execute the OVERLAY browser witness exactly once'
  )
  parsed.scripts['verify:local:build'] +=
    ' && npm run test:e2e:drawer-background-inert && npm run test:e2e:drawer-background-inert'
  expect(validateVitestRunScripts(JSON.stringify(parsed))).toContain(
    'verify:local:build must execute the OVERLAY browser witness exactly once'
  )
})
