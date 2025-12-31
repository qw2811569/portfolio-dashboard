# HPI 身分來源的錯誤分類：只有認得出的暫時故障才重試（#15）

- **日期**：2026-10-03(Sat)
- **狀態**：Adopted（設計 R1–R7 Codex／Claude 雙簽；Codex R7 原文：「設計鎖定，可以開實作。」「剩餘設計保留：無。」）。實作複審 R8 修訂三處，R9 Claude 明文同意：§2 第 5 條加 undici 三碼（只限 source 的 cause）、§3 sentinel-first 直接丟 `RunnerBug`、§3 取消的兩個切點。
- **上游**：[2026-09-09-holdings-price-index](2026-09-09-holdings-price-index.md) §3.1（暫時集合、bug＝class 1 不重試、max-class）與 §3.7（runner 實作契約）。本檔細化 §3.1 在「身分來源」這一段的分類，不改 §3.1 的集合與 precedence。
- **討論全文**：`.tmp/hpi-runner-error-class/discussion.md` R1–R7（本機，不進 git）。追蹤：`.tmp/followups-2026-09-30.md` #15。

## 1. 問題

`loadSecurityMaster` 的 `catch` 把任何錯誤都回成 `identity_source_unavailable`，envelope 再包成 `EnvelopeSourceUnavailable`，runner 一律當 `storage_unavailable`（class 2，systemd 會重啟重試）。所以程式錯（不支援的 dataset key、裸 `TypeError`）、FinMind schema 漂移、TWSE 回非陣列，全部被當成「來源暫時掛了」一直重試；TWSE 的解析錯誤更早就在 catalog 裡被吞成 `[]`，一路寫出 `instrument_identity_uncertified` 的 rejected record（class 0）。反方向也有缺口：FinMind 的請求逾時（`DOMException` TimeoutError）、TWSE 的 TimeoutError、`TypeError('fetch failed')` 帶網路 cause、FinMind 額度鎖，都不在 storage classifier 的集合裡。

## 2. 分類契約（`classifySourceFailure`，`api/_lib/adapters/security-master.js`）

依序判斷，只看產生者的結構化欄位，**不看訊息文字**：

1. FinMind 契約錯誤碼 `upstream_schema_error`、`upstream_payload_malformed`（`status: null`）→ **永久**。排第一，後面任何判斷都讀不到它們。
2. FinMind 額度／鎖，**code 與它唯一會帶的 status 一起比**：`rate_limited` 402／429、`rate_limited_cached` 402／429、`governor_blocked` 429 → 暫時。（`isFinMindRateLimitError` 用 `startsWith('rate_limited')`，漏掉 `governor_blocked`，所以不用它。）
3. 來源自己的逾時標記：`name === 'TimeoutError'` 且（`code === 23`，`AbortSignal.timeout` 的 DOMException；或 `reason === 'timeout'`，TWSE adapter）→ 暫時。用標記不用 `instanceof DOMException`：執行環境內部的 DOMException 不一定是全域那個（實作時在測試環境實際踩到）。code 23 只拿來認產生者，**不當 HTTP status**。
4. §3.1 的集合（leaf `api/_lib/io-transient.js`，store 的 `classifyStorageError` 共用同一份）：`ENOTFOUND`／`ETIMEDOUT`／`ECONNRESET`／`EAI_AGAIN`、`AbortError`／`ABORT_ERR`、HTTP 429／5xx → 暫時。runner 的 `IoTimeoutError` 帶 `ETIMEDOUT`。
5. `TypeError`（Node fetch 的 'fetch failed'）往 `cause` 走最多 4 層、防循環，碰到 transport 碼／abort／逾時標記 → 暫時。transport 碼＝§3.1 四個網路碼，**再加 undici 的 `ECONNREFUSED`、`UND_ERR_SOCKET`（對方關連線）、`UND_ERR_CONNECT_TIMEOUT`**——這三個只在 source 的 fetch cause 裡認（Codex R8 選項 (c)：它們是精確的 transport 碼，本檔之前在這條路上一律算暫時，不認就是把可恢復的中斷變成 bug 收據）；單獨出現（不在 fetch cause 裡）仍是永久，storage 的 `classifyStorageError` 集合**不變**。cause 裡的 status **不算**（包裝層的 cause 可能帶 adapter 自造的 500）。裸 `TypeError`、只有 'fetch failed' 訊息、TLS／參數錯誤碼、其他 undici 碼仍是永久。
6. 其他一律永久。HTTP 408／425 **不加**（§3.1 沒列；要加另開決議）。

## 3. 一批三個來源：永久優先、跟 settle 順序無關、可取消

- 三個來源各自 settle 的當下就分類（rejection 走 §2；fulfilled 的 payload 立刻檢查 rows，沒 rows 是永久的 `no_rows`），所以「一個暫時 rejection」蓋不掉「另一個 fulfilled 但格式壞掉」。
- 只要觀察到任何永久失敗 → 丟 `SecurityMasterContractError`（不管其他來源怎樣）。它**沒有自己的 status／code**，`cause` 是來源順序（stockInfo → warrants → catalog）裡第一個永久失敗，`failures[]` 依同一順序列出 `{source, code, message}`。沒有永久、有暫時 → `{ ok:false, reason:'identity_source_unavailable' }`。
- 等待可取消：`deps.signal` abort 時，用**當下已觀察到的結果**分類（沒有永久 → unavailable），不等不理 signal 的來源；晚到的 settle 照樣有 handler。進入時已 abort → 不發任何請求。
- **deadline 例外是呼叫端 opt-in**：`withDeadline` 新增 `preservePermanentSourceContract`（預設 false）。只有 runner 的 envelope `compose` 打開；保留條件是「opt-in **且** rejection 本身 `instanceof SecurityMasterContractError`」——不看旗標、不看 nested cause、不看 label。其他 storage／lease／repair／preflight 的逾時對應不變。
- runner 兩個 envelope catch（catch-up、revision scan）先認 `SecurityMasterContractError` → **直接丟 `RunnerBug`**（class 1），再看暫時。設計 R4／R6 原寫「→ `mapIo` → RunnerBug」；實作改成不經 `mapIo`，因為 `mapIo` 本身問 `classifyIo`，經過它這道防線就不獨立（自我 mutation 時整行拿掉仍全綠）。輸出字串與 `mapIo` 的 RunnerBug 分支相同；Codex R8 同意。
- **呼叫端取消就停止重試**：`retryWithBackoff` 與 TWSE adapter 收 optional caller signal。caller 在進入前、fetch／讀 body 中、spacing／backoff 等待中 abort，都不開始下一次嘗試，等待立刻結束，丟出 caller 原本的 reason（不再一律改寫成本地 TimeoutError）。只有「本次嘗試自己的逾時、caller 還活著」才照舊重試。沒帶 caller signal 的其他呼叫端行為完全不變。已排進 spacing 佇列的位子仍會跑完（給同 key 的其他呼叫端）。兩個切點（Codex R8 F1／F2）：spacing 等待結束、任務開始前**再檢查一次**；預設 backoff sleep 進入時 signal 已取消就**不排計時器**（abort 事件已經發生，listener 等不到，計時器會讓程序多活整段 backoff）。FinMind governor：caller 已取消就先丟 reason，不扣 token、不發 fetch。
- **signal 合成不覆蓋**：`api/_lib/abort-signals.js` 的 `anySignal`（有 `AbortSignal.any` 就用，沒有就手動合成，不再用 `signal || timeoutSignal`）。`hpi-runner/sources.js` 的 `fetchWithSignal` 改成合成 adapter 已放的 signal 與 caller signal——原本整個蓋掉，FinMind／TWSE 的每次請求逾時都失效。身分與 CA 憑證兩條路共用。

## 4. FinMind 產生者與 `/api/finmind`

- governor 拆三種：success 但 `data` 非陣列 → `upstream_schema_error`；error payload 沒有可用 status（不是 100–599 的整數）→ `upstream_payload_malformed`；兩者都明傳 `status: null`（建構子的 500 預設只補 `undefined`）。payload 真的帶 status → 沿用 `upstream_payload_error`、status 用真值（503 仍是暫時）。`FinMindApiError` 搬到 leaf `api/_lib/finmind-errors.js`，governor 照舊 re-export。
- `/api/finmind` 對兩個新碼：**不重試**（判斷放在訊息式的 `isTimeoutLikeError` 之前）；有 last-good snapshot → 200 degraded，`degradedMeta.reason` 是 `upstream-schema-error`／`upstream-payload-malformed`（不再冒稱 `api-timeout`），`attempts` 照實為 1；**沒有 snapshot（讀不到也算）→ 500**。這是新分支的行為變更：以前同樣情況走 synthetic 500 → 重試三次 → 沒 snapshot 也回 200 空的 degraded。payload 503 等原本的暫時路徑完全不動。
- 其他 consumer（照 R3 盤點）：chips `droppedDates[].reason`、silent-drop log 會出現兩個新的診斷值（資料仍照舊 drop，log schema 不變）；其餘 consumer 沒有按舊 code 分支。CA（quantity-action certificate）的 schema 分類**不在本題**，不宣稱一起修好。UI 標籤：未知 reason 一律落到既有的「等資料對齊」，不新增文案。

## 5. TWSE catalog 的 `strictShape`

per-call 選項，預設 false；只有 `hpi-runner/sources.js` 的 `realSources` 固定開（同時傳 caller signal）。strict 時：200 非陣列 → `ShapeMismatchError`（`code: 'shape_mismatch'`）丟出；`response.json()` 拋 `SyntaxError` → 同樣的 shape error（`cause` 留原錯）；讀 body 時的傳輸錯誤（AbortError、ECONNRESET…）保留原本的錯，照 timeout／網路處理。合法的 `[]` 是結果不是失敗。其他 TWSE array 呼叫端（日價、估值、chips）維持原本「壞的 200 → `[]`」政策。

## 6. journal 那一行的原因

worker 的 `run` terminal 帶 `runTerminalDetail(entries)`：代表 outcome（§3.7 max class＋outcome 順序）**同 outcome 且同 class** 的 portfolio 中，portfolioId 位元組序第一個有原因的那筆，格式 `portfolioId: detail`（截 500 字）。class 0 → null；那些 portfolio 都沒記原因 → null（cleanup-only 失敗不借別人的原因）。auth／signal／preflight 已明傳的 detail 不動；GCS run receipt 沒有外層 detail 欄位，schema／hash 不變。

## 7. 不改的 precedence

「不重試」只限：**孤立**的永久來源錯誤、其他 portfolio／repair／journal 都沒有獨立暫時故障時 → exit 1（service 的 `RestartPreventExitStatus=1`，等下一次排程）。mixed 照 §3.1 max-class 仍是 2；repair 暫時失敗把 class 提到 2 照舊；worker／supervisor 的 OS signal（interrupted）、hang／watchdog 維持 2；journal 寫不出去強制 2 照舊。

## 8. Gate 與驗收

- `npm run check:hpi-source-error-classification`（掛 `verify:local:static`）：`tests/api/_lib/hpi-runner/source-error-classification.test.js`（真 governor／真 TWSE adapter／真 retry → 真 master／certification → runner 兩個階段 → 真 worker → 真 supervisor 的 journal 行；只有 fetch 與 GCS 是假的）、`tests/api/finmind-contract-errors.test.js`（路由）、`sources.test.js`（接線與 signal 合成）、security-master／identity-certificates 單元測試（舊的「訊息含 402 就算額度」「沒 rows 算 unavailable」兩個 oracle 已改）。
- 鐵律 11：mutation 證據由非實作方（Codex）在 frozen copy 驗——至少還原 catch 的 `ok:false`、schema 的 synthetic 500、TWSE strict 的 `return []`、journal detail null、拿掉 402／TimeoutError／cause 辨識，各自要變紅。

## 9. 已知殘留（不在本檔範圍，改要另開決議）

- `waitForSpacing` 被取消時，已排進佇列的位子仍會記一次「最後嘗試時間」，同 key 的下一個呼叫端多等一個 spacing。
