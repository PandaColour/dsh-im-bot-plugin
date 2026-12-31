import path from 'node:path'
import { FileStore } from './src/store.js'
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

export function apply(ctx, { root, profile, tasks = {} }) {
  const store = new FileStore(path.join(root, 'orchestrator.json'))
  const models = new ImModels(ctx, root)
  const history = new ChatHistory(root)
  const sessionPolicy = new SessionPolicy(root, tasks)
  const runtime = new DshAgentRuntime(ctx, { models, profile })
  const hub = new TaskHub({
    runtime,
    history,
    eventsRoot: path.join(root, 'extensions'),
    store,
    config: { ...tasks, sessionPolicy },
    branch: createBranchManager(ctx, runtime),
    logger: console,
  })
  runtime.hub = hub
  models.main.hub = hub
  runtime.experts = new ExpertRuntime(ctx, hub)
  const scheduler = new ScheduleManager(hub, {
    concurrency: tasks.schedulerConcurrency,
    intervalMs: tasks.schedulerIntervalMs, logger: console,
    run: options => runScheduledDsh({ ...options, ...runtime.workerOptions(options.channelId, options.conversation) }),
  })
  hub.scheduler = scheduler
  scheduler.start()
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
