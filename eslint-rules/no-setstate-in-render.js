// @ts-check

/** @typedef {import('eslint').Rule} Rule */

const SETTER_PATTERN = /^set[A-Z]/

/** @type {Rule.RuleModule} */
export default {
  meta: {
    type: 'problem',
    docs: {
      description:
        'Disallow calling state setters during render (must be in event handler / effect / callback). ' +
        'Per React docs, calling setState in render causes infinite loops or wasted renders.',
    },
    schema: [],
    messages: {
      banned:
        'State setter `{{name}}` called directly in render path. ' +
        'Move into useEffect / event handler / callback. ' +
        'See https://react.dev/reference/react/useState#im-trying-to-set-state-to-a-function-but-it-gets-called-instead. ' +
        'Escape: // eslint-disable-next-line codebase-rules/no-setstate-in-render -- reason: <ticket>',
    },
  },
  create(context) {
    /** @type {Array<{ kind: string, name: string }>} */
    const scopeStack = []

    function pushFn(node) {
      const kind =
        node.type === 'ArrowFunctionExpression'
          ? 'arrow'
          : node.type === 'FunctionDeclaration'
            ? 'fn-decl'
            : 'fn-expr'
      scopeStack.push({ kind, name: node.id?.name || '' })
    }
    function popFn() {
      scopeStack.pop()
    }

    function inEventHandlerOrCallback() {
      for (let i = scopeStack.length - 1; i >= 0; i--) {
        const s = scopeStack[i]
        if (s.kind !== 'arrow' && s.kind !== 'fn-expr') continue
        return true
      }
      return false
    }

    return {
      FunctionDeclaration: pushFn,
      'FunctionDeclaration:exit': popFn,
      FunctionExpression: pushFn,
      'FunctionExpression:exit': popFn,
      ArrowFunctionExpression: pushFn,
      'ArrowFunctionExpression:exit': popFn,

      CallExpression(node) {
        if (node.callee.type !== 'Identifier') return
        const name = node.callee.name
        if (!SETTER_PATTERN.test(name)) return

        if (scopeStack.length === 0) return
        const top = scopeStack[scopeStack.length - 1]
        if (top.kind !== 'fn-decl' && top.kind !== 'fn-expr') return

        const fnName = top.name
        if (!fnName || !/^[A-Z]/.test(fnName)) return

        if (inEventHandlerOrCallback() && scopeStack.length > 1) return

        context.report({
          node,
          messageId: 'banned',
          data: { name },
        })
      },
    }
  },
}
