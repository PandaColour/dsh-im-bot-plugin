import test from 'node:test'
import assert from 'node:assert/strict'
import { LarkChannel } from '../src/channel.js'

test('sends text, files, images and cards through lark-cli', async () => {
  const channel = new LarkChannel({ id: 'lark' })
  const calls = []
  channel._run = async (args, input) => { calls.push({ args, input }); return 'ok' }
  await channel.send({ conversationId: 'oc_1' }, {
    text: 'hello',
    files: ['report.pdf'],
    images: ['chart.png'],
    card: { header: {} },
  })
  assert.deepEqual(calls[0], {
    args: ['im', '+messages-send', '--chat-id', 'oc_1', '--as', 'bot', '--text=-'],
    input: 'hello',
  })
  assert.equal(calls[1].args.at(-1), 'report.pdf')
  assert.equal(calls[2].args.at(-1), 'chart.png')
  assert.equal(calls[3].args.at(-3), 'interactive')
})

test('emits recalled and group events', () => {
  const channel = new LarkChannel({ id: 'lark' })
  const events = []
  channel.on('recalled', event => events.push(['recalled', event]))
  channel.on('group_added', event => events.push(['added', event]))
  channel._dispatch({
    type: 'im.message.recalled_v1',
    event: { message: { message_id: 'om_1', chat_id: 'oc_1' } },
  })
  channel._dispatch({
    type: 'im.chat.member.bot.added_v1',
    event: { chat_id: 'oc_1' },
  })
  assert.equal(events[0][0], 'recalled')
  assert.equal(events[0][1].messageId, 'om_1')
  assert.equal(events[1][0], 'added')
})
