import { EventEmitter } from 'node:events'
import { DWClient, EventAck, TOPIC_ROBOT } from 'dingtalk-stream'

function list(value) {
  if (Array.isArray(value)) return value.map(String).map(x => x.trim()).filter(Boolean)
  return String(value || '').split(',').map(x => x.trim()).filter(Boolean)
}

function parseContent(data) {
  return String(data?.text?.content || data?.content || '').trim()
}

export class DingTalkChannel extends EventEmitter {
  constructor({
    id = 'dingtalk',
    clientId,
    clientSecret,
    robotCode,
    owners = [],
    privateGroups = [],
    replyOn = 'mention',
    debug = false,
  } = {}) {
    super()
    if (!clientId || !clientSecret) throw new Error('DingTalkChannel requires clientId and clientSecret')
    this.id = id
    this.clientId = String(clientId)
    this.clientSecret = String(clientSecret)
    this.robotCode = String(robotCode || '')
    this.owners = new Set(list(owners))
    this.privateGroups = new Set(list(privateGroups))
    this.replyOn = replyOn === 'all' ? 'all' : 'mention'
    this.debug = Boolean(debug)
    this.client = null
    this.started = false
    this.token = ''
    this.tokenExpiresAt = 0
  }

  applySettings({ clientId = this.clientId, clientSecret = this.clientSecret, robotCode = this.robotCode, owners = [], privateGroups = [], replyOn = this.replyOn } = {}) {
    this.clientId = String(clientId)
    this.clientSecret = String(clientSecret)
    this.robotCode = String(robotCode || '')
    this.owners = new Set(list(owners))
    this.privateGroups = new Set(list(privateGroups))
    this.replyOn = replyOn === 'all' ? 'all' : 'mention'
    this.token = ''
    this.tokenExpiresAt = 0
  }

  async restart() {
    this.stop()
    await this.start()
  }

  /** Whether the Stream client is currently connected. */
  get running() { return this.started === true }

  async start() {
    if (this.started) return
    this.started = true
    const client = new DWClient({
      clientId: this.clientId,
      clientSecret: this.clientSecret,
      ua: 'dsh-bot-dingtalk',
      keepAlive: true,
      debug: this.debug,
    })
    this.client = client
    client.registerCallbackListener(TOPIC_ROBOT, message => this._onRobotMessage(message))
    try {
      await client.connect()
      this.emit('log', 'DingTalk Stream connected')
    } catch (error) {
      this.started = false
      this.client = null
      throw error
    }
  }

  stop() {
    this.started = false
    try { this.client?.disconnect() } catch {}
    this.client = null
  }

  async _token() {
    if (this.token && Date.now() < this.tokenExpiresAt) return this.token
    const token = await this.client.getAccessToken()
    this.token = String(token)
    this.tokenExpiresAt = Date.now() + 60 * 60 * 1000
    return this.token
  }

  _onRobotMessage(message) {
    try {
      this.client?.send(message.headers.messageId, { status: EventAck.SUCCESS, message: 'ok' })
      const data = JSON.parse(message.data || '{}')
      const parsed = this._normalize(data)
      if (parsed) this.emit('message', parsed)
    } catch (error) {
      this.emit('error', error)
    }
  }

  _normalize(data) {
    const senderId = String(data.senderStaffId || data.senderId || '')
    const conversationType = Number(data.conversationType || 0)
    const conversationId = String(data.conversationId || '')
    const messageId = String(data.msgId || data.messageId || '')
    const text = parseContent(data)
    if (!senderId || !conversationId || !messageId || !text) return null
    const isGroup = conversationType === 2
    if (isGroup && !this.privateGroups.has(conversationId) && this.replyOn !== 'all' && data.isInAtList === false) return null
    return {
      channelId: this.id,
      conversationId,
      messageId,
      senderId,
      kind: isGroup ? 'group' : 'private',
      text,
      principal: { id: senderId, isOwner: !isGroup && this.owners.has(senderId) },
      metadata: {
        dingScene: isGroup ? 'group' : 'c2c',
        senderStaffId: senderId,
        senderName: String(data.senderNick || ''),
        robotCode: String(data.robotCode || this.robotCode || ''),
        sessionWebhook: String(data.sessionWebhook || ''),
        conversationTitle: String(data.conversationTitle || ''),
        replyTo: messageId,
      },
    }
  }

  async send(conversation, payload = {}) {
    const text = String(payload.text || '').trim()
    if (!text) return
    const webhook = String(conversation.metadata?.sessionWebhook || '')
    if (webhook) {
      try {
        const response = await fetch(webhook, {
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            'x-acs-dingtalk-access-token': await this._token(),
          },
          body: JSON.stringify({
            msgtype: 'text',
            text: { content: text },
            at: conversation.kind === 'group' ? {
              atUserIds: [conversation.metadata?.senderStaffId].filter(Boolean),
              isAtAll: false,
            } : undefined,
          }),
        })
        if (response.ok) return
      } catch {}
    }
    await this._sendApi(conversation, text)
  }

  async _sendApi(conversation, text) {
    const token = await this._token()
    const robotCode = String(conversation.metadata?.robotCode || this.robotCode || '')
    if (!robotCode) throw new Error('DingTalk robotCode is required for API send')
    const scene = conversation.metadata?.dingScene || (conversation.kind === 'group' ? 'group' : 'c2c')
    const msgParam = JSON.stringify({ content: text })
    const response = scene === 'group'
      ? await fetch('https://api.dingtalk.com/v1.0/robot/groupMessages/send', {
          method: 'POST',
          headers: { 'content-type': 'application/json', 'x-acs-dingtalk-access-token': token },
          body: JSON.stringify({
            robotCode,
            openConversationId: conversation.conversationId,
            msgKey: 'sampleText',
            msgParam,
          }),
        })
      : await fetch('https://api.dingtalk.com/v1.0/robot/oToMessages/batchSend', {
          method: 'POST',
          headers: { 'content-type': 'application/json', 'x-acs-dingtalk-access-token': token },
          body: JSON.stringify({
            robotCode,
            userIds: [conversation.metadata?.senderStaffId || conversation.conversationId],
            msgKey: 'sampleText',
            msgParam,
          }),
        })
    if (!response.ok) {
      const body = await response.text().catch(() => '')
      throw new Error(`DingTalk send failed: ${response.status} ${body.slice(-300)}`)
    }
  }
}
