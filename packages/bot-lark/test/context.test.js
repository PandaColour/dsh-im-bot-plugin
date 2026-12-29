import test from 'node:test'
import assert from 'node:assert/strict'
import os from 'node:os'
import fs from 'node:fs'
import path from 'node:path'
import { LarkChannel } from '../src/channel.js'

const now = 1798506180123
const bot = {key:'@_user_1',id:{open_id:'ou_bot'},name:'小助手'}
const user = {key:'@_user_2',id:'ou_user',name:'小助手机器人'}

function fixture(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(),'im-context-'))
  t.after(()=>fs.rmSync(root,{recursive:true,force:true}))
  const options={profile:'cli_test',contextRoot:root,group:{replyOn:'all',privateGroups:['oc_free']}}
  const channel=new LarkChannel(options)
  channel.botOpenId='ou_bot'
  channel.botName=bot.name
  const calls=[], sent=[]
  channel.on('message',m=>sent.push(m))
  const make=async (text='@_user_1？',props={})=>{
    await channel._dispatch({type:'im.message.receive_v1',event:{sender:{sender_id:{open_id:'ou_u'}},message:{
      chat_id:'oc_a',chat_type:'group',message_id:'om_now',message_type:'text',create_time:String(now),
      content:JSON.stringify({text}),mentions:[bot],...props}}})
    return sent.pop()
  }
  const respond=messages=>{channel._run=async args=>{calls.push(args);return JSON.stringify({ok:true,data:{messages}})}}
  const build=async (...msgs)=>channel.chatContext.build(msgs[0],msgs)
  return {channel,options,calls,make,respond,build}
}

test('Lark bare mention reads the right chat before the trigger, in chronological order and only once per batch',async t=>{
  const {calls,make,respond,build}=fixture(t)
  respond([
    {message_id:'om_now',content:'当前'}, {message_id:'om_next',content:'本批重复'},
    {chat_id:'oc_b',content:'跨群'}, {content:'未来',create_time:now+1},
    {deleted:true,content:'撤回'}, {content:'   '},
    {content:'三'.repeat(1030),sender:{sender_type:'app'}},
    {msg_type:'post',sender:{name:'乙'},content:'第二\n 条'},
    {sender:{id:'ou_a'},content:'第一条'}, {content:'更早'},
  ])
  const a=await make(), b=await make('补充',{message_id:'om_next'})
  const task=await build(a,b)
  assert.equal(calls.length,1)
  const args=calls[0]
  for (const [key,value] of Object.entries({'--chat-id':'oc_a','--end':new Date(now).toISOString(),'--page-size':'4','--order':'desc','--as':'bot'})) {
    assert.equal(args[args.indexOf(key)+1],value)
  }
  assert.match(task,/ou_a.*第一条[\s\S]*乙.*post.*第二 条[\s\S]*机器人.*三{1000}…[\s\S]*@_user_1[\s\S]*补充/)
  assert.doesNotMatch(task,/本批重复|跨群|未来|撤回|更早|三{1001}/)
  assert.ok(task.includes('最近消息'))
})

test('only a bare bot mention triggers automatic history even in reply-all groups',async t=>{
  const {calls,make,respond,build}=fixture(t)
  respond([{content:'历史'}])
  for (const [text,props] of [
    ['@_user_1 统计订单'],['@_user_2',{mentions:[user]}],['？',{mentions:[]}],
    ['@小助手',{mentions:[{...bot,id:'ou_different'}]}],['@小助手2',{mentions:[]}],
    ['@_user_1',{chat_id:'oc_free'}],['@_user_1',{chat_type:'p2p'}],['@_user_1',{create_time:'invalid'}],
  ]) assert.doesNotMatch(await build(await make(text,props)),/历史/)
  assert.equal(calls.length,0)
  for(const [text,props] of [['@小助手！',{mentions:[]}],['@小助手 @小助手机器人',{mentions:[bot,user]}],
    ['@_user_1 @_user_2',{mentions:[bot,user]}]]) assert.match(await build(await make(text,props)),/历史/)
  assert.equal(calls.length,3)
  const first=await make('明确请求')
  await build(first,await make())
  assert.equal(calls.length,3)
})

test('Lark quotes take priority in all chats, validate ids and never fall through to unrelated history',async t=>{
  const {calls,respond,make,build,channel}=fixture(t)
  respond([{message_id:'om_other',content:'不相关'},{message_id:'om_reply',sender:{name:'张三'},content:'报价'+'a'.repeat(4300)}])
  const q=await make(undefined,{parent_id:'om_reply',root_id:'om_root'})
  const text=await build(q)
  assert.match(text,/张三.*[\s\S]*报价/)
  assert.doesNotMatch(text,/不相关|a{4000}/)
  assert.equal(calls[0][1],'+messages-mget')
  assert.equal(calls[0][calls[0].indexOf('--message-ids')+1],'om_reply')
  respond([{message_id:'om_reply',chat_id:'oc_b',content:'跨群机密'}])
  const result=await build(await make('问',{chat_type:'p2p',root_id:'om_reply'}))
  assert.doesNotMatch(result,/跨群机密/)
  assert.match(result,/读取失败/)
  await build(await make(undefined,{reply_to:'om_bad && test'}))
  assert.equal(calls.length,2)
  channel._run=async()=>{throw Error('secret')}
  const failed=await build(q)
  assert.match(failed,/读取失败/)
  assert.doesNotMatch(failed,/secret/)
  assert.match(await build(await make()),/@_user_1/)
})

test('settings support default, scoped zero, reset, durable edits and optimistic concurrency',async t=>{
  const {make,respond,build,channel,options,calls}=fixture(t)
  const ctx=channel.chatContext
  assert.ok(ctx)
  const first=ctx.read()
  assert.equal(first.count,3)
  const saved=ctx.save({version:first.version,count:5,overrides:{oc_a:0,oc_b:50}})
  assert.throws(()=>ctx.save({version:first.version,count:6}),/刷新/)
  for(const count of [-1,51,1.5,'',false,null])assert.throws(()=>ctx.save({version:saved.version,count}))
  assert.throws(()=>ctx.save({version:saved.version,overrides:{invalid:0}}))
  const read=new LarkChannel(options).chatContext.read()
  assert.deepEqual(read,saved)
  respond([{content:'历史'}])
  const a=await make()
  assert.doesNotMatch(await build(a),/历史/)
  await build(await make(undefined,{chat_id:'oc_b'}))
  assert.equal(calls[0][calls[0].indexOf('--page-size')+1],'50')
  ctx.save({version:read.version,overrides:{oc_b:50}})
  assert.match(await build(a),/历史/)
  assert.equal(calls[1][calls[1].indexOf('--page-size')+1],'6')
  channel.applySettings({profile:'cli_changed'})
  assert.deepEqual(ctx.read().overrides,{})
})

test('on-demand history never accepts a foreign chat or more than 20 messages',async t=>{
  const {make,respond,channel,calls}=fixture(t)
  respond(Array.from({length:35},(_,i)=>({message_id:'om_'+i,content:'内容'+i})))
  const data=await channel.chatContext.recent(await make('问',{chat_id:'oc_free'}))
  assert.equal(data.messages.length,20)
  assert.equal(calls[0][calls[0].indexOf('--chat-id')+1],'oc_free')
  assert.equal(calls[0][calls[0].indexOf('--page-size')+1],'20')
})

test('web and Owner share versioned overrides with group-only suggestions',async t=>{
  const {channel}=fixture(t)
  const ctx=channel.chatContext
  let route
  ctx.register({register:r=>{route=r}},()=>[{kind:'groups',id:'oc_a',name:'群A'},{kind:'users',id:'ou_u'}])
  assert.equal(route.auth,'required')
  async function web(body) {
    const {Readable}=await import('node:stream')
    const req=Object.assign(Readable.from(body?[Buffer.from(JSON.stringify(body))]:[]),{
      method:body?'POST':'GET',headers:{'content-type':'application/json'}})
    let result
    await route.handler(req,{setHeader(){},end(value){result=JSON.parse(value)}})
    return result
  }
  const page=await web()
  assert.equal(page.ok,true)
  assert.deepEqual(page.groups.map(g=>g.id),['oc_a'])
  const v=ctx.manage({action:'set_group',chatId:'oc_a',count:0},page.version)
  assert.equal((await web({version:page.version,count:4})).ok,false)
  const next=await web({version:v.version,count:9})
  assert.equal(next.count,9)
  assert.equal(next.overrides.oc_a,0)
  assert.deepEqual(ctx.manage({action:'reset_group',chatId:'oc_a'},next.version).overrides,{})
})

test('structured post mentions preserve the bot and distinguish other content, with event provenance',async t=>{
  const {make,build,respond,calls}=fixture(t)
  respond([{content:'历史'}])
  const post = extra=>({message_type:'post',content:JSON.stringify({title:'',content:[[
    {tag:'at',user_id:'ou_bot',user_name:'小助手'},...extra,
  ]]})})
  const bare=await make('',post([]))
  assert.match(bare.text,/@/)
  const input=await build(bare)
  assert.match(input,/历史/)
  assert.match(input,/om_now/)
  assert.match(input,/ou_u/)
  assert.match(input,/oc_a/)
  const task=await build(await make('',post([{tag:'text',text:'明确的请求'}])))
  assert.match(task,/明确的请求/)
  assert.equal(calls.length,1)
})

test('quoted messages in a batch are read together, each attached to its own text',async t=>{
  const {make,respond,calls,build}=fixture(t)
  respond([{message_id:'om_r2',content:'第二原文'},{message_id:'om_r1',content:'第一原文'}])
  const task=await build(await make('第一问',{reply_to:'om_r1'}),await make('第二问',{message_id:'om_2',root_id:'om_r2'}))
  assert.equal(calls.length,1)
  assert.equal(calls[0][calls[0].indexOf('--message-ids')+1],'om_r1,om_r2')
  assert.match(task,/第一原文[\s\S]*第一问[\s\S]*第二原文[\s\S]*第二问/)
})
