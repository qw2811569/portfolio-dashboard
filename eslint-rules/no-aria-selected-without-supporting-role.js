// @ts-check

/** @typedef {import('eslint').Rule} Rule */

// Root-cause gate (2026-06-27 · aria-selected on a role that does not support it · marathon canary).
//
// `aria-selected` is only valid on the ARIA roles that define a selection state: gridcell, option,
// row, tab, columnheader, rowheader, treeitem. Put it on a bare `<button>` (implicit role=button) and
// the attribute is silently ignored by assistive tech — the screen reader never announces which item
// is selected. The repo has no jsx-a11y plugin, so this slipped in twice on plain buttons:
//   - src/components/log/LogPanel.jsx (filter buttons inside a role="tablist", but missing role="tab")
//   - src/components/common/CmdKPalette.jsx (command-palette items, a bare button)
// Both rendered an invalid, dead `aria-selected`. Fixes: add the missing role="tab" where a tablist
// already exists, or switch to a prop the element's role does support (aria-current on a button).
//
// The rule flags `aria-selected` only when the role is provably wrong — absent, or a static string not
// in the supporting set. A dynamic `role={expr}` is left alone (cannot be checked statically). It
// covers both JSX (`<button aria-selected>`) and the createElement form this repo also uses
// (`h('button', { 'aria-selected': ... })`).

const SUPPORTING_ROLES = new Set([
  'gridcell',
  'option',
  'row',
  'tab',
  'columnheader',
  'rowheader',
  'treeitem',
])

/** Static string value of a JSX attribute value or an object-property value, else null (dynamic). */
function staticString(value) {
  if (!value) return null
  // JSX: role="tab" -> Literal; role={'tab'} -> JSXExpressionContainer > Literal
  if (value.type === 'Literal') return typeof value.value === 'string' ? value.value : null
  if (value.type === 'JSXExpressionContainer') return staticString(value.expression)
  return null
}

/** Property key name, for both `role:` (Identifier) and `'aria-selected':` (Literal) keys. */
function propKeyName(key) {
  if (!key) return null
  if (key.type === 'Identifier') return key.name
  if (key.type === 'Literal') return typeof key.value === 'string' ? key.value : null
  return null
}

/** @type {Rule['create']} */
function create(context) {
  /** Given the role value (string|null=absent-but-present-element vs undefined=no-role), should we flag? */
  function roleIsUnsupported(roleNode, rolePresent) {
    if (!rolePresent) return true // no role at all -> implicit role (button etc.) -> unsupported
    const roleVal = staticString(roleNode)
    if (roleVal == null) return false // dynamic role -> cannot prove wrong -> skip
    return !SUPPORTING_ROLES.has(roleVal)
  }

  return {
    // JSX form: <button aria-selected={...} ...>
    JSXOpeningElement(node) {
      const attrs = node.attributes.filter((a) => a.type === 'JSXAttribute')
      const ariaSelected = attrs.find((a) => a.name && a.name.name === 'aria-selected')
      if (!ariaSelected) return
      const roleAttr = attrs.find((a) => a.name && a.name.name === 'role')
      if (roleIsUnsupported(roleAttr && roleAttr.value, Boolean(roleAttr))) {
        context.report({ node: ariaSelected, messageId: 'unsupportedRole' })
      }
    },

    // createElement form: h('tag', { 'aria-selected': ..., role: ... }, ...)
    CallExpression(node) {
      const callee = node.callee
      const isCreateElement =
        (callee.type === 'Identifier' &&
          (callee.name === 'h' || callee.name === 'createElement')) ||
        (callee.type === 'MemberExpression' &&
          callee.property &&
          callee.property.type === 'Identifier' &&
          callee.property.name === 'createElement')
      if (!isCreateElement) return
      for (const arg of node.arguments) {
        if (!arg || arg.type !== 'ObjectExpression') continue
        const props = arg.properties.filter((p) => p.type === 'Property')
        const ariaSelected = props.find((p) => propKeyName(p.key) === 'aria-selected')
        if (!ariaSelected) continue
        const roleProp = props.find((p) => propKeyName(p.key) === 'role')
        if (roleIsUnsupported(roleProp && roleProp.value, Boolean(roleProp))) {
          context.report({ node: ariaSelected, messageId: 'unsupportedRole' })
        }
      }
    },
  }
}

/** @type {Rule} */
const rule = {
  meta: {
    type: 'problem',
    docs: {
      description:
        'Disallow aria-selected on an element whose role does not support it (invalid ARIA, ignored by AT).',
    },
    schema: [],
    messages: {
      unsupportedRole:
        'aria-selected is only valid on roles gridcell/option/row/tab/columnheader/rowheader/treeitem. ' +
        'On a bare <button> (or any element without one of those roles) it is silently ignored by ' +
        'screen readers. Add the right role (e.g. role="tab" inside a tablist) or use a prop the ' +
        'element supports (aria-current / aria-pressed on a button).\n' +
        'Escape: // eslint-disable-next-line codebase-rules/no-aria-selected-without-supporting-role -- ticket=... reason=...',
    },
  },
  create,
}

export default rule
