# pre-delete receipts

刪除 discovery surface 上的檔案時，`npm run check:pre-delete` 會在這個目錄找 receipt。
沒有 receipt 涵蓋的 surface 刪除，CI 會紅。

Surface 清單與各自的理由見 `scripts/pre-delete-check.mjs` 的 `DISCOVERY_SURFACES`。
規則全文：`docs/decisions/2026-08-08-destructive-verdicts-and-verifier-environments.md`（鐵律 17）。

## 為什麼 receipt 是 commit 進來的檔案

CI 沒有辦法在執行當下取得一份臨時 receipt。第一版的 gate 只吃 `--from-git`，
於是任何 surface 刪除都是永久紅、沒有任何輸入能讓它變綠 —— 唯一的出路是繞過 gate。
把 receipt 放進版控同時解決兩件事：CI 讀得到，而且那份跨模型複審本身變成 PR 裡可被 review 的內容。

## 格式

檔名隨意（`<what-you-deleted>.json`），內容：

```json
{
  "executor": "claude",
  "cross_model_review": {
    "reviewer": "codex",
    "verdict": "approve",
    "round": "R3"
  },
  "discovery_smoke": {
    ".agents/skills/dead-skill/SKILL.md": "codex 的 skill 列表實跑輸出不含 dead-skill（2026-08-20）"
  }
}
```

- `executor` / `reviewer`：必須是**不同 provider** 的 agent。claude=anthropic、codex=openai、
  qwen=qwen、gemini=google。同一個 provider 的兩輪（例如 P11 → P11b）不算複審 —— 鐵律 17
  就是為這個失誤寫的。
- `verdict`：`approve` / `approve_with_findings` / `block`。大小寫與前後空白容忍。`block` 擋下刪除。
- `discovery_smoke`：每個被刪的 surface 路徑一條，值是**列舉式消費者的實際輸出**。
  「grep 找不到 reference」不算證據 —— 那正是這道門存在的原因：那些消費者靠掃目錄，
  不靠路徑引用，所以 grep 回 0 對它們沒有意義。

一次刪多個檔案可以放一份 receipt，也可以拆多份；gate 逐個目標找「有沒有任何一份 receipt
同時通過兩道門」。
