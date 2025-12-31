# model-handoff 身分只認「綁定最後回答的原生 model 欄位」；Codex 0.159.2 驗不到（S2a）

- **日期**：2026-10-01(Thu)
- **狀態**：Adopted（S2a：身分分級、launcher opt-in 入口、真探測 runner）。§5 Codex 身分的處置用戶已裁決為**明示降規**（2026-10-01，原文見 §5）；S2b 照此實作之前，兩種配對都不得宣稱兩方完成。
- **觸發**：model-handoff 從最新 main 重開（WIP `feat/model-handoff-reopen` `b701018b`）。Qwen 2026-08-22 停用後只剩 Claude／Codex，原本「兩位 reviewer」的門檻沒有可結案的配對。
- **設計共識**：`.tmp/model-handoff-reopen/discussion.md` R1–R12，Claude／Codex 兩方。R12 Codex 原文：「**三維設計審查（只評 S2a）：correctness 10.0／10；regression-safety 10.0／10；coverage 10.0／10。LGTM，S2a 設計簽字。**」同段保留：「真探測若找不到可信的最後回答 model 欄位，仍須依 A／D8 回報 `unverified`；本簽字不預先保證探測成功或 S2b 的 `next=complete` 可用。」
- **相關**：[2026-06-13-deep-multi-llm-consensus-protocol](./2026-06-13-deep-multi-llm-consensus-protocol.md)；[2026-07-28-mechanical-work-needs-a-runner](./2026-07-28-mechanical-work-needs-a-runner.md)（探測做成 runner）。

## 1. 用戶裁決（原文）

2026-10-01 AskUserQuestion，用戶選 **「改成兩方（推薦）」**：一個模型主辦、另一個模型審，兩邊身分都要能驗證；不採「用戶當主辦」、不採「先不合」（R3 記錄）。

## 2. 身分分級（R9 A）

receipt 只有在下列情況寫 `model_verified: true`：**provider 原生、語義有根據、綁定最後回答**的 model 欄位等於 pin。

- **目前唯一符合的形狀**：Claude Code `--output-format stream-json` 的最後一則主對話 assistant message。它的 `message` 是 Messages API 的回應物件，`model` 的官方語義是「處理這個請求的 model」；同一則 message 的文字與 `result` 事件的 `result` 逐字相同（同事件關聯，R11 D8）。同一個 `message.id` 的連續事件算同一則；`parent_tool_use_id` 有值的是 subagent 訊息，不算。
- **一律 unverified、只記觀察**：`modelUsage`（每個 model 的用量加總，不說明最後回答是誰寫的）；session／config 類事件（可能只是回顯設定，值等於 pin 也不升格）；Codex 的任何欄位（§4）。
- **矛盾就 fail closed**：同一則 message 帶兩個 model、`result.model` 與最後回答的 model 不同、最後回答的 model 不在 `modelUsage` 裡、session／config 事件說的 model 與最後回答不同（Codex R14 反例：設定 B、回答 A、pin A 原本會判 verified）。
- **必要欄位缺了也 fail closed**（Codex R36、R38：「有欄位才檢查」會讓缺欄位的輸出直接跳過檢查）：`result` 事件要明寫成功（`subtype: 'success'`、`is_error: false`，嚴格型別）；`result` 文字去掉空白後不能是空的；`modelUsage` 要是物件、而且列了回答的 model——這些都是真輸出實際有的欄位。`result.model` 與 session／config 的 model 則是**矛盾檢查**：有提供就必須一致，沒提供不構成矛盾（真輸出的 `result` 沒有 `model`）。「有提供」以欄位**出現**為準，不以型別為準：判定會用到的事件（system、最後回答那一則 assistant 的 `message.model`、最後的 `result`）裡，`model` 出現了就必須是非空字串、`modelUsage`／`model_usage` 出現了就必須是物件，否則 `unreadable_model_field`（Codex R40：`result.model: 123`、`system.model: null` 原本被當成沒提供）；兩個用量欄位都出現時，兩個都要列出回答的 model。工具呼叫參數裡的 model 不是身分宣告，不在此列。
- **回答的形狀**（Codex R42：終局 `result` 之後又來一則主對話回答；R44：同一個 `message.id` 的兩段中間夾了 user，兩次原本都照樣 verified）：最後回答＝最後那則主對話 assistant 的 `message.id` 的**全部**片段（id 不是非空字串就不分組，只有那一則）。**從回答的第一段到輸出結束，只能有這則回答自己的片段、真輸出在這一段出現過的非同步 system 通知（`notification`、`background_tasks_changed`、`task_updated`、`task_notification`）、以及那一個終局 `result`**；第一個不合的事件夾在片段之間 → `answer_not_contiguous`，在回答之後 → `unexpected_event_after_answer`，`answer` 都為 null。寫成正向形狀而不是逐一擋事件種類，因為「adapter 接受沒定義過的形狀」這一類已經連續穿過六輪（R36、R38、R40、R42、R44、R46）。真輸出的依據：本機 21 份內容各不相同的 Claude Code `stream-json` 派工紀錄（2026-10-01 掃 `.tmp/`，不在版控；init 帶版本的都是 2.1.259，都是 supervisor resume，不是 identity opt-in 的 2.1.285 與旗標——Codex R44 指出這只算有限證據）：同一個 id 的片段一律緊鄰（最後回答分多段的 2 份，中間沒有任何事件）；回答之後只出現過 system——result 前的 `notification`、result 後的 `background_tasks_changed`／`task_updated`／`task_notification`（1 份）。原本放行整個 system type，兩段之間夾 `system:init`（新 session 的開頭）照樣 verified（Codex R46）；現在 `init`、其他或沒有 subtype 的 system 一律不准，清單外的 subtype 在新版本出現時先 unverified，有真輸出證據再加（清單在 `ANSWER_TAIL_SYSTEM_SUBTYPES`）。用新規則重算，21 份全部 verified、不可判讀欄位 0 個。回答之後與片段之間的 system 事件照樣做 session／config 的矛盾檢查。
- **最後回答只取 `result.result`**（而且要與那則 assistant 的文字逐字相同才綁定）。system 事件裡的 `summary`、`message`、`result` 之類欄位不是回答：真紀錄 result 後的 `task_notification` 就帶 `summary`（Codex R44 第 2 點）。下游（S2b）把它們當最後文字，會讓 receipt 綁 A、使用者看到 B——見 §6 第 9 條。
- receipt（`schema_version: 3`）欄位：`provider`、`expected_model`、`model_verified`、`actual_model`（只有 verified 時有值）、`answer_bound_model`、`unverified_reason`、`answer`（事件序號＋回答的 sha256，不含全文）、`observations`（每個**可判讀**的 model 欄位：事件序號、type、JSON path、值、性質候選）、`unreadable_model_fields`（每個出現了卻無法判讀的 model 欄位：事件序號、type、JSON path、值的型別、性質候選，**不記值**）。判定與紀錄讀**同一次掃描**，所以判定拒絕的欄位一定在 `unreadable_model_fields` 裡（Codex R42：原本判定另有一支自己的走訪，`system.model: 123` 被拒絕，紀錄卻沒有這一筆可定位）。schema 2 → 3：新增 `unreadable_model_fields`；空字串的 model 從 `observations` 移過去（一個欄位只有一種意思）。
- 支援的 provider 只有 `anthropic`、`openai`。不新增 Qwen 能力（R2、R4）。

實作：`scripts/lib/provider-identity-from-output.mjs`；測試 `tests/scripts/provider-identity-from-output.test.js`（R8 第 3 點的四個反例與 WIP 舊正例改判 unverified）。

## 3. launcher 的 opt-in 入口（R9 C）

- 設了 `MODEL_HANDOFF_IDENTITY_FD` 就是 opt-in——**看變數有沒有設，不看值**：設成空字串也算，交給 preflight 拒絕（Codex R14 反例：空字串原本被當成沒 opt-in，provider 照跑）。必須同時成立：值是 `3`、fd 3 開著可寫、`MODEL_HANDOFF_IDENTITY_ADAPTER` 可讀、`MODEL_HANDOFF_EXPECTED_MODEL` 非空、pin（`CLAUDE_MODEL`／`CODEX_MODEL`）等於 expected、有 `node`。兩支 launcher 都只收單一可讀的 brief 檔（Claude 原本也收 inline 文字與 stdin，`--local brief.md --help` 因此被當成 inline brief，Codex R36）；Codex 另需存在的 `MODEL_HANDOFF_EXECUTION_ROOT`／`MODEL_HANDOFF_WORKSPACE_ROOT`。**缺一就在啟動 provider 之前 exit 2**；opt-in 下 `--help`／`--version`、`--interactive`、遠端一律在入口就 exit 2，排在任何會啟動 provider 的分支之前（Codex R34：診斷參數曾先啟動 provider），不靜默改走一般執行。`--remote-vm` 加 opt-in 也拒絕；Claude `--interactive` 沿用既有拒絕。
- **單一啟動點**（Codex R22、R24、R26：三次都是「拒絕」發生在 provider 已經啟動之後）：preflight、暫存目錄、把 brief 組成檔，全部成功才啟動 provider；brief 組不起來（例如資料誠實 preamble 缺檔）時 provider 不啟動、fd 3 空、exit 用組裝的 status。provider 啟動之後只剩這幾步——`"$BASH" <redact>` 把結構化輸出 redact 成檔、`cat` 那個檔到 stdout、redact stderr、`node <adapter>` 讀**同一個** redact 過的檔、刪暫存目錄——它們讀的檔（redact、adapter）與 opt-in 才需要的指令（node）都在 preflight 先驗。adapter 讀的就是 runner 拿到的 bytes，讀紀錄的一方才能重算出逐 byte 相同的 receipt（Codex R30：adapter 讀原始輸出時，redact 改到一個不參與回答歸屬的欄位，合法 receipt 就被誤擋）。代價：兩段只差在金鑰字串的文字，redact 後會變成相同——判定的對象（同一則 assistant message 的 `message.model`）不受影響，但 receipt 與紀錄裡的回答 hash 只證明 **redact 後**的文字，不再區分兩份原始回答（Codex R32；保密所需的資訊損失）。驗不了的是執行期失敗（I/O 錯、工具崩潰），那會讓 fd 3 沒有 receipt 或 launcher 非零結束，probe 一律 unverified；`rm`、`mktemp`、`cat` 這類一般派工路徑也在用的基本工具不另外驗。
- provider 以 fd 3 關閉（`3>&-`）的狀態執行，寫不進 receipt；只有 launcher 叫的 adapter 寫 fd 3。
- Claude 的 opt-in 用 `stream-json --verbose`（`json` 只有 `modelUsage`，綁不到回答）。Codex 的 opt-in 一律 `--ephemeral`（`CODEX_KEEP_SESSION` 在這條路徑不生效）。
- launcher 在 stderr 印出實際 executable 與 argv（brief 走 stdin，不在 argv），以及 adapter 自己的 exit status。
- 一般派工路徑（沒設 opt-in）的 argv 不變，`test:launcher-smoke` 全綠。
- **已知限制**：provider 以同一個使用者身分執行，理論上找得到並改寫 launcher 暫存的結構化輸出檔。這個入口擋的是設定錯誤、fallback 與 fd 3 偽造，不是惡意 provider。

實作：`scripts/lib/model-handoff-identity.sh`、`scripts/launch-claude.sh`、`scripts/launch-codex.sh`；測試 `tests/scripts/launcher-identity-optin.test.js`。

## 4. 真探測結果（R9 D、R11 D0／D7）

`npm run probe:model-identity -- --provider <p> --model <pin> --out <record.json>` 經 launcher 的 opt-in＋redact 路徑跑一次最小任務，在 repo 外的一次性目錄執行、跑完刪掉，存的是**固定語義投影**（Codex R14／R16）：紀錄裡只有我們自己給的值（pin、時間、exit status）、固定詞彙表裡的字（事件 type、subtype、item type、JSON path 每一段、性質、原因、CLI 檔名、launcher argv 裡的固定旗標）、數字與 sha256；其他任何從 provider 輸出或 CLI 來的字串（含 executable 的完整路徑、argv 裡的路徑）都寫成 `<opaque sha256:…>`（Codex R18）。紀錄的回答事件與 hash、以及 receipt，都由 launcher 給 runner 的同一份 redact 過的 stdout 算出（§3；R31 之前 adapter 讀原始輸出，上表兩份真探測紀錄是那時產生的），fd 3 不等於重算結果就判 unverified（`receipt_record_mismatch`，判定見下）。model 值只看等不等於 pin（verified 一定等於 pin，所以支持 verified 的證據永遠看得到原值）；無法判讀的 model 欄位另列 `unreadable_model_fields`，path 照同樣規則投影、型別走固定詞彙表（`null`、`number`、`boolean`、`array`、`object`、`string`、`empty_string`），沒有值（Codex R42）；事件清單除了 type／subtype／item type，還投影 adapter 判定時讀的每個輸入——assistant 的 `chain`（main／subagent）、`message_id`（opaque，同 id 的片段 hash 相同）、`text_blocks`（文字區塊數），`is_error`（布林照記，其他型別只記型別），`usage_fields`（終局 result 的 `modelUsage`／`model_usage` 出現與否、型別、物件時的 key 數——Codex R46：缺席與 `{}` 原本是同一份紀錄），`result_text`／`item_text`（有字／空白／型別）——所以每個拒絕原因都能從紀錄定位（Codex R44：原本 `is_error` 缺席與 `true` 的兩份紀錄一模一樣）；唯一例外是 `final_answer_not_bound` 的兩段文字，紀錄只存綁定成功時的回答 hash，不存不一致的文字（保密取捨）；CLI 版本只收已知格式；parse error 只存錯誤碼。寫檔前再逐行比對 prompt（preamble＋brief 長度 ≥ 8 的行）與回答全文，出現就不寫。紀錄：`docs/qa/model-handoff-identity-probe/`（2026-10-01 以當時的最後版 runner 重產；同一天前兩次的紀錄是舊格式，thinking_tokens 事件數會變，判定都相同）。

| provider  | CLI                 | pin                         | 事件                                                                            | 帶 model 的欄位                                                                      | 最後回答的關聯                      | 判定                                               |
| --------- | ------------------- | --------------------------- | ------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------ | ----------------------------------- | -------------------------------------------------- |
| anthropic | Claude Code 2.1.285 | `claude-haiku-4-5-20251001` | 7（system init、rate_limit_event、2×thinking_tokens、2×assistant、result）      | 4：init 的 `$.model`（設定）、2×`$.message.model`、`modelUsage` 的 key，全部等於 pin | 同事件：事件 5 的 `$.message.model` | **verified**                                       |
| openai    | codex-cli 0.159.2   | `gpt-6-sol`                 | 4（thread.started、turn.started、item.completed:agent_message、turn.completed） | **0**                                                                                | 無                                  | **unverified**（`openai_answer_binding_unproven`） |

**Codex 的其他原生來源**（R6 第 3 點要求在交用戶之前先查；一次性手動查，未進 runner，因為讀的是 Codex 的內部儲存）：用一般路徑加 `CODEX_KEEP_SESSION=1` 對同一份 brief 跑一次，只掃欄位名與帶 model 的值，查完用 `codex delete --force` 刪掉那個 session。0.159.2 已不寫 `sessions/*.jsonl`，改存 SQLite：

- `thread_history_1.sqlite` 的 `thread_items`（userMessage／reasoning／agentMessage）：沒有任何帶 model 的欄位；
- `logs_2.sqlite`：執行期間 28 行（config loader、app server），沒有 model；
- `state_5.sqlite` 的 `threads.model = gpt-6-sol`：thread 層級的設定回顯，依 R11 D8 不算。

**debug trace**（`RUST_LOG=trace`；R13 首查，Codex R14 獨立重跑一次）：websocket frame trace（target `tungstenite::protocol`）印出 Responses API 的原始事件。兩個 response 的**全長 id 不同**，第二個的 `previous_response_id` 等於第一個；第二個串流裡 `response.output_item.done`（message）文字的 sha256 等於 JSONL 最後 `agent_message` 的 sha256，同一串流的 `response.completed` 帶 `response.model = gpt-6-sol`、status completed。OpenAI 文件說 `response.model` 是產生該 response 的 model。關聯靠的是「同一個 response 串流、sequence_number 連續」，不是同事件、也不是 id 指向；來源是第三方函式庫的 debug 輸出，會把完整 prompt 與讀到的檔案內容寫進 stderr。adapter 不讀它，**不升格**。若將來採用，至少要檢查（Codex R14）：已知版本的接收事件解析；每段 created／completed 全長 id 相同且唯一、`previous_response_id` 鏈一致；sequence_number 從 0 連續到 completed、無重複／缺號／交錯／重連；最後一段恰一個完成的 assistant message，`output_text.done`、`content_part.done`、`output_item.done` 的 item id 與文字 hash 一致且等於 JSONL 唯一最後 `agent_message`；status completed、model 等於 pin、無矛盾欄位；任何格式漂移即 unverified。

**probe 的判定**：`verified_answer_bound` 只有一條路——依序全部成立：launcher exit 0 且沒有 signal、adapter exit 0、fd 3 恰好一行可解析的 receipt、receipt `model_verified`、**fd 3 整段逐 byte 等於 canonical adapter（`buildIdentityReceipt`）對同一份紀錄、這一次的 provider 與 pin（原始值）重算後的 `JSON.stringify` 加一個換行**（多一行空白也不行，Codex R32）。第一個不成立的寫進 `judgment_reason`。重算再比取代手寫的格式驗證：手寫的驗證永遠比產生器寬（Codex R26、R28：缺欄位、openai verified、空 observations 都放行過）；adapter 是環境變數指定、可以被換掉；比 bytes 不比解析後的值，重複鍵、`-0`、鍵順序這類「解析後一樣、寫法不同」也擋下（R30）。誠實的 launcher 一定相等，因為 adapter 讀的就是紀錄那份 bytes（§3）。相等證明的是**內容**與 canonical 產出相同，不證明是哪個執行檔寫的。重算出來是 verified，就代表紀錄裡綁定回答的 model 等於 pin、回答事件與 hash 跟紀錄一致。先假設 verified 再逐項降級的舊寫法漏了 exit status（Codex R24：launcher exit 3 仍是 verified）。上表兩份紀錄的 launcher／adapter 都是 exit 0；它們在 adapter 改讀 redact 過的 bytes 之前產生；兩份紀錄裡 probe 從 stdout 算的回答事件與 hash、model 欄位，跟 receipt 的對應欄位逐項相同（anthropic 事件 5、4 個欄位；openai 事件 2、0 個欄位），表示那兩次 redact 沒動到 receipt 依賴的內容，判定（verified／unverified 與原因）不受影響。兩份紀錄也早於 receipt schema 3：那時的紀錄不列無法判讀的欄位，R42 的欄位規則無法從紀錄本身重驗（真輸出的佐證見 §2 的 21 份派工紀錄）；R42 的形狀規則可以——anthropic 那份的回答是事件 5，之後只有終局 result（事件 6）。

**結論**：codex-cli 0.159.2 的結構化輸出（`--json`）與存檔都沒有能把 model 綁到最後回答的欄位；debug trace 有一條未驗收的串流關聯。**目前 Codex receipt 一律 unverified，兩種配對都不得 `next=complete`。**

## 5. Codex 這一方怎麼辦（用戶已裁決：明示降規）

R6 原文：「證明沒有可行來源後，才把**明示降規**（process＋pin，改名且不稱 actual）或暫緩功能的具體取捨交用戶；先前的兩方裁決本身不授權降規。」R14 把 trace 列為有條件的第三個選項。三個選項並列（三者共通：**現在 Codex receipt 是 unverified，S2b 的 `next=complete` 不可用；trace 不是已交付的能力**）：

1. **明示降規**：Codex 這一方只證明「runner 啟動了 codex CLI、送出 pin」，不稱 actual；兩方 gate 完成時要顯示身分等級（Claude verified／Codex 請求層級）。
2. **trace**：有機會讓 Codex 也達到 verified。代價：要另做受控 parser（上面那串檢查）、pin CLI／logger 版本並在每次升級重跑真探測、trace 只能在暫存檔讀取後立刻投影與刪除，不能進一般 log 或 receipt（它含完整 prompt 與讀到的檔案內容）；尚未驗收。
3. **暫緩**：維持現在的強門檻，兩方 handoff 不會完成；Codex CLI 之後若在結構化輸出補上回答歸屬，重跑 `probe:model-identity` 即可重新評估。

**用戶裁決**（2026-10-01 07:1x UTC，AskUserQuestion）：選「**先用，但老實標示（推薦）**」＝第 1 項明示降規。題目原文：「「AI 互審」功能是一個 AI 做事、另一個 AI 檢查，前提是要能證明兩邊真的是不同的 AI。Claude 的回答會標明自己是哪個模型，證明得了；Codex 的回答沒有標明，我們只能證明「有叫它用某個模型」，證明不了它真的照做。互審功能要怎麼處理？」選項說明原文：「互審馬上能用。完成時寫清楚：Claude 有證明；Codex 只有「我們叫了它」，沒有證明。以後 Codex 開始標明模型，再補上證明。」（前兩次用技術用語問，用戶回「白話一點我看不懂」「沒頭沒尾，白話一點」；第三次改成不需前文的白話題目才裁決。）

所以 S2b：Codex receipt 只到請求層級，兩方完成時寫明身分等級、不得出現 `actual`（§6 第 8 條由「若選了」變成必做；第 7 條分開「不得判成 verified」與「降規路徑能否完成」，第 10 條是降規路徑缺證據的負例）。trace 與暫緩不採；Codex CLI 之後若在結構化輸出補上回答歸屬，重跑 `probe:model-identity`，驗得到就升級成兩邊都 verified。

## 6. S2b 必須做成紅燈 fixture 的反證清單（R7、R9 E）

S2b（兩方 schema／contract、runner、CLI、status、`next=complete`）動工時，下列每一條都要有一支會紅的 fixture：

1. **換主辦產物**：主辦 receipt 綁的產物 hash 與交給 reviewer 的不同。
2. **換 receipt**：把別的 task／round／attempt 的 receipt 接到這個 attempt。
3. **舊 round**：上一輪的主辦 receipt 拿來用在這一輪。
4. **封存後改動**：主辦輸出封存之後檔案被改，現檔 hash 與封存 hash 不符。
5. **reviewer 審的不是那份封存輸出**：reviewer 輸入的 hash 不等於主辦封存的 hash。
6. **同 provider 自簽**：reviewer 與主辦同一個 provider；或主辦自己簽 reviewer verdict。
7. **多模型無答案歸屬**：只有 `modelUsage` 集合、沒有綁定最後回答的欄位 → 這一方不得判成 `verified`、不得出現 `actual`。能不能完成另外判：Claude 這一方仍要 verified；Codex 這一方照 §5 明示降規走**請求層級**——那不是 verified，而是另外證明 runner 真的啟動了 codex CLI 並送出 pin（第 10 條），完成狀態照第 8 條標示。`unverified` 與「請求層級」是兩個不同的狀態，不能只改文案互換或互相放寬（Codex R51）。
8. **明示降規的標示**（§5 已裁決）：Codex receipt 只有請求層級的證據時，完成狀態必須寫明身分等級，不得出現 `actual`。
9. **最後回答取錯來源**：consumer 把 system 事件的 `summary`／`message`／`result` 或任何非終局 result 的文字當成最後回答；只能取 receipt 綁定的那個終局 `result.result`（§2）。
10. **降規路徑缺證據**：Codex 這一方沒有「runner 啟動了 codex CLI」的 process 證據，或送出的 pin 不等於設定的 pin → 連請求層級都不成立，不得完成。
