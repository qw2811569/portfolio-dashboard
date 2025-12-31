// @ts-check

export const GLOBAL_TAP_TARGET_MINIMUM_PX = 44
export const GLOBAL_TAP_TARGET_SELECTOR = [
  'a[href]',
  'button',
  'input:not([type="hidden" i])',
  'select',
  'textarea',
  'summary',
  '[role="button"]',
  '[role="link"]',
  '[role="option"]',
  '[role="tab"]',
  '[tabindex]:not([tabindex="-1"])',
].join(',')

/**
 * This function is serialized into Chromium by Playwright. Keep all helpers
 * nested and browser-native.
 *
 * @param {{
 *   scenarioId: string
 *   rootSelector?: string
 *   selector?: string
 *   minimumPx?: number
 * }} options
 */
export function runTapTargetAuditInBrowser(options) {
  const scenarioId = String(options?.scenarioId || 'unnamed')
  const rootSelector = String(options?.rootSelector || 'body')
  const selector = String(options?.selector || '')
  const minimumPx = Number(options?.minimumPx || 44)
  const fatalErrors = []
  const violations = []
  const skipped = []
  const passes = []

  const root = document.querySelector(rootSelector)
  if (!root) {
    fatalErrors.push(`root-null: selector "${rootSelector}" did not resolve`)
    return {
      scenarioId,
      rootSelector,
      minimumPx,
      rawNodeCount: 0,
      auditedNodeCount: 0,
      proxyPassCount: 0,
      fatalErrors,
      violations,
      skipped,
      passes,
    }
  }

  const nodes = Array.from(root.querySelectorAll(selector))
  if (root instanceof Element && root.matches(selector)) nodes.unshift(root)
  if (nodes.length === 0) {
    fatalErrors.push(`0-node: selector "${selector}" found no candidates under ${rootSelector}`)
  }

  const rounded = (value) => Number(Number(value).toFixed(4))
  const rectJson = (rect) => ({
    x: rounded(rect.x),
    y: rounded(rect.y),
    width: rounded(rect.width),
    height: rounded(rect.height),
  })
  const nodeLabel = (node) => {
    const htmlNode = /** @type {HTMLElement} */ (node)
    return String(
      htmlNode.getAttribute('aria-label') ||
        htmlNode.getAttribute('title') ||
        htmlNode.getAttribute('placeholder') ||
        htmlNode.innerText ||
        htmlNode.textContent ||
        htmlNode.getAttribute('value') ||
        ''
    )
      .replace(/\s+/gu, ' ')
      .trim()
      .slice(0, 120)
  }
  const nodeFingerprint = (node) => {
    const htmlNode = /** @type {HTMLElement} */ (node)
    const tag = htmlNode.tagName.toLowerCase()
    const testId = htmlNode.getAttribute('data-testid')
    if (testId) return `${tag}[data-testid="${testId}"]`
    if (htmlNode.id) return `${tag}#${htmlNode.id}`
    const ariaLabel = htmlNode.getAttribute('aria-label')
    if (ariaLabel) return `${tag}[aria-label="${ariaLabel}"]`
    const name = htmlNode.getAttribute('name')
    if (name) return `${tag}[name="${name}"]`
    return `${tag}:${nodeLabel(htmlNode) || '<unnamed>'}`
  }
  const overlayRootFor = (node) =>
    /** @type {HTMLElement | null} */ (node.closest('[data-overlay-kind]'))
  const pageRootFor = (node) =>
    /** @type {HTMLElement | null} */ (
      node.closest('[data-testid$="-panel"],[data-testid$="-root"],main,[role="main"],#root')
    )
  const rootName = (node) => {
    if (!node) return null
    const htmlNode = /** @type {HTMLElement} */ (node)
    const testId = htmlNode.getAttribute('data-testid')
    const id = htmlNode.id
    const overlayKind = htmlNode.getAttribute('data-overlay-kind')
    return testId
      ? `[data-testid="${testId}"]`
      : id
        ? `#${id}`
        : overlayKind
          ? `[data-overlay-kind="${overlayKind}"]`
          : htmlNode.tagName.toLowerCase()
  }
  const attributionFor = (node) => {
    const overlayRoot = overlayRootFor(node)
    const pageRoot = pageRootFor(node)
    return {
      authorityRoot: rootSelector,
      surfaceRoot: overlayRoot ? 'overlay' : node.closest('#root') ? 'page' : 'body-portal',
      overlayRoot: rootName(overlayRoot),
      pageRoot: rootName(pageRoot),
    }
  }
  const treeState = (node) => {
    let current = /** @type {HTMLElement | null} */ (node)
    while (current && current !== root.parentElement) {
      if (current.hidden) return 'hidden-attribute'
      if (current.getAttribute('aria-hidden') === 'true') return 'aria-hidden'
      if (current.hasAttribute('inert')) return 'inert'
      const style = window.getComputedStyle(current)
      if (style.display === 'none') return 'display-none'
      if (style.visibility === 'hidden' || style.visibility === 'collapse') {
        return 'visibility-hidden'
      }
      if (Number.parseFloat(style.opacity || '1') === 0) return 'opacity-zero'
      if (style.pointerEvents === 'none') return 'pointer-blocked'
      current = current.parentElement
    }
    return null
  }
  const disabledState = (node) => {
    const formControl = /** @type {HTMLInputElement} */ (node)
    if (formControl.disabled) return 'disabled'
    if (node.getAttribute('aria-disabled') === 'true') return 'aria-disabled'
    const disabledFieldset = node.closest('fieldset[disabled]')
    if (disabledFieldset) return 'disabled-fieldset'
    return null
  }
  const associatedLabels = (node) => {
    if (
      !(
        node instanceof HTMLInputElement ||
        node instanceof HTMLSelectElement ||
        node instanceof HTMLTextAreaElement
      )
    ) {
      return []
    }
    return Array.from(node.labels || []).filter(
      (label) => label.control === node || label.contains(node)
    )
  }
  const labelProxyEvidence = (node) =>
    associatedLabels(node).map((label) => {
      const state = treeState(label)
      const rect = label.getBoundingClientRect()
      return {
        fingerprint: nodeFingerprint(label),
        associated: label.control === node || label.contains(node),
        state,
        rect: rectJson(rect),
        passes: !state && rect.width >= minimumPx && rect.height >= minimumPx,
      }
    })

  for (const node of nodes) {
    const fingerprint = nodeFingerprint(node)
    const attribution = attributionFor(node)
    const state = treeState(node) || disabledState(node)
    if (state) {
      skipped.push({ fingerprint, reason: state, attribution })
      continue
    }

    const rect = node.getBoundingClientRect()
    const measuredRect = rectJson(rect)
    if (rect.width <= 0 || rect.height <= 0 || node.getClientRects().length === 0) {
      skipped.push({ fingerprint, reason: 'no-rendered-box', rect: measuredRect, attribution })
      continue
    }

    const directPass = rect.width >= minimumPx && rect.height >= minimumPx
    const labelProxies = directPass ? [] : labelProxyEvidence(node)
    const proxy = labelProxies.find((candidate) => candidate.passes)
    const record = {
      fingerprint,
      tag: node.tagName.toLowerCase(),
      testId: node.getAttribute('data-testid'),
      label: nodeLabel(node),
      rect: measuredRect,
      attribution,
      proxy: proxy || null,
      labelProxies,
    }
    if (directPass || proxy) {
      passes.push({ ...record, via: proxy ? 'associated-label' : 'direct' })
    } else {
      violations.push(record)
    }
  }

  return {
    scenarioId,
    rootSelector,
    minimumPx,
    rawNodeCount: nodes.length,
    auditedNodeCount: passes.length + violations.length,
    proxyPassCount: passes.filter((record) => record.via === 'associated-label').length,
    fatalErrors,
    violations,
    skipped,
    passes,
  }
}

export function formatTapTargetAuditFailure(result) {
  const lines = [
    `[global-tap-target] ${result.scenarioId} @ ${result.rootSelector}`,
    `raw=${result.rawNodeCount} audited=${result.auditedNodeCount} skipped=${result.skipped.length} proxy=${result.proxyPassCount}`,
  ]
  for (const fatalError of result.fatalErrors) lines.push(`FATAL ${fatalError}`)
  for (const violation of result.violations) {
    const proxyText =
      violation.labelProxies.length > 0
        ? ` labels=${violation.labelProxies
            .map(
              (label) =>
                `${label.fingerprint} ${label.rect.width}x${label.rect.height} state=${label.state || 'active'}`
            )
            .join('; ')}`
        : ''
    lines.push(
      `FAIL ${violation.fingerprint} ${violation.rect.width}x${violation.rect.height}` +
        ` surface=${violation.attribution.surfaceRoot}` +
        ` page=${violation.attribution.pageRoot || '-'}` +
        ` overlay=${violation.attribution.overlayRoot || '-'}` +
        proxyText
    )
  }
  return lines.join('\n')
}

/**
 * @param {import('@playwright/test').Page} page
 * @param {{ scenarioId: string, rootSelector?: string, minimumPx?: number }} options
 */
export async function auditGlobalTapTargets(page, options) {
  return page.evaluate(runTapTargetAuditInBrowser, {
    scenarioId: options.scenarioId,
    rootSelector: options.rootSelector || 'body',
    selector: GLOBAL_TAP_TARGET_SELECTOR,
    minimumPx: options.minimumPx || GLOBAL_TAP_TARGET_MINIMUM_PX,
  })
}

/**
 * @param {import('@playwright/test').Page} page
 * @param {{ scenarioId: string, rootSelector?: string, minimumPx?: number }} options
 */
export async function assertGlobalTapTargets(page, options) {
  const result = await auditGlobalTapTargets(page, options)
  if (result.fatalErrors.length > 0 || result.violations.length > 0) {
    throw new Error(formatTapTargetAuditFailure(result))
  }
  return result
}
