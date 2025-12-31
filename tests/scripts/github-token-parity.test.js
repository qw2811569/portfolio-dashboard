import { describe, expect, it, vi } from 'vitest'
import {
  ALERT_GATE_ENV,
  GH_TOKEN_PRECEDENCE,
  TARGET_HOST,
  githubChildEnv,
  hostOverrideOf,
  resolveGithubToken,
} from '../../scripts/lib/github-token.mjs'
import { notifyAlert } from '../../scripts/notify-alert.mjs'
import { checkGithubTokenExpiry } from '../../scripts/server-health-report.mjs'

// 2026-08-23。這支檔案的三代演進，每一代都是被複審打掉的：
//
// v1（PR #1011）：lane 收 `GITHUB_TOKEN || GH_TOKEN`，消費者 notify-alert 只讀 `GITHUB_TOKEN`。
//   只設 GH_TOKEN → lane 說 PASS、告警仍 skip。我寫的測試還主動替它背書。
// v2：改成「讀對方原始碼比對 regex」。等價改寫就假紅（我自己改了 notify-alert 之後當場紅），
//   而且漏掉「兩個都設但值不同」——`gh` 優先序是 GH_TOKEN，驗過的那把不是送出去的那把。
// v3（本檔）：複審再指出 v2 的行為測試**用同一支 resolver 產 expected**，等於自證；
//   而且沒有觀察任何真實邊界（health 的 Authorization header、子行程 `gh` 拿到的 env）。
//
// 所以這一版：
//   - expected 來自**手寫的 truth table**，不呼叫 resolver 產生；
//   - 觀察兩個真實邊界：health probe 送出的 Authorization、每一次 execFile 的 `opts.env`；
//   - 不變式收斂成 routing parity，不再宣稱「送得出去」。
//
// **NOT-CLAIMED**：這裡不證明 token 有 Issues write 權限，也不證明 issue 真的建得起來。
// health 只打 `/rate_limit`，那個 endpoint 對 fine-grained token 不需要 permission；
// 真正的 notify 要 issue create／comment。綠燈只保證 presence／authentication／expiry／routing parity。

const NOW = new Date('2026-08-23T00:00:00Z')
const headersWith = (value) => ({
  get: (name) => (name === 'github-authentication-token-expiration' ? value : null),
})

/** 跑健康報告那一格，同時捕捉它送出去的 Authorization。 */
async function runLane(env) {
  const checks = []
  let sentAuthorization = null
  await checkGithubTokenExpiry(checks, {
    fetchImpl: async (_url, opts) => {
      sentAuthorization = opts?.headers?.Authorization ?? null
      return { ok: true, headers: headersWith(null) }
    },
    env,
    now: NOW,
  })
  const probedToken = sentAuthorization ? String(sentAuthorization).replace(/^Bearer /u, '') : null
  return { check: checks[0], probedToken }
}

/**
 * 跑真正的 notifyAlert，捕捉子行程 `gh` 實際拿到的 env。
 * 名稱刻意是 passesTokenGate 而不是 canSend：這只證明沒有因 token gate 而 skip，
 * 不證明 auth、權限或 issue 真的寫得進去。
 */
async function runNotify(env) {
  const seenEnvs = []
  const execFile = vi.fn((_cmd, _args, opts, cb) => {
    seenEnvs.push(opts?.env ?? {})
    cb(null, { stdout: '', stderr: '' })
  })
  const result = await notifyAlert(
    { severity: 'P2', title: 'parity probe', dedupeKey: 'parity-probe' },
    {
      execFile,
      env: { ...env, GITHUB_REPOSITORY: 'qw2811569/portfolio-dashboard' },
      logger: { warn: () => {}, error: () => {} },
      ghPath: '/usr/bin/gh',
    }
  )
  // 2026-08-23 複審抓到：前一版只取 seenEnvs[0]。真正建 issue 的是**後面那一次** execFile
  // （notify-alert 先 `issue list` 再 `issue create`），所以「只讓最後一次用錯 token」
  // 這種 late-stage drift 會全綠。這裡改成把每一次都攤開來驗。
  const tokenOf = (e) => e.GH_TOKEN || e.GITHUB_TOKEN || ''
  return {
    passesTokenGate: result?.reason !== 'missing_github_token',
    callCount: seenEnvs.length,
    childEnvs: seenEnvs,
    childEnv: seenEnvs[0] ?? null,
    // 每一次呼叫用的 token 去重；長度 > 1 就代表中途漂移。
    childTokens: [...new Set(seenEnvs.map(tokenOf))],
    childHosts: [...new Set(seenEnvs.map((e) => e.GH_HOST))],
    childToken: seenEnvs.length ? tokenOf(seenEnvs[0]) : null,
    childHost: seenEnvs.length ? seenEnvs[0].GH_HOST : null,
  }
}

// 手寫 truth table。**刻意不呼叫 resolver**——用 resolver 產 expected 就是自證。
const MATRIX = [
  { name: 'absent', env: {}, lanePass: false, reason: 'missing', gateOpens: false, childToken: null },
  {
    name: 'GH only',
    env: { GH_TOKEN: 'b' },
    lanePass: false,
    reason: 'wrong_env_var',
    gateOpens: false,
    childToken: null,
  },
  {
    name: 'GITHUB only',
    env: { GITHUB_TOKEN: 'a' },
    lanePass: true,
    reason: null,
    gateOpens: true,
    childToken: 'a',
  },
  {
    name: 'both same',
    env: { GITHUB_TOKEN: 'a', GH_TOKEN: 'a' },
    lanePass: true,
    reason: null,
    gateOpens: true,
    childToken: 'a',
  },
  {
    name: 'both different',
    env: { GITHUB_TOKEN: 'a', GH_TOKEN: 'b' },
    lanePass: false,
    laneStatus: 'warn',
    reason: 'conflicting_tokens',
    gateOpens: true,
    childToken: 'a',
  },
  {
    name: 'whitespace only',
    env: { GITHUB_TOKEN: '   ' },
    lanePass: false,
    reason: 'missing',
    gateOpens: false,
    childToken: null,
  },
  {
    name: 'padded value',
    env: { GITHUB_TOKEN: '  a  ' },
    lanePass: true,
    reason: null,
    gateOpens: true,
    childToken: 'a',
  },
  {
    name: 'GH_HOST 換掉',
    env: { GITHUB_TOKEN: 'a', GH_HOST: 'ghe.example.com' },
    lanePass: false,
    laneStatus: 'warn',
    reason: 'unsupported_host',
    gateOpens: true,
    childToken: 'a',
  },
  {
    name: 'enterprise token 也在',
    env: { GITHUB_TOKEN: 'a', GH_ENTERPRISE_TOKEN: 'e' },
    lanePass: true,
    reason: null,
    gateOpens: true,
    childToken: 'a',
  },
]

describe('github token routing parity（expected 來自手寫 truth table）', () => {
  for (const row of MATRIX) {
    it(row.name, async () => {
      const { check, probedToken } = await runLane(row.env)
      const notify = await runNotify(row.env)

      expect({ case: row.name, pass: check.status === 'pass' }).toEqual({
        case: row.name,
        pass: row.lanePass,
      })
      if (row.reason) expect(check.details.reason).toBe(row.reason)
      expect({ case: row.name, gate: notify.passesTokenGate }).toEqual({
        case: row.name,
        gate: row.gateOpens,
      })
      expect({ case: row.name, child: notify.childToken }).toEqual({
        case: row.name,
        child: row.childToken,
      })

      if (row.laneStatus) expect(check.status).toBe(row.laneStatus)

      // **每一次** execFile 都要用同一把 token、同一個 host。只驗第一次會漏掉
      // 「前面 issue list 正確、最後 issue create 用錯」這種 late-stage drift。
      if (notify.callCount > 0) {
        expect(
          notify.childTokens,
          `${row.name}: ${notify.callCount} 次呼叫用了不同 token ${JSON.stringify(notify.childTokens)}`
        ).toHaveLength(1)
        expect(notify.childHosts).toEqual([TARGET_HOST])
      }

      // routing parity：lane 說 PASS 時，它驗過的那把必須 byte-exact 等於子行程會用的那把。
      if (check.status === 'pass') {
        expect(probedToken, `${row.name}: lane PASS 卻沒送 Authorization`).toBeTruthy()
        for (const [index, env] of notify.childEnvs.entries()) {
          const used = env.GH_TOKEN || env.GITHUB_TOKEN || ''
          expect(used, `${row.name}: 第 ${index + 1} 次呼叫 token=${used} ≠ probed=${probedToken}`).toBe(
            probedToken
          )
          expect(env.GH_HOST).toBe(TARGET_HOST)
        }
      }
    })
  }

  it('子行程一律被 pin 在 github.com，且 enterprise 變數被清空', async () => {
    const notify = await runNotify({
      GITHUB_TOKEN: 'a',
      GH_HOST: 'ghe.example.com',
      GH_ENTERPRISE_TOKEN: 'e',
    })
    expect(notify.childHost).toBe(TARGET_HOST)
    expect(notify.childEnv.GH_ENTERPRISE_TOKEN).toBe('')
    expect(notify.childEnv.GITHUB_ENTERPRISE_TOKEN).toBe('')
  })

  it('子行程的兩個 token 變數同值 —— precedence 沒有分裂空間', async () => {
    const notify = await runNotify({ GITHUB_TOKEN: '  a  ', GH_TOKEN: 'b' })
    expect(notify.childEnv.GH_TOKEN).toBe(notify.childEnv.GITHUB_TOKEN)
    expect(notify.childEnv.GH_TOKEN).toBe('a') // trimmed，與 health 驗的那把 byte-exact 相同
  })
})

describe('resolver 單元語意', () => {
  // effective 是「child 實際會用的」= gate（因為 githubChildEnv 把兩個變數統一）。
  // rawWinner 是「不 canonicalize 的話 gh 會挑誰」，只用來解釋 operator 的誤會。
  // 前一版把 effective 定義成 rawWinner，於是 canonicalization 上線後它就在說謊。
  it('effective 是 child 真的會用的那把；rawWinner 才是 raw precedence 贏家', () => {
    expect(ALERT_GATE_ENV).toBe('GITHUB_TOKEN')
    expect(GH_TOKEN_PRECEDENCE[0]).toBe('GH_TOKEN')
    expect(resolveGithubToken({ GITHUB_TOKEN: 'a', GH_TOKEN: 'b' })).toMatchObject({
      gate: 'a',
      effective: 'a',
      rawWinner: 'b',
      rawWinnerSource: 'GH_TOKEN',
      conflict: true,
    })
  })

  it('effective 恆等於 child env 實際帶的那把（模型不得與 canonicalization 分家）', () => {
    for (const env of [
      { GITHUB_TOKEN: 'a' },
      { GITHUB_TOKEN: 'a', GH_TOKEN: 'b' },
      { GITHUB_TOKEN: '  a  ', GH_TOKEN: 'b' },
      { GH_TOKEN: 'b' },
    ]) {
      const child = githubChildEnv(env)
      expect(resolveGithubToken(env).effective).toBe(child.GH_TOKEN)
      expect(child.GH_TOKEN).toBe(child.GITHUB_TOKEN)
    }
  })

  it('githubChildEnv 兩個 token 同值且 host pin', () => {
    expect(githubChildEnv({ GITHUB_TOKEN: ' a ' })).toEqual({
      GH_HOST: TARGET_HOST,
      GITHUB_TOKEN: 'a',
      GH_TOKEN: 'a',
      GH_ENTERPRISE_TOKEN: '',
      GITHUB_ENTERPRISE_TOKEN: '',
    })
  })

  it('hostOverrideOf 只在 host 被換掉時回值', () => {
    expect(hostOverrideOf({})).toBeNull()
    expect(hostOverrideOf({ GH_HOST: TARGET_HOST })).toBeNull()
    expect(hostOverrideOf({ GH_HOST: 'ghe.example.com' })).toBe('ghe.example.com')
  })
})
