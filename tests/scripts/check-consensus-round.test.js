import { execFileSync } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'

const SCRIPT = join(process.cwd(), 'scripts/check-consensus-round.mjs')
const tmps = []
afterEach(() => {
  while (tmps.length) rmSync(tmps.pop(), { recursive: true, force: true })
})

function doc(lines) {
  const dir = mkdtempSync(join(tmpdir(), 'consensus-'))
  tmps.push(dir)
  const f = join(dir, 'reviews.md')
  writeFileSync(f, lines.join('\n'))
  return f
}

function run(file, ...flags) {
  try {
    const out = execFileSync('node', [SCRIPT, file, ...flags], { encoding: 'utf8' })
    return { code: 0, out }
  } catch (err) {
    return { code: err.status, out: `${err.stdout || ''}${err.stderr || ''}` }
  }
}

// 兩 peer 互相引用 + 各自簽字的最小合格輪
function converged({ codexVerdict = '我同意 merge', qwenVerdict = '我同意 merge' } = {}) {
  return [
    '## R1 · Codex · 2026-07-26',
    'SIGN-OFF：初盤。',
    '## R2 · Qwen · 2026-07-26',
    '引用 Codex 原文「初盤」逐條回應。',
    `PROBES: malformed, cross-surface, consumer-trace, scope-auth`,
    `SIGN-OFF：${qwenVerdict}，保留：無。`,
    '## R2 · Codex · 2026-07-26',
    '我已讀 Qwen 上段原文並回應其引述。',
    `PROBES: malformed, cross-surface, consumer-trace, scope-auth`,
    `SIGN-OFF：${codexVerdict}，保留：無。`,
  ]
}

describe('check-consensus-round — verdict 分歧自動對決（retro 共推第一名）', () => {
  it('雙 agree → PASS', () => {
    const r = run(doc(converged()), '--require-signoff')
    expect(r.code).toBe(0)
    expect(r.out).toContain('PASS')
  })

  it('一 agree 一 block → FAIL + 對決輪指令（#859 四輪分歧 class 不准再綠）', () => {
    const r = run(
      doc(converged({ codexVerdict: '我不同意 merge，blocker：[x.md:1]' })),
      '--require-signoff'
    )
    expect(r.code).toBe(1)
    expect(r.out).toContain('VERDICT 分歧')
    expect(r.out).toContain('對決輪')
  })

  it('NOT LGTM / LGTM 字樣同樣觸發分歧', () => {
    const r = run(doc(converged({ codexVerdict: 'NOT LGTM', qwenVerdict: 'LGTM' })))
    expect(r.code).toBe(1)
    expect(r.out).toContain('VERDICT 分歧')
  })

  it('引述對方舊 verdict 後自己簽新的 → 以最後出現者為準（不誤判）', () => {
    const lines = converged()
    lines[7] = '我已讀 Qwen 原文；它上輪寫 NOT LGTM，本輪已修。'
    const r = run(doc(lines))
    expect(r.code).toBe(0)
  })
})

describe('check-consensus-round — PROBES 機讀欄（Qwen 改進 B）', () => {
  it('--require-probes 兩 peer 都有 PROBES: → PASS', () => {
    const r = run(doc(converged()), '--require-probes')
    expect(r.code).toBe(0)
  })

  it('--require-probes 缺欄 → FAIL', () => {
    const lines = converged().filter((l) => !l.startsWith('PROBES'))
    const r = run(doc(lines), '--require-probes')
    expect(r.code).toBe(1)
    expect(r.out).toContain('缺 PROBES')
  })
})

describe('check-consensus-round — fence-aware 共用核（R3-B1/R4-B3 class）', () => {
  it('fence 內貼的偽 header 不算真 section（不會偽造 latest round 假綠）', () => {
    const lines = converged()
    // 在最後一段 append 一個 fence 包住的假 R99 全綠 sample
    lines.push('```md', '## R99 · Codex · 2026-07-26', 'SIGN-OFF：我同意 merge，保留：無。', '```')
    const r = run(doc(lines), '--require-signoff')
    // R99 被 fence 吞掉 → latest round 仍是 R2（雙簽齊）→ PASS；且 output 不出現 R99
    expect(r.code).toBe(0)
    expect(r.out).not.toContain('R99')
  })

  it('Qwen-870 repro：真 block + fenced 假「我同意 merge」→ 分歧照抓（不被洗綠）', () => {
    const lines = converged({ codexVerdict: '我不同意 merge，blocker：[x.md:1]' })
    lines.push('```md', 'SIGN-OFF：我同意 merge，保留：無。', '```')
    const r = run(doc(lines), '--require-signoff')
    expect(r.code).toBe(1)
    expect(r.out).toContain('VERDICT 分歧')
  })

  it('fenced 假 SIGN-OFF 不能替沒簽字的人過 signoff 閘', () => {
    // 拔掉 Codex 真簽字，換成 fence 內假簽字
    const lines = converged()
    const i = lines.lastIndexOf('SIGN-OFF：我同意 merge，保留：無。')
    lines.splice(i, 1, '```md', 'SIGN-OFF：我同意 merge，保留：無。', '```')
    const r = run(doc(lines), '--require-signoff')
    expect(r.code).toBe(1)
    expect(r.out).toContain('缺 SIGN-OFF')
  })

  it('fenced 假 PROBES 不能替沒宣告的人過 probes 閘', () => {
    const lines = converged().filter((l) => !l.startsWith('PROBES'))
    lines.push('```md', 'PROBES: malformed, cross-surface', '```')
    const r = run(doc(lines), '--require-probes')
    expect(r.code).toBe(1)
    expect(r.out).toContain('缺 PROBES')
  })

  it('Codex-870 repro：零真 signal、只有 fenced samples 帶全套假 signal → 必紅', () => {
    // 兩個真 R2 section 都沒互評/簽字/PROBES，只各貼 fenced sample（含對方名、
    // PROBES:、同意簽字）— 修前 exit 0 假綠，修後必須全項不合格
    const lines = [
      '## R1 · Codex · 2026-07-26',
      '初盤。',
      '## R2 · Qwen · 2026-07-26',
      '自說自話不點名。',
      '```md',
      '引用 Codex 原文。PROBES: malformed',
      'SIGN-OFF：我同意 merge，保留：無。',
      '```',
      '## R2 · Codex · 2026-07-26',
      '也自說自話。',
      '```md',
      '引用 Qwen 原文。PROBES: cross-surface',
      'SIGN-OFF：我同意 merge，保留：無。',
      '```',
    ]
    const r = run(doc(lines), '--require-signoff', '--require-probes')
    expect(r.code).toBe(1)
    expect(r.out).toContain('HUB-AND-SPOKE')
    expect(r.out).toContain('缺 SIGN-OFF')
    expect(r.out).toContain('缺 PROBES')
  })

  it('Codex-delta P1: 偽 closer（```md／尾隨註解）不閉 fence — 假 R99 進不了 gate', () => {
    // C-min 起只有第一輪的檔回 PENDING，所以真 section 放在 R2（前面一段 R1 提案），分歧照樣要抓到
    const lines = [
      '## R1 · Claude · 2026-07-26',
      '提案。',
      '## R2 · Codex · 2026-07-26',
      'SIGN-OFF：我不同意 merge，blocker：[x:1]。',
      '```',
      '```md',
      '## R99 · Qwen · 2026-07-26',
      '引用 Codex。PROBES: malformed',
      'SIGN-OFF：我同意 merge，保留：無。',
      '```（反引號 fence 閉合）',
      '## R99 · Codex · 2026-07-26',
      '引用 Qwen。PROBES: malformed',
      'SIGN-OFF：我同意 merge，保留：無。',
      '```',
      '## R2 · Qwen · 2026-07-26',
      '引用 Codex 並反對其 blocker。',
      'PROBES: malformed',
      'SIGN-OFF：我同意 merge，保留：無。',
    ]
    const r = run(doc(lines), '--require-signoff', '--require-probes')
    expect(r.code).toBe(1)
    expect(r.out).toContain('VERDICT 分歧')
    expect(r.out).not.toContain('R99')
  })

  it('未閉合 fence → safe-fail exit 1', () => {
    const lines = converged()
    lines.push('```md', '## R99 · Codex · 2026-07-26')
    const r = run(doc(lines))
    expect(r.code).toBe(1)
    expect(r.out).toContain('未閉合')
  })
})

describe('check-consensus-round — 既有 hub-and-spoke 行為保形', () => {
  it('最後一輪多份互不引用 → FAIL', () => {
    const r = run(
      doc([
        '## R1 · Codex · 2026-07-26',
        '盤點 A。',
        '## R2 · Qwen · 2026-07-26',
        '我自己的發現，不提別人。',
        '## R2 · Codex · 2026-07-26',
        '我也只講自己的。',
      ])
    )
    expect(r.code).toBe(1)
    expect(r.out).toContain('HUB-AND-SPOKE')
  })
})

// retro 2026-10-01 C 項的 C-min（.tmp/finding-class-gate/discussion.md R8）：只裁決 legacy 形狀——
// 第一輪之後每輪 ≥2 份、輪號照文件順序不遞減；超出就 UNSUPPORTED、exit 3，不拿同輪模型判一輪一人的檔。
describe('check-consensus-round — C-min：legacy 形狀邊界', () => {
  const asRoundWord = (lines) => lines.map((l) => l.replace(/^## R(\d+) ·/, '## Round $1 ·'))

  it('`## Round <n>` 與 `## R<n>` 解析結果相同', () => {
    const withR = run(doc(converged()), '--require-signoff', '--require-probes')
    const withRound = run(doc(asRoundWord(converged())), '--require-signoff', '--require-probes')
    expect(withR.code).toBe(0)
    expect(withRound.code).toBe(0)
    expect(withRound.out).toContain('PASS')
    expect(withRound.out).toContain('R1、R2')
  })

  it('一輪一人輪流寫（第一輪之後）→ UNSUPPORTED、exit 3，不印 PASS', () => {
    const lines = [
      '## Round 1 · Codex',
      '初盤。',
      '## Round 2 · Claude',
      'Codex Round 1 原文逐條回應。',
      '## Round 3 · Codex',
      'Claude Round 2 已讀。LGTM',
    ]
    for (const flags of [[], ['--require-signoff'], ['--require-probes']]) {
      const r = run(doc(lines), ...flags)
      expect(r.code, flags.join(' ')).toBe(3)
      expect(r.out).toContain('UNSUPPORTED')
      expect(r.out).toContain('R2、R3')
      expect(r.out).not.toContain('PASS')
    }
  })

  it('同輪多人與一人輪混合 → UNSUPPORTED', () => {
    const lines = [...converged(), '## R3 · Codex · 2026-07-26', 'Qwen R2 已讀，補一段。']
    const r = run(doc(lines))
    expect(r.code).toBe(3)
    expect(r.out).toContain('只有一份交件的輪次：R3')
  })

  it('晚補的舊輪號（alert-unit-fix R21 出現在 R22／R23 之後的形狀）→ UNSUPPORTED', () => {
    const lines = [
      '## R20 · Codex',
      '甲。',
      '## R20 · Claude',
      'Codex 已讀。',
      '## R22 · Codex',
      '乙。',
      '## R22 · Claude',
      'Codex 已讀。',
      '## R21 · Codex',
      '讀 Claude R20 的原文。',
      '## R21 · Claude',
      'Codex 已讀。',
    ]
    const r = run(doc(lines))
    expect(r.code).toBe(3)
    expect(r.out).toContain('R21 · Codex（出現在 R22 之後）')
  })

  it('解析不了的 round header 不能靜默漏段；放在 fence 裡則不算', () => {
    const outside = run(doc([...converged(), '## Round A · Codex', '字母輪號。']))
    expect(outside.code).toBe(3)
    expect(outside.out).toContain('Round A')
    const fenced = run(doc([...converged(), '```md', '## Round A · Codex', '```']))
    expect(fenced.code).toBe(0)
  })

  it('只有解析不了的 header 時回 UNSUPPORTED，不是「找不到 header」', () => {
    const r = run(doc(['## Round A · Codex', '甲。', '## Round B · Claude', '乙。']))
    expect(r.code).toBe(3)
    expect(r.out).toContain('UNSUPPORTED')
  })

  it('--contract legacy 等同預設；其他 contract、缺值、未知旗標一律 exit 2', () => {
    expect(run(doc(converged()), '--contract', 'legacy').code).toBe(0)
    expect(run(doc(converged()), '--contract=legacy').code).toBe(0)
    expect(run(doc(converged()), '--contract', 'c1').code).toBe(2)
    expect(run(doc(converged()), '--contract').code).toBe(2)
    // 打錯字的旗標以前會被靜默忽略，等於沒下 --require-signoff
    const typo = run(doc(converged()), '--require-signof')
    expect(typo.code).toBe(2)
    expect(typo.out).toContain('未知參數')
  })

  it('PASS 訊息寫明 legacy 只驗到哪裡', () => {
    const r = run(doc(converged()))
    expect(r.code).toBe(0)
    expect(r.out).toContain('不驗是否讀過原文、候選版本身分、finding 是否關閉')
  })
})

// Codex R10：三份只有第一輪的真檔拿到假 PASS（單人提案、R1 兩人各自盤點、`Round 1 · 發散` 模板）
describe('check-consensus-round — C-min：只有第一輪時 PENDING', () => {
  it.each([
    [
      '單人提案（.tmp/gcs-sdk-credential-preflight-1215 的形狀）',
      ['## R1 · Claude', '提案，想聽的反駁：…'],
    ],
    [
      'R1 兩人各自盤點（.tmp/model-handoff-live-e2e-* 的形狀）',
      ['## R1 · Claude', '盤點甲。', '## R1 · Qwen', '盤點乙。'],
    ],
    ['非 agent 的發散模板（.tmp/fx-taiex 的形狀）', ['## Round 1 · 發散', '### 待填']],
  ])('%s → exit 4、不印 PASS', (_name, lines) => {
    for (const flags of [[], ['--require-signoff'], ['--require-probes']]) {
      const r = run(doc(lines), ...flags)
      expect(r.code, flags.join(' ')).toBe(4)
      expect(r.out).toContain('PENDING')
      expect(r.out).not.toContain('PASS')
    }
  })

  // Codex R12：只有一個可解析輪號、又有解析不了的 round header 時，UNSUPPORTED 必須先於 PENDING——
  // 否則把 PENDING 移到前面也照樣綠（「只有解析不了的 header」那支一個可解析輪號都沒有）
  it('一個可解析的 R1＋一個解析不了的 Round A → UNSUPPORTED（exit 3），不是 PENDING', () => {
    const r = run(doc(['## R1 · Claude', '提案。', '## Round A · Codex', '字母輪號。']))
    expect(r.code).toBe(3)
    expect(r.out).toContain('UNSUPPORTED')
    expect(r.out).toContain('Round A')
    expect(r.out).not.toContain('PENDING')
    expect(r.out).not.toContain('PASS')
  })

  it('R1 單人提案接 R2 同輪多人，仍是可裁決的 legacy 形狀', () => {
    const r = run(doc(converged()), '--require-signoff', '--require-probes')
    expect(r.code).toBe(0)
    expect(r.out).toContain('PASS')
  })
})
