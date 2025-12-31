import path from 'node:path'
import { tmpdir } from 'node:os'
import { execFileSync } from 'node:child_process'
import { copyFileSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { describe, expect, it, beforeEach, afterEach } from 'vitest'
import { parseAnchor } from '../../scripts/check-backlog-triage-anchors.mjs'

const GATE = 'scripts/check-backlog-triage-anchors.mjs'
const TRIAGE = 'docs/audits/2026-07-project-backlog/outside-worklist-triage.json'
let fixtureRoot
let triageCopy

/** @returns {{ code: number, out: string }} */
function runGate() {
  try {
    const out = execFileSync('node', [GATE, '--triage-path', triageCopy], { encoding: 'utf8' })
    return { code: 0, out }
  } catch (error) {
    return { code: error.status ?? 1, out: `${error.stdout || ''}${error.stderr || ''}` }
  }
}

function mutateTriage(mutate) {
  const before = readFileSync(triageCopy, 'utf8')
  const after = mutate(before)
  expect(after, 'mutation must actually change the file, or the run below proves nothing').not.toBe(
    before
  )
  writeFileSync(triageCopy, after)
}

describe('parseAnchor', () => {
  it('reads a single line, a range, comma ranges and `;`-joined segments', () => {
    expect(parseAnchor('a.js:12')).toEqual({ ok: true, segments: [{ file: 'a.js', lines: [12] }] })
    expect(parseAnchor('a.js:12-20')).toEqual({
      ok: true,
      segments: [{ file: 'a.js', lines: [20] }],
    })
    expect(parseAnchor('a.js:1-2,9')).toEqual({
      ok: true,
      segments: [{ file: 'a.js', lines: [2, 9] }],
    })
    expect(parseAnchor('a.js:1; b/c.js:5-6')).toEqual({
      ok: true,
      segments: [
        { file: 'a.js', lines: [1] },
        { file: 'b/c.js', lines: [6] },
      ],
    })
  })

  it.each([
    ['no line at all', 'a.js'],
    ['empty', ''],
    ['line zero', 'a.js:0'],
    ['reversed range', 'a.js:20-12'],
    ['prose instead of a location', 'see the auth middleware'],
    ['no file', ':12'],
  ])('REJECTS rather than skips an unreadable anchor — %s', (_label, anchor) => {
    // A shape the parser cannot read is a shape it cannot verify. Skipping
    // unknown shapes is exactly how a checker loses its teeth.
    expect(parseAnchor(anchor).ok).toBe(false)
  })
})

describe('check-backlog-triage-anchors · teeth', () => {
  beforeEach(() => {
    fixtureRoot = mkdtempSync(path.join(tmpdir(), 'triage-fixture-'))
    triageCopy = path.join(fixtureRoot, 'triage.json')
    copyFileSync(TRIAGE, triageCopy)
  })
  afterEach(() => rmSync(fixtureRoot, { recursive: true, force: true }))

  it('passes on the ledger as it stands', () => {
    const { code, out } = runGate()
    expect(out).toContain('筆 already-fixed 的 anchor 都指向版控裡真的存在')
    expect(code).toBe(0)
  })

  it('fails when an already-fixed anchor points past the end of its file', () => {
    mutateTriage((text) =>
      text.replace(
        '"anchor": "src/lib/holdingMath.js:66-80"',
        '"anchor": "src/lib/holdingMath.js:66-9999"'
      )
    )
    const { code, out } = runGate()
    expect(out).toContain('超出檔尾')
    expect(code).toBe(1)
  })

  it('fails when an already-fixed anchor names a file that is not in version control', () => {
    mutateTriage((text) =>
      text.replace(
        '"anchor": "src/lib/holdingMath.js:66-80"',
        '"anchor": ".tmp/a-file-that-is-not-tracked.js:1"'
      )
    )
    const { code, out } = runGate()
    expect(out).toContain('不在版控裡')
    expect(code).toBe(1)
  })

  it('fails when an already-fixed verdict carries no anchor', () => {
    mutateTriage((text) => text.replace('"anchor": "src/lib/holdingMath.js:66-80",', ''))
    const { code, out } = runGate()
    expect(out).toContain('沒有 anchor')
    expect(code).toBe(1)
  })

  it('fails when the declared count stops matching the entries', () => {
    mutateTriage((text) => text.replace('"count": 249', '"count": 248'))
    const { code, out } = runGate()
    expect(out).toContain('宣告 count=248')
    expect(code).toBe(1)
  })

  it('reports the unverifiable sha256 without turning the gate red', () => {
    const { code, out } = runGate()
    // A hash nothing checks reads as integrity that does not exist — so it is
    // said out loud. Rewriting or deleting someone else's receipt is a
    // destructive verdict and needs a cross-model round, not a silent edit.
    expect(out).toContain('綁不到任何可重現的來源')
    expect(code).toBe(0)
  })
})
