# 寫 SA/SD / scope spec 前的強制 preflight

- **日期**：2026-04-17 確立 · 2026-07-26 自 claude.md 遷出成 canonical（三層精簡 per `2026-07-25-claude-md-three-layer-slim.md`）
- **狀態**：✅ 生效中 · 層1 trigger 在 `CLAUDE.md` §情境觸發 · 操作入口 `.claude/skills/spec-preflight/`
- **罰則**：違反 = 嚴重漏提，Scorecard 扣 0.3-0.5 分

## 歷史教訓（為何有這個 gate）

- **R6.9**：Round 1 寫持倉看板 SA/SD 時漏了「多組合切換器」主 feature（已在 `docs/archive/2026-Q2/spec-history/2026-03-23-multi-portfolio-event-tracking-design.md` 且已 ship），用戶當場抓到。
- **R6.10**：緊接著又漏「多層次篩選 + 個股 detail pane」（mockup 02-holdings 有畫），用戶再抓。
- **R7.5 第三次漏提**：只扒 3 張 mockup 就寫 spec，漏 repo 真實 6 個 route pages（催化驗證 / 情報脈絡 / 收盤分析 / 全組合研究 / 上傳成交 / 交易日誌），**也漏第二位 user persona（示範乙董座 / 女性 / 愛美 / insider holder）**。用戶當場再抓。

三次教訓共同根因：憑 mockup 和記憶寫 scope，沒有先窮舉 repo 真實 accounts 與 pages。

## 兩個必跑 discovery probe（防漏 persona / 漏頁面）

```bash
grep -rn "name:" src/lib/portfolio* src/seedData*   # 所有 portfolio accounts
grep -o "panelKey: '[a-z]*'" src/components/AppPanels.jsx | sort -u   # 真實 panel 清單
grep -o "k: '[a-z]*'" src/lib/navigationTabs.js | sort -u              # 導覽列分頁
# 🜕 2026-08-25 更正：原文是 `ls src/components/ src/hooks/useRoute*Page.js`，
#    route hook family 已於 PR #889 整族刪除，且 zsh nomatch 讓整條 ls 不執行（產出 0 行）。
```

- 每個 account 背後**可能是獨立 user persona**，美學 / 語氣 / copy 要分別考慮。
- 別只看 mockup 數頁面——以 repo 真實 route/hook 數為準。

## 強制流程（7 步）

1. 列現有設計文件（目錄可能不存在，逐一檢查）：`for d in docs/specs docs/plans; do if [ -d "$d" ]; then ls "$d"; fi; done`
2. 搜相關主題（recursive · 缺目錄容忍 · no-match 合法）：只把存在的目錄餵給 `grep -rln "<核心名詞>"`
3. 寫新 spec 前**必須先引用**既有設計（「此 feature 已在 YYYY-MM-DD 設計文件」）
4. **逐頁掃 mockup PNG，描述 implied behavior**（不能只看 01 首頁跳過 02/03/…；靜態截圖常隱含 click/hover/drawer 等互動 pattern）
5. 配對互動描述文件（optional input · 存在才讀）：`.tmp/portfolio-styleguide-v2/round2-spec.md`（local artifact）、`docs/research/` 對應檔
6. Scope 章節寫完後自問：「repo 既有 `docs/specs/` + `docs/plans/` + 每張 mockup 還有哪些主 feature / 互動 pattern 我沒列？」
7. 核對所有 preflight 必做步驟，以及 scope 的既有主 feature、persona、頁面與互動；缺項先補齊。違規處置依 本文件頂端的「罰則」，本步不另訂或取代該契約。

## 觸發範圍

「任何 product scope / outline / SA / SD / spec」動作——**討論中順手列 outline 也算**（agent 常自認「還沒在寫 spec」而跳過 probe，正是 R7.5 的漏法）。
