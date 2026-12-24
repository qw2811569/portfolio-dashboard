// Public-data-only fixtures mirroring the B-fix-8 daily-events samples.
// All tickers are public large caps; dates are supplied explicitly by each test.

export function makeDailyEventsAllOkFixture(date = '2026-12-23', { events = [] } = {}) {
  return {
    generatedAt: `${date}T15:39:23.996Z`,
    lookaheadDays: 30,
    stockCodes: ['2330', '2317', '2454', '0050'],
    sources: [
      'revenue-calendar',
      'fixed-calendar',
      'market-holidays',
      'dgbas-calendar',
      'cbc-fx',
      'twse-ex-rights',
      'mof-calendar',
      'finmind-news',
    ],
    sourceStatus: {
      'revenue-calendar': { status: 'ok', count: 1, label: '月營收行事曆' },
      'fixed-calendar': { status: 'empty', count: 0, label: '固定行事曆' },
      'market-holidays': { status: 'ok', count: 2, label: '開休市日曆' },
      'dgbas-calendar': { status: 'ok', count: 1, label: '主計總處' },
      'cbc-fx': { status: 'ok', count: 1, label: '央行外匯存底' },
      'cbc-news': { status: 'ok', count: 2, label: '央行新聞' },
      'fsc-rss': { status: 'ok', count: 2, label: '金管會' },
      'twse-ex-rights': { status: 'ok', count: 1, label: '證交所除權息' },
      'mof-calendar': { status: 'ok', count: 1, label: '財政部' },
      mops: { status: 'not_checked', count: 0, label: 'MOPS 公告' },
      'finmind-news': { status: 'ok', count: 3, label: 'FinMind 新聞' },
    },
    stats: {
      stockCount: 4,
      finmindAttempted: 4,
      finmindFailed: 0,
      fixedCount: 2,
      finmindCount: 3,
      geminiCount: 0,
      total: events.length,
    },
    events,
  }
}

export function makeDailyEventsOldFormatFixture(date = '2026-12-23', { events = [] } = {}) {
  return {
    generatedAt: `${date}T15:39:23.996Z`,
    lookaheadDays: 30,
    stockCodes: ['2330', '2317', '2454', '0050'],
    sources: ['fixed-calendar', 'market-holidays', 'finmind-news'],
    stats: {
      stockCount: 4,
      finmindAttempted: 4,
      finmindFailed: 0,
      fixedCount: 2,
      finmindCount: 2,
      geminiCount: 0,
      total: events.length,
    },
    events,
  }
}

export function makeDailyEventsSourcesFailedFixture(date = '2026-12-23', { events = [] } = {}) {
  return {
    generatedAt: `${date}T15:42:40.472Z`,
    lookaheadDays: 30,
    stockCodes: ['2330', '2317', '2454', '0050'],
    sources: ['revenue-calendar', 'fixed-calendar', 'market-holidays', 'cbc-news'],
    sourceStatus: {
      'revenue-calendar': { status: 'ok', count: 1, label: '月營收行事曆' },
      'fixed-calendar': { status: 'empty', count: 0, label: '固定行事曆' },
      'market-holidays': { status: 'ok', count: 2, label: '開休市日曆' },
      'dgbas-calendar': { status: 'failed', count: 0, label: '主計總處', reason: 'timeout' },
      'cbc-board': { status: 'empty', count: 0, label: '央行理監事會' },
      'cbc-fx': { status: 'failed', count: 0, label: '央行外匯存底', reason: 'http_500' },
      'cbc-news': { status: 'ok', count: 2, label: '央行新聞' },
      'fsc-rss': { status: 'failed', count: 0, label: '金管會', reason: 'http_500' },
      'twse-ex-rights': { status: 'failed', count: 0, label: '證交所除權息', reason: 'http_500' },
      'mof-calendar': { status: 'failed', count: 0, label: '財政部', reason: 'fetch_failed' },
      mops: { status: 'not_checked', count: 0, label: 'MOPS 公告' },
      'finmind-news': {
        status: 'failed',
        count: 0,
        label: 'FinMind 新聞',
        reason: 'failed:4/4',
        failedCount: 4,
        totalCount: 4,
      },
    },
    stats: {
      stockCount: 4,
      finmindAttempted: 4,
      finmindFailed: 4,
      fixedCount: 2,
      finmindCount: 0,
      geminiCount: 0,
      total: events.length,
    },
    events,
  }
}
