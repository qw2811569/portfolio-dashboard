// @ts-check

import { spawn } from 'node:child_process'
import { MAX_BUFFER_LINES, WORKSPACE_ROOT } from './config.mjs'
import { processes, sessions, wsClients } from './state.mjs'
import { isPrivateWsOutboundMessage } from './auth.mjs'
import { log } from './logging.mjs'

export const AGENT_PROFILES = [
  { id: 'claude', name: 'Claude Code', icon: '🟠', color: '#E87B35', patterns: [/claude/i, /anthropic/i] },
  { id: 'codex', name: 'Codex CLI', icon: '🟢', color: '#10A37F', patterns: [/codex/i, /openai/i] },
  { id: 'qwen', name: 'Qwen', icon: '🔵', color: '#615EFF', patterns: [/qwen/i, /tongyi/i] },
  { id: 'gemini', name: 'Gemini', icon: '🔴', color: '#EA4335', patterns: [/gemini/i, /google/i] },
  { id: 'copilot', name: 'Copilot', icon: '⚪', color: '#6E40C9', patterns: [/copilot/i, /github/i] },
]

const sessionLifecycleHooks = {
  onSessionOpened: () => {},
  onSessionClosed: () => {},
}

export function setSessionLifecycleHooks(hooks) {
  if (typeof hooks?.onSessionOpened === 'function') sessionLifecycleHooks.onSessionOpened = hooks.onSessionOpened
  if (typeof hooks?.onSessionClosed === 'function') sessionLifecycleHooks.onSessionClosed = hooks.onSessionClosed
}

export function detectAgent(name) {
  for (const p of AGENT_PROFILES) {
    for (const re of p.patterns) if (re.test(name)) return p
  }
  return { id: 'unknown', name, icon: '⬜', color: '#888888', patterns: [] }
}

export function stripAnsi(str) {
  return str.replace(/\x1b\[[0-9;]*[a-zA-Z]/g, '')
    .replace(/\x1b\][^\x07]*\x07/g, '')
    .replace(/[\x00-\x09\x0b\x0c\x0e-\x1f]/g, '')
}

export function createSession(name, command, args = []) {
  const id = `proc_${name}_${Date.now()}`
  const agent = detectAgent(name)

  const session = {
    id,
    terminalName: name,
    agent,
    buffer: [],
    lastActivity: Date.now(),
    isActive: true,
  }
  sessions.set(id, session)

  const proc = spawn(command, args, {
    cwd: WORKSPACE_ROOT,
    shell: true,
    env: { ...process.env, TERM: 'xterm-256color' },
  })
  processes.set(id, proc)

  const onData = (data) => {
    const cleaned = stripAnsi(data.toString())
    if (!cleaned.trim()) return
    const lines = cleaned.split('\n').filter(l => l.trim())
    for (const line of lines) {
      session.buffer.push(line)
      if (session.buffer.length > MAX_BUFFER_LINES) session.buffer.shift()
    }
    session.lastActivity = Date.now()

    if (session.agent.id === 'unknown') {
      for (const p of AGENT_PROFILES) {
        for (const re of p.patterns) {
          if (re.test(cleaned)) {
            session.agent = p
            broadcast({ type: 'session:update', session: serializeSession(session) })
            break
          }
        }
      }
    }

    broadcast({ type: 'terminal:data', sessionId: id, data: cleaned, timestamp: Date.now() })
  }

  proc.stdout?.on('data', onData)
  proc.stderr?.on('data', onData)

  proc.on('exit', (code) => {
    session.isActive = false
    processes.delete(id)
    broadcast({ type: 'session:close', sessionId: id })
    sessionLifecycleHooks.onSessionClosed()
    log(`Process exited: ${name} (code ${code})`)
  })

  broadcast({ type: 'session:open', session: serializeSession(session) })
  sessionLifecycleHooks.onSessionOpened()
  log(`Process started: ${name} → ${command} ${args.join(' ')}`)

  return session
}

export function sendToSession(sessionId, text) {
  const proc = processes.get(sessionId)
  const session = sessions.get(sessionId)
  if (!proc || !session?.isActive) return false
  proc.stdin?.write(text + '\n')
  log(`Sent to ${session.agent.name}: ${text.substring(0, 80)}...`)
  return true
}

export function broadcast(data) {
  const json = JSON.stringify(data)
  for (const ws of wsClients) {
    if (ws.readyState !== 1) continue
    if (isPrivateWsOutboundMessage(data) && !ws.authTokenKind) continue
    ws.send(json)
  }
}

export function serializeSession(s) {
  return {
    id: s.id, terminalName: s.terminalName,
    agent: { id: s.agent.id, name: s.agent.name, icon: s.agent.icon, color: s.agent.color },
    bufferLength: s.buffer.length, lastLines: s.buffer.slice(-20),
    lastActivity: s.lastActivity, isActive: s.isActive,
  }
}
