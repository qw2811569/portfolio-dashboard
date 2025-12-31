const SPREAD_MESSAGE =
  'Spread in style prop bypasses no-style-typography enforcement; consider explicit listing or extracting to className.'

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
    if (property.type !== 'SpreadElement') return
    context.report({
      node: property,
      message: SPREAD_MESSAGE,
    })
  })
}

export default {
  meta: {
    type: 'problem',
    docs: {
      description:
        'Warn when style object contains spread properties that can bypass typography lint.',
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
