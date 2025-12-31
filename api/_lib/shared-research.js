// @ts-check
// 共用選股研究 packet — 私人研究（產業地圖/教訓/已結算選股）與看板研究 prompt 的唯一接線。
// 契約全文：docs/runbooks/shared-research.md。
//
// 邊界（別再犯 8227 那次錯）：這裡的每一筆 record 是 sourced_research，不是全站權威事實；
// 沒 source_ids 對得上 sources[].sha256 的 record 一律在 publish 時被拒絕，不讓「看起來合理」
// 的敘述未經收據就流進看板 prompt。
//
// immutable key：research/shared-knowledge/<source_sha>.json（內容位址，永不覆寫成不同內容）
// latest 指標：research/shared-knowledge/latest.json（CAS 更新，as_of 倒退時整段拒絕，不靜默略過）

import { createHash } from 'node:crypto'
import { researchStore as defaultResearchStore } from './research-store.js'
import { formatTaipeiDate } from '../../src/lib/datetime.js'

export const SHARED_RESEARCH_SCHEMA_VERSION = 'shared-research/v1'

export const SHARED_RESEARCH_RECORD_KINDS = Object.freeze([
  'company_research',
  'industry_research',
  'lesson',
  'selection_outcome',
  'reference',
])

export const SHARED_RESEARCH_KEY_PREFIX = 'shared-knowledge/'
export const SHARED_RESEARCH_LATEST_KEY = `${SHARED_RESEARCH_KEY_PREFIX}latest.json`

// 2MB — packet 是精選欄位摘要，不是原始 PDF/逐字稿；超過代表有人把整份文件塞進來了。
export const SHARED_RESEARCH_MAX_PACKET_BYTES = 2 * 1024 * 1024

export class SharedResearchValidationError extends Error {
  constructor(message) {
    super(message)
    this.name = 'SharedResearchValidationError'
  }
}

export class SharedResearchPinnedUnavailableError extends Error {
  constructor(message) {
    super(message)
    this.name = 'SharedResearchPinnedUnavailableError'
  }
}

// Roundtrip 檢查——單靠 regex+Date.parse 會放過 2026-02-31 這種溢位日期：JS 把它
// 靜默滾成 2026-03-03（Date.parse 回傳有效 timestamp，NaN 檢查抓不到），
// 一直到跑到 formatToParts 印出來才會被人看到日期不對。Codex R5 抓到這個洞。
function isIsoDateString(value) {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false
  const parsed = Date.parse(`${value}T00:00:00Z`)
  if (Number.isNaN(parsed)) return false
  return new Date(parsed).toISOString().slice(0, 10) === value
}

// as_of 是內容宣稱的日期字串，不是即時行情——比大小前先驗證兩邊都是合法 roundtrip
// ISO 字串，字串比較才有意義（沒驗過的字串比大小可能比出無意義結果）。
function compareIsoDates(a, b) {
  return String(a).localeCompare(String(b))
}

// Cutoff／"今天" 一律用台北曆日，不用 UTC——UTC 每天 16:00-24:00（台北 00:00-08:00 次日）
// 台北已經進入次日，若拿 UTC 的今天當 cutoff，這段時間台北「今天」發布的 record 會被
// 誤判成「未來」而擋掉。用既有 canonical `formatTaipeiDate`（`src/lib/datetime.js`），
// 不手刻第二支——CLAUDE.md 禁的是「另開一支新的 today 函式」，不是禁用已存在的 canonical。
function todayIsoDate() {
  return formatTaipeiDate(new Date())
}

export function getSharedResearchImmutableKey(sourceSha) {
  const normalized = String(sourceSha || '').trim()
  if (!/^[a-f0-9]{64}$/.test(normalized)) {
    throw new SharedResearchValidationError(`invalid source_sha: ${sourceSha}`)
  }
  return `${SHARED_RESEARCH_KEY_PREFIX}${normalized}.json`
}

/**
 * 契約錨點：core 欄位順序固定 as_of, sources, records, gaps（consensus R3 LOCK schema 原文）。
 * producer／consumer 都用這個函式算 hash，順序改了雙方就對不上。
 */
export function computeSharedResearchSourceSha({ as_of, sources, records, gaps }) {
  const core = { as_of, sources, records, gaps }
  return createHash('sha256').update(JSON.stringify(core)).digest('hex')
}

/**
 * Publisher 端嚴格驗證：拒絕未來日期、拒絕沒收據(source_ids 對不到 sources)的 record、
 * 拒絕 kind 不在白名單、拒絕 hash 對不上宣稱的 source_sha。壞資料在這裡就被擋下，
 * 不會流進 store。
 */
export function validateSharedResearchPacket(packet) {
  if (!packet || typeof packet !== 'object') {
    throw new SharedResearchValidationError('packet must be an object')
  }
  if (packet.schema_version !== SHARED_RESEARCH_SCHEMA_VERSION) {
    throw new SharedResearchValidationError(`unsupported schema_version: ${packet.schema_version}`)
  }
  const todayIso = todayIsoDate()
  if (!isIsoDateString(packet.as_of)) {
    throw new SharedResearchValidationError(`invalid as_of: ${packet.as_of}`)
  }
  if (packet.as_of > todayIso) {
    throw new SharedResearchValidationError(`as_of is in the future: ${packet.as_of}`)
  }
  if (!Array.isArray(packet.sources)) {
    throw new SharedResearchValidationError('sources must be an array')
  }
  const sourceIds = new Set()
  packet.sources.forEach((source, index) => {
    if (
      !source ||
      typeof source.id !== 'string' ||
      !source.id.trim() ||
      typeof source.path !== 'string' ||
      !source.path.trim() ||
      typeof source.sha256 !== 'string' ||
      !/^[a-f0-9]{64}$/.test(source.sha256) ||
      typeof source.bytes !== 'number' ||
      !Number.isFinite(source.bytes) ||
      source.bytes < 0
    ) {
      throw new SharedResearchValidationError(`invalid source entry at index ${index}`)
    }
    if (sourceIds.has(source.id)) {
      throw new SharedResearchValidationError(`duplicate source id: ${source.id}`)
    }
    sourceIds.add(source.id)
  })

  if (!Array.isArray(packet.records)) {
    throw new SharedResearchValidationError('records must be an array')
  }
  const seenRecordIds = new Set()
  packet.records.forEach((record, index) => {
    if (!record || typeof record.id !== 'string' || !record.id.trim()) {
      throw new SharedResearchValidationError(`record missing id at index ${index}`)
    }
    if (seenRecordIds.has(record.id)) {
      throw new SharedResearchValidationError(`duplicate record id: ${record.id}`)
    }
    seenRecordIds.add(record.id)
    if (!SHARED_RESEARCH_RECORD_KINDS.includes(record.kind)) {
      throw new SharedResearchValidationError(`record ${record.id} has invalid kind: ${record.kind}`)
    }
    if (!isIsoDateString(record.as_of)) {
      throw new SharedResearchValidationError(`record ${record.id} has invalid as_of: ${record.as_of}`)
    }
    if (compareIsoDates(record.as_of, todayIso) > 0) {
      throw new SharedResearchValidationError(`record ${record.id} as_of is in the future`)
    }
    // record 的日期不能比整份 packet 自己的 as_of 還新——packet.as_of 是本輪擷取日，
    // 一筆 record 若比它晚，代表這筆是之後才補進來的，不該算進這次的 source_sha。
    if (compareIsoDates(record.as_of, packet.as_of) > 0) {
      throw new SharedResearchValidationError(`record ${record.id} as_of is newer than packet.as_of`)
    }
    // available_on 必填——不能靠讀端 fallback 回 record 自己的 as_of。R3 契約原文：
    // 「available_on 未知就本輪擷取日，不能以檔內 as_of 回填」；擷取日就是 producer
    // 建 packet 當下，schema 上等同 packet.as_of，producer 必須顯式填，不留給讀端猜。
    if (record.available_on == null) {
      throw new SharedResearchValidationError(`record ${record.id} is missing required available_on`)
    }
    if (!isIsoDateString(record.available_on)) {
      throw new SharedResearchValidationError(`record ${record.id} has invalid available_on`)
    }
    if (compareIsoDates(record.available_on, todayIso) > 0) {
      throw new SharedResearchValidationError(`record ${record.id} available_on is in the future`)
    }
    if (compareIsoDates(record.available_on, packet.as_of) > 0) {
      throw new SharedResearchValidationError(`record ${record.id} available_on is newer than packet.as_of`)
    }
    // available_on 是「這筆研究何時對外可用」，邏輯上不該早於 as_of（內容本身宣稱的日期）
    // ——早於代表資料還沒發生就先「可用」，是順序顛倒的壞資料。
    if (compareIsoDates(record.available_on, record.as_of) < 0) {
      throw new SharedResearchValidationError(
        `record ${record.id} available_on (${record.available_on}) is earlier than as_of (${record.as_of})`
      )
    }
    if (!Array.isArray(record.stock_codes)) {
      throw new SharedResearchValidationError(`record ${record.id} stock_codes must be an array`)
    }
    if (!Array.isArray(record.chain_ids)) {
      throw new SharedResearchValidationError(`record ${record.id} chain_ids must be an array`)
    }
    if (typeof record.text !== 'string' || !record.text.trim()) {
      throw new SharedResearchValidationError(`record ${record.id} text must be a non-empty string`)
    }
    if (!Array.isArray(record.source_ids) || record.source_ids.length === 0) {
      throw new SharedResearchValidationError(`record ${record.id} must cite at least one source_id`)
    }
    record.source_ids.forEach((sourceId) => {
      if (!sourceIds.has(sourceId)) {
        throw new SharedResearchValidationError(
          `record ${record.id} cites unknown source_id: ${sourceId}`
        )
      }
    })
    if (record.window != null) {
      if (
        typeof record.window !== 'object' ||
        typeof record.window.basis !== 'string' ||
        !record.window.basis.trim()
      ) {
        throw new SharedResearchValidationError(`record ${record.id} has invalid window`)
      }
      // start/end 沒填就算了（basis 可以是非日期區間描述），但填了就必須是真日期
      // 且順序正確——不驗這個的話，選 outcome 時排序用的 window.end 可能是垃圾字串。
      if (record.window.start != null && !isIsoDateString(record.window.start)) {
        throw new SharedResearchValidationError(`record ${record.id} has invalid window.start`)
      }
      if (record.window.end != null && !isIsoDateString(record.window.end)) {
        throw new SharedResearchValidationError(`record ${record.id} has invalid window.end`)
      }
      if (
        record.window.start != null &&
        record.window.end != null &&
        compareIsoDates(record.window.start, record.window.end) > 0
      ) {
        throw new SharedResearchValidationError(
          `record ${record.id} window.start (${record.window.start}) is after window.end (${record.window.end})`
        )
      }
      // window 的日期也不能晚於 packet.as_of——跟 record.as_of/available_on 同一條規則，
      // 對齊 private producer（tools/lib/shared-research.mjs）既有的
      // `record.window.end > packet.as_of` 檢查；R6 第一版漏了這條，Codex 用一支
      // window.end=2099 的獨立對抗測試抓到（本檔沒查過就先信任「日期格式對就好」）。
      if (record.window.end != null && compareIsoDates(record.window.end, packet.as_of) > 0) {
        throw new SharedResearchValidationError(
          `record ${record.id} window.end (${record.window.end}) is newer than packet.as_of`
        )
      }
      if (record.window.start != null && compareIsoDates(record.window.start, packet.as_of) > 0) {
        throw new SharedResearchValidationError(
          `record ${record.id} window.start (${record.window.start}) is newer than packet.as_of`
        )
      }
    }
  })

  if (!Array.isArray(packet.gaps)) {
    throw new SharedResearchValidationError('gaps must be an array')
  }

  const expectedSha = computeSharedResearchSourceSha(packet)
  if (packet.source_sha !== expectedSha) {
    throw new SharedResearchValidationError(
      `source_sha mismatch: declared ${packet.source_sha} computed ${expectedSha}`
    )
  }

  const normalized = {
    schema_version: packet.schema_version,
    as_of: packet.as_of,
    source_sha: packet.source_sha,
    sources: packet.sources,
    records: packet.records,
    gaps: packet.gaps,
  }
  const byteSize = Buffer.byteLength(JSON.stringify(normalized), 'utf8')
  if (byteSize > SHARED_RESEARCH_MAX_PACKET_BYTES) {
    throw new SharedResearchValidationError(
      `packet exceeds max size ${SHARED_RESEARCH_MAX_PACKET_BYTES} bytes: ${byteSize}`
    )
  }

  return normalized
}

/**
 * 讀端完整性檢查（寬鬆）：只驗「這份還是它自稱的那份」，不重跑 publish 端的商業規則
 * （已經發布過的東西沒必要每次讀都重驗未來日期），corrupt 只代表 hash 對不上或形狀壞了。
 */
function verifySharedResearchIntegrity(raw, expectedSourceSha = null) {
  if (!raw || typeof raw !== 'object') return { ok: false, reason: 'not-an-object' }
  if (raw.schema_version !== SHARED_RESEARCH_SCHEMA_VERSION) {
    return { ok: false, reason: 'schema-version-mismatch' }
  }
  if (!isIsoDateString(raw.as_of)) return { ok: false, reason: 'invalid-as-of' }
  if (!Array.isArray(raw.sources) || !Array.isArray(raw.records) || !Array.isArray(raw.gaps)) {
    return { ok: false, reason: 'missing-array-fields' }
  }
  let computed
  try {
    computed = computeSharedResearchSourceSha(raw)
  } catch {
    return { ok: false, reason: 'hash-computation-failed' }
  }
  if (computed !== raw.source_sha) return { ok: false, reason: 'source-sha-hash-mismatch' }
  if (expectedSourceSha && raw.source_sha !== expectedSourceSha) {
    return { ok: false, reason: 'source-sha-key-mismatch' }
  }
  return { ok: true }
}

/**
 * Publish 完成後的誠實 readback：`store.write`／`writeIfVersion` 回傳成功只代表寫進了
 * store 抽象層，不代表真的落到哪個 backend。非 GCS 設定仍可能使用 Vercel，
 * 因此不能從 warning 或 primary 變數推論已寫本機／同一個遠端目標。
 * 這裡用既有的 `readWithMeta` 實際讀一次剛寫的兩個 key，回報真正服務這次讀的 backend
 * （`meta.source`: `'local'` | `'remote'`——這只是 hybrid-store 抽象層的分類，不是
 * 「確認是同一個 GCS 專案/bucket」的證明；有多個 remote 後端時 `'remote'` 不能拿來
 * 宣稱是哪一個特定目標），讓 producer 端能分辨：
 * - PUBLISHED_REMOTE：immutable 物件重算 hash 確認從 remote 讀回，且 latest 指標也
 *   讀回一個合法 sha256 字串並確實指到這個 sha
 * - LOCAL_ONLY：確實寫了、讀得回來、內容驗證過，但落在本機
 * - PENDING：readback 本身失敗、內容對不上宣稱的 sha、或 latest 指標指向別處/壞掉/
 *   格式不合法——任何無法「正面確認」的情況一律保守回 PENDING，不得默認成已被合法
 *   取代而放行成確定狀態（Codex 用獨立對抗測試抓到：latest payload 是任意非空字串
 *   `'NOT_A_VALID_SHA'` 也會被舊版誤判成「合法指向別的版本」）。
 */
async function verifyPublishReadback({ store, immutableKey, normalized }) {
  try {
    const immutableReadback = await store.readWithMeta(immutableKey)
    const immutableBackend = immutableReadback?.meta?.source || null
    // 用完整性驗證（重算 hash）而不是只比對宣稱的 source_sha 欄位——欄位字串保留、
    // 但 records/sources 內容已經壞掉的讀回，naive 欄位比對會誤判成「驗證通過」
    // （Codex R5 抓到：只比宣稱值不夠，必須排除 sha 字串沒壞但內容已經壞的情況）。
    const immutableVerified = verifySharedResearchIntegrity(
      immutableReadback?.payload,
      normalized.source_sha
    )
    if (!immutableVerified.ok) {
      return {
        status: 'PENDING',
        reason: `immutable-readback-failed: ${immutableVerified.reason}`,
        immutableBackend,
        latestBackend: null,
        latestPointsHere: null,
      }
    }
    const latestReadback = await store.readWithMeta(SHARED_RESEARCH_LATEST_KEY)
    const latestBackend = latestReadback?.meta?.source || null
    const latestPayload = latestReadback?.payload || null
    // latest 指標「讀不到／壞掉／不是合法 sha256」跟「合法地指向別的、更新的版本」是
    // 兩件不同的事——前者是讀回失敗，不能用 `!latestPointsHere` 把它跟後者混成同一種
    // 「沒差」。除了 null（Codex R5 第一版對抗測試），也要擋任意非空但格式不合法的字串
    // （Codex 第二版對抗測試：`'NOT_A_VALID_SHA'` 曾被舊版當成「合法但不同」而放行）。
    const latestShaValid =
      typeof latestPayload?.source_sha === 'string' && /^[a-f0-9]{64}$/.test(latestPayload.source_sha)
    if (!latestShaValid) {
      return {
        status: 'PENDING',
        reason: 'latest-pointer-unreadable',
        immutableBackend,
        latestBackend,
        latestPointsHere: null,
      }
    }
    const latestPointsHere = latestPayload.source_sha === normalized.source_sha
    // latest 指向別的合法 sha 是「可能被更新版本合法蓋過」——但光憑一個字串比對不足以
    // 正面確認這是合法取代還是讀回時機巧合／race，保守回 PENDING 而不是直接放行成
    // PUBLISHED_REMOTE（Codex R5 追加：不能僅驗字串非空便推論合法被取代）。只有「這次
    // 寫的內容確認可從 remote 讀回」且「latest 也確實、正面地指到我方」兩者都成立，
    // 才回 PUBLISHED_REMOTE。
    if (!latestPointsHere) {
      return {
        status: 'PENDING',
        reason: 'latest-pointer-points-elsewhere',
        immutableBackend,
        latestBackend,
        latestPointsHere: false,
      }
    }
    const status =
      immutableBackend === 'remote' && latestBackend === 'remote' ? 'PUBLISHED_REMOTE' : 'LOCAL_ONLY'
    return { status, immutableBackend, latestBackend, latestPointsHere }
  } catch (error) {
    return {
      status: 'PENDING',
      reason: `readback-error: ${error.message}`,
      immutableBackend: null,
      latestBackend: null,
      latestPointsHere: null,
    }
  }
}

/**
 * Publish：immutable object 先寫（同 sha 已存在且內容一致＝冪等 no-op；內容不一致＝
 * hash collision 警報，直接拒絕，不覆寫）。再用 CAS 更新 latest 指標，as_of 比目前
 * latest 舊就整段拒絕（不做「不更新但假裝成功」這種事，呼叫方要看到真的錯誤）。
 */
export async function publishSharedResearchPacket(packet, { store = defaultResearchStore } = {}) {
  const normalized = validateSharedResearchPacket(packet)
  const immutableKey = getSharedResearchImmutableKey(normalized.source_sha)

  let existing = null
  try {
    existing = await store.read(immutableKey)
  } catch (error) {
    throw new SharedResearchValidationError(
      `existing immutable packet at ${immutableKey} is unreadable/corrupt: ${error.message}`
    )
  }
  if (existing) {
    if (JSON.stringify(existing) !== JSON.stringify(normalized)) {
      throw new SharedResearchValidationError(
        `source_sha collision: ${normalized.source_sha} already stored with different content`
      )
    }
  } else {
    await store.write(immutableKey, normalized)
  }

  let latestUpdated = false
  let previousLatest = null
  let attempts = 0
  const maxAttempts = 3
  while (attempts++ < maxAttempts) {
    const current = await store.readWithVersion(SHARED_RESEARCH_LATEST_KEY)
    const currentPayload = current?.payload || null
    previousLatest = currentPayload
      ? { source_sha: currentPayload.source_sha, as_of: currentPayload.as_of }
      : null

    if (currentPayload?.source_sha === normalized.source_sha) {
      latestUpdated = false
      break
    }
    if (currentPayload && String(currentPayload.as_of) > String(normalized.as_of)) {
      throw new SharedResearchValidationError(
        `refusing to regress shared research latest pointer: current as_of=${currentPayload.as_of} is newer than incoming as_of=${normalized.as_of}`
      )
    }

    try {
      await store.writeIfVersion(
        SHARED_RESEARCH_LATEST_KEY,
        {
          source_sha: normalized.source_sha,
          as_of: normalized.as_of,
          updated_at: new Date().toISOString(),
        },
        current?.versionToken || null
      )
      latestUpdated = true
      break
    } catch (error) {
      if (error?.code === 'VERSION_CONFLICT' && attempts < maxAttempts) continue
      throw error
    }
  }
  if (attempts >= maxAttempts && !latestUpdated && previousLatest?.source_sha !== normalized.source_sha) {
    throw new Error('[shared-research] failed to update latest pointer after CAS retries')
  }

  const readback = await verifyPublishReadback({ store, immutableKey, normalized })

  return {
    source_sha: normalized.source_sha,
    key: immutableKey,
    latestUpdated,
    previousLatest,
    // producer 端讀這欄判 PUBLISHED_REMOTE/LOCAL_ONLY/PENDING，不能只看 write 有沒有丟例外。
    publishStatus: readback.status,
    readback,
  }
}

/**
 * Load：只做 I/O + 完整性驗證，不做 code 篩選（留給 selectSharedResearchRecords，
 * 這樣一次 request 只需要讀一次 packet，不用每檔股票各打一次 store）。
 *
 * pinned miss/corrupt 一律 throw——回放/稽核舊集數如果拿不到它釘住的那個版本，
 * 靜默退回 latest 就是把 EP55+ 的新資料讀進舊集數的驗證脈絡（R2 breakage 3）。
 * 非 pinned（新鮮分析）的 missing/corrupt 是正常運行狀態，回傳觀察用的 status，
 * 不阻擋看板既有分析。
 */
export async function loadSharedResearchPacket({ pinnedSha = null, store = defaultResearchStore } = {}) {
  if (pinnedSha) {
    const key = getSharedResearchImmutableKey(pinnedSha)
    let raw
    try {
      raw = await store.read(key)
    } catch (error) {
      throw new SharedResearchPinnedUnavailableError(
        `pinned shared research packet ${pinnedSha} unreadable: ${error.message}`
      )
    }
    if (!raw) {
      throw new SharedResearchPinnedUnavailableError(
        `pinned shared research packet ${pinnedSha} not found`
      )
    }
    const verified = verifySharedResearchIntegrity(raw, pinnedSha)
    if (!verified.ok) {
      throw new SharedResearchPinnedUnavailableError(
        `pinned shared research packet ${pinnedSha} failed integrity check: ${verified.reason}`
      )
    }
    return { status: 'ok', source_sha: pinnedSha, as_of: raw.as_of, packet: raw }
  }

  let latest
  try {
    latest = await store.read(SHARED_RESEARCH_LATEST_KEY)
  } catch (error) {
    return { status: 'corrupt', source_sha: null, as_of: null, packet: null, error: error.message }
  }
  if (!latest?.source_sha) {
    return { status: 'missing', source_sha: null, as_of: null, packet: null }
  }

  let raw
  try {
    raw = await store.read(getSharedResearchImmutableKey(latest.source_sha))
  } catch (error) {
    return { status: 'corrupt', source_sha: null, as_of: null, packet: null, error: error.message }
  }
  if (!raw) {
    return { status: 'missing', source_sha: null, as_of: null, packet: null }
  }

  const verified = verifySharedResearchIntegrity(raw, latest.source_sha)
  if (!verified.ok) {
    return { status: 'corrupt', source_sha: null, as_of: null, packet: null, error: verified.reason }
  }

  return { status: 'ok', source_sha: latest.source_sha, as_of: raw.as_of, packet: raw }
}

function normalizeAsOfCutoff(asOf) {
  return isIsoDateString(asOf) ? asOf : todayIsoDate()
}

// 讀端隔離 malformed record：不重跑 publish 端的完整驗證（load 端本來就寬鬆，見
// verifySharedResearchIntegrity 的註解），但一筆日期壞掉的 record 絕不能被排進 cutoff
// 判斷之外流進 prompt——寧可整筆排除，不要拿它去跟 cutoff 比大小猜答案。
function isRecordEligible(record, cutoff) {
  if (!record || typeof record !== 'object') return false
  if (!SHARED_RESEARCH_RECORD_KINDS.includes(record.kind)) return false
  if (record.status === 'private' || record.status === 'retracted') return false
  // available_on 必填（validate 端已擋掉沒填的），讀端不 fallback 回 as_of——
  // fallback 等於讓一筆「還沒正式對外可用」的研究提早在 as_of 那天就被讀到，
  // 是 R2 breakage 3 點名的同一類「舊脈絡讀到新資料」問題換了個方向。
  if (!isIsoDateString(record.available_on)) return false
  if (!isIsoDateString(record.as_of)) return false
  // 同時卡 as_of 與 available_on 兩個日期都不能晚於 cutoff——只卡 available_on 的話，
  // 一筆 as_of 本身就在未來（資料損毀或人工填錯）但 available_on 剛好落在 cutoff 內的
  // record 會漏網。R1-R6 盤後鐵律同款 cutoff 邏輯：未來資料一律排除，不管 packet 多新。
  if (compareIsoDates(record.as_of, cutoff) > 0) return false
  if (compareIsoDates(record.available_on, cutoff) > 0) return false
  // window.end 沒填就跳過；填了但比 cutoff 還晚（或壓根不是合法日期）一律排除——load()
  // 不重跑 publish 端的 window 驗證（見 verifySharedResearchIntegrity 註解），所以一筆
  // window.end=2099 的壞資料如果繞過 publish 直接被塞進 store，光靠 as_of/available_on
  // 卡不住它（那兩個欄位可能本身是誠實的今天）；讀端要自己再擋一次window這個「未來窗口」
  // 洩漏（Codex 用獨立對抗測試抓到 R6 第一版沒擋這條）。
  if (record.window != null && record.window.end != null) {
    if (!isIsoDateString(record.window.end)) return false
    if (compareIsoDates(record.window.end, cutoff) > 0) return false
  }
  return true
}

// record.id 印在行首——LLM 要能照 id 做採用/反駁，不能只給一段沒有 id 的散文
// （2026-09-13 R4 交付漏了這個，Codex R5 抓到）。
function formatSharedResearchRecordLine(record) {
  const codeTag =
    Array.isArray(record.stock_codes) && record.stock_codes.length > 0
      ? `[${record.stock_codes.join(',')}]`
      : '[global]'
  const windowDates = record.window?.start && record.window?.end
    ? ` ${record.window.start}→${record.window.end}` : ''
  const windowTag = record.window?.basis ? `[${record.window.basis}${windowDates}]` : ''
  const titlePrefix = record.title ? `${record.title}：` : ''
  const nextCheck = record.next_check ? ` next_check:${record.next_check}` : ''
  const statusTag = record.status ? `${record.status}` : 'sourced_research'
  return `- [id:${record.id}]${codeTag}[${record.kind}]${windowTag} ${titlePrefix}${record.text}（as_of:${record.as_of}${nextCheck}，${statusTag}）`
}

const SHARED_RESEARCH_HEADER =
  '共用研究摘要（跨集數/跨面板的研究記憶，sourced_research 非即時行情，僅供參考不自動改分數）：'

// source_sha 印進 header——沒有它 LLM／人工複驗都對不到是哪一版 packet 講的話。
function buildSharedResearchHeader(sourceSha) {
  return sourceSha ? `${SHARED_RESEARCH_HEADER}（packet source_sha:${sourceSha}）` : SHARED_RESEARCH_HEADER
}

/**
 * 字數限額砍整筆 record，不砍到一半語意。跟 R4 版本的差異：
 * 一筆本身就超過 maxChars 時「跳過並記 excluded reason」而不是「照樣塞進去」
 * （2MB 級的超額爆量風險）；超額也不再 break 整個迴圈，讓後面更短的筆還有機會塞進去
 * （R4 版本一旦第一筆超額就整段 break，後面小筆完全看不到——Codex R5 抓到）。
 */
function formatSharedResearchRecords(records, { maxChars = 1500, sourceSha = null } = {}) {
  const header = buildSharedResearchHeader(sourceSha)
  const lines = []
  const includedIds = []
  const excluded = []
  let used = header.length
  for (const record of records) {
    const line = formatSharedResearchRecordLine(record)
    if (used + line.length + 1 > maxChars) {
      excluded.push({ id: record.id, reason: 'maxChars-exceeded' })
      continue
    }
    lines.push(line)
    includedIds.push(record.id)
    used += line.length + 1
  }
  return { text: [header, ...lines].join('\n'), includedIds, excluded }
}

// 排序：最新的 window.end（原始結算窗口的結束日）優先；window 缺失時退回 as_of。
// 用來挑「最新 original outcome」，不是 producer 寫入順序。
function byMostRecentOutcomeFirst(a, b) {
  const aKey = String(a.window?.end || a.as_of || '')
  const bKey = String(b.window?.end || b.as_of || '')
  return bKey.localeCompare(aKey)
}

/**
 * 同一公司最多 maxCount 筆，依「多樣性」而非 producer 寫入順序挑選：
 * 1. company_research 一筆（公司本身研究）
 * 2. 最新的 selection_outcome 一筆（window.end 最新的原始結算，不是清單第一筆）
 * 3. 相關 chain 一筆（industry_research；優先挑跟這檔股票自己 chain_ids 重疊的，
 *    不限於已標這支股票代碼的 record——這樣才叫「相關 chain」而非「剛好也標了這支」）
 * 4. 剩餘名額依原順序補其他 kind，避免同 kind 佔滿名額導致 company/outcome 讀不到
 *    （2026-09-13 用真 90-record packet 對 2317 實測過：舊邏輯只給出 3 筆 industry_research，
 *    company_research 與 selection_outcome 完全不可達）。
 */
function pickDiverseRecordsForCode(codeMatched, chainRelatedPool, maxCount) {
  const used = new Set()
  const picked = []
  const takeFrom = (pool, predicate, sortFn) => {
    if (picked.length >= maxCount) return
    let candidates = pool.filter((record) => !used.has(record.id) && predicate(record))
    if (sortFn) candidates = [...candidates].sort(sortFn)
    const chosen = candidates[0]
    if (chosen) {
      used.add(chosen.id)
      picked.push(chosen)
    }
  }
  takeFrom(codeMatched, (record) => record.kind === 'company_research')
  takeFrom(codeMatched, (record) => record.kind === 'selection_outcome', byMostRecentOutcomeFirst)
  takeFrom(
    chainRelatedPool.length ? chainRelatedPool : codeMatched,
    (record) => record.kind === 'industry_research'
  )
  for (const record of codeMatched) {
    if (picked.length >= maxCount) break
    if (!used.has(record.id)) {
      used.add(record.id)
      picked.push(record)
    }
  }
  return picked.slice(0, maxCount)
}

// Global（沒綁特定股票）名額也要多樣：round-robin 按 kind 輪流取，而不是照 producer
// 寫入順序取前 N 筆——真 packet 裡 global lesson 有 6 筆排在 reference 的
// `selection:method` 前面，list-order 前 2 筆會全是 lesson，method 永遠讀不到。
const GLOBAL_RECORD_KIND_PRIORITY = [
  'lesson',
  'reference',
  'selection_outcome',
  'company_research',
  'industry_research',
]

function pickDiverseGlobalRecords(globalPool, maxCount) {
  const byKind = new Map()
  globalPool.forEach((record) => {
    if (!GLOBAL_RECORD_KIND_PRIORITY.includes(record.kind)) return
    if (!byKind.has(record.kind)) byKind.set(record.kind, [])
    byKind.get(record.kind).push(record)
  })
  const picked = []
  let round = 0
  while (picked.length < maxCount) {
    let addedThisRound = false
    for (const kind of GLOBAL_RECORD_KIND_PRIORITY) {
      if (picked.length >= maxCount) break
      const list = byKind.get(kind)
      if (list && list[round]) {
        picked.push(list[round])
        addedThisRound = true
      }
    }
    if (!addedThisRound) break
    round += 1
  }
  return picked
}

/**
 * Select：純函式，對已載入的 packet 依 codes/asOf 篩選。同一公司的 record 最多
 * maxRecordsPerCode 筆（多樣性挑選，見 pickDiverseRecordsForCode），額外收
 * maxGlobalRecords 筆沒綁特定股票的方法論教訓/reference（round-robin 多樣性，見
 * pickDiverseGlobalRecords）。不同 window（週 vs 60D）不合併成一個數字，各自帶
 * basis 標籤原樣呈現。
 */
export function selectSharedResearchRecords(
  loaded,
  { codes = [], asOf, maxRecordsPerCode = 3, maxGlobalRecords = 2, maxChars = 1500 } = {}
) {
  if (!loaded || loaded.status !== 'ok' || !loaded.packet) {
    return {
      status: loaded?.status || 'missing',
      source_sha: null,
      as_of: null,
      record_ids: [],
      excluded: [],
      text: '',
    }
  }

  const cutoff = normalizeAsOfCutoff(asOf)
  const normalizedCodes = Array.from(
    new Set((codes || []).map((code) => String(code || '').trim()).filter(Boolean))
  )
  const records = Array.isArray(loaded.packet.records) ? loaded.packet.records : []
  const eligible = records.filter((record) => isRecordEligible(record, cutoff))

  // 先各自算出每檔股票的多樣性挑選結果，再用 round-robin 交錯排序（每檔的第 1 名額都排在
  // 任何一檔的第 2 名額之前）——這樣多股一起送進 formatSharedResearchRecords 時，maxChars
  // 擠壓下是「每檔都先拿到 1 筆」而不是「前面的股票吃光預算，後面的股票整段被擠掉」。
  // 對應 R6 fix #3：daily-analysis/research 現在把所有持股一次送進同一次 select 呼叫，
  // 不再逐檔各自 truncate，這裡的交錯順序就是「保留多股」實際生效的地方。
  const perCodePicksByCode = normalizedCodes.map((code) => {
    const codeMatched = eligible.filter(
      (record) => Array.isArray(record.stock_codes) && record.stock_codes.includes(code)
    )
    const codeChainIds = new Set()
    codeMatched.forEach((record) => {
      ;(Array.isArray(record.chain_ids) ? record.chain_ids : []).forEach((chainId) =>
        codeChainIds.add(chainId)
      )
    })
    const chainRelated = eligible.filter(
      (record) =>
        record.kind === 'industry_research' &&
        Array.isArray(record.chain_ids) &&
        record.chain_ids.some((chainId) => codeChainIds.has(chainId))
    )
    return pickDiverseRecordsForCode(codeMatched, chainRelated, maxRecordsPerCode)
  })
  const perCodeSelected = []
  for (let round = 0; round < maxRecordsPerCode; round += 1) {
    perCodePicksByCode.forEach((picks) => {
      if (picks[round]) perCodeSelected.push(picks[round])
    })
  }

  const globalPool = eligible.filter(
    (record) => !Array.isArray(record.stock_codes) || record.stock_codes.length === 0
  )
  const globalSelected = pickDiverseGlobalRecords(globalPool, maxGlobalRecords)

  const combined = new Map()
  ;[...perCodeSelected, ...globalSelected].forEach((record) => {
    if (!combined.has(record.id)) combined.set(record.id, record)
  })

  if (combined.size === 0) {
    return {
      status: 'empty',
      source_sha: loaded.source_sha,
      as_of: loaded.as_of,
      record_ids: [],
      excluded: [],
      text: '',
    }
  }

  const { text, includedIds, excluded } = formatSharedResearchRecords(Array.from(combined.values()), {
    maxChars,
    sourceSha: loaded.source_sha,
  })

  return {
    status: 'ok',
    source_sha: loaded.source_sha,
    as_of: loaded.as_of,
    record_ids: includedIds,
    // 被 maxChars 擠掉的 record——誠實記下來，不能假裝它們有進 prompt。
    excluded,
    text,
  }
}

/**
 * 一次性便利函式（load + select）。多股請求請改用 loadSharedResearchPacket 一次
 * 搭配 selectSharedResearchRecords 逐檔篩選，避免每檔各打一次 store。
 */
export async function readSharedResearchContext({
  codes = [],
  asOf,
  pinnedSha = null,
  store = defaultResearchStore,
  maxRecordsPerCode,
  maxGlobalRecords,
  maxChars,
} = {}) {
  const loaded = await loadSharedResearchPacket({ pinnedSha, store })
  return selectSharedResearchRecords(loaded, {
    codes,
    asOf,
    maxRecordsPerCode,
    maxGlobalRecords,
    maxChars,
  })
}
