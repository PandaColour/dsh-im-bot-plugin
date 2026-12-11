import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { FileStore } from '../src/store.js'
import { WorkspaceManager } from '../src/workspace.js'

test('file store persists task state', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-im-store-'))
  const file = path.join(dir, 'state.json')
  const store = new FileStore(file)
  store.setTask('t1', { id: 't1', status: 'running' })
  const loaded = new FileStore(file)
  assert.equal(loaded.getTask('t1').status, 'running')
})

test('workspace mode per_conversation isolates chats', () => {
  const manager = new WorkspaceManager({
    root: '/tmp/ws',
    mode: 'per_conversation',
  })
  assert.equal(
    manager.resolve({ channelId: 'lark', conversationId: 'oc_1', principal: { id: 'u1' } }),
    '/tmp/ws/lark/oc_1',
  )
  assert.notEqual(
    manager.resolve({ channelId: 'lark', conversationId: 'oc_2', principal: { id: 'u1' } }),
    '/tmp/ws/lark/oc_1',
  )
})

test('owner path override wins', () => {
  const manager = new WorkspaceManager({
    root: '/tmp/ws',
    mode: 'per_conversation',
    ownerPaths: { u1: '/srv/project' },
  })
  assert.equal(
    manager.resolve({ channelId: 'lark', conversationId: 'dm', principal: { id: 'u1', isOwner: true } }),
    '/srv/project',
  )
})

test('conversation workspace records its response root marker', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-ws-root-'))
  const manager = new WorkspaceManager({ root: dir, mode: 'per_conversation' })
  const target = await manager.ensure({ channelId: 'lark', conversationId: 'chat', principal: { id: 'u' } })
  assert.equal(fs.readFileSync(path.join(target, '.im-bot-root'), 'utf8'), dir)
})
