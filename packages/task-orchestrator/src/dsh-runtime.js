import { randomUUID } from 'node:crypto'
import { messageText } from './contracts.js'
import { installImPrompt } from './prompt.js'

function textOfMessage(message) {
  if (!message) return ''
  const content = Array.isArray(message.content) ? message.content : []
  return content
    .filter(block => block?.type === 'text' && typeof block.text === 'string')
    .map(block => block.text)
    .join('\n')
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
  constructor(ctx, { logger = console } = {}) {
    if (!ctx?.agents) throw new Error('DshAgentRuntime requires ctx.agents')
    this.ctx = ctx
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

  async ensureSession({ workspace, sessionId = '', direct = false } = {}) {
    const id = !direct && sessionId ? sessionId : randomUUID()
    let handle = this.handles.get(id)
    if (!handle) {
      if (!direct && sessionId) {
        handle = await this.ctx.agents.resume({
          resumeSessionId: id,
          setup: agentCtx => installImPrompt(agentCtx),
        })
      } else {
        handle = await this.ctx.agents.create({
          sessionId: id,
          meta: { cwd: workspace },
          setup: agentCtx => installImPrompt(agentCtx),
        })
      }
      this.handles.set(id, handle)
    }
    return id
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

  async start({ workspace, sessionId = '', text, direct = false }) {
    const id = await this.ensureSession({ workspace, sessionId, direct })
    const handle = this.handles.get(id)
    const agent = handle.agent
    let resolve
    let reject
    const result = new Promise((res, rej) => { resolve = res; reject = rej })
    this.active.set(id, { resolve, reject, texts: [], direct })
    try {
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
