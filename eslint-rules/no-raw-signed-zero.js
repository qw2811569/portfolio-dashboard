// @ts-check

/** @typedef {import('eslint').Rule} Rule */

// Root-cause gate (2026-07-05 · SWEEP-39 · follow-on to the SWEEP-38 signed-zero
// migration). Bans the hand-rolled "sign from the RAW value + rounded magnitude"
// template — the pattern that kept minting a misleading signed zero across the app:
//
//   `${x >= 0 ? '+' : ''}${x.toFixed(1)}%`        x=-0.001 → "-0.0%"  (should be "+0.0%"/"0.0%")
//   `${x >= 0 ? '+' : '−'}${Math.round(x)}`        x=-0.3   → "−0" via toLocaleString
//   `${x > 0 ? '+' : ''}${x.toLocaleString()}`     x=-0.4   → "-0"
//
// The sign is taken from the UNROUNDED value while the magnitude is rounded to
// display precision, so a value that rounds to zero still carries a sign. JS
// `-0 >= 0` is true and `(-0.001).toFixed(1) === '-0.0'`, so both the `+0` and the
// `-0` variants leak.
//
// Canonical fix (already in the repo · src/lib/numericUtils.js):
//   const r = roundForSignedDisplay(x, digits) ?? 0   // rounds THEN collapses -0 → +0
//   `${r >= 0 ? '+' : ''}${r.toFixed(digits)}%`         // sign + magnitude both from r
// or take the magnitude from `Math.abs(r)`. The shared display formatters
// (dailyReportHelpers.formatSignedPct / holdingsGlanceMetrics.formatSignedPct)
// already do this — prefer them over a new hand-rolled formatter.
//
// This rule ONLY fires when a rounding formatter is present on the same raw value —
// a bare `${x}` (no toFixed/round/toLocaleString) prints the real value and is NOT a
// signed-zero bug, so it is intentionally left alone.
//
// Coverage (R2, after Codex/Qwen review): catches the sign ternary as a template
// expression `${x >= 0 ? '+' : ''}${x.toFixed()}` AND the precomputed form where the
// rounding is one declarator away (`const r = x.toFixed(1); ${x>=0?'+':''}${r}` — the
// SeasonalityHeatmap shape). The safe allow-list follows a plain alias one hop, unwraps
// `?? 0` / `(safe)/N` scaling, and is conservative on reassigned `let` (a rebindable
// var is not trusted). Same-value matching is whitespace-normalized.
//
// Known limitations (intentional — kept out to avoid taint-analysis complexity /
// false positives; each is rare and escape-hatchable): (a) the ternary-returns-two-
// whole-templates variant `x>=0 ? `+${x.toFixed()}%` : `${x.toFixed()}%`` (one repo
// instance, knowledgeBase, fixed in SWEEP-38c); (b) sign and magnitude spelled with
// DIFFERENT identifiers for the same value (`const d = a-b`, sign on `(a-b)`, magnitude
// on `d`); (c) sign taken from a DIFFERENT-precision rounding than the magnitude
// (`${Math.round(x) >= 0 ? '+' : ''}${x.toFixed(1)}`) — the sign source is treated as
// safe even though the magnitude rounds x at another precision. Prefer the canonical
// roundForSignedDisplay helper (single rounded value for both); the gate covers the
// dominant shapes.
//
// Escape hatch (must carry a reason, per docs/decisions/2026-05-03-code-rules-governance.md):
//   // eslint-disable-next-line codebase-rules/no-raw-signed-zero -- ticket=... reason=...
//   // eslint-disable-next-line codebase-rules/no-raw-signed-zero -- grandfathered/2026-07-05 (pending migration)

const SIGN_LITERALS = new Set(['+', '-', '−'])

/**
 * @param {import('estree').Node} node
 * @returns {boolean} the literal 0 (incl -0)
 */
const isZeroLiteral = (node) => {
  if (node.type === 'Literal') return node.value === 0
  if (node.type === 'UnaryExpression' && node.operator === '-') {
    return node.argument.type === 'Literal' && node.argument.value === 0
  }
  return false
}

/**
 * A conditional `X <cmp> 0 ? A : B` where at least
 * one is a real sign. Returns the value node `X` (the non-zero side), or null.
 * @param {import('estree').Node} node
 * @returns {import('estree').Node | null}
 */
const signTernaryValue = (node) => {
  if (node.type !== 'ConditionalExpression') return null
  const { test, consequent, alternate } = node
  // At least one branch must be a direct sign literal ('+'/'-'/'−'). The other
  // branch may be '' (2-way) or a nested sign-conditional (3-way
  // `x > 0 ? '+' : x < 0 ? '−' : ''`) — we only need to anchor on the sign char.
  const branchIsSign = (n) =>
    n.type === 'Literal' && typeof n.value === 'string' && SIGN_LITERALS.has(n.value)
  if (!branchIsSign(consequent) && !branchIsSign(alternate)) return null
  if (test.type !== 'BinaryExpression') return null
  if (!['>=', '>', '<', '<='].includes(test.operator)) return null
  if (isZeroLiteral(test.right)) return test.left
  if (isZeroLiteral(test.left)) return test.right
  return null
}

/**
 * A `Math.abs(...)` / `Math.round(...)` / `roundForSignedDisplay(...)` /
 * `Number(x.toFixed(...))` call — the value is already sign-safe (rounded or
 * absolute), so taking a sign from it is fine.
 * @param {import('estree').Node} node
 */
const isSafeCall = (node) => {
  if (!node || node.type !== 'CallExpression') return false
  const c = node.callee
  if (c.type === 'Identifier') {
    if (c.name === 'roundForSignedDisplay') return true
    // Number(x.toFixed(n)) — a common round-first idiom in the SAFE sites.
    if (c.name === 'Number') {
      const a = node.arguments[0]
      return (
        !!a &&
        a.type === 'CallExpression' &&
        a.callee.type === 'MemberExpression' &&
        !a.callee.computed &&
        a.callee.property.type === 'Identifier' &&
        a.callee.property.name === 'toFixed'
      )
    }
    return false
  }
  if (
    c.type === 'MemberExpression' &&
    !c.computed &&
    c.object.type === 'Identifier' &&
    c.object.name === 'Math' &&
    c.property.type === 'Identifier'
  ) {
    return c.property.name === 'abs' || c.property.name === 'round'
  }
  return false
}

/** unwrap `expr ?? 0` / `expr || 0` → expr (the migrated sites use `... ?? 0`) */
const unwrapNullish = (node) => {
  if (
    node &&
    node.type === 'LogicalExpression' &&
    (node.operator === '??' || node.operator === '||')
  ) {
    return node.left
  }
  return node
}

/**
 * Is an initialiser expression sign-safe? Handles the round-first idioms the
 * migrated sites use:
 *   roundForSignedDisplay(x, d)            → safe call
 *   roundForSignedDisplay(x, d) ?? 0       → nullish-wrapped safe call
 *   x == null ? null : (round(x) ?? 0)     → conditional null-guard (BOTH branches safe)
 *   Number(x.toFixed(n)) · Math.abs(x)     → safe call
 * A `null`/numeric literal branch is inert (the "no value" path). A raw identifier
 * or arithmetic branch is NOT safe.
 * @param {import('estree').Node | null | undefined} node
 * @returns {boolean}
 */
const initIsSafe = (node) => {
  if (!node) return false
  const n = unwrapNullish(node)
  if (n.type === 'Literal') return true // null / number / string constant — inert
  if (n.type === 'Identifier' && n.name === 'undefined') return true
  if (isSafeCall(n)) return true
  if (n.type === 'ConditionalExpression') {
    return initIsSafe(n.consequent) && initIsSafe(n.alternate)
  }
  // Scaling / arithmetic of already-safe operands stays sign-safe, e.g.
  // `(roundForSignedDisplay(x) ?? 0) / 100` (Qwen R1). Safe only when BOTH sides
  // are safe (a raw operand could flip the sign).
  if (n.type === 'BinaryExpression' && ['+', '-', '*', '/'].includes(n.operator)) {
    return initIsSafe(n.left) && initIsSafe(n.right)
  }
  return false
}

/** resolve the nearest `Variable` for an identifier node, walking up scopes */
const resolveVariable = (context, idNode) => {
  let scope
  try {
    scope = context.sourceCode.getScope(idNode)
  } catch {
    return null
  }
  for (let s = scope; s; s = s.upper) {
    const v = s.variables.find((vv) => vv.name === idNode.name)
    if (v) return v
  }
  return null
}

/**
 * Is `value` a sign-safe source? Direct safe call, OR an Identifier whose nearest
 * binding is initialised from a safe (round-first) expression. Conservative on
 * reassignment (a reassigned `let` is NOT trusted — Codex R1 soundness) and follows
 * a plain alias one hop (`const a = r` where r is round-first). No cross-file taint.
 * @param {Rule.RuleContext} context
 * @param {import('estree').Node} value
 * @param {number} [depth]
 */
const isSafeSource = (context, value, depth = 0) => {
  if (depth > 3) return false
  if (isSafeCall(unwrapNullish(value))) return true
  if (value.type !== 'Identifier') return false
  const variable = resolveVariable(context, value)
  if (!variable) return false
  // Reassignment guard: a binding written more than once (init + at least one
  // reassignment) can hold a raw value at the use site, so we cannot prove it safe.
  const writeCount = variable.references.filter(
    (r) => typeof r.isWrite === 'function' && r.isWrite()
  ).length
  if (writeCount > 1) return false
  return variable.defs.some((def) => {
    const init = def.node && def.node.type === 'VariableDeclarator' ? def.node.init : null
    if (initIsSafe(init)) return true
    // alias one hop: `const a = r` where r is itself a safe source
    const u = init ? unwrapNullish(init) : null
    if (u && u.type === 'Identifier') return isSafeSource(context, u, depth + 1)
    return false
  })
}

/**
 * Whitespace-normalized source text of a node, for "same value" matching between
 * sign and magnitude. Normalizing collapses `(a - b)` vs `(a-b)` drift so the
 * match is not brittle to formatting (Codex R1).
 */
const keyOf = (context, node) => {
  try {
    return context.sourceCode.getText(node).replace(/\s+/g, '')
  } catch {
    return null
  }
}

/**
 * Does `node` round the magnitude of value `valueKey`?
 *   valueKey.toFixed(...) · valueKey.toLocaleString(...) · Math.round(valueKey)
 * @returns {boolean}
 */
const roundsValue = (context, node, valueKey) => {
  if (!node || node.type !== 'CallExpression') return false
  const c = node.callee
  // Math.round(valueKey)
  if (
    c.type === 'MemberExpression' &&
    !c.computed &&
    c.object.type === 'Identifier' &&
    c.object.name === 'Math' &&
    c.property.type === 'Identifier' &&
    c.property.name === 'round'
  ) {
    const arg = node.arguments[0]
    return !!arg && keyOf(context, arg) === valueKey
  }
  // valueKey.toFixed(...) / valueKey.toLocaleString(...)
  if (c.type === 'MemberExpression' && !c.computed && c.property.type === 'Identifier') {
    if (c.property.name === 'toFixed' || c.property.name === 'toLocaleString') {
      return keyOf(context, c.object) === valueKey
    }
  }
  return false
}

/** recursively collect nodes of a given `type` under a node (bounded depth) */
const collectByType = (node, type, out, depth = 0) => {
  if (!node || typeof node !== 'object' || depth > 8) return
  if (node.type === type) out.push(node)
  for (const k of Object.keys(node)) {
    if (k === 'parent') continue
    const v = /** @type {any} */ (node)[k]
    if (Array.isArray(v)) v.forEach((n) => n && n.type && collectByType(n, type, out, depth + 1))
    else if (v && v.type) collectByType(v, type, out, depth + 1)
  }
}

/**
 * Does `other` (another template expression) round the magnitude of `valueKey`?
 * Catches both the inline call (`${x.toFixed(1)}`) AND the precomputed form
 * (`const rounded = x.toFixed(1); ${rounded}`) — the latter is the SeasonalityHeatmap
 * shape Codex R1 flagged, where the rounding call is one declarator away.
 */
const magnitudeRoundsValue = (context, other, valueKey) => {
  const calls = []
  collectByType(other, 'CallExpression', calls)
  if (calls.some((cll) => roundsValue(context, cll, valueKey))) return true
  // precomputed: an identifier in `other` bound to a rounding call on the value
  const ids = []
  collectByType(other, 'Identifier', ids)
  for (const id of ids) {
    const variable = resolveVariable(context, id)
    if (!variable) continue
    const bound = variable.defs.some((def) => {
      const init = def.node && def.node.type === 'VariableDeclarator' ? def.node.init : null
      if (!init) return false
      const initCalls = []
      collectByType(init, 'CallExpression', initCalls)
      return initCalls.some((cll) => roundsValue(context, cll, valueKey))
    })
    if (bound) return true
  }
  return false
}

/** @type {Rule.RuleModule} */
export default {
  meta: {
    type: 'problem',
    docs: {
      description:
        'Ban hand-rolled signed formatters that take the +/- sign from the RAW value while rounding the magnitude (`${x>=0?"+":""}${x.toFixed()}`) — a value that rounds to zero then keeps a misleading sign. Route through roundForSignedDisplay (src/lib/numericUtils.js) or Math.abs of the rounded value.',
    },
    schema: [],
    messages: {
      rawSignedZero:
        'Signed-zero: the +/- sign is taken from the RAW value `{{ value }}` but the magnitude is rounded, ' +
        'so a value that rounds to zero renders a misleading signed zero (e.g. -0.001 → "-0.0", -0.3 → "-0").\n' +
        'Round FIRST: const r = roundForSignedDisplay({{ value }}, digits) ?? 0; then take the sign AND magnitude from r ' +
        '(or Math.abs(r)). See src/lib/numericUtils.js / dailyReportHelpers.formatSignedPct.\n' +
        'Escape: // eslint-disable-next-line codebase-rules/no-raw-signed-zero -- ticket=... reason=...',
    },
  },
  create(context) {
    return {
      TemplateLiteral(node) {
        // 1. find a sign-prefix ternary whose value is a RAW (non-abs/round) source
        for (const expr of node.expressions) {
          const value = signTernaryValue(expr)
          if (!value) continue
          if (isSafeSource(context, value)) continue // abs/round call, or var bound to one
          const valueKey = keyOf(context, value)
          if (!valueKey) continue
          // 2. require a rounding formatter on the SAME value elsewhere in the template
          //    (inline call OR a precomputed identifier bound to one)
          let rounded = false
          for (const other of node.expressions) {
            if (other === expr) continue
            if (magnitudeRoundsValue(context, other, valueKey)) {
              rounded = true
              break
            }
          }
          if (rounded) {
            context.report({ node: expr, messageId: 'rawSignedZero', data: { value: valueKey } })
          }
        }
      },
    }
  },
}
