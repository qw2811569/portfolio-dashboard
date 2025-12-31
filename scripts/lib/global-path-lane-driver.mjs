// @ts-check
/** Offline driver's budget/receipt adapter. Never reads or writes lane/queue state. */
import { existsSync, readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { parseStrictJson } from './strict-json-projection.mjs'

// Policy: worker 60m + health retries 44m + CI 360m + merge 60m + 76m I/O/readback.
export const DRIVER_MS = 600 * 60_000
const sourcePattern = /^[1-9]\d*:[a-f0-9]{40}$/
/** Read only this source's private receipt journal; a malformed row quarantines this source. */
export function driverReceipt(path, source) {
  const [pr, head] = source.split(':')
  if (!sourcePattern.test(source)) throw Error('invalid driver source identity')
  if (!existsSync(path)) return null
  const rows = readFileSync(path, 'utf8')
    .split('\n')
    .filter(Boolean)
    .map((line) => parseStrictJson(line))
  if (rows.some((r) => !r || typeof r !== 'object' || Array.isArray(r)))
    throw Error('invalid driver receipt row')
  const found =
    rows.findLast(
      (r) =>
        Number(r.requestedPr ?? r.pr) === Number(pr) &&
        r.generation &&
        (Number(r.pr) === Number(pr) ? r.sourceHead === head : r.candidateHead === head)
    ) ?? null
  if (!found && rows.some((r) => r.generation))
    throw Error('driver receipt source identity changed')
  return found
}

/** Fresh visits get a preparation envelope. Only nonterminal recovery retains an old deadline. */
export function driverEntry(path, source, now = Date.now()) {
  if (!Number.isSafeInteger(now) || now < 0) throw Error('invalid driver clock')
  const receipt = driverReceipt(path, source)
  if (
    !receipt ||
    (receipt.schema === 'global-lane-follow/v2' &&
      receipt.result === 'lane-yielded' &&
      receipt.code === 5)
  )
    return { mode: 'fresh', deadline: now + DRIVER_MS }
  verifyDriverResume(receipt, receipt.deadline, now)
  return { mode: 'resume', deadline: receipt.deadline, generation: receipt.generation }
}

export function verifyDriverResume(receipt, deadline, now = Date.now()) {
  const ended =
    receipt?.schema === 'lane-observation-ended/v1' && receipt.result === 'lane-observation-ended'
  const checkpoint =
    receipt?.schema === 'global-lane-follow/v2' &&
    receipt.result === 'lane-ci-observation' &&
    receipt.phase === 'awaitingCi' &&
    ['pending', 'unverified', 'success'].includes(receipt.status)
  const pendingPoll =
    receipt?.schema === 'global-lane-follow/v2' &&
    receipt.result === 'lane-poll' &&
    receipt.retryable === true &&
    [1, 3, 4].includes(receipt.status)
  if (
    !(ended || checkpoint || pendingPoll) ||
    !['awaitingCi', 'active'].includes(receipt.phase) ||
    typeof receipt.generation !== 'string' ||
    !receipt.generation ||
    !Number.isSafeInteger(deadline) ||
    !Number.isSafeInteger(now) ||
    receipt.deadline !== deadline ||
    deadline - now > DRIVER_MS ||
    !Number.isSafeInteger(receipt.phaseDeadline) ||
    deadline - now < 45_000
  )
    throw Error('driver resume requires the same bounded nonterminal observation receipt')
  // Any observation receipt may precede activation; its cached phase deadline is only a hint.
  // The generation-pinned queue must read current phase/intent under the fixed outer deadline.
  // A receipt never authorizes activation or another submission.
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  try {
    const [operation, path, source, bound] = process.argv.slice(2)
    if (operation === '--entry') {
      const entry = driverEntry(path, source)
      console.log(
        `${entry.mode} ${entry.deadline}${entry.generation ? ' ' + entry.generation : ''}`
      )
    } else if (operation === '--remaining') {
      const deadline = Number(path)
      if (!Number.isSafeInteger(deadline) || deadline - Date.now() < 45_000)
        throw Error('driver deadline ended')
      console.log(Math.floor((deadline - Date.now()) / 1000))
    } else if (operation === '--resume') {
      const receipt = driverReceipt(path, source)
      verifyDriverResume(receipt, Number(bound))
      console.log(receipt.generation)
    } else if (operation === '--registered') process.exitCode = driverReceipt(path, source) ? 0 : 1
    else throw Error('unknown driver budget/receipt operation')
  } catch (error) {
    console.error(error.message)
    process.exitCode = 2
  }
}
