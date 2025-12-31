#!/usr/bin/env node
// @ts-check
/**
 * check:roster-policy-parity
 *
 * `docs/podcast/tracking-universe.md` is the roster authority. Two crons keep their
 * own copy of it as group policies — the 族群同向 → catalyst downgrade needs to know
 * who belongs to a group. Copies drift: 3693 營邦 settled out on 2026-07-27 and the
 * chips copy still carried it, so its group denominator counted a stock nobody
 * tracks, and its ratio (written for four members) silently became "all three must
 * move" for the three that remained.
 *
 * This compares VALUES, not source text. A gate that greps for a variable name
 * passes on any file that mentions it — that is how the previous MA20 "fix" looked
 * verified while the producer was untouched (docs/decisions/2026-07-26-podcast-production-gate-hardening.md, P0-3).
 *
 * Exits non-zero and names the offending group when a copy stops matching the roster.
 */
import { readFile } from 'node:fs/promises'
import { parseArgs } from 'node:util'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

// Imported from the leaf module, not from the two cron entrypoints: this gate runs
// in the static chain and should not drag a storage adapter into it just to read
// two constants.
import { CHIPS_GROUP_POLICIES, PODCAST_GROUP_POLICIES } from './lib/roster-group-policies.mjs'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const UNIVERSE_PATH = path.join(ROOT, 'docs/podcast/tracking-universe.md')

/**
 * The catalyst group a roster row belongs to, from its 來源 column.
 *
 * The grouping key is the LAYER, not the research source. 「創意圖卡」 spans two
 * layers — ABF 第3層 (3037/8046/3189) and 封測第4層 (3711) — and only stocks in the
 * same layer move on the same catalyst, which is what the downgrade is about. A
 * single-member layer needs no policy: one stock cannot move "in sync".
 *
 * Matching is by substring because a row can belong to two sources at once
 * (3231 緯創 reads 「真重疊 + 5-28 A 級」).
 *
 * @param {string} source
 * @returns {'abf_layer3' | 'packaging_layer4' | 'true_overlap' | null}
 */
function groupOf(source) {
  if (source.includes('ABF 第3層')) return 'abf_layer3'
  if (source.includes('封測第4層')) return 'packaging_layer4'
  if (source.includes('真重疊')) return 'true_overlap'
  return null
}

/**
 * Layers in the order the policies list them. Every layer the roster can express
 * belongs here, including ones that hold a single stock today: a layer that grows
 * to two members needs a policy, and one that shrinks to one must lose it.
 */
const LAYER_ORDER = /** @type {const} */ (['abf_layer3', 'packaging_layer4', 'true_overlap'])

/**
 * Parse the ACTIVE roster table. Rows below the 「已結算退出」heading are settled
 * exits kept for the return ledger — counting them would reintroduce exactly the
 * drift this gate exists to catch.
 * @param {string} raw
 */
export function deriveRosterGroups(raw) {
  const body = raw.replace(/^---\n[\s\S]*?\n---\n/, '')
  const exitHeadingIndex = body.indexOf('## 已結算退出')
  const activeBody = exitHeadingIndex >= 0 ? body.slice(0, exitHeadingIndex) : body

  /** @type {Record<string, string[]>} */
  const groups = Object.fromEntries(LAYER_ORDER.map((key) => [key, []]))
  for (const line of activeBody.split('\n')) {
    if (!line.startsWith('|')) continue
    const cells = line.split('|').slice(1, -1).map((c) => c.trim())
    if (cells.length < 9) continue
    const [, code, , source] = cells
    if (!/^[0-9]{4,5}$/.test(code)) continue
    const group = groupOf(source)
    if (!group) continue
    if (!groups[group].includes(code)) groups[group].push(code)
  }
  return groups
}

/**
 * @param {string} label
 * @param {ReadonlyArray<{ groupCodes: ReadonlyArray<string>, minSyncedRatio: number, catalystSigma: number }>} policies
 * @param {Record<string, string[]>} roster
 */
function compare(label, policies, roster) {
  const errors = []
  // Only layers with at least two members get a policy. One stock cannot move "in
  // sync" with itself, so a policy there would let its own anomaly downgrade it —
  // and keeping the layer in the expected list would leave no way to fix the
  // configuration, because removing the policy would then read as a missing one.
  const expected = LAYER_ORDER.filter((key) => (roster[key] || []).length >= 2).map((key) => ({
    key,
    codes: roster[key],
  }))
  const singletonLayers = LAYER_ORDER.filter((key) => (roster[key] || []).length === 1)
  if (policies.length !== expected.length) {
    errors.push(
      `${label}: 有 ${policies.length} 組 policy，roster 推導出 ${expected.length} 組需要 policy 的層` +
        `（${expected.map((e) => `${e.key}=${e.codes.join('/')}`).join('、') || '無'}）` +
        (singletonLayers.length
          ? `；只剩一檔、不該有 policy 的層：${singletonLayers.map((k) => `${k}=${roster[k].join('/')}`).join('、')}`
          : '')
    )
    return errors
  }
  for (let i = 0; i < expected.length; i += 1) {
    const want = expected[i].codes
    const got = [...policies[i].groupCodes]
    if (got.join(',') !== want.join(',')) {
      errors.push(
        `${label} 第 ${i + 1} 組（${expected[i].key}）成員與 roster 不符\n` +
          `    roster: ${want.join(', ') || '(空)'}\n` +
          `    policy: ${got.join(', ') || '(空)'}`
      )
    }
    // The ratio encodes "how many of the members must move together". Its meaning
    // changes with the member count even when the number is untouched, so a
    // 3-member group written for 0.75 is a silent tightening, not a no-op.
    const ratio = policies[i].minSyncedRatio
    const impliedMinMovers = Math.ceil(ratio * want.length)
    // "All members must move" is too strict for three or more — it turns a sector
    // rotation into a per-stock finding. For exactly two it is the ONLY safe
    // setting: a pair rotates when both move, and anything looser lets one stock
    // downgrade its own anomaly with no peer to corroborate it. Rejecting 2/2 as
    // well would leave a two-member layer with no legal configuration at all.
    if (want.length > 2 && impliedMinMovers >= want.length) {
      errors.push(
        `${label} 第 ${i + 1} 組（${expected[i].key}）minSyncedRatio=${ratio} 在 ${want.length} 檔下` +
          `等於「全部 ${want.length} 檔同向才算族群輪動」——比 ratio 的原意嚴格，該降級的不會被降級`
      )
    }
    if (want.length === 2 && impliedMinMovers < 2) {
      errors.push(
        `${label} 第 ${i + 1} 組（${expected[i].key}）只有 2 檔，minSyncedRatio=${ratio} 讓 1 檔就成立` +
          `——一檔自己不構成族群輪動，它的異常會被自我降級。兩檔的層別只有「兩檔同向」是安全的`
      )
    }
  }
  return errors
}

/**
 * The two crons must agree on the WHOLE policy, not just who is in the group.
 * Membership parity alone lets the thresholds drift apart: the same 族群 could be
 * downgraded as a catalyst by one cron and reported as a real mutation by the
 * other, and both would still look consistent with the roster.
 *
 * @param {ReadonlyArray<any>} podcast
 * @param {ReadonlyArray<any>} chips
 */
export function comparePolicyTuples(podcast, chips) {
  const errors = []
  if (podcast.length !== chips.length) {
    errors.push(`兩份 policy 組數不同：podcast-cron ${podcast.length} 組 vs chips-correctness-cron ${chips.length} 組`)
    return errors
  }
  for (let i = 0; i < podcast.length; i += 1) {
    const a = podcast[i]
    const b = chips[i]
    for (const field of ['minSyncedRatio', 'catalystSigma']) {
      if (a[field] !== b[field]) {
        errors.push(
          `第 ${i + 1} 組的 ${field} 兩份不一致：podcast-cron ${a[field]} vs chips-correctness-cron ${b[field]}` +
            ` —— 同一個族群會被一邊降級成 catalyst、另一邊報成 real mutation`
        )
      }
    }
    if ([...a.groupCodes].join(',') !== [...b.groupCodes].join(',')) {
      errors.push(
        `第 ${i + 1} 組成員兩份不一致：podcast-cron [${[...a.groupCodes].join(', ')}] vs chips-correctness-cron [${[...b.groupCodes].join(', ')}]`
      )
    }
  }
  return errors
}

/**
 * @param {string} raw tracking-universe.md contents
 * @param {ReadonlyArray<any>} podcast
 * @param {ReadonlyArray<any>} chips
 */
export function collectParityErrors(raw, podcast, chips) {
  const roster = deriveRosterGroups(raw)
  return {
    roster,
    errors: [
      ...compare('podcast-cron PODCAST_GROUP_POLICIES', podcast, roster),
      ...compare('chips-correctness-cron CHIPS_GROUP_POLICIES', chips, roster),
      ...comparePolicyTuples(podcast, chips),
    ],
  }
}

/**
 * `--universe <path>` exists so the failing path can be exercised end to end: the
 * roster this reads is a tracked file, and a gate whose only test is the passing
 * case cannot tell "it reported no problems" from "it never ran".
 *
 * Parsed strictly. A typo, a stray positional or a repeated flag used to fall back
 * to the live roster and exit 0 — a gate that reports success on input it did not
 * understand is worse than one that is missing.
 *
 * @param {string[]} [argv]
 */
export async function main(argv = process.argv.slice(2)) {
  let universePath = UNIVERSE_PATH
  try {
    const { values } = parseArgs({
      args: argv,
      options: { universe: { type: 'string' } },
      strict: true,
      allowPositionals: false,
    })
    // parseArgs keeps the last value for a repeated non-multiple option, so two
    // conflicting intents would silently resolve to one. Say so instead.
    const universeCount = argv.filter((a) => a === '--universe' || a.startsWith('--universe=')).length
    if (universeCount > 1) throw new Error('--universe given more than once')
    // An explicitly passed empty or blank path is a mistake, not "no path given";
    // falling back to the live roster would report a pass for a run that never
    // looked at what the caller asked for.
    if (values.universe !== undefined) {
      if (String(values.universe).trim() === '') throw new Error('--universe needs a path')
      universePath = values.universe
    }
  } catch (error) {
    process.stderr.write(
      `[roster-policy-parity] bad arguments: ${error instanceof Error ? error.message : String(error)}\n` +
        'Usage: node scripts/check-roster-policy-parity.mjs [--universe <path>]\n'
    )
    process.exitCode = 2
    return 2
  }
  const raw = await readFile(universePath, 'utf8')
  // Each cron's own binding, kept separate on purpose: the two values are identical
  // today, so passing one twice would look correct until they diverge.
  const { roster, errors } = collectParityErrors(raw, PODCAST_GROUP_POLICIES, CHIPS_GROUP_POLICIES)

  process.stdout.write(
    `[roster-policy-parity] roster: ABF第3層 ${roster.abf_layer3.join('/')} · 真重疊 ${roster.true_overlap.join('/')}\n`
  )
  if (errors.length) {
    process.stderr.write(`\n❌ ${errors.length} 項不一致：\n`)
    for (const e of errors) process.stderr.write(`   ${e}\n`)
    process.stderr.write(
      '\nFAIL: group policy 是 tracking-universe.md 的複本，roster 改了就要一起改。\n'
    )
    process.exitCode = 1
    return 1
  }
  process.stdout.write('[roster-policy-parity] OK — 兩份 group policy 與 roster 一致\n')
  return 0
}

if (import.meta.url === `file://${process.argv[1]}`) {
  main()
    .then((code) => process.exit(code))
    .catch((error) => {
      process.stderr.write(`${error?.stack || error}\n`)
      process.exit(1)
    })
}
