import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { Readable } from 'node:stream'
import { LarkChannel } from '../../bot-lark/src/channel.js'
import { ChatHistory } from '../src/history.js'
import { TaskHub } from '../src/hub.js'
import { MemoryStore } from '../src/store.js'

function setup(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'im-quotes-'))
  const history = new ChatHistory(root)
  const runs = [], calls = []
  const hub = new TaskHub({
    history, store: new MemoryStore(),
    workspaces: { ensure: async () => root, remove: async () => ({ removed: true }) },
    runtime: { start(input) {
      runs.push(input)
      const text = JSON.stringify({ action: true, reply_text: '**已完成**' })
      return { sessionId: 's', result: Promise.resolve({ ok: true, text }) }
    } },
  })
  const channel = new LarkChannel({ id: 'lark', profile: 'cli_first' })
  channel.botOpenId = 'ou_bot'
  channel.react = async () => {}
  channel._run = async (args, input) => calls.push({ args, input })
  const bot = hub.forChannel(channel)
  const routes = new Map()
  history.register({ register(route) { routes.set(route.path, route); return () => {} } }, hub)
  t.after(() => { history.close(); fs.rmSync(root, { recursive: true, force: true }) })
  let n = 0
  const chat = { channelId: 'lark', conversationId: 'oc_a', kind: 'group', principal: { id: 'ou_alice' } }
  const send = (text, extra = {}) => bot.handleIncoming({ ...chat, messageId: 'om_' + ++n, text, ...extra })
  const save = async body => {
    const route = routes.get('/api/im-bot/lark/quote-replies')
    assert.equal(route.auth, 'required')
    const req = Readable.from([Buffer.from(JSON.stringify(body))])
    req.headers = { 'content-type': 'application/json' }
    req.method = 'POST'
    let data
    await route.handler(req, { setHeader() {}, end(value) { data = JSON.parse(value) } })
    return data
  }
  return { bot, chat, channel, runs, calls, history, send, save }
}

test('Lark uses the current request ID by default for group, private and owner Markdown', async t => {
  const { send, calls } = setup(t)
  await send('群')
  await send('私聊', { kind: 'private', conversationId: 'oc_b' })
  await send('管理', { kind: 'private', conversationId: 'oc_c', principal: { id: 'a', isOwner: true } })
  assert.deepEqual(calls.map(c => c.args.slice(1,4)), [1,2,3].map(n => ['+messages-reply','--message-id','om_'+n]))
  assert.ok(calls.every(c => c.args.includes('post') && c.input.includes('**已完成**')))
})

test('quote commands bypass the model and persist only for this Lark bot and chat, including during branch work', async t => {
  const { bot, chat, channel, history, runs, calls, send } = setup(t)
  await send('/quote off')
  await send('/quote')
  assert.equal(runs.length, 0)
  assert.match(calls.at(-1).input, /关闭/)
  history.close()
  await send('关闭后', { principal: { id: 'ou_bob' } })
  assert.equal(calls.at(-1).args[1], '+messages-send')
  assert.ok(calls.at(-1).args.includes('post'))
  await send('其他聊天', { conversationId: 'oc_b' })
  assert.equal(calls.at(-1).args[1], '+messages-reply')
  channel.profile = 'cli_second'
  await send('同名聊天')
  assert.equal(calls.at(-1).args[1], '+messages-reply')
  channel.profile = 'cli_first'
  const branch = { runtimeType: 'branch', conversation: chat, messageId: 'om_original' }
  await bot._sendTask(branch, { text: '进度' })
  assert.equal(calls.at(-1).args[1], '+messages-send')
  await send('/quote on')
  await bot._sendTask(branch, { text: '任务完成' })
  assert.equal(calls.at(-1).args[3], 'om_original')
  await send('/quote off oc_b')
  assert.equal(runs.length, 3)
  assert.match(calls.at(-1).input, /用法/)
})

test('mention-required groups accept a quote command addressed to the bot', async t => {
  const { channel, bot, runs, calls } = setup(t)
  let pending
  channel.on('message', message => { pending = bot.handleIncoming(message) })
  await channel._dispatch({ type: 'im.message.receive_v1', event: {
    sender: { sender_id: { open_id: 'ou_alice' } },
    message: { chat_id: 'oc_a', chat_type: 'group', message_id: 'om_mention',
      mentions: [{ key: '@_user_1', id: { open_id: 'ou_bot' } }],
      content: JSON.stringify({ text: '@_user_1 /quote off' }) },
  } })
  await pending
  assert.equal(runs.length, 0)
  assert.match(calls[0].input, /关闭/)
})

test('authenticated Web switch resolves a current Lark thread, shares settings and rejects stale or foreign IDs', async t => {
  const { send, bot, channel, history, save, calls, chat } = setup(t)
  await send('hello')
  const { thread } = history.read(channel, {}).threads[0]
  const enabled = () => history.read(channel, { thread }).quoteReplies
  assert.equal(enabled(), true)
  assert.equal((await save({ thread, enabled: 'false' })).ok, false)
  assert.equal((await save({ thread: 'oc_a', enabled: false })).ok, false)
  channel.profile = 'other'
  assert.equal((await save({ thread, enabled: false })).ok, false)
  channel.profile = 'cli_first'
  assert.equal(enabled(), true)
  assert.equal((await save({ thread, enabled: false })).ok, true)
  assert.equal(enabled(), false)
  await send('new')
  assert.equal(calls.at(-1).args[1], '+messages-send')
  await send('/quote on')
  assert.equal(enabled(), true)
  await send('/quote off')
  await bot.handleGroupRemoved(chat)
  assert.equal((await save({ thread, enabled: false })).ok, false)
  await send('重进群')
  assert.equal(enabled(), true)
})

test('a preference lookup failure still sends the answer once without a quote', async t => {
  const { history, bot, calls, send } = setup(t)
  bot.log = () => {}
  history.quoteReplies = () => { throw new Error('storage unavailable') }
  await send('检查')
  assert.equal(calls.length, 1)
  assert.equal(calls[0].args[1], '+messages-send')
})
