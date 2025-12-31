#!/usr/bin/env node
// check-consensus-round.mjs — 驗多 LLM 共識輪的「形狀」，抓 hub-and-spoke 平行獨白
//
// 為什麼要這支：
//   claude.md 的 Deep Multi-LLM Consensus Protocol §2 早就規定「sequential 交叉詰問非平行 append」、
//   §4 規定「每個 agent 貼出明文 sign-off 才 lock」。規則寫在那裡，2026-07-26 還是犯了：
//   Qwen 交一份、Codex 交一份、Claude 自己拼，用戶當場抓「你們有討論嗎？還是他們回報給你，
//   你只做一次裁決？沒有達到完美互評」。
//   元模式是「規則復發」不是「規則不夠」（Qwen R25 §反駁 2）。所以補的是機械驗，不是再寫一條規則。
//
// 用法：
//   node scripts/check-consensus-round.mjs <reviews.md> [--contract legacy] [--require-signoff] [--require-probes]
//
// 只裁決 legacy 形狀（retro 2026-10-01 C 項的 C-min，.tmp/finding-class-gate/discussion.md R8）：
//   第一輪之後每一輪都 ≥2 份交件、輪號照文件順序不遞減。header 接受 `## R<n> · Agent` 與
//   `## Round <n> · Agent`。超出這個形狀——一輪一人輪流寫、混合、晚補舊輪號、無法解析的 round header
//   （例如 `Round A`）——一律 UNSUPPORTED、exit 3：這支 checker 無法裁決那種形狀，不代表討論本身不合格。
//   整份只有第一輪（單人提案或多人各自盤點）→ PENDING、exit 4：還沒進交叉詰問，沒有可裁決的回合。
//   一輪一人格式的完整協定（role／section id／candidate／finding ledger）還沒做，併進 model-handoff 重開時設計。
//   未知參數、未知 --contract 一律 exit 2，不把打錯字的旗標當成沒下。
//
// 驗五件事：
//   1. 每個 round ≥ 2 的 agent，內文有沒有 engage 同輪或前一輪的另一個 agent（**只驗點名**）
//      這裡曾寫「點名 + 引述」，但 predicate 是 `stripFences(body).includes(agentName)` ——
//      只證明提到了對方，不證明讀過對方原文。引述沒有實作也不打算用關鍵字實作：
//      引述的形式是開放集合（直接引號、轉述、file:line 指涉、逐條編號回應），
//      與 2026-08-08 decision doc §3.2 否決「完整性宣稱關鍵字 gate」同型的問題。
//      鐵律 12 的自測「B 引用過 A 的原文字句嗎」仍然要人判斷，這支 gate 擋不了。
//      **enforcement 強度**：同輪 ≥2 份且**全部**零點名才擋（最後一輪 fail、歷史輪只警示、
//      第一輪各自獨立盤點可接受）。單向 engage（A 點名 B、B 沒點名 A）會通過。
//      2026-08-20 第三方指這是漏洞，實測後不成立並還原：本協定是 sequential 交叉詰問，
//      該輪第一位 reviewer 只有 orchestrator 的初案可讀，而點名 orchestrator 依設計不算
//      互評（見下方 ORCHESTRATOR 排除的實測理由）。改成「任一份沉默就擋」會讓每一輪
//      合法的第一位 reviewer 直接紅，是誤報而非收緊。
//   2. 同一個 round 內多個 agent 是不是彼此零引用（＝平行獨白，hub-and-spoke 的指紋）
//   3. --require-signoff：最後一輪每個 agent 是否都有明文 SIGN-OFF 行
//   4. verdict 分歧自動對決（2026-07-26 retro 雙方共推第一名）：最新輪 peers 一 agree 一 block
//      → 不准再發下一輪 confirm，必須開對決輪。#859 實測 Qwen 四輪 10/10/10 對 Codex 四輪
//      NOT LGTM 無人對質，靠用戶點名才開對決 — 這個 gate 把它機械化。
//   5. --require-probes：最新輪每個 peer 要有 `PROBES:` 機讀欄（malformed/cross-surface/
//      consumer-trace/scope-auth 等·Qwen 改進 B），沒宣告探測域 = 驗收不完整。
import fs from 'node:fs'
import { hasUnclosedFence, splitSections, stripFences } from './loop/trio-verdict.mjs'

const USAGE =
  '用法：node scripts/check-consensus-round.mjs <reviews.md> [--contract legacy] [--require-signoff] [--require-probes]'
const [file, ...flags] = process.argv.slice(2)
if (!file || file.startsWith('--')) {
  console.error(USAGE)
  process.exit(2)
}
let contract = 'legacy'
let requireSignoff = false
let requireProbes = false
for (let i = 0; i < flags.length; i += 1) {
  const flag = flags[i]
  if (flag === '--require-signoff') requireSignoff = true
  else if (flag === '--require-probes') requireProbes = true
  else if (flag === '--contract') contract = flags[(i += 1)]
  else if (flag.startsWith('--contract=')) contract = flag.slice('--contract='.length)
  else {
    console.error(`未知參數：${flag}\n${USAGE}`)
    process.exit(2)
  }
}
if (contract !== 'legacy') {
  console.error(`未支援的 --contract：${contract ?? '（缺值）'}；目前只有 legacy\n${USAGE}`)
  process.exit(2)
}
const text = fs.readFileSync(file, 'utf8')

// 未閉合 code fence = 後面所有真 header 被吞，安全失敗（沿 trio-verdict R4-B3 契約）
if (hasUnclosedFence(text)) {
  console.error(`FAIL: ${file} 有未閉合的 code fence — 文件格式壞掉，不判形狀（safe-fail）`)
  process.exit(1)
}

// Round header：## R<n> · <Agent> · <date>（CJK agent 名 + ・ 變體是本 gate 語彙）
// 解析走 trio-verdict 的 fence-aware splitSections：fence 內貼的範例 header 不算真 section
// （R3-B1 class — reviewer 貼 repro fixture 偽造 latest round 會假綠）。
// `## Round <n> · Agent` 是 2026-09 以後討論檔的寫法；只認 `R<n>` 時整份檔都「找不到 header」。
const CONSENSUS_HEADER_RE = /^##\s*(?:R|Round\s+)(\d+)\s*[·・]\s*([A-Za-z一-鿿]+)/
// 長得像 round header 卻解析不了（例如 `## Round A · Codex`）：不能靜默漏掉那一段
const ROUND_LIKE_RE = /^##\s*(?:Round\b|R\d)/
const unparseable = stripFences(text)
  .split('\n')
  .map((line, index) => ({ line: line.trim(), at: index + 1 }))
  .filter(({ line }) => ROUND_LIKE_RE.test(line) && !CONSENSUS_HEADER_RE.test(line))
const marks = splitSections(text, CONSENSUS_HEADER_RE)
if (!marks.length && !unparseable.length) {
  console.error(`FAIL: ${file} 找不到任何 "## R<n> · <Agent>" 或 "## Round <n> · <Agent>" round header`)
  process.exit(1)
}

const AGENTS = [...new Set(marks.map((x) => x.agent))]
const byRound = new Map()
for (const x of marks) {
  if (!byRound.has(x.round)) byRound.set(x.round, [])
  byRound.get(x.round).push(x)
}
const rounds = [...byRound.keys()].sort((a, b) => a - b)

// legacy 形狀邊界：超出就 UNSUPPORTED（exit 3），不拿同輪多人的模型去判一輪一人的檔
{
  const reasons = []
  if (unparseable.length)
    reasons.push(`無法解析的 round header：${unparseable.map((u) => `第 ${u.at} 行「${u.line}」`).join('、')}`)
  const firstRound = rounds.length ? Math.min(...rounds) : null
  const singles = rounds.filter((r) => r !== firstRound && byRound.get(r).length < 2)
  if (singles.length) reasons.push(`第一輪之後只有一份交件的輪次：R${singles.join('、R')}`)
  const backwards = []
  for (let i = 1; i < marks.length; i += 1) {
    if (marks[i].round < marks[i - 1].round)
      backwards.push(`R${marks[i].round} · ${marks[i].agent}（出現在 R${marks[i - 1].round} 之後）`)
  }
  if (backwards.length) reasons.push(`輪號照文件順序倒退（晚補）：${backwards.join('、')}`)
  if (reasons.length) {
    console.error(`UNSUPPORTED: ${file} 的形狀超出 legacy 模型（第一輪之後每輪多人、輪號照文件順序）：`)
    for (const reason of reasons) console.error(`  - ${reason}`)
    console.error(
      `解析到 ${marks.length} 個 section、${rounds.length} 個輪號。這支 checker 無法裁決這種形狀，` +
        '不代表討論本身不合格；一輪一人格式的完整協定還沒做（retro C，.tmp/finding-class-gate/discussion.md R8）。'
    )
    process.exit(3)
  }
  // 只有第一輪（單人提案或多人各自盤點）：還沒進交叉詰問，沒有可裁決的回合，不能印 PASS
  if (rounds.length === 1) {
    const only = byRound.get(rounds[0])
    console.error(
      `PENDING: ${file} 只有第一輪（R${rounds[0]}：${only.map((e) => e.agent).join('、')}），還沒進交叉詰問；` +
        '這不是不合格，只是還沒有可裁決的回合。'
    )
    process.exit(4)
  }
}

// 主筆／orchestrator：所有 agent 本來就是在對它交件，提到它不算「互評」。
// 不排除的話會有假陰性——2026-07-26 實測：Claude 一交件，R24 那筆 hub-and-spoke 就被誤判成合格。
const ORCHESTRATOR = process.env.CONSENSUS_ORCHESTRATOR ?? 'Claude'
const PEERS = AGENTS.filter((a) => a !== ORCHESTRATOR)

// engage ＝ 點名另一個「同儕」agent，且不是只出現在自己的 header 行
const engagesWho = (entry) => {
  // splitSections 的 body 已不含 header 行本身。
  // 四個 signal 掃描（engagement/verdict/SIGN-OFF/PROBES）一律 stripFences：
  // fence 內貼對方 section 當 fixture ≠ 有互評（#870 Codex 實測——兩段零真互評、
  // 只各貼 fenced sample 含對方名，hub-and-spoke 就被洗白）。真引用對方是在
  // 自己 prose 裡點名（含 unfenced 引號引文），strip 後仍算。
  return PEERS.filter((a) => a !== entry.agent && stripFences(entry.body).includes(a))
}

// verdict：取該 entry 內最後出現的簽字訊號（後者覆蓋前者——同段先引述舊 verdict 再簽新的很常見）
export function verdictOf(body) {
  // fenced 行先剝掉：fence 內貼的範例簽字不是本人 verdict（#870 Qwen BLOCKER —
  // 真 block + fenced 假「我同意 merge」曾把分歧 gate 洗綠）
  const prose = stripFences(body)
  const re = /(我同意 merge|我不同意 merge|NOT LGTM|LGTM)/g
  let last = null
  let mm
  while ((mm = re.exec(prose)) !== null) last = mm[1]
  if (last === null) return null
  return last === '我同意 merge' || last === 'LGTM' ? 'agree' : 'block'
}

export function divergentRounds(byRoundMap, peers) {
  const out = []
  for (const [r, entries] of [...byRoundMap.entries()].sort((a, b) => a[0] - b[0])) {
    const vs = entries.filter((e) => peers.includes(e.agent)).map((e) => verdictOf(e.body)).filter(Boolean)
    if (vs.includes('agree') && vs.includes('block')) out.push(r)
  }
  return out
}

let fail = 0
const warn = []
console.log(`=== 共識輪形狀檢查：${file} ===`)
console.log(`agent：${AGENTS.join('、')}｜round：R${rounds.join('、R')}\n`)

for (const r of rounds) {
  const entries = byRound.get(r)
  const first = r === Math.min(...rounds)
  console.log(`R${r}（${entries.length} 份：${entries.map((e) => e.agent).join('、')}）`)
  const engagementMap = entries.map((e) => ({ agent: e.agent, engages: engagesWho(e) }))
  for (const e of engagementMap) {
    if (e.engages.length) console.log(`   ${e.agent} 有 engage：${e.engages.join('、')}`)
    else console.log(`   ${e.agent} 沒有點名任何其他 agent`)
  }
  // hub-and-spoke 指紋：同一輪 ≥2 份，彼此零引用
  if (entries.length >= 2 && engagementMap.every((e) => e.engages.length === 0)) {
    // 第一輪各自獨立盤點可接受；已結束的歷史輪次改不了，只警示；
    // 真正要擋的是「當前這一輪」——否則一次歷史違規會永久擋住之後所有實作。
    const isLast = r === Math.max(...rounds)
    if (first) {
      warn.push(`R${r}：多份彼此零引用，但這是第一輪（各自獨立盤點可接受），下一輪必須交叉詰問`)
      console.log('   ⚠ 平行獨白，但屬第一輪 — 下一輪必須交叉詰問')
    } else if (!isLast) {
      warn.push(`R${r}：hub-and-spoke（多份互不引用）。歷史輪次無法補救，列為紀錄`)
      console.log(`   ⚠ HUB-AND-SPOKE（歷史輪次，只記錄不擋）`)
    } else {
      console.error(`   ❌ HUB-AND-SPOKE：R${r} 有 ${entries.length} 份互不引用，等於各自向 Claude 報告`)
      fail += 1
    }
  }
  console.log('')
}

if (requireSignoff) {
  const last = Math.max(...rounds)
  const entries = byRound.get(last)
  console.log(`=== SIGN-OFF 閘（R${last}）===`)
  const seen = new Set(entries.map((e) => e.agent))
  for (const e of entries) {
    const has = /SIGN-?OFF[：:]/i.test(stripFences(e.body))
    console.log(`   ${e.agent}：${has ? '✅ 有明文簽字' : '❌ 缺 SIGN-OFF 行'}`)
    if (!has) fail += 1
  }
  for (const a of AGENTS) {
    if (!seen.has(a)) { console.error(`   ${a}：❌ 最後一輪沒交件`); fail += 1 }
  }
  console.log('')
}

// === verdict 分歧 → 對決輪 hard-stop ===
{
  const lastR = Math.max(...rounds)
  const lastEntries = byRound.get(lastR).filter((e) => PEERS.includes(e.agent))
  const verdicts = lastEntries.map((e) => ({ agent: e.agent, v: verdictOf(e.body) }))
  const named = verdicts.filter((x) => x.v)
  if (named.length >= 2) {
    const hasAgree = named.some((x) => x.v === 'agree')
    const hasBlock = named.some((x) => x.v === 'block')
    if (hasAgree && hasBlock) {
      const streak = divergentRounds(byRound, PEERS)
      console.error(`❌ VERDICT 分歧：R${lastR} ${named.map((x) => `${x.agent}=${x.v}`).join('、')}` +
        `（歷史分歧輪：${streak.map((r) => 'R' + r).join('、') || '無'}）`)
      console.error('   不准再發下一輪 confirm — 必須開對決輪：分歧方互讀原文逐條 defend/concede（鐵律 12·consensus §3）')
      fail += 1
    }
  }
}

if (requireProbes) {
  const lastR = Math.max(...rounds)
  console.log(`=== PROBES 機讀欄（R${lastR}）===`)
  for (const e of byRound.get(lastR).filter((x) => PEERS.includes(x.agent))) {
    const has = /^PROBES\s*[:：]/m.test(stripFences(e.body))
    console.log(`   ${e.agent}：${has ? '✅ 有宣告探測域' : '❌ 缺 PROBES: 欄（malformed/cross-surface/consumer-trace/scope-auth…）'}`)
    if (!has) fail += 1
  }
  console.log('')
}

for (const w of warn) console.log(`⚠ ${w}`)
if (fail) {
  console.error(`\nFAIL: ${fail} 項不合格 — 這輪不算共識，不准開始實作`)
  process.exit(1)
}
console.log(
  'PASS: 共識輪形狀合格（legacy 形狀：只驗 section 外有點名、SIGN-OFF／PROBES 欄位字樣與 verdict 分歧；' +
    '不驗是否讀過原文、候選版本身分、finding 是否關閉）'
)
