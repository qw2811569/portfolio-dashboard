#!/usr/bin/env node
// @ts-check

/**
 * Semantic-class gate for Chips page names and the legacy `research` navigation key.
 *
 * The production panel behind that key is Chips. User-facing navigation copy
 * must therefore come from CHIPS_NAV_LABEL instead of reviving the retired
 * 「深度研究」name. Page-name literals are also scanned independently of consumers.
 *
 * This is intentionally narrower than a global ban on 「深度研究」: the app
 * still has genuine research artifacts and accuracy-resource copy. The gate
 * protects routing/navigation claims and carries one exact, count-bounded
 * exception for that distinct accuracy-resource label.
 */

import { readFileSync, readdirSync, statSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { join, relative, sep } from 'node:path'
import ts from 'typescript'

export const CANONICAL_FILE = 'src/lib/navigationTabs.js'

export const CANONICAL_CONSUMERS = Object.freeze([
  'src/components/Header.jsx',
  'src/components/AppPanels.jsx',
  'src/components/chips/ChipsPanel.jsx',
  'src/components/AppShellFrame.jsx',
  'src/components/reports/DailyReadyMetaDisclosure.jsx',
  'src/hooks/useCmdK.js',
])

export const STALE_NAVIGATION_PATTERNS = Object.freeze([
  Object.freeze({
    id: 'daily-deep-research-cta',
    pattern: /前往深度研究/gu,
  }),
  Object.freeze({
    id: 'deep-research-command',
    pattern: /打開研究頁/gu,
  }),
  Object.freeze({
    id: 'deep-research-command-subtitle',
    pattern: /切到深度研究/gu,
  }),
  Object.freeze({
    id: 'legacy-research-item-label',
    pattern: /\b(?:key|k)\s*:\s*['"]research['"][\s\S]{0,180}?\blabel\s*:\s*['"]深度研究['"]/gu,
  }),
  Object.freeze({
    id: 'research-route-label',
    pattern: /\bresearch\s*:\s*['"]深度研究['"]/gu,
  }),
])

export const ALLOWED_OCCURRENCES = Object.freeze([
  Object.freeze({
    file: 'src/lib/accuracyGateUi.js',
    patternId: 'research-route-label',
    anchor: "research: '深度研究',",
    count: 1,
    justification:
      'Distinct accuracy-resource name for the genuine research gate; it does not navigate to the Chips panel.',
  }),
])

// #884 / CHIPS LOCK contract 0: scan every production JS/JSX/TS/TSX/MJS/CJS
// under src, including future files without a canonical import. JSON data, tests,
// mocks and comments are excluded. Decoded string literals, individual template
// quasis (including interpolated templates), and trimmed JSX text are inspected.
// This is a static copy tripwire: it does not evaluate concatenation, arbitrary
// expressions, external data, CSS content or runtime-generated text.
const SOURCE_FILE_PATTERN = /\.(?:[cm]?js|jsx|ts|tsx)$/u
export const DOMAIN_ALLOWED_OCCURRENCES = Object.freeze([
  Object.freeze({
    file: 'src/lib/analysisFramework.js',
    patternId: 'legacy-page-name',
    scope: 'selectAnalysisFramework',
    anchor: "sections: ['基本面', '技術面', '籌碼面', '事件催化'],",
    count: 1,
    justification: 'Balanced analysis framework section, not a page destination.',
  }),
  Object.freeze({
    file: 'src/lib/analysisFramework.js',
    patternId: 'legacy-page-name',
    scope: 'formatFrameworkSections',
    anchor: "if (section === '法人動向' || section === '籌碼面') {",
    count: 1,
    justification: 'Analysis section dispatch matching the balanced framework term.',
  }),
  Object.freeze({
    file: 'src/lib/fixedMarketNote.js',
    patternId: 'hardcoded-canonical-label',
    scope: 'buildFixedMarketNote',
    anchor: '? `${chipsMd} 籌碼`',
    count: 1,
    justification: 'Names the dated chip data used in the closing note, not a page destination.',
  }),
  Object.freeze({
    file: 'src/lib/fixedMarketNote.js',
    patternId: 'hardcoded-canonical-label',
    scope: 'buildFixedMarketNote',
    anchor: "'籌碼',",
    count: 1,
    justification: 'Column heading for the chip verdict in the closing note table.',
  }),
])
const ALL_ALLOWED_OCCURRENCES = [...ALLOWED_OCCURRENCES, ...DOMAIN_ALLOWED_OCCURRENCES]

function collectPageNameOccurrences(file, source) {
  const occurrences = []
  const tree = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true)
  function visit(node) {
    if (
      ts.isStringLiteral(node) ||
      ts.isNoSubstitutionTemplateLiteral(node) ||
      ts.isTemplateHead(node) ||
      ts.isTemplateMiddle(node) ||
      ts.isTemplateTail(node) ||
      ts.isJsxText(node)
    ) {
      const text = node.text.trim()
      const patternId = text.includes('籌碼面')
        ? 'legacy-page-name'
        : file !== CANONICAL_FILE && /^籌碼(?:\s*·)?$/u.test(text)
          ? 'hardcoded-canonical-label'
          : null
      if (patternId) {
        const index = node.getStart(tree)
        let owner = node.parent
        while (owner && !ts.isFunctionDeclaration(owner)) owner = owner.parent
        occurrences.push({
          file,
          patternId,
          line: lineNumberAt(source, index),
          anchor: lineAnchorAt(source, index),
          matched: node.text,
          scope: owner?.name?.text || '',
        })
      }
    }
    ts.forEachChild(node, visit)
  }
  visit(tree)
  return occurrences
}

function toPosix(path) {
  return path.split(sep).join('/')
}

function walkSourceFiles(directory) {
  const files = []
  for (const name of readdirSync(directory)) {
    const absolutePath = join(directory, name)
    const stats = statSync(absolutePath)
    if (stats.isDirectory()) {
      if (name === '__mocks__' || name === '__tests__') continue
      files.push(...walkSourceFiles(absolutePath))
    } else if (
      SOURCE_FILE_PATTERN.test(name) &&
      !/\.(?:test|spec)\.(?:[cm]?js|jsx|ts|tsx)$/u.test(name)
    ) {
      files.push(absolutePath)
    }
  }
  return files
}

function lineNumberAt(source, index) {
  return source.slice(0, index).split('\n').length
}

function lineAnchorAt(source, index) {
  const lineStart = source.lastIndexOf('\n', Math.max(0, index - 1)) + 1
  const lineEnd = source.indexOf('\n', index)
  return source.slice(lineStart, lineEnd < 0 ? source.length : lineEnd).trim()
}

function occurrenceKey({ file, patternId, anchor, scope = '' }) {
  return JSON.stringify([file, patternId, anchor, scope])
}

function collectStaleOccurrences(file, source) {
  const occurrences = []
  for (const { id, pattern } of STALE_NAVIGATION_PATTERNS) {
    const matcher = new RegExp(pattern.source, pattern.flags)
    for (const match of source.matchAll(matcher)) {
      const index = match.index ?? 0
      occurrences.push({
        file,
        patternId: id,
        line: lineNumberAt(source, index),
        anchor: lineAnchorAt(source, index),
        matched: match[0],
      })
    }
  }
  return occurrences
}

function consumeAllowedOccurrences(occurrences) {
  const allowedByKey = new Map(
    ALL_ALLOWED_OCCURRENCES.map((entry) => [occurrenceKey(entry), entry.count])
  )
  const consumedByKey = new Map()
  const violations = []

  for (const occurrence of occurrences) {
    const key = occurrenceKey(occurrence)
    const consumed = consumedByKey.get(key) || 0
    const allowed = allowedByKey.get(key) || 0
    if (consumed < allowed) {
      consumedByKey.set(key, consumed + 1)
    } else {
      violations.push({
        ...occurrence,
        kind: ['legacy-page-name', 'hardcoded-canonical-label'].includes(occurrence.patternId)
          ? occurrence.patternId
          : 'stale-navigation-copy',
        message: `stale Chips navigation copy matched ${occurrence.patternId}`,
      })
    }
  }

  return { consumedByKey, violations }
}

function importsCanonicalLabel(source) {
  const importPattern = /import\s*\{([^}]*)\}\s*from\s*['"][^'"]*navigationTabs\.js['"]/gu
  for (const match of source.matchAll(importPattern)) {
    const names = match[1]
      .split(',')
      .map((name) => name.trim().split(/\s+as\s+/u)[0])
      .filter(Boolean)
    if (names.includes('CHIPS_NAV_LABEL')) return true
  }
  return false
}

function canonicalReferenceCount(source) {
  return source.match(/\bCHIPS_NAV_LABEL\b/gu)?.length || 0
}

/**
 * 識別字有沒有在「自己的 export 宣告」以外被用到。
 *
 * 只數出現次數的話，把 label 硬寫回去、同時在註解裡多提一次 CHIPS_NAV_LABEL
 * 就能湊到門檻——註解不是證據（`feedback_comments_are_not_evidence_in_gate_windows`）。
 * 所以先把宣告那行與所有註解拿掉，再看剩下的內容還有沒有它。
 */
function isConsumedOutsideItsDeclaration(source) {
  const withoutDeclaration = source.replace(
    /export\s+const\s+CHIPS_NAV_LABEL\s*=\s*['"][^'"]*['"]/u,
    ''
  )
  const withoutComments = withoutDeclaration
    .replace(/\/\*[\s\S]*?\*\//gu, '')
    .replace(/(^|[^:])\/\/.*$/gmu, '$1')
  return /\bCHIPS_NAV_LABEL\b/u.test(withoutComments)
}

/**
 * @param {string} file repo-relative POSIX path
 * @param {string} source
 */
export function analyzeNavigationSource(file, source) {
  const normalizedFile = toPosix(file)
  const stale = consumeAllowedOccurrences([
    ...collectStaleOccurrences(normalizedFile, source),
    ...collectPageNameOccurrences(normalizedFile, source),
  ])
  const violations = [...stale.violations]

  if (normalizedFile === CANONICAL_FILE) {
    if (!/export\s+const\s+CHIPS_NAV_LABEL\s*=\s*['"]籌碼['"]/u.test(source)) {
      violations.push({
        file: normalizedFile,
        kind: 'canonical-label',
        line: 1,
        anchor: '',
        message: "CHIPS_NAV_LABEL must remain the canonical external label '籌碼'",
      })
    }
    // 舊版寫 `< 3`：export 宣告 + flat builder + grouped builder。`buildGroupedPortfolioTabs`
    // 已依 owner D5 刪除，那個 3 就變成一個沒人說得出理由的魔術數字（而且下一個
    // consumer 進來又要改一次）。改成語意判準：識別字必須在**它自己的 export 宣告
    // 以外**至少出現一次，否則等於宣告了一個沒人用的常數，而分頁 label 是硬寫的。
    if (!isConsumedOutsideItsDeclaration(source)) {
      violations.push({
        file: normalizedFile,
        kind: 'canonical-usage',
        line: 1,
        anchor: '',
        message: 'navigation must consume CHIPS_NAV_LABEL, not hardcode the label',
      })
    }
  }

  if (CANONICAL_CONSUMERS.includes(normalizedFile)) {
    if (!importsCanonicalLabel(source)) {
      violations.push({
        file: normalizedFile,
        kind: 'missing-canonical-import',
        line: 1,
        anchor: '',
        message: 'known Chips navigation surface must import CHIPS_NAV_LABEL',
      })
    }
    if (canonicalReferenceCount(source) < 2) {
      violations.push({
        file: normalizedFile,
        kind: 'unused-canonical-label',
        line: 1,
        anchor: '',
        message: 'known Chips navigation surface must render from CHIPS_NAV_LABEL',
      })
    }
  }

  return { allowedMatches: stale.consumedByKey, violations }
}

export function scanStaleChipsNavigationCopy(root = process.cwd()) {
  const srcRoot = join(root, 'src')
  const violations = []
  const allowedCounts = new Map()
  const presentFiles = new Set()

  for (const absoluteFile of walkSourceFiles(srcRoot)) {
    const file = toPosix(relative(root, absoluteFile))
    presentFiles.add(file)
    const result = analyzeNavigationSource(file, readFileSync(absoluteFile, 'utf8'))
    violations.push(...result.violations)
    for (const [key, count] of result.allowedMatches) {
      allowedCounts.set(key, (allowedCounts.get(key) || 0) + count)
    }
  }

  for (const file of [CANONICAL_FILE, ...CANONICAL_CONSUMERS]) {
    if (!presentFiles.has(file)) {
      violations.push({
        file,
        kind: 'missing-contracted-file',
        line: 1,
        anchor: '',
        message: 'contracted Chips navigation source file is missing',
      })
    }
  }

  for (const entry of ALL_ALLOWED_OCCURRENCES) {
    const actual = allowedCounts.get(occurrenceKey(entry)) || 0
    if (actual !== entry.count) {
      violations.push({
        file: entry.file,
        kind: 'stale-allowance',
        line: 1,
        anchor: entry.anchor,
        message: `reviewed distinct occurrence count changed: expected ${entry.count}, received ${actual}`,
      })
    }
  }

  return violations.sort(
    (a, b) => a.file.localeCompare(b.file) || a.line - b.line || a.kind.localeCompare(b.kind)
  )
}

function main() {
  const violations = scanStaleChipsNavigationCopy()
  if (violations.length === 0) {
    console.log(
      `[chips-navigation-copy] OK · ${CANONICAL_CONSUMERS.length} contracted surfaces consume CHIPS_NAV_LABEL; src static page-name scan passed (see documented syntax limits).`
    )
    return
  }

  console.error(`[chips-navigation-copy] FAILED · ${violations.length} violation(s):`)
  for (const violation of violations) {
    console.error(
      `- ${violation.file}:${violation.line} [${violation.kind}] ${violation.message}${
        violation.anchor ? `\n  ${violation.anchor}` : ''
      }`
    )
  }
  process.exitCode = 1
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  main()
}
