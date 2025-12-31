// @ts-check

import fs from 'node:fs'
import fsPromises from 'node:fs/promises'
import path from 'node:path'
import { spawn } from 'node:child_process'
import {
  DEFAULT_WAKE_CONTINUE_PROMPT,
  VM_LLM_CLI,
  VM_LLM_MODEL,
  VM_PROJECT_PATH,
  VM_WAKE_LOG_DIR,
  WAKE_LOG_TAIL_BYTES,
} from './config.mjs'
import { recordLocalActivity } from './local-activity.mjs'

export function detectWakeCliKind(command = VM_LLM_CLI) {
  const value = path.basename(String(command || '').trim()).toLowerCase()
  if (value.includes('claude')) return 'claude'
  if (value.includes('qwen')) return 'qwen'
  if (value.includes('gemini')) return 'gemini'
  return 'custom'
}

export function buildWakePrompt(body) {
  const mode = String(body?.mode || '').trim().toLowerCase() === 'continue' ? 'continue' : 'command'
  const prompt = mode === 'continue'
    ? DEFAULT_WAKE_CONTINUE_PROMPT
    : String(body?.message || '').trim()
  return { mode, prompt }
}

export function buildWakeInvocation(prompt) {
  const cliKind = detectWakeCliKind()
  const command = String(VM_LLM_CLI || '').trim()
  if (!command) throw new Error('VM_LLM_CLI is not configured')
  if (cliKind === 'claude') {
    const args = ['--bare', '-p', '--output-format', 'text', '--permission-mode', 'bypassPermissions']
    if (VM_LLM_MODEL) args.push('--model', VM_LLM_MODEL)
    args.push(prompt)
    return {
      cliKind,
      command,
      args,
    }
  }
  if (cliKind === 'qwen') {
    const args = ['--auth-type', 'gemini', '-y']
    if (VM_LLM_MODEL) args.push('-m', VM_LLM_MODEL)
    args.push('-p', prompt)
    return {
      cliKind,
      command,
      args,
    }
  }
  if (cliKind === 'gemini') {
    const args = []
    if (VM_LLM_MODEL) args.push('-m')
    if (VM_LLM_MODEL) args.push(VM_LLM_MODEL)
    args.push('-y', '-p', prompt)
    return {
      cliKind,
      command,
      args,
    }
  }
  return {
    cliKind,
    command: 'bash',
    args: ['-lc', `${command} ${JSON.stringify(prompt)}`],
  }
}

export function wakeAgentLabel(cliKind) {
  if (cliKind === 'claude') return 'Claude Wake'
  if (cliKind === 'qwen') return 'Qwen Wake'
  if (cliKind === 'gemini') return 'Gemini Wake'
  return 'VM Wake'
}

export function updateWakeActivity(cliKind, status, message) {
  recordLocalActivity({
    agent: wakeAgentLabel(cliKind),
    status,
    message,
    timestamp: Date.now(),
    host: 'vm',
  })
}

export async function startWakeJob({ mode, prompt }) {
  const wakeId = Date.now()
  const logPath = path.join(VM_WAKE_LOG_DIR, `wake-${wakeId}.log`)
  const { cliKind, command, args } = buildWakeInvocation(prompt)
  const header = [
    `[WAKE_START] ${new Date().toISOString()}`,
    `mode=${mode}`,
    `cli=${cliKind}`,
    `cwd=${VM_PROJECT_PATH}`,
    `prompt=${prompt}`,
    '',
  ].join('\n')
  await fsPromises.writeFile(logPath, header, 'utf-8')

  const stdoutFd = fs.openSync(logPath, 'a')
  const stderrFd = fs.openSync(logPath, 'a')
  const child = spawn(command, args, {
    cwd: VM_PROJECT_PATH,
    detached: true,
    env: {
      ...process.env,
      PATH: [
        path.join(process.env.HOME || '/home/chenkuichen', '.local', 'bin'),
        process.env.PATH || '',
      ].filter(Boolean).join(':'),
    },
    stdio: ['ignore', stdoutFd, stderrFd],
  })
  fs.closeSync(stdoutFd)
  fs.closeSync(stderrFd)

  child.on('error', (error) => {
    fs.appendFile(logPath, `\n[WAKE_ERROR] ${error.message}\n`, () => {})
    updateWakeActivity(cliKind, 'failed', `Wake 啟動失敗：${error.message}`)
  })
  child.on('exit', (code, signal) => {
    fs.appendFile(
      logPath,
      `\n[WAKE_EXIT] code=${code ?? 'null'} signal=${signal ?? 'null'} finishedAt=${new Date().toISOString()}\n`,
      () => {},
    )
    updateWakeActivity(
      cliKind,
      code === 0 ? 'done' : 'failed',
      code === 0 ? 'Wake 任務已完成' : `Wake 任務退出 code=${code ?? 'null'}`,
    )
  })
  child.unref()

  updateWakeActivity(cliKind, 'working', `Wake 任務已送出：${mode === 'continue' ? 'continue runbook' : prompt}`)
  return { logPath, cliKind }
}

export async function readWakeLog(logId) {
  if (!/^\d+$/.test(String(logId || ''))) {
    throw Object.assign(new Error('invalid wake id'), { code: 'EINVAL' })
  }
  const logPath = path.join(VM_WAKE_LOG_DIR, `wake-${logId}.log`)
  const content = await fsPromises.readFile(logPath, 'utf-8')
  const trimmed = content.length > WAKE_LOG_TAIL_BYTES
    ? content.slice(-WAKE_LOG_TAIL_BYTES)
    : content
  return {
    logPath,
    content: trimmed,
    status: content.includes('[WAKE_EXIT]') ? 'finished' : 'running',
  }
}
