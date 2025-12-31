import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import {
  buildIdentityReceipt,
  findAnswerBinding,
  parseProviderOutput,
  scanModelFields,
} from '../../scripts/lib/provider-identity-from-output.mjs'

// S2a（.tmp/model-handoff-reopen/discussion.md R9 A／B、R12 簽字）：只有綁定最後回答的原生 model 欄位
// 能讓 receipt 寫 model_verified=true；modelUsage、session／config、矛盾的候選一律 unverified。

const ADAPTER = 'scripts/lib/provider-identity-from-output.mjs'
const sha256 = (text) => createHash('sha256').update(text, 'utf8').digest('hex')
const jsonl = (...events) => `${events.map((event) => JSON.stringify(event)).join('\n')}\n`
const system = (model) => ({ type: 'system', subtype: 'init', model })
const assistant = (model, text, { id = 'msg_final', parent = null } = {}) => ({
  type: 'assistant',
  message: { id, type: 'message', role: 'assistant', model, content: [{ type: 'text', text }] },
  parent_tool_use_id: parent,
})
const result = (text, extra = {}) => ({
  type: 'result',
  subtype: 'success',
  is_error: false,
  result: text,
  ...extra,
})
const anthropic = (raw, expectedModel = 'model-a') =>
  buildIdentityReceipt({ provider: 'anthropic', raw, expectedModel })
const openai = (raw, expectedModel = 'model-a') =>
  buildIdentityReceipt({ provider: 'openai', raw, expectedModel })

describe('唯一能驗到的形狀：最後一則 assistant message 的 model，且文字就是 result', () => {
  it('model 等於 pin → verified；sidecar 出現在 modelUsage 不影響', () => {
    const receipt = anthropic(
      jsonl(
        system('model-a'),
        assistant('model-a', 'OK'),
        result('OK', { modelUsage: { 'model-a': {}, 'model-side': {} } })
      )
    )
    expect(receipt).toMatchObject({
      schema_version: 3,
      provider: 'anthropic',
      expected_model: 'model-a',
      model_verified: true,
      actual_model: 'model-a',
      unverified_reason: null,
      answer: { event_index: 1, sha256: sha256('OK') },
    })
  })

  it('同一個 message.id 拆成多個事件：文字接起來比對', () => {
    const receipt = anthropic(
      jsonl(
        assistant('model-a', 'O'),
        assistant('model-a', 'K'),
        result('OK', { modelUsage: { 'model-a': {} } })
      )
    )
    expect(receipt.model_verified).toBe(true)
    expect(receipt.answer).toEqual({ event_index: 1, sha256: sha256('OK') })
  })

  it('前面的訊息由別的 model 寫、最後回答由 pin 寫 → verified（身分看最後回答）', () => {
    const receipt = anthropic(
      jsonl(
        assistant('model-b', '先查一下', { id: 'msg_1' }),
        assistant('model-a', 'OK', { id: 'msg_2' }),
        result('OK', { modelUsage: { 'model-a': {}, 'model-b': {} } })
      )
    )
    expect(receipt.model_verified).toBe(true)
  })

  it('最後回答由別的 model 寫 → unverified，並說出綁到的是誰', () => {
    const receipt = anthropic(
      jsonl(assistant('model-b', 'OK'), result('OK', { modelUsage: { 'model-b': {} } }))
    )
    expect(receipt).toMatchObject({
      model_verified: false,
      actual_model: null,
      answer_bound_model: 'model-b',
      unverified_reason: 'expected_model_mismatch',
    })
  })
})

describe('R8 第 3 點的四個反例：一律 unverified', () => {
  it('① 單一 modelUsage=A、沒有綁定回答的欄位', () => {
    const receipt = anthropic(jsonl(result('OK', { modelUsage: { 'model-a': {} } })))
    expect(receipt).toMatchObject({
      model_verified: false,
      unverified_reason: 'no_answer_bound_model',
    })
  })

  it('①b `--output-format json` 的單一文件（只有 modelUsage）也一樣', () => {
    const raw = JSON.stringify(result('OK', { modelUsage: { 'model-a': {} } }), null, 2)
    expect(anthropic(raw).model_verified).toBe(false)
  })

  it('② modelUsage={A,B}、沒有綁定回答的欄位', () => {
    const receipt = anthropic(jsonl(result('OK', { modelUsage: { 'model-a': {}, 'model-b': {} } })))
    expect(receipt.model_verified).toBe(false)
  })

  it('③ modelUsage={A,B}、result.model=B、expected A', () => {
    const receipt = anthropic(
      jsonl(result('OK', { model: 'model-b', modelUsage: { 'model-a': {}, 'model-b': {} } }))
    )
    expect(receipt.model_verified).toBe(false)
  })

  it('③b 最後回答綁到 A，但 result.model 說 B → 矛盾', () => {
    const receipt = anthropic(jsonl(assistant('model-a', 'OK'), result('OK', { model: 'model-b' })))
    expect(receipt).toMatchObject({
      model_verified: false,
      unverified_reason: 'conflicting_answer_bound_models',
    })
  })

  it('④ Codex session.started.model=A、turn.started.model=B、expected A', () => {
    const receipt = openai(
      jsonl(
        { type: 'session.started', model: 'model-a' },
        { type: 'turn.started', model: 'model-b' },
        { type: 'item.completed', item: { id: 'i1', type: 'agent_message', text: 'OK' } }
      )
    )
    expect(receipt).toMatchObject({
      model_verified: false,
      actual_model: null,
      unverified_reason: 'openai_answer_binding_unproven',
      answer: { event_index: 2, sha256: sha256('OK') },
    })
  })

  it('Codex 只有 session 回顯 pin → 仍是 unverified（值相等不升格，R11 D8）', () => {
    const receipt = openai(
      jsonl(
        { type: 'session.configured', model: 'model-a' },
        { type: 'item.completed', item: { id: 'i1', type: 'agent_message', text: 'OK' } }
      )
    )
    expect(receipt.model_verified).toBe(false)
  })

  it('舊的正例（WIP：sidecar 99、主模型 1，只有 modelUsage）改判 unverified', () => {
    const receipt = anthropic(
      jsonl(
        result('OK', {
          modelUsage: {
            'model-side': { outputTokens: 99 },
            'model-a': { outputTokens: 1 },
          },
        })
      )
    )
    expect(receipt.model_verified).toBe(false)
  })
})

describe('其他 fail-closed 形狀', () => {
  it('同一則 message 的事件帶了兩個不同的 model', () => {
    const receipt = anthropic(
      jsonl(assistant('model-a', 'O'), assistant('model-b', 'K'), result('OK'))
    )
    expect(receipt.unverified_reason).toBe('conflicting_answer_bound_models')
  })

  it('session 設定說 B、最後回答由 A 寫、pin 是 A → 矛盾（Codex R14 反例）', () => {
    const receipt = anthropic(
      jsonl(
        system('model-b'),
        assistant('model-a', 'OK'),
        result('OK', { modelUsage: { 'model-a': {} } })
      )
    )
    expect(receipt).toMatchObject({
      model_verified: false,
      actual_model: null,
      unverified_reason: 'session_model_conflicts_with_answer',
    })
  })

  it('最後回答的 model 不在 modelUsage 裡', () => {
    const receipt = anthropic(
      jsonl(assistant('model-a', 'OK'), result('OK', { modelUsage: { 'model-b': {} } }))
    )
    expect(receipt.unverified_reason).toBe('answer_model_missing_from_usage')
  })

  it('最後一則 assistant 的文字不是 result', () => {
    const receipt = anthropic(jsonl(assistant('model-a', 'OK'), result('不一樣')))
    expect(receipt.unverified_reason).toBe('final_answer_not_bound')
  })

  it('subagent 的訊息（parent_tool_use_id 有值）不能拿來綁最後回答', () => {
    const receipt = anthropic(
      jsonl(
        assistant('model-a', '交給 subagent', { id: 'msg_main' }),
        assistant('model-a', 'OK', { id: 'msg_sub', parent: 'toolu_1' }),
        result('OK')
      )
    )
    expect(receipt.unverified_reason).toBe('final_answer_not_bound')
  })

  it('result 之後才出現的 assistant 不算', () => {
    const receipt = anthropic(jsonl(result('OK'), assistant('model-a', 'OK')))
    expect(receipt.model_verified).toBe(false)
  })

  it('最後回答的事件沒有 model', () => {
    const event = assistant('model-a', 'OK')
    delete event.message.model
    expect(anthropic(jsonl(event, result('OK'))).unverified_reason).toBe('no_answer_bound_model')
  })

  it.each([
    ['is_error', { is_error: true }],
    ['subtype 不是 success', { subtype: 'error_max_turns' }],
  ])('provider 回報失敗（%s）', (_, extra) => {
    const receipt = anthropic(jsonl(assistant('model-a', 'OK'), result('OK', extra)))
    expect(receipt.unverified_reason).toBe('provider_result_not_success')
  })

  it('沒有 result 事件', () => {
    expect(anthropic(jsonl(assistant('model-a', 'OK'))).unverified_reason).toBe(
      'final_answer_not_found'
    )
  })
})

describe('receipt 與觀察紀錄', () => {
  it('receipt 不含回答全文，只含 sha256', () => {
    const answer = '這是一段不該出現在 receipt 裡的回答全文'
    const receipt = anthropic(jsonl(assistant('model-a', answer), result(answer)))
    expect(JSON.stringify(receipt)).not.toContain(answer)
    expect(receipt.answer.sha256).toBe(sha256(answer))
  })

  it('每個帶 model 的路徑都記下事件序號、type、JSON path、值與性質候選', () => {
    const documents = parseProviderOutput(
      jsonl(
        system('model-a'),
        assistant('model-a', 'OK'),
        result('OK', { modelUsage: { 'model-a': {}, 'claude/x': {} } })
      )
    )
    expect(scanModelFields('anthropic', documents).observations).toEqual([
      {
        event_index: 0,
        type: 'system',
        path: '$.model',
        value: 'model-a',
        nature: 'session_config',
      },
      {
        event_index: 1,
        type: 'assistant',
        path: '$.message.model',
        value: 'model-a',
        nature: 'assistant_message',
      },
      {
        event_index: 2,
        type: 'result',
        path: '$.modelUsage["model-a"]',
        value: 'model-a',
        nature: 'usage',
      },
      {
        event_index: 2,
        type: 'result',
        path: '$.modelUsage["claude/x"]',
        value: 'claude/x',
        nature: 'usage',
      },
    ])
  })

  it('Codex 事件的性質候選：session／thread／turn.started 是設定，agent_message 是回答', () => {
    const documents = parseProviderOutput(
      jsonl(
        { type: 'thread.started', thread: { model: 'model-a' } },
        { type: 'item.completed', item: { type: 'agent_message', model: 'model-a', text: 'OK' } },
        { type: 'turn.completed', usage: { model: 'model-a' } }
      )
    )
    expect(scanModelFields('openai', documents).observations.map((field) => field.nature)).toEqual([
      'session_config',
      'assistant_message',
      'usage',
    ])
    // 即使 agent_message 帶了 model，語義未經真輸出證實前也不綁（R11 D8）
    expect(findAnswerBinding('openai', documents).model).toBeNull()
  })

  it('完全沒有 model 欄位 → 觀察是空陣列（呼叫端另外保存事件 type 清單）', () => {
    const receipt = openai(jsonl({ type: 'thread.started' }, { type: 'turn.completed' }))
    expect(receipt.observations).toEqual([])
    expect(receipt.unverified_reason).toBe('final_answer_not_found')
  })

  it.each([
    ['空輸出', '  \n', /empty/],
    ['不是 JSON', 'not json\n', /not valid structured JSON/],
  ])('%s → 丟錯，不產生 receipt', (_, raw, message) => {
    expect(() => anthropic(raw)).toThrow(message)
  })

  it('沒有 expected model → 丟錯（沒有 pin 就沒有東西可驗）', () => {
    expect(() =>
      buildIdentityReceipt({ provider: 'anthropic', raw: jsonl(result('OK')), expectedModel: '' })
    ).toThrow(/--expected-model is required/)
  })

  it.each([' model-a ', 'model-a\n', 'model a', 'model-a\uFEFF', 'model-a\u00A0', 'mödel-a'])(
    'expected model 帶空白（%j）→ 丟錯，不修剪後照比（Codex R20）',
    (expectedModel) => {
      expect(() =>
        buildIdentityReceipt({
          provider: 'anthropic',
          raw: jsonl(assistant('model-a', 'OK'), result('OK')),
          expectedModel,
        })
      ).toThrow(/must be an ASCII model id/)
    }
  )

  it('Qwen 不再是支援的 provider（2026-08-22 停用；R2／R4）', () => {
    expect(() =>
      buildIdentityReceipt({ provider: 'qwen', raw: jsonl(result('OK')), expectedModel: 'q' })
    ).toThrow(/unsupported provider/)
  })
})

// Codex R36：沒有文字的回答，「空字串等於空字串」不能算綁定
describe('最後回答沒有文字 → unverified（final_answer_not_found）', () => {
  it('assistant 只有 tool_use、result 是空字串', () => {
    const raw = jsonl(
      system('model-a'),
      {
        type: 'assistant',
        message: {
          id: 'msg_final',
          type: 'message',
          role: 'assistant',
          model: 'model-a',
          content: [{ type: 'tool_use', id: 'tu_1', name: 'Read', input: {} }],
        },
        parent_tool_use_id: null,
      },
      result('')
    )
    expect(anthropic(raw)).toMatchObject({
      model_verified: false,
      unverified_reason: 'final_answer_not_found',
    })
  })

  it('回答與 result 都只有空白', () => {
    const raw = jsonl(system('model-a'), assistant('model-a', '  \n'), result('  \n'))
    expect(anthropic(raw)).toMatchObject({
      model_verified: false,
      unverified_reason: 'final_answer_not_found',
    })
  })

  it('Codex 的最後一則 agent_message 只有空白 → 不當成回答', () => {
    const raw = jsonl(
      { type: 'item.completed', item: { id: 'i1', type: 'agent_message', text: ' ' } },
      { type: 'turn.completed' }
    )
    expect(openai(raw)).toMatchObject({
      model_verified: false,
      unverified_reason: 'final_answer_not_found',
    })
  })
})

// Codex R38：成功狀態與用量要明確寫出來——「有欄位才檢查」會讓缺欄位的 result 直接跳過檢查
describe('result 的成功狀態與用量是必要欄位，缺了或型別不對 → unverified', () => {
  const answered = (resultEvent) =>
    anthropic(jsonl(system('model-a'), assistant('model-a', 'Answer'), resultEvent))
  const usage = { modelUsage: { 'model-a': {} } }

  it.each([
    ['沒有 subtype 也沒有 is_error', { type: 'result', result: 'Answer', ...usage }],
    [
      'is_error 是字串 "true"',
      { type: 'result', subtype: 'success', is_error: 'true', result: 'Answer', ...usage },
    ],
    [
      '只有 subtype，沒有 is_error',
      { type: 'result', subtype: 'success', result: 'Answer', ...usage },
    ],
    [
      '只有 is_error:false，沒有 subtype',
      { type: 'result', is_error: false, result: 'Answer', ...usage },
    ],
  ])('%s → provider_result_not_success', (_, resultEvent) => {
    expect(answered(resultEvent)).toMatchObject({
      model_verified: false,
      unverified_reason: 'provider_result_not_success',
    })
  })

  it.each([
    ['沒有 modelUsage', {}],
    ['modelUsage 是空物件', { modelUsage: {} }],
  ])('%s → answer_model_missing_from_usage', (_, extra) => {
    expect(answered(result('Answer', extra))).toMatchObject({
      model_verified: false,
      unverified_reason: 'answer_model_missing_from_usage',
    })
  })

  // Codex R40：判定會用到的事件裡，model 類欄位出現了就必須可判讀——型別不對不是「沒提供」。
  // R42 第 4 點：被拒絕的那個欄位必須在 receipt 的 unreadable_model_fields 裡（位置＋型別），否則拒絕原因無從定位
  it.each([
    [
      'result.model 是數字',
      (u) => [assistant('model-a', 'Answer'), result('Answer', { ...u, model: 123 })],
      [1, 'result', '$.model', 'number', 'final_result'],
    ],
    [
      'result.model 是 null',
      (u) => [assistant('model-a', 'Answer'), result('Answer', { ...u, model: null })],
      [1, 'result', '$.model', 'null', 'final_result'],
    ],
    [
      'result 的 modelUsage 是陣列',
      () => [assistant('model-a', 'Answer'), result('Answer', { modelUsage: ['model-a'] })],
      [1, 'result', '$.modelUsage', 'array', 'usage'],
    ],
    [
      'system.model 是數字',
      (u) => [
        { type: 'system', subtype: 'init', model: 123 },
        assistant('model-a', 'Answer'),
        result('Answer', u),
      ],
      [0, 'system', '$.model', 'number', 'session_config'],
    ],
    [
      'system.model 是 null',
      (u) => [
        { type: 'system', subtype: 'init', model: null },
        assistant('model-a', 'Answer'),
        result('Answer', u),
      ],
      [0, 'system', '$.model', 'null', 'session_config'],
    ],
    [
      '同一則回答拆成兩個事件，第二個的 message.model 是 null',
      (u) => [
        assistant('model-a', 'Ans'),
        {
          ...assistant('model-a', 'wer'),
          message: { ...assistant('model-a', 'wer').message, model: null },
        },
        result('Answer', u),
      ],
      [1, 'assistant', '$.message.model', 'null', 'assistant_message'],
    ],
    [
      'result.model 是空字串',
      (u) => [assistant('model-a', 'Answer'), result('Answer', { ...u, model: '' })],
      [1, 'result', '$.model', 'empty_string', 'final_result'],
    ],
    [
      '同一則回答拆成兩個事件，第二個的 message.model 是空字串',
      (u) => [
        assistant('model-a', 'Ans'),
        {
          ...assistant('model-a', 'wer'),
          message: { ...assistant('model-a', 'wer').message, model: '' },
        },
        result('Answer', u),
      ],
      [1, 'assistant', '$.message.model', 'empty_string', 'assistant_message'],
    ],
  ])('%s → unreadable_model_field，receipt 記得是哪一個欄位', (_, events, at) => {
    const receipt = anthropic(jsonl(...events(usage)))
    expect(receipt).toMatchObject({
      model_verified: false,
      unverified_reason: 'unreadable_model_field',
    })
    const [event_index, type, path, value_type, nature] = at
    expect(receipt.unreadable_model_fields).toEqual([
      { event_index, type, path, value_type, nature },
    ])
    // 一個欄位只有一種意思：無法判讀的不會同時出現在 observations
    expect(
      receipt.observations.some((field) => field.event_index === event_index && field.path === path)
    ).toBe(false)
  })

  it('modelUsage 與 model_usage 都有、後者沒列回答的 model → answer_model_missing_from_usage', () => {
    const receipt = anthropic(
      jsonl(
        assistant('model-a', 'Answer'),
        result('Answer', { modelUsage: { 'model-a': {} }, model_usage: { 'model-b': {} } })
      )
    )
    expect(receipt).toMatchObject({
      model_verified: false,
      unverified_reason: 'answer_model_missing_from_usage',
    })
  })

  it('對照組：兩個用量欄位都列了回答的 model → verified', () => {
    const receipt = anthropic(
      jsonl(
        assistant('model-a', 'Answer'),
        result('Answer', { modelUsage: { 'model-a': {} }, model_usage: { 'model-a': {} } })
      )
    )
    expect(receipt.model_verified).toBe(true)
  })

  it('對照組：工具參數裡的 model 不是身分宣告——型別怪也不影響（只看判定會用到的欄位）', () => {
    const receipt = anthropic(
      jsonl(
        {
          type: 'assistant',
          message: {
            id: 'msg_tool',
            model: 'model-a',
            content: [{ type: 'tool_use', id: 'tu_1', name: 'X', input: { model: 7 } }],
          },
          parent_tool_use_id: null,
        },
        assistant('model-a', 'Answer'),
        result('Answer', usage)
      )
    )
    expect(receipt.model_verified).toBe(true)
  })

  it('對照組：成功狀態與用量都齊 → verified（result.model 與 session model 沒提供不構成矛盾）', () => {
    const receipt = anthropic(jsonl(assistant('model-a', 'Answer'), result('Answer', usage)))
    expect(receipt.model_verified).toBe(true)
  })
})

// Codex R42 第 3 點：result 之後又來一則回答，前面那則就不是可證的最後回答。規則寫成正向形狀：
// 最後回答之後，除了那一個終局 result，只能有 system 事件
describe('最後回答之後只能有 system 事件與那一個 result，否則 unexpected_event_after_answer', () => {
  const usage = { modelUsage: { 'model-a': {} } }
  const answered = (...tail) => jsonl(assistant('model-a', 'Answer content', { id: 'm1' }), ...tail)
  const user = { type: 'user', message: { role: 'user', content: 'x' } }

  it('R42 反例：result 之後又來一則主對話 assistant（別的 model）', () => {
    const receipt = anthropic(
      answered(result('Answer content', usage), assistant('model-b', 'Later answer', { id: 'm2' }))
    )
    expect(receipt).toMatchObject({
      model_verified: false,
      unverified_reason: 'unexpected_event_after_answer',
      answer: null,
    })
  })

  it.each([
    [
      'result 之後：subagent 的 assistant',
      () => [
        result('Answer content', usage),
        assistant('model-a', 'x', { id: 'm2', parent: 'toolu_1' }),
      ],
    ],
    ['result 之後：user 事件', () => [result('Answer content', usage), user]],
    [
      'result 之後：system 以外的事件 type',
      () => [result('Answer content', usage), { type: 'stream_event', event: {} }],
    ],
    ['result 之後：不是物件的 JSON', () => [result('Answer content', usage), 7]],
    ['回答與 result 之間：user 事件', () => [user, result('Answer content', usage)]],
    [
      '回答與 result 之間：subagent 的 assistant',
      () => [
        assistant('model-a', 'x', { id: 'm2', parent: 'toolu_1' }),
        result('Answer content', usage),
      ],
    ],
    [
      '回答與終局 result 之間：另一個 result',
      () => [
        result('Answer content', usage),
        { type: 'system', subtype: 'status' },
        result('Answer content', usage),
      ],
    ],
  ])('%s', (_, tail) => {
    expect(anthropic(answered(...tail()))).toMatchObject({
      model_verified: false,
      unverified_reason: 'unexpected_event_after_answer',
      answer: null,
    })
  })

  it('對照組（真輸出的形狀）：result 前有 notification、result 後有背景工作狀態通知 → verified', () => {
    const receipt = anthropic(
      answered(
        { type: 'system', subtype: 'notification' },
        result('Answer content', usage),
        { type: 'system', subtype: 'background_tasks_changed' },
        { type: 'system', subtype: 'task_updated' },
        { type: 'system', subtype: 'task_notification' }
      )
    )
    expect(receipt.model_verified).toBe(true)
    expect(receipt.answer.event_index).toBe(0)
  })

  it('result 之後的 system 事件照樣做 session／config 檢查：說的是別的 model → 矛盾', () => {
    const receipt = anthropic(
      answered(result('Answer content', usage), {
        type: 'system',
        subtype: 'task_notification',
        model: 'model-b',
      })
    )
    expect(receipt.unverified_reason).toBe('session_model_conflicts_with_answer')
  })
})

// Codex R42 第 4 點：判定與紀錄讀同一份掃描；無法判讀的欄位只記位置與型別
describe('無法判讀的 model 欄位：receipt 另列位置與型別，不記值', () => {
  it('型別錯的用量欄位記成一筆，值（可能是任何字串）不進 receipt', () => {
    const SECRET = 'usage-is-a-string-SECRET'
    const receipt = anthropic(
      jsonl(
        assistant('model-a', 'Answer'),
        result('Answer', { modelUsage: { 'model-a': {} }, model_usage: SECRET })
      )
    )
    expect(receipt.unverified_reason).toBe('unreadable_model_field')
    expect(receipt.unreadable_model_fields).toEqual([
      {
        event_index: 1,
        type: 'result',
        path: '$.model_usage',
        value_type: 'string',
        nature: 'usage',
      },
    ])
    expect(JSON.stringify(receipt)).not.toContain(SECRET)
  })

  it('判定用不到的欄位（工具參數的 model）也記下來，但不影響判定', () => {
    const receipt = anthropic(
      jsonl(
        {
          type: 'assistant',
          message: {
            id: 'msg_tool',
            model: 'model-a',
            content: [{ type: 'tool_use', id: 'tu_1', name: 'X', input: { model: 7 } }],
          },
          parent_tool_use_id: null,
        },
        assistant('model-a', 'Answer'),
        result('Answer', { modelUsage: { 'model-a': {} } })
      )
    )
    expect(receipt.model_verified).toBe(true)
    expect(receipt.unreadable_model_fields).toEqual([
      {
        event_index: 0,
        type: 'assistant',
        path: '$.message.content[0].input.model',
        value_type: 'number',
        nature: 'unclassified',
      },
    ])
  })

  it('全部可判讀 → unreadable_model_fields 是空陣列（欄位一定在）', () => {
    const receipt = anthropic(
      jsonl(assistant('model-a', 'OK'), result('OK', { modelUsage: { 'model-a': {} } }))
    )
    expect(receipt.unreadable_model_fields).toEqual([])
  })
})

// Codex R44 第 4 點：同一個 message.id 的兩段夾了 user，舊寫法先篩出 assistant 再接文字，看不見中間的 user。
// 正向形狀：從回答的第一段到輸出結束，只能有這則回答的片段、system、終局 result
describe('最後回答的片段要連續（中間只准 system），否則 answer_not_contiguous', () => {
  const usage = { modelUsage: { 'model-a': {} } }
  const fragment = (text) => assistant('model-a', text, { id: 'same-id' })
  const user = { type: 'user', message: { role: 'user', content: 'new prompt' } }

  it('R44 反例：同一個 message.id 的兩段中間夾 user', () => {
    const receipt = anthropic(
      jsonl(fragment('First '), user, fragment('second'), result('First second', usage))
    )
    expect(receipt).toMatchObject({
      model_verified: false,
      unverified_reason: 'answer_not_contiguous',
      answer: null,
    })
  })

  it.each([
    ['subagent 的 assistant', () => assistant('model-a', 'x', { id: 'sub', parent: 'toolu_1' })],
    ['另一個 result', () => result('First ', usage)],
    ['另一則主對話 assistant（別的 id）', () => assistant('model-a', 'x', { id: 'other' })],
    ['system 以外的事件 type', () => ({ type: 'stream_event', event: {} })],
  ])('兩段中間夾%s', (_, between) => {
    const receipt = anthropic(
      jsonl(fragment('First '), between(), fragment('second'), result('First second', usage))
    )
    expect(receipt).toMatchObject({
      model_verified: false,
      unverified_reason: 'answer_not_contiguous',
      answer: null,
    })
  })

  it('對照組：兩段中間只有 system → 仍是同一則回答、verified', () => {
    const receipt = anthropic(
      jsonl(
        fragment('First '),
        { type: 'system', subtype: 'notification' },
        fragment('second'),
        result('First second', usage)
      )
    )
    expect(receipt.model_verified).toBe(true)
    expect(receipt.answer.event_index).toBe(2)
  })

  // 只有非空字串的 id 才分組：null、空字串、數字都不算同一則（自跑 mutation 時只用 null 的版本攔不到
  // 「只排除 undefined」的寫法，所以三種都列）
  it.each([
    ['null', null],
    ['空字串', ''],
    ['數字', 0],
  ])('id 是%s：兩則訊息不會被接成一則', (_, id) => {
    const receipt = anthropic(
      jsonl(
        assistant('model-a', 'Hello ', { id }),
        assistant('model-a', 'world', { id }),
        result('Hello world', usage)
      )
    )
    expect(receipt).toMatchObject({
      model_verified: false,
      unverified_reason: 'final_answer_not_bound',
    })
  })

  it('對照組：id 為 null 的單則回答本身仍可綁定', () => {
    const receipt = anthropic(
      jsonl(assistant('model-a', 'Hello world', { id: null }), result('Hello world', usage))
    )
    expect(receipt.model_verified).toBe(true)
  })
})

// Codex R46 第 2 點：原本片段之間放行整個 system type，兩段之間夾 `system:init`（新 session 的開頭）照樣 verified。
// 回答尾段只准真輸出在這一段出現過的非同步通知 subtype；清單寫死在這裡，改清單要有人看見
describe('回答尾段的 system 只准真輸出出現過的非同步通知', () => {
  const usage = { modelUsage: { 'model-a': {} } }
  const fragment = (text) => assistant('model-a', text, { id: 'reused-id' })
  const ALLOWED = ['notification', 'background_tasks_changed', 'task_updated', 'task_notification']

  it('R46 反例：同一個 id 的兩段中間夾 system:init（新 session）→ answer_not_contiguous', () => {
    const receipt = anthropic(
      jsonl(
        fragment('First '),
        { type: 'system', subtype: 'init', session_id: 'new-session', model: 'model-a' },
        fragment('second'),
        result('First second', usage)
      )
    )
    expect(receipt).toMatchObject({
      model_verified: false,
      unverified_reason: 'answer_not_contiguous',
      answer: null,
    })
  })

  it.each([
    ['init', { type: 'system', subtype: 'init' }],
    ['compact_boundary', { type: 'system', subtype: 'compact_boundary' }],
    ['status（沒在尾段出現過）', { type: 'system', subtype: 'status' }],
    ['沒有 subtype', { type: 'system' }],
  ])('兩段之間夾 system:%s → answer_not_contiguous', (_, between) => {
    const receipt = anthropic(
      jsonl(fragment('First '), between, fragment('second'), result('First second', usage))
    )
    expect(receipt.unverified_reason).toBe('answer_not_contiguous')
  })

  it.each([
    ['回答與 result 之間的 init', (s) => [s, result('Answer', usage)]],
    ['result 之後的 init', (s) => [result('Answer', usage), s]],
  ])('%s → unexpected_event_after_answer', (_, tail) => {
    const receipt = anthropic(
      jsonl(assistant('model-a', 'Answer'), ...tail({ type: 'system', subtype: 'init' }))
    )
    expect(receipt.unverified_reason).toBe('unexpected_event_after_answer')
  })

  it.each(ALLOWED)('對照組：兩段之間與 result 之後的 system:%s → verified', (subtype) => {
    const receipt = anthropic(
      jsonl(
        fragment('First '),
        { type: 'system', subtype },
        fragment('second'),
        { type: 'system', subtype },
        result('First second', usage),
        { type: 'system', subtype }
      )
    )
    expect(receipt.model_verified).toBe(true)
  })
})

describe('CLI', () => {
  const dirs = []
  afterEach(() => {
    while (dirs.length) rmSync(dirs.pop(), { recursive: true, force: true })
  })
  const run = (content, args) => {
    const dir = mkdtempSync(join(tmpdir(), 'provider-identity-'))
    dirs.push(dir)
    const input = join(dir, 'structured.jsonl')
    writeFileSync(input, content)
    return spawnSync(process.execPath, [ADAPTER, '--input', input, ...args], { encoding: 'utf8' })
  }

  it('印一行 receipt、exit 0（沒驗到也一樣）', () => {
    const out = run(jsonl(result('OK', { modelUsage: { 'model-a': {} } })), [
      '--provider',
      'anthropic',
      '--expected-model',
      'model-a',
    ])
    expect(out.status).toBe(0)
    const lines = out.stdout.trim().split('\n')
    expect(lines).toHaveLength(1)
    expect(JSON.parse(lines[0])).toMatchObject({ model_verified: false })
  })

  it.each([
    ['沒有 --expected-model', jsonl(result('OK')), ['--provider', 'anthropic']],
    ['provider 不支援', jsonl(result('OK')), ['--provider', 'qwen', '--expected-model', 'q']],
    ['輸出不是 JSON', 'nope\n', ['--provider', 'anthropic', '--expected-model', 'model-a']],
  ])('%s → exit 2、stdout 空', (_, content, args) => {
    const out = run(content, args)
    expect(out.status).toBe(2)
    expect(out.stdout).toBe('')
  })
})
