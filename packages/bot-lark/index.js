import fs from 'node:fs'
import os from 'node:os'
import { spawn } from 'node:child_process'
import path from 'node:path'
import { LarkChannel } from './src/channel.js'
import { AdminServer, loadSettings, registerAdminRoutes } from '../task-orchestrator/src/admin.js'
import { WorkspaceManager } from '../task-orchestrator/src/workspace.js'

export const name = 'dsh-bot-lark'
export const inject = ['tasks']

export function apply(ctx, config = {}) {
  const home = process.env.DSH_HOME || path.join(os.homedir(), '.dsh')
  const root = config.root || path.join(home, 'im-bot', process.env.DSH_PROFILE || 'web')
  const settingsFile = path.join(root, 'bot-lark.json')
  const defaults = {
    responseRoot: config.responseRoot || path.join(root, 'lark'),
    larkCli: config.larkCli || 'lark-cli',
    brand: config.brand || 'lark',
    appId: config.appId || '',
    owners: config.owners || [],
    ownerNames: config.ownerNames || '',
    privateGroups: config.group?.privateGroups || [],
    groupReplyOn: config.group?.replyOn || config.groupReplyOn || 'mention',
    enabled: config.enabled !== false,
  }
  const settings = loadSettings(settingsFile, {
    ...defaults,
    responseRoot: defaults.responseRoot,
  })
  let managed = managedLarkHome(root, settings)
  const channel = new LarkChannel({
    id: 'lark',
    contextRoot: root,
    larkCli: settings.larkCli,
    larkCliHome: managed.home,
    profile: managed.profile,
    owners: settings.owners || [],
    group: {
      privateGroups: Array.isArray(settings.privateGroups) ? settings.privateGroups : [],
      replyOn: settings.groupReplyOn === 'all' ? 'all' : 'mention',
    },
    env: process.env,
    logFile: path.join(root, 'bot-lark-consumer.log'),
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
  channel.on('group_event', event => orchestrator.events?.dispatch(event))
  channel.on('group_added', event => console.log('[dsh-bot-lark] bot added to group:', event.chat_id || ''))
  channel.on('group_removed', event => {
    console.log('[dsh-bot-lark] bot removed from group:', event.chat_id || '')
    orchestrator.handleGroupRemoved(event)
      .then(result => {
        if (result?.removed) console.log('[dsh-bot-lark] removed group workspace:', result.path)
        else if (result) console.warn('[dsh-bot-lark] group workspace kept:', result.reason, result.path || '')
      })
      .catch(error => console.error('[dsh-bot-lark] group workspace cleanup failed:', error))
  })

  const reconcileGroups = async () => {
    await orchestrator.recoverBranches()
    let active
    try {
      active = await channel.listChatIds()
    } catch (error) {
      console.warn('[dsh-bot-lark] group workspace cleanup skipped:', error?.message || error)
      return
    }
    try {
      const results = await orchestrator.reconcileGroupRemovals(active)
      for (const result of results || []) {
        if (result?.removed) console.log('[dsh-bot-lark] removed group workspace:', result.path)
      }
    } catch (error) {
      console.error('[dsh-bot-lark] group workspace reconcile failed:', error)
    }
  }

  const admin = new AdminServer({
    file: settingsFile,
    defaults,
    basePath: '/api/im-bot/lark',
    lifecycle: {
      status: () => ({ running: channel.running }),
      start: async () => {
        if (!admin.settings.appId || !hasAppConfig(managed.home, admin.settings.appId)) throw new Error('请先保存 Lark 应用凭据')
        if (!channel.running) await channel.start()
        await reconcileGroups()
      },
      stop: async () => {
        await channel.stop()
      },
    },
    fields: [
      { key: 'responseRoot', label: 'Response root directory', type: 'text' },
      { key: 'larkCli', label: 'lark-cli executable', type: 'text' },
      { key: 'brand', label: 'Brand', type: 'select', options: [{ value: 'lark', label: 'Lark 国际版' }, { value: 'feishu', label: '国内飞书' }] },
      { key: 'appId', label: 'Lark App ID', type: 'text' },
      { key: 'appSecret', label: 'Lark App Secret (write-only)', type: 'password', secret: true },
      { key: 'ownerNames', label: '管理员 open_id 或姓名', type: 'textarea' },
      { key: 'privateGroups', label: 'Private-style group chat ids (comma separated)', type: 'textarea' },
      { key: 'groupReplyOn', label: 'Group reply mode', type: 'select', options: [{ value: 'mention', label: 'mention' }, { value: 'all', label: 'all' }] },
    ],
    resolveOwner: name => resolveOwner(name, channel.larkCli, channel.larkCliHome, channel.profile),
    onSave: async next => {
      if (!/^cli_[a-zA-Z0-9_-]+$/.test(next.appId)) throw new Error('请填写有效的 Lark App ID')
      const target = managedLarkHome(root, next)
      if (!next.appSecret && !hasAppConfig(target.home, next.appId)) throw new Error('请填写 App Secret')
      if (next.appSecret) {
        try {
          await initLarkCli({
            larkCli: next.larkCli || 'lark-cli',
            appId: next.appId,
            appSecret: next.appSecret,
            brand: next.brand || 'lark',
            larkCliHome: target.home,
            profile: target.profile,
          })
        } catch (error) {
          if (!isRateLimit(error)) throw error
          console.warn('[dsh-bot-lark] lark-cli saved credentials but verification was rate limited:', error.message)
        }
      }
      managed = target
      const owners = Array.isArray(next.owners) ? next.owners : String(next.owners || '').split(',').map(x => x.trim()).filter(Boolean)
      const privateGroups = next.privateGroups
      if (next.responseRoot) orchestrator.workspaces = new WorkspaceManager({ root: next.responseRoot, mode: 'per_conversation' })
      channel.applySettings({
        profile: managed.profile,
        larkCli: next.larkCli,
        larkCliHome: managed.home,
        owners,
        group: {
          privateGroups: Array.isArray(privateGroups) ? privateGroups : String(privateGroups || '').split(',').map(x => x.trim()).filter(Boolean),
          replyOn: next.groupReplyOn === 'all' ? 'all' : 'mention',
        },
      })
      if (next.enabled !== false && !channel.stopped) {
        await channel.restart()
        await reconcileGroups()
      }
    },
  })

  if (settings.enabled !== false) {
    channel.start()
      .then(() => reconcileGroups())
      .catch(error => console.error('[dsh-bot-lark] start failed:', error))
  }
  ctx.inject(['webServer'], webCtx => {
    webCtx.effect(() => registerAdminRoutes(webCtx.webServer, admin))
    webCtx.effect(() => channel.chatContext.register(webCtx.webServer,
      () => orchestrator.history?.expertTargets(channel) || []))
  })
  ctx.effect(() => async () => {
    await channel.stop()
  })
}

function runLark(larkCli, args, { input = '', larkCliHome = '', profile = '' } = {}) {
  return new Promise((resolve, reject) => {
    const env = { ...process.env }
    if (larkCliHome) env.LARK_CLI_HOME = larkCliHome
    if (profile) env.LARK_CLI_PROFILE = profile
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

async function resolveOwner(name, larkCli, larkCliHome, profile) {
  if (/^ou_[a-zA-Z0-9_-]+$/.test(name)) return { openId: name, name }
  const args = ['contact', '+search-user', '--query', String(name), '--as', 'user', '--format', 'json']
  let out
  try {
    out = await runLark(larkCli || 'lark-cli', args, { larkCliHome, profile })
  } catch (error) {
    if (!/need_user_authorization|token_missing|user_authorization|auth login/i.test(String(error?.message || error))) {
      throw error
    }
    const fallbackHome = process.env.LARK_CLI_HOME || path.join(os.homedir(), '.lark-cli')
    if (path.resolve(fallbackHome) === path.resolve(larkCliHome || '')) throw error
    out = await runLark(larkCli || 'lark-cli', args, { larkCliHome: fallbackHome, profile: '' })
  }
  const data = JSON.parse(out)
  if (data?.ok === false) {
    throw new Error(`lark-cli ${data.error?.type || 'error'}: ${data.error?.message || 'owner lookup failed'}`)
  }
  if (data?.data?.users?.length > 1) throw new Error('匹配到多个用户，请填写应用对应的 open_id')
  const user = data?.data?.users?.[0]
  if (!user?.open_id) throw new Error(`未找到用户：${name}`)
  return { openId: user.open_id, name: user.localized_name || String(name) }
}

function initLarkCli({ larkCli, appId, appSecret, brand, larkCliHome = '', profile = '' }) {
  return new Promise((resolve, reject) => {
    const env = { ...process.env }
    if (larkCliHome) env.LARK_CLI_HOME = larkCliHome
    const args = ['config', 'init', '--app-id', appId, '--app-secret-stdin', '--brand', brand]
    if (profile) args.push('--name', profile)
    const proc = spawn(larkCli, args, {
      stdio: ['pipe', 'pipe', 'pipe'],
      shell: process.platform === 'win32',
      env,
    })
    let out = ''
    let err = ''
    proc.stdout.on('data', chunk => { out += chunk })
    proc.stderr.on('data', chunk => { err += chunk })
    proc.on('error', reject)
    proc.on('exit', code => code === 0 ? resolve() : reject(new Error(`${err}\n${out}`.trim() || `lark-cli exited ${code}`)))
    proc.stdin.end(String(appSecret))
  })
}

function hasAppConfig(home, appId) {
  try {
    const raw = JSON.parse(fs.readFileSync(path.join(home, 'config.json'), 'utf8'))
    return (raw.apps || []).some(app => app.appId === appId)
  } catch { return false }
}

function isRateLimit(error) {
  return /rate_limit|429|TAT endpoint rate limited/i.test(String(error?.message || error || ''))
}

function managedLarkHome(root, settings) {
  const botId = String(settings.appId || 'unconfigured').replace(/[^A-Za-z0-9_-]+/g, '_')
  const target = path.join(root, 'bots', botId, 'lark-cli-home')
  const profile = String(settings.appId || settings.profile || '')
  if (settings.appId) fs.mkdirSync(target, { recursive: true, mode: 0o700 })
  return { home: target, profile }
}

export { LarkChannel } from './src/channel.js'
