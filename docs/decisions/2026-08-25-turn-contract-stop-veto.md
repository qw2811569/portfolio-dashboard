# 2026-08-25 Turn contract + Stop veto：把「不准以報告收尾」從散文改成 seam

> 🜕 **被取代（僅 Herdr 工作流適用範圍）**：Herdr worktree 的鐵律 19 收尾與 Stop guard 安裝／terminal reason 要求。見 [2026-11-13-herdr-workflow](./2026-11-13-herdr-workflow.md)；其餘契約與歷史證據保留。

- 日期：2026-08-25
- 參與：Codex（transcript 量測 + seam 設計）· Claude（實作 + 自身即是被測對象）
- 範圍：`scripts/lib/turn-contract.mjs`、`scripts/turn-contract.mjs`、`scripts/turn-contract-autostart.mjs`、`scripts/claude-stop-guard.mjs`、`scripts/check-hooks-wired.mjs`、`.claude/hooks-template.json`

## 問題（量測，不是印象）

Codex 對本 repo 一個 session 的 transcript 做過統計（`.tmp/stop-habit/codex-diagnosis.md`）：

- **至少 19 次可核實的停擺**——Claude 在還有自己做得完的工作時以報告結束回合，
  使用者必須主動催（15 次直接催、4 次 regex 漏報）。
- 從上一個 `end_turn` 到催促的**中位間隔 61.4 分鐘**。不是使用者沒耐心。
- 同一 session 的 Stop hook 跑了 **113 次**，`preventedContinuation:true` **0 次**、
  `hasOutput:true` **0 次**。seam 一直在跑，但它從來沒有裁決過任何事。

散文規則早就存在（`feedback_never_yield_while_work_pending`、
`feedback_poll_agents_actively_never_wait_for_user`、後來的鐵律 19），全部失效。

## 鐵律 19 的自測為什麼擋不住

鐵律 19 的自測是「把這回合最後一個 tool call 拿掉，交付物有沒有變少？」
Codex 對 21 個**應該被擋下**的案例做 prior-state audit，結論是
**21/21 的最後一個 tool call 都有實質產出**（開 PR、跑驗證），依那個自測全部 PASS。

它測的是 **local action value**，不是 **global terminality**。
「這個動作有沒有價值」跟「這個回合可不可以結束」是兩個問題，鐵律 19 問錯了那個。

## 決議

### 1 · terminal reason 是列舉，不是自由文字

```
complete · awaiting_user_authorization · awaiting_user_signature
awaiting_irreversible_scope · scheduled
```

「CI 還在跑」「agent 還在跑」「先報進度」「我這邊做完了」**都不是 terminal reason**。
producer 在寫入時就拒絕，不留到裁決階段。

### 2 · producer 與 verifier 分開，producer 不得自判 PASS

依 `2026-07-27-wed-fri-production-capability.md` §D1（明文推翻「一個 seam」的設計）：

| 角色      | 檔案                                            | 職責                                                       |
| --------- | ----------------------------------------------- | ---------------------------------------------------------- |
| producer  | `scripts/turn-contract.mjs`                     | 只**登記事實**：有哪些 item、誰持有、terminal 提案是什麼   |
| autostart | `scripts/turn-contract-autostart.mjs`           | `UserPromptSubmit`：確定性入口自動開帳，fail-open          |
| verifier  | `scripts/lib/turn-contract.mjs` 的 `evaluate()` | 純函式裁決，10 個 reason code                              |
| adapter   | `scripts/claude-stop-guard.mjs`                 | `Stop`：讀 stdin、呼叫 verifier、輸出 hook JSON，fail-loud |

`turn-contract.mjs check` 印出的 verdict 是**給人看的預覽，不是授權**。

### 3 · Stop adapter 不併進 `claude-code-hook.sh idle`

那支碰 network、吞掉所有失敗、固定 `exit 0`，實測中位數 5,115ms 而 hook timeout 是 5 秒。
把裁決放進一支會吞錯又會超時的 telemetry 腳本裡，等於沒有裁決。
兩支各自掛在 `Stop` 底下，互不影響。

### 4 · 誤報防線（這幾條和牙齒同等重要）

- **沒有 contract 檔 = 放行**。普通問答不干涉。
- **只剩使用者授權／簽名／不可逆授權，且說清楚要他做什麼、回答什麼 = 放行**。真的只能等他時不騷擾。
- **`scheduled` + 有 wakeId + 沒有 ready item = 放行**。
- autostart **只在確定性入口開帳**（`/loop` `/goal` `/backlog` `/continue`），
  自由聊天不開。Codex §3.4 的分級：確定性入口先來，自然語言分類不做。

### 5 · fail closed 於「contract 壞掉」——但要有逃生口

沒有 contract 檔 = 放行；**有檔但解析失敗 = 第一次不放行**。
否則「把檔案弄壞」就是繞過 guard 最省事的方法。

**2026-08-25 修訂（Codex R5 指出，實測確認）**：原本寫的是「解析失敗一律不放行」，
那會把 session 永久卡死且無法自我修復——三條路同時堵死：

    stop-guard round1: allow=false why=CONTRACT_UNREADABLE
    stop-guard round2: allow=false why=CONTRACT_UNREADABLE
    stop-guard round3: allow=false why=CONTRACT_UNREADABLE
    autostart:         create=false why=ALREADY_ACTIVE

1. `JSON.parse` 失敗 → enforce 下永遠 block
2. `STOP_GUARD_STALLED` 逃生口不通——它要讀 `contract.lastStateHash`，
   而 contract 就是那個讀不出來的檔
3. autostart 的 `isSettled` 讀不出來回 `false` → `ALREADY_ACTIVE` → 開不了新帳

所以改成：**block 一次讓人看到，第二次明講機械失敗並放行**，
回 `CONTRACT_UNREADABLE_GAVE_UP` 並在 `stopReason` 指出檔案路徑與「修好或刪掉它」。

理由：壞掉的 receipt 不是「你還有事沒做」的證據——拿它當證據等於憑空發明未完成項。
fail-closed 的對象是「有證據顯示沒做完」，不是「證據本身讀不出來」。
第一次仍然擋，所以「弄壞檔案」還是繞不過去，只是不再是死路。

**「第二次」怎麼認（2026-08-25 Codex R7 修正）**：不是 `payload.stop_hook_active`——
那個欄位的語意是「**某個** Stop hook 已令 Claude 繼續」，不專屬這支 guard，
而且所有 matching hooks 並行執行；拿別人的訊號當自己的計數器會提早放行。

改讀 `stop-guard.log.jsonl` 裡**同一份 contract 路徑**的上一筆裁決。
那個 log 是本 guard 自己寫的、`flag: 'a'` append-only——append 不 truncate，
所以它壞不掉（最壞是最後一行不完整，解析失敗就跳過讀前一筆）。
contract 檔壞掉時，它正好是唯一還能信的東西。

讀不到 log 就回「擋」（保守）。這不會退回永久卡死：下一輪 log 有了那筆記錄，
第二次就放行。

### 5b · 三個 writer 共用一條寫入路徑（鎖 + CAS）

**2026-08-28 修訂（Codex R15）**：contract 有三個 writer——CLI（`turn-contract.mjs`）、
autostart、以及 Stop guard 的 `persistIntervention()`。R14 只把 **settlement 判準**
收成一份（`isSettled`），**寫入路徑**仍然各走各的：每一支都「讀一次、改記憶體那份、
`writeContractAtomic` 蓋回去」。

那是 last-write-wins。Codex 的確定性交錯（在 guard 的 read 之後、rename 之前插入一筆
`turn-contract add W1 ready`）產出：

    {"itemsAfter":[],"interventionCount":1}

**atomic rename 只保證讀者不會看到半截 JSON，它對「拿舊快照蓋掉新狀態」沒有意見。**
atomicity 不是 isolation——這兩件事在前幾輪的 commit message 裡一直被我混著講。

修法：`scripts/lib/turn-contract-store.mjs` 多兩個出口，三支 writer 全部走它。

| 層     | 出口                     | 擋什麼                                                                                                                                                                                                                                        |
| ------ | ------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 互斥鎖 | `withContractLock()`     | 合作 writer 的整段 read-modify-write 視窗。`O_EXCL` 建 `<contract>.lock`，內容是 `<持有者 pid> <token>`；**持有者證實已死、或鎖超過 `staleMs`（預設 30s）就可以搶**（見 §5d）。搶不到就**不寫**並丟 `CONTRACT_LOCK_TIMEOUT`——盲蓋比失敗嚴重。 |
| CAS    | `updateContractAtomic()` | 不走鎖的 writer（手動 `cat >`、未來忘了走正門的程式）。寫回前重讀，內容跟讀到的那份不一樣就**重讀重跑 mutate**，連續 5 次都被插隊就放棄，不寫。                                                                                               |

contract 因此多一欄 `revision`：每次 `updateContractAtomic` 寫入 +1，讓「這份被誰蓋過」
可觀察。CAS 本身比對的是**整份原始內容**（比 revision 強：涵蓋所有欄位，也擋得住
「改了內容卻沒動 revision」）。`stateHash` 不含 `revision`，所以它不影響 stalled 判定。

check-then-act 的同型洞一併補上：`init` 的「已結案嗎 → 覆蓋」與 autostart 的
「ALREADY_ACTIVE 嗎 → 開帳」都改成**在鎖內重讀重判**。

**誠實邊界**：CAS 的重讀與 rename 之間仍有殘餘視窗，非合作 writer 剛好落在那兩個
syscall 之間還是會被蓋掉。鎖關掉的是合作 writer 的整段視窗；CAS 把非合作 writer 的
視窗從「整個 read-modify-write」縮到「兩個 syscall」。**這不是零。**

### 5d · 鎖要有壽命上限與逃生口（2026-08-28 R16 修訂）

**上一版（§5b 初稿）的鎖是錯的，這一節推翻它的兩個宣稱。**

複審實測：`reapStaleLock` 只問「持有者還活著嗎」。那個問題沒有上界——**pid 會被
重用**（重開機之後幾乎必然），於是一把死掉的鎖被一個毫無關係的活 process 認領：

    node -e "setTimeout(()=>{},60000)" &   # 無關的活 process
    printf $! > $R/s.json.lock
    → add / terminal / clear / init --goal x --force  全部 rc=2，永遠

而 `clear` 與 `init --force` 也都在鎖後面，CLI **沒有任何救援指令**；使用者唯一的
出路是自己去 `rm` 一個沒有寫進任何文件的路徑。**修法前根本沒有鎖，所以這個卡死
是修法自己造出來的**，比它修掉的 lost-update 更難救。同一 semantic class（「判準
沒有上界」）第二次穿過修法 → 鐵律 16 要求換模型，不是再列舉一種 pid 形狀。

換的模型：**判準從「持有者活著嗎」改成「這把鎖有沒有超過它的壽命」**；pid 存活性
降級成加速條件。

|                       | 上一版                                 | 現在                                                       |
| --------------------- | -------------------------------------- | ---------------------------------------------------------- |
| 可搶條件              | pid 已死                               | pid 已死 **或** 鎖比 `staleMs` 舊（OR）                    |
| `staleMs` 對 pid 分支 | 走不到（死參數）                       | 生效；值是模組常數 30s，**沒有環境變數**（R17 拿掉，見下） |
| 卡死後的救援          | 無（人工 rm）                          | `turn-contract unlock`（不上鎖），然後重跑指令             |
| 鎖內容                | `<pid>`                                | `<pid> <token>`；release 只刪**內容還是自己 token** 的鎖   |
| hook 等鎖             | 3000ms（每次 prompt / 每次 Stop 都付） | `HOOK_LOCK_TIMEOUT_MS = 250`                               |

`token` 是這個換模型帶來的新風險的解法：既然鎖會被依時間搶走，原持有者收工時
若無條件 `rmSync` 就會刪掉**接手者的**鎖。所以 release 先比對內容。

### R17：這一節上一版有兩句話比實作大，就地改掉

**(1)「`CLAUDE_TURN_CONTRACT_LOCK_STALE_MS` 可調」→ 那個環境變數拿掉了。**
R16 把它寫成使用者可調的緊急旋鈕，而 R16 的 store 註解同時寫著「被搶不等於資料被
蓋掉——release 會比對 token，CAS 也還在」。實測相反：八個並行 `add`，唯一變數是
這個值——

| `staleMs`                | 落地筆數（多次量測） | 子行程 rc  |
| ------------------------ | -------------------- | ---------- |
| 0                        | 4/8、5/8             | **全部 0** |
| 1                        | 6/8、8/8             | 全部 0     |
| 30000（預設）            | 8/8、8/8、8/8        | 全部 0     |
| 對照：無鎖（`0ee98a6f`） | 2/8、3/8、3/8        | 全部 0     |

token 比對只保住鎖檔歸屬，保不住 contract 內容；CAS 只縮小視窗（本檔 §5b 自己就
這樣寫）。所以 R17 把 env 讀取整個拿掉：值固定 30s，只有測試能用 `opts.lockStaleMs`
注入。人的逃生口只剩 `unlock`——明講、一次性、會印出原持有者。
（最後一列同時說明鎖本身**不是**裝飾：沒有鎖時八筆並行只落地兩三筆。）

**(2)「任何鎖最遲 `staleMs` 之後一定可以搶」「不會永久卡死」→ 不成立。**
年齡是 `Date.now() - statSync(lock).mtimeMs`，mtime 在未來就永遠不算過期
（時鐘往回調 / NFS skew 可達），`statSync` 失敗那條 `return false` 同理。
可重跑的反例與現況都釘在 `tests/scripts/turn-contract-lock-rescue.test.mjs`
的「已知缺口：鎖檔 mtime 在未來」。這一條**沒有修**，救援路徑是 `unlock`。

**(3)`--break-lock` 拿掉了。** `parseArgs` 的布林旗標語意是「後面接的是不是另一個
`--flag`」，所以 `add --break-lock W1 '標題'` 會把 `W1` 吃掉當旗標的值，沒有鎖時
rc=0 卻寫出 `{"id":"標題","title":"標題"}`——而那正是使用者慌張時會打的那一行。
處置是刪掉邀請人踩進來的那個旗標（逃生口只留 `unlock`），不是加一份「已知布林
旗標」名單：名單漏一個就變成擋掉合法用法，而誤報會讓人把整支關掉。
文法本身的歧義沒有修，釘在 producer test 的 `parseArgs` 那組。

**誠實邊界**：臨界區跑超過 30s 的持有者會被搶。這裡的臨界區是「讀一次 + JSON
mutate + 一次 atomic write」，量級是毫秒，而預設等鎖上限只有 3s——但「毫秒級」是
現況觀察，不是機制保證。

### 5e · 自激迴圈的計數器不得跟被保護的東西共用儲存（2026-08-28 R16）

同一輪複審：鎖卡死時 `persistIntervention()` 每次都丟 `CONTRACT_LOCK_TIMEOUT`，
而它的 `catch` 是**裸的 `return null`** → `interventionCount` 永遠 0 →
`shouldGiveUp` 的 `>= 1` 永遠 false → **`STOP_GUARD_STALLED` 又變成結構性不可達**。
那正是 §6 這條保護在 R4 被修掉的那個 bug 的第二次發生，而且這次連 log 都不留。

根因不是「catch 寫得不好」，是**計數器住在它要保護的那條路上**：唯一的 producer
走鎖，鎖壞掉計數器就跟著死。修法給它第二個來源——本 guard 自己的 append-only log
（`appendLogLine` 是 `flag:'a'`，不上鎖、不 read-modify-write，contract 寫不進去時
它照樣寫得進去）。兩個來源是 OR，`decide()` 回傳的 `stallSource` 標明是哪一個救的。

log 版計數器只數 `allow === false` 的列——跟 `alreadyBlockedForUnreadable` 同一條
規矩：shadow 模式下 `why` 一樣是 `VERDICT_PENDING` 但根本沒擋，那不算「使用者已經
看到過」。少了這個條件，逃生口會變成後門。

寫回失敗同時也**不再靜默**：進 append-only log（`INTERVENTION_PERSIST_FAILED`）、
進 stderr、回傳值 `persisted: false`（不是跟「沒有要記的事」分不開的 `null`）。

### 5f · gate 的偵測單位是語句，不是行（2026-08-28 R16）

§5b 那一輪把 producer gate 的註解過濾從 line-level 換成 token-level，但**gate 本身
仍是 line-level，而 import 是 statement-level**。複審把這段真的加進 autostart 並真的
呼叫，`npm run test:turn-contract` 仍然 153 passed：

    import {
      writeFile,
    } from 'node:fs/promises'

同樣的折行也穿過 `createRequire`、`require(\n'node:fs'\n)`、`await import(...)`、
`import * as fs\n from`。而它的**誤報側**是上一版新造的：前五處剝了註解、第六處
仍讀 raw src，於是 `import { …, /* 只讀 */ readFileSync } from 'node:fs'` 這種完全
合法的唯讀 import 被誣告成「取得寫入能力」。

同一 class 第二次穿過 → 換模型：偵測改用 TypeScript AST（同 repo 的
`tests/scripts/chips-lock-gates.test.mjs` 已經在用）。換行、縮排、行內註解、引號種類
**在 AST 裡根本不存在**，所以整個「排版變化繞過 gate」的 class 是結構性關掉的。
連帶：`removeContract` 呼叫點、`clear` 區塊邊界（原本用 `indexOf` + `slice`，
找不到會回 -1 而 `slice(-1)` 不報錯）也一併改成 AST。

token-level 的註解掃描器（約 90 行）因此**整支刪掉**——它存在的唯一理由是 gate 是
line-level。留著當「parser 壞掉時的退路」的版本實測 mutant 零紅（走不到的分支），
所以不留。parser 一抱怨就直接紅，不偷偷降級成較弱的判準。

### 5c · corrupt contract 的 `--force`

同一輪 R15：`init --force` 對**讀不出來**的 contract 一樣 rc=1 帶 stack trace，
檔案原封不動——`isSettled()` 對 corrupt 回 false → 走進「未結案」分支 →
那一支的第二次 `JSON.parse` 直接 throw，`--force` 根本沒機會被讀到。

而 `--force` 的存在意義就是處理這種狀況：contract 壞掉時，使用者唯一的自我修復手段
就是明講「我知道那份沒了，開新的」。現在讀不出來時：

- 沒 `--force` → 擋下，訊息說明是**讀不出來**（不是「沒結案」），並指向 `--force`；
- 有 `--force` → 覆蓋，並在 stderr 說明原本那份讀不出來。

為什麼不乾脆讀不出來就自動覆蓋：那會讓「把 contract 弄壞」變成繞過 guard 最省事的
方法，跟 §5 的 fail-closed 是同一個理由。差別只在這裡有一個**人明講的**旗標，
而 Stop hook 沒有人可以問。

**2026-08-28 R16 補**：上一版只修了「`JSON.parse` 會 throw」那一種，然後直接
`(current.items ?? []).filter(...)` 對**沒驗過的資料**迭代。複審換一個值就穿過去，
症狀一字不差（rc=2、檔案沒動、`--force` 無效）：`null`、`{"items":"x"}`、
`{"items":5}`、`{"schema":1,"items":{"a":1}}`。而 `asArray()` 當初就是 R4 為了
「驗證器在報告違規的下一行殺掉自己」而加的——上一版把同一個 pattern 寫了回來。

正解不是再列舉那幾個值，是**先驗形狀再迭代**：「讀不出來」與「讀得出來但不是
contract」都歸進同一個 `--force` 逃生口，兩者的訊息分開（`讀不出來` /
`結構不合法`），使用者才知道自己在丟掉什麼。

### 6 · 自激迴圈的誠實故障

連續**至少**兩次 Stop 而 contract state 完全沒變（`stateHash` 不含 `updatedAt`）→
不再 block，但輸出 `STOP_GUARD_STALLED` 明講這是**機械失敗，不是完成**。
防的是無限 token loop。

「連續」是字面意思：中間只要 state 變過一次，計數就重新起算。R16 的第二個計數
來源（append-only log）**沒有**這個 reset，於是「回訪舊狀態」會被當成卡住——
`Stop#1(H0) block → state 改成 H1 → Stop#2 block → state 改回 H0 → Stop#3`
在 parent `c241caa4` 是 block，在 `2010d1b6` 變成放行，而印出去的理由是假的。
R17 把 log 版改成「從上一次 state 改變到現在」，跟 contract 版對齊；訊息也從
「連續兩次」改成「連續至少兩次」（第三次以後那句話本來就不精確），並補上是哪一
條來源救的。回歸測試在 `tests/scripts/turn-contract.test.mjs`。

### 7 · 預設 shadow

`mode: shadow` 永遠放行，只把 verdict 寫進
`$(git rev-parse --git-common-dir)/claude-turn-contracts/stop-guard.log.jsonl`。
累積 corpus 之後才談 enforce。`CLAUDE_STOP_GUARD_MODE` 可覆寫。

**shadow 不是佔位符**：verdict 每次都真的算出來並落檔，所以「它到底會擋什麼」是可稽核的，
不是等到 enforce 才第一次知道。

## 為什麼要一支 `check:hooks-wired`

turn contract 差一點就是 `2026-07-29-stale-green-and-declared-but-unwired-controls.md`
的教科書案例：PR #1025 帶進 verifier 與 adapter，**但沒有任何 hook 設定指向它們**，
也沒有東西會寫 contract——seam 每次都走 `NO_ACTIVE_CONTRACT` 放行。

`scripts/check-hooks-wired.mjs`（接上 `verify:local:static`）擋四件事：
template 指到的腳本不存在、沒有執行權限、該掛的控制項根本不在 template 裡，
以及**同一個 class 的另一半**——`package.json` 定義了 `check:xxx`，卻不在 `verify:local`
的可達 graph、也不在任何 workflow 的 `run:` 裡（寫了、有測試、永遠不跑）。

判準必須是「verify chain **或** workflow」：main 上 `check:tscheck-new` 與
`check:pre-delete` 直接掛在 `ci.yml` 的 step、`check:ci-queue-slo` 有自己的 workflow，
只看 verify chain 會把這三支誤報成孤兒，而誤報會殺掉 gate。實測目前 0 孤兒。

## 還沒解的

- **enforce 的切換條件沒定**。要先有 shadow corpus 才能談，現在定就是憑感覺。
- **autostart 只認 slash command**。Codex §3.4 還列了 `dispatch-supervise.sh` 啟動的 brief、
  第一個 background agent、第一個 mutating tool 前的 `PreToolUse` 要求——都還沒接。
- **`VERIFIER_FAILED` 沒實作**。deliverable 目前只驗存在，不驗 hash、不跑 verifier 指令。
- **CAS 的殘餘視窗還在**（§5b）。要真的關掉得讓寫入走 `O_EXCL` + `link()` 的
  content-addressed 交換，或把三個 writer 收成單一 daemon；目前只縮小、沒消滅。
- **鎖的壽命上限是時間，不是租約**（§5d）。臨界區真的跑超過 `staleMs` 的持有者會被
  搶；目前的臨界區是毫秒級所以安全，但這是**假設**，沒有機制保證。真的要關掉得讓
  持有者定期續租（heartbeat），那需要非同步的臨界區，這支不是。
- **`terminal` 印出去的 verdict 只有結構性保證，沒有行為測試**。它印的是 `mutate()`
  的回傳，而那就是 mutate 收到的同一個物件——「印錯一份」在這段程式裡不可能發生，
  所以複審把它改成印舊快照的 mutant 兩側都綠。守法是一支結構 gate（terminal 內不得
  出現第二次讀檔），不是行為斷言；一旦有人加了第二個來源，那條會紅。
- **`unlock` 是破壞性的**。它不看持有者死活就打掉鎖；併發寫入時用它，CAS 仍在但
  保護只剩一層。文件與訊息都寫了，沒有機制擋住誤用。（R16 的 `--break-lock` 已
  刪除，理由見 §5d 的 (3)。）
- **鎖的 mtime 在未來時不會自癒**（§5d (2)）。時鐘往回調 / NFS skew 可達，救援
  路徑只有 `unlock`；現況由測試釘住，不是修好了。
- **CLI 的布林旗標放在 positional 前面會把它吃掉，而且不報錯**。`--break-lock`
  刪掉之後沒有旗標會邀請人踩進來，但文法本身的歧義還在（釘在 producer test）。
- **偵測 gate 有四種已知漏報**：`process.getBuiltinModule`、借 `node:child_process`
  的殼、把 fs 藏進一支不提 contract 路徑的 helper、算出來的 specifier。四條都用
  可重跑的反例釘在 `tests/scripts/turn-contract-producer.test.js` 的「已知漏報」那組
  （R16 原本把它們 pointer 到一份**在這棵樹上不存在**的 decision 檔）。
- 這份 decision 的作者就是被測對象。可信度靠的是 Codex 的量測與後續複審，不是我的自評。
