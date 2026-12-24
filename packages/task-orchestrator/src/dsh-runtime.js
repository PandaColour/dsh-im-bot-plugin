import { ownerEventGuide } from './events.js'
import { randomUUID } from 'node:crypto'
import { FINAL_ANSWER_SECTION } from './final-answer.js'
import { SCHEDULE_CLI_SECTION } from './scheduled.js'
import { registerTaskTools } from './tools.js'
import { runHeadless } from './dsh-runner.js'
import { BRANCH_SECTION } from './branch-prompt.js'
import { installMarkdownRead } from './markdown-read.js'

function textOfMessage(message) {
  if (!message) return ''
  const content = Array.isArray(message.content) ? message.content : []
  return content
    .filter(block => block?.type === 'text' && typeof block.text === 'string')
    .map(block => block.text)
    .join('\n')
}

function installImPrompt(agentCtx, render) {
  if (!agentCtx?.systemPrompt?.section) return
  agentCtx.systemPrompt.section({
    name: 'im-bot:response-template',
    order: 1200,
    interpolate: false,
    text: render,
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
    this.templates = new Map()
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
    installMarkdownRead(agentCtx, id, () => this.bindings.get(id))
    installImPrompt(agentCtx, () => this.templates.get(id)?.text || '')
    if (this.hub) agentCtx.systemPrompt?.section({
      name: 'im-bot:owner-events', order: 1210, interpolate: false,
      text: () => ownerEventGuide(this.hub, this.bindings.get(id)),
    })
    if (this.hub) agentCtx.effect(() => registerTaskTools(agentCtx, this.hub))
  }

  async ensureSession({ workspace, sessionId = '', fresh = false, conversation, selection, template } = {}) {
    const id = !fresh && sessionId ? sessionId : randomUUID()
    if (template) this.templates.set(id, { template, text: template.render(id) })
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

  /**
   * Copy the observed persisted complete-turn prefix into a new IM Agent.
   * Agent creation owns the child data, including cleanup on setup failure;
   * this runtime owns its observation and per-child identity/template bindings.
   */
  async forkSession({ sourceSessionId, workspace }) {
    const source = this.getSession(sourceSessionId)
    if (!source) throw new Error('source session is not live')
    const agents = this.ctx.agents
    const createFromData = agents.createFromData.bind(agents)
    const sessionQuery = this.ctx.get('sessionQuery')
    if (!sessionQuery) throw new Error('native fork requires sessionQuery')
    const observation = await sessionQuery.observeSession(sourceSessionId, { projectionMode: 'none' })
    const childId = randomUUID()
    try {
      // Live data can advance after observation; cold reads may append recovery
      // closers that are not stored. Neither belongs in this observed prefix.
      const end = Math.min(observation.cursor + 1, observation.persistedEventCount ?? observation.cursor + 1)
      const events = await observation.data.readEvents(0, end)
      const boundary = lastCompletedBoundary(events)
      if (boundary === undefined) throw new Error('source session has no completed turn to fork')
      const cwd = workspace || observation.header.cwd
      const conversation = this.bindings.get(sourceSessionId)
      if (conversation) this.bindings.set(childId, { ...conversation, workspace: cwd })
      const template = this.templates.get(sourceSessionId)?.template
      if (template) this.templates.set(childId, { template, text: template.render(childId) })
      const selection = this.models?.current(conversation?.channelId)
      const agentPreset = recordedPreset(this.ctx, source) ?? await resolveDefaultPreset(this.ctx)
      const options = {
        // Required by DSH 0.3; DSH 0.4 also accepts the create mode.
        mode: 'create',
        agentOptions: selection ?? defaultAgentOptions(this.ctx),
        setup: async agentCtx => {
          this.setupIm(agentCtx, childId)
          await mountAgentPreset(this.ctx, agentCtx, agentPreset)
        },
      }
      const data = await observation.data.fork(childId, {
        at: boundary,
        meta: { cwd, ...(agentPreset === undefined ? {} : { agentPreset }) },
      })
      const handle = await createFromData(data, options)
      this.handles.set(childId, handle)
      return childId
    } catch (error) {
      this.bindings.delete(childId)
      this.templates.delete(childId)
      throw error
    } finally {
      observation[Symbol.dispose]()
    }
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

  async start({ workspace, sessionId = '', text, fresh = false, conversation, template, task }) {
    const selection = this.models?.current(conversation?.channelId)
    const id = await this.ensureSession({ workspace, sessionId, fresh, conversation, selection, template })
    if (this.experts && task) {
      this.experts.bind(task, id)
      this.experts.mount(this.handles.get(id).agent, task)
    }
    return this._followup(id, text, selection)
  }

  async _followup(sessionId, text, selection) {
    const agent = this.handles.get(sessionId)?.agent
    if (!agent) throw new Error(`agent session is not live: ${sessionId}`)
    const { promise: result, resolve } = Promise.withResolvers()
    const turn = { resolve, texts: [], waiting: true }
    this.active.set(sessionId, turn)
    try {
      // turn/end fires before the DSH driver retires. A synchronous followup
      // at that boundary can stay in the inbox without a new driver.
      await agent.whenIdle?.()
      if (this.active.get(sessionId) === turn) {
        turn.waiting = false
        if (selection) agent.model.select(selection)
        agent.followup(userMessage(text))
      }
    } catch (error) {
      if (this.active.get(sessionId) === turn) this.active.delete(sessionId)
      throw error
    }
    const followup = next => {
      // Render once per turn, so tool calls within it see a stable system prompt.
      const entry = this.templates.get(sessionId)
      if (entry) entry.text = entry.template.render(sessionId)
      return this._followup(sessionId, next)
    }
    return { sessionId, result, followup, cancel: () => this.cancel(sessionId) }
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

  async releaseSession(id) {
    if (this.active.has(id) || this.watchers.has(id)) return
    const handle = this.handles.get(id)
    if (!handle) return
    this.handles.delete(id)
    this.templates.delete(id)
    this.bindings.delete(id)
    try { await handle.dispose() } catch (error) { this.logger.warn('IM agent disposal failed', error) }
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
    this.templates.clear()
    this.active.clear()
    this.watchers.clear()
    this.watcherTexts.clear()
  }

  _onSessionEvent(session, event) {
    const id = session?.id
    if (!id) return
    const active = this.active.get(id)
    if (active?.waiting) return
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
