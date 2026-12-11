import test from 'node:test'
import assert from 'node:assert/strict'
import { TaskHub } from '../src/hub.js'
import { MemoryStore } from '../src/store.js'
import { WorkspaceManager } from '../src/workspace.js'

test('schedule creates a DSH schedule and watches its session', async () => {
  const created = []
  const watchers = []
  const channel = { id: 'test', sent: [], async send(conversation, payload) { this.sent.push(payload) } }
  const runtime = {
    async ensureSession() { return 'session-s' },
    watchSession(id, fn) { watchers.push({ id, fn }); return () => {} },
    async cancel() {},
  }
  const store = new MemoryStore()
  const hub = new TaskHub({
    runtime,
    store,
    workspaces: new WorkspaceManager({ root: '/tmp/dsh-schedule', mode: 'per_conversation' }),
    config: {},
    schedule: {
      async create(input) { created.push(input); return { id: 'sched-1' } },
      async edit() {},
    },
  })
  const orchestrator = hub.forChannel(channel)
  const conversation = {
    channelId: 'test', conversationId: 'chat', key: 'test:chat',
    principal: { id: 'u', isOwner: false }, kind: 'private',
  }
  const task = await orchestrator.schedule({
    conversation,
    title: 'daily',
    text: 'check',
    timing: { kind: 'every', every_seconds: 60 },
  })
  assert.equal(task.scheduleId, 'sched-1')
  assert.equal(created[0].target.sessionId, 'session-s')
  assert.equal(watchers[0].id, 'session-s')
  watchers[0].fn({ ok: true, text: JSON.stringify({ action: true, reply_text: 'scheduled result' }) })
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(channel.sent.at(-1).text, 'scheduled result')
})
