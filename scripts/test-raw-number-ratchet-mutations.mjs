#!/usr/bin/env node
// @ts-check
// Finite hostile gate mutants. A designated assertion failure is required; tool errors are INVALID.
import { mkdtempSync, mkdirSync, cpSync, readFileSync, writeFileSync, rmSync } from 'node:fs'
import path from 'node:path'
import { tmpdir } from 'node:os'
import { spawnSync } from 'node:child_process'
import { hash, json } from './lib/raw-number-inventory.mjs'
import { TOOL_FILES, TEST_FILES } from './lib/raw-number-source.mjs'
const root = process.cwd()
const I = 'scripts/lib/raw-number-inventory.mjs',
  R = 'scripts/lib/raw-number-retirement.mjs',
  S = 'scripts/lib/raw-number-state.mjs',
  W = 'scripts/lib/raw-number-witness.mjs',
  C = 'scripts/check-raw-number-ratchet.mjs'
export const mutants = [
  {
    id: 'PD12-drop-approved-history-roots',
    file: C,
    from: 'seeds.push(...inherited)',
    to: '',
    suite: 'scoped:advance',
    assertion: 'PD12 advancing base cannot expire an unchanged receipt',
  },
  {
    id: 'PD12-lineage-drops-helper-contracts',
    file: C,
    from: 'headU.resolution,\n        subjectContext(unit, event, targetFiles)\n      ).length',
    to: 'headU.resolution,\n        subjectContext(unit, event)\n      ).length',
    suite: 'scoped:named-lineage',
    assertion: 'PD12 named helper lineage shares complete canonical context',
  },
  {
    id: 'PD12-ignore-real-edges',
    file: S,
    from: 'json(m.resolutionRoots) !== json(expected.roots) || hash(expected) !== m.resolutionHash',
    to: 'json(m.resolutionRoots) !== json(expected.roots)',
    suite: 'scoped:edge',
    assertion: 'PD12 edge evidence rejected',
  },
  {
    id: 'PD12-trust-author-roots',
    file: S,
    from: 'const expected = subjectOutgoingResolution(read, trustedContext.roots)',
    to: 'const expected = subjectOutgoingResolution(read, m.resolutionRoots)',
    suite: 'scoped:roots',
    assertion: 'PD12 author roots cannot replace checker roots',
  },
  {
    id: 'PD12-global-import-contamination',
    file: S,
    from: 'const expected = subjectOutgoingResolution(read, trustedContext.roots)',
    to: 'const expected = subjectOutgoingResolution(read, [...trustedContext.roots, ...resolution.map((edge) => edge.file)])',
    suite: 'scoped:green',
    assertion: 'PD12 unrelated imports preserve approval',
  },
  {
    id: 'PD12-ignore-oracle',
    file: C,
    from: "if (event.subjectManifest.oracleHash !== oracleHash) fresh.push('M1-M4-oracle')",
    to: 'void 0',
    suite: 'scoped:oracle',
    assertion: 'PD12 oracle drift rejected',
  },
  {
    id: 'PD12-ignore-cross-model-review',
    file: S,
    from: 'independentModels(r) &&',
    to: '',
    suite: 'scoped:review',
    assertion: 'PD12 same-family review rejected',
  },
  {
    id: 'R4-F1-base-only-product-closure',
    file: C,
    from: 'sourceClosure(baseRead, [unit.file, ...targetFiles]).filter((file) => headProductFiles.has(file))',
    to: 'sourceClosure(baseRead, [unit.file, ...targetFiles])',
    suite: 'fix4:Z1j',
    assertion: 'R4-Z1j ordinary frozen evidence',
  },
  {
    id: 'R4-F1-module-not-always-frozen',
    file: C,
    from: 'file === receipt.consumerManifest?.module || !productFiles.has(file)',
    to: '!productFiles.has(file)',
    suite: 'fix4:Z1d',
    assertion: 'R4-Z1d ordinary frozen evidence',
  },
  {
    id: 'R4-M03-CallExpression-init-attributable',
    file: R,
    from: "holder.type === 'Identifier' && singleConst(parsed, holder) === target",
    to: "holder.type === 'Identifier' && singleConst(parsed, holder)?.type === 'CallExpression'",
    suite: 'fix4:Z2k',
    assertion: 'R4-F2 CallExpression composite const is not attributable',
  },
  {
    id: 'R3-F1-head-product-closure',
    file: C,
    from: 'const headProductFiles = new Set(sourceClosure(headRead, [unit.file, ...targetFiles]))\n          const productFiles = new Set(\n            sourceClosure(baseRead, [unit.file, ...targetFiles]).filter((file) =>\n              headProductFiles.has(file)\n            )\n          )',
    to: 'const productFiles = new Set(sourceClosure(headRead, [unit.file, ...targetFiles]))',
    suite: 'fix3:Y6b',
    assertion: 'R3-M02 witness-only closure frozen',
  },
  {
    id: 'R3-F2-impure-const-attribution',
    file: R,
    from: "holder.type === 'Identifier' && singleConst(parsed, holder) === target",
    to: "holder.type === 'Identifier'",
    suite: 'fix3:Y2a',
    assertion: 'R3-F2 composite const is not attributable',
  },
  {
    id: 'R3-F3-permission-off',
    file: W,
    from: 'permissionFlag, `--allow-fs-read=${realpathSync(root)}`,',
    to: '',
    suite: 'fix3:Y4d',
    assertion: 'R3-F3 absolute import denied',
  },

  {
    id: 'R3-M01-prior-approved-ignores-eventId',
    file: C,
    from: 'oldActive.get(unit.censusId)?.eventId === event.eventId &&',
    to: 'oldActive.has(unit.censusId) &&',
    suite: 'fix3:Y6a',
    assertion: 'R3-M01 revalidate cannot inherit prior receipt',
  },
  {
    id: 'R3-M02-freeze-only-module-not-closure',
    file: C,
    from: '.filter((file) => file === receipt.consumerManifest?.module || !productFiles.has(file))',
    to: '.filter((file) => file === receipt.consumerManifest?.module)',
    suite: 'fix3:Y6b',
    assertion: 'R3-M02 witness-only closure frozen',
  },
  {
    id: 'R3-M03-historical-receipt-from-head',
    file: C,
    from: 'const receipt = approvedRef ? baseRead.readJson(approvedRef) : headRead.readJson(ref)',
    to: 'const receipt = headRead.readJson(ref)',
    suite: 'fix3:Y6c',
    assertion: 'R3-M03 historical receipt frozen',
  },
  {
    id: 'R3-M04-sandbox-copies-all-src',
    file: W,
    from: '...sourceClosure(read, [unit.file, mutant.file || unit.file]),',
    to: '...universe.manifest.map((f) => f.file),',
    suite: 'fix3:Y4a',
    assertion: 'R3-M04 unbound source excluded from sandbox',
  },
  {
    id: 'R3-M05-nonliteral-check-binary-only',
    file: 'scripts/lib/raw-number-source.mjs',
    from: "(n.source.type !== 'Literal' || typeof n.source.value !== 'string')",
    to: "n.source.type === 'BinaryExpression'",
    suite: 'fix3:Y4e',
    assertion: 'R3-M05 every nonliteral import rejected',
  },
  {
    id: 'R3-M06-any-reused-holder-attributable',
    file: R,
    from: "(reused && holder.type === 'Identifier' && singleConst(parsed, holder) === target) ||",
    to: 'reused ||',
    suite: 'fix2:N3',
    assertion: 'N3 composite holder never M3 kill',
  },
  {
    id: 'R3-M07-receipt-verifier-ignores-attributable',
    file: W,
    from: 'expected.attributable !== false &&',
    to: '',
    suite: 'fix3:Y7',
    assertion: 'R3-M07 local verifier rejects unattributable receipt',
  },
  {
    id: 'R3-M08-namespace-boundary-any-bare-package',
    file: R,
    from: "if (def?.type === 'ImportBinding' && def.node.type === 'ImportNamespaceSpecifier')\n      return PACKAGE_BOUNDARIES.has(def.parent.source.value)",
    to: "if (def?.type === 'ImportBinding' && def.node.type === 'ImportNamespaceSpecifier')\n      return !def.parent.source.value.startsWith('.') && !def.parent.source.value.startsWith('@/')",
    suite: 'fix3:Y5a',
    assertion: 'R3-M08 namespace package enters K',
  },
  {
    id: 'R2-M04',
    file: C,
    from: "local.every((v) => v.code === 'STALE_EVIDENCE') &&",
    to: "(local.every((v) => v.code === 'STALE_EVIDENCE') || claims.length > 0) &&",
    suite: 'fix2:N6',
    assertion: 'M04 historical regression blocked with healthy unrelated claim',
  },
  {
    id: 'R2-M06',
    file: C,
    from: "...(subject.targetRefs || []).map((ref) => ref.file),\n      ...TOOL_FILES,\n      'package-lock.json'",
    to: "...(subject.targetRefs || []).map((ref) => ref.file),\n      'package-lock.json'",
    suite: 'fix2:N6',
    assertion: 'M06 tools mandatory',
  },
  {
    id: 'R2-M09',
    file: S,
    from: 'return matches.length === 1 ? matches[0][0] : null',
    to: 'return matches.length ? matches[0][0] : null',
    suite: 'fix2:N6',
    assertion: 'M09 mixed family cannot approve',
  },
  {
    id: 'R2-M10',
    file: C,
    from: 'if (env.CI || env.GITHUB_ACTIONS || priorApproved) {',
    to: 'if (env.CI || env.GITHUB_ACTIONS) {',
    suite: 'fix2:N6',
    assertion: 'M10 local historical regression must block',
  },
  {
    id: 'R2-M11',
    file: C,
    from: "if (event.subjectManifest.oracleHash !== oracleHash) fresh.push('M1-M4-oracle')",
    to: 'void 0',
    suite: 'fix2:N6',
    assertion: 'M11 oracle drift must be stale',
  },
  {
    id: 'R2-N2',
    file: C,
    from: 'read: witnessRead,',
    to: 'read: headRead,',
    suite: 'fix2:N2',
    assertion: 'N2 changed witness cannot certify historical regression',
  },
  {
    id: 'R2-N3',
    file: R,
    from: "attributable: !target || (reused && holder.type === 'Identifier' && singleConst(parsed, holder) === target) || (holder.range[0] === target.range[0] && holder.range[1] === target.range[1]),",
    to: 'attributable: true,',
    suite: 'fix2:N3',
    assertion: 'N3 composite holder never M3 kill',
  },
  {
    id: 'R2-N4',
    file: 'scripts/lib/raw-number-source.mjs',
    from: "fail('WITNESS_ERROR', `nonliteral import in ${file}`)",
    to: 'void 0',
    suite: 'fix2:N4',
    assertion: 'N4 nonliteral import must fail closed',
  },
  {
    id: 'R2-N7',
    file: R,
    from: 'PACKAGE_BOUNDARIES.has(def.parent.source.value)',
    to: "!def.parent.source.value.startsWith('.') && !def.parent.source.value.startsWith('@/')",
    suite: 'fix2:N7',
    assertion: 'N7 unlisted package call must enter K',
    all: true,
  },
  {
    id: 'R1-MA-ci-rerun-off',
    file: C,
    from: 'if (env.CI || env.GITHUB_ACTIONS || priorApproved) {',
    to: 'if (priorApproved) {',
    suite: 'fix1',
    assertion: 'MA CI must rerun forged receipt',
  },
  {
    id: 'R1-MB-code-deleted-admissible-always',
    file: C,
    from: "if (mapping.state === 'mapped' && result.originHead.length)",
    to: 'if (false)',
    suite: 'fix1',
    assertion: 'MB exact D4 machine finding',
  },
  {
    id: 'R1-MC-exclusive-target-never',
    file: C,
    from: "local.push({ code: 'EXCLUSIVE_TARGET_REQUIRED' })",
    to: 'void 0',
    suite: 'fix1',
    assertion: 'MC cross-file shared T rejected',
  },
  {
    id: 'R1-MD-pending-helper-accepted',
    file: R,
    from: "e.status === 'reviewed' &&",
    to: '',
    suite: 'extended',
    assertion: 'MD pending helper cannot count as reviewed',
  },
  {
    id: 'R1-ME-override-not-bound-to-finding',
    file: C,
    from: 'o.findingHash === hash(finding) &&',
    to: '',
    suite: 'override',
    assertion: 'ME wrong finding hash cannot override',
  },
  {
    id: 'R1-MF-census-reset-allowed',
    file: C,
    from: 'if (oldCensus && json(oldCensus) !== json(census))',
    to: 'if (false)',
    suite: 'fix1',
    assertion: 'MF reset must be tool error',
  },
  {
    id: 'R1-MG-resolution-freshness-off',
    file: S,
    from: "if (hash(resolution) !== m.resolutionHash) mismatches.push('resolution-map')",
    to: '',
    suite: 'fix1',
    assertion: 'MG resolution freshness exact',
  },
  {
    id: 'R1-MH-receipt-mutant-hash-unbound',
    file: W,
    from: 'receipt.mutantHash === expected.hash &&',
    to: '',
    suite: 'fix1',
    assertion: 'MH wrong mutant hash red',
  },
  {
    id: 'R1-MN-unmapped-may-borrow-B0-helper',
    file: C,
    from: 'if (ref && !oldHelper) targets.push({ node: n, parsed: s.parsed })',
    to: 'if (ref) targets.push({ node: n, parsed: s.parsed })',
    suite: 'P2',
    assertion: 'P2: complete machine finding set',
  },
  {
    id: 'R1-ML-sanity-degraded-retire-allowed',
    file: C,
    from: "if (badFiles.includes(unit.file)) local.push({ code: 'C_RETIREMENT_UNVERIFIABLE' })",
    to: '',
    suite: 'extended',
    assertion: 'W26 C cannot retire during parse recovery',
  },

  {
    id: 'NaN-as-null',
    file: W,
    from: "if (value === null) return { type: 'null' }",
    to: "if (value === null || typeof value === 'number' && Number.isNaN(value)) return { type: 'null' }",
    suite: 'witness',
    assertion: 'W33 NaN must not masquerade as null',
  },
  {
    id: 'effectful-shared-input',
    file: R,
    from: 'if (reused && (effects(unit.argument) || effects(target.arguments[0]) || mutable))',
    to: 'if (false)',
    suite: 'materialization',
    assertion: 'W33 shared effectful operand cannot be re-evaluated',
  },
  {
    id: 'dependency-bundle-escape',
    file: W,
    from: 'if (actual !== bundle && !actual.startsWith(bundle + path.sep))',
    to: 'if (false)',
    suite: 'extended',
    assertion: 'W22 dependency link cannot escape the frozen bundle',
  },

  {
    id: 'miss-JSX-calls',
    file: I,
    from: "if (node.type !== 'CallExpression' && node.type !== 'NewExpression') continue",
    to: "if ((node.type !== 'CallExpression' && node.type !== 'NewExpression') || parsed.nodes.some(n=>n.type==='JSXElement')) continue",
    suite: 'scanner',
    assertion: 'W01-W11 scanner',
  },
  {
    id: 'regex-comment-hit',
    file: I,
    from: 'const occurrences = [],',
    to: "const occurrences = /Number\\s*\\(/.test(parsed.ast.comments.map(c=>c.value).join(' ')) ? [{file:parsed.file,owner:'<module>',calleeForm:'direct',bindingKind:'global',bindingIdentity:'Number',family:'C',callOrReferenceHash:hash('regex-hit'),debtKey:hash('regex-hit'),node:{type:'Identifier'},range:[0,0]}] : [],",
    suite: 'scanner',
    assertion: 'W01-W11 scanner',
  },
  {
    id: 'B0-fixed-one-followup',
    file: R,
    from: 'b0.length-rh',
    to: 'b0.length-1',
    all: true,
    suite: 'T3c',
    assertion: 'T3c: exact cumulative B0 limit',
  },

  {
    id: 'spine-D',
    file: I,
    from: "return ['C', 'member-spine']",
    to: "return ['D', 'member-spine']",
    suite: 'scanner',
    assertion: 'W01-W11 scanner',
  },
  {
    id: 'shadow-global',
    file: I,
    from: "family: 'other', reason: 'shadowed-number'",
    to: "family: 'C', reason: 'shadowed-number'",
    suite: 'scanner',
    assertion: 'W01-W11 scanner',
  },
  {
    id: 'predicate-widen',
    file: I,
    from: "['isFinite', 'isNaN', 'isInteger', 'isSafeInteger']",
    to: "['isFinite', 'isNaN', 'isInteger', 'isSafeInteger', 'parseFloat']",
    suite: 'scanner',
    assertion: 'W01-W11 scanner',
  },
  {
    id: 'erase-argument-key',
    file: I,
    from: 'const callOrReferenceHash = hash(ast)',
    to: "const callOrReferenceHash = hash('erased')",
    suite: 'scanner',
    assertion: 'W13 argument changes',
  },
  {
    id: 'allowance-max',
    file: S,
    from: 'Math.min(e.count,counts.get(e.debtKey)||0)',
    to: 'Math.max(e.count,counts.get(e.debtKey)||0)',
    suite: 'scanner',
    assertion: 'W25 per-key min',
  },
  {
    id: 'B0-fixed-one',
    file: R,
    from: 'b0.length-rh',
    to: 'b0.length-1',
    all: true,
    suite: 'T3-PR2',
    assertion: 'T3-PR2: exact cumulative B0 limit',
  },
  {
    id: 'B0-only-deleted',
    file: R,
    from: "const required=kind==='code-deleted'||!mapped",
    to: "const required=kind==='code-deleted'",
    suite: 'T4',
    assertion: 'T4: exact cumulative B0 limit',
  },
  {
    id: 'no-B0',
    file: R,
    from: 'if(required && ho.length>b0.length-rh)',
    to: 'if(false)',
    suite: 'T3c',
    assertion: 'T3c: exact cumulative B0 limit',
  },
  {
    id: 'unmapped-no-strict-plus',
    file: R,
    from: "['+','-','*','/','%','**','|','&','^','<<','>>','>>>','<','>','<=','>=']",
    to: "['-','*','/','%','**','|','&','^','<<','>>','>>>','<','>','<=','>=']",
    all: true,
    suite: 'U1',
    assertion: 'U1: complete machine finding set',
  },
  {
    id: 'M3-any-input',
    file: W,
    from: 'difference&&nullZero&&',
    to: 'difference&&',
    suite: 'witness',
    assertion: 'true is not NULL_ZERO',
  },
  {
    id: 'runtime-as-kill',
    file: W,
    from: "status:'INVALID',reason:'runtime/import/timeout is not a kill'",
    to: "status:'M3_KILLED',reason:'runtime/import/timeout is not a kill'",
    suite: 'witness',
    assertion: 'runtime is not kill',
  },
  {
    id: 'T-revert-for-mapped',
    file: R,
    from: "const holder=mapping.state==='mapped' ? mapping.holder : target",
    to: 'const holder=target',
    suite: 'L3b',
    assertion: 'L3b: restore whole mapped holder',
  },
  {
    id: 'invocation-consumption',
    file: C,
    from: "if(target&&mapping.state!=='mapped')",
    to: 'if(target)',
    suite: 'L3b',
    assertion: 'L3b: complete machine finding set',
  },
  {
    id: 'ignore-live-mapping',
    file: C,
    from: 'if(holderRaw||raw.length>=census.units.filter((u)=>u.originDebtKey===unit.originDebtKey).length)',
    to: 'if(false)',
    suite: 'X1',
    assertion: 'X1: complete machine finding set',
  },
  {
    id: 'ignore-wrapper',
    file: R,
    from: 'for(const slot of rawSlots(d))',
    to: 'for(const slot of [])',
    suite: 'H1-stores',
    assertion: 'H1-stores: complete machine finding set',
  },
  {
    id: 'recount-historical-r',
    file: R,
    from: 'claims.filter((e)=>e.operand===unit.operand)',
    to: '[...claims,...retired].filter((e)=>e.operand===unit.operand)',
    suite: 'L9',
    assertion: 'L9: complete machine finding set',
  },
  {
    id: 'wrapper-drop-test',
    file: 'scripts/ci-static-without-launcher.mjs',
    from: 'return commands.filter((command) => command !== LAUNCHER)',
    to: "return commands.filter((command) => command !== LAUNCHER && command !== 'npm run test:raw-number-ratchet')",
    suite: 'wiring',
    assertion: 'W20 actual wrapper ordered raw gates',
  },
]
function run(cwd, suite) {
  return spawnSync(process.execPath, ['tests/fixtures/raw-number-ratchet/run.mjs', suite], {
    cwd,
    encoding: 'utf8',
    timeout: 120000,
    maxBuffer: 16 * 1024 * 1024,
    env: { PATH: process.env.PATH, HOME: cwd },
  })
}
const rows = []
try {
  // The ordinary targeted entry runs the full matrix. Here establish each mutant's exact
  // healthy oracle once, rather than repeating the entire render/lifecycle matrix per run.
  for (const suite of new Set(mutants.map((m) => m.suite))) {
    const healthy = run(root, suite)
    if (healthy.status !== 0)
      throw new Error(
        `healthy control ${suite} must pass before mutation (exit=${healthy.status}, error=${healthy.error?.code || 'none'}): ${healthy.stderr}`
      )
  }
  for (const mutant of mutants) {
    const scratch = mkdtempSync(path.join(tmpdir(), 'raw-number-gate-mutant-'))
    try {
      for (const file of [
        '.github/workflows/ci.yml',
        'package.json',
        'package-lock.json',
        ...TOOL_FILES,
        ...TEST_FILES,
        'src/lib/numericUtils.js',
      ]) {
        mkdirSync(path.dirname(path.join(scratch, file)), { recursive: true })
        cpSync(path.join(root, file), path.join(scratch, file))
      }
      cpSync(
        path.join(root, 'tests/fixtures/raw-number-ratchet'),
        path.join(scratch, 'tests/fixtures/raw-number-ratchet'),
        { recursive: true }
      )
      for (const n of [
        'yaml',
        'espree',
        'acorn',
        'acorn-jsx',
        'eslint-scope',
        'eslint-visitor-keys',
        'esrecurse',
        'estraverse',
        'react',
        'react-dom',
        'scheduler',
      ])
        cpSync(path.join(root, 'node_modules', n), path.join(scratch, 'node_modules', n), {
          recursive: true,
          dereference: true,
        })
      const file = path.join(scratch, mutant.file),
        source = readFileSync(file, 'utf8')
      // Match code tokens across formatting changes; a missing/non-unique anchor is INVALID.
      const escaped = [...mutant.from]
        .filter((c) => !/\s/u.test(c))
        .map((c) => c.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'))
        .join('\\s*')
      const pattern = new RegExp(escaped.replaceAll('\\s*\\]', '\\s*,?\\s*\\]'), 'g')
      const matches = [...source.matchAll(pattern)]
      if (!matches.length || (!mutant.all && matches.length !== 1))
        throw new Error(`mutation anchor drift ${mutant.id}: ${matches.length}`)
      const changed = mutant.all
        ? source.replace(pattern, mutant.to)
        : source.replace(new RegExp(pattern.source), mutant.to)
      writeFileSync(file, changed)
      const child = run(scratch, mutant.suite),
        designated =
          child.status === 1 &&
          child.stderr.includes('AssertionError') &&
          child.stderr.includes(mutant.assertion)
      rows.push({
        id: mutant.id,
        status: designated ? 'KILLED' : child.status === 0 ? 'SURVIVED' : 'INVALID',
        assertion: mutant.assertion,
        exit: child.status,
        signal: child.signal,
        errorCode: child.error?.code || null,
        sourceHash: hash(changed),
        ...(designated ? {} : { stderr: child.stderr.slice(0, 4000) }),
      })
      process.stderr.write(`[raw-number-mutant] ${mutant.id} ${rows.at(-1).status}\n`)
    } finally {
      rmSync(scratch, { recursive: true, force: true })
    }
  }
  process.stdout.write(json(rows))
  if (rows.some((r) => r.status !== 'KILLED')) process.exitCode = 1
} catch (error) {
  console.error(error)
  process.exitCode = 1
}
