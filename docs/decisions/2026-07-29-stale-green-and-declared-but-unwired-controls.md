# 宣告存在但沒接電的控制，與 stale green 進 main

**日期**：2026-07-29
**參與**：Claude（提案／仲裁）· Codex（敵對審 × 3）· Qwen（敵對審 × 4）
**狀態**：三方明文簽字
**觸發**：#902 merge 時落後 main 一個 commit，綠燈從未看過那個 commit。沒有任何東西擋下來，也沒有任何訊號提示。

---

## 一、這輪發現的共同病徵

本輪在同一個 repo 裡連續找到**四個「宣告存在但沒接電」的控制**。它們的共通形狀是：文件或程式碼**聲稱**某道保護存在，而實際上沒有連到任何會擋人的機制。

| #   | 宣稱                                                                                                                                                          | 實際                                                                                                                                             |
| --- | ------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------ |
| 1   | `.github/CODEOWNERS` 檔頭寫「makes this enforceable at GitHub PR level」「everything needs user review」                                                      | ruleset 的 `requireCodeOwnerReview: false`、`requiredApprovingReviewCount: 0`。**檔案不影響任何事**                                              |
| 2   | `scripts/check-pr-scope.mjs` 的 KNOWN GAP **S2/S3** 寫「requires branch-protection/CODEOWNERS enforcement outside this script」，且每次執行都印給 reviewer 看 | 它倚賴的正是上面那個沒接電的控制。**這是假的補償控制**                                                                                           |
| 3   | main ruleset 的 `strictRequiredStatusChecksPolicy: true`（本該逼 branch 與 main 同步才能 merge）                                                              | owner 在 ruleset bypass list（`CLAUDE.md` 鐵律 4），`gh pr merge` 照過。`gh pr view` 對落後 branch 回 `UNSTABLE` 而**非 `BEHIND`**，連訊號都沒有 |
| 4   | #896 的測試宣稱驗證了「未授權者不能寫入靜音規則」                                                                                                             | 只斷言 `statusCode` 是 403。把 guard 拔掉、讓寫入真的發生，**9/9 全綠**                                                                          |

**共同教訓**：一道控制的價值等於「它被違反時會不會有東西變紅」，不等於它被寫在哪裡。四個案例裡，寫得最像保護的（CODEOWNERS 檔頭、KNOWN GAP 文字）恰好是最沒有保護力的。

---

## 二、判準：一句可執行的規則

由 Qwen 在 #896 重新計分時提出，Claude 接受，Codex 的 D1 論證與之一致：

> **PR 的宣稱是否為真，是唯一的 scope 邊界。**
> **宣稱依賴的條件 = in scope（即使是既有問題）；宣稱不依賴的 = out of scope（但必須誠實標注 issue + 升級條件）。**

這條解掉鐵律 6（三個 10.0 才 LGTM）長期的兩難：既不是「既有問題一律豁免」（每支 PR 都能這樣說），也不是「要 merge 就得修完全世界」。

**#896 的實例**：

- `BRIDGE_HOST` 的 code default（既有、`0.0.0.0`）→ **in scope**。因為 T4 limiter 的信任前提是「只有 nginx 能設 `X-Real-IP`」，而那只在 bridge 不可直連時成立。改成 `127.0.0.1` 讓前提**預設為真**而非**靠部署記得設才為真**。
- limiter 的 process-memory 限制（重啟歸零、多 worker 各自一份）→ **out of scope**。它不影響單一 process 內的計量正確性，切給 issue #907 並寫明三個升級條件（多 worker / bridge 離開 loopback / 頻繁重啟）。

---

## 三、各項決議

### D1 · 刪除 `.github/CODEOWNERS`

**三方簽字：刪。** Qwen 三題全 concede，Codex 給出核心論證。

不打開 `requireCodeOwnerReview` 的理由（雙方一致）：本 repo 是一個人類 owner + 三個 AI agent，agent 的 commit 掛在同一帳號下。打開會變成「自己不能核准自己的 PR」→ 所有 PR 卡死 → 唯一解法是 owner 每次去按 bypass，那等於把 ruleset 變成形式，比不開更糟。

不保留為 advisory 的理由（Codex，Qwen concede）：

1. 檔案已有 `* @qw2811569`，#885 新增的四條 path pattern 指向同一人，**語意冗餘**
2. 檔頭 `:4-6`／`:8` 的兩句斷言目前為假，補一段 advisory 會形成互相矛盾的說明
3. **若真想留 trust-boundary 清單，應放普通 decision/security 文件，不該偽裝成已生效的 GitHub control**

**執行條件（缺一不可，否則只是把假聲明藏起來）**：

- 路徑意圖清單**同一支 PR** 搬進 decision/security 文件（Qwen 的 concede 但書）
- `scripts/check-pr-scope.mjs` 的 S2/S3 改寫成**未緩解**（UNMITIGATED），不得再引用 CODEOWNERS
- 記錄重建條件：**獨立身分、受信 review 執行面、ruleset enforcement 三者同批落地，缺一不可**

**訂正一個事實**：#885 不是「建立」CODEOWNERS，原檔在 `8a8639b4`（2026-05-03）就存在，#885 只加了 7 行 tap-target 規則。Claude 先前的說法錯，Codex 與 Qwen 獨立抓到。

### D2 · tap-target gate 的成本歸因（條件式）

> **在錄製關閉（`video: off` / `trace: on-first-retry`）的前提下**，viewport 切換（320→375）不是成本主因。
> **重新開啟錄製時，viewport 邊界必須重測。**

條件式寫法由 Qwen 堅持——寫成永久性質會讓下一個開 video debug 的人踩回同一個坑。

**主因**：`retain-on-failure` 的語意是「全程錄、通過才刪」，39 個 scenario 全程錄影 + 錄 trace 造成的 artifact I/O 累積。

**證據**：修法後 job `90332918919` 的逐 case 間隔，320→375 邊界（case 18→19）為 **12.1s**，與前後同級，**無階躍**；375px 後段大量落在 2.5-4.3s，**比整個 320px 批更快**。錄製不影響 layout reflow，故 pre-fix 的 375px 懲罰不可能來自 reflow。

**已解的謎**：`23→24` 的 186.4s 超過 `timeout: 120000` 卻通過——**不是任何單一 test 的耗時**。CI 非 TTY、stdout block-buffered，`--reporter=line` 用 ANSI 覆寫同一行，落盤邊界是 **flush 邊界而非 test 邊界**：一次 flush 把數個完成時間戳擠在一起（連續 interval 塌成 ~0），再把累積時間倒進一個邊界。結尾的 0.2s / 0.2s 與這個 186.4s 是同一假象的兩端。

**相對形狀為什麼仍可信**：因為 `fullyParallel: false` 保證序列執行 → 完成順序 = 執行順序 → 無 parallel interleaving 扭曲（Qwen 補的結構保證，比 Claude 原本的直覺硬）。

**要再優化就打三個離群值**（表面值 101.5 / 50.4 / 186.4，佔 tap-target 段約 53%），**但必須改用 `--reporter=json` 的 per-test `duration`**（config 已在產 `test-results/results.json`），不可再用時間戳差。

**升為規則**：**gate 引入時必須量 VM 成本。** #885 引入 39-scenario 的 tap-target gate 時零 VM 量測，兩天後把 `verify-local` 撐爆到 30 分鐘 timeout。

### D3 · stale green 不得 merge

> P1 本任務政策交付且有效 watch 啟用後，D3 的一律 ancestor／一律 JIT 要求由 [2026-10-25-optimistic-merge](2026-10-25-optimistic-merge.md) 的不重疊例外取代；該固定 watch 的 exact revert PR 另有補償專用 checks／CLI 例外。其餘 D3、其他章節及歷史證據保留；新政策未啟用仍照本節舊 gate。

**strict policy 在 admin bypass 下不擋。** 三條實證：#902 落後 1 commit 仍 merge 成功；`gh pr view` 對落後好幾個 commit 的 PR 回 `UNSTABLE` 不回 `BEHIND`；ruleset 確有 `strictRequiredStatusChecksPolicy: true`。根因是 `CLAUDE.md` 鐵律 4 明文的 owner bypass list（Qwen 找到）。

**merge 前硬性條件（兩證缺一不得 merge）**：

1. current `origin/<base>` 是 PR head 的 **ancestor**
2. 每個 required status check **SUCCESS 在那個確切的 head SHA 上**（不是「這支 PR 看起來綠」）

**just-in-time rebase 的理由要換**：不是「policy 逼我們」，而是「rebase 才能讓 CI 驗到整合後的結果」。#897 的紅正是 main 的 stale test 造成的，那是真的整合問題。

**「零檔案交集」不等於語意獨立**：若共用 caller/schema/gate，仍走同一條 JIT gate。本輪實例——#897 刪了 `src/hooks/index.js` barrel，#895 改 `LogPanel.jsx`；經查證後者是直接路徑 import 不經 barrel，才確認無碰撞。

**merge queue 不是選項**：本 repo 是 private + personal account，GitHub merge queue 只提供給 org-owned public repo 或 Enterprise Cloud org 的 private repo。

**依鐵律 15 做成 runner**：`scripts/merge-pr.mjs` + `npm run pr:merge`，檢查與 merge 同一支指令，沒有第二步可以跳過。required context 從 ruleset **即時讀**（GraphQL；REST `/rulesets` 在此 private repo 回 403 是方案限制），不寫死——否則 ruleset 一改，guard 就變成本文第一節的第五個案例。

**保護等級誠實標示為「約定」非「強制」**，並列出至少八條繞過路徑（`gh pr merge`／web UI／mobile app／REST PUT／GraphQL／其他機器或 agent 的腳本／任何未更新的文件）。工具每次執行都印這段。**真正的強制需要移除 ruleset 的 owner bypass——那會關掉緊急 hotfix 的逃生門，屬 owner 決策，未決。**

---

## 四、連帶修正

- `CLAUDE.md` 鐵律 4 的 merge 步驟改指 `npm run pr:merge`。**canonical 規則檔原本在教繞過路徑**（`gh pr merge`），每個 session 讀規則的人都會被導去不驗 stale green 的那條路。同樣的舊路徑另在兩份 runbook 裡，一併改。
- 測試斷言**鎖不變式不鎖原文**：釘死精確值或精確句子的牙，最便宜的變綠方式是去改它釘的那個值／句子。本輪兩處實例——`timeout-minutes` 從 `toBe(40)` 改成 `>= 34` 下限；保護等級標示從比對整句改成「必須仍點名多條繞過路徑（≥4）」。

---

## 四之二、否定命題要附查找範圍（2026-07-30 追記）

**「這個不存在」比「這個存在」更需要證據**，因為前者的反例只要一個就推翻，而寫的人通常沒說他在哪裡找過。

本輪同一個錯誤模式**三方各中一次**：

| 誰     | 斷言                                                               | 實際                                                    | 漏在哪                                     |
| ------ | ------------------------------------------------------------------ | ------------------------------------------------------- | ------------------------------------------ |
| Claude | 「production 的 bridge 綁在 `0.0.0.0`、limiter 信任前提是假的」    | `deploy/pm2-ecosystem.config.cjs:58` 顯式設 `127.0.0.1` | `grep --include` 清單漏了 `.cjs`           |
| Qwen   | 「那兩個 memory 檔不存在」                                         | 兩個都在 `~/.claude/projects/<slug>/memory/`，索引也有  | 只搜 `~/.qwen/`，memory 不在 repo 也不在那 |
| Qwen   | 「Codex 引用的 `merge-pr.mjs` 與 decision doc 在 branch 上不存在」 | 三樣都在 main（#908／#910 已 merge）                    | 在自己 worktree 的舊狀態上判斷             |

三次都是**查找範圍不對**，不是判斷力不足。而三次都足以翻轉結論：第一個差點報成假 P0，第二、三個各推翻了一段論證。

**規則**：下否定斷言時附上「我在哪裡找過」——搜過的路徑、用的 pattern、排除了什麼。**沒有範圍的否定斷言不算證據**，跟沒有 `file:line` 的 P0 同級（CLAUDE.md §專案 gotcha 已有後者）。

**為什麼不升 CLAUDE.md**：依 2026-07-29 收緊後的 ratchet，這條在**同一段落內**發生三次，但屬同一 incident 的多個症狀（同一輪三方交鋒），按新門檻「同一 incident 的多個症狀只算 1 次」**不夠格**。全文留在這裡；若跨 session 再犯一次，屆時符合門檻。

**這條也是 ratchet 收緊後的第一個實測案例**——舊門檻（≥1 次）下它會直接升進層 1，而它其實只是一次事件的三個面。

---

## 五、未決（owner 決策，非程式決策）

1. **是否移除 ruleset 的 owner bypass** — 一分鐘可做完，是 stale green 的根治；代價是關掉 `CLAUDE.md` 鐵律 4 明文倚賴的緊急 hotfix 逃生門。
2. **B1 IDOR 是否現在開始** — backlog 只剩這一批（9 條，P1×3 P2×4 P3×2），owner 2026-07-23 指定留最後。

---

## 相關

- issue #903 — backlog-tracker 剩 6 個 validation gate 沒有自己的 witness
- issue #907 — agent-bridge limiter 的 process-memory 限制
- issue #900 — `normalizePortfolioId` 四個同名三種契約
- `docs/decisions/2026-07-28-mechanical-work-needs-a-runner.md` — 鐵律 15，本決議的 D3 落地依據
