import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { TaskHub } from '../src/hub.js'
import { MemoryStore } from '../src/store.js'
import { WorkspaceManager } from '../src/workspace.js'
import { DirectManager } from '../src/direct.js'

test('direct manager launches an independent runner and delivers its result', async () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-direct-home-'))
  const workspace = path.join(home, 'workspace')
  fs.mkdirSync(workspace, { recursive: true })
  const runner = path.join(home, 'fake-runner.js')
  fs.writeFileSync(runner, `
import fs from 'node:fs'
import path from 'node:path'
const home = process.env.DSH_HOME
const id = process.argv[process.argv.indexOf('--id') + 1]
const file = path.join(home, 'im-bot', 'direct', id + '.json')
const task = JSON.parse(fs.readFileSync(file, 'utf8'))
task.status = 'done'
task.result = JSON.stringify({ action: true, reply_text: 'direct done' })
task.finishedAt = new Date().toISOString()
fs.writeFileSync(file, JSON.stringify(task))
`)
  const channel = { id: 'test', sent: [], async send(_c, payload) { this.sent.push(payload) } }
  const hub = new TaskHub({
    runtime: {}, store: new MemoryStore(),
    workspaces: new WorkspaceManager({ root: home }),
    config: {},
  })
  hub.forChannel(channel)
  const oldHome = process.env.DSH_HOME
  process.env.DSH_HOME = home
  try {
    const manager = new DirectManager(hub, { runnerPath: runner })
    const task = manager.submit({
      conversation: {
        key: 'test:chat', workspace, channelId: 'test', conversationId: 'chat',
        principal: { id: 'u', isOwner: false }, kind: 'private',
      },
      text: 'do work', alias: 'work',
    })
    assert.equal(task.runtimeType, undefined)
    assert.equal(task.status, 'running')
    await new Promise(resolve => setTimeout(resolve, 150))
    await manager.tick()
    assert.ok(channel.sent.some(item => item.text === 'direct done'))
    assert.equal(manager.get(task.id).status, 'done')
  } finally {
    if (oldHome == null) delete process.env.DSH_HOME
    else process.env.DSH_HOME = oldHome
  }
})
