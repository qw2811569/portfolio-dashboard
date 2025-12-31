// @ts-check
/**
 * Entry-rooted EXECUTION reachability over local source (#894: the generic detector
 * both gates share — the tap-target inventory and the unreachable-module gate; Codex
 * R16 on #1117 asked for it to live here, not inside the 1,300-line inventory script).
 *
 * The walk follows what would RUN from the entry: value imports / re-exports, literal
 * `import()` / `require()`, worker scripts (`new Worker(…)`, `?worker` / `?sharedworker`).
 * A file named as an ASSET (`?raw` / `?url` anywhere in the query, or a bare
 * `new URL('./x', import.meta.url)`) is reached but never parsed, so nothing its text
 * mentions is followed; a type-only import / export adds no edge. `classifyImportQuery`
 * is the one token authority for Vite queries (Codex R16: matching only the first
 * token read `?v=1&raw` as code and `?url&worker` as an asset).
 *
 * Every edge the walk cannot resolve statically (computed `import()`, `import.meta.glob`,
 * a non-literal `new URL` / `new Worker`) is reported in `unsupported`, so a caller that
 * treats "not in the graph" as "unreachable" can refuse to answer.
 */
import { existsSync, readFileSync, statSync } from 'node:fs'
import { dirname, extname, relative, resolve } from 'node:path'
import ts from 'typescript'

export const DEFAULT_ENTRY_PATH = 'src/main.jsx'
export const SOURCE_EXTENSIONS = Object.freeze([
  '.js',
  '.jsx',
  '.ts',
  '.tsx',
  '.mjs',
  '.cjs',
  '.mts',
  '.cts',
])

/**
 * The execution kind a Vite query gives an import (one authority for the walker and
 * the Vite oracle), decided by Vite's OWN regexes applied to the WHOLE id: a flag is a
 * bare token bounded by `?`/`&` on the left and `&`/end on the right —
 * `rawRE` / `urlRE` are `(?:\?|&)raw(?:&|$)`, `workerOrSharedWorkerRE` likewise — so
 * `?raw=1` is a parameter (Codex R18 on #1117) and `?raw#hash` is NOT the flag either:
 * Vite never strips the fragment before testing, `raw` is followed by `#`, the file
 * executes (Codex R20: pre-splitting on `#` turned it into bare `raw` and a live
 * `<button>` vanished from the tap inventory). Case-sensitive, like Vite.
 * `worker` / `sharedworker` → `code`; else `raw` / `url` → `asset`; anything else (no
 * query, `?v=…`, `?inline` on a script) → `code`.
 * @param {string} specifierOrId
 * @returns {'code' | 'asset'}
 */
export function classifyImportQuery(specifierOrId) {
  const id = String(specifierOrId)
  const bare = (flag) => new RegExp(`(?:\\?|&)${flag}(?:&|$)`, 'u').test(id)
  if (bare('worker') || bare('sharedworker')) return 'code'
  if (bare('raw') || bare('url')) return 'asset'
  return 'code'
}

export function isSourceFile(filePath) {
  return SOURCE_EXTENSIONS.includes(extname(filePath))
}

export function isRegularFile(filePath) {
  return existsSync(filePath) && statSync(filePath).isFile()
}

function scriptKindFor(filePath) {
  if (filePath.endsWith('.tsx')) return ts.ScriptKind.TSX
  if (filePath.endsWith('.ts')) return ts.ScriptKind.TS
  if (filePath.endsWith('.jsx')) return ts.ScriptKind.JSX
  return ts.ScriptKind.JS
}

export function parseSource(filePath, sourceText) {
  const sourceFile = ts.createSourceFile(
    filePath,
    sourceText,
    ts.ScriptTarget.Latest,
    true,
    scriptKindFor(filePath)
  )
  if (sourceFile.parseDiagnostics.length > 0) {
    const messages = sourceFile.parseDiagnostics.map((diagnostic) =>
      ts.flattenDiagnosticMessageText(diagnostic.messageText, '\n')
    )
    throw new Error(`Cannot parse ${filePath}:\n${messages.join('\n')}`)
  }
  return sourceFile
}

export function resolveLocalImport(fromFile, rawSpecifier, rootDir = null) {
  // Vite resource queries (`./x.js?raw`, `?url`, `?worker`) and hashes still
  // name the module (Codex R2 on #1117).
  const specifier = rawSpecifier.replace(/[?#].*$/u, '')
  // Vite resolves a root-absolute specifier (`/src/x.js`) against the project
  // root (Codex R4 on #1117: this edge was silently dropped, and a module already
  // in the manifest that was re-wired this way stayed "unreachable" — a false green).
  const rootAbsolute = rootDir && specifier.startsWith('/') && !specifier.startsWith('//')
  if (!specifier.startsWith('.') && !rootAbsolute) return null
  const basePath = rootAbsolute
    ? resolve(rootDir, specifier.slice(1))
    : resolve(dirname(fromFile), specifier)
  const candidates = [
    basePath,
    ...SOURCE_EXTENSIONS.map((extension) => `${basePath}${extension}`),
    ...SOURCE_EXTENSIONS.map((extension) => resolve(basePath, `index${extension}`)),
  ]
  return candidates.find((candidate) => isRegularFile(candidate) && isSourceFile(candidate)) || null
}

function isImportMetaUrl(node) {
  return (
    ts.isPropertyAccessExpression(node) &&
    node.name.text === 'url' &&
    ts.isMetaProperty(node.expression) &&
    node.expression.keywordToken === ts.SyntaxKind.ImportKeyword
  )
}

function isImportMetaGlob(node) {
  return (
    ts.isCallExpression(node) &&
    ts.isPropertyAccessExpression(node.expression) &&
    /^glob(?:Eager)?$/u.test(node.expression.name.text) &&
    ts.isMetaProperty(node.expression.expression) &&
    node.expression.expression.keywordToken === ts.SyntaxKind.ImportKeyword
  )
}

function isUrlOfImportMeta(node) {
  return (
    ts.isNewExpression(node) &&
    ts.isIdentifier(node.expression) &&
    node.expression.text === 'URL' &&
    node.arguments &&
    node.arguments.length >= 2 &&
    isImportMetaUrl(node.arguments[1])
  )
}

/**
 * An edge the walker cannot follow statically. The graph is only an oracle for
 * "unreachable" when every edge is resolvable, so callers fail closed on these
 * (Codex R2 on #1117): a computed `import()` / `require()`, `import.meta.glob`,
 * a `new URL(expr, import.meta.url)` or `new Worker(expr)` whose target is not
 * a string literal.
 */
export function unsupportedEdge(node) {
  if (isImportMetaGlob(node)) return 'import.meta.glob'
  if (
    ts.isCallExpression(node) &&
    node.expression.kind === ts.SyntaxKind.ImportKeyword &&
    node.arguments[0] &&
    !ts.isStringLiteral(node.arguments[0])
  ) {
    return 'dynamic import() with a non-literal specifier'
  }
  if (
    ts.isCallExpression(node) &&
    ts.isIdentifier(node.expression) &&
    node.expression.text === 'require' &&
    node.arguments[0] &&
    !ts.isStringLiteral(node.arguments[0])
  ) {
    return 'require() with a non-literal specifier'
  }
  if (isUrlOfImportMeta(node) && !ts.isStringLiteral(node.arguments[0])) {
    return 'new URL(expr, import.meta.url) with a non-literal target'
  }
  if (
    ts.isNewExpression(node) &&
    ts.isIdentifier(node.expression) &&
    /^(?:Shared)?Worker$/u.test(node.expression.text) &&
    node.arguments &&
    node.arguments[0] &&
    !ts.isStringLiteral(node.arguments[0]) &&
    !(isUrlOfImportMeta(node.arguments[0]) && ts.isStringLiteral(node.arguments[0].arguments[0]))
  ) {
    return 'new Worker() with a non-literal target'
  }
  return null
}


/**
 * An `import` / `export … from` whose every binding is a type: erased by the
 * compiler, so the target is never loaded at run time (Codex R14 on #1117: a
 * `import type { X } from '../src/orphan.js'` in a test vouched for the module).
 */
function isTypeOnlyModuleEdge(node) {
  if (ts.isExportDeclaration(node)) {
    if (node.isTypeOnly) return true
    const clause = node.exportClause
    return Boolean(
      clause &&
        ts.isNamedExports(clause) &&
        clause.elements.length > 0 &&
        clause.elements.every((element) => element.isTypeOnly)
    )
  }
  if (!ts.isImportDeclaration(node) || !node.importClause) return false
  const clause = node.importClause
  if (clause.isTypeOnly) return true
  const named = clause.namedBindings
  return Boolean(
    !clause.name &&
      named &&
      ts.isNamedImports(named) &&
      named.elements.length > 0 &&
      named.elements.every((element) => element.isTypeOnly)
  )
}

/**
 * The edge a node adds to the graph, with its EXECUTION semantics (Codex R14 on
 * #1117: the walker used to parse every named file, so text imported as `?raw`
 * and a type-only import both "reached" whatever they mentioned):
 *   `code`  — the target is loaded and run: a value import / re-export, a literal
 *             `import()` / `require()`, a worker script (`new Worker(…)`, `?worker`);
 *   `asset` — the target is consumed as data: `?raw` / `?url` / `?inline`, or a bare
 *             `new URL('./x', import.meta.url)`; it is reached, but its own text is
 *             never executed, so nothing it mentions is followed.
 * @returns {{ specifier: string, edge: 'code' | 'asset' } | null}
 */
export function importedEdge(node) {
  const withQuery = (specifier) => ({ specifier, edge: classifyImportQuery(specifier) })
  // `new Worker(new URL('./w.js', import.meta.url))` executes the script; a bare
  // `new URL('./x.js', import.meta.url)` only names an asset
  if (
    ts.isNewExpression(node) &&
    ts.isIdentifier(node.expression) &&
    /^(?:Shared)?Worker$/u.test(node.expression.text) &&
    node.arguments &&
    node.arguments[0]
  ) {
    const target = node.arguments[0]
    if (ts.isStringLiteral(target)) return { specifier: target.text, edge: 'code' }
    if (isUrlOfImportMeta(target) && ts.isStringLiteral(target.arguments[0]))
      return { specifier: target.arguments[0].text, edge: 'code' }
    return null
  }
  if (isUrlOfImportMeta(node) && ts.isStringLiteral(node.arguments[0])) {
    return { specifier: node.arguments[0].text, edge: 'asset' }
  }
  if (
    (ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) &&
    node.moduleSpecifier &&
    ts.isStringLiteral(node.moduleSpecifier)
  ) {
    if (isTypeOnlyModuleEdge(node)) return null
    return withQuery(node.moduleSpecifier.text)
  }

  if (
    ts.isCallExpression(node) &&
    node.expression.kind === ts.SyntaxKind.ImportKeyword &&
    node.arguments[0] &&
    ts.isStringLiteral(node.arguments[0])
  ) {
    return withQuery(node.arguments[0].text)
  }

  if (
    ts.isCallExpression(node) &&
    ts.isIdentifier(node.expression) &&
    node.expression.text === 'require' &&
    node.arguments[0] &&
    ts.isStringLiteral(node.arguments[0])
  ) {
    return { specifier: node.arguments[0].text, edge: 'code' }
  }

  return null
}

/**
 * Build the production-reachable local source graph from `src/main.jsx`.
 *
 * @param {{ rootDir?: string, entryPath?: string }} [options]
 */
export function buildLiveImportGraph(options = {}) {
  return buildLiveImportGraphDetailed(options).files
}

/**
 * Same walk, plus every edge it could not follow (see `unsupportedEdge`), so a
 * caller that treats "not in the graph" as "unreachable" can refuse to answer
 * instead of reporting a live module as dead.
 *
 * @param {{ rootDir?: string, entryPath?: string }} [options]
 * @returns {{ files: string[], unsupported: { file: string, line: number, kind: string, text: string }[] }}
 */
export function buildLiveImportGraphDetailed({
  rootDir = process.cwd(),
  entryPath = DEFAULT_ENTRY_PATH,
} = {}) {
  const absoluteRoot = resolve(rootDir)
  const absoluteEntry = resolve(absoluteRoot, entryPath)
  if (!isRegularFile(absoluteEntry)) {
    throw new Error(`Tap-target entry does not exist: ${relative(absoluteRoot, absoluteEntry)}`)
  }

  // `visited`: files whose text is EXECUTED (parsed and followed); `assets`: files
  // consumed as data (reached, never parsed). A file named both ways is code.
  const visited = new Set()
  const assets = new Set()
  const unsupported = []
  const queue = [absoluteEntry]
  while (queue.length > 0) {
    const currentFile = queue.pop()
    if (!currentFile || visited.has(currentFile)) continue
    visited.add(currentFile)
    assets.delete(currentFile)

    const sourceFile = parseSource(currentFile, readFileSync(currentFile, 'utf8'))
    const visit = (node) => {
      const kind = unsupportedEdge(node)
      if (kind) {
        const { line } = sourceFile.getLineAndCharacterOfPosition(node.getStart(sourceFile))
        unsupported.push({
          file: relative(absoluteRoot, currentFile),
          line: line + 1,
          kind,
          text: node.getText(sourceFile).replace(/\s+/gu, ' ').slice(0, 120),
        })
      }
      const edge = importedEdge(node)
      if (edge) {
        const dependency = resolveLocalImport(currentFile, edge.specifier, absoluteRoot)
        if (dependency && !visited.has(dependency)) {
          if (edge.edge === 'code') queue.push(dependency)
          else assets.add(dependency)
        }
      }
      // a worker's `new URL(…)` argument was consumed above as the worker script; do
      // not re-read it as a bare asset
      if (edge && edge.edge === 'code' && ts.isNewExpression(node)) return
      ts.forEachChild(node, visit)
    }
    visit(sourceFile)
  }

  return { files: Array.from(new Set([...visited, ...assets])).sort(), unsupported }
}
