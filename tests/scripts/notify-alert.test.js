import http from 'node:http'
import { mkdtemp, readdir, rm } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import { notifyAlert } from '../../scripts/notify-alert.mjs'

const baseInput = {
  title: 'deep-scan 2 P0 problems blocking deploy',
  body: '## Evidence\n\n- Report: `.tmp/deep-scan/latest.json`\n\n## Recommendation\n\nFix P0s.',
  severity: 'P0',
  dedupeKey: 'deep-scan-blocks-deploy-2026-05',
  labels: ['deep-scan'],
}

function createExecFileMock({ issues = [], ghMissing = false } = {}) {
  const calls = []
  const execFile = vi.fn((command, args, _options, callback) => {
    calls.push({ command, args })

    if (args[0] === '--version') {
      if (ghMissing) {
        const error = new Error('spawn gh ENOENT')
        error.code = 'ENOENT'
        callback(error, '', '')
        return
      }
      callback(null, 'gh version 2.0.0\n', '')
      return
    }

    if (command === 'git') {
      callback(null, 'git@github.com:qw2811569/portfolio-dashboard.git\n', '')
      return
    }

    // Existing-issue lookup reads the REST open-issue list page by page (exact body marker).
    if (args[0] === 'api') {
      const page = Number(/[?&]page=(\d+)/.exec(args[1])?.[1] || 1)
      callback(null, JSON.stringify(issues.slice((page - 1) * 20, page * 20)), '')
      return
    }

    if (args[0] === 'issue' && args[1] === 'create') {
      callback(null, 'https://github.com/qw2811569/portfolio-dashboard/issues/123\n', '')
      return
    }

    if (args[0] === 'issue' && args[1] === 'comment') {
      callback(null, '', '')
      return
    }

    callback(new Error(`unexpected command: ${command} ${args.join(' ')}`), '', '')
  })

  return { execFile, calls }
}

function warnLogger() {
  return { warn: vi.fn() }
}

describe('scripts/notify-alert.mjs', () => {
  it('creates a GitHub issue when no open dedupe issue exists', async () => {
    const { execFile, calls } = createExecFileMock()

    const result = await notifyAlert(baseInput, {
      execFile,
      env: { GITHUB_TOKEN: 'token', GITHUB_REPOSITORY: 'qw2811569/portfolio-dashboard' },
      now: new Date('2026-05-15T00:00:00.000Z'),
      logger: warnLogger(),
    })

    expect(result).toMatchObject({
      ok: true,
      action: 'created',
      url: 'https://github.com/qw2811569/portfolio-dashboard/issues/123',
    })

    const createCall = calls.find((call) => call.args[0] === 'issue' && call.args[1] === 'create')
    expect(createCall).toBeTruthy()
    expect(createCall.args).toEqual(
      expect.arrayContaining(['--repo', 'qw2811569/portfolio-dashboard'])
    )
    expect(createCall.args).toEqual(expect.arrayContaining(['--label', 'ops-alert']))
    expect(createCall.args).toEqual(expect.arrayContaining(['--label', 'P0']))
    expect(createCall.args).toEqual(expect.arrayContaining(['--label', 'deep-scan']))
    expect(createCall.args[createCall.args.indexOf('--title') + 1]).toBe(
      '[ops-alert] P0 deep-scan 2 P0 problems blocking deploy'
    )
    expect(createCall.args[createCall.args.indexOf('--body') + 1]).toContain(
      '<!-- ops-alert-dedupe:deep-scan-blocks-deploy-2026-05 -->'
    )
  })

  it('comments on an existing open dedupe issue instead of creating a duplicate', async () => {
    const { execFile, calls } = createExecFileMock({
      issues: [
        {
          number: 44,
          title: '[ops-alert] P0 deep-scan',
          body: 'details\n\n<!-- ops-alert-dedupe:deep-scan-blocks-deploy-2026-05 -->\n',
          html_url: 'https://github.com/qw2811569/portfolio-dashboard/issues/44',
        },
      ],
    })

    const result = await notifyAlert(baseInput, {
      execFile,
      env: { GITHUB_TOKEN: 'token', GITHUB_REPOSITORY: 'qw2811569/portfolio-dashboard' },
      now: new Date('2026-05-15T01:00:00.000Z'),
      logger: warnLogger(),
    })

    expect(result).toMatchObject({
      ok: true,
      action: 'commented',
      issueNumber: 44,
    })
    expect(calls.some((call) => call.args[0] === 'issue' && call.args[1] === 'create')).toBe(false)
    const commentCall = calls.find((call) => call.args[0] === 'issue' && call.args[1] === 'comment')
    expect(commentCall.args[2]).toBe('44')
    expect(commentCall.args[commentCall.args.indexOf('--body') + 1]).toContain('## Alert update')
  })

  it('skips cleanly when GITHUB_TOKEN is absent', async () => {
    const { execFile } = createExecFileMock()
    const logger = warnLogger()

    const result = await notifyAlert(baseInput, {
      execFile,
      env: { GITHUB_REPOSITORY: 'qw2811569/portfolio-dashboard' },
      logger,
    })

    expect(result).toEqual({ skipped: true, reason: 'missing_github_token' })
    expect(execFile).not.toHaveBeenCalled()
    expect(logger.warn).toHaveBeenCalledWith('[ops-alert] GITHUB_TOKEN is not set; notify skipped')
  })

  it('skips cleanly when gh CLI is unavailable', async () => {
    const { execFile } = createExecFileMock({ ghMissing: true })
    const logger = warnLogger()

    const result = await notifyAlert(baseInput, {
      execFile,
      env: { GITHUB_TOKEN: 'token', GITHUB_REPOSITORY: 'qw2811569/portfolio-dashboard' },
      logger,
    })

    expect(result).toEqual({ skipped: true, reason: 'missing_gh_cli' })
    expect(logger.warn).toHaveBeenCalledWith('[ops-alert] gh CLI not found; notify skipped')
  })

  it('auto-adds ops-alert and severity labels for P0, P1, and P2', async () => {
    for (const severity of ['P0', 'P1', 'P2']) {
      const { execFile, calls } = createExecFileMock()

      await notifyAlert(
        {
          ...baseInput,
          title: `${severity} alert`,
          severity,
          dedupeKey: `severity-${severity}`,
          labels: ['server-health'],
        },
        {
          execFile,
          env: { GITHUB_TOKEN: 'token', GITHUB_REPOSITORY: 'qw2811569/portfolio-dashboard' },
          logger: warnLogger(),
        }
      )

      const createCall = calls.find((call) => call.args[0] === 'issue' && call.args[1] === 'create')
      expect(createCall.args).toEqual(expect.arrayContaining(['--label', 'ops-alert']))
      expect(createCall.args).toEqual(expect.arrayContaining(['--label', severity]))
      expect(createCall.args).toEqual(expect.arrayContaining(['--label', 'server-health']))
    }
  })
  // PR-HPI-3g R9: the lookup is exact and complete, not a tokenised, capped search.
  it('finds its own issue past the first 20 open issues and comments instead of creating', async () => {
    const filler = Array.from({ length: 25 }, (_, i) => ({
      number: 100 + i,
      body: `<!-- ops-alert-dedupe:other-${i} -->`,
    }))
    const { execFile, calls } = createExecFileMock({
      issues: [
        ...filler,
        {
          number: 200,
          body: '<!-- ops-alert-dedupe:deep-scan-blocks-deploy-2026-05 -->',
          html_url: 'https://github.com/x/y/issues/200',
        },
      ],
    })
    const result = await notifyAlert(baseInput, {
      execFile,
      env: { GITHUB_TOKEN: 'token', GITHUB_REPOSITORY: 'qw2811569/portfolio-dashboard' },
      now: new Date('2026-05-15T01:00:00.000Z'),
      logger: warnLogger(),
    })
    expect(result).toMatchObject({ ok: true, action: 'commented', issueNumber: 200 })
    expect(calls.some((call) => call.args[0] === 'issue' && call.args[1] === 'create')).toBe(false)
  })

  it('a longer key that merely starts with ours is not our issue: a new one is created', async () => {
    const { execFile, calls } = createExecFileMock({
      issues: [
        { number: 45, body: '<!-- ops-alert-dedupe:deep-scan-blocks-deploy-2026-05-extra -->' },
      ],
    })
    const result = await notifyAlert(baseInput, {
      execFile,
      env: { GITHUB_TOKEN: 'token', GITHUB_REPOSITORY: 'qw2811569/portfolio-dashboard' },
      now: new Date('2026-05-15T01:00:00.000Z'),
      logger: warnLogger(),
    })
    expect(result).toMatchObject({ ok: true, action: 'created' })
    expect(calls.some((call) => call.args[0] === 'issue' && call.args[1] === 'comment')).toBe(false)
  })

  it('sends to Telegram without GITHUB_TOKEN using a local HTTP server and deduplicates via OPS_ALERT_DEDUPE_DIR', async () => {
    const requests = []
    const server = http.createServer((req, res) => {
      let body = ''
      req.setEncoding('utf8')
      req.on('data', (chunk) => {
        body += chunk
      })
      req.on('end', () => {
        requests.push({ url: req.url, method: req.method, body: JSON.parse(body) })
        res.writeHead(200, { 'Content-Type': 'application/json' })
        res.end(JSON.stringify({ ok: true, result: { message_id: 77 } }))
      })
    })
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
    const address = server.address()
    const apiBase = `http://127.0.0.1:${address.port}`
    const dedupeDir = await mkdtemp(path.join(os.tmpdir(), 'notify-tg-dedupe-'))
    const { execFile } = createExecFileMock()
    const logger = warnLogger()

    try {
      const env = {
        NODE_ENV: 'production',
        TELEGRAM_BOT_TOKEN: '123456:TEST_SYNTHETIC_BOT_SECRET',
        TELEGRAM_CHAT_ID: '99887766',
        TELEGRAM_API_BASE: apiBase,
        OPS_ALERT_DEDUPE_DIR: dedupeDir,
      }
      const first = await notifyAlert(baseInput, {
        execFile,
        env,
        now: new Date('2026-12-08T10:00:00.000Z'),
        logger,
      })
      expect(first).toMatchObject({
        ok: true,
        action: 'sent',
        channel: 'telegram',
        messageId: 77,
      })
      expect(execFile).not.toHaveBeenCalled()
      expect(requests).toHaveLength(1)
      expect(requests[0]).toMatchObject({
        method: 'POST',
        url: '/bot123456:TEST_SYNTHETIC_BOT_SECRET/sendMessage',
        body: {
          chat_id: '99887766',
        },
      })
      expect(requests[0].body.text).toContain('[ops-alert] P0 deep-scan')
      expect(requests[0].body.text).toContain(baseInput.dedupeKey)

      const second = await notifyAlert(baseInput, {
        execFile,
        env,
        now: new Date('2026-12-08T10:05:00.000Z'),
        logger,
      })
      expect(second).toMatchObject({
        ok: true,
        action: 'deduped',
        channel: 'telegram',
      })
      expect(requests).toHaveLength(1)
    } finally {
      await rm(dedupeDir, { recursive: true, force: true })
      await new Promise((resolve) => server.close(resolve))
    }
  })

  it('still succeeds via Telegram in dual-channel mode when gh CLI is missing', async () => {
    const server = http.createServer((_req, res) => {
      res.writeHead(200, { 'Content-Type': 'application/json' })
      res.end(JSON.stringify({ ok: true, result: { message_id: 88 } }))
    })
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
    const apiBase = `http://127.0.0.1:${server.address().port}`
    const { execFile } = createExecFileMock({ ghMissing: true })

    try {
      const result = await notifyAlert(baseInput, {
        execFile,
        env: {
          GITHUB_TOKEN: 'gh-token',
          GITHUB_REPOSITORY: 'qw2811569/portfolio-dashboard',
          TELEGRAM_BOT_TOKEN: '123456:TEST_SYNTHETIC_BOT_SECRET',
          TELEGRAM_CHAT_ID: '99887766',
          TELEGRAM_API_BASE: apiBase,
        },
        logger: warnLogger(),
      })
      expect(result).toMatchObject({
        ok: true,
        action: 'sent',
        channel: 'telegram',
        messageId: 88,
      })
    } finally {
      await new Promise((resolve) => server.close(resolve))
    }
  })

  it('scrubs TELEGRAM_BOT_TOKEN (raw, URL-encoded, and /bot path segment) from warning logs when Telegram send fails', async () => {
    const botToken = '123456:SECRET_SHOULD_NOT_LEAK'
    const logger = warnLogger()
    const fetchImpl = vi.fn(async () => {
      throw new Error(
        `request to https://api.telegram.org/bot${botToken}/sendMessage?t=${encodeURIComponent(botToken)} failed`
      )
    })

    const result = await notifyAlert(baseInput, {
      fetchImpl,
      env: {
        TELEGRAM_BOT_TOKEN: botToken,
        TELEGRAM_CHAT_ID: '99887766',
      },
      logger,
    })

    expect(result).toMatchObject({ skipped: true, reason: 'telegram_send_failed' })
    expect(logger.warn).toHaveBeenCalled()
    const dumped = JSON.stringify(logger.warn.mock.calls)
    expect(dumped).not.toContain(botToken)
    expect(dumped).not.toContain(encodeURIComponent(botToken))
    expect(dumped).toContain('/bot[REDACTED]')
  })

  it('treats HTTP 200 non-JSON or missing ok:true body as failed without writing a dedupe marker', async () => {
    const dedupeDir = await mkdtemp(path.join(os.tmpdir(), 'notify-tg-malformed-200-'))
    const responses = ['<html>bad gateway</html>', JSON.stringify({ result: { message_id: 1 } })]

    try {
      for (const body of responses) {
        const result = await notifyAlert(baseInput, {
          fetchImpl: vi.fn(async () => new Response(body, { status: 200 })),
          env: {
            TELEGRAM_BOT_TOKEN: '123456:TEST_SYNTHETIC_BOT_SECRET',
            TELEGRAM_CHAT_ID: '99887766',
            OPS_ALERT_DEDUPE_DIR: dedupeDir,
          },
          logger: warnLogger(),
        })
        expect(result).toMatchObject({ skipped: true, reason: 'telegram_send_failed' })
        expect(await readdir(dedupeDir)).toEqual([])
      }
    } finally {
      await rm(dedupeDir, { recursive: true, force: true })
    }
  })
})
