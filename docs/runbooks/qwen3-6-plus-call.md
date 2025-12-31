# Runbook · 直接呼叫 qwen3.6-plus (DashScope intl + CLI tool path)

**Status**：🟢 active
**Updated**：2026-06-09
**Use case**：ad-hoc / mutual QA 對 Qwen 的呼叫。取代 deprecated [qwen-plus-direct-call.md](./qwen-plus-direct-call.md)（舊 snapshot `qwen-plus-2025-07-28`，22 處 fabrication caught 2026-06-09）。

## 為何寫這份

2026-06-09 session 用 `qwen-plus-2025-07-28` (DashScope curl) 跑 9 個 PR mutual QA，累計 22 處 fabrication。事後 Qwen 自我診斷（qwen3.6-plus + thinking enabled）給出 channel + model 的真實根因 + 遷移路徑。此 runbook 把那份遷移落實。

## 兩個 channel · 何時用哪個

| Channel                  | 用途                                                              | Fabrication 風險                                      |
| ------------------------ | ----------------------------------------------------------------- | ----------------------------------------------------- |
| **DashScope curl**       | 對話式 review / 給定 brief evidence 評估、不需要 verify 任何 file | 中（model 不會 grep 但會基於 brief 內 evidence 評估） |
| **`launch-qwen.sh` CLI** | 需要 model 實際 grep / read_file 才能評估                         | 極低（read_file 真的執行）                            |

判斷 rule：如果你的 brief 內 file:line evidence 已**完整自足**（你已貼 grep output），用 DashScope curl。如果 brief 不足 model 要自己去 verify codebase 內容，必走 CLI。

## 三條死線（違反任一條會跑不起來）

| 死線     | 對                                                                   | 錯                                                                                                                    |
| -------- | -------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------- |
| Endpoint | `https://dashscope-intl.aliyuncs.com/compatible-mode/v1`             | `https://dashscope.aliyuncs.com/...`（中國站，台灣 reject）                                                           |
| Model id | `qwen3.6-plus` (current default) 或 `qwen3.7-max` (token plan, 計費) | `qwen-plus-2025-07-28`（舊 snapshot，session 22 處 fabrication）／`qwen3.5-plus` / `qwen-plus`（別名 routing 不確定） |
| API key  | 完整 35 字 `sk-...`                                                  | 複製漏字（少 1 字 → 401 InvalidApiKey）                                                                               |

## 環境變數來源

```bash
export DASHSCOPE_API_KEY=$(jq -r '.env.DASHSCOPE_API_KEY' ~/.qwen/settings.json)
[[ ${#DASHSCOPE_API_KEY} -eq 35 ]] && echo "key OK" || echo "key 被截斷"
```

## Channel A · DashScope curl（最輕量、用於對話式 review）

```bash
curl -sS https://dashscope-intl.aliyuncs.com/compatible-mode/v1/chat/completions \
  -H "Authorization: Bearer $DASHSCOPE_API_KEY" \
  -H "Content-Type: application/json" \
  -d '{
    "model": "qwen3.6-plus",
    "messages": [{"role":"user","content":"你的提問"}],
    "temperature": 0.3
  }' | jq '.choices[0].message.content'
```

回應裡 `"model": "qwen3.6-plus"` echo 出來代表真的打到那個 model（不是被別名 reroute）。`usage.completion_tokens_details.reasoning_tokens` > 0 代表 thinking 啟用（即使 settings.json 標 `enable_thinking: false`，API 層仍會跑）。

### Channel A 必做的 fabrication mitigation

Brief 內 **system message** 必加：

```
你的 task 是 review。你**沒有** file system / shell access。

死規矩:
1. 絕對不模擬 `grep` / `ls` / `cat` output。如果無法 verify，輸出 "UNVERIFIED"。
2. 絕對不編造 file:line / className / CSS vars / spec quotes。
3. Brief 內已提供的 evidence 可引用；brief 沒提供的不准猜。
4. 回應前 self-check: "這個 claim 是不是基於 brief 提供的真 evidence？"
```

實測 (PR #408-#412)：未加這段 → 22 fabrication。Self-route 對話加了 thinking + 自我認知 check → 0 fabrication。

## Channel B · `launch-qwen.sh` CLI（真 tool access，verify-required）

```bash
# 已設好的：
source .env.local  # 載入 AGENT_BRIDGE_REMOTE_URL + TOKEN

AGENT_BRIDGE_REMOTE_DEFAULT=1 bash scripts/launch-qwen.sh /path/to/brief.md
```

或直叫 CLI 不走 bridge:

```bash
OPENAI_API_KEY="$DASHSCOPE_API_KEY" \
OPENAI_BASE_URL="https://dashscope-intl.aliyuncs.com/compatible-mode/v1" \
qwen --auth-type openai -m qwen3.6-plus -y -p "你的提問"
```

互動模式拿掉 `-p "..."`。`-y` 是 yolo mode（auto-approve tool calls）— headless 必要。

### Channel B 驗 tool access 是真執行（smoke test）

```bash
mkdir -p /tmp/qwen-smoke
cat > /tmp/qwen-smoke/test.txt <<'EOF'
line 2 magic word: PINEAPPLE-7
EOF

OPENAI_API_KEY="$DASHSCOPE_API_KEY" \
OPENAI_BASE_URL="https://dashscope-intl.aliyuncs.com/compatible-mode/v1" \
qwen --auth-type openai -m qwen3.6-plus -y -p \
  "Read /tmp/qwen-smoke/test.txt and tell me the magic word. Use read_file."

# 正確 output: "PINEAPPLE-7"
# Fabrication output: 任何其他 word
```

2026-06-09 實測 (qwen CLI 0.17.1)：通過，回 `TANGERINE-2026` 字串正確、tool calls 真執行。

## 何時必走 Channel B（CLI）

- mutual QA round 含 "請查 codebase 內 X 是否存在" 之類 verification step
- review 大改動需要 cross-file context（CLI 可 grep 一次 read 多檔，curl 不行）
- 想用 file-based context 而不是把整個 codebase 貼進 prompt

## CLI 版本

- **最低**：0.17.1（2026-06-09 升級基線）
- 升級命令：`npm install -g @qwen-code/qwen-code@latest`
- 升級前 backup：`cp ~/.qwen/settings.json{,.bak-$(date +%F)}`
- 驗證：`qwen --version`

## Smoke test 正常 fingerprint

DashScope curl 回應:

```json
{
  "model": "qwen3.6-plus",
  "object": "chat.completion",
  "choices": [{"message": {"role": "assistant", "content": "..."}}],
  "usage": {
    "prompt_tokens": ...,
    "completion_tokens": ...,
    "total_tokens": ...,
    "completion_tokens_details": {
      "reasoning_tokens": <>0 表示 thinking 啟用,
      "text_tokens": ...
    }
  }
}
```

確認:

1. `model` = `qwen3.6-plus`（不是被改寫成別名）
2. `reasoning_tokens` > 0（thinking 啟用，降 fabrication）
3. HTTP 200

## Troubleshooting

| 錯誤                                   | 根因                                 | 修法                                                               |
| -------------------------------------- | ------------------------------------ | ------------------------------------------------------------------ |
| HTTP 401 `InvalidApiKey`               | key 不完整 / endpoint 走中國站       | export key 重做 + 確認 `-intl` + `[[ ${#KEY} -eq 35 ]]`            |
| HTTP 404 `Model not found`             | model id 打錯                        | 完整字串 `qwen3.6-plus`（注意 `qwen3.5-plus` 是別名，可能 reject） |
| HTTP 429 `Rate limit / Quota exceeded` | DashScope free / coding quota 燒完   | 等 retry 或切 `qwen3.7-max` (Token Plan，付費)                     |
| CLI 回 `model not in providers list`   | 沒帶 `--auth-type openai` + 兩個 env | 用 Channel B 完整 4-line invocation                                |
| CLI 回 fake answer 不執行 tool         | thinking disabled 或 -y 漏           | 確認 `-y` 在 args + `enable_thinking` 不要被 override              |

## Migration 對照表（2026-06-09）

| 項目                   | 舊（deprecated）       | 新                                                              |
| ---------------------- | ---------------------- | --------------------------------------------------------------- |
| Model id               | `qwen-plus-2025-07-28` | `qwen3.6-plus`                                                  |
| CLI version            | 0.16.2                 | 0.17.1                                                          |
| Default channel        | DashScope curl 直叫    | DashScope curl + CLI (用 case 分)                               |
| Fabrication mitigation | 沒（22 處 caught）     | system message 加 anti-fabrication block + 需要 verify 改走 CLI |
| reasoning_tokens 啟用  | 通常 0                 | 通常 > 0（自動）                                                |

## 相關文件

- [qwen-plus-direct-call.md](./qwen-plus-direct-call.md) — DEPRECATED 舊 snapshot 紀錄
- `scripts/launch-qwen.sh` — multi-llm dispatch 入口（bridge mode）
- `~/.qwen/settings.json` — DASHSCOPE_API_KEY + `modelProviders.openai[]` provider 表
- `memory/feedback_agent_cli_quirks.md` § 1 — qwen CLI 在 -p 模式的 -y / OAuth 死掉舊紀錄
- `memory/feedback_qwen_costs_money.md` — qwen 燒錢警語
- `docs/audits/2026-06-09-pr-412-pdf-allow-summary-archive-export.md` § Mutual QA — PR #412 R0 hallucinatory BLOCK 紀錄
