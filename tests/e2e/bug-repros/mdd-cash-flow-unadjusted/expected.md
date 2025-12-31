# MDD cash-flow replay expected

- Route: `/portfolio/me/overview` (後台總覽)
- Desktop: `1440x900`
- Mobile: `375x812`
- The replay still serves the half-sale `/api/portfolio-mdd` payload, but since PR-HPI-6a (OVERVIEW 契約 4) the overview never requests it: zero `/api/portfolio-mdd` requests.
- `[data-kpi-label="最大回撤"]` does not exist; `[data-kpi-label="持股價格回撤"]` shows `暫不可用` with `目前沒有可顯示的持股價格指數。` (HPI `head_missing` fixture).
- Card is disabled and does not contain `-50.0%`, `0.0%`, `需要歷史快照`, or `N/7 天快照`.
- Screenshot is visually inspected for unchanged KPI layout and readable wrapping.
