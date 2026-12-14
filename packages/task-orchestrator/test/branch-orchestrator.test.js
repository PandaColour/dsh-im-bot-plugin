import test from 'node:test'
import assert from 'node:assert/strict'
import { TaskOrchestrator } from '../src/orchestrator.js'
import { MemoryStore } from '../src/store.js'
import { WorkspaceManager } from '../src/workspace.js'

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
  throw new Error('timeout')
}

test('agent fork switches the next-turn binding while A keeps running', async () => {
  const channel = { id: 'test', sent: [], async send(_c, payload) { this.sent.push(payload) } }
  const calls = []
  const runtime = {
    start(input) {
      const d = deferred()
      calls.push({ input, ...d })
      return Promise.resolve({ sessionId: input.sessionId || 'session-A', result: d.promise, cancel() {} })
    },
    getSession() { return {} },
    async cancel() {},
  }
  const branch = { available: true, async fork() { return 'session-B' } }
  const store = new MemoryStore()
  const orchestrator = new TaskOrchestrator({
    channel, runtime, store, branch,
    workspaces: new WorkspaceManager({ root: '/tmp/dsh-branch-test', mode: 'per_conversation' }),
    config: { foregroundSeconds: 60, progressSeconds: 3600 },
  })
  const pending = orchestrator.handleIncoming({
    channelId: 'test', conversationId: 'chat', messageId: 'm1', text: 'slow',
    senderId: 'u', principal: { id: 'u', isOwner: false },
  })
  await waitFor(() => calls.length === 1)
  const result = await orchestrator.forkForSession('session-A', { alias: 'long', trigger: 'agent' })
  assert.equal(result.activated, true)
  assert.equal(result.forkedSessionId, 'session-B')
  assert.equal(store.getConversation('test:chat').sessionId, 'session-B')
  assert.equal(store.listTasks({ conversationKey: 'test:chat' })[0].runtimeType, 'branch')
  calls[0].resolve({ ok: true, text: JSON.stringify({ action: true, reply_text: 'done' }) })
  const task = await pending
  assert.equal(task.status, 'done')
  assert.equal(channel.sent.at(-1).text, 'done')
})

test('branch fork limit returns activated=false without failing A', async () => {
  const channel = { id: 'test', sent: [], async send(_c, payload) { this.sent.push(payload) } }
  const calls = []
  const runtime = {
    start(input) {
      const d = deferred(); calls.push({ input, ...d })
      return Promise.resolve({ sessionId: 'session-A', result: d.promise, cancel() {} })
    },
    getSession() { return {} },
    async cancel() {},
  }
  const store = new MemoryStore()
  for (let i = 0; i < 5; i += 1) {
    store.setTask(`b${i}`, {
      id: `b${i}`, conversationKey: 'test:chat', runtimeType: 'branch', status: 'background',
      sessionId: `s${i}`, conversation: {}, workspace: '/tmp',
    })
  }
  const branch = { available: true, async fork() { throw new Error('should not fork') } }
  const orchestrator = new TaskOrchestrator({
    channel, runtime, store, branch,
    workspaces: new WorkspaceManager({ root: '/tmp/dsh-branch-limit-test', mode: 'per_conversation' }),
    config: { foregroundSeconds: 60, progressSeconds: 3600 },
  })
  const pending = orchestrator.handleIncoming({
    channelId: 'test', conversationId: 'chat', messageId: 'm2', text: 'x',
    senderId: 'u', principal: { id: 'u', isOwner: false },
  })
  await waitFor(() => calls.length === 1)
  const result = await orchestrator.forkForSession('session-A', { trigger: 'agent' })
  assert.equal(result.activated, false)
  assert.equal(result.reason, 'branch_limit')
  assert.equal(channel.sent.filter(item => item.text?.includes('长时间任务')).length, 1)
  calls[0].resolve({ ok: true, text: JSON.stringify({ action: true, reply_text: 'ok' }) })
  await pending
})

test('concurrent agent fork and timeout use one lock and create only one child', async () => {
  const channel = { id: 'test', sent: [], async send(_c, payload) { this.sent.push(payload) } }
  const calls = []
  let forks = 0
  const runtime = {
    start(input) {
      const d = deferred(); calls.push({ input, ...d })
      return Promise.resolve({ sessionId: 'session-A', result: d.promise, cancel() {} })
    },
    getSession() { return {} },
    async cancel() {},
  }
  const branch = {
    available: true,
    async fork() { forks += 1; await new Promise(r => setTimeout(r, 20)); return 'session-B' },
  }
  const orchestrator = new TaskOrchestrator({
    channel, runtime, store: new MemoryStore(), branch,
    workspaces: new WorkspaceManager({ root: '/tmp/dsh-branch-race-test', mode: 'per_conversation' }),
    config: { foregroundSeconds: 0.01, progressSeconds: 3600 },
  })
  const pending = orchestrator.handleIncoming({
    channelId: 'test', conversationId: 'chat', messageId: 'm-race', text: 'slow',
    senderId: 'u', principal: { id: 'u', isOwner: false },
  })
  await waitFor(() => calls.length === 1)
  const results = await Promise.all([
    orchestrator.forkForSession('session-A', { trigger: 'agent' }),
    orchestrator.forkForSession('session-A', { trigger: 'timeout' }),
  ])
  assert.equal(forks, 1)
  assert.equal(results.filter(item => item.activated && !item.already).length, 1)
  assert.ok(results.some(item => item.already === true))
  calls[0].resolve({ ok: true, text: JSON.stringify({ action: true, reply_text: 'done' }) })
  await pending
})

test('first turn without a completed turn clears the binding and creates B next message', async () => {
  const channel = { id: 'test', sent: [], async send(_c, payload) { this.sent.push(payload) } }
  const calls = []
  let forks = 0
  const runtime = {
    start(input) {
      const d = deferred(); calls.push({ input, ...d })
      return Promise.resolve({ sessionId: 'session-A', result: d.promise, cancel() {} })
    },
    hasCompletedTurn() { return false },
    getSession() { return {} },
    async cancel() {},
  }
  const branch = { available: true, async fork() { forks += 1; return 'should-not-be-used' } }
  const store = new MemoryStore()
  const orchestrator = new TaskOrchestrator({
    channel, runtime, store, branch,
    workspaces: new WorkspaceManager({ root: '/tmp/dsh-branch-first-turn', mode: 'per_conversation' }),
    config: { foregroundSeconds: 0.01, progressSeconds: 3600 },
  })
  const pending = orchestrator.handleIncoming({
    channelId: 'test', conversationId: 'chat', messageId: 'm-first', text: 'first long task',
    senderId: 'u', principal: { id: 'u', isOwner: false },
  })
  await waitFor(() => calls.length === 1)
  await new Promise(resolve => setTimeout(resolve, 30))
  const task = orchestrator.status(store.listTasks({ conversationKey: 'test:chat' })[0].id)
  assert.equal(task.runtimeType, 'branch')
  assert.equal(task.forkMode, 'new_session')
  assert.equal(task.forkedSessionId, '')
  assert.equal(store.getConversation('test:chat').sessionId, '')
  assert.equal(forks, 0)
  assert.ok(channel.sent.some(item => String(item.text).includes('任务转后台处理')))
  calls[0].resolve({ ok: true, text: JSON.stringify({ action: true, reply_text: 'done' }) })
  await pending
})
