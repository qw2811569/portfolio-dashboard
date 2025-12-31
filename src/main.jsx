import React from 'react'
import ReactDOM from 'react-dom/client'
import App from './App.jsx'
import './index.css'
import './globalTapTargets.css'
import { AuthExpiredOverlay } from './components/common/AuthExpiredOverlay.jsx'
import { installAuthFetchBoundary } from './lib/authFetchBoundary.js'
import { bootstrapRuntimeDiagnostics } from './lib/runtimeLogger.js'
import { retryBootstrapAuthSession } from './lib/authSession.js'
import { applyThemeVars } from './theme.js'

applyThemeVars()
bootstrapRuntimeDiagnostics()
installAuthFetchBoundary()

const root = ReactDOM.createRoot(document.getElementById('root'))
let appReady = false
let startupPromise = null

function renderApp() {
  appReady = true
  root.render(
    <React.StrictMode>
      <App />
    </React.StrictMode>
  )
}

function renderBooting() {
  root.render(
    <React.StrictMode>
      <div aria-live="polite" role="status" style={{ padding: 24 }}>
        正在驗證登入狀態…
      </div>
    </React.StrictMode>
  )
}

function renderAuthGate(result) {
  root.render(
    <React.StrictMode>
      <AuthExpiredOverlay
        status={result.status}
        reason={result.reason}
        reloadPage={() => void startAuthApplication()}
      />
    </React.StrictMode>
  )
}

function startAuthApplication() {
  if (appReady) return Promise.resolve()
  if (startupPromise) return startupPromise

  renderBooting()
  const activeStartup = retryBootstrapAuthSession()
    .then((result) => {
      if (result.status === 'ready') renderApp()
      else renderAuthGate(result)
    })
    .finally(() => {
      if (startupPromise === activeStartup) startupPromise = null
    })
  startupPromise = activeStartup
  return activeStartup
}

void startAuthApplication()
