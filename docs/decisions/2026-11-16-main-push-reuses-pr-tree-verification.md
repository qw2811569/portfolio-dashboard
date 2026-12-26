# main push 沿用相同程式樹的 PR 完整驗證

日期：2026-11-16(Mon)。範圍：PD-32；依本人 2026-11-14「先用免費的額度」與本票 Assistant 裁定實作，合併、watch 重新 pin 與部署由 Assistant 另行安排。

## 沿用契約

只在 `push` 到 `refs/heads/main`，且 repository variable `CI_MAIN_TREE_REUSE` 的原始值恰為字串 `true` 時嘗試沿用。workflow 將原始值傳入同名 env；unset、空值、false、不同大小寫或其他值一律完整跑，而且不查沿用 API。開啟後，讀取這顆 main commit 的完整 tree SHA，透過 `commits/{sha}/pulls` 找到唯一一支已合併至本 repo/main、merge commit 就是這顆 main 的 PR，再讀回 PR 最終 head。

只採用該 head 最新一筆 `CI` workflow（固定 workflow id 與 `.github/workflows/ci.yml` 路徑）的 `pull_request` run 最新 attempt。它必須 completed/success，且唯一的 `verify-local` job 與 checkout、最後守門、static、launcher-smoke、Vitest、全部四個 e2e／evidence 步驟、build 均 completed/success。缺步驟、deferred job、skipped、failure、cancelled、未知狀態一律拒絕；不往較舊的綠 run 找替代品。

本 repo 明確 checkout `github.event.pull_request.head.sha`，不是 GitHub 預設的 merge ref。從引用 head 的 workflow 讀回 checkout 設定，只接受明確的 PR head 寫法；設定改成 merge ref、未知 expression 或多個 checkout 時拒絕沿用。因為 PR 執行的 merge workflow 可能與 checkout source 不同，還要讀來源 job 的真實 log，核對唯一的 final-guard HEAD readback 屬於同 run／attempt，實際與預期 checkout 都等於最終 PR head。log 缺失、過期或讀不到也不沿用。run head、job head、PR 最終 head 必須相等。該實際 checkout commit 的 tree 必須與 main tree 完全相等；不能只比 commit SHA、PR 號碼或改檔清單。

API 只讀。清單必須完整且有上限、物件身分與 SHA 必須合法，任何 API／解析錯誤都回完整跑，印出第一個原因。手動 workflow_dispatch、排程與 PR 本身不套沿用；PR 完整 CI 原指令與路徑條件不變。

## main job 的可見行為與預算

沿用判斷接在既有 Install dependencies 步驟的 npm ci 後，沿用證明由既有 Check @ts-check 步驟另行輸出；不增加步驟、不改 runner 或任何 budget 數字。checkout、setup、runner profile、gitlink、skill adapters、content boundary、pre-delete、npm ci、tscheck-new、原本適用的 backlog targeted check、最後守門照跑。

沿用時 static、launcher-smoke、Vitest、全部四個 e2e／evidence、build 及只服務它們的 Playwright 安裝與 dev server 起停，真的顯示 skipped。沒有執行的步驟不得偽裝 success。步驟契約與最後守門精確識別這個例外，PR 與無證明時仍要求原本的成功／跳過結果。

log 與 job summary 同時列出 PR、來源 run／attempt／job、PR head、實際 checkout commit、兩個 tree SHA 與本次未重跑清單。證明以固定 JSON marker 輸出，供 watch 定位引用；文字本身不是驗收授權。

## 與樂觀合併、安全網相容

本決策只取代 [樂觀合併決策](2026-10-25-optimistic-merge.md) 中「每顆 main 都重跑完整步驟」的無條件要求。相同 tree 可沿用；main 在 PR 測完後前進而使樹不同，仍須完整 CI。原 exact-head PR 門檻、不重疊判斷、main 紅即停與自動回退契約保留。

watch 遇到 main 重步驟 skipped 時，先確認本次便宜 guard 與獨立證明步驟成功，再從這個 main job 的 log 取出唯一一份結構化引用。watch 自己重讀 GitHub API，核對唯一 merged PR、最終 head、workflow、run 最新 attempt、完整 job 與所有重步驟成功、checkout 設定及 tree 相等，並與引用逐欄比對。它不把 main 的 summary、output 或綠色 job 當成來源證據。缺證明、假證明、舊 attempt、API 失敗一律 `unverified`，不能推進安全 baseline，也不當成程式故障授權 revert。

新判斷 script 納入 watch 的工具 digest；合併後由 Assistant 安排，依下節順序由本人重新 pin。施工者不碰現行 watch state 或正式系統。

## 分階段啟用與關閉

不能合併後立即沿用：舊版 watch 只接受 main 重步驟各自成功；若第一筆 main 就 skipped，watch 會拒絕，後續 repin 又要求 ARMED、無 pending 且 baseline 等於 main，會形成死結。因此順序固定為：

1. 合併本票時保持 `CI_MAIN_TREE_REUSE` unset／未啟用，讓這次 main push 自然完整跑。不得用手動觸發或 rerun 代替。
2. 等舊 watch 驗證該次完整 main CI 成功，讀回 ARMED、無 pending 且 baseline 等於當下 main。
3. 本人依原 repin 流程切換到已審的新 watch；由 Assistant 安排與核對，不由施工者操作。
4. 本人完成 repin 後，才將 repository variable `CI_MAIN_TREE_REUSE` 設為精確的 `true`。後續自然 main push 才可能沿用；開關不取代任何 tree／run／job 的證據條件。

關閉或清除變數只讓新的 probe 回完整跑；新版 watch 仍獨立驗證已存在的沿用收據，不受變數當下值影響。唯讀 replay／history 只判斷證據是否可沿用，也不讀此啟用開關，不能把其 REUSE 輸出當成已正式啟用。本票不變更 GitHub variables、不執行 repin，也不觸發 CI。

## 驗收、恢復與尚未證明

- 單元正負件覆蓋相同／不同 tree、所有重步驟非 success、deferred、PR 不唯一、run/head/checkout 漂移與 API／格式錯誤；watch 必須獨立拒絕偽造引用。
- probe 在 unset／false／其他變數值時，即使有完整同樹正件仍完整跑；只有精確 true 加有效證據才沿用。watch 不套用此開關。
- mutation 分別移除啟用開關、tree 比對、接受 skipped、移除 watch 獨立重驗，對應負件必須變紅。
- 唯讀重播 #1760、#1759 與一筆實際樹不同的 main；不得觸發或 rerun CI。
- 既有 routing、step budget、workflow README、final guard 與相關 safety 測試不降低門檻。完整 static 與相關 Vitest 若受沙箱限制，留下原命令，由 Assistant 在 exact commit 代跑。
- 回復本票 workflow 與 script 變更即回原本完整跑模式；watch digest 變更仍須重新 pin。尚未經 main 的真實 push、watch 重新 pin 或正式部署驗證時，不宣稱已節省分鐘或已正式驗收。

## 2026-12-24(Thu) PD-72：拆成三段後的沿用契約

`verify-local` 拆成 `verify-static`、`verify-tests`、`verify-browser` 三段並行與 `verify-local` 總開關後，三段各自執行一次唯讀 `probe`／`report`（三段都保留 `tscheck-new` 作為證明步驟，少了任何一段的證明在開啟沿用時收尾守門都會紅）；三段沿用結果彼此獨立，任一段缺證據或看到舊單一工作格式就整段照跑。PR 來源證據要求 `verify-local` 與三段都剛好一筆、都成功、同 head 與 attempt，每段各自的重步驟與 `checkout`／`final-guard` 都成功，且三段的紀錄都讀得到唯一且相符的 `checkout HEAD`。原本要等的舊監看程式已不再安裝，但相關程式與測試仍同步更新以維持契約一致。

## 啟用紀錄（2026-12-25）

`CI_MAIN_TREE_REUSE` 於 2026-12-25 08:06（台北）設為 `true`。main-safety watch 沒有安裝，所以上面第 2 到 4 步的重新 pin 不適用；改以 PR #49 合併後的 main 在未啟用時自然完整跑綠（run 51688137113）為起點。HA 於 12/23 同意換版後開啟。清掉變數就回到每次完整跑。
