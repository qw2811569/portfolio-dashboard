# 2026-07-14 · Momentum re-rating 開閘治理：debounce v2 + 預註冊 walk-forward gate（D-FINAL v2）

**狀態**：三方合議定案（Codex/Qwen/Claude 簽字紀錄 `.tmp/momentum-gate/gate-spec.md` Round 4-7）。
**背景**：2026-07-14 開獎復盤（南電/景碩大漲被觀望、宏捷科/技嘉高分下跌；error-ledger `engine-miss-8046-3189-vs-8086-2376`）。47394e52 已 merge 但 flag OFF；Round 3 預註冊 walk-forward 實測：Gate 4/5 PASS、Gate 1 樣本不足（n_eff=1.25）、Gate 2 方向為正（+6.0% vs 加權 +2.6%）、**Gate 6 persistence 0/5（訊號週頻閃爍）**。

## 決議

1. **不開裸 flag**：閃爍訊號（本週維持下週觀望）對每週節目是負資產。
2. **Phase A（本 PR）**：immutable per-run decision history（`docs/podcast/<day>/decision-history/<attempt_id>.json`，原子寫入、content hash、adopted L0/L1 + as-of 遞增 reader、交易日 gap 中斷 streak）。一切 stateful debounce 的地基；health 僅顯示鏡像。
3. **Phase B**：debounce 參數**預註冊掃描**（進 {2,3,5} × 出 {1,2} × flow-only 出貨確認 {1,2}；hard guard 與 confirmed 出貨永遠立即降），選擇規則寫死：Gate 6 ≥50% 者取 Gate 2 中位數最高、tiebreak n_eff。**誠實終局**：無候選過 Gate 6 → 結論「flow-only 吸籌週頻不具持續性」，轉向 confirmed-regime 資料採購評估（附成本效益予用戶），禁止拉長出場參數改寫目標。
4. **Phase C**：連續 3 週六門 PASS → 自動準備 deployment PR（EnvironmentFile 走 config PR + CI + 一鍵回滾，**禁止 cron 自改 env**）→ 通知用戶（n_eff/CI 標註，n_eff<12 標弱證據）→ 48h 異議窗後 merge。
5. 關鍵反例入檔：進 3 會濾掉南電 6/16（吸籌僅連續 2 日）的 +30% 樣本——debounce 參數不可拍腦袋，必須掃描。

## 依據

- 06-29 決議 `2026-06-29-podcast-signal-momentum-rerating.md`（吸籌傳導修復本體）
- 開獎機制 §2.2.5（記帳不自動改策略；本案走 process-fix lane）
