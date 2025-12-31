// @ts-check
/**
 * check:news-empty-reason-copy — #1081 / #1084 class gate (鐵律 11; Codex R6–R18 on #1112).
 *
 * BOUNDARY MODEL (Codex R16, 鐵律 16 D3: the allowed-use / value-flow models were
 * pierced by an ordinary JavaScript shape on four consecutive rounds — a laundering
 * gate over general value flow is not a closure). The news `emptyReason → sentence`
 * mapping has ONE authority, `src/lib/newsEmptyReasonCopy.js`, and that module also
 * holds the BOUNDARY ADAPTER where a raw reason turns into a sentence (the news-feed
 * coverage payload). The holdings drawer has no news coverage in production and no
 * adapter (#1128).
 *
 * The invariant this gate proves is NAME-BASED (Codex R18 / R20): no module under
 * `src/` other than the authority NAMES a news reason, and the authority's export
 * surface does not drift. It does NOT prove that a raw reason never enters a
 * component — `NewsPanel` fetches the raw-bearing coverage payload and hands it to
 * the adapter in-component; what it cannot do is name, branch on, or map the field.
 * It does NOT prove the authority cannot hand a raw value out by another road (a
 * global, a shared mutable object, a callback it is given — Codex R20 ran all three at
 * PASS 0). Reflection (`Object.entries(row).find(([k]) => k.endsWith('Reason'))`) reads
 * a field without ever writing its name. Those are the stated residuals of a
 * name-based gate and stay open with it: moving the adapter upstream of the component
 * (#1128 does this for the drawer) shrinks how far the raw payload travels, but it
 * does not stop the authority from writing a global / a shared object / a callback,
 * and this gate does not see the stated reflection probe (Codex R18: PASS 0). Findings —
 *
 *   `raw-reason` — the identifier `emptyReason` / `newsEmptyReason` / `emptyReasonByCode`
 *     in any position (declaration, parameter, read, JSX prop name), a `.emptyReason` /
 *     `.newsEmptyReason` member (dot or `['…']`), an object-literal or destructuring key
 *     of that name, or the bare string `'emptyReason'` / `'newsEmptyReason'`;
 *   `inline-sentence` — one of the authority's sentences carried inline, also when split
 *     across `+` chains, template quasis or `[...].join('')`;
 *   `authority-surface` — the authority's named-export surface differs from
 *     `AUTHORITY_EXPORTS` (an export added, removed or renamed; a default export; an
 *     `export *` / re-export), or the authority module is missing or unparseable. The
 *     authority is the one module that may name the reason, so its public surface is
 *     pinned: a helper that hands the raw reason out under a neutral name is an export
 *     it does not have (Codex R18 probe — `newsStateForDetail` + a component-local
 *     table walked through the old whole-file skip at PASS 0). Pinned NAMES, nothing
 *     more: see the residuals above;
 *   `parse-error` — a module espree cannot parse (fail closed).
 *
 * Nothing is inferred about value flow: the gate refuses the names in
 * `REASON_IDENTIFIERS` / `REASON_KEYS` (and the authority's sentences) wherever they
 * are written outside the authority, and pins the authority's export names — nothing
 * else. A value that leaves the authority by a residual road can be given any neutral
 * name without this gate noticing; that is what "name-based" means.
 *
 * Daily-report class (#1122) has a second authority. Producers retain their
 * exact binding receipts; HoldingsPanel may only forward its raw parameter to
 * the imported formatter. Daily reason literals and full subline sentences may
 * not appear outside the authority/producers. This remains a name-based gate;
 * general value flow and reflection are not inferred.
 *
 * Usage: node scripts/check-news-empty-reason-copy.mjs [--root <dir>]
 */
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import * as espree from 'espree'

const CJK = /[㐀-鿿]/u
export const AUTHORITY = 'src/lib/newsEmptyReasonCopy.js'
export const DAILY_AUTHORITY = 'src/lib/dailyReportEmptyReasonCopy.js'
export const DAILY_AUTHORITY_EXPORTS = Object.freeze([
  'DAILY_REPORT_EMPTY_REASON_COPY',
  'getDailyReportEmptyReasonCopy',
])
const SCAN_ROOT = 'src'
const REASON_KEYS = new Set(['emptyReason', 'newsEmptyReason'])
const REASON_IDENTIFIERS = new Set(['emptyReason', 'newsEmptyReason', 'emptyReasonByCode'])
/** The authority's exact named-export surface (Codex R18); any drift is `authority-surface`. */
export const AUTHORITY_EXPORTS = Object.freeze([
  'NEWS_EMPTY_REASON_COPY',
  'NEWS_EMPTY_REASONS',
  'renderNewsEmptyReasonUnknownCopy',
  'getNewsEmptyReasonCopy',
  'newsEmptyCopyByCodeFromCoverage',
])
/**
 * Daily-report sibling class (#1122): exact file → exact bindings.
 *   members      — the reason may be read as `<name>.emptyReason` ONLY where `<name>` is
 *                  bound as a function parameter of the file and nowhere else
 *   declarations — the reason may be read as `<name>.emptyReason` ONLY where `<name>` has
 *                  exactly one binding in the file: a `const` whose initialiser is
 *                  `<memo>(() => <callee>(…), …)`, with `<memo>` imported exactly once from
 *                  `<memoSource>`, `<callee>` imported exactly once from `<source>`, and no
 *                  other binding of either name anywhere in the file
 *   identifiers  — a named identifier of the daily reason the file may use
 *   keys         — the file is a daily-only producer and may write / destructure the key
 */
export const SIBLING_REASON_BINDINGS = new Map([
  // the daily hook reads the daily freshness result it composed itself, so the exemption
  // is pinned to the one declaration that composes it (Codex R18: a loose name is a
  // spelling exemption — a same-file shadow rode it to PASS 0)
  [
    'src/hooks/usePortfolioPanelsContextComposer.js',
    {
      members: [],
      declarations: {
        holdingsDailyReportFreshness: {
          memo: 'useMemo',
          memoSource: 'react',
          callee: 'resolveRuntimeDailyReportFreshness',
          source: '../lib/dailyReportRuntimeSelection.js',
        },
      },
      identifiers: [],
      keys: false,
    },
  ],
  // the generic freshness result and the daily runtime selection PRODUCE the daily field
  ['src/lib/freshnessResult.js', { members: [], identifiers: ['emptyReason'], keys: true }],
  ['src/lib/dailyReportRuntimeSelection.js', { members: [], identifiers: [], keys: true }],
])

/**
 * Render each sentence with a single-space name and keep the name-free tail
 * (everything after the last space) as the fingerprint.
 * @param {Record<string, (name: string) => string>} table
 * @param {((name: string) => string) | undefined} [unknownRender] the fail-closed
 *   unknown sentence, fingerprinted the same way under the reason `<unknown>`
 */
export function sentencesFromTable(table, unknownRender) {
  const entries = Object.entries(table)
  if (typeof unknownRender === 'function') entries.push(['<unknown>', unknownRender])
  return entries.map(([reason, render]) => {
    const rendered = render(' ')
    const tail = rendered.split(' ').pop() || rendered
    return { reason, fingerprint: tail.trim() }
  })
}

async function loadTableSentences(root) {
  const mod = await import(pathToFileURL(path.join(root, AUTHORITY)).href)
  return sentencesFromTable(mod.NEWS_EMPTY_REASON_COPY, mod.renderNewsEmptyReasonUnknownCopy)
}

function listFiles(root) {
  const out = []
  const walk = (dir) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name)
      if (entry.isDirectory()) walk(full)
      else if (/\.(jsx?|mjs)$/u.test(entry.name) && !/\.test\./u.test(entry.name)) out.push(full)
    }
  }
  if (fs.existsSync(root)) walk(root)
  return out.sort()
}

function parse(source) {
  return espree.parse(source, {
    ecmaVersion: 'latest',
    sourceType: 'module',
    ecmaFeatures: { jsx: true },
    loc: true,
    range: true,
  })
}

function* childNodes(node) {
  for (const key of Object.keys(node)) {
    if (key === 'loc' || key === 'range' || key === 'parent' || key.startsWith('__')) continue
    const value = node[key]
    if (Array.isArray(value)) {
      for (const item of value) if (item && typeof item.type === 'string') yield item
    } else if (value && typeof value.type === 'string') {
      yield value
    }
  }
}

function walk(node, visit) {
  visit(node)
  for (const child of childNodes(node)) walk(child, visit)
}

function propertyName(node) {
  if (!node) return null
  if (node.type === 'Identifier') return node.name
  if (node.type === 'Literal' && typeof node.value === 'string') return node.value
  return null
}

function* patternBindings(node) {
  if (!node) return
  switch (node.type) {
    case 'Identifier':
      yield node.name
      return
    case 'AssignmentPattern':
      yield* patternBindings(node.left)
      return
    case 'RestElement':
      yield* patternBindings(node.argument)
      return
    case 'ObjectPattern':
      for (const prop of node.properties) {
        yield* patternBindings(prop.type === 'Property' ? prop.value : prop)
      }
      return
    case 'ArrayPattern':
      for (const element of node.elements) yield* patternBindings(element)
      return
    default:
      return
  }
}

const FUNCTION_TYPES = new Set([
  'FunctionDeclaration',
  'FunctionExpression',
  'ArrowFunctionExpression',
])

/** Every binding of every name in a module, by kind (parameter / declarator / import / …). */
function collectBindings(ast) {
  /** @type {Map<string, Array<{ kind: string, node: any }>>} */
  const bindings = new Map()
  const add = (name, kind, node) => {
    if (!bindings.has(name)) bindings.set(name, [])
    bindings.get(name).push({ kind, node })
  }
  walk(ast, (n) => {
    if (FUNCTION_TYPES.has(n.type)) {
      for (const p of n.params) for (const name of patternBindings(p)) add(name, 'param', n)
      // a NAMED function expression binds its name inside its own body (Codex R20: it
      // resolved a same-name read to the function object, gate PASS 0)
      if ((n.type === 'FunctionDeclaration' || n.type === 'FunctionExpression') && n.id)
        add(n.id.name, n.type === 'FunctionDeclaration' ? 'function' : 'function-name', n)
    }
    if (n.type === 'VariableDeclarator')
      for (const name of patternBindings(n.id)) add(name, 'declarator', n)
    if (n.type === 'AssignmentExpression')
      for (const name of patternBindings(n.left)) add(name, 'assignment', n)
    // same for a named class expression (Codex R20)
    if ((n.type === 'ClassDeclaration' || n.type === 'ClassExpression') && n.id)
      add(n.id.name, n.type === 'ClassDeclaration' ? 'class' : 'class-name', n)
    if (n.type === 'CatchClause' && n.param)
      for (const name of patternBindings(n.param)) add(name, 'catch', n)
    if (n.type === 'ImportDeclaration')
      for (const spec of n.specifiers) add(spec.local.name, 'import', { declaration: n, spec })
  })
  return bindings
}

/** `local` is bound exactly once in the module: `import { local } from '<source>'`. */
function importedExactlyOnce(bindings, local, source) {
  const all = bindings.get(local) || []
  if (all.length !== 1 || all[0].kind !== 'import') return false
  const { declaration, spec } = all[0].node
  return (
    spec.type === 'ImportSpecifier' &&
    propertyName(spec.imported) === local &&
    declaration.source.value === source
  )
}

/**
 * `name` has exactly one binding in the module and it is
 * `const name = <memo>(() => <callee>(…), …)` with both callees imported exactly once.
 */
function declarationMatchesContract(bindings, name, contract) {
  const all = bindings.get(name) || []
  if (all.length !== 1 || all[0].kind !== 'declarator') return false
  const declarator = all[0].node
  if (declarator.id.type !== 'Identifier' || declarator.__parent?.kind !== 'const') return false
  const init = declarator.init
  if (
    !init ||
    init.type !== 'CallExpression' ||
    init.callee.type !== 'Identifier' ||
    init.callee.name !== contract.memo
  )
    return false
  const [fn] = init.arguments
  if (!fn || fn.type !== 'ArrowFunctionExpression' || !fn.expression) return false
  const call = fn.body
  if (
    call.type !== 'CallExpression' ||
    call.callee.type !== 'Identifier' ||
    call.callee.name !== contract.callee
  )
    return false
  return (
    importedExactlyOnce(bindings, contract.memo, contract.memoSource) &&
    importedExactlyOnce(bindings, contract.callee, contract.source)
  )
}

/**
 * The sibling exemption resolved for one file: which member objects are bound ONLY as
 * function parameters (a local binding of the same name anywhere in the file voids it),
 * or by the single pinned declaration of the manifest (any other binding voids it).
 * Needs parent pointers (`__parent`) on the AST.
 */
function siblingExemption(ast, rel) {
  const entry = SIBLING_REASON_BINDINGS.get(rel)
  if (!entry) return { members: new Set(), identifiers: new Set(), keys: false }
  const bindings = collectBindings(ast)
  const members = new Set()
  for (const name of entry.members) {
    const all = bindings.get(name) || []
    if (all.length > 0 && all.every((b) => b.kind === 'param')) members.add(name)
  }
  for (const [name, contract] of Object.entries(entry.declarations || {}))
    if (declarationMatchesContract(bindings, name, contract)) members.add(name)
  return { members, identifiers: new Set(entry.identifiers), keys: Boolean(entry.keys) }
}

/**
 * The authority's export surface against `AUTHORITY_EXPORTS`: every drift is a finding
 * (`{ line, kind: 'authority-surface', match }`).
 */
export function authoritySurfaceFindings(ast, exportNames = AUTHORITY_EXPORTS) {
  const findings = []
  const exported = []
  for (const node of ast.body) {
    if (node.type === 'ExportAllDeclaration') {
      findings.push({ line: node.loc.start.line, match: 'export * re-export' })
    } else if (node.type === 'ExportDefaultDeclaration') {
      findings.push({ line: node.loc.start.line, match: 'default export' })
    } else if (node.type === 'ExportNamedDeclaration') {
      if (node.source) {
        findings.push({ line: node.loc.start.line, match: `re-export from ${node.source.value}` })
        continue
      }
      const decl = node.declaration
      if (decl?.type === 'VariableDeclaration') {
        for (const d of decl.declarations)
          for (const name of patternBindings(d.id)) exported.push({ name, line: d.loc.start.line })
      } else if (decl?.id) {
        exported.push({ name: decl.id.name, line: decl.loc.start.line })
      }
      for (const spec of node.specifiers)
        exported.push({ name: propertyName(spec.exported), line: spec.loc.start.line })
    }
  }
  const expected = new Set(exportNames)
  for (const { name, line } of exported)
    if (!expected.has(name)) findings.push({ line, match: `unexpected export ${name}` })
  const names = new Set(exported.map((e) => e.name))
  for (const name of exportNames)
    if (!names.has(name)) findings.push({ line: 1, match: `missing export ${name}` })
  return findings.map((f) => ({ ...f, kind: 'authority-surface' }))
}

/**
 * @param {string} root
 * @param {{ table?: Record<string, (name: string) => string>, unknownCopy?: (name: string) => string, dailyTable?: Record<string, string> }} [options]
 *   inject the authority table (tests); by default it is imported from the root
 */
export async function scanNewsEmptyReasonCopy(root, { table, unknownCopy, dailyTable } = {}) {
  const findings = []
  const loadFinding = (file, error) =>
    findings.push({
      file,
      line: 1,
      kind: 'authority-surface',
      match: `authority load failed: ${String(error?.message || error).slice(0, 100)}`,
    })
  let sentences = []
  try {
    sentences = table ? sentencesFromTable(table, unknownCopy) : await loadTableSentences(root)
  } catch (error) {
    loadFinding(AUTHORITY, error)
  }
  let dailySentences = []
  try {
    const dailyCopy =
      dailyTable ||
      (await import(pathToFileURL(path.join(root, DAILY_AUTHORITY)).href))
        .DAILY_REPORT_EMPTY_REASON_COPY
    dailySentences = Object.values(dailyCopy)
  } catch (error) {
    loadFinding(DAILY_AUTHORITY, error)
  }
  const seen = new Set()
  const push = (rel, node, kind, match) => {
    const line = node.loc.start.line
    const key = `${rel}:${line}:${kind}`
    if (seen.has(key)) return
    seen.add(key)
    findings.push({ file: rel, line, kind, match })
  }
  const parseFinding = (rel, error) => ({
    file: rel,
    line: error?.lineNumber || 1,
    kind: 'parse-error',
    match: String(error?.message || error).slice(0, 120),
  })
  // the authority may name the reason; its export surface may not drift (Codex R18)
  for (const [authority, exports] of [
    [AUTHORITY, AUTHORITY_EXPORTS],
    [DAILY_AUTHORITY, DAILY_AUTHORITY_EXPORTS],
  ]) {
    const authorityFull = path.join(root, authority)
    if (!fs.existsSync(authorityFull)) {
      findings.push({
        file: authority,
        line: 1,
        kind: 'authority-surface',
        match: 'authority module missing',
      })
    } else {
      try {
        for (const f of authoritySurfaceFindings(
          parse(fs.readFileSync(authorityFull, 'utf8')),
          exports
        ))
          findings.push({ file: authority, ...f })
      } catch (error) {
        findings.push(parseFinding(authority, error))
      }
    }
  }
  for (const full of listFiles(path.join(root, SCAN_ROOT))) {
    const rel = path.relative(root, full)
    if (rel === AUTHORITY || rel === DAILY_AUTHORITY) continue
    const source = fs.readFileSync(full, 'utf8')
    let ast
    try {
      ast = parse(source)
    } catch (error) {
      findings.push(parseFinding(rel, error))
      continue
    }
    // parent pointers (a member property / object key / declarator is judged with its parent)
    walk(ast, (n) => {
      for (const child of childNodes(n)) child.__parent = n
    })
    const exempt = siblingExemption(ast, rel)
    const bindings = collectBindings(ast)
    // Only the actual formatter's argument may forward the daily raw parameter.
    const forwardsDailyParameter = (n, name) => {
      if (rel !== 'src/components/holdings/HoldingsPanel.jsx') return false
      const all = bindings.get(name) || []
      if (all.length !== 1 || all[0].kind !== 'param') return false
      if (
        !importedExactlyOnce(
          bindings,
          'getDailyReportEmptyReasonCopy',
          '../../lib/dailyReportEmptyReasonCopy.js'
        )
      )
        return false
      const property = n.__parent
      const object = property?.__parent
      const call = object?.__parent
      const names =
        object?.properties?.map((p) =>
          p.type === 'Property' && !p.computed ? propertyName(p.key) : null
        ) || []
      const safeObject =
        object?.type === 'ObjectExpression' &&
        names.every(Boolean) &&
        new Set(names).size === names.length &&
        ['dailyReportEmptyReason', 'dailyReportFreshness'].every((key) =>
          object.properties.some(
            (p) =>
              propertyName(p.key) === key && p.value.type === 'Identifier' && p.value.name === key
          )
        )
      return (
        safeObject &&
        property?.type === 'Property' &&
        property.value === n &&
        propertyName(property.key) === name &&
        object?.type === 'ObjectExpression' &&
        call?.type === 'CallExpression' &&
        call.arguments[0] === object &&
        call.callee.type === 'Identifier' &&
        call.callee.name === 'getDailyReportEmptyReasonCopy'
      )
    }
    const snippet = (node) =>
      source.slice(node.range[0], node.range[1]).replace(/\s+/gu, ' ').slice(0, 120)
    walk(ast, (n) => {
      const parent = n.__parent
      const dailyName = 'dailyReportEmptyReason'
      const parameterProperty =
        n.type === 'Identifier' && n.name === dailyName
          ? parent?.type === 'AssignmentPattern'
            ? parent.__parent
            : parent
          : null
      const pattern = parameterProperty?.__parent
      const value = parameterProperty?.value
      const parameter =
        rel === 'src/components/holdings/HoldingsPanel.jsx' &&
        parameterProperty?.type === 'Property' &&
        !parameterProperty.computed &&
        propertyName(parameterProperty.key) === dailyName &&
        pattern?.type === 'ObjectPattern' &&
        FUNCTION_TYPES.has(pattern.__parent?.type) &&
        pattern.__parent.params.includes(pattern) &&
        ((value?.type === 'Identifier' && value.name === dailyName) ||
          (value?.type === 'AssignmentPattern' &&
            value.left.type === 'Identifier' &&
            value.left.name === dailyName &&
            value.right.type === 'Literal' &&
            value.right.value === null))
      const composerKey =
        rel === 'src/hooks/usePortfolioPanelsContextComposer.js' &&
        n.type === 'Identifier' &&
        n.name === dailyName &&
        parent?.type === 'Property' &&
        parent.key === n &&
        parent.value.type === 'MemberExpression' &&
        !parent.value.computed &&
        propertyName(parent.value.property) === 'emptyReason' &&
        parent.value.object.type === 'Identifier' &&
        exempt.members.has(parent.value.object.name)
      const callKey =
        parent?.type === 'Property' &&
        parent.key === n &&
        parent.value !== n &&
        parent.value.type === 'Identifier' &&
        forwardsDailyParameter(parent.value, dailyName)
      if (
        n.type === 'Identifier' &&
        n.name === dailyName &&
        !parameter &&
        !composerKey &&
        !callKey &&
        !forwardsDailyParameter(n, dailyName)
      )
        push(rel, n, 'raw-reason', `daily identifier ${dailyName}`)
      if (n.type === 'JSXIdentifier' && n.name === dailyName)
        push(rel, n, 'raw-reason', `daily prop ${dailyName}`)
      if (n.type === 'MemberExpression' && propertyName(n.property) === dailyName)
        push(rel, n, 'raw-reason', `daily member ${dailyName}`)
      if (n.type === 'Literal' && n.value === dailyName)
        push(rel, n, 'raw-reason', `daily string ${dailyName}`)
      // Workflow retry outcome is a distinct non-render status, not freshness copy.
      const retrySkip =
        rel === 'src/hooks/useDailyAnalysisWorkflow.js' &&
        n.value === 'no-report' &&
        parent?.type === 'Property' &&
        propertyName(parent.key) === 'reason' &&
        parent.__parent?.type === 'ObjectExpression' &&
        parent.__parent.properties.some(
          (p) =>
            p.type === 'Property' &&
            propertyName(p.key) === 'status' &&
            p.value.type === 'Literal' &&
            p.value.value === 'skipped'
        )
      if (
        !retrySkip &&
        n.type === 'Literal' &&
        ['stale-report', 'no-report'].includes(n.value) &&
        !['src/lib/freshnessResult.js', 'src/lib/dailyReportRuntimeSelection.js'].includes(rel)
      )
        push(rel, n, 'daily-reason', `string '${n.value}'`)
      if (n.type === 'Identifier' && REASON_IDENTIFIERS.has(n.name)) {
        // a member PROPERTY and an object KEY are judged as members / keys below
        const isMemberProperty =
          parent?.type === 'MemberExpression' && parent.property === n && !parent.computed
        const isKey =
          parent?.type === 'Property' && parent.key === n && !parent.computed && parent.value !== n
        const isJsxName = parent?.type === 'JSXAttribute' && parent.name === n
        if (!isMemberProperty && !isKey && !isJsxName && !exempt.identifiers.has(n.name)) {
          push(rel, n, 'raw-reason', `identifier ${n.name}`)
        }
      }
      if (n.type === 'JSXIdentifier' && REASON_IDENTIFIERS.has(n.name)) {
        push(rel, n, 'raw-reason', `prop ${n.name}`)
      }
      if (n.type === 'MemberExpression') {
        const name = n.computed
          ? n.property.type === 'Literal'
            ? n.property.value
            : null
          : propertyName(n.property)
        if (REASON_KEYS.has(String(name))) {
          const siblingRead = n.object.type === 'Identifier' && exempt.members.has(n.object.name)
          if (!siblingRead) push(rel, n, 'raw-reason', snippet(n))
        }
      }
      if (n.type === 'Property' && !n.computed && REASON_KEYS.has(String(propertyName(n.key)))) {
        if (!exempt.keys) push(rel, n, 'raw-reason', `key ${propertyName(n.key)}`)
      }
      if (
        n.type === 'Literal' &&
        typeof n.value === 'string' &&
        REASON_KEYS.has(n.value) &&
        !(parent?.type === 'Property' && parent.key === n) &&
        !(parent?.type === 'MemberExpression' && parent.property === n)
      ) {
        if (!exempt.keys) push(rel, n, 'raw-reason', `string '${n.value}'`)
      }
      const text = literalText(n)
      if (text.trim().length > 1) {
        if (
          dailySentences.some((sentence) => text.includes(sentence)) ||
          (text.includes('最新完整日報停在 ') && text.includes('；未採用為本日損益'))
        )
          push(rel, n, 'daily-inline-sentence', 'daily report copy')
        for (const { reason, fingerprint } of sentences) {
          if (fingerprint && text.includes(fingerprint)) {
            push(rel, n, 'inline-sentence', reason)
            break
          }
        }
      }
    })
  }
  return findings
}

/** Literal text carried by a node: strings, template quasis, `+` chains, arrays, `.join()`. */
function literalText(node) {
  if (!node) return ' '
  switch (node.type) {
    case 'Literal':
      return typeof node.value === 'string' ? node.value : ' '
    case 'TemplateLiteral':
      return node.quasis.map((q) => q.value.cooked ?? q.value.raw).join(' ')
    case 'BinaryExpression':
      return node.operator === '+' ? literalText(node.left) + literalText(node.right) : ' '
    case 'ArrayExpression':
      return node.elements.map((e) => literalText(e)).join('')
    case 'CallExpression':
      if (
        node.callee.type === 'MemberExpression' &&
        propertyName(node.callee.property) === 'join' &&
        node.callee.object.type === 'ArrayExpression'
      ) {
        const sep = node.arguments[0] ? literalText(node.arguments[0]) : ','
        return node.callee.object.elements.map((e) => literalText(e)).join(sep)
      }
      return ' '
    default:
      return ' '
  }
}

/**
 * @param {string} root
 * @param {{ table?: Record<string, (name: string) => string>, unknownCopy?: (name: string) => string, dailyTable?: Record<string, string> }} [options]
 *   inject the authority (tests import it themselves; vite's module graph cannot
 *   import a copied file from a temp dir)
 */
async function main() {
  const args = process.argv.slice(2)
  const rootIndex = args.indexOf('--root')
  const root =
    rootIndex >= 0
      ? path.resolve(args[rootIndex + 1])
      : path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
  const findings = await scanNewsEmptyReasonCopy(root)
  for (const f of findings) {
    process.stdout.write(`[news-empty-reason-copy] ${f.file}:${f.line} ${f.kind} — ${f.match}\n`)
  }
  process.stdout.write(
    findings.length
      ? `[news-empty-reason-copy] FAIL · ${findings.length} finding(s); outside ${AUTHORITY} no module may name a news reason (identifier / member / key / string / JSX prop) or carry its sentences, and both authority export surfaces are pinned; daily report forwarding/copy is checked\n`
      : `[news-empty-reason-copy] PASS · 0 finding(s) (AST over ${SCAN_ROOT}/: no module outside ${AUTHORITY} names a news reason or inlines its sentences; both authority exports = the pinned names; daily report forwarding/copy checked. Name-based only: the raw coverage payload still passes through NewsPanel, other roads out of the authority and reflection are the stated residuals)\n`
  )
  process.exit(findings.length ? 1 : 0)
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main()
