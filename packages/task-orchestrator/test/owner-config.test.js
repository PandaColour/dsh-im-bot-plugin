import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { parse } from 'yaml'
import { ExpertRuntime } from '../src/expert-runtime.js'
import { ExpertRegistry } from '../src/experts.js'
import { requestedExperts } from '../src/expert-tools.js'
import { ImModels } from '../src/models.js'
import { SessionPolicy } from '../src/session-policy.js'

const skillName = 'dsh-im-config'
const heading = '## 当前机器人配置摘要（已脱敏）'
const owner = {kind:'private',conversationId:'oc_PRIVATE',principal:{isOwner:true,id:'ou_PRIVATE'}}
const flash = {provider:'PRIVATE_provider',model:'deepseek-flash',reasoningEffort:'high'}
const pro = {...flash,model:'deepseek-v4-pro',reasoningEffort:'max'}

function fixture(t, id='lark') {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(),'owner-config-'))
  t.after(() => fs.rmSync(dir,{recursive:true,force:true}))
  const channel = {id,owners:new Set(['ou_PRIVATE']), appId:'PRIVATE_app', profile:'PRIVATE_bot',
    clientSecret:'PRIVATE_password',replyOn:'all',privateGroups:new Set(['oc_PRIVATE'])}
  if (id === 'lark') {
    channel.replyOn = 'mention'
    channel.privateGroups.add('PRIVATE_group')
    channel.chatContext = {read:()=>({count:7,overrides:{oc_PRIVATE:4},version:'PRIVATE_version'})}
  }
  const selection = {allowedRoutes:()=>[flash,pro],defaultRoute:()=>undefined}
  const ctx = {on(){},get(key) {
    assert.notEqual(key,'skills','do not register a host skill')
    return {agentDefaultModel:{currentSelection:()=>flash},subagentModelSelection:selection}[key]
  }}
  const models = new ImModels(ctx,dir)
  models.main.settings[id] = {group:pro,fallback:[flash]}
  const registry = new ExpertRegistry(dir,channel,models)
  const bot = {registry,channel,history:{quoteReplies:()=>false},scheduler:{intervalMs:60000,concurrency:4},
    config:{foregroundSeconds:300,progressSeconds:900,maxContinueRounds:3,sessionPolicy:new SessionPolicy(dir)}}
  const hub = {channels:new Map([[id,bot]])}
  const runtime = new ExpertRuntime(ctx,hub)
  const providers = new Map()
  const skills = {registerProvider(create) {
    const controller = new AbortController()
    const provider = create({signal:controller.signal})
    assert.ok(!providers.has(provider.name))
    providers.set(provider.name,provider)
    return () => {controller.abort(); providers.delete(provider.name)}
  }}
  const sections = []
  const parent = {id:'A',session:{header:{}},ctx:{
    get:key=>key==='skills'?skills:undefined, systemPrompt:{section:s=>sections.push(s)},
    tools:{restrict(){},guard(){},register:()=>()=>{}},
  }}
  function mount(actor=owner,patch={}) {
    const task = {conversation:{...actor,channelId:id},command:'查看配置',runtimeType:'default',status:'running',
      workspace:dir,...patch}
    runtime.bind(task,parent.id)
    runtime.mount(parent,task)
    return task
  }
  const lookup = {scope:parent}
  const provider = () => [...providers.values()][0]
  async function load() {
    assert.equal(providers.size,1,'one provider on the Owner Agent')
    const [candidate] = await provider().list(lookup)
    assert.equal(candidate?.name,skillName)
    const {content} = await provider().get(candidate,lookup)
    assert.doesNotMatch(content,/PRIVATE|sk-1234|owner-config-/, 'never serialize configuration or exceptions')
    const match = /\x60{3}json\s*([\s\S]+?)\s*\x60{3}/.exec(content.split(heading)[1])
    return JSON.parse(match[1])
  }
  return {dir,bot,channel,registry,models,runtime,selection,mount,load,lookup,providers,provider,parent,sections,hub}
}

test('Owner Skill is packaged and describes only the JS configuration surfaces', () => {
  const root = new URL('../../../',import.meta.url)
  const manifest = JSON.parse(fs.readFileSync(new URL('package.json',root)))
  const file = 'packages/task-orchestrator/skills/dsh-im-config/SKILL.md'
  assert.ok(manifest.files.includes(file))
  const source = fs.readFileSync(new URL(file,root),'utf8')
  const [,metadata,body] = source.split(/^---\s*$/m)
  const {name,description} = parse(metadata)
  assert.equal(name,skillName)
  assert.match(description,/Owner.*配置/)
  for (const word of ['main_agent_manage','expert_manage','lark_context_manage','@general','session_gap_hours',
    'readOnly','reasoningEffort','events.mjs','.im_schedule_cli.js','group/system_prompt.md','user/system_prompt.md','Web','个人','定时','备用','授权']) assert.ok(body.includes(word),word)
  assert.doesNotMatch(body,/delegation\.allowed_models|bot\.yaml|Codex 额度/)
  assert.match(fs.readFileSync(new URL('AGENTS.md',root),'utf8'),/dsh-im-config\/SKILL\.md/)
})

test('an owner discovers only metadata, loads a live summary and never receives raw model or robot settings',async t=>{
  const f = fixture(t)
  const task = f.mount(owner,{status:'queued'})
  assert.equal(f.providers.size,1)
  const [candidate] = await f.provider().list(f.lookup)
  assert.equal(candidate.source,'runtime')
  assert.equal(candidate.provider,f.provider().name)
  assert.deepEqual(candidate.invocation,{modelInvocable:true,userInvocable:false})
  assert.doesNotMatch(JSON.stringify(candidate),/PRIVATE|当前机器人配置摘要|deepseek-flash/)
  assert.match(f.sections[0].text(), /dsh-im-config/)
  task.status='running'
  const before = await f.load()
  assert.equal(before.channel,'lark')
  assert.equal(before.experts.total,0)
  assert.equal(before.group.privateGroupCount,2)
  assert.equal(before.group.replyOn,'mention')
  assert.equal(before.lark.mentionContextCount,7)
  assert.equal(before.lark.overrideCount,1)
  assert.equal(before.lark.quoteReplies,false)
  assert.equal(before.session.session_gap_hours,0)
  assert.equal(before.session.maxContinueRounds,3)
  assert.equal(before.branch.foregroundSeconds,300)
  assert.equal(before.scheduler.concurrency,4)
  assert.equal(before.main.owner.model,flash.model)
  assert.equal(before.main.group.reasoningEffort,'max')
  assert.equal(before.main.fallback[0].model,flash.model)
  assert.equal(before.delegation.selection,'enabled')
  assert.deepEqual(before.delegation.allowedModels,[flash.model,pro.model])
  assert.equal(before.delegation.defaultModel,'parent')
  await f.registry.manage(owner,{action:'save',id:'privateaudit',name:'PRIVATE_name',description:'PRIVATE_text',
    instructions:'PRIVATE_instructions',groups:['oc_PRIVATE'],users:['ou_PRIVATE'],keywords:['PRIVATE_keyword'],
    useSkill:true,skillText:'PRIVATE_skill'})
  f.bot.config.sessionPolicy.settings.overrides.lark=6
  f.channel.chatContext.read=()=>({count:0,overrides:{}})
  f.selection.allowedRoutes=()=>undefined
  f.selection.defaultRoute=()=>pro
  f.models.main.settings.lark.other={...flash,model:'PRIVATE_model',reasoningEffort:'sk-1234'}
  f.models.main.settings.lark.owner=pro
  const after=await f.load()
  assert.equal(after.experts.total,1)
  assert.equal(after.experts.enabled,1)
  assert.equal(after.session.session_gap_hours,6)
  assert.equal(after.lark.mentionContextCount,0)
  assert.equal(after.main.owner.model,pro.model)
  assert.equal(after.delegation.selection,'disabled')
  assert.equal(after.delegation.defaultModel,pro.model)
  assert.ok(!JSON.stringify(after).includes('privateaudit'))
  await f.registry.manage(owner,{action:'disable',id:'privateaudit'})
  assert.equal((await f.load()).experts.enabled,0)
})

test('cached Skill candidate cannot cross accounts, scopes, owner revocation or task boundaries',async t=>{
  const f=fixture(t)
  const task=f.mount()
  assert.equal(f.providers.size,1)
  const old=f.provider()
  const [candidate]=await old.list(f.lookup)
  const fetch=()=>old.get(candidate,f.lookup)
  const child={scope:{id:'child',session:{header:{origin:'subagent'}}}}
  assert.deepEqual(await old.list(child),[])
  assert.equal(await old.get(candidate,child),undefined)
  assert.equal(await old.get(candidate,{}),undefined)
  assert.equal(await old.get(candidate,{...f.lookup,signal:AbortSignal.abort()}),undefined)
  f.channel.owners.clear()
  assert.equal(await fetch(),undefined)
  f.channel.owners.add(owner.principal.id)
  f.channel.profile='other'
  assert.equal(await fetch(),undefined)
  f.channel.profile='PRIVATE_bot'
  task.status='done'
  assert.equal(await fetch(),undefined)
  task.status='running'
  f.mount()
  assert.equal(await fetch(),undefined)
  assert.equal(f.providers.size,1)
  const branch=f.mount(owner,{runtimeType:'branch',status:'background'})
  assert.equal((await f.load()).channel,'lark')
  f.runtime.cancel(branch)
  assert.equal(await f.provider().get(candidate,f.lookup),undefined)
  for(const actor of [{...owner,kind:'group'},{...owner,principal:{id:'another',isOwner:true}},
    {...owner,principal:{id:owner.principal.id,isOwner:false}}]){
    f.mount(actor)
    assert.equal(f.providers.size,0)
    assert.doesNotMatch(f.sections[0].text(),/dsh-im-config/)
  }
  f.mount(owner,{runtimeType:'scheduled'})
  assert.equal(f.providers.size,0)
  f.parent.session.header.origin='subagent'
  f.mount()
  assert.equal(f.providers.size,0)
})

test('scoped summaries work for all IM channels, omit unrelated settings and fail closed on invalid data',async t=>{
  for(const id of ['wecom','dingtalk','qq']){
    const f=fixture(t,id)
    f.models.main.settings.lark={other:pro}
    f.mount()
    const summary=await f.load()
    assert.equal(summary.channel,id)
    assert.equal(summary.lark,undefined)
    assert.equal(summary.main.other.model,flash.model)
    assert.equal(summary.group.replyOn,'all')
    assert.equal(summary.group.privateGroupCount,id==='wecom'?undefined:1)
    f.registry.read=()=>{throw new Error('PRIVATE_file')}
    f.selection.allowedRoutes=()=>{throw new Error('PRIVATE_config')}
    const unavailable=await f.load()
    assert.equal(unavailable.experts,null)
    assert.equal(unavailable.delegation.selection,'unavailable')
    assert.ok(unavailable.main)
    f.hub.channels.delete(id)
    assert.equal(await f.provider().get({name:skillName},f.lookup),undefined)
  }
})

test('Owner configuration questions are not automatic keyword delegation requests',()=>{
  const roles=[{id:'audit',keywords:['配置','委派','机器人','模型','设置']}]
  for(const query of ['我的机器人有哪些配置','现在普通委派可以用 Pro 吗','dsh-im-config 配置',
    '当前配置是什么？','这个机器人的思考强度是多少','空闲换会话现在设置了多久？','现在允许选哪些模型？']){
    assert.deepEqual(requestedExperts(query,roles,true),[])
    assert.equal(requestedExperts(query,roles,false)[0].id,'audit')
  }
  assert.equal(requestedExperts('帮我检查订单系统的部署配置',roles,true)[0].id,'audit')
  assert.equal(requestedExperts('分析销售预测模型的误差',roles,true)[0].id,'audit')
  assert.equal(requestedExperts('/expert audit 查看配置',roles,true)[0].id,'audit')
})
