// @ts-check

/**
 * Watchlist reference-label gate.
 *
 * What this gate proves:
 * - every reviewed consumer in CANONICAL_CONSUMERS directly imports its
 *   required named exports declared by src/lib/watchlistReference.js, calls its
 *   required functions, and sends at least one canonical label result to a
 *   recognized same-file output sink;
 * - a canonical import cannot launder a statically constructed protected label:
 *   detection is AST-based and independent of identifier spelling or line
 *   distance, including statically resolvable concatenation/template/i18n
 *   tables;
 * - code-extension candidates are scanned across the repo (not only src/),
 *   subject to the explicit exclusions printed by the CLI; JSON is additionally
 *   scanned only under the roots named in JSON_SCAN_ROOTS.
 *
 * What this gate does NOT prove:
 * - complete interprocedural/runtime provenance. Dynamic character generation,
 *   remote or excluded-resource i18n, and arbitrary wrapper/re-export/control
 *   flow are outside this bounded static analysis;
 * - that every output in a contracted file is canonical. The sink check is an
 *   existential same-file proof, while the static-label ban catches recognizable
 *   competing branches. A fully dynamic competing branch can still evade it;
 * - discovery of a brand-new consumer that has neither a canonical import nor
 *   recognizable protected vocabulary/watchlist context.
 *
 * The CLI prints these known gaps on every pass and failure. Do not broaden a
 * test name or review claim beyond the guarantees above.
 */

import { readFileSync, readdirSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { extname, join, posix, relative, resolve, sep } from 'node:path'
import ts from 'typescript'

export const CANONICAL_FILE = 'src/lib/watchlistReference.js'
const GATE_FILE = 'scripts/check-reference-surface.mjs'

const CANONICAL_LABEL_FUNCTIONS = new Set([
  'getWatchlistPriceSourceLabel',
  'formatWatchlistReferenceSegment',
])
const CANONICAL_LABEL_VALUES = new Set(['WATCHLIST_REFERENCE_UNAVAILABLE'])

/**
 * Direct-consumer allowlist. Adding a wrapper, hook, or render surface that
 * imports the authority is a review event: it must be added here with the exact
 * imports/calls/label source it relies on. This prevents a "clean refactor" from
 * silently moving provenance out of the gate's reviewed surface.
 */
export const CANONICAL_CONSUMERS = new Map([
  [
    'src/components/watchlist/WatchlistRow.jsx',
    Object.freeze({
      purpose: 'watchlist row reference-price label and as-of chip',
      requiredImports: Object.freeze([
        'getWatchlistPriceSourceLabel',
        'resolveWatchlistPriceSource',
      ]),
      requiredCalls: Object.freeze(['getWatchlistPriceSourceLabel', 'resolveWatchlistPriceSource']),
      labelSources: Object.freeze(['getWatchlistPriceSourceLabel']),
    }),
  ],
  [
    'src/components/watchlist/WatchlistFocus.jsx',
    Object.freeze({
      purpose: 'watchlist focus-card reference-price chip',
      requiredImports: Object.freeze([
        'getWatchlistPriceSourceLabel',
        'resolveWatchlistPriceSource',
      ]),
      requiredCalls: Object.freeze(['getWatchlistPriceSourceLabel', 'resolveWatchlistPriceSource']),
      labelSources: Object.freeze(['getWatchlistPriceSourceLabel']),
    }),
  ],
  [
    'src/components/reports/MorningNoteSection.jsx',
    Object.freeze({
      purpose: 'morning-note watchlist alert render copy',
      requiredImports: Object.freeze([
        'formatWatchlistReferenceSegment',
        'WATCHLIST_REFERENCE_UNAVAILABLE',
      ]),
      requiredCalls: Object.freeze(['formatWatchlistReferenceSegment']),
      labelSources: Object.freeze(['formatWatchlistReferenceSegment']),
    }),
  ],
  [
    'src/lib/morningNoteBuilder.js',
    Object.freeze({
      purpose: 'morning-note watchlist alert text builder',
      requiredImports: Object.freeze([
        'formatWatchlistReferenceSegment',
        'WATCHLIST_REFERENCE_UNAVAILABLE',
      ]),
      requiredCalls: Object.freeze(['formatWatchlistReferenceSegment']),
      labelSources: Object.freeze(['formatWatchlistReferenceSegment']),
    }),
  ],
  [
    'src/lib/promptTemplateCatalog.js',
    Object.freeze({
      purpose: 'AI prompt watchlist reference-price segment',
      requiredImports: Object.freeze(['formatWatchlistReferenceSegment']),
      requiredCalls: Object.freeze(['formatWatchlistReferenceSegment']),
      labelSources: Object.freeze(['formatWatchlistReferenceSegment']),
    }),
  ],
  [
    'src/lib/weeklyExportViewModel.js',
    Object.freeze({
      purpose: 'PR-C weekly export market and manual watchlist reference segment',
      requiredImports: Object.freeze(['formatWatchlistReferenceSegment']),
      requiredCalls: Object.freeze(['formatWatchlistReferenceSegment']),
      labelSources: Object.freeze(['formatWatchlistReferenceSegment']),
    }),
  ],
])

/**
 * Exact, count-bounded exception. A file-level allowance is intentionally not
 * enough: the one reviewed form-field label may occur once, so a second copy or
 * another protected label still fails.
 */
export const ALLOWED = new Map([
  [
    'src/components/watchlist/WatchlistEditor.jsx',
    'One form-field label for a user-entered manual value; it is not provenance asserted by a rendered quote chip.',
  ],
])

const ALLOWED_OCCURRENCE_COUNTS = new Map([
  ['src/components/watchlist/WatchlistEditor.jsx', new Map([['手動參考價', 1]])],
])

export const JSON_SCAN_ROOTS = Object.freeze([
  'src',
  'api',
  'agent-bridge-standalone',
  'scripts',
  'config',
  'schemas',
])

const CODE_EXTENSIONS = new Set(['.js', '.jsx', '.mjs', '.cjs', '.ts', '.tsx'])
const EXCLUDED_DIRECTORY_NAMES = new Set([
  '.git',
  '.tmp',
  '.vite',
  '__mocks__',
  '__tests__',
  'coverage',
  'dist',
  'docs',
  'node_modules',
  'playwright-report',
  'public',
  'test',
  'test-results',
  'tests',
])
const EXCLUDED_TOP_LEVEL_DIRECTORIES = new Set(['blob-backup', 'checkpoints', 'data'])
const TEST_FILE_PATTERN = /\.(?:test|spec)\.(?:[cm]?[jt]sx?|json)$/u
const RUNTIME_OR_PACKAGE_JSON_PATTERN =
  /(?:^agent-bridge-standalone\/data\/|(?:^|\/)package(?:-lock)?\.json$)/u
const WATCHLIST_PATH_PATTERN = /(?:^|\/)watchlist(?:\/|[^/]*)/iu
const PRICE_LABEL_BINDING_PATTERN =
  /^(?:watchlist.*label|price(?:source)?label|reference(?:price)?label|sourceLabel)$/iu
const DOMAIN_VALUES = new Set(['market', 'manual', 'missing'])
const SPECIFIC_LABELS = new Set(['手動參考價', '報價未取得'])
const PROTECTED_LABELS = Object.freeze(['手動參考價', '報價未取得', '收盤價', '參考價'])
const MAX_STATIC_PATTERNS = 32

export const KNOWN_GAPS = Object.freeze([
  Object.freeze({
    id: 'G1',
    summary:
      'Runtime-generated labels and remote or excluded-resource i18n are not evaluated; String.fromCharCode/decoder-style construction can evade static vocabulary detection.',
  }),
  Object.freeze({
    id: 'G2',
    summary:
      'Canonical-to-sink provenance is bounded and existential within one file, not a universal interprocedural proof for every render path or prop.',
  }),
  Object.freeze({
    id: 'G3',
    summary:
      'A new consumer outside reviewed paths that uses only dynamic or synonymous copy, with no canonical import or protected static vocabulary, can remain undiscovered.',
  }),
])

/**
 * @typedef {'ignored' | 'clean' | 'authority' | 'canonical' | 'allowed' | 'irrelevant' | 'violation'} SurfaceStatus
 */

/**
 * @typedef {{
 *   file: string,
 *   token: string,
 *   value: string,
 *   line: number,
 *   anchor: string,
 *   contextual: boolean,
 * }} LabelOccurrence
 */

/**
 * @typedef {{
 *   importsCanonicalModule: boolean,
 *   namedImports: Map<string, string>,
 *   calledExports: Set<string>,
 *   sinkExports: Set<string>,
 *   sinkCount: number,
 * }} CanonicalUsage
 */

/**
 * @typedef {{
 *   file: string,
 *   status: SurfaceStatus,
 *   occurrences: LabelOccurrence[],
 *   relevantOccurrences: LabelOccurrence[],
 *   reason: string,
 *   canonicalUsage?: CanonicalUsage,
 * }} SurfaceAnalysis
 */

/**
 * @param {string} path
 * @returns {string}
 */
function toPosix(path) {
  return path.split(sep).join('/')
}

/**
 * @param {string} file
 * @returns {boolean}
 */
function isExcludedFile(file) {
  return (
    file === GATE_FILE ||
    /(?:^|\/)(?:__tests__|__mocks__|tests?|fixtures)\//u.test(file) ||
    TEST_FILE_PATTERN.test(file)
  )
}

/**
 * @param {string} file
 * @returns {ts.ScriptKind}
 */
function scriptKindFor(file) {
  const extension = extname(file).toLowerCase()
  if (extension === '.jsx') return ts.ScriptKind.JSX
  if (extension === '.tsx') return ts.ScriptKind.TSX
  if (extension === '.ts') return ts.ScriptKind.TS
  if (extension === '.json') return ts.ScriptKind.JSON
  return ts.ScriptKind.JS
}

/**
 * @param {string} file
 * @param {string} source
 * @returns {ts.SourceFile}
 */
function parseSource(file, source) {
  return ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true, scriptKindFor(file))
}

/**
 * Resolve a direct relative import and require it to land on the one canonical
 * authority, rather than accepting any module with the same basename.
 *
 * @param {string} file
 * @param {string} moduleSpecifier
 * @returns {boolean}
 */
function isCanonicalModuleSpecifier(file, moduleSpecifier) {
  if (!moduleSpecifier.startsWith('.')) return false
  let resolvedPath = posix.normalize(posix.join(posix.dirname(file), moduleSpecifier))
  if (!posix.extname(resolvedPath)) resolvedPath += '.js'
  return resolvedPath === CANONICAL_FILE
}

/**
 * @param {ts.PropertyName | ts.BindingName | undefined} name
 * @returns {string | null}
 */
function propertyNameText(name) {
  if (!name) return null
  if (ts.isIdentifier(name) || ts.isStringLiteral(name) || ts.isNumericLiteral(name)) {
    return name.text
  }
  return null
}

/**
 * @param {ts.Expression} expression
 * @returns {ts.Expression}
 */
function unwrapExpression(expression) {
  let current = expression
  while (
    ts.isParenthesizedExpression(current) ||
    ts.isAsExpression(current) ||
    ts.isTypeAssertionExpression(current) ||
    ts.isNonNullExpression(current) ||
    ts.isSatisfiesExpression(current)
  ) {
    current = current.expression
  }
  return current
}

/**
 * @param {Set<string>} left
 * @param {Set<string>} right
 * @returns {Set<string>}
 */
function combinePatterns(left, right) {
  const combined = new Set()
  for (const leftValue of left) {
    for (const rightValue of right) {
      combined.add(`${leftValue}${rightValue}`)
      if (combined.size >= MAX_STATIC_PATTERNS) return combined
    }
  }
  return combined
}

/**
 * @param {ts.Expression} expression
 * @param {Map<string, ts.Expression>} bindings
 * @param {Set<string>} [seen]
 * @returns {ts.ObjectLiteralExpression | null}
 */
function resolveObjectLiteral(expression, bindings, seen = new Set()) {
  const current = unwrapExpression(expression)
  if (ts.isObjectLiteralExpression(current)) return current

  if (ts.isIdentifier(current)) {
    if (seen.has(current.text)) return null
    const initializer = bindings.get(current.text)
    if (!initializer) return null
    const nextSeen = new Set(seen)
    nextSeen.add(current.text)
    return resolveObjectLiteral(initializer, bindings, nextSeen)
  }

  if (
    ts.isCallExpression(current) &&
    ts.isPropertyAccessExpression(current.expression) &&
    ts.isIdentifier(current.expression.expression) &&
    current.expression.expression.text === 'Object' &&
    current.expression.name.text === 'freeze' &&
    current.arguments[0]
  ) {
    return resolveObjectLiteral(current.arguments[0], bindings, seen)
  }

  return null
}

/**
 * @param {ts.ObjectLiteralExpression} objectLiteral
 * @param {string} key
 * @returns {ts.Expression | null}
 */
function objectPropertyInitializer(objectLiteral, key) {
  for (const property of objectLiteral.properties) {
    if (ts.isPropertyAssignment(property) && propertyNameText(property.name) === key) {
      return property.initializer
    }
    if (ts.isShorthandPropertyAssignment(property) && property.name.text === key) {
      return property.name
    }
  }
  return null
}

/**
 * A bounded static evaluator. Unknown runtime pieces are represented by `*`;
 * this still catches a static protected prefix/suffix without pretending the
 * runtime value itself is known.
 *
 * @param {ts.Expression} expression
 * @param {Map<string, ts.Expression>} bindings
 * @param {Set<string>} [seen]
 * @returns {Set<string>}
 */
function staticPatterns(expression, bindings, seen = new Set()) {
  const current = unwrapExpression(expression)

  if (ts.isStringLiteral(current) || ts.isNoSubstitutionTemplateLiteral(current)) {
    return new Set([current.text])
  }

  if (ts.isTemplateExpression(current)) {
    let patterns = new Set([current.head.text])
    for (const span of current.templateSpans) {
      patterns = combinePatterns(patterns, staticPatterns(span.expression, bindings, seen))
      patterns = combinePatterns(patterns, new Set([span.literal.text]))
    }
    return patterns
  }

  if (ts.isBinaryExpression(current) && current.operatorToken.kind === ts.SyntaxKind.PlusToken) {
    return combinePatterns(
      staticPatterns(current.left, bindings, seen),
      staticPatterns(current.right, bindings, seen)
    )
  }

  if (ts.isConditionalExpression(current)) {
    return new Set([
      ...staticPatterns(current.whenTrue, bindings, seen),
      ...staticPatterns(current.whenFalse, bindings, seen),
    ])
  }

  if (ts.isIdentifier(current)) {
    if (seen.has(current.text)) return new Set(['*'])
    const initializer = bindings.get(current.text)
    if (!initializer) return new Set(['*'])
    const nextSeen = new Set(seen)
    nextSeen.add(current.text)
    return staticPatterns(initializer, bindings, nextSeen)
  }

  if (ts.isPropertyAccessExpression(current)) {
    const objectLiteral = resolveObjectLiteral(current.expression, bindings, seen)
    const initializer = objectLiteral
      ? objectPropertyInitializer(objectLiteral, current.name.text)
      : null
    return initializer ? staticPatterns(initializer, bindings, seen) : new Set(['*'])
  }

  if (ts.isElementAccessExpression(current) && current.argumentExpression) {
    const keyPatterns = staticPatterns(current.argumentExpression, bindings, seen)
    if (keyPatterns.size !== 1 || keyPatterns.has('*')) return new Set(['*'])
    const [key] = keyPatterns
    const objectLiteral = resolveObjectLiteral(current.expression, bindings, seen)
    const initializer = objectLiteral ? objectPropertyInitializer(objectLiteral, key) : null
    return initializer ? staticPatterns(initializer, bindings, seen) : new Set(['*'])
  }

  return new Set(['*'])
}

/**
 * @param {string} value
 * @returns {string[]}
 */
function protectedTokensIn(value) {
  const tokens = []
  const beforeBoundaries = '(（[【{「『|｜·:：*'
  const afterBoundaries = ')）]】}」』|｜·:：,，。0（(*'
  const text = value.trim()
  for (const token of PROTECTED_LABELS) {
    let index = text.indexOf(token)
    while (index >= 0) {
      const before = index === 0 ? '' : text[index - 1]
      const afterIndex = index + token.length
      const after = afterIndex >= text.length ? '' : text[afterIndex]
      const validBefore = before === '' || /\s/u.test(before) || beforeBoundaries.includes(before)
      const validAfter =
        after === '' || /\s/u.test(after) || /[1-9]/u.test(after) || afterBoundaries.includes(after)
      if (validBefore && validAfter) {
        tokens.push(token)
        break
      }
      index = text.indexOf(token, index + token.length)
    }
  }
  return tokens
}

/**
 * @param {ts.Node} node
 * @returns {boolean}
 */
function subtreeHasDomainValue(node) {
  let found = false
  const visit = (/** @type {ts.Node} */ child) => {
    if (found) return
    if (
      (ts.isStringLiteral(child) || ts.isNoSubstitutionTemplateLiteral(child)) &&
      DOMAIN_VALUES.has(child.text)
    ) {
      found = true
      return
    }
    if (
      (ts.isPropertyAssignment(child) || ts.isMethodDeclaration(child)) &&
      DOMAIN_VALUES.has(propertyNameText(child.name) || '')
    ) {
      found = true
      return
    }
    ts.forEachChild(child, visit)
  }
  visit(node)
  return found
}

/**
 * @param {ts.Node} node
 * @returns {boolean}
 */
function hasLocalLabelContext(node) {
  let current = node
  while (current.parent) {
    current = current.parent
    if (ts.isConditionalExpression(current) || ts.isSwitchStatement(current)) {
      return subtreeHasDomainValue(current)
    }
    if (ts.isVariableDeclaration(current)) {
      const name = propertyNameText(current.name)
      return Boolean(name && PRICE_LABEL_BINDING_PATTERN.test(name))
    }
    if (ts.isPropertyAssignment(current)) {
      const name = propertyNameText(current.name)
      if (name && PRICE_LABEL_BINDING_PATTERN.test(name)) return true
    }
    if (ts.isObjectLiteralExpression(current)) {
      return subtreeHasDomainValue(current)
    }
    if (ts.isStatement(current) || ts.isSourceFile(current) || ts.isFunctionLike(current)) {
      break
    }
  }
  return subtreeHasDomainValue(node)
}

/**
 * @param {string} source
 * @param {number} position
 * @returns {string}
 */
function lineAnchor(source, position) {
  const lineStart = source.lastIndexOf('\n', Math.max(0, position - 1)) + 1
  const nextLine = source.indexOf('\n', position)
  return source.slice(lineStart, nextLine === -1 ? source.length : nextLine).trim()
}

/**
 * @param {string} file
 * @param {string} source
 * @param {ts.SourceFile} sourceFile
 * @returns {LabelOccurrence[]}
 */
function findJavaScriptLabelOccurrences(file, source, sourceFile) {
  /** @type {Map<string, ts.Expression>} */
  const bindings = new Map()

  const collectBindings = (/** @type {ts.Node} */ node) => {
    if (ts.isVariableDeclaration(node) && ts.isIdentifier(node.name) && node.initializer) {
      bindings.set(node.name.text, node.initializer)
    }
    ts.forEachChild(node, collectBindings)
  }
  collectBindings(sourceFile)

  /** @type {LabelOccurrence[]} */
  const occurrences = []
  const seen = new Set()

  /**
   * @param {ts.Node} node
   */
  const visit = (node) => {
    /** @type {Set<string> | null} */
    let patterns = null
    if (ts.isJsxText(node)) {
      patterns = new Set([node.text])
    } else if (
      ts.isStringLiteral(node) ||
      ts.isNoSubstitutionTemplateLiteral(node) ||
      ts.isTemplateExpression(node) ||
      ts.isConditionalExpression(node) ||
      ts.isPropertyAccessExpression(node) ||
      ts.isElementAccessExpression(node) ||
      (ts.isBinaryExpression(node) && node.operatorToken.kind === ts.SyntaxKind.PlusToken)
    ) {
      patterns = staticPatterns(node, bindings)
    }

    if (patterns) {
      const matched = new Map()
      for (const value of patterns) {
        for (const token of protectedTokensIn(value)) {
          if (!matched.has(token)) matched.set(token, value)
        }
      }

      if (matched.size > 0) {
        const start = node.getStart(sourceFile)
        const { line } = sourceFile.getLineAndCharacterOfPosition(start)
        for (const [token, value] of matched) {
          const key = `${start}:${token}`
          if (seen.has(key)) continue
          seen.add(key)
          occurrences.push({
            file,
            token,
            value,
            line: line + 1,
            anchor: lineAnchor(source, start),
            contextual: hasLocalLabelContext(node),
          })
        }
        // The parent expression is the strongest static statement. Avoid
        // double-counting its string-literal children.
        return
      }
    }

    ts.forEachChild(node, visit)
  }
  visit(sourceFile)
  return occurrences
}

/**
 * @param {unknown} value
 * @param {string[]} keys
 * @param {(entry: { value: string, contextual: boolean }) => void} add
 */
function visitJsonStrings(value, keys, add) {
  if (typeof value === 'string') {
    add({
      value,
      contextual: keys.some((key) => DOMAIN_VALUES.has(key)),
    })
    return
  }
  if (Array.isArray(value)) {
    for (const item of value) visitJsonStrings(item, keys, add)
    return
  }
  if (value && typeof value === 'object') {
    const object = /** @type {Record<string, unknown>} */ (value)
    const objectKeys = Object.keys(object)
    const nextKeys = [...keys, ...objectKeys]
    for (const entry of Object.values(object)) visitJsonStrings(entry, nextKeys, add)
  }
}

/**
 * @param {string} file
 * @param {string} source
 * @returns {LabelOccurrence[]}
 */
function findJsonLabelOccurrences(file, source) {
  /** @type {LabelOccurrence[]} */
  const occurrences = []
  const parsed = JSON.parse(source)
  visitJsonStrings(parsed, [], ({ value, contextual }) => {
    for (const token of protectedTokensIn(value)) {
      const rawIndex = source.indexOf(value)
      const position = rawIndex >= 0 ? rawIndex : 0
      const line = source.slice(0, position).split('\n').length
      occurrences.push({
        file,
        token,
        value,
        line,
        anchor: lineAnchor(source, position),
        contextual,
      })
    }
  })
  return occurrences
}

/**
 * @param {ts.SourceFile} sourceFile
 * @returns {Set<string>}
 */
function exportedNames(sourceFile) {
  const names = new Set()
  for (const statement of sourceFile.statements) {
    const hasExport = statement.modifiers?.some(
      (modifier) => modifier.kind === ts.SyntaxKind.ExportKeyword
    )
    if (hasExport && ts.isFunctionDeclaration(statement) && statement.name) {
      names.add(statement.name.text)
    }
    if (hasExport && ts.isVariableStatement(statement)) {
      for (const declaration of statement.declarationList.declarations) {
        if (ts.isIdentifier(declaration.name)) names.add(declaration.name.text)
      }
    }
    if (ts.isExportDeclaration(statement) && statement.exportClause) {
      if (ts.isNamedExports(statement.exportClause)) {
        for (const element of statement.exportClause.elements) {
          names.add(element.name.text)
        }
      }
    }
  }
  return names
}

/**
 * @param {ts.Node} node
 * @param {Map<string, Set<string>>} taintedBindings
 * @param {Map<string, string>} namedImports
 * @returns {Set<string>}
 */
function canonicalOrigins(node, taintedBindings, namedImports) {
  const origins = new Set()

  if (ts.isIdentifier(node)) {
    for (const origin of taintedBindings.get(node.text) || []) origins.add(origin)
    const imported = namedImports.get(node.text)
    if (imported && CANONICAL_LABEL_VALUES.has(imported)) origins.add(imported)
    return origins
  }

  if (
    ts.isCallExpression(node) &&
    ts.isIdentifier(node.expression) &&
    namedImports.has(node.expression.text)
  ) {
    const imported = namedImports.get(node.expression.text)
    if (imported && CANONICAL_LABEL_FUNCTIONS.has(imported)) origins.add(imported)
  }

  ts.forEachChild(node, (child) => {
    for (const origin of canonicalOrigins(child, taintedBindings, namedImports)) {
      origins.add(origin)
    }
  })
  return origins
}

/**
 * @param {string} file
 * @param {ts.SourceFile} sourceFile
 * @returns {CanonicalUsage}
 */
function inspectCanonicalUsage(file, sourceFile) {
  let importsCanonicalModule = false
  /** @type {Map<string, string>} */
  const namedImports = new Map()

  for (const statement of sourceFile.statements) {
    if (
      !ts.isImportDeclaration(statement) ||
      !ts.isStringLiteral(statement.moduleSpecifier) ||
      !isCanonicalModuleSpecifier(file, statement.moduleSpecifier.text)
    ) {
      continue
    }
    importsCanonicalModule = true
    const namedBindings = statement.importClause?.namedBindings
    if (namedBindings && ts.isNamedImports(namedBindings)) {
      for (const element of namedBindings.elements) {
        namedImports.set(element.name.text, element.propertyName?.text || element.name.text)
      }
    }
  }

  const calledExports = new Set()
  /** @type {{ name: string, expression: ts.Expression }[]} */
  const assignments = []

  const collect = (/** @type {ts.Node} */ node) => {
    if (
      ts.isCallExpression(node) &&
      ts.isIdentifier(node.expression) &&
      namedImports.has(node.expression.text)
    ) {
      calledExports.add(namedImports.get(node.expression.text))
    }
    if (ts.isVariableDeclaration(node) && ts.isIdentifier(node.name) && node.initializer) {
      assignments.push({ name: node.name.text, expression: node.initializer })
    }
    if (
      ts.isBinaryExpression(node) &&
      node.operatorToken.kind === ts.SyntaxKind.EqualsToken &&
      ts.isIdentifier(node.left)
    ) {
      assignments.push({ name: node.left.text, expression: node.right })
    }
    ts.forEachChild(node, collect)
  }
  collect(sourceFile)

  /** @type {Map<string, Set<string>>} */
  const taintedBindings = new Map()
  let changed = true
  let rounds = 0
  while (changed && rounds < assignments.length + 2) {
    changed = false
    rounds += 1
    for (const assignment of assignments) {
      const origins = canonicalOrigins(assignment.expression, taintedBindings, namedImports)
      const previous = taintedBindings.get(assignment.name) || new Set()
      const combined = new Set([...previous, ...origins])
      if (combined.size !== previous.size) {
        taintedBindings.set(assignment.name, combined)
        changed = true
      }
    }
  }

  const sinkExports = new Set()
  let sinkCount = 0

  /**
   * @param {ts.Node} sink
   */
  const recordSink = (sink) => {
    const origins = canonicalOrigins(sink, taintedBindings, namedImports)
    if (origins.size === 0) return
    sinkCount += 1
    for (const origin of origins) sinkExports.add(origin)
  }

  const findSinks = (/** @type {ts.Node} */ node) => {
    if (ts.isReturnStatement(node) && node.expression) recordSink(node.expression)

    if (ts.isCallExpression(node)) {
      const isCreateElement =
        (ts.isIdentifier(node.expression) &&
          (node.expression.text === 'h' || node.expression.text === 'createElement')) ||
        (ts.isPropertyAccessExpression(node.expression) &&
          node.expression.name.text === 'createElement')
      const isPush =
        ts.isPropertyAccessExpression(node.expression) && node.expression.name.text === 'push'
      if (isCreateElement) {
        for (const argument of node.arguments.slice(2)) recordSink(argument)
      } else if (isPush) {
        for (const argument of node.arguments) recordSink(argument)
      }
    }

    if (ts.isJsxExpression(node) && node.expression) recordSink(node.expression)
    if (ts.isJsxAttribute(node) && node.initializer && ts.isJsxExpression(node.initializer)) {
      if (node.initializer.expression) recordSink(node.initializer.expression)
    }
    if (ts.isPropertyAssignment(node)) {
      const name = propertyNameText(node.name)
      if (name && /^(?:children|label|text)$/u.test(name)) recordSink(node.initializer)
    }

    ts.forEachChild(node, findSinks)
  }
  findSinks(sourceFile)

  return {
    importsCanonicalModule,
    namedImports,
    calledExports,
    sinkExports,
    sinkCount,
  }
}

/**
 * @param {string} source
 * @param {string} [file]
 * @returns {boolean}
 */
export function hasCanonicalImport(
  source,
  file = 'src/components/watchlist/UnreviewedConsumer.jsx'
) {
  const sourceFile = parseSource(file, source)
  return inspectCanonicalUsage(file, sourceFile).importsCanonicalModule
}

/**
 * @param {string} file
 * @param {LabelOccurrence[]} occurrences
 * @param {CanonicalUsage | undefined} usage
 * @returns {LabelOccurrence[]}
 */
function relevantOccurrences(file, occurrences, usage) {
  const fileHasSpecificLabel = occurrences.some((occurrence) =>
    SPECIFIC_LABELS.has(occurrence.token)
  )
  const fileContext =
    WATCHLIST_PATH_PATTERN.test(file) ||
    CANONICAL_CONSUMERS.has(file) ||
    usage?.importsCanonicalModule === true

  return occurrences.filter(
    (occurrence) =>
      fileContext ||
      fileHasSpecificLabel ||
      occurrence.contextual ||
      SPECIFIC_LABELS.has(occurrence.token)
  )
}

/**
 * @param {string} file
 * @param {LabelOccurrence[]} occurrences
 * @returns {{ allowed: LabelOccurrence[], remaining: LabelOccurrence[] }}
 */
function applyAllowance(file, occurrences) {
  const limits = ALLOWED_OCCURRENCE_COUNTS.get(file)
  if (!limits) return { allowed: [], remaining: occurrences }

  const used = new Map()
  const allowed = []
  const remaining = []
  for (const occurrence of occurrences) {
    const limit = limits.get(occurrence.token) || 0
    const count = used.get(occurrence.token) || 0
    if (count < limit) {
      used.set(occurrence.token, count + 1)
      allowed.push(occurrence)
    } else {
      remaining.push(occurrence)
    }
  }
  return { allowed, remaining }
}

/**
 * @param {string} file
 * @param {CanonicalUsage} usage
 * @returns {string[]}
 */
function consumerContractErrors(file, usage) {
  const contract = CANONICAL_CONSUMERS.get(file)
  if (!contract) return []
  const importedExports = new Set(usage.namedImports.values())
  const errors = []

  if (!usage.importsCanonicalModule) {
    errors.push(`does not directly import ${CANONICAL_FILE}`)
  }
  for (const requiredImport of contract.requiredImports) {
    if (!importedExports.has(requiredImport)) {
      errors.push(`missing named canonical import ${requiredImport}`)
    }
  }
  for (const requiredCall of contract.requiredCalls) {
    if (!usage.calledExports.has(requiredCall)) {
      errors.push(`does not call canonical export ${requiredCall}`)
    }
  }
  for (const labelSource of contract.labelSources) {
    if (!usage.sinkExports.has(labelSource)) {
      errors.push(
        `no recognized same-file output sink is sourced from canonical export ${labelSource}`
      )
    }
  }

  return errors
}

/**
 * Classify one production candidate. This API intentionally analyzes the
 * virtual path supplied by tests/probes, so consumer contracts and direct
 * import resolution are exercised without mutating the worktree.
 *
 * @param {string} file
 * @param {string} source
 * @returns {SurfaceAnalysis}
 */
export function analyzeReferenceSurface(file, source) {
  const normalizedFile = toPosix(file)
  if (isExcludedFile(normalizedFile)) {
    return {
      file: normalizedFile,
      status: 'ignored',
      occurrences: [],
      relevantOccurrences: [],
      reason: 'excluded test/gate file',
    }
  }

  if (normalizedFile === CANONICAL_FILE) {
    return {
      file: normalizedFile,
      status: 'authority',
      occurrences: [],
      relevantOccurrences: [],
      reason: 'canonical watchlist reference authority',
    }
  }

  try {
    if (extname(normalizedFile).toLowerCase() === '.json') {
      const occurrences = findJsonLabelOccurrences(normalizedFile, source)
      const relevant = relevantOccurrences(normalizedFile, occurrences, undefined)
      const { allowed, remaining } = applyAllowance(normalizedFile, relevant)
      if (remaining.length > 0) {
        return {
          file: normalizedFile,
          status: 'violation',
          occurrences,
          relevantOccurrences: relevant,
          reason:
            'statically declares protected watchlist reference label copy outside the canonical authority',
        }
      }
      if (allowed.length > 0) {
        return {
          file: normalizedFile,
          status: 'allowed',
          occurrences,
          relevantOccurrences: relevant,
          reason: ALLOWED.get(normalizedFile) || 'exact reviewed occurrence allowance',
        }
      }
      return {
        file: normalizedFile,
        status: occurrences.length > 0 ? 'irrelevant' : 'clean',
        occurrences,
        relevantOccurrences: relevant,
        reason:
          occurrences.length > 0
            ? 'protected vocabulary lacks statically recognizable watchlist-reference context'
            : 'no protected static label',
      }
    }

    const sourceFile = parseSource(normalizedFile, source)
    const usage = inspectCanonicalUsage(normalizedFile, sourceFile)
    const occurrences = findJavaScriptLabelOccurrences(normalizedFile, source, sourceFile)
    const relevant = relevantOccurrences(normalizedFile, occurrences, usage)
    const { allowed, remaining } = applyAllowance(normalizedFile, relevant)

    if (remaining.length > 0) {
      return {
        file: normalizedFile,
        status: 'violation',
        occurrences,
        relevantOccurrences: relevant,
        reason:
          'statically constructs protected watchlist reference label copy; a canonical import cannot launder it',
        canonicalUsage: usage,
      }
    }

    const contractErrors = consumerContractErrors(normalizedFile, usage)
    if (contractErrors.length > 0) {
      return {
        file: normalizedFile,
        status: 'violation',
        occurrences,
        relevantOccurrences: relevant,
        reason: `canonical consumer contract failed: ${contractErrors.join('; ')}`,
        canonicalUsage: usage,
      }
    }

    if (usage.importsCanonicalModule && !CANONICAL_CONSUMERS.has(normalizedFile)) {
      return {
        file: normalizedFile,
        status: 'violation',
        occurrences,
        relevantOccurrences: relevant,
        reason:
          'imports the canonical authority but is absent from CANONICAL_CONSUMERS; review and contract the new consumer',
        canonicalUsage: usage,
      }
    }

    if (CANONICAL_CONSUMERS.has(normalizedFile)) {
      const contract = CANONICAL_CONSUMERS.get(normalizedFile)
      return {
        file: normalizedFile,
        status: 'canonical',
        occurrences,
        relevantOccurrences: relevant,
        reason: `${contract.purpose}; direct named imports/calls verified and canonical label reaches ${usage.sinkCount} recognized same-file sink(s)`,
        canonicalUsage: usage,
      }
    }

    if (allowed.length > 0) {
      return {
        file: normalizedFile,
        status: 'allowed',
        occurrences,
        relevantOccurrences: relevant,
        reason: ALLOWED.get(normalizedFile) || 'exact reviewed occurrence allowance',
        canonicalUsage: usage,
      }
    }

    return {
      file: normalizedFile,
      status: occurrences.length > 0 ? 'irrelevant' : 'clean',
      occurrences,
      relevantOccurrences: relevant,
      reason:
        occurrences.length > 0
          ? 'protected vocabulary lacks statically recognizable watchlist-reference context'
          : 'no protected static label',
      canonicalUsage: usage,
    }
  } catch (error) {
    return {
      file: normalizedFile,
      status: 'violation',
      occurrences: [],
      relevantOccurrences: [],
      reason: `static analysis failed closed: ${error instanceof Error ? error.message : String(error)}`,
    }
  }
}

/**
 * @param {string} file
 * @returns {boolean}
 */
function isScannableProductionFile(file) {
  if (isExcludedFile(file)) return false
  const extension = extname(file).toLowerCase()
  if (CODE_EXTENSIONS.has(extension)) return true
  if (extension !== '.json' || RUNTIME_OR_PACKAGE_JSON_PATTERN.test(file)) return false
  const [topLevel] = file.split('/')
  return JSON_SCAN_ROOTS.includes(topLevel)
}

/**
 * @param {string} directory
 * @param {string} relativeDirectory
 * @returns {string[]}
 */
function walkProductionFiles(directory, relativeDirectory = '') {
  /** @type {string[]} */
  const files = []
  for (const entry of readdirSync(directory, { withFileTypes: true })) {
    const relativePath = relativeDirectory ? `${relativeDirectory}/${entry.name}` : entry.name
    const fullPath = join(directory, entry.name)

    if (entry.isDirectory()) {
      if (EXCLUDED_DIRECTORY_NAMES.has(entry.name)) continue
      if (!relativeDirectory && EXCLUDED_TOP_LEVEL_DIRECTORIES.has(entry.name)) continue
      files.push(...walkProductionFiles(fullPath, relativePath))
      continue
    }

    if (entry.isFile() && isScannableProductionFile(relativePath)) {
      files.push(fullPath)
    }
  }
  return files
}

/**
 * @param {SurfaceAnalysis[]} analyses
 * @returns {{ file: string, reason: string }[]}
 */
function findStaleAllowances(analyses) {
  const byFile = new Map(analyses.map((analysis) => [analysis.file, analysis]))
  const stale = []
  for (const [file, limits] of ALLOWED_OCCURRENCE_COUNTS) {
    const analysis = byFile.get(file)
    for (const [token, expected] of limits) {
      const actual =
        analysis?.occurrences.filter((occurrence) => occurrence.token === token).length || 0
      if (actual < expected) {
        stale.push({
          file,
          reason: `${ALLOWED.get(file)} Expected ${expected} static 「${token}」 occurrence(s), found ${actual}.`,
        })
      }
    }
  }
  return stale
}

/**
 * @param {SurfaceAnalysis[]} analyses
 * @returns {{ file: string, reason: string }[]}
 */
function findStaleConsumers(analyses) {
  const byFile = new Map(analyses.map((analysis) => [analysis.file, analysis]))
  const stale = []
  for (const [file, contract] of CANONICAL_CONSUMERS) {
    if (!byFile.has(file)) {
      stale.push({
        file,
        reason: `contracted consumer is missing: ${contract.purpose}`,
      })
    }
  }
  return stale
}

/**
 * @param {string} [root]
 */
export function scanReferenceSurfaces(root = process.cwd()) {
  const files = walkProductionFiles(root).sort((a, b) => a.localeCompare(b))
  const analyses = files.map((absoluteFile) => {
    const file = toPosix(relative(root, absoluteFile))
    return analyzeReferenceSurface(file, readFileSync(absoluteFile, 'utf8'))
  })

  const authorityPath = join(root, ...CANONICAL_FILE.split('/'))
  let authorityExports = new Set()
  /** @type {{ file: string, reason: string, occurrences: LabelOccurrence[], relevantOccurrences: LabelOccurrence[] }[]} */
  const authorityViolations = []
  try {
    const authoritySource = readFileSync(authorityPath, 'utf8')
    authorityExports = exportedNames(parseSource(CANONICAL_FILE, authoritySource))
    const requiredExports = new Set()
    for (const contract of CANONICAL_CONSUMERS.values()) {
      for (const name of contract.requiredImports) requiredExports.add(name)
      for (const name of contract.labelSources) requiredExports.add(name)
    }
    const missing = [...requiredExports].filter((name) => !authorityExports.has(name))
    if (missing.length > 0) {
      authorityViolations.push({
        file: CANONICAL_FILE,
        reason: `canonical authority does not export contracted name(s): ${missing.join(', ')}`,
        occurrences: [],
        relevantOccurrences: [],
      })
    }
  } catch (error) {
    authorityViolations.push({
      file: CANONICAL_FILE,
      reason: `cannot read/parse canonical authority: ${error instanceof Error ? error.message : String(error)}`,
      occurrences: [],
      relevantOccurrences: [],
    })
  }

  const topLevelCounts = new Map()
  for (const analysis of analyses) {
    const [first, second] = analysis.file.split('/')
    const topLevel = second ? first : '(repo-root)'
    topLevelCounts.set(topLevel, (topLevelCounts.get(topLevel) || 0) + 1)
  }

  return {
    scannedFiles: files.length,
    scannedCodeFiles: analyses.filter((analysis) =>
      CODE_EXTENSIONS.has(extname(analysis.file).toLowerCase())
    ).length,
    scannedJsonFiles: analyses.filter(
      (analysis) => extname(analysis.file).toLowerCase() === '.json'
    ).length,
    topLevelCounts,
    analyses,
    authorityExports,
    authorityViolations,
    violations: analyses.filter((analysis) => analysis.status === 'violation'),
    staleAllowed: findStaleAllowances(analyses),
    staleConsumers: findStaleConsumers(analyses),
  }
}

/**
 * @param {(message: string) => void} log
 */
function printKnownGaps(log) {
  for (const gap of KNOWN_GAPS) {
    log(`[reference-surface-gate] KNOWN-GAP ${gap.id} · ${gap.summary}`)
  }
}

/**
 * @param {ReturnType<typeof scanReferenceSurfaces>} result
 * @param {(message: string) => void} log
 */
function printScope(result, log) {
  const topLevels = [...result.topLevelCounts.entries()]
    .sort(([left], [right]) => left.localeCompare(right))
    .map(([name, count]) => `${name}:${count}`)
    .join(', ')
  log(
    `[reference-surface-gate] SCOPE · ${result.scannedCodeFiles} included code candidate file(s) across the repo ` +
      `(*.{js,jsx,mjs,cjs,ts,tsx}) + ${result.scannedJsonFiles} JSON file(s) only under ` +
      `[${JSON_SCAN_ROOTS.join(', ')}]; top-level counts=[${topLevels}].`
  )
  log(
    '[reference-surface-gate] EXCLUDED · tests/fixtures/docs/generated/vendor directories; ' +
      `top-level [${[...EXCLUDED_TOP_LEVEL_DIRECTORIES].join(', ')}]; ` +
      'agent-bridge runtime/package JSON; dynamic/remote resources.'
  )
}

/**
 * @param {Array<{ file: string, reason: string, relevantOccurrences?: LabelOccurrence[] }>} violations
 * @param {(message: string) => void} log
 */
function printViolations(violations, log) {
  log(
    `\n[reference-surface-gate] ✗ ${violations.length} non-canonical or uncontracted watchlist reference surface(s):`
  )
  for (const violation of violations) {
    log(`  ${violation.file} — ${violation.reason}`)
    for (const occurrence of violation.relevantOccurrences || []) {
      log(`    ${occurrence.file}:${occurrence.line} 「${occurrence.token}」 ${occurrence.anchor}`)
    }
  }
}

/**
 * @param {string} file
 * @param {string} source
 */
function runSingleFileProbe(file, source) {
  const analysis = analyzeReferenceSurface(file, source)
  if (analysis.status === 'violation') {
    printViolations([analysis], console.error)
    console.error(
      `[reference-surface-gate] SCOPE · probe-only virtual production file ${file}; ` +
        'this does not claim a repo scan.'
    )
    printKnownGaps(console.error)
    process.exit(1)
  }

  console.log(
    `[reference-surface-gate] PROBE OK · ${file} classified ${analysis.status}; ` +
      'single-file analysis only.'
  )
  printKnownGaps(console.log)
  process.exit(0)
}

function main() {
  const args = process.argv.slice(2)
  if (args[0] === '--analyze') {
    const virtualFile = args[1]
    const input = args[2]
    if (!virtualFile || !input) {
      console.error(
        'usage: node scripts/check-reference-surface.mjs --analyze <virtual-production-path> <file|->'
      )
      process.exit(2)
    }
    const source = input === '-' ? readFileSync(0, 'utf8') : readFileSync(input, 'utf8')
    runSingleFileProbe(toPosix(virtualFile), source)
  }
  if (args.length > 0) {
    console.error(`unknown arguments: ${args.join(' ')}`)
    process.exit(2)
  }

  const result = scanReferenceSurfaces()
  const allViolations = [...result.authorityViolations, ...result.violations]
  const isClean =
    allViolations.length === 0 &&
    result.staleAllowed.length === 0 &&
    result.staleConsumers.length === 0

  if (isClean) {
    const canonicalConsumers = result.analyses.filter(
      (analysis) => analysis.status === 'canonical'
    ).length
    console.log(
      `[reference-surface-gate] OK · ${canonicalConsumers}/${CANONICAL_CONSUMERS.size} ` +
        `contracted canonical consumer(s), ${result.scannedFiles} explicitly scoped production candidate file(s), ` +
        `${ALLOWED.size} exact count-bounded allowance(s).`
    )
    console.log(
      '[reference-surface-gate] CHECKED · contracted named exports exist; each consumer directly imports required exports and calls required functions; ' +
        'at least one canonical label reaches a recognized same-file sink; recognized static competing labels are absent within the printed scope/context.'
    )
    printScope(result, console.log)
    printKnownGaps(console.log)
    process.exit(0)
  }

  if (allViolations.length > 0) printViolations(allViolations, console.error)

  if (result.staleConsumers.length > 0) {
    console.error(
      `\n[reference-surface-gate] ✗ ${result.staleConsumers.length} stale canonical consumer contract(s):`
    )
    for (const entry of result.staleConsumers) {
      console.error(`  ${entry.file} — ${entry.reason}`)
    }
  }

  if (result.staleAllowed.length > 0) {
    console.error(
      `\n[reference-surface-gate] ✗ ${result.staleAllowed.length} stale exact allowance(s):`
    )
    for (const entry of result.staleAllowed) {
      console.error(`  ${entry.file} — ${entry.reason}`)
    }
  }

  console.error(
    `\n  Import and call the contracted authority from ${CANONICAL_FILE}; ` +
      'do not construct watchlist reference labels locally.'
  )
  printScope(result, console.error)
  printKnownGaps(console.error)
  process.exit(1)
}

if (process.argv[1] && fileURLToPath(import.meta.url) === resolve(process.argv[1])) {
  main()
}
