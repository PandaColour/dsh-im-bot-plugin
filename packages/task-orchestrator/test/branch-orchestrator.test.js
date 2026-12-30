import test from 'node:test'
import assert from 'node:assert/strict'
import { TaskOrchestrator } from '../src/orchestrator.js'
import { preparePrompt } from '../src/prompt.js'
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

test('agent handoff restores A on completion without a concurrent chat', async () => {
  const channel = { id: 'test', sent: [], async send(_c, payload) { this.sent.push(payload) } }
  const calls = []
  const runtime = {
    start(input) {
      const d = deferred()
      calls.push({ input, ...d })
      return Promise.resolve({ sessionId: input.sessionId || 'session-A', result: d.promise, cancel() {} })
    },
    async cancel() {},
  }
  const branch = { available: true, async fork() { return 'session-B' } }
  const store = new MemoryStore()
  const orchestrator = new TaskOrchestrator({
    channel, runtime, store, branch,
    workspaces: new WorkspaceManager({ root: '/tmp/dsh-branch-test' }),
    config: { foregroundSeconds: 60, progressSeconds: 3600 },
  })
  const pending = orchestrator.handleIncoming({
    channelId: 'test', conversationId: 'chat', kind:'private', messageId: 'm1', text: 'slow',
    principal: { id: 'u', isOwner: false },
  })
  await waitFor(() => calls.length === 1)
  const result = await orchestrator.forkForSession('session-A', { alias: 'long', trigger: 'agent' })
  assert.equal(result.activated, true)
  assert.equal(result.forkedSessionId, '')
  assert.equal(store.getConversation('test:chat').pendingBranchJobId, result.jobId)
  assert.equal(store.listTasks({ conversationKey: 'test:chat' })[0].runtimeType, 'branch')
  assert.deepEqual(channel.sent, [{ replyTo: 'm1', text: `「long」任务转后台执行，branch jobID = ${result.jobId}` }])
  calls[0].resolve({ ok: true, text: JSON.stringify({ action: true, reply_text: 'done' }) })
  const task = await pending
  await waitFor(() => task.status === 'done')
  assert.equal(task.status, 'done')
  assert.equal(channel.sent.at(-1).text, 'done')
  assert.equal(channel.sent.at(-1).replyTo, 'm1')
  assert.equal(store.getConversation('test:chat').sessionId, 'session-A')
  assert.equal(store.getConversation('test:chat').pendingBranchJobId, undefined)
})

test('branch fork limit returns activated=false without failing A', async () => {
  const channel = { id: 'test', sent: [], async send(_c, payload) { this.sent.push(payload) } }
  const calls = []
  const runtime = {
    start(input) {
      const d = deferred(); calls.push({ input, ...d })
      return Promise.resolve({ sessionId: 'session-A', result: d.promise, cancel() {} })
    },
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
    workspaces: new WorkspaceManager({ root: '/tmp/dsh-branch-limit-test' }),
    config: { foregroundSeconds: 60, progressSeconds: 3600 },
  })
  const pending = orchestrator.handleIncoming({
    channelId: 'test', conversationId: 'chat', kind:'private', messageId: 'm2', text: 'x',
    principal: { id: 'u', isOwner: false },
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

test('concurrent agent fork and timeout handoff just once without copying', async () => {
  const channel = { id: 'test', sent: [], async send(_c, payload) { this.sent.push(payload) } }
  const calls = []
  let forks = 0
  const runtime = {
    start(input) {
      const d = deferred(); calls.push({ input, ...d })
      return Promise.resolve({ sessionId: 'session-A', result: d.promise, cancel() {} })
    },
    async cancel() {},
  }
  const branch = {
    available: true,
    async fork() { forks += 1; await new Promise(r => setTimeout(r, 20)); return 'session-B' },
  }
  const orchestrator = new TaskOrchestrator({
    channel, runtime, store: new MemoryStore(), branch,
    workspaces: new WorkspaceManager({ root: '/tmp/dsh-branch-race-test' }),
    config: { foregroundSeconds: 0.01, progressSeconds: 3600 },
  })
  const pending = orchestrator.handleIncoming({
    channelId: 'test', conversationId: 'chat', kind:'private', messageId: 'm-race', text: 'slow',
    principal: { id: 'u', isOwner: false },
  })
  await waitFor(() => calls.length === 1)
  const results = await Promise.all([
    orchestrator.forkForSession('session-A', { trigger: 'agent' }),
    orchestrator.forkForSession('session-A', { trigger: 'timeout' }),
  ])
  assert.equal(forks, 0)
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
    async cancel() {},
  }
  const branch = { available: true, async fork() { forks += 1; return 'should-not-be-used' } }
  const store = new MemoryStore()
  const orchestrator = new TaskOrchestrator({
    channel, runtime, store, branch,
    workspaces: new WorkspaceManager({ root: '/tmp/dsh-branch-first-turn' }),
    config: { foregroundSeconds: 0.01, progressSeconds: 3600 },
  })
  const pending = orchestrator.handleIncoming({
    channelId: 'test', conversationId: 'chat', kind:'private', messageId: 'm-first', text: 'first long task',
    principal: { id: 'u', isOwner: false },
  })
  await waitFor(() => calls.length === 1)
  await new Promise(resolve => setTimeout(resolve, 30))
  const task = orchestrator.status(store.listTasks({ conversationKey: 'test:chat' })[0].id)
  assert.equal(task.runtimeType, 'branch')
  assert.equal(store.getConversation('test:chat').pendingBranchJobId, task.id)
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
      async cancel(id) { jobs.find(job => job.sessionId === id).resolve({ ok: false, error: 'canceled' }) },
    }
    const bot = new TaskOrchestrator({
      runtime, store, branch: { available: true, fork: async () => first ? '' : 'B' },
      channel: { id: 'test', async send(_, p) { sent.push(p.text) } },
      workspaces: { ensure: async () => '/tmp' },
    })
    t.after(() => bot.shutdown())
    const incoming = { channelId: 'test', conversationId: 'chat', principal: {id:'u'}, kind:'private' }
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
    async cancel() { jobs[0].resolve({ ok: false, error: 'canceled' }) },
  }
  const bot = new TaskOrchestrator({
    runtime, store, branch: { available: true },
    channel: { id: 'test', async send() {} },
    workspaces: { ensure: async () => '/tmp', remove: async () => ({ removed: true }) },
  })
  t.after(() => bot.shutdown())
  const incoming = { channelId: 'test', conversationId: 'team', kind: 'group', principal: {id:'u'}, messageId: 'a', text: 'slow' }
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

function handoffFixture(t, binding = {}) {
  const store = new MemoryStore()
  const key = 'test:chat'
  const conversation = {key,channelId:'test',conversationId:'chat',kind:binding.kind ?? 'private',principal:{id:'u',isOwner:false}}
  const template = preparePrompt({conversation,workspace:'/tmp',channel:{id:'test'}})
  store.setConversation(key, {...conversation,workspace:'/tmp',templateHash:template.hash,...binding})
  const calls = [], sources = []
  let now = 100_000
  const bot = new TaskOrchestrator({
    store, clock: () => now, logger: console,
    channel: {id:'test', async send() {}},
    workspaces: {ensure: async () => '/tmp'},
    runtime: {
      async start({sessionId}) {
        const call = {...deferred(), sessionId: sessionId || 'live-' + calls.length}
        calls.push(call)
        return {sessionId:call.sessionId, result:call.promise}
      },
    },
    branch: {available:true, async fork({sourceSessionId}) { sources.push(sourceSessionId); return 'child' }},
  })
  t.after(()=>bot.shutdown())
  const send = messageId => bot.handleIncoming({...conversation,messageId,text:'task'})
  const done = i => calls[i].resolve({ok:true,text:'{"action":true,"reply_text":"done"}'})
  return {bot, calls, send, sources, done, binding:()=>store.getConversation(key), at:ms=>{now=ms}}
}

test('idle rotation is opt-in, reuses until the exact gap and only releases replaced sessions', async t => {
  const {bot, calls, send, done, binding, at} = handoffFixture(t, {sessionId:'original', lastActiveMs:1})
  const released = []
  bot.runtime.releaseSession = id => released.push(id)
  async function turn(now) {
    at(now)
    const i = calls.length
    const result = send('m' + i)
    await waitFor(() => calls.length > i)
    done(i)
    await result
    assert.equal(binding().lastActiveMs, now)
    return calls[i].sessionId
  }
  const day = 86_400_000
  assert.equal(await turn(day), 'original')
  bot.config.session_gap_hours = 0.1
  assert.equal(await turn(day + 359_999), 'original')
  assert.deepEqual(released, [])
  const next = await turn(day + 719_999)
  assert.notEqual(next, 'original')
  assert.equal(binding().sessionId, next)
  bot.config.session_gap_hours = 0
  assert.equal(await turn(day * 2), next)
  assert.deepEqual(released, ['original'])
})

test('a session interrupted before its first result has no activity time', async t => {
  for (const enabled of [false, true]) {
    const {bot, calls, send, done} = handoffFixture(t, {sessionId:'unfinished'})
    if (enabled) bot.config.session_gap_hours = 3
    const task = send('m')
    await waitFor(() => calls.length === 1)
    done(0)
    await task
    assert.equal(calls[0].sessionId !== 'unfinished', enabled)
  }
})

test('an incomplete binding cannot resume another bot or identity', async t => {
  for (const missing of ['templateHash','workspace','kind','principal','account']) {
    const f = handoffFixture(t, {sessionId:'unverified', [missing]:undefined})
    if (missing === 'account') f.bot.registry = { account:'active', list:()=>[], isOwner:()=>false }
    const task = f.send('first')
    await waitFor(()=>f.calls.length === 1)
    f.done(0)
    await task
    assert.notEqual(f.calls[0].sessionId, 'unverified', missing)
  }
})

test('restoring an unclaimed session measures idle time from background completion', async t => {
  const {bot, calls, send, done, binding, at} = handoffFixture(t)
  bot.config.session_gap_hours = 0.1
  const pending = send('first')
  await waitFor(() => calls.length === 1)
  at(500_000)
  await bot.forkForSession(calls[0].sessionId)
  const old = await pending
  at(850_000)
  done(0)
  await waitFor(() => old.status === 'done')
  assert.equal(binding().sessionId, calls[0].sessionId)
  assert.equal(binding().lastActiveMs, 850_000)
  at(860_000)
  const next = send('next')
  await waitFor(() => calls.length === 2)
  done(1)
  await next
  assert.equal(calls[1].sessionId, calls[0].sessionId)
  assert.equal(binding().forkedFrom, undefined)
})

test('branch handoff replaces stale fork metadata and records activity before releasing the lane', async t=>{
  const {bot, calls, send, sources, done, binding, at}=handoffFixture(t,{
    sessionId:'expired',templateHash:'outdated',lastActiveMs:1,
  })
  const pending=send('first')
  await waitFor(()=>calls.length===1)
  at(400_000)
  const source=calls[0].sessionId
  assert.notEqual(source,'expired')
  await bot.forkForSession(source,{trigger:'timeout'})
  const task=await pending
  const child=binding()
  assert.deepEqual(sources,[])
  assert.equal(child.pendingBranchJobId, task.id)
  assert.equal(child.sessionId,'')
  assert.equal(child.lastActiveMs,400_000)
  assert.equal(child.forkedFrom,undefined)
  assert.notEqual(child.templateHash,'outdated')
  const next=send('next')
  await waitFor(()=>calls.length===2)
  assert.equal(calls[1].sessionId,'child')
  assert.deepEqual(sources,[source])
  assert.equal(binding().forkedFrom,source)
  assert.equal(binding().pendingBranchJobId,undefined)
  at(500_000)
  done(1)
  await next
  const active=binding()
  assert.equal(active.lastActiveMs,500_000)
  at(900_000)
  done(0)
  await waitFor(()=>task.status==='done')
  assert.deepEqual(binding(),active)
})

test('a timeout during session replacement can fork only the new runtime ID', async t=>{
  const {bot, calls, send, sources, done, binding}=handoffFixture(t,{sessionId:'old'})
  const start=bot.runtime.start
  const replacement=deferred()
  bot.runtime.start=async input=>{
    const next=await start(input)
    if (input.fresh) await replacement.promise
    return next
  }
  const pending=send('retry')
  await waitFor(()=>calls.length===1)
  const task=bot.taskForSession('old')
  calls[0].resolve({ok:false,error:'start failed'})
  await waitFor(()=>calls.length===2)
  const timeout=bot._forkTask(task,{trigger:'timeout'})
  await new Promise(r=>setImmediate(r))
  replacement.resolve()
  await timeout
  await pending
  assert.deepEqual(sources,[])
  const next=send('overlap')
  await waitFor(()=>calls.length===3)
  done(1)
  done(2)
  await next
  await waitFor(()=>task.status==='done')
  assert.deepEqual(sources,['live-1'])
  assert.equal(binding().sessionId,'child')
  assert.equal(binding().forkedFrom,'live-1')
})

async function promote(f, index=0) {
  const pending = f.send('long-' + index)
  await waitFor(() => f.calls.length > index)
  const result = await f.bot.forkForSession(f.calls[index].sessionId)
  assert.equal(result.activated, true)
  assert.equal(result.forkedSessionId, '')
  const job = await pending
  assert.equal(f.binding().pendingBranchJobId, job.id)
  return job
}

test('no boundary, rejected copy and source ID reuse all create a new B even for resumed A', async t => {
  for (const why of ['throw','source','empty','unavailable']) {
    const f = handoffFixture(t, {sessionId:'old'})
    if (why === 'unavailable') f.bot.branch.available = false
    let attempts = 0
    f.bot.branch.fork = async () => {
      attempts++
      if (why === 'throw') throw new Error('no persisted boundary')
      return why === 'source' ? 'old' : ''
    }
    const job = await promote(f)
    assert.equal(attempts, 0)
    const next = f.send('next')
    await waitFor(() => f.calls.length === 2)
    assert.equal(f.calls[1].sessionId, 'live-1')
    assert.equal(attempts, why === 'unavailable' ? 0 : 1)
    assert.equal(job.forkMode,'new_session')
    f.done(0)
    f.done(1)
    await next
    assert.equal(f.binding().sessionId,'live-1')
  }
})

test('completion during delayed copy cannot overwrite B or revive a finished A', async t => {
  for (const ok of [true,false]) {
    const f = handoffFixture(t, {sessionId:'A'})
    const copying = deferred()
    f.bot.branch.fork = () => copying.promise
    const job = await promote(f)
    const next = f.send('overlap')
    await waitFor(() => !f.binding().pendingBranchJobId)
    if (ok) f.done(0)
    else f.calls[0].resolve({ok:false, error:'late failure'})
    await waitFor(() => job.status === (ok ? 'done' : 'failed'))
    copying.resolve('B')
    await waitFor(() => f.calls.length === 2)
    f.done(1)
    await next
    assert.equal(f.binding().sessionId,'B')
    assert.equal(f.binding().forkedFrom,'A')
    assert.equal(f.bot.store.getTask(job.id).status,job.status)
    assert.equal(job.forkedSessionId,'B')
  }
})

test('only the most recent pending branch can restore, commands and duplicate messages do not claim it', async t => {
  const f = handoffFixture(t)
  const a = await promote(f)
  await f.send('long-0')
  await f.bot.handleIncoming({channelId:'test',conversationId:'chat',kind:'private',principal:{id:'u'},messageId:'cmd',text:'/status'})
  assert.equal(f.binding().pendingBranchJobId,a.id)
  const b = await promote(f,1)
  f.done(0)
  await waitFor(() => a.status==='done')
  assert.equal(f.binding().pendingBranchJobId,b.id)
  f.done(1)
  await waitFor(() => b.status==='done')
  assert.equal(f.binding().sessionId,'child')
  assert.deepEqual(f.sources,['live-0'])
})

test('expired, changed template or changed identity never copies or resumes the busy source', async t => {
  for (const reason of ['gap','template','owner','workspace']) {
    const f = handoffFixture(t)
    f.bot.config.session_gap_hours = 0.1
    const a = await promote(f)
    if (reason === 'gap') f.at(460_000)
    if (reason === 'template') f.bot.store.setConversation('test:chat',{...f.binding(),templateHash:'outdated'})
    if (reason === 'owner') f.bot.store.setConversation('test:chat',{...f.binding(),principal:{isOwner:true}})
    if (reason === 'workspace') f.bot.workspaces.ensure = async () => '/tmp/another'
    const next = f.send('overlap')
    await waitFor(() => f.calls.length===2)
    f.done(0)
    f.done(1)
    await next
    await waitFor(() => a.status==='done')
    assert.deepEqual(f.sources,[])
    assert.equal(f.binding().sessionId,'live-1')
  }
})

test('restart only restores the matching successful job at its finish time', async t => {
  for (const status of ['done','failed','canceled','background','missing','foreign']) {
    const f = handoffFixture(t)
    const job = await promote(f)
    f.bot.tasks.clear()
    if (status==='missing') delete f.bot.store.data.tasks[job.id]
    else f.bot.store.setTask(job.id,{...job,sessionId:'final',finishedAt:new Date(220_000).toISOString(),
      status:status==='foreign'?'done':status,conversationKey:status==='foreign'?'test:other':'test:chat'})
    await f.bot.recoverBranches()
    assert.equal(f.binding().pendingBranchJobId,undefined)
    assert.equal(f.binding().sessionId,status==='done'?'final':'')
    if (status==='done') assert.equal(f.binding().lastActiveMs,220_000)
    if (status==='background') assert.equal(f.bot.store.getTask(job.id).status,'interrupted')
  }
})

test('cancel and failure clear pending state, a live reconnect keeps it', async t => {
  for (const cancel of [true,false]) {
    const f = handoffFixture(t)
    f.bot.runtime.cancel = async () => {}
    const job = await promote(f)
    await f.bot.recoverBranches()
    assert.equal(f.binding().pendingBranchJobId,job.id)
    if (cancel) await f.bot.cancel(job.id)
    f.calls[0].resolve({ok:false,error:'stopped'})
    await waitFor(() => job.status === (cancel?'canceled':'failed'))
    assert.equal(f.binding().sessionId,'')
    assert.equal(f.binding().pendingBranchJobId,undefined)
  }
})

test('a recall while loading context does not take the claim from the running branch', async t => {
  const f = handoffFixture(t)
  const job = await promote(f)
  const lookup = deferred()
  let loading = false
  f.bot.channel.chatContext = {build:async()=>{loading=true;return lookup.promise}}
  const next = f.send('recall')
  await waitFor(()=>loading)
  await f.bot.handleRecall({messageId:'recall',conversationId:'chat'})
  lookup.resolve('removed')
  await new Promise(resolve=>setImmediate(resolve))
  assert.equal(f.calls.length,1)
  assert.equal(f.binding().pendingBranchJobId,job.id)
  assert.deepEqual(f.sources,[])
  f.done(0)
  await next
  await waitFor(()=>job.status==='done')
  assert.equal(f.binding().sessionId,job.sessionId)
})

test('a background completion during the next context lookup is visible before taking the claim', async t => {
  const f = handoffFixture(t)
  const job = await promote(f)
  const lookup = deferred()
  let loading = false
  f.bot.channel.chatContext = {build:async()=>{loading=true;return lookup.promise}}
  const next = f.send('next')
  await waitFor(()=>loading)
  f.done(0)
  await waitFor(()=>job.status==='done')
  lookup.resolve('next')
  await waitFor(()=>f.calls.length===2)
  assert.equal(f.calls[1].sessionId,job.sessionId)
  assert.deepEqual(f.sources,[])
  f.done(1)
  await next
})

test('group removal while copying releases the unused child without starting or restoring any session', async t => {
  const f = handoffFixture(t, {kind:'group'})
  const copy = deferred()
  const released = []
  f.bot.runtime.releaseSession = id => released.push(id)
  f.bot.runtime.cancel = async () => {}
  f.bot.workspaces.remove = async () => ({removed:true})
  f.bot.branch.fork = () => copy.promise
  await promote(f)
  const next = f.send('overlap')
  await waitFor(()=>!f.binding().pendingBranchJobId)
  const removal = f.bot.handleGroupRemoved({channelId:'test',conversationId:'chat'})
  await new Promise(resolve=>setImmediate(resolve))
  copy.resolve('unused')
  f.done(0)
  await Promise.all([next,removal])
  assert.equal(f.binding(),null)
  assert.equal(f.calls.length,1)
  assert.ok(released.includes('unused'))
})

test('a stuck copy falls back after 60 seconds and a late child is disposed', async t => {
  const f = handoffFixture(t)
  const a = await promote(f)
  t.mock.timers.enable({apis:['setTimeout']})
  const copying = deferred()
  const released = []
  f.bot.runtime.releaseSession = id => released.push(id)
  f.bot.branch.fork = () => copying.promise
  const pending = f.send('overlap')
  await new Promise(resolve=>setImmediate(resolve))
  assert.equal(f.calls.length,1)
  t.mock.timers.tick(60_000)
  await new Promise(resolve=>setImmediate(resolve))
  assert.equal(f.calls.length,2)
  assert.equal(f.calls[1].sessionId,'live-1')
  copying.resolve('late')
  f.done(1)
  await pending
  f.done(0)
  await new Promise(resolve=>setImmediate(resolve))
  assert.equal(a.status,'done')
  assert.equal(f.binding().sessionId,'live-1')
  assert.ok(released.includes('late'))
})

test('a canceled branch cannot be resumed by the next message', async t => {
  const f = handoffFixture(t)
  const a = await promote(f)
  f.bot.runtime.cancel = async () => {}
  await f.bot.cancel(a.id)
  f.done(0)
  const next = f.send('after')
  await waitFor(()=>f.calls.length===2)
  f.done(1)
  await next
  assert.equal(f.binding().sessionId,'live-1')
  assert.deepEqual(f.sources,[])
})
