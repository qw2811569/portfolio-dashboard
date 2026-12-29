#!/usr/bin/env node

const { chromium } = require("playwright");

const URL = process.env.APP_URL || "http://127.0.0.1:3002";
// 2026-05-23: refreshed markers. Pre-2026-05-21 group "今天，你的部位" was
// a v2 hardcoded fallback removed in PR #185 (audit phase 3A neutral
// headline rewrite).
// 2026-06-10: "研究" tab was renamed to "籌碼" in PR #430 when the research
// page was repurposed as the chips diagnostics page. Smoke marker updated
// to track the new desktop nav label (viewport 1440×900).
// New groups derive from stable text in DashboardPanel.jsx + Header.jsx
// that survives data-availability state (markers must exist whether the
// snapshot is fresh, partial, or fully missing).
const REQUIRED_MARKER_GROUPS = [
  ["持倉看板", "累積 P&L", "本週命中"],
  ["持倉看板", "持倉", "籌碼"],
];
// CI runner doesn't have Vercel Blob storage credentials, so any endpoint that
// reads from Blob (cron markers, snapshot status) will 500. Smoke tests UI render —
// these endpoints degrade gracefully on the frontend (snapshot status → null), so
// excluding them from smoke noise is correct. Real API health is monitored via cron
// alerts, not smoke.
// 2026-10-15 (#1214): /api/portfolio-benchmark-zscore was retired and is no longer
// ignored — a page that requests it again gets the API server's 404 and fails smoke.
const IGNORED_RESPONSE_PATTERNS = [
  /\/api\/target-prices\?code=/,
  /\/api\/daily-snapshot-status/,
  // 2026-06-01: /api/brain auto-save paths (save-holdings / save-events) may
  // legitimately reject in CI because of holdings-overwrite-guard (PR #292:
  // empty/all-empty/seed-fallback writes throw unless confirmOverwrite).
  // Smoke loads a fresh browser with no live data → auto-sync triggers
  // guarded write → 500 propagation. Healthcheck (/api/brain?action=all)
  // already validates read paths via the graceful GET/load-* fallback.
  /\/api\/brain/,
  // 2026-06-20: /api/close-price is the official-close walk-back endpoint the
  // LIVE composer (usePortfolioPanelsContextComposer → useRouteMarketAsOf) fires
  // on cold-start (no marketPriceCache) to resolve the as-of trading day. It
  // reads close snapshots from Blob, so it 500s in CI without credentials. The
  // frontend degrades gracefully (effect .catch → asOf:null → panels show honest
  // empty, never a fabricated today), so excluding it from smoke noise is correct.
  /\/api\/close-price/,
  // 2026-09-30 (PR-HPI-6): the Overview card, the dashboard hero and the Daily print now read
  // /api/holdings-price-index on load. Its store is GCS-only (keyspace holdings_price_index, remote
  // authority), and the CI checkout has no bucket configured, so the handler answers 500 ("GCS bucket
  // is required for holdings_price_index" is not a storage I/O failure, so it is not mapped to
  // storage_unavailable). The UI degrades by contract: the hook's error state renders 暫不可用 with a
  // retry, the hero falls back to 今天先不跟大盤比, and the print gate times out and prints without a
  // comparison (OVERVIEW 契約 4, DASHBOARD 契約 5, DAILY 契約 7). Live health: the VM endpoint.
  /\/api\/holdings-price-index/,
  // The Vite local bridge answers bootstrap directly because it already injects
  // a local-only claim into every API request. Keep this ignore as smoke noise
  // containment if a custom APP_URL points at an auth-protected environment.
  /\/api\/session\/bootstrap/,
];
// 2026-12-24: 買進理由、觀察名單、交易日誌 are merged on the host through /api/portfolio-lists. The CI
// checkout has no storage configured, so that write answers 503 and the lists stay on this device
// until the host is back. Only that 503 is expected here; any other status still fails smoke.
// 2026-12-26: /api/ex-rights reads from ex-rights storage, which is not configured in CI, so it
// answers 503 and the UI displays the missing-data note without badges or metric changes. Only a
// 503 on the exact /api/ex-rights path (with or without query string) is expected here; 500 or
// lookalike paths still fail smoke.
const EXPECTED_STATUS_PATTERNS = [
  { status: 503, pattern: /\/api\/portfolio-lists$/ },
  { status: 503, pattern: /^https?:\/\/[^/?#]+\/api\/ex-rights(?:\?[^#]*)?$/ },
];
const NAVIGATION_TIMEOUT_MS = 20000;
const MARKER_TIMEOUT_MS = 90000;

function matchMarkerGroup(body) {
  return REQUIRED_MARKER_GROUPS.find((markers) => markers.every((marker) => body.includes(marker)));
}

async function main() {
  const browser = await chromium.launch({ headless: true });
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  const issues = [];

  page.on("pageerror", (error) => {
    issues.push(`pageerror: ${error.message}`);
  });

  page.on("console", (message) => {
    const type = message.type();
    const text = message.text();
    if (/^Failed to load resource:/i.test(text)) return;
    if (type === "error" || /ReferenceError|TypeError/.test(text)) {
      issues.push(`console:${type}: ${text}`);
    }
  });

  page.on("response", (response) => {
    if (response.status() < 400) return;
    const url = response.url();
    if (IGNORED_RESPONSE_PATTERNS.some((pattern) => pattern.test(url))) return;
    if (
      EXPECTED_STATUS_PATTERNS.some(
        (rule) => rule.status === response.status() && rule.pattern.test(url)
      )
    )
      return;
    issues.push(`response:${response.status()}: ${url}`);
  });

  try {
    const { stubResearchHistory, isResearchHistoryRequest } = await import(
      "../tests/e2e/support/researchFixture.mjs"
    );
    const origin = new globalThis.URL(URL).origin;
    // Reuse the owner-bootstrap browser fixture only on the local CI/dev server.
    // Remote APP_URL still exercises the real API; this smoke is not API health proof.
    if (["127.0.0.1", "localhost", "[::1]"].includes(new globalThis.URL(URL).hostname)) {
      await stubResearchHistory(page, { origin });
    }
    // Observe before navigation, but give cold bootstrap the full marker budget.
    // Start the bounded response wait only after the shell is ready; an already
    // observed response must also be validated rather than waited for again.
    const isResearchResponse = (response) => isResearchHistoryRequest(response.request(), origin);
    let observedResearchResponse = null;
    page.on("response", (response) => {
      if (!observedResearchResponse && isResearchResponse(response)) {
        observedResearchResponse = response;
      }
    });
    // Local Vite cold starts can leave the document in an interactive state for a while
    // even though the app is still progressively loading modules. Accept the initial
    // navigation commit, then wait for the required UI markers instead.
    await page.goto(URL, { waitUntil: "commit", timeout: NAVIGATION_TIMEOUT_MS });
    await page.waitForFunction(
      (markerGroups) =>
        markerGroups.some((markers) =>
          markers.every((marker) => document.body.innerText.includes(marker))
        ),
      REQUIRED_MARKER_GROUPS,
      { timeout: MARKER_TIMEOUT_MS }
    ).catch(() => {});
    const body = await page.locator("body").innerText();
    const matchedMarkers = matchMarkerGroup(body);

    if (!matchedMarkers) {
      const expected = REQUIRED_MARKER_GROUPS.map((markers) => markers.join(" / ")).join(" OR ");
      const excerpt = body.replace(/\s+/g, " ").slice(0, 280);
      throw new Error(`missing UI marker group: ${expected}\nBody excerpt: ${excerpt}`);
    }

    let researchTimeout;
    try {
      const payload = await Promise.race([
        (async () => {
          const response = observedResearchResponse || await page.waitForResponse(
            isResearchResponse, { timeout: NAVIGATION_TIMEOUT_MS }
          );
          if (response.status() !== 200) {
            throw new Error(`response:${response.status()}: ${response.url()}`);
          }
          return response.json();
        })(),
        new Promise((_, reject) => {
          researchTimeout = setTimeout(() => reject(new Error(
            `Timeout ${NAVIGATION_TIMEOUT_MS}ms exceeded waiting for headers/body`
          )), NAVIGATION_TIMEOUT_MS);
        }),
      ]).catch((error) => {
        throw new Error(`research history response: ${error.message}`);
      });
      if (!Array.isArray(payload?.reports)) throw new Error("invalid research history response");
    } finally {
      clearTimeout(researchTimeout);
    }

    if (issues.length > 0) {
      throw new Error(issues.join("\n"));
    }

    console.log(`✅ UI smoke passed: ${URL}`);
    console.log(`Markers: ${matchedMarkers.join(" / ")}`);
  } finally {
    await browser.close();
  }
}

main().catch((error) => {
  console.error(`❌ UI smoke failed: ${URL}`);
  console.error(error.message || error);
  process.exit(1);
});
