import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { TaskHub } from '../src/hub.js'
import { MemoryStore } from '../src/store.js'
import { WorkspaceManager } from '../src/workspace.js'
import { ScheduleManager } from '../src/scheduler.js'

test('schedule writes a workspace scheduled.json task', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-schedule-'))
  const added = []
  const scheduler = { add(input) { added.push(input); return { id: 'st_1', ...input } } }
  const channel = { id: 'test', async send() {} }
  const hub = new TaskHub({
    runtime: {}, store: new MemoryStore(),
    workspaces: new WorkspaceManager({ root, mode: 'per_conversation' }),
    config: {}, scheduler,
  })
  const orchestrator = hub.forChannel(channel)
  const conversation = {
    channelId: 'test', conversationId: 'chat',
    principal: { id: 'u', isOwner: false }, kind: 'private',
  }
  const task = await orchestrator.schedule({
    conversation, title: 'daily', text: 'check',
    timing: { kind: 'every', every_seconds: 300 },
  })
  assert.equal(task.id, 'st_1')
  assert.equal(added[0].text, 'check')
  assert.match(added[0].conversation.workspace, /dsh-schedule-/)
})

test('scheduler ticks counter, runs headless dsh and sends final answer', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-schedule-run-'))
  const store = new MemoryStore()
  const channel = { id: 'test', sent: [], async send(_c, payload) { this.sent.push(payload) } }
  const hub = new TaskHub({
    runtime: {}, store,
    workspaces: new WorkspaceManager({ root, mode: 'per_conversation' }),
    config: {},
  })
  hub.forChannel(channel)
  const workspace = path.join(root, 'test', 'chat')
  fs.mkdirSync(workspace, { recursive: true })
  fs.writeFileSync(path.join(workspace, '.im-bot-root'), root)
  store.setConversation('test:chat', {
    workspace, key: 'test:chat', channelId: 'test', conversationId: 'chat',
    principal: { id: 'u', isOwner: false }, kind: 'private',
  })
  fs.writeFileSync(path.join(workspace, 'scheduled.json'), JSON.stringify({
    version: 1,
    tasks: [{
      id: 'st_1', type: 'once', hit_count: 1, interval: 1,
      intervals: [], interval_index: 0, command: 'check', tool: '', enabled: true,
    }],
  }))
  const runs = []
  const manager = new ScheduleManager(hub, {
    run: async input => { runs.push(input); return { ok: true, text: JSON.stringify({ action: true, reply_text: 'scheduled result' }) } },
  })
  await manager.tick()
  await new Promise(resolve => setTimeout(resolve, 20))
  assert.equal(runs[0].cwd, workspace)
  assert.match(runs[0].prompt, /check/)
  assert.match(runs[0].prompt, /lark_schedule_cli/)
  assert.equal(channel.sent.at(-1).text, 'scheduled result')
  const left = JSON.parse(fs.readFileSync(path.join(workspace, 'scheduled.json'), 'utf8'))
  assert.equal(left.tasks.length, 0)
})
