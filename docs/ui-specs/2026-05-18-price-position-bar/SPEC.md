# UI Spec — Holding Drawer Price-Position Bar

> User-requested 2026-05-18. Visual ref: see screenshot images in this directory.
> Slot in implementation queue: **after Wave 6.3b** (same visual surface · doesn't depend on cron-status work).

## Visual concept

Replace the existing "成本 vs 現價" sparkline in the holding-detail drawer with a 4-point price coordinate strip:

```
價格位置
[52W 低]──────────[成本]══════════●═══════[目標]
$966              ↑              $1440    $1627
                  black-line      orange      dashed
                  entry tick      glow dot    target tick

+11.8% 超過成本 · 距目標 13.0%   ← bottom summary line
```

## Anchors (4 points)

| Anchor     | Visual                                                          | Source                                                                       |
| ---------- | --------------------------------------------------------------- | ---------------------------------------------------------------------------- |
| **52W 低** | left start tick, muted text                                     | `lowPrice52w` from holding dossier OR rolling 52-week low from price history |
| **成本**   | small black vertical line + label                               | `entry.avgCost`                                                              |
| **現價**   | large filled dot · orange (up) or red (down) · subtle glow halo | `currentPrice`                                                               |
| **目標**   | right end tick + orange dashed line segment from 現價 to 目標   | `targetPrice` from target-price store                                        |

The bar's domain is `[52W低, max(targetPrice, currentPrice, 52W高)]` so that 現價 + 目標 are always visible in proportion.

## Color rules

- **Gain (price ≥ cost)**: dot + glow + dashed-to-target = `C.up` (orange #ec6e1a)
- **Loss (price < cost)**: dot + glow + dashed-to-target = `C.down` (theme `TOKENS.negative` · charcoal in current theme · whatever the design token resolves to)
- 52W低 + 成本 marks = muted ink (`alpha(C.ink, '60')`)
- Background track = `alpha(C.ink, '14')`

## Bottom summary line

Single line below the bar, 14px·left-aligned·color-matched to gain/loss:

- **Gain**: `+{X.X}% 超過成本 · 距目標 {Y.Y}%` (e.g., `+11.8% 超過成本 · 距目標 13.0%`)
- **Loss**: `-{X.X}% 低於成本 · 距目標 {Y.Y}%` (e.g., `-21.6% 低於成本 · 距目標 35.4%`)
- If `currentPrice >= targetPrice`: replace「距目標」with「已破目標」

## Layout

- Replaces the current "成本/現價" sparkline section in `HoldingDetailPane`.
- Keeps the right-side market-value card (`市值佔比 X.X% · 市值 $Y`) at the same row position.
- Mobile: bar height ≥ 4px so the dot has room (≥10px diameter). Labels stack above to avoid overlap.
- Dark mode: glow uses `alpha(color, '40')` background expansion · 8-12px blur radius.

## Visual contrast requirement

Test the 4-point bar on:

- 台達電 (up) — dot mid-right of cost · orange glow
- 晟銘電 (down) — dot left of cost · red glow

The contrast must be immediately readable at a glance (no need to read the bottom summary to know up/down).

## Files likely to change

- `src/components/holdings/HoldingDetailPane.jsx` — replace existing 成本/現價 section
- `src/components/holdings/PricePositionBar.jsx` — NEW component
- `src/lib/holdingDetailDossier.js` — ensure 52W低 is exposed in dossier slice
- `tests/components/PricePositionBar.test.jsx` — NEW
- Possibly `tests/components/HoldingDetailPane.test.jsx` — update integration snapshot

## Screenshots in this directory

The user pasted reference image(s) showing the target visual on 台達電. Two LLMs need to view before contributing.

## Cross-link

- Implementation queue slot: **after Wave 6.3b** (UI propagation for cron status). The drawer is the same surface; do both in coordinated PR sequence to avoid merge churn.
- Independent of Wave 6.0/6.1/6.2 backend work — can be designed in parallel.
