# portfolio-dashboard

## Local Setup

1. 安裝依賴：`npm ci`
2. 複製環境變數範本並設定儲存後端：支援 local 的 keyspace 可設為 `local`；但 `STORAGE_PRIMARY_MORNING_NOTE_LOG`、`STORAGE_PRIMARY_DAILY_SNAPSHOT_LOG`、`STORAGE_PRIMARY_RESTORE_REHEARSAL_LOG` 不能設成 local，因為 append-log 沒有 local adapter，請保留 `vercel` 或設成 `gcs`。
