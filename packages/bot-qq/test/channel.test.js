import test from 'node:test'
import assert from 'node:assert/strict'
import { QQChannel } from '../src/channel.js'

function channel(extra = {}) {
  return new QQChannel({ appId: 'app', clientSecret: 'secret', owners: ['owner-1'], ...extra })
}

test('QQ c2c event maps to an owner private conversation', () => {
  const qq = channel()
  const messages = []
  qq.on('message', message => messages.push(message))
  qq._dispatch('C2C_MESSAGE_CREATE', {
    id: 'msg-1',
    content: 'hello',
    author: { user_openid: 'owner-1', bot: false },
  }, { id: 'event-1' })
  assert.equal(messages[0].kind, 'private')
  assert.equal(messages[0].conversationId, 'owner-1')
  assert.deepEqual(messages[0].principal, { id: 'owner-1', isOwner: true })
  assert.equal('senderId' in messages[0], false)
  assert.equal(messages[0].metadata.replyTo, 'msg-1')
})

test('QQ group event requires the @ group event', () => {
  const qq = channel()
  const messages = []
  qq.on('message', message => messages.push(message))
  qq._dispatch('GROUP_AT_MESSAGE_CREATE', {
    id: 'msg-2', content: 'group hello', group_openid: 'group-1',
    author: { member_openid: 'member-1', bot: false },
  }, { id: 'event-2' })
  assert.equal(messages[0].kind, 'group')
  assert.equal(messages[0].conversationId, 'group-1')
  assert.deepEqual(messages[0].principal, { id: 'member-1', isOwner: false })
  assert.equal('senderId' in messages[0], false)
})

test('QQ group message without an @ is ignored in mention mode', () => {
  const qq = channel()
  const messages = []
  qq.on('message', message => messages.push(message))
  qq._dispatch('GROUP_MESSAGE_CREATE', {
    id: 'msg-3', content: 'group hello', group_openid: 'group-1',
    author: { member_openid: 'member-1', bot: false },
  }, { id: 'event-3' })
  assert.equal(messages.length, 0)
})

test('QQ group message without an @ is accepted in all mode', () => {
  const qq = channel({ replyOn: 'all' })
  const messages = []
  qq.on('message', message => messages.push(message))
  qq._dispatch('GROUP_MESSAGE_CREATE', {
    id: 'msg-4', content: 'group hello', group_openid: 'group-1',
    author: { member_openid: 'member-1', bot: false },
  }, { id: 'event-4' })
  assert.equal(messages.length, 1)
  assert.equal(messages[0].kind, 'group')
})

test('QQ send uses the passive msg_id endpoint', async () => {
  const qq = channel()
  const calls = []
  qq._api = async (path, options) => { calls.push({ path, options }); return {} }
  await qq.send({
    kind: 'private', conversationId: 'user-1',
    metadata: { replyTo: 'msg-1' },
  }, { text: 'reply' })
  assert.match(calls[0].path, /\/v2\/users\/user-1\/messages/)
  assert.equal(calls[0].options.body.msg_id, 'msg-1')
  assert.equal(calls[0].options.body.content, 'reply')
})

test('QQ transport is inactive until started, including for scheduled work', () => {
  assert.equal(channel().running, false)
})
