import { ExpertConflict, modelKey, readTools } from './experts.js'
import { describeModel, publicModel } from './model-routes.js'
import { readSkill, validId } from './expert-files.js'

const platforms = ['lark','wecom','dingtalk','qq']
const edits = ['id','create','name','description','instructions','keywords','enabled','owner','users','groups',
  'tools','model','reasoningEffort','fallback','useSkill','skillText']
const actions = {
  save: edits, enable: ['id'], disable: ['id'], remove: ['id'],
  authorize: ['kind','targetId','ids','thread'],
}

function requireValue(condition, message, status = 400) {
  if (!condition) throw Object.assign(new Error(message), { status })
}

function bound(hub, id) {
  const item = hub.channels.get(id)
  const c = item?.channel
  if (!item?.registry || !c || c.id !== id) return
  const key = { lark:c.profile, qq:c.appId, wecom:c.corpId && c.agentId, dingtalk:c.clientId }[id]
  if (key) return item.registry
}

function summary(hub) {
  const counts = {}
  for (const id of platforms) {
    try { counts[id] = Object.keys(bound(hub, id)?.read() || {}).length }
    catch { counts[id] = null } // One broken bot should not hide the others.
  }
  return { counts }
}

function resolveTarget(hub, channel, thread) {
  requireValue(typeof thread === 'string' && /^[a-f0-9]{64}$/.test(thread), '会话标识无效')
  const [target] = hub.history.expertTargets(channel, thread)
  requireValue(target, '会话不存在或机器人已更换，请刷新', 404)
  return target
}

function describe(id, role) {
  const { model = 'inherit', access = {} } = role
  return {
    id, name:role.name, description:role.description, enabled:role.enabled !== false,
    instructions:role.instructions || '', useSkill:Boolean(role.skill),
    owner:access.owner !== false, users:access.users || [], groups:access.groups || [],
    tools:role.tools ?? readTools, keywords:role.keywords || [],
    fallback:Array.isArray(role.fallback) ? role.fallback.map(describeModel) : role.fallback ?? 'inherit',
    model:model === 'inherit' ? model : modelKey(model), modelName:model.model || '',
    reasoningEffort:model.reasoningEffort ?? role.reasoningEffort ?? '',
  }
}

async function readAdmin(hub, registry, params) {
  const { channel, account } = registry
  if (params.has('id')) {
    const id = params.get('id')
    const { version, entries } = registry.snapshot()
    requireValue(validId(id) && Object.hasOwn(entries,id), '专家不存在', 404)
    try { return { version, skillText:readSkill(registry.dir,id) ?? '' } }
    catch { return { version, skillText:'', skillError:'无法安全读取 SKILL.md，请检查文件类型、大小及路径' } }
  }
  let models = [], web, modelError
  try {
    const catalog = await registry.models.catalog()
    web = catalog.web
    models = catalog.models.map(publicModel)
  } catch { modelError = '模型目录暂不可用，仍可编辑其他设置' }
  if (registry.account !== account || bound(hub,channel.id) !== registry) throw new ExpertConflict()
  const { version, entries } = registry.snapshot()
  const main = registry.models.current(channel.id) ?? web
  const target = params.has('thread') ? resolveTarget(hub,channel,params.get('thread')) : undefined
  return {
    configured:true, version, experts:Object.entries(entries).map(([id,role]) => describe(id,role)),
    primary:Object.fromEntries(['owner','other','group'].map(kind=>[kind,
      describeModel(registry.models.current(channel.id,kind) ?? web)])),
    fallback:(registry.models.main?.fallback(channel.id) || []).map(describeModel),
    models, modelError, currentModel:main ? modelKey(main) : '', currentEffort:main?.reasoningEffort || '',
    targets:hub.history.expertTargets(channel), target,
  }
}

async function readMutation(req) {
  requireValue(/^application\/json(?:;|$)/i.test(req.headers?.['content-type'] || ''), '需要 JSON', 415)
  const chunks = []
  let size = 0
  for await (const chunk of req) {
    size += chunk.length
    requireValue(size <= 512 * 1024, '请求过大', 413)
    chunks.push(chunk)
  }
  const body = JSON.parse(Buffer.concat(chunks).toString('utf8'))
  requireValue(typeof body?.action === 'string' && Object.hasOwn(actions,body.action), '未知的操作')
  const fields = ['version','action', ...actions[body.action]]
  requireValue(Object.keys(body).every(key => fields.includes(key)), '存在无效的参数')
  if (body.action === 'save') requireValue(typeof body.create === 'boolean', '请指定新建或编辑')
  return body
}

export function registerExpertAdmin(server, hub) {
  return server.register({
    kind:'exact', path:'/api/im-bot/experts', auth:'required',
    handler: async (req,res) => {
      res.setHeader('content-type','application/json; charset=utf-8')
      res.setHeader('cache-control','private, no-store')
      const send = data => res.end(JSON.stringify({ ok:true, ...data }))
      try {
        const params = new URL(req.url,'http://localhost').searchParams
        requireValue(['GET','POST'].includes(req.method), '仅支持 GET 和 POST', 405)
        if (!params.has('channel') && req.method === 'GET') return send(summary(hub))
        const id = params.get('channel')
        requireValue(platforms.includes(id), '无效的机器人')
        const registry = bound(hub,id)
        if (req.method === 'GET') {
          if (!registry) return send({ configured:false, experts:[], targets:[], models:[] })
          return send(await readAdmin(hub,registry,params))
        }
        requireValue(registry, '请先配置机器人', 409)
        const args = await readMutation(req)
        const result = await registry.saveFromWeb(args, () => {
          if (bound(hub,id) !== registry) throw new ExpertConflict()
          if (args.thread !== undefined) {
            const target = resolveTarget(hub,registry.channel,args.thread)
            requireValue(target.kind === args.kind && target.id === args.targetId, '会话授权对象不匹配')
          }
        })
        return send({ version:result.version })
      } catch (err) {
        res.statusCode = err instanceof ExpertConflict ? 409 : err.status || 400
        const error = err instanceof SyntaxError ? '请求格式无效'
          : err.code || err instanceof TypeError ? '无法读写专家配置，请检查配置和文件权限' : err.message
        res.end(JSON.stringify({ ok:false, error }))
      }
    },
  })
}
