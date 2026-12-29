import fs from 'node:fs'
import path from 'node:path'
import { writeJson } from '../../task-orchestrator/src/admin.js'
import { digest } from '../../task-orchestrator/src/model-routes.js'

export const validChat = id => typeof id === 'string' && /^oc_[a-zA-Z0-9_-]{1,160}$/.test(id)

function checkCount(value) {
  if (!Number.isInteger(value) || value < 0 || value > 50) throw new Error('消息条数必须是 0 到 50 的整数')
}

function checkGroup(id) {
  if (!validChat(id)) throw new Error('请填写有效的飞书群 ID（oc_ 开头）')
}

// Scoped to the Web/IM profile. An application switch must not reuse another bot's groups.
export class ContextSettings {
  constructor(channel, root) {
    this.channel = channel
    this.file = root && path.join(root,'lark-context.json')
    this.settings = this.file && fs.existsSync(this.file) ? JSON.parse(fs.readFileSync(this.file,'utf8')) : {}
  }

  get key() { return 'app:' + this.channel.profile }

  get policy() {
    return this.settings[this.key] ?? { count:this.settings['app:']?.count ?? 3, overrides:{} }
  }

  read() {
    const { count, overrides } = this.policy
    return { version:digest([this.key,count,overrides]), count, overrides:{...overrides} }
  }

  save(changes) {
    const policy = this.read()
    if (changes?.version !== policy.version) {
      throw Object.assign(new Error('群聊上下文已更改，请刷新或重新读取后再保存'),{status:409})
    }
    if (Object.keys(changes).some(k=>!['version','count','overrides'].includes(k))) throw new Error('未知的设置项')
    const { count=policy.count, overrides=policy.overrides } = changes
    checkCount(count)
    if (!overrides || Object.getPrototypeOf(overrides)!==Object.prototype) throw new Error('群聊设置无效')
    for (const [id,value] of Object.entries(overrides)) {
      checkGroup(id)
      checkCount(value)
    }
    const next = {...this.settings,[this.key]:{count,overrides:{...overrides}}}
    if (this.file) writeJson(this.file,next)
    this.settings = next
    return this.read()
  }

  list() {
    const groups = this.targets?.().filter(row=>row.kind==='groups') || []
    return {...this.read(),groups,privateGroups:this.channel.group.privateGroups || []}
  }

  manage({ action, chatId, count }, version) {
    if (action === 'list') return this.list()
    if (action === 'set_default') {
      checkCount(count)
      return this.save({version,count})
    }
    checkGroup(chatId)
    const { overrides } = this.read()
    if (action === 'reset_group') delete overrides[chatId]
    else if (action === 'set_group') overrides[chatId] = count
    else throw new Error('无效的上下文操作')
    return this.save({version,overrides})
  }

  register(server, targets) {
    this.targets = targets
    return server.register({
      kind:'exact', path:'/api/im-bot/lark/context', auth:'required',
      handler:async (req,res) => {
        res.setHeader('content-type','application/json; charset=utf-8')
        res.setHeader('cache-control','private, no-store')
        try {
          if (req.method==='POST') {
            if (!/^application\/json(?:;|$)/i.test(req.headers['content-type'] || '')) throw new Error('需要 JSON')
            const chunks=[]
            let size=0
            for await (const part of req) {
              size+=part.length
              if (size>65536) throw new Error('群聊设置过长')
              chunks.push(part)
            }
            this.save(JSON.parse(Buffer.concat(chunks).toString('utf8')))
          } else if (req.method!=='GET') throw Object.assign(new Error('仅支持 GET 和 POST'),{status:405})
          res.end(JSON.stringify({ok:true,...this.list()}))
        } catch (error) {
          res.statusCode=error.status || 400
          const message = error.code || error instanceof SyntaxError || error instanceof TypeError ? '无法读写群聊上下文设置' : error.message
          res.end(JSON.stringify({ok:false,error:message}))
        }
      },
    })
  }
}
