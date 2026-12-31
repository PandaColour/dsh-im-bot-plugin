import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { TaskOrchestrator } from '../src/orchestrator.js'
import { MemoryStore } from '../src/store.js'

const answer = (text, more) => ({ action: Boolean(text), reply_text: text, continue: more })
const result = value => ({ ok: true, text: typeof value === 'string' ? value : JSON.stringify(value) })
const group = { channelId: 'lark', conversationId: 'g', messageId: 'one', kind: 'group', text: '帮我查一下', principal: {id:'u'} }

function setup(t, responses, config = {}) {
  const workspace = fs.mkdtempSync(path.join(os.tmpdir(), 'im-rounds-'))
  const sent = [], turns = [], starts = []
  const channel = { id: 'lark', privateGroups: new Set(), async send(_, p) { sent.push(p) } }
  const session = (id, text) => {
    turns.push({ id, text })
    const response = responses[turns.length - 1]
    return {
      sessionId: id,
      result: response?.promise || Promise.resolve(response?.ok === false ? response : result(response)),
      followup: async next => session(id, next),
    }
  }
  const runtime = {
    async start(input) { starts.push(input); return session(input.sessionId || 'A', input.text) },
    async cancel() {},
  }
  const bot = new TaskOrchestrator({
    channel, runtime, store: new MemoryStore(), config,
    workspaces: { ensure: async () => workspace },
    branch: { available: true, fork: async () => 'B' },
  })
  t.after(async () => { await bot.shutdown(); fs.rmSync(workspace, { recursive: true, force: true }) })
  return { bot, sent, turns, channel, starts }
}

for (const more of [undefined, false]) {
  test('normal group first reply promising work continues once even with continue=' + more, async t => {
    const { bot, turns, sent, starts } = setup(t, [answer('收到，下一轮我会查数据', more), answer('仍在处理中')])
    const job = await bot.handleIncoming(group)
    assert.equal(turns.length, 2)
    assert.equal(starts.length, 1)
    assert.match(turns[0].text, /"continue": true/)
    assert.match(turns[1].text, /执行任务/)
    assert.equal(job.command, group.text)
    assert.equal(job.status, 'done')
    assert.deepEqual(sent.map(s => s.text), ['收到，下一轮我会查数据', '仍在处理中'])
    assert.equal(bot.store.listTasks().length, 1)
  })
}

test('only model replies request Markdown in intermediate and final turns', async t => {
  const { bot, sent } = setup(t, [answer('**进度**', true), answer('## 结果', false)])
  await bot.handleIncoming(group)
  await bot.send(group, { text: '## notification' })
  assert.deepEqual(sent.map(p => [p.text, p.format]), [
    ['**进度**', 'markdown'], ['## 结果', 'markdown'], ['## notification', undefined],
  ])
  assert.deepEqual(sent.map(p => p.replyTo), ['one', 'one', undefined])
})

test('ordinary group small talk ends immediately', async t => {
  const { bot, turns } = setup(t, [answer('不用谢！', false)])
  await bot.handleIncoming(group)
  assert.equal(turns.length, 1)
  assert.match(turns[0].text, /快速回复/)
})

test('a first-round promise to verify advances only an ordinary group and only once', async t => {
  for (const promise of ['收到，我马上核实', '我这边立即帮你核实', '这就去核实']) {
    const { bot, turns, sent } = setup(t, [answer(promise, false), answer(promise), answer('多余')])
    const task = await bot.handleIncoming(group)
    assert.equal(task.status, 'done')
    assert.equal(turns.length, 2, promise)
    assert.deepEqual(sent.map(p => p.text), [promise, promise])
  }
  for (const text of ['我无法马上核实', '请你马上核实', '收到，我已经核实']) {
    const { bot, turns } = setup(t, [answer(text), answer('多余')])
    await bot.handleIncoming(group)
    assert.equal(turns.length, 1, text)
  }
})

for (const style of ['private', 'privateGroup']) {
  test(style + ' skips automatic promise and first-round hint, supports explicit silent continuation', async t => {
    const { bot, turns, channel, sent } = setup(t, [answer('收到，我马上核实'), answer('', true), answer('完成')])
    const incoming = { ...group, kind: style === 'private' ? 'private' : 'group' }
    if (style === 'privateGroup') channel.privateGroups.add('g')
    await bot.handleIncoming(incoming)
    assert.equal(turns.length, 1)
    assert.equal(turns[0].text, incoming.text)
    await bot.handleIncoming({ ...incoming, messageId: 'two' })
    assert.equal(turns.length, 3)
    assert.deepEqual(sent.map(s => s.text), ['收到，我马上核实', '完成'])
    assert.deepEqual(sent.map(s => s.replyTo), ['one', 'two'])
  })
}

test('corrections stay separate from the business round cap and intermediate replies send once', async t => {
  const { bot, turns, sent } = setup(t, [
    'bad', { ...answer('处理中', true), files: ['a'] }, 'bad', answer('结果', true), answer('多余'),
  ], { maxContinueRounds: 2, formatCorrectionAttempts: 1 })
  const task = await bot.handleIncoming(group)
  assert.equal(turns.length, 4)
  assert.match(turns[1].text, /格式纠正/)
  assert.match(turns[3].text, /格式纠正/)
  assert.equal(task.status, 'failed')
  assert.equal(sent.length, 3)
  assert.deepEqual(sent.slice(0, 2).map(p => p.text), ['处理中', '结果'])
  assert.match(sent[2].text, /续轮上限.*2 轮/)
  assert.deepEqual(sent[0].files, ['a'])
})

test('a silent foreground continuation at the cap reports failure instead of succeeding', async t => {
  const { bot, turns, sent } = setup(t, [answer('', true)], { maxContinueRounds: 1 })
  const task = await bot.handleIncoming({ ...group, kind: 'private' })
  assert.equal(turns.length, 1)
  assert.equal(task.status, 'failed')
  assert.equal(sent.length, 1)
  assert.match(sent[0].text, /任务未完成.*续轮上限.*1 轮/)
})

test('defaults to five business rounds and never retries the original task after partial delivery', async t => {
  const first = setup(t, Array(7).fill(answer('继续', true)))
  await first.bot.handleIncoming(group)
  assert.equal(first.turns.length, 5)
  const second = setup(t, [answer('收到', true), { ok: false, error: 'oops' }])
  const job = await second.bot.handleIncoming(group)
  assert.equal(job.status, 'failed')
  assert.equal(second.starts.length, 1)
  assert.equal(second.sent.filter(p => p.text === '收到').length, 1)
})

test('branch continues on A, B handles new work, cancellation stops further turns', async t => {
  const pending = Promise.withResolvers()
  const { bot, turns, sent } = setup(t, [answer('收到', true), pending, answer('B 的回答')])
  const a = bot.handleIncoming(group)
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(turns.length, 2)
  const fork = await bot.forkForSession('A')
  assert.equal(fork.activated, true)
  const job = await a
  await bot.handleIncoming({ ...group, messageId: 'two' })
  await bot.cancel(job.id)
  pending.resolve(result(answer('不应发送', true)))
  await new Promise(resolve => setImmediate(resolve))
  assert.deepEqual(turns.map(turn => turn.id), ['A', 'A', 'B'])
  assert.equal(bot.store.getConversation('lark:g').sessionId, 'B')
  assert.equal(job.status, 'canceled')
  assert.ok(!sent.some(p => p.text === '不应发送'))
  assert.deepEqual(sent.map(p => p.replyTo), ['one', 'one', 'two', 'one'])
})

test('the configured business round cap stays between one and ten', async t => {
  const replies = Array(12).fill(answer('继续', true))
  const single = setup(t, replies, { maxContinueRounds: 0 })
  await single.bot.handleIncoming(group)
  assert.equal(single.turns.length, 1)
  assert.equal(single.turns[0].text, group.text)
  const many = setup(t, replies, { maxContinueRounds: 99 })
  await many.bot.handleIncoming(group)
  assert.equal(many.turns.length, 10)
  assert.match(many.turns[9].text, /最后一轮/)
})

test('a failed expert receipt prevents false success and original-turn retry', async t => {
  for (const response of [answer('已全部完成'), { ok: false, error: 'interrupted' }]) {
    const { bot, starts, sent } = setup(t, [response, answer('重试')])
    const start = bot.runtime.start
    bot.runtime.start = input => {
      input.task.experts = { audit: { status: 'failed', summary: '证据不足' } }
      return start(input)
    }
    await bot.handleIncoming(group)
    assert.equal(starts.length, 1)
    assert.doesNotMatch(sent.at(-1).text, /全部完成|重试/)
    assert.match(sent.at(-1).text, /证据不足|interrupted/)
  }
})

test('explicit expert requests never accept a main-agent success without an expert receipt', async t => {
  const { bot, sent } = setup(t, [answer('已成功')])
  bot.registry = { list: () => [{ id: 'audit', keywords: [] }], isOwner: () => false }
  const task = await bot.handleIncoming({ ...group, text: '/expert audit 分析数据' })
  assert.equal(task.status, 'failed')
  assert.match(sent.at(-1).text, /回执/)
  assert.doesNotMatch(sent.at(-1).text, /已成功/)
})

test('a group can hand off before acknowledging an explicit expert request, then delegate in A', async t => {
  const first = Promise.withResolvers()
  const {bot, starts, turns, sent} = setup(t, [first,answer('分析结果')])
  bot.registry = {list:()=>[{id:'audit',keywords:[]}],isOwner:()=>false}
  const mounted = []
  bot.runtime.beginBusiness = task => {
    mounted.push([task.sessionId, task._round, task._ackOnly, task._requests[0].id])
    task.experts = {audit:{status:'completed'}}
  }
  const a = bot.handleIncoming({...group,text:'/expert audit 分析数据'})
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(starts[0].task._ackOnly,true)
  assert.match(turns[0].text,/回复进度前.*branch_fork/)
  assert.match(turns[0].text,/p90/)
  assert.deepEqual(sent,[])
  const handoff = await bot.forkForSession('A')
  assert.equal(handoff.activated,true)
  const job = await a
  assert.equal(sent.length,1)
  assert.match(sent[0].text,/转后台执行/)
  first.resolve(result(answer('收到，准备分析',true)))
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(job.status,'done')
  assert.deepEqual(mounted,[['A',2,false,'audit']])
  assert.deepEqual(turns.map(turn=>turn.id),['A','A'])
  assert.deepEqual(sent.slice(1).map(item=>item.text),['收到，准备分析','分析结果'])
  assert.ok(sent.every(item=>item.replyTo==='one'))
  assert.equal(bot.store.getConversation('lark:g').sessionId,'A')
})

test('a short group request starts business after acknowledgement without a fork or duplicate progress', async t => {
  const {bot, starts, turns, sent} = setup(t,[answer('我来查询',true),answer('结果')])
  bot.registry = {list:()=>[{id:'audit',keywords:['查一下']}],isOwner:()=>false}
  bot.runtime.beginBusiness = task => {
    assert.equal(sent.length,1)
    assert.equal(task._requests[0].id,'audit')
    task.experts = {audit:{status:'completed'}}
  }
  const task = await bot.handleIncoming(group)
  assert.equal(task.status,'done')
  assert.equal(task.runtimeType,'default')
  assert.equal(starts.length,1)
  assert.equal(turns.length,2)
  assert.deepEqual(sent.map(item=>item.text),['我来查询','结果'])
})

test('a branch that still requests another round at the cap fails and cannot be restored', async t => {
  const first = Promise.withResolvers()
  const {bot, sent, turns} = setup(t, [first,answer('仍需继续',true)],{maxContinueRounds:2})
  const pending = bot.handleIncoming(group)
  await new Promise(resolve=>setImmediate(resolve))
  await bot.forkForSession('A')
  const task = await pending
  first.resolve(result(answer('稍后给出结论',true)))
  await new Promise(resolve=>setImmediate(resolve))
  assert.equal(turns.length,2)
  assert.equal(task.status,'failed')
  assert.match(sent.at(-1).text,/续轮上限/)
  assert.equal(sent.at(-1).replyTo,'one')
  assert.equal(bot.store.getConversation('lark:g').sessionId,'')
  assert.equal(bot.store.getConversation('lark:g').pendingBranchJobId,undefined)
})

test('the five-minute timer restarts per foreground round and never re-promotes a branch', async t => {
  t.mock.timers.enable({apis:['setTimeout']})
  const one = Promise.withResolvers(), two = Promise.withResolvers()
  const {bot, turns, sent} = setup(t,[one,two])
  const pending = bot.handleIncoming(group)
  const flush = () => new Promise(resolve=>setImmediate(resolve))
  await flush()
  t.mock.timers.tick(240_000)
  one.resolve(result(answer('稍后给你结果',true)))
  await flush()
  assert.equal(turns.length,2)
  t.mock.timers.tick(60_001)
  await flush()
  assert.equal(bot.taskForSession('A').status,'running')
  t.mock.timers.tick(240_000)
  await flush()
  const task = await pending
  assert.equal(task.status,'background')
  assert.equal(task.forkTrigger,'timeout')
  t.mock.timers.tick(300_000)
  two.resolve(result(answer('完成')))
  await flush()
  assert.equal(sent.filter(item=>item.text.includes('branch jobID')).length,1)
  assert.equal(bot.store.getConversation('lark:g').sessionId,'A')
})
