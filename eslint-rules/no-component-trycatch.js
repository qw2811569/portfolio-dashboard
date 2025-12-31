// @ts-check

/** @typedef {import('eslint').Rule} Rule */

/** @type {Rule.RuleModule} */
export default {
  meta: {
    type: 'problem',
    docs: {
      description:
        'Disallow try/catch in src/components/ src/pages/ and src/hooks/ (except hooks/api/). ' +
        'Per docs/decisions/2026-05-03-error-handling.md, prefer ErrorBoundary + typed throw. ' +
        'Allowed scopes: src/lib/**, src/hooks/api/**, tests/**.',
    },
    schema: [],
    messages: {
      banned:
        'try/catch is not allowed in this scope (component / page / non-api hook).\n' +
        'Per docs/decisions/2026-05-03-error-handling.md:\n' +
        '  - Throw a typed error from src/lib/errorTypes.js\n' +
        '  - Let ErrorBoundary catch it (boundary mounted at page wrapper)\n' +
        'Escape: // eslint-disable-next-line codebase-rules/no-component-trycatch -- reason: <ticket>',
    },
  },
  create(context) {
    const filename = context.filename || context.getFilename?.() || ''

    const isInBannedScope =
      /\/src\/components\//.test(filename) ||
      /\/src\/pages\//.test(filename) ||
      (/\/src\/hooks\//.test(filename) && !/\/src\/hooks\/api\//.test(filename))

    if (!isInBannedScope) return {}

    const isTestFile = /\.test\.(js|jsx|ts|tsx)$/.test(filename)
    if (isTestFile) return {}

    return {
      TryStatement(node) {
        if (!node.handler) return
        context.report({
          node,
          messageId: 'banned',
        })
      },
    }
  },
}
