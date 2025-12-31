# 可校準決策 skill：沿用研究原件，預測事前登記

- 日期：2026-09-27
- 狀態：Claude 第九輪互審已簽核；實作見 self-media PR #46、產品 repo PR #1160
- 依據：owner 要求把 Jev／Laya 的 RLCD 思路融入工作流，做成能自動觸發的 skill；不改變 [研究 corpus 歸 self-media](2026-08-04-research-corpus-belongs-to-self-media.md) 的既有裁定。

## 決定

1. 唯一完整版本放在私有 self-media repo 的 `.claude/skills/decision-calibration/SKILL.md`，同 repo 的 `.agents/skills/decision-calibration/SKILL.md` 供 Codex 發現。產品 repo 的兩份同名檔都是薄導向。Claude 從兩個 repo 根目錄對相關任務皆實測自動觸發（各一次）；Podcast 短評反例未誤觸發。Codex 端可看到 skill 名稱，但本機 275 個 skill 的描述全部因 context budget 被省略（0/275）；因此暫不聲稱 Codex 自動觸發已驗證。自動載入為預設政策，相關任務才應選用，一般寫稿與單篇短評不選用。
2. 研究證據仍沿用 `self-media/research/PLAYBOOK.md` 的 claim ledger，不重造來源資料庫。這個 skill 加的是觀測時點、固定答案與未知狀態的判斷規則；來源發布日晚於觀測日就不能拿來支撐當時判定。
3. 「轉、缺、漲、財」分數是證據成熟度與研究順序，**不是**上漲勝率。前瞻機率只能對事前寫好、日後可判 0／1 的問題輸出。預測原稿採固定 JSONL 格式，`decision_as_of <= recorded_at < event_end`，且 `recorded_at` 必須是登記當天；從 `origin/main` 建專用分支，**同日提交、推送、開 PR，並透過既有 squash 合併工具同日進入 main**，不可直接推 main。原稿只增不改、不刪除；逾期進主線者用唯一原因 `late` 記入作廢清單，不進校準樣本，但仍列入稽核母體並揭露結果。合併後要把登記 commit 的檔案與 `origin/main` 比對，確認這次原稿未被同名分支吞掉。結果出來後另存結果，不回寫原稿。
4. 這一版只有事前登記驗證器和 Git 歷史檢查器，沒有 Brier／ECE 評估器。Claude 第二輪指出原評估器從事後檔案取機率，可能把先前 0.3 改為 0.9 卻仍通過；因此移除。第三輪指出登記後晚提交、改寫與刪除的洞，因此補上首次 commit 日期與 append-only 檢查；第四輪指出 shallow CI 與 squash merge 會讓規則失效，因此改抓完整歷史。第五輪指出實際合併工具固定 squash，且長時間未合併的預測可以挑結果後才併入，因此改成當日進主線的門檻。第六輪指出 PR 暫時合併樹與 squash 後 main 的作廢理由矛盾，以及直推 main 的選樣漏洞，因此統一作廢原因並檢查主線首次收錄是否為 GitHub 產生的 commit。第七、八輪指出 GitHub 當天產生的暫時合併 commit、或先併入其他分支的 commit，可以日後才直接推進 main；純 Git 歷史看不出實際進主線日期。所以計入校準樣本還要核對**登記 PR 的 `baseRefName == main`、`mergeCommit.oid` 等於該檔在 main 首次加入的 commit、GitHub `mergedAt` 台北日期等於登記日**，以及 main push 的檢查成功。可見歷史中的同路徑內容衝突由檢查器攔截；squash 可能抹掉另一分支的登記，需要上述原始 commit 比對。未來評估只能從事前登記原稿讀取凍結機率；committer 名稱、本機 Git 日期及整條歷史可偽造／force-push，而此 repo 無 branch protection，對外績效另需 GitHub PR／Actions 伺服器端時間見證；已關閉但未合併的 PR 也要列入審計。現階段不能宣稱機率已校準，目前 0 筆真實預測。
5. Jev／Laya 是否加入自動流程，須先在本地同一批輸入與判準下跟現行方法比較。這次沒有安裝模型、訓練 RLCD、或用模型機率替代產業評分。skill 取中性名稱 `decision-calibration`，避免對外誤稱用了 Jev 的未公開訓練法。

## 互審與取捨

Claude 第一輪找出主 repo 連結、事後預測混入、虛假的封存暗示、跨 repo 發現與觸發詞問題；第二輪用實際自動觸發、反例和 mutation 指出事前登記缺口、事件窗日期、CI 接線與 Codex 描述預算問題。Codex 接受核心反駁，改採「先登記、後評估」。第三輪以真實 Claude 觸發測試確認相關機率問題會載入 skill、Podcast 負例未誤觸發，同時指出登記後延遲提交／改刪與 CI 未執行；第四輪以 Git 模擬指出淺層 checkout、squash merge、巢狀路徑與過早說出機率；第五輪找出實際合併器與選樣漏洞；第六輪在完整 Git 反例中找出逾期作廢理由不一致與直推 main 漏洞。審查原文與重現檔在本機 `.tmp/rlcd-skill/`；這些暫存證據不隨 repo 發布，本文件記錄裁決及其限制。
