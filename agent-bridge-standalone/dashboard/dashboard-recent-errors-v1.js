// @ts-check

function escapeHtml(text) {
  return String(text ?? '')
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;')
}

function normalizeText(value, fallback = '') {
  const text = String(value ?? '').trim()
  return text || fallback
}

function normalizeTimestamp(value) {
  if (typeof value === 'number' && Number.isFinite(value)) return value
  const parsed = Date.parse(String(value || ''))
  return Number.isFinite(parsed) ? parsed : 0
}

function normalizeStorage(value) {
  const storage = value && typeof value === 'object' && !Array.isArray(value) ? value : {}
  return {
    degraded: storage.degraded === true,
    source: normalizeText(storage.source),
    degradedReason: normalizeText(storage.degradedReason),
    lastKnown: storage.lastKnown === true,
    cacheUpdatedAt: storage.cacheUpdatedAt || null,
  }
}

function formatTime(value) {
  const timestamp = normalizeTimestamp(value)
  if (!timestamp) return '--:--'
  return new Intl.DateTimeFormat('en-US', {
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  }).format(new Date(timestamp))
}

function normalizePayload(value) {
  const payload = value && typeof value === 'object' ? value : {}
  const storage = normalizeStorage(payload.storage)
  return {
    entries: Array.isArray(payload.entries) ? payload.entries : [],
    error: normalizeText(payload.error),
    fetchedAt: payload.fetchedAt || null,
    degraded: payload.degraded === true || storage.degraded,
    storage,
  }
}

function sortEntries(entries) {
  return [...entries].sort(
    (left, right) => normalizeTimestamp(right?.timestamp) - normalizeTimestamp(left?.timestamp)
  )
}

function entryScopeLabel(entry) {
  const context = entry?.context && typeof entry.context === 'object' ? entry.context : {}
  return (
    [normalizeText(context.scope), normalizeText(context.title)].filter(Boolean).join(' / ') ||
    'unknown scope'
  )
}

function entryMessage(entry) {
  const error = entry?.error && typeof entry.error === 'object' ? entry.error : {}
  return normalizeText(error.message || entry?.message, 'unknown error')
}

function renderEntry(entry) {
  return [
    '<li class="recent-error-row">',
    '<span class="recent-error-meta">',
    `[${escapeHtml(formatTime(entry?.timestamp))}] `,
    `[${escapeHtml(normalizeText(entry?.kind, 'unknown'))}] `,
    `[${escapeHtml(entryScopeLabel(entry))}]`,
    '</span>',
    `<span class="recent-error-message">${escapeHtml(entryMessage(entry))}</span>`,
    '</li>',
  ].join('')
}

export function createRecentErrorsController() {
  const els = {
    count: document.querySelector('[data-recent-errors-count]'),
    list: document.querySelector('[data-recent-errors-list]'),
    error: document.querySelector('[data-recent-errors-error]'),
  }

  let payload = normalizePayload(null)

  function visibleEntries() {
    return sortEntries(payload.entries).slice(0, 10)
  }

  function renderCount() {
    if (!els.count) return
    const fetchedAt = payload.fetchedAt ? formatTime(payload.fetchedAt) : '--:--'
    const degradedSuffix = payload.degraded ? ' · last-known · 降級' : ''
    els.count.textContent = `${payload.entries.length} errors · 更新於 ${fetchedAt}${degradedSuffix}`
  }

  function renderError() {
    if (!els.error) return
    if (payload.error) {
      const fetchedAt = payload.fetchedAt ? formatTime(payload.fetchedAt) : '--:--'
      els.error.hidden = false
      els.error.textContent = `Telemetry unavailable: ${payload.error} — last attempt ${fetchedAt}`
      return
    }
    if (payload.degraded) {
      const reason = payload.storage.degradedReason ? ` · ${payload.storage.degradedReason}` : ''
      const source = payload.storage.source || 'local-cache'
      els.error.hidden = false
      els.error.textContent = `Telemetry degraded: showing last-known ${source}${reason}`
      return
    }
    els.error.hidden = true
    els.error.textContent = ''
  }

  function renderList() {
    if (!els.list) return
    if (payload.error) {
      els.list.innerHTML = ''
      return
    }
    const entries = visibleEntries()
    if (!entries.length) {
      els.list.innerHTML = '<li class="recent-errors-empty">目前沒有客戶端錯誤</li>'
      return
    }
    els.list.innerHTML = entries.map(renderEntry).join('')
  }

  function render() {
    renderCount()
    renderError()
    renderList()
  }

  render()

  return {
    setPayload(nextPayload) {
      payload = normalizePayload(nextPayload)
      render()
    },
  }
}
