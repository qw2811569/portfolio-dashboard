# VM 位址暫不收斂成單一 source of truth · drift-guard test 取代

**日期**：2026-06-06
**狀態**：✅ 決議（三方共識 · Claude + Codex + Qwen）
**討論記錄**：`.tmp/vm-config-sot/discussion.md`（Round 1-3 · transient · 本文件為 canonical）
**起因**：jcv-dev 跨 GCP project 搬遷（`104.199.144.170` → `34.80.207.76`，見 [`project_jcv_dev_ip_migration_2026_06_06`](./../../memory) / PR #359）後，發現 VM IP 硬編散落在 ~27 個 operational 檔，下次搬又要全改、漏改＝半更新殘留。提出「提案 2：把 VM 位址收斂成單一 const/env」。

---

## 決議

**現在不做 central config 收斂。只加 drift-guard test。central 收斂 defer 到 domain/Cloudflare PR。**

- ✅ DONE（PR #360）：`tests/deploy/vm-address-drift.test.js`
  - Check A：suspended 舊 IP 不得回流 live operational code（僅允許 3 個檔的歷史註記行）。
  - Check B：current IP（jcv-dev / bigstock）只能出現在 allowlist 的精確 per-file count；新檔或 count 變動 → CI fail，逼 deliberate review。
  - 只掃 operational globs（scripts / deploy / package.json / workflows / e2e support），排除 docs/archive/audits/`*.md`（歷史 IP 要保持當時事實）。
- ⏸️ DEFER 到 domain/Cloudflare PR（見 [`2026-04-16-vm-migration-url-plan`](./2026-04-16-vm-migration-url-plan.md)）：單一 `deploy/vm-targets.env`（shell `source` + Node parser + systemd `EnvironmentFile=` 通吃）+ 收斂 14 個 script + systemd literal→env + nginx/cert + 連動 tests。

## 為什麼不現在收斂（三方一致證據）

1. **systemd 致命傷**：`deploy/systemd/jcv-{deep-scan,server-health}.service` 已用 `EnvironmentFile=.env.local` 載 production secret。systemd `EnvironmentFile=` 無 merge、last-wins → 再加一個 env file 會搞爛 secret 載入。
2. **VM dist-only ENOENT**：部分 VM 執行路徑只有 dist、無完整 repo，強制 `import scripts/lib/*` 會 ENOENT。
3. **env override 已存在**：~每個 operational script 已是 `process.env.X || 'hardcoded'`，痛點只剩「fallback 重複 + 漏改」——drift-guard test 即可防，不需 refactor。
4. **domain 蓋掉價值**：standing decision 下一步是 `.com` 走 Cloudflare；上 domain 後 scripts 用 domain、換 origin IP 完全不碰 repo，IP indirection 約 80% 價值會被 domain 取代。現在做 IP SOT 很可能下一步重做成 domain SOT。
5. **blast radius > 收益**：實際碰 14 scripts + 7 deploy + 7 test + package.json + e2e helper，遠超「13 字串」。

## 何時重啟「提案 2」

- domain/Cloudflare 遷移啟動時：用 `deploy/vm-targets.env` 一次做 domain SOT；同步 drift-guard test 把 public-URL literal allowlist 收斂歸零、舊 IP 進 FORBIDDEN。
- 或 domain 再延 ≥ 1-2 週且期間又要搬一次 IP → 屆時再評估提前收斂。

## 反例 / 風險（保留）

- drift-guard 的 `CURRENT_ALLOWLIST` 是 per-file count 快照，每次合法改 IP 行都要手動更新 → 這是刻意摩擦（IP 改動要 deliberate）。domain 遷移時整批收斂。
