// @ts-check
/**
 * Loop trio-verdict parser — robust reading of the inconsistent verdict tiers the three reviewers emit.
 * Fixtures below are distilled from real marathon review docs (approve / approve_with_findings / block,
 * JSON and prose scores). The key contract: approve_with_findings and any sub-10 score are NOT a clean
 * 10/10/10, and the latest round drives merge-readiness.
 */
import { describe, it, expect } from 'vitest'

import { parseReviewDoc, latestRoundReadiness } from '../../scripts/loop/trio-verdict.mjs'

const clean = (r, agent) =>
  `## R${r} · ${agent} · 2026-06-28\nLooks correct.\n\`\`\`json\n{ "status": "APPROVE", "score": "10/10/10", "blockers": [], "summary": "ok" }\n\`\`\`\n`
const withFindings = (r, agent) =>
  `## R${r} · ${agent} · 2026-06-28\nGood but note a gap.\n{ "status": "approve_with_findings", "score": "9/10", "blockers": [] }\n`
const block = (r, agent) =>
  `## R${r} · ${agent} · 2026-06-28\n### Blocker\n- [P1] real regression here.\n{ "status": "BLOCK", "score": "8/10", "blockers": ["regression"] }\n`
const prose = (r, agent) =>
  `## R${r} · ${agent} · 2026-06-28\nVerdict: APPROVE. Score: 10/10/10. No blockers.\n`

describe('loop/trio-verdict · parseReviewDoc', () => {
  it('reads a clean 10/10/10 approve as isClean10, no blocker', () => {
    const [v] = parseReviewDoc(clean(1, 'Codex'))
    expect(v).toMatchObject({
      round: 1,
      agent: 'Codex',
      status: 'approve',
      score: '10/10/10',
      isClean10: true,
      hasBlockers: false,
    })
  })

  it('R9-B1: punctuation-wrapped qualifier still reads as with-findings, not clean approve', () => {
    // `APPROVE (with notes)` / `APPROVE; with findings` / `APPROVE: with notes` — 標點把 qualifier
    // 跟 approve 隔開，R9 前的 [\s,_-] normalize 讀成 bare clean approve
    for (const status of [
      'APPROVE (with notes)',
      'APPROVE; with findings',
      'APPROVE: with notes',
    ]) {
      const doc =
        `## R1 · Codex · 2026-06-28\nStatus: ${status}. Score: 10/10/10.\n` +
        `## R1 · Qwen · 2026-06-28\nStatus: APPROVE. Score: 10/10/10.\n`
      expect(latestRoundReadiness(doc).ready, status).toBe(false)
    }
  })

  it('does NOT treat approve_with_findings (9/10) as a clean 10/10/10', () => {
    const [v] = parseReviewDoc(withFindings(1, 'Codex'))
    expect(v.status).toBe('approve_with_findings')
    expect(v.isClean10).toBe(false)
  })

  it('reads a BLOCK as a blocker and not clean', () => {
    const [v] = parseReviewDoc(block(2, 'Codex'))
    expect(v.status).toBe('block')
    expect(v.isClean10).toBe(false)
    expect(v.hasBlockers).toBe(true)
  })

  it('reads a prose "Score: 10/10/10" verdict', () => {
    const [v] = parseReviewDoc(prose(1, 'Qwen'))
    expect(v.score).toBe('10/10/10')
    expect(v.isClean10).toBe(true)
  })

  it('an 8/10/10 (one dim below 10) is not clean', () => {
    const [v] = parseReviewDoc(
      `## R1 · Qwen · 2026-06-28\n{ "status": "approve_with_finding", "score": "8/10/10" }\n`
    )
    expect(v.isClean10).toBe(false)
  })

  // --- Real marathon verdict formats (distilled from review-ledger.md / review-a11y.md) ---

  it('reads a standalone prose "Status: BLOCK" line (no JSON, no "verdict" keyword) — F1', () => {
    const [v] = parseReviewDoc(
      `## R1 · Codex · 2026-06-28\nStatus: BLOCK\n- the severity check passes off as error.\nScore: 7/10\n`
    )
    expect(v.status).toBe('block')
    expect(v.isClean10).toBe(false)
    expect(v.hasBlockers).toBe(true)
  })

  it('reads "Status: PASS" as a clean approve', () => {
    const [v] = parseReviewDoc(`## R2 · Codex · 2026-06-28\nStatus: PASS\nScore: 10/10/10\n`)
    expect(v.status).toBe('approve')
    expect(v.isClean10).toBe(true)
  })

  it('reads a score buried in a bold verdict headline with no "Score:" word — F2', () => {
    const [v] = parseReviewDoc(
      `## R3 · Qwen · 2026-06-28\n**Verdict: APPROVE — 10/10/10. closes every vector.**\n`
    )
    expect(v.status).toBe('approve')
    expect(v.score).toBe('10/10/10')
    expect(v.isClean10).toBe(true)
    expect(v.hasBlockers).toBe(false)
  })

  it('does not let a 2-part "9/9 tests pass" line beat the real 3-part verdict score', () => {
    const [v] = parseReviewDoc(
      `## R1 · Qwen · 2026-06-28\n9/9 synthetic tests pass.\n**Verdict: APPROVE — 10/10/10.**\n`
    )
    expect(v.score).toBe('10/10/10')
    expect(v.isClean10).toBe(true)
  })

  it('treats "APPROVE WITH FOLLOWUP" prose as approve_with_findings, not clean — B3', () => {
    const [v] = parseReviewDoc(
      `## R1 · Codex · 2026-06-28\nVerdict: APPROVE WITH FOLLOWUP. Score: 10/10/10.\n`
    )
    expect(v.status).toBe('approve_with_findings')
    expect(v.isClean10).toBe(false)
  })

  it('treats "APPROVE_WITH_FINDINGS" (underscores) prose as approve_with_findings', () => {
    const [v] = parseReviewDoc(
      `## R1 · Qwen · 2026-06-28\nVerdict: APPROVE_WITH_FINDINGS. Score: 10/10/10.\n`
    )
    expect(v.status).toBe('approve_with_findings')
    expect(v.isClean10).toBe(false)
  })

  it('does NOT false-positive hasBlockers on "not a blocker" / "無 blocker" prose — F3', () => {
    const en = parseReviewDoc(
      `## R1 · Codex · 2026-06-28\nVerdict: APPROVE. Score: 10/10/10. The nit is not a blocker.\n`
    )[0]
    expect(en.hasBlockers).toBe(false)
    expect(en.isClean10).toBe(true)
    const zh = parseReviewDoc(
      `## R1 · Qwen · 2026-06-28\n**Verdict: APPROVE — 10/10/10. 無 blocker。**\n`
    )[0]
    expect(zh.hasBlockers).toBe(false)
    expect(zh.isClean10).toBe(true)
  })

  it('still catches a real [P1] tag even when a distant "No blockers" sentence exists — B4', () => {
    const [v] = parseReviewDoc(
      `## R1 · Codex · 2026-06-28\nSummary: No blockers overall in the happy path.\n### Issue\n- [P1] totalTodayPnl dilutes a null into 0 and reaches the AI prompt.\nScore: 8/10/10\n`
    )
    expect(v.hasBlockers).toBe(true)
    expect(v.isClean10).toBe(false)
  })

  it('isClean10 rejects a 2-axis 10/10 and a 4-axis 10/10/10/9 — F4/B2', () => {
    const twoAxis = parseReviewDoc(
      `## R1 · Codex · 2026-06-28\nScore: 10/10\nVerdict: APPROVE\n`
    )[0]
    expect(twoAxis.isClean10).toBe(false)
    const fourAxis = parseReviewDoc(
      `## R1 · Qwen · 2026-06-28\nScore: 10/10/10/9\nVerdict: APPROVE\n`
    )[0]
    expect(fourAxis.isClean10).toBe(false)
  })

  // --- R2 trio blockers (Codex R2-B1/B2/B3 + Qwen P1) ---

  it('treats hyphenated "approve-with-finding" as approve_with_findings, not clean — R2-B3', () => {
    for (const phrase of [
      'approve-with-finding',
      'approve-with-followups',
      'APPROVE-WITH-CONCERN',
      'approve-but-minor',
    ]) {
      const [v] = parseReviewDoc(
        `## R1 · Codex · 2026-06-29\nVerdict: ${phrase}. Score: 10/10/10\n`
      )
      expect(v.status, phrase).toBe('approve_with_findings')
      expect(v.isClean10, phrase).toBe(false)
    }
  })

  it('treats past-tense "APPROVED WITH FINDINGS" (with D) as approve_with_findings — R5-B1', () => {
    for (const phrase of [
      'APPROVED WITH FINDINGS',
      'approved-with-followup',
      'APPROVED_WITH_CONCERNS',
      'Approved With Caveats',
    ]) {
      const [v] = parseReviewDoc(
        `## R1 · Codex · 2026-06-29\nVerdict: ${phrase}. Score: 10/10/10\n`
      )
      expect(v.status, phrase).toBe('approve_with_findings')
      expect(v.isClean10, phrase).toBe(false)
    }
    // bare past-tense APPROVED stays clean
    expect(
      parseReviewDoc(`## R1 · Codex · 2026-06-29\nVerdict: APPROVED. Score: 10/10/10\n`)[0].status
    ).toBe('approve')
  })

  it('comma-separated and non-approve-verb "with findings" downgrade to approve_with_findings — R6-B1', () => {
    const findings = [
      'approve, with findings',
      'APPROVE, WITH CONCERNS',
      'PASS WITH FINDINGS',
      'pass, with minor issues',
      'LGTM with caveats',
      'approve with a few concerns',
      'approve but minor issues remain',
    ]
    for (const phrase of findings) {
      const [v] = parseReviewDoc(
        `## R1 · Codex · 2026-06-29\nVerdict: ${phrase}. Score: 10/10/10\n`
      )
      expect(v.status, phrase).toBe('approve_with_findings')
      expect(v.isClean10, phrase).toBe(false)
    }
  })

  it('any "approve with <X>" qualifier (notes/comments/anything) is not clean unless positive/negated — R7', () => {
    for (const phrase of [
      'APPROVE WITH NOTES',
      'approve with comments',
      'approve with reservations',
      'PASS WITH NOTES',
      'approve, with some remarks',
    ]) {
      const [v] = parseReviewDoc(
        `## R1 · Codex · 2026-06-29\nVerdict: ${phrase}. Score: 10/10/10\n`
      )
      expect(v.status, phrase).toBe('approve_with_findings')
      expect(v.isClean10, phrase).toBe(false)
    }
    // positive / negated qualifiers stay a clean approve
    for (const phrase of [
      'approve with confidence',
      'approve with no concerns',
      'approve without reservations',
      'approve but no blockers',
      'approve but none blocks',
      'approve with none of the concerns',
    ]) {
      const [v] = parseReviewDoc(
        `## R1 · Codex · 2026-06-29\nVerdict: ${phrase}. Score: 10/10/10\n`
      )
      expect(v.status, phrase).toBe('approve')
      expect(v.isClean10, phrase).toBe(true)
    }
  })

  it('a mixed clause (a clean qualifier AND a reservation qualifier) is NOT clean — R8-B1', () => {
    const mixed = [
      'approve with no blockers but minor notes',
      'approve with no concerns but caveats remain',
      'approve but no blockers, with comments',
      'approve with confidence but some findings',
    ]
    for (const phrase of mixed) {
      const [v] = parseReviewDoc(
        `## R1 · Codex · 2026-06-29\nVerdict: ${phrase}. Score: 10/10/10\n`
      )
      expect(v.status, phrase).toBe('approve_with_findings')
      expect(v.isClean10, phrase).toBe(false)
    }
  })

  it('a clean approve clause that merely mentions "block"/"findings" without a qualifier stays approve — R6-B1 guard', () => {
    const cleans = [
      ['Verdict: approve, no blockers found.', 'approve'],
      ['Verdict: APPROVE — all blockers resolved.', 'approve'],
      ['Verdict: approve but no blockers remain.', 'approve'],
      ['Verdict: pass, nothing blocks merge.', 'approve'],
    ]
    for (const [line, expected] of cleans) {
      const [v] = parseReviewDoc(`## R1 · Codex · 2026-06-29\n${line}\nScore: 10/10/10\n`)
      expect(v.status, line).toBe(expected)
      expect(v.isClean10, line).toBe(true)
    }
  })

  it('still reads "approve with no concerns" / "approve without reservations" as a clean approve', () => {
    const a = parseReviewDoc(
      `## R1 · Codex · 2026-06-29\nVerdict: approve with no concerns. Score: 10/10/10\n`
    )[0]
    expect(a.status).toBe('approve')
    expect(a.isClean10).toBe(true)
    const b = parseReviewDoc(
      `## R1 · Qwen · 2026-06-29\nVerdict: approve without reservations. Score: 10/10/10\n`
    )[0]
    expect(b.status).toBe('approve')
  })

  it('parses a table verdict row APPROVE_WITH_FINDINGS as not clean even with a 10/10/10 score row — R2-B1', () => {
    const [v] = parseReviewDoc(
      `## R4 · Codex · 2026-06-29\n| Field | Value |\n|---|---|\n| Verdict | APPROVE_WITH_FINDINGS |\n| Score | 10/10/10 |\n| Blockers | [] |\n`
    )
    expect(v.status).toBe('approve_with_findings')
    expect(v.isClean10).toBe(false)
  })

  it('parses a table verdict row APPROVE as a clean approve', () => {
    const [v] = parseReviewDoc(
      `## R4 · Codex · 2026-06-29\n| Verdict | APPROVE |\n| Score | 10/10/10 |\n`
    )
    expect(v.status).toBe('approve')
    expect(v.isClean10).toBe(true)
  })

  it('does NOT treat a status:null section as clean just because it carries a 10/10/10 score — R2-B1 core', () => {
    const [v] = parseReviewDoc(
      `## R1 · Codex · 2026-06-29\nSome freeform notes mention 10/10/10 somewhere with no verdict word.\n`
    )
    expect(v.status).toBe(null)
    expect(v.isClean10).toBe(false)
  })

  it('an empty JSON blockers:[] does NOT mask a later concrete [P1] line — R2-B2', () => {
    const [v] = parseReviewDoc(
      `## R5 · Codex · 2026-06-29\n{ "status": "approve", "score": "10/10/10", "blockers": [] }\nLater correction:\n- [P1] current production breakage.\n`
    )
    expect(v.hasBlockers).toBe(true)
    expect(v.isClean10).toBe(true) // status approve + score 10/10/10; readiness still blocked via hasBlockers
  })

  it('reads Status: BLOCKED → block and Status: SHIP → approve', () => {
    expect(parseReviewDoc(`## R1 · Codex · 2026-06-29\nStatus: BLOCKED\n`)[0].status).toBe('block')
    expect(
      parseReviewDoc(`## R1 · Codex · 2026-06-29\nStatus: SHIP\nScore: 10/10/10\n`)[0].status
    ).toBe('approve')
  })

  it('ignores ## R headers inside a fenced code block (sample repros) — R3-B1', () => {
    const doc =
      `## R1 · Codex · 2026-06-29\nStatus: BLOCK\n- [P1] real blocker.\n` +
      'Here is a repro fixture:\n```md\n## R99 · Codex · 2026-06-29\nVerdict: APPROVE. Score: 10/10/10.\n## R99 · Qwen · 2026-06-29\nVerdict: APPROVE. Score: 10/10/10.\n```\nEnd of repro.\n'
    const verdicts = parseReviewDoc(doc)
    expect(verdicts.map((v) => v.round)).toEqual([1]) // only the real R1, not the fenced R99
    expect(verdicts[0].status).toBe('block')
  })

  it('handles ~~~ fences and a tilde fence does not close a backtick fence', () => {
    const doc = `## R1 · Codex · 2026-06-29\nVerdict: APPROVE. Score: 10/10/10. No blockers.\n~~~\n## R50 · Qwen · 2026-06-29\n~~~\n`
    expect(parseReviewDoc(doc).map((v) => v.round)).toEqual([1])
  })

  it('CJK negation/resolution around a [P1] tag does not false-positive hasBlockers — R3-F1', () => {
    const negated = [
      '無 [P1] 問題',
      '沒有 [P1] blocker',
      '[P1] 已修',
      '[P1] 已修復',
      '[P1] 已解決',
      '[P1] 不適用',
    ]
    for (const body of negated) {
      const [v] = parseReviewDoc(
        `## R1 · Codex · 2026-06-29\nVerdict: APPROVE. Score: 10/10/10.\n${body}\n`
      )
      expect(v.hasBlockers, body).toBe(false)
    }
    // A real unresolved CJK-context [P1] still trips.
    const [real] = parseReviewDoc(
      `## R1 · Codex · 2026-06-29\n- [P1] 這是真的會壞的問題。\nScore: 8/10/10\n`
    )
    expect(real.hasBlockers).toBe(true)
  })

  it('does not let non-negating 不錯/沒錯/不過 hide a real [P1] — over-broad CJK guard', () => {
    for (const body of ['不錯，但 [P1] 確實會壞', '沒錯，[P1] 是真問題', '不過 [P1] 仍未解決']) {
      const [v] = parseReviewDoc(`## R1 · Codex · 2026-06-29\n${body}\nScore: 8/10/10\n`)
      expect(v.hasBlockers, body).toBe(true)
    }
  })

  // --- R4 trio blockers (Codex R4-B1/B3 fence robustness + Qwen R4-Q1 bold colon) ---

  it('parses the dominant bold format **Verdict**: / **Score**: (colon OUTSIDE bold) — R4-Q1', () => {
    const variants = [
      ['- **Verdict**: approve', 'approve'],
      ['**Verdict**: APPROVE WITH FOLLOWUP', 'approve_with_findings'],
      ['**Verdict**: approve-with-finding', 'approve_with_findings'],
      ['- **Status**: BLOCK', 'block'],
      ['**Verdict:** approve', 'approve'], // colon inside bold still works
    ]
    for (const [line, expected] of variants) {
      const [v] = parseReviewDoc(`## R1 · Codex · 2026-06-29\n${line}\n- **Score**: 10/10/10\n`)
      expect(v.status, line).toBe(expected)
    }
    const [scored] = parseReviewDoc(
      `## R1 · Codex · 2026-06-29\n- **Verdict**: approve\n- **Score**: 10/10/10\n`
    )
    expect(scored.score).toBe('10/10/10')
    expect(scored.isClean10).toBe(true)
  })

  it('a triple-backtick line does NOT close a four-backtick fence (CommonMark length) — R4-B1', () => {
    const doc =
      '## R1 · Codex · 2026-06-29\nStatus: BLOCK\n- [P1] real blocker.\n' +
      '````md\n' + // four-backtick outer fence
      '```md\n## R99 · Codex · 2026-06-29\nVerdict: APPROVE. Score: 10/10/10.\n```\n' + // inner triple fence must NOT close the outer
      '## R99 · Qwen · 2026-06-29\nVerdict: APPROVE. Score: 10/10/10.\n' +
      '````\n' + // four-backtick close
      'End.\n'
    const verdicts = parseReviewDoc(doc)
    expect(verdicts.map((v) => v.round)).toEqual([1]) // the fake R99 headers stay fenced
    expect(verdicts[0].status).toBe('block')
  })

  it('bare LGTM and emoji-only verdicts stay null (conservative by-design) — R4-F1/F2', () => {
    expect(parseReviewDoc(`## R1 · Codex · 2026-06-29\nLGTM\nScore: 10/10/10\n`)[0].status).toBe(
      null
    )
    expect(parseReviewDoc(`## R1 · Codex · 2026-06-29\n✅\nScore: 10/10/10\n`)[0].status).toBe(null)
  })
})

describe('loop/trio-verdict · latestRoundReadiness', () => {
  it('is ready only when BOTH agents are clean 10/10/10 in the latest round', () => {
    const doc = withFindings(1, 'Codex') + clean(1, 'Qwen') + clean(2, 'Codex') + clean(2, 'Qwen')
    const r = latestRoundReadiness(doc)
    expect(r.round).toBe(2)
    expect(r.ready).toBe(true)
    expect(r.allClean10).toBe(true)
  })

  it('is NOT ready when the latest round still has a blocker', () => {
    const doc = clean(1, 'Qwen') + block(1, 'Codex')
    const r = latestRoundReadiness(doc)
    expect(r.round).toBe(1)
    expect(r.ready).toBe(false)
    expect(r.anyBlocker).toBe(true)
  })

  it('is NOT ready when one expected agent is missing from the latest round', () => {
    const r = latestRoundReadiness(clean(1, 'Codex'))
    expect(r.ready).toBe(false)
    expect(r.missing).toContain('Qwen')
  })

  it('a mixed latest round (one clean, one with-findings) is not ready', () => {
    const doc = clean(1, 'Codex') + withFindings(1, 'Qwen')
    expect(latestRoundReadiness(doc).ready).toBe(false)
  })

  it('matches agent names case-insensitively (lowercase header is not a silent miss) — Qwen R2', () => {
    const doc =
      `## R1 · codex · 2026-06-29\nVerdict: APPROVE. Score: 10/10/10. No blockers.\n` +
      `## R1 · qwen · 2026-06-29\nVerdict: APPROVE. Score: 10/10/10. No blockers.\n`
    const r = latestRoundReadiness(doc)
    expect(r.missing).toEqual([])
    expect(r.ready).toBe(true)
  })

  it('is NOT ready when a table APPROVE_WITH_FINDINGS verdict sits in the latest round — R2-B1', () => {
    const doc =
      clean(1, 'Codex') +
      `## R1 · Qwen · 2026-06-29\n| Verdict | APPROVE_WITH_FINDINGS |\n| Score | 10/10/10 |\n`
    expect(latestRoundReadiness(doc).ready).toBe(false)
  })

  it('#870 Codex P1: annotated/info-string lines are NOT closers — fenced fake R99 stays fenced', () => {
    // 外層合法 triple fence 內含 ```md 與 ```（反引號 fence 閉合） 兩種「偽 closer」；
    // 真 R1 = NOT LGTM，fence 內雙 R99 全套假 signal。舊 prefix-only 規則把偽 closer
    // 當真，R99 漏出 fence 成真 latest round → 假綠。CommonMark 正解：全部留在 fence 內。
    const doc =
      '## R1 · Codex · 2026-06-29\nStatus: BLOCK. NOT LGTM.\n' +
      '```\n' +
      '```md\n' +
      '## R99 · Codex · 2026-06-29\nVerdict: APPROVE. Score: 10/10/10.\n' +
      '```（反引號 fence 閉合）\n' +
      '## R99 · Qwen · 2026-06-29\nVerdict: APPROVE. Score: 10/10/10.\n' +
      '```\n'
    const verdicts = parseReviewDoc(doc)
    expect(verdicts.map((v) => v.round)).toEqual([1]) // R99 全被 fence 吞住
    expect(verdicts[0].status).toBe('block')
    expect(latestRoundReadiness(doc, ['Codex']).ready).toBe(false)
  })

  it('an unclosed code fence makes the whole doc uncertain → never ready — R4-B3', () => {
    // #870 delta3 重構（Codex：mutation 必須讓 readiness 本身翻紅，不能靠 metadata 斷言
    // 或 duplicate-section 副作用擋）：fence 開在「既有」R2 Qwen section 的 body 尾端 ——
    // 不新增 section、無 agent 重複。可見輪全 clean；被吞的是純 prose block（block() 的
    // JSON 會穿 full-body 掃描、clean() 的裸 ``` 會閉外層，都不能用）。
    // 拔掉 safe-fail：latest R2 雙 clean → ready=true（假綠）；safe-fail 在 → false。
    const doc =
      clean(1, 'Codex') +
      clean(1, 'Qwen') +
      clean(2, 'Codex') +
      clean(2, 'Qwen') +
      '```md\n' + // unclosed fence opened at the tail of R2 Qwen body — no new section
      '## R3 · Codex · 2026-06-29\nVerdict: BLOCK. real regression swallowed by fence.\n'
    const r = latestRoundReadiness(doc)
    // ready 斷言排第一：mutation（拔 safe-fail）必須紅在安全語意本身，
    // 不能紅在 unclosedFence metadata（normal path 硬編碼 false 會先攔）
    expect(r.ready).toBe(false)
    expect(r.unclosedFence).toBe(true)
  })

  it('CRLF bare closer（```\\r）仍是合法 closer — 不因行尾 \\r 誤判 unclosed（#870 delta3）', () => {
    const doc =
      '## R1 · Codex · 2026-06-28\r\nStatus: BLOCK\r\n' +
      '```md\r\n## R99 · Qwen · 2026-06-28\r\nVerdict: APPROVE. Score: 10/10/10.\r\n```\r\n' +
      'End.\r\n'
    const verdicts = parseReviewDoc(doc)
    expect(verdicts.map((v) => v.round)).toEqual([1]) // R99 留在 fence 內
    expect(latestRoundReadiness(doc, ['Codex']).unclosedFence).toBe(false)
  })
})
