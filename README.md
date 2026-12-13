# portfolio-dashboard

## Local Setup

1. 安裝依賴：`npm ci`
2. 複製環境變數範本並設定儲存後端：單機 SSD 依[切換手冊](docs/runbooks/chips-local-ssd.md)啟用 `PD_STORAGE_LOCAL_ONLY=1`，全部 keyspace 可設為 `local`。未啟用時只有支援 local 的 keyspace 可用本機後端， `STORAGE_PRIMARY_MORNING_NOTE_LOG`、`STORAGE_PRIMARY_DAILY_SNAPSHOT_LOG`、`STORAGE_PRIMARY_RESTORE_REHEARSAL_LOG` 只在 SSD 模式支援 local，其他模式請保留 `vercel` 或設成 `gcs`。
