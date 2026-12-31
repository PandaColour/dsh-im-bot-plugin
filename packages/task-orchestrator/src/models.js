import { MainAgents } from './main-agents.js'
import { ModelRoutes } from './model-routes.js'
import fs from 'node:fs'
import path from 'node:path'
import { writeJson } from './admin.js'

const scopes = ['default', 'lark', 'wecom', 'qq', 'dingtalk']

// Project only the fields the picker needs. Provider adapters and credentials stay in DSH.
function selection(value) {
  const { provider, model, reasoningEffort } = value || {}
  if (!provider || !model) return undefined
  return { provider, model, ...(reasoningEffort == null ? {} : { reasoningEffort }) }
}

export class ImModels {
  constructor(ctx, root) {
    this.ctx = ctx
    this.main = new MainAgents(this, root)
    this.routes = new ModelRoutes(ctx)
    this.file = path.join(root, 'models.json')
    this.overrides = fs.existsSync(this.file) ? JSON.parse(fs.readFileSync(this.file, 'utf8')) : {}
  }

  current(channel, kind, conversation) {
    const base = selection(this.overrides[channel] ?? this.overrides.default
      ?? this.ctx.get('agentDefaultModel')?.currentSelection())
    return kind ? this.main.resolve(channel, kind, base, conversation) : base
  }

  async catalog() {
    const controller = this.ctx.get('modelController')
    if (!controller) throw new Error('Web 模型目录尚未就绪')
    const catalog = await controller.catalog()
    const models = catalog.groups.flatMap(group => group.models.map(model => {
      const reasoning = model.reasoning
      const hideOff = ['deepseek-account', 'deepseek-official'].includes(group.id)
      return {
        provider: group.id, source: group.name, model: model.id, name: model.name,
        defaultEffort: reasoning?.defaultEffort,
        efforts: (reasoning?.efforts || [])
          .filter(level => !hideOff || level.id !== 'off' || level.id === reasoning.defaultEffort)
          .map(({ id, name }) => ({ id, name })),
      }
    }))
    return { models, web: selection(catalog.default), failures: catalog.failures?.length || 0 }
  }

  async save(scope, value, catalog) {
    if (!scopes.includes(scope)) throw new Error('无效的机器人')
    const route = selection(value)
    if (value !== null) {
      const entry = catalog.models.find(m => m.provider === route?.provider && m.model === route?.model)
      if (!entry) throw new Error('当前 Web 未提供该模型，请刷新模型列表')
      if (route.reasoningEffort !== undefined && !entry.efforts.some(e => e.id === route.reasoningEffort)) {
        throw new Error('该模型不支持所选思考强度')
      }
      await this.ctx.get('llm').resolveCallConfig(route)
    }
    const next = { ...this.overrides }
    if (route) next[scope] = route
    else delete next[scope]
    writeJson(this.file, next)
    this.overrides = next
  }

  register(server) {
    return server.register({
      kind: 'exact', path: '/api/im-bot/models', auth: 'required',
      handler: async (req, res) => {
        res.setHeader('content-type', 'application/json')
        res.setHeader('cache-control', 'no-store')
        try {
          const catalog = await this.catalog()
          if (req.method === 'POST') {
            const chunks = []
            let size = 0
            for await (const chunk of req) {
              if ((size += chunk.length) > 4096) throw new Error('选择内容过长')
              chunks.push(chunk)
            }
            const body = JSON.parse(Buffer.concat(chunks).toString())
            await this.save(body.scope, body.selection, catalog)
          } else if (req.method !== 'GET') {
            res.writeHead(405)
            return res.end()
          }
          res.end(JSON.stringify({ ok: true, ...catalog, overrides: this.overrides }))
        } catch (error) {
          res.statusCode = 400
          res.end(JSON.stringify({ ok: false, error: error.message }))
        }
      },
    })
  }
}
