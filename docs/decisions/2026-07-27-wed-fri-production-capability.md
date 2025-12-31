# 週三／週五產製能力 spec（R39 三方定案）

- 日期：2026-07-27
- 參與：Codex（架構／impl-reality）· Qwen（hostile QA／鏈式詰問）· Claude（ground-truth keeper／仲裁）
- 過程：`.tmp/ep40-role-boundary/reviews.md` R39（Codex）→ R39b（Qwen 鏈式反駁），雙方明文簽字、零保留意見
- 格式：`to-spec` 模板（`~/.claude/plugins/cache/mattpocock/mattpocock-skills/.../to-spec/SKILL.md`）
- 詞彙：`codebase-design`（module／interface／seam／adapter／depth／leverage／locality）

---

## Problem Statement

奎叔的節目一週兩集，內容完全不同：**週三**是十檔追蹤股池的深度追蹤（15-22 分鐘），
**週五**是上週開獎＋下週趨勢。但兩邊的產製能力差一個量級。

實際發生的事：

- 週三集開工時，最方便的動作是 `cp -r ep39/ ep41/` 然後改——因為工具長在集目錄裡。
- 族群榜（週三主產物之一）的數字要**人工抄兩次**：掃描腳本（`.tmp/`）→ research.md → 卡片產生器的字面陣列。
- 週三集的第二段要講 15-22 分鐘的個股深度，但**逐檔籌碼、技術位置、事件日曆全靠人工查**。
- 追蹤池從 10 檔變 9 檔（3693 營邦結算退出），三支週三工具寫死 `!== 10`，**EP41 第一跑就 crash**。
- 集數靠人心算：Ledger 尾列停在 EP39、EP40 已發布沒補、`ep42/` 被建出來跳過 EP41。

## Solution

**不是「給週三也蓋一套週五那樣的東西」**，是把兩種集型的差異收斂成一份宣告，
並把「產」與「驗」拆成兩個互相制衡的 seam。

奎叔的體感差異：

- 開週三集時打一個指令就有可以改的完整草稿與卡面，不用翻上一集複製。
- 對帳單、族群榜、個股深度的數字都有來源可回溯，不是抄來的。
- 集號、集型、哪些工作准做，機器會擋，不用他提醒。
- 換股之後，過去每一集的驗證不會追溯性變紅。

---

## User Stories

1. 作為主持人，我想打一個指令就產出本集的完整草稿骨架與卡面，這樣開工時不必複製上一集再改。
2. 作為主持人，我想讓集號由 Ledger 尾列自動推得，這樣不會又發生「ep42 被建出來、EP41 被跳過」。
3. 作為主持人，我想讓集型（週三／週五）由 registry 決定而不是命令列參數，這樣不會兩份都填錯還互相證明。
4. 作為主持人，我想在週三集講十檔深度時，逐檔籌碼趨勢已經算好，這樣不用自己一檔一檔查外資連買天數。
5. 作為主持人，我想知道本週該把哪 2-3 檔講深，這樣不用憑印象挑。
6. 作為主持人，我想讓族群榜的 7 強 3 弱直接從掃描結果產出，這樣不用抄兩次也不會抄錯。
7. 作為主持人，我想在對帳單上看到本週結算退出的個股與它的最終報酬，這樣聽眾問「營邦呢」我答得出來。
8. 作為主持人，我想讓「週三不准開獎」由機器擋，這樣不會不小心把週五的工作搬進週三。
9. 作為主持人，我想在資料不齊時仍拿到可修的草稿而不是整集發不出來，但同時不能自動發布。
10. 作為聽眾，我想聽到的每個數字都能被回溯到官方來源，而不是主持人手抄。
11. 作為聽眾，我想知道追蹤池換股的理由與結算報酬，而不是名單默默變了。
12. 作為 reviewer，我想看到 gate 報告裡「跳過」與「通過」長得不一樣，這樣不會把 19 關裡 7 關沒跑當成全過。
13. 作為 reviewer，我想讓 verify 獨立重算而不是接受 producer 自報 PASS，這樣假綠沒地方藏。
14. 作為 reviewer，我想在族群榜被換掉整排時看到 FAIL，而不是只驗領軍族群就放行。
15. 作為維護者，我想讓工具只有一份實作，這樣修一次就處處修好，不用追四份分叉。
16. 作為維護者，我想讓過去的集數在換股後仍能通過驗證，因為它們當時是對的。
17. 作為維護者，我想讓「還沒接線的檢查」跟「檢查過沒問題」在型別上分得開，這樣不會有假的誠實訊號。
18. 作為維護者，我想在 registry 缺該集時直接 exit 2，而不是 fallback 到奇偶猜測。

---

## Implementation Decisions

### D1 — 兩個 slot-neutral seam（Codex 提，Qwen 附條件同意；推翻 Claude 的「一個 seam」）

`to-spec` 說 seam 越少越好、理想是一個。**Claude 據此主張只用既有的 `check-all.mjs`。兩位都反駁。**

Qwen 的裁決：「最少」＝**最小充分集合**，不是字面上一個。produce 與 verify 是**互相制衡的兩種權限**
（一個寫 canonical artifact，一個讀它並獨立重算）；壓成一個等於 producer 自判 PASS，
而那正是 `check-all.mjs` 現在的洞——它串子 gate，但子 gate 的 PASS 就是最終結論，沒有第二次獨立計算。

| seam        | 入口                                     | 副作用                                                                                                                           | 輸出                                                                       |
| ----------- | ---------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------- |
| **produce** | `episode-produce --episode EP41`         | 只可寫該集目錄與 content-addressed raw store；每 phase 先 draft、驗證後 promote；**不得寫 release PASS、不得代人產核准 receipt** | manifest、structured artifacts、draft、card、`production-run-receipt.json` |
| **verify**  | `ep-deliverables.check-all EP41`（重構） | **零**。連 waiver 與簽核都只能讀                                                                                                 | machine-readable check ledger                                              |

兩端共讀一個 deep module（`tools/lib/episode-contract.mjs`）；library 不是第三個操作者入口。

**Qwen 加的約束（Codex 沒講）**：produce seam **不能只是串 18 支腳本的 orchestrator**。
它必須有自己的 phase state machine（collect → promote → compose → render），
每個 phase 的輸入輸出由契約定義，不由呼叫順序隱式定義。
否則「兩個 seam」只是把一個大腳本拆成兩個大腳本，權限分離是假的。

**`--slot` 從決策降為 assertion。** 現況 `check-all.mjs:15` 缺參數默認 `fri`，
而 checker 只驗 `manifest.slot === CLI.slot`——**兩份一起填錯會互相證明**。

**Exit code 契約**：`READY` = 0／`BLOCKED` = 1／CLI-config error = 2／`REVIEW_REQUIRED` = 3。

### D2 — 集型差異只放一份宣告

現在同一份 slot truth 存在**四個地方**且已經漂：
`ep-planning-checklist.md` 人讀表、`check-all.mjs` 的 `FRI_ONLY` 與 `if (slot === 'wed')`、
兩份 `ep-deliverables.<slot>.template.json`、`check-ep-deliverables.mjs` 自己的 wed/fri 分支。

- **`tools/episode-types.json`**（靜態型別政策）：`segment_roles`、`allowed_work_kinds`、
  `prohibited_work_kinds`、`required_artifact_roles`、`prohibited_artifact_roles`、`required_check_ids`。
  `required_check_ids` 必填 **stable id**，不得以 label 當 key。
- **`episode-registry.json`**（動態集數身分）：`air_date`、`weekday`、`slot_type`、
  `previous_published_episode`、`status`、`exception`。

registry **不是第五份 truth**——它是唯一把「EP41 是 wed」機器化的地方，差異仍只由 `episode-types.json` 定義。
條件（Qwen）：**所有 consumer 透過同一 loader 讀，且 loader fail-closed**——
registry 缺該集就 BLOCK，不得 fallback 到目錄名或奇偶猜測。

兩份 template 移除，由 produce seam 依 type 產 manifest；checklist §1 改成 generated projection（帶 source hash）。

### D3 — 「週三不准開獎」的五道機械牙齒

現況：這條規則**零機械 gate**。

1. **Plan/manifest gate**：每個 `work_items[]` 必有 `kind`；wed 只允許 `midweek_update`，
   出現 `formal_reveal` 立即 BLOCK。
2. **Artifact-role gate**（反向禁止）：wed 目錄出現 `scoring_population`、formal reveal 報酬表／開獎卡、
   verdict set、error-ledger append receipt，**即使沒列進 manifest 也 BLOCK**。
   現況 `check-ep-deliverables.mjs:462-526` 只在 fri 分支驗 carousel 存在，wed 不擋 reveal artifact 出現。
3. **Public-call binding gate**：發卡當下 `published-calls.json.reveal_episode` **不得為 null**，
   且 registry 對應集必是 fri。
   **現況 EP40 正是 `reveal_episode: null`（7 筆公開 call）——這是 EP41 可被誤用的洞。**
4. **Ledger sink gate**：error-ledger append 工具先讀 registry，current episode 非 fri 就拒寫。
5. **Draft 語意 lint**：**最弱的一道**（Qwen 判定），改個措辭就能繞過關鍵詞比對。
   主牙齒是 1-4 的結構化 gate，語意 lint 只防漏網。

**Qwen 指出漏的一道**：produce seam 入口的 registry-miss 必須 fail-closed（見 D2）。

**母體澄清**：`ep40/frozen-calls.json` 是 **2 筆**（`reveal_episode: EP42`）；
`ep40/published-calls.json` 是 **7 筆**（`reveal_episode: null`）。
公開問責母體綁 `published-calls`，不是 frozen-calls。

### D4 — 三態 disposition（承接 R37c）

```
READY            → artifact: GENERATE  · publish: AUTO_ALLOWED
REVIEW_REQUIRED  → artifact: GENERATE  · publish: MANUAL_SIGNOFF_REQUIRED
BLOCKED          → artifact: WITHHOLD  · publish: DENIED
```

- source malformed／hash drift／active-set 不明 → `BLOCKED`
- 已接線但 observation 缺／舊 → `REVIEW_REQUIRED`
- 尚未接線 → 只有 registry 內有**具名、到期、可稽核**的 rollout waiver
  （`waiver_id`／`owner`／`expires_on`／`mode:'observe'`）時才是 `REVIEW_REQUIRED`；過期升 BLOCK

**任何 phase BLOCK → 整體 REVIEW_REQUIRED，但已產出的 draft skeleton 仍可人工修。**
不能因為 sector-board 缺 market-pack 錨就連 draft 都不產（否則週三整集發不出來）。

### D5 — 週三 15-22 分鐘深度追蹤的資料缺口（Qwen 提，Codex 完全沒碰）

**這是「優化寫稿能力」的正中心。** scorecard 只解決「對帳單」，沒解決「深度追蹤」：

| 缺什麼             | 現況                                 | 口播需要                                             |
| ------------------ | ------------------------------------ | ---------------------------------------------------- |
| 逐檔籌碼趨勢       | 只有全市場掃描，無池內逐檔摘要       | 「外資連 5 買 +154,948 張」                          |
| 逐檔技術位置       | `check-ma20-coverage` 只驗掃描回看窗 | MA20/60 距離、月線上下、近 N 日高低                  |
| 逐檔事件日曆       | 週五第一段有行事曆，週三池內個股沒有 | 法說、除權息、營收公告                               |
| 跨股比較矩陣       | 零機械化                             | 「誰只是題材、誰有籌碼與價格、誰要等回檔、誰該下車」 |
| deep-dive 選擇邏輯 | 人工判斷                             | 15-22 分鐘挑 2-3 檔講深，該挑誰                      |

**produce seam 若不含池內個股研究包，「優化寫稿能力」就是空話。**

### D6 — exited stock 的呈現（Qwen 提）

3693 營邦上週還在榜上。若對帳單只顯示 9 檔 active，聽眾會問「營邦呢」。
scorecard payload 需 `exited_this_week[]` 區塊，保留 final return（-18.30%），**不混回 active N**。
R36 已定「outgoing 在 effective date 凍 final return」但**沒有 consumer 落地**。

### D7 — 對釘住的快照驗，不對 live 驗（本輪實作時發現）

`verify-weekly-scorecard.mjs` 原本讀 live `tracking-universe.md`，
代表**任何一次換股都會追溯性讓過去每一集的驗證變紅**（實測 3693 退出後：`10/10/9`）。
資料本身已釘 `universe.version` / `count`，只是沒人用。
已改為對釘住的快照驗，live 漂移時印資訊但不當失敗。

---

## Testing Decisions

**好測試的定義**：只測外部行為（跨 seam 的可觀察輸出），不測 implementation。
斷言**寫出去的值**，不斷言「有呼叫」。每個 positive witness 要有 negative twin。

- **不寫死 roster 大小**。斷言三方一致（JSON／CSV／釘住的 count），不斷言等於某個字面數字。
  本輪已實作：8 處寫死的 `10` 改成推導（1 處欄位數保留），
  mutation test（cron 迴圈少跑一圈）證明有牙：`expected 8 to be 9` ×4。
- **族群榜 display set 要有 negative twin**。本輪已實作順序／重疊／幽靈列三種偵測，
  三種 mutation 各自報出具名錯誤，還原後 PASS。
- **封死 vacuous green**：先驗集合大小與 code exact equality，再驗值。
  禁止 `all([])`、禁止 touch 時間戳、禁止「有一筆就算過」。
- **prior art**：`tests/scripts/podcast-cron.test.mjs`（推導式計數）、
  `tools/check-sector-board.mjs`（宣告 vs 重算 parity）、
  `tools/run-negative-fixtures.mjs`（反向 fixture）。
- **fixture 不用 production roster copy**。用最小但非空的 orthogonality fixture
  （一檔 Radar `<40`、一檔 主攻 `<40`），證明 trigger 與 status 正交。

---

## Out of Scope

- tracking-universe deep module 的實作（R37／R37b／R37c 已另立，見
  `docs/decisions/2026-07-27-podcast-asset-architecture.md` 實作順序第 1 步）
- 研究產物的儲存架構（R36 決策 A）
- 換股的核准簽章機制（R36 決策 D；本 spec 只消費它的結果）
- 18 支 episode-local `.mjs` 的刪除與否——**待用戶裁定**，本 spec 只定「收斂進 `tools/`」

---

## Further Notes

### 本輪已完成（不在待辦）

- 三支週三工具的寫死 `10` 全修（EP41 本來第一跑就 crash，實測 throw）
- `verify-weekly-scorecard.mjs` 改對釘住的快照驗
- `LOOP-PROMPT.md` 的「一集兩型」矛盾已修（原本要求同一集同時過 fri 與 wed gate）
- `ep42/` → `ep41/`，內容 `episode` 欄同步（集號由 Ledger 尾列 EP40+1 推得）
- `ep-planning-checklist.md` §3 Ledger 補上漏掉的 EP40 那行
- `check-sector-board.mjs` 補驗 `strong_row_ids`／`weak_row_ids`（順序＋重疊＋幽靈列）

### 已知仍缺牙齒

`ep-planning-checklist.md:18` 自己寫「後續 teeth：結構化 episode registry＋`tools/ep-number-check.mjs`
（fail-closed、fixtures 含八案）」——**那支至今不存在**。本輪實際後果就是 EP40 漏補 Ledger、
`ep42/` 跳號。這是 D2 的直接動機。

### 三方對「週三為何落後」的最終診斷（Qwen）

> 更根本的差異不是「程式碼放在哪」，而是**資料治理鏈的閉合程度**。
> 週五有閉合鏈：public call → freeze → contract exact equality → reveal → scoring → error ledger，
> 每個環節有機器 gate。週三沒有等價鏈，而且深度追蹤段完全沒有資料鏈。
> 週五的工具全在 `tools/`，是因為週五有「公開承諾→開獎問責」的剛性需求逼出來的；
> 週三沒有這種剛性需求，所以資料層停留在人工查、人工抄、人工選。
> **seam 重構解決的是「怎麼跑」，不解決「跑什麼」。**

### 簽字

- **Codex**：D1 兩個 slot-neutral seam／D2 兩份 declaration＋fail-closed loader／
  D3 五道牙齒／D4 三態 disposition。保留意見：無
- **Qwen**：全數同意，並加：produce 必須有 phase state machine（不能只是 orchestrator）、
  registry-miss 必 fail-closed、draft lint 是最弱一道、族群榜第七個 blocker（強弱可重疊）、
  D5 週三五項資料缺口、D6 exited stock 呈現。保留意見：無
