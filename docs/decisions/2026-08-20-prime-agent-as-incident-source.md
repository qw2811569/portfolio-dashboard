# Prime Agent：當事故情報來源，不當工具

**日期**：2026-08-20
**參與**：Claude（主辦）／Qwen（兩輪敵意複審）／Codex（第三方驗收）
**觸發**：用戶貼 `https://github.com/PrimeIntellect-ai/prime-agent`，問「這個 skills 能不能用」

---

## 決議

**不採用它的程式、harness 或 skill 機制。只把它的公開事故回報當成我們的檢查清單。**

一兩個月掃一次它的 issue，問「同樣的死法我們會不會發生」。不做常態訂閱、不接自動化。

---

## 它是什麼

Prime Intellect 出的開源 coding agent（TypeScript／MIT，2026-05-08 開，17k stars／1.8k forks）。
核心是 RLM（Recursive Language Model）：常駐 IPython kernel 當程式面、`rlm(...)` spawn 子 agent、
daemon 常駐讓 session 跨終端存活、`/refine` 會把學到的東西寫回 harness state。

內建三個 skill：`prime-intellect`（操作它自家產品）、`skill-creator`、`websearch`。
它實作 [agentskills.io](https://agentskills.io/specification) 標準，設定裡加路徑就能讀
`~/.claude/skills` 與 `~/.codex/skills`。

---

## 為什麼不採用

1. **換 harness 成本遠大於收益。** 本 repo 的操作規則、hook、plugin、CLAUDE.md 三層 authority、
   37 個 `check:*` gate 全部長在 Claude Code 上。
2. **它自己的洞還沒補完。** 我們評估當下 `#795`（provider quota 耗盡不 fail closed）、
   `#1384`（bound autonomous recovery）仍 open。
3. **同模型交叉衰減。** `rlm(...)` 預設 inherit parent model，取代不了我們的異質三方（鐵律 7）。
   memory `feedback_workflow_vs_launch_dispatch_criteria` 已記過這個判準。

**已被否決的三個「可以抄」提案**（都讀起來很對，寫下來防止重提）：

- **抄 delivery receipt** — `scripts/dispatch-supervise.sh` 已有 `receipt.json` + hard deadline +
  `no_delivery` exit code，是重造。
- **抄 `/refine` 拆 immutable / supplemental 兩層** — `2026-07-25-claude-md-three-layer-slim.md:41`
  的 amend（≥2 次獨立失守 + 三方明文簽字）已是等價保護。只剩 rollback snapshot 是真缺口，未升級。
- ~~**抄 autonomous 的 bounded continuation 來治鐵律 9**~~ — 原否決理由：`scripts/merge-queue.mjs:14`
  已在做同型工作，且評估當下 `backlog:status` 是 185 CLOSED / 0 OPEN。

  **2026-08-21 實測推翻這個否決。** 同一個 session 內，Claude 在有明確待辦、
  且用戶已授權繼續的情況下反覆停下等待提示：等一個早已 `launcher_failed` 的 agent、
  PR merge 後靜置 4.5 小時沒去驗自己說要驗的 deploy 鏈、每次回報完就停。
  用戶三次問「你卡住了嗎」、一次「你停了五小時」、一次「別不動就站在那」。

  否決理由的兩個前提都站不住：
  - `merge-queue.mjs` 解的是「PR 佇列的機械迴圈」，不是「一輪工作結束後要不要繼續」
  - 「backlog 0 open」只代表七月那批 sweep 清完了。這個 session 產生的待辦
    （事故五條剩餘缺口、產品稽核 11 條）從來沒有進過那個 tracker，
    所以 `backlog:status` 永遠不會知道還有事要做

  **這正是鐵律 15 描述的形狀**：鐵律 9「連續清 backlog 不停止」是散文，
  每個 session 靠 LLM 重新判斷「這是不是假停信號」，而它在這個 session 判錯了至少五次。
  規則已經存在且寫得很清楚，失效的不是規則的內容而是它的載體。

  **不代表要換 harness**。要的是同型機制：一個持有待辦、在 turn 結束後能把自己叫回來、
  帶預算與停止條件的 continuation runner。Claude Code 側的 `/loop` 與 `ScheduleWakeup`
  提供了這個能力，尚未接上本 repo 的待辦來源。列為 follow-up，未實作。

---

## 怎麼用

```bash
# 掃它的事故回報，挑「我們的拓撲下也會發生」的
gh api "search/issues?q=repo:PrimeIntellect-ai/prime-agent+state:closed+in:title,body+<關鍵字>&per_page=20" \
  --jq '.items[] | "[\(.state)] #\(.number) \(.title)"'
```

**刻意不做成 runner。** 鐵律 15 的前提是「輸出由輸入完全決定」，但「這條死法在我們的拓撲下適不適用」
是判斷題 —— 我們沒有 IPython kernel、沒有 RLM 子 agent 樹、沒有常駐 session，
六條裡有兩條（長時 daemon heap OOM、子 agent attribution 洪水）在我們這邊根本不成立。
把判斷題包成指令只會產出一份沒人信的清單。

**用它的方式是把事故當 mutation 案例的輸入**，不是當待辦清單。

---

## 首次套用的結果（2026-08-20）

挑六條事故對照我們的 `dispatch-supervise.sh` 逐條判定：

| 事故                                                 | 我們的狀態                                                                                                                                                                                 |
| ---------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `#1214` kernel 無 timeout，child 卡 stdin 永久 wedge | dispatch 路徑有 deadline 擋住；**主 session 路徑仍開**，2026-08-06 實際損失 9.2–9.3 小時（`docs/runbooks/agent-mode-session-wedge.md`），根因在 VS Code agent host，我們只有恢復程序無預防 |
| `#1063` 長時 goal session heap OOM                   | 不適用。我們無常駐 daemon，CLI 自己 OOM 會 `launcher_failed` fail closed                                                                                                                   |
| `#1054` 子 agent attribution 洪水凍結 worker         | 洪水本體不適用（無子 agent 樹），但查證途中挖出 docblock 宣稱 heartbeat 卻零實作                                                                                                           |
| `#1111` 旗標移除停止條件                             | 不適用。停止條件由 supervisor 注入 brief，agent 無旗標可移除                                                                                                                               |
| `#795` provider quota 耗盡不 fail closed             | 我們 fail closed 正確（現場 witness：codex quota 耗盡 10 秒退、receipt 照寫），但 receipt 未分類 quota 與 network                                                                          |
| `#606` agent 影響自己的 quality gate                 | 鐵律 11 已有規則，`cross_model_review` 欄位當時零 code 執行                                                                                                                                |

**最大的發現不在六條之內**：canonical 派工路徑（`dispatch-agents` skill、`scripts/dispatch.sh`）
根本不走 `dispatch-supervise.sh`，所以那些 deadline／receipt 保護在主路徑上不存在。
現場 witness：同一輪派 Qwen，走 skill canonical 的交付被截成 1560 bytes，走 supervisor 的完整 17378 bytes。

**外部對照組的價值**：`#606` 是他們獨立踩到並修掉我們鐵律 11「實作者不得自證」同一個坑。
一個規模更大的專案獨立收斂到同一條規則，是那條規則正確的旁證。

---

## 由此開出、但屬於另一條線的工作

以下都是照清單查出來的真問題，**不屬於本 decision 的範圍**，記在這裡供 backlog 取用：

1. canonical 派工路徑無 deadline／receipt（`dispatch-agents` skill 與 `scripts/dispatch.sh` 全文未提 supervisor）
2. `scripts/pre-delete-check.mjs`（本輪新增的鐵律 17 gate）經 Codex 驗收仍有洞：
   中文檔名經 `git diff --name-only` 轉義後繞過、receipt 可重播與預埋、
   `--from-git` 與 `--targets` 併用時真 deletion 被忽略、壞 JSON receipt 仍 exit 0
3. `scripts/dispatch-supervise.sh` 收 TERM 時不寫 receipt 且留孤兒 child，
   直接反證其 docblock 的 `receipt.json is always written`
4. 本輪新增的 `quotaErrorSeen` 掃整份 transcript 而非 failure path，成功執行引述錯誤字串即誤報
   （現場證據：Codex 驗收那次 `status:"ok"` 同時 `quotaErrorSeen:true`）
5. `scripts/check-consensus-round.mjs` 實作只在「所有 entry 都零點名」時才 fail，單向 engage 仍 PASS

---

## 被否決的規則升級

Claude 主張把「判斷一個東西不存在之前換一種找法再確認」升進 CLAUDE.md，Codex 否決：

> 第二例最初的「零 gate」其實是正確結論；錯的是後來找到 model-handoff provider check，
> 就把不同 trigger 的 consensus sign-off gate 誤認為 destructive receipt gate。
> 這不是第二次「判不存在前沒換找法」；反而是換找法後做錯 semantic equivalence。

不構成同一 invariant 兩次獨立失守，且「換一種找法」不可反證、容易打勾交差，
已被鐵律 16（證據型態要匹配 claim 型態）涵蓋。

**去處**：層 2 寫進 `2026-07-31-incident-fix-needs-end-to-end-witness.md` 當實例，
操作句寫「沿 exact trigger → producer → consumer 做 trace」，不寫模糊的「再 grep 一次」。（未執行）

---

## 誠實邊界

- 三方都沒有實際安裝或執行過 Prime Agent。全部結論來自 repo 文件與 issue 內容。
- issue 的 open／closed 狀態是 2026-08-20 當日的快照。
- 「一兩個月掃一次」沒有任何機制保證會發生。這是刻意的取捨（見上），代價是它可能永遠不會再被執行。
