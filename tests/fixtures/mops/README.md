# MOPS raw fixtures

## Capture method

Captured from the VM with:

```bash
curl -X POST 'https://mops.twse.com.tw/mops/web/ajax_t05st10_ifrs' \
  -H 'Content-Type: application/x-www-form-urlencoded' \
  -d 'step=9&functionName=t05st10_ifrs&dataType=2&year=2026&month=05&CO_ID=8227' \
  > monthly-revenue-8227-2026-05.html
```

Change `year`, `month`, and the output filename for adjacent raw captures.

## Files

- `monthly-revenue-8227-2026-04.html` - captured 2026-06-07 - revenue=272523000 - YoY=207.02
- `monthly-revenue-8227-2026-03.html` - captured 2026-06-07 - revenue=151624000
- `monthly-revenue-8227-2026-05.html` - captured 2026-06-07 - before-publish-window response

## Whitespace exception

Raw MOPS HTML includes trailing whitespace. `git diff --check` would fail for
these fixtures, and that is intentional. Do not sanitize the raw HTML fixture
files, because the parser tests should stay coupled to production MOPS behavior.

The repository root `.gitattributes` disables whitespace checks for
`tests/fixtures/mops/*.html` only.

## Checksums (post-capture)

- `monthly-revenue-8227-2026-04.html`: sha256=e3d95978cdf625121fc643efe29b118112f5b180e2956cc1a85a43a1f6058757 (size 6516)
- `monthly-revenue-8227-2026-03.html`: sha256=2ff577ecab05a3d82fbd05ba48ac7a3a6afff2b266a6f539ed427dddfb9de597 (size 6489)
- `monthly-revenue-8227-2026-05.html`: sha256=e96a95cbf45e2cff14a8d4c5545a487040d5915f71e18729a7d678c59fa2f0ac (size 2671)
