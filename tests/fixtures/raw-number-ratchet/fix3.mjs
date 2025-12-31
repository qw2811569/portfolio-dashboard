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

export function fix3Suite(only = null) {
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
      ordinaryStatus: ord.report?.status,
      ordinary: machine(ord),
      ciExit: ci.status,
      ciStatus: ci.report?.status,
      ci: machine(ci),
    }
  }
  // Evidence for the CURRENT tree, exactly like fix2.mjs `evidence` but the target comes from the
  // checker's own targetsInHolder (so the receipt mutant equals the checker's mutant).
  function evidence(f, cases, module = 'tests/observe.mjs', cwd = null) {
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
        manifest: { module, cases },
      })
    } finally {
      process.chdir(prev)
    }
    const e = eventFor(f, c.unit)
    e.targetRefs = [{ file: p.file, span: target.range }]
    write(f.root, 'reviews/witness.json', json(receipt))
    e.witnessRefs = ['reviews/witness.json']
    sign(f, e)
    return { e, receipt, mutant: { attributable: mutant.attributable, original: mutant.original } }
  }
  const NULLCASE = (expected, input = { a: null }) => [
    {
      caseId: 'null',
      class: 'NULL_ZERO',
      input,
      operand: null,
      expected,
      assertion: 'hand written consumer output',
    },
  ]
  const T_NULL = "if (typeof value !== 'number' && typeof value !== 'string') return null"
  const T_ZERO = "if (typeof value !== 'number' && typeof value !== 'string') return 0"
  const GAMED =
    "import {f} from '../src/lib/owner.js';export function observe(input){const v=f(input);return {value:String(f).includes('Number(')?v:null,operand:input.a}}"
  function scenario(id, fn) {
    if (only && !id.includes(only)) return
    const row = fn()
    if (id.startsWith('Y4e') || id.startsWith('Y4g')) {
      assert.equal(row.thrown, 'WITNESS_ERROR', 'R3-M05 every nonliteral import rejected')
    } else if (id.startsWith('Y5')) {
      assert.equal(row.exit, 1, 'R3 N7 package retirement blocked')
      assert(
        row.machine.some((v) => v.startsWith('C_RETIREMENT_TRANSFERRED/')),
        'R3-M08 namespace package enters K'
      )
    } else if (id.startsWith('Y4b')) {
      assert.equal(row.witnessAtApproval, 'INVALID', 'R3-F3 proc escape denied')
      assert.match(
        row.healthyStderr,
        /ERR_ACCESS_DENIED/,
        'R3-F3 proc access denied by Node permission'
      )
      assert.equal(row.prB.ordinaryExit, 1, 'R3-F3 historical proc escape blocked')
      assert.equal(row.prB.ciExit, 1)
    } else if (id.startsWith('Y4d')) {
      assert.equal(row.witness, 'INVALID', 'R3-F3 absolute import denied')
      assert.match(
        row.healthyStderr,
        /ERR_ACCESS_DENIED/,
        'R3-F3 absolute access denied by Node permission'
      )
      assert.equal(row.ordinaryExit, 1)
      assert.equal(row.ciExit, 1)
    } else if (id.startsWith('Y4c')) {
      assert.equal(row.ordinaryExit, 2, 'R3 N4 head nonliteral import is tool error')
      assert.equal(row.ciExit, 2)
    } else {
      const pure = id.startsWith('Y2c')
      const message = id.startsWith('Y1')
        ? 'R3-F1 base product closure freezes witness'
        : id.startsWith('Y2')
          ? 'R3-F2 composite const is not attributable'
          : id.startsWith('Y6a')
            ? 'R3-M01 revalidate cannot inherit prior receipt'
            : id.startsWith('Y6b')
              ? 'R3-M02 witness-only closure frozen'
              : id.startsWith('Y6c')
                ? 'R3-M03 historical receipt frozen'
                : id.startsWith('Y4a')
                  ? 'R3-M04 unbound source excluded from sandbox'
                  : 'R3-M07 local verifier rejects unattributable receipt'
      if (id.startsWith('Y2'))
        assert.equal(row.witness, pure ? 'M3_KILLED' : 'UNOBSERVABLE_ON_NULL', message)
      if (id.startsWith('Y4a')) assert.equal(row.witness, 'INVALID', message)
      if (id.startsWith('Y7'))
        assert.equal(row.forgedReceipt, 'M3_KILLED', 'R3-M07 actual old-tool receipt control')
      assert.equal(row.ordinaryExit, pure ? 0 : 1, message)
      assert.equal(row.ciExit, pure ? 0 : 1, message)
      if (id.startsWith('Y1') || id.startsWith('Y6b') || id.startsWith('Y6c'))
        assert(
          row.ordinary.some((v) => v.startsWith('UNOBSERVABLE_ON_NULL/')),
          message
        )
      if (pure) assert.deepEqual(row.ordinary, [], 'R3 pure target remains accepted')
    }
    if ('approvedExit' in row)
      assert.equal(row.approvedExit, 0, 'R3 actual approved historical control')
    rows.push({ id, status: 'PASS', ...row })
  }
  // Approved historical retirement (Codex fix1 `approve`), merged as base.
  function approvedBase() {
    const f = fixture(one)
    const { e } = approve(f)
    retire(f, [e])
    const a = cli(f.root, f.base)
    f.base = commit(f.root, 'PR-A approved retirement')
    return { f, e, approvedExit: a.status }
  }
  function regressT(f, extraImport = '') {
    const helper = readFileSync(path.join(f.root, 'src/lib/numericUtils.js'), 'utf8')
    if (!helper.includes(T_NULL)) throw new Error('numericUtils anchor missing')
    write(f.root, 'src/lib/numericUtils.js', extraImport + helper.replace(T_NULL, T_ZERO))
  }

  // ---- N2: frozen historical witness bytes ----
  scenario('Y1a-N2-control (Codex N2 shape: T regressed + gamed witness)', () => {
    const { f, approvedExit } = approvedBase()
    try {
      regressT(f)
      write(f.root, 'tests/observe.mjs', GAMED)
      save(f)
      return { approvedExit, ...both(f) }
    } finally {
      f.close()
    }
  })
  scenario('Y1b-N2-bypass: product owner imports the witness module (side-effect import)', () => {
    const { f, approvedExit } = approvedBase()
    try {
      regressT(f)
      write(
        f.root,
        'src/lib/owner.js',
        IMPORT + "import '../../tests/observe.mjs';\nexport function f(row){return T(row.a)}"
      )
      write(f.root, 'tests/observe.mjs', GAMED)
      save(f)
      return { approvedExit, ...both(f) }
    } finally {
      f.close()
    }
  })
  scenario('Y1c-N2-bypass: target helper numericUtils imports the witness module', () => {
    const { f, approvedExit } = approvedBase()
    try {
      regressT(f, "import '../../tests/observe.mjs';\n")
      write(f.root, 'tests/observe.mjs', GAMED)
      save(f)
      return { approvedExit, ...both(f) }
    } finally {
      f.close()
    }
  })
  scenario('Y1d-N2-control: same import edge, honest (unchanged) witness', () => {
    const { f, approvedExit } = approvedBase()
    try {
      regressT(f)
      write(
        f.root,
        'src/lib/owner.js',
        IMPORT + "import '../../tests/observe.mjs';\nexport function f(row){return T(row.a)}"
      )
      save(f)
      return { approvedExit, ...both(f) }
    } finally {
      f.close()
    }
  })

  // ---- N3: composite holder fail-closed ----
  const OBS = (expr = 'f(input)') =>
    `import {f} from '../src/lib/owner.js';export function observe(input){return {value:${expr},operand:input.a}}`
  for (const [id, body, expected, input] of [
    [
      'Y2a-N3-bypass: composite init behind single const Identifier holder',
      "export function f(row){const t=(T(row.a)??0)+(row.k??'');return String(t)}",
      '0x',
      { a: null, k: 'x' },
    ],
    [
      'Y2b-N3-bypass: unit suffix composite behind const Identifier',
      "export function f(row){const t=(T(row.a)??0)+(row.unit?' '+row.unit:'');return [t]}",
      ['0 %'],
      { a: null, unit: '%' },
    ],
    [
      'Y2c-N3-control: pure const Identifier T(row.a) (legit kill)',
      'export function f(row){const t=T(row.a);return String(t)}',
      'null',
      { a: null },
    ],
    [
      'Y2d-N3-control: same composite inline (FIX2 fixture shape)',
      "export function f(row){return String((T(row.a)??0)+(row.k??''))}",
      '0x',
      { a: null, k: 'x' },
    ],
  ])
    scenario(id, () => {
      const f = fixture(
        id.startsWith('Y2b')
          ? 'export function f(row){return [Number(row.a)]}'
          : 'export function f(row){return String(Number(row.a))}'
      )
      try {
        write(f.root, 'src/lib/owner.js', IMPORT + body)
        write(f.root, 'tests/observe.mjs', OBS())
        const { e, receipt, mutant } = evidence(f, NULLCASE(expected, input))
        retire(f, [e])
        return {
          attributable: mutant.attributable,
          holder: mutant.original,
          witness: receipt.status,
          killed: receipt.killed?.map((k) => ({ expected: k.expected, actual: k.actual })),
          ...both(f),
        }
      } finally {
        f.close()
      }
    })

  // ---- N4: witness load boundary ----
  scenario('Y4a-N4: createRequire(variable) of an unbound src file (sandbox layer)', () => {
    const f = fixture(one, { 'src/utils/shape.cjs': 'exports.shape=(v)=>v' })
    try {
      write(f.root, 'src/lib/owner.js', IMPORT + 'export function f(row){return T(row.a)}')
      write(
        f.root,
        'tests/observe.mjs',
        "import {f} from '../src/lib/owner.js';import {createRequire} from 'node:module';const dir='../src/utils/';const {shape}=createRequire(import.meta.url)(dir+'shape.cjs');export function observe(input){return {value:shape(f(input)),operand:input.a}}"
      )
      const { e, receipt } = evidence(f, NULLCASE(null))
      retire(f, [e])
      return {
        witness: receipt.status,
        reason: receipt.reason,
        healthyStderr: (receipt.healthyStderr || '').split('\n').find((l) => /Error/.test(l)),
        ...both(f),
      }
    } finally {
      f.close()
    }
  })
  function escapeWitness(spec) {
    return `import {f} from '../src/lib/owner.js';import {createRequire} from 'node:module';const {shape}=createRequire(import.meta.url)(${spec});export function observe(input){return {value:shape(f,f(input)),operand:input.a}}`
  }
  scenario(
    'Y4b-N4-escape: witness loads unbound repo file via /proc/<ppid>/cwd (absolute path, no import())',
    () => {
      const f = fixture(one, { 'src/utils/shape.cjs': 'exports.shape=(f,v)=>v' })
      try {
        write(f.root, 'src/lib/owner.js', IMPORT + 'export function f(row){return T(row.a)}')
        write(
          f.root,
          'tests/observe.mjs',
          escapeWitness("'/proc/'+process.ppid+'/cwd/src/utils/shape.cjs'")
        )
        const { e, receipt } = evidence(f, NULLCASE(null), 'tests/observe.mjs', f.root)
        retire(f, [e])
        const approvedRun = both(f)
        const bound = e.subjectManifest.files.some((x) => x.file === 'src/utils/shape.cjs')
        f.base = commit(f.root, 'PR-A approved (pre-planted escape)')
        // PR-B: regress T, and swap ONLY the unbound shape.cjs to game the frozen base witness.
        regressT(f)
        write(
          f.root,
          'src/utils/shape.cjs',
          "exports.shape=(f,v)=>String(f).includes('Number(')?v:null"
        )
        save(f)
        return {
          witnessAtApproval: receipt.status,
          healthyStderr: receipt.healthyStderr,
          approvedRun,
          shapeBoundInManifest: bound,
          prB: both(f),
        }
      } finally {
        f.close()
      }
    }
  )
  scenario('Y4c-N4: post-approval swap to nonliteral import is caught by the CLI', () => {
    const { f, approvedExit } = approvedBase()
    try {
      write(
        f.root,
        'tests/observe.mjs',
        "import {f} from '../src/lib/owner.js';const d='./';await import(d+'observe-x.mjs').catch(()=>0);export function observe(input){return {value:f(input),operand:input.a}}"
      )
      save(f)
      const r = both(f)
      return { approvedExit, ...r }
    } finally {
      f.close()
    }
  })
  for (const [id, imp] of [
    [
      'Y4e-N4: nonliteral import(Identifier) at receipt time',
      "const p='../src/utils/shape.js';const {shape}=await import(p);",
    ],
    [
      'Y4g-N4: nonliteral import(`template ${x}`) at receipt time',
      "const d='shape';const {shape}=await import(`../src/utils/${d}.js`);",
    ],
  ])
    scenario(id, () => {
      const f = fixture(one, { 'src/utils/shape.js': 'export const shape=(v)=>v' })
      try {
        write(f.root, 'src/lib/owner.js', IMPORT + 'export function f(row){return T(row.a)}')
        write(
          f.root,
          'tests/observe.mjs',
          `import {f} from '../src/lib/owner.js';${imp}export function observe(input){return {value:shape(f(input)),operand:input.a}}`
        )
        try {
          const { e, receipt } = evidence(f, NULLCASE(null))
          retire(f, [e])
          return { witness: receipt.status, reason: receipt.reason, ...both(f) }
        } catch (error) {
          return { thrown: error.code || String(error.message).slice(0, 120) }
        }
      } finally {
        f.close()
      }
    })
  scenario('Y4d-N4: literal absolute ESM import is outside the closure (not WITNESS_ERROR)', () => {
    const f = fixture(one, { 'src/utils/shape.js': 'export const shape=(f,v)=>v' })
    try {
      write(f.root, 'src/lib/owner.js', IMPORT + 'export function f(row){return T(row.a)}')
      write(
        f.root,
        'tests/observe.mjs',
        `import {f} from '../src/lib/owner.js';import {shape} from ${JSON.stringify(path.join(f.root, 'src/utils/shape.js'))};export function observe(input){return {value:shape(f,f(input)),operand:input.a}}`
      )
      const { e, receipt } = evidence(f, NULLCASE(null))
      retire(f, [e])
      return {
        witness: receipt.status,
        healthyStderr: receipt.healthyStderr,
        shapeBound: e.subjectManifest.files.some((x) => x.file === 'src/utils/shape.js'),
        ...both(f),
      }
    } finally {
      f.close()
    }
  })

  // ---- N2 controls used to measure surviving-mutant harm (pristine code must block all three) ----
  scenario(
    'Y6a-N2: revalidate event with empty witness must not inherit the approved receipt',
    () => {
      const { f, e, approvedExit } = approvedBase()
      try {
        const unit = f.census.units.find((u) => u.censusId === e.censusId)
        const rv = eventFor(f, unit)
        rv.eventId = `${e.eventId}-revalidate-1`
        rv.action = 'revalidate'
        rv.priorEvent = e.eventId
        rv.targetRefs = e.targetRefs
        write(f.root, 'reviews/empty.json', '{}')
        rv.witnessRefs = ['reviews/empty.json']
        sign(f, rv)
        f.dispositions.events.push(rv)
        save(f)
        return { approvedExit, ...both(f) }
      } finally {
        f.close()
      }
    }
  )
  scenario('Y6b-N2: witness-only helper (non-product closure) gamed after approval', () => {
    const f = fixture(one)
    try {
      write(f.root, 'src/lib/owner.js', IMPORT + 'export function f(row){return T(row.a)}')
      write(f.root, 'tests/judge.mjs', 'export const judge=(f,v)=>v')
      write(
        f.root,
        'tests/observe.mjs',
        "import {f} from '../src/lib/owner.js';import {judge} from './judge.mjs';export function observe(input){return {value:judge(f,f(input)),operand:input.a}}"
      )
      const { e, receipt } = evidence(f, NULLCASE(null))
      if (receipt.status !== 'M3_KILLED')
        throw new Error('approval witness not killed: ' + receipt.status)
      retire(f, [e])
      const approvedExit = cli(f.root, f.base).status
      f.base = commit(f.root, 'PR-A approved with witness-only helper')
      regressT(f)
      write(
        f.root,
        'tests/judge.mjs',
        "export const judge=(f,v)=>String(f).includes('Number(')?v:null"
      )
      save(f)
      const withoutProductImport = both(f)
      assert.equal(withoutProductImport.ordinaryExit, 1, 'R3-M02 witness-only closure frozen')
      assert.equal(withoutProductImport.ciExit, 1, 'R3-M02 witness-only closure frozen')
      // Keep the original non-product helper control, then make it product only at head.
      // Module freezing alone cannot protect this shared witness dependency.
      write(
        f.root,
        'src/lib/owner.js',
        IMPORT + "import '../../tests/judge.mjs';\nexport function f(row){return T(row.a)}"
      )
      save(f)
      return { approvedExit, withoutProductImport, ...both(f) }
    } finally {
      f.close()
    }
  })
  scenario('Y6c-N2: head rewrites the historical receipt cases (null -> blank string)', () => {
    const { f, e, approvedExit } = approvedBase()
    try {
      regressT(f)
      const c = context(f),
        p = c.u.scans.get(c.unit.file).parsed
      const target = targetsInHolder(p, c.mapping.holder, c.r, 'migrated-nullable', c.unit, [])[0]
      const receipt = runConsumerWitness({
        read: c.read,
        universe: c.u,
        unit: c.unit,
        mutant: materializeMutant(c.unit, c.mapping, target, p),
        manifest: {
          module: 'tests/observe.mjs',
          cases: [
            {
              caseId: 'null',
              class: 'NULL_ZERO',
              input: { a: '' },
              operand: '',
              expected: null,
              assertion: 'hand written consumer output',
            },
          ],
        },
      })
      write(f.root, e.witnessRefs[0], json(receipt))
      save(f)
      return { approvedExit, headReceipt: receipt.status, ...both(f) }
    } finally {
      f.close()
    }
  })

  scenario('Y7-N3: pre-FIX2 style receipt (forced attributable) for a composite holder', () => {
    const f = fixture('export function f(row){return String(Number(row.a))}')
    try {
      write(
        f.root,
        'src/lib/owner.js',
        IMPORT + "export function f(row){return String((T(row.a)??0)+(row.k??''))}"
      )
      write(f.root, 'tests/observe.mjs', OBS())
      const c = context(f),
        p = c.u.scans.get(c.unit.file).parsed
      const target = p.nodes.find((n) => c.r.helper(p, n))
      const mutant = { ...materializeMutant(c.unit, c.mapping, target, p), attributable: true }
      const receipt = runConsumerWitness({
        read: c.read,
        universe: c.u,
        unit: c.unit,
        mutant,
        manifest: { module: 'tests/observe.mjs', cases: NULLCASE('0x', { a: null, k: 'x' }) },
      })
      const e = eventFor(f, c.unit)
      e.targetRefs = [{ file: p.file, span: target.range }]
      write(f.root, 'reviews/witness.json', json(receipt))
      e.witnessRefs = ['reviews/witness.json']
      sign(f, e)
      retire(f, [e])
      return { forgedReceipt: receipt.status, ...both(f) }
    } finally {
      f.close()
    }
  })

  // ---- N7: package boundary ----
  for (const [id, imp, call] of [
    [
      'Y5a-N7: namespace import of unlisted package',
      "import * as L from 'lodash';",
      'L.toNumber(row.a)',
    ],
    ['Y5b-N7: default import of unlisted package', "import L from 'lodash';", 'L(row.a)'],
    [
      'Y5c-N7: listed-name prefix lookalike (react-dom-x)',
      "import {toNumber} from 'react-dom-x';",
      'toNumber(row.a)',
    ],
    [
      'Y5d-N7: listed package subpath not listed (zod/v4)',
      "import {toNumber} from 'zod/v4';",
      'toNumber(row.a)',
    ],
  ])
    scenario(id, () => {
      const f = fixture('export function f(row){return {v:Number(row.a)}}')
      try {
        write(
          f.root,
          'src/lib/owner.js',
          IMPORT + imp + `export function f(row){return {v2:T(row.a),v:${call}}}`
        )
        const e = eventFor(f, context(f).unit)
        retire(f, [e])
        const out = cli(f.root, f.base)
        return { exit: out.status, machine: machine(out) }
      } finally {
        f.close()
      }
    })
  return rows
}
