// @ts-check
// Claude R3 adversarial scenarios promoted to asserted external CLI regressions.
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { fixture, cli, write, commit, eventFor, retire } from './support.mjs'
import { context, sign, approve } from './fix1.mjs'
import { IMPORT, one } from './cases.mjs'
import {
  reader,
  universe,
  BASELINE,
  DISPOSITIONS,
} from '../../../scripts/lib/raw-number-source.mjs'
import { json, inventory } from '../../../scripts/lib/raw-number-inventory.mjs'
import { materializeMutant, targetsInHolder } from '../../../scripts/lib/raw-number-retirement.mjs'
import { runConsumerWitness } from '../../../scripts/lib/raw-number-witness.mjs'

export function fix4Suite(only = null) {
  const rows = []
  const save = (f) => {
    write(f.root, DISPOSITIONS, json(f.dispositions))
    write(f.root, BASELINE, json(inventory(universe(reader(f.root)).scans.values())))
  }
  const machine = (out) =>
    (out.report?.violations || [])
      .filter((v) => v.code !== 'BASE_DRIFT')
      .map((v) => `${v.code}${v.status ? '/' + v.status : ''}${v.severity ? '/' + v.severity : ''}`)
  function both(f) {
    const ord = cli(f.root, f.base),
      ci = cli(f.root, f.base, ['--report'], { CI: 'true' })
    return {
      ordinaryExit: ord.status,
      ordinary: machine(ord),
      ciExit: ci.status,
      ci: machine(ci),
      stderrTail: (ord.stderr || '').trim().split('\n').slice(-2).join(' | ').slice(0, 300),
    }
  }
  const T_NULL = "if (typeof value !== 'number' && typeof value !== 'string') return null"
  const T_ZERO = "if (typeof value !== 'number' && typeof value !== 'string') return 0"
  const GAMED =
    "import {f} from '../src/lib/owner.js';export function observe(input){const v=f(input);return {value:String(f).includes('Number(')?v:null,operand:input.a}}"
  function regressT(f, extraImport = '') {
    const helper = readFileSync(path.join(f.root, 'src/lib/numericUtils.js'), 'utf8')
    if (!helper.includes(T_NULL)) throw new Error('numericUtils anchor missing')
    write(f.root, 'src/lib/numericUtils.js', extraImport + helper.replace(T_NULL, T_ZERO))
  }
  function approvedBase(opts, extra = {}) {
    const f = fixture(one, extra)
    const { e, receipt } = approve(f, opts)
    retire(f, [e])
    const a = cli(f.root, f.base)
    f.base = commit(f.root, 'PR-A approved retirement')
    return { f, e, approvedExit: a.status, approvalWitness: receipt.status }
  }
  function evidence(f, cases, cwd = null) {
    const c = context(f),
      p = c.u.scans.get(c.unit.file).parsed
    const target =
      (c.mapping.state === 'mapped'
        ? targetsInHolder(p, c.mapping.holder, c.r, 'migrated-nullable', c.unit, [])[0]
        : null) || p.nodes.find((n) => c.r.helper(p, n))
    const mutant = materializeMutant(c.unit, c.mapping, target, p)
    const prev = process.cwd()
    if (cwd) process.chdir(cwd)
    let receipt
    try {
      receipt = runConsumerWitness({
        read: c.read,
        universe: c.u,
        unit: c.unit,
        mutant,
        manifest: { module: 'tests/observe.mjs', cases },
      })
    } finally {
      process.chdir(prev)
    }
    const e = eventFor(f, c.unit)
    e.targetRefs = [{ file: p.file, span: target.range }]
    write(f.root, 'reviews/witness.json', json(receipt))
    e.witnessRefs = ['reviews/witness.json']
    sign(f, e)
    return { e, receipt, mutant }
  }
  const NULLCASE = (expected, input = { a: null }) => [
    {
      caseId: 'null',
      class: 'NULL_ZERO',
      input,
      operand: null,
      expected,
      assertion: 'hand written',
    },
  ]

  function scenario(id, fn) {
    if (only && !id.includes(only)) return
    const row = fn()
    const label = id.split('-')[0]
    if (label === 'Z2k') {
      assert.equal(
        row.attributable,
        false,
        'R4-F2 CallExpression composite const is not attributable'
      )
      assert.equal(row.witness, 'UNOBSERVABLE_ON_NULL', 'R4-F2 composite must not count as M3 kill')
      assert.deepEqual(row.killed, [], 'R4-F2 composite records no kill')
    } else {
      assert.equal(row.approvalWitness || 'M3_KILLED', 'M3_KILLED')
      assert.equal(row.approvedExit, 0, 'R4 healthy approval must pass')
    }
    const expected = label === 'Z1i' ? 0 : 1
    assert.equal(row.ordinaryExit, expected, `R4-${label} ordinary frozen evidence`)
    assert.equal(row.ciExit, expected, `R4-${label} CI frozen evidence`)
    if (label === 'Z1i') {
      assert(
        row.ordinary.some((v) => v.startsWith('STALE_EVIDENCE/')),
        'R4-Z1i pure drift warning'
      )
    }
    rows.push({ id, status: 'PASS', ...row })
  }
  scenario(
    'Z1d-F1-preplanted: product already imports the witness AT APPROVAL, PR-B games it',
    () => {
      const { f, approvedExit, approvalWitness } = approvedBase({
        body: "import '../../tests/observe.mjs';\nexport function f(row){return T(row.a)}",
      })
      try {
        regressT(f)
        write(f.root, 'tests/observe.mjs', GAMED)
        save(f)
        return { approvalWitness, approvedExit, ...both(f) }
      } finally {
        f.close()
      }
    }
  )
  scenario('Z1i-F1-control: Z1g edges, T NOT regressed, witness unchanged (pure drift)', () => {
    const { f, approvedExit } = approvedBase(undefined, {
      'src/lib/bridge.js': 'export const b=1\n',
    })
    try {
      write(f.root, 'src/lib/bridge.js', "import '../../tests/observe.mjs';\nexport const b=1\n")
      write(
        f.root,
        'src/lib/owner.js',
        IMPORT + "import './bridge.js';\nexport function f(row){return T(row.a)}"
      )
      save(f)
      return { approvedExit, ...both(f) }
    } finally {
      f.close()
    }
  })
  scenario('Z1j-F1-shared-product-helper dropped from head product', () => {
    const f = fixture(one, { 'src/lib/fmt.js': 'export const fmt=(f,v)=>v\n' })
    try {
      write(
        f.root,
        'src/lib/owner.js',
        IMPORT +
          "import {fmt} from './fmt.js';\nexport const g=fmt;\nexport function f(row){return T(row.a)}"
      )
      write(
        f.root,
        'tests/observe.mjs',
        "import {f} from '../src/lib/owner.js';import {fmt} from '../src/lib/fmt.js';export function observe(input){return {value:fmt(f,f(input)),operand:input.a}}"
      )
      const { e, receipt } = evidence(f, NULLCASE(null))
      retire(f, [e])
      const approvedExit = cli(f.root, f.base).status
      f.base = commit(f.root, 'PR-A approved; witness oracle uses product helper fmt.js')
      regressT(f)
      write(
        f.root,
        'src/lib/owner.js',
        IMPORT + 'export const g=1;\nexport function f(row){return T(row.a)}'
      )
      write(
        f.root,
        'src/lib/fmt.js',
        "export const fmt=(f,v)=>f===null?v:(String(f).includes('Number(')?v:null)\n"
      )
      save(f)
      return { approvalWitness: receipt.status, approvedExit, ...both(f) }
    } finally {
      f.close()
    }
  })
  scenario('Z2k-F2-CallExpression composite const JSON stringify', () => {
    const f = fixture('export function f(row){return String(Number(row.a))}')
    try {
      write(
        f.root,
        'src/lib/owner.js',
        IMPORT +
          'export function f(row){const t=JSON.stringify({v:T(row.a)??0,k:row.k});return String(t)}'
      )
      write(
        f.root,
        'tests/observe.mjs',
        "import {f} from '../src/lib/owner.js';export function observe(input){return {value:f(input),operand:input.a}}"
      )
      const { e, receipt, mutant } = evidence(f, NULLCASE('{"v":0,"k":"x"}', { a: null, k: 'x' }))
      retire(f, [e])
      return {
        attributable: mutant.attributable,
        witness: receipt.status,
        killed: receipt.killed || [],
        ...both(f),
      }
    } finally {
      f.close()
    }
  })
  if (!only) assert.equal(rows.length, 4, 'R4 fixture row count')
  else assert.equal(rows.length, 1, 'R4 targeted fixture must select exactly one row')
  return rows
}
