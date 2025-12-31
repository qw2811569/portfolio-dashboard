// @ts-check

import React, { useState } from 'react'
import ReactDOM from 'react-dom/client'
import '../../../src/index.css'
import '../../../src/globalTapTargets.css'
import { HoldingsSyncConflictBanner } from '../../../src/components/HoldingsSyncConflictBanner.jsx'
import { AuthExpiredOverlay } from '../../../src/components/common/AuthExpiredOverlay.jsx'
import { DataError } from '../../../src/components/common/DataError.jsx'
import { ConfirmDialog, TextFieldDialog } from '../../../src/components/common/Dialogs.jsx'
import { OverlayProvider } from '../../../src/components/common/AppOverlay.jsx'
import { UpstreamHealthBanner } from '../../../src/components/common/UpstreamHealthBanner.jsx'

const scenario = new URLSearchParams(window.location.search).get('scenario') || ''
const noop = () => {}

function FixtureShell({ children }) {
  return (
    <main
      data-testid="global-tap-target-fixture-root"
      style={{ width: 'min(720px, 100%)', margin: '0 auto', padding: 16 }}
    >
      {children}
    </main>
  )
}

function TextDialogFixture() {
  const [value, setValue] = useState('2330')
  return (
    <TextFieldDialog
      open
      title="輸入代號"
      subtitle="全域 tap target 測試"
      label="股票代號"
      value={value}
      onChange={(event) => setValue(event.target.value)}
      onSubmit={noop}
      onCancel={noop}
      submitLabel="儲存"
    />
  )
}

function ScenarioFixture() {
  switch (scenario) {
    case 'sync-conflict':
      return (
        <FixtureShell>
          <HoldingsSyncConflictBanner
            conflict={{ kind: 'concurrent-edit' }}
            adoptCloudHoldings={noop}
            overwriteCloudWithLocal={noop}
            saveManuallyMergedHoldings={noop}
          />
        </FixtureShell>
      )
    case 'upstream-health':
      return (
        <FixtureShell>
          <UpstreamHealthBanner
            banner={{
              kind: 'network',
              headline: '上游資料暫時無法連線',
              body: '目前保留最後一次完整資料。',
              action: 'retry',
              actionLabel: '重新取得',
            }}
            onRetryAll={noop}
          />
        </FixtureShell>
      )
    case 'auth-expired':
      return <AuthExpiredOverlay status="auth-required" reason="fixture" reloadPage={noop} />
    case 'data-error':
      return (
        <FixtureShell>
          <DataError
            status="offline"
            resource="fixture"
            retryBehavior="manual"
            onRetry={noop}
            onDismiss={noop}
          />
        </FixtureShell>
      )
    case 'confirm-dialog':
      return (
        <ConfirmDialog
          open
          title="確認操作"
          message="這是全域 tap target 測試。"
          onConfirm={noop}
          onCancel={noop}
        />
      )
    case 'text-dialog':
      return <TextDialogFixture />
    default:
      return (
        <FixtureShell>
          <div data-testid="global-tap-target-fixture-unknown">
            Unknown fixture: {scenario || '<empty>'}
          </div>
        </FixtureShell>
      )
  }
}

ReactDOM.createRoot(document.getElementById('root')).render(
  <React.StrictMode>
    <OverlayProvider>
      <ScenarioFixture />
    </OverlayProvider>
  </React.StrictMode>
)
