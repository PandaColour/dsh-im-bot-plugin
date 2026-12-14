import test from 'node:test'
import assert from 'node:assert/strict'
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
  assert.equal(seen[0].principal.isOwner, true)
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
  const channel = new LarkChannel({ id: 'lark', group: { privateGroups: ['oc_private'] } })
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
  channel._botOpenId = async () => 'bot_9'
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

test('reads the bot open_id from the lark-cli api response envelope', async () => {
  const channel = new LarkChannel({ id: 'lark' })
  channel._run = async () => JSON.stringify({
    ok: true, identity: 'bot',
    data: { open_id: 'ou_bot_1', app_name: '开发机器人' },
  })
  assert.equal(await channel._botOpenId(), 'ou_bot_1')
  channel._run = async () => JSON.stringify({ ok: false, error: { message: 'token limited' } })
  await assert.rejects(channel._botOpenId(), /token limited/)
})
