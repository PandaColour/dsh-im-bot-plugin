import { ownerEventGuide } from './events.js'
import { randomUUID } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { messageText } from './contracts.js'
import { SCHEDULE_CLI_SECTION } from './scheduled.js'
import { registerTaskTools } from './tools.js'
import { runHeadless } from './dsh-runner.js'
import { BRANCH_SECTION } from './branch-prompt.js'

function textOfMessage(message) {
  if (!message) return ''
  const content = Array.isArray(message.content) ? message.content : []
  return content
    .filter(block => block?.type === 'text' && typeof block.text === 'string')
    .map(block => block.text)
    .join('\n')
}

const FINAL_ANSWER_SECTION = `## IM 回复格式（唯一输出格式）
整轮回复只输出一个 JSON 对象，作为最终回复：
{"action": true, "reply_text": "...", "files": [], "images": [], "continue": false}

- action：布尔值。true = 回复；false = 不发送。
- reply_text：发给用户的普通文字。
- files：当前会话工作目录内的文件路径数组。
- images：图片路径或结构化图表数据数组。
- continue：本轮结束后是否继续（默认 false）。
- 不要输出 JSON 之外的文字，不要使用 Markdown 代码块。`

function readResponseTemplate(context) {
  const cwd = context?.agent?.session?.header?.cwd || context?.agent?.session?.meta?.cwd || context?.agent?.session?.cwd || ''
  if (!cwd) return ''
  try {
    const root = fs.readFileSync(path.join(cwd, '.im-bot-root'), 'utf8').trim()
    return fs.readFileSync(path.join(root || cwd, 'system_prompt.md'), 'utf8')
  } catch {
    try { return fs.readFileSync(path.join(cwd, 'system_prompt.md'), 'utf8') } catch { return '' }
  }
}

function installImPrompt(agentCtx) {
  if (!agentCtx?.systemPrompt?.section) return
  agentCtx.systemPrompt.section({
    name: 'im-bot:response-template',
    order: 1200,
    interpolate: false,
    text: context => readResponseTemplate(context),
  })
  agentCtx.systemPrompt.section({
    name: 'im-bot:final-answer-format',
    order: 1500,
    interpolate: false,
    text: FINAL_ANSWER_SECTION,
  })
  agentCtx.systemPrompt.section({
    name: 'im-bot:schedule-cli',
    order: 1600,
    interpolate: false,
    text: SCHEDULE_CLI_SECTION,
  })
  agentCtx.systemPrompt.section({
    name: 'im-bot:branch-guidance',
    order: 1700,
    interpolate: false,
    text: BRANCH_SECTION,
  })
}

function lastCompletedBoundary(events) {
  for (let index = events.length - 1; index >= 0; index -= 1) {
    if (events[index]?.type === 'turn/end') return events[index].seq
  }
  return undefined
}

async function loadBuildForkSeed() {
  try {
    const module = await import('@deepseek-ai/dsh-session/fork')
    if (typeof module.buildForkSeed === 'function') return module.buildForkSeed
  } catch {}
  try {
    const entry = fs.realpathSync(process.argv[1])
    const marker = '/node_modules/@deepseek-ai/'
    const cut = entry.lastIndexOf(marker)
    if (cut >= 0) {
      const root = entry.slice(0, cut)
      const file = path.join(root, 'node_modules', '@deepseek-ai', 'dsh-session', 'lib', 'types', 'fork.js')
      const module = await import(pathToFileURL(file).href)
      if (typeof module.buildForkSeed === 'function') return module.buildForkSeed
    }
  } catch {}
  throw new Error('buildForkSeed is unavailable')
}

/**
 * DSH 0.3 requires every new/resumed Agent to name a provider and model.
 * The IM bot has no per-conversation model UI, so it uses the profile's
 * default selection (the same one the Web/headless agents start from).
 */
function defaultAgentOptions(ctx) {
  let selection
  try { selection = ctx.get?.('agentDefaultModel')?.currentSelection?.() } catch { selection = undefined }
  if (!selection?.provider || !selection?.model) return undefined
  return {
    provider: selection.provider,
    model: selection.model,
    ...(selection.reasoningEffort === undefined ? {} : { reasoningEffort: selection.reasoningEffort }),
  }
}

/**
 * DSH 0.3 builds each Agent's tool surface from its agent preset (bash, fs,
 * web, skills, ...). Without mounting one, the IM Agent only sees Host-level
 * rows (worktree) and cannot do anything. Reuse the profile default preset;
 * for an existing session reuse the preset recorded in its log.
 */
async function mountAgentPreset(ctx, agentCtx, presetId) {
  const presets = ctx.get?.('agentPresets')
  if (!presets) return undefined
  const resolved = await presets.resolve(presetId)
  await presets.mount(agentCtx, resolved.id)
  return resolved.id
}

function recordedPreset(ctx, session) {
  try { return ctx.get?.('agentPresets')?.presetForSession?.(session) ?? undefined } catch { return undefined }
}

async function resolveDefaultPreset(ctx) {
  try { return (await ctx.get?.('agentPresets')?.resolve())?.id } catch { return undefined }
}

function userMessage(text) {
  return {
    id: randomUUID(),
    role: 'user',
    content: [{ type: 'text', text: String(text || '') }],
    source: { kind: 'user' },
  }
}

/**
 * DSH Host adapter.
 *
 * One live Agent is kept per conversation session. A task resolves at the
 * first turn/end after its followup was accepted. The session log remains the
 * source of truth; this map is only a runtime cache.
 */
export class DshAgentRuntime {
  constructor(ctx, { logger = console, models, profile } = {}) {
    if (!ctx?.agents) throw new Error('DshAgentRuntime requires ctx.agents')
    this.ctx = ctx
    this.models = models
    this.profile = profile
    this.bindings = new Map()
    this.logger = logger
    this.handles = new Map()
    this.active = new Map()
    this.watchers = new Map()
    this.watcherTexts = new Map()
    this.disposers = []
    this.disposers.push(ctx.on('session/event', (session, event) => {
      this._onSessionEvent(session, event)
    }))
  }

  backgroundOptions(channelId) {
    return { selection: this.models?.current(channelId), profile: this.profile }
  }

  backgroundFor(channelId) {
    return options => runHeadless({ ...options, ...this.backgroundOptions(channelId) })
  }

  setupIm(agentCtx, id) {
    installImPrompt(agentCtx)
    if (this.hub) agentCtx.systemPrompt?.section({
      name: 'im-bot:owner-events', order: 1210, interpolate: false,
      text: () => ownerEventGuide(this.hub, this.bindings.get(id)),
    })
    if (this.hub) agentCtx.effect(() => registerTaskTools(agentCtx, this.hub))
  }

  async ensureSession({ workspace, sessionId = '', fresh = false, conversation, selection } = {}) {
    const id = !fresh && sessionId ? sessionId : randomUUID()
    if (conversation) this.bindings.set(id, { ...conversation, workspace })
    let handle = this.handles.get(id)
    if (!handle) {
      if (!fresh && sessionId) {
        handle = await this.ctx.agents.resume({
          resumeSessionId: id,
          agentOptions: selection ?? defaultAgentOptions(this.ctx),
          setup: async (agentCtx, agent) => {
            this.setupIm(agentCtx, id)
            await mountAgentPreset(this.ctx, agentCtx, recordedPreset(this.ctx, agent?.session))
          },
        })
      } else {
        const agentPreset = await resolveDefaultPreset(this.ctx)
        handle = await this.ctx.agents.create({
          sessionId: id,
          meta: { cwd: workspace, ...(agentPreset === undefined ? {} : { agentPreset }) },
          agentOptions: selection ?? defaultAgentOptions(this.ctx),
          setup: async agentCtx => {
            this.setupIm(agentCtx, id)
            await mountAgentPreset(this.ctx, agentCtx, agentPreset)
          },
        })
      }
      this.handles.set(id, handle)
    }
    return id
  }

  getSession(sessionId) {
    return this.handles.get(String(sessionId || ''))?.agent?.session || null
  }

  hasCompletedTurn(sessionId) {
    const source = this.getSession(sessionId)
    if (!source) return false
    return source.snapshotEvents().some(event => event?.type === 'turn/end')
  }

  async forkSession({ sourceSessionId, workspace }) {
    const source = this.getSession(sourceSessionId)
    if (!source) throw new Error('source session is not live')
    const events = source.snapshotEvents()
    const boundary = lastCompletedBoundary(events)
    if (boundary === undefined) throw new Error('source session has no completed turn to fork')
    const buildForkSeed = await loadBuildForkSeed()
    const seed = buildForkSeed(events, boundary)
    const childId = randomUUID()
    const conversation = this.bindings.get(sourceSessionId)
    if (conversation) this.bindings.set(childId, conversation)
    const selection = this.models?.current(conversation?.channelId)
    const agentPreset = recordedPreset(this.ctx, source) ?? await resolveDefaultPreset(this.ctx)
    const handle = await this.ctx.agents.create({
      sessionId: childId,
      seed,
      inheritedEventCount: boundary + 1,
      meta: {
        cwd: workspace || source.header?.cwd,
        isSeeded: true,
        ...(agentPreset === undefined ? {} : { agentPreset }),
      },
      agentOptions: selection ?? defaultAgentOptions(this.ctx),
      setup: async agentCtx => {
        this.setupIm(agentCtx, childId)
        await mountAgentPreset(this.ctx, agentCtx, agentPreset)
      },
    })
    this.handles.set(childId, handle)
    return childId
  }

  watchSession(sessionId, callback) {
    const id = String(sessionId || '')
    if (!id) throw new Error('sessionId is required')
    const list = this.watchers.get(id) || new Set()
    list.add(callback)
    this.watchers.set(id, list)
    return () => {
      const current = this.watchers.get(id)
      if (!current) return
      current.delete(callback)
      if (!current.size) this.watchers.delete(id)
    }
  }

  async start({ workspace, sessionId = '', text, fresh = false, conversation }) {
    const selection = this.models?.current(conversation?.channelId)
    const id = await this.ensureSession({ workspace, sessionId, fresh, conversation, selection })
    const handle = this.handles.get(id)
    const agent = handle.agent
    let resolve
    let reject
    const result = new Promise((res, rej) => { resolve = res; reject = rej })
    this.active.set(id, { resolve, reject, texts: [], fresh })
    try {
      // Cached and restored agents may already have a durable model/selection.
      if (selection) agent.model.select(selection)
      agent.followup(userMessage(text))
    } catch (error) {
      this.active.delete(id)
      throw error
    }
    return {
      sessionId: id,
      result,
      followup: text => this._followup(id, text),
      cancel: () => agent.cancel({ kind: 'user' }),
    }
  }

  async _followup(sessionId, text) {
    const handle = this.handles.get(sessionId)
    if (!handle) throw new Error(`agent session is not live: ${sessionId}`)
    let resolve
    let reject
    const result = new Promise((res, rej) => { resolve = res; reject = rej })
    this.active.set(sessionId, { resolve, reject, texts: [] })
    handle.agent.followup(userMessage(text))
    return { sessionId, result, followup: next => this._followup(sessionId, next), cancel: () => handle.agent.cancel({ kind: 'user' }) }
  }

  async cancel(sessionId) {
    const handle = this.handles.get(sessionId)
    if (handle) handle.agent.cancel({ kind: 'user' })
    const active = this.active.get(sessionId)
    if (active) {
      active.resolve({ ok: false, text: '', error: 'canceled' })
      this.active.delete(sessionId)
    }
  }

  async shutdown() {
    for (const dispose of this.disposers.splice(0)) {
      try { dispose() } catch {}
    }
    for (const handle of this.handles.values()) {
      try { await handle.dispose() } catch {}
    }
    this.handles.clear()
    this.bindings.clear()
    this.active.clear()
    this.watchers.clear()
    this.watcherTexts.clear()
  }

  _onSessionEvent(session, event) {
    const id = session?.id
    if (!id) return
    const active = this.active.get(id)
    if (event?.type === 'assistant/message') {
      const text = textOfMessage(event.data?.message)
      if (!text.trim()) return
      if (active) active.texts.push(text)
      else if (this.watchers.has(id)) {
        const texts = this.watcherTexts.get(id) || []
        texts.push(text)
        this.watcherTexts.set(id, texts)
      }
      return
    }
    if (event?.type !== 'turn/end') return
    if (active) {
      this.active.delete(id)
      const reason = event.data?.reason
      if (reason?.kind === 'error') {
        active.resolve({
          ok: false, text: '', error: reason.error?.message || 'model request failed',
          code: reason.error?.code || 'UNKNOWN',
        })
        return
      }
      if (reason?.kind === 'max-tokens') {
        active.resolve({ ok: false, text: '', error: 'output token limit reached', code: 'MAX_TOKENS' })
        return
      }
      const text = active.texts.join('\n').trim()
      if (text) active.resolve({ ok: true, text })
      else active.resolve({ ok: false, text: '', error: 'empty assistant response' })
      return
    }
    const watchers = this.watchers.get(id)
    if (!watchers?.size) return
    const text = (this.watcherTexts.get(id) || []).join('\n').trim()
    this.watcherTexts.delete(id)
    for (const watcher of watchers) {
      try { watcher({ ok: true, text }) } catch {}
    }
  }
}
