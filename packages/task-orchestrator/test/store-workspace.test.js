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

test('workspaces isolate chats', () => {
  const manager = new WorkspaceManager({
    root: '/tmp/ws',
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

test('owner and group directories are both scoped to the configured bot root', () => {
  const manager = new WorkspaceManager({ root: '/tmp/ws' })
  const principal = { id: 'u1', isOwner: true }
  assert.equal(manager.resolve({ channelId: 'lark', conversationId: 'dm', kind: 'private', principal }), '/tmp/ws/lark/dm')
  assert.equal(manager.resolve({ channelId: 'lark', conversationId: 'team', kind: 'group', principal }), '/tmp/ws/lark/team')
  assert.throws(() => manager.resolve({ channelId: 'lark', conversationId: '..' }))
})

test('conversation workspace records its response root marker', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-ws-root-'))
  const manager = new WorkspaceManager({ root: dir })
  const target = await manager.ensure({ channelId: 'lark', conversationId: 'chat', principal: { id: 'u' } })
  assert.equal(fs.readFileSync(path.join(target, '.im-bot-root'), 'utf8'), dir)
})

test('base-env is copied for other/group, not owner', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-base-env-'))
  fs.mkdirSync(path.join(dir, 'base-env', 'nested'), { recursive: true })
  fs.writeFileSync(path.join(dir, 'base-env', 'seed.txt'), 'seed')
  fs.writeFileSync(path.join(dir, 'base-env', 'nested', 'x.txt'), 'x')
  const manager = new WorkspaceManager({ root: dir })
  const other = await manager.ensure({ channelId: 'lark', conversationId: 'ou_user', principal: { id: 'ou_user', isOwner: false } })
  assert.equal(fs.readFileSync(path.join(other, 'seed.txt'), 'utf8'), 'seed')
  assert.equal(fs.readFileSync(path.join(other, 'nested', 'x.txt'), 'utf8'), 'x')
  const owner = await manager.ensure({ channelId: 'lark', conversationId: 'ou_owner', principal: { id: 'ou_owner', isOwner: true } })
  assert.equal(fs.existsSync(path.join(owner, 'seed.txt')), false)
})

test('group workspace removal deletes the conversation directory', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-ws-remove-'))
  try {
    const manager = new WorkspaceManager({ root: dir })
    const conversation = { channelId: 'lark', conversationId: 'oc_gone', kind:'group', principal: { id: 'u1', isOwner: false } }
    const target = await manager.ensure(conversation)
    fs.writeFileSync(path.join(target, 'note.txt'), 'x')
    const result = await manager.remove(conversation)
    assert.equal(result.removed, true)
    assert.equal(fs.existsSync(target), false)
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('group workspace removal refuses owner paths and unmarked directories', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-ws-safe-'))
  try {
    const manager = new WorkspaceManager({root: dir})
    const dm = {channelId:'lark',conversationId:'dm',kind:'private',principal:{id:'u1',isOwner:true}}
    const owner = await manager.ensure(dm)
    assert.equal((await manager.remove(dm)).removed, false)
    assert.equal(fs.existsSync(owner), true)
    const rogue = path.join(dir, 'lark', 'oc_rogue')
    fs.mkdirSync(rogue, { recursive: true })
    const rogueResult = await manager.remove({ channelId: 'lark', conversationId: 'oc_rogue', kind:'group' })
    assert.equal(rogueResult.removed, false)
    assert.equal(rogueResult.reason, 'no_marker')
    assert.equal(fs.existsSync(rogue), true)
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})
