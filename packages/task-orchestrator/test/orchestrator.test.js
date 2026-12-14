import test from 'node:test'
import assert from 'node:assert/strict'
import { TaskOrchestrator } from '../src/orchestrator.js'
import { MemoryStore } from '../src/store.js'
import { WorkspaceManager } from '../src/workspace.js'
import { conversationKey } from '../src/contracts.js'

class FakeChannel {
  constructor() { this.id = 'test'; this.sent = [] }
  async send(conversation, payload) { this.sent.push({ conversation, payload }) }
}

function deferred() {
  let resolve, reject
  const promise = new Promise((res, rej) => { resolve = res; reject = rej })
  return { promise, resolve, reject }
}

function makeOrchestrator({ foregroundSeconds = 60, branch = null } = {}) {
  const channel = new FakeChannel()
  const calls = []
  const runtime = {
    canceled: [],
    starts: [],
    start(input) {
      const d = deferred()
      const call = { input, ...d, cancel: () => { this.canceled.push(input) } }
      calls.push(call)
      this.starts.push(call)
      return Promise.resolve({
        sessionId: input.sessionId || 'session-1',
        result: d.promise,
        cancel: call.cancel,
      })
    },
    async cancel(id) { this.canceled.push(id) },
  }
  const store = new MemoryStore()
  const workspaces = new WorkspaceManager({
    root: '/tmp/dsh-im-bot-test',
    mode: 'per_conversation',
  })
  const orchestrator = new TaskOrchestrator({
    channel,
    runtime,
    store,
    workspaces,
    config: { foregroundSeconds, progressSeconds: 3600 },
    branch,
  })
  return { orchestrator, channel, runtime, calls, store }
}

const answer = text => JSON.stringify({ action: true, reply_text: text })

const message = (text = 'hello', id = 'm1') => ({
  channelId: 'test',
  conversationId: 'chat-1',
  messageId: id,
  text,
  senderId: 'user-1',
  principal: { id: 'user-1', isOwner: false },
})

async function waitFor(predicate, timeout = 1000) {
  const end = Date.now() + timeout
  while (Date.now() < end) {
    if (predicate()) return
    await new Promise(resolve => setTimeout(resolve, 5))
  }
  throw new Error('waitFor timeout')
}

test('default fast task sends result and marks done', async () => {
  const { orchestrator, channel, calls } = makeOrchestrator()
  const taskPromise = orchestrator.handleIncoming(message())
  await waitFor(() => calls.length === 1)
  calls[0].resolve({ ok: true, text: answer('answer') })
  const task = await taskPromise
  assert.equal(task.status, 'done')
  assert.deepEqual(channel.sent.at(-1).payload, { text: 'answer', files: [], images: [], card: null })
})

test('default timeout without branch waits in foreground and delivers later', async () => {
  const { orchestrator, channel, calls } = makeOrchestrator({ foregroundSeconds: 0.01 })
  const pending = orchestrator.handleIncoming(message('slow', 'm2'))
  await waitFor(() => calls.length === 1)
  await new Promise(resolve => setTimeout(resolve, 20))
  assert.match(channel.sent[0].payload.text, /长时间任务/)
  calls[0].resolve({ ok: true, text: answer('later') })
  const task = await pending
  assert.equal(task.status, 'done')
  assert.equal(channel.sent.at(-1).payload.text, 'later')
})

test('timeout forks a branch session and A still delivers its result', async () => {
  const forked = []
  const branch = {
    available: true,
    async fork(input) { forked.push(input); return 'child-session' },
  }
  const { orchestrator, channel, calls, store } = makeOrchestrator({ foregroundSeconds: 0.01, branch })
  const pending = orchestrator.handleIncoming(message('slow', 'm3'))
  await waitFor(() => calls.length === 1)
  await waitFor(() => forked.length === 1)
  const task = await pending
  assert.equal(task.runtimeType, 'branch')
  assert.equal(task.forkedSessionId, 'child-session')
  assert.equal(store.getConversation('test:chat-1').sessionId, 'child-session')
  assert.match(channel.sent[0].payload.text, /运行时间长/)
  calls[0].resolve({ ok: true, text: answer('later') })
  await new Promise(resolve => setTimeout(resolve, 10))
  assert.equal(orchestrator.status(task.id).status, 'done')
  assert.equal(channel.sent.at(-1).payload.text, 'later')
})

test('duplicate incoming message is ignored', async () => {
  const { orchestrator, calls } = makeOrchestrator()
  const first = orchestrator.handleIncoming(message('hi', 'same'))
  await waitFor(() => calls.length === 1)
  const second = await orchestrator.handleIncoming(message('hi', 'same'))
  assert.equal(second, null)
  calls[0].resolve({ ok: true, text: answer('ok') })
  await first
})

test('conversation key is namespaced', () => {
  assert.equal(conversationKey({ channelId: 'lark', conversationId: 'oc_1' }), 'lark:oc_1')
})

test('adds an acknowledgement reaction before the Agent starts', async () => {
  const { orchestrator, channel, calls } = makeOrchestrator()
  const reacted = []
  channel.react = async (messageId, emoji) => { reacted.push([messageId, emoji]) }
  const pending = orchestrator.handleIncoming(message('hello', 'm-ack'))
  await waitFor(() => calls.length === 1)
  assert.deepEqual(reacted, [['m-ack', 'Get']])
  calls[0].resolve({ ok: true, text: answer('hi') })
  await pending
})
