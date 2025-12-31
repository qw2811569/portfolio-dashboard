// @ts-check
/**
 * Error types for reading GitHub through `gh` (#1139, design `.tmp/merge-pr-transient` R4 D).
 *
 * Every failure to obtain a trustworthy answer from GitHub is a `MergePrReadError`. merge-pr's
 * top-level exit turns any of them into one `REFUSED` line with the class label, exit 1 — never an
 * unhandled crash, never the pending exit 3, and never "treat it as an empty policy". Anything that
 * is NOT one of these (a TypeError, …) is a merge-pr bug and is reported as such.
 */

export class MergePrReadError extends Error {
  /** short label printed in the REFUSED line */
  kind = '讀取失敗'
}

/** the same read hit a recognised transient network error on every allowed attempt */
export class TransientGhError extends MergePrReadError {
  kind = '暫時性網路錯誤'
}

/** the whole command's single read budget ran out (not the same as "4 transient errors") */
export class BudgetExhaustedError extends MergePrReadError {
  kind = '讀取預算用完'
}

/** GitHub said rate limit; no short back-off retry (it needs header-aware waiting) */
export class RateLimitedGhError extends MergePrReadError {
  kind = '被 GitHub 限流'
}

/** any other gh failure: 401/403/404/422, auth exit 4, unknown wording — not retried */
export class GhPermanentError extends MergePrReadError {
  kind = 'gh 讀取失敗'
}

/** spawning gh itself failed on this machine (ENOENT, …) — not a network problem */
export class GhLaunchError extends MergePrReadError {
  kind = '本機啟動 gh 失敗'
}

/** the response is not the shape the read declared (strict JSON + schema projection) */
export class ResponseShapeError extends MergePrReadError {
  kind = '回應形狀不對'
}

/** the policy GitHub returned contradicts itself or this repo's local floor */
export class PolicyConflictError extends MergePrReadError {
  kind = '政策衝突'
}
