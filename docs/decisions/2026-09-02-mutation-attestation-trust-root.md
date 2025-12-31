# mutation attestation 的 trust root 要住在版控裡

- 日期：2026-09-02
- 狀態：已決議
- 觸發：多輪跨模型審查（Codex R45 / R47）指出「證據自己說自己沒問題」不成立

## 問題

podcast context 那條線用一整套工具產生驗證證據：mutation runner、D8 收據產生器、
gate 自測、綁定表來源檢查。**那套工具全部住在被 gitignore 的 `.tmp/crawl4ai/`。**

於是有兩個洞：

1. **換掉工具不留痕跡。** 工具不在版控裡，改它、換它、拿掉它的某條規則，
   都不會出現在任何 diff。「改工具要改兩處、git diff 看得見」這句話在
   ignored 目錄裡不成立。
2. **驗證者與被驗證者是同一方。** D8 說「我驗過了」，而 D8 自己就是那套工具的一部分。
   審查實測出四種 doctored evidence 能讓 D8 回 exit 0：刪光收據欄位、
   把 stages 截斷並刪掉對應 log、hygiene 的 count 與 path 互相矛盾、
   caller-exit 與觀測檔講不同的話。

## 決議

**授權根必須離開 `.tmp/` 與被驗證者的控制域。**

`scripts/verify-mutation-attestation.mjs`（本 PR 新增）是一支**受版控**的 verifier：

- 它**只信 bundle 裡的檔案**，不讀 `.tmp/` 的任何東西、不呼叫產生證據的那套工具。
- 它自己算 git blob sha（不呼叫 `git`，CI 上不保證 cwd 是 repo）。
- 它驗的是**跨 artifact 的等式**，不是單一檔案的形狀：
  - 階段序列必須完整且唯一，每一列的 exit 是 0，且那一列記的 log sha
    對得上**那份 log 檔實際的 bytes**
  - `caller-exit.txt` 與觀測檔的 `runner_exit` 必須講同一件事
  - 收據恰好一筆 preflight、一筆 postflight；每一列 case 的三個 sha 都是 40-hex、
    改過、且還原；`killed` 宣告的分母要等於實際列數
  - 每一條 KILLED 都**逐列重算**：宣告的那支測試要在失敗清單裡，
    而且宣告的 token 要在**它自己的**訊息裡（不接受別支測試的紅燈代打）
  - hygiene 的 count 與 path 清單互算；`.tmp/` 外零新增零刪除；無 untracked 殘留
  - `evidence-digest.txt` **雙向**對帳：清單裡的每個檔 hash 要對，
    bundle 裡的每個檔也都要被列到
  - `d8.json` 的 `artifact_hashes`（2026-10-08，#1086）：必填、非空 plain object；key 是 bundle 裡的單層檔名，
    value 是 40 位小寫 hex，逐筆用 git blob sha 重算對帳，檔案不存在、不是一般檔案或對不上都拒簽。
    不要求涵蓋每個 bundle 檔（`d8.json` 自己、`evidence-digest.txt` 是 D8 之後才產生）——
    所以「至少要列哪些證據」還沒定，列一份無關檔就能略過關鍵證據（Pi worker 交付時提出），另案處理

## 為什麼 self-test 用合成 fixture

`tests/scripts/verify-mutation-attestation.test.js` 自己合成一份完整且合法的 bundle，
再逐條 doctor。**不拿真 evidence 當 fixture**，因為真 evidence 住在 gitignore 的 `.tmp/`，
CI 上不存在——而「測試依賴一份不在版控裡的檔案」正是這支 verifier 要擋的形狀。

17 條案例：1 個乾淨對照組 + 16 個 doctored，每一條都核對**擋下來的理由**。
只要求「任何非零」的話，一條規則因為別的理由擋下來也會算通過，那跟沒有牙一樣。

## 這支不宣稱什麼

- 它**不**證明產生證據的那套工具是對的。它證明的是「這份 bundle 內部自洽、
  而且自洽的方式是它宣稱的那一種」。工具本身的正確性靠它自己的 mutation 與 gate 自測。
- 它**不**是簽章。要擋「有人重跑一份漂亮的 bundle」需要 attestation 簽章與
  受保護的 required check，那是下一步。
- 它跑在 `verify:local:static` 裡，所以**它的行為**受 CI 保護；
  但「某一份 bundle 有沒有被驗過」仍需要人把它指過去。

## 2026-09-02 修正：只驗內部自洽的是 schema checker，不是 trust root

第一版只驗「bundle 內部自洽」。跨模型審查實測出：**偽造一份自洽的 bundle 照樣 exit 0**——
148 條 case 縮成一筆 `FAKE1` 並把 postflight 一起改成 `1/1`、D8 的 base/tree/count 全改假、
digest 指向 `../outside.txt`、bundle 裡放 top-level symlink 指向 `/etc/hosts`、
或者竄改之後**把 digest 重算一次**。內部全部對得起來。

根因是**期望值從被驗的一方拿**。bundle 說它有 148 條，verifier 就信 148 條。

修正：

- **外部錨點改成必要**。`--base` / `--tree` / `--expected-cases`（建議再加
  `--expected-digest` / `--candidate`）必須從外面傳進來。缺了就 `exit 2`，
  訊息明說「那不是 attestation」。只想驗內部自洽要顯式加 `--schema-only`，
  而且成功訊息會印 `SCHEMA-ONLY（證明不了 bundle 講的是真的）` 而不是 `ATTESTED`。
- **digest 條目不得逃出 bundle**：拒絕含路徑分隔符或以 `.` 開頭的條目。
- **不接受 symlink 與子目錄**：改用 `lstat`（`readdirSync` 的 `withFileTypes`），
  `stat` 會跟著 symlink 走，於是指向 `/etc/hosts` 的連結會被當成普通檔案讀進來。
- **digest 自己的 sha 也從外面釘**：digest 可以被重算，重算完內部就自洽了。

自測從 17 條加到 **23 條**，六條新的全是上面實測穿透過的形狀。

### 這一版仍不宣稱什麼

外部錨點解決的是「bundle 不能自己決定期望值」。它**沒有**解決「誰來簽這些錨點」——
目前錨點由跑的人手動傳。要擋「有人拿正確錨點跑一份偽造 bundle」需要簽章與
受保護的 CI required check，那仍是下一步。

## 2026-09-02 追加：決定「什麼算違規」的那份清單也要在版控裡

已知污染清單原本住在 `.tmp/crawl4ai/known-ignored-pollution.txt`。
那份檔案決定**什麼算違規**——改它就是改判準，而 `.tmp/` 是 gitignore 的，
所以改判準不留痕跡。

搬到 `config/ignored-pollution-policy.tsv`（受版控），欄位改成：

```
category  matcher  issue  expiry  max
```

- `matcher` 只接受 `path:<完整路徑>` 或 `dir:<固定目錄>|base:<單層 basename regex>`。
  **刻意不用任意前綴 glob**：`foo/*` 可以無限擴張，而且「零次命中也合法」
  等於永久豁免——那正是 allowlist 的形狀。
- `issue` 沒有單號的宣稱等於叫下一個人停止檢查。
- `expiry` 過了就擋。policy 不該無限期存在。
- `max` cardinality 也是一種不變式：同一條規則突然從 3 筆變 30 筆是資訊。

verifier 逐條比對 exact `(category, path)`；清單外擋、超過 cardinality 擋、
過期擋、**清單列了卻零命中也擋**（過期的條目會讓人以為還有東西沒修）。
自測加 3 條（cardinality／expiry／零命中），共 26 條。

`--policy` 讓自測指向它自己的最小 policy——版控那份是給真實 run 的，
合成 bundle 不會命中它每一條，而「零命中也擋」是刻意的設計。

## 下一步（另案）

- attestation 簽章與 key 保管
- 由外部 finalizer 在 D8 之後驗完整七階段並產生簽章
- `boundary × state × sink` 矩陣化的 mutation 生成

## 2026-10-15 追加：#1079（工具身分外部 SHA）停止排修補，記恢復條件

#1079 要求 verifier 從外部接收 launcher／generator／tooling manifest 的 SHA。雙方（Codex R1＋Claude R2，原文摘錄見 #1079 結案留言）裁決：**OBSOLETE／停止排現行修補，只限原 `.tmp/crawl4ai` 工具鏈缺少外部 SHA 的施工案**。這不是 FIXED，也不刪 verifier、它的自測或歷史 branch。

- 事實界線：產生工具 `scripts/attest/make-d8.mjs`、`scripts/attest/refresh-tooling-manifest.sh`、`scripts/attest/run-round.sh`、`config/attest/tooling-approved.tsv` 曾在 #1095 候選 commit `8e2859473` 進過版控，但沒有隨那份提案合入 main。現在 main 上只有合成測試的 producer（`tests/scripts/verify-mutation-attestation.test.js` 構造 `d8.json`），沒有找到已接入正式流程的真 evidence producer。原用途已由 #1150（`4400d8d8`）的 context sidecar／decision row 分離交付。
- **恢復條件**：任一新 runner 真正產製並依賴 attestation 時，先把 launcher／generator／manifest 及其 execution closure 納入受審來源；verifier 從可信外部接收這三個 SHA，並與 receipt 逐項對帳，才能宣稱涵蓋工具身分。只傳 `--tree` 不能證明實際啟動的 bytes，執行端仍要綁定實際工具與 closure。#911 若只借用結構／歸因函式、不啟用完整 attestation，可以不恢復這套 D8 流程。
