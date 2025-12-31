#!/usr/bin/env node
// @ts-check
/**
 * podcast context enricher 的 closure gate（semantic class：脈絡摘要不得參與交易決策，
 * 且 store 讀取層 / 數值解析層不得繞過已審 contract）。
 *
 * 為什麼要有這支而不是只靠 vitest：15 條 mutation 只證明「當下這份 expression 有被咬住」，
 * 不是一支可重跑、掛在 verify chain 上的 repository gate（Codex R4 Standards #1）。
 *
 * 三類斷言，型態各自匹配 claim（鐵律 16）：
 *   A. 行為（runtime import，真的呼叫）—— 解析與過濾的不變式
 *   B. 決策影響（真的跑 decideTradeAction）—— 多一條 PASS 會污染印給使用者的 `n/m`
 *   B2. 呈現 —— 因日期無法確認而排除的新聞筆數（freshnessUnknown）不得靜默消失
 *       （壞形狀的 feed 只 fail closed，丟棄數目前不揭露——不在本 gate 範圍）
 *   C. 接線（source，且**先剝掉註解**）—— cron 沒有把脈絡塞回 triggers
 *
 * Run: node scripts/check-podcast-context-contract.mjs   (exit 0 = OK, 1 = 違規)
 */
import { readFileSync } from 'node:fs'
import path from 'node:path'
import process from 'node:process'
import { fileURLToPath } from 'node:url'

import {
  classifyNewsTone,
  countFreshnessUnknown,
  extractNewsItems,
  matchesStock,
  renderContextSummary,
  selectRelevantNews,
} from './lib/podcast-context-enricher.mjs'
import { decideTradeAction } from './lib/trade-decision-algo.mjs'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const failures = []
let checked = 0
const check = (name, ok) => {
  checked += 1
  if (!ok) failures.push(name)
}

// ── A. 行為 ────────────────────────────────────────────────────────────────
// readNewsFeed() 回的是 feed 本體，沒有 .payload 外殼；清單 key 是 items。
check('extractNewsItems 必須讀 items', extractNewsItems({ items: [{ title: 'a' }] }).length === 1)
check(
  'extractNewsItems 不得認 .payload 外殼',
  extractNewsItems({ payload: { items: [{ title: 'a' }] } }).length === 0
)
check(
  'extractNewsItems 不得認不存在的 news key',
  extractNewsItems({ news: [{ title: 'a' }] }).length === 0
)

// relatedStocks 存在就以它為準；壞形狀 fail closed。
check('relatedStocks 命中', matchesStock({ title: 'x', relatedStocks: [{ code: '2330' }] }, '2330'))
check(
  'relatedStocks 空陣列＝明確無關',
  !matchesStock({ title: '2330 好消息', relatedStocks: [] }, '2330')
)
check(
  'relatedStocks 非陣列＝fail closed',
  !matchesStock({ title: '2330 好消息', relatedStocks: null }, '2330')
)
check('欄位缺席才退回字串比對', matchesStock({ title: '2330 好消息' }, '2330'))

// freshnessUnknown 必須先過股票，否則跨股票污染。
const mixed = [
  { title: 'A', publishedAt: 'nope', relatedStocks: [{ code: '2454' }] },
  { title: 'B', publishedAt: 'nope', relatedStocks: [{ code: '2330' }] },
]
check('freshnessUnknown 不得跨股票污染', countFreshnessUnknown(mixed, '2330') === 1)

// 日期欄位序：取第一個「解析得出來」的。
const NOW = Date.parse('2026-08-29T00:00:00Z')
check(
  'pubDate 必須被認得',
  selectRelevantNews(
    [
      {
        title: 'x',
        publishedAt: 'not-a-date',
        pubDate: '2026-08-28T00:00:00Z',
        relatedStocks: [{ code: '2330' }],
      },
    ],
    '2330',
    { now: NOW }
  ).length === 1
)
check(
  '遠未來日期＝壞資料',
  selectRelevantNews(
    [{ title: 'x', publishedAt: '2099-01-01T00:00:00Z', relatedStocks: [{ code: '2330' }] }],
    '2330',
    { now: NOW }
  ).length === 0
)

// taxonomy：中性名詞不得單獨定方向。
const tone = (t) => classifyNewsTone([{ title: t }])
check('出貨升溫 不得判為偏空', tone('出貨升溫').bearish === 0)
check('外資大舉出貨 必須判為偏空', tone('外資大舉出貨').bearish === 1)
check('訂單下滑 不得判為偏多', tone('訂單下滑').bullish === 0)
check('爆量下殺 不得判為偏多', tone('爆量下殺').bullish === 0)
check('neutral 不得為負', tone('大漲後遭大跌回吐').neutral === 0)

// ── B. 決策影響 ────────────────────────────────────────────────────────────
// production 的 `scripts/podcast-cron.mjs` 只組 **3 條** triggers（估值／成長／籌碼）。
// Codex R5 枚舉 4,040 組 狀態×分數×PASS 組合，證明「多一條 context PASS」在真 production 下
// **flip action 0 次** —— 所以「會翻決策」是錯的宣稱，不放進 gate。
//
// 真正成立的傷害是印出來的數字：`decideTradeAction` 的 rationale 原樣輸出
// `${passCount}/${totalTriggers} triggers PASS`，脈絡混進去就從 `2/3` 變成 `3/4`，
// 一個非條件的佐證污染了分母。這是「錯誤數值印給使用者」的 semantic class（鐵律 11）。
const gate = { passed: true, reason: '' }
const realTriggers = [
  { condition: '估值: demo', status: 'PASS' },
  { condition: '成長: demo', status: 'PASS' },
  { condition: '籌碼: demo', status: 'FAIL' },
]
const decideArgs = (triggers) => ({
  status: '主攻',
  signal_score: 70,
  triggers_matched: triggers,
  gate,
})
const cleanRationale = String(decideTradeAction(decideArgs(realTriggers)).rationale)
const pollutedRationale = String(
  decideTradeAction(
    decideArgs([
      ...realTriggers,
      { condition: '脈絡: 近 7 日新聞 3 則 (偏空: 0+/3-)', status: 'PASS' },
    ])
  ).rationale
)
check('乾淨路徑印出來的是 2/3', cleanRationale.includes('2/3 triggers PASS'))
check(
  '脈絡混進 triggers 會把印出來的分母污染成 3/4',
  pollutedRationale.includes('3/4 triggers PASS')
)

// ── B2. 呈現 ───────────────────────────────────────────────────────────────
// 全部日期都壞掉時，renderer 不得整段消失（否則看起來像「沒有新聞」）。
check(
  '全壞日期仍要說「可確認 0 則」',
  renderContextSummary({
    tags: null,
    news: { total: 0, bullish: 0, bearish: 0, neutral: 0, freshnessUnknown: 2 },
    target: null,
  }).includes('可確認 0 則')
)
check(
  '有可確認新聞時要把日期不明的筆數一起講',
  renderContextSummary({
    tags: null,
    news: { total: 3, bullish: 2, bearish: 0, neutral: 1, freshnessUnknown: 2 },
    target: null,
  }).includes('2 則日期不明未計入')
)

// ── C. 接線（剝註解後才判斷）────────────────────────────────────────────────
const rawCron = readFileSync(path.join(ROOT, 'scripts/podcast-cron.mjs'), 'utf8')
// 註解裡本來就會提到「脈絡」與「triggers」（解釋為什麼不能放進去）。
// 用註解當證據視窗會讓這支 gate 誤判自己的說明文字，所以先剝掉。
const codeOnly = rawCron
  .replace(/\/\*[\s\S]*?\*\//g, '')
  .split('\n')
  .map((line) => line.replace(/(^|[^:])\/\/.*$/, '$1'))
  .join('\n')

// ⚠️ 下面這條是**輔助**，不是主要保護。Codex R8 實測一條穿得過去的寫法：
//     if (contextSummary.includes('偏多')) triggers.push({ condition: '新聞動能', status: 'PASS' })
// push 的參數完全不含脈絡內容，這個 regex 掃不到。
// 真正的牙齒是 `tests/scripts/podcast-context-routing.test.mjs`：拿 bearish / bullish /
// neutral / 空字串四種語意跑真的 cron，斷言 routing 對每一種都完全相同。
check(
  'podcast-cron 不得把脈絡 push 進 triggers（輔助檢查；真正的牙齒在 routing witness）',
  !/triggers\.push\([^)]*(?:脈絡|contextSummary)/.test(codeOnly)
)
check(
  'podcast-cron 不得把脈絡寫回 decision row（row 已整棵凍結，renderer 讀 sidecar）',
  !/row\.context_summary\s*=/.test(codeOnly)
)
// ── 結構隔離（鐵律 16：同一 class 連續穿過修法就不能再加窄 gate）──────────
// 這兩條不是掃「有沒有寫某個字串」，而是鎖住「寫不出來」的結構：
//   1. triggers 陣列與每個元素都凍結 → push/unshift/splice/index 指派在 strict mode 直接拋
//   2. 脈絡在**另一個迴圈**、在 routing 定案之後才附加 → 那裡 triggers 不在作用域
check(
  'triggers 陣列必須凍結（否則任何字串的 push 都塞得進去）',
  /const triggers = Object\.freeze\(/.test(codeOnly)
)
check(
  'triggers 的每個元素也要凍結（否則 triggers[i].status 可被改寫）',
  /\.map\(\(t\) => Object\.freeze\(t\)\)/.test(codeOnly)
)
// 凍結陣列擋不住「重新綁定 property」：`row.triggers_matched = [...]`。
check(
  'row.triggers_matched 必須鎖成不可寫（擋重新綁定）',
  /Object\.defineProperty\(row, 'triggers_matched'/.test(codeOnly) &&
    /writable:\s*false/.test(codeOnly)
)
// 只鎖 triggers_matched 擋不住 `row.trade_action.primary = '加碼'`（Codex R12 的 survivor）。
check('trade_action 必須凍結', /Object\.freeze\(row\.trade_action\)/.test(codeOnly))
// 脈絡的計算階段不得拿到 decision row：只吃 code，結果放進 sidecar map。
// 脈絡的計算已抽成 module-level helper，且只收兩個純資料參數
// （`priceEntries`, `nowMs`）——拿不到 tradeDecisions / qualityGate / callback。
check(
  '脈絡必須由 module-level helper 算，且只收 priceEntries + nowMs',
  /const contextResult = await buildContextSummaryByCode\(\s*priceByCode\.entries\(\),\s*now\.getTime\(\)\s*\)/.test(
    codeOnly
  )
)
{
  // 脈絡的計算階段必須在 routing 全部定案之後。
  const pushIdx = codeOnly.indexOf('tradeDecisions.push(row)')
  const ctxIdx = codeOnly.indexOf('await buildContextSummaryByCode(')
  check('脈絡必須在 routing 定案之後才算（sidecar 階段）', pushIdx > 0 && ctxIdx > pushIdx)

  // 而且**不得**再有任何迴圈把東西寫回 decision row：只要那個迴圈同時持有
  // summary 與 mutable row，`row.signal_score = 100` 就寫得出來（Codex R13 實測 44 → 100）。
  check(
    '不得有任何把脈絡寫回 decision row 的迴圈（renderer 讀 sidecar）',
    !/for \(const row of tradeDecisions\)/.test(codeOnly)
  )
  check('decision row 必須整棵凍結', /deepFreezeDecisionRow\(row\)/.test(codeOnly))
  // row 凍了，但 `tradeDecisions[i] = {...}` 這種整筆替換照樣繞過去（Codex R14）。
  check('tradeDecisions container 也必須凍結', /Object\.freeze\(tradeDecisions\)/.test(codeOnly))
  // 只驗「有沒有呼叫 deepFreeze」保護不了行為：guard 反轉就變 no-op。
  check(
    '必須有執行期的凍結自我驗證（不是只驗呼叫字面）',
    /function assertDecisionRowFrozen/.test(codeOnly) &&
      /assertDecisionRowFrozen\(row\)/.test(codeOnly)
  )
  check(
    'deepFreeze 必須遞迴到巢狀物件（不是只 freeze 最外層）',
    /Object\.getOwnPropertyNames\(value\)/.test(codeOnly) &&
      /deepFreezeDecisionRow\(desc\.value\)/.test(codeOnly)
  )
  check('ctx 必須把 sidecar 傳給 renderer', /contextSummaryByCode,/.test(codeOnly))
}
// run 的權威時鐘要傳進 buildContext，否則新聞 7 日窗會自己讀 Date.now()，
// replay／補跑就會出現「artifact 日期是 A、新聞窗以 B 為準」的兩個時間軸。
// run 的權威時鐘必須傳進 helper（helper 內部再往下傳給 7 日窗）。
{
  // 呼叫可能跨行，參數裡也有自己的括號，所以不用 `[^)]*`：
  // 找到呼叫點之後看接下來 200 個字元內有沒有 `now.getTime()`。
  const i = codeOnly.indexOf('await buildContextSummaryByCode(')
  // 對帳：helper 必須走過每一個 code，否則任何依 ctx 條件早退的 mutant 都看不出來。
  // 身分對帳（不是數量對帳）：只比數量的話，「早退+補滿」「綁錯 code」「換 price」
  // 都繞得過去（Codex R19）。
  check(
    '必須拿 helper 用過的 (code, price) 跟輸入逐項對帳',
    /const expectedEntries = JSON\.stringify\(\[\.\.\.priceByCode\.entries\(\)\]/.test(codeOnly) &&
      /const actualEntries = JSON\.stringify\(\s*contextResult\.consumed\.map/.test(codeOnly) &&
      /expectedByCode !== actualByCode/.test(codeOnly) &&
      /expectedEntries !== actualEntries/.test(codeOnly)
  )
  // shallow freeze 擋不住 `qualityGate.gatesFailed.push(...)`，所以要 deep-freeze。
  // 逐欄凍結是列舉，而且對 Set 無效。真正的保護是脈絡階段前後的整份 snapshot 比對。
  check(
    '脈絡階段前後必須做整份 snapshot 比對',
    /const preContextSnapshot = snapshotRunState\(\)/.test(codeOnly) &&
      /const postContextSnapshot = snapshotRunState\(\)/.test(codeOnly) &&
      // 比較必須是**這兩個識別字之間的單純不等**，中間不准夾別的條件
      // （`&& false` 之類會讓 marker 全在但比較失效——Codex R21 的 R52）。
      /if \(preContextSnapshot !== postContextSnapshot\) \{/.test(codeOnly)
  )
  // snapshot 必須無損：不排序 Set、且把 NaN / Infinity / -0 / undefined 編碼出來。
  check(
    'snapshot 序列化必須無損（不排序 Set、特殊數值要編碼）',
    /sourcesUsed: \[\.\.\.sourcesUsed\],/.test(codeOnly) &&
      /__NaN__/.test(codeOnly) &&
      /__-0__/.test(codeOnly) &&
      /__undefined__/.test(codeOnly)
  )
  // consumed 必須來自 `ctx.input`（buildContext 回報實際收到的參數），不是呼叫端自報。
  {
    const enricherSrc = readFileSync(
      path.join(ROOT, 'scripts/lib/podcast-context-enricher.mjs'),
      'utf8'
    )
    // R62：`lookedUpCode` 必須在**呼叫點**用 assignment expression 綁定。
    // 寫成事後 `lookedUpCode = code` 等於自報，把 store 呼叫寫死 '3037' 也照樣全綠（Codex R23）。
    check(
      'target 的 lookedUpCode 必須綁在 readTargetPriceSnapshot 的呼叫點上',
      /readTargetPriceSnapshot\(\(lookedUpCode = code\), \{\}\)/.test(enricherSrc)
    )
    check(
      'consumed 必須記錄 buildContext 實際收到的參數',
      /input: Object\.freeze\(\{/.test(enricherSrc) &&
        /targetLookedUpCode: target\?\.lookedUpCode/.test(enricherSrc)
    )
    // now 與 target 查的 code 都要進收據並逐項對帳（Codex R22）。
    check(
      'cron 必須對帳每一檔用的 now 與 target 查的 code',
      /usedNow !== now\.getTime\(\)/.test(codeOnly) && /targetCode !== code/.test(codeOnly)
    )
    // sink 集合的權威改成**執行期契約**，不是 source regex。
    // regex 只看得到「8 空格縮排的 key」這種語法投影：`...{ x: null }` 這種 spread
    // 是真正生效的 property write，卻完全不在那個形狀裡（Codex R24 · R71）。
    // 所以這裡驗兩件事：宣告本身要精確等值，而且那個宣告必須真的被執行期拿去比。
    // 只驗宣告的話，同一個 bug 會再犯一次（memory: 驗宣告≠讓宣告決定執行）。
    const declMatch = codeOnly.match(/const SETTLED_STATE_KEYS = Object\.freeze\(\[([\s\S]*?)\]\)/)
    check('SETTLED_STATE_KEYS 必須是 module 內的 frozen 宣告', Boolean(declMatch))
    const declaredKeys = declMatch ? [...declMatch[1].matchAll(/'([^']+)'/g)].map((m) => m[1]) : []
    const EXPECTED_SINKS = [
      'level',
      'qualityGate',
      'returnTable',
      'runSnapshotFreshness',
      'sourcesFailed',
      'sourcesRateLimited',
      'sourcesUsed',
      'status',
      'tradeDecisions',
      'trustworthy',
    ]
    check(
      `SETTLED_STATE_KEYS 必須精確等於契約清單（實際：${JSON.stringify([...declaredKeys].sort())}）`,
      JSON.stringify([...declaredKeys].sort()) === JSON.stringify(EXPECTED_SINKS) &&
        declaredKeys.length === EXPECTED_SINKS.length
    )
    // 宣告要被執行期消費：`Object.keys(settled)` 跟它比，不同就 throw。
    check(
      'snapshotRunState 必須在執行期拿實際 key 集合跟 SETTLED_STATE_KEYS 比對並 throw',
      /const actualKeys = Object\.keys\(settled\)\.sort\(\)/.test(codeOnly) &&
        /actualKeys\.join\(','\) !== \[\.\.\.SETTLED_STATE_KEYS\]\.sort\(\)\.join\(','\)/.test(
          codeOnly
        ) &&
        /settled-state 的欄位集合被改了/.test(codeOnly)
    )
    // 來源物件也要凍：投影擋不住對來源的寫入。
    check(
      'runSnapshotFreshness 必須在定案時 deep-freeze（投影擋不住對來源物件的寫入）',
      /const runSnapshotFreshness = deepFreezeDecisionRow\(/.test(codeOnly)
    )
    // Set 型 sink 一定要展開複製：`JSON.stringify(Set)` 恆為 `{}`，塞本體等於沒比。
    check(
      'Set 型 sink 必須展開複製，不能塞 Set 本體（JSON.stringify(Set) 恆為 {}）',
      /sourcesFailed: \[\.\.\.sourcesFailed\]/.test(codeOnly) &&
        /sourcesRateLimited: \[\.\.\.sourcesRateLimited\]/.test(codeOnly) &&
        /sourcesUsed: \[\.\.\.sourcesUsed\]/.test(codeOnly)
    )
  }
  check(
    'level 算完後必須 deep-freeze qualityGate 與 sourcesUsed',
    /deepFreezeDecisionRow\(qualityGate\)/.test(codeOnly) &&
      /Object\.freeze\(sourcesUsed\)/.test(codeOnly)
  )
  check(
    'podcast-cron 必須把 run 的 now 傳進 context helper',
    i > 0 && codeOnly.slice(i, i + 200).includes('now.getTime()')
  )
  // capability boundary：呼叫端只准傳兩個純資料參數。
  // 多傳第三個（例如 tradeDecisions / qualityGate）就是把 boundary 打開。
  const callArgs = i > 0 ? codeOnly.slice(i + 'await buildContextSummaryByCode('.length) : ''
  const argText = callArgs.slice(0, callArgs.indexOf(')\n') >= 0 ? callArgs.indexOf(')\n') : 200)
  check(
    'context helper 只准收兩個參數（priceEntries, nowMs）',
    i > 0 && argText.split(',').length === 2
  )
  // 時序：脈絡必須排在 level 解析**之後**，否則「讀 sidecar 去改 qualityGate」
  // 還能反過來把 run level 降級（Codex R15/R16/R17 連三輪從這個角度打進來）。
  // 用**程式碼**當錨點，不用註解——codeOnly 已經把註解剝掉了。
  const levelIdx = codeOnly.indexOf('const level = resolveLevel(')
  check('脈絡必須排在 level 解析之後（時序上不可能影響 level）', levelIdx > 0 && i > levelIdx)
}
// 只切到「下一個 export」為止；切到檔尾會把後面的接線當成 renderer 的證據。
// 永遠成立——等於量錯東西，把自己的接線當成 renderer 的證據。
const afterRender = codeOnly.split('export function renderResearchNotes')[1] || ''
const renderBody = afterRender.split(/\nexport (?:function|const|async) /)[0]
check(
  'renderResearchNotes 必須把脈絡印出來（不然修好等於沒人看得到）',
  /contextSummaryByCode/.test(renderBody)
)

// ── D. gate 自己有沒有被接上電（exact-once）──────────────────────────────
// 「已掛進 verify chain」如果只靠人講，就是宣告不是證據。這裡直接解析 package.json：
// script 必須存在、且在 verify:local:static 裡**恰好被呼叫一次**（漏掛與重複掛都算違規）。
const pkg = JSON.parse(readFileSync(path.join(ROOT, 'package.json'), 'utf8'))
const selfScript = pkg.scripts?.['check:podcast-context-contract']
check('package.json 必須定義 check:podcast-context-contract', typeof selfScript === 'string')
check(
  'gate 必須同時跑靜態檢查與 runtime 測試',
  typeof selfScript === 'string' &&
    selfScript.includes('check-podcast-context-contract.mjs') &&
    selfScript.includes('podcast-context-routing.test.mjs')
)
// 「這支 gate 有沒有被掛進 verify:local:static」**不能由這支 gate 自己驗**：
// 從 chain 拔掉的時候它根本不會被執行，也就不會抗議——那是假保護（Codex R7 Standards #1）。
// 那條 tooth 放在外部的 `tests/scripts/verify-chain-wiring.test.js`
//（該檔開頭已經記著同一個教訓：「gate 保護不了呼叫自己的那行字」）。

if (failures.length > 0) {
  console.error(`[check-podcast-context-contract] FAIL ${failures.length} 項：`)
  for (const f of failures) console.error(`  - ${f}`)
  process.exit(1)
}
console.log(
  `[check-podcast-context-contract] OK: ${checked} 項不變式全過（行為 / 決策影響 / 接線 / 呈現）`
)
