// @ts-check

/** @typedef {import('eslint').Rule} Rule */

// Root-cause gate (2026-06-21 · docs/decisions/2026-06-21-deep-root-cause-fix.md · ROOT A).
//
// Bans the `Number(x) || 0` / `parseFloat(x) || 0` / `parseInt(x) || 0` /
// `Number(x) ?? 0` family — the single anti-pattern that, across 6 deep-scan
// rounds, kept minting fake zeros from missing data:
//   - market.js getCurrentPrice → 0 (portfolio tanks to $0 when a quote is missing)
//   - normalizeMarketPriceCache change → 0 (suspended stock shows "flat / 0%")
//   - finmind-cross-source toNumber → 0 (missing margin → fabricated −100%)
//   - target-write hooks Number(null) → 0 (stores a $0 target)
// Because Number(null)===0 and Number(undefined)===NaN, `Number(x) || 0` turns
// BOTH "real zero" and "no data" into the same 0 — the app then lies to the user
// (or the AI prompt) with a confident fake number.
//
// Financial-field `?? 0` / `|| 0` / ternary / converter fallbacks are enforced by
// the companion rule `codebase-rules/no-missing-financial-zero` (kept under a
// separate rule name so the 182 legacy `eslint-disable-next-line codebase-rules/no-missing-as-zero`
// comments can never silently suppress newly written `?? 0` fallbacks).
//
// Canonical replacement (already in the repo):
//   - src/lib/numericUtils.js → toNullableNumber(value): number | null
// Keep `null` flowing; decide the display fallback ('—' / skip / honest-empty) at
// the UI/prompt boundary, NOT by silently coercing to 0 in the data layer.
//
// Escape hatch (must carry a reason, per docs/decisions/2026-05-03-code-rules-governance.md):
//   // eslint-disable-next-line codebase-rules/no-missing-as-zero -- ticket=... reason=...
//   // eslint-disable-next-line codebase-rules/no-missing-as-zero -- grandfathered/2026-06-21 (pending migration)

const COERCERS = new Set(['Number', 'parseFloat', 'parseInt'])

/**
 * @param {import('estree').Node | null | undefined} node
 * @returns {boolean} true if node is a call to Number()/parseFloat()/parseInt(),
 *   including the `Number.parseFloat()` / `Number.parseInt()` member forms.
 */
export const isNumericCoercionCall = (node) => {
  const unwrapped = node?.type === 'ChainExpression' ? node.expression : node
  if (!unwrapped || unwrapped.type !== 'CallExpression') return false
  const callee = unwrapped.callee
  if (callee.type === 'Identifier') return COERCERS.has(callee.name)
  // Number.parseFloat(x) / Number.parseInt(x)
  if (
    callee.type === 'MemberExpression' &&
    !callee.computed &&
    callee.object.type === 'Identifier' &&
    callee.object.name === 'Number' &&
    callee.property.type === 'Identifier'
  ) {
    return callee.property.name === 'parseFloat' || callee.property.name === 'parseInt'
  }
  return false
}

/**
 * The operand that actually feeds into `... <op> 0`. For a left-associative `||`
 * chain like `a || Number(x) || 0` (AST `(a || Number(x)) || 0`), the coercer is
 * the right child of the left LogicalExpression — unwrap it so the chain is caught.
 * @param {import('estree').Node} left
 */
const feedingOperand = (left) => {
  if (left.type === 'LogicalExpression' && left.operator === '||') return left.right
  return left
}

/**
 * @param {import('estree').Node | null | undefined} node
 * @returns {boolean} true if node is the literal 0 (incl 0.0 / -0)
 */
export const isZeroLiteral = (node) => {
  if (!node) return false
  if (node.type === 'Literal') return node.value === 0
  // -0 parses as UnaryExpression(-, Literal 0)
  if (node.type === 'UnaryExpression' && node.operator === '-') {
    return node.argument.type === 'Literal' && node.argument.value === 0
  }
  return false
}

/** @type {Rule.RuleModule} */
export default {
  meta: {
    type: 'problem',
    docs: {
      description:
        'Ban Number(x)||0 / parseFloat(x)||0 / parseInt(x)||0 / Number(x)??0 — they collapse "missing" into a fake 0. Use toNullableNumber and keep null flowing to the UI/prompt boundary.',
    },
    schema: [],
    messages: {
      missingAsZero:
        'Missing-as-zero coercion `{{ coercer }}(...) {{ op }} 0`. ' +
        'Number(null)===0 so this turns "no data" into a real 0 and the app/AI lies with a fake number.\n' +
        'Use toNullableNumber (src/lib/numericUtils.js) and keep null flowing; ' +
        "pick the display fallback ('—' / skip) at the UI/prompt boundary.\n" +
        'Escape: // eslint-disable-next-line codebase-rules/no-missing-as-zero -- ticket=... reason=...',
    },
  },
  create(context) {
    const reportCoercer = (node, op) => {
      context.report({ node, messageId: 'missingAsZero', data: { coercer: 'Number', op } })
    }
    return {
      // `Number(x) || 0`, `Number(x) ?? 0`, and the nested chain `a || Number(x) || 0`.
      LogicalExpression(node) {
        if (node.operator !== '||' && node.operator !== '??') return
        if (!isZeroLiteral(node.right)) return
        if (isNumericCoercionCall(feedingOperand(node.left))) {
          reportCoercer(node, node.operator)
        }
      },
      // 0-default INSIDE the coercer: `Number(x ?? 0)`, `Number(x || 0)`,
      // `parseFloat(x || 0)` — null arg collapses to a real 0 before coercion.
      CallExpression(node) {
        if (!isNumericCoercionCall(node)) return
        const arg = node.arguments[0]
        if (
          arg &&
          arg.type === 'LogicalExpression' &&
          (arg.operator === '||' || arg.operator === '??') &&
          isZeroLiteral(arg.right)
        ) {
          reportCoercer(node, `(${arg.operator} inside)`)
        }
      },
    }
  },
}
