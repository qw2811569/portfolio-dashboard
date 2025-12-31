# Podcast 錄音關鍵路徑與觀點骨架

- 日期：2026-08-25(Tue)
- 狀態：已實作並完成 Codex／Claude 交叉驗收；Claude Round 4 `SIGN-OFF: PASS`
- 適用：EP49 起；EP48 以下只保留明示的 legacy 相容
- 討論原文：`.tmp/podcast-speed-depth/discussion.md`

## 問題與根因

EP47、EP48 不是單純「模型寫得慢」。錄音日把 producer、schema、runner、圖卡與 release gate 混在同一條完成線，EP48 又在當天新增約四千行基礎設施並修五輪；真正的機器步驟修好後不到一秒。安裝中的 Friday launchd 另曾漂移到 20:10，且 production script 使用裸 `node`，在 launchd PATH 下會 ENOENT。

內容也不是缺資料，而是 gate 只保護資料齊全，沒有保護觀點。EP48 稿已寫出「週合計掩蓋外資後兩日翻賣＋全球散熱硬體同步重估」的因果判讀，但它不是錄音前的必要骨架，也沒有 `MUST-SAY`，最後沒有活進錄音。附件中的盤中速評可借的是編輯動作：一句可反駁主張、同一變數解釋多個現象、明講主流誤讀、最佳反方、資料邊界與可驗證條件；不是照抄即時稿型或未查證斷言。

## 決策一：錄音與發佈拆成兩條 lane

`recording` lane 只負責「能否誠實錄音」：

- 錄音用市場資料包、前次表態的 reveal／verdict、受眾 brief、研究、觀點骨架、rundown、draft、title。
- 週五的族群方向進口播，但只講族群 thesis、原因、具名股票 payoff 與下一個 checkpoint。
- 個股最終排行、`biaotai` selection、圖卡、shorts、逐字稿、音檔綁定、visual signoff 與 final handoff 全留在 `release` lane；不得反向阻擋已 ready 的口播稿。
- release issuance registration 失敗只能讓 release lane 紅，不能再把整張 producer DAG 變成 `ran: []`。
- producer receipt 與 scheduler witness 分別記 `recording_data_status`、`release_data_status`。只有 recording lane `BLOCKED` 才發阻斷告警；release 未完成是後續工作，不得冒充錄音失敗。

`forecast-contracts.json` 不再同時承擔**本集新榜**與**本集對前次 call 的事後裁決**兩個生命週期。EP49 起，`compute-verdicts` 仍讀 source episode 的 `forecast-contracts.json` 還原當初承諾，但 target episode 的裁決只讀 `reveal-adjudication.json`；target `forecast-contracts.json` 留給 release lane 的本集新 call。新集缺 split artifact 必須 fail closed，不得靜默退回舊 combined file。

## 決策二：錄音用市場資料包採分層 as-of

正常情況仍優先使用當日完整 T86；不為趕時間把週四法人偽裝成週五資料。

- `price_as_of` 與 `institutional_as_of` 分開保存。
- 17:15 前 T86 尚未發布時，錄音包保留當日完整價格，法人退到上一個完整交易日，明示 `is_fallback=true` 與實際日期。
- fallback 是 `REVIEW_REQUIRED`，不是 `READY`，也不是 `BLOCKED`。主持人看見 as-of 後可以錄；不得把 fallback 當完整當日法人。
- release lane 之後補當日 T86 與最終個股 selection；若卡片名單因新資料改變，標示「盤後資料更新」，不得偷改已錄內容。
- 15:01 可以先產 fallback；17:15 由獨立 refresh seam 強制重抓，不受既有 canonical skip 影響。只有 price 與 T86 都是當日、且 recording profile 通過時才原子替換；失敗或仍 fallback 就 byte-for-byte 保留舊 canonical 並寫 witness。

禁止「複製前一日法人數字到週五列」或讓單一 root `as_of` 掩蓋不同資料層日期。錄音包與正式 release market pack 是兩個具名 artifact，不互相覆蓋。

## 決策三：觀點骨架是錄音前輸入，不是逐字稿下游

保留獨立 `insight-spine.json`，但它只能以 JSON pointer 引用 `audience-brief.json` 的既有 `current_conflict`、`one_sentence_answer`、`stock_or_financial_payoff` 與 `next_public_checkpoint`，不得再抄一份自由文字。它只新增 brief 沒有的判讀結構：

- 2–6 節、有 OBSERVED／INFERRED 與來源錨點的 `causal_chain`；
- 市場目前已反映什麼的 `market_expression`；
- 最強競爭解釋 `best_alternative`；
- 與 brief 同一 checkpoint 的可否證條件；
- 1–2 句必須逐字出現在 rundown／draft 的 `must_say`。

順序 gate 必須證明：brief 與 research 先存在，spine 的來源 hash 是 current，spine 不得引用本集逐字稿／SRT／音檔／錄後修正，且 spine 的 mtime 不晚於 rundown／draft。作者與 reviewer 不得同一人；reviewer 只交一個最強反方，20 分鐘沒有回覆就換手，不增加第三輪官僚審稿。

錄前 gate 只保護「觀點已進稿」。錄後用 `node tools/check-insight-spine.mjs ep<N> --transcript ep<N>/<final逐字稿>` 驗 `must_say` 是否真的活進實際錄音；這條只進 final handoff，不能倒灌成錄音前 blocker。

## 決策四：三帶是內容骨架，不是固定頁數

每集優先服務三個可再製方向：

1. 下一個完整交易週會發生什麼；
2. 前次事件公布後，對關鍵個股／族群的價格影響與主觀判斷；
3. 下一週族群風向、理由與 checkpoint。

三帶都要服務同一個可爭辯主張；只是背景的項目標成 context，不展開成流水帳。`每週台股大小事` 等**非 role-locked companion carousel** 是 0–N 頁，沒有新見解就少做；既有 Friday `core4`／Wednesday 固定角色仍依 manifest，不得拿 0–N 逃掉必要頁。Podcast 可用第一人稱口語，圖卡改成品牌／判斷語氣，不寫「我現在怎麼看」。短影音只從實際錄音中的 `must_say`、反差、反方或 checkpoint 挑，不另編不存在的原音。

## 決策五：active episode 不再靠 agent 猜

`--episode auto` 的唯一來源是 `episode-registry.json.active_episode`，不會從 Ledger、日期或目錄自動推下一集。T−1 必須以 `rollover-episode-registry.mjs` 明示 target、air date、slot 與 previous published episode，先 dry-run，再 atomic rollover 與 readback。既有集、跳號、重複日期、錯 slot 與未證明已發布的 previous episode 一律 fail closed；真有補播或尚未上架例外才帶具體 exception file。

15:01 trigger 在任何 producer 前先跑 `check-active-episode-date.mjs`。active 的 air date／weekday／slot 與 TODAY 不一致時，寫 `episode-registry` phase witness 後停止，禁止把舊集安靜重跑一次。這個 guard 不替主持人決定哪一集算正式發布。

## 新時間契約

| 時點       | 錄音關鍵路徑                                                             |
| ---------- | ------------------------------------------------------------------------ |
| T−1        | prior-debt、audience brief、行事曆、不依賴收盤段、2–3 個 thesis 候選完成 |
| T 日 15:01 | scheduler 先跑 `recording` lane；`release` lane best effort              |
| 15:20      | 當日 price／reveal 與不依賴 T86 的 research ready                        |
| 15:40      | insight spine R1                                                         |
| 16:00      | 另一模型交一個 strongest objection；20 分鐘 SLA                          |
| 16:10      | insight spine 鎖定                                                       |
| 16:40      | rundown／draft R1，逐字放入 `must_say`                                   |
| 17:15      | 第二次自動 refresh T86；仍缺就保留明示的分層 as-of fallback              |
| 17:30      | `check-recording-ready` 回 `READY` 或主持人可辨識的 `REVIEW_REQUIRED`    |
| 18:00      | 錄音                                                                     |
| 18:00 後   | release lane：T86 最終化、個股排行、圖卡、shorts、逐字稿與 handoff       |

本決議明文取代 `EPISODE-PLAYBOOK.md` 原 20:30 修正窗、21:00 錄音時程，也部分取代「下週新榜完全不進節目」：族群判讀進錄音，最終個股 selection 留在 release。

Reviewer 必須在 spine lock 前完成；若 draft 後又改 spine，必須再產 draft R2，不能沿用比 spine 更早的稿。錄音日禁止新增 runner、schema、migration 或重寫 producer。當日故障使用上一個已驗證 fallback，技術債留到錄音後修；不得為了「順便把工具做完整」犧牲當集錄音時間。

## 驗收

- 裸 `node` production callsite 掃描與 clean-PATH negative fixture。
- repo plist／installed plist schedule、argv 與 runtime readback 一致。
- 15:01 與 17:15 兩支 installed launchd 都必須 exact Wed／Fri、絕對 Node；refresh 必須 `RunAtLoad=false`，安裝時不可誤抓資料。
- active episode 留在過去日期時，scheduler 必須在任何 producer 前紅；rollover dry-run 不得改真 registry。
- registration throw 時 recording 的獨立 producers 仍會執行。
- EP49 起缺 `reveal-adjudication.json` 必須紅；刪掉 target `forecast-contracts.json` 不影響 reveal verdict。
- 模擬 T86 未發布仍產出當日價格＋前一完整日法人錄音包；偽造 fallback 日期必須紅。
- 壞掉的 biaotai／圖卡／shorts／visual signoff 不影響 recording-ready。
- insight pointer 漂移、引用本集逐字稿、spine 晚於 draft、作者自審、缺最佳反方、必講句未進稿都必須紅。
- `must_say` 只在稿內、沒有活進最終逐字稿時，final handoff 必須紅。

### 2026-08-25 驗收結果

- Codex 跑本輪 14 支相關 suite：162/162 PASS；Claude 另行重跑直接相關 surface：157/157 PASS。
- Claude 對 12 個關鍵守衛逐一做 mutation calibration：12/12 都讓具名負測試轉紅，還原後檔案 byte-identical。
- 15:01 postclose 與 17:15 recording refresh 的 repo／installed plist checker、`plutil` 與 `launchctl print` runtime readback 一致；兩者都是 Wed／Fri、絕對 Node，refresh `RunAtLoad=false`。
- 全 repo Node suite 並非全綠：877/883 PASS；6 個失敗都落在本輪範圍外的既有 in-flight humanizer／shorts／Q1 confirmation／weekly-watch 工作。這不推翻本決策 surface 的 PASS，也不得被寫成「全 repo PASS」。
- 尚未觀察到真的定時觸發、真的 17:15 TWSE T86 fallback，亦未在真 EP49 目錄跑完整單集；這三項保留為首次 production witness，不冒充已驗。

## 明確不做

- 不放寬 biaotai selection as-of、四象限門檻、開獎判準或資料誠實規則。
- 不發布、不貼 IG、不改 Notion、不 mark-published。
- 不把圖卡與 final handoff 重新塞回錄音 gate。
