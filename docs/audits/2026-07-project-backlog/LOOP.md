# Backlog loop — 執行協定

> **這是 backlog 清償迴圈的唯一提示詞來源。** loop 只寫「讀這個檔並照做」，內容改這裡。
> 範圍：`docs/audits/2026-07-project-backlog/` 的 249 條 sweep。**與 podcast／自媒體無關**，那邊看 `docs/podcast/INDEX.md`。

## 迴圈

每輪：`npm run backlog:status` 取批次 → 三方對抗 → PR → 輪詢 CI → merge → **等該 merge commit SHA 的 `backlog-tracker` check 綠** → 才派下批。

`gh pr checks` / check-runs API 回的是裸名 `backlog-tracker`；Actions UI 會把它顯示成 workflow「main」底下的 `backlog-tracker`。這個等待是**流程約束，沒有 ruleset 機器強制**：sentinel 只在 `push: main` 後回報，永遠不會出現在 PR head SHA，不能設成 PR required check；main ruleset 目前 required context 只有 `verify-local`。

分工：**Codex** 主辦實作 · **Qwen** 敵對 QA · **Claude** ground-truth 與仲裁。
`B1 IDOR` 留最後（owner 2026-07-23 指定）。

觸發 merge 的人擁有該次 main sentinel：紅了先 fix-forward 或 revert，不得派下批。等待是 blocking-but-bounded，不是停點；等待期間做不相依的工作，**不得以等待為由結束 turn**。

不停下來問「要繼續嗎」。backlog 非空就繼續；sentinel 綠後的最後一個 action 仍須是 dispatch 下批。

## 詞彙（codebase-design）

用這組，不用 component／service／API／boundary 代稱：

**Module** 有介面與實作的任何東西（函式到跨層切片都算）· **Interface** caller 必須知道的全部：型別、invariant、順序約束、錯誤模式、必要設定、效能特性 · **Implementation** 內部 · **Depth** = **leverage**：caller 每學一單位 Interface 換到多少行為（**不是實作行數比**）· **Seam** 可以改變行為而不必在該處編輯的位置 · **Adapter** 填在 Seam 上的具體物 · **Locality** 改動與驗證集中在一處

## 每個 bug 四問

1. **Interface 還是 Implementation 的缺陷？** Interface 不只型別。
2. **deletion test**：刪掉這個 Module，複雜度消失，還是在 N 個 caller 重現？消失 = pass-through，**該刪不是該修**。
3. **測試穿過 Interface 嗎？** 要測到 Interface 之後 = Module 形狀錯了。
4. **這個 Seam 幾個 Adapter？** 只有一個 = 假 Seam，不要為它加抽象。

修法優先序：**加 Depth（複雜度藏進 Implementation）> 移動 Seam > 加 Adapter**。
「再包一層」不是解法——`useAppRuntimeComposer.inputs.js` 那 203 行零 caller 就是這樣長出來的。

## 證據標準

- 宣稱**附指令輸出**。沒有輸出的「查過了」不算。
- 量測的 **base 必須對得上當前 HEAD**。rebase 後舊數字作廢。
- gate 要 **mutation 驗有牙**：拔掉它、或弱化它，測試必須轉紅。
- **沒進檔 = 沒發生**（agent 只寫 stdout 不算交件）。
- **工具說的贏推理說的。**

## 已知陷阱（踩過才寫進來的）

| 陷阱 | 症狀 | 對策 |
|---|---|---|
| `chunk.modules` 有 false negative | 檔案被 import 但 export 全被 tree-shake → 不列在 chunk | 用 `this.getModuleIds()` 取完整 import graph |
| PR `CONFLICTING` | CI **完全不建立 run**（不是排隊、不是配額） | 先 `gh pr view --json mergeable` 再查別的 |
| 過期 merge ref | 分支早於某個檔 → CI 跑不到該檔卻報成別的錯 | rebase 讓 head／merge ref／workflow 三者一致 |
| 「skip 不算證據」 | `test.skip()`／step `if:`／filter 不含該路徑 → 綠但零覆蓋 | 每層都要斷言「真的跑了且沒 skip」 |
| Authorized scope 區塊寫散文 | scope gate 擋下 | 該區塊只放 bullet，說明寫下一個標題後 |
| 批次刪除用 glob | `**/index.js` 誤殺 15 個活 barrel | **逐檔絕對路徑，零 glob** |
| 名字像但活著 | `dataUtils`(死) vs `dateUtils`(活，編輯距離 1) | 機械比對，不靠人眼 |

## Merge 時窗

**不在 VM cron 執行中 merge。** merge 進 main 觸發 webhook deploy，等於在資料管線跑的時候抽換底下的程式碼。

時間表**不抄在這裡**——`CLAUDE.md:79` 已指明 source of truth 是 `deploy/install-cron-systemd.sh`，inventory 在 `docs/runbooks/vm-full-stack-sync.md` §timers。抄一份副本必然過期。

**一律以台北時間判斷。** timer 檔本身混用兩種時區——有的寫 `UTC`、有的寫 `Asia/Taipei`——直接讀數字比對會錯 8 小時。查的時候必須看每支 timer 自己標的時區再換算：

```bash
TZ=Asia/Taipei date +"now: %F %H:%M %a (Taipei)"
grep -H OnCalendar deploy/systemd/*.timer      # 注意每行結尾的 UTC / Asia/Taipei
```

（「部署日」不成立：`CLAUDE.md:44` 明訂 merge 就觸發 deploy，每次 merge 都是部署。）

## 交付紀律

- 每批 PR body 必填 `## Authorized scope`，逐檔點名。
- 每批**翻 worklist 狀態**（`[OPEN]`→`[CLOSED]` + ` · closed #<PR>`），`npm run backlog:check` 必綠。
- 標 `CLOSED` = 「finding 已修 **且** gate 會持續守住 **且** 殘留已命名派發」。做不到就標 `PARTIAL` 並寫明剩什麼。
- 帳面難看沒關係，**描述不準才是問題**。
- 三維互評需 **10.0/10.0/10.0** 才 LGTM（鐵律 6）。reviewer 不准 receding goalposts——不能拿前一輪沒提的新理由續擋已修好的東西。
