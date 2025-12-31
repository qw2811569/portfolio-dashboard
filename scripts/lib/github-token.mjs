// @ts-check
//
// 單一 GitHub token 解析點，給健康報告與 ops alert 鏈共用。
//
// 2026-08-23：健康報告新增的 `github-token` lane 收 `GITHUB_TOKEN || GH_TOKEN`，
// 而消費者 `scripts/notify-alert.mjs` 的存在性判斷只讀 `GITHUB_TOKEN`。
// 只設 `GH_TOKEN` 時，那一格說 PASS 而告警仍回 `missing_github_token` ——
// 一個專門偵測靜默的 lane 自己製造了同一種靜默。
//
// 第一版修法是把 lane 收窄成只認 `GITHUB_TOKEN`，並用「讀對方原始碼比對 regex」的測試釘住。
// Codex 複審指出那還是會壞在兩個方向：
//
//   1. 對方改成等價寫法（destructure／helper）→ regex 失配 → **假紅**。
//   2. 兩個變數都設、值不同 → lane 驗 `GITHUB_TOKEN`，但 `gh` 實際用的是 `GH_TOKEN`
//      （`gh` 的優先序是 GH_TOKEN > GITHUB_TOKEN）→ lane 綠、送出去的是另一把 → **真假綠**。
//
// 所以改成：兩邊都呼叫這裡，行為由同一份程式決定，測試驗**行為**不驗字串。
//
// 語意（2026-08-24 更正：這一段原本描述 canonicalization 之前的模型，跟下面的實作分家了）：
//   - `gate`      ：告警鏈的存在性判斷讀的變數 —— `GITHUB_TOKEN`。缺它就是 skip。
//   - `effective` ：**子行程實際會用的那把**。`githubChildEnv()` 把 child 的兩個變數都設成
//                   `gate`，所以 canonicalize 之後 effective === gate。
//   - `rawWinner` ：raw env 裡「不 canonicalize 的話 `gh` 會挑誰」。只用來解釋 operator
//                   的設定誤會，**不代表 runtime 行為**。
//   - `conflict`  ：operator 設了一把不會被使用的 token。canonicalize 之後不會壞事，
//                   所以健康報告報 **warn** 不是 fail —— 對不會壞事的東西報 fail 是假紅。

// 優先序的出處。可重跑：`gh help environment`（本機 2026-08-24 實測，`gh version 2.95.0 (2026-06-17)`，
// 路徑 /opt/homebrew/bin/gh）。原文照抄：
//
// 更正：這段原本寫「gh 2.98.0」。2.98.0 是**VM 上**那一份的版本，我在本機跑指令卻抄了 VM 的版號——
// 版本宣稱與實際執行環境不一致，正是 2026-08-24 決議在講的「宣告要有可重現 receipt」。
// 官方文件同樣載明此優先序，所以結論不受影響；受影響的只有出處的可重現性。
//
//   `GH_TOKEN`, `GITHUB_TOKEN` (in order of precedence): an authentication token that will be
//   used when a command targets either `github.com` or a subdomain of `ghe.com`. Setting this
//   avoids being prompted to authenticate and takes precedence over previously stored credentials.
//
// 最後那句也回答了「~/.config/gh/hosts.yml 已有 credential 時誰贏」：env 贏。
// 企業版另有 `GH_ENTERPRISE_TOKEN` / `GITHUB_ENTERPRISE_TOKEN`，本專案不打企業 host，未納入。

/** `gh` 讀的兩個變數，依 `gh` 自己的優先序排列（前者勝）。 */
export const GH_TOKEN_PRECEDENCE = Object.freeze(['GH_TOKEN', 'GITHUB_TOKEN'])

/** notify-alert 的存在性 gate 讀的變數名。 */
export const ALERT_GATE_ENV = 'GITHUB_TOKEN'

const clean = (value) => String(value ?? '').trim()

/**
 * @param {Record<string, string | undefined>} env
 * @returns {{
 *   gate: string,
 *   effective: string,
 *   rawWinner: string,
 *   rawWinnerSource: string | null,
 *   conflict: boolean,
 *   misplaced: boolean,
 * }}
 */
export function resolveGithubToken(env = {}) {
  const gate = clean(env[ALERT_GATE_ENV])
  let rawWinner = ''
  let rawWinnerSource = null
  for (const name of GH_TOKEN_PRECEDENCE) {
    const candidate = clean(env[name])
    if (candidate) {
      rawWinner = candidate
      rawWinnerSource = name
      break
    }
  }
  return {
    gate,
    // **child 實際會用的那把**。因為 `githubChildEnv()` 把子行程的兩個變數都設成 `gate`，
    // canonicalize 之後 child 用的就是 gate —— 不是 raw precedence 的贏家。
    // 2026-08-23 複審抓到的正是這裡：canonicalization 上線後，舊的 `effective`（raw 贏家）
    // 還在對外宣稱自己是 actual，害健康報告的 impact 文案描述修正前的行為。
    effective: gate,
    // raw env 裡「如果不 canonicalize，`gh` 會挑誰」。只用來解釋 operator 的設定誤會，
    // **不代表 runtime 行為**。
    rawWinner,
    rawWinnerSource,
    // operator 設了一把不會被使用的 token（raw 贏家 ≠ gate）。canonicalize 之後不會壞事，
    // 但他相信生效的那把其實被忽略了，所以要講出來。
    conflict: Boolean(gate) && Boolean(rawWinner) && gate !== rawWinner,
    // 只設了 GH_TOKEN：告警鏈的 gate 過不了，會 skip。這個是真的壞。
    misplaced: !gate && Boolean(rawWinner),
  }
}

/** 本專案只打 github.com。enterprise host 不在範圍內——把它變成接線，不是註解裡的宣告。 */
export const TARGET_HOST = 'github.com'

/**
 * 子行程 `gh` 要拿到的 env（只含 token/host 相關欄位，呼叫端自行合併）。
 *
 * 兩個變數**都設成同一把 trimmed token**，precedence 就沒有分裂空間：
 * 健康報告驗過的那把，byte-exact 等於子行程會用的那把。
 * enterprise 變數與 `GH_HOST` 一律覆寫，避免呼叫者的環境把 host 換掉之後
 * precedence 規則整組換人（`GH_ENTERPRISE_TOKEN` 走的是另一條）。
 */
export function githubChildEnv(env = {}) {
  const { gate } = resolveGithubToken(env)
  return {
    GH_HOST: TARGET_HOST,
    GITHUB_TOKEN: gate,
    GH_TOKEN: gate,
    GH_ENTERPRISE_TOKEN: '',
    GITHUB_ENTERPRISE_TOKEN: '',
  }
}

/** 呼叫端環境裡把 host 換掉的企圖（本專案不支援，健康報告要報出來）。 */
export function hostOverrideOf(env = {}) {
  const host = String(env.GH_HOST ?? '').trim()
  return host && host !== TARGET_HOST ? host : null
}
