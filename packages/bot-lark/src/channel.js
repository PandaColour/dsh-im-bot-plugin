import { LarkContext } from './context.js'
import { EventEmitter } from 'node:events'
import { spawn } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { createInterface } from 'node:readline'

// Only keys this lark-cli release can consume. `im.message.recalled_v1` and
// `im.message.updated_v1` are not EventKeys there (consume exits 2 with
// "unknown EventKey"), which used to spin a respawn loop every 5 seconds.
const GROUP_EVENTS = new Map([
  ['im.chat.member.user.added_v1', ['group_join', 'member']],
  ['im.chat.member.user.deleted_v1', ['group_leave', 'member']],
  ['im.chat.member.bot.added_v1', ['group_join', 'bot']],
  ['im.chat.member.bot.deleted_v1', ['group_leave', 'bot']],
  ['im.chat.disbanded_v1', ['group_disband', 'group']],
])
const EVENT_KEYS = ['im.message.receive_v1', ...GROUP_EVENTS.keys()]

function parseContent(raw, mentions = []) {
  if (!raw) return ''
  try {
    const value = typeof raw === 'string' ? JSON.parse(raw) : raw
    if (typeof value === 'string') return value
    if (Array.isArray(value?.content)) {
      const parts = value.content.flat().map(item => {
        if (item?.tag === 'at') {
          const target = mentions.find(m=>item.user_id && (m?.id?.open_id || m?.id || m?.open_id)===item.user_id)
          const name = item.user_name || target?.name || item.user_id || ''
          return target?.key || '@'+name
        }
        return item?.text || item?.href || (item?.tag ? '['+item.tag+']' : '')
      })
      return [value.title,parts.join('')].filter(Boolean).join('\n')
    }
    if (typeof value?.text === 'string') return value.text
  } catch {}
  return typeof raw === 'string' ? raw : JSON.stringify(raw)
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
    privateGroups = [],
    replyOn = 'mention',
    contextRoot,
    env = process.env,
    logFile = '',
  } = {}) {
    super()
    this.id = id
    this.larkCli = larkCli
    this.profile = profile
    this.larkCliHome = larkCliHome
    this.owners = new Set(Array.isArray(owners) ? owners : [])
    this.privateGroups = new Set(Array.isArray(privateGroups) ? privateGroups : [])
    this.replyOn = replyOn === 'all' ? 'all' : 'mention'
    this.chatContext = new LarkContext(this, contextRoot)
    this.env = { ...env }
    if (profile) this.env.LARK_CLI_PROFILE = profile
    if (larkCliHome) this.env.LARK_CLI_HOME = larkCliHome
    this.proc = new Map()
    this.stopped = true
    this.botOpenId = ''
    this.botName = ''
    this.logFile = logFile
    this.restartTimers = new Map()
    this.failures = new Map()
  }

  applySettings({ profile = this.profile, larkCli = this.larkCli, larkCliHome = this.larkCliHome, owners = [], privateGroups = [], replyOn = this.replyOn } = {}) {
    if (profile !== this.profile) {
      this.botOpenId = this.botName = ''
      this.botOpenIdRetryAt = 0
    }
    this.profile = String(profile || '')
    this.larkCli = String(larkCli || 'lark-cli')
    this.larkCliHome = String(larkCliHome || '')
    this.owners = new Set(Array.isArray(owners) ? owners : [])
    this.privateGroups = new Set(Array.isArray(privateGroups) ? privateGroups : [])
    this.replyOn = replyOn === 'all' ? 'all' : 'mention'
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
    await this._ensureBotIdentity(true)
    for (const key of EVENT_KEYS) this._consume(key)
  }

  /**
   * Resolve and cache the bot's identity (open_id + display name). Group
   * messages are only handled when the bot is mentioned, and that check can
   * fall back to the bot's name; a failed lookup at startup (rate-limited
   * token endpoint, transient network) must not disable group chats forever,
   * so callers retry on demand with a short backoff.
   */
  async _ensureBotIdentity(force = false) {
    if (this.botOpenId && !force) return { openId: this.botOpenId, name: this.botName }
    if (Date.now() < (this.botOpenIdRetryAt || 0)) return null
    try {
      const identity = await this._botIdentity()
      if (!identity.openId) {
        this.botOpenIdRetryAt = Date.now() + 30000
        return null
      }
      this.botOpenId = identity.openId
      this.botName = identity.name
      this.botOpenIdRetryAt = 0
      return identity
    } catch (error) {
      this.botOpenIdRetryAt = Date.now() + 30000
      const message = `bot identity lookup failed: ${error?.message || error}`
      this._writeLog('identity', message)
      this.emit('log', message)
      return null
    }
  }

  /** Append one diagnostic line to the consumer log file, when configured. */
  _writeLog(tag, text) {
    if (!this.logFile) return
    try {
      fs.mkdirSync(path.dirname(this.logFile), { recursive: true })
      fs.appendFileSync(this.logFile, `[${new Date().toISOString()}] [${tag}] ${String(text).replace(/\s+$/u, '')}\n`)
    } catch {}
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
      const replyTo = /^om_[\w-]+$/.test(payload.replyTo) ? payload.replyTo : ''
      try {
        await this._sendText(chatId, text, payload.format, replyTo)
      } catch (error) {
        // Only retry a definite rejection of the target. Timeouts may have delivered.
        if (!replyTo || !/\b(?:230011|230012|230019)\b|message (?:not found|is recalled|does not exist)|unknown command .?\+messages-reply/i.test(error.message)) throw error
        await this._sendText(chatId, text, payload.format)
      }
    }
    for (const file of payload.files || []) {
      await this._run(['im', '+messages-send', '--chat-id', chatId, '--as', 'bot', '--file', String(file)])
    }
    for (const image of payload.images || []) {
      await this._run(['im', '+messages-send', '--chat-id', chatId, '--as', 'bot', '--image', String(image)])
    }
    if (payload.card && typeof payload.card === 'object') {
      await this._run(['im', '+messages-send', '--chat-id', chatId, '--as', 'bot',
        '--msg-type', 'interactive', '--content=-'], JSON.stringify(payload.card))
    }
  }

  async _sendText(chatId, text, format, replyTo = '') {
    const args = replyTo
      ? ['im', '+messages-reply', '--message-id', replyTo, '--as', 'bot']
      : ['im', '+messages-send', '--chat-id', chatId, '--as', 'bot']
    if (format === 'markdown') {
      // Exact post JSON avoids the CLI's automatic image downloads and heading rewrites.
      const content = JSON.stringify({ zh_cn: { content: [[{ tag: 'md', text }]] } })
      const body = JSON.stringify({ receive_id: chatId, msg_type: 'post', content })
      if (Buffer.byteLength(body) <= 30 * 1024) {
        try {
          return await this._run([...args, '--msg-type', 'post', '--content=-'], content)
        } catch (error) {
          // Invalid post, oversized request, or a CLI without raw post support.
          if (!/\b(?:230001|230025)\b|unknown flag: --(?:msg-type|content)|"param":\s*"--(?:msg-type|content)"/i.test(error.message)) throw error
        }
      }
    }
    return this._run([...args, '--text=-'], text)
  }

  _consume(key) {
    if (this.stopped || this.proc.has(key)) return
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
    this.failures.delete(key)
    proc.on('error', error => this.emit('error', error))
    const lines = createInterface({ input: proc.stdout })
    lines.on('line', line => {
      if (!line.trim()) return
      this.failures.delete(key)
      let parsed
      try { parsed = JSON.parse(line) } catch (error) {
        this.emit('error', error)
        return
      }
      Promise.resolve(this._dispatch(parsed)).catch(error => this.emit('error', error))
    })
    proc.stderr.on('data', data => {
      for (const line of String(data).split(/\r?\n/u)) {
        if (!line.trim()) continue
        this._writeLog(key, line)
        this.emit('log', line.trim())
      }
    })
    proc.on('exit', code => {
      if (this.proc.get(key) === proc) this.proc.delete(key)
      if (this.stopped || this.proc.has(key)) return
      // A validation failure (unknown key) will not heal by retrying.
      if (code === 2) {
        this.emit('error', new Error(`lark-cli cannot consume ${key}; check the event key and app scopes`))
        return
      }
      // Back off so a broken credential or a throttled token endpoint is not
      // hammered; the delay doubles per consecutive failure up to one minute.
      const failures = (this.failures.get(key) ?? 0) + 1
      this.failures.set(key, failures)
      const delay = Math.min(60000, 5000 * 2 ** Math.min(failures - 1, 4))
      const timer = setTimeout(() => {
        this.restartTimers.delete(key)
        this._consume(key)
      }, delay)
      timer.unref?.()
      this.restartTimers.set(key, timer)
    })
  }

  async _dispatch(raw) {
    const event = unwrap(raw)
    const type = String(raw?.header?.event_type || raw?.type || raw?.event_type || event?.type || '')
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
    const action = GROUP_EVENTS.get(type)
    if (action && event?.chat_id) {
      const [eventType, subject] = action
      const conversationId = String(event.chat_id)
      const members = Array.isArray(event.users) ? event.users : []
      this.emit('group_event', {
        type: eventType, subject, chatId: conversationId,
        eventId: String(raw?.header?.event_id || raw?.event_id || ''),
        userIds: subject === 'member'
          ? members.map(user => user?.user_id?.open_id).filter(id => typeof id === 'string' && id)
          : [],
      })
      if (type === 'im.chat.member.bot.added_v1') {
        this.emit('group_added', { channelId: this.id, conversationId })
      } else if (type === 'im.chat.disbanded_v1' || type === 'im.chat.member.bot.deleted_v1') {
        this.emit('group_removed', { channelId: this.id, conversationId, type })
      }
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
      if (!this.privateGroups.has(chatId) && this.replyOn !== 'all') {
        const mentions = message?.mentions || event?.mentions || []
        const byId = id => Boolean(id) && mentions.some(item => String(item?.id?.open_id || item?.id || '') === id)
        const byName = name => Boolean(name) && mentions.some(item => String(item?.name || '') === name)
        let mentioned = byId(this.botOpenId) || byName(this.botName)
        if (!mentioned) {
          const identity = await this._ensureBotIdentity()
          if (identity) mentioned = byId(identity.openId) || byName(identity.name)
        }
        if (!mentioned && this.botName) {
          const rawContent = message?.content?.text ?? message?.content ?? event?.content
          mentioned = parseContent(rawContent).includes('@' + this.botName)
        }
        if (!mentioned) {
          this._writeLog('mention-skip', `chat=${chatId} botId=${this.botOpenId || '-'} botName=${this.botName || '-'} mentions=${JSON.stringify(mentions).slice(0, 300)}`)
          return
        }
      }
    }
    const messageType = String(message?.message_type || event?.message_type || 'text')
    if (!['text', 'post'].includes(messageType)) return
    const content = message?.content?.text ?? message?.content ?? event?.content
    const tags = message?.mentions ?? event?.mentions
    const mentions = Array.isArray(tags) ? tags : []
    let text = parseContent(content, mentions)
    // Lark leaves a placeholder in front of commands in mention-only groups.
    if (isGroup && /\/quote(?:\s|$)/i.test(text)) {
      const bot = mentions.find(item =>
        (this.botOpenId && (item?.id?.open_id || item?.id) === this.botOpenId)
        || (this.botName && item?.name === this.botName))
      for (const tag of [bot?.key, this.botName && '@' + this.botName]) {
        if (!tag || !text.trimStart().startsWith(tag)) continue
        const command = text.trimStart().slice(tag.length).trimStart()
        if (/^\/quote(?:\s|$)/i.test(command)) text = command
      }
    }
    this.emit('message', {
      createTime: message?.create_time ?? event?.create_time,
      quoteId: message?.parent_id || event?.parent_id || message?.reply_to || event?.reply_to || message?.root_id || event?.root_id || '',
      mentions,
      channelId: this.id,
      conversationId: chatId,
      messageId,
      kind: isGroup ? 'group' : 'private',
      text,
      principal: { id: senderId, isOwner: !isGroup && this.owners.has(senderId) },
      metadata: {
        chatType, messageType,
        senderName: String(sender?.name || event?.sender_name || ''),
        conversationTitle: String(event?.chat_name || message?.chat_name || ''),
      },
    })
  }

  /**
   * Add an emoji reaction to a received message. Used as an acknowledgement
   * before the Agent starts on a task ("Get" by default, like the Python bot).
   * @param messageId - the platform message id to react to.
   * @param emoji - the Feishu emoji_type string.
   * @returns whether the reaction was accepted.
   */
  async react(messageId, emoji = 'Get') {
    if (!messageId || !emoji) return false
    const body = JSON.stringify({ reaction_type: { emoji_type: String(emoji) } })
    const out = await this._run(['im', 'reactions', 'create', '--message-id', String(messageId), '--data', body, '--as', 'bot'])
    let parsed
    try { parsed = JSON.parse(out) } catch { parsed = undefined }
    if (parsed && parsed.ok === false) throw new Error(parsed.error?.message || 'reaction failed')
    return true
  }

  async _botIdentity() {
    const out = await this._run(['api', 'GET', '/open-apis/bot/v3/info', '--as', 'bot', '--format', 'json'])
    const payload = JSON.parse(out)
    if (payload?.ok === false) throw new Error(payload.error?.message || 'bot info failed')
    // lark-cli api wraps the response: { ok, identity, data: { open_id, app_name, ... } }.
    const data = payload?.data ?? {}
    return {
      openId: String(data.open_id || payload?.bot?.open_id || payload?.data?.bot?.open_id || ''),
      name: String(data.app_name || data.name || ''),
    }
  }

  /**
   * Group chats the bot is still a member of. Used to clean up workspaces for
   * groups that were disbanded or left while this Host was offline.
   */
  async listChatIds() {
    const out = await this._run([
      'api', 'GET', '/open-apis/im/v1/chats', '--as', 'bot',
      '--format', 'json', '--page-all', '--page-limit', '0', '--page-size', '100',
    ])
    const payload = JSON.parse(out)
    if (payload?.ok === false) throw new Error(payload.error?.message || 'chat list failed')
    const items = payload?.data?.items
    if (!Array.isArray(items)) throw new Error('chat list response is missing items')
    return items.map(item => String(item?.chat_id || '')).filter(Boolean)
  }

  _run(args, input = '', timeout = 0) {
    return new Promise((resolve, reject) => {
      const proc = spawn(this.larkCli, args, {
        env: this.env, timeout,
        stdio: ['pipe', 'pipe', 'pipe'],
        shell: process.platform === 'win32',
      })
      let out = ''
      let err = ''
      let inputError
      proc.stdin.on('error', error => { inputError = error })
      proc.stdout.setEncoding('utf8')
      proc.stderr.setEncoding('utf8')
      proc.stdout.on('data', chunk => { out += chunk })
      proc.stderr.on('data', chunk => { err += chunk })
      proc.on('error', reject)
      proc.on('close', code => {
        if (code !== 0) return reject(new Error(err.trim() || `lark-cli exited ${code}`))
        if (inputError) return reject(inputError)
        resolve(out)
      })
      proc.stdin.end(input, 'utf8')
    })
  }
}
