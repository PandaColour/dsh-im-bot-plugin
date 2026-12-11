import os from 'node:os'
import { spawn } from 'node:child_process'
import path from 'node:path'
import { LarkChannel } from './src/channel.js'
import { AdminServer, loadSettings } from 'dsh-task-orchestrator/src/admin.js'
import { WorkspaceManager } from 'dsh-task-orchestrator/src/workspace.js'

export const name = 'dsh-bot-lark'
export const inject = ['tasks']

export function apply(ctx, config = {}) {
  const home = process.env.DSH_HOME || path.join(os.homedir(), '.dsh')
  const settingsFile = path.join(home, 'im-bot', 'bot-lark.json')
  const defaults = {
    profile: config.profile || '',
    responseRoot: config.responseRoot || path.join(home, 'im-bot', process.env.DSH_PROFILE || 'web', 'lark'),
    larkCli: config.larkCli || 'lark-cli',
    larkCliHome: config.larkCliHome || '',
    brand: config.brand || 'lark',
    appId: config.appId || '',
    owners: config.owners || [],
    ownerNames: config.ownerNames || '',
    privateGroups: config.group?.privateGroups || [],
  }
  const settings = loadSettings(settingsFile, {
    ...defaults,
    responseRoot: defaults.responseRoot,
  })
  const channel = new LarkChannel({
    id: 'lark',
    larkCli: settings.larkCli,
    larkCliHome: settings.larkCliHome,
    profile: settings.profile,
    owners: settings.owners || [],
    group: settings.group || {},
    env: process.env,
  })
  const orchestrator = ctx.tasks.forChannel(channel, {
    root: settings.responseRoot,
    mode: 'per_conversation',
  })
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
      { key: 'responseRoot', label: 'Response root directory', type: 'text' },
      { key: 'larkCli', label: 'lark-cli executable', type: 'text' },
      { key: 'brand', label: 'Brand', type: 'select', options: [{ value: 'lark', label: 'Lark 国际版' }, { value: 'feishu', label: '国内飞书' }] },
      { key: 'appId', label: 'Lark App ID', type: 'text' },
      { key: 'appSecret', label: 'Lark App Secret (write-only)', type: 'password', secret: true },
      { key: 'ownerNames', label: 'Owner Lark/飞书 姓名 (comma separated)', type: 'textarea' },
      { key: 'privateGroups', label: 'Private-style group chat ids (comma separated)', type: 'textarea' },
    ],
    resolveOwner: name => resolveOwner(name, channel.larkCli, channel.larkCliHome),
    onSave: async next => {
      if (next.appId && next.appSecret) {
        await initLarkCli({
          larkCli: next.larkCli || 'lark-cli',
          appId: next.appId,
          appSecret: next.appSecret,
          brand: next.brand || 'lark',
          larkCliHome: next.larkCliHome || '',
        })
      }
      const owners = Array.isArray(next.owners) ? next.owners : String(next.owners || '').split(',').map(x => x.trim()).filter(Boolean)
      const privateGroups = next.privateGroups
      if (next.responseRoot) orchestrator.workspaces = new WorkspaceManager({ root: next.responseRoot, mode: 'per_conversation' })
      channel.applySettings({
        profile: next.profile,
        larkCli: next.larkCli,
        larkCliHome: next.larkCliHome,
        owners,
        group: {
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

function runLark(larkCli, args, { input = '', larkCliHome = '' } = {}) {
  return new Promise((resolve, reject) => {
    const env = { ...process.env }
    if (larkCliHome) env.LARK_CLI_HOME = larkCliHome
    const proc = spawn(larkCli, args, {
      stdio: ['pipe', 'pipe', 'pipe'], shell: process.platform === 'win32', env,
    })
    let out = ''
    let err = ''
    proc.stdout.on('data', chunk => { out += chunk })
    proc.stderr.on('data', chunk => { err += chunk })
    proc.on('error', reject)
    proc.on('exit', code => code === 0 ? resolve(out) : reject(new Error(err.trim() || `lark-cli exited ${code}`)))
    proc.stdin.end(input)
  })
}

async function resolveOwner(name, larkCli, larkCliHome) {
  const out = await runLark(larkCli || 'lark-cli', [
    'contact', '+search-user', '--query', String(name), '--as', 'user', '--format', 'json',
  ], { larkCliHome })
  const data = JSON.parse(out)
  const user = data?.data?.users?.[0]
  if (!user?.open_id) throw new Error(`未找到用户：${name}`)
  return { openId: user.open_id, name: user.localized_name || String(name) }
}

function initLarkCli({ larkCli, appId, appSecret, brand, larkCliHome = '' }) {
  return new Promise((resolve, reject) => {
    const env = { ...process.env }
    if (larkCliHome) env.LARK_CLI_HOME = larkCliHome
    const proc = spawn(larkCli, ['config', 'init', '--app-id', appId, '--app-secret-stdin', '--brand', brand], {
      stdio: ['pipe', 'pipe', 'pipe'],
      shell: process.platform === 'win32',
      env,
    })
    let err = ''
    proc.stderr.on('data', chunk => { err += chunk })
    proc.on('error', reject)
    proc.on('exit', code => code === 0 ? resolve() : reject(new Error(err.trim() || `lark-cli exited ${code}`)))
    proc.stdin.end(String(appSecret))
  })
}

export { LarkChannel } from './src/channel.js'
