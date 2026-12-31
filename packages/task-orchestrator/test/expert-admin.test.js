import test from 'node:test'
import assert from 'node:assert/strict'
import path from 'node:path'
import os from 'node:os'
import fs from 'node:fs'
import { Readable } from 'node:stream'
import { ChatHistory } from '../src/history.js'
import { TaskHub } from '../src/hub.js'
import { MemoryStore } from '../src/store.js'
import { registerExpertAdmin } from '../src/expert-admin.js'

const owner = { kind:'private', principal:{id:'admin',isOwner:true}, conversationId:'oc_admin' }
const user = { kind:'private', principal:{id:'ou_a'}, conversationId:'oc_a' }
const group = { kind:'group', principal:{id:'ou_a'}, conversationId:'oc_group' }
const base = { action:'save', create:true, id:'audit', name:'审查', description:'检查日报', instructions:'' }
const model = { provider:'p', model:'m', name:'演示', efforts:[{id:'high',name:'High'},{id:'max',name:'Max'}] }

function setup(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(),'expert-admin-'))
  const models = {
    main: { fallback: () => [], targets: () => ({}) },
    current() { return {provider:'p', model:'m', reasoningEffort:'high'} },
    async catalog() { return { models:[model, {...model,provider:'p2'}] } },
  }
  const history = new ChatHistory(root)
  const hub = new TaskHub({ eventsRoot:path.join(root,'extensions'), store:new MemoryStore(),
    history, runtime:{models} })
  const channels = [
    {id:'lark',profile:'cli_a'}, {id:'wecom',corpId:'wx',agentId:'111'},
    {id:'dingtalk',clientId:'ding',robotCode:'bot'}, {id:'qq',appId:'qq-app'},
  ]
  for (const channel of channels) hub.forChannel({ ...channel, owners:new Set(['admin']), running:false }, {root:path.join(root, channel.id)})
  const {channel, registry} = hub.channels.get('lark')
  let route
  registerExpertAdmin({ register(value) { route = value } }, hub)
  assert.equal(route.auth, 'required')
  assert.equal(route.path, '/api/im-bot/experts')
  const request = async (query = {channel:'lark'}, body, options = {}) => {
    const req = Readable.from(body ? [Buffer.from(JSON.stringify(body))] : [])
    Object.assign(req, { headers:{'content-type':'application/json'}, method:body?'POST':'GET',
      url:route.path+'?'+new URLSearchParams(query) }, options)
    let data
    const res = { statusCode:200, setHeader() {}, end(raw) { data=JSON.parse(raw) } }
    await route.handler(req,res)
    return { ...data, status:res.statusCode }
  }
  const save = async (args, channel = 'lark') => {
    const query = {channel}
    const {version} = await request(query)
    return request(query, {version,...args})
  }
  t.after(() => { history.close(); fs.rmSync(root,{recursive:true,force:true}) })
  return {history, request, save, channel, registry, models, hub}
}

test('configured but stopped bots have independent Web and private Owner views of one store', async t => {
  const {request, save, registry, hub} = setup(t)
  for (const channel of hub.channels.keys()) {
    const s = await request({channel})
    assert.equal(s.configured,true)
    assert.deepEqual(s.experts,[])
    for (const kind of ['owner','other','group']) {
      assert.deepEqual(s.primary[kind], {model:s.models[0].key, reasoningEffort:'high'})
    }
    assert.ok(!('currentModel' in s || 'currentEffort' in s))
    assert.ok(!JSON.stringify(s).includes('"provider"'))
    assert.equal((await save({ ...base,name:channel,model:s.models[1].key,reasoningEffort:'max' },channel)).ok,true)
    const item = hub.channels.get(channel).registry.list(owner)[0]
    assert.equal(item.name,channel)
    assert.deepEqual(item.model,{provider:'p2',model:'m',reasoningEffort:'max'})
  }
  assert.deepEqual((await request({})).counts,{lark:1,wecom:1,dingtalk:1,qq:1})
  await registry.manage(owner,{action:'save',id:'audit',instructions:'私聊修改',model:'inherit',reasoningEffort:'max'})
  let s = await request()
  assert.equal(s.experts[0].reasoningEffort,'max')
  assert.equal(s.experts[0].instructions,'私聊修改')
  assert.equal((await save({ ...base,create:false,reasoningEffort:'invalid' })).ok,false)
  assert.equal((await save({action:'disable',id:'audit'})).ok,true)
  assert.deepEqual(registry.list(owner),[])
  await save({action:'enable',id:'audit'})
  assert.equal(registry.list(owner).length,1)
  assert.equal((await save(base)).ok,false)
  await save({action:'remove',id:'audit'})
  assert.deepEqual(registry.read(),{})
})

test('history candidates contain no message text, use private principal and group chat ID, and constrain quick grants', async t => {
  const {request,save,history,channel,registry} = setup(t)
  for (const actor of [owner, user, group]) {
    history.record(channel,{...actor,channelId:'lark',metadata:{senderName:'小林',conversationTitle:'日报组'}},'user',{text:'hidden message'})
  }
  history.record({...channel,profile:'cli_b'}, {...user,channelId:'lark',principal:{id:'bad'}},'user',{text:'secret'})
  const {threads} = history.read(channel,{})
  const threadFor = k => threads.find(r=>r.kind===k).thread
  await save(base)
  await save({...base,id:'other',groups:['manual']})
  const snapshot = await request({channel:'lark',thread:threadFor('other')})
  assert.deepEqual(snapshot.target, {kind:'users', id:'ou_a', name:'小林'})
  assert.equal(snapshot.targets.length,2)
  assert.ok(snapshot.targets.some(r=>r.name==='日报组'&&r.id==='oc_group'))
  assert.doesNotMatch(JSON.stringify(snapshot), /bad|hidden message|secret|oc_a"/)
  const change = {action:'authorize',kind:'users',targetId:'ou_a',ids:['audit'],thread:threadFor('other')}
  assert.equal((await save({...change,targetId:'oc_a'})).ok,false)
  assert.equal((await save(change)).ok,true)
  assert.equal(registry.list(user)[0].id,'audit')
  assert.deepEqual(registry.list(group),[])
  assert.equal((await save({...change,kind:'groups',targetId:'oc_group',thread:threadFor('group'),ids:['audit','other']})).ok,true)
  assert.equal(registry.list(group).length,2)
  assert.deepEqual(registry.read().other.access.groups,['manual','oc_group'])
  assert.equal((await save({...change,kind:'owner',targetId:'',thread:threadFor('owner'),ids:[]})).ok,true)
  assert.deepEqual(registry.list(owner),[])
  assert.equal((await save({...change,ids:['nope']})).ok,false)
  history.change(channel,group,'removed')
  assert.equal((await request({channel:'lark',thread:threadFor('group')})).ok,false)
})

test('Web edits conflict with Owner, skill file changes and concurrent saves, including while waiting for the model catalog', async t => {
  const {request,save,registry,models} = setup(t)
  await save({...base,useSkill:true,skillText:'核对数据'})
  const detail = () => request({channel:'lark',id:'audit'})
  const s = await detail()
  assert.equal(s.skillText,'核对数据')
  const edit = {action:'save',id:'audit',create:false,name:'Web',skillText:'新指令'}
  await registry.manage(owner,{action:'save',id:'audit',name:'Owner'})
  assert.equal((await request(undefined,{...edit,version:s.version})).status,409)
  assert.equal((await detail()).skillText,'核对数据')
  const writes = await Promise.all([save(edit),save({...edit,name:'再次保存'})])
  assert.deepEqual(writes.map(r=>r.status).sort(),[200,409])
  const file = path.join(registry.dir,'subagents/audit/SKILL.md')
  const prior = await request()
  models.catalog = async () => { fs.writeFileSync(file,'手动更新'); return {models:[model]} }
  const failed = await request(undefined,{...edit,version:prior.version,model:prior.models[0].key})
  assert.equal(failed.status,409)
  assert.equal(fs.readFileSync(file,'utf8'),'手动更新')
  assert.equal(registry.list(owner)[0].name,'Web')
})

test('Web management rejects missing versions, bad channels, malformed writes, stale robot bindings and privilege bypass', async t => {
  const {request,save,channel,registry} = setup(t)
  const initial = await request()
  assert.equal((await request({channel:'web'})).ok,false)
  assert.equal((await request(undefined,base)).ok,false)
  assert.equal((await request(undefined,base,{headers:{}})).status,415)
  assert.equal((await request(undefined,undefined,{method:'DELETE'})).status,405)
  for (const patch of [{id:'../bad'}, {id:'__proto__'}, {tools:['expert_manage']}, {file:'/tmp/abc'},
    {groups:9}, {owner:'yes'}, {action:'list'}, {skillText:'',useSkill:true}, {model:{provider:'p',model:'m'}}]) {
    assert.equal((await save({...base,...patch})).ok,false)
  }
  assert.deepEqual(registry.read(),{})
  channel.profile = 'other'
  assert.equal((await request(undefined,{...base,version:initial.version})).status,409)
  channel.profile = ''
  assert.equal((await request()).configured,false)
  assert.equal((await request(undefined,{...base,version:initial.version})).ok,false)
  assert.equal(fs.existsSync(registry.file),false)
})

test('expert fallback lists can override, disable, or inherit without changing the main policy',async t=>{
  const {request,save,registry}=setup(t)
  const {models}=await request()
  const backup={model:models[1].key,reasoningEffort:'max'}
  assert.equal((await save({...base,fallback:[backup]})).ok,true)
  assert.deepEqual((await request()).experts[0].fallback,[backup])
  assert.deepEqual(registry.read().audit.fallback,[{provider:'p2',model:'m',reasoningEffort:'max'}])
  const edit={action:'save',create:false,id:'audit'}
  for(const fallback of [false,true,[backup,backup],[{...backup,reasoningEffort:'zzz'}],[{model:'inherit'}],['bad']]){
    assert.equal((await save({...edit,fallback})).ok,false)
  }
  assert.equal((await save({...edit,fallback:[]})).ok,true)
  assert.deepEqual((await request()).experts[0].fallback,[])
  assert.equal((await save({...edit,fallback:'inherit'})).ok,true)
  assert.equal(registry.read().audit.fallback,undefined)
  assert.equal((await request()).experts[0].fallback,'inherit')
})
