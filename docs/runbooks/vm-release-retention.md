# Release retention：唯讀封包決策（#1270 第一包）

本人於 2026-10-24(Sat) [裁決](https://github.com/qw2811569/portfolio-dashboard/issues/1270#issuecomment-6382604853)：
「部署回滾保留最近 N 個驗證成功的版本（依部署成功先後排序，不用名稱／mtime／UUID）。」

本包提供 advisory planner 與 CLI；尚未接入 `vm-atomic-deploy.sh` 的 cleanup。
既有正式清理仍有字典序限制，issue 保持未完成。工具不讀 VM、PM2、環境設定或 release 內容，
只讀明確指定的 JSON 投影檔並輸出 JSON，不刪除、不寫回。

```bash
node scripts/vm-release-retention.mjs /absolute/path/to/snapshot.json
npx vitest run tests/scripts/vmReleaseRetention.test.mjs
```

輸入 schemaVersion=1：`releasesRoot`、整數 `keep`（1–9999）、`releases`、
`protectedPaths`、`history`、`outcomes`。`releases` 每項是 `{path, manifest}`，其中 manifest 僅投影
`{schemaVersion:1, runId, targetSha}`，未捕獲填 `null`；history 是完整的
`deploy-history.log` bytes，未捕獲填 `null`。不得把「未捕獲」宣稱成正式檔案不存在。
`outcomes` 是依最終完成順序排列、每 run 一筆的 `{runId,targetSha,outcome}` 投影，
未捕獲填 `null`；outcome 僅接受 succeeded、succeeded-degraded、failed、failed-recovered。
路徑限定 POSIX 絕對正規路徑；release 必須是 root 直屬項，不含 control characters、冒號或 partial 名。
這只是字串邊界檢查，沒有證明 symlink、inode、完整列舉、artifact bytes、live pins 或 live lock。
manifest 投影與 history 相符只證明歷史成功身分，沒有重新驗證現存 artifact。

成功 authority 需要三份證據：matching manifest、verified history、**已對帳的最終部署結果**。
`vm-deploy-state-machine.mjs` 的 commit-success-history 在 run-complete／finishIdle 之前；
append verified=true 後仍可能 crash、重新驗證失敗並 failed-recovered，不能獨自證明部署成功。
`outcomes` 的 producer 必須在同一 single-flight lock 下，對帳終態 state／journal（含 rollback-complete），
確認 run 真正完成，且尚無未定案 recovery；不能把 run-complete 單一事件當最終結果。
若 state 最終化尚未完成、journal 被截首或缺對帳證據，該 run 不提供 outcome。
此包沒有實作該 collector；snapshot 是有明確前提的分析輸入，不是正式證明。
只有 succeeded／succeeded-degraded 能計入 N，依 outcomes 的最終完成行序排名；
failed／failed-recovered 的目錄保留但不占 N。重複／衝突 outcome 一律 STOP，由 producer 先對帳，不能自行挑 success。
本 planner 永遠不會提出刪除 failed／failed-recovered 目錄；第二包須另定其受控清理策略或明文接受累積，不能假設 discard-partial 會清掉完整失敗目錄。
同秒或 wall-clock 倒退不影響順序；ISO 只驗格式。manifest builtAt 是建置時間，不能作部署次序。

已知 history 寫入者：`vm-atomic-deploy.sh` 的 commit_release（verified 行）、legacy copy/swap（ISO /path），
以及 `vm-rollback.sh`（ISO rollback /path）。後兩者是已知但不構成成功證據的行型，回 HELD，不能誤報 malformed。

- N 計算不同、尚在 inventory、且 manifest、成功 history 與最終成功 outcome 完全匹配的 release。
  同一 runId／release／SHA 的重複 append 去重，不會改變最終 outcome 次序或刷新舊版本；相同 runId 或 release 的身分衝突 STOP。
  已清掉的歷史目錄不占名額，也不要求它的 manifest 還在。
- 保留最近 N 個成功版本，再聯集所有 protected paths；保護舊版不擠掉最近 N 版。
  超額是合法的。呼叫端負責投影 current、previous、所有有效 PM2 pins；此包不自行收集或解析 alias；不屬於 root 直屬 release 的 protected 字串直接 STOP。
  直屬但已不在 inventory 的 stale pin 合法。
- timestamp 命名不是成功證明。有 verified history 及 matching manifest 才能計數；
  舊式 `ISO /path` history 只證明 copy/swap，不能算驗證成功。
- 缺 history、缺最終 outcome、缺成功身分或 legacy／rollback history：`HELD`，整包不提供候選，所有目錄保留。
  缺件不占 N。這是第一包的保守診斷政策，不表示容量清理可用：歷史 legacy 行不會自然消失，
  unknown 也不會自行補齊，故 HELD 可能永久持續。第二包接線前須選定受審的人工 attestation／migration 出口，
  或證明局部保留 unknown 而可清其他候選的不變式；禁止直接把本包替換正式 cleanup。
  既有 cleanup-verified-releases 呼叫點在 run-complete／finishIdle 之前，當下 candidate 必定沒有最終 outcome，
  故直接在原點接線會每次部署都 HELD。人工 attestation／migration 只能補歷史缺件，不能解決這個時序問題。
  第二包必須把 planner 移到 run 最終化之後（仍持同一 single-flight lock），或採用受審的局部不變式（unknown 保留但不擋整包）。
  格式錯誤、截斷尾行、manifest／history 不符、身分或 inventory 衝突：`STOP`，無候選。
  錯誤的 manifest 不能降成「缺件」略過。有效版本少於 N 時全部保留。
- 完整輸入回 `PLANNED`／exit 0；`HELD`／exit 3；`STOP`／exit 2。
  每種輸出均 `mode: advisory-snapshot`、`mutationAuthorized:false`。
  `candidates` 只供人工比對與後續測試，不能交給 `rm`。

封存 live fixture 是 2026-10-17(Sat) 的五個 release 目錄、current 與 direct release pins 投影，
在 `tests/fixtures/deploy/retention-live-20261017.json` 附來源 manifest／payload 雜湊及缺口。
keep=3 是 sensitivity 參數，不冒充正式有效 keep。history、最終 outcomes 與 manifest runId 未捕獲，預期 `HELD`、五個全留。
正向排序、legacy、缺件與衝突案例是 synthetic，不能用它們宣稱完整 GO-replay 或正式驗收。

第二包才接既有 cleanup：同鎖內取得完整 inventory／成功 history／manifest／已對帳 final outcomes 與真實 pins，
保留 #1257「先證明身分才刪」guard，執行前重核 filesystem 身分與封包 freshness，
先盤點 history 行型與 rollback 選版字典序的同類限制，再補實際 shell cleanup 的舊版紅／新版綠、狀態機 commit 失敗與 crash/retry、legacy 入口測試。
改用 planner 後才可把 issue 的實際錯刪行為算修復。正式部署／刪除另須 GO-static →
environment-faithful GO-replay → GO-mutate，沿用
[鐵律 8](../decisions/2026-07-21-go-environment-faithful-evidence.md)。本輪到 PR 與交接即止，無 live mutation 授權。
