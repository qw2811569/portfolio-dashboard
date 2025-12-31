#!/usr/bin/env node
// @ts-check
/**
 * Deterministic baseline script for Charter Section 3.
 * Emits a single JSON object unless --diff is used.
 */

import { builtinRules } from 'eslint/use-at-your-own-risk'
import { execSync } from 'node:child_process'
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { globSync } from 'node:fs'
import path from 'node:path'

const ROOT = process.cwd()
const SCOPE_LABEL = 'src/components,src/hooks,src/pages,src/lib'
const DEFAULT_SCOPE_PATTERNS = [
  'src/components/**/*.{js,jsx}',
  'src/hooks/**/*.{js,jsx}',
  'src/pages/**/*.{js,jsx}',
  'src/lib/**/*.{js,jsx}',
  'src/components/**/*.{ts,tsx}',
  'src/hooks/**/*.{ts,tsx}',
  'src/pages/**/*.{ts,tsx}',
  'src/lib/**/*.{ts,tsx}',
]
const PANEL_FILES = [
  'DailyReportPanel.jsx',
  'NewsPanel.jsx',
  'HoldingsPanel.jsx',
  'WatchlistPanel.jsx',
  'EventsPanel.jsx',
]
const TS_CONFIG_PATH = path.join(ROOT, 'tsconfig.checkjs.json')

const RE_USE_STATE = /\buseState\b/u
const RE_USE_CONTEXT = /\buseContext\b/u
const RE_TRY_CATCH = /\btry\s*\{/u
const RE_STYLE = /\bstyle=\{\{/gu
const RE_FONT_SIZE = /\bfontSize:\s*[0-9]/gu
const RE_BORDER_RADIUS = /\bborderRadius:\s*[0-9]/gu
const RE_BOX_SHADOW = /\bboxShadow:/gu
const RE_HEX_LITERAL = /['"]#[0-9a-fA-F]{3,8}['"]/gu
const RE_CONSOLE_ERROR = /\bconsole\.error\(/gu
const RE_ERROR_BOUNDARY_USAGE = /<ErrorBoundary\b|\bErrorBoundary\b/gu
const RE_ERROR_BOUNDARY_IMPORT_LINE = /^\s*import\b.*\bErrorBoundary\b/u
const RE_STORE_IMPORT = /\bfrom\s+['"]\.\.\/stores\/[^'"]*['"]/u
const RE_IT = /\b(it|test)\s*\(/gu
const RE_TSCHECK_MARKER = /^\/\/\s*@ts-check\b/mu

const args = parseArgs(process.argv.slice(2))

if (args.mode === 'diff') {
  const before = readJson(args.diffFiles[0])
  const after = readJson(args.diffFiles[1])
  renderDiff(before, after)
  process.exit(0)
}

const allFiles = collectScopeFiles(DEFAULT_SCOPE_PATTERNS)
const targetFiles = selectTargetFiles(allFiles, args.component)
if (targetFiles.length === 0) {
  const target = args.component ?? '<unknown>'
  console.error(`[health-baseline] no matching files for --component=${target}`)
  process.exit(1)
}

const { metrics, stateScalars } = collectMetrics(targetFiles, allFiles)
const typecheck = collectTypecheckCoverage(allFiles.length)
metrics.typecheckCoverage = {
  ...typecheck,
  coveragePct: coveragePercent(typecheck.atTsCheckFiles, allFiles.length),
}
metrics.panelLines = collectPanelLines()
if (args.includeTypecheckFull) {
  metrics.typecheckFullErrors = collectTypecheckFullErrors()
}
metrics.composite = computeComposite(metrics, stateScalars, allFiles.length)

const result = {
  scope: SCOPE_LABEL,
  totalFiles: targetFiles.length,
  metrics,
}

if (args.output) {
  writeFileSync(path.resolve(ROOT, args.output), JSON.stringify(result, null, 2), 'utf8')
}

console.log(JSON.stringify(result, null, 2))

function collectMetrics(targetFiles, allFiles) {
  /** @type {{ useState: number, useContext: number, storeImport: number }} */
  let useStateInComponents = 0
  let useContextInComponents = 0
  let storeImportsInHooks = 0

  /** @type {{ tryCatchInComponents: number, errorBoundariesInComponents: number, errorBoundariesInSrc: number, consoleErrorInSrc: number }} */
  let tryCatchInComponents = 0
  let errorBoundariesInComponents = 0
  let errorBoundariesInSrc = 0
  let consoleErrorInSrc = 0

  /** @type {{ jsxStyleObject: number, hardcodedFontSize: number, hardcodedBorderRadius: number, hardcodedBoxShadow: number, rawHexLiterals: number }} */
  let jsxStyleObject = 0
  let hardcodedFontSize = 0
  let hardcodedBorderRadius = 0
  let hardcodedBoxShadow = 0
  let rawHexLiterals = 0

  /** @type {Array<{file:string, hasUseState:boolean, hasUseContext:boolean}>} */
  const componentStateSignals = []

  const scopeFiles = new Set(targetFiles.length > 0 ? targetFiles : allFiles)

  for (const file of scopeFiles) {
    const relative = path.relative(ROOT, file).split(path.sep).join('/')
    const source = safeRead(file)
    if (source == null) continue
    const hasUseState = RE_USE_STATE.test(source)
    const hasUseContext = RE_USE_CONTEXT.test(source)
    const hasStoreImport = RE_STORE_IMPORT.test(source)

    if (relative.startsWith('src/components/')) {
      if (hasUseState) useStateInComponents += 1
      if (hasUseContext) useContextInComponents += 1
      if (RE_TRY_CATCH.test(source)) tryCatchInComponents += 1
      errorBoundariesInComponents += countErrorBoundaryUsages(source)
      componentStateSignals.push({ file: relative, hasUseState, hasUseContext })
    }
    if (relative.startsWith('src/hooks/')) {
      if (hasStoreImport) storeImportsInHooks += 1
    }

    consoleErrorInSrc += countMatches(RE_CONSOLE_ERROR, source)
    errorBoundariesInSrc += countErrorBoundaryUsages(source)
    jsxStyleObject += countMatches(RE_STYLE, source)
    hardcodedFontSize += countMatches(RE_FONT_SIZE, source)
    hardcodedBorderRadius += countMatches(RE_BORDER_RADIUS, source)
    hardcodedBoxShadow += countMatches(RE_BOX_SHADOW, source)
    rawHexLiterals += countMatches(RE_HEX_LITERAL, source)
  }

  const stateFileCount = componentStateSignals.filter((signal) => signal.hasUseState).length
  const multiSourceStateFiles = componentStateSignals.filter(
    (signal) => signal.hasUseState && signal.hasUseContext
  ).length

  return {
    metrics: {
      typecheckCoverage: { filesInScope: 0, atTsCheckFiles: 0, coveragePct: 0 },
      eslintCustomRules: {
        count: countLocalEslintRules(),
      },
      stateOwnership: {
        useStateInComponents,
        useContextInComponents,
        storeImportsInHooks,
      },
      errorHandling: {
        tryCatchInComponents,
        errorBoundariesInComponents,
        errorBoundariesInSrc,
        consoleErrorInSrc,
      },
      inlineStyle: {
        jsxStyleObject,
        hardcodedFontSize,
        hardcodedBorderRadius,
        hardcodedBoxShadow,
        rawHexLiterals,
      },
      tests: {
        total: countTestCalls(),
      },
      bundleSize: {
        note: 'Run npm run build separately',
      },
    },
    stateScalars: {
      stateFileCount,
      multiSourceStateFiles,
    },
  }
}

function collectTypecheckCoverage() {
  const config = readJson(TS_CONFIG_PATH)
  const includePatterns = coerceArray(config?.include).length > 0 ? coerceArray(config.include) : ['src/lib/analyzeRequest.js']
  const excludePatterns = coerceArray(config?.exclude).map((entry) => `!${entry}`)
  const includeFiles = new Set(
    includePatterns.flatMap((pattern) =>
      globSync(pattern, {
        cwd: ROOT,
        absolute: true,
        nodir: true,
        withFileTypes: false,
        dot: false,
        ignore: excludePatterns,
      })
    )
  )

  const filesInScope = [...includeFiles].filter((file) => /\.(jsx?|tsx?)$/.test(file)).sort()
  let atTsCheckFiles = 0
  for (const file of filesInScope) {
    const source = safeRead(file)
    if (source && RE_TSCHECK_MARKER.test(source)) atTsCheckFiles += 1
  }

  return {
    filesInScope: filesInScope.length,
    atTsCheckFiles,
  }
}

function collectPanelLines() {
  const result = {}
  for (const fileName of PANEL_FILES) {
    const hits = globSync(`src/components/**/*/${fileName}`, {
      cwd: ROOT,
      absolute: true,
      nodir: true,
      withFileTypes: false,
    })
    const hit = hits[0]
    result[fileName] = hit ? countFileLines(hit) : 0
  }
  return result
}

function countLocalEslintRules() {
  const eslintConfigPath = path.join(ROOT, 'eslint.config.js')
  const source = safeRead(eslintConfigPath)
  if (!source) return 0

  const rulesBlock = extractRulesBlock(source)
  if (!rulesBlock) return 0

  const matches = rulesBlock.match(/['"]([^'"]+)['"]\s*:/gu) || []
  const keys = new Set(matches.map((entry) => entry.replace(/['"]|:\s*$/gu, '').trim()))

  let count = 0
  for (const key of keys) {
    if (key.includes('/') || builtinRules.has(key)) continue
    if (key.length > 0) count += 1
  }
  return count
}

function extractRulesBlock(source) {
  const start = source.indexOf('rules:')
  if (start < 0) return ''
  const afterStart = source.indexOf('{', start)
  if (afterStart < 0) return ''
  let braceDepth = 0
  let end = -1
  for (let i = afterStart; i < source.length; i += 1) {
    const ch = source[i]
    if (ch === '{') {
      braceDepth += 1
    } else if (ch === '}') {
      braceDepth -= 1
      if (braceDepth === 0) {
        end = i
        break
      }
    }
  }
  if (end < 0) return ''
  return source.slice(afterStart + 1, end)
}

function countErrorBoundaryUsages(source) {
  const body = source
    .split(/\r?\n/)
    .filter((line) => !RE_ERROR_BOUNDARY_IMPORT_LINE.test(line))
    .join('\n')
  return countMatches(RE_ERROR_BOUNDARY_USAGE, body)
}

function collectScopeFiles(patterns) {
  const files = new Set()
  for (const pattern of patterns) {
    for (const file of globSync(pattern, {
      cwd: ROOT,
      absolute: true,
      nodir: true,
      withFileTypes: false,
      ignore: ['**/node_modules/**', '**/dist/**'],
    })) {
      files.add(file)
    }
  }
  return [...files].sort()
}

function selectTargetFiles(scopeFiles, component) {
  if (!component) return scopeFiles
  return scopeFiles.filter((file) => {
    const fileName = path.basename(file)
    return fileName === component || file.endsWith(path.sep + component)
  })
}

function collectTypecheckFullErrors() {
  // Runs `npm run typecheck:full` and counts error lines.
  // Opt-in via --include-typecheck-full because tsc adds ~30s.
  const tsconfigPath = path.join(ROOT, 'tsconfig.checkjs.full.json')
  if (!existsSync(tsconfigPath)) {
    return { errorCount: null, note: 'tsconfig.checkjs.full.json missing' }
  }
  try {
    const output = execSync('npm run typecheck:full --silent', {
      cwd: ROOT,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
    })
    const errorCount = (output.match(/error TS[0-9]+/gu) || []).length
    return { errorCount, source: 'npm run typecheck:full' }
  } catch (err) {
    // npm run typecheck:full uses `|| true` so it should not throw, but be safe
    const stdout = (err && /** @type {{stdout?:string}} */ (err).stdout) || ''
    const stderr = (err && /** @type {{stderr?:string}} */ (err).stderr) || ''
    const merged = String(stdout) + String(stderr)
    const errorCount = (merged.match(/error TS[0-9]+/gu) || []).length
    return { errorCount, source: 'npm run typecheck:full', note: 'tsc exited non-zero' }
  }
}

function countTestCalls() {
  const testFiles = new Set()
  const patterns = [
    'src/**/*.{test,spec}.js',
    'src/**/*.{test,spec}.jsx',
    'src/**/*.{test,spec}.ts',
    'src/**/*.{test,spec}.tsx',
    'tests/**/*.{test,spec}.js',
    'tests/**/*.{test,spec}.jsx',
    'tests/**/*.{test,spec}.ts',
    'tests/**/*.{test,spec}.tsx',
  ]
  for (const pattern of patterns) {
    for (const file of globSync(pattern, {
      cwd: ROOT,
      absolute: true,
      nodir: true,
      withFileTypes: false,
    })) {
      testFiles.add(file)
    }
  }

  let total = 0
  for (const testFile of testFiles) {
    const source = safeRead(testFile)
    if (!source) continue
    total += countMatches(RE_IT, source)
  }
  return total
}

function computeComposite(metrics, stateScalars, scopeFileCount) {
  const filesInScope = scopeFileCount || metrics.typecheckCoverage.filesInScope || 0
  const tsCoverage = coveragePercent(metrics.typecheckCoverage.atTsCheckFiles, filesInScope)
  const typeScore = clamp01((tsCoverage / 100) * 10)

  const lintScore = metrics.eslintCustomRules.count > 0 ? 10 : 5

  const testPassRate = metrics.tests.total > 0 ? 1 : 0
  const testScore = clamp01(testPassRate * 10)

  const stateFiles = stateScalars.stateFileCount || 0
  const multiSourceStateFiles = stateScalars.multiSourceStateFiles || 0
  const stateRatio = stateFiles > 0 ? 1 - multiSourceStateFiles / stateFiles : 1
  const stateScore = clamp01(stateRatio * 10)

  const errorScore = clamp01(Math.min(10, metrics.errorHandling.errorBoundariesInSrc / 10))

  const weighted = typeScore * 0.25 + lintScore * 0.2 + testScore * 0.3 + stateScore * 0.15 + errorScore * 0.1
  return Number(weighted.toFixed(2))
}

function clamp01(value) {
  if (!Number.isFinite(value)) return 0
  if (value < 0) return 0
  if (value > 10) return 10
  return value
}

function coveragePercent(num, den) {
  if (den === 0) return 0
  return Number(((num / den) * 100).toFixed(2))
}

function countMatches(regex, source) {
  const matches = source.match(regex)
  return matches ? matches.length : 0
}

function countFileLines(filePath) {
  const source = safeRead(filePath)
  if (!source) return 0
  const lines = source.split(/\r?\n/)
  return source.endsWith('\n') ? Math.max(lines.length - 1, 0) : lines.length
}

function safeRead(filePath) {
  try {
    return readFileSync(filePath, 'utf8')
  } catch {
    return null
  }
}

function readJson(filePath) {
  const absolute = path.resolve(ROOT, filePath)
  if (!existsSync(absolute)) {
    throw new Error(`Input file not found: ${filePath}`)
  }
  const raw = safeRead(absolute)
  if (!raw) {
    throw new Error(`Cannot read file: ${filePath}`)
  }
  return JSON.parse(raw)
}

function parseArgs(argv) {
  const options = {
    mode: 'baseline',
    component: null,
    output: null,
    diffFiles: [],
    includeTypecheckFull: false,
  }
  const positional = []

  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index]
    if (arg === '--diff') {
      options.mode = 'diff'
      continue
    }
    if (arg.startsWith('--diff=')) {
      options.mode = 'diff'
      const value = arg.slice('--diff='.length)
      const parts = value.split(',').filter(Boolean)
      if (parts.length > 0) {
        options.diffFiles.push(...parts)
      }
      continue
    }
    if (arg.startsWith('--component=')) {
      options.component = arg.slice('--component='.length)
      continue
    }
    if (arg.startsWith('--output=')) {
      options.output = arg.slice('--output='.length)
      continue
    }
    if (arg === '--include-typecheck-full') {
      options.includeTypecheckFull = true
      continue
    }
    if (arg.startsWith('--')) {
      continue
    }
    positional.push(arg)
  }

  if (options.mode === 'diff') {
    if (options.diffFiles.length < 2 && positional.length >= 2) {
      options.diffFiles = [positional[0], positional[1]]
    }
    if (options.diffFiles.length !== 2) {
      throw new Error('Usage: node scripts/health-baseline.mjs --diff before.json after.json')
    }
    return options
  }

  if (positional.length > 0 && !options.component && !options.output) {
    const first = positional[0]
    if (first && !/\.json$/i.test(first)) {
      options.component = first
    }
  }
  return options
}

function renderDiff(before, after) {
  const beforeMetrics = before.metrics ? flattenNumeric(before.metrics) : {}
  const afterMetrics = after.metrics ? flattenNumeric(after.metrics) : {}
  const keys = [...new Set([...Object.keys(beforeMetrics), ...Object.keys(afterMetrics)])].sort((a, b) =>
    a.localeCompare(b)
  )

  const higherBetter = new Set(['typecheckCoverage.coveragePct', 'composite', 'eslintCustomRules.count'])

  const rows = []
  for (const key of keys) {
    const beforeValue = beforeMetrics[key] ?? 0
    const afterValue = afterMetrics[key] ?? 0
    const delta = Number((afterValue - beforeValue).toFixed(2))
    const icon = getDeltaIcon(beforeValue, afterValue, key, delta, higherBetter)
    rows.push(`| ${key} | ${beforeValue} | ${afterValue} | ${delta} ${icon} |`)
  }

  const header = [
    '| Metric | Before | After | Delta |',
    '|---|---|---|---|',
    ...rows,
  ].join('\n')
  console.log(header)
}

function flattenNumeric(value, prefix = '') {
  if (value == null) return {}
  if (typeof value === 'number' && Number.isFinite(value)) {
    return { [prefix.replace(/\.$/u, '')]: value }
  }
  if (typeof value !== 'object') return {}
  const out = {}
  for (const [key, child] of Object.entries(value)) {
    if (key.startsWith('_')) continue
    const childPrefix = prefix ? `${prefix}.${key}` : key
    const flat = flattenNumeric(child, childPrefix)
    for (const [k, v] of Object.entries(flat)) out[k] = v
  }
  return out
}

function getDeltaIcon(beforeValue, afterValue, key, delta, higherBetter) {
  if (delta === 0) return '➖'
  const improveWhenHigher = higherBetter.has(key) || key === 'composite'
  const improved = improveWhenHigher ? afterValue > beforeValue : afterValue < beforeValue
  return improved ? '✅' : '⚠️'
}

function coerceArray(value) {
  if (!value) return []
  if (Array.isArray(value)) return value.map((entry) => String(entry).trim()).filter(Boolean)
  return [String(value).trim()].filter(Boolean)
}
