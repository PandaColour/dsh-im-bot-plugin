import test from 'node:test'
import assert from 'node:assert/strict'
import { DingTalkChannel } from '../src/channel.js'

function channel(extra = {}) {
  return new DingTalkChannel({ clientId: 'key', clientSecret: 'secret', robotCode: 'robot', owners: ['staff-1'], ...extra })
}

test('DingTalk C2C message maps to a private owner conversation', () => {
  const qq = channel()
  const message = qq._normalize({
    msgId: 'msg-1', conversationType: 1, conversationId: 'cid-1', senderStaffId: 'staff-1',
    text: { content: 'hello' }, sessionWebhook: 'https://example.test/webhook', robotCode: 'robot',
  })
  assert.equal(message.kind, 'private')
  assert.deepEqual(message.principal, { id: 'staff-1', isOwner: true })
  assert.equal('senderId' in message, false)
  assert.equal(message.messageId, 'msg-1')
})

test('DingTalk group message maps to a group conversation', () => {
  const qq = channel()
  const message = qq._normalize({
    msgId: 'msg-2', conversationType: 2, conversationId: 'cid-group', senderStaffId: 'staff-2',
    text: { content: 'group hello' }, isInAtList: true, sessionWebhook: 'https://example.test/webhook',
  })
  assert.equal(message.kind, 'group')
  assert.deepEqual(message.principal, { id: 'staff-2', isOwner: false })
  assert.equal(message.conversationId, 'cid-group')
})

test('DingTalk group reply mode mention ignores messages without an @', () => {
  const qq = channel()
  const message = qq._normalize({
    msgId: 'msg-3', conversationType: 2, conversationId: 'cid-group', senderStaffId: 'staff-2',
    text: { content: 'no mention' }, isInAtList: false,
  })
  assert.equal(message, null)
})

test('DingTalk group reply mode all accepts messages without an @', () => {
  const qq = channel({ replyOn: 'all' })
  const message = qq._normalize({
    msgId: 'msg-4', conversationType: 2, conversationId: 'cid-group', senderStaffId: 'staff-2',
    text: { content: 'no mention' }, isInAtList: false,
  })
  assert.equal(message.kind, 'group')
})

test('DingTalk private-style group accepts messages without an @', () => {
  const qq = channel({ privateGroups: ['cid-group'] })
  const message = qq._normalize({
    msgId: 'msg-5', conversationType: 2, conversationId: 'cid-group', senderStaffId: 'staff-2',
    text: { content: 'no mention' }, isInAtList: false,
  })
  assert.equal(message.kind, 'group')
})

test('DingTalk send uses the inbound sessionWebhook', async () => {
  const qq = channel()
  qq._token = async () => 'token'
  const requests = []
  const oldFetch = globalThis.fetch
  globalThis.fetch = async (url, options) => {
    requests.push({ url, options })
    return new Response('{}', { status: 200 })
  }
  try {
    await qq.send({
      kind: 'private', conversationId: 'cid-1',
      principal: { id: 'staff-1' }, metadata: { sessionWebhook: 'https://example.test/webhook' },
    }, { text: 'reply' })
    assert.equal(requests[0].url, 'https://example.test/webhook')
    assert.equal(JSON.parse(requests[0].options.body).text.content, 'reply')
  } finally {
    globalThis.fetch = oldFetch
  }
})
