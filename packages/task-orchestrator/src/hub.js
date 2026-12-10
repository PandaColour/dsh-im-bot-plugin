import { TaskOrchestrator } from './orchestrator.js'

export class TaskHub {
  constructor({ runtime, store, workspaces, config = {}, logger }) {
    this.runtime = runtime
    this.store = store
    this.workspaces = workspaces
    this.config = config
    this.logger = logger
    this.channels = new Map()
  }

  forChannel(channel) {
    if (!channel?.id) throw new Error('channel.id is required')
    let orchestrator = this.channels.get(channel.id)
    if (!orchestrator) {
      orchestrator = new TaskOrchestrator({
        channel,
        runtime: this.runtime,
        store: this.store,
        workspaces: this.workspaces,
        config: this.config,
        logger: this.logger,
      })
      this.channels.set(channel.id, orchestrator)
    }
    return orchestrator
  }

  async shutdown() {
    await Promise.all([...this.channels.values()].map(item => item.shutdown()))
  }
}
