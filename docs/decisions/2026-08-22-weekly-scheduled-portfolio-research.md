# 組合研究改為週五收盤後排程觸發

- 日期：2026-08-22
- 狀態：**方向與三個岔路皆由 owner 裁定，實作分階段進行**
- 取代：無。承接 `docs/specs/2026-04-18-portfolio-dashboard-sa.md` §214 一直未實作的週末節奏
- 相關：[2026-07-30-primary-account-singleton-boundary](2026-07-30-primary-account-singleton-boundary.md)（`/api/research` 的 auth 邊界）、[2026-06-14-post-close-data-freshness-contract](2026-06-14-post-close-data-freshness-contract.md)（R1-R6）

---

## 1. 裁示

owner 2026-08-22：「我想改成被動的，就是週五的收盤分析後，系統會緊接著做研究。」

起因是 audit 的 P3：`/api/research` 的 reader/writer contract 過寬，cron-only 憑證讀得到全域研究 corpus。原本的選項是收權。owner 選擇改設計而非收權——**讓 cron 成為正當的寫入者**，那個「機器憑證不該寫」的前提就消失了。

## 2. 這不是新發明

SA 早就設計過週節奏，只是沒實作：

- §156 `| Research | 全組合研究 | 哪些持股需要更深研究與策略輸出？ |`
- §191-192 「研究頁不是另一份 daily report」「應聚焦較慢、較深、較可保存的研究輸出」
- §214 `| 週末 | Weekly PDF | 每週整合持倉研究與變化的正式輸出，可供分享與 review |`

排程觸發正是「較慢、較深、可保存」的實作方式；點擊觸發把它拉回 daily report 的節奏，與 SA 相反。

## 3. 現況查證（2026-08-22）

| 查了什麼 | 結果 |
| --- | --- |
| repo 內 `/api/research` 的前端呼叫者 | **零**。`src/components/research/` 已不存在（SA §460 記載刪除），無對應 hook，只剩 `src/lib/apiEndpoints.js:18` 的常數 |
| VM 上打它的 systemd unit | **零**。十支 curl unit 無一命中 |
| research corpus 的 key 空間 | `getResearchPrefix(scope)` 的 scope 實際用途是**股票代碼**（`api/research.js:664`），**沒有 per-portfolio 命名空間** |
| portfolio persona | 兩個：`我`（owner）與 `示範乙`（`src/lib/portfolioUtils.js:731`） |
| 研究輪數 | #989 已合，production 恢復為單股 3 輪、組合 Round 1 逐股 full scan |

**不因「repo 零 caller」推論「沒人用」。** `2026-07-30-primary-account-singleton-boundary.md` 記過同一個陷阱：`/api/report` 也是 repo 零 caller，實際用途是 owner 手動當 podcast 素材，grep 掃不到。owner 手動打 `/api/research` 的可能性從 repo 看不出來。

## 4. 設計

### 4.1 觸發時機

接在**週五 `jcv-collect-close` 成功之後**，不是另排一個固定鐘點。

理由是盤後鐵約 R1：今天沒有完整快照就不該產出。固定鐘點會在收盤資料還沒進來時空跑一輪，產出一份基於昨日價格卻標著今天的研究——正是 R3/R6 要擋的東西。

實作上以 collect-close 的 last-success marker 當前置條件，marker 的 `lastSuccessAt` 不是當日就跳過並記錄原因，不是靜默不跑。

### 4.2 執行方式

新增 `jcv-weekly-research` timer。**ExecStart 從第一天就走 `/var/www/app/current`**，並使用 `isMainModule()`（#1000）——不要再製造第七支卡在 v2 之前那棵樹的 unit（[2026-08-22-timer-fleet-stranded-on-pre-v2-tree](2026-08-22-timer-fleet-stranded-on-pre-v2-tree.md)）。

### 4.3 成本

#989 之後，組合研究 Round 1 是逐股 full scan，上限 20 檔＝最多 20 次 AI 呼叫，一週一次。固定週頻的可預期開銷，不是每次點擊的乘數。

真正要控的是**執行時間**：20 檔逐股分析要在 owner 錄 podcast 之前完成，且不與既有收盤 timer 互搶。

## 5. 三個岔路的裁定（owner 2026-08-22）

### Q1 跑誰的組合 → **兩個 persona 都跑**

research corpus 目前以股票代碼為 key、沒有 portfolio 維度，所以這個答案帶出一個
**前置工程**：先幫 corpus 加 portfolio 維度，否則同一檔股票的兩份研究會互相覆蓋。

意外的助力：`docs/podcast/tracking-universe.md` 的 frontmatter 已經有
`portfolio_id: podcast-h2-tracking`——tracking universe 本身就被建模成一個
portfolio。所以加上 portfolio 維度之後，它只是第三個 portfolio id，不需要特例。

實際要涵蓋的 id：`me`、`demoinsider`、`podcast-h2-tracking`。

### Q2 研究範圍 → **持股 ∪ podcast tracking universe**

涵蓋 owner 自己的部位與節目要講但未持有的標的。檔數上限與單輪執行時間要重估——
#989 之後組合 Round 1 是逐股 full scan，現行上限 20 檔；聯集後很可能超過，需要
決定是提高上限還是分批。

### Q3 產出物落點 → **寫 store，並讓 `/api/report` 讀得到**

順帶把 owner 一直記著的「`/api/report` 是 podcast 週報素材、但鏈沒接」接起來。

## 5.1 實作順序

1. **research corpus 加 portfolio 維度**（Q1 的前置）。動 key 空間，既有 artifact
   要有 migration 或相容讀取，是這條鏈裡風險最高的一步，單獨一個 PR。
2. **聯集 roster 解析**：把兩個 persona 的持股與 `tracking-universe.md` 的 roster
   合成待研究清單，並決定檔數上限／分批策略。
3. **`jcv-weekly-research` timer**：ExecStart 從第一天就走 `/var/www/app/current`
   並使用 `isMainModule()`，前置條件讀 collect-close 的 last-success marker。
4. **`/api/report` 讀研究產出**。

## 6. 不做什麼

- **不收 `/api/research` 的權**。方向改了之後那個前提消失；reader 側的寬鬆只有在第二個真實 principal 上線時才有意義，屆時 audit 自動升 P2。
- **不加 UI 觸發鈕**。SA §191-192 明確反對把研究拉回 daily report 節奏。
- **不在第 1 步（portfolio 維度）落地之前動 timer。** 先接 timer 只會讓兩個 persona 的研究在同一個 key 上互相覆蓋，而且是每週自動覆蓋一次。

## 6.1 研究日期與價格日的約束（2026-09-28 補，#1105）

`docs/decisions/2026-09-28-research-date-semantics.md` §4：第 3 步組研究請求時，部位價格要來自有日期的收盤快照並把快照日帶給研究，在那之前研究 prompt 的「部位價格截至日未知」標示不得拿掉；第 4 步 `/api/report` 讀研究產出時，沒有價格日就不得印 `priceAtResearch` 或 `stockSummaries[].stock` 的價格，研究報告的 `date` 是研究完成日、不是價格日。

## 7. Preflight

依 `2026-07-25-sa-sd-spec-preflight`：兩個必跑 probe 都跑了（persona 兩個；`src/hooks/useRoute*Page.js` 不存在，頁面清單改讀 `src/components/`）。`docs/specs` 與 `docs/plans` 已搜過，可引用的既有設計列在 §2。無 research 相關 mockup，故 §4 逐頁掃 mockup 這步無對象。
