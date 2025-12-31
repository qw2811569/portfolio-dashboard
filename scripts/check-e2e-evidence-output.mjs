#!/usr/bin/env node
// @ts-check
/**
 * Gate: E2E evidence screenshots never land in a tracked tree (#18, decision 2026-10-03-e2e-evidence-output, D6).
 *
 * Static discovery over tracked tests/ files:
 *   1. no source builds a path into the comparison-baseline tree (`tests/e2e/snapshots`) — the evidence helper used
 *      to write there; only `toHaveScreenshot` (via the Playwright pathTemplate) may, and it never names the path;
 *   2. nobody reads `PLAYWRIGHT_SNAPSHOT_DIR` (the retired switch that redirected evidence into that tree);
 *   3. in browser specs (tests/e2e, tests/e2e-evidence-witness, tests/visual), judged on the SYNTAX TREE (espree), every
 *      `.screenshot` must be provably harmless: called directly with no argument, with an object literal that has no
 *      `path` (no spread, no computed key), or with exactly `guardScreenshotOptions(…)` — the guard in
 *      tests/e2e/support/evidenceOutput.mjs, imported from there and not shadowed in the file — which checks the FINAL
 *      path at run time, env overrides included. Anything that cannot be proven (an options variable, a spread,
 *      `guard(…) && other`, `page.screenshot.bind(…)`, destructuring `screenshot`, an unparsable file) is red: fail
 *      closed. (Codex R6 F2: a declared-root string proved nothing; Codex R9: a `path` word in the argument text did
 *      not either — `.screenshot(shotOptions)` passed it and wrote a real PNG into docs.)
 *      The rule follows every repo module those specs import, transitively (Codex R15b N3: the name held in a constant
 *      of a shared module, imported and used as `page[NAME]`, reached the method with no check ever seeing the string):
 *      every module reached gets all of rule 3 — a writer moved to scripts/lib/ is still a writer (Codex R17 P1), and a
 *      method called by a computed name is red there too: an ordinary object key (`{ screenshot: options }`, then
 *      `page[method](…)`) supplies the name without any string (R17b Q4). The one module outside the tests that writes
 *      screenshots itself is declared in CLOSURE_WRITERS, the one product registry called by a computed name in
 *      COMPUTED_CALL_SITES. An import that cannot be read statically, or resolves to no tracked file, is red; npm
 *      packages and Node built-ins are not followed.
 *   4. the two evidence CONSUMERS keep their wiring (Codex R9 F4: the helper tests alone let the original call sites
 *      regress): each spec makes exactly one call into its executed support module (heroPosterEvidence.mjs,
 *      uxMeasurementsReport.mjs — Codex R13 F4) with the exact arguments; the hero call is awaited all the way up to the
 *      test (Codex R15b N1: without the await the test ended before the capture), and the UX call passes the wrapper's
 *      own rows through untouched (R15b N2: `nextRows: []` wrote an empty table).
 *   5. every tracked Playwright config imports the screenshot chokepoint (tests/e2e/support/screenshotChokepoint.mjs)
 *      as its FIRST import (#18 R20), and the chokepoint and the guard it loads import nothing but Node built-ins (the
 *      chokepoint also the guard): whatever they import is evaluated before the wrapper exists and could keep the
 *      original method (Codex R21 F2 — a helper that did, with no cycle, still wrote into docs). That module wraps the screenshot method on Playwright's Page, Locator and
 *      ElementHandle classes with the guard, so a path is checked however the method was reached; rule 3 stays as an
 *      earlier, clearer refusal, no longer as the guarantee. A worker loads its config before any spec.
 * The run-time behaviour is observed from outside by the browser witness (scripts/e2e-evidence-witness.mjs, CI) and
 * the guard's unit tests; this gate keeps every writer on that guard.
 */
import { execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { posix, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'

import * as espree from 'espree'

const LABEL = '[check-e2e-evidence-output]'
export const BASELINE_TREE = 'tests/e2e/snapshots'
export const RETIRED_ENV = 'PLAYWRIGHT_SNAPSHOT_DIR'
export const GUARD_NAME = 'guardScreenshotOptions'
const GUARD_MODULE = 'tests/e2e/support/evidenceOutput.mjs'
/** wraps Page / Locator / ElementHandle#screenshot with the guard at run time (#18 R20) */
export const CHOKEPOINT_MODULE = 'tests/e2e/support/screenshotChokepoint.mjs'
/** a Playwright config, by file name */
const PLAYWRIGHT_CONFIG = /(?:^|\/)playwright\.config\.[cm]?[jt]s$/u
const HERO_MODULE = 'tests/e2e/support/heroPosterEvidence.mjs'
const UX_REPORT_MODULE = 'tests/e2e/support/uxMeasurementsReport.mjs'

/**
 * Files allowed to NAME the baseline tree or the retired variable, and why (readers and the guard itself — none of
 * them writes evidence there).
 */
export const NAME_ALLOWED = Object.freeze({
  'tests/e2e/support/evidenceOutput.mjs': 'the guard: lists the tree as protected',
  'tests/scripts/check-e2e-evidence-output.test.js': 'this gate’s fixtures',
  'tests/scripts/e2e-evidence-output-guard.test.js': 'the guard’s unit tests',
  'tests/scripts/e2e-evidence-witness.test.js': 'the witness’s judgment fixtures',
  'tests/e2e-evidence-witness/evidence.spec.mjs':
    'the browser witness aims a forbidden --output there on purpose',
  'tests/scripts/screenshot-chokepoint.test.js':
    'the chokepoint’s unit tests: assert a path into the tree is refused',
})

/**
 * The one module outside the tests that browser code imports AND that writes a screenshot itself, declared with the
 * function that does it and how many calls (Codex R17 P1: exempting every non-test module let a helper moved to
 * scripts/lib/ keep writing test evidence into docs). Only those calls, inside that function, are not judged; the rest
 * of the file is. A count that changed, or a module no browser code imports any more, is red.
 */
export const CLOSURE_WRITERS = Object.freeze({
  'scripts/capture-canonical-baselines.mjs': {
    function: 'captureViewport',
    calls: 1,
    why: '歷史 May canvas 基準圖手動工具；active visual regression spec 只 import 它讀 row 的純函式，不呼叫 captureViewport',
  },
})

/**
 * Product registries the browser code imports that are called by a computed name, declared with the object and how many
 * calls (Codex R17b: a product registry is ordinary code, but exempting a whole directory let `page[method](…)` through).
 * Only calls on that exact object are counted, not judged; a call on anything else is red, and so is a changed count or
 * a module no browser code imports any more.
 */
export const COMPUTED_CALL_SITES = Object.freeze({
  'src/lib/dataAdapters/finmindMethods.js': {
    object: 'finmindStateMethodRegistry',
    calls: 1,
    why: 'FinMind dataset 的方法表（createFinMindMethodRegistry 建出），鍵是 dataset key，不是 Playwright 物件',
  },
})

const SOURCE_EXT = /\.(?:[cm]?js|jsx|ts|tsx)$/u
/** where browser specs live — rules 3 and 4 cover these, not unit-test fixtures */
const BROWSER_ROOTS = ['tests/e2e/', 'tests/e2e-evidence-witness/', 'tests/visual/']

/** @typedef {{ type: string, range: [number, number], loc: { start: { line: number } }, [key: string]: any }} Node */

/** @param {string} file @param {string} text @returns {Node} */
function parse(file, text) {
  return /** @type {Node} */ (
    espree.parse(text, {
      ecmaVersion: 'latest',
      sourceType: 'module',
      range: true,
      loc: true,
      ecmaFeatures: { jsx: /\.[jt]sx$/u.test(file) },
    })
  )
}

/** every node with its parent, depth-first */
function* nodesOf(/** @type {Node} */ root) {
  /** @type {[Node, Node | null][]} */
  const stack = [[root, null]]
  while (stack.length) {
    const [node, parent] = /** @type {[Node, Node | null]} */ (stack.pop())
    yield [node, parent]
    for (const [key, value] of Object.entries(node)) {
      if (key === 'range' || key === 'loc') continue
      const children = Array.isArray(value) ? value : [value]
      for (const child of children)
        if (child && typeof child === 'object' && typeof child.type === 'string')
          stack.push([child, node])
    }
  }
}

/** the static name of a property key, or null when it is computed from an expression */
/**
 * The name a key expression spells statically: a string or number literal, or a template literal without
 * substitutions (`[`screenshot`]` — Codex R11: only plain string literals were recognised, so that spelling of the
 * same call slipped past). null when the key is computed from anything else.
 */
function staticName(/** @type {Node} */ expression) {
  if (expression.type === 'Literal') return String(expression.value)
  if (expression.type === 'TemplateLiteral' && expression.expressions.length === 0)
    return expression.quasis[0].value.cooked ?? null
  return null
}

/** the static name of a property key, or null when it is computed from an expression */
function keyName(/** @type {Node} */ property) {
  if (property.computed) return staticName(property.key)
  if (property.key.type === 'Identifier') return property.key.name
  if (property.key.type === 'Literal') return String(property.key.value)
  return null
}

/** the static name of a member access (`a.b`, `a['b']`, `a[`b`]`), or null when it is computed from an expression */
function memberName(/** @type {Node} */ node) {
  if (!node.computed) return node.property.type === 'Identifier' ? node.property.name : null
  return staticName(node.property)
}

const isScreenshotMember = (/** @type {Node} */ node) =>
  node.type === 'MemberExpression' && memberName(node) === 'screenshot'

/** the repo path an import specifier of `file` resolves to (relative specifiers only) */
function importTarget(/** @type {string} */ file, /** @type {string} */ specifier) {
  return specifier.startsWith('.') ? posix.join(posix.dirname(file), specifier) : specifier
}

/** names bound in the file by anything other than an import, and the imports as { local → { from, imported } } */
function bindingsOf(/** @type {string} */ file, /** @type {Node} */ ast) {
  /** @type {Map<string, { from: string, imported: string }>} */
  const imports = new Map()
  /** @type {Set<string>} */
  const declared = new Set()
  const addPattern = (/** @type {Node | null} */ pattern) => {
    if (!pattern) return
    for (const [node] of nodesOf(pattern)) if (node.type === 'Identifier') declared.add(node.name)
  }
  for (const [node] of nodesOf(ast)) {
    if (node.type === 'ImportDeclaration') {
      for (const spec of node.specifiers)
        imports.set(spec.local.name, {
          from: importTarget(file, node.source.value),
          imported: spec.type === 'ImportSpecifier' ? (keyName({ key: spec.imported }) ?? '') : '*',
        })
    } else if (
      node.type === 'FunctionDeclaration' ||
      node.type === 'FunctionExpression' ||
      node.type === 'ArrowFunctionExpression'
    ) {
      if (node.id) declared.add(node.id.name)
      for (const param of node.params) addPattern(param)
    } else if (node.type === 'VariableDeclarator') addPattern(node.id)
    else if (node.type === 'ClassDeclaration' && node.id) declared.add(node.id.name)
    else if (node.type === 'CatchClause') addPattern(node.param)
  }
  return { imports, declared }
}

/** is `name` in `file` the named export `imported` of `module`, and nothing else? */
function isTrustedImport(bindings, name, module, imported = name) {
  const binding = bindings.imports.get(name)
  return (
    binding !== undefined &&
    binding.from === module &&
    binding.imported === imported &&
    !bindings.declared.has(name)
  )
}

/**
 * Rule 3 for one source the browser code runs — a spec, or any repo module it imports. Every `.screenshot` must be
 * provably harmless, and no method may be called by a computed name (R17b Q4), except the calls declared in
 * CLOSURE_WRITERS / COMPUTED_CALL_SITES, which are counted.
 * @param {string} file @param {Node} ast
 * @returns {{ violations: string[], guarded: number }}
 */
function screenshotFindings(file, ast) {
  const violations = []
  const writer = Object.hasOwn(CLOSURE_WRITERS, file) ? CLOSURE_WRITERS[file] : null
  const registry = Object.hasOwn(COMPUTED_CALL_SITES, file) ? COMPUTED_CALL_SITES[file] : null
  const parents = parentsOf(ast)
  let declaredWrites = 0
  let registryCalls = 0
  let guarded = 0
  const bindings = bindingsOf(file, ast)
  const at = (/** @type {Node} */ node) => `${file}:${node.loc.start.line}`
  /** literal property names of direct `.screenshot` calls, the one place the name may appear as a string */
  const directCallNames = new Set()
  for (const [node, parent] of nodesOf(ast)) {
    // The name `screenshot` held as a value — a constant, a callback argument, `Reflect.get(page, 'screenshot')` — is
    // how the method gets called without the call being visible here (Codex R13 M19: a constant, then
    // `page[name].bind(page)`, wrote a real PNG into docs). Only a direct `page['screenshot'](…)` may spell it.
    if (staticName(node) === 'screenshot' && !directCallNames.has(node)) {
      violations.push(
        `${at(node)} 字串 'screenshot' 被當成值使用：無法證明之後的呼叫有經過 ${GUARD_NAME}`
      )
      continue
    }
    if (node.type === 'Property' && parent?.type === 'ObjectPattern') {
      const name = keyName(node)
      if (name === 'screenshot')
        violations.push(`${at(node)} 解構取出 screenshot：之後的呼叫無法證明有經過 ${GUARD_NAME}`)
      else if (name === null)
        violations.push(`${at(node)} 解構的鍵是計算出來的：無法證明取出的不是 screenshot`)
      continue
    }
    // a method called by a computed name (`page[method](…)`) could be screenshot; nothing proves it is not (R11) —
    // wherever the code lives (R17b Q4: an object key supplied the name with no string anywhere)
    if (
      node.type === 'CallExpression' &&
      node.callee.type === 'MemberExpression' &&
      node.callee.computed &&
      memberName(node.callee) === null
    ) {
      if (registry && isIdentifier(node.callee.object, registry.object)) registryCalls += 1
      else violations.push(`${at(node)} 呼叫的方法名是計算出來的：無法證明不是 .screenshot`)
      continue
    }
    // the same method taken off by a computed name and called another way (R17b: the next step after Q4)
    if (
      node.type === 'MemberExpression' &&
      node.computed &&
      memberName(node) === null &&
      parent?.type === 'MemberExpression' &&
      parent.object === node &&
      ['call', 'apply', 'bind'].includes(memberName(parent) ?? '')
    ) {
      violations.push(
        `${at(node)} 用計算出來的名字取下方法再 .${memberName(parent)}：無法證明不是 .screenshot`
      )
      continue
    }
    if (
      node.type === 'CallExpression' &&
      node.callee.type === 'MemberExpression' &&
      isIdentifier(node.callee.object, 'Reflect') &&
      ((memberName(node.callee) === 'get' &&
        node.arguments[1] &&
        staticName(node.arguments[1]) === null) ||
        (memberName(node.callee) === 'apply' &&
          node.arguments[0]?.type === 'MemberExpression' &&
          node.arguments[0].computed &&
          memberName(node.arguments[0]) === null))
    ) {
      violations.push(
        `${at(node)} Reflect.${memberName(node.callee)} 用計算出來的名字取方法：無法證明不是 .screenshot`
      )
      continue
    }
    if (!isScreenshotMember(node)) continue
    if (node.computed && parent?.type === 'CallExpression' && parent.callee === node)
      directCallNames.add(node.property)
    if (!(parent?.type === 'CallExpression' && parent.callee === node)) {
      violations.push(
        `${at(node)} 取用 .screenshot 卻沒有直接呼叫（別名、bind…）：無法證明有經過 ${GUARD_NAME}`
      )
      continue
    }
    if (writer) {
      const fn = enclosingFunction(parents, parent)
      if (fn?.type === 'FunctionDeclaration' && fn.id?.name === writer.function) {
        declaredWrites += 1
        continue
      }
    }
    const args = parent.arguments
    if (args.length === 0) continue
    const [arg] = args
    if (args.length > 1) {
      violations.push(`${at(node)} .screenshot 收到 ${args.length} 個參數：只接受一個`)
      continue
    }
    if (arg.type === 'ObjectExpression') {
      const unknown = arg.properties.some(
        (property) => property.type !== 'Property' || keyName(property) === null
      )
      const hasPath = arg.properties.some(
        (property) => property.type === 'Property' && keyName(property) === 'path'
      )
      if (unknown)
        violations.push(`${at(node)} .screenshot 的物件有 spread 或計算出來的鍵：無法證明沒有 path`)
      else if (hasPath)
        violations.push(
          `${at(node)} .screenshot 帶 path 卻沒經過 ${GUARD_NAME}(…)：改成 .screenshot(${GUARD_NAME}({ path, … }))，或用 savePageScreenshot／saveLocatorScreenshot`
        )
      continue
    }
    if (
      arg.type === 'CallExpression' &&
      arg.callee.type === 'Identifier' &&
      arg.callee.name === GUARD_NAME &&
      arg.arguments.length === 1
    ) {
      if (isTrustedImport(bindings, GUARD_NAME, GUARD_MODULE)) guarded += 1
      else
        violations.push(
          `${at(node)} ${GUARD_NAME} 不是從 ${GUARD_MODULE} import 的那一個（或在檔內被重新宣告）`
        )
      continue
    }
    violations.push(
      `${at(node)} .screenshot 的參數無法靜態證明不寫進受保護路徑（${arg.type}）：改成 .screenshot(${GUARD_NAME}({ path, … }))`
    )
  }
  if (writer && declaredWrites !== writer.calls)
    violations.push(
      `${file} 在 CLOSURE_WRITERS 宣告 ${writer.function} 裡 ${writer.calls} 處 .screenshot，實際 ${declaredWrites} 處：照實更新宣告並說明`
    )
  if (registry && registryCalls !== registry.calls)
    violations.push(
      `${file} 在 COMPUTED_CALL_SITES 宣告 ${registry.object}[…](…) ${registry.calls} 處，實際 ${registryCalls} 處：照實更新宣告並說明`
    )
  return { violations, guarded }
}

/** files a bundler import loads as assets — never executed, so never the source of a name */
const ASSET_EXT = /\.(?:css|scss|sass|less|svg|png|jpe?g|gif|webp|avif|ico|woff2?|ttf|otf|html?)$/u
/** how a relative specifier may name a tracked module (Node needs the extension; the dev server does not) */
const MODULE_CANDIDATES = [
  '',
  '.js',
  '.mjs',
  '.cjs',
  '.jsx',
  '.ts',
  '.tsx',
  '.json',
  '/index.js',
  '/index.mjs',
  '/index.jsx',
]

/** how many times each name is bound anywhere in the file (declarations, parameters, imports) */
function bindingCounts(/** @type {Node} */ ast) {
  /** @type {Map<string, number>} */
  const counts = new Map()
  const bump = (/** @type {Node | null} */ pattern) => {
    if (!pattern) return
    for (const [node, parent] of nodesOf(pattern))
      if (
        node.type === 'Identifier' &&
        !(parent?.type === 'Property' && parent.key === node && !parent.shorthand) &&
        !(parent?.type === 'MemberExpression' && parent.property === node && !parent.computed) &&
        !(parent?.type === 'AssignmentPattern' && parent.right === node)
      )
        counts.set(node.name, (counts.get(node.name) ?? 0) + 1)
  }
  for (const [node] of nodesOf(ast)) {
    if (node.type === 'VariableDeclarator') bump(node.id)
    else if (FUNCTION_TYPES.has(node.type)) {
      if (node.id) bump(node.id)
      for (const param of node.params) bump(param)
    } else if (node.type === 'ClassDeclaration' && node.id) bump(node.id)
    else if (node.type === 'CatchClause') bump(node.param)
    else if (node.type === 'ImportDeclaration') for (const spec of node.specifiers) bump(spec.local)
  }
  return counts
}

/**
 * The specifiers an import()/require() argument can be: a string, or — indexed by anything — every value of a `const`
 * object literal of strings bound once in this file (vite.config.js: `import(LOCAL_API_ROUTE_MODULES[prefix])`).
 * null when the argument cannot be enumerated.
 */
function enumerableSpecifiers(
  /** @type {Node | undefined} */ argument,
  /** @type {Node} */ ast,
  counts
) {
  if (!argument) return null
  if (argument.type === 'Literal' && typeof argument.value === 'string') return [argument.value]
  if (argument.type === 'TemplateLiteral' && argument.expressions.length === 0)
    return [argument.quasis[0].value.cooked ?? '']
  if (
    !(
      argument.type === 'MemberExpression' &&
      argument.computed &&
      argument.object.type === 'Identifier'
    )
  )
    return null
  const name = argument.object.name
  if (counts.get(name) !== 1) return null
  if (!readOnlyEverywhere(ast, name)) return null
  for (const [node, parent] of nodesOf(ast)) {
    if (
      node.type !== 'VariableDeclarator' ||
      !isIdentifier(node.id, name) ||
      parent?.type !== 'VariableDeclaration' ||
      parent.kind !== 'const' ||
      node.init?.type !== 'ObjectExpression'
    )
      continue
    const values = []
    for (const property of node.init.properties) {
      if (property.type !== 'Property') return null
      const value = property.value
      if (value.type === 'Literal' && typeof value.value === 'string') values.push(value.value)
      else if (value.type === 'TemplateLiteral' && value.expressions.length === 0)
        values.push(value.quasis[0].value.cooked ?? '')
      else return null
    }
    return values
  }
  return null
}

/**
 * Is `node` written to — the left side of an assignment, or anywhere inside a destructuring pattern that is
 * (`({ a: registry.a } = config)`, `[registry.a] = list`, `for (registry.a of list)` — Codex R17b Q2: only a direct
 * `registry.a = …` was seen)?
 */
function isWriteTarget(/** @type {Map<Node, Node | null>} */ parents, /** @type {Node} */ node) {
  let child = node
  let current = parents.get(node) ?? null
  while (current) {
    if (current.type === 'AssignmentExpression') return current.left === child
    if (current.type === 'ForOfStatement' || current.type === 'ForInStatement')
      return current.left === child
    const inPattern =
      current.type === 'ObjectPattern' ||
      current.type === 'ArrayPattern' ||
      current.type === 'RestElement' ||
      (current.type === 'AssignmentPattern' && current.left === child) ||
      (current.type === 'Property' &&
        current.value === child &&
        parents.get(current)?.type === 'ObjectPattern')
    if (!inPattern) return false
    child = current
    current = parents.get(current) ?? null
  }
  return false
}

/** what reading an object may pass it to without handing out a way to change it */
const OBJECT_READERS = new Set(['keys', 'values', 'entries', 'hasOwn', 'freeze', 'isFrozen'])

/**
 * `const` does not freeze the object (Codex R17 P2: a registry property reassigned after its initializer sent
 * `import(registry[key])` somewhere the gate never read). Every use of `name` must be a plain read — a member read that
 * is not assigned, updated or deleted, `Object.keys(name)` and kin, a spread, `for … in` — and the declaration is not
 * exported. Anything else (an alias, an argument, an export) could change it, so the values are not provable.
 */
function readOnlyEverywhere(/** @type {Node} */ ast, /** @type {string} */ name) {
  const parents = parentsOf(ast)
  for (const [node, parent] of nodesOf(ast)) {
    if (!isIdentifier(node, name)) continue
    if (parent?.type === 'VariableDeclarator' && parent.id === node) {
      if (parents.get(parents.get(parent) ?? null)?.type === 'ExportNamedDeclaration') return false
      continue
    }
    if (parent?.type === 'Property' && parent.key === node && !parent.computed && !parent.shorthand)
      continue
    if (parent?.type === 'MemberExpression' && parent.property === node && !parent.computed)
      continue
    if (parent?.type === 'MemberExpression' && parent.object === node) {
      const outer = parents.get(parent)
      if (isWriteTarget(parents, parent)) return false
      if (outer?.type === 'AssignmentExpression' && outer.left === parent) return false
      if (outer?.type === 'UpdateExpression') return false
      if (outer?.type === 'UnaryExpression' && outer.operator === 'delete') return false
      if (outer?.type === 'CallExpression' && outer.callee === parent) return false
      continue
    }
    if (
      parent?.type === 'CallExpression' &&
      parent.callee !== node &&
      parent.callee.type === 'MemberExpression' &&
      isIdentifier(parent.callee.object, 'Object') &&
      OBJECT_READERS.has(memberName(parent.callee) ?? '')
    )
      continue
    if (parent?.type === 'SpreadElement') continue
    if (parent?.type === 'ForInStatement' && parent.right === node) continue
    return false
  }
  return true
}

/**
 * Every module `ast` loads: static imports and re-exports, `import()`, and `require` — the global one or one made by
 * `createRequire` (including `req(req.resolve('<pkg>', …))`). `problems` are loads whose target cannot be read
 * statically: whatever they load could be where the name comes from.
 */
function moduleLoads(/** @type {string} */ file, /** @type {Node} */ ast) {
  /** @type {string[]} */
  const specs = []
  /** @type {string[]} */
  const problems = []
  const counts = bindingCounts(ast)
  const requireNames = new Set(counts.has('require') ? [] : ['require'])
  // Node's createRequire, by what the file imports — renamed or through a namespace (Codex R17b Q1: only the spelling
  // `createRequire` was recognised, so `import { createRequire as makeRequire }` loaded a module nothing read); a local
  // function that happens to be called createRequire is not it
  const factories = new Set()
  const namespaces = new Set()
  for (const [node] of nodesOf(ast))
    if (
      node.type === 'ImportDeclaration' &&
      ['module', 'node:module'].includes(String(node.source.value))
    )
      for (const spec of node.specifiers) {
        if (spec.type === 'ImportSpecifier' && keyName({ key: spec.imported }) === 'createRequire')
          factories.add(spec.local.name)
        else if (spec.type !== 'ImportSpecifier') namespaces.add(spec.local.name)
      }
  for (const [node] of nodesOf(ast))
    if (
      node.type === 'VariableDeclarator' &&
      node.id.type === 'Identifier' &&
      node.init?.type === 'CallExpression' &&
      ((node.init.callee.type === 'Identifier' && factories.has(node.init.callee.name)) ||
        (node.init.callee.type === 'MemberExpression' &&
          node.init.callee.object.type === 'Identifier' &&
          namespaces.has(node.init.callee.object.name) &&
          memberName(node.init.callee) === 'createRequire'))
    )
      requireNames.add(node.id.name)
  // a require handed on (an alias, an argument, a property) loads modules out of sight
  for (const [node, parent] of nodesOf(ast)) {
    if (node.type !== 'Identifier' || !requireNames.has(node.name) || node.name === 'require')
      continue
    if (parent?.type === 'VariableDeclarator' && parent.id === node) continue
    if (parent?.type === 'CallExpression' && parent.callee === node) continue
    if (
      parent?.type === 'MemberExpression' &&
      parent.object === node &&
      memberName(parent) === 'resolve'
    )
      continue
    if (parent?.type === 'MemberExpression' && parent.property === node && !parent.computed)
      continue
    if (parent?.type === 'Property' && parent.key === node && !parent.computed && !parent.shorthand)
      continue
    problems.push(
      `${file}:${node.loc.start.line} ${node.name}（require）被傳出或另外使用：證明不了它載入什麼`
    )
  }
  const take = (
    /** @type {Node} */ node,
    /** @type {Node | undefined} */ argument,
    /** @type {string} */ how
  ) => {
    let found = enumerableSpecifiers(argument, ast, counts)
    // `req(req.resolve('mime', { paths }))` loads what `req.resolve` names
    if (
      found === null &&
      argument?.type === 'CallExpression' &&
      argument.callee.type === 'MemberExpression' &&
      argument.callee.object.type === 'Identifier' &&
      requireNames.has(argument.callee.object.name) &&
      memberName(argument.callee) === 'resolve'
    )
      found = enumerableSpecifiers(argument.arguments[0], ast, counts)
    if (found === null)
      problems.push(
        `${file}:${node.loc.start.line} ${how} 的目標無法靜態列舉：證明不了它載入的模組沒有提供 screenshot 這個名字`
      )
    else specs.push(...found)
  }
  for (const [node] of nodesOf(ast)) {
    if (
      (node.type === 'ImportDeclaration' ||
        node.type === 'ExportAllDeclaration' ||
        node.type === 'ExportNamedDeclaration') &&
      node.source
    )
      specs.push(String(node.source.value))
    else if (node.type === 'ImportExpression') take(node, node.source, 'import()')
    else if (
      node.type === 'CallExpression' &&
      node.callee.type === 'Identifier' &&
      requireNames.has(node.callee.name)
    )
      take(node, node.arguments[0], `${node.callee.name}()`)
  }
  return { specs, problems }
}

/**
 * Where a specifier of `file` lands: an npm package / Node built-in (not followed), an asset, a tracked module, or why
 * it lands nowhere. A leading `/` is the repository root (the dev server's convention — `page.evaluate` imports
 * `/src/…`).
 * @returns {{ package: string } | { asset: string } | { module: string } | { why: string }}
 */
function resolveLoad(
  /** @type {string} */ file,
  /** @type {string} */ specifier,
  /** @type {(path: string) => boolean} */ isTracked
) {
  const bare = specifier.replace(/[?#].*$/su, '')
  if (/^node:/u.test(bare)) return { package: bare }
  if (/^[a-z][a-z0-9+.-]*:/iu.test(bare)) return { why: `URL 形式的載入（${specifier}）` }
  if (!bare.startsWith('.') && !bare.startsWith('/'))
    return {
      package: bare.startsWith('@') ? bare.split('/').slice(0, 2).join('/') : bare.split('/')[0],
    }
  const base = posix.normalize(
    bare.startsWith('/') ? bare.slice(1) : posix.join(posix.dirname(file), bare)
  )
  if (base === '..' || base.startsWith('../')) return { why: '指到 repository 外面' }
  if (ASSET_EXT.test(base)) return { asset: base }
  const hit = MODULE_CANDIDATES.map((suffix) => base + suffix).find(isTracked)
  return hit ? { module: hit } : { why: '解析不到受版控的檔' }
}

/** a JSON module imported by browser code: no key or value may be the name */
function jsonFindings(/** @type {string} */ file, /** @type {string} */ text) {
  let value
  try {
    value = JSON.parse(text)
  } catch (error) {
    return [
      `${file} 無法解析成 JSON（${/** @type {Error} */ (error).message}）：證明不了它沒有提供 screenshot 這個名字`,
    ]
  }
  const found = []
  const stack = [value]
  while (stack.length) {
    const item = stack.pop()
    if (item === 'screenshot')
      found.push(`${file} 的 JSON 值是字串 'screenshot'：之後被拿去取方法時看不到呼叫`)
    else if (item && typeof item === 'object')
      for (const [key, child] of Object.entries(item)) {
        if (key === 'screenshot')
          found.push(`${file} 的 JSON 有鍵 'screenshot'：之後被拿去取方法時看不到呼叫`)
        stack.push(child)
      }
  }
  return found
}

const FUNCTION_TYPES = new Set([
  'FunctionDeclaration',
  'FunctionExpression',
  'ArrowFunctionExpression',
])

/** each node's parent */
function parentsOf(/** @type {Node} */ ast) {
  /** @type {Map<Node, Node | null>} */
  const parents = new Map()
  for (const [node, parent] of nodesOf(ast)) parents.set(node, parent)
  return parents
}

/** the innermost function around `node`, or null at module level */
function enclosingFunction(
  /** @type {Map<Node, Node | null>} */ parents,
  /** @type {Node} */ node
) {
  let current = parents.get(node) ?? null
  while (current && !FUNCTION_TYPES.has(current.type)) current = parents.get(current) ?? null
  return current
}

/** Playwright entry points whose callback the runner awaits */
const AWAITED_TEST_CALLS = new Set([
  'skip',
  'only',
  'fixme',
  'fail',
  'beforeEach',
  'afterEach',
  'beforeAll',
  'afterAll',
])

/**
 * Is `call` awaited all the way up to a test (Codex R15b N1)? It must be the operand of `await`; the function around it
 * is either the callback of `test(…)` / `test.skip(…)` / a hook — with `test` imported from @playwright/test — or a
 * named function every one of whose calls in this file is, in turn, awaited the same way. Returns why not, or null.
 */
function awaitedUpToTest(
  /** @type {Node} */ ast,
  /** @type {Node} */ call,
  bindings,
  seen = new Set()
) {
  const parents = parentsOf(ast)
  if (parents.get(call)?.type !== 'AwaitExpression')
    return `第 ${call.loc.start.line} 行的呼叫沒有被 await`
  const fn = enclosingFunction(parents, call)
  if (!fn) return `第 ${call.loc.start.line} 行的呼叫不在任何函式裡`
  const owner = parents.get(fn)
  const testIsPlaywright = isTrustedImport(bindings, 'test', '@playwright/test')
  if (
    owner?.type === 'CallExpression' &&
    owner.arguments.at(-1) === fn &&
    testIsPlaywright &&
    (isIdentifier(owner.callee, 'test') ||
      (owner.callee.type === 'MemberExpression' &&
        isIdentifier(owner.callee.object, 'test') &&
        AWAITED_TEST_CALLS.has(memberName(owner.callee) ?? '')))
  )
    return null
  if (fn.type !== 'FunctionDeclaration' || !fn.id)
    return `第 ${call.loc.start.line} 行所在的函式不是 test 的回呼，也不是具名函式：證明不了有人等它`
  // `seen` is this path from the call upwards, not every function visited: one helper awaited from two places is two
  // paths, not a cycle (Codex R17 P3)
  if (seen.has(fn.id.name)) return `${fn.id.name} 遞迴呼叫自己：證明不了有人等它`
  const callers = callsTo(ast, fn.id.name)
  if (callers.length === 0) return `${fn.id.name} 沒有任何呼叫：證明不了 test 會等它`
  for (const caller of callers) {
    const why = awaitedUpToTest(ast, caller, bindings, new Set([...seen, fn.id.name]))
    if (why) return `${fn.id.name} 的呼叫：${why}`
  }
  return null
}

/** calls in `ast` whose callee is the identifier `name` */
const callsTo = (/** @type {Node} */ ast, /** @type {string} */ name) =>
  [...nodesOf(ast)]
    .map(([node]) => node)
    .filter(
      (node) =>
        node.type === 'CallExpression' &&
        node.callee.type === 'Identifier' &&
        node.callee.name === name
    )

const isIdentifier = (/** @type {Node | undefined} */ node, /** @type {string} */ name) =>
  node?.type === 'Identifier' && node.name === name

/** every Identifier named `name` used anywhere (reference or binding) */
const identifiersNamed = (/** @type {Node} */ ast, /** @type {string} */ name) =>
  [...nodesOf(ast)].map(([node]) => node).filter((node) => isIdentifier(node, name))

/**
 * The UX call passes the rows its wrapper received, untouched (Codex R15b N2: `nextRows: []` wrote an empty table and
 * nothing turned red). `nextRows` must be the first parameter of the function around the call and, inside that
 * function, appear nowhere else — no reassignment, no shadowing, no mutation. Returns why not, or null.
 */
function rowsPassedThrough(
  /** @type {Node} */ ast,
  /** @type {Node} */ call,
  /** @type {Node | undefined} */ value
) {
  if (!isIdentifier(value, 'nextRows')) return '值必須就是 nextRows'
  const fn = enclosingFunction(parentsOf(ast), call)
  const first = fn?.params[0]
  const param = first?.type === 'AssignmentPattern' ? first.left : first
  if (!isIdentifier(param, 'nextRows')) return '呼叫所在的函式第一個參數必須是 nextRows'
  const property = call.arguments[0].properties.find(
    (/** @type {Node} */ node) => node.type === 'Property' && keyName(node) === 'nextRows'
  )
  const allowed = new Set([param, property.key, property.value])
  const others = identifiersNamed(fn, 'nextRows').filter((node) => !allowed.has(node))
  if (others.length)
    return `函式裡另外動到 nextRows（第 ${others.map((node) => node.loc.start.line).join('、')} 行）`
  return null
}

/**
 * An object literal whose keys are exactly `expected` — only plain properties with static, distinct names, no spread
 * (Codex R13 M16: a spread after `save` replaced it while the first `save` still looked right).
 * @returns {Map<string, Node> | string} the values by key, or why the literal is not exactly that
 */
function exactLiteral(/** @type {Node | undefined} */ node, /** @type {string[]} */ expected) {
  if (node?.type !== 'ObjectExpression') return '不是物件字面值'
  const values = new Map()
  for (const property of node.properties) {
    if (property.type !== 'Property') return '含 spread'
    const name = keyName(property)
    if (name === null) return '含計算出來的鍵'
    if (values.has(name)) return `鍵 ${name} 重複`
    values.set(name, property.value)
  }
  const keys = [...values.keys()].sort()
  if (keys.join(',') !== [...expected].sort().join(','))
    return `鍵應恰好是 ${expected.join('、')}，實際是 ${keys.join('、') || '（空）'}`
  return values
}

/**
 * Rule 4: the two evidence consumers. Their logic now lives in support modules that tests EXECUTE
 * (heroPosterEvidence.mjs, uxMeasurementsReport.mjs — Codex R13 F4); the spec keeps one call, and this locks that call
 * and keeps the logic from growing back into the spec. Each returns the reasons the wiring is broken.
 * @type {Readonly<Record<string, { why: string, check: (file: string, ast: Node) => string[] }>>}
 */
export const CONSUMER_WIRING = Object.freeze({
  'tests/e2e/dashboardHeroPoster.spec.mjs': {
    why: 'hero poster：先比對 baseline，再無論如何拍下這次的實際圖（D2）',
    check(file, ast) {
      const problems = []
      if (!isTrustedImport(bindingsOf(file, ast), 'captureHeroPosterEvidence', HERO_MODULE))
        problems.push(
          `captureHeroPosterEvidence 不是從 ${HERO_MODULE} import 的那一個（或被重新宣告）`
        )
      const calls = callsTo(ast, 'captureHeroPosterEvidence')
      if (calls.length !== 1)
        problems.push(`captureHeroPosterEvidence 應恰好呼叫一次，實際 ${calls.length} 次`)
      else {
        const args = calls[0].arguments
        if (
          !(
            args.length === 3 &&
            args[0].type === 'Identifier' &&
            isIdentifier(args[1], 'testInfo') &&
            args[2].type === 'Identifier'
          )
        )
          problems.push('呼叫必須是 captureHeroPosterEvidence(<hero>, testInfo, <fileName>)')
        const why = awaitedUpToTest(ast, calls[0], bindingsOf(file, ast))
        if (why) problems.push(`captureHeroPosterEvidence 要一路被 await 到 test：${why}`)
      }
      for (const name of ['compareThenCapture', 'saveLocatorScreenshot'])
        if (identifiersNamed(ast, name).length)
          problems.push(`spec 自己用了 ${name}：比對與拍實際圖只在 ${HERO_MODULE} 做`)
      for (const [node] of nodesOf(ast))
        if (node.type === 'MemberExpression' && memberName(node) === 'toHaveScreenshot')
          problems.push(
            `第 ${node.loc.start.line} 行在 spec 裡自己比對 baseline（比對後必拍實際圖的步驟在 ${HERO_MODULE}）`
          )
      return problems
    },
  },
  'tests/e2e/uxSimulation.spec.mjs': {
    why: 'UX 量測：Markdown 寫到哪、截圖連結就以哪為基準（D3）',
    check(file, ast) {
      const problems = []
      if (!isTrustedImport(bindingsOf(file, ast), 'persistMeasurementRows', UX_REPORT_MODULE))
        problems.push(
          `persistMeasurementRows 不是從 ${UX_REPORT_MODULE} import 的那一個（或被重新宣告）`
        )
      const calls = callsTo(ast, 'persistMeasurementRows')
      if (calls.length !== 1)
        problems.push(`persistMeasurementRows 應恰好呼叫一次，實際 ${calls.length} 次`)
      else {
        const fields =
          calls[0].arguments.length === 1
            ? exactLiteral(calls[0].arguments[0], [
                'jsonPath',
                'markdownPath',
                'phase',
                'rootDir',
                'nextRows',
              ])
            : '參數不是單一物件'
        if (typeof fields === 'string') problems.push(`persistMeasurementRows 的參數${fields}`)
        else {
          if (!isIdentifier(fields.get('markdownPath'), 'UX21_RESULT_MD_PATH'))
            problems.push('markdownPath 必須是 UX21_RESULT_MD_PATH')
          if (!isIdentifier(fields.get('rootDir'), 'ROOT_DIR'))
            problems.push('rootDir 必須是 ROOT_DIR')
          if (!isIdentifier(fields.get('jsonPath'), 'UX21_RESULT_JSON_PATH'))
            problems.push('jsonPath 必須是 UX21_RESULT_JSON_PATH')
          if (!isIdentifier(fields.get('phase'), 'UX21_MEASUREMENT_PHASE'))
            problems.push('phase 必須是 UX21_MEASUREMENT_PHASE')
          const why = rowsPassedThrough(ast, calls[0], fields.get('nextRows'))
          if (why) problems.push(`nextRows 要原樣傳下包裝函式收到的列：${why}`)
        }
      }
      for (const name of ['measurementLink', 'renderMeasurementsMarkdown'])
        if (identifiersNamed(ast, name).length)
          problems.push(`spec 自己用了 ${name}：連結與表格只在 ${UX_REPORT_MODULE} 產生`)
      if (
        callsTo(ast, 'writeFileSync').some((node) =>
          isIdentifier(node.arguments[0], 'UX21_RESULT_MD_PATH')
        )
      )
        problems.push(`spec 自己寫 UX21_RESULT_MD_PATH：Markdown 只由 ${UX_REPORT_MODULE} 寫`)
      for (const [node] of nodesOf(ast)) {
        const text =
          node.type === 'Literal' && typeof node.value === 'string'
            ? node.value
            : node.type === 'TemplateElement'
              ? (node.value.cooked ?? node.value.raw)
              : ''
        if (text.includes('[shot]('))
          problems.push(
            `第 ${node.loc.start.line} 行自己組 [shot](…) 連結，沒經過 ${UX_REPORT_MODULE}`
          )
      }
      return problems
    },
  },
})

/** the modules evaluated before the wrapper exists, and the repo modules each may import (Node built-ins aside) */
export const BOOTSTRAP_IMPORTS = Object.freeze({
  [CHOKEPOINT_MODULE]: [GUARD_MODULE],
  [GUARD_MODULE]: [],
})

/** a module that can load others: the guard may not import it at all (Codex R23 N2) */
const LOADER_MODULES = new Set(['node:module', 'module'])

/**
 * Rule 5, the bootstrap boundary (Codex R21 F2, R23 N2/N3): what the chokepoint and the guard load is evaluated before the
 * wrapper exists. Both may import `node:` built-ins (and the chokepoint the guard), statically; neither may use import().
 * The guard may not load anything else at all — no `node:module`, no `require`, no `createRequire`, under any name.
 * The chokepoint's loader is allowed exactly where it does its job, and nowhere else: one
 * `const require = createRequire(import.meta.url)`, one `require.resolve('playwright-core/package.json')`, one
 * `require(join(coreDir, 'lib', 'client', file))`. Any other use of either name — an alias, another call, passing it on —
 * is red. Returns the problems.
 */
function bootstrapBoundary(/** @type {string} */ file, /** @type {Node} */ ast) {
  const allowed = BOOTSTRAP_IMPORTS[file]
  const isChokepoint = file === CHOKEPOINT_MODULE
  const problems = []
  const at = (/** @type {Node} */ node) => `${file}:${node.loc.start.line}`
  const parents = parentsOf(ast)
  for (const [node] of nodesOf(ast)) {
    if (
      (node.type === 'ImportDeclaration' ||
        node.type === 'ExportAllDeclaration' ||
        node.type === 'ExportNamedDeclaration') &&
      node.source
    ) {
      const specifier = String(node.source.value)
      if (LOADER_MODULES.has(specifier) && !isChokepoint) {
        problems.push(`${at(node)} 載入 '${specifier}'：guard 不准有載入別的模組的能力`)
        continue
      }
      if (specifier.startsWith('node:')) continue
      const target = specifier.startsWith('.')
        ? posix.normalize(importTarget(file, specifier))
        : specifier
      if (!allowed.includes(target))
        problems.push(
          `${at(node)} 在包裝之前就會載入 '${specifier}'：只准 node: 內建模組${allowed.length ? `與 ${allowed.join('、')}` : ''}`
        )
    } else if (node.type === 'ImportExpression')
      problems.push(`${at(node)} import() 在包裝前後都可能載入任何模組`)
    else if (!isChokepoint && isIdentifier(node, 'require'))
      problems.push(`${at(node)} require：guard 不准有載入別的模組的能力`)
  }
  if (!isChokepoint) return problems

  // the chokepoint: exactly the three loader uses, by binding (an import of createRequire under another name counts)
  const factoryNames = new Set()
  for (const [node] of nodesOf(ast))
    if (node.type === 'ImportDeclaration' && LOADER_MODULES.has(String(node.source.value)))
      for (const spec of node.specifiers) {
        if (spec.type === 'ImportSpecifier' && keyName({ key: spec.imported }) === 'createRequire')
          factoryNames.add(spec.local.name)
        else problems.push(`${at(spec)} 從 '${node.source.value}' 只准 import createRequire`)
      }
  let factoryCalls = 0
  let resolveCalls = 0
  let classLoads = 0
  for (const [node] of nodesOf(ast)) {
    if (node.type !== 'Identifier') continue
    const parent = parents.get(node)
    if (
      parent?.type === 'ImportSpecifier' ||
      (parent?.type === 'MemberExpression' && parent.property === node && !parent.computed)
    )
      continue
    if (parent?.type === 'Property' && parent.key === node && !parent.computed && !parent.shorthand)
      continue
    if (factoryNames.has(node.name)) {
      const declarator = parents.get(parent ?? node)
      const ok =
        parent?.type === 'CallExpression' &&
        parent.callee === node &&
        parent.arguments.length === 1 &&
        parent.arguments[0].type === 'MemberExpression' &&
        parent.arguments[0].object.type === 'MetaProperty' &&
        memberName(parent.arguments[0]) === 'url' &&
        declarator?.type === 'VariableDeclarator' &&
        isIdentifier(declarator.id, 'require')
      if (ok) factoryCalls += 1
      else
        problems.push(
          `${at(node)} ${node.name} 只准用在 const require = ${node.name}(import.meta.url)`
        )
      continue
    }
    if (node.name !== 'require') continue
    if (parent?.type === 'VariableDeclarator' && parent.id === node) continue
    const grand = parent ? parents.get(parent) : null
    if (
      parent?.type === 'MemberExpression' &&
      parent.object === node &&
      memberName(parent) === 'resolve' &&
      grand?.type === 'CallExpression' &&
      grand.callee === parent &&
      grand.arguments.length === 1 &&
      staticName(grand.arguments[0]) === 'playwright-core/package.json'
    ) {
      resolveCalls += 1
      continue
    }
    const arg =
      parent?.type === 'CallExpression' && parent.callee === node ? parent.arguments[0] : null
    if (
      arg &&
      parent.arguments.length === 1 &&
      arg.type === 'CallExpression' &&
      isIdentifier(arg.callee, 'join') &&
      arg.arguments.length === 4 &&
      isIdentifier(arg.arguments[0], 'coreDir') &&
      staticName(arg.arguments[1]) === 'lib' &&
      staticName(arg.arguments[2]) === 'client' &&
      isIdentifier(arg.arguments[3], 'file')
    ) {
      classLoads += 1
      continue
    }
    problems.push(
      `${at(node)} require 只准用在 require.resolve('playwright-core/package.json') 與 require(join(coreDir, 'lib', 'client', file))`
    )
  }
  for (const [what, count] of [
    ['const require = createRequire(import.meta.url)', factoryCalls],
    ["require.resolve('playwright-core/package.json')", resolveCalls],
    ["require(join(coreDir, 'lib', 'client', file))", classLoads],
  ])
    if (count !== 1) problems.push(`${file} 的 ${what} 應恰好一處，實際 ${count} 處`)
  return problems
}

/**
 * Rule 5: the config's first import is exactly `import '<…>/screenshotChokepoint.mjs'` (no bindings — it runs for its
 * effect), resolving to CHOKEPOINT_MODULE. Returns why not, or null.
 */
function chokepointWiring(/** @type {string} */ file, /** @type {Node} */ ast) {
  const first = ast.body.find((/** @type {Node} */ node) => node.type === 'ImportDeclaration')
  if (!first) return '沒有任何 import'
  const target = posix.normalize(importTarget(file, String(first.source.value)))
  if (target !== CHOKEPOINT_MODULE || first.specifiers.length !== 0)
    return `第一個 import 是 '${first.source.value}'，必須是單純的 import '${posix.relative(posix.dirname(file), CHOKEPOINT_MODULE)}'`
  const before = ast.body.slice(0, ast.body.indexOf(first))
  if (before.length) return `第一個 import 之前還有程式（第 ${before[0].loc.start.line} 行）`
  return null
}

/**
 * @param {{ path: string, text: string }[]} files repo-relative paths with content (the tracked test sources, and
 *   every tracked Playwright config)
 * @param {{ isTracked?: (path: string) => boolean, read?: (path: string) => string }} [repo] how to find and read the
 *   other modules browser code imports; defaults to `files` alone, so a fixture lists every module it imports
 * @returns {{ violations: string[], scanned: number, guarded: number, reached: number, packages: string[], direct: string[] }}
 */
export function scanFiles(files, repo = {}) {
  /** @type {string[]} */
  const violations = []
  const seen = new Set()
  let scanned = 0
  let guarded = 0
  const byPath = new Map(files.map((file) => [file.path, file.text]))
  const isTracked = repo.isTracked ?? ((/** @type {string} */ path) => byPath.has(path))
  const read = repo.read ?? ((/** @type {string} */ path) => byPath.get(path) ?? '')
  const isRoot = (/** @type {string} */ path) =>
    BROWSER_ROOTS.some((root) => path.startsWith(root)) && SOURCE_EXT.test(path)
  /** modules reached from the browser roots, outside them */
  const reached = new Set()
  /** @type {string[]} */
  const queue = []
  const packages = new Set()
  const follow = (/** @type {string} */ file, /** @type {Node} */ ast) => {
    const loads = moduleLoads(file, ast)
    violations.push(...loads.problems)
    for (const specifier of loads.specs) {
      const target = resolveLoad(file, specifier, isTracked)
      if ('package' in target) packages.add(target.package)
      else if ('why' in target)
        violations.push(
          `${file} 載入 '${specifier}'：${target.why}——證明不了它沒有提供 screenshot 這個名字`
        )
      else if (
        'module' in target &&
        target.module !== CHOKEPOINT_MODULE &&
        !isRoot(target.module) &&
        !reached.has(target.module)
      ) {
        reached.add(target.module)
        queue.push(target.module)
      }
    }
  }
  let configs = 0
  let chokepointSeen = false
  for (const { path: file, text } of files) {
    // the chokepoint is the one module that must touch the method, the name and Playwright's own files to wrap them;
    // rule 3 is about everyone else (its behaviour: tests/scripts/screenshot-chokepoint.test.js and the witness)
    if (Object.hasOwn(BOOTSTRAP_IMPORTS, file)) {
      try {
        violations.push(...bootstrapBoundary(file, parse(file, text)))
      } catch (error) {
        violations.push(
          `${file} 無法解析（${/** @type {Error} */ (error).message}）：證明不了它在包裝前不載入別的模組`
        )
      }
    }
    if (file === CHOKEPOINT_MODULE) {
      chokepointSeen = true
      seen.add(file)
      scanned += 1
      continue
    }
    if (PLAYWRIGHT_CONFIG.test(file)) {
      configs += 1
      let why
      try {
        why = chokepointWiring(file, parse(file, text))
      } catch (error) {
        why = `無法解析（${/** @type {Error} */ (error).message}）`
      }
      if (why)
        violations.push(`${file}（Playwright 設定檔）沒有先載入 ${CHOKEPOINT_MODULE}：${why}`)
    }
    if (!file.startsWith('tests/') || !SOURCE_EXT.test(file)) continue
    scanned += 1
    seen.add(file)
    const lines = text.split('\n')
    if (!Object.hasOwn(NAME_ALLOWED, file)) {
      lines.forEach((raw, index) => {
        if (raw.includes(BASELINE_TREE))
          violations.push(
            `${file}:${index + 1} 把路徑指進比對基準樹 ${BASELINE_TREE}：${raw.trim()}`
          )
        if (raw.includes(RETIRED_ENV))
          violations.push(`${file}:${index + 1} 讀已退役的 ${RETIRED_ENV}：${raw.trim()}`)
      })
    }
    if (!BROWSER_ROOTS.some((root) => file.startsWith(root))) continue
    let ast
    try {
      ast = parse(file, text)
    } catch (error) {
      violations.push(
        `${file} 無法解析（${/** @type {Error} */ (error).message}）：證明不了它的 .screenshot 安全`
      )
      continue
    }
    const found = screenshotFindings(file, ast)
    violations.push(...found.violations)
    guarded += found.guarded
    if (Object.hasOwn(CONSUMER_WIRING, file))
      for (const problem of CONSUMER_WIRING[file].check(file, ast))
        violations.push(`${file} 接線壞了（${CONSUMER_WIRING[file].why}）：${problem}`)
    follow(file, ast)
  }
  // every repo module the browser code imports, transitively (Codex R15b N3)
  while (queue.length) {
    const file = /** @type {string} */ (queue.shift())
    const text = read(file)
    if (file.endsWith('.json')) {
      violations.push(...jsonFindings(file, text))
      continue
    }
    if (!SOURCE_EXT.test(file)) {
      violations.push(
        `${file} 被瀏覽器程式載入，但不是程式、JSON 或靜態資源：證明不了它沒有提供 screenshot 這個名字`
      )
      continue
    }
    let ast
    try {
      ast = parse(file, text)
    } catch (error) {
      violations.push(
        `${file}（被瀏覽器程式 import）無法解析（${/** @type {Error} */ (error).message}）：證明不了它沒有提供 screenshot 這個名字`
      )
      continue
    }
    const found = screenshotFindings(file, ast)
    violations.push(...found.violations)
    guarded += found.guarded
    follow(file, ast)
  }
  if (configs === 0)
    violations.push('找不到任何受版控的 Playwright 設定檔：chokepoint 的接線沒有對象可查')
  if (!chokepointSeen)
    violations.push(`${CHOKEPOINT_MODULE} 不存在：設定檔接的 chokepoint 沒有實體`)
  for (const [file, writer] of Object.entries(CLOSURE_WRITERS))
    if (!reached.has(file))
      violations.push(
        `CLOSURE_WRITERS 的 ${file} 沒有被瀏覽器程式 import（${writer.function}）：把它從宣告移除`
      )
  for (const [file, site] of Object.entries(COMPUTED_CALL_SITES))
    if (!reached.has(file))
      violations.push(
        `COMPUTED_CALL_SITES 的 ${file} 沒有被瀏覽器程式 import（${site.object}）：把它從宣告移除`
      )
  for (const file of Object.keys(NAME_ALLOWED))
    if (!seen.has(file)) violations.push(`NAME_ALLOWED 的 ${file} 不存在：把它從豁免移除`)
  for (const file of Object.keys(CONSUMER_WIRING))
    if (!seen.has(file))
      violations.push(`CONSUMER_WIRING 的 ${file} 不存在：consumer 被搬走就要更新這張表`)
  return {
    violations,
    scanned,
    guarded,
    configs,
    reached: reached.size,
    packages: [...packages].sort(),
  }
}

function trackedFiles() {
  return execFileSync('git', ['ls-files', '-z'], { encoding: 'utf8' }).split('\0').filter(Boolean)
}

function main() {
  const tracked = new Set(trackedFiles())
  const files = [...tracked]
    .filter(
      (file) => (file.startsWith('tests/') && SOURCE_EXT.test(file)) || PLAYWRIGHT_CONFIG.test(file)
    )
    .map((file) => ({ path: file, text: readFileSync(file, 'utf8') }))
  const { violations, scanned, guarded, configs, reached, packages } = scanFiles(files, {
    isTracked: (path) => tracked.has(path),
    read: (path) => readFileSync(path, 'utf8'),
  })
  if (violations.length) {
    console.error(`${LABEL} ${violations.length} 個違規：`)
    for (const line of violations) console.error(`  - ${line}`)
    process.exit(1)
  }
  console.log(
    `${LABEL} OK · ${scanned} tracked test sources · ${guarded} path-writing .screenshot calls, all through ${GUARD_NAME}(…) · ${Object.keys(CONSUMER_WIRING).length} consumer wirings intact · ${configs} Playwright configs load the screenshot chokepoint first · ${reached} repo modules imported by browser code checked under rule 3 (${packages.length} npm packages / Node built-ins not followed)`
  )
  console.log(
    `${LABEL} declared, counted not judged: ${[
      ...Object.entries(CLOSURE_WRITERS).map(
        ([file, writer]) => `${file} ${writer.function}() .screenshot ×${writer.calls}`
      ),
      ...Object.entries(COMPUTED_CALL_SITES).map(
        ([file, site]) => `${file} ${site.object}[…](…) ×${site.calls}`
      ),
    ].join(', ')}`
  )
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) main()
