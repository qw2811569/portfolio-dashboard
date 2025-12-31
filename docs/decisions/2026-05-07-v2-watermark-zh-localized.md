# Decision · v2 Editorial Watermark localised to「持倉看板」

**Date**: 2026-05-07
**Status**: ✅ User-decided · supersedes mockup default
**Affected**: PR #16 · `src/components/overview/DashboardPanel.jsx:561-572` ·
`src/index.css .editorial-watermark`

---

## Background

Claude Design v2 mockup (`docs/design-handoff/2026-05-05設計交接檔/project/v2/`)
declares an editorial corner watermark wordmark at clamp(120-320px) /
opacity 0.04 / bottom-right bleed-off. The mockup's literal text content
is `PORTFOLIO` (Latin, uppercase) — see
`docs/design-handoff/2026-05-05設計交接檔/project/v2/hero.jsx:29` and
`styles.css` watermark rule with `text-transform: uppercase` intent.

The product side handoff (`docs/specs/2026-05-07-v2-claude-design-handoff.md` §1)
names the product in Chinese「持倉看板」. The product also runs a
`check-user-facing-locale` lint that blocks raw English literals in
user-facing components without an allowlist entry.

## Decision

Use **「持倉看板」** (Chinese, full product name) as the editorial watermark
text on the Dashboard hero. The geometry rules (clamp 120-320px, opacity
0.04, ink color, pointer-events none, mobile hide ≤768px, bottom-right
bleed-off-screen) match mockup spec; only the text content swaps.

**`text-transform: uppercase` removed** — Chinese characters don't change
under uppercase, and CJK at huge size with the rule was a no-op. Removed
to keep the intent obvious to future readers.

## Rationale

1. **Product identity** — handoff §1 establishes Chinese product name as
   canonical; Latin "PORTFOLIO" would create a translation mismatch.
2. **Locale lint contract** — repo policy disallows English literals in
   user-facing copy without explicit allowlist entries documenting why
   per usage. Adding "PORTFOLIO" would require an allowlist edit + this
   same decision record. Localising avoids the allowlist circular path.
3. **Editorial bleed-off still works** — at clamp(120-320px) the
   4-character Chinese wordmark exceeds the viewport width on desktop,
   producing the same intentional cut-off-by-edge silhouette the mockup
   gets from a 9-character Latin word.

## What user can change later

If a future round wants Latin "PORTFOLIO" for visual contrast against
Chinese body type, the path is:

1. Add `.locale-known-fails.json` entry: `{ "file":
"src/components/overview/DashboardPanel.jsx", "text": "PORTFOLIO",
"reason": "decorative aria-hidden wordmark — see
docs/decisions/<NEW>.md" }`
2. Write a new decision doc that **explicitly supersedes this one**
   (`Supersedes: 2026-05-07-v2-watermark-zh-localized.md`).
3. Edit the inline DashboardPanel watermark text + remove the comment
   reference here.

Not allowed: silently swapping the text without (1) + (2) — the trail
must remain audit-able per `docs/specs/2026-05-07-v2-claude-design-handoff.md`
opening note ("任何違反此文件的決策必須有覆寫紀錄並標註 supersede").

## Codex Round 3 follow-up note

Codex Round 3 (2026-05-07 03:18) flagged that an inline source comment
alone is "可追，但不是很強的 decision record" — this doc is the strong
record requested.
