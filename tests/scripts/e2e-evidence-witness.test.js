// @ts-check
// #18 (decision 2026-10-03-e2e-evidence-output, Codex R6 F3): the browser witness's own judgment — what counts as a
// change under the protected roots, and the only runner files it may let appear. Pure functions; the browser run
// itself is scripts/e2e-evidence-witness.mjs in CI.
import { describe, expect, it } from 'vitest'
import { inventoryDiff, runnerFilesAllowed } from '../../scripts/e2e-evidence-witness.mjs'

const OUT = 'tests/e2e/snapshots/e2e-evidence-witness-forbidden'
const inv = (entries) => new Map(Object.entries(entries))
const before = inv({ 'tests/e2e/snapshots/chromium/01-home.png': 'h1', 'docs/qa/x.md': 'h2' })

describe('inventoryDiff', () => {
  it('reports new, changed and gone files', () => {
    const after = inv({
      'tests/e2e/snapshots/chromium/01-home.png': 'CHANGED',
      'docs/qa/new.png': 'h3',
    })
    expect(inventoryDiff(before, after).sort()).toEqual([
      'changed tests/e2e/snapshots/chromium/01-home.png',
      'gone docs/qa/x.md',
      'new docs/qa/new.png',
    ])
  })

  it('an allowed path is exempt only when it is NEW — never a change to an existing file', () => {
    const after = inv({ ...Object.fromEntries(before), 'docs/qa/x.md': 'CHANGED' })
    expect(inventoryDiff(before, after, new Set(['docs/qa/x.md']))).toEqual([
      'changed docs/qa/x.md',
    ])
  })
})

describe('runnerFilesAllowed', () => {
  const ROOT = '/repo'
  const ctx = (name, project) => `${OUT}/evidence-witness-${name}-${project}/error-context.md`
  /** one report entry: a failed result whose error-context attachment Playwright recorded at `file` */
  const failed = (project, file, extra = {}) => ({
    project,
    results: [
      {
        status: 'failed',
        attachments: [{ name: 'error-context', path: `${ROOT}/${file}` }],
        ...extra,
      },
    ],
  })
  const allowedFor = (after, tests) => runnerFilesAllowed(before, after, OUT, tests, ROOT)

  it('allows the root .last-run.json and exactly the error contexts the report attached to failed results', () => {
    const after = inv({
      ...Object.fromEntries(before),
      [`${OUT}/.last-run.json`]: 'r',
      [ctx('page', 'witness-alpha')]: 'e1',
      [ctx('page', 'witness-beta')]: 'e2',
    })
    const tests = [
      failed('witness-alpha', ctx('page', 'witness-alpha')),
      failed('witness-beta', ctx('page', 'witness-beta')),
    ]
    expect(inventoryDiff(before, after, allowedFor(after, tests))).toEqual([])
  })

  it('a .last-run.json anywhere else (e.g. under docs/) is NOT exempt', () => {
    const after = inv({ ...Object.fromEntries(before), 'docs/qa/r6/.last-run.json': 'r' })
    expect(inventoryDiff(before, after, allowedFor(after, []))).toEqual([
      'new docs/qa/r6/.last-run.json',
    ])
  })

  it('R9 M13b: a correctly shaped error context the report never attached is NOT exempt, even with failures to spare', () => {
    const fake = `${OUT}/invented-not-a-failed-test-witness-alpha/error-context.md`
    const after = inv({ ...Object.fromEntries(before), [fake]: 'forged' })
    // six failed results whose own contexts went elsewhere (the M13b redirection)
    const tests = Array.from({ length: 6 }, (_, i) =>
      failed('witness-alpha', `.playwright-artifacts/elsewhere/${i}/error-context.md`)
    )
    expect(inventoryDiff(before, after, allowedFor(after, tests))).toEqual([`new ${fake}`])
  })

  it.each([
    ['a passed result', { status: 'passed' }],
    ['a skipped result', { status: 'skipped' }],
  ])('an error context attached to %s is NOT exempt', (_label, extra) => {
    const file = ctx('page', 'witness-alpha')
    const after = inv({ ...Object.fromEntries(before), [file]: 'e' })
    expect(
      inventoryDiff(before, after, allowedFor(after, [failed('witness-alpha', file, extra)]))
    ).toEqual([`new ${file}`])
  })

  it('a result with two error-context attachments exempts neither', () => {
    const a = ctx('page', 'witness-alpha')
    const b = ctx('locator', 'witness-alpha')
    const after = inv({ ...Object.fromEntries(before), [a]: 'e1', [b]: 'e2' })
    const tests = [
      {
        project: 'witness-alpha',
        results: [
          {
            status: 'failed',
            attachments: [
              { name: 'error-context', path: `${ROOT}/${a}` },
              { name: 'error-context', path: `${ROOT}/${b}` },
            ],
          },
        ],
      },
    ]
    expect(inventoryDiff(before, after, allowedFor(after, tests)).sort()).toEqual(
      [`new ${a}`, `new ${b}`].sort()
    )
  })

  it('an attachment in another project’s directory is NOT exempt', () => {
    const file = ctx('page', 'witness-beta')
    const after = inv({ ...Object.fromEntries(before), [file]: 'e' })
    expect(
      inventoryDiff(before, after, allowedFor(after, [failed('witness-alpha', file)]))
    ).toEqual([`new ${file}`])
  })

  it.each([
    [
      `${OUT}/evidence-witness-page-witness-alpha/screenshots/same-name.png`,
      'a PNG in a test directory',
    ],
    [`${OUT}/same-name.png`, 'a PNG at the output root'],
    [
      `${OUT}/evidence-witness-page-other-project/error-context.md`,
      'an error context of a non-witness project',
    ],
    [`${OUT}/a/b/error-context.md`, 'an error context two levels down'],
  ])('%s is not exempt even when the report attached it (%s)', (file) => {
    const after = inv({ ...Object.fromEntries(before), [file]: 'x' })
    const tests = [failed('witness-alpha', file), failed('other-project', file)]
    expect(inventoryDiff(before, after, allowedFor(after, tests))).toEqual([`new ${file}`])
  })
})
