import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import AppShellFrame from './components/AppShellFrame.jsx'
import { OverlayProvider } from './components/common/AppOverlay.jsx'
import { AuthSessionBoundary } from './components/common/AuthExpiredOverlay.jsx'
import { useAppRuntime } from './hooks/useAppRuntime.js'

// One QueryClient per app instance so every lazy panel and canonical AppShell
// workflow shares the same cache and mutation defaults.
//
// PR #432.1 (2026-06-10): added because the new ChipsPanel is the FIRST
// panel under the main AppShellFrame tree to call useQuery. Before this
// patch, /portfolio/me/research crashed with `No QueryClient set, use
// QueryClientProvider to set one` because main.jsx mounted App.jsx without a
// provider around the lazy panel tree.
const appQueryClient = new QueryClient({
  defaultOptions: {
    queries: {
      staleTime: 5 * 60 * 1000,
      retry: 1,
      refetchOnWindowFocus: false,
    },
    mutations: {
      retry: 0,
    },
  },
})

export default function App() {
  return (
    <QueryClientProvider client={appQueryClient}>
      <AuthSessionBoundary>
        <AuthenticatedApp />
      </AuthSessionBoundary>
    </QueryClientProvider>
  )
}

function AuthenticatedApp() {
  const runtime = useAppRuntime()
  return (
    <OverlayProvider>
      <AppShellFrame {...runtime} />
    </OverlayProvider>
  )
}
