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
  for (const listener of ctx.listeners) {
    listener.fn({ id: started.sessionId }, {
      type: 'assistant/message',
      data: { message: { content: [{ type: 'text', text: 'answer' }] } },
    })
    listener.fn({ id: started.sessionId }, { type: 'turn/end', data: { turn: 1 } })
  }
  assert.deepEqual(await started.result, { ok: true, text: 'answer' })
})

test('fresh task always creates a new session', async () => {
  const ctx = fakeCtx()
  const runtime = new DshAgentRuntime(ctx)
  const started = await runtime.start({
    workspace: '/tmp/workspace', text: 'hello', fresh: true, sessionId: 'existing',
  })
  assert.notEqual(started.sessionId, 'existing')
})

test('new and resumed agents inherit the profile default model selection', async () => {
  const ctx = fakeCtx()
  ctx.get = name => name === 'agentDefaultModel'
    ? { currentSelection: () => ({ provider: 'deepseek', model: 'deepseek-chat', reasoningEffort: 'high' }) }
    : undefined
  const runtime = new DshAgentRuntime(ctx)
  await runtime.start({ workspace: '/tmp/workspace', text: 'hello', fresh: false })
  assert.deepEqual(ctx.agents.created.agentOptions, {
    provider: 'deepseek', model: 'deepseek-chat', reasoningEffort: 'high',
  })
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
