// @ts-check
/**
 * 訊號轉發＋bounded escalation 狀態機；kill/clock 可注入。
 * target 是呼叫端建立的專用 process group，不是它的 direct child。
 * direct child exit 不是群組死亡證據，不能因此撤掉 escalation。
 * 第一個取消訊號決定退出身分；後續訊號照轉發，但不重設期限。
 *
 * 為什麼抽成可注入 kill／clock 的狀態機：真 OS 訊號從行程外送不準
 * spawn／handler 的窄窗；假 clock／kill 可決定性地驗證第一訊號與單一期限。
 * 本模組不 spawn、不做 I/O；實際群組身分與死亡證據由呼叫端核對。
 *
 * @param {object} deps
 * @param {(signal: NodeJS.Signals) => boolean} deps.kill
 *   對已核對身分的目標送訊號；true 只代表送出，不代表死亡。
 * @param {number} deps.graceMs
 * @param {(fn: () => void, ms: number) => any} [deps.setTimeoutFn]
 * @param {(handle: any) => void} [deps.clearTimeoutFn]
 * @param {(killOk: boolean) => void} [deps.onEscalate]
 *   先 kill、保存 boolean，再回呼，讓診斷能誠實報告結果。
 */
export function createSignalForwardingController({
  kill,
  graceMs,
  setTimeoutFn = setTimeout,
  clearTimeoutFn = clearTimeout,
  onEscalate = () => {},
}) {
  /** @type {NodeJS.Signals | null} */
  let forwardedSignal = null
  /** @type {boolean | null} */
  let firstForwardKillOk = null
  /** @type {boolean | null} */
  let escalationKillOk = null
  /** @type {ReturnType<typeof setTimeout> | null} */
  let escalationTimer = null
  let escalationScheduled = false
  let killAttempted = false
  let targetAlive = true

  const forwardSignal = (/** @type {NodeJS.Signals} */ signal) => {
    if (forwardedSignal === null) forwardedSignal = signal
    if (!targetAlive) return
    if (!escalationScheduled) {
      // 先排期限，再做可能需要 /proc 身分掃描的 kill；掃描時間不能加到 grace 上。
      escalationScheduled = true
      escalationTimer = setTimeoutFn(() => {
        escalationTimer = null
        if (!targetAlive) return
        killAttempted = true
        // Codex controller-preview：先 kill、記結果、再 onEscalate；
        // 若先印訊息，kill(false) 也會被誤報為成功。
        escalationKillOk = kill('SIGKILL')
        onEscalate(escalationKillOk)
      }, graceMs)
    }
    killAttempted = true
    const ok = kill(signal)
    if (firstForwardKillOk === null) firstForwardKillOk = ok
  }

  const clearEscalation = () => {
    // Codex R72：太早清 timer 等於拆安全網。呼叫端只能在確認整組死亡
    // 或 spawn 未成功時清除，direct child exit 不能代替群組死亡。
    if (escalationTimer !== null) {
      clearTimeoutFn(escalationTimer)
      escalationTimer = null
    }
  }
  // 只准在目標群組已觀察無活成員（或 spawn 根本未成功）後呼叫。
  const markTargetDead = () => {
    targetAlive = false
    clearEscalation()
  }

  return {
    forwardSignal,
    markTargetDead,
    clearEscalation,
    get forwardedSignal() {
      return forwardedSignal
    },
    get firstForwardKillOk() {
      return firstForwardKillOk
    },
    get escalationKillOk() {
      return escalationKillOk
    },
    get killAttempted() {
      return killAttempted
    },
    get hasEscalationTimer() {
      return escalationTimer !== null
    },
  }
}
