import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { judgeTool } from '../src/guard.js'

function fixture(isOwner = false) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-guard-root-'))
  const cwd = path.join(root, 'lark', 'chat-a')
  const other = path.join(root, 'lark', 'chat-b')
  fs.mkdirSync(cwd, { recursive: true })
  fs.mkdirSync(other, { recursive: true })
  fs.writeFileSync(path.join(cwd, '.im-bot-root'), root)
  return {
    root, cwd, other,
    hub: {
      conversationForSession: () => ({
        key: 'lark:chat-a', workspace: cwd,
        conversationId: 'chat-a', principal: { isOwner },
      }),
    },
  }
}

const exec = (cwd, name, args) => ({
  name, arguments: args, agent: { id: 'session-a', session: { meta: { cwd } } },
})

test('other can read own workspace but not sibling conversation', () => {
  const f = fixture(false)
  assert.equal(judgeTool(exec(f.cwd, 'read', { file_path: path.join(f.cwd, 'x') }), f.hub), null)
  const denied = judgeTool(exec(f.cwd, 'read', { file_path: path.join(f.other, 'x') }), f.hub)
  assert.equal(denied.kind, 'deny')
})

test('owner bypasses the read guard', () => {
  const f = fixture(true)
  assert.equal(judgeTool(exec(f.cwd, 'read', { file_path: path.join(f.other, 'x') }), f.hub), null)
})

test('bash path scan denies sibling conversation', () => {
  const f = fixture(false)
  const denied = judgeTool(exec(f.cwd, 'bash', { command: `cat ${f.other}/state.json` }), f.hub)
  assert.equal(denied.kind, 'deny')
})

test('web agents without IM marker are not guarded', () => {
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-guard-web-'))
  const hub = { conversationForSession: () => null }
  assert.equal(judgeTool(exec(cwd, 'read', { file_path: '/etc/hosts' }), hub), null)
})

test('DSH 0.3 session header cwd requires a binding, and groups never inherit owner bypass', () => {
  const f = fixture(true)
  const request = { agent:{id:'a', session:{header:{cwd:f.cwd}}},name:'read',arguments:{path:f.other} }
  assert.equal(judgeTool(request, {conversationForSession:()=>null}),null)
  const group = {...f.hub.conversationForSession(),kind:'group'}
  assert.equal(judgeTool(request, {conversationForSession:()=>group}).kind,'deny')
})
