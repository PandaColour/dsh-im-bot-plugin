import test from 'node:test'
import assert from 'node:assert/strict'
import { createCipheriv } from 'node:crypto'
import { WecomChannel } from '../src/channel.js'

function encrypt(plain, keyBase64) {
  const key = Buffer.from(`${keyBase64}=`, 'base64')
  const body = Buffer.from(plain)
  const length = Buffer.alloc(4)
  length.writeUInt32BE(body.length)
  let raw = Buffer.concat([Buffer.alloc(16, 3), length, body, Buffer.from('corp')])
  const pad = 32 - (raw.length % 32)
  raw = Buffer.concat([raw, Buffer.alloc(pad, pad)])
  const cipher = createCipheriv('aes-256-cbc', key, key.subarray(0, 16))
  cipher.setAutoPadding(false)
  return Buffer.concat([cipher.update(raw), cipher.final()]).toString('base64')
}

import { sha1Signature } from '../src/channel.js'

test('WeCom callback verifies and decrypts echostr', async () => {
  const key = 'abcdefghijklmnopqrstuvwxyz0123456789ABCDEFG'
  const channel = new WecomChannel({
    corpId: 'corp', corpSecret: 'secret', agentId: '1',
    token: 'token', encodingAESKey: key, host: '127.0.0.1', port: 0,
  })
  await channel.start()
  const { port } = channel.server.address()
  const echostr = encrypt('12345', key)
  const timestamp = '1'
  const nonce = 'n'
  const signature = sha1Signature('token', timestamp, nonce, echostr)
  const url = `http://127.0.0.1:${port}/wecom?msg_signature=${signature}&timestamp=${timestamp}&nonce=${nonce}&echostr=${encodeURIComponent(echostr)}`
  const response = await fetch(url)
  assert.equal(response.status, 200)
  assert.equal(await response.text(), '12345')
  await channel.stop()
})
