import test from 'node:test'
import assert from 'node:assert/strict'
import { registerTaskTools } from '../src/tools.js'

test('registers branch agent tools and forks for the current session', async () => {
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
    branchTasks: () => [],
    forkForSession: async (_id, input) => ({ ok: true, activated: true, jobId: 'task_1', forkedSessionId: 'child', ...input }),
  }
  const dispose = registerTaskTools(ctx, hub)
  assert.deepEqual([...registered.keys()], ['branch_fork', 'branch_status', 'branch_cancel'])
  assert.match(registered.get('branch_fork').description, /automatically notifies.*job ID/i)
  const value = await registered.get('branch_fork').execute(
    { alias: 'a' }, { agent: { id: 'session-1' } },
  )
  assert.equal(value.activated, true)
  assert.equal(value.forkedSessionId, 'child')
  dispose()
})
