// @ts-check

/** @typedef {import('eslint').Rule} Rule */

// Root-cause gate (2026-06-27 · optional-chained stringify renders "undefined" · marathon canary).
//
// `value?.toLocaleString()` (or `?.toFixed()` / `?.toString()`) short-circuits to `undefined` when
// `value` is null/undefined — and the optional chain is itself the author admitting the value can be
// nullish. Drop that `undefined` straight into a template literal or a `h()`/JSX child and React renders
// the literal text "undefined" (e.g. `${t.price?.toLocaleString()}元` → "undefined元"). Found in
// production via a canary hunt: TradePanel screenshot-parsed trades (price/target missing from OCR) and
// DailyReportSections catalyst price.
//
// The fix is a real fallback: `value != null ? `${value.toLocaleString()}元` : '—'`, or the already-used
// `value?.toLocaleString() ?? ''` / `|| ''`. This rule only fires in a string-render context (template
// expression, h()/createElement child arg, or a JSX child expression) and only when the call is NOT the
// left side of a `||` / `??` fallback — a guarded `x?.toLocaleString() ?? ''` is intentionally allowed.

const STRINGIFY_METHODS = new Set(['toLocaleString', 'toFixed', 'toString'])

/** `value?.toLocaleString(...)` — optional chain directly on a stringify method. */
function isOptionalStringify(node) {
  return (
    node.type === 'CallExpression' &&
    node.callee.type === 'MemberExpression' &&
    node.callee.optional === true &&
    node.callee.property.type === 'Identifier' &&
    STRINGIFY_METHODS.has(node.callee.property.name)
  )
}

/** Left operand of a `|| fallback` / `?? fallback` — the safe, intentional form. */
function isGuarded(node) {
  const p = node.parent
  return (
    !!p &&
    p.type === 'LogicalExpression' &&
    (p.operator === '||' || p.operator === '??') &&
    p.left === node
  )
}

/** Is the result string-rendered (template expr / h() child / JSX child)? */
function inRenderContext(node) {
  const p = node.parent
  if (!p) return false
  if (p.type === 'TemplateLiteral' && p.expressions.includes(node)) return true
  if (p.type === 'CallExpression') {
    const c = p.callee
    const isCreateElement =
      (c.type === 'Identifier' && (c.name === 'h' || c.name === 'createElement')) ||
      (c.type === 'MemberExpression' &&
        c.property &&
        c.property.type === 'Identifier' &&
        c.property.name === 'createElement')
    // args[0]=tag, args[1]=props, args[2+]=children
    if (isCreateElement && p.arguments.indexOf(node) >= 2) return true
  }
  if (
    p.type === 'JSXExpressionContainer' &&
    p.parent &&
    (p.parent.type === 'JSXElement' || p.parent.type === 'JSXFragment')
  ) {
    return true
  }
  return false
}

/** @type {Rule} */
const rule = {
  meta: {
    type: 'problem',
    docs: {
      description:
        'Disallow an unguarded optional-chained stringify (x?.toLocaleString/toFixed/toString) in a ' +
        'string-render context — it renders the literal text "undefined" when the value is nullish.',
    },
    schema: [],
    messages: {
      rendersUndefined:
        'Optional-chained `?.{toLocaleString,toFixed,toString}()` in a string/JSX render context renders ' +
        'the literal text "undefined" when the value is null/undefined (e.g. `${x?.toLocaleString()}元` ' +
        '→ "undefined元"). Add a fallback: `x != null ? `${x.toLocaleString()}元` : "—"`, or ' +
        '`x?.toLocaleString() ?? ""`.\n' +
        'Escape: // eslint-disable-next-line codebase-rules/no-unguarded-optional-stringify -- ticket=... reason=...',
    },
  },
  create(context) {
    return {
      CallExpression(node) {
        if (!isOptionalStringify(node)) return
        // `a?.b()` parses as ChainExpression(CallExpression(...)); the render container / `||`/`??`
        // guard sits on the ChainExpression, not the inner call — so check from the outer node.
        const outer =
          node.parent && node.parent.type === 'ChainExpression' ? node.parent : node
        if (!isGuarded(outer) && inRenderContext(outer)) {
          context.report({ node, messageId: 'rendersUndefined' })
        }
      },
    }
  },
}

export default rule
