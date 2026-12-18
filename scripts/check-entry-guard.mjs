#!/usr/bin/env node
import { readdirSync, readFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { KEYS } from 'eslint-visitor-keys'
import { parse } from 'espree'
import { isMainModule } from './lib/is-main-module.mjs'

// Entry points used by launchd or launched with Node in deployment and operations docs.
const guarded = new Set([
  'scripts/build-pd-release.mjs',
  'scripts/check-decisions-indexed.mjs',
  'scripts/check-doc-freshness-stamp.mjs',
  'scripts/check-global-tap-target-inventory.mjs',
  'scripts/check-hooks-wired.mjs',
  'scripts/check-launcher-disk-wiring.mjs',
  'scripts/check-raw-number-ratchet.mjs',
  'scripts/check-storage-env-names.mjs',
  'scripts/check-workflow-readme-matches-ci.mjs',
  'scripts/compute-holdings-price-index.mjs',
  'scripts/cron/run-collect-chips.mjs',
  'scripts/cron/run-cron.mjs',
  'scripts/extract-bridge-auth-token.mjs',
  'scripts/hpi-journal-receipt.mjs',
  'scripts/local-preview-server.mjs',
  'scripts/podcast-cron.mjs',
  'scripts/publish-shared-research.mjs',
  'scripts/pull-gcs-to-local.mjs',
  'scripts/verify-benchmark-price-return.mjs',
  'scripts/vm-release-retention.mjs',
])

// These commands start at the top level, without a direct-execution test.
const topLevel = new Set([
  'scripts/backup-to-vm.mjs',
  'scripts/check-local-chips.mjs',
  'scripts/full-smoke.mjs',
  'scripts/prod-check.mjs',
  'scripts/sync-tracking-universe.mjs',
  'scripts/vercel-api-server.mjs',
])

// Read launch commands, not the many prose references to sources and tests.
export function documentedEntries(text) {
  const commands = text.replace(/\\\r?\n/g, ' ')
  const node =
    /(?:\bnode|\$\{?NODE(?:_BIN)?\}?)["']?\s+(?:-[^\s]+\s+)*["']?(?:[^\s"'|`;]*\/)?(scripts\/[\w./-]+\.mjs)\b/g
  return new Set(Array.from(commands.matchAll(node), (match) => match[1]))
}

export function migrationEntries(text) {
  // Both f"{cur_str}/scripts/…" and pathlib's root / "scripts" / "…" occur here.
  const paths = text.replace(/["']\s*\/\s*["']/g, '/')
  return new Set(Array.from(paths.matchAll(/\bscripts\/[\w./-]+\.mjs\b/g), (match) => match[0]))
}

function member(node, key) {
  return (
    node?.type === 'MemberExpression' &&
    (node.computed ? node.property.value : node.property.name) === key
  )
}

function sharedGuard(node) {
  if (node.type !== 'IfStatement') return false
  const call = node.test
  if (
    call.type !== 'CallExpression' ||
    call.callee.name !== 'isMainModule' ||
    call.arguments.length !== 1
  )
    return false
  const arg = call.arguments[0]
  return (
    member(arg, 'url') && arg.object.type === 'MetaProperty' && arg.object.meta.name === 'import'
  )
}

// Check operands anywhere inside a comparison or condition. Ordinary argument
// use (e.g. printing the invoked path for help) isn't an entry guard.
function entryPathLine(node, inCondition = false) {
  if (!node) return
  if (
    (inCondition &&
      (member(node, 1) || member(node, '1')) &&
      member(node.object, 'argv') &&
      node.object.object.name === 'process') ||
    (member(node, 'main') && node.object.type === 'MetaProperty')
  )
    return node.loc.start.line
  for (const key of KEYS[node.type]) {
    const value = node[key]
    for (const child of Array.isArray(value) ? value : [value]) {
      const line = entryPathLine(
        child,
        inCondition ||
          key === 'test' ||
          node.type === 'BinaryExpression' ||
          node.type === 'LogicalExpression'
      )
      if (line) return line
    }
  }
}

export function guardError(file, source, topLevel) {
  const ast = parse(source, { ecmaVersion: 'latest', sourceType: 'module', loc: true })
  const line = entryPathLine(ast)
  if (line)
    return `${file}:${line} use isMainModule(import.meta.url) instead of a custom entry check`
  const imported = ast.body.some(
    (node) =>
      node.type === 'ImportDeclaration' &&
      node.source.value.startsWith('.') &&
      resolve(dirname(file), node.source.value) === resolve('scripts/lib/is-main-module.mjs') &&
      node.specifiers.some(
        (spec) => spec.imported?.name === 'isMainModule' && spec.local.name === 'isMainModule'
      )
  )
  const hasGuard = ast.body.some(sharedGuard)
  if (topLevel && !hasGuard && !imported) return
  if (!hasGuard || !imported)
    return `${file}: expected the shared isMainModule(import.meta.url) guard`
}

// Keep the list independent of the discovery pass so a new command cannot
// silently opt itself in as an unconditional script.
export function inventoryErrors(migration, deploy, runbooks) {
  const errors = []
  const sources = [
    ['deploy/cd/pd-migrate.py', migrationEntries(migration)],
    ['DEPLOY.md', documentedEntries(deploy)],
    ['docs/runbooks/*.md', documentedEntries(runbooks.join('\n'))],
  ]
  for (const [label, paths] of sources) {
    if (!paths.size) errors.push(label + ': no launch paths found')
    for (const file of paths) {
      if (!guarded.has(file) && !topLevel.has(file)) errors.push(label + ': unlisted entry ' + file)
    }
  }
  return errors
}

if (isMainModule(import.meta.url)) {
  const read = (file) => readFileSync(file, 'utf8')
  const runbooks = readdirSync('docs/runbooks')
    .filter((file) => file.endsWith('.md'))
    .sort()
  const errors = inventoryErrors(
    read('deploy/cd/pd-migrate.py'),
    read('DEPLOY.md'),
    runbooks.map((file) => read('docs/runbooks/' + file))
  )
  for (const file of [...guarded, ...topLevel]) {
    const error = guardError(file, read(file), topLevel.has(file))
    if (error) errors.push(error)
  }
  if (errors.length) {
    console.error(errors.join('\n'))
    process.exitCode = 1
  } else {
    console.log(`[entry-guard] OK (${guarded.size} guarded, ${topLevel.size} top-level)`)
  }
}
