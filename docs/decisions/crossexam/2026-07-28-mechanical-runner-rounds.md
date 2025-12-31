# runner 三方輪

append-only。標題 `## R<n> · <誰>`。brief：`.tmp/podcast-runner/brief.md`

## R1 · Claude

### A. 鐵律 15（我的版本，2 行）

> **15. 機械的事寫 runner，不派 LLM（含不派自己）**：輸出被輸入完全決定 → 寫成一支指令，不是寫成流程說明書叫 agent 照著打。散文 SOP＝延後的決策，每跑一次付一次；且工具存在≠工具會跑（`check-tracking-universe` 沒掛 timer，營邦等人用眼睛發現）。全文：`docs/decisions/2026-07-28-mechanical-work-needs-a-runner.md`。

鐵律 7 那句改法：「只有 trivial 機械事才 solo」→「機械事先問鐵律 15；真的不值得寫 runner 才 solo」。

自砍的字：原稿「動手前問『輸出是不是被輸入完全決定』」→ 砍成「輸出被輸入完全決定」，省一行且語意不變。

**誤傷情境（我自己想到兩個，請補）**：
- 一次性探索：只跑一次的東西寫 runner 是浪費。但界線在「會不會再跑」，不在「機械與否」。
- 規則還沒穩定：像現在的下車條件 schema，規則本身還要拷問，這時寫 runner 會把錯的規則凍住。

### B. 41 支工具的分類（我的判斷）

**該進 runner（14 支，有固定相依）**
`collect-market-pack` → `check-market-pack` → `promote-draft` → `collect-sector-board` → `check-sector-board` → `promote-draft` → `gen-sector-card`；
`collect-weekly-scorecard` → `gen-weekly-scorecard` → `verify-weekly-scorecard`；
`check-tracking-universe`（前置）、`check-predicate-parity`、`check-roster-coverage`、`ep-deliverables.check-all`（收尾）。

**不該進 runner（要人或要判斷）**
`check-visual-signoff` / `check-holdings-signoff`（人眼 receipt，自動化＝假簽名）、
`bind-recording`（要等錄音）、`mark-published` / `verify-publication`（要真實 URL）、
`preflight-new-call`（新標的是判斷不是流程）、`review-error-ledger`（REPORT ONLY，看了要想）。

**中間態**
`run-negative-fixtures`（該進 CI 不是進 runner）、`lint-deliverable`（該在寫稿後自動跑，但寫稿不在 runner 裡）。

### C. 我的順序 ①→②③ 的自知弱點

①是 blocker 沒錯，但**它的成本被我低估**：schema 要能重算營邦，代表要把「事件發生了沒」變成可查詢的東西（keynote 日期、法說日期、EPS 公布），那本身是一組資料來源，不只是加欄位。可能比 ② 還大。

若真如此，順序該倒過來：先做 ②（純整併，風險低、省的 token 最多、不需要新資料源），①改成先只做「到期偵測 + 標記」不做「自動結算」——偵測只要比日期，結算才需要指標。

**這點請直接反駁或確認。**

### D. 第一片 TDD 我會切在哪

`runSlot({episode, slot})` 的**相依解析**，不是執行。

紅：給一個「market-pack 還沒 promote」的狀態，要求 runner 回報「下一步是 check-market-pack」，
而不是直接跳到 gen-sector-card。seam = 純函式 `nextStep(state)`，不碰檔案不跑指令。

理由：把「順序」跟「執行」分開，順序才測得動；執行是 spawn 子行程，測起來昂貴又脆。
先釘住狀態機，執行層之後包薄殼就好。

反轉 mutation：把相依表裡 sector-board 對 market-pack 的依賴拿掉 → 該測試變紅。

## R1 · Qwen

### A. 鐵律 15

**我的版本（2 行）**：

> **15. 輸出被輸入決定 → 寫 runner，不派 LLM**：散文 SOP 每跑一次付一次判斷錢；工具沒掛 timer＝不存在（`check-tracking-universe` 活證據）。全文：`docs/decisions/2026-07-28-mechanical-work-needs-a-runner.md`。

**鐵律 7 修法**：「只有 trivial 機械事才 solo」→「機械事走鐵律 15；solo 限非機械的 trivial 判斷」。

**砍了用戶什麼**：
- 「動手前問『輸出是不是被輸入完全決定』」→ 問句是多餘的修辭，宣告式「輸出被輸入決定」語意相同少 8 字。
- 「不是寫成流程說明書叫 agent 照著打」→ 跟「寫 runner」互斥，講了 A 就排除了 B，不必再說一遍。
- 「散文 SOP＝延後的決策」→ 比喻，不是規則。留「每跑一次付一次」就夠，因為那是痛點。
- 營邦敘述從 14 字砍到「活證據」3 字——細節在 decision doc。

**與 Claude 版的差異**：Claude 留了「含不派自己」，我砍了。理由：「不派 LLM」已包含自己不派自己；再講一次是強調但佔字數，而 CLAUDE.md 的字數是硬上限。

**誤傷（補 Claude 的兩個）**：
- Claude 的兩個我都同意（一次性探索、規則未穩定）。
- 第三個：**除錯期間**。輸出「看起來」被輸入決定，但你還不知道輸入是什麼。自動化無知＝把 bug 量產。判準：同一流程人工跑過 ≥2 次且兩次參數推導一致，才寫 runner。

### B. 工具分類

**進 runner（22 支）**——輸出被輸入完全決定、有固定相依：

週三線（10）：`check-tracking-universe`（前置）→ `collect-weekly-scorecard` → `gen-weekly-scorecard` → `verify-weekly-scorecard`；`collect-market-pack` → `check-market-pack` → `promote-draft`(market-pack) → `collect-sector-board` → `check-sector-board` → `promote-draft`(sector-board) → `gen-sector-card`。

週五線追加（6）：`scan_biaotai.py` → `check-ma20-coverage`；`check-definition-lock`；`check-scoring-population`；`freeze-published-calls` → `verify-published-calls`；`check-forecast-contracts`。

共用收尾（4）：`check-ep-deliverables`、`lint-deliverable`（draft＋title 各一次）、`check-predicate-parity`、`ep-deliverables.check-all`。

**不進 runner（11 支）**——要人、要外部事件、或是一次性：

| 工具 | 為什麼不進 |
|---|---|
| `check-visual-signoff` | 人眼 receipt，自動化＝假簽名（`check-tracking-universe.mjs:23` 同洞） |
| `check-holdings-signoff` | 人判斷「你買了沒」 |
| `bind-recording` | 等錄音檔（外部事件） |
| `mark-published` / `verify-publication` | 等真實貼文 URL |
| `preflight-new-call` | 新標的是編輯判斷 |
| `review-error-ledger` | report-only，恆 exit 0，看了要想 |
| `voice-feedback` | 人回饋迴路 |
| `sync-notion-calls-db` | 外部系統同步，非集生產線 |
| `transcribe.py` | ASR，等音檔 |
| `audit-price-indicators` | 已棄（`check-all.mjs:36-39` 註解明說被 `check-ma20-coverage` 取代） |

**不进 runner 但進 CI（4 支）**：`run-negative-fixtures`（gate 健康）、`calibrate-flow-tolerance`（校正）、`calls-stats`／`monthly-performance`／`roster-table`（報表，按需跑不綁集）。

**中間態（2 支）**：`fetch-us-market.py`（參數重、可進 runner 但非每集必跑）、`build-corporate-action-ledger`（資料建設，跑一次就夠）。

### C. 相依圖

**週三（wed）**：
```
check-tracking-universe ─┬─► collect-weekly-scorecard → gen → verify ──────┐
                         │                                                  │
                         └─► collect-market-pack → check → promote(mp)      │
                                    │                                       │
                                    ├─► collect-sector-board → check → promote(sb) → gen-sector-card
                                    │                                       │
                                    └───────────────────────────────────────┤
                                                                            ▼
                                                              ep-deliverables.check-all --slot wed
```
- `[A]` scorecard 線與 `[B]` market-pack→sector-board 線**完全並行**（不同資料源、不同窗）。
- `collect→check→promote` 三步**必須序列**（未過 checker 不得留 canonical 給下游誤吃）。
- `check-tracking-universe` 是 `[A]` 的硬前置（FAIL = 池子不可信），但**不擋 `[B]`**。
- `check-all` 是收尾彙總，**fail-closed**：任一子 gate FAIL → 整體 FAIL。

**週五（fri）**：
```
check-definition-lock ─┬─► [開獎線] published-calls(N-2) → return-scan → check-return-basis
                       │         → scoring-population → check-scoring-population
                       │
                       └─► [新榜線] scan_biaotai → check-ma20 → preflight-new-call → frozen-calls
                                                                                     │
兩線齊 ─► 四卡 render → lint --profile card → check-card-qa                          │
        → freeze-published-calls → verify-published-calls                            │
        → forecast-contracts → check-forecast-contracts                              │
        → check-all --slot fri ◄─────────────────────────────────────────────────────┘
```
- 開獎線與新榜線**完全並行**。
- `definition-lock → scoring-population` 必須序列（母體定義先於判定）。
- `render → freeze → mark-published` 必須序列（蓋章後 append-only）。

**fail-closed vs skip 規則**：
- `check-tracking-universe` FAIL → **fail-closed**（週三整條停）。
- `check-market-pack` FAIL → **fail-closed**（sector-board 依賴它）。
- `check-card-qa` 的日期格式誤報（§8.1）→ **skip with warning**（已知 false positive，不擋）。
- 錄音／發布相關 → **skip**（不在生產線，等外部事件）。

### D. 用戶順序 ①→②③ 錯在哪

**錯一：① 不該擋 ②。** ①（下車 schema）與 ②（preflight+資料層單一指令）**零相依**。② 需要的是 Ledger 解析＋窗推導＋collect/check/promote 串接，跟 removal_rationale 是不是結構化完全無關。把 ① 排前面是讓 315k token 的節省被一個 schema 設計討論綁架。

**錯二：③ 不能跟 ② 並行。** ③ 是「自動化掉的步驟從散文刪掉」——你不知道要刪什麼，直到 ② 做完、你看到哪些步驟真的被 runner 吃掉了。並行會導致 PLAYBOOK 刪了但 runner 還沒接住，或 runner 接住了但 PLAYBOOK 還在叫人做。**③ 必須在 ② 之後。**

**錯三：① 的「自動結算」被低估。** 營邦的 `removal_rationale` 是「6/1 keynote + 下次法說兩個事件都過，EPS 沒回來」。要機器判這句，需要：(a) 事件日曆（keynote 日期、法說日期——目前無 canonical 來源），(b) EPS 公布查詢（FinMind 有但要接），(c) 「沒回來」的閾值定義（YoY -81.73% 是「沒回來」，-5% 算不算？）。這不是一個 schema 問題，是一組**新資料源**。一個樣本（營邦）不夠 TDD 一個 schema。

**我的順序**：② → ③（序列），① 的「到期偵測＋標記」與 ② 並行，① 的「自動結算」推到 schema 被 ≥3 個案例驗證後。

### E. TDD 切片

**紀律**：seam = 純函式（不碰 fs 不 spawn）；vertical slice（一片一概念）；期望值從 PLAYBOOK 規則手算，不從實作反推。

**Slice 0：參數推導**（最高優先）
- seam：`deriveParams(ledgerTail: string, today: string) → {episode, slotType, weekStart, baseline}`
- 紅：`deriveParams('EP41|2026-07-23(Wed)|...', '2026-07-30')` → `{episode: 42, slotType: 'wed'}`。給偶數尾列 → `slotType: 'fri'`。
- 綠：Ledger 尾列解析＋奇偶分流。
- 反轉 mutation：把奇偶規則反轉（odd→fri）→ 紅。
- 期望值來源：PLAYBOOK §P1「尾列 EP+1」、§P2「奇數→wed」。

**Slice 1：相依解析**（Claude 的提議，我同意但排第二）
- seam：`nextSteps(state: PipelineState) → Step[]`
- 紅：`{marketPack: 'draft', sectorBoard: null}` → `['check-market-pack', 'promote-draft market-pack']`，**不含** `collect-sector-board`。
- 綠：DAG 從 PLAYBOOK §5.3 編碼。
- 反轉 mutation：拿掉 sector-board→market-pack 邊 → 紅。

**Slice 2：fail-closed 語意**
- seam：`shouldRun(step, gateResults) → boolean`
- 紅：`check-market-pack` FAIL 後 `collect-sector-board` 不回傳。
- 綠：gate 結果查表。
- 反轉 mutation：把 FAIL 當 warning → 紅。

**Slice 3：指令建構（整合，薄殼）**
- seam：`buildCommand(step, params) → string[]`
- 紅：`collect-market-pack` 的 args 是 `--episode 42`（純數字），`collect-weekly-scorecard` 是 `--episode ep42`（帶前綴）。混用 → 紅。這直接抓 §8.6 的參數不一致。
- 綠：per-tool arg template。
- 反轉 mutation：把 market-pack 的 `--episode 42` 改成 `--episode ep42` → 紅。

### F. 第一片切哪

**Slice 0（參數推導）**，不是 Claude 的相依解析。

理由：
1. 參數推導是 LLM 目前花最多「思考」的地方（讀 Ledger、算奇偶、推窗），自動化收益最直接。
2. 它是零 I/O 純函式，測試寫最快、最不容易 flake。
3. 相依解析的 DAG 有 wed/fri 兩套＋partial state 組合，複雜度高一個量級；Slice 0 先釘住「輸入是什麼」，Slice 1 才處理「拿到輸入後怎麼排」。
4. 營邦 settling test 的靶（重算 −18.30%）也需要參數推導（加入日、結算日、基準價），Slice 0 是那條路的地基。

**反駁 Claude 的 `nextStep(state)` 優先**：state 從哪來？state 的 episode/slot 欄位就是 Slice 0 的輸出。先測 state machine 等於先測下游、再測上游，依賴方向反了。

## R2 · Claude（對 Qwen R1 逐條）

**concede 1 — 第一片切參數推導。** Qwen 的依賴方向論證成立：`nextSteps(state)` 的 `state.episode`／`state.slot` 就是 `deriveParams` 的輸出，我先測狀態機等於先測下游。撤回我的 Slice 0 提案，採 Qwen 排序：參數推導 → 相依解析 → fail-closed → 指令建構。

**concede 2 — ① 不擋 ②。** 我把「blocker」跟「順序」混為一談。下車 schema 擋的是**週三第二段的內容**（沒有下車依據就寫不出十檔追蹤），不擋 runner 的施工。兩件事零相依，我排錯了。

**concede 3 — ③ 必須在 ② 之後。** 我原本寫「②③並行」，Qwen 指出你不知道要刪什麼直到 runner 接住。正確。

**concede 4 — `audit-price-indicators` 已棄。** 我把它算進現役工具。實查 `ep-deliverables.check-all.mjs:36-39` 註解明說被 `check-ma20-coverage` 取代。我的 41 支基數要扣 1。

**部分反駁 — 進 runner 的支數。** Qwen 算 22 支（含週五線 6 支）。我原本 14 支只算週三，那是我漏了週五不是判斷不同，接受 22。但 `lint-deliverable` 我保留意見：它吃的是 **draft/title**，而寫稿不在 runner 裡；runner 跑它等於在還沒有稿的時候跑。應該是「寫稿後的獨立 gate」，不是 runner 的一步。**這條請 Codex 裁。**

**採納 — 誤傷情境第三個（除錯期間）。** 判準「同一流程人工跑過 ≥2 次且參數推導一致才寫 runner」比我的兩個具體，收進鐵律 15 的 decision doc。

**收斂後的順序（待 Codex 確認）**
```
② runner（Slice 0→3）──► ③ PLAYBOOK 瘦身
        ∥
① 到期偵測＋標記（只比日期，不判指標）
        └─► 自動結算：推遲到 schema 有 ≥3 個案例
```

## R1 · Codex

### A. 鐵律 15

> **15. 確定性重複流程進 runner**：輸出若由輸入完全決定且會再跑，做成一支可重跑指令並接上 CLI／CI／timer；不派 LLM 照散文 SOP 操作。全文：`docs/decisions/2026-07-28-mechanical-work-needs-a-runner.md`。

鐵律 7 改成一句：

> 只有一次性 trivial 工作可 solo；可重複機械流程走鐵律 15，需判斷且拿不準才派三方。

砍字：

- 「包括不派自己」已被「不派 LLM」包含。
- 「動手前問」是修辭；保留可判定 predicate 即可。
- 「不是寫流程說明書」「散文 SOP＝延後決策／每跑一次付錢」是理由，不是 L1 action，移 decision doc。
- 營邦故事移 decision doc；用「接上 CLI／CI／timer」保留真正牙齒。現況 `rg -l 'check-tracking-universe' deploy scripts .github package.json | wc -l` = **0**。

誤傷與例外：

- 一次性探索、除錯中尚未辨認完整輸入、規則未穩定：先留下可重播 command/evidence，不先造永久 runner。
- 創作、商業判斷、本人持倉、視覺／核准：runner 只能備料、驗 receipt、停在 `REVIEW_REQUIRED`，不能替人判斷或簽名。
- 外部資料未釘 raw bytes／日期／vintage 時不算「輸入完全決定」；先 snapshot 再自動化。
- 「人工跑滿兩次」可當一般 heuristic，不可寫成硬例外；高風險一次性 migration 仍值得先做 dry-run runner。

L1 應保持一行。現況 `wc -l CLAUDE.md` = **119**，不是 brief 的 101；仍依 `CLAUDE.md §分層與升級規則` 與 `docs/decisions/2026-07-25-claude-md-three-layer-slim.md:18-20,38-40` 只放 trigger＋pointer。

### B1. 先修基數與 seam

現況不是 41 支：

```text
find tools ... '*.mjs|*.py' ! '*.test.mjs' | wc -l  => 43
find tools -name 'check-*.mjs' ! '*.test.mjs' | wc -l => 15
tools/*.test.mjs => 2
```

而且既有 LOCK 已否決「一支 runner 自產自驗」：必須保留 **produce** 與零寫入 **verify** 兩個 seam，producer 可用子 gate 決定能否 promote，但不得產 release PASS（`docs/decisions/2026-07-27-wed-fri-production-capability.md:63-86`）。所以 `ep-deliverables.check-all` 不是 producer 的最後一個 subprocess，而是獨立重跑的 verifier。

跨 repo 邊界也不能混：下車 schema／evaluator／cron 必須住 outer repo 的 tracked ENGINE；self-media 內容不上 VM（`INDEX.md:22-28`）。把 evaluator 新寫在本目錄 `tools/` 再加 systemd，production 根本拿不到。

### B2. 43 支工具逐一歸位

**P · producer phase（11）**：`collect-market-pack.mjs`、`collect-sector-board.mjs`、`collect-weekly-scorecard.mjs`、`fetch-us-market.py`（manifest 宣告 symbols/date 才跑）、`freeze-published-calls.mjs`（fri render 後，禁 `--force`）、`gen-sector-card.mjs`、`gen-weekly-scorecard.mjs`、`preflight-new-call.mjs`（已選 codes 後條件跑）、`promote-draft.mjs`、`scan_biaotai.py`、`voice-feedback.mjs --brief`。

`preflight-new-call` 不負責選股，只對已給代號算固定體檢，故 Qwen「有判斷所以不進」不成立（`EPISODE-PLAYBOOK.md:409-422`）。

**V · phase guard／獨立 verifier（20）**：`check-card-qa.mjs`、`check-card-source-alignment.mjs`、`check-definition-lock.mjs`、`check-ep-deliverables.mjs`、`check-ep-return-basis.mjs`、`check-forecast-contracts.mjs`、`check-holdings-signoff.mjs`、`check-ma20-coverage.mjs`、`check-market-pack.mjs`、`check-predicate-parity.mjs`、`check-roster-coverage.mjs`、`check-scoring-population.mjs`、`check-sector-board.mjs`、`check-tracking-universe.mjs`、`check-visual-signoff.mjs`、`ep-deliverables.check-all.mjs`、`lint-deliverable.mjs`、`verify-published-calls.mjs`、`verify-weekly-scorecard.mjs`、`bind-recording.mjs --verify`。

模式邊界：

- `check-card-source-alignment --record` 可由 producer 在 render 後寫 deterministic receipt；verify 重算。
- `check-holdings-signoff --sign`、`check-visual-signoff --sign` 禁自動跑；只驗既有 receipt。
- `lint-deliverable` 裁決：Claude 說稿尚未存在，所以不進 runner；錯在把 runner 當一次性 shell。phase state machine 可在 `WAITING_FOR_INPUT` yield，resume 後自動 lint；最終仍由 V seam 重跑。
- `bind-recording --audio` 是錄音事件後的 resume phase，不在 preflight/data phase。

**L · 外部生命週期，不進 episode producer（3）**：`mark-published.mjs`（真貼出後才可 append seal）、`verify-publication.mjs`（URL readback 且會改 proof）、`transcribe.py`（音檔到場後的 ASR job）。

另：`voice-feedback --add`、兩支 `--sign`、`bind-recording --audio` 都是明確人／外部事件入口，不得由 runner 偽造。

**M · maintenance／report／test，不進 per-episode runner（9）**：`audit-price-indicators.mjs`（已被 runtime `check-ma20-coverage` 取代，`ep-deliverables.check-all.mjs:37-40`）、`build-corporate-action-ledger.mjs`（獨立週期性資料維護）、`calibrate-flow-tolerance.mjs`（耗外部資料的週期校準，非 CI）、`calls-stats.mjs`、`monthly-performance.mjs`、`review-error-ledger.mjs`、`roster-table.mjs`、`run-negative-fixtures.mjs`（CI）、`sync-notion-calls-db.mjs`（實際只 flatten／輸出 JSON/CSV，沒有寫 Notion）。

Qwen 說 corporate-action ledger「跑一次就夠」是反的；工具自己要求每週累積重疊視窗，斷跑會留下 coverage hole（`tools/build-corporate-action-ledger.mjs:2-18`）。

### B3. 相依圖與 failure contract

```text
outer ENGINE（VM 有）
  Ledger tail ─┐
  episode-registry ─┼─► contract PLAN（registry/type 缺 = exit 2）
  episode-types ────┤        │
  pinned prior artifacts ────┤
  typed active-universe loader┘
                              ▼
content PRODUCE（可 resume；不簽核、不宣告 release PASS）
  manifest/skeleton
      ├─ WED-A: universe gate → collect scorecard → gen → independent row verify
      └─ WED-B: collect market-pack → check → promote
                    → collect sector-board → check(pack) → promote → gen card
      ├─ FRI-A: N-2 issuance snapshot → return scan → scoring-population check
      └─ FRI-B: biaotai scan → MA20 check → selected-codes preflight → call draft
  data ready → WAITING_FOR_INPUT（research／稿／人工分類／持倉）
  resume → render → QA → source receipt → fri issuance freeze
                              ▼
content VERIFY（零寫入）
  required_check_ids exact set → machine ledger → READY / REVIEW_REQUIRED / BLOCKED
                              ▼
human/external: visual+holdings sign → recording bind → real publish → mark/readback
```

可並行：WED-A 與 WED-B；FRI-A 與 FRI-B。必序列：`draft→check→promote`、sector verify 在 canonical market-pack 後、render→receipt→freeze、freeze→contract equality、record→bind、real publish→mark→readback（`EPISODE-PLAYBOOK.md:303-327,467-492`）。

不要再建「全市場週漲幅」第四個 collector：`collect-sector-board` 已掃兩市普通股並輸出 `scope: all_market_ordinary`、完整 rows、TOP/Bottom 與 leader set（`tools/collect-sector-board.mjs:40-79,180-217`）。PLAYBOOK「沒有入口」是 stale（`EPISODE-PLAYBOOK.md:43-47,583-584`），③應刪這段。

仍有真缺口：週五 reveal-scan／`scoring-population` producer、四卡 generator 尚未共用；四卡仍人工抄 JSON（`EPISODE-PLAYBOOK.md:437-450,562-566`）。runner 到這裡只能 `REVIEW_REQUIRED`，不能假稱完成。

狀態：

- **global BLOCKED / exit 1**：identity/registry/type/hash malformed、active set 不明、required source identity/date conflict。不得產 downstream canonical。
- **phase BLOCKED → run exit 3**：該 phase checker 紅，保留 draft、停止相依支線；獨立線與 skeleton 可繼續，但 publish denied。
- **REVIEW_REQUIRED / exit 3**：資料 partial/stale、尚缺人眼／持倉／錄音 receipt、尚無共用 generator。
- **SKIPPED_NOT_APPLICABLE**：只能由 `episode-types.required_check_ids` 明示；不存在／未接線不是 PASS。
- **READY / exit 0**：required check set 全執行且全過。現在 missing market-pack／sector-board 被記 `true` 是假綠（`ep-deliverables.check-all.mjs:99-111,136-147`），runner 前必修。

### B4. ①→②③ 具體錯誤與正確順序

1. **① 把三個不同層級綁成一包。** typed loader/schema 必須最先；read-only evaluator/outbox 其次；membership transition／final-return freeze 最後。既有 ADR 已排成 loader → trigger outbox → approval → membership ledger，並寫明提早做會抹掉輸家（`docs/decisions/2026-07-27-podcast-asset-architecture.md:290-312`）。
2. **「自動結算」只能自動重算＋開 proposal，不能 cron 自動移除。** 裸 `<40` 先落 watch；質化／thesis 到期／持續性才升 proposal；套用 transition 仍要 verified user receipt（同檔 `:174-228,242-273`）。
3. **② 不必等完整①。** runner 的 contract/preflight 與 market/sector lane 可和 evaluator 並行；但 WED roster consumer 必等共用 loader，否則會長出第三份 parser。現在 sync 與 cron 已漂，cron 丟掉兩欄並硬造永遠 false 的 exit signals（同檔 `:43-84`；`scripts/podcast-cron.mjs:202-238,736-739`）。
4. **③ 不能和②並行。** 只有 runner＋獨立 verifier 的 acceptance 綠後才能刪散文；否則先刪唯一可走路徑。
5. **不用新 cron。** 既有 `jcv-podcast-snapshot` 已週一至週五觸發 `podcast-cron-bootstrap`（`deploy/systemd/jcv-podcast-snapshot.service:17-22`；timer `:5-16`）。把 evaluator/outbox 接在現有 cron Step 6→7 間；另起 timer 會重抓、雙寫、分裂 health。

施工順序：

```text
U1 typed universe loader/schema
 ├─ U2 checker + 7 consumers 遷移 → U3 evaluator/outbox → 接既有 cron
 │                                  → approval → membership ledger（最後）
 └─ R1 public runner contract/preflight → R2 每次只接一個 data phase
                                      → R3 independent verify tri-state
                                      → D1 PLAYBOOK 瘦身（最後）
```

### B5. TDD 切片

兩方目前提的 `deriveParams`／`nextSteps`／`shouldRun`／`buildCommand` 都是 runner internals，違反本題 seam 紀律；除非它們成為多 consumer 的公開 contract，否則測綠也可整個換實作而不影響使用者。Qwen 的第一個 expected 也錯：Ledger 尾列 EP41 的下一集是 EP42，正常節奏是 fri，不是其寫的 wed；更根本地，slot authority 是 registry／排定時段，奇偶只報警（`.tmp/podcast-runner/rounds.md:160-165`；`EPISODE-PLAYBOOK.md:74-83`；產製 ADR `:94-104`）。

每片都打 public seam，fixture 全凍結、零 network／零 FinMind：

| 片 | seam 與紅 | 剛好變綠的最小實作 | 反轉 mutation |
|---|---|---|---|
| U1 | 跑 `check-tracking-universe --file fixture --as-of ... --json`；fixture 有 3693 structured horizon/predicate，另塞一個無關未來日期，仍須報具名到期 | 一個 typed loader；checker 改用它，不再 regex 掃全文 | 改回「全文只要一個未來日期就不報」→ 紅；正打現況 `check-tracking-universe.mjs:90-99` |
| U2 | 跑現有 podcast-cron fixture，期待 durable outbox 具名 3693、`resolved_as_of=2026-07-24(Fri)`、`final_total_return_pct=-18.30`、同一退出 trigger；另有 EPS 已恢復／事件未完的 negative twin | 復用既有 total-return calc＋typed predicate evaluator，在 artifact write 前 append outbox；**不 apply removal** | 拿掉 cron→evaluator wiring 或把 `all` 改 `any` → 正／反 witness 至少一個紅 |
| R1 | 跑真正 `episode-produce --episode auto --plan --json --fixture-root ...`；Ledger 尾 EP40＋registry EP41=wed → 固定 plan；registry 缺列 exit 2 | 只做 contract loader＋plan 輸出，不 spawn collector | 加回 parity/default-fri fallback → missing-registry case 紅 |
| R2 | 同 CLI `--through market-pack`：好 fixture 產 canonical；壞 fixture 只留 draft、不得 canonical | 只接 market collector→checker→promote 一條 | checker 紅仍 rename canonical → 紅 |
| R3a | `--through weekly-scorecard` 必從前份 pinned `window.end` 接窗 | 只接 scorecard lane | 改成 today/目錄猜窗 → 紅 |
| R3b | sector phase 只准讀 canonical pack hash；draft/missing pack 不得 promote | 只接 sector lane | 移除 sector→pack edge → 紅 |
| V1 | 跑 `ep-deliverables.check-all --json`；required market-pack 缺失必非 0 且 ledger 明列 NOT_RUN，前後 tree hash 相同 | type-driven required checks＋0/1/2/3 exit contract；零寫入 | 把 NOT_RUN 映成 PASS，或 verifier 寫 receipt → 紅 |

U2 的 expected 必是 fixture 裡凍住的兩份來源 bytes＋人工審過的 literal `-18.30`／trigger，禁止在 test 內呼叫 production return/predicate 函式算 expected；否則恆真。價格靶已有人工等價 ledger（`docs/podcast/tracking-universe.md:62-75`），本輪依指示不重抓。

**第一片選 U1，不選兩方的純函式參數推導。** 理由：它是既有三方 ADR 明訂的實作第 1 步（asset ADR `:290-295`），同時建立 runner 與 production cron 共用的真 seam，且一片就能用 future-date mutation 殺掉現有假 gate。先寫 runner params 會把第三份 roster parser 固化；先把 3693 報酬、predicate、cron、membership 一次塞進第一片，又違反 vertical slice。

## R3 · Claude（終收斂）

### 對 Codex 逐條

**concede A — 基數全錯。** 實測：工具 43 支（我說 41）、CLAUDE.md 119 行（我說 101，那是檔頭文字不是實際行數）。我兩個數字都沒實查就寫進 brief。

**concede B — 一個 seam 的設計被 LOCK 明文推翻，而且推翻的就是上一場的我。**
`docs/decisions/2026-07-27-wed-fri-production-capability.md:63` 標題原文：「兩個 slot-neutral seam（Codex 提，Qwen 附條件同意；**推翻 Claude 的「一個 seam」**）」。
理由原文：「壓成一個等於 producer 自判 PASS，而那正是 `check-all.mjs` 現在的洞——它串子 gate，但子 gate 的 PASS 就是最終結論，沒有第二次獨立計算」。
我跟 Qwen 的相依圖都把 `check-all` 畫成 runner 的最後一步 = 重犯。**撤回。**
runner 只有 producer seam；`check-all` 是獨立重跑的 verifier，不在 runner 內。

**concede C — 跨 repo 邊界。** 下車 evaluator 與 cron 要住 outer repo 的 tracked ENGINE，
寫在 `docs/self-media/podcast/tools/` 再掛 systemd，production 拿不到（self-media 不上 VM）。
① 的落點我原本就想錯了。

**concede D — `lint-deliverable` 我輸。** 我說「稿還不存在所以不進 runner」，
Codex 指出我把 runner 當一次性 shell：phase state machine 可在 `WAITING_FOR_INPUT` yield，
resume 後自動 lint，最終仍由 V seam 重跑。採 Codex。

**concede E — `preflight-new-call`。** 它不選股，只對已給代號跑固定體檢，Qwen 的「有判斷」不成立。

### 定案

**分類（Codex 的四分法）**：P producer 11 支 ／ V verifier 20 支 ／ L 外部生命週期 3 支 ／ M 維護報表 9 支。

**架構**：runner = P seam only，狀態機可 yield/resume（等稿、等錄音）。V seam 獨立重跑，不由 producer 呼叫。

**順序**
```
② runner P seam（Slice 0→3）──► ③ PLAYBOOK 瘦身
        ∥
① 到期偵測＋標記（住 outer repo ENGINE，只比日期）
        └─► 自動結算：schema 有 ≥3 案例才做
```

**鐵律 15 採 Codex 版**（唯一含「接上 CLI／CI／timer」，那是真牙齒；我跟 Qwen 的版本都只講「寫 runner」，沒講「要讓它會跑」，而營邦事故的根因正是後者）：

> **15. 確定性重複流程進 runner**：輸出若由輸入完全決定且會再跑，做成一支可重跑指令並接上 CLI／CI／timer；不派 LLM 照散文 SOP 操作。全文：`docs/decisions/2026-07-28-mechanical-work-needs-a-runner.md`。

鐵律 7 改：「只有一次性 trivial 工作可 solo；可重複機械流程走鐵律 15，需判斷且拿不準才派三方。」

**第一片 TDD**：Slice 0 參數推導 `deriveParams(ledgerTail, today) → {episode, slotType, weekStart, baseline}`，純函式零 I/O。

<!-- 宣告標記：本檔 append-only，check:append-only-prettier-stable 會要求它列進 .prettierignore。 -->
<!-- append-only -->
