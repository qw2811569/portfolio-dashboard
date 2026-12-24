#!/usr/bin/env node
// @ts-check
// Linux only: includes flock and /proc lifecycle witnesses.
import assert from 'node:assert/strict'
import { parse as parseYaml } from 'yaml'
import {
  readFileSync,
  writeFileSync,
  rmSync,
  symlinkSync,
  mkdtempSync,
  mkdirSync,
  chmodSync,
  cpSync,
  renameSync,
} from 'node:fs'
import path from 'node:path'
import { tmpdir } from 'node:os'
import { spawnSync, spawn } from 'node:child_process'
import { once } from 'node:events'
import { fileURLToPath } from 'node:url'
import {
  parseSource,
  scanParsed,
  inventory,
  hash,
  json,
  canonical,
} from '../../../scripts/lib/raw-number-inventory.mjs'
import { reader, universe } from '../../../scripts/lib/raw-number-source.mjs'
import { allowance, growth } from '../../../scripts/lib/raw-number-state.mjs'
import {
  mappings,
  resolver,
  kLedger,
  materializeMutant,
  targetsInHolder,
  conservation,
} from '../../../scripts/lib/raw-number-retirement.mjs'
import {
  runConsumerWitness,
  classifyWitness,
  encodeObservation,
} from '../../../scripts/lib/raw-number-witness.mjs'
import { splitStaticChain } from '../../../scripts/ci-static-without-launcher.mjs'
import {
  fixture,
  cli,
  write,
  commit,
  eventFor,
  retire,
  TOOL_ROOT,
  command,
  bindSubject,
} from './support.mjs'
import { cases, IMPORT, one, two } from './cases.mjs'
const code = (p, text) => scanParsed(parseSource(p, text))
export function scannerSuite() {
  const fixtures = [
    ['export const f=r=>Number(r.a)', { C: 1, D: 0, other: 0 }],
    [
      'const x="Number(fake.a)";/* Number(fake.a) */ const t=`Number(fake.a)`;const re=/Number(fake.a)/;',
      { C: 0, D: 0, other: 0 },
    ],
    ['export const f=r=><div a={Number(r.a)}>{`${Number(r.b)}`}</div>', { C: 2, D: 0, other: 0 }],
    [
      'export function f(r,x=Number(r.a)){class C{v=Number(r.b);[Number(r.c)](){}} return Number\n(r.d)}',
      { C: 4, D: 0, other: 0 },
    ],
    [
      'export const f=r=>[Number((r??{}).a),Number(r[1+2]),Number(r.a??0),Number(r)]',
      { C: 2, D: 2, other: 0 },
    ],
    [
      'export const f=r=>[Number?.(r.a),globalThis.Number(r.a),window["Number"](r.a)]',
      { C: 3, D: 0, other: 0 },
    ],
    [
      'export function f(Number,r){return Number(r.a)};const x={Number:x=>x};x.Number(1)',
      { C: 0, D: 0, other: 2 },
    ],
    [
      'const n=Number;[1].map(Number);new Number(1);Number.call(null,1);(0,Number)(1);const r=globalThis;',
      { C: 0, D: 0, other: 6 },
    ],
    [
      'typeof Number;Number.isFinite;Number.isInteger(1);Number.EPSILON;Number.parseFloat("1");typeof window;globalThis.console.log(1)',
      { C: 0, D: 0, other: 0 },
    ],
    [
      'Number.EPSILON=1;delete Number.NaN;const fn=Number.parseFloat;const k="Number";globalThis[k](r.a)',
      { C: 1, D: 0, other: 3 },
    ],
    ['const f=()=>Number((Number(r.a)).a);', { C: 2, D: 0, other: 0 }],
    ['module.exports=function f(r){return Number(r.a)}', { C: 1, D: 0, other: 0 }, 'src/lib/a.cjs'],
  ]
  for (const [text, expected, file = 'src/lib/a.jsx'] of fixtures) {
    let result
    try {
      result = inventory([code(file, text)]).families
    } catch (error) {
      error.message += ` SOURCE: ${text}`
      throw error
    }
    assert.deepEqual(result, expected, `W01-W11 scanner ${text}`)
  }
  const a = code('src/lib/a.js', 'export const f = r => Number(r.a)'),
    b = code('src/lib/a.js', 'export const f = r => /*x*/ Number ( r . a )')
  assert.equal(a.occurrences[0].debtKey, b.occurrences[0].debtKey, 'W12 whitespace stable')
  const moved = code('src/lib/a.js', 'export function f(r){const unrelated=1;return Number(r.a)}'),
    original = code('src/lib/a.js', 'export function f(r){return Number(r.a)}')
  assert.equal(moved.occurrences[0].debtKey, original.occurrences[0].debtKey, 'W12 sibling stable')
  assert.notEqual(
    code('src/lib/a.js', 'export function f(r){return Number(r.b)}').occurrences[0].debtKey,
    original.occurrences[0].debtKey,
    'W13 argument changes'
  )
  assert.throws(() => canonical({ type: 'UnseenNode' }), /UNKNOWN_NODE/)
  assert.throws(
    () => canonical({ type: 'Identifier', name: 'x', surprise: { type: 'Identifier', name: 'y' } }),
    /UNKNOWN_CHILD/
  )
  const i = inventory([original]),
    forged = structuredClone(i)
  forged.entries[0].count = 5
  assert.equal(allowance(forged, i).get(i.entries[0].debtKey), 1, 'W25 per-key min')
  const other = inventory([code('src/lib/a.js', 'export function f(r){return Number(r.b)}')])
  assert.equal(
    growth(other, allowance(i, i))[0].code,
    'NEW_SITE',
    'W13 replacement cannot borrow count'
  )
  return { id: 'W01-W16/W25', status: 'PASS' }
}
// Hand-written admission/conservation expectations, independent of review blockers.
const machineOracles = {
  'H1-stores': ['C_RETIREMENT_TRANSFERRED', 'CODE_DELETED_NOT_ADMISSIBLE'],
  H2: ['C_RETIREMENT_TRANSFERRED', 'CODE_DELETED_NOT_ADMISSIBLE'],
  'H2-object-alias': ['C_RETIREMENT_TRANSFERRED', 'CODE_DELETED_NOT_ADMISSIBLE'],
  H2b: ['C_RETIREMENT_TRANSFERRED', 'CODE_DELETED_NOT_ADMISSIBLE'],
  T1: ['C_RETIREMENT_TRANSFERRED', 'CODE_DELETED_NOT_ADMISSIBLE'],
  'T2-PR2': ['C_RETIREMENT_TRANSFERRED', 'CODE_DELETED_NOT_ADMISSIBLE'],
  'T3-PR2': ['C_RETIREMENT_TRANSFERRED', 'CODE_DELETED_NOT_ADMISSIBLE'],
  'H1-mjs': ['C_RETIREMENT_TRANSFERRED', 'NEW_SITE', 'ORPHAN_C'],
  H3: ['C_RETIREMENT_TRANSFERRED', 'M2_TARGET_REQUIRED', 'MUTANT_UNMATERIALIZABLE'],
  P1: ['C_RETIREMENT_TRANSFERRED', 'M2_TARGET_REQUIRED', 'MUTANT_UNMATERIALIZABLE'],
  P2: ['C_RETIREMENT_TRANSFERRED', 'M2_TARGET_REQUIRED', 'MUTANT_UNMATERIALIZABLE'],
  D1: ['UNOBSERVABLE_ON_NULL'],
  D2: ['UNOBSERVABLE_ON_NULL'],
  D3: ['UNOBSERVABLE_ON_NULL'],
  L1: ['UNOBSERVABLE_ON_NULL'],
  L2: ['UNOBSERVABLE_ON_NULL'],
  L3: ['UNOBSERVABLE_ON_NULL'],
  L3b: ['UNOBSERVABLE_ON_NULL'],
  L4: ['UNOBSERVABLE_ON_NULL'],
  L6: ['UNOBSERVABLE_ON_NULL'],
  R1b: ['UNOBSERVABLE_ON_NULL'],
  S1: [
    'C_RETIREMENT_TRANSFERRED',
    'M2_TARGET_REQUIRED',
    'MUTANT_UNMATERIALIZABLE',
    'UNOBSERVABLE_ON_NULL',
  ],
  L5: [],
  L7: [],
  R1: [],
  'T2-PR1': [],
  'T3-PR1': [],
  U1: ['C_RETIREMENT_TRANSFERRED', 'UNOBSERVABLE_ON_NULL'],
  T4: ['C_RETIREMENT_TRANSFERRED', 'UNOBSERVABLE_ON_NULL'],
  L10: ['C_RETIREMENT_TRANSFERRED', 'UNOBSERVABLE_ON_NULL'],
  X1: ['CLAIMED_UNIT_IS_LIVE', 'M2_TARGET_REQUIRED', 'UNOBSERVABLE_ON_NULL'],
  T3b: ['CODE_DELETED_NOT_ADMISSIBLE', 'C_RETIREMENT_TRANSFERRED', 'UNOBSERVABLE_ON_NULL'],
  T3c: ['CODE_DELETED_NOT_ADMISSIBLE', 'C_RETIREMENT_TRANSFERRED', 'STALE_EVIDENCE'],
  L8: ['CODE_DELETED_NOT_ADMISSIBLE'],
  L9: ['STALE_EVIDENCE', 'UNOBSERVABLE_ON_NULL'],
}
export function retirementSuite(selected = null) {
  const rows = []
  for (const c of cases.filter((c) => !selected || c.id === selected)) {
    const f = fixture(c.b, c.extra)
    try {
      const units = f.census.units
        .filter((u) => u.file === 'src/lib/owner.js')
        .sort((a, b) =>
          json([a.statementSlot, a.slot]).localeCompare(json([b.statementSlot, b.slot]))
        )
      if (c.pre) {
        write(f.root, 'src/lib/owner.js', c.pre)
        write(
          f.root,
          'config/raw-number-ratchet-baseline.json',
          json(inventory(universe(reader(f.root)).scans.values()))
        )
        f.base = commit(f.root, 'preplant without retirement')
      }
      if (c.prior) {
        write(f.root, 'src/lib/owner.js', c.prior)
        retire(f, [eventFor(f, units[0], c.priorKind || 'code-deleted')])
        f.base = commit(f.root, 'prior PR retirement')
      }
      write(f.root, 'src/lib/owner.js', c.h)
      for (const [p, s] of Object.entries(c.headExtra || {})) write(f.root, p, s)
      const events = []
      if (!c.noRetire)
        for (let i = 0; i < units.length; i++) {
          if (f.dispositions.events.some((e) => e.censusId === units[i].censusId)) continue
          if (!c.all && i !== (c.claimLast ? units.length - 1 : 0)) continue
          const e = eventFor(f, units[i], c.kinds?.[i] || c.kind || 'migrated-nullable')
          const u = universe(reader(f.root)),
            r = resolver(u, reader(f.root))
          for (const s of u.scans.values())
            for (const n of s.parsed.nodes || [])
              if (r.helper(s.parsed, n)?.kind === e.kind)
                e.targetRefs.push({ file: s.parsed.file, span: n.range })
          events.push(e)
        }
      retire(f, events)
      const out = cli(f.root, f.base),
        codes = out.report?.violations.map((v) => v.code) || []
      assert.notEqual(
        out.status,
        null,
        `${c.id}: child must finish; ${out.error?.message || out.signal}`
      )
      assert(out.report, `${c.id}: child report must parse`)
      assert.notEqual(out.status, 2, `${c.id}: tool error ${out.stdout} ${out.stderr}`)
      if (c.b0Limit !== undefined)
        assert(
          out.report.KLedger.events.some((e) =>
            e.conservation.findings.some(
              (v) => v.equation === 'B0_CUMULATIVE' && v.expected === c.b0Limit
            )
          ),
          `${c.id}: exact cumulative B0 limit`
        )
      const requiredEvidence = c.noRetire
        ? []
        : ['RETIREMENT_EVIDENCE_REQUIRED', 'REVIEW_REQUIRED', 'SUBJECT_MANIFEST_INCOMPLETE']
      const exactCodes = [...new Set([...requiredEvidence, ...machineOracles[c.id]])].sort()
      assert.deepEqual(
        [...new Set(codes)].sort(),
        exactCodes,
        `${c.id}: complete machine finding set`
      )
      for (const expected of c.codes || [])
        assert(codes.includes(expected), `${c.id}: expected ${expected}, got ${codes}`)
      if (c.witness && c.all)
        assert(!codes.includes('EXCLUSIVE_TARGET_REQUIRED'), `${c.id}: mapped slots may share T`)
      if (c.clean)
        assert(!codes.includes('C_RETIREMENT_TRANSFERRED'), `${c.id}: conservation false red`)
      if (c.noB0)
        assert(
          !out.report.KLedger.events.some((e) =>
            e.conservation.findings.some((v) => v.equation === 'B0_CUMULATIVE')
          ),
          `${c.id}: mapped must not apply B0`
        )
      if (c.noRetire) assert.equal(out.status, 0, `${c.id}: no M5 gate`)
      const witnesses = []
      if (c.witness) {
        const read = reader(f.root),
          u = universe(read),
          u0 = universe(reader(f.root, f.B0)),
          r = resolver(u, read),
          mp = mappings(f.census, u0, u, resolver(u0, reader(f.root, f.B0))),
          p = u.scans.get('src/lib/owner.js').parsed
        for (const unit of units) {
          const mapping = mp.find((m) => m.censusId === unit.censusId)
          let target =
            mapping.state === 'mapped'
              ? targetsInHolder(p, mapping.holder, r, 'migrated-nullable', unit, [])
              : p.nodes.filter((n) => r.helper(p, n))
          assert.equal(target.length, 1, `${c.id}: unique T`)
          const mutant = materializeMutant(unit, mapping, target[0], p)
          write(
            f.root,
            'tests/observe.mjs',
            "import {f} from '../src/lib/owner.js';export function observe(input){return {value:f(input),operand:input.a}}"
          )
          const receipt = runConsumerWitness({
            read: reader(f.root),
            universe: u,
            unit,
            mutant,
            manifest: {
              module: 'tests/observe.mjs',
              cases: [
                {
                  caseId: 'null',
                  class: 'NULL_ZERO',
                  input: { a: null },
                  operand: null,
                  expected: c.expected,
                  assertion: 'consumer output preserves missing',
                },
              ],
            },
          })
          if (mapping.state === 'mapped')
            assert.deepEqual(
              receipt.mutantDiff?.range,
              mapping.holder.range,
              `${c.id}: restore whole mapped holder`
            )
          assert.equal(receipt.status, c.witness, `${c.id}: ${json(receipt)}`)
          if (c.unmapped) assert.equal(receipt.mutantKind, 'exclusive-T-revert')
          witnesses.push(receipt)
        }
      }
      rows.push({
        id: c.id,
        status: 'PASS',
        exit: out.status,
        codes,
        witnesses,
        conservation: out.report.KLedger.events,
      })
    } finally {
      f.close()
    }
  }
  return rows
}
export function cliSuite() {
  const f = fixture(one)
  try {
    assert.equal(cli(f.root, f.base).status, 0, 'W18 healthy CLI')
    assert.equal(cli(f.root, f.base, ['--closure', 'C']).status, 1, 'W17 pending closure')
    assert.equal(cli(f.root, 'missing').status, 2, 'W16 missing base')
    assert.equal(cli(f.root, f.base, ['--wat']).status, 2, 'unknown flag')
    assert.equal(cli(f.root, f.base, ['--report', '--update']).status, 2, 'exclusive modes')
    const parserPackage = path.join(f.root, 'node_modules/espree/package.json'),
      parserBytes = readFileSync(parserPackage, 'utf8')
    writeFileSync(parserPackage, JSON.stringify({ ...JSON.parse(parserBytes), version: '999.0.0' }))
    assert.equal(
      cli(f.root, f.base).report.violations[0].code,
      'PARSER_POLICY_MISMATCH',
      'W26 parser upgrade cannot silently reuse policy/degraded baseline'
    )
    writeFileSync(parserPackage, parserBytes)
    for (const name of ['acorn', 'acorn-jsx', 'esrecurse', 'estraverse']) {
      const file = path.join(f.root, 'node_modules', name, 'package.json'),
        bytes = readFileSync(file, 'utf8')
      writeFileSync(file, JSON.stringify({ ...JSON.parse(bytes), version: '999.0.0' }))
      assert.equal(
        cli(f.root, f.base).report.violations[0].code,
        'PARSER_POLICY_MISMATCH',
        'F11 parser closure pin ' + name
      )
      writeFileSync(file, bytes)
    }
    const before = readFileSync(
      path.join(f.root, 'config/raw-number-ratchet-baseline.json'),
      'utf8'
    )
    write(f.root, 'src/lib/owner.js', 'export function f(row){return Number(row.b)}')
    const changed = cli(f.root, f.base)
    assert.equal(changed.status, 1)
    assert(changed.report.violations.some((v) => v.code === 'NEW_SITE'))
    assert.equal(cli(f.root, f.base, ['--update']).status, 1)
    assert.equal(
      readFileSync(path.join(f.root, 'config/raw-number-ratchet-baseline.json'), 'utf8'),
      before,
      'failed update cannot write'
    )
    commit(f.root, 'growth')
    write(f.root, 'unrelated.md', 'follow-up')
    commit(f.root, 'unrelated')
    assert(
      cli(f.root, f.base).report.violations.some((v) => v.code === 'NEW_SITE'),
      'fixed PR base follow-up'
    )
    write(f.root, 'src/lib/owner.js', one)
    write(f.root, 'src/lib/unsupported.ts', 'export const x=1')
    assert.equal(cli(f.root, f.base).report.violations[0].code, 'UNSUPPORTED_SOURCE_TYPE')
    rmSync(path.join(f.root, 'src/lib/unsupported.ts'))
    write(f.root, 'src/lib/invalid.js', Buffer.from([47, 47, 255]))
    assert.equal(
      cli(f.root, f.base).report.violations[0].code,
      'IO_ERROR',
      'W24 invalid UTF8 cannot collapse source hashes'
    )
    rmSync(path.join(f.root, 'src/lib/invalid.js'))
    symlinkSync('owner.js', path.join(f.root, 'src/lib/link.js'))
    assert.equal(cli(f.root, f.base).status, 2)
    rmSync(path.join(f.root, 'src/lib/link.js'))
    write(f.root, 'config/raw-number-ratchet-baseline.json.lock', 'foreign sentinel')
    assert.equal(cli(f.root, f.base, ['--update']).status, 2, 'foreign lock preserved')
    assert.equal(
      readFileSync(path.join(f.root, 'config/raw-number-ratchet-baseline.json.lock'), 'utf8'),
      'foreign sentinel'
    )
    rmSync(path.join(f.root, 'config/raw-number-ratchet-baseline.json.lock'))
    assert.equal(cli(f.root, f.base, ['--update']).status, 0)
    const snapshot = readFileSync(
      path.join(f.root, 'config/raw-number-ratchet-baseline.json'),
      'utf8'
    )
    write(f.root, 'src/lib/owner.js', 'export function f(row){return null}')
    assert.equal(
      cli(f.root, f.base, ['--prepare-dispositions']).status,
      1,
      'W17 prepare proposes without approving'
    )
    const proposed = JSON.parse(
      readFileSync(path.join(f.root, 'config/raw-number-ratchet-dispositions.json'), 'utf8')
    )
    assert.equal(proposed.events.length, 0, 'W17 prepare creates no approved event')
    assert(
      proposed.proposals.some((p) => p.kind === 'retirement'),
      'W17 retirement proposal emitted'
    )
    assert.equal(cli(f.root, f.base, ['--refresh']).status, 1, 'W17 refresh stops for review')
    assert.equal(
      readFileSync(path.join(f.root, 'config/raw-number-ratchet-baseline.json'), 'utf8'),
      snapshot,
      'W17 refresh did not write pending baseline'
    )
    write(f.root, 'src/lib/owner.js', one)
    proposed.live[0].status = 'intentional-exact'
    proposed.live[0].rationale = 'date parser'
    proposed.live[0].owner = 'fixture'
    proposed.live[0].evidenceRefs = ['missing-evidence']
    proposed.live[0].reviewRefs = ['Codex said yes', 'Claude said yes']
    write(f.root, 'config/raw-number-ratchet-dispositions.json', json(proposed))
    const intentional = cli(f.root, f.base, ['--closure', 'C'])
    assert.equal(intentional.status, 1, 'W33 review strings are not signed evidence')
    assert(
      `${intentional.stdout} ${intentional.stderr}`.includes('INTENTIONAL_REVIEW_REQUIRED'),
      'W33 intentional exact requires fresh contract/test/subject evidence'
    )
    return { id: 'W17-W19/W24/CLI', status: 'PASS' }
  } finally {
    f.close()
  }
}
export function witnessSuite() {
  const c = [{ caseId: 'true', class: 'REGRESSION', operand: true, expected: null, assertion: 'a' }]
  const output = (value) => ({
    status: 0,
    stdout: JSON.stringify([
      {
        value: encodeObservation(value),
        operand: encodeObservation(true),
        probes: [encodeObservation(true)],
      },
    ]),
  })
  assert.equal(
    classifyWitness(output(null), output(1), c).status,
    'UNOBSERVABLE_ON_NULL',
    'true is not NULL_ZERO'
  )
  assert.equal(
    classifyWitness(output(null), { status: 1, stdout: '' }, c).status,
    'INVALID',
    'runtime is not kill'
  )
  const bad = {
    status: 0,
    stdout: JSON.stringify([{ value: encodeObservation(NaN), operand: encodeObservation(null) }]),
  }
  assert.equal(
    classifyWitness(bad, bad, [
      {
        caseId: 'null',
        class: 'NULL_ZERO',
        operand: null,
        expected: null,
        assertion: 'missing is null',
      },
    ]).status,
    'INVALID',
    'W33 NaN must not masquerade as null in JSON transport'
  )
  return { id: 'W33 witness classification', status: 'PASS' }
}
export function wiringSuite() {
  const root = mkdtempSync(path.join(tmpdir(), 'ratchet-wiring-'))
  try {
    const pkg = JSON.parse(readFileSync(path.join(TOOL_ROOT, 'package.json'), 'utf8'))
    const chain = splitStaticChain(pkg)
    const step = parseYaml(
      readFileSync(path.join(TOOL_ROOT, '.github/workflows/ci.yml'), 'utf8')
    ).jobs['verify-static'].steps.find((s) => s.id === 'static')
    write(root, 'step.sh', step.run)
    const required = [
      'check:raw-number-ratchet',
      'test:raw-number-ratchet',
      'test:raw-number-ratchet-mutations',
      'check:finite-flow-ratchet',
    ].map((n) => `npm run ${n}`)
    const start = chain.indexOf(required[0])
    assert.deepEqual(
      chain.slice(start, start + 4),
      required,
      'W20 actual wrapper ordered raw gates'
    )
    write(root, 'package.json', json(pkg))
    write(
      root,
      'scripts/ci-static-without-launcher.mjs',
      readFileSync(path.join(TOOL_ROOT, 'scripts/ci-static-without-launcher.mjs'), 'utf8')
    )
    write(
      root,
      'bin/npm',
      `#!/usr/bin/env node
import {appendFileSync} from 'node:fs';const gate=process.argv[3];appendFileSync(process.env.RECORDER,gate+'\\n');process.exit(gate===process.env.FAIL_GATE?17:0)
`
    )
    chmodSync(path.join(root, 'bin/npm'), 0o755)
    for (const failGate of [
      '',
      ...required.slice(0, 3).map((c) => c.slice(8)),
      'check:raw-number-ratchet-closure',
    ]) {
      const log = path.join(root, `log-${failGate.replaceAll(':', '-') || 'healthy'}`)
      const child = spawnSync('bash', ['-e', 'step.sh'], {
        cwd: root,
        encoding: 'utf8',
        env: {
          PATH: `${path.join(root, 'bin')}:${process.env.PATH}`,
          RECORDER: log,
          FAIL_GATE: failGate,
          RAW_NUMBER_RATCHET_CLOSURE:
            failGate === 'check:raw-number-ratchet-closure' ? 'true' : 'false',
        },
        timeout: 30000,
      })
      assert.equal(child.status, failGate ? 17 : 0, `W20 propagation ${failGate}: ${child.stderr}`)
      const ran = readFileSync(log, 'utf8').trim().split('\n')
      if (failGate && failGate !== 'check:raw-number-ratchet-closure')
        assert(!ran.includes('check:finite-flow-ratchet'), 'W20 fail stops finite-flow')
      else if (failGate) assert(ran.includes(failGate), 'W20 dispatch closure actually ran')
      else
        for (const gate of required)
          assert(ran.includes(gate.slice(8)), `W20 child recorder ${gate}`)
    }
    return { id: 'W20 wrapper child process', status: 'PASS' }
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
}
export async function extendedSuite() {
  const results = []
  // R5 named-helper: a reviewed safe wrapper does not exempt an unmapped retirement from B0.
  const f = fixture('export function f(row){return {v:Number(row.a)}}', {
    'src/lib/domain.js': IMPORT + 'export const domain=v=>T(v)',
  })
  try {
    write(
      f.root,
      'src/lib/owner.js',
      "import {domain} from './domain.js';export function f(row){const alt=+row.a;return {v:Number(row.a),alt}}"
    )
    write(
      f.root,
      'config/raw-number-ratchet-baseline.json',
      json(inventory(universe(reader(f.root)).scans.values()))
    )
    f.base = commit(f.root, 'pre-arm alias in another PR')
    write(
      f.root,
      'src/lib/owner.js',
      "import {domain} from './domain.js';export function f(row){const alt=+row.a;return {v2:domain(row.a),v:alt,alt}}"
    )
    const helperU = universe(reader(f.root)),
      helperResolver = resolver(helperU, reader(f.root)),
      def = helperResolver.exported('src/lib/domain.js', 'domain')
    const binding = helperU.scans
      .get('src/lib/owner.js')
      .parsed.nodes.find((n) => n.type === 'CallExpression' && n.callee.name === 'domain')
    write(f.root, 'reviews/helper.md', 'fixture-only independent review; not a product signoff')
    write(f.root, 'reviews/helper-contract.md', 'nullable domain helper contract')
    const helper = {
      file: 'src/lib/domain.js',
      owner: 'domain',
      sourceHash: hash(def.parsed.source),
      definitionHash: hash(canonical(def.node)),
      exportName: 'domain',
      usageBindings: [{ file: 'src/lib/owner.js', calleeHash: hash(canonical(binding.callee)) }],
      status: 'reviewed',
      reviewRefs: ['reviews/helper.md'],
      contractRefs: ['reviews/helper-contract.md'],
      cross_model_review: null,
    }
    helper.cross_model_review = {
      reviewerModel: 'Claude fixture',
      implementerModel: 'Codex fixture',
      verdict: 'ACCEPT',
      evidenceRef: 'reviews/helper.md',
      subjectManifestHash: hash([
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
    const unit = f.census.units.find((u) => u.file === 'src/lib/owner.js'),
      e = eventFor(f, unit, 'named-helper'),
      u = universe(reader(f.root)),
      r = resolver(u, reader(f.root)),
      p = u.scans.get(unit.file).parsed
    e.targetRefs = p.nodes
      .filter((n) => r.helper(p, n, f.dispositions.helperEntries)?.kind === 'named-helper')
      .map((n) => ({ file: p.file, span: n.range }))
    const originalU = universe(reader(f.root, f.B0)),
      mapping = mappings(f.census, originalU, u, resolver(originalU, reader(f.root, f.B0))).find(
        (m) => m.censusId === unit.censusId
      ),
      target = p.nodes.find(
        (n) => r.helper(p, n, f.dispositions.helperEntries)?.kind === 'named-helper'
      )
    write(
      f.root,
      'tests/named-observe.mjs',
      "import {f} from '../src/lib/owner.js';export function observe(input){return {value:f(input),operand:input.a}}"
    )
    const namedWitness = runConsumerWitness({
      read: reader(f.root),
      universe: u,
      unit,
      mutant: materializeMutant(unit, mapping, target, p),
      manifest: {
        module: 'tests/named-observe.mjs',
        cases: [
          {
            caseId: 'null',
            class: 'NULL_ZERO',
            input: { a: null },
            operand: null,
            expected: { v2: null, v: 0, alt: 0 },
            assertion: 'decoy changes but original consumer still zero',
          },
        ],
      },
    })
    helper.status = 'pending'
    assert.equal(
      r.helper(p, target, f.dispositions.helperEntries) === null,
      true,
      'MD pending helper cannot count as reviewed'
    )
    helper.status = 'reviewed'
    assert.equal(
      namedWitness.status,
      'M3_KILLED',
      'R5 named helper decoy can kill fixed mutant but B0 must reject'
    )
    retire(f, [e])
    const out = cli(f.root, f.base)
    assert.equal(out.status, 1, 'R5 named helper failure remains exit1')
    assert(
      out.report.KLedger.events[0].conservation.findings.some(
        (v) => v.equation === 'B0_CUMULATIVE' && v.expected === 0 && v.actual === 1
      ),
      'R5 named wrapper B0 anchor'
    )
    results.push({
      id: 'R5-named-helper-wrapper',
      status: 'PASS',
      witness: namedWitness,
      exit: out.status,
      conservation: out.report.KLedger.events,
    })
  } finally {
    f.close()
  }
  // Three distinct follow-up PR bases; all retired IDs, including mapped migrations, consume R_H.
  const multi = fixture(
    'export function f(row){return [Number(row.a),Number(row.a),Number(row.a)]}'
  )
  try {
    const units = multi.census.units.sort((a, b) =>
      json([a.statementSlot, a.slot]).localeCompare(json([b.statementSlot, b.slot]))
    )
    for (let i = 0; i < 2; i++) {
      write(
        multi.root,
        'src/lib/owner.js',
        `export function f(row){const alt=+row.a;return [${units.map((_, j) => (j <= i ? 'null' : 'Number(row.a)')).join(',')}]}`
      )
      retire(multi, [eventFor(multi, units[i], 'code-deleted')])
      multi.base = commit(multi.root, `separate PR ${i + 1}`)
    }
    write(
      multi.root,
      'src/lib/owner.js',
      'export function f(row){const alt=+row.a;return [null,null,alt]}'
    )
    retire(multi, [eventFor(multi, units[2], 'code-deleted')])
    const out = cli(multi.root, multi.base)
    assert(
      out.report.KLedger.events.every((e) => e.conservation.R_H === 3),
      'R5 three PRs cumulative unique IDs'
    )
    assert(
      out.report.KLedger.events.some((e) =>
        e.conservation.findings.some(
          (v) => v.equation === 'B0_CUMULATIVE' && v.actual === 1 && v.expected === 0
        )
      ),
      'R5 cross PR preplant rejected'
    )
    results.push({
      id: 'R5-three-PR-retirement',
      status: 'PASS',
      exit: out.status,
      conservation: out.report.KLedger.events,
    })
  } finally {
    multi.close()
  }
  // Import/re-export aliases, two callsites and deduplication through multiple import paths.
  const imports = fixture(one, {
    'src/extra.js':
      "import {raw as a} from '../api/_lib/raw.js';import {raw as b} from '../api/_lib/reexport.js';export function w(row){return [a(row.a),b(row.a)]}",
    'api/_lib/raw.js': 'export function raw(v){const x=v;return Number(x)}',
    'api/_lib/reexport.js': "export {raw} from './raw.js'",
  })
  try {
    const read = reader(imports.root),
      u = universe(read),
      r = resolver(u, read),
      l = kLedger(u, r),
      unit = imports.census.units.find((u) => u.file === 'src/lib/owner.js')
    assert.equal(
      l.uses.filter((v) => v.file === 'src/extra.js' && v.operand === unit.operand).length,
      2,
      'W32 count wrapper arguments, not only definition'
    )
    assert.equal(u.manifest.filter((v) => v.file === 'api/_lib/raw.js').length, 1, 'W32 U dedup')
    results.push({ id: 'W32 imported-wrapper/re-export/dedup', status: 'PASS' })
  } finally {
    imports.close()
  }
  // v1 migration: fake tokens do not buy a new AST call; callee spans never swallow comments.
  const legacy = fixture(
    '/* Number(fake.a) */ export function f(row){return Number /* Number(fake.b) */ (row.a)}'
  )
  try {
    const source = readFileSync(path.join(legacy.root, 'src/lib/owner.js'), 'utf8')
    const read = reader(legacy.root, legacy.B0),
      u = universe(read)
    const files = []
    for (const scan of u.scans.values())
      if (/^src\/(?:components|hooks|pages|lib)\//.test(scan.parsed.file)) {
        const map = new Map()
        for (const line of scan.parsed.source.split('\n')) {
          const n = [...line.matchAll(/\bNumber\s*\(/g)].length
          if (n) map.set(line.trim(), (map.get(line.trim()) || 0) + n)
        }
        if (map.size)
          files.push({
            file: scan.parsed.file,
            count: [...map.values()].reduce((a, b) => a + b, 0),
            anchors: [...map]
              .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
              .map(([anchor, count]) => ({ anchor, count })),
          })
      }
    files.sort((a, b) => (a.file < b.file ? -1 : a.file > b.file ? 1 : 0))
    const v1 = {
      version: 1,
      total: files.reduce((s, f) => s + f.count, 0),
      fileCount: files.length,
      files,
    }
    const { migration } = await import('../../../scripts/lib/raw-number-state.mjs')
    const m = migration(v1, u)
    assert.equal(
      m.legacy.filter((v) => v.file === 'src/lib/owner.js' && v.classification === 'comment')
        .length,
      2,
      'W16 comment callee token ledger'
    )
    assert.equal(
      m.ast.filter((v) => v.file === 'src/lib/owner.js').length,
      1,
      'W16 newly-visible outer call'
    )
    assert.throws(() => migration({ ...v1, total: v1.total + 1 }, u), /LEGACY_BASE_MISMATCH/)
    void source
    results.push({ id: 'W16 legacy dual ledger', status: 'PASS' })
  } finally {
    legacy.close()
  }
  const a = fixture(one),
    b = fixture(one)
  try {
    assert.equal(a.B0, b.B0, 'W19 fixed identical histories')
    assert.equal(
      cli(a.root, a.base).stdout,
      cli(b.root, b.base).stdout,
      'W19 deterministic reports in two roots'
    )
    assert.equal(cli(a.root, a.base, ['--update']).status, 0)
    assert.equal(cli(b.root, b.base, ['--update']).status, 0)
    assert.equal(
      readFileSync(path.join(a.root, 'config/raw-number-ratchet-baseline.json'), 'utf8'),
      readFileSync(path.join(b.root, 'config/raw-number-ratchet-baseline.json'), 'utf8'),
      'W19 baseline bytes'
    )
    results.push({ id: 'W19 two clean roots bytes', status: 'PASS' })
  } finally {
    a.close()
    b.close()
  }
  const degraded = fixture(one)
  try {
    write(degraded.root, 'src/lib/owner.js', one + '; export const broken =')
    degraded.base = commit(degraded.root, 'bypassed parse error with trusted v2 coverage')
    write(degraded.root, 'src/lib/owner.js', one)
    const fixed = cli(degraded.root, degraded.base)
    assert.equal(fixed.status, 0, 'W26 syntax-only recovery is allowed')
    assert(
      fixed.report.violations.some((v) => v.code === 'BASE_PARSE_DEGRADED'),
      'W26 narrow degraded reported'
    )
    assert.equal(
      cli(degraded.root, degraded.base, ['--closure', 'C']).status,
      1,
      'W26 closure refuses degraded'
    )
    write(degraded.root, 'src/lib/owner.js', 'export function f(row){return null}')
    retire(degraded, [
      eventFor(
        degraded,
        degraded.census.units.find((u) => u.file === 'src/lib/owner.js'),
        'code-deleted'
      ),
    ])
    const removed = cli(degraded.root, degraded.base)
    assert.equal(removed.status, 1)
    assert(
      removed.report.violations.some((v) => v.code === 'C_RETIREMENT_UNVERIFIABLE'),
      'W26 C cannot retire during parse recovery'
    )
    write(degraded.root, 'config/raw-number-ratchet-baseline.json', '{bad')
    assert.equal(cli(degraded.root, degraded.base).status, 2, 'W26 schema cannot degrade')
    results.push({ id: 'W25-W26 narrow degraded/closure/schema', status: 'PASS' })
  } finally {
    degraded.close()
  }
  const ambiguous = fixture(
    'export function f(row){if(row.b)return Number(row.a);return Number(row.a)}'
  )
  try {
    write(
      ambiguous.root,
      'src/lib/owner.js',
      IMPORT + 'export function f(row){if(row.b)return T(row.a);return T(row.a)}'
    )
    const u = universe(reader(ambiguous.root)),
      u0 = universe(reader(ambiguous.root, ambiguous.B0))
    const m = mappings(ambiguous.census, u0, u, resolver(u0, reader(ambiguous.root, ambiguous.B0)))
    assert(
      m.some((v) => v.state === 'AMBIGUOUS_LINEAGE'),
      'W31 two indistinguishable candidate statements never pick first'
    )
    results.push({ id: 'W31 ambiguous statement bijection', status: 'PASS' })
  } finally {
    ambiguous.close()
  }
  const render = fixture(one)
  try {
    write(render.root, 'src/lib/owner.js', IMPORT + 'export function f(row){return T(row.a)}')
    write(
      render.root,
      'src/lib/view.js',
      "import React from 'react';import {f} from './owner.js';export function View({row}){const value=f(row);return React.createElement('span',null,value===null?'—':String(value))}"
    )
    write(
      render.root,
      'tests/observe.mjs',
      "import React from 'react';import {renderToStaticMarkup} from 'react-dom/server';import {View} from '../src/lib/view.js';export function observe(input){return {value:renderToStaticMarkup(React.createElement(View,{row:input})),operand:input.a}}"
    )
    for (const n of ['react', 'react-dom', 'scheduler'])
      cpSync(path.join(TOOL_ROOT, 'node_modules', n), path.join(render.root, 'node_modules', n), {
        recursive: true,
        dereference: true,
      })
    const read = reader(render.root),
      u = universe(read),
      u0 = universe(reader(render.root, render.B0)),
      r = resolver(u, read),
      unit = render.census.units.find((u) => u.file === 'src/lib/owner.js'),
      mp = mappings(render.census, u0, u, resolver(u0, reader(render.root, render.B0))).find(
        (m) => m.censusId === unit.censusId
      ),
      p = u.scans.get(unit.file).parsed
    const mutant = materializeMutant(
      unit,
      mp,
      targetsInHolder(p, mp.holder, r, 'migrated-nullable', unit, [])[0],
      p
    )
    const cases = [null, '', ' ', false, 0, '0', 7, '7', true, 'invalid', undefined].map(
      (v, i) => ({
        caseId: `boundary-${i}`,
        class: i < 4 ? 'NULL_ZERO' : 'REGRESSION',
        input: v === undefined ? {} : { a: v },
        operand: v,
        expected: `<span>${typeof v === 'number' || (typeof v === 'string' && v.trim() !== '' && !Number.isNaN(+v)) ? +v : '—'}</span>`,
        assertion: 'rendered missing versus true zero',
      })
    )
    renameSync(
      path.join(render.root, 'node_modules'),
      path.join(render.root, 'frozen-dependencies')
    )
    symlinkSync('frozen-dependencies', path.join(render.root, 'node_modules'), 'dir')
    write(
      render.root,
      'tests/outside-bundle.txt',
      'public fixture outside the approved dependency bundle'
    )
    symlinkSync('../tests/outside-bundle.txt', path.join(render.root, 'node_modules/outside-link'))
    assert.throws(
      () =>
        runConsumerWitness({
          read,
          universe: u,
          unit,
          mutant,
          manifest: { module: 'tests/observe.mjs', dependencyBundle: 'node_modules', cases },
        }),
      (e) => e.code === 'WITNESS_DEPENDENCY_BOUNDARY',
      'W22 dependency link cannot escape the frozen bundle'
    )
    rmSync(path.join(render.root, 'node_modules/outside-link'))
    const receipt = runConsumerWitness({
      read,
      universe: u,
      unit,
      mutant,
      manifest: { module: 'tests/observe.mjs', dependencyBundle: 'node_modules', cases },
    })
    assert.equal(receipt.status, 'M3_KILLED', 'W22 actual React render consumer')
    assert.equal(receipt.killed.length, 4, 'W22 four NULL_ZERO boundary witnesses')
    results.push({ id: 'W22 React render/NULL_ZERO/regression', status: 'PASS', receipt })
  } finally {
    render.close()
  }
  // External SIGKILL around the real atomic rename, then process-identity based orphan recovery.
  for (const point of ['BEFORE', 'AFTER']) {
    const root = mkdtempSync(path.join(tmpdir(), 'ratchet-atomic-'))
    try {
      write(root, 'config/baseline.json', json({ old: true }))
      const module = path.join(TOOL_ROOT, 'scripts/lib/raw-number-atomic.mjs')
      const program = `import fs from 'node:fs';import {syncBuiltinESMExports} from 'node:module';const rename=fs.renameSync;fs.renameSync=(...a)=>{process.stdout.write('BEFORE\\n');process.kill(process.pid,'SIGSTOP');rename(...a);process.stdout.write('AFTER\\n');process.kill(process.pid,'SIGSTOP')};syncBuiltinESMExports();const {atomicWrite}=await import(${JSON.stringify(module)});atomicWrite(${JSON.stringify(root)},'config/baseline.json',{new:true})`
      const child = spawn(process.execPath, ['--input-type=module', '-e', program], {
        stdio: ['ignore', 'pipe', 'pipe'],
      })
      let output = '',
        handled = false,
        errors = ''
      child.stderr.on('data', (d) => {
        errors += d
      })
      child.stdout.on('data', async (d) => {
        output += d
        if (point === 'AFTER' && output.includes('BEFORE') && !handled) {
          handled = true
          for (let i = 0; i < 400; i++) {
            if (/State:\s+T/.test(readFileSync(`/proc/${child.pid}/status`, 'utf8'))) break
            await new Promise((r) => setTimeout(r, 5))
          }
          child.kill('SIGCONT')
        }
        if (output.includes(point)) child.kill('SIGKILL')
      })
      const timeout = setTimeout(() => child.kill('SIGKILL'), 10000)
      const [exit, signal] = await once(child, 'exit')
      clearTimeout(timeout)
      assert.equal(signal, 'SIGKILL', `W18 ${point}: ${errors}`)
      assert(output.includes(point), `W18 reached ${point}`)
      assert.deepEqual(
        JSON.parse(readFileSync(path.join(root, 'config/baseline.json'), 'utf8')),
        point === 'BEFORE' ? { old: true } : { new: true },
        'W18 only whole old/new baseline'
      )
      const { atomicWrite } = await import('../../../scripts/lib/raw-number-atomic.mjs')
      atomicWrite(root, 'config/baseline.json', { recovered: true })
      assert.deepEqual(
        JSON.parse(readFileSync(path.join(root, 'config/baseline.json'), 'utf8')),
        { recovered: true },
        'W18 orphan recovery'
      )
      results.push({ id: `W18 SIGKILL ${point} rename/orphan`, status: 'PASS' })
      void exit
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  }
  return results
}
export function reviewOverrideSuite() {
  const f = fixture('export function f(row){return [Number(row.a)||0]}')
  try {
    write(
      f.root,
      'src/lib/owner.js',
      'export function f(row){const extra=row.a*2;return [Number(row.a)||0,extra]}'
    )
    write(
      f.root,
      'config/raw-number-ratchet-baseline.json',
      json(inventory(universe(reader(f.root)).scans.values()))
    )
    f.base = commit(f.root, 'unrelated extra coercion after B0')
    write(
      f.root,
      'src/lib/owner.js',
      IMPORT + 'export function f(row){const extra=row.a*2;return [T(row.a),extra]}'
    )
    write(
      f.root,
      'tests/observe.mjs',
      "import {f} from '../src/lib/owner.js';export function observe(input){return {value:f(input),operand:input.a}}"
    )
    write(
      f.root,
      'reviews/review.md',
      'Fixture-only independent per-position L10 review; not product approval'
    )
    const read = reader(f.root),
      u = universe(read),
      u0 = universe(reader(f.root, f.B0)),
      unit = f.census.units.find((u) => u.file === 'src/lib/owner.js'),
      p = u.scans.get(unit.file).parsed,
      r = resolver(u, read),
      mapping = mappings(f.census, u0, u, resolver(u0, reader(f.root, f.B0))).find(
        (m) => m.censusId === unit.censusId
      ),
      target = p.nodes.find((n) => r.helper(p, n))
    const w = runConsumerWitness({
      read,
      universe: u,
      unit,
      mutant: materializeMutant(unit, mapping, target, p),
      manifest: {
        module: 'tests/observe.mjs',
        cases: [
          {
            caseId: 'null',
            class: 'NULL_ZERO',
            input: { a: null },
            operand: null,
            expected: [null, 0],
            assertion: 'original slot now preserves missing; unrelated extra retained',
          },
        ],
      },
    })
    assert.equal(w.status, 'M3_KILLED', 'L10 actual consumer')
    write(f.root, 'reviews/witness.json', json(w))
    const e = eventFor(f, unit),
      ledgers = {
        origin: kLedger(u0, resolver(u0, reader(f.root, f.B0))),
        base: kLedger(
          universe(reader(f.root, f.base)),
          resolver(universe(reader(f.root, f.base)), reader(f.root, f.base))
        ),
        head: kLedger(u, r),
      }
    const actual = conservation({
      unit,
      retired: [],
      claims: [
        {
          censusId: unit.censusId,
          originFile: unit.file,
          originOwner: unit.owner,
          operand: unit.operand,
          mapped: false,
          kind: e.kind,
        },
      ],
      ...ledgers,
      mapped: false,
      kind: e.kind,
    })
    const finding = actual.findings.find((v) => v.equation === 'B0_CUMULATIVE')
    assert(finding, 'L10 conservative finding exists before review')
    e.subjectManifest.files = [
      'src/lib/owner.js',
      'src/lib/numericUtils.js',
      'tests/observe.mjs',
    ].map((file) => ({ file, hash: hash(readFileSync(path.join(f.root, file), 'utf8')) }))
    e.targetRefs = [{ file: unit.file, span: target.range }]
    e.contractRefs = ['reviews/review.md']
    e.witnessRefs = ['reviews/witness.json']
    e.reviewRefs = ['reviews/review.md']
    bindSubject(f, e)
    e.cross_model_review = {
      reviewerModel: 'Claude fixture',
      implementerModel: 'Codex fixture',
      verdict: 'ACCEPT',
      evidenceRef: 'reviews/review.md',
      subjectManifestHash: hash(e.subjectManifest),
    }
    e.override = [
      {
        code: finding.code,
        findingHash: hash(finding),
        positions: actual.originHead.map((v) => ({
          file: v.file,
          owner: v.owner,
          span: v.span,
          roles: v.roles,
        })),
        rationale:
          'extra was independently added; actual original consumer now reads exclusive T and null remains null',
      },
    ]
    retire(f, [e])
    const out = cli(f.root, f.base)
    assert.equal(out.status, 0, `L10 exact review accepted: ${out.stdout}`)
    assert.equal(out.report.status, 'REVIEW_ACCEPTED')
    assert(
      out.report.violations.some(
        (v) => v.code === 'C_RETIREMENT_TRANSFERRED' && v.status === 'REVIEW_ACCEPTED'
      ),
      'L10 preserves original finding'
    )
    e.override[0].findingHash = hash('wrong finding')
    write(f.root, 'config/raw-number-ratchet-dispositions.json', json(f.dispositions))
    assert.equal(cli(f.root, f.base).status, 1, 'ME wrong finding hash cannot override')
    e.override[0].findingHash = hash(finding)
    const positions = e.override[0].positions
    e.override[0].positions = positions.map((p) => ({ ...p, span: [0, 1] }))
    write(f.root, 'config/raw-number-ratchet-dispositions.json', json(f.dispositions))
    assert.equal(cli(f.root, f.base).status, 1, 'F14 wrong exact positions cannot override')
    e.override[0].positions = positions
    write(f.root, 'config/raw-number-ratchet-dispositions.json', json(f.dispositions))
    assert.equal(cli(f.root, f.base).status, 0, 'F14 restored exact override healthy')
    return {
      id: 'L10 per-position REVIEW_ACCEPTED',
      status: 'PASS',
      violation: out.report.violations,
      witness: w,
    }
  } finally {
    f.close()
  }
}
export function materializationSuite() {
  const f = fixture(
    'let calls=0;function source(){return {a:calls++===0?null:9}}export function f(row){return [Number(source().a),Number(source().a)]}'
  )
  try {
    write(
      f.root,
      'src/lib/owner.js',
      IMPORT +
        'let calls=0;function source(){return {a:calls++===0?null:9}}export function f(row){const n=T(source().a);return [n,n]}'
    )
    const read = reader(f.root),
      u = universe(read),
      u0 = universe(reader(f.root, f.B0)),
      p = u.scans.get('src/lib/owner.js').parsed,
      r = resolver(u, read),
      mp = mappings(f.census, u0, u, resolver(u0, reader(f.root, f.B0)))
    for (const unit of f.census.units.filter((u) => u.file === 'src/lib/owner.js')) {
      const mapping = mp.find((m) => m.censusId === unit.censusId),
        target = targetsInHolder(p, mapping.holder, r, 'migrated-nullable', unit, [])[0]
      assert.equal(
        materializeMutant(unit, mapping, target, p).status,
        'MUTANT_UNMATERIALIZABLE',
        'W33 shared effectful operand cannot be re-evaluated as the original input'
      )
    }
    return { id: 'W33 fixed original input/effectful shared target', status: 'PASS' }
  } finally {
    f.close()
  }
}
export function approvalSuite() {
  const f = fixture(one)
  try {
    write(f.root, 'src/lib/owner.js', IMPORT + 'export function f(row){return T(row.a)}')
    write(
      f.root,
      'tests/observe.mjs',
      "import {f} from '../src/lib/owner.js';export function observe(input){return {value:f(input),operand:input.a}}"
    )
    write(
      f.root,
      'reviews/accept.md',
      'Fixture review only; never a production cross-model signoff'
    )
    write(
      f.root,
      'reviews/contract.md',
      'null/empty/whitespace/false are missing; valid zero is zero'
    )
    const read = reader(f.root),
      u = universe(read),
      u0 = universe(reader(f.root, f.B0)),
      r = resolver(u, read),
      unit = f.census.units.find((u) => u.file === 'src/lib/owner.js'),
      mapping = mappings(f.census, u0, u, resolver(u0, reader(f.root, f.B0))).find(
        (m) => m.censusId === unit.censusId
      ),
      parsed = u.scans.get(unit.file).parsed
    const target = targetsInHolder(parsed, mapping.holder, r, 'migrated-nullable', unit, [])[0],
      mutant = materializeMutant(unit, mapping, target, parsed)
    const witness = runConsumerWitness({
      read,
      universe: u,
      unit,
      mutant,
      manifest: {
        module: 'tests/observe.mjs',
        cases: [
          {
            caseId: 'null',
            class: 'NULL_ZERO',
            input: { a: null },
            operand: null,
            expected: null,
            assertion: 'consumer preserves missing',
          },
        ],
      },
    })
    assert.equal(witness.status, 'M3_KILLED')
    write(f.root, 'reviews/witness.json', json(witness))
    const event = eventFor(f, unit)
    event.subjectManifest.files = [
      'src/lib/owner.js',
      'src/lib/numericUtils.js',
      'tests/observe.mjs',
      'scripts/lib/raw-number-retirement.mjs',
      'scripts/lib/raw-number-witness.mjs',
    ].map((file) => ({ file, hash: hash(readFileSync(path.join(f.root, file), 'utf8')) }))
    event.contractRefs = ['reviews/contract.md']
    event.witnessRefs = ['reviews/witness.json']
    event.reviewRefs = ['reviews/accept.md']
    bindSubject(f, event)
    event.cross_model_review = {
      reviewerModel: 'Claude fixture',
      implementerModel: 'Codex fixture',
      verdict: 'ACCEPT',
      subjectManifestHash: hash(event.subjectManifest),
      evidenceRef: 'reviews/accept.md',
    }
    retire(f, [event])
    assert.equal(cli(f.root, f.base).status, 0, 'W17 reviewed exact typed retirement accepted')
    assert.equal(
      cli(f.root, f.base, ['--closure', 'C']).status,
      0,
      'W17 all fixture units valid closure'
    )
    f.base = commit(f.root, 'approved fixture retirement')
    write(f.root, 'src/watch.js', 'export const unrelated=1')
    assert.equal(cli(f.root, f.base).status, 0, 'N1 unrelated source does not invalidate approval')
    write(
      f.root,
      'src/lib/numericUtils.js',
      readFileSync(path.join(f.root, 'src/lib/numericUtils.js'), 'utf8') +
        '\n// changed helper evidence\n'
    )
    assert.equal(
      cli(f.root, f.base, ['--update']).status,
      0,
      'N1 stale evidence permits baseline refresh'
    )
    let out = cli(f.root, f.base)
    assert.equal(out.status, 0, 'N1 only old evidence stale ordinary can pass')
    assert(
      out.report.violations.some(
        (v) => v.code === 'STALE_EVIDENCE' && v.status === 'STALE_EVIDENCE'
      ),
      'N1 historical stale reported'
    )
    assert.equal(cli(f.root, f.base, ['--closure', 'C']).status, 1, 'N1 stale closure red')
    write(f.root, 'src/lib/new.js', 'export function added(row){return Number(row.b)}')
    out = cli(f.root, f.base)
    assert.equal(out.status, 1, 'N1 stale cannot swallow new debt')
    assert(out.report.violations.some((v) => v.code === 'NEW_SITE'))
    return { id: 'W17/W32/N1 typed approval/freshness/closure/priority', status: 'PASS' }
  } finally {
    f.close()
  }
}
import { requireLinux } from '../../../scripts/lib/raw-number-atomic.mjs'
import { fix3Suite } from './fix3.mjs'
import { fix4Suite } from './fix4.mjs'
import { fix2Suite } from './fix2.mjs'
import { fix1Suite } from './fix1.mjs'
import { scopedSuite } from './scoped.mjs'
export async function runSuite(which = 'all') {
  requireLinux()
  const results = []
  if (which === 'all' || which.startsWith('scoped')) {
    const rows = scopedSuite(which.split(':')[1] || null)
    if (which !== 'all') return rows
    results.push(...rows)
  }
  if (which === 'all' || which.startsWith('fix4')) {
    const rows = fix4Suite(which.split(':')[1] || null)
    if (which !== 'all') return rows
    results.push(...rows)
  }
  if (which === 'all' || which.startsWith('fix3')) {
    const rows = fix3Suite(which.split(':')[1] || null)
    if (which !== 'all') return rows
    results.push(...rows)
  }
  if (which === 'all' || which.startsWith('fix2')) {
    const rows = fix2Suite(which.split(':')[1] || null)
    if (which !== 'all') return rows
    results.push(...rows)
  }
  if (['all', 'fix1'].includes(which)) {
    const rows = fix1Suite()
    if (which === 'fix1') return rows
    results.push(...rows)
  }
  if (['all', 'materialization'].includes(which)) results.push(materializationSuite())
  if (['all', 'override'].includes(which)) results.push(reviewOverrideSuite())
  if (['all', 'approval'].includes(which)) results.push(approvalSuite())
  if (['all', 'extended'].includes(which)) results.push(...(await extendedSuite()))
  if (['all', 'wiring'].includes(which)) results.push(wiringSuite())
  if (['all', 'scanner'].includes(which)) results.push(scannerSuite())
  if (['all', 'witness'].includes(which)) results.push(witnessSuite())
  if (['all', 'cli'].includes(which)) results.push(cliSuite())
  if (which === 'all' || which === 'retirement') results.push(...retirementSuite())
  else if (cases.some((c) => c.id === which)) results.push(...retirementSuite(which))
  if (which === 'all') assert.equal(results.length, 128, 'R4-F3 all fixture row count')
  return results
}
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    const rows = await runSuite(process.argv[2] || 'all')
    process.stdout.write(json(rows))
  } catch (error) {
    console.error(error)
    process.exitCode = 1
  }
}
