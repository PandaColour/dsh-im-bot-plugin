import { randomUUID } from 'node:crypto'
import {
  TASK_STATUS,
  TASK_TYPES,
  conversationKey,
  errorText,
  messageText,
  nowIso,
} from './contracts.js'
import { FINAL_ANSWER_CORRECTION, parseFinalAnswer } from './final-answer.js'

const TIMEOUT = Symbol('timeout')

function defaultLogger(level, message, meta) {
  const line = `[task-orchestrator] ${message}`
  if (level === 'error') console.error(line, meta || '')
  else if (level === 'warn') console.warn(line, meta || '')
}

export class TaskOrchestrator {
  constructor({
    channel,
    runtime,
    store,
    workspaces,
    config = {},
    clock = () => Date.now(),
    logger = defaultLogger,
    schedule = null,
  }) {
    if (!channel) throw new Error('channel is required')
    if (!runtime) throw new Error('runtime is required')
    if (!store) throw new Error('store is required')
    if (!workspaces) throw new Error('workspaces is required')
    this.channel = channel
    this.runtime = runtime
    this.store = store
    this.workspaces = workspaces
    this.config = {
      foregroundSeconds: 300,
      progressSeconds: 1800,
      directPerConversation: 2,
      formatCorrectionAttempts: 2,
      sessionRetries: 1,
      branchNotice: '运行时间长，智能体转后台继续...',
      ...config,
    }
    this.clock = clock
    this.log = logger
    this.scheduleService = schedule
    this.scheduleDisposers = new Set()
    this.lanes = new Map()
    this.tasks = new Map()
    this.timers = new Set()
    this.stopped = false
  }

  async handleIncoming(message) {
    if (this.stopped) return null
    const conversation = normalizeConversation(message)
    const key = conversationKey(conversation)
    if (this.store.markSeen(key, message.messageId)) return null
    const text = messageText(message).trim()
    if (!text) return null
    if (await this._command(conversation, text)) return null
    return this._serial(key, () => this._runDefault(conversation, text, message.messageId))
  }

  async submitDirect({ conversation, text, alias = '', source = 'agent' }) {
    if (this.stopped) throw new Error('orchestrator is stopped')
    const normalized = normalizeConversation(conversation)
    const key = conversationKey(normalized)
    const active = this.store.listTasks({ conversationKey: key })
      .filter(task => task.runtimeType === TASK_TYPES.DIRECT)
      .filter(task => [TASK_STATUS.QUEUED, TASK_STATUS.RUNNING, TASK_STATUS.BACKGROUND].includes(task.status))
    if (active.length >= Number(this.config.directPerConversation)) {
      throw new Error(`当前会话已有 ${active.length} 个后台任务`)
    }
    return this._serial(key, () => this._runDirect(normalized, text, alias, source))
  }

  async schedule({ conversation, title, text, timing }) {
    if (!this.scheduleService) throw new Error('schedule service is unavailable')
    const normalized = normalizeConversation(conversation)
    const key = conversationKey(normalized)
    const workspace = await this.workspaces.ensure(normalized)
    const binding = this.store.getConversation(key) || {}
    const sessionId = await this.runtime.ensureSession({
      workspace,
      sessionId: binding.sessionId || '',
    })
    this.store.setConversation(key, {
      ...binding, workspace, sessionId,
      principal: normalized.principal, kind: normalized.kind,
      channelId: normalized.channelId, conversationId: normalized.conversationId,
    })
    const dispose = this.runtime.watchSession(sessionId, result => {
      if (!result?.ok || !result.text) return
      const parsed = parseFinalAnswer(result.text)
      if (!parsed.ok) return
      this.channel.send(normalized, answerPayload(parsed.answer))
        .catch(error => this.log('warn', 'scheduled delivery failed', errorText(error)))
    })
    const task = await this.scheduleService.create({
      title: String(title || 'IM scheduled task').slice(0, 120),
      prompt: String(text || ''),
      timing,
      target: { kind: 'session', sessionId },
    })
    const stored = {
      id: String(task.id || `schedule_${randomUUID()}`),
      runtimeType: 'schedule',
      conversationKey: key,
      conversation: normalized,
      workspace,
      alias: '',
      messageId: '',
      sessionId,
      status: TASK_STATUS.BACKGROUND,
      createdAt: nowIso(this.clock),
      startedAt: nowIso(this.clock),
      finishedAt: '',
      error: '',
      scheduleId: String(task.id || ''),
    }
    this.tasks.set(stored.id, stored)
    this.store.setTask(stored.id, stored)
    this.scheduleDisposers.add(dispose)
    return stored
  }

  async cancel(taskId) {
    const task = this.tasks.get(taskId) || this.store.getTask(taskId)
    if (!task) throw new Error(`task not found: ${taskId}`)
    if ([TASK_STATUS.DONE, TASK_STATUS.FAILED, TASK_STATUS.CANCELED].includes(task.status)) {
      return task
    }
    try {
      if (task.scheduleId && this.scheduleService) {
        await this.scheduleService.edit({ id: task.scheduleId, action: 'delete' })
      }
      await this.runtime.cancel(task.sessionId)
    } catch (error) {
      this.log('warn', 'cancel runtime failed', errorText(error))
    }
    const next = this._update(task, {
      status: TASK_STATUS.CANCELED,
      finishedAt: nowIso(this.clock),
      error: 'canceled',
    })
    this._clearTaskTimers(taskId)
    await this.channel.send(task.conversation, {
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

  async handleRecall({ messageId } = {}) {
    if (!messageId) return null
    const task = this.store.listTasks({}).find(item => item.messageId === String(messageId)
      && [TASK_STATUS.RUNNING, TASK_STATUS.BACKGROUND].includes(item.status))
    if (!task) return null
    return this.cancel(task.id)
  }

  handleUpdated() { return null }

  async shutdown() {
    this.stopped = true
    for (const timer of this.timers) {
      clearTimeout(timer)
      clearInterval(timer)
    }
    this.timers.clear()
    for (const dispose of this.scheduleDisposers) {
      try { dispose() } catch {}
    }
    this.scheduleDisposers.clear()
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

  async _runDefault(conversation, text, messageId) {
    const key = conversationKey(conversation)
    const workspace = await this.workspaces.ensure(conversation)
    const binding = this.store.getConversation(key) || {}
    const task = this._createTask({
      runtimeType: TASK_TYPES.DEFAULT,
      conversationKey: key,
      conversation,
      workspace,
      alias: '',
      messageId,
    })
    const started = this.runtime.start({
      conversation,
      workspace,
      sessionId: binding.sessionId || '',
      text,
      direct: false,
    })
    const session = await started
    if (session.sessionId) {
      this.store.setConversation(key, {
        ...binding, workspace, sessionId: session.sessionId,
        principal: conversation.principal, kind: conversation.kind,
        channelId: conversation.channelId, conversationId: conversation.conversationId,
      })
    }
    task.sessionId = session.sessionId || ''
    this._save(task, { status: TASK_STATUS.RUNNING, startedAt: nowIso(this.clock) })

    const timeout = new Promise(resolve => {
      const timer = setTimeout(() => resolve(TIMEOUT), this.config.foregroundSeconds * 1000)
      timer.unref?.()
      this.timers.add(timer)
      task._timeoutTimer = timer
    })
    let outcome
    try {
      outcome = await Promise.race([session.result, timeout])
    } catch (error) {
      return this._finish(task, { ok: false, error: errorText(error) })
    }
    if (task._timeoutTimer) {
      clearTimeout(task._timeoutTimer)
      this.timers.delete(task._timeoutTimer)
    }

    if (outcome === TIMEOUT) {
      const value = this._save(task, {
        status: TASK_STATUS.BACKGROUND,
        runtimeType: TASK_TYPES.BRANCH,
      })
      await this.channel.send(conversation, {
        text: `${this.config.branchNotice}（Job ID: ${task.id}）`,
      }).catch(error => this.log('warn', 'branch notice failed', errorText(error)))
      this._startProgress(task)
      session.result.then(result => this._completeTask(task, session, result, text)).catch(error => {
        this._finish(task, { ok: false, error: errorText(error) })
      })
      return value
    }

    return this._completeTask(task, session, outcome, text)
  }

  async _runDirect(conversation, text, alias, source) {
    const key = conversationKey(conversation)
    const workspace = await this.workspaces.ensure(conversation)
    const task = this._createTask({
      runtimeType: TASK_TYPES.DIRECT,
      conversationKey: key,
      conversation,
      workspace,
      alias,
      messageId: '',
    })
    const started = await this.runtime.start({
      conversation,
      workspace,
      sessionId: '',
      text,
      direct: true,
    })
    task.sessionId = started.sessionId || ''
    this._save(task, { status: TASK_STATUS.RUNNING, startedAt: nowIso(this.clock) })
    await this.channel.send(conversation, {
      text: alias
        ? `长任务已开始：${alias}（Job ID: ${task.id}）`
        : `长任务已开始（Job ID: ${task.id}）`,
    }).catch(error => this.log('warn', 'direct ack failed', errorText(error)))
    this._startProgress(task)
    started.result.then(result => this._completeTask(task, started, result, text)).catch(error => {
      this._finish(task, { ok: false, error: errorText(error) })
    })
    return task
  }

  async _completeTask(task, session, initial, originalText) {
    let currentSession = session
    let current = initial
    let sessionRetried = false
    const maxCorrections = Math.max(0, Number(this.config.formatCorrectionAttempts ?? 2))
    for (let correction = 0; correction <= maxCorrections; correction += 1) {
      if (!current?.ok) {
        if (!sessionRetried && Number(this.config.sessionRetries ?? 1) > 0) {
          sessionRetried = true
          try {
            currentSession = await this._restartSession(task, originalText)
            current = await currentSession.result
            continue
          } catch (error) {
            return this._finish(task, { ok: false, error: errorText(error) })
          }
        }
        return this._finish(task, { ok: false, error: current?.error || 'task failed' })
      }
      const parsed = parseFinalAnswer(current.text)
      if (parsed.ok) {
        return this._finish(task, { ok: true, answer: parsed.answer })
      }
      if (correction >= maxCorrections) {
        return this._finish(task, { ok: false, error: '模型回复格式错误：无法解析 final_answer' })
      }
      try {
        currentSession = await currentSession.followup(FINAL_ANSWER_CORRECTION)
        current = await currentSession.result
      } catch (error) {
        if (!sessionRetried && Number(this.config.sessionRetries ?? 1) > 0) {
          sessionRetried = true
          try {
            currentSession = await this._restartSession(task, originalText)
            current = await currentSession.result
            continue
          } catch (retryError) {
            return this._finish(task, { ok: false, error: errorText(retryError) })
          }
        }
        return this._finish(task, { ok: false, error: errorText(error) })
      }
    }
    return this._finish(task, { ok: false, error: '模型回复格式错误' })
  }

  async _restartSession(task, text) {
    const next = await this.runtime.start({
      conversation: task.conversation,
      workspace: task.workspace,
      sessionId: '',
      text,
      direct: true,
    })
    task.sessionId = next.sessionId || ''
    this._save(task, { sessionId: task.sessionId })
    if (task.conversationKey) {
      const binding = this.store.getConversation(task.conversationKey) || {}
      this.store.setConversation(task.conversationKey, { ...binding, sessionId: task.sessionId })
    }
    return next
  }

  async _finish(task, result) {
    if (task.status === TASK_STATUS.CANCELED || task.status === TASK_STATUS.DONE) return task
    this._clearTaskTimers(task.id)
    if (!result?.ok) {
      const done = this._save(task, {
        status: TASK_STATUS.FAILED,
        finishedAt: nowIso(this.clock),
        error: result?.error || 'task failed',
      })
      await this.channel.send(task.conversation, {
        text: `任务失败（Job ID: ${task.id}）：${done.error}`,
      }).catch(error => this.log('warn', 'failure notice failed', errorText(error)))
      return done
    }
    const done = this._save(task, {
      status: TASK_STATUS.DONE,
      finishedAt: nowIso(this.clock),
      error: '',
    })
    if (result.answer) {
      if (!result.answer.action) return done
      await this.channel.send(task.conversation, answerPayload(result.answer)).catch(error => {
        this.log('warn', 'final delivery failed', errorText(error))
      })
      return done
    }
    const text = String(result.text || '').trim()
    if (text) {
      await this.channel.send(task.conversation, { text }).catch(error => {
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
      this.channel.send(current.conversation, {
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

  _createTask({ runtimeType, conversationKey: key, conversation, workspace, alias, messageId }) {
    const task = {
      id: `task_${randomUUID()}`,
      runtimeType,
      conversationKey: key,
      conversation,
      workspace,
      alias: String(alias || ''),
      messageId: String(messageId || ''),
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

  _save(task, patch) {
    Object.assign(task, patch)
    this.tasks.set(task.id, task)
    this.store.setTask(task.id, task)
    return task
  }

  _update(task, patch) { return this._save(task, patch) }

  async _command(conversation, text) {
    const key = conversationKey(conversation)
    const [cmd, id] = text.trim().split(/\s+/, 2)
    if (cmd === '/status') {
      const tasks = this.store.listTasks({ conversationKey: key })
      const body = tasks.length
        ? tasks.map(t => `${t.id}  ${t.runtimeType}  ${t.status}`).join('\n')
        : '当前没有后台任务。'
      await this.channel.send(conversation, { text: body })
      return true
    }
    if (cmd === '/schedule') {
      const [, every, ...rest] = text.trim().split(/\s+/)
      const seconds = Number(every)
      if (!Number.isFinite(seconds) || seconds < 60 || !rest.length) {
        await this.channel.send(conversation, { text: '用法：/schedule <秒数>=60 <任务内容>' })
        return true
      }
      try {
        await this.schedule({
          conversation,
          title: rest.join(' ').slice(0, 60),
          text: rest.join(' '),
          timing: { kind: 'every', every_seconds: Math.floor(seconds) },
        })
        await this.channel.send(conversation, { text: '定时任务已创建。' })
      } catch (error) {
        await this.channel.send(conversation, { text: `创建失败：${errorText(error)}` })
      }
      return true
    }
    if (cmd === '/stop') {
      if (!id) {
        await this.channel.send(conversation, { text: '用法：/stop <job-id>' })
        return true
      }
      try { await this.cancel(id) } catch (error) {
        await this.channel.send(conversation, { text: `终止失败：${errorText(error)}` })
      }
      return true
    }
    return false
  }
}

function normalizeConversation(message) {
  const channelId = message.channelId
  const conversationId = message.conversationId
  const id = conversationKey({ channelId, conversationId })
  return {
    channelId: String(channelId),
    conversationId: String(conversationId),
    key: id,
    kind: message.kind || 'private',
    principal: {
      id: String(message.principal?.id || message.senderId || 'anonymous'),
      isOwner: Boolean(message.principal?.isOwner),
    },
    metadata: message.metadata || {},
  }
}

function answerPayload(answer) {
  return {
    text: String(answer.reply_text || ''),
    files: answer.files || [],
    images: answer.images || [],
    card: answer.card || null,
  }
}
