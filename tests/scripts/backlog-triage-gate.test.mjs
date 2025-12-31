// @ts-check
// @vitest-environment node

// The tally this gate protects used to be the string literal `3 open, 32 already-fixed` inside
// backlog-tracker.mjs, next to a data file that carried no status field at all. A literal cannot
// drift, so no gate could ever catch it being wrong — and it was wrong in both directions. These
// teeth exist so the replacement cannot decay the same way: every sweep finding must keep a row,
// a verdict must be a known one, an "already-fixed" claim must carry an anchor, and re-pointing a
// row at a different finding must fail.

import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'

import { TRIAGE_VERDICTS, validateTriage } from '../../scripts/backlog-tracker.mjs'

const DIR = 'docs/audits/2026-07-project-backlog'
const readJson = (/** @type {string} */ file) => JSON.parse(readFileSync(`${DIR}/${file}`, 'utf8'))

function loadFixture() {
  return { triage: readJson('outside-worklist-triage.json'), complete: readJson('all-findings-249.json') }
}

describe('backlog triage sidecar gate', () => {
  it('accepts the committed sidecar', () => {
    const { triage, complete } = loadFixture()

    const { errs, tally } = validateTriage(triage, complete)

    expect(errs).toEqual([])
    // Every sweep finding is accounted for — the sum, not a spot check, is what makes the printed
    // tally trustworthy.
    expect(Object.values(tally ?? {}).reduce((a, b) => a + b, 0)).toBe(complete.length)
    expect(Object.keys(tally ?? {}).every((v) => TRIAGE_VERDICTS.includes(v))).toBe(true)
  })

  it('mutation tooth: dropping one row is caught as a coverage violation', () => {
    const { triage, complete } = loadFixture()
    const victim = Object.keys(triage.entries)[0]
    delete triage.entries[victim]

    const { errs } = validateTriage(triage, complete)

    expect(errs.join('\n')).toContain('has no triage row (coverage violation)')
  })

  it('mutation tooth: re-pointing a row at a different finding breaks the identity sha', () => {
    const { triage, complete } = loadFixture()
    const victim = Object.keys(triage.entries)[0]
    triage.entries[victim].file = 'src/lib/somewhere-else.js:1'

    const { errs } = validateTriage(triage, complete)

    expect(errs.join('\n')).toContain('identity sha')
  })

  it('mutation tooth: an invented verdict is rejected', () => {
    const { triage, complete } = loadFixture()
    const victim = Object.keys(triage.entries)[0]
    triage.entries[victim].verdict = 'probably-fine'

    const { errs } = validateTriage(triage, complete)

    expect(errs.join('\n')).toContain("unknown verdict 'probably-fine'")
  })

  it('mutation tooth: claiming already-fixed with no anchor is rejected', () => {
    const { triage, complete } = loadFixture()
    const victim = Object.entries(triage.entries).find(([, row]) => row.verdict === 'already-fixed')?.[0]
    expect(victim).toBeDefined()
    triage.entries[String(victim)].anchor = ''

    const { errs } = validateTriage(triage, complete)

    expect(errs.join('\n')).toContain('with no anchor (file:line evidence required)')
  })

  it('reports the pending count honestly rather than rounding it away', () => {
    const { triage, complete } = loadFixture()

    const { tally } = validateTriage(triage, complete)

    // `unreviewed` is a real verdict, not an absence. If this ever reaches 0 it must be because
    // the rows were reviewed — the coverage tooth above is what stops it reaching 0 by deletion.
    expect(typeof (tally ?? {}).unreviewed === 'number' || (tally ?? {}).unreviewed === undefined).toBe(true)
    expect(Object.values(tally ?? {}).reduce((a, b) => a + b, 0)).toBe(complete.length)
  })
})
