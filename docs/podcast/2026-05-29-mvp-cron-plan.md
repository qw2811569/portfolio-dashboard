# 韭菜之聲 Podcast Cron MVP 落地計畫

**版本**:v0.2 · 2026-05-29(吃完 Codex Round 1 對抗式 review)
**狀態**:DRAFT — 等 user review 一次,確認後才動 code
**指揮**:Claude(架構 / spec / 決策演算法 / 接口契約 / quality gate / dashboard)
**主辦實作**:Codex(systemd unit / cron 主 script / wrapper / 通知)
**Spec 來源(ground truth)**

- [`stock-tracking-and-strategy-validation-spec.md`](stock-tracking-and-strategy-validation-spec.md) v1.1
- [`stock-selection-strategy-framework.md`](stock-selection-strategy-framework.md) v1.2
- `podcast-production-guideline.md`（2026-07-04 已搬 jcv-self-media 內容 repo，不在本 repo）

---

## 1. 為什麼開這份計畫(framing 修正後)

**主菜 = 下單決策輔助系統**(週一給完整本週決策報告 + Dashboard 即時看)。
**副菜 = podcast 草稿**(下單決策層 → 翻成口播 → user 細修錄音)。

v0.1 寫成「podcast 製作 cron」是主從倒置(Codex Round 1「最致命」項)。v0.2 重定。

要處理的 gap:

1. 資料層 vs 判斷層綁同條 cron(spec §16「三輪 PASS 才上線」掛 cron = 跑不起來)
2. 十檔 universe 沒入 git
3. 失敗通知沒設計(spec §13 只一句)
4. Dashboard 即時監控沒設計
5. 三策略 label 太硬,口播聽不下去
6. **下單決策層** 沒設計(Codex 抓到的最致命 gap)
7. **接口契約** 沒先定,Codex / Claude 平行做會卡整合(Codex 派工雷點)

---

## 2. MVP 範圍

### 2.1 在 MVP 內(三層產出)

```
research-notes.md  (資料層 · code / 回測消費)
    ↓
trade-decision.md  (下單決策層 · USER 真正用來下單)
    ↓
draft.md           (口播草稿層 · 副產 · user 細修)
```

- VM systemd timer,**Mon 16:40 / Wed 13:35 / Fri 13:35** Asia/Taipei
- 每 run 產 **3 件 markdown + 1 件 jsonl** + 寫 dashboard JSON
- **10 檔 universe 深度追蹤**
- 三策略 label(白話三句)+ 估值法 + 警戒
- **下單決策演算法**(signal_score → 本週動作)
- 外部源 rate-limit + governor 復用
- 失敗分級通知(health 健康檔 + GH issue + Quality Gate + dedupe + group-aware)
- Dashboard 兩 view:**下單面板**(主) + 監控面(副) · 加 auth
- **cron 延遲 fallback**(Wed 14:00 未完成 → emergency 路徑)
- 只在 **jcv-dev VM** 跑

### 2.2 不在 MVP

| 項目                                 | 為什麼 deferred              |
| ------------------------------------ | ---------------------------- |
| 第三段持倉細節完整(spec §8.1 全欄位) | user 要壓縮第三段            |
| 季度回測(spec §11.2 walk-forward)    | 另條 cron,不同生命週期       |
| Mutual QA 自動 loop(spec §16)        | MVP 改 advisory,user 細修=QA |
| PDF 生成                             | user 明確說不要              |
| bigstock VM 同步                     | 同條 cron 跑雙 VM 撞 race    |
| Agent Bridge dispatch bug 修         | 獨立 track,不卡 podcast      |

---

## 3. Tracking Universe(十檔)

**來源組合**:創意圖卡 4 + 真重疊 4 + 5-28 A 級 3 = 11 席,**3231 緯創重複** = 10 檔唯一。

### 3.1 完整表

| #   | 代碼 | 名稱       | 來源               | 主導 label                  | 估值法             | status                        | 警戒 / 下車訊號                         |
| --- | ---- | ---------- | ------------------ | --------------------------- | ------------------ | ----------------------------- | --------------------------------------- |
| 1   | 3037 | 欣興       | 創意圖卡 ABF 第3層 | 聰明錢先進場排隊 + 結構性   | P/S + ABF 報價節奏 | 主攻                          | 載板報價回落 / 法人轉賣 / 創意法說 miss |
| 2   | 3711 | 日月光投控 | 創意圖卡 封測第4層 | 聰明錢先進場排隊 + 龍頭 PER | PER + 配息         | 主攻                          | 外資連 5D 賣 / 封測產能利用率 < 80%     |
| 3   | 8046 | 南電       | 創意圖卡 ABF 第3層 | 聰明錢先進場排隊            | P/S + ABF 報價     | 主攻                          | 同 3037                                 |
| 4   | 3189 | 景碩       | 創意圖卡 ABF 第3層 | 聰明錢先進場排隊            | P/S                | 主攻                          | 同 3037                                 |
| 5   | 3231 | 緯創       | 真重疊 + 5-28 A 級 | 便宜還沒被搶光              | P/S + ODM 對照     | **主攻**(三維最乾淨/未追價)   | ODM 毛利率不跟上 / 法人買盤中斷         |
| 6   | 3693 | 營邦       | 真重疊             | (條件型)                    | P/S                | **Radar**(Q1 EPS YoY -81.73%) | 6/1 keynote + 下次法說再評              |
| 7   | 6669 | 緯穎       | 真重疊             | 便宜還沒被搶光(已動)        | PER                | **Watch**(+27% / PBR 6.73)    | 等回檔到平台                            |
| 8   | 2356 | 英業達     | 真重疊             | 聰明錢先進場排隊(已動)      | PER                | **Watch**(+24.6%)             | 等回檔 / 營益率 1.8% 偏低               |
| 9   | 2376 | 技嘉       | 5-28 A 級          | 吹的牛開始變營收            | PER + 同業區間     | 主攻                          | EPS 延續、AI PC 季增不續                |
| 10  | 8086 | 宏捷科     | 5-28 A 級          | 吹的牛開始變營收 + 高彈性   | PER + 成長溢價     | 主攻(控波動)                  | 投信維持 0 / 1M 漲超 30%                |

### 3.2 兩種股池類型(spec §6.5 新增)

- **持續追蹤股池**(內生財報 / 估值):3231 / 6669 / 2376 / 8086
- **事件觸發股池**(外生事件 / 籌碼):3037 / 3711 / 8046 / 3189(創意法說 + AMD)、2356 / 3693(NVIDIA keynote)
  - 事件 + 7 天 → 必須重評是否續留(`event_horizon` 欄位)

### 3.3 動態維護紀律(spec §6.6 新增)

- 踢出必留 `removal_rationale`(估值過高 / 消息面不好 / 投信轉賣 三選一)
- 遞補必留 `addition_rationale`(三策略 label 哪一條成立)
- 每週 V3 固定章節「股池動態」
- 股池變動需 dual-source 驗證(單一籌碼異動不踢)

### 3.4 Source of truth(加版本欄,防半更新讀 — Codex 升級項 #2)

```yaml
# docs/podcast/tracking-universe.md frontmatter
universe_schema_version: 1
universe_version: 2026-05-29.001
last_updated: 2026-05-29T14:00:00+08:00
content_hash: <sha256 of universe table>
authoritative: true
```

- **權威 markdown**:`docs/podcast/tracking-universe.md` 入 git
- **程式 input**:`tracked-stocks-store` portfolioId = `podcast-h2-tracking`,**每筆 record 帶 `universe_version`**
- **同步 script**:`scripts/sync-tracking-universe.mjs` — markdown → store,**寫入 atomic**(generation check)
- **cron 跑前驗證**:讀 store 時必比對 `universe_version` 跟 markdown 一致,不一致 → BLOCK(避免半更新)

---

## 4. 排程 + 三層產出

### 4.1 三日節奏(spec §7 改動)

| 版本        | systemd timer                  | **真實用途**                        | podcast 副產            |
| ----------- | ------------------------------ | ----------------------------------- | ----------------------- |
| **V1 全版** | `Mon 16:40 Asia/Taipei`        | **完整下單決策報告**(本週倉位定錨)  | 順帶生週三 podcast 打底 |
| **V2 修正** | `Wed 13:35 Asia/Taipei` 收盤後 | **盤中異動 + V1 修正**(本週改方向?) | 生週三錄製當天 podcast  |
| **V3 收斂** | `Fri 13:35 Asia/Taipei` 收盤後 | **週末結算 + 下週倉位預備**         | 生週五錄製當天 podcast  |

**spec §7.2 改動**:原寫「週三 11:30 截止」是盤中 proxy → 改 13:35 收盤後,INTRADAY_PROXY 問題消失。

### 4.2 每 run 四件產物(原子寫入)

```
docs/podcast/YYYY-MM-DD/
  research-notes.md   # 資料層: spec_version pin + 10 檔資料表 + 衝突表
  trade-decision.md   # 下單決策層: per-檔本週動作 + 觸發條件對照 + 警戒剩幾根
  draft.md            # 口播草稿層: STATUS 綁 run.level (見 §4.5)
  run.log.jsonl       # 結構化日誌: run_id + attempt_id + level + sources + verdict
```

**原子性**:tmp → rename,絕不留半成品檔。**同一個 `run_id` 內重跑 attempt 編號遞增,不覆蓋**(Codex 盲點 #2;規則見 §4.3)。

### 4.3 `run_id` + `attempt_id` 標準(Codex 盲點 #2 修)

```
run_id     = <YYYYMMDD>-<HHMM>          # e.g. 20260601-1640
attempt_id = <run_id>-a<序號>           # e.g. 20260601-1640-a01、20260601-1640-a100
```

- `a` 後接十進位 attempt 序號:至少兩位、不足兩位左補零、**沒有上限**(a01…a99、a100…)。不要在任何 consumer(regex、schema、slice、排序)寫死位數;`schemas/run-log.schema.json` 與 `schemas/podcast-cron-health.schema.json` 的 pattern 同此規則(`a[0-9]{2,}`)
- 序號只在**同一個 `run_id`(同一分鐘)內**遞增;不同分鐘重跑會拿到新的 `run_id`,序號從 a01 重新開始。**最終採用版**由 `run.log.jsonl` 最後一筆 `verdict: ADOPTED` 標記
- Dashboard 顯示時以最新 ADOPTED 為準,非 ADOPTED 用淺色標歷史
- artifact 檔名同日覆蓋,但 run.log 全部 append-only(history 不丟)

### 4.4 `trade-decision.md` schema(Codex 盲點 #1 修)

下單決策層每檔欄位:

```yaml
- code: 3231
  name: 緯創
  primary_label: 便宜還沒被搶光
  status: 主攻 # 主攻 / Watch / Radar / NEED_FILL
  signal_score: 82 # 0-100
  decision_confidence: 0.78 # 0-1, 受資料 freshness / Gate 結果影響
  trade_action: # ↓ 本週動作建議
    primary: 加碼
    secondary: 維持
    rationale: 三策略條件 4/4 通過,三維最乾淨,未追價
  triggers_matched: # ↓ 三策略條件逐條對照
    - condition: 估值目標/現價 >= 1.20
      status: PASS
      value: 1.50
    - condition: 連 2 季 Rev YoY >=0 且一季 >= +10%
      status: PASS
    - condition: 外資 5D 買超 + 3 日 >= 2 日正
      status: PASS
    - condition: 法人不打架
      status: PASS
  exit_signals_remaining: # ↓ 下車訊號剩幾根
    - ODM 毛利率不跟上: 未觸發
    - 法人買盤中斷: 未觸發
  data_quality:
    snapshot_age_minutes: 47
    val_confidence: 88
    fields_filled_rate: 1.0
  source_citations: # ↓ 引用紀律 §11.3
    - source: docs/podcast/2026-05-27/h2-valuation-trend-report.html
      quote: 'AI server 賠率 / 4 月營收 YoY +112%'
```

**決策獨立 gate**(Codex 升級項 #5):`trade_action.primary` 升「加碼 / 減碼」需以下全 PASS:

- `data_quality.snapshot_age_minutes <= 180`(3 小時內)
- `data_quality.val_confidence >= 80`
- `data_quality.fields_filled_rate >= 0.95`
- `Quality Gate 未在這檔 trip`

任一不滿足 → action 自動降級為「觀望」 + 標 `decision_degraded: <reason>`,**口播草稿層也跟著降為「等待」**。

### 4.5 `draft.md` STATUS 綁 run.level(Codex 盲點 #5 修)

```yaml
---
status: READY_FOR_USER_POLISH # 只有 L0/L1 才可用此 status
run_level: L0 # L0/L1/L2/L3/L4/BLOCK
gate_blocked: [] # 若 Quality Gate 有 trip,列出
decision_degraded: false # §4.4 trade_action 是否被降級
trustworthy_for_recording: true # 派生欄位:L0/L1 且無 degrade 才 true
---
```

**Dashboard / Quality Gate / publisher 都以 `trustworthy_for_recording` 為準**,不靠 `status` 字串。L3/L4 出檔 → `trustworthy_for_recording=false` → Dashboard 紅燈 → user 看到不會誤錄。

### 4.6 spec_version pin(spec §3 升級)

```yaml
spec_version: v1.260529.1640
selection_framework_version: v1.2
production_guideline_version: 2026-05-28
content_hash: <sha256 of 3 spec files>
universe_version: 2026-05-29.001 # 對齊 §3.4
universe_schema_version: 1
```

---

## 5. 三策略口播 label(確定版)

| Label                    | framework       | 何時用                                      |
| ------------------------ | --------------- | ------------------------------------------- |
| **「便宜還沒被搶光」**   | 思路 1 價值重估 | 估值未失控、市值有翻倍空間                  |
| **「吹的牛開始變營收」** | 思路 2 成長驗證 | 連 2 季 Rev YoY ≥ 0 且一季 ≥ +10%、毛利不崩 |
| **「聰明錢先進場排隊」** | 思路 3 籌碼先行 | 外資 5D 買超 + 3 日 ≥ 2 日正 + 法人不打架   |

---

## 6. 外部資源 rate-limit 策略

### 6.1 預算表

| 資源                | 上限        | MVP 行為                                                  | 復用                                                                   |
| ------------------- | ----------- | --------------------------------------------------------- | ---------------------------------------------------------------------- |
| **FinMind**         | 1600 req/hr | per run ≤ 250 cold-miss;hit 429 切 snapshot fallback      | ✅ `finmind-governor.js`/`day-cache`/`snapshot-fallback`(cooldown 60s) |
| **TWSE**            | 無          | ≤ 2 req/s + jitter;retry 3 exp backoff;**0 值非 missing** | 新薄 wrapper                                                           |
| **TPEx**            | 同 TWSE     | 同                                                        | 同                                                                     |
| **MOPS**            | 無、常 500  | timeout 15s;retry 2;單檔失敗不阻塞                        | 同                                                                     |
| **Google News RSS** | 無          | 5s gap;cache 4h                                           | 復用 `news-feed-store.js`                                              |

### 6.2 RATE_LIMITED vs MISSING 嚴格區分(spec §13 升級)

- RATE_LIMITED → cool down 切 fallback,**不寫進缺失欄位**
- MISSING → fallback 也沒 → 標 `NEED_FILL`
- run.log 兩者欄位獨立紀錄

---

## 7. 失敗 Level + 通知分級

### 7.1 Level 階梯(spec §13)

| Level              | 觸發                                                          | 交付                        |
| ------------------ | ------------------------------------------------------------- | --------------------------- |
| L0 FULL            | 全資料齊                                                      | 完整                        |
| L1 SOURCE_DEGRADED | 主源掛、fallback 成功                                         | 出,header 警示              |
| L2 DATA_PARTIAL    | 部分核心欄位缺                                                | 出,NEED_FILL 列明           |
| L3 STALE_HOLD      | 全源掛                                                        | 沿用上版,禁加減碼           |
| L4 SKELETON        | 判斷層掛                                                      | 只出 raw,稿件待補           |
| BLOCK              | spec_version 無法 pin / universe 不一致 / 核心全缺 / 方向衝突 | 不出 draft,只 run-status.md |

### 7.2 通知分級(dedupe key 升級 — Codex 盲點 #4 修)

| Level                 | health 寫? | GH issue?                | dedupe key                                   |
| --------------------- | ---------- | ------------------------ | -------------------------------------------- |
| L1                    | ✅         | silent                   | n/a                                          |
| L2                    | ✅         | 累積 ≤ 1 則,錄製日前摘要 | `cron:L2:<failure_signature>:<YYYYwwd>`      |
| L3                    | ✅         | 每週 ≤ 1,連 2 次惡化即時 | `cron:L3:<failure_signature>:<YYYYwwd>`      |
| L4 / BLOCK            | ✅         | 立即 issue + dedupe      | `cron:<level>:<failure_signature>:<YYYYwwd>` |
| **Quality Gate trip** | ✅         | **即時 issue**           | `cron:QG:<gate_name>:<symbol>:<YYYYwwd>`     |

**dedupe key 升 day 粒度 + failure_signature 雜湊**(v0.1 用週粒度會吞同週不同 failure)。
`failure_signature = sha1(level + sorted_failed_sources + sorted_failed_fields)[:8]`

### 7.3 Quality Gate(group-aware mode — Codex 降級項 #4 修)

每 run artifact 入口檢:

- 關鍵欄位非空率 ≥ 95%
- 昨日差分突變 > 2σ → flag(per 欄位)
- 欄位型別 / 值域(價格 > 0、法人 |amount| < 100 萬張、PER -100~200)
- 跨來源單位 reconcile
- 雙 VM 時鐘漂移防護

**Group-aware**(Codex 補):

- 同族(真重疊 4 檔 / ABF 載板 4 檔)同日同向動 → **不算 2σ 異常**
- 族內 ≥ 3/4 突變同向 → 視為「族群催化」,降為 INFO 不升 issue
- 族內 < 3 同向 → 維持 2σ 個別檢查

任一 Gate 破界(且非 group catalyst)→ 升級即時 issue。

### 7.4 cron 延遲 fallback(Codex 升級項 #3 修)

- 錄製日(Wed/Fri)13:35 起跑,**14:00 deadline**(留 user 14:00+ 細修)
- 若 14:00 cron 未完成 → 觸發 emergency 路徑:
  1. 直接複用上一次 ADOPTED artifact(週三用週一 V1,週五用週三 V2)
  2. 標 `emergency_carryover: true` + `original_run_id` + Dashboard 紅燈
  3. 立即 GH issue(`cron:EMERGENCY:<YYYYwwd>`)
- 14:30 後 cron 還沒回 → systemd 強殺,issue 升 P0

---

## 8. Dashboard

### 8.1 兩個 view

#### View 1:**本週下單面板**(主視圖)

```
本週下單決策 · 2026/W22 · V1@Mon 16:40 ADOPTED · V2 待 Wed 13:35
────────────────────────────────────────────────────────────────
代碼  名稱       Label              訊號分 本週動作    剩幾根訊號
3231 緯創       便宜還沒被搶光       82    主攻+加碼   ↑4/4
3037 欣興       聰明錢先進場排隊     76    主攻維持    ↑2/3
... (10 檔全列)
────────────────────────────────────────────────────────────────
本週股池動態:無進出
Quality Gate:1 條失效(8046 法人時序)
Trustworthy for recording:✅ (Wed 13:35 run.level=L0)
```

每檔點開:`trade-decision.md` 該檔欄位 + 引用 source 連結 + 三策略條件逐條 pass/fail。

#### View 2:**系統監控**(副)

- 最近 10 次 run:run_id / attempt_id / level / Gate verdict / sources / duration / ADOPTED?
- Quality Gate 跳紅清單(group-aware mode 過濾後)
- 失敗 issue + dedupe key 列表
- **欄位級壞點反查**(Codex 盲點 #6):輸入 symbol + field → 顯示最近 N 次該欄位的 quality / source / age

### 8.2 Auth(Codex 盲點 #6 修)

- 路徑:`https://104.199.144.170/podcast-cron/`
- **必帶 `BRIDGE_AUTH_TOKEN`**(復用既有 nginx middleware)
- 手機 friendly,response cache 60s

### 8.3 max_age_sec 顯示(Codex 盲點 #3 修)

`.tmp/server-health/podcast-cron-latest.json` 欄位:

```json
{
  "run_id": "20260601-1640",
  "attempt_id": "20260601-1640-a01",
  "level": "L0",
  "verdict": "ADOPTED",
  "as_of": "2026-06-01T16:40:00+08:00",
  "max_age_sec": 86400,
  "stale_after": "2026-06-02T16:40:00+08:00"
}
```

Dashboard server-side render 時:**當前時間 > `stale_after` → 標「資料過期」紅燈**,不再顯示「上次成功」誤導。

### 8.4 跟 Agent Bridge 解耦

- Dashboard 純 server-side render JSON
- Agent Bridge dispatch bug 不影響 podcast 監控

---

## 9. 接口契約(Claude 先定 · Codex 盲點派工雷點修)

**動 code 前 Day 1**,Claude 先把以下 5 條 JSON schema 釘住,Codex 才能平行做:

| #   | 契約                      | 路徑                                      | 消費者                                    |
| --- | ------------------------- | ----------------------------------------- | ----------------------------------------- |
| 1   | universe schema           | `schemas/tracking-universe.schema.json`   | sync script / cron read                   |
| 2   | research-notes schema     | `schemas/research-notes.schema.json`      | cron writer / dashboard                   |
| 3   | trade-decision schema     | `schemas/trade-decision.schema.json`      | cron writer / dashboard / draft renderer  |
| 4   | run.log schema            | `schemas/run-log.schema.json`             | cron writer / dashboard / GH issue helper |
| 5   | server-health JSON schema | `schemas/podcast-cron-health.schema.json` | dashboard / 通知                          |

每條 schema ship 時跟單元測試(`ajv` validate)一起進 git。Codex 每寫一個 producer/consumer 都先驗證 schema。

---

## 10. spec 改動清單

### 10.1 `stock-tracking-and-strategy-validation-spec.md` → v1.260529.HHMM

| 章節     | 改動                                                                         |
| -------- | ---------------------------------------------------------------------------- |
| §3       | spec_version + content_hash + universe_version + universe_schema_version pin |
| §6.5 新  | 兩種股池類型                                                                 |
| §6.6 新  | 動態維護紀律                                                                 |
| §7.2     | 週三 11:30 → 13:35 收盤後                                                    |
| §11.1    | RATE_LIMITED vs MISSING 區分                                                 |
| §13      | L0-L4 + BLOCK + Quality Gate(group-aware) + emergency carryover              |
| §16      | advisory only · MVP user 細修 = QA                                           |
| §17 新   | Dashboard 兩 view 規格 + auth                                                |
| §18 新   | trade-decision schema + 獨立 gate                                            |
| 變更紀錄 | 加 2026-05-29 v1.260529                                                      |

### 10.2 `stock-selection-strategy-framework.md` → v1.3

- §3.1/3.2/3.3 加白話 label
- §4 加事件觸發股池分類

### 10.3 `podcast-production-guideline.md`

- 第二段:破解迷思 4-5 分 → **10 檔個股深度追蹤 15-25 分**
- 第三段:持倉 5 分 → 持倉精簡 3-4 分 + 本週動作
- 加「逐句標 source」紀律

---

## 11. 派工切片(8 天 · 接口契約優先)

### Day 1 — Claude 定接口

| 工作                                        | 主辦   | 估時 |
| ------------------------------------------- | ------ | ---- |
| 5 條 JSON schema + ajv 單元測試             | Claude | 3h   |
| spec 三檔改寫                               | Claude | 2h   |
| `tracking-universe.md` 建檔(10 檔權威 list) | Claude | 1h   |

### Day 2-3 — Claude 寫關鍵邏輯,Codex 平行起步

| 工作                                                              | 主辦       | 估時 |
| ----------------------------------------------------------------- | ---------- | ---- |
| **下單決策演算法**(`signal_score → trade_action` + 獨立 gate)     | **Claude** | 4h   |
| Quality Gate 函式(含 group-aware mode)+ 單元測試                  | **Claude** | 4h   |
| systemd unit `.service` / `.timer`                                | Codex      | 1h   |
| `tracked-stocks-store` sync script + atomic write + version check | Codex      | 3h   |

### Day 4-5 — Codex 寫 cron 主體 + wrapper

| 工作                                                                  | 主辦  | 估時 |
| --------------------------------------------------------------------- | ----- | ---- |
| cron 主 script(資料抓 + 渲染 research-notes / trade-decision / draft) | Codex | 8h   |
| TWSE/TPEx/MOPS rate-limit wrapper                                     | Codex | 3h   |
| 失敗通知分級 + dedupe + emergency fallback                            | Codex | 3h   |

### Day 6 — Claude Dashboard

| 工作                              | 主辦   | 估時 |
| --------------------------------- | ------ | ---- |
| Dashboard View1 下單面板 HTML/SSR | Claude | 3h   |
| Dashboard View2 監控 + 欄位反查   | Claude | 3h   |
| Auth middleware 復用              | Claude | 1h   |

### Day 7 — 整合測試 + 失敗路徑 dry-run

| 工作                                 | 主辦           | 估時 |
| ------------------------------------ | -------------- | ---- |
| 真實 cron 跑一輪 L0(jcv-dev)         | Claude + Codex | 2h   |
| 故意打壞 source 跑 L1/L2/L3 確認降級 | Claude + Codex | 4h   |
| Emergency carryover 模擬             | Claude + Codex | 2h   |

### Day 8 — Mutual QA + ship

| 工作                               | 主辦   | 估時 |
| ---------------------------------- | ------ | ---- |
| Codex 對抗式 review 跑 ≥ 10/10/10  | Codex  | 3h   |
| Claude 對抗式 review 跑 ≥ 10/10/10 | Claude | 3h   |
| 修盲點 + 第二輪 LGTM               | 雙方   | 2h   |
| PR merge + 觀察首輪 cron           | 雙方   | 2h   |

**預計 8 天**(v0.1 6 天偏樂觀 — 失敗路徑跟異常回退是真慢點,Codex Round 1 抓對)。

---

## 12. 退件條件

### 12.1 硬退件(→ L4 / BLOCK)

- 核心欄位空值
- `snapshot_age > 6h`
- 方向性衝突未解
- `signal_score` 計算輸入缺
- spec_version 無法 pin
- universe_version 不對齊 tracking-universe.md
- Quality Gate 破界(且非 group catalyst)
- **trade-decision 獨立 gate 全檔 fail**(Codex 升級項 #5)

### 12.2 軟退件(→ REVISION + issue)

- 非核心欄位缺
- tolerance 內衝突
- `val_confidence` < 70

### 12.3 引用紀律

- cron 引用報告必須逐句標 `source` + `quote`
- 自推內容必須標 `level: D 級 AI 推論`
- report 講「N 檔」無 list → 不准自組

---

## 13. OPEN items 等 user 拍

| #   | 問題                                                                  | 我建議 default                                                                     |
| --- | --------------------------------------------------------------------- | ---------------------------------------------------------------------------------- |
| 1   | 第三段壓縮後保留什麼?                                                 | 「持倉概況」+「本週動作」並存,各 1.5 分                                            |
| 2   | Quality Gate 突變閾值                                                 | 先 2σ,跑 4 週後校                                                                  |
| 3   | tracking-universe 變更走 PR review?                                   | **要**                                                                             |
| 4   | 6/1 keynote 後重評觸發                                                | cron 自動 flag,user 手動決定                                                       |
| 5   | **第三段持倉資料源**(Codex 升級項 #6 + 我自擔心)                      | 接 `tracked-stocks-store` 既有 `general` portfolio,**跟追蹤股池分開**(追蹤 ≠ 持倉) |
| 6   | trade-decision 獨立 gate 閾值(snapshot 180min / conf 80 / 非空率 95%) | 先用,跑 4 週後校                                                                   |

回我「default 全用」或逐題改,我就動手做(Day 1 Claude 定 schema + spec + universe,Day 2 起 Codex 平行)。

---

## 14. Codex Round 1(歷史紀錄 · 已吃進 v0.2)

### 1) 自擔心點升降級

1. 升級 #1:`signal_score→action` 未定義,主菜直接無法出可執行建議。
2. 升級 #2:`tracking-universe.md` 到 `tracked-stocks-store` 無版本欄,cron 可能讀到半更新清單。
3. 升級 #3:`Wed` 13:35～14:00 無延遲機制,缺 fallback 時播音會斷流。
4. 降級 #4:4 檔同族同向可先用群組欄位緩衝,避免一刀封禁。
5. 升級 #5:資料滯後仍輸出加碼是硬風險,`trade-decision` 需獨立 gate。
6. 升級 #6:第三段未接實持倉來源,仍可能誤導盤面。

### 2) 未列的盲點(均 conf ≥ 4)

1. `docs/podcast/YYYY-MM-DD/` 缺 `trade-decision.md`(`trade_action/entry/exit/confidence`)。
2. `run.log.jsonl` 缺 `run_id/attempt_id`;同日重跑會混淆採用版。
3. `.tmp/server-health/podcast-cron-latest.json` 無 `max_age_sec`,重啟後可能顯示過期成功。
4. `7.2 dedupe key` 用週粒度 `YYYYww`,週內不同 `failure_signature` 被吞,會掩蓋惡化。
5. `draft.md` 只標 `READY_FOR_USER_POLISH`,未綁 `run.level` 與 `gate_blocked`,L3/L4 可能誤示有效。
6. `Minimal dashboard` 對外 IP route 無 auth,且 `run.log` 不可反查欄位級壞點。

### 3) 最致命

缺交易決策層:首週 MVP 仍是口播工廠,`trade-decision.md` 空缺會直接使核心價值無法落地。

### 4) §10 派工切片雷點

`cron 主腳本`、`wrapper`、`store sync` 同時屬高耦合鏈;6h+3h+2h 併由同一主辦,會在接口未先定義下卡整合期。

### 5) 6 天工期

偏樂觀。最慢段不是實作時長,而是失敗路徑與異常回退;實際 7~8 天機率高。

---

## 15. 變更紀錄

- 2026-05-29 v0.1:初版
- 2026-05-29 v0.2:吃完 Codex Round 1 對抗式 review,11 項結構修正(主從修正 / trade-decision 層 / schema 接口 / run_id + attempt_id / dedupe key day 粒度 / Quality Gate group-aware / cron 延遲 fallback / Dashboard auth + max_age_sec + 欄位反查 / draft.md STATUS 綁 level / 工期 6→8 天 / 派工先定 schema)
- 2026-10-15:§4.2/§4.3 `attempt_id` 序號改為至少兩位、無上限(對齊 `pad2` 實作與兩份 schema);重跑遞增範圍更正為同一個 `run_id` 內(#1068)
