#!/usr/bin/env node
// @ts-check

/**
 * PR scope gate.
 *
 * Every path in `git diff <base>...HEAD` must be declared in the PR body's
 * `## Authorized scope` section. CI reads the body from GITHUB_EVENT_PATH.
 * Local callers must provide --body-file/PR_BODY explicitly; there is no
 * silent "not in a PR" pass.
 *
 * Usage:
 *   node scripts/check-pr-scope.mjs --base <ref> --body-file <path>
 *   PR_BODY='...' node scripts/check-pr-scope.mjs --base <ref>
 *   node scripts/check-pr-scope.mjs <baseRef> <prBodyFile>
 *
 * Add --include-worktree for a local, pre-commit check. CI deliberately omits
 * it and checks only the committed PR range.
 */

import { execFileSync } from 'node:child_process'
import { readFileSync, realpathSync } from 'node:fs'
import { resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

export const BATCH_SIZE = 2

export const AUTHORIZED_SCOPE_HEADING = '## Authorized scope'
export const AUTHORIZED_SCOPE_EXAMPLE = `${AUTHORIZED_SCOPE_HEADING}
- \`src/components/chips/ChipsLadder.jsx\` — mobile clause four-tier ladder
- \`docs/design-handoff/2026-06-09設計交接檔/project/v2/CHIPS-PAGE-DESIGN-LOCK.md\` — reviewed lock amendment`

export const PR_SCOPE_KNOWN_GAPS = Object.freeze([
  Object.freeze({
    id: 'S1',
    summary:
      'This gate proves declaration completeness, not that the author was entitled to authorize a declared file; reviewers must still judge the stated reasons.',
  }),
  Object.freeze({
    id: 'S2',
    summary:
      'UNMITIGATED: a coordinated change that weakens this gate logic and its tests, or removes/replaces \n' +
      'the trusted-base CI loader and its mutation-tooth test, is NOT caught by anything. This line used \n' +
      'to claim branch-protection/CODEOWNERS enforcement covered it; the main ruleset actually has \n' +
      'requireCodeOwnerReview:false and requiredApprovingReviewCount:0, and .github/CODEOWNERS was deleted \n' +
      'on 2026-07-29 rather than left as a false compensating control. See \n' +
      'docs/decisions/2026-07-29-stale-green-and-declared-but-unwired-controls.md.',
  }),
  Object.freeze({
    id: 'S3',
    summary:
      'UNMITIGATED: CI runs the PR-head copy of this gate only for the one-time bootstrap case where the \n' +
      'verified base commit has no scripts/check-pr-scope.mjs; that fallback can modify its own judge. \n' +
      'This line used to say it relies on CODEOWNERS review — there is no such review (see S2).',
  }),
])

const FENCE = /^\s*(`{3,}|~{3,})/u
const AUTHORIZED_HEADING = /^##\s+Authorized\s+scope\s*#*\s*$/iu
const LEVEL_ONE_OR_TWO_HEADING = /^#{1,2}(?:\s+|$)/u
const BULLET = /^\s*[-*]\s+(.+?)\s*$/u
const HTML_COMMENT_START = /<!--/u
const HTML_COMMENT_END = /-->/u
const GLOB_META = /[*?]/u
const UNSUPPORTED_GLOB_META = /[[\]{}]/u

export class PrScopeError extends Error {
  constructor(message, { code = 1, details = [] } = {}) {
    super(message)
    this.name = 'PrScopeError'
    this.code = code
    this.details = details
  }
}

function normalizedLines(source) {
  return String(source ?? '')
    .replace(/\r\n?/gu, '\n')
    .split('\n')
}

function fenceMarker(line) {
  const match = line.match(FENCE)
  return match?.[1]?.[0] ?? null
}

/**
 * Extract one real level-two heading, ignoring headings inside fenced code.
 */
export function extractAuthorizedScopeSection(body) {
  const lines = normalizedLines(body)
  const starts = []
  let activeFence = null

  for (let index = 0; index < lines.length; index += 1) {
    const marker = fenceMarker(lines[index])
    if (marker) {
      if (activeFence === null) activeFence = marker
      else if (activeFence === marker) activeFence = null
      continue
    }
    if (activeFence === null && AUTHORIZED_HEADING.test(lines[index])) starts.push(index)
  }

  if (starts.length === 0) {
    throw new PrScopeError(`PR body is missing "${AUTHORIZED_SCOPE_HEADING}".`, {
      details: ['Every touched file must be named. Example:', AUTHORIZED_SCOPE_EXAMPLE],
    })
  }
  if (starts.length > 1) {
    throw new PrScopeError(
      `PR body contains ${starts.length} "${AUTHORIZED_SCOPE_HEADING}" sections.`,
      {
        details: ['Keep exactly one section so the authorization source is unambiguous.'],
      }
    )
  }

  const start = starts[0] + 1
  let end = lines.length
  activeFence = null
  for (let index = start; index < lines.length; index += 1) {
    const marker = fenceMarker(lines[index])
    if (marker) {
      if (activeFence === null) activeFence = marker
      else if (activeFence === marker) activeFence = null
      continue
    }
    if (activeFence === null && LEVEL_ONE_OR_TWO_HEADING.test(lines[index])) {
      end = index
      break
    }
  }

  return {
    endLine: end,
    lines: lines.slice(start, end),
    startLine: start + 1,
  }
}

function withoutHtmlComments(lines) {
  const visible = []
  let inComment = false

  for (const entry of lines) {
    let line = entry.line
    while (line.length > 0) {
      if (inComment) {
        const end = line.search(HTML_COMMENT_END)
        if (end === -1) {
          line = ''
          break
        }
        line = line.slice(end + 3)
        inComment = false
        continue
      }

      const start = line.search(HTML_COMMENT_START)
      if (start === -1) break
      const end = line.slice(start + 4).search(HTML_COMMENT_END)
      if (end === -1) {
        line = line.slice(0, start)
        inComment = true
        break
      }
      line = `${line.slice(0, start)}${line.slice(start + 4 + end + 3)}`
    }
    if (line.trim()) visible.push({ ...entry, line })
  }

  return visible
}

function parseBulletPath(content, lineNumber) {
  if (content.startsWith('`')) {
    const match = content.match(/^`([^`\n]+)`(?:\s+(?:—|–|-|:)\s+.+)?\s*$/u)
    if (!match) {
      throw new PrScopeError(`Invalid Authorized scope bullet at line ${lineNumber}.`, {
        details: [
          'Use one backticked repo-relative path or focused glob, optionally followed by "— reason".',
        ],
      })
    }
    return match[1].trim()
  }

  const match = content.match(/^(\S+)(?:\s+(?:—|–|-|:)\s+.+)?\s*$/u)
  if (!match) {
    throw new PrScopeError(`Invalid Authorized scope bullet at line ${lineNumber}.`, {
      details: ['Paths containing spaces must be wrapped in backticks.'],
    })
  }
  return match[1].trim()
}

function validateRepoRelativePattern(pattern, lineNumber) {
  const label = `Authorized scope line ${lineNumber}`
  if (!pattern) throw new PrScopeError(`${label} has an empty path.`)
  if (pattern.startsWith('/') || pattern.startsWith('./')) {
    throw new PrScopeError(`${label} must be repo-relative, received "${pattern}".`)
  }
  if (pattern.includes('\\')) {
    throw new PrScopeError(`${label} must use "/" path separators, received "${pattern}".`)
  }
  if (pattern.split('/').includes('..')) {
    throw new PrScopeError(
      `${label} cannot traverse outside the repository, received "${pattern}".`
    )
  }
  if (pattern.includes('//')) {
    throw new PrScopeError(`${label} contains an empty path segment, received "${pattern}".`)
  }
  if (pattern.endsWith('/')) {
    throw new PrScopeError(
      `${label} declares directory-wide scope "${pattern}". Name exact files or a focused glob; whole-tree self-exemptions are forbidden.`
    )
  }
  if (UNSUPPORTED_GLOB_META.test(pattern)) {
    throw new PrScopeError(
      `${label} uses unsupported glob syntax in "${pattern}". Only "*" and "?" are supported.`
    )
  }
  for (const segment of pattern.split('/')) {
    if (segment.includes('**') && segment !== '**') {
      throw new PrScopeError(
        `${label} uses "**" inside a path segment in "${pattern}". Use "**" as a complete segment.`
      )
    }
  }
}

function assertFocusedGlob(pattern, lineNumber) {
  if (!GLOB_META.test(pattern)) return

  const firstWildcard = pattern.search(GLOB_META)
  const literalPrefix = pattern.slice(0, firstWildcard)
  const slash = literalPrefix.lastIndexOf('/')
  const directoryPrefix = slash === -1 ? '' : literalPrefix.slice(0, slash)
  const basenamePrefix = slash === -1 ? literalPrefix : literalPrefix.slice(slash + 1)
  const directoryDepth = directoryPrefix ? directoryPrefix.split('/').filter(Boolean).length : 0
  const hasNamedBasenamePrefix = basenamePrefix.replace(/[.\-_]/gu, '').length >= 3

  if (directoryDepth < 2 && !hasNamedBasenamePrefix) {
    throw new PrScopeError(
      `Authorized scope line ${lineNumber} uses over-broad glob "${pattern}".`,
      {
        details: [
          'Anchor a glob below at least two literal directory segments (for example `docs/design-handoff/**`) or give it a literal filename prefix (for example `scripts/check-pr-scope*.mjs`).',
          'Whole-repo and top-level-tree exemptions such as `**/*`, `src/**`, `api/**`, or `scripts/*.mjs` are forbidden.',
        ],
      }
    )
  }
}

function escapeRegex(character) {
  return /[\\^$.*+?()[\]{}|]/u.test(character) ? `\\${character}` : character
}

export function globToRegExp(pattern) {
  let source = '^'
  for (let index = 0; index < pattern.length; index += 1) {
    const character = pattern[index]
    if (character === '*' && pattern[index + 1] === '*') {
      const followedBySlash = pattern[index + 2] === '/'
      source += followedBySlash ? '(?:[^/]+/)*' : '.*'
      index += followedBySlash ? 2 : 1
    } else if (character === '*') {
      source += '[^/]*'
    } else if (character === '?') {
      source += '[^/]'
    } else {
      source += escapeRegex(character)
    }
  }
  return new RegExp(`${source}$`, 'u')
}

export function parseAuthorizedScope(body) {
  const section = extractAuthorizedScopeSection(body)
  const numbered = section.lines.map((line, offset) => ({
    line,
    lineNumber: section.startLine + offset,
  }))
  const visible = withoutHtmlComments(numbered)
  const declarations = []
  const seen = new Set()

  for (const entry of visible) {
    if (!entry.line.trim()) continue
    const bullet = entry.line.match(BULLET)
    if (!bullet) {
      throw new PrScopeError(
        `Authorized scope line ${entry.lineNumber} is not a Markdown bullet.`,
        { details: ['Use one "- `path` — reason" bullet per authorized file or focused glob.'] }
      )
    }

    const pattern = parseBulletPath(bullet[1], entry.lineNumber)
    validateRepoRelativePattern(pattern, entry.lineNumber)
    assertFocusedGlob(pattern, entry.lineNumber)
    const normalizedPattern = pattern.normalize('NFC')
    if (seen.has(normalizedPattern)) {
      throw new PrScopeError(`Authorized scope line ${entry.lineNumber} duplicates "${pattern}".`)
    }
    seen.add(normalizedPattern)
    declarations.push({
      isGlob: GLOB_META.test(pattern),
      lineNumber: entry.lineNumber,
      match: GLOB_META.test(pattern) ? globToRegExp(normalizedPattern) : null,
      pattern,
    })
  }

  if (declarations.length === 0) {
    throw new PrScopeError(`"${AUTHORIZED_SCOPE_HEADING}" has no scope bullets.`, {
      details: ['Every touched file must be named. Example:', AUTHORIZED_SCOPE_EXAMPLE],
    })
  }
  return declarations
}

function normalizedTouchedFiles(touchedFiles) {
  return [
    ...new Set(
      touchedFiles
        .map((file) => String(file).trim())
        .filter(Boolean)
        .map((file) => file.replace(/^\.\//u, ''))
    ),
  ].sort((left, right) => left.localeCompare(right, 'en'))
}

/** Batch ledger is body data, never an authorization bypass. */
export function parseBatchLedger(body) {
  const matches = [...body.matchAll(/```jcv-batch-ledger\n([\s\S]*?)\n```/g)]
  if (!matches.length) return null
  if (matches.length !== 1) throw new PrScopeError('Ambiguous batch ledger')
  let ledger
  try {
    ledger = JSON.parse(matches[0][1])
  } catch {
    throw new PrScopeError('Malformed batch ledger')
  }
  const sha = (value) => typeof value === 'string' && /^[a-f0-9]{40}$/.test(value)
  if (
    ledger.version !== 1 ||
    !sha(ledger.base) ||
    !sha(ledger.head) ||
    !sha(ledger.tree) ||
    typeof ledger.repo !== 'string' ||
    typeof ledger.batch !== 'string' ||
    !/^[a-f0-9]{64}$/.test(ledger.policyDigest) ||
    !Array.isArray(ledger.members) ||
    ledger.members.length !== BATCH_SIZE ||
    new Set(ledger.members.map((m) => m.pr)).size !== BATCH_SIZE ||
    !ledger.members.every(
      (m) =>
        Number.isSafeInteger(m.pr) &&
        m.pr > 0 &&
        sha(m.head) &&
        typeof m.reviewEvidence === 'string' &&
        m.reviewEvidence &&
        /^[a-f0-9]{64}$/.test(m.reviewDigest) &&
        /^[a-f0-9]{64}$/.test(m.patchDigest) &&
        Array.isArray(m.scope) &&
        m.scope.every((x) => typeof x === 'string')
    ) ||
    !Array.isArray(ledger.actualScope) ||
    !ledger.actualScope.every((x) => typeof x === 'string') ||
    ledger.conflictResolution !== 'none; conflict stops batch'
  )
    throw new PrScopeError('Invalid batch ledger')
  for (const pattern of [...ledger.actualScope, ...ledger.members.flatMap((m) => m.scope)]) {
    validateRepoRelativePattern(pattern, 0)
    assertFocusedGlob(pattern, 0)
  }
  return ledger
}

export function evaluateAuthorizedScope({ body, touchedFiles }) {
  const touched = normalizedTouchedFiles(touchedFiles)
  const declarations = parseAuthorizedScope(body)
  const ledger = parseBatchLedger(body)
  if (ledger) {
    const actual = normalizedTouchedFiles(ledger.actualScope)
    if (JSON.stringify(actual) !== JSON.stringify(touched))
      throw new PrScopeError('Batch actual scope differs from diff')
    const union = new Set([...ledger.actualScope, ...ledger.members.flatMap((m) => m.scope)])
    if (union.size !== declarations.length || declarations.some((d) => !union.has(d.pattern)))
      throw new PrScopeError('Batch scope must equal member union plus actual diff')
  }
  const matchedByDeclaration = declarations.map((declaration) => ({
    ...declaration,
    matchedFiles: touched.filter((file) =>
      declaration.isGlob
        ? declaration.match.test(file.normalize('NFC'))
        : declaration.pattern.normalize('NFC') === file.normalize('NFC')
    ),
  }))
  const unusedDeclarations = matchedByDeclaration.filter(
    (declaration) =>
      declaration.matchedFiles.length === 0 &&
      !ledger?.members.some((m) => m.scope.includes(declaration.pattern))
  )
  const uncoveredFiles = touched.filter(
    (file) => !matchedByDeclaration.some((declaration) => declaration.matchedFiles.includes(file))
  )

  return {
    declarations: matchedByDeclaration,
    touchedFiles: touched,
    uncoveredFiles,
    unusedDeclarations,
  }
}

function gitOutput(args, cwd) {
  return execFileSync('git', args, {
    cwd,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
  })
}

function splitNullTerminated(output) {
  return output.split('\0').filter(Boolean)
}

export function listTouchedFiles(baseRef, { cwd = process.cwd(), includeWorktree = false } = {}) {
  try {
    gitOutput(['rev-parse', '--verify', `${baseRef}^{commit}`], cwd)
  } catch {
    throw new PrScopeError(`Base ref "${baseRef}" is not a local commit.`, {
      code: 2,
      details: ['Fetch the base ref first (CI checkout uses fetch-depth: 0).'],
    })
  }

  let committed
  try {
    committed = splitNullTerminated(
      gitOutput(['diff', '--name-only', '--no-renames', '-z', `${baseRef}...HEAD`], cwd)
    )
  } catch (error) {
    throw new PrScopeError(`Could not compute git diff ${baseRef}...HEAD.`, {
      code: 2,
      details: [error instanceof Error ? error.message : String(error)],
    })
  }

  if (!includeWorktree) return normalizedTouchedFiles(committed)

  const unstaged = splitNullTerminated(
    gitOutput(['diff', '--name-only', '--no-renames', '-z'], cwd)
  )
  const staged = splitNullTerminated(
    gitOutput(['diff', '--cached', '--name-only', '--no-renames', '-z'], cwd)
  )
  const untracked = splitNullTerminated(
    gitOutput(['ls-files', '--others', '--exclude-standard', '-z'], cwd)
  )
  return normalizedTouchedFiles([...committed, ...unstaged, ...staged, ...untracked])
}

export function resolvePrBody({ bodyFile, cwd = process.cwd(), env = process.env } = {}) {
  const selectedFile = bodyFile ?? env.PR_BODY_FILE
  if (selectedFile) {
    if (selectedFile === '-') {
      return {
        body: readFileSync(0, 'utf8'),
        source: 'stdin',
      }
    }
    try {
      return {
        body: readFileSync(resolve(cwd, selectedFile), 'utf8'),
        source: `file ${selectedFile}`,
      }
    } catch (error) {
      throw new PrScopeError(`Could not read PR body file "${selectedFile}".`, {
        code: 2,
        details: [error instanceof Error ? error.message : String(error)],
      })
    }
  }

  if (Object.hasOwn(env, 'PR_BODY')) {
    return { body: env.PR_BODY, source: 'PR_BODY environment variable' }
  }

  if (env.GITHUB_EVENT_PATH) {
    try {
      const event = JSON.parse(readFileSync(env.GITHUB_EVENT_PATH, 'utf8'))
      if (!event?.pull_request) {
        throw new Error('event payload has no pull_request object')
      }
      return {
        // GitHub represents a blank PR body as null. Feed that through the
        // normal missing-section failure so CI prints the copyable example.
        body: event.pull_request.body ?? '',
        source: `GitHub event ${env.GITHUB_EVENT_PATH}`,
      }
    } catch (error) {
      throw new PrScopeError('Could not read PR body from GITHUB_EVENT_PATH.', {
        code: 2,
        details: [error instanceof Error ? error.message : String(error)],
      })
    }
  }

  throw new PrScopeError('No PR body source is available; scope checks never skip.', {
    details: [
      'Pass --body-file <path>, set PR_BODY/PR_BODY_FILE, or run from a pull_request GitHub Actions event.',
      AUTHORIZED_SCOPE_EXAMPLE,
    ],
  })
}

export function parseCliArgs(argv) {
  const options = {
    baseRef: null,
    bodyFile: null,
    help: false,
    includeWorktree: false,
  }
  const positional = []

  for (let index = 0; index < argv.length; index += 1) {
    const argument = argv[index]
    if (argument === '--help' || argument === '-h') options.help = true
    else if (argument === '--include-worktree') options.includeWorktree = true
    else if (argument === '--base' || argument === '--body-file') {
      const value = argv[index + 1]
      if (!value) {
        throw new PrScopeError(`${argument} requires a value.`, { code: 2 })
      }
      if (argument === '--base') options.baseRef = value
      else options.bodyFile = value
      index += 1
    } else if (argument.startsWith('--base=')) {
      const value = argument.slice('--base='.length)
      if (!value) throw new PrScopeError('--base requires a value.', { code: 2 })
      options.baseRef = value
    } else if (argument.startsWith('--body-file=')) {
      const value = argument.slice('--body-file='.length)
      if (!value) throw new PrScopeError('--body-file requires a value.', { code: 2 })
      options.bodyFile = value
    } else if (argument.startsWith('-')) {
      throw new PrScopeError(`Unknown option "${argument}".`, { code: 2 })
    } else {
      positional.push(argument)
    }
  }

  if (positional.length > 2) {
    throw new PrScopeError('Too many positional arguments.', { code: 2 })
  }
  options.baseRef ??= positional[0] ?? null
  options.bodyFile ??= positional[1] ?? null
  return options
}

function printKnownGaps(log = console.log) {
  for (const gap of PR_SCOPE_KNOWN_GAPS) {
    log(`[check-pr-scope] KNOWN GAP ${gap.id}: ${gap.summary}`)
  }
}

function usage() {
  return [
    'Usage:',
    '  node scripts/check-pr-scope.mjs --base <ref> --body-file <path> [--include-worktree]',
    "  PR_BODY='...' node scripts/check-pr-scope.mjs --base <ref>",
    '  node scripts/check-pr-scope.mjs <baseRef> <prBodyFile>',
  ].join('\n')
}

export function runPrScopeGate({
  argv = process.argv.slice(2),
  cwd = process.cwd(),
  env = process.env,
  log = console.log,
  error = console.error,
} = {}) {
  let touchedCount = 0
  let declarationCount = 0

  try {
    const options = parseCliArgs(argv)
    if (options.help) {
      log(usage())
      return 0
    }
    const baseRef =
      options.baseRef ??
      env.PR_SCOPE_BASE_REF ??
      (env.GITHUB_BASE_REF ? `origin/${env.GITHUB_BASE_REF}` : null)
    if (!baseRef) {
      throw new PrScopeError('A base ref is required.', {
        code: 2,
        details: [usage()],
      })
    }

    const { body, source } = resolvePrBody({
      bodyFile: options.bodyFile,
      cwd,
      env,
    })
    const touchedFiles = listTouchedFiles(baseRef, {
      cwd,
      includeWorktree: options.includeWorktree,
    })
    touchedCount = touchedFiles.length
    const ledger = parseBatchLedger(body)
    if (
      ledger &&
      (gitOutput(['rev-parse', 'HEAD'], cwd).trim() !== ledger.head ||
        gitOutput(['rev-parse', baseRef], cwd).trim() !== ledger.base ||
        gitOutput(['rev-parse', 'HEAD^{tree}'], cwd).trim() !== ledger.tree)
    )
      throw new PrScopeError('Batch ledger head/base/tree mismatch')
    const result = evaluateAuthorizedScope({ body, touchedFiles })
    declarationCount = result.declarations.length

    log(
      `[check-pr-scope] Checking ${touchedCount} touched file(s) from ${baseRef}...HEAD${options.includeWorktree ? ' plus local worktree' : ''}; body source: ${source}.`
    )

    if (result.unusedDeclarations.length > 0 || result.uncoveredFiles.length > 0) {
      if (result.unusedDeclarations.length > 0) {
        error('[check-pr-scope] INVALID AUTHORIZATION — scope bullet matches no touched file:')
        for (const declaration of result.unusedDeclarations) {
          error(`  - line ${declaration.lineNumber}: ${declaration.pattern}`)
        }
        error('Fix the path/glob or remove the stale bullet.')
      }
      if (result.uncoveredFiles.length > 0) {
        error('[check-pr-scope] SCOPE VIOLATION — touched but not named:')
        for (const file of result.uncoveredFiles) error(`  - ${file}`)
        error(`Add each file to "${AUTHORIZED_SCOPE_HEADING}" with why, or move it out of this PR.`)
      }
      error(
        `[check-pr-scope] SUMMARY: FAIL; ${touchedCount} touched file(s), ${declarationCount} declaration(s), ${result.uncoveredFiles.length} uncovered, ${result.unusedDeclarations.length} invalid/unused.`
      )
      printKnownGaps(error)
      return 1
    }

    log(
      `[check-pr-scope] OK: all ${touchedCount} touched file(s) are covered by ${declarationCount} exact/focused scope declaration(s).`
    )
    log(
      `[check-pr-scope] SUMMARY: PASS; ${touchedCount} touched file(s), ${declarationCount} declaration(s), 0 uncovered, 0 invalid/unused.`
    )
    printKnownGaps(log)
    return 0
  } catch (caught) {
    const failure =
      caught instanceof PrScopeError
        ? caught
        : new PrScopeError(caught instanceof Error ? caught.message : String(caught), { code: 2 })
    error(`[check-pr-scope] FAIL: ${failure.message}`)
    for (const detail of failure.details) error(detail)
    error(
      `[check-pr-scope] SUMMARY: FAIL; ${touchedCount} touched file(s), ${declarationCount} declaration(s).`
    )
    printKnownGaps(error)
    return failure.code
  }
}

if (
  process.argv[1] &&
  realpathSync(fileURLToPath(import.meta.url)) === realpathSync(resolve(process.argv[1]))
) {
  process.exit(runPrScopeGate())
}
