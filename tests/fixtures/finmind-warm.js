// @ts-check
/** A complete internal daily response, independent of the coverage oracle. */
export function warmFixture(input, { weekdaysOnly = false } = {}) {
  const url = new URL(String(input))
  const startDate = url.searchParams.get('start_date')
  const endDate = url.searchParams.get('end_date')
  const data = []
  const cursor = new Date(`${startDate}T00:00:00Z`)
  const end = new Date(`${endDate}T00:00:00Z`)
  while (cursor <= end) {
    if (!weekdaysOnly || ![0, 6].includes(cursor.getUTCDay())) {
      data.push({ date: cursor.toISOString().slice(0, 10) })
    }
    cursor.setUTCDate(cursor.getUTCDate() + 1)
  }
  return {
    success: true,
    dataset: url.searchParams.get('dataset'),
    code: url.searchParams.get('code'),
    startDate,
    endDate,
    data,
    provenance: {
      source: 'finmind',
      freshness: 'live',
      fetchedAt: new Date().toISOString(),
      preliminary: false,
      fallbackReason: null,
    },
  }
}
