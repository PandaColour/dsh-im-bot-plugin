import { TASK_STATUS, TASK_TYPES } from './contracts.js'
import { sessionGapExpired } from './session-policy.js'

// The conversation owns a live ID or a claim on a background job, never both.
export function handoffBinding(binding, task, trigger, now) {
  const next = { ...binding, sessionId:'', pendingBranchJobId:task.id,
    forkJobId:task.id, forkTrigger:trigger, lastActiveMs:now }
  delete next.forkedFrom
  delete next.forkMode
  return next
}

export function matchesPending(binding, task) {
  return Boolean(task && binding?.pendingBranchJobId === task.id && !binding.sessionId
    && binding.key === task.conversationKey && task.runtimeType === TASK_TYPES.BRANCH
    && task.conversation?.channelId === binding.channelId
    && task.conversation.conversationId === binding.conversationId
    && task.workspace === binding.workspace && task.account === binding.account
    && task.conversation.kind === binding.kind
    && task.conversation.principal?.isOwner === binding.principal?.isOwner)
}

// Called synchronously before yielding to another message, including on restart.
// A successful job owns the final session and completion time only if still pending.
export function settleBinding(binding, task) {
  const next = { ...binding }
  delete next.pendingBranchJobId
  if (matchesPending(binding, task) && task.status === TASK_STATUS.DONE && task.sessionId) {
    next.sessionId = task.sessionId
    const finished = Date.parse(task.finishedAt)
    if (Number.isFinite(finished)) next.lastActiveMs = finished
  }
  return next
}

export function contextChanged(binding, task, template, config, now) {
  return sessionGapExpired(config, task.conversation.channelId, binding.lastActiveMs, now)
    || (binding.templateHash && binding.templateHash !== template.hash)
    || (binding.workspace && binding.workspace !== task.workspace)
    || (binding.account && binding.account !== task.account)
    || (binding.kind && binding.kind !== task.conversation.kind)
    || (binding.principal && binding.principal.isOwner !== task.conversation.principal.isOwner)
}

// A stalled native adapter must not hold the new foreground request forever.
// The host may finish creating a child after the deadline, so retire it then.
export async function copySession(branch, runtime, sourceId, cwd) {
  if (!branch?.available || !sourceId || runtime.hasCompletedTurn?.(sourceId) === false) return ''
  const copy = Promise.resolve(branch.fork({
    sourceSessionId: sourceId, sourceSession: runtime.getSession?.(sourceId), cwd,
  })).then(value => {
    const id = typeof value === 'string' ? value.trim() : ''
    return id === sourceId ? '' : id
  })
  const deadline = Promise.withResolvers()
  const timer = setTimeout(() => {
    deadline.reject(new Error('session fork timed out'))
    copy.then(id => { if (id) void runtime.releaseSession?.(id) }, () => {})
  }, 60_000)
  try {
    return await Promise.race([copy, deadline.promise])
  } finally {
    clearTimeout(timer)
  }
}
