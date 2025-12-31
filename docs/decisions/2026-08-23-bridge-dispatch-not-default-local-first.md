# bridge dispatch 不是預設；一般工作本機執行，面板只做可見性

> 🜕 **被取代（僅 Herdr 工作流適用範圍）**：§1、§4.1 一般互動派工走 launcher／Bridge 的預設入口。見 [2026-11-13-herdr-workflow](./2026-11-13-herdr-workflow.md)；其餘契約與歷史證據保留。

- 日期：2026-08-23
- 狀態：**已裁定**（owner 2026-08-23：「照 Codex 建議」）
- 🜕 **部分取代** [2026-05-05-agent-bridge-dogfood-revival](2026-05-05-agent-bridge-dogfood-revival.md) §S8
- 相關：PR #1007（依本決議保持不合）、PR #1008（獨立修掉的 exit-code blocker）

---

## 1. 裁示

一般 repo 工作由**發起端本機執行**；agent-bridge 只做 job state、log、可見性。
VM 端執行降為明確 opt-in 的窄用途，且在開門前必須先有隔離契約。

## 2. 起因

owner 問了一個問題，而那個問題翻掉了我的前提：

> 「bridge 為何要在 VM 那邊裝 codex，那邊只是接收你們的訊息與發送我的訊息給你們不是嗎」

我當時正在修 `--remote-vm` 的認證鏈（PR #1007）。查證後：

- `/api/workers/dispatch` **確實**是在 VM 上 `spawn` agent，不是轉訊息
  （`agent-bridge-standalone/workers/llm-dispatcher.mjs:117-135`，cwd 為 VM workspaceRoot）
- 我引用 §S8「Bridge dispatch：預設 / canonical」當依據，
  **但同一份 decision 後段（2026-05-28 三方共識）已經否決它**：
  Codex 明確 push back「用 bridge dispatch 是糖衣」，共識改推 C-lite
  ——本機執行 + 心跳回報給面板（`2026-05-05-agent-bridge-dogfood-revival.md:373-392`）

owner 的產品認知與後段共識一致，與我引用的前段不一致。文件自身漂移，前段沒有被標記
為已被後段取代，所以 grep 到前段的人（我）會拿它當現行規則。

## 3. 現況（2026-08-23 查證）

| 查了什麼                                   | 結果                                                                          |
| ------------------------------------------ | ----------------------------------------------------------------------------- |
| `--remote-vm` 認證                         | 修法前結構性不通（mutate-tier 要 dashboard cookie，dispatch 腳本只送 bearer） |
| VM 上有無 codex/qwen/gemini                | **無**。實測回 `spawn codex ENOENT`                                           |
| 本機派工會不會回報面板                     | **會**。`scripts/launch-codex.sh:49` 已呼叫 `ai-status.sh start`              |
| `/api/local-status`                        | 端點存在（`http-routes.mjs:461`）                                             |
| `ai-status.sh` / `sync-todos-to-bridge.sh` | 都存在                                                                        |
| Claude Code hooks（C-lite Phase 2）        | **未接**。`.claude/settings.json` 無 `UserPromptSubmit`／`Stop`               |

所以「本機跑、面板看得到」對**派工**已經成立；缺的只有 Claude 自身動作的心跳那半。

## 4. 決議

### 4.1 一般工作：`--local` 是預設，也是唯一建議路徑

發起端在 exact checkout 執行，bridge 承接 job state / log / artifact / 可見性。

### 4.2 VM 端執行：不刪，但降為明確 opt-in 的窄用途

保留給 VM 救援、VM-only 資源、長時 QA。開門前必須先具備：

- per-job 全新 worktree 或容器
- 獨立、無登入權的身分
- env allowlist
- CLI capability preflight（`spawn codex ENOENT` 就是缺這個的直接證據）
- repo/head pin
- write-scope 與併發鎖
- 可信的終態回報

**在上述契約成立前，不修通 `--remote-vm`。** PR #1007 因此保持不合。

### 4.3 Auth 不在本決議內拍板

browser PIN／cookie 留給互動 dashboard；headless runner 應走短效、可撤銷、綁
route/repo/head 的 machine principal。但也**不得**把 current route 直接降成
bearer-only——那只會讓未隔離的路徑更容易到達。

另有一個既存 spec 衝突未解：產品 taxonomy 把「啟 headless job」列為 assist／Bearer／
1-step，而 worker route 硬編 mutate（`docs/product/agent-bridge-spec.md:567-582`
vs `agent-bridge-standalone/server/http-routes.mjs:486-490`）。cookie PR 不該偷渡
決定這個 principal/capability 模型。

## 5. 這次的方法論教訓

同一份 decision 的前後段互相矛盾，而前段沒有任何「已被後段取代」的標記。我 grep 到
前段就當成現行規則，據以動手，直到 owner 用產品直覺提出質疑、Codex 讀完全文才翻出後段。

**教訓不是「要讀完全文」那種空話，而是：同一份 decision 內部推翻自己時，被推翻的那段
必須就地標記。** 否則 grep 命中率高的前段會持續誤導後來的人。本 PR 一併在 §S8 就地加註。

## 6. 未做

- Claude Code hooks 的心跳（C-lite Phase 2）仍未接
- `dispatch-agents` SKILL.md 與 CLAUDE.md 的 dispatch 段落仍寫 bridge 為 canonical，本 PR 一併更正

## 7. PR #1007（bridge 派工先換 dashboard cookie）—— 2026-08-24 關閉，但保留發現

那支 PR 想讓 bridge 派工的 auth 走 dashboard cookie。經 Codex 逐點複審（`.tmp/bridge-cookie-review/codex-verdict.md`，
審的是 exact head `2e2644e9`）後**關閉不合**，理由與本決議同源：

> 「反駁『Bridge dispatch 仍是一般工作的 canonical default』。歷史前段曾如此寫，但後段已
> reject default，launcher 實際也 local-by-default。值得保留的是**隔離的 selective VM target**，
> 不是 current broad runner。」

再加一條現實：那條路徑的 executor 目前**不存在**——VM 上沒有可用的 codex 執行環境。
修一條跑不起來的路徑的 auth，等於維護 133 行不會被執行的程式碼。

**但複審確認的 latent 缺陷要留著**，免得日後有人重啟這條路又踩一次。以下三個是
**已重現**的（不是推測）：

1. **cookie parser 只取第一枚 Set-Cookie**，不檢查 cookie 名是不是 `dashboard_token`。
   伺服器若先送別的 cookie，client 會把那一枚當成 session 送出去。
   （反過來也不能誇大成「裸奔 mutation」——current server 仍 fail closed。）
2. **多個 Set-Cookie header 與大小寫變體**沒處理。屬性順序不影響、值內裸分號不是合法
   current cookie——那兩個攻擊前提是我當初寫過頭的，已撤回。
3. **stale client PIN + server 無 PIN** 會把原本可用的 bearer 路徑變成 login 500。
   「沒設 PIN 的部署逐字不變」只在 server／client 都無 PIN 時成立。

另外兩條複審撤回的我方誇大主張，記在這裡防止重提：**TTL 30 天不需要 cookie 續期**
（status GET 有有效 bearer 就能過），**並發 login 不會互踢 session**（20 個並發全部獨立有效；
真問題是無 cap、30 天累積與 full-scan）。
