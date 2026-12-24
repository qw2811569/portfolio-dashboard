// @ts-check
// #35：ci-dev-server 的判定表（設計 .tmp/ci-dev-server-cleanup/discussion.md R1–R8）。
// /proc、kill、時鐘、spawn、readiness 全部注入；這層證分類與收據，不冒稱 Linux runner 實測。
import { execFileSync, spawn as nodeSpawn } from 'node:child_process'
import { EventEmitter } from 'node:events'
import fs from 'node:fs'
import http from 'node:http'
import net from 'node:net'
import os from 'node:os'
import path from 'node:path'
import { performance } from 'node:perf_hooks'
import { afterEach, describe, expect, it, vi } from 'vitest'
import YAML from 'yaml'
import {
  DeadlinePassed,
  OWNER_ENV,
  SCANS,
  STATE_FILE,
  countListeners,
  groupMembers,
  parseEnviron,
  parseStat,
  probeOnce,
  realSys,
  rollback,
  start,
  stop,
  stuckIo,
  within,
} from '../../scripts/ci-dev-server.mjs'

const JOB = { GITHUB_RUN_ID: '42', GITHUB_RUN_ATTEMPT: '1', GITHUB_JOB: 'verify-local' }
const TEST_PORT = 3002
const NONCE = '11111111-2222-4333-8444-555555555555'
const TCP_HEADER =
  '  sl  local_address rem_address   st tx_queue rx_queue tr tm->when retrnsmt   uid  timeout inode'
// /proc/net/tcp6 的表頭跟 tcp 不一樣（remote_address）——單元測試原本兩邊都用 tcp 的，Linux fixture 才抓到
const TCP6_HEADER =
  '  sl  local_address                         remote_address                        st tx_queue rx_queue tr tm->when retrnsmt   uid  timeout inode'
const tcpRow = (/** @type {string} */ local, /** @type {string} */ st, inode = 1) =>
  `   0: ${local} 00000000:0000 ${st} 00000000:00000000 00:00000000 00000000  1000        0 ${inode} 1`
const LISTEN_V4 = tcpRow('0100007F:0BBA', '0A') // 127.0.0.1:3002 LISTEN
const LISTEN_V6 = tcpRow('00000000000000000000000001000000:0BBA', '0A')

let dir = ''
/** 測試在本程序讀的 FIFO：結束時開寫端再關掉，放掉卡在 open 的 threadpool 執行緒——測試失敗或逾時也要放，
 * 不然 vitest worker 結束時停在 uv_thread_join（mutation「timer 不 reject」實際卡住過） */
/** @type {string[]} */
const fifos = []
afterEach(() => {
  for (const fifo of fifos.splice(0)) {
    try {
      fs.closeSync(fs.openSync(fifo, fs.constants.O_WRONLY | fs.constants.O_NONBLOCK))
    } catch {
      // 沒有讀端（ENXIO）＝沒有卡住的執行緒
    }
  }
  if (dir) fs.rmSync(dir, { recursive: true, force: true })
  dir = ''
})

/**
 * @typedef {{ comm?: string, state?: string, pgrp: number, sid: number, starttime?: string, env?: Record<string, string> | null, fds?: Record<string, string> }} Proc
 */
/**
 * @typedef {{
 *   procs?: Record<string, Proc>, tcp?: string[], tcp6?: string[], env?: Record<string, string>, unreadable?: string[],
 *   onKill?: (pid: number, sig: string, f: any) => void, state?: any, readCostMs?: number,
 *   landAt?: Record<number, number>, hang?: (p: string) => boolean, firingTimer?: boolean,
 *   ghosts?: (scan: number) => string[],
 * }} FakeOptions
 * landAt：第 n 筆 I/O（從 0 算）完成的時間點；hang：這筆讀取永遠不完成；
 * firingTimer：`within` 的 timer 真的會響（下一個 tick 把時鐘撥到期限再響）；ghosts：第 k 次 readdir 多列出的已消失 pid
 */
function fake(/** @type {FakeOptions} */ o = {}) {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ci-dev-server-'))
  if (o.state !== undefined) {
    fs.mkdirSync(path.join(dir, '.tmp'))
    fs.writeFileSync(
      path.join(dir, STATE_FILE),
      typeof o.state === 'string' ? o.state : JSON.stringify(o.state)
    )
  }
  const f = {
    procs: /** @type {Record<string, Proc>} */ ({ ...(o.procs ?? {}) }),
    tcp: o.tcp ?? [],
    tcp6: o.tcp6 ?? [],
    kills: /** @type {Array<[number, string]>} */ ([]),
    reads: /** @type {string[]} */ ([]),
    readStarts: /** @type {number[]} */ ([]),
    /** 每一筆 I/O：什麼、何時開始、何時完成（hang 的沒有 end） */
    ops: /** @type {Array<{ op: string, start: number, end?: number }>} */ ([]),
    killTimes: /** @type {number[]} */ ([]),
    timers: /** @type {number[]} */ ([]),
    readdirs: 0,
    t: 0,
  }
  // R10-F1：真的讀 /proc 要花時間。每次讀取先記開始時間、再讓時鐘前進（landAt 指定的就跳到那個時間點）
  const cost = (/** @type {string} */ op) => {
    const n = f.ops.length
    f.readStarts.push(f.t)
    const entry = { op, start: f.t, end: /** @type {number | undefined} */ (undefined) }
    f.ops.push(entry)
    if (o.hang?.(op)) return true
    f.t = o.landAt?.[n] ?? f.t + (o.readCostMs ?? 0)
    entry.end = f.t
    return false
  }
  const never = () => new Promise(() => {})
  const unreadable = new Set(o.unreadable ?? [])
  const enoent = () => Object.assign(new Error('ENOENT'), { code: 'ENOENT' })
  const sys = {
    root: dir,
    env: /** @type {Record<string, string | undefined>} */ ({ ...JOB, ...(o.env ?? {}) }),
    allocatePort: async () => TEST_PORT,
    now: () => f.t,
    sleep: async (/** @type {number} */ ms) => {
      f.t += ms
    },
    log: () => {},
    timer: (/** @type {number} */ ms, /** @type {() => void} */ fn) => {
      f.timers.push(ms)
      if (!o.firingTimer) return () => {}
      const h = setImmediate(() => {
        f.t += ms
        fn()
      })
      return () => clearImmediate(h)
    },
    readdir: (/** @type {string} */ p) => {
      const fdDir = /^\/proc\/(\d+)\/fd$/u.exec(p)
      if (fdDir) {
        if (cost(p)) return /** @type {any} */ (never())
        const proc = f.procs[fdDir[1]]
        if (!proc) throw enoent()
        return Object.keys(proc.fds ?? {})
      }
      const scan = f.readdirs
      f.readdirs += 1
      if (cost('readdir')) return /** @type {any} */ (never())
      if (p !== '/proc') throw enoent()
      return [...Object.keys(f.procs), ...(o.ghosts?.(scan) ?? []), 'self', 'net']
    },
    readlink: (/** @type {string} */ p) => {
      if (cost(p)) return /** @type {any} */ (never())
      const fd = /^\/proc\/(\d+)\/fd\/(\d+)$/u.exec(p)
      const target = fd ? f.procs[fd[1]]?.fds?.[fd[2]] : undefined
      if (!target) throw enoent()
      return target
    },
    readFile: (/** @type {string} */ p) => {
      if (cost(p)) return /** @type {any} */ (never())
      f.reads.push(p)
      if (unreadable.has(p)) throw Object.assign(new Error('EACCES'), { code: 'EACCES' })
      if (p === '/proc/net/tcp') return Buffer.from([TCP_HEADER, ...f.tcp].join('\n'))
      if (p === '/proc/net/tcp6') return Buffer.from([TCP6_HEADER, ...f.tcp6].join('\n'))
      if (p.startsWith(dir)) return fs.readFileSync(p)
      const m = /^\/proc\/(\d+)\/(stat|environ)$/u.exec(p)
      const pr = m ? f.procs[m[1]] : undefined
      if (!m || !pr) throw enoent()
      if (m[2] === 'stat') {
        const filler = Array(15).fill('0').join(' ')
        return Buffer.from(
          `${m[1]} (${pr.comm ?? 'node'}) ${pr.state ?? 'S'} 1 ${pr.pgrp} ${pr.sid} ${filler} ${pr.starttime ?? '100'} 0 0`
        )
      }
      if (pr.env === null) throw Object.assign(new Error('EACCES'), { code: 'EACCES' })
      return Buffer.from(
        Object.entries(pr.env ?? {})
          .map(([k, v]) => `${k}=${v}`)
          .join('\0')
      )
    },
    kill: (/** @type {number} */ pid, /** @type {string} */ sig) => {
      f.kills.push([pid, sig])
      f.killTimes.push(f.t)
      o.onKill?.(pid, sig, f)
    },
  }
  return { sys, f }
}
const goodState = {
  pgid: 500,
  port: TEST_PORT,
  starttime: '100',
  nonce: NONCE,
  ...{ run_id: '42', run_attempt: '1', job: 'verify-local' },
  started_at: 'x',
}
const ownEnv = { [OWNER_ENV]: NONCE, ...JOB }
/** kill 後整組消失、listener 關掉 */
const clearOnKill = (
  /** @type {number} */ _pid,
  /** @type {string} */ _sig,
  /** @type {any} */ f
) => {
  f.procs = {}
  f.tcp = []
  f.tcp6 = []
}
const errno = (/** @type {string} */ code) => () => {
  throw Object.assign(new Error(code), { code })
}

describe('/proc 解析', () => {
  it('stat：comm 含空白與括號，從最後一個 ) 之後切欄位', () => {
    const filler = Array(15).fill('0').join(' ')
    expect(parseStat(`123 (vite (dev) x) Z 1 77 88 ${filler} 98765 0`)).toEqual({
      pid: 123,
      state: 'Z',
      pgrp: 77,
      sid: 88,
      starttime: '98765',
    })
  })

  it.each([
    ['123 node S 1 2 3'],
    ['123 (node) S 1 2'],
    ['x (node) S 1 2 3 0 0 0 0 0 0 0 0 0 0 0 0 0 0 0 1 0'],
  ])('stat 格式不對 %j → 丟錯', (text) => {
    expect(() => parseStat(text)).toThrow()
  })

  it('tcp／tcp6：只數 LISTEN（0A）且 port 3002；表頭或列格式不對就丟錯', () => {
    expect(
      countListeners(
        [TCP_HEADER, LISTEN_V4, tcpRow('0100007F:0BBB', '0A'), tcpRow('0100007F:0BBA', '01')].join(
          '\n'
        ),
        3002
      )
    ).toBe(1)
    expect(countListeners([TCP6_HEADER, LISTEN_V6].join('\n'), 3002)).toBe(1)
    expect(countListeners(TCP6_HEADER, 3002)).toBe(0)
    expect(() => countListeners('garbage', 3002)).toThrow('表頭')
    expect(() =>
      countListeners(TCP6_HEADER.replace('remote_address', 'remot_address'), 3002)
    ).toThrow('表頭')
    expect(() => countListeners([TCP_HEADER, '   0: zzz'].join('\n'), 3002)).toThrow('列格式')
  })

  it('environ：NUL 切開、精確比 KEY=VALUE', () => {
    const env = parseEnviron(Buffer.from(`${OWNER_ENV}=${NONCE}\0X=1=2\0`))
    expect(env.get(OWNER_ENV)).toBe(NONCE)
    expect(env.get('X')).toBe('1=2')
  })
})

describe('stop 的判定表', () => {
  it('PD-42：只確認 state 的 port 清空，另一個 job 的 listener 繼續保留', async () => {
    const port = 43123
    const { sys, f } = fake({
      state: { ...goodState, port },
      procs: { 500: { pgrp: 500, sid: 500 }, 900: { pgrp: 900, sid: 900 } },
      tcp: [LISTEN_V4, tcpRow(`0100007F:${port.toString(16)}`, '0A')],
      onKill: (_pid, _sig, f) => {
        delete f.procs[500]
        f.tcp.pop()
      },
    })
    const r = await stop(sys)
    expect(r.code, r.lines.join('\n')).toBe(0)
    expect(r.lines.join('\n')).toContain(`沒有 socket LISTEN ${port}`)
    expect(f.kills).toEqual([[-500, 'SIGTERM']])
    expect(f.tcp).toEqual([LISTEN_V4])
  })

  it('start 被跳過 → exit 0，不讀 state、不送 signal', async () => {
    const { sys, f } = fake({ env: { START_OUTCOME: 'skipped' }, state: goodState })
    const r = await stop(sys)
    expect(r.code).toBe(0)
    expect(f.reads.some((p) => p.endsWith(STATE_FILE))).toBe(false)
    expect(f.kills).toEqual([])
  })

  it.each([
    ['沒有 state', undefined, '沒有可用 state'],
    ['state 壞掉', '{not json', '沒有可用 state'],
    ['state 欄位不對', { ...goodState, nonce: 'x' }, '沒有可用 state'],
    ['不是本 job 的 state', { ...goodState, run_attempt: '2' }, '不是本 job 的'],
  ])('%s → 紅、不送 signal', async (_label, state, message) => {
    const { sys, f } = fake({ env: { START_OUTCOME: 'failure' }, state })
    const r = await stop(sys)
    expect(r.code).toBe(1)
    expect(r.lines.join('\n')).toContain(message)
    expect(f.kills).toEqual([])
  })

  it('群組空、listener 空 → 不送 signal、成功', async () => {
    const { sys, f } = fake({ state: goodState })
    const r = await stop(sys)
    expect(r.code).toBe(0)
    expect(f.kills).toEqual([])
  })

  it('群組空但有 listener → 不依 port 殺，輪詢到期限後紅', async () => {
    const { sys, f } = fake({ state: goodState, tcp: [LISTEN_V4] })
    const r = await stop(sys)
    expect(r.code).toBe(1)
    expect(f.kills).toEqual([])
    expect(r.lines.join('\n')).toContain('10 秒判定期限內沒有觀察到清空')
  })

  it('leader 在、starttime 相符 → SIGTERM 負 PGID，清空後成功', async () => {
    const { sys, f } = fake({
      state: goodState,
      procs: { 500: { pgrp: 500, sid: 500, starttime: '100' }, 501: { pgrp: 500, sid: 500 } },
      tcp: [LISTEN_V4],
      onKill: clearOnKill,
    })
    const r = await stop(sys)
    expect(r.code).toBe(0)
    expect(f.kills).toEqual([[-500, 'SIGTERM']])
  })

  it('leader 在但 starttime 不同（號碼被重用）→ 紅、不送 signal', async () => {
    const { sys, f } = fake({
      state: goodState,
      procs: { 500: { pgrp: 500, sid: 500, starttime: '999' } },
    })
    const r = await stop(sys)
    expect(r.code).toBe(1)
    expect(r.lines.join('\n')).toContain('starttime 不同')
    expect(f.kills).toEqual([])
  })

  it('leader 已死、孫程序 sid／nonce／run／job 都相符 → 送 signal，清空後成功', async () => {
    const { sys, f } = fake({
      state: goodState,
      procs: { 600: { pgrp: 500, sid: 500, env: ownEnv } },
      onKill: clearOnKill,
    })
    const r = await stop(sys)
    expect(r.code).toBe(0)
    expect(f.kills).toEqual([[-500, 'SIGTERM']])
  })

  it.each([
    [
      'nonce 不同（同 job 另一次啟動）',
      { pgrp: 500, sid: 500, env: { ...ownEnv, [OWNER_ENV]: 'other' } },
      'nonce 不符',
    ],
    [
      'attempt 不同',
      { pgrp: 500, sid: 500, env: { ...ownEnv, GITHUB_RUN_ATTEMPT: '2' } },
      '不是本 job',
    ],
    ['sid 不是 pgid', { pgrp: 500, sid: 777, env: ownEnv }, 'pgrp／sid 不是 500'],
    ['environ 讀不到', { pgrp: 500, sid: 500, env: null }, 'environ 讀不到'],
  ])('leader 已死、%s → 紅、不送 signal', async (_label, member, message) => {
    const { sys, f } = fake({ state: goodState, procs: { 600: member } })
    const r = await stop(sys)
    expect(r.code).toBe(1)
    expect(r.lines.join('\n')).toContain(message)
    expect(f.kills).toEqual([])
  })

  it('SIGTERM 回 ESRCH（剛好自己退了），觀察清空 → 成功', async () => {
    const procs = { 500: { pgrp: 500, sid: 500, starttime: '100' } }
    const { sys, f } = fake({
      state: goodState,
      procs,
      onKill: (pid, sig, ff) => {
        ff.procs = {}
        errno('ESRCH')()
      },
    })
    const r = await stop(sys)
    expect(r.code).toBe(0)
    expect(f.kills).toEqual([[-500, 'SIGTERM']])
  })

  it('SIGTERM 回 EPERM，之後自己退了 → 仍然紅（signal 錯誤不洗綠）', async () => {
    const { sys } = fake({
      state: goodState,
      procs: { 500: { pgrp: 500, sid: 500, starttime: '100' } },
      onKill: (pid, sig, ff) => {
        ff.procs = {}
        errno('EPERM')()
      },
    })
    const r = await stop(sys)
    expect(r.code).toBe(1)
    expect(r.lines.join('\n')).toContain('SIGTERM 失敗（EPERM）')
  })

  it.each([
    [
      '留下 zombie',
      (/** @type {any} */ ff) => (ff.procs = { 501: { pgrp: 500, sid: 500, state: 'Z' } }),
      '501(Z)',
    ],
    [
      'tcp6 還在 LISTEN',
      (/** @type {any} */ ff) => ((ff.procs = {}), (ff.tcp6 = [LISTEN_V6])),
      'LISTEN 3002 有 1 個',
    ],
  ])('%s → 10 秒後紅', async (_label, after, message) => {
    const { sys } = fake({
      state: goodState,
      procs: { 500: { pgrp: 500, sid: 500, starttime: '100' } },
      onKill: (pid, sig, ff) => after(ff),
    })
    const r = await stop(sys)
    expect(r.code).toBe(1)
    expect(r.lines.join('\n')).toContain(message)
  })

  it('/proc/net/tcp 讀不到 → 紅（確認不了）', async () => {
    const { sys } = fake({ state: goodState, unreadable: ['/proc/net/tcp'] })
    const r = await stop(sys)
    expect(r.code).toBe(1)
    expect(r.lines.join('\n')).toContain('讀 /proc 失敗')
  })
})

describe('start 失敗時的回滾：只有辨識得出「這次 spawn」才送 signal', () => {
  it('pgrp＝sid＝pid、nonce 相符 → TERM 負 pid，清空 → 已觀察清空', async () => {
    const { sys, f } = fake({
      procs: { 700: { pgrp: 700, sid: 700, starttime: '5', env: ownEnv } },
      onKill: clearOnKill,
    })
    expect(await rollback(sys, 700, NONCE, '5', TEST_PORT)).toBe('回滾：已觀察清空')
    expect(f.kills).toEqual([[-700, 'SIGTERM']])
  })

  it.each([
    [
      'nonce 不是本次（號碼被別人重用）',
      { pgrp: 700, sid: 700, starttime: '5', env: { ...ownEnv, [OWNER_ENV]: 'other' } },
      '5',
    ],
    [
      'nonce 相符但已讀到的 starttime 不同',
      { pgrp: 700, sid: 700, starttime: '6', env: ownEnv },
      '5',
    ],
    ['pgrp 不是自己', { pgrp: 1, sid: 700, starttime: '5', env: ownEnv }, '5'],
  ])('%s → 不送 signal、cleanup 未證實', async (_label, proc, starttime) => {
    const { sys, f } = fake({ procs: { 700: proc } })
    expect(await rollback(sys, 700, NONCE, starttime, TEST_PORT)).toContain(
      'cleanup 未證實（目標無法辨識為本次 spawn'
    )
    expect(f.kills).toEqual([])
  })

  it('TERM 回 EPERM、之後清空 → 如實寫「已觀察清空；TERM 曾失敗」', async () => {
    const { sys } = fake({
      procs: { 700: { pgrp: 700, sid: 700, starttime: '5', env: ownEnv } },
      onKill: (pid, sig, ff) => {
        ff.procs = {}
        errno('EPERM')()
      },
    })
    expect(await rollback(sys, 700, NONCE, '5', TEST_PORT)).toBe(
      '回滾：已觀察清空；TERM 曾失敗（EPERM）'
    )
  })
})

describe('start 的生命週期（spawn／readiness 注入）', () => {
  /** 假的 child：pid 固定 800，下一個 tick 發 spawn（或 error） */
  const fakeSpawn = (/** @type {{ error?: Error, exitBeforeReady?: boolean }} */ o = {}) => {
    /** @type {any[]} */
    const calls = []
    const spawn = (/** @type {any[]} */ ...args) => {
      const child = Object.assign(new EventEmitter(), {
        pid: 800,
        unref: () => (child.unrefed = true),
        unrefed: false,
      })
      calls.push({ args, child })
      setImmediate(() => {
        if (o.error) child.emit('error', o.error)
        else child.emit('spawn')
        if (o.exitBeforeReady) setImmediate(() => child.emit('exit', 1, null))
      })
      return child
    }
    return { spawn, calls }
  }
  const procsFor = (/** @type {string} */ nonce) => ({
    800: { pgrp: 800, sid: 800, starttime: '7', env: { [OWNER_ENV]: nonce } },
    [process.pid]: { pgrp: 1, sid: 1 },
  })

  /** 跑一次 start：spawn 被呼叫時，依它帶的 nonce 補上 child 的 /proc（nonce 要到 spawn 才知道） */
  const runStart = async (
    /** @type {{ exitBeforeReady?: boolean, foreignListener?: boolean, tcp?: string[], tcp6?: string[], env?: Record<string, string> }} */ o,
    /** @type {(f: ReturnType<typeof fake>['f']) => Promise<boolean>} */ probe
  ) => {
    const { spawn, calls } = fakeSpawn(o)
    const made = fake({
      tcp: o.tcp ?? [LISTEN_V4],
      tcp6: o.tcp6,
      procs: o.foreignListener ? { 900: { pgrp: 900, sid: 900, fds: { 12: 'socket:[1]' } } } : {},
    })
    made.sys.env.GITHUB_OUTPUT = path.join(dir, 'github.output')
    made.sys.env.GITHUB_ENV = path.join(dir, 'github.env')
    const wrapped = (/** @type {any[]} */ ...args) => {
      Object.assign(made.f.procs, procsFor(args[2].env[OWNER_ENV]))
      if (!o.foreignListener) made.f.procs[800].fds = { 12: 'socket:[1]' }
      return spawn(...args)
    }
    const r = await start(made.sys, {
      spawn: /** @type {any} */ (wrapped),
      probe: () => probe(made.f),
    })
    return { r, calls, f: made.f }
  }

  it('spawn detached、server ready → exit 0，state 寫好', async () => {
    const { r, calls: made } = await runStart({}, async () => true)
    const calls = made.map((c) => c.args)
    expect(r.code, r.lines.join('\n')).toBe(0)
    expect(calls[0][1]).toEqual(['run', 'dev', '--', '--port', String(TEST_PORT)])
    expect(calls[0][2].detached).toBe(true)
    expect(calls[0][2].stdio[0]).toBe('ignore')
    // R4 ①：unref，否則 helper 會等 server 退出、卡住後面的步驟
    expect(made[0].child.unrefed).toBe(true)
    const state = JSON.parse(fs.readFileSync(path.join(dir, STATE_FILE), 'utf8'))
    expect(state).toMatchObject({
      pgid: 800,
      port: TEST_PORT,
      starttime: '7',
      run_id: '42',
      run_attempt: '1',
      job: 'verify-local',
    })
    expect(state.nonce).toBe(calls[0][2].env[OWNER_ENV])
    const url = `http://127.0.0.1:${TEST_PORT}`
    expect(calls[0][2].env).toMatchObject({ INTERNAL_API_ORIGIN: url, PORT: String(TEST_PORT) })
    expect(fs.readFileSync(path.join(dir, 'github.output'), 'utf8')).toBe(`url=${url}\n`)
    // decision 2026-10-04 §2.8：任何步驟不准碰 GITHUB_ENV（寫在 .mjs 裡 gate 看不到，這裡守）
    expect(fs.existsSync(path.join(dir, 'github.env'))).toBe(false)
  })

  it('PD-42：已有別組的 listener，就算它會回 2xx，也拒絕 ready 且不探測', async () => {
    const probe = vi.fn(async () => true)
    const { r, f } = await runStart({ foreignListener: true }, probe)
    expect(r.code, r.lines.join('\n')).toBe(1)
    expect(r.lines.join('\n')).toContain(`LISTEN ${TEST_PORT} 不屬於本 job 的程序群組 800`)
    expect(probe).not.toHaveBeenCalled()
    expect(f.kills).toEqual([])
    expect(fs.existsSync(path.join(dir, 'github.output'))).toBe(false)
  })

  it.each([
    [
      '另一個 IPv4 listener（SO_REUSEPORT）',
      { tcp: [LISTEN_V4, tcpRow('0100007F:0BBA', '0A', 2)] },
    ],
    ['另一個 IPv6 listener', { tcp6: [tcpRow('00000000000000000000000001000000:0BBA', '0A', 2)] }],
  ])('PD-42：自己有在聽，但同 port 還有%s不屬於本群組 → 拒絕且不探測', async (_label, o) => {
    const probe = vi.fn(async () => true)
    const { r } = await runStart(o, probe)
    expect(r.code, r.lines.join('\n')).toBe(1)
    expect(r.lines.join('\n')).toContain(`LISTEN ${TEST_PORT} 不屬於本 job 的程序群組 800`)
    expect(probe).not.toHaveBeenCalled()
    expect(fs.existsSync(path.join(dir, 'github.output'))).toBe(false)
  })

  it('PD-42：探測那一刻 listener 換成別組的，2xx 不算數、不輸出網址', async () => {
    const { r } = await runStart({}, async (f) => {
      f.procs[800].fds = {}
      f.procs[900] = { pgrp: 900, sid: 900, fds: { 12: 'socket:[1]' } }
      return true
    })
    expect(r.code, r.lines.join('\n')).toBe(1)
    expect(r.lines.join('\n')).toContain(`LISTEN ${TEST_PORT} 不屬於本 job 的程序群組 800`)
    expect(fs.existsSync(path.join(dir, 'github.output'))).toBe(false)
  })

  it('PD-42：在 GitHub Actions 裡沒有 GITHUB_OUTPUT → 不啟動（後面的步驟拿不到網址）', async () => {
    const { spawn, calls } = fakeSpawn()
    const { sys } = fake({ env: { GITHUB_ACTIONS: 'true' } })
    const r = await start(sys, { spawn: /** @type {any} */ (spawn), probe: async () => true })
    expect(r.code).toBe(1)
    expect(r.lines.join('\n')).toContain('缺少 GITHUB_OUTPUT')
    expect(calls).toEqual([])
  })

  it('ready 之前 child 就退出 → exit 1，state 已寫好交給 stop', async () => {
    const { r } = await runStart({ exitBeforeReady: true }, async () => {
      await new Promise((res) => setImmediate(res))
      return false
    })
    expect(r.code).toBe(1)
    expect(r.lines.join('\n')).toContain('在 ready 之前就結束了')
    expect(fs.existsSync(path.join(dir, STATE_FILE))).toBe(true)
  })

  it('30 秒內沒有 ready → exit 1，state 已寫好交給 always 的 stop', async () => {
    const { r } = await runStart({}, async () => false)
    expect(r.code).toBe(1)
    expect(r.lines.join('\n')).toContain('30 秒內')
    expect(fs.existsSync(path.join(dir, STATE_FILE))).toBe(true)
  })

  it('spawn 失敗（error 事件）→ exit 1', async () => {
    const { spawn } = fakeSpawn({ error: new Error('ENOENT npm') })
    const { sys } = fake()
    const r = await start(sys, { spawn: /** @type {any} */ (spawn), probe: async () => true })
    expect(r.code).toBe(1)
    expect(r.lines.join('\n')).toContain('spawn 失敗')
  })

  it('起來的程序不在新群組（pgrp≠pid）→ exit 1，回滾辨識不了就不送 signal', async () => {
    const { spawn } = fakeSpawn()
    const { sys, f } = fake({
      procs: {
        800: { pgrp: 1, sid: 1, starttime: '7', env: {} },
        [process.pid]: { pgrp: 1, sid: 1 },
      },
    })
    const r = await start(sys, { spawn: /** @type {any} */ (spawn), probe: async () => true })
    expect(r.code).toBe(1)
    expect(r.lines.join('\n')).toContain('cleanup 未證實')
    expect(f.kills).toEqual([])
  })
})

/**
 * 真 socket 測試的 sys：stat、fd、socket、signal、HTTP 都是真的，只有「列出全機程序」收斂到測試自己生的 pid。
 * 高負載時逐一讀全機 /proc 可能超過 stop 的 10 秒期限，那是在測主機忙不忙，不是測歸屬（PD-42 審查 f3）。
 */
const realSysFor = (/** @type {() => Array<number | undefined>} */ pids) => ({
  ...realSys,
  readdir: async (/** @type {string} */ p) =>
    p === '/proc' ? pids().filter(Boolean).map(String) : realSys.readdir(p),
})

it.skipIf(process.platform !== 'linux')(
  'PD-42：同一台 Linux 上同時起兩組，停 A 後 B 仍回自己的 HTTP 內容',
  async () => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ci-dev-server-isolation-'))
    /** @type {Array<{ child: import('node:child_process').ChildProcess, closed: Promise<void> }>} */
    const children = []
    const jobs = ['A', 'B'].map((label) => {
      const root = path.join(dir, label)
      return {
        label,
        sys: {
          ...realSysFor(() => children.map(({ child }) => child.pid)),
          root,
          env: { ...JOB, GITHUB_RUN_ID: label, GITHUB_OUTPUT: path.join(root, 'github.output') },
        },
      }
    })
    const urls = new Map()
    const body = async (/** @type {string} */ url) => {
      const res = await fetch(url, { signal: AbortSignal.timeout(3_000) })
      expect(res.status).toBe(200)
      return res.text()
    }
    try {
      const starts = await Promise.allSettled(
        jobs.map(async ({ label, sys }) => {
          return start(sys, {
            // Only replace Vite with a small HTTP server. Linux owns the real sockets and groups.
            spawn: (_cmd, args, options) => {
              const port = args?.[args.indexOf('--port') + 1]
              const child = nodeSpawn(
                process.execPath,
                [
                  '-e',
                  "require('node:http').createServer((req, res) => res.end(process.argv[1])).listen(Number(process.argv[2]), '127.0.0.1')",
                  label,
                  String(port),
                ],
                options
              )
              children.push({
                child,
                closed: new Promise((resolve) => child.once('close', () => resolve())),
              })
              return child
            },
          })
        })
      )
      for (const [i, { label, sys }] of jobs.entries()) {
        const result = starts[i]
        if (result.status === 'rejected') throw result.reason
        const r = result.value
        expect(r.code, r.lines.join('\n')).toBe(0)
        const state = JSON.parse(fs.readFileSync(path.join(sys.root, STATE_FILE), 'utf8'))
        const url = `http://127.0.0.1:${state.port}`
        expect(fs.readFileSync(sys.env.GITHUB_OUTPUT, 'utf8')).toBe(`url=${url}\n`)
        expect(await body(url)).toBe(label)
        console.info(`${label} start exit 0, ${url} -> HTTP 200 body=${label}`)
        urls.set(label, url)
      }
      expect(urls.get('A')).not.toBe(urls.get('B'))
      for (const { label, sys } of jobs) {
        const r = await stop(sys)
        expect(r.code, r.lines.join('\n')).toBe(0)
        console.info(`${label} stop exit 0, ${r.lines.at(-1)}`)
        const url = new URL(urls.get(label))
        const connection = await new Promise((resolve) => {
          const socket = net.connect(Number(url.port), url.hostname)
          socket.once('error', resolve)
          socket.once('connect', () => {
            socket.destroy()
            resolve(null)
          })
        })
        expect(connection).toMatchObject({ code: 'ECONNREFUSED' })
        if (label === 'A') {
          expect(await body(urls.get('B'))).toBe('B')
          console.info('A no longer serves HTTP, B still returns HTTP 200 body=B')
        }
      }
    } finally {
      for (const { child } of children) child.kill('SIGTERM')
      await Promise.all(children.map(({ closed }) => closed))
    }
  },
  45_000
)

// 2026-11-20 事故原形（run 44582367486）：A 已在聽同一個 port 並回 200，B 自己的 server 綁不上去。
// 真的 socket、真的程序群組、真的 HTTP probe；只把 B 配到的 port 固定成 A 的。
it.skipIf(process.platform !== 'linux')(
  'PD-42：port 上是別的 job 的 server（回 200），start 拒絕，stop 只收自己的群組、對方照常服務',
  async () => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ci-dev-server-foreign-'))
    const githubOutput = path.join(dir, 'github.output')
    const server = http.createServer((_req, res) => res.end('A'))
    await new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve(null)))
    const { port } = /** @type {net.AddressInfo} */ (server.address())
    /** @type {Promise<unknown> | undefined} */
    let closed
    /** @type {import('node:child_process').ChildProcess | undefined} */
    let child
    const sys = {
      ...realSysFor(() => [child?.pid]),
      root: dir,
      env: { ...JOB, GITHUB_OUTPUT: githubOutput },
      allocatePort: async () => port,
    }
    try {
      const r = await start(sys, {
        // B 活著但沒有 listener：舊版在這裡看到 A 的 200 就回報 ready
        spawn: (_cmd, _args, options) => {
          child = nodeSpawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], options)
          closed = new Promise((resolve) => child?.once('close', resolve))
          return child
        },
      })
      expect(r.code, r.lines.join('\n')).toBe(1)
      expect(r.lines.join('\n')).toContain(`LISTEN ${port} 不屬於本 job 的程序群組`)
      expect(fs.existsSync(githubOutput)).toBe(false)
      // stop 仍 fail-closed：自己的群組收掉了，但這個 port 還有人在聽，不能說清空
      const stopped = await stop({ ...sys, env: { ...sys.env, START_OUTCOME: 'failure' } })
      expect(stopped.code).toBe(1)
      expect(stopped.lines.join('\n')).toContain(`群組剩 []、LISTEN ${port} 有 1 個`)
      const res = await fetch(`http://127.0.0.1:${port}/`, { signal: AbortSignal.timeout(3_000) })
      expect(await res.text()).toBe('A')
    } finally {
      child?.kill('SIGKILL')
      await closed
      await new Promise((resolve) => server.close(resolve))
    }
  },
  45_000
)

describe('PD-42：用到 dev server 的步驟都跟著 start 輸出的網址', () => {
  const read = (/** @type {string} */ file) => fs.readFileSync(path.resolve(file), 'utf8')
  const { steps } = YAML.parse(read('.github/workflows/ci.yml')).jobs['verify-browser']
  const { scripts } = JSON.parse(read('package.json'))
  const at = (/** @type {string} */ id) =>
    steps.findIndex((/** @type {any} */ step) => step.id === id)
  const used = steps.slice(at('dev-server-start'), at('dev-server-stop') + 1)
  const chain = [...scripts['verify:local:build'].matchAll(/npm run ([\w:-]+)/gu)].map((m) => m[1])
  /** 把 `npm run X` 換成它的內容，一路展開（包一層 npm script 不能躲過下面的檢查） */
  const expand = (/** @type {string} */ run, /** @type {string[]} */ stack = []) =>
    run.replace(/npm run (?:-s |--silent )?([\w:-]+)/gu, (whole, /** @type {string} */ name) =>
      scripts[name] && !stack.includes(name) ? expand(scripts[name], [...stack, name]) : whole
    )
  /** 拿掉註解與「有給網址就用它」的本機預設，剩下的 3002 就是寫死的。allow 是這個檔真的拿得到的變數 */
  const hardCoded = (/** @type {string} */ text, allow = 'PORTFOLIO_BASE_URL') =>
    text
      .replaceAll('${PORTFOLIO_BASE_URL:-http://127.0.0.1:3002}', '')
      .replace(
        new RegExp(`process\\.env\\.${allow} \\|\\| ['"]http://127\\.0\\.0\\.1:3002/?['"]`, 'gu'),
        ''
      )
      .replace(/^\s*(?:\*|\/\/|#).*$/gmu, '')
      .match(/\b3002\b/gu) ?? []

  it('四個步驟的 env 都取自 dev-server-start；空值落到 .invalid，不退回 3002 或正式機', () => {
    const url = "${{ steps.dev-server-start.outputs.url || 'http://dev-server-url.invalid' }}"
    const envOf = (/** @type {string} */ id) => steps[at(id)].env
    for (const id of ['a11y-e2e', 'hpi-e2e', 'chips-verdict-e2e'])
      expect(envOf(id), id).toEqual({ PORTFOLIO_BASE_URL: url })
    expect(envOf('build')).toEqual({ PORTFOLIO_BASE_URL: url, APP_URL: url })
    // 之後新增會開瀏覽器的步驟，也要先在這裡登記 env，否則 spec 會退回 3002 或正式機
    const browser = used.filter((/** @type {any} */ step) =>
      /\bplaywright test\b/u.test(expand(step.run ?? ''))
    )
    expect(browser.map((/** @type {any} */ step) => step.id).sort()).toEqual([
      'a11y-e2e',
      'build',
      'chips-verdict-e2e',
      'hpi-e2e',
    ])
  })

  it('verify-local 從 start 到 stop 之間的步驟沒有寫死 3002', () => {
    expect(used.map((/** @type {any} */ step) => step.id)).toEqual(
      expect.arrayContaining(['a11y-e2e', 'hpi-e2e', 'chips-verdict-e2e', 'build'])
    )
    for (const step of used) expect(hardCoded(JSON.stringify(step)), step.id).toEqual([])
  })

  it('verify:local:build 展開的 npm 指令、健康檢查與 smoke 沒有寫死 3002', () => {
    expect(chain).toEqual(expect.arrayContaining(['healthcheck', 'smoke:ui']))
    for (const name of chain) expect(hardCoded(scripts[name]), name).toEqual([])
    // --port 由 start 附加；dev 自己再寫一個 port 就會有兩個來源
    expect(scripts.dev).toContain('--strictPort')
    expect(scripts.dev).not.toContain('--port')
    expect(hardCoded(read('scripts/healthcheck.sh'))).toEqual([])
    expect(hardCoded(read('scripts/ui-smoke.cjs'), 'APP_URL')).toEqual([])
  })

  it('這些步驟跑的瀏覽器 spec 與它們 import 的 e2e 檔沒有寫死 3002', () => {
    const text = used.map((/** @type {any} */ step) => expand(step.run ?? ''))
    const queue = [...new Set(text.join('\n').match(/tests\/e2e\/[\w./-]+\.spec\.mjs/gu) ?? [])]
    const seen = new Set(queue)
    for (const file of queue) {
      const source = read(file)
      expect(hardCoded(source), file).toEqual([])
      for (const [, target] of source.matchAll(
        /\b(?:from|import) ?\(?['"](\.{1,2}\/[^'"]+\.mjs)['"]/gu
      )) {
        const next = path.posix.join(path.posix.dirname(file), target)
        if (next.startsWith('tests/e2e/') && !seen.has(next)) {
          seen.add(next)
          queue.push(next)
        }
      }
    }
    // 清單抓空了就等於沒掃
    expect([...seen]).toEqual(
      expect.arrayContaining([
        'tests/e2e/a11yLiveBrowser.spec.mjs',
        'tests/e2e/chipsDayDisplay.mjs',
        'tests/e2e/portfolioBackupReadings.spec.mjs',
        'tests/e2e/globalTapTargets.spec.mjs',
        'tests/e2e/helpers/globalTapTargetFixtures.mjs',
        'tests/e2e/support/qaHelpers.mjs',
      ])
    )
  })
})

// Codex R10：期限要約束每一步（F1）、signal 與觀察的錯誤都留（F2）、探測收乾淨與探測中退出（F3）、
// state 發布失敗的回滾接線（§3-4）
describe('R11：判定期限約束每一步（Codex R10-F1）', () => {
  it('stop：核對讀完已過 10 秒 → 不送 signal、紅', async () => {
    const { sys, f } = fake({
      state: goodState,
      procs: { 500: { pgrp: 500, sid: 500, starttime: '100' } },
      readCostMs: 3_000,
      onKill: clearOnKill,
    })
    const r = await stop(sys)
    expect(r.code).toBe(1)
    expect(f.kills).toEqual([])
    expect(r.lines.join('\n')).toMatch(/送 signal 前就到了|核對時就到了/u)
  })
  it('stop：清空的那次觀察做完時已過期限 → 不算數、紅', async () => {
    const { sys, f } = fake({
      state: goodState,
      procs: { 500: { pgrp: 500, sid: 500, starttime: '100' } },
      readCostMs: 10,
      onKill: (pid, sig, ff) => {
        ff.procs = {}
        ff.t = 9_990
      },
    })
    const r = await stop(sys)
    expect(f.kills).toHaveLength(1)
    expect(r.code).toBe(1)
    expect(r.lines.join('\n')).toContain('10 秒判定期限內沒有觀察到清空')
  })
  it('stop：期限到了就不再開新一輪觀察（每次讀取都在期限前開始）', async () => {
    const { sys, f } = fake({
      state: goodState,
      procs: { 500: { pgrp: 500, sid: 500, starttime: '100' } },
      readCostMs: 7,
      onKill: () => {},
    })
    const r = await stop(sys)
    expect(r.code).toBe(1)
    expect(Math.max(...f.readStarts)).toBeLessThan(10_000)
  })
  it('stop：掃描 /proc 掃到一半過了期限 → 不再往下讀（每次讀取都在期限前開始）、紅', async () => {
    const procs = Object.fromEntries(
      Array.from({ length: 50 }, (_, i) => [String(900 + i), { pgrp: 1, sid: 1 }])
    )
    const { sys, f } = fake({
      state: goodState,
      procs: { ...procs, 500: { pgrp: 500, sid: 500, starttime: '100' } },
      readCostMs: 300,
    })
    const r = await stop(sys)
    expect(r.code).toBe(1)
    expect(f.kills).toEqual([])
    // 恰好在期限那一刻也不准開始（Codex R12 §1：`<=` 會放過 10000ms 開始的讀取）
    expect(Math.max(...f.readStarts)).toBeLessThan(10_000)
  })
  it('rollback：辨識讀完已過 5 秒 → 不送 signal、未證實', async () => {
    const { sys, f } = fake({
      procs: { 700: { pgrp: 700, sid: 700, starttime: '5', env: ownEnv } },
      readCostMs: 2_600,
      onKill: clearOnKill,
    })
    expect(await rollback(sys, 700, NONCE, '5', TEST_PORT)).toContain('送 signal 前就到了')
    expect(f.kills).toEqual([])
  })
  it('rollback：清空的那次觀察做完時已過 5 秒 → 未證實', async () => {
    const { sys } = fake({
      procs: { 700: { pgrp: 700, sid: 700, starttime: '5', env: ownEnv } },
      readCostMs: 10,
      onKill: (pid, sig, ff) => {
        ff.procs = {}
        ff.t = 4_990
      },
    })
    expect(await rollback(sys, 700, NONCE, '5', TEST_PORT)).toContain(
      'cleanup 未證實（5 秒期限內沒有觀察到清空'
    )
  })
})

describe('R11：signal 錯誤與觀察錯誤都保留（Codex R10-F2）', () => {
  it('stop：TERM EPERM＋之後 tcp 讀不到 → 兩個錯誤都在收據裡', async () => {
    const { sys } = fake({
      state: goodState,
      procs: { 500: { pgrp: 500, sid: 500, starttime: '100' } },
      unreadable: ['/proc/net/tcp'],
      onKill: errno('EPERM'),
    })
    const r = await stop(sys)
    expect(r.code).toBe(1)
    expect(r.lines.join('\n')).toContain('讀 /proc 失敗')
    expect(r.lines.join('\n')).toContain('SIGTERM 失敗（EPERM）')
  })
  it('rollback：TERM EPERM＋之後 tcp 讀不到 → 兩個錯誤都在收據裡', async () => {
    const { sys } = fake({
      procs: { 700: { pgrp: 700, sid: 700, starttime: '5', env: ownEnv } },
      unreadable: ['/proc/net/tcp'],
      onKill: errno('EPERM'),
    })
    const receipt = await rollback(sys, 700, NONCE, '5', TEST_PORT)
    expect(receipt).toContain('觀察失敗')
    expect(receipt).toContain('TERM 曾失敗（EPERM）')
  })
})

describe('R11：readiness 探測（Codex R10-F3）', () => {
  it('真的 HTTP server 回 200 後一直傳 body → probe 回 true，server 端看到連線被關掉', async () => {
    /** @type {any} */
    let tick
    const server = http.createServer((_req, res) => {
      res.writeHead(200)
      tick = setInterval(() => res.write('x'), 50)
    })
    await new Promise((r) => server.listen(0, '127.0.0.1', () => r(null)))
    const port = /** @type {any} */ (server.address()).port
    try {
      expect(await probeOnce(1_000, port)).toBe(true)
      let open = 1
      for (let i = 0; i < 40 && open > 0; i += 1) {
        await new Promise((r) => setTimeout(r, 25))
        open = await new Promise((r) => server.getConnections((_e, n) => r(n)))
      }
      expect(open).toBe(0)
    } finally {
      clearInterval(tick)
      server.closeAllConnections()
      await new Promise((r) => server.close(() => r(null)))
    }
  })
  it('沒人聽 → false', async () => {
    const server = http.createServer()
    await new Promise((r) => server.listen(0, '127.0.0.1', () => r(null)))
    const port = /** @type {any} */ (server.address()).port
    await new Promise((r) => server.close(() => r(null)))
    expect(await probeOnce(500, port)).toBe(false)
  })
})

describe('R11：start 的接線（Codex R10-F3、§3-4）', () => {
  /** pid 800 的假 child；spawn 時依帶的 nonce 補上 /proc */
  const setup = (/** @type {{ clearOnKill?: boolean }} */ o = {}) => {
    const made = fake({ onKill: o.clearOnKill ? clearOnKill : () => {}, tcp: [LISTEN_V4] })
    /** @type {any} */
    let child
    const spawn = (/** @type {any[]} */ ...args) => {
      Object.assign(made.f.procs, {
        800: {
          pgrp: 800,
          sid: 800,
          starttime: '7',
          env: { [OWNER_ENV]: args[2].env[OWNER_ENV] },
          fds: { 12: 'socket:[1]' },
        },
        [process.pid]: { pgrp: 1, sid: 1 },
      })
      child = Object.assign(new EventEmitter(), { pid: 800, unref: () => {} })
      setImmediate(() => child.emit('spawn'))
      return child
    }
    return { made, spawn: /** @type {any} */ (spawn), child: () => child }
  }
  it('探測期間 child 先退出、探測才回 2xx → exit 1', async () => {
    const { made, spawn, child } = setup()
    const probe = async () => {
      child().emit('exit', 3, null)
      return true
    }
    const r = await start(made.sys, { spawn, probe })
    expect(r.code).toBe(1)
    expect(r.lines.join('\n')).toContain('在 ready 之前就結束了（exit 3）')
  })
  it.each([
    ['回滾清得掉', true, '回滾：已觀察清空'],
    ['回滾清不掉', false, 'cleanup 未證實'],
  ])('state 寫不進去、%s → exit 1，收據寫回滾結果', async (_label, clears, receipt) => {
    const { made, spawn } = setup({ clearOnKill: clears })
    const publish = () => {
      throw Object.assign(new Error('ENOSPC: no space left on device'), { code: 'ENOSPC' })
    }
    const r = await start(made.sys, { spawn, probe: async () => true, publish })
    expect(r.code).toBe(1)
    expect(r.lines.join('\n')).toContain('state 寫不進去')
    expect(r.lines.join('\n')).toContain(receipt)
    expect(made.f.kills).toEqual([[-800, 'SIGTERM']])
  })
})

// Codex R12：期限要在每一筆 I/O 的控制轉移上生效（§1）、ENOENT 有限重掃（§4.4）、readiness 探測的絕對時限（F2）
/** 一個測試裡跑很多次 fake：每次跑完刪掉自己的暫存目錄 */
const fresh = async (
  /** @type {FakeOptions} */ o,
  /** @type {(m: ReturnType<typeof fake>) => Promise<void>} */ fn
) => {
  const made = fake(o)
  try {
    await fn(made)
  } finally {
    fs.rmSync(made.sys.root, { recursive: true, force: true })
  }
}
const label = (/** @type {string} */ root, /** @type {string} */ op) => op.replace(root, '<root>')

describe('R13：每一筆 I/O 都受期限約束（Codex R12 §1）', () => {
  // leader 已死、兩個成員都要逐一核 environ、有 listener、kill 後清空——R12 表裡每一種控制轉移都在這條路上
  /** @type {FakeOptions} */
  const STOP_SCENE = {
    state: goodState,
    procs: {
      600: { pgrp: 500, sid: 500, env: ownEnv },
      601: { pgrp: 500, sid: 500, env: ownEnv },
    },
    tcp: [LISTEN_V4],
    onKill: clearOnKill,
  }
  const STOP_OPS = [
    `<root>/${STATE_FILE}`,
    'readdir',
    '/proc/600/stat',
    '/proc/601/stat',
    '/proc/500/stat',
    '/proc/600/environ',
    '/proc/601/environ',
    'readdir',
    '/proc/net/tcp',
    '/proc/net/tcp6',
  ]
  it('stop 的正常路徑（掃描的基準）：這 10 筆 I/O、kill 一次、成功', async () => {
    await fresh(STOP_SCENE, async ({ sys, f }) => {
      const r = await stop(sys)
      expect(r.code, r.lines.join('\n')).toBe(0)
      expect(f.ops.map((o) => label(sys.root, o.op))).toEqual(STOP_OPS)
      expect(f.kills).toEqual([[-500, 'SIGTERM']])
    })
  })
  it.each(STOP_OPS.map((op, i) => [i, op]))(
    'stop：第 %i 筆（%s）恰好在 10000ms 或 10001ms 完成 → 之後不再開始任何 I/O、紅；9999ms 完成 → 綠',
    async (i) => {
      for (const land of [10_000, 10_001]) {
        await fresh({ ...STOP_SCENE, landAt: { [i]: land } }, async ({ sys, f }) => {
          const r = await stop(sys)
          expect(r.code, `land ${land}：${r.lines.join('\n')}`).toBe(1)
          expect(f.ops.map((o) => label(sys.root, o.op))).toEqual(STOP_OPS.slice(0, i + 1))
          expect(f.killTimes.every((t) => t < 10_000)).toBe(true)
        })
      }
      await fresh({ ...STOP_SCENE, landAt: { [i]: 9_999 } }, async ({ sys, f }) => {
        const r = await stop(sys)
        expect(r.code, r.lines.join('\n')).toBe(0)
        expect(f.ops).toHaveLength(STOP_OPS.length)
      })
    }
  )

  /** @type {FakeOptions} */
  const ROLLBACK_SCENE = {
    procs: { 700: { pgrp: 700, sid: 700, starttime: '5', env: ownEnv } },
    onKill: clearOnKill,
  }
  const ROLLBACK_OPS = [
    '/proc/700/stat',
    '/proc/700/environ',
    'readdir',
    '/proc/net/tcp',
    '/proc/net/tcp6',
  ]
  it('rollback 的正常路徑（掃描的基準）：這 5 筆 I/O、已觀察清空', async () => {
    await fresh(ROLLBACK_SCENE, async ({ sys, f }) => {
      expect(await rollback(sys, 700, NONCE, '5', TEST_PORT)).toBe('回滾：已觀察清空')
      expect(f.ops.map((o) => o.op)).toEqual(ROLLBACK_OPS)
    })
  })
  it.each(ROLLBACK_OPS.map((op, i) => [i, op]))(
    'rollback：第 %i 筆（%s）恰好在 5000ms 或 5001ms 完成 → 之後不再開始任何 I/O、未證實；4999ms → 已觀察清空',
    async (i) => {
      for (const land of [5_000, 5_001]) {
        await fresh({ ...ROLLBACK_SCENE, landAt: { [i]: land } }, async ({ sys, f }) => {
          expect(await rollback(sys, 700, NONCE, '5', TEST_PORT)).toContain('cleanup 未證實')
          expect(f.ops.map((o) => o.op)).toEqual(ROLLBACK_OPS.slice(0, i + 1))
          expect(f.killTimes.every((t) => t < 5_000)).toBe(true)
        })
      }
      await fresh({ ...ROLLBACK_SCENE, landAt: { [i]: 4_999 } }, async ({ sys }) => {
        expect(await rollback(sys, 700, NONCE, '5', TEST_PORT)).toBe('回滾：已觀察清空')
      })
    }
  )

  /** start：pid 800 的假 child；spawn 時依帶的 nonce 補上 /proc */
  const startScene = (/** @type {FakeOptions} */ o = {}) => {
    const made = fake({ tcp: [LISTEN_V4], ...o })
    const spawn = (/** @type {any[]} */ ...args) => {
      Object.assign(made.f.procs, {
        800: {
          pgrp: 800,
          sid: 800,
          starttime: '7',
          env: { [OWNER_ENV]: args[2].env[OWNER_ENV] },
          fds: { 12: 'socket:[1]' },
        },
        [process.pid]: { pgrp: 1, sid: 1 },
      })
      const child = Object.assign(new EventEmitter(), { pid: 800, unref: () => {} })
      setImmediate(() => child.emit('spawn'))
      return child
    }
    return { made, spawn: /** @type {any} */ (spawn) }
  }
  const VERIFY_OPS = ['/proc/800/stat', `/proc/${process.pid}/stat`, '/proc/800/environ']
  it.each(VERIFY_OPS.map((op, i) => [i, op]))(
    'start 核對：第 %i 筆（%s）在 30000ms 完成 → 核對停下、不探測，接著是回滾自己的讀取',
    async (i) => {
      const { made, spawn } = startScene({ landAt: { [i]: 30_000 } })
      let probes = 0
      const r = await start(made.sys, {
        spawn,
        probe: async () => {
          probes += 1
          return true
        },
      })
      expect(r.code).toBe(1)
      expect(r.lines.join('\n')).toContain('核對不過')
      expect(r.lines.join('\n')).toContain('判定期限')
      expect(probes).toBe(0)
      // 核對若沒停，下一筆是核對自己的讀取；停了，下一筆是回滾從頭讀 stat
      expect(made.f.ops[i + 1]?.op).toBe('/proc/800/stat')
    }
  )

  it.each([
    [29_999, 0],
    [30_000, 1],
    [30_001, 1],
  ])(
    'readiness：探測在 %ims 才回 2xx → code %i（逾時的 2xx 不算，Codex R12-F2）',
    async (at, code) => {
      const { made, spawn } = startScene()
      const r = await start(made.sys, {
        spawn,
        probe: async () => {
          made.f.t = at
          return true
        },
      })
      expect(r.code, r.lines.join('\n')).toBe(code)
      if (code) expect(r.lines.join('\n')).toContain('探測到期限後才回 2xx，不算')
    }
  )
  it('readiness：睡過頭到期限 → 不再開新探測；每次探測的時限不超過當下剩餘時間', async () => {
    const { made, spawn } = startScene()
    made.sys.sleep = async (/** @type {number} */ ms) => {
      made.f.t += ms + 7
    }
    /** @type {Array<{ at: number, ms: number }>} */
    const probes = []
    const r = await start(made.sys, {
      spawn,
      probe: async (/** @type {number} */ ms) => {
        probes.push({ at: made.f.t, ms })
        made.f.t += 100
        return false
      },
    })
    expect(r.code).toBe(1)
    expect(probes.length).toBeGreaterThan(20)
    for (const p of probes) {
      expect(p.at).toBeLessThan(30_000)
      expect(p.ms).toBeLessThanOrEqual(Math.min(1_000, 30_000 - p.at))
    }
  })

  // 讀取永遠不回來（kernel 卡住）：timer 響就不再等
  it.each([
    ['state', (/** @type {string} */ p) => p.endsWith(STATE_FILE), 0, '沒有可用 state'],
    ['掃描中的 stat', (/** @type {string} */ p) => p === '/proc/601/stat', 0, '核對時就到了'],
    ['leader 的 stat', (/** @type {string} */ p) => p === '/proc/500/stat', 0, '核對時就到了'],
    ['成員的 environ', (/** @type {string} */ p) => p === '/proc/601/environ', 0, '核對時就到了'],
    ['觀察時的 tcp6', (/** @type {string} */ p) => p === '/proc/net/tcp6', 1, '沒有觀察到清空'],
  ])('stop：%s 永遠讀不完 → 等到期限就不再等、紅', async (_label, hang, kills, message) => {
    const { sys, f } = fake({ ...STOP_SCENE, hang, firingTimer: true, readCostMs: 100 })
    const r = await stop(sys)
    expect(r.code).toBe(1)
    expect(r.lines.join('\n')).toContain(message)
    expect(f.kills).toHaveLength(kills)
    const k = f.ops.findIndex((o) => o.end === undefined)
    expect(f.ops.filter((o) => o.end === undefined)).toHaveLength(1)
    // 那一筆排的 timer＝當時剩下的時間（每筆 I/O 先排 timer 再開始，所以 timers[k] 就是第 k 筆的）；之後沒有任何 I/O
    expect(f.timers).toHaveLength(f.ops.length)
    expect(f.timers[k]).toBe(10_000 - f.ops[k].start)
    expect(k).toBe(f.ops.length - 1)
  })
  it.each(VERIFY_OPS.map((op, i) => [i, op]))(
    'start 核對：第 %i 筆（%s）永遠讀不完 → timer 排的是 30 秒剩下的時間，到期限就不再等、不探測',
    async (i, op) => {
      const { made, spawn } = startScene({
        // 只卡第一次（回滾會再讀一次 stat）：cost 先記下這一筆才問 hang，所以「沒結束的同名」只有自己一筆
        hang: (p) =>
          p === op && made.f.ops.filter((o) => o.op === op && o.end === undefined).length === 1,
        firingTimer: true,
        readCostMs: 100,
      })
      let probes = 0
      const r = await start(made.sys, {
        spawn,
        probe: async () => {
          probes += 1
          return true
        },
      })
      expect(r.code).toBe(1)
      expect(r.lines.join('\n')).toContain('等到判定期限還沒完成')
      expect(probes).toBe(0)
      expect(made.f.ops[i].end).toBeUndefined()
      expect(made.f.timers[i]).toBe(30_000 - made.f.ops[i].start)
    }
  )
  it('失敗的讀取在期限後才回來 → 收據寫「期限到」並帶原本的錯誤；期限前回來 → 照讀取失敗', async () => {
    const tcp = STOP_OPS.indexOf('/proc/net/tcp')
    await fresh(
      { ...STOP_SCENE, unreadable: ['/proc/net/tcp'], landAt: { [tcp]: 10_000 } },
      async ({ sys }) => {
        const out = (await stop(sys)).lines.join('\n')
        expect(out).toContain('完成時已到判定期限，結果作廢（EACCES）')
        expect(out).not.toContain('讀 /proc 失敗')
      }
    )
    await fresh(
      { ...STOP_SCENE, unreadable: ['/proc/net/tcp'], landAt: { [tcp]: 9_999 } },
      async ({ sys }) => {
        const out = (await stop(sys)).lines.join('\n')
        expect(out).toContain('讀 /proc 失敗（EACCES）')
        expect(out).not.toContain('完成時已到判定期限')
      }
    )
  })
  it('rollback：environ 永遠讀不完 → 等到 5 秒就不再等、不送 signal、未證實', async () => {
    const { sys, f } = fake({
      ...ROLLBACK_SCENE,
      hang: (p) => p === '/proc/700/environ',
      firingTimer: true,
      readCostMs: 100,
    })
    const receipt = await rollback(sys, 700, NONCE, '5', TEST_PORT)
    expect(receipt).toContain('5 秒期限在送 signal 前就到了')
    expect(receipt).toContain('等到判定期限還沒完成')
    expect(f.kills).toEqual([])
    expect(f.ops[1].end).toBeUndefined()
    expect(f.timers[1]).toBe(5_000 - 100)
    expect(f.ops).toHaveLength(2)
  })

  it('真的 timer：讀取永遠不回來，期限一到就不再等', async () => {
    const t0 = performance.now()
    await expect(
      within(realSys, t0 + 200, '讀 x', () => new Promise(() => {}))
    ).rejects.toBeInstanceOf(DeadlinePassed)
    const elapsed = performance.now() - t0
    expect(elapsed).toBeGreaterThanOrEqual(150)
    expect(elapsed).toBeLessThan(2_000)
  })
  it('真的檔案系統：讀沒人寫的 FIFO（open 卡在 threadpool）→ 期限一到就不再等', async () => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ci-dev-server-'))
    const fifo = path.join(dir, 'never')
    execFileSync('mkfifo', [fifo])
    fifos.push(fifo)
    const t0 = performance.now()
    await expect(
      within(realSys, t0 + 300, '讀 FIFO', () => realSys.readFile(fifo))
    ).rejects.toThrow('等到判定期限還沒完成')
    expect(performance.now() - t0).toBeLessThan(3_000)
  })
})

describe('R13：CLI 從程序外看（stdout 與結束方式）', () => {
  const SCRIPT = path.resolve(import.meta.dirname, '../../scripts/ci-dev-server.mjs')
  const runCli = async (/** @type {string} */ cwd, /** @type {Record<string, string>} */ env) => {
    const t0 = performance.now()
    const child = nodeSpawn(process.execPath, [SCRIPT, 'stop'], {
      cwd,
      env: { ...process.env, ...JOB, ...env },
      stdio: ['ignore', 'pipe', 'pipe'],
    })
    let out = ''
    child.stdout.on('data', (b) => (out += b))
    // 外部看門狗：程序自己不結束才用 SIGKILL（測試看得出是哪一個結束它）
    const watchdog = setTimeout(() => child.kill('SIGKILL'), 25_000)
    const [code, signal] = await new Promise((r) => child.on('close', (c, s) => r([c, s])))
    clearTimeout(watchdog)
    return { code, signal, out, elapsed: performance.now() - t0 }
  }
  it('state 是沒人寫的 FIFO → 10 秒印出紅的原因，程序自己用 SIGTERM 結束（不卡在 uv_thread_join）', async () => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ci-dev-server-'))
    fs.mkdirSync(path.join(dir, '.tmp'))
    execFileSync('mkfifo', [path.join(dir, STATE_FILE)])
    const r = await runCli(dir, { START_OUTCOME: 'success' })
    expect(r.signal).toBe('SIGTERM')
    expect(r.code).toBeNull()
    expect(r.out).toContain('讀 state 等到判定期限還沒完成')
    expect(r.elapsed).toBeGreaterThanOrEqual(9_500)
    expect(r.elapsed).toBeLessThan(20_000)
  }, 30_000)
  it.each([
    ['start 被跳過', { START_OUTCOME: 'skipped' }, 0],
    ['沒有 state', { START_OUTCOME: 'success' }, 1],
  ])('對照：%s（沒有被放棄的讀取）→ 正常以 exit code %i 結束', async (_label, env, code) => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ci-dev-server-'))
    const r = await runCli(dir, env)
    expect(r.signal).toBeNull()
    expect(r.code).toBe(code)
  })
})

describe('R13：掃描中 pid 消失就重掃（R5「單一 PID 的 ENOENT 視為退出 race 並重掃」）', () => {
  const PROCS = {
    500: { pgrp: 500, sid: 500 },
    501: { pgrp: 500, sid: 500 },
    900: { pgrp: 1, sid: 1 },
  }
  it('沒有 pid 消失 → 只掃一次', async () => {
    const { sys, f } = fake({ procs: PROCS })
    expect((await groupMembers(sys, 500, 10_000)).map((m) => m.pid)).toEqual([500, 501])
    expect(f.readdirs).toBe(1)
  })
  it('第一次掃描有 pid 消失 → 重掃一次，用第二次的結果', async () => {
    const { sys, f } = fake({ procs: PROCS, ghosts: (k) => (k === 0 ? ['650'] : []) })
    expect((await groupMembers(sys, 500, 10_000)).map((m) => m.pid)).toEqual([500, 501])
    expect(f.readdirs).toBe(2)
  })
  it(`每次都有 pid 消失 → 最多掃 ${SCANS} 次，用最後一次（消失的不算成員）`, async () => {
    const { sys, f } = fake({ procs: PROCS, ghosts: () => ['650'] })
    expect((await groupMembers(sys, 500, 10_000)).map((m) => m.pid)).toEqual([500, 501])
    expect(f.readdirs).toBe(SCANS)
  })
  it('有 pid 消失、同一輪另一個 pid 讀不到（EACCES）→ 照樣丟錯，不被重掃蓋掉', async () => {
    const { sys, f } = fake({ procs: PROCS, ghosts: () => ['650'], unreadable: ['/proc/900/stat'] })
    await expect(groupMembers(sys, 500, 10_000)).rejects.toThrow('EACCES')
    expect(f.readdirs).toBe(1)
  })
  it('重掃也受期限約束：重掃的 readdir 開始前已到期限 → DeadlinePassed', async () => {
    const { sys, f } = fake({ procs: PROCS, ghosts: () => ['650'], landAt: { 4: 10_000 } })
    await expect(groupMembers(sys, 500, 10_000)).rejects.toBeInstanceOf(DeadlinePassed)
    expect(f.readdirs).toBe(1)
  })
  it('stop：第一次掃描的消失 pid 不影響核對與 signal', async () => {
    const { sys, f } = fake({
      state: goodState,
      procs: { 500: { pgrp: 500, sid: 500, starttime: '100' } },
      ghosts: (k) => (k === 0 ? ['650'] : []),
      onKill: clearOnKill,
    })
    const r = await stop(sys)
    expect(r.code, r.lines.join('\n')).toBe(0)
    expect(f.kills).toEqual([[-500, 'SIGTERM']])
    expect(f.readdirs).toBe(3)
  })
})

describe('PD-24：讀單一 pid 回 ESRCH 視為退出 race', () => {
  it('SIGTERM 後讀 stat 回 ESRCH → 重掃後確認清空', async () => {
    const { sys, f } = fake({
      state: goodState,
      procs: { 500: { pgrp: 500, sid: 500 } },
      onKill: clearOnKill,
      ghosts: (k) => (k === 1 ? ['500'] : []),
    })
    const readFile = sys.readFile
    const vanished = vi.fn(errno('ESRCH'))
    sys.readFile = (p) => (p === '/proc/500/stat' && f.kills.length ? vanished() : readFile(p))

    const r = await stop(sys)
    expect(r.code, r.lines.join('\n')).toBe(0)
    expect(f.kills).toEqual([[-500, 'SIGTERM']])
    expect(vanished).toHaveBeenCalledTimes(1)
    expect(f.readdirs).toBe(3)
    expect(r.lines.join('\n')).toContain('觀察到群組 500 沒有程序')
  })

  it('持續 ESRCH 最多掃三次，保留讀到的活程序', async () => {
    const { sys, f } = fake({ procs: { 500: { pgrp: 500, sid: 500 } }, ghosts: () => ['650'] })
    const readFile = sys.readFile
    sys.readFile = (p) => (p === '/proc/650/stat' ? errno('ESRCH')() : readFile(p))
    expect((await groupMembers(sys, 500, 10_000)).map((m) => m.pid)).toEqual([500])
    expect(f.readdirs).toBe(3)
  })

  it('持續 ESRCH 但群組仍有活程序 → 到期限仍紅', async () => {
    const { sys, f } = fake({
      state: goodState,
      procs: { 500: { pgrp: 500, sid: 500 } },
      ghosts: () => ['650'],
    })
    const readFile = sys.readFile
    sys.readFile = (p) => (p === '/proc/650/stat' ? errno('ESRCH')() : readFile(p))
    const r = await stop(sys)
    expect(f.kills).toEqual([[-500, 'SIGTERM']])
    expect(r.code).toBe(1)
    expect(r.lines.join('\n')).toContain('最後一次群組剩 [500(S)]')
    expect(f.t).toBe(10_000)
  })

  it('ESRCH 同輪另一個 pid 回 EACCES → 固定紅，不被重掃蓋掉', async () => {
    const { sys, f } = fake({
      procs: { 900: { pgrp: 1, sid: 1 } },
      ghosts: () => ['650'],
      unreadable: ['/proc/900/stat'],
    })
    const readFile = sys.readFile
    sys.readdir = () => {
      f.readdirs += 1
      return ['650', '900']
    }
    sys.readFile = (p) => (p === '/proc/650/stat' ? errno('ESRCH')() : readFile(p))
    await expect(groupMembers(sys, 500, 10_000)).rejects.toThrow('EACCES')
    expect(f.readdirs).toBe(1)
  })

  it.each(['/proc', '/proc/net/tcp', '/proc/net/tcp6'])(
    '%s 回 ESRCH → 紅，不能當 pid 消失',
    async (file) => {
      const { sys } = fake({ state: goodState })
      const readFile = sys.readFile
      if (file === '/proc') sys.readdir = errno('ESRCH')
      else sys.readFile = (p) => (p === file ? errno('ESRCH')() : readFile(p))
      const r = await stop(sys)
      expect(r.code).toBe(1)
      expect(r.lines.join('\n')).toContain('讀 /proc 失敗（ESRCH）')
    }
  )
})

describe('R13：readiness 探測的絕對時限（Codex R12-F2）', () => {
  // 不用「整個程序的 socket 數」做前後比較（Codex R14-F2）：前一支測試的 client socket 可能還在關，
  // 選測／換順序就會紅或假綠。改成只看這支測試自己的 server 連線歸零——client 若沒拆 socket，
  // server 端一直在送資料的那條連線就不會關，drained() 會抓到；probe 的 timer 用 spy 對 handle 核對。
  /** 跑 probe，記下它建的每一個 timer 與它收掉的 timer */
  const probeTracked = async (/** @type {number} */ ms, /** @type {number} */ port) => {
    const realSet = globalThis.setTimeout
    const realClear = globalThis.clearTimeout
    /** @type {unknown[]} */
    const made = []
    const cleared = new Set()
    vi.spyOn(globalThis, 'setTimeout').mockImplementation(
      /** @type {any} */ (
        (/** @type {any[]} */ ...a) => {
          const h = realSet(.../** @type {[any, any]} */ (a))
          made.push(h)
          return h
        }
      )
    )
    vi.spyOn(globalThis, 'clearTimeout').mockImplementation((h) => {
      cleared.add(h)
      realClear(h)
    })
    try {
      const ok = await probeOnce(ms, port)
      return { ok, made, cleared }
    } finally {
      vi.restoreAllMocks()
    }
  }
  /** 用 net 直接寫 HTTP 位元組的 server；每條連線一個 interval，連線關掉才停 */
  const rawServer = async (/** @type {(sock: import('node:net').Socket) => void} */ onConn) => {
    /** @type {Set<import('node:net').Socket>} */
    const conns = new Set()
    const server = net.createServer((sock) => {
      conns.add(sock)
      sock.on('error', () => {})
      sock.on('close', () => conns.delete(sock))
      onConn(sock)
    })
    await new Promise((r) => server.listen(0, '127.0.0.1', () => r(null)))
    const drained = async () => {
      for (let i = 0; i < 80 && conns.size > 0; i += 1) await new Promise((r) => setTimeout(r, 25))
      return conns.size
    }
    const close = async () => {
      for (const c of conns) c.destroy()
      await new Promise((r) => server.close(() => r(null)))
    }
    return { port: /** @type {any} */ (server.address()).port, drained, close }
  }
  const drip = (/** @type {import('node:net').Socket} */ sock, /** @type {string} */ chunk) => {
    const h = setInterval(() => sock.write(chunk), 20)
    sock.on('close', () => clearInterval(h))
  }

  it('server 一直送 header、永遠不送完 → probe 照絕對時限回 false；之後沒留下 socket 或 timer', async () => {
    const s = await rawServer((sock) => {
      sock.write('HTTP/1.1 200 OK\r\n')
      drip(sock, 'X-Drip: 1\r\n')
    })
    try {
      const t0 = performance.now()
      const p = await probeTracked(300, s.port)
      const elapsed = performance.now() - t0
      expect(p.ok).toBe(false)
      expect(elapsed).toBeGreaterThanOrEqual(250)
      expect(elapsed).toBeLessThan(2_000)
      expect(p.made).toHaveLength(1)
      expect(p.made.every((h) => p.cleared.has(h))).toBe(true)
      expect(await s.drained()).toBe(0)
    } finally {
      await s.close()
    }
  })
  it('server 回 200 後一直傳 body → probe 回 true；之後沒留下 socket 或探測自己的 timer', async () => {
    const s = await rawServer((sock) => {
      sock.write('HTTP/1.1 200 OK\r\nContent-Type: text/plain\r\n\r\n')
      drip(sock, 'x')
    })
    try {
      // 時限給 20 秒：成功時沒收掉 timer，它會再活 20 秒
      const p = await probeTracked(20_000, s.port)
      expect(p.ok).toBe(true)
      expect(p.made).toHaveLength(1)
      expect(p.made.every((h) => p.cleared.has(h))).toBe(true)
      expect(await s.drained()).toBe(0)
    } finally {
      await s.close()
    }
  })
})

// fixture r5 的 term-ignore 格以 143 結束：期限那一刻剛好在路上、幾微秒後就回來的讀取被算成「卡住」。
// 只有到結束時仍沒回來的才算（main 依它決定 SIGTERM 或 exit code）
describe('R13b：卡住的 I/O 只算到它回來為止', () => {
  /** 時鐘不動、timer 下一個 tick 就響 */
  const sys = /** @type {any} */ ({
    now: () => 0,
    timer: (/** @type {number} */ _ms, /** @type {() => void} */ fn) => {
      const h = setImmediate(fn)
      return () => clearImmediate(h)
    },
  })
  it('期限到時還在路上 → 算卡住；之後回來了 → 不算', async () => {
    const before = stuckIo()
    /** @type {(v: string) => void} */
    let land = () => {}
    const io = within(sys, 100, '讀 x', () => new Promise((r) => (land = r)))
    await expect(io).rejects.toBeInstanceOf(DeadlinePassed)
    expect(stuckIo()).toBe(before + 1)
    land('late')
    await new Promise((r) => setImmediate(r))
    expect(stuckIo()).toBe(before)
  })
  it('失敗回來也一樣不算', async () => {
    const before = stuckIo()
    /** @type {(e: Error) => void} */
    let fail = () => {}
    const io = within(sys, 100, '讀 x', () => new Promise((_r, j) => (fail = j)))
    await expect(io).rejects.toBeInstanceOf(DeadlinePassed)
    expect(stuckIo()).toBe(before + 1)
    fail(new Error('EIO'))
    await new Promise((r) => setImmediate(r))
    expect(stuckIo()).toBe(before)
  })
  it('一直沒回來 → 一直算卡住', async () => {
    const before = stuckIo()
    await expect(within(sys, 100, '讀 x', () => new Promise(() => {}))).rejects.toBeInstanceOf(
      DeadlinePassed
    )
    await new Promise((r) => setImmediate(r))
    expect(stuckIo()).toBe(before + 1)
  })
  it('期限前回來 → 從來不算', async () => {
    const before = stuckIo()
    expect(await within(sys, 100, '讀 x', () => 'ok')).toBe('ok')
    expect(stuckIo()).toBe(before)
  })
})

// Codex R14-F1：入口查完期限到真的呼叫 fn 之間隔一個 microtask，呼叫前要再查一次
describe('R14：呼叫 fn 前再查一次期限（Codex R14-F1）', () => {
  /** 依序回傳 times 裡的時間點，用完就停在最後一個；timer 預設不響 */
  const seqSys = (
    /** @type {number[]} */ times,
    /** @type {(ms: number, fire: () => void) => () => void} */ timer = () => () => {}
  ) => {
    let last = times[0]
    return /** @type {any} */ ({
      now: () => {
        if (times.length) last = /** @type {number} */ (times.shift())
        return last
      },
      timer,
    })
  }
  it('入口時還剩 1ms、到要呼叫 fn 時已到期限 → 不呼叫 fn、DeadlinePassed、不算卡住', async () => {
    const before = stuckIo()
    let calls = 0
    const fn = () => {
      calls += 1
      return 'v'
    }
    await expect(within(seqSys([9_999, 10_000]), 10_000, '讀 x', fn)).rejects.toThrow(
      '開始前就到了判定期限'
    )
    expect(calls).toBe(0)
    expect(stuckIo()).toBe(before)
  })
  it('入口時已恰好到期限 → 不排 timer、不呼叫 fn（入口檢查本身也要擋，不只靠呼叫前那次）', async () => {
    let timers = 0
    let calls = 0
    const sys = seqSys([10_000], () => {
      timers += 1
      return () => {}
    })
    const fn = () => {
      calls += 1
      return 'v'
    }
    await expect(within(sys, 10_000, '讀 x', fn)).rejects.toThrow('開始前就到了判定期限')
    expect(timers).toBe(0)
    expect(calls).toBe(0)
  })
  it('對照：呼叫前仍有剩餘時間 → 呼叫一次、拿到值', async () => {
    let calls = 0
    const fn = () => {
      calls += 1
      return 'v'
    }
    expect(await within(seqSys([9_998, 9_999, 9_999]), 10_000, '讀 x', fn)).toBe('v')
    expect(calls).toBe(1)
  })
  it('timer 在 fn 開始前就響了 → 不呼叫 fn、不算卡住', async () => {
    const before = stuckIo()
    let calls = 0
    const fireNow = (/** @type {number} */ _ms, /** @type {() => void} */ fire) => {
      fire()
      return () => {}
    }
    const fn = () => {
      calls += 1
      return new Promise(() => {})
    }
    await expect(within(seqSys([0], fireNow), 10_000, '讀 x', fn)).rejects.toThrow(
      '等到判定期限還沒完成'
    )
    await new Promise((r) => setImmediate(r))
    expect(calls).toBe(0)
    expect(stuckIo()).toBe(before)
  })
})
