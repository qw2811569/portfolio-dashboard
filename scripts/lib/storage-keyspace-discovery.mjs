// #1119 A0 — pure functions behind `check:storage-keyspace-registry`.
//
// Discovery reads source with espree (no import of the code under test); the
// dynamic half (effective primary, diag output) is observed by
// scripts/lib/storage-keyspace-probe.mjs in an env-scrubbed child process.
// Expected values come only from the hand-written registry
// (api/_lib/storage-keyspace-registry.js); nothing here writes the registry back.
import { execFileSync } from 'node:child_process'
import { readFileSync, statSync } from 'node:fs'
import path from 'node:path'
import { parse } from 'espree'

export const SCAN_ROOTS = Object.freeze([
  'api',
  'scripts',
  'agent-bridge-standalone',
  'src',
  'deploy',
])
const SOURCE_EXT = /\.(?:js|jsx|mjs|cjs)$/u
const TEST_PATH = /(?:^|\/)(?:tests?|__tests__|fixtures?|__fixtures__|__mocks__)\//u
const TEST_FILE = /\.(?:test|spec)\.[cm]?jsx?$/u
// Text prefilter for the env-name / envPrefix-literal scans only (a STORAGE_* name or an
// `envPrefix` key cannot appear in a file without these words). `STORAGE` without the
// underscore on purpose: `['STORAGE', 'PRIMARY', …].join('_')` must still be scanned.
// Factory discovery does NOT use it: provenance parses every scanned file (FIX2 §1.2).
const PREFILTER = /STORAGE|envPrefix/u

export const FACTORY_EXPORTS = Object.freeze({
  createHybridStore: 'hybrid',
  createSingletonStore: 'singleton',
  createPrefixStore: 'prefix',
  createEnvStoragePolicyResolver: 'env-resolver',
})
const factoryOf = (name) =>
  typeof name === 'string' && Object.hasOwn(FACTORY_EXPORTS, name) ? FACTORY_EXPORTS[name] : null

// Factory bodies call each other internally (createHybridStore's default resolver,
// append-log's per-keyspace resolver …). They are excluded by name with a reason;
// the exact set is pinned by tests — adding a file here must turn a test red.
export const FACTORY_BODY_EXCLUSIONS = Object.freeze({
  'api/_lib/hybrid-store.js': 'createHybridStore 本體；:422 預設 resolver 是 factory 內部呼叫',
  'api/_lib/singleton-store.js':
    'createSingletonStore／createEnvStoragePolicyResolver 本體（:904 預設 resolver）',
  'api/_lib/prefix-store.js': 'createPrefixStore 本體；:774 預設 resolver 是 factory 內部呼叫',
  'api/_lib/append-log-store.js':
    'append-log 本體；:183 依 APPEND_LOG_KEYSPACES 動態建 resolver，改由 runtime import 該表核對',
})

// The gate's own files spell env names / factory names as data, not as reads.
export const GATE_SELF_EXCLUSIONS = Object.freeze({
  'api/_lib/storage-keyspace-registry.js':
    'registry 本身（envAliases／envPrefix 是宣告，不是讀取）',
  'scripts/lib/storage-keyspace-discovery.mjs': 'gate 本身',
  'scripts/lib/storage-keyspace-probe.mjs': 'gate 的子程序探針（情境 env 是測試輸入）',
  'scripts/check-storage-keyspace-registry.mjs': 'gate CLI',
})

// G2 additionally skips the diag: its `STORAGE_PRIMARY_${prefix}` template is what
// G6 compares against, so it is covered by output comparison, not by name scan.
export const ENV_NAME_EXCLUSIONS = Object.freeze({
  ...FACTORY_BODY_EXCLUSIONS,
  'api/__diag/storage.js': 'diag 自己的 STORAGE_*_${prefix} template；G6 直接比對它的輸出',
})

// G5/G6 child process: a fixed env whitelist, printed in the summary. Nothing else
// from the parent (STORAGE_* / GCS_* / BLOB_* / tokens) reaches the probe.
export const PROBE_ENV = Object.freeze({ NODE_ENV: 'test' })
export const PROBE_ENV_PASSTHROUGH = Object.freeze(['PATH'])
export const PROBE_MARKER = '@@storage-keyspace-probe@@'

// G5 ratchet: every keyspace or site the probe does NOT observe, by identity
// (`<envPrefix> @ observe` for a row, `<envPrefix> @ <file>` for a declared site).
// Pinned by a test; an unobserved entry not listed here is red, a listed entry that is
// no longer unobserved is stale (red) — adding one needs this file, the test and review.
export const REVIEWED_UNOBSERVED = Object.freeze({
  'SNAPSHOT_PORTFOLIO_STATE @ api/cron/generate-daily-analysis.js':
    'cron 模組私有 resolver（createEnvStoragePolicyResolver，fallback 是 import 的 DEFAULT_PRIMARY_STORE）；沒有 export 可在子程序觀察',
})

// Diag comparison scenarios (G6). The last two exercise last-success's shared shadow
// toggles and its legacy primary mode (values from LEGACY_PRIMARY_MODES — a bare
// `gcs` is not a legal legacy value and throws).
export const DIAG_SCENARIOS = Object.freeze([
  Object.freeze({ id: 'unset', env: Object.freeze({}) }),
  Object.freeze({
    id: 'last-success-shadow',
    env: Object.freeze({
      STORAGE_SHADOW_READ_OPS_LAST_SUCCESS: 'true',
      STORAGE_SHADOW_WRITE_OPS_LAST_SUCCESS: 'true',
    }),
  }),
  Object.freeze({
    id: 'last-success-legacy',
    env: Object.freeze({ STORAGE_PRIMARY_OPS_LAST_SUCCESS: 'gcs-primary-vercel-shadow' }),
  }),
])
export const POLICY_FIELDS = Object.freeze(['primary', 'shadowRead', 'shadowWrite'])

// Construction capture env matrix (FIX2 §2.4): every `construct` site is captured once
// per scenario with process.env reset to the probe whitelist + this env. A regression
// matrix, not a completeness proof — other env branches are not exercised.
export const CONSTRUCT_SCENARIOS = Object.freeze([
  Object.freeze({ id: 'unset', env: () => ({}) }),
  Object.freeze({
    id: 'explicit-gcs',
    env: (row) => ({ [`STORAGE_PRIMARY_${row.envPrefix}`]: 'gcs' }),
  }),
])

const ENV_NAME_RE = /STORAGE_(PRIMARY|SHADOW_READ|SHADOW_WRITE)_([A-Z0-9_]+)/gu
const ENV_BARE_PREFIX_RE = /STORAGE_(?:PRIMARY|SHADOW_READ|SHADOW_WRITE)_(?![A-Z0-9_])/u
const ENV_FULL_PREFIXES = Object.freeze([
  'STORAGE_PRIMARY_',
  'STORAGE_SHADOW_READ_',
  'STORAGE_SHADOW_WRITE_',
])
const STORAGE_TOKEN_RE = /STORAGE_[A-Z0-9_]*/gu
const TRAILING_STORAGE_RE = /(?:^|[^A-Z0-9_])(STORAGE(?:_[A-Z_]*)?)$/u

export const ENV_KINDS = Object.freeze(['PRIMARY', 'SHADOW_READ', 'SHADOW_WRITE'])

export function envNamesFor(envPrefix) {
  return ENV_KINDS.map((kind) => `STORAGE_${kind}_${envPrefix}`)
}

export function isTestOrFixturePath(file) {
  return TEST_PATH.test(file) || TEST_FILE.test(file)
}

/** git ls-files --cached --others --exclude-standard: tracked + untracked-not-ignored. */
export function listCandidateFiles(repoRoot, roots = SCAN_ROOTS) {
  const out = execFileSync(
    'git',
    ['ls-files', '--cached', '--others', '--exclude-standard', '-z', '--', ...roots],
    { cwd: repoRoot, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 }
  )
  return [...new Set(out.split('\0').filter(Boolean))]
    .filter((file) => SOURCE_EXT.test(file) && !isTestOrFixturePath(file))
    .sort()
}

export function listTrackedFiles(repoRoot) {
  const out = execFileSync('git', ['ls-files', '--cached', '-z'], {
    cwd: repoRoot,
    encoding: 'utf8',
    maxBuffer: 64 * 1024 * 1024,
  })
  return new Set(out.split('\0').filter(Boolean))
}

export function parseSource(source, file) {
  const base = { ecmaVersion: 'latest', ecmaFeatures: { jsx: true }, loc: true }
  try {
    return parse(source, { ...base, sourceType: 'module' })
  } catch (moduleError) {
    if (!file.endsWith('.cjs'))
      throw new Error(`${file}: espree parse failed: ${moduleError.message}`)
    try {
      return parse(source, { ...base, sourceType: 'script' })
    } catch (scriptError) {
      throw new Error(`${file}: espree parse failed: ${scriptError.message}`)
    }
  }
}

/** Read + parse every file (no prefilter: factory provenance needs all of them). */
export function loadSources(repoRoot, files) {
  return files.map((file) => {
    const source = readFileSync(path.join(repoRoot, file), 'utf8')
    return { file, source, ast: parseSource(source, file) }
  })
}

/** Env-name / envPrefix scans only look at files that can hold a hit. */
export const mayHoldEnvNames = (entry) => PREFILTER.test(entry.source)

/**
 * File access for provenance: `isFile` for specifier resolution, `loadFile` for a local
 * JS file an edge reaches outside the scanned set (`{ error }` when it cannot be read or
 * parsed — provenance reports that red instead of treating the file as empty).
 */
export function repoFileAccess(repoRoot) {
  const cache = new Map()
  const isFile = (file) => {
    if (!cache.has(file)) {
      let ok = false
      try {
        ok = statSync(path.join(repoRoot, file)).isFile()
      } catch {
        ok = false
      }
      cache.set(file, ok)
    }
    return cache.get(file)
  }
  const loadFile = (file) => {
    try {
      const source = readFileSync(path.join(repoRoot, file), 'utf8')
      return { source, ast: parseSource(source, file) }
    } catch (error) {
      return { error: String(error?.message || error) }
    }
  }
  return { isFile, loadFile }
}

// ---------------------------------------------------------------------------
// AST helpers

function isNode(value) {
  return Boolean(value) && typeof value === 'object' && typeof value.type === 'string'
}

/** Depth-first walk; `visit` returning 'skip' does not descend into that node. */
export function walk(node, visit, ancestors = []) {
  if (!isNode(node)) return
  if (visit(node, ancestors) === 'skip') return
  ancestors.push(node)
  for (const key of Object.keys(node)) {
    if (key === 'loc' || key === 'range' || key === 'parent') continue
    const value = node[key]
    if (Array.isArray(value)) {
      for (const child of value) walk(child, visit, ancestors)
    } else if (isNode(value)) {
      walk(value, visit, ancestors)
    }
  }
  ancestors.pop()
}

function keyName(key, computed = false) {
  if (!key) return null
  if (!computed && key.type === 'Identifier') return key.name
  if (key.type === 'Literal' && (typeof key.value === 'string' || typeof key.value === 'number')) {
    return String(key.value)
  }
  if (key.type === 'PrivateIdentifier') return `#${key.name}`
  return null
}

const FUNCTION_TYPES = new Set([
  'FunctionDeclaration',
  'FunctionExpression',
  'ArrowFunctionExpression',
])

function ownFunctionName(fn, parent) {
  if (fn.id?.name) return fn.id.name
  if (!parent) return null
  if (
    parent.type === 'VariableDeclarator' &&
    parent.init === fn &&
    parent.id.type === 'Identifier'
  ) {
    return parent.id.name
  }
  if ((parent.type === 'Property' || parent.type === 'MethodDefinition') && parent.value === fn) {
    return keyName(parent.key, parent.computed)
  }
  if (parent.type === 'AssignmentExpression' && parent.right === fn) {
    if (parent.left.type === 'Identifier') return parent.left.name
    if (parent.left.type === 'MemberExpression')
      return keyName(parent.left.property, parent.left.computed)
  }
  if (
    parent.type === 'AssignmentPattern' &&
    parent.right === fn &&
    parent.left.type === 'Identifier'
  ) {
    return parent.left.name
  }
  if (parent.type === 'ExportDefaultDeclaration') return 'default'
  return null
}

/** Innermost NAMED function around the current node ('<module>' at top level). */
export function enclosingFunctionName(ancestors) {
  for (let index = ancestors.length - 1; index >= 0; index -= 1) {
    const node = ancestors[index]
    if (!FUNCTION_TYPES.has(node.type)) continue
    const name = ownFunctionName(node, ancestors[index - 1])
    if (name) return name
  }
  return '<module>'
}

/** Top-level `const NAME = <string|number|boolean literal>` (exported or not). */
export function collectTopLevelConsts(ast) {
  const consts = new Map()
  for (const statement of ast.body) {
    const declaration =
      statement.type === 'ExportNamedDeclaration' ? statement.declaration : statement
    if (declaration?.type !== 'VariableDeclaration' || declaration.kind !== 'const') continue
    for (const declarator of declaration.declarations) {
      if (declarator.id.type !== 'Identifier' || !declarator.init) continue
      const literal = literalValue(declarator.init)
      if (literal.ok) consts.set(declarator.id.name, literal.value)
    }
  }
  return consts
}

function literalValue(expr) {
  if (expr?.type === 'Literal' && ['string', 'number', 'boolean'].includes(typeof expr.value)) {
    return { ok: true, value: expr.value }
  }
  if (expr?.type === 'TemplateLiteral' && expr.expressions.length === 0) {
    return { ok: true, value: expr.quasis[0].value.cooked }
  }
  return { ok: false }
}

/** Resolve an argument value: literal, same-file top-level const, or fail closed. */
export function resolveValue(expr, consts, source) {
  if (!expr) return { kind: 'absent' }
  const literal = literalValue(expr)
  if (literal.ok) return { kind: 'literal', value: literal.value }
  if (expr.type === 'Identifier' && consts.has(expr.name)) {
    return { kind: 'literal', value: consts.get(expr.name), via: expr.name }
  }
  return { kind: 'unresolved', text: source.slice(expr.start, expr.end) }
}

// Placeholder for a template expression the file does not pin to a literal.
const HOLE = '\u0000'

/** Template literal → string with same-file consts inlined and every other expression as HOLE. */
function partiallyResolveTemplate(node, consts) {
  let out = ''
  for (let index = 0; index < node.quasis.length; index += 1) {
    out += node.quasis[index].value.cooked ?? ''
    if (index < node.expressions.length) {
      const expr = node.expressions[index]
      const literal = literalValue(expr)
      if (expr.type === 'Identifier' && consts.has(expr.name)) out += String(consts.get(expr.name))
      else if (literal.ok) out += String(literal.value)
      else out += HOLE
    }
  }
  return out
}

// ---------------------------------------------------------------------------
// G1 — factory provenance and approved uses (closed contract; #1119 FIX2 design §1)
//
// FIX1 enumerated the factory-reference shapes it knew and ignored the rest; two review
// rounds each found a new shape. Here the gate first computes which values carry a
// factory (module provenance + same-file bindings), then every reference to such a value
// must sit in one row of APPROVED_USES. Anything else is red — the gate does not need to
// recognise an escape shape, only the few approved ones. Narrow syntax, not arbitrary JS.
// Scope (FIX3, narrowed — full text in the api/_lib/storage-keyspace-registry.js header):
// this holds only for values the AST rules recognise as factory-bearing; it does not mean
// every unsupported source is recognised (createRequire / renamed require, query/hash
// specifiers, and extensionless facades remain known limits, issue #1459). Registry-declared
// projection selectors are checked separately below with conservative file-wide identity rules.
// Recognised FB values in an unsupported producer, or an ambiguous same-name binding, are
// refused (bindingProblems), not modelled.

// The three real factory modules and their factory exports (design §1.1). Each root must
// still declare every name listed; its own export edges go through the same provenance.
export const ROOT_FACTORY_MODULES = Object.freeze({
  'api/_lib/hybrid-store.js': Object.freeze({ createHybridStore: 'hybrid' }),
  'api/_lib/singleton-store.js': Object.freeze({
    createSingletonStore: 'singleton',
    createEnvStoragePolicyResolver: 'env-resolver',
  }),
  'api/_lib/prefix-store.js': Object.freeze({ createPrefixStore: 'prefix' }),
})

// A non-literal `import()` / `require()` can load any module, a factory module included.
// Each one is reviewed by identity (`file#function` → count); pinned by a test, a new or
// missing one is red (design §1.2-4). Identity and count only: this does not prove the
// target, the use or module-evaluation side effects are unchanged.
export const REVIEWED_DYNAMIC_LOADS = Object.freeze({
  'scripts/check-news-empty-reason-copy.mjs#loadTableSentences': Object.freeze({
    count: 1,
    reason: 'AUTHORITY 常數 src/lib/newsEmptyReasonCopy.js（文案表）；只讀 NEWS_EMPTY_REASON_COPY',
  }),
  'scripts/check-news-empty-reason-copy.mjs#scanNewsEmptyReasonCopy': Object.freeze({
    count: 1,
    reason:
      'DAILY_AUTHORITY 常數 src/lib/dailyReportEmptyReasonCopy.js；只讀 DAILY_REPORT_EMPTY_REASON_COPY',
  }),
  'scripts/check-no-promise-copy.mjs#check': Object.freeze({
    count: 2,
    reason: 'REGISTRIES 常數（src/lib/copyTokens.js、src/lib/accuracyGateUi.js 文案 registry）',
  }),
  'scripts/lib/vite-resolved-src-modules.mjs#viteResolvedSrcModules': Object.freeze({
    count: 1,
    reason: 'node_modules 內的 vite 入口（resolveViteEntry）；不是 repo 內 module',
  }),
  'scripts/podcast-cron-bootstrap.mjs#<module>': Object.freeze({
    count: 1,
    reason: "PODCAST_CRON_MODULE 測試覆寫，預設 './podcast-cron.mjs'；只讀 runCliMain",
  }),
  'scripts/vercel-api-server.mjs#loadHandler': Object.freeze({
    count: 1,
    reason:
      '本機 dev server 依路由表載入 api/ route 檔（route 本身在掃描範圍內）；只讀 default handler',
  }),
})

/** Approved uses of a factory-bearing value (design §1.4). Everything else is red. */
export const APPROVED_USES = Object.freeze({
  U1: 'callee of a call / new (construction site, matched against the registry)',
  U2: 'init of `const|let|var <id> = …` (alias)',
  U3: 'default value `<id> = …` in a parameter / destructuring pattern (alias)',
  U4: 'namespace destructured by plain keys `const { a, b: c = d } = ns` (no rest, no computed key)',
  U5: "namespace as the object of a member read `ns.x` / `ns['x']`",
  U6: 'local `export { x }` / `export default x` (handed to provenance)',
  U7: "`await import('<literal>')`",
})

const RESOLVE_SUFFIXES = [
  '',
  '.js',
  '.mjs',
  '.cjs',
  '.jsx',
  '/index.js',
  '/index.mjs',
  '/index.cjs',
]
const LOCAL_PACKAGE_NAME = 'portfolio-dashboard'

/**
 * Where a specifier leads, seen from `fromFile` (repo-relative POSIX path):
 * `module` (a local JS file), `non-js`, `external` (package / node builtin) or
 * `unresolved` (local but not found, absolute, URL, `#imports`, self package name).
 */
export function resolveSpecifier(fromFile, specifier, isFile) {
  const spec = String(specifier)
  if (spec === '.' || spec === '..' || spec.startsWith('./') || spec.startsWith('../')) {
    const base = path.posix.normalize(path.posix.join(path.posix.dirname(fromFile), spec))
    if (base === '..' || base.startsWith('../'))
      return { kind: 'unresolved', reason: 'outside the repository' }
    for (const suffix of RESOLVE_SUFFIXES) {
      const candidate = base + suffix
      if (isFile(candidate)) {
        return SOURCE_EXT.test(candidate)
          ? { kind: 'module', file: candidate }
          : { kind: 'non-js', file: candidate }
      }
    }
    return { kind: 'unresolved', reason: 'no such file' }
  }
  if (spec.startsWith('node:')) return { kind: 'external' }
  if (spec.startsWith('/') || /^[a-z][a-z0-9+.-]*:/iu.test(spec))
    return { kind: 'unresolved', reason: 'absolute path or URL' }
  if (spec.startsWith('#')) return { kind: 'unresolved', reason: 'package `imports` alias' }
  if (spec === LOCAL_PACKAGE_NAME || spec.startsWith(`${LOCAL_PACKAGE_NAME}/`))
    return { kind: 'unresolved', reason: 'self package name' }
  return { kind: 'external' }
}

/** `require('x')` → the argument node, else null. */
function requireArgument(node) {
  if (
    node?.type === 'CallExpression' &&
    node.callee.type === 'Identifier' &&
    node.callee.name === 'require'
  ) {
    return { arg: node.arguments[0] ?? null }
  }
  return null
}

function stringLiteral(node) {
  const literal = literalValue(node)
  return literal.ok && typeof literal.value === 'string' ? literal.value : null
}

/** Static import / export edges and declared export names of one module. */
function moduleShape(file, ast, isFile) {
  const shape = {
    file,
    ast,
    imports: [],
    stars: [],
    starAs: [],
    reexports: [],
    localExports: [],
    patternExports: [],
    defaultExport: null,
    declared: new Set(),
    edges: [],
    loads: [],
  }
  const edge = (node, spec) => {
    const resolved = resolveSpecifier(file, spec, isFile)
    shape.edges.push({ line: node.loc.start.line, spec, resolved })
    return resolved
  }
  walk(ast, (node) => {
    const call = requireArgument(node)
    if (node.type === 'ImportExpression' || call) {
      const specNode = call ? call.arg : node.source
      const spec = stringLiteral(specNode)
      shape.loads.push({
        node,
        line: node.loc.start.line,
        spec,
        resolved: spec == null ? null : edge(node, spec),
      })
    }
    return undefined
  })
  for (const statement of ast.body) {
    if (statement.type === 'ImportDeclaration') {
      const from = edge(statement, statement.source.value)
      for (const spec of statement.specifiers) {
        const imported =
          spec.type === 'ImportNamespaceSpecifier'
            ? '*'
            : spec.type === 'ImportDefaultSpecifier'
              ? 'default'
              : keyName(spec.imported)
        shape.imports.push({ local: spec.local.name, node: spec.local, imported, from })
      }
    } else if (statement.type === 'ExportAllDeclaration') {
      const from = edge(statement, statement.source.value)
      if (statement.exported) shape.starAs.push({ exported: keyName(statement.exported), from })
      else shape.stars.push(from)
    } else if (statement.type === 'ExportNamedDeclaration') {
      if (statement.source) {
        const from = edge(statement, statement.source.value)
        for (const spec of statement.specifiers) {
          shape.reexports.push({
            exported: keyName(spec.exported),
            imported: keyName(spec.local),
            from,
          })
        }
        continue
      }
      for (const spec of statement.specifiers) {
        shape.localExports.push({ exported: keyName(spec.exported), local: keyName(spec.local) })
        shape.declared.add(keyName(spec.exported))
      }
      const declaration = statement.declaration
      if (declaration?.id?.name) shape.declared.add(declaration.id.name)
      for (const declarator of declaration?.declarations || []) {
        if (declarator.id.type === 'Identifier') {
          shape.declared.add(declarator.id.name)
          shape.localExports.push({ exported: declarator.id.name, local: declarator.id.name })
        } else {
          // M1: a pattern producer is not handed to exports; checked for FB bindings later
          shape.patternExports.push(...patternIdentifiers(declarator.id))
        }
      }
    } else if (statement.type === 'ExportDefaultDeclaration') {
      shape.defaultExport = statement.declaration
      shape.declared.add('default')
    }
  }
  return shape
}

const valueKey = (value) =>
  value == null
    ? ''
    : value.kind
      ? `kind:${value.kind}`
      : value.ns
        ? `ns:${value.ns}`
        : `promise:${value.promise}`
const UNKNOWN = Object.freeze({ kind: 'unknown' })

function mergeValue(map, name, value) {
  if (!value || name == null) return
  const previous = map.get(name)
  if (!previous) map.set(name, value)
  else if (valueKey(previous) !== valueKey(value)) map.set(name, UNKNOWN)
}

/**
 * Value of an expression in the provenance lattice: `{ kind }` (a factory function, or
 * 'unknown' for `ns[expr]`), `{ ns: file }` (module object of a factory-bearing module),
 * `{ promise: file }` (unawaited `import()` of one), or null (carries no factory).
 */
function valueOf(node, ctx) {
  if (!node) return null
  switch (node.type) {
    case 'Identifier':
      return ctx.bindings.get(node.name) ?? null
    case 'MemberExpression': {
      if (node.property.type === 'PrivateIdentifier') return null
      const name = node.computed ? stringLiteral(node.property) : keyName(node.property)
      const object = valueOf(node.object, ctx)
      if (object?.ns) {
        if (name == null) return node.computed ? UNKNOWN : null
        return ctx.exportsOf(object.ns).get(name) ?? null
      }
      // Any `x.createHybridStore` / `x['createHybridStore']`: fail closed rather than
      // trusting the object's provenance (FIX1 rule, kept).
      return factoryOf(name) ? { kind: factoryOf(name) } : null
    }
    case 'AwaitExpression': {
      const inner = valueOf(node.argument, ctx)
      return inner?.promise ? { ns: inner.promise } : null
    }
    case 'ImportExpression': {
      const target = ctx.loadTarget(stringLiteral(node.source))
      return target ? { promise: target } : null
    }
    case 'CallExpression': {
      const call = requireArgument(node)
      const target = call ? ctx.loadTarget(stringLiteral(call.arg)) : null
      return target ? { ns: target } : null
    }
    default:
      return null
  }
}

const PATTERN_TYPES = new Set(['ObjectPattern', 'ArrayPattern', 'RestElement', 'AssignmentPattern'])

/** The key of `parent` that holds `node`. */
function fieldOf(parent, node) {
  if (!parent) return null
  for (const key of Object.keys(parent)) {
    const value = parent[key]
    if (value === node || (Array.isArray(value) && value.includes(node))) return key
  }
  return null
}

/**
 * True when the Identifier at the end of `ancestors` names a binding being declared or
 * assigned (declarator id, parameter, pattern target, function/class/catch name) — not
 * a read of a value.
 */
function isBindingPosition(node, ancestors) {
  let child = node
  for (let index = ancestors.length - 1; index >= 0; index -= 1) {
    const parent = ancestors[index]
    const field = fieldOf(parent, child)
    if (parent.type === 'AssignmentPattern') {
      if (field !== 'left') return false
    } else if (parent.type === 'Property' && ancestors[index - 1]?.type === 'ObjectPattern') {
      if (field !== 'value') return false
    } else if (!PATTERN_TYPES.has(parent.type)) {
      if (parent.type === 'VariableDeclarator') return field === 'id'
      if (FUNCTION_TYPES.has(parent.type)) return field === 'params' || field === 'id'
      if (parent.type === 'ClassDeclaration' || parent.type === 'ClassExpression')
        return field === 'id'
      if (parent.type === 'CatchClause') return field === 'param'
      if (parent.type === 'AssignmentExpression') return field === 'left'
      if (parent.type === 'ForOfStatement' || parent.type === 'ForInStatement')
        return field === 'left'
      return false
    }
    child = parent
  }
  return false
}

/** An Identifier that is a name, not a reference (property keys, labels, specifier names). */
function isNameOnly(node, parent, field) {
  if (!parent) return false
  if (parent.type === 'MemberExpression') return field === 'property' && !parent.computed
  if (['Property', 'MethodDefinition', 'PropertyDefinition'].includes(parent.type)) {
    return field === 'key' && !parent.computed
  }
  if (['LabeledStatement', 'BreakStatement', 'ContinueStatement'].includes(parent.type)) return true
  if (parent.type === 'ExportSpecifier') return field === 'exported'
  if (parent.type === 'MetaProperty') return true
  return false
}

function isPlainDestructure(pattern) {
  return (
    pattern.type === 'ObjectPattern' &&
    pattern.properties.every(
      (prop) =>
        prop.type === 'Property' &&
        !prop.computed &&
        (prop.value.type === 'Identifier' ||
          (prop.value.type === 'AssignmentPattern' && prop.value.left.type === 'Identifier'))
    )
  )
}

/**
 * The approved-use row for a factory-bearing value `value` sitting at `parent[field]`,
 * or null (= unapproved, red). Rows are mutually exclusive by parent type + field.
 */
export function approvedUse(value, parent, field) {
  const scalar = Boolean(value.kind) && value.kind !== 'unknown'
  const callable = Boolean(value.kind)
  const namespace = Boolean(value.ns)
  switch (parent?.type) {
    case 'CallExpression':
    case 'NewExpression':
      return field === 'callee' && callable ? 'U1' : null
    case 'VariableDeclarator':
      if (field !== 'init') return null
      if (parent.id.type === 'Identifier') return scalar || namespace ? 'U2' : null
      return namespace && isPlainDestructure(parent.id) ? 'U4' : null
    case 'AssignmentPattern':
      return field === 'right' && parent.left.type === 'Identifier' && (scalar || namespace)
        ? 'U3'
        : null
    case 'MemberExpression':
      return field === 'object' && namespace ? 'U5' : null
    case 'ExportSpecifier':
      return field === 'local' && (scalar || namespace) ? 'U6' : null
    case 'ExportDefaultDeclaration':
      return field === 'declaration' && (scalar || namespace) ? 'U6' : null
    case 'AwaitExpression':
      return field === 'argument' && value.promise ? 'U7' : null
    default:
      return null
  }
}

/** Context for valueOf inside one file: its bindings and its own specifier resolution. */
function fileContext(shape, ctx, bindings) {
  return {
    ...ctx,
    bindings,
    loadTarget: (spec) => {
      if (spec == null) return null
      const resolved = resolveSpecifier(shape.file, spec, ctx.isFile)
      return resolved.kind === 'module' && ctx.exportsOf(resolved.file).size > 0
        ? resolved.file
        : null
    },
  }
}

/** The Identifier nodes a binding pattern declares (`a`, `{ b: c = d, ...e }`, `[f, g]`). */
function patternIdentifiers(pattern) {
  if (!pattern) return []
  switch (pattern.type) {
    case 'Identifier':
      return [pattern]
    case 'ObjectPattern':
      return pattern.properties.flatMap((prop) =>
        patternIdentifiers(prop.type === 'RestElement' ? prop : prop.value)
      )
    case 'ArrayPattern':
      return pattern.elements.flatMap(patternIdentifiers)
    case 'RestElement':
      return patternIdentifiers(pattern.argument)
    case 'AssignmentPattern':
      return patternIdentifiers(pattern.left)
    default:
      return []
  }
}

/**
 * Same-file factory bindings, iterated to a fixpoint (alias of alias, destructure …).
 * The map is name-keyed (no lexical scopes), so `declarations` also keeps every
 * declaration of every name — keyed by its Identifier node, so a fixpoint revisit is the
 * same declaration — with the provenance values offered for it ([] = carries no factory).
 * bindingProblems() turns a name whose declarations disagree into a red (M2).
 */
function computeBindings(shape, ctx) {
  const bindings = new Map()
  let declarations = new Map()
  const offer = (id, value) => {
    if (!declarations.has(id)) declarations.set(id, [])
    const values = declarations.get(id)
    if (value && !values.some((known) => valueKey(known) === valueKey(value))) values.push(value)
  }
  const importValue = (entry) => {
    if (entry.from.kind !== 'module') return null
    const exports = ctx.exportsOf(entry.from.file)
    if (entry.imported === '*') return exports.size > 0 ? { ns: entry.from.file } : null
    return exports.get(entry.imported) ?? null
  }
  const offerImports = () => {
    for (const entry of shape.imports) offer(entry.node, importValue(entry))
  }
  for (const entry of shape.imports) {
    const value = importValue(entry)
    if (value) bindings.set(entry.local, value)
  }
  bindings.declarations = declarations
  const local = fileContext(shape, ctx, bindings)
  if (bindings.size === 0 && !shape.mentionsFactoryName && !shape.loads.length) return bindings
  const bind = (id, value) => {
    offer(id, value)
    if (!value || bindings.has(id.name)) return false
    bindings.set(id.name, value)
    return true
  }
  let grew = true
  while (grew) {
    grew = false
    // only the last (non-growing) pass counts: every value is read against final bindings
    declarations = new Map()
    offerImports()
    walk(shape.ast, (node, ancestors) => {
      const parent = ancestors[ancestors.length - 1]
      if (node.type === 'VariableDeclarator') {
        for (const id of patternIdentifiers(node.id)) offer(id, null)
      } else if (FUNCTION_TYPES.has(node.type)) {
        if (node.id) offer(node.id, null)
        for (const id of node.params.flatMap(patternIdentifiers)) offer(id, null)
      } else if ((node.type === 'ClassDeclaration' || node.type === 'ClassExpression') && node.id) {
        offer(node.id, null)
      } else if (node.type === 'CatchClause') {
        for (const id of patternIdentifiers(node.param)) offer(id, null)
      }
      if (node.type === 'VariableDeclarator' && node.id.type === 'Identifier') {
        grew = bind(node.id, valueOf(node.init, local)) || grew
      } else if (node.type === 'VariableDeclarator' && node.id.type === 'ObjectPattern') {
        const source = valueOf(node.init, local)
        if (!source?.ns) return undefined
        for (const prop of node.id.properties) {
          if (prop.type !== 'Property' || prop.computed) continue
          const target = prop.value.type === 'AssignmentPattern' ? prop.value.left : prop.value
          if (target.type === 'Identifier') {
            grew = bind(target, ctx.exportsOf(source.ns).get(keyName(prop.key))) || grew
          }
        }
      } else if (node.type === 'AssignmentPattern' && node.left.type === 'Identifier') {
        grew = bind(node.left, valueOf(node.right, local)) || grew
      } else if (node.type === 'Property' && parent?.type === 'ObjectPattern') {
        // destructuring by factory name from anything (`{ createHybridStore: make } = deps`)
        const kind = factoryOf(keyName(node.key, node.computed))
        const target = node.value.type === 'AssignmentPattern' ? node.value.left : node.value
        if (kind && target.type === 'Identifier') grew = bind(target, { kind }) || grew
      }
      return undefined
    })
  }
  bindings.declarations = declarations
  return bindings
}

const describeValues = (values) => (values.length ? values.map(valueKey).join(' | ') : 'none')

/**
 * Fail-closed checks on one module's final bindings (FIX3):
 * - M1 unsupported producer: a destructuring `export const|let|var { … } = …` declares a
 *   factory-bearing binding, but only Identifier declarators are handed to exports — so
 *   the export would silently carry no provenance;
 * - M2 ambiguous binding: one name declared more than once with different provenance
 *   (two namespaces, a factory vs. a non-factory, a plain parameter vs. a factory …). The
 *   name-keyed map would keep one of them; without scope analysis the gate cannot tell
 *   which a reference means, so it refuses (same-name code in unrelated scopes included).
 */
function bindingProblems(shape, bindings) {
  const problems = []
  const { declarations } = bindings
  for (const id of shape.patternExports) {
    const values = declarations.get(id) ?? []
    if (values.length) {
      problems.push(
        `${shape.file}:${id.loc.start.line} export \`${id.name}\` gets factory provenance (${describeValues(values)}) from a destructuring export declaration — unsupported producer (not handed to the module's exports), fail closed`
      )
    }
  }
  const byName = new Map()
  for (const [id, values] of declarations) {
    if (!byName.has(id.name)) byName.set(id.name, [])
    byName.get(id.name).push({ line: id.loc.start.line, values })
  }
  for (const [name, entries] of byName) {
    const keys = new Set(
      entries.flatMap(({ values }) => (values.length ? values.map(valueKey) : ['']))
    )
    if (keys.size < 2 || [...keys].every((key) => key === '')) continue
    const detail = entries
      .sort((a, b) => a.line - b.line)
      .map(({ line, values }) => `line ${line}: ${describeValues(values)}`)
      .join('; ')
    problems.push(
      `${shape.file}: \`${name}\` is declared ${entries.length} times with different factory provenance (${detail}) — ambiguous binding (the gate has no lexical scope analysis), fail closed`
    )
  }
  return problems
}

function computeExports(shape, bindings, ctx) {
  const exports = new Map()
  for (const [name, kind] of Object.entries(ROOT_FACTORY_MODULES[shape.file] || {})) {
    exports.set(name, { kind })
  }
  for (const from of shape.stars) {
    if (from.kind !== 'module') continue
    for (const [name, value] of ctx.exportsOf(from.file)) {
      if (name !== 'default') mergeValue(exports, name, value)
    }
  }
  for (const { exported, from } of shape.starAs) {
    if (from.kind === 'module' && ctx.exportsOf(from.file).size > 0) {
      mergeValue(exports, exported, { ns: from.file })
    }
  }
  for (const { exported, imported, from } of shape.reexports) {
    if (from.kind === 'module')
      mergeValue(exports, exported, ctx.exportsOf(from.file).get(imported))
  }
  for (const { exported, local } of shape.localExports) {
    mergeValue(exports, exported, bindings.get(local))
  }
  if (shape.defaultExport) {
    mergeValue(exports, 'default', valueOf(shape.defaultExport, fileContext(shape, ctx, bindings)))
  }
  return exports
}

const FACTORY_NAME_RE = new RegExp(Object.keys(FACTORY_EXPORTS).join('|'), 'u')

/**
 * Module provenance over every scanned file (no text prefilter), plus any local JS file
 * an edge reaches outside the scan (loaded on demand, exports only). Fixpoint: export
 * sets only grow, so import / re-export cycles converge (design §1.2).
 * @param {{ file: string, source: string, ast: object }[]} sources
 * @param {{ isFile: (file: string) => boolean, loadFile: (file: string) => ({ source: string, ast: object } | null) }} io
 */
export function analyzeFactoryProvenance(sources, { isFile, loadFile }) {
  const shapes = new Map()
  const problems = []
  const pending = []
  const add = (file, source, ast) => {
    const shape = moduleShape(file, ast, isFile)
    shape.mentionsFactoryName = FACTORY_NAME_RE.test(source)
    shapes.set(file, shape)
    pending.push(shape)
  }
  for (const { file, source, ast } of sources) add(file, source, ast)
  while (pending.length) {
    const shape = pending.pop()
    for (const { resolved } of shape.edges) {
      if (resolved.kind !== 'module' || shapes.has(resolved.file)) continue
      const loaded = loadFile(resolved.file)
      if (loaded?.ast) add(resolved.file, loaded.source, loaded.ast)
      else {
        shapes.set(resolved.file, null)
        problems.push(
          `${resolved.file} (imported by ${shape.file}): cannot be parsed for provenance (${loaded?.error ?? 'unreadable'}) — fail closed`
        )
      }
    }
  }
  const exportsByFile = new Map()
  const empty = new Map()
  const ctx = {
    exportsOf: (file) => exportsByFile.get(file) ?? empty,
    isFile,
  }
  const signature = (exports) =>
    [...exports]
      .map(([name, value]) => `${name}=${valueKey(value)}`)
      .sort()
      .join('\n')
  let changed = true
  while (changed) {
    changed = false
    for (const shape of shapes.values()) {
      if (!shape) continue
      const bindings = computeBindings(shape, ctx)
      const exports = computeExports(shape, bindings, ctx)
      if (signature(exports) !== signature(ctx.exportsOf(shape.file))) {
        exportsByFile.set(shape.file, exports)
        changed = true
      }
    }
  }
  for (const shape of shapes.values()) {
    if (shape) problems.push(...bindingProblems(shape, computeBindings(shape, ctx)))
  }
  for (const [root, names] of Object.entries(ROOT_FACTORY_MODULES)) {
    const shape = shapes.get(root)
    for (const name of Object.keys(names)) {
      if (!shape?.declared.has(name)) {
        problems.push(
          `${root}: root factory module ${shape ? `no longer declares export ${name}` : 'not found'} — stale ROOT_FACTORY_MODULES in scripts/lib/storage-keyspace-discovery.mjs`
        )
      }
    }
  }
  return { shapes, ctx, problems }
}

const SITE_ARGS = {
  hybrid: [
    'envPrefix',
    'keyspaceId',
    'authoritySource',
    'promoteOnFallback',
    'storagePolicyFallback',
    'resolveStoragePolicy',
  ],
  singleton: ['envPrefix', 'keyspaceId', 'resolveStoragePolicy'],
  prefix: ['envPrefix', 'keyspaceId', 'resolveStoragePolicy'],
  'env-resolver': ['envPrefix', 'fallback'],
  unknown: ['envPrefix'],
}

function extractSite(file, call, kind, consts, source, ancestors) {
  const site = {
    file,
    line: call.loc.start.line,
    factory: kind,
    callee: source.slice(call.callee.start, call.callee.end),
    function: enclosingFunctionName(ancestors),
    args: {},
    unresolvedArgs: null,
  }
  const first = call.arguments[0]
  if (first?.type !== 'ObjectExpression') {
    site.unresolvedArgs = first ? source.slice(first.start, first.end) : '(no argument)'
    for (const name of SITE_ARGS[kind])
      site.args[name] = { kind: 'unresolved', text: site.unresolvedArgs }
    return site
  }
  const props = new Map()
  for (const prop of first.properties) {
    if (prop.type === 'SpreadElement') {
      site.unresolvedArgs = source.slice(prop.start, prop.end)
      continue
    }
    const name = keyName(prop.key, prop.computed)
    if (name == null) {
      site.unresolvedArgs = source.slice(prop.start, prop.end)
      continue
    }
    props.set(name, prop.value)
  }
  for (const name of SITE_ARGS[kind]) {
    if (site.unresolvedArgs && !props.has(name)) {
      // A spread / computed key could be supplying this argument.
      site.args[name] = { kind: 'unresolved', text: site.unresolvedArgs }
    } else if (name === 'resolveStoragePolicy') {
      site.args[name] = props.has(name)
        ? { kind: 'present', text: source.slice(props.get(name).start, props.get(name).end) }
        : { kind: 'absent' }
    } else {
      site.args[name] = resolveValue(props.get(name), consts, source)
    }
  }
  return site
}

/**
 * Every factory reference in `sources` (already filtered for exclusions), classified
 * against APPROVED_USES with the provenance from analyzeFactoryProvenance:
 * - `sites`: U1 calls (matched against the registry by checkRegistry);
 * - `strayReferences`: every other reference not in an approved row (red);
 * - `loaderProblems`: unresolvable local specifiers and factory-module specifiers outside
 *   an import/require position (red);
 * - `dynamicLoads`: non-literal `import()` / `require()` (compared with REVIEWED_DYNAMIC_LOADS).
 */
export function discoverConstructionSites(sources, provenance) {
  const sites = []
  const strayReferences = []
  const loaderProblems = []
  const dynamicLoads = []
  const { shapes, ctx } = provenance
  for (const { file, source, ast } of sources) {
    const shape = shapes.get(file)
    const local = fileContext(shape, ctx, computeBindings(shape, ctx))
    const consts = collectTopLevelConsts(ast)
    for (const { line, spec, resolved } of shape.edges) {
      if (resolved.kind === 'unresolved') {
        loaderProblems.push(
          `${file}:${line} '${spec}' is a local specifier the gate cannot resolve (${resolved.reason}) — fail closed`
        )
      }
    }
    const loadNodes = new Set()
    for (const load of shape.loads) {
      loadNodes.add(load.node)
      if (load.spec == null) dynamicLoads.push({ file, line: load.line, node: load.node })
    }
    walk(ast, (node, ancestors) => {
      if (node.type === 'ImportDeclaration' || node.type === 'ExportAllDeclaration') return 'skip'
      if (node.type === 'ExportNamedDeclaration' && node.source) return 'skip'
      const parent = ancestors[ancestors.length - 1]
      const field = fieldOf(parent, node)
      if (loadNodes.has(node)) {
        const entry = dynamicLoads.find((load) => load.node === node)
        if (entry) entry.function = enclosingFunctionName(ancestors)
      }
      const spec =
        node.type === 'Literal' || node.type === 'TemplateLiteral' ? stringLiteral(node) : null
      if (spec != null) {
        const specifierPosition =
          (parent?.type === 'ImportExpression' && field === 'source') ||
          (requireArgument(parent) && parent.arguments[0] === node)
        const resolved =
          spec.startsWith('./') || spec.startsWith('../')
            ? resolveSpecifier(file, spec, ctx.isFile)
            : null
        if (
          !specifierPosition &&
          resolved?.kind === 'module' &&
          ctx.exportsOf(resolved.file).size > 0
        ) {
          loaderProblems.push(
            `${file}:${node.loc.start.line} '${spec}' names factory module ${resolved.file} outside an import/require specifier (in ${enclosingFunctionName(ancestors)}) — an unreviewed loader`
          )
        }
        return undefined
      }
      if (
        node.type === 'Identifier' &&
        (isNameOnly(node, parent, field) || isBindingPosition(node, ancestors))
      )
        return undefined
      const value = valueOf(node, local)
      if (!value) return undefined
      const use = approvedUse(value, parent, field)
      if (use === 'U1') {
        sites.push(extractSite(file, parent, value.kind, consts, source, ancestors.slice(0, -1)))
        return undefined
      }
      if (use) return undefined
      strayReferences.push({
        file,
        line: node.loc.start.line,
        name: source.slice(node.start, node.end),
        function: enclosingFunctionName(ancestors),
        use: `${parent?.type ?? 'Program'}.${field ?? '?'}`,
      })
      return undefined
    })
  }
  return {
    sites,
    strayReferences,
    loaderProblems,
    dynamicLoads: dynamicLoads.map(({ node, ...rest }) => rest),
  }
}

// ---------------------------------------------------------------------------
// F1 — table projection (design §2)

const normalizeText = (text) => String(text).replace(/\s+/gu, '')

function isFrozenObjectCall(node) {
  return (
    node?.type === 'CallExpression' &&
    node.callee.type === 'MemberExpression' &&
    !node.callee.computed &&
    node.callee.object.type === 'Identifier' &&
    node.callee.object.name === 'Object' &&
    keyName(node.callee.property) === 'freeze' &&
    node.arguments.length === 1 &&
    node.arguments[0].type === 'ObjectExpression'
  )
}

/** `export const TABLE = Object.freeze({ k: Object.freeze({ envPrefix: '…', keyspaceId: '…', … }) })` */
function checkFrozenTable(ast, tableName) {
  for (const statement of ast.body) {
    const declaration = statement.type === 'ExportNamedDeclaration' ? statement.declaration : null
    if (declaration?.type !== 'VariableDeclaration') continue
    const declarator = declaration.declarations.find(
      (entry) => entry.id.type === 'Identifier' && entry.id.name === tableName
    )
    if (!declarator) continue
    if (declaration.kind !== 'const') return `${tableName} is not declared with export const`
    if (!isFrozenObjectCall(declarator.init)) return `${tableName} is not Object.freeze({ … })`
    for (const prop of declarator.init.arguments[0].properties) {
      if (prop.type !== 'Property' || !isFrozenObjectCall(prop.value)) {
        return `${tableName} entry is not Object.freeze({ … })`
      }
      for (const field of ['envPrefix', 'keyspaceId']) {
        const entry = prop.value.arguments[0].properties.find(
          (inner) => inner.type === 'Property' && keyName(inner.key, inner.computed) === field
        )
        if (stringLiteral(entry?.value) == null) {
          return `${tableName}.${keyName(prop.key, prop.computed)}.${field} is not a string literal`
        }
      }
    }
    return null
  }
  return `no top-level \`export const ${tableName}\``
}

// A registry selector is intentionally pinned to conservative syntax rather than
// inferred from an arbitrary function body. The sole supported identity is a local,
// module-level FunctionDeclaration. Any other same-name binding or assignment is a
// replaceable seam and is refused file-wide (ordinary keys/references do not count).
function selectorBindingKind(node, ancestors) {
  if (!isBindingPosition(node, ancestors)) return null
  const parent = ancestors[ancestors.length - 1]
  const grand = ancestors[ancestors.length - 2]
  if (parent?.type === 'FunctionDeclaration' && parent.id === node && grand?.type === 'Program') {
    return 'supported module-level FunctionDeclaration'
  }
  return 'unsupported binding or assignment'
}

// `<binding>.p` may be read, not written / called / walked into (design §2.2-4).
function isProjectionRead(member, ancestors) {
  const grand = ancestors[ancestors.length - 1]
  const field = fieldOf(grand, member)
  if (!grand) return true
  if (isBindingPosition(member, ancestors)) return false // assignment / for-of / pattern target
  if (grand.type === 'UpdateExpression') return false
  if (grand.type === 'UnaryExpression' && grand.operator === 'delete') return false
  if (grand.type === 'MemberExpression' && field === 'object') return false
  if ((grand.type === 'CallExpression' || grand.type === 'NewExpression') && field === 'callee')
    return false
  if (grand.type === 'TaggedTemplateExpression' && field === 'tag') return false
  return true
}

/**
 * Table sites with a `projection`: the binding passed to the factory must be a direct
 * projection of the frozen table and every reference to it a plain member read.
 * Returns problem strings (empty = the contract holds).
 */
export function inspectTableProjections(sources, registry) {
  const problems = []
  const byFile = new Map(sources.map((entry) => [entry.file, entry]))
  for (const row of registry.STORAGE_KEYSPACES) {
    row.sites.forEach((declared) => {
      if (!declared.projection) return
      const { binding, init, selector } = declared.projection
      const tableName = declared.table?.export
      const at = `${declared.file}#${declared.function} [${row.envPrefix}] projection`
      const loaded = byFile.get(declared.file)
      if (!loaded) {
        problems.push(`${at}: ${declared.file} not scanned`)
        return
      }
      const { ast, source } = loaded
      const frozen = checkFrozenTable(ast, tableName)
      if (frozen) problems.push(`${at}: ${frozen} — the projection needs an immutable table`)
      const functions = []
      const tableDeclarations = []
      const selectorBindings = []
      walk(ast, (node, ancestors) => {
        if (FUNCTION_TYPES.has(node.type)) {
          if (ownFunctionName(node, ancestors[ancestors.length - 1]) === declared.function)
            functions.push(node)
        }
        if (
          node.type === 'Identifier' &&
          node.name === tableName &&
          isBindingPosition(node, ancestors)
        ) {
          tableDeclarations.push(node)
        }
        if (node.type === 'Identifier' && node.name === selector) {
          const kind = selectorBindingKind(node, ancestors)
          if (kind) selectorBindings.push({ node, kind })
        }
        return undefined
      })
      if (tableDeclarations.length !== 1) {
        problems.push(
          `${at}: ${tableName} is declared ${tableDeclarations.length} times in ${declared.file} — shadowed or reassigned table`
        )
      }
      if (functions.length !== 1) {
        problems.push(`${at}: ${declared.function} defined ${functions.length} times`)
        return
      }
      const supportedSelectors = selectorBindings.filter(
        (entry) => entry.kind === 'supported module-level FunctionDeclaration'
      )
      if (selectorBindings.length !== 1 || supportedSelectors.length !== 1) {
        problems.push(
          `${at}: selector \`${selector}\` must be exactly one local module-level FunctionDeclaration in ${declared.file}; found ${supportedSelectors.length} supported declaration(s) and ${selectorBindings.length - supportedSelectors.length} competing binding(s)/assignment(s) — parameters, destructuring, nested declarations and reassignment are refused`
        )
      }
      const fn = functions[0]
      const declarations = []
      const references = []
      let call = null
      walk(fn, (node, ancestors) => {
        const parent = ancestors[ancestors.length - 1]
        const field = fieldOf(parent, node)
        if (
          !call &&
          node.type === 'CallExpression' &&
          node.callee.type === 'Identifier' &&
          node.callee.name === declared.callee
        ) {
          call = node
        }
        if (node.type !== 'Identifier' || node.name !== binding) return undefined
        if (isNameOnly(node, parent, field)) return undefined
        if (isBindingPosition(node, ancestors)) {
          declarations.push({ node, parent, field, depth: ancestors.length })
          return undefined
        }
        const member = parent?.type === 'MemberExpression' && field === 'object'
        references.push({
          node,
          ok: member && !parent.computed && isProjectionRead(parent, ancestors.slice(0, -1)),
          text: member
            ? `${source.slice(parent.start, parent.end)} (${ancestors[ancestors.length - 2]?.type})`
            : `${binding} (${parent?.type}.${field})`,
        })
        return undefined
      })
      const topLevel = fn.body?.type === 'BlockStatement' ? fn.body.body : []
      const declarationStatement = topLevel.find(
        (statement) =>
          statement.type === 'VariableDeclaration' &&
          statement.declarations.some(
            (entry) => entry.id.type === 'Identifier' && entry.id.name === binding
          )
      )
      const declarator = declarationStatement?.declarations.find(
        (entry) => entry.id.type === 'Identifier' && entry.id.name === binding
      )
      if (declarations.length !== 1 || !declarator || declarations[0].node !== declarator.id) {
        problems.push(
          `${at}: \`${binding}\` must be declared exactly once, at the top level of ${declared.function} (found ${declarations.length}${declarator ? '' : ', none at top level'}) — shadowed or rebound projection`
        )
      }
      if (declarator) {
        const actual = declarator.init
          ? source.slice(declarator.init.start, declarator.init.end)
          : ''
        if (declarationStatement.kind !== 'const')
          problems.push(
            `${at}: \`${binding}\` is declared with ${declarationStatement.kind}, not const`
          )
        const direct =
          declarator.init?.type === 'MemberExpression' &&
          declarator.init.computed &&
          declarator.init.object.type === 'Identifier' &&
          declarator.init.object.name === tableName &&
          declarator.init.property.type === 'CallExpression'
        const actualSelector = direct ? declarator.init.property.callee : null
        if (actualSelector?.type !== 'Identifier' || actualSelector.name !== selector) {
          problems.push(
            `${at}: projection selector is \`${actualSelector ? source.slice(actualSelector.start, actualSelector.end) : 'not an identifier'}\` but the registry declares \`${selector}\``
          )
        }
        if (!direct || normalizeText(actual) !== normalizeText(init)) {
          problems.push(
            `${at}: projection init is \`${actual}\` but ${REGISTRY_FILE} [${row.envPrefix}].sites[].projection.init = \`${init}\` — not a direct projection of ${tableName}`
          )
        }
        if (call && declarator.start > call.start)
          problems.push(`${at}: \`${binding}\` is declared after the ${declared.callee}(…) call`)
      }
      for (const reference of references) {
        if (!reference.ok) {
          problems.push(
            `${declared.file}:${reference.node.loc.start.line} [${row.envPrefix}] projection use \`${reference.text}\` in ${declared.function} — \`${binding}\` may only be read as \`${binding}.<field>\` (no write, alias, clone, call or nested access)`
          )
        }
      }
    })
  }
  return problems
}

// ---------------------------------------------------------------------------
// G2 — env-name sites

/**
 * Push every complete env name in `text`; return true when the text also assembles
 * one from an unpinned value:
 * - any `STORAGE_…` token running into a HOLE (`STORAGE_PRIMARY_${x}`, `STORAGE_${kind}_X`);
 * - a bare prefix with no suffix (`'STORAGE_PRIMARY_' + x`, `STORAGE_PRIMARY_*` prose);
 * - text ending in a partial prefix (`'STORAGE_PRI' + …`, `['STORAGE', …].join('_')`).
 */
function scanTextForEnvNames(text, push) {
  let isDynamic = ENV_BARE_PREFIX_RE.test(text)
  for (const match of text.matchAll(STORAGE_TOKEN_RE)) {
    if (text[match.index + match[0].length] === HOLE) isDynamic = true
  }
  const trailing = TRAILING_STORAGE_RE.exec(text)?.[1]
  if (trailing && ENV_FULL_PREFIXES.some((prefix) => prefix.startsWith(trailing))) isDynamic = true
  for (const match of text.matchAll(ENV_NAME_RE)) {
    if (text[match.index + match[0].length] !== HOLE) push({ name: match[0] })
  }
  return isDynamic
}

/**
 * Literal STORAGE_(PRIMARY|SHADOW_READ|SHADOW_WRITE)_<X> names anywhere in strings,
 * resolvable templates, member property names and object keys (comments are not in
 * the AST), plus "dynamic" sites where such a name is assembled from a value the
 * file does not pin (template / concatenation).
 */
export function discoverEnvNameSites(sources) {
  const names = []
  const dynamic = []
  for (const { file, ast } of sources) {
    const consts = collectTopLevelConsts(ast)
    const pushName = (line, fn) => (hit) => names.push({ file, line, function: fn, name: hit.name })
    const visit = (node, ancestors) => {
      const line = node.loc?.start?.line
      if (node.type === 'TemplateLiteral') {
        const fn = enclosingFunctionName(ancestors)
        if (scanTextForEnvNames(partiallyResolveTemplate(node, consts), pushName(line, fn))) {
          dynamic.push({ file, line, function: fn })
        }
        // still descend into expressions (nested templates / literals), not the quasis
        for (const expr of node.expressions) walk(expr, visit, [...ancestors, node])
        return 'skip'
      }
      if (node.type === 'Literal' && typeof node.value === 'string') {
        const fn = enclosingFunctionName(ancestors)
        if (scanTextForEnvNames(node.value, pushName(line, fn)))
          dynamic.push({ file, line, function: fn })
        return undefined
      }
      if (node.type === 'Identifier') {
        const fn = enclosingFunctionName(ancestors)
        scanTextForEnvNames(node.name, pushName(line, fn))
        return undefined
      }
      return undefined
    }
    walk(ast, visit)
  }
  return { names, dynamic }
}

// ---------------------------------------------------------------------------
// envPrefix literals (migrate tables, HPI_KEYSPACES, call sites …)

export function discoverEnvPrefixLiterals(sources) {
  const hits = []
  for (const { file, ast } of sources) {
    walk(ast, (node, ancestors) => {
      if (node.type !== 'Property' || keyName(node.key, node.computed) !== 'envPrefix')
        return undefined
      const literal = literalValue(node.value)
      if (literal.ok && typeof literal.value === 'string') {
        hits.push({
          file,
          line: node.loc.start.line,
          function: enclosingFunctionName(ancestors),
          value: literal.value,
        })
      }
      return undefined
    })
  }
  return hits
}

// ---------------------------------------------------------------------------
// G7 — function index and test titles

/**
 * name → { refs, calls, trueKeys, count }: every identifier / member-property /
 * object-key name used inside the function, the subset that is called (`f()` or
 * `x.f()`), and object keys set to literal `true` (`{ requireNativeCas: true }`).
 * `count` > 1 means several functions share the name — G7 refuses to pick one.
 */
export function indexFunctions(ast) {
  const index = new Map()
  walk(ast, (node, ancestors) => {
    if (!FUNCTION_TYPES.has(node.type)) return undefined
    const name = ownFunctionName(node, ancestors[ancestors.length - 1])
    if (!name) return undefined
    const entry = index.get(name) || {
      refs: new Set(),
      calls: new Set(),
      trueKeys: new Set(),
      count: 0,
    }
    entry.count += 1
    walk(node.body, (inner) => {
      if (inner.type === 'Identifier') entry.refs.add(inner.name)
      if (
        inner.type === 'Property' &&
        inner.value?.type === 'Literal' &&
        inner.value.value === true
      ) {
        const key = keyName(inner.key, inner.computed)
        if (key) entry.trueKeys.add(key)
      }
      if (inner.type === 'CallExpression' || inner.type === 'NewExpression') {
        const callee = inner.callee
        if (callee.type === 'Identifier') entry.calls.add(callee.name)
        else if (callee.type === 'MemberExpression') {
          const property = keyName(callee.property, callee.computed)
          if (property) entry.calls.add(property)
        }
      }
      return undefined
    })
    index.set(name, entry)
    return undefined
  })
  return index
}

const TEST_FNS = new Set(['it', 'test'])

function testCallee(callee) {
  if (callee.type === 'Identifier') return TEST_FNS.has(callee.name)
  if (callee.type === 'MemberExpression' && callee.object.type === 'Identifier') {
    return (
      TEST_FNS.has(callee.object.name) &&
      ['only', 'skip', 'concurrent', 'fails'].includes(keyName(callee.property))
    )
  }
  if (callee.type === 'CallExpression' && callee.callee.type === 'MemberExpression') {
    const inner = callee.callee
    return (
      inner.object.type === 'Identifier' &&
      TEST_FNS.has(inner.object.name) &&
      ['each', 'for'].includes(keyName(inner.property))
    )
  }
  return false
}

const NOT_RUN_MODIFIERS = new Set(['skip', 'todo', 'fails', 'skipIf', 'runIf'])

/** True when a call's callee chain carries a modifier that skips or inverts the test. */
function isNotRunCall(node) {
  for (let callee = node?.callee; callee; ) {
    if (callee.type === 'MemberExpression') {
      if (NOT_RUN_MODIFIERS.has(keyName(callee.property, callee.computed))) return true
      callee = callee.object
    } else if (callee.type === 'CallExpression') {
      callee = callee.callee
    } else {
      return false
    }
  }
  return false
}

/** Titles of tests that actually run: `it.skip`, `describe.skip(…)` bodies, `it.fails` … are left out. */
export function collectTestTitles(ast) {
  const titles = new Set()
  walk(ast, (node, ancestors) => {
    if (node.type === 'CallExpression' && isNotRunCall(node)) return 'skip'
    if (node.type !== 'CallExpression' || !testCallee(node.callee)) return undefined
    if (
      ancestors.some((ancestor) => ancestor.type === 'CallExpression' && isNotRunCall(ancestor))
    ) {
      return undefined
    }
    const literal = literalValue(node.arguments[0])
    if (literal.ok && typeof literal.value === 'string') titles.add(literal.value)
    return undefined
  })
  return titles
}

// ---------------------------------------------------------------------------
// Comparison — every check returns problems as strings that name the file/field
// to change. Inputs are plain data so tests can feed single-defect fixtures.

const FACTORIES = new Set(['hybrid', 'singleton', 'prefix', 'append-log', 'tracked-stocks'])
const SITE_FACTORIES = new Set([
  'hybrid',
  'singleton',
  'prefix',
  'env-resolver',
  'append-log',
  'tracked-stocks',
])
const OBSERVE_KINDS = new Set([
  'hybrid-store',
  'hybrid-factory',
  'injected-backend',
  'mode-fn',
  'unobserved',
])
const PRIMARIES = new Set(['gcs', 'vercel', 'local'])
const CONSTRUCTION_FIELDS = ['authoritySource', 'promoteOnFallback', 'storagePolicyFallback']
const REGISTRY_FILE = 'api/_lib/storage-keyspace-registry.js'

function splitRef(ref) {
  const index = typeof ref === 'string' ? ref.lastIndexOf('#') : -1
  if (index <= 0 || index === ref.length - 1) return null
  return { file: ref.slice(0, index), fn: ref.slice(index + 1) }
}

/** Every `file#fn` / witness file the registry points at (for the CLI to index). */
export function registryReferencedFiles(registry) {
  const functionFiles = new Set()
  const witnessFiles = new Set()
  for (const row of registry.STORAGE_KEYSPACES) {
    for (const role of row.roles || []) {
      for (const writer of role.writers || []) {
        const ref = splitRef(writer)
        if (ref) functionFiles.add(ref.file)
      }
      const guard = role.runtimeGuard?.guardPresent
      if (!guard) continue
      for (const ref of [guard.guard, ...(guard.invokedFrom || []).map((entry) => entry?.fn)]) {
        const split = splitRef(ref)
        if (split) functionFiles.add(split.file)
      }
      if (guard.witness?.file) witnessFiles.add(guard.witness.file)
    }
  }
  return { functionFiles: [...functionFiles].sort(), witnessFiles: [...witnessFiles].sort() }
}

function validateRegistryShape(registry, problems) {
  const rows = registry.STORAGE_KEYSPACES
  const where = (row) => `${REGISTRY_FILE} [${row?.envPrefix ?? '?'}]`
  const scenarioIds = new Set(DIAG_SCENARIOS.map((scenario) => scenario.id))
  const casContracts = new Set(registry.CAS_CONTRACTS)
  const contracts = new Set(registry.ROLE_CONTRACTS)
  const statuses = new Set(registry.A0_GUARD_STATUSES)
  const seen = new Set()
  for (const row of rows) {
    if (!row?.envPrefix || typeof row.envPrefix !== 'string') {
      problems.push(`${REGISTRY_FILE}: row without envPrefix`)
      continue
    }
    if (seen.has(row.envPrefix)) problems.push(`${where(row)}: duplicate envPrefix`)
    seen.add(row.envPrefix)
    if (!row.keyspaceId) problems.push(`${where(row)}.keyspaceId missing`)
    if (!FACTORIES.has(row.factory)) problems.push(`${where(row)}.factory "${row.factory}" unknown`)
    if (!PRIMARIES.has(row.effectivePrimaryDefault)) {
      problems.push(
        `${where(row)}.effectivePrimaryDefault "${row.effectivePrimaryDefault}" invalid`
      )
    }
    if (!OBSERVE_KINDS.has(row.observe?.kind)) problems.push(`${where(row)}.observe.kind invalid`)
    if (row.observe?.kind === 'unobserved' && !row.observe.reason) {
      problems.push(`${where(row)}.observe: unobserved needs a reason`)
    }
    if (!Array.isArray(row.sites) || row.sites.length === 0)
      problems.push(`${where(row)}.sites empty`)
    for (const site of row.sites || []) {
      if (!SITE_FACTORIES.has(site?.factory))
        problems.push(`${where(row)}.sites: factory "${site?.factory}" unknown`)
      // A table site is matched by file + function only; without these three the gate
      // would accept any envPrefix/keyspaceId expression there (Codex R1 F1).
      if (site?.table && site.factory === 'hybrid') {
        const c = site.construct
        if (
          typeof site.callee !== 'string' ||
          typeof site.argText?.envPrefix !== 'string' ||
          typeof site.argText?.keyspaceId !== 'string' ||
          !c?.module ||
          !c?.export ||
          !Array.isArray(c?.args) ||
          !c?.seamOption ||
          // the probe spies on the same name the AST sees being called
          c.seamOption !== site.callee
        ) {
          problems.push(
            `${where(row)}.sites: hybrid table site needs callee, argText {envPrefix, keyspaceId} and construct {module, export, args, seamOption === callee}`
          )
        }
        // FIX2 §2.1: the argText binding must be a declared direct projection of the table.
        const p = site.projection
        if (
          typeof p?.binding !== 'string' ||
          typeof p?.init !== 'string' ||
          typeof p?.selector !== 'string' ||
          site.argText?.envPrefix !== `${p.binding}.envPrefix` ||
          site.argText?.keyspaceId !== `${p.binding}.keyspaceId` ||
          !p.init.startsWith(`${site.table.export}[`)
        ) {
          problems.push(
            `${where(row)}.sites: hybrid table site needs projection {binding, init, selector} with argText = <binding>.envPrefix / <binding>.keyspaceId and init = ${site.table.export}[…]`
          )
        }
      }
    }
    if (row.sites?.[0]?.file !== row.definedIn) {
      problems.push(`${where(row)}.definedIn must equal sites[0].file`)
    }
    if (row.factory === 'hybrid') {
      if (!row.construction || CONSTRUCTION_FIELDS.some((field) => !(field in row.construction))) {
        problems.push(
          `${where(row)}.construction must declare ${CONSTRUCTION_FIELDS.join('/')} (null = factory default)`
        )
      }
    } else if (row.construction !== null) {
      problems.push(`${where(row)}.construction must be null for factory ${row.factory} (N/A)`)
    }
    if (!Array.isArray(row.envAliases)) problems.push(`${where(row)}.envAliases must be an array`)
    if (typeof row.diag?.listed !== 'boolean' || !Array.isArray(row.diag?.knownMismatch)) {
      problems.push(`${where(row)}.diag must be { listed: boolean, knownMismatch: [] }`)
    }
    for (const entry of row.diag?.knownMismatch || []) {
      const [scenario, field] = String(entry).split(':')
      if (!scenarioIds.has(scenario) || !POLICY_FIELDS.includes(field)) {
        problems.push(`${where(row)}.diag.knownMismatch "${entry}" is not <scenario>:<field>`)
      }
    }
    const roleNames = new Map()
    for (const role of row.roles || []) {
      const at = `${where(row)} role ${role?.role ?? '?'}`
      if (!role?.role) problems.push(`${where(row)}: role without name`)
      if (roleNames.has(role?.role)) problems.push(`${at}: duplicate role`)
      roleNames.set(role?.role, role)
      if (!contracts.has(role?.contract))
        problems.push(`${at}.contract "${role?.contract}" unknown`)
      if (!Array.isArray(role?.writers) || role.writers.length === 0)
        problems.push(`${at}.writers empty`)
      for (const writer of role?.writers || []) {
        if (!splitRef(writer)) problems.push(`${at}.writers "${writer}" is not file#function`)
      }
      const guard = role?.runtimeGuard || {}
      if (guard.status === 'enforced') {
        problems.push(
          `${at}: runtimeGuard.status 'enforced' is forbidden in A0 — enforced rows ship with their guard and mutation test in 1119-B`
        )
      } else if (!statuses.has(guard.status)) {
        problems.push(
          `${at}: runtimeGuard.status "${guard.status}" not in ${[...statuses].join('|')}`
        )
      }
      if (casContracts.has(role?.contract)) {
        if (guard.status !== 'pending')
          problems.push(`${at}: ${role.contract} role must be runtimeGuard.status 'pending' in A0`)
        if (guard.status === 'pending' && !guard.finding && !guard.guardPresent) {
          problems.push(`${at}: pending needs a finding or guardPresent`)
        }
      } else if (role?.contract === 'lww' && guard.status !== 'not-required') {
        problems.push(`${at}: lww role must be runtimeGuard.status 'not-required'`)
      }
      if (guard.guardPresent) {
        const gp = guard.guardPresent
        if (!splitRef(gp.guard)) problems.push(`${at}.guardPresent.guard is not file#function`)
        if (!Array.isArray(gp.invokedFrom))
          problems.push(`${at}.guardPresent.invokedFrom must be an array`)
        if (!gp.witness?.file || !gp.witness?.testName)
          problems.push(`${at}.guardPresent.witness needs file + testName`)
      }
    }
    for (const role of row.roles || []) {
      if (role?.bypassOf == null) continue
      const target = roleNames.get(role.bypassOf)
      if (!target || !casContracts.has(target.contract)) {
        problems.push(
          `${where(row)} role ${role.role}.bypassOf "${role.bypassOf}" must name a CAS/create-only role of the same row`
        )
      }
    }
  }
}

function rowsBy(registry) {
  return new Map(registry.STORAGE_KEYSPACES.map((row) => [row.envPrefix, row]))
}

function argValue(site, name) {
  return site.args?.[name] ?? { kind: 'absent' }
}

/** G1: construction sites ⇄ registry rows (both ways), runtime tables, envPrefix literals. */
function checkConstructionSites(ctx) {
  const { inputs, problems, rows, byPrefix, probeOk } = ctx
  const matchedRowSites = new Set()
  const matchCounts = new Map()
  const siteKey = (row, index) => `${row.envPrefix}#${index}`
  const siteMatchesRow = []
  for (const site of inputs.sites) {
    const at = `${site.file}:${site.line} ${site.callee}(…)`
    if (site.factory === 'unknown') {
      problems.push(
        `${at}: factory reached through a computed member — rewrite as a direct call or register it`
      )
      continue
    }
    if (site.unresolvedArgs) {
      problems.push(
        `${at}: argument object is not a plain literal (${site.unresolvedArgs}) — the gate cannot read envPrefix/authority`
      )
    }
    const envPrefix = argValue(site, 'envPrefix')
    const candidates = []
    rows.forEach((row) => {
      row.sites.forEach((declared, index) => {
        if (declared.file !== site.file || declared.factory !== site.factory) return
        if (
          envPrefix.kind === 'literal' &&
          !declared.table &&
          !declared.customResolver &&
          row.envPrefix === envPrefix.value
        ) {
          candidates.push({ row, index })
        } else if (envPrefix.kind === 'absent' && declared.customResolver) {
          candidates.push({ row, index })
        } else if (
          envPrefix.kind === 'unresolved' &&
          declared.table &&
          declared.function === site.function
        ) {
          candidates.push({ row, index })
        }
      })
    })
    if (candidates.length === 0) {
      const what =
        envPrefix.kind === 'literal'
          ? `envPrefix '${envPrefix.value}'`
          : envPrefix.kind === 'absent'
            ? 'no envPrefix (custom resolver)'
            : `computed envPrefix (${envPrefix.text}) in ${site.function}`
      problems.push(`${at}: ${what} is not registered — add a row (or a site) to ${REGISTRY_FILE}`)
      continue
    }
    if (envPrefix.kind === 'literal' && new Set(candidates.map((c) => c.row.envPrefix)).size > 1) {
      problems.push(`${at}: matches more than one registry row`)
    }
    if (envPrefix.kind === 'absent' && argValue(site, 'resolveStoragePolicy').kind !== 'present') {
      problems.push(`${at}: no envPrefix and no resolveStoragePolicy`)
    }
    for (const { row, index } of candidates) {
      matchedRowSites.add(siteKey(row, index))
      siteMatchesRow.push({ site, row, declared: row.sites[index] })
      matchCounts.set(siteKey(row, index), (matchCounts.get(siteKey(row, index)) || 0) + 1)
    }
  }
  // One declared site ⇄ one construction call: a second envPrefix-less store in the
  // last-success file, or a second dynamic call in the HPI factory, must not be
  // absorbed into an existing row.
  for (const row of rows) {
    row.sites.forEach((declared, index) => {
      const count = matchCounts.get(siteKey(row, index)) || 0
      if (count > 1) {
        problems.push(
          `${REGISTRY_FILE} [${row.envPrefix}]: declared ${declared.factory} site in ${declared.file}${declared.function ? `#${declared.function}` : ''} matches ${count} construction calls — give each call its own row/site`
        )
      }
    })
  }
  for (const stray of inputs.strayReferences) {
    problems.push(
      `${stray.file}:${stray.line} ${stray.name} used as a value (unapproved use: ${stray.use}) in ${stray.function} — a factory-bearing value may only be called, aliased, destructured, member-read or exported (APPROVED_USES U1–U7); an unreviewed construction path`
    )
  }
  const tableRows = new Map()
  for (const row of rows) {
    row.sites.forEach((declared, index) => {
      if (declared.table) {
        const id = `${declared.table.module}#${declared.table.export}`
        if (!tableRows.has(id)) tableRows.set(id, [])
        tableRows.get(id).push(row)
      }
      if (declared.factory === 'append-log') {
        // Built inside the excluded append-log body; existence is proven by the runtime
        // table check below plus the G5 observation through getAppendLogStorageMode.
        matchedRowSites.add(siteKey(row, index))
        return
      }
      if (declared.factory === 'tracked-stocks') {
        const names = new Set(
          inputs.envNames.filter((hit) => hit.file === declared.file).map((hit) => hit.name)
        )
        const missing = envNamesFor(row.envPrefix).filter((name) => !names.has(name))
        if (missing.length) {
          problems.push(
            `${REGISTRY_FILE} [${row.envPrefix}]: ${declared.file} no longer reads ${missing.join(', ')} — stale site`
          )
        } else {
          matchedRowSites.add(siteKey(row, index))
        }
        if (declared.keyspaceConst) {
          const value = inputs.fileConsts?.get(declared.file)?.get(declared.keyspaceConst)
          if (value !== row.keyspaceId) {
            problems.push(
              `${REGISTRY_FILE} [${row.envPrefix}].keyspaceId '${row.keyspaceId}' ≠ ${declared.file} ${declared.keyspaceConst} '${value}'`
            )
          }
        }
        return
      }
      if (!matchedRowSites.has(siteKey(row, index))) {
        problems.push(
          `${REGISTRY_FILE} [${row.envPrefix}]: no ${declared.factory} construction found in ${declared.file}${declared.function ? `#${declared.function}` : ''} — stale row/site`
        )
      }
    })
  }
  for (const [id, tableOwners] of tableRows) {
    const table = probeOk ? inputs.probe.tables?.[id] : null
    if (!Array.isArray(table)) {
      problems.push(`${id}: runtime table not observed (${table?.error ?? 'probe failed'})`)
      continue
    }
    const actual = new Map(table.map((entry) => [entry.envPrefix, entry.keyspaceId]))
    const declared = new Set(tableOwners.map((row) => row.envPrefix))
    for (const envPrefix of actual.keys()) {
      if (!declared.has(envPrefix))
        problems.push(`${id}: envPrefix '${envPrefix}' is not registered in ${REGISTRY_FILE}`)
    }
    for (const row of tableOwners) {
      if (!actual.has(row.envPrefix)) {
        problems.push(`${REGISTRY_FILE} [${row.envPrefix}]: not in ${id} — stale row`)
      } else if (actual.get(row.envPrefix) !== row.keyspaceId) {
        problems.push(
          `${REGISTRY_FILE} [${row.envPrefix}].keyspaceId '${row.keyspaceId}' ≠ ${id} '${actual.get(row.envPrefix)}'`
        )
      }
    }
  }
  for (const hit of inputs.envPrefixLiterals) {
    if (!byPrefix.has(hit.value)) {
      problems.push(
        `${hit.file}:${hit.line} envPrefix '${hit.value}' (in ${hit.function}) is not registered in ${REGISTRY_FILE}`
      )
    }
  }
  return siteMatchesRow
}

/** keyspaceId, G3 hybrid construction args, G4 CAS/create-only ⇒ authoritySource 'remote'. */
function checkConstructionArgs(ctx, siteMatchesRow) {
  const { problems, casContracts } = ctx
  const g4 = []
  for (const { site, row, declared } of siteMatchesRow) {
    const at = `${site.file}:${site.line}`
    // Table sites are checked against the runtime table. A custom-resolver singleton
    // (last-success) splits one store into per-access keyspaces in its descriptor, so
    // the store-level keyspaceId is pinned on the declared site instead of the row.
    if (declared.table && site.factory === 'hybrid') {
      if (declared.callee !== site.callee) {
        problems.push(
          `${at}: table-site construction calls ${site.callee}(…) but ${REGISTRY_FILE} [${row.envPrefix}].sites[].callee = ${declared.callee}`
        )
      }
      for (const name of ['envPrefix', 'keyspaceId']) {
        const actual = argValue(site, name)
        const text = actual.kind === 'unresolved' ? actual.text : `(${actual.kind})`
        if (text !== declared.argText?.[name]) {
          problems.push(
            `${at}: table-site ${name} is \`${text}\` but ${REGISTRY_FILE} [${row.envPrefix}].sites[].argText.${name} = \`${declared.argText?.[name]}\``
          )
        }
      }
    }
    if (!declared.table && site.factory !== 'env-resolver') {
      const keyspaceId = argValue(site, 'keyspaceId')
      const expected = declared.customResolver ? declared.keyspaceId : row.keyspaceId
      const owner = declared.customResolver ? 'sites[].keyspaceId' : 'keyspaceId'
      if (keyspaceId.kind !== 'literal') {
        problems.push(`${at}: keyspaceId is not a literal/same-file const (${keyspaceId.kind})`)
      } else if (keyspaceId.value !== expected) {
        problems.push(
          `${at}: keyspaceId '${keyspaceId.value}' ≠ ${REGISTRY_FILE} [${row.envPrefix}].${owner} '${expected}'`
        )
      }
    }
    if (site.factory !== 'hybrid') continue
    for (const field of CONSTRUCTION_FIELDS) {
      const actual = argValue(site, field)
      const expected = row.construction?.[field]
      if (actual.kind === 'unresolved') {
        problems.push(
          `${at}: ${field} is not a literal or same-file const (${actual.text}) — fail closed`
        )
      } else if (actual.kind === 'absent' && expected !== null) {
        problems.push(
          `${at}: ${field} not passed (factory default) but ${REGISTRY_FILE} [${row.envPrefix}].construction.${field} = ${JSON.stringify(expected)}`
        )
      } else if (actual.kind === 'literal' && actual.value !== expected) {
        problems.push(
          `${at}: ${field} = ${JSON.stringify(actual.value)} but ${REGISTRY_FILE} [${row.envPrefix}].construction.${field} = ${JSON.stringify(expected)}`
        )
      }
    }
    const casRoles = (row.roles || []).filter((role) => casContracts.has(role.contract))
    if (casRoles.length) {
      const authority = argValue(site, 'authoritySource')
      const value =
        authority.kind === 'absent'
          ? "'local' (factory default)"
          : authority.kind === 'literal'
            ? `'${authority.value}'`
            : `unresolved (${authority.text})`
      const ok = authority.kind === 'literal' && authority.value === 'remote'
      g4.push({ envPrefix: row.envPrefix, ok, roles: casRoles.map((role) => role.role) })
      if (!ok) {
        problems.push(
          `${at}: [${row.envPrefix}] declares ${casRoles.map((role) => `${role.role}:${role.contract}`).join(', ')} but authoritySource is ${value} — #1119 item 3 requires 'remote'`
        )
      }
    }
  }
  return g4
}

/**
 * G1/G3 runtime half for table sites: what the factory really passes to the store
 * factory (captured through its injection seam in the child) must equal the row.
 */
function checkConstructionCapture(ctx) {
  const { inputs, problems, rows, probeOk } = ctx
  for (const row of rows) {
    row.sites.forEach((declared, index) => {
      if (!declared.construct) return
      const where = `${REGISTRY_FILE} [${row.envPrefix}] ${declared.construct.export}(${(declared.construct.args || []).map((arg) => JSON.stringify(arg)).join(', ')})`
      const byScenario = probeOk ? inputs.probe.constructions?.[`${row.envPrefix}#${index}`] : null
      const expected = {
        envPrefix: row.envPrefix,
        keyspaceId: row.keyspaceId,
        ...Object.fromEntries(
          CONSTRUCTION_FIELDS.map((field) => [field, row.construction?.[field] ?? null])
        ),
      }
      for (const scenario of CONSTRUCT_SCENARIOS) {
        const seen = byScenario?.error ? byScenario : byScenario?.[scenario.id]
        const label = `${where} [env ${scenario.id}]`
        if (!Array.isArray(seen)) {
          problems.push(
            `${label}: construction args not captured through ${declared.construct.seamOption} (${seen?.error ?? 'probe failed / missing'})`
          )
          continue
        }
        if (seen.length !== 1) {
          problems.push(
            `${label}: ${declared.construct.seamOption} was called ${seen.length} times — expected exactly one construction`
          )
          continue
        }
        const [actual] = seen
        for (const [field, value] of Object.entries(expected)) {
          if ((actual[field] ?? null) !== value) {
            problems.push(
              `${label}: passes ${field} = ${JSON.stringify(actual[field] ?? null)} to the store factory but the row says ${JSON.stringify(value)}`
            )
          }
        }
      }
    })
  }
}

/**
 * FIX2: provenance / loader problems, reviewed non-literal loads (identity + count, both
 * ways), table projection contract, and the runtime freeze of every projected table.
 */
function checkFactoryProvenance(ctx) {
  const { inputs, problems, rows, probeOk } = ctx
  for (const problem of inputs.provenanceProblems || []) problems.push(problem)
  for (const problem of inputs.loaderProblems || []) problems.push(problem)
  for (const problem of inputs.projectionProblems || []) problems.push(problem)
  const reviewed = inputs.reviewedDynamicLoads ?? REVIEWED_DYNAMIC_LOADS
  const actual = new Map()
  for (const load of inputs.dynamicLoads || []) {
    const id = `${load.file}#${load.function}`
    const entry = actual.get(id) || { count: 0, lines: [] }
    entry.count += 1
    entry.lines.push(load.line)
    actual.set(id, entry)
  }
  for (const [id, entry] of actual) {
    if (!Object.hasOwn(reviewed, id)) {
      problems.push(
        `${id.replace('#', ' ')} (line ${entry.lines.join(',')}): non-literal import()/require() specifier can load a factory module — not in REVIEWED_DYNAMIC_LOADS`
      )
    } else if (reviewed[id].count !== entry.count) {
      problems.push(
        `${id.replace('#', ' ')}: ${entry.count} non-literal load(s) (line ${entry.lines.join(',')}) but REVIEWED_DYNAMIC_LOADS says ${reviewed[id].count}`
      )
    }
  }
  for (const id of Object.keys(reviewed)) {
    if (!actual.has(id))
      problems.push(`REVIEWED_DYNAMIC_LOADS '${id}': no longer found — stale entry`)
  }
  const projected = new Set()
  for (const row of rows) {
    for (const declared of row.sites) {
      if (declared.projection && declared.table)
        projected.add(`${declared.table.module}#${declared.table.export}`)
    }
  }
  for (const id of projected) {
    const frozen = probeOk ? inputs.probe.tableFrozen?.[id] : null
    if (!frozen || frozen.table !== true || frozen.entries !== true) {
      problems.push(
        `${id}: projected table is not deep-frozen at runtime (${JSON.stringify(frozen ?? 'not observed')}) — a projection of a mutable table proves nothing`
      )
    }
  }
}

/** G2: every STORAGE_* name in source maps to a row; dynamic sites equal the reviewed list. */
function checkEnvNames(ctx) {
  const { inputs, problems, rows, byPrefix, registry } = ctx
  const allowed = new Map()
  for (const row of rows) {
    for (const name of envNamesFor(row.envPrefix)) allowed.set(name, row.envPrefix)
    for (const alias of row.envAliases || []) allowed.set(alias, row.envPrefix)
  }
  const seenNames = new Set()
  for (const hit of inputs.envNames) {
    seenNames.add(hit.name)
    if (!allowed.has(hit.name)) {
      problems.push(
        `${hit.file}:${hit.line} ${hit.name} (in ${hit.function}) is not a registered keyspace env name or envAlias in ${REGISTRY_FILE}`
      )
    }
  }
  for (const row of rows) {
    for (const alias of row.envAliases || []) {
      if (!seenNames.has(alias))
        problems.push(
          `${REGISTRY_FILE} [${row.envPrefix}].envAliases '${alias}' is read nowhere — stale alias`
        )
    }
  }
  const dynamicActual = new Map()
  for (const hit of inputs.envDynamic) {
    const key = `${hit.file}#${hit.function}`
    const entry = dynamicActual.get(key) || { count: 0, lines: [] }
    entry.count += 1
    entry.lines.push(hit.line)
    dynamicActual.set(key, entry)
  }
  const dynamicDeclared = new Map()
  for (const entry of registry.REVIEWED_DYNAMIC_ENV_SITES) {
    dynamicDeclared.set(`${entry.file}#${entry.function}`, entry)
    for (const envPrefix of entry.covers || []) {
      if (!byPrefix.has(envPrefix))
        problems.push(
          `${REGISTRY_FILE} REVIEWED_DYNAMIC_ENV_SITES ${entry.file}#${entry.function} covers unknown '${envPrefix}'`
        )
    }
  }
  for (const [key, actual] of dynamicActual) {
    const declared = dynamicDeclared.get(key)
    if (!declared) {
      problems.push(
        `${key.replace('#', ' ')} (line ${actual.lines.join(',')}): STORAGE_* env name assembled from an unpinned value — not in REVIEWED_DYNAMIC_ENV_SITES`
      )
    } else if (declared.count !== actual.count) {
      problems.push(
        `${key.replace('#', ' ')}: ${actual.count} dynamic env-name site(s) (line ${actual.lines.join(',')}) but REVIEWED_DYNAMIC_ENV_SITES says ${declared.count}`
      )
    }
  }
  for (const key of dynamicDeclared.keys()) {
    if (!dynamicActual.has(key))
      problems.push(
        `${REGISTRY_FILE} REVIEWED_DYNAMIC_ENV_SITES ${key}: no longer found — stale entry`
      )
  }
  return undefined
}

/** G5: what the real code reports with no env set (child process) vs effectivePrimaryDefault. */
function checkEffectivePrimary(ctx) {
  const { inputs, problems, rows, probeOk } = ctx
  const unobserved = []
  for (const row of rows) {
    if (row.observe?.kind === 'unobserved') {
      unobserved.push({
        id: `${row.envPrefix} @ observe`,
        envPrefix: row.envPrefix,
        reason: row.observe.reason,
      })
      continue
    }
    if (!probeOk) continue
    const seen = inputs.probe.observations?.[row.envPrefix]?.unset
    if (!seen || seen.error) {
      problems.push(
        `[${row.envPrefix}] effective policy not observed: ${seen?.error ?? 'missing'} — fix ${REGISTRY_FILE} [${row.envPrefix}].observe`
      )
      continue
    }
    if (seen.primary !== row.effectivePrimaryDefault) {
      problems.push(
        `[${row.envPrefix}] with no env the store runs on '${seen.primary}', but ${REGISTRY_FILE} [${row.envPrefix}].effectivePrimaryDefault = '${row.effectivePrimaryDefault}'`
      )
    }
    if (seen.shadowRead || seen.shadowWrite) {
      problems.push(
        `[${row.envPrefix}] with no env the store has shadowRead=${seen.shadowRead} shadowWrite=${seen.shadowWrite}; the registry assumes both off`
      )
    }
  }
  for (const row of rows) {
    for (const declared of row.sites) {
      if (declared.unobserved)
        unobserved.push({
          id: `${row.envPrefix} @ ${declared.file}`,
          envPrefix: row.envPrefix,
          reason: `${declared.file}: ${declared.unobserved}`,
        })
    }
  }
  // Ratchet: unobserved is a coverage hole, so the set is pinned by identity — a new
  // hole (or switching an observed row to `unobserved`) is red until REVIEWED_UNOBSERVED
  // and its pinning test are changed; a reviewed hole that got observed must be removed.
  const reviewed = inputs.reviewedUnobserved ?? REVIEWED_UNOBSERVED
  const seenIds = new Set(unobserved.map((entry) => entry.id))
  for (const entry of unobserved) {
    if (!Object.hasOwn(reviewed, entry.id)) {
      problems.push(
        `[${entry.envPrefix}] '${entry.id}' is unobserved but not in REVIEWED_UNOBSERVED (${Object.keys(reviewed).length} reviewed) — observe it via ${REGISTRY_FILE} [${entry.envPrefix}].observe, or extend REVIEWED_UNOBSERVED in scripts/lib/storage-keyspace-discovery.mjs together with its pinning test`
      )
    }
  }
  for (const id of Object.keys(reviewed)) {
    if (!seenIds.has(id)) {
      problems.push(
        `REVIEWED_UNOBSERVED '${id}' is no longer unobserved — remove it (ratchet: the reviewed set only shrinks)`
      )
    }
  }
  return { unobserved, reviewedCount: Object.keys(reviewed).length }
}

/** G6: diag output vs store observation; the mismatch set must equal knownMismatch exactly. */
function checkDiag(ctx) {
  const { inputs, problems, rows, byPrefix, probeOk } = ctx
  const diagMismatches = []
  if (probeOk) {
    const diagUnset = inputs.probe.diag?.unset || []
    const diagListed = new Set(diagUnset.map((policy) => policy.prefix))
    for (const prefix of diagListed) {
      if (!byPrefix.has(prefix))
        problems.push(
          `api/__diag/storage.js lists '${prefix}', which is not registered in ${REGISTRY_FILE}`
        )
    }
    for (const row of rows) {
      if (row.diag?.listed && !diagListed.has(row.envPrefix)) {
        problems.push(
          `${REGISTRY_FILE} [${row.envPrefix}].diag.listed = true but api/__diag/storage.js does not list it`
        )
      }
      if (!row.diag?.listed && diagListed.has(row.envPrefix)) {
        problems.push(
          `api/__diag/storage.js lists ${row.envPrefix} but ${REGISTRY_FILE} [${row.envPrefix}].diag.listed = false`
        )
      }
    }
    for (const row of rows) {
      if (!row.diag?.listed || !diagListed.has(row.envPrefix)) continue
      const actual = new Set()
      for (const scenario of DIAG_SCENARIOS) {
        // #1373 changes the append-log rows under explicit env; compare only unset.
        if (row.factory === 'append-log' && scenario.id !== 'unset') continue
        const diagRow = (inputs.probe.diag?.[scenario.id] || []).find(
          (policy) => policy.prefix === row.envPrefix
        )
        const seen = inputs.probe.observations?.[row.envPrefix]?.[scenario.id]
        if (!diagRow || !seen || seen.error || seen.unobserved) {
          problems.push(
            `[${row.envPrefix}] diag scenario ${scenario.id} cannot be compared (${seen?.error ?? 'missing observation or diag row'})`
          )
          continue
        }
        for (const field of POLICY_FIELDS) {
          if (diagRow[field] !== seen[field]) {
            actual.add(`${scenario.id}:${field}`)
            diagMismatches.push({
              envPrefix: row.envPrefix,
              scenario: scenario.id,
              field,
              diag: diagRow[field],
              store: seen[field],
            })
          }
        }
      }
      const declared = new Set(row.diag.knownMismatch)
      for (const entry of actual) {
        if (!declared.has(entry))
          problems.push(
            `[${row.envPrefix}] diag differs from the store on ${entry} — not in ${REGISTRY_FILE} [${row.envPrefix}].diag.knownMismatch`
          )
      }
      for (const entry of declared) {
        if (!actual.has(entry))
          problems.push(
            `[${row.envPrefix}] diag now agrees with the store on ${entry} — remove it from ${REGISTRY_FILE} [${row.envPrefix}].diag.knownMismatch`
          )
      }
    }
  }
  return diagMismatches
}

/** G7: writer / guard / invocation / witness pointers. */
function checkRolePointers(ctx) {
  const { inputs, problems, rows } = ctx
  const fnRefs = (ref) => {
    const split = splitRef(ref)
    return split ? inputs.functionIndexes.get(split.file)?.get(split.fn) : undefined
  }
  const ambiguous = (ref, at) => {
    const entry = fnRefs(ref)
    if (entry && entry.count > 1) {
      problems.push(
        `${at}: ${ref} names ${entry.count} functions in that file — pointer is ambiguous`
      )
    }
  }
  const pendingNoGuard = []
  const pendingWithGuard = []
  const bypasses = []
  for (const row of rows) {
    for (const role of row.roles || []) {
      const at = `${REGISTRY_FILE} [${row.envPrefix}] role ${role.role}`
      for (const writer of role.writers || []) {
        if (!fnRefs(writer)) problems.push(`${at}.writers: ${writer} not found`)
        ambiguous(writer, `${at}.writers`)
      }
      if (role.bypassOf)
        bypasses.push({
          envPrefix: row.envPrefix,
          role: role.role,
          bypassOf: role.bypassOf,
          writers: role.writers,
        })
      const guard = role.runtimeGuard || {}
      if (guard.status !== 'pending') continue
      const gp = guard.guardPresent
      if (!gp) {
        pendingNoGuard.push({
          envPrefix: row.envPrefix,
          role: role.role,
          contract: role.contract,
          finding: guard.finding,
          blockedBy: guard.blockedBy,
        })
        continue
      }
      pendingWithGuard.push({
        envPrefix: row.envPrefix,
        role: role.role,
        contract: role.contract,
        guard: gp.guard,
        witness: gp.witness,
      })
      const guardFn = fnRefs(gp.guard)
      const guardName = splitRef(gp.guard)?.fn
      ambiguous(gp.guard, `${at}.guardPresent.guard`)
      if (!guardFn) problems.push(`${at}.guardPresent.guard ${gp.guard} not found`)
      else if (gp.checks && !guardFn.refs.has(gp.checks)) {
        problems.push(`${at}.guardPresent.guard ${gp.guard} no longer references ${gp.checks}`)
      }
      for (const entry of gp.invokedFrom || []) {
        const invoker = fnRefs(entry?.fn)
        ambiguous(entry?.fn, `${at}.guardPresent.invokedFrom`)
        // default: the invoker must CALL the guard; an explicit `via` must be called too
        // (`getStore()`) or be an object key set to literal true (`requireNativeCas: true`)
        // — a mere mention such as `requireNativeCas: false` does not count.
        const via = entry?.via || guardName
        const reached = Boolean(
          invoker?.calls.has(via) || (entry?.via && invoker?.trueKeys.has(via))
        )
        if (!invoker) problems.push(`${at}.guardPresent.invokedFrom ${entry?.fn} not found`)
        else if (!reached) {
          problems.push(
            `${at}.guardPresent.invokedFrom ${entry.fn} no longer ${entry.via ? `calls or sets ${entry.via}: true` : `calls ${guardName}`}`
          )
        }
      }
      if (!inputs.trackedFiles.has(gp.witness?.file)) {
        problems.push(
          `${at}.guardPresent.witness ${gp.witness?.file} is not tracked (git ls-files)`
        )
      } else if (!inputs.testTitles.get(gp.witness.file)?.has(gp.witness.testName)) {
        problems.push(
          `${at}.guardPresent.witness: no test titled ${JSON.stringify(gp.witness.testName)} in ${gp.witness.file}`
        )
      }
    }
  }
  return { pendingNoGuard, pendingWithGuard, bypasses }
}

/**
 * Pure comparison. `inputs`:
 *   registry       { STORAGE_KEYSPACES, REVIEWED_DYNAMIC_ENV_SITES, ROLE_CONTRACTS, CAS_CONTRACTS, A0_GUARD_STATUSES }
 *   sites, strayReferences, loaderProblems, dynamicLoads   discoverConstructionSites(...)
 *   provenanceProblems          analyzeFactoryProvenance(...).problems
 *   projectionProblems          inspectTableProjections(...)
 *   reviewedDynamicLoads        fixture tests only; the CLI never sets it (REVIEWED_DYNAMIC_LOADS)
 *   envNames, envDynamic        discoverEnvNameSites(...)
 *   envPrefixLiterals           discoverEnvPrefixLiterals(...)
 *   fileConsts     Map file → Map const → value (for keyspaceConst sites)
 *   probe          { observations, diag, tables, tableFrozen, constructions } from the child (or an error string)
 *   reviewedUnobserved  fixture tests only; the CLI never sets it (REVIEWED_UNOBSERVED)
 *   functionIndexes Map file → Map fn → { refs, calls }
 *   testTitles     Map file → Set titles
 *   trackedFiles   Set of `git ls-files --cached` paths
 */
export function checkRegistry(inputs) {
  const { registry } = inputs
  const problems = []
  validateRegistryShape(registry, problems)
  const rows = registry.STORAGE_KEYSPACES.filter((row) => row?.envPrefix)
  const probeOk = Boolean(inputs.probe) && typeof inputs.probe === 'object'
  if (!probeOk) problems.push(`probe failed: ${inputs.probe ?? 'no output'}`)
  const ctx = {
    inputs,
    problems,
    registry,
    rows,
    byPrefix: rowsBy(registry),
    casContracts: new Set(registry.CAS_CONTRACTS),
    probeOk,
  }
  const siteMatchesRow = checkConstructionSites(ctx)
  const g4 = checkConstructionArgs(ctx, siteMatchesRow)
  checkConstructionCapture(ctx)
  checkFactoryProvenance(ctx)
  checkEnvNames(ctx)
  const { unobserved, reviewedCount: unobservedReviewed } = checkEffectivePrimary(ctx)
  const diagMismatches = checkDiag(ctx)
  const { pendingNoGuard, pendingWithGuard, bypasses } = checkRolePointers(ctx)

  const counts = {}
  for (const row of rows) counts[row.factory] = (counts[row.factory] || 0) + 1
  return {
    problems,
    report: {
      rowCount: rows.length,
      counts,
      g4,
      // CAS roles on factories without an authoritySource argument (singleton /
      // append-log / tracked-stocks): G4 does not apply; they stay in the pending lists.
      g4NotApplicable: rows
        .filter(
          (row) =>
            row.factory !== 'hybrid' &&
            (row.roles || []).some((role) => ctx.casContracts.has(role.contract))
        )
        .map((row) => `${row.envPrefix}(${row.factory})`),
      pendingNoGuard,
      pendingWithGuard,
      bypasses,
      diagMismatches,
      diagUnlisted: rows.filter((row) => !row.diag?.listed).map((row) => row.envPrefix),
      unobserved,
      unobservedReviewed,
      dynamicFunctions: registry.REVIEWED_DYNAMIC_ENV_SITES.length,
      dynamicSites: registry.REVIEWED_DYNAMIC_ENV_SITES.reduce(
        (sum, entry) => sum + entry.count,
        0
      ),
      siteCount: inputs.sites.length,
      envNameCount: inputs.envNames.length,
    },
  }
}

export function formatReport(report, { probeEnvKeys = [], elapsedMs = null } = {}) {
  const lines = []
  const factoryCounts = Object.entries(report.counts)
    .map(([factory, count]) => `${factory} ${count}`)
    .join(' / ')
  lines.push(
    `storage keyspace registry PASS (#1119 A0): ${report.rowCount} keyspaces = ${factoryCounts}`
  )
  lines.push(
    `  construction sites ${report.siteCount}; literal env-name sites ${report.envNameCount}; reviewed dynamic env-name sites ${report.dynamicSites} in ${report.dynamicFunctions} functions`
  )
  lines.push(
    `  probe env whitelist: ${probeEnvKeys.join(', ') || '(none)'}${elapsedMs == null ? '' : `; ${elapsedMs} ms`}`
  )
  lines.push(
    '  scope: a registration / consistency check of a trusted repo, not a JavaScript value-flow verifier;'
  )
  lines.push(
    '  sites are those the listed roots + AST provenance rules (literal import/export, named require, U1–U7) recognise'
  )
  const g4ok = report.g4.filter((entry) => entry.ok).length
  lines.push(
    `G4 CAS/create-only ⇒ authoritySource 'remote': ${g4ok}/${report.g4.length} hybrid keyspaces`
  )
  lines.push(
    '  (only the construction argument — NOT a native CAS guarantee; local/vercel overrides still reach machine-local or plain writes)'
  )
  lines.push(
    `  N/A, factory has no authoritySource (${report.g4NotApplicable.length}): ${report.g4NotApplicable.join(', ')}`
  )
  lines.push(`pending · no runtime guard (${report.pendingNoGuard.length}):`)
  for (const entry of report.pendingNoGuard) {
    lines.push(
      `  ${entry.envPrefix}/${entry.role} [${entry.contract}]${entry.blockedBy ? ` blockedBy ${entry.blockedBy}` : ''} — ${entry.finding}`
    )
  }
  lines.push(
    `pending · guard present, per-method coverage unproven → 1119-B (${report.pendingWithGuard.length}):`
  )
  for (const entry of report.pendingWithGuard) {
    lines.push(`  ${entry.envPrefix}/${entry.role} [${entry.contract}] guard ${entry.guard}`)
  }
  lines.push(
    `bypass-capable plain writers on CAS/create-only objects (${report.bypasses.length}; not deleted here):`
  )
  for (const entry of report.bypasses) {
    lines.push(
      `  ${entry.envPrefix}/${entry.role} bypassOf ${entry.bypassOf}: ${entry.writers.join(', ')}`
    )
  }
  const byRow = new Map()
  for (const entry of report.diagMismatches) {
    const list = byRow.get(entry.envPrefix) || []
    list.push(`${entry.scenario}:${entry.field} diag=${entry.diag} store=${entry.store}`)
    byRow.set(entry.envPrefix, list)
  }
  lines.push(`diag known misreports (F6 → A2 after #1373) — ${byRow.size} keyspaces:`)
  for (const [envPrefix, list] of byRow) lines.push(`  ${envPrefix}: ${list.join('; ')}`)
  lines.push(
    `diag does not list (${report.diagUnlisted.length}): ${report.diagUnlisted.join(', ')}`
  )
  lines.push(
    `unobserved (${report.unobserved.length}; ratchet: ${report.unobservedReviewed} reviewed in REVIEWED_UNOBSERVED):`
  )
  for (const entry of report.unobserved) lines.push(`  ${entry.envPrefix}: ${entry.reason}`)
  lines.push(
    'NOT proven by this gate: writer completeness (every write site declared; raw gcsWrite/blobPut callers),'
  )
  lines.push(
    '  per-method guard coverage, native GCS/Vercel atomicity, production env values (API vs workers vs scripts),'
  )
  lines.push(
    '  F5 (promoteOnFallback=false does not mean no promotion/fallback), computed env keys with no STORAGE text,'
  )
  lines.push(
    `  anything inside the whole-file exclusions (${Object.keys(ENV_NAME_EXCLUSIONS).join(', ')}),`
  )
  lines.push(`  and source outside ${SCAN_ROOTS.join('/')} or outside .js/.jsx/.mjs/.cjs.`)
  lines.push(
    '  Registry-declared selectors are pinned to one local module-level FunctionDeclaration (F1.1/N11); this conservative file-wide refusal is not general callback semantic proof.'
  )
  lines.push(
    '  Unhandled remaining limitations: createRequire / renamed require loaders (F2.3/N8–N9; REVIEWED_DYNAMIC_LOADS pins identity + count only),'
  )
  lines.push(
    '  and scope-unaware same-name refusal (N13), query/hash specifiers (N14), extensionless facades (N15);'
  )
  lines.push(
    '  the table projection checks AST text/shape + deep-freeze and observes 4 env cells, not other branches.'
  )
  return lines.join('\n')
}
