import { EventEmitter } from 'node:events'
import { spawn } from 'node:child_process'
import { createInterface } from 'node:readline'

const EVENT_KEYS = [
  'im.message.receive_v1',
  'im.message.recalled_v1',
  'im.message.updated_v1',
  'im.chat.member.bot.added_v1',
  'im.chat.disbanded_v1',
  'im.chat.member.bot.deleted_v1',
]

function parseContent(raw) {
  if (!raw) return ''
  if (typeof raw !== 'string') return JSON.stringify(raw)
  try {
    const value = JSON.parse(raw)
    if (typeof value === 'string') return value
    if (Array.isArray(value?.content)) {
      return value.content
        .map(item => {
          if (item?.tag === 'text') return item.text || ''
          if (item?.tag === 'at') return ''
          return ''
        })
        .join('')
    }
    if (typeof value?.text === 'string') return value.text
  } catch {}
  return raw
}

function unwrap(event) {
  return event?.event && typeof event.event === 'object' ? event.event : event
}

export class LarkChannel extends EventEmitter {
  constructor({
    id = 'lark',
    larkCli = 'lark-cli',
    profile = '',
    larkCliHome = '',
    owners = [],
    group = {},
    env = process.env,
  } = {}) {
    super()
    this.id = id
    this.larkCli = larkCli
    this.profile = profile
    this.larkCliHome = larkCliHome
    this.owners = new Set(owners)
    this.group = { privateGroups: [], ...group }
    this.env = { ...env }
    if (profile) this.env.LARK_CLI_PROFILE = profile
    if (larkCliHome) this.env.LARK_CLI_HOME = larkCliHome
    this.proc = new Map()
    this.stopped = true
    this.botOpenId = ''
    this.restartTimers = new Map()
  }

  applySettings({ profile = this.profile, larkCli = this.larkCli, larkCliHome = this.larkCliHome, owners = [], group = {} } = {}) {
    this.profile = String(profile || '')
    this.larkCli = String(larkCli || 'lark-cli')
    this.larkCliHome = String(larkCliHome || '')
    this.owners = new Set(owners)
    this.group = { privateGroups: [], ...group }
    if (this.profile) this.env.LARK_CLI_PROFILE = this.profile
    else delete this.env.LARK_CLI_PROFILE
    if (this.larkCliHome) this.env.LARK_CLI_HOME = this.larkCliHome
    else delete this.env.LARK_CLI_HOME
  }

  async restart() {
    await this.stop()
    await this.start()
  }

  /** Whether the transport is currently running; the settings page shows this live. */
  get running() { return !this.stopped }

  async start() {
    this.stopped = false
    this.botOpenId = await this._botOpenId().catch(() => '')
    for (const key of EVENT_KEYS) this._consume(key)
  }

  async stop() {
    this.stopped = true
    for (const timer of this.restartTimers.values()) clearTimeout(timer)
    this.restartTimers.clear()
    for (const proc of this.proc.values()) {
      try { proc.kill('SIGTERM') } catch {}
    }
    this.proc.clear()
  }

  async send(conversation, payload = {}) {
    const chatId = conversation.conversationId
    const text = String(payload.text || '')
    if (text.trim()) {
      await this._run(['im', '+messages-send', '--chat-id', chatId, '--as', 'bot', '--text=-'], text)
    }
    for (const file of payload.files || []) {
      await this._run(['im', '+messages-send', '--chat-id', chatId, '--as', 'bot', '--file', String(file)])
    }
    for (const image of payload.images || []) {
      await this._run(['im', '+messages-send', '--chat-id', chatId, '--as', 'bot', '--image', String(image)])
    }
    if (payload.card && typeof payload.card === 'object') {
      await this._run(['im', '+messages-send', '--chat-id', chatId, '--as', 'bot',
        '--msg-type', 'interactive', '--content', JSON.stringify(payload.card)])
    }
  }

  _consume(key) {
    if (this.stopped) return
    const args = ['event', 'consume', key, '--as', 'bot']
    const proc = spawn(this.larkCli, args, {
      env: this.env,
      // lark-cli treats stdin EOF as a stop signal (it is wired for bounded
      // AI subprocess callers). An ignored stdin is /dev/null, so every
      // consumer exited immediately and the listener respawned in a loop.
      // Keep the pipe open; stop() terminates the process with SIGTERM.
      stdio: ['pipe', 'pipe', 'pipe'],
      shell: process.platform === 'win32',
    })
    this.proc.set(key, proc)
    proc.on('error', error => this.emit('error', error))
    const lines = createInterface({ input: proc.stdout })
    lines.on('line', line => {
      if (!line.trim()) return
      try { this._dispatch(JSON.parse(line)) } catch (error) {
        this.emit('error', error)
      }
    })
    proc.stderr.on('data', data => this.emit('log', String(data).trim()))
    proc.on('exit', () => {
      this.proc.delete(key)
      if (this.stopped) return
      const timer = setTimeout(() => {
        this.restartTimers.delete(key)
        this._consume(key)
      }, 5000)
      timer.unref?.()
      this.restartTimers.set(key, timer)
    })
  }

  _dispatch(raw) {
    const event = unwrap(raw)
    const type = String(raw?.type || raw?.event_type || event?.type || '')
    if (type === 'im.message.recalled_v1') {
      const message = event?.message || event
      const messageId = String(message?.message_id || event?.message_id || '')
      const chatId = String(message?.chat_id || event?.chat_id || '')
      if (messageId) this.emit('recalled', { channelId: this.id, conversationId: chatId, messageId })
      return
    }
    if (type === 'im.message.updated_v1') {
      const message = event?.message || event
      const messageId = String(message?.message_id || event?.message_id || '')
      const chatId = String(message?.chat_id || event?.chat_id || '')
      const content = message?.content?.text ?? message?.content ?? event?.content
      if (messageId) this.emit('updated', { channelId: this.id, conversationId: chatId, messageId, text: parseContent(content) })
      return
    }
    if (type === 'im.chat.member.bot.added_v1') {
      this.emit('group_added', { channelId: this.id, ...event })
      return
    }
    if (type === 'im.chat.disbanded_v1' || type === 'im.chat.member.bot.deleted_v1') {
      this.emit('group_removed', { channelId: this.id, type, ...event })
      return
    }
    if (type !== 'im.message.receive_v1') return
    const message = event?.message || event
    const sender = event?.sender || raw?.sender || {}
    const senderType = String(sender?.sender_type || message?.sender_type || 'user')
    if (senderType && senderType !== 'user') return
    const chatType = String(message?.chat_type || event?.chat_type || 'p2p')
    const chatId = String(message?.chat_id || event?.chat_id || '')
    const messageId = String(message?.message_id || event?.message_id || '')
    const senderId = String(sender?.sender_id?.open_id || sender?.sender_id || message?.sender_id || event?.sender_id || '')
    if (!chatId || !messageId || !senderId) return
    const isGroup = chatType === 'group'
    if (isGroup) {
      const inPrivateGroup = (this.group.privateGroups || []).includes(chatId)
      if (!inPrivateGroup) {
        const mentions = message?.mentions || event?.mentions || []
        const mentioned = this.botOpenId && mentions.some(item => String(item?.id?.open_id || item?.id || '') === this.botOpenId)
        if (!mentioned) return
      }
    }
    const messageType = String(message?.message_type || event?.message_type || 'text')
    if (!['text', 'post'].includes(messageType)) return
    const content = message?.content?.text ?? message?.content ?? event?.content
    const text = parseContent(content)
    this.emit('message', {
      channelId: this.id,
      conversationId: chatId,
      messageId,
      senderId,
      kind: isGroup ? 'group' : 'private',
      text,
      principal: { id: senderId, isOwner: this.owners.has(senderId) },
      metadata: { chatType, messageType },
    })
  }

  async _botOpenId() {
    const out = await this._run(['api', 'GET', '/open-apis/bot/v3/info', '--as', 'bot', '--format', 'json'])
    const data = JSON.parse(out)
    return String(data?.bot?.open_id || data?.data?.bot?.open_id || '')
  }

  _run(args, input = '') {
    return new Promise((resolve, reject) => {
      const proc = spawn(this.larkCli, args, {
        env: this.env,
        stdio: ['pipe', 'pipe', 'pipe'],
        shell: process.platform === 'win32',
      })
      let out = ''
      let err = ''
      proc.stdout.on('data', chunk => { out += chunk })
      proc.stderr.on('data', chunk => { err += chunk })
      proc.on('error', reject)
      proc.on('exit', code => {
        if (code === 0) resolve(out)
        else reject(new Error(err.trim() || `lark-cli exited ${code}`))
      })
      if (input) proc.stdin.end(input)
      else proc.stdin.end()
    })
  }
}
