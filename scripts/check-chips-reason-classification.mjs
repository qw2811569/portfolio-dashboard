// #1525: conservative identifier closure, not a claim about arbitrary JS/runtime codes.
import ts from 'typescript'
import { readFileSync } from 'node:fs'
import { dirname, resolve, relative } from 'node:path'
import { fileURLToPath } from 'node:url'
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'

const builder = 'api/_lib/chips/sector-flow-builder.js'
const panel = 'src/components/chips/ChipsPanel.jsx'
const boundary = new Map([
  [
    'api/_lib/silentDropLog.js:recordSilentDrop',
    'Recorder errors are caught before producer rethrow; logging codes are not date errors.',
  ],
])
const literal = (n) => (n && (ts.isStringLiteralLike(n) || ts.isNumericLiteral(n)) ? n.text : null)
const walk = (node, visit) => {
  visit(node)
  ts.forEachChild(node, (child) => {
    walk(child, visit)
  })
}

export function inspectClassification(read = (p) => readFileSync(p, 'utf8')) {
  const modules = new Map(),
    visited = new Set(),
    edges = [],
    sites = [],
    exclusions = []
  function module(path) {
    if (modules.has(path)) return modules.get(path)
    const text = read(path),
      ast = ts.createSourceFile(
        path,
        text,
        ts.ScriptTarget.Latest,
        true,
        path.endsWith('jsx') ? ts.ScriptKind.JSX : ts.ScriptKind.JS
      )
    if (ast.parseDiagnostics.length) throw new Error(`parse failure: ${path}`)
    const declarations = new Map(),
      imports = new Map()
    for (const n of ast.statements) {
      if ((ts.isFunctionDeclaration(n) || ts.isClassDeclaration(n)) && n.name)
        declarations.set(n.name.text, n)
      if (ts.isVariableStatement(n))
        for (const d of n.declarationList.declarations)
          if (ts.isIdentifier(d.name)) declarations.set(d.name.text, d)
      if (
        ts.isImportDeclaration(n) &&
        n.importClause?.namedBindings &&
        ts.isNamedImports(n.importClause.namedBindings)
      ) {
        const target = n.moduleSpecifier.text
        for (const e of n.importClause.namedBindings.elements)
          imports.set(e.name.text, [target, e.propertyName?.text || e.name.text])
      }
    }
    for (const n of ast.statements) {
      if (!ts.isImportDeclaration(n) || !n.importClause) continue
      if (n.importClause.name)
        imports.set(n.importClause.name.text, [n.moduleSpecifier.text, 'default'])
      if (n.importClause.namedBindings && ts.isNamespaceImport(n.importClause.namedBindings))
        imports.set(n.importClause.namedBindings.name.text, [n.moduleSpecifier.text, '*'])
    }
    const result = { text, ast, declarations, imports }
    modules.set(path, result)
    return result
  }
  function visit(path, symbol, from = 'root') {
    const key = `${path}:${symbol}`
    edges.push([from, key])
    if (visited.has(key)) return
    visited.add(key)
    if (boundary.has(key)) {
      exclusions.push({ path, symbol, reason: boundary.get(key) })
      return
    }
    const m = module(path),
      node = m.declarations.get(symbol)
    if (!node) throw new Error(`unresolved repo symbol: ${key}`)
    walk(node, (n) => {
      if (ts.isCallExpression(n) && [ts.SyntaxKind.ImportKeyword].includes(n.expression.kind))
        throw new Error(`dynamic import requires retrace: ${key}`)
      if (ts.isNewExpression(n) && n.expression.getText() === 'FinMindApiError') {
        const options = n.arguments?.[1]
        if (
          !options ||
          !ts.isObjectLiteralExpression(options) ||
          !options.properties.some((p) => ts.isPropertyAssignment(p) && p.name.text === 'code')
        )
          throw new Error(`implicit FinMindApiError unknown code requires classification: ${key}`)
      }
      let value
      // Assignments cover error.code, this.code and error['code']; object properties
      // conservatively include code literals even in non-error objects (no false negatives
      // from Object.assign / newly introduced Error subclasses).
      if (
        ts.isBinaryExpression(n) &&
        n.operatorToken.kind === ts.SyntaxKind.EqualsToken &&
        ((ts.isPropertyAccessExpression(n.left) && n.left.name.text === 'code') ||
          (ts.isElementAccessExpression(n.left) && literal(n.left.argumentExpression) === 'code'))
      )
        value = n.right
      if (ts.isPropertyAssignment(n) && (n.name.text === 'code' || literal(n.name) === 'code'))
        value = n.initializer
      // Builder-emitted absence reasons, status/timeout return values, and catch fallbacks.
      if (path === builder && ts.isPropertyAssignment(n) && n.name.text === 'reason')
        value = n.initializer
      if (
        key === `${builder}:classifyDateDropReason` &&
        ts.isReturnStatement(n) &&
        literal(n.expression)
      )
        value = n.expression
      if (
        path === builder &&
        ts.isCallExpression(n) &&
        n.expression.getText(m.ast) === 'classifyDateDropReason'
      )
        value = n.arguments[1]
      if (value && ts.isIdentifier(value)) {
        walk(m.ast, (binding) => {
          if (
            ts.isVariableDeclaration(binding) &&
            ts.isIdentifier(binding.name) &&
            binding.name.text === value.text &&
            literal(binding.initializer) != null
          )
            sites.push({
              path,
              symbol,
              line: m.ast.getLineAndCharacterOfPosition(n.getStart(m.ast)).line + 1,
              code: String(literal(binding.initializer)),
            })
        })
      }
      if (value && literal(value) != null)
        sites.push({
          path,
          symbol,
          line: m.ast.getLineAndCharacterOfPosition(n.getStart(m.ast)).line + 1,
          code: String(literal(value)),
        })
      if (ts.isIdentifier(n)) {
        const name = n.text
        if (m.declarations.has(name) && name !== symbol) visit(path, name, key)
        else if (m.imports.has(name)) {
          const [target, imported] = m.imports.get(name)
          if (!target.startsWith('.'))
            throw new Error(`external dependency needs explicit review: ${key} -> ${target}`)
          visit(relative(process.cwd(), resolve(dirname(path), target)), imported, key)
        }
      }
    })
  }
  visit(builder, 'computeSectorFlow')
  visit(builder, 'classifyDateDropReason')
  // Pin the default orchestration seam, and record the downstream provenance path.
  const collector = module('api/cron/collect-chips.js')
  const invocations = []
  walk(collector.ast, (n) => {
    if (ts.isCallExpression(n) && n.expression.getText(collector.ast) === 'buildSectorFlowImpl')
      invocations.push(n)
  })
  if (
    invocations.length !== 1 ||
    !ts.isObjectLiteralExpression(invocations[0].arguments[0]) ||
    invocations[0].arguments[0].properties.some(
      (p) => !['targetDates', 'fetchCatalog', 'now'].includes(p.name?.text)
    )
  )
    throw new Error('collector overrides default date dependencies: retrace required')
  if (!collector.text.includes('options.buildSectorFlow || buildSectorFlow'))
    throw new Error('default builder entry changed')
  const adapter = module('api/_lib/chips/sector-flow-resolver.js')
  if (!adapter.text.includes('...sourceProvenance'))
    throw new Error('snapshot provenance forwarding changed')
  const overview = module('api/chips-overview.js')
  if (!overview.text.includes('sectorFlow: sectorSection'))
    throw new Error('overview sector delivery changed')
  // buildSectorFlow fetches catalog outside the loop. Default close uses registry 'price'.
  const build = module(builder).text
  if (
    !build.includes("query('price',") ||
    !build.includes('options.fetchT86 || fetchInstitutionalInvestorsDeduped')
  )
    throw new Error('default dependency boundary changed: retrace required')
  const closeAdapter = module(builder).declarations.get('fetchFinMindListedClosesForDate')
  const datasets = []
  walk(closeAdapter, (n) => {
    if (ts.isCallExpression(n) && n.expression.getText() === 'query')
      datasets.push(literal(n.arguments[0]))
  })
  if (datasets.length !== 1 || datasets[0] !== 'price')
    throw new Error('default close dataset changed: unsupported_dataset exclusion invalid')
  const registry = module('src/lib/dataAdapters/finmindDatasetRegistry.js').text
  if (!/price:\s*Object\.freeze\(\{[^}]*finmindDataset:\s*'TaiwanStockPrice'/s.test(registry))
    throw new Error('price registry changed: unsupported_dataset exclusion invalid')
  // Native DOMException 23 is runtime-defined, not a repo literal. Verify the producer
  // still uses timeout and the builder still normalizes code before timeout text.
  const governor = module('api/_lib/finmind-governor.js').text
  if (
    !governor.includes('AbortSignal.timeout(timeoutMs)') ||
    !build.includes('if (code) return code')
  )
    throw new Error('native timeout/code precedence changed')
  sites.push({
    path: 'api/_lib/finmind-governor.js',
    symbol: 'AbortSignal.timeout',
    code: '23',
    line: null,
  })
  const consumer = module(panel),
    fn = consumer.declarations.get('sectorCoverageCopy')
  const classes = {}
  walk(fn, (n) => {
    if (ts.isVariableDeclaration(n) && ['failures', 'unavailable'].includes(n.name.text)) {
      if (
        !ts.isNewExpression(n.initializer) ||
        n.initializer.expression.getText() !== 'Set' ||
        !ts.isArrayLiteralExpression(n.initializer.arguments[0])
      )
        throw new Error('classification table shape changed')
      classes[n.name.text] = n.initializer.arguments[0].elements.map(literal)
    }
  })
  if (!classes.failures || !classes.unavailable) throw new Error('classification tables missing')
  const failures = []
  for (const site of sites) {
    if (
      site.code === 'unsupported_dataset' &&
      site.path === 'api/_lib/finmind-governor.js' &&
      site.symbol === 'queryFinMindDataset'
    ) {
      exclusions.push({
        ...site,
        reason:
          "Default close always queries registered 'price'; unsupported branch cannot execute.",
      })
      continue
    }
    const count = ['failures', 'unavailable'].filter((k) => classes[k].includes(site.code)).length
    if (count !== 1)
      failures.push(`unclassified/ambiguous ${site.code} at ${site.path}:${site.line}`)
  }
  const expectedUnavailable = ['missing_close', 'missing_t86', 'no_joined_rows']
  if (JSON.stringify(classes.unavailable) !== JSON.stringify(expectedUnavailable))
    failures.push('unavailable classification changed')
  for (const code of classes.failures)
    if (!sites.some((s) => s.code === code))
      failures.push(`failure without production witness: ${code}`)
  return {
    status: failures.length ? 'FAIL' : 'PASS',
    failures,
    classes,
    sites,
    exclusions,
    paths: [...modules].map(([path, m]) => ({
      path,
      sha256: createHash('sha256').update(m.text).digest('hex'),
    })),
    edges,
    symbols: [...visited],
    limits:
      'Conservative identifier closure of default computeSectorFlow close/T86; references over-approximate calls. No general JS value/exception-flow proof. Runtime/third-party dynamic codes remain open and render 原因不明. Catalog/attempt/history/overlay/storage are outside dropped-date classification. Recorder import is excluded because errors are swallowed. FinMindApiError forwards its explicit code; its unused unknown default is not emitted by these sites. New dependencies/syntax/indirect dynamic codes require retracing; no claim of external error enumeration.',
  }
}
if (resolve(process.argv[1] || '') === fileURLToPath(import.meta.url)) {
  try {
    const result = inspectClassification()
    const revision = execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).trim()
    console.log(JSON.stringify({ revision, ...result }, null, 2))
    if (result.status !== 'PASS') process.exitCode = 1
  } catch (error) {
    console.error(error.message)
    process.exitCode = 1
  }
}
