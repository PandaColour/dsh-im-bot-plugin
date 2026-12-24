import fs from 'node:fs'
import path from 'node:path'
import { createHash, randomUUID } from 'node:crypto'
import { parse, stringify } from 'yaml'

export const readTools = ['read', 'read_image', 'glob', 'grep']
export const fileTools = [...readTools, 'write', 'edit', 'str_replace_editor', 'apply_patch']
export const nativeDelegation = ['subagent', 'subagent_fork', 'list_subagent_models', 'list_agents',
  'send_message', 'wait_agent', 'close_agent', 'resume_agent', 'interrupt_agent', 'spawn_agent', 'workflow']
const reserved = /^(?:branch_|expert_|subagent|spawn|fork|schedule|terminal|agent_|delegate|run_code|bash|pwsh|shell|skill|session_|cua_|plugin_|cordis_|job_|workflow)/i
const idPattern = /^[a-z][a-z0-9_-]{0,47}$/
const object = value => !!value && Object.getPrototypeOf(value) === Object.prototype
const string = (v, max = 256) => typeof v === 'string' && !!v.trim() && v.length <= max
const array = value => Array.isArray(value) && value.length <= 256 && value.every(x => string(x))
export const digest = value => createHash('sha256').update(JSON.stringify(value)).digest('hex')
const modelKey = m => digest([m.provider, m.model]).slice(0, 16)

function check(ok, reason) {
  if (!ok) throw new Error(reason)
}

function validate(id, spec) {
  check(idPattern.test(id) && !Object.hasOwn(Object.prototype, id) && object(spec), '专家 ID 或格式无效')
  check(string(spec.name, 64) && string(spec.description, 800), '需要专家名称和职责说明')
  check(spec.enabled === undefined || typeof spec.enabled === 'boolean', 'enabled 应为布尔值')
  check(spec.fallback === undefined || typeof spec.fallback === 'boolean', 'fallback 应为布尔值')
  check(spec.instructions === undefined || string(spec.instructions, 16000), '专家指令无效')
  check(spec.skill === undefined || spec.skill === 'subagents/' + id + '/SKILL.md', '专家指令文件路径无效')
  const { access = {}, tools = readTools, model = 'inherit', keywords = [] } = spec
  check(object(access) && array(access.groups ?? []) && array(access.users ?? [])
    && (access.owner === undefined || typeof access.owner === 'boolean'), '授权列表无效')
  check(array(keywords) && array(tools) && tools.every(name => /^[\w.-]+$/.test(name)
    && !reserved.test(name) && !nativeDelegation.includes(name)), '触发词或工具名无效，不能授予委派、会话控制、脚本或管理工具')
  check(model === 'inherit' || (object(model) && string(model.provider) && string(model.model)
    && (model.reasoningEffort === undefined || string(model.reasoningEffort))), '模型配置无效')
}

function readFile(file) {
  const info = fs.lstatSync(file, { throwIfNoEntry: false })
  if (!info) return
  check(info.isFile() && info.size <= 512 * 1024, '配置必须是普通文件且不超过 512 KB')
  return fs.readFileSync(file, 'utf8')
}

export class ExpertRegistry {
  constructor(dir, channel, models) {
    this.dir = dir
    this.channel = channel
    this.models = models
    this.file = path.join(dir, 'subagents.yaml')
    this.tail = Promise.resolve()
  }

  get account() {
    const c = this.channel
    return digest([c.id, c.profile, c.appId, c.clientId, c.robotCode, c.corpId, c.agentId])
  }

  isOwner(c) {
    return c?.kind === 'private' && c.principal?.isOwner === true && this.channel.owners?.has(c.principal.id)
  }

  read() {
    check(fs.lstatSync(this.dir).isDirectory(), '专家目录无效')
    const raw = readFile(this.file)
    if (raw == null) return {}
    const data = parse(raw, { maxAliasCount: 0, prettyErrors: false })
    check(object(data) && object(data.subagents), '请检查 subagents.yaml')
    check(data.account === this.account, '专家配置未绑定当前机器人，请核实后重新绑定')
    for (const [id, spec] of Object.entries(data.subagents)) validate(id, spec)
    return data.subagents
  }

  list(c) {
    try {
      const result = []
      for (const [id, spec] of Object.entries(this.read())) {
        if (spec.enabled === false) continue
        const access = spec.access || {}
        const allowed = c.kind === 'group' ? access.groups?.includes(c.conversationId)
          : this.isOwner(c) ? access.owner !== false : access.users?.includes(c.principal.id)
        if (!allowed) continue
        let instructions = spec.instructions || ''
        if (spec.skill) {
          try {
            const root = path.join(this.dir, 'subagents')
            if (!fs.lstatSync(root).isDirectory() || !fs.lstatSync(path.join(root, id)).isDirectory()) continue
            const skill = readFile(path.join(this.dir, spec.skill))
            if (!string(skill, 32000)) continue
            instructions += '\n' + skill
          } catch { continue }
        }
        result.push({ tools: readTools, keywords: [], model: 'inherit', ...spec, id, instructions })
      }
      return result
    } catch { return [] } // Broken or cross-account configuration grants no access.
  }

  manage(c, args) {
    const next = this.tail.then(() => this.update(c, args))
    this.tail = next.catch(() => {})
    return next
  }

  async update(c, args) {
    check(this.isOwner(c), '仅允许当前 Owner 私聊管理专家')
    const account = this.account
    const entries = this.read()
    const { action, id } = args
    if (action === 'list') return { file: this.file, subagents: entries }
    if (action === 'models') return (await this.models.catalog()).models.map(m => ({ ...m, key: modelKey(m) }))
    check(string(id) && idPattern.test(id) && !Object.hasOwn(Object.prototype, id), '专家 ID 无效')
    const old = entries[id]
    if (action !== 'save') check(old, '专家不存在')
    if (action === 'remove') delete entries[id]
    else if (action === 'enable' || action === 'disable') old.enabled = action === 'enable'
    else {
      check(action === 'save', '未知的专家操作')
      const spec = { ...old, access: { ...old?.access } }
      for (const key of ['name','description','instructions','enabled','keywords','tools','fallback']) {
        if (Object.hasOwn(args, key)) spec[key] = args[key]
      }
      for (const key of ['groups','users','owner']) if (Object.hasOwn(args, key)) spec.access[key] = args[key]
      if (args.useSkill === true) spec.skill = 'subagents/' + id + '/SKILL.md'
      if (args.useSkill === false) delete spec.skill
      if (args.model === 'inherit') spec.model = 'inherit'
      else if (args.model || args.reasoningEffort) {
        const model = args.model || (old?.model?.model && modelKey(old.model))
        check(model, '请先指定专家模型')
        const choices = (await this.models.catalog()).models.filter(m => modelKey(m) === model || m.model === model || m.name === model)
        check(choices.length === 1, '请从 Web 模型目录中选择唯一模型')
        const match = choices[0]
        const effort = args.reasoningEffort
        check(!effort || match.efforts.some(e => e.id === effort), '该模型不支持此思考强度')
        spec.model = { provider: match.provider, model: match.model, ...(effort ? { reasoningEffort: effort } : {}) }
      }
      validate(id, spec)
      entries[id] = spec
    }
    check(this.isOwner(c) && account === this.account, 'Owner 或机器人已更改')
    const yaml = stringify({ account, subagents: entries }, { aliasDuplicateObjects: false })
    check(Buffer.byteLength(yaml) <= 512 * 1024, '专家配置过大')
    const tmp = this.file + '.' + randomUUID()
    fs.writeFileSync(tmp, yaml, { mode: 0o600, flag: 'wx' })
    try { fs.renameSync(tmp, this.file) } finally { fs.rmSync(tmp, { force: true }) }
    return { ok: true, id, action, enabled: entries[id] && entries[id].enabled !== false }
  }
}
