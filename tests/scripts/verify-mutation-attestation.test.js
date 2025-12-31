// @ts-check
import { describe, it, expect } from 'vitest'
import {
  mkdtempSync,
  writeFileSync,
  rmSync,
  readFileSync,
  readdirSync,
  symlinkSync,
  mkdirSync,
  existsSync,
} from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import { createHash } from 'node:crypto'
import { execFileSync } from 'node:child_process'

const VERIFIER = path.join(process.cwd(), 'scripts/verify-mutation-attestation.mjs')
const CLOCK_PRELOAD = path.join(process.cwd(), 'tests/fixtures/fixed-clock-preload.mjs')
const P = 'vX-'

const blobSha = (buf) => createHash('sha1').update(`blob ${buf.length}\0`).update(buf).digest('hex')

const hex = (n) =>
  String(n)
    .padStart(40, '0')
    .slice(-40)
    .replace(/[^0-9a-f]/g, '0')

/**
 * 合成一個**完整且合法**的 bundle。
 *
 * 為什麼用合成而不是拿真 evidence：真 evidence 住在 gitignore 的 `.tmp/`，
 * CI 上不存在；而且「測試依賴一份不在版控裡的檔案」本身就是這支 verifier
 * 要擋的那種形狀。合成 fixture 讓乾淨對照組在任何機器上都成立。
 */
function buildBundle(dir, mutate = () => {}) {
  const stages = [
    'provenance',
    'mutation',
    'vitest-full',
    'eslint',
    'provenance-selftest',
    'gate-selftest',
    'd8',
  ]
  /** @type {Record<string,string>} */
  const files = {}
  for (const s of stages) files[`${P}${s}.log`] = `stage ${s} ok\n`
  files[`${P}observed.txt`] = 'status=complete\nrunner_exit=0\nrun_dir=/tmp/x\n'
  files[`${P}caller-exit.txt`] = '0\n'
  files[`${P}final-ignored.txt`] =
    'added_total\t0\nremoved_total\t0\nmodified_total\t1\n' +
    'added_outside_tmp\t0\nremoved_outside_tmp\t0\nmodified_outside_tmp\t1\n' +
    'modified_path\tlogs/known-test.jsonl\n'
  files[`${P}final-tracked-status.txt`] = ''
  const caseRow = {
    id: 'M1',
    desc: 'demo',
    file: 'x.mjs',
    sha_before: hex('a1'),
    sha_mutated: hex('b2'),
    sha_restored: hex('a1'),
    restored_ok: true,
    gate_exit: 0,
    test_exit: 1,
    verdict: 'KILLED',
    expect_test: 'demo suite demo case',
    expect_sig: 'expected 1 to be 2',
    failed_msgs: [{ test: 'demo suite demo case', msgs: ['AssertionError: expected 1 to be 2'] }],
  }
  files[`${P}mutation-receipts.jsonl`] =
    JSON.stringify({ record: 'preflight', expected_tree: hex('c3') }) +
    '\n' +
    JSON.stringify(caseRow) +
    '\n' +
    JSON.stringify({
      record: 'postflight',
      killed: '1/1',
      unexpected_failures: 0,
      baseline_skipped: 0,
      global_dirty_count_after: 0,
    }) +
    '\n'
  files[`${P}provenance.log`] = '[provenance] 1 條綁定\n[provenance] 全部通過\n'
  files[`${P}d8.json`] =
    JSON.stringify(
      {
        record: 'd8',
        base: hex('d4'),
        base_is_origin_main: true,
        tree: hex('c3'),
        candidate: hex('ca'),
        candidate_file_count: 10,
        artifact_hashes: {
          [`${P}caller-exit.txt`]: blobSha(Buffer.from(files[`${P}caller-exit.txt`])),
          [`${P}final-tracked-status.txt`]: blobSha(
            Buffer.from(files[`${P}final-tracked-status.txt`])
          ),
        },
        runner: {
          summary_exit: 0,
          unexpected_failures: 0,
          baseline_skipped: 0,
          runner_exit_observed_by_caller: 0,
          caller_observation_artifact: `${P}observed.txt`,
          caller_observation_sha: blobSha(
            Buffer.from('status=complete\nrunner_exit=0\nrun_dir=/tmp/x\n')
          ),
        },
      },
      null,
      2
    ) + '\n'

  mutate(files)

  for (const [name, body] of Object.entries(files)) {
    writeFileSync(path.join(dir, name), body)
  }
  // stages.tsv 的 log sha 必須對得上**寫出去之後**的檔案。
  const rows = stages.map((s) => {
    const body = files[`${P}${s}.log`] ?? ''
    return `${s}\t0\t${blobSha(Buffer.from(body))}`
  })
  writeFileSync(path.join(dir, `${P}stages.tsv`), rows.join('\n') + '\n')
  // digest 最後算，涵蓋除了它自己以外的每一個檔。
  const names = readdirSync(dir)
    .filter((f) => f !== `${P}evidence-digest.txt`)
    .sort()
  const digest =
    names.map((f) => `${blobSha(readFileSync(path.join(dir, f)))}  ${f}`).join('\n') + '\n'
  writeFileSync(path.join(dir, `${P}evidence-digest.txt`), digest)
}

/** 合成 bundle 的外部錨點——它們刻意**不**從 bundle 讀，那正是重點。 */
const PINS = { base: hex('d4'), tree: hex('c3'), cases: '1', candidate: hex('ca') }

/** 直接跑 verifier，不塞預設 policy——給「policy 檔本身不見」那一組用。 */
function execSyncCapture(args, cwd = process.cwd()) {
  try {
    // ⚠️ 成功時的 stdout 也要收：ATTESTED 那一行的**措辭**本身就是被驗的東西
    // （降級有沒有講出來）。丟掉成功輸出的話，那條斷言永遠拿到空字串。
    const out = execFileSync(process.execPath, args, { stdio: 'pipe', cwd })
    return { code: 0, out: String(out ?? '') }
  } catch (e) {
    return { code: e.status ?? 1, out: String(e.stderr ?? '') + String(e.stdout ?? '') }
  }
}

function runVerifier(dir, extra = [], policyBody = null, clock = null) {
  // ⚠️ `arg()` 取**第一個**出現的旗標，所以預設值必須先讓位給 extra，
  // 不然「用 extra 覆寫」會靜默無效（我第一版就是這樣，測試綠得莫名其妙）。
  const overridden = new Set(extra.filter((x) => String(x).startsWith('--')))
  const defaults = []
  if (!overridden.has('--base')) defaults.push('--base', PINS.base)
  if (!overridden.has('--tree')) defaults.push('--tree', PINS.tree)
  if (!overridden.has('--expected-cases')) defaults.push('--expected-cases', PINS.cases)
  // strong mode 現在必填 `--candidate`；`--expected-digest` 缺席要顯式承認。
  if (!overridden.has('--candidate')) defaults.push('--candidate', PINS.candidate)
  if (!overridden.has('--expected-digest') && !overridden.has('--digest-not-pinned')) {
    defaults.push('--digest-not-pinned')
  }
  // 自測用**自己的最小 policy**：版控那份是給真實 run 的，
  // 合成 bundle 不會命中它的每一條，而「零命中也擋」是刻意的設計。
  const policyPath = path.join(dir, '..', `policy-${path.basename(dir)}.tsv`)
  writeFileSync(
    policyPath,
    policyBody ?? 'modified\tpath:logs/known-test.jsonl\t#1069\t2099-12-31\t1\n'
  )
  const args = [VERIFIER, '--bundle', dir, '--policy', policyPath, ...extra, ...defaults]
  // followups #25：要固定「現在」時，用 preload 換時鐘、從程序外跑真的 CLI
  const nodeArgs = clock ? ['--import', CLOCK_PRELOAD, ...args] : args
  const env = clock ? { ...process.env, FIXED_CLOCK_ISO: clock.iso, TZ: clock.tz } : process.env
  try {
    execFileSync(process.execPath, nodeArgs, { stdio: 'pipe', env })
    return { code: 0, out: '' }
  } catch (e) {
    return { code: e.status ?? 1, out: String(e.stderr ?? '') + String(e.stdout ?? '') }
  }
}

/** @type {Array<{name: string, expect: 'pass'|'block', reason?: string, doctor?: (f: any, dir: string) => void, after?: (dir: string) => void}>} */
const CASES = [
  { name: '乾淨對照組（必須通過，否則下面每一條都沒有意義）', expect: 'pass' },
  {
    name: '觀測檔重複 key',
    expect: 'block',
    reason: '重複的 key',
    doctor: (f) => {
      f[`${P}observed.txt`] = 'status=complete\nrunner_exit=9\nrunner_exit=0\nrun_dir=/tmp/x\n'
    },
  },
  {
    name: 'observed runner_exit 非 0',
    expect: 'block',
    reason: 'runner_exit=9',
    doctor: (f) => {
      f[`${P}observed.txt`] = 'status=complete\nrunner_exit=9\nrun_dir=/tmp/x\n'
    },
  },
  {
    name: 'caller-exit 與觀測檔不一致',
    expect: 'block',
    reason: '不一致',
    doctor: (f) => {
      f[`${P}caller-exit.txt`] = '9\n'
    },
  },
  {
    name: '收據被截斷（postflight 仍宣告完整數）',
    expect: 'block',
    reason: '被截斷',
    doctor: (f) => {
      const ls = f[`${P}mutation-receipts.jsonl`].split('\n').filter(Boolean)
      const post = JSON.parse(ls[2])
      post.killed = '5/5'
      f[`${P}mutation-receipts.jsonl`] = [ls[0], ls[1], JSON.stringify(post)].join('\n') + '\n'
    },
  },
  {
    name: 'case 沒有還原',
    expect: 'block',
    reason: '沒有還原',
    doctor: (f) => {
      const ls = f[`${P}mutation-receipts.jsonl`].split('\n').filter(Boolean)
      const c = JSON.parse(ls[1])
      c.sha_restored = hex('ff')
      f[`${P}mutation-receipts.jsonl`] = [ls[0], JSON.stringify(c), ls[2]].join('\n') + '\n'
    },
  },
  {
    name: '宣告的測試不在失敗清單裡（別支測試代打）',
    expect: 'block',
    reason: '不在失敗清單裡',
    doctor: (f) => {
      const ls = f[`${P}mutation-receipts.jsonl`].split('\n').filter(Boolean)
      const c = JSON.parse(ls[1])
      c.failed_msgs = [{ test: '別支測試', msgs: ['AssertionError: expected 1 to be 2'] }]
      f[`${P}mutation-receipts.jsonl`] = [ls[0], JSON.stringify(c), ls[2]].join('\n') + '\n'
    },
  },
  {
    name: '宣告的測試紅了但訊息裡沒有宣告的 token',
    expect: 'block',
    reason: '沒有宣告的 token',
    doctor: (f) => {
      const ls = f[`${P}mutation-receipts.jsonl`].split('\n').filter(Boolean)
      const c = JSON.parse(ls[1])
      c.failed_msgs = [{ test: c.expect_test, msgs: ['完全無關'] }]
      f[`${P}mutation-receipts.jsonl`] = [ls[0], JSON.stringify(c), ls[2]].join('\n') + '\n'
    },
  },
  {
    name: 'postflight 缺 unexpected_failures',
    expect: 'block',
    reason: '不是數字',
    doctor: (f) => {
      const ls = f[`${P}mutation-receipts.jsonl`].split('\n').filter(Boolean)
      const q = JSON.parse(ls[2])
      delete q.unexpected_failures
      f[`${P}mutation-receipts.jsonl`] = [ls[0], ls[1], JSON.stringify(q)].join('\n') + '\n'
    },
  },
  {
    name: 'hygiene count 說 0 但 path 還在',
    expect: 'block',
    reason: '對不起來',
    doctor: (f) => {
      f[`${P}final-ignored.txt`] = f[`${P}final-ignored.txt`].replace(
        'modified_outside_tmp\t1',
        'modified_outside_tmp\t0'
      )
    },
  },
  {
    name: '.tmp/ 外新增了 policy 沒列的 ignored 檔',
    expect: 'block',
    reason: 'policy 沒有列的',
    doctor: (f) => {
      f[`${P}final-ignored.txt`] =
        f[`${P}final-ignored.txt`].replace('added_outside_tmp\t0', 'added_outside_tmp\t1') +
        'added_path\tdocs/evil.txt\n'
    },
  },
  {
    name: '跑完之後有 .tmp/ 外的 untracked 檔',
    expect: 'block',
    reason: 'untracked',
    doctor: (f) => {
      f[`${P}final-tracked-status.txt`] = '?? docs/evil.txt\n'
    },
  },
  {
    name: 'd8 說 base 不是 origin/main',
    expect: 'block',
    reason: 'base 不是 origin/main',
    doctor: (f) => {
      const d = JSON.parse(f[`${P}d8.json`])
      d.base_is_origin_main = false
      f[`${P}d8.json`] = JSON.stringify(d, null, 2) + '\n'
    },
  },
  {
    name: 'd8 引用的觀測檔 sha 對不上',
    expect: 'block',
    reason: '不是同一份觀測',
    doctor: (f) => {
      const d = JSON.parse(f[`${P}d8.json`])
      d.runner.caller_observation_sha = hex('ee')
      f[`${P}d8.json`] = JSON.stringify(d, null, 2) + '\n'
    },
  },
  // 下面兩條在 bundle 寫完之後才動，模擬「封存之後被改」。
  {
    name: 'digest 之後被改掉的檔案',
    expect: 'block',
    reason: 'digest 對不上',
    after: (dir) => {
      writeFileSync(path.join(dir, `${P}eslint.log`), 'tampered\n')
    },
  },
  {
    name: 'bundle 裡多一個沒被 digest 列到的檔案',
    expect: 'block',
    reason: '沒被 digest 列到',
    after: (dir) => {
      writeFileSync(path.join(dir, `${P}sneaky.log`), 'x\n')
    },
  },
  // ── Codex R48 P0：重算 digest 的偽造 bundle ────────────────────────────
  {
    name: 'R48 收據縮成一筆且 postflight 一起改小（內部完全自洽）',
    expect: 'block',
    reason: '與外部釘住的',
    doctor: (f) => {
      const ls = f[`${P}mutation-receipts.jsonl`].split('\n').filter(Boolean)
      const c = JSON.parse(ls[1])
      c.id = 'FAKE1'
      const q = JSON.parse(ls[2])
      q.killed = '1/1'
      f[`${P}mutation-receipts.jsonl`] =
        [ls[0], JSON.stringify(c), JSON.stringify(q)].join('\n') + '\n'
    },
    extra: ['--expected-cases', '148'],
  },
  {
    name: 'R48 d8 的 base/tree 全改假（bundle 內部仍自洽）',
    expect: 'block',
    reason: '與外部釘住的',
    doctor: (f) => {
      const d = JSON.parse(f[`${P}d8.json`])
      d.base = hex('99')
      d.tree = hex('88')
      f[`${P}d8.json`] = JSON.stringify(d, null, 2) + '\n'
    },
  },
  {
    name: 'R48 digest 條目指到 bundle 外',
    expect: 'block',
    reason: '不是 bundle 內的單層檔名',
    after: (dir) => {
      const f = path.join(dir, `${P}evidence-digest.txt`)
      writeFileSync(f, readFileSync(f, 'utf8') + `${hex('77')}  ../outside.txt\n`)
    },
  },
  {
    name: 'R48 bundle 裡放 top-level symlink',
    expect: 'block',
    reason: 'symlink',
    after: (dir) => {
      symlinkSync('/etc/hosts', path.join(dir, `${P}sneaky-link.log`))
    },
  },
  {
    name: 'R48 bundle 裡放子目錄',
    expect: 'block',
    reason: '子目錄',
    after: (dir) => {
      mkdirSync(path.join(dir, 'nested'))
    },
  },
  {
    name: 'R48 竄改後重算 digest（內部自洽）→ 靠外部釘住的 digest sha 擋',
    expect: 'block',
    reason: '與外部釘住的',
    after: (dir) => {
      writeFileSync(path.join(dir, `${P}eslint.log`), 'tampered but digest recomputed\n')
      const names = readdirSync(dir)
        .filter((x) => x !== `${P}evidence-digest.txt`)
        .sort()
      const digest =
        names.map((x) => `${blobSha(readFileSync(path.join(dir, x)))}  ${x}`).join('\n') + '\n'
      writeFileSync(path.join(dir, `${P}evidence-digest.txt`), digest)
    },
    extra: ['--expected-digest', hex('66')],
  },
  // ── PR-0e：三個 fail-open ───────────────────────────────────────────────
  {
    name: '刪掉 d8.candidate（缺欄位不等於通過）',
    expect: 'block',
    reason: '沒有合法的 candidate',
    doctor: (f) => {
      const d = JSON.parse(f[`${P}d8.json`])
      delete d.candidate
      f[`${P}d8.json`] = JSON.stringify(d, null, 2) + '\n'
    },
  },
  {
    name: 'd8.candidate 與外部釘住的不符',
    expect: 'block',
    reason: 'candidate 與外部釘住的不符',
    doctor: (f) => {
      const d = JSON.parse(f[`${P}d8.json`])
      d.candidate = hex('bb')
      f[`${P}d8.json`] = JSON.stringify(d, null, 2) + '\n'
    },
  },
  {
    name: '觀測檔名用 ../ 指到 bundle 外',
    expect: 'block',
    reason: '含路徑分隔符或跳脫',
    doctor: (f) => {
      const d = JSON.parse(f[`${P}d8.json`])
      d.runner.caller_observation_artifact = '../outside.txt'
      f[`${P}d8.json`] = JSON.stringify(d, null, 2) + '\n'
    },
  },

  // ── PR-0c：受版控 policy 的三條 ────────────────────────────────────────
  {
    name: 'policy 條目超過 cardinality 上限',
    expect: 'block',
    reason: 'cardinality',
    doctor: (f) => {
      f[`${P}final-ignored.txt`] =
        f[`${P}final-ignored.txt`].replace('modified_outside_tmp\t1', 'modified_outside_tmp\t2') +
        'modified_path\tlogs/known-test.jsonl\n'
    },
  },
  {
    name: 'policy 條目已過期',
    expect: 'block',
    reason: '已過期',
    policy: 'modified\tpath:logs/known-test.jsonl\t#1069\t2020-01-01\t1\n',
  },
  {
    name: 'policy 條目這一輪零命中（清單過期了）',
    expect: 'block',
    reason: '零命中',
    policy:
      'modified\tpath:logs/known-test.jsonl\t#1069\t2099-12-31\t1\n' +
      'removed\tpath:data/never-happens.json\t#1069\t2099-12-31\t1\n',
  },
  {
    name: '階段被截斷（少了最後兩個）',
    expect: 'block',
    reason: '階段序列不符',
    after: (dir) => {
      const f = path.join(dir, `${P}stages.tsv`)
      const rows = readFileSync(f, 'utf8').split('\n').filter(Boolean)
      writeFileSync(f, rows.slice(0, 5).join('\n') + '\n')
    },
  },
]

// ── policy 檔本身不見的時候，錯誤理由必須指對地方 ──────────────────────
//
// ⚠️ 舊版是 `if (existsSync(POLICY_PATH))`：讀不到就**靜默當成空 policy**。
// 那有兩個後果，而且方向相反：
//   · 有 ignored 改動時 → 每一條合法路徑都被報成「policy 沒有列」，
//     訊息把人指去查 policy 內容，真正的問題卻是根本沒讀到（實測九條全誤報）
//   · 沒有 ignored 改動時 → **直接通過**，而且沒有任何訊號
// 「擋下來但理由不對」跟沒擋一樣危險，所以這一條驗的是**理由**，不只是有沒有擋。
describe('policy 檔不見時要 fail closed，而且理由要指對地方', () => {
  it('policy 路徑不存在 → 以「找不到 policy」失敗，不是以「policy 沒有列」失敗', () => {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'attest-nopolicy-'))
    try {
      buildBundle(dir, () => {})
      const missing = path.join(dir, '..', 'this-policy-does-not-exist.tsv')
      const r = execSyncCapture([
        VERIFIER,
        '--bundle',
        dir,
        '--policy',
        missing,
        '--base',
        PINS.base,
        '--tree',
        PINS.tree,
        '--expected-cases',
        PINS.cases,
        '--candidate',
        PINS.candidate,
        '--digest-not-pinned',
      ])
      expect(r.code, '應該擋下但通過了').not.toBe(0)
      expect(r.out).toContain('找不到污染 policy')
      expect(r.out).not.toContain('policy 沒有列的')
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('不給 --policy 時預設路徑跟著 verifier 走，不跟著 cwd 走', () => {
    // 從一個**不是 repo root** 的 cwd 呼叫。舊版會在那裡找 `config/…` 找不到，
    // 然後靜默用空 policy 跑；現在必須讀到版控裡那一份，所以不會出現「找不到 policy」。
    const dir = mkdtempSync(path.join(os.tmpdir(), 'attest-cwd-'))
    try {
      buildBundle(dir, () => {})
      const r = execSyncCapture(
        [
          VERIFIER,
          '--bundle',
          dir,
          '--base',
          PINS.base,
          '--tree',
          PINS.tree,
          '--expected-cases',
          PINS.cases,
          '--candidate',
          PINS.candidate,
          '--digest-not-pinned',
        ],
        os.tmpdir()
      )
      expect(r.out).not.toContain('找不到污染 policy')
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })
})

// ── PR-0e：三個 fail-open ────────────────────────────────────────────────
describe('外部錨點缺席時要 fail closed，不得靜默降級', () => {
  it('沒有 --candidate → 拒跑（bundle 綁不到任何一顆 commit）', () => {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'attest-nocand-'))
    try {
      buildBundle(dir, () => {})
      const r = execSyncCapture([
        VERIFIER,
        '--bundle',
        dir,
        '--base',
        PINS.base,
        '--tree',
        PINS.tree,
        '--expected-cases',
        PINS.cases,
        '--digest-not-pinned',
      ])
      expect(r.code).not.toBe(0)
      expect(r.out).toContain('--candidate')
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('沒有 --expected-digest 也沒有承認 → 拒跑（「改內容再重算」那條路是開的）', () => {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'attest-nodigest-'))
    try {
      buildBundle(dir, () => {})
      const r = execSyncCapture([
        VERIFIER,
        '--bundle',
        dir,
        '--base',
        PINS.base,
        '--tree',
        PINS.tree,
        '--expected-cases',
        PINS.cases,
        '--candidate',
        PINS.candidate,
      ])
      expect(r.code).not.toBe(0)
      expect(r.out).toContain('--digest-not-pinned')
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('用 --digest-not-pinned 通過時，輸出必須把降級講出來', () => {
    // 「可以合法缺席」跟「缺席不用講」是兩件事。ATTESTED 這個字不能蓋掉範圍。
    const dir = mkdtempSync(path.join(os.tmpdir(), 'attest-ack-'))
    try {
      buildBundle(dir, () => {})
      const policyPath = path.join(dir, '..', 'policy-ack.tsv')
      writeFileSync(policyPath, 'modified\tpath:logs/known-test.jsonl\t#1069\t2099-12-31\t1\n')
      const r = execSyncCapture([
        VERIFIER,
        '--bundle',
        dir,
        '--policy',
        policyPath,
        '--base',
        PINS.base,
        '--tree',
        PINS.tree,
        '--expected-cases',
        PINS.cases,
        '--candidate',
        PINS.candidate,
        '--digest-not-pinned',
      ])
      expect(r.code, r.out).toBe(0)
      expect(r.out).toContain('digest 未被外部釘住')
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })
})

// followups #25：policy 的 expiry 是台北日、含當天。舊碼比 UTC 日，台北 00:00–08:00 還把昨天到期的條目當有效。
// 期望值寫死：UTC 2026-09-30 15:59:59 ＝ 台北 09-30 23:59:59；16:00:00 ＝ 台北 10-01 00:00；
// 23:59:59 ＝ 台北 10-01 07:59:59（UTC 還是 09-30）。
describe('policy expiry 是台北日曆、含到期日當天', () => {
  const policyExpiring = (day) => `modified\tpath:logs/known-test.jsonl\t#1069\t${day}\t1\n`
  // [現在, expiry, 預期, 預期的台北今天]；跨年、閏日是 Codex R5 BOUNDARY_MATRIX 要求固化的
  const cases = [
    ['2026-09-30T15:59:59Z', '2026-09-30', 'pass', '2026-09-30'],
    ['2026-09-30T16:00:00Z', '2026-09-30', 'block', '2026-10-01'],
    ['2026-09-30T23:59:59Z', '2026-09-30', 'block', '2026-10-01'],
    ['2026-09-30T23:59:59Z', '2026-10-01', 'pass', '2026-10-01'],
    ['2026-12-31T16:00:00Z', '2026-12-31', 'block', '2027-01-01'],
    ['2028-02-28T16:00:00Z', '2028-02-28', 'block', '2028-02-29'],
    ['2028-02-28T16:00:00Z', '2028-02-29', 'pass', '2028-02-29'],
  ].flatMap(([iso, expiry, want, today]) =>
    ['UTC', 'Pacific/Honolulu', 'Asia/Taipei'].map((tz) => [iso, tz, expiry, want, today])
  )
  it.each(cases)(
    '現在 %s、主機 TZ=%s、expiry=%s → %s（台北今天 %s）',
    (iso, tz, expiry, want, today) => {
      const dir = mkdtempSync(path.join(os.tmpdir(), 'attest-'))
      try {
        buildBundle(dir)
        const r = runVerifier(dir, [], policyExpiring(expiry), { iso, tz })
        if (want === 'pass') {
          expect(r.code, r.out).toBe(0)
        } else {
          expect(r.code, '應該擋下但通過了').not.toBe(0)
          expect(r.out).toContain(`policy 條目已過期（${expiry}，台北今天 ${today}`)
        }
      } finally {
        rmSync(dir, { recursive: true, force: true })
      }
    }
  )
})

describe('verify-mutation-attestation 的 gate 行為', () => {
  for (const c of CASES) {
    it(`${c.expect === 'pass' ? '應通過' : '應擋下'}：${c.name}`, () => {
      const dir = mkdtempSync(path.join(os.tmpdir(), 'attest-'))
      try {
        buildBundle(dir, c.doctor ?? (() => {}))
        if (c.after) c.after(dir)
        const r = runVerifier(dir, c.extra ?? [], c.policy ?? null)
        if (c.expect === 'pass') {
          expect(r.code, r.out).toBe(0)
        } else {
          expect(r.code, `應該擋下但通過了`).not.toBe(0)
          if (c.reason) expect(r.out).toContain(c.reason)
        }
      } finally {
        rmSync(dir, { recursive: true, force: true })
      }
    })
  }
})

describe('#1086 artifact_hashes 必須讀回對帳', () => {
  const evidence = `${P}final-tracked-status.txt`

  function editReceipt(files, edit) {
    const d8 = JSON.parse(files[`${P}d8.json`])
    edit(d8)
    files[`${P}d8.json`] = JSON.stringify(d8, null, 2) + '\n'
  }

  // 仍跑真正的子程序，並收成功輸出；policy 放 bundle 外避免污染 digest。
  function verify(doctor = () => {}, after = () => {}, schemaOnly = false) {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'attest-hashes-'))
    const policyPath = path.join(dir, '..', `policy-${path.basename(dir)}.tsv`)
    try {
      buildBundle(dir, doctor)
      after(dir)
      writeFileSync(policyPath, 'modified\tpath:logs/known-test.jsonl\t#1069\t2099-12-31\t1\n')
      const mode = schemaOnly
        ? ['--schema-only']
        : [
            '--base',
            PINS.base,
            '--tree',
            PINS.tree,
            '--expected-cases',
            PINS.cases,
            '--candidate',
            PINS.candidate,
            '--digest-not-pinned',
          ]
      return execSyncCapture([VERIFIER, '--bundle', dir, '--policy', policyPath, ...mode])
    } finally {
      rmSync(dir, { recursive: true, force: true })
      rmSync(policyPath, { force: true })
    }
  }

  function expectBlocked(r, reason) {
    expect(r.code, r.out).toBe(1)
    expect(r.out).toContain(reason)
    expect(r.out).not.toContain('ATTESTED')
    expect(r.out).not.toContain('SCHEMA-ONLY')
  }

  it('兩份證據宣告正確 → ATTESTED（不要求列出 D8 之後的檔案）', () => {
    const r = verify()
    expect(r.code, r.out).toBe(0)
    expect(r.out).toContain('ATTESTED')
  })

  it('第二筆宣告值錯一個字元 → 拒簽並列出檔名與兩個 SHA 前 12 碼', () => {
    const actual = blobSha(Buffer.from(''))
    const declared = (actual[0] === '0' ? '1' : '0') + actual.slice(1)
    const r = verify((f) =>
      editReceipt(f, (d8) => {
        d8.artifact_hashes[evidence] = declared
      })
    )
    expectBlocked(r, `d8 artifact_hashes 對不上：${evidence}`)
    expect(r.out).toContain(`宣告 ${declared.slice(0, 12)}… 實際 ${actual.slice(0, 12)}…`)
    expect(r.out).toContain('1 項不合格')
  })

  it('D8 之後證據多一個 byte，宣告不變、digest 重算 → 仍拒簽', () => {
    const r = verify(
      () => {},
      (dir) => {
        // 空檔改成一個空白不影響 hygiene；digest 也重算，避免其他 gate 代打。
        writeFileSync(path.join(dir, evidence), ' ')
        const names = readdirSync(dir)
          .filter((f) => f !== `${P}evidence-digest.txt`)
          .sort()
        const digest =
          names.map((f) => `${blobSha(readFileSync(path.join(dir, f)))}  ${f}`).join('\n') + '\n'
        writeFileSync(path.join(dir, `${P}evidence-digest.txt`), digest)
      }
    )
    expectBlocked(r, `d8 artifact_hashes 對不上：${evidence}`)
    expect(r.out).toContain('1 項不合格')
    expect(r.out).not.toContain('digest 對不上')
  })

  it('宣告不存在的檔案 → 拒簽（缺檔不是通過）', () => {
    const name = `${P}missing.txt`
    const r = verify((f) =>
      editReceipt(f, (d8) => {
        d8.artifact_hashes[name] = hex('ab')
      })
    )
    expectBlocked(r, `d8 artifact_hashes 列的檔案不存在或無法檢查：${name}`)
    expect(r.out).toContain('1 項不合格')
  })

  for (const key of ['../x', 'a/b', '.hidden', '', 'a\\b', '.', '..']) {
    it(`key ${JSON.stringify(key)} → 拒簽，不解析成路徑`, () => {
      const r = verify((f) =>
        editReceipt(f, (d8) => {
          d8.artifact_hashes[key] = hex('ab')
        })
      )
      expectBlocked(r, `d8 artifact_hashes 的 key 不是 bundle 內的單層檔名：${JSON.stringify(key)}`)
      expect(r.out).toContain('1 項不合格')
    })
  }

  for (const [name, value] of [
    ['太短', 'abc'],
    ['大寫', 'A'.repeat(40)],
    ['非 hex', 'g'.repeat(40)],
    ['數字', 123],
    ['陣列', Array(40).fill('a')],
  ]) {
    it(`value ${name} → 拒簽`, () => {
      const r = verify((f) =>
        editReceipt(f, (d8) => {
          d8.artifact_hashes[evidence] = value
        })
      )
      expectBlocked(r, `d8 artifact_hashes 的 ${evidence} 不是 40 位小寫 hex`)
      expect(r.out).toContain('1 項不合格')
    })
  }

  it('artifact_hashes 欄位缺席 → 拒簽', () => {
    const r = verify((f) =>
      editReceipt(f, (d8) => {
        delete d8.artifact_hashes
      })
    )
    expectBlocked(r, 'd8.json 缺 artifact_hashes')
    expect(r.out).toContain('1 項不合格')
  })

  for (const [name, value, reason] of [
    ['空物件', {}, 'artifact_hashes 是空物件'],
    ['陣列', [], 'artifact_hashes 不是 plain object（收到 陣列）'],
    ['null', null, 'artifact_hashes 不是 plain object（收到 null）'],
    ['字串', 'abc', 'artifact_hashes 不是 plain object（收到 string）'],
    ['數字', 123, 'artifact_hashes 不是 plain object（收到 number）'],
    ['布林', true, 'artifact_hashes 不是 plain object（收到 boolean）'],
  ]) {
    it(`artifact_hashes 是${name} → 拒簽`, () => {
      const r = verify((f) =>
        editReceipt(f, (d8) => {
          d8.artifact_hashes = value
        })
      )
      expectBlocked(r, reason)
      expect(r.out).toContain('1 項不合格')
    })
  }

  it('宣告指向 bundle 裡的 symlink → 新舊 gate 都拒簽，不讀取連結', () => {
    const name = `${P}linked.txt`
    const r = verify(
      (f) =>
        editReceipt(f, (d8) => {
          d8.artifact_hashes[name] = blobSha(Buffer.from(f[`${P}caller-exit.txt`]))
        }),
      (dir) => {
        symlinkSync(path.join(dir, `${P}caller-exit.txt`), path.join(dir, name))
      }
    )
    expectBlocked(r, `d8 artifact_hashes 列的不是一般檔案（不接受 symlink、目錄）：${name}`)
    expect(r.out).toContain('bundle 裡有 symlink')
    expect(r.out).not.toContain('d8 artifact_hashes 無法讀取檔案')
  })

  it('宣告指向目錄 → 拒簽，不嘗試讀檔', () => {
    const name = 'nested'
    const r = verify(
      (f) =>
        editReceipt(f, (d8) => {
          d8.artifact_hashes[name] = hex('ab')
        }),
      (dir) => {
        mkdirSync(path.join(dir, name))
      }
    )
    expectBlocked(r, `d8 artifact_hashes 列的不是一般檔案（不接受 symlink、目錄）：${name}`)
    expect(r.out).toContain('bundle 裡有子目錄')
    expect(r.out).not.toContain('d8 artifact_hashes 無法讀取檔案')
  })

  it('--schema-only 下宣告正確 → SCHEMA-ONLY', () => {
    const r = verify(
      () => {},
      () => {},
      true
    )
    expect(r.code, r.out).toBe(0)
    expect(r.out).toContain('SCHEMA-ONLY')
    expect(r.out).not.toContain('ATTESTED')
  })

  it('--schema-only 下宣告值不符 → 同樣拒簽', () => {
    const r = verify(
      (f) =>
        editReceipt(f, (d8) => {
          d8.artifact_hashes[evidence] = hex('ab')
        }),
      () => {},
      true
    )
    expectBlocked(r, `d8 artifact_hashes 對不上：${evidence}`)
    expect(r.out).toContain('1 項不合格')
  })
})
