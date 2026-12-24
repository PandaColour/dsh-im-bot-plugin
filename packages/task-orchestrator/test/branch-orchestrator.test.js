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
  assert.deepEqual(channel.sent, [{ replyTo: 'm1', text: `「long」任务转后台执行，branch jobID = ${result.jobId}` }])
  calls[0].resolve({ ok: true, text: JSON.stringify({ action: true, reply_text: 'done' }) })
  const task = await pending
  await waitFor(() => task.status === 'done')
  assert.equal(task.status, 'done')
  assert.equal(channel.sent.at(-1).text, 'done')
  assert.equal(channel.sent.at(-1).replyTo, 'm1')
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
  assert.equal(channel.sent.length, 1)
  assert.match(channel.sent[0].text, /长时间任务/)
  assert.equal(channel.sent[0].replyTo, 'm2')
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
  assert.deepEqual(channel.sent, [{ replyTo: 'm-race', text: `「slow」任务转后台执行，branch jobID = ${results[0].jobId}` }])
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
  assert.equal(channel.sent.length, 1)
  assert.equal(channel.sent[0].replyTo, 'm-first')
  assert.equal(channel.sent[0].text, `「first long task」任务转后台执行，branch jobID = ${task.id}`)
  calls[0].resolve({ ok: true, text: JSON.stringify({ action: true, reply_text: 'done' }) })
  await pending
})

for (const first of [false, true]) {
  test('active fork releases the lane before A finishes, cancel keeps B ' + (first ? '(first turn)' : '(seeded)'), async t => {
    const jobs = []
    const sent = []
    const store = new MemoryStore()
    const runtime = {
      async start({ sessionId, text }) {
        const job = { ...deferred(), sessionId: sessionId || 's' + jobs.length, text }
        jobs.push(job)
        return { sessionId: job.sessionId, result: job.promise }
      },
      hasCompletedTurn: () => !first,
      async cancel(id) { jobs.find(job => job.sessionId === id).resolve({ ok: false, error: 'canceled' }) },
    }
    const bot = new TaskOrchestrator({
      runtime, store, branch: { available: true, fork: async () => 'B' },
      channel: { id: 'test', async send(_, p) { sent.push(p.text) } },
      workspaces: { ensure: async () => '/tmp' },
    })
    t.after(() => bot.shutdown())
    const incoming = { channelId: 'test', conversationId: 'chat', senderId: 'u' }
    const a = bot.handleIncoming({ ...incoming, messageId: 'a', text: 'long' })
    await waitFor(() => jobs.length === 1)
    const branch = await bot.forkForSession('s0')
    assert.deepEqual(sent, [`「long」任务转后台执行，branch jobID = ${branch.jobId}`])
    const b = bot.handleIncoming({ ...incoming, messageId: 'b', text: 'next' })
    await new Promise(resolve => setImmediate(resolve))
    assert.equal(jobs.length, 2)
    assert.equal(jobs[1].sessionId, first ? 's1' : 'B')
    await bot.cancel(branch.jobId)
    await new Promise(resolve => setImmediate(resolve))
    assert.equal(jobs.length, 2)
    assert.equal(store.getConversation('test:chat').sessionId, jobs[1].sessionId)
    assert.equal(bot.status(branch.jobId).status, 'canceled')
    jobs[1].resolve({ ok: true, text: '{"action":true,"reply_text":"next done"}' })
    await Promise.all([a, b])
    assert.equal(sent.at(-1), 'next done')
  })
}

test('removal cancels the live first-turn branch without retrying into a deleted group', async t => {
  const store = new MemoryStore()
  const jobs = []
  const runtime = {
    async start() {
      const job = deferred()
      jobs.push(job)
      return { sessionId: 'group-' + jobs.length, result: job.promise }
    },
    hasCompletedTurn: () => false,
    async cancel() { jobs[0].resolve({ ok: false, error: 'canceled' }) },
  }
  const bot = new TaskOrchestrator({
    runtime, store, branch: { available: true },
    channel: { id: 'test', async send() {} },
    workspaces: { ensure: async () => '/tmp', remove: async () => ({ removed: true }) },
  })
  t.after(() => bot.shutdown())
  const incoming = { channelId: 'test', conversationId: 'team', kind: 'group', messageId: 'a', text: 'slow' }
  const pending = bot.handleIncoming(incoming)
  await waitFor(() => jobs.length === 1)
  await bot.forkForSession('group-1')
  const task = await pending
  await bot.handleGroupRemoved(incoming)
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(task.status, 'canceled')
  assert.equal(jobs.length, 1)
  assert.equal(store.getConversation('test:team'), null)
})

test('restart retires orphan branches once for the matching bot, never live or foreign tasks', async () => {
  const store = new MemoryStore(), sent = []
  const channel = { id: 'lark', profile: 'cli_a', send: async (_, p) => sent.push(p) }
  const bot = new TaskOrchestrator({ channel, store, runtime: {}, workspaces: {} })
  const conversation = { channelId: 'lark', conversationId: 'c', kind: 'group' }
  store.setConversation('lark:c', conversation)
  for (const id of ['dead', 'live', 'other']) {
    const job = { id, conversation, conversationKey: 'lark:c', runtimeType: 'branch', status: 'background',
      botAccount: id === 'other' ? 'cli_b' : 'cli_a', messageId: 'om_' + id }
    store.setTask(id, job)
    if (id === 'live') bot.tasks.set(id, job)
  }
  await bot.recoverBranches()
  await bot.recoverBranches()
  assert.equal(sent.length, 1)
  assert.equal(sent[0].replyTo, 'om_dead')
  assert.equal(store.getTask('dead').status, 'interrupted')
  assert.equal(store.getTask('live').status, 'background')
})
