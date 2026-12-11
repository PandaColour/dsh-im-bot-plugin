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
