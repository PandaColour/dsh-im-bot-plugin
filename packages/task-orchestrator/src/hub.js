import { BotEvents } from './events.js'
import { TaskOrchestrator } from './orchestrator.js'
import { WorkspaceManager } from './workspace.js'

export class TaskHub {
  constructor({ runtime, history, eventsRoot, store, workspaces, config = {}, logger, scheduler = null, branch = null }) {
    this.runtime = runtime
    this.store = store
    this.history = history
    this.eventsRoot = eventsRoot
    this.workspaces = workspaces
    this.config = config
    this.logger = logger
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
        history: this.history,
        events: this.eventsRoot ? new BotEvents(this.eventsRoot, channel.id) : null,
        store: this.store,
        workspaces,
        config: this.config,
        logger: this.logger,
        scheduler: this.scheduler,
        branch: this.branch,
      })
      this.channels.set(channel.id, orchestrator)
      // Lark recovers after the application identity is available on connect.
      if (channel.id !== 'lark') void orchestrator.recoverBranches()
        .catch(error => orchestrator.log('warn', 'branch recovery failed', String(error)))
    }
    return orchestrator
  }

  conversationForSession(sessionId) {
    const id = String(sessionId || '')
    if (!id) return null
    const live = this.runtime.bindings?.get(id)
    if (live) return live
    for (const conversation of Object.values(this.store.data?.conversations || {})) {
      if (conversation.sessionId === id) return conversation
    }
    return null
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
