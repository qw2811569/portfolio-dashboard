#!/usr/bin/env node
// Node resolves import.meta.url through current, but leaves argv[1] as invoked.
import { readdirSync, readFileSync } from 'node:fs'
import { parse } from 'espree'
import { KEYS } from 'eslint-visitor-keys'
import { isMainModule } from './lib/is-main-module.mjs'

// 只准縮減，不得新增。每個舊檔只豁免一處，改用 isMainModule 時一併移除。
const legacy = new Set([
  // 開發 checkout 的手動補檔工具，非排程或正式版 runbook 入口。
  'backfill-portfolio-snapshots.mjs',
  'backfill-target-prices.mjs',
  // 舊版一次性上傳 GCS 工具，非現行 SSD 切換或日常工作入口。
  'migrate-append-log-to-gcs.mjs',
  'migrate-class1-keyspace-to-gcs.mjs',
  'migrate-last-success-to-gcs.mjs',
  'migrate-prefix-keyspace-to-gcs.mjs',
  'migrate-snapshot-research-to-gcs.mjs',
  'migrate-tracked-stocks-to-gcs.mjs',
  // CI、靜態檢查及測試選取工具，從原始碼 checkout 執行。
  'check-ci-merge-ready.mjs',
  'check-historical-market-calendar.mjs',
  'check-storage-keyspace-registry.mjs',
  'check-workflow-runner-routing.mjs',
  'ci-hosted-fallback.mjs',
  'ci-nightly-ratchet-base.mjs',
  'ci-quick-check.mjs',
  'ci-reuse-pr-verification.mjs',
  'ci-static-without-launcher.mjs',
  'lint-charter-owner-ledger.mjs',
  'pr-ci.mjs',
  'test-launcher-smoke.mjs',
  'vitest-shadow-selection.mjs',
])

function member(node, key) {
  return (
    node?.type === 'MemberExpression' &&
    (node.computed ? node.property.value : node.property.name) === key
  )
}

function isUnsafePair(meta, url) {
  if (
    !member(meta, 'url') ||
    meta.object.type !== 'MetaProperty' ||
    meta.object.meta.name !== 'import'
  )
    return false
  const call = member(url, 'href') ? url.object : url
  if (
    call.type !== 'CallExpression' ||
    !(call.callee.name === 'pathToFileURL' || member(call.callee, 'pathToFileURL'))
  )
    return false
  const arg = call.arguments[0]
  return member(arg, 1) && member(arg.object, 'argv') && arg.object.object.name === 'process'
}

export function unsafeLines(source) {
  const lines = []
  function visit(node) {
    if (!node) return
    if (
      node.type === 'BinaryExpression' &&
      ['===', '==', '!==', '!='].includes(node.operator) &&
      (isUnsafePair(node.left, node.right) || isUnsafePair(node.right, node.left))
    ) {
      lines.push(node.loc.start.line)
    }
    for (const key of KEYS[node.type]) {
      const child = node[key]
      if (Array.isArray(child)) child.forEach(visit)
      else visit(child)
    }
  }
  visit(
    parse(source, {
      ecmaVersion: 'latest',
      sourceType: 'module',
      loc: true,
      ecmaFeatures: { jsx: true },
    })
  )
  return lines
}

if (isMainModule(import.meta.url)) {
  const remaining = new Set(legacy)
  for (const file of readdirSync('scripts', { recursive: true }).sort()) {
    if (!/\.[cm]?jsx?$/.test(file)) continue
    const source = readFileSync('scripts/' + file, 'utf8')
    if (!source.includes('pathToFileURL')) continue
    for (const line of unsafeLines(source)) {
      if (remaining.delete(file)) continue
      console.error(
        `scripts/${file}:${line} use isMainModule(import.meta.url) for symlinked entries`
      )
      process.exitCode = 1
    }
  }
  for (const file of remaining) {
    console.error(`scripts/${file}: remove stale entry-guard exception`)
    process.exitCode = 1
  }
  if (!process.exitCode) console.log(`[entry-guard] OK (${legacy.size} legacy exceptions)`)
}
