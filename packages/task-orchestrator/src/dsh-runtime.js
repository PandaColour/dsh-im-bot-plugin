import { randomUUID } from 'node:crypto'
import { messageText } from './contracts.js'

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
    this.disposers = []
    this.disposers.push(ctx.on('session/event', (session, event) => {
      this._onSessionEvent(session, event)
    }))
  }

  async start({ workspace, sessionId = '', text, direct = false }) {
    const id = !direct && sessionId ? sessionId : randomUUID()
    let handle = this.handles.get(id)
    if (!handle) {
      if (!direct && sessionId) {
        handle = await this.ctx.agents.resume({ resumeSessionId: id })
      } else {
        handle = await this.ctx.agents.create({
          sessionId: id,
          meta: { cwd: workspace },
        })
      }
      this.handles.set(id, handle)
    }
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
      cancel: () => agent.cancel({ kind: 'user' }),
    }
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
  }

  _onSessionEvent(session, event) {
    const id = session?.id
    if (!id) return
    const active = this.active.get(id)
    if (!active) return
    if (event?.type === 'assistant/message') {
      const text = textOfMessage(event.data?.message)
      if (text.trim()) active.texts.push(text)
      return
    }
    if (event?.type !== 'turn/end') return
    this.active.delete(id)
    const text = active.texts.join('\n').trim()
    if (text) active.resolve({ ok: true, text })
    else active.resolve({ ok: false, text: '', error: 'empty assistant response' })
  }
}
