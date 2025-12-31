# 誰先表態 Q4 改用 5%／10% 入場誘因尺

- 日期：2026-08-29
- 狀態：定案（owner 裁定）
- 性質：部分取代 Q4 `quadrants-v2.q4-divergence-avoid@2`；不影響 Q1／Q2／Q3

## 1. 主持人裁定

主持人原話：

> 如果沒漲超過十趴，我覺得正常人都不會想進場，十趴以內，五趴以上這種歸類為平手。

「看戲別當佈局」的輸贏，要回答一般聽眾是否因此錯過一段值得進場的漲幅，不能只因個股跑贏大盤 2 個百分點就判失準。

新 profile `quadrants-v2.q4-divergence-avoid@3` 只套 Q4：

- 個股除權息還原總報酬 `< 5%`：中
- `5% <= return <= 10%`：平手
- `return > 10%`：失準
- 5% 與 10% 都在平手帶；以 reveal row 保留小數六位的 `adj_pct` 判定，不採卡面四位或一位顯示值
- `large_hit_policy=none`；不得再以 `|excess| >= 10` 個百分點升級大中

公司行動窗內以官方事件還原後的個股總報酬為判定值；盤面原始報酬與相對大盤表現仍可顯示，但不決定 Q4 @3 verdict。

## 2. EP48 到 EP50：事後改判必須留痕

EP48 發卡時的 Q4 @2 仍是事前權威，不得回寫。EP50 應先依 @2 算 baseline，再在 `ep50/reveal-adjudication.json` 以 `authority=owner`、`timing=post_result` 的 profile-scope ruling 套 @3：

- 楠梓電：中 → 中（unchanged）
- 興勤：失準 → 平手（favorable）

因此 EP50 七檔 effective strip 是 `1 大中／2 中／3 失準／1 平手`；平手不進命中率分母，命中率為 `3/6 = 50.0%`。公開 artifact 必須同時保存 baseline、effective verdict、ruling id 與 favorable disclosure，不得冒充原尺自然算出的結果。

## 3. EP50 新 call：首次公開前事前採 @3

EP50 卡尚未首次公開的 Q4 新 calls 自本集改用 @3，供 EP52 開獎。這是 prospective issuance，不是把 EP48 的事後裁定倒灌進新 call：

- `forecast-contracts.json` 只保存 @3 snapshot 與逐檔 profile reference
- `forecast-contracts.json.post_result_adjudication` 必須維持 `null`
- EP48 到 EP50 的裁定只留在 `reveal-adjudication.json`

## 4. 不變範圍

- 不修改 EP48 `forecast-contracts.json`、`published-calls.json`、已公開卡或錄音
- 不以 @3 重算 EP38 至 EP46 的歷史 Q4
- 不把 5%／10% 絕對報酬尺套到 Q1、Q2、Q3
- 已錄的 EP50 稿與逐字稿保留當時原話；尚未發布的短影音若仍說「四檔失準」必須撤換或剪除

## 5. 機械防線

- evaluator 必須把 @3 metric 綁到 reveal row 保留小數六位的個股還原總報酬，不得宣告 return 卻仍拿 excess 或卡面顯示值計算
- 發卡 gate 拒收未知 metric、非有限邊界、門檻洞或重疊，以及缺少 `large_hit_policy=none`
- 邊界測試至少包含 `4.9999／5.0000／10.0000／10.0001`
- current card、歷史揭露、scoring population、HTML／PNG 與收據須同源重生並做 1080px／240px 檢查
