import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import { ExpertRegistry } from '../src/experts.js'

const owner = { kind: 'private', conversationId: 'dm', principal: { id: 'admin', isOwner: true } }
const group = { kind: 'group', conversationId: 'team', principal: { id: 'admin', isOwner: true } }
const other = { kind: 'private', conversationId: 'user', principal: { id: 'user', isOwner: false } }
const config = { action: 'save', id: 'audit', name: '审查', description: '检查报表', instructions: '提供证据' }

function fixture(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'experts-'))
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }))
  const channel = { id: 'lark', profile: 'bot', owners: new Set(['admin']) }
  const models = { async catalog() { return { models: [{ provider: 'p', model: 'm', efforts: [{ id: 'high' }] }] } } }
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
  await registry.manage(owner, { ...config, model: 'm', reasoningEffort: 'high' })
  assert.deepEqual(registry.list(owner)[0].model, { provider: 'p', model: 'm', reasoningEffort: 'high' })
  for (const patch of [{ id: '../bad' }, { id: '__proto__' }, { model: 'missing' },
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
        ctx: { tools: { getAll: parent.ctx.tools.getAll, restrict() {}, guard(fn) { guards.set(spec.childId, fn) } } } }
      events['agent/created']({ agent: child })
      return { result: done.promise }
    },
    async sendMessage(agent, id) {
      calls.push({ parent: agent, childId: id, resumed: true })
      events['subagent/end']({ id, stopReason: 'completed', lastAssistantMessage: [{ type: 'text', text: '接续' }] })
    },
  }
  const ctx = { get: name => name === 'subagents' ? subagents : undefined, on(key, fn) { events[key] = fn } }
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
  assert.ok(!tools.has('delegate'))
  const manage = tools.get('expert_manage')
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
  assert.ok(!tools.has('delegate'))
  assert.equal(section.text(), '')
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

test('model fallback runs once on a provider failure, never replays writes', async t => {
  const { service, job, calls, done, parent, registry, events, guards } = runtimeFixture(t)
  await registry.manage(owner, { ...config, tools: ['write'], model: 'm', fallback: true })
  const pending = service.delegate(job(), parent, [{ id: 'audit', task: '更新' }])
  const step = () => new Promise(resolve => setImmediate(resolve))
  await step()
  const fail = async i => {
    await events['agent/request-error']({ agent: { id: calls[i].childId }, failure: { code: 'SERVER' } }, () => {})
    calls[i].done.resolve({ stopReason: 'error' })
    await step()
  }
  assert.equal(calls[0].agentOptions.model, 'm')
  await fail(0)
  assert.equal(calls.length, 2)
  assert.equal(calls[1].agentOptions, undefined)
  done(1)
  assert.equal((await pending)[0].status, 'completed')
  service.routes.now = () => Date.now() + 31000 // transient cooldown has elapsed
  const next = service.delegate(job(), parent, [{ id: 'audit', task: '更新', resume:true }])
  await step()
  assert.equal(calls[2].agentOptions?.model, 'm')
  assert.match(calls[2].prompt[0].text, /之前的结果摘要/)
  assert.equal(guards.get(calls[2].childId)({ name: 'write', arguments: { file_path: 'x' } }), undefined)
  await fail(2)
  assert.equal((await next)[0].status, 'blocked')
  assert.equal(calls.length, 3)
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
  await registry.manage(owner, { ...config, model:'m', reasoningEffort:'high' })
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
  await assert.rejects(registry.manage(owner, { ...config, model:'m', useSkill:true, skillText:'新指令' }))
  assert.equal(fs.readFileSync(file,'utf8'), '需要保留')
  assert.deepEqual(registry.read(), {})
})

test('experts share ordered backups and skip routes already exhausted by the current main session',async t=>{
  const {registry,service,job,parent,calls,done,events}=runtimeFixture(t)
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
  await events['agent/request-finish']({agent:{id:calls[0].childId},config:{provider:'b'},
    reason:{kind:'error',failure:{code:'AUTH'}}},()=>{})
  calls[0].done.resolve({stopReason:'error'})
  await step()
  assert.deepEqual(calls[1]?.agentOptions,last)
  done(1)
  assert.equal((await pending)[0].status,'completed')
  assert.equal(task.experts.audit.fallback,true)
  assert.match([...task._expertRouteNotices][0],/专家.*已切换至 c/)
  service.routes.now = () => Date.now() + 301000 // credentials recovered
  const [a,b,c]=await registry.manage(owner,{action:'models'})
  await registry.manage(owner,{...config,model:b.key,fallback:[{model:c.key,reasoningEffort:'max'},{model:a.key}]})
  const second=service.delegate(job(),parent,[{id:'audit',task:'固定相同模型'}])
  await step()
  assert.deepEqual(calls[2].agentOptions,current)
  done(2)
  await second
  await registry.manage(owner,{...config,fallback:[]})
  const stop=service.delegate(job(),parent,[{id:'audit',task:'禁止回退'}])
  await step()
  await events['agent/request-error']({agent:{id:calls[3].childId},failure:{code:'SERVER'}},()=>{})
  calls[3].done.resolve({stopReason:'error'})
  assert.equal((await stop)[0].status,'blocked')
  assert.equal(calls.length,4)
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
