// @ts-check
export function completionReadings(rows, pid = 'me', version = 1) {
  const selected = {
    portfolioId: pid,
    status: 'confirmed',
    value: rows,
    requestId: version,
    dataVersion: version,
  }
  return {
    activePortfolioId: pid,
    fields: {
      holdings: {
        portfolioId: pid,
        selected,
        latestAttempt: {
          status: 'confirmed',
          selectedRequestId: version,
          selectedDataVersion: version,
        },
      },
    },
  }
}
export const holding = (code = '2330', extra = {}) => ({
  code,
  name: `名稱${code}`,
  type: '股票',
  qty: 1,
  ...extra,
})
export const history = (extra = {}) =>
  Object.fromEntries(
    Object.entries({
      targets: { terminal: true, value: {} },
      fundamentals: { terminal: true, value: {} },
      holdingDossiers: { terminal: true, value: [] },
      ...extra,
    }).map(([key, value]) => [key, { status: 'confirmed', ...value }])
  )
