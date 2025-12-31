# Vitest 選測先跑兩週影子模式

## 這次改什麼

`ci:merge-ready` 的 PR 仍依原路徑條件跑全套 Vitest，main push 的驗證與 [PD-32 沿用規則](2026-11-16-main-push-reuses-pr-tree-verification.md) 也不變。獨立的 `Vitest Shadow` workflow 在來源 `CI` run 完成後才啟動。它讀來源 attempt 的 job 結果，並核對該次實際採用的 workflow 與全套命令；全套成功或失敗都可記錄。影子選測失敗不會改變來源 `CI` 的結論或完成時間。選測不執行測試，最多等 30 秒再進入強制停止流程；job 自有 15 分鐘上限。原 Vitest 步驟、90 分鐘預算和 final guard 不變。

`nightly-full.yml` 每天台北時間 02:00 在預設分支 main 的排程 SHA 安裝 Chromium，依序執行 `verify:local` 的 static、tests、build 三段。Build 使用本 job 的 dev server URL；成功或失敗都走原 CI 的清理指令。GitHub Actions 的 `Nightly Full Verification / verify-full` job 會留下該 SHA 的原生 check；監看可從此 workflow 的 `schedule` run 讀取 `headSha`、`conclusion` 和 `url`，例如 `gh run list --workflow nightly-full.yml --event schedule --branch main --json headSha,conclusion,url`。這個 check 不列為 PR 必過項目，也不供 main 沿用。

2026-12-06（PD-12／#1852）：前兩晚 schedule run `47306898290`、`47455850130` 都停在 static 的 raw-number ratchet `BASE_REQUIRED`，因為 schedule 沒有 PR base、`push.before` 或 `source_base`。現在由 `scripts/ci-nightly-ratchet-base.mjs` 先核對：事件必須是 `schedule`、ref 必須是 `refs/heads/main`、checkout HEAD 等於 `GITHUB_SHA`。核對通過後取該 SHA 的第一個 parent，也就是這筆 commit 合入前的 main tip，不用浮動的 `origin/main`，也不拿 HEAD 跟自己比。這個 base 同時交給 raw-number 與 finite-flow 兩個 ratchet。main 採 squash 合併，所以第一個 parent 就是該筆 main push 的 `before`；比較範圍與 main push 相同，也沒有漏掉這筆合入內容。更早的 main commit 已由各自的 PR／push 驗證。非 schedule 事件、ref 不符、HEAD 移動、root 或 shallow commit、parent 缺失、指向自己或不是祖先，都會讓這一步失敗，後續步驟不跑。`ci.yml` 的普通 `workflow_dispatch` 仍沒有可信 base，照舊以 `BASE_REQUIRED` fail closed；這次沒有修這個模式，也不把普通 dispatch 當成 recovery。

## 選測與完整套件的界線

只接受來源 run payload 中唯一、同 repo 且目標為 main 的 PR。以 payload 的 PR base 與已核對的來源 CI head 取 merge base；PR head 已漂移或缺少關聯資料時不計入樣本。選測腳本與清單取自影子 workflow 的 main SHA，從 checkout 外的暫存目錄執行，只用 Node 內建模組。腳本先完成分類與來源核對，才安裝 PR head 的套件並載入 Vitest；`full` 或無法核對時不安裝、不載入。對可選測的 `src/` JS、JSX、TS、TSX 和 MJS 檔，使用 Vitest 的 related 過濾器列檔，與 [核心煙霧清單](../../scripts/vitest-shadow-smoke.json) 合併去重。清單逐檔附入選理由。

遇到下列條件，記為 `full`，不縮小範圍：

- `package.json`、`package-lock.json`、`vitest.config.*`、`tests/setup*`、`tests/_helpers/`、`config/`、`scripts/`、`.github/` 或 fixture 目錄改動。
- 超過 30 個改動路徑、檔案刪除或型態變更、改到 JS/TS 來源及 Markdown 文件以外的路徑，或根本沒有可選測的來源檔。
- 任一來源檔找不到關聯測試，或煙霧清單與 Vitest 掃到的測試檔不一致。

讀檔、子程序、無法靜態解析的 import 都可能不在依賴圖上。即使 related 找到一些測試，也不代表全部找齊。例如 `tests/lib/animationTouchFeedback.test.js:4` 直接讀 `src/index.css`，實跑 `vitest related --run src/index.css` 只選到 `tests/main-auth-gate.test.jsx`，因此 CSS 改動走完整套件。無法讀取 diff、Vitest 本身報錯等記為 `unmeasured`，不得視為沒有漏抓。

同名步驟不等於同一個命令。PR 事件的 `ci.yml` 取自 merge ref，即觸發當時的 main 合入 PR head；Vitest 則在 PR head 上跑。只有以下條件全部成立，summary 才標 `sample: measured`：

- 來源 attempt 恰有一個 `verify-local` job，run、attempt、head 相符，全套步驟以 success 或 failure 完成。
- PR 沒改 `package.json`、lockfile、`.npmrc`、Vite／Vitest 設定、`tests/setup*`、`tests/_helpers/`、`config/`、`scripts/` 或 `.github/`。
- 從分岔點到影子 workflow 的 main SHA，每一版 `ci.yml` 的 `verify-local` job 到全套步驟為止都逐字相同。該步驟只跑 `npm run verify:local:tests`，checkout 先取 PR head。
- PR head 的 `verify:local:tests` 等於腳本內固定的全套命令，且沒有 npm pre/post hook。

任何一項不成立、紀錄缺失或互相矛盾，就標 `Unmeasured` 並附原因，不算入兩週樣本。

## 兩週後如何切換

1. 從首筆可比對的 PR CI 起觀察至少兩週。用 `Vitest Shadow` summary 的來源 run ID、attempt 與 head 找到對應 Vitest log，記下 `mode`、`selectedFiles`、失敗檔與兩份 run URL。只計 `sample: measured` 的 run。`Unmeasured`、未開始、取消、逾時、沒有檔名的錯誤或缺 summary 都另外列為無法判定，不能算作零漏抓。
2. `related+smoke` 模式下，只要全套有一個失敗檔不在 `selectedFiles`，該次 run 就算一次漏抓；同一檔內有多項失敗不用重複算。將造成漏抓的變更類別列入完整套件規則，再以更新後的規則觀察兩週。對 `full` 模式記下退回原因；不要用全退回或無 PR 樣本的期間宣稱選測有效。
3. 兩週有可比較樣本、零漏抓，且夜間排程已留下可讀取的結果，才另開 PR 取代 PR 跑全套的規則。切換 PR 才改為 `ci:merge-ready` 跑去重後的 static、related 和核心煙霧，保留完整套件退回條件；main push 改跑 build、health、launcher-smoke。在取消既有沿用前，確認沒有啟用的 main-safety 依賴目前完整驗證契約。若切換後有漏抓，先恢復 PR 全套，再補路徑規則。
