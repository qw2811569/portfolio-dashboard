// @ts-check

import { relative, sep } from 'node:path'

/** @typedef {import('eslint').Rule} Rule */

// Root-cause gate (2026-06-27 · isFinite-Number coercion trap · marathon canary R1;
// 2026-08-02 · nullable extraction hard-line follow-up).
//
// A raw `Number(value)` is not a nullable parser: null, false, blank strings, and empty arrays all
// become a finite zero. This rule has two enforcement layers:
//
// 1. Data-flow gate (`traceGuardAliases`). When a raw Number() result (including its latest
//    reassignment or an alias chain) reaches a Number.isFinite guard that controls an if/ternary
//    extraction, report the raw source. Boolean guard aliases and negated guards are control flow.
// 2. Migrated-boundary hard line (`banRawNumberCalls`). Files enabled with this option may not call
//    raw Number() at all. Intentional conversions must use a named helper or a reviewed parser.
//
// Canonical nullable replacement: src/lib/numericUtils.js -> toNullableNumber(value). Intentional
// Boolean comparator conversion: booleanSortKey(value). Verified digit-token parsing should use a
// named parser such as parseVerifiedIntegerToken rather than looking like unknown-data extraction.
//
// Escape hatch (must carry a reason, per docs/decisions/2026-05-03-code-rules-governance.md):
//   // eslint-disable-next-line codebase-rules/no-isfinite-number-coercion -- ticket=... reason=...

/**
 * @param {import('estree').Node | null | undefined} node
 * @returns {import('estree').Node | null | undefined}
 */
const unwrapChain = (node) => (node?.type === 'ChainExpression' ? node.expression : node)

/**
 * @param {import('estree').MemberExpression} node
 * @returns {string | null}
 */
const memberPropertyName = (node) =>
  node.computed
    ? node.property.type === 'Literal' && typeof node.property.value === 'string'
      ? node.property.value
      : null
    : node.property.type === 'Identifier'
      ? node.property.name
      : null

/**
 * @param {import('estree').Node | null | undefined} node
 * @returns {boolean}
 */
const isNumberIsFiniteCall = (node) => {
  const unwrapped = unwrapChain(node)
  if (!unwrapped || unwrapped.type !== 'CallExpression') return false
  const callee = unwrapped.callee
  return !!(
    callee.type === 'MemberExpression' &&
    !callee.computed &&
    callee.object.type === 'Identifier' &&
    callee.object.name === 'Number' &&
    callee.property.type === 'Identifier' &&
    callee.property.name === 'isFinite' &&
    unwrapped.arguments.length === 1
  )
}

/**
 * Resolve the nearest lexical binding for an identifier.
 * @param {Rule.RuleContext} context
 * @param {import('estree').Identifier} idNode
 */
const resolveVariable = (context, idNode) => {
  let scope
  try {
    scope = context.sourceCode.getScope(idNode)
  } catch {
    return null
  }
  for (let current = scope; current; current = current.upper) {
    const variable = current.variables.find((candidate) => candidate.name === idNode.name)
    if (variable) return variable
  }
  return null
}

/**
 * @param {Rule.RuleContext} context
 * @param {import('estree').Node | null | undefined} node
 */
const isUnshadowedGlobalObject = (context, node) => {
  const unwrapped = unwrapChain(node)
  if (!unwrapped || unwrapped.type !== 'Identifier') return false
  if (!['globalThis', 'window', 'self'].includes(unwrapped.name)) return false
  const variable = resolveVariable(context, unwrapped)
  return !variable || variable.defs.length === 0
}

/**
 * Preserve the original runtime-wide baseline gate while strict boundary batches are migrated:
 * direct Number() and a single-assignment local used as the positive if/ternary test. The strict
 * mode below is what closes alias/negation/reassignment bypasses for migrated boundaries.
 *
 * @param {Rule.RuleContext} context
 * @param {import('estree').Node | null | undefined} node
 * @returns {import('estree').CallExpression | null}
 */
const findLegacyRawNumberSource = (context, node) => {
  const unwrapped = unwrapChain(node)
  if (isNumberCall(context, unwrapped)) {
    return /** @type {import('estree').CallExpression} */ (unwrapped)
  }
  if (!unwrapped || unwrapped.type !== 'Identifier') return null
  const variable = resolveVariable(context, unwrapped)
  if (!variable) return null
  const writeCount = variable.references.filter(
    (reference) => typeof reference.isWrite === 'function' && reference.isWrite()
  ).length
  if (writeCount > 1) return null
  for (const definition of variable.defs) {
    const init = definition.node?.type === 'VariableDeclarator' ? definition.node.init : null
    if (isNumberCall(context, init)) {
      return /** @type {import('estree').CallExpression} */ (unwrapChain(init))
    }
  }
  return null
}

/**
 * Return the value written by the closest write before this identifier use. Looking at the latest
 * write is what distinguishes a safe overwrite (`n = readNormalizedValue()`) from the reassignment
 * bypass (`n = Number(raw)`).
 *
 * @param {Rule.RuleContext} context
 * @param {import('estree').Identifier} idNode
 * @param {number} before
 * @returns {{ value: import('estree').Node, position: number } | null}
 */
const findLatestWrite = (context, idNode, before) => {
  const variable = resolveVariable(context, idNode)
  if (!variable) return null

  /** @type {Array<{ value: import('estree').Node, position: number }>} */
  const writes = []
  for (const definition of variable.defs) {
    const declarator = definition.node
    if (declarator?.type !== 'VariableDeclarator' || !declarator.init) continue
    const position = declarator.id.range?.[0] ?? declarator.range?.[0] ?? -1
    writes.push({ value: declarator.init, position })
  }
  for (const reference of variable.references) {
    if (typeof reference.isWrite !== 'function' || !reference.isWrite() || !reference.writeExpr) {
      continue
    }
    const position = reference.identifier.range?.[0] ?? -1
    writes.push({ value: reference.writeExpr, position })
  }

  return (
    writes
      .filter((write) => write.position >= 0 && write.position < before)
      .sort((left, right) => right.position - left.position)[0] || null
  )
}

/**
 * Resolve a callee expression to the unshadowed global Number constructor. This closes the
 * `const coerce = Number; coerce(value)` bypass, while refusing a locally declared function named
 * Number. `globalThis.Number(value)` and `(0, Number)(value)` are the same coercion source.
 *
 * @param {Rule.RuleContext} context
 * @param {import('estree').Node | null | undefined} node
 * @param {number} before
 * @param {Set<object>} [seen]
 * @returns {boolean}
 */
const resolvesToGlobalNumber = (context, node, before, seen = new Set()) => {
  const unwrapped = unwrapChain(node)
  if (!unwrapped) return false

  if (unwrapped.type === 'SequenceExpression') {
    return resolvesToGlobalNumber(
      context,
      unwrapped.expressions[unwrapped.expressions.length - 1],
      before,
      seen
    )
  }

  if (unwrapped.type === 'MemberExpression') {
    return (
      memberPropertyName(unwrapped) === 'Number' &&
      isUnshadowedGlobalObject(context, unwrapped.object)
    )
  }

  // A bound constructor remains the same coercer. Resolve the object rather than trusting the
  // method spelling, so a locally shadowed Number.bind(...) stays outside the rule.
  if (unwrapped.type === 'CallExpression') {
    const callee = unwrapChain(unwrapped.callee)
    if (
      callee?.type === 'MemberExpression' &&
      memberPropertyName(callee) === 'bind' &&
      resolvesToGlobalNumber(context, callee.object, before, seen)
    ) {
      return true
    }
    return false
  }

  if (unwrapped.type !== 'Identifier') return false
  const variable = resolveVariable(context, unwrapped)
  if (unwrapped.name === 'Number' && (!variable || variable.defs.length === 0)) return true
  if (!variable || seen.has(variable)) return false

  seen.add(variable)

  // `const { Number: coerce } = globalThis` creates a binding whose write expression is the whole
  // global object. Preserve the selected property in the resolution instead of treating `coerce`
  // as an alias of globalThis itself.
  for (const definition of variable.defs) {
    const declarator = definition.node
    if (
      declarator?.type !== 'VariableDeclarator' ||
      declarator.id.type !== 'ObjectPattern' ||
      !declarator.init ||
      (declarator.range?.[0] ?? -1) >= before ||
      !isUnshadowedGlobalObject(context, declarator.init)
    ) {
      continue
    }
    const selectsNumber = declarator.id.properties.some((property) => {
      if (property.type !== 'Property' || property.kind !== 'init') return false
      const keyName = property.computed
        ? property.key.type === 'Literal'
          ? property.key.value
          : null
        : property.key.type === 'Identifier'
          ? property.key.name
          : property.key.type === 'Literal'
            ? property.key.value
            : null
      const value =
        property.value.type === 'AssignmentPattern' ? property.value.left : property.value
      return keyName === 'Number' && value.type === 'Identifier' && value.name === unwrapped.name
    })
    if (selectsNumber) return true
  }

  const write = findLatestWrite(context, unwrapped, before)
  if (!write) return false
  return resolvesToGlobalNumber(context, write.value, write.position, seen)
}

/**
 * @param {Rule.RuleContext} context
 * @param {import('estree').Node | null | undefined} node
 * @returns {boolean} true if node calls global Number (directly or through a callee alias)
 */
const isNumberCall = (context, node) => {
  const unwrapped = unwrapChain(node)
  if (!unwrapped || unwrapped.type !== 'CallExpression') return false
  const callee = unwrapChain(unwrapped.callee)
  if (
    callee?.type === 'MemberExpression' &&
    ['call', 'apply'].includes(memberPropertyName(callee) || '')
  ) {
    return resolvesToGlobalNumber(
      context,
      callee.object,
      unwrapped.range?.[0] ?? Number.POSITIVE_INFINITY
    )
  }
  return resolvesToGlobalNumber(context, callee, unwrapped.range?.[0] ?? Number.POSITIVE_INFINITY)
}

/**
 * Trace an isFinite argument through identifier aliases/latest writes to the raw Number() call that
 * produced it. The `before` cursor prevents a later write from laundering an earlier alias.
 *
 * @param {Rule.RuleContext} context
 * @param {import('estree').Node | null | undefined} node
 * @param {number} before
 * @param {Set<object>} [seen]
 * @returns {import('estree').CallExpression | null}
 */
const findRawNumberSource = (context, node, before, seen = new Set()) => {
  const unwrapped = unwrapChain(node)
  if (!unwrapped) return null
  if (isNumberCall(context, unwrapped)) {
    return /** @type {import('estree').CallExpression} */ (unwrapped)
  }
  if (unwrapped.type !== 'Identifier') return null

  const variable = resolveVariable(context, unwrapped)
  if (!variable || seen.has(variable)) return null
  seen.add(variable)
  const write = findLatestWrite(context, unwrapped, before)
  if (!write) return null
  return findRawNumberSource(context, write.value, write.position, seen)
}

/**
 * @param {import('estree').Node} node
 * @returns {import('estree').Node | null}
 */
const findControlTestUse = (node) => {
  let current = node
  for (let parent = current.parent; parent; parent = current.parent) {
    if (
      (parent.type === 'UnaryExpression' && parent.operator === '!') ||
      parent.type === 'LogicalExpression' ||
      parent.type === 'BinaryExpression' ||
      parent.type === 'SequenceExpression'
    ) {
      current = parent
      continue
    }
    if (
      (parent.type === 'IfStatement' ||
        parent.type === 'ConditionalExpression' ||
        parent.type === 'WhileStatement' ||
        parent.type === 'DoWhileStatement') &&
      parent.test === current
    ) {
      return parent.test
    }
    return null
  }
  return null
}

/**
 * @param {Rule.RuleContext} context
 * @param {import('estree').Identifier} idNode
 * @param {Set<object>} seen
 * @returns {import('estree').Node[]}
 */
const findBooleanBindingControlTests = (context, idNode, seen) => {
  const variable = resolveVariable(context, idNode)
  if (!variable || seen.has(variable)) return []
  seen.add(variable)

  const tests = []
  for (const reference of variable.references) {
    if (typeof reference.isRead !== 'function' || !reference.isRead()) continue
    const read = reference.identifier
    const controlTest = findControlTestUse(read)
    if (controlTest) {
      tests.push(controlTest)
      continue
    }

    const parent = read.parent
    if (
      parent?.type === 'VariableDeclarator' &&
      parent.init === read &&
      parent.id.type === 'Identifier'
    ) {
      tests.push(...findBooleanBindingControlTests(context, parent.id, seen))
      continue
    }
    if (
      parent?.type === 'AssignmentExpression' &&
      parent.right === read &&
      parent.left.type === 'Identifier'
    ) {
      tests.push(...findBooleanBindingControlTests(context, parent.left, seen))
    }
  }

  return [...new Set(tests)]
}

/**
 * Expand from the Number.isFinite call to the complete local predicate. For a boolean binding this
 * stops at the initializer/assignment; for a direct branch it reaches the full controlling test.
 * @param {import('estree').Node} node
 */
const findGuardPredicateRoot = (node) => {
  let current = node
  for (let parent = current.parent; parent; parent = current.parent) {
    if (
      (parent.type === 'UnaryExpression' && parent.operator === '!') ||
      parent.type === 'LogicalExpression' ||
      parent.type === 'BinaryExpression' ||
      parent.type === 'SequenceExpression'
    ) {
      current = parent
      continue
    }
    break
  }
  return current
}

/**
 * A finite check is in the missing-as-zero extraction family only when it controls a branch, either
 * directly (including negation/logical wrappers) or through a boolean local/alias. A validation-only
 * return such as `return Number.isFinite(Number(x)) && Number(x) > 0` remains outside this rule.
 *
 * @param {Rule.RuleContext} context
 * @param {import('estree').CallExpression} node
 * @returns {import('estree').Node[]}
 */
const findControllingTests = (context, node) => {
  const direct = findControlTestUse(node)
  if (direct) return [direct]

  const predicate = findGuardPredicateRoot(node)
  const parent = predicate.parent
  if (
    parent?.type === 'VariableDeclarator' &&
    parent.init === predicate &&
    parent.id.type === 'Identifier'
  ) {
    return findBooleanBindingControlTests(context, parent.id, new Set())
  }
  if (
    parent?.type === 'AssignmentExpression' &&
    parent.right === predicate &&
    parent.left.type === 'Identifier'
  ) {
    return findBooleanBindingControlTests(context, parent.left, new Set())
  }
  return []
}

const normalizeFingerprintAnchor = (value) =>
  String(value || '')
    .replace(/\s+/gu, ' ')
    .trim()

/** @type {Rule.RuleModule} */
export default {
  meta: {
    type: 'problem',
    docs: {
      description:
        'Ban raw Number() at migrated nullable boundaries and when its value flows through aliases/reassignments into a finite-guarded extraction branch.',
    },
    schema: [
      {
        type: 'object',
        properties: {
          banRawNumberCalls: { type: 'boolean' },
          traceGuardAliases: { type: 'boolean' },
          grandfatheredFiniteFlows: {
            type: 'array',
            items: {
              type: 'object',
              required: ['file', 'sourceAnchor', 'guardAnchor', 'count'],
              properties: {
                file: { type: 'string' },
                sourceAnchor: { type: 'string' },
                guardAnchor: { type: 'string' },
                count: { type: 'integer', minimum: 1 },
              },
              additionalProperties: false,
            },
          },
          emitFiniteFlowFingerprints: { type: 'boolean' },
        },
        additionalProperties: false,
      },
    ],
    messages: {
      isFiniteCoercion:
        'Nullable extraction used a raw Number() source before a finite-guarded branch. Number(null)/Number(false)/Number("")/Number([]) become a finite 0, including through aliases, boolean guards, negation, and reassignment. Use toNullableNumber(value) and branch on null instead. Escape: // eslint-disable-next-line codebase-rules/no-isfinite-number-coercion -- ticket=... reason=...',
      rawNumberBoundary:
        'Raw Number() is forbidden in this migrated nullable/unknown extraction boundary. Use toNullableNumber(value), booleanSortKey(value), or a named verified-token parser. Escape requires ticket=... and reason=....',
      finiteFlowFingerprint: '__FINITE_FLOW_FINGERPRINT__{{fingerprint}}',
    },
  },
  create(context) {
    const banRawNumberCalls = context.options[0]?.banRawNumberCalls === true
    const traceGuardAliases = context.options[0]?.traceGuardAliases === true
    const finiteFlowGrandfatherEntries = Array.isArray(context.options[0]?.grandfatheredFiniteFlows)
      ? context.options[0].grandfatheredFiniteFlows
      : []
    const emitFiniteFlowFingerprints = context.options[0]?.emitFiniteFlowFingerprints === true
    const reportedSources = new Set()
    const grandfatherUseCount = new Map()
    const physicalFilename =
      typeof context.getPhysicalFilename === 'function'
        ? context.getPhysicalFilename()
        : context.getFilename()
    const relativeFilename = relative(process.cwd(), physicalFilename).split(sep).join('/')
    const grandfatherLimitByKey = new Map(
      finiteFlowGrandfatherEntries.map((entry) => [
        JSON.stringify([entry.file, entry.sourceAnchor, entry.guardAnchor]),
        entry.count,
      ])
    )

    /**
     * The independent finite-flow baseline binds the raw source to the complete local predicate and
     * every downstream controlling test. Keeping only the raw line would let a guard be weakened while
     * the source-text ratchet and ESLint both remain green. Line numbers are deliberately excluded.
     *
     * @param {import('estree').CallExpression} source
     * @param {import('estree').CallExpression} finiteCall
     * @param {import('estree').Node[]} controllingTests
     */
    const finiteFlowFingerprint = (source, finiteCall, controllingTests) => {
      const lineIndex = (source.loc?.start.line ?? 0) - 1
      const sourceLine =
        lineIndex < 0 ? '' : normalizeFingerprintAnchor(context.sourceCode.lines[lineIndex] || '')
      const sourceExpression = normalizeFingerprintAnchor(context.sourceCode.getText(source))
      const sourceAnchor = sourceLine.includes(sourceExpression)
        ? sourceLine
        : `${sourceLine} :: ${sourceExpression}`
      const guardParts = [findGuardPredicateRoot(finiteCall), ...controllingTests]
        .map((node) => normalizeFingerprintAnchor(context.sourceCode.getText(node)))
        .filter(Boolean)
      const guardAnchor = [...new Set(guardParts)].sort().join(' => ')
      return { file: relativeFilename, sourceAnchor, guardAnchor }
    }

    /**
     * @param {{ file: string, sourceAnchor: string, guardAnchor: string }} fingerprint
     */
    const consumeGrandfatheredFlow = (fingerprint) => {
      const key = JSON.stringify([
        fingerprint.file,
        fingerprint.sourceAnchor,
        fingerprint.guardAnchor,
      ])
      const limit = grandfatherLimitByKey.get(key) || 0
      const used = grandfatherUseCount.get(key) || 0
      if (used >= limit) return false
      grandfatherUseCount.set(key, used + 1)
      return true
    }

    /**
     * @param {import('estree').CallExpression} source
     * @param {'isFiniteCoercion' | 'rawNumberBoundary'} messageId
     * @param {import('estree').CallExpression | null} [finiteCall]
     * @param {import('estree').Node[]} [controllingTests]
     */
    const reportSource = (source, messageId, finiteCall = null, controllingTests = []) => {
      const fingerprint = finiteCall
        ? finiteFlowFingerprint(source, finiteCall, controllingTests)
        : null
      const key = `${source.range?.[0] ?? source.loc?.start.line}:${source.range?.[1] ?? source.loc?.end.line}:${fingerprint?.guardAnchor || messageId}`
      if (reportedSources.has(key)) return
      reportedSources.add(key)
      if (messageId === 'isFiniteCoercion' && fingerprint) {
        if (emitFiniteFlowFingerprints) {
          context.report({
            node: source,
            messageId: 'finiteFlowFingerprint',
            data: { fingerprint: JSON.stringify(fingerprint) },
          })
          return
        }
        if (consumeGrandfatheredFlow(fingerprint)) return
      }
      context.report({ node: source, messageId })
    }

    return {
      CallExpression(node) {
        if (banRawNumberCalls && isNumberCall(context, node)) {
          reportSource(node, 'rawNumberBoundary')
          return
        }
        if (!isNumberIsFiniteCall(node)) return
        // The strict source-level mode already reports every raw coercer, independent of guard shape.
        // Running the legacy/data-flow layer as well would emit a second finding for the same source.
        if (banRawNumberCalls) return
        const controllingTests = traceGuardAliases ? findControllingTests(context, node) : []
        const source = traceGuardAliases
          ? controllingTests.length > 0
            ? findRawNumberSource(
                context,
                node.arguments[0],
                node.range?.[0] ?? Number.POSITIVE_INFINITY
              )
            : null
          : node.parent &&
              (node.parent.type === 'ConditionalExpression' ||
                node.parent.type === 'IfStatement') &&
              node.parent.test === node
            ? findLegacyRawNumberSource(context, node.arguments[0])
            : null
        if (source) reportSource(source, 'isFiniteCoercion', node, controllingTests)
      },
    }
  },
}
