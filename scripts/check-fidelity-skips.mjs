#!/usr/bin/env node

/**
 * B13b fidelity-contract activity gate.
 *
 * A skip deadline is capped at today + 90 days and at firstSeen + 180 days.
 * The sealed skip registry prevents rolling a 90-day deadline forever.
 *
 * Required contract IDs are discovered across tests/**, then cross-checked
 * against Vitest's resolved project collection. Each ID is attached to a real
 * test call and protected by a normalized AST-token digest. A source file that
 * merely exists but is not collected by `vitest run` is a gate failure.
 */

import { createHash } from 'node:crypto'
import { readFileSync, readdirSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { extname, join, relative, resolve, sep } from 'node:path'
import ts from 'typescript'
import { createVitest } from 'vitest/node'
import {
  CHIPS_UI_DETECTOR_KNOWN_GAPS,
  detectChipsUiChanges,
} from './lib/chips-ui-change-detector.mjs'

const SOURCE_EXTENSIONS = new Set(['.js', '.jsx', '.mjs', '.cjs', '.ts', '.tsx'])
const TEST_DEFINITION_ROOTS = '(?:describe|it|test|suite)'

export const MAX_EXPIRY_DAYS = 90
export const MAX_SKIP_LIFETIME_DAYS = 180
export const SKIP_REGISTRY_PATH = 'scripts/chips-fidelity-skip-registry.json'
export const EXPECTED_SKIP_REGISTRY_SHA256 =
  '44136fa355b3678a1146ad16f7e8649e94fb4fc21fe77e8310c060f61caaff8a'

export const REQUIRED_VITEST_RUN_SCRIPTS = Object.freeze({
  'test:run': 'node scripts/check-test-output-isolation.mjs -- vitest run',
  'test:e2e:drawer-background-inert':
    'PORTFOLIO_BASE_URL=${PORTFOLIO_BASE_URL:-http://127.0.0.1:3002} playwright test tests/e2e/drawerBackgroundInert.spec.mjs --project=chromium --reporter=line',
  'test:e2e:mobile-search-close-focus':
    'PORTFOLIO_BASE_URL=${PORTFOLIO_BASE_URL:-http://127.0.0.1:3002} playwright test tests/e2e/mobileSearchCloseFocus.spec.mjs --project=chromium --reporter=line',
  // 2026-09-29：全 repo markdown 掃描那支測試在全套平行跑時要 10–26 s（同一台 runner 單獨跑
  // 約 8–9 s），兩次越過自己的預算（#1051、#1143）。它改成排除後緊接著單獨跑；排除的不是任何
  // 合約測試，第二段不在就等於沒跑，所以整串一起封。
  'verify:local:tests':
    'node scripts/check-test-output-isolation.mjs -- vitest run --exclude tests/scripts/check-append-only-prettier-stable.test.mjs && node scripts/check-test-output-isolation.mjs -- vitest run tests/scripts/check-append-only-prettier-stable.test.mjs --maxWorkers=1',
})
export const REQUIRED_GATE_SCRIPT_DEFINITIONS = Object.freeze({
  'check:chips-lock-anchor': 'node scripts/check-chips-lock-anchor.mjs',
  'check:fidelity-skips': 'node scripts/check-fidelity-skips.mjs',
  // 2026-08-04：`docs/self-media/` 是巢狀私人 repo（jcv-self-media）。加進 .gitignore
  // 只防誤 stage，`git add -f` 照樣穿過去；這支 gate 讀 Git index／tree 判 mode 160000，
  // 不看 .gitignore，所以 -f 對它無效。兩張表都收，否則把 chain 那一行拔掉仍會全綠。
  'check:no-gitlink-entries': 'node scripts/check-no-gitlink-entries.mjs',
  // 2026-08-05：內容回流 gate。owner 裁定個股／族群研究 corpus 歸 jcv-self-media，
  // 但只改 PLAYBOOK 文件擋不住下一個人照舊寫進 docs/research/<個股>/。
  // 兩張表都收——只收一張，把另一處拔掉仍會全綠（check:research-reviews 就這樣漏過）。
  'check:content-boundary': 'node scripts/check-content-boundary.mjs',
  // The group policies in the two podcast crons are copies of the roster in
  // docs/podcast/tracking-universe.md. A copy that stops matching gets the group
  // denominator wrong, which is how a 族群輪動 stopped being downgraded. Sealing the
  // gate here means the protection cannot be removed by quietly editing one line of
  // package.json.
  'check:roster-policy-parity': 'node scripts/check-roster-policy-parity.mjs',
  'check:primary-account-store': 'node scripts/check-primary-account-store.mjs',
  // #1087 B: seal both the fail-closed compiler command and its static invocation.
  'typecheck:js-critical': 'node scripts/check-critical-checkjs.mjs',
  // ⚰️ 2026-08-05：五支 research gate 已隨 corpus 搬去 jcv-self-media 的 research/。
  // 下面這段 R12／R20 的教訓**保留**——它講的是「gate 從 chain 被靜默拔掉仍全綠」，
  // 跟哪一支 gate 無關，是這張表存在的理由本身。但那幾支 gate 本身已不在本 repo，
  // 別再照著找。依據：docs/decisions/2026-08-04-research-corpus-belongs-to-self-media.md
  //
  // 2026-07-31 (Codex review R12 · wiring blocker)：三支 research gate 原本
  // 只是接在 verify:local:static 上，沒有任何獨立 witness 守著那三行。
  // 日後從 chain 拔掉、或把 checker 的 target glob 縮小，
  // 210 條 helper fixture 仍會全綠、JS wiring test 也沒有 assertion 會紅——
  // 真正的 research gate 已經不跑了，而沒有東西會講。
  // Codex review R20：這一支原本只接在 chain 上，兩份 registry 都沒收——
  // 於是把 `npm run check:research-reviews` 換成 `echo check:research-reviews`，
  // wiring 與 fidelity witness 全綠而 gate 已經不跑了。
})
export const REQUIRED_STATIC_GATE_INVOCATIONS = Object.freeze([
  'npm run check:chips-lock-anchor',
  'npm run check:fidelity-skips',
  'npm run check:no-gitlink-entries',
  'npm run check:content-boundary',
  'npm run check:roster-policy-parity',
  'npm run check:primary-account-store',
  'npm run typecheck:js-critical',
])

export const REQUIRED_FIDELITY_CONTRACTS = Object.freeze([
  Object.freeze({
    id: 'b13b-tier3-zero-verified',
    title: 'tier 3 · zero verified rows removes every directional/mock shell',
    // #1296 PR-U: canonical zero-history fixture and awaited API response; shell assertions retained.
    // #1525 / merged LOCK #1696: five-day copy only; existing shell assertions retained.
    digest: '71ff398fca4759972905dc1241a11ab0c8c6aa3b9733e0e9c723789781b82359',
  }),
  Object.freeze({
    id: 'b13b-tier2-lkg-neutral',
    title: 'tier 2 · verified degraded LKG renders true historical rows + as-of + neutral hero',
    digest: '9fe454d51f939c59c15bdbb2ca7c9a7cd504da1287748ce84b45d207c2164558',
  }),
  Object.freeze({
    id: 'b13b-tier1-live-derived',
    title: 'tier 1 · verified live rows render exact values + live-derived hero',
    // #1525 / merged LOCK #1696: five-day copy only; existing shell assertions retained.
    digest: 'b4dd7c72a70595d141fa9e3f320f21ef42bf0677df63cb269ecb57535deddaaa',
  }),
  Object.freeze({
    id: 'b13b-tier4-demo-disclosure',
    title: 'tier 4 · explicit demo preserves the locked mock and requires disclosure',
    digest: '2472204ecca5b1e93f1b5e390f42c906e6fa5cd9cd5aac34033e7db6784933d8',
  }),
  Object.freeze({
    id: 'nav-tab-set-is-the-builder',
    title: 'renders exactly the builder tab set, in the builder order',
    digest: '03a7ef48d3dc873204adf11a3491191e06f207d8e5a8eda203a52e7f445a1718',
  }),
  Object.freeze({
    id: 'nav-every-panel-owns-a-tab',
    title: 'gives every navigable panel a tab of its own',
    digest: '9df2f94a4168e3f93e6bc5e43de10c31c358672f0e94a175673309583fe3cab7',
  }),
  Object.freeze({
    id: 'nav-highlights-the-panel-you-are-on',
    title: 'highlights %s itself, not 情報',
    digest: 'cf0b13d62ce013a459b5075154d74f4b4f970dfc6b46d2f21cb67ef8353e5f74',
  }),
  Object.freeze({
    id: 'nav-badge-rides-its-own-destination',
    title: 'renders each count on the tab that owns it — %s DOM',
    digest: 'f49a6615ab89ce9510ec409602deaae6c9ffadb9b59212e1fb430fb627e6db74',
  }),
  Object.freeze({
    id: 'nav-overflow-destination-is-announced',
    title: 'makes ⋯ the one current control and names %s while the drawer is shut',
    digest: 'bdee6fcf7d2231ab48d39d0e0272db390712b5ab65d4362f1222317f4fcad5d0',
  }),
  Object.freeze({
    id: 'nav-overflow-current-moves-into-the-drawer',
    title: 'hands current back to the exact item once the drawer is open',
    digest: 'c86d2d4bbc3b9706f05b3d3fcedc091433b14e66163596bef41c7417a1291632',
  }),
  Object.freeze({
    id: 'nav-overflow-selection-keeps-focus',
    title: 'hands focus back to ⋯ after choosing from the drawer',
    digest: '5817a02c7443c823339e6b7b6f843c12b55be5f952da16f2010a2248e5f1ec9d',
  }),
  Object.freeze({
    id: 'nav-mobile-bottom-row-is-five-plus-overflow',
    title: 'keeps the bottom row at five tabs and pushes the rest behind ⋯',
    digest: '1e8bb51877495eceeaf012c955b134015b1646ea8c9cc252095fc598e9228a33',
  }),
  Object.freeze({
    id: 'nav-brand-row-carries-live-numbers',
    title: 'renders certified scope numbers, independent colors and source date in the title slot',
    digest: '4b9d363dbc5446b9c42fdefa8e124d3634a9d1dfd0ece9cd20a103a6fee58d4f',
  }),
  Object.freeze({
    id: 'nav-mobile-search-handoff-and-close',
    title: 'puts search first and hands focus to a real closeable canonical-mobile palette',
    digest: '4d89516a62206f923a8fee6c1274bf889b9e64e5f0798b6508d1552bce18e94b',
  }),
  Object.freeze({
    id: 'nav-desktop-more-actions-reachable',
    title:
      'exposes grouped shared actions through the desktop disclosure in portfolio and overview',
    digest: 'ec27b3b9ea673a2adc972594ba5cea15dfd6e78a3d77d40f6decf412853ea0bb',
  }),
  Object.freeze({
    id: 'nav-more-actions-share-handlers',
    title: 'uses only the latest portfolio callbacks for all five actions in both modes',
    digest: '80485d7139573f9b0cb4493a43b8a7dfd8637dfd4bdb12444dbcac346d43a477',
  }),
  Object.freeze({
    id: 'nav-desktop-more-actions-keyboard',
    title: 'supports native keyboard order and scoped dismissal without trapping or stealing focus',
    digest: '0f7644e40dc1a9b24f21e381e73b0754b0b1c87970912dc101097b52a4e8c707',
  }),
])

export const FIDELITY_GATE_KNOWN_GAPS = Object.freeze([
  Object.freeze({
    id: 'F1a',
    summary:
      'Literal const propagation, transitive first-party helper digests, and reporter confirmation of exact contract names/statuses remain mechanically enforceable but are not implemented.',
  }),
  Object.freeze({
    id: 'F1b',
    summary:
      'Arbitrary runtime helper and environment semantics cannot be proven equivalent by source token/digest checks; this is a residual trust boundary.',
  }),
  Object.freeze({
    id: 'F2',
    summary:
      'Updating a reviewed contract or skip-registry digest can intentionally bless new semantics; the gate forces that review event but cannot judge reviewer intent.',
  }),
  Object.freeze({
    id: 'F3',
    summary:
      'Fidelity tests cover named tier behaviors, but implementation paths outside their exercised assertions can still drift from the prose lock.',
  }),
  Object.freeze({
    id: 'F4b',
    summary:
      'Package definitions and required static-chain invocations are checked, but this in-process gate cannot force a hostile CI workflow or ruleset to invoke verify:local:static and tests.',
  }),
  Object.freeze({
    id: 'F5a',
    summary:
      'Resolved Vitest pool and environment values are not yet restricted to an approved allowlist; this is mechanically enforceable.',
  }),
  Object.freeze({
    id: 'F5b',
    summary:
      'The high-churn setup-file runtime graph is not semantically sealed; approving every transitive digest change would remain a human review boundary.',
  }),
])

function toPosix(file) {
  return file.split(sep).join('/')
}

function listSourceFiles(directory) {
  try {
    return readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
      const absolute = join(directory, entry.name)
      if (entry.isDirectory()) return listSourceFiles(absolute)
      return SOURCE_EXTENSIONS.has(extname(entry.name)) ? [absolute] : []
    })
  } catch {
    return []
  }
}

function scriptKind(file) {
  if (file.endsWith('.tsx') || file.endsWith('.jsx')) return ts.ScriptKind.TSX
  if (file.endsWith('.js') || file.endsWith('.mjs') || file.endsWith('.cjs')) {
    return ts.ScriptKind.JS
  }
  return ts.ScriptKind.TS
}

function leadingCommentLines(lines, callLineIndex) {
  const comments = []
  for (let index = callLineIndex - 1; index >= 0; index -= 1) {
    const trimmed = lines[index].trim()
    if (
      trimmed.startsWith('//') ||
      trimmed.startsWith('/*') ||
      trimmed.startsWith('*') ||
      trimmed.endsWith('*/')
    ) {
      comments.unshift(trimmed)
      continue
    }
    break
  }
  return comments
}

function tagValues(comments, tag) {
  const pattern = new RegExp(`${tag}\\s+(.+?)\\s*(?:\\*\\/)?$`, 'u')
  return comments
    .map((line) => line.match(pattern)?.[1]?.trim())
    .filter((value) => value !== undefined)
}

export function taipeiDate(now = new Date()) {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Taipei',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(now)
  const value = Object.fromEntries(parts.map(({ type, value: part }) => [type, part]))
  return `${value.year}-${value.month}-${value.day}`
}

function parseDate(value) {
  if (!/^\d{4}-\d{2}-\d{2}$/u.test(value)) return null
  const [year, month, day] = value.split('-').map(Number)
  const parsed = new Date(Date.UTC(year, month - 1, day))
  if (
    parsed.getUTCFullYear() !== year ||
    parsed.getUTCMonth() !== month - 1 ||
    parsed.getUTCDate() !== day
  ) {
    return null
  }
  return parsed
}

export function addIsoDays(value, days) {
  const parsed = parseDate(value)
  if (!parsed) throw new Error(`invalid ISO date ${JSON.stringify(value)}`)
  parsed.setUTCDate(parsed.getUTCDate() + days)
  return parsed.toISOString().slice(0, 10)
}

export function isoDayDistance(start, end) {
  const parsedStart = parseDate(start)
  const parsedEnd = parseDate(end)
  if (!parsedStart || !parsedEnd) {
    throw new Error(`invalid ISO date range ${JSON.stringify(start)}..${JSON.stringify(end)}`)
  }
  return Math.floor((parsedEnd.getTime() - parsedStart.getTime()) / 86_400_000)
}

export function fidelitySkipRegistryDigest(source) {
  const normalized = source.normalize('NFKC').replace(/\r\n?/gu, '\n').trim()
  return createHash('sha256').update(normalized, 'utf8').digest('hex')
}

function normalizeContractIds(value) {
  return Array.isArray(value) && value.every((id) => typeof id === 'string') ? value : null
}

export function analyzeFidelitySkipRegistry(
  source,
  { expectedDigest = EXPECTED_SKIP_REGISTRY_SHA256 } = {}
) {
  const violations = []
  const receivedDigest = fidelitySkipRegistryDigest(source)
  if (receivedDigest !== expectedDigest) {
    violations.push(
      `${SKIP_REGISTRY_PATH} digest mismatch; expected ${expectedDigest}, received ${receivedDigest}`
    )
  }

  let parsed
  try {
    parsed = JSON.parse(source)
  } catch (error) {
    violations.push(
      `${SKIP_REGISTRY_PATH} is not valid JSON; received ${
        error instanceof Error ? error.message : String(error)
      }`
    )
    return { entries: new Map(), receivedDigest, violations }
  }

  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    violations.push(`${SKIP_REGISTRY_PATH} must be a JSON object keyed by stable skip ID`)
    return { entries: new Map(), receivedDigest, violations }
  }

  const entries = new Map()
  for (const [id, entry] of Object.entries(parsed)) {
    if (!/^[a-z0-9]+(?:-[a-z0-9]+)*$/u.test(id)) {
      violations.push(`${SKIP_REGISTRY_PATH} has invalid skip ID ${JSON.stringify(id)}`)
      continue
    }
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) {
      violations.push(`${SKIP_REGISTRY_PATH} ${id} must be an object`)
      continue
    }
    const firstSeen = typeof entry.firstSeen === 'string' ? entry.firstSeen : null
    const title = typeof entry.title === 'string' ? entry.title : null
    const contractIds = normalizeContractIds(entry.contractIds)
    if (!firstSeen || !parseDate(firstSeen)) {
      violations.push(
        `${SKIP_REGISTRY_PATH} ${id} has invalid firstSeen ${JSON.stringify(entry.firstSeen)}`
      )
    }
    if (!title) {
      violations.push(`${SKIP_REGISTRY_PATH} ${id} requires a non-empty title`)
    }
    if (
      !contractIds ||
      contractIds.length === 0 ||
      new Set(contractIds).size !== contractIds.length
    ) {
      violations.push(
        `${SKIP_REGISTRY_PATH} ${id} requires a non-empty, duplicate-free contractIds array`
      )
    }
    if (firstSeen && parseDate(firstSeen) && title && contractIds?.length > 0) {
      entries.set(
        id,
        Object.freeze({ contractIds: Object.freeze([...contractIds]), firstSeen, title })
      )
    }
  }

  return { entries, receivedDigest, violations }
}

export function validateVitestRunScripts(source) {
  const violations = []
  let parsed
  try {
    parsed = JSON.parse(source)
  } catch (error) {
    return [
      `package.json is not valid JSON; received ${
        error instanceof Error ? error.message : String(error)
      }`,
    ]
  }

  for (const [name, expected] of Object.entries({
    ...REQUIRED_VITEST_RUN_SCRIPTS,
    ...REQUIRED_GATE_SCRIPT_DEFINITIONS,
  })) {
    const received = parsed?.scripts?.[name]
    if (received !== expected) {
      violations.push(
        `package.json scripts.${name} must preserve its sealed command definition; expected ${JSON.stringify(expected)}, received ${JSON.stringify(received)}`
      )
    }
  }

  const staticScript = parsed?.scripts?.['verify:local:static']
  const staticInvocations =
    typeof staticScript === 'string'
      ? staticScript
          .split(/\s*&&\s*/u)
          .map((command) => command.trim().replace(/\s+/gu, ' '))
          .filter(Boolean)
      : []
  for (const expected of REQUIRED_STATIC_GATE_INVOCATIONS) {
    const receivedCount = staticInvocations.filter((command) => command === expected).length
    if (receivedCount !== 1) {
      violations.push(
        `package.json scripts.verify:local:static must include the required gate invocation exactly once; expected count 1 for ${JSON.stringify(expected)}, received count ${receivedCount} in ${JSON.stringify(staticInvocations)}`
      )
    }
  }
  const buildCommands = String(parsed?.scripts?.['verify:local:build'] || '').split(/\s*&&\s*/u)
  if (
    buildCommands.filter((command) => command.trim() === 'npm run test:e2e:header-pnl').length !== 1
  ) {
    violations.push('verify:local:build must execute the D8 close P&L browser witness exactly once')
  }
  if (
    parsed?.scripts?.['test:e2e:header-pnl'] !==
    'PORTFOLIO_BASE_URL=${PORTFOLIO_BASE_URL:-http://127.0.0.1:3002} playwright test tests/e2e/headerPnlVisible.spec.mjs --project=chromium --reporter=line --workers=1'
  ) {
    violations.push('test:e2e:header-pnl must execute the exact local D8 browser witness')
  }

  if (
    buildCommands.filter(
      (command) => command.trim() === 'npm run test:e2e:mobile-search-close-focus'
    ).length !== 1
  ) {
    violations.push('verify:local:build must execute the NAV 9 browser witness exactly once')
  }
  if (
    buildCommands.filter((command) => command.trim() === 'npm run test:e2e:drawer-background-inert')
      .length !== 1
  ) {
    violations.push('verify:local:build must execute the OVERLAY browser witness exactly once')
  }
  return violations
}

function activeFilter(value) {
  if (value === undefined || value === null || value === false || value === '') return false
  if (Array.isArray(value)) return value.length > 0
  return true
}

function printableConfigValue(value) {
  if (value instanceof RegExp) return String(value)
  try {
    return JSON.stringify(value)
  } catch {
    return String(value)
  }
}

export function vitestRuntimeFilterViolations(config, label = 'Vitest root') {
  const violations = []
  for (const key of ['testNamePattern', 'project', 'shard', 'changed', 'tagsFilter']) {
    if (activeFilter(config?.[key])) {
      violations.push(
        `${label} sets ${key}=${printableConfigValue(
          config[key]
        )}; contracted test collection must not be filtered by Vitest config`
      )
    }
  }
  if (activeFilter(config?.bail) && Number(config.bail) !== 0) {
    violations.push(
      `${label} sets bail=${printableConfigValue(
        config.bail
      )}; contracted tests require bail=0 so collection cannot stop before their files execute`
    )
  }
  return violations
}

export async function collectVitestExecution(root = process.cwd()) {
  let vitest
  try {
    vitest = await createVitest('test', {
      passWithNoTests: true,
      root,
      run: true,
    })
    const collectedFiles = new Set()
    const violations = new Set(vitestRuntimeFilterViolations(vitest.config, 'Vitest root'))
    const projects = []

    for (const project of vitest.projects) {
      const label = project.name
        ? `Vitest project ${JSON.stringify(project.name)}`
        : 'Vitest project'
      vitestRuntimeFilterViolations(project.config, label).forEach((violation) =>
        violations.add(violation)
      )
      const result = await project.globTestFiles()
      for (const absoluteFile of result.testFiles) {
        collectedFiles.add(toPosix(relative(root, absoluteFile)))
      }
      projects.push({
        collectedFileCount: result.testFiles.length,
        exclude: [...project.config.exclude],
        include: [...project.config.include],
        name: project.name,
      })
    }

    return {
      collectedFiles,
      projectCount: projects.length,
      projects,
      testFileCount: collectedFiles.size,
      violations: [...violations],
    }
  } finally {
    await vitest?.close()
  }
}

function staticValue(node) {
  if (ts.isParenthesizedExpression(node)) return staticValue(node.expression)
  if (ts.isAsExpression(node) || ts.isTypeAssertionExpression(node)) {
    return staticValue(node.expression)
  }
  if (ts.isNonNullExpression(node)) return staticValue(node.expression)
  if (node.kind === ts.SyntaxKind.TrueKeyword) return { known: true, value: true }
  if (node.kind === ts.SyntaxKind.FalseKeyword) return { known: true, value: false }
  if (node.kind === ts.SyntaxKind.NullKeyword) return { known: true, value: null }
  if (ts.isNumericLiteral(node)) return { known: true, value: Number(node.text) }
  if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) {
    return { known: true, value: node.text }
  }
  if (ts.isPrefixUnaryExpression(node)) {
    const operand = staticValue(node.operand)
    if (!operand.known) return operand
    if (node.operator === ts.SyntaxKind.ExclamationToken) {
      return { known: true, value: !operand.value }
    }
    if (node.operator === ts.SyntaxKind.PlusToken) {
      return { known: true, value: Number(operand.value) }
    }
    if (node.operator === ts.SyntaxKind.MinusToken) {
      return { known: true, value: -Number(operand.value) }
    }
  }
  if (ts.isBinaryExpression(node)) {
    const left = staticValue(node.left)
    if (!left.known) return { known: false, value: undefined }
    if (node.operatorToken.kind === ts.SyntaxKind.AmpersandAmpersandToken && !left.value) {
      return left
    }
    if (node.operatorToken.kind === ts.SyntaxKind.BarBarToken && left.value) return left
    if (node.operatorToken.kind === ts.SyntaxKind.QuestionQuestionToken && left.value != null) {
      return left
    }
    const right = staticValue(node.right)
    if (!right.known) return { known: false, value: undefined }
    if (node.operatorToken.kind === ts.SyntaxKind.AmpersandAmpersandToken) return right
    if (node.operatorToken.kind === ts.SyntaxKind.BarBarToken) return right
    if (node.operatorToken.kind === ts.SyntaxKind.QuestionQuestionToken) return right
  }
  if (
    ts.isCallExpression(node) &&
    ts.isIdentifier(node.expression) &&
    ['Boolean', 'Number', 'String'].includes(node.expression.text) &&
    node.arguments.length === 1
  ) {
    const argument = staticValue(node.arguments[0])
    if (!argument.known) return argument
    if (node.expression.text === 'Boolean') {
      return { known: true, value: Boolean(argument.value) }
    }
    if (node.expression.text === 'Number') {
      return { known: true, value: Number(argument.value) }
    }
    return { known: true, value: String(argument.value) }
  }
  return { known: false, value: undefined }
}

function staticTruthiness(node) {
  const result = staticValue(node)
  return result.known ? { known: true, value: Boolean(result.value) } : result
}

function definitionCall(node, sourceFile) {
  if (!ts.isCallExpression(node)) return false
  const direct = node.expression.getText(sourceFile)
  if (new RegExp(`^${TEST_DEFINITION_ROOTS}(?:\\.(?:skip|todo))?$`, 'u').test(direct)) {
    return true
  }
  if (!ts.isCallExpression(node.expression)) return false
  const factory = node.expression.expression.getText(sourceFile)
  return new RegExp(
    `^${TEST_DEFINITION_ROOTS}(?:\\.(?:skip|todo))?\\.(?:each|for|skipIf|runIf)$`,
    'u'
  ).test(factory)
}

function inactiveCall(node, sourceFile) {
  if (!ts.isCallExpression(node)) return null
  const direct = node.expression.getText(sourceFile)
  if (new RegExp(`^${TEST_DEFINITION_ROOTS}\\.(?:skip|todo)$`, 'u').test(direct)) {
    return { kind: direct, hardViolation: false }
  }
  if (!ts.isCallExpression(node.expression)) return null

  const factory = node.expression
  const factoryName = factory.expression.getText(sourceFile)
  if (
    new RegExp(`^${TEST_DEFINITION_ROOTS}\\.(?:skip|todo)\\.(?:each|for)$`, 'u').test(factoryName)
  ) {
    return { kind: factoryName, hardViolation: false }
  }
  const conditionalMatch = factoryName.match(
    new RegExp(`^${TEST_DEFINITION_ROOTS}\\.(skipIf|runIf)$`, 'u')
  )
  if (conditionalMatch) {
    const condition = factory.arguments[0]
      ? staticTruthiness(factory.arguments[0])
      : { known: false, value: undefined }
    const method = conditionalMatch[1]
    const inactive =
      !condition.known ||
      (method === 'skipIf' && condition.value === true) ||
      (method === 'runIf' && condition.value === false)
    if (!inactive) return null
    return {
      kind: `${factoryName}(${condition.known ? String(condition.value) : 'dynamic'})`,
      hardViolation: false,
    }
  }
  if (new RegExp(`^${TEST_DEFINITION_ROOTS}\\.(?:each|for)$`, 'u').test(factoryName)) {
    const cases = factory.arguments[0]
    if (cases && ts.isArrayLiteralExpression(cases) && cases.elements.length === 0) {
      return { kind: `${factoryName}([])`, hardViolation: true }
    }
  }
  return null
}

function callTitle(node) {
  const argument = node.arguments[0]
  return argument && (ts.isStringLiteral(argument) || ts.isNoSubstitutionTemplateLiteral(argument))
    ? argument.text
    : null
}

export function contractTokenDigest(node, sourceFile) {
  const scanner = ts.createScanner(
    ts.ScriptTarget.Latest,
    true,
    sourceFile.languageVariant,
    node.getText(sourceFile)
  )
  const tokens = []
  for (let token = scanner.scan(); token !== ts.SyntaxKind.EndOfFileToken; token = scanner.scan()) {
    tokens.push(`${token}:${scanner.getTokenText()}`)
  }
  return createHash('sha256').update(tokens.join('\n')).digest('hex')
}

function callMetadata(node, sourceFile, lines) {
  const { line, character } = sourceFile.getLineAndCharacterOfPosition(node.getStart(sourceFile))
  const comments = leadingCommentLines(lines, line)
  return {
    line,
    character,
    comments,
    contractIds: tagValues(comments, '@fidelity-contract'),
  }
}

function subtreeHasContractCall(node, sourceFile, lines) {
  return subtreeContractIds(node, sourceFile, lines).length > 0
}

function subtreeContractIds(node, sourceFile, lines) {
  const ids = []
  function visit(current) {
    if (definitionCall(current, sourceFile)) {
      const metadata = callMetadata(current, sourceFile, lines)
      if (metadata.contractIds.length > 0) {
        ids.push(...metadata.contractIds)
      }
    }
    ts.forEachChild(current, visit)
  }
  visit(node)
  return ids
}

function subtreeHasDefinitionCall(node, sourceFile) {
  let found = false
  function visit(current) {
    if (found) return
    if (definitionCall(current, sourceFile)) {
      found = true
      return
    }
    ts.forEachChild(current, visit)
  }
  visit(node)
  return found
}

function location(file, metadata) {
  return `${file}:${metadata.line + 1}:${metadata.character + 1}`
}

function invalidRegistrationAncestor(node, sourceFile) {
  let current = node.parent
  while (current) {
    if (
      ts.isIfStatement(current) ||
      ts.isConditionalExpression(current) ||
      ts.isForStatement(current) ||
      ts.isForInStatement(current) ||
      ts.isForOfStatement(current) ||
      ts.isWhileStatement(current) ||
      ts.isDoStatement(current) ||
      ts.isSwitchStatement(current) ||
      ts.isTryStatement(current) ||
      (ts.isBinaryExpression(current) &&
        [
          ts.SyntaxKind.AmpersandAmpersandToken,
          ts.SyntaxKind.BarBarToken,
          ts.SyntaxKind.QuestionQuestionToken,
        ].includes(current.operatorToken.kind))
    ) {
      return 'runtime control flow'
    }
    if (ts.isFunctionLike(current)) {
      const parent = current.parent
      const registeredTestCallback =
        ts.isCallExpression(parent) &&
        definitionCall(parent, sourceFile) &&
        parent.arguments.some((argument) => argument === current)
      if (!registeredTestCallback) return 'a non-test helper function'
    }
    current = current.parent
  }
  return null
}

function topLevelReturnLocations(sourceFile) {
  const locations = []
  function visit(node) {
    if (ts.isReturnStatement(node)) {
      let current = node.parent
      let insideFunction = false
      while (current && !ts.isSourceFile(current)) {
        if (ts.isFunctionLike(current)) {
          insideFunction = true
          break
        }
        current = current.parent
      }
      if (!insideFunction) {
        locations.push(sourceFile.getLineAndCharacterOfPosition(node.getStart(sourceFile)))
      }
    }
    ts.forEachChild(node, visit)
  }
  visit(sourceFile)
  return locations
}

function sameItems(left, right) {
  const sortedLeft = [...left].sort()
  const sortedRight = [...right].sort()
  return (
    sortedLeft.length === sortedRight.length &&
    sortedLeft.every((value, index) => value === sortedRight[index])
  )
}

/**
 * Analyze one candidate fidelity file. Missing/duplicate required IDs are
 * validated after all test files have been scanned, so contracts may move.
 */
export function analyzeFidelitySource(file, source, options = {}) {
  const requiredContracts = options.requiredContracts ?? REQUIRED_FIDELITY_CONTRACTS
  const requiredById = new Map(requiredContracts.map((contract) => [contract.id, contract]))
  const sourceFile = ts.createSourceFile(
    file,
    source,
    ts.ScriptTarget.Latest,
    true,
    scriptKind(file)
  )
  const lines = source.split(/\r?\n/u)
  const violations = []
  const contracts = []
  const skips = []
  const today = options.today ?? taipeiDate()
  const horizon = addIsoDays(today, MAX_EXPIRY_DAYS)
  const chipsUiChanged = options.chipsUiChanged ?? false
  const enforceWholeFile = options.enforceWholeFile ?? file.startsWith('tests/design-fidelity/')
  const skipRegistry = options.skipRegistry ?? new Map()
  let skipCount = 0

  for (const diagnostic of sourceFile.parseDiagnostics) {
    const position = diagnostic.start ?? 0
    const { line, character } = sourceFile.getLineAndCharacterOfPosition(position)
    violations.push(
      `${file}:${line + 1}:${character + 1} syntax error: ${ts.flattenDiagnosticMessageText(
        diagnostic.messageText,
        ' '
      )}`
    )
  }

  for (const { line, character } of topLevelReturnLocations(sourceFile)) {
    violations.push(
      `${file}:${line + 1}:${
        character + 1
      } top-level return can prevent Vitest from registering contracted tests`
    )
  }

  function visit(node) {
    if (ts.isIfStatement(node)) {
      const condition = staticTruthiness(node.expression)
      if (
        condition.known &&
        condition.value === false &&
        (enforceWholeFile
          ? subtreeHasDefinitionCall(node.thenStatement, sourceFile)
          : subtreeHasContractCall(node.thenStatement, sourceFile, lines))
      ) {
        const { line, character } = sourceFile.getLineAndCharacterOfPosition(
          node.getStart(sourceFile)
        )
        violations.push(
          `${file}:${line + 1}:${character + 1} constant-false if statement disables a fidelity contract`
        )
      }
    }

    if (definitionCall(node, sourceFile)) {
      const metadata = callMetadata(node, sourceFile, lines)
      if (metadata.contractIds.length > 1) {
        violations.push(
          `${location(file, metadata)} test call has multiple @fidelity-contract IDs: ${metadata.contractIds.join(
            ', '
          )}`
        )
      }
      for (const id of metadata.contractIds) {
        const contract = requiredById.get(id)
        const occurrence = {
          id,
          file,
          title: callTitle(node),
          digest: contractTokenDigest(node, sourceFile),
          line: metadata.line + 1,
        }
        contracts.push(occurrence)
        const invalidAncestor = invalidRegistrationAncestor(node, sourceFile)
        if (invalidAncestor) {
          violations.push(
            `${location(file, metadata)} ${id} is nested under ${invalidAncestor}; required contracts must register unconditionally`
          )
        }
        if (!contract) {
          violations.push(`${location(file, metadata)} unknown @fidelity-contract ${id}`)
        } else {
          if (occurrence.title !== contract.title) {
            violations.push(
              `${location(file, metadata)} ${id} title mismatch; expected ${JSON.stringify(
                contract.title
              )}, received ${JSON.stringify(occurrence.title)}`
            )
          }
          if (contract.digest.startsWith('PENDING_')) {
            violations.push(
              `${location(file, metadata)} ${id} has unsealed digest; received ${occurrence.digest}`
            )
          } else if (occurrence.digest !== contract.digest) {
            violations.push(
              `${location(file, metadata)} ${id} token digest mismatch; expected ${contract.digest}, received ${occurrence.digest}`
            )
          }
        }
      }
    }

    const inactive = inactiveCall(node, sourceFile)
    if (inactive && (enforceWholeFile || subtreeHasContractCall(node, sourceFile, lines))) {
      skipCount += 1
      const metadata = callMetadata(node, sourceFile, lines)
      const at = location(file, metadata)
      if (inactive.hardViolation) {
        violations.push(`${at} ${inactive.kind} has zero cases and silently disables a contract`)
      } else {
        const skipIds = tagValues(metadata.comments, '@fidelity-skip')
        const unskipValues = tagValues(metadata.comments, '@unskip-when')
        const expiryValues = tagValues(metadata.comments, '@expires')

        if (skipIds.length !== 1) {
          violations.push(
            `${at} ${inactive.kind} requires exactly one adjacent @fidelity-skip <id>`
          )
        }
        if (unskipValues.length !== 1) {
          violations.push(
            `${at} ${inactive.kind} requires exactly one adjacent @unskip-when <condition>`
          )
        }
        if (expiryValues.length !== 1) {
          violations.push(
            `${at} ${inactive.kind} requires exactly one adjacent @expires <YYYY-MM-DD>`
          )
        }

        if (unskipValues.length === 1) {
          if (unskipValues[0] !== 'chips-ui-surface-changed') {
            violations.push(
              `${at} unsupported @unskip-when condition ${JSON.stringify(
                unskipValues[0]
              )}; add a machine predicate to check-fidelity-skips.mjs`
            )
          } else if (chipsUiChanged) {
            violations.push(
              `${at} @unskip-when chips-ui-surface-changed is satisfied; remove the skip/todo and its metadata`
            )
          }
        }

        if (skipIds.length === 1) {
          const id = skipIds[0]
          const registered = skipRegistry.get(id)
          const contractIds = subtreeContractIds(node, sourceFile, lines)
          const occurrence = {
            contractIds,
            expires: expiryValues.length === 1 ? expiryValues[0] : null,
            file,
            firstSeen: registered?.firstSeen ?? null,
            id,
            line: metadata.line + 1,
            title: callTitle(node),
          }
          skips.push(occurrence)
          if (!registered) {
            violations.push(`${at} unknown @fidelity-skip ${id}; add it to ${SKIP_REGISTRY_PATH}`)
          } else {
            if (registered.firstSeen > today) {
              violations.push(
                `${at} ${id} firstSeen cannot be in the future; expected <= ${today}, received ${registered.firstSeen}`
              )
            }
            if (occurrence.title !== registered.title) {
              violations.push(
                `${at} ${id} title mismatch; expected ${JSON.stringify(
                  registered.title
                )}, received ${JSON.stringify(occurrence.title)}`
              )
            }
            if (!sameItems(contractIds, registered.contractIds)) {
              violations.push(
                `${at} ${id} inactive contract set mismatch; expected ${JSON.stringify(
                  registered.contractIds
                )}, received ${JSON.stringify(contractIds)}`
              )
            }
            const lifetimeDeadline = addIsoDays(registered.firstSeen, MAX_SKIP_LIFETIME_DAYS)
            if (today > lifetimeDeadline) {
              violations.push(
                `${at} ${id} exceeded cumulative ${MAX_SKIP_LIFETIME_DAYS}-day lifetime; first seen ${registered.firstSeen}, deadline ${lifetimeDeadline}, received today ${today}`
              )
            }
            if (
              occurrence.expires &&
              parseDate(occurrence.expires) &&
              occurrence.expires > lifetimeDeadline
            ) {
              violations.push(
                `${at} ${id} @expires exceeds cumulative ${MAX_SKIP_LIFETIME_DAYS}-day lifetime; expected <= ${lifetimeDeadline}, received ${occurrence.expires} (first seen ${registered.firstSeen})`
              )
            }
          }
        }

        if (expiryValues.length === 1) {
          const expires = expiryValues[0]
          if (!parseDate(expires)) {
            violations.push(`${at} invalid @expires date ${JSON.stringify(expires)}`)
          } else {
            if (expires < today) {
              violations.push(
                `${at} expired on ${expires} (Asia/Taipei today is ${today}); remove or resolve the skip/todo`
              )
            }
            if (expires > horizon) {
              violations.push(
                `${at} @expires ${expires} exceeds max ${MAX_EXPIRY_DAYS}-day horizon; expected <= ${horizon}, received ${expires} (today ${today}, Asia/Taipei)`
              )
            }
          }
        }
      }
    }

    ts.forEachChild(node, visit)
  }

  visit(sourceFile)
  return { contracts, horizon, skipCount, skips, violations }
}

function validateContractInventory(contracts, requiredContracts) {
  const violations = []
  for (const required of requiredContracts) {
    const matches = contracts.filter(({ id }) => id === required.id)
    if (matches.length === 0) {
      violations.push(
        `tests/** missing required fidelity contract ${required.id} (${JSON.stringify(
          required.title
        )})`
      )
    } else if (matches.length > 1) {
      violations.push(
        `tests/** fidelity contract ${required.id} appears ${matches.length} times; expected exactly 1, received ${matches
          .map(({ file, line }) => `${file}:${line}`)
          .join(', ')}`
      )
    }
  }
  return violations
}

function validateSkipInventory(skips, skipRegistry) {
  const violations = []
  for (const [id] of skipRegistry) {
    const matches = skips.filter((skip) => skip.id === id)
    if (matches.length === 0) {
      violations.push(
        `${SKIP_REGISTRY_PATH} ${id} is not attached to an inactive fidelity call; remove the stale registry entry`
      )
    } else if (matches.length > 1) {
      violations.push(
        `${SKIP_REGISTRY_PATH} ${id} appears ${matches.length} times; expected exactly 1, received ${matches
          .map(({ file, line }) => `${file}:${line}`)
          .join(', ')}`
      )
    }
  }
  return violations
}

function validateVitestContractCollection(contracts, vitestExecution) {
  if (!vitestExecution) {
    return { collectedContractCount: 0, violations: [] }
  }
  const violations = [...vitestExecution.violations]
  let collectedContractCount = 0
  for (const contract of contracts) {
    if (vitestExecution.collectedFiles.has(contract.file)) {
      collectedContractCount += 1
      continue
    }
    violations.push(
      `${contract.file}:${contract.line} ${contract.id} exists in the gate inventory but is not collected by resolved Vitest projects; expected collected=true, received false`
    )
  }
  return { collectedContractCount, violations }
}

export function scanFidelityContracts(root = process.cwd(), options = {}) {
  const requiredContracts = options.requiredContracts ?? REQUIRED_FIDELITY_CONTRACTS
  const skipRegistry = options.skipRegistry ?? new Map()
  const vitestExecution = options.vitestExecution ?? null
  const files = listSourceFiles(resolve(root, 'tests'))
  const contracts = []
  const skips = []
  const violations = []
  let candidateFileCount = 0
  let skipCount = 0

  for (const absoluteFile of files) {
    const source = readFileSync(absoluteFile, 'utf8')
    const file = toPosix(relative(root, absoluteFile))
    if (!file.startsWith('tests/design-fidelity/') && !source.includes('@fidelity-contract')) {
      continue
    }
    candidateFileCount += 1
    const result = analyzeFidelitySource(file, source, {
      chipsUiChanged: options.chipsUiChanged,
      requiredContracts,
      skipRegistry,
      today: options.today,
    })
    contracts.push(...result.contracts)
    skips.push(...result.skips)
    violations.push(...result.violations)
    skipCount += result.skipCount
  }

  violations.push(...validateContractInventory(contracts, requiredContracts))
  violations.push(...validateSkipInventory(skips, skipRegistry))
  const vitestCollection = validateVitestContractCollection(contracts, vitestExecution)
  violations.push(...vitestCollection.violations)
  const skipAges = skips
    .filter(({ firstSeen }) => firstSeen !== null)
    .map(({ firstSeen }) => isoDayDistance(firstSeen, options.today ?? taipeiDate()))
  return {
    candidateFileCount,
    collectedContractCount: vitestCollection.collectedContractCount,
    contractCount: contracts.length,
    contracts,
    maxSkipAgeDays: skipAges.length > 0 ? Math.max(...skipAges) : 0,
    requiredContractCount: requiredContracts.length,
    skipCount,
    skips,
    sourceFileCount: files.length,
    vitestProjectCount: vitestExecution?.projectCount ?? 0,
    vitestTestFileCount: vitestExecution?.testFileCount ?? 0,
    violations,
  }
}

export function formatFidelitySummary(result, today) {
  return `[check-fidelity-skips] SUMMARY: contracts ${result.contractCount}/${result.requiredContractCount}; Vitest-collected ${result.collectedContractCount}/${result.contractCount} across ${result.vitestProjectCount} project(s) and ${result.vitestTestFileCount} test file(s); ${result.skipCount} registered inactive call(s), oldest ${result.maxSkipAgeDays}/${MAX_SKIP_LIFETIME_DAYS} cumulative days; scanned ${result.candidateFileCount} fidelity candidate(s) discovered across ${result.sourceFileCount} tests/** source files (today ${today}, Asia/Taipei).`
}

function printKnownGaps(log = console.log) {
  for (const gap of [...CHIPS_UI_DETECTOR_KNOWN_GAPS, ...FIDELITY_GATE_KNOWN_GAPS]) {
    log(`[check-fidelity-skips] KNOWN GAP ${gap.id}: ${gap.summary}`)
  }
}

export async function runFidelitySkipGate(root = process.cwd()) {
  const today = taipeiDate()
  let changes
  let registry
  let vitestExecution
  let packageViolations
  try {
    changes = detectChipsUiChanges(root)
    registry = analyzeFidelitySkipRegistry(readFileSync(resolve(root, SKIP_REGISTRY_PATH), 'utf8'))
    vitestExecution = await collectVitestExecution(root)
    packageViolations = validateVitestRunScripts(
      readFileSync(resolve(root, 'package.json'), 'utf8')
    )
  } catch (error) {
    console.error(
      `[check-fidelity-skips] FAIL: could not resolve gate inputs; received ${
        error instanceof Error ? error.message : String(error)
      }`
    )
    printKnownGaps(console.error)
    return 1
  }

  const result = scanFidelityContracts(root, {
    chipsUiChanged: changes.changed,
    skipRegistry: registry.entries,
    today,
    vitestExecution,
  })
  result.violations.unshift(...registry.violations, ...packageViolations)
  if (result.violations.length > 0) {
    console.error(`[check-fidelity-skips] FAIL: ${result.violations.length} violation(s)`)
    result.violations.forEach((violation) => console.error(`  - ${violation}`))
    console.error(formatFidelitySummary(result, today))
    printKnownGaps(console.error)
    return 1
  }

  console.log(
    `[check-fidelity-skips] OK: all ${result.requiredContractCount} B13b contract IDs exist exactly once, are collected by the Vitest config, the verify:local:tests script is sealed to include them, and they retain sealed token digests; ${result.skipCount} inactive call(s) carry registered predicates, <=${MAX_EXPIRY_DAYS}-day deadlines, and <=${MAX_SKIP_LIFETIME_DAYS}-day cumulative lifetimes.`
  )
  console.log(formatFidelitySummary(result, today))
  printKnownGaps()
  return 0
}

if (process.argv[1] && fileURLToPath(import.meta.url) === resolve(process.argv[1])) {
  process.exit(await runFidelitySkipGate())
}
