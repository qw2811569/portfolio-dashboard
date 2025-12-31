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

function formatTime(value) {
  const timestamp = normalizeTimestamp(value)
  if (!timestamp) return 'never'
  return new Intl.DateTimeFormat('en-US', {
    month: 'short',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  }).format(new Date(timestamp))
}

function formatCount(value) {
  const count = Number(value)
  return Number.isFinite(count) ? String(Math.max(0, count)) : '0'
}

function taskSortKey(task) {
  return Math.max(
    normalizeTimestamp(task?.lastDispatchedAt),
    normalizeTimestamp(task?.updatedAt),
    normalizeTimestamp(task?.createdAt)
  )
}

function dispatchSortKey(dispatch) {
  return Math.max(
    normalizeTimestamp(dispatch?.updatedAt),
    normalizeTimestamp(dispatch?.finishedAt),
    normalizeTimestamp(dispatch?.startedAt)
  )
}

function normalizePayload(value) {
  const payload = value && typeof value === 'object' ? value : {}
  return {
    tasks: Array.isArray(payload.tasks) ? payload.tasks : null,
    dispatches: Array.isArray(payload.dispatches) ? payload.dispatches : null,
    error: normalizeText(payload.error),
  }
}

function renderMeta(items) {
  return [
    '<dl class="activity-detail-grid">',
    ...items.map(([label, value]) =>
      ['<div>', `<dt>${escapeHtml(label)}</dt>`, `<dd>${escapeHtml(value)}</dd>`, '</div>'].join('')
    ),
    '</dl>',
  ].join('')
}

function renderDispatchBlock(dispatch) {
  if (!dispatch) return ''
  const cliKind = normalizeText(dispatch.cliKind || dispatch.agent, 'unknown')
  const status = normalizeText(dispatch.status, 'unknown')
  const lastError = normalizeText(dispatch.lastError || dispatch.error, 'none')
  const recentLines = Array.isArray(dispatch.recentLines) ? dispatch.recentLines.slice(-12) : []
  return [
    '<section class="activity-detail-section">',
    '<p class="activity-detail-eyebrow">Dispatch</p>',
    renderMeta([
      ['cliKind', cliKind],
      ['status', status],
      ['lastError', lastError],
    ]),
    recentLines.length
      ? ['<pre class="activity-log-lines">', escapeHtml(recentLines.join('\n')), '</pre>'].join('')
      : '<p class="activity-detail-empty">No recent lines</p>',
    '</section>',
  ].join('')
}

export function createTasksController({ bridgeAuthTokenKey = 'bridge_auth_token' } = {}) {
  const els = {
    count: document.querySelector('[data-tasks-count]'),
    tasksList: document.querySelector('[data-tasks-list]'),
    dispatchList: document.querySelector('[data-dispatch-list]'),
    empty: document.querySelector('[data-tasks-empty]'),
    error: document.querySelector('[data-tasks-error]'),
    drawer: document.querySelector('[data-task-detail-drawer]'),
    drawerTitle: document.querySelector('[data-task-detail-title]'),
    drawerMeta: document.querySelector('[data-task-detail-meta]'),
    drawerBody: document.querySelector('[data-task-detail-body]'),
    drawerClose: document.querySelector('[data-task-detail-close]'),
    bridgeTokenForm: document.querySelector('[data-bridge-token-form]'),
    bridgeTokenInput: document.querySelector('[data-bridge-token-input]'),
    bridgeTokenStatus: document.querySelector('[data-bridge-token-status]'),
  }

  const state = {
    tasks: [],
    dispatches: [],
    error: '',
  }

  function currentBridgeToken() {
    return normalizeText(localStorage.getItem(bridgeAuthTokenKey))
  }

  function renderBridgeTokenState(message = '') {
    if (!els.bridgeTokenStatus) return
    els.bridgeTokenStatus.textContent =
      message || (currentBridgeToken() ? 'bridge token saved' : 'bridge token missing')
  }

  function visibleTasks() {
    return [...state.tasks].sort((a, b) => taskSortKey(b) - taskSortKey(a)).slice(0, 20)
  }

  function visibleDispatches() {
    return [...state.dispatches].sort((a, b) => dispatchSortKey(b) - dispatchSortKey(a)).slice(0, 5)
  }

  function renderCount() {
    if (!els.count) return
    els.count.textContent = `${visibleTasks().length} tasks · ${visibleDispatches().length} dispatches`
  }

  function renderError() {
    if (!els.error) return
    if (!state.error) {
      els.error.hidden = true
      els.error.textContent = ''
      return
    }
    els.error.hidden = false
    els.error.textContent = `Activity feed unavailable: ${state.error}`
  }

  function renderTasks() {
    if (!els.tasksList) return
    const tasks = visibleTasks()
    if (!tasks.length) {
      els.tasksList.innerHTML = ''
      return
    }
    els.tasksList.innerHTML = tasks
      .map((task) => {
        const id = normalizeText(task?.id)
        const title = normalizeText(task?.title, 'Untitled')
        const status = normalizeText(task?.status, 'pending')
        const lane = normalizeText(task?.lane, 'general')
        const priority = normalizeText(task?.priority, 'medium')
        const dispatchCount = formatCount(task?.dispatchCount)
        return [
          `<button class="activity-row" data-task-row data-task-id="${escapeHtml(id)}" type="button">`,
          '<span class="activity-row-main">',
          `<strong>${escapeHtml(title)}</strong>`,
          `<span>${escapeHtml(lane)} · ${escapeHtml(priority)}</span>`,
          '</span>',
          '<span class="activity-row-side">',
          `<span>${escapeHtml(status)}</span>`,
          `<span>${escapeHtml(dispatchCount)}x</span>`,
          '</span>',
          '</button>',
        ].join('')
      })
      .join('')
  }

  function renderDispatches() {
    if (!els.dispatchList) return
    const dispatches = visibleDispatches()
    if (!dispatches.length) {
      els.dispatchList.innerHTML = ''
      return
    }
    els.dispatchList.innerHTML = dispatches
      .map((dispatch) => {
        const taskId = normalizeText(dispatch?.taskId)
        const cliKind = normalizeText(dispatch?.cliKind || dispatch?.agent, 'unknown')
        const status = normalizeText(dispatch?.status, 'unknown')
        const updatedAt = formatTime(dispatch?.updatedAt || dispatch?.startedAt)
        return [
          `<button class="activity-row" data-dispatch-row data-dispatch-id="${escapeHtml(taskId)}" type="button">`,
          '<span class="activity-row-main">',
          `<strong>${escapeHtml(taskId || 'dispatch')}</strong>`,
          `<span>${escapeHtml(cliKind)} · ${escapeHtml(updatedAt)}</span>`,
          '</span>',
          '<span class="activity-row-side">',
          `<span>${escapeHtml(status)}</span>`,
          `<span>${escapeHtml(formatCount(dispatch?.logLineCount))} lines</span>`,
          '</span>',
          '</button>',
        ].join('')
      })
      .join('')
  }

  function renderEmpty() {
    if (!els.empty) return
    els.empty.hidden = Boolean(visibleTasks().length || visibleDispatches().length || state.error)
  }

  function render() {
    renderCount()
    renderError()
    renderTasks()
    renderDispatches()
    renderEmpty()
    renderBridgeTokenState()
  }

  function openDrawer({ title, meta, body }) {
    if (!els.drawer) return
    if (els.drawerTitle) els.drawerTitle.textContent = title
    if (els.drawerMeta) els.drawerMeta.textContent = meta
    if (els.drawerBody) els.drawerBody.innerHTML = body
    els.drawer.hidden = false
    els.drawer.setAttribute('aria-hidden', 'false')
  }

  function closeDrawer() {
    if (!els.drawer) return
    els.drawer.hidden = true
    els.drawer.setAttribute('aria-hidden', 'true')
  }

  function openTaskDetail(task) {
    const dispatch = state.dispatches.find((item) => item?.taskId === task?.id)
    const title = normalizeText(task?.title, 'Untitled')
    const status = normalizeText(task?.status, 'pending')
    openDrawer({
      title,
      meta: `Task · ${status}`,
      body: [
        '<section class="activity-detail-section">',
        '<p class="activity-detail-eyebrow">Task</p>',
        renderMeta([
          ['status', status],
          ['lane', normalizeText(task?.lane, 'general')],
          ['priority', normalizeText(task?.priority, 'medium')],
          ['dispatchCount', formatCount(task?.dispatchCount)],
          ['lastDispatchedAt', formatTime(task?.lastDispatchedAt)],
        ]),
        '</section>',
        renderDispatchBlock(dispatch),
      ].join(''),
    })
  }

  function openDispatchDetail(dispatch) {
    const taskId = normalizeText(dispatch?.taskId, 'dispatch')
    openDrawer({
      title: taskId,
      meta: 'Dispatch',
      body: renderDispatchBlock(dispatch),
    })
  }

  function bindListEvents() {
    els.tasksList?.addEventListener('click', (event) => {
      const row = event.target?.closest?.('[data-task-row]')
      if (!row) return
      const taskId = normalizeText(row.getAttribute('data-task-id'))
      const task = state.tasks.find((item) => item?.id === taskId)
      if (task) openTaskDetail(task)
    })
    els.dispatchList?.addEventListener('click', (event) => {
      const row = event.target?.closest?.('[data-dispatch-row]')
      if (!row) return
      const taskId = normalizeText(row.getAttribute('data-dispatch-id'))
      const dispatch = state.dispatches.find((item) => item?.taskId === taskId)
      if (dispatch) openDispatchDetail(dispatch)
    })
    els.drawerClose?.addEventListener('click', closeDrawer)
    els.drawer?.addEventListener('click', (event) => {
      if (event.target === els.drawer) closeDrawer()
    })
    document.addEventListener('keydown', (event) => {
      if (event.key === 'Escape' && !els.drawer?.hidden) closeDrawer()
    })
  }

  function bindBridgeTokenForm() {
    els.bridgeTokenForm?.addEventListener('submit', (event) => {
      event.preventDefault()
      const input = els.bridgeTokenInput
      if (!(input instanceof HTMLInputElement)) return
      const token = normalizeText(input.value).replace(/^Bearer\s+/i, '')
      if (!token) {
        renderBridgeTokenState('enter bridge token')
        return
      }
      localStorage.setItem(bridgeAuthTokenKey, token)
      input.value = ''
      renderBridgeTokenState('bridge token saved')
    })
  }

  bindListEvents()
  bindBridgeTokenForm()
  render()

  return {
    setPayload(nextPayload) {
      const next = normalizePayload(nextPayload)
      if (next.tasks) state.tasks = next.tasks
      if (next.dispatches) state.dispatches = next.dispatches
      state.error = next.error
      render()
    },
  }
}
