# Podcast 核准簽章規格更正：ed25519 與 Secure Enclave 不能並列

最後更新：2026-10-15

- 日期：2026-10-15
- 性質：**更正** `2026-07-27-podcast-asset-architecture.md` 決策 D 的一個錯誤前提；原文不改寫、只加指標。
- 簽字：Codex R1＋Claude R2 雙簽（Refs #1074）。本文只更正規格措辭與方向，**不寫任何簽章實作**。
- owner：P1。P3 的 sync 工具讀 P1 `docs/podcast/tracking-universe.md` 的 canonical bytes 並核 SHA，所以這份核准契約仍由 P1 管。

## 原句錯在哪

`2026-07-27-podcast-asset-architecture.md` 決策 D 第 1 點寫：

> 產一把 ed25519。……**私鑰**放 macOS keychain／Secure Enclave，需 Touch ID／passphrase 互動解鎖，agent subprocess 讀不到。

錯誤有兩層：

1. **ed25519 進不了 Secure Enclave。** 本文引用的 Apple Security framework Secure Enclave 金鑰介面只支援 P-256（secp256r1），不支援 ed25519。
2. **「keychain／Secure Enclave」的「／」把兩種威脅模型混成一種。**
   - keychain（ACL／互動解鎖）：金鑰材料可被同一使用者身分的程序在授權後取出，防的是「agent 沒被授權就讀」。
   - Secure Enclave：金鑰材料不可匯出，簽章只在硬體內發生，防的是「連金鑰本身都拿不走」。

   兩者保證不同，原句讓讀的人以為「ed25519＋Secure Enclave」是一個存在的選項。

## 日後若要實作的方向

| 選項  | 內容                                                 | 狀態                                           |
| ----- | ---------------------------------------------------- | ---------------------------------------------- |
| **A** | P-256＋Secure Enclave＋`userPresence` access control | **採此方向**（但見下方收斂宣稱）               |
| B     | ed25519＋外接硬體 token                              | 只在本人要買硬體時再談                         |
| C     | 只到 keychain ACL                                    | 現況以上的降級選項（金鑰可被取出，非不可匯出） |

**收斂宣稱**：`userPresence` 是「生物辨識或裝置密碼」的存取限制，不能只憑這個 flag 宣稱已實現「逐次、針對這份 proposal 的本人批准」。未來實作須在**實際本人裝置**上驗證：

- 簽章操作確實會觸發互動；
- 取消互動時簽章失敗（不會靜默放行）；
- 簽章 payload 綁定 `proposal_sha256`＋`base_universe_hash`，換一份 proposal 簽章即失效。

沒有這三項實機證據，不得宣稱「防偽批准」。

## 現況（2026-10-15）

- **完全沒有簽章。**
- `docs/podcast/tracking-universe.md` 的 `reviewed_by` 是**純字串**，agent 可自簽（`2026-07-29-tracking-universe-rolling-checkpoint.md` D4 已誠實標示）。
- **在實作前，不得宣稱任何防偽批准。**

## 本單不裁決

原 decision 開放題「要不要實作核准簽章」（原文「待用戶決定」段第 3 條）**照舊開放**，不在本文裁決。本文只更正「若實作，規格不可長成原句那樣」。

## 引用（僅列 URL，不改寫其內容）

- Secure Enclave 金鑰保護：`https://developer.apple.com/documentation/security/protecting-keys-with-the-secure-enclave`
- `userPresence`：`https://developer.apple.com/documentation/security/secaccesscontrolcreateflags/userpresence`
