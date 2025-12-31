# Runbook · 直接呼叫 qwen-plus-2025-07-28（DashScope intl）

**Status**：🟡 DEPRECATED 2026-06-09 — 用 [qwen3-6-plus-call.md](./qwen3-6-plus-call.md) 取代
**Updated**：2026-05-02 (deprecation note added 2026-06-09)
**Use case (legacy)**：ad-hoc 單次呼叫帶日期的 qwen 具體版本（不走 multi-llm dispatch / 不走 `scripts/launch-qwen.sh`）。

## 🛑 為何 deprecated

`qwen-plus-2025-07-28` 是 2025 訓練快照。2026-06-09 session 用這個 model 做 9 個 PR 的 mutual QA，**累計抓到 22 處 fabrication**（編造 file:line / spec quote / className / tool capability）。根因:

1. **Channel**：DashScope `/chat/completions` 沒 tool access → 任何「我去 grep」是模型生成的偽 shell output
2. **Model**：snapshot 訓練資料舊 + thinking 預設未啟用 → coherence-seeking 編造率高

**遷移**：用 `qwen3.6-plus`（current default in `~/.qwen/settings.json`，"coding quota; thinking disabled" 但 API 層 reasoning_tokens 仍啟用）+ 若需 verify file 走 `scripts/launch-qwen.sh` CLI path 給 Qwen 真 tool access。

下方原文保留作 audit trail，請勿用於新 dispatch。

## 為何要寫這份

- 用戶 DashScope 免費額度是綁**帶日期的 snapshot model**（`qwen-plus-2025-07-28`），不是別名（`qwen3.5-plus` / `qwen-plus`）。叫別名 → 走付費或拒絕。
- 台灣只能走**國際站** `dashscope-intl.aliyuncs.com`，少 `-intl` 會 401 / network reject。
- `~/.qwen/settings.json` 的 `modelProviders.openai[]` 沒列這個 dated id，但 qwen CLI `-m` flag 是直接 passthrough，不需改 config 檔。
- `scripts/launch-qwen.sh` 是給 multi-llm dispatch 用的（讓 settings.json 決定 provider），不適合臨時切到一個沒 register 的 dated model。

## 三條死線（違反任一條就會跑不起來）

| 死線     | 對                                                       | 錯                                                                            |
| -------- | -------------------------------------------------------- | ----------------------------------------------------------------------------- |
| Endpoint | `https://dashscope-intl.aliyuncs.com/compatible-mode/v1` | `https://dashscope.aliyuncs.com/...`（中國站，台灣 reject）                   |
| Model id | `qwen-plus-2025-07-28`                                   | `qwen3.5-plus` / `qwen-plus`（別名走付費 / 額度不通）                         |
| API key  | 完整 35 字 `sk-...`                                      | 複製漏字（少 1 字 → 401 InvalidApiKey · 看起來像 endpoint 錯其實是 key 截斷） |

## 環境變數來源

Key 已存在 `~/.qwen/settings.json`：

```bash
export DASHSCOPE_API_KEY=$(jq -r '.env.DASHSCOPE_API_KEY' ~/.qwen/settings.json)

# 驗 key 完整
[[ ${#DASHSCOPE_API_KEY} -eq 35 ]] && echo "key OK" || echo "key 被截斷"
```

## 方法 A · 純 curl（最輕量、推薦）

```bash
curl -sS https://dashscope-intl.aliyuncs.com/compatible-mode/v1/chat/completions \
  -H "Authorization: Bearer $DASHSCOPE_API_KEY" \
  -H "Content-Type: application/json" \
  -d '{
    "model": "qwen-plus-2025-07-28",
    "messages": [{"role":"user","content":"你的提問"}]
  }' | jq '.choices[0].message.content'
```

回應裡 `"model": "qwen-plus-2025-07-28"` echo 出來代表真的打到那個 snapshot。

## 方法 B · qwen CLI（要 tool use / 互動才用）

```bash
OPENAI_API_KEY="$DASHSCOPE_API_KEY" \
OPENAI_BASE_URL="https://dashscope-intl.aliyuncs.com/compatible-mode/v1" \
qwen --auth-type openai -m qwen-plus-2025-07-28 -y -p "你的提問"
```

互動模式拿掉 `-p "..."`。

**注意**：qwen CLI 預設讀 `~/.qwen/settings.json` 的 selectedType，這裡用 `--auth-type openai` + 兩個 env 蓋過 settings 的 provider list，這樣 `-m` 才會直接 passthrough 到 endpoint，不會被 settings 的 modelProviders 表 lookup 擋掉。

## Smoke test

正常回應的 fingerprint：

```json
{
  "model": "qwen-plus-2025-07-28",
  "object": "chat.completion",
  "choices": [{"message": {"role": "assistant", "content": "..."}}],
  "usage": {"prompt_tokens": ..., "completion_tokens": ..., "total_tokens": ...}
}
```

確認三件事：

1. 回 `model` 字串 = 你送的 dated id（不是被 server 改寫成別名）
2. `usage` 區塊存在（代表確實 billing 計算過 → 額度有對到）
3. HTTP 200（非 200 看下面 troubleshooting）

最近一次驗證：2026-05-02 · response `model: qwen-plus-2025-07-28` ✓ · usage 35 tokens ✓。

## Troubleshooting

| 錯誤                                      | 根因                                                           | 修法                                                  |
| ----------------------------------------- | -------------------------------------------------------------- | ----------------------------------------------------- |
| HTTP 401 `InvalidApiKey`                  | key 複製不完整（< 35 字）或 endpoint 錯區（中國站 vs intl）    | 重 export key + 確認 `-intl` + `[[ ${#KEY} -eq 35 ]]` |
| HTTP 404 `Model not found`                | model id 打錯（`qwen-plus-2025-7-28` 漏 0 / 別名打錯）         | 完整字串 `qwen-plus-2025-07-28`                       |
| HTTP 429 `Rate limit` 或 `Quota exceeded` | 免費額度燒完 / 同分鐘 burst 過多                               | 等 retry 或 upgrade plan                              |
| `Connection refused` / DNS error          | 走中國站 endpoint 在台灣被擋                                   | 換 `dashscope-intl.aliyuncs.com`                      |
| qwen CLI 回 `model not in providers list` | 沒帶 `--auth-type openai` + 兩個 env 蓋 settings.json provider | 用方法 B 完整 4-line invocation                       |

## 跟 `scripts/launch-qwen.sh` 的差別

| 場景                                            | 用什麼                                                            |
| ----------------------------------------------- | ----------------------------------------------------------------- |
| Multi-LLM dispatch / brief 驅動的 qwen 工作     | `scripts/launch-qwen.sh`（走 settings.json 設好的 provider）      |
| Ad-hoc 一次性問問題 / 測 dated model 是否還能用 | 本 runbook（curl 或 -m flag passthrough）                         |
| Tool use（read_file / write_file）長 session    | `scripts/launch-qwen.sh` + 在 brief 內指定 model（settings 已綁） |

## 相關文件

- `~/.qwen/settings.json` — DASHSCOPE_API_KEY 來源 + `modelProviders.openai[]` provider 表
- `memory/feedback_agent_cli_quirks.md` § 1 — qwen CLI 在 -p 模式的 -y / OAuth 死掉舊紀錄
- `memory/feedback_qwen_costs_money.md` — qwen 燒錢警語（dispatch 場景；本 runbook ad-hoc 單次呼叫成本可忽略）
- `scripts/launch-qwen.sh` — multi-llm dispatch 入口（不走這個 runbook）
