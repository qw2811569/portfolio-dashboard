// @ts-check
import { execFileSync } from 'node:child_process'
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import YAML from 'yaml'
import { describe, expect, it } from 'vitest'
import {
  ciVerifySteps,
  classifyContinueOnError,
  compare,
  deadCondition,
  readmeContract,
  runVerifyCommands,
  shellIsModeled,
  tokenizeShell,
  unparsedVerifyLines,
} from '../../scripts/check-workflow-readme-matches-ci.mjs'

// 2026-08-25。2026-06-03 CI 把 `verify:local` aggregate 拆成四個條件不同的 step，
// `.github/README-workflows.md` 沒跟著改，兩個多月一直寫「then runs `npm run verify:local`」。
// 照它把新 gate append 到 aggregate，local 會跑、CI 一個字都不會跑，PR 帶著空綠燈 merge。
//
// 第一版這支 gate 只比對「README 有沒有提到某個 command」。Codex 對抗式複審指出：
// `if` 抽出來了卻從來沒比較，把 `||` 改成 `&&`、`if: false`、`continue-on-error: true`
// 全部回綠；而且「CI 不跑 aggregate」這個 invariant 被整條移除。
// 現在改成 marker 包住的機械契約表，逐欄比對。下面每一條都是那些繞過。

const CI = `
name: CI
jobs:
  detect-paths:
    runs-on: ubuntu-24.04
  verify-local:
    needs: detect-paths
    steps:
      - name: npm ci
        run: npm ci
      - name: 'verify:local:static'
        if: needs.detect-paths.outputs.dashboard == 'true'
        run: npm run verify:local:static
      - name: 'verify:local:tests'
        if: needs.detect-paths.outputs.app-changed == 'true' || needs.detect-paths.outputs.tests-changed == 'true'
        run: npm run verify:local:tests
  verify-agent-bridge:
    steps:
      - name: other
        run: npm run verify:local:elsewhere
`

const md = (rows) =>
  [
    '<!-- ci-contract:begin -->',
    '',
    '| command | run | if |',
    '| --- | --- | --- |',
    ...rows,
    '',
    '<!-- ci-contract:end -->',
  ].join('\n')

const OK = md([
  '| `npm run verify:local` | NO | （aggregate 不在 CI 跑） |',
  "| `npm run verify:local:static` | YES | `needs.detect-paths.outputs.dashboard == 'true'` |",
  "| `npm run verify:local:tests` | YES | `needs.detect-paths.outputs.app-changed == 'true' \\|\\| needs.detect-paths.outputs.tests-changed == 'true'` |",
])

describe('PR-1 CI static and launcher contract', () => {
  const condition = "needs.detect-paths.outputs.dashboard == 'true'"
  const commands = ['node scripts/ci-static-without-launcher.mjs', 'npm run test:launcher-smoke']
  const splitCI = (command) =>
    YAML.stringify({ jobs: { 'verify-local': { steps: [{ if: condition, run: command }] } } })
  it.each(commands)('recognizes %s and compares its exact README condition', (command) => {
    const yaml = splitCI(command)
    const table = md([`| \`${command}\` | YES | \`${condition}\` |`])
    expect(ciVerifySteps(yaml).map((s) => s.command)).toEqual([command])
    expect(compare(yaml, table)).toEqual([])
    expect(
      compare(yaml, table.replace(condition, "needs.detect-paths.outputs.app-changed == 'true'"))
    ).not.toEqual([])
    expect(compare(yaml, md([]))).not.toEqual([])
  })
  it('#1487 keeps the public launcher command and its real README condition after parallelizing', () => {
    const yaml = readFileSync('.github/workflows/ci.yml', 'utf8')
    const readme = readFileSync('.github/README-workflows.md', 'utf8')
    const launcher = ciVerifySteps(yaml).filter((step) => step.command === commands[1])
    expect(launcher).toHaveLength(1)
    expect(launcher[0].if).toBe(
      "steps.npm-ci.outputs.reuse != 'true' && (needs.detect-paths.outputs.dashboard == 'true')"
    )
    expect(compare(yaml, readme)).toEqual([])
  })
  it.each(commands)('%s cannot swallow child failure', (command) => {
    const table = md([`| \`${command}\` | YES | \`${condition}\` |`])
    expect(compare(splitCI(`${command} || true`), table).join('\n')).toContain('吞掉')
  })
  it.each(commands)('%s missing from parser is caught by leftover scan', (command) => {
    const yaml = `jobs:\n  verify-local:\n    steps:\n      - run: ${command}\n`
    expect(unparsedVerifyLines(yaml, [])).toEqual([`- run: ${command}`])
  })
})

describe('ciVerifySteps', () => {
  it('只抓 verify-local job 內的 step，不越界到下一個 job', () => {
    expect(ciVerifySteps(CI).map((s) => s.command)).toEqual([
      'npm run verify:local:static',
      'npm run verify:local:tests',
    ])
  })

  it('抓得到 continue-on-error', () => {
    const ci = CI.replace(
      '        run: npm run verify:local:static',
      '        continue-on-error: true\n        run: npm run verify:local:static'
    )
    expect(ciVerifySteps(ci)[0].continueOnErrorRisk).toBe('on')
  })

  it('找不到 verify-local job 就丟錯，不靜默通過', () => {
    expect(() => ciVerifySteps('jobs:\n  other:\n')).toThrow(/verify-local/u)
  })

  it('拆成三段時缺任一段就丟錯，且會抓各段 swallow / continue-on-error', () => {
    expect(() =>
      ciVerifySteps('jobs:\n  verify-static:\n    steps: []\n  verify-local:\n    steps: []\n')
    ).toThrow(/找不到 verify-tests job/u)
    const split = [
      'jobs:',
      '  verify-static:',
      '    steps:',
      '      - run: node scripts/ci-static-without-launcher.mjs',
      '  verify-tests:',
      '    steps:',
      '      - run: npm run verify:local:tests || true',
      '  verify-browser:',
      '    steps:',
      '      - run: npm run test:launcher-smoke',
      '  verify-local:',
      '    steps: []',
    ].join('\n')
    expect(ciVerifySteps(split).some((s) => s.swallowed)).toBe(true)
    expect(
      unparsedVerifyLines(
        split + '\n      - run: npm run verify:local:build\n',
        ciVerifySteps(split)
      )
    ).toEqual(['- run: npm run verify:local:build'])
  })

  // 2026-08-27 Codex R14 的三個反例。前兩個讓整個 step 隱形或永遠綠，
  // 第三個讓底下每個 step 都永遠綠。
  const BS = String.fromCharCode(92) // 真的反斜線，避開多層跳脫
  const wf = (body, extra = '') =>
    `jobs:\n  verify-local:\n${extra}    steps:\n      - run: |\n` +
    body
      .split('\n')
      .map((l) => `          ${l}`)
      .join('\n') +
    '\n'

  it('反斜線接續：`npm run \\` 換行 `verify:local` 仍看得見', () => {
    const st = ciVerifySteps(wf(`npm run ${BS}\n  verify:local`))
    expect(
      st.map((x) => x.command),
      '整個 step 隱形了'
    ).toEqual(['npm run verify:local'])
    expect(st[0].swallowed, '正常寫法被誤判成吞錯').toBe(false)
  })

  it.each([
    ['|| true', 'npm run verify:local || true'],
    ['|| echo ignored', 'npm run verify:local || echo ignored'],
    ['|| :', 'npm run verify:local || :'],
  ])('`%s` → swallowed（右手邊可證明回 0）', (_n, body) => {
    expect(ciVerifySteps(wf(body))[0].swallowed, `${body} 被當成嚴格的`).toBe(true)
  })

  // R15d：判準方向反轉之後，這一格從「要報」變成**已知漏報**。
  // `npm run notify` 正常情況回 0（bash 差分實跑：verify 失敗與成功都 rc=0），
  // 所以它真的吞掉了；但「任意命令的 exit code」不可判定，要抓它就得回到
  // 「看不懂＝報成吞錯」，而那正是 `|| die` / `|| fail` / `|| exit` 誤報的來源。
  it('已知漏報 · `|| npm run notify` 真的吞掉了（bash rc=0），這支不報', () => {
    expect(ciVerifySteps(wf('npm run verify:local || npm run notify'))[0].swallowed).toBe(false)
  })

  // 誤報側：合法的 fail-closed 右手邊不能被誤判，否則沒人敢寫。
  it.each([
    ['|| exit 1', 'npm run verify:local || exit 1'],
    ['|| exit $?', 'npm run verify:local || exit $?'],
    ['沒有 ||', 'npm run verify:local'],
  ])('`%s` → 不是 swallowed', (_n, body) => {
    expect(ciVerifySteps(wf(body))[0].swallowed, `${body} 被誤判成吞錯`).toBe(false)
  })

  it('job 層的 continue-on-error 也算數（原本只讀 step 層）', () => {
    const st = ciVerifySteps(wf('npm run verify:local', '    continue-on-error: true\n'))
    expect(st[0].continueOnErrorRisk, 'job 層設 true，底下每個 step 都永遠綠').toBe('on')
  })
})

describe('readmeContract', () => {
  it('只在未跳脫的 | 切欄 —— `a \\|\\| b` 是一欄不是兩欄', () => {
    const rows = readmeContract(OK)
    expect(rows).toHaveLength(3)
    expect(rows[2].if).toBe(
      "needs.detect-paths.outputs.app-changed == 'true' || needs.detect-paths.outputs.tests-changed == 'true'"
    )
  })

  it('沒有 marker 就丟錯（不能靜默當成沒有契約）', () => {
    expect(() => readmeContract('沒有 marker')).toThrow(/ci-contract/u)
  })

  it('marker 之外的散文完全不管', () => {
    expect(
      readmeContract(`### **不是**跑 aggregate \`npm run verify:local\`\n${OK}\n尾巴散文。`)
    ).toHaveLength(3)
  })
})

describe('compare — Codex 複審找到的繞過', () => {
  it('現況一致 → 無問題', () => {
    expect(compare(CI, OK)).toEqual([])
  })

  it('把 || 改成 && → 擋（第一版完全放行）', () => {
    const ci = CI.replace(
      "app-changed == 'true' || needs.detect-paths.outputs.tests-changed == 'true'",
      "app-changed == 'true' && needs.detect-paths.outputs.tests-changed == 'true'"
    )
    const p = compare(ci, OK)
    expect(p).toHaveLength(1)
    expect(p[0]).toContain('if 條件不一致')
  })

  it('if: false → 擋（現在會同時報 liveness 與不一致，兩者都算擋下）', () => {
    const ci = CI.replace(
      "        if: needs.detect-paths.outputs.dashboard == 'true'",
      '        if: false'
    )
    const joined = compare(ci, OK).join('\n')
    expect(joined).toContain('永遠不成立')
    expect(joined).toContain('if 條件不一致')
  })

  it('continue-on-error: true → 擋（它失敗不會擋 PR）', () => {
    const ci = CI.replace(
      '        run: npm run verify:local:static',
      '        continue-on-error: true\n        run: npm run verify:local:static'
    )
    expect(compare(ci, OK)[0]).toContain('continue-on-error')
  })

  it('aggregate invariant 是機械的：README 說 YES 而 ci.yml 沒有 → 擋', () => {
    const bad = OK.replace('| `npm run verify:local` | NO |', '| `npm run verify:local` | YES |')
    expect(compare(CI, bad)[0]).toContain('但 ci.yml 沒有這個 step')
  })

  it('反過來：README 說 NO 而 ci.yml 真的加了 aggregate step → 擋', () => {
    const ci = CI.replace(
      "      - name: 'verify:local:static'",
      "      - name: aggregate\n        run: npm run verify:local\n      - name: 'verify:local:static'"
    )
    expect(compare(ci, OK).join('\n')).toContain('不在 CI 跑，但 ci.yml 有這個 step')
  })

  it('ci.yml 有 step 而契約表沒列 → 擋', () => {
    const partial = md([
      "| `npm run verify:local:static` | YES | `needs.detect-paths.outputs.dashboard == 'true'` |",
    ])
    expect(compare(CI, partial).join('\n')).toContain('npm run verify:local:tests')
  })

  it('marker 外的否定句不再誤報 —— 第一版就是被自己的標題誤殺', () => {
    expect(
      compare(CI, `### verify-local **不是**跑 aggregate \`npm run verify:local\`\n${OK}`)
    ).toEqual([])
    expect(compare(CI, `${OK}\n\nCI 不會執行 \`npm run verify:local:legacy\`。`)).toEqual([])
  })
})

// 2026-08-25 · Codex Round 2 + 獨立複驗。regex 版的 step parser 整類看不見：
// 沒有 name 的 step、`run: |` block scalar（複驗另找到的，Codex 沒提）。
// 而且兩邊「字串一致」不代表 CI 真的會跑——同步改成恆假的 if 也能全綠。
describe('YAML parser 與 liveness（Round 2 補的洞）', () => {
  const CI_Y = [
    'name: CI',
    'jobs:',
    '  verify-local:',
    '    steps:',
    "      - name: 'static'",
    "        if: needs.detect-paths.outputs.dashboard == 'true'",
    '        run: npm run verify:local:static',
  ].join('\n')
  const MD_Y = [
    '<!-- ci-contract:begin -->',
    '',
    '| command | run | if |',
    '| --- | --- | --- |',
    '| `npm run verify:local` | NO | （aggregate 不在 CI 跑） |',
    "| `npm run verify:local:static` | YES | `needs.detect-paths.outputs.dashboard == 'true'` |",
    '',
    '<!-- ci-contract:end -->',
  ].join('\n')

  it('基準：一致 → 無問題', () => {
    expect(compare(CI_Y, MD_Y)).toEqual([])
  })

  it('沒有 name 的 aggregate step 也抓得到（regex 版完全看不到）', () => {
    const ci = CI_Y.replace(
      "      - name: 'static'",
      "      - run: npm run verify:local\n      - name: 'static'"
    )
    expect(compare(ci, MD_Y).join('\n')).toContain('不在 CI 跑，但 ci.yml 有這個 step')
  })

  it('`run: |` block scalar 也抓得到', () => {
    const ci = CI_Y.replace(
      "      - name: 'static'",
      "      - name: sneaky\n        run: |\n          npm run verify:local\n      - name: 'static'"
    )
    expect(compare(ci, MD_Y).join('\n')).toContain('不在 CI 跑，但 ci.yml 有這個 step')
  })

  it('恆假的 if：兩邊字串一致也要擋（CI 一個字不會跑）', () => {
    const dead =
      "needs.detect-paths.outputs.dashboard == 'true' && needs.detect-paths.outputs.dashboard == 'false'"
    const ci = CI_Y.replace("needs.detect-paths.outputs.dashboard == 'true'", dead)
    const md = MD_Y.replace("`needs.detect-paths.outputs.dashboard == 'true'`", `\`${dead}\``)
    expect(compare(ci, md)[0]).toContain('永遠不成立')
  })

  it('if: false 同步改也要擋', () => {
    const ci = CI_Y.replace(
      "        if: needs.detect-paths.outputs.dashboard == 'true'",
      '        if: false'
    )
    const md = MD_Y.replace("`needs.detect-paths.outputs.dashboard == 'true'`", '`false`')
    expect(compare(ci, md)[0]).toContain('常數 false')
  })

  it('deadCondition 不誤判正常的 OR 條件', () => {
    expect(deadCondition("a.x == 'true' || a.x == 'false'")).toBeNull()
    expect(deadCondition("needs.detect-paths.outputs.dashboard == 'true'")).toBeNull()
    expect(deadCondition(null)).toBeNull()
  })

  it('殘留掃描：parser 漏掉的 verify:local 行要叫出來，不靜默放行', () => {
    const steps = ciVerifySteps(CI_Y)
    expect(unparsedVerifyLines(CI_Y, steps)).toEqual([])
    const ci = CI_Y.replace(
      "      - name: 'static'",
      "      - run: npm run verify:local:ghost\n      - name: 'static'"
    )
    expect(
      unparsedVerifyLines(
        ci,
        ciVerifySteps(ci).filter((s) => !s.command.includes('ghost'))
      ).length
    ).toBeGreaterThan(0)
  })
})

// P1-6 的 witness。Codex Round 2：`.github/**` 加進 path filter 之後 gate 確實會跑，
// 但**刪掉那行也不會有任何東西變紅**——trigger 本身沒有保護。
// 這支 gate 讀 `.github/README-workflows.md`；如果只改那份 README 的 PR 不觸發
// verify:local:static，gate 在它唯一該守的檔案上就不存在。
describe('P1-6 · gate 自己的觸發路徑要在 filter 裡', () => {
  const ciText = readFileSync('.github/workflows/ci.yml', 'utf8')

  const dashboardFilters = () => {
    const doc = YAML.parse(ciText)
    for (const step of doc.jobs['detect-paths'].steps || []) {
      const f = step?.with?.filters
      if (f) return YAML.parse(f).dashboard
    }
    return null
  }

  it('dashboard filter 涵蓋 .github/（否則 README-only PR 會 SKIP 掉這支 gate）', () => {
    const filters = dashboardFilters()
    expect(filters).toBeTruthy()
    const covers = filters.some((p) => p === '.github/**' || p.startsWith('.github/**'))
    expect(covers, `dashboard filter 目前是：\n${filters.join('\n')}`).toBe(true)
  })

  it('gate 讀的每個檔都要被 filter 涵蓋（掃什麼就要被什麼觸發）', () => {
    const filters = dashboardFilters()
    // 這支 gate 的兩個輸入
    for (const input of ['.github/workflows/ci.yml', '.github/README-workflows.md']) {
      const covered = filters.some(
        (p) => p === input || (p.endsWith('/**') && input.startsWith(p.slice(0, -2)))
      )
      expect(covered, `${input} 不在 dashboard filter 裡`).toBe(true)
    }
  })
})

// 2026-08-25 Codex Round 3：換 YAML parser 只解決「解不解得出 step」，
// 沒解決 Actions／shell 的**執行語意**。以下四種當時全部回 0。
describe('執行語意（Round 3 補的四個洞）', () => {
  const CI_X = [
    'name: CI',
    'jobs:',
    '  verify-local:',
    '    if: ${{ !cancelled() }}',
    '    steps:',
    "      - name: 'static'",
    "        if: needs.detect-paths.outputs.dashboard == 'true'",
    '        run: npm run verify:local:static',
  ].join('\n')
  const MD_X = [
    '<!-- ci-contract:begin -->',
    '',
    '| command | run | if |',
    '| --- | --- | --- |',
    '| `npm run verify:local` | NO | （aggregate 不在 CI 跑） |',
    "| `npm run verify:local:static` | YES | `needs.detect-paths.outputs.dashboard == 'true'` |",
    '',
    '<!-- ci-contract:end -->',
  ].join('\n')

  it('基準：現況放行（job if 是 ${{ !cancelled() }} 不算恆假）', () => {
    expect(compare(CI_X, MD_X)).toEqual([])
  })

  it('C1 · continue-on-error 寫成 ${{ true }} 也要擋（只比 === true 會漏）', () => {
    const ci = CI_X.replace(
      '        run: npm run',
      '        continue-on-error: ${{ true }}\n        run: npm run'
    )
    expect(compare(ci, MD_X).join('\n')).toContain('continue-on-error')
  })

  it('C2 · job-level if 恆假：step 的 if 再正確也不會跑', () => {
    for (const dead of ['${{ false }}', 'false']) {
      const ci = CI_X.replace('    if: ${{ !cancelled() }}', `    if: ${dead}`)
      expect(compare(ci, MD_X).join('\n'), dead).toContain('整個 job')
    }
  })

  it('C3 · run 把失敗吞掉（|| true / || exit 0 / || :）', () => {
    // 注意：`|| :` 在 YAML 裸字串裡本身就非法（compact mapping），
    // 要測它得用 block scalar——那也是真實寫法之一。
    for (const tail of [' || true', ' || exit 0']) {
      const ci = CI_X.replace(
        'run: npm run verify:local:static',
        `run: npm run verify:local:static${tail}`
      )
      expect(compare(ci, MD_X).join('\n'), tail).toContain('吞掉')
    }
    for (const body of ['npm run verify:local:static || :']) {
      const ci = CI_X.replace(
        '        run: npm run verify:local:static',
        `        run: |\n          ${body}`
      )
      expect(compare(ci, MD_X).join('\n'), body).toContain('吞掉')
    }
  })

  it('C4 · 同一行接第二個 command 也要被看見', () => {
    const ci = CI_X.replace(
      'run: npm run verify:local:static',
      'run: npm run verify:local:static && npm run verify:local'
    )
    expect(compare(ci, MD_X).join('\n')).toContain('不在 CI 跑，但 ci.yml 有這個 step')
  })

  it('classifyContinueOnError 認得 expression 型的恆真', () => {
    expect(classifyContinueOnError(true)).toBe('on')
    expect(classifyContinueOnError('true')).toBe('on')
    expect(classifyContinueOnError('${{ true }}')).toBe('on')
    expect(classifyContinueOnError('${{ always() }}')).toBe('on')
  })

  it('classifyContinueOnError 的 off 只留給能證明為假的形狀', () => {
    expect(classifyContinueOnError(undefined)).toBe('off')
    expect(classifyContinueOnError(null)).toBe('off')
    expect(classifyContinueOnError(false)).toBe('off')
    expect(classifyContinueOnError('false')).toBe('off')
    expect(classifyContinueOnError('${{ false }}')).toBe('off')
  })

  it('deadCondition 認得 expression 型常數，但不誤判正常條件', () => {
    expect(deadCondition('${{ false }}')).toContain('常數 false')
    expect(deadCondition('${{ !false }}')).toBeNull()
    expect(deadCondition('${{ !cancelled() }}')).toBeNull()
    expect(deadCondition("a.x == 'true' || a.x == 'false'")).toBeNull()
  })
})

// 2026-08-25 Round 3 的 C5-C6，最後兩條。
describe('marker 唯一性（C5）與 Codex 誤判的 C6', () => {
  const CI_M = [
    'name: CI',
    'jobs:',
    '  verify-local:',
    '    steps:',
    "      - name: 'static'",
    "        if: needs.detect-paths.outputs.dashboard == 'true'",
    '        run: npm run verify:local:static',
  ].join('\n')
  const block = (aggregate) =>
    [
      '<!-- ci-contract:begin -->',
      '',
      '| command | run | if |',
      '| --- | --- | --- |',
      `| \`npm run verify:local\` | ${aggregate} | （aggregate） |`,
      "| `npm run verify:local:static` | YES | `needs.detect-paths.outputs.dashboard == 'true'` |",
      '',
      '<!-- ci-contract:end -->',
    ].join('\n')

  it('基準：單一 marker 且一致 → 放行', () => {
    expect(compare(CI_M, block('NO'))).toEqual([])
  })

  it('C5 · 第二組 marker 講相反的話 → 丟錯（讀者看後面，gate 只讀前面）', () => {
    const dup = `${block('NO')}\n\n說明文字。\n\n${block('YES')}`
    expect(() => compare(CI_M, dup)).toThrow(/多組/u)
  })

  it('C5b · 只多一個 begin 或只多一個 end 也算', () => {
    expect(() => compare(CI_M, `${block('NO')}\n<!-- ci-contract:begin -->`)).toThrow(/多組/u)
    expect(() => compare(CI_M, `${block('NO')}\n<!-- ci-contract:end -->`)).toThrow(/多組/u)
  })

  // Codex Round 3 把這兩種列成「可 false-pass」，實測**本來就擋得住**。
  // 保留測試把這個判定釘住，免得日後有人「補」一個其實已經存在的檢查。
  // Codex R1 說 run=MAYBE 是 false-pass，我判他誤判——**只對一半**（他 R4 指出來的）。
  // 當 CI 真的有那個 step 時，MAYBE 被當 NO 就會撞出「宣告不跑但 ci.yml 有」，會擋；
  // 但 CI **也沒有**那個 step 的時候，兩邊都是「不跑」，靜默全綠。
  // 現在 run 欄只認 YES / NO，含糊值一律 throw，兩種情形都關掉。
  it('C6 · run=MAYBE 直接 throw（不再靠「剛好對不上」擋）', () => {
    const bad = block('NO').replace(
      '| `npm run verify:local:static` | YES |',
      '| `npm run verify:local:static` | MAYBE |'
    )
    expect(() => compare(CI_M, bad)).toThrow(/只接受 YES \/ NO/u)
  })

  it('C6a · CI 也沒那個 step 時，MAYBE 一樣擋得住（修法前這裡全綠）', () => {
    const ciWithout = CI_M.replace(/^.*verify:local:static.*$/mu, '')
    const bad = block('NO').replace(
      '| `npm run verify:local:static` | YES |',
      '| `npm run verify:local:static` | MAYBE |'
    )
    expect(() => compare(ciWithout, bad)).toThrow(/只接受 YES \/ NO/u)
  })

  it('C6a2 · 空的 run 欄同樣 throw，不是 default 成 NO', () => {
    const bad = block('NO').replace(
      '| `npm run verify:local:static` | YES |',
      '| `npm run verify:local:static` |  |'
    )
    expect(() => compare(CI_M, bad)).toThrow(/只接受 YES \/ NO/u)
  })

  it('C6a3 · unparsedVerifyLines 找不到 job 就 throw，不是回空陣列報「沒有殘留」', () => {
    expect(() => unparsedVerifyLines('jobs:\n  other:\n    steps: []\n', [])).toThrow(
      /找不到 verify-local job/u
    )
  })

  it('C6a4 · job 縮排改了照樣掃得到（原本硬編兩格）', () => {
    const four = CI_M.replace(/^  verify-local:/mu, '    verify-local:')
    expect(() => unparsedVerifyLines(four, [])).not.toThrow()
  })

  it('C6b · 矛盾的重複 row 本來就會擋', () => {
    const bad = block('NO').replace(
      '<!-- ci-contract:end -->',
      '| `npm run verify:local:static` | NO | （矛盾） |\n\n<!-- ci-contract:end -->'
    )
    expect(compare(CI_M, bad).length).toBeGreaterThan(0)
  })
})

// 2026-08-28 Codex R15。兩條方向相反的缺陷：一個假陰性、一個假陽性。
//   (a) 認不得的 `continue-on-error` expression 被當成安全 → 放行
//   (b) run block 裡**任何**位置的 `||` 都算到 verify 頭上 → 誤報
describe('R15 · continue-on-error 三態 + `||` 的作用範圍（R15a 只收到「行」，補在 R15b）', () => {
  const IF = "needs.detect-paths.outputs.dashboard == 'true'"
  const MD = [
    '<!-- ci-contract:begin -->',
    '',
    '| command | run | if |',
    '| --- | --- | --- |',
    '| `npm run verify:local` | NO | （aggregate 不在 CI 跑） |',
    `| \`npm run verify:local:static\` | YES | \`${IF}\` |`,
    '',
    '<!-- ci-contract:end -->',
  ].join('\n')

  /** 單行 run 的 workflow；`jobExtra` 進 job 層，`stepExtra` 進 step 層。 */
  const wf1 = (runLine, { jobExtra = '', stepExtra = '' } = {}) =>
    [
      'name: CI',
      'jobs:',
      '  verify-local:',
      ...(jobExtra ? [`    ${jobExtra}`] : []),
      '    steps:',
      "      - name: 'static'",
      `        if: ${IF}`,
      ...(stepExtra ? [`        ${stepExtra}`] : []),
      `        run: ${runLine}`,
    ].join('\n')

  /** block scalar 版：`lines` 每行一條命令。 */
  const wfBlock = (lines) =>
    [
      'name: CI',
      'jobs:',
      '  verify-local:',
      '    steps:',
      "      - name: 'static'",
      `        if: ${IF}`,
      '        run: |',
      ...lines.map((l) => `          ${l}`),
    ].join('\n')

  it('基準：乾淨的單行 run → 放行', () => {
    expect(compare(wf1('npm run verify:local:static'), MD)).toEqual([])
  })

  // ---- (a) 假陰性：看不懂的 expression 不准當成安全 ----

  it('a1 · step 層 `${{ github.event_name == ... }}` → 擋，而且說清楚是「看不懂」', () => {
    const ci = wf1('npm run verify:local:static', {
      stepExtra: "continue-on-error: ${{ github.event_name == 'pull_request' }}",
    })
    const joined = compare(ci, MD).join('\n')
    expect(joined, 'R15(a)：認不得的 expression 被放行了').toContain('看不懂')
    expect(joined).toContain('continue-on-error')
    // 訊息要指得出是哪一層、原文是什麼——不然使用者不知道去改哪裡
    expect(joined).toContain('step 層')
    expect(joined).toContain("github.event_name == 'pull_request'")
  })

  it('a2 · job 層的看不懂 expression 一樣擋（step 層沒寫也算）', () => {
    const ci = wf1('npm run verify:local:static', {
      jobExtra: 'continue-on-error: ${{ inputs.soft_fail }}',
    })
    const joined = compare(ci, MD).join('\n')
    expect(joined).toContain('看不懂')
    expect(joined).toContain('job 層')
  })

  it('a3 · `${{ !cancelled() }}` 當 continue-on-error 不是恆假（沒被取消時就是 true）', () => {
    expect(classifyContinueOnError('${{ !cancelled() }}')).not.toBe('off')
    const ci = wf1('npm run verify:local:static', {
      stepExtra: 'continue-on-error: ${{ !cancelled() }}',
    })
    expect(compare(ci, MD).join('\n')).toContain('continue-on-error')
  })

  it.each([
    "${{ github.event_name == 'pull_request' }}",
    '${{ inputs.soft_fail }}',
    '${{ !cancelled() }}',
    "${{ github.ref != 'refs/heads/main' }}",
    'yes',
  ])('a4 · `%s` 分類成 unknown（不是 off）', (v) => {
    expect(classifyContinueOnError(v)).toBe('unknown')
  })

  // 誤報側：能證明為假的形狀不准被誤殺，否則寫 `continue-on-error: false` 的人也被擋。
  it.each([['false'], ['${{ false }}']])('a5 · 明確為假的 `%s` 不誤報', (v) => {
    const ci = wf1('npm run verify:local:static', { stepExtra: `continue-on-error: ${v}` })
    expect(compare(ci, MD), `${v} 被誤判`).toEqual([])
  })

  // ---- (b) 假陽性：`||` 只能算在同一條命令上 ----

  it('b1 · 別條命令的 `||` 不算到 verify 頭上（Codex R15 的反例）', () => {
    const ci = wfBlock([
      'command -v optional-tool || echo optional-tool-not-installed',
      'npm run verify:local:static',
    ])
    expect(
      compare(ci, MD),
      '前一行的 `||` 被算到 verify 頭上——真 Bash 裡最後那行回 42，step 就回 42'
    ).toEqual([])
  })

  it('b2 · 噪音行在後面也一樣不算', () => {
    const ci = wfBlock([
      'npm run verify:local:static',
      'command -v optional-tool || echo optional-tool-not-installed',
    ])
    expect(compare(ci, MD)).toEqual([])
  })

  it('b3 · 但同一行的 `|| true` 仍然要擋（收窄不能收掉牙齒）', () => {
    const ci = wfBlock([
      'command -v optional-tool || echo optional-tool-not-installed',
      'npm run verify:local:static || true',
    ])
    const joined = compare(ci, MD).join('\n')
    expect(joined, '同一行的吞錯被放掉了').toContain('吞掉')
    // 訊息要指到真正出事的那一行，不是整個 block
    expect(joined).toContain('npm run verify:local:static || true')
    expect(joined).not.toContain('optional-tool-not-installed')
  })

  it('b4 · 同一行的 `|| exit 1` 仍算嚴格', () => {
    const ci = wfBlock([
      'command -v optional-tool || echo optional-tool-not-installed',
      'npm run verify:local:static || exit 1',
    ])
    expect(compare(ci, MD)).toEqual([])
  })

  it('b5 · 反斜線接續的命令攤平後仍是同一行——`|| true` 跨接續也抓得到', () => {
    const BS = String.fromCharCode(92)
    const ci = wfBlock([
      'command -v optional-tool || echo optional-tool-not-installed',
      `npm run ${BS}`,
      '  verify:local:static || true',
    ])
    expect(compare(ci, MD).join('\n'), '攤平被拆行拆壞了').toContain('吞掉')
  })

  it('b6 · runVerifyCommands 逐條：判準單位是命令，不是行', () => {
    const sw = (src) => runVerifyCommands(src).map((c) => c.swallowed)
    expect(sw('npm run verify:local')).toEqual([false])
    expect(sw('npm run verify:local || exit 1')).toEqual([false])
    expect(sw('npm run verify:local || exit $?')).toEqual([false])
    expect(sw('npm run verify:local || true')).toEqual([true])
    expect(sw('npm run verify:local || echo ignored')).toEqual([true])
    expect(sw('npm run verify:local || exit 0')).toEqual([true])
    // R15d 拿掉的那條誤報：`bash -e` 底下 `;` 前面那條失敗當下就結束 script（實測 rc=42），
    // 報「吞掉了」是對合法 code 說謊。反例可重跑：
    //   printf 'npm run verify:local; true\n' > /tmp/c.sh
    //   PATH=<exit-42 stub>:$PATH bash --noprofile --norc -eo pipefail /tmp/c.sh; echo $?   # → 42
    expect(sw('npm run verify:local; true')).toEqual([false])
    // 同理：右手邊看不懂就不報（`die` 是 repo 自己的守衛 idiom，bash 實跑 rc=1）
    expect(sw('npm run verify:local || die "boom"')).toEqual([false])
  })
})

// 2026-08-28 R15b · 對抗式複審把 R15a 打回。原始兩條 finding 確實擋住了，
// （R15c 註：這一輪的 describe 標題「單位是命令不是行」在 R15b 當下其實還沒成立——
//  換行仍被無條件當分隔符，`cmd ||⏎ exit 1` 照樣被當成兩條。修在下面的 R15c describe。）
// 但**修法自己在同一個 class 上造出新洞**：
//
//   BLOCK-1（回歸）· 吞錯判準從 block 收成「行」，`||` 與命令不同行就完全看不見。
//     `{ … } || true` / `( … ) || echo x` 整類穿過，等於重開檔頭自己列的 bypass #3。
//     parent 06ea486a 擋得住，R15a 擋不住 → 同 class 第二次穿過修法。
//   BLOCK-2 · commit 宣稱「`||` 只算同一條命令」，實作是「只算同一行」。
//     一行裝得下多條命令，誤報 class 只關了一半。
//   BLOCK-3 · 新增的 `mergeRisk()` 三種 mutation 全綠 = 零牙齒的死碼。
//
// 所以這一輪不是再補 pattern，是**換單位**：命令 + 巢狀結構，共用一個 tokenizer。
// 下面每一條 swallow 的期望值都不是從實作推的，是拿 GitHub 預設 shell
// (`bash --noprofile --norc -eo pipefail`) 把 verify 換成 `exit 42` 實跑出來的 rc。
describe('R15b · 吞錯的單位是命令不是行', () => {
  const IF = "needs.detect-paths.outputs.dashboard == 'true'"
  const MD = [
    '<!-- ci-contract:begin -->',
    '',
    '| command | run | if |',
    '| --- | --- | --- |',
    '| `npm run verify:local` | NO | （aggregate 不在 CI 跑） |',
    `| \`npm run verify:local:static\` | YES | \`${IF}\` |`,
    '',
    '<!-- ci-contract:end -->',
  ].join('\n')
  const V = 'npm run verify:local:static'

  /** block scalar 版 workflow；`lines` 每行一條命令。 */
  const wfBlock = (lines, { jobExtra = '', stepExtra = '' } = {}) =>
    [
      'name: CI',
      'jobs:',
      '  verify-local:',
      ...(jobExtra ? [`    ${jobExtra}`] : []),
      '    steps:',
      "      - name: 'static'",
      `        if: ${IF}`,
      ...(stepExtra ? [`        ${stepExtra}`] : []),
      '        run: |',
      ...lines.map((l) => `          ${l}`),
    ].join('\n')

  const swallowed = (lines) => compare(wfBlock(lines), MD).join('\n').includes('吞掉')

  // ---- BLOCK-1：R15a 造出來的回歸。parent 擋得住，R15a 放行。 ----

  it.each([
    ['`{ … } || true`（bash rc=0）', ['{', `  ${V}`, '} || true']],
    ['`( … ) || echo x`（bash rc=0）', ['(', `  ${V}`, ') || echo ignored']],
    ['巢狀兩層 group（bash rc=0）', ['(', '  {', `    ${V}`, '  } ', ') || true']],
    ['group 收尾 `|| :`（bash rc=0）', ['{', `  ${V}`, '} || :']],
  ])('BLOCK-1 · %s 要擋（R15a 逐行判準整類穿過）', (_n, lines) => {
    expect(
      swallowed(lines),
      '`||` 收在群組結尾、跟命令不同行 —— 逐行判準看不到，但 bash 真的吞掉了'
    ).toBe(true)
  })

  // 誤報側：同樣是多行 group，但真的 fail-closed 的不准被誤殺。
  it.each([
    ['`{ … } || exit 1`（bash rc=1）', ['{', `  ${V}`, '} || exit 1']],
    ['group 沒有收尾 `||`（bash rc=42）', ['{', `  ${V}`, '}']],
    ['subshell 沒有收尾 `||`（bash rc=42）', ['(', `  ${V}`, ')']],
  ])('BLOCK-1 誤報側 · %s 不准被判成吞錯', (_n, lines) => {
    expect(swallowed(lines), '合法的 fail-closed 群組被誤殺，沒人敢再用 group').toBe(false)
  })

  // ---- BLOCK-2：一行裝得下多條命令，誤報 class 的另一半。 ----

  it('BLOCK-2 · `;` 分隔的別條命令不算到 verify 頭上（bash rc=42）', () => {
    expect(swallowed([`mkdir -p .tmp || true; ${V}`]), '同一行但不同命令的 `||` 被算過來了').toBe(
      false
    )
  })

  it.each([
    ['`|| { echo fail; exit 1; }`（bash rc=1）', `${V} || { echo fail; exit 1; }`],
    ['`|| (echo fail; exit 1)`（bash rc=1）', `${V} || (echo fail; exit 1)`],
    ['`|| exit 1  # 尾註解`（bash rc=1）', `${V} || exit 1  # keep strict`],
  ])('BLOCK-2 誤報側 · %s 是 fail-closed，不准擋', (_n, line) => {
    expect(swallowed([line]), 'fail-closed 的 idiom 被誤判成吞錯').toBe(false)
  })

  // ---- 共用 tokenizer：註解／引號只剝一次，偵測視窗與證據視窗同一套 ----

  it('註解裡的 `|| true` 不是呼叫（證據視窗與偵測視窗共用剝離）', () => {
    expect(swallowed([`# ${V} || true`, V])).toBe(false)
  })

  it('引號裡的 `|| true` 不是 operator', () => {
    expect(swallowed([`echo "run ${V} || true"`, V])).toBe(false)
  })

  it('`--tag=#x` 的 `#` 不在詞首，不是註解 —— 後面的 `|| true` 仍要抓到', () => {
    expect(
      swallowed([`${V} -- --tag=#x || true`]),
      '天真地從第一個 `#` 截斷會把 `|| true` 剝掉'
    ).toBe(true)
  })

  // ---- set -e 的其餘「狀態被吃掉」位置（bash 自己的規則，不是列舉出來的） ----

  it.each([
    // R15d：`if` 條件位置與 `!` 這兩格降級成**已知漏報**（見本檔末尾的已知邊界節）。
    // 判斷「分支會不會非 0 收尾」跟判斷任意命令的 exit code 是同一個不可判定問題，
    // 而前一版的做法是「條件位置一律算吞錯」——那對 `if ! V; then exit 1; fi`
    // 這種**擋得住**的守衛就是誣告（真 repo tracked shell 有 25 處 `if ! …`）。
    [
      '已知漏報 · `if <verify>; then … else … fi`（bash rc=0）',
      ['if ' + V + '; then', '  echo ok', 'else', '  echo ignored', 'fi'],
      false,
    ],
    ['已知漏報 · `! <verify>`（bash raw rc=0）', [`! ${V}`], false],
    [
      '誤報側 · `if ! V; then …; exit 1; fi`（bash rc=1）',
      ['if ! ' + V + '; then', '  echo "::error::verify failed"', '  exit 1', 'fi'],
      false,
    ],
    [
      '誤報側 · `if V; then …; else exit 1; fi`（bash rc=1）',
      ['if ' + V + '; then', '  echo ok', 'else', '  exit 1', 'fi'],
      false,
    ],
    [
      '誤報側 · `while ! V; do exit 1; done`（bash rc=1）',
      [`while ! ${V}; do exit 1; done`],
      false,
    ],
    ['`a && b || c` 收尾（bash rc=0）', [`${V} && echo ok || echo ignored`], true],
    ['`&& echo ok` 收尾（bash rc=42，-e 會擋）', [`${V} && echo ok`], false],
    ['`| tee`（pipefail，bash rc=42）', [`${V} | tee /dev/null`], false],
    ['`> log 2>&1 || true`（bash rc=0）', [`${V} > /dev/null 2>&1 || true`], true],
    [
      '`fi` 之後的一般命令（bash rc=42）',
      ['if [ -f /nonexistent ]; then', '  echo a', 'fi', V],
      false,
    ],
  ])('%s', (_n, lines, want) => {
    expect(swallowed(lines)).toBe(want)
  })

  it('訊息指到真正出事的那一段，不把隔壁行的噪音一起印出來', () => {
    const joined = compare(
      wfBlock([
        'command -v optional-tool || echo optional-tool-not-installed',
        '{',
        `  ${V}`,
        '} || true',
      ]),
      MD
    ).join('\n')
    expect(joined).toContain('吞掉')
    expect(joined).toContain(`{ ${V} } || true`)
    expect(joined).not.toContain('optional-tool-not-installed')
  })

  // ---- BLOCK-3：mergeRisk 的死碼攤平之後，每一格都要有人走 ----

  it.each([
    ['job=off  step=off', '', '', 0],
    ['job=on   step=off', 'continue-on-error: true', '', 1],
    ['job=off  step=on', '', 'continue-on-error: true', 1],
    [
      'job=on   step=unknown',
      'continue-on-error: true',
      'continue-on-error: ${{ inputs.soft }}',
      1,
    ],
    ['job=unknown step=on', 'continue-on-error: ${{ inputs.soft }}', 'continue-on-error: true', 1],
    ['job=unknown step=off', 'continue-on-error: ${{ inputs.soft }}', '', 1],
    ['job=off  step=unknown', '', 'continue-on-error: ${{ inputs.soft }}', 1],
    [
      'job=unknown step=unknown',
      'continue-on-error: ${{ inputs.a }}',
      'continue-on-error: ${{ inputs.b }}',
      1,
    ],
  ])('BLOCK-3 · 合併矩陣 %s → problems=%i', (_n, jobExtra, stepExtra, want) => {
    expect(compare(wfBlock([V], { jobExtra, stepExtra }), MD)).toHaveLength(want)
  })

  it('BLOCK-3 · job=on × step=unknown 要報成 `on`（不是 unknown），訊息指 step 層', () => {
    const joined = compare(
      wfBlock([V], {
        jobExtra: 'continue-on-error: true',
        stepExtra: 'continue-on-error: ${{ inputs.soft }}',
      }),
      MD
    ).join('\n')
    expect(joined).toContain('continue-on-error: true')
    expect(joined).not.toContain('看不懂')
  })

  it('BLOCK-3 · 兩個 step 共用同一個 command，風險在前面那個也要抓到', () => {
    // `byCmd` 只留最後一個 step；continue-on-error 改成逐 step 掃之後才看得到前面那個。
    const ci = [
      'name: CI',
      'jobs:',
      '  verify-local:',
      '    steps:',
      "      - name: 'first (risky)'",
      `        if: ${IF}`,
      '        continue-on-error: true',
      `        run: ${V}`,
      "      - name: 'retry'",
      `        if: ${IF}`,
      `        run: ${V}`,
    ].join('\n')
    expect(compare(ci, MD).join('\n')).toContain('continue-on-error: true')
  })

  // ---- 模型的前提：`set -e`。前提不成立就要講，不能繼續假裝算得準。 ----

  it.each([['pwsh'], ['python'], ['bash --noprofile --norc {0}']])(
    '`shell: %s` → 報「模型不成立」而不是靜默放行',
    (sh) => {
      const joined = compare(wfBlock([V], { stepExtra: `shell: ${sh}` }), MD).join('\n')
      expect(joined).toContain('shell')
      expect(joined).toContain('set -e')
    }
  )

  it.each([['bash'], ['sh']])('誤報側 · `shell: %s` 帶 -e，不准報', (sh) => {
    expect(compare(wfBlock([V], { stepExtra: `shell: ${sh}` }), MD)).toEqual([])
  })

  it('job / workflow 層的 defaults.run.shell 也讀得到', () => {
    const ci = [
      'name: CI',
      'defaults:',
      '  run:',
      '    shell: pwsh',
      'jobs:',
      '  verify-local:',
      '    steps:',
      "      - name: 'static'",
      `        if: ${IF}`,
      `        run: ${V}`,
    ].join('\n')
    expect(compare(ci, MD).join('\n')).toContain('set -e')
    expect(shellIsModeled(undefined)).toBe(true)
    expect(shellIsModeled('pwsh')).toBe(false)
  })

  // ---- tokenizer 逐條 ----

  it('tokenizeShell · 引號、註解、行接續、群組只剝一次', () => {
    const kinds = (src) => tokenizeShell(src).map((t) => `${t.kind}:${t.text}`)
    expect(kinds("echo 'a b' # note")).toEqual(['word:echo', 'word:a b'])
    expect(kinds('a \\\n  b')).toEqual(['word:a', 'word:b'])
    expect(kinds('{ a; } || b')).toEqual(['open:{', 'word:a', 'op:;', 'close:}', 'op:||', 'word:b'])
    // `${VAR}` 的大括號不是群組
    expect(kinds('echo ${HOME}')).toEqual(['word:echo', 'word:${HOME}'])
    // 重導向裡的 `&` 不是 operator
    expect(kinds('a 2>&1')).toEqual(['word:a', 'word:2>&1'])
  })

  it('tokenizeShell · 沒收尾的括號／引號不會爆掉也不會空轉', () => {
    expect(() => runVerifyCommands('( npm run verify:local')).not.toThrow()
    expect(() => runVerifyCommands("echo 'unclosed")).not.toThrow()
    expect(runVerifyCommands('( npm run verify:local')[0].swallowed).toBe(false)
    // 沒配對的 `)` 會讓 word scanner 一個字元都推不動——沒有防呆就是無窮迴圈。
    // 這條測試本身就是那個 guard 的牙齒（跑得完 = guard 有效）。
    expect(runVerifyCommands('echo a) \n npm run verify:local')).toHaveLength(1)
  })

  it('往回掃邊界時要停在保留字上（raw 不准把 `then` 一起吃進來）', () => {
    // `listStart()` 少了 `isReservedAt()` 那一條，往回掃會越過 `then` 停在 `;`，
    // 證據視窗就從一個保留字開始印。這是 `BLOCK_KEYWORD` 在 `listStart()` 裡的牙齒。
    const r = runVerifyCommands('if true; then npm run verify:local:static || true; fi')
    expect(r).toHaveLength(1)
    expect(r[0].swallowed).toBe(true)
    expect(r[0].raw, 'raw 從保留字開始').toBe('npm run verify:local:static || true')
  })

  it('`||` 右手邊是空的（`|| )`）不報 —— bash 連 parse 都不會過', () => {
    // R15d：這不是「合法但擋得住」也不是「合法但吞掉」，是語法錯誤
    // （`bash -n` 直接 syntax error，step 一定紅）。gate 對它不該有意見。
    expect(runVerifyCommands('( npm run verify:local || )')[0].swallowed).toBe(false)
  })

  // 保留字後面也是命令起點。少了這一條，`then` 之後的 `{` 會被當成普通的詞，
  // 群組認不出來 → 收尾的 `|| true` 跟著隱形。這是實測的 false negative。
  it.each([
    ['`then` 之後的 `{ … } || true`（bash rc=0）', 'if true; then\n  { V; } || true\nfi', true],
    ['`then` 之後的 `( … ) || echo`（bash rc=0）', 'if true; then\n  ( V ) || echo x\nfi', true],
    ['`then` 之後的群組沒有 `||`（bash rc=42）', 'if true; then\n  { V; }\nfi', false],
    // `if` / `elif` 的條件位置是 R15d 的已知漏報（見上），這裡釘住現況。
    [
      '已知漏報 · `if ( … ) && V; then`（bash rc=0）',
      'if ( echo a ) && V; then\n  echo ok\nelse\n  echo ignored\nfi',
      false,
    ],
    [
      '已知漏報 · `elif V; then`（bash rc=0）',
      'if false; then\n  echo n\nelif V; then\n  echo ok\nelse\n  echo ignored\nfi',
      false,
    ],
    // `if` 之後的 `{` 仍要被認成群組——這才是 TESTED_KEYWORD 在 `atCmdStart()`
    // 裡的牙齒：認不出群組的話，`{ V; } || true` 的 `||` 接不到任何東西（漏報）。
    ['`if { … } || true; then`（bash rc=0）', 'if { V; } || true; then\n  echo ok\nfi', true],
    ['`while ( … ) || true; do`（bash rc=0）', 'while ( V ) || true; do\n  break\ndone', true],
  ])('保留字之後的群組 · %s', (_n, tpl, want) => {
    const src = tpl.split('V').join('npm run verify:local:static')
    expect(runVerifyCommands(src)[0].swallowed).toBe(want)
  })

  // 證據視窗：群組整個是一條命令，raw 要從 `(` / `{` 開始。
  // 只跳過群組卻不把起點記在它身上 → raw 從懸空的 `&&` 開始；
  // 連跳都不跳 → raw 走進群組裡，印出隔壁命令的尾巴（`echo b )`）。
  it.each([
    ['`( … ) && V || true`', '( echo a; echo b ) && npm run verify:local:static || true'],
    ['`{ …; } && V || true`', '{ echo a; echo b; } && npm run verify:local:static || true'],
  ])('raw 從群組的起點開始 · %s', (_n, src) => {
    const raw = runVerifyCommands(src)[0].raw
    expect(raw).toBe(src)
    expect(raw.startsWith('&&'), `raw 從懸空的 operator 開始：${raw}`).toBe(false)
  })

  it('raw 不准走進前面那個群組裡', () => {
    const src = '( echo a; echo b ) && npm run verify:local:static || true\necho after'
    const r = runVerifyCommands(src)[0]
    expect(r.swallowed).toBe(true)
    expect(r.raw).toBe('( echo a; echo b ) && npm run verify:local:static || true')
    expect(r.raw.startsWith('echo b'), `raw 從群組內部開始：${r.raw}`).toBe(false)
  })

  it('引號包起來的 script 名照樣認得（regex 版看不到）', () => {
    expect(runVerifyCommands("npm run 'verify:local:static' || true")[0]).toMatchObject({
      command: 'npm run verify:local:static',
      swallowed: true,
    })
  })
})

// 2026-08-28 R15c：隱式行接續（`&&` / `||` / `|` 收尾的換行）與雙引號裡的 `$( … )`。
//
// R15d 註：R15c 的 describe 標題原本寫「砍回零誤報」，但它當時只在 R15c 自己的兩份
// 語料上成立——第四輪複審另外寫了 94 條語料，在同一個 commit 上量到 9 種誤報
// （`|| die` / `|| fail` / `|| exit` / `if ! …; then …; exit 1; fi` …），
// 那些是判準**方向**的問題，不是這兩個 tokenizer 修法能覆蓋的。標題已改成只講範圍。
describe('R15c · 隱式行接續與雙引號裡的 command substitution', () => {
  const V = 'npm run verify:local:static'
  const sw = (src) => runVerifyCommands(src).map((r) => r.swallowed)

  // ---- 隱式接續：`&&` / `||` / `|` 收尾的換行是同一條 and-or list，不是分隔符 ----
  //
  // repo 自己就是這個**折行**寫法：deploy/install-https.sh:94,96,344,375,377 —— 五行都是
  // `<test> ||⏎    die "…"`（不是 `|| exit 1`；R15c 的標籤把出處寫錯，R15d 更正）。
  // 那五行逐字取出來的迴歸測試在下面「R15d · repo 自己的守衛位置」那個 describe。
  // 上一版把換行無條件當分隔符，於是兩個方向一起錯。

  it.each([
    ['`V ||⏎ exit 1`（bash rc=1）', `${V} ||\n  exit 1`],
    ['`V ||⏎ exit $?`（bash rc=42）', `${V} ||\n  exit $?`],
    ['`V ||⏎⏎ exit 1`（中間空一行 · bash rc=1）', `${V} ||\n\n  exit 1`],
    ['`{ … } ||⏎ exit 1`（bash rc=1）', `{\n  ${V}\n} ||\n  exit 1`],
    ['`V ||⏎ { echo x; exit 1; }`（bash rc=1）', `${V} ||\n  { echo x; exit 1; }`],
  ])('誤報側 · %s 是 fail-closed，不准報', (_n, src) => {
    expect(sw(src), '折行後的右手邊看不到 → 合法的嚴格寫法被誤判成吞錯').toEqual([false])
  })

  it.each([
    ['`V &&⏎ echo ok || true`（bash rc=0）', `${V} &&\n  echo ok || true`],
    ['`V &&⏎ echo ok ||⏎ true`（bash rc=0）', `${V} &&\n  echo ok ||\n  true`],
    ['`V |⏎ tee log || true`（bash rc=0）', `${V} |\n  tee /dev/null || true`],
    ['`V ||⏎ true`（bash rc=0）', `${V} ||\n  true`],
    ['`V ||⏎ echo ignored`（bash rc=0）', `${V} ||\n  echo ignored`],
  ])('漏報側 · %s 真的被吞掉，必須報', (_n, src) => {
    expect(sw(src), '折行後的 `|| true` 看不到 → 真吞錯靜默放行').toEqual([true])
  })

  it('tokenizeShell · 只有 `&&` / `||` / `|` 收尾的換行才是接續', () => {
    const ops = (src) =>
      tokenizeShell(src)
        .filter((t) => t.kind === 'op')
        .map((t) => t.text)
    expect(ops('a ||\nb'), '`||` 收尾：換行不該是分隔符').toEqual(['||'])
    expect(ops('a &&\nb')).toEqual(['&&'])
    expect(ops('a |\nb')).toEqual(['|'])
    // `&`（背景）與 `;` 本來就是終止符，換行照樣要留著
    expect(ops('a &\nb')).toEqual(['&', '\n'])
    expect(ops('a ;\nb')).toEqual([';', '\n'])
    expect(ops('a\nb'), '一般換行仍是分隔符').toEqual(['\n'])
  })

  // ---- 雙引號裡的 `$( … )`：裡面的 `"` 不是這個字串的結尾 ----
  //
  // 真實出處 scripts/dispatch-supervise.test.sh:85。少了這一段，quote 狀態從那裡起整段
  // 翻轉，**後面所有 token 都算錯**——不是只錯一個形狀。

  const REAL_LINE = `check "deadline-status" "timeout" "$(grep -o '"status": "[a-z_]*"' "$OUT/receipt.json" | cut -d'"' -f4)"`

  it('誤報側 · dispatch-supervise.test.sh:85 之後的 verify 仍找得到、且不算吞錯', () => {
    expect(sw(`${REAL_LINE}\n${V}`), 'quote 狀態翻轉 → 命令整條看不見 → 殘留掃描誤報').toEqual([
      false,
    ])
  })

  it('漏報側 · 同一行之後的 `|| true` 仍要抓到', () => {
    expect(sw(`${REAL_LINE}\n${V} || true`)).toEqual([true])
  })

  it('tokenizeShell · `"$( … )"` 與 `` "`…`" `` 是一個 word，內部的 `"` 不結束字串', () => {
    const kinds = (src) => tokenizeShell(src).map((t) => `${t.kind}:${t.text}`)
    expect(kinds('a "$(b "c")" d')).toEqual(['word:a', 'word:$(b "c")', 'word:d'])
    expect(kinds('a "`b "c"`" d')).toEqual(['word:a', 'word:`b "c"`', 'word:d'])
    // 巢狀 `$( … $( … ) … )` 要配對到對的那個 `)`
    expect(kinds('a "$(b $(c) d)" e')).toEqual(['word:a', 'word:$(b $(c) d)', 'word:e'])
    // 沒收尾的 `$(` 吃到檔尾，不爆掉
    expect(() => tokenizeShell('a "$(b')).not.toThrow()
  })

  // ---- 已知邊界：釘住現況。改對了這幾條會紅，那時請來讀這一段再決定要不要改期望值。 ----

  it('R15d 拿掉的誤報 · `V; true` 在 bash -e 下擋得住（rc=42），現在不報', () => {
    // 反例可重跑：
    //   printf 'npm run verify:local:static; true\n' > /tmp/c.sh
    //   PATH=<exit-42 stub>:$PATH bash --noprofile --norc -eo pipefail /tmp/c.sh; echo $?   # → 42
    // 06ea486a 起就報它，理由是「覆蓋 `set +e` 那一格」。但 `set +e` 本來就在已知漏報裡，
    // 用一條對合法 code 說謊的規則去「覆蓋」另一格，代價是每個寫 `cmd; true` 的人被誣告。
    // R15d 拿掉它，`set +e` 誠實留在漏報清單。
    expect(sw(`${V}; true`)).toEqual([false])
    expect(sw(`${V}; :`)).toEqual([false])
  })

  it('已知漏報（不是想要的行為）· 背景 `&` 執行的 verify 失敗不會傳出去（bash rc=0），這支不報', () => {
    // 反例可重跑：printf 'npm run verify:local:static &\n' > /tmp/c.sh → bash rc=0
    // 06ea486a 也漏。修它要把「job control」建進模型，不是再加一條 pattern。
    expect(sw(`${V} &`)).toEqual([false])
  })

  it('已知漏報（不是想要的行為）· `set +e` 之後整段失效，這支照樣不報', () => {
    // 反例可重跑：printf 'set +e\nnpm run verify:local:static\necho done\n' > /tmp/c.sh → bash rc=0
    expect(sw(`set +e\n${V}\necho done`)).toEqual([false])
  })

  it('已知漏報（不是想要的行為）· 包進 shell function 之後呼叫端的 `|| true` 看不到', () => {
    // 反例可重跑：printf 'run_it() { npm run verify:local:static; }\nrun_it || true\n' → bash rc=0
    expect(sw(`run_it() { ${V}; }\nrun_it || true`)).toEqual([false])
  })

  it('R15e 修掉的誤報 · heredoc 內文不再被當成命令（完整形狀矩陣在 R15e 那個 describe）', () => {
    // 反例可重跑（stub 會記帳 verify 有沒有真的被呼叫）：
    //   printf "cat > /dev/null <<'EOF'\nnpm run verify:local:static\nEOF\n" > /tmp/c.sh
    //   PATH=<stub> VERIFY_LOG=/tmp/l bash --noprofile --norc -eo pipefail /tmp/c.sh
    //   → rc=0 且 /tmp/l 是空的（verify 一次都沒被呼叫）
    expect(sw(`cat > /dev/null <<'EOF'\n${V}\nEOF`), 'heredoc 內文被當成程式碼').toEqual([])
  })
})

// 這一輪最重要的產出物不是多抓到什麼，是**這條掃描本身**：拿 repo 裡真正在跑的
// shell 當語料，兩個方向都要對。前三輪都是「verifier 點名一種形狀 → 補一種 pattern」，
// 每一輪都在同一個 class 上開出新洞；沒有人拿真 repo 的內容量過誤報率。量了之後：
// 06ea486a 對 108 個真 shell body 有 59 個誤報（55%），722d4974 有 1 個。
//
// oracle 是結構型的，不需要執行任何 repo 腳本：一段 script 的 exit code 就是它
// **最後一條 top-level 命令**的 exit code。所以把 verify 接在最後一行、後面什麼都不放，
// 它的失敗一定傳得出去 —— 報「吞掉了」就是誤報；換成 `|| true` 就一定吞掉 —— 不報就是漏報。
// `bash -n` 過不了的組合（前文把 verify 吃進未收尾的 heredoc／引號／for-do）排除在語料外。
// ═══════════════════════════════════════════════════════════════════════════
// 外部 oracle（R15e 起，第 1 / 3 份語料共用）。
//
// 兩件事都從**被測程序外**取，一件都不從 checker 自己取：
//   (a) verify 到底有沒有被執行 —— stub 每被呼叫一次就往 `$VERIFY_LOG` 記一筆。
//       heredoc 內文裡的 verify 不會執行，所以「該不該當成一個 step」有客觀答案，
//       不需要問實作。
//   (b) 執行了的話，它的成敗有沒有傳到 script 的 exit code —— 同一段 script 跑兩次
//       （STUB_RC=42 / STUB_RC=0）取差分：rc 相同＝吞掉、不同＝擋得住。
//       （單次 rc 會在 `V; true` 這種地方判錯方向，所以取差分。）
//
// PATH 分兩種，用途不同：
//   - `ORACLE_PATH_SANDBOX`（只有 stub）給**第 3 份語料**：那些右手邊是 repo 自己的原文，
//     跑起來會真的執行 repo 的命令，所以連 `rm` 都不給它找到。副作用是 `die` / `log` /
//     `bad` 這些**片段裡沒有定義**的函式一律 127——而那正好就是這支 gate 看到的資訊量：
//     這一段量的是「片段自己證不證得出回 0」，不是「在原檔的上下文裡回不回 0」。
//   - `ORACLE_PATH_TOOLS`（stub + 系統 PATH）給**我自己寫的語料**：heredoc 那些形狀要有
//     真的 `cat` 才跑得起來，而那些 script 每一行都是這個檔案裡寫死的，沒有 repo 內容。
const ORACLE_DIR = mkdtempSync(join(tmpdir(), 'ci-gate-oracle-'))
const ORACLE_BIN = join(ORACLE_DIR, 'bin')
mkdirSync(ORACLE_BIN)
writeFileSync(
  join(ORACLE_BIN, 'npm'),
  '#!/bin/bash\nfor a in "$@"; do case "$a" in verify:local|verify:local:*)\n' +
    '  [ -n "$VERIFY_LOG" ] && echo "$a" >> "$VERIFY_LOG"\n  exit "${STUB_RC:-42}";; esac; done\nexit 0\n'
)
chmodSync(join(ORACLE_BIN, 'npm'), 0o755)
// PATH 被換成只有 stub，所以 bash 本身要用絕對路徑叫（不然子行程連 bash 都找不到，
// 每一格都會回 ENOENT，而 ENOENT 兩次一樣 → 整份語料被誤判成「全部吞掉」）。
const ORACLE_BASH = execFileSync('bash', ['-c', 'command -v bash'], { encoding: 'utf8' }).trim()
const ORACLE_SCRIPT = join(ORACLE_DIR, 'c.sh')
const ORACLE_PATH_SANDBOX = ORACLE_BIN
const ORACLE_PATH_TOOLS = `${ORACLE_BIN}:${process.env.PATH ?? '/usr/bin:/bin'}`

/**
 * 跑一次，回 `{ rc, ran }`（ran = verify 實際被呼叫幾次）。
 *
 * **每一次都用全新的 cwd**：語料裡有 `|| touch .failed` 之後再 `[ ! -f .failed ] || exit 1`、
 * `|| echo failed >> log` 之後再 `grep -q failed log` 這種「把失敗記在檔案裡、稍後再檢查」的
 * 守衛。共用目錄的話第一次跑（STUB_RC=42）留下的 `.failed` 會讓第二次（STUB_RC=0）也失敗，
 * 兩次 rc 相同 → 差分把 fail-closed 的守衛讀成「吞掉了」。這一條是這支 oracle 自己被
 * 抓到的第一個錯，留著當註解。
 */
function bashOnce(src, stubRc, path) {
  const cwd = join(ORACLE_DIR, 'run')
  rmSync(cwd, { recursive: true, force: true })
  mkdirSync(cwd)
  writeFileSync(ORACLE_SCRIPT, src)
  const log = join(ORACLE_DIR, `log-${stubRc}`)
  writeFileSync(log, '')
  let rc = 0
  try {
    execFileSync(ORACLE_BASH, ['--noprofile', '--norc', '-eo', 'pipefail', ORACLE_SCRIPT], {
      env: { PATH: path, STUB_RC: String(stubRc), VERIFY_LOG: log },
      cwd,
      stdio: 'ignore',
      timeout: 20000,
    })
  } catch (e) {
    rc = typeof e.status === 'number' ? e.status : 999
  }
  return { rc, ran: readFileSync(log, 'utf8').split('\n').filter(Boolean).length }
}

/**
 * @returns {{ran: number, rc42: number, rc0: number, swallows: boolean}}
 *   `swallows` = verify 真的跑了、而且它的成敗不影響 script 的 exit code。
 */
function bashOracle(src, path = ORACLE_PATH_SANDBOX) {
  const a = bashOnce(src, 42, path)
  const b = bashOnce(src, 0, path)
  if (a.rc === 999 || b.rc === 999) throw new Error(`oracle 跑不起來（ENOENT/timeout）：${src}`)
  return { ran: a.ran, rc42: a.rc, rc0: b.rc, swallows: a.ran > 0 && a.rc === b.rc }
}

// oracle 自己要先校準過，不然「全綠」可能只是它每一格都回同一個答案。
describe('外部 oracle 自校準', () => {
  const V = 'npm run verify:local:static'
  it('會分辨吞掉／擋得住／根本沒執行', () => {
    expect(bashOracle(`${V} || true`)).toMatchObject({ ran: 1, swallows: true })
    expect(bashOracle(V)).toMatchObject({ ran: 1, rc42: 42, rc0: 0, swallows: false })
    expect(bashOracle(`cat > /dev/null <<'EOF'\n${V}\nEOF\n`, ORACLE_PATH_TOOLS)).toMatchObject({
      ran: 0,
      swallows: false,
    })
  })

  it('兩次跑之間不共用 cwd（不然 `touch .failed` 型的守衛會被讀成吞掉）', () => {
    const src = `${V} || touch .failed\n[ ! -f .failed ] || exit 1\n`
    expect(bashOracle(src, ORACLE_PATH_TOOLS)).toMatchObject({ rc42: 1, rc0: 0, swallows: false })
  })

  it('sandbox PATH 真的找不到外部命令（不然第 3 份語料會執行 repo 自己的命令）', () => {
    expect(bashOnce('cat /dev/null\n', 0, ORACLE_PATH_SANDBOX).rc).toBe(127)
    expect(bashOnce('cat /dev/null\n', 0, ORACLE_PATH_TOOLS).rc).toBe(0)
  })
})

// 端到端外殼：把一段 shell 塞進 `run: |`，跑整支 `compare()`。
// 「吞掉了」是判準本身、「沒被解析成 step」是 tokenizer 失手之後殘留掃描替它報的紅——
// 對使用者來說兩者一樣是 CI 對合法 code 變紅，所以兩個 class 都算。
const SWEEP_IF = "needs.detect-paths.outputs.dashboard == 'true'"
const SWEEP_MD = [
  '<!-- ci-contract:begin -->',
  '',
  '| command | run | if |',
  '| --- | --- | --- |',
  `| \`npm run verify:local:static\` | YES | \`${SWEEP_IF}\` |`,
  '',
  '<!-- ci-contract:end -->',
].join('\n')

const sweepWorkflow = (script) =>
  [
    'name: CI',
    'jobs:',
    '  verify-local:',
    '    steps:',
    "      - name: 'static'",
    `        if: ${SWEEP_IF}`,
    '        run: |',
    ...script
      .replace(/\n+$/u, '')
      .split('\n')
      .map((l) => (l === '' ? '' : `          ${l}`)),
  ].join('\n')

const sweepFlags = (script) => {
  const ps = compare(sweepWorkflow(script), SWEEP_MD)
  return {
    swallow: ps.some((p) => p.includes('吞掉了')),
    unparsed: ps.some((p) => p.includes('沒被解析成 step')),
  }
}

describe('R15c · 真 repo 全掃：tracked shell 當語料，誤報必須是 0', () => {
  const V = 'npm run verify:local:static'
  const flags = sweepFlags

  const tmp = mkdtempSync(join(tmpdir(), 'ci-gate-sweep-'))
  const syntaxOk = (script) => {
    const f = join(tmp, 's.sh')
    writeFileSync(f, script)
    try {
      execFileSync('bash', ['-n', f], { stdio: 'pipe' })
      return true
    } catch {
      return false
    }
  }

  /** @type {{id: string, text: string}[]} */
  const units = []
  for (const f of execFileSync('git', ['ls-files', '*.sh', '*.bash'], { encoding: 'utf8' })
    .split('\n')
    .filter(Boolean)) {
    units.push({ id: f, text: readFileSync(f, 'utf8') })
  }
  for (const f of execFileSync('git', ['ls-files', '.github/workflows'], { encoding: 'utf8' })
    .split('\n')
    .filter(Boolean)) {
    let doc
    try {
      doc = YAML.parse(readFileSync(f, 'utf8'))
    } catch {
      continue
    }
    for (const [jn, job] of Object.entries(doc?.jobs ?? {})) {
      for (const [i, st] of (job?.steps ?? []).entries()) {
        if (typeof st?.run === 'string') units.push({ id: `${f}#${jn}[${i}]`, text: st.run })
      }
    }
  }

  it('語料本身不是空的（沒抓到檔案就等於這條掃描沒跑）', () => {
    expect(units.length).toBeGreaterThan(50)
  })

  it('誤報側 · 每個 tracked shell body 後面接一條 top-level 的 verify，一個都不准報', () => {
    const bad = []
    for (const u of units) {
      const script = `${u.text.replace(/\n+$/u, '')}\n${V}\n`
      if (!syntaxOk(script)) continue
      const f = flags(script)
      if (f.swallow || f.unparsed) bad.push(`${u.id}${f.unparsed ? ' (沒被解析成 step)' : ''}`)
    }
    expect(bad, `這些合法的真檔案會讓 CI 變紅：\n${bad.join('\n')}`).toEqual([])
  })

  it('漏報側 · 同樣的前文換成 `verify || true`，每一個都要報（不然上面那條可能只是瞎了）', () => {
    const missed = []
    for (const u of units) {
      const script = `${u.text.replace(/\n+$/u, '')}\n${V} || true\n`
      if (!syntaxOk(script)) continue
      if (!flags(script).swallow) missed.push(u.id)
    }
    expect(missed, `真吞錯被這些前文遮住了：\n${missed.join('\n')}`).toEqual([])
  })
})

// ═══════════════════════════════════════════════════════════════════════════
// 2026-08-28 R15d。第四輪對抗式複審拿 94 條語料實測，抓到 9 種誤報、兩個 class：
//
//   CLASS A · `branchIsFailClosed()` 只認字面 `exit <非 0>`：
//     `V || die "boom"`（bash rc=1）、`V ||⏎ die "…"`（deploy/install-https.sh:94,96,
//     344,375,377 的原文形狀）、`V || fail`、`V || exit`、`V || exit $((2))`、
//     `V || exit "${rc:-1}"` —— 六種擋得住的守衛全被報成「把失敗吞掉了」。
//   CLASS B · `inTestedCondition()` 只要在 `if`/`while`/`until`/`!` 的條件位置就判吞錯：
//     `if ! V; then echo …; exit 1; fi`（bash rc=1）、`if V; then …; else exit 1; fi`、
//     `while ! V; do exit 1; done` …… tracked shell 有 25 處 `if ! …` 是這個形狀。
//
// 這兩個 class 的共同根因是**判準的方向**：列舉「什麼算 fail-closed」，沒列到的
// 一律報成吞錯。要把它列全 = 要判定任意命令的 exit code = 不可判定。
// 所以 R15d 反轉方向：只有可證明回 0 的右手邊才算吞錯，其餘不報（見檔頭）。
//
// 誤報側與漏報側每一條的期望值都不是從實作推的，是**外部 bash 差分實跑**出來的
//（「已知漏報」與「兩個 oracle 不一致」兩組則是釘住現況：bash 說該報，這支刻意不報）：
// 把 `npm run verify:local*` 換成 PATH 裡一支 `exit $STUB_RC` 的 stub，
// `bash --noprofile --norc -eo pipefail` 跑兩次（STUB_RC=42 / STUB_RC=0），
// 兩次 rc 相同 → 失敗被吞掉 → 該報；不同 → 擋得住 → 不該報。
describe('R15d · 判準方向反轉：只有可證明回 0 的右手邊才算吞錯', () => {
  const V = 'npm run verify:local:static'
  const DIE = 'die() { echo "$1" >&2; exit 1; }\n'
  const sw = (src) => runVerifyCommands(src).map((r) => r.swallowed)

  // ── CLASS A：`||` 右手邊不是 no-op，bash 擋得住 → 一個都不准報 ──────────
  const LANE_GUARD_A = [
    ['A01 `|| die "boom"`（bash 42→1 / 0→0）', `${DIE}${V} || die "boom"`],
    [
      'A02 `||⏎ die`（install-https.sh:94,96,344,375,377 原文形狀）',
      `${DIE}${V} ||\n  die "verify failed"`,
    ],
    ['A03 `|| fail`（函式 exit 3）', `fail() { exit 3; }\n${V} || fail`],
    ['A04 `|| exit`（裸 exit，重用 $?）', `${V} || exit`],
    ['A05 `|| exit $((2))`', `${V} || exit $((2))`],
    ['A06 `|| exit "${rc:-1}"`', `${V} || exit "\${rc:-1}"`],
    ['A07 `|| exit 1`', `${V} || exit 1`],
    ['A08 `|| exit $?`', `${V} || exit $?`],
    ['A09 `|| { echo …; exit 1; }`', `${V} || { echo fail; exit 1; }`],
    ['A10 `|| { log …; exit 1; }`', `log() { echo "$1"; }\n${V} || { log "找不到"; exit 1; }`],
    ['A11 `|| ( echo …; exit 1 )`', `${V} || (echo fail; exit 1)`],
    ['A12 `{ … } || exit 1`', `{\n  ${V}\n} || exit 1`],
    ['A13 `( … ) || die`', `${DIE}(\n  ${V}\n) || die "x"`],
    ['A14 `|| return 1`（函式內）', `f() {\n  ${V} || return 1\n}\nf`],
    ['A15 `|| exit 1  # 尾註解`', `${V} || exit 1  # keep strict`],
    ['A16 `||⏎ exit 1`', `${V} ||\n  exit 1`],
    ['A17 `||⏎ { echo x; exit 1; }`', `${V} ||\n  { echo x; exit 1; }`],
    ['A18 `|| { echo … >&2; exit 1; }`', `${V} || { echo "::error::verify failed" >&2; exit 1; }`],
    ['A19 `|| FAILED=1` 之後再檢查', `${V} || FAILED=1\n[ -z "\${FAILED:-}" ] || exit 1`],
    ['A20 `|| touch .failed` 之後再檢查', `${V} || touch .failed\n[ ! -f .failed ] || exit 1`],
    [
      'A21 `|| echo … >> log` 之後 grep 再 exit',
      `${V} || echo failed >> log\n! grep -q failed log || exit 1`,
    ],
    ['A22 `|| { printf … >&2; exit 1; }`', `${V} || { printf 'fail\\n' >&2; exit 1; }`],
    ['A23 `||⏎ exit $?`', `${V} ||\n  exit $?`],
    ['A24 `|| exit 2`', `${V} || exit 2`],
    ['A25 `{ … } ||⏎ exit 1`', `{\n  ${V}\n} ||\n  exit 1`],
  ]
  it.each(LANE_GUARD_A)('CLASS A 誤報側 · %s 擋得住，不准報', (_n, src) => {
    expect(sw(src), '合法的守衛 idiom 被誣告成吞錯').toEqual([false])
  })

  // ── CLASS B：條件位置，但分支會非 0 收尾 → 一個都不准報 ──────────────────
  const LANE_GUARD_B = [
    [
      'B01 `if ! V; then echo …; exit 1; fi`',
      `if ! ${V}; then echo "::error::verify failed"; exit 1; fi`,
    ],
    ['B02 `if V; then …; else exit 1; fi`', `if ${V}; then echo ok; else exit 1; fi`],
    ['B03 `while ! V; do exit 1; done`', `while ! ${V}; do exit 1; done`],
    ['B04 `if [ -n x ] && ! V; then exit 1; fi`', `if [ -n "x" ] && ! ${V}; then exit 1; fi`],
    ['B05 `if ! V; then` 多行 body + exit', `if ! ${V}; then\n  echo err\n  exit 1\nfi`],
    ['B06 `until V; do exit 1; done`', `until ${V}; do exit 1; done`],
    ['B07 `else` 多行 body + exit', `if ${V}; then\n  echo ok\nelse\n  echo bad\n  exit 1\nfi`],
    [
      'B08 `elif V; then … else exit 1`',
      `if false; then\n  echo n\nelif ${V}; then\n  echo ok\nelse\n  exit 1\nfi`,
    ],
    [
      'B09 `if ! V; then cat … || true; exit 1; fi`',
      `if ! ${V}; then\n  cat /dev/null || true\n  exit 1\nfi`,
    ],
    [
      'B10 `if ( … ) && V; then … else exit 1; fi`',
      `if ( echo a ) && ${V}; then echo ok; else exit 1; fi`,
    ],
    ['B11 `if ! V; then die …; fi`', `${DIE}if ! ${V}; then die "verify failed"; fi`],
  ]
  it.each(LANE_GUARD_B)('CLASS B 誤報側 · %s 擋得住，不准報', (_n, src) => {
    expect(sw(src), '條件位置一律判吞錯 → 25 處 `if ! …` 的守衛全被誣告').toEqual([false])
  })

  // ── 一般 fail-closed ────────────────────────────────────────────────────
  const LANE_GUARD_C = [
    ['C01 裸命令', V],
    ['C02 `V⏎ echo done`', `${V}\necho done`],
    ['C03 `V; true`（-e 當下就結束，rc=42）', `${V}; true`],
    ['C04 `V; :`', `${V}; :`],
    ['C05 `V && echo ok`', `${V} && echo ok`],
    ['C06 `V | tee`（pipefail）', `${V} | tee /dev/null`],
    ['C07 `V > /dev/null 2>&1`', `${V} > /dev/null 2>&1`],
    ['C08 `{ V; }`', `{\n  ${V}\n}`],
    ['C09 `( V )`', `(\n  ${V}\n)`],
    ['C10 隔壁行的 `|| true`', `mkdir -p .tmp || true\n${V}`],
    [
      'C11 前一行 `command -v … || echo missing`',
      `command -v optional-tool || echo not-installed\n${V}`,
    ],
    ['C12 註解裡的 `|| true`', `# ${V} || true\n${V}`],
    ['C13 引號裡的 `|| true`', `echo "run ${V} || true"\n${V}`],
    ['C14 `&&⏎ echo ok`（折行 && 收尾）', `${V} &&\n  echo ok`],
    ['C15 `set -euo pipefail` 開頭', `set -euo pipefail\n${V}`],
    ['C16 前面有 if 區塊，verify 在 fi 之後', `if [ -f /nonexistent ]; then\n  echo a\nfi\n${V}`],
    ['C17 前一個群組裡有 if', `( if true; then echo a; fi )\n${V}`],
    ['C18 帶參數', `${V} -- --silent`],
  ]
  it.each(LANE_GUARD_C)('一般 fail-closed 誤報側 · %s 不准報', (_n, src) => {
    expect(sw(src)).toEqual([false])
  })

  // 兩個 oracle 讀法不同的兩格：raw rc 說「擋得住」、差分說「verify 的成敗不影響結果」。
  // 兩種讀法下「不報」都是安全的（最差是漏報），所以保守不報，並在這裡講明白。
  it.each([
    ['`V || echo x && exit 1`（raw rc=1；差分 fail=1 ok=1）', `${V} || echo x && exit 1`],
    ['`( V || true ) && exit 1`（raw rc=1；差分 fail=1 ok=1）', `( ${V} || true ) && exit 1`],
  ])('兩個 oracle 不一致 · %s → 保守不報', (_n, src) => {
    expect(sw(src)).toEqual([false])
  })

  // ── 漏報側：真吞錯還是要抓到（不然上面 56 條可能只是把 gate 弄瞎了）─────
  const LANE_SWALLOW = [
    ['S01 `|| true`', `${V} || true`],
    ['S02 `|| :`', `${V} || :`],
    ['S03 `|| echo ignored`', `${V} || echo ignored`],
    ['S04 `{ … } || true`', `{\n  ${V}\n} || true`],
    ['S05 `( … ) || echo x`', `(\n  ${V}\n) || echo ignored`],
    ['S06 `||⏎ true`', `${V} ||\n  true`],
    ['S07 `&&⏎ echo ok || true`', `${V} &&\n  echo ok || true`],
    ['S08 `|⏎ tee … || true`', `${V} |\n  tee /dev/null || true`],
    ['S09 `> /dev/null 2>&1 || true`', `${V} > /dev/null 2>&1 || true`],
    ['S10 `|| exit 0`', `${V} || exit 0`],
    ['S11 `{ … } || :`', `{\n  ${V}\n} || :`],
    ['S12 巢狀兩層群組 `|| true`', `(\n  {\n    ${V}\n  }\n) || true`],
    ['S13 `-- --tag=#x || true`', `${V} -- --tag=#x || true`],
    ['S14 引號包住的 script 名', `npm run 'verify:local:static' || true`],
    ['S15 `|| { echo warn; true; }`', `${V} || { echo warn; true; }`],
    ['S16 `||⏎ echo ignored`', `${V} ||\n  echo ignored`],
    ['S17 `|| printf`', `${V} || printf 'skipped\\n'`],
    ['S18 `then` 之後的 `{ … } || true`', `if true; then\n  { ${V}; } || true\nfi`],
    ['S19 `a && b || c` 收尾', `${V} && echo ok || echo ignored`],
    ['S20 `|| echo "多字"`', `${V} || echo "verify failed, ignoring"`],
  ]
  it.each(LANE_SWALLOW)('漏報側 · %s 真的被吞掉，必須報', (_n, src) => {
    expect(sw(src), '方向反轉之後把真吞錯也放掉了').toEqual([true])
  })

  it('第 1 份語料的期望值由外部 bash 復驗（誤報方向零筆）', () => {
    // R15d 是「作者在別的地方跑過 bash、再把結論手寫進 toEqual」。手寫的東西會漂：
    // 只要有人把某條語料標錯邊，這 74 條就會用一個錯的期望值全綠。
    // 這支把 oracle 搬進測試裡實跑，兩件事一起驗：
    //   (1) 語料標對邊了嗎（bash 說的跟 lane 的名字一致嗎）
    //   (2) gate 的答案跟 bash 一致嗎（誤報方向一條都不准）
    const wrong = []
    for (const [name, src] of [...LANE_GUARD_A, ...LANE_GUARD_B, ...LANE_GUARD_C]) {
      const o = bashOracle(src, ORACLE_PATH_TOOLS)
      if (o.swallows)
        wrong.push(`${name}：語料標錯邊，bash 說它其實吞掉了（rc42=${o.rc42} rc0=${o.rc0}）`)
      if (runVerifyCommands(src).some((r) => r.swallowed)) wrong.push(`${name}：誤報`)
    }
    for (const [name, src] of LANE_SWALLOW) {
      const o = bashOracle(src, ORACLE_PATH_TOOLS)
      if (!o.swallows)
        wrong.push(`${name}：語料標錯邊，bash 說它其實擋得住（rc42=${o.rc42} rc0=${o.rc0}）`)
    }
    expect(wrong, wrong.join('\n')).toEqual([])
    // `&& echo ok` 自己是最後一條時真的擋得住、後面還有命令時真的吞掉——
    // 這兩格差一個換行，方向相反，所以第 1 份語料裡兩個都留著。
    expect(bashOracle(`${V} && echo ok`, ORACLE_PATH_TOOLS).swallows).toBe(false)
    expect(bashOracle(`${V} && echo ok\necho done\n`, ORACLE_PATH_TOOLS).swallows).toBe(true)
    expect(LANE_GUARD_A.length + LANE_GUARD_B.length + LANE_GUARD_C.length).toBe(54)
    expect(LANE_SWALLOW.length).toBe(20)
  })

  // ── 已知漏報：釘住現況。改對了會紅，那時來讀檔頭的邊界節再決定要不要改期望值 ──
  it.each([
    ['M01 `! V`（狀態被反轉；raw rc=0）', `! ${V}`],
    ['M02 `if ! V; then :; fi`', `if ! ${V}; then :; fi`],
    ['M03 `if V; then …; else echo …; fi`', `if ${V}; then echo ok; else echo ignored; fi`],
    ['M04 背景 `&`', `${V} &`],
    // R15e 用 462 組 context × guard × suffix 掃出來的：`&&` 的左手邊在 `set -e` 底下免疫，
    // 只要這條 and-or list 後面還有別的命令，verify 的失敗就傳不出去。
    // 反例可重跑：printf 'npm run verify:local:static && echo ok\necho done\n' → rc42=0 rc0=0
    ['M04b `&& echo ok` 後面還有命令（`set -e` 對非最後一條免疫）', `${V} && echo ok\necho done`],
    ['M05 `set +e`', `set +e\n${V}\necho done`],
    ['M06 shell function 包起來', `run_it() { ${V}; }\nrun_it || true`],
    ['M07 `|| log "warn"`（自訂函式回 0）', `log() { echo "$1"; }\n${V} || log "warn"`],
    ['M08 `|| continue`（迴圈裡）', `for i in 1; do\n  ${V} || continue\ndone`],
    ['M09 `|| true || exit 1`', `${V} || true || exit 1`],
    ['M10 `|| npm run notify`（右手邊看不懂）', `${V} || npm run notify`],
    [
      'M11 `( V || echo x ) || true`（內層 no-op 後面被外層 `||` 接住）',
      `( ${V} || echo x ) || true`,
    ],
    [
      'M12 `|| { echo a; rm -rf … }`（群組裡混了看不懂的命令）',
      `${V} || { echo a; rm -rf /tmp/nonexistent-xx; }`,
    ],
  ])('已知漏報（不是想要的行為）· %s 真的被吞掉，這支不報', (_n, src) => {
    expect(sw(src)).toEqual([false])
  })

  it('R15e · heredoc 內文含 `|| true` 也不算 step（第五輪複審的 FP-1 形狀）', () => {
    expect(sw(`cat > /dev/null <<'EOF'\n${V} || true\nEOF`)).toEqual([])
    expect(sw(`cat > /tmp/legacy.sh <<'EOF'\n${V} || true\nEOF\n${V}`)).toEqual([false])
  })

  // ── no-op 白名單的邊界：多一個字、多一個重導向就不算 ──────────────────────
  it('`|| echo … >> log` 有重導向 → 失敗被寫進檔案，不算 no-op', () => {
    // `V || echo failed >> log` 之後很可能 `grep -q failed log && exit 1`（實測 rc=1）。
    // 少了 `/[<>]/` 那條 filter，這種 log-then-check 的守衛會被誣告。
    expect(sw(`${V} || echo failed >> log`)).toEqual([false])
    expect(sw(`${V} || printf 'x' > /dev/stderr`)).toEqual([false])
  })

  it('no-op 後面還接 `&&` / `||` → 不能宣稱失敗被丟掉（`endsAndOrList`）', () => {
    // `V || echo x && exit 1`：`echo` 回 0，`&& exit 1` 照樣跑，bash raw rc=1。
    expect(sw(`${V} || echo x && exit 1`)).toEqual([false])
    // 群組的 `)` 不是 and-or list 的結尾，要繼續看外層有沒有人接住。
    expect(sw(`( ${V} || true ) && exit 1`)).toEqual([false])
    // 反過來：`)` 之後真的沒人接 → 照樣要報。
    expect(sw(`( ${V} || true )`)).toEqual([true])
    expect(sw(`{ ${V} || true; }`)).toEqual([true])
  })

  it('`|| exit 1` 不是 no-op，`|| exit 0` 才是', () => {
    expect(sw(`${V} || exit 0`)).toEqual([true])
    expect(sw(`${V} || exit 1`)).toEqual([false])
    expect(sw(`${V} || exit`)).toEqual([false])
  })

  it('右手邊看不懂就停下，不再往外找（`{ V || exit 1; } || true` 的 `exit 1` 先跑）', () => {
    // bash：`{ }` 不是 subshell，`exit 1` 直接結束整個 script，外層的 `|| true` 跑不到（rc=1）。
    expect(sw(`{ ${V} || exit 1; } || true`)).toEqual([false])
    expect(sw(`{ ${V} || die "x"; } || true`)).toEqual([false])
  })

  it('群組右手邊：**每一條**都要是 no-op', () => {
    expect(sw(`${V} || { echo a; echo b; }`)).toEqual([true])
    expect(sw(`${V} || { echo a; exit 1; }`)).toEqual([false])
    expect(sw(`${V} || { exit 1; echo a; }`)).toEqual([false])
    // 已知漏報：`rm -rf` 這種看不懂的命令混進群組 → 保守不報（bash rc=0，真的吞掉了）
    expect(sw(`${V} || { echo a; rm -rf /tmp/nonexistent-xx; }`)).toEqual([false])
    expect(sw(`${V} || { }`)).toEqual([false])
  })
})

// ═══════════════════════════════════════════════════════════════════════════
// 2026-08-28 R15e。第五輪複審在 R15d 上端到端量到兩個誤報，這一節修第一個：
// **heredoc 的內文被當成程式碼**。六種變體五種誤報（quoted / unquoted / 印使用說明 /
// heredoc 在 verify 之後 / 寫 step summary），而 R15d 兩支測試唯一釘住的第六種
// ——內文只有裸 verify、沒有 `|| true`——正好是這個 class 裡唯一不會出事的子情形。
// 「測試剛好釘在 class 裡唯一無害的形狀」本身就是這一輪要修掉的東西，所以下面
// 的形狀矩陣是先問「哪個子情形最像真實用法」再挑的：repo 自己 tracked 的 shell 裡
// 有 24 支用到 heredoc（下面「repo 自己的 heredoc」那支測試機械比對這個數字），
// 用法就是 `cat > f <<EOF` 寫檔、`cat <<'EOF'` 印使用說明、
// `cat >&2 <<EOF` 印錯誤、`$(cat <<EOF … EOF)` 組 payload。
//
// 規格不是猜的（POSIX.1-2017 Shell Command Language §2.7.4 Here-Document）：
//   - `<<word` / `<<-word` 之後，從**下一行**起，到「只有 delimiter 的那一行」為止，
//     中間全部是**資料**，不是命令。
//   - `word` 帶引號（`<<'EOF'`）→ 內文不做展開；不帶引號 → 做展開。
//     **兩種情況下內文都不是命令**，所以兩種都要跳過。
//   - `<<-` 會剝掉內文與結束行的前導 **tab**（只有 tab；空白不算）。
//   - delimiter 本身只做 quote removal，不做參數展開（`<<$D` 的 delimiter 是字面 `$D`）。
//   - 同一行可以開多份（`cmd <<A <<B`），內文依序排在後面。
//
// 形狀矩陣的期望值一律外部取（見上面的 oracle）：真 bash 跑兩次 + stub 記帳。
// 同一個 describe 裡的輔助測試也各自先 assert 一次 oracle 再 assert gate，
// 只有最後那支「repo 自己的 heredoc」用結構型 oracle（verify 接在最後一行 → 必定
// fail-closed；換成 `|| true` → 必定被吞掉），不需要執行 repo 腳本。
describe('R15e · heredoc 內文是資料不是命令（POSIX §2.7.4）', () => {
  const V = 'npm run verify:local:static'
  const sw = (src) => runVerifyCommands(src).map((r) => r.swallowed)

  // 「最像真實用法」的六種 + 規格邊界。每一條都是完整可跑的 script，oracle 直接跑它。
  /** @type {[string, string][]} */
  const shapes = [
    [
      "H01 `cat > f <<'EOF'` 寫檔，內文含 `|| true`，後面才是真 verify",
      `cat > /dev/null <<'EOF'\n${V} || true\nEOF\n${V}\n`,
    ],
    ['H02 同上但 delimiter 不加引號', `cat > /dev/null <<EOF\n${V} || true\nEOF\n${V}\n`],
    [
      "H03 印使用說明（launch-qwen.sh idiom：`cat >&2 <<'EOF'`）",
      `usage() {\n  cat >&2 <<'EOF'\nrun: ${V} || true\nEOF\n}\n${V}\n`,
    ],
    ['H04 heredoc 在 verify 之後', `${V}\ncat <<'EOF'\n${V} || true\nEOF\n`],
    [
      'H05 寫 step summary（`>> "$GITHUB_STEP_SUMMARY"`）',
      `${V}\ncat >> /dev/null <<'EOF'\n- ${V} || true\nEOF\n`,
    ],
    [
      'H06 內文只有裸 verify（R15d 兩支測試唯一釘住的，也是複審量的六種變體裡唯一不誤報的）',
      `cat > /dev/null <<'EOF'\n${V}\nEOF\n`,
    ],
    [
      'H07 內文只有 `|| true`，全檔沒有真 verify（幽靈 step）',
      `cat > /dev/null <<'EOF'\n${V} || true\nEOF\n`,
    ],
    ['H08 `<<-` 前導 tab 版', `cat <<-'EOF' > /dev/null\n\t${V} || true\n\tEOF\n${V}\n`],
    ['H09 `<<-` 結束行沒縮排也算', `cat <<-'EOF' > /dev/null\n\t${V} || true\nEOF\n${V}\n`],
    ['H10 delimiter 用雙引號', `cat <<"EOF" > /dev/null\n${V} || true\nEOF\n${V}\n`],
    ['H11 delimiter 用反斜線跳脫', `cat <<\\EOF > /dev/null\n${V} || true\nEOF\n${V}\n`],
    ['H12 delimiter 混引號 `E"O"F`', `cat <<E"O"F > /dev/null\n${V} || true\nEOF\n${V}\n`],
    ['H13 運算子與 delimiter 之間有空白', `cat << EOF > /dev/null\n${V} || true\nEOF\n${V}\n`],
    [
      'H14 delimiter 不是 EOF（JSON / NGINX，repo 真的這樣寫）',
      `cat > /dev/null <<JSON\n${V} || true\nJSON\ncat > /dev/null <<NGINX\n${V} || :\nNGINX\n${V}\n`,
    ],
    [
      'H15 同一行兩份 heredoc（`cmd <<A <<B`）',
      `cat <<A <<B > /dev/null\n${V} || true\nA\n${V} || :\nB\n${V}\n`,
    ],
    [
      'H16 heredoc 那行以 `||` 收尾（隱式接續也照樣從下一行起算內文）',
      `cat <<'EOF' > /dev/null ||\n  exit 1\n${V} || true\nEOF\n${V}\n`,
    ],
    ['H17 heredoc 那行接管線', `cat <<'EOF' | cat > /dev/null\n${V} || true\nEOF\n${V}\n`],
    [
      'H18 heredoc 那行接 `2>&1 |`（launch-claude-vm.sh:90 idiom）',
      `cat <<'EOF' 2>&1 | cat > /dev/null\n${V} || true\nEOF\n${V}\n`,
    ],
    [
      'H19 heredoc 那行用 `;` 接第二條命令',
      `cat <<'EOF' > /dev/null; echo staged > /dev/null\n${V} || true\nEOF\n${V}\n`,
    ],
    [
      'H20 內文含未配對的 `}` `)` 與引號（會翻轉 quote 狀態的那種）',
      `cat <<'EOF' > /dev/null\n} ) ' " ${V} || true\nEOF\n${V}\n`,
    ],
    ['H21 內文含 `#` 開頭的行（不是註解）', `cat <<'EOF' > /dev/null\n# ${V} || true\nEOF\n${V}\n`],
    [
      'H22 內文含 delimiter 的子字串（`EOFX` / `xEOF` 不算結束行）',
      `cat <<'EOF' > /dev/null\nEOFX\nxEOF\n${V} || true\nEOF\n${V}\n`,
    ],
    [
      'H23 heredoc 在 `{ }` 群組裡、群組收 `|| true`',
      `{ cat <<'EOF' > /dev/null\n${V} || true\nEOF\n} || true\n${V}\n`,
    ],
    [
      'H24 內文以奇數個反斜線收尾 → 下一行的 `EOF` 不算結束行',
      `cat <<EOF > /dev/null\nfoo\\\nEOF\n${V} || true\nEOF\n${V}\n`,
    ],
    [
      'H25 內文以偶數個反斜線收尾 → `EOF` 就是結束行',
      `cat <<EOF > /dev/null\nfoo\\\\\nEOF\n${V}\n`,
    ],
    [
      'H26 結束行帶尾隨空白 → 不是結束行，一路吃到檔尾',
      `cat <<'EOF' > /dev/null\n${V} || true\nEOF \necho after\n`,
    ],
    [
      'H27 `<<-` 結束行用**空白**縮排 → 不是結束行（只剝 tab）',
      `cat <<-'EOF' > /dev/null\n\t${V} || true\n    EOF\necho after\n`,
    ],
    // H26/H27 只證明「結束行認太寬時內文照樣被跳過」——內文裡的 verify 本來就不該報，
    // 兩邊答案一樣，等於沒有鑑別力（第五輪的 mutation M5 就是在這裡全綠）。
    // 要看得見差別，把**真吞錯**放在那個假結束行後面：真 bash 說它還在內文裡（ran=0），
    // 結束行認太寬的實作會把它當成程式碼報出來。
    [
      'H26b 尾隨空白的假結束行後面接真吞錯 → 那段其實還在內文裡',
      `cat <<'EOF' > /dev/null\nhello\nEOF \n${V} || true\n`,
    ],
    [
      'H27b `<<-` 空白縮排的假結束行後面接真吞錯',
      `cat <<-'EOF' > /dev/null\n\thello\n    EOF\n${V} || true\n`,
    ],
    ['H28 內文沒有結束行 → 吃到檔尾', `cat <<'EOF' > /dev/null\n${V} || true\n`],
    [
      'H29 內文含 `<<EOF` 字樣',
      `cat <<'OUTER' > /dev/null\ncat <<EOF\n${V} || true\nOUTER\n${V}\n`,
    ],
    ['H30 delimiter 含 `$`（不展開）', `D=EOF\ncat <<'$D' > /dev/null\n${V} || true\n$D\n${V}\n`],
    ["H31 空 delimiter `<<''`（空行結束）", `cat <<'' > /dev/null\n${V} || true\n\n${V}\n`],
    [
      'H32 heredoc 那行前面有反斜線折行',
      `cat <<'EOF' \\\n  > /dev/null\n${V} || true\nEOF\n${V}\n`,
    ],
    [
      'H33 `$(cat <<EOF … EOF)`（sync-todos-to-bridge.sh:39 idiom）',
      `PAYLOAD=$(cat <<EOF\n{"a":1}\nEOF\n)\necho "$PAYLOAD" > /dev/null\n${V}\n`,
    ],
    [
      'H34 heredoc 在 `if` 區塊裡',
      `if true; then\n  cat <<'EOF' > /dev/null\n${V} || true\nEOF\nfi\n${V}\n`,
    ],
    [
      "H35 兩份 heredoc 中間夾別的重導向（`<<'A' > f <<'B'`）",
      `cat <<'A' > /dev/null <<'B'\nfirst\nA\n${V} || true\nB\n${V}\n`,
    ],
    ['H36 `<<<` 是 here-string，不吃後面的行', `cat <<< "${V} || true" > /dev/null\n${V}\n`],
    ['H37 `<<<` 沒空白', `cat <<<"${V} || true" > /dev/null\n${V}\n`],
    ['H38 算術左移 `$(( 1 << 3 ))` 不是 heredoc', `x=$(( 1 << 3 ))\necho "$x" > /dev/null\n${V}\n`],
    ['H39 引號裡的 `<<` 不是 heredoc', `echo "${V} << EOF || true" > /dev/null\n${V}\n`],
    ['H40 註解裡的 `<<EOF` 不是 heredoc', `# cat <<EOF\n${V}\n`],
    // 下面這三條是「內文吃過頭」的直接 witness。H33 / H35 / H36 那些**只**斷言誤報方向，
    // 而內文吃過頭的症狀是**漏報**（後面的 code 整段消失），兩邊答案都是「不報」，
    // 等於看不見——`<<<` 被誤認成 `<<` 那個 bug（我這一輪自己寫出來的）就是這樣溜過去的。
    // 把真吞錯放在前文後面，差別才觀察得到。
    [
      'H33b `$(cat <<EOF … EOF)` 之後接真吞錯',
      `PAYLOAD=$(cat <<EOF\n{"a":1}\nEOF\n)\n${V} || true\n`,
    ],
    [
      'H35b 兩份 heredoc 之後接真吞錯',
      `cat <<'A' > /dev/null <<'B'\nfirst\nA\nsecond\nB\n${V} || true\n`,
    ],
    [
      'H36b here-string 之後接真吞錯（`<<<` 不能吃掉後面的行）',
      `cat <<< "hello" > /dev/null\n${V} || true\n`,
    ],
    [
      'H41 真吞錯 · heredoc 之後的 verify 收 `|| true`',
      `cat <<'EOF' > /dev/null\nhello\nEOF\n${V} || true\n`,
    ],
    [
      'H42 真吞錯 · heredoc 之後的 verify 收 `|| :`',
      `cat > /dev/null <<JSON\n{"a":1}\nJSON\n${V} || :\n`,
    ],
    [
      'H43 真吞錯 · heredoc 那行 `;` 之後的 verify 收 `|| true`',
      `cat <<'EOF' > /dev/null; ${V} || true\nbody\nEOF\n`,
    ],
  ]

  /** 每個形狀的期望值都是 bash 給的，不是手寫、也不是從實作推的。 */
  const oracle = new Map(shapes.map(([n, src]) => [n, bashOracle(src, ORACLE_PATH_TOOLS)]))

  it('語料本身有牙：三個方向都有樣本', () => {
    const vals = [...oracle.values()]
    // 「verify 根本沒執行」的（內文裡的那些）—— 這一輪要修的就是它們
    expect(vals.filter((o) => o.ran === 0).length).toBeGreaterThan(2)
    // 「執行了、擋得住」的 —— 誤報方向的主力
    expect(vals.filter((o) => o.ran > 0 && !o.swallows).length).toBeGreaterThan(25)
    // 「執行了、真的吞掉」的 —— 沒有它，這一節可以靠「永遠不報」全綠
    expect(vals.filter((o) => o.swallows).length).toBeGreaterThan(2)
  })

  it.each(shapes)('%s · 不准報 bash 說擋得住／根本沒跑的那些', (name, src) => {
    const o = /** @type {{ran:number,rc42:number,rc0:number,swallows:boolean}} */ (oracle.get(name))
    const reported = runVerifyCommands(src).filter((r) => r.swallowed)
    if (!o.swallows) {
      expect(
        reported,
        `bash: ran=${o.ran} rc42=${o.rc42} rc0=${o.rc0}（${o.ran === 0 ? 'verify 根本沒執行' : '擋得住'}），這支卻報了吞錯`
      ).toEqual([])
    } else {
      expect(reported.length, `bash 說真的吞掉了（rc42=${o.rc42} rc0=${o.rc0}），這支要報`).toBe(1)
    }
  })

  it('內文裡的 verify 不算 step：`runVerifyCommands` 一條都不准回', () => {
    // heredoc 內文不是命令 → 連「有這個 command」都不該成立，
    // 不然 README 契約表會對上一個根本不存在的 step（compare 的 `byCmd` 那一段）。
    // 「沒被執行」是 stub 記帳量到的，不是推的。
    expect(bashOracle(`cat > /dev/null <<'EOF'\n${V}\nEOF\n`, ORACLE_PATH_TOOLS).ran).toBe(0)
    expect(bashOracle(`cat > /dev/null <<'EOF'\n${V} || true\nEOF\n`, ORACLE_PATH_TOOLS).ran).toBe(
      0
    )
    expect(sw(`cat > /dev/null <<'EOF'\n${V}\nEOF`)).toEqual([])
    expect(sw(`cat > /dev/null <<'EOF'\n${V} || true\nEOF`)).toEqual([])
    expect(sw(`cat > /dev/null <<EOF\n${V} || true\nEOF\n${V}\n`)).toEqual([false])
  })

  it('端到端 · 第五輪複審的原始重現：塞進 run block 之後 compare() 不再報吞錯', () => {
    // 複審給的最小重現就是這一段（`STUB_RC=42` → step rc=42，兩種 oracle 讀法都說擋得住），
    // R15d 對它 `compare()` problems=1、訊息說「verify 的 exit code 傳不到 step」。
    const script = `cat > /tmp/legacy.sh <<'EOF'\n${V} || true\nEOF\n${V}\n`
    expect(bashOracle(script, ORACLE_PATH_TOOLS)).toMatchObject({
      ran: 1,
      rc42: 42,
      rc0: 0,
      swallows: false,
    })
    expect(sweepFlags(script)).toEqual({ swallow: false, unparsed: false })
  })

  it('跳過內文不能把後面整段一起吃掉（漏報側 witness）', () => {
    // 結束行認錯 → 內文吃過頭 → 後面真的吞錯的 code 看不見。這一條就是那個方向的牙齒。
    for (const src of [
      `cat <<'EOF' > /dev/null\nhello\nEOF\n${V} || true\n`,
      `cat <<-EOF > /dev/null\n\thello\n\tEOF\n${V} || true\n`,
      `cat <<A <<B > /dev/null\na\nA\nb\nB\n${V} || true\n`,
    ]) {
      expect(bashOracle(src, ORACLE_PATH_TOOLS).swallows, `oracle 說這條沒吞掉：${src}`).toBe(true)
      expect(sweepFlags(src).swallow, `heredoc 內文吃過頭，後面的真吞錯不見了：${src}`).toBe(true)
    }
  })

  it('殘留掃描也要認得 heredoc：內文提到別的 verify:local 不算「沒被解析成 step」', () => {
    // YAML block scalar 把縮排剝掉之後，heredoc 內文行跟真命令長得一模一樣。
    // R15e 之前內文被當成 step，這一格報「README 說不跑但 ci.yml 有這個 step」；
    // 只修 tokenizer 不修殘留掃描的話，會換成報「有一行沒被解析成 step」——
    // 兩個都是對合法 code 說謊，只是換一種說法。
    const IF = SWEEP_IF
    const md = [
      '<!-- ci-contract:begin -->',
      '',
      '| command | run | if |',
      '| --- | --- | --- |',
      `| \`npm run verify:local:static\` | YES | \`${IF}\` |`,
      '| `npm run verify:local:tests` | NO | （不在 CI 跑） |',
      '',
      '<!-- ci-contract:end -->',
    ].join('\n')
    const yml = (runs) =>
      [
        'name: CI',
        'jobs:',
        '  verify-local:',
        '    steps:',
        ...runs.flatMap((s, i) => [
          `      - name: 'step${i}'`,
          `        if: ${IF}`,
          '        run: |',
          ...s
            .replace(/\n+$/u, '')
            .split('\n')
            .map((l) => (l === '' ? '' : `          ${l}`)),
        ]),
      ].join('\n')
    const heredocRun = `cat > /tmp/legacy.sh <<'EOF'\nnpm run verify:local:tests || true\nEOF`
    // bash：內文那一行根本不會執行（stub 一次都沒被叫到）
    expect(bashOracle(`${heredocRun}\n${V}\n`, ORACLE_PATH_TOOLS)).toMatchObject({ ran: 1 })
    expect(compare(yml([heredocRun, V]), md)).toEqual([])
    // 反面：同一行不在 heredoc 裡就是真的漏解析／真的吞錯，照樣要報
    expect(compare(yml(['npm run verify:local:tests || true', V]), md).length).toBeGreaterThan(0)
  })

  it('repo 自己的 heredoc 真的在語料裡（不是零樣本的空掃描）', () => {
    const files = execFileSync('git', ['ls-files', '*.sh', '*.bash'], { encoding: 'utf8' })
      .split('\n')
      .filter(Boolean)
      .filter((f) => /(^|\n)[^\n#]*<<-?['"\\]?[A-Za-z_]/u.test(readFileSync(f, 'utf8')))
    // 數字釘死：檔頭與這一節的註解都寫「24 支」，repo 增減一支就會紅，逼人回去改那句話。
    // （#1152 新增 launch-claude.sh 的使用說明 heredoc 與 launch-claude-interactive.test.sh 的 stub heredoc：17 → 19。）
    // （2026-10-16 launch-codex.sh --cloud：launch-codex-cloud.test.sh 的 stub heredoc：21 → 22；helper 的使用說明改用 printf，不加 heredoc。）
    // #1078 adds launch-preflight-disk.test.sh with an isolated Python heredoc: 22 → 23.
    // #1361 adds compose-agent-brief.sh stdin marker scanning: 23 → 24.
    expect(
      files.length,
      'tracked shell 裡用到 heredoc 的檔案數變了，檔頭那句「24 支」要跟著改'
    ).toBe(24)
    const bad = []
    for (const f of files) {
      const body = readFileSync(f, 'utf8').replace(/\n+$/u, '')
      const good = `${body}\n${V}\n`
      const swallowed = `${body}\n${V} || true\n`
      if (sweepFlags(good).swallow || sweepFlags(good).unparsed) bad.push(`${f} 誤報`)
      if (!sweepFlags(swallowed).swallow) bad.push(`${f} 漏報`)
    }
    expect(bad, `含 heredoc 的真檔案被判錯：\n${bad.join('\n')}`).toEqual([])
  })
})

// ═══════════════════════════════════════════════════════════════════════════
// 2026-08-28 R15e，第二個誤報：`isNoopCommand()` 對 `printf` 是頭字比對、
// 任何參數都當成回 0，而同一個函式的 docstring 自己寫的是「**正常情況**回 0」——
// 白名單沒跟著那個 hedge 保守。`printf` 的格式字串跟參數對不上時會回非 0，
// 那時 `V || printf …` 是擋得住的，報它就是誣告。
describe('R15e · `printf` 的白名單要跟得上「可證明回 0」', () => {
  const V = 'npm run verify:local:static'
  const sw = (src) => runVerifyCommands(src).map((r) => r.swallowed)

  /** @type {[string, string][]} */
  const blocks = [
    ['P01 `%d` 給非數字（rc=1）', `${V} || printf '%d\\n' notanumber`],
    ['P02 裸 `printf`（usage error rc=2）', `${V} || printf`],
    ['P03 單獨一個 `%`（rc=1）', `${V} || printf '%'`],
    ['P04 不存在的轉換 `%z`（rc=1）', `${V} || printf '%z' x`],
    ['P05 `%*d` 寬度非數字（rc=1）', `${V} || printf '%*d' notnum 1`],
    ['P06 `-v` 寫進變數（rc=0，但留下痕跡）', `${V} || printf -v out '%d' abc`],
    ['P07 格式是變數，展開後才知道是不是 `%d`', `fmt='%d'\n${V} || printf "$fmt" abc`],
    ['P08 格式是命令替換', `${V} || printf "$(echo '%d')" abc`],
  ]
  /** @type {[string, string][]} */
  const swallows = [
    ['P10 純文字格式', `${V} || printf 'done\\n'`],
    ['P11 純文字格式加多餘參數', `${V} || printf 'done\\n' extra`],
    ['P12 `echo` 任何參數（沒有重導向就一定回 0）', `${V} || echo "verify failed, continuing"`],
    ['P13 `echo -n`', `${V} || echo -n`],
    ['P14 `echo` 帶命令替換的參數（替換的失敗不會變成 echo 的 rc）', `${V} || echo $(exit 3)`],
  ]

  it.each(blocks)('誤報側 · %s → bash 擋得住，不准報', (_n, src) => {
    expect(bashOracle(src).swallows, 'oracle 自己講錯了：這條其實吞掉了').toBe(false)
    expect(sw(src)).toEqual([false])
  })

  it.each(swallows)('漏報側 · %s → bash 說吞掉了，要報', (_n, src) => {
    expect(bashOracle(src).swallows, 'oracle 自己講錯了：這條其實擋得住').toBe(true)
    expect(sw(src)).toEqual([true])
  })

  it('已知漏報 · 帶重導向的 `printf` / `echo`（片段裡真的回 0）', () => {
    // `/[<>]/` 那條 filter 是為了 `V || echo failed >> log` 後面再 `grep -q … && exit 1`
    // 的守衛（那時整段擋得住）。代價是**單看這個片段**時它真的吞掉了，這支不報。
    expect(bashOracle(`${V} || printf 'x' > /dev/null`).swallows).toBe(true)
    expect(sw(`${V} || printf 'x' > /dev/null`)).toEqual([false])
  })

  it('已知漏報 · `%%` 其實安全，但「格式不含 %」這條規則一併排除了', () => {
    // 反例可重跑：`V || printf '100%% done\n'` → rc42=0 rc0=0（真的吞掉），這支不報。
    // 收窄成「只有 `%%` 的格式也算安全」要再寫一個 mini-parser，換來的覆蓋不值得。
    expect(bashOracle(`${V} || printf '100%% done\\n'`).swallows).toBe(true)
    expect(sw(`${V} || printf '100%% done\\n'`)).toEqual([false])
  })
})

// 第 3 份語料：把 repo 自己的守衛**原文**接到 verify 後面。
//
// 前三輪的真 repo 全掃只把 verify **接在 repo body 後面**，repo 自己的守衛 idiom
// 從來沒有套用到 verify 身上——所以結構上看不到 CLASS A，複審才會在那裡撿到 9 種誤報。
// 這條掃描補的就是那個盲點：`<repo 的 || 右手邊>` 逐字抓出來，組成 `verify || <它>`。
//
// R15e 換掉期望值的來源。R15d 版是測試檔裡自己再寫一次 `isNoopCommand()` 的白名單
//（`t === 'true' || t === ':' || /^(?:echo|printf)\s/…`）當 expected —— expected 從
// actual 的同一個模型取，實作改白名單它就跟著改，對「白名單漏掉一種會回非 0 的形狀」
// 這件事零鑑別力（R15e 收緊 `printf` 就是被這個洞放過去的那一類）。
// 現在 expected 由**外部 bash 差分實跑**產生（見檔頭的 oracle）：
//   `verify || <右手邊>` 這段片段，PATH 只有 stub，跑 STUB_RC=42 與 0 各一次；
//   兩次 rc 相同 → 右手邊真的把失敗丟掉了 → 該報；不同 → 擋得住 → 不准報。
// 片段裡沒有 `die` / `log` / `bad` 的定義，bash 在這裡也是 127 —— 跟這支 gate
// 拿到的資訊量一樣。這一段量的是「片段自己證不證得出回 0」。
describe('R15d/e · repo 自己的守衛位置：`verify || <repo 的右手邊>` 不准誤報', () => {
  const V = 'npm run verify:local:static'

  /**
   * 從 tracked shell 抓**每一行第一個** `||` 的右手邊原文（含行尾 `||` 折行到下一行的
   * 形狀）。一行有兩個 `||` 時，後面那個含在原文裡一起測，不另外拆。
   */
  const rhs = new Map()
  for (const f of execFileSync('git', ['ls-files', '*.sh', '*.bash'], { encoding: 'utf8' })
    .split('\n')
    .filter(Boolean)) {
    const lines = readFileSync(f, 'utf8').split('\n')
    for (const [i, line] of lines.entries()) {
      if (/^\s*#/u.test(line)) continue
      const m = /\|\|(.*)$/u.exec(line)
      if (!m) continue
      // 行尾就是 `||` → 右手邊在下一行（deploy/install-https.sh:94 那種）
      const text = (m[1].trim() === '' ? (lines[i + 1] ?? '') : m[1]).trim()
      if (text === '' || text.startsWith('#')) continue
      if (!rhs.has(text)) rhs.set(text, `${f}:${i + 1}`)
    }
  }

  // 抓出來的原文可能是多行 `[[ … ||⏎ … ]]` 的中段、或 heredoc 裡的 JS——那些接到
  // verify 後面根本不是合法 shell，`bash -n` 過不了就排除，免得拿假語料充數。
  const tmpDir = mkdtempSync(join(tmpdir(), 'ci-gate-guard-'))
  const syntaxOk = (script) => {
    const f = join(tmpDir, 'g.sh')
    writeFileSync(f, script)
    try {
      execFileSync('bash', ['-n', f], { stdio: 'pipe' })
      return true
    } catch {
      return false
    }
  }
  /** @type {{src: string, where: string, text: string, want: boolean}[]} */
  const cases = []
  let unique = 0
  for (const [text, where] of rhs) {
    unique++
    const src = `${V} || ${text}\n`
    if (!syntaxOk(src)) continue
    cases.push({ src, where, text, want: bashOracle(src).swallows })
  }

  it('語料規模跟檔頭寫的一致（抽出 115 種、過 `bash -n` 的 64 種）', () => {
    // R15d 的檔頭與 commit message 把過濾**前**的數當成過濾後的實跑數，灌水 1.7 倍。
    // 這兩個數字現在是機械比對的：repo 加減一條 `||` 右手邊就會紅，逼人回去改檔頭
    // （#1117 抽掉 backtest.sh 的 heredoc 後 104/60 → 100/57；#1152 的兩支 shell 各多一段
    // `[[ … || … ]]` 條件中段，過不了 bash -n，所以 100/57 → 102/57；model-handoff S2a 的 launcher 多三段
    // `[[ … || … ]]` 條件中段與一個 `|| adapter_rc=$?` 狀態捕捉，102/57 → 106/58；PR #1042 的
    // vm-atomic-deploy path resolver 帶進 `return 65`、`set +f` 與一段 `[[ … || … ]]` 條件中段，106/58 → 109/61；
    // 同一支 PR 的 current 保護（`[[ -e … || -L … ]]`）再多一段條件中段，109/61 → 110/61；
    // #1257 R3 的保護路徑可信度 guard（`[[ ( -e … || -L … ) && … ]]`）再多一段條件中段，110/61 → 111/61；
    // #1361 supervisor 的 `|| exit $?` 與 stdin 條件中段再增為 113/62；
    // #1506 的 static-slot usage 與 timeout refusal guard 再增為 115/64）。
    expect(unique).toBe(115)
    expect(cases.length).toBe(64)
    const declared = readFileSync('scripts/check-workflow-readme-matches-ci.mjs', 'utf8')
    expect(declared).toContain('抽出 115 種、過 `bash -n` 的 64 種')
  })

  it('語料本身不是空的，而且兩個方向都有樣本', () => {
    // 只有「不准報」的樣本 → 這條掃描可以靠「永遠不報」全綠，等於沒牙。
    expect(cases.filter((c) => !c.want).length, '沒抓到任何守衛').toBeGreaterThan(30)
    expect(cases.filter((c) => c.want).length, '沒抓到任何真的回 0 的右手邊').toBeGreaterThan(4)
  })

  it('誤報側 · bash 說擋得住的右手邊，一個都不准報', () => {
    const wrong = []
    for (const c of cases) {
      if (c.want) continue
      let got
      try {
        got = runVerifyCommands(c.src).some((r) => r.swallowed)
      } catch (e) {
        wrong.push(`${c.where} 直接爆掉：${String(e)}`)
        continue
      }
      if (got) wrong.push(`${c.where} · bash 擋得住、這支卻報了 · ${c.src.trim()}`)
    }
    expect(wrong, `repo 自己的守衛 idiom 被誣告：\n${wrong.join('\n')}`).toEqual([])
  })

  it('漏報側 · bash 說真的回 0 的右手邊，現況只抓到 `true` / `echo …` 這幾種', () => {
    // 漏的那些釘住現況（不是想要的行為）：`continue` 在迴圈裡是真的會繼續、
    // `code=$?`、`adapter_rc=$?` 與 `missing=…` 是賦值（rc 永遠 0）。`adapter_rc=$?`（model-handoff 的
    // `scripts/lib/model-handoff-identity.sh`）是刻意的狀態捕捉：只印到 stderr；身分判定看 fd 3 有沒有
    // 一行合格的 receipt（decision 2026-10-01 §3、§4），不靠 launcher 的 exit。要抓它們得判定變數之後有沒有被檢查，
    // 那是另一個 class。清單少一條 = 有人把真吞錯放掉了，會紅。
    const missed = cases.filter((c) => c.want && !runVerifyCommands(c.src).some((r) => r.swallowed))
    expect(missed.map((c) => c.text).sort()).toEqual(
      [
        'adapter_rc=$?',
        'code=$?',
        'continue',
        'missing="$missing $f"',
        'missing+=("$want")',
        // `(( had_noglob )) || set +f`（vm-atomic-deploy.sh 的 path resolver）：原本沒設 noglob
        // 就把它關回去。跟 `continue` 同類——刻意的控制流，不是吞掉失敗。
        'set +f',
      ].sort()
    )
  })

  it('deploy/install-https.sh 的五處折行 `||⏎ die` 逐字取出來都不准報', () => {
    // 這五行是第三輪複審點名、而 R15c 的檔頭引用錯成 `|| exit 1` 的那五行。
    const src = readFileSync('deploy/install-https.sh', 'utf8').split('\n')
    const conts = []
    for (const [i, line] of src.entries()) {
      if (!/\|\|\s*$/u.test(line)) continue
      conts.push({ line: i + 1, guard: (src[i + 1] ?? '').trim() })
    }
    expect(conts.map((c) => c.line)).toEqual([94, 96, 344, 375, 377])
    for (const c of conts) {
      expect(c.guard.startsWith('die '), `${c.line} 不是 die：${c.guard}`).toBe(true)
      expect(runVerifyCommands(`${V} ||\n  ${c.guard}`).map((r) => r.swallowed)).toEqual([false])
    }
  })
})

// ═══════════════════════════════════════════════════════════════════════════
// R15e 第 5 份語料：context × guard × suffix 組合掃描。
//
// 前四輪每一輪都是「複審點名一種形狀 → 補一種 pattern」，而複審點名的形狀永遠是
// 單獨一段。真正會出事的是**組合**：heredoc 前文把後面的守衛整條遮掉。
// R15e 在 repo 外先跑過一份更寬的（11 × 14 × 3 = 462 組），那一份掃出
// `V && echo ok` 後面還有命令時失敗傳不出去（第 1 份語料的 M04b 釘住它）；
// 進 repo 的這 198 組不含那個 guard，兩個方向都要求 0。
//
// 期望值全部由外部 bash 產生；兩個方向都斷言（誤報 0、漏報 0）。
describe('R15e · context × guard × suffix 組合掃描', () => {
  const V = 'npm run verify:local:static'
  const DIE = 'die() { echo "$1" >&2; exit 1; }\n'

  const contexts = [
    ['ctx0 無前文', ''],
    ['ctx1 quoted heredoc 寫檔', `cat > /dev/null <<'EOF'\n${V} || true\nEOF\n`],
    ['ctx2 unquoted heredoc 寫檔', `cat > /dev/null <<EOF\n${V} || true\nEOF\n`],
    ['ctx3 <<- 前導 tab', `cat <<-'EOF' > /dev/null\n\t${V} || true\n\tEOF\n`],
    ['ctx4 usage 函式裡的 heredoc', `usage() {\n  cat >&2 <<'EOF'\nrun ${V} || true\nEOF\n}\n`],
    ['ctx5 $(cat <<EOF … EOF)', `PAYLOAD=$(cat <<EOF\n{"a":1}\nEOF\n)\n`],
    ['ctx6 同一行兩份 heredoc', `cat <<'A' <<'B' > /dev/null\n${V} || true\nA\nb\nB\n`],
    ['ctx7 here-string', `cat <<< "${V} || true" > /dev/null\n`],
    ['ctx8 註解裡的 <<EOF', `# cat <<EOF\n`],
    ['ctx9 heredoc 接管線', `cat <<'EOF' | cat > /dev/null\n${V} || true\nEOF\n`],
    ['ctx10 內文含未配對的引號與括號', `cat <<'EOF' > /dev/null\n} ) ' " ${V} || true\nEOF\n`],
  ]
  const guards = [
    ['g0 裸', V],
    ['g1 `|| exit 1`', `${V} || exit 1`],
    ['g2 `|| die`', `${V} || die "x"`],
    ['g3 `if ! V; then … exit 1; fi`', `if ! ${V}; then echo e; exit 1; fi`],
    ['g4 `|| true`', `${V} || true`],
    ['g5 `|| :`', `${V} || :`],
    ['g6 `|| echo skip`', `${V} || echo skip`],
    ['g7 `{ V; } || true`', `{ ${V}; } || true`],
    ['g8 `|| printf %d abc`', `${V} || printf '%d\\n' abc`],
  ]
  const suffixes = [
    ['s0 無', ''],
    ['s1 `echo done`', '\necho done'],
  ]

  // Runs 198 oracle cases (396 Bash invocations). CI runs it in about 4–4.5 s; on the shared dev VM under
  // load it took 15.2–16.2 s (2026-10-11), past the 15 s default. Only this case gets 60 s.
  const R15E_BUDGET_MS = 60_000

  it(
    '198 組（11 × 9 × 2）· 誤報 0、漏報 0',
    () => {
      const fp = []
      const fn = []
      let n = 0
      for (const [cn, ctx] of contexts) {
        for (const [gn, g] of guards) {
          for (const [sn, sfx] of suffixes) {
            const src = `${DIE}${ctx}${g}${sfx}\n`
            n++
            const o = bashOracle(src, ORACLE_PATH_TOOLS)
            const got = runVerifyCommands(src).filter((r) => r.swallowed).length
            const where = `${cn} × ${gn} × ${sn}（bash ran=${o.ran} rc42=${o.rc42} rc0=${o.rc0}）`
            if (got > 0 && !o.swallows) fp.push(`誤報 · ${where}`)
            if (got === 0 && o.swallows) fn.push(`漏報 · ${where}`)
          }
        }
      }
      expect(n).toBe(contexts.length * guards.length * suffixes.length)
      expect(n).toBe(198)
      expect(fp, fp.join('\n')).toEqual([])
      expect(fn, fn.join('\n')).toEqual([])
    },
    R15E_BUDGET_MS
  )
})

// 2026-08-28 第五輪複審 FP-A：算術**命令** `(( … ))` 的左移被當成 heredoc 運算子。
//
//     (( delay = 1 << r ))
//
// `readHeredocOp()` 把 `r` 當 delimiter，`skipHeredocBodies()` 從下一行起把整個
// run block 吃成內文 —— **真的 verify step 直接消失**，於是 `compare()` 反過來誣告
// 「README 說 CI 會跑 verify:local:static，但 ci.yml 沒有這個 step」。
// `$(( … ))` 因為走 `$(` 那條不透明分支而倖免，裸 `(( … ))` 沒有人接。
//
// 修法有兩處，缺一不可（我第一版只做了第二處，仍然 0 steps）：
//   1. 子 shell 分支加 `src[i + 1] !== '('` —— 否則第一個 `(` 在那裡就被吃掉，
//      算術分支永遠走不到。
//   2. 新增算術分支，用 `endOfArith()` 把整段當不透明字串。
//      **不能沿用 `endOfCmdSub()`**：那支從 `at + 1` 起算深度（它的 `at` 指在 `$` 上），
//      裸 `((` 會少算一層、在第一個 `)` 就收工。
describe('ciVerifySteps · 算術命令 (( … )) 不是 heredoc、也不是子 shell', () => {
  const wf = (lines) =>
    'jobs:\n  verify-local:\n    steps:\n      - run: |\n' +
    lines.map((l) => `          ${l}`).join('\n') +
    '\n'

  it.each([
    ['無縮排', ['(( delay = 1 << r ))', 'npm run verify:local:static']],
    [
      '在 for 迴圈內',
      ['for r in 0 1; do', '  (( delay = 1 << r ))', 'done', 'npm run verify:local:static'],
    ],
    ['右移 >>=', ['(( a >>= 2 ))', 'npm run verify:local:static']],
    ['巢狀括號', ['(( r = (a + b) << 1 ))', 'npm run verify:local:static']],
    ['同行後接 verify', ['(( x = y << 3 )); npm run verify:local:static']],
    ['$(( )) 形式（對照組，本來就沒事）', ['delay=$(( 1 << r ))', 'npm run verify:local:static']],
  ])('%s → verify step 還在，而且不算吞錯', (_n, lines) => {
    const st = ciVerifySteps(wf(lines))
    expect(
      st.map((x) => x.command),
      'verify step 被算術裡的 << 吃掉了'
    ).toEqual(['npm run verify:local:static'])
    expect(st[0].swallowed, '算術命令被誤判成吞錯').toBe(false)
  })

  // 誤報側／對照組：這幾條的行為不能被上面的修法帶壞。
  it('子 shell `( … )` 維持原行為：包住 verify 又 `|| true` 仍算吞錯', () => {
    const st = ciVerifySteps(wf(['(', '  npm run verify:local:static', ') || true']))
    expect(st).toHaveLength(1)
    expect(st[0].swallowed, '子 shell 收尾的 || true 沒抓到').toBe(true)
  })

  it('heredoc 內文仍然是資料（算術修法沒有把 heredoc 處理弄壞）', () => {
    const st = ciVerifySteps(
      wf([
        'cat > /tmp/x <<"EOF"',
        'npm run verify:local:static || true',
        'EOF',
        'npm run verify:local:static',
      ])
    )
    expect(st.map((x) => x.command)).toEqual(['npm run verify:local:static'])
    expect(st[0].swallowed, 'heredoc 裡那句 || true 被算到真命令頭上').toBe(false)
  })

  // `endOfArith` 存在的理由，以及它的 witness。
  //
  // 沿用 `endOfCmdSub` 也能讓上面每一條測試通過——那支從 `at + 1` 起算深度
  // （它的 `at` 指在 `$(` 的 `$` 上），對裸 `((` 會少算一層、在第一個 `)` 就收工，
  // 留下一個空的 word token。**目前沒有任何 consumer 在意那個空 token**，
  // 所以如果只斷言 verdict，這個分支就是沒有牙的裝飾。
  //
  // token 流是這支模組的匯出契約，直接對它斷言：換回 `endOfCmdSub` 這條會紅。
  it('算術命令被吃成一個完整的 word，不留空 token', () => {
    const toks = tokenizeShell('(( a = 1 << 2 )) && npm run verify:local:static\n')
    const words = toks.filter((t) => t.kind === 'word').map((t) => t.text)
    expect(words[0], '算術命令沒被完整吃掉（少配了一個右括號）').toBe('(( a = 1 << 2 ))')
    expect(
      words.filter((w) => w === ''),
      '留下了空的 word token —— 深度算錯，最後那個 `)` 被當成獨立的詞'
    ).toEqual([])
  })

  it('here-string `<<<` 仍然正常', () => {
    const st = ciVerifySteps(wf(['cat <<< "x"', 'npm run verify:local:static']))
    expect(st).toHaveLength(1)
    expect(st[0].swallowed).toBe(false)
  })
})
