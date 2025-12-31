// @ts-check

/** @typedef {import('eslint').Rule} Rule */

/**
 * @param {import('estree').ImportDeclaration} node
 * @param {string} source
 */
const hasReactNamedImport = (node, source, importedNames) => {
  if (!node.source || node.source.value !== source) return false

  return node.specifiers.some(
    (specifier) =>
      specifier.type === 'ImportSpecifier' && importedNames.includes(specifier.imported?.name)
  )
}

/**
 * @param {string | undefined} sourceValue
 * @param {string[]} prefixes
 */
const matchesSourcePrefix = (sourceValue, prefixes) => {
  if (typeof sourceValue !== 'string') return false
  return prefixes.some((prefix) => sourceValue.startsWith(prefix))
}

/** @type {Rule.RuleModule} */
export default {
  meta: {
    type: 'problem',
    docs: {
      description:
        'Prevent mixing useState/useReducer with useContext and store imports in one file.',
    },
    schema: [],
  },
  create(context) {
    return {
      Program(node) {
        /** @type {import('estree').ImportDeclaration[]} */
        const imports = node.body.filter((statement) => statement.type === 'ImportDeclaration')

        if (!imports.length) return

        const hasUseState = imports.some((statement) =>
          hasReactNamedImport(statement, 'react', ['useState', 'useReducer'])
        )

        const hasUseContext = imports.some((statement) => {
          if (
            hasReactNamedImport(statement, 'react', ['useContext']) ||
            matchesSourcePrefix(statement.source?.value, ['./contexts/', '../../contexts/'])
          ) {
            return true
          }
          return false
        })

        const hasStore = imports.some((statement) =>
          matchesSourcePrefix(statement.source?.value, ['./stores/', '../../stores/'])
        )

        if (hasUseState && hasUseContext && hasStore) {
          context.report({
            node: imports[0],
            message:
              'File mixes 3 state sources (useState + useContext + store import).\n' +
              'Per docs/decisions/2026-05-03-state-ownership.md, choose ONE owner.\n' +
              'Escape: /* eslint-disable codebase-rules/no-mixed-state-sources -- reason ... */',
          })
        }
      },
    }
  },
}
