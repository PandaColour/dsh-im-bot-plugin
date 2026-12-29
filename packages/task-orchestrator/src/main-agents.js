import fs from 'node:fs'
import path from 'node:path'
import { writeJson } from './admin.js'
import { describeModel, digest, modelKey, parseBackups, parseRoute, publicModel } from './model-routes.js'

const identities = ['owner','other','group']
const channels = ['lark','wecom','dingtalk','qq']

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

  resolve(channel, kind, base) {
    const route = this.settings[channel]?.[kind]
    if (route?.provider) return route
    if (route?.reasoningEffort && base) return { ...base, reasoningEffort:route.reasoningEffort }
    return base
  }

  fallback(channel) {
    return this.settings[channel]?.fallback || []
  }

  version(channel) {
    return digest([channel,this.settings[channel],this.models.current(channel)])
  }

  async read(channel) {
    checkChannel(channel)
    const {models,web}=await this.models.catalog()
    const base=this.models.current(channel) ?? web
    const entry=this.settings[channel] || {}
    return {
      version:this.version(channel), models:models.map(publicModel),
      currentModel:base ? modelKey(base) : '', currentEffort:base?.reasoningEffort || '',
      ...Object.fromEntries(identities.map(kind=>[kind,describeModel(entry[kind])])),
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
    if (Object.keys(changes).some(k=>!['version','fallback',...identities].includes(k))) throw new Error('未知的主模型配置')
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
          } else if (req.method==='GET') res.end(JSON.stringify({ok:true,...await this.read(id)}))
          else throw Object.assign(new Error('仅支持 GET 和 POST'),{status:405})
        } catch (err) {
          res.statusCode=err.status===409 || err.status===405 ? err.status : 400
          const error = err.code || err instanceof SyntaxError || err instanceof TypeError ? '无法读写模型设置' : err.message
          res.end(JSON.stringify({ok:false,error}))
        }
      },
    })
  }
}
