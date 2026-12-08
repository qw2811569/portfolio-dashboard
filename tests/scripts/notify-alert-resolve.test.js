import http from 'node:http'
import { mkdtemp, rm, stat, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { createHash } from 'node:crypto'
import { describe, expect, it, vi } from 'vitest'

import { resolveAlert } from '../../scripts/notify-alert.mjs'

const repository = 'qw2811569/portfolio-dashboard'
const dedupeKey = 'hpi-benchmark-2026-09-2'
const marker = (key) => `<!-- ops-alert-dedupe:${key} -->`

function fakeGh({ pages = [[]], fail = () => false } = {}) {
  const calls = []
  const execFile = vi.fn((_command, args, _options, callback) => {
    calls.push(args)
    if (fail(args)) {
      callback(new Error('gh failed'), '', 'gh failed')
      return
    }
    if (args[0] === 'api') {
      const page = Number(new URL(`https://api.github.com/${args[1]}`).searchParams.get('page'))
      callback(null, JSON.stringify(pages[page - 1] || []), '')
      return
    }
    if (args[0] === 'issue' && ['comment', 'close'].includes(args[1])) {
      callback(null, '', '')
      return
    }
    callback(new Error(`unexpected gh command: ${args.join(' ')}`), '', '')
  })
  return { calls, execFile }
}

function deps(execFile) {
  return {
    execFileImpl: execFile,
    env: { GITHUB_TOKEN: 'test-token', GITHUB_REPOSITORY: repository },
    gh: 'gh',
    repository,
    logger: { warn: vi.fn() },
  }
}

describe('resolveAlert', () => {
  it('comments before closing only the open issue with the exact body marker', async () => {
    const { calls, execFile } = fakeGh({
      pages: [
        [
          { number: 1, body: marker('hpi-benchmark-2026-09-24') },
          { number: 2, body: `Evidence mentions ops-alert-dedupe:${dedupeKey} without a marker` },
          { number: 3, body: marker(dedupeKey) },
          { number: 4, body: marker(dedupeKey), pull_request: { url: 'https://example.test/pr' } },
        ],
      ],
    })

    expect(await resolveAlert({ dedupeKey, comment: 'Recovered' }, deps(execFile))).toEqual({
      ok: true,
      resolved: [3],
    })
    expect(calls.map((args) => args.slice(0, 3))).toEqual([
      ['api', expect.stringContaining('state=open')],
      ['issue', 'comment', '3'],
      ['issue', 'close', '3'],
    ])
    expect(calls[1]).toContain('Recovered')
  })

  it('searches beyond the first 20 open issues', async () => {
    const firstPage = Array.from({ length: 20 }, (_, index) => ({
      number: index + 1,
      body: marker(`other-${index}`),
    }))
    const { calls, execFile } = fakeGh({
      pages: [firstPage, [{ number: 21, body: marker(dedupeKey) }]],
    })

    expect(await resolveAlert({ dedupeKey }, deps(execFile))).toEqual({ ok: true, resolved: [21] })
    expect(calls.filter((args) => args[0] === 'api')).toHaveLength(2)
    expect(calls.find((args) => args[0] === 'issue' && args[1] === 'close')?.[2]).toBe('21')
  })

  it('reports no open match only after a successful complete search', async () => {
    const { calls, execFile } = fakeGh({ pages: [[{ number: 8, body: marker('other') }]] })
    expect(await resolveAlert({ dedupeKey }, deps(execFile))).toEqual({ ok: true, resolved: [] })
    expect(calls).toHaveLength(1)
  })

  it('reports a later page failure and does not close earlier matches', async () => {
    const firstPage = Array.from({ length: 20 }, (_, index) => ({
      number: index + 1,
      body: index === 0 ? marker(dedupeKey) : marker(`other-${index}`),
    }))
    const { calls, execFile } = fakeGh({
      pages: [firstPage],
      fail: (args) => args[0] === 'api' && args[1].includes('page=2'),
    })

    expect(await resolveAlert({ dedupeKey }, deps(execFile))).toEqual({
      ok: false,
      reason: 'issue_list_failed',
    })
    expect(calls.every((args) => args[0] === 'api')).toBe(true)
  })

  it('treats an invalid API response as a failed search', async () => {
    const { execFile } = fakeGh({ pages: [{ message: 'unexpected response' }] })
    expect(await resolveAlert({ dedupeKey }, deps(execFile))).toEqual({
      ok: false,
      reason: 'issue_list_failed',
    })
  })

  it('reports comment and close failures', async () => {
    for (const command of ['comment', 'close']) {
      const { calls, execFile } = fakeGh({
        pages: [[{ number: 7, body: marker(dedupeKey) }]],
        fail: (args) => args[0] === 'issue' && args[1] === command,
      })
      expect(await resolveAlert({ dedupeKey, comment: 'Recovered' }, deps(execFile))).toEqual({
        ok: false,
        reason: `issue_${command}_failed`,
      })
      if (command === 'comment') {
        expect(calls.some((args) => args[1] === 'close')).toBe(false)
      }
    }
  })

  it('reports missing token without calling gh', async () => {
    const { execFile } = fakeGh()
    expect(
      await resolveAlert(
        { dedupeKey },
        { ...deps(execFile), env: { GITHUB_REPOSITORY: repository } }
      )
    ).toEqual({ ok: false, reason: 'missing_github_token' })
    expect(execFile).not.toHaveBeenCalled()
  })

  it('sends recovery notice via Telegram and clears dedupe marker when GITHUB_TOKEN is absent', async () => {
    const sent = []
    const server = http.createServer((req, res) => {
      let body = ''
      req.setEncoding('utf8')
      req.on('data', (chunk) => {
        body += chunk
      })
      req.on('end', () => {
        sent.push(JSON.parse(body))
        res.writeHead(200, { 'Content-Type': 'application/json' })
        res.end(JSON.stringify({ ok: true, result: { message_id: 91 } }))
      })
    })
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
    const apiBase = `http://127.0.0.1:${server.address().port}`
    const dedupeDir = await mkdtemp(path.join(os.tmpdir(), 'resolve-tg-dedupe-'))
    const markerFile = path.join(
      dedupeDir,
      `${createHash('sha256').update(dedupeKey, 'utf8').digest('hex')}.json`
    )
    await writeFile(markerFile, JSON.stringify({ dedupeKey }), 'utf8')
    const { execFile } = fakeGh()

    try {
      const result = await resolveAlert(
        { dedupeKey, comment: 'Recovered' },
        {
          execFileImpl: execFile,
          env: {
            TELEGRAM_BOT_TOKEN: '123456:TEST_SYNTHETIC_BOT_SECRET',
            TELEGRAM_CHAT_ID: '99887766',
            TELEGRAM_API_BASE: apiBase,
            OPS_ALERT_DEDUPE_DIR: dedupeDir,
          },
          logger: { warn: vi.fn() },
        }
      )
      expect(result).toEqual({ ok: true, resolved: [], channel: 'telegram' })
      expect(execFile).not.toHaveBeenCalled()
      expect(sent).toHaveLength(1)
      expect(sent[0].text).toContain(`[ops-alert] RESOLVED ${dedupeKey}`)
      expect(sent[0].text).toContain('Recovered')
      await expect(stat(markerFile)).rejects.toMatchObject({ code: 'ENOENT' })
    } finally {
      await rm(dedupeDir, { recursive: true, force: true })
      await new Promise((resolve) => server.close(resolve))
    }
  })

  it('preserves Telegram dedupe marker when recovery notice send fails', async () => {
    const dedupeDir = await mkdtemp(path.join(os.tmpdir(), 'resolve-tg-fail-'))
    const markerFile = path.join(
      dedupeDir,
      `${createHash('sha256').update(dedupeKey, 'utf8').digest('hex')}.json`
    )
    await writeFile(markerFile, JSON.stringify({ dedupeKey }), 'utf8')

    try {
      const result = await resolveAlert(
        { dedupeKey, comment: 'Recovered' },
        {
          fetchImpl: vi.fn(async () => new Response('upstream error', { status: 500 })),
          env: {
            TELEGRAM_BOT_TOKEN: '123456:TEST_SYNTHETIC_BOT_SECRET',
            TELEGRAM_CHAT_ID: '99887766',
            OPS_ALERT_DEDUPE_DIR: dedupeDir,
          },
          logger: { warn: vi.fn() },
        }
      )
      expect(result).toEqual({
        ok: false,
        resolved: [],
        channel: 'telegram',
        reason: 'telegram_send_failed',
      })
      const stillThere = await stat(markerFile)
      expect(stillThere.isFile()).toBe(true)
    } finally {
      await rm(dedupeDir, { recursive: true, force: true })
    }
  })

  it('truncates overlong recovery comments to 4000 chars and omits reason when gh is absent after Telegram ok', async () => {
    const sent = []
    const fetchImpl = vi.fn(async (_url, init) => {
      sent.push(JSON.parse(init.body))
      return new Response(JSON.stringify({ ok: true, result: { message_id: 92 } }), { status: 200 })
    })
    const { execFile } = fakeGh({ fail: () => true })

    const result = await resolveAlert(
      { dedupeKey, comment: 'x'.repeat(5000) },
      {
        fetchImpl,
        execFileImpl: execFile,
        ghCandidates: ['/nonexistent/gh'],
        env: {
          GITHUB_TOKEN: 'gh-token',
          GITHUB_REPOSITORY: 'qw2811569/portfolio-dashboard',
          TELEGRAM_BOT_TOKEN: '123456:TEST_SYNTHETIC_BOT_SECRET',
          TELEGRAM_CHAT_ID: '99887766',
        },
        logger: { warn: vi.fn() },
      }
    )

    expect(sent).toHaveLength(1)
    expect(sent[0].text.length).toBeLessThanOrEqual(4000)
    expect(sent[0].text.endsWith('...[truncated]')).toBe(true)
    expect(result).toEqual({ ok: true, resolved: [], channel: 'telegram' })
    expect('reason' in result).toBe(false)
  })
})
