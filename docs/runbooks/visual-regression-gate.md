# Visual Canonical Gate 的實際驗收範圍

workflow 名稱保留 `Visual Canonical Gate`，check `daily-waiting` 驗的是 **production PR base 對 exact head 的視覺回歸**。目前只有 daily-waiting：Chromium 1280×800、WebKit 390×844（DPR 3）。它不證明整站符合設計稿，也抓不到 base 與 head 共有的舊問題。

## 為何修復

- 最後綠燈 [38724990080](https://github.com/qw2811569/portfolio-dashboard/actions/runs/38724990080) 在 `2026-10-15(Thu)` 使用 `jcv-dev-runner`；兩個瀏覽器的 `daily-waiting-state` 都不存在，但 row 的 `blocking: false` 吞掉錯誤，最後仍報 2 passed。這不是有效視覺驗收。
- 第一個連續紅燈 [38726428165](https://github.com/qw2811569/portfolio-dashboard/actions/runs/38726428165) 同日改由 `jcv-ci-1` 執行；`playwright install --with-deps chromium webkit` 被 `OS dependency package is outside bootstrap manifest` 拒絕。兩次 run 的 Playwright 都是 1.59.1，workflow 指令相同。
- 專用 CI 的 `sudo-deps-check.py` 只承認預裝清單；既有 bootstrap `packages.json` 是 Chromium 的依賴清單。WebKit 要求清單外套件，不能讓一般 job 擴權安裝。
- fixture 缺 `/api/session/bootstrap` 模擬，production preview 的 POST 無法啟動登入流程。固定 API 與時間後，才會到達 waiting 畫面。
- 舊 May canvas 與 tracked PNG 保留為歷史。`canonical-visual-acceptance-v3.yml` 已記錄其來源過期與尚未啟用；本次不把它重新宣告成有效 canonical，也不從待驗 head 更新設計基準。

## 工作方式

1. 使用 `[self-hosted, jcv-code-dev-ci]`。job 先以未提權的 `dpkg-query` 與 `apt-get -s --no-upgrade` 保存目標環境的套件計畫；缺少已核准依賴、需要清單外套件或 simulation 失敗時立即停止。保留 `--with-deps chromium webkit`，但 OS 依賴只能由另行受審的 root bootstrap 安裝；job 的 sudo adapter 仍只驗證預裝套件，不取得 root。這支 job 的路由與 digest 在 `config/ci-runner-migration.json` 同步受審。
2. checkout pull_request 事件的 exact head SHA；用 `git merge-base` 固定該事件 base tip 與 head 的共同祖先，再 `git archive` 取參考來源，各自依 lockfile 安裝與建 production build，兩個 loopback port 分別提供服務。
3. 同一份 head fixture 對兩版注入固定資料與 Date，模擬本機 API、阻擋瀏覽器外連（含遠端字型）；兩版使用相同瀏覽器、字型與時區。測試不接正式站。
4. 每個瀏覽器都必須定位 waiting 畫面，從 **base build** 連拍兩張確認 bytes 一致才採為參考圖至 `.tmp/visual-regression/baselines/`，再比較 head。零個 viewport、非阻擋 row、定位錯誤與超過 Playwright 預設色差容忍（0.2）的像素差異直接失敗；`--update-snapshots=none --retries=0`，不自動接受 head。
5. 每輪保存 revisions、環境 freeze、base 圖、結果與失敗 diff。沒有從 head 重捕來洗綠的指令。想變更 UI 的 PR 由 Codex 與 Claude 在 PR 實開 base／actual／diff，核對 DESIGN-LOCK 與本人已授權的 UI 改動，將逐項接受或拒絕理由留在 PR；比較結果仍保持紅燈，不以重拍 head 或放寬門檻改綠。是否阻止合併取決於 ruleset，這支 PR 不修改 required checks 或代替合併裁決。

這是回歸 gate 的修復；新版設計稿的 canonical parity 仍需獨立、經核准的可執行參考，不在這支 PR 補造。

## 本機重跑與反證

在兩份獨立 production builds 啟動後：

```bash
VISUAL_BASE_URL=http://127.0.0.1:4172 CANONICAL_BASE_URL=http://127.0.0.1:4173 \
  npx playwright test tests/visual/canonical/daily-waiting.spec.mjs \
  --project=canonical-chromium --project=canonical-webkit \
  --update-snapshots=none --retries=0 --reporter=line
```

必須有兩筆 `VISUAL_COMPARED`。反證只改 head 的 CSS：`.daily-waiting-state { transform: translateY(1px) !important; }`，原比較應以 screenshot difference 非零退出；還原後再跑必須成功。缺頁／登入頁、非阻擋 row 同樣必須失敗，不能把任意非零當成視覺反證。

## 第二次授權與固定交易 oracle

`2026-10-23(Fri)` 的 [原生前置 run39949038266](https://github.com/qw2811569/portfolio-dashboard/actions/runs/39949038266)／job120398698464／runner600，在 exact head `8e3eefe580758346c185990cede7ec7f3c4fcc5e` 取得 APT simulation：231 個新裝（72 個指定名稱缺 33，另有 198 個間接依賴），0 upgrade／remove。當時原授權只有 72 個指定名稱，前置依範圍拒絕，未安裝或比較瀏覽器；artifact SHA256 `747fed25c97b3c0db1b2156176073fc2ae175c17ac9589e431478d3c039cb2b0`。這是 scope-expansion 收據，不能當成 1px 視覺紅燈。

本人同日第二次批准這筆固定 231 個新裝交易，另要求 0 downgrade。operator 的 expected 必須固定為上述 run 的 name／version／architecture 集合，不能採用 apply 當下重算的 plan 作為 expected；多一個、少一個、版本或架構不同均停止並提案。此交易不更新 APT indexes，也不 upgrade／remove／downgrade。原始來源有三種 hash 口徑：

- `native-package-plan.json` SHA256：`387fc782231771fc865b4b87250a324510c7231a4729d4e4b933ddb7e766a98a`。
- 原始 APT 文字 SHA256：`70423ec9c07b9b30345f06a266b5c3c3c2fbcbeb317352edfe2a4fe5af5d0ebe`。
- 排序後 231 組 canonical JSON 交易 SHA256：`edaba9034dc487d38dc110513ace06fb5ee55eb2666adf786a33b33a03c92da8`。

補取 resolver inputs 的 [唯讀 run39960517369](https://github.com/qw2811569/portfolio-dashboard/actions/runs/39960517369)／job120437051095／runner609，exact head `5784c3a2f7f8053a3564dbdc594e0f1c988692ca`，再次取得相同 231 組與原 dpkg freeze；artifact12503909671 的 ZIP SHA256 `6f5eec9724d0e12946f7a4a36a4f374fb22bea602dcbc3b445e3de04d2485beb` 已逐項驗證。此 run 因缺件拒絕，瀏覽器步驟未執行。已完成使命的臨時 archive collector 已從交付程式移除；前置仍保存 hash、plan、dpkg freeze 並拒絕不完整證據，不授予 job 安裝權限。

## 受控 operator 與證據界線

operator 須先完成 Claude exact-artifact 複審與 environment-faithful replay，再於 P1–P4 均無 active job／listener／cleanup 時，持既有 controller lock 與持久 admission HOLD，CAS 只改 `startup-script`。固定 shared revision、全部 metadata、helper、原 dpkg inventory 與 APT inputs 都要相符；不以其他輪的綠燈或新 plan 取代。

root bootstrap 先重算並核對固定交易，實際安裝前的 APT hook 在 frontend lock 內驗證 231 個 deb 的 name／version／architecture；post hook 在同鎖內驗證完整 904 列 inventory、270 個聯集套件的 dpkg 狀態與 audit。只有成功後才原子更新 72 名稱的 sudo adapter allowlist；一般 job 仍只能驗證預裝依賴。

root 收據綁定本次 execution 與 boot，保存 hook／post-hook、逐檔 dpkg、services／sockets 差異。完成後 CAS 回保留原 startup 完整 body 的 fence，避免回到第一次不確定 POST 使用的 fingerprint。所有 CAS 回應路徑都須有對應 requestId 的成功 DONE 與 fresh exact metadata readback；不能用 HTTP 回應、空 operation list 或相同文字推定原請求已結束。原受控 boot 的四個 extension READY 必須在本次 COMMIT 之後、無 FAILED，且 fresh RUNNING 與四條 native protocol quiet。若需自然關機後正常啟動，另以本輪受審 nonce／kernel boot ID／UTC BEGIN—END 區間驗當次 startup，不能跨 boot 靠 serial offset 借用舊 READY。持久化完整 fence 值／hash／fingerprint 與終態後，才清除自己的 HOLD。任何變更階段例外均保留 HOLD，第一次 CAS 未確認時不自動 rollback。不自動移除共用 libraries；由主責依負收據續接。

replay 使用原生 dpkg status、APT config／indexes 與真 resolver；隔離的 apt/dpkg hook 實裝使用相同 231 組的 synthetic deb payload，驗證鎖與 hook 行為。這不是 native maintainer scripts 或完整 filesystem 的重播。native 安裝與後續 self-hosted 綠→1px screenshot 紅→還原綠須另有實際 run／job／artifact 收據。

## 本輪原生結果與尚缺證據

`2026-10-23(Fri) 18:30:03 UTC`，R1 的受控 boot `925f4bb2-6187-4e0b-8a44-9c27acec2ee7` 已完成上述固定 231 個新裝、270 套件逐檔狀態／版本／架構驗證、完整 904 列 inventory 與空 audit，0 upgrade／remove／downgrade。收據 payload SHA256 `85e8ba31a6277e47f5605663cd8e9f4ac33bf2b5d531fd60ceb228ddb474232e`。原生服務差異是 baseline 已存在的 `packagekit.service` 轉 active，以及三個 transient system service 結束／轉 inactive；TCP／UDP 監聽增減為零。這不等於全部服務驗收。

原 R5 首次 CAS 因 transport timeout 未確認，負收據保留；R1 resume 有原生 successful DONE，但其 parser 無法從 serial console 的 logger 前綴、交錯重複與截斷傳送組成收據，之後又因 gcloud reauthentication 失效退出。只讀重組已以同 boot／index 的唯一完整字塊、strict base64 與 COMMIT SHA 核實原生收據，不能將原 R1 改寫為 PASS。

R2 的 Claude exact-artifact 複審實測出「關機 serial 回空、offset 為零，新開機借舊 READY 假通過」而 REJECT，該候選未執行；原 8 個 mutation 的宣稱亦更正為 7 個行為反證加 1 個參數 pin，負收據保留。R3 候選移除跨 boot offset 與關機時讀 serial，保留原 startup 完整 body，僅以新 nonce／當前 kernel boot ID／UTC BEGIN—END 包住。正常新開機必須有 new native lastStart，最新有效 BEGIN—END 區間內四 READY 皆有且無 FAILED；較新的 BEGIN 若未完成，不能借較早成功。13 組 decoder、47 組流程及 12 個行為變異反證通過，新增 shell wrapper 也在開發機以 stub body 驗證；這些均不替代 native。R3 已取得該輪 Claude exact ACCEPT（10/10/10，Live8-static），審後 scratch replay 及 source10/10、prior67/67 也完成；仍須有效登入及 fresh native gates，不能視為 live 通過。不重裝套件、不手動清 HOLD。原安裝 boot 與新 startup 的 readiness boot 分開記錄。

`2026-10-24(Sat)` apply3 已以明確 Joyce account／CI project 的 fresh describe 證實登入有效，原 R3 source10／prior67／acceptance／shared84／helpers／own HOLD／B metadata 與指紋均相符。單 `startup-script` CAS 到 C3 `546b032d0ab7bcd5e8f5b1781cb1334660b3f44014e926deb23a22b77451ba40`，本輪 request `8d43caf3-28d0-4123-9e19-ab622a3cc78e` 的原生 successful DONE 已確認，新指紋 `vXYNgi_gWhk=`，其他 11 key 原樣。正常新 boot `d702a504-591d-4f91-979e-8ba492e24c01` 印出本輪 BEGIN 與三條 READY，但 600 秒內未有 `JCV_p2_PARALLEL_READY`／END；R3 於 `2026-10-24(Sat) 00:47:04 UTC` 以 `four current bootstrap READY/quiet not confirmed` exit 1，無 `after.json`。最後 P2 訊息在既有 network service stopped 附近，尚不足以證明根因。

該輪歷史狀態 `STOP_NATIVE_READINESS_TIMEOUT`：當時 own HOLD 仍在，P1–P4 CI 暫停收工作；`wake.lock` 已隨 R3 退出釋放。沒有重跑 R3／R2、重裝、手清 HOLD、修改 lane 或啟動 Visual 反證。當時須先以窄工單查清原生 startup／pending unit，另有 exact review／replay 的續接才能驗收並交回 admission；不能盲重入已留 runtime 的 R3、回 A 或放寬 READY 斷言。

該輪權威負收據：`/home/chenkuichen/app/test/.tmp/codex-handoffs/2026-10-24-visual-gate-apply3.md`；原件在 `webkit-apply2/recovery-r3/{fence-confirmed.json,readiness-serial.txt,failure.json}`。shared native snapshot refresh 只記已變 C3 與 readiness 拒絕，不能視為本任務 PASS。當時 self-hosted 綠紅綠均待完成；後續收尾證據見下節，本 PR 不 merge。

## 正常開機恢復與本次 Visual 收尾

`2026-10-24(Sat) 09:40:55 +0800` 正常開機，boot `1295c7d8-7358-4e4c-8291-a8d7cba0cda9` 的同 nonce／boot／時間範圍四條 READY、END 與 startup exit0 已驗，沒有對應 FAILED；Claude exact 審查及主責真 serial replay 後，四 lane quiet／完整終態落盤並於 `2026-10-24(Sat) 10:01:54 +0800` 精確清除 own HOLD。恢復走新受審 readiness 入口，只修 duplicate-BEGIN 判讀，READY／FAILED 斷言沒有放寬。原 queued P1／P3 jobs 隨後自然開始。現況是 `PASS_READINESS_AND_NATURAL_CI_RECOVERY`，CI admissions 已恢復；這不追認上輪 R3 成功，也不代表 Visual 綠紅綠。恢復權威交接：`/home/chenkuichen/app/test/.tmp/codex-handoffs/2026-10-24-ci-boot-observe.md`。

本次只完成 Visual 與 runbook／PR 收尾，不再改機器設定。首輪使用既有 exact head 的 rerun；每輪完成並保留 artifact 後才推下一個 commit，避免同 PR concurrency 取消尚未完成的證據。1px 反證 commit 只允許第一個 `.daily-waiting-state` 新增 `transform: translateY(1px) !important;`；final 的 CSS 必須與首綠逐 byte 相同。兩個 browser project 必須各有一次 screenshot 像素差失敗，並保存 PR-base expected／head actual／diff PNG；setup、定位、逾時或單一瀏覽器失敗均不算指定反證。

原契約以 GitHub API 的 run／attempt／job／runner／artifact digest 綁定原件，再獨立核對原 root 收據：canonical payload SHA256 `85e8ba31a6277e47f5605663cd8e9f4ac33bf2b5d531fd60ceb228ddb474232e`；Playwright `--with-deps` 前後的兩份 `dpkg-query -W` freeze 都須為 904 列、SHA256 `ee3d87a7333dec957df0f3a8f468902eb8e7cd93b9282bdd3ce890010db60baf`，270 套件逐筆名稱／版本相符，APT 計畫不得新增／配置／移除任何套件。72 個指定名稱的 installed 狀態由 job 直接查驗；其餘狀態／架構是透過 byte-identical inventory 繼承原 root post-hook 驗證，不冒稱 job 另查全部 270 狀態。

本次原生首綠與 1px 紅已通過收據核對，還原綠須依下表的 final exact-head 入口驗收；最終 exact-head Visual、`verify-local`、`pr-scope` 必須另讀同一 SHA 的 completed／success，舊版本綠燈不替代。最終 SHA／run／job 的權威讀回會放在 PR #1512 body 與 `/home/chenkuichen/app/test/.tmp/codex-handoffs/2026-10-24-visual-gate-final.md`；文件不能在產生自己的 commit 前預知該 commit 的 SHA／run ID，不能因此虛填。

### Self-hosted 綠→1px 紅→還原綠收據

| 階段             | exact head                                 | native run／attempt／job／runner                                                                                                                                                                                                            | artifact                                                                                                       | 結果與終態入口                                                                                   |
| ---------------- | ------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------ |
| 首綠             | `5784c3a2f7f8053a3564dbdc594e0f1c988692ca` | [run39960517369 / attempt2](https://github.com/qw2811569/portfolio-dashboard/actions/runs/39960517369/attempts/2)；[job120763923374](https://github.com/qw2811569/portfolio-dashboard/actions/runs/39960517369/job/120763923374)；runner662 | [12547452947](https://github.com/qw2811569/portfolio-dashboard/actions/runs/39960517369/artifacts/12547452947) | 兩個 browser project passed；0 unexpected／skip／flaky                                           |
| 1px 紅           | `66e506f4409f6431129cf9409bc1efc5cc9b5103` | [run40061480668 / attempt1](https://github.com/qw2811569/portfolio-dashboard/actions/runs/40061480668/attempts/1)；[job120775738789](https://github.com/qw2811569/portfolio-dashboard/actions/runs/40061480668/job/120775738789)；runner664 | [12547448844](https://github.com/qw2811569/portfolio-dashboard/actions/runs/40061480668/artifacts/12547448844) | 兩個 project 均為 screenshot difference；Chromium 16,984／WebKit 66,110 pixels；不是 setup／逾時 |
| 還原綠／最終驗收 | 本文件所在 PR 的最終 exact head            | [PR #1512 Checks](https://github.com/qw2811569/portfolio-dashboard/pull/1512/checks)；以該 SHA 的 Visual、`verify-local`、`pr-scope` completed／success 為準                                                                                | 最終 run／job／artifact／SHA 在 PR body 與本輪交接讀回                                                         | 首綠與紅不能替代這一輪；final CSS 必須等於首綠原始 bytes                                         |

首綠 ZIP SHA256 `772cf467b8038595919faad31ff3a2d377ae9b03be63dda9b3e5f75ddcecfc7f`；1px 紅 ZIP SHA256 `8ec675ddef7c26aa1b74146da59cfa57c72082298b421811c9c311c7a618ccdc`。兩輪 Playwright 前後 freeze 均為上述固定 904 列／SHA，270 套件逐筆核對成功；comparison base 同為 `9b2b48cecdb087db6216c4fc7f0b84760355eb2b`。兩份 raw artifact 與各瀏覽器 expected／actual／diff 均保留；主責已實開兩份首綠 PR-base 圖與兩瀏覽器紅燈 actual／diff。

首綠與 1px 紅兩輪均以 Claude 已審 verifier（SHA256 `91022319981d700977c1408e8ef17f71f2b00c02e793568cdc25bef84da3fd40`）核對；還原後 bb89 輪以同一 SHA 核對得到完整 freeze REJECT，負收據保留；本人後續精確單列批准的 reader 見下節，不追認原契約通過。證據根 `/home/chenkuichen/app/test/.tmp/visual-gate-final-20261024/`，每輪保存 GitHub API metadata、ZIP digest、原始 JSON／PNG、套件與版本差異核對。這些收據只證明 daily-waiting 兩個 viewport 的指定回歸鏈；PR 轉 ready 仍須主責核實 final 同 SHA 全部適用 checks，且不 merge。

## PR #1512 本人批准的唯一 zlib 版本差異

本人於 `2026-10-24(Sat)` 約 17:00（Asia/Taipei）明示選 A「只寬容 zlib 這一個版本（推薦）」，原話：

> 只接受 zlib 這一個精確的版本差異，其他任何套件不同照樣擋；Claude 審過、新版本重跑全綠才算完成。另開一張單處理「系統套件會自動更新、每次都可能觸發」的根本問題。

唯一批准是 `zlib1g:amd64`（architecture `amd64`）從 `1:1.3.dfsg-3.1ubuntu2.2` 到 `1:1.3.dfsg-3.1ubuntu2.3`。`scripts/verify-visual-zlib-evidence.py` 以固定 digest 的首綠 ZIP 讀取兩份相同的 904 列 freeze，先驗原 SHA，再只替換這一列，獨立推出 expected SHA `f8871583d7c64c6025ff0a5ab9d15b77702b53973c1b37d17fd9753a1ffe0237`。它不以 final actual、proposal candidate 或新 job 的計畫當 oracle。原 91022319 verifier、原 proposal 與所有負收據原樣保留。

新 reader 核對 exact head／PR1512／run／attempt／專用 runner／artifact digest、ZIP 每個 member、兩份 freeze、原 270 集合名稱／版本、空 APT plan、CSS 還原、同 comparison base 與兩瀏覽器無 retry 的 success。以 `git diff-tree -r -z --no-renames --name-only` 直接比較 tree，NUL 分隔且路徑原樣比對，不受 `core.quotePath` 與操作者 diff 偏好設定影響；相對首綠只准六檔變動：原 preflight 與其 Python test、runbook、新 reader 與其 Python test、既有 visualGateConfig test；兩個產證 preflight 檔逐 byte 固定於 `242dc936e816cf032818e0a4eedc184a6cdd94e1`，執行的 reader 必須等於 head 裡的版本。第二個差異、不同 zlib 版本／架構、缺列／多列或不完整證據立即拒絕，停止續接，不自行加例外。這支 reader 由主責在下載原生 artifact 後執行；workflow 綠燈本身不代表 reader 已接受。

```bash
python3 scripts/verify-visual-zlib-evidence.py \
  --folder /home/chenkuichen/app/test/.tmp/visual-zlib-20261024/new-green \
  --first-zip /home/chenkuichen/app/test/.tmp/visual-gate-final-20261024/first-green/artifact.zip \
  --root-receipt /home/chenkuichen/app/test/.tmp/visual-gate-20261023/webkit-apply2/recovery-r3/native-install-receipt.json \
  --head <NEW_EXACT_HEAD> --attempt <NEW_ATTEMPT>
```

兩份 freeze 是前置與 build 階段取樣，均早於 screenshot 比較，不宣稱涵蓋整個 job 前後。72 狀態直接查驗，其餘 installed／architecture 承接原 root 收據；zlib 升級來源／執行者未證。zlib 回到 `.2`、出現任何其他 freeze 狀態，或 comparison base 改變，一律拒絕並停下另判；不自動回落 910 契約，也不自行擴大例外。這次精確例外不等於容許任意系統更新，也不證明整個 browser 依賴閉包沒變。另開根因 issue，區分已證版本差與尚未證實的自動更新機制。

本輪原件、批准原話、Claude 窄審、正負測試、同新 head 的 Visual／`verify-local`／最新 `pr-scope` 終態及根因 issue 號，統一記在 `/home/chenkuichen/app/test/.tmp/codex-handoffs/2026-10-24-visual-zlib.md` 與 PR body。以 `git show <NEW_EXACT_HEAD>:<path> | sha256sum` 獨立核對四個受審檔（reader、其 Python test、visualGateConfig test、runbook），必須等於最終窄審 ACCEPT 的 subject；不只看 reader 自報的 `readerSha256`。reader 自報值亦須一致，不符即不算接受。全部 completed／success 且新 reader 接受才能 ready；不能沿用 bb89 綠燈，不 merge，不更改 CI metadata／IAM／計費或正式機。

## 2026-10-28(Wed) successor 接上 main 的授權

本人允許「六檔＋為整合 main 而動到的檔案」，仍要求新 self-hosted 綠／1px 紅／還原綠、同 final head required checks 及 Claude 10/10/10。舊六檔判決、904 列 freeze、唯一 zlib 例外與兩個 producer 固定 bytes 不變。

本次 main 固定 `d93db8ac37d397345f4aa78e7684d675205ea8cf`；逐檔整合參考 commit 固定 `6f9ada38b07a2ad7cd6cd6f1867f8c23546324aa`。以首綠 FIRST_HEAD 對該參考 tree 的差集，扣除原六檔，得到下表；每個路徑必須也屬 `git merge-base FIRST_HEAD main` 到 pinned main 的差集。candidate 除六檔外，mode/type/blob（含刪除）必須逐項等於該參考 tree，不可自動接納日後 main 或 candidate 的新增路徑。runbook 歷史段落的 comparison base／六檔規則屬原 #1512；successor 使用本節固定新 base，CSS 必須等於 pinned main 的原始 bytes。

另驗整合參考相對 main 的差異只能落在原 Visual 路徑或原六檔，拒絕 reference 修改／回退 main-only 內容。理由欄只證明路徑分類與固定 reference 的內容；原淨 patch 的內容等價由獨立 merge-tree proof 與 Claude 審查證明。現行 reader 用 `ls-tree` 全 entry 取代歷史 `diff-tree` 範例，`--pr` 必填。

重現：`python3` 載入 `scripts/verify-visual-zlib-evidence.py` 後呼叫 `check_integration_scope(repo, head)`，回傳路徑、mode/type/blob 及理由；原 `check_head_scope` 仍拒絕清單外任何檔案。新 reader 執行時使用 `--pr <SUCCESSOR> --head <FINAL_HEAD>`，由主責對外部 GitHub receipts 的 PR/head/run/job/digest 再讀回。

| 超出六檔的整合路徑（相對首綠）                                                     | 整合理由                                                |
| ---------------------------------------------------------------------------------- | ------------------------------------------------------- |
| `.github/README-workflows.md`                                                      | 保留原 Visual 淨變更並接上 main；固定逐 byte 的整合結果 |
| `.github/workflows/ci.yml`                                                         | 保留 pinned main 的檔案／刪除                           |
| `CLAUDE.md`                                                                        | 保留 pinned main 的檔案／刪除                           |
| `README.md`                                                                        | 保留 pinned main 的檔案／刪除                           |
| `api/__diag/storage.js`                                                            | 保留 pinned main 的檔案／刪除                           |
| `api/_lib/append-log-store.js`                                                     | 保留 pinned main 的檔案／刪除                           |
| `api/_lib/daily-snapshot.js`                                                       | 保留 pinned main 的檔案／刪除                           |
| `api/_lib/finmind-day-cache.js`                                                    | 保留 pinned main 的檔案／刪除                           |
| `api/_lib/hybrid-store.js`                                                         | 保留 pinned main 的檔案／刪除                           |
| `api/_lib/morning-note.js`                                                         | 保留 pinned main 的檔案／刪除                           |
| `api/finmind.js`                                                                   | 保留 pinned main 的檔案／刪除                           |
| `api/research-extract.js`                                                          | 保留 pinned main 的檔案／刪除                           |
| `config/ci-runner-migration.json`                                                  | 保留原 Visual 淨變更並接上 main；固定逐 byte 的整合結果 |
| `config/ci-verify-local-steps.json`                                                | 保留 pinned main 的檔案／刪除                           |
| `config/finite-flow-ratchet-baseline.json`                                         | 保留 pinned main 的檔案／刪除                           |
| `config/no-promise-copy-exceptions.json`                                           | 保留 pinned main 的檔案／刪除                           |
| `config/optimistic-merge-policy.json`                                              | 保留 pinned main 的檔案／刪除                           |
| `config/raw-number-ratchet-baseline.json`                                          | 保留 pinned main 的檔案／刪除                           |
| `config/raw-number-ratchet-dispositions.json`                                      | 保留 pinned main 的檔案／刪除                           |
| `docs/audits/2026-07-project-backlog/README.md`                                    | 保留 pinned main 的檔案／刪除                           |
| `docs/audits/2026-07-project-backlog/outside-worklist-triage.json`                 | 保留 pinned main 的檔案／刪除                           |
| `docs/audits/INDEX.md`                                                             | 保留 pinned main 的檔案／刪除                           |
| `docs/audits/bug-repros/issue-1526.md`                                             | 保留 pinned main 的檔案／刪除                           |
| `docs/audits/raw-number-shepherd-1538-20261028-review.md`                          | 保留 pinned main 的檔案／刪除                           |
| `docs/audits/raw-number-shepherd-1540-20261028-review.md`                          | 保留 pinned main 的檔案／刪除                           |
| `docs/audits/raw-number-shepherd-1541-20261028-review.md`                          | 保留 pinned main 的檔案／刪除                           |
| `docs/decisions/2026-07-24-per-section-trio-retro.md`                              | 保留 pinned main 的檔案／刪除                           |
| `docs/decisions/2026-07-29-stale-green-and-declared-but-unwired-controls.md`       | 保留 pinned main 的檔案／刪除                           |
| `docs/decisions/2026-10-15-chips-day-complete-authority.md`                        | 保留 pinned main 的檔案／刪除                           |
| `docs/decisions/2026-10-25-optimistic-merge.md`                                    | 保留 pinned main 的檔案／刪除                           |
| `docs/decisions/by-topic/governance.md`                                            | 保留 pinned main 的檔案／刪除                           |
| `docs/decisions/index.md`                                                          | 保留 pinned main 的檔案／刪除                           |
| `docs/design-handoff/2026-06-09設計交接檔/project/v2/CHIPS-PAGE-DESIGN-LOCK.md`    | 保留 pinned main 的檔案／刪除                           |
| `docs/design-handoff/2026-06-09設計交接檔/project/v2/HOLDINGS-PAGE-DESIGN-LOCK.md` | 保留 pinned main 的檔案／刪除                           |
| `docs/design-handoff/2026-06-09設計交接檔/project/v2/NAV-HEADER-DESIGN-LOCK.md`    | 保留 pinned main 的檔案／刪除                           |
| `docs/reviews/2026-10-23-header-sync-raw-number-review.md`                         | 保留 pinned main 的檔案／刪除                           |
| `docs/reviews/2026-10-24-d3-raw-number-retirements.md`                             | 保留 pinned main 的檔案／刪除                           |
| `docs/reviews/2026-10-24-header-sync-ratchet-revalidation-r2.md`                   | 保留 pinned main 的檔案／刪除                           |
| `docs/reviews/2026-10-24-header-sync-ratchet-revalidation-r3.md`                   | 保留 pinned main 的檔案／刪除                           |
| `docs/reviews/2026-10-24-header-sync-ratchet-revalidation.md`                      | 保留 pinned main 的檔案／刪除                           |
| `docs/reviews/2026-10-25-d3-prefix-1523-review.md`                                 | 保留 pinned main 的檔案／刪除                           |
| `docs/reviews/2026-10-25-header-d8-sync-integration.md`                            | 保留 pinned main 的檔案／刪除                           |
| `docs/reviews/2026-10-25-prefix-1530-ratchet-revalidation.md`                      | 保留 pinned main 的檔案／刪除                           |
| `docs/reviews/2026-10-27-d3-prefix-1550-review.md`                                 | 保留 pinned main 的檔案／刪除                           |
| `docs/reviews/2026-10-27-linear-1530-revalidation.md`                              | 保留 pinned main 的檔案／刪除                           |
| `docs/reviews/2026-10-27-prefix-1529-ratchet-revalidation.md`                      | 保留 pinned main 的檔案／刪除                           |
| `docs/reviews/2026-10-27-replacement-1533-asof-revalidation.md`                    | 保留 pinned main 的檔案／刪除                           |
| `docs/reviews/2026-10-27-replacement-1533-main-ff8f528d-review.md`                 | 保留 pinned main 的檔案／刪除                           |
| `docs/reviews/2026-10-27-replacement-1559-main-29a3d4fe-review.md`                 | 保留 pinned main 的檔案／刪除                           |
| `docs/reviews/2026-10-27-replacement-1560-main-8edda2ee-review.md`                 | 保留 pinned main 的檔案／刪除                           |
| `docs/round2-1540-on-1541-20261028/claude-subject-review.md`                       | 保留 pinned main 的檔案／刪除                           |
| `docs/runbooks/INDEX.md`                                                           | 保留原 Visual 淨變更並接上 main；固定逐 byte 的整合結果 |
| `docs/runbooks/vm-full-stack-sync.md`                                              | 保留 pinned main 的檔案／刪除                           |
| `docs/runbooks/vm-release-retention.md`                                            | 保留 pinned main 的檔案／刪除                           |
| `package.json`                                                                     | 保留 pinned main 的檔案／刪除                           |
| `scripts/audit-kb-availability.mjs`                                                | 保留 pinned main 的檔案／刪除                           |
| `scripts/backlog-tracker.mjs`                                                      | 保留 pinned main 的檔案／刪除                           |
| `scripts/backtest.mjs`                                                             | 保留 pinned main 的檔案／刪除                           |
| `scripts/check-chips-lock-anchor.mjs`                                              | 保留 pinned main 的檔案／刪除                           |
| `scripts/check-critical-checkjs.mjs`                                               | 保留 pinned main 的檔案／刪除                           |
| `scripts/check-fidelity-skips.mjs`                                                 | 保留 pinned main 的檔案／刪除                           |
| `scripts/check-header-price-sync.mjs`                                              | 保留 pinned main 的檔案／刪除                           |
| `scripts/check-hooks-wired.mjs`                                                    | 保留 pinned main 的檔案／刪除                           |
| `scripts/check-target-provenance-writers.mjs`                                      | 保留 pinned main 的檔案／刪除                           |
| `scripts/check-test-output-isolation.mjs`                                          | 保留 pinned main 的檔案／刪除                           |
| `scripts/ci-static-without-launcher.mjs`                                           | 保留 pinned main 的檔案／刪除                           |
| `scripts/compose-agent-brief.test.sh`                                              | 保留 pinned main 的檔案／刪除                           |
| `scripts/dispatch-supervise.test.sh`                                               | 保留 pinned main 的檔案／刪除                           |
| `scripts/hpi-history-export.mjs`                                                   | 保留 pinned main 的檔案／刪除                           |
| `scripts/launch-claude-vm-cwd.test.sh`                                             | 保留 pinned main 的檔案／刪除                           |
| `scripts/launch-claude-vm-redaction.test.sh`                                       | 保留 pinned main 的檔案／刪除                           |
| `scripts/launch-codex-cloud.test.sh`                                               | 保留 pinned main 的檔案／刪除                           |
| `scripts/lib/checkjs-directive-guard.mjs`                                          | 保留 pinned main 的檔案／刪除                           |
| `scripts/lib/finmind-research-cli.mjs`                                             | 保留 pinned main 的檔案／刪除                           |
| `scripts/lib/main-ci-lock-holder.mjs`                                              | 保留 pinned main 的檔案／刪除                           |
| `scripts/lib/main-ci-safety.mjs`                                                   | 保留 pinned main 的檔案／刪除                           |
| `scripts/lib/merge-batch-state.mjs`                                                | 保留 pinned main 的檔案／刪除                           |
| `scripts/lib/merge-reverify.mjs`                                                   | 保留 pinned main 的檔案／刪除                           |
| `scripts/lib/optimistic-merge-policy.mjs`                                          | 保留 pinned main 的檔案／刪除                           |
| `scripts/lib/podcast-finmind-fetcher.mjs`                                          | 保留 pinned main 的檔案／刪除                           |
| `scripts/main-ci-safety.mjs`                                                       | 保留 pinned main 的檔案／刪除                           |
| `scripts/merge-batch.mjs`                                                          | 保留 pinned main 的檔案／刪除                           |
| `scripts/merge-pr.mjs`                                                             | 保留 pinned main 的檔案／刪除                           |
| `scripts/merge-queue.mjs`                                                          | 保留 pinned main 的檔案／刪除                           |
| `scripts/merge-safety/jcv-main-ci-safety.service`                                  | 保留 pinned main 的檔案／刪除                           |
| `scripts/podcast-momentum-backtest.mjs`                                            | 保留 pinned main 的檔案／刪除                           |
| `scripts/podcast-walk-forward-smoke.mjs`                                           | 保留 pinned main 的檔案／刪除                           |
| `scripts/redact-secrets-stream.test.sh`                                            | 保留 pinned main 的檔案／刪除                           |
| `scripts/replay-optimistic-merges.mjs`                                             | 保留 pinned main 的檔案／刪除                           |
| `scripts/run-monthly-restore-rehearsal.mjs`                                        | 保留 pinned main 的檔案／刪除                           |
| `scripts/test-finmind-research-entries.mjs`                                        | 保留 pinned main 的檔案／刪除                           |
| `scripts/test-launcher-smoke.mjs`                                                  | 保留 pinned main 的檔案／刪除                           |
| `scripts/vm-release-retention.mjs`                                                 | 保留 pinned main 的檔案／刪除                           |
| `src/components/Header.jsx`                                                        | 保留 pinned main 的檔案／刪除                           |
| `src/components/chips/ChipsPanel.jsx`                                              | 保留 pinned main 的檔案／刪除                           |
| `src/components/common/AsOfLabel.jsx`                                              | 保留 pinned main 的檔案／刪除                           |
| `src/components/common/StaleBadge.jsx`                                             | 保留 pinned main 的檔案／刪除                           |
| `src/components/holdings/HoldingDrillPane.jsx`                                     | 保留 pinned main 的檔案／刪除                           |
| `src/components/holdings/HoldingsPanel.jsx`                                        | 保留 pinned main 的檔案／刪除                           |
| `src/components/overview/DashboardHeroMetrics.jsx`                                 | 保留 pinned main 的檔案／刪除                           |
| `src/components/overview/DashboardPanel.jsx`                                       | 保留 pinned main 的檔案／刪除                           |
| `src/components/trade/TradePanel.jsx`                                              | 保留 pinned main 的檔案／刪除                           |
| `src/components/watchlist/WatchlistEditor.jsx`                                     | 保留 pinned main 的檔案／刪除                           |
| `src/hooks/useAppRuntime.js`                                                       | 保留 pinned main 的檔案／刪除                           |
| `src/hooks/useAppRuntimeComposer.header.js`                                        | 保留 pinned main 的檔案／刪除                           |
| `src/hooks/useAppRuntimeCoreLifecycle.js`                                          | 保留 pinned main 的檔案／刪除                           |
| `src/hooks/useAppRuntimeWorkflows.js`                                              | 保留 pinned main 的檔案／刪除                           |
| `src/hooks/useMarketData.js`                                                       | 保留 pinned main 的檔案／刪除                           |
| `src/hooks/usePortfolioDerivedData.js`                                             | 保留 pinned main 的檔案／刪除                           |
| `src/hooks/usePortfolioDossierActions.js`                                          | 保留 pinned main 的檔案／刪除                           |
| `src/hooks/usePortfolioPanelsContextComposer.js`                                   | 保留 pinned main 的檔案／刪除                           |
| `src/hooks/useTradeCaptureRuntime.js`                                              | 保留 pinned main 的檔案／刪除                           |
| `src/hooks/useWatchlistActions.js`                                                 | 保留 pinned main 的檔案／刪除                           |
| `src/index.css`                                                                    | 保留 pinned main 的檔案／刪除                           |
| `src/lib/appMessages.js`                                                           | 保留 pinned main 的檔案／刪除                           |
| `src/lib/asOfPresentation.js`                                                      | 保留 pinned main 的檔案／刪除                           |
| `src/lib/backtestRuntime.js`                                                       | 保留 pinned main 的檔案／刪除                           |
| `src/lib/chipsCoreDomain.js`                                                       | 保留 pinned main 的檔案／刪除                           |
| `src/lib/chipsCoreWinner.js`                                                       | 保留 pinned main 的檔案／刪除                           |
| `src/lib/chipsDayCompleteness.js`                                                  | 保留 pinned main 的檔案／刪除                           |
| `src/lib/dashboardMetricMeaning.js`                                                | 保留 pinned main 的檔案／刪除                           |
| `src/lib/dataAdapters/finmindClient.js`                                            | 保留 pinned main 的檔案／刪除                           |
| `src/lib/dataAdapters/twseMarginAdapter.js`                                        | 保留 pinned main 的檔案／刪除                           |
| `src/lib/ownerTargetReport.js`                                                     | 保留 pinned main 的檔案／刪除                           |
| `src/lib/portfolioHeadlineEnvelope.js`                                             | 保留 pinned main 的檔案／刪除                           |
| `src/lib/portfolioUtils.js`                                                        | 保留 pinned main 的檔案／刪除                           |
| `src/lib/priceEnvelope.js`                                                         | 保留 pinned main 的檔案／刪除                           |
| `src/lib/priceSyncPresentation.js`                                                 | 保留 pinned main 的檔案／刪除                           |
| `src/lib/targetEligibility.js`                                                     | 保留 pinned main 的檔案／刪除                           |
| `src/lib/targetReportMerge.js`                                                     | 保留 pinned main 的檔案／刪除                           |
| `src/lib/watchlistPanelHelpers.js`                                                 | 保留 pinned main 的檔案／刪除                           |
| `src/lib/watchlistUtils.js`                                                        | 保留 pinned main 的檔案／刪除                           |
| `src/lib/weeklyExportViewModel.js`                                                 | 保留 pinned main 的檔案／刪除                           |
| `tests/api/_lib/chips-snapshot-store.test.js`                                      | 保留 pinned main 的檔案／刪除                           |
| `tests/api/append-log-policy-contract.test.js`                                     | 保留 pinned main 的檔案／刪除                           |
| `tests/api/chips-core-observation-s2.test.js`                                      | 保留 pinned main 的檔案／刪除                           |
| `tests/api/chips-day-completeness.test.js`                                         | 保留 pinned main 的檔案／刪除                           |
| `tests/api/chips-holdings-lkg-admission.test.jsx`                                  | 保留 pinned main 的檔案／刪除                           |
| `tests/api/finmind-contract-errors.test.js`                                        | 保留 pinned main 的檔案／刪除                           |
| `tests/api/finmind.officialFirst.test.js`                                          | 保留 pinned main 的檔案／刪除                           |
| `tests/api/hybrid-store-consumers.test.js`                                         | 保留 pinned main 的檔案／刪除                           |
| `tests/api/hybrid-store-read-contract.test.js`                                     | 保留 pinned main 的檔案／刪除                           |
| `tests/api/research-extract.test.js`                                               | 保留 pinned main 的檔案／刪除                           |
| `tests/components/Header.test.jsx`                                                 | 保留 pinned main 的檔案／刪除                           |
| `tests/components/StaleBadge.test.jsx`                                             | 保留 pinned main 的檔案／刪除                           |
| `tests/components/chips/ChipsPanel.test.jsx`                                       | 保留 pinned main 的檔案／刪除                           |
| `tests/components/dashboardMetricMeaning.test.jsx`                                 | 保留 pinned main 的檔案／刪除                           |
| `tests/components/dashboardPanel.test.jsx`                                         | 保留 pinned main 的檔案／刪除                           |
| `tests/components/dashboardReadings.test.jsx`                                      | 保留 pinned main 的檔案／刪除                           |
| `tests/design-fidelity/chips-disclosure.test.jsx`                                  | 保留 pinned main 的檔案／刪除                           |
| `tests/design-fidelity/chips.test.jsx`                                             | 保留 pinned main 的檔案／刪除                           |
| `tests/design-fidelity/nav-sync-runtime.test.jsx`                                  | 保留 pinned main 的檔案／刪除                           |
| `tests/design-fidelity/nav-sync-status.test.jsx`                                   | 保留 pinned main 的檔案／刪除                           |
| `tests/design-fidelity/nav.test.jsx`                                               | 保留 pinned main 的檔案／刪除                           |
| `tests/design-fidelity/trade.test.jsx`                                             | 保留 pinned main 的檔案／刪除                           |
| `tests/design-fidelity/watchlist.test.jsx`                                         | 保留 pinned main 的檔案／刪除                           |
| `tests/e2e/accuracyGate.spec.mjs`                                                  | 保留 pinned main 的檔案／刪除                           |
| `tests/e2e/chipsDegradedStorage.spec.mjs`                                          | 保留 pinned main 的檔案／刪除                           |
| `tests/e2e/chipsVerdictTrack.spec.mjs`                                             | 保留 pinned main 的檔案／刪除                           |
| `tests/e2e/dashboardMetricMeaning.spec.mjs`                                        | 保留 pinned main 的檔案／刪除                           |
| `tests/e2e/dataErrorStates.spec.mjs`                                               | 保留 pinned main 的檔案／刪除                           |
| `tests/e2e/drawerBackgroundInert.spec.mjs`                                         | 保留 pinned main 的檔案／刪除                           |
| `tests/e2e/fixtures/chips-core-lkg-responses.json`                                 | 保留 pinned main 的檔案／刪除                           |
| `tests/e2e/fixtures/global-tap-target-inventory.json`                              | 保留 pinned main 的檔案／刪除                           |
| `tests/e2e/headerPnlVisible.spec.mjs`                                              | 保留 pinned main 的檔案／刪除                           |
| `tests/e2e/hpiConsumersEndToEnd.spec.mjs`                                          | 保留 pinned main 的檔案／刪除                           |
| `tests/e2e/manualTargetReport.spec.mjs`                                            | 保留 pinned main 的檔案／刪除                           |
| `tests/e2e/marketFeedbackLoop.spec.mjs`                                            | 保留 pinned main 的檔案／刪除                           |
| `tests/e2e/ownerHoldingsRepair.spec.mjs`                                           | 保留 pinned main 的檔案／刪除                           |
| `tests/e2e/watchlistInstrumentType.spec.mjs`                                       | 保留 pinned main 的檔案／刪除                           |
| `tests/fixtures/deploy/retention-live-20261017.json`                               | 保留 pinned main 的檔案／刪除                           |
| `tests/fixtures/header-price-sync/as-of-9d2aaf63.json`                             | 保留 pinned main 的檔案／刪除                           |
| `tests/fixtures/header-price-sync/as-of-a2586c95.json`                             | 保留 pinned main 的檔案／刪除                           |
| `tests/fixtures/header-price-sync/as-of-b11eb37e.json`                             | 保留 pinned main 的檔案／刪除                           |
| `tests/fixtures/header-price-sync/as-of-consumer.mjs`                              | 保留 pinned main 的檔案／刪除                           |
| `tests/fixtures/header-price-sync/history-1530/main/as-of-9d2aaf63.json`           | 保留 pinned main 的檔案／刪除                           |
| `tests/fixtures/header-price-sync/history-1530/main/as-of-a2586c95.json`           | 保留 pinned main 的檔案／刪除                           |
| `tests/fixtures/header-price-sync/history-1530/main/as-of-b11eb37e.json`           | 保留 pinned main 的檔案／刪除                           |
| `tests/fixtures/header-price-sync/history-1530/pr/as-of-9d2aaf63.json`             | 保留 pinned main 的檔案／刪除                           |
| `tests/fixtures/header-price-sync/history-1530/pr/as-of-a2586c95.json`             | 保留 pinned main 的檔案／刪除                           |
| `tests/fixtures/header-price-sync/history-1530/pr/as-of-b11eb37e.json`             | 保留 pinned main 的檔案／刪除                           |
| `tests/hooks/backupImportBootstrapRace.test.jsx`                                   | 保留 pinned main 的檔案／刪除                           |
| `tests/hooks/backupImportManualAsync.test.jsx`                                     | 保留 pinned main 的檔案／刪除                           |
| `tests/hooks/manualTargetReport.test.jsx`                                          | 保留 pinned main 的檔案／刪除                           |
| `tests/hooks/portfolioHeadlineNaturalPaths.test.jsx`                               | 保留 pinned main 的檔案／刪除                           |
| `tests/hooks/useAppRuntimeComposer.test.jsx`                                       | 保留 pinned main 的檔案／刪除                           |
| `tests/hooks/useMarketData.feedbackLoop.test.jsx`                                  | 保留 pinned main 的檔案／刪除                           |
| `tests/hooks/useMarketData.test.jsx`                                               | 保留 pinned main 的檔案／刪除                           |
| `tests/hooks/usePortfolioDerivedData.test.jsx`                                     | 保留 pinned main 的檔案／刪除                           |
| `tests/hooks/usePortfolioPanelsContextComposer.test.js`                            | 保留 pinned main 的檔案／刪除                           |
| `tests/hooks/useWatchlistActions.test.jsx`                                         | 保留 pinned main 的檔案／刪除                           |
| `tests/lib/dashboardHeroMetricsV3Realign.test.js`                                  | 保留 pinned main 的檔案／刪除                           |
| `tests/lib/dataAdapters/twseMarginAdapter.range-attribution.test.js`               | 保留 pinned main 的檔案／刪除                           |
| `tests/lib/portfolioHeadlineEnvelope.test.js`                                      | 保留 pinned main 的檔案／刪除                           |
| `tests/lib/portfolioUtils.test.js`                                                 | 保留 pinned main 的檔案／刪除                           |
| `tests/lib/watchlistUtils.test.js`                                                 | 保留 pinned main 的檔案／刪除                           |
| `tests/lib/weeklyExportViewModel.test.js`                                          | 保留 pinned main 的檔案／刪除                           |
| `tests/scripts/backlog-tracker.test.mjs`                                           | 保留 pinned main 的檔案／刪除                           |
| `tests/scripts/check-critical-checkjs.test.mjs`                                    | 保留 pinned main 的檔案／刪除                           |
| `tests/scripts/check-main-health.test.mjs`                                         | 保留 pinned main 的檔案／刪除                           |
| `tests/scripts/check-raw-number-ratchet.test.mjs`                                  | 保留 pinned main 的檔案／刪除                           |
| `tests/scripts/check-target-provenance-writers.test.mjs`                           | 保留 pinned main 的檔案／刪除                           |
| `tests/scripts/check-workflow-readme-matches-ci.test.js`                           | 保留 pinned main 的檔案／刪除                           |
| `tests/scripts/chips-lock-gates.test.mjs`                                          | 保留 pinned main 的檔案／刪除                           |
| `tests/scripts/helpers/legacy-merge-tools.mjs`                                     | 保留 pinned main 的檔案／刪除                           |
| `tests/scripts/hpi-history-export.test.js`                                         | 保留 pinned main 的檔案／刪除                           |
| `tests/scripts/main-ci-repo-identity.test.mjs`                                     | 保留 pinned main 的檔案／刪除                           |
| `tests/scripts/main-ci-safety-entrypoints.test.mjs`                                | 保留 pinned main 的檔案／刪除                           |
| `tests/scripts/main-ci-safety-recovery.test.mjs`                                   | 保留 pinned main 的檔案／刪除                           |
| `tests/scripts/main-ci-safety.test.mjs`                                            | 保留 pinned main 的檔案／刪除                           |
| `tests/scripts/merge-batch-cli.test.mjs`                                           | 保留 pinned main 的檔案／刪除                           |
| `tests/scripts/merge-batch.test.mjs`                                               | 保留 pinned main 的檔案／刪除                           |
| `tests/scripts/merge-pr.test.mjs`                                                  | 保留 pinned main 的檔案／刪除                           |
| `tests/scripts/merge-queue.test.mjs`                                               | 保留 pinned main 的檔案／刪除                           |
| `tests/scripts/merge-reverification-queue.test.mjs`                                | 保留 pinned main 的檔案／刪除                           |
| `tests/scripts/merge-reverify-cli.test.mjs`                                        | 保留 pinned main 的檔案／刪除                           |
| `tests/scripts/merge-reverify.test.mjs`                                            | 保留 pinned main 的檔案／刪除                           |
| `tests/scripts/optimistic-merge-cli-contract.test.mjs`                             | 保留 pinned main 的檔案／刪除                           |
| `tests/scripts/optimistic-merge-entrypoints.test.mjs`                              | 保留 pinned main 的檔案／刪除                           |
| `tests/scripts/optimistic-merge-policy.test.mjs`                                   | 保留 pinned main 的檔案／刪除                           |
| `tests/scripts/test-launcher-smoke.test.js`                                        | 保留 pinned main 的檔案／刪除                           |
| `tests/scripts/verify-chain-wiring.test.js`                                        | 保留 pinned main 的檔案／刪除                           |
| `tests/scripts/vmReleaseRetention.test.mjs`                                        | 保留 pinned main 的檔案／刪除                           |
| `tsconfig.checkjs.json`                                                            | 保留 pinned main 的檔案／刪除                           |
| `tsconfig.json`                                                                    | 保留 pinned main 的檔案／刪除                           |

## 2026-10-28(Wed) 現行 freeze 規則：只允許 Debian revision 差異

本人裁決：「同一個套件、主版本號一樣、只是 Ubuntu 補丁編號變的，自動放行並記錄；新增套件、移除套件、主版本變動仍然擋下。畫面一樣要過三關。以後不用每次問你。」精確判定按 [Debian Policy 5.6.12](https://www.debian.org/doc/debian-policy/ch-controlfields.html#s-f-version) 的 `[epoch:]upstream_version[-debian_revision]`：epoch 缺省為 0，以最後一個 `-` 分隔 revision。epoch 和完整 upstream 必須相同，兩邊都存在 revision 且只有 revision 不同才接受；沒有 revision 的 native version 變動、解析失敗、新增／移除／architecture key 變動一律 STOP。不是只比 upstream 的第一位數字。

原 zlib 單列例外**併入此規則**，避免兩套例外相互繞過；前文單列批准、固定 APPROVED digest 與相關 STOP 都是歷史收據，不追認或覆寫原負證據。仍從固定首綠 ZIP 的 BASELINE 讀獨立 oracle，逐列核所有 904 套件版本；不把候選 actual 當 expected。`allowedRevisionDeltas` 收據逐筆記 package、architecture、from、to，包括真實 zlib `.2`→`.3` 和 libbrotli `1.1.0-2build2`→`1.1.0-2ubuntu0.1`。原 dpkg-query 未帶 architecture suffix 的 key 記 `unqualified`，其 architecture 沿用原證據，不宣稱新增直接查驗。

兩個 producer 仍逐 byte 固定，兩份 freeze 必須完全相同，空 APT plan 的 freeze digest 綁定已通過規則的前置 freeze；原 270 package root receipt 對固定 baseline 驗證，當前全部版本依同一條規則判定。這不是更新機制／執行者的證明，也不操作 CI 機器。reader 檔名保留供既有入口使用，schema 改 `visual-revision-approved-evidence/v2`。執行方式沿上一節，必填 `--pr 1585`。

驗收仍是新 exact head 的兩 browser 綠／只加 `translateY(1px)` 的 screenshot-difference 紅／普通 commit 還原綠，再核 final 同 head required checks 與 Claude 10/10/10。全綠才 O_APPEND PR 號到 merge-backlog，由既有 owner 合併；合併讀回後留言並關 #1535。本規則不自動改允許新增／移除套件，或 main 整合 scope／comparison base。


## 2026-10-29(Thu) current main 推進後的線性 successor

#1585 的 source/native 三關保留為歷史證據；等待一般 CI 時 main 推進至 `3da9aa4974275320ad9882ed7465f38755be3240`（#1587），既有 merge guard 因 global paths 拒絕舊 head，未放寬。依本人允許的線性 successor，從此 main 重建；固定整合參考 `0b3111e22971af4fd2c9e8ea384f536813bfa170`。獨立 `git merge-tree --write-tree <new-main> <old-final-head>` 的 tree `75fb3ba36bf6511e416285da6702af1163a1d928` 與實際移植 tree 相同，保留新 main 內容與 #1585 完整淨 patch；不 force push。

現行 COMPARISON_BASE／INTEGRATION_REF 以本節為準；前節 d93db8ac／6f9ada38 與舊三關是歷史。原 225 路徑表的分類保留，以下新增／更新 11 個 main 路徑後，總整合範圍為 232 個；每個 mode/type/blob（含刪除）仍由新固定 reference 逐項鎖定，沒有 wildcard 或動態接受 main。完整 scope 由既有 `check_integration_scope` 重現。freeze 語法、package/architecture/epoch/upstream/revision 判定、舊 ZIP／904 baseline、root 收據、CSS SHA 與兩 producer 原始 bytes 均不變。

| main 推進的路徑 | 整合處置 |
| --- | --- |
| `config/raw-number-ratchet-baseline.json` | 更新既有整合路徑；完整保留 pinned main entry |
| `config/raw-number-ratchet-dispositions.json` | 更新既有整合路徑；完整保留 pinned main entry |
| `docs/audits/2026-10-28-884-raw-number-review.md` | 新增整合路徑；完整保留 pinned main entry |
| `scripts/check-stale-chips-navigation-copy.mjs` | 新增整合路徑；完整保留 pinned main entry |
| `src/components/AppPanels.jsx` | 新增整合路徑；完整保留 pinned main entry |
| `src/components/chips/ChipsPanel.jsx` | 更新既有整合路徑；完整保留 pinned main entry |
| `tests/components/AppPanels.chips-page-name.test.jsx` | 新增整合路徑；完整保留 pinned main entry |
| `tests/design-fidelity/chips-disclosure.test.jsx` | 更新既有整合路徑；完整保留 pinned main entry |
| `tests/e2e/chipsPageName.spec.mjs` | 新增整合路徑；完整保留 pinned main entry |
| `tests/integration/chipsRouteAlias.integration.test.jsx` | 新增整合路徑；完整保留 pinned main entry |
| `tests/scripts/check-stale-chips-navigation-copy.test.mjs` | 新增整合路徑；完整保留 pinned main entry |

新 successor 必須取得自己的綠→1px 紅→還原綠與 final exact-head required checks；#1585 的原生結果不替代本輪。全部通過才 append 新 PR 號，合併讀回後再留言並關 #1535。若 main 再推進，仍由既有 merge guard 判定，不以舊 CI 或 owner bypass 規避。
