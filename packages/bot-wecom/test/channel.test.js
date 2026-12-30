import test from 'node:test'
import assert from 'node:assert/strict'
import { createCipheriv } from 'node:crypto'
import { WecomChannel, decryptWecom, sha1Signature } from '../src/channel.js'

function encrypt(plain, keyBase64, receiveId = 'corp') {
  const key = Buffer.from(`${keyBase64}=`, 'base64')
  const random = Buffer.alloc(16, 7)
  const body = Buffer.from(plain)
  const receive = Buffer.from(receiveId)
  const length = Buffer.alloc(4)
  length.writeUInt32BE(body.length)
  let raw = Buffer.concat([random, length, body, receive])
  const pad = 32 - (raw.length % 32)
  raw = Buffer.concat([raw, Buffer.alloc(pad, pad)])
  const cipher = createCipheriv('aes-256-cbc', key, key.subarray(0, 16))
  cipher.setAutoPadding(false)
  return Buffer.concat([cipher.update(raw), cipher.final()]).toString('base64')
}

test('WeCom AES payload round trips', () => {
  const key = 'abcdefghijklmnopqrstuvwxyz0123456789ABCDEFG'
  const encrypted = encrypt('<xml>hello</xml>', key)
  assert.equal(decryptWecom(encrypted, key), '<xml>hello</xml>')
})

test('signature sorts token timestamp nonce payload', () => {
  const a = sha1Signature('token', '1', 'n', 'payload')
  const b = sha1Signature('payload', 'n', 'token', '1')
  assert.equal(a, b)
})

function channel(extra = {}) {
  return new WecomChannel({
    corpId: 'corp', corpSecret: 'secret', agentId: '1', token: 'token',
    encodingAESKey: 'abcdefghijklmnopqrstuvwxyz0123456789ABCDEFG', ...extra,
  })
}

test('WeCom group callback emits messages in both reply modes', () => {
  const xml = '<xml>'
    + '<MsgType><![CDATA[text]]></MsgType>'
    + '<FromUserName><![CDATA[user-1]]></FromUserName>'
    + '<ChatId><![CDATA[chat-1]]></ChatId>'
    + '<MsgId><![CDATA[msg-1]]></MsgId>'
    + '<Content><![CDATA[hello]]></Content>'
    + '</xml>'
  const wecom = channel({ replyOn: 'all' })
  const messages = []
  wecom.on('message', message => messages.push(message))
  wecom._dispatch(xml)
  wecom.applySettings({ replyOn: 'mention' })
  wecom._dispatch(xml)
  assert.equal(messages.length, 2)
  assert.equal(messages[0].kind, 'group')
  assert.equal(messages[0].conversationId, 'chat-1')
  assert.deepEqual(messages[0].principal, {id:'user-1', isOwner:false})
  assert.equal('senderId' in messages[0], false)
  assert.equal(wecom.replyOn, 'mention')
})
