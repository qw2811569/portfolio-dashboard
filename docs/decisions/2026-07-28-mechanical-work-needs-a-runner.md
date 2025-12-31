# 確定性重複流程進 runner，不派 LLM

日期：2026-07-28
狀態：定案（Claude / Codex / Qwen 三方收斂，Codex 版勝出）
升級為：CLAUDE.md 鐵律 15；同時修訂鐵律 7

## 觸發事故

用戶問「做一集 podcast 要多少 token」。估算週三集 120–150 萬。拆開後承認：**六到七成是拿 LLM 當昂貴的 shell**。

`docs/self-media/podcast/EPISODE-PLAYBOOK.md` 有 40 條指令、固定相依順序。每個參數都推得出來：

| 步驟 | 參數來源 | 有判斷嗎 |
| --- | --- | --- |
| 集號 | Ledger 尾列 +1 | 無 |
| 集型 | 集號奇偶（例外走 exception 五欄） | 無 |
| 對帳單窗 | 前一份釘住的 `window.end` | 無 |
| 族群榜 baseline | 上週五 | 無 |
| collect→check→promote | 固定三步，順序寫死 | 無 |

那是狀態機，而狀態機已經寫下來了——用自然語言。計畫卻是叫 agent 讀那份散文、一條一條打。

## 鐵律 15（CLAUDE.md 一行版）

> **15. 確定性重複流程進 runner**：輸出若由輸入完全決定且會再跑，做成一支可重跑指令並接上 CLI／CI／timer；不派 LLM 照散文 SOP 操作。

**「接上 CLI／CI／timer」是這條的牙齒，不可省。** Claude 與 Qwen 的版本都只寫「寫 runner」，Codex 指出那不夠——寫了不掛等於沒寫。

活證據：`check-tracking-universe.mjs` 判斷完全正確，但

```
$ rg -l 'check-tracking-universe' deploy scripts .github package.json | wc -l
0
```

沒掛任何 timer。所以 3693 營邦的退出要等人用眼睛看到。**工具存在 ≠ 工具會跑。**

## 鐵律 7 的修訂

原文「只有 trivial 機械事才 solo」讀起來像「機械事派一個 LLM 就好」，方向與鐵律 15 相反。改為：

> 只有一次性 trivial 工作可 solo；可重複機械流程走鐵律 15，需判斷且拿不準才派三方。

## 為什麼散文 SOP 特別貴

寫 runner 要當場決定邊界：retry 幾次？某步失敗要 skip 還是擋？跨連假怎麼算？散文可以把這些推給「agent 到時候自己判斷」。

**散文 SOP ＝ 延後的決策，每跑一次付一次錢。runner ＝ 決策一次，之後免費。**

| | LLM 跑機械事 | runner |
| --- | --- | --- |
| 每次成本 | 高，每次都付 | 寫一次，之後 ~0 |
| 結果 | 不確定，可能漏步驟、順序錯 | 每次一樣 |
| 會不會忘 | 會 | 不會 |

## 例外（三方各提，合併）

1. **一次性探索** — 只跑一次寫 runner 是浪費。界線在「會不會再跑」，不在「機械與否」。（Claude）
2. **規則未穩定** — 規則本身還在拷問時寫 runner 會把錯的規則凍住。（Claude）
3. **除錯期間** — 輸出「看起來」被輸入決定，但你還不知道輸入是什麼。自動化無知＝把 bug 量產。（Qwen）
4. **創作／商業判斷／本人持倉／視覺核准** — runner 只能備料、驗 receipt、停在 `REVIEW_REQUIRED`，不得替人判斷或簽名。（Codex）
5. **外部資料未釘 raw bytes／日期／vintage** — 不算「輸入完全決定」，先 snapshot 再自動化。（Codex）

Qwen 提的「同一流程人工跑滿兩次才寫 runner」列為 heuristic，**不寫成硬例外**——高風險一次性 migration 仍值得先做 dry-run runner。（Codex 裁定）

## 架構約束：produce 與 verify 是兩個 seam

`docs/decisions/2026-07-27-wed-fri-production-capability.md` §D1 已明文推翻「一個 seam」的設計，本輪 Claude 重犯、Qwen 跟著畫錯，由 Codex 指出。

**runner 只有 producer seam。** `ep-deliverables.check-all` 是獨立重跑的 verifier，不由 producer 呼叫——壓成一個等於 producer 自判 PASS，而那正是現況的洞。

runner 的狀態機可以 `yield` 在 `WAITING_FOR_INPUT`（等稿、等錄音），resume 後續跑；最終仍由 V seam 重跑。

## 跨 repo 邊界

自動化的 evaluator 與 cron 必須住 outer repo 的 tracked ENGINE。寫在 `docs/self-media/podcast/tools/` 再掛 systemd，production 拿不到（self-media 不上 VM）。

## podcast 工具四分（43 支，本輪副產物）

| 類 | 數 | 說明 |
| --- | --- | --- |
| **P** producer | 11 | 進 runner。collect ×3、gen ×2、promote-draft、scan_biaotai、fetch-us-market、freeze-published-calls、preflight-new-call、voice-feedback --brief |
| **V** verifier | 20 | 獨立重跑，不由 producer 呼叫。全部 check-*、lint-deliverable、verify-*、bind-recording --verify |
| **L** 外部生命週期 | 3 | mark-published、verify-publication、transcribe.py |
| **M** 維護／報表／測試 | 9 | audit-price-indicators（已棄）、build-corporate-action-ledger、calibrate-flow-tolerance、calls-stats、monthly-performance、review-error-ledger、roster-table、run-negative-fixtures（CI）、sync-notion-calls-db |

**禁自動跑**：`check-holdings-signoff --sign`、`check-visual-signoff --sign`、`voice-feedback --add`、`bind-recording --audio` — 都是人／外部事件入口，runner 偽造它們等於假簽名。

## 施工順序（三方定案）

```
② runner P seam（Slice 0→3）──► ③ PLAYBOOK 瘦身
        ∥
① 到期偵測＋標記（住 outer repo ENGINE，只比日期）
        └─► 自動結算：schema 有 ≥3 案例才做
```

原本 Claude 排 ①→②③，被 Qwen 駁三處：① 與 ② 零相依（①擋的是週三第二段的**內容**，不擋 runner 施工）；③ 必須在 ② 之後（不知道要刪什麼，直到 runner 接住）；① 的自動結算需要事件日曆、EPS 查詢、「沒回來」的閾值——那是一組**新資料源**，一個營邦樣本不夠 TDD 一個 schema。

## TDD 切片（Qwen 排序，Codex 確認）

| 片 | seam | 紅 | 反轉 mutation |
| --- | --- | --- | --- |
| 0 參數推導 | `deriveParams(ledgerTail, today)` | 尾列 EP41 → 回 42/wed；偶數尾列 → fri | 奇偶規則反轉 |
| 1 相依解析 | `nextSteps(state)` | market-pack 是 draft 時回 check，不跳 collect-sector-board | 拿掉 sb→mp 的邊 |
| 2 fail-closed | `shouldRun(step, gates)` | check-market-pack FAIL 後不回 collect-sector-board | FAIL 當 warning |
| 3 指令建構 | `buildCommand(step, params)` | collect-market-pack 吃 `--episode 42`、collect-weekly-scorecard 吃 `--episode ep42`，混用即紅 | 兩者參數對調 |

Slice 0 先於 Slice 1：`state.episode` / `state.slot` 就是 `deriveParams` 的輸出，先測狀態機等於先測下游。（Qwen 駁倒 Claude 的原提案）

## 本輪的錯誤紀錄

- Claude：工具基數說 41（實 43）、CLAUDE.md 說 101 行（實 119），兩個數字都沒實查就寫進 brief
- Claude：重犯已被 LOCK 推翻的「一個 seam」設計，因為沒讀 `2026-07-27-wed-fri-production-capability.md`
- Qwen：`preflight-new-call` 判為「有判斷所以不進」，實際它不選股、只對已給代號跑固定體檢
- Claude：`lint-deliverable` 主張不進 runner，理由是「稿還不存在」——把 runner 當一次性 shell，忽略 state machine 可 yield/resume
