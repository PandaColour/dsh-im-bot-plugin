import os from 'node:os'
import { spawn } from 'node:child_process'
import path from 'node:path'
import { LarkChannel } from './src/channel.js'
import { AdminServer, loadSettings } from 'dsh-task-orchestrator/src/admin.js'

export const name = 'dsh-bot-lark'
export const inject = ['tasks']

export function apply(ctx, config = {}) {
  const home = process.env.DSH_HOME || path.join(os.homedir(), '.dsh')
  const settingsFile = path.join(home, 'im-bot', 'bot-lark.json')
  const defaults = {
    profile: config.profile || '',
    larkCli: config.larkCli || 'lark-cli',
    brand: config.brand || 'lark',
    appId: config.appId || '',
    owners: config.owners || [],
    replyOnMention: config.group?.replyOnMention !== false,
    privateGroups: config.group?.privateGroups || [],
  }
  const settings = loadSettings(settingsFile, defaults)
  const channel = new LarkChannel({
    id: 'lark',
    larkCli: settings.larkCli,
    profile: settings.profile,
    owners: settings.owners || [],
    group: settings.group || {},
    env: process.env,
  })
  const orchestrator = ctx.tasks.forChannel(channel)
  channel.on('message', message => {
    orchestrator.handleIncoming(message).catch(error => {
      console.error('[dsh-bot-lark] handle message failed:', error)
    })
  })
  channel.on('error', error => console.error('[dsh-bot-lark] channel error:', error))
  channel.on('recalled', event => orchestrator.handleRecall?.(event))
  channel.on('updated', event => orchestrator.handleUpdated?.(event))
  channel.on('group_added', event => console.log('[dsh-bot-lark] bot added to group:', event.chat_id || ''))
  channel.on('group_removed', event => console.log('[dsh-bot-lark] bot removed from group:', event.chat_id || ''))

  const admin = new AdminServer({
    title: 'Lark bot setup',
    file: settingsFile,
    defaults,
    host: '127.0.0.1',
    port: Number(config.admin?.port || 0),
    fields: [
      { key: 'profile', label: 'lark-cli profile (leave empty for default)', type: 'text' },
      { key: 'larkCli', label: 'lark-cli executable', type: 'text' },
      { key: 'brand', label: 'Brand (lark or feishu)', type: 'text' },
      { key: 'appId', label: 'Lark App ID', type: 'text' },
      { key: 'appSecret', label: 'Lark App Secret (write-only)', type: 'password', secret: true },
      { key: 'owners', label: 'owner open_ids (comma separated)', type: 'textarea' },
      { key: 'replyOnMention', label: 'Group requires @ mention', type: 'boolean' },
      { key: 'privateGroups', label: 'Private-style group chat ids (comma separated)', type: 'textarea' },
    ],
    onSave: async next => {
      if (next.appId && next.appSecret) {
        await initLarkCli({
          larkCli: next.larkCli || 'lark-cli',
          appId: next.appId,
          appSecret: next.appSecret,
          brand: next.brand || 'lark',
        })
      }
      const owners = Array.isArray(next.owners) ? next.owners : String(next.owners || '').split(',').map(x => x.trim()).filter(Boolean)
      const privateGroups = next.privateGroups
      channel.applySettings({
        profile: next.profile,
        larkCli: next.larkCli,
        owners,
        group: {
          replyOnMention: next.replyOnMention !== false,
          privateGroups: Array.isArray(privateGroups) ? privateGroups : String(privateGroups || '').split(',').map(x => x.trim()).filter(Boolean),
        },
      })
      if (!channel.stopped) await channel.restart()
    },
  })

  channel.start().catch(error => console.error('[dsh-bot-lark] start failed:', error))
  admin.start().catch(error => console.error('[dsh-bot-lark] admin start failed:', error))
  ctx.effect(() => async () => {
    await admin.stop()
    await channel.stop()
  })
}

function initLarkCli({ larkCli, appId, appSecret, brand }) {
  return new Promise((resolve, reject) => {
    const proc = spawn(larkCli, ['config', 'init', '--app-id', appId, '--app-secret-stdin', '--brand', brand], {
      stdio: ['pipe', 'pipe', 'pipe'],
      shell: process.platform === 'win32',
      env: process.env,
    })
    let err = ''
    proc.stderr.on('data', chunk => { err += chunk })
    proc.on('error', reject)
    proc.on('exit', code => code === 0 ? resolve() : reject(new Error(err.trim() || `lark-cli exited ${code}`)))
    proc.stdin.end(String(appSecret))
  })
}

export { LarkChannel } from './src/channel.js'
