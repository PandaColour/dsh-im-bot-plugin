import test from 'node:test'
import assert from 'node:assert/strict'
import { registerTaskTools } from '../src/tools.js'

test('registers branch agent tools and forks for the current session', async () => {
  const registered = new Map()
  const ctx = {
    get(name) {
      if (name === 'tools') return { register(def) { registered.set(def.name, def); return () => {} } }
      return null
    },
  }
  const hub = {
    conversationForSession: () => ({ channelId: 'lark', key: 'lark:1' }),
    channels: new Map(),
    branchTasks: () => [],
    forkForSession: async (_id, input) => ({ ok: true, activated: true, jobId: 'task_1', forkedSessionId: 'child', ...input }),
  }
  const dispose = registerTaskTools(ctx, hub)
  assert.deepEqual([...registered.keys()], ['branch_fork', 'branch_status', 'branch_cancel'])
  assert.match(registered.get('branch_fork').description, /automatically notifies.*job ID/i)
  const value = await registered.get('branch_fork').execute(
    { alias: 'a' }, { agent: { id: 'session-1' } },
  )
  assert.equal(value.activated, true)
  assert.equal(value.forkedSessionId, 'child')
  dispose()
})

test('a group can fork on its first round, but branch cancellation is guarded until round two', async () => {
  const tools = new Map()
  const group = {channelId:'lark',key:'lark:g',kind:'group'}
  const caller = {_round:1,conversation:group}
  const canceled = []
  const channel = {
    taskForSession:()=>caller, status:()=>({runtimeType:'branch',conversationKey:group.key}),
    cancel:async id=>{canceled.push(id);return {id,status:'canceled'}},
  }
  const hub = {conversationForSession:()=>group,channels:new Map([['lark',channel]]),
    forkForSession:async()=>({activated:true,forkedSessionId:''})}
  registerTaskTools({get:()=>({register:def=>tools.set(def.name,def)})},hub)
  const exec = {agent:{id:'A'}}
  assert.equal((await tools.get('branch_fork').execute({},exec)).activated,true)
  const kill = () => tools.get('branch_cancel').execute({id:'old'},exec)
  await assert.rejects(kill,/第 2 轮/)
  assert.deepEqual(canceled,[])
  caller._round = 2
  await kill()
  assert.deepEqual(canceled,['old'])
})
