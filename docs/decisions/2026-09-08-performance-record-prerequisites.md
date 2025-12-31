# 績效紀錄 producer（PR-B）前置條件與待裁決 — 為什麼 numeric MDD／對比大盤現在做不出來

- **日期**：2026-09-08(Tue)
- **狀態**：**Adopted（2026-09-08 裁決選項 2；2026-09-11(Fri) 追加裁決：選項 1 疊在 2 上）**——選項 2 的欄位級契約在 [2026-09-09-holdings-price-index](2026-09-09-holdings-price-index.md)（HPI 照做不停）；選項 1（owner funding ledger + certified total-return lane，讓原名「最大回撤」「對比大盤」日後可回歸）另開契約，見 §5。本檔保留為前置與選項脈絡。
- **上游**：`docs/decisions/2026-08-21-mdd-cash-flow-adjusted-basis.md`（TWR canonical）、`docs/decisions/2026-09-08-performance-basis-class-closure.md` §4（硬要求＋未決問題）。共識全文：`.tmp/mdd-twr-class/discussion.md` Round 3／15／16／17／18（不進 git；本檔是它的固化摘要）。
- **範圍**：只記「要讓最大回撤／對比大盤回到可信數字，還缺什麼」與「三種產品選項各自的工程量」。不是實作契約。

---

## 1. 已收斂的方向（Codex R15 簽、R17 維持）

- 順序：shadow producer（獨立 keyspace、只產 `candidate|rejected`、永遠沒有 `certified`）→ reader admission（fail-closed，可先 merge）→ LOCK → UI；backfill 最後且可明文不做。
- promote 才寫 canonical，走 CAS；threshold = z-score 21 valuations + 20 linked returns、MDD 7 + 6；activation 看 promote readback，不看日曆。
- corporate action 用 applicability-aware 雙源（C'）：TWSE equity＝TWSE 官方＋FinMind；TPEx equity＝TPEx 官方＋FinMind；ETF split/reverse＝TWSE `TWTC9U`+`TWTCAU`（TPEx 對應表）＋FinMind；warrant＝MOPS 基本資料彙總表 + 到期結算價格彙總表 + 履約條件調整公告。任一 applicable family 無 certificate → 當日 rejection。
- 權證到期 ≠ 歸零：last trading day 後 → settlement receivable（accrued income）→ cash；官方結算為 0 才歸零（return，不是 flow）；條款不全 → `warrant_terms_unsupported`。
- `inputHash = SHA-256(UTF-8(JCS(envelope)))`，16 個 top-level key（R15 §15.4），nested row shape／排序鍵／decimal scale 必 inline 進契約（不得引用 .tmp）。

## 2. 現在做不出來的硬前置（Codex R17）— 各自擋在哪一層：`[candidate]` 沒解就不會有 shadow candidate；`[archive]` 擋 B3 封存；`[promote]` 擋 promote／reader activation

1. `[candidate]` **逐檔價格證據不存在**：canonical snapshot 只存 aggregate `pricing`（`api/cron/snapshot-portfolios.js:317-337,447-465`）、`trackedStocks` 只有 `{code,name,type}`（`api/_lib/tracked-stocks.js:44-54`）、portfolio-state 沒有 quote artifact（`api/_lib/daily-snapshot.js:19-25`）。→ 需先改 quote producer **prospectively** 持久化 per-code `{close, asOf, basis, source, sourceRecordHash}` 並納入 exact-date manifest；歷史天數無法回補。
2. `[candidate]` **owner funding／cash／accrued income ledger 不存在**（§4 產品問題）。
3. `[candidate]` daily return 公式必依 `ownerFlowTiming` 分支（EOD `(W_t−F_t)/W_{t−1}−1`；BOD `W_t/(W_{t−1}+F_t)−1`；actual = sub-period geometric link），policy 未定 → builder 只能回 policy rejection。
4. `[candidate]` record／rejection schema：`{kind, inputHash, recordHash, payload}` exact XOR；`recordHash` 的 projection 排除自身與 telemetry；**`prevPerformanceHash` 到底綁 predecessor 的 `recordHash` 還是 `inputHash` 尚未定**（上游 §4.1 寫 `inputHash`、欄位名卻叫 performance；Codex R17 §17.4 要求選定並以 mutation 釘住）；reason 分三個 namespace（daily rejection / storage conflict receipt / promote gate）並定 precedence（structural input → price → currency → predecessor → trade reconcile → instrument/corporate action → wealth/policy）。
5. `[candidate→promote]` state machine：immutable observations + immutable stale markers + CAS head；revision → stale marker → 唯一 `planHash` → 新 generation 升序寫 → readback → CAS 切 head；舊 generation 不覆蓋；週末 storage vintage 不重算交易日 observation；benchmark 也按 `(previousDate, asOf)` economic period 去重。
6. `[candidate]` systemd：`Wants=`+`After=jcv-daily-snapshot.service`（`After=` 單獨不 pull in）+ bounded retry + typed run receipt；portfolio set 固定為 exact-date manifest 的 `portfolios`；unit 計數要分 timer／unit file。
7. `[candidate·archive]` portfolioId／path authority：shadow／archive store 必 exact active-portfolio allowlist，拒 `/`、`..`、alias ambiguity（現 prefix helper 直接拼 key：`api/_lib/snapshot-portfolio-state-store.js:14-19,37-42`）。
8. `[candidate]` trade log：ingest receipt-bound `entryId`（`tradeParseUtils.js:494-530` 的 `id/loggedAt` 是 apply-time）、`priceSource` 標記（`:312-368` 的 close fallback）；legacy rows → `trade_log_identity_uncertified`；空陣列不是 no-trade certificate。
9. `[candidate→promote]` 三支 adapter（TPEx corporate action、ETF split、warrant master/settlement）各自 schema fingerprint + range-echo live witness；第一版只 cert 已 live 證的 family，其餘 `unsupported`。
10. `[archive]` B3 input 封存：policy ID `performance.inputs_archive`、`storage-dates/{YYYY-MM-DD}/` 用 storageDate、manifest exact shape（source generation/etag+sha256、destination sha256、completeness、`manifestHash` 排除自身）、conditional-create（現 `prefix-store` 只有 unconditional write，底層 `gcsWriteIfGeneration` 可用）、鐵律 8 三層 GO（static → replay → canary 一 portfolio×一日 → 擴批）+ execution charter + 成本量化。portfolio-state cold retention 90 天：`2026-07-17(Fri)` 的輸入約 `2026-10-15(Thu)` 起被 purge。
11. `[promote]` promote replay 至少涵蓋：per-code evidence 缺／非正／asOf mismatch；flow 在選定 timing 下單筆／多筆；accrual recognition→payment；fee/tax gross/net；TPEx family gap；ETF split／reverse；warrant unsupported；duplicate id 同／異 content；currency mismatch；predecessor missing／stale／policy／calcVersion mismatch；same-input no-op／different-input conflict；兩 writer CAS collision；rebuild 中斷／resume；週末 holdings 改動不改週五；benchmark missing／raw basis／period mismatch；manifest partial／purge race；cross-owner／path traversal／auth-before-I/O。byte-equivalence 斷言固定為 `JCS(canonical.performance) === JCS(shadow.performancePayload)`。

## 3. 為什麼現在停（而不是繼續寫契約）

上面 11 條的工程量與 §4 的答案綁死：選 3 時它們全是無 consumer 的成本；選 2 可省掉 ledger（2、3）但其餘照做；選 1 全做。決定前先寫欄位級契約＝替沒開的會簽字（memory `feedback_dont_embed_next_case_contract_in_this_case_decision`）。

## 4. 待用戶裁決（三選一；不替用戶選）

> **2026-09-08(Tue) 已裁決：選項 2**（另名 price-return 指標，無新輸入）。欄位級契約見 [2026-09-09-holdings-price-index](2026-09-09-holdings-price-index.md)；本節表格保留為裁決時的選項脈絡。

| 選項                         | 使用者要做的事                                           | 工程量（Codex R17 §17.10）                                                                                                                         | 結果                                                                                                   |
| ---------------------------- | -------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------ |
| 1 · 提供入出金紀錄＋期初現金 | 新資料輸入（日期、金額、方向；期初現金；之後每次入出金） | **最大**：ledger domain/schema/API/UI/auth/CAS/audit、opening balance、accrual、多幣別、fee/tax、trade reconcile、修訂 lineage；加 §2 全部         | 原名「最大回撤」「對比大盤」回到 certified total-return 數字（累積 ≥21 個交易日後）                    |
| 2 · 另名 price-return 指標   | 無新輸入                                                 | **中**：另一份 decision 定指標名稱／權重／股息與 corporate action 處理／benchmark basis／LOCK；§2 除 2、3 外照做（含 per-code evidence、adapters） | 新卡片（例：「持股價格回撤」「持股 vs 大盤（不含股息）」）；**不得**叫最大回撤／對比大盤（08-21 禁止） |
| 3 · 維持暫不可用             | 無                                                       | **最小**：全部停；只保留 #1097 containment                                                                                                         | 兩張卡永久「暫不可用」；§2 的 adapters／archive／producer 不做（避免 sunk cost）                       |

裁決後：選 1／2 → 開 PR-B decision（欄位級契約）並先做 §2.1 quote evidence + §2.10 封存的三層 GO；選 3 → 本檔改 Adopted（no numeric），關 #1098 以外的 PR-B 追蹤。

## 5. 2026-09-11 追加裁決：選項 1 疊在選項 2 上

- **不是取代**：HPI（選項 2）的 PR-HPI-1..3 照原契約推進；本節新增的是**第二條 lane**——owner funding ledger（§2 item 2）＋ certified total-return 績效紀錄（§2 其餘項），目標是讓 generic「最大回撤」「對比大盤」在 total-return 口徑下回歸；HPI 的「持股價格回撤」「持股 vs 大盤（價格）」與之並存、各自揭露 basis，不互相冒充（class-closure decision §1.5）。
- **共用不重做**：§2 item 1 的逐檔價格證據由 HPI-1 的 holdings evidence store + evidence-first close collector（#1125）提供；total-return lane 只加 ledger、accrued income／corporate-action certificate 與 flow 政策，不另開第二套 evidence。
- **順序**：(1) 入出金 ledger 產品 spec（`docs/specs/`，spec-preflight 已跑；client `funding-v1` + checkpoint `funding.json`；Codex 對詰後進 git）→ (2) total-return lane 的欄位級 decision（依 §2 逐項定案，含 R17 blocker；自己的對詰輪）→ (3) ledger 輸入 UI（LOG／trade LOCK 先落地）→ (4) §2.10 input 封存三層 GO → (5) shadow runner（沿用 HPI 的 generations + CAS head + systemd 模式）→ (6) B2a reader admission → (7) B2b LOCK→UI。
- **跨 session 協調**：HPI 由另一個 session 負責（worktree `hpi-2/2b/3/3b/3c/3d`）；本 lane 不改 HPI 的 keyspace／runner／decision，共用檔（`api/_lib/holdings-evidence-store.js`、`api/_lib/daily-snapshot.js` 欄位 registry、`src/constants.js` suffix registry）改動前先在 shared doc 協調 PR 順序。
