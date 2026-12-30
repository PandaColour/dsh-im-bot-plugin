import test from 'node:test'
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { LarkChannel } from '../src/channel.js'

test('parses a private text event', () => {
  const channel = new LarkChannel({ id: 'lark', owners: ['u1'] })
  const seen = []
  channel.on('message', message => seen.push(message))
  channel._dispatch({
    type: 'im.message.receive_v1',
    event: {
      sender: { sender_type: 'user', sender_id: { open_id: 'u1' } },
      message: {
        chat_id: 'oc_1', chat_type: 'p2p', message_id: 'om_1',
        message_type: 'text', content: JSON.stringify({ text: 'hi' }),
      },
    },
  })
  assert.equal(seen.length, 1)
  assert.equal(seen[0].text, 'hi')
  assert.deepEqual(seen[0].principal, { id: 'u1', isOwner: true })
  assert.equal('senderId' in seen[0], false)
  assert.equal(seen[0].kind, 'private')
})

test('ignores group messages without mention', () => {
  const channel = new LarkChannel({ id: 'lark', owners: [] })
  channel.botOpenId = 'bot_1'
  const seen = []
  channel.on('message', message => seen.push(message))
  channel._dispatch({
    type: 'im.message.receive_v1',
    event: {
      sender: { sender_type: 'user', sender_id: { open_id: 'u1' } },
      message: {
        chat_id: 'oc_g', chat_type: 'group', message_id: 'om_2',
        message_type: 'text', content: JSON.stringify({ text: 'hi' }), mentions: [],
      },
    },
  })
  assert.equal(seen.length, 0)
})

test('private-style group responds without mention', () => {
  const channel = new LarkChannel({ id: 'lark', privateGroups: ['oc_private'] })
  channel.botOpenId = 'bot_1'
  const seen = []
  channel.on('message', message => seen.push(message))
  channel._dispatch({
    type: 'im.message.receive_v1',
    event: {
      sender: { sender_type: 'user', sender_id: { open_id: 'u1' } },
      message: {
        chat_id: 'oc_private', chat_type: 'group', message_id: 'om_3',
        message_type: 'text', content: JSON.stringify({ text: 'hi' }), mentions: [],
      },
    },
  })
  assert.equal(seen.length, 1)
  assert.equal(seen[0].kind, 'group')
})

test('event consumers keep their stdin pipe open so they stay listening', { skip: process.platform === 'win32' }, async () => {
  const { mkdtempSync, writeFileSync, chmodSync, rmSync } = await import('node:fs')
  const { tmpdir } = await import('node:os')
  const { join } = await import('node:path')
  const dir = mkdtempSync(join(tmpdir(), 'fake-lark-cli-'))
  const script = join(dir, 'lark-cli')
  // A consumer that behaves like `lark-cli event consume`: it exits on stdin EOF.
  writeFileSync(script, '#!/bin/sh\necho \'{"type":"ping"}\'\ncat >/dev/null\n')
  chmodSync(script, 0o755)
  try {
    const channel = new LarkChannel({ id: 'lark', larkCli: script })
    channel.on('error', () => {})
    channel.stopped = false
    channel._consume('im.message.receive_v1')
    await new Promise(resolve => setTimeout(resolve, 400))
    assert.equal(channel.proc.size, 1, 'consumer must still be running')
    await channel.stop()
    assert.equal(channel.proc.size, 0)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('group mentions resolve the bot identity lazily after a failed startup lookup', async () => {
  const channel = new LarkChannel({ id: 'lark', owners: [] })
  channel._botIdentity = async () => ({ openId: 'bot_9', name: '开发机器人' })
  const seen = []
  channel.on('message', message => seen.push(message))
  await channel._dispatch({
    type: 'im.message.receive_v1',
    event: {
      sender: { sender_type: 'user', sender_id: { open_id: 'u1' } },
      message: {
        chat_id: 'oc_g', chat_type: 'group', message_id: 'om_9', message_type: 'text',
        content: JSON.stringify({ text: '@_user_1 hi' }),
        mentions: [{ key: '@_user_1', id: { open_id: 'bot_9' } }],
      },
    },
  })
  assert.equal(seen.length, 1)
  assert.equal(channel.botOpenId, 'bot_9')
})

test('react adds the Get emoji to the triggering message', async () => {
  const channel = new LarkChannel({ id: 'lark' })
  const calls = []
  channel._run = async args => { calls.push(args); return JSON.stringify({ ok: true }) }
  assert.equal(await channel.react('om_1'), true)
  assert.deepEqual(calls[0], [
    'im', 'reactions', 'create', '--message-id', 'om_1',
    '--data', JSON.stringify({ reaction_type: { emoji_type: 'Get' } }), '--as', 'bot',
  ])
  channel._run = async () => JSON.stringify({ ok: false, error: { message: 'no permission' } })
  await assert.rejects(channel.react('om_1'), /no permission/)
})

test('reads identity from the lark-cli api response envelope', async () => {
  const channel = new LarkChannel({ id: 'lark' })
  channel._run = async () => JSON.stringify({
    ok: true, identity: 'bot',
    data: { open_id: 'ou_bot_1', app_name: '开发机器人' },
  })
  assert.deepEqual(await channel._botIdentity(), { openId: 'ou_bot_1', name: '开发机器人' })
  channel._run = async () => JSON.stringify({ ok: false, error: { message: 'token limited' } })
  await assert.rejects(channel._botIdentity(), /token limited/)
})

test('group replies fall back to the bot name and to @name in the text', async () => {
  const mentionByName = async (mentions, content) => {
    const channel = new LarkChannel({ id: 'lark' })
    channel.botName = '开发机器人'
    const seen = []
    channel.on('message', message => seen.push(message))
    await channel._dispatch({
      type: 'im.message.receive_v1',
      event: {
        sender: { sender_type: 'user', sender_id: { open_id: 'u1' } },
        message: {
          chat_id: 'oc_g', chat_type: 'group', message_id: 'om_x', message_type: 'text',
          content: JSON.stringify({ text: content }), mentions,
        },
      },
    })
    return seen.length
  }
  assert.equal(await mentionByName([{ id: 'someone-else', name: '开发机器人' }], '@开发机器人 hi'), 1)
  assert.equal(await mentionByName([], '@开发机器人 hi'), 1)
  assert.equal(await mentionByName([{ id: 'someone-else', name: 'other' }], 'hi'), 0)
})

test('replyOn all accepts group messages without a mention', async () => {
  const channel = new LarkChannel({ id: 'lark', replyOn: 'all' })
  const seen = []
  channel.on('message', message => seen.push(message))
  await channel._dispatch({
    type: 'im.message.receive_v1',
    event: {
      sender: { sender_type: 'user', sender_id: { open_id: 'u1' } },
      message: {
        chat_id: 'oc_g', chat_type: 'group', message_id: 'om_all', message_type: 'text',
        content: JSON.stringify({ text: 'no mention here' }), mentions: [],
      },
    },
  })
  assert.equal(seen.length, 1)
})

test('chat list ids are read from the api envelope', async () => {
  const channel = new LarkChannel({ id: 'lark' })
  const calls = []
  channel._run = async args => {
    calls.push(args)
    return JSON.stringify({ ok: true, data: { items: [{ chat_id: 'oc_1' }, { chat_id: 'oc_2' }] } })
  }
  assert.deepEqual(await channel.listChatIds(), ['oc_1', 'oc_2'])
  assert.ok(calls[0].includes('/open-apis/im/v1/chats'))
})

test('consumer stderr is persisted beside the log file', { skip: process.platform === 'win32' }, async () => {
  const { mkdtempSync, writeFileSync, chmodSync, readFileSync, rmSync } = await import('node:fs')
  const { tmpdir } = await import('node:os')
  const { join } = await import('node:path')
  const dir = mkdtempSync(join(tmpdir(), 'lark-consumer-log-'))
  const script = join(dir, 'lark-cli')
  writeFileSync(script, '#!/bin/sh\necho boom >&2\necho \'{"type":"ping"}\'\ncat >/dev/null\n')
  chmodSync(script, 0o755)
  const channel = new LarkChannel({ id: 'lark', larkCli: script, logFile: join(dir, 'consumer.log') })
  try {
    channel.stopped = false
    const logged = once(channel, 'log', { signal: AbortSignal.timeout(5000) })
    channel._consume('im.message.receive_v1')
    await logged
    const text = readFileSync(join(dir, 'consumer.log'), 'utf8')
    assert.match(text, /\[im\.message\.receive_v1\] boom/)
  } finally {
    await channel.stop()
    rmSync(dir, { recursive: true, force: true })
  }
})
