// @ts-check
// Independent receipt oracle: no imports from the ratchet's graph/parser/state.
import { createHash } from 'node:crypto'
import { readFileSync, existsSync } from 'node:fs'
import path from 'node:path'
import * as espree from 'espree'

export const oracleHash = (value) =>
  createHash('sha256')
    .update(typeof value === 'string' ? value : JSON.stringify(value, null, 2) + '\n')
    .digest('hex')
const supported = (file) => /\.(?:js|jsx|mjs|cjs)$/.test(file)

export function oracleGraph(root, seeds) {
  const files = new Set(seeds)
  const edges = new Map()
  const resolve = (from, specifier) => {
    if (!specifier.startsWith('.') && !specifier.startsWith('@/')) return null
    const base = path.posix.normalize(
      specifier.startsWith('@/')
        ? 'src/' + specifier.slice(2)
        : path.posix.join(path.posix.dirname(from), specifier)
    )
    if (
      /\.(css|scss|sass|svg|png|jpe?g|gif|webp|woff2?|ttf|json|md|txt|html)(\?.*)?$/.test(base) ||
      base.includes('?')
    )
      return null
    const candidates = [base]
    for (const ext of ['.js', '.jsx', '.mjs', '.cjs']) candidates.push(base + ext)
    for (const ext of ['.js', '.jsx', '.mjs', '.cjs']) candidates.push(base + '/index' + ext)
    const found = candidates.find((file) => existsSync(path.join(root, file)))
    if (!found || !supported(found)) throw new Error(`oracle unresolved: ${from} -> ${specifier}`)
    return found
  }
  for (const file of files) {
    if (!supported(file) || !existsSync(path.join(root, file))) continue
    const ast = espree.parse(readFileSync(path.join(root, file), 'utf8'), {
      ecmaVersion: 'latest',
      sourceType: 'module',
      ecmaFeatures: { jsx: true },
    })
    const visit = (node) => {
      if (!node || typeof node !== 'object') return
      let specifier
      if (
        [
          'ImportDeclaration',
          'ExportNamedDeclaration',
          'ExportAllDeclaration',
          'ImportExpression',
        ].includes(node.type)
      )
        specifier = node.source?.value
      if (
        node.type === 'CallExpression' &&
        node.callee?.type === 'Identifier' &&
        node.callee.name === 'require' &&
        node.arguments.length === 1
      )
        specifier = node.arguments[0]?.value
      if (typeof specifier === 'string') {
        const target = resolve(file, specifier)
        const edge = { file, specifier, target }
        edges.set(JSON.stringify([file, specifier, target]), edge)
        if (target) files.add(target)
      }
      for (const value of Object.values(node)) {
        if (Array.isArray(value)) value.forEach(visit)
        else if (value && typeof value === 'object') visit(value)
      }
    }
    visit(ast)
  }
  return {
    roots: [...files].sort(),
    edges: [...edges].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)).map(([, edge]) => edge),
  }
}
