// @ts-check
import path from 'node:path'
/** @typedef {import('eslint').Rule} Rule */

const propertyIs = (node, name) =>
  node?.type === 'MemberExpression' &&
  (node.computed
    ? node.property.type === 'Literal' && node.property.value === name
    : node.property.type === 'Identifier' && node.property.name === name)

const isDev = (node) =>
  propertyIs(node, 'DEV') &&
  propertyIs(node.object, 'env') &&
  node.object.object.type === 'MetaProperty' &&
  node.object.object.meta.name === 'import' &&
  node.object.object.property.name === 'meta'

// Only positive guards in the same execution frame count. An enclosing DEV
// block does not make an exported callback dev-only when it runs later.
function devGuarded(node) {
  for (let child = node, parent = node.parent; parent; child = parent, parent = parent.parent) {
    if (/Function/.test(parent.type)) return false
    if (parent.type === 'IfStatement' && child === parent.consequent && isDev(parent.test))
      return true
    if (
      parent.type === 'ConditionalExpression' &&
      child === parent.consequent &&
      isDev(parent.test)
    )
      return true
    if (
      parent.type === 'LogicalExpression' &&
      parent.operator === '&&' &&
      child === parent.right &&
      isDev(parent.left)
    )
      return true
  }
  return false
}

/** @type {Rule.RuleModule} */
export default {
  meta: {
    type: 'problem',
    docs: {
      description: 'Client errors use captureClientDiagnostic at the terminating boundary (#1278)',
    },
    schema: [],
    messages: {
      diagnostic:
        'Use captureClientDiagnostic at the outer error boundary; do not log the same failure twice.',
    },
  },
  create(context) {
    if (
      path.relative(context.cwd, context.filename).replaceAll('\\', '/') ===
      'src/lib/runtimeLogger.js'
    )
      return {}
    const source = context.sourceCode
    const globalName = (node, name) => {
      if (node?.type !== 'Identifier' || node.name !== name) return false
      for (let scope = source.getScope(node); scope; scope = scope.upper) {
        const variable = scope.set.get(name)
        if (variable) return variable.defs.length === 0
      }
      return true
    }
    const isConsole = (node) =>
      globalName(node, 'console') ||
      (propertyIs(node, 'console') &&
        (globalName(node.object, 'globalThis') || globalName(node.object, 'window')))
    const report = (node) => {
      if (!devGuarded(node)) context.report({ node, messageId: 'diagnostic' })
    }
    return {
      MemberExpression(node) {
        if (propertyIs(node, 'error') && isConsole(node.object)) report(node)
      },
      VariableDeclarator(node) {
        if (node.id.type !== 'ObjectPattern' || !isConsole(node.init)) return
        for (const property of node.id.properties) {
          if (property.type !== 'Property') continue
          const key = property.key
          if (
            (!property.computed && key.type === 'Identifier' && key.name === 'error') ||
            (key.type === 'Literal' && key.value === 'error')
          )
            report(property)
        }
      },
    }
  },
}
