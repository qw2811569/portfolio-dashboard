export const TRADE_BLOCK_REASON_UNCONFIRMED = '有未確認動作'

export function formatTradeBlockReasonHuman(count = 1) {
  const safeCount =
    Number.isFinite(Number(count)) && Number(count) > 0 ? Math.floor(Number(count)) : 1
  return `有 ${safeCount} 筆未指定買賣方向，請在解析表逐筆確認`
}

export function formatTradeCheckBlockReason(count = 1) {
  return `還有 ${count} 筆要先核對。代號、股數、價格、日期有錯可以直接改；都對就勾「我核對過這筆」`
}

export const TRADE_DATE_BLOCK_REASON =
  '有成交沒寫日期。請在最上面選好成交日，再勾「成交日我核對過」'

export const TRADE_BLOCK_REASON_HUMAN = formatTradeBlockReasonHuman(1)
