# Global-path lane：CI 等待與合併窗口分開（PD-34／#1662）

日期：2026-11-17(Tue)。狀態：施工決策；需 Assistant 完成獨立 L3 review、exact-head checks 與人工交付，尚未切換 live lane。

## 現況與決定

RCA `2026-11-07-lane-stall-rca.md` 的 #1658→#1659 在 03:12:46 reserve，兩次舊窗口於 05:28:15 耗盡，但 verify-local 到 06:14:12 才成功（均為 2026-11-07(Sat)、Asia/Taipei）。這證明舊窗口包含 CI 等待；243 次鎖錯誤的歷史持有者與因果仍未證實。

指定 base `c8575b21c` 已包含 [2026-10-25 決策的 2026-11-12 修訂](./2026-10-25-optimistic-merge.md)：v2 的 `awaitingCi` 已修好單支 PR 長 CI 耗掉合併窗口的問題，並分離六小時 CI 時鐘與一小時合併時鐘。但是 base 只容許一個 pending reservation，且 pending 佔 FIFO，所以本票處理的是多支 pending 互擋。PD-34 沿用已有實作及遷移，不另建 v3；本決策取代該修訂「global FIFO 不跳號」中 **CI 等待也阻擋其他全域準備／activation** 的部分。

歷史 v1 writer 的 #1658／#1659 時間重播只作事故對照，不能當成本票指定 base 的修前失敗證據。本票的修前／修後反證另以 `git show c8575b21c:scripts/lib/global-path-lane.mjs` 取出 base source，在暫存目錄以相同假時鐘與兩支獨立 PR 的需求重播；source 先驗 SHA256 `89ab47022d59187961b40738c89a3b344c9bee6b31897480a050a5f0e2500574`。A 使用 RCA source 與時間錨點，B 為明示的假需求並先綠：base 的第二次 reserve 回 code 5、無法合併 B；HEAD 可保留兩支 pending、只啟動 B 的窗口並完成 fixture 合併，A 仍維持 awaitingCi。這不宣稱 B 是歷史上的真 PR 或真的 GitHub 合併。

| 狀態                            | 時鐘與額度                                                                                                                         | 是否佔合併 lane                                                                 |
| ------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------- |
| `waiting`／`claimed`            | 沿原準備 FIFO、priority TTL、冷卻與 claim token                                                                                    | 不佔，但準備 admission 仍尊重現有 active／冷卻                                  |
| `awaitingCi`                    | reserve 立即累計一次 attempt；同 request/generation 固定 `reservedAt + CI_MS`（六小時）                                            | 不佔；可同時有多支，各自保留 exact candidate、CI deadline 與 publication intent |
| `active`                        | final exact-head required CI 綠燈、source/body/main/機械證據及 ARMED safety 合格後，原子 activation 建立 `now + LANE_MS`（一小時） | 同時最多一支；先完成 final admission 者取得，等待 CI 的前順位不阻擋它           |
| `needs-human`／`manual`／`done` | 保留 history、attempts、intent、固定期限及既有冷卻                                                                                 | 依既有終態規則；不能清除別支 active                                             |

準備 FIFO 只挑 `waiting`／`claimed`；`awaitingCi` 不重領 claim、不啟動 priority TTL。已有 pending/active 的 source 換 requestId 不能另 reserve；重啟只可接續原 request/generation。每個 exact source head 最多兩次成功 reserve，額度不歸零、不退款。CI 紅、CI 超過 `CI_MS`、已知身份失效仍走既有人工／讓位與冷卻規則；處理某支 pending 不得清除另一支 active 或縮短既有冷卻。未知 push/create/merge mutation（已送出但結果不明）仍只讀對帳，不能再送。

queue 的「忙碌」也依這個區分：confirmed candidate 處於 `awaitingCi` 時，另一支獨立的全域 source 可進原 lane protocol；這是本票刻意改變的語意，不是 active 獨占窗的回歸。只有 pending 的舊 `busy` fixture 不能繼續預期 exit 5。新的成對驗收同時要求 pending peer 不阻擋、且只呼叫 global lane builder；真正已有 `active` 窗口（以及既有冷卻／準備順位阻擋）時仍須 exit 5，任何 replacement builder 都不得被呼叫，也不得回落舊 builder。這個不變式仍由 `busy-fallback` mutation 驗證。

`--observe-ci-once` 與 `--check-only` 不授權 activation。queue 的綠燈觀測只是提示，實際 merge-pr 仍重驗最新 exact-head checks、來源身份、main 必須為祖先、generation、機械證據及 safety；本票不改這些門或 watch 的 CI 判讀。本票不改單線 runner 的派送方式；只解除 lane 對其他入口已綠 candidate 的阻擋，不宣稱 live 自動平行派工。兩支同時完成 CI 的競爭仍由原 safety lease + lane lock 序列化；失敗者保留自己的 deadline，不能重開窗口。

## 相容與顯式遷移

v1 可由 `--status`／`--migrate-preflight` 讀取；writer 仍拒絕 `lane v1 requires explicit reviewed migration`。既有 `--migrate --ack-state-sha <exact SHA256>` 是唯一 v1→v2 寫入入口，在 armed safety lease 與 lane lock 內重驗 digest 與所有未解 publication journal。失敗保留 bytes；成功只換 schema、記來源 digest，保留 attempts/history、claim/intent、active expiry、priority TTL、冷卻。已耗兩次的歷史 source 不會獲第三次，也不將舊 active 追溯改成六小時。未知 publication 先對帳，不能以 ack 或 migration 清掉。

既有 v2 state 不須改檔即可讀取；舊版 v2 工具遇多 pending 或 pending+active 會驗證失敗，不能混用 writer。正式切換須由 Assistant 另安排工具 pin／必要 watch repin 與 native 驗收。本票只測暫存 state，禁止讀寫真 lane 或執行正式 migration。

## 診斷與界線

CI 與提交輪詢收據增加 poll 時刻、次數、child exit、CI status、有限的 unsettled contexts 與 reason。每次寫入結構化收據；stderr 在狀態變換或每十次 poll 才輸出，避免長 CI 產生過多重複 log。只採白名單結構欄位，不複製原始 stdout/stderr 或 secrets。

鎖取得失敗保留原 bounded wait、kernel flock、inode 與錯誤語意。額外回報等待多久及當下 kernel holder；只有 ready receipt 與 `/proc/locks`、process start identity 一致才回報 parent/holder 與 ready 之後最低持有多久，沒有證據就 `unknown`。診斷故障不得影響鎖的取得、釋放或重試，不據此裁定歷史 243 次的原因。

## 施工與驗收

- U1：本決策與 index／governance 子索引；依據 brief、RCA、現行 v2，不動其他產品／環境。
- U2：`scripts/lib/global-path-lane.mjs` 與 lane tests：解除 pending 的獨占性、保留同 source 防重送與原有額度／終態；正件為 150 分鐘 CI、兩支 pending 中後支先綠；負件為紅燈、六小時逾時、舊兩次額度及未知 mutation。
- U3：`scripts/merge-queue.mjs`、`scripts/lib/main-ci-safety.mjs`、`scripts/lib/main-ci-lock-holder.mjs` 與診斷 tests：只加觀測，實際暫存鎖競爭與未驗 holder 均須可區分。
- U4：以 fake clock 重播 RCA 真實時間，歷史 v1 對照與指定 base→HEAD 的多 pending 反證分開列證據，並用外部子程序讀回暫存 state；mutations 分別恢復 CI 佔窗口、重設累計額度，須由對應 assertion 擊敗。完整 mutation runner 先驗全部錨點，再跑 controls；`--check-anchors` 可只讀檢查整份 catalog，既有兩個 `occurrences: 2` 案例仍按明定的兩個位置檢核，其餘必須唯一命中，不讓不存在的 anchor 冒充通過。

必要檢查：`npm run test:merge-queue`、相關 lane／reverification／merge-pr tests、`npm run verify:local:static`、finish notes 的秘密掃描。沙箱的 `spawnSync git EPERM`／`.vite-temp EROFS` 保留失敗輸出，交 Assistant 在 exact commit 代跑，不提權重跑。交付 `.tmp/ready-PD-34/{summary.txt,details.md,proof.md}`，不開 reviewer、不 push／開 PR／ready。

回退保留 state、tip、immutable receipts 與 intents，先停止新 admission、對帳未確認 mutation。不能刪 state、減 attempts、降 schema 或把多 pending v2 交舊 writer。隔離測試不證明 live migration、runner scheduling、GitHub 合併或 watch 已 repin。
