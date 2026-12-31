import { randomUUID } from 'node:crypto'
import {
  TASK_STATUS,
  TASK_TYPES,
  conversationKey,
  errorText,
  nowIso,
} from './contracts.js'
import { answerPayload, FINAL_ANSWER_CORRECTION, parseFinalAnswer } from './final-answer.js'
import { preparePrompt, promptMetadata } from './prompt.js'
import { firstTurn, nextTurn, roundPolicy } from './continue.js'
import { clearWorkerState } from './worker-state.js'
import { ExpertRegistry } from './experts.js'
import { isAnalysisOnly, requestedExperts } from './expert-tools.js'
import { DurationStats } from './duration-stats.js'
import { redactTaskText } from './redact-task-text.js'
import { contextChanged, copySession, handoffBinding, matchesPending, settleBinding } from './handoff.js'

function defaultLogger(level, message, meta) {
  const line = `[task-orchestrator] ${message}`
  if (level === 'error') console.error(line, meta || '')
  else if (level === 'warn') console.warn(line, meta || '')
}

export class TaskOrchestrator {
  constructor({
    channel,
    runtime,
    history,
    events,
    store,
    workspaces,
    config = {},
    clock = () => Date.now(),
    logger = defaultLogger,
    scheduler = null,
    branch = null,
  }) {
    if (!channel) throw new Error('channel is required')
    if (!runtime) throw new Error('runtime is required')
    if (!store) throw new Error('store is required')
    if (!workspaces) throw new Error('workspaces is required')
    this.channel = channel
    this.runtime = runtime
    this.store = store
    this.history = history
    this.events = events
    if (events?.dir) this.registry = new ExpertRegistry(events.dir, channel, runtime.models)
    this.workspaces = workspaces
    this.config = {
      foregroundSeconds: 300,
      progressSeconds: 1800,
      formatCorrectionAttempts: 2,
      sessionRetries: 1,
      branchNotice: '任务转后台执行',
      ...config,
    }
    this.clock = clock
    this.log = typeof logger === 'function' ? logger : (level, ...args) => logger?.[level]?.(...args)
    this.scheduler = scheduler
    this.branch = branch
    this.durationStats = new DurationStats({
      store, clock, classifier: runtime.backgroundFor?.(channel.id),
      getResponseRoot: () => this.workspaces.root,
      contextFor: task => history?.beforeTask?.(channel, task) || [],
    })
    this.lanes = new Map()
    this.pendingBatches = new Map()
    this.tasks = new Map()
    this.taskLocks = new Map()
    this.timers = new Set()
    this.stopped = false
  }

  async send(conversation, payload) {
    await this.channel.send(conversation, payload)
    this.history?.record(this.channel, conversation, 'bot', payload)
  }

  async _sendTask(task, payload, { modelReply = false } = {}) {
    if (task.botAccount && task.botAccount !== this.channel.profile) return
    const lark = this.channel.id === 'lark'
    const branch = task.runtimeType === TASK_TYPES.BRANCH || task._delayNotified
    // A running branch keeps its original trigger, but picks up chat preferences at delivery.
    let quote = task.messageId && payload.text?.trim() && (branch || (lark && modelReply))
    if (quote && lark && this.history?.quoteReplies) {
      try { quote = this.history.quoteReplies(this.channel, task.conversation.conversationId) }
      catch (error) {
        this.log('warn', 'quote preference unavailable', errorText(error))
        quote = false
      }
    }
    await this.send(task.conversation, quote ? { ...payload, replyTo: task.messageId } : payload)
  }

  async notifyExpertRoute(task, text) {
    if (this.stopped || task.account !== this.registry?.account) return
    await this._sendTask(task, {text}, {modelReply:true})
      .catch(error => this.log('warn','expert route notice failed',errorText(error)))
  }

  async recoverBranches() {
    // A completed job might have been saved just before a previous host stopped.
    for (const binding of Object.values(this.store.data?.conversations || {})) {
      if (!binding.pendingBranchJobId || binding.channelId !== this.channel.id) continue
      const task = this.status(binding.pendingBranchJobId)
      if (task?.botAccount && task.botAccount !== this.channel.profile) continue
      if (matchesPending(binding, task) && task.status === TASK_STATUS.BACKGROUND) continue
      this.store.setConversation(binding.key, settleBinding(binding, task))
    }
    // A channel reconnect can happen while this process still owns live tasks.
    for (const task of this.store.listTasks({ runtimeType: TASK_TYPES.BRANCH, status: TASK_STATUS.BACKGROUND })) {
      if (task.conversation?.channelId !== this.channel.id || this.tasks.has(task.id)) continue
      if (task.botAccount && task.botAccount !== this.channel.profile) continue
      // Persist before attempting notification. Never replay a task after restart.
      for (const e of Object.values(task.experts || {})) {
        if (e.status === 'running') e.status = TASK_STATUS.INTERRUPTED
      }
      this._save(task, { status: TASK_STATUS.INTERRUPTED, finishedAt: nowIso(this.clock), error: 'interrupted' })
      if (!task.botAccount || !this.store.getConversation(task.conversationKey)) continue
      await this._sendTask(task, { text: `后台任务因服务重启中断（Job ID: ${task.id}），如需继续请重新发起。` })
        .catch(error => this.log('warn', 'interruption notice failed', errorText(error)))
    }
  }

  async handleIncoming(message) {
    if (this.stopped) return null
    const conversation = normalizeConversation(message)
    const key = conversationKey(conversation)
    if (this.store.markSeen(key, message.messageId)) return null
    const original = message.text
    if (typeof original !== 'string') return null
    const text = original.trim()
    if (!text) return null
    const historySeq = this.history?.record(this.channel, conversation, 'user', { text: original, messageId: message.messageId })
    if (await this._command(conversation, text)) return null
    if (!this.channel.chatContext) {
      return this._serial(key, () => this._runDefault(conversation, text, message.messageId, historySeq))
    }
    const {messageId, createTime, quoteId, mentions} = message
    return this._queueIncoming(conversation, {messageId, text, historySeq, createTime, quoteId, mentions})
  }

  // Only coalesce adjacent messages that are waiting for an occupied lane.
  // Never change the input of a running task or mix principals and explicit commands.
  _queueIncoming(conversation, event) {
    const {key, kind, principal} = conversation
    const queue = this.pendingBatches.get(key) || []
    const previous = queue.at(-1)
    const profile = this.channel.profile
    const merge = !event.text.startsWith('/') && this.lanes.has(key)
    if (merge && previous?.merge && previous.profile === profile && previous.events.length < 50
        && previous.conversation.kind === kind && previous.conversation.principal.id === principal.id
        && previous.conversation.principal.isOwner === principal.isOwner) {
      previous.events.push(event)
      return previous.result
    }
    const batch = {conversation, profile, merge, events:[event]}
    this.pendingBatches.set(key,queue)
    queue.push(batch)
    batch.result = this._serial(key, () => {
      queue.shift()
      if (!queue.length) this.pendingBatches.delete(key)
      const events = batch.events.filter(e=>!e.recalled && e.text)
      if (this.stopped || !events.length || profile !== this.channel.profile) return null
      const last = events.at(-1)
      const text = events.map(e=>e.text).join('\n')
      return this._runDefault(conversation, text, last.messageId, last.historySeq, events)
    })
    return batch.result
  }

  _updatePending({conversationId, messageId}, patch) {
    if (!messageId) return
    for (const queue of this.pendingBatches.values()) {
      for (const batch of queue) {
        if (conversationId && conversationId !== batch.conversation.conversationId) continue
        const event = batch.events.find(e=>e.messageId===messageId)
        if (event) Object.assign(event,patch)
      }
    }
  }

  async schedule({ conversation, title, text, timing, tool }) {
    if (!this.scheduler) throw new Error('定时任务调度器不可用')
    const normalized = normalizeConversation(conversation)
    const workspace = await this.workspaces.ensure(normalized, this.durationStats)
    const binding = { ...normalized, metadata: promptMetadata(normalized), workspace }
    const task = this.scheduler.add({ conversation: binding, title, text, timing, tool })
    if (!this.store.getConversation(binding.key)) {
      this.store.setConversation(binding.key, { ...binding, scheduleOnly: true })
    }
    return task
  }

  async cancel(taskId) {
    const task = this.tasks.get(taskId) || this.store.getTask(taskId)
    if (!task) throw new Error(`task not found: ${taskId}`)
    if ([TASK_STATUS.DONE, TASK_STATUS.FAILED, TASK_STATUS.CANCELED, TASK_STATUS.INTERRUPTED].includes(task.status)) {
      return task
    }
    const next = this._save(task, {
      status: TASK_STATUS.CANCELED,
      finishedAt: nowIso(this.clock),
      error: 'canceled',
    })
    this._clearTaskTimers(taskId)
    this.runtime.experts?.cancel(task)
    try {
      await this.runtime.cancel(task.sessionId)
      if (task.runtimeType === TASK_TYPES.BRANCH && !task._copying) void this.runtime.releaseSession?.(task.sessionId)
    } catch (error) {
      this.log('warn', 'cancel runtime failed', errorText(error))
    }
    await this._sendTask(task, {
      text: `后台任务已终止（Job ID: ${taskId}）。`,
    }).catch(error => this.log('warn', 'cancel notice failed', errorText(error)))
    return next
  }

  list({ conversationKey: key = '', status = '', runtimeType = '' } = {}) {
    return this.store.listTasks({ conversationKey: key, status, runtimeType })
  }

  status(taskId) {
    return this.tasks.get(taskId) || this.store.getTask(taskId)
  }

  async handleRecall({ messageId, conversationId } = {}) {
    if (!messageId) return null
    this._updatePending({messageId,conversationId},{recalled:true})
    this.history?.change(this.channel, { messageId, conversationId }, 'recalled')
    const task = this.store.listTasks({}).find(item => (item.messageId === String(messageId) || item.messageIds?.includes(String(messageId)))
      && item.conversation?.channelId === this.channel.id
      && (!conversationId || item.conversation?.conversationId === conversationId)
      && [TASK_STATUS.QUEUED, TASK_STATUS.RUNNING, TASK_STATUS.BACKGROUND].includes(item.status))
    if (!task) return null
    // The message may have left the batching queue but still be waiting for
    // acknowledgement or chat context. Do not consume a live handoff for it.
    if (task.status === TASK_STATUS.QUEUED) {
      return this._save(this.status(task.id), {
        status: TASK_STATUS.CANCELED, finishedAt: nowIso(this.clock), error: 'recalled',
      })
    }
    return this.cancel(task.id)
  }

  /**
   * The bot left or the group was disbanded: stop work for that conversation
   * and remove its workspace so orphaned chat directories do not linger.
   */
  async handleGroupRemoved(event = {}) {
    const { channelId, conversationId } = event
    if (channelId !== this.channel.id || !conversationId) return null
    let key
    try {
      key = conversationKey({ channelId, conversationId })
    } catch {
      return null
    }
    const existing = this.store.getConversation(key)
    if (existing && existing.kind !== 'group') return null
    for (const batch of this.pendingBatches.get(key) || []) batch.events.length = 0
    // Stop in-flight work immediately; otherwise cleanup would wait behind a
    // long-running message lane in _serial.
    await this._cancelConversationTasks(key)
    return this._serial(key, async () => {
      await this._cancelConversationTasks(key)
      const binding = this.store.getConversation(key)
      if (binding && binding.kind !== 'group') return null
      const conversation = { channelId, conversationId, kind: 'group' }
      let cleanup
      try {
        cleanup = await this.workspaces.remove(conversation)
      } catch (error) {
        cleanup = { removed: false, reason: 'error', error: errorText(error) }
        this.log('warn', 'group workspace cleanup failed', errorText(error))
      }
      if (cleanup.removed && this.workspaces.root) {
        await clearWorkerState(this.workspaces.root, conversationId)
          .catch(error => this.log('warn', 'group prompt cleanup failed', errorText(error)))
      }
      this.history?.change(this.channel, { conversationId }, 'removed')
      this.store.removeConversation(key)
      return { conversationKey: key, ...cleanup }
    })
  }

  async _cancelConversationTasks(key) {
    const active = this.store.listTasks({ conversationKey: key })
      .filter(task => [TASK_STATUS.QUEUED, TASK_STATUS.RUNNING, TASK_STATUS.BACKGROUND].includes(task.status))
    for (const stored of active) {
      const task = this.tasks.get(stored.id) || stored
      this._clearTaskTimers(task.id)
      this.runtime.experts?.cancel(task)
      this._save(task, {
        status: TASK_STATUS.CANCELED,
        finishedAt: nowIso(this.clock),
        error: 'group removed',
      })
      try {
        if (task.sessionId) {
          await this.runtime.cancel(task.sessionId)
          if (!task._copying) void this.runtime.releaseSession?.(task.sessionId)
        }
      } catch (error) {
        this.log('warn', 'cancel task for removed group failed', errorText(error))
      }
    }
  }

  /**
   * Reconcile stored group conversations against the platform's active group
   * list (used when a removal event was missed while the Host was offline).
   */
  async reconcileGroupRemovals(activeGroupIds = []) {
    const active = new Set([...activeGroupIds].map(id => String(id)))
    const stale = Object.values(this.store.data?.conversations || {})
      .filter(binding => binding?.kind === 'group'
        && String(binding.channelId || '') === String(this.channel?.id || '')
        && !active.has(String(binding.conversationId || '')))
    const results = []
    for (const binding of stale) {
      results.push(await this.handleGroupRemoved({
        channelId: binding.channelId,
        conversationId: binding.conversationId,
      }))
    }
    return results
  }

  handleUpdated(event = {}) {
    if (typeof event.text === 'string') this._updatePending(event,{text:event.text.trim()})
    this.history?.change(this.channel, event, 'edited')
  }

  async shutdown() {
    this.stopped = true
    for (const task of this.tasks.values()) this.runtime.experts?.cancel(task)
    for (const timer of this.timers) {
      clearTimeout(timer)
      clearInterval(timer)
    }
    this.timers.clear()
    if (this.runtime.shutdown) await this.runtime.shutdown()
  }

  _serial(key, fn) {
    const previous = this.lanes.get(key) || Promise.resolve()
    const next = previous.catch(() => {}).then(fn)
    this.lanes.set(key, next)
    next.finally(() => {
      if (this.lanes.get(key) === next) this.lanes.delete(key)
    }).catch(() => {})
    return next
  }


  /** Add the channel's acknowledgement reaction before the Agent starts; best effort. */
  async _acknowledge(conversation, messageId) {
    const emoji = this.config.ackEmoji === undefined ? 'Get' : this.config.ackEmoji
    if (!emoji || !messageId) return
    const react = this.channel?.react
    if (typeof react !== 'function') return
    try {
      await react.call(this.channel, messageId, emoji)
    } catch (error) {
      this.log('warn', 'ack reaction failed', errorText(error))
    }
  }

  async _runDefault(conversation, text, messageId, historySeq, events) {
    const key = conversationKey(conversation)
    const requestedAt = Number(this.clock())
    const workspace = await this.workspaces.ensure(conversation, this.durationStats)
    const binding = this.store.getConversation(key)
    if (!binding || binding.scheduleOnly) {
      await this.events?.dispatch({
        type: 'first_chat', chatId: conversation.conversationId, eventId: messageId,
        userId: conversation.principal.id, workspace,
        role: conversation.kind === 'group' ? 'group' : conversation.principal.isOwner ? 'owner' : 'other',
      })
    }
    const task = this._createTask({
      runtimeType: TASK_TYPES.DEFAULT,
      conversationKey: key,
      conversation,
      workspace,
      alias: '',
      messageId, historySeq,
      command: text,
    })
    if (events?.length > 1) task.messageIds = events.map(e=>e.messageId)
    await this._acknowledge(conversation, messageId)
    if (task.status === TASK_STATUS.CANCELED) return task
    const policy = roundPolicy(this.channel, conversation, this.config)
    task._round = 1
    task._ackOnly = policy.groupHint
    if (this.registry) {
      const roles = this.registry.list(conversation)
      task._requests = requestedExperts(text, roles, this.registry.isOwner(conversation))
      if (task._requests.some(r => !r.task || !roles.some(role => role.id === r.id))) {
        return this._finish(task, { ok: false, error: '专家不可用或缺少任务内容。' })
      }
    }
    // Do not feed history to the command parser, expert keyword matching, or the job store.
    const body = events ? await this.channel.chatContext.build(conversation,events) : text
    if (task.status === TASK_STATUS.CANCELED || this.stopped) return task
    const input = firstTurn(body, policy)
    let template
    try {
      template = preparePrompt({ responseRoot: this.workspaces.root, workspace, conversation, channel: this.channel })
    } catch (error) {
      this.log('warn', 'IM template read failed', errorText(error))
      return this._finish(task, { ok: false, error: '无法读取会话模板，请联系机器人管理员。' })
    }
    // Context lookup and acknowledgement may have raced a background completion.
    const active = this.store.getConversation(key) || {}
    const changed = contextChanged(active, task, template, this.config, requestedAt)
    const fresh = Boolean(active.sessionId && changed)
    let resumeId = fresh ? '' : active.sessionId || ''
    if (active.pendingBranchJobId) {
      resumeId = await this._claimPending(task, active, changed)
      if (task.status === TASK_STATUS.CANCELED || this.stopped) {
        if (resumeId) void this.runtime.releaseSession?.(resumeId)
        return task
      }
    }
    const session = await this.runtime.start({
      conversation, workspace, template, task, text: input,
      sessionId: resumeId, fresh,
    })
    if (task.status === TASK_STATUS.CANCELED) {
      await this.runtime.cancel(session.sessionId)
      return task
    }
    this._bindSession(task, session.sessionId, resumeId, template)
    if (fresh && session.sessionId && session.sessionId !== active.sessionId) {
      void this.runtime.releaseSession?.(active.sessionId)
    }
    this._save(task, { status: TASK_STATUS.RUNNING, startedAt: nowIso(this.clock) })

    // Only the foreground wait is released on fork. A single completion path
    // owns the original result, even when timeout and branch_fork race.
    const detached = Promise.withResolvers()
    task._detach = () => detached.resolve(task)
    this._armTimeout(task)
    const completion = session.result
      .then(result => this._completeTask(task, session, result, input, policy, template))
      .catch(error => this._finish(task, { ok: false, error: errorText(error) }))
    try {
      return await Promise.race([completion, detached.promise])
    } finally {
      delete task._detach
    }
  }

  _armTimeout(task) {
    if (task.status !== TASK_STATUS.RUNNING) return
    this._clearTaskTimers(task.id)
    const timer = setTimeout(() => {
      this._forkTask(task, { trigger: 'timeout' })
        .catch(error => this.log('warn', 'timeout fork failed', errorText(error)))
    }, this.config.foregroundSeconds * 1000)
    timer.unref?.()
    this.timers.add(timer)
    task._timeoutTimer = timer
  }

  activeBranchCount(conversationKey) {
    return this.store.listTasks({ conversationKey })
      .filter(item => item.runtimeType === TASK_TYPES.BRANCH)
      .filter(item => [TASK_STATUS.RUNNING, TASK_STATUS.BACKGROUND].includes(item.status))
      .length
  }

  taskForSession(sessionId) {
    const id = String(sessionId || '')
    if (!id) return null
    for (const task of this.tasks.values()) {
      if (task.sessionId === id && [TASK_STATUS.RUNNING, TASK_STATUS.BACKGROUND].includes(task.status)) return task
    }
    return null
  }

  async forkForSession(sessionId, { alias = '', trigger = 'agent' } = {}) {
    const task = this.taskForSession(sessionId)
    if (!task) return { ok: false, activated: false, reason: 'no_task', message: '没有可 fork 的当前任务' }
    return this._forkTask(task, { alias, trigger })
  }

  async _withTaskLock(taskId, fn) {
    const previous = this.taskLocks.get(taskId) || Promise.resolve()
    let release
    const gate = new Promise(resolve => { release = resolve })
    const queued = previous.then(() => gate)
    this.taskLocks.set(taskId, queued)
    await previous.catch(() => {})
    try {
      return await fn()
    } finally {
      release()
      if (this.taskLocks.get(taskId) === queued) this.taskLocks.delete(taskId)
    }
  }

  async _notifyDelay(task, message = '长时间任务，响应将延迟...') {
    if (task._delayNotified) return
    task._delayNotified = true
    await this._sendTask(task, { text: message })
      .catch(error => this.log('warn', 'delay notice failed', errorText(error)))
  }

  async _notifyBackground(task) {
    if (task._backgroundNotified) return
    task._backgroundNotified = true
    const title = String(task.alias || '').trim() || task.command
    const line = title.split(/[\r\n\u2028\u2029]/u, 1)[0].replace(/\s+/g, ' ').trim()
    const chars = Array.from(line)
    const label = chars.length > 40 ? chars.slice(0, 40).join('') + '…' : line
    await this._sendTask(task, {
      text: `「${label}」${this.config.branchNotice}，branch jobID = ${task.id}`,
    }).catch(error => this.log('warn', 'background notice failed', errorText(error)))
  }

  _detachTask(task) {
    this._clearTaskTimers(task.id)
    this._startProgress(task)
    task._detach?.()
    void this._notifyBackground(task)
  }

  _bindSession(task, id, resumeId, template) {
    task.sessionId = id || ''
    if (!id) return
    const { conversation, conversationKey: key, workspace } = task
    const binding = this.store.getConversation(key) || {}
    if (!resumeId || resumeId !== id) {
      delete binding.forkedFrom
      delete binding.forkJobId
      delete binding.forkTrigger
      delete binding.lastActiveMs
    }
    delete binding.pendingBranchJobId
    this.store.setConversation(key, {
      ...binding, workspace, sessionId: id, key, account: task.account, scheduleOnly: false,
      templateHash: template.hash, metadata: promptMetadata(conversation),
      principal: conversation.principal, kind: conversation.kind,
      channelId: conversation.channelId, conversationId: conversation.conversationId,
    })
  }

  async _claimPending(task, binding, changed) {
    const key = task.conversationKey
    const source = this.status(binding.pendingBranchJobId)
    const valid = matchesPending(binding, source) && !changed
    const claimed = settleBinding(binding, valid ? source : null)
    // Consume the claim before the first await. A may finish while we copy it.
    this.store.setConversation(key, claimed)
    if (!valid || claimed.sessionId) return claimed.sessionId || ''
    if (source.status !== TASK_STATUS.BACKGROUND || !this.tasks.has(source.id)) return ''

    let child = ''
    source._copying = true
    try {
      child = await copySession(this.branch, this.runtime, source.sessionId, task.workspace)
    } catch (error) {
      this.log('warn', 'cannot copy active branch, starting a fresh session', errorText(error))
    } finally {
      delete source._copying
      if (source.status !== TASK_STATUS.BACKGROUND) void this.runtime.releaseSession?.(source.sessionId)
    }

    const current = this.store.getConversation(key)
    if (this.stopped || task.status === TASK_STATUS.CANCELED || current?.forkJobId !== source.id) {
      if (child) void this.runtime.releaseSession?.(child)
      if (task.status !== TASK_STATUS.CANCELED) {
        this._save(task, { status: TASK_STATUS.CANCELED, finishedAt: nowIso(this.clock), error: 'handoff superseded' })
      }
      return ''
    }
    // Classification or completion may already have updated the stored job.
    const patch = { forkedSessionId: child, forkMode: child ? 'fork' : 'new_session' }
    Object.assign(source, patch)
    this.store.setTask(source.id, { ...this.store.getTask(source.id), ...patch },
      child ? { ...current, sessionId: child, forkedFrom: source.sessionId } : undefined)
    return child
  }

  async _forkTask(task, { alias = '', trigger = 'agent' } = {}) {
    return this._withTaskLock(task.id, async () => {
      if (task.runtimeType === TASK_TYPES.BRANCH) {
        return { ok: true, activated: true, already: true, jobId: task.id,
          forkedSessionId: task.forkedSessionId || '', trigger: task.forkTrigger }
      }
      if (task.status !== TASK_STATUS.RUNNING) {
        return { ok: true, activated: false, reason: 'already_done', jobId: task.id, message: '任务已经完成' }
      }
      const unavailable = !this.branch
      if (unavailable || this.activeBranchCount(task.conversationKey) >= 5) {
        await this._notifyDelay(task)
        return { ok: !unavailable, activated: false, reason: unavailable ? 'unavailable' : 'branch_limit',
          jobId: task.id, message: '长时间任务，响应将延迟...' }
      }
      // No await between the slot check, atomic publication and releasing the lane.
      const binding = this.store.getConversation(task.conversationKey)
      if (!binding || binding.sessionId !== task.sessionId) {
        return { ok: false, activated: false, reason: 'stale_session', jobId: task.id }
      }
      this._save(task, {
        runtimeType: TASK_TYPES.BRANCH, status: TASK_STATUS.BACKGROUND,
        forkedSessionId: '', forkTrigger: trigger, alias: redactTaskText(alias || task.alias),
      }, handoffBinding(binding, task, trigger, Number(this.clock())))
      this._detachTask(task)
      return { ok: true, activated: true, jobId: task.id, trigger, forkedSessionId: '' }
    })
  }

  async _completeTask(task, session, current, originalText, policy, template) {
    const maxCorrections = Math.max(0, Number(this.config.formatCorrectionAttempts ?? 2))
    let corrections = 0
    let restarted = false
    let round = 1
    while (!this.stopped && task.status !== TASK_STATUS.CANCELED) {
      if (!current?.ok) {
        // Replaying the original input after a continuation could repeat side effects.
        if (current?.noReplay || corrections > 0 || round !== 1 || restarted || task.experts || task.runtimeType === TASK_TYPES.BRANCH || !(Number(this.config.sessionRetries) > 0)) {
          return this._finish(task, { ok: false, error: current?.error || 'task failed' })
        }
        restarted = true
        session = await this._restartSession(task, originalText, template)
        if (!session) return this._finish(task, current)
        current = await session.result
        continue
      }
      if (current.routeNotice) {
        await this._sendTask(task, {text:current.routeNotice}, {modelReply:true})
          .catch(error => this.log('warn','model notice failed',errorText(error)))
      }
      if (task._expert?.rejected) return this._finish(task, { ok: false, error: task._expert.rejected })
      if (task.experts && Object.values(task.experts).some(e => e.status !== 'completed')) {
        const reports = Object.entries(task.experts).map(([name, e]) =>
          name + (e.status === 'completed' ? ' 回执' : ' 未完成') + ' ' + (e.summary || '缺少回执').slice(0, 1500))
        return this._finish(task, { ok: false, error: reports.join('\n') })
      }
      const parsed = parseFinalAnswer(current.text)
      let followup
      if (!parsed.ok) {
        if (corrections >= maxCorrections) {
          return this._finish(task, { ok: false, error: '模型回复格式错误：无法解析 final_answer' })
        }
        corrections++
        followup = FINAL_ANSWER_CORRECTION
      } else {
        const { answer } = parsed
        followup = nextTurn(answer, round, policy)
        if ((!task._ackOnly || !followup) && task._requests?.some(({ id }) => !task.experts?.[id])) {
          return this._finish(task, { ok: false, error: '未收到指定专家的回执，请核实任务状态。' })
        }
        const exhausted = answer.continue && round >= policy.limit
        if (!followup && !exhausted) return this._finish(task, { ok: true, answer })
        if (answer.action) {
          await this._sendTask(task, answerPayload(answer), { modelReply: true })
            .catch(error => this.log('warn', 'progress delivery failed', errorText(error)))
        }
        if (this.stopped || task.status === TASK_STATUS.CANCELED) return task
        if (exhausted) {
          return this._finish(task, { ok: false, error: `任务未完成，已达到续轮上限（共 ${policy.limit} 轮）。` })
        }
        task._round = ++round
        if (task._ackOnly) {
          task._ackOnly = false
          this.runtime.beginBusiness?.(task)
        }
        this._armTimeout(task)
        if (task.runtimeType === TASK_TYPES.BRANCH) followup += ' 当前任务已转后台，继续执行，无需再次调用 branch_fork。'
        corrections = 0
      }
      try {
        session = await session.followup(followup, { correction: !parsed.ok })
        current = await session.result
      } catch (error) {
        current = { ok: false, error: errorText(error) }
      }
    }
    return task
  }

  async _restartSession(task, text, template) {
    // Serialize only startup and ID publication with fork, never the model turn.
    return this._withTaskLock(task.id, async () => {
      if (task.status !== TASK_STATUS.RUNNING || task.runtimeType !== TASK_TYPES.DEFAULT) return null
      const next = await this.runtime.start({
        conversation: task.conversation,
        workspace: task.workspace,
        sessionId: '',
        template, text, task,
        fresh: true,
      })
      if (task.status === TASK_STATUS.CANCELED) {
        await this.runtime.cancel(next.sessionId)
        return null
      }
      this._bindSession(task, next.sessionId, '', template)
      this._save(task, { sessionId: task.sessionId })
      return next
    })
  }

  async _finish(task, result) {
    return this._withTaskLock(task.id, () => this._finishUnlocked(task, result))
  }

  async _finishUnlocked(task, result) {
    if (task.status === TASK_STATUS.CANCELED || task.status === TASK_STATUS.DONE) return task
    this._clearTaskTimers(task.id)
    if (task.runtimeType === TASK_TYPES.DEFAULT && task.sessionId) {
      const binding = this.store.getConversation(task.conversationKey)
      if (binding?.sessionId === task.sessionId) {
        this.store.setConversation(task.conversationKey, { ...binding, lastActiveMs: Number(this.clock()) })
      }
    }
    if (!result?.ok) {
      const done = this._save(task, {
        status: TASK_STATUS.FAILED,
        finishedAt: nowIso(this.clock),
        error: redactTaskText(result?.error || 'task failed'),
      })
      await this._sendTask(task, {
        text: `任务失败（Job ID: ${task.id}）：${done.error}`,
      }).catch(error => this.log('warn', 'failure notice failed', errorText(error)))
      return done
    }
    const done = this._save(task, {
      status: TASK_STATUS.DONE,
      finishedAt: nowIso(this.clock),
      error: '',
    })
    this.durationStats.record(done)
    if (result.answer) {
      if (!result.answer.action) return done
      await this._sendTask(task, answerPayload(result.answer), { modelReply: true }).catch(error => {
        this.log('warn', 'final delivery failed', errorText(error))
      })
      return done
    }
    const text = String(result.text || '').trim()
    if (text) {
      await this._sendTask(task, { text }).catch(error => {
        this.log('warn', 'final delivery failed', errorText(error))
      })
    }
    return done
  }

  _startProgress(task) {
    const interval = Number(this.config.progressSeconds) * 1000
    if (!Number.isFinite(interval) || interval <= 0) return
    const timer = setInterval(() => {
      const current = this.tasks.get(task.id)
      if (!current || ![TASK_STATUS.RUNNING, TASK_STATUS.BACKGROUND].includes(current.status)) {
        this._clearTaskTimers(task.id)
        return
      }
      this._sendTask(current, {
        text: `后台任务「${current.alias || current.id}」仍在运行（Job ID: ${current.id}）。`,
      }).catch(error => this.log('warn', 'progress failed', errorText(error)))
    }, interval)
    timer.unref?.()
    this.timers.add(timer)
    task._progressTimer = timer
  }

  _clearTaskTimers(taskId) {
    const task = this.tasks.get(taskId)
    if (!task) return
    for (const key of ['_timeoutTimer', '_progressTimer']) {
      const timer = task[key]
      if (timer) {
        clearTimeout(timer)
        clearInterval(timer)
        this.timers.delete(timer)
        task[key] = null
      }
    }
  }

  _createTask({ runtimeType, conversationKey: key, conversation, workspace, alias, messageId, historySeq, command = '' }) {
    const task = {
      id: `task_${randomUUID()}`,
      runtimeType,
      conversationKey: key,
      conversation,
      workspace,
      alias: redactTaskText(alias),
      messageId: String(messageId || ''), historySeq,
      account: this.registry?.account,
      botAccount: this.channel.id === 'lark' ? this.channel.profile : undefined,
      command: redactTaskText(command).slice(0, 500),
      // A redacted or shortened label can lose an explicit read-only instruction.
      _readOnly: isAnalysisOnly(command),
      sessionId: '',
      status: TASK_STATUS.QUEUED,
      createdAt: nowIso(this.clock),
      startedAt: '',
      finishedAt: '',
      error: '',
    }
    this.tasks.set(task.id, task)
    this.store.setTask(task.id, task)
    return task
  }

  _save(task, patch, binding) {
    Object.assign(task, patch)
    this.tasks.set(task.id, task)
    if (task.runtimeType === TASK_TYPES.BRANCH && patch.finishedAt) {
      const current = this.store.getConversation(task.conversationKey)
      if (current?.pendingBranchJobId === task.id) binding = settleBinding(current, task)
      if (!task._copying && [TASK_STATUS.DONE, TASK_STATUS.FAILED].includes(task.status)
          && binding?.sessionId !== task.sessionId) {
        void this.runtime.releaseSession?.(task.sessionId)
      }
    }
    this.store.setTask(task.id, task, binding)
    return task
  }

  async _command(conversation, text) {
    const key = conversationKey(conversation)
    if (this.channel.id === 'lark' && /^\/quote(?:\s|$)/i.test(text)) {
      const option = text.slice(6).trim().toLowerCase()
      let response = '用法：/quote 查看当前聊天设置，/quote off 关闭引用，/quote on 开启引用。'
      if (['', 'status', 'on', 'off'].includes(option)) {
        try {
          const chat = conversation.conversationId
          if (option === 'on' || option === 'off') this.history.setQuoteReplies(this.channel, chat, option === 'on')
          response = '当前聊天的引用回复已' + (this.history.quoteReplies(this.channel, chat) ? '开启' : '关闭') + '。'
        } catch {
          response = '无法读取或保存当前聊天的引用设置，请稍后重试。'
        }
      }
      await this.send(conversation, { text: response })
      return true
    }
    const [cmd, id] = text.trim().split(/\s+/, 2)
    if (cmd === '/status') {
      const tasks = this.store.listTasks({ conversationKey: key })
      const body = tasks.length
        ? tasks.map(t => {
          const experts = Object.entries(t.experts || {}).map(([id, e]) => id + ' ' + e.status)
          return [t.id, t.runtimeType, t.status, ...experts].join('  ')
        }).join('\n')
        : '当前没有后台任务。'
      await this.send(conversation, { text: body })
      return true
    }
    if (cmd === '/schedule') {
      const [, every, ...rest] = text.trim().split(/\s+/)
      const seconds = Number(every)
      let tool = ''
      if (rest[0] === '--tool') {
        rest.shift()
        tool = rest.shift() || ''
      }
      if (!Number.isFinite(seconds) || seconds < 60 || !rest.length) {
        await this.send(conversation, { text: '用法：/schedule <秒数，至少60> [--tool 脚本路径] <任务内容>' })
        return true
      }
      try {
        await this.schedule({
          conversation, tool,
          title: rest.join(' ').slice(0, 60),
          text: rest.join(' '),
          timing: { kind: 'every', every_seconds: Math.floor(seconds) },
        })
        await this.send(conversation, { text: '定时任务已创建。' })
      } catch (error) {
        await this.send(conversation, { text: `创建失败：${errorText(error)}` })
      }
      return true
    }
    if (cmd === '/stop') {
      if (!id) {
        await this.send(conversation, { text: '用法：/stop <job-id>' })
        return true
      }
      try {
        if (this.status(id)?.conversationKey !== conversationKey(conversation)) throw new Error('当前会话中没有这个任务')
        await this.cancel(id)
      } catch (error) {
        await this.send(conversation, { text: `终止失败：${errorText(error)}` })
      }
      return true
    }
    return false
  }
}

function normalizeConversation(message) {
  const { channelId, conversationId, kind, principal } = message
  if (!['private', 'group'].includes(kind) || !principal?.id) throw new Error('IM message requires a chat kind and principal')
  const id = conversationKey({ channelId, conversationId })
  return {
    channelId: String(channelId),
    conversationId: String(conversationId),
    key: id,
    kind,
    principal: {
      id: String(principal.id),
      isOwner: kind === 'private' && principal.isOwner === true,
    },
    metadata: message.metadata || {},
  }
}
