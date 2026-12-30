/**
 * Storage keyspace registry — #1119 A0（手寫宣告；不是從程式觀察值產生的）。
 *
 * 契約
 * - 每一個 STORAGE_(PRIMARY|SHADOW_READ|SHADOW_WRITE)_<envPrefix> keyspace 一列。
 *   `check:storage-keyspace-registry`（verify:local:static）把這份宣告跟三種來源比：
 *   AST 掃到的建構點／env 名稱、env 洗乾淨的子程序裡真程式碼回報的有效 policy、
 *   以及 `api/__diag/storage.js` 的實際輸出。任何一邊對不上就紅。
 * - 期望值只能手改這個檔。gate 沒有 --update／--write 模式；觀察值不准回寫進來
 *   （自動維護的 pin 等於沒有 pin）。本檔不 import 任何東西。
 *
 * 欄位
 * - factory：hybrid | singleton | prefix | append-log | tracked-stocks。
 * - sites：gate 要在原始碼裡找到的建構點。`table` 表示 envPrefix 來自該模組的表
 *   （runtime import 核對集合）；`customResolver` 表示沒有 envPrefix、自帶 resolver。
 *   hybrid 的 table site 另外要寫：`callee`（建構呼叫的 callee 原文）、`argText`（envPrefix／
 *   keyspaceId 引數的原文，AST 逐字比對，不接受任意 expression）、`construct`（子程序經
 *   factory 既有的注入 seam 擷取真正傳給 factory 的參數，逐列對本列 envPrefix／keyspaceId／
 *   construction 比對；只看建構參數，不代表 native backend 或 writer 語意）、`projection`
 *   （argText 的 binding 必須是 `const <binding> = <init>` 這個對 deep-frozen 表的直接投影，
 *   函式內只准以 `<binding>.<field>` 讀取；`selector` 必須是唯一的 module-level local
 *   FunctionDeclaration，其他同名 binding／assignment 保守拒絕；子程序在 unset 與
 *   explicit-gcs 兩格各擷取一次）。
 * - observe：子程序怎麼觀察「未設 env 時的有效 primary」。
 * - construction：只有 hybrid 有；呼叫端沒傳的欄位寫 null（＝吃 factory 預設：
 *   authoritySource 'local'、promoteOnFallback true、fallback 'vercel'）。非 hybrid 整欄 null。
 * - diag.knownMismatch：`<情境>:<欄位>`，diag 與 store 實際值不同、已知的誤報（F6）。
 *   集合要精確相等——多一個、少一個都紅；A2 修 diag 時一起清空。
 * - roles[].contract：create-only | cas | append-cas | lww。
 * - roles[].runtimeGuard.status（A0 詞彙）：
 *     pending       需要 CAS／create-only，但 per-method runtime guard 尚未在 1119-B 落地。
 *                   必附 finding（為什麼沒有）或 guardPresent（已有 guard＋witness，但逐 method
 *                   覆蓋未證）。
 *     not-required  lww 角色。
 *   `enforced` 在 A0 一律禁用（拆法 (b)：宣告與 guard／mutation 同 PR，留給 1119-B）。
 * - bypassOf：同一個 object key 上、不帶版本的普通寫入口（目前都 0 呼叫者，只登記不刪；
 *   刪除另案＋跨模型複審，鐵律 17）。
 *
 * A0 的保證範圍與已知限制（#1119 FIX3 限縮；gate 的成功訊息與註解不得宣稱比這段更強）
 *   本 PR 正式限縮 A0 保證。它是可信 repo 的登記／一致性檢查，不是通用 JavaScript 值流驗證
 *   或 sandbox。來源限 gate 明列的 roots、.js/.jsx/.mjs/.cjs 與排除表；factory provenance 依
 *   明列的字面 import/export、具名 require 及 U1–U7 alias／namespace／default 等 AST 規則辨識。
 *   在這個來源與語法模型成立的前提下，建構點必須登記，且依 AST 規則取得的
 *   envPrefix／authoritySource 實參表示或值必須符合 registry。已辨識 FB 的未支援
 *   producer／用途拒絕；無法區分的相關同名 binding 拒絕。這不表示所有未支援來源都會被辨識。
 *
 *   table projection 另核 AST 文字／結構與 deep-freeze；runtime 只觀察 canonical/shadow ×
 *   unset/explicit-gcs 四格。F1.1／N11 把 registry 指定 selector 鎖定為唯一 module-level
 *   local FunctionDeclaration，並 scope-unaware 地拒絕 parameter／destructuring／nested
 *   declaration／assignment。普通 property key 與 reference 不算 binding；這不證明任意
 *   callback、options、分支或環境下的語意。
 *
 *   F2.3／N8–N9：createRequire 結果或 require 改名，再搭配計算路徑與 factory member，可能
 *   沒有 loader／factory provenance 而漏過；既有四個 createRequire 建立點是外部 SDK／parser
 *   用途，但不構成任意新增 loader 的安全證明。現有 REVIEWED_DYNAMIC_LOADS 只核人工批准的
 *   身分與次數，不證明 target、用途或 module evaluation 副作用沒變。
 *
 *   N13：名字層級分類及歧義拒絕可誤拒不同 lexical scope 的合法同名程式；沒有 scope-aware
 *   精度保證。N14：Node 有效的 query/hash specifier 未必受支援，可能被拒絕。N15：存在的
 *   無副檔名 facade 被當 non-js，可能中斷 consumer 的 factory provenance；不能因 consumer
 *   位於掃描 roots 就宣稱來源已完整追蹤。掃描外／整檔排除與 on-demand exports-only 來源
 *   不構成完整建構盤點保證。
 *
 *   這些限制也可能由非惡意修改觸發。列入 follow-up（issue #1459）是接受殘留風險，不是已修復
 *   或證明零可達。A0 不證明 writer 完整性、per-method guards、native CAS/create-only、
 *   正式 env 或部署就緒；1119-B 另案。
 *
 * 分工：A0＝本檔＋gate；A2＝#1373 合併後讓 diag 讀本檔、清空 knownMismatch；
 * 1119-B＝writer guard＋enforcing 列＋契約 gate 同 PR（合併前需正式機唯讀確認 env）。
 * Finding 代號（F1–F10）見 issue #1119 已簽字盤點。
 */

export const ROLE_CONTRACTS = Object.freeze(['create-only', 'cas', 'append-cas', 'lww'])
export const CAS_CONTRACTS = Object.freeze(['create-only', 'cas', 'append-cas'])
export const A0_GUARD_STATUSES = Object.freeze(['pending', 'not-required'])

const lww = (role, writers, extra = {}) => ({
  role,
  contract: 'lww',
  writers,
  runtimeGuard: { status: 'not-required' },
  ...extra,
})

// The singleton CAS guard: snapshot-generation.js:91-97 passes requireNativeCas, and
// singleton-store.js:764-772 throws CAS_UNSUPPORTED on a non-gcs primary.
const singletonNativeCasGuard = (writer, witnessFile) => ({
  guard: 'api/_lib/singleton-store.js#writeToStoreIfVersion',
  checks: 'requireNativeCas',
  invokedFrom: [
    { fn: 'api/_lib/snapshot-generation.js#writeSnapshotIfNotStale', via: 'requireNativeCas' },
    { fn: writer, via: 'writeSnapshotIfNotStale' },
  ],
  witness: {
    file: witnessFile,
    testName:
      'A1 fail-closed: a GUARDED publish on the non-GCS (vercel) default primary throws instead of a silent unconditional write',
  },
})

const NO_DIAG_MISMATCH = Object.freeze([])
// F6: diag:49/61 reports `vercel` for every unset prefix except three; these stores
// fall back to gcs, so all three diag scenarios report the wrong primary.
const GCS_FALLBACK_DIAG_MISMATCH = Object.freeze([
  'unset:primary',
  'last-success-shadow:primary',
  'last-success-legacy:primary',
])
// F6: last-success reads shared STORAGE_SHADOW_*_OPS_LAST_SUCCESS and the legacy
// STORAGE_PRIMARY_OPS_LAST_SUCCESS (last-success-store.js:164-231); diag reads
// per-row PUBLIC/PRIVATE shadow keys and ignores the legacy mode.
const LAST_SUCCESS_DIAG_MISMATCH = Object.freeze([
  'last-success-shadow:shadowRead',
  'last-success-shadow:shadowWrite',
  'last-success-legacy:primary',
  'last-success-legacy:shadowRead',
  'last-success-legacy:shadowWrite',
])

const APPEND_LOG_TABLE = Object.freeze({
  module: 'api/_lib/append-log-store.js',
  export: 'APPEND_LOG_KEYSPACES',
})
const HPI_TABLE = Object.freeze({
  module: 'api/_lib/holdings-price-index-store.js',
  export: 'HPI_KEYSPACES',
})

const appendLogRow = (envPrefix, keyspaceId) => ({
  envPrefix,
  keyspaceId,
  factory: 'append-log',
  // append-log-store.js:23-42 APPEND_LOG_KEYSPACES; resolver :170-189
  definedIn: 'api/_lib/append-log-store.js',
  sites: [{ file: 'api/_lib/append-log-store.js', factory: 'append-log', table: APPEND_LOG_TABLE }],
  observe: {
    kind: 'mode-fn',
    module: 'api/_lib/append-log-store.js',
    export: 'getAppendLogStorageMode',
    args: [keyspaceId],
  },
  construction: null,
  effectivePrimaryDefault: 'vercel',
  envAliases: [],
  // #1373 changes these rows' explicit-env semantics; only the unset scenario is compared.
  diag: { listed: true, knownMismatch: NO_DIAG_MISMATCH },
  roles: [
    {
      role: 'month-log',
      contract: 'append-cas',
      writers: ['api/_lib/append-log-store.js#appendLogLine'],
      runtimeGuard: {
        status: 'pending',
        finding: 'F4: policy 接受 local，但 getBackend:349-351 只分 gcs／其他，local 實際寫 V',
        blockedBy: '#1373',
      },
    },
  ],
  findings: ['F4'],
})

const hpiRow = (envPrefix, keyspaceId, mode) => ({
  envPrefix,
  keyspaceId,
  factory: 'hybrid',
  // holdings-price-index-store.js:36-47 HPI_KEYSPACES; factory :1071-1103（envPrefix 來自表）
  definedIn: 'api/_lib/holdings-price-index-store.js',
  sites: [
    {
      file: 'api/_lib/holdings-price-index-store.js',
      factory: 'hybrid',
      function: 'createHoldingsPriceIndexStore',
      table: HPI_TABLE,
      callee: 'createHybridStoreImpl',
      argText: { envPrefix: 'keyspace.envPrefix', keyspaceId: 'keyspace.keyspaceId' },
      // FIX2: `keyspace` must be this direct projection of the frozen table, read only as keyspace.<field>
      projection: {
        binding: 'keyspace',
        init: 'HPI_KEYSPACES[assertMode(mode)]',
        selector: 'assertMode',
      },
      // the factory's own `createHybridStoreImpl` option; the probe passes a capturing spy
      construct: {
        module: 'api/_lib/holdings-price-index-store.js',
        export: 'createHoldingsPriceIndexStore',
        args: [mode],
        seamOption: 'createHybridStoreImpl',
      },
    },
  ],
  observe: {
    kind: 'hybrid-factory',
    module: 'api/_lib/holdings-price-index-store.js',
    export: 'createHoldingsPriceIndexStore',
    args: [mode],
  },
  // :1095-1100 literal remote / false / gcs
  construction: {
    authoritySource: 'remote',
    promoteOnFallback: false,
    storagePolicyFallback: 'gcs',
  },
  effectivePrimaryDefault: 'gcs',
  envAliases: [],
  diag: { listed: false, knownMismatch: NO_DIAG_MISMATCH },
  roles: ['create-only-records', 'head', 'plan'].map((role) => ({
    role,
    contract: role === 'create-only-records' ? 'create-only' : 'cas',
    writers: [
      `api/_lib/holdings-price-index-store.js#${
        role === 'create-only-records' ? 'createOnly' : role === 'head' ? 'writeHead' : 'casPlan'
      }`,
    ],
    runtimeGuard: {
      status: 'pending',
      // getStore :1107-1121 refuses a non-gcs effective primary per call
      guardPresent: {
        guard: 'api/_lib/holdings-price-index-store.js#getStore',
        checks: 'resolveStoragePolicy',
        invokedFrom: [
          { fn: 'api/_lib/holdings-price-index-store.js#createOnly' },
          { fn: 'api/_lib/holdings-price-index-store.js#writeHead' },
          { fn: 'api/_lib/holdings-price-index-store.js#casPlan' },
        ],
        witness: {
          file: 'tests/api/_lib/holdings-price-index-store.test.js',
          testName:
            'refuses a non-remote authority and any configured primary other than gcs, at construction and at call time',
        },
      },
    },
  })),
  findings: ['F5'],
})

export const STORAGE_KEYSPACES = Object.freeze([
  // ---------------------------------------------------------------- hybrid
  {
    envPrefix: 'ANALYSIS_HISTORY',
    keyspaceId: 'analysis_history',
    factory: 'hybrid',
    // analysis-history-store.js:86-97; consts :7-8
    definedIn: 'api/_lib/analysis-history-store.js',
    sites: [{ file: 'api/_lib/analysis-history-store.js', factory: 'hybrid' }],
    observe: {
      kind: 'hybrid-store',
      module: 'api/_lib/analysis-history-store.js',
      export: 'analysisHistoryStore',
    },
    construction: {
      authoritySource: 'remote',
      promoteOnFallback: true,
      storagePolicyFallback: 'gcs',
    },
    effectivePrimaryDefault: 'gcs',
    envAliases: [],
    diag: { listed: true, knownMismatch: GCS_FALLBACK_DIAG_MISMATCH },
    roles: [
      {
        role: 'index',
        contract: 'cas',
        // :155-160; callers analysis-history.js:310,433,566,654,739
        writers: ['api/_lib/analysis-history-store.js#writeAnalysisHistoryIndexIfVersion'],
        runtimeGuard: {
          status: 'pending',
          finding:
            'F3: 無 per-call guard；explicit local＝機內 lock＋local token，跨 process 不保證（2026-06-05 decision 接受單 writer）',
        },
      },
      // :135-141 plain write of the same index key; 0 callers (派工初稿未列，A0 新登記)
      lww('index-plain-write', ['api/_lib/analysis-history-store.js#writeAnalysisHistoryIndex'], {
        bypassOf: 'index',
      }),
      lww('records', ['api/_lib/analysis-history-store.js#writeAnalysisHistoryRecord']),
    ],
    findings: ['F3', 'F6'],
  },
  {
    envPrefix: 'BENCHMARK_SNAPSHOTS',
    keyspaceId: 'snapshot.benchmark',
    factory: 'hybrid',
    // benchmark-snapshot-store.js:62-74; consts :9-10
    definedIn: 'api/_lib/benchmark-snapshot-store.js',
    sites: [{ file: 'api/_lib/benchmark-snapshot-store.js', factory: 'hybrid' }],
    observe: {
      kind: 'hybrid-store',
      module: 'api/_lib/benchmark-snapshot-store.js',
      export: 'benchmarkSnapshotStore',
    },
    construction: {
      authoritySource: 'remote',
      promoteOnFallback: true,
      storagePolicyFallback: 'gcs',
    },
    effectivePrimaryDefault: 'gcs',
    envAliases: [],
    diag: { listed: true, knownMismatch: GCS_FALLBACK_DIAG_MISMATCH },
    roles: [
      {
        role: 'price-return-lane',
        contract: 'cas',
        // benchmark-price-return-writer.js:228-232 inline primary check, CAS :289
        writers: ['api/_lib/benchmark-price-return-writer.js#writeBenchmarkSnapshotCas'],
        runtimeGuard: {
          status: 'pending',
          guardPresent: {
            guard: 'api/_lib/benchmark-price-return-writer.js#writeBenchmarkSnapshotCas',
            checks: 'resolveStoragePolicy',
            invokedFrom: [],
            witness: {
              file: 'tests/api/benchmark-price-return-writer.test.js',
              testName: 'primary not GCS → not written',
            },
          },
        },
      },
      // benchmark-snapshot-store.js:80-82 and benchmark-snapshots.js:599-603 write the
      // same `getBenchmarkSnapshotStoreKey(date)` object without a version; 0 callers.
      lww(
        'snapshot-plain-write',
        [
          'api/_lib/benchmark-snapshot-store.js#writeBenchmarkSnapshotStore',
          'api/_lib/benchmark-snapshots.js#writeBenchmarkSnapshot',
        ],
        { bypassOf: 'price-return-lane' }
      ),
    ],
    findings: ['F6'],
  },
  {
    envPrefix: 'BENCHMARK_VERIFY',
    keyspaceId: 'snapshot.benchmark-verify',
    factory: 'hybrid',
    // benchmark-verify-store.js:34-46
    definedIn: 'api/_lib/benchmark-verify-store.js',
    sites: [{ file: 'api/_lib/benchmark-verify-store.js', factory: 'hybrid' }],
    observe: {
      kind: 'hybrid-store',
      module: 'api/_lib/benchmark-verify-store.js',
      export: 'benchmarkVerifyStore',
    },
    construction: {
      authoritySource: 'remote',
      promoteOnFallback: true,
      storagePolicyFallback: 'gcs',
    },
    effectivePrimaryDefault: 'gcs',
    envAliases: [],
    diag: { listed: false, knownMismatch: NO_DIAG_MISMATCH },
    roles: [
      {
        role: 'verdict-state',
        contract: 'cas',
        // verify-benchmark-price-return.mjs:94-110 CAS＋readback; guard :370-376
        writers: ['scripts/verify-benchmark-price-return.mjs#casWriteAndReadBack'],
        runtimeGuard: {
          status: 'pending',
          guardPresent: {
            guard: 'scripts/verify-benchmark-price-return.mjs#runBenchmarkLaneVerification',
            checks: 'resolveStoragePolicy',
            invokedFrom: [
              {
                fn: 'scripts/verify-benchmark-price-return.mjs#runBenchmarkLaneVerification',
                via: 'casWriteAndReadBack',
              },
            ],
            witness: {
              file: 'tests/scripts/verify-benchmark-price-return.test.js',
              testName: 'refuses to run against a non-GCS primary',
            },
          },
        },
      },
    ],
    findings: ['F5'],
  },
  {
    envPrefix: 'BRAIN',
    keyspaceId: 'brain',
    factory: 'hybrid',
    // brain-store.js:66-77; consts :14,17
    definedIn: 'api/_lib/brain-store.js',
    sites: [{ file: 'api/_lib/brain-store.js', factory: 'hybrid' }],
    observe: { kind: 'hybrid-store', module: 'api/_lib/brain-store.js', export: 'brainStore' },
    construction: {
      authoritySource: 'remote',
      promoteOnFallback: true,
      storagePolicyFallback: 'gcs',
    },
    effectivePrimaryDefault: 'gcs',
    envAliases: [],
    diag: { listed: true, knownMismatch: GCS_FALLBACK_DIAG_MISMATCH },
    roles: [
      lww('strategy-brain', [
        'api/_lib/brain-store.js#writeBrain',
        'api/_lib/brain-store.js#writeBrainObject',
      ]),
      lww('prewrite-backup', ['api/_lib/brain-store.js#backupPersistentStateBeforeWrite']),
    ],
    findings: ['F6'],
  },
  {
    envPrefix: 'CHIPS_SNAPSHOT',
    keyspaceId: 'chips.daily_snapshot',
    factory: 'hybrid',
    // chips-snapshot-store.js:73-89; consts :15-16
    definedIn: 'api/_lib/chips-snapshot-store.js',
    sites: [{ file: 'api/_lib/chips-snapshot-store.js', factory: 'hybrid' }],
    observe: {
      kind: 'hybrid-store',
      module: 'api/_lib/chips-snapshot-store.js',
      export: 'chipsSnapshotStore',
    },
    construction: {
      authoritySource: 'remote',
      promoteOnFallback: true,
      storagePolicyFallback: 'gcs',
    },
    effectivePrimaryDefault: 'gcs',
    envAliases: [],
    diag: { listed: false, knownMismatch: NO_DIAG_MISMATCH },
    roles: [
      {
        role: 'snapshot',
        contract: 'cas',
        // :261-272; callers :287 writeChipsSnapshotCas, :347, :379, api/chips-overview.js:651
        writers: ['api/_lib/chips-snapshot-store.js#writeChipsSnapshotIfVersion'],
        runtimeGuard: {
          status: 'pending',
          finding: 'F3 類：無 per-call guard；non-gcs override 走機內 lock＋local token CAS',
        },
      },
      // :234-236 plain write of the same snapshot key; 0 callers
      lww('snapshot-plain-write', ['api/_lib/chips-snapshot-store.js#writeChipsSnapshot'], {
        bypassOf: 'snapshot',
      }),
    ],
    findings: ['F3', 'F6'],
  },
  {
    envPrefix: 'CLOSE_PRICE',
    keyspaceId: 'close_price.daily',
    factory: 'hybrid',
    // close-price-store.js:421-433; consts :130-131
    definedIn: 'api/_lib/close-price-store.js',
    sites: [{ file: 'api/_lib/close-price-store.js', factory: 'hybrid' }],
    observe: {
      kind: 'hybrid-store',
      module: 'api/_lib/close-price-store.js',
      export: 'closePriceStore',
    },
    construction: {
      authoritySource: 'remote',
      promoteOnFallback: true,
      storagePolicyFallback: 'gcs',
    },
    effectivePrimaryDefault: 'gcs',
    envAliases: [],
    diag: { listed: true, knownMismatch: GCS_FALLBACK_DIAG_MISMATCH },
    roles: [
      {
        role: 'sealed-daily',
        contract: 'create-only',
        // :477-478 → assertClosePriceSealPolicy :581-588 (#1342)
        writers: ['api/_lib/close-price-store.js#writeClosePricesCreateOnly'],
        runtimeGuard: {
          status: 'pending',
          guardPresent: {
            guard: 'api/_lib/close-price-store.js#assertClosePriceSealPolicy',
            checks: 'resolveStoragePolicy',
            invokedFrom: [{ fn: 'api/_lib/close-price-store.js#writeClosePricesCreateOnly' }],
            witness: {
              file: 'tests/api/_lib/close-price-store.test.js',
              testName: 'refuses a create-only seal under %s before writing any backend',
            },
          },
        },
      },
      {
        role: 'supersession',
        contract: 'create-only',
        // :543-544 → :581
        writers: ['api/_lib/close-price-store.js#writeClosePriceSupersession'],
        runtimeGuard: {
          status: 'pending',
          guardPresent: {
            guard: 'api/_lib/close-price-store.js#assertClosePriceSealPolicy',
            checks: 'resolveStoragePolicy',
            invokedFrom: [{ fn: 'api/_lib/close-price-store.js#writeClosePriceSupersession' }],
            witness: {
              file: 'tests/api/_lib/close-price-store.test.js',
              testName: 'refuses a supersession under a local primary without writing',
            },
          },
        },
      },
      // :459-460 plain write of the sealed daily key; 0 callers
      lww('daily-plain-write', ['api/_lib/close-price-store.js#writeClosePrices'], {
        bypassOf: 'sealed-daily',
      }),
    ],
    findings: ['F1', 'F6'],
  },
  {
    envPrefix: 'CORPORATE_ACTION_MANIFESTS',
    keyspaceId: 'corporate_action_manifests',
    factory: 'hybrid',
    // corporate-action-manifests-store.js:252-275 (injected createHybridStoreImpl)
    definedIn: 'api/_lib/corporate-action-manifests-store.js',
    sites: [{ file: 'api/_lib/corporate-action-manifests-store.js', factory: 'hybrid' }],
    observe: {
      kind: 'hybrid-factory',
      module: 'api/_lib/corporate-action-manifests-store.js',
      export: 'createCorporateActionManifestsStore',
      args: [],
    },
    construction: {
      authoritySource: 'remote',
      promoteOnFallback: false,
      storagePolicyFallback: 'gcs',
    },
    effectivePrimaryDefault: 'gcs',
    envAliases: [],
    diag: { listed: true, knownMismatch: NO_DIAG_MISMATCH },
    roles: [
      ['raw-object', 'create-only', 'putRawObject'],
      ['manifest-version', 'create-only', 'publishManifest'],
      ['head', 'cas', 'publishManifest'],
    ].map(([role, contract, writer]) => ({
      role,
      contract,
      writers: [`api/_lib/corporate-action-manifests-store.js#${writer}`],
      runtimeGuard: {
        status: 'pending',
        // getStore :279-285 refuses a non-gcs effective primary per call
        guardPresent: {
          guard: 'api/_lib/corporate-action-manifests-store.js#getStore',
          checks: 'resolveStoragePolicy',
          invokedFrom: [{ fn: `api/_lib/corporate-action-manifests-store.js#${writer}` }],
          witness: {
            file: 'tests/api/_lib/corporate-action-manifests-store.test.js',
            testName:
              'refuses a non-remote store at construction and a non-gcs effective primary per operation',
          },
        },
      },
    })),
    findings: ['F5'],
  },
  {
    envPrefix: 'CORPORATE_ACTION_PREANNOUNCEMENTS',
    keyspaceId: 'corporate_action_preannouncements',
    factory: 'hybrid',
    // corporate-action-preannouncements-store.js:195-218 (injected createHybridStoreImpl)
    definedIn: 'api/_lib/corporate-action-preannouncements-store.js',
    sites: [{ file: 'api/_lib/corporate-action-preannouncements-store.js', factory: 'hybrid' }],
    observe: {
      kind: 'hybrid-factory',
      module: 'api/_lib/corporate-action-preannouncements-store.js',
      export: 'createCorporateActionPreannouncementsStore',
      args: [],
    },
    construction: {
      authoritySource: 'remote',
      promoteOnFallback: false,
      storagePolicyFallback: 'gcs',
    },
    effectivePrimaryDefault: 'gcs',
    envAliases: [],
    diag: { listed: true, knownMismatch: NO_DIAG_MISMATCH },
    roles: [
      ['capture', 'create-only', 'putCapture'],
      ['capture-index', 'cas', 'appendCaptureIndexEntry'],
    ].map(([role, contract, writer]) => ({
      role,
      contract,
      writers: [`api/_lib/corporate-action-preannouncements-store.js#${writer}`],
      runtimeGuard: {
        status: 'pending',
        // getStore :222-228
        guardPresent: {
          guard: 'api/_lib/corporate-action-preannouncements-store.js#getStore',
          checks: 'resolveStoragePolicy',
          invokedFrom: [{ fn: `api/_lib/corporate-action-preannouncements-store.js#${writer}` }],
          witness: {
            file: 'tests/api/_lib/corporate-action-preannouncements-store.test.js',
            testName: 'refuses anything but remote authority on a gcs primary',
          },
        },
      },
    })),
    findings: ['F5'],
  },
  {
    envPrefix: 'FINMIND_HEALTH',
    keyspaceId: 'finmind.health',
    factory: 'hybrid',
    // finmind-health-store.js:33-44; const :7（沒傳 fallback → vercel）
    definedIn: 'api/_lib/finmind-health-store.js',
    sites: [{ file: 'api/_lib/finmind-health-store.js', factory: 'hybrid' }],
    observe: {
      kind: 'hybrid-store',
      module: 'api/_lib/finmind-health-store.js',
      export: 'finmindHealthStore',
    },
    construction: {
      authoritySource: 'remote',
      promoteOnFallback: true,
      storagePolicyFallback: null,
    },
    effectivePrimaryDefault: 'vercel',
    envAliases: [],
    diag: { listed: false, knownMismatch: NO_DIAG_MISMATCH },
    roles: [lww('health-markers', ['api/_lib/finmind-health-store.js#writeFinMindHealth'])],
    findings: ['F6'],
  },
  {
    envPrefix: 'HOLDINGS_EVIDENCE',
    keyspaceId: 'holdings_evidence',
    factory: 'hybrid',
    // holdings-evidence-store.js:272-300 (injected createHybridStoreImpl)
    definedIn: 'api/_lib/holdings-evidence-store.js',
    sites: [{ file: 'api/_lib/holdings-evidence-store.js', factory: 'hybrid' }],
    observe: {
      kind: 'hybrid-factory',
      module: 'api/_lib/holdings-evidence-store.js',
      export: 'createHoldingsEvidenceStore',
      args: [],
    },
    construction: {
      authoritySource: 'remote',
      promoteOnFallback: false,
      storagePolicyFallback: 'gcs',
    },
    effectivePrimaryDefault: 'gcs',
    envAliases: [],
    diag: { listed: true, knownMismatch: NO_DIAG_MISMATCH },
    roles: [
      ['evidence', 'sealHoldingsEvidence'],
      ['supersession', 'writeHoldingsEvidenceSupersession'],
    ].map(([role, writer]) => ({
      role,
      contract: 'create-only',
      writers: [`api/_lib/holdings-evidence-store.js#${writer}`],
      runtimeGuard: {
        status: 'pending',
        // getStore :305-309 → assertRemotePolicy :317-326
        guardPresent: {
          guard: 'api/_lib/holdings-evidence-store.js#assertRemotePolicy',
          checks: 'resolveStoragePolicy',
          invokedFrom: [
            { fn: 'api/_lib/holdings-evidence-store.js#getStore' },
            { fn: `api/_lib/holdings-evidence-store.js#${writer}`, via: 'getStore' },
          ],
          witness: {
            file: 'tests/api/_lib/holdings-evidence-store.test.js',
            testName:
              'seal / read / supersession read / supersession write refuse a per-call override to %s and touch no backend',
          },
        },
      },
    })),
    findings: ['F5'],
  },
  hpiRow('HOLDINGS_PRICE_INDEX', 'holdings_price_index', 'canonical'),
  hpiRow('HOLDINGS_PRICE_INDEX_SHADOW', 'holdings_price_index_shadow', 'shadow'),
  {
    envPrefix: 'PORTFOLIO_EVENTS',
    keyspaceId: 'portfolio_events',
    factory: 'hybrid',
    // brain-store.js:79-90; consts :15,18
    definedIn: 'api/_lib/brain-store.js',
    sites: [{ file: 'api/_lib/brain-store.js', factory: 'hybrid' }],
    observe: {
      kind: 'hybrid-store',
      module: 'api/_lib/brain-store.js',
      export: 'portfolioEventsStore',
    },
    construction: {
      authoritySource: 'remote',
      promoteOnFallback: false,
      storagePolicyFallback: 'gcs',
    },
    effectivePrimaryDefault: 'gcs',
    envAliases: [],
    diag: { listed: true, knownMismatch: GCS_FALLBACK_DIAG_MISMATCH },
    roles: [
      // api/brain.js:639 save-events → writeBrainObject(LEGACY_EVENTS_KEY)
      lww('events', ['api/_lib/brain-store.js#writeBrainObject']),
      lww('prewrite-backup', ['api/_lib/brain-store.js#backupPersistentStateBeforeWrite']),
    ],
    findings: ['F5', 'F6'],
  },
  {
    envPrefix: 'PORTFOLIO_HOLDINGS',
    keyspaceId: 'portfolio_holdings',
    factory: 'hybrid',
    // brain-store.js:92-103; consts :16,19
    definedIn: 'api/_lib/brain-store.js',
    sites: [{ file: 'api/_lib/brain-store.js', factory: 'hybrid' }],
    observe: {
      kind: 'hybrid-store',
      module: 'api/_lib/brain-store.js',
      export: 'portfolioHoldingsStore',
    },
    construction: {
      authoritySource: 'remote',
      promoteOnFallback: false,
      storagePolicyFallback: 'gcs',
    },
    effectivePrimaryDefault: 'gcs',
    envAliases: [],
    diag: { listed: true, knownMismatch: GCS_FALLBACK_DIAG_MISMATCH },
    roles: [
      {
        role: 'holdings',
        contract: 'cas',
        // brain-store.js:154-161; sole caller api/brain.js:679 (no options → env is the
        // only policy input, so an env-only guard covers today's path; a future caller
        // passing storagePolicyOverride is not covered → 1119-B)
        writers: ['api/_lib/brain-store.js#writePortfolioHoldingsIfVersion'],
        runtimeGuard: {
          status: 'pending',
          guardPresent: {
            guard: 'api/brain.js#assertHoldingsRemoteAuthorityConfigured',
            checks: 'isHoldingsRemoteAuthorityMisconfigured',
            invokedFrom: [{ fn: 'api/brain.js#handler' }],
            witness: {
              file: 'tests/api/brain-handler-storage-contract.test.js',
              testName:
                'returns 503 before previous read when holdings remote authority primary is misconfigured',
            },
          },
        },
      },
      lww('holdings-backup', ['api/_lib/brain-store.js#backupHoldingsBeforeWrite']),
      // brain-store.js:150-151 dispatches by key: LEGACY_HOLDINGS_KEY would plain-write the
      // CAS object. Only caller api/brain.js:639 passes LEGACY_EVENTS_KEY.
      lww('legacy-key-plain-write', ['api/_lib/brain-store.js#writeBrainObject'], {
        bypassOf: 'holdings',
      }),
    ],
    findings: ['F5', 'F6'],
  },
  {
    envPrefix: 'PORTFOLIO_LISTS',
    keyspaceId: 'portfolio_lists',
    factory: 'hybrid',
    definedIn: 'api/_lib/portfolio-lists-store.js',
    sites: [{ file: 'api/_lib/portfolio-lists-store.js', factory: 'hybrid' }],
    observe: {
      kind: 'hybrid-store',
      module: 'api/_lib/portfolio-lists-store.js',
      export: 'portfolioListsStore',
    },
    construction: {
      authoritySource: 'remote',
      promoteOnFallback: false,
      storagePolicyFallback: 'gcs',
    },
    effectivePrimaryDefault: 'gcs',
    envAliases: [],
    diag: { listed: false, knownMismatch: NO_DIAG_MISMATCH },
    roles: [
      {
        role: 'lists',
        contract: 'cas',
        writers: ['api/_lib/portfolio-lists-store.js#writePortfolioListsIfVersion'],
        runtimeGuard: {
          status: 'pending',
          finding:
            'F3 類：無 per-call guard；PD_STORAGE_LOCAL_ONLY=1 走機內 lock＋local token CAS，GCS primary 走原生 generation CAS',
        },
      },
      lww('backups', ['api/_lib/portfolio-lists-store.js#writePortfolioListsBackup']),
    ],
    findings: ['F3', 'F5'],
  },
  {
    envPrefix: 'PORTFOLIO_SNAPSHOTS',
    keyspaceId: 'portfolio.snapshots',
    factory: 'hybrid',
    // portfolio-snapshots-store.js:67-78; consts :8-9
    definedIn: 'api/_lib/portfolio-snapshots-store.js',
    sites: [{ file: 'api/_lib/portfolio-snapshots-store.js', factory: 'hybrid' }],
    observe: {
      kind: 'hybrid-store',
      module: 'api/_lib/portfolio-snapshots-store.js',
      export: 'portfolioSnapshotsStore',
    },
    construction: {
      authoritySource: 'remote',
      promoteOnFallback: true,
      storagePolicyFallback: 'gcs',
    },
    effectivePrimaryDefault: 'gcs',
    envAliases: [],
    diag: { listed: true, knownMismatch: GCS_FALLBACK_DIAG_MISMATCH },
    roles: [
      lww('daily-snapshot', ['api/_lib/portfolio-snapshots-store.js#writePortfolioSnapshotStore']),
    ],
    findings: ['F6'],
  },
  {
    envPrefix: 'RESEARCH',
    keyspaceId: 'research',
    factory: 'hybrid',
    // research-store.js:100-110; const :9（沒傳 fallback → vercel）
    definedIn: 'api/_lib/research-store.js',
    sites: [{ file: 'api/_lib/research-store.js', factory: 'hybrid' }],
    observe: {
      kind: 'hybrid-store',
      module: 'api/_lib/research-store.js',
      export: 'researchStore',
    },
    construction: {
      authoritySource: 'remote',
      promoteOnFallback: true,
      storagePolicyFallback: null,
    },
    effectivePrimaryDefault: 'vercel',
    envAliases: [],
    diag: { listed: true, knownMismatch: NO_DIAG_MISMATCH },
    roles: [
      {
        role: 'index',
        contract: 'cas',
        // :128-129; rebuild :170 (#1346 F7) and upsert :188 both go through it
        writers: ['api/_lib/research-store.js#writeResearchIndexIfVersion'],
        runtimeGuard: {
          status: 'pending',
          finding:
            'F2／F3: 無 per-call guard；未設 env＝V，remote CAS 直接 throw；explicit local＝機內 CAS',
        },
      },
      // :120-121 plain write of the index key; 0 callers
      lww('index-plain-write', ['api/_lib/research-store.js#writeResearchIndex'], {
        bypassOf: 'index',
      }),
      {
        role: 'shared-immutable-packet',
        contract: 'create-only',
        // shared-research.js:387-403 read → hash check → plain write when absent
        writers: ['api/_lib/shared-research.js#publishSharedResearchPacket'],
        runtimeGuard: {
          status: 'pending',
          finding: 'F8: immutable 需求由 read→普通 write 實作，不是 storage create-only',
        },
      },
      {
        role: 'shared-latest',
        contract: 'cas',
        // shared-research.js:427 writeIfVersion
        writers: ['api/_lib/shared-research.js#publishSharedResearchPacket'],
        runtimeGuard: {
          status: 'pending',
          finding: 'F2: 無 per-call guard；未設 env＝V 時 CAS throw',
        },
      },
      // :209-235 generic key writer; callers api/research.js:958,1043,1361 write report keys
      lww('reports-proposals-artifacts', [
        'api/_lib/research-store.js#writeResearchObject',
        'api/_lib/research-store.js#writeResearchArtifact',
        'api/_lib/research-store.js#writeBrainProposal',
      ]),
    ],
    findings: ['F2', 'F3', 'F7', 'F8'],
  },
  {
    envPrefix: 'SILENT_DROP_LOG',
    keyspaceId: 'silent_drop_log',
    factory: 'hybrid',
    // silentDropLog.js:28-38; const :8（沒傳 fallback → vercel）
    definedIn: 'api/_lib/silentDropLog.js',
    sites: [{ file: 'api/_lib/silentDropLog.js', factory: 'hybrid' }],
    observe: {
      kind: 'hybrid-store',
      module: 'api/_lib/silentDropLog.js',
      export: 'silentDropStore',
    },
    construction: {
      authoritySource: 'remote',
      promoteOnFallback: true,
      storagePolicyFallback: null,
    },
    effectivePrimaryDefault: 'vercel',
    envAliases: [],
    diag: { listed: false, knownMismatch: NO_DIAG_MISMATCH },
    roles: [
      {
        role: 'month-log',
        contract: 'cas',
        // :194-230 read month → trim → writeIfVersion :210
        writers: ['api/_lib/silentDropLog.js#appendSilentDropLog'],
        runtimeGuard: {
          status: 'pending',
          finding: 'F2: 無 per-call guard；未設 env＝V 時 CAS throw',
        },
      },
    ],
    findings: ['F2', 'F6'],
  },
  {
    envPrefix: 'SILENT_DROP_MUTE',
    keyspaceId: 'silent_drop_mute',
    factory: 'hybrid',
    // silent-drop-mute-store.js:30-40; const :10（沒傳 fallback → vercel）
    definedIn: 'api/_lib/silent-drop-mute-store.js',
    sites: [{ file: 'api/_lib/silent-drop-mute-store.js', factory: 'hybrid' }],
    observe: {
      kind: 'hybrid-store',
      module: 'api/_lib/silent-drop-mute-store.js',
      export: 'silentDropMuteStore',
    },
    construction: {
      authoritySource: 'remote',
      promoteOnFallback: true,
      storagePolicyFallback: null,
    },
    effectivePrimaryDefault: 'vercel',
    envAliases: [],
    diag: { listed: false, knownMismatch: NO_DIAG_MISMATCH },
    roles: [
      {
        role: 'mute-list',
        contract: 'cas',
        // :219-229; an injected store without writeIfVersion falls back to plain write :228
        writers: ['api/_lib/silent-drop-mute-store.js#writeMutePayload'],
        runtimeGuard: {
          status: 'pending',
          finding: 'F2: 無 per-call guard；注入的 store 沒有 CAS 時退普通 write',
        },
      },
    ],
    findings: ['F2', 'F6'],
  },
  {
    envPrefix: 'TDCC_CACHE',
    keyspaceId: 'tdcc.large_holder_cache',
    factory: 'hybrid',
    // tdcc-cache-store.js:33-45; const :7（沒傳 fallback → vercel）
    definedIn: 'api/_lib/tdcc-cache-store.js',
    sites: [{ file: 'api/_lib/tdcc-cache-store.js', factory: 'hybrid' }],
    observe: {
      kind: 'hybrid-store',
      module: 'api/_lib/tdcc-cache-store.js',
      export: 'tdccCacheStore',
    },
    construction: {
      authoritySource: 'remote',
      promoteOnFallback: true,
      storagePolicyFallback: null,
    },
    effectivePrimaryDefault: 'vercel',
    envAliases: [],
    diag: { listed: false, knownMismatch: NO_DIAG_MISMATCH },
    roles: [lww('snapshot-cache', ['api/_lib/tdcc-cache-store.js#writeTdccLargeHolderCache'])],
    findings: ['F6'],
  },
  {
    envPrefix: 'TELEMETRY',
    keyspaceId: 'telemetry',
    factory: 'hybrid',
    // telemetry-store.js:24-34; const :7（沒傳 fallback → vercel）
    definedIn: 'api/_lib/telemetry-store.js',
    sites: [{ file: 'api/_lib/telemetry-store.js', factory: 'hybrid' }],
    observe: {
      kind: 'hybrid-store',
      module: 'api/_lib/telemetry-store.js',
      export: 'telemetryStore',
    },
    construction: {
      authoritySource: 'remote',
      promoteOnFallback: true,
      storagePolicyFallback: null,
    },
    effectivePrimaryDefault: 'vercel',
    envAliases: [],
    diag: { listed: true, knownMismatch: NO_DIAG_MISMATCH },
    roles: [
      {
        role: 'event-array',
        contract: 'cas',
        // :52-60; caller api/telemetry.js:519
        writers: ['api/_lib/telemetry-store.js#writeTelemetryIfVersion'],
        runtimeGuard: {
          status: 'pending',
          finding: 'F2／F3: 無 per-call guard；未設 env＝V 時 CAS throw；explicit local＝機內 CAS',
        },
      },
      // :48-49 plain write of the same key; 0 callers
      lww('event-array-plain-write', ['api/_lib/telemetry-store.js#writeTelemetry'], {
        bypassOf: 'event-array',
      }),
    ],
    findings: ['F2', 'F3'],
  },
  {
    envPrefix: 'TRADE_UNDO_OPS',
    keyspaceId: 'trade_undo_ops',
    factory: 'hybrid',
    definedIn: 'api/_lib/trade-undo-ops-store.js',
    sites: [{ file: 'api/_lib/trade-undo-ops-store.js', factory: 'hybrid' }],
    observe: {
      kind: 'hybrid-store',
      module: 'api/_lib/trade-undo-ops-store.js',
      export: 'tradeUndoOpsStore',
    },
    construction: {
      authoritySource: 'remote',
      promoteOnFallback: false,
      storagePolicyFallback: 'gcs',
    },
    effectivePrimaryDefault: 'gcs',
    envAliases: [],
    diag: { listed: false, knownMismatch: NO_DIAG_MISMATCH },
    roles: [
      {
        role: 'active-op',
        contract: 'cas',
        writers: ['api/_lib/trade-undo-ops-store.js#writeActiveUndoOpIfVersion'],
        runtimeGuard: {
          status: 'pending',
          finding:
            'F3 類：無 per-call guard；PD_STORAGE_LOCAL_ONLY=1 走機內 lock＋local token CAS，GCS primary 走原生 generation CAS',
        },
      },
      lww('op-records', ['api/_lib/trade-undo-ops-store.js#writeUndoOpRecord']),
    ],
    findings: ['F3', 'F5'],
  },
  // ------------------------------------------------------------- singleton
  {
    envPrefix: 'ANALYST_REPORTS',
    keyspaceId: 'report.analyst_reports',
    factory: 'singleton',
    // analyst-reports-store.js:18-29
    definedIn: 'api/_lib/analyst-reports-store.js',
    sites: [{ file: 'api/_lib/analyst-reports-store.js', factory: 'singleton' }],
    observe: {
      kind: 'injected-backend',
      module: 'api/_lib/analyst-reports-store.js',
      export: 'analystReportsStore',
      params: { code: '2330' },
    },
    construction: null,
    effectivePrimaryDefault: 'vercel',
    envAliases: [],
    diag: { listed: true, knownMismatch: NO_DIAG_MISMATCH },
    roles: [
      {
        role: 'snapshot',
        contract: 'cas',
        // :35-38 → snapshot-generation.js writeSnapshotIfNotStale; guardStale:false reset = LWW
        writers: ['api/_lib/analyst-reports-store.js#writeAnalystReportsSnapshot'],
        runtimeGuard: {
          status: 'pending',
          guardPresent: singletonNativeCasGuard(
            'api/_lib/analyst-reports-store.js#writeAnalystReportsSnapshot',
            'tests/api/analyst-reports-store.test.js'
          ),
        },
      },
    ],
    findings: ['F2'],
  },
  {
    envPrefix: 'DAILY_EVENTS',
    keyspaceId: 'event.daily_events',
    factory: 'singleton',
    // daily-events-store.js:5-16
    definedIn: 'api/_lib/daily-events-store.js',
    sites: [{ file: 'api/_lib/daily-events-store.js', factory: 'singleton' }],
    observe: {
      kind: 'injected-backend',
      module: 'api/_lib/daily-events-store.js',
      export: 'dailyEventsStore',
      params: {},
    },
    construction: null,
    effectivePrimaryDefault: 'vercel',
    envAliases: [],
    diag: { listed: true, knownMismatch: NO_DIAG_MISMATCH },
    roles: [lww('latest-snapshot', ['api/_lib/daily-events-store.js#writeDailyEventsSnapshot'])],
    findings: [],
  },
  {
    envPrefix: 'EX_RIGHTS',
    keyspaceId: 'event.ex_rights',
    factory: 'singleton',
    definedIn: 'api/_lib/ex-rights-store.js',
    sites: [{ file: 'api/_lib/ex-rights-store.js', factory: 'singleton' }],
    observe: {
      kind: 'injected-backend',
      module: 'api/_lib/ex-rights-store.js',
      export: 'exRightsStore',
      params: {},
    },
    construction: null,
    effectivePrimaryDefault: 'vercel',
    envAliases: [],
    diag: { listed: true, knownMismatch: NO_DIAG_MISMATCH },
    roles: [lww('latest-snapshot', ['api/_lib/ex-rights-store.js#writeExRightsSnapshot'])],
    findings: [],
  },
  {
    envPrefix: 'MORNING_NOTE',
    keyspaceId: 'snapshot.morning_note',
    factory: 'singleton',
    // morning-note-snapshot-store.js:20-36
    definedIn: 'api/_lib/morning-note-snapshot-store.js',
    sites: [{ file: 'api/_lib/morning-note-snapshot-store.js', factory: 'singleton' }],
    observe: {
      kind: 'injected-backend',
      module: 'api/_lib/morning-note-snapshot-store.js',
      export: 'morningNoteSnapshotStore',
      params: { date: '2026-01-05' },
    },
    construction: null,
    effectivePrimaryDefault: 'vercel',
    envAliases: [],
    diag: { listed: true, knownMismatch: NO_DIAG_MISMATCH },
    roles: [
      lww('daily-snapshot', [
        'api/_lib/morning-note-snapshot-store.js#writeMorningNoteSnapshotStore',
      ]),
    ],
    findings: [],
  },
  {
    envPrefix: 'NEWS_FEED',
    keyspaceId: 'news.feed',
    factory: 'singleton',
    // news-feed-store.js:6-17
    definedIn: 'api/_lib/news-feed-store.js',
    sites: [{ file: 'api/_lib/news-feed-store.js', factory: 'singleton' }],
    observe: {
      kind: 'injected-backend',
      module: 'api/_lib/news-feed-store.js',
      export: 'newsFeedStore',
      params: {},
    },
    construction: null,
    effectivePrimaryDefault: 'vercel',
    envAliases: [],
    diag: { listed: true, knownMismatch: NO_DIAG_MISMATCH },
    roles: [lww('latest-feed', ['api/_lib/news-feed-store.js#writeNewsFeed'])],
    findings: [],
  },
  {
    envPrefix: 'NEWS_FEED_COVERAGE',
    keyspaceId: 'news.feed.coverage',
    factory: 'singleton',
    // news-feed-store.js:19-30
    definedIn: 'api/_lib/news-feed-store.js',
    sites: [{ file: 'api/_lib/news-feed-store.js', factory: 'singleton' }],
    observe: {
      kind: 'injected-backend',
      module: 'api/_lib/news-feed-store.js',
      export: 'newsFeedCoverageStore',
      params: {},
    },
    construction: null,
    effectivePrimaryDefault: 'vercel',
    envAliases: [],
    diag: { listed: false, knownMismatch: NO_DIAG_MISMATCH },
    roles: [lww('coverage', ['api/_lib/news-feed-store.js#writeNewsFeedCoverage'])],
    findings: ['F6'],
  },
  ...[
    ['OPS_LAST_SUCCESS_PUBLIC', 'ops.last_success_public', 'public'],
    ['OPS_LAST_SUCCESS_PRIVATE', 'ops.last_success_private', 'private'],
  ].map(([envPrefix, keyspaceId, access]) => ({
    envPrefix,
    keyspaceId,
    factory: 'singleton',
    // last-success-store.js:164-231 custom resolver; store :233-239; helper :241-248
    definedIn: 'api/_lib/last-success-store.js',
    // one store (keyspaceId 'ops.last_success', :233-239) serves both rows by access
    sites: [
      {
        file: 'api/_lib/last-success-store.js',
        factory: 'singleton',
        customResolver: true,
        keyspaceId: 'ops.last_success',
      },
    ],
    observe: {
      kind: 'mode-fn',
      module: 'api/_lib/last-success-store.js',
      export: 'getLastSuccessStorageMode',
      args: [],
      pick: access,
    },
    construction: null,
    effectivePrimaryDefault: 'vercel',
    // :76 legacy primary; :216-229 shadow toggles shared by PUBLIC and PRIVATE
    envAliases: [
      'STORAGE_PRIMARY_OPS_LAST_SUCCESS',
      'STORAGE_SHADOW_READ_OPS_LAST_SUCCESS',
      'STORAGE_SHADOW_WRITE_OPS_LAST_SUCCESS',
    ],
    diag: { listed: true, knownMismatch: LAST_SUCCESS_DIAG_MISMATCH },
    roles: [lww('outcome-marker', ['api/_lib/last-success-store.js#writeLastSuccess'])],
    findings: ['F6'],
  })),
  {
    envPrefix: 'TARGET_PRICES',
    keyspaceId: 'target_prices.singleton',
    factory: 'singleton',
    // target-prices-store.js:16-28
    definedIn: 'api/_lib/target-prices-store.js',
    sites: [{ file: 'api/_lib/target-prices-store.js', factory: 'singleton' }],
    observe: {
      kind: 'injected-backend',
      module: 'api/_lib/target-prices-store.js',
      export: 'targetPricesStore',
      params: { code: '2330' },
    },
    construction: null,
    effectivePrimaryDefault: 'vercel',
    envAliases: [],
    diag: { listed: true, knownMismatch: NO_DIAG_MISMATCH },
    roles: [
      {
        role: 'snapshot',
        contract: 'cas',
        // :34-37 → writeSnapshotIfNotStale; guardStale:false reset = LWW
        writers: ['api/_lib/target-prices-store.js#writeTargetPriceSnapshot'],
        runtimeGuard: {
          status: 'pending',
          guardPresent: singletonNativeCasGuard(
            'api/_lib/target-prices-store.js#writeTargetPriceSnapshot',
            'tests/api/target-prices-store.test.js'
          ),
        },
      },
    ],
    findings: ['F2'],
  },
  {
    envPrefix: 'VALUATION',
    keyspaceId: 'valuation.singleton',
    factory: 'singleton',
    // valuation-store.js:15-27
    definedIn: 'api/_lib/valuation-store.js',
    sites: [{ file: 'api/_lib/valuation-store.js', factory: 'singleton' }],
    observe: {
      kind: 'injected-backend',
      module: 'api/_lib/valuation-store.js',
      export: 'valuationStore',
      params: { code: '2330' },
    },
    construction: null,
    effectivePrimaryDefault: 'vercel',
    envAliases: [],
    diag: { listed: true, knownMismatch: NO_DIAG_MISMATCH },
    roles: [lww('code-snapshot', ['api/_lib/valuation-store.js#writeValuationSnapshot'])],
    findings: [],
  },
  // ---------------------------------------------------------------- prefix
  {
    envPrefix: 'SNAPSHOT_BRAIN',
    keyspaceId: 'snapshot.brain',
    factory: 'prefix',
    // snapshot-brain-store.js:33-50
    definedIn: 'api/_lib/snapshot-brain-store.js',
    sites: [{ file: 'api/_lib/snapshot-brain-store.js', factory: 'prefix' }],
    observe: {
      kind: 'injected-backend',
      module: 'api/_lib/snapshot-brain-store.js',
      export: 'snapshotBrainStore',
      params: 'probe/2026-01-05.json',
    },
    construction: null,
    effectivePrimaryDefault: 'vercel',
    envAliases: [],
    diag: { listed: true, knownMismatch: NO_DIAG_MISMATCH },
    roles: [lww('dated-files', ['api/_lib/snapshot-brain-store.js#writeSnapshotBrainObject'])],
    findings: [],
  },
  {
    envPrefix: 'SNAPSHOT_PORTFOLIO_STATE',
    keyspaceId: 'snapshot.portfolio_state',
    factory: 'prefix',
    // snapshot-portfolio-state-store.js:45-62; second policy reader
    // api/cron/generate-daily-analysis.js:186-190 (module-private, not observed)
    definedIn: 'api/_lib/snapshot-portfolio-state-store.js',
    sites: [
      { file: 'api/_lib/snapshot-portfolio-state-store.js', factory: 'prefix' },
      {
        file: 'api/cron/generate-daily-analysis.js',
        factory: 'env-resolver',
        unobserved: 'module-private resolver（fallback 是 import 的 DEFAULT_PRIMARY_STORE）',
      },
    ],
    observe: {
      kind: 'injected-backend',
      module: 'api/_lib/snapshot-portfolio-state-store.js',
      export: 'snapshotPortfolioStateStore',
      params: 'probe/2026-01-05.json',
    },
    construction: null,
    effectivePrimaryDefault: 'vercel',
    envAliases: [],
    diag: { listed: true, knownMismatch: NO_DIAG_MISMATCH },
    roles: [
      lww('dated-files', [
        'api/_lib/snapshot-portfolio-state-store.js#writeSnapshotPortfolioStateObject',
      ]),
    ],
    findings: [],
  },
  {
    envPrefix: 'SNAPSHOT_RESEARCH',
    keyspaceId: 'snapshot.research',
    factory: 'prefix',
    // snapshot-research-store.js:35-52
    definedIn: 'api/_lib/snapshot-research-store.js',
    sites: [{ file: 'api/_lib/snapshot-research-store.js', factory: 'prefix' }],
    observe: {
      kind: 'injected-backend',
      module: 'api/_lib/snapshot-research-store.js',
      export: 'snapshotResearchStore',
      params: 'probe/2026-01-05.json',
    },
    construction: null,
    effectivePrimaryDefault: 'vercel',
    envAliases: [],
    diag: { listed: true, knownMismatch: NO_DIAG_MISMATCH },
    roles: [
      lww('dated-files', ['api/_lib/snapshot-research-store.js#writeSnapshotResearchObject']),
    ],
    findings: [],
  },
  // ------------------------------------------------------------ append-log
  appendLogRow('DAILY_SNAPSHOT_LOG', 'daily_snapshot_log'),
  appendLogRow('MORNING_NOTE_LOG', 'morning_note_log'),
  appendLogRow('RESTORE_REHEARSAL_LOG', 'restore_rehearsal_log'),
  // -------------------------------------------------------- tracked-stocks
  {
    envPrefix: 'PORTFOLIO_TRACKED_STOCKS',
    keyspaceId: 'portfolio.tracked-stocks',
    factory: 'tracked-stocks',
    // tracked-stocks-store.js:97-112 envStoragePolicy() reads env literally (no factory);
    // helper getTrackedStocksStorageMode :606-610
    definedIn: 'api/_lib/tracked-stocks-store.js',
    sites: [
      {
        file: 'api/_lib/tracked-stocks-store.js',
        factory: 'tracked-stocks',
        keyspaceConst: 'KEYSPACE',
      },
    ],
    observe: {
      kind: 'mode-fn',
      module: 'api/_lib/tracked-stocks-store.js',
      export: 'getTrackedStocksStorageMode',
      args: [],
    },
    construction: null,
    effectivePrimaryDefault: 'vercel',
    envAliases: [],
    diag: { listed: true, knownMismatch: NO_DIAG_MISMATCH },
    roles: [
      {
        role: 'universe',
        contract: 'cas',
        // :739; callers api/tracked-stocks.js handler, api/_lib/tracked-stocks.js:936,
        // scripts/sync-tracking-universe.mjs:325
        writers: ['api/_lib/tracked-stocks-store.js#writeTrackedStocksIfVersion'],
        runtimeGuard: {
          status: 'pending',
          finding: 'F3: local 是無 lock 的 read-compare-write（:545-557），不是 native CAS',
        },
      },
    ],
    findings: ['F3'],
  },
])

/**
 * Places that assemble a STORAGE_* env name from a value the file does not pin
 * (G2). Keyed by file + enclosing function; `count` is the number of such sites
 * in that function. A new one, a vanished one or a count change turns the gate red.
 */
export const REVIEWED_DYNAMIC_ENV_SITES = Object.freeze([
  {
    // :1083 read, :1088 error message — envPrefix from HPI_KEYSPACES
    file: 'api/_lib/holdings-price-index-store.js',
    function: 'createHoldingsPriceIndexStore',
    count: 2,
    covers: ['HOLDINGS_PRICE_INDEX', 'HOLDINGS_PRICE_INDEX_SHADOW'],
  },
  {
    // :84 — keyspace table :22-41
    file: 'scripts/migrate-append-log-to-gcs.mjs',
    function: 'isShadowWriteEnabled',
    count: 1,
    covers: ['DAILY_SNAPSHOT_LOG', 'MORNING_NOTE_LOG', 'RESTORE_REHEARSAL_LOG'],
  },
  {
    // :95 error message
    file: 'scripts/migrate-append-log-to-gcs.mjs',
    function: 'assertShadowWriteForCurrentMonth',
    count: 1,
    covers: ['DAILY_SNAPSHOT_LOG', 'MORNING_NOTE_LOG', 'RESTORE_REHEARSAL_LOG'],
  },
  {
    // :285 error message
    file: 'scripts/migrate-append-log-to-gcs.mjs',
    function: 'migrateItem',
    count: 1,
    covers: ['DAILY_SNAPSHOT_LOG', 'MORNING_NOTE_LOG', 'RESTORE_REHEARSAL_LOG'],
  },
  {
    // :144 — keyspace table :26-72
    file: 'scripts/migrate-hybrid-keyspace-to-gcs.mjs',
    function: 'isShadowWriteEnabled',
    count: 1,
    covers: ['ANALYSIS_HISTORY', 'BRAIN', 'PORTFOLIO_SNAPSHOTS', 'RESEARCH', 'TELEMETRY'],
  },
  {
    // :154 error message
    file: 'scripts/migrate-hybrid-keyspace-to-gcs.mjs',
    function: 'assertShadowWriteEnabled',
    count: 1,
    covers: ['ANALYSIS_HISTORY', 'BRAIN', 'PORTFOLIO_SNAPSHOTS', 'RESEARCH', 'TELEMETRY'],
  },
  {
    // :114 — keyspace table :22-45
    file: 'scripts/migrate-prefix-keyspace-to-gcs.mjs',
    function: 'isShadowWriteEnabled',
    count: 1,
    covers: ['SNAPSHOT_BRAIN', 'SNAPSHOT_PORTFOLIO_STATE', 'SNAPSHOT_RESEARCH'],
  },
  {
    // :123 error message
    file: 'scripts/migrate-prefix-keyspace-to-gcs.mjs',
    function: 'assertShadowWriteEnabled',
    count: 1,
    covers: ['SNAPSHOT_BRAIN', 'SNAPSHOT_PORTFOLIO_STATE', 'SNAPSHOT_RESEARCH'],
  },
  {
    // derives STORAGE_PRIMARY_<envPrefix> from STORAGE_KEYSPACES
    file: 'scripts/check-storage-env-names.mjs',
    function: 'toPrimaryEnvName',
    count: 1,
    covers: STORAGE_KEYSPACES.map((row) => row.envPrefix),
  },
])
