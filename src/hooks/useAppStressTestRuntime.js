import { useCallback, useEffect, useState } from 'react'
import { useStressTestWorkflow } from './useStressTestWorkflow.js'
import { composeStressTestWorkflowArgs } from './useAppRuntimeComposer.js'

export function useAppStressTestRuntime({
  workflowArgs,
  analyzing,
  setAnalyzeStep,
  activePortfolioId = '',
}) {
  const scopeKey = String(activePortfolioId || '').trim()
  const [stressState, setStressState] = useState(() => ({
    scopeKey,
    testing: false,
    result: null,
    analyzeStep: '',
  }))
  const scopeChanged = stressState.scopeKey !== scopeKey
  const stressTesting = scopeChanged ? false : stressState.testing
  const stressResult = scopeChanged ? null : stressState.result
  const stressAnalyzeStep = scopeChanged ? '' : stressState.analyzeStep

  const setStressTesting = useCallback(
    (value) => {
      setStressState((current) =>
        current.scopeKey === scopeKey ? { ...current, testing: Boolean(value) } : current
      )
    },
    [scopeKey]
  )
  const setStressResult = useCallback(
    (value) => {
      setStressState((current) =>
        current.scopeKey === scopeKey ? { ...current, result: value } : current
      )
    },
    [scopeKey]
  )
  const setScopedAnalyzeStep = useCallback(
    (value) => {
      setStressState((current) =>
        current.scopeKey === scopeKey ? { ...current, analyzeStep: String(value || '') } : current
      )
    },
    [scopeKey]
  )
  useEffect(() => {
    if (!scopeChanged) return
    // eslint-disable-next-line react-hooks/set-state-in-effect -- portfolio identity invalidates the whole transient result atomically
    setStressState({ scopeKey, testing: false, result: null, analyzeStep: '' })
  }, [scopeChanged, scopeKey])

  useEffect(() => {
    setAnalyzeStep(stressAnalyzeStep)
  }, [setAnalyzeStep, stressAnalyzeStep])

  const { runStressTest } = useStressTestWorkflow(
    composeStressTestWorkflowArgs({
      ...workflowArgs,
      stressTesting,
      analyzing,
      setStressTesting,
      setAnalyzeStep: setScopedAnalyzeStep,
      setStressResult,
    })
  )

  return {
    stressTesting,
    stressResult,
    setStressResult,
    runStressTest,
  }
}
