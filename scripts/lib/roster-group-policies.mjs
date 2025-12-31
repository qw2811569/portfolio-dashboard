// @ts-check

/**
 * 族群同向 → catalyst 降級的分組，兩個 cron 各一份。
 *
 * 權威來源是 `docs/podcast/tracking-universe.md`「來源」欄裡的**層別**
 * （ABF 第3層／真重疊），不是來源名稱本身：「創意圖卡」橫跨 ABF 第3層與封測第4層
 * 兩層，只有同層才吃同一個 catalyst；3711 日月光投控是封測第4層、獨自一檔，
 * 沒有「同向」可言，所以不入組。
 *
 * `minSyncedRatio` 的語意是「幾分之幾同向才算族群輪動」
 * （`scripts/lib/quality-gate.mjs:33`），所以**成員數變動時必須同步調整**：
 * 2026-07-27 3693 營邦結算退出後真重疊組從 4 檔剩 3 檔，原本的 0.75（四取三）
 * 會默默變成三取三，比原意嚴格 —— 該降級的族群輪動不再降級，被當成 real mutation。
 *
 * 放在這支沒有 side effect 的 leaf module，是為了讓 `check:roster-policy-parity`
 * 能只載入這些值來比對，不必 import 兩支會拉起 storage adapter 的 cron entrypoint。
 * 兩份仍是分開的常數，所以「其中一份被改、另一份沒改」這種漂移依然表達得出來，
 * 也依然被 parity gate 擋。
 *
 * FIXME(R37)：active-universe deep module 落地後，這兩份改由 roster 的來源欄推導，
 * 不再手寫。
 *
 * @typedef {{ groupCodes: ReadonlyArray<string>, minSyncedRatio: number, catalystSigma: number }} RosterGroupPolicy
 */

/** @type {ReadonlyArray<RosterGroupPolicy>} */
export const PODCAST_GROUP_POLICIES = Object.freeze([
  Object.freeze({
    groupCodes: Object.freeze(['3037', '8046', '3189']),
    minSyncedRatio: 0.66,
    catalystSigma: 2,
  }),
  Object.freeze({
    groupCodes: Object.freeze(['3231', '6669', '2356']),
    minSyncedRatio: 0.66,
    catalystSigma: 2,
  }),
])

/** @type {ReadonlyArray<RosterGroupPolicy>} */
export const CHIPS_GROUP_POLICIES = Object.freeze([
  Object.freeze({
    groupCodes: Object.freeze(['3037', '8046', '3189']),
    minSyncedRatio: 0.66,
    catalystSigma: 2,
  }),
  Object.freeze({
    groupCodes: Object.freeze(['3231', '6669', '2356']),
    minSyncedRatio: 0.66,
    catalystSigma: 2,
  }),
])
