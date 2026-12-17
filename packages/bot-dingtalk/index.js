import os from 'node:os'
import path from 'node:path'
import { DingTalkChannel } from './src/channel.js'
import { AdminServer, loadSettings, registerAdminRoutes } from '../task-orchestrator/src/admin.js'
import { WorkspaceManager } from '../task-orchestrator/src/workspace.js'

export const name = 'dsh-bot-dingtalk'
export const inject = ['tasks']

export function apply(ctx, config = {}) {
  const home = process.env.DSH_HOME || path.join(os.homedir(), '.dsh')
  const root = config.root || path.join(home, 'im-bot', process.env.DSH_PROFILE || 'web')
  const settingsFile = path.join(root, 'bot-dingtalk.json')
  const defaults = {
    responseRoot: config.responseRoot || path.join(root, 'dingtalk'),
    appKey: config.appKey || '',
    appSecret: config.appSecret || '',
    robotCode: config.robotCode || '',
    owners: config.owners || [],
    privateGroups: config.privateGroups || [],
    groupReplyOn: config.group?.replyOn || config.groupReplyOn || 'mention',
    debug: Boolean(config.debug),
    enabled: config.enabled !== false,
  }
  let settings = loadSettings(settingsFile, defaults)
  let channel = null
  let orchestrator = null

  const createChannel = () => {
    if (!settings.appKey || !settings.appSecret) return null
    const next = new DingTalkChannel({
      id: 'dingtalk',
      clientId: settings.appKey,
      clientSecret: settings.appSecret,
      robotCode: settings.robotCode,
      owners: settings.owners || [],
      privateGroups: settings.privateGroups || [],
      replyOn: settings.groupReplyOn === 'all' ? 'all' : 'mention',
      debug: settings.debug,
    })
    orchestrator = ctx.tasks.forChannel(next, { root: settings.responseRoot, mode: 'per_conversation' })
    next.on('message', message => orchestrator.handleIncoming(message).catch(error => {
      console.error('[dsh-bot-dingtalk] handle message failed:', error)
    }))
    next.on('error', error => console.error('[dsh-bot-dingtalk] channel error:', error))
    next.on('log', line => console.log('[dsh-bot-dingtalk]', line))
    return next
  }

  channel = createChannel()
  if (channel && settings.enabled !== false) channel.start().catch(error => console.error('[dsh-bot-dingtalk] start failed:', error))

  const admin = new AdminServer({
    file: settingsFile,
    defaults,
    basePath: '/api/im-bot/dingtalk',
    lifecycle: {
      status: () => ({ running: Boolean(channel?.running) }),
      start: async () => {
        if (!channel) channel = createChannel()
        if (!channel) throw new Error('请先填写钉钉机器人凭据并保存')
        if (!channel.running) await channel.start()
      },
      stop: async () => {
        if (channel) await channel.stop()
      },
    },
    fields: [
      { key: 'responseRoot', label: 'Response root directory', type: 'text' },
      { key: 'appKey', label: 'AppKey / Client ID', type: 'text' },
      { key: 'appSecret', label: 'AppSecret / Client Secret', type: 'password' },
      { key: 'robotCode', label: 'Robot code', type: 'text' },
      { key: 'owners', label: 'Owner DingTalk userId/staffId (comma separated)', type: 'textarea' },
      { key: 'privateGroups', label: 'Private-style group conversationId (comma separated)', type: 'textarea' },
      { key: 'groupReplyOn', label: 'Group reply mode', type: 'select', options: [{ value: 'mention', label: 'mention' }, { value: 'all', label: 'all' }] },
    ],
    onSave: async next => {
      settings = next
      if (orchestrator && next.responseRoot) {
        orchestrator.workspaces = new WorkspaceManager({ root: next.responseRoot, mode: 'per_conversation' })
      }
      if (!channel && next.appKey && next.appSecret) {
        channel = createChannel()
        if (channel && next.enabled !== false) await channel.start()
      } else if (channel) {
        channel.applySettings({
          clientId: next.appKey,
          clientSecret: next.appSecret,
          robotCode: next.robotCode,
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
  ctx.effect(() => () => {
    if (channel) channel.stop()
  })
}
