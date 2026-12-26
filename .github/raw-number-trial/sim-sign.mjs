// 只在用完就丟的分支、只在 runner 的暫存工作區裡跑：假設審查員都簽了，看真檢查還會不會抓到東西。
// 不 commit、不是簽名；真的簽名另外由審查員逐筆寫。
import { readFileSync, writeFileSync } from 'node:fs'
import { hash } from '../../scripts/lib/raw-number-inventory.mjs'
const f = 'config/raw-number-ratchet-dispositions.json', d = JSON.parse(readFileSync(f, 'utf8'))
const r = (h, ref) => ({ reviewerModel: 'gpt-6.3-astra', implementerModel: 'gemini', subjectManifestHash: h, verdict: 'ACCEPT', evidenceRef: ref })
for (const e of d.helperEntries) e.cross_model_review ||= r(hash([e.file, e.owner, e.sourceHash, e.definitionHash, e.exportName, e.usageBindings, e.contractRefs]), e.reviewRefs[0])
for (const e of d.events) e.cross_model_review ||= r(hash(e.subjectManifest), e.reviewRefs[0])
writeFileSync(f, JSON.stringify(d, null, 2) + '\n'); console.log('SIMULATED signatures', d.events.length)
