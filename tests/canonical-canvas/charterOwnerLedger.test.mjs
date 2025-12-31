// @ts-check

import { existsSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import {
  DEFAULT_LEDGER_PATH,
  lintLedger,
  lintLedgerFile,
  loadLedger,
  loadMainCommitSet,
} from '../../scripts/lint-charter-owner-ledger.mjs'

function clone(value) {
  return JSON.parse(JSON.stringify(value))
}

function throwOnLintFailure(ledger, mainCommits) {
  const result = lintLedger(ledger, { mainCommits })
  if (!result.ok) {
    throw new Error(result.issues.map((issue) => issue.code).join(', '))
  }
}

describe('canonical charter owner ledger', () => {
  it('parses as JSON and matches the v3 schema', () => {
    expect(existsSync(DEFAULT_LEDGER_PATH)).toBe(true)
    const ledger = loadLedger(DEFAULT_LEDGER_PATH)

    expect(ledger.version).toBe('v3')
    expect(ledger.rules).toEqual({
      ledger_cap: 3,
      implementation_review_must_differ: true,
      qa_always: 'codex-playwright',
    })
    expect(ledger.rounds).toHaveLength(6)

    for (const round of ledger.rounds) {
      expect(round).toEqual(
        expect.objectContaining({
          round_id: expect.any(String),
          pr: expect.stringMatching(/^#\d+$/),
          merged_commit: expect.stringMatching(/^[0-9a-f]{7,40}$/),
          implementation_owner: expect.stringMatching(/^(claude|codex)$/),
          review_owner: expect.stringMatching(/^(claude|codex|codex-retro)$/),
          qa_owner: 'codex-playwright',
          completed_at: expect.any(String),
          owner_load_before: expect.objectContaining({
            claude_in_flight: expect.any(Number),
            codex_in_flight: expect.any(Number),
          }),
          owner_load_after: expect.objectContaining({
            claude_in_flight: expect.any(Number),
            codex_in_flight: expect.any(Number),
          }),
        }),
      )
      expect(Number.isNaN(Date.parse(round.completed_at))).toBe(false)
    }
  })

  it('passes lint for the six historical charter rounds on main', () => {
    const result = lintLedgerFile(DEFAULT_LEDGER_PATH)

    expect(result.ok).toBe(true)
    expect(result.checked_rounds).toBe(6)
    expect(result.issue_count).toBe(0)
    expect(result.issues).toEqual([])
    expect(result.summary).toContain('6 rounds checked, 0 issues')
  })

  it('throws for an implementation/review owner collision', () => {
    const ledger = clone(loadLedger(DEFAULT_LEDGER_PATH))
    const { commits } = loadMainCommitSet()
    ledger.rounds[0].review_owner = ledger.rounds[0].implementation_owner

    expect(() => throwOnLintFailure(ledger, commits)).toThrow('implementation_review_same')
  })

  it('throws when QA is not codex-playwright', () => {
    const ledger = clone(loadLedger(DEFAULT_LEDGER_PATH))
    const { commits } = loadMainCommitSet()
    ledger.rounds[0].qa_owner = 'claude-playwright'

    expect(() => throwOnLintFailure(ledger, commits)).toThrow('qa_owner_invalid')
  })
})
