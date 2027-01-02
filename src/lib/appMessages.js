export const APP_CONFIRM_DEFAULTS = {
  title: '請確認',
  confirmLabel: '確認',
  cancelLabel: '取消',
}

export const APP_LOADING_MESSAGE = '載入中...'

export const APP_BOOTSTRAP_LOADING_STATE = {
  phase: 'starting',
  title: '正在啟動投組工作台',
  detail: '正在讀取本機投組與工作鏈，首次載入可能需要幾秒。',
}

export const APP_BOOTSTRAP_PHASE_COPY = {
  starting: {
    title: '正在啟動投組工作台',
    detail: '先準備主畫面與本機資料來源，避免直接掉進空白狀態。',
  },
  'migrate-legacy': {
    title: '正在整理舊版資料',
    detail: '確認舊版 key 是否需要搬移到目前的投組儲存格式。',
  },
  'seed-portfolio': {
    title: '正在確認預設投組',
    detail: '檢查示範組合與必要初始資料是否已就位。',
  },
  'ensure-registry': {
    title: '正在讀取投組索引',
    detail: '建立目前可用的投組清單、作用中的帳戶與檢視模式。',
  },
  'trade-backfill': {
    title: '正在校正交易回補',
    detail: '把必要的交易補丁套回本機資料，避免後續持倉錯位。',
  },
  'trade-backfill-post-ready': {
    title: '背景校正交易回補',
    detail: '主畫面已先就緒，背景會補齊必要的交易修正與同步資料。',
  },
  'load-snapshot': {
    title: '正在載入本機投組',
    detail: '讀取持倉、事件、分析與研究快照，準備主畫面所需資料。',
  },
  'hydrate-shell': {
    title: '正在啟動主畫面',
    detail: '本機資料已就緒，正在把主畫面接回同一套 runtime。',
  },
  ready: {
    title: '主畫面已就緒',
    detail: '接下來才會補做雲端同步與背景更新，不再阻塞首屏。',
  },
}

export const APP_ERROR_BOUNDARY_COPY = {
  header: {
    title: '頂部控制列',
    description: '上方控制列暫時發生錯誤，主內容仍可繼續檢視。',
  },
  dashboard: { title: '看板面板' },
  overview: { title: '全組合面板' },
  holdings: { title: '持倉面板' },
  watchlist: { title: '觀察名單面板' },
  events: { title: '事件面板' },
  daily: { title: '每日分析面板' },
  research: { title: '深度研究面板' },
  trade: { title: '交易上傳面板' },
  log: { title: '交易紀錄面板' },
  news: { title: '新聞分析面板' },
}

export const APP_LABELS = {
  allFilter: '全部',
  manualEntryFirm: '手動輸入',
  publicReportSource: '公開報告',
  eventAutoClosedAfter90Days: '追蹤已滿 90 天',
  eventClosedWithoutStock: '日期已過，沒有對應個股，不計命中',
  eventClosedWithoutPrediction: '日期已過，沒有寫預測，不判對錯',
  eventNeedsStockCode: '日期已過，還沒有股票代號，沒辦法計分。請補上代號',
  /** @param {string} monthDay */
  eventUnscoredNoStartClose: (monthDay) => `未計分：還查不到 ${monthDay} 的收盤價`,
}

export const APP_DIALOG_MESSAGES = {
  priceSyncAlreadySynced(dateLabel = null) {
    return {
      title: dateLabel ? '收盤價已同步' : '價格快取已存在',
      message:
        (dateLabel
          ? `收盤價已同步（截至 ${dateLabel}）。\n\n`
          : '價格快取已存在（收盤價日期尚未確認）。\n\n') +
        '確認後會強制重新抓取最新收盤價；取消則繼續使用既有快取。',
      confirmLabel: '強制重抓',
      cancelLabel: '沿用快取',
      tone: 'warning',
    }
  },
  importBackup(fileName = '', sizeLabel = '') {
    return {
      title: '匯入本機備份',
      message:
        '匯入後，主投組的觀察名單、交易日誌與買進理由會與現有資料及主機資料合併保留（之前刪過的觀察股不會加回來）；其他項目會覆蓋這個瀏覽器目前的本機資料。未包含在備份檔內的項目不會被改動。' +
        [fileName ? `\n\n檔案：${fileName}` : '', sizeLabel ? `\n大小：${sizeLabel}` : '']
          .filter(Boolean)
          .join(''),
      confirmLabel: '下一步',
      cancelLabel: '取消',
      tone: 'warning',
    }
  },
  /**
   * @param {{
   *   fileName?: string,
   *   sizeLabel?: string,
   *   schemaVersion?: string | number,
   *   keyCount?: number,
   *   portfolioCount?: number,
   *   conflicts?: Array<{ portfolioName: string, fieldLabel: string, incomingEmpty: boolean }>,
   *   willSyncOwnerHoldingsToCloud?: boolean,
   * }} [options]
   */
  importBackupReview({
    fileName = '',
    sizeLabel = '',
    schemaVersion = '',
    keyCount = 0,
    portfolioCount = 0,
    conflicts = [],
    willSyncOwnerHoldingsToCloud = false,
  } = {}) {
    const lines = [
      fileName ? `檔案：${fileName}` : '',
      sizeLabel ? `大小：${sizeLabel}` : '',
      schemaVersion !== '' ? `schemaVersion：${schemaVersion}` : '',
      `可匯入 key：${keyCount}`,
      `投組數：${portfolioCount}`,
      '',
      '這次會把通過 allowlist / schema 驗證的內容寫回本機資料。',
      willSyncOwnerHoldingsToCloud ? '主投組的持股接著也會存到主機，蓋掉主機那份。' : '',
    ].filter(Boolean)
    if (!conflicts.length) {
      return {
        title: '再次確認匯入內容',
        message: lines.join('\n'),
        confirmLabel: '確認匯入',
        cancelLabel: '取消',
        tone: 'warning',
      }
    }
    const byPortfolio = new Map()
    for (const { portfolioName, fieldLabel } of conflicts) {
      byPortfolio.set(portfolioName, [...(byPortfolio.get(portfolioName) || []), fieldLabel])
    }
    const emptyFields = conflicts
      .filter((conflict) => conflict.incomingEmpty)
      .map(({ portfolioName, fieldLabel }) => `「${portfolioName}／${fieldLabel}」`)
    return {
      title: '再次確認匯入內容',
      message: [
        ...lines,
        '',
        '下列欄位在這個瀏覽器有加密副本，備份檔只有一般版本：',
        ...[...byPortfolio].map(([name, labels]) => `・${name}：${labels.join('、')}`),
        emptyFields.length ? `其中 ${emptyFields.join('、')} 在備份檔裡是空的。` : null,
        '這個瀏覽器無法確認加密副本的內容是否和備份相同。確認後會改用備份內容，並移除這些加密副本；取消則這次完全不匯入。',
      ]
        .filter((line) => line !== null)
        .join('\n'),
      confirmLabel: '覆蓋這些欄位並匯入',
      cancelLabel: '取消，保留本機',
      tone: 'warning',
    }
  },
}

export const APP_TOAST_MESSAGES = {
  priceSyncBeforeClose: '⚠️ 收盤價僅在台北時間 13:35 後同步',
  priceSyncBeforeCloseNoPrices: '⚠️ 收盤後才更新，現在還沒有價格可以顯示',
  priceSyncCloseUnavailableNoPrices(targetDateLabel) {
    return `⚠️ ${targetDateLabel} 收盤還沒拿到，現在還沒有價格可以顯示`
  },
  priceSyncBeforeCloseWithDate(dateLabel) {
    return `⚠️ 收盤後才更新，現在顯示 ${dateLabel} 收盤`
  },
  priceSyncBeforeCloseWithIntradayDate(dateLabel) {
    return `⚠️ 收盤後才更新，現在顯示 ${dateLabel} 盤中價`
  },
  priceSyncMarketClosed: '⚠️ 非交易日，本次未重新抓取',
  priceSyncMarketClosedWithDate(dateLabel) {
    return `⚠️ 非交易日，收盤後才更新，現在顯示 ${dateLabel} 收盤`
  },
  priceSyncPreviousCloseUnavailable(targetDateLabel, cachedDateLabel = null) {
    return cachedDateLabel
      ? `⚠️ ${targetDateLabel} 收盤還沒拿到，現在顯示 ${cachedDateLabel} 收盤`
      : `⚠️ ${targetDateLabel} 收盤還沒拿到`
  },
  priceSyncCaughtUpAll(dateLabel, totalCount) {
    return `✅ 已更新到 ${dateLabel} 收盤（${totalCount} 檔）`
  },
  priceSyncCaughtUpPartial(dateLabel, successCount, totalCount) {
    return `⚠️ 已更新到 ${dateLabel} 收盤（${successCount}/${totalCount} 檔）`
  },
  priceSyncMissingCloseStillUnavailable(
    dateLabel,
    missingCount,
    totalCount,
    watchlistBreakdown = null
  ) {
    if (watchlistBreakdown && watchlistBreakdown.watchlistTotal > 0) {
      return `⚠️ 持股 ${totalCount - missingCount}/${totalCount}、觀察股 ${watchlistBreakdown.watchlistSynced}/${watchlistBreakdown.watchlistTotal}（還有 ${missingCount} 檔持股沒拿到 ${dateLabel} 收盤）`
    }
    return `⚠️ 還有 ${missingCount} 檔沒拿到 ${dateLabel} 收盤（${totalCount - missingCount}/${totalCount} 檔）`
  },
  priceSyncAlreadyAttempted: '⚠️ 今日已嘗試同步收盤價，本次未重新抓取',
  priceSyncAlreadyDone: 'ℹ️ 今天已執行過同步，本次未重新抓取',
  priceSyncNotRefetched: 'ℹ️ 本次未重新抓取',
  priceSyncUseUnconfirmedCache: '✅ 使用既有價格快取（收盤價日期尚未確認）',
  priceSyncUnconfirmed(totalCount) {
    return `⚠️ 已取得 ${totalCount} 檔價格，但還不是同一天的完整收盤價`
  },
  priceSyncUseCache: '✅ 使用既有收盤價快取',
  priceSyncNoTrackedCodes: '⚠️ 目前沒有可同步的股票代碼',
  priceSyncFailedKeepCache: '⚠️ 收盤價同步失敗',
  priceSyncFailedRetry: '❌ 收盤價同步失敗，請稍後再試',
  priceSyncSyncedPartial(successCount, totalCount, breakdown = null) {
    if (breakdown && breakdown.watchlistTotal > 0) {
      return `⚠️ 收盤價部分同步（持股 ${breakdown.holdingsSynced}/${breakdown.holdingsTotal}、觀察股 ${breakdown.watchlistSynced}/${breakdown.watchlistTotal}）`
    }
    return `⚠️ 收盤價部分同步（${successCount}/${totalCount} 檔）`
  },
  priceSyncSyncedAll(totalCount) {
    return `✅ 收盤價已同步（${totalCount} 檔）`
  },
  reviewSavedIntegrating: '✅ 事件驗證已儲存，策略整合中...',
  reviewSaved: '✅ 事件驗證已儲存',
  reviewBrainUpdated(feedback) {
    return feedback ? `🧠 ${feedback}` : '✅ 策略大腦已更新'
  },
  reversalSaved: '✅ 反轉條件已儲存',
  weeklyReportCopiedClipboard: '✅ 週報素材已複製到剪貼簿',
  weeklyReportCopied: '✅ 週報素材已複製',
  weeklyReportCopyFailed: '❌ 週報素材複製失敗',
  weeklyReportDownloaded(extension = 'md') {
    return `✅ 週報素材已下載（.${extension.replace(/^\./, '')}）`
  },
  weeklyReportDownloadFailed(extension = 'md') {
    return `❌ 週報素材下載失敗（.${extension.replace(/^\./, '')}）`
  },
  weeklyReportPdfUnprintableText: '❌ 週報 PDF 有無法顯示的文字，未下載',
  targetUpdated: '✅ 目標價已更新',
  fundamentalsUpdated: '✅ 財報 / 營收資料已更新',
  researchSyncedToDossier: '✅ 研究結果已同步回 dossier',
  researchNoStructuredExtract: 'ℹ️ 這份研究沒有抽到新的財報 / 目標價資料',
  researchSyncFailure(detail) {
    return `⚠️ ${detail}`
  },
  analystReportsFresh: 'ℹ️ 今日報告索引已是最新',
  analystReportsRefreshed(checkedCount, changedCount) {
    return changedCount > 0
      ? `✅ 已刷新 ${checkedCount} 檔公開報告索引（${changedCount} 檔有新資料）`
      : `ℹ️ 已檢查 ${checkedCount} 檔，今日沒有新的公開報告`
  },
  backupNoExportableData: '⚠️ 目前沒有可匯出的本機資料',
  backupExported: '✅ 本機備份已匯出',
  backupExportFailed: '❌ 匯出失敗',
  backupImported(itemCount, { addedCount = null, skippedDeletedCount = 0 } = {}) {
    let message = `✅ 已匯入 ${itemCount} 項本機資料`
    if (typeof addedCount === 'number' && addedCount > 0) {
      message += `，清單多了 ${addedCount} 筆`
    }
    if (skippedDeletedCount > 0) {
      message += `；有 ${skippedDeletedCount} 檔你之前刪過，沒有加回來`
    }
    return message
  },
  backupImportFailed(detail) {
    return `❌ 匯入失敗：${detail}`
  },
  backupImportAborted: '❌ 確認期間本機資料有變動或尚在編輯，本次尚未匯入；請稍後重新匯入',
  backupImportNotReflected: '⚠️ 備份資料已寫入，但畫面還沒套用；請重新整理後再操作',
  backupImportPartial: '❌ 可能部分匯入，畫面還沒套用；請重新整理後再操作',
  backupImportPaused: '⚠️ 上一次匯入的畫面還沒套用；請重新整理後再備份或匯入',
  importPausedActionBlocked:
    '⚠️ 備份匯入還沒完成，這個動作沒有執行；匯入完成後再操作（若提示部分匯入，請先重新整理）',
  eventReviewImportSuperseded:
    '⚠️ 匯入已更新資料，這次事件驗證的大腦更新沒有套用；請在匯入後的資料上重新驗證',
  researchProposalImportSuperseded:
    '⚠️ 提案已送到雲端，但匯入已更新本機策略大腦，本機沒有套用；請核對雲端版本後再決定',
  tradeSubmitImportSuperseded:
    '⚠️ 稽核紀錄已送出，但匯入已更新持倉，這筆成交沒有套用到本機；請核對持倉後再決定是否重新送出（重新送出會再留一筆稽核；重新整理後需重新上傳截圖）',
  holdingsOverwriteImportSuperseded: '⚠️ 匯入前的持倉請求已送出；本機未套用舊結果，請核對雲端版本',
}

export const APP_STATUS_MESSAGES = {
  dailyLoadingMarketCache: '讀取收盤價快取...',
  dailyPreparingPromptData: '整理 FinMind 資料中...',
  dailyBlindPrediction: '盲測預測中（不含今日漲跌）...',
  dailyAiAnalysis: 'AI 策略分析中...',
  dailyAiStreaming: 'AI 串流輸出中...',
  dailyAiPostProcess: '整理事件與策略附錄中...',
  stressTesting: '風險壓力測試中...',
  stressTestNoResult: '壓力測試無結果',
  stressTestFailed(detail = '') {
    return `❌ 壓力測試失敗: ${detail}`
  },
  reportRefreshStarting(totalCount) {
    return `正在刷新公開報告索引（0/${totalCount}）...`
  },
  reportRefreshProgress(currentIndex, totalCount, holdingName) {
    return `正在刷新公開報告索引（${currentIndex}/${totalCount}）· ${holdingName}`
  },
  reportRefreshUpdated(newCount) {
    return `新增 ${newCount} 則公開報告`
  },
  reportRefreshNoChanges: '今日無新報告',
  reportRefreshFailed: '刷新失敗',
}

export const APP_ERROR_MESSAGES = {
  backupUnrecognizedData: '備份檔內沒有可識別的資料',
  backupInvalidJson: 'JSON 格式不正確',
  backupTooLarge(limitLabel = '2 MB') {
    return `備份檔過大（上限 ${limitLabel}）`
  },
  backupInvalidShape: '備份檔 schema 不符合匯入格式',
  backupSchemaMissing: '備份檔缺少 schemaVersion，已拒絕匯入',
  backupSchemaTooNew(schemaVersion) {
    return `備份檔 schemaVersion=${schemaVersion} 較新，這個版本不能安全匯入`
  },
  backupUnsupportedApp(appName) {
    return `備份檔 app=${appName} 不受信任`
  },
  backupUnsupportedVersion(version) {
    return `備份檔 version=${version} 不受支援`
  },
  backupUnsafeKeys(keys = []) {
    return `備份檔包含未允許 key：${keys.slice(0, 5).join(', ')}`
  },
  backupInvalidHoldingQty(labels = [], { aggregateOnly = false } = {}) {
    if (aggregateOnly || !Array.isArray(labels) || labels.length === 0) {
      return '備份檔有持股股數無法判讀，已拒絕匯入'
    }
    const shown = labels.slice(0, 5).join('、')
    const suffix = labels.length > 5 ? ` 等 ${labels.length} 檔` : ''
    return `備份檔有持股股數無法判讀（${shown}${suffix}），已拒絕匯入`
  },
  backupDuplicateHoldingCodes(labels = [], { aggregateOnly = false } = {}) {
    if (aggregateOnly || !Array.isArray(labels) || labels.length === 0) {
      return '備份裡同一檔股票出現兩列以上，請先合成一列再匯入；沒有動到現在的資料'
    }
    const shown = labels.slice(0, 5).join('、')
    const suffix = labels.length > 5 ? ` 等 ${labels.length} 檔` : ''
    return `備份裡同一檔股票出現兩列以上（${shown}${suffix}），請先合成一列再匯入；沒有動到現在的資料`
  },
  researchSyncTimeout: '同步逾時，稍後再試',
  researchSyncFallback: '同步失敗',
}
