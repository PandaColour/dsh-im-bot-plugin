import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { FileStore } from './src/store.js'
import { WorkspaceManager } from './src/workspace.js'
import { DshAgentRuntime } from './src/dsh-runtime.js'
import { TaskHub } from './src/hub.js'
import { registerTaskTools } from './src/tools.js'
import { installReadGuard } from './src/guard.js'

export const name = 'dsh-task-orchestrator'
export const inject = ['agents', 'sessions']

export function apply(ctx, config = {}) {
  const stateFile = config.stateFile || path.join(process.env.DSH_HOME || path.join(os.homedir(), '.dsh'), 'im-bot', 'orchestrator.json')
  const store = new FileStore(stateFile)
  const workspaces = new WorkspaceManager(config.workspace || {})
  const runtime = new DshAgentRuntime(ctx)
  const hub = new TaskHub({
    runtime,
    store,
    workspaces,
    config: config.tasks || {},
    logger: console,
    schedule: ctx.get?.('schedule') || null,
  })
  ctx.provide('tasks', hub)
  installReadGuard(ctx, hub)
  const disposeTools = registerTaskTools(ctx, hub)
  ctx.effect(() => async () => {
    disposeTools()
    await hub.shutdown()
  })
}

export { TaskHub } from './src/hub.js'
export { TaskOrchestrator } from './src/orchestrator.js'
export { WorkspaceManager } from './src/workspace.js'
export { FileStore, MemoryStore } from './src/store.js'
export { DshAgentRuntime } from './src/dsh-runtime.js'
export * from './src/contracts.js'
