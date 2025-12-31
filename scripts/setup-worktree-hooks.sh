#!/usr/bin/env bash
# 把 Claude Code hooks 裝到指定 worktree（預設：全部）。
#
# 為什麼需要：hooks 靠 .claude/settings.local.json 分發，而該檔在 .gitignore:40，
# 不會跟 git worktree 走。2026-07-28 實查：7 個 worktree 只有主 worktree 有 hook，
# 其餘 6 個（含 test-podcast）完全沒掛 —— 任何跨 session 協調機制在那些 session 上都是死的。
#
# 用法：
#   bash scripts/setup-worktree-hooks.sh            # 裝到所有 worktree
#   bash scripts/setup-worktree-hooks.sh --check    # 只檢查，不寫入
#   bash scripts/setup-worktree-hooks.sh <path>...  # 只裝指定 worktree

set -uo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
TEMPLATE="$ROOT_DIR/.claude/hooks-template.json"
CHECK_ONLY=0
TARGETS=()

for arg in "$@"; do
  case "$arg" in
    --check) CHECK_ONLY=1 ;;
    *) TARGETS+=("$arg") ;;
  esac
done

if [[ ! -f "$TEMPLATE" ]]; then
  echo "setup-worktree-hooks: 找不到 $TEMPLATE" >&2
  exit 1
fi

if [[ "${#TARGETS[@]}" -eq 0 ]]; then
  if ! worktree_list="$(git -C "$ROOT_DIR" worktree list --porcelain)"; then
    echo "setup-worktree-hooks: 無法讀取 git worktree 清單" >&2
    exit 1
  fi
  while IFS= read -r line; do
    if [[ "$line" == worktree\ * ]]; then
      TARGETS+=("${line#worktree }")
    fi
  done <<< "$worktree_list"
fi

if [[ "${#TARGETS[@]}" -eq 0 ]]; then
  echo "setup-worktree-hooks: 沒有可處理的 worktree" >&2
  exit 1
fi

missing=0
installed=0
already=0
failures=0

for wt in "${TARGETS[@]}"; do
  settings="$wt/.claude/settings.local.json"
  name="$(basename "$wt")"

  if [[ ! -d "$wt" ]]; then
    printf "  ❌ %-22s 目標不存在：%s\n" "$name" "$wt" >&2
    failures=$((failures + 1))
    continue
  fi

  if [[ "$CHECK_ONLY" -eq 0 && ! -d "$wt/.claude" ]]; then
    if ! mkdir "$wt/.claude" 2>/dev/null && [[ ! -d "$wt/.claude" ]]; then
      printf "  ❌ %-22s 無法建立 %s\n" "$name" "$wt/.claude" >&2
      failures=$((failures + 1))
      continue
    fi
  fi

  action="install"
  if [[ "$CHECK_ONLY" -eq 1 ]]; then
    action="check"
  fi

  result="$(node -e '
    const fs = require("fs")
    const { isDeepStrictEqual } = require("util")
    const [settingsPath, templatePath, action] = process.argv.slice(1)

    const isRecord = (value) => value !== null && typeof value === "object" && !Array.isArray(value)
    const clone = (value) => JSON.parse(JSON.stringify(value))
    const selectorOf = (entry) => {
      const selector = { ...entry }
      delete selector.hooks
      return selector
    }

    try {
      const template = JSON.parse(fs.readFileSync(templatePath, "utf8"))
      if (!isRecord(template.hooks)) {
        throw new Error("hooks template 缺少 object-shaped hooks")
      }

      const hadSettings = fs.existsSync(settingsPath)
      const current = hadSettings ? JSON.parse(fs.readFileSync(settingsPath, "utf8")) : {}
      if (!isRecord(current)) {
        throw new Error("既有 settings 必須是 JSON object")
      }

      let changed = false
      if (current.hooks === undefined) {
        current.hooks = {}
        changed = true
      } else if (!isRecord(current.hooks)) {
        throw new Error("既有 settings.hooks 必須是 JSON object")
      }

      for (const [eventName, templateEntries] of Object.entries(template.hooks)) {
        if (!Array.isArray(templateEntries)) {
          throw new Error(`template hooks.${eventName} 必須是 array`)
        }
        if (current.hooks[eventName] === undefined) {
          current.hooks[eventName] = []
          changed = true
        } else if (!Array.isArray(current.hooks[eventName])) {
          throw new Error(`既有 settings.hooks.${eventName} 必須是 array`)
        }

        const destination = current.hooks[eventName]
        for (const templateEntry of templateEntries) {
          if (!isRecord(templateEntry) || !Array.isArray(templateEntry.hooks)) {
            throw new Error(`template hooks.${eventName} entry 格式錯誤`)
          }
          const templateSelector = selectorOf(templateEntry)
          const currentEntry = destination.find((entry) =>
            isRecord(entry) &&
            Array.isArray(entry.hooks) &&
            isDeepStrictEqual(selectorOf(entry), templateSelector),
          )

          if (!currentEntry) {
            destination.push(clone(templateEntry))
            changed = true
            continue
          }

          for (const templateHook of templateEntry.hooks) {
            if (!currentEntry.hooks.some((hook) => isDeepStrictEqual(hook, templateHook))) {
              currentEntry.hooks.push(clone(templateHook))
              changed = true
            }
          }
        }
      }

      if (!changed) {
        console.log("already")
      } else if (action === "check") {
        console.log("missing")
        process.exitCode = 3
      } else {
        const temporaryPath = `${settingsPath}.tmp-${process.pid}`
        try {
          if (hadSettings) {
            fs.copyFileSync(settingsPath, `${settingsPath}.bak`)
          }
          fs.writeFileSync(temporaryPath, `${JSON.stringify(current, null, 2)}\n`)
          if (hadSettings) {
            fs.chmodSync(temporaryPath, fs.statSync(settingsPath).mode)
          }
          fs.renameSync(temporaryPath, settingsPath)
        } finally {
          fs.rmSync(temporaryPath, { force: true })
        }
        console.log(hadSettings ? "installed-existing" : "installed-new")
      }
    } catch (error) {
      console.error(`setup-worktree-hooks: ${error.message}`)
      process.exitCode = 2
    }
  ' "$settings" "$TEMPLATE" "$action")"
  status=$?

  case "$status" in
    0)
      if [[ "$result" == "already" ]]; then
        printf "  ✅ %-22s 已有完整 hooks\n" "$name"
        already=$((already + 1))
      elif [[ "$result" == "installed-existing" ]]; then
        printf "  ✅ %-22s 已合併安裝（原檔備份為 .bak）\n" "$name"
        installed=$((installed + 1))
      else
        printf "  ✅ %-22s 已安裝\n" "$name"
        installed=$((installed + 1))
      fi
      ;;
    3)
      printf "  ❌ %-22s 缺 hooks\n" "$name"
      missing=$((missing + 1))
      ;;
    *)
      printf "  ❌ %-22s 處理失敗\n" "$name" >&2
      failures=$((failures + 1))
      ;;
  esac
done

echo "---"
echo "已有 $already · 新裝 $installed · 缺少 $missing · 失敗 $failures"

if [[ "$failures" -gt 0 ]]; then
  echo "setup-worktree-hooks: 有 $failures 個 worktree 處理失敗" >&2
  exit 1
fi

if [[ "$CHECK_ONLY" -eq 1 && "$missing" -gt 0 ]]; then
  echo "setup-worktree-hooks: 有 $missing 個 worktree 缺 hooks（--check 模式，未寫入）" >&2
  exit 1
fi

if [[ "$installed" -gt 0 ]]; then
  echo
  echo "⚠️  新安裝的 hooks 要那些 worktree 的 Claude Code session **重啟**才會生效。"
  echo "   settings 是 session 啟動時讀的；已在跑的 session 不會自動吃到。"
fi

exit 0
