// @ts-check
// Syntax/binding policy. Deliberately independent of ESLint configuration and ignores.
import { createHash } from 'node:crypto'
import { createRequire } from 'node:module'
import * as espree from 'espree'
import * as scope from 'eslint-scope'
import { KEYS as VISITOR_KEYS } from 'eslint-visitor-keys'
const KEYS = { ...VISITOR_KEYS, JSXOpeningFragment: ['attributes'], JSXClosingFragment: [] }

const require = createRequire(import.meta.url)
export function parserVersions() {
  const expected = {
      espree: '10.4.0',
      'eslint-scope': '8.4.0',
      'eslint-visitor-keys': '4.2.1',
      acorn: '8.16.0',
      'acorn-jsx': '5.3.2',
      esrecurse: '4.3.0',
      estraverse: '5.3.0',
    },
    actual = {}
  for (const [name, version] of Object.entries(expected)) {
    const consumer = {
      acorn: 'espree',
      'acorn-jsx': 'espree',
      esrecurse: 'eslint-scope',
      estraverse: 'esrecurse',
    }[name]
    const load = consumer ? createRequire(require.resolve(consumer)) : require
    actual[name] = load(`${name}/package.json`).version
    if (actual[name] !== version)
      fail(
        'PARSER_POLICY_MISMATCH',
        `${name} ${actual[name]} requires reviewed policy relabel; expected ${version}`
      )
  }
  return actual
}
export const POLICY = 'raw-number-ast-v2'
export const DIRECTORIES = ['src/components', 'src/hooks', 'src/pages', 'src/lib']
export const EXTENSIONS = ['.js', '.jsx', '.mjs', '.cjs']
export const compare = (a, b) => (a < b ? -1 : a > b ? 1 : 0)
export const json = (value) => `${JSON.stringify(value, null, 2)}\n`
export const hash = (value) =>
  createHash('sha256')
    .update(typeof value === 'string' ? value : json(value))
    .digest('hex')
export const fail = (code, detail) => {
  throw Object.assign(new Error(`${code}: ${detail}`), { code })
}
export const managed = (file) => DIRECTORIES.some((dir) => file.startsWith(`${dir}/`))
export const supported = (file) => EXTENSIONS.some((ext) => file.endsWith(ext))
export const unchain = (node) =>
  node?.type === 'ChainExpression' ? unchain(node.expression) : node
// Only these semantic scalars are supported. Unknown node/child is never treated as a leaf.
const SCALARS = {
  Program: ['sourceType'],
  Identifier: ['name'],
  PrivateIdentifier: ['name'],
  Literal: ['value', 'regex', 'bigint'],
  ExpressionStatement: ['directive'],
  BlockStatement: [],
  EmptyStatement: [],
  DebuggerStatement: [],
  WithStatement: [],
  ReturnStatement: [],
  LabeledStatement: [],
  BreakStatement: [],
  ContinueStatement: [],
  IfStatement: [],
  SwitchStatement: [],
  SwitchCase: [],
  ThrowStatement: [],
  TryStatement: [],
  CatchClause: [],
  WhileStatement: [],
  DoWhileStatement: [],
  ForStatement: [],
  ForInStatement: [],
  ForOfStatement: ['await'],
  FunctionDeclaration: ['generator', 'async', 'expression'],
  FunctionExpression: ['generator', 'async', 'expression'],
  ArrowFunctionExpression: ['generator', 'async', 'expression'],
  VariableDeclaration: ['kind'],
  VariableDeclarator: [],
  ThisExpression: [],
  Super: [],
  ArrayExpression: [],
  ObjectExpression: [],
  Property: ['kind', 'method', 'shorthand', 'computed'],
  SequenceExpression: [],
  UnaryExpression: ['operator', 'prefix'],
  UpdateExpression: ['operator', 'prefix'],
  BinaryExpression: ['operator'],
  LogicalExpression: ['operator'],
  AssignmentExpression: ['operator'],
  ConditionalExpression: [],
  NewExpression: [],
  CallExpression: ['optional'],
  MemberExpression: ['computed', 'optional'],
  ChainExpression: [],
  YieldExpression: ['delegate'],
  AwaitExpression: [],
  TemplateLiteral: [],
  TemplateElement: ['value', 'tail'],
  TaggedTemplateExpression: [],
  SpreadElement: [],
  RestElement: [],
  AssignmentPattern: [],
  ArrayPattern: [],
  ObjectPattern: [],
  ClassDeclaration: [],
  ClassExpression: [],
  ClassBody: [],
  MethodDefinition: ['kind', 'computed', 'static'],
  PropertyDefinition: ['computed', 'static'],
  StaticBlock: [],
  MetaProperty: [],
  ImportExpression: ['phase'],
  ImportDeclaration: ['importKind', 'phase'],
  ImportSpecifier: ['importKind'],
  ImportDefaultSpecifier: [],
  ImportNamespaceSpecifier: [],
  ImportAttribute: [],
  ExportNamedDeclaration: ['exportKind'],
  ExportDefaultDeclaration: [],
  ExportAllDeclaration: ['exportKind'],
  ExportSpecifier: ['exportKind'],
  JSXIdentifier: ['name'],
  JSXNamespacedName: [],
  JSXMemberExpression: [],
  JSXEmptyExpression: [],
  JSXExpressionContainer: [],
  JSXSpreadChild: [],
  JSXOpeningElement: ['selfClosing'],
  JSXClosingElement: [],
  JSXElement: [],
  JSXFragment: [],
  JSXOpeningFragment: [],
  JSXClosingFragment: [],
  JSXAttribute: [],
  JSXSpreadAttribute: [],
  JSXText: ['value'],
}
const METADATA = new Set([
  'type',
  'start',
  'end',
  'range',
  'loc',
  'raw',
  'tokens',
  'comments',
  'parent',
])
function tagged(value) {
  if (typeof value === 'bigint') return { bigint: String(value) }
  if (value instanceof RegExp) return { regexp: [value.source, value.flags] }
  if (value === undefined) return { undefined: true }
  if (typeof value === 'number' && !Number.isFinite(value)) return { number: String(value) }
  return value
}
export function children(node) {
  const keys = KEYS[node.type]
  if (!keys || !Object.hasOwn(SCALARS, node.type)) fail('UNKNOWN_NODE', node.type)
  const result = []
  for (const [key, value] of Object.entries(node)) {
    if (METADATA.has(key) || keys.includes(key) || SCALARS[node.type].includes(key)) continue
    if (value && typeof value === 'object') fail('UNKNOWN_CHILD', `${node.type}.${key}`)
    // Unknown parser scalars are metadata, never silently serialized as semantics.
  }
  for (const key of keys) {
    const value = node[key]
    if (Array.isArray(value))
      value.forEach((child, index) => {
        if (child) result.push([key, index, child])
      })
    else if (value) result.push([key, null, value])
  }
  return result
}
export function canonical(node, replace = () => undefined) {
  if (!node) return null
  const replacement = replace(node)
  if (replacement !== undefined) return replacement
  const result = { type: node.type }
  children(node)
  for (const key of SCALARS[node.type])
    if (Object.hasOwn(node, key)) result[key] = tagged(node[key])
  for (const key of KEYS[node.type]) {
    const value = node[key]
    result[key] = Array.isArray(value)
      ? value.map((child) => canonical(child, replace))
      : canonical(value, replace)
  }
  return result
}
export function parseSource(file, source) {
  let ast
  try {
    ast = espree.parse(source, {
      ecmaVersion: 2026,
      sourceType: file.endsWith('.cjs') ? 'commonjs' : 'module',
      ecmaFeatures: { jsx: true },
      range: true,
      loc: true,
      tokens: true,
      comment: true,
    })
  } catch (error) {
    fail('PARSE_ERROR', `${file}: ${error.message}`)
  }
  canonical(ast)
  let manager
  try {
    manager = scope.analyze(ast, {
      ecmaVersion: 2026,
      sourceType: file.endsWith('.cjs') ? 'commonjs' : 'module',
      optimistic: false,
      ignoreEval: false,
      impliedStrict: !file.endsWith('.cjs'),
      nodejsScope: file.endsWith('.cjs'),
    })
  } catch (error) {
    fail('BINDING_ERROR', `${file}: ${error.message}`)
  }
  const refs = new Map(),
    variables = new Map(),
    parents = new Map(),
    owners = new Map(),
    statements = new Map(),
    nodes = []
  for (const s of manager.scopes) {
    for (const ref of [...s.references, ...s.through]) refs.set(ref.identifier, ref)
    for (const variable of s.variables)
      for (const id of variable.identifiers) variables.set(id, variable)
  }
  function nameOf(node) {
    if (!node) return null
    if (
      node.type === 'Identifier' ||
      node.type === 'PrivateIdentifier' ||
      node.type === 'JSXIdentifier'
    )
      return node.name
    if (node.type === 'Literal') return String(node.value)
    if (node.type === 'MemberExpression')
      return `${nameOf(node.object) || '<expression>'}.${nameOf(node.property) || '<computed>'}`
    return null
  }
  function visit(node, owner, statement, parent = null, edge = '', index = null) {
    parents.set(node, { node: parent, edge, index })
    const parentNode = parent
    let name = null
    if (/^(Function|Class)(Declaration|Expression)$/.test(node.type) && node.id) name = node.id.name
    if (
      /FunctionExpression|ArrowFunctionExpression|ClassExpression/.test(node.type) &&
      parentNode
    ) {
      if (parentNode.type === 'VariableDeclarator') name = nameOf(parentNode.id)
      if (parentNode.type === 'AssignmentExpression')
        name = `assignment:${hash(canonical(parentNode.left))}`
      if (['Property', 'MethodDefinition', 'PropertyDefinition'].includes(parentNode.type))
        name = nameOf(parentNode.key)
    }
    if (name) owner = owner === '<module>' ? name : `${owner}/${name}`
    if (node.type.endsWith('Statement') || node.type === 'VariableDeclaration') statement = node
    owners.set(node, owner)
    statements.set(node, statement || ast)
    nodes.push(node)
    for (const [key, i, child] of children(node)) visit(child, owner, statement, node, key, i)
  }
  visit(ast, '<module>', null)
  const parsed = { file, source, ast, manager, refs, variables, parents, owners, statements, nodes }
  return parsed
}
export function variableOf(parsed, node) {
  return parsed.refs.get(node)?.resolved || parsed.variables.get(node) || null
}
export function singleConst(parsed, node) {
  if (node?.type !== 'Identifier') return null
  const v = variableOf(parsed, node),
    def = v?.defs?.[0]
  if (
    v?.defs.length !== 1 ||
    def.type !== 'Variable' ||
    def.parent.kind !== 'const' ||
    v.references.some((r) => r.isWrite() && !r.init)
  )
    return null
  return def.node.init
}
export function staticProperty(parsed, member) {
  if (!member.computed && member.property.type === 'Identifier') return member.property.name
  if (member.property.type === 'Literal' && typeof member.property.value === 'string')
    return member.property.value
  const init = singleConst(parsed, member.property)
  return init?.type === 'Literal' && typeof init.value === 'string' ? init.value : null
}
export function globalIdentifier(parsed, node, name) {
  return (
    node?.type === 'Identifier' &&
    node.name === name &&
    parsed.refs.has(node) &&
    !variableOf(parsed, node)
  )
}
const ROOTS = ['globalThis', 'window', 'self']
export function globalNumber(parsed, node) {
  node = unchain(node)
  if (globalIdentifier(parsed, node, 'Number'))
    return { form: 'direct', token: node, bindingKind: 'global', bindingIdentity: 'Number' }
  if (
    node?.type === 'MemberExpression' &&
    ROOTS.some((root) => globalIdentifier(parsed, node.object, root)) &&
    staticProperty(parsed, node) === 'Number'
  )
    return {
      form: `qualified:${node.object.name}:${node.computed ? 'computed' : 'dot'}`,
      token: node.object,
      bindingKind: 'global',
      bindingIdentity: `${node.object.name}.Number`,
    }
  return null
}
const ARITHMETIC = new Set(['+', '-', '*', '/', '%', '**', '<<', '>>', '>>>', '&', '|', '^'])
export function familyOf(argument) {
  const n = unchain(argument)
  if (!n) return ['other', 'arity']
  if (n.type === 'MemberExpression') return ['C', 'member-spine']
  if (
    [
      'Identifier',
      'LogicalExpression',
      'ConditionalExpression',
      'AssignmentExpression',
      'UpdateExpression',
    ].includes(n.type) ||
    (n.type === 'BinaryExpression' && ARITHMETIC.has(n.operator)) ||
    (n.type === 'UnaryExpression' && ['+', '-', '~'].includes(n.operator))
  )
    return ['D', n.type]
  if (
    [
      'Literal',
      'CallExpression',
      'NewExpression',
      'ArrayExpression',
      'ObjectExpression',
      'FunctionExpression',
      'ArrowFunctionExpression',
      'ClassExpression',
      'ThisExpression',
      'Super',
      'SequenceExpression',
      'AwaitExpression',
      'YieldExpression',
      'TemplateLiteral',
      'TaggedTemplateExpression',
      'MetaProperty',
      'ImportExpression',
      'JSXElement',
      'JSXFragment',
      'SpreadElement',
      'BinaryExpression',
      'UnaryExpression',
    ].includes(n.type)
  )
    return ['other', n.type]
  fail('UNSUPPORTED_EXPRESSION', n.type)
}
export function nodePath(parsed, node, stop) {
  const path = []
  while (node && node !== stop) {
    const p = parsed.parents.get(node)
    if (!p?.node) break
    path.unshift([p.edge, p.index])
    node = p.node
  }
  return path
}
function evidence(parsed, node) {
  const statement = parsed.statements.get(node),
    guards = []
  let cursor = node
  while (cursor !== parsed.ast) {
    const p = parsed.parents.get(cursor)
    if (!p?.node) break
    if (
      [
        'IfStatement',
        'ConditionalExpression',
        'LogicalExpression',
        'ForStatement',
        'ForInStatement',
        'ForOfStatement',
        'WhileStatement',
        'DoWhileStatement',
        'SwitchCase',
        'CatchClause',
      ].includes(p.node.type)
    )
      guards.push({ edge: p.edge, ast: canonical(p.node) })
    cursor = p.node
  }
  return { statement: canonical(statement), edge: nodePath(parsed, node, statement), guards }
}
function bindingIdentity(parsed, identifier) {
  const variable = variableOf(parsed, identifier)
  if (!variable) return 'Number'
  return json(
    variable.defs.map((d) => ({
      type: d.type,
      name: d.name.name,
      owner: parsed.owners.get(d.name),
      from: d.type === 'ImportBinding' ? canonical(d.parent) : null,
    }))
  )
}
export function scanParsed(parsed) {
  const occurrences = [],
    referenceLedger = [],
    exempt = [],
    consumed = new Map()
  const add = (node, details, reference = null) => {
    const owner = parsed.owners.get(node),
      ast = canonical(node)
    const callOrReferenceHash = hash(ast)
    const identity = {
      file: parsed.file,
      owner,
      calleeForm: details.form,
      bindingKind: details.bindingKind,
      bindingIdentity: details.bindingIdentity,
      family: details.family,
      callOrReferenceHash,
    }
    const debtKey = hash(Object.values(identity)),
      ev = evidence(parsed, node)
    const occurrence = {
      ...identity,
      debtKey,
      familyReason: details.reason,
      evidenceHash: hash(ev),
      evidence: ev,
      ast,
      argument: details.argument ? canonical(details.argument) : null,
      argumentText: details.argument ? parsed.source.slice(...details.argument.range) : null,
      statement: canonical(parsed.statements.get(node)),
      slot: nodePath(parsed, node, parsed.statements.get(node)),
      range: node.range,
      loc: node.loc.start,
      node,
      parsed,
    }
    occurrences.push(occurrence)
    if (reference)
      consumed.set(reference, { disposition: 'debt', debtKey, occurrenceSpan: node.range })
  }
  for (const node of parsed.nodes) {
    if (node.type !== 'CallExpression' && node.type !== 'NewExpression') continue
    const callee = unchain(node.callee),
      number = globalNumber(parsed, callee)
    let details
    if (number) {
      const [family, reason] =
        node.type === 'CallExpression' &&
        node.arguments.length === 1 &&
        node.arguments[0].type !== 'SpreadElement'
          ? familyOf(node.arguments[0])
          : ['other', 'arity-or-new']
      details = {
        ...number,
        form: `${node.type === 'NewExpression' ? 'new:' : ''}${number.form}${node.optional ? ':optional' : ''}`,
        family,
        reason,
        argument: node.arguments.length === 1 ? node.arguments[0] : null,
      }
    } else if (callee?.type === 'Identifier' && callee.name === 'Number') {
      details = {
        form: 'shadowed-call',
        bindingKind: 'local',
        bindingIdentity: bindingIdentity(parsed, callee),
        family: 'other',
        reason: 'shadowed-number',
      }
    } else if (callee?.type === 'MemberExpression' && staticProperty(parsed, callee) === 'Number') {
      details = {
        form: 'member-call',
        bindingKind: 'member',
        bindingIdentity: hash(canonical(callee.object)),
        family: 'other',
        reason: 'non-global-number-member',
      }
    }
    if (details) add(node, details, number?.token)
  }
  const constants = new Set([
    'EPSILON',
    'MAX_VALUE',
    'MIN_VALUE',
    'MAX_SAFE_INTEGER',
    'MIN_SAFE_INTEGER',
    'POSITIVE_INFINITY',
    'NEGATIVE_INFINITY',
    'NaN',
  ])
  const predicates = new Set(['isFinite', 'isNaN', 'isInteger', 'isSafeInteger'])
  for (const [id, ref] of parsed.refs) {
    if (ref.resolved || !['Number', ...ROOTS].includes(id.name)) continue
    let node = id,
      p = parsed.parents.get(node),
      reason = null
    if (p?.node?.type === 'UnaryExpression' && p.node.operator === 'typeof')
      reason = 'typeof-global'
    if (ROOTS.includes(id.name) && p?.node?.type === 'MemberExpression' && p.edge === 'object') {
      const property = staticProperty(parsed, p.node)
      if (property && property !== 'Number') reason = 'known-non-number-root-property'
      else if (property === 'Number') {
        node = p.node
        p = parsed.parents.get(node)
      }
    }
    if (
      !reason &&
      p?.node?.type === 'MemberExpression' &&
      p.edge === 'object' &&
      globalNumber(parsed, node)
    ) {
      const property = staticProperty(parsed, p.node),
        grand = parsed.parents.get(p.node)?.node
      const write =
        (grand?.type === 'AssignmentExpression' && grand.left === p.node) ||
        grand?.type === 'UpdateExpression' ||
        (grand?.type === 'UnaryExpression' && grand.operator === 'delete')
      if (
        !write &&
        (constants.has(property) ||
          predicates.has(property) ||
          (['parseInt', 'parseFloat'].includes(property) &&
            grand?.type === 'CallExpression' &&
            grand.callee === p.node))
      )
        reason = 'number-member-exempt'
    }
    if (reason) {
      exempt.push({ span: id.range, reason })
      referenceLedger.push({ span: id.range, name: id.name, disposition: 'exempt', reason })
      continue
    }
    if (!consumed.has(id)) {
      // The immediate reference-bearing expression and parent edge are sufficient; siblings are excluded.
      let expression = node
      if (p?.node?.type === 'MemberExpression' && p.edge === 'object') expression = p.node
      const ep = parsed.parents.get(expression)
      const envelope = {
        ...canonical(expression),
        referenceParent: ep?.node?.type,
        referenceEdge: ep?.edge,
      }
      const form =
        ROOTS.includes(id.name) && node === id
          ? 'global-root-escape'
          : `reference:${ep?.node?.type || 'root'}:${ep?.edge || ''}`
      add(
        expression,
        { form, bindingKind: 'global', bindingIdentity: id.name, family: 'other', reason: form },
        id
      )
      const actual = occurrences.at(-1)
      actual.callOrReferenceHash = hash(envelope)
      actual.debtKey = hash([
        actual.file,
        actual.owner,
        actual.calleeForm,
        actual.bindingKind,
        actual.bindingIdentity,
        actual.family,
        actual.callOrReferenceHash,
      ])
      consumed.set(id, {
        disposition: 'debt',
        debtKey: actual.debtKey,
        occurrenceSpan: expression.range,
      })
    }
    referenceLedger.push({ span: id.range, name: id.name, ...consumed.get(id) })
  }
  // Independent AST call list reconciles each direct acquisition token, not aggregate counts.
  for (const o of occurrences) {
    const number =
      o.node.type === 'CallExpression' || o.node.type === 'NewExpression'
        ? globalNumber(parsed, unchain(o.node.callee))
        : null
    if (
      number &&
      !referenceLedger.some((r) => r.span[0] === number.token.range[0] && r.debtKey === o.debtKey)
    )
      fail(
        'REFERENCE_COVERAGE',
        `${parsed.file}:${o.range[0]} ${json(referenceLedger.filter((r) => r.span[0] === number.token.range[0]))} ${o.debtKey}`
      )
  }
  return { parsed, occurrences, referenceLedger, exempt }
}
export function inventory(scans) {
  const entries = new Map(),
    coverage = [],
    families = { C: 0, D: 0, other: 0 },
    perFile = []
  for (const scan of [...scans].sort((a, b) => compare(a.parsed.file, b.parsed.file))) {
    const file = scan.parsed.file
    if (!managed(file)) continue
    coverage.push({ file, sourceHash: hash(scan.parsed.source) })
    for (const o of scan.occurrences) {
      const {
        debtKey,
        owner,
        calleeForm,
        bindingKind,
        bindingIdentity,
        family,
        callOrReferenceHash,
      } = o
      if (!entries.has(debtKey))
        entries.set(debtKey, {
          debtKey,
          file,
          owner,
          calleeForm,
          bindingKind,
          bindingIdentity,
          family,
          callOrReferenceHash,
          count: 0,
        })
      entries.get(debtKey).count++
      families[family]++
    }
    if (scan.occurrences.length) perFile.push({ file, count: scan.occurrences.length })
  }
  return {
    version: 2,
    policyVersion: POLICY,
    scope: { directories: DIRECTORIES, extensions: EXTENSIONS },
    fileCoverage: coverage,
    entries: [...entries.values()].sort((a, b) => compare(a.debtKey, b.debtKey)),
    total: Object.values(families).reduce((a, b) => a + b, 0),
    fileCount: perFile.length,
    families,
    perFile,
  }
}
