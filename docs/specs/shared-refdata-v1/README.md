# 步驟 0 v1.1 離線樣本

這是契約例證，**不是 runtime release，也不是六個獨立事件或完整 coverage**。六筆 sample 中，缺值與減資來自同一事件。所有原件從既有合法封存取得，本輪無網頁重抓、FinMind、publisher 或 consumer 變更。

- `raw-index.json`：每份原 bytes 的官方 exact URL、定位、原封存位置、bytes 與 SHA256；raw-index 的 sha256/bytes 指存放 gzip，bodySha256/bodyBytes 才是原始 HTTP body；契約分別命名 storedSha256/storedBytes 與 bodySha256/bodyBytes。所有 body 以 gzip 保存，另列 body SHA／bytes；六份以 Python 3.12 `gzip.compress(body, compresslevel=9, mtime=0)` 增加 gzip 外層，TPEx profile 保留原封存壓縮物不重壓，不改解壓 bytes。原件保留日期原格式與價格欄，未作新行情發布。
- `samples.json`：六筆可離線對照的預期語意；`sample:*` ID 未配號，不能直接匯入正式 securities。
- `p1-calendar-reproduction.{md,json}`：fresh origin/main 的 P0；storage 是明示 synthetic presence，市場判定及 server gate 為 AST 精確擷取原始碼後執行的副本。

| 樣本              | 日期            | 原件定位／應保留的未知                                                                                                                                                                          |
| ----------------- | --------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 颱風休市          | 2026-10-23(Fri) | 證交所網路資訊商店首頁彈窗（evidenceClass=twse-eshop-notice），SHA `0bff0055acf7fcd115ef48542b6a6c11dbc845612141f4f389480ba0bdcc3b85`；TPEx 無此批官方原件，維持 unknown                        |
| 8908 TPEx→TWSE    | 2026-10-16(Fri) | TWSE 最近上市公司 code=8908、備註櫃轉市，SHA `5bacd57581159fef5c2f4d61509b54b133db2aa12e397b33732ca3705348c67b`；不授 IPO 豁免                                                                  |
| 2249 掛牌首日身分 | 2026-10-22(Thu) | TPEx profile `SecuritiesCompanyCode=2249/DateOfListing=20261022`；decompressed SHA `72143d444ddb8483d03e27f2f4f72e44ebcb52ad7967895bb8edee36fc364662`；不是公司跨市場歷史起點或漲跌限制豁免證明 |
| 1773 權息         | 2025-06-13(Fri) | TWSE TWT49U summary＋Detail；同日現金／股數事實分開，不直接推總報酬                                                                                                                             |
| 2363 減資         | 2024-07-29(Mon) | TWTAUU 恢復買賣日＋TWTAVUDetail；停止買賣日與恢復日不互換，換股率不當價格因子                                                                                                                   |
| 2363 缺值         | 2024-07-29(Mon) | 同一 summary `除權參考價='--'`→null／official_placeholder_unspecified；不造 0、不推無事件                                                                                                       |

P1 權息／減資封存取得證據沿 [原 MANIFEST](../../../tests/fixtures/corporate-actions/twse/MANIFEST.md)（本 PR base 3da9aa49），原始取得時間在那份 MANIFEST，本次複製時間不取代它。P4 closure 僅 acquiredOn、未有可信精確取得時刻；listing raw 的取得時間不由 mtime／壓縮檔名推得；缺精確 deadline evidence 時必維持 pending-for-deadline，不倒填。本批不宣稱擁有當日新聞雙證、雙市場臨時公告或 P4 本地 admission。

raw-index 已由兩輪逐項核對既有官方 raw／P1 MANIFEST，下面以獨立固定 SHA pin 凍結這一版完整 provenance（含時間、params、URL、locator、evidenceClass 與壓縮政策）；修改任一欄即退件，不能由被驗 raw-index 自供新 pin。合法修訂需重新比對原封存證據、審查並改 Git 版 pin；不是通用 provenance validator（留待步驟 1）。

在 repo root 執行下列離線檢查（不需安裝、不使用網路）：

```bash
python3 - <<'PY'
import pathlib, json, hashlib, gzip, datetime
root = pathlib.Path('docs/specs/shared-refdata-v1')
# Immutable reviewed step-0 provenance pin; never derive this value from the input.
assert hashlib.sha256((root/'raw-index.json').read_bytes()).hexdigest() == '6dfff336d04a8c112ed3c23ac41d1c0673b676a17f72e016efc8d582d49bd7b6'
index = json.loads((root/'raw-index.json').read_text())
by_path = {r['path']: r for r in index['sources']}
assert len(by_path) == 7
bodies = {}
for item in index['sources']:
    stored = (root/item['path']).read_bytes()
    assert len(stored) == item['bytes']
    assert hashlib.sha256(stored).hexdigest() == item['sha256']
    body = gzip.decompress(stored)
    assert len(body) == item['bodyBytes']
    assert hashlib.sha256(body).hexdigest() == item['bodySha256']
    assert item['acquiredAt'] is None or datetime.datetime.fromisoformat(item['acquiredAt']).tzinfo
    assert item['acquisitionEvidence']['kind'] in {'archived-manifest-row','archive-date-only','unknown'}
    kind = item['acquisitionEvidence']['kind']
    assert (item['acquiredAt'] is not None) == (kind == 'archived-manifest-row')
    if kind == 'archive-date-only':
        assert datetime.date.fromisoformat(item['acquisitionEvidence']['acquiredOn']).strftime('%Y-%m-%d(%a)') == item['acquisitionEvidence']['acquiredOnLabel']
    bodies[item['path']] = body
sample_document = json.loads((root/'samples.json').read_text())
assert set(sample_document) == {'schema','mode','samples'}
assert sample_document['schema'] == 'tw-refdata-step0-samples/v1'
assert sample_document['mode'] == 'OFFLINE_ONLY_NOT_A_RELEASE'
samples = sample_document['samples']
by_id = {s['sampleId']: s for s in samples}
assert len(samples) == len(by_id) == 6
for sample in samples:
    expected_keys = {'sampleId','eventFamily','date','code','scope','proposedSecurityId','rawRefs','expected'}
    if sample['sampleId'] not in {'emergency-closure','missing-ex-right-reference'}: expected_keys.add('comparisonExceptions')
    assert set(sample) == expected_keys
    date, day = sample['date'].split('(')
    assert datetime.date.fromisoformat(date).strftime('%a') + ')' == day
    for ref in sample['rawRefs']:
        assert set(ref) == {'path','sha256','bodySha256','officialUrl','locator'}
        source = by_path[ref['path']]
        assert all(ref[k] == source[k] for k in ['sha256','bodySha256','officialUrl','locator'])
def doc(name):
    return json.loads(bodies['raw/'+name+'.gz'])
def row_for(data, key, code):
    return next(r for r in data['data'] if str(r[data['fields'].index(key)]).strip() == code)
closure = bodies['raw/twse-emergency-20261023.html.gz'].decode('utf-8')
assert '115.10.23颱風假休市公告' in closure and '臺灣證券交易所' in closure
transfer = doc('twse-newlisting-20261022.json')
tr = row_for(transfer, '公司代號', '8908')
assert tr[transfer['fields'].index('股票上市買賣日期')] == '115.10.16'
remark = tr[transfer['fields'].index('備註')]
assert remark == '櫃轉市'
profiles = doc('tpex-profile-20261024.json')
listing = next(r for r in profiles if r['SecuritiesCompanyCode']=='2249')
assert listing['DateOfListing'] == '20261022'
dividend = doc('twt49u-2025-06.json')
dr = row_for(dividend, '股票代號', '1773')
assert dr[0] == '114年06月13日'
detail = doc('twt49u-detail-1773-2025-06-13.json')
assert detail['data'][0][0].strip() == '1773'
blank_field = '(增資配股) 除權'
blank = detail['data'][0][detail['fields'].index(blank_field)]
assert blank == '' and detail['data'][0][4] == '200 股'
reduction = doc('twtauu-2024.json')
rr = row_for(reduction, '股票代號', '2363')
assert rr[0] == '113/07/29'
missing_field = '除權參考價'
missing = rr[reduction['fields'].index(missing_field)]
assert missing == '--'
reduction_detail = doc('twtavu-detail-2363-2024-07-29.json')
assert reduction_detail['data'][0][0].strip() == '2363'
assert reduction_detail['data'][0][reduction_detail['fields'].index('停止買賣日期：')] == '113/07/19'
# Policy text is explicit; event labels and witnesses below come from the pinned official rows.
oracles = {
 'emergency-closure': ('session','2026-10-23(Fri)',None,'TWSE',['twse-emergency-20261023.html'],dict(TWSE='confirmed_closed',TPEx='unknown',reason='single-market archived official closure; not dual-market complete')),
 'transfer-8908': ('market_transfer','2026-10-16(Fri)','8908','TWSE',['twse-newlisting-20261022.json'],dict(fromMarket='TPEx',toMarket='TWSE',remark=remark,comparisonException='not_granted_by_transfer')),
 'listing-2249': ('listing','2026-10-22(Thu)','2249','TPEx',['tpex-profile-20261024.json'],dict(fromMarket='unknown',toMarket='TPEx',DateOfListing=listing['DateOfListing'],sourceDate=listing['Date'],status='membership_and_listing_date_evidence_only',comparisonException='pending_official_rule_and_local_admission')),
 'rights-dividend-1773': ('cash_and_stock_dividend','2025-06-13(Fri)','1773','TWSE',['twt49u-2025-06.json','twt49u-detail-1773-2025-06-13.json'],dict(status='combined_event',quantityBasis='stock dividend per thousand; not a price factor',rawSummaryLabel=dr[dividend['fields'].index('權/息')],normalizedValues='step1 mapping only; do not publish prices from fixture',blankExRights=dict(field=blank_field,rawValue=blank,value=None,missingReason='official_empty_unspecified',doesNotOverride='A. 按普通股股東持股比例每千股無償配股=200 股'))),
 'reduction-2363': ('capital_reduction','2024-07-29(Mon)','2363','TWSE',['twtauu-2024.json','twtavu-detail-2363-2024-07-29.json'],dict(haltFrom='2024-07-19(Fri)',haltInterval='[2024-07-19,2024-07-29)',dateBasis='resumeDate, not announcement or stop-trading date',reason=rr[reduction['fields'].index('減資原因')],quantityBasis='每壹仟股換發新股票; not a price factor')),
 'missing-ex-right-reference': ('missing_value','2024-07-29(Mon)','2363','TWSE',['twtauu-2024.json'],dict(field=missing_field,rawValue=missing,value=None,missingReason='official_placeholder_unspecified',status='unknown_for_this_value',forbidden=['convert_to_zero','infer_no_event','infer_closed_market','carry_forward']))
}
assert set(by_id) == set(oracles)
for key,(family,date,code,market,files,expected) in oracles.items():
    sample = by_id[key]
    assert (sample['eventFamily'],sample['date'],sample['code'],sample['scope']) == (family,date,code,market)
    assert sample['proposedSecurityId'] == ('sample:'+code if code else None)
    assert [r['path'] for r in sample['rawRefs']] == ['raw/'+f+'.gz' for f in files]
    assert sample['expected'] == expected, key
# v1.1 C1: independently select official fields, preserve raw decimal strings.
# Missing source is explicit null, never inferred from an empty membership profile.
assert tr[transfer['fields'].index('承銷價')] == ''
assert dr[dividend['fields'].index('除權息參考價')] == '123.75'
assert rr[reduction['fields'].index('恢復買賣參考價')] == '84.76'
value_oracles = {
 'transfer-8908': ('pre_transfer_close', [('pre_transfer_close',None,'TPEx pre-transfer closing price; official row missing',None,'source_not_acquired'),('underwriting_price',None,'TWSE 承銷價; official empty field','承銷價','official_empty_unspecified')]),
 'listing-2249': ('underwriting_price', [('underwriting_price',None,'TPEx listing reference; official underwriting source missing',None,'source_not_acquired')]),
 'rights-dividend-1773': ('ex_right_dividend_reference', [('ex_right_dividend_reference','123.75','TWSE 2025-06-13(Fri) 1773 除權息參考價; not 開盤競價基準','除權息參考價',None)]),
 'reduction-2363': ('capital_reduction_resume_reference', [('capital_reduction_resume_reference','84.76','TWSE 2024-07-29(Mon) 2363 恢復買賣參考價; not 開盤競價基準','恢復買賣參考價',None)]),
}
assert all('comparisonExceptions' not in by_id[k] for k in ['emergency-closure','missing-ex-right-reference'])
for key,(basis,values) in value_oracles.items():
    ref=by_id[key]['rawRefs'][0]
    assert sum(v['name']==basis for v in by_id[key]['comparisonExceptions']['values']) == 1
    expected_values=[]
    for name,value,value_basis,field,reason in values:
        evidence = None if field is None else dict(path=ref['path'],bodySha256=ref['bodySha256'],locator=ref['locator']+'; field='+field)
        expected_values.append(dict(name=name,value=value,unit='TWD/share',basis=value_basis,evidenceRef=evidence,missingReason=reason))
    assert by_id[key]['comparisonExceptions'] == dict(comparisonBasis=basis,values=expected_values,status='pending',reason='value evidence only; official exception rule/effective/deadline admission not proven'), key
print('PASS: 7 archived bodies, 6 samples, C1 values; bytes/SHA/date/official-row/expected-semantics checks only')
PY
```

只證原件未改與所選欄位符合例證；不是 producer schema、三方 consumer 或正式發布驗收。故意改 SHA／日期／missing value 的副本需失敗，詳本輪交接的負向重播收據。

## v1.1 delta 與重簽範圍

C1 四筆 `comparisonExceptions.values[]` 沿契約 action value 六欄。權息與減資的數值直接取原件欄位，保留原十進位字串，不能用「開盤競價基準」代換；8908 轉板前收盤價、2249 承銷參考價缺來源，8908 承銷價空欄均 null＋missingReason；2363 除權參考價 `--` 只留獨立 expected 缺值示範，不另建比較例外。例外的制度／生效／截止資格尚未證，四筆 status 仍 pending。面額變更無本批 sample／原件，維持 pending，不能拿減資值冒充。2249 名錄也不能證 ESB 前身。

C2–C5 是契約 §3／§5 生效、§5 TPEx 缺口、§2 興櫃轉上櫃 kind、§4／§5 釘版與非交易日政策；本批無當日官方行情列／TPEx 新上櫃公告／臨時休市原件，沒有新增或改寫 raw-index／raw。詳細對照與新舊 samples SHA 見契約 §8。上面的檢查僅離線對照，未接 CI 或實作 producer；runtime 規則留步驟 1，不能以靜態文字當行為 witness。

C1 輔助值不得頂替 name==comparisonBasis 的唯一基準；source_not_acquired 明確表示本包沒取到來源，僅此可 evidenceRef=null。缺值樣本與減資同事件，不建第二筆例外。README 另檢 schema／mode／每筆 sample key 集合，阻擋根層偷塞 status 或切換 RELEASE；仍非完整 producer schema validator。
