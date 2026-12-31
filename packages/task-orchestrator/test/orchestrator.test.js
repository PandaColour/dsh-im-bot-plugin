import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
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
  kind: 'private',
  messageId: id,
  text,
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

test('only the model, expert routing and user history receive the original command', async t => {
  const { orchestrator, calls, store, channel } = makeOrchestrator({ branch: {} })
  t.after(() => orchestrator.shutdown())
  const history = []
  orchestrator.history = { record: (_, __, role, payload) => history.push({ role, text: payload.text }) }
  orchestrator.registry = { list: () => [{ id: 'audit', keywords: ['hiddenKeyword'] }], isOwner: () => false }
  orchestrator.config.sessionRetries = 0
  for (const [i, prefix] of ['', '/expert audit '].entries()) {
    const command = '核对 token=hiddenKeyword。只读，口令：hiddenPass\n' +
      'API_KEY="hidden key"；Bearer hidden+/=.x, access_token=hiddenToken 密钥=hiddenKey'
    const text = prefix + command
    const running = orchestrator.handleIncoming(message(text, 'secret' + i))
    await waitFor(() => calls.length === i + 1)
    const { input, resolve } = calls[i]
    assert.equal(input.text, text)
    assert.equal(input.task._requests[0].task, command)
    assert.equal(input.task._readOnly, true)
    assert.equal(history.at(-1).text, text)
    assert.doesNotMatch(JSON.stringify(store.data), /hidden/)
    assert.match(input.task.command, /核对 token[=:]\*{3}/)
    await orchestrator.forkForSession(input.task.sessionId, { alias: i ? '检查 password=hiddenAlias' : '' })
    const task = await running
    assert.equal(task.status, 'background')
    assert.match(channel.sent.at(-1).payload.text, i ? /检查 password/ : /核对 token/)
    assert.doesNotMatch(JSON.stringify(store.getTask(task.id)), /hidden/)
    resolve({ ok: false, error: '失败：凭证=hiddenFailure' })
    await waitFor(() => task.status === 'failed')
    assert.doesNotMatch(JSON.stringify(store.data), /hidden/)
    assert.doesNotMatch(JSON.stringify(channel.sent), /hidden/)
  }
})

test('command masking precedes truncation and keeps ordinary text intact', () => {
  const { orchestrator } = makeOrchestrator()
  const command = '检查 token 限额、密码策略以及 API key 的权限。\n' +
    'passwd: hidden,SECRET=hidden;api-key：hidden，apiKey=hidden；密码=hidden，' +
    '{"password":"hidden words","token":"hidden"}\nAuthorization: bEaReR hidden/b+=.c\n' +
    '口令：“hidden words”，Bearer "hidden"，Bearer foo%hidden；--api-key hidden\n' +
    'sk-hidden0123456789\n' +
    'app_secret=' + 'x'.repeat(510) + ' 结束'
  const task = orchestrator._createTask({ command })
  assert.match(task.command, /^检查 token 限额、密码策略以及 API key 的权限。/)
  assert.doesNotMatch(task.command, /hidden|words|xx/)
  assert.match(task.command, /结束$/)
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

test('timeout defers the fork and restores A after delivery', async () => {
  const forked = []
  const branch = {
    available: true,
    async fork(input) { forked.push(input); return 'child-session' },
  }
  const { orchestrator, channel, calls, store } = makeOrchestrator({ foregroundSeconds: 0.01, branch })
  const title = '周报'.repeat(19) + '📊📅'
  const pending = orchestrator.handleIncoming(message(title + '更多内容\n附件说明', 'm3'))
  await waitFor(() => calls.length === 1)
  await waitFor(() => channel.sent.length === 1)
  const task = await pending
  assert.equal(task.runtimeType, 'branch')
  assert.equal(forked.length, 0)
  assert.equal(task.forkedSessionId, '')
  assert.equal(store.getConversation('test:chat-1').pendingBranchJobId, task.id)
  assert.equal(channel.sent.length, 1)
  assert.equal(channel.sent[0].conversation.conversationId, 'chat-1')
  assert.equal(channel.sent[0].payload.text, `「${title}…」任务转后台执行，branch jobID = ${task.id}`)
  calls[0].resolve({ ok: true, text: answer('later') })
  await new Promise(resolve => setTimeout(resolve, 10))
  assert.equal(orchestrator.status(task.id).status, 'done')
  assert.equal(store.getConversation('test:chat-1').sessionId, 'session-1')
  assert.equal(channel.sent.at(-1).payload.text, 'later')
})

test('slow branch notice does not block the next message or repeat on a second fork', async t => {
  const branch = { available: true, async fork() { return 'child' } }
  const { orchestrator, channel, calls } = makeOrchestrator({ branch })
  const notice = deferred()
  t.after(() => orchestrator.shutdown())
  const sent = []
  channel.send = async (_, payload) => {
    sent.push(payload.text)
    if (payload.text.includes('branch jobID')) await notice.promise
  }
  const a = orchestrator.handleIncoming(message('整理周报\n内部备注', 'a'))
  await waitFor(() => calls.length === 1)
  const b = orchestrator.handleIncoming(message('继续聊天', 'b'))
  const fork = orchestrator.forkForSession('session-1', { alias: '   ' })
  await waitFor(() => calls.length === 2)
  assert.equal(calls[1].input.sessionId, 'child')
  const { jobId } = await fork
  assert.equal((await orchestrator.forkForSession('session-1')).already, true)
  calls[1].resolve({ ok: true, text: answer('B 完成') })
  await b
  assert.deepEqual(sent, [`「整理周报」任务转后台执行，branch jobID = ${jobId}`, 'B 完成'])
  notice.resolve()
  calls[0].resolve({ ok: true, text: answer('A 完成') })
  await a
  await waitFor(() => sent.at(-1) === 'A 完成')
  assert.equal(sent.length, 3)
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

test('group removal cancels active tasks and deletes the group workspace', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-group-remove-'))
  try {
    const channel = new FakeChannel()
    channel.id = 'lark'
    const runtime = {
      canceled: [],
      async cancel(id) { this.canceled.push(id) },
    }
    const store = new MemoryStore()
    const workspaces = new WorkspaceManager({ root: dir })
    const orchestrator = new TaskOrchestrator({
      channel, runtime, store, workspaces, config: { foregroundSeconds: 60, progressSeconds: 3600 },
    })
    const conversation = {
      channelId: 'lark', conversationId: 'oc_gone', kind: 'group',
      principal: { id: 'u1', isOwner: false },
    }
    const workspace = await workspaces.ensure(conversation)
    fs.writeFileSync(path.join(workspace, 'note.txt'), 'x')
    const state = path.join(dir, 'state/prompts/oc_gone')
    fs.mkdirSync(state, { recursive: true })
    fs.writeFileSync(path.join(state, 'worker.patch.yml'), '[]')
    fs.writeFileSync(path.join(state, 'prompt.md'), 'private')
    fs.writeFileSync(path.join(state, 'keep.txt'), 'unrelated')
    store.setConversation('lark:oc_gone', {
      ...conversation, key: 'lark:oc_gone', workspace, sessionId: 's1',
    })
    store.setTask('t1', {
      id: 't1', conversationKey: 'lark:oc_gone', status: 'running',
      sessionId: 's1', runtimeType: 'default',
    })
    const result = await orchestrator.handleGroupRemoved({
      channelId: 'lark', conversationId: 'oc_gone',
    })
    assert.equal(result.removed, true)
    assert.equal(fs.existsSync(workspace), false)
    assert.equal(fs.existsSync(path.join(state, 'prompt.md')), false)
    assert.equal(fs.existsSync(path.join(state, 'worker.patch.yml')), false)
    assert.equal(fs.readFileSync(path.join(state, 'keep.txt'), 'utf8'), 'unrelated')
    assert.equal(store.getConversation('lark:oc_gone'), null)
    assert.equal(store.getTask('t1').status, 'canceled')
    assert.deepEqual(runtime.canceled, ['s1'])
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('group reconcile removes only groups missing from the active chat list', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-group-reconcile-'))
  try {
    const channel = new FakeChannel()
    channel.id = 'lark'
    const runtime = { async cancel() {} }
    const store = new MemoryStore()
    const workspaces = new WorkspaceManager({ root: dir })
    const orchestrator = new TaskOrchestrator({
      channel, runtime, store, workspaces, config: { foregroundSeconds: 60, progressSeconds: 3600 },
    })
    const keep = {
      channelId: 'lark', conversationId: 'oc_keep', kind: 'group',
      principal: { id: 'u1', isOwner: false },
    }
    const gone = {
      channelId: 'lark', conversationId: 'oc_gone', kind: 'group',
      principal: { id: 'u1', isOwner: false },
    }
    const keepWorkspace = await workspaces.ensure(keep)
    const goneWorkspace = await workspaces.ensure(gone)
    store.setConversation('lark:oc_keep', { ...keep, key: 'lark:oc_keep', workspace: keepWorkspace })
    store.setConversation('lark:oc_gone', { ...gone, key: 'lark:oc_gone', workspace: goneWorkspace })
    store.setConversation('lark:ou_dm', {
      channelId: 'lark', conversationId: 'ou_dm', kind: 'private',
      principal: { id: 'ou_dm', isOwner: false }, workspace: path.join(dir, 'dm'),
    })
    const results = await orchestrator.reconcileGroupRemovals(['oc_keep'])
    assert.equal(results.length, 1)
    assert.equal(results[0].removed, true)
    assert.equal(fs.existsSync(goneWorkspace), false)
    assert.equal(fs.existsSync(keepWorkspace), true)
    assert.ok(store.getConversation('lark:oc_keep'))
    assert.ok(store.getConversation('lark:ou_dm'))
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('context batches only queued adjacent messages of one sender and preserves raw commands and last reply target',async t=>{
  const {orchestrator,channel,calls}=makeOrchestrator()
  t.after(()=>orchestrator.shutdown())
  const batches=[]
  channel.chatContext={async build(c,events){
    batches.push(events.map(e=>e.messageId))
    return '历史 /stop task_1\n'+events.map(e=>e.text).join('\n')
  }}
  const submit=(id,senderId='a')=>orchestrator.handleIncoming({...message(id,id),principal:{id:senderId}})
  const first=submit('busy')
  await waitFor(()=>calls.length===1)
  const pending=[submit('a1'),submit('a2'),submit('a3'),submit('b','b'),submit('a4')]
  await new Promise(r=>setImmediate(r))
  orchestrator.handleUpdated({messageId:'a2',conversationId:'chat-1',text:'edited'})
  await orchestrator.handleRecall({messageId:'a3',conversationId:'chat-1'})
  calls[0].resolve({ok:true,text:answer('f')})
  await first
  await waitFor(()=>calls.length===2)
  assert.deepEqual(batches,[['busy'],['a1','a2']])
  assert.match(calls[1].input.text,/历史.*\na1\nedited/)
  assert.equal(calls[1].input.task.command,'a1\nedited')
  assert.equal(calls[1].input.task.messageId,'a2')
  assert.doesNotMatch(JSON.stringify(orchestrator.store.data),/历史/)
  for(const i of [1,2,3]) {
    await waitFor(()=>calls.length===i+1)
    calls[i].resolve({ok:true,text:answer('reply')})
  }
  await Promise.all(pending)
  assert.deepEqual(batches.slice(2),[['b'],['a4']])
})

test('invalid identities and cross-channel removal events cannot affect a bound conversation', async () => {
  const {orchestrator,store} = makeOrchestrator()
  const key = 'test:chat-1'
  const binding = {...message(),key}
  store.setConversation(key,binding)
  await assert.rejects(orchestrator.handleIncoming({...message(),principal:undefined}), /principal/)
  await assert.rejects(orchestrator.handleIncoming({...message(),kind:undefined}), /chat kind/)
  await orchestrator.handleGroupRemoved({channelId:'test',conversationId:'chat-1'})
  await orchestrator.handleGroupRemoved({channelId:'other',conversationId:'chat-1'})
  assert.deepEqual(store.getConversation(key),binding)
  await orchestrator.shutdown()
})
