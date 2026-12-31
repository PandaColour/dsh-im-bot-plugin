import test from 'node:test'
import assert from 'node:assert/strict'
import { parseFinalAnswer } from '../src/final-answer.js'
import { TaskOrchestrator } from '../src/orchestrator.js'
import { MemoryStore } from '../src/store.js'
import { WorkspaceManager } from '../src/workspace.js'

test('parses whole, fenced and embedded final_answer JSON', () => {
  assert.equal(parseFinalAnswer('{"action":true,"reply_text":"a"}').ok, true)
  assert.equal(parseFinalAnswer('```json\n{"action":true,"reply_text":"b"}\n```').answer.reply_text, 'b')
  assert.equal(parseFinalAnswer('prefix {"action":true,"reply_text":"c"} suffix').answer.reply_text, 'c')
  assert.equal(parseFinalAnswer('plain text').ok, false)
})

function deferred() {
  let resolve, reject
  const promise = new Promise((res, rej) => { resolve = res; reject = rej })
  return { promise, resolve, reject }
}

async function waitFor(predicate) {
  for (let i = 0; i < 200; i += 1) {
    if (predicate()) return
    await new Promise(resolve => setTimeout(resolve, 5))
  }
  throw new Error('waitFor timeout')
}

function fakeRuntime() {
  const calls = []
  function session(sessionId) {
    return {
      sessionId,
      result: null,
      async followup(text, options) {
        const d = deferred()
        calls.push({ input: { text, ...options }, ...d })
        return { sessionId, result: d.promise, followup: this.followup.bind(this), cancel() {} }
      },
      cancel() {},
    }
  }
  return {
    calls,
    async start(input) {
      const d = deferred()
      const s = session(input.sessionId || 'session-1')
      s.result = d.promise
      calls.push({ input, ...d, session: s })
      return s
    },
    async cancel() {},
  }
}

function setup(runtime) {
  const channel = { id: 'test', sent: [], async send(_c, payload) { this.sent.push(payload) } }
  const orchestrator = new TaskOrchestrator({
    channel,
    runtime,
    store: new MemoryStore(),
    workspaces: new WorkspaceManager({ root: '/tmp/dsh-final-answer' }),
    config: { foregroundSeconds: 60, progressSeconds: 3600 },
  })
  return { channel, orchestrator }
}

const message = (id = 'm1') => ({
  channelId: 'test', conversationId: 'chat', kind:'private', messageId: id, text: 'hi',
  principal: { id: 'u', isOwner: false },
})

test('invalid final_answer marks only the same-session correction as tool-free', async () => {
  const runtime = fakeRuntime()
  const { channel, orchestrator } = setup(runtime)
  const pending = orchestrator.handleIncoming(message())
  await waitFor(() => runtime.calls.length === 1)
  runtime.calls[0].resolve({ ok: true, text: 'not json' })
  await waitFor(() => runtime.calls.length === 2)
  assert.equal(runtime.calls[1].input.correction, true)
  runtime.calls[1].resolve({ ok: true, text: '{"action":false,"continue":true}' })
  await waitFor(() => runtime.calls.length === 3)
  assert.equal(runtime.calls[2].input.correction, false)
  runtime.calls[2].resolve({ ok: true, text: '{"action":true,"reply_text":"fixed"}' })
  const task = await pending
  assert.equal(task.status, 'done')
  assert.equal(channel.sent.at(-1).text, 'fixed')
})

test('runtime error starts a new session once', async () => {
  const runtime = fakeRuntime()
  const { channel, orchestrator } = setup(runtime)
  const pending = orchestrator.handleIncoming(message())
  await waitFor(() => runtime.calls.length === 1)
  runtime.calls[0].resolve({ ok: false, error: 'context window exceeded', code: 'CONTEXT_WINDOW_EXCEEDED' })
  await waitFor(() => runtime.calls.length === 2)
  assert.equal(runtime.calls[1].input.fresh, true)
  runtime.calls[1].resolve({ ok: true, text: '{"action":true,"reply_text":"new session"}' })
  const task = await pending
  assert.equal(task.status, 'done')
  assert.equal(channel.sent.at(-1).text, 'new session')
})

test('a correction error never replays the original work in another session', async () => {
  const runtime = fakeRuntime()
  const { channel, orchestrator } = setup(runtime)
  const pending = orchestrator.handleIncoming(message('m-context-correction'))
  await waitFor(() => runtime.calls.length === 1)
  runtime.calls[0].resolve({ ok: true, text: 'not json' })
  await waitFor(() => runtime.calls.length === 2)
  runtime.calls[1].resolve({ ok: false, error: 'context window exceeded', code: 'CONTEXT_WINDOW_EXCEEDED' })
  await waitFor(() => runtime.calls.length === 3 || channel.sent.length > 0)
  assert.equal(runtime.calls.length, 2)
  const task = await pending
  assert.equal(task.status, 'failed')
  assert.match(channel.sent.at(-1).text, /context window exceeded/)
})
