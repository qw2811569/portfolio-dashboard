# Launcher deny-read

`scope=ACCIDENTAL_PATH_READ_GUARD`。只支援 Linux Codex local 單一實體 brief。
這是防開工清單意外讀取的 guard。保證以 target、祖先與宣告 aliases 的名稱拓樸穩定為前提；改動發生至輪詢偵測間可能可讀，沒有時間上界。sudo、host procfs、外部工具／daemon、未宣告副本、guardian SIGSTOP 與 D-state 是殘餘。deny worker 的背景程序會隨派工退出終止。

## 使用

準備 strict JSON manifest（schema：`config/launcher-deny-read.schema.json`），brief SHA256 由程式計算。目錄與檔案都用存在的絕對路徑；`--deny-read` 只能確認 manifest 的同一 canonical 集合。

```sh
bash scripts/launch-codex.sh --local --manifest /absolute/manifest.json /absolute/brief.md
bash scripts/launch-codex.sh --local /absolute/brief.md --manifest /absolute/manifest.json
```

Raw brief 的完整 marker 行：`<!-- JCV_DENY_READ_REQUIRED:v1 -->`。各入口在 argv／可讀檔案或會消費的 stdin 發現 marker 卻無 manifest，或不支援的 provider／remote／identity／help 混用，均在 env/key/status/provider 之前拒絕。不由自然語言推論機械禁讀。

- Codex local：除診斷入口與**恰好一個**可讀 brief 檔分支外，非 TTY stdin 即使另帶 prompt／option value 也會先掃描；單檔由 compose pipe 取代 inherited stdin。原始 fd0 關閉則略過。
- Codex remote：依 `AGENT_BRIDGE_REMOTE_DEFAULT` 與最後一個 `--local`／`--remote-vm` 判斷路由；remote dispatcher 只消費 argv／檔案，不掃 unused stdin，也不把它當 brief。
- Claude：單檔／inline 有參數時，以 compose pipe 取代 inherited stdin；無參數的 stdin 仍掃描。
- Gemini／Qwen：所有 provider 呼叫皆以 `</dev/null` 隔開 inherited stdin；無參數 stdin 只做 guard 掃描、不交給 provider，也不支援 stdin 互動。Qwen 仍停用，測試只用 stub。
- Claude VM／bridge：有參數時只消費 argv／檔案，不把 inherited stdin 當 brief。

掃描只接受 regular file、pipe、UNIX socket（含 Node spawnSync stdin）或 /dev/null，須在 **2 秒總時限**內到 EOF，且不超過 16 MiB；跨 read 的 marker 也會拒絕。逾時／超量／不支援型態以 `DENY_INPUT_UNVERIFIABLE`、exit3 在 provider 前拒絕。完整 bytes 以 base64 在記憶體重放，保留 NUL／尾端換行；不改 inherited FD 的 blocking flags。help/version 依 launcher 移除路由旗標後的首參數略過 stdin 掃描；argv／檔案 marker 與 manifest 仍優先檢查。這是普通 stdin 派工新增的有界輸入契約，慢速串流須改用實體 brief 檔。

## 證據與啟用

```sh
npm run check:launcher-deny-read
npm run test:launcher-deny-read
npm run test:launcher-deny-read:native -- --record
npm run test:launcher-deny-read:mutation
python3 scripts/test-launcher-deny-read.py --qualify-profile codex-linux-local-v1
npm run check:launcher-deny-read:closure -- --head FULL_SHA --routing-base REVIEWED_BASE_SHA --receipt /absolute/closure.json
```

Static／NNP fake 僅證接線；真 sudo 在 NNP 下會於 policy 前失敗。native synthetic 用獨立外部 UNIX socket、SO_PEERCRED、root 唯讀 oracle 與分離 signal controller，觀察 PID／mount namespace、身份、FD、遮罩與 cleanup。只對 runner-owned 合成 fixtures 操作，不讀真 queue 或 credentials。

唯一穩定 state：`${XDG_STATE_HOME:-$HOME/.local/state}/jcv-launcher-deny-read/`，祖先不可 symlink／group-world writable；`runs/`、`fixtures/`、`profiles/` 分離。收據標 exact-bytes，只有乾淨已提交 H 能標 exact-head。repo `.tmp` 只留收據副本／引用，不當資格來源。

Tier S 綁實際 source paths／bytes、host 與 baseline；Tier P 綁 CLI shim＋native binary、Node、argv／tool topology、host 及 S id。正常派工在 sudo 前核對，任何缺列／漂移均 `DENY_EVIDENCE_DRIFT`、provider=0。程式更新需新 S；CLI 或 profile 更新需新 P；P 續用必有不可改寫的舊 S/P 與新 S continuation，不能假稱新真 provider witness。

**候選尚未取得完整 W/M 的 PASS 時不發布 current qualification pointer，也不能正常啟用 deny 派工。** 真 provider 的 model 文字不能代替 actual tool-child oracle。closure 另外要求 clean exact H、CI 與 Claude review；未滿足就保留 PARTIAL。CI 不新增 native job，不改現行路由或 budget。

## 終態與限制

前置失敗 provider=0；namespace／mount／降權失敗不回退普通派工。取消由 outer 專有 CLOEXEC lifeline 驅動。guardian 是 pidns PID1，退出由 kernel 收掉全 namespace（含 setsid／double-fork）；10s 是 witness timeout，不是 D-state／SIGSTOP 的硬保證。

名稱拓樸失守為 `MASK_DETACHED`／不可驗證為 `MASK_UNVERIFIABLE`，非成功，`CODEX_LAST_MESSAGE` 與 supervisor delivery 帶 `TAINTED:`。下游不得採用。root 能看見遮罩根 `.JCV_DENY_READ_MASK`，這不是空 queue；任何 sudo ENOENT 也不能推論 queue 狀態。

不安裝工具、不改 AppArmor／sysctl／sudoers／systemd，不做 host mount；所有 mount 都在 private namespace。資格失敗保留原收據及實際 detector，不以 syntax error 或前置失敗冒充指定 mutation KILLED。

## FIX1：不啟用合併與後續驗收

本 PR 以**不啟用**狀態合併，#1361 維持 PARTIAL。`native()` 的 `pendingAcceptance` 來源仍是寫死的非空 `pending`，所以 Tier S 無法 PASS；不發布 current pointer。merge 只帶入早期拒絕、stdin 掃描、TAINTED 消費及 static/fake 檢查，不代表 deny 派工可用或 issue 完成。

W08 的乾淨成功格使用真 launcher、合成 S/P 與不產子孫的 true CLI；W18-composer 亦使用短命私有 XDG。這些 pointer 只屬 runner fixture，結束必移除，不能當資格。W09 的 M15（alias MC1）與 MC9 先觀察 namespace holder 存活，再由分離 controller 按 PID 清理。M10 保留 PID1／namespace 前置檢查，單獨統計 `KILLED_BY_PRECONDITION`（PREPARATION／NAMESPACE_UNCHANGED），不列為 W09 語意成功。

bootId 不再綁入可續用的 host fingerprint；kernel 與工具路徑／bytes／版本仍綁定，bootId 留在 run receipt 與 GC lease。這允許正常重開機後續用資格。同版本工具下的 AppArmor、sysctl、sudo policy 等主機政策變更仍可能影響能力；目前沒有自動政策 drift detector，屬資格盲區。操作 owner 變更這些政策時須重跑資格，不得把保留 bootId 的 run receipt 說成已自動處理政策漂移。

closure 的 mutation 必須和 S 同 head／tree／sources，並為 exact-head。`claudeReview` 使用 `{ "path": "/absolute/review.md", "sha256": "..." }`，實檔須有獨立兩行 `Reviewed-head: FULL_SHA` 與 `Claude sign-off: YES`；hash 與文字驗證不替代審查者身分的人工確認。`ci` 使用 `{ "runId": 123 }`，執行時以本端 gh connection 查 GitHub `actions/runs/ID`，核對 id、exact head、completed/success 與 `.github/workflows/ci.yml`。無連線或不符即拒絕；不接受 receipt 自填的 head／status。`--format-only` 只驗欄位形狀，絕不代表 closure。FIX2 將路由比對移出預設 static，避免凍結未來正常 CI PR。啟用 closure 必填 `--routing-base REVIEWED_BASE_SHA`（審查者確認的完整 SHA、須為 H 的祖先且不能等於 H），直接比對該 base 與被驗 commit H 的 `.github/workflows/`、`config/ci-runner-migration.json`、`config/ci-verify-local-steps.json`，含增刪；差異或 Git 失敗即拒絕，CI 綠燈不能取代路由檢查。基準由啟用審查選定，CLI 不證明審查者身分或基準可信性。日常 static 只檢查接線；一次性不改路由稽核可用 `python3 scripts/check-launcher-deny-read.py --routing-base REVIEWED_BASE_SHA` 比對工作樹。

啟用前必修（E 級）：W02 bind alias（或縮小允許 scope）、W06 native argv／FD／cwd 及 LOG／DELIVERY／CODEX_LAST_MESSAGE、W07 root-setup barrier、W09 setup／drop × TERM／KILL 及 outer-STOP＋unshare-KILL、W10 external-launcher characterization、W14 ancestor retarget、W18 全 sources 逐檔 drift；F8 baseline／precondition 完整性、F11 PDEATHSIG witness、F12 三個 env、F13 SOURCES 實際 consumer closure、F20 fake 只替換 executor。重跑真 provider 資格、clean-H CI／closure 與 Claude 敵對複審後，才另案移除 pending／發布 current。mutation 本輪可記觀察列成功，但 baseline PARTIAL 時整份報告仍為 PARTIAL。

L 級與殘餘：marker 子字串會誤擋引用 marker 的普通 brief（F10）；TAINTED 交付 symlink（F14）；fixtures/runs 保留與 GC（F15）；AF_UNIX 長路徑（F16，native 測試須用短且私有的 XDG）；缺資格與事後失敗訊息（F17）；同 UID 可經 host `/proc/<outer>/fd/N` 重開 lifeline 寫端（F18），「專有寫端」觀察不代表惡意同 UID 無法重開；caller 可寫 helper 快照由 root 執行，依賴 caller 本來有完整 sudo（F19），**不得為這條鏈增設窄化 sudoers 規則**，否則可能形成提權入口。這些限制不當成 hostile-code sandbox 保證。

E 級追蹤：[#1460](https://github.com/qw2811569/portfolio-dashboard/issues/1460)。合併前的 FIX1 複審只審不啟用候選，不能代替這張 follow-up 的啟用驗收。

FIX2 只處理 R2 N0–N3 與 N4-A1；N4-A2–A5、N5（MR2/MR3/MR7/MR8）與 N6 已交 #1460 追蹤。MR3 的 pipe／regular-file 測試格本輪已補，但不在此宣稱整張啟用驗收完成。native 的 W08/W18 會暫改 composer（N6 尚未修）；native 只在可丟棄的私有副本跑。
