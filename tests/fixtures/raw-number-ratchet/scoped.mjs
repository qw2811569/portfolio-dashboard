// @ts-check
// PD-12: real CLI checks through the actual CI wrapper; fixture signatures only.
import assert from 'node:assert/strict'
import { readFileSync, rmSync, existsSync } from 'node:fs'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { fixture, write, cli, commit, retire, eventFor, TOOL_ROOT } from './support.mjs'
import { approve, context, sign } from './fix1.mjs'
import { one } from './cases.mjs'
import { reader, universe } from '../../../scripts/lib/raw-number-source.mjs'
import { inventory, json, canonical } from '../../../scripts/lib/raw-number-inventory.mjs'
import {
  materializeMutant,
  kLedger,
  retirementOracle,
} from '../../../scripts/lib/raw-number-retirement.mjs'
import { runConsumerWitness } from '../../../scripts/lib/raw-number-witness.mjs'
import { oracleGraph, oracleHash } from './oracle.mjs'

// Hand-declared minimum, independent of production TOOL_FILES and root selection.
const tools = [
  'scripts/check-raw-number-ratchet.mjs',
  'scripts/lib/is-main-module.mjs',
  'scripts/lib/raw-number-inventory.mjs',
  'scripts/lib/raw-number-source.mjs',
  'scripts/lib/raw-number-retirement.mjs',
  'scripts/lib/raw-number-state.mjs',
  'scripts/lib/raw-number-atomic.mjs',
  'scripts/lib/raw-number-witness.mjs',
  'scripts/test-raw-number-ratchet-mutations.mjs',
  'scripts/ci-static-without-launcher.mjs',
]
const text = (f, file) => readFileSync(path.join(f.root, file), 'utf8')
const owner = 'src/lib/owner.js'
const consumer = 'tests/observe.mjs'
const direct = 'src/lib/direct.js'
const leaf = 'src/lib/leaf.js'
const boundary = 'node:fs'
const productExtras = {
  [direct]: "import './leaf.js';export const direct=1\n",
  [leaf]: 'export const leaf=1\n',
  'src/lib/choice.js': 'export const choice=1\n',
  'src/lib/unrelated.js': 'export const unrelated=1\n',
  'src/lib/targetEligibility.js': "import './numericUtils.js';export const eligible=1\n",
  'src/lib/targetReportMerge.js': "import './numericUtils.js';export const merge=1\n",
  'src/lib/tradeParseUtils.js': 'export const parse=1\n',
  'src/hooks/useTradeCaptureRuntime.js': 'export const capture=1\n',
  'src/components/common/AsOfLabel.jsx':
    "export {f as formatAsOfMonthDay} from '../../lib/owner.js'\n",
  'src/components/chips/ChipHoldingRow.jsx': 'export const row=1\n',
  'src/components/chips/ChipsPanel.jsx': "import '../../lib/market.js';export const panel=1\n",
  'src/lib/market.js': 'export const market=1\n',
  'src/lib/chipsClientLkg.js': 'export const lkg=1\n',
  'src/lib/chipsBigAsOf.js': 'export const date=1\n',
  'src/lib/chipsDayCompleteness.js': 'export const complete=1\n',
}

function save(f) {
  write(f.root, 'config/raw-number-ratchet-dispositions.json', json(f.dispositions))
  write(
    f.root,
    'config/raw-number-ratchet-baseline.json',
    json(inventory(universe(reader(f.root)).scans.values()))
  )
}
function resign(event) {
  event.cross_model_review.subjectManifestHash = oracleHash(event.subjectManifest)
}
function bind(f, event, retained = []) {
  const unit = f.census.units.find((u) => u.censusId === event.censusId)
  const seeds = [
    unit.file,
    ...tools,
    'package-lock.json',
    ...(event.targetRefs || []).map((r) => r.file),
    ...(event.contractRefs || []),
    ...(event.witnessRefs || []),
    ...(event.testRefs || []),
    ...retained,
  ]
  for (const ref of event.witnessRefs || []) {
    let receipt
    try {
      receipt = JSON.parse(text(f, ref))
    } catch {
      continue // Ordinary test-file witnesses are bound as files, not JSON receipts.
    }
    if (receipt?.consumerManifest?.module)
      seeds.push(receipt.consumerManifest.module, ...(receipt.consumerManifest.dependencies || []))
  }
  const graph = oracleGraph(f.root, seeds)
  event.subjectManifest = {
    ...event.subjectManifest,
    files: graph.roots.map((file) => ({
      file,
      hash: oracleHash(existsSync(path.join(f.root, file)) ? text(f, file) : 'missing'),
    })),
    resolutionScope: 'subject-outgoing/v1',
    resolutionRoots: graph.roots,
    resolutionHash: oracleHash(graph),
  }
  resign(event)
  return graph
}
function refreshWitness(f, event, receipt, mutant) {
  const c = context(f)
  const fresh = runConsumerWitness({
    read: c.read,
    universe: c.u,
    unit: c.unit,
    mutant,
    manifest: receipt.consumerManifest,
  })
  assert.equal(fresh.status, 'M3_KILLED', 'PD12 witness setup must execute the actual consumer')
  write(f.root, event.witnessRefs[0], json(fresh))
  return fresh
}
function approved({
  prefix = `import '../${direct}';import '${boundary}';`,
  extra = {},
  dependencies = [],
} = {}) {
  const f = fixture(one, { ...productExtras, ...extra })
  const { e, receipt, mutant } = approve(f)
  receipt.consumerManifest.dependencies = dependencies
  write(f.root, consumer, prefix + text(f, consumer))
  const witness = refreshWitness(f, e, receipt, mutant)
  bind(f, e)
  retire(f, [e])
  return { f, e, receipt: witness, mutant }
}

// A minimal fixture chain executes the repository's real wrapper, npm and CLI.
// It neither replaces the CLI with a recorder nor claims a full repository CI run.
function native(f, closure = true) {
  const original = JSON.parse(readFileSync(path.join(TOOL_ROOT, 'package.json'), 'utf8'))
  const output = '.tmp/scoped-native/report.json'
  write(f.root, output, '')
  write(
    f.root,
    'package.json',
    json({
      type: 'module',
      scripts: {
        'test:launcher-smoke': original.scripts['test:launcher-smoke'],
        'verify:local:static': 'npm run test:launcher-smoke && npm run check:raw-number-ratchet',
        'check:raw-number-ratchet': `node scripts/check-raw-number-ratchet.mjs --report > ${output}${closure ? ' && node scripts/check-raw-number-ratchet.mjs --closure C' : ''}`,
      },
    })
  )
  const child = spawnSync(process.execPath, ['scripts/ci-static-without-launcher.mjs'], {
    cwd: f.root,
    encoding: 'utf8',
    timeout: 60000,
    maxBuffer: 16 * 1024 * 1024,
    env: { PATH: process.env.PATH, HOME: f.root, CI: 'true', RAW_NUMBER_RATCHET_BASE_REF: f.base },
  })
  assert(
    !child.error && !child.signal,
    `PD12 native wrapper completed: ${child.error || child.signal}`
  )
  const report = JSON.parse(text(f, output))
  process.stderr.write(
    `[raw-number-scoped-cli] ${closure ? 'closure' : 'report'} exit=${child.status} ${report.status} ${report.violations.map((v) => v.code).join(',')}\n`
  )
  return { ...child, report }
}
const codes = (out) => out.report.violations.map((v) => v.code)
function healthy(f, label = 'PD12 scoped approval starts healthy') {
  const out = native(f)
  assert.equal(out.status, 0, `${label}: ${JSON.stringify(out.report.violations)}`)
  return out
}
function reject(f, label, code = null) {
  const out = native(f)
  assert.notEqual(out.status, 0, label)
  if (code) assert(codes(out).includes(code), `${label}: expected ${code}, got ${codes(out)}`)
  return out
}
function staleResolution(f, label) {
  const out = reject(f, label, 'STALE_EVIDENCE')
  assert.equal(out.status, 1, `${label}: stale evidence exit`)
  assert(
    out.report.violations.some(
      (v) => v.code === 'STALE_EVIDENCE' && v.dependencies?.includes('subject-resolution')
    ),
    `${label}: subject-resolution is the rejection cause`
  )
  return out
}
function unresolvedDependency(f, label) {
  const out = native(f)
  assert.equal(out.status, 2, `${label}: fail-closed exit`)
  assert(codes(out).includes('RETIREMENT_DEPENDENCY_UNRESOLVED'), `${label}: report error code`)
  // Report mode writes the error to JSON; check mode must expose the same
  // failure on stderr. Exercise both real entry points instead of fabricating it.
  const check = cli(f.root, f.base, [], { CI: 'true' })
  assert.equal(check.status, 2, `${label}: check fail-closed exit`)
  assert.match(check.stderr, /RETIREMENT_DEPENDENCY_UNRESOLVED/, `${label}: resolution error`)
  return out
}
function historical(f) {
  f.base = commit(f.root, 'approved scoped fixture receipt')
}

export function scopedSuite(only = null) {
  const rows = []
  const run = (id, fn) => {
    if (only && id !== only) return
    const evidence = fn()
    rows.push({ id: `PD12-${id}`, status: 'PASS', ...evidence })
    process.stderr.write(`[raw-number-scoped] ${id} PASS\n`)
  }
  run('green', () => {
    const { f } = approved()
    try {
      const initial = healthy(f, 'PD12 unrelated imports preserve approval')
      historical(f)
      const before = JSON.parse(text(f, 'config/raw-number-ratchet-dispositions.json'))
      // Literal #1170 PR3b additions, then another importer of the same helper.
      write(
        f.root,
        'src/lib/tradeParseUtils.js',
        "import './targetEligibility.js';export const parse=1\n"
      )
      write(
        f.root,
        'src/hooks/useTradeCaptureRuntime.js',
        "import '../lib/targetReportMerge.js';export const capture=1\n"
      )
      write(f.root, 'src/lib/unrelated.js', "import './numericUtils.js';export const unrelated=1\n")
      save(f)
      const replay = healthy(f, 'PD12 unrelated imports preserve approval')
      assert.notEqual(
        replay.report.inputs.resolutionHash,
        initial.report.inputs.resolutionHash,
        'PD12 global report still records unrelated graph changes'
      )
      // Literal #1385 additions/removal; the new AsOf caller stays outside roots.
      write(
        f.root,
        'src/components/chips/ChipHoldingRow.jsx',
        "import {formatAsOfMonthDay} from '../common/AsOfLabel.jsx';export const row=value=>formatAsOfMonthDay({a:value})\n"
      )
      write(
        f.root,
        'src/components/chips/ChipsPanel.jsx',
        "import '../../lib/chipsClientLkg.js';import '../../lib/chipsBigAsOf.js';export const panel=1\n"
      )
      write(
        f.root,
        'src/lib/chipsClientLkg.js',
        "import './chipsDayCompleteness.js';export const lkg=1\n"
      )
      save(f)
      healthy(f, 'PD12 unrelated imports preserve approval')
      write(
        f.root,
        'src/lib/tradeParseUtils.js',
        "import './targetReportMerge.js';export const parse=1\n"
      )
      save(f)
      healthy(f, 'PD12 unrelated imports preserve approval')
      assert.deepEqual(
        JSON.parse(text(f, 'config/raw-number-ratchet-dispositions.json')),
        before,
        'PD12 green controls retain the original signature'
      )
    } finally {
      f.close()
    }
  })
  run('edge', () => {
    const { f, e, receipt, mutant } = approved({ dependencies: [direct] })
    try {
      healthy(f)
      write(f.root, consumer, text(f, consumer).replace(`import '../${direct}';`, ''))
      refreshWitness(f, e, receipt, mutant)
      // Fresh source bytes and a healthy M3 isolate the stale real edge hash.
      for (const entry of e.subjectManifest.files) entry.hash = oracleHash(text(f, entry.file))
      resign(e)
      save(f)
      const out = reject(f, 'PD12 edge evidence rejected', 'STALE_EVIDENCE')
      assert(
        out.report.violations.some((v) => v.dependencies?.includes('subject-resolution')),
        'PD12 real edge mismatch is the rejection cause'
      )
    } finally {
      f.close()
    }
  })
  run('roots', () => {
    const { f, e } = approved()
    try {
      healthy(f)
      const graph = oracleGraph(
        f.root,
        e.subjectManifest.resolutionRoots.filter((file) => file !== consumer)
      )
      e.subjectManifest.resolutionRoots = graph.roots
      e.subjectManifest.resolutionHash = oracleHash(graph)
      resign(e)
      save(f)
      reject(f, 'PD12 author roots cannot replace checker roots', 'STALE_EVIDENCE')
    } finally {
      f.close()
    }
  })
  run('oracle', () => {
    const { f, e } = approved()
    try {
      healthy(f)
      e.subjectManifest.oracleHash = oracleHash('forged oracle')
      resign(e)
      save(f)
      reject(f, 'PD12 oracle drift rejected', 'STALE_EVIDENCE')
    } finally {
      f.close()
    }
  })
  run('review', () => {
    const { f, e } = approved()
    try {
      healthy(f)
      e.cross_model_review.reviewerModel = 'Codex fixture reviewer'
      save(f)
      reject(f, 'PD12 same-family review rejected', 'REVIEW_REQUIRED')
    } finally {
      f.close()
    }
  })
  run('dependency', () => {
    const { f } = approved()
    try {
      healthy(f)
      historical(f)
      // Start each drift from the same committed approval and change only one file.
      for (const file of [
        direct,
        leaf,
        consumer,
        'reviews/witness.json',
        'reviews/contract.md',
        'scripts/lib/raw-number-retirement.mjs',
        'scripts/lib/raw-number-state.mjs',
        'package-lock.json',
      ]) {
        const original = text(f, file)
        write(f.root, file, original + (file.endsWith('.json') ? '\n ' : '\n// byte-only drift\n'))
        save(f)
        reject(f, `PD12 byte-only drift rejected: ${file}`, 'STALE_EVIDENCE')
        write(f.root, file, original)
      }
    } finally {
      f.close()
    }
  })
  run('omissions', () => {
    for (const file of [consumer, leaf, 'package-lock.json']) {
      const { f, e } = approved()
      try {
        healthy(f)
        e.subjectManifest.files = e.subjectManifest.files.filter((entry) => entry.file !== file)
        resign(e)
        save(f)
        reject(f, `PD12 missing required bytes rejected: ${file}`, 'SUBJECT_MANIFEST_INCOMPLETE')
      } finally {
        f.close()
      }
    }
  })
  run('deletions', () => {
    for (const file of [direct, leaf, consumer]) {
      const { f } = approved()
      try {
        healthy(f)
        historical(f)
        rmSync(path.join(f.root, file))
        // Do not regenerate inventory through the same broken resolver.
        const label = `PD12 required dependency deletion rejected: ${file}`
        if (file === consumer) staleResolution(f, label)
        else unresolvedDependency(f, label)
      } finally {
        f.close()
      }
    }
  })
  run('boundaries', () => {
    for (const prefix of [
      "export const lazy=()=>import('../src/lib/choice');",
      "import 'node:fs';",
    ]) {
      const { f } = approved({ prefix })
      try {
        healthy(f)
        historical(f)
        if (prefix.includes('choice')) {
          rmSync(path.join(f.root, 'src/lib/choice.js'))
          write(f.root, 'src/lib/choice.mjs', 'export const choice=1\n')
        } else
          write(f.root, consumer, text(f, consumer).replace("'node:fs'", "'../src/lib/direct.js'"))
        save(f)
        staleResolution(f, 'PD12 resolution retarget/null transition rejected')
      } finally {
        f.close()
      }
    }
    const { f } = approved({ prefix: "import '../src/lib/direct.js';" })
    try {
      healthy(f)
      historical(f)
      write(f.root, consumer, text(f, consumer).replace("'../src/lib/direct.js'", "'node:fs'"))
      save(f)
      staleResolution(f, 'PD12 source target to null rejected')
      write(f.root, consumer, text(f, consumer).replace("'node:fs'", "'../src/lib/absent.js'"))
      unresolvedDependency(f, 'PD12 unresolved local import fails closed')
      write(f.root, 'src/lib/absent.js', 'export const resolved=1\n')
      save(f)
      staleResolution(f, 'PD12 unresolved-to-valid target cannot refresh the old receipt')
    } finally {
      f.close()
    }
  })
  run('pure-retarget', () => {
    const { f, e, receipt, mutant } = approved({
      prefix: "export const lazy=()=>import('../src/lib/choice');",
      extra: { 'src/lib/choice.mjs': 'export const choice=1\n' },
    })
    try {
      // Establish the original resolution with only the .mjs candidate present.
      rmSync(path.join(f.root, 'src/lib/choice.js'))
      refreshWitness(f, e, receipt, mutant)
      const graph = bind(f, e)
      assert.deepEqual(
        graph.edges.find(
          (edge) => edge.file === consumer && edge.specifier === '../src/lib/choice'
        ),
        { file: consumer, specifier: '../src/lib/choice', target: 'src/lib/choice.mjs' },
        'PD12 pure retarget starts at the hand-declared .mjs target'
      )
      save(f)
      healthy(f)
      const importerBytes = text(f, consumer),
        targetBytes = text(f, 'src/lib/choice.mjs')
      write(f.root, 'src/lib/choice.js', 'export const choice=1\n')
      // Refresh the real M3 and acknowledge all current bytes, retaining the old
      // edge receipt. The importer and previously resolved target stay unchanged.
      e.subjectManifest.files.push({
        file: 'src/lib/choice.js',
        hash: oracleHash(text(f, 'src/lib/choice.js')),
      })
      e.subjectManifest.files.sort((a, b) => (a.file < b.file ? -1 : a.file > b.file ? 1 : 0))
      refreshWitness(f, e, receipt, mutant)
      for (const entry of e.subjectManifest.files) entry.hash = oracleHash(text(f, entry.file))
      resign(e)
      save(f)
      assert.equal(text(f, consumer), importerBytes, 'PD12 pure retarget preserves importer bytes')
      assert.equal(
        text(f, 'src/lib/choice.mjs'),
        targetBytes,
        'PD12 pure retarget preserves target bytes'
      )
      const changed = oracleGraph(f.root, [consumer])
      assert.equal(
        changed.edges.find(
          (edge) => edge.file === consumer && edge.specifier === '../src/lib/choice'
        ).target,
        'src/lib/choice.js',
        'PD12 new .js candidate resolves before the unchanged .mjs file'
      )
      const out = staleResolution(f, 'PD12 pure resolution retarget rejected')
      assert.deepEqual(codes(out), ['STALE_EVIDENCE'], 'PD12 pure retarget has no other finding')
      assert.deepEqual(
        out.report.violations[0].dependencies,
        ['subject-resolution'],
        'PD12 pure retarget has no byte, oracle or witness rejection'
      )
    } finally {
      f.close()
    }
  })
  run('debt', () => {
    const { f } = approved()
    try {
      healthy(f)
      historical(f)
      write(f.root, 'src/lib/new.js', 'export const newDebt=row=>Number(row.b)\n')
      const out = native(f, false)
      assert.equal(out.status, 1, 'PD12 scoped freshness cannot swallow new debt')
      assert(codes(out).includes('NEW_SITE'), 'PD12 actual debt is reported')
    } finally {
      f.close()
    }
    const { f: m2 } = approved()
    try {
      healthy(m2)
      historical(m2)
      write(m2.root, owner, 'export const f=row=>row.a\n')
      save(m2)
      const out = native(m2, false)
      assert.equal(out.status, 1, 'PD12 M2 disappearance remains blocked')
      assert(codes(out).includes('M2_TARGET_REQUIRED'), 'PD12 missing target is reported')
    } finally {
      m2.close()
    }
  })
  run('legacy', () => {
    const { f, e } = approved({
      extra: { 'src/components/chips/ChipsPanel.jsx': 'export const panel=1\n' },
    })
    try {
      delete e.subjectManifest.resolutionScope
      delete e.subjectManifest.resolutionRoots
      e.subjectManifest.resolutionHash = oracleHash(universe(reader(f.root)).resolution)
      resign(e)
      save(f)
      healthy(f)
      historical(f)
      write(f.root, 'src/lib/unrelated.js', "import './numericUtils.js';export const unrelated=1\n")
      save(f)
      const out = reject(f, 'PD12 legacy global receipt does not auto-upgrade', 'STALE_EVIDENCE')
      assert(out.report.violations.some((v) => v.dependencies?.includes('resolution-map')))
    } finally {
      f.close()
    }
  })
  run('legacy-upgrade', () => {
    const extra = 'reviews/legacy-extra.md'
    const { f, e } = approved({ extra: { [extra]: 'legacy supplemental binding\n' } })
    try {
      delete e.subjectManifest.resolutionScope
      delete e.subjectManifest.resolutionRoots
      e.subjectManifest.resolutionHash = oracleHash(universe(reader(f.root)).resolution)
      e.subjectManifest.files.push({ file: extra, hash: oracleHash(text(f, extra)) })
      resign(e)
      save(f)
      healthy(f, 'PD12 legacy prior with an extra non-closure file is approved')
      historical(f)
      const next = structuredClone(e)
      next.action = 'revalidate'
      next.priorEvent = e.eventId
      next.eventId = oracleHash(['PD12-legacy-upgrade', e.eventId])
      const graph = bind(f, next)
      assert.deepEqual(next.subjectManifest.resolutionRoots, graph.roots)
      assert(!graph.roots.includes(extra), 'PD12 legacy extra binding is not a canonical root')
      assert(!next.subjectManifest.files.some((entry) => entry.file === extra))
      f.dispositions.events.push(next)
      save(f)
      healthy(f, 'PD12 legacy BASE prior upgrades to checker-derived scoped roots')
      rmSync(path.join(f.root, extra))
      healthy(f, 'PD12 legacy extra file is not inherited as a requirement')
    } finally {
      f.close()
    }
  })
  run('code-deleted', () => {
    const f = fixture(one)
    const witness = 'tests/deleted.test.mjs'
    try {
      const unit = f.census.units.find((u) => u.file === owner)
      rmSync(path.join(f.root, owner))
      write(
        f.root,
        witness,
        "import assert from 'node:assert/strict';import {existsSync} from 'node:fs';assert.equal(existsSync(new URL('../src/lib/owner.js',import.meta.url)),false)\n"
      )
      const e = eventFor(f, unit, 'code-deleted')
      e.witnessRefs = [witness]
      sign(f, e)
      bind(f, e)
      assert.equal(
        e.subjectManifest.files.find((entry) => entry.file === owner).hash,
        oracleHash('missing'),
        'PD12 deleted origin is explicitly bound as missing'
      )
      assert(e.subjectManifest.resolutionRoots.includes(witness))
      const proof = spawnSync(process.execPath, [witness], { cwd: f.root, encoding: 'utf8' })
      assert.equal(proof.status, 0, 'PD12 ordinary test-file witness asserts the deleted origin')
      retire(f, [e])
      healthy(f, 'PD12 scoped code-deleted accepts a non-JSON test witness')
      historical(f)
      write(f.root, witness, text(f, witness) + '// changed witness bytes\n')
      const out = reject(
        f,
        'PD12 scoped code-deleted binds the ordinary test witness',
        'STALE_EVIDENCE'
      )
      assert.equal(out.status, 1)
      assert(
        out.report.violations.some(
          (v) => v.code === 'STALE_EVIDENCE' && v.dependencies?.includes(witness)
        )
      )
    } finally {
      f.close()
    }
  })
  run('repro', () => {
    const receipts = []
    const source =
      "export function f(row){return typeof row.a==='string' && /^[0-9]{1,4}$/.test(row.a) ? Number(row.a) : null}"
    for (const legacy of [true, false]) {
      const f = fixture(source, productExtras)
      try {
        const { e, receipt } = approve(f, { body: source.replace('Number(', 'T(') })
        assert.equal(
          receipt.status,
          'UNOBSERVABLE_ON_NULL',
          'PD12 repro uses the real reviewed-unobservable path'
        )
        bind(f, e)
        if (legacy) {
          delete e.subjectManifest.resolutionScope
          delete e.subjectManifest.resolutionRoots
          e.subjectManifest.resolutionHash = oracleHash(universe(reader(f.root)).resolution)
          resign(e)
        }
        retire(f, [e])
        const pending = cli(f.root, f.base)
        const row = pending.report.violations.find((v) => v.code === 'UNOBSERVABLE_ON_NULL')
        assert(row, 'PD12 unobservable override starts blocked before review')
        const finding = { ...row }
        for (const field of ['censusId', 'path', 'status', 'severity']) delete finding[field]
        e.override.push({
          code: finding.code,
          findingHash: oracleHash(finding),
          positions: finding.positions,
          rationale:
            'fixture-only review: bounded ASCII digit strings; null-like values never reach conversion',
        })
        save(f)
        const accepted = healthy(f)
        assert.equal(
          accepted.report.status,
          'REVIEW_ACCEPTED',
          'PD12 override is actually reviewed, not an M3 kill'
        )
        historical(f)
        const before = text(f, 'config/raw-number-ratchet-dispositions.json')
        write(
          f.root,
          'src/lib/unrelated.js',
          "import './numericUtils.js';export const unrelated=1\n"
        )
        save(f)
        const out = native(f, false)
        assert.equal(
          out.status,
          legacy ? 1 : 0,
          'PD12 same unrelated import blocks legacy override and preserves scoped override'
        )
        assert.equal(
          text(f, 'config/raw-number-ratchet-dispositions.json'),
          before,
          'PD12 repro does not re-sign after source mutation'
        )
        assert.equal(out.report.status, legacy ? 'FAIL' : 'REVIEW_ACCEPTED')
        receipts.push({
          format: legacy ? 'legacy-global' : 'subject-outgoing/v1',
          exit: out.status,
          reportStatus: out.report.status,
          codes: codes(out),
        })
      } finally {
        f.close()
      }
    }
    return { receipts }
  })
  run('canonical', () => {
    const { f, e } = approved({
      prefix: "import '../src/lib/direct.js';import '../src/lib/direct.js';",
    })
    try {
      const graph = bind(f, e)
      const actual = graph.edges.filter((edge) => edge.file === consumer)
      assert.deepEqual(
        actual,
        [
          { file: consumer, specifier: '../src/lib/direct.js', target: direct },
          { file: consumer, specifier: '../src/lib/owner.js', target: owner },
        ],
        'PD12 hand-written edge oracle deduplicates specifiers'
      )
      save(f)
      healthy(f)
      e.subjectManifest.resolutionScope = 'subject-outgoing/v2'
      resign(e)
      save(f)
      assert.equal(native(f).status, 2, 'PD12 unknown resolution scope is rejected')
      e.subjectManifest.resolutionScope = 'subject-outgoing/v1'
      e.subjectManifest.resolutionRoots.reverse()
      resign(e)
      save(f)
      assert.equal(native(f).status, 2, 'PD12 noncanonical roots are schema errors')
    } finally {
      f.close()
    }
  })
  run('base-consumer', () => {
    const { f, e, receipt, mutant } = approved()
    try {
      healthy(f)
      historical(f)
      const next = structuredClone(e)
      next.action = 'revalidate'
      next.priorEvent = e.eventId
      next.eventId = oracleHash(['scoped-revalidation', e.eventId])
      next.witnessRefs = ['reviews/new-witness.json']
      const module = 'tests/new-observe.mjs'
      write(f.root, module, text(f, consumer).replace(`import '../${direct}';`, ''))
      rmSync(path.join(f.root, consumer))
      const current = { ...receipt, consumerManifest: { ...receipt.consumerManifest, module } }
      refreshWitness(f, next, current, mutant)
      // Author signs the HEAD-only closure, attempting to discard the approved
      // BASE consumer. Membership must still require the BASE module/closure.
      bind(f, next)
      f.dispositions.events.push(next)
      save(f)
      const out = reject(
        f,
        'PD12 deleted approved consumer remains required',
        'SUBJECT_MANIFEST_INCOMPLETE'
      )
      assert(
        out.report.violations.some((v) => v.files?.includes(consumer)),
        'PD12 BASE consumer identity retained after HEAD ref replacement'
      )
    } finally {
      f.close()
    }
  })
  run('advance', () => {
    const { f, e, receipt, mutant } = approved()
    try {
      healthy(f)
      historical(f)
      const next = structuredClone(e)
      next.action = 'revalidate'
      next.priorEvent = e.eventId
      next.eventId = oracleHash(['advance-base', e.eventId])
      write(f.root, consumer, text(f, consumer).replace(`import '../${direct}';`, ''))
      refreshWitness(f, next, receipt, mutant)
      bind(f, next, e.subjectManifest.resolutionRoots)
      f.dispositions.events.push(next)
      save(f)
      healthy(f, 'PD12 complete revalidation succeeds')
      historical(f)
      healthy(f, 'PD12 advancing base cannot expire an unchanged receipt')
      write(f.root, leaf, text(f, leaf) + '// retained dependency changed\n')
      save(f)
      reject(f, 'PD12 inherited dependency bytes remain bound', 'STALE_EVIDENCE')
    } finally {
      f.close()
    }
  })
  run('named-lineage', () => {
    const file = 'src/lib/domain.js'
    const f = fixture(one, {
      [file]:
        "import {toNullableNumber as T} from './numericUtils.js';export const domain=v=>T(v)\n",
    })
    try {
      write(
        f.root,
        owner,
        "import {domain} from './domain.js';export function f(row){if(row.pick)return domain(row.a);return domain(row.a)}\n"
      )
      const c = context(f),
        p = c.u.scans.get(owner).parsed
      assert.equal(
        c.mapping.state,
        'AMBIGUOUS_LINEAGE',
        'PD12 named lineage really needs an override'
      )
      const target = p.nodes
        .filter((n) => n.type === 'CallExpression' && n.callee.name === 'domain')
        .at(-1)
      const def = c.r.exported(file, 'domain')
      write(f.root, 'reviews/domain-contract.md', 'fixture nullable domain contract')
      write(f.root, 'reviews/domain-review.md', 'fixture-only independent helper review')
      const helper = {
        file,
        owner: 'domain',
        sourceHash: oracleHash(def.parsed.source),
        definitionHash: oracleHash(canonical(def.node)),
        exportName: 'domain',
        usageBindings: [{ file: owner, calleeHash: oracleHash(canonical(target.callee)) }],
        status: 'reviewed',
        contractRefs: ['reviews/domain-contract.md'],
        reviewRefs: ['reviews/domain-review.md'],
      }
      helper.cross_model_review = {
        reviewerModel: 'Claude fixture',
        implementerModel: 'Codex fixture',
        verdict: 'ACCEPT',
        evidenceRef: helper.reviewRefs[0],
        subjectManifestHash: oracleHash([
          helper.file,
          helper.owner,
          helper.sourceHash,
          helper.definitionHash,
          helper.exportName,
          helper.usageBindings,
          helper.contractRefs,
        ]),
      }
      f.dispositions.helperEntries.push(helper)
      const mapping = { ...c.mapping, state: 'mapped', holder: target }
      const mutant = materializeMutant(c.unit, mapping, target, p)
      write(
        f.root,
        consumer,
        "import {f} from '../src/lib/owner.js';export const observe=input=>({value:f(input),operand:input.a})\n"
      )
      const receipt = runConsumerWitness({
        read: reader(f.root),
        universe: c.u,
        unit: c.unit,
        mutant,
        manifest: {
          module: consumer,
          cases: [
            {
              caseId: 'null',
              class: 'NULL_ZERO',
              input: { a: null },
              operand: null,
              expected: null,
              assertion: 'fixture missing remains missing',
            },
          ],
        },
      })
      assert.equal(receipt.status, 'M3_KILLED', 'PD12 named helper has a real healthy witness')
      write(f.root, 'reviews/witness.json', json(receipt))
      const event = eventFor(f, c.unit, 'named-helper')
      event.targetRefs = [{ file: owner, span: target.range }]
      event.witnessRefs = ['reviews/witness.json']
      event.override = [
        {
          code: 'LINEAGE_OVERRIDE',
          machineMappingHash: oracleHash({ state: c.mapping.state, holder: null }),
          alternative: { file: owner, span: target.range },
          positions: [{ file: owner, span: target.range }],
          rationale: 'fixture exact second return',
        },
      ]
      event.subjectManifest.oracleHash = retirementOracle(
        c.unit,
        mapping,
        kLedger(c.u, c.r, f.dispositions.helperEntries)
      )
      sign(f, event)
      bind(f, event, [...helper.contractRefs, ...helper.reviewRefs])
      retire(f, [event])
      const accepted = healthy(f, 'PD12 named helper lineage shares complete canonical context')
      assert(
        codes(accepted).includes('LINEAGE_OVERRIDE'),
        'PD12 named helper override actually applied'
      )
      event.subjectManifest.files = event.subjectManifest.files.filter(
        (entry) => entry.file !== helper.contractRefs[0]
      )
      resign(event)
      save(f)
      reject(f, 'PD12 named helper contract omission rejected', 'SUBJECT_MANIFEST_INCOMPLETE')
    } finally {
      f.close()
    }
  })
  run('lineage', () => {
    const { f, e } = approved()
    try {
      const c = context(f)
      const span = c.mapping.holder.range
      e.override.push({
        code: 'LINEAGE_OVERRIDE',
        machineMappingHash: oracleHash({ state: c.mapping.state, holder: span }),
        alternative: { file: owner, span },
        positions: [{ file: owner, span }],
        rationale: 'fixture exact holder, not production approval',
      })
      resign(e)
      save(f)
      const accepted = healthy(f)
      assert(
        codes(accepted).includes('LINEAGE_OVERRIDE'),
        'PD12 scoped LINEAGE_OVERRIDE actually accepted'
      )
      e.subjectManifest.resolutionHash = oracleHash('wrong topology')
      resign(e)
      save(f)
      const rejected = reject(f, 'PD12 LINEAGE_OVERRIDE uses canonical freshness')
      assert(
        !codes(rejected).includes('LINEAGE_OVERRIDE'),
        'PD12 stale lineage override not applied'
      )
    } finally {
      f.close()
    }
  })
  run('intentional', () => {
    const f = fixture(one, { 'tests/exact-dep.mjs': 'export const exact=1\n' })
    try {
      const unit = f.census.units.find((u) => u.file === owner)
      write(
        f.root,
        'tests/exact.mjs',
        "import '../src/lib/owner.js';import './exact-dep.mjs';export const tested=true\n"
      )
      for (const ref of ['reviews/intentional-a.md', 'reviews/intentional-b.md'])
        write(f.root, ref, 'fixture review only')
      const receipt = {
        censusId: unit.censusId,
        evidenceHash: unit.evidenceHash,
        count: 1,
        inputContract: 'fixture of an explicit exact-number contract',
        boundaryCases: [
          'null',
          'empty',
          'whitespace',
          'false',
          'true',
          'undefined',
          'invalid',
          'zero',
          'numeric-string',
          'normal',
        ].map((caseClass) => ({
          caseClass,
          assertion: 'fixture boundary contract',
          expected: null,
        })),
        testRefs: ['tests/exact.mjs'],
        reviewRefs: ['reviews/intentional-a.md', 'reviews/intentional-b.md'],
        subjectManifest: { policyVersion: 'raw-number-ast-v2' },
        cross_model_review: {
          reviewerModel: 'Claude fixture',
          implementerModel: 'Codex fixture',
          verdict: 'ACCEPT',
          evidenceRef: 'reviews/intentional-a.md',
        },
      }
      const pinOracle = () => {
        receipt.subjectManifest.oracleHash = oracleHash({
          censusId: unit.censusId,
          evidenceHash: unit.evidenceHash,
          inputContract: receipt.inputContract,
          boundaryCases: receipt.boundaryCases,
          testRefs: receipt.testRefs,
        })
      }
      pinOracle()
      bind(f, receipt)
      const live = f.dispositions.live.find((l) => l.censusId === unit.censusId)
      Object.assign(live, {
        status: 'intentional-exact',
        owner: 'fixture',
        rationale: 'explicit fixture contract',
        evidenceRefs: ['reviews/intentional.json'],
        reviewRefs: receipt.reviewRefs,
      })
      const persist = () => {
        write(f.root, live.evidenceRefs[0], json(receipt))
        save(f)
      }
      persist()
      healthy(f)
      const original = structuredClone(receipt.subjectManifest)
      for (const file of [
        'tests/exact-dep.mjs',
        'package-lock.json',
        'scripts/lib/raw-number-state.mjs',
      ]) {
        receipt.subjectManifest = structuredClone(original)
        receipt.subjectManifest.files = receipt.subjectManifest.files.filter(
          (entry) => entry.file !== file
        )
        resign(receipt)
        persist()
        reject(
          f,
          `PD12 intentional-exact binds required bytes: ${file}`,
          'INTENTIONAL_REVIEW_REQUIRED'
        )
      }
      receipt.subjectManifest = structuredClone(original)
      receipt.subjectManifest.oracleHash = oracleHash('wrong intentional oracle')
      resign(receipt)
      persist()
      reject(f, 'PD12 intentional-exact oracle rejected', 'INTENTIONAL_REVIEW_REQUIRED')
      receipt.subjectManifest = structuredClone(original)
      resign(receipt)
      persist()
      historical(f)
      write(
        f.root,
        'tests/replacement.mjs',
        "import '../src/lib/owner.js';export const tested=true\n"
      )
      receipt.testRefs = ['tests/replacement.mjs']
      rmSync(path.join(f.root, 'tests/exact.mjs'))
      pinOracle()
      bind(f, receipt)
      persist()
      reject(
        f,
        'PD12 intentional-exact cannot drop BASE test consumer',
        'INTENTIONAL_REVIEW_REQUIRED'
      )
    } finally {
      f.close()
    }
  })
  run('ledger', () => {
    const { f } = approved()
    try {
      healthy(f)
      historical(f)
      const census = text(f, 'config/raw-number-c-census.json')
      const original = structuredClone(f.dispositions)
      f.dispositions.events.length = 0
      save(f)
      reject(f, 'PD12 scoped format cannot reset append-only history', 'APPEND_ONLY_VIOLATION')
      f.dispositions = original
      save(f)
      const changed = JSON.parse(census)
      changed.B0 = f.base
      write(f.root, 'config/raw-number-c-census.json', json(changed))
      assert.notEqual(native(f).status, 0, 'PD12 scoped format cannot reset frozen B0')
    } finally {
      f.close()
    }
  })
  if (only) assert.equal(rows.length, 1, 'PD12 targeted suite selects exactly one case')
  return rows
}
