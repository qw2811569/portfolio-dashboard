# 誰先表態第二格：新進訊號須週漲幅超過 20%

> 🜕 **本檔的「發布與否」判準與事實前提已被 2026-08-21 取代**（2026-08-25 補記）。
> 本檔 2026-08-25 才進版控，補記一併寫上，避免它以現行判準的姿態被引用。
>
> - `:11` 用 `published_at != null` 判 `continuation`。
>   [2026-08-21-ep46-publication-timeline-correction](./2026-08-21-ep46-publication-timeline-correction.md) §4
>   明定**不得用 `published-calls.json` 的 `published_at`／`published_urls` 是否為空來推論**，
>   「有沒有上架」一律查對外管道，權威是 `docs/self-media/podcast/publication-channels.json`。
> - `:22` 寫「EP46 尚未發布」。同一份更正實查：EP46 音檔 **2026-08-14(Fri) 22:39 已上架**
>   （Firstory RSS `pubDate`／Apple Podcasts `releaseDate`，episode id `1000783326453`），
>   正確分類是 post-audio-publication / pre-card-publication。
>
> **仍現行的部分**：`new_entry` 的週原始報酬嚴格 > 20%、恰好 20.0000% 不算、
> 第二格容量與產業上限。被取代的只有「怎麼判斷已發布」這一段。
> ### ⚠️ 規則本體**確認仍在跑舊判準**（2026-08-25 實跑證實，不是「若」）
>
> `jcv-self-media` 的 `podcast/tools/scan_biaotai.py` `load_published_call_ledger()`：
>
> ```python
> published_at = str(payload.get("published_at") or "").strip()
> formally_published = bool(published_at)
> ```
>
> 全檔**沒有任何一行讀 `publication-channels.json`**——scanner 對 canonical 發布管道是瞎的。
> 唯讀實跑（`selection_week_end=2026-08-21`）：
>
> ```
> episodes loaded: EP38, EP40, EP42, EP44
> EP46_loaded: False
> baseline_source_episode: EP44
> ```
>
> 而 `publication-channels.json` 記著 EP46 `podcast_released_at: 2026-08-14`、
> 卡④ `instagram_url` 也在。**EP46 客觀上發布了，scanner 看不到。**
> 空欄位是沒回填，不是事實——那正是 `publication-channels.json:_incident` 記的教訓。
>
> **所以：只加這個 🜕 banner 不算修好。** 活的選股規則現在仍用被否定的判準，
> 會影響哪些個股進第二格。修法在 `jcv-self-media` repo，不在本 repo——
> 本檔只負責不讓人誤以為那邊已經修好。
>
> ⛔ **修的時候不要走「把 EP46 加進 `Q34_LEGACY_NULL_PUBLISHED_AT_EPISODES`」那條路。**
> 那個 frozenset 是上次為 EP38 開的窄 gate；同一個 semantic class 第二次穿過修法，
> 依鐵律 16 要停下來重審模型，不是再加一條窄 gate。

日期：2026-08-14

狀態：Owner override；部分取代 `2026-08-09-biaotai-quadrant-share-ratio.md` 中「第二格規則不變」與本週納入 8 週驗證的段落。其餘第三、第四格、排序、席次、產業上限與揭露規則維持不變。

## 主持人裁定

第二格的公開語意是「法人買、價格已經動」。對本週第一次進入第二格的個股，週漲幅沒有超過 20%，不應占正式席次。

- `continuation`：只認最近一個更早、已正式發布（`published_at != null`）且進入公開計分第二格的股票。延續訊號沿原第二格門檻。
- `new_entry`：以 `raw weekly return > 20%` 取代外資、投信各買超 500 張的絕對量門檻；`q >= 2%`、最近兩日外資與投信皆為正、普通股、雙端點、流動性、價格、公司行動與 regime gates 全部保留。
- 恰好 `20.0000%` 不算超過；必須嚴格大於 20%。
- 排序、第二格容量 2 席、產業上限維持現行規則。

不得用前週全 trigger pool 或未公開 snapshot 判定 continuation。前週第一格轉入第二格、前週第二格 overflow、以及同週未發布資料都屬 `new_entry`，不得繞過 20% 門檻。

`entry_class` 只管第二格的入席資格，與 scanner 原有的 `status`／`trigger_streak_weeks` 是兩個正交 namespace。公開文案固定稱「新進②格／續留②格」；「新訊號／續訊號・第 N 週」只描述全市場 trigger 歷史，不得拿後者替代前者、繞過 20% 門檻，也不因進入第二格而重設原有 streak／decay。

## EP46 owner override

EP46 尚未發布，主持人在檢視全市場深掃後改定本集第二格。1,925 檔雙端點普通股中，依新規格通過的第二格候選為：

1. 奇鋐（3017）：前一個已發布第二格的 continuation，沿原尺。
2. 創意（3443）：new entry，週原始報酬超過 20%，且通過其餘共用 gates。
3. 藥華藥（6446）：new entry，通過但依現行排序列 overflow。

因此正式第二格由「奇鋐、萬潤」改為「奇鋐、創意」；萬潤本週週漲幅未超過 20%，移出正式席次。

這是看過本週結果後、發布前的 owner override，不冒充 2026-08-09 已預先登記的規則。EP46 不計入新版規則的 prospective 8 個有效週；觀察從下一個尚未發布週開始。

## 圖卡邊界

- 卡 2：上週公開預測開獎。來源是 EP44 issuance／EP46 verdict，完全不因本次換席而改動。
- 卡 3：本週籌碼回顧。與本週 scanner 的第一、第二格同源，因此名單會同步為含創意的五檔，但明確標記 retrospective／不計分，不建立 forecast call。
- 卡 4：下週四象限正式計分名單。第二格改為奇鋐、創意；只有這裡及其 frozen／forecast／published snapshot 形成下週 call。

## 機械防線

至少覆蓋下列負向測試：

1. 未發布的 EP46 不得讓自己變 continuation。
2. 前週第一格轉第二格、第二格 overflow、trigger-only 均仍是 new entry。
3. new entry 即使外資、投信各超過 500 張，只要 raw 週漲幅不大於 20%就失敗。
4. new entry 即使 raw 週漲幅超過 20%，任一共用 gate 失敗仍不得入榜。
5. 最近一個已發布公開第二格可沿原尺，即使本週 raw 週漲幅未超過 20%。
6. 卡 2 的 call ids、verdicts 與計分母體逐值不變；卡 3 只回顧；卡 4 才改正式 roster。
