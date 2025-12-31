import path from 'node:path'
import { tmpdir } from 'node:os'
import { execFileSync } from 'node:child_process'
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { DECISION_SUBJECTS } from '../../scripts/check-owner-decision-refs.mjs'

const GATE = 'scripts/check-owner-decision-refs.mjs'
const SOURCE = 'docs/decisions/2026-08-29-redesign-owner-decisions.md'
const TARGET = 'docs/decisions/2026-08-30-event-prediction-self-evolution-loop.md'
let fixtureRoot

function runGate() {
  try {
    return {
      code: 0,
      out: execFileSync('node', [GATE, '--content-root', fixtureRoot], { encoding: 'utf8' }),
    }
  } catch (error) {
    return { code: error.status ?? 1, out: `${error.stdout || ''}${error.stderr || ''}` }
  }
}

function mutate(relative, fn) {
  const file = path.join(fixtureRoot, relative)
  const before = readFileSync(file, 'utf8')
  const after = fn(before)
  expect(after, 'mutation must actually change the file').not.toBe(before)
  writeFileSync(file, after)
}

describe('check-owner-decision-refs', () => {
  beforeEach(() => {
    fixtureRoot = mkdtempSync(path.join(tmpdir(), 'decision-fixture-'))
    for (const file of [SOURCE, TARGET]) {
      const copy = path.join(fixtureRoot, file)
      mkdirSync(path.dirname(copy), { recursive: true })
      copyFileSync(file, copy)
    }
  })
  afterEach(() => rmSync(fixtureRoot, { recursive: true, force: true }))

  it('passes on the repo as it stands', () => {
    const { code, out } = runGate()
    expect(out).toContain('都對得上')
    expect(code).toBe(0)
  })

  it('catches the exact mix-up that reached main (decision-ref-fixture)', () => {
    // decision-ref-fixture — this line writes a deliberately wrong reference.
    mutate(TARGET, (text) => text.replace('裁定（D6', '裁定（D5'))
    const { code, out } = runGate()
    expect(out).toContain('提到「每週研究覆盤」（那是 D6）卻寫 D5')
    expect(code).toBe(1)
  })

  it('catches a renamed heading instead of quietly checking nothing', () => {
    // If the source document's wording drifts, the subject table stops matching
    // anything and the gate would pass while proving zero. That must be loud.
    mutate(SOURCE, (text) => text.replace('## D8 · 巨大頁名：', '## D8 · 頁首標題：'))
    const { code, out } = runGate()
    expect(out).toContain('對照表裡的字')
    expect(code).toBe(1)
  })

  it('catches a decision number that disappears from the source', () => {
    mutate(SOURCE, (text) => text.replace('## D6 · ', '## D9 · '))
    const { code, out } = runGate()
    expect(out).toContain('沒有 `## D6 ·` 這個標題')
    expect(code).toBe(1)
  })

  it('names a discriminator for every decision', () => {
    // A subject list that is empty, or that reuses a neighbour's words, cannot
    // catch an off-by-one — which is the only error this gate exists for.
    const source = readFileSync(SOURCE, 'utf8')
    for (const [id, subjects] of Object.entries(DECISION_SUBJECTS)) {
      expect(subjects.length, `${id} 沒有辨識字`).toBeGreaterThan(0)
      const others = Object.entries(DECISION_SUBJECTS).filter(([key]) => key !== id)
      for (const subject of subjects) {
        const clash = others.find(([, words]) => words.includes(subject))
        expect(clash, `${id} 的「${subject}」也被 ${clash?.[0]} 用了`).toBeUndefined()
        expect(source, `${id} 的「${subject}」不在來源文件裡`).toContain(subject)
      }
    }
  })
})
