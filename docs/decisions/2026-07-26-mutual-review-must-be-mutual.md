# 互評必須是「互」——禁 hub-and-spoke 轉述（鐵律 12）

> 🜕 **被取代（僅 Herdr 工作流適用範圍）**：§鐵律的 shared append-only doc 唯一介面與雙向簽字流程。見 [2026-11-13-herdr-workflow](./2026-11-13-herdr-workflow.md)；其餘契約與歷史證據保留。

- **日期**：2026-07-26 升級（用戶當場抓到 · PR #860 與 claude-md slim #859 兩條 stream 同日實證）· #861（舊 claude.md pointer 版）與 #859（本檔）同日各自落地，merge #859 時合併為本版（superset：含兩 stream 教訓 + probe space + 分類誠實 + basename 不硬鎖）
- **狀態**：✅ 生效中 · 層1 一行版在 `CLAUDE.md` §鐵律 12
- **搭配**：`2026-06-13-deep-multi-llm-consensus-protocol.md`（sequential 詰問 / 對決輪 / sign-off 閘）· `2026-05-11-mutual-qa-10-10.md`（10/10 bar）

## 歷史教訓（同日雙實證）

**#860 stream**：連跑三輪「互評」，實際是 hub-and-spoke——Codex 交件給 Claude、Claude **轉述**給 Qwen、Qwen 回報給 Claude、Claude 單方裁決。兩位 agent **從未讀過對方原文**。結果：Qwen 判 NO BLOCKER、Codex 自評 10/9.7/9.0、Claude 準備 merge。用戶問「你們有討論嗎？還是他們回報給你，你只做一次裁決？」——改成 shared doc 讓兩邊讀彼此原文後，**同一份 code 立刻被推翻**，挖出四條需實驗才看得見的 blocker。

**#859 stream（claude-md slim）**：同一用戶質問觸發對決輪——Qwen 四輪 10/10/10 對上 Codex 四輪 NOT LGTM 的分歧從未對質；對決輪逼 Qwen 面對 Codex 的五條「不同意」，五條全 concede 並自剖出三條結構性盲點（happy-path mutation 摸不到 parser 靜默跳過、fix-diff scope 看不到全 repo 同事實、驗函數名不驗 data flow）。

## 鐵律

任何 review / QA / 決策輪，**agent 必須讀對方原文，不准讀 Claude 的轉述**。

- **shared doc 是唯一介面**：brief 指定的**單一** shared append-only doc（basename 不拘——本輪合法檔名就是 `pr-b-review.md`；invariant 是唯一介面 + 互讀原文），每輪 `cat >>` append（`## Round N · Agent`），禁改別人段落、禁開新檔。派工 brief **必附對方輸出的檔案路徑**，並明寫「你讀的是 X 的原文，不是 Claude 摘要」。
- **逐條交鋒**：Round N 必須對 Round N-1 每個論點表態（concede / 反駁 + file:line），不准重起爐灶、不准只寫自己的新發現。
- **雙向簽字才算共識**：每輪最後一行明文 `我同意 …，保留意見：…` 或 `我不同意 merge，blocker：[file:line]`。**只有一方簽 = 沒共識**，Claude 不得代簽、不得把兩份分歧的回報自己拼成「共識」。
- **Claude 的角色是 ground-truth keeper 與 on-record arbiter**，不是傳聲筒。要仲裁必須書面寫理由並接受被反駁。

## Reviewer probe space 四條強制（Qwen 自我檢討出的漏判根因）

1. 不只驗「對方宣稱已修的」——**必驗「對方宣稱做不到的」是否真的做不到**（#860 四條 KNOWN GAP 被實驗證明是「尚未做」）。
2. **必驗機制自身的呼叫有沒有被保護**（#860：把兩支 gate 從 `verify:local:static` 拔掉，8,633 tests 全綠、CI 全綠——gate 保護不了呼叫自己的那行字）。
3. **必驗封印的邊界在哪**（#860：lock digest 從 marker 才開始算，在 marker **之前**插一句 override，九條 anchor 全在、digest 完全相符）。
4. **必驗 scope 授權**（2026-07-26 追加·#863 實證·Qwen 自我診斷）：閉環判定之前先問「diff 裡**每一個語義變更**，是否都在本 PR 的 stated authorization 內？」——**實作一致是 evidence，不是 scope authorization**；正確性 probe 不能替代授權 probe（同一模式第三次：2026-07-10 十 PR 全 10/10 app 401 六天 · 2026-07-21 deploy 全綠五個 live-only bug · 2026-07-26 契約全綠 scope 擴張未偵測）。
5. **必驗 scope 授權**（2026-07-26 追加·Qwen 自我診斷）：閉環判定之前先問「diff 裡**每一個語義變更**，是否都在本 PR 的 stated authorization 內？」——**實作一致是 evidence，不是 scope authorization**。Qwen 在 #863 逐行驗證超範圍契約確實對齊 #862 的 code 於是全部 AGREE，卻從沒問過那些契約屬不屬於「mobile clause amendment」的授權範圍；scope 擴張最後是 Claude 事後比對 diff 才發現。**正確性 probe 不能替代授權 probe。** Qwen 自陳這是同一模式第三次（2026-07-10 十個 PR 全 10/10 但 app 401 壞六天 · 2026-07-21 deploy PR 全綠卻五個 live-only bug · 2026-07-26 契約正確性全綠但 scope 擴張未偵測）。

（#859 stream 補三條同族 probe：malformed/missing-declaration probe、same-fact cross-surface sweep、runtime consumer trace——見 `.tmp/claude-md-simplify/pr-b-review.md` 對決輪 R1。）

## 分類誠實對稱

把「可修的 blocker」包裝成「風險說明／本質限制」是不誠實（Codex 用這把尺糾正 Claude）；把「可縮小」誤當「可消除」而過度自責也是（Qwen 用同一把尺糾正 Codex）。**兩個方向都要擋。**

## 判斷是否 hub-and-spoke 的測試

問「B 有沒有引用過 A 的原文字句 / file:line？」答不出來 = 你在傳話，不是在辦互評。
