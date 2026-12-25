import { createHash } from 'node:crypto'
import { DatabaseSync } from 'node:sqlite'
import fs from 'node:fs'
import path from 'node:path'

const platforms = ['lark', 'wecom', 'qq', 'dingtalk']
const pageSize = 50

// Never let a request select an app identity or a filesystem location.
function botKey(channel) {
  const { id, profile, appId, clientId, robotCode, corpId, agentId } = channel
  const account = { lark: [profile], qq: [appId], dingtalk: [clientId, robotCode], wecom: [corpId, agentId] }
  return JSON.stringify([id, ...account[id]])
}

function threadIdentity(bot, conversation) {
  const { conversationId: chat, principal } = conversation
  const kind = conversation.kind === 'group' ? 'group' : principal?.isOwner ? 'owner' : 'other'
  const peer = kind === 'group' ? chat : principal?.id || chat
  const thread = createHash('sha256').update(JSON.stringify([bot,kind,chat,peer])).digest('hex')
  return { kind, peer, thread }
}

function payloadText(channel, payload) {
  const parts = [payload.text]
  if (['lark', 'wecom'].includes(channel.id)) {
    if (payload.files?.length) parts.push('[文件 × ' + payload.files.length + ']')
    if (payload.images?.length) parts.push('[图片 × ' + payload.images.length + ']')
    if (channel.id === 'lark' && payload.card) parts.push('[卡片]')
  }
  return parts.filter(Boolean).join('\n')
}

export class ChatHistory {
  constructor(root) {
    this.file = path.join(root, 'history.sqlite')
  }

  get db() {
    if (!this.connection) {
      fs.mkdirSync(path.dirname(this.file), { recursive: true, mode: 0o700 })
      fs.closeSync(fs.openSync(this.file, 'a', 0o600))
      const db = new DatabaseSync(this.file)
      try {
        db.exec(`
          CREATE TABLE IF NOT EXISTS messages (
            seq INTEGER PRIMARY KEY AUTOINCREMENT, bot TEXT, thread TEXT, kind TEXT,
            chat TEXT, peer TEXT, title TEXT, name TEXT, role TEXT, sender TEXT, messageId TEXT,
            text TEXT, time INTEGER, state TEXT DEFAULT ''
          );
          CREATE INDEX IF NOT EXISTS by_thread ON messages(bot, thread, seq);
          CREATE INDEX IF NOT EXISTS by_message ON messages(bot, messageId) WHERE messageId <> '';
          CREATE TABLE IF NOT EXISTS unquoted_chats (
            bot TEXT NOT NULL, chat TEXT NOT NULL, PRIMARY KEY (bot, chat)
          );
        `)
        this.connection = db
      } catch (error) {
        db.close()
        throw error
      }
    }
    return this.connection
  }

  close() {
    this.connection?.close()
    this.connection = null
  }

  // Use the platform chat, not the current DSH session or the sender of a group message.
  quoteReplies(channel, chat) {
    return !this.db.prepare('SELECT 1 FROM unquoted_chats WHERE bot=? AND chat=?').get(botKey(channel), chat)
  }

  setQuoteReplies(channel, chat, enabled) {
    if (channel.id !== 'lark' || !chat || typeof enabled !== 'boolean') throw new Error('引用设置无效')
    this.db.prepare(enabled
      ? 'DELETE FROM unquoted_chats WHERE bot=? AND chat=?'
      : 'INSERT OR IGNORE INTO unquoted_chats (bot,chat) VALUES (?,?)').run(botKey(channel), chat)
  }

  // Only names and stable IDs leave history. Current Owner membership overrides the historical label.
  expertTargets(channel, thread = '') {
    if (!fs.existsSync(this.file)) return []
    const rows = this.db.prepare(`SELECT peer,kind,title,MAX(seq) AS latest FROM messages
      WHERE bot=? AND (?='' OR thread=?) AND peer<>''
      GROUP BY peer, kind='group' ORDER BY latest DESC`).all(botKey(channel), thread, thread)
    return rows.flatMap(({peer,kind,title}) => {
      if (kind === 'group') return [{kind:'groups', id:peer, name:title}]
      if (channel.owners?.has(peer)) return thread ? [{kind:'owner', id:'', name:'所有 Owner'}] : []
      return [{kind:'users', id:peer, name:title}]
    })
  }

  _threadChat(channel, thread) {
    return this.db.prepare('SELECT chat FROM messages WHERE bot=? AND thread=? LIMIT 1')
      .get(botKey(channel), thread)?.chat
  }

  // A storage failure must never block a reply or cause a delivered message to be retried.
  record(channel, conversation, role, payload) {
    try {
      const bot = botKey(channel)
      const { conversationId: chat, principal } = conversation
      if (!chat || channel.id !== conversation.channelId) return
      const { kind, peer, thread } = threadIdentity(bot, conversation)
      const name = String(conversation.metadata?.senderName || '').slice(0,128)
      const title = kind === 'group' ? String(conversation.metadata?.conversationTitle || '').slice(0,128) : name
      const text = role === 'user' ? payload.text : payloadText(channel,payload)
      if (!text?.trim()) return
      const result = this.db.prepare(`INSERT INTO messages
        (bot,thread,kind,chat,peer,title,name,role,sender,messageId,text,time) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`)
        .run(bot,thread,kind,chat,peer,title,name,role,role === 'user' ? principal.id : '',
          role === 'user' ? String(payload.messageId || '') : '',text,Date.now())
      return result.lastInsertRowid
    } catch (err) { console.warn('[dsh-im] history write failed', err.code) }
  }

  beforeTask(channel, { conversation, historySeq, messageId }) {
    if (!conversation || conversation.channelId !== channel.id || (!historySeq && !messageId)) return []
    if (!fs.existsSync(this.file)) return []
    const bot = botKey(channel)
    const { thread } = threadIdentity(bot, conversation)
    // A durable sequence anchors the trigger even when messages arrive in one
    // millisecond or wait in the foreground queue. Older jobs have only an ID.
    const anchor = this.db.prepare(`SELECT seq FROM messages
      WHERE bot=? AND thread=? AND role='user' AND state<>'recalled'
        AND messageId=? AND (? IS NULL OR seq=?) ORDER BY seq DESC LIMIT 1`)
      .get(bot, thread, String(messageId || ''), historySeq ?? null, historySeq ?? null)
    if (!anchor) return []
    return this.db.prepare(`SELECT role, substr(text,1,120) AS text FROM messages
      WHERE bot=? AND thread=? AND seq<? AND state<>'recalled'
      ORDER BY seq DESC LIMIT 4`).all(bot, thread, anchor.seq).reverse()
  }

  change(channel, event, state) {
    try {
      const bot = botKey(channel)
      const chat = String(event.conversationId || '')
      if (state === 'removed') {
        this.db.prepare("DELETE FROM messages WHERE bot=? AND chat=? AND kind='group'").run(bot,chat)
        this.db.prepare('DELETE FROM unquoted_chats WHERE bot=? AND chat=?').run(bot,chat)
      } else if (event.messageId && (state === 'recalled' || event.text)) {
        this.db.prepare(`UPDATE messages SET text=?, state=?
          WHERE bot=? AND messageId<>'' AND messageId=? AND role='user' AND state<>'recalled'
          AND (?='' OR chat=?)`).run(state === 'recalled' ? '' : event.text, state,
            bot,String(event.messageId),chat,chat)
      }
    } catch (err) { console.warn('[dsh-im] history update failed', err.code) }
  }

  read(channel, { thread = '', kind = '', before = Number.MAX_SAFE_INTEGER }) {
    if (!channel || !fs.existsSync(this.file)) return thread ? { messages: [] } : { threads: [] }
    const bot = botKey(channel)
    const rows = thread
      ? this.db.prepare(`SELECT seq,role,sender,name,text,time,state FROM messages
          WHERE bot=? AND thread=? AND seq<? ORDER BY seq DESC LIMIT ?`)
        .all(bot, thread, before, pageSize + 1)
      : this.db.prepare(`SELECT m.seq, m.thread, m.kind, m.peer, m.title, m.time, m.state,
          substr(m.text,1,100) AS preview, t.total FROM messages m JOIN
          (SELECT max(seq) AS latest, count(*) AS total FROM messages
            WHERE bot=? AND (?='' OR kind=?) GROUP BY thread HAVING max(seq)<?
            ORDER BY latest DESC LIMIT ?) t ON t.latest=m.seq ORDER BY m.seq DESC`)
        .all(bot,kind,kind,before,pageSize + 1)
    const page = rows.slice(0,pageSize)
    const next = rows.length > pageSize ? page.at(-1).seq : null
    if (!thread) return { threads: page, next }
    const result = { messages: page.reverse(), next }
    if (channel.id === 'lark' && page.length) {
      result.quoteReplies = this.quoteReplies(channel, this._threadChat(channel, thread))
    }
    return result
  }

  register(server, hub) {
    const disposeQuotes = server.register({
      kind: 'exact', path: '/api/im-bot/lark/quote-replies', auth: 'required',
      handler: async (req, res) => {
        res.setHeader('content-type', 'application/json; charset=utf-8')
        res.setHeader('cache-control', 'private, no-store')
        const fail = (status, error) => {
          res.statusCode = status
          res.end(JSON.stringify({ ok: false, error }))
        }
        if (req.method !== 'POST') return fail(405, '仅支持 POST')
        if (!/^application\/json(?:;|$)/i.test(req.headers['content-type'] || '')) return fail(415, '需要 JSON')
        let body
        try {
          let raw = ''
          for await (const chunk of req) {
            raw += chunk
            if (raw.length > 1024) return fail(413, '请求过大')
          }
          body = JSON.parse(raw)
        } catch { return fail(400, '请求格式无效') }
        const { thread, enabled } = body || {}
        if (typeof thread !== 'string' || !/^[0-9a-f]{64}$/.test(thread) || typeof enabled !== 'boolean') {
          return fail(400, '引用设置无效')
        }
        try {
          const channel = hub.channels.get('lark')?.channel
          const chat = channel && this._threadChat(channel, thread)
          if (!chat) return fail(404, '会话不存在或机器人已更换，请刷新')
          this.setQuoteReplies(channel, chat, enabled)
          res.end(JSON.stringify({ ok: true, quoteReplies: enabled }))
        } catch { fail(500, '无法保存引用设置') }
      },
    })
    const disposeHistory = server.register({
      kind: 'exact', path: '/api/im-bot/history', auth: 'required',
      handler: (req,res) => {
        res.setHeader('content-type','application/json; charset=utf-8')
        res.setHeader('cache-control','private, no-store')
        const fail = (status,error) => {
          res.statusCode = status
          res.end(JSON.stringify({ ok:false, error }))
        }
        if (req.method !== 'GET') return fail(405,'聊天记录仅支持查看')
        const params = new URL(req.url,'http://localhost').searchParams
        const id = params.get('channel')
        const kind = params.get('kind') || ''
        const thread = params.get('thread') || ''
        const before = Number(params.get('before') ?? Number.MAX_SAFE_INTEGER)
        if (!platforms.includes(id) || !['','owner','other','group'].includes(kind)
          || (thread && (!/^[0-9a-f]{64}$/.test(thread) || kind))
          || !Number.isSafeInteger(before) || before < 1) return fail(400,'查询参数无效')
        try {
          const channel = hub.channels.get(id)?.channel
          const result = this.read(channel,{ thread, kind, before })
          res.end(JSON.stringify({ ok:true, ...result }))
        } catch { fail(500,'无法读取聊天记录') }
      },
    })
    return () => { disposeHistory(); disposeQuotes() }
  }
}
