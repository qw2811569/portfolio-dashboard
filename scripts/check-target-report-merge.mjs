// @ts-check
import fs from 'node:fs'
import { createRequire } from 'node:module'
import { spawnSync } from 'node:child_process'
const require = createRequire(import.meta.url)
const { parse } = require('espree')

// Explicit identity at every apply callsite; runtime also rejects missing identity before setters.
const inventory = spawnSync('git', ['ls-files', 'src'], { encoding: 'utf8' })
if (inventory.status !== 0) throw new Error('Cannot inventory snapshot callsites')
const violations = []
const callsites = []
/** @param {any} node @param {string} file */
function visit(node, file) {
  if (!node || typeof node !== 'object') return
  if (
    node.type === 'CallExpression' &&
    (node.callee?.name === 'applyPortfolioSnapshot' ||
      node.callee?.property?.name === 'applyPortfolioSnapshot' ||
      node.callee?.property?.value === 'applyPortfolioSnapshot')
  ) {
    const argument = node.arguments[0]
    const identity =
      argument?.type === 'ObjectExpression' &&
      argument.properties.find(
        (property) =>
          property.type === 'Property' &&
          (property.key?.name || property.key?.value) === 'portfolioId'
      )
    const bound =
      identity?.value?.type === 'Identifier' ||
      (identity?.value?.type === 'Literal' &&
        typeof identity.value.value === 'string' &&
        identity.value.value.trim())
    const location = `${file}:${node.loc.start.line}`
    callsites.push(location)
    if (!bound || argument.properties.indexOf(identity) !== argument.properties.length - 1)
      violations.push(`${location} must end with an explicit portfolioId binding`)
  }
  for (const value of Object.values(node)) {
    if (Array.isArray(value)) value.forEach((child) => visit(child, file))
    else if (value && typeof value === 'object') visit(value, file)
  }
}
for (const file of inventory.stdout
  .trim()
  .split('\n')
  .filter((file) => /\.jsx?$/.test(file))) {
  const source = fs.readFileSync(file, 'utf8')
  if (!source.includes('applyPortfolioSnapshot')) continue
  visit(
    parse(source, {
      ecmaVersion: 'latest',
      sourceType: 'module',
      loc: true,
      ecmaFeatures: { jsx: true },
    }),
    file
  )
}
console.log(`Snapshot pid callsites (${callsites.length}):\n${callsites.join('\n')}`)
if (violations.length) throw new Error(violations.join('\n'))

// Behaviour witnesses include state, rejected evidence, native local readback and real form/refresh receipts.
const result = spawnSync(
  'npx',
  [
    'vitest',
    'run',
    'tests/lib/targetReportMerge.test.js',
    'tests/lib/targetReportDayEvidence.test.js',
    'tests/hooks/usePortfolioDossierActions.targetResult.test.jsx',
    'tests/hooks/usePortfolioPersistence.targetConflict.test.jsx',
    'tests/api/analyst-reports-merge.test.js',
    'tests/lib/reportRefreshRuntime.test.js',
    'tests/design-fidelity/trade.test.jsx',
  ],
  { stdio: 'inherit' }
)
if (result.error) throw result.error
process.exit(result.status ?? 1)
