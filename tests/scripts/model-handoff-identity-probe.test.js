import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { buildIdentityReceipt } from '../../scripts/lib/provider-identity-from-output.mjs'
import {
  buildProbeRecord,
  parseArgs,
  PROBE_BRIEF,
  PROBE_BRIEF_MARKER,
  PROMPT_LINES,
  runProbe,
} from '../../scripts/model-handoff-identity-probe.mjs'

// S2a 真探測的紀錄（R9 D、R11 D0／D7／D8）：這裡只驗紀錄的組裝、自檢與「經 launcher 跑」的接線；
// 不跑真 provider。
const PIN = 'model-a'
const ANSWER = '身分探測完成，未執行任何指令。'
const jsonl = (...events) => `${events.map((event) => JSON.stringify(event)).join('\n')}\n`
const CLAUDE_STDOUT = jsonl(
  { type: 'system', subtype: 'init', model: PIN, session_id: 's1' },
  {
    type: 'assistant',
    message: { id: 'msg_1', model: PIN, content: [{ type: 'text', text: ANSWER }] },
    parent_tool_use_id: null,
  },
  { type: 'result', subtype: 'success', is_error: false, result: ANSWER, modelUsage: { [PIN]: {} } }
)
const CODEX_STDOUT = jsonl(
  { type: 'thread.started', thread_id: 't1' },
  { type: 'turn.started' },
  { type: 'item.completed', item: { id: 'i1', type: 'agent_message', text: ANSWER } },
  { type: 'turn.completed', usage: { output_tokens: 9 } }
)
const launcherRun = (
  provider,
  stdout,
  {
    status = 0,
    signal = null,
    receipt = true,
    adapterExit = receipt ? 0 : null,
    argv = '--flag',
    providerStderr = '',
  } = {}
) => {
  const who = provider === 'anthropic' ? 'launch-claude' : 'launch-codex'
  const bin = provider === 'anthropic' ? '/fake/bin/claude' : '/fake/bin/codex'
  return {
    status,
    signal,
    stdout,
    stderr:
      `${who}: identity handoff provider=${bin} argv= ${bin} ${argv}\n${providerStderr}` +
      `${adapterExit === null ? '' : `${who}: identity adapter exit ${adapterExit}\n`}`,
    fd3: receipt
      ? `${JSON.stringify(buildIdentityReceipt({ provider, raw: stdout, expectedModel: PIN }))}\n`
      : '',
  }
}
const record = (provider, stdout, options) =>
  buildProbeRecord({
    provider,
    model: PIN,
    cliVersion: provider === 'anthropic' ? '9.9.9 (Claude Code)' : 'codex-cli 9.9.9',
    launcher: launcherRun(provider, stdout, options),
    probedAt: '2026-10-01T00:00:00.000Z',
  })

describe('紀錄的內容（R9 D）', () => {
  it('Claude：事件清單、model 欄位、最後回答與同事件關聯、兩層 exit、fd 3 receipt', () => {
    const out = record('anthropic', CLAUDE_STDOUT)
    expect(out.cli.version).toBe('9.9.9 (Claude Code)')
    expect(out.cli.executable).toEqual({
      name: 'claude',
      path: expect.stringMatching(/^<opaque sha256:/),
    })
    expect(out.cli.argv).toEqual([
      expect.stringMatching(/^<opaque sha256:/),
      expect.stringMatching(/^<opaque sha256:/),
    ])
    expect(out.events).toEqual([
      { index: 0, type: 'system', subtype: 'init' },
      {
        index: 1,
        type: 'assistant',
        chain: 'main',
        message_id: expect.stringMatching(/^<opaque sha256:[0-9a-f]{12}>$/),
        text_blocks: 1,
      },
      {
        index: 2,
        type: 'result',
        subtype: 'success',
        is_error: false,
        usage_fields: [{ name: 'modelUsage', value_type: 'object', keys: 1 }],
        result_text: 'non_blank',
      },
    ])
    expect(out.model_fields.map((field) => [field.event_index, field.path, field.nature])).toEqual([
      [0, '$.model', 'session_config'],
      [1, '$.message.model', 'assistant_message'],
      [2, '$.modelUsage["model-a"]', 'usage'],
    ])
    expect(out.final_answer.event_index).toBe(1)
    expect(out.answer_model_association).toEqual({
      kind: 'same_event',
      event_index: 1,
      path: '$.message.model',
      model: PIN,
    })
    expect(out).toMatchObject({
      launcher_exit: { status: 0, signal: null },
      adapter_exit: 0,
      fd3_receipt_lines: 1,
      judgment: 'verified_answer_bound',
      judgment_reason: null,
    })
    expect(out.fd3_receipt.model_verified).toBe(true)
  })

  it('Codex：沒有 model 欄位時仍列出全部事件 type（含 item type），判 unverified', () => {
    const out = record('openai', CODEX_STDOUT)
    expect(out.events.map((event) => [event.type, event.item_type ?? null])).toEqual([
      ['thread.started', null],
      ['turn.started', null],
      ['item.completed', 'agent_message'],
      ['turn.completed', null],
    ])
    expect(out.events[2]).toMatchObject({ item_text: 'non_blank' })
    expect(out.model_fields).toEqual([])
    expect(out.answer_model_association).toEqual({
      kind: 'none',
      reason: 'openai_answer_binding_unproven',
    })
    expect(out).toMatchObject({
      judgment: 'unverified',
      judgment_reason: 'openai_answer_binding_unproven',
    })
  })

  it('provider 失敗、沒有 receipt → 照實記錄，判 unverified（最先不成立的是 launcher exit）', () => {
    const out = record('anthropic', '', { status: 3, receipt: false })
    expect(out).toMatchObject({
      launcher_exit: { status: 3 },
      adapter_exit: null,
      fd3_receipt: null,
      judgment: 'unverified',
      judgment_reason: 'launcher_not_clean_exit',
    })
    expect(out.output_parse_error).toMatch(/empty/)
  })

  // Codex R24：receipt 說 verified、其他段失敗——verified 要每一段都成功
  it.each([
    ['launcher exit 3', { status: 3 }, 'launcher_not_clean_exit'],
    ['launcher 被 signal 結束', { status: null, signal: 'SIGTERM' }, 'launcher_not_clean_exit'],
    // buildProbeRecord 是匯出的：不假設呼叫端遵守 Node「有 signal 時 status 是 null」
    [
      'status 0 卻帶 signal（輸入自相矛盾）',
      { status: 0, signal: 'SIGKILL' },
      'launcher_not_clean_exit',
    ],
    ['adapter exit 1', { adapterExit: 1 }, 'adapter_not_clean_exit'],
    ['沒有 adapter exit 那一行', { adapterExit: null }, 'adapter_not_clean_exit'],
  ])('%s、receipt 卻說 verified → unverified', (_, options, reason) => {
    const out = record('anthropic', CLAUDE_STDOUT, { receipt: true, ...options })
    expect(out.fd3_receipt.model_verified).toBe(true)
    expect(out).toMatchObject({ judgment: 'unverified', judgment_reason: reason })
  })

  it('對照組：每一段都成功 → verified_answer_bound、沒有 judgment_reason', () => {
    expect(record('anthropic', CLAUDE_STDOUT)).toMatchObject({
      launcher_exit: { status: 0, signal: null },
      adapter_exit: 0,
      judgment: 'verified_answer_bound',
      judgment_reason: null,
    })
  })

  it('紀錄不含回答全文與 brief', () => {
    const text = JSON.stringify(record('anthropic', CLAUDE_STDOUT))
    expect(text).not.toContain(ANSWER)
    expect(text).not.toContain(PROBE_BRIEF_MARKER)
  })
})

describe('投影：provider 輸出的字串只以 pin、詞彙表或 opaque hash 進紀錄（Codex R14／R16）', () => {
  const SECOND_BRIEF_LINE = PROBE_BRIEF.split('\n')[1]
  const withSystemModel = (value) =>
    jsonl(
      { type: 'system', subtype: 'init', model: value },
      ...CLAUDE_STDOUT.trim()
        .split('\n')
        .slice(1)
        .map((line) => JSON.parse(line))
    )

  it.each([
    ['brief 的標記句', PROBE_BRIEF_MARKER],
    ['brief 的另一行（不是標記句）', SECOND_BRIEF_LINE],
  ])('model 欄位帶到%s → 換成 hash，紀錄與 receipt 都沒有原文', (_, leaked) => {
    const out = record('anthropic', withSystemModel(leaked))
    const text = JSON.stringify(out)
    expect(text).not.toContain(leaked)
    expect(out.model_fields[0]).toMatchObject({ equals_pin: false })
    expect(out.model_fields[0].value).toMatch(/^<opaque sha256:[0-9a-f]{12}>$/)
    expect(out.fd3_receipt.observations[0].value).toMatch(/^<opaque sha256:/)
    // session 說的 model 跟最後回答不同 → unverified
    expect(out.judgment).toBe('unverified')
  })

  it('回答全文出現在某個 model 欄位 → 換成 hash', () => {
    const leaky = CODEX_STDOUT.replace(
      '{"type":"turn.started"}',
      JSON.stringify({ type: 'turn.started', model: ANSWER })
    )
    expect(JSON.stringify(record('openai', leaky))).not.toContain(ANSWER)
  })
})

describe('結構保證：provider 與 CLI 的任何自由字串都到不了紀錄（Codex R16）', () => {
  // 每個 key 與字串值都換成獨一的標記；投影後的紀錄裡一個標記都不能有
  const MARK = 'LEAKMARK'
  const SECRET = 'xapp-1-A0B1C2D3E4-5678901234-abcdefabcdefabcdefabcdefabcdef'
  const leakyClaude = jsonl(
    { type: 'system', subtype: `${MARK}subtype`, model: SECRET, [`${MARK}key`]: `${MARK}value` },
    {
      type: `${MARK}type`,
      metadata: {
        [SECRET]: { model: `${MARK}model` },
        [`${MARK}k`]: { model: 42, model_usage: `${MARK}usage ${SECRET}` },
      },
    },
    {
      type: 'result',
      subtype: `${MARK}sub`,
      is_error: `${MARK}err ${SECRET}`,
      result: `${MARK}result ${SECRET}`,
    },
    {
      type: 'assistant',
      message: { id: `${MARK}subagent-id`, model: PIN, content: [{ type: 'text', text: 'x' }] },
      parent_tool_use_id: `${MARK}parent ${SECRET}`,
    },
    { type: 'assistant', message: `${MARK}message ${SECRET}`, parent_tool_use_id: null },
    {
      type: 'assistant',
      message: { id: `${MARK}id ${SECRET}`, model: PIN, content: [{ type: 'text', text: ANSWER }] },
      parent_tool_use_id: null,
    },
    {
      type: 'result',
      subtype: 'success',
      is_error: false,
      result: ANSWER,
      model: SECRET,
      modelUsage: { [PIN]: {}, [`${MARK}sidecar`]: {}, [SECRET]: {} },
    }
  )
  const leakyCodex = jsonl(
    { type: 'thread.started', model: SECRET, thread: { model: `${MARK}thread` } },
    {
      type: `${MARK}event`,
      item: { type: `${MARK}item`, model: `${MARK}m` },
      [`${MARK}k`]: { model: false, modelUsage: [`${MARK}u`] },
    },
    { type: 'item.updated', item: { type: 'agent_message', text: `${MARK}text ${SECRET}` } },
    { type: 'item.completed', item: { id: 'i1', type: 'agent_message', text: ANSWER } }
  )

  it.each([
    ['anthropic', leakyClaude],
    ['openai', leakyCodex],
  ])('%s：model 值、JSON path、事件 type、receipt 全部投影', (provider, stdout) => {
    const out = buildProbeRecord({
      provider,
      model: PIN,
      cliVersion: `${MARK} 1.2.3 ${SECRET}`,
      launcher: launcherRun(provider, stdout, {
        providerStderr: `${MARK} provider stderr ${SECRET}\n`,
      }),
      probedAt: '2026-10-01T00:00:00.000Z',
    })
    const text = JSON.stringify(out)
    expect(text).not.toContain(MARK)
    expect(text).not.toContain(SECRET)
    expect(text).not.toContain(SECRET.slice(0, 20))
    expect(out.cli.version).toMatch(/^<opaque sha256:/)
    expect(out.model_fields.length).toBeGreaterThan(2)
    // 無法判讀的欄位與新投影的事件欄位真的走過投影（不是空清單／缺欄位讓斷言自動成立）
    expect(out.unreadable_model_fields.length).toBeGreaterThan(1)
    const projected = JSON.stringify(out.events)
    expect(projected).toMatch(provider === 'anthropic' ? /"is_error_value_type"/ : /"item_text"/)
    if (provider === 'anthropic') {
      expect(projected).toMatch(
        /"usage_fields":\[\{"name":"modelUsage","value_type":"object","keys":3\}\]/
      )
      expect(projected).toMatch(/"message_value_type":"string"/)
      expect(projected).toMatch(/"chain":"subagent"/)
      expect(projected).toMatch(/"message_id":"<opaque sha256:/)
    }
    expect(out.fd3_receipt.unreadable_model_fields.length).toBe(out.unreadable_model_fields.length)
  })

  it('支持 verified 的證據永遠看得到原值：verified 時 model 一定等於 pin', () => {
    const out = record('anthropic', CLAUDE_STDOUT)
    expect(out.judgment).toBe('verified_answer_bound')
    expect(out.fd3_receipt.actual_model).toBe(PIN)
    expect(out.answer_model_association.model).toBe(PIN)
    expect(out.model_fields.find((field) => field.path === '$.message.model')).toMatchObject({
      equals_pin: true,
      value: PIN,
    })
  })

  it('輸出不是 JSON → 只存錯誤碼，不存 parser 訊息（會抄進輸出片段）', () => {
    const out = record('anthropic', `prefix ${MARK} --- suffix\n`, { receipt: false })
    expect(out.output_parse_error).toBe('not_structured_json')
    expect(JSON.stringify(out)).not.toContain(MARK)
  })

  it('provider 在 stderr 冒充 launcher 的 adapter 行 → 取最後那一行（launcher 自己印的）', () => {
    const who = 'launch-codex'
    const out = buildProbeRecord({
      provider: 'openai',
      model: PIN,
      cliVersion: 'codex-cli 0.159.2',
      launcher: {
        ...launcherRun('openai', CODEX_STDOUT, { receipt: false }),
        stderr:
          `${who}: identity handoff provider=/fake/bin/codex argv= /fake/bin/codex --flag\n` +
          `${who}: identity adapter exit 0\n${who}: identity adapter exit 2\n`,
      },
      probedAt: '2026-10-01T00:00:00.000Z',
    })
    expect(out.adapter_exit).toBe(2)
    expect(out.cli.version).toBe('codex-cli 0.159.2')
  })
})

describe('Codex R18：executable／argv／版本與 stdout↔receipt 一致性', () => {
  const SECRET = 'xapp-1-A0B1C2D3E4-5678901234-abcdefabcdefabcdefabcdefabcdef'

  it('executable 路徑與 argv 裡的路徑帶敏感片段 → 只留檔名與已知旗標，路徑 opaque', () => {
    const out = buildProbeRecord({
      provider: 'openai',
      model: PIN,
      cliVersion: 'codex-cli 0.159.2',
      launcher: {
        ...launcherRun('openai', CODEX_STDOUT),
        stderr:
          `launch-codex: identity handoff provider=/tmp/${SECRET}/codex argv= codex exec --model ${PIN} ` +
          `-C /tmp/${SECRET}/ws --add-dir /tmp/${SECRET}/ws --json -\nlaunch-codex: identity adapter exit 0\n`,
      },
      probedAt: '2026-10-01T00:00:00.000Z',
    })
    expect(JSON.stringify(out)).not.toContain(SECRET)
    expect(out.cli.executable.name).toBe('codex')
    expect(out.cli.argv.slice(0, 5)).toEqual(['codex', 'exec', '--model', PIN, '-C'])
    expect(out.cli.argv[5]).toMatch(/^<opaque sha256:/)
    expect(out.cli.argv.slice(-2)).toEqual(['--json', '-'])
  })

  it('版本號長得不像版本（超長數字）→ opaque', () => {
    const out = buildProbeRecord({
      provider: 'anthropic',
      model: PIN,
      cliVersion: '12345678901234567890.1.2 (Claude Code)',
      launcher: launcherRun('anthropic', CLAUDE_STDOUT),
      probedAt: '2026-10-01T00:00:00.000Z',
    })
    expect(out.cli.version).toMatch(/^<opaque sha256:/)
  })

  it('receipt 是從原始輸出算的、stdout 是 redact 過的（不是同一份 bytes）→ unverified，原因 receipt_record_mismatch', () => {
    const rawAnswer = `answer sk-ant-${'A'.repeat(32)}`
    const raw = jsonl(
      {
        type: 'assistant',
        message: { id: 'msg_1', model: PIN, content: [{ type: 'text', text: rawAnswer }] },
        parent_tool_use_id: null,
      },
      {
        type: 'result',
        subtype: 'success',
        is_error: false,
        result: rawAnswer,
        modelUsage: { [PIN]: {} },
      }
    )
    const redacted = raw.replaceAll(`sk-ant-${'A'.repeat(32)}`, '<REDACTED-anthropic>')
    const out = buildProbeRecord({
      provider: 'anthropic',
      model: PIN,
      cliVersion: '2.1.285 (Claude Code)',
      launcher: {
        ...launcherRun('anthropic', redacted),
        fd3: `${JSON.stringify(buildIdentityReceipt({ provider: 'anthropic', raw, expectedModel: PIN }))}\n`,
      },
      probedAt: '2026-10-01T00:00:00.000Z',
    })
    expect(out.fd3_receipt.model_verified).toBe(true)
    expect(out.final_answer.sha256).not.toBe(out.fd3_receipt.answer.sha256)
    expect(out).toMatchObject({
      judgment: 'unverified',
      judgment_reason: 'receipt_record_mismatch',
    })
  })
})

describe('Codex R20：receipt 說 verified 的對象必須就是本次 pin', () => {
  it('receipt 對修剪過的字串說 verified、紀錄的 pin 帶空白 → unverified（receipt_record_mismatch）', () => {
    const out = buildProbeRecord({
      provider: 'anthropic',
      model: ` ${PIN} `,
      cliVersion: '2.1.285 (Claude Code)',
      launcher: launcherRun('anthropic', CLAUDE_STDOUT),
      probedAt: '2026-10-01T00:00:00.000Z',
    })
    expect(out.fd3_receipt.model_verified).toBe(true)
    expect(out).toMatchObject({
      judgment: 'unverified',
      judgment_reason: 'receipt_record_mismatch',
    })
  })

  // Codex R22：用投影前的原始值比——opaque 字串剛好等於 pin 時不能撞上；四個欄位各自不符都要擋
  const receiptWith = (overrides) => {
    const receipt = buildIdentityReceipt({
      provider: 'anthropic',
      raw: CLAUDE_STDOUT,
      expectedModel: PIN,
    })
    return {
      ...launcherRun('anthropic', CLAUDE_STDOUT),
      fd3: `${JSON.stringify({ ...receipt, ...overrides })}\n`,
    }
  }
  const build = (launcher, model = PIN) =>
    buildProbeRecord({
      provider: 'anthropic',
      model,
      cliVersion: '2.1.285 (Claude Code)',
      launcher,
      probedAt: '2026-10-01T00:00:00.000Z',
    })

  it('pin 剛好等於 model 的 opaque 表示 → unverified（比的是原始值，不是投影）', () => {
    const opaquePin = `<opaque sha256:${createHash('sha256').update(PIN).digest('hex').slice(0, 12)}>`
    const out = build(launcherRun('anthropic', CLAUDE_STDOUT), opaquePin)
    expect(out).toMatchObject({
      judgment: 'unverified',
      judgment_reason: 'receipt_record_mismatch',
    })
  })

  // 只改一欄的 receipt 先因自相矛盾被擋（三個 model 不一致，Codex R26 的契約）
  it.each([
    ['expected_model', { expected_model: 'model-b' }],
    ['actual_model', { actual_model: 'model-b' }],
    ['answer_bound_model', { answer_bound_model: 'model-b' }],
  ])('receipt 的 %s 與 pin 不同（其餘都對、仍說 verified）→ unverified', (_, overrides) => {
    const out = build(receiptWith(overrides))
    expect(out).toMatchObject({
      judgment: 'unverified',
      judgment_reason: 'receipt_record_mismatch',
    })
  })

  it('receipt 自洽、但三個 model 都是別的 model（不是這一次的 pin）→ unverified（receipt_record_mismatch）', () => {
    const out = build(
      receiptWith({
        expected_model: 'model-b',
        actual_model: 'model-b',
        answer_bound_model: 'model-b',
      })
    )
    expect(out).toMatchObject({
      judgment: 'unverified',
      judgment_reason: 'receipt_record_mismatch',
    })
  })

  // Codex R26：換掉的 adapter 可以寫出自相矛盾或格式不對的 receipt，只看 model_verified 會判 verified
  it.each([
    ['schema_version 999', { schema_version: 999 }, 'receipt_record_mismatch'],
    ['source 不是結構化輸出', { source: 'untrusted_text' }, 'receipt_record_mismatch'],
    [
      'verified 卻帶 unverified_reason',
      { unverified_reason: 'expected_model_mismatch' },
      'receipt_record_mismatch',
    ],
    ['多一個欄位', { forged: true }, 'receipt_record_mismatch'],
    ['provider 是另一家（openai）', { provider: 'openai' }, 'receipt_record_mismatch'],
    // Codex R28：手寫的格式驗證放行了產生器不可能產出的形狀——改成重算再比之後一律擋下
    ['observations 是空陣列', { observations: [] }, 'receipt_record_mismatch'],
    ['observations 元素亂填', { observations: [null, 7, 'x'] }, 'receipt_record_mismatch'],
    [
      '拿掉 unreadable_model_fields',
      { unreadable_model_fields: undefined },
      'receipt_record_mismatch',
    ],
    [
      'unreadable_model_fields 多一筆',
      {
        unreadable_model_fields: [
          {
            event_index: 0,
            type: 'system',
            path: '$.model',
            value_type: 'null',
            nature: 'session_config',
          },
        ],
      },
      'receipt_record_mismatch',
    ],
  ])('receipt 的 %s、仍說 verified → unverified', (_, overrides, reason) => {
    const out = build(receiptWith(overrides))
    expect(out).toMatchObject({ judgment: 'unverified', judgment_reason: reason })
  })

  it('紀錄（stdout）裡綁定回答的 model 與 pin 不同、receipt 卻說 verified → unverified', () => {
    const stdoutB = CLAUDE_STDOUT.replaceAll(`"model":"${PIN}"`, '"model":"model-b"')
    const receipt = buildIdentityReceipt({
      provider: 'anthropic',
      raw: CLAUDE_STDOUT,
      expectedModel: PIN,
    })
    const out = build({ ...launcherRun('anthropic', stdoutB), fd3: `${JSON.stringify(receipt)}\n` })
    expect(out.fd3_receipt.model_verified).toBe(true)
    expect(out).toMatchObject({
      judgment: 'unverified',
      judgment_reason: 'receipt_record_mismatch',
    })
  })

  it('probe 是 openai、紀錄卻是 Claude 格式，receipt 宣稱 anthropic verified → unverified（用這一次的 provider 重算）', () => {
    const anthropicReceipt = buildIdentityReceipt({
      provider: 'anthropic',
      raw: CLAUDE_STDOUT,
      expectedModel: PIN,
    })
    const out = buildProbeRecord({
      provider: 'openai',
      model: PIN,
      cliVersion: 'codex-cli 9.9.9',
      launcher: {
        ...launcherRun('openai', CLAUDE_STDOUT),
        fd3: `${JSON.stringify(anthropicReceipt)}\n`,
      },
      probedAt: '2026-10-01T00:00:00.000Z',
    })
    expect(anthropicReceipt.model_verified).toBe(true)
    expect(out).toMatchObject({
      judgment: 'unverified',
      judgment_reason: 'receipt_record_mismatch',
    })
  })

  // Codex R30：redact 只改到不參與回答歸屬的欄位。launcher 讓 adapter 讀 redact 過的同一份 bytes，所以重算得出來
  const REDACT = join(process.cwd(), 'scripts/redact-secrets-stream.sh')
  const redact = (text) => {
    const out = spawnSync('bash', [REDACT], { input: text, encoding: 'utf8' })
    if (out.status !== 0) throw new Error(out.stderr)
    return out.stdout
  }
  const withMetadataSecret = () => {
    const raw = jsonl(
      {
        type: 'assistant',
        message: {
          id: 'msg_1',
          model: PIN,
          metadata: { model: `sk-ant-${'A'.repeat(24)}` },
          content: [{ type: 'text', text: 'done' }],
        },
        parent_tool_use_id: null,
      },
      {
        type: 'result',
        subtype: 'success',
        is_error: false,
        result: 'done',
        modelUsage: { [PIN]: {} },
      }
    )
    return { raw, stdout: redact(raw) }
  }

  it('redact 只改到 metadata 裡的 model 值，receipt 由同一份 redact 過的 bytes 算 → verified', () => {
    const { raw, stdout } = withMetadataSecret()
    expect(stdout).not.toBe(raw)
    const receipt = buildIdentityReceipt({ provider: 'anthropic', raw: stdout, expectedModel: PIN })
    const out = build({ ...launcherRun('anthropic', stdout), fd3: `${JSON.stringify(receipt)}\n` })
    expect(out).toMatchObject({ judgment: 'verified_answer_bound', judgment_reason: null })
  })

  it('同一個情境，但 receipt 從原始輸出算（舊的 launcher 契約）→ unverified', () => {
    const { raw, stdout } = withMetadataSecret()
    const receipt = buildIdentityReceipt({ provider: 'anthropic', raw, expectedModel: PIN })
    expect(receipt.model_verified).toBe(true)
    const out = build({ ...launcherRun('anthropic', stdout), fd3: `${JSON.stringify(receipt)}\n` })
    expect(out).toMatchObject({
      judgment: 'unverified',
      judgment_reason: 'receipt_record_mismatch',
    })
  })

  // Codex R30：比的是 bytes，不是解析後的值
  it.each([
    [
      '重複鍵（JSON.parse 留最後一個 true）',
      (line) =>
        line.replace('"model_verified":true', '"model_verified":false,"model_verified":true'),
    ],
    [
      '鍵順序不同（解析後一樣）',
      (line) => JSON.stringify(Object.fromEntries(Object.entries(JSON.parse(line)).reverse())),
    ],
  ])('fd 3 那一行%s → unverified', (_, mangle) => {
    const line = JSON.stringify(
      buildIdentityReceipt({ provider: 'anthropic', raw: CLAUDE_STDOUT, expectedModel: PIN })
    )
    const mangled = mangle(line)
    expect(mangled).not.toBe(line)
    expect(JSON.parse(mangled).model_verified).toBe(true)
    const out = build({ ...launcherRun('anthropic', CLAUDE_STDOUT), fd3: `${mangled}\n` })
    expect(out).toMatchObject({
      judgment: 'unverified',
      judgment_reason: 'receipt_record_mismatch',
    })
  })

  // Codex R32：比的是 fd 3 整段，不是第一個非空行
  it.each([
    ['後面多一行空白', '\n\n'],
    ['後面多一行只有空格', '\n   \n'],
    ['沒有結尾換行', ''],
  ])('fd 3 是 canonical receipt 但%s → unverified', (_, tail) => {
    const line = JSON.stringify(
      buildIdentityReceipt({ provider: 'anthropic', raw: CLAUDE_STDOUT, expectedModel: PIN })
    )
    const out = build({ ...launcherRun('anthropic', CLAUDE_STDOUT), fd3: `${line}${tail}` })
    expect(out).toMatchObject({
      judgment: 'unverified',
      judgment_reason: 'receipt_record_mismatch',
    })
  })

  it('最後回答沒有文字（只有 tool_use、result 空字串）→ unverified', () => {
    const stdout = jsonl(
      {
        type: 'assistant',
        message: {
          id: 'msg_1',
          model: PIN,
          content: [{ type: 'tool_use', id: 'tu_1', name: 'Read', input: {} }],
        },
        parent_tool_use_id: null,
      },
      { type: 'result', subtype: 'success', is_error: false, result: '', modelUsage: { [PIN]: {} } }
    )
    const out = build(launcherRun('anthropic', stdout))
    expect(out).toMatchObject({ judgment: 'unverified', judgment_reason: 'final_answer_not_found' })
    // R44 第 5 點：紀錄看得出原因——那則 assistant 沒有文字區塊、result 是空的
    expect(out.events[0]).toMatchObject({ chain: 'main', text_blocks: 0 })
    expect(out.events[1]).toMatchObject({ result_text: 'blank' })
  })

  it('result 沒有成功狀態（缺 subtype 與 is_error）→ unverified', () => {
    const stdout = jsonl(
      {
        type: 'assistant',
        message: { id: 'msg_1', model: PIN, content: [{ type: 'text', text: 'Answer' }] },
        parent_tool_use_id: null,
      },
      { type: 'result', result: 'Answer', modelUsage: { [PIN]: {} } }
    )
    const out = build(launcherRun('anthropic', stdout))
    expect(out).toMatchObject({
      judgment: 'unverified',
      judgment_reason: 'provider_result_not_success',
    })
  })

  it.each([
    ['result.model 是數字', { model: 123 }, 'unreadable_model_field'],
    [
      '兩個用量欄位、model_usage 沒列 pin',
      { model_usage: { 'model-b': {} } },
      'answer_model_missing_from_usage',
    ],
  ])('%s → unverified', (_, extra, reason) => {
    const stdout = jsonl(
      {
        type: 'assistant',
        message: { id: 'msg_1', model: PIN, content: [{ type: 'text', text: 'Answer' }] },
        parent_tool_use_id: null,
      },
      {
        type: 'result',
        subtype: 'success',
        is_error: false,
        result: 'Answer',
        modelUsage: { [PIN]: {} },
        ...extra,
      }
    )
    const out = build(launcherRun('anthropic', stdout))
    expect(out).toMatchObject({ judgment: 'unverified', judgment_reason: reason })
  })

  // Codex R42 第 4 點的反例：system.model 是數字。判定拒絕的欄位要在紀錄裡找得到（位置＋型別，沒有值）
  it('system.model 是數字 → unverified，紀錄與 receipt 都列出 $.model 這一筆', () => {
    const stdout = CLAUDE_STDOUT.replace(
      `"model":"${PIN}","session_id"`,
      '"model":123,"session_id"'
    )
    expect(stdout).not.toBe(CLAUDE_STDOUT)
    const out = build(launcherRun('anthropic', stdout))
    expect(out).toMatchObject({ judgment: 'unverified', judgment_reason: 'unreadable_model_field' })
    const entry = {
      event_index: 0,
      type: 'system',
      path: '$.model',
      value_type: 'number',
      nature: 'session_config',
    }
    expect(out.unreadable_model_fields).toEqual([entry])
    expect(out.fd3_receipt.unreadable_model_fields).toEqual([entry])
    expect(out.model_fields.map((field) => field.path)).not.toContain('$.model')
  })

  // Codex R42 第 3 點的反例：終局 result 之後又來一則主對話 assistant
  it('result 之後又來一則主對話回答 → unverified，沒有可證的最後回答', () => {
    const stdout = jsonl(
      {
        type: 'assistant',
        message: { id: 'm1', model: PIN, content: [{ type: 'text', text: 'Answer content' }] },
        parent_tool_use_id: null,
      },
      {
        type: 'result',
        subtype: 'success',
        is_error: false,
        result: 'Answer content',
        modelUsage: { [PIN]: {} },
      },
      {
        type: 'assistant',
        message: { id: 'm2', model: 'model-b', content: [{ type: 'text', text: 'Later answer' }] },
        parent_tool_use_id: null,
      }
    )
    const out = build(launcherRun('anthropic', stdout))
    expect(out).toMatchObject({
      judgment: 'unverified',
      judgment_reason: 'unexpected_event_after_answer',
      final_answer: null,
      answer_model_association: { kind: 'none', reason: 'unexpected_event_after_answer' },
    })
  })

  it('對照組（真輸出的形狀）：result 之後只有背景工作的 system 通知 → 維持 verified', () => {
    const stdout = `${CLAUDE_STDOUT}${jsonl(
      { type: 'system', subtype: 'background_tasks_changed' },
      { type: 'system', subtype: 'task_notification' }
    )}`
    const out = build(launcherRun('anthropic', stdout))
    expect(out).toMatchObject({ judgment: 'verified_answer_bound', judgment_reason: null })
  })

  // receipt 是不受信任的輸入（adapter 可被換掉）：它的欄位塞了自由字串，紀錄裡也只能有投影
  it('換掉的 adapter 在 receipt 的 model 欄位清單塞自由字串 → 紀錄只有投影', () => {
    const MARK = 'LEAKMARK'
    const receipt = buildIdentityReceipt({
      provider: 'anthropic',
      raw: CLAUDE_STDOUT,
      expectedModel: PIN,
    })
    const field = { event_index: 0, type: `${MARK}t`, path: `$.${MARK}p`, nature: `${MARK}n` }
    const forged = {
      ...receipt,
      observations: [{ ...field, value: `${MARK}v` }],
      unreadable_model_fields: [{ ...field, value_type: `${MARK}vt` }],
    }
    const out = build({
      ...launcherRun('anthropic', CLAUDE_STDOUT),
      fd3: `${JSON.stringify(forged)}\n`,
    })
    expect(out.judgment_reason).toBe('receipt_record_mismatch')
    expect(out.fd3_receipt.observations).toHaveLength(1)
    expect(out.fd3_receipt.unreadable_model_fields).toHaveLength(1)
    expect(JSON.stringify(out)).not.toContain(MARK)
  })

  // Codex R44 第 4 點的反例：同一個 message.id 的兩段中間夾 user
  it('同一則回答的兩段中間夾 user → unverified，紀錄看得到兩段同 id、中間是 user', () => {
    const fragment = (text) => ({
      type: 'assistant',
      message: { id: 'same-id', model: PIN, content: [{ type: 'text', text }] },
      parent_tool_use_id: null,
    })
    const stdout = jsonl(
      fragment('First '),
      { type: 'user', message: { role: 'user', content: 'new prompt' } },
      fragment('second'),
      {
        type: 'result',
        subtype: 'success',
        is_error: false,
        result: 'First second',
        modelUsage: { [PIN]: {} },
      }
    )
    const out = build(launcherRun('anthropic', stdout))
    expect(out).toMatchObject({
      judgment: 'unverified',
      judgment_reason: 'answer_not_contiguous',
      final_answer: null,
    })
    expect(out.events[1].type).toBe('user')
    expect(out.events[0].message_id).toBe(out.events[2].message_id)
    expect(out.events[0].message_id).toMatch(/^<opaque sha256:/)
  })

  // R44 第 5 點：拒絕原因要能從紀錄定位——原本 is_error 缺席與 true 的兩份紀錄一模一樣
  it.each([
    ['is_error 缺席', {}, (e) => !('is_error' in e) && !('is_error_value_type' in e)],
    ['is_error: true', { is_error: true }, (e) => e.is_error === true],
    ['is_error 是字串', { is_error: 'false' }, (e) => e.is_error_value_type === 'string'],
  ])('provider_result_not_success（%s）→ 紀錄的 result 事件看得出來', (_, extra, locate) => {
    const stdout = jsonl(
      {
        type: 'assistant',
        message: { id: 'msg_1', model: PIN, content: [{ type: 'text', text: 'Answer' }] },
        parent_tool_use_id: null,
      },
      { type: 'result', subtype: 'success', result: 'Answer', modelUsage: { [PIN]: {} }, ...extra }
    )
    const out = build(launcherRun('anthropic', stdout))
    expect(out).toMatchObject({
      judgment: 'unverified',
      judgment_reason: 'provider_result_not_success',
    })
    expect(locate(out.events[1])).toBe(true)
  })

  it.each([
    ['result 只有空白', '   ', 'blank'],
    ['result 不是字串', 42, 'number'],
  ])('final_answer_not_found（%s）→ 紀錄的 result_text 看得出來', (_, value, shape) => {
    const stdout = jsonl(
      {
        type: 'assistant',
        message: { id: 'msg_1', model: PIN, content: [{ type: 'text', text: 'Answer' }] },
        parent_tool_use_id: null,
      },
      {
        type: 'result',
        subtype: 'success',
        is_error: false,
        result: value,
        modelUsage: { [PIN]: {} },
      }
    )
    const out = build(launcherRun('anthropic', stdout))
    expect(out.judgment_reason).toBe('final_answer_not_found')
    expect(out.events[1].result_text).toBe(shape)
  })

  it('no_answer_bound_model（只有 subagent 的訊息）→ 紀錄的 chain 看得出來', () => {
    const stdout = jsonl(
      {
        type: 'assistant',
        message: { id: 'msg_sub', model: PIN, content: [{ type: 'text', text: 'Answer' }] },
        parent_tool_use_id: 'toolu_1',
      },
      {
        type: 'result',
        subtype: 'success',
        is_error: false,
        result: 'Answer',
        modelUsage: { [PIN]: {} },
      }
    )
    const out = build(launcherRun('anthropic', stdout))
    expect(out.judgment_reason).toBe('no_answer_bound_model')
    expect(out.events[0].chain).toBe('subagent')
  })

  // Codex R46 第 2 點的反例：同一個 id 的兩段中間夾 system:init
  it('同一則回答的兩段中間夾 system:init → unverified，紀錄看得到那是 init', () => {
    const fragment = (text) => ({
      type: 'assistant',
      message: { id: 'reused-id', model: PIN, content: [{ type: 'text', text }] },
      parent_tool_use_id: null,
    })
    const stdout = jsonl(
      fragment('First '),
      { type: 'system', subtype: 'init', session_id: 'new-session', model: PIN },
      fragment('second'),
      {
        type: 'result',
        subtype: 'success',
        is_error: false,
        result: 'First second',
        modelUsage: { [PIN]: {} },
      }
    )
    const out = build(launcherRun('anthropic', stdout))
    expect(out).toMatchObject({
      judgment: 'unverified',
      judgment_reason: 'answer_not_contiguous',
      final_answer: null,
    })
    expect(out.events[1]).toMatchObject({ type: 'system', subtype: 'init' })
  })

  it('准許的非同步通知在紀錄裡是原名，不是 opaque', () => {
    const stdout = `${CLAUDE_STDOUT}${jsonl({ type: 'system', subtype: 'task_notification' })}`
    const out = build(launcherRun('anthropic', stdout))
    expect(out.judgment).toBe('verified_answer_bound')
    expect(out.events.at(-1)).toMatchObject({ type: 'system', subtype: 'task_notification' })
  })

  // R46 第 3 點：modelUsage 缺席與空物件原本是同一份紀錄
  it.each([
    ['modelUsage 缺席', {}, undefined],
    [
      'modelUsage 是空物件',
      { modelUsage: {} },
      [{ name: 'modelUsage', value_type: 'object', keys: 0 }],
    ],
    [
      'model_usage 是陣列',
      { modelUsage: { [PIN]: {} }, model_usage: [] },
      [
        { name: 'modelUsage', value_type: 'object', keys: 1 },
        { name: 'model_usage', value_type: 'array', keys: null },
      ],
    ],
  ])('%s → 紀錄的 usage_fields 看得出來', (_, usage, expected) => {
    const stdout = jsonl(
      {
        type: 'assistant',
        message: { id: 'msg_1', model: PIN, content: [{ type: 'text', text: 'Answer' }] },
        parent_tool_use_id: null,
      },
      { type: 'result', subtype: 'success', is_error: false, result: 'Answer', ...usage }
    )
    const out = build(launcherRun('anthropic', stdout))
    expect(out.judgment).toBe('unverified')
    expect(out.events[1].usage_fields).toEqual(expected)
  })

  it('正常 pin：receipt 三個 model 與關聯都等於 pin → 維持 verified', () => {
    const out = record('anthropic', CLAUDE_STDOUT)
    expect(out.judgment).toBe('verified_answer_bound')
  })
})

describe('第二道自檢：我們自己保留的欄位（argv、判定詞）若撞到 prompt 或回答也擋', () => {
  it('prompt 的某一行出現在紀錄裡 → 丟錯', () => {
    expect(() =>
      buildProbeRecord({
        provider: 'anthropic',
        model: PIN,
        cliVersion: '9.9.9 (Claude Code)',
        launcher: launcherRun('anthropic', CLAUDE_STDOUT),
        probedAt: '2026-10-01T00:00:00.000Z',
        promptLines: ['verified_answer_bound'],
      })
    ).toThrow(/contain the brief/)
  })

  it('回答全文剛好等於 pin（我們保留的值）→ 丟錯', () => {
    const answer = 'probe-answer-equals-pin'
    expect(() =>
      buildProbeRecord({
        provider: 'openai',
        model: answer,
        cliVersion: 'codex-cli 0.159.2',
        launcher: launcherRun('openai', CODEX_STDOUT.replaceAll(ANSWER, answer)),
        probedAt: '2026-10-01T00:00:00.000Z',
      })
    ).toThrow(/contain the answer text/)
  })

  it('真正送出的 prompt（preamble＋brief）長度 ≥ 8 的每一行都在檢查清單裡', () => {
    for (const line of PROBE_BRIEF.split('\n').filter((l) => l.trim().length >= 8)) {
      expect(PROMPT_LINES).toContain(line.trim())
    }
    expect(PROMPT_LINES.length).toBeGreaterThan(PROBE_BRIEF.split('\n').filter(Boolean).length)
  })
})

describe('parseArgs', () => {
  it('provider、pin、輸出檔都要有', () => {
    expect(parseArgs(['--provider', 'openai', '--model', 'm', '--out', 'r.json'])).toEqual({
      provider: 'openai',
      model: 'm',
      out: 'r.json',
      timeoutSeconds: 300,
    })
    expect(() => parseArgs(['--provider', 'qwen', '--model', 'm', '--out', 'r.json'])).toThrow(
      /anthropic or openai/
    )
    expect(() => parseArgs(['--provider', 'openai', '--out', 'r.json'])).toThrow(
      /--model is required/
    )
    expect(() => parseArgs(['--provider', 'openai', '--model', 'm'])).toThrow(/--out is required/)
    for (const bad of [' m ', 'm\uFEFF', 'm\u00A0']) {
      expect(() => parseArgs(['--provider', 'openai', '--model', bad, '--out', 'r.json'])).toThrow(
        /must be an ASCII model id/
      )
    }
    expect(() =>
      parseArgs(['--provider', 'openai', '--model', 'm', '--out', 'r', '--timeout-seconds', '0'])
    ).toThrow(/positive integer/)
  })
})

// D0：探測必須經 launcher 的 opt-in＋redact 路徑。用假 CLI 把整條跑一次：
// 假 CLI 收到的是 launcher 組出來的 argv，fd 3 的 receipt 由 launcher 叫的 adapter 寫。
describe.each([
  ['anthropic', 'claude', CLAUDE_STDOUT, 'verified_answer_bound'],
  ['openai', 'codex', CODEX_STDOUT, 'unverified'],
  // Codex R14：brief 的非標記行經真 launcher 跑一遍，紀錄裡也不能出現
  [
    'anthropic',
    'claude',
    CLAUDE_STDOUT.replace(
      `"model":"${PIN}","session_id"`,
      `"model":${JSON.stringify(PROBE_BRIEF.split('\n')[1])},"session_id"`
    ),
    'unverified',
  ],
])('runProbe（%s，假 CLI）', (provider, bin, stdout, judgment) => {
  const dirs = []
  afterEach(() => {
    while (dirs.length) rmSync(dirs.pop(), { recursive: true, force: true })
  })

  it('經 launcher 跑、紀錄寫到 --out、一次性目錄在 repo 外且跑完刪掉', () => {
    const box = mkdtempSync(join(tmpdir(), 'identity-probe-test-'))
    dirs.push(box)
    for (const sub of ['bin', 'home', 'tmp', 'fake']) mkdirSync(join(box, sub))
    writeFileSync(join(box, 'fake', 'output'), stdout)
    writeFileSync(
      join(box, 'bin', bin),
      `#!/usr/bin/env bash
if [[ "\${1:-}" == --version ]]; then echo '${bin === 'claude' ? '1.2.3 (Claude Code)' : 'codex-cli 1.2.3'}'; exit 0; fi
printf '%s\\n' "$@" > '${join(box, 'fake', 'args')}'
pwd > '${join(box, 'fake', 'cwd')}'
cat > /dev/null
cat '${join(box, 'fake', 'output')}'
`
    )
    chmodSync(join(box, 'bin', bin), 0o755)
    const out = join(box, 'record', 'probe.json')
    const env = {
      ...process.env,
      // Fake providers test probe wiring here; disk admission has its own suite.
      GC_MIN_GB: '0.001',
      HOME: join(box, 'home'),
      TMPDIR: join(box, 'tmp'),
      PATH: `${join(box, 'bin')}:${dirname(process.execPath)}:/usr/bin:/bin`,
    }
    const result = runProbe({ provider, model: PIN, out, timeoutSeconds: 60 }, { env })
    expect(result.judgment).toBe(judgment)
    for (const line of PROMPT_LINES) expect(readFileSync(out, 'utf8')).not.toContain(line)
    expect(result.cli.version).toBe(bin === 'claude' ? '1.2.3 (Claude Code)' : 'codex-cli 1.2.3')
    expect(result.cli.executable.name).toBe(bin)
    expect(JSON.parse(readFileSync(out, 'utf8'))).toEqual(result)
    const args = readFileSync(join(box, 'fake', 'args'), 'utf8')
    expect(args).toContain(PIN)
    // 一次性目錄在 TMPDIR 底下（repo 外），跑完已刪
    const cwd = readFileSync(join(box, 'fake', 'cwd'), 'utf8').trim()
    expect(cwd.startsWith(join(realpathSync(box), 'tmp'))).toBe(true)
    expect(existsSync(cwd)).toBe(false)
  })
})
