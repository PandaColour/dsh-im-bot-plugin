import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { FileStore } from './src/store.js'
import { WorkspaceManager } from './src/workspace.js'
import { registerExpertAdmin } from './src/expert-admin.js'
import { ExpertRuntime } from './src/expert-runtime.js'
import { DshAgentRuntime } from './src/dsh-runtime.js'
import { TaskHub } from './src/hub.js'
import { ChatHistory } from './src/history.js'
import { ImModels } from './src/models.js'
import { runScheduledDsh } from './src/dsh-runner.js'
import { installReadGuard } from './src/guard.js'
import { ScheduleManager } from './src/scheduler.js'
import { SessionPolicy } from './src/session-policy.js'
import { createBranchManager } from './src/branch.js'

export const name = 'dsh-task-orchestrator'
export const inject = ['agents', 'sessions']

export function apply(ctx, config = {}) {
  const stateFile = config.stateFile || path.join(process.env.DSH_HOME || path.join(os.homedir(), '.dsh'), 'im-bot', 'orchestrator.json')
  const store = new FileStore(stateFile)
  const workspaces = new WorkspaceManager(config.workspace || {})
  const root = config.root || path.dirname(stateFile)
  const models = new ImModels(ctx, root)
  const history = new ChatHistory(root)
  const sessionPolicy = new SessionPolicy(root, config.tasks)
  const runtime = new DshAgentRuntime(ctx, { models, profile: config.profile })
  const hub = new TaskHub({
    runtime,
    history,
    eventsRoot: path.join(root, 'extensions'),
    store,
    workspaces,
    config: { ...config.tasks, sessionPolicy },
    logger: console,
  })
  runtime.hub = hub
  runtime.experts = new ExpertRuntime(ctx, hub)
  const scheduler = new ScheduleManager(hub, {
    concurrency: config.tasks?.schedulerConcurrency,
    intervalMs: Number(config.tasks?.schedulerIntervalMs || 60000), logger: console,
    run: options => runScheduledDsh({ ...options, ...runtime.workerOptions(options.channelId, options.conversation) }),
  })
  hub.scheduler = scheduler
  scheduler.start()
  const branch = createBranchManager(ctx, config.fork || {}, { runtime })
  hub.branch = branch
  console.log(`[branch] fork strategy: ${branch.kind}${branch.detail ? ` (${branch.detail})` : ''}`)
  ctx.provide('tasks', hub)
  installReadGuard(ctx, hub)
  ctx.inject(['webServer'], web => {
    web.effect(() => sessionPolicy.register(web.webServer))
    web.effect(() => history.register(web.webServer, hub))
    web.effect(() => registerExpertAdmin(web.webServer, hub))
  })
  ctx.inject(['webServer', 'modelController'], web => {
    web.effect(() => models.register(web.webServer))
    web.effect(() => models.main.register(web.webServer))
  })
  ctx.effect(() => async () => {
    scheduler.stop()
    try { await hub.shutdown() } finally { history.close() }
  })
}

export { TaskHub } from './src/hub.js'
export { TaskOrchestrator } from './src/orchestrator.js'
export { WorkspaceManager } from './src/workspace.js'
export { FileStore, MemoryStore } from './src/store.js'
export { DshAgentRuntime } from './src/dsh-runtime.js'
export * from './src/contracts.js'
