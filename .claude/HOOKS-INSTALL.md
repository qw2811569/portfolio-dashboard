# Claude Code Hooks Install

1. Backup your current local settings:

   ```bash
   cp .claude/settings.local.json .claude/settings.local.json.bak
   ```

2. Merge the `hooks` object from `.claude/hooks-template.json` into `.claude/settings.local.json`.

   Do this manually or with your preferred JSON merge tool. Do not replace unrelated local agent settings.

3. Restart the Claude Code session.

## turn contract 怎麼開帳

`UserPromptSubmit` 底下的 `scripts/turn-contract-autostart.mjs` 只在**確定性入口**開帳：
prompt 以 `/loop`、`/goal`、`/backlog`、`/continue` 開頭。普通問答不開，已有 contract 不覆蓋。
它是 fail-open 的（任何例外都吞掉、`exit 0`），因為它跑在每一次 prompt 上。

手動開帳／推進用 `scripts/turn-contract.mjs`（`init` / `add` / `state` / `lease` / `terminal` / `check`）。
producer 只登記事實，**不自判 PASS**——能不能停由 Stop hook 的 verifier 說了算
（`docs/decisions/2026-07-27-wed-fri-production-capability.md` §D1：produce 與 verify 互相制衡）。

### 寫入被鎖擋住時

contract 的寫入走 `<contract>.json.lock` 互斥。持有者證實已死、或鎖超過 30 秒，
下一個 writer 就會回收它。不想等：

    node scripts/turn-contract.mjs unlock    # 印出原持有者並打掉鎖，然後重跑你的指令

`unlock` 是破壞性的：它不看持有者死活。併發寫入時用它，保護就只剩 CAS 一層。

⚠️ 兩句話這一版**改小了**（2026-08-28 R17）：

- 舊版寫「`CLAUDE_TURN_CONTRACT_LOCK_STALE_MS` 可調」。那個環境變數**已經拿掉**：
  實測八個並行 `add`，`STALE_MS=0` 只有 4/8、5/8 落地而八個子行程 rc 全部 0
  （預設 30000 是 8/8）。會靜默吃掉資料的開關不該長在慌張的人手邊。
- 舊版寫「所以**不會永久卡死**」。不成立：鎖的年齡是 `Date.now() - mtime`，
  mtime 在未來（時鐘往回調 / NFS skew）就永遠不算過期。那時只有 `unlock` 救得回來。

`--break-lock` 也拿掉了（`add --break-lock W1 '標題'` 會把 `W1` 當成旗標的值吃掉，
沒有鎖時 rc=0 卻寫出 `{"id":"標題"}`）。逃生口只留 `unlock`。
細節與為什麼需要逃生口見 `docs/decisions/2026-08-25-turn-contract-stop-veto.md` §5d。

## Stop hook 有兩支，各自獨立

`Stop` 底下掛兩個 command，**刻意不合併**：

| command                            | 做什麼                       | 失敗行為                                                                                              |
| ---------------------------------- | ---------------------------- | ----------------------------------------------------------------------------------------------------- |
| `scripts/claude-code-hook.sh idle` | telemetry（碰 network）      | 吞掉所有錯誤、固定 `exit 0`；實測中位數 5,115ms，而 hook timeout 是 5 秒                              |
| `scripts/claude-stop-guard.mjs`    | turn contract 裁決（純本機） | fail loud；contract 壞掉**第一次**不放行，第二次明講機械失敗後放行（見 decision §5，2026-08-25 修訂） |

把裁決放進一支會吞錯、會超時的 telemetry 腳本裡，等於沒有裁決。

**預設 `shadow` 模式**：永遠放行，只把 verdict 寫進
`$(git rev-parse --git-common-dir)/claude-turn-contracts/stop-guard.log.jsonl`。
累積 corpus 之後才考慮 enforce。要臨時切換：`CLAUDE_STOP_GUARD_MODE=enforce|shadow`。

**沒有 contract 檔 = 放行**（普通問答不干涉），所以裝上去不會影響一般使用；
要它真的裁決，得先用 `scripts/turn-contract.mjs init` 開一份。

The template uses command hooks for `UserPromptSubmit`, `PreToolUse`, `PostToolUse`, and `Stop`. Tool hooks are limited to `Bash`, `Edit`, `Write`, and `TodoWrite`.
