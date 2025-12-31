// @ts-check
// M1/M2/M4 are finite syntax models. Review is required for non-observable or unmapped value flow.
import {
  canonical,
  children,
  unchain,
  variableOf,
  singleConst,
  staticProperty,
  globalIdentifier,
  globalNumber,
  hash,
  json,
  compare,
  POLICY,
  fail,
} from './raw-number-inventory.mjs'
import { independentModels } from './raw-number-state.mjs'
import { resolveImport } from './raw-number-source.mjs'
export function normalize(parsed, expression, alias = true) {
  const node = unchain(expression)
  if (!node) return null
  if (alias && node.type === 'Identifier') {
    const init = singleConst(parsed, node)
    if (init && ['Identifier', 'MemberExpression', 'ChainExpression'].includes(init.type))
      return normalize(parsed, init, false)
  }
  if (node.type === 'Identifier') {
    const v = variableOf(parsed, node),
      def = v?.defs[0]
    if (def?.type === 'Parameter') return { type: 'Identifier', name: `$p${def.index}` }
    return {
      type: 'Identifier',
      name: node.name,
      binding: def ? `${parsed.owners.get(def.name)}:${def.type}` : v ? 'implicit' : 'global',
    }
  }
  if (node.type === 'MemberExpression') {
    const property = staticProperty(parsed, node)
    return {
      type: 'MemberExpression',
      object: normalize(parsed, node.object, alias),
      property:
        property === null
          ? normalize(parsed, node.property, alias)
          : { type: 'Identifier', name: property },
      computed: property === null,
    }
  }
  return canonical(node, (n) =>
    n !== node &&
    (n.type === 'Identifier' || n.type === 'MemberExpression' || n.type === 'ChainExpression')
      ? normalize(parsed, n, false)
      : undefined
  )
}
export const operand = (parsed, node) => hash(normalize(parsed, node))
export function resolver(universe, read) {
  const active = new Set()
  function exported(file, name) {
    const key = `${file}:${name}`
    if (active.has(key)) fail('RETIREMENT_DEPENDENCY_UNRESOLVED', `cyclic export ${key}`)
    active.add(key)
    try {
      const parsed = universe.scans.get(file)?.parsed
      if (!parsed?.nodes) return null
      for (const n of parsed.ast.body) {
        if (n.type === 'ExportDefaultDeclaration' && name === 'default')
          return definition(parsed, n.declaration)
        if (n.type === 'ExportNamedDeclaration') {
          const d = n.declaration
          if (d?.id?.name === name) return definition(parsed, d)
          if (d?.type === 'VariableDeclaration')
            for (const dec of d.declarations)
              if (dec.id.name === name) return definition(parsed, dec.id)
          for (const s of n.specifiers)
            if ((s.exported.name || s.exported.value) === name) {
              if (n.source) {
                const f = resolveImport(read, file, n.source.value)
                return f ? exported(f, s.local.name || s.local.value) : null
              }
              return definition(parsed, s.local)
            }
        }
        if (n.type === 'ExportAllDeclaration' && !n.exported) {
          const f = resolveImport(read, file, n.source.value),
            result = f ? exported(f, name) : null
          if (result) return result
        }
      }
      for (const n of parsed.nodes)
        if (n.type === 'AssignmentExpression' && n.operator === '=') {
          const left = n.left
          const moduleExports =
            left.type === 'MemberExpression' &&
            left.object.type === 'Identifier' &&
            left.object.name === 'module' &&
            staticProperty(parsed, left) === 'exports'
          const named =
            left.type === 'MemberExpression' &&
            left.object.type === 'Identifier' &&
            left.object.name === 'exports'
          if (named && staticProperty(parsed, left) === name) return definition(parsed, n.right)
          if (moduleExports && name === 'default') return definition(parsed, n.right)
          if (moduleExports && n.right.type === 'ObjectExpression')
            for (const prop of n.right.properties)
              if (prop.type === 'Property' && (prop.key.name || prop.key.value) === name)
                return definition(parsed, prop.value)
        }
      return null
    } finally {
      active.delete(key)
    }
  }
  function requiredFile(parsed, node) {
    if (
      node?.type !== 'CallExpression' ||
      !globalIdentifier(parsed, node.callee, 'require') ||
      node.arguments.length !== 1 ||
      node.arguments[0].type !== 'Literal' ||
      typeof node.arguments[0].value !== 'string'
    )
      return null
    return resolveImport(read, parsed.file, node.arguments[0].value)
  }
  function definition(parsed, node) {
    node = unchain(node)
    if (!node) return null
    if (
      ['FunctionDeclaration', 'FunctionExpression', 'ArrowFunctionExpression'].includes(node.type)
    )
      return { parsed, node, file: parsed.file, owner: parsed.owners.get(node) }
    if (node.type === 'MemberExpression') {
      const namespace =
        requiredFile(parsed, node.object) || requiredFile(parsed, singleConst(parsed, node.object))
      const member = staticProperty(parsed, node)
      if (namespace && member) return exported(namespace, member)
      const v = node.object.type === 'Identifier' ? variableOf(parsed, node.object) : null,
        d = v?.defs[0]
      if (d?.type === 'ImportBinding' && d.node.type === 'ImportNamespaceSpecifier') {
        const f = resolveImport(read, parsed.file, d.parent.source.value),
          name = staticProperty(parsed, node)
        return f && name ? exported(f, name) : null
      }
      return null
    }
    if (node.type !== 'Identifier') return null
    const v = variableOf(parsed, node),
      def = v?.defs[0]
    if (!def || v.defs.length !== 1) return null
    if (def.type === 'ImportBinding') {
      const f = resolveImport(read, parsed.file, def.parent.source.value)
      return f
        ? exported(
            f,
            def.node.type === 'ImportDefaultSpecifier'
              ? 'default'
              : def.node.imported?.name || def.node.imported?.value
          )
        : null
    }
    if (def.type === 'FunctionName') return definition(parsed, def.node)
    if (
      def.type === 'Variable' &&
      def.parent.kind === 'const' &&
      !v.references.some((r) => r.isWrite() && !r.init)
    ) {
      const init = def.node.init,
        required = requiredFile(parsed, init)
      if (required) {
        if (def.node.id.type === 'ObjectPattern')
          for (const prop of def.node.id.properties)
            if (prop.type === 'Property' && prop.value.name === node.name)
              return exported(required, prop.key.name || prop.key.value)
        return exported(required, 'default')
      }
    }
    const init = singleConst(parsed, node)
    return init && init !== node ? definition(parsed, init) : null
  }
  function helper(parsed, call, helperEntries = []) {
    if (
      call.type !== 'CallExpression' ||
      call.arguments.length !== 1 ||
      call.arguments[0].type === 'SpreadElement'
    )
      return null
    const d = definition(parsed, call.callee)
    if (!d) return null
    if (d.file === 'src/lib/numericUtils.js' && d.node.id?.name === 'toNullableNumber')
      return { ...d, kind: 'migrated-nullable' }
    const entry = helperEntries.find(
      (e) =>
        e.file === d.file &&
        e.owner === d.owner &&
        e.sourceHash === hash(d.parsed.source) &&
        e.definitionHash === hash(canonical(d.node)) &&
        e.usageBindings?.some(
          (u) => u.file === parsed.file && u.calleeHash === hash(canonical(call.callee))
        ) &&
        e.cross_model_review?.verdict === 'ACCEPT' &&
        independentModels(e.cross_model_review) &&
        e.cross_model_review.subjectManifestHash ===
          hash([
            e.file,
            e.owner,
            e.sourceHash,
            e.definitionHash,
            e.exportName,
            e.usageBindings,
            e.contractRefs,
          ]) &&
        e.reviewRefs.includes(e.cross_model_review.evidenceRef) &&
        read.read(e.cross_model_review.evidenceRef, true) !== null &&
        e.status === 'reviewed' &&
        e.reviewRefs?.length &&
        e.contractRefs?.length &&
        e.contractRefs.every((file) => read.read(file, true) !== null)
    )
    return entry ? { ...d, kind: 'named-helper', entry } : null
  }
  return { definition, exported, helper }
}
// Reviewed external call boundaries; new packages require an explicit policy review.
const PACKAGE_BOUNDARIES = new Set([
  'react',
  'react-dom',
  'react-dom/client',
  'react-dom/server',
  'zustand',
  'react-router-dom',
  'zod',
])
// Closed non-coercing boundary. Every other unresolved callee is evidence, never absence.
function knownBoundary(parsed, callee) {
  callee = unchain(callee)
  if (callee?.type === 'Identifier') {
    if (['String', 'Boolean', 'Object', 'Array'].some((n) => globalIdentifier(parsed, callee, n)))
      return true
    const def = variableOf(parsed, callee)?.defs[0]
    if (def?.type === 'ImportBinding') return PACKAGE_BOUNDARIES.has(def.parent.source.value)
  }
  if (callee?.type === 'MemberExpression') {
    const member = staticProperty(parsed, callee)
    if (
      ['isFinite', 'isNaN', 'isInteger', 'isSafeInteger'].includes(member) &&
      globalIdentifier(parsed, callee.object, 'Number')
    )
      return true
    if (['stringify', 'parse'].includes(member) && globalIdentifier(parsed, callee.object, 'JSON'))
      return true
    // Only direct package namespace imports are external; object aliases are unknown.
    const def =
      callee.object.type === 'Identifier' ? variableOf(parsed, callee.object)?.defs[0] : null
    if (def?.type === 'ImportBinding' && def.node.type === 'ImportNamespaceSpecifier')
      return PACKAGE_BOUNDARIES.has(def.parent.source.value)
  }
  return false
}
function functionContains(def, node) {
  return (
    node.range[0] >= def.node.range[0] &&
    node.range[1] <= def.node.range[1] &&
    def.parsed.owners.get(node) === def.owner
  )
}
function parameterSlot(parsed, node, fn) {
  node = unchain(node)
  const init = node?.type === 'Identifier' ? singleConst(parsed, node) : null
  if (init) node = unchain(init)
  if (node?.type !== 'Identifier') return null
  const d = variableOf(parsed, node)?.defs[0]
  return d?.type === 'Parameter' && d.node === fn ? d.index : null
}
export function kLedger(u, resolve, helperEntries = []) {
  const ledger = [],
    beforeDedup = [],
    bySpan = new Map(),
    normalizedCache = new WeakMap()
  const add = (parsed, node, role, strictOnly = false, definition = null) => {
    if (!normalizedCache.has(node)) normalizedCache.set(node, normalize(parsed, node))
    const normalized = normalizedCache.get(node)
    const use = {
      file: parsed.file,
      owner: parsed.owners.get(node),
      span: node.range,
      role,
      operand: hash(normalized),
      normalized,
      strictOnly,
      ...(definition ? { definition } : {}),
    }
    beforeDedup.push(use)
    const key = json([parsed.file, node.range])
    const existing = bySpan.get(key)
    if (existing) {
      existing.roles.push(role)
      existing.strictOnly &&= strictOnly
    } else {
      const entry = { ...use, roles: [role] }
      ledger.push(entry)
      bySpan.set(key, entry)
    }
  }
  const slotCache = new WeakMap(),
    activeSlots = new WeakSet()
  function rawSlots(def) {
    if (activeSlots.has(def.node)) return new Set(def.node.params.map((_, i) => i))
    if (slotCache.has(def.node)) return slotCache.get(def.node)
    const slots = new Set()
    slotCache.set(def.node, slots)
    activeSlots.add(def.node)
    for (const node of def.parsed.nodes) {
      if (!functionContains(def, node)) continue
      let args = []
      if (
        ['CallExpression', 'NewExpression'].includes(node.type) &&
        globalNumber(def.parsed, node.callee)
      )
        args = node.arguments
      if (node.type === 'UnaryExpression' && ['+', '-', '~'].includes(node.operator))
        args = [node.argument]
      if (
        node.type === 'BinaryExpression' &&
        [
          '+',
          '-',
          '*',
          '/',
          '%',
          '**',
          '|',
          '&',
          '^',
          '<<',
          '>>',
          '>>>',
          '<',
          '>',
          '<=',
          '>=',
        ].includes(node.operator)
      )
        args = [node.left, node.right]
      if (
        node.type === 'CallExpression' &&
        node.callee.type === 'MemberExpression' &&
        globalIdentifier(def.parsed, node.callee.object, 'Math')
      )
        args = node.arguments
      if (
        ['CallExpression', 'NewExpression', 'TaggedTemplateExpression'].includes(node.type) &&
        !globalNumber(def.parsed, node.callee) &&
        !resolve.helper(def.parsed, node, helperEntries) &&
        !knownBoundary(def.parsed, node.callee || node.tag)
      ) {
        const callee = resolve.definition(def.parsed, node.callee || node.tag)
        const callArgs = node.arguments || node.quasi.expressions
        args = callee ? [...rawSlots(callee)].map((i) => callArgs[i]).filter(Boolean) : callArgs
      }
      for (let arg of args) {
        if (arg.type === 'SpreadElement') arg = arg.argument
        const slot = parameterSlot(def.parsed, arg, def.node)
        if (slot !== null) slots.add(slot)
      }
    }
    activeSlots.delete(def.node)
    return slots
  }
  for (const scan of u.scans.values()) {
    const p = scan.parsed
    for (const n of p.nodes || []) {
      if ((n.type === 'CallExpression' || n.type === 'NewExpression') && globalNumber(p, n.callee))
        for (const a of n.arguments) if (a.type !== 'SpreadElement') add(p, a, 'Number')
      if (n.type === 'UnaryExpression' && ['+', '-', '~'].includes(n.operator))
        add(p, n.argument, `unary:${n.operator}`)
      if (
        n.type === 'BinaryExpression' &&
        [
          '+',
          '-',
          '*',
          '/',
          '%',
          '**',
          '|',
          '&',
          '^',
          '<<',
          '>>',
          '>>>',
          '<',
          '>',
          '<=',
          '>=',
        ].includes(n.operator)
      ) {
        const strict = ['+', '<', '>', '<=', '>='].includes(n.operator)
        add(p, n.left, `binary:${n.operator}`, strict)
        add(p, n.right, `binary:${n.operator}`, strict)
      }
      if (['CallExpression', 'NewExpression', 'TaggedTemplateExpression'].includes(n.type)) {
        if (n.callee?.type === 'MemberExpression' && globalIdentifier(p, n.callee.object, 'Math'))
          for (const a of n.arguments) if (a.type !== 'SpreadElement') add(p, a, 'Math')
        if (resolve.helper(p, n, helperEntries) || globalNumber(p, n.callee)) continue
        const callee = n.callee || n.tag
        if (knownBoundary(p, callee)) continue
        const args = n.arguments || n.quasi.expressions
        const d = resolve.definition(p, callee)
        {
          const unknownArgument = (a) => {
            if (!a || /Function|Class/.test(a.type)) return
            if (a.type === 'SpreadElement') return unknownArgument(a.argument)
            if (
              a.type === 'MemberExpression' ||
              a.type === 'ChainExpression' ||
              (a.type === 'Identifier' && p.refs.has(a))
            )
              add(p, a, 'unresolved-callee')
            // Unknown callable may destructure an aggregate. Preserve contained operands too.
            for (const [, , child] of children(a)) unknownArgument(child)
          }
          if (!d) unknownArgument(callee)
          for (const a of args) if (!d || a.type === 'SpreadElement') unknownArgument(a)
        }
        if (d)
          for (const slot of rawSlots(d)) {
            const a = args[slot]
            if (a && a.type !== 'SpreadElement')
              add(p, a, 'raw-wrapper', false, { file: d.file, hash: hash(canonical(d.node)) })
          }
      }
    }
  }
  return { uses: ledger.sort((a, b) => compare(json(a), json(b))), beforeDedup }
}
function holePath(node, path) {
  for (const [key, index] of path) {
    node = index === null ? node?.[key] : node?.[key]?.[index]
  }
  return node
}
function matchPattern(pattern, actual, holders) {
  if (pattern?.type === 'RatchetHole') {
    if (!actual?.type || actual.type.endsWith('Statement')) return false
    holders.set(pattern.id, actual)
    return true
  }
  if (pattern?.type === 'RatchetStatement')
    return actual?.type?.endsWith('Statement') || actual?.type === 'VariableDeclaration'
  if (
    pattern === null ||
    actual === null ||
    typeof pattern !== 'object' ||
    typeof actual !== 'object'
  )
    return Object.is(pattern, actual)
  if (Array.isArray(pattern))
    return (
      Array.isArray(actual) &&
      pattern.length === actual.length &&
      pattern.every((p, i) => matchPattern(p, actual[i], holders))
    )
  const keys = Object.keys(pattern)
  return (
    keys.length === Object.keys(actual).length &&
    keys.every((k) => Object.hasOwn(actual, k) && matchPattern(pattern[k], actual[k], holders))
  )
}
// A statement group carries all holes together. No ordinal matching of ambiguous candidates.
export function mappings(census, u0, head, resolve0) {
  const groups = new Map(),
    result = [],
    astCache = new WeakMap(),
    hashCache = new WeakMap()
  const astOf = (n) => {
    if (!astCache.has(n)) astCache.set(n, canonical(n))
    return astCache.get(n)
  }
  const hashOf = (n) => {
    if (!hashCache.has(n)) hashCache.set(n, hash(astOf(n)))
    return hashCache.get(n)
  }
  for (const unit of census.units) {
    const key = json([unit.file, unit.owner, unit.statementHash, unit.statementSlot])
    if (!groups.has(key)) groups.set(key, [])
    groups.get(key).push(unit)
  }
  const candidates = []
  for (const units of groups.values()) {
    const first = units[0],
      original = u0.scans.get(first.file)?.parsed
    if (!original?.nodes) fail('CENSUS_ORIGIN_MISMATCH', first.file)
    const origin = original.nodes.find(
      (n) =>
        n.type === first.statement.type &&
        json(statementSlot(original, n)) === json(first.statementSlot)
    )
    if (origin && hashOf(origin) !== first.statementHash)
      fail('CENSUS_ORIGIN_MISMATCH', first.censusId)
    if (!origin) fail('CENSUS_ORIGIN_MISMATCH', first.censusId)
    const holes = new Map()
    for (const unit of units) {
      const node = holePath(origin, unit.slot)
      if (!node) fail('CENSUS_ORIGIN_MISMATCH', unit.censusId)
      holes.set(node, unit.censusId)
    }
    // Existing helper holes are reserved and cannot be borrowed by new units.
    let reserved = 0
    for (const n of original.nodes)
      if (
        n !== origin &&
        n.range[0] >= origin.range[0] &&
        n.range[1] <= origin.range[1] &&
        original.owners.get(n) === first.owner &&
        resolve0.helper(original, n) &&
        units.some((u) => u.operand === operand(original, n.arguments[0]))
      )
        holes.set(n, `reserved:${reserved++}`)
    const pattern = canonical(origin, (n) => {
      if (holes.has(n)) return { type: 'RatchetHole', id: holes.get(n) }
      if (n !== origin && (n.type.endsWith('Statement') || n.type === 'VariableDeclaration'))
        return { type: 'RatchetStatement' }
      return undefined
    })
    const scan = head.scans.get(first.file),
      matches = []
    for (const n of scan?.parsed.nodes || []) {
      if (n.type !== origin.type || scan.parsed.owners.get(n) !== original.owners.get(origin))
        continue
      const holders = new Map()
      if (matchPattern(pattern, astOf(n), holders)) matches.push({ node: n, holders })
    }
    candidates.push({ units, matches })
  }
  const liveMatches = new Map()
  for (const group of candidates) {
    const parsed = head.scans.get(group.units[0].file)?.parsed
    const live = group.matches.filter((m) =>
      group.units.every((unit) => {
        const holder = holePath(m.node, unit.slot)
        return head.scans
          .get(unit.file)
          ?.occurrences.some((o) => o.node === holder && o.debtKey === unit.originDebtKey)
      })
    )
    if (
      parsed &&
      live.length === 1 &&
      candidates.filter((other) =>
        other.matches.some(
          (m) =>
            m.node === live[0].node &&
            other.units.every((unit) =>
              head.scans
                .get(unit.file)
                ?.occurrences.some(
                  (o) => o.node === holePath(m.node, unit.slot) && o.debtKey === unit.originDebtKey
                )
            )
        )
      ).length === 1
    )
      liveMatches.set(group, live[0])
  }
  for (const group of candidates) {
    const chosen = liveMatches.get(group)
    group.matches = chosen
      ? [chosen]
      : group.matches.filter((m) => ![...liveMatches.values()].some((x) => x.node === m.node))
  }
  for (const group of candidates)
    for (const unit of group.units) {
      const match = group.matches.length === 1 ? group.matches[0] : null
      const conflicts =
        match &&
        candidates.some(
          (other) => other !== group && other.matches.some((m) => m.node === match.node)
        )
      const holder = match && !conflicts ? holePath(match.node, unit.slot) : null
      result.push({
        censusId: unit.censusId,
        state: holder
          ? 'mapped'
          : group.matches.length || conflicts
            ? 'AMBIGUOUS_LINEAGE'
            : 'unmapped',
        holder,
        statement: match?.node || null,
      })
    }
  return result
}
export function statementSlot(parsed, node) {
  const path = []
  while (node && node !== parsed.ast) {
    const p = parsed.parents.get(node)
    if (!p?.node) break
    path.unshift([p.edge, p.index])
    node = p.node
  }
  return path
}
export function createCensus(baseCommit, u) {
  const units = []
  const counters = new Map()
  for (const scan of [...u.scans.values()].sort((a, b) => compare(a.parsed.file, b.parsed.file)))
    for (const o of scan.occurrences)
      if (o.family === 'C' && /^src\/(?:components|hooks|pages|lib)\//.test(o.file)) {
        const index = counters.get(o.debtKey) || 0
        counters.set(o.debtKey, index + 1)
        units.push({
          censusId: hash([baseCommit, o.debtKey, index]),
          originDebtKey: o.debtKey,
          evidenceHash: o.evidenceHash,
          file: o.file,
          owner: o.owner,
          calleeForm: o.calleeForm,
          bindingKind: o.bindingKind,
          bindingIdentity: o.bindingIdentity,
          argument: o.argument,
          argumentText: o.argumentText,
          operand: operand(o.parsed, o.node.arguments[0]),
          normalized: normalize(o.parsed, o.node.arguments[0]),
          statement: o.statement,
          statementHash: hash(o.statement),
          statementSlot: statementSlot(o.parsed, o.parsed.statements.get(o.node)),
          slot: o.slot,
        })
      }
  const body = {
    version: 1,
    B0: baseCommit,
    policyVersion: POLICY,
    sourceManifestHash: hash(u.manifest),
    units: units.sort((a, b) => compare(a.censusId, b.censusId)),
  }
  return { ...body, originDigest: hash(body) }
}
export function pendingDispositions(census) {
  return {
    version: 1,
    policyVersion: POLICY,
    live: census.units.map((u) => ({
      censusId: u.censusId,
      evidenceHash: u.evidenceHash,
      count: 1,
      status: 'pending',
      rationale: '',
      owner: '',
      issue: 941,
      evidenceRefs: [],
      reviewRefs: [],
    })),
    helperEntries: [],
    events: [],
    proposals: [],
  }
}
function useCount(ledger, h, strict, file = null, owner = null) {
  return ledger.uses.filter(
    (u) =>
      u.operand === h &&
      (strict || !u.strictOnly) &&
      (!file || u.file === file) &&
      (!owner || u.owner === owner)
  )
}
export function conservation({ unit, retired, claims, base, origin, head, mapped, kind }) {
  const strict =
    kind === 'code-deleted' ||
    !mapped ||
    [...claims, ...retired].some(
      (e) => e.operand === unit.operand && (e.kind === 'code-deleted' || !e.mapped)
    )
  const r = new Set(claims.filter((e) => e.operand === unit.operand).map((e) => e.censusId)).size
  const rh = new Set(
    [...retired, ...claims]
      .filter(
        (e) =>
          e.originFile === unit.file && e.originOwner === unit.owner && e.operand === unit.operand
      )
      .map((e) => e.censusId)
  ).size
  const b = useCount(base, unit.operand, strict),
    h = useCount(head, unit.operand, strict)
  const b0 = useCount(origin, unit.operand, true, unit.file, unit.owner),
    ho = useCount(head, unit.operand, true, unit.file, unit.owner)
  const required = kind === 'code-deleted' || !mapped
  const findings = []
  if (h.length > b.length - r)
    findings.push({
      code: 'C_RETIREMENT_TRANSFERRED',
      equation: 'PR_BASE',
      expected: b.length - r,
      actual: h.length,
      positions: h.map(({ file, owner, span, roles }) => ({ file, owner, span, roles })),
    })
  if (required && ho.length > b0.length - rh)
    findings.push({
      code: 'C_RETIREMENT_TRANSFERRED',
      equation: 'B0_CUMULATIVE',
      expected: b0.length - rh,
      actual: ho.length,
      positions: ho.map(({ file, owner, span, roles }) => ({ file, owner, span, roles })),
    })
  return { strict, r, R_H: rh, B: b, H: h, B0: b0, originHead: ho, findings }
}
export function targetsInHolder(parsed, holder, resolve, kind, unit, helperEntries) {
  const targets = []
  let root = holder
  const init = holder?.type === 'Identifier' ? singleConst(parsed, holder) : null
  if (init) root = init
  function visit(n) {
    if (!n || /Function|Class/.test(n.type)) return
    const helper = resolve.helper(parsed, n, helperEntries)
    if (helper?.kind === kind && operand(parsed, n.arguments[0]) === unit.operand) targets.push(n)
    for (const [, , c] of children(n)) visit(c)
  }
  visit(root)
  return targets
}
export function materializeMutant(unit, mapping, target, parsed) {
  const holder = mapping.state === 'mapped' ? mapping.holder : target
  if (!holder || !parsed) return { status: 'MUTANT_UNMATERIALIZABLE' }
  // Rebuild only when B0's identifiers resolve to the same normalized operand in H.
  let argument = unit.argumentText
  if (target && operand(parsed, target.arguments[0]) === unit.operand)
    argument = parsed.source.slice(...target.arguments[0].range)
  else if (mapping.holder && globalNumber(parsed, mapping.holder.callee))
    argument = parsed.source.slice(...mapping.holder.arguments[0].range)
  else return { status: 'MUTANT_UNMATERIALIZABLE' }
  const reused =
    mapping.state === 'mapped' &&
    target &&
    !(target.range[0] >= holder.range[0] && target.range[1] <= holder.range[1])
  function effects(node) {
    if (!node) return false
    if (
      [
        'CallExpression',
        'NewExpression',
        'AssignmentExpression',
        'UpdateExpression',
        'AwaitExpression',
        'YieldExpression',
        'TaggedTemplateExpression',
        'SpreadElement',
      ].includes(node.type) ||
      (node.type === 'UnaryExpression' && node.operator === 'delete')
    )
      return true
    return children(node).some(([, , child]) => effects(child))
  }
  const mutable =
    target &&
    parsed.nodes.some(
      (n) =>
        n.range[0] >= target.arguments[0].range[0] &&
        n.range[1] <= target.arguments[0].range[1] &&
        parsed.refs.has(n) &&
        variableOf(parsed, n)?.references.some((r) => r.isWrite() && !r.init)
    )
  if (reused && (effects(unit.argument) || effects(target.arguments[0]) || mutable))
    return {
      status: 'MUTANT_UNMATERIALIZABLE',
      reason: 'shared target would re-evaluate an effectful or mutable original operand',
    }
  const replacement = `Number(${argument})`,
    source =
      parsed.source.slice(0, holder.range[0]) + replacement + parsed.source.slice(holder.range[1])
  return {
    status: 'MATERIALIZED',
    attributable:
      !target ||
      (reused && holder.type === 'Identifier' && singleConst(parsed, holder) === target) ||
      (holder.range[0] === target.range[0] && holder.range[1] === target.range[1]),
    file: parsed.file,
    probeRange: target?.arguments[0]?.range || mapping.holder?.arguments?.[0]?.range,
    range: holder.range,
    original: parsed.source.slice(...holder.range),
    replacement,
    source,
    hash: hash(source),
    mutantKind: mapping.state === 'mapped' ? 'slot-restore' : 'exclusive-T-revert',
    B0Argument: unit.argumentText,
    headArgument: argument,
  }
}

export function retirementOracle(unit, mapping, headLedger) {
  return hash({
    censusId: unit.censusId,
    originDebtKey: unit.originDebtKey,
    operand: unit.operand,
    mapping: {
      state: mapping.state,
      holder: mapping.holder?.range || null,
      holderHash: mapping.holder ? hash(canonical(mapping.holder)) : null,
    },
    uses: headLedger.uses.filter((u) => u.operand === unit.operand),
  })
}
