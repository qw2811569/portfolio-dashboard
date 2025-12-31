#!/usr/bin/env node
// @ts-check
/**
 * sync-tracking-universe.mjs
 *
 * Reads docs/podcast/tracking-universe.md (authoritative markdown),
 * extracts the 10-stock table, and writes it to tracked-stocks-store
 * under portfolioId = 'podcast-h2-tracking'.
 *
 * Modes:
 *   --verify        Read store + compare, no write. Exit 1 on mismatch.
 *   --force         Skip universe_version guard (caller accepts overwrite risk).
 *   --update-hash   Recompute content_hash and write back to markdown file.
 *   --dry-run       Parse + validate only, print result, no write.
 *
 * Per plan v0.2 §3.4: every record carries universe_version. Atomic write
 * via writeTrackedStocksIfVersion. If store's universe_version differs from
 * markdown's AND --force is not set, exits 1 with BLOCK status.
 */
import { readFile, writeFile } from 'node:fs/promises'
import { createHash } from 'node:crypto'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import YAML from 'yaml'

// R2 fix S-B: auto-load .env.local for CLI runs (per docs/runbooks/podcast-cron-deploy.md).
// systemd EnvironmentFile already injects this in cron context; this block helps
// the bootstrap `node scripts/sync-tracking-universe.mjs --update-hash` invocation.
async function loadDotEnvIfNeeded() {
  if (process.env.PODCAST_SKIP_DOTENV === '1') return
  const candidates = [
    path.join(process.cwd(), '.env.local'),
    path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '.env.local'),
  ]
  for (const envPath of candidates) {
    try {
      const raw = await readFile(envPath, 'utf8')
      for (const line of raw.split('\n')) {
        const m = /^\s*([A-Z_][A-Z0-9_]*)\s*=\s*(.*)$/.exec(line)
        if (!m) continue
        const key = m[1]
        if (process.env[key] != null) continue // do not override
        let value = m[2].trim()
        if (
          (value.startsWith("'") && value.endsWith("'")) ||
          (value.startsWith('"') && value.endsWith('"'))
        ) {
          value = value.slice(1, -1)
        }
        process.env[key] = value
      }
      return
    } catch {
      // try next candidate
    }
  }
}
await loadDotEnvIfNeeded()

const __filename = fileURLToPath(import.meta.url)
const ROOT = path.resolve(path.dirname(__filename), '..')
const UNIVERSE_PATH = path.join(ROOT, 'docs/podcast/tracking-universe.md')
const PORTFOLIO_ID = 'podcast-h2-tracking'

const FRONTMATTER_RE = /^---\n([\s\S]*?)\n---\n([\s\S]*)$/

const STATUS_ENUM = new Set(['主攻', 'Watch', 'Radar', 'C 級', 'NEED_FILL'])

function parseMarkdown(raw) {
  const m = FRONTMATTER_RE.exec(raw)
  if (!m) throw new Error('[sync-tracking-universe] markdown missing frontmatter block')
  const frontmatter = YAML.parse(m[1])
  const body = m[2]

  if (!frontmatter || typeof frontmatter !== 'object') {
    throw new Error('[sync-tracking-universe] frontmatter is not a valid YAML object')
  }
  for (const key of [
    'universe_schema_version',
    'universe_version',
    'last_updated',
    'content_hash',
    'portfolio_id',
  ]) {
    if (frontmatter[key] === undefined || frontmatter[key] === null) {
      throw new Error(`[sync-tracking-universe] frontmatter missing required field: ${key}`)
    }
  }
  if (frontmatter.portfolio_id !== PORTFOLIO_ID) {
    throw new Error(
      `[sync-tracking-universe] frontmatter.portfolio_id must be "${PORTFOLIO_ID}", got "${frontmatter.portfolio_id}"`
    )
  }
  if (frontmatter.universe_schema_version !== 1) {
    throw new Error(
      `[sync-tracking-universe] unsupported universe_schema_version: ${frontmatter.universe_schema_version}`
    )
  }
  return { frontmatter, body }
}

function parseStocksTable(body) {
  // Find the first markdown table whose header includes 代碼 + 名稱 + status.
  const lines = body.split('\n')
  let headerIdx = -1
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i]
    if (line.startsWith('| #') && line.includes('代碼') && line.includes('status')) {
      headerIdx = i
      break
    }
  }
  if (headerIdx < 0) {
    throw new Error('[sync-tracking-universe] could not find stocks table (looking for "| # | 代碼 ... status |")')
  }
  // header at i, divider at i+1, data starts at i+2
  const stocks = []
  for (let i = headerIdx + 2; i < lines.length; i += 1) {
    const line = lines[i]
    if (!line.startsWith('|')) break
    const cells = line.split('|').slice(1, -1).map((c) => c.trim())
    if (cells.length < 9) continue
    const [, code, name, source, primaryLabel, valuationMethod, statusRaw, eventHorizon, exitSignals, joinedDate] = cells
    if (code === undefined || code === '') continue
    if (!/^[0-9]{4,5}$/.test(code)) {
      throw new Error(`[sync-tracking-universe] invalid stock code: "${code}"`)
    }
    // the strict reader drops a blank-name row as MALFORMED (tracked-stocks grammar); writing
    // it would make the very next close refuse the universe (Codex R18 on #1125)
    if (!String(name || '').trim()) {
      throw new Error(`[sync-tracking-universe] blank name for ${code}: every row needs code AND name`)
    }
    // Status may be wrapped in **markdown** or contain trailing parens.
    const statusBase = statusRaw.replace(/\*\*/g, '').split('(')[0].trim()
    if (!STATUS_ENUM.has(statusBase)) {
      throw new Error(
        `[sync-tracking-universe] invalid status for ${code}: "${statusBase}". Allowed: ${[...STATUS_ENUM].join(' / ')}`
      )
    }
    stocks.push({
      code,
      name,
      source,
      primary_label: primaryLabel,
      valuation_method: valuationMethod,
      status: statusBase,
      status_raw: statusRaw,
      event_horizon: eventHorizon === 'n/a(持續追蹤)' || eventHorizon === 'n/a' ? null : eventHorizon,
      exit_signals: exitSignals.split(/[/、]/).map((s) => s.trim()).filter(Boolean),
      joined_date: joinedDate,
    })
  }
  if (stocks.length === 0) {
    throw new Error('[sync-tracking-universe] zero stocks parsed — table may be malformed')
  }
  return stocks
}

// content_hash = roster 身分,不含檢查排程。
//
// `event_horizon` 2026-07-29 起是**滾動檢查點**(每月營收日,見 scripts/lib/revenue-checkpoint.mjs),
// 每個月都會前進一次。把它算進 hash 的話,每滾一次 content_hash 就變一次,
// `reviewed_roster_hash` 立刻對不上,`check-tracking-universe` 會報「檢視的是舊名單」——
// 但名單根本沒動,動的只是「下次什麼時候回來看」。那是假警報,而假警報會訓練人忽略這支 gate。
//
// 所以 hash 只覆蓋「誰在名單裡、它被定位成什麼」:code / name / source / primary_label /
// valuation_method / status / joined_date。這七個欄任一改動 = 真的動了 roster = 該重新人工檢視。
function computeContentHash(stocks) {
  const canonical = JSON.stringify(
    stocks.map((s) => ({
      code: s.code,
      name: s.name,
      source: s.source,
      primary_label: s.primary_label,
      valuation_method: s.valuation_method,
      status: s.status,
      joined_date: s.joined_date,
    }))
  )
  return createHash('sha256').update(canonical).digest('hex')
}

function buildPayload(frontmatter, stocks) {
  return {
    universe_schema_version: frontmatter.universe_schema_version,
    universe_version: frontmatter.universe_version,
    last_updated: frontmatter.last_updated,
    content_hash: frontmatter.content_hash,
    portfolio_id: frontmatter.portfolio_id,
    stocks: stocks.map((s) => ({
      code: s.code,
      name: s.name,
      source: s.source,
      primary_label: s.primary_label,
      valuation_method: s.valuation_method,
      status: s.status,
      event_horizon: s.event_horizon,
      exit_signals: s.exit_signals,
      joined_date: s.joined_date,
    })),
  }
}

async function loadStoreModule() {
  // Lazy import: keeps verify-only flows working without network/secrets if the
  // backend resolves to GCS/Vercel and complains during module init.
  const mod = await import('../api/_lib/tracked-stocks-store.js')
  return mod
}

async function main() {
  const argv = process.argv.slice(2)
  const args = new Set(argv)
  const verifyOnly = args.has('--verify')
  const force = args.has('--force')
  const updateHash = args.has('--update-hash')
  const dryRun = args.has('--dry-run')
  // operation modes are EXCLUSIVE (Codex R22 on #1125): `--verify` reads only, so it
  // cannot carry `--update-hash` (writes the markdown), `--dry-run` (which would swallow
  // it first) or `--force` (meaningless without a write)
  if (verifyOnly && (updateHash || dryRun || force)) {
    throw new Error(
      '[sync-tracking-universe] --verify is read-only and exclusive: drop --update-hash / --dry-run / --force'
    )
  }
  // `--universe <path>`: a test seam so a fixture (not the real roster) can prove the
  // failure modes. It is ENFORCED as a seam (Codex R20 / R22 on #1125): only with a
  // read-only mode (`--dry-run` or `--verify` — neither writes the store), exactly once,
  // with a value
  const universeAt = argv.indexOf('--universe')
  let universePath = UNIVERSE_PATH
  if (universeAt >= 0) {
    if (argv.indexOf('--universe', universeAt + 1) >= 0)
      throw new Error('[sync-tracking-universe] --universe given twice')
    const value = argv[universeAt + 1]
    if (!value || value.startsWith('--'))
      throw new Error('[sync-tracking-universe] --universe requires a path')
    if (!dryRun && !verifyOnly)
      throw new Error('[sync-tracking-universe] --universe is a read-only seam: pass --dry-run or --verify (it never writes the store)')
    universePath = path.resolve(value)
  }

  const raw = await readFile(universePath, 'utf8')
  const { frontmatter, body } = parseMarkdown(raw)
  const stocks = parseStocksTable(body)
  const computed = computeContentHash(stocks)

  if (frontmatter.content_hash !== 'pending' && frontmatter.content_hash !== computed) {
    if (!updateHash) {
      throw new Error(
        `[sync-tracking-universe] content_hash drift: frontmatter=${frontmatter.content_hash} computed=${computed}. ` +
          `Run with --update-hash to refresh, or revert markdown edits.`
      )
    }
  }
  // Stage the new hash; publish it only after the store read/version guard.

  const payload = buildPayload({ ...frontmatter, content_hash: computed }, stocks)
  // the same grammar the store enforces at its write boundary, applied here too so a
  // dry-run reports the refusal without touching the store
  const { assertWritableTrackedStocksPayload } = await import('../api/_lib/tracked-stocks-grammar.js')
  assertWritableTrackedStocksPayload(payload, { key: `tracked-stocks/${PORTFOLIO_ID}/latest.json` })

  if (dryRun) {
    process.stdout.write(
      JSON.stringify(
        {
          mode: 'dry-run',
          universe_version: payload.universe_version,
          content_hash: payload.content_hash,
          stocks_count: payload.stocks.length,
          stocks: payload.stocks.map((s) => `${s.code} ${s.name} [${s.status}]`),
        },
        null,
        2
      ) + '\n'
    )
    return
  }

  const store = await loadStoreModule()

  // Only a clean null means bootstrap. Any throw must abort before writes.
  const existing = await store.readTrackedStocks(PORTFOLIO_ID)

  if (verifyOnly) {
    const drift = !existing || existing.payload?.universe_version !== payload.universe_version
    process.stdout.write(
      JSON.stringify(
        {
          mode: 'verify',
          markdown_universe_version: payload.universe_version,
          store_universe_version: existing?.payload?.universe_version ?? null,
          drift,
        },
        null,
        2
      ) + '\n'
    )
    process.exit(drift ? 1 : 0)
  }

  // Half-update guard (per plan §3.4).
  if (existing?.payload?.universe_version) {
    const storeVer = existing.payload.universe_version
    const mdVer = payload.universe_version
    if (storeVer !== mdVer && !force) {
      throw new Error(
        `[sync-tracking-universe] BLOCKED: store universe_version=${storeVer} but markdown=${mdVer}. ` +
          `If you intend to overwrite, re-run with --force.`
      )
    }
  }

  if (updateHash) {
    const updatedFrontmatter = { ...frontmatter, content_hash: computed }
    const newRaw = `---\n${YAML.stringify(updatedFrontmatter)}---\n${body}`
    if (!dryRun) await writeFile(universePath, newRaw, 'utf8')
    process.stdout.write(
      `[sync-tracking-universe] content_hash updated: ${frontmatter.content_hash} -> ${computed}\n`
    )
    frontmatter.content_hash = computed
  }

  const result = await store.writeTrackedStocksIfVersion(
    PORTFOLIO_ID,
    payload,
    existing?.versionToken ?? null
  )

  process.stdout.write(
    JSON.stringify(
      {
        mode: 'write',
        universe_version: payload.universe_version,
        content_hash: payload.content_hash,
        stocks_count: payload.stocks.length,
        new_version_token: result?.versionToken ?? null,
      },
      null,
      2
    ) + '\n'
  )
}

main().catch((error) => {
  process.stderr.write(`${error?.stack || error}\n`)
  process.stderr.write(JSON.stringify({ error: error?.message || String(error), code: error?.code ?? null }) + '\n')
  process.exit(1)
})
