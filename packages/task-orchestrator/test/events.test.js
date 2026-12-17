import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { BotEvents } from '../src/events.js'
import { DshAgentRuntime } from '../src/dsh-runtime.js'
import { TaskHub } from '../src/hub.js'
import { MemoryStore } from '../src/store.js'
import { WorkspaceManager } from '../src/workspace.js'

function temp(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'im-events-'))
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }))
  return dir
}

const recorder = String.raw`
  import fs from 'node:fs'
  export default async event => {
    if (event.workspace) fs.writeFileSync(event.workspace + '/marker', event.role)
    fs.appendFileSync(event.stateDir + '/events', JSON.stringify(event) + '\n')
  }
`

test('first normal chat runs before the Agent, once per binding even after reload', async t => {
  const dir = temp(t)
  const store = new MemoryStore()
  const seen = []
  const runtime = {
    async start({ workspace }) {
      seen.push(fs.readFileSync(path.join(workspace, 'marker'), 'utf8'))
      return { sessionId: workspace, result: Promise.resolve({ ok: true, text: '{"action":false,"reply_text":""}' }) }
    },
  }
  const create = () => {
    const hub = new TaskHub({
      runtime, store, eventsRoot: path.join(dir, 'extensions'),
      workspaces: new WorkspaceManager({ root: path.join(dir, 'spaces') }),
    })
    t.after(() => hub.shutdown())
    return hub.forChannel({ id: 'lark', owners: new Set(['admin']), async send() {} })
  }
  const bot = create()
  assert.match(fs.readFileSync(bot.events.file, 'utf8'), /group_disband/)
  fs.writeFileSync(bot.events.file, recorder)
  const incoming = {
    channelId: 'lark', conversationId: 'dm', kind: 'private', principal: { id: 'admin', isOwner: true },
    text: 'sensitive message', raw: { token: 'secret' },
  }
  await bot.handleIncoming({ ...incoming, messageId: 'first' })
  await bot.handleIncoming({ ...incoming, messageId: 'second' })
  const next = create()
  await next.handleIncoming({ ...incoming, messageId: 'third' })
  await next.handleIncoming({ ...incoming, messageId: 'fourth', kind: 'group', conversationId: 'team' })
  await next.handleIncoming({ ...incoming, messageId: 'fifth', conversationId: 'dm2', principal: { id: 'user' } })
  assert.deepEqual(seen, ['owner', 'owner', 'owner', 'group', 'other'])
  const raw = fs.readFileSync(path.join(bot.events.stateDir, 'events'), 'utf8')
  assert.doesNotMatch(raw, /sensitive message|secret/)
  const rows = raw.trim().split('\n').map(s => JSON.parse(s))
  assert.deepEqual(rows.map(e => e.eventId), ['first', 'fourth', 'fifth'])
  assert.ok(rows.every(e => e.type === 'first_chat' && e.channelId === 'lark'))
})

test('event script reloads after a failed invocation and cannot write to unrelated paths', async t => {
  const dir = temp(t)
  const events = new BotEvents(dir, 'lark')
  assert.throws(() => new BotEvents(dir, '..'))
  const warnings = t.mock.method(console, 'warn', () => {})
  fs.writeFileSync(events.file, "import fs from 'node:fs'; export default () => fs.writeFileSync('../outside','x')")
  await events.dispatch({ type: 'group_join' })
  assert.equal(warnings.mock.callCount(), 1)
  assert.equal(fs.existsSync(path.join(dir, 'outside')), false)
  fs.writeFileSync(events.file, recorder)
  await Promise.all(['group_leave', 'group_disband'].map(type => events.dispatch({ type })))
  const data = fs.readFileSync(path.join(events.stateDir, 'events'), 'utf8')
  assert.deepEqual(data.trim().split('\n').map(row => JSON.parse(row).type), ['group_leave', 'group_disband'])
})

test('only the configured owner in a private IM Agent receives the script path', t => {
  const runtime = new DshAgentRuntime({ agents: {}, on() {} })
  runtime.hub = new TaskHub({ runtime, store: new MemoryStore(), workspaces: {}, eventsRoot: temp(t) })
  const owners = new Set(['admin'])
  const bot = runtime.hub.forChannel({ id: 'lark', owners })
  const sections = []
  const owner = { channelId: 'lark', kind: 'private', principal: { id: 'admin', isOwner: true } }
  runtime.bindings.set('id', owner)
  runtime.setupIm({ systemPrompt: { section: section => sections.push(section) }, effect() {} }, 'id')
  const guide = sections.find(s => s.name === 'im-bot:owner-events').text
  assert.ok(guide().includes(bot.events.file))
  runtime.bindings.set('id', { ...owner, kind: 'group' })
  assert.equal(guide(), '')
  runtime.bindings.set('id', { ...owner, principal: { id: 'other', isOwner: false } })
  assert.equal(guide(), '')
  runtime.bindings.set('id', owner)
  owners.clear()
  assert.equal(guide(), '')
  runtime.bindings.delete('id')
  assert.equal(guide(), '')
})
