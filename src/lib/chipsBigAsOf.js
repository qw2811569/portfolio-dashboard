// @ts-check
// #1335 PR-C / #1437: the server and client projection both use the finite-big adapter.
// The shared weekly reducer below receives only rows whose metric is a finite number.

/**
 * Resolve the §3 大戶 kicker's 「本期」date from the assembled holdings.
 *
 * 大戶 (TDCC) is weekly. The kicker shows ONE date, so it may only claim a
 * single 本期 when every holding that HAS 大戶 data agrees on the same week —
 * showing `max(asOf.big)` across MIXED weeks would imply "all 大戶 is this
 * fresh" when only one stock is (Codex R11 honesty catch). Rules:
 *   - dated = admitted finite-big holdings carrying a string `asOf.big`
 *   - undated = holdings that HAVE a 大戶 metric (`big != null`) but NO
 *     `asOf.big` — i.e. legacy snapshot rows written before PR-A (or a source
 *     that didn't stamp a date). These have unknown 大戶 freshness but DON'T
 *     block a date for the rows that do agree.
 *   - rows with `big == null` (register-tier / fetch-failed — no 大戶 data at
 *     all) are NOT counted here; the LOCK §5.1 TDCC-only footnote carries those.
 *   - one distinct week among dated → that week (show 本期)
 *   - zero dated OR mixed weeks → null (honest "no single 本期"; the UI drops
 *     the parenthetical rather than fabricate today's date)
 *
 * `coverage` is exposed for diagnostics / tests (legacy + mixed paths); `undated`
 * counts only big-without-asOf rows, NOT no-big rows.
 *
 * @param {Array<{ big?: number | null, asOf?: { big?: string | null } }>} holdings
 * @returns {{ date: string | null, coverage: { dated: number, undated: number, weeks: string[] } }}
 */
function resolveChipsBigAsOf(holdings) {
  const weeks = new Set()
  let dated = 0
  let undated = 0
  for (const rec of holdings || []) {
    const d = rec?.asOf?.big
    if (typeof d === 'string' && d) {
      dated += 1
      weeks.add(d)
    } else if (rec?.big != null) {
      // Has a 大戶 metric but no asOf (legacy snapshot written before PR-A, or a
      // source that didn't stamp a date) → counts as undated, never fabricated.
      undated += 1
    }
  }
  const week = [...weeks]
  const date = week.length === 1 ? week[0] : null
  return { date, coverage: { dated, undated, weeks: week.sort() } }
}

/**
 * #1335 PR-C (decision §5 "bigAsOf／bigAsOfCoverage 從真 finite big 和 asOf.big 導出"; LOCK
 * 契約 6 「大戶全缺 … 去掉（本期 …）」): only rows with a finite 大戶 metric take part. A row
 * whose `big` is not finite has no 大戶 data whatever its `asOf.big` says (the builder stamps
 * `asOf.big` from the TDCC table even when it could not derive `big`), so it never dates 本期
 * nor splits the week. Finite 0 is data.
 *
 * @param {Array<{ big?: number | null, asOf?: { big?: string | null } }>} holdings
 */
export function resolveChipsFiniteBigAsOf(holdings) {
  return resolveChipsBigAsOf((holdings || []).filter((rec) => Number.isFinite(rec?.big)))
}
