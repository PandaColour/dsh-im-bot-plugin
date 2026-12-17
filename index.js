import path from 'node:path'
import os from 'node:os'
import * as tasks from './packages/task-orchestrator/index.js'
import * as lark from './packages/bot-lark/index.js'
import * as wecom from './packages/bot-wecom/index.js'
import * as qq from './packages/bot-qq/index.js'
import * as dingtalk from './packages/bot-dingtalk/index.js'

export const name = 'dsh-im'
export const inject = ['agents', 'sessions', 'agentDefaultModel', 'llm']

export function apply(ctx, config = {}) {
  const profile = ctx.get('profileContext')?.name || process.env.DSH_PROFILE || 'web'
  const root = path.join(process.env.DSH_HOME || path.join(os.homedir(), '.dsh'), 'im-bot', profile)
  ctx.plugin(tasks, {
    root, profile, stateFile: path.join(root, 'orchestrator.json'),
    workspace: { root: path.join(root, 'workspaces'), mode: 'per_conversation' },
    fork: { required: false, strategy: 'auto' },
    tasks: config.tasks,
  })
  for (const channel of [lark, wecom, qq, dingtalk]) {
    ctx.plugin(channel, { root, enabled: false })
  }
}
