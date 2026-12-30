import test from 'node:test'
import assert from 'node:assert/strict'
import { DshAgentRuntime } from '../src/dsh-runtime.js'

function fakeCtx() {
  const listeners = []
  const handle = {
    agent: {
      followup(message) { this.last = message },
      cancel(cause) { this.canceled = cause },
    },
    async dispose() {},
  }
  return {
    listeners,
    agents: {
      async create(options) { this.created = options; return handle },
      async resume(options) { this.resumed = options; return handle },
    },
    on(event, fn) { listeners.push({ event, fn }); return () => {} },
    handle,
  }
}

test('creates a session with workspace cwd and resolves on turn end', async () => {
  const ctx = fakeCtx()
  const runtime = new DshAgentRuntime(ctx)
  const started = await runtime.start({
    workspace: '/tmp/workspace', text: 'hello', fresh: false,
  })
  assert.equal(ctx.agents.created.meta.cwd, '/tmp/workspace')
  assert.equal(ctx.handle.agent.last.role, 'user')
  for (const listener of ctx.listeners.filter(row => row.event === 'session/event')) {
    listener.fn({ id: started.sessionId }, {
      type: 'assistant/message',
      data: { message: { content: [{ type: 'text', text: 'answer' }] } },
    })
    listener.fn({ id: started.sessionId }, { type: 'turn/end', data: { turn: 1 } })
  }
  assert.deepEqual(await started.result, { ok: true, text: 'answer' })
})

test('required expert receipts replace a premature answer in the same DSH turn', async () => {
  const ctx = fakeCtx()
  const runtime = new DshAgentRuntime(ctx)
  const started = await runtime.start({workspace:'/tmp/workspace', text:'月报'})
  const agent = ctx.handle.agent
  agent.id = started.sessionId
  const notes = []
  agent.inject = message => notes.push(message.content[0].text)
  const emit = ctx.listeners.find(row => row.event === 'session/event').fn
  const stop = ctx.listeners.find(row => row.event === 'agent/turn-stopping').fn
  const answer = text => emit(agent,{type:'assistant/message',data:{message:{content:[{type:'text',text}]}}})
  runtime.experts = {finishRequests: async () => notes.length ? undefined : '审查回执'}
  const signal = new AbortController().signal
  await stop({agent:{id:'web'}, signal})
  answer('提前作答')
  await stop({agent, signal})
  answer('核实后的答复')
  await stop({agent, signal})
  emit(agent,{type:'turn/end',data:{turn:1}})
  assert.deepEqual(notes, ['审查回执'])
  assert.deepEqual(await started.result, {ok:true,text:'核实后的答复'})
})

test('fresh task always creates a new session', async () => {
  const ctx = fakeCtx()
  const runtime = new DshAgentRuntime(ctx)
  const started = await runtime.start({
    workspace: '/tmp/workspace', text: 'hello', fresh: true, sessionId: 'existing',
  })
  assert.notEqual(started.sessionId, 'existing')
})

test('unconfigured agents leave route choice to DSH without re-reading the profile', async () => {
  const ctx = fakeCtx()
  const lookups = []
  ctx.get = name => { lookups.push(name) }
  const runtime = new DshAgentRuntime(ctx)
  await runtime.start({ workspace: '/tmp/workspace', text: 'hello', fresh: false })
  await runtime.start({ workspace: '/tmp/workspace', text: 'resume', sessionId: 'prior' })
  assert.equal(ctx.agents.created.agentOptions, undefined)
  assert.equal(ctx.agents.resumed.agentOptions, undefined)
  assert.ok(!lookups.includes('agentDefaultModel'))
})

test('new IM agents mount the profile default preset', async () => {
  const ctx = fakeCtx()
  const mounted = []
  ctx.get = name => name === 'agentPresets'
    ? {
        async resolve(id) { return { id: id ?? 'standard' } },
        async mount(agentCtx, id) { mounted.push(id) },
        presetForSession() { return null },
      }
    : undefined
  const runtime = new DshAgentRuntime(ctx)
  await runtime.start({ workspace: '/tmp/workspace', text: 'hello', fresh: true })
  assert.equal(ctx.agents.created.meta.agentPreset, 'standard')
  await ctx.agents.created.setup({}, { session: { id: 'session-x' } })
  assert.deepEqual(mounted, ['standard'])
})

test('silent followup waits until the previous driver retires and respects cancellation while waiting', async () => {
  const ctx = fakeCtx()
  const runtime = new DshAgentRuntime(ctx)
  const first = await runtime.start({ workspace: '/tmp/turn', text: 'initial' })
  const id = first.sessionId
  const end = () => ctx.listeners[0].fn({ id }, { type: 'turn/end', data: {} })
  end()
  const idle = Promise.withResolvers()
  ctx.handle.agent.whenIdle = () => idle.promise
  const pending = first.followup('silent')
  await Promise.resolve()
  assert.equal(ctx.handle.agent.last.content[0].text, 'initial')
  idle.resolve()
  const second = await pending
  assert.equal(ctx.handle.agent.last.content[0].text, 'silent')
  end()
  const waiting = Promise.withResolvers()
  ctx.handle.agent.whenIdle = () => waiting.promise
  const canceled = second.followup('never')
  await runtime.cancel(id)
  waiting.resolve()
  assert.equal((await (await canceled).result).error, 'canceled')
  assert.equal(ctx.handle.agent.last.content[0].text, 'silent')
})

function forkFixture({ cursor = 5, persistedEventCount, events } = {}) {
  const ctx = fakeCtx()
  const history = events ?? [
    { seq: 0, type: 'session/create' },
    { seq: 1, type: 'turn/start' },
    { seq: 2, type: 'assistant/message' },
    { seq: 3, type: 'turn/end' },
    { seq: 4, type: 'turn/start' },
    { seq: 5, type: 'assistant/message' },
    { seq: 6, type: 'turn/end' },
  ]
  const calls = { observed: [], ranges: [], forks: [], creates: [], released: 0, closed: 0 }
  const childData = { async close() { calls.closed++ } }
  const observation = {
    header: { cwd: '/source' }, cursor, persistedEventCount,
    data: {
      async readEvents(from, to) { calls.ranges.push([from, to]); return history.slice(from, to) },
      async fork(id, options) { calls.forks.push({ id, options }); return childData },
    },
    [Symbol.dispose]() { calls.released++ },
  }
  const query = {
    async observeSession(id, options) { calls.observed.push({ id, options }); return observation },
  }
  ctx.get = name => name === 'sessionQuery' ? query : undefined
  Object.defineProperty(ctx, 'sessionQuery', {
    get() { throw new Error('cannot get property "sessionQuery" without inject') },
  })
  ctx.agents.createFromData = async (data, options) => {
    calls.creates.push({ data, options })
    assert.deepEqual(Object.keys(options).sort(), ['agentOptions','setup'])
    await options.setup({})
    return ctx.handle
  }
  const runtime = new DshAgentRuntime(ctx)
  runtime.handles.set('source', {
    agent: {
      session: { header: observation.header },
    },
  })
  return { ctx, runtime, calls, observation, childData }
}

test('fork copies the observed complete turn while the source keeps appending', async () => {
  const { ctx, runtime, calls, childData } = forkFixture()
  const mounted = []
  const lookup = ctx.get
  ctx.get = name => name === 'agentPresets'
    ? {
        presetForSession() { return 'source-preset' },
        async resolve(id) { return { id } },
        async mount(agentCtx, id) { mounted.push(id) },
      }
    : lookup(name)
  const id = await runtime.forkSession({ sourceSessionId: 'source', workspace: '/child' })
  assert.deepEqual(calls.observed, [{ id: 'source', options: { projectionMode: 'none' } }])
  assert.deepEqual(calls.ranges, [[0, 6]])
  assert.deepEqual(calls.forks, [{ id, options: { at: 3, meta: { cwd: '/child', agentPreset: 'source-preset' } } }])
  assert.equal(calls.creates[0].data, childData)
  assert.equal(runtime.handles.get(id), ctx.handle)
  assert.deepEqual(mounted, ['source-preset'])
  assert.equal(calls.released, 1)
  assert.equal(calls.closed, 0)
  assert.equal(ctx.agents.created, undefined)
})

test('fork excludes a cold observation recovery closer beyond the persisted prefix', async () => {
  const { runtime, calls } = forkFixture({ cursor: 6, persistedEventCount: 6 })
  await runtime.forkSession({ sourceSessionId: 'source' })
  assert.deepEqual(calls.ranges, [[0, 6]])
  assert.equal(calls.forks[0].options.at, 3)
  assert.equal(calls.forks[0].options.meta.cwd, '/source')
  assert.equal(calls.released, 1)
})

test('a source without a persisted complete turn returns no copy and releases its observation', async () => {
  const { runtime, calls } = forkFixture({ cursor: 3, persistedEventCount: 3 })
  assert.equal(await runtime.forkSession({ sourceSessionId: 'source' }), '')
  assert.deepEqual(calls.ranges, [[0, 3]])
  assert.equal(calls.forks.length, 0)
  assert.equal(calls.creates.length, 0)
  assert.equal(calls.released, 1)
  assert.deepEqual([...runtime.handles.keys()], ['source'])
})

for (const identity of ['owner', 'other', 'group']) {
  test(`fork retains ${identity} identity with its child's workspace and scoped template`, async () => {
    const { runtime, calls } = forkFixture()
    const conversation = {
      kind: identity === 'group' ? 'group' : 'private',
      principal: { id: 'sender', isOwner: identity !== 'other' },
      channelId: 'channel', conversationId: 'conversation', workspace: '/source',
    }
    runtime.bindings.set('source', conversation)
    runtime.templates.set('source', { template: { render: id => `template:${id}` }, text: 'source-template' })
    const selection = { provider: 'test', model: 'test-model' }
    runtime.models = { current: channel => channel === 'channel' ? selection : undefined }
    const configured = []
    runtime.setupIm = (agentCtx, id) => configured.push({ binding: runtime.bindings.get(id), text: runtime.templates.get(id).text })
    const id = await runtime.forkSession({ sourceSessionId: 'source', workspace: '/child' })
    assert.deepEqual(configured, [{ binding: { ...conversation, workspace: '/child' }, text: `template:${id}` }])
    assert.equal(runtime.bindings.get('source'), conversation)
    assert.equal(runtime.templates.get('source').text, 'source-template')
    assert.equal(calls.creates[0].options.agentOptions, selection)
    await runtime.releaseSession(id)
    assert.equal(runtime.bindings.has(id), false)
    assert.equal(runtime.templates.has(id), false)
  })
}

test('failed fork storage releases the observation and removes child identity and template', async () => {
  const { runtime, calls, observation } = forkFixture()
  runtime.bindings.set('source', { identity: 'other', workspace: '/source' })
  runtime.templates.set('source', { template: { render: () => 'child-template' } })
  const error = new Error('storage unavailable')
  observation.data.fork = async () => { throw error }
  await assert.rejects(runtime.forkSession({ sourceSessionId: 'source' }), failure => failure === error)
  assert.equal(calls.released, 1)
  assert.equal(calls.creates.length, 0)
  assert.deepEqual([...runtime.bindings.keys()], ['source'])
  assert.deepEqual([...runtime.templates.keys()], ['source'])
  assert.deepEqual([...runtime.handles.keys()], ['source'])
})

test('failed Agent setup leaves data cleanup to its new owner and does not retry', async () => {
  const { ctx, runtime, calls } = forkFixture()
  runtime.bindings.set('source', { identity: 'group', workspace: '/source' })
  runtime.templates.set('source', { template: { render: () => 'child-template' } })
  const error = new Error('preset mount failed')
  runtime.setupIm = () => { throw error }
  ctx.agents.createFromData = async (data, options) => {
    calls.creates.push({ data, options })
    try { await options.setup({}) } finally { await data.close() }
  }
  await assert.rejects(runtime.forkSession({ sourceSessionId: 'source' }), failure => failure === error)
  assert.equal(calls.creates.length, 1)
  assert.equal(calls.closed, 1)
  assert.equal(calls.released, 1)
  assert.equal(ctx.agents.created, undefined)
  assert.deepEqual([...runtime.bindings.keys()], ['source'])
  assert.deepEqual([...runtime.templates.keys()], ['source'])
  assert.deepEqual([...runtime.handles.keys()], ['source'])
})

test('failed event read releases its observation before creating child data', async () => {
  const { runtime, calls, observation } = forkFixture()
  const error = new Error('read failed')
  observation.data.readEvents = async () => { throw error }
  await assert.rejects(runtime.forkSession({ sourceSessionId: 'source' }), failure => failure === error)
  assert.equal(calls.released, 1)
  assert.equal(calls.forks.length, 0)
})

test('fork transfers child data to the captured registry when its context dependency unloads', async () => {
  const { ctx, runtime, calls, observation, childData } = forkFixture()
  const error = new Error('Agent factory was unloaded')
  ctx.agents.createFromData = async data => {
    calls.creates.push(data)
    await data.close()
    throw error
  }
  observation.data.fork = async () => {
    Object.defineProperty(ctx, 'agents', { get() { throw new Error('agents dependency is no longer available') } })
    return childData
  }
  await assert.rejects(runtime.forkSession({ sourceSessionId: 'source' }), failure => failure === error)
  assert.deepEqual(calls.creates, [childData])
  assert.equal(calls.closed, 1)
  assert.equal(calls.released, 1)
  assert.deepEqual([...runtime.handles.keys()], ['source'])
})
