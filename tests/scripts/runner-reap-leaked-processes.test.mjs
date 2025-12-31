// CI 殘留行程回收器的雙側 witness。
//
// 這支 gate 的失效方向**不對稱**，所以兩側的份量也不對稱：
//   - 漏收 = 多一支 orphan 吃 CPU（2026-08-04 實測：一顆核心、40 小時）
//   - 誤殺 = 砍掉 production 的 PM2 行程（agent-bridge / jcv-api / jcv-deploy-webhook）
// 後者嚴重得多，所以「不該殺的必須放過」那組寫得比「該殺的要抓到」更密。
//
// 判定邏輯吃的是 /proc 的內容，測試餵假的 procRoot，不真的起行程也不真的殺。
import { execFileSync, spawnSync } from 'node:child_process'
import { chmodSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'

import { describe, expect, it, vi } from 'vitest'

import {
  isLeakedTestProcess,
  readProcIdentity,
} from '../../scripts/runner-reap-leaked-processes.mjs'

const RUNNER_ROOT = '/home/ci/actions-runner/_work'
const RUN_ID = '30743201699'

/** 造一個假 /proc/<pid>，env 用 NUL 分隔（跟真的一樣） */
const makeProc = (root, pid, { env = {}, cwd = null, cmdline = 'node server.mjs' } = {}) => {
  const dir = path.join(root, String(pid))
  mkdirSync(dir, { recursive: true })
  writeFileSync(dir + '/environ', `${Object.entries(env).map(([k, v]) => `${k}=${v}`).join('\0')}\0`)
  writeFileSync(dir + '/cmdline', `${cmdline.split(' ').join('\0')}\0`)
  if (cwd) {
    const target = path.join(root, `_cwd${pid}`)
    mkdirSync(target, { recursive: true })
    // readlink 要讀得到真實 target，所以建 symlink 再改名指向我們要的字串是不可能的；
    // 改用「target 目錄本身命名成期望路徑」不可行（絕對路徑）。
    // 所以這裡直接放一個指向不存在路徑的 symlink——readlink 仍讀得到字串。
    try { symlinkSync(cwd, dir + '/cwd') } catch { /* 已存在 */ }
    void target
  }
  return dir
}

const withProcRoot = (fn) => {
  const root = mkdtempSync(path.join(tmpdir(), 'fakeproc-'))
  try {
    return fn(root)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
}

describe('isLeakedTestProcess — 該殺的要抓到', () => {
  it('這個 run 的 test 行程、cwd 在 runner 工作區底下 → 判定為殘留', () => {
    const leaked = {
      env: { GITHUB_RUN_ID: RUN_ID, NODE_ENV: 'test', GITHUB_JOB: 'verify-local' },
      cwd: `${RUNNER_ROOT}/portfolio-dashboard/portfolio-dashboard`,
    }
    expect(isLeakedTestProcess(leaked, { runId: RUN_ID, runnerRoot: RUNNER_ROOT })).toBe(true)
  })
})

describe('isLeakedTestProcess — 不該殺的必須放過（誤殺 production 的代價高得多）', () => {
  it('production PM2 行程：cwd 在 /var/www、沒有 GITHUB_RUN_ID → 放過', () => {
    // 2026-08-04 那台 VM 上真的長這樣：PM2 的 agent-bridge cwd=/var/www/app/current
    const prod = { env: { NODE_ENV: 'production', pm_id: '1' }, cwd: '/var/www/app/current' }
    expect(isLeakedTestProcess(prod, { runId: RUN_ID, runnerRoot: RUNNER_ROOT })).toBe(false)
  })

  it('同名的 test 行程但屬於**別的** run → 放過', () => {
    // 兩個 job 併行時，殺錯 run 等於砍掉正在跑的別人
    const other = {
      env: { GITHUB_RUN_ID: '99999999', NODE_ENV: 'test' },
      cwd: `${RUNNER_ROOT}/x`,
    }
    expect(isLeakedTestProcess(other, { runId: RUN_ID, runnerRoot: RUNNER_ROOT })).toBe(false)
  })

  it('有 GITHUB_RUN_ID 但 NODE_ENV 不是 test → 放過', () => {
    const notTest = { env: { GITHUB_RUN_ID: RUN_ID, NODE_ENV: 'production' }, cwd: `${RUNNER_ROOT}/x` }
    expect(isLeakedTestProcess(notTest, { runId: RUN_ID, runnerRoot: RUNNER_ROOT })).toBe(false)
  })

  it('run 與 NODE_ENV 都對，但 cwd 在 runner 工作區**外** → 放過', () => {
    const outside = { env: { GITHUB_RUN_ID: RUN_ID, NODE_ENV: 'test' }, cwd: '/var/www/app/current' }
    expect(isLeakedTestProcess(outside, { runId: RUN_ID, runnerRoot: RUNNER_ROOT })).toBe(false)
  })

  // ⚠️ 這條是 Codex R67 · C2 實測到的洞。舊版用裸 `startsWith`，於是
  // `<root>-evil/other` 的開頭確實是 `<root>`，一個完全不相干的同層目錄
  // 就滿足了「在工作區底下」這一條。誤殺的代價遠高於漏收，所以邊界要收緊。
  it('同層**兄弟**目錄（只是前綴相同）→ 放過', () => {
    const sibling = {
      env: { GITHUB_RUN_ID: RUN_ID, NODE_ENV: 'test' },
      cwd: `${RUNNER_ROOT}-evil/other`,
    }
    expect(isLeakedTestProcess(sibling, { runId: RUN_ID, runnerRoot: RUNNER_ROOT })).toBe(false)
  })

  it('cwd 正好等於 runner root 本身 → 仍算在底下', () => {
    const atRoot = { env: { GITHUB_RUN_ID: RUN_ID, NODE_ENV: 'test' }, cwd: RUNNER_ROOT }
    expect(isLeakedTestProcess(atRoot, { runId: RUN_ID, runnerRoot: RUNNER_ROOT })).toBe(true)
  })

  it('runnerRoot 帶尾斜線時邊界仍然成立', () => {
    const ctx = { runId: RUN_ID, runnerRoot: `${RUNNER_ROOT}/` }
    const inside = { env: { GITHUB_RUN_ID: RUN_ID, NODE_ENV: 'test' }, cwd: `${RUNNER_ROOT}/repo` }
    const sibling = { env: { GITHUB_RUN_ID: RUN_ID, NODE_ENV: 'test' }, cwd: `${RUNNER_ROOT}-evil/x` }
    expect(isLeakedTestProcess(inside, ctx)).toBe(true)
    expect(isLeakedTestProcess(sibling, ctx)).toBe(false)
  })

  it('讀不到 cwd（沒權限）→ 放過，不猜', () => {
    const unknown = { env: { GITHUB_RUN_ID: RUN_ID, NODE_ENV: 'test' }, cwd: null }
    expect(isLeakedTestProcess(unknown, { runId: RUN_ID, runnerRoot: RUNNER_ROOT })).toBe(false)
  })

  it('帶 PM2 標記的一律放過 —— 即使其他條件都成立', () => {
    // 防禦性：PM2 管的東西不碰，不論它的 env 長什麼樣
    const pm2 = {
      env: { GITHUB_RUN_ID: RUN_ID, NODE_ENV: 'test', PM2_HOME: '/home/x/.pm2' },
      cwd: `${RUNNER_ROOT}/x`,
    }
    expect(isLeakedTestProcess(pm2, { runId: RUN_ID, runnerRoot: RUNNER_ROOT })).toBe(false)
  })

  it('沒有 runId context（例如手動執行）→ 一律放過，不做無差別掃描', () => {
    const anything = { env: { GITHUB_RUN_ID: RUN_ID, NODE_ENV: 'test' }, cwd: `${RUNNER_ROOT}/x` }
    expect(isLeakedTestProcess(anything, { runId: '', runnerRoot: RUNNER_ROOT })).toBe(false)
  })
})

describe('readProcIdentity — 解析真實的 /proc 格式', () => {
  it('environ 是 NUL 分隔，要拆得出 key/value', () => {
    withProcRoot((root) => {
      makeProc(root, 4242, {
        env: { GITHUB_RUN_ID: RUN_ID, NODE_ENV: 'test', BRIDGE_PORT: '42415' },
        cwd: `${RUNNER_ROOT}/portfolio-dashboard`,
        cmdline: 'node agent-bridge-standalone/server.mjs',
      })
      const proc = readProcIdentity('4242', { procRoot: root })
      expect(proc).not.toBeNull()
      expect(proc.env.GITHUB_RUN_ID).toBe(RUN_ID)
      expect(proc.env.NODE_ENV).toBe('test')
      expect(proc.env.BRIDGE_PORT).toBe('42415')
      expect(proc.cmdline).toContain('server.mjs')
      expect(proc.cwd).toBe(`${RUNNER_ROOT}/portfolio-dashboard`)
    })
  })

  it('行程不存在 → 回 null，不 throw', () => {
    withProcRoot((root) => {
      expect(readProcIdentity('999999', { procRoot: root })).toBeNull()
    })
  })

  it('端對端：假 /proc 裡混著 production 與洩漏行程，只挑出洩漏那支', () => {
    withProcRoot((root) => {
      makeProc(root, 1001, {
        env: { NODE_ENV: 'production', pm_id: '1' },
        cwd: '/var/www/app/current',
        cmdline: 'node agent-bridge-standalone/server.mjs',
      })
      makeProc(root, 1002, {
        env: { GITHUB_RUN_ID: RUN_ID, NODE_ENV: 'test' },
        cwd: `${RUNNER_ROOT}/portfolio-dashboard`,
        cmdline: 'node agent-bridge-standalone/server.mjs',
      })
      // 兩支 cmdline 完全一樣——這正是為什麼不能用 `pkill -f server.mjs`
      const picked = ['1001', '1002']
        .map((pid) => readProcIdentity(pid, { procRoot: root }))
        .filter((p) => isLeakedTestProcess(p, { runId: RUN_ID, runnerRoot: RUNNER_ROOT }))
      expect(picked.map((p) => p.pid)).toEqual(['1002'])
    })
  })
})

describe('CLI 行為', () => {
  const SCRIPT = path.join(process.cwd(), 'scripts/runner-reap-leaked-processes.mjs')

  it('沒有 run-id 時什麼都不做（身分不明不得動手）', () => {
    const out = execFileSync('node', [SCRIPT, '--run-id', '', '--runner-root', ''], {
      encoding: 'utf8',
    })
    expect(out).toContain('身分不明')
  })

  it('--dry-run 在有候選時只報告不殺', () => {
    withProcRoot((root) => {
      makeProc(root, 2002, {
        env: { GITHUB_RUN_ID: RUN_ID, NODE_ENV: 'test' },
        cwd: `${RUNNER_ROOT}/x`,
      })
      const out = execFileSync(
        'node',
        [SCRIPT, '--run-id', RUN_ID, '--runner-root', RUNNER_ROOT, '--proc-root', root, '--dry-run'],
        { encoding: 'utf8' },
      )
      expect(out).toContain('發現 1 支殘留')
      expect(out).toContain('--dry-run')
    })
  })
})

describe('#1091 — proc 讀取安靜、分類與 fail-safe', () => {
  const ctx = { runId: RUN_ID, runnerRoot: RUNNER_ROOT }
  const testEnv = { GITHUB_RUN_ID: RUN_ID, NODE_ENV: 'test' }
  const SCRIPT = path.join(process.cwd(), 'scripts/runner-reap-leaked-processes.mjs')
  const runCli = (root) => spawnSync(process.execPath, [
    SCRIPT, '--run-id', RUN_ID, '--runner-root', RUNNER_ROOT, '--proc-root', root, '--dry-run',
  ], { encoding: 'utf8' })
  const silently = (fn) => {
    const stderr = vi.spyOn(process.stderr, 'write').mockImplementation(() => true)
    try {
      fn()
      expect(stderr).not.toHaveBeenCalled()
    } finally {
      stderr.mockRestore()
    }
  }

  it('已結束的 pid：回 null，回報 ENOENT，不寫 stderr', () => {
    withProcRoot((root) => silently(() => {
      const onReadError = vi.fn()
      expect(readProcIdentity('999999', { procRoot: root, onReadError })).toBeNull()
      expect(onReadError.mock.calls).toEqual([[{
        file: 'environ', code: 'ENOENT', category: 'ended',
      }]])
    }))
  })

  // root 可讀 000，不能把「有讀到」當作權限拒絕測試通過；未知 uid 也不假設 POSIX 權限。
  it.skipIf(!process.getuid || process.getuid() === 0)('非 root：environ 權限 000 → EACCES、安靜放過', () => {
    withProcRoot((root) => {
      const dir = makeProc(root, 4001, { env: testEnv, cwd: `${RUNNER_ROOT}/x` })
      chmodSync(dir + '/environ', 0)
      try {
        silently(() => {
          const onReadError = vi.fn()
          const proc = readProcIdentity('4001', { procRoot: root, onReadError })
          expect(proc).toBeNull()
          expect(isLeakedTestProcess(proc, ctx)).toBe(false)
          expect(onReadError.mock.calls).toEqual([[{
            file: 'environ', code: 'EACCES', category: 'permission',
          }]])
        })
        const out = runCli(root)
        expect(out.status).toBe(0)
        expect(out.stderr).toBe('')
        expect(out.stdout).toContain('1 個行程身分讀取不完整（沒權限 1、已結束 0、其他錯誤 0）')
      } finally {
        chmodSync(dir + '/environ', 0o600)
      }
    })
  })

  it('可讀假行程：殘留與 production 兩個既有案例的結果不變', () => {
    withProcRoot((root) => silently(() => {
      makeProc(root, 4002, { env: testEnv, cwd: `${RUNNER_ROOT}/portfolio-dashboard`, cmdline: 'node server.mjs' })
      makeProc(root, 4003, { env: { NODE_ENV: 'production', pm_id: '1' }, cwd: '/var/www/app/current' })
      const onReadError = vi.fn()
      const leaked = readProcIdentity('4002', { procRoot: root, onReadError })
      expect(leaked).toEqual({ pid: '4002', env: testEnv, cwd: `${RUNNER_ROOT}/portfolio-dashboard`, cmdline: 'node server.mjs' })
      expect(isLeakedTestProcess(leaked, ctx)).toBe(true)
      const prod = readProcIdentity('4003', { procRoot: root, onReadError })
      expect(prod.env).toEqual({ NODE_ENV: 'production', pm_id: '1' })
      expect(prod.cwd).toBe('/var/www/app/current')
      expect(isLeakedTestProcess(prod, ctx)).toBe(false)
      expect(onReadError).not.toHaveBeenCalled()
    }))
  })

  it('environ／cmdline 以 latin1 保留原始 byte，cwd 不修剪路徑空白', () => {
    withProcRoot((root) => {
      const dir = makeProc(root, 4004, { cwd: `${RUNNER_ROOT}/x ` })
      writeFileSync(dir + '/environ', Buffer.from('VALUE=\xff\0', 'latin1'))
      writeFileSync(dir + '/cmdline', Buffer.from('node\0\xff.mjs\0', 'latin1'))
      const proc = readProcIdentity('4004', { procRoot: root })
      expect(proc.env.VALUE).toBe('\xff')
      expect(proc.cmdline).toBe('node \xff.mjs')
      expect(proc.cwd).toBe(`${RUNNER_ROOT}/x `)
    })
  })

  it('預期的 cwd／cmdline ENOENT 保留未知值；cmdline 不參與四條件判定', () => {
    withProcRoot((root) => silently(() => {
      const dir = makeProc(root, 4005, { env: testEnv })
      rmSync(dir + '/cmdline')
      const onReadError = vi.fn()
      const proc = readProcIdentity('4005', { procRoot: root, onReadError })
      expect(proc.cwd).toBeNull()
      expect(proc.cmdline).toBe('')
      expect(isLeakedTestProcess(proc, ctx)).toBe(false)
      expect(onReadError.mock.calls.map(([failure]) => failure)).toEqual([
        { file: 'cwd', code: 'ENOENT', category: 'ended' },
        { file: 'cmdline', code: 'ENOENT', category: 'ended' },
      ])
      symlinkSync(`${RUNNER_ROOT}/x`, dir + '/cwd')
      expect(isLeakedTestProcess(readProcIdentity('4005', { procRoot: root }), ctx)).toBe(true)
    }))
  })

  it('environ 是目錄：EISDIR 是其他錯誤，回 null、不殺、不逐 pid 印錯', () => {
    withProcRoot((root) => silently(() => {
      const dir = makeProc(root, 4006, { env: testEnv, cwd: `${RUNNER_ROOT}/x` })
      rmSync(dir + '/environ')
      mkdirSync(dir + '/environ')
      const onReadError = vi.fn()
      const proc = readProcIdentity('4006', { procRoot: root, onReadError })
      expect(proc).toBeNull()
      expect(isLeakedTestProcess(proc, ctx)).toBe(false)
      expect(onReadError.mock.calls).toEqual([[{
        file: 'environ', code: 'EISDIR', category: 'other',
      }]])
    }))
  })

  it('cmdline 的非預期錯誤也使整個身分失效，不以完整 env／cwd 照樣殺', () => {
    withProcRoot((root) => silently(() => {
      const dir = makeProc(root, 4007, { env: testEnv, cwd: `${RUNNER_ROOT}/x` })
      rmSync(dir + '/cmdline')
      mkdirSync(dir + '/cmdline')
      const onReadError = vi.fn()
      const proc = readProcIdentity('4007', { procRoot: root, onReadError })
      expect(proc).toBeNull()
      expect(isLeakedTestProcess(proc, ctx)).toBe(false)
      expect(onReadError.mock.calls).toEqual([[{
        file: 'cmdline', code: 'EISDIR', category: 'other',
      }]])
    }))
  })

  it('CLI：已結束／未知 cwd、cmdline 的錯誤安靜，且每個 pid 只計一次', () => {
    withProcRoot((root) => {
      mkdirSync(path.join(root, '4101'))
      const dir = makeProc(root, 4102, { env: testEnv })
      rmSync(dir + '/cmdline')
      mkdirSync(path.join(root, '123abc'))
      const out = runCli(root)
      expect(out.status).toBe(0)
      expect(out.stderr).toBe('')
      expect(out.stdout).toContain('無殘留行程')
      expect(out.stdout.trim().split('\n')).toHaveLength(2)
      expect(out.stdout).toContain('2 個行程身分讀取不完整（沒權限 0、已結束 2、其他錯誤 0）')
    })
  })

  it('CLI：其他錯誤優先分類，錯誤碼彙總僅一行，dry-run 候選照常保留', () => {
    withProcRoot((root) => {
      makeProc(root, 4201, { env: testEnv, cwd: `${RUNNER_ROOT}/x` })
      const one = makeProc(root, 4202, { env: testEnv })
      rmSync(one + '/cmdline')
      const two = makeProc(root, 4203, { env: testEnv })
      rmSync(two + '/cmdline')
      mkdirSync(two + '/cmdline')
      const three = makeProc(root, 4204, { env: testEnv })
      writeFileSync(three + '/cwd', 'not a symlink')
      rmSync(three + '/cmdline')
      mkdirSync(three + '/cmdline')
      const out = runCli(root)
      expect(out.status).toBe(0)
      expect(out.stdout).toContain('發現 1 支殘留')
      expect(out.stdout).toContain('--dry-run：不殺')
      expect(out.stdout.match(/個行程身分讀取不完整/g)).toHaveLength(1)
      expect(out.stdout).toContain('3 個行程身分讀取不完整（沒權限 0、已結束 1、其他錯誤 2）')
      expect(out.stderr.trim().split('\n')).toHaveLength(1)
      expect(out.stderr).toContain('身分讀取異常（EINVAL=1、EISDIR=2）')
      expect(out.stderr).toContain('回收結果不完整')
      expect(out.stderr).not.toMatch(/420[1-4]|cat:|readlink:/)
    })
  })

  it('CLI：非預期錯誤且無候選時也印彙總', () => {
    withProcRoot((root) => {
      const dir = makeProc(root, 4301, { env: testEnv })
      rmSync(dir + '/environ')
      mkdirSync(dir + '/environ')
      const out = runCli(root)
      expect(out.status).toBe(0)
      expect(out.stdout).toContain('無殘留行程')
      expect(out.stdout).toContain('1 個行程身分讀取不完整（沒權限 0、已結束 0、其他錯誤 1）')
      expect(out.stderr.trim().split('\n')).toHaveLength(1)
      expect(out.stderr).toContain('EISDIR=1')
    })
  })

  it('CLI：不能列出 procRoot 時明確警告，不能冒充已驗證乾淨', () => {
    withProcRoot((root) => {
      const out = runCli(path.join(root, 'missing'))
      expect(out.status).toBe(0)
      expect(out.stdout).toContain('0 個行程身分讀取不完整')
      expect(out.stderr.trim().split('\n')).toHaveLength(1)
      expect(out.stderr).toContain('無法列出行程（ENOENT）')
      expect(out.stderr).toContain('未完成掃描')
    })
  })
})
