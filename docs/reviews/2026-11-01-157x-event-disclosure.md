# #1570–#1572 未合事件披露

日期：2026-11-01(Sun)。核對基準：main `58c2c324e345df384944fcd73e07c70ceeed4ef1`。

本文件補記三支原 PR 的九筆 branch-only revalidate 事件；九筆均未合入此基準的 main ledger，也不在本次重播。功能分別已由 #1579／#1580／#1581 合入；原 PR、branch 與 exact head 保留。此文件不授權關閉原 PR 或刪除 branch；文件合入 main 後，仍由 owner 另輪核對與處置。

## 披露位置與先例

沿用 `docs/reviews/` 的「Codex history integration receipt」格式：逐 ID 表列原 `subjectManifestHash`，說明不帶入理由，提供 immutable commit 的 `git show` 還原位置。本次新增獨立披露 review，不改寫既有審查原文。依據：

- [1559 review](2026-10-27-replacement-1559-main-29a3d4fe-review.md)：`docs/reviews/2026-10-27-replacement-1559-main-29a3d4fe-review.md:47` 起說明分岔與 stale 理由；`:51`–`:55` 要求 eventId、原 subject、原 PR／branch／commit 及還原路徑；`:82`–`:92` 是已落地的表格與還原指令。
- [1560 review](2026-10-27-replacement-1560-main-8edda2ee-review.md)：`docs/reviews/2026-10-27-replacement-1560-main-8edda2ee-review.md:79` 要求明寫「不帶入、為什麼、哪個 commit 可還原」。
- [1591 review](../audits/raw-number-shepherd2-1591-20261029-review.md)：`docs/audits/raw-number-shepherd2-1591-20261029-review.md:43` 實際核對同 prior 已有 main successor，且舊 resolutionHash 已 stale。

以上先例將披露放在 review 本文，未要求同步 index；本次僅新增本檔。這是 owner 指定的本次九筆補證，不追認為全 repo 既有的逐 ID 通用義務（1560 review:77 亦記有只保留 review 的歷史反例）。

## Codex history integration receipt

表中「原 subject」依先例以完整 `subjectManifestHash` 識別，並列原 `censusId` 與 target span；完整 `subjectManifest` 與原事件均在各列 immutable 定位的 JSON 內。`events[n]` 為零起算索引。每列 head 均是原 PR 的 exact head，branch 名只作來源身分，還原以 SHA 固定。

本機缺少原物件時，只能在新的獨立 clone，或已用 `git remote add origin <url>` 設定來源的空 bare Git DB 裡執行 `git fetch --depth=1 --no-tags origin refs/pull/1570/head`（#1571、#1572 依序換號），確認 `git rev-parse FETCH_HEAD` 等於該節 exact head，再執行各節的 `git show`；不可用 `git worktree add` 建立的工作樹，也不可在共用 checkout 做 shallow fetch，因為 linked worktree 共用主 repository 的 `.git/shallow`，一旦變 shallow 會使 runner 檢查失敗（2026-10-02 事故）；不在主 checkout fetch。本輪已核對三個 PR ref 皆指向各自原 head，並在新的 bare Git DB 實際 fetch、讀回九筆與三份原審。branch 日後若刪除，仍須先核對 PR ref 與 exact head；若 ref 缺失或 SHA 不符就停止，不猜新位置，也不得據此推進刪 branch 的處置。

### #1570（原 #1538，功能承接 #1579）

原 branch：`shepherd/pr-1538-linear-20261027`；exact head：`f06bb1730761eb845d7765b0c6de10eb895d7e3e`。功能承接 merge `008bfed78a5674cd56213841986b9e1da2a512c7` 已是基準 main 的 ancestor。

| Original eventId                                                   | Original subjectManifestHash                                                                                                                                                                             | 不重播的理由                                                                                                                                                                                                                                                                               | Immutable 還原位置                                                                                                                              |
| ------------------------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------- |
| `c513aa410aaf11f5963d44369eb698d287d5900641c1a506a7856102134e9411` | `b54bb9cf2979ab4e48af93c6f3350fa8a18d63005de406213e3ec7e827eb462c`；censusId `9d2aaf6339edc83772895b733d54ac30900e25c486a02fd94707f183ea405828`；target `src/lib/asOfPresentation.js` span `[1763,1789]` | 未進 main ledger；原 prior `5472868cc80776b9d24f984b022dbf88825e61f71497834a14edb3c4dc025408` 在 main 已接 alternate successor `3611964977dcc35cdbe76d2e778c2081944108a1c84b8ae82c4bb4561a900173`，重播會從舊節點分岔；舊 subject 的 NAV LOCK／fixture bytes 已 stale，不能轉移原 ACCEPT。 | branch `shepherd/pr-1538-linear-20261027`；`f06bb1730761eb845d7765b0c6de10eb895d7e3e:config/raw-number-ratchet-dispositions.json`，`events[15]` |
| `c8f085d970e1dd64f243e4da47ab1eca85cfe57459dd785a8b149390e663bcb2` | `9cff8d2540a9fbe963b9448ceb88d51a4c31b465d93074d2ef90f7f83f54b43a`；censusId `a2586c95e2c19d54d29b9724c02287f9f2072dbe257155b8c50a9744d8a0b6dd`；target `src/lib/asOfPresentation.js` span `[1806,1832]` | 未進 main ledger；原 prior `63084e8a271c4c144fa17c63cf483d84b0d33af80d38e9ad2a276ac86b942012` 在 main 已接 alternate successor `121d7db2c7e5d7b672455a44d0975bbee947fa49b9617eb0b3c81bd9d3b1e827`，重播會從舊節點分岔；舊 subject 的 NAV LOCK／fixture bytes 已 stale，不能轉移原 ACCEPT。 | branch `shepherd/pr-1538-linear-20261027`；`f06bb1730761eb845d7765b0c6de10eb895d7e3e:config/raw-number-ratchet-dispositions.json`，`events[16]` |
| `ec3585beebe35955a1bb9820dda96486012209f80a856a4e8c3f8d0d3a47d1d1` | `66e4082de64b434ad5cbd5440802a65822286872a1a4a1765b9a57c4cc2ca951`；censusId `b11eb37e8410fa6b66fae867d7f85a9084790347d55d704db2877eedca3e50a6`；target `src/lib/asOfPresentation.js` span `[1847,1873]` | 未進 main ledger；原 prior `c5ecf8ad57a20aa0dfaeded2eee8811358b44a956cdf8a3e424500fdb821ccdc` 在 main 已接 alternate successor `d4307e798b30a89a8caa2dd97302fbd49eb19ce9a1e99a9ec1d9aa9eb77718f8`，重播會從舊節點分岔；舊 subject 的 NAV LOCK／fixture bytes 已 stale，不能轉移原 ACCEPT。 | branch `shepherd/pr-1538-linear-20261027`；`f06bb1730761eb845d7765b0c6de10eb895d7e3e:config/raw-number-ratchet-dispositions.json`，`events[17]` |

唯讀還原完整三筆原事件（輸出 JSON，取 `events[15]`、`events[16]`、`events[17]`；不 checkout、不寫回 ledger）：

```sh
git show f06bb1730761eb845d7765b0c6de10eb895d7e3e:config/raw-number-ratchet-dispositions.json
```

原審查原文位於 immutable 物件 `f06bb1730761eb845d7765b0c6de10eb895d7e3e:docs/reviews/2026-10-27-replacement-1538-asof-revalidation.md`，可用下列指令讀回；只作原 subject 的歷史簽字，不是現行 main 的核准：

```sh
git show f06bb1730761eb845d7765b0c6de10eb895d7e3e:docs/reviews/2026-10-27-replacement-1538-asof-revalidation.md
```

### #1571（原 #1541，功能承接 #1580）

原 branch：`shepherd/pr-1541-linear-20261027`；exact head：`2e42aa0676bcb1280735eb6b4c7d163a1bfe3d33`。功能承接 merge `5d19c6d3d66b9e615c5f98a56e4a9f7515b98968` 已是基準 main 的 ancestor。

| Original eventId                                                   | Original subjectManifestHash                                                                                                                                                                             | 不重播的理由                                                                                                                                                                                                                                                                               | Immutable 還原位置                                                                                                                              |
| ------------------------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------- |
| `ba0b04ec4be78777082c9e49526099814aac08cb85cea64f9d44a168b8dc380d` | `b733556adde8f267802ee12b1c12eac5bda9cd04bb990ffbcb2cb95c200aa0d6`；censusId `9d2aaf6339edc83772895b733d54ac30900e25c486a02fd94707f183ea405828`；target `src/lib/asOfPresentation.js` span `[1763,1789]` | 未進 main ledger；原 prior `5472868cc80776b9d24f984b022dbf88825e61f71497834a14edb3c4dc025408` 在 main 已接 alternate successor `3611964977dcc35cdbe76d2e778c2081944108a1c84b8ae82c4bb4561a900173`，重播會從舊節點分岔；舊 subject 的 NAV LOCK／fixture bytes 已 stale，不能轉移原 ACCEPT。 | branch `shepherd/pr-1541-linear-20261027`；`2e42aa0676bcb1280735eb6b4c7d163a1bfe3d33:config/raw-number-ratchet-dispositions.json`，`events[15]` |
| `482f019d8d70a3a74f4e326bbfd8b470fb1d482eb42b7fbb0a94229430b25448` | `9220befa2af087f9a4ff62f2c0daca66842b9d548b2b22a26bf4ef400d4f87f0`；censusId `a2586c95e2c19d54d29b9724c02287f9f2072dbe257155b8c50a9744d8a0b6dd`；target `src/lib/asOfPresentation.js` span `[1806,1832]` | 未進 main ledger；原 prior `63084e8a271c4c144fa17c63cf483d84b0d33af80d38e9ad2a276ac86b942012` 在 main 已接 alternate successor `121d7db2c7e5d7b672455a44d0975bbee947fa49b9617eb0b3c81bd9d3b1e827`，重播會從舊節點分岔；舊 subject 的 NAV LOCK／fixture bytes 已 stale，不能轉移原 ACCEPT。 | branch `shepherd/pr-1541-linear-20261027`；`2e42aa0676bcb1280735eb6b4c7d163a1bfe3d33:config/raw-number-ratchet-dispositions.json`，`events[16]` |
| `334af4fbc59b4ac869405a4bb87a1afb40f0d47b11d7ef56ae17b8a1ee53833f` | `86ca5c4fe54adbb5842b63c6e41ad62a892e30dff16690fb92bbe6a0a8e4dd2d`；censusId `b11eb37e8410fa6b66fae867d7f85a9084790347d55d704db2877eedca3e50a6`；target `src/lib/asOfPresentation.js` span `[1847,1873]` | 未進 main ledger；原 prior `c5ecf8ad57a20aa0dfaeded2eee8811358b44a956cdf8a3e424500fdb821ccdc` 在 main 已接 alternate successor `d4307e798b30a89a8caa2dd97302fbd49eb19ce9a1e99a9ec1d9aa9eb77718f8`，重播會從舊節點分岔；舊 subject 的 NAV LOCK／fixture bytes 已 stale，不能轉移原 ACCEPT。 | branch `shepherd/pr-1541-linear-20261027`；`2e42aa0676bcb1280735eb6b4c7d163a1bfe3d33:config/raw-number-ratchet-dispositions.json`，`events[17]` |

唯讀還原完整三筆原事件（輸出 JSON，取 `events[15]`、`events[16]`、`events[17]`；不 checkout、不寫回 ledger）：

```sh
git show 2e42aa0676bcb1280735eb6b4c7d163a1bfe3d33:config/raw-number-ratchet-dispositions.json
```

原審查原文位於 immutable 物件 `2e42aa0676bcb1280735eb6b4c7d163a1bfe3d33:docs/reviews/2026-10-27-replacement-1541-asof-revalidation.md`，可用下列指令讀回；只作原 subject 的歷史簽字，不是現行 main 的核准：

```sh
git show 2e42aa0676bcb1280735eb6b4c7d163a1bfe3d33:docs/reviews/2026-10-27-replacement-1541-asof-revalidation.md
```

### #1572（原 #1540，功能承接 #1581）

原 branch：`shepherd/pr-1540-linear-20261027`；exact head：`ad879d9e2b9b4ad4c194bc1d236edde175e861e6`。功能承接 merge `90b60eec748af7f0a49f4ec60ce1697e4d205061` 已是基準 main 的 ancestor。

| Original eventId                                                   | Original subjectManifestHash                                                                                                                                                                             | 不重播的理由                                                                                                                                                                                                                                                                               | Immutable 還原位置                                                                                                                              |
| ------------------------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------- |
| `a871954fee2a59d5630a36387dceeebc821718672c20b28efb4a1635ce0df9d4` | `988594724f3242807d4f99b19c6f08744c4231ee74cf53d273af894f8fc6d1ba`；censusId `9d2aaf6339edc83772895b733d54ac30900e25c486a02fd94707f183ea405828`；target `src/lib/asOfPresentation.js` span `[1763,1789]` | 未進 main ledger；原 prior `5472868cc80776b9d24f984b022dbf88825e61f71497834a14edb3c4dc025408` 在 main 已接 alternate successor `3611964977dcc35cdbe76d2e778c2081944108a1c84b8ae82c4bb4561a900173`，重播會從舊節點分岔；舊 subject 的 NAV LOCK／fixture bytes 已 stale，不能轉移原 ACCEPT。 | branch `shepherd/pr-1540-linear-20261027`；`ad879d9e2b9b4ad4c194bc1d236edde175e861e6:config/raw-number-ratchet-dispositions.json`，`events[15]` |
| `8abea193479887929cae2b30d766d3e160edc5cd34dd1a44b6736d6923d3c405` | `40aac4fe889e625e93e2a72cbbfb6d530e8af6bc66d4e84ca6871d2782eac5da`；censusId `a2586c95e2c19d54d29b9724c02287f9f2072dbe257155b8c50a9744d8a0b6dd`；target `src/lib/asOfPresentation.js` span `[1806,1832]` | 未進 main ledger；原 prior `63084e8a271c4c144fa17c63cf483d84b0d33af80d38e9ad2a276ac86b942012` 在 main 已接 alternate successor `121d7db2c7e5d7b672455a44d0975bbee947fa49b9617eb0b3c81bd9d3b1e827`，重播會從舊節點分岔；舊 subject 的 NAV LOCK／fixture bytes 已 stale，不能轉移原 ACCEPT。 | branch `shepherd/pr-1540-linear-20261027`；`ad879d9e2b9b4ad4c194bc1d236edde175e861e6:config/raw-number-ratchet-dispositions.json`，`events[16]` |
| `88c4c07d33373b44075ae0ebffe5944a27f9df658d5859b14bbe5c824fbbae8d` | `a1bc329271b661d7f6abba520fabcb410aea9fb40e84c60b68cb879750c503e7`；censusId `b11eb37e8410fa6b66fae867d7f85a9084790347d55d704db2877eedca3e50a6`；target `src/lib/asOfPresentation.js` span `[1847,1873]` | 未進 main ledger；原 prior `c5ecf8ad57a20aa0dfaeded2eee8811358b44a956cdf8a3e424500fdb821ccdc` 在 main 已接 alternate successor `d4307e798b30a89a8caa2dd97302fbd49eb19ce9a1e99a9ec1d9aa9eb77718f8`，重播會從舊節點分岔；舊 subject 的 NAV LOCK／fixture bytes 已 stale，不能轉移原 ACCEPT。 | branch `shepherd/pr-1540-linear-20261027`；`ad879d9e2b9b4ad4c194bc1d236edde175e861e6:config/raw-number-ratchet-dispositions.json`，`events[17]` |

唯讀還原完整三筆原事件（輸出 JSON，取 `events[15]`、`events[16]`、`events[17]`；不 checkout、不寫回 ledger）：

```sh
git show ad879d9e2b9b4ad4c194bc1d236edde175e861e6:config/raw-number-ratchet-dispositions.json
```

原審查原文位於 immutable 物件 `ad879d9e2b9b4ad4c194bc1d236edde175e861e6:docs/reviews/2026-10-27-replacement-1540-asof-revalidation.md`，可用下列指令讀回；只作原 subject 的歷史簽字，不是現行 main 的核准：

```sh
git show ad879d9e2b9b4ad4c194bc1d236edde175e861e6:docs/reviews/2026-10-27-replacement-1540-asof-revalidation.md
```

## 保全與驗收界線

本次只披露九筆原事件，完整保留基準 main 的 `config/raw-number-ratchet-dispositions.json` bytes，不追加或改寫事件，不搬原 branch 的 review／產品檔，也不復原過時 NAV。九筆即使 censusId 與 main 事件相同，仍各自是獨立歷史；功能承接與相同 census 不能替代逐 ID 披露。

原 review 的 ACCEPT 僅限各自原 subject；本文件不把歷史簽字綁到新 subject、不產生 revalidate 或 cross_model_review。此 docs PR 的 local static、Claude 窄審與 exact-head CI 各依本輪收據判定，文件存在不代表已合入 main，也不代表 #1570–#1572 已可關閉。
