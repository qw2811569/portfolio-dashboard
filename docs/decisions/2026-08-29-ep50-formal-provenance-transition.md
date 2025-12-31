# EP50 誰先表態 A3 正式來源過渡：只補 provenance，不改名單

- 日期：2026-08-29
- 狀態：approved；只限 EP50 的 non-selection provenance grandfather
- Self-Media-Commit: `9a630caf40c7c59cab1cb36cf5d074d6a5a528ec`
- 觀察窗開始：2026-08-31(Mon)

## 結論

EP50 的正式選股維持 A3 `a3-sector-first-r1-2026-08-23`，第一象限空榜；第二象限為精材（3374）、玉晶光（3406）；第三象限為大中（6435）、沛亨（6291）；第四象限為穎崴（6515）、信驊（5274）。本決議只補上歷史 policy ledger 遺漏的 producer source SHA，讓既有 A3 artifact 可由 current gate 誠實驗收。

本決議**不授權**改 selection policy、改 roster、補第一象限股票、發布圖卡、回寫 EP48，或把 post-result 資訊倒灌進事前名單。`published-calls.json` 仍是 `published_at: null`，URL 與 version 皆空。

## 為何需要過渡

歷史 producer commit `c6f05b11ce0125c08b59bef054b8de6cf1933f7d` 已產出完整 A3 scan、first pass、preflight、finalization 與人讀版，但當時 policy ledger 沒有 `producer:scan_biaotai.py` source SHA。current gate 正確地 fail-closed，不能因 roster 看起來一致就自行補值，也不能改寫舊 ledger。

後續錯誤 commit `97c3e34` 又在 A3 freeze 後靜默重跑 A2，把空的第一象限改成神達／復盛應用，並把固定四象限誤寫成研究角色。這次修復已刪除 episode-root `biaotai-editorial-override.json`，改由正式 ranking carrier 決定 lane，並要求所有 formal episode 都必須有 `biaotai-scan.md` 的 policy／roster exact projection；不能再靠刪檔或殘留研究 projection 繞過正式來源鏈。

## Replay 的真實邊界

historical selection snapshot 是 `e590f1b1866c7e4c91fc124351ce13b0cdeb26efd628860da6bb9bc4f9176e92`，current-scanner replay 是 `85a674155b79db5a34d096756bd3a1c11a49b2d95cb4345c4cc4f2480376eedc`。兩者**不是 byte-identical**；六個 canonical components 中，只有 `sector_context_sha256` 從 `1867391d5c807036a0c654af85a3672e4eab3dd49737f009c76c9cbaf57e93a3` 變成 `8c16e8bbbbb4058afcf79c373acb790238ba019ea58d7ade34e8127b7ee8f577`。

差異來自 scanner 規則演進：歷史版本使用 `raw R<=+2% or excess>+5pp`，current 版本使用 `raw event-aware R<=+3% or excess>+5pp`。神達（3706）當週報酬 +2.333%：歷史版本未觸發；current 版本讓它進入候選後，再因 2026-08-25(Tue) daily accumulation 與產業確認未通過而剔除。因此兩代得到相同的 final roster，但中間理由不同。可核准的 claim 只有 `exact_roster_match`，不得宣稱 exact artifact reproduction。

## 雙模型簽核與驗證

Claude Round 5 與 Codex R5 都以 current bytes 驗證 A3 artifact identity、replay relation、六檔 roster 與 non-authorization boundary，`correctness`、`regression-safety`、`audience-comprehension` 各為 10.0/10。兩份 review 各有且只有一個 structured witness，並由下方 attestation 的 SHA-256 exact bind。

流程測試已驗證：若把 formal `biaotai-scan.md` 守衛窄回 EP50-only，非 EP50 的 EP46 mutation 會立即轉紅；若移除 authorization、policy、canonical replay 或反 override 守衛，各自對應的 mutation 也會轉紅。這代表防線綁在規則本身，不是只對 EP50 現況寫死一個綠燈。

## 兩個 repo 的原子邊界

Podcast 內容住在獨立 `jcv-self-media` repo，outer repo 明確忽略 `docs/self-media/`，也不使用 gitlink，因此單一 Git commit 無法同時包含圖卡與本決議。這次以精確 commit pair 封存：先由 self-media commit `9a630caf40c7c59cab1cb36cf5d074d6a5a528ec` 固定圖卡、artifacts、review、override deletion 與 gates，再由 outer decision commit 固定本決議與該 SHA。任何驗收必須在這兩個 exact commits 的組合 checkout 上進行，不能把 working-tree 檔案存在當完成證據。

`check-biaotai-card-disclosure.mjs` 的 live canonical decision 位於 outer repo；它已接 aggregate 與 release preflight，但 standalone self-media checkout 結構上讀不到 outer authority。本輪不複製第二份 decision 形成雙權威，也不把必紅的 live step 硬接進 nested CI。若未來要讓 standalone CI 完整驗證，需另立 governance decision，把 canonical authority 搬到單一可攜位置，不能直接複製。

<!-- prettier-ignore-start -->
<!-- ep50-formal-provenance-transition:begin -->
transition_contract: ep50-formal-provenance-transition-v1
episode: EP50
revision: 1
previous_record_sha256: NONE
decision: approved
transition_kind: non_selection_provenance_grandfather
scope: EP50-only
reason_code: legacy_ledger_missing_producer_source_sha
approved_at: 2026-08-29T20:45:24+08:00
observation_starts_on: 2026-08-31
approval_precedes_observation: true
authorization_selection_change: false
authorization_roster_change: false
authorization_publication: false
selection_policy_version: a3-sector-first-r1-2026-08-23
selection_policy_sha256: 06d1f33bd761c854af6c5febac93d8a9b881f6bf9744ddbd05e2a39528f38e83
historical_producer_git_commit: c6f05b11ce0125c08b59bef054b8de6cf1933f7d
historical_producer_source_path: podcast/tools/scan_biaotai.py
historical_producer_scanner_sha256: 2bc56bc4d0abdb5f290981f9000a64cd8b600510235bf9cc97034b535a17a22f
artifact_biaotai_scan_sha256: 29db988c7d87b39fdbfe941234c75761308cd56bbcee3962e80457cbe5626574
artifact_selection_first_pass_sha256: 95307223ce73a6d5ac13950dbd253cb0cdaf5829b80725e76c00ba2237b3e9d1
artifact_selection_preflight_sha256: fe75efab76bc4884af517b30a1f81251bf1e29bbc9a642fe5fb68daa1939c40b
artifact_selection_finalization_sha256: 1cc56d912e37c9baea10f5000b08b4b18f0e99f2793d3e9e28ada1b0606858a5
ledger_revision: 4
ledger_run_id: 81267cf1fc858fd46f0f78538043c8d629f6e39b8fd81dccf455ba8877cbcd10
ledger_row_sha256: b242b33601d8dadf84613d67661fbed3f9148148b1fe41c3a5c35476084143cc
ledger_missing_input_hash_key: producer:scan_biaotai.py
historical_selection_snapshot_sha256: e590f1b1866c7e4c91fc124351ce13b0cdeb26efd628860da6bb9bc4f9176e92
historical_sector_context_sha256: 1867391d5c807036a0c654af85a3672e4eab3dd49737f009c76c9cbaf57e93a3
roster_q1: EMPTY
roster_q2: 3374,3406
roster_q3: 6435,6291
roster_q4: 6515,5274
replay_performed_at: 2026-08-29T18:52:09+08:00
replay_data_as_of: 2026-08-28
replay_source_manifest_contract: source-url-sha256-v1
replay_source_count: 89
replay_source_manifest_sha256: e12072078e807941ccb1f364b17854719827bc58c32d183614eae295e6b23ab6
replay_scanner_source_sha256: 4556a29a3da64d882e3fcc16179895e15a15cd43e47051041d22024ab950a26f
replay_selection_policy_version: a3-sector-first-r1-2026-08-23
replay_selection_policy_sha256: 06d1f33bd761c854af6c5febac93d8a9b881f6bf9744ddbd05e2a39528f38e83
replay_selection_snapshot_sha256: 85a674155b79db5a34d096756bd3a1c11a49b2d95cb4345c4cc4f2480376eedc
replay_sector_context_sha256: 8c16e8bbbbb4058afcf79c373acb790238ba019ea58d7ade34e8127b7ee8f577
replay_snapshot_relation: only_sector_context_differs_roster_exact
replay_snapshot_difference_component: sector_context_sha256
replay_snapshot_difference_reason_code: historical_scanner_normal_week_gate_2pct_to_event_aware_3pct
replay_outcome: exact_roster_match
replay_roster_q1: EMPTY
replay_roster_q2: 3374,3406
replay_roster_q3: 6435,6291
replay_roster_q4: 6515,5274
claude_scope: exact_a3_artifact_identity
claude_decision: APPROVE
claude_source: reviews/claude-ep50-biaotai-recovery-r2-2026-08-29.md
claude_source_sha256: d4b50c77ae5481ede0cdb2e23eb04f1c1b1840a56a2089b12b2890031b93bc0c
codex_scope: ep50_non_selection_transition
codex_decision: APPROVE
codex_source: reviews/codex-ep50-biaotai-recovery-r5-2026-08-29.md
codex_source_sha256: bcfbaea5c0d8deada69cd4bedd120097c3e8d0aad07fa734c56e61973ead2786
<!-- ep50-formal-provenance-transition:end -->
<!-- prettier-ignore-end -->
