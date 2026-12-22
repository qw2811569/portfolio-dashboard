import { existsSync } from 'node:fs'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  buildMorningNotePortfolioArtifact,
  generateMorningNoteSnapshot,
  runMorningNoteWorker,
} from '../../agent-bridge-standalone/workers/morning-note-worker.mjs'

function buildAiResponse(payload) {
  return {
    content: [
      {
        type: 'text',
        text: JSON.stringify(payload),
      },
    ],
  }
}

function buildPromptAwareAi(factory) {
  return vi.fn(async (payload) => {
    const prompt = JSON.parse(payload.messages[0].content)
    return buildAiResponse(factory(prompt))
  })
}

describe('morning-note-worker', () => {
  afterEach(() => {
    vi.restoreAllMocks()
  })

  it('hard-blocks insider notes when the AI returns buy/sell language', async () => {
    const callAiRawImpl = buildPromptAwareAi((prompt) => ({
      accuracyStatus: 'pass',
      confidence: 0.91,
      headline: '先看公開資訊節奏',
      summary: '今天先看公開資訊。',
      lead: '這裡還是可以買進一點，等量能出來再說。',
      items: prompt.items.map((item, index) => ({
        sourceId: item.id,
        tone: index === 0 ? 'watch' : 'calm',
        title: `焦點 ${index + 1}`,
        body: index === 0 ? '今天可以買進一點再觀察。' : '如果不對就停損。',
      })),
    }))

    const note = await buildMorningNotePortfolioArtifact('9990', {
      marketDate: '2026-04-24',
      events: [],
      callAiRawImpl,
    })

    expect(note.staleStatus).toBe('failed')
    expect(note.blockedReason).toContain('買賣語氣')
  })

  it('adds quality warning trace when AI morning note contains forbidden hedge prose', async () => {
    const callAiRawImpl = buildPromptAwareAi((prompt) => ({
      accuracyStatus: 'pass',
      confidence: 0.91,
      headline: '今日：AI不確定走勢',
      summary: '先看持倉節奏。',
      lead: '盤前先把兩三件事排好。',
      items: prompt.items.map((item, index) => ({
        sourceId: item.id,
        tone: index === 0 ? 'watch' : 'calm',
        title: `焦點 ${index + 1}`,
        body: index === 0 ? '難以判斷' : `先看 ${item.id} 的節奏。`,
      })),
    }))

    const note = await buildMorningNotePortfolioArtifact('me', {
      marketDate: '2026-04-24',
      events: [],
      callAiRawImpl,
    })

    expect(note.staleStatus).not.toBe('failed')
    expect(note.analysisTrace.steps.qualityWarnings).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          source: 'morningNote.headline',
          hits: expect.arrayContaining(['AI不確定']),
        }),
        expect.objectContaining({
          source: 'morningNote.focusPoints[0].body',
          hits: expect.arrayContaining(['難以判斷']),
        }),
      ])
    )
  })

  it('omits missing holding pct and pnl facts instead of fabricating 0% and 0', async () => {
    const repoRoot = await mkdtemp(path.join(tmpdir(), 'morning-note-worker-'))
    await mkdir(path.join(repoRoot, 'data'), { recursive: true })
    await writeFile(
      path.join(repoRoot, 'data', 'holdings.json'),
      JSON.stringify([
        {
          code: '2330',
          name: '台積電',
          qty: 10,
          cost: 90,
          price: 100,
          value: 1000,
          pnl: null,
          pct: null,
          type: '股票',
        },
      ])
    )

    try {
      const callAiRawImpl = buildPromptAwareAi((prompt) => ({
        accuracyStatus: 'pass',
        confidence: 0.91,
        headline: '先看持倉節奏',
        summary: '今天先看主要部位。',
        lead: '盤前先把主要影響組合情緒的事放前面。',
        items: prompt.items.map((item, index) => ({
          sourceId: item.id,
          tone: index === 0 ? 'watch' : 'calm',
          title: `焦點 ${index + 1}`,
          body: `先看 ${item.id} 的節奏。`,
        })),
      }))

      const note = await buildMorningNotePortfolioArtifact('me', {
        marketDate: '2026-04-24',
        events: [],
        repoRoot,
        callAiRawImpl,
      })
      const facts = note.focusPoints.flatMap((item) => item.facts || [])

      expect(note.focusPoints.map((item) => item.id)).not.toContain('drawdown-2330')
      expect(facts).not.toContain('未實現報酬 0%')
      expect(facts.some((fact) => fact.startsWith('未實現損益 '))).toBe(false)
    } finally {
      await rm(repoRoot, { recursive: true, force: true })
    }
  })

  it('omits the portfolio-pulse total P&L when the book is only partially priced', async () => {
    // Qwen QA completeness: a mixed book (one priced holding + one missing-price holding) must NOT
    // publish an aggregate 未實現損益 — summing only the priced leg would fabricate a total that
    // understates/misstates the real book. hasCompletePnl guards this; the檔數/市值 facts still show.
    const repoRoot = await mkdtemp(path.join(tmpdir(), 'morning-note-worker-'))
    await mkdir(path.join(repoRoot, 'data'), { recursive: true })
    await writeFile(
      path.join(repoRoot, 'data', 'holdings.json'),
      JSON.stringify([
        {
          code: '2330',
          name: '台積電',
          qty: 10,
          cost: 90,
          price: 100,
          value: 1000,
          pnl: 100,
          pct: 11.1,
          type: '股票',
        },
        {
          code: '2454',
          name: '聯發科',
          qty: 5,
          cost: 800,
          price: 900,
          value: 4500,
          pnl: null,
          pct: null,
          type: '股票',
        },
      ])
    )

    try {
      const callAiRawImpl = buildPromptAwareAi((prompt) => ({
        accuracyStatus: 'pass',
        confidence: 0.9,
        headline: '先看整體節奏',
        summary: '今天先看組合節奏。',
        lead: '盤前把整體節奏排一下。',
        items: prompt.items.map((item, index) => ({
          sourceId: item.id,
          tone: index === 0 ? 'watch' : 'calm',
          title: `焦點 ${index + 1}`,
          body: `先看 ${item.id}。`,
        })),
      }))

      const note = await buildMorningNotePortfolioArtifact('me', {
        marketDate: '2026-04-24',
        events: [],
        repoRoot,
        callAiRawImpl,
      })
      const pulse = note.focusPoints.find((item) => item.id === 'portfolio-pulse')

      expect(pulse).toBeTruthy()
      // Aggregate P&L fact suppressed (incomplete book) but the non-P&L facts remain.
      expect(pulse.facts.some((fact) => fact.startsWith('未實現損益 '))).toBe(false)
      expect(pulse.facts.some((fact) => fact.startsWith('持倉檔數 '))).toBe(true)
      expect(pulse.facts.some((fact) => fact.startsWith('組合市值 '))).toBe(true)
    } finally {
      await rm(repoRoot, { recursive: true, force: true })
    }
  })

  it('marks the snapshot stale when the calendar source is unavailable but holdings-only notes still render', async () => {
    const callAiRawImpl = buildPromptAwareAi((prompt) => ({
      accuracyStatus: 'pass',
      confidence: 0.88,
      headline: '今天先把節奏排好',
      summary: '先看主部位，再看風險節奏。',
      lead: '盤前先把主要影響組合情緒的兩三件事放前面。',
      items: prompt.items.map((item, index) => ({
        sourceId: item.id,
        tone: index === 0 ? 'watch' : 'calm',
        title: `焦點 ${index + 1}`,
        body: `先看 ${item.id} 的節奏。`,
      })),
    }))

    const snapshot = await generateMorningNoteSnapshot({
      now: new Date('2026-04-24T00:30:00.000Z'),
      fetchImpl: vi.fn(async () => {
        throw new Error('calendar offline')
      }),
      callAiRawImpl,
      logger: {
        info: vi.fn(),
        warn: vi.fn(),
      },
    })

    expect(snapshot.status).toBe('stale')
    expect(snapshot.staleReasons).toContain('calendar_fetch_failed')
    expect(snapshot.portfolios.me.staleStatus).toBe('stale')
    expect(snapshot.portfolios.me.headline).toBe('今天先把節奏排好')
    expect(snapshot.portfolios.me.staleReasons).toContain('calendar_fetch_failed')
  })
})

describe('runMorningNoteWorker failure honesty', () => {
  const prevSuccessAt = '2026-12-11T00:30:00.000Z'
  const runNow = new Date('2026-12-14T00:30:00.000Z')
  const marketDate = '2026-12-14'
  let tempDir

  async function seedLocalEnv() {
    tempDir = await mkdtemp(path.join(tmpdir(), 'morning-note-run-'))
    vi.stubEnv('PD_STORAGE_LOCAL_ONLY', '1')
    vi.stubEnv('STORAGE_LOCAL_DATA_DIR', tempDir)
    vi.stubEnv('BLOB_READ_WRITE_TOKEN', '')
    vi.stubEnv('PUB_BLOB_READ_WRITE_TOKEN', '')
    await writeFile(
      path.join(tempDir, 'holdings.json'),
      JSON.stringify([
        {
          code: '2330',
          name: '台積電',
          qty: 10,
          cost: 90,
          price: 100,
          value: 1000,
          pnl: 100,
          pct: 11.1,
          type: '股票',
        },
      ])
    )
    await writeFile(
      path.join(tempDir, 'last-success-morning-note.json'),
      JSON.stringify({
        job: 'morning-note',
        lastSuccessAt: prevSuccessAt,
        lastAttemptAt: prevSuccessAt,
        lastAttemptStatus: 'success',
        expectedCadence: 'weekday-daily',
      })
    )
  }

  afterEach(async () => {
    vi.unstubAllEnvs()
    vi.restoreAllMocks()
    if (tempDir) {
      await rm(tempDir, { recursive: true, force: true })
      tempDir = undefined
    }
  })

  it('does not update last-success or write a failed snapshot when AI key is missing', async () => {
    await seedLocalEnv()
    const snapshot = await runMorningNoteWorker({
      now: runNow,
      fetchImpl: vi.fn(async () => new Response(JSON.stringify({ events: [] }))),
      callAiRawImpl: vi.fn(async () => {
        throw new Error('未設定 AI_API_KEY')
      }),
      logger: { info: vi.fn(), warn: vi.fn() },
    })

    expect(snapshot.status).toBe('failed')
    expect(existsSync(path.join(tempDir, 'snapshot', 'morning-note', `${marketDate}.json`))).toBe(
      false
    )
    const marker = JSON.parse(
      await readFile(path.join(tempDir, 'last-success-morning-note.json'), 'utf8')
    )
    expect(marker.lastSuccessAt).toBe(prevSuccessAt)
    expect(marker.lastAttemptStatus).toBe('failed')
    expect(marker.lastAttemptAt).toBe(runNow.toISOString())
    expect(marker.reason).toBe('ai_generation_failed')
    expect(marker.error).toContain('missing config: AI_API_KEY')

    const alerts = (await readFile(path.join(tempDir, 'alerts.jsonl'), 'utf8'))
      .trim()
      .split('\n')
      .map((line) => JSON.parse(line))
    expect(alerts.at(-1)?.error).toContain('missing config: AI_API_KEY')
  })

  it('redacts arbitrary AI error messages instead of leaking raw values into the marker', async () => {
    await seedLocalEnv()
    const snapshot = await runMorningNoteWorker({
      now: runNow,
      fetchImpl: vi.fn(async () => new Response(JSON.stringify({ events: [] }))),
      callAiRawImpl: vi.fn(async () => {
        throw new Error('upstream rejected secret-token-value-999')
      }),
      logger: { info: vi.fn(), warn: vi.fn() },
    })

    expect(snapshot.status).toBe('failed')
    expect(existsSync(path.join(tempDir, 'snapshot', 'morning-note', `${marketDate}.json`))).toBe(
      false
    )
    const marker = JSON.parse(
      await readFile(path.join(tempDir, 'last-success-morning-note.json'), 'utf8')
    )
    expect(marker.lastSuccessAt).toBe(prevSuccessAt)
    expect(marker.lastAttemptStatus).toBe('failed')
    expect(marker.error).toContain('ai_generation_failed')
    expect(marker.error).toContain('name=Error')
    expect(marker.error).toContain('[redacted]')
    expect(marker.error).not.toContain('secret-token-value-999')
  })

  it('records numeric HTTP status code without leaking response body on AI 429/503 failures', async () => {
    await seedLocalEnv()
    const snapshot429 = await runMorningNoteWorker({
      now: runNow,
      fetchImpl: vi.fn(async () => new Response(JSON.stringify({ events: [] }))),
      callAiRawImpl: vi.fn(async () => {
        throw Object.assign(new Error('rate limit secret-body-429'), { status: 429 })
      }),
      logger: { info: vi.fn(), warn: vi.fn() },
    })

    expect(snapshot429.status).toBe('failed')
    const marker429 = JSON.parse(
      await readFile(path.join(tempDir, 'last-success-morning-note.json'), 'utf8')
    )
    expect(marker429.lastSuccessAt).toBe(prevSuccessAt)
    expect(marker429.error).toContain('ai_generation_failed')
    expect(marker429.error).toContain('status=429')
    expect(marker429.error).not.toContain('secret-body-429')

    const alerts = (await readFile(path.join(tempDir, 'alerts.jsonl'), 'utf8'))
      .trim()
      .split('\n')
      .map((line) => JSON.parse(line))
    expect(alerts.at(-1)?.error).toContain('status=429')
    expect(alerts.at(-1)?.error).not.toContain('secret-body-429')

    const snapshot503 = await runMorningNoteWorker({
      now: runNow,
      fetchImpl: vi.fn(async () => new Response(JSON.stringify({ events: [] }))),
      callAiRawImpl: vi.fn(async () => {
        throw new Error('AI request failed (503)')
      }),
      logger: { info: vi.fn(), warn: vi.fn() },
    })

    expect(snapshot503.status).toBe('failed')
    const marker503 = JSON.parse(
      await readFile(path.join(tempDir, 'last-success-morning-note.json'), 'utf8')
    )
    expect(marker503.error).toContain('ai_generation_failed')
    expect(marker503.error).toContain('status=503')
  })

  it('records accuracy_gate_blocked without raw blockedReason or writing a failed snapshot', async () => {
    await seedLocalEnv()
    const callAiRawImpl = buildPromptAwareAi((prompt) => ({
      accuracyStatus: 'pass',
      confidence: 0.91,
      headline: '先看公開資訊節奏',
      summary: '今天先看公開資訊。',
      lead: prompt.portfolio.id === '9990' ? '這裡還是可以買進一點。' : '盤前先看主要部位。',
      items: prompt.items.map((item, index) => ({
        sourceId: item.id,
        tone: index === 0 ? 'watch' : 'calm',
        title: `焦點 ${index + 1}`,
        body: `先看 ${item.id} 的節奏。`,
      })),
    }))

    const snapshot = await runMorningNoteWorker({
      now: runNow,
      fetchImpl: vi.fn(async () => new Response(JSON.stringify({ events: [] }))),
      callAiRawImpl,
      logger: { info: vi.fn(), warn: vi.fn() },
    })

    expect(snapshot.status).toBe('failed')
    expect(existsSync(path.join(tempDir, 'snapshot', 'morning-note', `${marketDate}.json`))).toBe(
      false
    )
    const marker = JSON.parse(
      await readFile(path.join(tempDir, 'last-success-morning-note.json'), 'utf8')
    )
    expect(marker.lastSuccessAt).toBe(prevSuccessAt)
    expect(marker.lastAttemptStatus).toBe('failed')
    expect(marker.reason).toBe('accuracy_gate_blocked')
    expect(marker.error).toBe('accuracy_gate_blocked')
  })

  it('writes the snapshot and advances last-success when generation succeeds', async () => {
    await seedLocalEnv()
    const callAiRawImpl = buildPromptAwareAi((prompt) => ({
      accuracyStatus: 'pass',
      confidence: 0.91,
      headline: '先看公開資訊節奏',
      summary: '今天先看公開資訊。',
      lead: '盤前先看主要部位與公告進度。',
      items: prompt.items.map((item, index) => ({
        sourceId: item.id,
        tone: index === 0 ? 'watch' : 'calm',
        title: `焦點 ${index + 1}`,
        body: `先看 ${item.id} 的節奏。`,
      })),
    }))

    const snapshot = await runMorningNoteWorker({
      now: runNow,
      fetchImpl: vi.fn(async () => new Response(JSON.stringify({ events: [] }))),
      callAiRawImpl,
      logger: { info: vi.fn(), warn: vi.fn() },
    })

    expect(snapshot.status).not.toBe('failed')
    expect(existsSync(path.join(tempDir, 'snapshot', 'morning-note', `${marketDate}.json`))).toBe(
      true
    )
    const marker = JSON.parse(
      await readFile(path.join(tempDir, 'last-success-morning-note.json'), 'utf8')
    )
    expect(marker.lastSuccessAt).toBe(runNow.toISOString())
    expect(marker.lastAttemptStatus).toBe('success')
  })
})
