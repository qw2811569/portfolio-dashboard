# 破壞性裁決要跨模型複審；驗證者的環境也要有 manifest

日期：2026-08-08
狀態：定案（三方 retro · Claude / Codex / Qwen 各自具名交鋒後收斂，Round 4 簽字）
來源：`~/dispatch-work/retro/shared.md`（append-only 四輪原文；前三輪 sha256 `d03f92f8a87184c8acf0b2d4…` 於寫入 Round 4 前後相同）

## 1. 觸發

2026-08-07~08 一個段落：產品 repo root 累積的 91 個 untracked 檔全數歸位（搬 68 進
`jcv-self-media`、搶救進版控 11、刪除 12），主 repo merge 11 支 PR、self-media 8 支，
派工 13 包。

依鐵律 10 開三方 retro。Claude 先自陳六個錯誤（Round 1），Codex 逐條交鋒並開三道 gate
（Round 2），Qwen 以第三方身分攻擊前兩者的共識（Round 3）。

**Round 3 打死了 Round 2 的兩道 gate，並找出兩輪都沒看到的三件事。** 本檔記的是收斂後
真正成立的部分，以及**被實測否決、不要再提**的部分。

## 2. 只有兩條進 CLAUDE.md（依升級 ratchet）

ratchet 要求：同一可反證 invariant 在 **≥2 個獨立執行機會**失守，且能寫成一行
trigger + action + pointer。以下兩條各自舉得出兩次。

### 鐵律 17 — 破壞性裁決必須跨模型複審

**兩次失守**：

1. **P9 誤判**（未跨模型）。清理計畫判「三份 `.agents/skills/*/SKILL.md` 是
   `.claude/skills` 的非權威副本，直接丟」。實查三份 SHA 全不同：兩份是 Codex 面向的
   adapter（指向 `AGENTS.md`、寫「反駁 Codex」），一份真的過期。**刪掉等於直接拿掉
   Codex 對這三支 skill 的存取。**
2. **矽晶圓 12 檔刪除**（未跨模型）。這是本段落**唯一真正執行的破壞性動作**，依 P11b
   的裁決執行，而 P11 → P11b 是**同模型自修**，不算複審。

**對照組**：13 包裡唯一有跨模型審查的是 P1–P3（Qwen 敵意複審），那一輪挖出 **3 個真缺陷**
（P1 只試裸 `gh` 就放棄開 PR、receipt 漏列 8 檔內容分歧、changed files 46 實為 44）。

**最高風險的動作拿到最少樣化的審查。** Round 1 自陳「對破壞性查得緊」，紀錄相反。

> **鐵律 17**：破壞性裁決（含 delete disposition，與任何**作為刪除依據**的
> `SUPERSEDED`／`COVERED` 判定）→ merge 或刪除前必經**非執行模型**複審；同模型修正輪
> （Xb）不算複審。receipt 缺 `cross_model_review` 欄＝fail closed。

### 鐵律 18 — 驗證者的環境要有 manifest

**兩次失守**：

1. `.tmp/model-builder-wafer/venv` **已消失**，矽晶圓舊模型永久不可重跑。
2. `.tmp/research-venv` 至今無版本 manifest，而它是 ASE 線唯一能完整執行重型 gate 的環境
   （Python 3.9.6；clean system Python 缺 `openpyxl`、`formulas`）。

**一般化形狀（Round 3 的貢獻）**：**所有 gate 都讀 repo 狀態，沒有 gate 讀驗證者的環境。**
venv 住在 `.gitignore:27` 的 `.tmp/` 之內，任何 diff／receipt／hash gate **結構性看不到**。
實測：root 的 `git status --porcelain=v1 -uall` 輸出為空（sha `e3b0c442…`）而
`.tmp/research-venv` 就在那裡。

> **鐵律 18**：驗證在 repo 外環境執行（venv／node_modules／容器）→ 交付必附該環境的
> freeze manifest（`pip freeze` / `npm ls --all`），缺檔視同未交付。

## 3. 被實測否決 —— 不要再提這三個

寫下來是因為它們**讀起來都很對**，下一個人很可能重新提出。

### 3.1 Root baseline lock（否決）

Round 2 提案：agent 以 root 的 status/hash 當跨步驟驗收基準時，coordinator 取得
exclusive mutation lease，期間所有人禁止 write/delete/pull-ff/checkout/stash/rebase。

**Round 4 原本要採納它。Round 3 去量了才發現代價**：

- 所有 worktree 的 `git rev-parse --git-common-dir` **都指向主 repo `.git`** → 那是
  **repo 級一把鎖**，不是 root 一把鎖。
- **寬解**（任何 worktree mutation 都禁）會序列化掉並行。實測 wave 1 四包並行
  wall clock ≈ **52 分鐘**，序列化 duration 和 ≈ **118 分鐘**。
- **窄解**（只禁主 root）**不防**本段落真正發生的那次事故（跨 worktree 同分支 rebase）。
- **stale lock 無終止條件**：coordinator 自己是 ephemeral session、macOS PID 可重用讓
  `kill -0` 假陽性、owner receipt 又在被鎖的目錄裡。本段落 QA `exit=3` ×2 與 P11 第一輪
  中止正是這情境 —— 那時 root 會凍結到人來。

**真正發生的那次事故**（同分支被兩個 worktree 佔用，一邊 rebase 讓另一邊被靜默 reset、
`.tmp/` 整包被帶走）**已由 `scripts/merge-queue.mjs` 的 pre-merge 擋門處理**（#970）：
git 本來就禁止同分支多 worktree，會踩到代表有人繞過了它，所以擋在 queue 入口即可，
不需要一把全域鎖。

### 3.2 「完整性宣稱關鍵字 gate」（否決）

Round 2 判準 2：claim 含 `all/zero/exact/byte-identical/superseded` 這類完整性、否定性或
語意涵蓋宣稱時必須獨立複驗。

**Round 3 實數 12 份非 QA 交付，含這類宣稱的是 12/12** —— 判準與全集同外延，
Round 2 自己開頭那句「不需要每個宣稱都重做」變成死文，成本問題只是被換句話說。

實作面更糟：關鍵字表在同一份文件裡就自相矛盾（判準列表有 `byte-identical`、gate 列表沒有），
且實測對 P4（byte-for-byte）、G2（`REFS=0`／`diff 0`／「完全未碰」）、P8（中文「零引用／全部」）
**三份漏抓**。

**完整性宣稱的語言是開放集合，關鍵字 gate 承載不了。** 唯一可綁的觸發條件是
**「下一步動作會不會縮小回復空間」**（delete 唯一來源／merge／關閉 superseded PR／
移除 worktree），綁動作不綁措辭 —— 那正是鐵律 17 的形狀。

### 3.3 「P9 不該外包，coordinator 自己做更準」（否決）

Round 2 主張把短、強本機脈絡的裁決外包多一層翻譯，導致誤判。

**Round 3 找出誤判在 Codex 自己親筆的計畫裡、先於派工**
（`codex-r2-final.md:162` 寫「owner：我自己做」、:165 就是錯判原文）。
所以「自己做就不會錯」**零證據**，是倖存者偏差 —— P9 被知道錯只因為被抓到；
同段落 coordinator 的 inline 判定（P5/P10、四支 superseded 註記）沒有獨立檢查，
沒抓到的永遠不進紀錄。

**真正的教訓在 `codex-r2-final.md:168`**：它開的 oracle 是 reference grep，而
**列舉式 discovery 消費者對 grep 結構性失明**（Codex 掃 `.agents/skills`、Claude 掃
`.claude/skills`，兩邊都不留 reference）。誰做都會漏。

→ **刪除前的 oracle 必須含 discovery smoke，與執行者是誰無關。**
（`scripts/pre-delete-check.sh`，見 §5 未完成項）

## 4. 記在這裡但不升格的

以下都成立，但**鐵律 16 已經涵蓋**（證據型態要匹配 claim 型態），今天不是缺規則、
是沒套用既有規則。列出來當 16 的實例集：

| 實例                                                 | 低階根因                                                     |
| ---------------------------------------------------- | ------------------------------------------------------------ |
| prettier 之後仍引用 prettier 之前的 hash             | 觀測**時間**錯                                               |
| `ps` 預設截斷 command，grep 不到就宣布「沒 respawn」 | 觀測**投影**有損（要 `ps -eww`）                             |
| scope gate 用 `--base main` 而本機 `main` stale      | 比較**基準身分**錯（要 `origin/main`）                       |
| `cmd \| head` 之後讀 `$?`                            | 量到**錯的退出通道**                                         |
| 用 basename 配對兩包 corpus                          | **join key** 錯，對象身分不唯一                              |
| 裸 `gh` exit 127 就判 CLI 不可用                     | **capability discovery** 不完整（有 `/opt/homebrew/bin/gh`） |

「多看一個訊號」救不了 stale base，也救不了錯 join key —— 修法必須分別釘住時間、identity、
完整 command line、pipeline status 與 capability discovery。

## 5. 未完成（誠實邊界，不要當成已解決）

1. **監督通道自己是單點，而且失敗無告警。** Round 3 的 B2：QA 防線兩次靜默失敗，
   最終交付是 **recovered 不是 delivered**。第一次的成因是 supervisor 把 log 寫進了
   **正被 reset 的那個 worktree**（`dispatch-supervise.sh: line 181: …/run.log:
No such file or directory`）—— 事故的連鎖損害**包含監督通道本身**。
   目前只做到「暫存產物移出 worktree」，**沒有做到 supervisor 失敗告警**。
2. ~~**`scripts/pre-delete-check.sh` 未實作**（§3.3 的結論）。~~
   **2026-08-20 已實作為 `scripts/pre-delete-check.mjs`**（`.mjs` 而非 `.sh`：本 repo 每一支
   gate 都是 `scripts/check-*.mjs` + `tests/scripts/*.test.mjs`）。掛 `npm run check:pre-delete`
   與 CI `verify-local` job 的無 `if:` step。兩道門：跨模型複審（比 provider 不比 agent 名）
   ＋ discovery smoke。receipt 走版控目錄 `.receipts/pre-delete/`，因為 CI 無法在執行當下
   接受一份臨時 receipt——第一版沒有這條路，任何 surface 刪除都是無解的紅。
   Qwen 獨立複審（鐵律 11：實作者不得自證）＋ 一輪對抗性審查合計挖出 18 個 confirmed 缺陷，
   其中 rename detection 讓「skill 被搬離 glob surface」（P9 的精確形狀）完全不進 D 清單，
   已由 `--no-renames` 修正並留下端到端 witness。
   **仍不涵蓋**：evidence 字串的真偽（開放集合，人審）、清空／改 stub 不算刪除、
   非 surface 的一般檔案刪除（CI 模式刻意不吵）。
3. **可回復性住在無 lifecycle 的孤本**：`~/rescue-20260807/` 與 `dispatch-work/P11/`
   staging 兩份無 manifest、無過期規則 —— 跟鐵律 18 同形狀，只是換一個目錄。
4. **「抽驗範圍內無誤刪」不等於「無誤刪」**。Round 3 對 12 檔刪除抽驗 3 份
   （river7y / tiandi_bands / prep_data），stream hash 與 P11 receipt 逐位元相符。
   **只驗了 3/12，本檔不上修這個強度。**
5. **artifact lifecycle gate 未實作**。Round 2 改進 3 的方向對（session-end 強迫
   `track / move / delete` 三選一），但它用 `git status --porcelain=v1 -uall`，
   **按定義不含 ignored 目錄** —— 下一個 `.tmp/venv` 對它一樣隱形。要做要先解這個。

## 6. Round 2 對 brief 前提的反駁（成立，記著）

> 「今天的問題主要在協調與驗證方法」解釋了為什麼清理多繞幾輪，
> **不解釋 91 個檔為什麼能累積成跨 session 的持久工作佇列**。

更根本的問題是 **artifact lifecycle 與 repo ownership 沒在產生當下閉合**：研究 corpus、
coordination doc、skill、validator、暫存報告都先落進共享產品 root，卻沒有 session-end
gate 強迫三選一。PR/CI 的 content-boundary gate **只看 tracked diff**，本來就看不到
91 個 untracked ——「已有 gate」不等於這條路被封住。

防法不是每隔一陣子再辦一次大型清理，而是 §5.5 那道 gate。**它還沒做。**
