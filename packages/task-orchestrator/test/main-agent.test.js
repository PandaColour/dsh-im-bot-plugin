import test from 'node:test'
import assert from 'node:assert/strict'
import os from 'node:os'
import fs from 'node:fs'
import path from 'node:path'
import { Readable } from 'node:stream'
import { ImModels } from '../src/models.js'
import { ExpertRegistry } from '../src/experts.js'
import { modelKey } from '../src/model-routes.js'
import { DshAgentRuntime } from '../src/dsh-runtime.js'

const flash = {provider:'deep',model:'flash'}
const pro = {provider:'deep',model:'pro'}
const alt = {provider:'second',model:'alt'}
const last = {provider:'third',model:'last'}
const max = { ...flash, reasoningEffort:'max' }
const row = (m, reasoningEffort='') => ({ model:modelKey(m), reasoningEffort })
const dm = {channelId:'lark',kind:'private',principal:{isOwner:true,id:'u'}}
const group = {...dm,kind:'group'}
const user = {...dm,principal:{id:'other',isOwner:false}}

function setup(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(),'main-test-'))
  t.after(()=>fs.rmSync(dir,{recursive:true,force:true}))
  const channel = {id:'lark',owners:new Set(['u']),profile:'lark1'}
  const events = {}, requests = [], checks = []
  const handle = {agent:{id:'s',model:{select(s){this.selected=s},current(){return this.selected}},
    followup(message){requests.push({text:message.content[0].text, model:this.model.selected})},cancel(){}}}
  const services = {
    agentDefaultModel:{currentSelection:()=>max},
    modelController:{catalog:async()=>({default:max,groups:[flash,pro,alt,last].map(m=>({
      id:m.provider, name:m.provider, privateKey:'mock-secret', models:[{id:m.model,name:m.model,reasoning:{
        defaultEffort:'high', efforts:(m===last?['high']:['high','max']).map(id=>({id,name:id})) }}]}))})},
    llm:{resolveCallConfig:async m=>checks.push(m)},
  }
  const ctx={get:key=>services[key],on:(key,fn)=>{events[key]=fn; return ()=>{}},
    agents:{create:async()=>handle,resume:async()=>handle}}
  const models=new ImModels(ctx,dir)
  const registry = new ExpertRegistry(dir,channel,models)
  const runtime=new DshAgentRuntime(ctx,{models,profile:'web'})
  runtime.hub={channels:new Map([['lark',{channel}]])}
  const save = async settings => models.main.save('lark',{version:(await models.main.read('lark')).version,...settings})
  const task={id:'task',status:'running'}
  const start = (conversation=dm) => runtime.start({conversation,text:'original',sessionId:'s',task})
  const emit=(type,data)=>events['session/event']({id:'s'},{type,data})
  const end=()=>{emit('assistant/message',{message:{content:[{type:'text',text:'done'}]}});emit('turn/end',{})}
  const fail=async (step=1,code='SERVER')=>{
    await events['agent/request-finish']({agent:handle.agent,step,config:handle.agent.model.selected,
      reason:{kind:'error',failure:{code}},signal:new AbortController().signal},()=>{})
    emit('turn/end',{reason:{kind:'error',error:{code,message:'failure'}}})
    await new Promise(r=>setImmediate(r))
  }
  return {models,ctx,dir,channel,registry,save,requests,services,checks,start,events,emit,end,fail,runtime,task}
}

test('per-bot and identity main routes inherit Web, IM, bot and independent efforts, including resumed agents',async t=>{
  const {models,ctx,dir,save,channel,start,end,requests,runtime}=setup(t)
  assert.ok(models.main)
  await models.save('default',alt,await models.catalog())
  await models.save('lark',max,await models.catalog())
  await save({owner:row(pro,'max'),other:{model:'inherit',reasoningEffort:'high'},group:row(last)})
  assert.deepEqual(new ImModels(ctx,dir).current('lark','owner'),{...pro,reasoningEffort:'max'})
  assert.deepEqual(models.current('lark','other'),{...flash,reasoningEffort:'high'})
  assert.deepEqual(models.current('qq','group'),alt)
  assert.deepEqual(models.current('lark'),max)
  for(const who of [dm,user,group]){const s=await start(who);end();await s.result}
  assert.deepEqual(requests.map(r=>r.model),[{...pro,reasoningEffort:'max'},{...flash,reasoningEffort:'high'},last])
  assert.deepEqual(runtime.backgroundOptions('lark',group).selection,last)
  channel.owners.clear()
  assert.deepEqual(runtime.backgroundOptions('lark',dm).selection,{...flash,reasoningEffort:'high'})
  await save({other:null,group:null})
  assert.deepEqual(models.current('lark','other'),max)
  assert.deepEqual(models.current('lark','group'),max)
})

test('main settings share scoped version checks, ignore no identities, validate model and effort on write',async t=>{
  const {registry,models,save}=setup(t)
  let route
  models.main.register({register(s){route=s}})
  assert.equal(route.auth,'required')
  const web=async (body,channel='lark')=>{
    const req=Object.assign(Readable.from(body?[Buffer.from(JSON.stringify(body))]:[]),{
      method:body?'POST':'GET',headers:{'content-type':'application/json'},url:route.path+'?channel='+channel})
    let data
    await route.handler(req,{setHeader(){},end(result){data=JSON.parse(result)}})
    return data
  }
  const page=await web()
  assert.equal(page.ok,true)
  assert.doesNotMatch(JSON.stringify(page),/mock-secret/)
  assert.equal((await web(undefined,'web')).ok,false)
  assert.equal((await web({owner:row(pro)})).ok,false)
  const pending=await registry.manage(dm,{action:'main'})
  for(const actor of [user,group]) await assert.rejects(registry.manage(actor,{action:'save_main',version:pending.version,group:row(pro)}))
  assert.equal((await web({version:page.version,group:row(pro),fallback:[row(last),row(alt)]})).ok,true)
  await assert.rejects(registry.manage(dm,{action:'save_main',version:pending.version,owner:row(pro)}),/刷新|重新读取/)
  await registry.manage(dm,{action:'save_main',version:(await web()).version,owner:row(alt)})
  assert.deepEqual((await web()).owner,row(alt))
  assert.deepEqual((await web()).group,row(pro))
  assert.deepEqual((await web()).fallback,[row(last),row(alt)])
  for(const args of [{owner:row(last,'max')},{owner:{model:'inherit',reasoningEffort:'',provider:'fake'}},{other:{model:'missing'}},{fallback:[row(last),row(last)]},
    {fallback:[{model:'inherit'}]},{channel:'qq'},{fallback:'all'}]) await assert.rejects(save(args))
  assert.deepEqual(models.current('lark','group'),pro)
})

test('main retry uses a short continuation in the same session and reports successful failover only once',async t=>{
  const {start,save,requests,fail,end,models}=setup(t)
  await save({fallback:[row(flash),row(alt,'high'),row(last)]})
  const session=await start()
  await fail()
  assert.equal(requests.length,2)
  assert.deepEqual(requests[1].model,{...alt,reasoningEffort:'high'})
  assert.doesNotMatch(requests[1].text,/original/)
  await fail()
  assert.deepEqual(requests[2].model,last)
  end()
  const result=await session.result
  assert.equal(result.ok,true)
  assert.match(result.routeNotice,/last/)
  const next=await session.followup('continue')
  assert.deepEqual(requests[3].model,last)
  end()
  assert.equal((await next.result).routeNotice,undefined)
  assert.deepEqual(models.current('lark','owner'),max)
})

test('no automatic replay after tools, cancellation, unknown error or exhaustion',async t=>{
  for(const [step,code] of [[2,'AUTH'],[1,'ABORTED'],[1,'UNKNOWN'],[1,'SERVER']]){
    const {start,save,requests,fail}=setup(t)
    if(code!=='SERVER')await save({fallback:[row(alt)]})
    const session=await start()
    await fail(step,code)
    const result=await session.result
    assert.equal(result.ok,false)
    assert.equal(result.noReplay,true)
    assert.equal(requests.length,1)
  }
})

test('model-specific failures skip only that model, provider outages are shared and recover',async t=>{
  const {services,save,start,requests,end,models}=setup(t)
  await save({fallback:[row(pro),row(alt)]})
  let now=1000
  models.routes.now=()=>now
  services.llm.resolveCallConfig=async m=>{
    if(m.model==='flash')throw Object.assign(new Error(),{code:'MODEL_NOT_FOUND'})
  }
  const s=await start()
  assert.deepEqual(requests[0].model,pro)
  end()
  assert.match((await s.result).routeNotice,/pro/)
  models.routes.fail(pro,{code:'RATE_LIMIT'})
  assert.deepEqual((await models.routes.pick([max,pro,alt])).selection,alt)
  now+=31000
  assert.deepEqual((await models.routes.pick([max,pro,alt])).selection,pro)
  services.llm.resolveCallConfig=async()=>{}
  now+=300000
  assert.deepEqual((await models.routes.pick([max,pro,alt])).selection,max)
})

test('a model error after a tool call cannot replay even if the event claims step one', async t=>{
  const {save,start,requests,emit,fail}=setup(t)
  await save({fallback:[row(alt)]})
  const session=await start()
  emit('assistant/message',{message:{content:[{type:'tool-call'}]}})
  await fail()
  assert.equal(requests.length,1)
  assert.equal((await session.result).noReplay,true)
})

test('cancellation during the initial check or the switch cannot start another turn', async t=>{
  for (const switching of [false,true]) {
    const {save,start,requests,services,fail,task}=setup(t)
    await save({fallback:[row(alt)]})
    const ready=Promise.withResolvers()
    const check=Promise.withResolvers()
    services.llm.resolveCallConfig=async m=>{
      if(m.model===(switching?'alt':'flash')) {
        ready.resolve()
        await check.promise
      }
    }
    const pending=start()
    if(switching) {
      await pending
      await fail()
    }
    await ready.promise
    task.status='canceled'
    check.resolve()
    const session = await pending
    assert.equal(requests.length,switching?1:0)
    assert.equal((await session.result).noReplay,true)
  }
})

test('a slow save rechecks the current version and Owner identity after resolving the catalog',async t=>{
  const {models,services,registry,channel}=setup(t)
  const {version}=await models.main.read('lark')
  const catalog=services.modelController.catalog
  for(const stale of ['version','identity']){
    const check=Promise.withResolvers()
    const ready=Promise.withResolvers()
    services.modelController.catalog=async()=>{ready.resolve();await check.promise;return catalog()}
    const latest=(stale==='version'?version:models.main.version('lark'))
    const pending=registry.manage(dm,{action:'save_main',version:latest,owner:row(last)})
    await ready.promise
    services.modelController.catalog=catalog
    if(stale==='version')await models.main.save('lark',{version,group:row(pro)})
    else channel.owners.clear()
    check.resolve()
    await assert.rejects(pending)
    assert.deepEqual(models.current('lark','owner'),max)
    assert.deepEqual(models.current('lark','group'),pro)
  }
})

test('an unknown preflight error stops cleanly without exposing upstream details',async t=>{
  const {services,start,requests,save}=setup(t)
  await save({fallback:[row(alt)]})
  services.llm.resolveCallConfig=async()=>{throw new Error('mock-secret')}
  const session=await start()
  const result=await session.result
  assert.equal(result.noReplay,true)
  assert.doesNotMatch(result.error,/mock-secret/)
  assert.equal(requests.length,0)
})

test('only unhandled request-finish errors of this provider on the active turn switch models', async t=>{
  for (const mode of ['failure','retry','success','abort','foreign','cancelled']) {
    const {save,start,end,emit,events,requests}=setup(t)
    await save({fallback:[row(alt)]})
    const session=await start()
    const info={agent:{id:'s'},step:1,config:{provider:mode==='foreign'?'b':'deep'},
      signal:mode==='cancelled'?AbortSignal.abort():new AbortController().signal,
      reason:mode==='success'?{kind:'stop'}:{kind:mode==='abort'?'aborted':'error',failure:{code:'AUTH'}}}
    const action=mode==='retry'?{kind:'retry'}:undefined
    assert.deepEqual(Object.keys(events).filter(k=>k.startsWith('agent/request-')),['agent/request-finish'])
    assert.equal(await events['agent/request-finish'](info,()=>action),action)
    emit('turn/end',{reason:{kind:'error',error:{code:'AUTH'}}})
    await new Promise(r=>setImmediate(r))
    assert.equal(requests.length,mode==='failure'?2:1)
    if (mode==='failure') end()
    assert.equal((await session.result).ok,mode==='failure')
  }
})
