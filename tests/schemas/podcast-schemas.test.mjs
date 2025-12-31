// @ts-check
import { describe, it, expect } from 'vitest'
import { readFile } from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import Ajv from 'ajv'

const __filename = fileURLToPath(import.meta.url)
const ROOT = path.resolve(path.dirname(__filename), '../..')

const ajv = new Ajv({ allErrors: true, strict: false })

async function loadSchema(name) {
  const raw = await readFile(path.join(ROOT, 'schemas', `${name}.schema.json`), 'utf8')
  return JSON.parse(raw)
}

describe('podcast cron JSON schemas', () => {
  describe('tracking-universe.schema.json', () => {
    let validate
    beforeAll(async () => {
      const schema = await loadSchema('tracking-universe')
      validate = ajv.compile(schema)
    })

    it('accepts a valid universe payload', () => {
      const valid = {
        universe_schema_version: 1,
        universe_version: '2026-05-29.001',
        last_updated: '2026-05-29T17:30:00+08:00',
        content_hash: 'a'.repeat(64),
        portfolio_id: 'podcast-h2-tracking',
        stocks: [
          {
            code: '3037',
            name: '欣興',
            source: '創意圖卡',
            primary_label: '聰明錢先進場排隊',
            valuation_method: 'P/S + ABF 報價節奏',
            status: '主攻',
            joined_date: '2026-05-23',
            event_horizon: null,
            exit_signals: ['載板報價回落', '法人轉賣'],
          },
        ],
      }
      expect(validate(valid)).toBe(true)
    })

    it('rejects wrong portfolio_id', () => {
      const invalid = {
        universe_schema_version: 1,
        universe_version: '2026-05-29.001',
        last_updated: '2026-05-29T17:30:00+08:00',
        content_hash: 'a'.repeat(64),
        portfolio_id: 'wrong-id',
        stocks: [],
      }
      expect(validate(invalid)).toBe(false)
    })

    it('rejects status outside enum', () => {
      const invalid = {
        universe_schema_version: 1,
        universe_version: '2026-05-29.001',
        last_updated: '2026-05-29T17:30:00+08:00',
        content_hash: 'a'.repeat(64),
        portfolio_id: 'podcast-h2-tracking',
        stocks: [
          {
            code: '3037',
            name: '欣興',
            source: '創意圖卡',
            primary_label: '聰明錢先進場排隊',
            valuation_method: 'P/S',
            status: 'INVALID_STATUS',
            joined_date: '2026-05-23',
          },
        ],
      }
      expect(validate(invalid)).toBe(false)
    })

    it('rejects malformed universe_version', () => {
      const invalid = {
        universe_schema_version: 1,
        universe_version: '2026-5-29',
        last_updated: '2026-05-29T17:30:00+08:00',
        content_hash: 'a'.repeat(64),
        portfolio_id: 'podcast-h2-tracking',
        stocks: [],
      }
      expect(validate(invalid)).toBe(false)
    })
  })

  describe('run-log.schema.json', () => {
    let validate
    beforeAll(async () => {
      const schema = await loadSchema('run-log')
      validate = ajv.compile(schema)
    })

    it('accepts a valid run log entry', () => {
      expect(
        validate({
          run_id: '20260601-1640',
          attempt_id: '20260601-1640-a01',
          as_of: '2026-06-01T16:40:00+08:00',
          version: 'V1',
          level: 'L0',
          sources_used: ['FinMind', 'TWSE'],
          duration_s: 47.2,
          verdict: 'ADOPTED',
        })
      ).toBe(true)
    })

    it('rejects unknown version code', () => {
      expect(
        validate({
          run_id: '20260601-1640',
          attempt_id: '20260601-1640-a01',
          as_of: '2026-06-01T16:40:00+08:00',
          version: 'V99',
          level: 'L0',
          sources_used: [],
          duration_s: 0,
          verdict: 'ADOPTED',
        })
      ).toBe(false)
    })

    it('rejects bad attempt_id format', () => {
      expect(
        validate({
          run_id: '20260601-1640',
          attempt_id: '20260601-1640',
          as_of: '2026-06-01T16:40:00+08:00',
          version: 'V1',
          level: 'L0',
          sources_used: [],
          duration_s: 0,
          verdict: 'ADOPTED',
        })
      ).toBe(false)
    })

    it('accepts quality_gate.failed_codes per-stock audit trail (1-d)', () => {
      expect(
        validate({
          run_id: '20260601-1640',
          attempt_id: '20260601-1640-a01',
          as_of: '2026-06-01T16:40:00+08:00',
          version: 'V1',
          level: 'L2',
          sources_used: ['FinMind'],
          duration_s: 12,
          verdict: 'REVISION',
          quality_gate: {
            passed: false,
            gates_run: ['field_completeness', 'field_ranges'],
            gates_failed: [{ gate: 'field_ranges', detail: '1 violation(s)' }],
            failed_codes: ['8086'],
          },
        })
      ).toBe(true)
    })
  })

  describe('trade-decision.schema.json', () => {
    let validate
    beforeAll(async () => {
      const schema = await loadSchema('trade-decision')
      validate = ajv.compile(schema)
    })

    it('accepts a valid stock decision', () => {
      expect(
        validate({
          code: '3231',
          name: '緯創',
          primary_label: '便宜還沒被搶光',
          status: '主攻',
          signal_score: 82,
          decision_confidence: 0.78,
          trade_action: {
            primary: '加碼',
            secondary: '維持',
            rationale: '三策略條件 4/4 通過',
          },
          triggers_matched: [
            { condition: '估值目標/現價 >= 1.20', status: 'PASS', value: 1.5 },
          ],
          exit_signals_remaining: [
            { signal: 'ODM 毛利率不跟上', triggered: false },
          ],
          data_quality: {
            snapshot_age_minutes: 47,
            val_confidence: 88,
            fields_filled_rate: 1,
          },
          chip_regime: { regime: '吸籌', rationale: '法人或投信買超且千張大戶持股上升' },
          source_citations: [{ source: 'docs/podcast/2026-05-27/...', level: 'A' }],
        })
      ).toBe(true)
    })

    it('accepts snapshot_age_minutes: null (unknown age — must not be coerced to 0)', () => {
      expect(
        validate({
          code: '3231',
          name: '緯創',
          primary_label: '便宜還沒被搶光',
          status: '主攻',
          signal_score: 82,
          decision_confidence: 0.5,
          trade_action: { primary: '觀望', rationale: 'snapshot_age unknown → treated as stale' },
          triggers_matched: [{ condition: 'x', status: 'PASS' }],
          exit_signals_remaining: [],
          data_quality: {
            snapshot_age_minutes: null,
            val_confidence: 88,
            fields_filled_rate: 1,
          },
          chip_regime: { regime: '投機', rationale: 'flow 與 holding 方向不一致或證據不足' },
          source_citations: [],
        })
      ).toBe(true)
    })

    it('rejects trade_action.primary outside enum', () => {
      expect(
        validate({
          code: '3231',
          name: '緯創',
          primary_label: '便宜還沒被搶光',
          status: '主攻',
          signal_score: 82,
          decision_confidence: 0.78,
          trade_action: { primary: 'BUY_NOW', rationale: '?' },
          triggers_matched: [{ condition: 'x', status: 'PASS' }],
          exit_signals_remaining: [],
          data_quality: {
            snapshot_age_minutes: 0,
            val_confidence: 0,
            fields_filled_rate: 0,
          },
          source_citations: [],
        })
      ).toBe(false)
    })
  })

  describe('research-notes.schema.json', () => {
    let validate
    beforeAll(async () => {
      const schema = await loadSchema('research-notes')
      validate = ajv.compile(schema)
    })

    it('accepts a valid frontmatter object', () => {
      expect(
        validate({
          spec_version: 'v1.260529.1640',
          selection_framework_version: 'v1.3',
          production_guideline_version: '2026-05-29',
          content_hash: 'a'.repeat(64),
          universe_version: '2026-05-29.001',
          universe_schema_version: 1,
          podcast_date: '2026-06-01',
          status: 'READY_FOR_USER_POLISH',
          trustworthy_for_recording: true,
        })
      ).toBe(true)
    })

    it('rejects unsupported universe_schema_version', () => {
      expect(
        validate({
          spec_version: 'v1.260529.1640',
          selection_framework_version: 'v1.3',
          production_guideline_version: '2026-05-29',
          content_hash: 'a'.repeat(64),
          universe_version: '2026-05-29.001',
          universe_schema_version: 99,
          podcast_date: '2026-06-01',
          status: 'READY_FOR_USER_POLISH',
          trustworthy_for_recording: true,
        })
      ).toBe(false)
    })
  })

  describe('podcast-cron-health.schema.json', () => {
    let validate
    beforeAll(async () => {
      const schema = await loadSchema('podcast-cron-health')
      validate = ajv.compile(schema)
    })

    it('accepts a valid health snapshot', () => {
      expect(
        validate({
          run_id: '20260601-1640',
          attempt_id: '20260601-1640-a01',
          level: 'L0',
          verdict: 'ADOPTED',
          as_of: '2026-06-01T16:40:00+08:00',
          max_age_sec: 86400,
          stale_after: '2026-06-02T16:40:00+08:00',
          snapshot_as_of: '2026-06-01',
          snapshot_freshness_status: 'fresh',
          snapshot_lag_trading_days: 0,
          cron_host_id: 'jcv-dev',
          sources_used: ['FinMind'],
          decision_rows: [
            {
              code: '3231',
              name: '緯創',
              label: '便宜還沒被搶光',
              status: '主攻',
              signal_score: 82,
              action: '加碼',
              rationale: 'demo',
              chip_regime: '吸籌',
              valuation_band: '🟢 便宜',
              dimensions: { value: 72, growth: 66, flow: 78, risk: 68 },
              trigger_lines: { hold: '續抱守 98', exit: '出場破 98' },
            },
          ],
        })
      ).toBe(true)
    })

    it('rejects level outside enum', () => {
      expect(
        validate({
          run_id: '20260601-1640',
          attempt_id: '20260601-1640-a01',
          level: 'YELLOW',
          verdict: 'ADOPTED',
          as_of: '2026-06-01T16:40:00+08:00',
          max_age_sec: 86400,
          stale_after: '2026-06-02T16:40:00+08:00',
          cron_host_id: 'jcv-dev',
        })
      ).toBe(false)
    })
  })

  // #1068: attempt 序號至少兩位、沒有上限（pad2 只補零不設上限，第 100 次是 a100）。
  describe('attempt_id digit width (both schemas)', () => {
    const RUN_LOG_BASE = {
      run_id: '20260601-1640',
      as_of: '2026-06-01T16:40:00+08:00',
      version: 'V1',
      level: 'L0',
      sources_used: [],
      duration_s: 0,
      verdict: 'ADOPTED',
    }
    const HEALTH_BASE = {
      run_id: '20260601-1640',
      level: 'L0',
      verdict: 'ADOPTED',
      as_of: '2026-06-01T16:40:00+08:00',
      max_age_sec: 86400,
      stale_after: '2026-06-02T16:40:00+08:00',
      cron_host_id: 'jcv-dev',
    }
    const cases = [
      ['run-log', RUN_LOG_BASE],
      ['podcast-cron-health', HEALTH_BASE],
    ]

    for (const [name, base] of cases) {
      describe(`${name}.schema.json`, () => {
        let validate
        beforeAll(async () => {
          validate = ajv.compile(await loadSchema(name))
        })

        for (const attemptId of ['20260601-1640-a100', '20260601-1640-a00']) {
          it(`accepts ${attemptId}`, () => {
            expect(validate({ ...base, attempt_id: attemptId })).toBe(true)
          })
        }

        for (const attemptId of ['20260601-1640-a1', '20260601-1640-a', '20260601-1640-a1x']) {
          it(`rejects ${attemptId}`, () => {
            expect(validate({ ...base, attempt_id: attemptId })).toBe(false)
          })
        }
      })
    }
  })
})
