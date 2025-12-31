# HPI golden fixtures

這四份 fixture 是 `docs/decisions/2026-09-09-holdings-price-index.md` §3.3
指定的 HPI v1 byte oracle。內容完全是 synthetic evidence，不使用 live 行情。

- `golden-seed-v1.json`：30 日向量的 `t=0` seed；驗證無 predecessor、
  `indexLevel = 1.000000000000`、`dailyReturnPct = null` 與空 weights。
- `golden-link-v1.json`：同向量的 `t=1` link；驗證 previous-close 權重、
  exact rational return、8／12 位 half-even bytes 與 predecessor chaining。
- `golden-chain-30d-v1.json`：§3.3 全部 30 個 economic date 的完整
  envelope 與逐日 expected record。`t=10` 包含 0050 的 2:1 split；`t=20`
  的 2330 價格直接減 10，依 price-return 規則不做除息修正。
- `golden-tie-v1.json`：獨立構造的第 9 位精確為 5、其後皆為 0 的
  `dailyReturnPct` half-even tie，並附 BigInt 可重驗的 rational proof 與
  expected output bytes。

產生與檢查：

```sh
node scripts/hpi-golden-oracle.mjs --write tests/fixtures/hpi/
node scripts/hpi-golden-oracle.mjs --check tests/fixtures/hpi/
```

`--check` 只重算並逐 byte 比對，不會改檔。`--write` **只准在 fixture 更新
PR 由非實作方執行**；HPI builder 實作方不得重產、改寫或自行更新這些
fixtures。任何 fixture 變更都應同時由 clean-root regeneration test、獨立
test-side JCS／SHA-256 與 BigInt tie proof 驗證。
