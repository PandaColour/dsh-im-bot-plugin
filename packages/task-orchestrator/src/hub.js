import { TaskOrchestrator } from './orchestrator.js'
import { WorkspaceManager } from './workspace.js'

export class TaskHub {
  constructor({ runtime, store, workspaces, config = {}, logger, schedule = null, scheduler = null, branch = null }) {
    this.runtime = runtime
    this.store = store
    this.workspaces = workspaces
    this.config = config
    this.logger = logger
    this.schedule = schedule
    this.scheduler = scheduler
    this.branch = branch
    this.channels = new Map()
  }

  forChannel(channel, workspaceConfig = null) {
    if (!channel?.id) throw new Error('channel.id is required')
    let orchestrator = this.channels.get(channel.id)
    if (!orchestrator) {
      const workspaces = workspaceConfig?.root
        ? new WorkspaceManager(workspaceConfig)
        : this.workspaces
      orchestrator = new TaskOrchestrator({
        channel,
        runtime: this.runtime,
        store: this.store,
        workspaces,
        config: this.config,
        logger: this.logger,
        schedule: this.schedule,
        scheduler: this.scheduler,
        branch: this.branch,
      })
      this.channels.set(channel.id, orchestrator)
    }
    return orchestrator
  }

  conversationForSession(sessionId) {
    const id = String(sessionId || '')
    if (!id) return null
    for (const conversation of Object.values(this.store.data?.conversations || {})) {
      if (conversation.sessionId === id) return conversation
    }
    return null
  }

  async submitScheduleForSession(sessionId, { title, text, timing } = {}) {
    if (!this.schedule) throw new Error('DSH schedule service is unavailable in this profile')
    const conversation = this.conversationForSession(sessionId)
    if (!conversation) throw new Error('no IM conversation is bound to this session')
    const orchestrator = this.channels.get(conversation.channelId)
    if (!orchestrator) throw new Error(`channel not found: ${conversation.channelId}`)
    return orchestrator.schedule({ conversation, title, text, timing })
  }

  async forkForSession(sessionId, options = {}) {
    const conversation = this.conversationForSession(sessionId)
    if (!conversation) return { ok: false, activated: false, reason: 'no_conversation', message: 'no IM conversation is bound to this session' }
    const channel = this.channels.get(conversation.channelId)
    if (!channel) return { ok: false, activated: false, reason: 'no_channel', message: 'channel not loaded' }
    return channel.forkForSession(sessionId, options)
  }

  branchTasks(conversationKey = '') {
    return this.store.listTasks({ conversationKey }).filter(task => task.runtimeType === 'branch')
  }


  async shutdown() {
    await Promise.all([...this.channels.values()].map(item => item.shutdown()))
  }
}
