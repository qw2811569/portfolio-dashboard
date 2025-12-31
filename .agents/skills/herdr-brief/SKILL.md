---
name: herdr-brief
description: 用 Herdr 建立、啟動任務與撰寫 brief，保留反駁要求及交接格式。
---

# Herdr brief

APP-3 v3：skills 盤點、Q2 A。
入口：`.claude/skills/herdr-brief/SKILL.md`。

## Brief

背景 / 我的初步判斷 / 想聽的反駁 / 交付標準 / 至少 1 個要對方反駁我的 prompt。

## 指令

```sh
herdr-task add "任務標題" --folder <repo> --agent codex --prompt-file .tmp/<topic>/brief.md
herdr-task start <task-id> --folder <repo>
```

Herdr 直接跑（Codex 在 workspace-write 沙箱＋Herdr 權限卡）；秘密改用 herdr-secret。

## 交接格式

進 ready `--details`；「我反駁主控的地方」寫進 finish notes。

```
done: [做了什麼]
changed files: [list]
risks: [有什麼可能壞的]
next best step: [你覺得下一步該做什麼]
我反駁主控的地方：[至少 1 點]
```
