// @ts-check
import { formatTaipeiDate } from '../../../src/lib/dataAdapters/twseOfficialUtils.js'
import { chipsCoreApplicable } from '../../../src/lib/chipsCoreWinner.js'
import { buildHoldingChipDomain, computeChipsWindowStartDate } from './build-record.js'

const memo = new Map()
const failures = new Map()
const inflight = new Map()
let generation = 0

export function resetRetargetDaysForTest() {
  memo.clear()
  failures.clear()
  inflight.clear()
  generation += 1
}

function remember(key, row, today) {
  memo.delete(key)
  memo.set(key, { row, today })
  while (memo.size > 256) memo.delete(memo.keys().next().value)
}

export async function readRetargetDay({ code, date, budget, build, isComplete, dispatch }) {
  const today = formatTaipeiDate(new Date())
  for (const map of [memo, failures]) {
    for (const [key, entry] of map) if (entry.today !== today) map.delete(key)
  }
  if (budget.isExpired()) return null
  const domain = buildHoldingChipDomain(code, {
    date,
    startDate: computeChipsWindowStartDate(date),
    endDate: date,
    includePriceSanity: true,
  })
  const key = JSON.stringify([date, code, domain])
  const cached = memo.get(key)
  if (cached) {
    remember(key, cached.row, today)
    return { row: cached.row, terminal: 'retarget-memo' }
  }
  if (!budget.canDispatch()) return null
  if (Date.now() - (failures.get(key)?.at ?? -Infinity) < 300_000) return null
  let shared = inflight.get(key)
  const epoch = generation
  if (!shared) {
    shared = dispatch(() => build(code, date))
    inflight.set(key, shared)
    const cleanup = () => {
      if (inflight.get(key) === shared) inflight.delete(key)
    }
    shared.then(cleanup, cleanup)
  }
  try {
    const row = await budget.wait(shared)
    // A completion after this request's deadline or Taipei midnight has no memo
    // or storage effect. Each joined request owns its own wait/admission budget.
    if (budget.isExpired() || generation !== epoch || formatTaipeiDate(new Date()) !== today)
      return null
    if (isComplete(row, code, date) && chipsCoreApplicable(row, domain)) {
      remember(key, row, today)
      failures.delete(key)
      return { row, terminal: 'retarget-live' }
    }
    failures.set(key, { today, at: Date.now() })
  } catch (error) {
    if (
      generation === epoch &&
      formatTaipeiDate(new Date()) === today &&
      !['CORE_DEADLINE', 'BUILD_NOT_DISPATCHED'].includes(error?.code)
    ) {
      failures.set(key, { today, at: Date.now() })
    }
  }
  return null
}
