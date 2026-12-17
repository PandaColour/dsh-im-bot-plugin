import os from 'node:os'
import path from 'node:path'
import { WecomChannel, resolveWecomUser } from './src/channel.js'
import { AdminServer, loadSettings, registerAdminRoutes } from '../task-orchestrator/src/admin.js'
import { WorkspaceManager } from '../task-orchestrator/src/workspace.js'

export const name = 'dsh-bot-wecom'
export const inject = ['tasks']

export function apply(ctx, config = {}) {
  const home = process.env.DSH_HOME || path.join(os.homedir(), '.dsh')
  const root = config.root || path.join(home, 'im-bot', process.env.DSH_PROFILE || 'web')
  const settingsFile = path.join(root, 'bot-wecom.json')
  const defaults = {
    responseRoot: config.responseRoot || path.join(root, 'wecom'),
    corpId: config.corpId || '',
    corpSecret: config.corpSecret || '',
    agentId: config.agentId || '',
    token: config.token || '',
    encodingAESKey: config.encodingAESKey || '',
    owners: config.owners || [],
    ownerNames: config.ownerNames || '',
    groupReplyOn: config.group?.replyOn || config.groupReplyOn || 'mention',
    host: config.host || '0.0.0.0',
    port: config.port || 3001,
    path: config.path || '/wecom',
    apiBase: config.apiBase || 'https://qyapi.weixin.qq.com',
    enabled: config.enabled !== false,
  }
  let settings = loadSettings(settingsFile, defaults)
  let channel = null
  let orchestrator = null

  const createChannel = () => {
    if (!settings.corpId || !settings.corpSecret || !settings.agentId || !settings.token || !settings.encodingAESKey) return null
    const next = new WecomChannel({
      id: 'wecom',
      corpId: settings.corpId,
      corpSecret: settings.corpSecret,
      agentId: settings.agentId,
      token: settings.token,
      encodingAESKey: settings.encodingAESKey,
      owners: settings.owners || [],
      replyOn: settings.groupReplyOn === 'all' ? 'all' : 'mention',
      host: settings.host || '0.0.0.0',
      port: settings.port || 3001,
      path: settings.path || '/wecom',
      apiBase: settings.apiBase || 'https://qyapi.weixin.qq.com',
    })
    const task = ctx.tasks.forChannel(next, {
      root: settings.responseRoot,
      mode: 'per_conversation',
    })
    next.on('message', message => {
      task.handleIncoming(message).catch(error => {
        console.error('[dsh-bot-wecom] handle message failed:', error)
      })
    })
    next.on('error', error => console.error('[dsh-bot-wecom] channel error:', error))
    return next
  }

  channel = createChannel()
  orchestrator = channel ? ctx.tasks.forChannel(channel) : null
  if (channel && settings.enabled !== false) channel.start().catch(error => console.error('[dsh-bot-wecom] start failed:', error))

  const admin = new AdminServer({
    file: settingsFile,
    defaults,
    basePath: '/api/im-bot/wecom',
    lifecycle: {
      status: () => ({ running: Boolean(channel?.running) }),
      start: async () => {
        if (!channel) channel = createChannel()
        if (!channel) throw new Error('请先填写企业微信凭据并保存')
        if (!channel.running) await channel.start()
      },
      stop: async () => {
        if (channel) await channel.stop()
      },
    },
    fields: [
      { key: 'responseRoot', label: 'Response root directory', type: 'text' },
      { key: 'corpId', label: 'Corp ID', type: 'text' },
      { key: 'corpSecret', label: 'Corp secret', type: 'password' },
      { key: 'agentId', label: 'Agent ID', type: 'text' },
      { key: 'token', label: 'Callback token', type: 'password' },
      { key: 'encodingAESKey', label: 'EncodingAESKey', type: 'password' },
      { key: 'host', label: 'Callback host', type: 'text' },
      { key: 'port', label: 'Callback port', type: 'number' },
      { key: 'path', label: 'Callback path', type: 'text' },
      { key: 'ownerNames', label: 'Owner 企业微信 姓名 (comma separated)', type: 'textarea' },
      { key: 'groupReplyOn', label: 'Group reply mode', type: 'select', options: [{ value: 'mention', label: 'mention' }, { value: 'all', label: 'all' }] },
    ],
    resolveOwner: (name, next = settings) => resolveWecomUser({
      corpId: next.corpId,
      corpSecret: next.corpSecret,
      apiBase: settings.apiBase,
    }, name),
    onSave: async next => {
      settings = next
      if (orchestrator && next.responseRoot) {
        orchestrator.workspaces = new WorkspaceManager({ root: next.responseRoot, mode: 'per_conversation' })
      }
      if (!channel && next.corpId && next.corpSecret && next.agentId && next.token && next.encodingAESKey) {
        channel = createChannel()
        orchestrator = ctx.tasks.forChannel(channel)
        if (next.enabled !== false) await channel.start()
      } else if (channel) {
        channel.applySettings({
          corpId: next.corpId,
          corpSecret: next.corpSecret,
          agentId: next.agentId,
          token: next.token,
          encodingAESKey: next.encodingAESKey,
          owners: Array.isArray(next.owners) ? next.owners : String(next.owners || '').split(',').map(x => x.trim()).filter(Boolean),
          replyOn: next.groupReplyOn === 'all' ? 'all' : 'mention',
          host: next.host,
          port: next.port,
          path: next.path,
        })
        if (next.enabled !== false) await channel.restart()
      }
    },
  })

  ctx.inject(['webServer'], webCtx => {
    webCtx.effect(() => registerAdminRoutes(webCtx.webServer, admin))
  })
  ctx.effect(() => async () => {
    if (channel) await channel.stop()
  })
}

export { WecomChannel } from './src/channel.js'
