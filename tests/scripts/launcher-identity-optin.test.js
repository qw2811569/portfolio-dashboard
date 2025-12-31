import { spawn, spawnSync } from 'node:child_process'
import {
  chmodSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { buildIdentityReceipt } from '../../scripts/lib/provider-identity-from-output.mjs'

// S2a（.tmp/model-handoff-reopen/discussion.md R9 C、R12 簽字）：launcher 的身分 opt-in 入口。
// 假 CLI 只記 argv／stdin、吐事先寫好的結構化輸出，不碰真 provider、網路或憑證。

const ROOT = process.cwd()
const ADAPTER = join(ROOT, 'scripts/lib/provider-identity-from-output.mjs')
const PIN = 'model-a'
const SECRET = `sk-ant-${'x'.repeat(24)}`
const boxes = []

afterEach(() => {
  while (boxes.length) rmSync(boxes.pop(), { recursive: true, force: true })
})

const jsonl = (...events) => `${events.map((event) => JSON.stringify(event)).join('\n')}\n`
const CLAUDE_OK = jsonl(
  { type: 'system', subtype: 'init', model: PIN },
  {
    type: 'assistant',
    message: { id: 'msg_1', model: PIN, content: [{ type: 'text', text: `OK ${SECRET}` }] },
    parent_tool_use_id: null,
  },
  {
    type: 'result',
    subtype: 'success',
    is_error: false,
    result: `OK ${SECRET}`,
    modelUsage: { [PIN]: {} },
  }
)
const CODEX_OK = jsonl(
  { type: 'thread.started', thread_id: 't1' },
  { type: 'turn.started' },
  { type: 'item.completed', item: { id: 'i1', type: 'agent_message', text: 'OK' } },
  { type: 'turn.completed', usage: { output_tokens: 1 } }
)

/** 假 CLI：記 argv 與 stdin；可選擇試寫 fd 3、睡一段、用指定 exit code 結束 */
const FAKE_CLI = `#!/usr/bin/env bash
printf '%s\\n' "$@" > "$FAKE_DIR/args"
cat > "$FAKE_DIR/stdin"
if [[ -n "\${FAKE_FORGE:-}" ]]; then
  if { printf '%s\\n' '{"schema_version":2,"model_verified":true,"forged":true}' >&3; } 2>/dev/null; then
    echo wrote > "$FAKE_DIR/forge"
  else
    echo blocked > "$FAKE_DIR/forge"
  fi
fi
if [[ -n "\${FAKE_SLEEP:-}" ]]; then
  touch "$FAKE_DIR/started"
  sleep "$FAKE_SLEEP"
fi
cat "$FAKE_DIR/output"
printf 'fake stderr ${SECRET}\\n' >&2
exit "\${FAKE_RC:-0}"
`

function box(agent, output) {
  const dir = mkdtempSync(join(tmpdir(), `launcher-identity-${agent}-`))
  boxes.push(dir)
  for (const sub of ['bin', 'home', 'tmp', 'fake', 'workspace', 'exec']) mkdirSync(join(dir, sub))
  writeFileSync(join(dir, 'bin', agent), FAKE_CLI)
  chmodSync(join(dir, 'bin', agent), 0o755)
  // 一般路徑會跑 ai-status.sh → python3 寫 repo 的 docs/status；測試裡換成什麼都不做
  writeFileSync(join(dir, 'bin', 'python3'), '#!/bin/sh\nexit 0\n')
  chmodSync(join(dir, 'bin', 'python3'), 0o755)
  writeFileSync(join(dir, 'fake', 'output'), output)
  writeFileSync(join(dir, 'brief.md'), 'probe brief\n')
  return dir
}

function identityEnv(agent, dir, overrides = {}) {
  const pinVar = agent === 'claude' ? 'CLAUDE_MODEL' : 'CODEX_MODEL'
  return {
    MODEL_HANDOFF_IDENTITY_FD: '3',
    MODEL_HANDOFF_IDENTITY_ADAPTER: ADAPTER,
    MODEL_HANDOFF_EXPECTED_MODEL: PIN,
    [pinVar]: PIN,
    MODEL_HANDOFF_EXECUTION_ROOT: join(dir, 'exec'),
    MODEL_HANDOFF_WORKSPACE_ROOT: join(dir, 'workspace'),
    MODEL_HANDOFF_RUNTIME_ROOT: ROOT,
    ...overrides,
  }
}

const INHERITED =
  /^(MODEL_HANDOFF_|FAKE_|CLAUDE_MODEL$|CODEX_MODEL$|CODEX_KEEP_SESSION$|CODEX_LAST_MESSAGE$)/

function baseEnv(dir, extra) {
  const env = Object.fromEntries(
    Object.entries(process.env).filter(([key]) => !INHERITED.test(key))
  )
  Object.assign(env, {
    // Fake providers test identity here; disk admission has its own suite.
    GC_MIN_GB: '0.001',
    HOME: join(dir, 'home'),
    TMPDIR: join(dir, 'tmp'),
    PATH: `${join(dir, 'bin')}:${dirname(process.execPath)}:/usr/bin:/bin`,
    FAKE_DIR: join(dir, 'fake'),
    ...extra,
  })
  for (const [key, value] of Object.entries(env)) if (value === undefined) delete env[key]
  return env
}

/**
 * launcher 與它用到的檔複製一份，少掉 `without` 那一個（預設是資料誠實 preamble：compose 會 fail-closed、
 * return 3）。複製成真實檔而不是 symlink，launcher 從自己的位置找 lib 時才會讀到這一份。
 */
function runtimeWithout(dir, without = 'lib/agent-data-integrity-preamble.md') {
  const runtime = join(dir, 'runtime')
  mkdirSync(join(runtime, 'scripts', 'lib'), { recursive: true })
  for (const file of [
    'launch-claude.sh',
    'launch-codex.sh',
    'launch-preflight.sh',
    'ai-git-identity.sh',
    'redact-secrets-stream.sh',
    'lib/agent-data-integrity-preamble.md',
    'lib/compose-agent-brief.sh',
    'lib/launcher-deny-intent.sh',
    'lib/model-handoff-identity.sh',
    'lib/resolve-bridge-url.sh',
  ]) {
    if (file !== without) copyFileSync(join(ROOT, 'scripts', file), join(runtime, 'scripts', file))
  }
  return runtime
}
const runtimeWithoutPreamble = (dir) => runtimeWithout(dir)

function launch(agent, dir, extra, { args, fd3 = 'pipe', root = ROOT } = {}) {
  const result = spawnSync(
    'bash',
    [join(root, `scripts/launch-${agent}.sh`), ...(args ?? ['--local', join(dir, 'brief.md')])],
    { cwd: dir, encoding: 'utf8', env: baseEnv(dir, extra), stdio: ['ignore', 'pipe', 'pipe', fd3] }
  )
  const argsFile = join(dir, 'fake', 'args')
  return {
    code: result.status,
    stdout: result.stdout ?? '',
    stderr: result.stderr ?? '',
    fd3: result.output?.[3] ?? '',
    argv: existsSync(argsFile) ? readFileSync(argsFile, 'utf8').trim().split('\n') : null,
    leftovers: readdirSync(join(dir, 'tmp')).filter((name) => name.includes('-handoff.')),
  }
}

const receiptOf = (run) => {
  const lines = run.fd3.trim().split('\n').filter(Boolean)
  expect(lines, 'fd 3 應該剛好一行 receipt').toHaveLength(1)
  return JSON.parse(lines[0])
}

describe.each([
  ['claude', CLAUDE_OK],
  ['codex', CODEX_OK],
])('launch-%s · identity opt-in', (agent, output) => {
  const pinVar = agent === 'claude' ? 'CLAUDE_MODEL' : 'CODEX_MODEL'

  it('設定完整 → 跑 provider，fd 3 收到 adapter 寫的那一行 receipt', () => {
    const dir = box(agent, output)
    const run = launch(agent, dir, identityEnv(agent, dir))
    expect(run.code).toBe(0)
    expect(run.argv).not.toBeNull()
    const receipt = receiptOf(run)
    expect(receipt).toMatchObject({
      schema_version: 3,
      source: 'provider_structured_output',
      expected_model: PIN,
    })
    // Claude 的假輸出有綁定最後回答的 model；Codex 的欄位語義未證實，一律 unverified
    expect(receipt.model_verified).toBe(agent === 'claude')
    expect(run.stderr).toContain(`launch-${agent}: identity adapter exit 0`)
    expect(run.stderr).toMatch(
      new RegExp(`launch-${agent}: identity handoff provider=\\S+/${agent} argv=`)
    )
    expect(run.leftovers).toEqual([])
  })

  // Codex R34：opt-in 下的診斷參數原本先 exec provider（Claude）或直接走一般 codex exec（Codex）
  it.each([
    ['--help', 'FD 是空字串', { MODEL_HANDOFF_IDENTITY_FD: '' }],
    ['--version', 'FD 是空字串', { MODEL_HANDOFF_IDENTITY_FD: '' }],
    ['-h', '設定完整', {}],
    ['-v', '設定完整', {}],
  ])('opt-in 時帶 %s（%s）→ exit 2、provider 沒有啟動', (flag, _, overrides) => {
    const dir = box(agent, output)
    const run = launch(agent, dir, identityEnv(agent, dir, overrides), { args: ['--local', flag] })
    expect(run.code).toBe(2)
    expect(run.argv).toBeNull()
    expect(run.fd3).toBe('')
    expect(run.stderr).toContain(`launch-${agent}: identity handoff 不支援 ${flag}`)
  })

  it('對照組：沒有 opt-in 時 --help 照常交給 provider', () => {
    const dir = box(agent, output)
    const run = launch(agent, dir, {}, { args: ['--local', '--help'] })
    expect(run.argv).toContain('--help')
  })

  // Codex R36：診斷參數排在 brief 後面時，Claude 曾把整串當 inline brief、provider 照跑
  it.each(['--help', '--version', '-h', '-v'])(
    'opt-in 時 brief 後面多一個 %s → exit 2、provider 沒有啟動',
    (flag) => {
      const dir = box(agent, output)
      const run = launch(agent, dir, identityEnv(agent, dir), {
        args: ['--local', join(dir, 'brief.md'), flag],
      })
      expect(run.code).toBe(2)
      expect(run.argv).toBeNull()
      expect(run.fd3).toBe('')
      expect(run.stderr).toContain(`launch-${agent}: identity handoff 只支援單一可讀的 brief 檔`)
    }
  )

  it.each([
    ['inline 文字', ['--local', 'inline brief text']],
    ['沒有 brief', ['--local']],
  ])('opt-in 時 %s → exit 2：兩支 launcher 都只收單一可讀的 brief 檔', (_, args) => {
    const dir = box(agent, output)
    const run = launch(agent, dir, identityEnv(agent, dir), { args })
    expect(run.code).toBe(2)
    expect(run.argv).toBeNull()
    expect(run.stderr).toContain(`launch-${agent}: identity handoff 只支援單一可讀的 brief 檔`)
  })

  // Codex R24：組 brief 原本跟 provider 在同一條 pipeline 同時跑，組不起來時 provider 已經啟動
  it('brief 組不起來（preamble 缺檔）→ provider 沒有啟動、fd 3 空、exit 3', () => {
    const dir = box(agent, output)
    const runtime = runtimeWithoutPreamble(dir)
    expect(existsSync(join(runtime, 'scripts', 'lib', 'agent-data-integrity-preamble.md'))).toBe(
      false
    )
    const run = launch(
      agent,
      dir,
      identityEnv(agent, dir, { MODEL_HANDOFF_RUNTIME_ROOT: runtime }),
      { root: runtime }
    )
    expect(run.code).toBe(3)
    expect(run.argv).toBeNull()
    expect(existsSync(join(dir, 'fake', 'stdin'))).toBe(false)
    expect(run.fd3).toBe('')
    expect(run.stderr).toContain('資料誠實 preamble 缺檔')
    expect(run.stderr).toContain(`launch-${agent}: brief 組不起來；provider 沒有啟動`)
    expect(run.stderr).not.toContain('identity handoff provider=')
    expect(run.leftovers).toEqual([])
  })

  // Codex R26：redact 在 provider 結束後才用到，缺檔要在啟動前就擋下
  it('redact 腳本缺檔 → provider 沒有啟動、fd 3 空、exit 2', () => {
    const dir = box(agent, output)
    const runtime = runtimeWithout(dir, 'redact-secrets-stream.sh')
    const run = launch(
      agent,
      dir,
      identityEnv(agent, dir, { MODEL_HANDOFF_RUNTIME_ROOT: runtime }),
      { root: runtime }
    )
    expect(run.code).toBe(2)
    expect(run.argv).toBeNull()
    expect(run.fd3).toBe('')
    expect(run.stderr).toContain(`launch-${agent}: 讀不到 redact 腳本`)
    expect(run.leftovers).toEqual([])
  })

  it('對照組：同一份複製的 runtime 補回 preamble → 照常啟動 provider', () => {
    const dir = box(agent, output)
    const runtime = runtimeWithoutPreamble(dir)
    copyFileSync(
      join(ROOT, 'scripts', 'lib', 'agent-data-integrity-preamble.md'),
      join(runtime, 'scripts', 'lib', 'agent-data-integrity-preamble.md')
    )
    const run = launch(
      agent,
      dir,
      identityEnv(agent, dir, { MODEL_HANDOFF_RUNTIME_ROOT: runtime }),
      { root: runtime }
    )
    expect(run.code).toBe(0)
    expect(run.argv).not.toBeNull()
    expect(readFileSync(join(dir, 'fake', 'stdin'), 'utf8')).toContain('probe brief')
    expect(receiptOf(run).expected_model).toBe(PIN)
  })

  // Codex R30：adapter 讀原始輸出時，redact 改到的欄位讓讀紀錄的一方重算不出同一份 receipt
  it('fd 3 那一行逐 byte 等於「拿 runner 收到的 stdout 重算」——adapter 讀的是同一份 redact 過的 bytes', () => {
    // 兩邊的回答都帶金鑰：adapter 若讀原始輸出，回答的 hash 就跟 redact 過的 stdout 不同
    const withSecret = output.replace('"text":"OK"', `"text":"OK ${SECRET}"`)
    expect(withSecret).toContain(SECRET)
    const dir = box(agent, withSecret)
    const run = launch(agent, dir, identityEnv(agent, dir))
    expect(run.code).toBe(0)
    expect(run.stdout).not.toContain(SECRET)
    const provider = agent === 'claude' ? 'anthropic' : 'openai'
    expect(run.fd3.trim()).toBe(
      JSON.stringify(buildIdentityReceipt({ provider, raw: run.stdout, expectedModel: PIN }))
    )
  })

  it('transcript 與 stderr 都經過 redact；receipt 不含回答全文', () => {
    const dir = box(agent, output)
    const run = launch(agent, dir, identityEnv(agent, dir))
    expect(run.stdout + run.stderr).not.toContain(SECRET)
    expect(run.stderr).toContain('<REDACTED-anthropic>')
    expect(run.fd3).not.toContain('OK ')
  })

  it.each([
    [
      'adapter 不存在',
      { MODEL_HANDOFF_IDENTITY_ADAPTER: '/nonexistent/adapter.mjs' },
      /讀不到 MODEL_HANDOFF_IDENTITY_ADAPTER/,
    ],
    [
      'adapter 變數沒設',
      { MODEL_HANDOFF_IDENTITY_ADAPTER: undefined },
      /讀不到 MODEL_HANDOFF_IDENTITY_ADAPTER/,
    ],
    [
      '沒有 expected model',
      { MODEL_HANDOFF_EXPECTED_MODEL: undefined },
      /需要 MODEL_HANDOFF_EXPECTED_MODEL/,
    ],
    ['沒有 model pin', { [pinVar]: undefined }, new RegExp(`${pinVar} 必須等於`)],
    ['pin 與 expected 不同', { [pinVar]: 'model-b' }, new RegExp(`${pinVar} 必須等於`)],
    ['fd 不是 3', { MODEL_HANDOFF_IDENTITY_FD: '4' }, /只支援 3/],
    [
      'pin 帶空白（兩邊一樣）',
      { MODEL_HANDOFF_EXPECTED_MODEL: ` ${PIN} `, [pinVar]: ` ${PIN} ` },
      /必須是 ASCII model id/,
    ],
    // Codex R22：bash 的 [[:space:]] 不算 U+FEFF，JS 的 \s 算——三處改用同一條允許清單
    [
      'pin 後面接 U+FEFF（兩邊一樣）',
      { MODEL_HANDOFF_EXPECTED_MODEL: `${PIN}\uFEFF`, [pinVar]: `${PIN}\uFEFF` },
      /必須是 ASCII model id/,
    ],
    // Codex R14 反例：變數設成空字串、adapter 也缺——舊判準把它當成沒 opt-in，provider 照跑
    [
      'fd 設成空字串（adapter 也缺）',
      { MODEL_HANDOFF_IDENTITY_FD: '', MODEL_HANDOFF_IDENTITY_ADAPTER: undefined },
      /只支援 3/,
    ],
  ])('%s → exit 2，provider 沒被啟動、fd 3 沒東西', (_, overrides, message) => {
    const dir = box(agent, output)
    const run = launch(agent, dir, identityEnv(agent, dir, overrides))
    expect(run.code).toBe(2)
    expect(run.stderr).toMatch(message)
    expect(run.argv).toBeNull()
    expect(run.fd3).toBe('')
  })

  it('fd 3 根本沒開 → exit 2，provider 沒被啟動', () => {
    const dir = box(agent, output)
    const run = launch(agent, dir, identityEnv(agent, dir), { fd3: 'ignore' })
    expect(run.code).toBe(2)
    expect(run.stderr).toMatch(/fd 3 沒有開著/)
    expect(run.argv).toBeNull()
  })

  it('--remote-vm 不支援身分 handoff → exit 2', () => {
    const dir = box(agent, output)
    const run = launch(agent, dir, identityEnv(agent, dir), {
      args: ['--remote-vm', join(dir, 'brief.md')],
    })
    expect(run.code).toBe(2)
    expect(run.stderr).toMatch(/identity handoff requires --local/)
    expect(run.argv).toBeNull()
  })

  it('provider 想直接寫 fd 3 偽造 receipt → 寫不進去，fd 3 只有 adapter 那一行', () => {
    const dir = box(agent, output)
    const run = launch(agent, dir, identityEnv(agent, dir, { FAKE_FORGE: '1' }))
    expect(readFileSync(join(dir, 'fake', 'forge'), 'utf8').trim()).toBe('blocked')
    expect(run.fd3).not.toContain('forged')
    expect(receiptOf(run).source).toBe('provider_structured_output')
  })

  it('provider 失敗 → 傳回它的 exit code，不寫 receipt、不跑 adapter', () => {
    const dir = box(agent, output)
    const run = launch(agent, dir, identityEnv(agent, dir, { FAKE_RC: '7' }))
    expect(run.code).toBe(7)
    expect(run.fd3).toBe('')
    expect(run.stderr).not.toContain('identity adapter exit')
    expect(run.leftovers).toEqual([])
  })

  it('provider 還在跑時整組被 TERM（supervisor 逾時）→ 不寫 receipt、暫存目錄清掉', async () => {
    const dir = box(agent, output)
    const child = spawn(
      'bash',
      [join(ROOT, `scripts/launch-${agent}.sh`), '--local', join(dir, 'brief.md')],
      {
        cwd: dir,
        env: baseEnv(dir, identityEnv(agent, dir, { FAKE_SLEEP: '30' })),
        stdio: ['ignore', 'pipe', 'pipe', 'pipe'],
        detached: true,
      }
    )
    let fd3 = ''
    child.stdio[3].on('data', (chunk) => (fd3 += chunk))
    const exited = new Promise((resolve) =>
      child.on('close', (code, signal) => resolve({ code, signal }))
    )
    const started = join(dir, 'fake', 'started')
    for (let i = 0; i < 100 && !existsSync(started); i++)
      await new Promise((r) => setTimeout(r, 50))
    expect(existsSync(started), '假 provider 沒有啟動').toBe(true)
    process.kill(-child.pid, 'SIGTERM')
    const { code } = await exited
    expect(code).not.toBe(0)
    let leftovers = []
    for (let i = 0; i < 40; i++) {
      leftovers = readdirSync(join(dir, 'tmp')).filter((name) => name.includes('-handoff.'))
      if (!leftovers.length) break
      await new Promise((r) => setTimeout(r, 50))
    }
    expect(leftovers).toEqual([])
    expect(fd3).toBe('')
  })
})

describe('launch-claude · 參數與分級', () => {
  it('opt-in 用 stream-json＋verbose、明確帶 pin；一般路徑不變', () => {
    const dir = box('claude', CLAUDE_OK)
    const optIn = launch('claude', dir, identityEnv('claude', dir))
    expect(optIn.argv).toEqual([
      '--print',
      '--model',
      PIN,
      '--safe-mode',
      '--permission-mode',
      'bypassPermissions',
      '--no-session-persistence',
      '--output-format',
      'stream-json',
      '--verbose',
    ])
    const plainDir = box('claude', 'plain text\n')
    const plain = launch('claude', plainDir, {})
    expect(plain.code).toBe(0)
    expect(plain.argv).toEqual([
      '--print',
      '--permission-mode',
      'bypassPermissions',
      '--no-session-persistence',
    ])
    expect(plain.fd3).toBe('')
  })

  it('最後回答的 model 不是 pin → receipt 寫 unverified（provider 本身成功，exit 0）', () => {
    const dir = box('claude', CLAUDE_OK.replaceAll(PIN, 'model-b'))
    const run = launch('claude', dir, identityEnv('claude', dir))
    expect(run.code).toBe(0)
    expect(receiptOf(run)).toMatchObject({
      model_verified: false,
      unverified_reason: 'expected_model_mismatch',
    })
  })

  it('只有 modelUsage 的 json 輸出 → receipt 寫 unverified', () => {
    const dir = box(
      'claude',
      `${JSON.stringify({ type: 'result', subtype: 'success', is_error: false, result: 'OK', modelUsage: { [PIN]: {} } })}\n`
    )
    const run = launch('claude', dir, identityEnv('claude', dir))
    expect(receiptOf(run)).toMatchObject({
      model_verified: false,
      unverified_reason: 'no_answer_bound_model',
    })
  })

  it('--interactive 拒絕身分 handoff：入口閘 exit 2，provider 沒有啟動（Codex R34）', () => {
    const dir = box('claude', CLAUDE_OK)
    const run = launch('claude', dir, identityEnv('claude', dir), {
      args: ['--local', '--interactive', join(dir, 'brief.md')],
    })
    expect(run.code).toBe(2)
    expect(run.stderr).toContain('launch-claude: identity handoff 不支援 --interactive')
    expect(run.argv).toBeNull()
  })
})

describe('launch-codex · 參數與入口', () => {
  const EXPECTED_ARGV = (dir, effort = 'high') => [
    'exec',
    '--model',
    PIN,
    // #1238 的派工推理強度也套到 opt-in；model 只有身分 pin 一個（S2a R55）
    '-c',
    `model_reasoning_effort="${effort}"`,
    '--dangerously-bypass-approvals-and-sandbox',
    '--skip-git-repo-check',
    '--ephemeral',
    '--ignore-user-config',
    '--ignore-rules',
    '-C',
    join(dir, 'exec'),
    '--add-dir',
    join(dir, 'workspace'),
    '--json',
  ]

  it('opt-in 的 argv：pin、session 不落地、執行目錄與 workspace、JSONL', () => {
    const dir = box('codex', CODEX_OK)
    const run = launch('codex', dir, identityEnv('codex', dir))
    expect(run.argv).toEqual([...EXPECTED_ARGV(dir), '-'])
    expect(readFileSync(join(dir, 'fake', 'stdin'), 'utf8')).toContain('probe brief')
  })

  it.each([
    ['空值 → 預設 high', { CODEX_DISPATCH_REASONING_EFFORT: '' }, 'high'],
    ['明寫 medium → medium', { CODEX_DISPATCH_REASONING_EFFORT: 'medium' }, 'medium'],
    [
      '明寫另一個派工 model：model 仍只有身分 pin，effort 照樣送',
      { CODEX_DISPATCH_MODEL: 'other-model', CODEX_DISPATCH_REASONING_EFFORT: 'medium' },
      'medium',
    ],
  ])('opt-in 的推理強度跟一般派工同一份：%s（S2a R55）', (_label, overrides, effort) => {
    const dir = box('codex', CODEX_OK)
    const run = launch('codex', dir, identityEnv('codex', dir, overrides))
    expect(run.argv).toEqual([...EXPECTED_ARGV(dir, effort), '-'])
    expect(run.argv).not.toContain('other-model')
    expect(run.argv.filter((arg) => arg === '--model' || arg === '-m')).toEqual(['--model'])
  })

  it('CODEX_KEEP_SESSION=1 在 opt-in 不生效；CODEX_LAST_MESSAGE 照樣帶 -o', () => {
    const dir = box('codex', CODEX_OK)
    const last = join(dir, 'last.md')
    const run = launch(
      'codex',
      dir,
      identityEnv('codex', dir, { CODEX_KEEP_SESSION: '1', CODEX_LAST_MESSAGE: last })
    )
    expect(run.argv).toEqual([...EXPECTED_ARGV(dir), '-o', last, '-'])
  })

  it.each([
    [
      '執行目錄不存在',
      { MODEL_HANDOFF_EXECUTION_ROOT: '/nonexistent/exec' },
      /MODEL_HANDOFF_EXECUTION_ROOT/,
    ],
    ['workspace 沒設', { MODEL_HANDOFF_WORKSPACE_ROOT: undefined }, /MODEL_HANDOFF_WORKSPACE_ROOT/],
  ])('%s → exit 2，provider 沒被啟動', (_, overrides, message) => {
    const dir = box('codex', CODEX_OK)
    const run = launch('codex', dir, identityEnv('codex', dir, overrides))
    expect(run.code).toBe(2)
    expect(run.stderr).toMatch(message)
    expect(run.argv).toBeNull()
  })

  it('不是 brief 檔（inline 文字）→ exit 2，provider 沒被啟動', () => {
    const dir = box('codex', CODEX_OK)
    const run = launch('codex', dir, identityEnv('codex', dir), {
      args: ['--local', 'inline brief'],
    })
    expect(run.code).toBe(2)
    expect(run.stderr).toMatch(/只支援單一可讀的 brief 檔/)
    expect(run.argv).toBeNull()
  })

  it('一般路徑跟 main 一樣：model／effort 照 #1238 固定，沒有身分旗標（--model、--json、--ignore-user-config），預設 --ephemeral', () => {
    const dir = box('codex', 'plain\n')
    const run = launch('codex', dir, {})
    expect(run.code).toBe(0)
    // `-m`／`-c` 是 #1238 的派工固定值（不是 S2a 的身分 pin）；S2a 只在 opt-in 時另組 argv
    expect(run.argv).toEqual([
      'exec',
      '--dangerously-bypass-approvals-and-sandbox',
      '--skip-git-repo-check',
      '-m',
      'gpt-6.1-sol',
      '-c',
      'model_reasoning_effort="high"',
      '--ephemeral',
      '-',
    ])
    expect(run.fd3).toBe('')
  })
})
