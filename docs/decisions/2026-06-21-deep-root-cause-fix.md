# 2026-06-21 · Deep root-cause fix — stop trimming leaves, install enforcement gates

狀態：✅ 決議 · 執行中（ROOT A shipped first）

## 背景

R1–R7 深掃迴圈跑了 7 輪、開了 40+ PR，每輪找到的 bug 數從 47→31→17→17→9→9→7，**收斂到 7 但不到 0**——因為**同一個 root class 在新的 surface 一直復發**。用戶點破：「大樹生病了，你們瘋狂修剪樹葉，卻沒從樹根下手。」

於是執行嚴格 7 階段（缺一不可）：

1. 回顧（為何 leaf-trimming）
2. 三方各自深掃（Claude 結構/對齊 · Codex impl-reality · Qwen hostile-honesty）
3. 比對三份清單的同/異
4. 討論為何不同（lens = 不同問題 = 不同盲區）
5. 交叉驗證（各自用對方視角驗 + 再挖）
6. 根因合併
7. 一次修好：**canonical primitive + enforcement gate**，讓整個 class 無法復發

## 三方深掃 + 交叉驗證的關鍵產出

- Codex（impl-reality，跑 Node 重現）→ 5 roots，並抓到**測試在鎖死 bug**（`finmind-cross-source.test.js:82-90` 鎖 `missing→0`）。
- Qwen（hostile-honesty，fan-out 6 sub-agent）→ 67 findings / 7 roots：null-as-zero（200+ 站）、local-tz（71 站）、AI-prompt fabrication、missing-as-zero 視覺混淆、unit、calendar-vs-trading-day、F48 twse-holidays 寫死 2026 的 time-bomb。
- Claude（structural）→ cron≠live 漂移、dual-revenue 同 prompt、單一交易日聚合漏洞（連我自己 R6-B 的修法都還有邊）。
- **交叉驗證殺掉 Qwen 的過度宣稱**：F61「1000× → AI 看到 $2.8M」是假的（×1000 在百分比集中度裡會抵消）、F33 PER<12 有 `per>0` guard、streak「外資連0買」被 `days!==0` filter 掉、addDays 在 5 個時區 by-luck 正確。Qwen 反向確認 Codex 全部 5 條為真 + 再挖到 2 條（stale failedCodes 寫進 storage、toast 假 9/10）。

## 根因之根（root of roots）

> **Canonical primitive 早就存在，只是沒被「強制」。而且有些測試在反向鎖死爛行為。**
> 這就是每一輪都重新發現同一批 class 的機制。

## 六大樹根（cross-verified）

| Root                              | 內容                                                                                                                                          | Canonical primitive                                                               | Enforcement gate                                             |
| --------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------- | ------------------------------------------------------------ |
| **A** null/missing-as-zero ★      | `Number(x)\|\|0` 把缺資料變真 0（portfolio→$0、停牌→flat、缺融資→假 −100%、AI prompt 捏造）                                                   | `toNullableNumber` / `toFiniteNumber`（已存在）                                   | **ESLint `no-missing-as-zero`（error）** + 反轉鎖 bug 的測試 |
| **B** 無單一 market-data 組裝     | cron≠live、overlay rescue 後沒 reconcile failedCodes（假部分失敗 + 寫進 storage）、chips includePriceSanity 漂移、daily-report cron TWSE-only | `buildOfficialCloseQuotes` 回 `{quotes, failedCodes(reconciled)}`                 | integration（rescued→success）+ cron/live parity test        |
| **C** 無強制 canonical as-of/time | HoldingsTable start/end 時區分歧、freshness marker 漏、calendar-vs-trading-day、twse-holidays 寫死 2026                                       | `formatTaipeiDate` / `resolveLastTradingDay` / `tradingDaysSince` / `<AsOfLabel>` | ESLint 禁 local-tz Date 方法於 display                       |
| **D** units / sign                | stopLossDistance 硬寫 `+` → 「+-5.9%」、sign/zero 慣例分裂                                                                                    | sign-aware formatter                                                              | lint 硬寫 `+${` + 測試                                       |
| **E** overlay / a11y / mobile     | drawer 沒 OverlayPortal、focus-trap 缺、ResearchPanel 375px                                                                                   | OverlayPortal register + max-height                                               | fidelity test                                                |
| **F** parallel route-shell 漂移   | persistRouteField 在 stale closure 上算 updater → batch 掉資料（cold-backup App.routes.jsx，非 live main.jsx）                                | 停用可寫 cold-backup 或集中 setter                                                | batching test                                                |

## ROOT A 已 ship（本決議第一個 gate）

- `eslint-rules/no-missing-as-zero.js`：禁 `Number(x)||0` / `parseFloat(x)||0` / `parseInt(x)||0` / `Number(x)??0`。`error` 等級（warn 在 `npm run lint` 不擋 CI，無牙）。
- `scripts/grandfather-no-missing-as-zero.mjs`：把現存 136 處（src/{components,hooks,pages,lib}）加 grandfather disable，CI 保持綠；`grep grandfathered/2026-06-21` = 遷移 backlog。
- `tests/lib/eslint-no-missing-as-zero.test.js`：跑真實 `eslint.config.js` 驗 gate 有牙（即使日後改 config 也擋）。
- 真修兩片葉子（不只 gate）：
  - F11 `DailyHitRateChart`：null 命中率 → 灰「無資料」bar + 排除出平均（不再把 60% 拉成 35%）。
  - `finmind-cross-source`：balance 缺值 → null（買賣超仍 0）→ `aggregateMarginChangePct` 的既有 null-guard 生效，不再捏造「融資崩塌 −100%」；**反轉**原本鎖 `missing→0` 的測試 + 加回歸測試。

## 治理原則（往後所有 root 沿用）

- 每個 root 的修法 = **canonical primitive（多半已存在）+ 一個會擋 CI 的 enforcement gate**，讓 class 無法在新 surface 復發。
- 既存實例 grandfather + 漸進遷移（greppable backlog），不一次改爛 200 站。
- 反向鎖 bug 的測試一律反轉並補回歸測試。
- 每個 root 一條 PR，三方互評 10/10。先後序：A → B → C → F/D/E。
