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
  assert.deepEqual(calls[3], {
    args: ['im', '+messages-send', '--chat-id', 'oc_1', '--as', 'bot', '--msg-type', 'interactive', '--content=-'],
    input: JSON.stringify({ header: {} }),
  })
})

test('large Lark cards use one stdin payload and no inline JSON', async () => {
  const channel = new LarkChannel()
  const card = { elements: [{ tag: 'markdown', content: '明细 📈 "季度" & | <>\n'.repeat(3000) }] }
  const sent = []
  channel._run = async (args, input) => { sent.push({ args, input }) }
  await channel.send({ conversationId: 'oc_team' }, { card })
  assert.equal(sent.length, 1)
  assert.ok(sent[0].args.join(' ').length < 256)
  assert.equal(sent[0].args.at(-1), '--content=-')
  assert.deepEqual(JSON.parse(sent[0].input), card)
})

test('Lark transport reports the child error if it exits before reading a large card', async () => {
  const channel = new LarkChannel({ larkCli: process.execPath })
  await assert.rejects(channel._run(['--invalid-lark-test-option'], 'x'.repeat(2_000_000)), /invalid-lark-test-option/)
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
  assert.deepEqual(events[1], ['added', {channelId:'lark', conversationId:'oc_1'}])
})

test('member events only notify the script, bot removal and disband still trigger group cleanup', async () => {
  const channel = new LarkChannel({ id: 'lark' })
  const events = []
  const removed = []
  channel.on('group_event', event => events.push(event))
  channel.on('group_removed', event => removed.push(event))
  for (const action of ['added', 'deleted']) {
    await channel._dispatch({
      header: { event_id: action, event_type: 'im.chat.member.user.' + action + '_v1', token: 'secret' },
      event: {
        chat_id: 'team', users: [{ user_id: { open_id: 'A' } }, { user_id: { open_id: 'B' } }, {}],
      },
    })
  }
  assert.deepEqual(removed, [])
  assert.deepEqual(events, [
    { type: 'group_join', chatId: 'team', subject: 'member', userIds: ['A', 'B'], eventId: 'added' },
    { type: 'group_leave', chatId: 'team', subject: 'member', userIds: ['A', 'B'], eventId: 'deleted' },
  ])
  for (const key of ['member.bot.added', 'member.bot.deleted', 'disbanded']) {
    await channel._dispatch({ type: 'im.chat.' + key + '_v1', event: { chat_id: 'team' } })
  }
  assert.deepEqual(events.slice(2).map(e => [e.type, e.subject]), [
    ['group_join', 'bot'], ['group_leave', 'bot'], ['group_disband', 'group'],
  ])
  assert.deepEqual(removed, [
    { channelId:'lark', conversationId:'team', type:'im.chat.member.bot.deleted_v1' },
    { channelId:'lark', conversationId:'team', type:'im.chat.disbanded_v1' },
  ])
})

test('branch replies keep the trigger id, Markdown and stdin, falling back once on recall only', async () => {
  const bot = new LarkChannel(), calls = []
  const chat = { conversationId: 'oc_a' }
  const payload = { text: '**完成**', format: 'markdown', replyTo: 'om_old', files: ['file'] }
  bot._run = async (args, input) => {
    calls.push({ args, input })
    if (calls.length === 1) throw new Error('{"code":230011,"msg":"recalled"}')
  }
  await bot.send(chat, payload)
  assert.deepEqual(calls[0].args, ['im','+messages-reply','--message-id','om_old','--as','bot','--msg-type','post','--content=-'])
  assert.equal(calls[1].args[1], '+messages-send')
  assert.equal(calls[0].input, calls[1].input)
  assert.equal(calls[2].args.at(-1), 'file')
  assert.equal(calls.length, 3)
  bot._run = async (args, input) => { calls.push({ args, input }); throw new Error('timeout') }
  await assert.rejects(bot.send(chat, { text: '转后台', replyTo: 'om_a' }), /timeout/)
  assert.equal(calls.length, 4)
  assert.equal(calls[3].args[1], '+messages-reply')
  assert.equal(calls[3].args.at(-1), '--text=-')
})
