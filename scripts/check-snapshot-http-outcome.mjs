#!/usr/bin/env node
import { execFileSync, spawnSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { parse } from 'espree'

// Bounded inventory: tracked + nonignored source module bindings and literal HTTP
// routes. Computed routes, ignored files and external callers still need review.
const expected = [
  'agent-bridge-standalone/workers/snapshot-worker.mjs:buildPortfolioSnapshot,loadActivePortfolioIds,loadPortfolioHoldings,resolveSnapshotQuotes',
  'api/_lib/hpi-runner/worker.js:loadActivePortfolioIds',
  'api/cron/collect-close.js:OWNER_PORTFOLIO_ID,loadActivePortfolioIds,loadPortfolioHoldings',
  'api/cron/confirm-daily-report.js:loadActivePortfolioIds',
  'api/cron/generate-daily-analysis.js:loadActivePortfolioIds',
  'scripts/backfill-portfolio-snapshots.mjs:dynamic:buildPortfolioSnapshot',
  // SSD jobs read the strict HPI roster and collect-close holdings, never the HTTP batch.
  'scripts/cron/jobs.mjs:loadActivePortfolioIds,loadPortfolioHoldings',
  'scripts/prod-check.mjs:dynamic:loadActivePortfolioIds',
].sort()
const files = execFileSync('git', ['ls-files', '--cached', '--others', '--exclude-standard', 'api', 'src', 'scripts', 'agent-bridge-standalone'], { encoding: 'utf8' })
  .trim().split('\n').filter((file) => /\.(?:js|jsx|mjs|cjs)$/.test(file))
const actual = []
let batchCalls = 0
for (const file of new Set(files)) {
  const source = readFileSync(file, 'utf8')
  if (!source.includes('snapshot-portfolios')) continue
  const ast = parse(source, { ecmaVersion: 'latest', sourceType: 'module', ecmaFeatures: { jsx: true } })
  for (const node of ast.body) {
    if (!node.source?.value?.endsWith('/snapshot-portfolios.js')) continue
    if (node.type !== 'ImportDeclaration') throw new Error(`unreviewed snapshot re-export: ${file}`)
    const names = node.specifiers.map((spec) => {
      if (spec.type !== 'ImportSpecifier' || spec.imported.name !== spec.local.name) {
        throw new Error(`unreviewed snapshot alias/default/namespace: ${file}`)
      }
      return spec.imported.name
    }).sort()
    actual.push(`${file}:${names.join(',')}`)
  }
  function walk(node, parent, grandParent) {
    if (!node || typeof node !== 'object') return
    if (node.type === 'ImportExpression' && node.source?.value?.endsWith('/snapshot-portfolios.js')) {
      const binding = parent?.type === 'AwaitExpression' && grandParent?.type === 'VariableDeclarator'
        ? grandParent.id
        : null
      if (file === 'scripts/backfill-portfolio-snapshots.mjs' && binding?.name === 'mod') {
        actual.push(`${file}:dynamic:buildPortfolioSnapshot`)
      } else if (
        file === 'scripts/prod-check.mjs' &&
        node.source.value === '../api/cron/snapshot-portfolios.js' &&
        binding?.type === 'ObjectPattern' &&
        binding.properties.length === 1 &&
        binding.properties[0].shorthand &&
        binding.properties[0].value.type === 'Identifier' &&
        binding.properties[0].value.name === 'loadActivePortfolioIds'
      ) {
        // Only { loadActivePortfolioIds }, never the module, an alias or the HTTP handler.
        actual.push(`${file}:dynamic:loadActivePortfolioIds`)
      } else {
        throw new Error(`unreviewed dynamic snapshot consumer: ${file}`)
      }
    }
    if (file === 'scripts/backfill-portfolio-snapshots.mjs' && node.type === 'Identifier' && node.name === 'mod') {
      const declaration = parent?.type === 'VariableDeclarator' && parent.id === node
      const builder = parent?.type === 'MemberExpression' && parent.object === node && !parent.computed && parent.property?.name === 'buildPortfolioSnapshot'
      if (!declaration && !builder) throw new Error(`unreviewed snapshot dynamic value: ${file}`)
    }
    if (node.type === 'Literal' && typeof node.value === 'string' && /\/api\/cron\/snapshot-portfolios(?:[/?#]|$)/.test(node.value)) {
      throw new Error(`new snapshot HTTP caller requires enrollment: ${file}`)
    }
    if (file === 'api/cron/snapshot-portfolios.js' && node.type === 'Identifier' && node.name === 'snapshotPortfolios') {
      const declaration = parent?.type === 'FunctionDeclaration' && parent.id === node
      const directCall = parent?.type === 'CallExpression' && parent.callee === node
      if (directCall) batchCalls++
      else if (!declaration) throw new Error(`unreviewed batch value/alias: ${file}`)
    }
    for (const value of Object.values(node)) {
      if (Array.isArray(value)) value.forEach((child) => walk(child, node, parent))
      else if (value && typeof value === 'object') walk(value, node, parent)
    }
  }
  walk(ast)
}
if (JSON.stringify(actual.sort()) !== JSON.stringify(expected) || batchCalls !== 1) {
  throw new Error(`snapshot inventory changed: ${JSON.stringify({ actual, batchCalls })}`)
}
console.log(`snapshot inventory PASS: ${actual.length} helper import lanes / 1 handler batch call; external callers unknown`)
if (!process.argv.includes('--inventory-only')) {
  const result = spawnSync(process.execPath, [
    fileURLToPath(new URL('../node_modules/vitest/vitest.mjs', import.meta.url)), 'run',
    'tests/api/snapshot-http-outcome.test.js',
    'tests/workers/snapshot-worker-quotes.test.js',
  ], { stdio: 'inherit' })
  if (result.error) throw result.error
  process.exit(result.status ?? 1)
}
