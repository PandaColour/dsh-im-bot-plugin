import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import { ExpertRegistry } from '../src/experts.js'
import { modelKey, ModelRoutes } from '../src/model-routes.js'

const owner = { kind: 'private', conversationId: 'dm', principal: { id: 'admin', isOwner: true } }
const group = { kind: 'group', conversationId: 'team', principal: { id: 'admin', isOwner: true } }
const other = { kind: 'private', conversationId: 'user', principal: { id: 'user', isOwner: false } }
const config = { action: 'save', id: 'audit', name: '审查', description: '检查报表', instructions: '提供证据' }
const primary = { provider: 'p', model: 'm', name: '演示', efforts: [{ id: 'high' }] }
const primaryKey = modelKey(primary)

function fixture(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'experts-'))
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }))
  const channel = { id: 'lark', profile: 'bot', owners: new Set(['admin']) }
  const models = { main: { fallback: () => [], targets: () => ({}) }, async catalog() { return { models: [primary] } } }
  const registry = new ExpertRegistry(dir, channel, models)
  return { dir, registry, channel }
}

test('only the live owner DM can manage, default empty and grants are reloaded per message', async t => {
  const { registry, channel } = fixture(t)
  assert.equal(registry.list(owner).length, 0)
  for (const actor of [group, other, { ...other, principal: { id: 'user', isOwner: true } }]) {
    await assert.rejects(registry.manage(actor, config), /Owner/)
  }
  await registry.manage(owner, config)
  assert.equal(registry.list(owner)[0].id, 'audit')
  assert.deepEqual(registry.list(group), [])
  assert.deepEqual(registry.list(other), [])
  await registry.manage(owner, { action: 'save', id: 'audit', groups: ['team'], users: ['user'], keywords: ['查月报'] })
  assert.equal(registry.list(group)[0].instructions, config.instructions)
  assert.equal(registry.list(other)[0].name, '审查')
  assert.deepEqual(registry.list({ ...group, conversationId: 'alien' }), [])
  await registry.manage(owner, { action: 'disable', id: 'audit' })
  assert.deepEqual(registry.list(other), [])
  await registry.manage(owner, { action: 'enable', id: 'audit' })
  channel.profile = 'new'
  assert.deepEqual(registry.list(group), [])
  channel.profile = 'bot'
  await registry.manage(owner, { action: 'remove', id: 'audit' })
  assert.deepEqual(registry.list(owner), [])
  channel.owners.clear()
  await assert.rejects(registry.manage(owner, config), /Owner/)
})

test('expert validation preserves previous data, uses Web catalog, rejects malformed or linked files', async t => {
  const { registry, dir } = fixture(t)
  await registry.manage(owner, { ...config, model: primaryKey, reasoningEffort: 'high' })
  assert.deepEqual(registry.list(owner)[0].model, { provider: 'p', model: 'm', reasoningEffort: 'high' })
  for (const patch of [{ id: '../bad' }, { id: '__proto__' }, { model: 'missing' }, { model: primary.model },
    { model: primary.name }, { fallback:true }, { fallback:false },
    { tools: ['expert_manage'] }, { tools: ['delegate'] }, { tools: ['send_message'] }, { groups: 'team' }, { reasoningEffort: 'fake' }]) {
    await assert.rejects(registry.manage(owner, { ...config, ...patch }))
  }
  assert.equal(registry.list(owner).length, 1)
  const file = path.join(dir, 'subagents.yaml')
  fs.writeFileSync(file, 'subagents: [')
  assert.deepEqual(registry.list(owner), [])
  await assert.rejects(registry.manage(owner, config))
  fs.unlinkSync(file)
  fs.writeFileSync(path.join(dir, 'secret'), 'subagents: {}')
  fs.symlinkSync(path.join(dir, 'secret'), file)
  await assert.rejects(registry.manage(owner, config))
  assert.equal(fs.readFileSync(path.join(dir, 'secret'), 'utf8'), 'subagents: {}')
})

test('only an ordered list can override shared backups in the expert file', async t => {
  const {registry} = fixture(t)
  await registry.manage(owner, config)
  const subagents = registry.read()
  for (const fallback of [false,true]) {
    subagents.audit.fallback = fallback
    fs.writeFileSync(registry.file, JSON.stringify({account:registry.account,subagents}))
    assert.throws(() => registry.read(), /备用模型列表无效/)
    assert.deepEqual(registry.list(owner), [])
  }
})

import { ExpertRuntime } from '../src/expert-runtime.js'
import { MemoryStore } from '../src/store.js'

function runtimeFixture(t) {
  const { registry, dir, channel } = fixture(t)
  const store = new MemoryStore()
  const hub = { store, channels: new Map([['lark', { channel, registry }]]) }
  const events = {}, calls = [], interrupts = [], guards = new Map()
  const parent = { id: 'A', ctx: { tools: { getAll: () => ['read','write','query_database','delegate'].map(name => ({ name })) } } }
  const subagents = {
    resolveMaxDepth: () => 1,
    interrupt(id) { interrupts.push(id); calls.find(c => c.childId === id)?.done.resolve({ stopReason: 'aborted' }) },
    async startActivation(spec) {
      const done = Promise.withResolvers()
      calls.push({ ...spec, done })
      const child = { id: spec.childId, session: { header: { parentSession: spec.parent.id, origin: 'subagent' } },
        ctx: { on() {}, tools: { getAll: parent.ctx.tools.getAll, restrict() {}, setRoot() {}, guard(fn) { guards.set(spec.childId, fn) } } } }
      const call = calls.at(-1)
      call.child = child
      call.selected = []
      call.followups = []
      child.model = {
        current: () => call.selected.at(-1) ?? spec.agentOptions ?? spec.parent.model?.current(),
        select: route => call.selected.push(route),
      }
      child.followup = m => call.followups.push(m)
      events['agent/created']({ agent: child })
      return { result: done.promise }
    },
    async sendMessage(agent, id) {
      calls.push({ parent: agent, childId: id, resumed: true })
      events['subagent/end']({ id, stopReason: 'completed', lastAssistantMessage: [{ type: 'text', text: '接续' }] })
    },
  }
  const ctx = { get: name => name === 'subagents' ? subagents : undefined, on(key, fn) { events[key] = fn } }
  registry.models.routes = new ModelRoutes(ctx)
  const service = new ExpertRuntime(ctx, hub)
  let number = 0
  function job(actor = owner, agent = parent) {
    const conversation = { ...actor, channelId: 'lark', key: 'lark:' + actor.conversationId }
    const task = { id: 'task' + ++number, messageId: 'm' + number, status: 'running', sessionId: agent.id, workspace: dir,
      conversation, conversationKey: conversation.key, createdAt: new Date().toISOString() }
    service.bind(task, agent.id)
    store.setTask(task.id, task)
    return task
  }
  const done = (i, text = '报告') => calls[i].done.resolve({ stopReason: 'completed', output: [{ type: 'text', text }] })
  return { service, job, calls, done, parent, registry, events, interrupts, guards, dir, hub, subagents }
}

test('parallel delegation restricts children, aggregates real receipts and deduplicates across turns', async t => {
  const { service, job, calls, done, parent, registry, guards, dir } = runtimeFixture(t)
  await registry.manage(owner, { ...config, tools: ['read','write'] })
  await registry.manage(owner, { ...config, id: 'second' })
  const task = job()
  const items = [{ id: 'audit', task: '检查', readOnly: true }, { id: 'second', task: '分析' }]
  const first = service.delegate(task, parent, items)
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(calls.length, 2)
  const guard = guards.get(calls[0].childId)
  assert.ok(guard({ name: 'write', arguments: { file_path: 'a' } }))
  assert.ok(guard({ name: 'read', arguments: { file_path: '../a' } }))
  fs.symlinkSync(os.tmpdir(), path.join(dir, 'linked'))
  assert.ok(guard({ name: 'read', arguments: { file_path: 'linked/missing/a' } }))
  assert.equal(guard({ name: 'read', arguments: { file_path: 'a' } }), undefined)
  assert.ok(guard({ name: 'delegate' }))
  done(0); done(1, '')
  const reports = await first
  assert.deepEqual(reports.map(x => x.status), ['completed','blocked'])
  assert.deepEqual(await service.delegate(task, parent, items), reports)
  assert.equal(calls.length, 2)
  assert.equal(calls[0].delivery, 'caller')
})

test('resumption belongs to sender and parent, branch handoff uses summary only', async t => {
  const { service, job, calls, done, parent, registry } = runtimeFixture(t)
  await registry.manage(owner, { ...config, groups: ['team'] })
  const items = [{ id: 'audit', task: '继续', resume: true }]
  const run = async (actor, agent, n) => {
    const pending = service.delegate(job(actor, agent), agent, items)
    await new Promise(resolve => setImmediate(resolve))
    if (!calls[n]?.resumed) done(n)
    return pending
  }
  await run(group, parent, 0)
  await run(group, parent, 1)
  assert.equal(calls[1].childId, calls[0].childId)
  const next = { ...parent, id: 'B' }
  await run(group, next, 2)
  assert.notEqual(calls[2].childId, calls[0].childId)
  assert.match(JSON.stringify(calls[2].prompt), /接续/)
  await run({ ...group, principal: { id: 'someone' } }, next, 3)
  assert.doesNotMatch(JSON.stringify(calls[3].prompt), /接续/)
  assert.ok(!calls[3].resumed)
})

test('expert cancellation and write exclusion follow the job, never a new foreground session', async t => {
  const { service, job, calls, parent, registry, interrupts } = runtimeFixture(t)
  await registry.manage(owner, { ...config, tools: ['write'] })
  const task = job()
  const items = [{ id: 'audit', task: '更新' }]
  const first = service.delegate(task, parent, items)
  await new Promise(resolve => setImmediate(resolve))
  const next = { ...parent, id: 'B' }
  assert.equal((await service.delegate(job(owner, next), next, items))[0].status, 'blocked')
  service.cancel(task)
  assert.equal((await first)[0].status, 'cancelled')
  assert.deepEqual(interrupts, [calls[0].childId])
  assert.equal(calls.length, 1)
})

test('only IM actors see tools, explicit routing and hot disable apply to existing agents', async t => {
  const { service, job, registry, parent, events, calls, done } = runtimeFixture(t)
  const tools = new Map()
  parent.ctx.tools.register = tool => {
    tools.set(tool.name, tool)
    return () => tools.delete(tool.name)
  }
  let mask, guard, section
  parent.ctx.tools.restrict = ({ deny }) => { mask = deny }
  parent.ctx.tools.guard = fn => { guard = fn }
  parent.ctx.systemPrompt = { section(s) { section = s } }
  const task = job()
  service.mount(parent, task)
  assert.ok(mask.includes('subagent'))
  assert.ok(guard({ name: 'send_message' }))
  assert.equal(guard({ name: 'delegate' }), undefined)
  assert.ok(tools.has('expert_manage'))
  assert.ok(tools.has('delegate'))
  assert.match(section.text(), /@general/)
  const manage = tools.get('expert_manage')
  assert.deepEqual(manage.parameters.properties.fallback.anyOf.map(option=>option.type), ['array','string'])
  await manage.execute({ ...config, groups: ['team'], keywords: ['查月报'] }, { agent: parent })
  const { version } = await manage.execute({ action:'list' }, { agent:parent })
  await registry.saveFromWeb({ version, action:'save', id:'audit', instructions:'Web 新指令' }, () => {})
  await assert.rejects(manage.execute({ action:'skill',id:'audit' }, { agent:parent }), /重新读取/)
  await assert.rejects(manage.execute(config, { agent:parent }), /重新读取/)
  await manage.execute({action:'list'}, {agent:parent})
  assert.equal((await manage.execute({action:'skill', id:'audit'}, {agent:parent})).skillText, '')
  const next = job(group)
  next.command = '查月报'
  service.mount(parent, next)
  assert.ok(!tools.has('expert_manage'))
  assert.ok(tools.has('delegate'))
  assert.match(section.text(), /audit/)
  await assert.rejects(manage.execute({ action: 'remove', id: 'audit' }, { agent: parent }))
  const info = { agent: parent, signal: new AbortController().signal }
  const enter = () => ({ kind: 'enter', messages: [{ source: { kind: 'user' }, content: [] }] })
  const pending = events['agent/pre-step'](info, enter)
  await new Promise(resolve => setImmediate(resolve))
  done(0)
  assert.match(JSON.stringify(await pending), /报告/)
  await events['agent/pre-step'](info, enter)
  assert.equal(calls.length, 1)
  await registry.manage(owner, { action: 'disable', id: 'audit' })
  service.mount(parent, job(group))
  assert.ok(tools.has('delegate'))
  assert.match(section.text(), /@general/)
  assert.doesNotMatch(section.text(), /audit/)
})

test('multiple writers in one job queue, revoke takes effect before another tool call or queued activation', async t => {
  const { service, job, calls, done, parent, registry, guards } = runtimeFixture(t)
  for (const id of ['audit', 'other']) await registry.manage(owner, { ...config, id, tools: ['write'] })
  const pending = service.delegate(job(), parent, ['audit','other'].map(id => ({ id, task: '更新' })))
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(calls.length, 1)
  const guard = guards.get(calls[0].childId)
  const write = { name: 'write', arguments: { file_path: 'report' } }
  assert.equal(guard(write), undefined)
  for (const id of ['audit', 'other']) await registry.manage(owner, { action: 'disable', id })
  assert.ok(guard(write))
  done(0)
  assert.equal((await pending)[1].status, 'blocked')
  assert.equal(calls.length, 1)
})

async function failModel(events, call, failure, options = {}) {
  const agent = call.child
  const signal = new AbortController().signal
  await events['agent/request-finish']({agent, signal, config:agent.model.current(),
    reason:{kind:'error',failure}}, () => options.action)
  options.beforeIdle?.()
  events['agent/error']?.({agent, error:{failure}})
  events['agent/status']?.({agent, status:'idle'})
}

test('same child recovers after file writes, suppresses duplicates and keeps subsequent tasks on primary', async t => {
  const { service, job, calls, done, parent, registry, events, guards } = runtimeFixture(t)
  const backup = {provider:'backup', model:'backup-model'}
  registry.models.catalog = async () => ({models:[primary,backup]})
  await registry.manage(owner, { ...config, tools: ['write'], model: primaryKey, fallback: [{model:modelKey(backup)}] })
  const task = job()
  const pending = service.delegate(task, parent, [{ id: 'audit', task: '原始任务' }])
  await nextTick()
  const call = calls[0]
  const guard = guards.get(call.childId)
  assert.equal(guard({name:'write',arguments:{file_path:'a.txt',content:'same'}}),undefined)
  await failModel(events, call, {code:'SERVER'})
  assert.deepEqual(call.selected,[backup])
  assert.equal(call.followups.length,1)
  assert.doesNotMatch(call.followups[0].content[0].text,/原始任务/)
  assert.match(call.followups[0].content[0].text,/回执/)
  assert.match(guard({name:'write',arguments:{content:'same',file_path:'./a.txt'}}),/重复/)
  assert.equal(guard({name:'write',arguments:{file_path:'b.txt',content:'next'}}),undefined)
  done(0)
  assert.equal((await pending)[0].status, 'completed')
  assert.equal(task.experts.audit.childId,call.childId)
  assert.equal(calls.length,1)
  registry.models.routes.now = () => Date.now() + 31000
  const next = service.delegate(job(), parent, [{ id: 'audit', task: '更新', resume:true }])
  await nextTick()
  assert.equal(calls[1].agentOptions?.model, 'm')
  assert.match(calls[1].prompt[0].text, /之前的结果摘要/)
  done(1)
  await next
})

test('never replays an accepted activation on a failed or uncertain external operation', async t => {
  const {service, job, calls, parent, registry, events, guards} = runtimeFixture(t)
  registry.models.main.fallback = () => [{provider:'q',model:'q'}]
  await registry.manage(owner,{...config,model:primaryKey,tools:['query_database']})
  const pending = service.delegate(job(),parent,[{id:'audit',task:'更新'}])
  await nextTick()
  assert.equal(guards.get(calls[0].childId)({name:'query_database'}),undefined)
  await failModel(events,calls[0],{code:'AUTH'})
  assert.deepEqual(calls[0].followups,[])
  calls[0].done.resolve({stopReason:'error'})
  await nextTick()
  assert.equal(calls.length,1)
  assert.equal((await pending)[0].status,'blocked')
})

test('model keys disambiguate Web models, privileged tools cannot be granted', async t => {
  const { registry } = fixture(t)
  registry.models.catalog = async () => ({ models: ['a', 'b'].map(provider => ({ provider, model: 'm' })) })
  const [a, b] = await registry.manage(owner, { action: 'models' })
  assert.ok(a.key && a.key !== b.key)
  await registry.manage(owner, { ...config, model: b.key })
  assert.equal(registry.list(owner)[0].model.provider, 'b')
  for (const name of ['main_agent_manage','interrupt_agent','cua_run_code','workflow','plugin_manager','list_agents']) {
    await assert.rejects(registry.manage(owner, { ...config, tools: [name] }))
  }
})

test('one unavailable instruction file does not disable other roles or allow links', async t => {
  const { registry, dir } = fixture(t)
  await registry.manage(owner, { ...config, useSkill: true })
  await registry.manage(owner, { ...config, id: 'second' })
  assert.deepEqual(registry.list(owner).map(r => r.id), ['second'])
  const folder = path.join(dir, 'subagents', 'audit')
  fs.mkdirSync(folder, { recursive: true })
  const file = path.join(folder, 'SKILL.md')
  fs.writeFileSync(file, '检查总计')
  assert.match(registry.list(owner)[0].instructions, /检查总计/)
  fs.unlinkSync(file)
  fs.symlinkSync(registry.file, file)
  assert.deepEqual(registry.list(owner).map(r => r.id), ['second'])
  await registry.manage(owner, { action: 'save', id: 'audit', useSkill: false })
  assert.equal(registry.list(owner).length, 2)
})

test('an expert may inherit the main model but override effort, change it and restore inheritance', async t => {
  const { registry, service, parent, calls, done, job } = runtimeFixture(t)
  let model = { provider: 'p', model: 'm', reasoningEffort: 'low' }
  parent.model = { current: () => model }
  registry.models.current = () => model
  await registry.manage(owner, { ...config, model: 'inherit', reasoningEffort: 'high' })
  const run = async (n, options) => {
    const pending = service.delegate(job(), parent, [{ id:'audit', task:'分析', resume:true }])
    await new Promise(resolve => setImmediate(resolve))
    assert.equal(calls[n].resumed, undefined)
    assert.deepEqual(calls[n].agentOptions, options)
    done(n)
    assert.equal((await pending)[0].status, 'completed')
  }
  await run(0, { reasoningEffort:'high' })
  await registry.manage(owner, { action:'save', id:'audit', reasoningEffort:'' })
  await run(1, undefined)
  model = { ...model, reasoningEffort:'high' }
  await run(2, undefined)
  await registry.manage(owner, { ...config, model:primaryKey, reasoningEffort:'high' })
  await run(3, model)
  await assert.rejects(registry.manage(owner, { ...config, model:'inherit', reasoningEffort:'invalid' }), /思考强度/)
})

test('Owner instruction file edits use the same versioned store and are confined to the role', async t => {
  const {registry,dir} = fixture(t)
  await registry.manage(owner, { ...config, useSkill:true, skillText:'核实后输出' })
  const {version} = await registry.manage(owner, {action:'list'})
  assert.ok(version)
  assert.match(registry.list(owner)[0].instructions,/核实后输出/)
  const file = path.join(dir,'subagents/audit/SKILL.md')
  fs.writeFileSync(file, '新版本')
  await assert.rejects(registry.manage(owner, { ...config, version, skillText:'旧版本' }), /刷新|重新读取/)
  assert.equal(fs.readFileSync(file, 'utf8'), '新版本')
  await assert.rejects(registry.manage(owner, { ...config, tools:['bash'], skillText:'无效写入' }))
  assert.equal(fs.readFileSync(file, 'utf8'), '新版本')
  fs.renameSync(path.join(dir, 'subagents/audit'), path.join(dir, 'original'))
  fs.symlinkSync(path.join(dir, 'original'), path.join(dir, 'subagents/audit'))
  await assert.rejects(registry.manage(owner, { ...config, skillText:'禁止' }))
  assert.equal(fs.readFileSync(file, 'utf8'), '新版本')
  assert.deepEqual(registry.list(owner), [])
})

test('editing a different grant keeps current jobs alive, revocation invalidates tool calls', async t => {
  const {registry, service, parent, calls, done, guards, job} = runtimeFixture(t)
  await registry.manage(owner, { ...config, users:['user'] })
  const work = service.delegate(job(other), parent, [{ id:'audit', task:'分析' }])
  await new Promise(resolve => setImmediate(resolve))
  const guard = guards.get(calls[0].childId)
  const read = { name:'read', arguments:{file_path:'input.md'} }
  // The editor sends defaulted fields even if the original Owner command omitted them.
  await registry.saveFromWeb({ ...config, version:registry.snapshot().version, create:false,
    users:['user','someone'], groups:[], owner:true, enabled:true, fallback:'inherit',
    tools:['read','read_image','glob','grep'], keywords:[], useSkill:false }, () => {})
  assert.equal(guard(read), undefined)
  await registry.manage(owner, { ...config, users:[] })
  assert.ok(guard(read))
  done(0)
  assert.equal((await work)[0].status,'blocked')
})

test('creating an expert never replaces a retained skill that appeared during model resolution', async t => {
  const { registry, dir } = fixture(t)
  const file = path.join(dir, 'subagents', 'audit', 'SKILL.md')
  const catalog = registry.models.catalog
  registry.models.catalog = () => {
    fs.mkdirSync(path.dirname(file), { recursive:true })
    fs.writeFileSync(file, '需要保留')
    return catalog()
  }
  await assert.rejects(registry.manage(owner, { ...config, model:primaryKey, useSkill:true, skillText:'新指令' }))
  assert.equal(fs.readFileSync(file,'utf8'), '需要保留')
  assert.deepEqual(registry.read(), {})
})

test('experts share ordered backups and skip routes already exhausted by the current main session',async t=>{
  const {registry,service,job,parent,calls,done,events,hub}=runtimeFixture(t)
  const notices = []
  hub.channels.get('lark').notifyExpertRoute = async (task,text) => notices.push(text)
  const route=(p,effort)=>({provider:p,model:p,...effort&&{reasoningEffort:effort}})
  const main=route('a'), current=route('b','high'), last=route('c','max')
  registry.models.main={fallback:()=>[current,last]}
  registry.models.catalog=async()=>({models:[main,current,last].map(m=>({...m,efforts:[{id:'high'},{id:'max'}]}))})
  parent.model={current:()=>current}
  await registry.manage(owner,config)
  const task=job()
  task._modelPlan={routes:[main,current,last],choice:{index:1,selection:current}}
  const pending=service.delegate(task,parent,[{id:'audit',task:'验证'}])
  const step=()=>new Promise(r=>setImmediate(r))
  await step()
  assert.equal(calls[0].agentOptions,undefined)
  assert.equal(typeof events['agent/request-finish'],'function')
  await failModel(events,calls[0],{code:'AUTH'})
  assert.deepEqual(calls[0].selected,[last])
  done(0)
  assert.equal((await pending)[0].status,'completed')
  assert.equal(task.experts.audit.fallback,true)
  assert.match(notices[0],/专家.*已切换至 c/)
  registry.models.routes.now = () => Date.now() + 301000 // credentials recovered
  const [a,b,c]=await registry.manage(owner,{action:'models'})
  await registry.manage(owner,{...config,model:b.key,fallback:[{model:c.key,reasoningEffort:'max'},{model:a.key}]})
  const second=service.delegate(job(),parent,[{id:'audit',task:'固定相同模型'}])
  await step()
  assert.deepEqual(calls[1].agentOptions,current)
  done(1)
  await second
  await registry.manage(owner,{...config,fallback:[]})
  const stop=service.delegate(job(),parent,[{id:'audit',task:'禁止回退'}])
  await step()
  await events['agent/request-finish']({agent:{id:calls[2].childId},config:{provider:'b'},
    signal:new AbortController().signal,reason:{kind:'error',failure:{code:'SERVER'}}},()=>{})
  calls[2].done.resolve({stopReason:'error'})
  assert.equal((await stop)[0].status,'blocked')
  assert.equal(calls.length,3)
})

test('chat context tools are session-bound, Owner-only for settings and recheck current grants',async t=>{
  const {service,job,registry,parent}=runtimeFixture(t)
  const tools=new Map()
  parent.ctx.tools.register=tool=>{tools.set(tool.name,tool);return ()=>tools.delete(tool.name)}
  parent.ctx.tools.restrict=()=>{}
  parent.ctx.tools.guard=()=>{}
  let prompt
  parent.ctx.systemPrompt={section:s=>{prompt=s}}
  registry.channel.chatContext={
    recent:c=>({chat:c.conversationId}),
    manage:({action},version)=>action==='list'?{version:'v'}:{version},
  }
  service.mount(parent,job())
  const admin=tools.get('lark_context_manage')
  assert.ok(admin)
  assert.match(prompt.text(),/lark_recent_messages/)
  assert.match(prompt.text(),/lark_context_manage/)
  await admin.execute({action:'list'},{agent:parent})
  assert.equal((await admin.execute({action:'set_default',count:5},{agent:parent})).version,'v')
  registry.channel.owners.clear()
  await assert.rejects(admin.execute({action:'set_default',count:6},{agent:parent}))
  service.mount(parent,job(group))
  assert.ok(!tools.has('lark_context_manage'))
  const tool=tools.get('lark_recent_messages')
  assert.ok(tool)
  assert.doesNotMatch(prompt.text(),/lark_context_manage/)
  assert.equal((await tool.execute({chatId:'dm'},{agent:parent})).chat,'team')
  await assert.rejects(tool.execute({},{agent:{id:'foreign'}}))
  service.mount(parent,job(other))
  await assert.rejects(tool.execute({},{agent:parent}))
})

test('ordinary group acknowledgement cannot expose or auto-start delegated experts', async t => {
  const {service, registry, job, parent, events, calls, done} = runtimeFixture(t)
  await registry.manage(owner,{...config,groups:['team'],keywords:['查月报']})
  const tools = new Map()
  parent.ctx.tools.register = tool => { tools.set(tool.name,tool); return () => tools.delete(tool.name) }
  parent.ctx.tools.restrict = parent.ctx.tools.guard = () => {}
  parent.ctx.systemPrompt = { section() {} }
  const task = job(group)
  task.command = '查月报'
  task._ackOnly = true
  service.mount(parent,task)
  const info = {agent:parent,signal:new AbortController().signal}
  const enter = () => ({kind:'enter',messages:[{source:{kind:'user'},content:[]}]})
  assert.equal(tools.has('delegate'),false)
  await events['agent/pre-step'](info,enter)
  assert.equal(calls.length,0)
  await assert.rejects(service.delegate(task,parent,[{id:'audit',task:'分析'}]),/委派权限/)
  task._ackOnly = false
  task.status = 'background'
  service.mount(parent,task)
  assert.equal(tools.has('delegate'),true)
  const after = events['agent/pre-step'](info,enter)
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(calls.length,1)
  done(0)
  assert.match(JSON.stringify(await after), /报告/)
})

const parentRoute = { provider:'p', model:'m', reasoningEffort:'high' }
const pro = { provider:'p', model:'pro' }
const nextTick = () => new Promise(resolve => setImmediate(resolve))

async function selectionFixture(t) {
  const f = runtimeFixture(t)
  const { registry, parent, service, subagents } = f
  parent.model = { current: () => parentRoute }
  registry.models.current = () => parentRoute
  const settings = {
    routes: [pro], allowedRoutes() { return this.routes }, defaultRoute() { return this.default },
  }
  const llm = { resolveModelInfo: async () => ({reasoning:{efforts:[{id:'max'}],defaultEffort:'max'}}) }
  service.ctx.get = name => ({subagentModelSelection:settings, subagents, llm})[name]
  await registry.manage(owner, {...config, groups:['team'], keywords:['月报']})
  const tools = new Map()
  parent.ctx.tools.register = tool => { tools.set(tool.name, tool); return () => tools.delete(tool.name) }
  parent.ctx.tools.restrict = () => {}
  parent.ctx.tools.guard = () => {}
  parent.ctx.systemPrompt = { section(s) { f.section = s } }
  return Object.assign(f, {settings, llm, tools})
}

test('empty expert settings use live DSH defaults and authorized choices, with model-specific resume', async t => {
  const { service, parent, settings, calls, done, job } = await selectionFixture(t)
  async function run(fields, expected, resumed = false) {
    const i = calls.length
    const pending = service.delegate(job(), parent, [{id:'audit',task:'分析',resume:true,...fields}])
    await nextTick()
    assert.equal(calls.length, i+1)
    assert.equal(!!calls[i].resumed, resumed)
    assert.deepEqual(calls[i].agentOptions, expected)
    if (!resumed) done(i)
    assert.equal((await pending)[0].status, 'completed')
  }
  await run({...pro,reasoning_effort:'max'}, {...pro,reasoningEffort:'max'})
  await run({...pro,reasoning_effort:'max'}, undefined, true)
  await run(pro, {...pro,reasoningEffort:undefined})
  settings.default = {provider:'p',model:'m'}
  settings.routes = undefined
  await run({}, {...settings.default,reasoningEffort:undefined})
  settings.default = undefined
  await run({}, undefined)
})

test('fixed expert model or effort wins over both DSH default and delegation arguments', async t => {
  const {service, parent, settings, registry, calls, done, job} = await selectionFixture(t)
  settings.default = pro
  for (const [patch, expected] of [
    [{model:primaryKey,reasoningEffort:'high'}, parentRoute],
    [{model:primaryKey,reasoningEffort:''}, parentRoute],
    [{model:'inherit',reasoningEffort:'high'}, {reasoningEffort:'high'}],
  ]) {
    await registry.manage(owner, {...config,...patch})
    const i = calls.length
    const pending = service.delegate(job(), parent, [{id:'audit',task:'核对',...pro,reasoning_effort:'max'}])
    await nextTick()
    assert.deepEqual(calls[i].agentOptions, expected)
    done(i)
    await pending
  }
})

test('unauthorized, partial, disabled and revoked DSH selections do not start or fall back', async t => {
  const { service, parent, settings, calls, job, llm, registry } = await selectionFixture(t)
  registry.models.main = {fallback: () => [parentRoute]}
  const check = async fields => {
    const pending = service.delegate(job(), parent, [{id:'audit',task:'分析',...fields}])
    await nextTick()
    assert.equal(calls.length, 0)
    assert.equal((await pending)[0].status, 'blocked')
  }
  await check({...pro,provider:'other'})
  await check({model:'pro'})
  await check({reasoning_effort:'max'})
  await check({...pro,reasoning_effort:'invalid'})
  settings.routes = undefined
  await check(pro)
  settings.routes = [pro]
  llm.resolveCallConfig = async () => { settings.routes = undefined }
  await check(pro)
  settings.allowedRoutes = () => { throw new Error('invalid') }
  await check(pro)
})

test('only eligible IM sessions expose authorized choices and /expert retains the requested task', async t => {
  const f = await selectionFixture(t)
  const {service, parent, tools, job, events, calls, done, settings} = f
  const task = job(group)
  task.command = '/expert audit 核对本周数据'
  task._ackOnly = true
  service.mount(parent, task)
  assert.equal(tools.has('delegate'), false)
  assert.equal(tools.has('expert_models'), false)
  task._ackOnly = false
  service.mount(parent, task)
  const exec = {agent:parent,signal:new AbortController().signal}
  const fields = () => tools.get('delegate').parameters.properties.jobs.items.properties
  assert.ok(fields().reasoning_effort && fields().provider && fields().model)
  assert.ok(f.section.text().includes('pro'))
  assert.deepEqual((await tools.get('expert_models').execute(pro, exec)).efforts, ['max'])
  await assert.rejects(tools.get('expert_models').execute({...pro,provider:'no'}, exec))
  const start = events['agent/pre-step'](exec, () => ({kind:'enter',messages:[{source:{kind:'user'},content:[]}]}))
  await nextTick()
  assert.equal(calls.length, 0)
  assert.match(JSON.stringify(await start), /delegate.*audit/)
  const pending = tools.get('delegate').execute({jobs:[{id:'audit',task:'缩写',...pro}]}, exec)
  await nextTick()
  assert.match(calls[0].prompt[0].text, /核对本周数据/)
  assert.equal(calls[0].agentOptions.model, 'pro')
  done(0)
  await pending
  assert.equal(await service.finishRequests(parent, exec.signal), undefined)
  settings.routes = undefined
  service.mount(parent, job(group))
  assert.equal(fields().model, undefined)
  assert.equal(tools.has('expert_models'), false)
  service.mount(parent, job(other))
  assert.equal(tools.has('delegate'), true)
  assert.doesNotMatch(f.section.text(), /audit/)
})

test('keyword auto-dispatch still runs once with the DSH default if the parent skips delegate', async t => {
  const {service, parent, events, job, calls, done, settings} = await selectionFixture(t)
  const task = job(group)
  task.command = '月报'
  settings.default = pro
  service.mount(parent, task)
  const info = {agent:parent,signal:new AbortController().signal}
  const start = events['agent/pre-step'](info, () => ({kind:'enter',messages:[{source:{kind:'user'},content:[]}]}))
  await nextTick()
  assert.equal(calls.length, 0)
  await start
  const pending = service.finishRequests(parent, info.signal)
  await nextTick()
  assert.deepEqual(calls[0].agentOptions, {...pro,reasoningEffort:undefined})
  done(0)
  assert.match(await pending, /报告/)
  assert.equal(await service.finishRequests(parent, info.signal), undefined)
  assert.equal(calls.length, 1)
})

test('a failed resume cannot start a fresh child after the selected route is revoked', async t => {
  const {service, parent, settings, calls, done, job, subagents} = await selectionFixture(t)
  const delegate = () => service.delegate(job(), parent, [{id:'audit',task:'继续核对',resume:true,...pro}])
  const first = delegate()
  await nextTick()
  done(0)
  await first
  subagents.sendMessage = async () => {
    settings.routes = undefined
    throw Object.assign(new Error('cannot resume'), {code:'NOT_RESUMABLE'})
  }
  const pending = delegate()
  await nextTick()
  assert.equal(calls.length, 1)
  assert.equal((await pending)[0].status, 'blocked')
})

const general = {id:'@general',task:'分析用户增长数据'}

test('no roles required for a temporary DSH-selected child, no config and no reuse across requests', async t => {
  const f = await selectionFixture(t)
  const {service, registry, parent, job, tools, calls, done, dir, hub} = f
  await registry.manage(owner, {action:'remove',id:'audit'})
  fs.unlinkSync(registry.file)
  hub.runtime = {bindings:new Map()}
  const task = job(other)
  service.mount(parent,task)
  const exec = {agent:parent,signal:new AbortController().signal}
  assert.ok(tools.has('delegate'))
  assert.match(f.section.text(), /@general/)
  assert.deepEqual((await tools.get('expert_models').execute(pro,exec)).efforts,['max'])
  const pending = tools.get('delegate').execute({jobs:[{...general,...pro,reasoning_effort:'max'}]}, exec)
  await nextTick()
  assert.equal(calls.length,1)
  const spec = calls[0]
  assert.deepEqual(spec.agentOptions, {...pro,reasoningEffort:'max'})
  assert.equal(spec.cwd,dir)
  assert.equal(spec.provider,'spawn')
  assert.equal(spec.maxDepth,1)
  assert.equal(hub.runtime.bindings.get(spec.childId).principal.id,'user')
  assert.match(spec.prompt[0].text,/分析用户增长数据/)
  done(0,'增长了 5%')
  assert.deepEqual((await pending).reports,[{id:'@general',status:'completed',summary:'增长了 5%'}])
  assert.equal(hub.runtime.bindings.size,0)
  const next = job(other)
  service.mount(parent,next)
  const again = service.delegate(next,parent,[{...general,...pro,reasoning_effort:'max',resume:true}])
  await nextTick()
  assert.notEqual(calls[1].childId,spec.childId)
  assert.doesNotMatch(calls[1].prompt[0].text,/增长了 5%/)
  done(1)
  await again
  assert.equal(fs.existsSync(registry.file),false)
})

test('configured experts win on commands and keyword matches, even after revocation', async t => {
  const f = await selectionFixture(t)
  const {service, registry, parent, job, calls, done} = f
  await registry.manage(owner,{...config,model:primaryKey,reasoningEffort:'high',keywords:['核对月报'],groups:['team']})
  for (const command of ['核对月报金额','/expert audit 核对数字']) {
    const task = job(group)
    task.command = command
    service.mount(parent,task)
    assert.doesNotMatch(f.section.text(), /@general/)
    const i = calls.length
    const refused = await service.delegate(task,parent,[general])
    assert.equal(refused[0].status,'blocked')
    assert.equal(task._expert.rejected,undefined)
    const accepted = service.delegate(task,parent,[{id:'audit',task:'核对',...pro}])
    await nextTick()
    assert.equal(calls.length,i+1)
    if (command.startsWith('/expert')) {
      assert.equal(calls[i].resumed,true)
      assert.equal(calls[i].childId,calls[0].childId)
    } else {
      assert.deepEqual(calls[i].agentOptions,parentRoute)
      done(i)
    }
    assert.equal((await accepted)[0].status,'completed')
  }
  const task = job(group)
  task.command = '/expert audit 核对'
  service.mount(parent,task)
  await registry.manage(owner,{action:'disable',id:'audit'})
  for (const id of ['audit','@general','unknown']) {
    assert.equal((await service.delegate(task,parent,[{...general,id}]))[0].status,'blocked')
  }
  assert.equal(calls.length,2)
})

test('generic child is workspace scoped and cannot acquire role instructions or privileged tools', async t => {
  const f = await selectionFixture(t)
  const {service, registry, job, parent, calls, done, guards} = f
  await registry.manage(owner,{...config,tools:['query_database'],instructions:'专有指令',model:primaryKey})
  await registry.manage(owner,{...config,id:'general',tools:['query_database']})
  const task = job(group)
  task.command = '分析用户增长数据'
  service.mount(parent,task)
  assert.match(f.section.text(),/优先.*专家/)
  assert.match(f.section.text(),/@general/)
  const pending = service.delegate(task,parent,[general])
  await nextTick()
  assert.equal(calls.length,1)
  const guard = guards.get(calls[0].childId)
  assert.doesNotMatch(calls[0].prompt[0].text,/专有指令|提供证据/)
  const args = {file_path:'data.csv'}
  fs.writeFileSync(path.join(task.workspace,args.file_path),'sales')
  assert.equal(guard({name:'read',arguments:args}),undefined)
  assert.ok(guard({name:'read',arguments:{file_path:'../other/data.csv'}}))
  assert.ok(guard({name:'read',arguments:args,host:{id:'dev'}}))
  for(const name of ['write','bash','query_database','delegate','expert_manage','subagent','branch_fork','skill']) {
    assert.ok(guard({name,arguments:args}),name)
  }
  parent.ctx.tools.getAll = () => []
  assert.ok(guard({name:'read',arguments:args}))
  done(0)
  await pending
})

test('generic tasks use live DSH defaults, reject unauthorized routes and cannot outlive the parent', async t => {
  const {service, parent, settings, job, calls, done, guards, tools} = await selectionFixture(t)
  settings.routes = undefined
  settings.default = pro
  const first = job(other)
  service.mount(parent, first)
  const tool = tools.get('delegate')
  assert.ok(tool)
  assert.equal(tool.parameters.properties.jobs.items.properties.model,undefined)
  assert.equal((await service.delegate(first,parent,[{...general,...pro}]))[0].status,'blocked')
  const second = job(other)
  service.mount(parent, second)
  await assert.rejects(tool.execute({jobs:[general]}, {agent:parent}))
  const pending = service.delegate(second,parent,[{...general,readOnly:false}])
  await nextTick()
  assert.equal(calls.length,1)
  assert.deepEqual(calls[0].agentOptions,{...pro,reasoningEffort:undefined})
  const guard = guards.get(calls[0].childId)
  const write = {name:'write',arguments:{file_path:'summary.md'}}
  assert.ok(guard(write))
  assert.match(calls[0].prompt[0].text,/不得修改/)
  fs.writeFileSync(path.join(second.workspace,'summary.md'),'ready')
  const read = {...write,name:'read'}
  assert.equal(guard(read),undefined)
  second.status='canceled'
  assert.ok(guard(read))
  done(0)
  assert.equal((await pending)[0].status,'blocked')
})

test('parallel generic analyses have separate receipts, deduplicate within the job and cancel together',async t=>{
  const {service,parent,job,calls,interrupts,hub} = await selectionFixture(t)
  hub.runtime = {bindings:new Map()}
  const task = job(other)
  service.mount(parent,task)
  const pending = service.delegate(task,parent,[general,{...general,task:'分析用户留存'},general])
  await nextTick()
  assert.equal(calls.length,2)
  assert.equal(Object.keys(task.experts).length,2)
  assert.equal(hub.runtime.bindings.size,2)
  service.cancel(task)
  assert.deepEqual((await pending).map(r=>r.status),['cancelled','cancelled','cancelled'])
  assert.equal(hub.runtime.bindings.size,0)
  assert.equal(interrupts.length,2)
})

test('child-local additions stay out of declarations and execution, including after the current directory changes', async t => {
  const {service,parent,job,events,calls,done} = await selectionFixture(t)
  const task = job(other)
  service.mount(parent,task)
  const pending = service.delegate(task,parent,[general])
  await nextTick()
  const additions = [{name:'read'},{name:'glob'},{name:'grep'},{name:'write'}]
  parent.ctx.tools.getAll = () => additions
  const source = {getAll:()=>additions,get:name=>additions.find(t=>t.name===name)}
  let root = source, guard, assemble, cwd = task.workspace
  const child = {
    id:calls[0].childId, session:{header:{parentSession:parent.id,origin:'subagent'}},
    ctx:{
      get:key=>key==='workingDirectory'?{get:()=>cwd}:undefined,
      on(event,fn){if(event==='system-prompt/assemble')assemble=fn},
      tools:{
        getAll:source.getAll,restrict(){},guard(fn){guard=fn},
        setRoot(filtered){filtered.include(source);root=filtered},
      },
    },
  }
  events['agent/created']({agent:child})
  additions.push({name:'cua_run_code'},{name:'expert_manage'})
  assert.deepEqual(root.getAll(child),[{name:'read'}])
  assert.equal(root.get('read',child),additions[0])
  assert.equal(root.get('cua_run_code',child),undefined)
  assert.ok(guard({name:'cua_run_code',arguments:{}}))
  const read = {name:'read',arguments:{file_path:'sales.csv'}}
  fs.writeFileSync(path.join(cwd,read.arguments.file_path),'sales')
  assert.equal(guard(read),undefined)
  cwd=path.dirname(cwd)
  assert.ok(guard(read))
  const sections = [{name:'computer-use:dsh-cua'},{name:'other'}]
  const result = await assemble(null,{agent:child},()=>({sections}))
  assert.deepEqual(result.sections,[sections[1]])
  done(0)
  await pending
})

test('general delegates can only read ordinary non-sensitive files, including in Owner DMs', async t => {
  const {service,parent,job,calls,guards,done,dir} = await selectionFixture(t)
  const names = ['read','read_image','grep','glob','write','edit','apply_patch','query_database']
  parent.ctx.tools.getAll = () => names.map(name => ({name}))
  const sensitive = [
    '.env','nested/.git/config','.im-bot-root','nested/.hidden','nested/Bot.YML','settings.xml',
    'skills/review/instructions.md','SKILL.md','dsh-home/a.txt','lark-home/a.txt','base-env/a.txt',
    'state.json','state/prompts/worker.md','worker.patch.yaml','nested/subagents.yaml','personal_prompt.md',
    'bot-lark.json','models.json','main-agents.json','session-policy.json','scheduled.json','lark-cli-home/a.txt',
    'system_prompt.md','history.sqlite','orchestrator.json','expert-claims.sqlite','secrets.json',
    'nested/credential','id_rsa','id_ed25519','a.key','b.pem','c.p12','d.pfx','e.jks','f.keystore',
  ]
  for (const relative of [...sensitive,'records/report.csv','photo.png','original.csv']) {
    const file = path.join(dir,relative)
    fs.mkdirSync(path.dirname(file),{recursive:true})
    fs.writeFileSync(file,'sample')
  }
  fs.symlinkSync(path.join(dir,'records'),path.join(dir,'linked'),'dir')
  fs.symlinkSync(path.join(dir,'photo.png'),path.join(dir,'alias.png'))
  fs.linkSync(path.join(dir,'original.csv'),path.join(dir,'hard.csv'))
  for (const actor of [owner,group,other]) {
    const task = job(actor)
    service.mount(parent,task)
    const index = calls.length
    const pending = service.delegate(task,parent,[{...general,readOnly:false}])
    await nextTick()
    const guard = guards.get(calls[index].childId)
    for (const name of ['read','read_image']) {
      const read = file_path => guard({name,arguments:{file_path}})
      for (const file of ['./records/report.csv',path.join(dir,'photo.png'),path.join(fs.realpathSync(dir),'photo.png')]) {
        assert.equal(read(file),undefined,file)
      }
      for (const file of [...sensitive,'records','missing.txt','records/../photo.png','linked/report.csv',
        'alias.png','original.csv','hard.csv','../outside','~/.env','$HOME/file',path.join(dir,'state.json')]) {
        assert.ok(read(file),file)
      }
      for (const args of [{path:'photo.png'},{file_path:'photo.png',path:'../other'},
        {file_path:'photo.png',sandbox_permissions:'require_escalated'}]) {
        assert.ok(guard({name,arguments:args}))
      }
    }
    for (const name of names.slice(2)) assert.ok(guard({name,arguments:{file_path:'photo.png'}}),name)
    done(index)
    await pending
  }
})

test('dynamic fallback uses only shared DSH-authorized backups, isolated per model, once per normalized task', async t => {
  const {service, job, registry, calls, parent, settings, events, done} = await selectionFixture(t)
  const last = {provider:'q',model:'last'}
  settings.routes = [pro,parentRoute,last]
  registry.models.main.fallback = () => [{provider:'unknown',model:'hidden'},parentRoute,last]
  const task = job(other)
  service.mount(parent,task)
  const pending = service.delegate(task,parent,[{...general,task:'  café   test',...pro},{...general,task:'cafe\u0301\ntest'}])
  await nextTick()
  assert.equal(calls.length,1)
  const call = calls[0]
  await failModel(events,call,{status:503},{action:{kind:'retry'}})
  assert.deepEqual(call.selected,[])
  await failModel(events,call,{status:503})
  assert.deepEqual(call.selected,[parentRoute])
  await failModel(events,call,{code:'AUTH'})
  assert.deepEqual(call.selected,[parentRoute,last])
  done(0)
  const results = await pending
  assert.deepEqual(results[0],results[1])
  assert.equal(results[0].status,'completed')
  assert.equal(calls.length,1)
  const redelivery = job(other)
  redelivery.messageId = task.messageId
  service.mount(parent,redelivery)
  const repeat = service.delegate(redelivery,parent,[{...general,task:'café test'}])
  await nextTick()
  assert.equal(calls.length,1)
  assert.deepEqual(await repeat,[results[0]])
})

test('generic failover rechecks live authorization, respects rate limits, cancellation and no implicit backups', async t => {
  for (const mode of ['revoked','disabled','limited','empty','cancel','broken','native']) {
    const {service,job,registry,calls,parent,settings,events} = await selectionFixture(t)
    settings.default = pro
    settings.routes = mode === 'native' ? undefined : [pro,parentRoute]
    registry.models.main.fallback = () => mode === 'empty' ? [] : [parentRoute]
    const task = job(other)
    service.mount(parent,task)
    const pending = service.delegate(task,parent,[general])
    await nextTick()
    await failModel(events,calls[0],mode==='limited'?{status:429}:{code:'SERVER'},{beforeIdle() {
      if (mode === 'revoked') settings.routes = [pro]
      if (mode === 'cancel') service.cancel(task)
      if (mode === 'disabled') settings.routes = []
      if (mode === 'broken') settings.allowedRoutes = () => { throw new Error('invalid') }
    }})
    assert.equal(calls[0].followups.length,mode==='native'?1:0,mode)
    calls[0].done.resolve({stopReason:'error'})
    await nextTick()
    assert.equal(calls.length,1)
    assert.notEqual((await pending)[0].status,'completed')
  }
})

test('dynamic route preflight skips unauthorized backups and rechecks after resolution', async t => {
  for (const revoke of [false,true]) {
    const {service,job,registry,calls,parent,settings,llm,done} = await selectionFixture(t)
    settings.routes=[pro,parentRoute]
    registry.models.main.fallback = () => [{provider:'u',model:'unauthorized'},parentRoute]
    const checked=[]
    llm.resolveCallConfig = async r => {
      checked.push(r.model)
      if(r.model==='pro') throw {code:'HTTP_503'}
      if(revoke) settings.routes = [pro]
    }
    const task=job(other)
    service.mount(parent,task)
    const pending=service.delegate(task,parent,[{...general,...pro}])
    await nextTick()
    assert.deepEqual(checked,['pro','m'])
    assert.equal(calls.length,revoke?0:1)
    if(!revoke) done(0)
    assert.equal((await pending)[0].status,revoke?'blocked':'completed')
  }
})

test('a failed configured expert cannot be replaced by a generic task', async t => {
  const {service,job,parent,calls} = await selectionFixture(t)
  const task = job()
  service.mount(parent,task)
  const work = service.delegate(task,parent,[{id:'audit',task:'分析'}])
  await nextTick()
  calls[0].done.resolve({stopReason:'error'})
  assert.equal((await work)[0].status,'blocked')
  const next = service.delegate(task,parent,[general])
  await nextTick()
  assert.equal(calls.length,1)
  assert.equal((await next)[0].status,'blocked')
})


test('IM fallback notice precedes completion and records only observed model metadata in the same child', async t => {
  const {service,job,registry,calls,parent,settings,events,done,hub} = await selectionFixture(t)
  const task = job(other)
  service.mount(parent,task)
  const notices = []
  hub.channels.get('lark').notifyExpertRoute = async (target,text) => {
    assert.equal(target, task)
    notices.push(text)
    throw new Error('simulated delivery failure')
  }
  settings.routes = [pro,parentRoute]
  registry.models.main.fallback = () => [parentRoute]
  const pending = service.delegate(task,parent,[{...general,...pro,reasoning_effort:'max'}])
  await nextTick()
  const call = calls[0]
  await failModel(events,call,{code:'SERVER',message:'PRIVATE_error'})
  assert.equal(notices.length,1)
  assert.match(notices[0],/通用.*1.*已切换至 m/)
  const success = {agent:call.child,config:{...parentRoute,apiKey:'PRIVATE_key'},reason:{kind:'completed'}}
  for(let i=0;i<2;i++) await events['agent/request-finish'](success,()=>{})
  const record = hub.store.getTask(task.id).experts['@general#1']
  assert.equal(record.status,'running')
  assert.deepEqual(record.routeHistory.map(r=>[r.provider,r.model,r.reasoningEffort,r.fallback,r.reason]),
    [['p','pro','max',false,undefined],['p','m','high',true,'transient']])
  assert.doesNotMatch(JSON.stringify(record),/PRIVATE/)
  done(0)
  assert.equal((await pending)[0].status,'completed')
  assert.equal(notices.length,1)
  assert.deepEqual(task.experts['@general#1'].routeHistory,record.routeHistory)
})

test('preflight fallback announces only an accepted backup, without inventing a failed model request',async t=>{
  const {service,job,registry,calls,parent,settings,events,done,hub} = await selectionFixture(t)
  const task=job(other), notices=[]
  service.mount(parent,task)
  hub.channels.get('lark').notifyExpertRoute = async (_,text) => notices.push(text)
  registry.models.routes.fail(pro,{code:'SERVER'})
  settings.routes = [pro,parentRoute]
  registry.models.main.fallback = () => [parentRoute]
  const pending=service.delegate(task,parent,[{...general,...pro}])
  await nextTick()
  assert.equal(notices.length,1)
  await events['agent/request-finish']({agent:calls[0].child,config:parentRoute,reason:{kind:'completed'}},()=>{})
  done(0)
  await pending
  assert.deepEqual(task.experts['@general#1'].routeHistory.map(r=>r.model),['m'])
})

test('an unauthorized specialist cannot be replaced with @general, even in the same batch', async t => {
  const {service,job,parent,calls} = await selectionFixture(t)
  const invalid = {id:'unknown',task:general.task}
  for (const batch of [[invalid],[general,invalid],[invalid,general]]) {
    const task = job(other)
    service.mount(parent,task)
    const attempted = service.delegate(task,parent,batch)
    await nextTick()
    assert.equal(calls.length,0)
    assert.ok((await attempted).every(r => r.status === 'blocked'))
    const retry = service.delegate(task,parent,[general])
    await nextTick()
    assert.equal(calls.length,0)
    assert.equal((await retry)[0].status,'blocked')
  }
})

test('a missing parent model never promotes a backup into an unrestricted dynamic primary',async t=>{
  const {service,job,parent,calls,registry} = await selectionFixture(t)
  parent.model.current = () => undefined
  registry.models.main.fallback = () => [{provider:'other',model:'forbidden'}]
  const task=job(other)
  service.mount(parent,task)
  const work=service.delegate(task,parent,[general])
  await nextTick()
  assert.equal(calls.length,0)
  assert.equal((await work)[0].status,'blocked')
})

test('revocation during a failed preflight stops backup selection without opening a model circuit',async t=>{
  const {service,job,registry,calls,parent,settings,llm} = await selectionFixture(t)
  settings.routes=[pro,parentRoute]
  registry.models.main.fallback=()=>[parentRoute]
  llm.resolveCallConfig=async route=>{
    if (route.model!=='pro') return
    settings.routes=[parentRoute]
    throw {code:'SERVER'}
  }
  const task=job(other)
  service.mount(parent,task)
  const work=service.delegate(task,parent,[{...general,...pro}])
  await nextTick()
  assert.equal(calls.length,0)
  assert.equal(registry.models.routes.blocks.size,0)
  assert.equal((await work)[0].status,'blocked')
})
