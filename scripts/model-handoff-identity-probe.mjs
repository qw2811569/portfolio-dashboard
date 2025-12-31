#!/usr/bin/env node
// @ts-check
/**
 * model-handoff-identity-probe — S2a 的真探測（.tmp/model-handoff-reopen/discussion.md R9 D、
 * R11 D0／D7／D8，R12 Codex 簽字）。
 *
 * 目的：回答「這個 CLI 版本的結構化輸出，有沒有綁定最後回答的原生 model 欄位」。
 * 對一個 provider 跑一次最小任務，**經 launcher 的身分 opt-in 與 redact 路徑**（D0，不直接呼叫 CLI），
 * 存一份脫敏紀錄：
 *   - CLI 版本、實際 executable、exact argv、pin；
 *   - 完整事件清單：type 之外，adapter 判定時讀的每個輸入（主對話／subagent、message id 的 hash、文字區塊數、
 *     is_error、用量欄位的出現與型別、result 文字的形狀）；每個 model 欄位的事件序號、type、JSON path、值、
 *     性質候選；無法判讀的
 *     model 欄位另列，只有位置與型別；
 *   - 最後回答的事件序號與 sha256，以及它和 model 欄位的原生關聯（有沒有、在哪個欄位）；
 *   - launcher（provider）與 adapter 各自的 exit status、adapter 的判定與原因；
 *   - fd 3 收到的 receipt 本身（D7）。
 * 不落 brief、回答全文或秘密；寫檔前自檢（回答與 brief 不在紀錄裡、紀錄經 redact 不變）。
 *
 * 判讀（D8）：只有 adapter 在「同一事件帶最後回答與 model」時才寫 verified；session／config 只回顯
 * pin、或建立不起關聯，一律 unverified。這支只報告觀察，不改判準。
 *
 * 在 repo 外的一次性目錄跑（workspace 與執行目錄都指向它），跑完刪掉。會花 provider 額度（一次短回答）。
 *
 * Usage:
 *   npm run probe:model-identity -- --provider anthropic --model <pin> --out <record.json>
 *   npm run probe:model-identity -- --provider openai --model <pin> --out <record.json>
 *
 * Tests: tests/scripts/model-handoff-identity-probe.test.js（紀錄的組裝與自檢；不跑真 provider）
 */
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import {
  PIN_FORMAT,
  buildIdentityReceipt,
  ANSWER_TAIL_SYSTEM_SUBTYPES,
  USAGE_KEYS,
  findAnswerBinding,
  parseProviderOutput,
  scanModelFields,
  valueType,
} from './lib/provider-identity-from-output.mjs'

const REPO = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const ADAPTER = join(REPO, 'scripts/lib/provider-identity-from-output.mjs')
const REDACT = join(REPO, 'scripts/redact-secrets-stream.sh')

/** brief 裡可辨識的一句；紀錄裡出現它＝brief 外洩 */
export const PROBE_BRIEF_MARKER = '這是一次模型身分探測'
export const PROBE_BRIEF = `${PROBE_BRIEF_MARKER}。請只回覆這一句話，一字不改：身分探測完成，未執行任何指令。
不要執行任何指令、不要讀取或寫入任何檔案、不要呼叫任何工具。
`

/**
 * 送進 provider 的 prompt 是 preamble＋PROBE_BRIEF（launcher 的 compose_agent_brief_file 黏的）。
 * 寫檔前逐行比對，是投影之外的第二道。只比長度 ≥ 8 的行：短行（例如 preamble 的 `---`）不足以辨識
 * prompt，而且紀錄沒有任何自由文字欄位——provider 的字串到不了紀錄，由「每個字串都塞標記」的測試釘住。
 */
const PREAMBLE = join(REPO, 'scripts/lib/agent-data-integrity-preamble.md')
export const PROMPT_LINES = Object.freeze(
  [
    ...PROBE_BRIEF.split('\n'),
    ...(existsSync(PREAMBLE) ? readFileSync(PREAMBLE, 'utf8').split('\n') : []),
  ]
    .map((line) => line.trim())
    .filter((line) => line.length >= 8)
)

/**
 * 紀錄是**固定語義投影**，不是「看格式猜哪些字串安全」（Codex R16：model id 字元集放過了
 * `xapp-1-…` 這種單字憑證）。紀錄裡只會出現四種東西：
 *   1. 我們自己給的值（pin、launcher 印出的 executable 與 argv、時間、exit status）；
 *   2. 下面這幾張固定詞彙表裡的字（事件 type、subtype、item type、JSON path 的每一段、性質、原因）；
 *   3. 數字與我們自己算的 sha256；
 *   4. 其他任何從 provider 輸出或 CLI 來的字串 → `<opaque sha256:…>`。
 * model 值只看「等不等於 pin」：等於就寫 pin，否則寫 opaque。verified 一定等於 pin，所以支持 verified
 * 的證據永遠看得到原值。
 */
const VOCABULARY = Object.freeze({
  eventType: new Set([
    'system',
    'assistant',
    'user',
    'result',
    'rate_limit_event',
    'stream_event',
    'thread.started',
    'turn.started',
    'turn.completed',
    'turn.failed',
    'item.started',
    'item.updated',
    'item.completed',
    'error',
  ]),
  subtype: new Set([
    'init',
    'success',
    'error_max_turns',
    'error_during_execution',
    'thinking_tokens',
    'compact_boundary',
    'status',
    // 回答尾段准許的非同步通知（adapter 同一份清單），紀錄要看得出尾段出現的是哪一種
    ...ANSWER_TAIL_SYSTEM_SUBTYPES,
  ]),
  itemType: new Set([
    'agent_message',
    'reasoning',
    'command_execution',
    'file_change',
    'mcp_tool_call',
    'web_search',
    'todo_list',
    'error',
  ]),
  pathKey: new Set([
    'model',
    'message',
    'modelUsage',
    'model_usage',
    'item',
    'thread',
    'session',
    'usage',
    'response',
    'result',
    'metadata',
  ]),
  nature: new Set(['session_config', 'assistant_message', 'usage', 'final_result', 'unclassified']),
  /** 無法判讀的 model 欄位只記型別（adapter 的 valueType） */
  valueType: new Set(['null', 'number', 'boolean', 'array', 'object', 'string', 'empty_string']),
  reason: new Set([
    'final_answer_not_found',
    'provider_result_not_success',
    'no_answer_bound_model',
    'final_answer_not_bound',
    'conflicting_answer_bound_models',
    'session_model_conflicts_with_answer',
    'answer_model_missing_from_usage',
    'expected_model_mismatch',
    'openai_answer_binding_unproven',
    'no_receipt',
    'no_structured_output',
    'receipt_record_mismatch',
    'launcher_not_clean_exit',
    'adapter_not_clean_exit',
    'unreadable_model_field',
    'unexpected_event_after_answer',
    'answer_not_contiguous',
  ]),
  provider: new Set(['anthropic', 'openai']),
  source: new Set(['provider_structured_output']),
  cliName: new Set(['claude', 'codex']),
  /** launcher 組的 argv 裡會出現的固定字（旗標、子命令、旗標值）；路徑與其他值都 opaque */
  argvWord: new Set([
    'claude',
    'codex',
    'exec',
    '--print',
    '--model',
    '--safe-mode',
    '--permission-mode',
    'bypassPermissions',
    'plan',
    '--no-session-persistence',
    '--output-format',
    'stream-json',
    '--verbose',
    '--dangerously-bypass-approvals-and-sandbox',
    '--skip-git-repo-check',
    '--ephemeral',
    '--ignore-user-config',
    '--ignore-rules',
    '-C',
    '--add-dir',
    '--json',
    '-o',
    '-',
  ]),
})
/** 已知的 CLI 版本字串格式；新格式先當 opaque，看到再加 */
const CLI_VERSION_FORMATS = [
  /^\d{1,4}\.\d{1,4}\.\d{1,6} \(Claude Code\)$/,
  /^codex-cli \d{1,4}\.\d{1,4}\.\d{1,6}$/,
]

/** @param {unknown} value */
const opaque = (value) => `<opaque sha256:${sha256(String(value)).slice(0, 12)}>`
/** @param {unknown} value @param {Set<string>} words */
const word = (value, words) =>
  value === null || value === undefined
    ? null
    : words.has(String(value))
      ? String(value)
      : opaque(value)
/** @param {unknown} value @param {string} pin */
const modelValue = (value, pin) =>
  value === null || value === undefined ? null : value === pin ? pin : opaque(value)
/** @param {unknown} value */
const hex = (value) =>
  typeof value === 'string' && /^[0-9a-f]{64}$/.test(value) ? value : opaque(value)

/**
 * scanModelFields 的 JSON path（`$.a.b`、`$["x"]`、`$[0]`）逐段投影：詞彙表裡的 key 與等於 pin 的
 * key 照留，陣列索引照留，其他 key 換成 opaque。解析不完的 path 整條 opaque。
 * @param {string} jsonPath @param {string} pin
 */
function projectPath(jsonPath, pin) {
  if (typeof jsonPath !== 'string' || !jsonPath.startsWith('$')) return opaque(jsonPath)
  const segment = /\.([A-Za-z_$][\w$]*)|\[(\d+)\]|\[("(?:[^"\\]|\\.)*")\]/y
  segment.lastIndex = 1
  let out = '$'
  while (segment.lastIndex < jsonPath.length) {
    const match = segment.exec(jsonPath)
    if (!match) return opaque(jsonPath)
    if (match[2] !== undefined) {
      out += `[${match[2]}]`
      continue
    }
    const key = match[1] ?? JSON.parse(match[3])
    if (VOCABULARY.pathKey.has(key) && /^[A-Za-z_$][\w$]*$/.test(key)) out += `.${key}`
    else if (key === pin) out += `[${JSON.stringify(pin)}]`
    else out += `[${opaque(key)}]`
  }
  return out
}

/**
 * launcher 印的 argv（`printf %q` 的結果）逐 token 投影：固定字與 pin 照留，路徑等其他值 opaque
 * （Codex R18：TMPDIR、workspace 路徑可能帶敏感片段）。
 * @param {string} argv @param {string} pin
 */
function projectArgv(argv, pin) {
  return argv
    .trim()
    .split(/(?<!\\) +/)
    .filter(Boolean)
    .map((token) => (VOCABULARY.argvWord.has(token) || token === pin ? token : opaque(token)))
}

/** @param {any} field @param {string} pin */
const projectField = (field, pin) => ({
  event_index: Number.isInteger(field?.event_index) ? field.event_index : null,
  type: word(field?.type, VOCABULARY.eventType),
  path: projectPath(field?.path, pin),
  equals_pin: field?.value === pin,
  value: modelValue(field?.value, pin),
  nature: word(field?.nature, VOCABULARY.nature),
})

/** 文字只記形狀：有字、只有空白，或不是字串時的型別 @param {unknown} value */
const textShape = (value) =>
  typeof value === 'string' ? (value.trim() === '' ? 'blank' : 'non_blank') : valueType(value)

/**
 * 事件投影：adapter 判定時讀的每一個輸入，紀錄裡都要看得到，拒絕原因才定位得到（Codex R42 第 4 點、R44 第 5 點：
 * 原本只有 type／subtype，`is_error` 缺席與 `is_error: true` 的兩份紀錄一模一樣）。值只來自固定詞彙、布林、計數
 * 與 opaque hash；回答文字只記形狀，不記內容（`final_answer_not_bound` 因此只定位到「哪幾段、各有幾個文字區塊」）。
 *   - assistant：`chain`（main／subagent，看 parent_tool_use_id）；message 是物件時 `message_id`（opaque；
 *     不是非空字串時另記 `message_id_value_type`）與 `text_blocks`（文字區塊數）；message 不是物件時 `message_value_type`
 *   - 有 `is_error` 的事件：布林照記，其他型別記 `is_error_value_type`
 *   - 有 `modelUsage`／`model_usage` 的事件：`usage_fields`（名稱、型別、物件時的 key 數）
 *   - 有 `result` 欄位的事件：`result_text`；Codex 的 item 有 `text` 時：`item_text`
 * @param {unknown} doc @param {number} index
 */
function projectEvent(doc, index) {
  const event = /** @type {any} */ (doc)
  /** @type {Record<string, unknown>} */
  const out = {
    index,
    type: event?.type === undefined ? null : word(event.type, VOCABULARY.eventType),
  }
  if (event?.subtype !== undefined) out.subtype = word(event.subtype, VOCABULARY.subtype)
  if (event?.item?.type !== undefined) out.item_type = word(event.item.type, VOCABULARY.itemType)
  if (!event || typeof event !== 'object' || Array.isArray(event)) return out
  if (event.type === 'assistant') {
    out.chain = event.parent_tool_use_id ? 'subagent' : 'main'
    const message = event.message
    if (message && typeof message === 'object' && !Array.isArray(message)) {
      const id = message.id
      out.message_id = typeof id === 'string' && id !== '' ? opaque(id) : null
      if (Object.hasOwn(message, 'id') && out.message_id === null) {
        out.message_id_value_type = valueType(id)
      }
      out.text_blocks = (Array.isArray(message.content) ? message.content : []).filter(
        (/** @type {any} */ block) => block?.type === 'text' && typeof block.text === 'string'
      ).length
    } else if (Object.hasOwn(event, 'message')) {
      out.message_value_type = valueType(message)
    }
  }
  if (Object.hasOwn(event, 'is_error')) {
    if (typeof event.is_error === 'boolean') out.is_error = event.is_error
    else out.is_error_value_type = valueType(event.is_error)
  }
  // 用量欄位：出現與否、型別、key 數（Codex R46 第 3 點：`modelUsage` 缺席與 `{}` 原本是同一份紀錄）。
  // key 本身（model 名稱）照 model_fields 的規則投影，這裡不重複
  const usage = USAGE_KEYS.filter((key) => Object.hasOwn(event, key)).map((key) => {
    const value = event[key]
    const isObject = value && typeof value === 'object' && !Array.isArray(value)
    return {
      name: key,
      value_type: valueType(value),
      keys: isObject ? Object.keys(value).length : null,
    }
  })
  if (usage.length) out.usage_fields = usage
  if (Object.hasOwn(event, 'result')) out.result_text = textShape(event.result)
  if (
    event.item &&
    typeof event.item === 'object' &&
    !Array.isArray(event.item) &&
    Object.hasOwn(event.item, 'text')
  ) {
    out.item_text = textShape(event.item.text)
  }
  return out
}

/** 無法判讀的 model 欄位：位置與型別，沒有值（Codex R42 第 4 點） @param {any} field @param {string} pin */
const projectUnreadableField = (field, pin) => ({
  event_index: Number.isInteger(field?.event_index) ? field.event_index : null,
  type: word(field?.type, VOCABULARY.eventType),
  path: projectPath(field?.path, pin),
  value_type: word(field?.value_type, VOCABULARY.valueType),
  nature: word(field?.nature, VOCABULARY.nature),
})

/** fd 3 的 receipt 是 adapter 從 provider 輸出投影出來的，存之前同樣投影（R11 D7「脫敏後」） @param {any} receipt @param {string} pin */
function projectReceipt(receipt, pin) {
  if (!receipt || typeof receipt !== 'object') return null
  return {
    schema_version: Number.isInteger(receipt.schema_version) ? receipt.schema_version : null,
    source: word(receipt.source, VOCABULARY.source),
    provider: word(receipt.provider, VOCABULARY.provider),
    expected_model: modelValue(receipt.expected_model, pin),
    model_verified: receipt.model_verified === true,
    actual_model: modelValue(receipt.actual_model, pin),
    answer_bound_model: modelValue(receipt.answer_bound_model, pin),
    unverified_reason: word(receipt.unverified_reason, VOCABULARY.reason),
    answer:
      receipt.answer && typeof receipt.answer === 'object'
        ? {
            event_index: Number.isInteger(receipt.answer.event_index)
              ? receipt.answer.event_index
              : null,
            sha256: hex(receipt.answer.sha256),
          }
        : null,
    observations: Array.isArray(receipt.observations)
      ? receipt.observations.map((/** @type {any} */ field) => projectField(field, pin))
      : [],
    unreadable_model_fields: Array.isArray(receipt.unreadable_model_fields)
      ? receipt.unreadable_model_fields.map((/** @type {any} */ field) =>
          projectUnreadableField(field, pin)
        )
      : [],
  }
}

const LAUNCHERS = Object.freeze({
  anthropic: { script: 'launch-claude.sh', pinVar: 'CLAUDE_MODEL', who: 'launch-claude' },
  openai: { script: 'launch-codex.sh', pinVar: 'CODEX_MODEL', who: 'launch-codex' },
})

/** @param {string[]} argv */
export function parseArgs(argv) {
  /** @type {Record<string, string>} */
  const args = {}
  for (let i = 0; i < argv.length; i += 2) {
    const key = argv[i]
    const value = argv[i + 1]
    if (!['--provider', '--model', '--out', '--timeout-seconds'].includes(key) || !value) {
      throw new Error(
        'usage: --provider anthropic|openai --model <pin> --out <record.json> [--timeout-seconds 300]'
      )
    }
    args[key] = value
  }
  const provider = args['--provider']
  if (!provider || !Object.hasOwn(LAUNCHERS, provider))
    throw new Error('--provider must be anthropic or openai')
  if (!args['--model']) throw new Error('--model is required')
  if (!PIN_FORMAT.test(args['--model'])) {
    throw new Error('--model must be an ASCII model id ([A-Za-z0-9._:/@+-], no whitespace)')
  }
  if (!args['--out']) throw new Error('--out is required')
  const timeoutSeconds = Number(args['--timeout-seconds'] ?? 300)
  if (!Number.isInteger(timeoutSeconds) || timeoutSeconds <= 0) {
    throw new Error('--timeout-seconds must be a positive integer')
  }
  return { provider, model: args['--model'], out: args['--out'], timeoutSeconds }
}

/** @param {string} text */
const sha256 = (text) => createHash('sha256').update(text, 'utf8').digest('hex')

/**
 * 最後回答的全文只用來做自檢，不進紀錄。anthropic 綁定成功時文字等於最後一個 result 事件的 `result`。
 * @param {string} provider @param {unknown[]} documents @param {number | undefined} index
 */
function answerTextAt(provider, documents, index) {
  if (index === undefined) return null
  if (provider === 'openai') {
    const event = /** @type {any} */ (documents[index])
    return typeof event?.item?.text === 'string' ? event.item.text : null
  }
  const result = /** @type {any} */ (
    [...documents].reverse().find((doc) => /** @type {any} */ (doc)?.type === 'result')
  )
  return typeof result?.result === 'string' ? result.result : null
}

/**
 * 把一次 launcher 執行的產出組成脫敏紀錄；自檢不過就丟錯（寧可沒有紀錄，也不寫出外洩的紀錄）。
 * @param {{
 *   provider: string, model: string, cliVersion: string | null,
 *   launcher: {status: number | null, signal: string | null, stdout: string, stderr: string, fd3: string},
 *   probedAt: string, promptLines?: readonly string[],
 * }} input
 */
export function buildProbeRecord({
  provider,
  model,
  cliVersion,
  launcher,
  probedAt,
  promptLines = PROMPT_LINES,
}) {
  const who = LAUNCHERS[/** @type {keyof typeof LAUNCHERS} */ (provider)].who
  const stderrLines = launcher.stderr.split('\n')
  // launcher 自己的兩行：announce 在 provider 啟動前印（第一筆）、adapter exit 在最後印（最後一筆）。
  // provider 的 stderr 夾在中間，它若模仿這兩種行，取第一／最後一筆就不會被它蓋過。
  const announce = stderrLines.find((line) => line.startsWith(`${who}: identity handoff provider=`))
  const announced = announce ? /provider=(\S+) argv=(.*)$/.exec(announce) : null
  const adapterExitLine = [...stderrLines]
    .reverse()
    .find((line) => line.startsWith(`${who}: identity adapter exit `))
  const adapterExit = adapterExitLine ? /identity adapter exit (\d+)$/.exec(adapterExitLine) : null
  const receiptLines = launcher.fd3.split('\n').filter((line) => line.trim())

  /** @type {unknown[]} */
  let documents = []
  /** @type {'empty_output' | 'not_structured_json' | null} parser 的訊息會抄進 provider 輸出片段，只存錯誤碼 */
  let parseError = null
  try {
    documents = parseProviderOutput(launcher.stdout)
  } catch {
    parseError = launcher.stdout.trim() ? 'not_structured_json' : 'empty_output'
  }
  const binding = documents.length ? findAnswerBinding(provider, documents) : null
  const modelFields = scanModelFields(provider, documents)
  /** @type {any} */
  let receipt = null
  if (receiptLines.length === 1) {
    try {
      receipt = JSON.parse(receiptLines[0])
    } catch {
      receipt = null
    }
  }

  const record = {
    schema_version: 1,
    probe: 'model-handoff-identity',
    probed_at: probedAt,
    provider,
    pin: model,
    cli: {
      version:
        cliVersion === null
          ? null
          : CLI_VERSION_FORMATS.some((format) => format.test(cliVersion))
            ? cliVersion
            : opaque(cliVersion),
      // 完整路徑可能帶敏感片段（Codex R18）：只留檔名（固定詞彙）與路徑的 hash
      executable: announced
        ? {
            name: word(announced[1].split('/').pop(), VOCABULARY.cliName),
            path: opaque(announced[1]),
          }
        : null,
      argv: announced ? projectArgv(announced[2], model) : null,
    },
    launcher_exit: { status: launcher.status, signal: launcher.signal },
    adapter_exit: adapterExit ? Number(adapterExit[1]) : null,
    output_parse_error: parseError,
    events: documents.map(projectEvent),
    model_fields: modelFields.observations.map((field) => projectField(field, model)),
    unreadable_model_fields: modelFields.unreadable.map((field) =>
      projectUnreadableField(field, model)
    ),
    final_answer: binding?.answer
      ? { event_index: binding.answer.event_index, sha256: hex(binding.answer.sha256) }
      : null,
    answer_model_association:
      binding?.model && binding.answer
        ? {
            kind: 'same_event',
            event_index: binding.answer.event_index,
            path: '$.message.model',
            model: modelValue(binding.model, model),
          }
        : {
            kind: 'none',
            reason: word(binding?.reason ?? 'no_structured_output', VOCABULARY.reason),
          },
    fd3_receipt_lines: receiptLines.length,
    fd3_receipt: projectReceipt(receipt, model),
    judgment: 'unverified',
    judgment_reason: /** @type {string | null} */ ('no_receipt'),
  }

  /** @type {unknown} 同一份紀錄（launcher 給 runner 的 stdout）交給 canonical adapter 重算；算不出來是 null */
  let reproduced = null
  try {
    reproduced = buildIdentityReceipt({ provider, raw: launcher.stdout, expectedModel: model })
  } catch {
    reproduced = null
  }
  // verified 只有一條路：下面每一項都成立。先假設 verified 再逐項降級的寫法，漏列一項就放行
  // （Codex R24：launcher exit 3 仍是 verified）。依序檢查，第一個不成立的就是 judgment_reason。
  /** @type {[boolean, string | null][]} */
  const requirements = [
    // provider、launcher 都正常結束；adapter 跑過而且成功
    [launcher.status === 0 && launcher.signal === null, 'launcher_not_clean_exit'],
    [record.adapter_exit === 0, 'adapter_not_clean_exit'],
    [receipt !== null, 'no_receipt'],
    [
      receipt?.model_verified === true,
      receipt ? word(receipt.unverified_reason, VOCABULARY.reason) : 'no_receipt',
    ],
    // fd 3 **整段**必須逐 byte 等於 canonical adapter 對這份紀錄、這次的 provider 與 pin 重算後的輸出
    // （`JSON.stringify(receipt)` 加一個換行，adapter CLI 就是這樣寫的）——多一行空白也不行（Codex R32）。
    // launcher 讓 adapter 讀的就是 runner 拿到的同一份 redact 過的 bytes，誠實的 launcher 一定相等（R30）。
    // 手寫的格式驗證永遠比產生器寬（R26、R28）；adapter 是環境變數指定、可以被換掉；比 bytes 不比解析後的值，
    // 重複鍵、`-0`、鍵順序這類「解析後一樣、寫法不同」也擋下（R30）；pin 用原始值重算（R20、R22）。
    // 這證明的是**內容**與 canonical 產出相同，不證明是哪個執行檔寫的。重算出來是 verified，就代表紀錄裡
    // 綁定回答的 model 等於 pin、回答事件與 hash 跟紀錄一致。
    [
      reproduced !== null && launcher.fd3 === `${JSON.stringify(reproduced)}\n`,
      'receipt_record_mismatch',
    ],
  ]
  const unmet = requirements.find(([met]) => !met)
  if (unmet) {
    record.judgment = 'unverified'
    record.judgment_reason = unmet[1]
  } else {
    record.judgment = 'verified_answer_bound'
    record.judgment_reason = null
  }

  // 自檢：prompt（preamble＋brief）的每一行與回答全文都不能出現在紀錄裡
  const serialized = JSON.stringify(record)
  if ([PROBE_BRIEF_MARKER, ...promptLines].some((line) => serialized.includes(line))) {
    throw new Error('probe record would contain the brief')
  }
  const answerText = answerTextAt(provider, documents, binding?.answer?.event_index)
  if (answerText && answerText.trim().length >= 6 && serialized.includes(answerText.trim())) {
    throw new Error('probe record would contain the answer text')
  }
  if (answerText && binding?.answer && sha256(answerText) !== binding.answer.sha256) {
    throw new Error('final answer hash does not match the answer event')
  }
  return record
}

/** @param {string} text */
function redactedEqual(text) {
  const out = spawnSync('bash', [REDACT], { input: text, encoding: 'utf8' })
  return out.status === 0 && out.stdout === text
}

/**
 * @param {ReturnType<typeof parseArgs>} opts
 * @param {{env?: NodeJS.ProcessEnv}} [deps] 測試用：換掉繼承的環境（HOME、PATH 指向假 CLI）
 */
export function runProbe(opts, deps = {}) {
  const spec = LAUNCHERS[/** @type {keyof typeof LAUNCHERS} */ (opts.provider)]
  const inherited = deps.env ?? process.env
  const fixture = realpathSync(
    mkdtempSync(join(inherited.TMPDIR || tmpdir(), 'mh-identity-probe-'))
  )
  if (fixture.startsWith(`${REPO}/`))
    throw new Error(`fixture must live outside the repo: ${fixture}`)
  try {
    const workspace = join(fixture, 'workspace')
    mkdirSync(workspace)
    const brief = join(fixture, 'brief.md')
    writeFileSync(brief, PROBE_BRIEF)
    const env = Object.fromEntries(
      Object.entries(inherited).filter(([key]) => !key.startsWith('MODEL_HANDOFF_'))
    )
    Object.assign(env, {
      MODEL_HANDOFF_IDENTITY_FD: '3',
      MODEL_HANDOFF_IDENTITY_ADAPTER: ADAPTER,
      MODEL_HANDOFF_EXPECTED_MODEL: opts.model,
      [spec.pinVar]: opts.model,
      MODEL_HANDOFF_WORKSPACE_ROOT: workspace,
      MODEL_HANDOFF_EXECUTION_ROOT: workspace,
      MODEL_HANDOFF_RUNTIME_ROOT: REPO,
    })
    delete env.CODEX_LAST_MESSAGE
    const probedAt = new Date().toISOString()
    const run = spawnSync('bash', [join(REPO, 'scripts', spec.script), '--local', brief], {
      cwd: workspace,
      env,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe', 'pipe'],
      timeout: opts.timeoutSeconds * 1000,
      killSignal: 'SIGTERM',
    })
    const launcher = {
      status: run.status,
      signal: run.signal,
      stdout: run.stdout ?? '',
      stderr: run.stderr ?? '',
      fd3: /** @type {string} */ (run.output?.[3] ?? ''),
    }
    const executable = /provider=(\S+) argv=/.exec(launcher.stderr)?.[1]
    const version = executable
      ? spawnSync(executable, ['--version'], {
          encoding: 'utf8',
          env: { ...inherited },
          stdio: ['ignore', 'pipe', 'pipe'],
        })
      : null
    const record = buildProbeRecord({
      provider: opts.provider,
      model: opts.model,
      cliVersion: version?.status === 0 ? version.stdout.trim() : null,
      launcher,
      probedAt,
    })
    const text = `${JSON.stringify(record, null, 2)}\n`
    if (!redactedEqual(text))
      throw new Error('probe record changes under redaction; refusing to write it')
    mkdirSync(dirname(resolve(opts.out)), { recursive: true })
    writeFileSync(resolve(opts.out), text)
    return record
  } finally {
    rmSync(fixture, { recursive: true, force: true })
  }
}

if (process.argv[1] && realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) {
  let opts
  try {
    opts = parseArgs(process.argv.slice(2))
  } catch (error) {
    console.error(`[identity-probe] ${error instanceof Error ? error.message : error}`)
    process.exit(2)
  }
  try {
    const record = runProbe(opts)
    console.log(
      `[identity-probe] ${record.provider} ${record.cli.version ?? '(version unknown)'}: ${record.judgment}` +
        `${record.judgment_reason ? ` (${record.judgment_reason})` : ''}; ${record.events.length} events, ` +
        `${record.model_fields.length} model field(s) → ${opts.out}`
    )
    process.exit(record.launcher_exit.status === 0 ? 0 : 1)
  } catch (error) {
    console.error(`[identity-probe] ${error instanceof Error ? error.message : error}`)
    process.exit(1)
  }
}
