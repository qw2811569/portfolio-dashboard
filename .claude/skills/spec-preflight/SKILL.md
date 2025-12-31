---
name: spec-preflight
description: 寫 SA/SD、product spec、scope 文件前的強制 preflight（歷史三次漏主 feature / 漏 user persona）。任何「列 scope、起草 spec、product outline」動作前必用 — 包含討論中順手列 outline 也算。
---

# SA/SD / Spec Preflight

**本 skill = preflight 操作 canonical。** 歷史教訓（R6.9 / R6.10 / R7.5 三次漏提）與罰則契約：`docs/decisions/2026-07-25-sa-sd-spec-preflight.md`。層1 trigger 在 `CLAUDE.md` §情境觸發。

## 兩個必跑 discovery probe（防漏 persona / 漏頁面）

```bash
grep -rn "name:" src/lib/portfolio* src/seedData*   # 所有 portfolio accounts；每個 account 可能是獨立 user persona（美學/語氣/copy 分別考慮）
grep -o "panelKey: '[a-z]*'" src/components/AppPanels.jsx | sort -u   # 真實 panel 清單
grep -o "k: '[a-z]*'" src/lib/navigationTabs.js | sort -u              # 導覽列上使用者看得到的分頁
# 2026-08-25：原本這裡是 `ls src/components/ src/hooks/useRoute*Page.js`。route hook family
# 已於 PR #889 整族刪除（見 docs/specs/2026-04-18-portfolio-dashboard-sa.md §9.3），
# 而 zsh 的 nomatch 會讓整條 ls 不執行 —— 連前半段 src/components/ 都列不出來，probe 產出 0 行。
```

## 流程（7 步）

1+2. 列現有設計文件＋搜相關主題（缺目錄容忍、grep no-match 也是合法結果，整段必 exit 0）：

```bash
# spec-preflight:discovery（smoke：scripts/spec-preflight-smoke.test.sh 直接抽本 fence 執行）
for d in docs/specs docs/plans; do if [ -d "$d" ]; then ls "$d"; fi; done
roots=(); for d in docs/specs docs/plans; do if [ -d "$d" ]; then roots+=("$d"); fi; done
if [ "${#roots[@]}" -gt 0 ]; then grep -rln "<核心名詞>" "${roots[@]}" || true; fi
```

3. 寫新 spec 前**必先引用**既有設計（「此 feature 已在 YYYY-MM-DD 設計文件」）
4. **逐頁掃 mockup PNG，描述 implied behavior**（靜態截圖常隱含 click/hover/drawer 互動）
5. 配對互動描述文件（都是「存在才讀」的 optional input）：`.tmp/portfolio-styleguide-v2/round2-spec.md`（local artifact，fresh clone 沒有）、`docs/research/` 下對應 spec 檔
6. Scope 寫完自問：「repo 既有 specs + plans + 每張 mockup 還有哪些主 feature / 互動 pattern 我沒列？」
7. 核對所有 preflight 必做步驟，以及 scope 的既有主 feature、persona、頁面與互動；缺項先補齊。違規處置依 `docs/decisions/2026-07-25-sa-sd-spec-preflight.md` 的「罰則」，本步不另訂或取代該契約。
