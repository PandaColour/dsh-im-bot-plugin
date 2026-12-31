import fs from 'node:fs'
import path from 'node:path'
import { describeModel, digest, modelKey, parseBackups, parseRoute } from './model-routes.js'
import { readFile, readSkill, commitExpertFiles, validId } from './expert-files.js'
import { nativeDelegation } from './native-delegation.js'
import { parse, stringify } from 'yaml'

export const readTools = ['read', 'read_image', 'glob', 'grep']
export const fileTools = [...readTools, 'write', 'edit', 'str_replace_editor', 'apply_patch']
const reserved = /^(?:lark_context_|lark_recent_|main_agent_|branch_|expert_|subagent|spawn|fork|schedule|terminal|agent_|delegate|run_code|bash|pwsh|shell|skill|session_|cua_|plugin_|cordis_|job_|workflow)/i
const object = value => !!value && Object.getPrototypeOf(value) === Object.prototype
const string = (v, max = 256) => typeof v === 'string' && !!v.trim() && v.length <= max
const array = value => Array.isArray(value) && value.length <= 256 && value.every(x => string(x))
function check(ok, reason) {
  if (!ok) throw new Error(reason)
}

function validate(id, spec) {
  check(validId(id) && object(spec), '专家 ID 或格式无效')
  check(string(spec.name, 64) && string(spec.description, 800), '需要专家名称和职责说明')
  check(spec.enabled === undefined || typeof spec.enabled === 'boolean', 'enabled 应为布尔值')
  check(spec.fallback === undefined ||
    (Array.isArray(spec.fallback) && spec.fallback.every(m => object(m) && string(m.provider) && string(m.model)
      && (m.reasoningEffort === undefined || string(m.reasoningEffort)))), '备用模型列表无效')
  check(spec.instructions === undefined || string(spec.instructions, 16000), '专家指令无效')
  check(spec.skill === undefined || spec.skill === 'subagents/' + id + '/SKILL.md', '专家指令文件路径无效')
  const { access = {}, tools = readTools, model = 'inherit', keywords = [] } = spec
  check(object(access) && array(access.groups ?? []) && array(access.users ?? [])
    && (access.owner === undefined || typeof access.owner === 'boolean'), '授权列表无效')
  check(array(keywords) && array(tools) && tools.every(name => /^[\w.-]+$/.test(name)
    && !reserved.test(name) && !nativeDelegation.includes(name)), '触发词或工具名无效，不能授予委派、会话控制、脚本或管理工具')
  check(spec.reasoningEffort === undefined || (model === 'inherit' && string(spec.reasoningEffort)), '思考强度无效')
  check(model === 'inherit' || (object(model) && string(model.provider) && string(model.model)
    && (model.reasoningEffort === undefined || string(model.reasoningEffort))), '模型配置无效')
}

export class ExpertConflict extends Error {
  constructor() { super('配置已更改，请刷新页面或重新读取专家配置后再保存') }
}

// A single reverse-authorization edit updates the complete target in one YAML publication.
function authorize(entries, { kind, targetId, ids }) {
  check(['owner','users','groups'].includes(kind), '授权类型无效')
  check(kind === 'owner' ? targetId === '' : string(targetId) && targetId === targetId.trim(), '授权对象无效')
  check(Array.isArray(ids) && ids.every(id => validId(id) && Object.hasOwn(entries, id)), '授权专家无效')
  const selected = new Set(ids)
  for (const [id, role] of Object.entries(entries)) {
    const access = role.access ??= {}
    if (kind === 'owner') {
      access.owner = selected.has(id)
    } else {
      const grants = new Set(access[kind] || [])
      if (selected.has(id)) grants.add(targetId)
      else grants.delete(targetId)
      access[kind] = [...grants]
    }
    validate(id, role)
  }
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
    let data
    try { data = parse(raw, { maxAliasCount: 0, prettyErrors: false }) }
    catch { throw new Error('请检查 subagents.yaml 的格式') }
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
            const skill = readSkill(this.dir, id)
            if (!string(skill, 32000)) continue
            instructions += '\n' + skill
          } catch { continue }
        }
        // Unrelated grants must not invalidate active jobs or enter the runtime fingerprint.
        const { access: _access, ...role } = spec
        result.push({ enabled: true, fallback: 'inherit', tools: readTools, keywords: [], model: 'inherit', ...role, id, instructions })
      }
      return result
    } catch { return [] } // Broken or cross-account configuration grants no access.
  }

  snapshot() {
    const entries = this.read()
    // Include skill files even while disabled. An editor might otherwise clobber a manual edit.
    const skills = Object.keys(entries).map(id => {
      try { return digest(readSkill(this.dir, id) ?? null) } catch { return 'unavailable' }
    })
    return { entries, version: digest([this.account, entries, skills]) }
  }

  manage(c, args) {
    return this.#enqueue(args, () => check(this.isOwner(c), '仅允许当前 Owner 私聊管理专家'))
  }

  // Only the authenticated HTTP handler calls this entry. Request data never supplies an actor.
  saveFromWeb(args, checkTarget) {
    if (!string(args.version)) throw new ExpertConflict()
    return this.#enqueue(args, checkTarget)
  }

  #enqueue(args, checkActor) {
    const account = this.account
    const verify = () => {
      checkActor()
      if (account !== this.account) throw new ExpertConflict()
    }
    const next = this.tail.then(() => this.#update(args, verify))
    this.tail = next.catch(() => {})
    return next
  }

  async #update(args, verify) {
    verify()
    if (args.action === 'main') return this.models.main.read(this.channel.id, verify)
    if (args.action === 'save_main') {
      const { action, ...changes } = args
      return this.models.main.save(this.channel.id, changes, verify)
    }
    const { entries, version } = this.snapshot()
    const { action, id, skillText } = args
    if (action === 'list') return { file: this.file, subagents: entries, version }
    if (action === 'models') return (await this.models.catalog()).models.map(m => ({ ...m, key: modelKey(m) }))
    if (args.version !== undefined && args.version !== version) throw new ExpertConflict()
    if (action !== 'save') check(skillText === undefined, '只有保存时可以修改指令文件')
    if (action === 'authorize') authorize(entries, args)
    else {
      check(validId(id), '专家 ID 无效')
      const old = entries[id]
      if (action !== 'save' || args.create === false) check(old, '专家不存在')
      if (action === 'skill') return { version, skillText: readSkill(this.dir, id) ?? '' }
      if (action === 'remove') delete entries[id]
      else if (action === 'enable' || action === 'disable') old.enabled = action === 'enable'
      else {
        check(action === 'save', '未知的专家操作')
        if (args.create) check(!old, '专家 ID 已存在')
        const spec = { ...old, access: { ...old?.access } }
        for (const key of ['name','description','instructions','enabled','keywords','tools']) {
          if (Object.hasOwn(args, key)) spec[key] = args[key]
        }
        if (spec.instructions === '') delete spec.instructions
        for (const key of ['groups','users','owner']) if (Object.hasOwn(args, key)) spec.access[key] = args[key]
        check(args.useSkill === undefined || typeof args.useSkill === 'boolean', '指令文件设置无效')
        if (args.useSkill === true) spec.skill = 'subagents/' + id + '/SKILL.md'
        if (args.useSkill === false) delete spec.skill
        if (args.fallback === 'inherit') delete spec.fallback
        else if (args.fallback !== undefined) {
          spec.fallback = parseBackups(args.fallback, (await this.models.catalog()).models)
        }
        await this.#applyModel(spec, args)
        if (skillText !== undefined) {
          check(string(skillText, 32000), 'SKILL.md 需要 1 到 32000 个字符')
          const current = readSkill(this.dir, id)
          check(old || current === undefined, '此 ID 已有保留的 SKILL.md，请先创建专家再编辑文件')
        }
        validate(id, spec)
        entries[id] = spec
      }
    }
    verify()
    if (version !== this.snapshot().version) throw new ExpertConflict()
    const yaml = stringify({ account: this.account, subagents: entries }, { aliasDuplicateObjects: false })
    check(Buffer.byteLength(yaml) <= 512 * 1024, '专家配置过大')
    commitExpertFiles(this.file, yaml, id, skillText)
    return { ok: true, id, action, enabled: entries[id] && entries[id].enabled !== false, version: this.snapshot().version }
  }

  // A fixed effort can be used with any inherited main model. The expert
  // editor needs the distinct choices, never the IDs of their recipients.
  mainModels(web) {
    const id=this.channel.id
    const primary=Object.fromEntries(['owner','other','group'].map(kind=>
      [kind,describeModel(this.models.current(id,kind) ?? web)]))
    const distinct=new Map()
    for (const section of ['users','groups']) {
      for (const route of Object.values(this.models.main.targets(id,section))) {
        if (!route?.provider || !route.model) continue
        const choice=describeModel(route)
        distinct.set(JSON.stringify(choice),choice)
      }
    }
    return {primary,targetModels:[...distinct.values()]}
  }

  async #applyModel(spec, args) {
    if (args.model === undefined && args.reasoningEffort === undefined) return
    const old = spec.model ?? 'inherit'
    const model = args.model ?? (old === 'inherit' ? old : modelKey(old))
    const effort = args.reasoningEffort ?? ''
    check(string(model) && typeof effort === 'string', '模型或思考强度无效')
    delete spec.reasoningEffort
    if (model === 'inherit') {
      spec.model = 'inherit'
      if (!effort) return
      const { models, web } = await this.models.catalog()
      const {primary,targetModels}=this.mainModels(web)
      const available = [...Object.values(primary), ...targetModels].some(main =>
        models.find(m => modelKey(m) === main.model)?.efforts?.some(e => e.id === effort))
      check(available, '当前主模型不支持此思考强度')
      spec.reasoningEffort = effort
      return
    }
    spec.model = parseRoute({model, reasoningEffort:effort}, (await this.models.catalog()).models)
  }
}
