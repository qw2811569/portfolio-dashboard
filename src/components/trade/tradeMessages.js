export const TRADE_BLOCK_REASON_UNCONFIRMED = '有未確認動作'

export function formatTradeBlockReasonHuman(count = 1) {
  const safeCount =
    Number.isFinite(Number(count)) && Number(count) > 0 ? Math.floor(Number(count)) : 1
  return `有 ${safeCount} 筆未指定買賣方向，請在解析表逐筆確認`
}

export function formatTradeCheckBlockReason(count = 1) {
  return `還有 ${count} 筆要先核對。股數、價格、日期有錯可以直接改，代號有錯請退回上傳重寫；都對就勾「我核對過這筆」`
}

export const TRADE_BLOCK_REASON_HUMAN = formatTradeBlockReasonHuman(1)
