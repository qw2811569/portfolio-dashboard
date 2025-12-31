# analyst-reports RSS fixtures (#1066)

Used by `tests/api/analyst-reports-source-health.test.js`. Tests never touch the network; these bodies are
served by a stubbed `fetch`.

## Captured responses (byte-for-byte; do not reformat)

One public GET each on 2026-10-15(Thu) 01:24 +0800, with the collector's own `User-Agent` and `Accept`
headers. These are the two feeds removed from `buildRssSources` in #1066.

| File                                | URL                                            | HTTP | Bytes | `<item>` | sha256                                                             |
| ----------------------------------- | ---------------------------------------------- | ---- | ----- | -------- | ------------------------------------------------------------------ |
| `cnyes-tw_stock.2026-10-15.404.txt` | `https://news.cnyes.com/rss/cat/tw_stock`      | 404  | 43    | 0        | `7c480272ecbb4d2d6df3a7dc9fe84e6a23f3334862ffffe95e9d8677e9f4a3c7` |
| `udn-1001-5710.2026-10-15.200.xml`  | `https://money.udn.com/rssfeed/news/1001/5710` | 200  | 760   | 0        | `6e91a0a612eabf4944d1da00138a20a12762e80d002a430fcb3fbcd34691f948` |

## Synthetic (`*.synthetic.*`)

Hand-written to reach one outcome each; links point at `example.test`.

- `google-search-no-target.synthetic.xml` — Google News search shape, two 2330 items, no target price.
- `google-search-with-target.synthetic.xml` — one 2330 item whose title carries an explicit target price.
- `google-search-empty-channel.synthetic.xml` — valid RSS channel with zero items (a quiet stock).
- `feed-unrelated-items.synthetic.xml` — live feed whose two items are about other stocks.
- `consent-page.synthetic.html` — HTML consent page served with HTTP 200 instead of RSS.
- `atom-feed.synthetic.xml` — Atom feed; the collector only reads RSS `<item>`.
