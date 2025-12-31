#!/usr/bin/env node
// @ts-check
/**
 * provider-identity-from-output — 從 provider 的結構化輸出判定「最後回答是哪個 model 產生的」。
 *
 * 設計與簽字：`.tmp/model-handoff-reopen/discussion.md` R9 A–E、R11 D0／D7／D8，R12 Codex 簽 S2a。
 *
 * **只有一種欄位能讓 receipt 寫 `model_verified: true`**：provider 原生、語義有根據、而且綁定最後回答。
 * 目前符合的只有 Anthropic `stream-json` 的最後一則 assistant message：
 *   - 它的 `message` 是 Messages API 的回應物件，`model` 欄位的官方語義是「處理這個請求的 model」；
 *   - 同一則 message 帶著最後回答的文字，且與 `result` 事件的 `result` 逐字相同（同事件關聯）。
 * 其他一律只記觀察、receipt 寫 unverified：
 *   - `modelUsage` 只是每個 model 的用量加總，不說明最後回答是誰寫的（R8 第 3 點）；
 *   - session／config 類事件可能只是回顯設定（R11 D8）；
 *   - Codex `--json` 的任何欄位：0.159.2 的真輸出還沒證實有綁定最後回答的 model 欄位。
 * 候選彼此矛盾 → unverified（fail closed）：同一則 message 有兩個 model、`result.model` 不同、
 * 最後回答的 model 不在 `modelUsage` 裡、session／config 說的 model 跟最後回答不同。
 * 形狀不對也 unverified：從最後回答的第一段到輸出結束，只能有這則回答的片段、真輸出出現過的非同步 system 通知
 * 與那一個 result（R42、R44、R46）。
 *
 * CLI：
 *   node scripts/lib/provider-identity-from-output.mjs --provider anthropic|openai \
 *     --input <structured-output-file> --expected-model <pin>
 * stdout 印一行 receipt JSON（驗到或沒驗到都印），exit 0；參數錯或輸出不是結構化 JSON → exit 2、不印 receipt。
 * receipt 不含回答全文，只含最後回答的 sha256；無法判讀的 model 欄位只記型別。
 *
 * Tests: tests/scripts/provider-identity-from-output.test.js
 */
import { createHash } from 'node:crypto'
import { readFileSync, realpathSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

/** 3：新增 `unreadable_model_fields`，`observations` 只收可判讀的欄位（Codex R42） */
export const RECEIPT_SCHEMA_VERSION = 3
export const PROVIDERS = Object.freeze(['anthropic', 'openai'])
/**
 * pin 的允許格式（adapter、probe、launcher 三處同一條）：ASCII 的 model id 字元。用允許清單而不是
 * 「拒絕空白」：bash 的 `[[:space:]]` 與 JS 的 `\s` 對 Unicode 空白（例如 U+FEFF）判斷不同，
 * launcher 放行、adapter 才拒絕，provider 已經跑了（Codex R22）。
 */
export const PIN_FORMAT = /^[A-Za-z0-9][A-Za-z0-9._:/@+-]{0,127}$/

/**
 * JSONL（每行一個事件）或單一 JSON 文件（`--output-format json`）。
 * @param {string} raw
 * @returns {unknown[]}
 */
export function parseProviderOutput(raw) {
  const text = String(raw).trim()
  if (!text) throw new Error('provider output is empty')
  const lines = text.split(/\r?\n/).filter((line) => line.trim())
  try {
    return lines.map((line) => JSON.parse(line))
  } catch {
    // 不是逐行 JSON：可能是單一（排版過的）JSON 文件
  }
  try {
    const parsed = JSON.parse(text)
    return Array.isArray(parsed) ? parsed : [parsed]
  } catch (error) {
    throw new Error(
      `provider output is not valid structured JSON: ${error instanceof Error ? error.message : error}`
    )
  }
}

/** @param {string} key */
const pathKey = (key) => (/^[A-Za-z_$][\w$]*$/.test(key) ? `.${key}` : `[${JSON.stringify(key)}]`)

/**
 * 性質候選只是標籤（R9 D：設定／usage／assistant message／final result），不參與判定。
 * @param {string} provider @param {any} event @param {string} path
 */
function natureOf(provider, event, path) {
  const type = typeof event?.type === 'string' ? event.type : ''
  if (provider === 'anthropic') {
    if (type === 'system') return 'session_config'
    if (type === 'assistant' && path === '$.message.model') return 'assistant_message'
    if (type === 'result' && /^\$\.(modelUsage|model_usage)\b/.test(path)) return 'usage'
    if (type === 'result' && path === '$.model') return 'final_result'
    return 'unclassified'
  }
  if (type.startsWith('session.') || type.startsWith('thread.') || type === 'turn.started') {
    return 'session_config'
  }
  if (type === 'turn.completed') return 'usage'
  if (type.startsWith('item.') && event?.item?.type === 'agent_message') return 'assistant_message'
  return 'unclassified'
}

export const USAGE_KEYS = Object.freeze(['modelUsage', 'model_usage'])

/**
 * 回答尾段（最後回答的第一段到輸出結束）准許的 system subtype：只收真輸出在這一段出現過的非同步通知
 * （2026-10-01 掃本機 21 份 Claude Code 2.1.259 派工紀錄：result 前的 `notification`，result 後的
 * `background_tasks_changed`／`task_updated`／`task_notification`）。新版本若多了別的 subtype，先 unverified，
 * 有真輸出證據再加（Codex R46）。
 */
export const ANSWER_TAIL_SYSTEM_SUBTYPES = Object.freeze([
  'notification',
  'background_tasks_changed',
  'task_updated',
  'task_notification',
])

/** @param {unknown} value */
const isPlainObject = (value) =>
  Boolean(value) && typeof value === 'object' && !Array.isArray(value)

/**
 * 不可判讀的欄位只記型別、不記值（值可能是任何自由字串）。probe 投影其他判定輸入時用同一套詞彙。
 * @param {unknown} value
 */
export const valueType = (value) =>
  value === null
    ? 'null'
    : Array.isArray(value)
      ? 'array'
      : value === ''
        ? 'empty_string'
        : typeof value

/**
 * @typedef {{event_index: number, type: string | null, path: string, value: string, nature: string}} ModelField
 * @typedef {{event_index: number, type: string | null, path: string, value_type: string, nature: string}} UnreadableModelField
 */

/**
 * 全輸出裡的 model 類欄位，**一次掃描**分成兩份：
 *   - `observations`：可判讀的——任何深度的 `model` 非空字串，以及 `modelUsage`／`model_usage` 物件的每個 key；
 *   - `unreadable`：出現了卻無法判讀的——`model` 不是非空字串、`modelUsage`／`model_usage` 不是物件
 *     （Codex R40：型別不對不能當成沒提供）。只記型別：`null`、`number`、`boolean`、`array`、`object`、
 *     `string`、`empty_string`。
 * 判定（findAnswerBinding）與紀錄讀的是同一份：原本判定另有一支自己的走訪，拒絕了紀錄裡沒有的欄位，
 * 拒絕原因就無從定位（Codex R42 第 4 點）。
 * 找不到任何一個時兩份都是空陣列——呼叫端要連同事件 type 清單一起保存（R9 D），不能只存「0 個」。
 * @param {string} provider @param {unknown[]} documents
 * @returns {{observations: ModelField[], unreadable: UnreadableModelField[]}}
 */
export function scanModelFields(provider, documents) {
  /** @type {ModelField[]} */
  const observations = []
  /** @type {UnreadableModelField[]} */
  const unreadable = []
  documents.forEach((event, eventIndex) => {
    const type =
      typeof (/** @type {any} */ (event)?.type) === 'string'
        ? /** @type {any} */ (event).type
        : null
    /** @param {string} path @param {string} value */
    const observe = (path, value) =>
      observations.push({
        event_index: eventIndex,
        type,
        path,
        value,
        nature: natureOf(provider, event, path),
      })
    /** @param {string} path @param {unknown} value */
    const unreadableAt = (path, value) =>
      unreadable.push({
        event_index: eventIndex,
        type,
        path,
        value_type: valueType(value),
        nature: natureOf(provider, event, path),
      })
    /** @param {unknown} node @param {string} path */
    const walk = (node, path) => {
      if (Array.isArray(node)) {
        node.forEach((child, i) => walk(child, `${path}[${i}]`))
        return
      }
      if (!node || typeof node !== 'object') return
      for (const [key, value] of Object.entries(node)) {
        const childPath = `${path}${pathKey(key)}`
        if (key === 'model') {
          if (typeof value === 'string' && value !== '') observe(childPath, value)
          else unreadableAt(childPath, value)
        } else if (USAGE_KEYS.includes(key)) {
          if (isPlainObject(value)) {
            for (const usageKey of Object.keys(/** @type {object} */ (value))) {
              observe(`${childPath}${pathKey(usageKey)}`, usageKey)
            }
          } else unreadableAt(childPath, value)
        }
        walk(value, childPath)
      }
    }
    walk(event, '$')
  })
  return { observations, unreadable }
}

/** @param {string} text */
const sha256 = (text) => createHash('sha256').update(text, 'utf8').digest('hex')

/** @param {any} message @returns {string} */
const messageText = (message) =>
  (Array.isArray(message?.content) ? message.content : [])
    .filter((/** @type {any} */ block) => block?.type === 'text' && typeof block.text === 'string')
    .map((/** @type {any} */ block) => block.text)
    .join('')

/**
 * 找最後回答，以及（若有）綁定它的 model。
 * @param {string} provider @param {unknown[]} documents
 * @returns {{answer: {event_index: number, sha256: string} | null, model: string | null, reason: string | null}}
 */
export function findAnswerBinding(provider, documents) {
  const events = documents.map((event, index) => ({ event: /** @type {any} */ (event), index }))
  if (provider === 'openai') {
    const answers = events.filter(
      ({ event }) =>
        event?.type === 'item.completed' &&
        event.item?.type === 'agent_message' &&
        typeof event.item.text === 'string' &&
        event.item.text.trim() !== ''
    )
    const last = answers.at(-1)
    return {
      answer: last ? { event_index: last.index, sha256: sha256(last.event.item.text) } : null,
      model: null,
      // 0.159.2 的真輸出還沒證實有綁定最後回答的 model 欄位（R4 (b)、R11 D8）
      reason: last ? 'openai_answer_binding_unproven' : 'final_answer_not_found',
    }
  }

  const results = events.filter(({ event }) => event?.type === 'result')
  const final = results.at(-1)
  if (!final) return { answer: null, model: null, reason: 'final_answer_not_found' }
  // 成功狀態要明確寫出來（真輸出的形狀：`subtype: 'success'`、`is_error: false`）。欄位缺了或型別不對都不算成功——
  // 「有 subtype 才檢查」會讓缺欄位的 result 直接跳過檢查（Codex R38）
  if (final.event.subtype !== 'success' || final.event.is_error !== false) {
    return { answer: null, model: null, reason: 'provider_result_not_success' }
  }
  if (typeof final.event.result !== 'string') {
    return { answer: null, model: null, reason: 'final_answer_not_found' }
  }
  const answerText = final.event.result
  // 沒有文字的回答不是回答：只有 tool_use 的 assistant 與空的 result 會「空字串等於空字串」（Codex R36）
  if (answerText.trim() === '')
    return { answer: null, model: null, reason: 'final_answer_not_found' }

  // 最後一則主對話的 assistant message（同一個 message.id 的連續事件算同一則；
  // `parent_tool_use_id` 有值的是 subagent 的訊息，不是交付的回答）
  const assistants = events.filter(
    ({ event, index }) =>
      index < final.index &&
      event?.type === 'assistant' &&
      !event.parent_tool_use_id &&
      event.message &&
      typeof event.message === 'object'
  )
  if (!assistants.length) {
    return { answer: null, model: null, reason: 'no_answer_bound_model' }
  }
  // 最後回答＝最後那則主對話 assistant 的 message.id 的**全部**片段。舊寫法先篩出 assistant 再往回收同 id 的，
  // 夾在片段之間的 user 被篩掉、看不見（Codex R44 第 4 點）。id 不是非空字串就不分組、只有那一則——
  // 否則兩則 `id: null` 的訊息會被當成同一則接起來
  const last = /** @type {{event: any, index: number}} */ (assistants.at(-1))
  const rawId = last.event.message.id
  const lastId = typeof rawId === 'string' && rawId !== '' ? rawId : null
  const group =
    lastId === null ? [last] : assistants.filter(({ event }) => event.message.id === lastId)
  const groupIndexes = new Set(group.map(({ index }) => index))
  const answerIndex = last.index
  // 形狀用正向寫（Codex R42 第 3 點、R44 第 4 點、R46 第 2 點）：從回答的第一段到輸出結束，只能有這則回答自己的
  // 片段、ANSWER_TAIL_SYSTEM_SUBTYPES 裡的 system 事件、以及那一個終局 result。清單只收真輸出在這一段出現過的
  // 非同步通知；`init`（新 session 的開頭）、其他或沒有 subtype 的 system 都不准——原本放行整個 system type，
  // 兩段之間夾 `system:init` 照樣 verified（R46）。
  // 第一個不合形狀的事件夾在片段之間 → answer_not_contiguous；在回答之後 → 綁定文字之後判 unexpected_event_after_answer
  const foreign = events.find(
    ({ event, index }) =>
      index >= group[0].index &&
      !groupIndexes.has(index) &&
      index !== final.index &&
      !(event?.type === 'system' && ANSWER_TAIL_SYSTEM_SUBTYPES.includes(event.subtype))
  )
  if (foreign && foreign.index < answerIndex) {
    return { answer: null, model: null, reason: 'answer_not_contiguous' }
  }
  const groupText = group.map(({ event }) => messageText(event.message)).join('')
  if (groupText !== answerText) {
    return { answer: null, model: null, reason: 'final_answer_not_bound' }
  }
  if (foreign) return { answer: null, model: null, reason: 'unexpected_event_after_answer' }
  const answer = { event_index: answerIndex, sha256: sha256(answerText) }
  const { observations, unreadable } = scanModelFields(provider, documents)
  // 判定會用到的事件——system（session／config）、最後回答那一則 assistant、最後的 result——裡的 model 類欄位，
  // 出現了就必須可判讀（Codex R40）。assistant 只看 `message.model`：工具呼叫的參數也可能有 model 欄位，那不是
  // 身分宣告。讀的是紀錄同一份 `unreadable`，所以每個拒絕都定位得到（R42 第 4 點）
  if (
    unreadable.some(
      (field) =>
        field.type === 'system' ||
        field.event_index === final.index ||
        (groupIndexes.has(field.event_index) && field.path === '$.message.model')
    )
  ) {
    return { answer, model: null, reason: 'unreadable_model_field' }
  }
  const models = new Set(
    group
      .map(({ event }) => event.message.model)
      .filter((model) => typeof model === 'string' && model)
  )
  if (models.size === 0) return { answer, model: null, reason: 'no_answer_bound_model' }
  if (models.size > 1) return { answer, model: null, reason: 'conflicting_answer_bound_models' }
  const model = /** @type {string} */ ([...models][0])

  // 別的原生欄位若說了不同的話 → 矛盾，fail closed。`result.model` 與 session／config 的 model 是**矛盾檢查**：
  // 有提供就必須一致，沒提供不構成矛盾（真輸出的 result 沒有 model）。用量（modelUsage）則是綁定的**必要**欄位，見下
  if (typeof final.event.model === 'string' && final.event.model !== model) {
    return { answer, model: null, reason: 'conflicting_answer_bound_models' }
  }
  // session／config 說的 model 跟最後回答不同（例如設定 B、回答卻是 A）也是矛盾（Codex R14）
  const sessionModels = observations.filter((field) => field.nature === 'session_config')
  if (sessionModels.some((field) => field.value !== model)) {
    return { answer, model: null, reason: 'session_model_conflicts_with_answer' }
  }
  // 用量必須出現、而且出現的每一個用量欄位都列了回答的 model（真輸出有 `modelUsage`）。缺了、沒列這個 model
  // 都 unverified——舊寫法是「有 modelUsage 才檢查」（Codex R38），以及兩個名稱擇一、另一個被略過（R40）
  const usages = USAGE_KEYS.filter((key) => Object.hasOwn(final.event, key)).map(
    (key) => final.event[key]
  )
  if (!usages.length || usages.some((usage) => !Object.hasOwn(usage, model))) {
    return { answer, model: null, reason: 'answer_model_missing_from_usage' }
  }
  return { answer, model, reason: null }
}

/**
 * @param {{provider: string, raw: string, expectedModel: string}} input
 */
export function buildIdentityReceipt({ provider, raw, expectedModel }) {
  if (!PROVIDERS.includes(provider)) throw new Error(`unsupported provider: ${provider}`)
  // pin 原樣比對，不修剪：修剪過的值跟紀錄裡的 pin 會對不上（Codex R20）。帶空白的 pin 直接拒絕。
  if (typeof expectedModel !== 'string' || !expectedModel)
    throw new Error('--expected-model is required')
  if (!PIN_FORMAT.test(expectedModel)) {
    throw new Error(
      '--expected-model must be an ASCII model id ([A-Za-z0-9._:/@+-], no whitespace)'
    )
  }
  const expected = expectedModel
  const documents = parseProviderOutput(raw)
  const binding = findAnswerBinding(provider, documents)
  let reason = binding.reason
  if (!reason && binding.model !== expected) reason = 'expected_model_mismatch'
  const verified = reason === null
  const { observations, unreadable } = scanModelFields(provider, documents)
  return {
    schema_version: RECEIPT_SCHEMA_VERSION,
    source: 'provider_structured_output',
    provider,
    expected_model: expected,
    model_verified: verified,
    actual_model: verified ? binding.model : null,
    answer_bound_model: binding.model,
    unverified_reason: reason,
    answer: binding.answer,
    observations,
    unreadable_model_fields: unreadable,
  }
}

/** @param {string[]} argv */
export function parseArgs(argv) {
  /** @type {Record<string, string>} */
  const args = {}
  for (let i = 0; i < argv.length; i += 2) {
    const key = argv[i]
    const value = argv[i + 1]
    if (!['--provider', '--input', '--expected-model'].includes(key) || value === undefined) {
      throw new Error('usage: --provider anthropic|openai --input <file> --expected-model <model>')
    }
    args[key] = value
  }
  if (!args['--input']) throw new Error('--input is required')
  return {
    provider: args['--provider'],
    input: args['--input'],
    expectedModel: args['--expected-model'],
  }
}

if (process.argv[1] && realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    const { provider, input, expectedModel } = parseArgs(process.argv.slice(2))
    const receipt = buildIdentityReceipt({
      provider,
      raw: readFileSync(input, 'utf8'),
      expectedModel,
    })
    process.stdout.write(`${JSON.stringify(receipt)}\n`)
  } catch (error) {
    console.error(`provider-identity: ${error instanceof Error ? error.message : error}`)
    process.exit(2)
  }
}
