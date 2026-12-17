import os from 'node:os'
import path from 'node:path'
import { QQChannel } from './src/channel.js'
import { AdminServer, loadSettings, registerAdminRoutes } from '../task-orchestrator/src/admin.js'
import { WorkspaceManager } from '../task-orchestrator/src/workspace.js'

export const name = 'dsh-bot-qq'
export const inject = ['tasks']

export function apply(ctx, config = {}) {
  const home = process.env.DSH_HOME || path.join(os.homedir(), '.dsh')
  const root = config.root || path.join(home, 'im-bot', process.env.DSH_PROFILE || 'web')
  const settingsFile = path.join(root, 'bot-qq.json')
  const defaults = {
    responseRoot: config.responseRoot || path.join(root, 'qq'),
    appId: config.appId || '',
    clientSecret: config.clientSecret || '',
    owners: config.owners || [],
    privateGroups: config.privateGroups || [],
    groupReplyOn: config.group?.replyOn || config.groupReplyOn || 'mention',
    apiBase: config.apiBase || 'https://api.sgroup.qq.com',
    tokenUrl: config.tokenUrl || 'https://bots.qq.com/app/getAppAccessToken',
    enabled: config.enabled !== false,
  }
  let settings = loadSettings(settingsFile, defaults)
  let channel = null
  let orchestrator = null

  const createChannel = () => {
    if (!settings.appId || !settings.clientSecret) return null
    const next = new QQChannel({
      id: 'qq',
      appId: settings.appId,
      clientSecret: settings.clientSecret,
      owners: settings.owners || [],
      privateGroups: settings.privateGroups || [],
      replyOn: settings.groupReplyOn === 'all' ? 'all' : 'mention',
      apiBase: settings.apiBase || defaults.apiBase,
      tokenUrl: settings.tokenUrl || defaults.tokenUrl,
    })
    const task = ctx.tasks.forChannel(next, { root: settings.responseRoot, mode: 'per_conversation' })
    orchestrator = task
    next.on('message', message => task.handleIncoming(message).catch(error => {
      console.error('[dsh-bot-qq] handle message failed:', error)
    }))
    next.on('error', error => console.error('[dsh-bot-qq] channel error:', error))
    next.on('log', line => console.log('[dsh-bot-qq]', line))
    return next
  }

  channel = createChannel()
  if (channel && settings.enabled !== false) channel.start().catch(error => console.error('[dsh-bot-qq] start failed:', error))

  const admin = new AdminServer({
    file: settingsFile,
    defaults,
    basePath: '/api/im-bot/qq',
    lifecycle: {
      status: () => ({ running: Boolean(channel?.running) }),
      start: async () => {
        if (!channel) channel = createChannel()
        if (!channel) throw new Error('请先填写 QQ 机器人凭据并保存')
        if (!channel.running) await channel.start()
      },
      stop: async () => {
        if (channel) await channel.stop()
      },
    },
    fields: [
      { key: 'responseRoot', label: 'Response root directory', type: 'text' },
      { key: 'appId', label: 'App ID', type: 'text' },
      { key: 'clientSecret', label: 'App Secret', type: 'password' },
      { key: 'owners', label: 'Owner QQ openid (comma separated)', type: 'textarea' },
      { key: 'privateGroups', label: 'Private-style group openid (comma separated)', type: 'textarea' },
      { key: 'groupReplyOn', label: 'Group reply mode', type: 'select', options: [{ value: 'mention', label: 'mention' }, { value: 'all', label: 'all' }] },
      { key: 'apiBase', label: 'OpenAPI base', type: 'text' },
      { key: 'tokenUrl', label: 'Access token URL', type: 'text' },
    ],
    onSave: async next => {
      settings = next
      if (orchestrator && next.responseRoot) {
        orchestrator.workspaces = new WorkspaceManager({ root: next.responseRoot, mode: 'per_conversation' })
      }
      if (!channel && next.appId && next.clientSecret) {
        channel = createChannel()
        if (channel && next.enabled !== false) await channel.start()
      } else if (channel) {
        channel.applySettings({
          appId: next.appId,
          clientSecret: next.clientSecret,
          owners: Array.isArray(next.owners) ? next.owners : String(next.owners || '').split(',').map(x => x.trim()).filter(Boolean),
          privateGroups: Array.isArray(next.privateGroups) ? next.privateGroups : String(next.privateGroups || '').split(',').map(x => x.trim()).filter(Boolean),
          replyOn: next.groupReplyOn === 'all' ? 'all' : 'mention',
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
