import fs from 'node:fs'
import path from 'node:path'
import { boundRegistry, writeJson } from './admin.js'
import { describeModel, digest, modelKey, parseBackups, parseRoute, publicModel } from './model-routes.js'

const identities = ['owner','other','group']
const sections = ['users','groups']
const channels = ['lark','wecom','dingtalk','qq']
const larkIds = {users:/^ou_[A-Za-z0-9_-]{1,96}$/,groups:/^oc_[A-Za-z0-9_-]{1,96}$/}
const record = obj => !!obj && typeof obj === 'object' && !Array.isArray(obj)
  && [Object.prototype,null].includes(Object.getPrototypeOf(obj))

function validTarget(channel, section, id) {
  if (typeof id !== 'string' || !id || id.length>256 || /[\s\p{Cc}\p{Cf}]/u.test(id)
    || Object.hasOwn(Object.prototype,id) || id==='prototype') return false
  return channel!=='lark' || larkIds[section].test(id)
}

// Changes are per ID. Stage every edit before replacing the saved account.
function patchTargets(channel, section, previous, edits, models) {
  if (!record(edits)) throw new Error('指定模型应按用户或群 ID 设置')
  const next={...previous}
  for (const [id,row] of Object.entries(edits)) {
    if (!validTarget(channel,section,id)) throw new Error(section==='users'?'私聊用户 ID 无效':'群 ID 无效')
    if (row===null || (record(row) && !Object.keys(row).length)) {
      delete next[id]
      continue
    }
    if (!record(row) || row.model==='inherit') throw new Error('请为用户或群指定具体模型')
    next[id]=parseRoute(row,models)
  }
  return next
}

function checkChannel(channel) {
  if (!channels.includes(channel)) throw new Error('无效的机器人')
}

// One policy per bot in this profile. Stored routes use DSH IDs, the editors use opaque catalog keys.
export class MainAgents {
  constructor(models, root) {
    this.models = models
    this.file = path.join(root, 'main-agents.json')
    this.settings = fs.existsSync(this.file) ? JSON.parse(fs.readFileSync(this.file,'utf8')) : {}
  }

  account(channel) {
    return boundRegistry(this.hub,channel)?.account
  }

  targets(channel,section) {
    const account=this.account(channel)
    return (account && this.settings[channel]?.overrides?.[account]?.[section]) || {}
  }

  // Contact names are Web-only suggestions. A history outage should not
  // prevent editing models or entering a known platform ID.
  suggestions(id) {
    const channel=boundRegistry(this.hub,id)?.channel
    if (!channel || !this.hub.history) return {targets:[]}
    try {
      const targets=this.hub.history.modelTargets(channel)
      return {targets:targets.filter(t=>validTarget(id,t.kind,t.id))}
    } catch {
      return {targets:[],targetError:'暂时无法读取会话列表，仍可手动输入用户或群 ID。'}
    }
  }

  resolve(channel, kind, base, conversation) {
    const group=kind==='group'
    if (identities.includes(kind) && conversation?.channelId===channel
      && conversation.kind===(group?'group':'private')) {
      const section=group?'groups':'users'
      const id=group?conversation.conversationId:conversation.principal?.id
      const rows=this.targets(channel,section)
      if (validTarget(channel,section,id) && Object.hasOwn(rows,id)) {
        const row=rows[id]
        // A malformed stored override must never silently send this chat to another model.
        if (!record(row) || ![row.provider,row.model].every(v=>typeof v==='string' && v.trim())
          || (row.reasoningEffort!==undefined && typeof row.reasoningEffort!=='string')) {
          throw new Error('当前会话的指定模型无效，请重新选择模型或恢复默认')
        }
        return row
      }
    }
    const route = this.settings[channel]?.[kind]
    if (route?.provider) return route
    if (route?.reasoningEffort && base) return { ...base, reasoningEffort:route.reasoningEffort }
    return base
  }

  fallback(channel) {
    return this.settings[channel]?.fallback || []
  }

  version(channel) {
    return digest([channel,this.account(channel),this.settings[channel],this.models.current(channel)])
  }

  async read(channel, verify = () => {}) {
    checkChannel(channel)
    const {models,web}=await this.models.catalog()
    verify()
    const base=this.models.current(channel) ?? web
    const entry=this.settings[channel] || {}
    const describeTargets=section=>Object.fromEntries(
      Object.entries(this.targets(channel,section)).map(([id,route])=>[id,describeModel(route)]))
    return {
      version:this.version(channel), configured:!!this.account(channel), models:models.map(publicModel),
      currentModel:base ? modelKey(base) : '', currentEffort:base?.reasoningEffort || '',
      ...Object.fromEntries(identities.map(kind=>[kind,describeModel(entry[kind])])),
      users:describeTargets('users'), groups:describeTargets('groups'),
      fallback:this.fallback(channel).map(describeModel),
    }
  }

  async save(channel, changes, verify = () => {}) {
    checkChannel(channel)
    const verifyVersion = () => {
      verify()
      if (!changes?.version || changes.version !== this.version(channel)) {
        throw Object.assign(new Error('模型配置已更改，请刷新页面或重新读取后再保存'),{status:409})
      }
    }
    verifyVersion()
    if (Object.keys(changes).some(k=>!['version','fallback',...identities,...sections].includes(k))) throw new Error('未知的主模型配置')
    const {models,web} = await this.models.catalog()
    verifyVersion()
    const base=this.models.current(channel) ?? web
    const entry={...this.settings[channel]}
    for (const kind of identities) {
      const row=changes[kind]
      if (row === undefined) continue
      const route = row === null ? {} : parseRoute(row,models,base)
      if (!route.provider && !route.reasoningEffort) delete entry[kind]
      else entry[kind]=route
    }
    if (changes.fallback !== undefined) entry.fallback=parseBackups(changes.fallback,models)
    if (sections.some(section=>changes[section]!==undefined)) {
      const account=this.account(channel)
      if (!account) throw new Error('请先配置机器人，再为用户或群指定模型')
      const overrides={...entry.overrides}
      const rules={...overrides[account]}
      for (const section of sections) {
        if (changes[section]===undefined) continue
        const next=patchTargets(channel,section,rules[section],changes[section],models)
        if (Object.keys(next).length) rules[section]=next
        else delete rules[section]
      }
      if (Object.keys(rules).length) overrides[account]=rules
      else delete overrides[account]
      if (Object.keys(overrides).length) entry.overrides=overrides
      else delete entry.overrides
    }
    const next={...this.settings,[channel]:entry}
    writeJson(this.file,next)
    this.settings=next
    return {version:this.version(channel)}
  }

  register(server) {
    return server.register({
      kind:'exact', path:'/api/im-bot/main-agent', auth:'required',
      handler:async (req,res)=>{
        res.setHeader('content-type','application/json; charset=utf-8')
        res.setHeader('cache-control','private, no-store')
        try {
          const id=new URL(req.url,'http://localhost').searchParams.get('channel')
          checkChannel(id)
          if (req.method==='POST') {
            if (!/^application\/json(?:;|$)/i.test(req.headers['content-type'] || '')) throw new Error('需要 JSON')
            const chunks=[]
            let size=0
            for await (const chunk of req) {
              size+=chunk.length
              if (size>65536) throw new Error('模型设置过长')
              chunks.push(chunk)
            }
            const result=await this.save(id,JSON.parse(Buffer.concat(chunks).toString('utf8')))
            res.end(JSON.stringify({ok:true,...result}))
          } else if (req.method==='GET') {
            const data=await this.read(id)
            res.end(JSON.stringify({ok:true,...data,...this.suggestions(id)}))
          } else throw Object.assign(new Error('仅支持 GET 和 POST'),{status:405})
        } catch (err) {
          res.statusCode=err.status===409 || err.status===405 ? err.status : 400
          const error = err.code || err instanceof SyntaxError || err instanceof TypeError ? '无法读写模型设置' : err.message
          res.end(JSON.stringify({ok:false,error}))
        }
      },
    })
  }
}
