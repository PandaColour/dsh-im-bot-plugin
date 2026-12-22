import { EventEmitter } from 'node:events'
import { createHash, createDecipheriv } from 'node:crypto'
import http from 'node:http'
import fs from 'node:fs/promises'
import path from 'node:path'

function sha1Signature(...parts) {
  return createHash('sha1').update(parts.map(String).sort().join('')).digest('hex')
}

function pkcs7Unpad(buffer) {
  const pad = buffer[buffer.length - 1]
  if (!pad || pad > 32) return buffer
  return buffer.subarray(0, buffer.length - pad)
}

function decodeAesKey(encodingAESKey) {
  return Buffer.from(`${encodingAESKey}=`, 'base64')
}

function decryptWecom(encrypted, encodingAESKey) {
  const key = decodeAesKey(encodingAESKey)
  if (key.length !== 32) throw new Error('encodingAESKey must decode to 32 bytes')
  const decipher = createDecipheriv('aes-256-cbc', key, key.subarray(0, 16))
  decipher.setAutoPadding(false)
  let plain = Buffer.concat([decipher.update(Buffer.from(encrypted, 'base64')), decipher.final()])
  plain = pkcs7Unpad(plain)
  const length = plain.readUInt32BE(16)
  return plain.subarray(20, 20 + length).toString('utf8')
}

function xmlValue(xml, tag) {
  const match = xml.match(new RegExp(`<${tag}><!\\[CDATA\\[([\\s\\S]*?)\\]\\]></${tag}>|<${tag}>([\\s\\S]*?)</${tag}>`))
  return match ? (match[1] ?? match[2] ?? '') : ''
}

function escapeXml(value) {
  return String(value).replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;')
}

export class WecomChannel extends EventEmitter {
  constructor({
    id = 'wecom',
    corpId,
    corpSecret,
    agentId,
    token,
    encodingAESKey,
    owners = [],
    replyOn = 'mention',
    host = '0.0.0.0',
    port = 3001,
    path = '/wecom',
    apiBase = 'https://qyapi.weixin.qq.com',
  } = {}) {
    super()
    if (!corpId || !corpSecret || !agentId || !token || !encodingAESKey) {
      throw new Error('WecomChannel requires corpId, corpSecret, agentId, token and encodingAESKey')
    }
    this.id = id
    this.corpId = String(corpId)
    this.corpSecret = String(corpSecret)
    this.agentId = String(agentId)
    this.token = String(token)
    this.encodingAESKey = String(encodingAESKey)
    this.owners = new Set(owners)
    this.replyOn = replyOn === 'all' ? 'all' : 'mention'
    this.host = host
    this.port = Number(port)
    this.path = path
    this.apiBase = apiBase.replace(/\/$/, '')
    this.server = null
    this.accessToken = ''
    this.tokenExpiresAt = 0
  }

  applySettings({ corpId = this.corpId, corpSecret = this.corpSecret, agentId = this.agentId, token = this.token, encodingAESKey = this.encodingAESKey, owners = [], replyOn = this.replyOn, host = this.host, port = this.port, path = this.path, apiBase = this.apiBase } = {}) {
    this.corpId = String(corpId)
    this.corpSecret = String(corpSecret)
    this.agentId = String(agentId)
    this.token = String(token)
    this.encodingAESKey = String(encodingAESKey)
    this.owners = new Set(owners)
    this.replyOn = replyOn === 'all' ? 'all' : 'mention'
    this.host = host
    this.port = Number(port)
    this.path = path
    this.apiBase = String(apiBase).replace(/\/$/, '')
    this.accessToken = ''
    this.tokenExpiresAt = 0
  }

  async restart() {
    await this.stop()
    await this.start()
  }

  /** Whether the callback server is listening. */
  get running() { return Boolean(this.server) }

  async start() {
    if (this.server) return
    this.server = http.createServer((req, res) => {
      this._handle(req, res).catch(error => {
        this.emit('error', error)
        if (!res.headersSent) res.writeHead(500)
        res.end('error')
      })
    })
    await new Promise((resolve, reject) => {
      this.server.once('error', reject)
      this.server.listen(this.port, this.host, resolve)
    })
  }

  async stop() {
    if (!this.server) return
    await new Promise(resolve => this.server.close(resolve))
    this.server = null
  }

  async send(conversation, payload = {}) {
    const text = String(payload.text || '').trim()
    const token = await this._token()
    if (text) {
      const msgtype = payload.format === 'markdown' && Buffer.byteLength(text) <= 2048 ? 'markdown' : 'text'
      await this._sendBody(conversation, token, { msgtype, [msgtype]: { content: text } })
    }
    for (const file of payload.files || []) {
      const mediaId = await this._upload(file, 'file', token)
      await this._sendBody(conversation, token, { msgtype: 'file', file: { media_id: mediaId } })
    }
    for (const image of payload.images || []) {
      const mediaId = await this._upload(image, 'image', token)
      await this._sendBody(conversation, token, { msgtype: 'image', image: { media_id: mediaId } })
    }
    if (payload.card) this.emit('log', 'WeCom card delivery is not supported; use text or image')
  }

  async _sendBody(conversation, token, content) {
    const isGroup = conversation.kind === 'group'
    const url = isGroup
      ? `${this.apiBase}/cgi-bin/appchat/send?access_token=${encodeURIComponent(token)}`
      : `${this.apiBase}/cgi-bin/message/send?access_token=${encodeURIComponent(token)}`
    const body = isGroup
      ? { chatid: conversation.conversationId, ...content, safe: 0 }
      : { touser: conversation.conversationId, agentid: Number(this.agentId), ...content, safe: 0 }
    const response = await fetch(url, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    })
    const data = await response.json()
    if (content.msgtype === 'markdown' && [40008, 45002].includes(Number(data.errcode))) {
      // The application rejected the message type or its size.
      return this._sendBody(conversation, token, { msgtype: 'text', text: content.markdown })
    }
    if (data.errcode) throw new Error(`WeCom send failed: ${data.errcode} ${data.errmsg || ''}`)
    return data
  }

  async _upload(file, type, token) {
    const absolute = path.resolve(String(file))
    const data = await fs.readFile(absolute)
    const form = new FormData()
    form.append('media', new Blob([data]), path.basename(absolute))
    const url = `${this.apiBase}/cgi-bin/media/upload?access_token=${encodeURIComponent(token)}&type=${encodeURIComponent(type)}`
    const response = await fetch(url, { method: 'POST', body: form })
    const result = await response.json()
    if (result.errcode || !result.media_id) throw new Error(`WeCom upload failed: ${result.errcode} ${result.errmsg || ''}`)
    return result.media_id
  }

  async _handle(req, res) {
    const url = new URL(req.url || '/', `http://${req.headers.host || 'localhost'}`)
    if (url.pathname !== this.path) {
      res.writeHead(404)
      res.end('not found')
      return
    }
    if (req.method === 'GET') {
      const signature = url.searchParams.get('msg_signature') || ''
      const timestamp = url.searchParams.get('timestamp') || ''
      const nonce = url.searchParams.get('nonce') || ''
      const echostr = url.searchParams.get('echostr') || ''
      if (sha1Signature(this.token, timestamp, nonce, echostr) !== signature) {
        res.writeHead(403)
        res.end('invalid signature')
        return
      }
      res.end(decryptWecom(echostr, this.encodingAESKey))
      return
    }
    if (req.method !== 'POST') {
      res.writeHead(405)
      res.end('method not allowed')
      return
    }
    const chunks = []
    for await (const chunk of req) chunks.push(chunk)
    const xml = Buffer.concat(chunks).toString('utf8')
    const encrypt = xmlValue(xml, 'Encrypt')
    const signature = url.searchParams.get('msg_signature') || ''
    const timestamp = url.searchParams.get('timestamp') || ''
    const nonce = url.searchParams.get('nonce') || ''
    if (!encrypt || sha1Signature(this.token, timestamp, nonce, encrypt) !== signature) {
      res.writeHead(403)
      res.end('invalid signature')
      return
    }
    const plain = decryptWecom(encrypt, this.encodingAESKey)
    this._dispatch(plain)
    res.end('')
  }

  _dispatch(xml) {
    const messageType = xmlValue(xml, 'MsgType')
    if (messageType && messageType !== 'text') return
    const senderId = xmlValue(xml, 'FromUserName')
    const chatId = xmlValue(xml, 'ChatId')
    const messageId = xmlValue(xml, 'MsgId')
    const text = xmlValue(xml, 'Content')
    if (!senderId || !text) return
    const conversationId = chatId || senderId
    this.emit('message', {
      channelId: this.id,
      conversationId,
      messageId: messageId || `${conversationId}:${Date.now()}`,
      senderId,
      kind: chatId ? 'group' : 'private',
      text,
      principal: { id: senderId, isOwner: !chatId && this.owners.has(senderId) },
      metadata: { agentId: this.agentId, chatId },
    })
  }

  async _token() {
    if (this.accessToken && Date.now() < this.tokenExpiresAt) return this.accessToken
    const url = `${this.apiBase}/cgi-bin/gettoken?corpid=${encodeURIComponent(this.corpId)}&corpsecret=${encodeURIComponent(this.corpSecret)}`
    const response = await fetch(url)
    const data = await response.json()
    if (data.errcode || !data.access_token) {
      throw new Error(`WeCom token failed: ${data.errcode} ${data.errmsg || ''}`)
    }
    this.accessToken = data.access_token
    this.tokenExpiresAt = Date.now() + Math.max(60, Number(data.expires_in || 7200) - 120) * 1000
    return this.accessToken
  }
}

export { decryptWecom, sha1Signature }
export async function resolveWecomUser({ corpId, corpSecret, apiBase = 'https://qyapi.weixin.qq.com' }, name) {
  const base = apiBase.replace(/\/$/, '')
  const tokenResponse = await fetch(`${base}/cgi-bin/gettoken?corpid=${encodeURIComponent(corpId)}&corpsecret=${encodeURIComponent(corpSecret)}`)
  const tokenData = await tokenResponse.json()
  if (tokenData.errcode || !tokenData.access_token) {
    throw new Error(`WeCom token failed: ${tokenData.errcode} ${tokenData.errmsg || ''}`)
  }
  const token = tokenData.access_token
  const deptResponse = await fetch(`${base}/cgi-bin/department/list?access_token=${encodeURIComponent(token)}`)
  const deptData = await deptResponse.json()
  if (deptData.errcode) throw new Error(`WeCom department list failed: ${deptData.errcode} ${deptData.errmsg || ''}`)
  const departments = deptData.department || []
  const seen = new Set()
  const users = []
  for (const department of departments) {
    const response = await fetch(`${base}/cgi-bin/user/simplelist?access_token=${encodeURIComponent(token)}&department_id=${encodeURIComponent(department.id)}&fetch_child=0`)
    const data = await response.json()
    if (data.errcode) continue
    for (const user of data.userlist || []) {
      if (seen.has(user.userid)) continue
      seen.add(user.userid)
      users.push(user)
    }
  }
  const wanted = String(name || '').trim()
  const user = users.find(item => item.name === wanted) || users.find(item => String(item.name || '').includes(wanted))
  if (!user) throw new Error(`未找到企业微信用户：${name}`)
  return { openId: user.userid, name: user.name }
}
