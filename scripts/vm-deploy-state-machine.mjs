// @ts-check

import crypto from 'node:crypto'
import { acquireDeploySingleFlightLock, redactDeployMessage } from './vm-deploy-state.mjs'

function isoNow(now = Date.now()) {
  return new Date(now).toISOString()
}

function isFullSha(value) {
  return /^[0-9a-f]{40}$/u.test(String(value || ''))
}

function isStaleTransition(error) {
  return error?.code === 'ESTALESTATE'
}

function createRunPatch(context, now, randomUUID) {
  return {
    runId: randomUUID(),
    targetSha: context.commit,
    branch: context.branch || 'main',
    deliveryId: context.delivery || null,
    skipDeepScan: context.skipDeepScan === true,
    createdAt: isoNow(now()),
    deadlineAt: null,
    lastCompletedStep: null,
    stagingDir: null,
    candidateRelease: null,
    previousRelease: null,
    previousVerifiedSha: null,
    oldServiceIdentity: null,
    verification: null,
    action: null,
    rollback: { attempts: 0, status: 'none', reason: null, release: null, verifiedAt: null },
    warnings: [],
    error: null,
  }
}

function pendingPatch(context) {
  return {
    pendingSha: context.commit || null,
    pendingDeliveryId: context.delivery || null,
    pendingBranch: context.commit ? context.branch || 'main' : null,
    pendingSkipDeepScan: context.skipDeepScan === true,
  }
}

export class DeployCrashInjectionError extends Error {
  constructor(message = 'injected deploy controller crash') {
    super(message)
    this.name = 'DeployCrashInjectionError'
    this.code = 'ECRASHINJECT'
  }
}

export function acceptDurableDeployment(
  store,
  context,
  { now = Date.now, randomUUID = crypto.randomUUID } = {}
) {
  if (!isFullSha(context.commit)) throw new Error('durable deploy requires a full 40-character SHA')
  for (let attempt = 0; attempt < 8; attempt += 1) {
    const current = store.read()
    if (
      context.delivery &&
      (context.delivery === current.deliveryId || context.delivery === current.lastDeliveryId)
    ) {
      return {
        runId: current.runId || current.lastRunId,
        targetSha: context.commit,
        queued: current.state !== 'idle',
        duplicate: true,
      }
    }
    if (context.delivery && context.delivery === current.pendingDeliveryId) {
      return { runId: current.runId, targetSha: context.commit, queued: true, duplicate: true }
    }
    if (current.state !== 'idle' && current.targetSha === context.commit) {
      return { runId: current.runId, targetSha: context.commit, queued: false, duplicate: true }
    }
    if (current.pendingSha === context.commit) {
      return { runId: current.runId, targetSha: context.commit, queued: true, duplicate: true }
    }
    try {
      if (current.state === 'idle') {
        const next = store.transition(
          'pulling',
          {
            ...createRunPatch(context, now, randomUUID),
            ...pendingPatch({}),
          },
          { expectedSequence: current.sequence }
        )
        store.append({
          type: 'accepted',
          runId: next.runId,
          targetSha: next.targetSha,
          state: next.state,
          outcome: 'active',
        })
        return { runId: next.runId, targetSha: next.targetSha, queued: false }
      }
      const next = store.transition(current.state, pendingPatch(context), {
        expectedSequence: current.sequence,
      })
      store.append({
        type: 'accepted',
        runId: next.runId,
        targetSha: context.commit,
        state: next.state,
        outcome: 'coalesced',
      })
      return { runId: next.runId, targetSha: context.commit, queued: true }
    } catch (error) {
      if (!isStaleTransition(error)) throw error
    }
  }
  throw Object.assign(new Error('durable acceptance lost repeated state races'), {
    code: 'ESTALESTATE',
  })
}

function errorRecord(error, phase) {
  return {
    phase,
    class: error?.code || error?.name || 'Error',
    exitCode: Number.isInteger(error?.exitCode) ? error.exitCode : null,
    redactedMessage: redactDeployMessage(error?.message),
  }
}

export class DurableDeployStateMachine {
  constructor({
    store,
    effects,
    stateRoot = store.root,
    now = Date.now,
    randomUUID = crypto.randomUUID,
    lockFactory = acquireDeploySingleFlightLock,
    verifyTimeoutMs = 180_000,
    rollbackLimitPerRun = 1,
    rollbackLimitPerHour = 2,
  }) {
    this.store = store
    this.effects = effects
    this.stateRoot = stateRoot
    this.now = now
    this.randomUUID = randomUUID
    this.lockFactory = lockFactory
    this.verifyTimeoutMs = verifyTimeoutMs
    this.rollbackLimitPerRun = rollbackLimitPerRun
    this.rollbackLimitPerHour = rollbackLimitPerHour
  }

  accept(context) {
    return acceptDurableDeployment(this.store, context, {
      now: this.now,
      randomUUID: this.randomUUID,
    })
  }

  transition(toState, patch = {}, expectedSequence = null) {
    const next = this.store.transition(
      toState,
      patch,
      expectedSequence == null ? {} : { expectedSequence }
    )
    this.store.append({
      type: 'transition',
      runId: next.runId,
      targetSha: next.targetSha,
      state: next.state,
      outcome: next.action?.status || null,
      phase: next.action?.name || null,
    })
    return next
  }

  writeAhead(stateName, actionName, patch = {}) {
    return this.transition(stateName, {
      ...patch,
      action: { name: actionName, status: 'intended', intendedAt: isoNow(this.now()) },
    })
  }

  completeAction(stateName, actionName, patch = {}) {
    return this.transition(stateName, {
      ...patch,
      lastCompletedStep: actionName,
      action: { name: actionName, status: 'completed', completedAt: isoNow(this.now()) },
    })
  }

  async invoke(actionName, stateName, effect, patch = {}) {
    const intended = this.writeAhead(stateName, actionName, patch)
    const result = await effect(intended)
    this.completeAction(stateName, actionName)
    return result
  }

  promotePending(initial) {
    let current = initial
    for (let attempt = 0; attempt < 8; attempt += 1) {
      if (!current.pendingSha) return null
      const context = {
        branch: current.pendingBranch || 'main',
        commit: current.pendingSha,
        delivery: current.pendingDeliveryId,
        skipDeepScan: current.pendingSkipDeepScan === true,
      }
      try {
        const next = this.transition(
          'pulling',
          {
            ...createRunPatch(context, this.now, this.randomUUID),
            ...pendingPatch({}),
            promotedFromPending: true,
          },
          current.sequence
        )
        this.store.append({
          type: 'accepted',
          runId: next.runId,
          targetSha: next.targetSha,
          state: next.state,
          outcome: 'promoted-pending',
        })
        return next
      } catch (error) {
        if (!isStaleTransition(error)) throw error
        current = this.store.read()
        if (!['idle', 'failed'].includes(current.state)) return current
      }
    }
    throw Object.assign(new Error('pending promotion lost repeated state races'), {
      code: 'ESTALESTATE',
    })
  }

  finishIdle(current, { outcome, verifiedSha = current.lastVerifiedSha, preservePending = true }) {
    let latest = current
    for (let attempt = 0; attempt < 8; attempt += 1) {
      const base = {
        state: 'idle',
        runId: null,
        targetSha: null,
        deliveryId: null,
        branch: null,
        skipDeepScan: false,
        lastRunId: latest.runId || latest.lastRunId || null,
        lastDeliveryId: latest.deliveryId || latest.lastDeliveryId || null,
        lastVerifiedSha: verifiedSha || null,
        lastOutcome: outcome,
        deadlineAt: null,
        stagingDir: null,
        candidateRelease: null,
        previousRelease: null,
        previousVerifiedSha: null,
        oldServiceIdentity: null,
        verification: null,
        action: null,
        rollback: { attempts: 0, status: 'none', reason: null, release: null, verifiedAt: null },
        warnings: latest.warnings || [],
        error: latest.error || null,
        promotedFromPending: false,
      }
      try {
        if (preservePending && latest.pendingSha) {
          const context = {
            branch: latest.pendingBranch || 'main',
            commit: latest.pendingSha,
            delivery: latest.pendingDeliveryId,
            skipDeepScan: latest.pendingSkipDeepScan === true,
          }
          const promoted = this.transition(
            'pulling',
            {
              ...base,
              ...createRunPatch(context, this.now, this.randomUUID),
              ...pendingPatch({}),
              lastVerifiedSha: verifiedSha || null,
              lastOutcome: outcome,
              promotedFromPending: true,
            },
            latest.sequence
          )
          this.store.append({
            type: 'accepted',
            runId: promoted.runId,
            targetSha: promoted.targetSha,
            state: promoted.state,
            outcome: 'promoted-pending',
          })
          return promoted
        }
        if (!preservePending) Object.assign(base, pendingPatch({}))
        return this.transition('idle', base, latest.sequence)
      } catch (error) {
        if (!isStaleTransition(error)) throw error
        latest = this.store.read()
      }
    }
    throw Object.assign(new Error('deploy finalization lost repeated state races'), {
      code: 'ESTALESTATE',
    })
  }

  async run() {
    const lock = this.lockFactory({ root: this.stateRoot })
    if (!lock) return { status: 'busy' }
    try {
      let iterations = 0
      while (iterations < 100) {
        iterations += 1
        const current = this.store.read()
        if (current.state === 'idle') {
          const promoted = this.promotePending(current)
          if (!promoted) return { status: 'idle', state: current }
          continue
        }
        if (current.state === 'failed' && current.rollback?.status !== 'required') {
          const promoted = this.promotePending(current)
          if (!promoted) return { status: 'failed', state: current }
          continue
        }
        try {
          await this.runState(current)
        } catch (error) {
          if (error?.code === 'ECRASHINJECT') throw error
          await this.handleFailure(this.store.read(), error)
        }
      }
      throw new Error('deploy controller exceeded transition limit')
    } finally {
      lock.release()
    }
  }

  async runState(state) {
    switch (state.state) {
      case 'reconciling':
        return this.reconcile(state)
      case 'pulling':
        return this.pull(state)
      case 'building':
        return this.build(state)
      case 'swapping':
        return this.swap(state)
      case 'reloading':
        return this.reload(state)
      case 'verifying':
        return this.verify(state)
      case 'recovering':
        return this.recover(state)
      case 'failed':
      case 'idle':
        return null
      default:
        throw new Error(`unsupported controller state: ${state.state}`)
    }
  }

  async reconcile(state) {
    const observed = await this.effects.reconcile?.(state)
    const resumeState = observed?.state || state.resumeState || 'failed'
    this.transition(resumeState, observed?.patch || {})
  }

  async pull(state) {
    if (!state.skipDeepScan) {
      const gate = await this.effects.checkDeepScan?.(state)
      if (gate?.gated)
        throw Object.assign(new Error(`deep-scan gate blocked deploy: ${gate.reason}`), {
          code: 'EDEEPSCAN',
        })
    }
    const oldServiceIdentity = await this.invoke(
      'capture-old-service-identity',
      'pulling',
      (intended) => this.effects.captureCurrentIdentity?.(intended)
    )
    const result = await this.invoke(
      'prepare-isolated-checkout',
      'pulling',
      (intended) => this.effects.prepareCheckout(intended),
      { oldServiceIdentity: oldServiceIdentity || null }
    )
    this.transition('building', {
      oldServiceIdentity: oldServiceIdentity || null,
      stagingDir: result.stagingDir,
      action: null,
    })
  }

  async build(state) {
    await this.invoke('install-dependencies', 'building', (intended) =>
      this.effects.installDependencies(intended)
    )
    await this.invoke('build-release', 'building', (intended) => this.effects.build(intended))
    const prepared = await this.invoke('copy-release', 'building', (intended) =>
      this.effects.prepareRelease(intended)
    )
    const candidateRelease = prepared.candidateRelease
    await this.invoke(
      'validate-release-manifest',
      'building',
      (intended) => this.effects.validateRelease({ ...intended, candidateRelease }),
      { candidateRelease }
    )
    const previousRelease = await this.effects.currentRelease()
    this.transition('swapping', {
      candidateRelease,
      previousRelease: previousRelease || null,
      previousVerifiedSha: state.lastVerifiedSha || state.previousVerifiedSha || null,
      action: null,
    })
  }

  async swap(state) {
    await this.effects.validateRelease(state)
    await this.invoke('assert-pm2-runtime-indirection', 'swapping', (intended) =>
      this.effects.assertRuntimeReady(intended)
    )
    const currentRelease = await this.effects.currentRelease()
    if (currentRelease !== state.candidateRelease) {
      await this.invoke('activate-release', 'swapping', (intended) =>
        this.effects.activateRelease(intended)
      )
    } else {
      this.completeAction('swapping', 'activate-release-reconciled')
    }
    this.transition('reloading', { action: null })
  }

  async reload(state) {
    const targetAlreadyRunning = await this.effects.targetIsRunning?.(state)
    if (!targetAlreadyRunning) {
      await this.invoke(
        'reload-services',
        'reloading',
        (intended) => this.effects.reloadServices(intended),
        { reloadStartedAt: state.reloadStartedAt || isoNow(this.now()) }
      )
    } else {
      this.completeAction('reloading', 'reload-services-reconciled')
    }
    try {
      await this.invoke('sync-nginx', 'reloading', (intended) => this.effects.syncNginx?.(intended))
    } catch (error) {
      if (this.effects.nginxSyncRequired === true) throw error
      const warning = `optional nginx sync failed: ${redactDeployMessage(error?.message)}`
      const latest = this.store.read()
      this.transition('reloading', { warnings: [...(latest.warnings || []), warning] })
      this.store.append({
        type: 'warning',
        runId: state.runId,
        targetSha: state.targetSha,
        state: 'reloading',
        warning,
      })
    }
    this.transition('verifying', {
      deadlineAt: state.deadlineAt || isoNow(this.now() + this.verifyTimeoutMs),
      verification: state.verification || { healthySince: null },
      action: null,
    })
  }

  async verify(state) {
    const intended = this.writeAhead('verifying', 'verify-release', {
      deadlineAt: state.deadlineAt || isoNow(this.now() + this.verifyTimeoutMs),
    })
    const result = await this.effects.verifyRelease(intended, {
      onProgress: async (progress) => {
        const latest = this.store.read()
        if (latest.state !== 'verifying' || latest.runId !== state.runId) return
        this.transition('verifying', {
          verification: { ...(latest.verification || {}), ...progress },
        })
      },
    })
    this.completeAction('verifying', 'verify-release', {
      verification: { ...(state.verification || {}), ...result, verified: true },
    })
    const postVerify = async (actionName, effect) => {
      try {
        await this.invoke(actionName, 'verifying', effect)
      } catch (error) {
        if (error?.code === 'ECRASHINJECT') throw error
        const warning = `${actionName} failed after health verification: ${redactDeployMessage(error?.message)}`
        const latest = this.store.read()
        this.transition('verifying', { warnings: [...(latest.warnings || []), warning] })
        this.store.append({
          type: 'warning',
          runId: latest.runId,
          targetSha: latest.targetSha,
          state: 'verifying',
          warning,
        })
      }
    }
    await postVerify('commit-success-history', (current) => this.effects.commitSuccess(current))
    await postVerify('cleanup-verified-releases', (current) =>
      this.effects.cleanupReleases(current)
    )
    if (this.effects.cleanupStaging) {
      await postVerify('cleanup-staging', (current) => this.effects.cleanupStaging(current))
    }
    const completed = this.store.read()
    const outcome = completed.warnings?.length ? 'succeeded-degraded' : 'succeeded'
    this.store.append({
      type: 'run-complete',
      runId: completed.runId,
      targetSha: completed.targetSha,
      state: 'verifying',
      outcome,
    })
    const next = this.finishIdle(completed, {
      outcome,
      verifiedSha: completed.targetSha,
    })
    if (this.effects.scheduleWebhookReload) {
      this.store.append({
        type: 'self-reload',
        runId: completed.runId,
        targetSha: completed.targetSha,
        state: 'idle',
        outcome: 'scheduled',
        phase: 'detached-after-success',
      })
      try {
        await this.effects.scheduleWebhookReload(completed)
      } catch (error) {
        this.store.append({
          type: 'self-reload',
          runId: completed.runId,
          targetSha: completed.targetSha,
          state: 'idle',
          outcome: 'failed-to-schedule',
          phase: 'detached-after-success',
          message: error?.message,
        })
      }
    }
    return next
  }

  async handleFailure(state, error) {
    const phase = state.state
    const postSwap = ['swapping', 'reloading', 'verifying', 'recovering'].includes(phase)
    const liveRelease = await this.effects.currentRelease?.().catch?.(() => null)
    const candidateIsLive = Boolean(
      state.candidateRelease && liveRelease && state.candidateRelease === liveRelease
    )
    const mustRecover = postSwap && (phase !== 'swapping' || candidateIsLive)
    const nextState = mustRecover ? 'recovering' : 'failed'
    const errorInfo = errorRecord(error, phase)
    this.transition(nextState, {
      error: errorInfo,
      rollback: mustRecover ? { ...(state.rollback || {}), status: 'required' } : state.rollback,
      action: null,
    })
    this.store.append({
      type: 'run-failed',
      runId: state.runId,
      targetSha: state.targetSha,
      state: nextState,
      outcome: mustRecover ? 'rollback-required' : 'failed-pre-swap',
      phase,
      errorClass: errorInfo.class,
      exitCode: errorInfo.exitCode,
      message: errorInfo.redactedMessage,
    })
    if (!mustRecover) {
      if (this.effects.cleanupStaging) {
        await this.invoke('cleanup-failed-staging', 'failed', (current) =>
          this.effects.cleanupStaging(current)
        )
      }
      this.finishIdle(this.store.read(), {
        outcome: 'failed-pre-swap',
        verifiedSha: state.lastVerifiedSha || null,
      })
    }
  }

  async recover(state) {
    const attempts = Number(state.rollback?.attempts || 0)
    const hourly = this.store.countRollbacksSince(this.now() - 3_600_000)
    const resumingAttempt = attempts > 0 && state.rollback?.status === 'restoring'
    let previousReleaseAvailable = true
    if (state.previousRelease) {
      try {
        previousReleaseAvailable = (await this.effects.previousReleaseAvailable?.(state)) === true
      } catch {
        previousReleaseAvailable = false
      }
    }
    if (
      (!resumingAttempt && attempts >= this.rollbackLimitPerRun) ||
      (!resumingAttempt && hourly >= this.rollbackLimitPerHour) ||
      !state.previousRelease ||
      !previousReleaseAvailable ||
      !isFullSha(state.previousVerifiedSha)
    ) {
      const reason = !state.previousRelease
        ? 'no previous verified release available'
        : !previousReleaseAvailable
          ? 'previous release missing'
          : attempts >= this.rollbackLimitPerRun
            ? 'per-run rollback limit reached'
            : hourly >= this.rollbackLimitPerHour
              ? 'per-hour rollback limit reached'
              : 'previous verified SHA unavailable'
      this.transition('failed', {
        rollback: { ...(state.rollback || {}), status: 'blocked', reason },
        error: errorRecord(new Error(reason), 'recovering'),
      })
      return
    }

    const rollbackAttempt = resumingAttempt ? attempts : attempts + 1
    const failedIdentity =
      state.rollbackOldIdentity || (await this.effects.captureCurrentIdentity?.(state)) || null
    let restoreIntent = this.writeAhead('recovering', 'restore-previous-release', {
      rollback: {
        ...(state.rollback || {}),
        attempts: rollbackAttempt,
        status: 'restoring',
        reason: null,
        release: state.previousRelease,
        journaled: resumingAttempt ? state.rollback?.journaled === true : false,
      },
      rollbackOldIdentity: failedIdentity,
    })
    if (restoreIntent.rollback?.journaled !== true) {
      this.store.append({
        type: 'rollback-attempt',
        runId: state.runId,
        targetSha: state.targetSha,
        state: 'recovering',
        outcome: 'started',
        rollback: true,
      })
      restoreIntent = this.transition('recovering', {
        rollback: { ...restoreIntent.rollback, journaled: true },
      })
    }
    await this.effects.restorePreviousRelease(restoreIntent)
    this.completeAction('recovering', 'restore-previous-release')
    await this.invoke(
      'reload-previous-services',
      'recovering',
      (intended) => this.effects.reloadPreviousServices(intended),
      { rollbackReloadStartedAt: isoNow(this.now()) }
    )
    this.transition('recovering', {
      deadlineAt: isoNow(this.now() + this.verifyTimeoutMs),
      verification: { healthySince: null },
    })
    const latest = this.store.read()
    const verification = await this.invoke('verify-rollback', 'recovering', (intended) =>
      this.effects.verifyRollback(intended, {
        targetSha: state.previousVerifiedSha,
        release: state.previousRelease,
        oldIdentity: latest.rollbackOldIdentity,
      })
    )
    const verifiedAt = verification?.verifiedAt || isoNow(this.now())
    const recovered = this.transition('failed', {
      rollback: {
        ...(latest.rollback || {}),
        attempts: rollbackAttempt,
        status: 'verified',
        reason: null,
        release: state.previousRelease,
        verifiedAt,
      },
      lastVerifiedSha: state.previousVerifiedSha,
      lastOutcome: 'failed-recovered',
      action: null,
    })
    this.store.append({
      type: 'rollback-complete',
      runId: state.runId,
      targetSha: state.targetSha,
      state: 'failed',
      outcome: 'verified',
      rollback: true,
    })
    if (this.effects.cleanupStaging) {
      await this.invoke('cleanup-recovered-staging', 'failed', (current) =>
        this.effects.cleanupStaging(current)
      )
    }
    // The failed target is terminal. A distinct coalesced SHA may run next; this run is never retried.
    this.finishIdle(recovered, {
      outcome: 'failed-recovered',
      verifiedSha: state.previousVerifiedSha,
    })
  }
}
