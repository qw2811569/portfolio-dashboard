import { useLocalBackupWorkflow } from './useLocalBackupWorkflow.js'
import { composeLocalBackupWorkflowArgs } from './useAppRuntimeComposer.js'

export function useAppLocalBackupRuntime({
  workflowArgs,
  portfolioTransitionRef,
  cloudSyncStateRef,
  livePortfolioSnapshot,
  readingsOwner,
  dailyReportWrite,
  readPortfolioSnapshot,
  backupImportPause,
}) {
  return useLocalBackupWorkflow({
    ...composeLocalBackupWorkflowArgs(workflowArgs),
    portfolioTransitionRef,
    cloudSyncStateRef,
    liveSnapshot: livePortfolioSnapshot,
    readingsOwner,
    dailyReportWrite,
    readPortfolioSnapshot,
    importPause: backupImportPause,
  })
}
