# 命名規則：持倉看板 vs Agent Bridge

**日期**：2026-04-16
**用戶指示**：

> 「以後持倉看板就用中文持倉看板，dashboard 就叫 agent bridge」

## 決議

> 🜕 **命名契約仍是現行鐵律；但本檔所有「環境／URL／roster」敘述已死，勿當現況。**
> 死的部分：bigstock 相關全部（2026-05-21 擱置、2026-07-26 用戶再確認棄用）、
> 「雙 VM 對稱獨立」前提、把 Qwen 列進 LLM roster（用戶 2026-08-22 停用）、
> 以及 agent-bridge「目前未 start」這種**時點狀態**（本檔寫於 2026-04-16，狀態需重新確認，本次未查）。
> 活的部分：只講「持倉看板」／「Agent Bridge」、禁用詞清單、兩者的定位切分。

### 持倉看板 (Portfolio Dashboard) — 用戶面產品

- **只用中文「持倉看板」**
- **不講** 「dashboard」、「portfolio dashboard」、「Vercel dashboard」、「前端 app」
- **URL**（每台 dev VM 各一份 · 雙 VM 對稱獨立）：
  - ~~bigstock：`https://35.236.155.62.sslip.io/`（夥伴 dev）~~ 🜕 **已棄用**（同上）。現行唯一 primary VM 是 jcv-dev。
  - jcv-dev：`http://34.80.207.76/`（你 dev · 2026-06-06 跨 GCP project 搬遷 · 舊 `104.199.144.170` 已 suspended）
  - ~~`https://jiucaivoice-dashboard.vercel.app/`~~（2026-04-28 disconnect · cold backup）
- **技術棧**：兩台 VM 各跑 nginx + React build + `src/components/*`
- **用戶對象**：投資人（付費用戶未來）
- **定位**：持倉管理 + 研究 + 事件追蹤 + AI 分析

### Agent Bridge — LLM 協作 / 開發者面板

- **只叫「Agent Bridge」**（英文保留，這是專有名詞）
- **不講** 「dashboard」、「VM dashboard」、「交接面板」、「admin panel」
- **URL**：
  - ~~bigstock：`https://35.236.155.62.sslip.io/agent-bridge/`（active · 夥伴日常用）~~ 🜕 **已棄用**：2026-05-21 起擱置、2026-07-26 用戶再確認棄用；那個面板自 2026-05-21 起沒有同步過。
  - jcv-dev：`http://34.80.207.76/agent-bridge/`（**目前未 start** · `deploy/pm2-ecosystem.config.cjs` 已配置 agent-bridge process · 但 pm2 上沒 launch · 需要時手動 `pm2 start ecosystem --only agent-bridge`）
- **技術棧**：每台 VM 各應跑一份 `agent-bridge-standalone/server.mjs` + dashboard（雙 VM 對稱原則 · 但 jcv-dev 端尚未啟動）
- **用戶對象**：你（開發者）+ LLM（Codex / Qwen / Gemini 狀態）
- **定位**：LLM 派工 + session live feed + task queue + consensus round

## 禁用語

❌ 「dashboard」單字（太 ambiguous）— 必須講完整名稱
❌ 「VM dashboard」/「portfolio dashboard」（英中混雜）
❌ 「LLM 交接面板」(too generic)

## 適用範圍

- Claude 所有回覆
- Codex / Qwen / Gemini 的 brief
- Commit message
- docs 所有新寫的文件
- `CLAUDE.md` 與其他仍存活的 repo 規則文件
- project-status.json / agent-bridge-tasks.json

## 既有文件不追溯

老 commit / 舊 decision 文件保留原名不改。只新寫的文件對齊。

## 快速對照

| 你講             | 意思                          |
| ---------------- | ----------------------------- |
| 「持倉看板」     | Vercel 側產品                 |
| 「Agent Bridge」 | VM 側 LLM 面板                |
| 「VM」           | 基礎設施層，包含 Agent Bridge |
| 「Vercel」       | 基礎設施層，serve 持倉看板    |
