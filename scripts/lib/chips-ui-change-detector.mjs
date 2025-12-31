import { execFileSync } from 'node:child_process'
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs'
import { dirname, extname, join, relative, resolve, sep } from 'node:path'
import ts from 'typescript'

const CHIPS_CSS_PATH = 'src/index.css'
const CHIPS_CSS_START = '/* ── chips page (籌碼)'
const CHIPS_CSS_END = '/* Holdings generation-CAS conflict'
const CHIPS_COMPONENT_ROOT = 'src/components/chips'
const SOURCE_EXTENSIONS = Object.freeze(['.js', '.jsx', '.mjs', '.cjs', '.ts', '.tsx'])

/**
 * Detector semantics:
 * - direct changes under src/components/chips/** or tests/components/chips/** count;
 * - edits inside the delimited chips block in src/index.css count;
 * - any changed repo source module counts when it is in the current static
 *   import/export/require closure of a chips component.
 *
 * The dependency rule catches chips UI logic extracted anywhere under src/**
 * without making unrelated source edits trigger B13b.
 */
export const CHIPS_UI_DETECTOR_KNOWN_GAPS = Object.freeze([
  Object.freeze({
    id: 'D1',
    summary:
      'Computed module specifiers and unconfigured custom import aliases are not yet resolved or rejected fail-closed by the static chips dependency closure.',
  }),
])

function runGit(args, cwd) {
  return execFileSync('git', ['-c', 'core.quotePath=false', ...args], {
    cwd,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
  }).trim()
}

function normalizeBaseRef(rawBaseRef) {
  if (
    rawBaseRef.startsWith('origin/') ||
    rawBaseRef.startsWith('refs/') ||
    rawBaseRef === 'HEAD' ||
    /^[0-9a-f]{7,40}$/iu.test(rawBaseRef)
  ) {
    return rawBaseRef
  }
  return `origin/${rawBaseRef}`
}

export function resolveChipsGateBaseRef(
  cwd = process.cwd(),
  rawBaseRef = process.env.CHIPS_LOCK_BASE_REF || process.env.GITHUB_BASE_REF || 'origin/main'
) {
  const baseRef = normalizeBaseRef(rawBaseRef)

  try {
    runGit(['rev-parse', '--verify', `${baseRef}^{commit}`], cwd)
  } catch {
    throw new Error(
      `[chips-ui-change-detector] cannot resolve base ref ${JSON.stringify(
        baseRef
      )}; fetch it or set CHIPS_LOCK_BASE_REF to a commit/ref`
    )
  }

  return baseRef
}

function changedPaths(args, cwd) {
  const output = runGit(['diff', '--no-ext-diff', '--no-renames', '--name-only', ...args], cwd)
  return output ? output.split('\n') : []
}

function untrackedPaths(cwd) {
  const output = runGit(['ls-files', '--others', '--exclude-standard'], cwd)
  return output ? output.split('\n') : []
}

function readGitFile(ref, file, cwd) {
  try {
    return runGit(['show', `${ref}:${file}`], cwd)
  } catch {
    return null
  }
}

function readWorkingFile(file, cwd) {
  try {
    return readFileSync(resolve(cwd, file), 'utf8')
  } catch {
    return null
  }
}

function toPosix(file) {
  return file.split(sep).join('/')
}

function listSourceFiles(directory) {
  try {
    return readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
      const absolute = join(directory, entry.name)
      if (entry.isDirectory()) return listSourceFiles(absolute)
      return SOURCE_EXTENSIONS.includes(extname(entry.name)) ? [absolute] : []
    })
  } catch {
    return []
  }
}

function scriptKind(file) {
  if (file.endsWith('.jsx') || file.endsWith('.tsx')) return ts.ScriptKind.TSX
  if (file.endsWith('.js') || file.endsWith('.mjs') || file.endsWith('.cjs')) {
    return ts.ScriptKind.JS
  }
  return ts.ScriptKind.TS
}

function literalModuleSpecifiers(file, source) {
  const sourceFile = ts.createSourceFile(
    file,
    source,
    ts.ScriptTarget.Latest,
    true,
    scriptKind(file)
  )
  const specifiers = new Set()

  function addLiteral(node) {
    if (node && (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node))) {
      specifiers.add(node.text)
    }
  }

  function visit(node) {
    if (ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) {
      addLiteral(node.moduleSpecifier)
    } else if (ts.isCallExpression(node) && node.arguments.length > 0) {
      if (
        node.expression.kind === ts.SyntaxKind.ImportKeyword ||
        (ts.isIdentifier(node.expression) && node.expression.text === 'require')
      ) {
        addLiteral(node.arguments[0])
      }
    }
    ts.forEachChild(node, visit)
  }

  visit(sourceFile)
  return [...specifiers]
}

function importCandidates(importer, specifier, cwd) {
  let base
  if (specifier.startsWith('.')) {
    base = resolve(dirname(importer), specifier)
  } else if (specifier.startsWith('@/')) {
    base = resolve(cwd, 'src', specifier.slice(2))
  } else if (specifier.startsWith('src/')) {
    base = resolve(cwd, specifier)
  } else {
    return []
  }

  if (extname(base)) return [base]
  return [
    base,
    ...SOURCE_EXTENSIONS.map((extension) => `${base}${extension}`),
    ...SOURCE_EXTENSIONS.map((extension) => join(base, `index${extension}`)),
  ]
}

function existingSourceCandidate(candidates) {
  return candidates.find((candidate) => {
    try {
      return existsSync(candidate) && statSync(candidate).isFile()
    } catch {
      return false
    }
  })
}

function isRepoSource(file, cwd) {
  const path = toPosix(relative(cwd, file))
  return path.startsWith('src/') && !path.includes('/../') && !path.startsWith('../')
}

/**
 * Return every repo source module statically reachable from chips components.
 * Missing literal imports are retained as possible paths so deleting a reachable
 * module cannot blind the detector merely because it no longer exists on disk.
 */
export function collectChipsUiDependencyPaths(cwd = process.cwd()) {
  const queue = listSourceFiles(resolve(cwd, CHIPS_COMPONENT_ROOT))
  const visited = new Set()
  const dependencyPaths = new Set()

  while (queue.length > 0) {
    const absoluteFile = queue.shift()
    const file = toPosix(relative(cwd, absoluteFile))
    if (visited.has(file)) continue
    visited.add(file)

    let source
    try {
      source = readFileSync(absoluteFile, 'utf8')
    } catch {
      continue
    }

    for (const specifier of literalModuleSpecifiers(file, source)) {
      const candidates = importCandidates(absoluteFile, specifier, cwd)
      const repoCandidates = candidates.filter((candidate) => isRepoSource(candidate, cwd))
      const existing = existingSourceCandidate(repoCandidates)
      if (existing) {
        dependencyPaths.add(toPosix(relative(cwd, existing)))
        queue.push(existing)
        continue
      }
      for (const candidate of repoCandidates) {
        dependencyPaths.add(toPosix(relative(cwd, candidate)))
      }
    }
  }

  return [...dependencyPaths].sort()
}

function chipsCssRange(source) {
  if (source === null) return null
  const lines = source.split(/\r?\n/u)
  const startIndex = lines.findIndex((line) => line.includes(CHIPS_CSS_START))
  const endIndex = lines.findIndex(
    (line, index) => index > startIndex && line.includes(CHIPS_CSS_END)
  )
  if (startIndex === -1 || endIndex === -1) return null
  return { start: startIndex + 1, end: endIndex }
}

function overlaps(range, start, count) {
  if (!range || count === 0) return false
  const end = start + count - 1
  return start <= range.end && end >= range.start
}

function diffTouchesChipsCss({ diffArgs, oldSource, newSource, cwd }) {
  const diff = runGit(
    ['diff', '--no-ext-diff', '--no-renames', '--unified=0', ...diffArgs, '--', CHIPS_CSS_PATH],
    cwd
  )
  if (!diff) return false

  const oldRange = chipsCssRange(oldSource)
  const newRange = chipsCssRange(newSource)

  // If a boundary marker was removed or malformed, treat any index.css change
  // conservatively as a chips-surface change. Otherwise a marker edit could
  // blind this detector to the rules it is meant to protect.
  if (!oldRange || !newRange) return true

  const hunkPattern =
    /^@@ -(?<oldStart>\d+)(?:,(?<oldCount>\d+))? \+(?<newStart>\d+)(?:,(?<newCount>\d+))? @@/gmu
  for (const match of diff.matchAll(hunkPattern)) {
    const oldStart = Number(match.groups.oldStart)
    const oldCount = Number(match.groups.oldCount ?? 1)
    const newStart = Number(match.groups.newStart)
    const newCount = Number(match.groups.newCount ?? 1)
    if (overlaps(oldRange, oldStart, oldCount) || overlaps(newRange, newStart, newCount)) {
      return true
    }
  }

  return false
}

function isDirectChipsSurface(file) {
  return file.startsWith('src/components/chips/') || file.startsWith('tests/components/chips/')
}

export function detectChipsUiChanges(cwd = process.cwd(), options = {}) {
  const baseRef = resolveChipsGateBaseRef(cwd, options.baseRef)
  const mergeBase = runGit(['merge-base', baseRef, 'HEAD'], cwd)
  const committedPaths = changedPaths([`${baseRef}...HEAD`], cwd)
  const workingPaths = changedPaths(['HEAD'], cwd)
  const untracked = untrackedPaths(cwd)
  const allPaths = [...new Set([...committedPaths, ...workingPaths, ...untracked])]
  const directPaths = allPaths.filter(isDirectChipsSurface)
  const dependencyClosure = collectChipsUiDependencyPaths(cwd)
  const dependencySet = new Set(dependencyClosure)
  const dependencyPaths = allPaths.filter((file) => dependencySet.has(file))
  const cssChanged =
    committedPaths.includes(CHIPS_CSS_PATH) &&
    diffTouchesChipsCss({
      diffArgs: [`${baseRef}...HEAD`],
      // Three-dot diff hunk coordinates are relative to the merge base, not
      // necessarily the current base tip after that branch has advanced.
      oldSource: readGitFile(mergeBase, CHIPS_CSS_PATH, cwd),
      newSource: readGitFile('HEAD', CHIPS_CSS_PATH, cwd),
      cwd,
    })
  const workingCssChanged =
    workingPaths.includes(CHIPS_CSS_PATH) &&
    diffTouchesChipsCss({
      diffArgs: ['HEAD'],
      oldSource: readGitFile('HEAD', CHIPS_CSS_PATH, cwd),
      newSource: readWorkingFile(CHIPS_CSS_PATH, cwd),
      cwd,
    })
  const paths = [
    ...new Set([
      ...directPaths,
      ...dependencyPaths,
      ...(cssChanged || workingCssChanged ? [CHIPS_CSS_PATH] : []),
    ]),
  ]

  return {
    baseRef,
    changed: paths.length > 0,
    paths,
    directPaths,
    dependencyPaths,
    dependencyClosure,
    allPaths,
  }
}
