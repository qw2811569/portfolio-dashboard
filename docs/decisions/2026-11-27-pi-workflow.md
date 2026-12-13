# Repo 派工：Pi 助理、Pi 執行者、Codex 審查

> 🜕 **被取代（僅限派工、審查與合併規則）**。見 [2026-12-14-workflow-md-supersedes-pi](./2026-12-14-workflow-md-supersedes-pi.md)。其餘契約與歷史證據保留。

- **定案**：2026-11-27，使用者裁示。
- **權威**：`/Volumes/JCV-Projects/tools/PI-WORKFLOW.md` 的「repo 派工順序」與「審查與合併的常設規則」優先於下方牴觸的舊敘述；其餘操作依第 1–5 點。正式機請求的傳遞以 `/Volumes/JCV-Projects/tools/prod-requests/README.md` 為準。

## 持倉看板的交付方式

- **派工（§1–2）**：助理（Pi 套 Claude）先複述需求、寫施工單，再用 `hc run … pi --provider openai-codex` 開執行者；助理不寫程式。執行者在獨立 worktree 施工、實跑測試，開含 `## Authorized scope` 的 PR，末行回 `DONE <PR 網址>`，不合併。施工單明寫禁止讀或印 `.env*`、token、金鑰，以及不得碰正式機。
- **審查（常設規則、§3）**：L1／L2 小改免 Codex 審查；L3 用 `codex exec -s read-only … </dev/null`，末行回 `VERDICT: <n> blocker, <n> major, <n> minor`。有 blocker／major 就交原執行者回修。第二輪仍有 blocker 就停下回報；只剩 major、沒有 blocker 就回修後自動進第三輪，不用先問。第三輪仍有 blocker／major 就停下交使用者決定。免 Codex 審查不免必要簽字；鐵律 17 由助理（Claude）讀最終 diff 簽字，不以 Codex 同模型審查替代。
- **審查紀錄（鐵律 12）**：執行者在 PR 內文按輪次逐條寫採納或駁回及理由，取代舊 `ready details`。`DONE <PR 網址>` 指向這份紀錄。
- **合併（常設規則、§4）**：GitHub Free 私有 repo 無法開分支保護，設定 ruleset 會回 `403`；不直推 main。助理合併前必須先 `gh pr update-branch <N>`；若 head 更新，跑 `npm run pr:ci -- --pr <N>` 並等完整 CI 全綠。同一最終 SHA 的必要 CI 檢查全數成功、必要簽字齊全後，L1／L2 小改不等 Codex 審查；L3 須在該 SHA 審到 0 blocker／0 major。符合條件才 `gh pr merge <N> --squash --match-head-commit <sha>`。不裝 main-safety，不用 `npm run pr:merge` 或舊 queue／batch 入口。權限被擋就交 PR 號與 head SHA 給 MacBook Home Assistant 代合。
- **main 紅燈（§4）**：暫停一般合併，直到 main 恢復綠燈；即使另一支 PR 全綠也不例外。MacBook 每 15 分鐘監看 main；紅燈時由 Home Assistant 通知使用者並手動開 revert PR。
- **合併後驗收（§4）**：必須確認自動部署上線。持倉看板讀回 `https://34-80-207-76.sslip.io/release-manifest.json` 的 `targetSha`，比對 squash 合併後的 commit SHA；讀不到或不符，就不能回報部署完成。需要正式機操作時依 §5 交接並收回驗證結果。
- **正式機（§5）**：助理與執行者不直接操作正式機。提交請求檔至 `/Volumes/JCV-Projects/tools/prod-requests/`，列清楚步驟、完成條件與回報項目；同一管道可交接代合或部署查核。正式機操作須先取得本人明確授權，並在請求檔註明授權依據及範圍。MacBook Home Assistant 操作前須核對；未獲授權、無法確認或超出授權範圍就不執行。送單不等於授權。

## 僅取代以下舊段落

- [2026-11-13 Herdr 工作流](./2026-11-13-herdr-workflow.md)：「互動派工與 Pi（Q1–Q3 A）」中的 Herdr 唯一派工入口、Pi worker 路由及「P3 正式製作線相關檔案不派 Pi」例外；「合併仍走既有入口（Q4 先 A）」的合併入口；以及「審查、交接與接續」的 reviewer、輪次、接續、收尾與 Autopilot 機制。P3 的例外只在 repo 派工上退役：施工單授權的檔案可由 Pi 套 Codex 修改，不授權操作正式機，也不改 P3 的領域驗收與編輯分工。P2 生成區塊雖尚未同步，牴觸的工作流以本決策為準。
- [2026-10-25 不重疊合併](./2026-10-25-optimistic-merge.md)：「本人裁示與生效順序」「合併契約」「安全網與權限」及後續修訂中的舊合併指令、免更新例外，以及依賴 main-safety 的自動回退路徑；保留 exact-head 證據要求與歷史教訓。
- [2026-10-04 Pi 協作入口](./2026-10-04-pi-collaboration-entry.md)：§1 的 Pi 唯讀及舊 launcher 派工限制、§4 對應派工落點，以及 §2「Claude 就是 Claude Code」在 repo 助理與最終 diff 簽字的入口限制；保留查碼契約與同模型不算跨模型簽字的判定。
- [2026-10-13 小批次合併](./2026-10-13-small-batch-merge.md)：取代 `pr:batch` 合併入口及 §6 舊合併路徑；證據與對帳教訓保留。

未被取代的資料誠實、設計 LOCK、盤後新鮮度、領域驗收與證據要求照舊。這次只同步文件，不改 Shepherdr worker、CI、合併工具、部署或 P2 生成來源。
