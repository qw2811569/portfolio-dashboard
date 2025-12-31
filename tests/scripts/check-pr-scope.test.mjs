import { execFileSync, spawnSync } from 'node:child_process'
import {
  chmodSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { parse as parseYaml } from 'yaml'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import {
  evaluateAuthorizedScope,
  extractAuthorizedScopeSection,
  globToRegExp,
  listTouchedFiles,
  parseCliArgs,
  parseAuthorizedScope,
  resolvePrBody,
  runPrScopeGate,
} from '../../scripts/check-pr-scope.mjs'

const ROOT = process.cwd()
const GATE = resolve(ROOT, 'scripts/check-pr-scope.mjs')
// 2026-08-01：scope gate 從 26 分鐘的 `verify-local` 拆到獨立的
// `pr-scope.yml`（`ci.yml` 的 `edited` trigger 讓每次改 PR body 都重跑全套）。
// 這一整節 wiring tooth 跟著搬過來——它守的是 gate 的接線，不是它住在哪個檔。
const WORKFLOW = resolve(ROOT, '.github/workflows/pr-scope.yml')
const SCOPE_GATE_STEP_NAME = 'Check Authorized scope against every touched file'
const GATE_PATH = 'scripts/check-pr-scope.mjs'
const GATE_PATH_ASSIGNMENT = `gate_path=${GATE_PATH}`
const GATE_ENTRY_META =
  'entry_meta() { git ls-tree "$1" -- "$gate_path" | awk \'{print $1, $2}\'; }'
const BASE_META_READ = 'base_meta="$(entry_meta "$PR_SCOPE_BASE_REF")"'
const HEAD_META_READ = 'head_meta="$(entry_meta HEAD)"'
const REGULAR_BLOB_ALLOWLIST = "'100644 blob' | '100755 blob') return 0 ;;"
const BASE_REGULAR_BLOB_BRANCH = 'if is_regular_blob "$base_meta"; then'
const BASE_NON_REGULAR_BRANCH = 'elif [ -n "$base_meta" ]; then'
const HEAD_REGULAR_BLOB_BRANCH = 'elif is_regular_blob "$head_meta"; then'
const HEAD_NON_REGULAR_BRANCH = 'elif [ -n "$head_meta" ]; then'
const BASE_GATE_SHOW = 'git show "$PR_SCOPE_BASE_REF:$gate_path" > "$gate_source"'
const HEAD_GATE_SHOW = 'git show "HEAD:$gate_path" > "$gate_source"'
const MATERIALIZED_GATE_RUN = 'node "$gate_source" --base "$PR_SCOPE_BASE_REF"'
const REAL_LOG_LOCK = 'docs/design-handoff/2026-06-09設計交接檔/project/v2/LOG-PAGE-DESIGN-LOCK.md'

const FULL_SCOPE = `# PR Description

Implements a scope gate.

## Authorized scope

- \`src/feature.js\` — production fixture
- \`docs/design-handoff/*.md\` — reviewed design lock fixture
- \`scripts/check.js\` — gate fixture
- \`tests/check.test.js\` — test fixture

## Verification

- all green
`

function git(cwd, args) {
  return execFileSync('git', args, {
    cwd,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
  })
}

function write(root, relativePath, source) {
  const target = join(root, relativePath)
  mkdirSync(dirname(target), { recursive: true })
  writeFileSync(target, source)
}

function createBaseRepo(baseFiles, { prepareBaseWorktree } = {}) {
  const root = mkdtempSync(join(tmpdir(), 'check-pr-scope-'))
  git(root, ['init', '--quiet'])
  git(root, ['config', 'user.email', 'scope-gate@example.invalid'])
  git(root, ['config', 'user.name', 'Scope Gate Test'])
  // Isolate the fixture from machine-global commit hooks (for example,
  // BlamePrompt mutating .gitignore), otherwise the test diff is not ours.
  git(root, ['config', 'core.hooksPath', '/dev/null'])
  write(root, '.gitignore', 'pr-body.md\nevent.json\n')
  for (const [relativePath, source] of Object.entries(baseFiles)) {
    write(root, relativePath, source)
  }
  prepareBaseWorktree?.(root)
  git(root, ['add', '--all'])
  git(root, ['commit', '--quiet', '-m', 'base'])
  git(root, ['branch', '-M', 'main'])
  git(root, ['switch', '--quiet', '-c', 'feature'])
  return root
}

function commitAll(root, message = 'feature') {
  git(root, ['add', '--all'])
  git(root, ['commit', '--quiet', '-m', message])
}

function commitIndex(root, message = 'feature') {
  git(root, ['commit', '--quiet', '-m', message])
}

function stageGitlink(root, relativePath = GATE_PATH) {
  const targetCommit = git(root, ['rev-parse', 'HEAD']).trim()
  git(root, ['update-index', '--add', '--cacheinfo', `160000,${targetCommit},${relativePath}`])
}

function createFixtureRepo() {
  const root = createBaseRepo({
    'docs/design-handoff/lock.md': '# original lock\n',
    'scripts/check.js': 'export const gate = false\n',
    'src/feature.js': 'export const value = 1\n',
    'tests/check.test.js': 'export const covered = false\n',
  })
  write(root, 'src/feature.js', 'export const value = 2\n')
  write(root, 'docs/design-handoff/lock.md', '# amended lock\n')
  write(root, 'scripts/check.js', 'export const gate = true\n')
  write(root, 'tests/check.test.js', 'export const covered = true\n')
  commitAll(root)
  return root
}

function runGate(cwd, body, { includeWorktree = false, source = 'file' } = {}) {
  const bodyFile = join(cwd, 'pr-body.md')
  const eventFile = join(cwd, 'event.json')
  writeFileSync(bodyFile, body)
  writeFileSync(eventFile, JSON.stringify({ pull_request: { body } }))

  const args = [GATE, '--base', 'main']
  if (includeWorktree) args.push('--include-worktree')
  const env = { ...process.env }
  if (source === 'file') args.push('--body-file', bodyFile)
  else if (source === 'env') env.PR_BODY = body
  else if (source === 'event') env.GITHUB_EVENT_PATH = eventFile
  const result = spawnSync(process.execPath, args, {
    cwd,
    encoding: 'utf8',
    env,
  })
  return {
    output: `${result.stdout}${result.stderr}`,
    status: result.status,
  }
}

function scopeGateSteps(source) {
  const workflow = parseYaml(source)
  const steps = workflow?.jobs?.['pr-scope']?.steps
  if (!Array.isArray(steps)) return []
  return steps.filter((step) => step?.name === SCOPE_GATE_STEP_NAME)
}

function runWorkflowScopeGate(cwd, { baseRef = 'main', body = FULL_SCOPE } = {}) {
  const source = readFileSync(WORKFLOW, 'utf8')
  const [gateStep] = scopeGateSteps(source)
  const runnerTemp = mkdtempSync(join(tmpdir(), 'check-pr-scope-runner-'))
  try {
    const result = spawnSync('bash', ['-c', String(gateStep?.run ?? '')], {
      cwd,
      encoding: 'utf8',
      env: {
        ...process.env,
        PR_BODY: body,
        PR_SCOPE_BASE_REF: baseRef,
        RUNNER_TEMP: runnerTemp,
      },
    })
    return {
      output: `${result.stdout}${result.stderr}`,
      status: result.status,
    }
  } finally {
    rmSync(runnerTemp, { recursive: true, force: true })
  }
}

function containsSnippetsInOrder(source, snippets) {
  let cursor = 0
  for (const snippet of snippets) {
    const index = source.indexOf(snippet, cursor)
    if (index === -1) return false
    cursor = index + snippet.length
  }
  return true
}

/**
 * required job 的 job-level `if` 是不是在**縮小**它的執行範圍。
 *
 * 這條契約原本寫成「有 `if` 就算違反」，理由是 `verify-local` 是 ruleset 唯一
 * require 的 check，被 path filter 關掉就等於整條 gate 消失。
 *
 * 但「有條件」跟「被縮小」不是同一件事。`!cancelled()` / `always()` 的效果**相反**
 * ——它讓 job 在上游失敗時仍然起跑，而那正是 2026-08-01 要修的 fail-open：
 * `detect-paths` 失敗 → `verify-local` 被 implicit skip → **GitHub 把 skipped 的
 * required check 當成成功**（實例 run 27166980181）。
 *
 * 判準改成看條件的內容：`!cancelled()` / `always()` 放行，其他一律當成不認得而
 * 判違反——新寫法要通過就得先來改這裡，那是刻意的。
 * @param {unknown} condition
 * @returns {boolean}
 */
function narrowsRequiredJob(condition) {
  // ⚠️ 不能寫 `if (!condition) return false`。YAML 的裸值 `if: false` 被
  // `yaml` 解析成 **boolean false**，那條 early-return 會把它當成「沒有
  // job-level if」而放行——`pr-scope` 可以被設成永遠不跑，而這支 witness
  // 仍回報無違規（Codex #937 專輪實播）。
  //
  // 「沒有 if」與「if 是 falsy」是兩件事：前者是正常的（required job 本來
  // 就不該有 if），後者是把整個 job 關掉。
  if (condition === undefined || condition === null) return false
  if (condition === false) return true
  if (condition === true) return false
  const normalized = String(condition)
    .replace(/\$\{\{|\}\}/g, '')
    .replace(/\s+/g, '')
  return normalized !== '!cancelled()' && normalized !== 'always()'
}

function workflowWiringViolations(source) {
  const violations = []
  const workflow = parseYaml(source)
  const pullRequest = workflow?.on?.pull_request
  // 2026-08-01：gate 搬到 `pr-scope.yml` 的 `pr-scope` job（見檔頭 WORKFLOW 註解）
  const job = workflow?.jobs?.['pr-scope']
  const steps = Array.isArray(job?.steps) ? job.steps : []
  const checkout = steps.find((step) => step?.uses === 'actions/checkout@v4')
  const gateSteps = scopeGateSteps(source)
  const gateRun = String(gateSteps[0]?.run ?? '')

  if (!Array.isArray(pullRequest?.types) || !pullRequest.types.includes('edited')) {
    violations.push('pull_request must rerun on edited PR bodies')
  }
  if (!job) violations.push('required jobs.pr-scope must exist')
  // 名稱取 #937 這邊（gate 已搬到獨立的 `pr-scope` job），判準取 main 那邊
  // （`narrowsRequiredJob`）。兩邊不衝突：`!cancelled()` / `always()` 讓 job
  // **更會跑**，不是 path-gating，所以放行它們仍然守得住那個 fail-open
  // ——`detect-paths` 失敗 → job 被 implicit skip → GitHub 把 skipped 的
  // required check 當成成功（run 27166980181）。
  if (narrowsRequiredJob(job?.if)) {
    violations.push('required jobs.pr-scope must not be path-gated')
  }
  if (checkout?.with?.['fetch-depth'] !== 0) {
    violations.push('pr-scope checkout must use fetch-depth: 0')
  }
  if (
    checkout?.with?.ref !==
    "${{ github.event_name == 'pull_request' && github.event.pull_request.head.sha || github.sha }}"
  ) {
    violations.push('pr-scope must checkout the PR head SHA')
  }
  if (gateSteps.length !== 1) {
    violations.push(`scope gate invocation count must be 1, received ${gateSteps.length}`)
  }
  if (gateSteps[0]?.if !== "github.event_name == 'pull_request'") {
    violations.push('scope gate step must be pull_request-only')
  }
  if (gateSteps[0]?.env?.PR_SCOPE_BASE_REF !== '${{ github.event.pull_request.base.sha }}') {
    violations.push('scope gate must diff against the event base SHA')
  }
  if (!gateRun.includes('git rev-parse --verify "$PR_SCOPE_BASE_REF^{commit}"')) {
    violations.push('scope gate must verify the event base commit before bootstrap fallback')
  }
  if (
    !containsSnippetsInOrder(gateRun, [
      GATE_PATH_ASSIGNMENT,
      GATE_ENTRY_META,
      BASE_META_READ,
      HEAD_META_READ,
    ])
  ) {
    violations.push('scope gate must classify the canonical gate path in both base and HEAD')
  }
  if (!gateRun.includes(REGULAR_BLOB_ALLOWLIST)) {
    violations.push('scope gate must accept only 100644/100755 blob gate entries')
  }
  if (
    !containsSnippetsInOrder(gateRun, [
      BASE_REGULAR_BLOB_BRANCH,
      BASE_GATE_SHOW,
      BASE_NON_REGULAR_BRANCH,
    ])
  ) {
    violations.push('scope gate must materialize scripts/check-pr-scope.mjs from the base ref')
  }
  if (
    !containsSnippetsInOrder(gateRun, [
      HEAD_REGULAR_BLOB_BRANCH,
      HEAD_GATE_SHOW,
      HEAD_NON_REGULAR_BRANCH,
    ])
  ) {
    violations.push('scope gate bootstrap fallback must materialize the gate from HEAD commit')
  }
  if (!gateRun.includes(MATERIALIZED_GATE_RUN)) {
    violations.push('scope gate must execute the materialized trusted/bootstrap gate')
  }
  return violations
}

describe('narrowsRequiredJob 的判準矩陣', () => {
  // Codex #937 專輪唯一 blocker：`if (!condition) return false` 把 YAML 裸值
  // `if: false`（解析成 boolean false）當成「沒有 job-level if」而放行——
  // `pr-scope` 可以被設成永遠不跑，而 witness 仍回報無違規。
  //
  // 「沒有 if」與「if 是 falsy」是兩件事。這張矩陣把兩邊都釘住：
  // 少了「拒絕」那半 = 放行關掉 job；少了「允許」那半 = 誤報會殺掉 gate。
  it('拒絕：任何會讓 required job 少跑的條件', () => {
    for (const [label, condition] of [
      ['YAML 裸 false（job 永遠不跑）', false],
      ['字串 false', '${{ false }}'],
      ['path-gated', "${{ github.event_name == 'push' }}"],
      ['needs 結果 gating', '${{ needs.detect-paths.outputs.dashboard == true }}'],
    ]) {
      expect(narrowsRequiredJob(condition), label).toBe(true)
    }
  })

  it('允許：沒有 if，以及只會讓 job 更會跑的兩種', () => {
    // 誤報也會殺掉 gate——一個「看到什麼都判違規」的 witness
    // 跟一個「什麼都放行」的 witness 一樣沒有分辨力。
    for (const [label, condition] of [
      ['沒有 if（required job 本來就不該有）', undefined],
      ['null', null],
      ['YAML 裸 true', true],
      ['!cancelled()', '${{ !cancelled() }}'],
      ['always()', '${{ always() }}'],
      ['帶多餘空白的 !cancelled()', '${{   !cancelled()   }}'],
    ]) {
      expect(narrowsRequiredJob(condition), label).toBe(false)
    }
  })
})

describe('Authorized scope parser and matcher', () => {
  it('ignores a fake heading inside a code fence and parses the real section', () => {
    const body = `# Description

\`\`\`md
## Authorized scope
- \`src/fake.js\`
\`\`\`

${FULL_SCOPE}`
    const section = extractAuthorizedScopeSection(body)
    expect(section.lines.join('\n')).toContain('src/feature.js')
    expect(parseAuthorizedScope(body).map(({ pattern }) => pattern)).toEqual([
      'src/feature.js',
      'docs/design-handoff/*.md',
      'scripts/check.js',
      'tests/check.test.js',
    ])
  })

  it('covers exact paths and a focused glob across src/docs/scripts/tests', () => {
    const result = evaluateAuthorizedScope({
      body: FULL_SCOPE,
      touchedFiles: [
        'src/feature.js',
        'docs/design-handoff/lock.md',
        'scripts/check.js',
        'tests/check.test.js',
      ],
    })
    expect(result.uncoveredFiles).toEqual([])
    expect(result.unusedDeclarations).toEqual([])
  })

  it.each(['src/', 'src/**', 'api/**', '**/*'])(
    'rejects whole-tree self-exemption %s',
    (pattern) => {
      const body = `## Authorized scope\n- \`${pattern}\` — everything`
      expect(() => parseAuthorizedScope(body)).toThrow(/directory-wide|over-broad/u)
    }
  )

  it('rejects a typo/stale declaration that matches no touched file', () => {
    const result = evaluateAuthorizedScope({
      body: `## Authorized scope\n- \`src/typo.js\` — wrong path`,
      touchedFiles: ['src/feature.js'],
    })
    expect(result.unusedDeclarations.map(({ pattern }) => pattern)).toEqual(['src/typo.js'])
    expect(result.uncoveredFiles).toEqual(['src/feature.js'])
  })

  it('ignores scope bullets hidden inside a multi-line HTML comment', () => {
    const body = `## Authorized scope
<!--
- \`src/hidden.js\` — commented out
-->
- \`src/feature.js\` — visible declaration`
    expect(parseAuthorizedScope(body).map(({ pattern }) => pattern)).toEqual(['src/feature.js'])
  })

  it('rejects docs/*.md but accepts the deeper docs/design-handoff/*.md boundary', () => {
    expect(() => parseAuthorizedScope('## Authorized scope\n- `docs/*.md` — too broad')).toThrow(
      'uses over-broad glob "docs/*.md"'
    )

    const accepted = parseAuthorizedScope(
      '## Authorized scope\n- `docs/design-handoff/*.md` — focused docs surface'
    )
    expect(accepted.map(({ pattern }) => pattern)).toEqual(['docs/design-handoff/*.md'])
    expect(accepted[0].match.test('docs/design-handoff/LOCK.md')).toBe(true)
    expect(accepted[0].match.test('docs/design-handoff/nested/LOCK.md')).toBe(false)
  })
})

describe('Unicode-normalized exact and glob matching', () => {
  it.each(['NFC', 'NFD'])(
    'covers the real #863 CJK path when its exact declaration is written in %s',
    (form) => {
      const oppositeForm = form === 'NFC' ? 'NFD' : 'NFC'
      const result = evaluateAuthorizedScope({
        body: `## Authorized scope\n- \`${REAL_LOG_LOCK.normalize(form)}\` — real #863 path`,
        touchedFiles: [REAL_LOG_LOCK.normalize(oppositeForm)],
      })
      expect(result.touchedFiles).toEqual([REAL_LOG_LOCK.normalize(oppositeForm)])
      expect(result.uncoveredFiles).toEqual([])
      expect(result.unusedDeclarations).toEqual([])
    }
  )

  it('covers the real #863 CJK path through its focused parent glob', () => {
    const pattern = 'docs/design-handoff/2026-06-09設計交接檔/**'
    const result = evaluateAuthorizedScope({
      body: `## Authorized scope\n- \`${pattern}\` — real CJK handoff tree`,
      touchedFiles: [REAL_LOG_LOCK],
    })
    expect(result.declarations[0].matchedFiles).toEqual([REAL_LOG_LOCK])
    expect(result.uncoveredFiles).toEqual([])
    expect(result.unusedDeclarations).toEqual([])
  })

  it.each([
    ['NFD declaration against NFC git path', 'NFD', 'NFC'],
    ['NFC declaration against NFD worktree path', 'NFC', 'NFD'],
  ])('normalizes decomposable exact paths: %s', (_label, declaredForm, touchedForm) => {
    const accentedPath = REAL_LOG_LOCK.replace('LOG-PAGE', 'résumé')
    const declaredPath = accentedPath.normalize(declaredForm)
    const touchedPath = accentedPath.normalize(touchedForm)
    expect(declaredPath).not.toBe(touchedPath)

    const result = evaluateAuthorizedScope({
      body: `## Authorized scope\n- \`${declaredPath}\` — normalization tooth`,
      touchedFiles: [touchedPath],
    })
    expect(result.uncoveredFiles).toEqual([])
    expect(result.unusedDeclarations).toEqual([])
  })

  it('normalizes both a decomposable glob declaration and touched path', () => {
    const accentedPattern = REAL_LOG_LOCK.replace('LOG-PAGE-DESIGN-LOCK.md', 'résumé-*.md')
    const accentedPath = REAL_LOG_LOCK.replace('LOG-PAGE-DESIGN-LOCK.md', 'résumé-DESIGN-LOCK.md')
    const result = evaluateAuthorizedScope({
      body: `## Authorized scope\n- \`${accentedPattern.normalize('NFD')}\` — glob normalization tooth`,
      touchedFiles: [accentedPath.normalize('NFC')],
    })
    expect(result.declarations[0].matchedFiles).toEqual([accentedPath.normalize('NFC')])
    expect(result.uncoveredFiles).toEqual([])
    expect(result.unusedDeclarations).toEqual([])
  })
})

describe('globToRegExp semantics', () => {
  it('treats a **/ prefix as zero or more complete directory segments', () => {
    const match = globToRegExp('docs/**/LOCK.md')
    expect(match.test('docs/LOCK.md')).toBe(true)
    expect(match.test('docs/design-handoff/v2/LOCK.md')).toBe(true)
    expect(match.test('docs/design-handoff/v2/OTHER.md')).toBe(false)
  })

  it('treats ? as exactly one non-slash character', () => {
    const match = globToRegExp('src/file?.js')
    expect(match.test('src/file1.js')).toBe(true)
    expect(match.test('src/file.js')).toBe(false)
    expect(match.test('src/file10.js')).toBe(false)
    expect(match.test('src/file/.js')).toBe(false)
  })

  it('keeps * inside one path segment', () => {
    const match = globToRegExp('docs/*.md')
    expect(match.test('docs/LOCK.md')).toBe(true)
    expect(match.test('docs/.md')).toBe(true)
    expect(match.test('docs/nested/LOCK.md')).toBe(false)
  })
})

describe('parseCliArgs edge cases', () => {
  it.each([
    {
      argv: ['--unknown'],
      expected: { code: 2, message: 'Unknown option "--unknown".' },
      label: 'unknown flag',
    },
    {
      argv: ['--base='],
      expected: { code: 2, message: '--base requires a value.' },
      label: 'empty --base= value',
    },
    {
      argv: ['main', 'body.md', 'extra'],
      expected: { code: 2, message: 'Too many positional arguments.' },
      label: 'three positional arguments',
    },
  ])('rejects $label', ({ argv, expected }) => {
    let failure = null
    try {
      parseCliArgs(argv)
    } catch (error) {
      failure = error
    }
    expect({ code: failure?.code, message: failure?.message }).toEqual(expected)
  })
})

describe('check-pr-scope CLI mutations', () => {
  let fixture

  beforeAll(() => {
    fixture = createFixtureRepo()
  })

  afterAll(() => {
    rmSync(fixture, { recursive: true, force: true })
  })

  it('positive: complete scope passes from a body file', () => {
    const result = runGate(fixture, FULL_SCOPE)
    expect(result.status, result.output).toBe(0)
    expect(result.output).toContain('all 4 touched file(s)')
    expect(result.output).toContain('SUMMARY: PASS')
  })

  it('negative mutation: an omitted design-lock path fails and is listed', () => {
    const body = FULL_SCOPE.replace(
      '- `docs/design-handoff/*.md` — reviewed design lock fixture\n',
      ''
    )
    const result = runGate(fixture, body)
    expect(result.status).toBe(1)
    expect(result.output).toContain('SCOPE VIOLATION')
    expect(result.output).toContain('docs/design-handoff/lock.md')
    expect(result.output).toContain('SUMMARY: FAIL')
  })

  it('self-exemption mutation: a src/ bullet fails before it can cover the tree', () => {
    const body = FULL_SCOPE.replace('`src/feature.js`', '`src/`')
    const result = runGate(fixture, body)
    expect(result.status).toBe(1)
    expect(result.output).toMatch(/directory-wide scope "src\/"/u)
  })

  it('missing-section mutation: no Authorized scope fails with a copyable example', () => {
    const body = FULL_SCOPE.replace('## Authorized scope', '## Intended files')
    const result = runGate(fixture, body)
    expect(result.status).toBe(1)
    expect(result.output).toContain('PR body is missing "## Authorized scope"')
    expect(result.output).toContain('## Authorized scope')
    expect(result.output).toContain('src/components/chips/ChipsLadder.jsx')
  })

  it('accepts PR_BODY and the GitHub pull_request event payload', () => {
    const fromEnv = runGate(fixture, FULL_SCOPE, { source: 'env' })
    const fromEvent = runGate(fixture, FULL_SCOPE, { source: 'event' })
    expect(fromEnv.status, fromEnv.output).toBe(0)
    expect(fromEvent.status, fromEvent.output).toBe(0)
    expect(fromEvent.output).toContain('GitHub event')
  })

  it('fails closed when local execution has no body source', () => {
    const result = spawnSync(process.execPath, [GATE, '--base', 'main'], {
      cwd: fixture,
      encoding: 'utf8',
      env: Object.fromEntries(
        Object.entries(process.env).filter(
          ([key]) => !['PR_BODY', 'PR_BODY_FILE', 'GITHUB_EVENT_PATH'].includes(key)
        )
      ),
    })
    const output = `${result.stdout}${result.stderr}`
    expect(result.status).toBe(1)
    expect(output).toContain('scope checks never skip')
  })

  it('executes when its entrypoint path is a canonical alias of the module path', () => {
    const root = mkdtempSync(join(tmpdir(), 'check-pr-scope-entrypoint-'))
    const alias = join(root, 'gate-alias.mjs')
    try {
      symlinkSync(GATE, alias)
      const result = spawnSync(process.execPath, [alias, '--help'], {
        encoding: 'utf8',
      })
      expect(result.status, `${result.stdout}${result.stderr}`).toBe(0)
      expect(result.stdout).toContain('node scripts/check-pr-scope.mjs --base <ref>')
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })
})

describe('git path semantics', () => {
  it('requires and accepts both sides of a rename reported with --no-renames', () => {
    const root = createBaseRepo({
      'src/old-name.js': 'export const renamed = false\n',
    })
    try {
      git(root, ['mv', 'src/old-name.js', 'src/new-name.js'])
      commitAll(root, 'rename file')

      expect(listTouchedFiles('main', { cwd: root })).toEqual([
        'src/new-name.js',
        'src/old-name.js',
      ])

      const newOnly = runGate(
        root,
        '## Authorized scope\n- `src/new-name.js` — rename destination\n'
      )
      expect(newOnly.status).toBe(1)
      expect(newOnly.output).toContain('src/old-name.js')

      const bothSides = runGate(
        root,
        [
          '## Authorized scope',
          '- `src/old-name.js` — rename source',
          '- `src/new-name.js` — rename destination',
          '',
        ].join('\n')
      )
      expect(bothSides.status, bothSides.output).toBe(0)
      expect(bothSides.output).toContain('all 2 touched file(s)')
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })

  it('accepts a declared deleted path without requiring worktree existence', () => {
    const root = createBaseRepo({
      'src/to-delete.js': 'export const obsolete = true\n',
    })
    try {
      git(root, ['rm', '--quiet', 'src/to-delete.js'])
      commitAll(root, 'delete obsolete file')

      expect(existsSync(join(root, 'src/to-delete.js'))).toBe(false)
      expect(listTouchedFiles('main', { cwd: root })).toEqual(['src/to-delete.js'])

      const result = runGate(
        root,
        '## Authorized scope\n- `src/to-delete.js` — remove obsolete file\n'
      )
      expect(result.status, result.output).toBe(0)
      expect(result.output).toContain('all 1 touched file(s)')
      expect(result.output).toContain('SUMMARY: PASS')
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })

  it('treats a symlink path as an ordinary declarable touched file', () => {
    const root = createBaseRepo({
      'src/target.js': 'export const target = true\n',
    })
    try {
      symlinkSync('target.js', join(root, 'src/linked.js'))
      commitAll(root, 'add symlink')

      expect(lstatSync(join(root, 'src/linked.js')).isSymbolicLink()).toBe(true)
      expect(listTouchedFiles('main', { cwd: root })).toEqual(['src/linked.js'])

      const result = runGate(
        root,
        '## Authorized scope\n- `src/linked.js` — add supported symlink\n'
      )
      expect(result.status, result.output).toBe(0)
      expect(result.output).toContain('SUMMARY: PASS')
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })

  it('includes staged, unstaged, and untracked paths only with --include-worktree', () => {
    const root = createBaseRepo({
      'src/staged.js': 'export const state = "base"\n',
      'src/unstaged.js': 'export const state = "base"\n',
    })
    try {
      write(root, 'src/staged.js', 'export const state = "staged"\n')
      git(root, ['add', 'src/staged.js'])
      write(root, 'src/unstaged.js', 'export const state = "unstaged"\n')
      write(root, 'src/untracked.js', 'export const state = "untracked"\n')

      expect(listTouchedFiles('main', { cwd: root })).toEqual([])
      expect(listTouchedFiles('main', { cwd: root, includeWorktree: true })).toEqual([
        'src/staged.js',
        'src/unstaged.js',
        'src/untracked.js',
      ])

      const result = runGate(
        root,
        [
          '## Authorized scope',
          '- `src/staged.js` — staged local edit',
          '- `src/unstaged.js` — unstaged local edit',
          '- `src/untracked.js` — untracked local edit',
          '',
        ].join('\n'),
        { includeWorktree: true }
      )
      expect(result.status, result.output).toBe(0)
      expect(result.output).toContain('plus local worktree')
      expect(result.output).toContain('all 3 touched file(s)')
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })
})

describe('CI wiring mutation tooth', () => {
  it('protects the required verify-local invocation and body-edited trigger', () => {
    const source = readFileSync(WORKFLOW, 'utf8')
    expect(workflowWiringViolations(source)).toEqual([])
  })

  it('turns red if the gate invocation is removed from CI', () => {
    const source = readFileSync(WORKFLOW, 'utf8')
    const mutant = source.replace(MATERIALIZED_GATE_RUN, 'node --version')
    expect(workflowWiringViolations(source)).toEqual([])
    expect(workflowWiringViolations(mutant)).toContain(
      'scope gate must execute the materialized trusted/bootstrap gate'
    )
  })

  it('turns red if trusted base materialization is weakened to the PR-head gate', () => {
    const source = readFileSync(WORKFLOW, 'utf8')
    const mutant = source.replace(BASE_GATE_SHOW, HEAD_GATE_SHOW)
    expect(mutant).not.toBe(source)
    expect(workflowWiringViolations(source)).toEqual([])
    expect(workflowWiringViolations(mutant)).toContain(
      'scope gate must materialize scripts/check-pr-scope.mjs from the base ref'
    )
  })

  it('turns red if bootstrap materialization falls back to the PR-head worktree', () => {
    const source = readFileSync(WORKFLOW, 'utf8')
    const mutant = source.replace(HEAD_GATE_SHOW, 'cp "$gate_path" "$gate_source"')
    expect(mutant).not.toBe(source)
    expect(workflowWiringViolations(source)).toEqual([])
    expect(workflowWiringViolations(mutant)).toContain(
      'scope gate bootstrap fallback must materialize the gate from HEAD commit'
    )
  })

  it('turns red if gate entry classification drops mode and type metadata', () => {
    const source = readFileSync(WORKFLOW, 'utf8')
    const mutant = source.replace(
      GATE_ENTRY_META,
      'entry_meta() { git ls-tree --name-only "$1" -- "$gate_path"; }'
    )
    expect(mutant).not.toBe(source)
    expect(workflowWiringViolations(source)).toEqual([])
    expect(workflowWiringViolations(mutant)).toContain(
      'scope gate must classify the canonical gate path in both base and HEAD'
    )
  })

  it('turns red if edited PR bodies stop retriggering the gate', () => {
    const source = readFileSync(WORKFLOW, 'utf8')
    const mutant = source.replace(
      'types: [opened, synchronize, reopened, edited]',
      'types: [opened, synchronize, reopened]'
    )
    expect(workflowWiringViolations(source)).toEqual([])
    expect(workflowWiringViolations(mutant)).toContain(
      'pull_request must rerun on edited PR bodies'
    )
  })
})

describe('workflow scope gate execution', () => {
  it('fails with rebase guidance when neither base nor HEAD contains the gate', () => {
    const root = createBaseRepo({
      'README.md': '# before gate\n',
    })
    try {
      write(root, 'README.md', '# feature still before gate\n')
      commitAll(root, 'change without gate')

      const result = runWorkflowScopeGate(root, {
        body: '## Authorized scope\n- `README.md` — pre-gate branch fixture\n',
      })
      expect(result.status, result.output).toBe(2)
      expect(result.output).toContain(
        'neither the verified base (main) nor this branch contains scripts/check-pr-scope.mjs'
      )
      expect(result.output).toContain('This branch predates the scope gate.')
      expect(result.output).toContain('git fetch origin main && git rebase origin/main')
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })

  it('runs the base-branch gate even when the PR head replaces it', () => {
    const root = createBaseRepo({
      [GATE_PATH]: readFileSync(GATE, 'utf8'),
    })
    try {
      write(root, GATE_PATH, 'console.error("HEAD_GATE_SENTINEL")\nprocess.exit(23)\n')
      commitAll(root, 'weaken head gate')

      const result = runWorkflowScopeGate(root, {
        body: '## Authorized scope\n- `scripts/check-pr-scope.mjs` — gate change\n',
      })
      expect(result.status, result.output).toBe(0)
      expect(result.output).toContain('Gate source: base branch main.')
      expect(result.output).toContain('all 1 touched file(s)')
      expect(result.output).toContain('SUMMARY: PASS')
      expect(result.output).not.toContain('HEAD_GATE_SENTINEL')
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })

  it('falls back to PR head only when a verified base commit has no gate path', () => {
    const root = createBaseRepo({
      'README.md': '# bootstrap fixture\n',
    })
    try {
      write(root, GATE_PATH, readFileSync(GATE, 'utf8'))
      commitAll(root, 'introduce gate')

      const gateBody = '## Authorized scope\n- `scripts/check-pr-scope.mjs` — bootstrap gate\n'
      const bootstrap = runWorkflowScopeGate(root, { body: gateBody })
      expect(bootstrap.status, bootstrap.output).toBe(0)
      expect(bootstrap.output).toContain('KNOWN GAP S3 bootstrap fallback')
      expect(bootstrap.output).toContain('all 1 touched file(s)')
      expect(bootstrap.output).toContain('SUMMARY: PASS')

      const invalidBase = runWorkflowScopeGate(root, {
        baseRef: 'missing-base-ref',
        body: gateBody,
      })
      expect(invalidBase.status).not.toBe(0)
      expect(invalidBase.output).not.toContain('KNOWN GAP S3 bootstrap fallback')
      expect(invalidBase.output).not.toContain('SUMMARY: PASS')
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })

  it('rejects a base gate symlink as a non-regular file', () => {
    const root = createBaseRepo(
      {
        'README.md': '# symlink target\n',
      },
      {
        prepareBaseWorktree(baseRoot) {
          mkdirSync(join(baseRoot, 'scripts'), { recursive: true })
          symlinkSync('../README.md', join(baseRoot, GATE_PATH))
        },
      }
    )
    try {
      const result = runWorkflowScopeGate(root)
      expect(result.status, result.output).toBe(2)
      expect(result.output).toContain(
        `base (main) has ${GATE_PATH} as '120000 blob', not a regular file`
      )
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })

  it('rejects a HEAD gate symlink as a non-regular file', () => {
    const root = createBaseRepo({
      'README.md': '# no base gate\n',
    })
    try {
      mkdirSync(join(root, 'scripts'), { recursive: true })
      symlinkSync('../README.md', join(root, GATE_PATH))
      commitAll(root, 'add gate symlink')

      const result = runWorkflowScopeGate(root)
      expect(result.status, result.output).toBe(2)
      expect(result.output).toContain(
        `this branch has ${GATE_PATH} as '120000 blob', not a regular file`
      )
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })

  it('materializes the committed HEAD gate when the index differs and worktree file is deleted', () => {
    const root = createBaseRepo({
      'README.md': '# no base gate\n',
    })
    try {
      write(root, GATE_PATH, readFileSync(GATE, 'utf8'))
      commitAll(root, 'introduce committed gate')
      write(root, GATE_PATH, 'console.error("INDEX_GATE_SENTINEL")\nprocess.exit(23)\n')
      git(root, ['add', GATE_PATH])
      rmSync(join(root, GATE_PATH))

      expect(existsSync(join(root, GATE_PATH))).toBe(false)
      expect(git(root, ['ls-files', '--stage', GATE_PATH])).toContain('100644')
      expect(git(root, ['show', `:${GATE_PATH}`])).toContain('INDEX_GATE_SENTINEL')

      const result = runWorkflowScopeGate(root, {
        body: `## Authorized scope\n- \`${GATE_PATH}\` — committed bootstrap gate\n`,
      })
      expect(result.status, result.output).toBe(0)
      expect(result.output).toContain('KNOWN GAP S3 bootstrap fallback')
      expect(result.output).toContain('all 1 touched file(s)')
      expect(result.output).toContain('SUMMARY: PASS')
      expect(result.output).not.toContain('INDEX_GATE_SENTINEL')
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })

  it('rejects a HEAD gate directory and reports its tree metadata', () => {
    const root = createBaseRepo({
      'README.md': '# no base gate\n',
    })
    try {
      write(root, `${GATE_PATH}/index.mjs`, 'export const notAGate = true\n')
      commitAll(root, 'add gate directory')

      const result = runWorkflowScopeGate(root)
      expect(result.status, result.output).toBe(2)
      expect(result.output).toContain(
        `this branch has ${GATE_PATH} as '040000 tree', not a regular file`
      )
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })

  it('rejects a HEAD gate gitlink and reports commit metadata', () => {
    const root = createBaseRepo({
      'README.md': '# no base gate\n',
    })
    try {
      stageGitlink(root)
      commitIndex(root, 'add gate gitlink')

      const result = runWorkflowScopeGate(root)
      expect(result.status, result.output).toBe(2)
      expect(result.output).toContain(
        `this branch has ${GATE_PATH} as '160000 commit', not a regular file`
      )
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })

  it('accepts an executable 100755 base gate as a regular file', () => {
    const root = createBaseRepo(
      {
        'README.md': '# executable base gate\n',
        [GATE_PATH]: readFileSync(GATE, 'utf8'),
      },
      {
        prepareBaseWorktree(baseRoot) {
          chmodSync(join(baseRoot, GATE_PATH), 0o755)
        },
      }
    )
    try {
      write(root, 'README.md', '# feature change\n')
      commitAll(root, 'change README')

      expect(git(root, ['ls-tree', 'main', '--', GATE_PATH])).toContain('100755 blob')

      const result = runWorkflowScopeGate(root, {
        body: '## Authorized scope\n- `README.md` — executable gate fixture\n',
      })
      expect(result.status, result.output).toBe(0)
      expect(result.output).toContain('Gate source: base branch main.')
      expect(result.output).toContain('all 1 touched file(s)')
      expect(result.output).toContain('SUMMARY: PASS')
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })
})

describe('PR body sources', () => {
  it('prefers an explicit PR_BODY env over implicit network lookup', () => {
    const resolved = resolvePrBody({
      env: { PR_BODY: FULL_SCOPE },
    })
    expect(resolved).toEqual({
      body: FULL_SCOPE,
      source: 'PR_BODY environment variable',
    })
  })

  it('maps GitHub null body to the normal missing-section path', () => {
    const root = mkdtempSync(join(tmpdir(), 'check-pr-scope-event-'))
    const eventFile = join(root, 'event.json')
    writeFileSync(eventFile, JSON.stringify({ pull_request: { body: null } }))
    try {
      expect(resolvePrBody({ env: { GITHUB_EVENT_PATH: eventFile } }).body).toBe('')
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })
})

describe('batch ledger git identity', () => {
  it.each([false, true])('validates ledger against real HEAD (mismatch=%s)', (mismatch) => {
    const root = createBaseRepo({ 'src/a.js': '1\n', 'src/b.js': '1\n' })
    try {
      write(root, 'src/a.js', '2\n')
      write(root, 'src/b.js', '2\n')
      commitAll(root, 'batch integration')
      const digest = 'f'.repeat(64)
      const ledger = {
        version: 1,
        repo: 'qw2811569/portfolio-dashboard',
        batch: 'identity-fixture',
        base: git(root, ['rev-parse', 'main']).trim(),
        head: mismatch ? 'a'.repeat(40) : git(root, ['rev-parse', 'HEAD']).trim(),
        tree: git(root, ['rev-parse', 'HEAD^{tree}']).trim(),
        policyDigest: digest,
        members: [
          {
            pr: 11,
            head: 'a'.repeat(40),
            reviewEvidence: '/fixture/a.md',
            reviewDigest: digest,
            patchDigest: digest,
            scope: ['src/a.js'],
          },
          {
            pr: 12,
            head: 'b'.repeat(40),
            reviewEvidence: '/fixture/b.md',
            reviewDigest: digest,
            patchDigest: digest,
            scope: ['src/b.js'],
          },
        ],
        actualScope: ['src/a.js', 'src/b.js'],
        conflictResolution: 'none; conflict stops batch',
      }
      const bodyFile = join(root, 'pr-body.md')
      writeFileSync(
        bodyFile,
        [
          '```jcv-batch-ledger',
          JSON.stringify(ledger),
          '```',
          '',
          '## Authorized scope',
          '- `src/a.js` — member 11',
          '- `src/b.js` — member 12',
          '',
        ].join('\n')
      )
      const lines = []
      const code = runPrScopeGate({
        argv: ['--base', 'main', '--body-file', bodyFile],
        cwd: root,
        env: {},
        log: (line) => lines.push(line),
        error: (line) => lines.push(line),
      })
      const output = lines.join('\n')
      if (mismatch) {
        expect(code).not.toBe(0)
        expect(output).toContain('Batch ledger head/base/tree mismatch')
      } else {
        expect(code, output).toBe(0)
        expect(output).toContain('SUMMARY: PASS')
      }
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })
})
