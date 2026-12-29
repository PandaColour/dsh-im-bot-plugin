import { ContextSettings, validChat } from './context-settings.js'

const validMessage = id => typeof id === 'string' && /^om_[a-zA-Z0-9_-]{1,160}$/.test(id)
const messageId = row => row.message_id || row.id
const time = ms => {
  const date = new Date(Number(ms))
  return Number(ms)>0 && Number.isFinite(date.getTime()) ? date.toISOString() : ''
}

function bareMention({text,mentions=[]}, channel) {
  if (!text.includes('@')) return false
  const tokens = new Map()
  function add(token, self) {
    if (token) tokens.set(token,self || tokens.get(token) || false)
  }
  if (!mentions.length && channel.botName) add('@'+channel.botName,true)
  for (const [i,m] of mentions.entries()) {
    if (!m) continue
    const id = m.id?.open_id || m.open_id || (typeof m.id==='string' && m.id)
    const self = id && channel.botOpenId ? id===channel.botOpenId : m.name && m.name===channel.botName
    add(m.key || '@_user_'+(i+1),self)
    if (m.name) add('@'+m.name,self)
    if (self && channel.botName) add('@'+channel.botName,true)
  }
  let found = false
  for (const token of [...tokens.keys()].sort((a,b)=>b.length-a.length)) {
    if (text.includes(token)) {
      found ||= tokens.get(token)
      text = text.replaceAll(token,'')
    }
  }
  return found && /^[\s，。？！、,.?!~～…:：;；]*$/u.test(text)
}

function describe(row,limit) {
  let content = String(row.content ?? '').replace(/\s+/gu,' ').trim()
  if (!content || row.deleted) return null
  const chars = Array.from(content)
  if (chars.length>limit) content = chars.slice(0,limit).join('')+'…'
  const from = row.sender || {}
  const sender = from.name || from.id?.open_id || from.id || (from.sender_type==='app'?'机器人':'未知')
  return {time:time(row.create_time),sender:String(sender),type:row.msg_type || 'text',content}
}

const line = m => '['+(m.time||'时间未知')+'] '+m.sender+'（'+m.type+'） '+m.content

export class LarkContext extends ContextSettings {
  async query(chatId, args) {
    if (!validChat(chatId)) throw new Error('无效的会话')
    const profile = this.channel.profile
    const raw = await this.channel._run(['im',...args,'--as','bot','--format','json','--no-reactions'],'',15000)
    const data = JSON.parse(raw)
    if (profile!==this.channel.profile || data.ok===false) throw new Error('消息读取失败')
    const rows = data.data?.messages ?? data.messages ?? []
    return (Array.isArray(rows)?rows:[rows]).filter(m=>m && !m.deleted && (!m.chat_id || m.chat_id===chatId))
  }

  async recent({conversationId}, {limit=20,before,exclude=[]}={}) {
    try {
      const args=['+chat-messages-list','--chat-id',conversationId,'--order','desc',
        '--page-size',String(Math.min(50,limit+(before?1:0)))]
      if (before) args.push('--end',time(before))
      const rows = await this.query(conversationId,args)
      const seen = new Set(exclude)
      const messages=[]
      for (const row of rows) {
        const id = messageId(row)
        if ((id && seen.has(id)) || (before && Number(row.create_time)>Number(before))) continue
        const item = describe(row,1000)
        if (!item) continue
        if (id) seen.add(id)
        messages.push(item)
        if (messages.length>=limit) break
      }
      return {ok:true,messages:messages.reverse()}
    } catch {
      return {ok:false,messages:[],error:'未能读取本会话历史'}
    }
  }

  async quotes(chatId,events) {
    const ids = [...new Set(events.map(e=>e.quoteId).filter(validMessage))]
    const result = new Map()
    if (ids.length) {
      try {
        const rows = await this.query(chatId,['+messages-mget','--message-ids',ids.join(',')])
        for (const row of rows) {
          const id = messageId(row)
          const item = describe(row,4000)
          if (item && ids.includes(id)) result.set(id,'引用消息 '+id+' '+line(item))
        }
      } catch { /* Preserve the current request even if the quote is unavailable. */ }
    }
    return result
  }

  async build(conversation, events) {
    const {conversationId:chatId,kind} = conversation
    const first = events[0]
    const {count,overrides} = this.policy
    const limit = overrides[chatId] ?? count
    const blocks=[]
    const sender = conversation.principal?.id || conversation.senderId
    if (time(first.createTime) && sender) {
      blocks.push('【飞书'+(kind==='group'?'群聊':'私聊')+'】会话 '+chatId+'，发送者 '+sender)
    }
    if (limit && kind==='group' && !this.channel.group.privateGroups.includes(chatId) &&
        !first.quoteId && time(first.createTime) && bareMention(first,this.channel)) {
      const {messages} = await this.recent(conversation,{limit,before:first.createTime,exclude:events.map(e=>e.messageId)})
      if (messages.length) blocks.push('最近消息（当前消息之前的 '+messages.length+' 条）\n'+messages.map(line).join('\n'))
    }
    if (events.length>1) blocks.push('【合并消息】同一发送者连续发来的消息，请合并理解，只回复一次。')
    const quotes = await this.quotes(chatId,events)
    for (const [i,event] of events.entries()) {
      if (events.length>1) blocks.push('【第 '+(i+1)+' 条】')
      if (time(event.createTime)) blocks.push('消息 '+event.messageId+'  '+time(event.createTime))
      if (event.quoteId) blocks.push(quotes.get(event.quoteId) || '引用消息读取失败')
      if (blocks.length) blocks.push('【当前消息】')
      blocks.push(event.text)
    }
    return blocks.join('\n')
  }
}
