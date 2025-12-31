// @ts-check
/**
 * #1116 / R4 known-family regression guard. Scan every src JS/JSX producer,
 * including comments-free literals, static concatenation/join and template
 * segments; enumerate the final outputs of both canonical registries.
 * This does not prove arbitrary Chinese semantics or general value flow (#1124).
 * Exceptions are exact counted occurrences with sink, owner and exit issue;
 * no file is skipped. A removed/moved occurrence makes its receipt stale.
 * DAILY LOCK contract 10.4 sentences are retired verbatim in RETIRED: the list adds
 * exact sentences for that page only, it neither widens nor relaxes PROMISE_FAMILY.
 */
import fs from 'node:fs'
import { execFileSync } from 'node:child_process'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import * as espree from 'espree'

export const REGISTRIES = [
  'src/lib/accuracyGateUi.js',
  'src/lib/copyTokens.js',
  'src/hooks/useUpstreamHealth.js',
]
export const PROMISE_FAMILY = [
  /(?:還|仍)在(?:慢慢)?補(?:齊)?/u,
  /資料補齊中|明天補|今晚補/u,
  /等(?:資料|價格|更新|齊|補齊|補上|下一輪|明早|一下)[^。\n]{0,24}(?:回來|補齊|再看|再回來|再對照|就能|就會|再說)/u,
  /等齊了|等下一輪|等一下就好|等資料齊全|等資料更新後/u,
  /(?:稍後|明天|今晚|明早)[^。\n]{0,12}(?:補正|補齊|補上|補原因)/u,
  /(?:會|將|就能)[^。\n]{0,8}(?:自動補|有完整|看到)/u,
  /自動補正|剩的資料明天補|就會展開/u,
  /(?:晚一點回來|之後再看)[^。\n]{0,8}(?:完整|齊)/u,
  /等(?:明早|明天|下次|下一次)[^。\n]{0,16}(?:補齊|更新|再看|就會|會)/u,
  /接通後(?:會|再)顯示/u,
  /先完成資料補齊|系統(?:會|將)自動完成/u,
  /稍後再補|等資料回來|等更新後/u,
  /預計[^。\n]{0,20}補(?:齊|上)|等待(?:完整)?[^。\n]{0,12}補齊|先等[^。\n]{0,12}補齊/u,
]
const MANIFEST = 'config/no-promise-copy-exceptions.json'
const RETIRED = 'config/no-promise-copy-retired.json'

function filesUnder(dir) {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const file = path.join(dir, entry.name)
    return entry.isDirectory() ? filesUnder(file) : /\.[cm]?jsx?$/.test(file) ? [file] : []
  })
}
function parse(source) {
  return espree.parse(source, {
    ecmaVersion: 'latest',
    sourceType: 'module',
    loc: true,
    ecmaFeatures: { jsx: true },
  })
}
function visit(node, callback, ancestors = []) {
  if (!node || typeof node !== 'object') return
  if (typeof node.type === 'string') callback(node, ancestors)
  for (const [key, value] of Object.entries(node)) {
    if (key === 'loc' || key === 'range') continue
    if (Array.isArray(value)) value.forEach((child) => visit(child, callback, [...ancestors, node]))
    else if (value && typeof value === 'object') visit(value, callback, [...ancestors, node])
  }
}
// Unknown expressions remain separated: never manufacture adjacent words across a value.
function staticText(node) {
  if (!node) return null
  if (node.type === 'JSXText') return node.value
  if (node.type === 'Literal' && typeof node.value === 'string') return node.value
  if (node.type === 'TemplateLiteral') {
    return node.quasis
      .map(
        (part, index) =>
          (part.value.cooked ?? part.value.raw) +
          (index < node.expressions.length ? (staticText(node.expressions[index]) ?? '\uFFFC') : '')
      )
      .join('')
  }
  if (node.type === 'BinaryExpression' && node.operator === '+') {
    const left = staticText(node.left),
      right = staticText(node.right)
    return left === null && right === null ? null : `${left ?? '\uFFFC'}${right ?? '\uFFFC'}`
  }
  if (
    node.type === 'CallExpression' &&
    node.callee.type === 'MemberExpression' &&
    node.callee.property.name === 'join' &&
    node.callee.object.type === 'ArrayExpression'
  ) {
    const separator = node.arguments.length ? staticText(node.arguments[0]) : ','
    const parts = node.callee.object.elements.map(staticText)
    if (separator !== null && parts.every((part) => part !== null)) return parts.join(separator)
  }
  return null
}
function sinkOf(ancestors) {
  for (const node of [...ancestors].reverse()) {
    if (node.type === 'VariableDeclarator' && node.id.type === 'Identifier') return node.id.name
    if (node.type === 'FunctionDeclaration' && node.id) return node.id.name
  }
  return '<module>'
}
export function scanSource(root) {
  const files = filesUnder(path.join(root, 'src'))
    .map((file) => path.relative(root, file))
    .sort()
  const values = [],
    texts = [],
    issues = [],
    asts = new Map()
  for (const file of files) {
    let ast
    try {
      ast = parse(fs.readFileSync(path.join(root, file), 'utf8'))
    } catch (error) {
      issues.push(`${file}: parse-error ${error.message}`)
      continue
    }
    asts.set(file, ast)
    const covered = new Set()
    visit(ast, (node, ancestors) => {
      if (covered.has(node)) return
      const text = staticText(node)
      if (text === null) return
      const markConsumed = (part) => {
        if (!part || staticText(part) === null) return
        covered.add(part)
        if (part.type === 'TemplateLiteral') part.expressions.forEach(markConsumed)
        if (part.type === 'BinaryExpression') {
          markConsumed(part.left)
          markConsumed(part.right)
        }
        if (part.type === 'CallExpression') part.callee.object.elements.forEach(markConsumed)
      }
      markConsumed(node)
      const value = { file, line: node.loc.start.line, sink: sinkOf(ancestors), text }
      texts.push(value)
      if (PROMISE_FAMILY.some((pattern) => pattern.test(text))) values.push(value)
    })
  }
  for (const file of REGISTRIES) if (!asts.has(file)) issues.push(`scan-coverage: missing ${file}`)
  return { files, values, texts, issues, asts }
}
const collapse = (text) => text.replace(/\s+/gu, ' ').trim()
/**
 * Retired sentences. `exact` entries are status wording: only a whole value in their own
 * file counts. `own` entries are promises too short (or too templated) to be unique, so
 * they count as a substring in their own file only. Every other promise is refused as a
 * substring in any listed file. `extraFiles` hold no table row but print on the same page:
 * there every entry counts as a whole value. `kept` names a surviving occurrence with its
 * exact count and reason.
 */
export function findRetired({ files, texts }, manifest) {
  const issues = []
  if (manifest.version !== 1 || !Array.isArray(manifest.entries) || !manifest.entries.length)
    throw new Error('invalid retired manifest')
  const extra = new Set((manifest.extraFiles ?? []).map((item) => item.file))
  const listed = new Set([...manifest.entries.map((entry) => entry.file), ...extra])
  for (const file of listed)
    if (!files.includes(file)) issues.push(`retired-coverage: missing ${file}`)
  const scoped = texts
    .filter((value) => listed.has(value.file))
    .map((value) => ({ ...value, text: collapse(value.text) }))
  const ids = new Set()
  for (const entry of manifest.entries) {
    const kept = entry.kept ?? []
    if (
      !/^D\d{3}$/.test(entry.id) ||
      ids.has(entry.id) ||
      !entry.text ||
      entry.text !== collapse(entry.text) ||
      (entry.exact && entry.own) ||
      kept.some(
        (item) =>
          !listed.has(item.file) || !Number.isInteger(item.count) || item.count < 1 || !item.why
      )
    ) {
      issues.push(`invalid retired entry: ${entry.id}`)
      continue
    }
    ids.add(entry.id)
    const hits = scoped.filter(
      (value) =>
        (extra.has(value.file) && value.text === entry.text) ||
        (entry.exact
          ? value.file === entry.file && value.text === entry.text
          : (!entry.own || value.file === entry.file) && value.text.includes(entry.text))
    )
    for (const file of new Set([
      ...hits.map((hit) => hit.file),
      ...kept.map((item) => item.file),
    ])) {
      const found = hits.filter((hit) => hit.file === file)
      const allowed = kept.find((item) => item.file === file)?.count ?? 0
      if (found.length === allowed) continue
      issues.push(
        `retired ${entry.id}: ${file}:${found.map((hit) => hit.line).join(',') || '-'} expected ${allowed}, got ${found.length}: ${entry.text}`
      )
    }
  }
  return issues
}
function keysOf(asts, file, name) {
  let keys = []
  visit(asts.get(file), (node) => {
    if (node.type === 'VariableDeclarator' && node.id.name === name) {
      keys = node.init.properties.map((property) => property.key.name ?? property.key.value)
    }
  })
  if (!keys.length) throw new Error(`empty registry enumeration: ${name}`)
  return keys
}
export async function check(root = process.cwd()) {
  const result = scanSource(root)
  const { issues, values, asts } = result
  // Independent Git inventory catches a narrowed traversal, even outside the registries.
  const inventory = execFileSync(
    'git',
    ['ls-files', '--cached', '--others', '--exclude-standard', '-z', '--', 'src'],
    { cwd: root, encoding: 'utf8' }
  )
    .split('\0')
    .filter((file) => /\.[cm]?jsx?$/.test(file))
  for (const file of new Set(inventory)) {
    if (!result.files.includes(file))
      issues.push(`scan-coverage: omitted tracked/new producer ${file}`)
  }
  const manifest = JSON.parse(fs.readFileSync(path.join(root, MANIFEST), 'utf8'))
  if (manifest.version !== 1 || !Array.isArray(manifest.exceptions))
    throw new Error('invalid manifest')
  const remaining = [...values]
  const receipts = []
  for (const entry of manifest.exceptions) {
    if (
      !entry.owner ||
      !entry.why ||
      !/^#\d+$/.test(entry.issue) ||
      !Number.isInteger(entry.count) ||
      entry.count < 1 ||
      !entry.sink ||
      !entry.text ||
      (REGISTRIES.includes(entry.file) &&
        !(
          entry.kind === 'input-schema' &&
          entry.file === REGISTRIES[0] &&
          entry.sink === 'readFundamentalFreshness' &&
          entry.text === '還在補'
        ))
    ) {
      issues.push(`invalid exception: ${entry.file}`)
      continue
    }
    // Match the full reconstructed value, the enclosing binding and EXACT count.
    const matches = remaining.filter(
      (value) => value.file === entry.file && value.sink === entry.sink && value.text === entry.text
    )
    if (matches.length !== entry.count) {
      issues.push(
        `exception-count: ${entry.file} ${entry.sink} expected ${entry.count}, got ${matches.length}`
      )
      continue
    }
    for (const match of matches) remaining.splice(remaining.indexOf(match), 1)
    receipts.push(entry)
  }
  for (const value of remaining)
    issues.push(`${value.file}:${value.line} [${value.sink}] ${value.text}`)
  const retired = JSON.parse(fs.readFileSync(path.join(root, RETIRED), 'utf8'))
  issues.push(...findRetired(result, retired))
  const pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'))
  if (
    pkg.scripts['check:no-promise-copy'] !== 'node scripts/check-no-promise-copy.mjs' ||
    !pkg.scripts['verify:local:static'].split(' && ').includes('npm run check:no-promise-copy')
  ) {
    issues.push('guard-wiring: check:no-promise-copy must block verify:local:static')
  }
  let outputs = 0
  const inspect = (label, model) => {
    outputs++
    for (const [key, text] of Object.entries(model))
      if (typeof text === 'string' && PROMISE_FAMILY.some((pattern) => pattern.test(text)))
        issues.push(`registry-output: ${label}.${key}: ${text}`)
  }
  if (REGISTRIES.every((file) => asts.has(file))) {
    const tokens = await import(pathToFileURL(path.join(root, REGISTRIES[1])).href)
    for (const surface of tokens.SOFT_STATE_SURFACES)
      for (const state of tokens.SOFT_STATE_LIST) {
        inspect(`${surface}/${state}`, tokens.getSoftStateMessage({ surface, state }))
      }
    const gate = await import(pathToFileURL(path.join(root, REGISTRIES[0])).href)
    const contexts = [
      {},
      { provider: 'FinMind' },
      { loginAvailable: false },
      { provider: 'FinMind', loginAvailable: false, fallbackAgeLabel: '3 天' },
      { provider: 'FinMind', holdingCount: 2, name: '範例', code: '2330', targetStatus: 'missing' },
      {
        retryCoolingDown: true,
        nextRetryAt: new Date('2026-10-09T06:30:00Z').getTime(),
        expectedMarketDate: '2026-10-08',
        pendingCodes: ['2330'],
      },
      { retryCoolingDown: true },
      { targetStatus: 'missing', name: '範例' },
    ]
    for (const reason of keysOf(asts, REGISTRIES[0], 'REASON_LABELS'))
      for (const resource of keysOf(asts, REGISTRIES[0], 'RESOURCE_LABELS'))
        for (const context of contexts)
          inspect(
            `${reason}/${resource}`,
            gate.buildAccuracyGateBlockModel({ reason, resource, context })
          )
  }
  return {
    files: result.files.length,
    outputs,
    retired: retired.entries.length,
    receipts,
    issues,
  }
}
if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  try {
    const rootIndex = process.argv.indexOf('--root')
    const result = await check(
      rootIndex < 0 ? process.cwd() : path.resolve(process.argv[rootIndex + 1])
    )
    if (process.argv.includes('--json')) console.log(JSON.stringify(result, null, 2))
    else {
      console.log(
        `[no-promise-copy] ${result.files} files / ${result.outputs} registry outputs / ${result.receipts.length} counted receipts / ${result.retired} retired sentences`
      )
      for (const entry of result.receipts)
        console.log(
          `EXCEPTION ${entry.file} [${entry.sink}] ${entry.owner} ${entry.issue}: ${entry.why}`
        )
      for (const issue of result.issues) console.error(issue)
      console.log(
        `[no-promise-copy] ${result.issues.length ? 'FAIL' : 'PASS'} (known family only; #1124 remains open)`
      )
    }
    process.exitCode = result.issues.length ? 1 : 0
  } catch (error) {
    console.error(error.message)
    process.exitCode = 1
  }
}
