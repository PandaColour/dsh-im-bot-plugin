import { EventEmitter } from 'node:events'

const DEFAULT_API = 'https://api.sgroup.qq.com'
const DEFAULT_TOKEN = 'https://bots.qq.com/app/getAppAccessToken'
const GROUP_C2C_INTENT = 1 << 25

function list(value) {
  if (Array.isArray(value)) return value.map(String).map(x => x.trim()).filter(Boolean)
  return String(value || '').split(',').map(x => x.trim()).filter(Boolean)
}

export class QQChannel extends EventEmitter {
  constructor({
    id = 'qq',
    appId,
    clientSecret,
    owners = [],
    apiBase = DEFAULT_API,
    tokenUrl = DEFAULT_TOKEN,
    intents = GROUP_C2C_INTENT,
    privateGroups = [],
    replyOn = 'mention',
  } = {}) {
    super()
    if (!appId || !clientSecret) throw new Error('QQChannel requires appId and clientSecret')
    this.id = id
    this.appId = String(appId)
    this.clientSecret = String(clientSecret)
    this.owners = new Set(list(owners))
    this.apiBase = String(apiBase).replace(/\/$/, '')
    this.tokenUrl = String(tokenUrl)
    this.intents = Number(intents) || GROUP_C2C_INTENT
    this.privateGroups = new Set(list(privateGroups))
    this.replyOn = replyOn === 'all' ? 'all' : 'mention'
    this.accessToken = ''
    this.tokenExpiresAt = 0
    this.ws = null
    this.heartbeatTimer = null
    this.refreshTimer = null
    this.reconnectTimer = null
    this.seq = null
    this.stopped = true
    this.msgSeq = new Map()
  }

  applySettings({ appId = this.appId, clientSecret = this.clientSecret, owners = [], intents = this.intents, privateGroups = [], replyOn = this.replyOn, apiBase = this.apiBase, tokenUrl = this.tokenUrl } = {}) {
    this.appId = String(appId)
    this.clientSecret = String(clientSecret)
    this.owners = new Set(list(owners))
    this.intents = Number(intents) || GROUP_C2C_INTENT
    this.privateGroups = new Set(list(privateGroups))
    this.replyOn = replyOn === 'all' ? 'all' : 'mention'
    this.accessToken = ''
    this.apiBase = String(apiBase).replace(/\/$/, '')
    this.tokenUrl = String(tokenUrl)
    this.tokenExpiresAt = 0
  }

  async restart() {
    await this.stop()
    this.stopped = false
    await this.start()
  }

  /** Whether the WebSocket transport is currently running. */
  get running() { return !this.stopped }

  async start() {
    if (this.ws) return
    this.stopped = false
    try {
      await this._refreshToken()
      this._scheduleRefresh()
      await this._connect()
    } catch (error) {
      // A failed connect must not report itself as running to the settings switch.
      this.stopped = true
      throw error
    }
  }

  async stop() {
    this.stopped = true
    clearInterval(this.heartbeatTimer)
    clearTimeout(this.refreshTimer)
    clearTimeout(this.reconnectTimer)
    this.heartbeatTimer = null
    this.refreshTimer = null
    this.reconnectTimer = null
    const ws = this.ws
    this.ws = null
    try { ws?.close() } catch {}
  }

  async _refreshToken() {
    const response = await fetch(this.tokenUrl, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ appId: this.appId, clientSecret: this.clientSecret }),
    })
    const data = await response.json()
    if (!data.access_token) {
      throw new Error(`QQ access_token failed: ${data.code || response.status} ${data.message || ''}`)
    }
    this.accessToken = String(data.access_token)
    const expires = Number(data.expires_in || 7200)
    this.tokenExpiresAt = Date.now() + Math.max(60, expires - 60) * 1000
    return this.accessToken
  }

  _scheduleRefresh() {
    clearTimeout(this.refreshTimer)
    const delay = Math.max(30_000, this.tokenExpiresAt - Date.now())
    this.refreshTimer = setTimeout(() => {
      this._refreshToken()
        .then(() => this._scheduleRefresh())
        .catch(error => this.emit('error', error))
    }, delay)
    this.refreshTimer.unref?.()
  }

  async _token() {
    if (!this.accessToken || Date.now() >= this.tokenExpiresAt) await this._refreshToken()
    return this.accessToken
  }

  async _api(path, { method = 'GET', body = null } = {}) {
    let token = await this._token()
    const call = async () => {
      const response = await fetch(`${this.apiBase}${path}`, {
        method,
        headers: {
          authorization: `QQBot ${token}`,
          'content-type': 'application/json',
          'x-union-appid': this.appId,
        },
        body: body == null ? undefined : JSON.stringify(body),
      })
      const text = await response.text()
      let data = {}
      try { data = text ? JSON.parse(text) : {} } catch { data = { raw: text } }
      return { response, data }
    }
    let { response, data } = await call()
    if (response.status === 401) {
      this.accessToken = ''
      token = await this._token()
      ;({ response, data } = await call())
    }
    if (!response.ok || data.code || data.err_code) {
      const error = new Error(`QQ API ${method} ${path} failed: ${data.code || data.err_code || response.status} ${data.message || data.raw || ''}`)
      error.code = Number(data.err_code || data.code)
      throw error
    }
    return data
  }

  async _connect() {
    if (this.stopped) return
    const gateway = await this._api('/gateway').catch(() => ({ url: 'wss://api.sgroup.qq.com/websocket' }))
    const url = gateway.url || 'wss://api.sgroup.qq.com/websocket'
    if (typeof WebSocket !== 'function') throw new Error('Node runtime does not provide WebSocket')
    const ws = new WebSocket(url)
    this.ws = ws
    ws.addEventListener('open', () => this.emit('log', 'QQ gateway connected'))
    ws.addEventListener('message', event => {
      let payload
      try { payload = JSON.parse(String(event.data)) } catch { return }
      this._onPayload(payload)
    })
    ws.addEventListener('error', error => this.emit('error', error instanceof Error ? error : new Error(String(error?.message || 'QQ websocket error'))))
    ws.addEventListener('close', () => {
      if (this.ws === ws) this.ws = null
      clearInterval(this.heartbeatTimer)
      this.heartbeatTimer = null
      if (!this.stopped) this._scheduleReconnect()
    })
  }

  _scheduleReconnect() {
    clearTimeout(this.reconnectTimer)
    this.reconnectTimer = setTimeout(() => {
      this._connect().catch(error => {
        this.emit('error', error)
        this._scheduleReconnect()
      })
    }, 5000)
    this.reconnectTimer.unref?.()
  }

  _sendWs(payload) {
    if (this.ws?.readyState !== 1) return
    try { this.ws.send(JSON.stringify(payload)) } catch (error) { this.emit('error', error) }
  }

  _onPayload(payload) {
    if (payload.s != null) this.seq = payload.s
    if (payload.op === 10) {
      clearInterval(this.heartbeatTimer)
      const interval = Math.max(5000, Number(payload.d?.heartbeat_interval || 45000))
      this._sendWs({
        op: 2,
        d: {
          token: `QQBot ${this.accessToken}`,
          intents: this.intents,
          shard: [0, 1],
          properties: { $os: process.platform, $browser: 'dsh-bot-qq', $device: 'dsh-bot-qq' },
        },
      })
      const beat = () => this._sendWs({ op: 1, d: this.seq })
      beat()
      this.heartbeatTimer = setInterval(beat, interval)
      this.heartbeatTimer.unref?.()
      return
    }
    if (payload.op === 7) {
      try { this.ws?.close() } catch {}
      return
    }
    if (payload.op === 9) {
      this.seq = null
      try { this.ws?.close() } catch {}
      return
    }
    if (payload.op === 0 && payload.t) this._dispatch(payload.t, payload.d || {}, payload)
  }

  _dispatch(type, data, payload) {
    if (type === 'C2C_MESSAGE_CREATE') {
      if (data.author?.bot) return
      const userId = String(data.author?.user_openid || data.author?.id || '')
      const messageId = String(data.id || '')
      if (!userId || !messageId) return
      this.emit('message', {
        channelId: this.id,
        conversationId: userId,
        messageId,
        senderId: userId,
        kind: 'private',
        text: String(data.content || ''),
        principal: { id: userId, isOwner: this.owners.has(userId) },
        metadata: { qqScene: 'c2c', replyTo: messageId, eventId: String(payload.id || ''), timestamp: data.timestamp || '' },
      })
      return
    }
    if (type === 'GROUP_AT_MESSAGE_CREATE' || type === 'GROUP_MESSAGE_CREATE') {
      if (data.author?.bot) return
      const groupId = String(data.group_openid || '')
      const senderId = String(data.author?.member_openid || data.author?.id || '')
      const messageId = String(data.id || '')
      if (!groupId || !senderId || !messageId) return
      if (type === 'GROUP_MESSAGE_CREATE' && !this.privateGroups.has(groupId) && this.replyOn !== 'all') return
      this.emit('message', {
        channelId: this.id,
        conversationId: groupId,
        messageId,
        senderId,
        kind: 'group',
        text: String(data.content || ''),
        principal: { id: senderId, isOwner: false },
        metadata: {
          qqScene: 'group', replyTo: messageId, groupOpenid: groupId,
          eventId: String(payload.id || ''), timestamp: data.timestamp || '',
        },
      })
    }
  }

  async send(conversation, payload = {}) {
    const scene = conversation.metadata?.qqScene || (conversation.kind === 'group' ? 'group' : 'c2c')
    const target = String(conversation.conversationId || '')
    if (!target) throw new Error('QQ conversation id is missing')
    const text = String(payload.text || '')
    if (text.trim()) {
      const msgId = String(conversation.metadata?.replyTo || '')
      const key = msgId || `${scene}:${target}`
      const seq = (this.msgSeq.get(key) || 0) + 1
      this.msgSeq.set(key, seq)
      const ref = { msg_seq: seq }
      if (msgId) ref.msg_id = msgId
      const path = scene === 'group'
        ? `/v2/groups/${encodeURIComponent(target)}/messages`
        : `/v2/users/${encodeURIComponent(target)}/messages`
      const send = message => this._api(path, { method: 'POST', body: { ...ref, ...message } })
      const plain = { msg_type: 0, content: text }
      if (payload.format === 'markdown') {
        try {
          await send({ msg_type: 2, markdown: { content: text } })
        } catch (error) {
          if (error.code !== 40034012) throw error // Native Markdown not allowed.
          await send(plain)
        }
      } else {
        await send(plain)
      }
    }
    if ((payload.files || []).length || (payload.images || []).length) {
      this.emit('log', 'QQ file/image delivery requires rich-media upload; text sent first')
    }
    if (payload.card) this.emit('log', 'QQ card delivery is not supported; use text')
  }
}

export default QQChannel
