import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import { ChatHistory } from '../src/history.js'
import { TaskHub } from '../src/hub.js'
import { MemoryStore } from '../src/store.js'

function setup(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'im-history-'))
  const history = new ChatHistory(root)
  const hub = new TaskHub({
    history, store: new MemoryStore(), runtime: {},
  })
  const channel = { id: 'lark', profile: 'cli_test', async send() {} }
  const bot = hub.forChannel(channel, { root })
  let route
  history.register({ register(value) { route = value } }, hub)
  assert.equal(route.auth, 'required')
  t.after(() => { history.close(); fs.rmSync(root, { recursive: true, force: true }) })
  return { history, bot, channel, hub, root, query: (params = {}, method = 'GET') => {
    let result
    route.handler({ method, url: route.path + '?' + new URLSearchParams({channel:'lark', ...params}) },
      { setHeader(){}, end(body){ result = JSON.parse(body) } })
    return result
  } }
}

const msg = (id, kind = 'private', isOwner = false) => ({
  channelId:'lark', conversationId:'chat' + id, messageId:id, kind, text:'/status',
  principal:{id:'alice',isOwner}, metadata:{ sessionWebhook:'do-not-expose' },
})

test('accepted commands and delivered replies are isolated by application, channel and identity', async t => {
  const { bot, query, channel, hub, root } = setup(t)
  for (const input of [msg('1','private',true), msg('2'), msg('3','group',true), msg('3','group',true)]) {
    await bot.handleIncoming(input)
  }
  const threads = query().threads
  assert.deepEqual(threads.map(c=>c.kind), ['group','other','owner'])
  const thread = threads[0].thread
  const data = query({thread})
  assert.deepEqual(data.messages.map(m=>m.text), ['/status','当前没有后台任务。'])
  assert.equal(data.messages[0].sender, 'alice')
  assert.equal(data.messages[1].role, 'bot')
  assert(!JSON.stringify([threads,data]).includes('do-not-expose'))
  assert.equal(query({kind:'owner'}).threads.length, 1)
  hub.forChannel({id:'qq',appId:'cli_test'}, {root:path.join(root,'qq')})
  assert.deepEqual(query({channel:'qq',thread}).messages, [])
  channel.profile = 'cli_other'
  assert.deepEqual(query({thread}).messages, [])
  assert.equal(query({channel:'web'}).ok,false)
  assert.equal(query({},'POST').ok,false)
})

test('edits, recalls, delivery errors and removed groups are reflected in history', async t => {
  const {bot, channel, query} = setup(t)
  const input = msg('x','group')
  await bot.handleIncoming(input)
  const thread = query().threads[0].thread
  bot.handleUpdated({...input,text:'修改'})
  assert.equal(query({thread}).messages[0].text,'修改')
  await bot.handleRecall(input)
  bot.handleUpdated({...input,text:'迟到的编辑'})
  assert.equal(query({thread}).messages[0].state,'recalled')
  assert.equal(query({thread}).messages[0].text,'')
  channel.send = async () => { throw Error('offline') }
  await assert.rejects(bot.send(input,{text:'not sent'}))
  assert.equal(query({thread}).messages.length,2)
  await bot.handleGroupRemoved(input)
  assert.deepEqual(query().threads,[])
})

test('full content survives restarts and older pages do not overlap', async t => {
  const {bot,query,history,root,channel} = setup(t)
  const input = msg('1')
  for(let i=0;i<57;i++) await bot.send(input,{text:i+'文'.repeat(601)})
  const {thread} = query().threads[0]
  const recent = query({thread})
  const older = query({thread,before:recent.next})
  const all = [...older.messages,...recent.messages]
  assert.equal(all.length,57)
  assert.equal(all[0].text,'0'+'文'.repeat(601))
  assert.equal(all.at(-1).text,'56'+'文'.repeat(601))
  assert.equal(query({thread,before:'-1'}).ok,false)
  history.close()
  const reopened = new ChatHistory(root)
  try { assert.equal(reopened.read(channel,{thread}).messages.length,50) }
  finally { reopened.close() }
})

test('regular turns capture full input and only public replies, including attachment markers', async t => {
  const { bot, query, root } = setup(t)
  bot.workspaces.ensure = async () => root
  const text = '  ' + '完整正文'.repeat(150)
  let action = true
  bot.runtime.start = async () => ({
    sessionId: 'session', result: Promise.resolve({ ok:true, text:JSON.stringify({
      action, reply_text:action?'答复':'do not send', files:['/some/private/path'],
    }) }),
  })
  await bot.handleIncoming({...msg('x'),text})
  action = false
  await bot.handleIncoming({...msg('x'),messageId:'2',text:'不用回复'})
  const {thread} = query().threads[0]
  const {messages} = query({thread})
  assert.deepEqual(messages.map(row=>row.text), [text, '答复\n[文件 × 1]', '不用回复'])
})

test('conversation pagination includes each conversation once even with many messages', async t => {
  const { bot, query } = setup(t)
  for (let i=1;i<=52;i++) await bot.handleIncoming(msg(String(i),'group'))
  const first = query({kind:'group'})
  assert.equal(first.threads.length,50)
  const last = query({kind:'group',before:first.next})
  assert.deepEqual(last.threads.map(row=>row.peer),['chat2','chat1'])
  assert.equal(last.next,null)
})

test('branch context requires the recorded trigger sequence even for a matching message ID', t => {
  const {history,channel} = setup(t)
  const conversation = msg('trigger')
  history.record(channel,conversation,'user',{text:'earlier',messageId:'other'})
  const historySeq = history.record(channel,conversation,'user',{text:'target',messageId:'trigger'})
  const task = {conversation,messageId:'trigger'}
  assert.deepEqual(history.beforeTask(channel,task), [])
  assert.deepEqual(history.beforeTask(channel,{...task,historySeq}).map(row=>row.text), ['earlier'])
  assert.deepEqual(history.beforeTask(channel,{...task,historySeq:historySeq-1}), [])
})
