# 偵測器的校準必須歸因：命中不等於抓到那個東西

- 日期：2026-08-24
- 狀態：定案（Claude 自行發現並撤回自己的 gate；Codex 六輪複審的延伸）
- 相關：[2026-07-31-incident-fix-needs-end-to-end-witness](2026-07-31-incident-fix-needs-end-to-end-witness.md)（證據型態要匹配 claim 型態）、[2026-08-23-decision-doc-supersession-parity](2026-08-23-decision-doc-supersession-parity.md)

---

## 1. 事故：我差點 ship 一支量錯東西的 gate

2026-08-23 修「同一份 decision 的後段推翻前段、前段卻沒指路」這個 class 時，我寫了一支
section 級偵測器：切 `##` 段落 → 段內找比檔名晚的日期 → 段內找翻案語彙。

我拿引發事故的那份檔（`git show 19c06815^:docs/decisions/2026-05-05-agent-bridge-dogfood-revival.md`）
校準，命中 `## Dashboard usefulness roadmap (… 2026-05-28)`，也就是**推翻 §S8 的那一節**。
於是我在 docblock 與測試註解裡寫下：

> 「沒有通過這個校準的偵測器不准進 gate。」

隔天把那一節單獨抽成 fixture 再跑一次，才發現**命中的理由不是我以為的那個**：

| | 實際內容 |
| --- | --- |
| 觸發偵測器的 | `:41`「第一個 dashboard viewport 已**改成** ops console」——動詞 `改成` ＋ 該節標題的日期。**這句跟 bridge dispatch 無關**，講的是版面。 |
| 真正推翻 §S8 的 | `:36` `- ~~B as default workflow~~ (Codex 反駁)：use bridge dispatch by default is wrong fit …` |

真正的推翻用的是**刪節線 ＋「反駁」**，而「反駁」**不在我的動詞表裡**。
**偵測器沒有偵測到那個推翻，它是被同一節裡一句不相干的話誤打誤撞點著的。**

## 2. 規則

> **校準通過只證明「有命中」。要證明偵測器有效，必須證明命中是被那個目標造成的。**

具體：任何 discovery／detector 進 gate 之前，校準案例要附**歸因證據**——
指出輸入的**哪一行／哪一段**觸發了命中，並確認它就是要偵測的那個東西。

三個最小手法（任一即可）：

1. **切片**：只留目標那一段餵進去，仍然命中。
2. **消去**：把目標那一段拿掉、其餘不動，命中必須消失。
3. **定位輸出**：讓偵測器回報命中的 anchor（行號／匹配片段），肉眼確認它指的是目標。

本案用第 1 種就當場破功：抽出來的 fixture 命中的是我自己寫的說明文字，不是事故內容。

## 3. 為什麼這比「校準沒過」嚴重

校準沒過會讓人回去改偵測器。**校準以錯誤理由通過，會讓人以為這個 class 已經被擋住**，
然後停止找別的辦法——`feedback_fake_honesty_signal_worse_than_none` 講的就是這個：
量錯東西的 gate 會主動帶壞品質。

本案的具體代價：我在四份文件與對外報告裡宣稱「同檔翻案已有偵測器」，
而它對唯一一個已知真案例的命中是巧合。若當時 ship，之後每一次「gate 綠」都會被讀成
「沒有新的同檔翻案」。

## 4. 這一輪的處置

- **那支 contradiction ratchet 不 ship。** 不是「補完六個實作洞再 ship」——
  核心訊號本身不成立，設計要重做。
- 更根本的發現：事故的缺口**不在後段**。後段做對了它那一側（刪節線＋理由）；
  缺的是**前段沒有 reverse edge**。所以「掃後段找推翻語彙」這條路從一開始就走錯——
  要偵測的是「前段有沒有指路」，那個用詞彙掃描得不到。
- 連帶更正：我先前多次說「推翻方不使用推翻語彙」。**錯了**，它有用，只是用的是刪節線
  與我沒收進表的詞。

## 5. 誠實邊界

本決議只約束**新增 detector／discovery gate**。已在跑的 gate 不回頭補歸因證據——
除非它報出可疑結果。ratchet 的六個實作洞（base ref fail-open、update 只比 count、
key 沒 body hash、resolution deadlock、calibration 有出口、預設 mutable ref）記錄在
`.tmp/decision-doc-staleness/codex-round3.md` §2.2，重做時直接沿用，不重審。
