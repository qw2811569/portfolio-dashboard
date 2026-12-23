// @vitest-environment node
// Supplement 7 (PD-62): ensure build-pd-release's overlay work copy contains
// every in-repo file outside src/, api/, public/, config/ that frontend entries
// and vite.config reference (including json, export ... from, literal import()).

import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import ts from 'typescript'
import { afterEach, describe, expect, it } from 'vitest'

import { prepareOverlayWorkCopy } from '../../scripts/build-pd-release.mjs'

const REPO = process.cwd()
const CODE_EXTS = ['.js', '.jsx', '.mjs', '.cjs', '.ts', '.tsx', '.mts', '.cts']
const RESOLVE_EXTS = [...CODE_EXTS, '.json']
const VITE_CONFIG_CANDIDATES = [
  'vite.config.js',
  'vite.config.mjs',
  'vite.config.cjs',
  'vite.config.ts',
  'vite.config.mts',
  'vite.config.cts',
]
const WORK_COPY_DIR_PREFIXES = ['src/', 'api/', 'public/', 'config/']

const cleanups = []
afterEach(() => {
  for (const dir of cleanups.splice(0).reverse()) {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

function makeTempDir(prefix) {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), prefix)))
  cleanups.push(dir)
  return dir
}

function writeFile(filePath, content) {
  fs.mkdirSync(path.dirname(filePath), { recursive: true })
  fs.writeFileSync(filePath, content, 'utf8')
}

function toPosix(relPath) {
  return relPath.split(path.sep).join('/')
}

function isInsideRoot(rootDir, targetPath) {
  const rel = path.relative(rootDir, targetPath)
  return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel))
}

function isRegularFile(filePath) {
  try {
    return fs.statSync(filePath).isFile()
  } catch {
    return false
  }
}

function isCodeFile(filePath) {
  return CODE_EXTS.includes(path.extname(filePath).toLowerCase())
}

function scriptKindFor(filePath) {
  const ext = path.extname(filePath).toLowerCase()
  if (ext === '.tsx') return ts.ScriptKind.TSX
  if (ext === '.ts' || ext === '.mts' || ext === '.cts') return ts.ScriptKind.TS
  if (ext === '.jsx') return ts.ScriptKind.JSX
  return ts.ScriptKind.JS
}

function stripHtmlComments(html) {
  return html.replace(/<!--[\s\S]*?-->/gu, '')
}

function extractHtmlModuleEntries(repoRoot) {
  const indexPath = path.join(repoRoot, 'index.html')
  const html = stripHtmlComments(fs.readFileSync(indexPath, 'utf8'))
  const entries = []
  const scriptTagRe = /<script\b([^>]*)>/giu
  const attrRe = /([^\s=/>]+)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+))/gu
  for (const match of html.matchAll(scriptTagRe)) {
    const attrs = new Map()
    for (const attrMatch of match[1].matchAll(attrRe)) {
      const name = attrMatch[1].toLowerCase()
      const value = attrMatch[2] ?? attrMatch[3] ?? attrMatch[4] ?? ''
      attrs.set(name, value)
    }
    if (attrs.get('type')?.toLowerCase() !== 'module') continue
    const rawSrc = attrs.get('src')
    if (!rawSrc) continue
    if (/^(?:[a-z][a-z0-9+.-]*:)?\/\//iu.test(rawSrc)) continue
    const cleanSrc = rawSrc.split(/[?#]/u)[0]
    const absTarget = cleanSrc.startsWith('/')
      ? path.resolve(repoRoot, cleanSrc.slice(1))
      : path.resolve(repoRoot, cleanSrc)
    if (!isInsideRoot(repoRoot, absTarget) || !isRegularFile(absTarget)) continue
    entries.push(toPosix(path.relative(repoRoot, absTarget)))
  }
  return entries
}

function findViteConfigEntries(repoRoot) {
  return VITE_CONFIG_CANDIDATES.filter((rel) => isRegularFile(path.join(repoRoot, rel)))
}

function isImportMetaUrl(node) {
  return (
    ts.isPropertyAccessExpression(node) &&
    node.name.text === 'url' &&
    ts.isMetaProperty(node.expression) &&
    node.expression.keywordToken === ts.SyntaxKind.ImportKeyword
  )
}

function isUrlOfImportMeta(node) {
  return (
    ts.isNewExpression(node) &&
    ts.isIdentifier(node.expression) &&
    node.expression.text === 'URL' &&
    Boolean(node.arguments && node.arguments.length >= 2) &&
    isImportMetaUrl(node.arguments[1])
  )
}

function isTypeOnlyModuleEdge(node) {
  if (ts.isExportDeclaration(node)) {
    if (node.isTypeOnly) return true
    const clause = node.exportClause
    return Boolean(
      clause &&
      ts.isNamedExports(clause) &&
      clause.elements.length > 0 &&
      clause.elements.every((el) => el.isTypeOnly)
    )
  }
  if (!ts.isImportDeclaration(node) || !node.importClause) return false
  const clause = node.importClause
  if (clause.isTypeOnly) return true
  const named = clause.namedBindings
  return Boolean(
    !clause.name &&
    named &&
    ts.isNamedImports(named) &&
    named.elements.length > 0 &&
    named.elements.every((el) => el.isTypeOnly)
  )
}

function extractLocalSpecifiers(filePath, sourceText) {
  const sourceFile = ts.createSourceFile(
    filePath,
    sourceText,
    ts.ScriptTarget.Latest,
    true,
    scriptKindFor(filePath)
  )
  if (sourceFile.parseDiagnostics.length > 0) {
    const messages = sourceFile.parseDiagnostics.map((d) =>
      ts.flattenDiagnosticMessageText(d.messageText, '\n')
    )
    throw new Error(`Cannot parse ${filePath}:\n${messages.join('\n')}`)
  }

  const specifiers = []
  const visit = (node) => {
    if (
      (ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) &&
      node.moduleSpecifier &&
      ts.isStringLiteralLike(node.moduleSpecifier)
    ) {
      if (!isTypeOnlyModuleEdge(node)) {
        specifiers.push(node.moduleSpecifier.text)
      }
      return
    }
    if (
      ts.isCallExpression(node) &&
      node.expression.kind === ts.SyntaxKind.ImportKeyword &&
      node.arguments[0] &&
      ts.isStringLiteralLike(node.arguments[0])
    ) {
      specifiers.push(node.arguments[0].text)
    } else if (
      ts.isCallExpression(node) &&
      ts.isIdentifier(node.expression) &&
      node.expression.text === 'require' &&
      node.arguments[0] &&
      ts.isStringLiteralLike(node.arguments[0])
    ) {
      specifiers.push(node.arguments[0].text)
    } else if (isUrlOfImportMeta(node) && ts.isStringLiteralLike(node.arguments[0])) {
      specifiers.push(node.arguments[0].text)
    } else if (
      ts.isNewExpression(node) &&
      ts.isIdentifier(node.expression) &&
      /^(?:Shared)?Worker$/u.test(node.expression.text) &&
      node.arguments &&
      node.arguments[0]
    ) {
      const target = node.arguments[0]
      if (ts.isStringLiteralLike(target)) {
        specifiers.push(target.text)
      } else if (isUrlOfImportMeta(target) && ts.isStringLiteralLike(target.arguments[0])) {
        specifiers.push(target.arguments[0].text)
        return
      }
    }
    ts.forEachChild(node, visit)
  }

  visit(sourceFile)
  return specifiers
}

function isLocalSpecifier(specifier) {
  return (
    specifier === '.' ||
    specifier === '..' ||
    specifier.startsWith('./') ||
    specifier.startsWith('../') ||
    (specifier.startsWith('/') && !specifier.startsWith('//'))
  )
}

function resolveRepoImport(fromFile, rawSpecifier, repoRoot) {
  const cleanSpec = rawSpecifier.replace(/[?#].*$/u, '')
  if (!isLocalSpecifier(cleanSpec)) return { kind: 'external', target: null }

  const basePath = cleanSpec.startsWith('/')
    ? path.resolve(repoRoot, cleanSpec.slice(1))
    : path.resolve(path.dirname(fromFile), cleanSpec)

  if (!isInsideRoot(repoRoot, basePath)) return { kind: 'outside-repo', target: null }
  const relBase = toPosix(path.relative(repoRoot, basePath))
  if (relBase === 'node_modules' || relBase.startsWith('node_modules/')) {
    return { kind: 'external', target: null }
  }

  const candidates = [
    basePath,
    ...RESOLVE_EXTS.map((ext) => `${basePath}${ext}`),
    ...RESOLVE_EXTS.map((ext) => path.join(basePath, `index${ext}`)),
  ]
  for (const candidate of candidates) {
    if (!isInsideRoot(repoRoot, candidate)) continue
    if (isRegularFile(candidate)) return { kind: 'resolved', target: candidate }
  }
  return { kind: 'unresolved', target: null }
}

function collectReachableRepoDependencies(repoRoot, entryRelPaths) {
  const absRoot = path.resolve(repoRoot)
  /** @type {Map<string, Set<string>>} */
  const dependencies = new Map()
  /** @type {string[]} */
  const unresolved = []
  const visited = new Set()
  const queue = entryRelPaths.map((rel) => path.resolve(absRoot, rel))

  const recordDependency = (targetRel, fromRel) => {
    if (!dependencies.has(targetRel)) dependencies.set(targetRel, new Set())
    dependencies.get(targetRel).add(fromRel)
  }

  while (queue.length > 0) {
    const currentFile = queue.shift()
    if (!currentFile || visited.has(currentFile)) continue
    visited.add(currentFile)

    if (!isCodeFile(currentFile)) continue
    const fromRel = toPosix(path.relative(absRoot, currentFile))
    const specifiers = extractLocalSpecifiers(currentFile, fs.readFileSync(currentFile, 'utf8'))

    for (const spec of specifiers) {
      const result = resolveRepoImport(currentFile, spec, absRoot)
      if (result.kind === 'unresolved') {
        unresolved.push(`${fromRel} -> ${spec}`)
        continue
      }
      if (result.kind !== 'resolved' || !result.target) continue
      const targetRel = toPosix(path.relative(absRoot, result.target))
      recordDependency(targetRel, fromRel)
      if (isCodeFile(result.target) && !visited.has(result.target)) {
        queue.push(result.target)
      }
    }
  }

  return { dependencies, unresolved }
}

function findMissingExternalDependencies(repoRoot, workCopyDir) {
  const entries = [...extractHtmlModuleEntries(repoRoot), ...findViteConfigEntries(repoRoot)]
  const { dependencies, unresolved } = collectReachableRepoDependencies(repoRoot, entries)
  const outsideFourDirs = [...dependencies.keys()]
    .filter(
      (rel) =>
        !rel.startsWith('node_modules/') &&
        !WORK_COPY_DIR_PREFIXES.some((prefix) => rel.startsWith(prefix))
    )
    .sort()

  const missing = []
  for (const rel of outsideFourDirs) {
    const dstPath = path.join(workCopyDir, rel)
    if (!isRegularFile(dstPath)) {
      const importers = [...dependencies.get(rel)].sort().join(', ')
      missing.push(`${importers} -> ${rel}`)
    }
  }
  return { entries, outsideFourDirs, unresolved, missing }
}

describe('build-pd-release：打包複本涵蓋前端與 vite.config 相依的外部庫內檔案', () => {
  it('真實 repo 的 overlay work copy 包含所有四個複製資料夾以外的前端與 vite.config 相依檔案', () => {
    const workCopyDir = prepareOverlayWorkCopy(REPO, { fileRenames: [] }, { skipBuild: false })
    cleanups.push(workCopyDir)

    const { entries, outsideFourDirs, unresolved, missing } = findMissingExternalDependencies(
      REPO,
      workCopyDir
    )

    expect(entries).toContain('src/main.jsx')
    expect(entries).toContain('vite.config.js')
    expect(unresolved).toEqual([])
    expect(outsideFourDirs.length).toBeGreaterThan(0)
    expect(missing).toEqual([])
  })

  it('合成 repo：靜態 json import、export ... from、動態 import() 與 vite.config 相依外部檔缺失時皆會被攔下', () => {
    const root = makeTempDir('pd-workcopy-synth-')
    writeFile(
      path.join(root, 'index.html'),
      '<!doctype html><script src="/src/main.jsx" type="module"></script>\n'
    )
    writeFile(path.join(root, 'package.json'), '{"name":"synth","type":"module"}\n')
    writeFile(
      path.join(root, 'vite.config.js'),
      "import helper from './scripts/vite-helper.mjs'\nexport default { helper }\n"
    )
    writeFile(path.join(root, 'scripts', 'vite-helper.mjs'), 'export default 1\n')
    writeFile(path.join(root, 'scripts', 'data', 'names.json'), '{"a":1}\n')
    writeFile(path.join(root, 'scripts', 'shared', 'reexported.mjs'), 'export const r = 2\n')
    writeFile(path.join(root, 'scripts', 'shared', 'lazy.mjs'), 'export const l = 3\n')
    writeFile(
      path.join(root, 'src', 'main.jsx'),
      [
        "import names from '../scripts/data/names.json' with { type: 'json' }",
        "export { r } from '../scripts/shared/reexported.mjs'",
        "export const load = () => import('../scripts/shared/lazy.mjs')",
        'export const value = names.a',
      ].join('\n')
    )

    const workCopyDir = prepareOverlayWorkCopy(root, { fileRenames: [] }, { skipBuild: false })
    cleanups.push(workCopyDir)

    const { unresolved, missing } = findMissingExternalDependencies(root, workCopyDir)
    expect(unresolved).toEqual([])
    expect(missing).toEqual([
      'src/main.jsx -> scripts/data/names.json',
      'src/main.jsx -> scripts/shared/lazy.mjs',
      'src/main.jsx -> scripts/shared/reexported.mjs',
      'vite.config.js -> scripts/vite-helper.mjs',
    ])
  })
})
