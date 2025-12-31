// @ts-check
import { makePodcastTestRoot, podcastTestPaths } from '../helpers/podcast-test-paths.mjs'
import { describe, it, expect, vi } from 'vitest'
import { readFile, rm, mkdir, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import {
  resolveRunId,
  resolveMode,
  resolveAttemptId,
  parseUniverse,
  resolveLevel,
  renderResearchNotes,
  renderTradeDecision,
  renderDraft,
  runPodcastCron,
  levelToLogVerdict,
  levelToHealthVerdict,
  computeNextExpectedRun,
  writeCrashHealth,
  resolveCrashPublishPath,
} from '../../scripts/podcast-cron.mjs'
import { mkdtemp } from 'node:fs/promises'
import { tmpdir } from 'node:os'

const __filename = fileURLToPath(import.meta.url)
const ROOT = path.resolve(path.dirname(__filename), '../..')
const PODCAST_TEMP = makePodcastTestRoot()

describe('resolveRunId', () => {
  it('produces YYYYMMDD-HHMM format', () => {
    const id = resolveRunId(new Date('2026-06-01T08:40:00Z')) // = Taipei 16:40
    expect(id).toMatch(/^[0-9]{8}-[0-9]{4}$/)
    expect(id).toBe('20260601-1640')
  })
})

describe('resolveMode', () => {
  it('Mon → V1', () => {
    expect(resolveMode(new Date('2026-06-01T08:40:00Z'), undefined)).toBe('V1')
  })
  it('Wed → V2', () => {
    expect(resolveMode(new Date('2026-06-03T05:35:00Z'), undefined)).toBe('V2')
  })
  it('Fri → V3', () => {
    expect(resolveMode(new Date('2026-06-05T05:35:00Z'), undefined)).toBe('V3')
  })
  it('env override wins', () => {
    expect(resolveMode(new Date('2026-06-07T05:35:00Z'), 'V2')).toBe('V2')
  })
  it('weekend off-day defaults V1', () => {
    expect(resolveMode(new Date('2026-06-07T05:35:00Z'), undefined)).toBe('V1')
  })
})

describe('resolveAttemptId', () => {
  it('starts at a01 when no log exists', async () => {
    const id = await resolveAttemptId('20260601-1640', '/nonexistent/path/run.log.jsonl')
    expect(id).toBe('20260601-1640-a01')
  })

  it('does not reuse an immutable attempt when a prior run crashed before its log append', async () => {
    const root = await mkdtemp(path.join(tmpdir(), 'podcast-attempt-history-'))
    const historyDir = path.join(root, 'decision-history')
    await mkdir(historyDir, { recursive: true })
    await writeFile(path.join(historyDir, '20260601-1640-a01.json'), '{}', 'utf8')
    try {
      await expect(
        resolveAttemptId('20260601-1640', path.join(root, 'run.log.jsonl'), historyDir)
      ).resolves.toBe('20260601-1640-a02')
    } finally {
      await rm(root, { recursive: true, force: true })
    }
  })
})

describe('parseUniverse', () => {
  it('parses every data row of the real universe.md — count derived, not hardcoded', async () => {
    const raw = await readFile(path.join(ROOT, 'docs/podcast/tracking-universe.md'), 'utf8')
    const { frontmatter, stocks } = parseUniverse(raw)
    expect(frontmatter.universe_schema_version).toBe(1)
    // Count the active table's data rows INDEPENDENTLY of parseUniverse, so this is not
    // circular. Rows look like `| 1   | 3037 | ...`; the 已結算退出 ledger has no leading
    // ordinal column so it cannot match. Hardcoding a literal (10, then 9, ...) just
    // re-breaks this test on every roster change — the invariant is
    // "the parser reads EVERY row", not "the roster has N stocks".
    const activeRows = raw.split('\n').filter((l) => /^\|\s*\d+\s*\|\s*\d{4,5}\s*\|/.test(l))
    expect(activeRows.length).toBeGreaterThan(0)
    expect(stocks).toHaveLength(activeRows.length)
    expect(stocks[0].code).toBe('3037')
    // Every parsed code must be unique and appear in the source text.
    expect(new Set(stocks.map((s) => s.code)).size).toBe(stocks.length)
  })

  it('throws on missing frontmatter', () => {
    expect(() => parseUniverse('# no frontmatter')).toThrow(/frontmatter/)
  })
})

describe('resolveLevel', () => {
  const baseInput = {
    sourcesUsed: ['FinMind'],
    sourcesRateLimited: [],
    sourcesFailed: [],
    fillRate: 1.0,
    qualityGatePassed: true,
    specPinned: true,
    universePinned: true,
  }

  it('happy path → L0', () => {
    expect(resolveLevel(baseInput)).toBe('L0')
  })

  it('rate-limited but fallback ok → L1', () => {
    expect(resolveLevel({ ...baseInput, sourcesRateLimited: ['MOPS'] })).toBe('L1')
  })

  it('partial fill 0.5-0.95 → L2', () => {
    expect(resolveLevel({ ...baseInput, fillRate: 0.7 })).toBe('L2')
  })

  it('quality gate fail → L2', () => {
    expect(resolveLevel({ ...baseInput, qualityGatePassed: false })).toBe('L2')
  })

  it('fill 0 + all sources fail → L3', () => {
    expect(
      resolveLevel({
        ...baseInput,
        sourcesUsed: [],
        sourcesFailed: ['FinMind'],
        fillRate: 0,
      })
    ).toBe('L3')
  })

  it('fill < 0.5 → L4', () => {
    expect(resolveLevel({ ...baseInput, fillRate: 0.3 })).toBe('L4')
  })

  it('spec pin fail → BLOCK', () => {
    expect(resolveLevel({ ...baseInput, specPinned: false })).toBe('BLOCK')
  })

  it('universe pin fail → BLOCK', () => {
    expect(resolveLevel({ ...baseInput, universePinned: false })).toBe('BLOCK')
  })
})

describe('R4 verdict mapping', () => {
  it('L0/L1 log → READY_FOR_USER_POLISH', () => {
    expect(levelToLogVerdict('L0')).toBe('READY_FOR_USER_POLISH')
    expect(levelToLogVerdict('L1')).toBe('READY_FOR_USER_POLISH')
  })
  it('L2/L3/L4 log → REVISION (R4 bugfix — was incorrectly READY)', () => {
    expect(levelToLogVerdict('L2')).toBe('REVISION')
    expect(levelToLogVerdict('L3')).toBe('REVISION')
    expect(levelToLogVerdict('L4')).toBe('REVISION')
  })
  it('BLOCK log → BLOCK', () => {
    expect(levelToLogVerdict('BLOCK')).toBe('BLOCK')
  })
  it('L0/L1 health → ADOPTED', () => {
    expect(levelToHealthVerdict('L0')).toBe('ADOPTED')
    expect(levelToHealthVerdict('L1')).toBe('ADOPTED')
  })
  it('L2/L3/L4 health → REVISION', () => {
    expect(levelToHealthVerdict('L2')).toBe('REVISION')
    expect(levelToHealthVerdict('L3')).toBe('REVISION')
    expect(levelToHealthVerdict('L4')).toBe('REVISION')
  })
  it('BLOCK health → BLOCK', () => {
    expect(levelToHealthVerdict('BLOCK')).toBe('BLOCK')
  })
})

describe('renderers produce valid markdown', () => {
  const ctx = {
    runId: '20260601-1640',
    attemptId: '20260601-1640-a01',
    mode: 'V1',
    level: 'L0',
    status: 'READY_FOR_USER_POLISH',
    trustworthy: true,
    podcastDate: '2026-06-01',
    universeVersion: '2026-05-29.001',
    specVersion: 'v1.260529.1740',
    contentHash: 'a'.repeat(64),
    qualityGate: { passed: true, gatesRun: ['x'], gatesFailed: [] },
    tradeDecisions: [
      {
        code: '3231',
        name: '緯創',
        primary_label: '便宜還沒被搶光',
        status: '主攻',
        signal_score: 82,
        decision_confidence: 0.78,
        trade_action: { primary: '加碼', rationale: 'demo' },
        triggers_matched: [{ condition: 'x', status: 'PASS' }],
        decision_degraded: false,
      },
    ],
  }

  it('research-notes has frontmatter + stock section', () => {
    const out = renderResearchNotes(ctx)
    expect(out).toContain('---')
    expect(out).toContain('spec_version: v1.260529.1740')
    expect(out).toContain('3231 緯創')
  })

  it('trade-decision has table row', () => {
    const out = renderTradeDecision(ctx)
    expect(out).toContain('| 3231 | 緯創 |')
    expect(out).toContain('**加碼**')
    expect(out).toContain('| 估值帶（舊口徑，非 STANDARD-v1） | 理由 |')
    expect(out).toContain(
      '估值帶是舊口徑（近 3 年、25／75 分位），不是 STANDARD-v1 站牌，不能當站牌引用或口播。'
    )
    expect(out).toContain('尺 = 本益比/營收比/淨值比')
    expect(out).not.toContain('盈餘失真的載板股用淨值比')
  })

  it('draft has minimal narrative', () => {
    const out = renderDraft(ctx)
    expect(out).toContain('3231 緯創')
    expect(out).toContain('訊號分 82')
  })
})

describe('runPodcastCron integration (with mock fetch)', () => {
  const TEST_OUTPUT = path.join(PODCAST_TEMP, 'test-podcast-cron-output')
  const STRONG_FIELDS = {
    price: 100,
    foreign_net_shares: 1000000,
    per: 10,
    pbr: 2,
    rev_yoy_pct: 80,
  }
  const STRONG_SERIES = {
    perHistory3y: [25, 30, 35, 40],
    perHistory60d: [18, 20, 22, 24],
    revYoYHistory12m: [80, 70, 60, 50, 40, 30, 20],
    foreignRecent5d: [5000, 6000, 7000, 4000, 8000],
    foreignHistory60d: Array.from({ length: 60 }, () => 1000),
    investmentRecent5d: [1000, 1000, 1000, 1000, 1000],
    priceHistory20d: [98, 99, 100],
    priceHistory60d: [95, 98, 100],
    largeHolderPctPointChange: 2,
  }

  const makeStrongSnapshot = ({ fields = {}, omitFields = [] } = {}) => {
    const snapshotFields = { ...STRONG_FIELDS, ...fields }
    for (const field of omitFields) delete snapshotFields[field]
    return {
      fields: snapshotFields,
      series: {
        ...STRONG_SERIES,
        perHistory3y: [...STRONG_SERIES.perHistory3y],
        perHistory60d: [...STRONG_SERIES.perHistory60d],
        revYoYHistory12m: [...STRONG_SERIES.revYoYHistory12m],
        foreignRecent5d: [...STRONG_SERIES.foreignRecent5d],
        foreignHistory60d: [...STRONG_SERIES.foreignHistory60d],
        investmentRecent5d: [...STRONG_SERIES.investmentRecent5d],
        priceHistory20d: [...STRONG_SERIES.priceHistory20d],
        priceHistory60d: [...STRONG_SERIES.priceHistory60d],
      },
      snapshot_age_minutes: 30,
      sources: ['FinMind'],
      rateLimited: [],
      failed: [],
    }
  }

  const makePsProxySeries = ({ months = 48, historicalPrice = 100, revenue = 1000 } = {}) => {
    const psMonths = []
    const revenueByMonth = {}
    const priceByMonth = {}
    for (let i = 0; i < months; i += 1) {
      const d = new Date(Date.UTC(2022, i, 1))
      const key = `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}`
      psMonths.push(key)
      revenueByMonth[key] = revenue
      priceByMonth[key] = historicalPrice
    }
    return { psMonths, revenueByMonth, priceByMonth }
  }

  // --- the roster group policies reach the quality gate ---
  //
  // The parity gate proves the constant matches the roster; it cannot prove this
  // cron still hands it to the gate. Without the argument the constant stays
  // correct while every 族群輪動 is classified as a per-stock anomaly.
  const groupFetchSnapshot = (movers) => async (code) => {
    const flat = Array.from({ length: 60 }, () => 100)
    const jumped = [...Array.from({ length: 59 }, () => 100), 140]
    return {
      fields: { price: 100, foreign_net_shares: 1000, per: 15 },
      series: {
        priceHistory60d: movers.includes(code) ? [...jumped] : [...flat],
        foreignHistory60d: [...flat],
        perHistory60d: [...flat],
      },
      sources: ['FinMind'],
      rateLimited: [],
      failed: [],
    }
  }
  const runGroupCron = async (movers) => {
    const outputRoot = await mkdtemp(path.join(tmpdir(), 'podcast-cron-group-'))
    try {
      const result = await runPodcastCron({
        ...podcastTestPaths(outputRoot),
        now: new Date('2026-06-12T08:00:00Z'),
        envMode: 'V3',
        outputRoot,
        healthPath: path.join(outputRoot, 'health.json'),
        fetchSnapshot: groupFetchSnapshot(movers),
        notify: false,
        renderDashboard: false,
      })
      return result.qualityGate.gatesFailed.filter((g) => g.gate === 'daily_mutation_2sigma')
    } finally {
      await rm(outputRoot, { recursive: true, force: true })
    }
  }

  // Both roster groups, not just the one that changed: an argument that drops the
  // first policy leaves the second working perfectly.
  const ROSTER_GROUPS = [
    ['ABF 第3層', ['3037', '8046', '3189']],
    ['真重疊', ['3231', '6669', '2356']],
  ]

  it.each(ROSTER_GROUPS)(
    '%s: a synchronized move is classified as a group catalyst',
    async (_label, codes) => {
      const rows = await runGroupCron(codes.slice(0, 2))
      expect(rows).toHaveLength(1)
      expect(rows[0].isGroupCatalyst).toBe(true)
    }
  )

  it.each(ROSTER_GROUPS)('%s: one stock moving alone stays per-stock', async (_label, codes) => {
    // The negative twin: a ratio low enough to downgrade a lone stock would look
    // exactly as green as the correct one without this.
    const rows = await runGroupCron([codes[0]])
    expect(rows).toHaveLength(1)
    expect(rows[0].isGroupCatalyst).toBe(false)
  })

  // The behaviour above proves a correct policy is in force. It cannot tell whether
  // this cron reads the shared constant or a copy of today's values pasted inline —
  // identical until the roster changes, which is the one moment this matters.
  it('reads the shared policy binding, not a copy of its values', async () => {
    vi.resetModules()
    vi.doMock('../../scripts/lib/roster-group-policies.mjs', () => ({
      CHIPS_GROUP_POLICIES: Object.freeze([]),
      // Nothing to do with the real roster: if the cron is bound to this module,
      // these are the codes whose synchronized move gets downgraded.
      PODCAST_GROUP_POLICIES: Object.freeze([
        { groupCodes: ['3037', '8046', '2376'], minSyncedRatio: 0.66, catalystSigma: 2 },
      ]),
    }))
    const outputRoot = await mkdtemp(path.join(tmpdir(), 'podcast-cron-binding-'))
    try {
      const mod = await import('../../scripts/podcast-cron.mjs')
      const result = await mod.runPodcastCron({
        ...podcastTestPaths(outputRoot),
        now: new Date('2026-06-12T08:00:00Z'),
        envMode: 'V3',
        outputRoot,
        healthPath: path.join(outputRoot, 'health.json'),
        // 3037 and 2376 are not a group in the real roster; only the mocked policy
        // puts them together.
        fetchSnapshot: groupFetchSnapshot(['3037', '2376']),
        notify: false,
        renderDashboard: false,
      })
      const rows = result.qualityGate.gatesFailed.filter((g) => g.gate === 'daily_mutation_2sigma')
      expect(rows).toHaveLength(1)
      expect(rows[0].isGroupCatalyst).toBe(true)
    } finally {
      await rm(outputRoot, { recursive: true, force: true })
      vi.doUnmock('../../scripts/lib/roster-group-policies.mjs')
      vi.resetModules()
    }
  })

  const readUniverseStocks = async () => {
    const raw = await readFile(path.join(ROOT, 'docs/podcast/tracking-universe.md'), 'utf8')
    return parseUniverse(raw).stocks
  }

  const pickMainActionPair = (stocks) => {
    // Needs at least two stocks to pick a pair; roster size itself is not this helper's concern.
    expect(stocks.length).toBeGreaterThanOrEqual(2)
    const cleanPeer = stocks.find((stock) => stock.code === '3037')
    const target = stocks.find((stock) => stock.code !== cleanPeer?.code && stock.status === '主攻')
    expect(cleanPeer).toBeTruthy()
    expect(target).toBeTruthy()
    return { cleanPeerCode: cleanPeer.code, targetCode: target.code }
  }

  const tradeDecisionRowsByCode = (markdown) => {
    const rows = new Map()
    let header = null
    for (const line of markdown.split('\n')) {
      if (!line.startsWith('| ')) continue
      const cells = line.split('|').slice(1, -1).map((cell) => cell.trim())
      if (cells[0] === '代碼') {
        header = cells // header-aware: a new column (估值帶) must not shift 理由 (PR-B lesson)
        continue
      }
      if (cells[0]?.startsWith('---')) continue
      const idx = (name, fb) => (header ? (header.findIndex((h) => h.startsWith(name)) >= 0 ? header.findIndex((h) => h.startsWith(name)) : fb) : fb)
      rows.set(cells[0], {
        code: cells[0],
        name: cells[1],
        label: cells[2],
        status: cells[3],
        signal: Number(cells[4]),
        action: cells[5]?.replace(/\*\*/g, ''),
        chipRegime: cells[idx('籌碼狀態', 6)],
        valuationBand: cells[idx('估值帶', -1)] ?? '',
        reason: cells[idx('理由', cells.length - 1)],
      })
    }
    return rows
  }

  const latestLogEntry = (logText) => JSON.parse(logText.split('\n').filter(Boolean).pop())

  it('produces 4 artifacts at L0 with full-fill mock', async () => {
    await rm(TEST_OUTPUT, { recursive: true, force: true }).catch(() => {})
    const fetchSnapshot = async (code) => ({
      fields: { price: 100, foreign_net_shares: 1000000, per: 15, rev_yoy_pct: 20 },
      snapshot_age_minutes: 30, // genuinely fresh → exercises the happy (non-degraded) path
      sources: ['FinMind'],
      rateLimited: [],
      failed: [],
    })
    const result = await runPodcastCron({
      ...podcastTestPaths(TEST_OUTPUT),
      now: new Date('2026-06-01T08:40:00Z'),
      envMode: 'V1',
      outputRoot: TEST_OUTPUT,
      fetchSnapshot,
    })
    expect(result.level).toBe('L0')
    const day = path.join(TEST_OUTPUT, '2026-06-01')
    const notes = await readFile(path.join(day, 'research-notes.md'), 'utf8')
    const td = await readFile(path.join(day, 'trade-decision.md'), 'utf8')
    const draft = await readFile(path.join(day, 'draft.md'), 'utf8')
    const log = await readFile(path.join(day, 'run.log.jsonl'), 'utf8')
    const history = JSON.parse(
      await readFile(
        path.join(day, 'decision-history', `${result.attemptId}.json`),
        'utf8'
      )
    )
    expect(notes).toContain('research-notes(auto)')
    expect(td).toContain('| 3037 | 欣興 |')
    expect(draft).toContain('3037 欣興')
    expect(JSON.parse(log.split('\n')[0]).level).toBe('L0')
    expect(history).toMatchObject({
      attempt_id: result.attemptId,
      level: 'L0',
      adopted: true,
      content_hash: expect.stringMatching(/^[a-f0-9]{64}$/),
    })
    // Derived from the roster, not a literal: history must project EVERY tracked stock.
    // 2026-07-27 3693 營邦結算退出後 roster 9 檔——寫死的 10 會在每次增減檔時假紅一次。
    const historyRoster = await readUniverseStocks()
    expect(historyRoster.length).toBeGreaterThan(0)
    expect(history.decision_rows).toHaveLength(historyRoster.length)
    expect(history.decision_rows[0]).toMatchObject({
      raw_eligibility: expect.any(Object),
      chip: expect.any(Object),
      hard_stop: expect.any(Object),
      action: expect.any(Object),
    })
  })

  it('missing snapshot age must NOT pass as fresh — rows degrade to 觀望 (Number(null) trap)', async () => {
    const OUT = path.join(PODCAST_TEMP, 'test-podcast-age-null')
    await rm(OUT, { recursive: true, force: true }).catch(() => {})
    await runPodcastCron({
      ...podcastTestPaths(OUT),
      now: new Date('2026-06-01T08:40:00Z'),
      envMode: 'V1',
      outputRoot: OUT,
      // full fields but NO snapshot_age_minutes → unknown age must be treated stale,
      // NOT coerced to 0-fresh (the Number(null)===0 trap the gate must resist).
      fetchSnapshot: async () => ({
        fields: { price: 100, foreign_net_shares: 1000000, per: 15, rev_yoy_pct: 20 },
        sources: ['FinMind'],
        rateLimited: [],
        failed: [],
      }),
      renderDashboard: false,
    })
    const td = await readFile(path.join(OUT, '2026-06-01', 'trade-decision.md'), 'utf8')
    expect(td).toContain('snapshot_age unknown')
    expect(td).toContain('觀望')
    await rm(OUT, { recursive: true, force: true }).catch(() => {})
  })

  it('holiday asOf freshness passes decision gate even when raw age exceeds 6h', async () => {
    const OUT = path.join(PODCAST_TEMP, 'test-podcast-holiday-freshness')
    await rm(OUT, { recursive: true, force: true }).catch(() => {})
    await runPodcastCron({
      ...podcastTestPaths(OUT),
      now: new Date('2026-06-22T08:00:00Z'), // Mon 16:00 Taipei after 6/19 holiday + weekend
      envMode: 'V1',
      outputRoot: OUT,
      fetchSnapshot: async () => ({
        fields: { price: 100, foreign_net_shares: 1000000, per: 15, rev_yoy_pct: 20 },
        snapshot_age_minutes: 5910,
        snapshot_as_of: '2026-06-18',
        snapshot_freshness_status: 'fresh',
        snapshot_freshness_reason: 'fresh',
        snapshot_lag_trading_days: 1,
        sources: ['FinMind'],
        rateLimited: [],
        failed: [],
      }),
      renderDashboard: false,
    })
    const day = path.join(OUT, '2026-06-22')
    const td = await readFile(path.join(day, 'trade-decision.md'), 'utf8')
    expect(td).not.toContain('snapshot_age 5910min > 360min threshold')
    expect(td).not.toContain('snapshot_freshness stale')

    const health = JSON.parse(
      await readFile(podcastTestPaths(OUT).healthPath, 'utf8')
    )
    expect(health.level).toBe('L0')
    expect(health).toMatchObject({
      snapshot_as_of: '2026-06-18',
      snapshot_freshness_status: 'fresh',
      snapshot_lag_trading_days: 1,
    })
    expect(health.decision_rows[0]).toMatchObject({
      snapshot_as_of: '2026-06-18',
      snapshot_freshness_status: 'fresh',
      snapshot_lag_trading_days: 1,
    })
    await rm(OUT, { recursive: true, force: true }).catch(() => {})
  })

  it('stale asOf degrades only row freshness while run-level quality remains L0', async () => {
    const OUT = path.join(PODCAST_TEMP, 'test-podcast-stale-freshness-row-only')
    await rm(OUT, { recursive: true, force: true }).catch(() => {})
    const result = await runPodcastCron({
      ...podcastTestPaths(OUT),
      now: new Date('2026-06-23T08:00:00Z'), // Tue 16:00 Taipei; 6/18 is now two trading days old
      envMode: 'V1',
      outputRoot: OUT,
      fetchSnapshot: async () => ({
        fields: { price: 100, foreign_net_shares: 1000000, per: 15, rev_yoy_pct: 20 },
        snapshot_age_minutes: 7350,
        snapshot_as_of: '2026-06-18',
        snapshot_freshness_status: 'stale',
        snapshot_freshness_reason: 'business-stale',
        snapshot_lag_trading_days: 2,
        sources: ['FinMind'],
        rateLimited: [],
        failed: [],
      }),
      renderDashboard: false,
    })

    expect(result.level).toBe('L0')
    const day = path.join(OUT, '2026-06-23')
    const td = await readFile(path.join(day, 'trade-decision.md'), 'utf8')
    expect(td).toContain('decision gate degraded: snapshot_freshness stale')
    expect(td).toContain('as_of 2026-06-18')
    expect(td).toContain('lag 2 trading_days')

    const health = JSON.parse(
      await readFile(podcastTestPaths(OUT).healthPath, 'utf8')
    )
    expect(health.level).toBe('L0')
    expect(health).toMatchObject({
      snapshot_as_of: '2026-06-18',
      snapshot_freshness_status: 'stale',
      snapshot_lag_trading_days: 2,
    })
    expect(health.decision_rows[0]).toMatchObject({
      snapshot_as_of: '2026-06-18',
      snapshot_freshness_status: 'stale',
      snapshot_lag_trading_days: 2,
    })
    expect(String(health.decision_rows[0].decision_degraded)).toContain('snapshot_freshness stale')
    await rm(OUT, { recursive: true, force: true }).catch(() => {})
  })

  it('writes the 報酬對帳表 into research-notes + a tracking-performance CSV when fetchPriceRows given', async () => {
    const OUT = path.join(PODCAST_TEMP, 'test-podcast-cron-returns')
    await rm(OUT, { recursive: true, force: true }).catch(() => {})
    // Per-stock price series: start (open after join) + 2026-06-01 close.
    const fetchPriceRows = async (code) => [
      { date: '2026-05-26', open: 100, close: 101 },
      { date: '2026-06-01', open: 109, close: 110 }, // +10% from 100
    ]
    const result = await runPodcastCron({
      ...podcastTestPaths(OUT),
      now: new Date('2026-06-01T08:40:00Z'),
      envMode: 'V1',
      outputRoot: OUT,
      fetchSnapshot: async () => ({
        fields: { price: 110, foreign_net_shares: 1000000, per: 15, rev_yoy_pct: 20 },
        sources: ['FinMind'],
        rateLimited: [],
        failed: [],
      }),
      fetchPriceRows,
    })
    expect(result.level).toBe('L0')
    expect(Array.isArray(result.returnTable)).toBe(true)
    // One row per tracked stock — derived from the roster so add/remove doesn't
    // turn this red for the wrong reason.
    expect(result.returnTable.length).toBe((await readUniverseStocks()).length)
    const day = path.join(OUT, '2026-06-01')
    const notes = await readFile(path.join(day, 'research-notes.md'), 'utf8')
    expect(notes).toContain('十檔報酬對帳')
    expect(notes).toContain('+10.00%')
    const csv = await readFile(path.join(day, 'tracking-performance-2026-06-01.csv'), 'utf8')
    expect(csv.split('\n')[0]).toContain('return_pct')
    expect(csv).toContain(',10') // return_pct column
    await rm(OUT, { recursive: true, force: true }).catch(() => {})
  })

  it('fetchOfficialClose flows through run: headline close = official, source labeled, Δ cross-check recorded', async () => {
    const OUT = path.join(PODCAST_TEMP, 'test-podcast-cron-official')
    await rm(OUT, { recursive: true, force: true }).catch(() => {})
    const result = await runPodcastCron({
      ...podcastTestPaths(OUT),
      now: new Date('2026-06-01T08:40:00Z'),
      envMode: 'V1',
      outputRoot: OUT,
      fetchSnapshot: async () => ({
        fields: { price: 110, foreign_net_shares: 1000000, per: 15, rev_yoy_pct: 20 },
        sources: ['FinMind'],
        rateLimited: [],
        failed: [],
      }),
      fetchPriceRows: async () => [
        { date: '2026-05-26', open: 100, close: 101 },
        { date: '2026-06-01', open: 109, close: 110 }, // FinMind close 110
      ],
      // Official close 112 (≠ FinMind 110) → headline must use 112, Δ = 2.
      fetchOfficialClose: async () => ({ close: 112, source: 'TWSE 盤後 (STOCK_DAY_ALL)' }),
    })
    const row = result.returnTable[0]
    expect(row.latest_close_official).toBe(112) // official headline, not FinMind 110
    expect(row.finmind_close_check).toBe(110)
    expect(row.official_minus_finmind).toBe(2) // cross-check surfaced
    expect(row.latest_source).toBe('TWSE 盤後 (STOCK_DAY_ALL)')
    const csv = await readFile(path.join(OUT, '2026-06-01', 'tracking-performance-2026-06-01.csv'), 'utf8')
    expect(csv).toContain('TWSE 盤後 (STOCK_DAY_ALL)')
    await rm(OUT, { recursive: true, force: true }).catch(() => {})
  })

  it('logs official-close coverage to stderr when some stocks fall back to FinMind', async () => {
    const OUT = path.join(PODCAST_TEMP, 'test-podcast-cron-official-cov')
    await rm(OUT, { recursive: true, force: true }).catch(() => {})
    const writes = []
    const spy = vi.spyOn(process.stderr, 'write').mockImplementation((s) => {
      writes.push(String(s))
      return true
    })
    try {
      await runPodcastCron({
        ...podcastTestPaths(OUT),
        now: new Date('2026-06-01T08:40:00Z'),
        envMode: 'V1',
        outputRoot: OUT,
        fetchSnapshot: async () => ({
          fields: { price: 110, foreign_net_shares: 1000000, per: 15, rev_yoy_pct: 20 },
          sources: ['FinMind'],
          rateLimited: [],
          failed: [],
        }),
        fetchPriceRows: async () => [
          { date: '2026-05-26', open: 100, close: 101 },
          { date: '2026-06-01', open: 109, close: 110 },
        ],
        // official only for 3037 (the first universe stock); everyone else → null → FinMind
        fetchOfficialClose: async (code) =>
          code === '3037' ? { close: 112, source: 'TWSE 盤後 (STOCK_DAY_ALL)' } : null,
      })
      const cov = writes.find((w) => w.includes('official close coverage'))
      expect(cov).toBeTruthy()
      expect(cov).toContain('FinMind fallback for:')
    } finally {
      spy.mockRestore()
      await rm(OUT, { recursive: true, force: true }).catch(() => {})
    }
  })

  it('a fetchPriceRows total failure does NOT block the run (table omitted, artifacts still written)', async () => {
    const OUT = path.join(PODCAST_TEMP, 'test-podcast-cron-returns-fail')
    await rm(OUT, { recursive: true, force: true }).catch(() => {})
    const result = await runPodcastCron({
      ...podcastTestPaths(OUT),
      now: new Date('2026-06-01T08:40:00Z'),
      envMode: 'V1',
      outputRoot: OUT,
      fetchSnapshot: async () => ({
        fields: { price: 100, foreign_net_shares: 1000000, per: 15, rev_yoy_pct: 20 },
        sources: ['FinMind'],
        rateLimited: [],
        failed: [],
      }),
      fetchPriceRows: async () => {
        throw new Error('finmind down')
      },
    })
    expect(result.level).toBe('L0') // run still succeeds
    const day = path.join(OUT, '2026-06-01')
    // research-notes still written (without the table section)
    const notes = await readFile(path.join(day, 'research-notes.md'), 'utf8')
    expect(notes).toContain('research-notes(auto)')
    await rm(OUT, { recursive: true, force: true }).catch(() => {})
  })

  it('post-run wires history + notify dry-run + dashboard (R3-1 fix)', async () => {
    const TEST_OUTPUT = path.join(PODCAST_TEMP, 'test-podcast-cron-post-run')
    await rm(TEST_OUTPUT, { recursive: true, force: true }).catch(() => {})
    const fetchSnapshot = async () => ({
      fields: { price: 100, foreign_net_shares: 1000000, per: 15, rev_yoy_pct: 20 },
      sources: ['FinMind'],
      rateLimited: [],
      failed: [],
    })
    const result = await runPodcastCron({
      ...podcastTestPaths(TEST_OUTPUT),
      now: new Date('2026-06-01T08:40:00Z'),
      envMode: 'V1',
      outputRoot: TEST_OUTPUT,
      fetchSnapshot,
      notify: true,
      notifyDryRun: true,
      renderDashboard: false, // skip nginx-out path in unit
    })
    expect(result.recentL3Failures).toBe(0)
    expect(result.notify).not.toBeNull()
    expect(result.notify.decision).toBeDefined()
    expect(result.notify.fired).toBe(false) // dry-run
  })

  it('escalates after 2 consecutive L3 in run history (R3-3 chain)', async () => {
    const TEST_OUTPUT = path.join(PODCAST_TEMP, 'test-podcast-cron-escalation')
    await rm(TEST_OUTPUT, { recursive: true, force: true }).catch(() => {})

    // Seed prior L3 run logs.
    await mkdir(path.join(TEST_OUTPUT, '2026-05-29'), { recursive: true })
    await writeFile(
      path.join(TEST_OUTPUT, '2026-05-29', 'run.log.jsonl'),
      JSON.stringify({ level: 'L3', as_of: '2026-05-29T13:35:00Z' }) + '\n'
    )
    await mkdir(path.join(TEST_OUTPUT, '2026-05-31'), { recursive: true })
    await writeFile(
      path.join(TEST_OUTPUT, '2026-05-31', 'run.log.jsonl'),
      JSON.stringify({ level: 'L3', as_of: '2026-05-31T13:35:00Z' }) + '\n'
    )

    const result = await runPodcastCron({
      ...podcastTestPaths(TEST_OUTPUT),
      now: new Date('2026-06-01T08:40:00Z'),
      envMode: 'V1',
      outputRoot: TEST_OUTPUT,
      fetchSnapshot: async () => ({
        fields: {},
        sources: [],
        rateLimited: [],
        failed: ['FinMind'],
      }),
      notify: true,
      notifyDryRun: true,
      renderDashboard: false,
    })
    expect(result.recentL3Failures).toBeGreaterThanOrEqual(2)
    expect(result.notify.decision.mode).toBe('immediate')
  })

  it('L1 result.status === READY_FOR_USER_POLISH (R5 fix — was REVISION)', async () => {
    const TEST_OUTPUT = path.join(PODCAST_TEMP, 'test-podcast-cron-l1-status')
    await rm(TEST_OUTPUT, { recursive: true, force: true }).catch(() => {})
    // L1 = sources_rate_limited non-empty but fill_rate intact.
    const result = await runPodcastCron({
      ...podcastTestPaths(TEST_OUTPUT),
      now: new Date('2026-06-01T08:40:00Z'),
      envMode: 'V1',
      outputRoot: TEST_OUTPUT,
      fetchSnapshot: async () => ({
        fields: { price: 100, foreign_net_shares: 1000000, per: 15, rev_yoy_pct: 20 },
        sources: ['FinMind'],
        rateLimited: ['MOPS'], // → L1 per resolveLevel
        failed: [],
      }),
      renderDashboard: false,
    })
    expect(result.level).toBe('L1')
    expect(result.status).toBe('READY_FOR_USER_POLISH')
    // R6 fix (codex round 2, F3): verify frontmatter agreement across BOTH
    // YAML-emitting artifacts (research-notes.md + draft.md). trade-decision.md
    // does NOT have YAML frontmatter — it's a heading + markdown table — so
    // it is intentionally not asserted here.
    const notes = await readFile(path.join(TEST_OUTPUT, '2026-06-01', 'research-notes.md'), 'utf8')
    expect(notes).toContain('status: READY_FOR_USER_POLISH')
    const draft = await readFile(path.join(TEST_OUTPUT, '2026-06-01', 'draft.md'), 'utf8')
    expect(draft).toContain('status: READY_FOR_USER_POLISH')
    // run.log.jsonl verdict should also agree
    const log = await readFile(path.join(TEST_OUTPUT, '2026-06-01', 'run.log.jsonl'), 'utf8')
    const logEntry = JSON.parse(log.split('\n').filter(Boolean).pop())
    expect(logEntry.verdict).toBe('READY_FOR_USER_POLISH')
  })

  it('degrades only the stock whose Quality Gate failed; clean peers keep their action', async () => {
    const OUT = path.join(PODCAST_TEMP, 'test-podcast-cron-per-stock-gate')
    await rm(OUT, { recursive: true, force: true }).catch(() => {})
    try {
      const stocks = await readUniverseStocks()
      const { cleanPeerCode, targetCode: badCode } = pickMainActionPair(stocks)

      const result = await runPodcastCron({
        ...podcastTestPaths(OUT),
        now: new Date('2026-06-01T08:40:00Z'),
        envMode: 'V1',
        outputRoot: OUT,
        fetchSnapshot: async (code) =>
          makeStrongSnapshot({
            fields: code === badCode ? { price: -1 } : {},
          }),
        renderDashboard: false,
      })

      expect(result.level).toBe('L2')
      expect(result.qualityGate.passed).toBe(false)
      expect(result.qualityGate.failedCodes).toEqual([badCode])

      const day = path.join(OUT, '2026-06-01')
      const td = await readFile(path.join(day, 'trade-decision.md'), 'utf8')
      const rows = tradeDecisionRowsByCode(td)
      // Derived from the roster, not a literal: the invariant is "every tracked stock
      // gets exactly one decision row", which must survive add/remove.
      expect(rows.size).toBe(stocks.length)
      expect(rows.get(badCode)).toMatchObject({
        action: '觀望',
      })
      expect(rows.get(badCode).reason).toContain('decision gate degraded')
      expect(rows.get(badCode).reason).toContain('Quality Gate tripped for this stock')
      expect(rows.get(cleanPeerCode).action).not.toBe('觀望')
      expect(rows.get(cleanPeerCode).reason).not.toContain('decision gate degraded')

      const log = await readFile(path.join(day, 'run.log.jsonl'), 'utf8')
      const logEntry = latestLogEntry(log)
      expect(logEntry.level).toBe('L2')
      expect(logEntry.verdict).toBe('REVISION')
      expect(logEntry.quality_gate.failed_codes).toEqual([badCode])
      expect(logEntry.quality_gate.failed_codes).not.toContain(cleanPeerCode)
    } finally {
      await rm(OUT, { recursive: true, force: true }).catch(() => {})
    }
  })

  it('keeps local single-field sparsity out of failed_codes while row-level fill still degrades', async () => {
    const OUT = path.join(PODCAST_TEMP, 'test-podcast-cron-local-fill-row-gate')
    await rm(OUT, { recursive: true, force: true }).catch(() => {})
    try {
      const stocks = await readUniverseStocks()
      const { cleanPeerCode, targetCode: sparseCode } = pickMainActionPair(stocks)

      const result = await runPodcastCron({
        ...podcastTestPaths(OUT),
        now: new Date('2026-06-01T08:40:00Z'),
        envMode: 'V1',
        outputRoot: OUT,
        fetchSnapshot: async (code) =>
          makeStrongSnapshot({
            omitFields: code === sparseCode ? ['price'] : [],
          }),
        renderDashboard: false,
      })

      expect(result.level).toBe('L0')
      expect(result.qualityGate.passed).toBe(true)
      expect(result.qualityGate.fillRate).toBeGreaterThanOrEqual(0.95)
      expect(result.qualityGate.failedCodes).toEqual([])

      const day = path.join(OUT, '2026-06-01')
      const td = await readFile(path.join(day, 'trade-decision.md'), 'utf8')
      const rows = tradeDecisionRowsByCode(td)
      // Derived from the roster, not a literal: the invariant is "every tracked stock
      // gets exactly one decision row", which must survive add/remove.
      expect(rows.size).toBe(stocks.length)
      expect(rows.get(sparseCode).action).toBe('觀望')
      expect(rows.get(sparseCode).reason).toContain('decision gate degraded')
      expect(rows.get(sparseCode).reason).toContain('fields_filled_rate 0.6666666666666666 < 0.95 threshold')
      expect(rows.get(sparseCode).reason).not.toContain('Quality Gate tripped')
      expect(rows.get(cleanPeerCode).action).not.toBe('觀望')
      expect(rows.get(cleanPeerCode).reason).not.toContain('decision gate degraded')

      const log = await readFile(path.join(day, 'run.log.jsonl'), 'utf8')
      const logEntry = latestLogEntry(log)
      expect(logEntry.level).toBe('L0')
      expect(logEntry.verdict).toBe('READY_FOR_USER_POLISH')
      expect(logEntry.fields_filled_rate).toBeCloseTo(29 / 30)
      expect(logEntry.quality_gate.passed).toBe(true)
      expect(logEntry.quality_gate.failed_codes).toEqual([])
      expect(logEntry.quality_gate.failed_codes).not.toContain(sparseCode)
    } finally {
      await rm(OUT, { recursive: true, force: true }).catch(() => {})
    }
  })

  it('wires 3189 景碩 through P/S proxy when earnings are loss-making and P/E is distorted', async () => {
    const OUT = path.join(PODCAST_TEMP, 'test-podcast-cron-3189-ps')
    await rm(OUT, { recursive: true, force: true }).catch(() => {})
    try {
      const psProxy = makePsProxySeries()
      await runPodcastCron({
        ...podcastTestPaths(OUT),
        now: new Date('2026-06-01T08:40:00Z'),
        envMode: 'V1',
        outputRoot: OUT,
        fetchSnapshot: async (code) => {
          const snapshot = makeStrongSnapshot()
          if (code !== '3189') return snapshot
          return {
            ...snapshot,
            fields: {
              ...snapshot.fields,
              price: 400,
              per: 197,
              pbr: 2,
            },
            series: {
              ...snapshot.series,
              perHistory3y: [20, 30, 40, 50],
              pbrHistory3y: [1.2, 1.5, 1.8, 2],
              epsHistory: [-1.0, 0.5, -0.3, 2.0],
              ...psProxy,
            },
          }
        },
        renderDashboard: false,
      })

      const td = await readFile(path.join(OUT, '2026-06-01', 'trade-decision.md'), 'utf8')
      const rows = tradeDecisionRowsByCode(td)
      expect(rows.get('3189').name).toBe('景碩')
      expect(rows.get('3189').valuationBand).toContain('營收比')
      expect(rows.get('3189').valuationBand).not.toContain('淨值比')
    } finally {
      await rm(OUT, { recursive: true, force: true }).catch(() => {})
    }
  })

  it('falls back to PB without an empty P/S band when fetcher withholds sub-threshold PS proxy', async () => {
    const OUT = path.join(PODCAST_TEMP, 'test-podcast-cron-3189-ps-gate-negative')
    await rm(OUT, { recursive: true, force: true }).catch(() => {})
    try {
      await runPodcastCron({
        ...podcastTestPaths(OUT),
        now: new Date('2026-06-01T08:40:00Z'),
        envMode: 'V1',
        outputRoot: OUT,
        fetchSnapshot: async (code) => {
          const snapshot = makeStrongSnapshot()
          if (code !== '3189') return snapshot
          return {
            ...snapshot,
            fields: {
              ...snapshot.fields,
              price: 100,
              per: 197,
              pbr: 2,
            },
            series: {
              ...snapshot.series,
              perHistory3y: [20, 30, 40, 50],
              pbrHistory3y: [1.2, 1.5, 1.8, 2],
              epsHistory: [-1.0, 0.5, -0.3, 2.0],
              // No psMonths/revenueByMonth/priceByMonth: fetcher gate withheld them
              // because usable consecutive TTM windows were below the 24-window floor.
            },
          }
        },
        renderDashboard: false,
      })

      const td = await readFile(path.join(OUT, '2026-06-01', 'trade-decision.md'), 'utf8')
      const rows = tradeDecisionRowsByCode(td)
      expect(rows.get('3189').valuationBand).toContain('淨值比')
      expect(rows.get('3189').valuationBand).not.toContain('營收比')
      expect(rows.get('3189').valuationBand).not.toContain('資料不足')
      expect(rows.get('3189').valuationBand).toContain('合理價')
    } finally {
      await rm(OUT, { recursive: true, force: true }).catch(() => {})
    }
  })

  it('TWO bad stocks degrade exactly those two; every other peer stays clean (1-d core claim)', async () => {
    const OUT = path.join(PODCAST_TEMP, 'test-podcast-cron-two-bad')
    await rm(OUT, { recursive: true, force: true }).catch(() => {})
    try {
      const stocks = await readUniverseStocks()
      expect(stocks.length).toBeGreaterThanOrEqual(3)
      // 3037 stays the clean control; inject price:-1 into two distinct non-3037 codes.
      const badCodes = stocks.filter((s) => s.code !== '3037').slice(0, 2).map((s) => s.code)
      expect(new Set(badCodes).size).toBe(2)

      const result = await runPodcastCron({
        ...podcastTestPaths(OUT),
        now: new Date('2026-06-01T08:40:00Z'),
        envMode: 'V1',
        outputRoot: OUT,
        fetchSnapshot: async (code) =>
          makeStrongSnapshot({ fields: badCodes.includes(code) ? { price: -1 } : {} }),
        renderDashboard: false,
      })

      expect(result.level).toBe('L2')
      expect(result.qualityGate.passed).toBe(false)
      // exact set, order-independent
      expect([...result.qualityGate.failedCodes].sort()).toEqual([...badCodes].sort())

      const day = path.join(OUT, '2026-06-01')
      const td = await readFile(path.join(day, 'trade-decision.md'), 'utf8')
      const rows = tradeDecisionRowsByCode(td)
      // Derived from the roster, not a literal: the invariant is "every tracked stock
      // gets exactly one decision row", which must survive add/remove.
      expect(rows.size).toBe(stocks.length)
      for (const bad of badCodes) {
        expect(rows.get(bad).action).toBe('觀望')
        expect(rows.get(bad).reason).toContain('Quality Gate tripped for this stock')
      }
      // Everyone else (including 3037) must NOT be gate-degraded. Count is roster-derived:
      // "exactly the two bad ones degrade" is the claim, and it must hold at any roster size.
      const cleanCodes = stocks.map((s) => s.code).filter((c) => !badCodes.includes(c))
      expect(cleanCodes).toHaveLength(stocks.length - badCodes.length)
      for (const clean of cleanCodes) {
        expect(rows.get(clean).reason).not.toContain('Quality Gate tripped for this stock')
      }

      const logEntry = latestLogEntry(await readFile(path.join(day, 'run.log.jsonl'), 'utf8'))
      expect([...logEntry.quality_gate.failed_codes].sort()).toEqual([...badCodes].sort())
      expect(logEntry.verdict).toBe('REVISION')
    } finally {
      await rm(OUT, { recursive: true, force: true }).catch(() => {})
    }
  })

  // chip-relax-v1 (Claude cron-side): chip DRIVES from flow when 千張大戶 is Sponsor-gated
  // (largeHolderPctPointChange null) instead of defaulting every row to 投機.
  it('chip drives flow-only 出貨·未確認 + soft-caps action when 大戶 data is null', async () => {
    const OUT = path.join(PODCAST_TEMP, 'test-podcast-chip-sell')
    await rm(OUT, { recursive: true, force: true }).catch(() => {})
    try {
      const stocks = await readUniverseStocks()
      const target = stocks.find((s) => s.code !== '3037' && s.status === '主攻')?.code
      // Material, persistent foreign selling; trust flat; NO large-holder (Sponsor-gated).
      const sellingSnap = {
        fields: { price: 100, foreign_net_shares: -5000000, per: 12, rev_yoy_pct: 30 },
        series: {
          perHistory3y: [25, 30, 35, 40],
          perHistory60d: [18, 20, 22, 24],
          revYoYHistory12m: [30, 28, 26, 24, 22, 20, 18],
          foreignRecent5d: [-100, -100, -100, -50, -50], // -400 ≤ -300
          foreignHistory60d: Array.from({ length: 60 }, () => -100), // last20 -2000 ≤ -1000 & ≤ -400
          investmentRecent5d: [0, 0, 0, 0, 0], // net5d = -400 < 0
          priceHistory20d: [98, 99, 100],
          priceHistory60d: [95, 98, 100],
          // largeHolderPctPointChange omitted → null (the Sponsor-gated reality)
        },
        snapshot_age_minutes: 30, // fresh → decision gate passes, so the CHIP path is exercised
        sources: ['FinMind'],
        rateLimited: [],
        failed: [],
      }
      await runPodcastCron({
        ...podcastTestPaths(OUT),
        now: new Date('2026-06-01T08:40:00Z'),
        envMode: 'V1',
        outputRoot: OUT,
        fetchSnapshot: async () => sellingSnap,
        renderDashboard: false,
      })
      const td = await readFile(path.join(OUT, '2026-06-01', 'trade-decision.md'), 'utf8')
      const rows = tradeDecisionRowsByCode(td)
      // chip is NO LONGER ornamental 投機 — it surfaces a directional, low-confidence call
      // tagged ·未確認 (the whole point of chip-relax-v1; the per-direction action-cap itself
      // is unit-tested in trade-decision-algo.test.mjs).
      expect(rows.get(target).chipRegime).toBe('出貨·未確認')
      expect(rows.get(target).reason).toContain('未經千張大戶確認')
    } finally {
      await rm(OUT, { recursive: true, force: true }).catch(() => {})
    }
  })

  it('sumLots returns null (not 0) for a missing flow series → chip 投機, no crash', async () => {
    const OUT = path.join(PODCAST_TEMP, 'test-podcast-chip-nullflow')
    await rm(OUT, { recursive: true, force: true }).catch(() => {})
    try {
      const stocks = await readUniverseStocks()
      const target = stocks.find((s) => s.code !== '3037')?.code
      // NO foreign series at all → sumLots must yield null (unknown), not 0 (flat),
      // so the classifier returns 投機 instead of mis-reading absent data as flow.
      const noFlowSnap = {
        fields: { price: 100, foreign_net_shares: 1000000, per: 15, rev_yoy_pct: 20 },
        series: {
          perHistory3y: [25, 30, 35, 40],
          revYoYHistory12m: [20, 18, 16],
          // foreignRecent5d / foreignHistory60d / investmentRecent5d all ABSENT
        },
        snapshot_age_minutes: 30,
        sources: ['FinMind'],
        rateLimited: [],
        failed: [],
      }
      await runPodcastCron({
        ...podcastTestPaths(OUT),
        now: new Date('2026-06-01T08:40:00Z'),
        envMode: 'V1',
        outputRoot: OUT,
        fetchSnapshot: async () => noFlowSnap,
        renderDashboard: false,
      })
      const td = await readFile(path.join(OUT, '2026-06-01', 'trade-decision.md'), 'utf8')
      const rows = tradeDecisionRowsByCode(td)
      expect(rows.get(target).chipRegime).toBe('投機') // unknown flow → 投機, never crashed
    } finally {
      await rm(OUT, { recursive: true, force: true }).catch(() => {})
    }
  })

  // Codex+Qwen review blockers: present-but-junk arrays must NOT coerce into fake flow,
  // and a partial <20D history must NOT be treated as a full 20D window.
  it('junk-filled flow arrays (null / blank string) do NOT coerce to flow → 投機', async () => {
    const OUT = path.join(PODCAST_TEMP, 'test-podcast-chip-junkflow')
    await rm(OUT, { recursive: true, force: true }).catch(() => {})
    try {
      const stocks = await readUniverseStocks()
      const target = stocks.find((s) => s.code !== '3037')?.code
      const junkSnap = {
        fields: { price: 100, foreign_net_shares: 1000000, per: 15, rev_yoy_pct: 20 },
        series: {
          perHistory3y: [25, 30, 35, 40],
          revYoYHistory12m: [20, 18, 16],
          // present arrays full of junk — strict parser must reject → null, not 0/flat
          foreignRecent5d: [null, null, null, null, null],
          foreignHistory60d: Array.from({ length: 20 }, () => ''),
          investmentRecent5d: [null, '', null, '', null],
        },
        snapshot_age_minutes: 30,
        sources: ['FinMind'],
        rateLimited: [],
        failed: [],
      }
      await runPodcastCron({
        ...podcastTestPaths(OUT),
        now: new Date('2026-06-01T08:40:00Z'),
        envMode: 'V1',
        outputRoot: OUT,
        fetchSnapshot: async () => junkSnap,
        renderDashboard: false,
      })
      const td = await readFile(path.join(OUT, '2026-06-01', 'trade-decision.md'), 'utf8')
      const rows = tradeDecisionRowsByCode(td)
      expect(rows.get(target).chipRegime).toBe('投機') // junk ≠ flat-0 buy/sell evidence
    } finally {
      await rm(OUT, { recursive: true, force: true }).catch(() => {})
    }
  })

  it('even a 19-obs (not full 20D) foreign history → 投機, not flow-only 出貨 (Codex R2 strict floor)', async () => {
    const OUT = path.join(PODCAST_TEMP, 'test-podcast-chip-shorthist')
    await rm(OUT, { recursive: true, force: true }).catch(() => {})
    try {
      const stocks = await readUniverseStocks()
      const target = stocks.find((s) => s.code !== '3037')?.code
      // 19 days of material selling — WOULD sum to ≤ -1000 if mis-counted as a 20D window,
      // but the strict 20/20 floor must mark foreign20d unknown → 投機 (one obs short ≠ 20D).
      const shortHistSnap = {
        fields: { price: 100, foreign_net_shares: -5000000, per: 12, rev_yoy_pct: 30 },
        series: {
          perHistory3y: [25, 30, 35, 40],
          revYoYHistory12m: [30, 28, 26],
          foreignRecent5d: [-100, -100, -100, -50, -50], // -400 ≤ -300
          foreignHistory60d: Array.from({ length: 19 }, () => -200), // 19 obs < 20 floor
          investmentRecent5d: [0, 0, 0, 0, 0],
        },
        snapshot_age_minutes: 30,
        sources: ['FinMind'],
        rateLimited: [],
        failed: [],
      }
      await runPodcastCron({
        ...podcastTestPaths(OUT),
        now: new Date('2026-06-01T08:40:00Z'),
        envMode: 'V1',
        outputRoot: OUT,
        fetchSnapshot: async () => shortHistSnap,
        renderDashboard: false,
      })
      const td = await readFile(path.join(OUT, '2026-06-01', 'trade-decision.md'), 'utf8')
      const rows = tradeDecisionRowsByCode(td)
      expect(rows.get(target).chipRegime).toBe('投機') // 19 < 20 → not a 20D window
    } finally {
      await rm(OUT, { recursive: true, force: true }).catch(() => {})
    }
  })

  it('a FULL 20-obs selling window DOES drive → 出貨·未確認 (proves the floor is a gate, not a wall)', async () => {
    const OUT = path.join(PODCAST_TEMP, 'test-podcast-chip-full20')
    await rm(OUT, { recursive: true, force: true }).catch(() => {})
    try {
      const stocks = await readUniverseStocks()
      const target = stocks.find((s) => s.code !== '3037' && s.status === '主攻')?.code
      const fullSnap = {
        fields: { price: 100, foreign_net_shares: -5000000, per: 12, rev_yoy_pct: 30 },
        series: {
          perHistory3y: [25, 30, 35, 40],
          revYoYHistory12m: [30, 28, 26],
          foreignRecent5d: [-100, -100, -100, -50, -50], // -400 ≤ -300
          foreignHistory60d: Array.from({ length: 20 }, () => -200), // exactly 20 obs, -4000 ≤ -1000 & ≤ -400
          investmentRecent5d: [0, 0, 0, 0, 0], // net -400 < 0
        },
        snapshot_age_minutes: 30,
        sources: ['FinMind'],
        rateLimited: [],
        failed: [],
      }
      await runPodcastCron({
        ...podcastTestPaths(OUT),
        now: new Date('2026-06-01T08:40:00Z'),
        envMode: 'V1',
        outputRoot: OUT,
        fetchSnapshot: async () => fullSnap,
        renderDashboard: false,
      })
      const td = await readFile(path.join(OUT, '2026-06-01', 'trade-decision.md'), 'utf8')
      const rows = tradeDecisionRowsByCode(td)
      expect(rows.get(target).chipRegime).toBe('出貨·未確認') // full window → chip drives
    } finally {
      await rm(OUT, { recursive: true, force: true }).catch(() => {})
    }
  })

  it('produces L4 when all fields missing', async () => {
    await rm(TEST_OUTPUT, { recursive: true, force: true }).catch(() => {})
    const result = await runPodcastCron({
      ...podcastTestPaths(TEST_OUTPUT),
      now: new Date('2026-06-03T05:35:00Z'),
      envMode: 'V2',
      outputRoot: TEST_OUTPUT,
      fetchSnapshot: async () => ({
        fields: {},
        sources: ['FinMind'],
        rateLimited: [],
        failed: [],
      }),
    })
    expect(['L4', 'L2']).toContain(result.level) // depending on fillRate threshold
  })

  it('health JSON now carries next_expected_run + last_5_runs + dashboard decision_rows', async () => {
    const OUT = path.join(PODCAST_TEMP, 'test-podcast-cron-health-fields')
    await rm(OUT, { recursive: true, force: true }).catch(() => {})
    await runPodcastCron({
      ...podcastTestPaths(OUT),
      now: new Date('2026-06-01T08:40:00Z'), // Mon 16:40 Taipei
      envMode: 'V1',
      outputRoot: OUT,
      fetchSnapshot: async () => ({
        fields: { price: 100, foreign_net_shares: 1000000, per: 15, rev_yoy_pct: 20 },
        sources: ['FinMind'],
        rateLimited: [],
        failed: [],
      }),
      renderDashboard: false,
    })
    const health = JSON.parse(
      await readFile(podcastTestPaths(OUT).healthPath, 'utf8')
    )
    // next run strictly after Mon 16:40 is Tue 16:00 Taipei = 2026-06-02T08:00:00Z
    expect(health.next_expected_run).toBe('2026-06-02T08:00:00.000Z')
    expect(Array.isArray(health.last_5_runs)).toBe(true)
    expect(health.last_5_runs.length).toBeGreaterThanOrEqual(1)
    expect(health.last_5_runs[0]).toMatchObject({ level: 'L0', verdict: expect.any(String) })
    expect(health.sources_used).toContain('FinMind')
    expect(Array.isArray(health.decision_rows)).toBe(true)
    // Derived from the roster: health must project EVERY tracked stock, not a fixed count.
    const rosterCodes = (await readUniverseStocks()).map((s) => s.code)
    expect(health.decision_rows).toHaveLength(rosterCodes.length)
    expect(health.decision_rows.map((r) => r.code).sort()).toEqual([...rosterCodes].sort())
    expect(health.decision_rows[0].dimensions).toEqual({
      value: expect.any(Number),
      growth: expect.any(Number),
      flow: expect.any(Number),
      risk: expect.any(Number),
    })
    expect(health.decision_rows[0].trigger_lines.hold).toContain('續抱')
    expect(health.decision_rows[0].trigger_lines.exit).toContain('出場')
    await rm(OUT, { recursive: true, force: true }).catch(() => {})
  })
})

describe('computeNextExpectedRun (Mon 16:40 / Tue–Fri 16:00 Asia/Taipei — every trading day)', () => {
  it('before Monday slot → returns this Monday 16:40 Taipei (08:40Z)', () => {
    expect(computeNextExpectedRun(new Date('2026-06-01T00:00:00Z'))).toBe('2026-06-01T08:40:00.000Z')
  })
  it('exactly at the Monday slot → strictly-after rolls to Tuesday 16:00 (08:00Z)', () => {
    expect(computeNextExpectedRun(new Date('2026-06-01T08:40:00Z'))).toBe('2026-06-02T08:00:00.000Z')
  })
  it('after Monday slot → Tuesday 16:00 (08:00Z)', () => {
    expect(computeNextExpectedRun(new Date('2026-06-01T10:00:00Z'))).toBe('2026-06-02T08:00:00.000Z')
  })
  it('after Tuesday slot → Wednesday 16:00 (08:00Z)', () => {
    expect(computeNextExpectedRun(new Date('2026-06-02T09:00:00Z'))).toBe('2026-06-03T08:00:00.000Z')
  })
  it('after Wednesday slot → Thursday 16:00 (08:00Z)', () => {
    expect(computeNextExpectedRun(new Date('2026-06-03T09:00:00Z'))).toBe('2026-06-04T08:00:00.000Z')
  })
  it('after Thursday slot → Friday 16:00 (08:00Z)', () => {
    expect(computeNextExpectedRun(new Date('2026-06-04T09:00:00Z'))).toBe('2026-06-05T08:00:00.000Z')
  })
  it('after Friday slot → next Monday 16:40 (wraps the weekend)', () => {
    expect(computeNextExpectedRun(new Date('2026-06-05T09:00:00Z'))).toBe('2026-06-08T08:40:00.000Z')
  })
  it('Saturday → next Monday', () => {
    expect(computeNextExpectedRun(new Date('2026-06-06T00:00:00Z'))).toBe('2026-06-08T08:40:00.000Z')
  })
  it('late-UTC time that is already next day in Taipei is handled', () => {
    // 2026-06-05T20:00Z = Sat 04:00 Taipei → next Mon
    expect(computeNextExpectedRun(new Date('2026-06-05T20:00:00Z'))).toBe('2026-06-08T08:40:00.000Z')
  })
})

describe('writeCrashHealth (D4 — crash must not leave a frozen-green page)', () => {
  it('writes a minimal instantly-stale BLOCK/crashed marker to health + publish paths', async () => {
    const tmp = await mkdtemp(path.join(tmpdir(), 'crash-health-'))
    try {
      const healthPath = path.join(tmp, 'server-health.json')
      const publishPath = path.join(tmp, 'pub', 'index.html')
      await mkdir(path.dirname(publishPath), { recursive: true })
      const res = await writeCrashHealth(new Date('2026-06-03T05:35:00Z'), new Error('FinMind boom'), {
        healthPath,
        publishPath,
      })
      expect(res).toEqual({ healthWritten: true, publishWritten: true })

      const marker = JSON.parse(await readFile(healthPath, 'utf8'))
      expect(marker.crashed).toBe(true)
      expect(marker.level).toBe('BLOCK')
      expect(marker.verdict).toBe('BLOCK')
      expect(marker.max_age_sec).toBe(0) // instantly stale → dashboard red now
      expect(marker.stale_after).toBe('2026-06-03T05:35:00.000Z')
      expect(marker.trustworthy_for_recording).toBe(false)
      expect(marker.last_error).toContain('FinMind boom')
      expect(marker.attempt_id).toMatch(/^\d{8}-\d{4}-a00$/)
      expect(marker.next_expected_run).toBe('2026-06-03T08:00:00.000Z') // Wed 13:35 crash → Wed 16:00 同日

      // Also published to the live nginx health.json sibling
      const published = JSON.parse(await readFile(path.join(tmp, 'pub', 'health.json'), 'utf8'))
      expect(published.crashed).toBe(true)
    } finally {
      await rm(tmp, { recursive: true, force: true })
    }
  })

  it('populates last_5_runs from prior day logs (View 2 does not "lose" runs on crash)', async () => {
    const tmp = await mkdtemp(path.join(tmpdir(), 'crash-health-h-'))
    try {
      const podcastDir = path.join(tmp, 'docs', 'podcast')
      await mkdir(path.join(podcastDir, '2026-06-03'), { recursive: true })
      await writeFile(
        path.join(podcastDir, '2026-06-03', 'run.log.jsonl'),
        JSON.stringify({ run_id: '20260603-1335', attempt_id: '20260603-1335-a01', as_of: '2026-06-03T05:35:00Z', level: 'L0', verdict: 'ADOPTED', duration_s: 9 }) + '\n',
        'utf8'
      )
      const healthPath = path.join(tmp, 'h.json')
      const res = await writeCrashHealth(new Date('2026-06-05T05:35:00Z'), new Error('boom'), {
        healthPath,
        publishPath: null,
        podcastDir,
      })
      expect(res.healthWritten).toBe(true)
      const marker = JSON.parse(await readFile(healthPath, 'utf8'))
      expect(marker.last_5_runs).toHaveLength(1)
      expect(marker.last_5_runs[0].attempt_id).toBe('20260603-1335-a01')
    } finally {
      await rm(tmp, { recursive: true, force: true })
    }
  })

  it('publishPath null → only health written, never throws', async () => {
    const tmp = await mkdtemp(path.join(tmpdir(), 'crash-health-2-'))
    try {
      const healthPath = path.join(tmp, 'h.json')
      const res = await writeCrashHealth(new Date('2026-06-03T05:35:00Z'), 'string error', {
        healthPath,
        publishPath: null,
      })
      expect(res).toEqual({ healthWritten: true, publishWritten: false })
    } finally {
      await rm(tmp, { recursive: true, force: true })
    }
  })

  it('unwritable paths → returns false flags, never throws (must not mask original crash)', async () => {
    const res = await writeCrashHealth(new Date('2026-06-03T05:35:00Z'), new Error('x'), {
      healthPath: '/dev/null/nope/h.json',
      publishPath: null,
    })
    expect(res.healthWritten).toBe(false)
  })

  it('vm-default auto-detect: publishes crash marker when env unset but the dir exists (manual VM run)', async () => {
    const tmp = await mkdtemp(path.join(tmpdir(), 'crash-vmdefault-'))
    try {
      const vmDir = path.join(tmp, 'var-www')
      await mkdir(vmDir, { recursive: true }) // simulate provisioned /var/www/podcast-dashboard
      const prevEnv = process.env.PODCAST_DASHBOARD_PUBLISH_PATH
      delete process.env.PODCAST_DASHBOARD_PUBLISH_PATH
      try {
        // resolveCrashPublishPath is what writeCrashHealth uses; isTest must be
        // false to exercise the vm-default branch (writeCrashHealth passes
        // isTestEnv()=true under vitest, so we drive the pure resolver directly).
        const resolved = resolveCrashPublishPath({ vmDefaultDir: vmDir, isTest: false })
        expect(resolved).toBe(path.join(vmDir, 'index.html'))
      } finally {
        if (prevEnv !== undefined) process.env.PODCAST_DASHBOARD_PUBLISH_PATH = prevEnv
      }
    } finally {
      await rm(tmp, { recursive: true, force: true })
    }
  })
})

describe('resolveCrashPublishPath (publish-path resolution mirrors renderDashboard)', () => {
  it('explicit wins — including explicit null = "do not publish"', () => {
    expect(resolveCrashPublishPath({ explicit: '/x/index.html', env: '/y/index.html' })).toBe('/x/index.html')
    expect(resolveCrashPublishPath({ explicit: null, env: '/y/index.html' })).toBe(null)
  })
  it('env used when no explicit', () => {
    expect(resolveCrashPublishPath({ env: '/var/www/podcast-dashboard/index.html' })).toBe(
      '/var/www/podcast-dashboard/index.html'
    )
  })
  it('vm-default only when dir exists AND not a test process', () => {
    expect(resolveCrashPublishPath({ vmDefaultDir: '/no/such/dir', isTest: false })).toBe(null)
    expect(resolveCrashPublishPath({ vmDefaultDir: process.cwd(), isTest: true })).toBe(null)
    expect(resolveCrashPublishPath({ vmDefaultDir: process.cwd(), isTest: false })).toBe(
      path.join(process.cwd(), 'index.html')
    )
  })
})
