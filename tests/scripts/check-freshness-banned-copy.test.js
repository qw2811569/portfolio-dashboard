import { execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import {
  BANNED_TOKENS,
  computeGateResult,
  keyOf,
  loadAllowlist,
  scanOccurrences,
} from '../../scripts/check-freshness-banned-copy.mjs'

describe('Layer3 freshness banned-copy gate', () => {
  it('bans the post-close-contract copy family', () => {
    for (const t of [
      '資料補齊中',
      '資料更新中',
      '今日尚無資料',
      '尚未產出',
      '資料未齊',
      '無近期收盤分析',
    ]) {
      expect(BANNED_TOKENS).toContain(t)
    }
  })

  it('the committed allowlist exactly covers current src/ — no NEW drift, no STALE', () => {
    const { allow = [] } = loadAllowlist()
    const occurrences = scanOccurrences()
    const { newDrift, stale } = computeGateResult(occurrences, allow)
    expect(newDrift.map((o) => `${o.file}:${o.lineHint} ${o.token} | ${o.anchor}`)).toEqual([])
    expect(stale.map((e) => `${e.file} ${e.token} | ${e.anchor}`)).toEqual([])
  })

  it('every allowlist entry carries a known token + non-empty kind + justification', () => {
    const { allow = [] } = loadAllowlist()
    expect(allow.length).toBeGreaterThan(0)
    for (const e of allow) {
      expect(e.file, JSON.stringify(e)).toBeTruthy()
      expect(BANNED_TOKENS, `unknown token ${e.token}`).toContain(e.token)
      expect(e.anchor, JSON.stringify(e)).toBeTruthy()
      expect(String(e.kind || '').length, JSON.stringify(e)).toBeGreaterThan(0)
      expect(String(e.justification || '').length, JSON.stringify(e)).toBeGreaterThan(10)
    }
  })

  it('count-based matching: a DUPLICATE of an allowlisted line is still NEW drift', () => {
    const anchor = "return '資料補齊中'"
    const allow = [{ file: 'src/x.jsx', token: '資料補齊中', anchor }]
    const one = [{ file: 'src/x.jsx', token: '資料補齊中', anchor, lineHint: 10 }]
    expect(computeGateResult(one, allow).newDrift).toEqual([])
    const two = [...one, { file: 'src/x.jsx', token: '資料補齊中', anchor, lineHint: 99 }]
    const { newDrift } = computeGateResult(two, allow)
    expect(newDrift).toHaveLength(1)
    expect(newDrift[0].lineHint).toBe(99)
  })

  it('matches on file + token + exact anchor (not line number); reports STALE orphans', () => {
    const anchor = "return '資料補齊中'"
    const allow = [{ file: 'src/x.jsx', token: '資料補齊中', anchor }]
    expect(
      computeGateResult([{ file: 'src/x.jsx', token: '資料補齊中', anchor, lineHint: 999 }], allow)
        .newDrift
    ).toEqual([])
    expect(computeGateResult([], allow).stale).toHaveLength(1)
    const res = computeGateResult(
      [{ file: 'src/x.jsx', token: '資料補齊中', anchor: "toast('資料補齊中')", lineHint: 1 }],
      allow
    )
    expect(res.newDrift).toHaveLength(1)
    expect(res.stale).toHaveLength(1)
  })

  it('keyOf is file+token+anchor only (line-number independent, separator-safe)', () => {
    const a = keyOf({ file: 'src/x.jsx', token: '資料補齊中', anchor: 'foo', lineHint: 1 })
    const b = keyOf({ file: 'src/x.jsx', token: '資料補齊中', anchor: 'foo', lineHint: 2 })
    expect(a).toBe(b)
    expect(a.includes(' ')).toBe(false)
  })

  it('the CLI exits 0 with an OK message on the current (clean) tree', () => {
    const out = execFileSync('node', ['scripts/check-freshness-banned-copy.mjs'], {
      cwd: process.cwd(),
      encoding: 'utf8',
    })
    expect(out).toMatch(/\[freshness-gate\] OK ·/)
  })

  it('the gate script source is plain text (no NUL bytes → reviewable in git diff)', () => {
    const src = readFileSync('scripts/check-freshness-banned-copy.mjs')
    expect(src.includes(0x00)).toBe(false)
  })
})
