// @ts-check
// 給子程序用的固定時鐘（followups #25）：`node --import <這支> script.mjs`，環境變數 FIXED_CLOCK_ISO 給「現在」。
// 只換「不帶參數的 new Date()」與 Date.now()；new Date(x) 照舊。見證要從程序外跑真的 CLI，
// 所以時鐘在 preload 換，不在被測程式裡加測試用開關。
// 沒設 FIXED_CLOCK_ISO 就直接丟錯：preload 被載入卻沒時鐘，表示測試寫錯，不能靜默用真的現在。
const iso = process.env.FIXED_CLOCK_ISO
const fixed = Date.parse(iso ?? '')
if (!Number.isFinite(fixed))
  throw new Error(`fixed-clock-preload：FIXED_CLOCK_ISO 不是合法時間（${iso}）`)

const RealDate = Date
class FixedDate extends RealDate {
  /** @param {any[]} args */
  constructor(...args) {
    if (args.length === 0) super(fixed)
    else super(.../** @type {[any]} */ (args))
  }

  static now() {
    return fixed
  }
}
globalThis.Date = /** @type {DateConstructor} */ (/** @type {unknown} */ (FixedDate))
