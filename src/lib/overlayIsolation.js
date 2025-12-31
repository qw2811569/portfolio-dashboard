// @ts-check
// One manager owns isolation writes; owner hooks only register lifetimes.
const nextFrame = (callback) =>
  window.requestAnimationFrame
    ? window.requestAnimationFrame(callback)
    : window.setTimeout(callback, 0)
const cancelFrame = (id) =>
  window.cancelAnimationFrame ? window.cancelAnimationFrame(id) : window.clearTimeout(id)

const CONTROL = 'a[href],button,input,textarea,select,[tabindex],summary,[contenteditable="true"]'
const owners = []
const saved = new Map()
const savedModal = new Map()
let observer
let restoration = 0
let restorationTrigger = null
let generation = 0
let activation = null
let activationFrame = 0

// Read-only connected ownership snapshot; shortcut routing must inspect actual top identity.
export function getOverlayDialogs() {
  return owners.map((owner) => owner.dialog()).filter((dialog) => dialog?.isConnected)
}

// Read-only lifecycle signal for nonmodal consumers; they never own restoration.
export function isOverlayRestoringFocus() {
  return restoration !== 0
}

export function captureOverlayTrigger(element) {
  activation = element instanceof HTMLElement ? element : null
  cancelFrame(activationFrame)
  activationFrame = nextFrame(() => {
    activation = null
  })
}

export function overlayTargetAvailable(node) {
  if (
    !(node instanceof HTMLElement) ||
    !node.isConnected ||
    node.matches(':disabled') ||
    node.closest('[inert],[hidden],[aria-hidden="true"]')
  )
    return false
  for (let parent = node; parent; parent = parent.parentElement) {
    const style = getComputedStyle(parent)
    if (
      style.display === 'none' ||
      style.visibility === 'hidden' ||
      style.visibility === 'collapse'
    )
      return false
  }
  return true
}

function controls(owner) {
  return [
    ...new Set(
      owner
        .scopes()
        .flatMap((root) => [
          ...(root.matches(CONTROL) ? [root] : []),
          ...root.querySelectorAll(CONTROL),
        ])
    ),
  ]
    .filter(
      (node) =>
        node.tabIndex >= 0 && overlayTargetAvailable(node) && node.getClientRects().length > 0
    )
    .sort(
      (a, b) => (a.tabIndex > 0 ? a.tabIndex : Infinity) - (b.tabIndex > 0 ? b.tabIndex : Infinity)
    )
}

function inside(owner, node) {
  return owner.scopes().some((root) => root === node || root.contains(node))
}

function focus(node, preventScroll = true, focusVisible = undefined) {
  if (!overlayTargetAvailable(node)) return false
  node.focus({ preventScroll, ...(focusVisible === undefined ? {} : { focusVisible }) })
  return document.activeElement === node
}

function focusInitial(owner) {
  const panel = owner.dialog()
  if (!panel) return
  if (!panel.hasAttribute('tabindex')) panel.setAttribute('tabindex', '-1')
  if (focus(owner.options().initialFocus?.(), true, owner.options().focusVisible)) return
  for (const node of controls(owner)) if (focus(node)) return
  focus(panel)
}

function restoreAttribute(node, name, value) {
  if (value === null) node.removeAttribute(name)
  else node.setAttribute(name, value)
}

function reconcile() {
  const top = owners.at(-1)
  const isolated = new Set()
  const modalNodes = new Set()
  if (top) {
    const allowed = top.scopes()
    const visit = (node) => {
      if (!(node instanceof HTMLElement) || ['SCRIPT', 'STYLE', 'LINK'].includes(node.tagName))
        return
      if (allowed.some((scope) => scope === node || scope.contains(node))) return
      // Noninteractive status channels remain exposed, without exposing root controls.
      if (
        node.matches('[data-overlay-live-region], [role="status"], [role="log"]') &&
        !node.matches(CONTROL) &&
        !node.querySelector(CONTROL)
      )
        return
      if (
        allowed.some((scope) => node.contains(scope)) ||
        node.querySelector('[data-overlay-live-region]')
      ) {
        for (const child of node.children) visit(child)
      } else if (
        node.id === 'root' ||
        node.matches(CONTROL) ||
        node.querySelector(CONTROL) ||
        node.matches('[data-overlay-kind], [role="dialog"], [role="alertdialog"]')
      ) {
        isolated.add(node)
        modalNodes.add(node)
        // Portals isolate their outer shell; nested dialogs must also withdraw modal ownership.
        for (const dialog of node.querySelectorAll('[role="dialog"], [role="alertdialog"]'))
          modalNodes.add(dialog)
      }
    }
    for (const child of document.body.children) visit(child)
  }
  for (const [node, baseline] of saved) {
    if (isolated.has(node)) continue
    restoreAttribute(node, 'inert', baseline)
    saved.delete(node)
  }
  for (const node of isolated) {
    if (!saved.has(node)) saved.set(node, node.getAttribute('inert'))
    if (!node.hasAttribute('inert')) node.setAttribute('inert', '')
  }
  for (const [node, baseline] of savedModal) {
    if (modalNodes.has(node)) continue
    restoreAttribute(node, 'aria-modal', baseline)
    savedModal.delete(node)
  }
  for (const node of modalNodes) {
    if (!savedModal.has(node)) savedModal.set(node, node.getAttribute('aria-modal'))
    if (node.getAttribute('aria-modal') === 'true') node.removeAttribute('aria-modal')
  }
}

function cancelRestoration() {
  generation += 1
  cancelFrame(restoration)
  restoration = 0
  restorationTrigger = null
}

function keydown(event) {
  const owner = owners.at(-1)
  if (!owner) return
  if (event.key === 'Escape') {
    event.preventDefault()
    event.stopImmediatePropagation()
    owner.options().onEscape?.()
  } else if (event.key === 'Tab') {
    event.preventDefault()
    event.stopImmediatePropagation()
    reconcile()
    const nodes = controls(owner)
    const index = nodes.indexOf(document.activeElement)
    const next = event.shiftKey
      ? index <= 0
        ? nodes.length - 1
        : index - 1
      : index < 0 || index === nodes.length - 1
        ? 0
        : index + 1
    focus(nodes[next] || owner.dialog(), false)
  }
}

function focusin(event) {
  const owner = owners.at(-1)
  if (owner && !inside(owner, event.target)) focusInitial(owner)
  else if (!owner && event.target !== document.body) cancelRestoration()
}

function authBlocked() {
  cancelRestoration()
  owners.length = 0
  reconcile()
  stop()
}

function stop() {
  observer?.disconnect()
  observer = undefined
  window.removeEventListener('keydown', keydown, true)
  document.removeEventListener('focusin', focusin, true)
  window.removeEventListener('pf:auth-session-blocked', authBlocked)
}

/** @param {() => any} options */
export function registerOverlay(options) {
  const inheritedTrigger = restorationTrigger
  cancelRestoration()
  const settings = options()
  const trigger =
    settings.trigger?.() ||
    activation ||
    (overlayTargetAvailable(document.activeElement) && document.activeElement !== document.body
      ? document.activeElement
      : null) ||
    inheritedTrigger
  settings.onCaptureTrigger?.(trigger)
  const owner = {
    options,
    trigger,
    dialog: () => options().container(),
    portals: new Set(),
    scopes() {
      const panel = this.dialog()
      return [
        panel?.parentElement?.getAttribute('data-overlay-kind') ? panel.parentElement : panel,
        ...this.portals,
      ].filter((node) => node?.isConnected)
    },
  }
  owners.push(owner)
  if (!observer) {
    observer = new MutationObserver(() => {
      reconcile()
      const current = owners.at(-1)
      if (current && !restoration && !inside(current, document.activeElement)) focusInitial(current)
    })
    observer.observe(document.body, { childList: true, subtree: true })
    window.addEventListener('keydown', keydown, true)
    document.addEventListener('focusin', focusin, true)
    window.addEventListener('pf:auth-session-blocked', authBlocked)
  }
  reconcile()
  focusInitial(owner)
  let released = false
  return () => {
    if (released) return
    released = true
    const index = owners.indexOf(owner)
    if (index < 0) return
    const wasTop = owner === owners.at(-1)
    owners.splice(index, 1)
    // A same-commit replacement gets its lease before the empty-stack release.
    if (owners.length) reconcile()
    else
      queueMicrotask(() => {
        if (!owners.length) reconcile()
      })
    if (!owners.length) stop()
    if (!wasTop) return
    cancelRestoration()
    const token = generation
    const pendingTrigger = owners.length ? trigger : owner.options().restoreFocus?.() || trigger
    restorationTrigger = pendingTrigger
    let remaining = 20
    const restore = () => {
      if (token !== generation) return
      restoration = 0
      restorationTrigger = null
      reconcile()
      const parent = owners.at(-1)
      const active = document.activeElement
      if (
        overlayTargetAvailable(active) &&
        active !== document.body &&
        (parent ? inside(parent, active) : !inside(owner, active))
      )
        return
      if (parent) {
        if (focus(inside(parent, trigger) ? trigger : null) || focus(parent.dialog())) return
      } else {
        const latest = owner.options()
        const target = latest.restoreFocus?.() || trigger
        if (focus(target)) return
        if (
          latest.strictRestore !== true &&
          focus(latest.fallback?.() || document.querySelector('.app-shell.route-content'))
        )
          return
      }
      if (--remaining > 0) {
        restorationTrigger = pendingTrigger
        restoration = nextFrame(restore)
      }
    }
    restoration = nextFrame(restore)
  }
}

// Synchronous ownership avoids a MutationObserver window for selection/copy portals.
export function ownOverlayPortal(node) {
  const owner = owners.at(-1)
  if (!owner) return () => {}
  owner.portals.add(node)
  reconcile()
  return () => {
    owner.portals.delete(node)
    reconcile()
    if (owner === owners.at(-1))
      focus(owner.dialog().querySelector('[data-testid="weekly-export-copy"]'))
  }
}
