#!/usr/bin/env node
// 讀本地 packet JSON 檔，發布進共用研究 packet store（immutable + latest 指標）。
// private repo 的 research prepare 流程實際呼叫這支：先在本機產出符合
// shared-research/v1 schema 的 JSON 檔，再用 --packet 指給這支發布。
// 不新增 bucket/憑證/部署——沿用 api/_lib/research-store.js 既有的 env 設定。
//
// 用法：
//   node scripts/publish-shared-research.mjs --packet <path>
//   node scripts/publish-shared-research.mjs --packet <path> --dry-run   # 只驗證，不寫入
//   node scripts/publish-shared-research.mjs --packet <path> --vm        # Mac→VM：本機驗證
//     後把同一份 packet 走 ssh stdin 送到 jcv-dev 現行 release，由遠端那份自己重跑一次
//     （見 --env-dir）；ssh exit 0 不代表成功，看遠端回的 publishStatus/latestPointsHere。
//   node scripts/publish-shared-research.mjs --packet - --env-dir <dir> # 給 --vm 內部
//     ssh 呼叫用的「遠端葉」模式：先從 <dir>/.env.local 載入 env，再 dynamic import
//     researchStore（絕對不能讓 static import 搶在 env 載入之前就讀到預設值）。
//
// research-store.js 在 module 載入當下就會讀 process.env 決定走哪個 backend，所以本檔
// 對 shared-research.js／research-store.js 一律 dynamic import，且只在需要時才 import——
// 要是頂層 static import，--env-dir 載入的 env 永遠來不及生效。
import { readFile } from 'node:fs/promises'
import { existsSync } from 'node:fs'
import {
  DEFAULT_VM_SSH_TARGET,
  defaultVmSshKeyPath,
  publishPacketOverSsh,
  resolveRemoteReleaseDir,
  loadVmRuntimeEnvironment,
} from './lib/publish-shared-research-vm.mjs'

export function parseArgs(argv) {
  const args = {
    packet: null,
    dryRun: false,
    vm: false,
    sshTarget: null,
    sshKey: null,
    envDir: null,
    runtimeEnv: null,
  }
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]
    if (arg === '--packet') args.packet = argv[++i]
    else if (arg === '--dry-run') args.dryRun = true
    else if (arg === '--vm') args.vm = true
    else if (arg === '--ssh-target') args.sshTarget = argv[++i]
    else if (arg === '--ssh-key') args.sshKey = argv[++i]
    else if (arg === '--env-dir') args.envDir = argv[++i]
    else if (arg === '--runtime-env') args.runtimeEnv = argv[++i]
  }
  return args
}

async function readStdin(stdin = process.stdin) {
  const chunks = []
  for await (const chunk of stdin) chunks.push(chunk)
  return Buffer.concat(chunks.map((c) => (Buffer.isBuffer(c) ? c : Buffer.from(c)))).toString('utf8')
}

export async function main({
  argv = process.argv.slice(2),
  store = null,
  readFileImpl = readFile,
  readStdinImpl = readStdin,
  existsSyncImpl = existsSync,
  spawnImpl = undefined,
  env = process.env,
  logger = console,
} = {}) {
  const { packet: packetPath, dryRun, vm, sshTarget, sshKey, envDir, runtimeEnv } = parseArgs(argv)
  if (!packetPath) {
    throw new Error('[publish-shared-research] --packet <path> is required (use "-" to read stdin)')
  }

  const raw = packetPath === '-' ? await readStdinImpl() : await readFileImpl(packetPath, 'utf8')
  let packet
  try {
    packet = JSON.parse(raw)
  } catch (error) {
    throw new Error(`[publish-shared-research] ${packetPath === '-' ? 'stdin' : packetPath} is not valid JSON: ${error.message}`)
  }

  // 只有「遠端葉」呼叫（--env-dir，本檔被 --vm 那端用 ssh 重新 spawn 出來的那一份）才需要
  // 這步：先把該 release 的 .env.local 疊進 env，再讓下面的 dynamic import 用這份 env
  // 去初始化 research-store.js。本機一般用法（無 --env-dir）完全不動這段。
  if (runtimeEnv && !dryRun) loadVmRuntimeEnvironment({ releaseDir: runtimeEnv, env })
  else if (envDir && !dryRun) {
    const { loadDotEnvLocal } = await import('./vercel-api-server-runtime.mjs')
    loadDotEnvLocal({ repoDir: envDir, env })
  }

  if (dryRun) {
    // dry-run 永遠不連網——即使同時傳了 --vm，也在這裡就短路掉，不會走到下面的 ssh 分支。
    const { validateSharedResearchPacket } = await import('../api/_lib/shared-research.js')
    const validated = validateSharedResearchPacket(packet)
    const receipt = {
      dryRun: true,
      source_sha: validated.source_sha,
      as_of: validated.as_of,
      recordCount: validated.records.length,
      sourceCount: validated.sources.length,
    }
    logger.log?.(JSON.stringify(receipt))
    return receipt
  }

  if (vm) {
    const { validateSharedResearchPacket } = await import('../api/_lib/shared-research.js')
    // 本機先驗一次，拿到 canonical source_sha——packet 本身有問題就地拒絕，不要浪費一次
    // ssh 往返才發現格式錯誤。
    const normalized = validateSharedResearchPacket(packet)
    const targetSsh = sshTarget || DEFAULT_VM_SSH_TARGET
    const targetKey = sshKey || defaultVmSshKeyPath()

    const releaseDir = await resolveRemoteReleaseDir({
      sshTarget: targetSsh,
      sshKey: targetKey,
      existsSyncImpl,
      spawnImpl,
    })
    const result = await publishPacketOverSsh({
      packetJson: JSON.stringify(packet),
      sourceSha: normalized.source_sha,
      sshTarget: targetSsh,
      sshKey: targetKey,
      releaseDir,
      spawnImpl,
    })

    const receipt = { mode: 'vm', sshTarget: targetSsh, releaseDir, source_sha: normalized.source_sha, ...result }
    logger.log?.(JSON.stringify(receipt))
    if (!result.ok) {
      throw new Error(
        `[publish-shared-research] vm publish did not confirm success: publishStatus=${result.publishStatus}${
          result.reason ? ` reason=${result.reason}` : ''
        }`
      )
    }
    return receipt
  }

  const resolvedStore = store || (await import('../api/_lib/research-store.js')).researchStore
  const { publishSharedResearchPacket } = await import('../api/_lib/shared-research.js')
  const result = await publishSharedResearchPacket(packet, { store: resolvedStore })
  // publishStatus 來自實際 readback（見 shared-research.js verifyPublishReadback），
  // 不是「write 沒丟例外」就代表發布成功——今天實跑就親眼看過 authoritySource=remote
  // 但 STORAGE_PRIMARY_RESEARCH!=gcs 的 degraded 情境，這種情況 write 不丟例外，
  // 但落地其實只在本機。印清楚讓下週別台機器的人不會把 LOCAL_ONLY 當成 VM 已讀。
  logger.log?.(
    `[publish-shared-research] publishStatus=${result.publishStatus} immutableBackend=${result.readback?.immutableBackend} latestBackend=${result.readback?.latestBackend}`
  )
  logger.log?.(JSON.stringify(result))
  return result
}

function isDirectRun() {
  try {
    return import.meta.url === `file://${process.argv[1]}`
  } catch {
    return false
  }
}

if (isDirectRun()) {
  main().catch((error) => {
    console.error(`[publish-shared-research] ${error.message}`)
    process.exitCode = 1
  })
}
