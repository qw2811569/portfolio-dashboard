import fs from 'node:fs'
import path from 'node:path'
import ts from 'typescript'

const ROOTS = ['src/components', 'src/pages', 'src/hooks'], violations = []

function walk(dir) {
  if (!fs.existsSync(dir)) return []
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const file = path.join(dir, entry.name)
    if (entry.isDirectory()) return walk(file)
    return /\.(jsx?|tsx?)$/.test(path.extname(entry.name)) ? [file] : []
  })
}
function literalText(node) {
  if (!node) return null
  if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) return node.text
  return ts.isJsxExpression(node) ? literalText(node.expression) : null
}
function propNameText(name) {
  return name && (ts.isIdentifier(name) || ts.isStringLiteral(name) || ts.isNumericLiteral(name))
    ? name.text
    : null
}
function hasFontWeightStyle(attr) {
  const expr = attr.initializer && ts.isJsxExpression(attr.initializer) ? attr.initializer.expression : null
  if (!expr || !ts.isObjectLiteralExpression(expr)) return false
  return expr.properties.some((prop) =>
    (ts.isPropertyAssignment(prop) || ts.isShorthandPropertyAssignment(prop)) && propNameText(prop.name) === 'fontWeight'
  )
}
function checkFile(file) {
  const text = fs.readFileSync(file, 'utf8')
  const source = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX)
  function visit(node) {
    if (ts.isJsxOpeningElement(node) || ts.isJsxSelfClosingElement(node)) {
      const attrs = node.attributes.properties.filter(ts.isJsxAttribute)
      const hasSerif = attrs.some(
        (attr) => propNameText(attr.name) === 'className' && /\bserif\b/.test(literalText(attr.initializer) ?? '')
      )
      const hasWeight = attrs.some((attr) => propNameText(attr.name) === 'style' && hasFontWeightStyle(attr))
      if (hasSerif && hasWeight) {
        const { line } = source.getLineAndCharacterOfPosition(node.getStart(source))
        violations.push(`${path.relative(process.cwd(), file)}:${line + 1}`)
      }
    }
    ts.forEachChild(node, visit)
  }
  visit(source)
}

ROOTS.flatMap((root) => walk(root)).forEach(checkFile)
if (violations.length) {
  console.error(violations.join('\n'))
  process.exit(1)
}
console.log('OK')
