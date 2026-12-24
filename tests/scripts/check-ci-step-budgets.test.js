// @ts-check
import { spawnSync } from 'node:child_process'
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import YAML from 'yaml'
import {
  checkStepBudgets,
  commandPositions,
  shellSkeleton,
  orFallbacks,
  SHELL_EXCEPTIONS,
} from '../../scripts/check-ci-step-budgets.mjs'
import { shellRisks } from '../../scripts/check-workflow-readme-matches-ci.mjs'
import {
  parseCondition,
  readManifest,
  resolveBudgetLane,
  stepShape,
} from '../../scripts/lib/ci-verify-local-steps.mjs'

const RAW_CI = readFileSync('.github/workflows/ci.yml', 'utf8')
const CI = YAML.stringify(resolveBudgetLane(YAML.parse(RAW_CI), false))
const MANIFEST = readManifest()

const ownerJob = (/** @type {string} */ id, manifest = MANIFEST) => {
  const step = manifest.steps.find((s) => s.id === id)
  return step?.jobs?.[0] ?? 'verify-static'
}

/** 解析真的 ci.yml、改一處、再序列化——gate 讀的是解析後的值，排版不影響 */
function mutate(
  /** @type {(workflow: any, job: any) => void} */ edit,
  jobName = 'verify-static'
) {
  const workflow = YAML.parse(CI)
  edit(workflow, workflow.jobs[jobName])
  return YAML.stringify(workflow)
}
const stepById = (/** @type {any} */ job, /** @type {string} */ id) =>
  job.steps.find((s) => s.id === id)
const problemsOf = (/** @type {string} */ yamlText, manifest = MANIFEST) =>
  checkStepBudgets(yamlText, manifest).problems

describe('check-ci-step-budgets：真的 ci.yml', () => {
  it('三段 13/9/16 步（共 23 個唯一聲明步）、總和 132/126/161、上限 135/129/164，沒有問題', () => {
    const { problems, jobs, summary } = checkStepBudgets(CI, MANIFEST)
    expect(problems).toEqual([])
    expect(summary.steps).toBe(23)
    expect(jobs).toEqual({
      'verify-static': { steps: 13, sum: 132, cap: 135 },
      'verify-tests': { steps: 9, sum: 126, cap: 129 },
      'verify-browser': { steps: 16, sum: 161, cap: 164 },
    })
  })
})

describe('#1126 Chromium prerequisite contract', () => {
  it.each(['order', 'condition'])('rejects reverted install %s', (mutation) => {
    const text = mutate((_workflow, job) => {
      const install = stepById(job, 'playwright-install')
      if (mutation === 'condition')
        install.if =
          "(needs.detect-paths.outputs.app-changed == 'true' || needs.detect-paths.outputs.a11y-e2e == 'true')"
      else {
        job.steps.splice(job.steps.indexOf(install), 1)
        job.steps.splice(job.steps.findIndex((step) => step.id === 'tests') + 1, 0, install)
      }
    }, 'verify-tests')
    expect(problemsOf(text).length).toBeGreaterThan(0)
  })
})

describe('check-ci-step-budgets：job 上限由步驟預算推導', () => {
  it.each([
    ['只調高 job 上限', 136],
    ['調低 job 上限', 134],
    ['上限寫成字串', '135'],
    ['上限改成 expression', '${{ 135 }}'],
  ])('%s → 紅', (_label, cap) => {
    const text = mutate((_w, job) => {
      job['timeout-minutes'] = cap
    })
    expect(problemsOf(text).join('\n')).toContain(
      typeof cap === 'string' && cap.includes('${{')
        ? 'unsupported hosted budget expression'
        : '必須等於步驟預算總和 132 ＋ reserve 3 ＝ 135'
    )
  })

  it('調高某一步預算卻沒調 job 上限 → 紅，期望值跟著變', () => {
    const text = mutate((_w, job) => {
      job.env.BUDGET_STATIC_MIN = '97'
    })
    expect(problemsOf(text).join('\n')).toContain('步驟預算總和 133 ＋ reserve 3 ＝ 136')
  })

  it('某一步預算與 job 上限一起調低且仍相等 → 綠', () => {
    const text = mutate((_w, job) => {
      job.env.BUDGET_STATIC_MIN = '95'
      job['timeout-minutes'] = 134
    })
    expect(problemsOf(text)).toEqual([])
  })
})

describe('check-ci-step-budgets：每一步的預算', () => {
  it.each([['0'], ['1.5'], ['abc'], ['361'], [17], ['']])(
    'BUDGET_STATIC_MIN = %j → 紅',
    (value) => {
      const text = mutate((_w, job) => {
        job.env.BUDGET_STATIC_MIN = value
      })
      expect(problemsOf(text).join('\n')).toContain('BUDGET_STATIC_MIN 必須是 1–360 的整數字串')
    }
  )

  it('某一步沒有 timeout-minutes → 紅', () => {
    const text = mutate((_w, job) => {
      delete stepById(job, 'tests')['timeout-minutes']
    }, 'verify-tests')
    expect(problemsOf(text).join('\n')).toContain(
      'verify:local:tests (vitest)」 的 timeout-minutes 必須是'
    )
  })

  it('timeout 寫成數字 → 紅', () => {
    const text = mutate((_w, job) => {
      stepById(job, 'static')['timeout-minutes'] = 17
    })
    expect(problemsOf(text).join('\n')).toContain('fromJSON(env.BUDGET_STATIC_MIN)')
  })

  it('timeout 引用別一步的預算 → 紅', () => {
    const text = mutate((_w, job) => {
      stepById(job, 'static')['timeout-minutes'] = '${{ fromJSON(env.BUDGET_TESTS_MIN) }}'
    })
    expect(problemsOf(text).join('\n')).toContain('實際是 "${{ fromJSON(env.BUDGET_TESTS_MIN) }}"')
  })

  it('沒有步驟用到的預算 → 紅', () => {
    const text = mutate((_w, job) => {
      job.env.BUDGET_ORPHAN_MIN = '5'
    })
    expect(problemsOf(text).join('\n')).toContain('BUDGET_ORPHAN_MIN 沒有步驟使用')
  })

  it('步驟 env 重新定義預算 → 紅', () => {
    const text = mutate((_w, job) => {
      stepById(job, 'tests').env = { BUDGET_TESTS_MIN: '300' }
    }, 'verify-tests')
    expect(problemsOf(text).join('\n')).toContain('在步驟 env 重新定義 BUDGET_TESTS_MIN')
  })

  it('workflow 層 env 定義預算 → 紅', () => {
    const text = mutate((workflow) => {
      workflow.env = { BUDGET_TESTS_MIN: '300' }
    })
    expect(problemsOf(text).join('\n')).toContain('workflow 層的 env 不准定義 BUDGET_TESTS_MIN')
  })
})

describe('check-ci-step-budgets：continue-on-error 會把 timeout 變綠', () => {
  it.each([[true], [false], ['${{ true }}']])('步驟 continue-on-error: %j → 紅', (value) => {
    const text = mutate((_w, job) => {
      stepById(job, 'build')['continue-on-error'] = value
    }, 'verify-browser')
    expect(problemsOf(text).join('\n')).toContain('有 continue-on-error')
  })

  it('job 層 continue-on-error → 紅', () => {
    const text = mutate((_w, job) => {
      job['continue-on-error'] = true
    })
    expect(problemsOf(text).join('\n')).toContain('job 層 continue-on-error')
  })
})

describe('check-ci-step-budgets：步驟內容與宣告一致', () => {
  it('run 尾巴加 || true → 紅（內容變了）', () => {
    const text = mutate((_w, job) => {
      stepById(job, 'tests').run = 'npm run verify:local:tests || true'
    }, 'verify-tests')
    expect(problemsOf(text).join('\n')).toContain('（tests）的內容與宣告不同')
  })

  it('if 改成恆假 → 紅（與宣告不同，且形狀認不得）', () => {
    const text = mutate((_w, job) => {
      stepById(job, 'tests').if = '${{ false }}'
    }, 'verify-tests')
    const all = problemsOf(text).join('\n')
    expect(all).toContain('（tests）的 if 是 "${{ false }}"')
    expect(all).toContain('認不得的 if 形狀')
  })

  it('兩步換順序 → 紅', () => {
    const text = mutate((_w, job) => {
      const i = job.steps.findIndex((/** @type {any} */ s) => s.id === 'static')
      ;[job.steps[i], job.steps[i + 1]] = [job.steps[i + 1], job.steps[i]]
    }, 'verify-static')
    expect(problemsOf(text).join('\n')).toContain('是 "backlog-tracker"，宣告是 "static"')
  })

  it('多一步沒宣告 → 紅', () => {
    const text = mutate((_w, job) => {
      job.steps.splice(1, 0, {
        id: 'extra',
        name: 'extra',
        run: 'true',
        'timeout-minutes': '${{ fromJSON(env.BUDGET_EXTRA_MIN) }}',
      })
      job.env.BUDGET_EXTRA_MIN = '2'
      job['timeout-minutes'] = 137
    })
    expect(problemsOf(text).join('\n')).toContain(
      'verify-static 有 14 步，config/ci-verify-local-steps.json 宣告 13 步'
    )
  })

  // Codex R8 F8：同名步驟讓按名稱綁定的預算綁錯
  it('兩步同名（宣告一起改）→ 紅', () => {
    const { text, manifest } = coChange('tscheck-new', (step) => {
      step.name = 'verify:local:static (lint + typecheck + checks)'
    })
    manifest.steps.find((s) => s.id === 'tscheck-new').name =
      'verify:local:static (lint + typecheck + checks)-declared-copy'
    expect(problemsOf(text, manifest).join('\n')).toContain(
      '步驟名稱「verify:local:static (lint + typecheck + checks)」出現不只一次'
    )
  })

  it('步驟沒有 id → 紅', () => {
    const text = mutate((_w, job) => {
      delete stepById(job, 'checkout').id
    })
    expect(problemsOf(text).join('\n')).toContain('「Checkout」 沒有 id')
  })
})

/** 同一支 PR 連宣告一起改：改步驟、再把宣告的 sha 換成改過的值（Codex R6 F2／F3 的做法） */
/** R18 F17：在 a11y 的整條 evidence guard 命令前加 `!`，反轉成功／失敗。 */
function negateA11yGuard(/** @type {string} */ run) {
  const guard = `E2E_REPORT="$report" node --input-type=commonjs -e '`
  const at = run.indexOf(guard)
  if (at < 0 || run.indexOf(guard, at + 1) >= 0) {
    throw new Error('a11y run 的 evidence guard 不是恰好一處')
  }
  return `${run.slice(0, at)}! ${run.slice(at)}`
}

function coChange(/** @type {string} */ id, /** @type {(step: any) => void} */ edit) {
  const workflow = YAML.parse(CI)
  const manifest = structuredClone(MANIFEST)
  const declared = manifest.steps.find((s) => s.id === id)
  if (!declared) throw new Error(`no ${id}`)
  const jobName = ownerJob(id, manifest)
  const targetJobs = declared.jobs ?? [jobName]
  let shape = ''
  for (const jn of targetJobs) {
    const step = workflow.jobs[jn].steps.find((/** @type {any} */ s) => s.id === id)
    const before = stepShape(step)
    edit(step)
    if (stepShape(step) === before) throw new Error(`coChange(${id})：edit 沒有改到步驟`)
    shape = stepShape(step)
  }
  declared.sha256 = shape
  return { text: YAML.stringify(workflow), manifest }
}

describe('check-ci-step-budgets：shell 政策寫在 gate，連宣告一起改也解除不了（Codex R6 F2／F3）', () => {
  it('HPI 的守門結尾加 || true、宣告的 sha 一起改 → 紅', () => {
    const { text, manifest } = coChange('hpi-e2e', (step) => {
      step.run = step.run.replace(/'\s*$/u, "' || true\n")
    })
    const all = problemsOf(text, manifest).join('\n')
    expect(all).not.toContain('內容與宣告不同')
    expect(all).toContain('「HPI consumers e2e (hook to three surfaces)」 有 1 處')
    expect(all).toContain('處 `||`（允許 0）——必跑步驟的失敗不准接 fallback')
  })

  // Codex R8 F6：診斷訊息有副作用、不是 no-op，照樣把 evidence guard 的失敗變成 0
  it('a11y 守門結尾加 || echo "…" >&2、宣告的 sha 一起改 → 紅', () => {
    const { text, manifest } = coChange('a11y-e2e', (step) => {
      step.run = step.run.replace(/'\s*$/u, `' || echo "a11y evidence failed" >&2\n`)
    })
    const all = problemsOf(text, manifest).join('\n')
    expect(all).not.toContain('內容與宣告不同')
    expect(all).toContain('「a11y e2e (browser accessibility tree)」 有 1 處 `||`（允許 0）')
  })

  // Codex R10 F9：cleanup 失敗才 exit，cleanup 成功時失敗被吞掉；後面再接完成訊息（不靠尾單引號定位）
  it('a11y 守門接 || { echo …; rm -f 報告 || exit 1; }、再印完成訊息、宣告一起改 → 紅', () => {
    const { text, manifest } = coChange('a11y-e2e', (step) => {
      const at = step.run.lastIndexOf("'")
      if (at < 0) throw new Error('a11y run 找不到 evidence guard 的結尾引號')
      step.run =
        step.run.slice(0, at + 1) +
        ` || { echo "a11y evidence failed" >&2; rm -f .tmp/a11y-e2e.json || exit 1; }\nprintf 'a11y step finished\\n'\n`
    })
    expect(problemsOf(text, manifest).join('\n')).toContain(
      '「a11y e2e (browser accessibility tree)」 有 2 處 `||`（允許 0）'
    )
  })

  // Codex R12 F10：重試成功就在末尾 exit 1 之前以 0 離開——群組必須是直線才算證得出
  it('a11y 守門接「重試成功就 exit 0、否則 exit 1」、再印完成訊息、宣告一起改 → 紅', () => {
    const { text, manifest } = coChange('a11y-e2e', (step) => {
      const at = step.run.lastIndexOf("'")
      if (at < 0) throw new Error('a11y run 找不到 evidence guard 的結尾引號')
      step.run =
        step.run.slice(0, at + 1) +
        ' || { echo "a11y evidence failed; retrying" >&2; if npx playwright test tests/e2e/a11yLiveBrowser.spec.mjs --project=chromium --reporter=json > .tmp/a11y-e2e.json; then exit 0; fi; exit 1; }' +
        "\nprintf 'a11y step finished\\n'\n"
    })
    expect(problemsOf(text, manifest).join('\n')).toContain(
      '「a11y e2e (browser accessibility tree)」 有 1 處 `||`（允許 0）'
    )
  })

  // Codex R14 F11：command／行內變數前綴保留 exec——群組前綴改白名單
  it.each([
    [
      'command exec npx playwright test tests/e2e/a11yLiveBrowser.spec.mjs --project=chromium --reporter=json > .tmp/a11y-e2e.json',
    ],
    [
      'PORTFOLIO_BASE_URL=http://127.0.0.1:3002 exec npx playwright test tests/e2e/a11yLiveBrowser.spec.mjs --project=chromium --reporter=json > .tmp/a11y-e2e.json',
    ],
  ])('a11y 守門接「%s; exit 1」群組、再印完成訊息、宣告一起改 → 紅', (retry) => {
    const { text, manifest } = coChange('a11y-e2e', (step) => {
      const at = step.run.lastIndexOf("'")
      step.run =
        step.run.slice(0, at + 1) +
        ` || { echo "a11y evidence failed; retrying" >&2; ${retry}; exit 1; }` +
        "\nprintf 'a11y step finished\\n'\n"
    })
    expect(problemsOf(text, manifest).join('\n')).toContain(
      '「a11y e2e (browser accessibility tree)」 有 1 處 `||`（允許 0）'
    )
  })

  // Codex R14 F12：雙引號 log 裡的縮寫讓兩個獨立 regex 把中間真正的函式剝掉
  it('縮寫夾著真函式定義、守門呼叫它再 exit 1、宣告一起改 → 紅（函式定義被看到）', () => {
    const { text, manifest } = coChange('a11y-e2e', (step) => {
      const at = step.run.lastIndexOf("'")
      step.run =
        `echo "it's a retry"\nfinish_retry() { npx playwright test tests/e2e/a11yLiveBrowser.spec.mjs --project=chromium --reporter=json > .tmp/a11y-e2e.json; exit 0; }\necho "that's ready"\n` +
        step.run.slice(0, at + 1) +
        ` || { echo "a11y evidence failed" >&2; finish_retry; exit 1; }` +
        "\nprintf 'a11y step finished\\n'\n"
    })
    const all = problemsOf(text, manifest).join('\n')
    expect(all).toContain('定義 shell 函式')
    expect(all).toContain('必跑步驟的失敗不准接 fallback')
  })

  /** a11y 守門：在 run 開頭加 prefix、守門結尾接 tail、再印完成訊息，宣告同改 */
  const a11yWith = (/** @type {string} */ prefix, /** @type {string} */ tail) =>
    coChange('a11y-e2e', (step) => {
      const at = step.run.lastIndexOf("'")
      step.run = prefix + step.run.slice(0, at + 1) + tail + "\nprintf 'a11y step finished\\n'\n"
    })
  const LEGIT = ' || { echo "a11y evidence failed" >&2; rm -f .tmp/a11y-e2e.json; exit 1; }'

  // Codex R16 F13：跳脫的空白讓 # 留在詞裡，後面的 rm() 是真函式
  it('`echo report\\ #1; rm() { exit 0; }` 加合法 cleanup 守門、宣告同改 → 紅（看得到函式）', () => {
    const { text, manifest } = a11yWith('echo report\\ #1; rm() { exit 0; }\n', LEGIT)
    expect(problemsOf(text, manifest).join('\n')).toContain('定義 shell 函式')
  })

  it('`true;# f() { :; }` 是註解、宣告同改 → 綠（不誤報函式）', () => {
    const { text, manifest } = a11yWith('true;# f() { :; }\n', '')
    expect(problemsOf(text, manifest)).toEqual([])
  })

  // Codex R16 F14（exit 256 的結束碼是 0）之後換模型：不再判斷哪種 exit「證得出」，每個 || 都算
  it.each([['exit 256'], ['exit 255'], ['exit 1']])(
    '守門接 { echo …; %s; }、宣告同改 → 紅（每個 || 都算）',
    (exit) => {
      const { text, manifest } = a11yWith('', ` || { echo "a11y evidence failed" >&2; ${exit}; }`)
      expect(problemsOf(text, manifest).join('\n')).toContain('有 1 處 `||`（允許 0）')
    }
  )

  // Codex R16 F15：群組外的 trap／source／eval 能改最終結束碼或帶進看不到的定義
  it.each([["trap 'exit 0' EXIT"], ['source ./helpers.sh'], ['. ./helpers.sh'], ['eval "$SETUP"']])(
    'run 開頭加 %s、守門照合法寫、宣告同改 → 紅',
    (line) => {
      const { text, manifest } = a11yWith(`${line}\n`, LEGIT)
      expect(problemsOf(text, manifest).join('\n')).toMatch(/執行 (trap|source|\.|eval)——/u)
    }
  )

  // Codex R18 F16：禁令要在命令位置判斷——重導向黏在後面、續行拆字、引號包名稱都要認得
  it.each([
    ['>/dev/null 黏在後面', "trap>/dev/null 'exit 0' EXIT"],
    ['續行拆字', "tr\\\nap 'exit 0' EXIT"],
    ['引號包名稱', "'trap' 'exit 0' EXIT"],
    ['前面有賦值', "X=1 trap 'exit 0' EXIT"],
    ['前面有獨立重導向', '2>/dev/null eval "$SETUP"'],
  ])('run 開頭用 %s 的 trap／eval、宣告同改 → 紅', (_label, line) => {
    const { text, manifest } = a11yWith(`${line}\n`, '')
    expect(problemsOf(text, manifest).join('\n')).toMatch(/執行 (trap|eval)——/u)
  })

  it('`printf trap` 的 trap 是參數、宣告同改 → 綠（不誤報）', () => {
    const { text, manifest } = a11yWith("printf 'checking trap\\n'; printf trap\n", '')
    expect(problemsOf(text, manifest)).toEqual([])
  })

  // Codex R18 F17（原案例）：evidence guard 前加 `!`，零測試的失敗被反轉成 0，整步沒有 ||
  it('a11y 的 evidence guard（node -e）前面加 `!`、宣告同改 → 紅', () => {
    const { text, manifest } = coChange('a11y-e2e', (step) => {
      step.run = negateA11yGuard(step.run)
    })
    expect(problemsOf(text, manifest).join('\n')).toContain('處命令位置的 `!`')
  })

  // 同一政策的另一個位置：Playwright 命令本身（不是 R18 原案例的替身）
  it('a11y 的 Playwright 命令前面加 `!`（沒有 ||）、宣告同改 → 紅', () => {
    const { text, manifest } = coChange('a11y-e2e', (step) => {
      const at = step.run.indexOf('npx playwright test ')
      if (at < 0) throw new Error('a11y run 找不到 Playwright 命令')
      step.run = `${step.run.slice(0, at)}! ${step.run.slice(at)}`
    })
    expect(problemsOf(text, manifest).join('\n')).toContain('處命令位置的 `!`')
  })

  it('必跑步驟用 heredoc、宣告一起改 → 紅（判斷不了）', () => {
    const { text, manifest } = coChange('build', (step) => {
      step.run = `cat <<'EOF' > .tmp/x\nhello\nEOF\n${step.run}`
    })
    expect(problemsOf(text, manifest).join('\n')).toContain('引號沒收尾或用了 heredoc')
  })

  it('a11y 守門接直線 cleanup 群組（echo；rm；exit 1）、宣告一起改 → 紅（不再有「證得出」的 fallback）', () => {
    const { text, manifest } = coChange('a11y-e2e', (step) => {
      const at = step.run.lastIndexOf("'")
      step.run =
        step.run.slice(0, at + 1) +
        ' || { echo "a11y evidence failed" >&2; rm -f .tmp/a11y-e2e.json; exit 1; }' +
        "\nprintf 'a11y step finished\\n'\n"
    })
    expect(problemsOf(text, manifest).join('\n')).toContain('有 1 處 `||`（允許 0）')
  })

  it.each([
    ['foo() { exit 0; }\nfoo'],
    ['function cleanup { exit 0; }\ncleanup'],
    ['cleanup () {\n  exit 0\n}\ncleanup'],
  ])('必跑步驟定義 shell 函式 %j、宣告一起改 → 紅', (fn) => {
    const { text, manifest } = coChange('build', (step) => {
      step.run = `${fn}\n${step.run}`
    })
    expect(problemsOf(text, manifest).join('\n')).toContain('定義 shell 函式')
  })

  it('引號裡的 JS 函式（node -e）不算 shell 函式：真 ci.yml 的 a11y／HPI 守門是綠的', () => {
    expect(problemsOf(CI)).toEqual([])
  })

  it('守門結尾改成 || { echo "…" >&2; exit 1; }、宣告一起改 → 紅（每個 || 都算，例外要進 SHELL_EXCEPTIONS）', () => {
    const { text, manifest } = coChange('a11y-e2e', (step) => {
      step.run = step.run.replace(/'\s*$/u, `' || { echo "a11y evidence failed" >&2; exit 1; }\n`)
    })
    expect(problemsOf(text, manifest).join('\n')).toContain('有 1 處 `||`（允許 0）')
  })

  it('合法步驟裡寫 BUDGET 到 GITHUB_ENV、宣告的 sha 一起改 → 紅', () => {
    const { text, manifest } = coChange('dev-server-start', (step) => {
      step.run = `${step.run}echo "BUDGET_BUILD_MIN=360" >> "$GITHUB_ENV"\n`
    })
    expect(problemsOf(text, manifest).join('\n')).toContain('寫 GITHUB_ENV')
  })

  it.each([
    ['static', 'npm run verify:local:static &'],
    ['tests', 'set +e\nnpm run verify:local:tests'],
    ['build', 'npm run verify:local:build || :'],
  ])('%s 改成 %j、宣告一起改 → 紅', (id, run) => {
    const { text, manifest } = coChange(id, (step) => {
      step.run = run
    })
    expect(problemsOf(text, manifest).length).toBeGreaterThan(0)
  })

  // #35：dev server 改由 scripts/ci-dev-server.mjs 起停，兩筆例外歸零，表是空的
  it('例外表是空的，真 ci.yml 仍是綠的', () => {
    expect(Object.keys(SHELL_EXCEPTIONS)).toEqual([])
    expect(problemsOf(CI)).toEqual([])
  })

  it('dev-server-start 塞回背景化 `&`、宣告一起改 → 紅（允許 0）', () => {
    const { text, manifest } = coChange('dev-server-start', (step) => {
      step.run = `sleep 999 &\n${step.run}`
    })
    expect(problemsOf(text, manifest).join('\n')).toContain('處 `&` 背景化（允許 0）')
  })

  it('dev-server-stop 塞回舊的 `kill … || true`、宣告一起改 → 紅（允許 0）', () => {
    const { text, manifest } = coChange('dev-server-stop', (step) => {
      step.run = `kill "$(cat .tmp/vite-ci.pid)" || true\n${step.run}`
    })
    expect(problemsOf(text, manifest).join('\n')).toContain('處 `||`（允許 0）')
  })
})

// Codex R18 F17／R20：gate 擋 `!` 要有執行期的理由。拿真 ci.yml 的 a11y run，用假 npx 吐兩份手寫報告，
// 在 GitHub 預設的 shell（bash --noprofile --norc -eo pipefail）跑：原 guard 零測試紅、一個 expected 綠；
// guard 前加 `!` 後兩者反過來——也就是「零測試」這個該擋的失敗被變成通過。
describe('a11y evidence guard 的雙輸入見證（R18 F17）', () => {
  const ZERO = JSON.stringify({ suites: [] })
  const ONE = JSON.stringify({ suites: [{ specs: [{ tests: [{ status: 'expected' }] }] }] })
  const realRun = () => stepById(YAML.parse(CI).jobs['verify-browser'], 'a11y-e2e').run
  let dir = ''
  afterEach(() => {
    if (dir) rmSync(dir, { recursive: true, force: true })
    dir = ''
  })

  const runStep = (/** @type {string} */ run, /** @type {string} */ report) => {
    dir = mkdtempSync(path.join(os.tmpdir(), 'a11y-guard-'))
    mkdirSync(path.join(dir, 'bin'))
    const reportFile = path.join(dir, 'report.json')
    writeFileSync(reportFile, report)
    const npx = path.join(dir, 'bin', 'npx')
    writeFileSync(npx, `#!/bin/sh\ncat '${reportFile}'\n`)
    chmodSync(npx, 0o755)
    const script = path.join(dir, 'step.sh')
    writeFileSync(script, run)
    const r = spawnSync('bash', ['--noprofile', '--norc', '-eo', 'pipefail', script], {
      cwd: dir,
      env: {
        ...process.env,
        RUNNER_TEMP: dir,
        PATH: `${path.join(dir, 'bin')}${path.delimiter}${process.env.PATH}`,
      },
      encoding: 'utf8',
    })
    // 真的跑到 guard：它一定會印這一行（零測試時也是先印再丟錯）
    expect(r.stdout).toMatch(/a11y e2e: \d+ passed, \d+ skipped, \d+ total/u)
    return r.status
  }

  it.each([
    ['原 guard、零測試 → 非 0', () => realRun(), ZERO, false],
    ['原 guard、一個 expected → 0', () => realRun(), ONE, true],
    ['`!` guard、零測試 → 0（失敗被吞）', () => negateA11yGuard(realRun()), ZERO, true],
    ['`!` guard、一個 expected → 非 0', () => negateA11yGuard(realRun()), ONE, false],
  ])('%s', (_label, run, report, zero) => {
    const status = runStep(run(), report)
    if (zero) expect(status).toBe(0)
    else expect(status).not.toBe(0)
  })
})

describe('commandPositions（R18 F16／F17：命令位置，不比對文字）', () => {
  it.each([
    ["trap>/dev/null 'exit 0' EXIT", ['trap'], 0],
    ["tr\\\nap 'exit 0' EXIT", ['trap'], 0],
    ["'trap' 'exit 0' EXIT", ['trap'], 0],
    ['printf trap', ['printf'], 0],
    ['! npx guard', ['npx'], 1],
    ['a; ! b', ['a', 'b'], 1],
    ["X=1 trap 'x' EXIT", ['trap'], 0],
    ['2>/dev/null eval "x"', ['eval'], 0],
    ['echo a | tee b', ['echo', 'tee'], 0],
    ['{ source x; }', ['source'], 0],
    ['. ./x', ['.'], 0],
    ['if [ ! -f x ]; then exit 1; fi', ['if', '[', 'then', 'exit', 'fi'], 0],
  ])('%j', (run, commands, negations) => {
    expect(commandPositions(run)).toEqual({ commands, negations })
  })

  it('真 ci.yml 的 final-guard 用 `[ ! -f … ]`：那個 ! 是 [ 的參數，不算 negation', () => {
    expect(problemsOf(CI)).toEqual([])
  })
})

describe('orFallbacks（每一個 || 都算；引號內不算）', () => {
  it.each([
    ['a || exit 1', 1],
    ['a || { echo x >&2; exit 1; }', 1],
    ['a || { echo x >&2; rm -f f; exit 1; }', 1],
    ['a || exit 255', 1],
    ['a || exit 256', 1],
    ['a || false', 1],
    ['a || true', 1],
    ['a || echo "m" >&2', 1],
    ['a || { echo x; if retry; then exit 0; fi; exit 1; }', 1],
    ['a || { echo x >&2; command exec npx p; exit 1; }', 1],
    ['a || { echo x >&2; rm -f r || exit 1; }', 2],
    ['a || exit 1\nb || true', 2],
    ["node -e 'a || true'", 0],
    ['echo "a || b"', 0],
    ['a && b', 0],
    ['a | b', 0],
    ['npm run x', 0],
  ])('%j → %i', (run, expected) => {
    expect(orFallbacks(run)).toBe(expected)
  })
})

describe('shellSkeleton（同一個引號狀態機，R14 F12）', () => {
  it.each([
    [
      'echo "it\'s a retry"\nf() { exit 0; }\necho "that\'s ready"',
      'echo ""\nf() { exit 0; }\necho ""',
    ],
    ["node -e 'function walk(s) { return 1 }'", "node -e ''"],
    ['echo "a \\"quoted\\" b" x', 'echo "" x'],
    ["echo ok # it's a comment\nnext", 'echo ok \nnext'],
    ['echo a#b', 'echo a#b'],
  ])('%j', (input, expected) => {
    expect(shellSkeleton(input)).toBe(expected)
  })
  // Codex R16 F13：詞邊界由狀態機自己追，不看原始文字前一字
  it.each([
    ['echo report\\ #1; rm() { exit 0; }', 'echo report  #1; rm() { exit 0; }'],
    ['true;# f() { :; }', 'true;'],
    ['a|#c\nb', 'a|\nb'],
    ['a\\\n#c', 'a#c'],
    ['tr\\\nap x', 'trap x'],
    ['echo "x"#y', 'echo ""#y'],
  ])('詞邊界：%j', (input, expected) => {
    expect(shellSkeleton(input)).toBe(expected)
  })
  it.each([['echo "unterminated'], ["echo 'unterminated"], ['cat <<EOF\nx\nEOF']])(
    '%j → null',
    (input) => {
      expect(shellSkeleton(input)).toBe(null)
    }
  )
})

describe('shellRisks', () => {
  it.each([
    ['npm run x || true', { swallow: 1, background: 0, errexitOff: 0 }],
    ['npm run x || :', { swallow: 1, background: 0, errexitOff: 0 }],
    ['npm run x || exit 1', { swallow: 0, background: 0, errexitOff: 0 }],
    ['npm run x > log 2>&1', { swallow: 0, background: 0, errexitOff: 0 }],
    ['npm run dev > log 2>&1 &', { swallow: 0, background: 1, errexitOff: 0 }],
    ["node -e 'a || true; b & c'", { swallow: 0, background: 0, errexitOff: 0 }],
    ['set +e', { swallow: 0, background: 0, errexitOff: 1 }],
    ['set +ex', { swallow: 0, background: 0, errexitOff: 1 }],
    ['set +o errexit', { swallow: 0, background: 0, errexitOff: 1 }],
    ['set -e', { swallow: 0, background: 0, errexitOff: 0 }],
  ])('%j', (run, expected) => {
    expect(shellRisks(run)).toEqual(expected)
  })
})

describe('parseCondition：只認得最後一步判得懂的形狀', () => {
  it.each([
    [null, { always: false, anyOf: null }],
    ['always()', { always: true, anyOf: null }],
    ["needs.detect-paths.outputs.dashboard == 'true'", { always: false, anyOf: ['dashboard'] }],
    [
      "(needs.detect-paths.outputs.app-changed == 'true' || needs.detect-paths.outputs.a11y-e2e == 'true')",
      { always: false, anyOf: ['app-changed', 'a11y-e2e'] },
    ],
    [
      "always() && (needs.detect-paths.outputs.app-changed == 'true' || needs.detect-paths.outputs.a11y-e2e == 'true')",
      { always: true, anyOf: ['app-changed', 'a11y-e2e'] },
    ],
  ])('%j', (condition, parsed) => {
    expect(parseCondition(condition)).toEqual(parsed)
  })

  it.each([
    ['${{ false }}'],
    ["needs.detect-paths.outputs.dashboard != 'true'"],
    [
      "needs.detect-paths.outputs.dashboard == 'true' && needs.detect-paths.outputs.app-changed == 'true'",
    ],
    ["needs.detect-paths.outputs.agent-bridge == 'true'"],
    [
      "needs.detect-paths.outputs.dashboard == 'true' || needs.detect-paths.outputs.dashboard == 'true'",
    ],
    ['success()'],
  ])('%j → 丟錯', (condition) => {
    expect(() => parseCondition(condition)).toThrow()
  })
})

describe('readManifest', () => {
  let dir = ''
  afterEach(() => {
    if (dir) rmSync(dir, { recursive: true, force: true })
    dir = ''
  })
  it.each([['id'], ['name']])('兩步 %s 重複 → 丟錯', (key) => {
    dir = mkdtempSync(path.join(os.tmpdir(), 'ci-steps-'))
    const file = path.join(dir, 'manifest.json')
    const bad = structuredClone(MANIFEST)
    bad.steps[1][key] = bad.steps[0][key]
    writeFileSync(file, JSON.stringify(bad))
    expect(() => readManifest(file)).toThrow(`步驟 ${key}「${bad.steps[0][key]}」重複`)
  })

  it.each([
    ['if 形狀認不得', { if: '${{ false }}' }],
    ['sha256 不是 64 位 hex', { sha256: 'abc' }],
  ])('%s → 丟錯', (_label, patch) => {
    dir = mkdtempSync(path.join(os.tmpdir(), 'ci-steps-'))
    const file = path.join(dir, 'manifest.json')
    const bad = structuredClone(MANIFEST)
    Object.assign(bad.steps[0], patch)
    writeFileSync(file, JSON.stringify(bad))
    expect(() => readManifest(file)).toThrow()
  })
})

it('OVERLAY browser gate shares the declared build budget and sealed runner step', () => {
  const workflow = YAML.parse(readFileSync('.github/workflows/ci.yml', 'utf8'))
  const step = workflow.jobs['verify-browser'].steps.find((candidate) => candidate.id === 'build')
  expect(step.run).toBe('npm run verify:local:build')
  expect(step.name).toContain('overlay')
})

describe('PD-35 matched budget lanes preserve the original guards', () => {
  it('checks both real lanes across all three segments', () => {
    const result = checkStepBudgets(RAW_CI, MANIFEST)
    expect(result.problems).toEqual([])
    expect(result.jobs).toEqual({
      'verify-static': { steps: 13, sum: 132, cap: 135 },
      'verify-tests': { steps: 9, sum: 126, cap: 129 },
      'verify-browser': { steps: 16, sum: 161, cap: 164 },
    })
    expect(result.hostedJobs).toEqual(result.jobs)
  })
  it.each([
    'hosted-cap',
    'default-cap',
    'hosted-step',
    'default-step',
    'condition',
    'too-long',
    'leading-zero',
  ])('rejects breaking only %s', (kind) => {
    const workflow = YAML.parse(RAW_CI),
      job = workflow.jobs['verify-static']
    if (kind === 'leading-zero')
      job['timeout-minutes'] = job['timeout-minutes'].replace('135', '0135')
    if (kind === 'hosted-cap')
      job['timeout-minutes'] = job['timeout-minutes'].replace('&& 135', '&& 134')
    if (kind === 'default-cap')
      job['timeout-minutes'] = job['timeout-minutes'].replace('|| 135', '|| 134')
    if (kind === 'hosted-step')
      job.env.BUDGET_STATIC_MIN = job.env.BUDGET_STATIC_MIN.replace("&& '96'", "&& '95'")
    if (kind === 'default-step')
      job.env.BUDGET_STATIC_MIN = job.env.BUDGET_STATIC_MIN.replace("|| '96'", "|| '95'")
    if (kind === 'condition')
      job.env.BUDGET_STATIC_MIN = job.env.BUDGET_STATIC_MIN.replace("== 'true'", "!= 'false'")
    if (kind === 'too-long') {
      job.env.BUDGET_STATIC_MIN = job.env.BUDGET_STATIC_MIN.replace("&& '96'", "&& '322'")
      job['timeout-minutes'] = job['timeout-minutes'].replace('&& 135', '&& 361')
    }
    const problems = checkStepBudgets(YAML.stringify(workflow), MANIFEST).problems
    expect(problems.length).toBeGreaterThan(0)
    if (kind === 'too-long')
      expect(problems.join('\n')).toContain('超過 GitHub 的 360 分鐘上限')
  })
})

describe('PD-72 three-segment split and verify-local gate guards', () => {
  it.each([
    [
      'all 4 success',
      {
        'detect-paths': { result: 'success' },
        'verify-static': { result: 'success' },
        'verify-tests': { result: 'success' },
        'verify-browser': { result: 'success' },
      },
      true,
    ],
    [
      'one failure',
      {
        'detect-paths': { result: 'success' },
        'verify-static': { result: 'failure' },
        'verify-tests': { result: 'success' },
        'verify-browser': { result: 'success' },
      },
      false,
    ],
    [
      'one skipped',
      {
        'detect-paths': { result: 'success' },
        'verify-static': { result: 'success' },
        'verify-tests': { result: 'skipped' },
        'verify-browser': { result: 'success' },
      },
      false,
    ],
    [
      'one cancelled',
      {
        'detect-paths': { result: 'success' },
        'verify-static': { result: 'success' },
        'verify-tests': { result: 'success' },
        'verify-browser': { result: 'cancelled' },
      },
      false,
    ],
    [
      'missing segment',
      {
        'detect-paths': { result: 'success' },
        'verify-static': { result: 'success' },
        'verify-tests': { result: 'success' },
      },
      false,
    ],
    ['empty needs', {}, false],
  ])('executes real verify-gate jq script: %s', (_label, needs, ok) => {
    const gateRun = YAML.parse(RAW_CI).jobs['verify-local'].steps[0].run
    const res = spawnSync('bash', ['-eo', 'pipefail', '-c', gateRun], {
      env: { ...process.env, NEEDS: JSON.stringify(needs) },
      encoding: 'utf8',
    })
    if (ok) expect(res.status, res.stderr).toBe(0)
    else expect(res.status).not.toBe(0)
  })

  it.each([
    [
      'verify-local needs missing a segment',
      (w) => {
        w.jobs['verify-local'].needs = ['detect-paths', 'verify-static', 'verify-tests']
      },
    ],
    [
      'verify-gate step adds if:',
      (w) => {
        w.jobs['verify-local'].steps[0].if = 'always()'
      },
    ],
    [
      'segment job adds path condition in if:',
      (w) => {
        w.jobs['verify-static'].if =
          "${{ !cancelled() && needs.detect-paths.outputs.dashboard == 'true' }}"
      },
    ],
    [
      'segment job declares name:',
      (w) => {
        w.jobs['verify-tests'].name = 'verify-tests'
      },
    ],
    [
      'non-shared step placed in two segments',
      (w) => {
        const dup = structuredClone(w.jobs['verify-static'].steps.find((s) => s.id === 'static'))
        w.jobs['verify-tests'].steps.splice(6, 0, dup)
        w.jobs['verify-tests'].env.BUDGET_STATIC_MIN = '96'
        w.jobs['verify-tests']['timeout-minutes'] = 225
      },
    ],
    [
      'tscheck-new removed from verify-tests',
      (w) => {
        w.jobs['verify-tests'].steps = w.jobs['verify-tests'].steps.filter(
          (s) => s.id !== 'tscheck-new'
        )
        delete w.jobs['verify-tests'].env.BUDGET_TSCHECK_NEW_MIN
        w.jobs['verify-tests']['timeout-minutes'] = 127
      },
    ],
    [
      'tscheck-new removed from verify-browser',
      (w) => {
        w.jobs['verify-browser'].steps = w.jobs['verify-browser'].steps.filter(
          (s) => s.id !== 'tscheck-new'
        )
        delete w.jobs['verify-browser'].env.BUDGET_TSCHECK_NEW_MIN
        w.jobs['verify-browser']['timeout-minutes'] = 162
      },
    ],
    [
      'verify-gate appends || true',
      (w) => {
        w.jobs['verify-local'].steps[0].run =
          w.jobs['verify-local'].steps[0].run.trimEnd() + ' || true\n'
      },
    ],
    [
      'verify-gate appends exit 0',
      (w) => {
        w.jobs['verify-local'].steps[0].run += 'exit 0\n'
      },
    ],
    [
      'verify-gate overrides shell:',
      (w) => {
        w.jobs['verify-local'].steps[0].shell = 'sh'
      },
    ],
  ])('rejects %s', (_label, edit) => {
    const workflow = YAML.parse(CI)
    edit(workflow)
    expect(problemsOf(YAML.stringify(workflow)).length).toBeGreaterThan(0)
  })

  it('rejects manifest missing a step or putting a non-shared step in two jobs', () => {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'ci-manifest-split-'))
    try {
      const badDup = structuredClone(MANIFEST)
      badDup.steps.find((s) => s.id === 'static').jobs = ['verify-static', 'verify-tests']
      const f1 = path.join(dir, 'dup.json')
      writeFileSync(f1, JSON.stringify(badDup))
      expect(() => readManifest(f1)).toThrow('不在共用白名單')

      const badTscheck = structuredClone(MANIFEST)
      badTscheck.steps.find((s) => s.id === 'tscheck-new').jobs = ['verify-static']
      const f2 = path.join(dir, 'tscheck.json')
      writeFileSync(f2, JSON.stringify(badTscheck))
      expect(() => readManifest(f2)).toThrow('tscheck-new')

      const missingStep = structuredClone(MANIFEST)
      missingStep.steps = missingStep.steps.filter((s) => s.id !== 'static')
      expect(problemsOf(CI, missingStep).length).toBeGreaterThan(0)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })
})
