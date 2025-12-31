# 全域單例 store 的邊界是 primary-owner，不是 portfolio scope；`/api/report` 留著加閘門

- 日期：2026-07-30
- 狀態：⭐ authority
- 關聯：B1 A-#10 / A-#18 / A-#194 · issue #900 · 前作 `2026-07-29-trust-boundary-paths.md`
- 推翻：#900 comment 的「`api/report.js` 是死路由，應刪不應 guard」

## 決議

1. `api/brain.js` 與 `api/report.js` 一律改掛 `withPrimaryAccountOwnerAuth`（`api/_lib/primary-account-auth.js`）。
2. **不刪 `api/report.js`。** 它是週報 podcast 素材入口（owner 2026-07-30 明講用途）。
3. 邊界語意固定為 **primary-owner / operator**，不是 portfolio scope。
4. 一支靜態 gate `check:primary-account-store` 守住「哪些 route 可以碰單例 store、碰了要不要掛閘門」，已接 `verify:local:static` 並註冊進 `check:fidelity-skips` 的 meta-gate（不能靠改一行 package.json 拿掉）。

## 為什麼不是 portfolio scope

brain / holdings / events / analysis-history 四個 store 都是**全域單例**：`readBrainWithMeta()` 不吃參數，key 是 flat 的 `strategy-brain.json` / `events.json` / `holdings.json`。硬包 `requirePortfolio(req, portfolioId)` 等於發明一個 store 根本沒有的 scope——這是 #900 已經記在案的補正。

真正的所有權事實寫在 `PORTFOLIO_POLICIES.me.owner === 'xiaokui'`（`api/_lib/portfolio-policy.js`）。所以閘門問的是「你是不是 primary account 的主人」，而不是「你要哪個 portfolio」。

## 三種 credential 的處置（跟 `withOperatorApiAuth` 不同型）

| credential                            | 結果    | 理由                                                                                                                          |
| ------------------------------------- | ------- | ----------------------------------------------------------------------------------------------------------------------------- |
| bridge operator token                 | 200     | on-box 自呼叫（`api/cron/snapshot-portfolios.js` 的 `buildInternalAuthHeaders()` 送的就是它）；也是週報素材唯一能被抓到的路徑 |
| signed claim = `me` 的 owner 或 admin | 200     | 資料主人                                                                                                                      |
| cron-only `CRON_SECRET`               | **403** | authenticated 不等於 entitled。cron 有自己的端點，不需要讀 primary dossier                                                    |
| 其他 signed claim（第二個 principal） | **403** | 這就是 A-#10 / A-#18 / A-#194 的洞                                                                                            |

`withOperatorApiAuth` **不是**同一個形狀：它連 signed claim 都拒（403），而這裡必須放行 owner 的 claim。所以是新的 wrapper，不是既有 middleware 的參數。（Qwen 在敵對輪指出 Claude 原本說「跟 withOperatorApiAuth 同型」是錯的，此處採納。）

## 為什麼 `/api/report` 留著

#900 的 deletion test 結論（repo 內零 caller）**事實正確但推論錯誤**——它把「程式碼沒有呼叫」等同「沒有人用」。這支的用途是 owner 手動當 podcast 素材，那種用法 grep 永遠掃不到。

刪它的代價與留它的代價實測過：

- **對外本來就進不來**：`http://34.80.207.76/api/report` → 308 → `https://34-80-207-76.sslip.io/api/report` → **401（nginx Basic，擋在 handler 之前）**。所以加閘門不會弄壞任何還在跑的流程。
- **留著的殘餘風險為零**：閘門之後只剩 owner claim 與 operator token 兩條路徑，兩條都在 box 內。

也就是說刪除是**移掉一個產品面**去關一個閘門已經關掉的洞。

## 已知缺口（不在本次 scope）

`api/report.js:225` 用 `new Date().toLocaleDateString('zh-TW')` 印「生成日期」，**全頁沒有任何「資料截至哪一天」的宣告**。以它當 podcast 素材會把上一交易日的數字講成今天的——違反盤後新鮮度契約 R3 / R5 / R6（`2026-06-14-post-close-data-freshness-contract.md`）。

修法形狀（鐵律 15：確定性重複流程進 runner）：素材產出前先驗「完整交易日 / 每檔有價 / 報酬基準已除權息還原」，任一不過就不產檔並說明缺什麼；過了才寫進 podcast 素材目錄，且第一行強制標「截至 X/XX」。**尚未實作**，owner 指示等 B1 收完再做。

## Gate

`npm run check:primary-account-store` — 兩顆 mutation tooth 驗過：把任一 guarded route 退回 `withApiAuth` 會紅、把 `api/report.js` 刪掉也會紅（「必須有閘門」與「必須存在」兩側都有 witness）。runtime 語意由 `tests/api/brain-primary-account-auth.test.js` 與 `tests/api/report-primary-account-auth.test.js` 守，斷言 403 的 **body exact key set** 而不只是 status code（#919 的教訓：只驗 status 對「回 403 但照樣夾資料」沒牙）。
