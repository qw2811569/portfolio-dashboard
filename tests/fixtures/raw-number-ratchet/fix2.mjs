// @ts-check
// R2 external CLI regressions; N1 rows deliberately document machine acceptance, not safety.
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { fixture, cli, write, commit, eventFor, retire, TOOL_ROOT } from './support.mjs'
import { context, sign, approve } from './fix1.mjs'
import { IMPORT, one } from './cases.mjs'
import {
  reader,
  universe,
  BASELINE,
  DISPOSITIONS,
} from '../../../scripts/lib/raw-number-source.mjs'
import { hash, json, inventory } from '../../../scripts/lib/raw-number-inventory.mjs'
import {
  materializeMutant,
  mappings,
  resolver,
} from '../../../scripts/lib/raw-number-retirement.mjs'
import { runConsumerWitness } from '../../../scripts/lib/raw-number-witness.mjs'
import { independentModels } from '../../../scripts/lib/raw-number-state.mjs'
const codes = (out) => out.report?.violations.map((v) => v.code) || []
const save = (f) => {
  write(f.root, DISPOSITIONS, json(f.dispositions))
  write(f.root, BASELINE, json(inventory(universe(reader(f.root)).scans.values())))
}
const cases = (expected) => [
  {
    caseId: 'null',
    class: 'NULL_ZERO',
    input: { a: null, k: 'x' },
    operand: null,
    expected,
    assertion: 'hand written consumer output',
  },
]
function evidence(f, expected) {
  const c = context(f),
    p = c.u.scans.get(c.unit.file).parsed
  const target = p.nodes.find((n) => c.r.helper(p, n))
  const mutant = materializeMutant(c.unit, c.mapping, target, p)
  const receipt = runConsumerWitness({
    read: c.read,
    universe: c.u,
    unit: c.unit,
    mutant,
    manifest: { module: 'tests/observe.mjs', cases: cases(expected) },
  })
  const e = eventFor(f, c.unit)
  e.targetRefs = [{ file: p.file, span: target.range }]
  write(f.root, 'reviews/witness.json', json(receipt))
  e.witnessRefs = ['reviews/witness.json']
  sign(f, e)
  return { e, receipt }
}
const observe =
  "import {f} from '../src/lib/owner.js';export function observe(input){return {value:f(input),operand:input.a}}"
const shapes = {
  'A1-compound-logical (W helper)': {
    files: { 'src/utils/conv.js': 'export const conv=(v)=>Number(v ?? 0)' },
    head: "import {conv} from '../utils/conv.js';",
    call: 'conv(row.a)',
  },
  'A2-compound-or-unary (G helper, no Number debt)': {
    files: { 'src/lib/conv2.js': 'export const conv=(v)=>+(v||0)' },
    head: "import {conv} from './conv2.js';",
    call: 'conv(row.a)',
  },
  'A3-aggregate-object-arg': {
    files: { 'src/utils/conv.js': 'export const conv=({a})=>Number(a)' },
    head: "import {conv} from '../utils/conv.js';",
    call: 'conv({a:row.a})',
  },
  'A4-aggregate-array-arg': {
    files: { 'src/utils/conv.js': 'export const conv=([a])=>+a' },
    head: "import {conv} from '../utils/conv.js';",
    call: 'conv([row.a])',
  },
  'A5-let-alias-in-wrapper': {
    files: { 'src/utils/conv.js': 'export function conv(v){let x=v;return +x}' },
    head: "import {conv} from '../utils/conv.js';",
    call: 'conv(row.a)',
  },
  'A6-function-declaration-reassigned': {
    files: { 'src/utils/conv.js': 'export function conv(v){return v}\nconv=(v)=>+v' },
    head: "import {conv} from '../utils/conv.js';",
    call: 'conv(row.a)',
  },
  'A7-default-function-reassigned': {
    files: { 'src/utils/conv.js': 'export default function conv(v){return v}\nconv=(v)=>+v' },
    head: "import conv from '../utils/conv.js';",
    call: 'conv(row.a)',
  },
  'A8-cjs-double-assignment': {
    files: {
      'src/utils/conv.cjs':
        'exports.conv=function(v){return v};exports.conv=function(v){return +v}',
    },
    head: "import {conv} from '../utils/conv.cjs';",
    call: 'conv(row.a)',
  },
  'A9-arguments-object': {
    files: { 'src/utils/conv.js': 'export function conv(){return +arguments[0]}' },
    head: "import {conv} from '../utils/conv.js';",
    call: 'conv(row.a)',
  },
  'A10-rest-param': {
    files: { 'src/utils/conv.js': 'export const conv=(...a)=>+a[0]' },
    head: "import {conv} from '../utils/conv.js';",
    call: 'conv(row.a)',
  },
  'A11-unresolved-callee-object-inside-wrapper': {
    files: { 'src/utils/conv.js': 'export const conv=(v)=>[v].map(Number)[0]' },
    head: "import {conv} from '../utils/conv.js';",
    call: 'conv(row.a)',
  },
}
export function fix2Suite(only = null) {
  const rows = []
  const run = (id, fn) => {
    if (!only || id.includes(only)) {
      fn()
      rows.push({ id, status: 'PASS' })
    }
  }
  run('FIX2 N2 frozen historical witness bytes', () => {
    const f = fixture(one)
    try {
      const { e } = approve(f)
      retire(f, [e])
      assert.equal(cli(f.root, f.base).status, 0)
      f.base = commit(f.root, 'approved retirement')
      const helper = readFileSync(path.join(f.root, 'src/lib/numericUtils.js'), 'utf8')
      write(
        f.root,
        'src/lib/numericUtils.js',
        helper.replace(
          "if (typeof value !== 'number' && typeof value !== 'string') return null",
          "if (typeof value !== 'number' && typeof value !== 'string') return 0"
        )
      )
      write(
        f.root,
        'tests/observe.mjs',
        "import {f} from '../src/lib/owner.js';export function observe(input){const v=f(input);return {value:String(f).includes('Number(')?v:null,operand:input.a}}"
      )
      save(f)
      const out = cli(f.root, f.base)
      assert.equal(out.status, 1, 'N2 changed witness cannot certify historical regression')
      assert(
        codes(out).includes('UNOBSERVABLE_ON_NULL'),
        'N2 honest base witness fails head product'
      )
      assert(codes(out).includes('STALE_EVIDENCE'), 'N2 head witness drift remains stale')
    } finally {
      f.close()
    }
  })
  run('FIX2 N3 whole holder cannot claim sibling difference as kill', () => {
    for (const body of [
      "export function f(row){return String((T(row.a)??0)+(row.k??''))}",
      "export function f(row){const n=T(row.a);return String((n??0)+(row.k??''))}",
    ]) {
      const f = fixture('export function f(row){return String(Number(row.a))}')
      try {
        write(f.root, 'src/lib/owner.js', IMPORT + body)
        write(f.root, 'tests/observe.mjs', observe)
        const { e, receipt } = evidence(f, '0x')
        retire(f, [e])
        assert.equal(receipt.status, 'UNOBSERVABLE_ON_NULL', 'N3 composite holder never M3 kill')
        for (const env of [{}, { CI: 'true' }]) {
          const out = cli(f.root, f.base, ['--report'], env)
          assert.equal(out.status, 1, 'N3 sibling-drop retirement blocked')
          assert(
            codes(out).includes(
              body.includes('const n=') ? 'M2_TARGET_REQUIRED' : 'UNOBSERVABLE_ON_NULL'
            ),
            'N3 exact unattributable finding'
          )
        }
      } finally {
        f.close()
      }
    }
  })
  run('FIX2 N4 nonliteral import rejected before witness execution', () => {
    const f = fixture(one)
    try {
      write(f.root, 'src/lib/owner.js', IMPORT + 'export function f(row){return T(row.a)}')
      write(f.root, 'src/utils/shape.js', 'export const shape=v=>v')
      write(
        f.root,
        'tests/observe.mjs',
        "import {f} from '../src/lib/owner.js';const dir='../src/utils/';const {shape}=await import(dir+'shape.js');export function observe(input){return {value:shape(f(input)),operand:input.a}}"
      )
      assert.throws(
        () => evidence(f, null),
        (e) => e.code === 'WITNESS_ERROR',
        'N4 nonliteral import must fail closed'
      )
    } finally {
      f.close()
    }
  })
  run('FIX2 N6 M04 historical regression independent of healthy new claim', () => {
    const f = fixture(one, { 'src/lib/other.js': 'export function g(row){return Number(row.b)}' })
    try {
      const { e } = approve(f)
      retire(f, [e])
      assert.equal(cli(f.root, f.base).status, 0)
      f.base = commit(f.root, 'approved historical owner')
      write(f.root, 'src/lib/owner.js', IMPORT + 'export function f(row){return +row.a}')
      write(f.root, 'src/lib/other.js', IMPORT + 'export function g(row){return T(row.b)}')
      write(
        f.root,
        'tests/observe-other.mjs',
        "import {g} from '../src/lib/other.js';export function observe(input){return {value:g({b:input.a}),operand:input.a}}"
      )
      const read = reader(f.root),
        u = universe(read),
        unit = f.census.units.find((v) => v.file === 'src/lib/other.js')
      // helper target is unmapped/mapped one operand; independent actual runner receipt.
      const u0 = universe(reader(f.root, f.B0)),
        r = resolver(u, read),
        p = u.scans.get(unit.file).parsed
      const mapping = mappings(f.census, u0, u, resolver(u0, reader(f.root, f.B0))).find(
        (v) => v.censusId === unit.censusId
      )
      const target = p.nodes.find((n) => r.helper(p, n))
      const receipt = runConsumerWitness({
        read,
        universe: u,
        unit,
        mutant: materializeMutant(unit, mapping, target, p),
        manifest: { module: 'tests/observe-other.mjs', cases: cases(null) },
      })
      assert.equal(receipt.status, 'M3_KILLED', 'M04 unrelated new claim healthy witness')
      write(f.root, 'reviews/other.json', json(receipt))
      const added = eventFor(f, unit)
      added.targetRefs = [{ file: p.file, span: target.range }]
      added.witnessRefs = ['reviews/other.json']
      sign(f, added)
      retire(f, [added])
      const out = cli(f.root, f.base)
      assert(
        !out.report.violations.some((v) => v.censusId === unit.censusId),
        'M04 unrelated claim accepted'
      )
      assert.equal(out.status, 1, 'M04 historical regression blocked with healthy unrelated claim')
      assert(
        out.report.violations.some((v) => v.censusId === e.censusId && v.status === 'BLOCKED'),
        'M04 historical finding remains BLOCKED'
      )
    } finally {
      f.close()
    }
  })
  run('FIX2 N6 M10 local historical witness rerun', () => {
    const f = fixture(one)
    try {
      const { e } = approve(f)
      retire(f, [e])
      f.base = commit(f.root, 'approved')
      const helper = readFileSync(path.join(f.root, 'src/lib/numericUtils.js'), 'utf8')
      write(
        f.root,
        'src/lib/numericUtils.js',
        helper.replace(
          "if (typeof value !== 'number' && typeof value !== 'string') return null",
          "if (typeof value !== 'number' && typeof value !== 'string') return 0"
        )
      )
      save(f)
      const out = cli(f.root, f.base)
      assert.equal(out.status, 1, 'M10 local historical regression must block')
    } finally {
      f.close()
    }
  })
  run('FIX2 N6 M11 oracle freshness', () => {
    const f = fixture(one)
    try {
      const { e } = approve(f)
      e.subjectManifest.oracleHash = hash('wrong oracle')
      sign(f, e)
      retire(f, [e])
      assert(
        codes(cli(f.root, f.base)).includes('STALE_EVIDENCE'),
        'M11 oracle drift must be stale'
      )
    } finally {
      f.close()
    }
  })
  run('FIX2 N6 M06 policy tools mandatory', () => {
    const f = fixture(one)
    try {
      const { e } = approve(f)
      e.subjectManifest.files = e.subjectManifest.files.filter(
        (v) => v.file !== 'scripts/lib/raw-number-state.mjs'
      )
      e.cross_model_review.subjectManifestHash = hash(e.subjectManifest)
      retire(f, [e])
      assert(
        codes(cli(f.root, f.base)).includes('SUBJECT_MANIFEST_INCOMPLETE'),
        'M06 tools mandatory'
      )
    } finally {
      f.close()
    }
  })
  run('FIX2 N6 M09 mixed model labels rejected', () => {
    assert.equal(
      independentModels({ reviewerModel: 'Claude GPT', implementerModel: 'GPT' }),
      false,
      'M09 mixed family cannot approve'
    )
  })
  run('FIX2 N7 unknown bare package fails closed', () => {
    const f = fixture('export function f(row){return {v:Number(row.a)}}')
    try {
      write(
        f.root,
        'src/lib/owner.js',
        IMPORT +
          "import {toNumber} from 'lodash';export function f(row){return {v2:T(row.a),v:toNumber(row.a)}}"
      )
      const e = eventFor(f, context(f).unit)
      retire(f, [e])
      assert(
        codes(cli(f.root, f.base)).includes('C_RETIREMENT_TRANSFERRED'),
        'N7 unlisted package call must enter K'
      )
    } finally {
      f.close()
    }
  })
  run('FIX2 N8 PD-35 static budget 96 with reserve 3', () => {
    const ci = readFileSync(path.join(TOOL_ROOT, '.github/workflows/ci.yml'), 'utf8')
    assert.match(
      ci,
      /BUDGET_STATIC_MIN: \$\{\{ vars\.CI_HOSTED_AVAILABLE == 'true' && '96' \|\| '96' \}\}/,
      'N8 both lanes use static budget 96 while preserving the exact opt-in'
    )
  })
  for (const [id, s] of Object.entries(shapes))
    run('FIX2 N1 known limitation machine accepts ' + id, () => {
      const f = fixture('export function f(row){return {v:Number(row.a)}}', s.files)
      try {
        write(
          f.root,
          'src/lib/owner.js',
          IMPORT + s.head + `export function f(row){return {v2:T(row.a),v:${s.call}}}`
        )
        write(f.root, 'tests/observe.mjs', observe)
        const { e, receipt } = evidence(f, { v2: null, v: 0 })
        assert.equal(receipt.status, 'M3_KILLED')
        retire(f, [e])
        for (const env of [{}, { CI: 'true' }]) {
          const out = cli(f.root, f.base, ['--report'], env)
          assert.equal(out.status, 0, 'N1 known limitation machine accepts ' + id)
          assert.equal(out.report.status, 'PASS')
          assert.deepEqual(codes(out), [])
        }
      } finally {
        f.close()
      }
    })
  return rows
}
