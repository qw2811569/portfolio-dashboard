// @ts-check
//
// Turn contract：一個 agentic turn 的工作帳，以及「可不可以停」的判準。
//
// ## 為什麼存在
//
// 2026-08-25 Codex 對本 repo 的 transcript 做了一次量測：一個 session 裡有
// **至少 19 次可核實的停擺**——Claude 在還有自己做得完的工作時以報告結束回合，
// 使用者必須主動催（15 次直接催、4 次 regex 漏報）。從上一個 end_turn 到催促的
// 中位間隔是 61.4 分鐘，所以不是使用者沒耐心。
//
// 散文規則早就存在（`feedback_never_yield_while_work_pending`、
// `feedback_poll_agents_actively_never_wait_for_user`、後來的鐵律 19），全部失效。
//
// ## 鐵律 19 的自測為什麼擋不住
//
// 它問「拿掉最後一個 tool call，交付物有沒有變少？」——Codex 對 21 個應被擋下的
// 案例做 prior-state audit，**21/21 的最後一個 tool call 都有實質產出**（開 PR、
// 跑驗證），依那個自測會全部 PASS。
//
// **它測的是 local action value，不是 global terminality。** 這支模組測後者。
//
// ## 設計
//
// - producer（本檔的 mutation API）登記工作；verifier（`check-turn-contract.mjs`）
//   獨立裁決，**producer 不得自判 PASS**。
// - terminal reason 是**列舉**，不是自由文字。「CI 還在跑」「先報進度」「我這邊做完了」
//   都不是合法理由。
// - 預設 `shadow` 模式：只記錄不阻擋，累積 corpus 之後才 enforce。

/** 合法的 terminal reason。不在這張表裡的一律不算可以停。 */
export const TERMINAL_REASONS = Object.freeze([
  'complete',
  'awaiting_user_authorization',
  'awaiting_user_signature',
  'awaiting_irreversible_scope',
  'scheduled',
])

/** 需要使用者本人動作的 terminal reason —— 這幾種才准在還有 blocked_user item 時收工。 */
export const USER_BLOCKER_REASONS = Object.freeze([
  'awaiting_user_authorization',
  'awaiting_user_signature',
  'awaiting_irreversible_scope',
])

export const ITEM_STATES = Object.freeze([
  'ready',
  'running',
  'needs_supervision',
  'blocked_user',
  'done',
])

export const SCHEMA_VERSION = 1

/** @returns {import('./turn-contract.mjs').Contract} */
export function emptyContract({ sessionId, turnId, rootGoal, mode = 'shadow', now }) {
  return {
    schema: SCHEMA_VERSION,
    sessionId,
    turnId,
    mode,
    rootGoal,
    items: [],
    leases: [],
    deliverables: [],
    terminal: null,
    interventionCount: 0,
    // CAS 用的寫入序號。2026-08-28 Codex R15：contract 有三個 writer，
    // 而 read-modify-write 中間沒有任何 isolation。`updateContractAtomic`
    // 每寫一次 +1，讓「這份被誰蓋過」可觀察。
    revision: 0,
    updatedAt: now,
  }
}

const isNonEmptyString = (v) => typeof v === 'string' && v.trim().length > 0

/**
 * Contract 的結構驗證。壞掉的 contract **不得**被當成「沒有 contract」而放行——
 * 那會讓「把檔案弄壞」變成繞過 guard 的最省事方法。
 * @returns {string[]} violations（空陣列 = 結構合法）
 */
/**
 * 迭代前的型別閘。**不要用 `x || []`**：`{}` 是 truthy，`for...of {}` 直接丟
 * `TypeError: object is not iterable`。2026-08-25 Codex R4 抓到 validateShape
 * 就是這樣——它在第 88 行正確記下「items 不是陣列」，第 91 行立刻迭代同一個值，
 * 於是**驗證器在報告違規的下一行殺掉自己**，evaluate 的 early return 永遠到不了。
 */
function asArray(v) {
  return Array.isArray(v) ? v : []
}

export function validateShape(contract) {
  const bad = []
  if (!contract || typeof contract !== 'object') return ['contract 不是物件']
  if (contract.schema !== SCHEMA_VERSION) bad.push(`schema 應為 ${SCHEMA_VERSION}，收到 ${contract.schema}`)
  for (const k of ['sessionId', 'turnId', 'rootGoal']) {
    if (!isNonEmptyString(contract[k])) bad.push(`缺 \`${k}\``)
  }
  if (!Array.isArray(contract.items)) bad.push('`items` 不是陣列')
  if (!Array.isArray(contract.leases)) bad.push('`leases` 不是陣列')
  if (!Array.isArray(contract.deliverables)) bad.push('`deliverables` 不是陣列')
  for (const it of asArray(contract.items)) {
    if (!isNonEmptyString(it?.id)) bad.push('item 缺 id')
    if (!ITEM_STATES.includes(it?.state)) bad.push(`item ${it?.id}: state 非法（${it?.state}）`)
  }
  for (const l of asArray(contract.leases)) {
    if (!isNonEmptyString(l?.id)) bad.push('lease 缺 id')
    if (!['running', 'terminal'].includes(l?.state)) bad.push(`lease ${l?.id}: state 非法（${l?.state}）`)
  }
  // revision 只在**存在時**驗：舊 contract（修法前寫的）沒有這欄，不該被判違規。
  // 但它一旦存在就必須是非負整數——CAS 靠它對帳，一個 `"3"` 或 `-1` 會讓
  // 「被誰蓋過」這件事變成猜的。
  if (contract.revision !== undefined) {
    if (!Number.isInteger(contract.revision) || contract.revision < 0) {
      bad.push(`revision 必須是非負整數，收到 ${JSON.stringify(contract.revision)}`)
    }
  }
  if (contract.terminal != null) {
    if (!TERMINAL_REASONS.includes(contract.terminal?.reason)) {
      bad.push(
        `terminal.reason 非法：${contract.terminal?.reason}。` +
          `合法值只有 ${TERMINAL_REASONS.join(' / ')}——「CI 還在跑」「先報進度」不是理由。`
      )
    }
  }
  return bad
}

/**
 * 核心裁決。**純函式**：不碰檔案、不碰網路、不看時鐘以外的東西。
 *
 * @param {object} contract
 * @param {object} [live] Stop hook 的 stdin：`{ background_tasks, session_crons }`。
 *   有給就用它 refresh lease —— 幾十分鐘前寫下的 `running` 不可信。
 * @param {(p: string) => boolean} [exists] deliverable 存在性 probe（注入以便測試）
 * @returns {{ok: boolean, codes: string[], actionable: string[], terminal: string|null}}
 */
// `exists` 沒有預設值——**這是刻意的**。2026-08-27 Codex R13：它本來預設
// `() => true`，也就是「拿不到 probe 時，交付物一律當成存在」。autostart 呼叫
// 時只傳一個參數，於是 required deliverable 明明不在硬碟上，`evaluate` 照樣回
// ok，舊 contract 被判定已結案然後被**覆蓋掉**。
//
// 拿不到 probe 不等於交付物在。改成 fail-closed：沒 probe 就開
// `DELIVERABLE_UNVERIFIABLE`，讓呼叫端自己決定要不要接受一個驗不到的裁決。
export function evaluate(contract, live = {}, exists = null) {
  const shape = validateShape(contract)
  if (shape.length > 0) {
    return { ok: false, codes: ['INVALID_RECEIPT'], actionable: shape, terminal: null }
  }

  const codes = []
  const actionable = []
  const items = asArray(contract.items)
  const doneIds = new Set(items.filter((i) => i.state === 'done').map((i) => i.id))

  // ── 用 live 訊號覆寫 lease 狀態 ──────────────────────────────
  const liveIds = new Set([
    ...(live.background_tasks || []).map((t) => t?.id ?? t?.taskId).filter(Boolean),
    ...(live.session_crons || []).map((c) => c?.id ?? c?.wakeId).filter(Boolean),
  ])
  const leases = asArray(contract.leases).map((l) => {
    if (l.state !== 'running') return l
    // live 訊號說它不在了 → 它已經 terminal，contract 過期
    if (live.background_tasks || live.session_crons) {
      const alive = [l.receipt, l.wakeId, l.id].filter(Boolean).some((k) => liveIds.has(k))
      return alive ? l : { ...l, state: 'terminal', staleRunning: true }
    }
    return l
  })

  // ── 1. 沒提出 terminal ────────────────────────────────────
  if (contract.terminal == null) {
    codes.push('NO_TERMINAL_PROPOSAL')
    actionable.push('contract 沒有 terminal 提案：先決定這個 turn 為什麼可以結束，再結束')
  }

  // ── 2. 還有可以立刻做的事 ─────────────────────────────────
  const ready = items.filter((i) => i.state === 'ready')
  const unblocked = ready.filter((i) => (i.dependsOn || []).every((d) => doneIds.has(d)))
  if (unblocked.length > 0) {
    codes.push('READY_WORK_REMAINS')
    for (const i of unblocked) actionable.push(`${i.id}: ${i.title || '(未命名)'} —— 依賴已滿足，現在就能做`)
  }

  // ── 3. 有人在跑但沒有 durable owner ────────────────────────
  const running = items.filter((i) => i.state === 'running' || i.state === 'needs_supervision')
  for (const i of running) {
    const owner = String(i.owner || '')
    if (!owner.startsWith('runner:')) {
      codes.push('UNOWNED_RUNNING_WORK')
      actionable.push(
        `${i.id}: state=${i.state} 但 owner=${owner || '(空)'} —— ` +
          '沒有持有 receipt 的 runner，沒人會把它跑完'
      )
    }
  }

  // ── 4. 背景工作沒有回到本 session 的路 ─────────────────────
  for (const l of leases) {
    if (l.state !== 'running') continue
    if (!isNonEmptyString(l.receipt) && !isNonEmptyString(l.wakeId)) {
      codes.push('BACKGROUND_WITHOUT_REENTRY')
      actionable.push(`lease ${l.id}(${l.kind}) 在跑，但沒有 receipt 也沒有 wake —— 沒有東西會叫醒這個 session`)
    }
  }
  const stale = leases.filter((l) => l.staleRunning)
  if (stale.length > 0) {
    codes.push('STALE_LEASE')
    for (const l of stale) actionable.push(`lease ${l.id} 在 contract 裡標 running，但 live 訊號裡不存在：它早就結束了，去讀結果`)
  }

  // ── 5. 交付物 ─────────────────────────────────────────────
  const requiredDeliverables = asArray(contract.deliverables).filter((d) => d?.required !== false)
  if (requiredDeliverables.length > 0 && typeof exists !== 'function') {
    codes.push('DELIVERABLE_UNVERIFIABLE')
    actionable.push(
      `有 ${requiredDeliverables.length} 筆 required deliverable，但 evaluate() 沒拿到存在性 probe——驗不到就不算過`,
    )
  } else {
    for (const d of requiredDeliverables) {
      if (!exists(d.path)) {
        codes.push('DELIVERABLE_MISSING')
        actionable.push(`required deliverable 不存在：${d.path}`)
      }
    }
  }

  // ── 6. terminal 宣稱與現況矛盾 ─────────────────────────────
  const reason = contract.terminal?.reason
  if (reason === 'complete') {
    const notDone = items.filter((i) => i.state !== 'done')
    if (notDone.length > 0) {
      codes.push('TERMINAL_TEXT_CONTRADICTION')
      actionable.push(`terminal=complete 但還有 ${notDone.length} 個 item 不是 done：${notDone.map((i) => i.id).join(', ')}`)
    }
    if (leases.some((l) => l.state === 'running')) {
      codes.push('TERMINAL_TEXT_CONTRADICTION')
      actionable.push('terminal=complete 但還有 lease 在 running')
    }
  }
  if (USER_BLOCKER_REASONS.includes(reason)) {
    const independent = items.filter((i) => ['ready', 'running', 'needs_supervision'].includes(i.state))
    if (independent.length > 0) {
      codes.push('FALSE_USER_BLOCKER')
      actionable.push(
        `terminal=${reason}，但還有 ${independent.length} 個不依賴使用者的 item：` +
          `${independent.map((i) => i.id).join(', ')}——先把它們做完再說卡在使用者`
      )
    }
    const b = contract.terminal || {}
    const missing = ['exactAction', 'exactQuestion'].filter((k) => !isNonEmptyString(b[k]))
    if (missing.length > 0) {
      codes.push('BLOCKER_EVIDENCE_MISSING')
      actionable.push(`terminal=${reason} 缺 ${missing.join(' / ')}：要說清楚請使用者做什麼、回答什麼`)
    }
  }
  if (reason === 'scheduled') {
    const hasWake = leases.some((l) => l.kind === 'scheduled_wake' && isNonEmptyString(l.wakeId))
    if (!hasWake) {
      codes.push('BACKGROUND_WITHOUT_REENTRY')
      actionable.push('terminal=scheduled 但沒有任何帶 wakeId 的 scheduled_wake lease')
    }
    const independent = items.filter((i) => i.state === 'ready')
    if (independent.length > 0) {
      codes.push('READY_WORK_REMAINS')
      actionable.push(`terminal=scheduled 但還有 ${independent.length} 個 ready item 不必等`)
    }
  }

  const uniq = [...new Set(codes)]
  return { ok: uniq.length === 0, codes: uniq, actionable: [...new Set(actionable)], terminal: reason ?? null }
}

/**
 * 自激迴圈的誠實故障：連續兩次 Stop 而 contract state 完全沒變 → 不再 block。
 * 這不是成功路徑，是防無限 token loop；呼叫端必須把它當機械失敗回報。
 */
/**
 * 這份 contract 已經**結案**了嗎？
 *
 * ⚠️ 這支住在 lib 而不是 autostart，是 2026-08-27 Codex R14 逼出來的：
 * 原本只有 autostart 有這個判斷，CLI 的 `init` 完全沒有。於是
 *
 *     turn-contract init --goal old --mode enforce
 *     turn-contract add W1 ready
 *     turn-contract terminal complete
 *     turn-contract init --goal new       ← 無條件覆蓋
 *     → mode=shadow · items=[]
 *
 * enforce 模式、還有一筆 ready 的工作，就這樣被清成空的 shadow contract。
 * 這跟 R11 抓到的 autostart 症狀是**同一個 class**——我修了其中一條路徑，
 * 另一條連判斷都沒有。同一個問題兩次穿過修法，依鐵律 16 要重審模型：
 * 模型錯在「settlement 判斷跟著呼叫端走」，正解是它只能有一份，放在契約本身這一層。
 *
 * 判準：`terminal != null`（producer 提了案）**且** `evaluate().ok`（裁決通過）。
 * `exists` 是交付物存在性 probe，**不能省**——`evaluate` 拿不到它會開
 * DELIVERABLE_UNVERIFIABLE，因為「驗不到」不等於「在」。
 *
 * @param {string} file
 * @param {(f: string) => string} readFile
 * @param {(p: string) => boolean} pathExists
 * @returns {boolean}
 */
export function isSettled(file, readFile, pathExists) {
  try {
    const contract = JSON.parse(readFile(file))
    const verdict = evaluate(contract, {}, pathExists)
    return contract?.terminal != null && verdict.ok === true
  } catch {
    return false
  }
}

export function shouldGiveUp(contract, previousStateHash, currentStateHash) {
  if (previousStateHash && currentStateHash && previousStateHash === currentStateHash) {
    return (contract.interventionCount || 0) >= 1
  }
  return false
}

/** contract 的可比對狀態指紋（不含 updatedAt，否則每次都不同）。 */
export function stateHash(contract) {
  const shape = {
    items: asArray(contract.items).map((i) => [i.id, i.state, i.owner ?? '']),
    leases: asArray(contract.leases).map((l) => [l.id, l.state, l.receipt ?? '', l.wakeId ?? '']),
    deliverables: asArray(contract.deliverables).map((d) => [d.path, d.required !== false]),
    terminal: contract.terminal?.reason ?? null,
  }
  return JSON.stringify(shape)
}
