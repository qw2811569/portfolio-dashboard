# Shareholding 改用 TWSE/TPEx direct source

**日期**: 2026-05-11
**狀態**: ✅ 決議
**Owner**: Claude + Codex (Bug 2 RCA fix chain · PR-A)

## 決議

Daily shareholding (外資持股) 改用 TWSE `fund/MI_QFIIS` + TPEx `qfii_result` 直接抓，FinMind 降為 fallback。

## 理由

- TWSE eShop 寫每日 16:30 + 21:00 各產生一次
- FinMind 21:00 是 aggregator lag，省 4.5 小時 wait
- 詳見 docs/research/2026-05-11-margin-shareholding-realtime-sources.md

## 風險與回退

Feature flag `VITE_SHAREHOLDING_SOURCE=finmind-only` 一鍵 rollback。
