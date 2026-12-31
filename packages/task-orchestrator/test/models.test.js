import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { ImModels } from '../src/models.js'
import { describeModel } from '../src/model-routes.js'
import { ExpertRegistry } from '../src/experts.js'
import { DshAgentRuntime } from '../src/dsh-runtime.js'
import { workerPatch } from '../src/model-patch.js'

const web = { provider: 'deepseek-account', model: 'flash' }
const pro = { provider: 'api', model: 'pro', reasoningEffort: 'high' }
const flash = { ...web, reasoningEffort: 'max' }

function fixture(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'im-models-'))
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }))
  const seen = []
  const handle = { agent: { model: { select: (s) => seen.push(s) }, followup() {} } }
  const services = {
    agentDefaultModel: { currentSelection: () => services.default, saveSelection() { assert.fail('Web default changed') } },
    default: web,
    modelController: { catalog: async () => ({
      default: services.default, groups: [
        { id: web.provider, models: [{ id: 'flash', name: 'Flash', reasoning: {
          defaultEffort:'high', efforts: ['off','high','max'].map(id=>({ id, name:id })) } }] },
        { id: 'api', models: [{ id: 'pro', name: 'Pro', reasoning: { efforts: [{ id:'high', name:'High' }] } }] },
      ], failures: [{ message: 'private upstream failure' }],
    }) },
    llm: { resolveCallConfig: async () => ({ secret: 'private' }) },
  }
  const ctx = {
    get:key=>services[key], on:()=>()=>{},
    agents: { create: async () => handle, resume: async () => handle },
  }
  const models = new ImModels(ctx, dir)
  return { dir, models, services, seen, ctx }
}

test('Web → IM → channel inheritance, persistence, removal and live default changes', async t => {
  const {dir,ctx,models,services} = fixture(t)
  const catalog = await models.catalog()
  assert.deepEqual(catalog.models[0].efforts.map(e=>e.id),['high','max'])
  assert.equal(JSON.stringify(catalog).includes('private'),false)
  assert.deepEqual(models.current('lark'),web)
  assert.equal(fs.existsSync(models.file),false)
  await models.save('default',pro,catalog)
  await models.save('lark',{...flash,apiKey:'private'},catalog)
  assert.deepEqual(new ImModels(ctx,dir).current('lark'),flash)
  assert.deepEqual(models.current('qq'),pro)
  assert.equal(fs.readFileSync(models.file,'utf8').includes('private'),false)
  assert.deepEqual(services.default,web)
  await models.save('lark',null,catalog)
  assert.deepEqual(models.current('lark'),pro)
  await models.save('default',null,catalog)
  services.default = flash
  assert.deepEqual(models.current('lark'),flash)
})

test('reject unknown scopes, missing routes and unsupported reasoning levels before persistence', async t=>{
  const {models}=fixture(t)
  const catalog=await models.catalog()
  await assert.rejects(models.save('web',pro,catalog))
  await assert.rejects(models.save('default',{...pro, provider:'invalid'},catalog))
  await assert.rejects(models.save('qq',{...pro,reasoningEffort:'max'},catalog))
  await assert.rejects(models.save('qq',undefined,catalog))
  assert.equal(fs.existsSync(models.file),false)
})

test('live and resumed IM agents select the current route at the next message only', async t=>{
  const {models,ctx,seen}=fixture(t)
  const runtime=new DshAgentRuntime(ctx,{models,profile:'im'})
  const first=await runtime.start({conversation:{channelId:'lark'},text:'one'})
  await models.save('lark',pro,await models.catalog())
  assert.deepEqual(seen,[web])
  runtime._onSessionEvent({id:first.sessionId},{type:'turn/end',data:{}})
  await runtime.start({conversation:{channelId:'lark'},sessionId:first.sessionId,text:'two'})
  await runtime.start({conversation:{channelId:'qq'},sessionId:'other',text:'three'})
  assert.deepEqual(seen,[web,pro,web])
  assert.deepEqual(runtime.backgroundOptions('lark'),{profile:'im',selection:pro})
  await runtime.shutdown()
})

function targetFixture(t) {
  const { models, ctx, dir, seen, services } = fixture(t)
  const runtime = new DshAgentRuntime(ctx, { models })
  const channels = new Map()
  for (const config of [
    { id:'lark', profile:'cli_app' }, { id:'qq', appId:'bot' },
    { id:'wecom', corpId:'org', agentId:'agent' }, { id:'dingtalk', clientId:'app' },
  ]) {
    const channel = { ...config, owners:new Set(['ou_admin']) }
    channels.set(channel.id, { channel, registry:new ExpertRegistry(dir, channel, models) })
  }
  models.main.hub = runtime.hub = { channels }
  const save = (id, settings) => models.main.save(id, { version:models.main.version(id), ...settings })
  return { runtime, save, seen, services }
}

test('a private user selection stays with the task and its continuations until the next message', async t => {
  const { runtime, save, seen } = targetFixture(t)
  const conversation = { channelId:'lark', kind:'private', conversationId:'oc_dm', principal:{id:'ou_user'} }
  await save('lark', { users:{ou_user:describeModel(pro)}, other:describeModel(flash), fallback:[describeModel(web)] })
  const task = {}
  const first = await runtime.start({ conversation, sessionId:'resumed', text:'one', task })
  assert.deepEqual(task._modelPlan.routes, [pro, web])
  assert.deepEqual(task._modelPlan.choice.selection, pro)
  const finish = async session => {
    const ref = { id:session.sessionId }
    runtime._onSessionEvent(ref, { type:'assistant/message', data:{ message:{ content:[{type:'text',text:'ok'}] } } })
    runtime._onSessionEvent(ref, { type:'turn/end', data:{} })
    assert.equal((await session.result).ok, true)
  }
  await save('lark', { users:{ou_user:null} })
  await finish(first)
  await finish(await first.followup('continue'))
  await finish(await runtime.start({ conversation, sessionId:first.sessionId, text:'two' }))
  assert.deepEqual(seen, [pro, pro, flash])
})

test('workers resolve a private user or group independently for each bot even when the owner speaks', async t => {
  const { runtime, save, services } = targetFixture(t)
  for (const channelId of runtime.hub.channels.keys()) {
    const dm = { channelId, kind:'private', conversationId:'oc_dm', principal:{id:'ou_admin', isOwner:true} }
    const group = { ...dm, kind:'group', conversationId:'oc_team' }
    assert.deepEqual(runtime.workerOptions(channelId, dm).selection, web)
    await save(channelId, {
      users:{ou_admin:describeModel(pro)}, groups:{oc_team:describeModel(flash)}, fallback:[describeModel(web)],
    })
    assert.deepEqual(runtime.workerOptions(channelId, dm).selection, pro)
    assert.deepEqual(runtime.workerOptions(channelId, group).selection, flash)
    assert.deepEqual(runtime.workerOptions(channelId, group).backups, [web])
    assert.deepEqual(runtime.workerOptions(channelId, { ...group, conversationId:'oc_unassigned' }).selection, web)
    assert.deepEqual(runtime.workerOptions(channelId).selection, web)
  }
  assert.deepEqual(services.default, web)
})

test('headless overlay only includes model rows and replaces the default', t=>{
  const {dir}=fixture(t)
  const previous=process.env.DSH_HOME
  process.env.DSH_HOME=dir
  t.after(()=>{ if(previous===undefined) delete process.env.DSH_HOME; else process.env.DSH_HOME=previous })
  const profile=path.join(dir,'profiles','web')
  fs.mkdirSync(profile,{recursive:true})
  const rows=[{id:'llm-pi-ai',config:{providers:{}}},{id:'agent-default-model',config:web},{id:'bot-lark',config:{}}]
  fs.writeFileSync(path.join(profile,'cordis.patch.yml'),JSON.stringify(rows))
  assert.deepEqual(workerPatch('web',pro),[rows[0],{id:'agent-default-model',config:pro}])
})
