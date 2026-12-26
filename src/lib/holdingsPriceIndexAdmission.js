// @ts-check
export function admitHoldingsPriceIndex(state) {
  const payload = state?.data
  const rejectBoth = (reason) => ({
    drawdown: { admitted: false, reason },
    vsBenchmark: { admitted: false, reason },
  })

  if (state?.status !== 'ready') return rejectBoth('hook_not_ready')
  if (payload?.status !== 'ready') return rejectBoth('payload_unavailable')
  if (payload.basis !== 'price-return') return rejectBoth('basis_mismatch')
  const { pricedCount, eligibleCount } = payload.coverage ?? {}
  if (
    !Number.isInteger(pricedCount) ||
    !Number.isInteger(eligibleCount) ||
    eligibleCount < 1 ||
    pricedCount !== eligibleCount
  ) {
    return rejectBoth('coverage_incomplete')
  }

  const drawdown =
    payload.drawdown?.status === 'ready'
      ? { admitted: true, reason: null }
      : { admitted: false, reason: 'layer_unavailable' }
  let vsBenchmark =
    payload.vsBenchmark?.status === 'ready'
      ? { admitted: true, reason: null }
      : { admitted: false, reason: 'layer_unavailable' }
  if (vsBenchmark.admitted) {
    const { observationDate, previousDate, alignedDayCount } = payload.index ?? {}
    if (
      !observationDate ||
      !previousDate ||
      payload.vsBenchmark.latestDate !== observationDate ||
      payload.vsBenchmark.previousDate !== previousDate
    ) {
      vsBenchmark = { admitted: false, reason: 'period_misaligned' }
    } else if (Number.isInteger(alignedDayCount) && alignedDayCount >= 0 && alignedDayCount < 21) {
      vsBenchmark = { admitted: false, reason: 'insufficient_history' }
    }
  }

  return { drawdown, vsBenchmark }
}
