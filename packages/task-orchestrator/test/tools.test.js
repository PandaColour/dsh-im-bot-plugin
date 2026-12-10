import test from 'node:test'
import assert from 'node:assert/strict'
import { registerTaskTools } from '../src/tools.js'

test('registers direct agent tools and submits for the current session', async () => {
  const registered = new Map()
  const ctx = {
    get(name) {
      if (name === 'tools') return { register(def) { registered.set(def.name, def); return () => {} } }
      return null
    },
  }
  const hub = {
    conversationForSession: () => ({ channelId: 'lark', key: 'lark:1' }),
    channels: new Map(),
    submitDirectForSession: async (_id, input) => ({ id: 'task_1', status: 'running', runtimeType: 'direct', ...input }),
  }
  const dispose = registerTaskTools(ctx, hub)
  assert.deepEqual([...registered.keys()], ['direct_submit', 'direct_status', 'direct_cancel'])
  const value = await registered.get('direct_submit').execute(
    { text: 'work', alias: 'a' }, { agent: { id: 'session-1' } },
  )
  assert.equal(value.id, 'task_1')
  dispose()
})
