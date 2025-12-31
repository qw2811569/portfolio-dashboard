// @ts-check
// R1 regression oracles: every case observes CLI status and the complete relevant finding set.
import assert from 'node:assert/strict'
import { readFileSync, rmSync } from 'node:fs'
import path from 'node:path'
import { fixture, cli, write, commit, eventFor, retire, bindSubject, command } from './support.mjs'
import { IMPORT, one } from './cases.mjs'
import {
  reader,
  universe,
  CENSUS,
  DISPOSITIONS,
  BASELINE,
} from '../../../scripts/lib/raw-number-source.mjs'
import {
  hash,
  json,
  inventory,
  canonical,
  parseSource,
} from '../../../scripts/lib/raw-number-inventory.mjs'
import {
  resolver,
  mappings,
  materializeMutant,
  targetsInHolder,
  createCensus,
  pendingDispositions,
} from '../../../scripts/lib/raw-number-retirement.mjs'
import {
  runConsumerWitness,
  verifyWitnessReceipt,
} from '../../../scripts/lib/raw-number-witness.mjs'
import { independentModels, subjectFresh } from '../../../scripts/lib/raw-number-state.mjs'
import { requireLinux } from '../../../scripts/lib/raw-number-atomic.mjs'
const relevant = (out) => out.report.violations.filter((v) => v.code !== 'BASE_DRIFT')
const codes = (out) => [...new Set(relevant(out).map((v) => v.code))].sort()
const unitOf = (f) => f.census.units.find((u) => u.file === 'src/lib/owner.js')
export function context(f, unit = unitOf(f)) {
  const read = reader(f.root),
    u = universe(read),
    u0 = universe(reader(f.root, f.B0)),
    r = resolver(u, read)
  const mapping = mappings(f.census, u0, u, resolver(u0, reader(f.root, f.B0))).find(
    (m) => m.censusId === unit.censusId
  )
  return { read, u, r, mapping, unit }
}
export function sign(
  f,
  e,
  roles = { reviewerModel: 'Claude fixture', implementerModel: 'Codex fixture' }
) {
  write(f.root, 'reviews/accept.md', 'fixture review only')
  write(f.root, 'reviews/contract.md', 'null,empty,blank,false stay missing')
  e.contractRefs = ['reviews/contract.md']
  e.reviewRefs = ['reviews/accept.md']
  bindSubject(f, e)
  e.cross_model_review = {
    ...roles,
    verdict: 'ACCEPT',
    subjectManifestHash: hash(e.subjectManifest),
    evidenceRef: 'reviews/accept.md',
  }
}
export function approve(
  f,
  {
    body = 'export function f(row){return T(row.a)}',
    expected = null,
    observe = 'f(input)',
    roles,
  } = {}
) {
  write(f.root, 'src/lib/owner.js', IMPORT + body)
  write(
    f.root,
    'tests/observe.mjs',
    `import {f} from '../src/lib/owner.js';export function observe(input){return {value:${observe},operand:input.a}}`
  )
  const c = context(f),
    p = c.u.scans.get(c.unit.file).parsed
  const target = targetsInHolder(p, c.mapping.holder, c.r, 'migrated-nullable', c.unit, [])[0]
  const mutant = materializeMutant(c.unit, c.mapping, target, p)
  const receipt = runConsumerWitness({
    read: c.read,
    universe: c.u,
    unit: c.unit,
    mutant,
    manifest: {
      module: 'tests/observe.mjs',
      cases: [
        {
          caseId: 'null',
          class: 'NULL_ZERO',
          input: { a: null },
          operand: null,
          expected,
          assertion: 'missing remains missing',
        },
      ],
    },
  })
  write(f.root, 'reviews/witness.json', json(receipt))
  const e = eventFor(f, c.unit)
  e.targetRefs = [{ file: p.file, span: target.range }]
  e.witnessRefs = ['reviews/witness.json']
  sign(f, e, roles)
  return { e, receipt, mutant }
}
function save(f, e) {
  write(f.root, DISPOSITIONS, json(f.dispositions))
  write(f.root, BASELINE, json(inventory(universe(reader(f.root)).scans.values())))
}
export function fix1Suite() {
  const rows = []
  const run = (id, fn) => {
    fn()
    rows.push({ id, status: 'PASS' })
  }
  run('FIX1 F1 closed unresolved-callee incl unseen conditional/call/alias', () => {
    const shapes = [
      ["import * as U from '../utils/raw.js';const {conv}=U;", 'conv(row.a)'],
      ["import {U} from '../utils/raw.js';", 'U.conv(row.a)'],
      ["import U from '../utils/raw.js';", 'U.conv(row.a)'],
      ["import {conv} from '../utils/raw.js';", '(0,conv)(row.a)'],
      ["import {conv} from '../utils/raw.js';", 'conv.call(null,row.a)'],
      ["import * as U from '../utils/raw.js';let k='conv';", 'U[k](row.a)'],
      ["import {conv} from '../utils/raw.js';const c2=conv.bind(null);", 'c2(row.a)'],
      // Not part of Claude's enumerated seven: the closed-set rule must catch this too.
      ["import {conv} from '../utils/raw.js';", '(row.flag?conv:conv)(row.a)'],
      ["import {conv} from '../utils/raw.js';", 'Reflect.apply(conv,null,[row.a])'],
      ["import {conv} from '../utils/raw.js';", 'conv(...[row.a])'],
      ["import {conv} from '../utils/raw.js';", 'new conv(row.a)'],
      ["import {conv} from '../utils/raw.js';", 'conv`${row.a}`'],
      ["import {conv} from '../utils/raw.js';", '([row.a]).map(conv)[0]'],
    ]
    for (const [prefix, call] of shapes) {
      const f = fixture('export function f(row){return {v:Number(row.a)}}', {
        'src/utils/raw.js': 'export const conv=v=>Number(v);export const U={conv};export default U',
      })
      try {
        write(
          f.root,
          'src/lib/owner.js',
          IMPORT + prefix + `export function f(row){return {v2:T(row.a),v:${call}}}`
        )
        const c = context(f),
          e = eventFor(f, c.unit)
        const p = c.u.scans.get(c.unit.file).parsed
        e.targetRefs = p.nodes
          .filter((n) => c.r.helper(p, n))
          .map((n) => ({ file: p.file, span: n.range }))
        retire(f, [e])
        const out = cli(f.root, f.base)
        assert.equal(out.status, 1, 'F1 must block ' + call)
        assert(
          out.report.KLedger.events[0].conservation.findings.some(
            (v) => v.code === 'C_RETIREMENT_TRANSFERRED'
          ),
          'F1 unseen form must enter K ' + call
        )
      } finally {
        f.close()
      }
    }
  })
  run('FIX1 F2/F5/F6/MA/MH historical regression, CI and mandatory bindings', () => {
    for (const roles of [
      { reviewerModel: 'Claude fixture', implementerModel: 'Codex fixture' },
      { reviewerModel: 'Codex GPT fixture', implementerModel: 'Claude fixture' },
    ]) {
      const f = fixture(one)
      try {
        const { e, receipt, mutant } = approve(f, { roles })
        assert.equal(receipt.status, 'M3_KILLED')
        retire(f, [e])
        assert.deepEqual(codes(cli(f.root, f.base)), [], 'F5 both independent directions healthy')
        assert.equal(
          cli(f.root, f.base, ['--report'], { CI: 'true' }).status,
          0,
          'MA healthy CI control'
        )
        const bad = { ...receipt, mutantHash: hash('wrong') }
        assert.equal(
          verifyWitnessReceipt(bad, { ...mutant, censusId: e.censusId }),
          false,
          'MH wrong mutant hash red'
        )
        for (const file of [
          'src/lib/owner.js',
          'src/lib/numericUtils.js',
          'tests/observe.mjs',
          'reviews/contract.md',
          'reviews/witness.json',
        ]) {
          const saved = e.subjectManifest.files
          e.subjectManifest.files = saved.filter((x) => x.file !== file)
          e.cross_model_review.subjectManifestHash = hash(e.subjectManifest)
          save(f, e)
          assert(
            codes(cli(f.root, f.base)).includes('SUBJECT_MANIFEST_INCOMPLETE'),
            'F6 mandatory ' + file
          )
          e.subjectManifest.files = saved
          e.cross_model_review.subjectManifestHash = hash(e.subjectManifest)
          save(f, e)
        }
        f.base = commit(f.root, 'approved retirement')
        const helper = readFileSync(path.join(f.root, 'src/lib/numericUtils.js'), 'utf8')
        write(f.root, 'src/lib/numericUtils.js', helper + '\n// evidence drift only\n')
        save(f, e)
        const drift = cli(f.root, f.base)
        assert.equal(drift.status, 0, 'F2 pure drift ordinary warning')
        assert(
          relevant(drift).every((v) => v.severity === 'warning'),
          'F2 only evidence warnings'
        )
        write(f.root, 'src/lib/numericUtils.js', helper)
        write(f.root, 'src/lib/owner.js', IMPORT + 'export function f(row){return +row.a}')
        save(f, e)
        const reverted = cli(f.root, f.base)
        assert.equal(reverted.status, 1, 'F2 E9 unary regression blocked')
        assert(
          relevant(reverted).some((v) => v.code === 'M2_TARGET_REQUIRED' && v.status === 'BLOCKED'),
          'F2 M2 remains blocked'
        )
        // Legitimate extraction is deliberately conservative: exact review/revalidation needed.
        write(
          f.root,
          'src/lib/owner.js',
          IMPORT + 'function g(v){return T(v)} export function f(row){return g(row.a)}'
        )
        save(f, e)
        const extracted = cli(f.root, f.base)
        assert.equal(extracted.status, 1, 'F2 legal helper extraction requires review')
        assert(codes(extracted).includes('M2_TARGET_REQUIRED'))
      } finally {
        f.close()
      }
    }
    const dep = fixture(one)
    try {
      const { e } = approve(dep)
      write(dep.root, 'tests/dependency.mjs', 'export const identity=x=>x')
      write(
        dep.root,
        'tests/observe.mjs',
        "import {f} from '../src/lib/owner.js';import {identity} from './dependency.mjs';export function observe(input){return {value:identity(f(input)),operand:input.a}}"
      )
      const c = context(dep),
        p = c.u.scans.get(c.unit.file).parsed,
        target = targetsInHolder(p, c.mapping.holder, c.r, 'migrated-nullable', c.unit, [])[0]
      const receipt = runConsumerWitness({
        read: reader(dep.root),
        universe: c.u,
        unit: c.unit,
        mutant: materializeMutant(c.unit, c.mapping, target, p),
        manifest: {
          module: 'tests/observe.mjs',
          cases: [
            {
              caseId: 'null',
              class: 'NULL_ZERO',
              input: { a: null },
              operand: null,
              expected: null,
              assertion: 'transitive witness dependency',
            },
          ],
        },
      })
      assert.equal(receipt.status, 'M3_KILLED')
      write(dep.root, 'reviews/witness.json', json(receipt))
      sign(dep, e)
      retire(dep, [e])
      assert.equal(
        cli(dep.root, dep.base, ['--report'], { CI: 'true' }).status,
        0,
        'F6 dependency positive control'
      )
      e.subjectManifest.files = e.subjectManifest.files.filter(
        (f) => f.file !== 'tests/dependency.mjs'
      )
      e.cross_model_review.subjectManifestHash = hash(e.subjectManifest)
      save(dep, e)
      assert(
        codes(cli(dep.root, dep.base)).includes('SUBJECT_MANIFEST_INCOMPLETE'),
        'F6 transitive witness dependency mandatory'
      )
      sign(dep, e)
      save(dep, e)
      write(dep.root, 'tests/dependency.mjs', 'export const identity=x=>null')
      const swapped = cli(dep.root, dep.base, ['--report'], { CI: 'true' })
      assert.equal(swapped.status, 1, 'F6 swapped witness dependency blocked')
      assert(codes(swapped).includes('STALE_EVIDENCE'), 'F6 swap invalidates exact review')
    } finally {
      dep.close()
    }
    assert(
      !independentModels({ reviewerModel: 'GPT-6', implementerModel: 'Codex fixture' }),
      'F5 same-family aliases rejected'
    )
    assert(
      !independentModels({ reviewerModel: 'unknown', implementerModel: 'Claude' }),
      'F5 unknown family rejected'
    )
    const f = fixture('export function f(row){return Number(row.a)??0}')
    try {
      const { e, receipt } = approve(f, {
        body: 'export function f(row){return T(row.a)??0}',
        expected: 0,
      })
      assert.equal(receipt.status, 'UNOBSERVABLE_ON_NULL')
      // Structurally forged local receipt: CI must actually execute the consumer.
      receipt.status = 'M3_KILLED'
      receipt.killed = [
        {
          caseId: 'null',
          class: 'NULL_ZERO',
          assertion: 'forged',
          operand: null,
          expected: null,
          actual: 0,
          probe: { healthy: [{ type: 'null' }], mutant: [{ type: 'null' }] },
        },
      ]
      write(f.root, 'reviews/witness.json', json(receipt))
      sign(f, e)
      retire(f, [e])
      assert.equal(
        cli(f.root, f.base).status,
        0,
        'MA local fixture attestation accepted (explicit trust boundary)'
      )
      const ci = cli(f.root, f.base, ['--report'], { CI: 'true' })
      assert.equal(ci.status, 1, 'MA CI must rerun forged receipt')
      assert.deepEqual(codes(ci), ['UNOBSERVABLE_ON_NULL'], 'MA exact CI findings')
    } finally {
      f.close()
    }
  })
  run('FIX1 F3 E10 measured slot, multi-execution and unreachable slots', () => {
    const f = fixture('export function f(row){return Number(row.a)??0}')
    try {
      const { receipt } = approve(f, {
        body: 'export function f(row){return T(row.a)??0}',
        expected: 0,
        observe: "f({a:'x'})",
      })
      assert.equal(
        receipt.status,
        'UNOBSERVABLE_ON_NULL',
        'F3 E10 actual non-null slot cannot kill'
      )
      assert.deepEqual(receipt.boundaries[0].healthyProbes, [{ type: 'string', value: 'x' }])
    } finally {
      f.close()
    }
    const multi = fixture(one)
    try {
      const { receipt } = approve(multi, { expected: [null, null], observe: '[f(input),f(input)]' })
      assert.equal(receipt.status, 'UNOBSERVABLE_ON_NULL', 'F3 multi execution conservative')
    } finally {
      multi.close()
    }
  })
  run('FIX1 F4 E2 cross-file exclusivity; E3 deleted origin actual kill', () => {
    const f = fixture('export function f(row){return {v:Number(row.a)}}', {
      'src/lib/other.js': 'export function g(row){return {v:Number(row.a)}}',
    })
    try {
      write(f.root, 'src/lib/shared.js', IMPORT + 'export function h(row){return T(row.a)}')
      for (const [file, name] of [
        ['owner', 'f'],
        ['other', 'g'],
      ])
        write(
          f.root,
          `src/lib/${file}.js`,
          `import {h} from './shared.js';export function ${name}(row){return {w:h(row)}}`
        )
      const c = context(f),
        p = c.u.scans.get('src/lib/shared.js').parsed,
        t = p.nodes.find((n) => c.r.helper(p, n))
      retire(
        f,
        f.census.units
          .filter((u) => ['src/lib/owner.js', 'src/lib/other.js'].includes(u.file))
          .map((u) => {
            const e = eventFor(f, u)
            e.targetRefs = [{ file: p.file, span: t.range }]
            return e
          })
      )
      const out = cli(f.root, f.base)
      assert.equal(out.status, 1)
      assert(codes(out).includes('EXCLUSIVE_TARGET_REQUIRED'), 'MC cross-file shared T rejected')
    } finally {
      f.close()
    }
    const moved = fixture(one, {
      'src/lib/keep.js': 'export function keep(row){return Number(row.b)}',
    })
    try {
      rmSync(path.join(moved.root, 'src/lib/owner.js'))
      write(moved.root, 'src/lib/moved.js', IMPORT + 'export function f(row){return T(row.a)}')
      const c = context(moved),
        p = c.u.scans.get('src/lib/moved.js').parsed,
        t = p.nodes.find((n) => c.r.helper(p, n))
      const m = materializeMutant(c.unit, c.mapping, t, p)
      assert.equal(m.file, p.file, 'F4 target file tracked')
      write(
        moved.root,
        'tests/observe.mjs',
        "import {f} from '../src/lib/moved.js';export function observe(input){return {value:f(input),operand:input.a}}"
      )
      const receipt = runConsumerWitness({
        read: reader(moved.root),
        universe: c.u,
        unit: c.unit,
        mutant: m,
        manifest: {
          module: 'tests/observe.mjs',
          cases: [
            {
              caseId: 'null',
              class: 'NULL_ZERO',
              input: { a: null },
              operand: null,
              expected: null,
              assertion: 'moved consumer missing',
            },
          ],
        },
      })
      assert.equal(receipt.status, 'M3_KILLED', 'F4 moved consumer actual kill')
      write(moved.root, 'reviews/witness.json', json(receipt))
      const e = eventFor(moved, c.unit)
      e.targetRefs = [{ file: p.file, span: t.range }]
      e.witnessRefs = ['reviews/witness.json']
      sign(moved, e)
      retire(moved, [e])
      const out = cli(moved.root, moved.base, ['--report'], { CI: 'true' })
      assert.equal(
        out.status,
        0,
        'F4 deleted origin no crash and reviewed cross-file pass: ' + out.stdout
      )
    } finally {
      moved.close()
    }
  })
  run('FIX1 F7 E12 live-first; MB D4 admissibility exact set', () => {
    const f = fixture('export function f(row){if(row.p)return Number(row.a);return Number(row.b)}')
    try {
      assert(context(f).u)
      const out = cli(f.root, f.base)
      assert.equal(out.status, 0)
      assert(
        out.report.mappings.every((m) => m.state === 'mapped'),
        'F7 distinct live calls pair first'
      )
    } finally {
      f.close()
    }
    const d = fixture('export function f(row){return [Number(row.a),row.a*2]}')
    try {
      write(d.root, 'src/lib/owner.js', 'export function f(row){return [null,row.a*2]}')
      const e = eventFor(d, unitOf(d), 'code-deleted')
      retire(d, [e])
      assert.deepEqual(
        codes(cli(d.root, d.base)),
        [
          'CODE_DELETED_NOT_ADMISSIBLE',
          'RETIREMENT_EVIDENCE_REQUIRED',
          'REVIEW_REQUIRED',
          'SUBJECT_MANIFEST_INCOMPLETE',
        ],
        'MB exact D4 machine finding'
      )
    } finally {
      d.close()
    }
  })
  run('FIX1 MF/F11 census reset and rerunnable bootstrap', () => {
    const f = fixture(one)
    try {
      write(f.root, 'src/lib/owner.js', 'export function f(row){return null}')
      const changed = commit(f.root, 'delete C behind gate')
      const u = universe(reader(f.root, changed)),
        c = createCensus(changed, u)
      write(f.root, CENSUS, json(c))
      write(f.root, DISPOSITIONS, json(pendingDispositions(c)))
      write(f.root, BASELINE, json(inventory(u.scans.values())))
      const out = cli(f.root, f.base)
      assert.equal(out.status, 2, 'MF reset must be tool error')
      assert.deepEqual(codes(out), ['APPEND_ONLY_VIOLATION'], 'MF append only exact code')
      assert.equal(
        cli(f.root, f.base, ['--bootstrap-census']).status,
        2,
        'F11 cannot bootstrap after introduction'
      )
    } finally {
      f.close()
    }
    const boot = fixture(one)
    try {
      assert.equal(
        cli(boot.root, boot.B0, ['--bootstrap-census']).status,
        0,
        'F11 bootstrap before first introduction'
      )
      const before = [CENSUS, DISPOSITIONS, BASELINE].map((file) =>
        readFileSync(path.join(boot.root, file), 'utf8')
      )
      assert.equal(
        cli(boot.root, boot.B0, ['--bootstrap-census']).status,
        0,
        'F11 repeat bootstrap healthy'
      )
      assert.deepEqual(
        [CENSUS, DISPOSITIONS, BASELINE].map((file) =>
          readFileSync(path.join(boot.root, file), 'utf8')
        ),
        before,
        'F11 deterministic bootstrap bytes'
      )
    } finally {
      boot.close()
    }
  })
  run('FIX1 MG/F13 explicit resolution/platform drift', () => {
    const f = fixture(one)
    try {
      const read = reader(f.root)
      const event = {
        subjectManifest: {
          policyVersion: 'raw-number-ast-v2',
          files: [],
          oracleHash: hash('oracle'),
          resolutionHash: hash([]),
        },
      }
      assert.deepEqual(
        subjectFresh(event, read, [{ file: 'a', specifier: 'b', target: 'c' }]),
        ['resolution-map'],
        'MG resolution freshness exact'
      )
      assert.throws(
        () => requireLinux('darwin'),
        /UNSUPPORTED_PLATFORM/,
        'F13 unsupported platform explicit'
      )
    } finally {
      f.close()
    }
  })
  return rows
}
