/**
 * Daily print renderer · v2 handoff §3.6.B.
 *
 * Static-asset script (no module bundler). The print page IIFE in
 * daily-report-print.html exposes `window.__DAILY_PRINT_PAYLOAD__`
 * after reading the localStorage bridge; this script populates every
 * `[data-print-bind="..."]` and `[data-print-list="..."]` site with
 * data from that payload. Missing / wrong-schema / expired payloads render
 * an explicit blank state so static mockup content never leaks into PDFs.
 *
 * Per Codex §3.6.B R0:
 *   - querySelectorAll, not querySelector — date appears in 7+ pages
 *   - data-print-bind / data-print-list (not data-bind) to avoid collision
 *   - text writes via textContent only (never innerHTML)
 *   - schemaVersion === 1 gate
 *   - small portfolios render real rows (not 「資料較少」 warning)
 *   - missing payload renders a blank incomplete-analysis state
 */
;(function () {
  'use strict'

  var BLANK_COPY = '今日分析未完成 · 請從持倉看板重新進入 PDF 輸出流程，等資料齊全後再輸出'
  var EXPIRED_COPY = '這個列印頁過期了，回收盤分析再按一次輸出 PDF'
  var ROLL_CALL_PLACEHOLDER = '—'
  var ROLL_CALL_GROUP_ROW_CAP = 5
  var ROLL_CALL_GROUPS = [
    { key: 'ai_semi', label: 'AI · 半導體' },
    { key: 'semi_downstream', label: '半導體下游' },
    { key: 'finance', label: '金融' },
    { key: 'other', label: '其他' },
  ]

  function setAllText(key, text) {
    var nodes = document.querySelectorAll('[data-print-bind="' + key + '"]')
    var safe = text == null ? '' : String(text)
    for (var i = 0; i < nodes.length; i += 1) {
      nodes[i].textContent = safe
    }
  }

  // New payloads supply roundDecimal results. Fall back for already-open legacy exports.
  var wholeYuan = {}
  function fmtMoney(n) {
    var num = toRollCallNumber(n)
    if (num == null) return '--'
    return (wholeYuan[num] ?? Math.round(num)).toLocaleString()
  }

  function fmtSignedMoney(n) {
    var num = toRollCallNumber(n)
    if (num == null) return '--'
    var rounded = wholeYuan[num] ?? Math.round(num)
    return (rounded >= 0 ? '+' : '') + rounded.toLocaleString()
  }

  function fmtSignedPct(n, digits) {
    var num = toRollCallNumber(n)
    if (num == null) return '--'
    var fixed = num.toFixed(typeof digits === 'number' ? digits : 2)
    return (num >= 0 ? '+' : '') + fixed + '%'
  }

  function fmtPct(n, digits) {
    var num = toRollCallNumber(n)
    if (num == null) return '--'
    return num.toFixed(typeof digits === 'number' ? digits : 0) + '%'
  }

  function toRollCallNumber(value) {
    if (value == null || typeof value === 'boolean') return null
    if (typeof value === 'string' && value.trim() === '') return null
    var num = Number(value)
    return Number.isFinite(num) ? num : null
  }

  function fmtRollCallMoney(value) {
    var num = toRollCallNumber(value)
    return num == null ? ROLL_CALL_PLACEHOLDER : fmtSignedMoney(num)
  }

  function fmtRollCallPct(value) {
    var num = toRollCallNumber(value)
    return num == null ? ROLL_CALL_PLACEHOLDER : fmtSignedPct(num, 2)
  }

  function toneClass(base, value) {
    var num = toRollCallNumber(value)
    if (num == null || num === 0) return base
    return base + (num > 0 ? ' pos' : ' neg')
  }

  function rollCallGroupKeyFromIndustry(industry) {
    var text = String(industry || '').trim()
    if (!text) return 'other'
    if (/金融|銀行|金控|證券|保險|投信/.test(text)) return 'finance'
    if (/半導體|IC|晶圓|記憶體|矽|封測|CoWoS|IP|ASIC|晶片/.test(text)) return 'ai_semi'
    if (/散熱|代工|PCB|材料|載板|ABF|伺服器|伺服|ODM|EMS|光通訊|電感|被動元件/.test(text)) {
      return 'semi_downstream'
    }
    return 'other'
  }

  function normalizeRollCallGroupKey(groupKey, industry) {
    var key = String(groupKey || '').trim()
    if (key === 'ai_semi' || key === 'semi_downstream' || key === 'finance' || key === 'other') {
      return key
    }
    return rollCallGroupKeyFromIndustry(industry)
  }

  function isExpired(payload) {
    return typeof payload.expiresAtMs === 'number' && payload.expiresAtMs <= Date.now()
  }

  function parseReportDate(reportDate) {
    if (!reportDate) return null
    var raw = String(reportDate).replace(/\//g, '-').slice(0, 10)
    var m = raw.match(/^(\d{4})-(\d{2})-(\d{2})$/)
    if (!m) return null
    var y = parseInt(m[1], 10)
    var mo = parseInt(m[2], 10)
    var d = parseInt(m[3], 10)
    if (y < 1900 || y > 2999 || mo < 1 || mo > 12 || d < 1 || d > 31) return null
    var dt = new Date(y, mo - 1, d)
    if (dt.getFullYear() !== y || dt.getMonth() !== mo - 1 || dt.getDate() !== d) return null
    return { year: y, month: mo, day: d }
  }

  function isNonNegativeInt(v) {
    return typeof v === 'number' && isFinite(v) && Math.floor(v) === v && v >= 0
  }

  function isPrintablePayload(payload) {
    if (!payload || typeof payload !== 'object' || payload.schemaVersion !== 1) return false
    if (!parseReportDate(payload.reportDate)) return false
    if (!isNonNegativeInt(payload.holdingsCount)) return false
    if (payload.viewMode === 'insider-compressed') {
      if (typeof payload.portfolioName !== 'string') return false
      if (
        payload.totalVal !== null &&
        (typeof payload.totalVal !== 'number' || !isFinite(payload.totalVal))
      ) {
        return false
      }
      if (
        payload.totalTodayPnl !== null &&
        (typeof payload.totalTodayPnl !== 'number' || !isFinite(payload.totalTodayPnl))
      ) {
        return false
      }
      return true
    }
    var summary = payload.changeSummary
    if (!summary || typeof summary !== 'object') return false
    if (
      !isNonNegativeInt(summary.positiveCount) ||
      !isNonNegativeInt(summary.negativeCount) ||
      !isNonNegativeInt(summary.flatCount)
    ) {
      return false
    }
    if (payload.themeSections != null) {
      if (!Array.isArray(payload.themeSections)) return false
      for (var i = 0; i < payload.themeSections.length; i += 1) {
        var sec = payload.themeSections[i]
        if (sec != null && (!sec || typeof sec !== 'object' || !Array.isArray(sec.holdings))) {
          return false
        }
      }
    }
    return true
  }

  function sanitizeDailyReturnPath(rawPath, fallbackPid) {
    var safePid = /^[a-zA-Z0-9_-]{1,64}$/.test(String(fallbackPid || '').trim())
      ? String(fallbackPid).trim()
      : ''
    var validDate = ''
    var str = typeof rawPath === 'string' ? rawPath.trim() : ''
    if (str && str.charAt(0) === '/' && str.charAt(1) !== '/') {
      var qIdx = str.indexOf('?')
      var pathname = qIdx >= 0 ? str.slice(0, qIdx) : str
      var query = qIdx >= 0 ? str.slice(qIdx + 1) : ''
      var m = pathname.match(/^\/portfolio\/([a-zA-Z0-9_-]{1,64})\/daily\/?$/)
      if (m && !safePid) safePid = m[1]
      if (query && typeof URLSearchParams === 'function') {
        try {
          var qp = new URLSearchParams(query)
          var rawDate = String(qp.get('date') || '').trim()
          var dm = rawDate.match(/^(\d{4})[-/](\d{2})[-/](\d{2})$/)
          if (dm) validDate = dm[1] + '-' + dm[2] + '-' + dm[3]
        } catch (e) {
          validDate = ''
        }
      }
    }
    if (!safePid) return ''
    var base = '/portfolio/' + encodeURIComponent(safePid) + '/daily'
    return validDate ? base + '?date=' + validDate : base
  }

  function resolveSafeReturnUrl(payload) {
    var pid = payload && typeof payload.portfolioId === 'string' ? payload.portfolioId.trim() : ''
    var fromPayload = sanitizeDailyReturnPath(payload && payload.returnUrl, pid)
    if (fromPayload) return fromPayload
    try {
      if (typeof document !== 'undefined' && document.referrer && typeof window !== 'undefined') {
        var refUrl = new URL(document.referrer, window.location.origin)
        if (refUrl.origin === window.location.origin) {
          var fromRef = sanitizeDailyReturnPath(refUrl.pathname + refUrl.search, pid)
          if (fromRef) return fromRef
        }
      }
    } catch (e) {
      /* ignore malformed referrer */
    }
    return '/portfolio/me/daily'
  }

  function renderBlankState(message, payload) {
    if (!document.body) return
    document.body.className = ''
    document.body.innerHTML = ''
    var blank = document.createElement('div')
    blank.className = 'daily-print-blank'
    var text = document.createElement('span')
    text.textContent = message || BLANK_COPY
    blank.appendChild(text)
    var link = document.createElement('a')
    link.className = 'daily-print-back-link'
    link.href = resolveSafeReturnUrl(payload)
    link.textContent = '回收盤分析'
    blank.appendChild(link)
    document.body.appendChild(blank)
  }

  function applyCompressedMode(compressed) {
    if (!document.body) return
    document.body.classList.toggle('print-compressed', compressed)
    var nodes = document.querySelectorAll('.p6-cumulative, .p7-industry-legend, .roll-call-title')
    for (var i = 0; i < nodes.length; i += 1) {
      nodes[i].style.display = compressed ? 'none' : ''
    }
  }

  function applyQuickMode(quick) {
    if (!document.body) return
    document.body.classList.toggle('print-quick', Boolean(quick))
    setAllText('quick-pdf-label', quick ? '快版' : '')
  }

  var ROMAN_MONTH = ['', 'I', 'II', 'III', 'IV', 'V', 'VI', 'VII', 'VIII', 'IX', 'X', 'XI', 'XII']
  var WEEKDAY_ZH = ['日', '一', '二', '三', '四', '五', '六']
  var MONTH_EN = [
    '',
    'Jan',
    'Feb',
    'Mar',
    'Apr',
    'May',
    'Jun',
    'Jul',
    'Aug',
    'Sep',
    'Oct',
    'Nov',
    'Dec',
  ]
  var WEEKDAY_EN = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat']

  // Codex §3.6.B C2 R1 #2 — `MMXXV` was hardcoded for 2025. Convert
  // any reasonable Gregorian year to roman so 2026 renders as
  // `MMXXVI`, etc. Pure helper, exported for tests.
  function toRomanYear(n) {
    var year = parseInt(n, 10)
    if (!Number.isFinite(year) || year <= 0 || year > 3999) return ''
    var map = [
      [1000, 'M'],
      [900, 'CM'],
      [500, 'D'],
      [400, 'CD'],
      [100, 'C'],
      [90, 'XC'],
      [50, 'L'],
      [40, 'XL'],
      [10, 'X'],
      [9, 'IX'],
      [5, 'V'],
      [4, 'IV'],
      [1, 'I'],
    ]
    var out = ''
    var remaining = year
    for (var i = 0; i < map.length; i += 1) {
      while (remaining >= map[i][0]) {
        out += map[i][1]
        remaining -= map[i][0]
      }
    }
    return out
  }

  function bindCoverDates(reportDate) {
    var parsed = parseReportDate(reportDate)
    if (!parsed) return
    var y = parsed.year
    var m = parsed.month
    var d = parsed.day
    // best-effort weekday — uses Date constructor; UTC-stable enough for
    // the Taipei market close timestamp window.
    var jsDate = new Date(y, m - 1, d)
    var dow = jsDate.getDay()
    var pad = function (v) {
      return v < 10 ? '0' + v : '' + v
    }
    var romanYear = toRomanYear(y)
    setAllText(
      'cover-toolbar-meta',
      '收盤分析 · ' + y + '.' + pad(m) + '.' + pad(d) + '（' + WEEKDAY_ZH[dow] + '）'
    )
    // Codex §3.6.B C2 R1 #3 — `\n` in `textContent` is not visible
    // unless the element preserves whitespace. Set inline
    // `white-space: pre-line` so the dynamic 2-line bigdate renders
    // identically to the mockup `<br/>` fallback.
    var bigdateNodes = document.querySelectorAll('[data-print-bind="cover-bigdate"]')
    for (var bi = 0; bi < bigdateNodes.length; bi += 1) {
      bigdateNodes[bi].style.whiteSpace = 'pre-line'
      bigdateNodes[bi].textContent = y + '.\n' + pad(m) + '.' + pad(d)
    }
    setAllText('cover-day', '' + d)
    setAllText('cover-ym', y + ' · ' + ROMAN_MONTH[m] + ' · ' + WEEKDAY_EN[dow].toUpperCase())
    setAllText(
      'cover-spine',
      WEEKDAY_EN[dow].toUpperCase() + ' · ' + d + ' ' + ROMAN_MONTH[m] + ' ' + romanYear
    )
    setAllText(
      'cover-colophon',
      WEEKDAY_EN[dow] + ' · ' + d + ' ' + MONTH_EN[m] + ' · ' + romanYear
    )
    setAllText('page-header-date', d + ' · ' + ROMAN_MONTH[m] + ' · ' + romanYear)
  }

  function fmtSignedPp(value, fractionDigits) {
    var num = toRollCallNumber(value)
    if (num == null) return '--'
    var fixed = Math.abs(num).toFixed(fractionDigits)
    if (num > 0) return '+' + fixed + 'pp'
    if (num < 0) return '-' + fixed + 'pp'
    return '+0.' + new Array(fractionDigits + 1).join('0') + 'pp'
  }

  function buildKpiTodayPnlSub(payload) {
    var base =
      payload.portfolioReturnPct != null &&
      isFinite(payload.portfolioReturnPct) &&
      payload.totalVal > 0
        ? fmtSignedPct(payload.portfolioReturnPct, 2)
        : '--'
    var note =
      typeof payload.todayPnlCoverageNote === 'string' ? payload.todayPnlCoverageNote.trim() : ''
    if (!note) return base
    return base === '--' ? note : base + ' · ' + note
  }

  function bindHoldingsPriceIndex(payload) {
    var hpi = payload.holdingsPriceIndex
    var benchmarkLabel = payload.viewMode === 'insider-compressed' ? '大盤' : '0050'
    if (hpi && hpi.status === 'admitted') {
      setAllText('hpi-title', '持股價格 vs ' + benchmarkLabel + '（未含股息／現金）')
      setAllText(
        'hpi-comparison',
        '持股 ' +
          fmtSignedPct(hpi.portfolioReturnPct, 2) +
          '｜' +
          benchmarkLabel +
          ' ' +
          fmtSignedPct(hpi.benchmarkReturnPct, 2) +
          '｜差 ' +
          fmtSignedPp(hpi.diffPct, 2)
      )
      var parts = String(hpi.latestDate).split('-')
      setAllText('hpi-date', '截至 ' + Number(parts[1]) + '/' + Number(parts[2]))
      var disclosureCopy = [
        '只看持股價格',
        '不含股息、現金與入出金',
        '權證 ' + hpi.excludedWarrantCount + ' 檔不計入',
        '假設每日收盤後依當時持股換倉，不反映日內成交時點與成交價',
      ]
      for (var i = 0; i < 4; i += 1) setAllText('hpi-disclosure-' + i, disclosureCopy[i])
      return
    }
    setAllText('hpi-title', '')
    setAllText(
      'hpi-comparison',
      hpi && hpi.reason === 'report_date_mismatch'
        ? '持股 vs ' + benchmarkLabel + '：這份日報的日期與可核對的價格比較日期不同，不列入。'
        : '持股 vs ' + benchmarkLabel + '：列印當下尚無可核對的價格比較。'
    )
    setAllText('hpi-date', '')
    for (var j = 0; j < 4; j += 1) setAllText('hpi-disclosure-' + j, '')
  }

  function countMissingReasons(rows) {
    var missingPriceCount = 0
    var missingQtyCount = 0
    var missingPrevCloseCount = 0
    var missingOtherCount = 0
    var list = Array.isArray(rows) ? rows : []
    for (var i = 0; i < list.length; i += 1) {
      var row = list[i]
      var reason =
        row && row.missingReason !== undefined
          ? row.missingReason
          : row && row.invalidQty
            ? 'missing-qty'
            : toRollCallNumber(row && row.todayPnl) == null
              ? 'missing-price'
              : null
      if (reason === 'missing-qty') missingQtyCount += 1
      else if (reason === 'missing-price') missingPriceCount += 1
      else if (reason === 'missing-prev-close') missingPrevCloseCount += 1
      else if (reason === 'other') missingOtherCount += 1
    }
    return {
      missingPriceCount: missingPriceCount,
      missingQtyCount: missingQtyCount,
      missingPrevCloseCount: missingPrevCloseCount,
      missingOtherCount: missingOtherCount,
    }
  }

  function formatOmissionSuffix(payload, prefix) {
    var missingPriceCount =
      typeof payload?.missingPriceCount === 'number' && payload.missingPriceCount > 0
        ? payload.missingPriceCount
        : 0
    var missingQtyCount =
      typeof payload?.missingQtyCount === 'number' && payload.missingQtyCount > 0
        ? payload.missingQtyCount
        : 0
    var missingPrevCloseCount =
      typeof payload?.missingPrevCloseCount === 'number' && payload.missingPrevCloseCount > 0
        ? payload.missingPrevCloseCount
        : 0
    var missingOtherCount =
      typeof payload?.missingOtherCount === 'number' && payload.missingOtherCount > 0
        ? payload.missingOtherCount
        : 0
    var parts = []
    if (missingPriceCount > 0) parts.push(prefix + missingPriceCount + ' 檔無報價')
    if (missingQtyCount > 0) parts.push(prefix + missingQtyCount + ' 檔股數讀不到')
    if (missingPrevCloseCount > 0) parts.push(missingPrevCloseCount + ' 檔缺前一天收盤，不算漲跌')
    if (missingOtherCount > 0) parts.push(prefix + missingOtherCount + ' 檔缺今日損益')
    return parts.length > 0 ? '（' + parts.join('、') + '）' : ''
  }

  function buildCoverageStatusText(payload) {
    if (payload.viewMode === 'insider-compressed') {
      return '合規壓縮模式' + formatOmissionSuffix(payload, '少算 ')
    }
    var summary = payload.changeSummary
    var base =
      summary.positiveCount + ' 漲 ' + summary.negativeCount + ' 跌 ' + summary.flatCount + ' 持平'
    return base + formatOmissionSuffix(payload, '少算 ')
  }

  function applyKpiValueFit(bindKey, text) {
    var nodes = document.querySelectorAll('[data-print-bind="' + bindKey + '"]')
    var len = String(text == null ? '' : text).length
    var cls = len >= 12 ? 'val-len-12' : len >= 7 ? 'val-len-' + len : ''
    for (var i = 0; i < nodes.length; i += 1) {
      var el = nodes[i]
      el.style.fontSize = ''
      for (var n = 7; n <= 12; n += 1) {
        el.classList.remove('val-len-' + n)
      }
      if (cls) el.classList.add(cls)
      fitSingleKpiElement(el)
    }
  }

  function fitSingleKpiElement(el) {
    if (!el || typeof window === 'undefined' || !el.clientWidth) return
    if (el.scrollWidth <= el.clientWidth) return
    var cs = window.getComputedStyle ? window.getComputedStyle(el) : null
    var size = cs && parseFloat(cs.fontSize) ? parseFloat(cs.fontSize) : 24
    while (el.scrollWidth > el.clientWidth && size > 14) {
      size = Math.max(14, size - 1)
      el.style.fontSize = size + 'px'
    }
  }

  function fitAllKpiValues() {
    var keys = ['kpi-today-pnl', 'kpi-top-contrib-code', 'kpi-total-val']
    for (var k = 0; k < keys.length; k += 1) {
      var nodes = document.querySelectorAll('[data-print-bind="' + keys[k] + '"]')
      for (var i = 0; i < nodes.length; i += 1) {
        fitSingleKpiElement(nodes[i])
      }
    }
  }

  function applyToneClasses(bindKey, value) {
    var nodes = document.querySelectorAll('[data-print-bind="' + bindKey + '"]')
    var num = typeof value === 'number' && isFinite(value) ? value : null
    for (var i = 0; i < nodes.length; i += 1) {
      nodes[i].classList.remove('pos', 'neg', 'cta')
      if (num != null && num > 0) nodes[i].classList.add('pos')
      else if (num != null && num < 0) nodes[i].classList.add('neg')
    }
  }

  function bindKpis(payload) {
    var todayPnlText = fmtSignedMoney(payload.totalTodayPnl)
    setAllText('kpi-today-pnl', todayPnlText)
    applyKpiValueFit('kpi-today-pnl', todayPnlText)
    applyToneClasses('kpi-today-pnl', payload.totalTodayPnl)
    setAllText('kpi-today-pnl-sub', buildKpiTodayPnlSub(payload))
    if (payload.topContributors && payload.topContributors[0]) {
      var top = payload.topContributors[0]
      setAllText('kpi-top-contrib-code', top.code)
      applyKpiValueFit('kpi-top-contrib-code', top.code)
      // Codex §3.6.B C2 R1 #4 — when the portfolio's net P&L is 0, or the single
      // contributor exceeds 100% of the net move or has the opposite sign, omit the
      // meaningless "占今日 N%" share (it would print values like 10000%).
      var totalPnl = toRollCallNumber(payload.totalTodayPnl)
      var totalAbs = totalPnl != null ? Math.abs(totalPnl) : null
      var topPnl = toRollCallNumber(top.todayPnl)
      var sameSign =
        totalPnl != null &&
        topPnl != null &&
        ((totalPnl > 0 && topPnl > 0) || (totalPnl < 0 && topPnl < 0))
      var contribPct =
        totalAbs != null && totalAbs > 0 && topPnl != null
          ? Math.round((Math.abs(topPnl) / totalAbs) * 100)
          : null
      if (totalAbs != null && totalAbs > 0 && sameSign && contribPct <= 100) {
        setAllText(
          'kpi-top-contrib-sub',
          top.name + ' ' + fmtSignedMoney(topPnl) + ' · 占今日 ' + contribPct + '%'
        )
      } else if (totalPnl === 0) {
        setAllText('kpi-top-contrib-sub', top.name + ' ' + fmtSignedMoney(topPnl) + ' · 今日淨額 0')
      } else {
        setAllText('kpi-top-contrib-sub', top.name + ' ' + fmtSignedMoney(topPnl))
      }
    } else {
      setAllText('kpi-top-contrib-code', '--')
      applyKpiValueFit('kpi-top-contrib-code', '--')
      setAllText('kpi-top-contrib-sub', '今日無顯著貢獻者')
    }
    var isFixed = payload && payload.reportFormat === 'fixed'
    var isCompressed = payload && payload.viewMode === 'insider-compressed'
    var totalValText = fmtMoney(payload.totalVal)
    setAllText('kpi-total-val', totalValText)
    applyKpiValueFit('kpi-total-val', totalValText)
    setAllText('kpi-total-val-note', isCompressed ? '' : payload.fixedMarketValueNote || '')
    setAllText('p2-stats-footnote', isCompressed ? '' : payload.fixedStatsFootnote || '')
    var subText = payload.holdingsCount + ' 檔 · ' + buildCoverageStatusText(payload)
    if (
      payload.viewMode !== 'insider-compressed' &&
      !isFixed &&
      (payload.totalVal == null || payload.totalVal <= 0)
    ) {
      subText += ' · 這份報告沒有存當天市值'
    }
    setAllText('kpi-total-val-sub', subText)
  }

  function bindStatBlocks(payload) {
    var top = payload.topHolding
    var hasValidMarketValue =
      payload.totalVal != null && isFinite(payload.totalVal) && payload.totalVal > 0
    var missingPriceCount =
      typeof payload.missingPriceCount === 'number' && payload.missingPriceCount > 0
        ? payload.missingPriceCount
        : 0
    if (payload.viewMode === 'insider-compressed') {
      setAllText('stat-top-concentration', '--')
      setAllText('stat-top-concentration-sub', '合規壓縮模式 · 不揭露個股')
    } else if (!hasValidMarketValue && (payload.holdingsCount || 0) > 0) {
      setAllText('stat-top-concentration', '--')
      setAllText('stat-top-concentration-sub', '這份報告沒有存當天市值')
    } else if (payload.partialQuotes) {
      setAllText('stat-top-concentration', '--')
      setAllText(
        'stat-top-concentration-sub',
        missingPriceCount > 0
          ? '有 ' + missingPriceCount + ' 檔沒有報價，不算占比'
          : '部分持股沒有報價，不算占比'
      )
    } else if (top && hasValidMarketValue && top.weightPct != null && isFinite(top.weightPct)) {
      var topOmissionSuffix = formatOmissionSuffix(payload, '未含 ')
      setAllText('stat-top-concentration', fmtPct(top.weightPct, 0))
      setAllText('stat-top-concentration-sub', top.name + ' 一檔' + topOmissionSuffix)
    } else if (missingPriceCount > 0) {
      setAllText('stat-top-concentration', '--')
      setAllText('stat-top-concentration-sub', '有 ' + missingPriceCount + ' 檔沒有報價，不算占比')
    } else {
      setAllText('stat-top-concentration', '--')
      setAllText('stat-top-concentration-sub', '尚無持倉')
    }
    setAllText('stat-holdings-count', '' + payload.holdingsCount)
    setAllText('stat-portfolio-return', fmtSignedPct(payload.portfolioReturnPct, 2))
    applyToneClasses('stat-portfolio-return', payload.portfolioReturnPct)
    setAllText('stat-change-counts', buildCoverageStatusText(payload))
  }

  function resolveDisplayStageLabel(payload) {
    var stageLabel = payload.analysisStageLabel || ''
    if (payload.isQuickPdf && stageLabel) return stageLabel + ' · 快版'
    if (payload.analysisStage === 't0-preliminary') return '收盤版（籌碼還沒確認）'
    if (payload.analysisStage === 't1-confirmed') return '確認版'
    return stageLabel
  }

  function resolveTitleStageWord(payload) {
    if (payload.analysisStage === 't0-preliminary') return '收盤版'
    if (payload.analysisStage === 't1-confirmed') return '確認版'
    return payload.analysisStageLabel || ''
  }

  function bindPortfolioMeta(payload) {
    setAllText('portfolio-name', payload.portfolioName || '我的組合')
    setAllText('analysis-stage-label', resolveDisplayStageLabel(payload))
    var backBtn = document.getElementById('btn-back')
    if (backBtn) backBtn.setAttribute('href', resolveSafeReturnUrl(payload))
    var parsed = parseReportDate(payload.reportDate)
    if (parsed) {
      var pad = function (v) {
        return v < 10 ? '0' + v : '' + v
      }
      var iso = parsed.year + '-' + pad(parsed.month) + '-' + pad(parsed.day)
      var stageWord = resolveTitleStageWord(payload)
      document.title = stageWord ? '收盤分析 ' + iso + ' ' + stageWord : '收盤分析 ' + iso
    }
  }

  function themeHoldingMagnitude(row) {
    var cumulative = toRollCallNumber(row?.cumulativePnl)
    if (cumulative != null) return Math.abs(cumulative)
    var today = toRollCallNumber(row?.todayPnl)
    return today == null ? 0 : Math.abs(today)
  }

  function hasTodayData(row) {
    return toRollCallNumber(row?.todayPnl) != null
  }

  function sortThemeHoldings(holdings) {
    return (Array.isArray(holdings) ? holdings : []).slice().sort(function (a, b) {
      // Holdings without today's PnL data render as "—" in the theme card's
      // headline contribution slot. When such a holding has the largest
      // cumulative magnitude (e.g. a high-cumulative warrant whose FinMind
      // close-price hasn't arrived yet), the slice(0, 3) selection
      // downstream surfaces "—" as the prominent number on the theme page,
      // hiding holdings that DO have today's data. Push missing-today rows
      // to the bottom of the sort so the top-3 are populated with real
      // contributors first.
      var aHas = hasTodayData(a)
      var bHas = hasTodayData(b)
      if (aHas !== bHas) return aHas ? -1 : 1
      var diff = themeHoldingMagnitude(b) - themeHoldingMagnitude(a)
      if (diff !== 0) return diff
      return String(a?.code || '').localeCompare(String(b?.code || ''), 'zh-Hant')
    })
  }

  function firstSentence(text) {
    var safe = String(text || '').trim()
    if (!safe) return ''
    var line = safe.split(/\n+/)[0].trim()
    var match = line.match(/^[^。！？.!?]+[。！？.!?]?/)
    return (match && match[0] ? match[0] : line).trim()
  }

  function themePullQuote(section) {
    var explicit =
      section && typeof section.pullQuote === 'string' ? String(section.pullQuote).trim() : ''
    var quote = explicit || firstSentence(section?.narrative)
    return quote ? '「' + quote.replace(/^「|」$/g, '') + '」' : '「無可引用的主題摘要」'
  }

  function themeSectionKicker(section) {
    if (!section) return 'No theme strong enough to lead this slot today.'
    return (
      section.holdings.length + ' holdings · today ' + fmtRollCallMoney(section.groupContribution)
    )
  }

  function appendThemeHoldingCard(container, row, hideCumulative) {
    var card = document.createElement('div')
    card.className = 'stock-card theme-holding-card'
    var contri = document.createElement('div')
    contri.className = toneClass('contri', row?.todayPnl)
    contri.textContent = fmtRollCallMoney(row?.todayPnl)
    var name = document.createElement('div')
    name.className = 'name'
    var codeSpan = document.createElement('span')
    codeSpan.className = 'code'
    codeSpan.textContent = String(row?.code || '')
    name.appendChild(codeSpan)
    name.appendChild(document.createTextNode(String(row?.name || row?.code || '未命名持倉')))
    var meta = document.createElement('div')
    meta.className = 'meta'
    var cumVal = toRollCallNumber(row?.cumulativePnl)
    meta.textContent =
      hideCumulative || cumVal == null
        ? '今日 ' + fmtRollCallPct(row?.changePct)
        : '累積 ' + fmtRollCallMoney(cumVal) + ' · 今日 ' + fmtRollCallPct(row?.changePct)
    card.appendChild(contri)
    card.appendChild(name)
    card.appendChild(meta)
    container.appendChild(card)
  }

  function appendThemeEmptyCard(container) {
    var card = document.createElement('div')
    card.className = 'stock-card stock-card-empty theme-holding-card'
    card.textContent = '今天沒有更多顯著主題。'
    container.appendChild(card)
  }

  function renderThemeSection(section, pageNumber, isFixed) {
    var rank = pageNumber - 1
    var wrapper = document.createElement('div')
    wrapper.className = 'theme-section-card' + (section ? '' : ' is-empty')

    var sectionNum = document.createElement('div')
    sectionNum.className = 'section-num'
    sectionNum.setAttribute('data-print-bind', 'theme-' + rank + '-num')
    sectionNum.textContent = '§ 2.' + pageNumber

    var title = document.createElement('h2')
    title.className = 'section-title'
    title.setAttribute('data-print-bind', 'theme-' + rank + '-title')
    title.textContent = section ? String(section.title || '今日主題') : '今日無顯著主題'

    var kicker = document.createElement('div')
    kicker.className = 'section-zh-en'
    kicker.setAttribute('data-print-bind', 'theme-' + rank + '-zh-en')
    kicker.textContent = themeSectionKicker(section)

    var cards = document.createElement('div')
    cards.className = 'card-row three theme-holdings'
    cards.setAttribute('data-print-list', 'theme-' + rank + '-cards')
    var holdings = section ? sortThemeHoldings(section.holdings).slice(0, 3) : []
    if (holdings.length === 0) {
      appendThemeEmptyCard(cards)
    } else {
      holdings.forEach(function (row) {
        appendThemeHoldingCard(cards, row, isFixed)
      })
    }

    var narrative = document.createElement('p')
    narrative.className = 'theme-narrative'
    narrative.setAttribute('data-theme-narrative', String(rank))
    narrative.textContent = section
      ? String(section.narrative || '今天沒有足夠的主題敘事可呈現。')
      : '今天沒有足夠的產業資料可產生章節導語。'

    var pull = document.createElement('div')
    pull.className = 'theme-pullquote'
    pull.setAttribute('data-theme-pullquote', String(rank))
    pull.textContent = section ? themePullQuote(section) : '「無可引用的主題摘要」'

    var totals = document.createElement('div')
    totals.className = 'theme-totals-strip'
    var groupOmission = ''
    if (section && toRollCallNumber(section.groupContribution) != null) {
      var hasExplicitReasons =
        Array.isArray(section.holdings) &&
        section.holdings.some(function (h) {
          return h && h.missingReason !== undefined
        })
      var sectionCounts = hasExplicitReasons ? countMissingReasons(section.holdings) : section
      groupOmission = formatOmissionSuffix(sectionCounts, '少算 ')
      if (
        !groupOmission &&
        typeof section.missingTodayPnlCount === 'number' &&
        section.missingTodayPnlCount > 0
      ) {
        groupOmission = '（少算 ' + section.missingTodayPnlCount + ' 檔）'
      }
    }
    var totalsData = [
      {
        label: '持股',
        value: section ? section.holdings.length + ' 檔' : '0 檔',
      },
      { label: '群淨貢獻', value: fmtRollCallMoney(section?.groupContribution) + groupOmission },
      { label: '群平均報酬', value: fmtSignedPct(section?.groupReturnPct, 2) },
    ]
    totalsData.forEach(function (item) {
      var cell = document.createElement('div')
      cell.className = 'theme-total-cell'
      var label = document.createElement('span')
      label.className = 'lbl'
      label.textContent = item.label
      var value = document.createElement('strong')
      value.className = 'val'
      value.textContent = item.value
      cell.appendChild(label)
      cell.appendChild(value)
      totals.appendChild(cell)
    })

    wrapper.appendChild(sectionNum)
    wrapper.appendChild(title)
    wrapper.appendChild(kicker)
    wrapper.appendChild(cards)
    wrapper.appendChild(narrative)
    wrapper.appendChild(pull)
    wrapper.appendChild(totals)
    return wrapper
  }

  function bindThemes(payload) {
    var isFixed = Boolean(payload && payload.reportFormat === 'fixed')
    var containers = document.querySelectorAll('[data-print-list="theme-section"]')
    var sections = Array.isArray(payload.themeSections) ? payload.themeSections : []
    for (var rank = 0; rank < 3; rank += 1) {
      var section = sections[rank] || null
      var sectionLabel = '§ 2.' + (rank + 1)
      setAllText(
        'theme-' + rank + '-page-header',
        sectionLabel + ' · ' + (section?.title || '留白')
      )
      var container = containers[rank]
      if (!container) continue
      container.innerHTML = ''
      container.appendChild(renderThemeSection(section, rank + 1, isFixed))
    }
  }

  /**
   * Codex §3.6.C R0 #5 — replace P8 mockup「若台積電明日回吐 1.5%」
   * (invented stress assumption) with a fact-only lead and 4 checks
   * pulled from top |todayPnl| changes. Each check carries a
   * deterministic tag — exact taxonomy:
   *   - `波動超過 3%` when `|changePct| > 3` (alert tier, takes priority)
   *   - rank 0: `貢獻最大` if `todayPnl >= 0`, else `拖累最大`
   *   - rank 1-3: `今日順風` if `todayPnl >= 0`, else `今日逆風`
   * Codex §3.6.C R0 #5 listed three baseline tags; the
   * `今日順風 / 今日逆風` extension was added (Codex C R1 #6) so
   * non-rank-0 checks still carry a fact-bearing label rather than no
   * tag at all. Any future tag must be added to this enum and to
   * `tests/lib/dailyPrintRender.test.js` to keep the taxonomy locked.
   */
  function pickP8Tag(c, rank) {
    if (typeof c.changePct === 'number' && Math.abs(c.changePct) > 3) return '波動超過 3%'
    if (rank === 0) return Number(c.todayPnl) >= 0 ? '貢獻最大' : '拖累最大'
    if (Number(c.todayPnl) >= 0) return '今日順風'
    return '今日逆風'
  }

  function stripMarkdownForPrint(raw) {
    return String(raw || '')
      .split('\n')
      .map(function (line) {
        var trimmed = line.trim()
        if (!trimmed || /^```/.test(trimmed)) return ''
        return trimmed
          .replace(/^#{1,6}\s+/, '')
          .replace(/^>\s?/, '')
          .replace(/^[-*]\s+/, '')
          .replace(/\[([^\]]+)\]\([^)]+\)/g, '$1')
          .replace(/(\*\*|__)(.+?)\1/g, '$2')
          .replace(/`([^`]+)`/g, '$1')
      })
      .filter(Boolean)
      .join(' ')
      .replace(/\s+/g, ' ')
      .trim()
  }

  /**
   * v3 PR-G — §5 split into editor reflection / biggest movers /
   * accountability log per user decision on UI-UX-SPEC realignment.
   * Three independent slots:
   *
   *   - p8-editor-reflection  ← AI's narrative reflection (uses
   *     `payload.aiInsight` when present; falls back to a derived
   *     1-line summary).
   *   - p8-checks-list        ← 4 deterministic facts from today's biggest movers.
   *   - p8-accountability-summary ← real 7d / 30d accuracy from
   *     `analysisHistory`, with an honest accumulating state when no
   *     scored history exists yet.
   */
  function bindP8(payload) {
    var isFixed = payload && payload.reportFormat === 'fixed'
    var topContrib = (payload.topContributors && payload.topContributors[0]) || null
    var aiInsight =
      typeof payload.aiInsight === 'string' && payload.aiInsight.trim().length > 0
        ? payload.aiInsight.trim()
        : ''

    // A · 編輯反思
    var editorEl = document.querySelector('[data-print-bind="p8-editor-reflection"]')
    if (editorEl) {
      editorEl.innerHTML = ''
      if (isFixed) {
        var fixedSummary =
          typeof payload.fixedSummary === 'string' && payload.fixedSummary.trim().length > 0
            ? payload.fixedSummary.trim()
            : '固定格式收盤分析（無 AI，無預測）。'
        editorEl.textContent = fixedSummary
      } else if (aiInsight) {
        // Strip heading/emphasis markers so raw markdown symbols never print.
        var cleaned = stripMarkdownForPrint(aiInsight)
        var summary = cleaned.length > 280 ? cleaned.slice(0, 280).trim() + '…' : cleaned
        editorEl.textContent = summary
      } else if (topContrib) {
        editorEl.textContent =
          '今天的盤後反思 — ' +
          topContrib.name +
          ' 是主要影響者，今日貢獻 ' +
          fmtSignedMoney(topContrib.todayPnl) +
          '。完整版會在「資料確認版」階段由 AI 補上。'
      } else {
        editorEl.textContent = '今天沒有顯著的個股異動可反思；先把資料對齊，等明早 08:30 再看。'
      }
    }

    // C · 課責記錄 — Sprint 3 commit 6 plumbs real analysisHistory
    // accountability through. `payload.accountability` is normalized by
    // src/lib/dailyPrintPayload.js::buildAccountabilityDigest:
    //   { pastDays: [{ date, predicted, actual, correct }],
    //     hitRate7d, hitRate30d, streakCorrect }
    // When the digest is empty (no history yet) we render an honest
    //「資料累積中」 copy rather than fabricating a number.
    //
    // Codex PR-G R1 #1 — written BEFORE the tomorrow-list early
    // returns so the accountability surface is independent of whether
    // `payload.changes` is empty.
    var accountabilityEl = document.querySelector('[data-print-bind="p8-accountability-summary"]')
    if (accountabilityEl) {
      if (isFixed) {
        accountabilityEl.textContent = '這份收盤分析為固定格式，沒有預測與命中率。'
      } else {
        var acc =
          payload.accountability && typeof payload.accountability === 'object'
            ? payload.accountability
            : null
        var pastDays = acc && Array.isArray(acc.pastDays) ? acc.pastDays : []
        var hr7 = acc && typeof acc.hitRate7d === 'number' ? acc.hitRate7d : null
        var hr30 = acc && typeof acc.hitRate30d === 'number' ? acc.hitRate30d : null
        var streak =
          acc && Number.isFinite(acc.streakCorrect) && acc.streakCorrect > 0 ? acc.streakCorrect : 0
        var past7 = pastDays.slice(0, 7)
        var scoredDays7 = past7.filter(function (d) {
          return d && (d.correct === true || d.correct === false)
        }).length
        if (acc && acc.insufficientData) {
          accountabilityEl.textContent = '資料不足：報告日期無法判讀，不計算歷史命中率。'
        } else if (scoredDays7 === 0 && hr7 == null && hr30 == null) {
          accountabilityEl.textContent = '資料累積中：尚未有足夠的歷史命中紀錄可計算。'
        } else {
          var parts = []
          if (hr7 != null) parts.push('7 日命中率 ' + hr7 + '%')
          if (hr30 != null) parts.push('30 日 ' + hr30 + '%')
          if (streak > 0) parts.push('連續命中 ' + streak + ' 日')
          var hitDayCount7 = past7.filter(function (d) {
            return d && d.correct === true
          }).length
          if (scoredDays7 > 0) {
            parts.push('近 7 日 ' + hitDayCount7 + '/' + scoredDays7 + ' 日達標')
          }
          accountabilityEl.textContent = parts.join(' · ')
        }
      }
    }

    // B · 今天影響最大的幾檔 (preserves existing p8-checks-list contract)
    var listEl = document.querySelector('[data-print-list="p8-checks-list"]')
    if (!listEl) return
    listEl.innerHTML = ''
    var sorted = (Array.isArray(payload.changes) ? payload.changes : [])
      .slice()
      // SWEEP-45: a holding with no today move (todayPnl null/unknown — e.g. no 昨收 baseline) is NOT
      // a biggest-mover contributor. Exclude it so pickP8Tag never tags an unknown as 貢獻最大/今日順風.
      .filter(function (c) {
        return c && c.todayPnl != null && Number.isFinite(Number(c.todayPnl))
      })
      .sort(function (a, b) {
        return Math.abs(Number(b?.todayPnl) || 0) - Math.abs(Number(a?.todayPnl) || 0)
      })
      .slice(0, 4)
    if (sorted.length === 0) {
      var none = document.createElement('div')
      none.className = 'p8-check'
      none.textContent = '今日無持倉異動可追蹤。'
      listEl.appendChild(none)
      return
    }
    var ROMAN_INDEX = ['i.', 'ii.', 'iii.', 'iv.']
    sorted.forEach(function (c, idx) {
      var row = document.createElement('div')
      row.className = 'p8-check'
      var n = document.createElement('span')
      n.className = 'n'
      n.textContent = ROMAN_INDEX[idx] || idx + 1 + '.'
      var t = document.createElement('span')
      t.className = 't'
      var tag = pickP8Tag(c, idx)
      t.textContent =
        c.name +
        ' · ' +
        tag +
        ' · 今日 ' +
        fmtSignedPct(c.changePct, 2) +
        ' / ' +
        fmtSignedMoney(c.todayPnl)
      var ticker = document.createElement('span')
      ticker.className = 'ticker'
      ticker.textContent = c.code
      row.appendChild(n)
      row.appendChild(t)
      row.appendChild(ticker)
      listEl.appendChild(row)
    })
  }

  function normalizeRollCallRows(payload) {
    var primary = Array.isArray(payload.rollCallRows) && payload.rollCallRows.length > 0
    var source = primary
      ? payload.rollCallRows
      : Array.isArray(payload.changes)
        ? payload.changes
        : []
    return source
      .map(function (row) {
        var code = String(row?.code || '').trim()
        if (!code) return null
        var industry =
          String(row?.industry || row?.industryName || row?.sector || '其他').trim() || '其他'
        return {
          code: code,
          name: String(row?.name || code).trim() || code,
          industry: industry,
          industryGroup: normalizeRollCallGroupKey(row?.industryGroup, industry),
          changePct: toRollCallNumber(row?.changePct),
          todayPnl: toRollCallNumber(row?.todayPnl),
          cumulativePnl: toRollCallNumber(row?.cumulativePnl),
          daysHeld: toRollCallNumber(row?.daysHeld),
          missingReason: row?.missingReason,
          invalidQty: Boolean(row?.invalidQty),
        }
      })
      .filter(function (row) {
        return row !== null
      })
  }

  function groupRollCallRows(rows, precomputedTotals) {
    var byGroup = new Map()
    ROLL_CALL_GROUPS.forEach(function (group) {
      byGroup.set(group.key, [])
    })
    rows.forEach(function (row) {
      var key = normalizeRollCallGroupKey(row.industryGroup, row.industry)
      if (!byGroup.has(key)) key = 'other'
      byGroup.get(key).push(row)
    })
    var hasTotalsMap =
      precomputedTotals &&
      typeof precomputedTotals === 'object' &&
      !Array.isArray(precomputedTotals)
    return ROLL_CALL_GROUPS.map(function (group) {
      var groupRows = byGroup.get(group.key) || []
      var hasPrecomputed =
        hasTotalsMap && Object.prototype.hasOwnProperty.call(precomputedTotals, group.key)
      var todayTotal = null
      if (hasPrecomputed) {
        todayTotal = toRollCallNumber(precomputedTotals[group.key])
      } else {
        var pricedCount = 0
        var todayTotalSum = 0
        groupRows.forEach(function (row) {
          var pnl = toRollCallNumber(row.todayPnl)
          if (pnl == null) return
          pricedCount += 1
          todayTotalSum += pnl
        })
        todayTotal = pricedCount > 0 ? todayTotalSum : null
      }
      var counts = countMissingReasons(groupRows)
      var totalMissing =
        counts.missingPriceCount +
        counts.missingQtyCount +
        counts.missingPrevCloseCount +
        counts.missingOtherCount
      return {
        key: group.key,
        label: group.label,
        rows: groupRows,
        todayTotal: todayTotal,
        missingTodayPnlCount: totalMissing,
        missingPriceCount: counts.missingPriceCount,
        missingQtyCount: counts.missingQtyCount,
        missingPrevCloseCount: counts.missingPrevCloseCount,
        missingOtherCount: counts.missingOtherCount,
      }
    }).filter(function (entry) {
      return entry.rows.length > 0
    })
  }

  function rollCallMagnitude(row) {
    var cumulative = toRollCallNumber(row?.cumulativePnl)
    if (cumulative != null) return Math.abs(cumulative)
    var today = toRollCallNumber(row?.todayPnl)
    return today == null ? 0 : Math.abs(today)
  }

  function sortRollCallRows(rows) {
    return rows.slice().sort(function (a, b) {
      var diff = rollCallMagnitude(b) - rollCallMagnitude(a)
      if (diff !== 0) return diff
      return String(a.code).localeCompare(String(b.code), 'zh-Hant')
    })
  }

  function displayRollCallRows(rows, shouldCapRows) {
    if (!shouldCapRows) {
      return rows.map(function (row) {
        return { kind: 'row', row: row }
      })
    }
    var sorted = sortRollCallRows(rows)
    if (sorted.length <= ROLL_CALL_GROUP_ROW_CAP) {
      return sorted.map(function (row) {
        return { kind: 'row', row: row }
      })
    }
    var visibleCount = ROLL_CALL_GROUP_ROW_CAP - 1
    var visible = sorted.slice(0, visibleCount).map(function (row) {
      return { kind: 'row', row: row }
    })
    visible.push({ kind: 'collapse', hiddenCount: sorted.length - visibleCount })
    return visible
  }

  function appendRollCallDataRow(group, data, omitCum, omitDays) {
    var row = document.createElement('div')
    row.className = 'industry-row'
    var code = document.createElement('span')
    code.className = 'code'
    code.textContent = data.code
    var name = document.createElement('span')
    name.className = 'name'
    name.textContent = data.name
    name.title = data.name
    var pct = document.createElement('span')
    pct.className = toneClass('pct', data.changePct)
    pct.textContent = fmtRollCallPct(data.changePct)
    var contri = document.createElement('span')
    contri.className = toneClass('contri', data.todayPnl)
    contri.textContent = fmtRollCallMoney(data.todayPnl)
    row.appendChild(code)
    row.appendChild(name)
    row.appendChild(pct)
    row.appendChild(contri)
    if (!omitCum) {
      var cumulative = document.createElement('span')
      cumulative.className = toneClass('cum', data.cumulativePnl)
      cumulative.textContent = fmtRollCallMoney(data.cumulativePnl)
      row.appendChild(cumulative)
    }
    if (!omitDays) {
      var days = document.createElement('span')
      days.className = 'days'
      days.textContent =
        data.daysHeld == null ? ROLL_CALL_PLACEHOLDER : Math.max(0, Math.round(data.daysHeld)) + 'd'
      row.appendChild(days)
    }
    group.appendChild(row)
  }

  function appendRollCallCollapseRow(group, hiddenCount, omitCum, omitDays) {
    var row = document.createElement('div')
    row.className = 'industry-row is-collapsed'
    var cells = [
      { className: 'code', text: '+ ' + hiddenCount + ' 檔' },
      { className: 'name', text: '同組其餘持股' },
      { className: 'pct', text: ROLL_CALL_PLACEHOLDER },
      { className: 'contri', text: ROLL_CALL_PLACEHOLDER },
    ]
    if (!omitCum) cells.push({ className: 'cum', text: ROLL_CALL_PLACEHOLDER })
    if (!omitDays) cells.push({ className: 'days', text: ROLL_CALL_PLACEHOLDER })
    cells.forEach(function (cell) {
      var span = document.createElement('span')
      span.className = cell.className
      span.textContent = cell.text
      row.appendChild(span)
    })
    group.appendChild(row)
  }

  function renderRollCallTable(payload) {
    var container = document.querySelector('[data-print-list="roll-call-rows"]')
    if (!container) return
    var omitCum = Boolean(payload && payload.reportFormat === 'fixed')
    var omitDays = omitCum
    container.classList.toggle('is-no-cum', omitCum)
    container.classList.toggle('is-no-days', omitDays)
    var rows = normalizeRollCallRows(payload)
    container.innerHTML = '' // safe: we are about to write trusted, normalized text
    if (rows.length === 0) {
      var empty = document.createElement('div')
      empty.className = 'industry-row is-empty'
      empty.textContent = '今日無持倉異動可列入成績單'
      container.appendChild(empty)
      setAllText('roll-call-title', '0 檔的今日成績')
      return
    }
    var grouped = groupRollCallRows(rows, payload && payload.rollCallGroupTotals)
    var shouldCapRows = rows.length > 20
    grouped.forEach(function (entry) {
      var group = document.createElement('div')
      group.className = 'industry-group'
      var header = document.createElement('h3')
      header.className = 'industry-header'
      // margin is set via .industry-header CSS (margin-bottom: 2mm).
      var headerName = document.createElement('span')
      headerName.className = 'name'
      headerName.textContent = entry.label
      header.appendChild(headerName)
      var sum = document.createElement('span')
      sum.className = 'sum'
      sum.appendChild(document.createTextNode(entry.rows.length + ' 檔 · 今日合計 '))
      var strong = document.createElement('strong')
      strong.className = toneClass('', entry.todayTotal).trim()
      strong.textContent = fmtRollCallMoney(entry.todayTotal)
      sum.appendChild(strong)
      if (entry.todayTotal != null && entry.missingTodayPnlCount > 0) {
        var rollCallOmission =
          formatOmissionSuffix(entry, '少算 ') || '（少算 ' + entry.missingTodayPnlCount + ' 檔）'
        sum.appendChild(document.createTextNode(rollCallOmission))
      }
      header.appendChild(sum)
      group.appendChild(header)

      displayRollCallRows(entry.rows, shouldCapRows).forEach(function (item) {
        if (item.kind === 'collapse')
          appendRollCallCollapseRow(group, item.hiddenCount, omitCum, omitDays)
        else appendRollCallDataRow(group, item.row, omitCum, omitDays)
      })
      container.appendChild(group)
    })
    setAllText('roll-call-title', rows.length + ' 檔的今日成績')
  }

  /**
   * Public renderer entry point. Idempotent — calling twice with the
   * same payload re-applies the same DOM writes.
   *
   * @param {Object} payload
   */
  function bindP2FixedBrief(payload) {
    var host = document.querySelector('[data-print-bind="p2-fixed-brief"]')
    if (!host) return
    host.innerHTML = ''
    if (!payload || payload.reportFormat !== 'fixed' || payload.viewMode === 'insider-compressed') {
      return
    }
    var summaryText =
      typeof payload.fixedSummary === 'string' && payload.fixedSummary.trim().length > 0
        ? payload.fixedSummary.trim()
        : ''
    if (summaryText) {
      var p = document.createElement('p')
      p.className = 'lede'
      p.textContent = summaryText
      host.appendChild(p)
    }
    var missing = Array.isArray(payload.fixedMissingItems)
      ? payload.fixedMissingItems.filter(function (item) {
          return typeof item === 'string' && item.trim().length > 0
        })
      : []
    if (missing.length > 0) {
      var heading = document.createElement('h3')
      heading.className = 'p2-fixed-missing-title'
      heading.textContent = '這份缺什麼'
      host.appendChild(heading)
      var ul = document.createElement('ul')
      ul.className = 'p2-fixed-missing-list'
      missing.forEach(function (item) {
        var li = document.createElement('li')
        li.textContent = item.trim()
        ul.appendChild(li)
      })
      host.appendChild(ul)
    }
  }

  function isSafePrintHttpUrl(value) {
    if (typeof value !== 'string') return false
    var trimmed = value.trim()
    if (!trimmed) return false
    return /^https?:\/\//i.test(trimmed)
  }

  function appendFixedCellContent(td, cell) {
    if (cell && typeof cell === 'object' && 'emphasis' in cell) {
      var strong = document.createElement('strong')
      strong.textContent = cell.emphasis == null ? '' : String(cell.emphasis)
      td.appendChild(strong)
      if (cell.text != null && String(cell.text).trim() !== '') {
        td.appendChild(document.createTextNode(' ' + String(cell.text)))
      }
      return
    }
    td.textContent = cell == null ? '' : String(cell)
  }

  function bindP6FixedBody(payload) {
    var host = document.querySelector('[data-print-bind="p6-fixed-body"]')
    if (!host) return
    host.innerHTML = ''
    var page = host.closest ? host.closest('.page') : null
    var statGrid = page ? page.querySelector('.stat-grid-2') : null
    if (page) page.classList.remove('has-fixed-body')
    if (statGrid) statGrid.classList.remove('is-fixed-compact')
    if (!payload || payload.reportFormat !== 'fixed' || payload.viewMode === 'insider-compressed') {
      return
    }
    var blocks = Array.isArray(payload.fixedBodyBlocks) ? payload.fixedBodyBlocks : []
    var renderedAny = false
    if (blocks.length > 0) {
      blocks.forEach(function (block) {
        if (!block || typeof block !== 'object') return
        if (block.type === 'callout') {
          var callout = document.createElement('div')
          callout.className = 'p6-fixed-callout'
          if (block.title) {
            var cTitle = document.createElement('div')
            cTitle.className = 'p6-fixed-callout-title'
            cTitle.textContent = String(block.title)
            callout.appendChild(cTitle)
          }
          if (block.text) {
            var cText = document.createElement('p')
            cText.className = 'p6-fixed-text'
            cText.textContent = String(block.text)
            callout.appendChild(cText)
          }
          host.appendChild(callout)
          renderedAny = true
          return
        }
        var section = document.createElement('section')
        section.className = 'p6-fixed-section'
        if (block.title) {
          var h3 = document.createElement('h3')
          h3.className = 'p6-fixed-heading'
          h3.textContent = String(block.title)
          section.appendChild(h3)
        }
        if (block.type === 'notice') {
          var np = document.createElement('p')
          np.className = 'p6-fixed-text'
          np.textContent = String(block.text || '')
          section.appendChild(np)
        } else if (block.type === 'table') {
          var cols = Array.isArray(block.columns) ? block.columns : []
          var rows = Array.isArray(block.rows) ? block.rows : []
          if (rows.length === 0) {
            var ep = document.createElement('p')
            ep.className = 'p6-fixed-text'
            ep.textContent = String(block.emptyText || '沒有。')
            section.appendChild(ep)
          } else {
            var table = document.createElement('table')
            table.className = 'p6-fixed-table'
            var thead = document.createElement('thead')
            var htr = document.createElement('tr')
            cols.forEach(function (col) {
              var th = document.createElement('th')
              var isRight = col && typeof col === 'object' && col.align === 'right'
              if (isRight) th.className = 'is-right'
              th.textContent =
                typeof col === 'string' ? col : col && col.label != null ? String(col.label) : ''
              htr.appendChild(th)
            })
            thead.appendChild(htr)
            table.appendChild(thead)
            var tbody = document.createElement('tbody')
            rows.forEach(function (row) {
              if (!Array.isArray(row)) return
              var tr = document.createElement('tr')
              row.forEach(function (cell, cellIdx) {
                var td = document.createElement('td')
                var col = cols[cellIdx]
                if (col && typeof col === 'object' && col.align === 'right') {
                  td.className = 'is-right'
                }
                appendFixedCellContent(td, cell)
                tr.appendChild(td)
              })
              tbody.appendChild(tr)
            })
            table.appendChild(tbody)
            section.appendChild(table)
          }
        } else if (block.type === 'links') {
          var items = Array.isArray(block.items) ? block.items : []
          if (items.length === 0) {
            var lp = document.createElement('p')
            lp.className = 'p6-fixed-text'
            lp.textContent = String(block.emptyText || '沒有。')
            section.appendChild(lp)
          } else {
            var ul = document.createElement('ul')
            ul.className = 'p6-fixed-list'
            items.forEach(function (item) {
              if (!item || typeof item !== 'object') return
              var li = document.createElement('li')
              if (item.stockName) {
                li.appendChild(document.createTextNode(String(item.stockName) + '：'))
              }
              var titleText = String(item.title || '')
              if (isSafePrintHttpUrl(item.url)) {
                var a = document.createElement('a')
                a.className = 'p6-fixed-link'
                a.href = String(item.url).trim()
                a.textContent = titleText
                li.appendChild(a)
              } else {
                li.appendChild(document.createTextNode(titleText))
              }
              if (item.source) {
                var src = document.createElement('span')
                src.className = 'p6-fixed-meta'
                src.textContent = '（' + String(item.source) + '）'
                li.appendChild(src)
              }
              if (item.dateMd) {
                var dm = document.createElement('span')
                dm.className = 'p6-fixed-meta'
                dm.textContent = ' ' + String(item.dateMd)
                li.appendChild(dm)
              }
              ul.appendChild(li)
            })
            section.appendChild(ul)
          }
        } else if (block.type === 'list') {
          var listItems = Array.isArray(block.items) ? block.items : []
          if (listItems.length === 0) {
            var mp = document.createElement('p')
            mp.className = 'p6-fixed-text'
            mp.textContent = String(block.emptyText || '沒有。')
            section.appendChild(mp)
          } else {
            var mul = document.createElement('ul')
            mul.className = 'p6-fixed-list'
            listItems.forEach(function (entry) {
              var li = document.createElement('li')
              li.textContent = String(entry)
              mul.appendChild(li)
            })
            section.appendChild(mul)
          }
        }
        host.appendChild(section)
        renderedAny = true
      })
    } else if (typeof payload.plainText === 'string' && payload.plainText.trim().length > 0) {
      var pre = document.createElement('pre')
      pre.className = 'p6-fixed-plaintext'
      pre.textContent = payload.plainText.trim()
      host.appendChild(pre)
      renderedAny = true
    }
    if (renderedAny) {
      if (page) page.classList.add('has-fixed-body')
      if (statGrid) statGrid.classList.add('is-fixed-compact')
    }
  }

  function hasPayloadKeyInUrl() {
    try {
      if (
        typeof window !== 'undefined' &&
        window.location &&
        typeof URLSearchParams === 'function'
      ) {
        return new URLSearchParams(window.location.search || '').has('payloadKey')
      }
    } catch (e) {
      /* ignore */
    }
    return false
  }

  function renderDailyPrint(payload, options) {
    var loadState = options && options.loadState ? options.loadState : null
    var hasKey = loadState === 'expired' || loadState === 'loaded' || hasPayloadKeyInUrl()
    if (loadState === 'expired') {
      renderBlankState(EXPIRED_COPY, payload)
      return
    }
    if (!isPrintablePayload(payload)) {
      renderBlankState(hasKey ? EXPIRED_COPY : BLANK_COPY, payload)
      return
    }
    if (isExpired(payload)) {
      renderBlankState(EXPIRED_COPY, payload)
      return
    }
    try {
      wholeYuan = payload.wholeYuan || {}
      var compressed = payload.viewMode === 'insider-compressed'
      applyCompressedMode(compressed)
      applyQuickMode(Boolean(payload.isQuickPdf))
      bindCoverDates(payload.reportDate)
      bindPortfolioMeta(payload)
      bindKpis(payload)
      bindHoldingsPriceIndex(payload)
      bindStatBlocks(payload)
      bindP2FixedBrief(payload)
      bindP6FixedBody(payload)
      bindThemes(payload)
      bindP8(payload)
      renderRollCallTable(payload)
      if (compressed) {
        setAllText('kpi-top-contrib-code', '--')
        setAllText('kpi-top-contrib-sub', '合規壓縮模式 · 不揭露個股')
      }
    } catch (err) {
      renderBlankState(hasKey ? EXPIRED_COPY : BLANK_COPY, payload)
    }
  }

  // Expose for the print page bootstrap script + jsdom unit tests.
  if (typeof window !== 'undefined') {
    window.renderDailyPrint = renderDailyPrint
    window.fitKpiValues = fitAllKpiValues
    window.isValidDailyPrintPayload = isPrintablePayload
  }
  if (typeof module !== 'undefined' && module.exports) {
    module.exports = { renderDailyPrint: renderDailyPrint }
  }
})()
