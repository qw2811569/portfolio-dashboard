# 資料誠實 preamble 真的注入每份 brief（含 Gemini argv 截斷根治）

> 🜕 **被取代（僅 Herdr 工作流適用範圍）**：§D1–D3 對 Herdr 互動 brief 亦自動注入的適用範圍。見 [2026-11-13-herdr-workflow](./2026-11-13-herdr-workflow.md)；其餘契約與歷史證據保留。

日期：2026-07-27
狀態：✅ 已實作
相關：`AGENTS.md`、`scripts/lib/compose-agent-brief.sh`、`scripts/lib/agent-data-integrity-preamble.md`、`scripts/launch-{codex,qwen,gemini}.sh`、`scripts/bridge-remote-dispatch.sh`

---

## 背景：兩處文件互相背書一個不存在的機制

2026-07-17 EP38 年份事故（手算 epoch 誤成 2025 年 → Yahoo 回去年美股 → 「美股沒跌」假結論 → 推翻正確原研究）之後，立了五條資料誠實鐵律，寫在兩個地方：

- `AGENTS.md` §資料誠實鐵律 —— Codex CLI 會自動載入
- `scripts/lib/agent-data-integrity-preamble.md` —— 可注入版本

兩處都寫著「`scripts/launch-*.sh` 會把這段自動注入每份 brief」。

**那個機制從來不存在。** 稽核時 grep 四條派工路徑，零命中：

| 路徑                           | 修前的行為                                       |
| ------------------------------ | ------------------------------------------------ |
| `launch-codex.sh:79`           | `codex exec ... - < "$1"` — brief 檔直接餵 stdin |
| `launch-qwen.sh:124`           | `qwen ... -p "$(cat "$1")"` — brief 原文直傳     |
| `launch-gemini.sh:127`         | `collect_gemini_args -p "$(cat "$1")"` — 同上    |
| `bridge-remote-dispatch.sh:55` | `brief="$(cat "$1")"` → 直接包進 JSON POST       |

`grep -rn "agent-data-integrity-preamble"` 全 repo 0 個 hit —— preamble 檔寫好了，但沒有任何東西讀它。作者寫了規則、寫了「已經自動注入」的說明，中間那步接線從沒做。

這正是 memory `feedback_gate_without_teeth_stays_toothless` 與 `feedback_fake_honesty_signal_worse_than_none` 講的失敗模式，而且比「沒寫」更糟：讀到那句話的人會相信 brief 一定自帶硬 gate，於是不再手動貼，實際覆蓋率從「有時手貼」掉到零。

`AGENTS.md` 只有 Codex CLI 會自動載入。**Qwen 與 Gemini 從來沒看過這五條規則。**

---

## 決策

### D1：接線，不是把宣稱改成誠實

兩個選項是「(A) 真的接上」與「(B) 把兩處宣稱改成『請手動引用』」。選 A。

理由：preamble 存在的唯一價值就是覆蓋讀不到 `AGENTS.md` 的 agent。選 B 等於承認 Qwen／Gemini 永遠拿不到資料誠實鐵律，而那正是 EP38 事故的同類風險敞口。

實作：新增 `scripts/lib/compose-agent-brief.sh`，四條路徑共用。

### D2：preamble 缺檔 = fail-closed，不靜默略過

`emit_agent_brief_preamble` 讀不到 preamble 檔時 return 3，呼叫端讓整條派工失敗。

靜默略過會退回 2026-07-27 之前的狀態：文件說有 gate、實際沒注入，而且這次連 grep 都查不出來（code 看起來有接）。寧可派工失敗也不要派出無 gate 的 brief。

### D3：涵蓋範圍寫死在文件裡，不模糊帶過

- **brief 檔派工**（`$# -eq 1 && -f $1`）：四條路徑全注入
- **inline 字串派工**：只有 `bridge-remote-dispatch.sh` 注入（它的 brief 早就收斂成單一變數，注入點乾淨）；三支 launch script 的 argv passthrough 分支不注入

不對 argv passthrough 動手，是因為那條路徑的參數可能是 flag 而非 brief，改寫 argv 風險大於收益。`CLAUDE.md` 與 memory `feedback_dispatch_brief_must_be_real_file` 本來就規定 brief 要落實體檔，檔案路徑才是 canonical 派工方式。

**文件必須照這個範圍寫**，不得再寫「每份 brief 都會注入」這種涵蓋不實的句子。

### D4：重複注入要擋

brief 自帶 preamble 時（例如上一輪的 log 被當 brief 重派）不再疊第二份，靠 preamble 首行的識別字串判斷。

### D5：`AGENTS.md` 納編為 Codex 專屬載入層，不是第四個規則權威

`CLAUDE.md` 寫明三層 authority 且「外部工具 scaffolding 文件不適用本專案」。`AGENTS.md` 是 Codex CLI 的 scaffolding 檔，放著不管會變成 root 下第四個沒人承認的規則層。

處理：`AGENTS.md` 開頭明寫「本檔不是獨立規則權威，衝突時 `CLAUDE.md` 贏」，並把入口指回 `CLAUDE.md` 的「Session 開頭先讀」七項（修前它叫 Codex 第一站讀 `docs/AI_COLLABORATION_GUIDE.md`，跟 Claude 拿到的入口地圖不一致）。`CLAUDE.md` 加一行 pointer 承認它的存在與邊界。

---

## 附帶發現：Gemini 的多行 brief 一直被截成第一行

接線時測試抓到一個**與本次改動無關的既有 bug**。

`launch-gemini.sh` 的 argv round-trip：

```bash
build_gemini_args()  { ...; printf '%s\n' "${args[@]}"; }
collect_gemini_args() { while IFS= read -r line; do GEMINI_ARGS+=("$line"); done < <(build_gemini_args "$@"); }
```

用換行序列化再逐行讀回，**任何含換行的參數都會被拆成一行一個 array 元素**。

在乾淨 main（e2bb0a63、無本 PR 改動）實測，三行的 brief：

```
ARGC=8
gemini 收到的 -p 值 = LINE_ONE
```

`-p` 只拿到第一行，第 2 行之後全變成散落的位置參數。而且不報錯。

**影響**：`launch-gemini.sh` 服役以來，每一份多行 brief 派給 Gemini 時都只送出了第一行。過去所有「Gemini 回覆離題／沒照 brief 做」的觀察，這是一個從未被排除的解釋。

**修法**：改用 NUL 分隔（`printf '%s\0'` + `read -r -d ''`）。argv 本來就不可能含 NUL，round-trip 無損。兩個函式都是 `launch-gemini.sh` 私有（grep 全 repo 無其他消費者），改動不外溢。

---

## Gate

| 測試                                  | 守什麼                                                                                                                                             |
| ------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------- |
| `scripts/compose-agent-brief.test.sh` | 三個 CLI 實際收到的 payload 含 preamble 內文且順序在 brief 之前；preamble 缺檔 fail-closed 且 CLI 完全沒收到 brief；brief 自帶 preamble 不疊第二份 |
| `scripts/launch-gemini-args.test.sh`  | 多行／含空白／夾空行的參數原樣抵達 `-p`；argv 個數不隨 brief 行數膨脹                                                                              |

兩支都掛在 `npm run test:launcher-smoke`（`verify:local:static` 內）。

斷言的是「CLI 實際收到的值」不是「有沒有呼叫某函式」（memory `feedback_test_teeth_assert_the_value_not_the_call`）。

**Mutation 證據**：把 `launch-gemini.sh` 還原成 `printf '%s\n'` + `read -r line`，`launch-gemini-args.test.sh` 4/4 全紅；還原修法後 4/4 綠。

測試自身的陷阱也記一筆：`launch-*.sh` 的 `NVM_DIR` 寫死 `${HOME}/.nvm`，測試若不把 `HOME` 導向空目錄，nvm 的 bin 會插到 `PATH` 最前面蓋過 stub —— 第一版測試就這樣真的叫起了一次 codex session。所以測試第一關先驗「跑的是替身不是真 CLI」，這關沒過後面的綠全部不算數。

---

## 未做

- 三支 launch script 的 argv passthrough 分支不注入（D3）
- `fetch-us-market.py` 仍在獨立的 self-media repo，本 repo fresh clone 拿不到。兩份規則檔已改成「找不到就停下明講，不得改用手算」，但工具本身沒搬進來
