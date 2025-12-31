# OVERLAY · 抽屜背景隔離與鍵盤焦點契約 · LOCK 候選

**Status**: CANDIDATE · #1057 支援集合補約（LOCK 包）；原生隔離實作已由 #1358 合併。本包只更新契約，不變更 runtime／test／CI，不宣稱 #1057 已全驗收。後續 code 包必須在本補約合併後從新 main 開工。
**Authority**: 本契約管理跨抽屜的背景隔離／焦點範圍；頁面視覺與操作仍由各頁 LOCK 管理；手機抽屜 close／底列關閉層由 NAV 契約 3／9a 路由到本契約 3。NAV-HEADER-DESIGN-LOCK.md 契約 8／9 決定分頁選取與 CmdK 的入口、目的地、還焦目標；本契約不得以通用 fallback 改寫它們。
**Last reconciled**: 2026-10-10(Sat) by Codex against P1 `5be5998d8dc902f07a662bff0a1ee6a2634e1e01`；#1057 issue 與下列 source。
**支援集合修訂**: 2026-10-24(Sat) by Codex against P1 `89584ededadc300446eaaec849abc59ed0084430`；依 [#1057 本人裁決](https://github.com/qw2811569/portfolio-dashboard/issues/1057) 更新契約 5。下列現況／UI PR 矩陣保留原 PR-L 的設計基線與驗收要求，不代表本輪重驗結果。
**Test（#1358 已新增；本包未重跑）**: `tests/design-fidelity/overlay.test.jsx`；既有 nav／holdings／news fidelity 回歸；真瀏覽器 `tests/e2e/drawerBackgroundInert.spec.mjs`。

## 現況與責任界線

`body.drawer-open #root` 只設 opacity／pointer-events，不能阻止鍵盤聚焦。共用入口為 `src/components/common/AppOverlay.jsx` 的 `lockBodyScroll()`／`unlockBodyScroll()`／`OverlayPortal`；Header 手機抽屜仍用 `kind='nonblocking'` 並另取 body lock，持倉詳情與情報事件自行 portal 到 body。這些是本版 source 的現況，不是將來 API 的要求。

修訂前 main 的 NAV 契約 9d 原文：「#1057 background inert、#1049 損益及其他 UI 不擴入本契約。」因此本契約獨立收住 #1057，沿用 NAV 9 已定的搜尋交接，避免把它解讀為本輪已授權的背景隔離設計。

適用對象是**會阻斷背景操作的 drawer/modal**，不以既有 `kind` 名稱或檔名判定。共用一套背景隔離、焦點範圍與生命週期管理；各表面只提供其元素／初始焦點／還焦目標／關閉回調，不自行複製另一套 manager。真正非模態提示、toast、inline 展開不因使用 portal 就取得 modal ownership。

| 表面／source                          | 既有 selector                                                                                                                                | 焦點與生命週期責任                                                                                                                                                                     |
| ------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Header 手機分頁抽屜                   | `[data-testid='mobile-tabs-drawer']`、`[data-testid='mobile-tabs-more-toggle']`                                                              | 初始焦點為抽屜內 `aria-current='page'` 的 item，沒有則第一個 `[data-testid^='tab-']`；取消／選取後回底列 toggle，current 與分頁順序沿用 NAV 8                                          |
| Header 更多操作抽屜                   | `[data-testid='header-mobile-actions-drawer']`、`[data-testid='header-mobile-overflow-toggle']`                                              | 初始焦點為 `[data-testid='header-mobile-search']`，也是第一個可操作項；取消回頁首 toggle；搜尋交接不還焦舊抽屜                                                                         |
| HoldingDetailPane                     | `[data-testid='holding-detail-pane-mobile']`／`[data-testid='holding-detail-pane-desktop']`、`[data-testid='holding-detail-pane-close-top']` | 詳情 close 初始焦點、有效開啟 trigger 還焦；無 trigger 的 deeplink 用既有持倉 panel fallback                                                                                           |
| InformationEventDrawer                | `[data-testid='information-event-drawer']`、`[data-testid='information-event-drawer-close']`                                                 | 初始焦點是具 accessible name 的 dialog；取消回開啟事件 trigger，trigger 消失則 `[data-testid='news-panel']`（UI PR 補 `tabIndex=-1`）                                                  |
| 其他共用 body-lock／blocking consumer | `ThesisQuickFormModal`、`Dialogs`、`CmdKPalette`、`WatchlistEditor`、`OnboardingTour`、`TradeDisclaimerModal` 的實際 dialog                  | UI PR 重查 producer／consumer 與自然入口；納入隔離回歸，不重寫它們的業務／視覺                                                                                                         |
| HoldingDrillPane                      | `[data-testid^='holding-drill-']`                                                                                                            | 本版是 inline section，`git grep` 未找到 render/import consumer；不能憑名稱建立獨立 owner。UI PR 確認實際可達性：若屬抽屜內容，繼承該 owner；若新增獨立抽屜入口，接同一機制並附 replay |

AuthExpiredOverlay（`[role='alertdialog'][aria-labelledby='pf-auth-session-title']`）取代整棵 app，沒有背景，是 app-replacement gate 而不是另開的 overlay owner。AuthenticatedApp 卸載必釋放所有 manager leases／延遲還焦，root 保持原隔離基線（原本沒有 inert 時恢復可操作）；auth 按鈕不可受舊 app 鎖住，焦點交給 alertdialog 的重試／重新登入 button。

Header source 有死碼 `tabsBlock`（`void tabsBlock`）的同名 testid；runtime 以 `mobileActionsSheet`／`mobileTabsSheet` 與真正底列的 render 為準，UI PR 不藉這案清掉死碼，驗 runtime selector 唯一性。

表內 selector 是本版 source 錨點；UI PR 需逐一驗可達入口，不能以清單存在當驗收。自然產品入口不可被孤立測試頁替代；root replacement／零 controls／StrictMode 等沒有產品入口的 manager 邊界可用獨立 DOM 測試補充，jsdom 只證明簿記與屬性，真 Chromium manager harness 才能證明 inert／focus 行為。

## 契約 1 · 只有目前最上層互動範圍可操作

- **Owner** 是一個開啟生命週期；**scope** 包含其 dialog 與明確登記的 owned portals（例如 dialog 內開啟、卻 portal 到 body 的選單）。owned portal 不是新的 modal，除非它本身阻斷 parent scope。
- 有 owner 時，`#root`、底層 drawer/modal 及無關的互動 portal 不可用 Tab／Shift+Tab、指標或程式化 `.focus()` 進入。最上層 dialog 與 owned portals 必須可操作，不能對 body 設 inert，也不能把目前 scope 的 ancestor 隔離。
- 本支援集合只用原生 `inert`（見契約 5）；僅有 `aria-hidden`／opacity／pointer-events 不等價。替代方案須同時滿足鍵盤、程式化 focus、指標與輔助科技隔離，並管理動態新增的節點及屬性還原。
- 既有 dim／位置／scroll lock 保留；本輪隔離不藉改動畫、分頁或業務資料達成。目前 owner 內操作的回饋通道必須繼續暴露給輔助科技：Header 的 `[data-testid='header-saved-status']`／`[data-testid='header-price-sync-status']`（`headerStatusChannels`）常駐於不受 inert／aria-hidden 的非互動 live-region scope，不隨 owner 開關搬移／重掛；保留原訊息、單一 producer，不留兩份會重複播報的 active live region。不任意把全部 body children（含無關 live region）一律 inert。
- 週報 clipboard fallback 的暫時 textarea（`useWeeklyReportClipboard.js`）歸開啟複製的 owner，manager 不隔離它；同步 selection／copy 結束立即移除、還焦到 `[data-testid='weekly-export-copy']`（owner 仍有效時）。若新 owner／導航接手則交給其初始焦點，不搶回舊按鈕；不接受跨 frame 停在 BODY。
- **Oracle**：開更多操作抽屜後用鍵盤刷新／週報／備份，兩個 status channel 的 `closest('[inert], [aria-hidden="true"]')` 是 null，ariaSnapshot 包含實際完成／失敗的新訊息；無操作下開關抽屜兩次，兩個 status 節點 identity／文字皆不變；這只證明 AT tree 暴露與穩定掛載，不冒稱實體螢幕閱讀器語音。clipboard 成功與失敗結束後驗正確焦點。真瀏覽器記錄每次 keyboard／focus attempt 後的 `activeElement`，必屬於目前 scope；背景 `.focus()` 不成功；目前 dialog hit-test 與 pointer click 成功。原生路徑另外斷言 `#root.hasAttribute('inert')`／`root.inert`，屬性存在本身不證明上述行為。

## 契約 2 · 開啟時捕捉 trigger，焦點立即進入 scope

- 在隔離背景或移動初始焦點**之前**，由開啟呼叫點的 explicit ref／`event.currentTarget` 取得 trigger；`activeElement` 只作已確認有效的鍵盤來源 fallback，不能是唯一捕捉方式。不能因設 inert 導致焦點落到 BODY，再把 BODY 當 trigger。更動回調 identity 或 drawer 內 rerender 不重新 capture。
- 開啟生命週期穩定後焦點在指定初始位置；沒有可聚焦 control 時落在可聚焦的 dialog container（`tabindex='-1'`）。不可聚焦集合包含 hidden／disabled／inert ancestor 及不可見 control；動態控制項變更後重新求有效集合。
- Tab 與 Shift+Tab 在整個目前 scope 循環，包括首尾、零 controls、目前焦點被移除、焦點意外落到 scope 外；不可漏到背景或 browser chrome。正 `tabindex` 的控制項不得被 DOM 順序假設漏管，UI PR 應消除該情形或驗正確順序。
- **Oracle**：由真 trigger 鍵盤 Enter／Space、pointer click／tap 分別開啟；另外在 BODY 是 activeElement 時，對真 trigger `dispatchEvent(new MouseEvent('click', {bubbles:true}))` 補驗『click 沒有移焦』，關閉仍回該 trigger。synthetic click 只補這個條件，不代替 pointer hit-test 或實體 Safari 驗收。不靠測試直接 focus drawer 來掩蓋缺失。先驗初始焦點，再走完整 forward／backward cycle，每一步驗目前 scope；以真 control 數決定步數、至少兩圈。

## 契約 3 · 關閉控制必須在可操作範圍內

- 背景 toggle 受隔離後不能當唯一 close。兩個手機抽屜各新增真正的 close button：候選 selector `[data-testid='mobile-tabs-drawer-close']`／`[data-testid='header-mobile-actions-close']`，accessible name 分別「關閉更多分頁」／「關閉更多操作」，`type='button'`，實際點擊區至少 44×44 CSS px。更多操作的搜尋與 close 在同一列（搜尋在左、close 在右），DOM／Tab／視覺順序都是搜尋 → 關閉，不把 close 放在搜尋上面的標題列；分頁抽屜 close 在分頁清單最後。close testid 不以 `tab-` 開頭，不污染 NAV exact-order selector；窄螢幕仍須同列可見、無重疊／橫溢。
- close 在 dialog 內且可見、可 Tab 到、可 Enter／Space 啟動；dialog 有 `role='dialog'`、`aria-modal='true'` 與 accessible name（「更多分頁」／「更多操作」）；受隔離底層不能繼續向輔助科技冒充目前 active modal。
- 本案明定 Header 改變：兩個手機抽屜的透明關閉層延伸覆蓋底列 strip（含安全區），點底列任一位置**只關目前抽屜**，消耗該次 pointer activation，不穿透、不在關閉後重播成導航或第二次 click、不開第二個 Header 抽屜；原『actions 與 tabs 同開』流程退場，UI PR 改寫該測試及一次 Escape 雙關分支。其他表面原 close／backdrop 與持倉手機向下拖關（DRAWER-SPEC §5.1）保留。對允許 Escape 取消的目前 modal，一次 Escape **至多關閉最上層一個 owner**，不能穿透到下層。非 topmost listener 不得爭焦點或處理取消。
- **Oracle**：手機兩個抽屜各以 Tab 找到 close、Enter／Space 關閉；另驗 Escape、既有 backdrop 與 panel 內 pointer click。另驗底列中心 `elementFromPoint` 命中關閉層，真 pointer click 後只關閉、`setTab` 未被呼叫、焦點回 toggle；三條指定自然疊開／交接流程驗最上層 dismiss，不以多個 React listener 都回傳一次算成功。

## 契約 4 · 最後一層關閉才恢復背景，還焦服從目前 owner

- 同一共用 manager 協調所有 scoped 隔離寫入；第一次接管保存節點的 `inert`／必要 fallback 屬性**是否存在與原值**，最後釋放還原原狀，不把本來 inert 的節點解鎖。manager 只協調它寫入的節點（root／需隔離的 portal 外殼），同一節點的其他隔離 writer 須協調，不能用單純計數加盲目覆蓋處理競爭。HoldingsTable 收合列等子孫自己的 inert 原狀保留，不遷移到 overlay manager，也不被讀寫。owner 登記和 `isBlocking` 的視覺／aria 隱藏副作用分開；不能只把 Header 改成 `kind='blocking'`，使自身 Escape、底列或搜尋 launcher 被一起停用。
- close／unmount／切頁／模式切換重算目前 scopes；底層還開著就保持背景隔離，關上層後還焦到恢復互動的 parent scope 的有效 trigger；trigger 已移除／disabled／hidden 時回該 parent 的 dialog container（`tabIndex=-1`），不回仍 inert 的 root／通用 page fallback。非 topmost owner 關閉不搶焦點。StrictMode 重跑與重複 cleanup 不漏鎖、負計數或提前解鎖；root 被更換、新 portal 出現仍遵循當下 ownership。
- 最後一層取消：解除本 manager 所有的隔離後，還焦到 connected、visible、enabled、非 inert 的有效 trigger；有界重試上限沿用 20 個 animation frames。持倉無 trigger 的 deeplink fallback 是 `[data-testid='holdings-panel-with-rail']`，確認可聚焦；InformationEventDrawer 的 trigger 消失時回 `[data-testid='news-panel']`；其他 consumer 的已指定 launcher 不存在時回唯一 `.app-shell.route-content`（UI PR 補 `tabIndex=-1`），禁止任選第一個 control 或 BODY。這些 fallback 不適用導航成功出口，也不適用新 owner 接手。NAV 9 的無效目標到上限仍是失敗，不套這個通用 fallback。
- 導航成功出口與取消分開：NAV 8 分頁選取仍回底列 toggle，CmdK 結果仍依 NAV 9c 回 launcher；情報抽屜『查看收盤分析』及其他 consumer 成功導航，在無 parent owner 時回常駐的唯一 `.app-shell.route-content`（UI PR 補 `tabIndex=-1`），不等待 lazy panel chunk、不還焦舊頁 trigger。main 在切頁／Suspense 期間保持掛載；20-frame 只用於解除隔離後取得該常駐目標，不是 chunk 載入時限。NAV 8／9 的專屬目標仍優先，搜尋關閉時有 parent owner 則依下列巢狀規則，不能回 root。
- 新 owner 接手、快速重開、切頁或使用者已自行移到有效焦點時取消舊 restoration；不可搶焦點或造成取消路徑頁面捲動。手機更多操作 → CmdK 時直接把 focus 交給搜尋 input，不在其後將 focus 拉回頁首；跨模式還焦目標仍依 NAV 9c。
- **Oracle**：A → B → 關 B 時焦點回 A 的 trigger、root 仍隔離；最後關 A 才還原 root。全部關閉後 body overflow／drawer-open／屬性回復原狀。復原與交接觀察至少 25 個 frames（超過 20-frame retry 上限），不是只取一次 focus 成功。

## 契約 5 · React 18 與瀏覽器支援不能靠屬性外觀判定

- 本版 lockfile 安裝 React／React DOM 18.3.1。本輪 SSR probe：`inert={true}` 會警告並省略屬性，`inert=''` 會輸出，`undefined` 省略；`inert='false'` 仍是存在的 boolean attribute，會隔離。UI PR 使用空字串／undefined 或共用 manager 的 DOM property／attribute 設定；不能用 JSX boolean true 或字串 false 表示開關。ref／effect cleanup 要服從契約 2／4，不能各自無條件 `removeAttribute`。
- **本人裁決（2026-10-24(Sat)，[#1057 留言](https://github.com/qw2811569/portfolio-dashboard/issues/1057)）**：「只支援具原生 inert 的新版瀏覽器（Chrome／Edge／Firefox／Safari）；支援版本查官方資料寫成契約。」這是本功能支援集合的批准來源，不再把支援集合視為待裁選項；不擴成整個產品其他功能的最低版本承諾。
- **本功能最低支援版本**如下。版本下限是原生 `inert` 的平台門檻，不代表已逐一實測這些歷史版本；即使版本符合，仍須具備未被停用的原生 `inert`。

  | 瀏覽器／平台                                                        | 原生 `inert` 最低版本                                     | 平台依據（查核：2026-10-24(Sat)）                                                                                                                                                                                                                                                           |
  | ------------------------------------------------------------------- | --------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
  | Chrome（桌機／Android）                                             | 102+                                                      | [Chrome Platform Status · inert](https://chromestatus.com/feature/5703266176335872)（官方 API desktop／android 均為 102）、[WHATWG](https://html.spec.whatwg.org/multipage/interaction.html#the-inert-attribute)                                                                            |
  | Edge（桌機 Chromium）                                               | 102+                                                      | [WHATWG 支援表](https://html.spec.whatwg.org/multipage/interaction.html#the-inert-attribute)、[web.dev inert](https://web.dev/articles/inert)                                                                                                                                               |
  | Edge（Android）                                                     | 實際 Chromium 內核 milestone 102+，不以 Edge App 版號代替 | [Microsoft 內核／平台識別說明](https://learn.microsoft.com/en-us/microsoft-edge/web-platform/user-agent-guidance)、[Chrome Platform Status · inert](https://chromestatus.com/feature/5703266176335872)；內核相容性的推論，仍須原生能力與實測收據                                            |
  | Firefox（桌機／Android）                                            | 112+                                                      | [Mozilla Firefox 112 release notes · HTML](https://developer.mozilla.org/en-US/docs/Mozilla/Firefox/Releases/112#html)、[MDN BCD `HTMLElement.inert`](https://github.com/mdn/browser-compat-data/blob/main/api/HTMLElement.json)（Android 為 mirror，沿桌機值；相容性資料非另一次行動實測） |
  | Safari（macOS）                                                     | Safari 15.5+                                              | [WebKit Safari 15.5](https://webkit.org/blog/12669/new-webkit-features-in-safari-15-5/)                                                                                                                                                                                                     |
  | Safari，以及使用系統 WebKit 的 Chrome／Edge／Firefox（iOS／iPadOS） | iOS／iPadOS 15.5+；不看其他三家 App 的 102／112 等版號    | [WebKit Safari 15.5](https://webkit.org/blog/12669/new-webkit-features-in-safari-15-5/)、[MDN BCD](https://github.com/mdn/browser-compat-data/blob/main/api/HTMLElement.json)（`safari_ios`／`webview_ios` 為 mirror；其他品牌沿系統內核屬推論，非品牌實測）                                |

- **iOS 替代引擎**：[Apple 已允許符合資格的替代引擎](https://developer.apple.com/support/alternative-browser-engines/)，不能寫成「所有 iOS 瀏覽器必為 WebKit」。上述四品牌若使用其他內核，只有在實際 Chromium milestone 102+／Firefox 內核 112+，且具未停用的原生 `inert` 時納入；不以 iOS 版本自動判定。內核／版本未知時列缺證，不報受支援或驗收 PASS；本表不宣稱已有哪個品牌出貨替代引擎。

- **排除範圍**：未達上表平台／內核門檻、原生能力缺失、IE／Edge Legacy、四品牌以外瀏覽器，以及通用嵌入式 WebView（如 Android WebView、LINE／Facebook App 內瀏覽器），不在本功能支援集合內。上表四品牌完整瀏覽器的系統 WebKit 路徑明確納入，不因其內部使用 WKWebView 而被本排除項誤排除。不在支援集合不等於 runtime 會主動阻擋開啟；此包不新增舊版降級 UI、不安裝 polyfill、不宣稱無原生 `inert` 時仍可完整隔離背景。
- **原生路徑**：本支援集合只交付原生 `inert` 背景隔離；Tab trap、初始／還焦與 cleanup 仍須滿足契約 1–4，不能以版本表代替行為。能力偵測式為 `'inert' in HTMLElement.prototype`，不是 `hasAttribute`；它只檢查 API 存在，polyfill 也可能讓它回 true，不能單獨證明原生實作或品牌版本；本路徑不得注入 polyfill。偵測為 false 的環境不得標成受支援或驗收通過；後續 code 包檢查現有入口，不留未測的 legacy fallback 承諾。
- 既有 `HoldingsTable.jsx` 收合列寫法／`index.css` legacy 註解與 `vite.config.js` 的 `target:'esnext'` 均不改變上述支援集合。將來若另獲批准擴大至無原生 `inert` 的環境，須先修 LOCK，再交 polyfill／等價方案及強制執行非原生分支的 browser CI；其 oracle 必須排除原生 `inert` 代為隔離，完整驗鍵盤、程式化 focus、pointer、AT tree、初始／還焦與 cleanup，不能用 source assertion 或 native 普通 replay 代替。
- **後續 code 包退出條件**：沿既有 `tests/e2e/drawerBackgroundInert.spec.mjs` 與實際 browser CI 入口驗原生路徑，375×812／1280×900 的自然入口與巢狀／還焦／cleanup 要求沿用下列矩陣；每份收據列明 engine、實際版本、原生能力、viewport、執行分支與終態。若入口可在不具原生能力時把結果報綠，須補負向 assertion 並接既有 CI；本 LOCK 包不先改 code／test／CI。Chromium／Playwright WebKit 成功不分別等於 Edge／實體 Safari 或歷史最低版已測；只按實跑證據報告，未跑的 engine／裝置列缺證。AT tree 暴露不等同實體螢幕閱讀器語音驗收，macOS Safari 實測也不代替 iOS／iPadOS 實測。支援集合已批准不等於行為已驗收，#1057 不因本包更新而關閉。
- **Oracle**：client open／update／close／unmount 真 DOM 行為均驗，SSR 只作版本陷阱證據；hydration 若實際入口有使用才驗，不以未使用的 SSR 路徑冒充 runtime。Chromium PASS 只證明該 engine；WebKit／Firefox 或實體裝置支援只按實際跑過的證據報告。

## UI PR 驗收矩陣與退出條件（本 PR-L 不執行修補）

| 條件／入口                                                                                        | 必交結果                                                                                                                            |
| ------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------- |
| 375×812：手機分頁、更多操作各自然 toggle；各自取消與選取／搜尋交接                                | 開啟初始焦點；Tab／Shift+Tab 兩圈每步不離開 scope；close／Escape／既有 backdrop 還焦正確；關閉 root 恢復且背景 controls 可再 Tab 到 |
| 1280×900 fine pointer：持倉詳情、情報事件的自然 trigger                                           | 同樣 forward／backward traversal、關閉還焦及背景恢復；保留 URL、scroll 與 pointer 原行為                                            |
| 375×812 與 1280×900：實際可達的 body-lock／blocking consumers                                     | 逐一 consumer 對帳、至少一次自然開關與背景隔離 replay；非模態／inline content 保持原互動                                            |
| 三條下列指定自然疊開／交接、owned portal、非 topmost unmount                                      | 只操作最上層及其 owned portals；一次 Esc 不連關；關上層後 parent 仍受保護，焦點回有效 parent target                                 |
| rerender、控制項移除、零 controls、StrictMode、快速重開、切頁／resize、原 inert、root replacement | 不提前解鎖、不漏鎖、不回焦舊 node、不搶新 scope；無效 trigger 按契約 4 指定 oracle 處理                                             |
| 更多操作 → 搜尋與搜尋跨模式                                                                       | NAV 9 的現有真 browser suite 持續綠；query／open 保留、模式與精確還焦不退化                                                         |

必跑的自然入口與精確 expected：

- **手機更多操作 → 組合建立／改名／刪除 dialog**：一次 Escape 只關 dialog；更多操作仍開、背景仍隔離，焦點回抽屜內開 dialog 的原 button。
- **HoldingDetailPane／InformationEventDrawer → ⌘K／Ctrl+K**：palette 關閉的 render／effects 穩定後重新取得當下 owner，parent owner 仍存在時，不論取消或執行結果、不論手機／桌機／跨模式，回 parent scope 開搜尋前的有效 control，該 control 失效則回 parent dialog container；只有最上層處理 Tab／Escape，不拉回仍隔離的 FAB／頁首 toggle。parent 因原導航生命週期卸載後才走 NAV 9c。產品行為沿用既有 consumer：本 fix 不為執行搜尋結果額外關閉 parent、不丟棄表單；同頁持倉／tab 結果維持 parent open，既有結果對背景路由／列展開與 `scheduleScroll` 的作用保留（效果仍被 parent 遮住直到其關閉），不以私改搜尋導向避過還焦。必測 1280 詳情開著 → CmdK → 選同頁持倉結果：詳情仍開、root 仍隔離、focus 在 parent control；再測 CmdK 開著跨到 375px、選結果／取消後仍回有效 parent scope，control 換版失效則回其 container。無 parent 的 NAV 9c／NAV 8 規則保留。
- **1280 持倉詳情 → CmdK → 選『情報』非持倉分頁結果**：持倉 panel／詳情在同一 render 卸載，穩定後重查 parent 已不存在；最後 owner 釋放且 root 解除隔離，focus 按 NAV 9c 回 `.cmd-k-fab`，至少 25 frames 不滯留 BODY。不用開搜尋或點結果那一刻捕捉的 parent 存在值，手機／跨模式時改驗當下 NAV 9c 的頁首 toggle。
- **持倉詳情 → 編輯論述**：同一 commit 交接背景不解鎖；穩定後論述 modal 初始焦點有效、不停在 BODY。取消論述後回原 holdings row trigger registry（LIST／AGATE／SPECTRUM），trigger 已消失則 holdings panel fallback，不回已卸載的詳情按鈕。
- **持倉詳情開啟 → `pf:auth-session-blocked`**：舊 owner／延遲 restoration 全釋放，root 不殘留 inert（fixture 的 baseline 是無 inert）；alertdialog button 真 focus／pointer 可操作，不 reload 到正式端。
- **LIST 收合列 → 開／關詳情**：collapsed wrapper 的自身 inert 在開關前後逐字不變；不把收合列接成 modal owner。
- **更多操作 → clipboard fallback／刷新／週報／備份**：copy 後還焦、live-region AT tree 暴露依契約 1；成功／失敗都驗。
- **情報 → 收盤分析冷 chunk**：攔截並延遲真正的收盤面板 module 回應（例如 1500ms），從情報抽屜點『查看收盤分析』，焦點在常駐 main，跨等待與完成 frames 都不滯留 BODY；不預熱 chunk 迴避此例。
- **手機持倉詳情向下拖關**：原手勢／URL 清理／body lock 釋放／trigger 還焦均保持。
- 沒有自然入口的 root replacement／zero-controls／StrictMode 邊界只用 manager DOM/harness 補驗；不宣稱產品入口覆蓋。

1. UI PR 接共用機制，補 `overlay` fidelity 及 nav／holdings／news 相關測試並通過；unit 不能代替真鍵盤。scope selector、初始與還焦 expected 獨立寫死，不由被測 helper 生成 oracle。
2. 真 Chromium replay 附 viewport、engine version、每步 activeElement、owner、root inert、body lock、開／關截圖與 console 錯誤證據；375／1280 都從自然產品入口，fixture 行情不得稱即時市場資料。截圖走既有 evidence guard。
3. mutation 從最終 UI diff 取材：移除背景隔離、取消首尾 trap、提前釋放一層、錯誤還焦／不取消舊 restoration、live region 放回 inert root、底列關閉層縮回、trigger 退回只讀 activeElement、Escape 一次關兩層、巢狀 parent 判斷固定在開搜尋／點結果時且關閉後不重查（須使上述非持倉導航卸載 replay 變紅），分別使對應行為測試紅，還原後綠。不能用本 PR-L 文件 diff 聲稱 runtime mutation 已證明。
4. 新 `drawerBackgroundInert.spec.mjs` **必須進 CI**，比照 NAV 9／#1321 接 `verify:local:build`、script authority（`check-fidelity-skips`）、a11y-e2e path filter，並同改 `ci.yml`、step budget、runner manifest SHA、README 與三支 CI gate tests；本 PR-L 不改 code／test／CI；UI PR 不得只交未接線的 spec。jsdom fidelity 只驗屬性簿記，行為必由真 browser gate 守。
5. `git add` 後執行 `verify:local:static`、相關 vitest、CI-only prepush gate；MCP Pi 唯讀語意複核留 threadId／採納與駁回，Claude Code 走既有 launcher 讀原文敵意複審。最終 staged tree、清單及 Review／Authorized scope 順序依本次 brief 交付。
6. LOCK 合併不代表 #1057 修好；UI PR 只有完成上述行為與回歸證據，才可宣稱抽屜背景已隔離。

## 平台來源

- [WHATWG HTML Standard · inert subtrees／inert attribute](https://html.spec.whatwg.org/multipage/interaction.html#the-inert-attribute)：boolean presence 語意、focus／輔助科技與各 engine 支援。
- [WICG inert polyfill](https://github.com/WICG/inert)：只在依契約 5 另獲批准擴大至非原生環境時評估；本包未安裝或驗收。
- React 18.3.1 寫法由已追蹤的 `src/components/holdings/HoldingsTable.jsx` 收合 wrapper 可重查；本輪 SSR／client probe 摘要：`true/false → 無屬性，可focus`；`'' → inert，不能focus`；`undefined → 移除，可focus`；`'false' → inert，不能focus`。這是獨立 probe，UI PR 仍須重跑抽屜 client 生命週期。
