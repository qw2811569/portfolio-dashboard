// @ts-check
// The trade wizard no longer opens on a later step from a URL or a design state: rows only come from
// the owner's own input. Browser checks that need steps 2 to 4 therefore type one made-up trade.

export const TRADE_WIZARD_STEP_MARKERS = Object.freeze({
  parse: '[data-testid="trade-parse-results"]',
  preview: '[data-testid="trade-preview-panel"]',
  done: '[data-testid="trade-wizard-applied"]',
})

/** @type {ReadonlyArray<'parse' | 'preview' | 'done'>} */
export const TRADE_WIZARD_LATER_STEPS = Object.freeze(['parse', 'preview', 'done'])

/**
 * Tick the shared date and 「我核對過這筆」 on every row, wherever they are asked for. Made-up trades are unknown to the app, so they do.
 *
 * @param {import('playwright').Page} page
 */
export async function tickCheckedTradeRows(page) {
  await page.getByTestId('trade-parse-results').waitFor({ state: 'visible', timeout: 30000 })
  for (const testId of ['trade-batch-date-check', 'trade-row-check']) {
    for (const box of await page.getByTestId(testId).all()) await box.check()
  }
}

/**
 * Move the wizard from the step before `step` onto `step`, the way a person does. Expects a page that
 * is on step 1 (for `parse`), step 2 (for `preview`) or step 3 with the disclaimer acknowledged
 * (for `done`).
 *
 * @param {import('playwright').Page} page
 * @param {'parse' | 'preview' | 'done'} step
 */
export async function advanceTradeWizardTo(page, step) {
  if (step === 'parse') {
    await page.getByTestId('manual-trade-code-input').fill('1503')
    await page.getByTestId('manual-trade-name-input').fill('合成資料')
    await page.getByTestId('manual-trade-qty-input').fill('1000')
    await page.getByTestId('manual-trade-price-input').fill('100')
    await page.getByTestId('manual-trade-submit-btn').click()
  }
  if (step === 'preview') {
    await tickCheckedTradeRows(page)
    await page.getByTestId('trade-wizard-to-preview').click()
  }
  if (step === 'done') await page.getByTestId('trade-confirm-btn').click()
  await page.locator(TRADE_WIZARD_STEP_MARKERS[step]).waitFor({ state: 'visible', timeout: 30000 })
}
