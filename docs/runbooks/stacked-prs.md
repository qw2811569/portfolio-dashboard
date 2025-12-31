# Stacked PR：用 `gh stack`，不要手動 `--onto`

**適用時機**：一組 PR 疊在彼此上面（A → B → C → D），而上游用 **squash** 合進 main。

---

## 為什麼需要這份

2026-07-31（星期五）團 2 那四支（#917/#918/#920/#921）就是這個形狀。
A 用 squash 合進 main 之後：

- B 的分支底下疊著 A 的**舊快照 17 個 commit**
- 直接 `git rebase origin/main` 撞一堆 `AA` 衝突
  （squash 之後 main 上沒有那些 commit 的 hash，git 認不得）
- 我手動做了三次 `git rebase --onto <上游最後一個 commit>`
- **D（#921）還是變成 CONFLICTING**，卡到完全跑不了 CI

`gh stack rebase` 一個指令解掉它。

---

## 安裝

```bash
gh extension install github/gh-stack
```

需要 `gh` ≥ 2.90（本機當時 2.95.0）。**public preview，行為可能變。**

---

## 把「既有的」PR 納入 stack

`gh stack link` 不依賴本地追蹤狀態，就是為「用外部工具管分支」設計的：

```bash
gh stack link 920 921        # 由下而上：bottom 先寫
gh stack checkout 938        # 用回傳的 stack 編號匯入本地
gh stack view                # 看整條鏈
```

**實測 `link` 是純 metadata**：跑完之後 #920/#921 的 `base` 與 `mergeable`
一個都沒動。它只在 GitHub 上建立 stack 關係。

⚠️ 傳**分支名**當參數時它會先 push 那個分支；**傳 PR 編號則只做查詢**。
不確定的時候傳編號。

---

## 救一條已經爛掉的 stack

```bash
gh stack rebase              # cascading，由下而上逐層
gh stack push                # 或用 git push --force-with-lease 只推需要的那層
```

`gh stack rebase` 的關鍵行為（官方 README 原文）：

> If a branch's PR has been merged, the rebase automatically switches to
> `--onto` mode to correctly replay commits on top of the merge target.

**這就是手動要自己判斷的那一步。**

實測結果（#921）：

```text
✓ Fetched latest main from origin
✓ Trunk main fast-forwarded to 42972d6
✓ Rebased chore/research-ase onto main
✓ Rebased chore/research-wafer-archive onto chore/research-ase
```

零衝突，`#921` 從 **CONFLICTING → MERGEABLE**。

---

## 推之前一定要確認：哪幾層真的動了

`gh stack rebase` **不會動已經在 trunk 上的那層**。實測 C（`chore/research-ase`）
的 SHA 前後完全一樣（`1ab8f7b6`），只有 D 移動。

```bash
git rev-parse chore/research-ase
git rev-parse origin/chore/research-ase   # 一樣 = 那層不用推
```

**為什麼這一步不能省**：中間那層可能正在被 review。force-push 會換掉 SHA，
而本 repo 的 review 紀律是「對 exact SHA 簽字」——推掉等於作廢別人跑到一半的複驗。
只推真的動過的那層。

---

## 已知限制（官方文件）

- **public preview**，API 與行為可能變
- 所有分支必須在**同一個 repo**（不支援 cross-fork）
- 不支援 GitHub Desktop
- server-side rebase 會 **force-push** 且產生**未簽章 commit**
- stack 中間層在合併前**沒有 CI**（`on.pull_request.branches: [main]` 只認 base 是 main 的）

最後一條很重要：疊起來不代表可以少跑 CI。中間層要合的時候仍然要讓它跑過。

---

## 不要用的

三方 research（2026-08-01）的結論：

- **Graphite** — 對到痛點，但外部 SaaS、US$20+/user/month，且與 GitHub Merge Queue 不相容
- **git-town** — 免費，但 `ship` 只允許 ship trunk 的直接子分支，跟手動一次合一層一樣
- **`spr`** — 模型是「每 commit 一支 PR」，會改掉本 repo 的審計語意
- **GitHub Merge Queue** — **本 repo 沒有資格**：只給組織擁有的 public repo，
  或 GHEC 組織擁有的 private repo。這是 private user-owned repo。

全文與證據：`.tmp/tooling-research/findings.md`（不進版控）。
