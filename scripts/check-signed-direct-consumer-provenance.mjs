#!/usr/bin/env node
import { execFileSync, spawnSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { parse } from 'espree'

// Fail closed on new imports, aliases, namespace/value passing and new wrapper lanes.
// The six lanes have runtime witnesses; a new binding must be reviewed and enrolled.
const expected = [
  'api/_lib/tracked-stocks-store.js:read:fetchSignedBlobJson',
  'api/_lib/tracked-stocks.js:readBlobJson:fetchSignedBlobJson',
  'api/cron/snapshot-portfolios.js:readJsonFromFirstBlob:fetchSignedBlobJson',
  'api/_lib/tracked-stocks.js:readJsonFromFirstBlob:readBlobJson',
  'api/_lib/tracked-stocks.js:loadActivePortfolioIds:readJsonFromFirstBlob',
  'api/_lib/tracked-stocks.js:readPidScopedTrackedStocksBlobs:readBlobJson',
  'api/_lib/tracked-stocks.js:readLegacyTrackedStocksBlob:readBlobJson',
  'api/cron/snapshot-portfolios.js:loadActivePortfolioIds:readJsonFromFirstBlob',
  'api/cron/snapshot-portfolios.js:loadPortfolioHoldings:readJsonFromFirstBlob',
].sort()
const paths = execFileSync('git', ['ls-files', '--cached', '--others', '--exclude-standard', 'api', 'scripts', 'src'], { encoding: 'utf8' })
  .trim().split('\n').filter((path) => /\.(?:js|jsx|mjs|cjs|ts|tsx)$/.test(path))
const actual = []
for (const path of new Set(paths)) {
  const source = readFileSync(path, 'utf8')
  if (!source.includes('signed-url') && !/api\/(?:_lib\/tracked-stocks|cron\/snapshot-portfolios)\.js$/.test(path)) continue
  const ast = parse(source, { ecmaVersion: 'latest', sourceType: 'module', ecmaFeatures: { jsx: true } })
  const bindings = new Set()
  for (const node of ast.body) {
    if (!node.source?.value?.endsWith('/signed-url.js') && node.source?.value !== './signed-url.js') continue
    for (const spec of node.specifiers || []) {
      if (spec.type !== 'ImportSpecifier') throw new Error(`unreviewed signed namespace/export: ${path}`)
      if (spec.imported.name === 'fetchSignedBlobJson') {
        if (spec.local.name !== 'fetchSignedBlobJson') throw new Error(`unreviewed signed alias: ${path}`)
        bindings.add(spec.local.name)
      }
    }
    if (node.type !== 'ImportDeclaration') throw new Error(`unreviewed signed re-export: ${path}`)
  }
  if (path === 'api/_lib/tracked-stocks.js') { bindings.add('readBlobJson'); bindings.add('readJsonFromFirstBlob') }
  if (path === 'api/cron/snapshot-portfolios.js') bindings.add('readJsonFromFirstBlob')
  function walk(node, parent, owner = '') {
    if (!node || typeof node !== 'object') return
    if (node.type === 'Literal' && typeof node.value === 'string' && node.value.endsWith('/signed-url.js') && (parent?.type === 'ImportExpression' || (parent?.type === 'CallExpression' && parent.callee?.name === 'require'))) throw new Error(`unreviewed dynamic signed module: ${path}`)
    if (/Function/.test(node.type)) owner = node.id?.name || parent?.key?.name || '<anonymous>'
    if (node.type === 'Identifier' && bindings.has(node.name)) {
      const declaration = parent?.type === 'ImportSpecifier' || (parent?.type === 'FunctionDeclaration' && parent.id === node)
      const directCall = parent?.type === 'CallExpression' && parent.callee === node
      if (directCall) actual.push(`${path}:${owner}:${node.name}`)
      else if (!declaration) throw new Error(`unreviewed signed value reference: ${path}:${owner}:${node.name}`)
    }
    for (const value of Object.values(node)) {
      if (Array.isArray(value)) value.forEach((child) => walk(child, node, owner))
      else if (value && typeof value === 'object') walk(value, node, owner)
    }
  }
  walk(ast)
}
if (JSON.stringify(actual.sort()) !== JSON.stringify(expected)) {
  throw new Error(`signed inventory changed; enroll runtime lanes: ${JSON.stringify(actual)}`)
}
console.log('signed inventory PASS: 3 direct callsites / 6 consumer lanes')
const result = spawnSync(process.execPath, [
  fileURLToPath(new URL('../node_modules/vitest/vitest.mjs', import.meta.url)), 'run',
  'tests/api/signed-direct-consumer-provenance.test.js',
  'tests/api/signed-url.test.js', 'tests/api/signed-url-secret.test.js',
  'tests/api/rc3-upstream-timeout-wiring.test.js', 'tests/api/cron/rc-2xx-body-honesty.test.js',
  'tests/api/tracked-stocks-read-contract.test.js', 'tests/api/tracked-stocks-store.test.js',
  'tests/scripts/sync-tracking-universe.test.mjs',
], { stdio: 'inherit' })
if (result.error) throw result.error
process.exit(result.status ?? 1)
