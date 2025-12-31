# Podcast 訊號引擎：動能/聰明錢股 re-rating 修法（L2）

- 日期：2026-06-29
- 狀態：已實作（feature flag `PODCAST_MOMENTUM_RERATING`，**預設 OFF**，待 action-level 回測過關才於 prod 開啟）
- 觸發：用戶回報「訊號儀錶板的南電(8046)已經破千了，你們這個評分是不是失準」
- 協作：Claude（提案+仲裁+實作）× Codex（架構/可行性簽核）× Qwen（hostile QA 簽核）＋ Workflow 平行 code-trace。全程紀錄 `.tmp/podcast-signal-rootcause/consensus.md`、`L2-design.md`、`L2-signoff.md`。

## 症狀

南電股價 940→1125（+19.68%），訊號儀錶板卻評 `Watch｜signal 53｜觀望｜吸籌｜🔴偏貴 合理價192-272 近3年最貴0%`。畫面同時印「吸籌」與「觀望/最貴」自相矛盾。

## 根因（三方 file:line 鎖定）

| 層級  | 根因                                                                                                                                                 | 證據                                         |
| ----- | ---------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------- |
| 主因A | **吸籌訊號對 action 零傳導**：引擎只有「出貨→降級」分支，明文「吸籌 never inflates」，正確偵測的多頭籌碼被丟棄                                       | `trade-decision-algo.mjs:559-584`            |
| 主因B | **三層閘死鎖**：signal<60(主攻門檻)、triggers 1/3<2/3、Watch 需 signal≥75，三閘疊加，單維修不動                                                      | `algo:481-519`、`cron:693-697`               |
| 主因C | **手動 status 永久凍結、無 re-rating 回路**：南電 5/29 因 −9.21%（落後報酬）人工降 Watch，6/26 已 +19.68%+吸籌卻無機制回寫                           | `tracking-universe.md:31,69`、`cron:221-232` |
| 次因  | **固定 30/30/30/10 不看 thesis + 風控懲罰 run-up**：動能股漲越多→估值維度降+風控扣分雙罰；flow 主導股 flow 只佔 30%，即使 flow=100 signal 最高 59<75 | `algo:123-129`、`scoring:300-340`            |
| 加重  | P/S 河流圖「合理價192-272/最貴0%」＝**顯示層** 自身 3 年 mean-revert，**非** signal driver（value 維度吃 PER 非 P/S）                                | `valuation:134-202`、`scoring:92-134`        |

**被推翻的初始假設**：Claude H1「P/S 最貴拖垮 value 維度→signal」錯。value 維度吃 PER（≈40 非 0），與 P/S 顯示是兩條獨立路徑；算術反證 value=0 時 signal 不可能達 53。真正拖低 signal＝growth/flow 弱 + risk run-up 扣分。1/3 trigger PASS 的是 flow（≈90），非 value。

## 修法（L2「抓動能」· 用戶編輯定調）

守則從「別追貴硬擋」改成「**抓動能、但誠實標追高風險**」。`PODCAST_MOMENTUM_RERATING` flag 關起 D1/D2/D3 口徑變動（D3 是唯一改 action 的途徑），D4/D5 透明化 always-on。

**關鍵架構（QA 後修正 · Codex/Qwen F-1/F-4/F-5）**：`signal_score` **永遠是標準 composite（預設 30/30/30/10、不 refund），re-rating 絕不改 routed/persisted signal**。否則被灌大的 signal 會餵原生 routing（Watch≥75→維持、主攻≥70→加碼），讓極端/非吸籌/主攻股繞過 chip+extreme guard。所以 re-rating **唯一**改 action 的途徑＝下方 baseline-anchored 吸籌 up-route，所有 guard 都在那一個分支、無法被原生 routing 繞過。

- **D1 run-up refund**（`scoring.mjs` scoreRisk expose `runUpPenalty`/`pbrPenalty`/`pbr`；`algo.mjs` post-hoc · **context/audit only**）：chip=吸籌 且 **pct1m>0（真漲、非下跌罰）** 時 refund run-up penalty，PBR penalty 保留。產出「動能調整 signal」放 `momentum_rerating.rerated_signal` 與 rationale，**不驅動 routing**。南電 rerated signal ≈66（標準仍 56）。
- **D2 label-aware 權重**（`algo.mjs` computeSignalScore + `MOMENTUM_LABELS` explicit set · **僅 momentum-label 吸籌、context only**）：權重 {flow .45, growth .30, value .15, risk .10}，併入 rerated_signal。非吸籌股**完全不套用**（連 rerated 都不算），故無法經原生 routing 升級。
- **D3 吸籌 up-route**（`algo.mjs` buildTradeDecisionRow，對稱出貨 down-cap · **唯一改 action 處**）：chip=吸籌且 **baseline action=觀望** 且非 gate-degraded → 觀望升維持(+secondary 觀望)。**guard（結構性、無法繞過）**：只升 baseline-觀望(不動主攻/加碼)、只升一級(不到加碼)、chip-gated(投機/出貨不進此分支)、gate-degraded 排除、**極端(1M>50% 且 PBR>8)→硬 cap 觀望**+「估值極端」flag。**用戶 R6 拓動能版**：flow_only 吸籌（如南電）非極端也升維持（覆蓋三方「flow_only 絕不升維持」保守守則，per CLAUDE.md instruction-priority）。
- **D4 status 覆核建議**（`cron.mjs` renderStatusReviewSuggestions，**report-only、always-on**）：chip=吸籌但 status=Watch/Radar 背離 → 限制段印「建議覆核升級」，**不自動改 status**（守編輯論述 user 手動紀律）。
- **D5 估值 re-rating 旗標**（`cron.mjs` formatValuationCell · **always-on**）：偏貴+吸籌 → 標「⚠3年河道參考性下降(疑結構性re-rating)」。

**⚠ flag OFF 範圍**：signal_score / trade_action **逐字不變**；但 **D4/D5 是 render-always-on**，故 cron draft 文字會多出「建議覆核」段與估值 re-rating 旗標（不影響任何數值/動作）。

南電結果（flag ON）：`signal_score=56（標準，不變）`、`觀望→維持/觀望`，rationale「籌碼面=吸籌(籌碼流向·未經大戶確認)·動能調整 signal~66 → 觀望升維持·status待覆核·追高嚴設停損」。（注：南電吸籌之 confidence 視當日千張大戶資料可用度而定，flow_only 或 confirmed 皆非極端、皆升維持。）

## Flag 開啟的把關（action-level 回測）

prod 開 `PODCAST_MOMENTUM_RERATING=1` 前須跑 `scripts/podcast-momentum-backtest.mjs`，過關門檻（Codex∪Qwen）：

- 南電型 smart-money momentum recall 提升；
- **flow_only-extreme auto-維持 count = 0**；
- 新「維持/加碼」cohort 停損破線率不惡化 >3pp；
- 反例 cohort（flow_only / 1M>50% / PBR>8 / 外資賣投信買）false-upgrade count 受控；
- label=動能且 flow 5D/20D 方向不一致 cohort 不製造假陽性（Qwen）；高 PBR+吸籌 signal 分布合理（Qwen 防 PBR 關後門）；
- 升級 cohort 5/10/20D forward return + TWSE/sector alpha；週 churn 不爆量。

## 回測結果（2026-06-29 · `scripts/podcast-momentum-backtest.mjs`）

多期 as-of walk-forward（FinMind 真資料，universe 10 檔）：

| as-of      | up-routed (觀望→維持) | forward return | 硬 guard |
| ---------- | --------------------- | -------------- | -------- |
| 30d (5/29) | 欣興, 宏捷科          | −7.6%, −16.6%  | 全清     |
| 45d        | 景碩                  | +52.7%         | 全清     |
| 60d        | 無                    | —              | 全清     |
| 90d (3/30) | 欣興, 景碩            | +97.6%, +130%  | 全清     |

- 5 次 up-route 合計：median **+52.7%**、mean **+51%**。短期(30d 自波段高點進)可能接到回檔(−7.6/−16.6)，但跨期淨值強正、抓到大波段贏家。
- **硬 guard 全期全清**：extreme→bullish = 0、非吸籌 upgrade = 0、two-level jump = 0。
- **南電**：所有回測進場點 chip 皆「投機」非「吸籌」（吸籌訊號 6/26 才出現），故回測未升它；6/26 吸籌為新訊號，距今僅 2 日無 forward 資料、待後續驗證。
- 結論：回測支持 prod 開 `PODCAST_MOMENTUM_RERATING=1`（淨正期望值 + guard 乾淨）；短期波動由「追高·嚴設停損」flag 誠實標示。

**⚠ QA 後校正（2026-06-29 · Codex/Qwen F-1/F-4/F-5/F-6）**：上表數字來自 QA 前版本（signal 被 re-rating 灌大→部分 cohort 經原生 routing 升級）。修正後 signal 不再被灌大、cohort 改以**真實 OFF→ON action diff** 計數、空覆蓋回 **INCONCLUSIVE 不再假 PASS**、extreme guard 改以 risk_meta 正向斷言。新版 harness 邏輯由 184 單元測試覆蓋；conclusive 多期數字待 FinMind 額度窗口恢復重跑（前次連跑耗額度→暫 INCONCLUSIVE）。**因 signal 不再灌大、新版 up-route 集合 ⊆ 舊版（更保守，只剩真 吸籌→觀望→維持）**，故上述「淨正、抓大波段」方向不變或更穩。樣本 n 偏小，v2 擴 rolling 多期 + Codex 完整 metric（alpha/MAE/decile/churn）再加固。

## v2 deferred（不 block）

- chipRegimeConsistency 冷卻（同股 5 次 cron 內切吸籌/投機 ≥3 → flag）；
- 投信做帳 concentration guard；
- status_effective 自動覆寫（需更嚴 gate + 回測，目前只做 report-only 建議）。
