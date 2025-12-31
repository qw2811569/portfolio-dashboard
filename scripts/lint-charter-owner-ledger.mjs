#!/usr/bin/env node
// @ts-check

import { execFileSync } from 'node:child_process'
import { existsSync, readFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const __dirname = path.dirname(fileURLToPath(import.meta.url))

export const REPO_ROOT = path.resolve(__dirname, '..')
export const DEFAULT_LEDGER_PATH = path.join(REPO_ROOT, 'docs/status/charter-owner-ledger.json')

const ZERO_LOAD = Object.freeze({
  claude_in_flight: 0,
  codex_in_flight: 0,
})

const OWNER_FIELDS = Object.freeze({
  implementation_owner: ['implementation_owner', 'implementation'],
  review_owner: ['review_owner', 'review'],
  qa_owner: ['qa_owner', 'qa'],
})

function isRecord(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function createIssue({ code, message, path: issuePath, round, expected, actual }) {
  const issue = {
    severity: 'error',
    code,
    path: issuePath,
    message,
  }

  if (round) {
    issue.round_id = round.round_id
    issue.pr = round.pr
  }
  if (expected !== undefined) {
    issue.expected = expected
  }
  if (actual !== undefined) {
    issue.actual = actual
  }

  return issue
}

function readOwner(round, canonicalField) {
  for (const field of OWNER_FIELDS[canonicalField] ?? [canonicalField]) {
    if (typeof round?.[field] === 'string') {
      return round[field]
    }
  }
  return round?.[canonicalField]
}

export function normalizeOwner(owner) {
  if (typeof owner !== 'string') {
    return ''
  }
  const normalized = owner.trim().toLowerCase()
  if (normalized.startsWith('codex')) {
    return 'codex'
  }
  if (normalized.startsWith('claude')) {
    return 'claude'
  }
  return normalized
}

function validateLoadShape(load, issuePath, round) {
  const issues = []
  if (!isRecord(load)) {
    issues.push(
      createIssue({
        code: 'owner_load_invalid',
        path: issuePath,
        round,
        expected: ZERO_LOAD,
        actual: load,
        message: `${issuePath} must be an object with claude_in_flight and codex_in_flight counts.`,
      }),
    )
    return issues
  }

  for (const key of ['claude_in_flight', 'codex_in_flight']) {
    if (!Number.isInteger(load[key]) || load[key] < 0) {
      issues.push(
        createIssue({
          code: 'owner_load_invalid',
          path: `${issuePath}.${key}`,
          round,
          expected: 'non-negative integer',
          actual: load[key],
          message: `${issuePath}.${key} must be a non-negative integer.`,
        }),
      )
    }
  }

  return issues
}

function loadsEqual(actual, expected) {
  return (
    isRecord(actual) &&
    actual.claude_in_flight === expected.claude_in_flight &&
    actual.codex_in_flight === expected.codex_in_flight
  )
}

function isValidLoad(load) {
  return (
    isRecord(load) &&
    Number.isInteger(load.claude_in_flight) &&
    load.claude_in_flight >= 0 &&
    Number.isInteger(load.codex_in_flight) &&
    load.codex_in_flight >= 0
  )
}

function commitExistsInSet(commit, mainCommits) {
  if (typeof commit !== 'string' || commit.trim() === '') {
    return false
  }
  const target = commit.trim().toLowerCase()
  for (const candidate of mainCommits) {
    const normalized = String(candidate).trim().toLowerCase()
    if (normalized === target || normalized.startsWith(target) || target.startsWith(normalized)) {
      return true
    }
  }
  return false
}

function formatSummary(roundCount, issues) {
  const errorCount = issues.filter((issue) => issue.severity === 'error').length
  if (errorCount === 0) {
    return `charter owner ledger lint passed: ${roundCount} rounds checked, 0 issues.`
  }
  return `charter owner ledger lint failed: ${errorCount} issue${errorCount === 1 ? '' : 's'} across ${roundCount} round${roundCount === 1 ? '' : 's'}.`
}

export function loadLedger(ledgerPath = DEFAULT_LEDGER_PATH) {
  if (!existsSync(ledgerPath)) {
    throw new Error(`Ledger file not found: ${ledgerPath}`)
  }
  const source = readFileSync(ledgerPath, 'utf8')
  try {
    return JSON.parse(source)
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    throw new Error(`Invalid JSON in ledger file ${ledgerPath}: ${message}`)
  }
}

export function loadMainCommitSet(options = {}) {
  const cwd = options.cwd ?? REPO_ROOT
  const refCandidates = options.refCandidates ?? ['main', 'origin/main', 'refs/remotes/origin/main']

  for (const ref of refCandidates) {
    try {
      const output = execFileSync('git', ['log', '--format=%H', ref], {
        cwd,
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'ignore'],
      })
      const commits = new Set(output.trim().split(/\r?\n/).filter(Boolean))
      if (commits.size > 0) {
        return { ref, commits }
      }
    } catch {
      // Try the next candidate; CI may only have origin/main.
    }
  }

  throw new Error(`Unable to read main git log from refs: ${refCandidates.join(', ')}`)
}

function validateSchema(ledger) {
  const issues = []
  if (!isRecord(ledger)) {
    return [
      createIssue({
        code: 'schema_invalid',
        path: '$',
        expected: 'object',
        actual: ledger,
        message: 'Ledger root must be an object.',
      }),
    ]
  }

  if (ledger.version !== 'v3') {
    issues.push(
      createIssue({
        code: 'schema_invalid',
        path: 'version',
        expected: 'v3',
        actual: ledger.version,
        message: 'Ledger version must be v3.',
      }),
    )
  }

  if (!isRecord(ledger.rules)) {
    issues.push(
      createIssue({
        code: 'schema_invalid',
        path: 'rules',
        expected: 'object',
        actual: ledger.rules,
        message: 'Ledger rules must be an object.',
      }),
    )
  } else {
    if (ledger.rules.ledger_cap !== 3) {
      issues.push(
        createIssue({
          code: 'schema_invalid',
          path: 'rules.ledger_cap',
          expected: 3,
          actual: ledger.rules.ledger_cap,
          message: 'rules.ledger_cap must be 3 for the v3 charter.',
        }),
      )
    }
    if (ledger.rules.implementation_review_must_differ !== true) {
      issues.push(
        createIssue({
          code: 'schema_invalid',
          path: 'rules.implementation_review_must_differ',
          expected: true,
          actual: ledger.rules.implementation_review_must_differ,
          message: 'rules.implementation_review_must_differ must be true.',
        }),
      )
    }
    if (ledger.rules.qa_always !== 'codex-playwright') {
      issues.push(
        createIssue({
          code: 'schema_invalid',
          path: 'rules.qa_always',
          expected: 'codex-playwright',
          actual: ledger.rules.qa_always,
          message: 'rules.qa_always must be codex-playwright.',
        }),
      )
    }
  }

  if (!Array.isArray(ledger.rounds)) {
    issues.push(
      createIssue({
        code: 'schema_invalid',
        path: 'rounds',
        expected: 'array',
        actual: ledger.rounds,
        message: 'Ledger rounds must be an array.',
      }),
    )
    return issues
  }

  ledger.rounds.forEach((round, index) => {
    const roundPath = `rounds[${index}]`
    if (!isRecord(round)) {
      issues.push(
        createIssue({
          code: 'schema_invalid',
          path: roundPath,
          expected: 'object',
          actual: round,
          message: `${roundPath} must be an object.`,
        }),
      )
      return
    }

    for (const field of [
      'round_id',
      'pr',
      'merged_commit',
      'implementation_owner',
      'review_owner',
      'qa_owner',
      'completed_at',
    ]) {
      if (typeof round[field] !== 'string' || round[field].trim() === '') {
        issues.push(
          createIssue({
            code: 'schema_invalid',
            path: `${roundPath}.${field}`,
            round,
            expected: 'non-empty string',
            actual: round[field],
            message: `${roundPath}.${field} must be a non-empty string.`,
          }),
        )
      }
    }

    if (typeof round.completed_at === 'string' && Number.isNaN(Date.parse(round.completed_at))) {
      issues.push(
        createIssue({
          code: 'schema_invalid',
          path: `${roundPath}.completed_at`,
          round,
          expected: 'ISO 8601 timestamp',
          actual: round.completed_at,
          message: `${roundPath}.completed_at must be an ISO 8601 timestamp.`,
        }),
      )
    }

    if (round.override_reason !== undefined && (typeof round.override_reason !== 'string' || round.override_reason.trim() === '')) {
      issues.push(
        createIssue({
          code: 'schema_invalid',
          path: `${roundPath}.override_reason`,
          round,
          expected: 'non-empty string when present',
          actual: round.override_reason,
          message: `${roundPath}.override_reason must be a non-empty string when present.`,
        }),
      )
    }

    issues.push(...validateLoadShape(round.owner_load_before, `${roundPath}.owner_load_before`, round))
    issues.push(...validateLoadShape(round.owner_load_after, `${roundPath}.owner_load_after`, round))
  })

  return issues
}

export function lintLedger(ledger, options = {}) {
  const schemaIssues = validateSchema(ledger)
  const rounds = Array.isArray(ledger?.rounds) ? ledger.rounds : []
  const issues = [...schemaIssues]
  const mainCommits = options.mainCommits

  let expectedBefore = ZERO_LOAD
  let streakOwner = ''
  let streakCount = 0
  const ledgerCap = isRecord(ledger?.rules) && Number.isInteger(ledger.rules.ledger_cap) ? ledger.rules.ledger_cap : 3

  rounds.forEach((round, index) => {
    if (!isRecord(round)) {
      return
    }

    const roundPath = `rounds[${index}]`
    const implementationOwner = readOwner(round, 'implementation_owner')
    const reviewOwner = readOwner(round, 'review_owner')
    const qaOwner = readOwner(round, 'qa_owner')
    const implementationBase = normalizeOwner(implementationOwner)
    const reviewBase = normalizeOwner(reviewOwner)

    if (implementationBase && reviewBase && implementationBase === reviewBase) {
      issues.push(
        createIssue({
          code: 'implementation_review_same',
          path: roundPath,
          round,
          expected: 'implementation_owner and review_owner must be different LLM families',
          actual: { implementation_owner: implementationOwner, review_owner: reviewOwner },
          message: `${roundPath} has implementation_owner and review_owner from the same LLM family.`,
        }),
      )
    }

    if (qaOwner !== 'codex-playwright') {
      issues.push(
        createIssue({
          code: 'qa_owner_invalid',
          path: `${roundPath}.qa_owner`,
          round,
          expected: 'codex-playwright',
          actual: qaOwner,
          message: `${roundPath}.qa_owner must be codex-playwright.`,
        }),
      )
    }

    if (!loadsEqual(round.owner_load_before, expectedBefore)) {
      issues.push(
        createIssue({
          code: 'owner_load_before_mismatch',
          path: `${roundPath}.owner_load_before`,
          round,
          expected: expectedBefore,
          actual: round.owner_load_before,
          message: `${roundPath}.owner_load_before must equal the previous round owner_load_after.`,
        }),
      )
    }

    if (isValidLoad(round.owner_load_after)) {
      expectedBefore = {
        claude_in_flight: round.owner_load_after.claude_in_flight,
        codex_in_flight: round.owner_load_after.codex_in_flight,
      }
    }

    if (implementationBase === streakOwner) {
      streakCount += 1
    } else {
      streakOwner = implementationBase
      streakCount = implementationBase ? 1 : 0
    }

    if (ledgerCap > 0 && streakCount >= ledgerCap && typeof round.override_reason !== 'string') {
      issues.push(
        createIssue({
          code: 'ledger_cap_exceeded',
          path: roundPath,
          round,
          expected: `override_reason when ${implementationBase} owns ${ledgerCap}+ implementation rounds in a row`,
          actual: { implementation_owner: implementationOwner, streak_count: streakCount },
          message: `${roundPath} exceeds ledger_cap=${ledgerCap} for implementation_owner=${implementationBase} without override_reason.`,
        }),
      )
    }

    if (mainCommits && !commitExistsInSet(round.merged_commit, mainCommits)) {
      issues.push(
        createIssue({
          code: 'merged_commit_not_on_main',
          path: `${roundPath}.merged_commit`,
          round,
          expected: 'commit present in main git log',
          actual: round.merged_commit,
          message: `${roundPath}.merged_commit is not present in the main git log.`,
        }),
      )
    }
  })

  return {
    ok: issues.length === 0,
    summary: formatSummary(rounds.length, issues),
    issue_count: issues.length,
    issues,
    checked_rounds: rounds.length,
  }
}

export function lintLedgerFile(ledgerPath = DEFAULT_LEDGER_PATH, options = {}) {
  const ledger = loadLedger(ledgerPath)
  const mainCommitResult = options.mainCommits
    ? { ref: options.mainRef ?? 'provided', commits: options.mainCommits }
    : loadMainCommitSet(options)
  const result = lintLedger(ledger, { ...options, mainCommits: mainCommitResult.commits })

  return {
    ...result,
    ledger_path: path.relative(REPO_ROOT, ledgerPath),
    main_ref: mainCommitResult.ref,
  }
}

export function runCli(argv = process.argv.slice(2)) {
  const ledgerPath = argv[0] ? path.resolve(process.cwd(), argv[0]) : DEFAULT_LEDGER_PATH

  try {
    const result = lintLedgerFile(ledgerPath)
    console.log(JSON.stringify(result, null, 2))
    if (!result.ok) {
      process.exitCode = 1
    }
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    const result = {
      ok: false,
      summary: `charter owner ledger lint failed: ${message}`,
      issue_count: 1,
      issues: [
        {
          severity: 'error',
          code: 'lint_runtime_error',
          path: '$',
          message,
        },
      ],
      checked_rounds: 0,
      ledger_path: path.relative(REPO_ROOT, ledgerPath),
    }
    console.log(JSON.stringify(result, null, 2))
    process.exitCode = 1
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  runCli()
}
