// @ts-check
// Linux only: flock plus /proc boot/start identity are part of the locking contract.
import {
  openSync,
  closeSync,
  writeFileSync,
  fsyncSync,
  renameSync,
  unlinkSync,
  lstatSync,
  readFileSync,
  existsSync,
} from 'node:fs'
import { join, dirname } from 'node:path'
import { randomUUID } from 'node:crypto'
import { spawnSync } from 'node:child_process'
import { fail, json, hash } from './raw-number-inventory.mjs'
// PID alone cannot identify a lock owner: Linux boot id + /proc start time pin the owner.
function owner(pid = process.pid) {
  return {
    pid,
    boot: readFileSync('/proc/sys/kernel/random/boot_id', 'utf8').trim(),
    start: readFileSync(`/proc/${pid}/stat`, 'utf8').split(') ')[1].split(' ')[19],
  }
}
function dead(record) {
  if (record.boot !== owner().boot) return true
  try {
    return owner(record.pid).start !== record.start
  } catch (error) {
    if (error.code === 'ENOENT') return true
    throw error
  }
}
export function requireLinux(platform = process.platform) {
  if (platform !== 'linux')
    fail('UNSUPPORTED_PLATFORM', 'raw-number ratchet requires Linux (flock and /proc)')
}
export function atomicWrite(root, file, value, recheck = () => {}) {
  requireLinux()
  // Linux flock is attached to the shared open-file description inherited by child fd 3.
  // The parent keeps it until close, serializing both normal acquisition and dead-owner recovery.
  const mutex = openSync(dirname(join(root, file)), 'r')
  try {
    const lock = spawnSync('flock', ['-n', '3'], { stdio: ['ignore', 'pipe', 'pipe', mutex] })
    if (lock.error) fail('TOOL_ERROR', `flock: ${lock.error.message}`)
    if (lock.status !== 0) fail('UPDATE_LOCKED', 'another writer holds the config directory')
    return writeLocked(root, file, value, recheck)
  } finally {
    closeSync(mutex)
  }
}
function writeLocked(root, file, value, recheck = () => {}) {
  const target = join(root, file),
    dir = dirname(target),
    lock = `${target}.lock`
  let cursor = root
  for (const part of file.split('/').slice(0, -1)) {
    cursor = join(cursor, part)
    if (lstatSync(cursor).isSymbolicLink()) fail('NON_REGULAR_SOURCE', cursor)
  }
  if (existsSync(target) && lstatSync(target).isSymbolicLink()) fail('NON_REGULAR_SOURCE', file)
  const token = randomUUID(),
    record = { ...owner(), token, temp: `${file}.${token}.tmp` },
    text = json(record)
  let fd
  try {
    fd = openSync(lock, 'wx', 0o600)
  } catch (error) {
    if (error.code !== 'EEXIST') throw error
    if (lstatSync(lock).isSymbolicLink()) fail('UPDATE_LOCKED', 'foreign symlink lock')
    let old
    try {
      old = JSON.parse(readFileSync(lock, 'utf8'))
    } catch {
      fail('UPDATE_LOCKED', 'foreign sentinel')
    }
    if (
      !Number.isSafeInteger(old.pid) ||
      old.pid < 1 ||
      !/^[a-f0-9-]{36}$/.test(old.boot) ||
      !/^\d+$/.test(old.start) ||
      !/^[a-f0-9-]{36}$/.test(old.token) ||
      Object.keys(old).sort().join(',') !== 'boot,pid,start,temp,token' ||
      old.temp !== `${file}.${old.token}.tmp` ||
      !dead(old)
    )
      fail('UPDATE_LOCKED', 'owner still alive or foreign lock')
    if (existsSync(join(root, old.temp))) unlinkSync(join(root, old.temp))
    unlinkSync(lock)
    fd = openSync(lock, 'wx', 0o600)
  }
  let tmp
  try {
    writeFileSync(fd, text)
    fsyncSync(fd)
    closeSync(fd)
    fd = null
    recheck()
    tmp = openSync(join(root, record.temp), 'wx', 0o600)
    writeFileSync(tmp, json(value))
    fsyncSync(tmp)
    closeSync(tmp)
    tmp = null
    recheck()
    if (hash(readFileSync(lock, 'utf8')) !== hash(text)) fail('UPDATE_LOCKED', 'lock changed')
    renameSync(join(root, record.temp), target)
    const parent = openSync(dir, 'r')
    try {
      fsyncSync(parent)
    } finally {
      closeSync(parent)
    }
  } finally {
    if (fd !== null && fd !== undefined) closeSync(fd)
    if (tmp !== undefined && tmp !== null) closeSync(tmp)
    if (existsSync(join(root, record.temp))) unlinkSync(join(root, record.temp))
    if (existsSync(lock) && readFileSync(lock, 'utf8') === text) unlinkSync(lock)
  }
}
