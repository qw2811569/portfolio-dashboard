const BANNED_KEYS = new Set([
  'fontSize',
  'fontWeight',
  'lineHeight',
  'letterSpacing',
  'borderRadius',
  'boxShadow',
])

const buildMessage = (key) =>
  `Inline style.${key} is banned in src/components/. Use a class instead 
  (display-headline / display-section / display-soft / .num / etc.). 
  See docs/conventions.md (TBD Phase A.5).
  ESLint disable: // eslint-disable-next-line no-style-typography -- legacy/<reason>`

const getPropertyKeyName = (keyNode) => {
  if (!keyNode) return null
  if (keyNode.type === 'Identifier') return keyNode.name
  if (keyNode.type === 'Literal' && typeof keyNode.value === 'string') return keyNode.value
  if (
    keyNode.type === 'TemplateLiteral' &&
    keyNode.expressions.length === 0 &&
    keyNode.quasis.length === 1
  ) {
    return keyNode.quasis[0].value.cooked
  }
  return null
}

const isStyleKey = (keyNode) => getPropertyKeyName(keyNode) === 'style'

const inspectStyleObject = (objectNode, context) => {
  if (!objectNode || objectNode.type !== 'ObjectExpression') return
  objectNode.properties.forEach((property) => {
    if (property.type !== 'Property') return
    const key = getPropertyKeyName(property.key)
    if (!key || !BANNED_KEYS.has(key)) return
    context.report({
      node: property.key,
      message: buildMessage(key),
    })
  })
}

export default {
  meta: {
    type: 'problem',
    docs: {
      description: 'Disallow typography inline style keys inside style props.',
    },
    schema: [],
  },
  create(context) {
    return {
      JSXAttribute(node) {
        if (node.name?.name !== 'style') return
        const value = node.value
        if (!value || value.type !== 'JSXExpressionContainer') return
        inspectStyleObject(value.expression, context)
      },
      Property(node) {
        if (!isStyleKey(node.key)) return
        inspectStyleObject(node.value, context)
      },
    }
  },
}
