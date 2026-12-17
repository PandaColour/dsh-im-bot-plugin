import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { ImModels } from '../src/models.js'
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
