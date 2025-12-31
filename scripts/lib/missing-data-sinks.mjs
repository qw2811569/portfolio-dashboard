// @ts-check
/** Structural sink discovery. No copy/Chinese-word predicate belongs here. */
import ts from 'typescript'
import {
  COMPONENT_SINKS,
  PRODUCER_FIELDS,
  REGISTRY_FILES,
  LEGACY_UI_PRODUCERS,
  REGISTRY_BINDINGS,
  RETURN_TEXT_SINKS,
  REQUIRED_CONTRACTS,
} from './missing-data-sink-contracts.mjs'
import { createHash } from 'node:crypto'
import {
  missingDataToken,
  renderMissingDataToken,
  isMissingDataToken,
  missingDataSchedule,
} from '../../src/lib/missingDataCopy.js'

// Legacy files are conservative discovery scopes, not approved missing-data classes.
// Only props with an explicitly non-copy role are excluded; unknown names stay governed.
export const NON_TEXT_PROPS = new Set([
  'className',
  'style',
  'key',
  'ref',
  'id',
  'role',
  'type',
  'href',
  'src',
  'target',
  'rel',
  'name',
  'htmlFor',
  'tabIndex',
  'disabled',
  'width',
  'height',
  'viewBox',
  'fill',
  'stroke',
  'd',
])
const textProp = (name) =>
  !!name && !NON_TEXT_PROPS.has(name) && !name.startsWith('data-') && !/^on[A-Z]/u.test(name)
// Diagnostic disclosure only; none of these entries grants an exemption.
export const KNOWN_LIMITATIONS = Object.freeze([
  {
    id: 'body-default',
    detail: '元件本體解構預設值未建模，例如 Header(props) 內 const {workflowCue = ...} = props。',
  },
  { id: 'memo-default', detail: 'memo(...) 包裝元件的參數預設值未建模。' },
  {
    id: 'forward-ref-default',
    detail: '匿名 forwardRef(...) 包裝元件的參數預設值未建模；具名 expression 可能另報未知。',
  },
  { id: 'internal-fallback', detail: "元件內部 field ?? '…' fallback 未建模。" },
  { id: 'delete', detail: 'delete catalog 欄位未收作寫入，報表可能保留 runtime 已刪除的舊字。' },
  {
    id: 'non-text-prop-role',
    detail:
      'custom component 若將 className 等非文字 denylist prop 當作文字，可能漏抓；需要 consumer 契約。',
  },
  {
    id: 'side-channel',
    detail: 'catalog 外 notify(...) 等非 JSX 側通道未列管，不代表全 app 文案 closure。',
  },
  {
    id: 'initializer-effects',
    detail: 'helper 的 const initializer 任意副作用未完整建模；只限制 statement 形狀。',
  },
  {
    id: 'unresolved-module-target',
    detail:
      '無法解析目標的 import(path) 不推導 catalog 模組，可能漏抓；靜態可解析目標才有逃逸連結。',
  },
  {
    id: 'clone-spread-args',
    detail: 'cloneElement(...args) 不展開 spread arguments，可能漏抓 props／replacement children。',
  },
  {
    id: 'identity-mapping',
    detail:
      'F-4 身分、JSX 空白與搬移映射未實作；無關 statement 插入、縮排或搬移可能誤報 RAW/STALE/GROWTH 或 CATALOG_SOURCE。',
  },
])
export const SOURCE_PATTERN = /\.(?:[cm]?jsx?|tsx?|mts|cts)$/u
const hash = (value) => createHash('sha256').update(value).digest('hex')
const typedText = Symbol('typed-token-text')
const writesByChecker = new WeakMap()
const escapesByChecker = new WeakMap()
const typedContainers = new WeakSet()
const typedSchedules = new WeakSet()
const propertyName = (node) =>
  node && (ts.isIdentifier(node) || ts.isStringLiteralLike(node)) ? node.text : null

function valueSymbolAt(node, checker) {
  return ts.isIdentifier(node) && ts.isShorthandPropertyAssignment(node.parent)
    ? checker.getShorthandAssignmentValueSymbol(node.parent)
    : checker.getSymbolAtLocation(node)
}

/** @param {Map<string,string>} sources */
export function sourceProgram(sources) {
  const options = {
    allowJs: true,
    noLib: true,
    noResolve: false,
    target: ts.ScriptTarget.Latest,
    module: ts.ModuleKind.ESNext,
    moduleResolution: ts.ModuleResolutionKind.Bundler,
    jsx: ts.JsxEmit.Preserve,
  }
  const host = ts.createCompilerHost(options)
  host.fileExists = (name) => sources.has(name.replace(/^\//u, ''))
  host.readFile = (name) => sources.get(name.replace(/^\//u, ''))
  host.getSourceFile = (name, languageVersion) => {
    const source = host.readFile(name)
    return source === undefined
      ? undefined
      : ts.createSourceFile(name, source, languageVersion, true)
  }
  host.getCurrentDirectory = () => '/'
  host.directoryExists = () => true
  host.realpath = (name) => name
  const program = ts.createProgram([...sources.keys()], options, host)
  const checker = program.getTypeChecker()
  const writes = new Set()
  const escapes = new Set()
  const catalogObject = (symbol) => {
    const declaration = symbol?.valueDeclaration
    if (!declaration || !ts.isVariableDeclaration(declaration)) return false
    const key = `${declaration.getSourceFile().fileName.replace(/^\//u, '')}#${declaration.name.getText()}`
    return !!(REGISTRY_BINDINGS[key] || PRODUCER_FIELDS[key])
  }
  const moduleObjects = new Map()
  const catalogObjects = (module, visited = new Set()) => {
    if (!module || !(module.flags & ts.SymbolFlags.Module) || visited.has(module)) return []
    if (moduleObjects.has(module)) return moduleObjects.get(module)
    visited.add(module)
    const objects = []
    for (let member of checker.getExportsOfModule(module)) {
      if (member.flags & ts.SymbolFlags.Alias) member = checker.getAliasedSymbol(member)
      if (catalogObject(member)) objects.push(member)
      objects.push(...catalogObjects(member, visited))
    }
    moduleObjects.set(module, objects)
    return objects
  }
  const escapeModule = (module) => {
    for (const symbol of catalogObjects(module)) escapes.add(symbol)
  }
  // TypeScript may attach an element-access symbol to its literal key.
  const referenceSymbol = (node) =>
    (ts.isElementAccessExpression(node) &&
      ts.isStringLiteralLike(node.argumentExpression) &&
      checker.getSymbolAtLocation(node.argumentExpression)) ||
    valueSymbolAt(node, checker)
  const record = (node) => {
    if (ts.isIdentifier(node) || ts.isElementAccessExpression(node)) {
      const symbol = referenceSymbol(node)
      if (symbol) {
        writes.add(symbol)
        if (symbol.flags & ts.SymbolFlags.Alias) writes.add(checker.getAliasedSymbol(symbol))
      }
    }
    ts.forEachChild(node, record)
  }
  const inspect = (node) => {
    if (
      ts.isBinaryExpression(node) &&
      node.operatorToken.kind >= ts.SyntaxKind.FirstAssignment &&
      node.operatorToken.kind <= ts.SyntaxKind.LastAssignment
    )
      record(node.left)
    if (
      (ts.isPrefixUnaryExpression(node) || ts.isPostfixUnaryExpression(node)) &&
      [ts.SyntaxKind.PlusPlusToken, ts.SyntaxKind.MinusMinusToken].includes(node.operator)
    )
      record(node.operand)
    if (ts.isForInOrOfStatement(node) && !ts.isVariableDeclarationList(node.initializer))
      record(node.initializer)
    // Only catalog objects need this escape rule. Scalar/helper parameter reads
    // remain valid; an object passed to a call or copied to an alias is opaque.
    const memberName =
      ts.isIdentifier(node) &&
      ts.isPropertyAccessExpression(node.parent) &&
      node.parent.name === node
    // Dynamic import is opaque, including then callbacks and await/alias chains.
    // Mark its resolved catalog module even when the eventual usage looks read-only.
    if (ts.isCallExpression(node) && node.expression.kind === ts.SyntaxKind.ImportKeyword)
      escapeModule(checker.getSymbolAtLocation(node.arguments[0]))
    if (
      (ts.isIdentifier(node) ||
        ts.isPropertyAccessExpression(node) ||
        ts.isElementAccessExpression(node)) &&
      !memberName
    ) {
      let symbol = referenceSymbol(node)
      if (symbol?.flags & ts.SymbolFlags.Alias) symbol = checker.getAliasedSymbol(symbol)
      const parent = node.parent
      const namespaceField =
        ts.isPropertyAccessExpression(parent) &&
        parent.expression === node &&
        !(ts.isCallExpression(parent.parent) && parent.parent.expression === parent)
      if (
        !namespaceField &&
        !ts.isNamespaceImport(parent) &&
        !ts.isImportSpecifier(parent) &&
        !ts.isExportSpecifier(parent) &&
        !ts.isNamespaceExport(parent)
      )
        escapeModule(symbol)
      const declaration = symbol?.valueDeclaration
      if (catalogObject(symbol)) {
        const fieldRead =
          (ts.isPropertyAccessExpression(parent) || ts.isElementAccessExpression(parent)) &&
          parent.expression === node
        const methodCall =
          fieldRead && ts.isCallExpression(parent.parent) && parent.parent.expression === parent
        if (
          !(
            (parent === declaration && declaration.name === node) ||
            ts.isImportSpecifier(parent) ||
            ts.isExportSpecifier(parent) ||
            (fieldRead && !methodCall)
          )
        )
          escapes.add(symbol)
      }
    }
    ts.forEachChild(node, inspect)
  }
  program.getSourceFiles().forEach(inspect)
  writesByChecker.set(checker, writes)
  escapesByChecker.set(checker, escapes)
  return { program, checker }
}

function producerOf(node) {
  for (let parent = node.parent; parent; parent = parent.parent) {
    if ((ts.isFunctionDeclaration(parent) || ts.isVariableDeclaration(parent)) && parent.name)
      return parent.name.getText()
  }
  return '<module>'
}
function astAnchor(node) {
  const parts = []
  for (let part = node; part.parent; part = part.parent) {
    const siblings = []
    ts.forEachChild(part.parent, (child) => {
      siblings.push(child)
    })
    parts.push(`${ts.SyntaxKind[part.kind]}[${siblings.indexOf(part)}]`)
  }
  return parts.reverse().join('/')
}
function compactAst(node) {
  const children = []
  ts.forEachChild(node, (child) => {
    children.push(compactAst(child))
  })
  // getText only for leaves: whitespace/comments never become identity.
  return children.length
    ? [ts.SyntaxKind[node.kind], children]
    : [ts.SyntaxKind[node.kind], node.getText()]
}

function dependencyShape(node, checker, seen = new Set()) {
  if (seen.has(node)) return ['cycle']
  seen.add(node)
  const dependencies = []
  const walk = (part) => {
    if (ts.isIdentifier(part)) {
      let symbol = valueSymbolAt(part, checker)
      if (symbol?.flags & ts.SymbolFlags.Alias) symbol = checker.getAliasedSymbol(symbol)
      const declaration = symbol?.valueDeclaration
      if (declaration && declaration !== part && !seen.has(declaration))
        dependencies.push([
          declaration.getSourceFile().fileName,
          producerOf(part),
          astAnchor(declaration),
          compactAst(declaration),
          dependencyShape(declaration, checker, seen),
        ])
    }
    ts.forEachChild(part, walk)
  }
  walk(node)
  return dependencies
}

/**
 * Deliberately bounded static value resolver. Runtime inputs, assignments, alias
 * mutation, unknown calls and excessive expansion are UNRESOLVED, even in legacy.
 * Symbol resolution is TypeScript's lexical/import resolver, not a name map.
 */
export function staticValues(node, checker, context = new Map(), active = new Set()) {
  if (!node) throw new Error('missing expression')
  if (active.has(node)) throw new Error('cyclic value flow')
  const next = new Set(active).add(node)
  const evaluate = (child, ctx = context) => staticValues(child, checker, ctx, next)
  const combine = (left, right, operation) => {
    if (left.length * right.length > 128) throw new Error('value expansion exceeds 128')
    return left.flatMap((a) => right.map((b) => operation(a, b)))
  }
  if (ts.isStringLiteralLike(node)) return [node.text]
  if (ts.isNumericLiteral(node)) return [Number(node.text)]
  if (node.kind === ts.SyntaxKind.TrueKeyword) return [true]
  if (node.kind === ts.SyntaxKind.FalseKeyword) return [false]
  if (node.kind === ts.SyntaxKind.NullKeyword) return [null]
  if (
    ts.isParenthesizedExpression(node) ||
    ts.isAsExpression(node) ||
    ts.isNonNullExpression(node) ||
    ts.isSatisfiesExpression(node)
  )
    return evaluate(node.expression)
  if (ts.isConditionalExpression(node)) {
    const values = [...evaluate(node.whenTrue), ...evaluate(node.whenFalse)]
    if (values.length > 128) throw new Error('value expansion exceeds 128')
    return values
  }
  if (ts.isTemplateExpression(node)) {
    let parts = [node.head.text]
    for (const span of node.templateSpans)
      parts = combine(
        parts,
        evaluate(span.expression),
        (a, b) => String(a) + String(b) + span.literal.text
      )
    return parts
  }
  if (ts.isBinaryExpression(node)) {
    if (node.operatorToken.kind === ts.SyntaxKind.PlusToken)
      return combine(evaluate(node.left), evaluate(node.right), (a, b) => a + b)
    if (
      [
        ts.SyntaxKind.BarBarToken,
        ts.SyntaxKind.QuestionQuestionToken,
        ts.SyntaxKind.AmpersandAmpersandToken,
      ].includes(node.operatorToken.kind)
    )
      return [...evaluate(node.left), ...evaluate(node.right)]
    throw new Error('unsupported binary value')
  }
  if (ts.isIdentifier(node)) {
    let symbol = valueSymbolAt(node, checker)
    const binding = symbol
    if (symbol?.flags & ts.SymbolFlags.Alias) symbol = checker.getAliasedSymbol(symbol)
    const declaration = symbol?.valueDeclaration
    // A context value is not immutable just because its input was a branded token.
    if (writesByChecker.get(checker)?.has(binding) || writesByChecker.get(checker)?.has(symbol))
      throw new Error('binding has writes')
    if (binding && context.has(binding)) return context.get(binding)
    if (declaration && ts.isVariableDeclaration(declaration) && declaration.initializer) {
      if (!(declaration.parent.flags & ts.NodeFlags.Const))
        throw new Error(`mutable binding ${node.text}`)
      // A const object's properties can still mutate/escape. Only scalar values are accepted.
      const values = evaluate(declaration.initializer)
      if (
        values.some(
          (value) =>
            value &&
            typeof value === 'object' &&
            !isMissingDataToken(value) &&
            !value[typedText] &&
            !typedContainers.has(value) &&
            !typedSchedules.has(value)
        )
      )
        throw new Error(`object alias requires an input contract: ${node.text}`)
      return values
    }
    throw new Error(`unresolved binding ${node.text}`)
  }
  if (ts.isArrayLiteralExpression(node)) {
    let arrays = [[]]
    for (const element of node.elements)
      arrays = combine(arrays, evaluate(element), (a, b) => [...a, b])
    return arrays
  }
  if (ts.isPropertyAccessExpression(node)) {
    const objects = evaluate(node.expression)
    return objects.map((value) => {
      if (!value || typeof value !== 'object' || !Object.hasOwn(value, node.name.text))
        throw new Error('unresolved property input')
      if (isMissingDataToken(value) && ['label', 'body'].includes(node.name.text))
        return { [typedText]: true, text: value[node.name.text] }
      return value[node.name.text]
    })
  }
  if (ts.isCallExpression(node)) {
    let api = checker.getSymbolAtLocation(node.expression)
    if (api?.flags & ts.SymbolFlags.Alias) api = checker.getAliasedSymbol(api)
    const apiDeclaration = api?.valueDeclaration
    if (
      apiDeclaration?.getSourceFile().fileName.replace(/^\//u, '') === 'src/lib/missingDataCopy.js'
    ) {
      if (api?.name === 'missingDataToken' && node.arguments.length === 1)
        return evaluate(node.arguments[0]).map((id) => missingDataToken(id))
      if (api?.name === 'missingDataSchedule' && node.arguments.length === 1) {
        const input = node.arguments[0]
        if (!ts.isObjectLiteralExpression(input))
          throw new Error('schedule requires a literal enum identity')
        const identity = {}
        for (const property of input.properties) {
          if (!ts.isPropertyAssignment(property) || !propertyName(property.name))
            throw new Error('unsupported schedule identity property')
          const values = evaluate(property.initializer)
          if (values.length !== 1 || typeof values[0] !== 'string')
            throw new Error('schedule identity must be a fixed enum')
          identity[propertyName(property.name)] = values[0]
        }
        const schedule = missingDataSchedule(identity)
        typedSchedules.add(schedule)
        return [schedule]
      }
      if (api?.name === 'renderMissingDataToken' && [1, 2].includes(node.arguments.length)) {
        const tokens = evaluate(node.arguments[0])
        const schedules = node.arguments.length === 2 ? evaluate(node.arguments[1]) : [undefined]
        return combine(tokens, schedules, (token, schedule) => {
          const rendered = renderMissingDataToken(token, schedule)
          const container = {
            label: { [typedText]: true, text: rendered.label },
            body: { [typedText]: true, text: rendered.body },
            nextCheck:
              rendered.nextCheck === null ? null : { [typedText]: true, text: rendered.nextCheck },
          }
          typedContainers.add(container)
          return container
        })
      }
    }
    if (ts.isPropertyAccessExpression(node.expression) && node.expression.name.text === 'join') {
      const arrays = evaluate(node.expression.expression)
      const separators = node.arguments.length ? evaluate(node.arguments[0]) : [',']
      return combine(arrays, separators, (a, b) => {
        if (!Array.isArray(a) || typeof b !== 'string') throw new Error('invalid static join')
        return a.join(b)
      })
    }
    let symbol = checker.getSymbolAtLocation(node.expression)
    if (symbol?.flags & ts.SymbolFlags.Alias) symbol = checker.getAliasedSymbol(symbol)
    const declaration = symbol?.valueDeclaration
    if (writesByChecker.get(checker)?.has(symbol)) throw new Error('helper binding is reassigned')
    if (
      declaration &&
      ts.isVariableDeclaration(declaration) &&
      !(declaration.parent.flags & ts.NodeFlags.Const)
    )
      throw new Error('mutable helper binding')
    const fn =
      declaration && ts.isVariableDeclaration(declaration) ? declaration.initializer : declaration
    if (
      fn &&
      (ts.isFunctionDeclaration(fn) || ts.isArrowFunction(fn) || ts.isFunctionExpression(fn))
    ) {
      if (!fn.body) throw new Error('helper without body')
      if (
        fn.asteriskToken ||
        fn.modifiers?.some((modifier) => modifier.kind === ts.SyntaxKind.AsyncKeyword)
      )
        throw new Error('async/generator helper is not a text value')
      const bindings = new Map(context)
      fn.parameters.forEach((parameter, i) => {
        if (!ts.isIdentifier(parameter.name) || parameter.dotDotDotToken)
          throw new Error('unsupported helper parameter')
        const argument = node.arguments[i] || parameter.initializer
        if (!argument) throw new Error('missing helper argument')
        bindings.set(checker.getSymbolAtLocation(parameter.name), evaluate(argument))
      })
      if (!ts.isBlock(fn.body)) return evaluate(fn.body, bindings)
      const assertPure = (statement) => {
        if (ts.isReturnStatement(statement)) return
        if (ts.isIfStatement(statement)) {
          assertPure(statement.thenStatement)
          if (statement.elseStatement) assertPure(statement.elseStatement)
          return
        }
        if (ts.isBlock(statement)) {
          statement.statements.forEach(assertPure)
          return
        }
        if (
          ts.isVariableStatement(statement) &&
          statement.declarationList.flags & ts.NodeFlags.Const
        )
          return
        throw new Error('helper has unsupported effects')
      }
      fn.body.statements.forEach(assertPure)
      const returns = []
      const walk = (child) => {
        if (ts.isFunctionLike(child)) return
        if (ts.isReturnStatement(child)) returns.push(child.expression)
        else ts.forEachChild(child, walk)
      }
      ts.forEachChild(fn.body, walk)
      if (!returns.length) throw new Error('helper without returned value')
      const values = returns.flatMap((expression) => evaluate(expression, bindings))
      if (values.length > 128) throw new Error('value expansion exceeds 128')
      return values
    }
    throw new Error('unresolved call / external input')
  }
  throw new Error(`unsupported value ${ts.SyntaxKind[node.kind]}`)
}

/**
 * Discovery uses the explicit prop/return/registry catalog and declared legacy
 * producer scopes. Some legacy scopes are too broad; unknown still rejects.
 * No wording predicate selects which values at a declared sink are governed.
 */
export function discoverSinks(sources, { requireCatalog = false } = {}) {
  const { program, checker } = sourceProgram(sources)
  const sinks = [],
    issues = [],
    files = []
  const declarations = new Set()
  const componentIdentity = (node) => {
    if (!node) return null
    let symbol = valueSymbolAt(node, checker)
    if (symbol?.flags & ts.SymbolFlags.Alias) symbol = checker.getAliasedSymbol(symbol)
    let declaration = symbol?.valueDeclaration
    const aliases = new Set()
    while (
      declaration &&
      ts.isVariableDeclaration(declaration) &&
      declaration.initializer &&
      ts.isIdentifier(declaration.initializer)
    ) {
      if (aliases.has(declaration)) return null
      aliases.add(declaration)
      symbol = checker.getSymbolAtLocation(declaration.initializer)
      if (symbol?.flags & ts.SymbolFlags.Alias) symbol = checker.getAliasedSymbol(symbol)
      declaration = symbol?.valueDeclaration
    }
    if (!declaration) return null
    const file = declaration.getSourceFile().fileName.replace(/^\//u, '')
    const key = `${file}#${declaration.name?.getText() || symbol.name}`
    return { key, declaration }
  }
  const componentContract = (node) => {
    const identity = componentIdentity(node)
    return identity && COMPONENT_SINKS[identity.key]
      ? { key: identity.key, fields: COMPONENT_SINKS[identity.key] }
      : null
  }
  const concreteComponent = (node) => {
    const declaration = componentIdentity(node)?.declaration
    const value =
      declaration && ts.isVariableDeclaration(declaration) ? declaration.initializer : declaration
    return (
      value &&
      (ts.isFunctionDeclaration(value) ||
        ts.isClassDeclaration(value) ||
        ts.isArrowFunction(value) ||
        ts.isFunctionExpression(value) ||
        ts.isClassExpression(value))
    )
  }
  const reactCall = (node, clone = false) => {
    if (!ts.isCallExpression(node)) return false
    const callee = node.expression
    const specifiers = checker.getSymbolAtLocation(callee)?.declarations || []
    const imported = specifiers.some((declaration) => {
      if (!ts.isImportSpecifier(declaration)) return false
      const module = declaration.parent.parent.parent.moduleSpecifier.text
      const name = declaration.propertyName?.text || declaration.name.text
      return (
        (module === 'react' && name === (clone ? 'cloneElement' : 'createElement')) ||
        (!clone &&
          ['react/jsx-runtime', 'react/jsx-dev-runtime'].includes(module) &&
          ['jsx', 'jsxs', 'jsxDEV'].includes(name))
      )
    })
    const namespace =
      ts.isPropertyAccessExpression(callee) &&
      checker.getSymbolAtLocation(callee.expression)?.declarations?.some((declaration) => {
        const clause = ts.isNamespaceImport(declaration)
          ? declaration.parent
          : ts.isImportClause(declaration)
            ? declaration
            : null
        const module = clause?.parent.moduleSpecifier.text
        return (
          (module === 'react' && callee.name.text === (clone ? 'cloneElement' : 'createElement')) ||
          (!clone &&
            ['react/jsx-runtime', 'react/jsx-dev-runtime'].includes(module) &&
            ['jsx', 'jsxs', 'jsxDEV'].includes(callee.name.text))
        )
      })
    return imported || namespace
  }
  const reactElementCall = (node) => reactCall(node)
  const intrinsicElement = (node) => {
    while (node && ts.isParenthesizedExpression(node)) node = node.expression
    const tag =
      node &&
      (ts.isJsxElement(node)
        ? node.openingElement.tagName
        : ts.isJsxSelfClosingElement(node)
          ? node.tagName
          : null)
    return (
      (tag && /^[a-z][a-z0-9-]*$/u.test(tag.getText())) ||
      (node &&
        reactElementCall(node) &&
        node.arguments[0] &&
        ts.isStringLiteralLike(node.arguments[0]) &&
        /^[a-z][a-z0-9-]*$/u.test(node.arguments[0].text))
    )
  }
  // Reverse-reference guard: unfamiliar aliases/factories cannot erase a managed
  // component's contract. This intentionally rejects escapes rather than trying
  // to enumerate every object/HOC/conditional/array alias syntax.
  const managedNamespace = (node) => {
    let symbol = valueSymbolAt(node, checker)
    if (!symbol?.declarations?.some(ts.isNamespaceImport)) return false
    if (symbol.flags & ts.SymbolFlags.Alias) symbol = checker.getAliasedSymbol(symbol)
    return checker
      .getExportsOfModule(symbol)
      .some((member) => member.declarations?.some((decl) => componentContract(decl.name)))
  }
  const allowedReference = (node, namespace = false) => {
    const parent = node.parent
    if (
      (ts.isFunctionDeclaration(parent) || ts.isVariableDeclaration(parent)) &&
      parent.name === node
    )
      return true
    if (
      ts.isImportSpecifier(parent) ||
      ts.isExportSpecifier(parent) ||
      ts.isImportClause(parent) ||
      ts.isNamespaceImport(parent)
    )
      return true
    if (
      (ts.isJsxOpeningElement(parent) ||
        ts.isJsxClosingElement(parent) ||
        ts.isJsxSelfClosingElement(parent)) &&
      parent.tagName === node
    )
      return true
    if (ts.isPropertyAccessExpression(parent) && parent.name === node && componentContract(parent))
      return true
    if (ts.isCallExpression(parent) && reactElementCall(parent) && parent.arguments[0] === node)
      return true
    if (
      !namespace &&
      ts.isVariableDeclaration(parent) &&
      parent.initializer === node &&
      ts.isIdentifier(parent.name) &&
      parent.parent.flags & ts.NodeFlags.Const &&
      !writesByChecker.get(checker)?.has(checker.getSymbolAtLocation(parent.name))
    )
      return true
    return false
  }
  const ownedTextAncestor = (node) => {
    for (let parent = node.parent; parent; parent = parent.parent) {
      if (
        ts.isJsxAttribute(parent) &&
        componentContract(parent.parent.parent.tagName)?.fields.includes(parent.name.getText())
      )
        return true
      if (
        ts.isPropertyAssignment(parent) &&
        ts.isObjectLiteralExpression(parent.parent) &&
        reactElementCall(parent.parent.parent) &&
        componentContract(parent.parent.parent.arguments[0])?.fields.includes(
          propertyName(parent.name)
        )
      )
        return true

      if (
        ts.isJsxElement(parent) &&
        componentContract(parent.openingElement.tagName)?.fields.includes('children')
      )
        return true
      if (
        ts.isCallExpression(parent) &&
        componentContract(parent.arguments[0])?.fields.includes('children')
      )
        return true
    }
    return false
  }
  for (const file of [...sources.keys()].sort()) {
    const source = program.getSourceFile(file)
    if (!source) {
      issues.push({ file, code: 'PARSE', detail: 'source missing from program' })
      continue
    }
    files.push(file)
    if (source.parseDiagnostics.length) {
      issues.push({
        file,
        code: 'PARSE',
        detail: ts.flattenDiagnosticMessageText(source.parseDiagnostics[0].messageText, '\n'),
      })
      continue
    }
    const seen = new Set()
    const add = (node, sink) => {
      if (!node || seen.has(node)) return
      seen.add(node)
      if (
        ts.isConditionalExpression(node) &&
        [node.whenTrue, node.whenFalse].some(
          (branch) =>
            ts.isJsxElement(branch) ||
            ts.isJsxSelfClosingElement(branch) ||
            reactElementCall(branch)
        )
      ) {
        add(node.whenTrue, `${sink}/then`)
        add(node.whenFalse, `${sink}/else`)
        return
      }
      if (node.kind === ts.SyntaxKind.NullKeyword || node.kind === ts.SyntaxKind.FalseKeyword)
        return
      if (ts.isJsxElement(node) || ts.isJsxSelfClosingElement(node) || ts.isJsxFragment(node)) {
        const tag = ts.isJsxElement(node)
          ? node.openingElement.tagName.getText()
          : ts.isJsxSelfClosingElement(node)
            ? node.tagName.getText()
            : null
        if (tag && !/^[a-z][a-z0-9-]*$/u.test(tag))
          issues.push({
            file,
            code: 'UNRESOLVED',
            detail: 'custom JSX output at text sink',
            anchor: astAnchor(node),
          })
        return
      }
      if (reactElementCall(node)) {
        if (!ts.isStringLiteralLike(node.arguments[0]))
          issues.push({
            file,
            code: 'UNRESOLVED',
            detail: 'custom component output at text sink',
            anchor: astAnchor(node),
          })
        return
      }
      const line = source.getLineAndCharacterOfPosition(node.getStart()).line + 1
      const identity = { file, producer: producerOf(node), sink, anchor: astAnchor(node) }
      if (ts.isJsxText(node) && !node.text.trim()) return
      try {
        const values = ts.isJsxText(node) ? [node.text] : staticValues(node, checker)
        const rawValues = values.filter(
          (value) => value !== null && value !== false && !value?.[typedText]
        )
        const text = rawValues.filter((value) => typeof value === 'string')
        if (text.length !== rawValues.length) throw new Error('non-text input at text sink')
        for (const exactText of new Set(text))
          sinks.push({
            ...identity,
            text: exactText,
            expressionSha256: hash(
              JSON.stringify([compactAst(node), dependencyShape(node, checker)])
            ),
            count: text.filter((value) => value === exactText).length,
            line,
          })
      } catch (error) {
        issues.push({
          ...identity,
          code: 'UNRESOLVED',
          line,
          detail: error.message,
          expression: node.getText(),
        })
      }
    }
    const walk = (node) => {
      if (
        ts.isCallExpression(node) &&
        reactCall(node, true) &&
        ((node.arguments[1] && node.arguments[1].kind !== ts.SyntaxKind.NullKeyword) ||
          node.arguments.length > 2) &&
        !intrinsicElement(node.arguments[0])
      )
        issues.push({
          file,
          code: 'UNRESOLVED',
          anchor: astAnchor(node),
          detail: 'cloneElement props may overwrite managed element text',
          expression: node.getText(),
        })
      if ((ts.isFunctionDeclaration(node) || ts.isVariableDeclaration(node)) && node.name) {
        const fields = COMPONENT_SINKS[`${file}#${node.name.getText()}`]
        const fn = ts.isVariableDeclaration(node) ? node.initializer : node
        if (fields && fn && ts.isFunctionLike(fn)) {
          for (const parameter of fn.parameters) {
            if (ts.isObjectBindingPattern(parameter.name)) {
              for (const binding of parameter.name.elements) {
                const field = propertyName(binding.propertyName || binding.name)
                if (!fields.includes(field)) continue
                const defaults = (part) => {
                  if (part.initializer) add(part.initializer, `default:${field}`)
                  if (ts.isObjectBindingPattern(part.name) || ts.isArrayBindingPattern(part.name))
                    for (const child of part.name.elements)
                      if (ts.isBindingElement(child)) defaults(child)
                }
                defaults(binding)
              }
            }
            if (parameter.initializer) {
              // An opaque whole-props default can contain any managed field.
              issues.push({
                file,
                code: 'UNRESOLVED',
                anchor: astAnchor(parameter),
                detail: 'whole props default at managed component',
                expression: parameter.getText(),
              })
            }
          }
        }
      }
      if (ts.isIdentifier(node) || ts.isPropertyAccessExpression(node)) {
        const contract = componentContract(node)
        const ns = ts.isIdentifier(node) && managedNamespace(node)
        const namespaceMember =
          ns &&
          ts.isPropertyAccessExpression(node.parent) &&
          node.parent.expression === node &&
          !!checker.getSymbolAtLocation(node.parent)
        if ((contract || ns) && !namespaceMember && !allowedReference(node, ns))
          issues.push({
            file,
            code: 'UNRESOLVED',
            anchor: astAnchor(node),
            detail: 'managed component or namespace escapes a supported render/import boundary',
          })
      }
      if (ts.isJsxOpeningElement(node) || ts.isJsxSelfClosingElement(node)) {
        const tag = node.tagName
        if (!/^[a-z][a-z0-9-]*$/u.test(tag.getText()) && !componentContract(tag)) {
          if (!concreteComponent(tag))
            issues.push({
              file,
              code: 'UNRESOLVED',
              anchor: astAnchor(tag),
              detail: 'unresolved JSX component identity',
            })
        }
      }
      const producer = producerOf(node)
      let catalogFields = PRODUCER_FIELDS[`${file}#${producer}`]
      for (let parent = node.parent; parent && !catalogFields; parent = parent.parent)
        if ((ts.isFunctionDeclaration(parent) || ts.isVariableDeclaration(parent)) && parent.name)
          catalogFields = PRODUCER_FIELDS[`${file}#${parent.name.getText()}`]
      const registered = REGISTRY_FILES.includes(file)
      const legacyUI = LEGACY_UI_PRODUCERS.some((key) => key.split('#')[0] === file)
      if ((ts.isFunctionDeclaration(node) || ts.isVariableDeclaration(node)) && node.name)
        declarations.add(`${file}#${node.name.getText()}`)
      if (ts.isPropertyAssignment(node) && catalogFields && !propertyName(node.name))
        issues.push({
          file,
          code: 'UNRESOLVED',
          detail: 'computed key at an owned return-field contract',
          anchor: astAnchor(node),
        })
      if (ts.isSpreadAssignment(node) && catalogFields)
        issues.push({
          file,
          code: 'UNRESOLVED',
          detail: 'spread value at an owned return-field contract',
          anchor: astAnchor(node),
        })
      if (
        ts.isVariableDeclaration(node) &&
        node.name &&
        PRODUCER_FIELDS[`${file}#${node.name.getText()}`]
      ) {
        let value = node.initializer
        if (
          value &&
          ts.isCallExpression(value) &&
          value.expression.getText() === 'Object.freeze' &&
          !checker.getSymbolAtLocation(value.expression.expression)?.valueDeclaration
        )
          value = value.arguments[0]
        if (
          !value ||
          !ts.isObjectLiteralExpression(value) ||
          writesByChecker.get(checker)?.has(checker.getSymbolAtLocation(node.name)) ||
          escapesByChecker.get(checker)?.has(checker.getSymbolAtLocation(node.name))
        )
          issues.push({
            file,
            code: 'UNRESOLVED',
            detail: 'opaque, mutable or escaped producer object at a field contract',
            anchor: astAnchor(node),
          })
      }
      if (ts.isReturnStatement(node)) {
        let fn = node.parent
        while (fn && !ts.isFunctionLike(fn)) fn = fn.parent
        if (fn?.name && PRODUCER_FIELDS[`${file}#${fn.name.getText()}`] && node.expression) {
          let expression = node.expression
          while (ts.isParenthesizedExpression(expression)) expression = expression.expression
          if (
            !ts.isObjectLiteralExpression(expression) &&
            expression.kind !== ts.SyntaxKind.NullKeyword
          )
            issues.push({
              file,
              code: 'UNRESOLVED',
              detail: 'opaque structured return at an owned field contract',
              anchor: astAnchor(node),
            })
        }
      }
      if (
        ts.isJsxSpreadAttribute(node) &&
        (legacyUI ||
          registered ||
          ownedTextAncestor(node) ||
          componentContract(node.parent.parent.tagName))
      )
        issues.push({
          file,
          code: 'UNRESOLVED',
          detail: 'spread props at registered component sink',
          anchor: astAnchor(node),
        })
      const registryFields =
        file === 'src/lib/copyTokens.js'
          ? ['label', 'body']
          : file === 'src/components/common/EmptyState.jsx'
            ? ['eyebrow', 'title', 'description', 'actionLabel']
            : []
      const fieldAllowed = (name) => catalogFields?.includes(name) || registryFields.includes(name)
      if (ts.isPropertyAssignment(node) && fieldAllowed(propertyName(node.name)))
        add(node.initializer, `field:${propertyName(node.name)}`)
      if (ts.isShorthandPropertyAssignment(node) && fieldAllowed(node.name.text))
        add(node.name, `field:${node.name.text}`)
      if (
        ts.isJsxAttribute(node) &&
        node.initializer &&
        (componentContract(node.parent.parent.tagName)?.fields.includes(node.name.getText()) ||
          ((legacyUI || registered || ownedTextAncestor(node)) && textProp(node.name.getText())))
      ) {
        const value = ts.isJsxExpression(node.initializer)
          ? node.initializer.expression
          : node.initializer
        add(value, `prop:${node.parent.parent.tagName.getText()}.${node.name.getText()}`)
      }
      if (
        ts.isJsxText(node) &&
        (legacyUI ||
          registered ||
          ownedTextAncestor(node) ||
          componentContract(node.parent.openingElement?.tagName)?.fields.includes('children'))
      )
        add(node, `children:${node.parent.openingElement?.tagName.getText() || 'fragment'}`)
      if (
        ts.isJsxExpression(node) &&
        node.expression &&
        (ts.isJsxElement(node.parent) || ts.isJsxFragment(node.parent)) &&
        (legacyUI ||
          registered ||
          ownedTextAncestor(node) ||
          componentContract(node.parent.openingElement?.tagName)?.fields.includes('children'))
      )
        add(
          node.expression,
          `children:${node.parent.openingElement?.tagName.getText() || 'fragment'}`
        )
      if (
        (legacyUI || registered || ownedTextAncestor(node)) &&
        (ts.isJsxElement(node) || ts.isJsxSelfClosingElement(node))
      )
        add(node, 'legacy:component-output')
      if (
        legacyUI &&
        ts.isReturnStatement(node) &&
        node.expression &&
        ts.isCallExpression(node.expression) &&
        !reactElementCall(node.expression)
      )
        add(node.expression, 'legacy:return-output')
      if (ts.isReturnStatement(node) && RETURN_TEXT_SINKS.includes(`${file}#${producer}`))
        add(node.expression, 'return:text')
      if (
        ts.isVariableDeclaration(node) &&
        ts.isIdentifier(node.name) &&
        REGISTRY_BINDINGS[`${file}#${node.name.text}`]
      ) {
        if (writesByChecker.get(checker)?.has(checker.getSymbolAtLocation(node.name)))
          issues.push({
            file,
            code: 'UNRESOLVED',
            detail: 'registry binding has property writes',
            anchor: astAnchor(node),
          })
        if (escapesByChecker.get(checker)?.has(checker.getSymbolAtLocation(node.name)))
          issues.push({
            file,
            code: 'UNRESOLVED',
            detail: 'registry object escapes direct field reads',
            anchor: astAnchor(node),
          })
        const initializer = node.initializer
        const value =
          initializer &&
          ts.isCallExpression(initializer) &&
          initializer.expression.getText() === 'Object.freeze' &&
          !checker.getSymbolAtLocation(initializer.expression.expression)?.valueDeclaration
            ? initializer.arguments[0]
            : initializer
        if (value && ts.isObjectLiteralExpression(value)) {
          for (const property of value.properties) {
            if (ts.isPropertyAssignment(property) && propertyName(property.name))
              add(property.initializer, `registry:${node.name.text}.${propertyName(property.name)}`)
            else
              issues.push({
                file,
                code: 'UNRESOLVED',
                detail: `unsupported registry member ${node.name.text}`,
              })
          }
        } else add(value, `binding:${node.name.text}`)
      }
      // JSX and createElement have the same child boundary. The import binding
      // is checked, so an unrelated function named h does not define a UI sink.
      if (ts.isCallExpression(node)) {
        if (reactElementCall(node)) {
          const contract = componentContract(node.arguments[0])
          if (
            node.arguments[0] &&
            !ts.isStringLiteralLike(node.arguments[0]) &&
            !contract &&
            !concreteComponent(node.arguments[0])
          )
            issues.push({
              file,
              code: 'UNRESOLVED',
              anchor: astAnchor(node),
              detail: 'unresolved React factory component identity',
            })
          if (legacyUI || registered || ownedTextAncestor(node))
            add(node, 'legacy:component-output')

          if (
            registered ||
            legacyUI ||
            contract?.fields.includes('children') ||
            ownedTextAncestor(node)
          )
            node.arguments
              .slice(2)
              .forEach((child) => add(child, `children:${node.arguments[0]?.getText()}`))
          if (
            (contract || legacyUI || registered || ownedTextAncestor(node)) &&
            node.arguments[1] &&
            node.arguments[1].kind !== ts.SyntaxKind.NullKeyword
          ) {
            if (!ts.isObjectLiteralExpression(node.arguments[1]))
              issues.push({
                file,
                code: 'UNRESOLVED',
                detail: 'non-literal props at registered component sink',
                anchor: astAnchor(node),
              })
            else
              for (const property of node.arguments[1].properties) {
                if (ts.isSpreadAssignment(property))
                  issues.push({
                    file,
                    code: 'UNRESOLVED',
                    detail: 'spread props at registered component sink',
                    anchor: astAnchor(property),
                  })
                else if (ts.isPropertyAssignment(property) && !propertyName(property.name))
                  issues.push({
                    file,
                    code: 'UNRESOLVED',
                    anchor: astAnchor(property),
                    detail: 'computed props at component sink',
                  })
                else if (
                  ts.isPropertyAssignment(property) &&
                  (contract?.fields.includes(propertyName(property.name)) ||
                    ((legacyUI || registered || ownedTextAncestor(node)) &&
                      textProp(propertyName(property.name))))
                )
                  add(
                    property.initializer,
                    `prop:${contract?.key || node.arguments[0].getText()}.${propertyName(property.name)}`
                  )
                else if (
                  ts.isShorthandPropertyAssignment(property) &&
                  (contract?.fields.includes(property.name.text) ||
                    ((legacyUI || registered || ownedTextAncestor(node)) &&
                      textProp(property.name.text)))
                )
                  add(
                    property.name,
                    `prop:${contract?.key || node.arguments[0].getText()}.${property.name.text}`
                  )
              }
          }
        }
      }
      ts.forEachChild(node, walk)
    }
    walk(source)
  }
  if (requireCatalog)
    for (const key of REQUIRED_CONTRACTS)
      if (!declarations.has(key))
        issues.push({
          file: key.split('#')[0],
          code: 'CATALOG_SOURCE',
          detail: `missing contract declaration ${key}; moving/removing a sink requires explicit review mapping`,
        })
  return { version: 1, files, sinks, issues }
}

export function receiptKey(entry) {
  return JSON.stringify([
    entry.file,
    entry.producer,
    entry.sink,
    entry.anchor,
    entry.text,
    entry.expressionSha256,
  ])
}
export function receiptRows(manifest) {
  return manifest.sinks
    .map(({ line: _line, ...entry }) => entry)
    .sort((a, b) => receiptKey(a).localeCompare(receiptKey(b)))
}

/** Same validator for legacy and no-exemption calibration. Unknown is never exempt. */
export function validateSinks(manifest, receipts, trustedReceipts, { calibration = false } = {}) {
  const issues = [...manifest.issues]
  const maps = []
  for (const [label, rows] of [
    ['receipt', receipts],
    ['trusted-base', trustedReceipts],
  ]) {
    const map = new Map()
    for (const entry of rows) {
      const key = receiptKey(entry)
      if (
        !entry.file ||
        !entry.producer ||
        !entry.sink ||
        !entry.anchor ||
        typeof entry.text !== 'string' ||
        !/^[a-f0-9]{64}$/u.test(entry.expressionSha256) ||
        !Number.isInteger(entry.count) ||
        entry.count < 1 ||
        map.has(key)
      )
        issues.push({ code: 'INVALID_RECEIPT', detail: `${label}: ${key}` })
      map.set(key, entry.count)
    }
    maps.push(map)
  }
  const [current, trusted] = maps
  for (const [key, count] of current)
    if (count > (trusted.get(key) || 0)) issues.push({ code: 'RECEIPT_GROWTH', detail: key })
  const actual = new Map(receiptRows(manifest).map((entry) => [receiptKey(entry), entry.count]))
  for (const [key, count] of actual)
    if (calibration || count !== current.get(key)) issues.push({ code: 'RAW_SINK', detail: key })
  for (const [key, count] of current)
    if (count !== actual.get(key)) issues.push({ code: 'STALE_RECEIPT', detail: key })
  return issues
}
