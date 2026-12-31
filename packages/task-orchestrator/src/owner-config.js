import { readFileSync } from 'node:fs'
import { parse } from 'yaml'
import { generalTools } from './expert-guard.js'
import { roundPolicy } from './continue.js'

const name = 'dsh-im-config'
const provider = 'dsh-im-owner'
let guide

// Only the bundled instructions are static. Never cache one bot's settings
// in the catalog or write the skill to a shared DSH skills directory.
function instructions() {
  if (guide) return guide
  const file = new URL('../skills/dsh-im-config/SKILL.md', import.meta.url)
  const [, header, ...parts] = readFileSync(file, 'utf8').split(/^---\s*$/m)
  const body = parts.join('---').trim()
  const meta = parse(header)
  if (meta.name !== name || !meta.description || !body) throw new Error('Invalid dsh-im-config')
  const summary = { name, provider, description: meta.description, source: 'runtime',
    invocation: { modelInvocable: true, userInvocable: false } }
  guide = { summary, body }
  return guide
}

// Project known values only. Even route names and effort IDs can be
// arbitrary user input. Errors can include paths and configuration text.
const models = new Set(['deepseek-flash', 'deepseek-v4-pro', 'deepseek-v4-flash', 'deepseek-chat', 'deepseek-reasoner'])
const efforts = new Set(['off', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max'])
const modelName = route => models.has(route.model) ? route.model : 'custom'
const number = value => Number.isFinite(value) ? value : null
function read(fn) {
  try { return fn() ?? null } catch { return null }
}

function routeInfo(route) {
  if (!route?.model) return null
  const effort = route.reasoningEffort
  return { model: modelName(route), reasoningEffort: !effort ? 'default' : efforts.has(effort) ? effort : 'custom' }
}

// Only the last delegated job in this exact Owner DM. Skip other accounts,
// redeliveries and unobserved preflight choices. Never copy a task or a child ID.
function latestDelegation(store, task) {
  if (!task.conversationKey || !store) return null
  const history = store.listTasks({conversationKey:task.conversationKey})
  const job = history.findLast(entry => entry.account === task._expert.account &&
    entry.conversationKey === task.conversationKey && entry.conversation?.kind === 'private' &&
    entry.conversation.channelId === task.conversation.channelId &&
    entry.conversation.conversationId === task.conversation.conversationId &&
    entry.conversation.principal?.isOwner === true &&
    entry.conversation.principal.id === task.conversation.principal.id &&
    Object.values(entry.experts ?? {}).some(item => !item.cached))
  if (!job) return null
  const statuses = ['running','blocked','completed','failed','cancelled','interrupted']
  const reasons = ['transient','auth','quota','adapter','model','effort']
  return Object.entries(job.experts).filter(([,item]) => !item.cached).slice(-8).map(([key,item]) => ({
    kind: key.startsWith('@general#') ? 'general' : 'expert',
    status: statuses.includes(item.status) ? item.status : 'unknown',
    routes: (item.routeHistory ?? []).slice(-8).map(row => ({
      ...routeInfo(row), fallback:row.fallback === true,
      ...(reasons.includes(row.reason) && {reason:row.reason}),
    })),
  }))
}

function delegationInfo(ctx, store, task) {
  const service = read(() => ctx.get('subagentModelSelection'))
  const choices = read(() => {
    const routes = service.allowedRoutes()
    if (routes === undefined) return { selection: 'disabled' }
    if (Array.isArray(routes) && routes.length) {
      return { selection: 'enabled', allowedCount: routes.length, allowedModels: routes.map(modelName) }
    }
  })
  const defaultModel = read(() => {
    const route = service.defaultRoute()
    return route ? modelName(route) : 'parent'
  })
  return { ...(choices ?? { selection: 'unavailable' }), defaultModel,
    generalTools, lastInThisChat:read(() => latestDelegation(store,task)) }
}

function expertCounts(registry) {
  const roles = Object.values(registry.read())
  const enabled = roles.filter(role => role.enabled !== false)
  return { total: roles.length, enabled: enabled.length,
    ownerAuthorized: enabled.filter(role => role.access?.owner !== false).length }
}

function currentSettings(ctx, bot, task, store) {
  const {conversation} = task
  const { registry, channel, config, scheduler } = bot
  const { id } = channel
  const main = (kind, chat) => read(() => routeInfo(registry.models.current(id, kind, chat)))
  const targetCount = section => read(() => Object.keys(registry.models.main.targets(id, section)).length)
  const result = {
    channel: id,
    ownerCount: number(channel.owners.size),
    group: {
      replyOn: channel.replyOn === 'all' ? 'all' : 'mention',
    },
    main: { owner: main('owner'), other: main('other'), group: main('group'),
      currentChat: main('owner', conversation),
      userOverrideCount: targetCount('users'), groupOverrideCount: targetCount('groups'),
      fallback: read(() => registry.models.main.fallback(id).map(routeInfo)) },
    experts: read(() => expertCounts(registry)),
    delegation: delegationInfo(ctx, store, task),
    session: {
      session_gap_hours: read(() => number(config.sessionPolicy.hoursFor(id))),
      maxContinueRounds: roundPolicy(channel, conversation, config).limit,
    },
    branch: { foregroundSeconds: number(config.foregroundSeconds), progressSeconds: number(config.progressSeconds) },
    scheduler: scheduler ? { intervalMs: number(scheduler.intervalMs), concurrency: number(scheduler.concurrency) } : null,
  }
  if (id !== 'wecom') {
    result.group.privateGroupCount = number(channel.privateGroups?.size)
  }
  if (id === 'lark') {
    const context = read(() => channel.chatContext.read())
    result.lark = {
      mentionContextCount: number(context?.count),
      overrideCount: read(() => Object.keys(context.overrides).length),
      quoteReplies: read(() => {
        const value = bot.history.quoteReplies(channel, conversation.conversationId)
        return typeof value === 'boolean' ? value : null
      }),
    }
  }
  return result
}

export function registerOwnerConfig(runtime, parent, state) {
  const { task } = state
  const { registry, account, controller } = task._expert
  const { channelId } = task.conversation
  const bot = runtime.hub.channels.get(channelId)
  const active = () => runtime.parents.get(parent) === state && task.sessionId === parent.id &&
    !controller.signal.aborted && parent.session?.header?.origin !== 'subagent' &&
    ['default', 'branch'].includes(task.runtimeType) && ['queued', 'running', 'background'].includes(task.status) &&
    bot && !bot.stopped && runtime.hub.channels.get(channelId) === bot && bot.registry === registry &&
    bot.channel === registry.channel && bot.channel.id === channelId && task.conversation.channelId === channelId &&
    registry.account === account && registry.isOwner(task.conversation)
  if (!['lark', 'wecom', 'dingtalk', 'qq'].includes(channelId) || !active()) return
  const skills = parent.ctx.get?.('skills')
  if (!skills?.registerProvider) return
  const bundled = read(instructions)
  if (!bundled) {
    console.warn('[im-bot] 无法加载 dsh-im-config 指南')
    return
  }
  const { summary, body } = bundled
  return skills.registerProvider(({ signal }) => {
    // A cached catalog entry is not proof that the caller is still authorized.
    const visible = options => options?.scope === parent && !signal.aborted && !options.signal?.aborted && active()
    return {
      name: provider,
      async list(options) {
        return visible(options) ? [{ ...summary, rank: 250, locator: name }] : []
      },
      async get(candidate, options) {
        if (candidate.name !== name || !visible(options)) return
        const data = currentSettings(runtime.ctx, bot, task, runtime.hub.store)
        const content = [body, '## 当前机器人配置摘要（已脱敏）', '```json\n' + JSON.stringify(data, null, 2) + '\n```'].join('\n\n')
        return { ...summary, content }
      },
    }
  })
}
