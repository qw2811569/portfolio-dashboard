# Conviction tier 三態契約 · `stockSignalMeta` 的 `convictionGateStatus` UI 顯示規則

**日期**：2026-05-20
**狀態**：✅ 決議
**範圍**：所有讀 `stockSignalMeta.convictionGateStatus` / `convictionHighCount` / `convictionGateLimit` 的 consumer（UI、print renderer、history rehydration、未來 dashboard / chip / badge）

## TL;DR

`stockSignalMeta` 的 conviction 三欄是 **三態（tri-state）**，**不是 boolean**。任何 UI / print / chip / badge 在顯示「AI 自評信心 gate 狀態」前必須先區分這三種狀態：

| 狀態                 | 欄位呈現                                           | 語意                                       | UI 範例                                       |
| -------------------- | -------------------------------------------------- | ------------------------------------------ | --------------------------------------------- |
| **Absent**（未測量） | 三欄全部缺失（`undefined`）                        | AI 沒有給 convictionTier 資料，gate 沒跑過 | 🔘 灰燈 / 不顯示 chip / 「本次未自評」        |
| **measured-ok**      | `convictionGateStatus: 'ok'`                       | gate 跑過，高信心 ≤ 上限，通過             | 🟢 綠燈 / 「AI 自評信心校準正常」             |
| **measured-failed**  | `convictionGateStatus: 'too-many-high-conviction'` | gate 跑過，高信心超過上限，警告            | 🔴 紅燈 / 「AI 標 N 個高信心，超過 3 個上限」 |

**禁止：將 Absent 跟 measured-ok 混合顯示為綠燈** — 那會讓使用者誤以為 AI 真的「跑過 gate 並通過」，但實際上 AI 根本沒有產出 convictionTier 結構化資料。

## 為什麼有 Absent 狀態

R0/R1 沒有 convictionTier。Sprint 4 §1 才加進去（commit `0ccf5b44`/`072aa7bd`），R2-B（`8d436102`）才把 gate 傳播到 report meta。所以實際生產環境的 history 會有兩種日報並存：

1. **新版日報**（Sprint 4 之後）— AI prompt 要求輸出 convictionTier，extractor 會計 `convictionHighCount`、發出 `convictionGateStatus`
2. **舊版日報** / **AI 沒照 prompt 走的日報** / **AI 模型降級時的 partial output** — 沒有 convictionTier 欄位，extractor 刻意 **不發出** conviction meta（per Codex R2 review + R3 review · `feedback_three_way_mutual_qa_required`）

下游 consumer 看到「沒 convictionGateStatus 欄位」**不能** 補一個預設 'ok' 上去，因為那會把「沒測量」當「測量過正常」處理 — 不誠實。

## 跨層保證

| 層                                                                                                              | 行為                                                                                                  |
| --------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------- |
| **Extractor** (`dailyAnalysisRuntime.js` `extractDailyStockSignals`)                                            | 只有當 `rows.filter(row => row.convictionTier).length > 0` 才發出 conviction meta；否則三欄全部不寫   |
| **Batch runner** (`stockSignalBatchRunner.js` `buildCombinedResult`)                                            | 同上 — 只有 tier-bearing rows 才發 meta                                                               |
| **Workflow merge** (`useDailyAnalysisWorkflow.js`)                                                              | 同上 — merge 後重算，沒 tier rows 就不發                                                              |
| **Report persistence** (`dailyAnalysisRuntime.js` `normalizeStockSignalMetaForReport` + `buildStockSignalMeta`) | `value == null` guard，`null` 不會被 `Number()` 轉成 0（per memory `feedback_number_null_zero_trap`） |
| **History rehydration** (`reportUtils.js` `normalizeStockSignalMeta`)                                           | 同上 — `null` 被當 absent 不是 0                                                                      |

A1（centralize constant `STOCK_SIGNAL_CONVICTION_HIGH_LIMIT`）+ A2（null guard）+ A3（本 doc）是同一輪 R3 follow-up 的三個面向：限制是同一個、跨層 null 不可變 0、UI 顯示要懂三態。

## UI 實作守則

當任何 component / chip / badge / print panel 要顯示 conviction gate 狀態時：

```js
// ✅ 正確 — 顯式三態判斷
const meta = report?.stockSignalMeta
if (!meta || meta.convictionGateStatus == null) {
  return null // Absent: 不顯示 chip
}
if (meta.convictionGateStatus === 'ok') {
  return <Chip color="green">AI 自評信心校準正常</Chip>
}
if (meta.convictionGateStatus === 'too-many-high-conviction') {
  return (
    <Chip color="red">
      AI 標 {meta.convictionHighCount} 個高信心，超過 {meta.convictionGateLimit} 個上限
    </Chip>
  )
}
// 未知 status → 不顯示 / 灰燈
return null
```

```js
// ❌ 錯誤 — 把 Absent 當 ok
const passed = meta?.convictionGateStatus !== 'too-many-high-conviction'
return passed ? <Chip color="green">OK</Chip> : <Chip color="red">超標</Chip>
//                ^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^^ 沒測量 → 綠燈 → 對 user 撒謊
```

## 相關 memory / decision

- `feedback_number_null_zero_trap.md` — `Number(null) === 0` 第 4 次踩同 pattern，A2 修
- `feedback_three_way_mutual_qa_required.md` — Codex R2 / Qwen R2 / Codex R3 三輪 review 共識
- `feedback_one_round_lgtm_too_lenient.md` — 三輪 mutual review 後才有資格 LGTM 的紀律
- Sprint 4 §1 commit chain：`0ccf5b44` → `072aa7bd` → `8d436102` → `a1d15cdd`

## 未來想推翻時

如果未來要：

- 把上限從 3 改成 N（>3 或 <3）→ 改 `STOCK_SIGNAL_CONVICTION_HIGH_LIMIT` 一個常數，所有 parser / batch runner / workflow merge / supplemental batch prompt / primary daily prompt / STOCK_SIGNALS schema 描述都自動同步（template literal 替換）
- 加入第四種狀態（例：`'partial-coverage'` 表示「只有部分股票有 tier」）→ 必新寫 decision 推翻本文
- 廢掉 conviction tier 整套機制 → 必新寫 decision 推翻本文 + 標 SUPERSEDED
