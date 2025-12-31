# 多 LLM 派工 brief 範本（Deep Consensus Protocol）

> **用法**：開任何 3-LLM 設計 / 架構 / 把關-merge review 輪，**從這檔複製**到 `.tmp/<topic>/brief-*.md`，把 `<...>` 填掉。protocol 是結構性內建的——照填就不會漏。
> 準則全文：`docs/decisions/2026-06-13-deep-multi-llm-consensus-protocol.md`。trivial 機械改（rename / 一行修 / typo）可跳過整套，單審或不審即可。

---

## ⛔ 派工前自檢（Claude 先過，再送出）

- [ ] **這是平行還是 sequential？** 設計輪**必 sequential**：先派 A，等 A 落地，再派 B 並要 B 逐條詰問 A。**不准同時並派兩個 agent 各自獨白**（最終 sign-off 在 frozen plan 上才可並派）。
- [ ] **STATE packet 填了嗎？**（agent read-only 不能 git log，沒給 = 它會重提已 merge 的工作）
- [ ] **指名要 B 詰問 A 的哪幾點**了嗎？（不能只說「review 一下」）
- [ ] **要求明文 sign-off** 了嗎？
- [ ] **claim 有「任何／全段／直到結束／每一」這類量詞嗎？** 有就填下方 CLAIM→WITNESS matrix；一句自然語言的覆蓋宣稱不算（#1157：「六種配對＝完整輸入域」漏了時間軸，「插在任何一行都看得到」漏了 EXIT action 尾端）。
- [ ] **claim 是「另一程序處於 S 時發生 X」嗎？** 先寫清楚 X 發生時 S 必須成立（檔案、PID、旗標或 ack 只證明哪個時刻？）。先試讓持有 S 的程序自己做 X，並證明在 X 前 S 未失效；審查方提的同步修法同樣適用。若仍靠跨程序觀測、等待或 ack，R1 前先做三個隔離反例：① S 已結束或證據過期後才動作；② 成功觀測 S 後、X 前暫停並令 S 改變；③ 等待／ack 方消失。逐項寫預期及實際的 fail-closed／有界清理結果；任一不符，先修設計，不展開正常紅綠矩陣。（#1165：永久 marker、無界 latch、`kill -0` 後送出。）
- [ ] **設計會送訊號、殺程序、刪檔或加 watchdog／cleanup 嗎？** 在 STATE packet 填「失敗範圍」欄，review 先沿正常路徑與每個失敗分支各走一次，再談實作細節（#1156：R1 只寫「watchdog 60 秒後 kill 整棵樹」，R6–R13 逐輪補授權與失敗分支）。
- [ ] **decision／PR 宣稱了營運行為嗎？**（timer 幾點跑、預設參數算出哪天、訊號送給誰、CLI canary 旗標、告警／marker 等 side effect 的 oracle）簽字前逐條列「宣稱 → 真入口／固定輸入 → 程序外可觀察結果 → 反例」，把宣稱丟進真的程式碼或真的時鐘跑一次；不能執行的 live 部分只能簽 charter，不能簽已驗。簽字行寫 artifact／head、方法、已觀察的 consumer、未涵蓋的 live 狀態，不讓一個分數同時代表 code 與 live 兩種裁決（PR-HPI-3e retro：v28 經 31 輪文件審查簽字，實作才發現預設日期錯一天、`KillMode=control-group` 的訊號 race、charter 的 dry-run oracle 與程式矛盾）。
- [ ] **引用 repo 外、`.tmp/` 或 scratchpad 的封存證據了嗎？** 寫絕對路徑與對應 head SHA，附 `test -f <絕對路徑>` 的實跑結果；不同輪的證據根目錄分開寫（#1158 R19／R20：`c6/NOTE-invalid-mutant.txt`）。
- [ ] **範本這一版比主題開工時多了欄位，或改了既有欄位的填寫規則嗎？** 進行中的主題在下一輪 brief 補填新欄位／依新規則重填，不以「開工時還沒有」跳過（#1158：CLAIM→WITNESS matrix 在 R8 前後落地，後續未補填）。
- [ ] **brief 寫了磁碟紀律嗎？** 最多開一份 repo 副本；mutant 逐個套用、逐個還原；收工自己刪副本並貼前後 `df -h`。派之前先跑 `npm run sandbox:gc`（#1078：一輪 review 開 8 份 678MB 副本不刪，磁碟鎖死，R54 整份審查結果遺失）。
- [ ] 派完要 **驗 append 有沒有進檔**（Qwen 曾只寫 stdout）。

---

## Brief 本體（複製以下）

```
# Brief · <Agent> R<N> — <主題>（read-only · 不改 code · 不 commit · 不跑 git）

流程：Deep Consensus Protocol（docs/decisions/2026-06-13-*.md）。你這輪要<交叉詰問 R<前一輪> / 最終 sign-off>，不是各自獨白。

## STATE packet（ground truth · 你 read-only 不能 git log，以此為準）
- branch `<branch>` · HEAD `<sha>`（<一句描述>，ahead of main `<main-sha>`）。
- **已 merge = 已完成不要當待辦**：<列已 merge 的 PR + 一句>。
- **已實作（grep 驗）**：<檔:行 + 一句，避免重提>。
- **consumer／可達性清單**（#1105 retro；packet 宣稱「所有 consumer」「已關 class」「目前不可達」時必填，沒有就寫「無此宣稱」）：每個 producer→sink 一列——source file:line、實際呼叫／讀寫鏈、可達性證據（走 API 的路徑，不只看有沒有 UI 按鈕）、明確未涵蓋者。搜尋代理（Explore 等）給的清單一律標「候選」，進 packet 前自己抽查至少一個會改使用者輸出的 consumer（#1105 R1：「一律用 `timestamp`」其實有一支按 `date` 排序）。
- **seam inventory**（D10 · `docs/decisions/2026-07-31-incident-fix-needs-end-to-end-witness.md`；本 PR 每個 test-injected option／DI surface 一列，沒有就寫「無」）：

  | surface | kind (contract / test-only DI) | contract owner / source | production callers（command＋roots＋raw output） | production default path | supported domain | outside-consumer witness | disposition |
  | --- | --- | --- | --- | --- | --- | --- | --- |
  | `<fn>(…, { <option> })` | contract / test-only DI | `<decision §／CLI flag／config key，或「無」>` | `rg -n '<option>' api scripts src` → `<raw output 或 0 matches>` | `<常數／預設值與其 witness>` | `<domain 或「無 contract」>` | `<identity witness 檔:行>` | keep / delete（delete 附 `cross_model_review` receipt） |

  規則：`kind=contract` 必填 owner／source（沒有 owner 的 contract 是憑空造的 → 視為 test-only DI）；`production callers` 必貼 discovery command、掃描 roots 與 raw output（手填 `0` 不算——分不出「全域查無」與「查錯 scope」）；`contract + callers=0` 預設 **delete**，delete 是破壞性裁決，依鐵律 17 附 `cross_model_review` receipt；`test-only DI` 可留但不得從 run／CLI／config 對外暴露，且 production default path 必有 identity witness（sentinel＋`toBe`）；ledger 對每個保留的 surface 放**適用的** drop／hard-code-to-fixture／swap-only-on-production-path 三形 mutant，不適用者寫 N/A 與理由。

- **CLAIM→WITNESS matrix**（#1157 retro；claim 含上述量詞時必填，沒有就寫「無量詞」）：

  | 量詞 claim | 第一事件 | 第二事件 | 生命週期 phase | oracle（程序外／程序內） | observer 可否被受測程式改動 | observer 如何辨認自己（名稱／語法／身分） | payload 能否含分隔字元 | 見證型態（動態見證／僅程序內推論／明文不宣稱） |
  | --- | --- | --- | --- | --- | --- | --- | --- | --- |
  | `<「receipt 記第一個訊號，直到結束」>` | `<TERM／HUP／INT>` | `<另兩種>` | `<進入／寬限期初中末／exit／EXIT trap>` | `<ps 存活／trace>` | `<可：trap -、set +T>` | `<身分：BASH_SOURCE>` | `<可：引號內 tab>` | `<動態見證>` |

  規則：每個量詞展開成格子（「全部配對」要同時展開順序軸與到達時間軸），逐格標見證型態。review brief／PR 的 claim 若宣稱任一來源（writer）、欄位、byte 或位置，簽設計前把資料形狀展成來源 × 欄位 × byte（單獨／混合）× 位置（首／中／尾）× 端點關係（相同／不同）的格；資料形狀可另列表，不能用事件時序欄的一句話代替。每個仍宣稱涵蓋的格，列實際 CLI input 與 expected、receipt 的程序外 oracle、對應會變紅的有害 mutant，以及有限取樣邊界；無見證的格明文縮小 claim，空格不得簽全稱。#1158 R8–R18 的存活 mutant 顯示這五軸有漏格；矩陣只能暴露已列軸的缺口，不能保證殺掉所有依樣本值觸發的 mutant。observer 以名稱或語法辨認自己＝預設有洞，要附「被測物的正常寫法剛好同名／同形」的反例；payload 能含分隔字元就要有 delimiter-in-payload 的應綠對照。每張表至少一個**有害 mutant 應紅**、一個**無害寫法應綠**，BASE 先綠才展開批量校準。交 R1 前由實作者填，另一模型按格子找缺列。
  必殺 fixture 與等價判斷（#1105 retro）：宣稱某 fixture 殺某 mutant 時，表上逐 fixture 列**每一條** guard 的真值、BASE 與 mutant 各自的可觀察輸出，只翻被突變的那一條、其餘全真；其他 guard 也擋住時，突變前後都被拒收，mutant 會**看起來存活**（假存活／假等價），不能證明該條 guard 有牙（#1105 R21–R25）。實作 receipt 逐支對應正常入口看到的失敗訊號。判「等價」之前，先用能改變兩次取時或呼叫順序的 hostile seam 擾動（例如在同步工作中推時鐘跨午夜），仍無可觀察差異才列等價（#1105 R28：固定時鐘讓兩支可殺 mutant 看起來等價）。

- **失敗範圍**（#1156 retro；設計含 kill／刪除／watchdog／cleanup 時必填，沒有就寫「無破壞性動作」）：觸發條件、會碰到的 PID／process group／檔案、最壞外溢（含共用主機上的非受測程序——CI runner 就是 jcv-dev）、等待上限、驗證失敗時的動作、程序外的成功後驗。這一欄不是風險封頂，內容真不真由另一方依程式與執行環境審。退回範例：「watchdog 60 秒後 kill 整棵樹，最壞多一個紅 CI」——沒說負 PGID 可能指到誰、重驗失敗怎麼收、誰從程序外確認 launcher／孫程序已死；以 `kill` 回 0 宣稱清理完成也退回。

## 讀（原文 + grep 驗）
1. `.tmp/<topic>/discussion.md` **Round <前一輪>（<另一 agent> 全文 · 你詰問對象）** + Round <候選共識>。
2. <相關 source 檔:行>。

## 你要做（protocol R2/R5）
1. **逐條同意/反駁 <另一 agent> R<前一輪> 的論點**（file:line + 具體 breakage 情境：什麼 input → 什麼壞）。特別針對：<指名要詰問的點 1/2/3>。
2. <對開放決策 D1/D2/... 表態 + 證據>。
3. **你覺得對方/我漏的**（2-3 個，給 breakage 情境）。

## sign-off（protocol R4）
明文貼：「我同意 Round <N> 計畫含決策 X/Y/Z，保留：無 / [具體 blocker + file:line + breakage]」。有 blocker 列具體的（會進對決輪）；同意就明文簽，不要為反對而反對。

## 交付（protocol R6）
- read-only：不改 code、不 commit、不跑 git（Qwen 尤其不跑 git，有 checkout 還原工作樹副作用前科）。
- **必 `cat >>` append `## Round <N> · <Agent>` 進 `.tmp/<topic>/discussion.md`**（不開新檔、不動前 round）。**append 完確認檔案有你的 Round。**
- 每條 file:line。沒 grep 過不要評。
```

---

## 收斂收尾（Claude）

- 分歧未解 → 派**對決輪**（D：A 主張 P 證據 / B 主張 Q 證據，各自 defend or concede + 提出能定案的測試），或 tradeoff 明確後**書面理由仲裁**（不准 Claude 默默選）。
- **每個 agent 明文 sign-off「保留：無」才 lock**。有 agent 沒簽 = 沒共識 = 繼續，不准派 build。
- 請對方簽「全貌」摘要前，逐項對回先前**已同意**的清單；漏掉的項目不能靠對方找回來（#1105 R15 漏了已同意的 static 接線與 D4 條件，多耗一輪）。
- lock 前跑 **depth test**：(a) 有人重提已 merge 工作 (b) 兩 agent 互不引用 (c) 共識是 Claude 拼非明文簽 (d) blocker 無 breakage 情境 (e) 分歧被無理由關掉 → 任一中 = 太淺，iterate。

有機械禁讀要求時，在實際 raw brief 加完整行 `<!-- JCV_DENY_READ_REQUIRED:v1 -->`，並依 `.claude/skills/dispatch-agents/SKILL.md` 帶有效 manifest；範本中的 code 不代表啟用保護。
