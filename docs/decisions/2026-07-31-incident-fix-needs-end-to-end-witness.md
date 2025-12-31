# 2026-07-31（星期五）· 事故修法要有端到端 witness；證據型態要匹配 claim 型態

**狀態**：已決議（三方 · Claude 起草 → Qwen 打 → Codex 打 → Claude 整合）
**觸發**：四支 PR（#917 / #918 / #920 / #921）＋ 一次 CI 全面停擺
**原始討論**：`.tmp/retro-2026-07-31/consensus.md`（不進版控）

---

## 這一天發生什麼

| 事件             | review 輪數 | 收斂點                                                                             |
| ---------------- | ----------- | ---------------------------------------------------------------------------------- |
| #917 framework   | **21**      | 位置當求值順序的 proxy → 改 statement 序號模型 ＋ property-based differential test |
| #918 群創        | 4           | tracked artifact stale → freshness contract 綁 validator 讀的全部輸入              |
| #920 日月光      | 3           | 同型 ＋ 產出物含絕對路徑 ＋ gate 擴充的誤報／漏報                                  |
| #936 tmpdir 洩漏 | 4           | 六條窄 gate → subprocess 行為驗收 ＋ 孤兒回收層                                    |
| CI 停擺          | —           | 測試 `mkdtemp` 只在 happy path 清，七週累積 135,469 entry／12G，runner 磁碟 100%   |

---

## D1 · 證據型態必須匹配 claim 型態

**靜態 claim**（constant 有定義、export shape、禁用 pattern、清單字面）
→ source assertion 正當。

**動態 claim**（會不會跑、可不可達、會不會清、fail-closed 成不成立）
→ **必須有從被測程序外觀察的行為 witness**；source assertion 只能當補充定位。

### 實證

#936 有六條 gate 守著清理，Codex 一發 mutation 全部繞過：

```js
if (process.env.CI !== 'true') {
  _tempDirAfterAll(() => {
    removeFileTempRoot()
  })
}
```

source regex 看到一模一樣的字樣、手動測試自己呼叫 cleanup、default binding
測試也自己呼叫——**runtime 根本沒註冊 hook**，`CI=true` 下 6/6 全綠。

**mutation 也不是免死金牌**（Codex）：mutant、執行路徑與 oracle 沒有互相獨立時，
一樣會假紅或假綠。

---

## D2 · expected 永遠不從 actual 的來源取，而且要三角互證

從被測值反推 expected 的測試**不可能失敗**。

### 實證兩發

- location 斷言寫 `path.dirname(os.tmpdir())`（＝被測值），
  所以把 root 建到 `process.cwd()` 也全綠
- B 的 freshness witness 只釘 key 沒釘 path，把 `analysis_json_sha256`
  改綁到 `sources.md`，9/9 全綠

### 三角互證（Codex 的升級版）

單靠「從 consumer 現況 grep expected」不夠——**consumer 若錯誤地少讀一份，
oracle 會跟著縮**。三邊必須相等：

1. production 的單一 canonical `key → normalized path` registry
2. 測試端由 spec 決定的完整 mapping（含互異性、訊息點名）
3. 執行時 validator 的**實際 read trace**

每份輸入還要單獨 mutation，確認失敗原因就是該 key 的 freshness mismatch，
不是 incidental import error。

---

## D3 · 加 gate 前先寫出它擋哪個 failure mode

講不出那個 invariant，就是打地鼠。

**觸發條件不是「加了兩條窄 gate」**（Codex：兩條分別守不同 boundary 的窄 gate
完全合理）。該停的是：

- **同一 semantic class 連續兩次穿過修法**，或
- gate 說不出自己對應哪個事故 failure mode

屆時禁止再加第 N 個 shape-specific 斷言，先寫一個外部 postcondition，
再決定要 end-to-end、property-based、differential 還是 metamorphic test。

硬停點仍是**第 3 輪未收斂**（現行鐵律 9）。

### ↳ 2026-08-27 增補：重審的「模型」包含 threat model

[`2026-08-27-detection-gate-threat-model`](./2026-08-27-detection-gate-threat-model.md)
把上面這條往前推一步：同一 class 連續兩輪**換實作模型**仍被打穿時，
要重審的不只是實作模型，還包括**這支 gate 的 threat model 本身**
——「它到底在擋誰」。該檔的 D1 記了一個實例：停止追語法變形的正確理由
不是「這裡沒有攻擊者」（repo 有供應鏈攻擊面），而是「這幾支 repo checker
本來就不是放對手的地方」。它同時把繞法分成四類，並明訂
**停止追第 3 類不豁免任何第 1 類（正常可達）缺口**。

---

## D4 · 清理必須在它要清理的那個失敗模式裡也會跑到

**只在成功路徑跑的 `afterAll` 不是清理，是加了手續的洩漏。**（Qwen）

同一條規則今天現身兩次：

- CI 停擺根因：`mkdtemp` 只在 happy path 清
- #936 三輪過不了：唯一回收點是 worker-local `afterAll`，
  而 cancel／OOM 正是它不跑的時候

**回收權威必須在失敗域之外**（Codex）：`SIGKILL`／OOM 不跑 exit handler，
所以 `process.on('exit')` 也不夠。要靠下一次 run 的 pid／lease-aware reaper 接手。

#936 的落地形狀：開跑時掃系統 tmp，把 `vitest-<pid>-*` 裡 pid 已不存在的整棵刪掉。

---

## D5 · tracked 產出物不得依賴 ambient environment

範圍限定：**tracked、可分享、聲稱可重生**的 artifact（Codex 收窄；
local-only diagnostic 可以含路徑，但必須 untracked 且不得被下游當 canonical input）。

不得依賴：本機絕對路徑、username、hostname、locale、未固定 timezone、
wall-clock、不穩定排序。**有語義的 `as_of` 可以存在，但必須來自 frozen input，
不是生成當下的時鐘。**

**驗收是「換一個乾淨 root 重生後 byte-equivalent」，不是 regex 掃 `/Users/`。**

### 實證

`verify_report.json` 的 `dates_validator.targets` 存了九個
`/Users/<user>/app/test-g2c/...`——既是本機拓樸洩漏，也讓
「乾淨重生 == tracked 內容」這個前提直接失效。

---

## D6 · 手修不算關閉一個 class

「關閉」的定義是**存在一個讓它不會再犯的機制**（contract／gate），
不是「症狀被手動修好一次」。

實證：B 的 stale artifact 第一次手修，restack 又觸發第二次。

**推論（Codex M4）**：restack／rebase 是 tracked artifact 的**明文 invalidation
event**。基底或任一 declared input hash 改變 → 自動 regenerate ＋ freshness
validate ＋ `git diff --exit-code`。這條要掛在 restack/push runner，
不靠人記得「再生兩份」。

---

## D7 · 因果語句的強度不得高於證據

沒有 deterministic repro，只能寫 hypothesis，不能寫 root cause。

### 實證三發

- 說殘留三棵是「被砍的 worker」→ Codex deterministic repro 顯示是
  兩支**全檔 skipped** 的測試
- commit message 寫「不能共用 deps」→ 只證明了「漂移的 tree 會紅」
  （主樹 zod 4.4.3 vs lock 4.3.6）
- 說「內容都在四支 PR 裡」→ 實查 73 個 dirty blob 只有 42 個有相同副本

**寫錯抽象層級的 root-cause 會繁殖出寫錯層級的規則**：上面第二發讓我在 retro
草稿裡真的寫出「複用單一 worktree 切 branch」——把 deps 當可共用，正是 drift 溫床。

**commit message 也是 contract artifact**，review 要逐句檢查 observation／
inference／scope 有沒有混寫。

---

## D8 · 三種生命週期分開治理

「磁碟是一級約束」是真的（今天本機兩次 ENOSPC 到 Bash 開不了），
但不能綑成一條（Codex）：

1. **資源生命週期** — 每個 temp root 要寫 owner、failure domain、正常清理、
   orphan reaper。worker-local hook 只能是 fast path，不能是唯一回收點。
2. **工作區生命週期** — 只為同時活躍的 branch 留 worktree；merge／abandon 後
   先驗 `status`／ahead／untracked 再收。可共用 package-manager cache，
   **禁 symlink 共用 mutable `node_modules`**。
3. **驗證生命週期** — 修改迴圈跑 targeted test，candidate-ready 才跑 full suite。
   receipt 綁 tree／lockfile／test config／runtime 版本，任一改變即失效。

---

## D9 · mutation hygiene 進 runner

依鐵律 15（確定性重複流程進 runner），不再留成註解或記憶：

- 預設只 mutate fixture／拷貝
- 必須改 live target 時，helper 先保存原檔、SHA 與 pre-mutation diff，
  `finally`／`trap` 用**拷貝**回復，最後比對 SHA 與完整 diff
- **禁止對含未提交修改的 target 用 `git checkout`／`git restore`**

實證：今天用 `git checkout` 還原 mutation，把自己未 commit 的修改一起丟掉
——而 memory 裡早就記著這條規則。**記憶不是控制。**

---

## D10 · test-injected seam 不是 contract：三形 mutant 全殺，或刪掉 surface

（2026-09-11 增補，PR #1130 retro：同一個 `timeoutMs` option 讓同一 semantic class 連續五輪穿過已接受的修法——drop signal → hard-code 成 fixture 值 → 只偷換 explicit 值 → clamp 到最大 example → 只在 production path 丟掉回傳 signal；每輪 implementer 補一個更窄的點，reviewer 交一個更窄的 survivor。收斂點是「這個 option 沒有任何 production caller，從頭就是測試 seam」：刪 surface、run 只剩一個常數 bound，真 abort 改在內層 boundary 見證，最後補「factory 回傳的 signal 必須是 fetch 收到的同一 instance」。Retro 原文：`.tmp/hpi-2b/retro.md`。）

- **Trigger**：test-injected option／seam 沒有 production caller，或**已接受修法後**同一 semantic class **再被**一支非等價的 **drop**、**hard-code-to-fixture**、**swap-only-on-production-path** mutant 穿過時（鐵律 16 的第二次 escape 門檻；第一支 baseline mutant 不算），禁止再補單點 example，立即重審這個 surface 是否為 production contract。
- **Action**：有 production contract 就先寫 supported domain，並讓適用的三形 mutant 由 consumer 外 witness 全部 KILLED；沒有 production contract 就從 production-facing API 刪除 surface，只保留明名的 test-only DI boundary，並另釘 production default path（值流到 consumer 用 **identity**——sentinel 物件＋`toBe`——不用 call count、不用 shape）。
- **自測**：把值丟掉、寫死成現有 fixture，或只在 production path 偷換時，是否仍有任一形能讓 committed gate 綠？若有，這個 surface 的 production caller 與 contract 分別在哪裡？
- 對應 brief 模板的 **seam inventory** 八欄（`docs/templates/multi-llm-dispatch-brief-template.md`）：派工前就把每個 test-injected surface 標成 contract（附 owner／source）或 test-only DI；`contract + caller=0` 預設刪，delete 依鐵律 17 附 `cross_model_review` receipt。

---

## D11 · round 文字的量詞：「finding 已修」與「class 已 closure」不得共用一句

（2026-09-11，PR #1130 retro 溝通發現：R5／R11／R15 三次「全部已修」被對方讀成「整個 PR／class 已 closure」，形成假分歧；技術上雙方早已同意。）

- **Trigger**：任何 review round、PR body、brief 要寫「已修」「已 closure」「全部」這類收斂句時。
- **Action**：只准兩種寫法之一——「R<n> 列出的 finding 已修」（範圍＝那份清單）或「<semantic class> 已 closure」（範圍＝該 class，附外部 witness 與 mutation 收據）；同一句不得同時承載兩個量詞；「全部已修」禁用。
- **自測**：把這句的主詞換成「R<n> 清單」與「semantic class」各讀一次——兩種讀法都成立就是混用，拆成兩句。

---

## 21 輪：不正常，而且該改的不是「review 幾輪」

三方一致判定：**這是把 review 當成設計階段在用。**

「每輪都有真 finding」只能證明 reviewer 有效，不能證明流程有效。

Qwen 說「最後那個解第 1 輪就存在」，**Codex 不同意**——那是事後視角，
不能證明當時已可發現。三方採 Codex 的版本：

> **第二次相鄰形狀打穿補丁時，已足以判定 proxy 模型有問題；
> 到第 3 輪仍未簽字，就應依鐵律 9 停止補洞、回設計。**

錯的抽象產生**連通**的失敗空間（每個鄰居都壞），真正難的問題產生**稀疏、
意外**的失敗。「補丁 → 隔壁壞 → 再補 → 再隔壁壞」是錯抽象的招牌簽名。

**reviewer 同樣有責任**（Codex 自陳）：前幾輪持續一次交一個 counterexample，
沒有把「這個 proxy class 本身不成立」升成 blocker，等於配合把設計工作
切成 21 次 review。

### 落地：動手前的 design packet（五欄缺一不開工）

適用於 verifier／lifecycle／資源管理這類「要建模型」的工作，
是鐵律 11 semantic-class closure gate 的推廣：

| 欄                                    | 內容                                    |
| ------------------------------------- | --------------------------------------- |
| `INVARIANT`                           | 外部可觀察的不變式                      |
| `FAILURE/LIFECYCLE MATRIX`            | 正常退出／取消／kill／skip／重入 各一格 |
| `MODEL/PROXY ＋ 反例生成法`           | 用了什麼 proxy，怎麼生成相鄰形狀去打它  |
| `INDEPENDENT ORACLE`                  | expected 從哪裡來（不得從被測值）       |
| `PROPERTY/DIFFERENTIAL/MUTATION PLAN` | 怎麼驗整個輸入域，不是逐個形狀          |

---

## 工具路由錯配（已證實）

Codex 的 skill registry 把「retro」路由到 **weekly engineering retrospective**
（commit 統計、Ship of the Week）：

```text
codex.log:107  Weekly engineering retrospective. Analyzes commit history, work patterns,
codex.log:110  Use when asked to "weekly retro", "what did we ship", ...
codex.log:307  - Weekly retro → invoke retro
```

鐵律 10 要的是**事故／流程 retro**（根因 ＋ 流程優化 ＋ 當場落地 ≥1 gate/rule）。
派工 brief 要明講是哪一種。

---

## 一句話（三方各一條，並列不合併）

- **Codex**：任何事故修法都必須有一支在原事故失敗生命週期中、由該失敗域之外
  觀察結果、且 pre-fix RED／post-fix GREEN 的端到端 witness，沒有就不得簽字。
- **Qwen**：清理必須在它要清理的那個失敗模式裡也會跑到——只在成功路徑跑的
  `afterAll` 不是清理，是加了手續的洩漏。
- **Claude**：證據型態要匹配 claim 型態；expected 永遠不從 actual 的來源取。
