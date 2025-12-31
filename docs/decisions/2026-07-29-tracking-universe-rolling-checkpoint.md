# 追蹤池 event_horizon 改滾動檢查點，roster hash 與檢查排程脫鉤

日期：2026-07-29
狀態：已執行（EP41 開工前置）
相關：`docs/decisions/2026-07-28-mechanical-work-needs-a-runner.md`（鐵律 15）、`docs/decisions/2026-07-27-podcast-asset-architecture.md` 決策 D（簽章）、`docs/self-media/podcast/EPISODE-PLAYBOOK.md` §0 ①／§8.8

## 問題

`docs/podcast/tracking-universe.md` 的 `event_horizon` 欄被填成**一次性事件**（`2026-06-01 NVIDIA keynote`、`2026-06-01 keynote + Q2 法說`），其餘六檔填 `n/a`。

2026-07-28 實測：

```
$ node tools/check-tracking-universe.mjs
❌ 檔內 13 個日期全部已過期（最新 2026-07-27）— event horizon 走完了
FAIL: 十檔股池不新鮮，不得當本週對帳單的權威來源
```

這不是「資料忘了更新」，是**欄位設計必然走到的終點**：一次性錨點過了就永久過期，`n/a` 那幾檔則是根本沒有任何機制會叫人回頭看。營邦 3693 能在 2026-07-27 被結算退出，靠的是有人用眼睛看到，不是系統叫的（鐵律 15 的活證據）。

## 決議

### D1 · `event_horizon` 語意改成「下一個檢查點日期」

- 值一律是 `YYYY-MM-DD`，到期滾下一期。
- 節奏綁**每月營收**（台股規定次月 10 日前公布上月營收）→ 檢查點是每月 10 號。算法在 `scripts/lib/revenue-checkpoint.mjs`（`nextRevenueCheckpoint` / `checkpointAfter`，已有測試 `tests/lib/revenueCheckpoint.test.js`、`tests/lib/rosterReviewDue.test.js`）。
- **到期＝該重看，不等於該下車。** 判定吃各檔既有的「警戒／下車訊號」欄，不在 `event_horizon` 再發明一份判準。
- 一次性事件（keynote、法說）寫在文件的「事件觸發股池」節當背景，**不寫進這一欄**。
- 舊寫法「持續追蹤股池不設 event_horizon」同批作廢：分類現在決定「檢查時看什麼」，不決定「有沒有檢查點」。

EP41 開工當下九檔一律填 `2026-08-10`。

### D2 · `computeContentHash` 排除 `event_horizon`

`scripts/sync-tracking-universe.mjs` 的 `computeContentHash` 原本把 `event_horizon` 算進去。滾動檢查點每月前進一次 → `content_hash` 每月變一次 → `reviewed_roster_hash` 立刻對不上 → gate 報「檢視的是舊名單」，但**名單根本沒動**。

假警報會訓練人忽略 gate，所以 hash 只覆蓋 roster 身分七欄：`code` / `name` / `source` / `primary_label` / `valuation_method` / `status` / `joined_date`。這七欄任一變動＝真的動了名單＝該重新人工檢視。

一次性後果：hash 定義改變使 `content_hash` 由 `d9d9b8b3…` 變成 `c97189bd…`，`reviewed_roster_hash` 同步重錨。**成員 byte 級零變動**，所以 2026-07-27 用戶核准的那份 roster 仍然有效；此事記在 tracking-universe 的變更紀錄表。

### D3 · gate 改逐檔 typed loader，不再 regex 掃全文

`check-tracking-universe.mjs` 原本是「掃全文，所有日期都過期才報」。兩個洞（2026-07-28 crossexam U1 已點名）：

1. 檔案任何角落有一個未來日期（變更紀錄、候選表、退場表都有日期）就恆綠 → 印出「我檢查過了」的**假訊號**，比沒有 gate 更危險。
2. 就算報紅也說不出哪一檔到期，人還是得自己找。

改成逐列解析 roster 表，拿 `code` + `event_horizon`，**具名報到期**；並加 `--max-horizon-days`（預設 45）擋「把日期推到很遠等於關掉 gate」。

三面 witness（缺一不可）：

| 案例 | 期望 | 實測 |
| --- | --- | --- |
| 真實檔案，as-of 2026-07-29 | PASS | PASS |
| 同一份檔，as-of 2026-08-11 | 具名 FAIL | 點名 9 檔逾期 1 天 |
| 3231 退回一次性事件錨、檔內另有未來日期 2026-09-30 | 具名 FAIL | 點名 `3231 緯創：event_horizon「2026-06-01 NVIDIA keynote」不是檢查點日期` |

第三案已收成 negative fixture `tools/run-negative-fixtures.mjs` #26。原本的 #26 是「不注入，鎖住真實檔案的 stale 現況」，那個現況被修掉後 fixture 跟著失效 → **回歸鎖不能綁在會變的東西上**，改成注入式。

### D4 · 誠實標示簽章缺口

Qwen hostile audit（`ep41/research-depth-audit-2026-07-29.md` F5）指出：`reviewed_by` 是純字串、無簽章驗證，agent 改完檔自己重蓋 hash 也會 PASS。gate 擋不住這件事，就至少要講出來，所以 PASS 時多印一行：

```
⚠ reviewed_by 無簽章驗證：本 PASS 只證明「有人填了檢視紀錄且 hash 對得上」，
  不證明人類真的重新看過名單。
```

真簽章（ed25519 私鑰放 keychain）仍在 `2026-07-27-podcast-asset-architecture.md` 決策 D，未做。

> ⚠️ 簽章規格已由 [2026-10-15 修正 decision](./2026-10-15-podcast-approval-signature-correction.md) 更正（ed25519 不支援 Secure Enclave；日後方向採 P-256＋Secure Enclave）。

## 沒做的（明列，不假裝已解）

- **自動結算**：到期時自動對下車訊號判定要不要退出。九檔的訊號具體程度不一（「投信維持 0」可判定、「載板報價回落」偏質性），三方 2026-07-28 定案要 schema 有 ≥3 個案例才做，目前只有營邦 3693 一個。
- **掛 timer**：`rg -l 'check-tracking-universe' deploy scripts .github package.json` 目前仍是 0。鐵律 15 的「工具存在≠工具會跑」這一半還沒解，檢查點到期沒有東西會叫人。
- **`reviewed_content_hash` 分離欄**（Qwen F5 建議 2）：未做。D2 已讓 `event_horizon` 不再弄髒簽章，其餘欄變動本來就該重新檢視，所以判定為現階段不需要；若之後出現「非成員欄常態變動」再回來做。

## 改到的檔

- `docs/podcast/tracking-universe.md`（主 repo）
- `scripts/sync-tracking-universe.mjs`（主 repo·`computeContentHash`）
- `docs/self-media/podcast/tools/check-tracking-universe.mjs`
- `docs/self-media/podcast/tools/run-negative-fixtures.mjs`（#26 ＋ `FRESH_UNIVERSE` accept witness）
