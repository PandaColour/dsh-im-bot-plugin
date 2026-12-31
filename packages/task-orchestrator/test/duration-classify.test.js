import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { FileStore, MemoryStore } from '../src/store.js'
import { DurationStats } from '../src/duration-stats.js'
import { ChatHistory } from '../src/history.js'
import { TaskOrchestrator } from '../src/orchestrator.js'
import { WorkspaceManager } from '../src/workspace.js'

function batch(prompt) {
  return prompt.split('\n').filter(line => line.startsWith('{"job_id":')).map(line => JSON.parse(line))
}

function classified(prompt, conclusion) {
  const categories = Object.fromEntries(batch(prompt).map(row => [row.job_id, '分析报告']))
  return { ok: true, text: JSON.stringify({ categories, conclusion }) }
}

test('duration stats classifies after ten branches with a new headless session', async () => {
  const workspace = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-duration-classify-'))
  const store = new MemoryStore()
  const conversation = { channelId: 'test', conversationId: 'chat', principal: { id: 'u', isOwner: false } }
  for (let i = 0; i < 10; i += 1) {
    const id = `task_${i}`
    store.setTask(id, {
      id, conversationKey: 'test:chat', runtimeType: 'branch', status: 'done',
      startedAt: `2026-12-11T10:0${i}:00.000Z`, finishedAt: `2026-12-11T10:1${i}:00.000Z`,
      command: `生成日报 ${i}`, alias: '', workspace, conversation,
    })
  }
  const calls = []
  const stats = new DurationStats({
    store,
    classifier: async input => {
      calls.push(input)
      return classified(input.prompt, '报告任务耗时最长。')
    },
  })
  await stats.record(store.getTask('task_9'))
  assert.equal(calls.length, 1)
  assert.match(calls[0].prompt, /task_9/)
  assert.equal(store.getTask('task_9').category, '分析报告')
  const doc = fs.readFileSync(path.join(workspace, '任务耗时参考.md'), 'utf8')
  assert.match(doc, /报告任务耗时最长/)
  assert.match(doc, /分析报告/)
})

test('classifies each cumulative milestone even when previous classification is still running', async t => {
  const workspace = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-branch-count-'))
  t.after(() => fs.rmSync(workspace, { recursive: true, force: true }))
  const store = new MemoryStore()
  const prompts = []
  const stats = new DurationStats({ store, classifier: async ({ prompt }) => {
    prompts.push(prompt)
    return classified(prompt, '上批结论' + prompts.length)
  } })
  for (let i = 1; i <= 151; i++) {
    const task = {
      id: 'job' + i, conversationKey: 'test:chat', workspace, runtimeType: 'branch', status: 'done',
      startedAt: new Date(i * 60000).toISOString(), finishedAt: new Date(i * 60000 + 30000).toISOString(),
    }
    store.setTask(task.id, task)
    if ([9, 10, 49, 50, 99, 100, 149, 150, 151].includes(i)) stats.record(task)
  }
  await new Promise(resolve => setImmediate(resolve))
  const batches = prompts.map(batch)
  assert.deepEqual(batches.map(rows => rows.length), [10, 40, 50, 50])
  assert.deepEqual(batches.map(rows => rows[0].job_id), ['job10', 'job50', 'job100', 'job150'])
  assert.equal(new Set(batches.flat().map(r => r.job_id)).size, 150)
  for (let i = 1; i < prompts.length; i++) assert.ok(prompts[i].includes('上批结论' + i))
  assert.equal(batches[0][0].耗时, '30 秒')
  assert.match(fs.readFileSync(path.join(workspace, '任务耗时参考.md'), 'utf8'), /中位：30 秒/)
})

function fixture(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'im-stats-'))
  const channel = { id: 'lark', profile: 'test', async send() {} }
  const store = new MemoryStore()
  const history = new ChatHistory(root)
  const workspaces = new WorkspaceManager({ root })
  const conversation = {
    channelId: 'lark', conversationId: 'team', kind: 'group', key: 'lark:team',
    principal: { id: 'user', isOwner: false }, metadata: { conversationTitle: '运营群' },
  }
  const workspace = workspaces.resolve(conversation)
  fs.mkdirSync(workspace, { recursive: true })
  const doc = path.join(workspace, '任务耗时参考.md')
  const state = path.join(workspace, '.duration-stats.json')
  t.after(() => { history.close(); fs.rmSync(root, { recursive: true, force: true }) })
  function add(i, overrides = {}) {
    const task = {
      id: 't' + i, conversationKey: conversation.key, conversation, workspace,
      runtimeType: 'branch', status: 'done', command: 'command-' + i, messageId: 'm' + i,
      startedAt: new Date(i * 60000).toISOString(), finishedAt: new Date(i * 60000 + 30000).toISOString(),
      ...overrides,
    }
    store.setTask(task.id, task)
    return task
  }
  return { store, channel, history, workspaces, conversation, workspace, doc, state, add }
}

test('duration reports and classification redact credentials without editing chat history', async t => {
  const { store, channel, history, conversation, add, doc, state } = fixture(t)
  conversation.metadata.conversationTitle = '测试组 口令=hiddenName'
  history.record(channel, conversation, 'user', { text: '之前的需求 TOKEN=hiddenUser', messageId: 'a' })
  history.record(channel, conversation, 'bot', { text: '上次 Bearer hiddenReply' })
  const historySeq = history.record(channel, conversation, 'user', { text: '本次需求', messageId: 'm1' })
  fs.writeFileSync(state, JSON.stringify({ conclusion: '上次结论 secret=hiddenConclusion' }))
  const first = add(1, { historySeq, command: '采集 password=hiddenPass', category: '采集 密钥：hiddenType' })
  add(2, { command: '', alias: '核查 api_key=hiddenAlias' })
  for (let i = 3; i <= 10; i++) add(i)
  let prompt
  const stats = new DurationStats({
    store, contextFor: task => history.beforeTask(channel, task),
    classifier: async input => {
      prompt = input.prompt
      const categories = Object.fromEntries(batch(prompt).map(row => [row.job_id, '查询 token=hiddenResult']))
      return { ok: true, text: JSON.stringify({ categories, conclusion: '建议提前执行 凭证=hiddenAdvice' }) }
    },
  })
  stats.refresh(first)
  assert.doesNotMatch(fs.readFileSync(doc, 'utf8'), /hidden/)
  await stats.record(first)
  assert.match(prompt, /上次结论/)
  assert.match(prompt, /核查/)
  assert.match(prompt, /采集.*之前的需求.*上次/)
  assert.doesNotMatch(prompt, /hidden/)
  assert.match(store.getTask('t1').category, /查询/)
  assert.doesNotMatch(store.getTask('t1').category, /hidden/)
  assert.doesNotMatch(fs.readFileSync(state, 'utf8'), /hidden/)
  const report = fs.readFileSync(doc, 'utf8')
  assert.match(report, /建议提前执行/)
  assert.doesNotMatch(report, /hidden/)
  assert.deepEqual(history.beforeTask(channel, first).map(row => row.text), ['之前的需求 TOKEN=hiddenUser', '上次 Bearer hiddenReply'])
})

test('only new jobs receive labels, validation failure keeps state and waits an hour for a new completion', async t => {
  const { store, add, state, doc } = fixture(t)
  let now = 10000
  let calls = 0
  const stats = new DurationStats({ store, clock: () => now, classifier: async ({ prompt }) => {
    calls++
    if (calls === 1) return classified(prompt, '第一次的建议')
    if (calls === 2) return { ok: false }
    if (calls === 3) return { ok: true, text: '{"categories":{"t11":"未完整"},"conclusion":"忽略"}' }
    if (calls === 4) return { ok: true, text: 'not JSON' }
    const result = JSON.parse(classified(prompt, '第二次的建议').text)
    result.categories.t1 = '不应修改'
    return { ok: true, text: JSON.stringify(result) }
  } })
  for (let i = 1; i <= 10; i++) await stats.record(add(i))
  for (let i = 11; i <= 50; i++) await stats.record(add(i))
  now += 3599999
  await stats.record(add(51))
  assert.equal(calls, 2)
  for (const i of [52, 53]) {
    now += 3600000
    await stats.record(add(i))
    assert.equal(JSON.parse(fs.readFileSync(state)).lastClassified, 10)
    assert.equal(store.getTask('t11').category, undefined)
    assert.match(fs.readFileSync(doc, 'utf8'), /第一次的建议/)
    assert.equal(JSON.parse(fs.readFileSync(state)).lastAttempt, now)
  }
  now += 3600000
  await stats.record(add(54, { status: 'canceled' }))
  assert.equal(calls, 4)
  await stats.record(add(55))
  assert.equal(calls, 5)
  assert.equal(store.getTask('t1').category, '分析报告')
  assert.equal(store.getTask('t11').category, '分析报告')
  assert.equal(JSON.parse(fs.readFileSync(state)).lastClassified, 50)
  assert.match(fs.readFileSync(doc, 'utf8'), /第二次的建议/)
})

test('each job uses its own pre-trigger history, scoped by thread and bot, without recalled or future messages', async t => {
  const { store, channel, history, workspaces, conversation, doc, add } = fixture(t)
  const prompts = []
  const runtime = { backgroundFor: () => async ({ prompt, responseRoot, conversationId, conversation: binding }) => {
    assert.equal(responseRoot, workspaces.root)
    assert.equal(conversationId, conversation.conversationId)
    assert.deepEqual(binding, conversation)
    prompts.push(prompt)
    return classified(prompt, '适合提前转后台')
  } }
  const bot = new TaskOrchestrator({ store, channel, history, workspaces, runtime })
  const write = (text, id, chat = conversation, ch = channel) =>
    history.record(ch, chat, 'user', { text, messageId: id })
  write('另一群不应出现', 'a', { ...conversation, conversationId: 'team2' })
  write('另一机器人不应出现', 'b', conversation, { ...channel, profile: 'other' })
  write('私聊不应出现', 'c', { ...conversation, kind: 'private' })
  write('已撤回不应出现', 'd')
  history.change(channel, { conversationId: 'team', messageId: 'd' }, 'recalled')
  write('之前的需求', 'msg0')
  history.record(channel, conversation, 'bot', { text: '之前的回复' })
  for (let i = 1; i <= 10; i++) {
    const historySeq = write('当前请求' + i, 'm' + i)
    await bot.durationStats.record(add(i, { historySeq }))
  }
  write('以后的消息', 'future')
  assert.equal(prompts.length, 1)
  const rows = batch(prompts[0])
  const first = JSON.stringify(rows.find(row => row.job_id === 't1'))
  assert.match(first, /之前的需求.*之前的回复/)
  assert.doesNotMatch(first, /当前请求/)
  assert.match(JSON.stringify(rows[0]), /当前请求9/)
  assert.doesNotMatch(prompts[0], /不应出现|以后的消息/)
  assert.doesNotMatch(fs.readFileSync(doc, 'utf8'), /之前的需求|当前请求|command-/)
})

test('ensuring the workspace rebuilds a start-ordered 50-job document without invoking classification', async t => {
  const { store, add, doc, state, channel, conversation, workspaces } = fixture(t)
  let calls = 0
  const runtime = {
    backgroundFor: () => async () => { calls++ },
    async start() { return { sessionId: 's', result: Promise.resolve({ ok: true, text: '{"action":false}' }) } },
  }
  const bot = new TaskOrchestrator({ store, channel, workspaces, runtime })
  add(1, { finishedAt: new Date(60000000).toISOString(), category: '过早开始' })
  for (let i = 2; i <= 51; i++) add(i, { category: '视频生成' })
  for (const [i, status] of ['canceled', 'failed', 'interrupted'].entries()) add(54 + i, {
    status, startedAt: new Date().toISOString(), finishedAt: new Date().toISOString(), category: '应排除',
  })
  add(52, { runtimeType: 'default', category: '应排除' })
  add(53, { conversationKey: 'lark:other', category: '应排除' })
  fs.writeFileSync(state, JSON.stringify({ lastClassified: 10, conclusion: '保留上一版结论' }))
  for (const messageId of ['1', '2']) {
    fs.writeFileSync(doc, 'stale')
    await bot.handleIncoming({ ...conversation, text: 'hi', messageId })
    const text = fs.readFileSync(doc, 'utf8')
    assert.match(text, /群「运营群」/)
    assert.match(text, /样本：50 次/)
    assert.match(text, /保留上一版结论/)
    assert.match(text, /视频生成 \| 50 \| 30 秒 \| 30 秒 \| 30 秒/)
    assert.doesNotMatch(text, /应排除|过早开始|stale/)
  }
  assert.equal(calls, 0)
})

test('late completions enter the next batch in start order and persist together', async t => {
  const { workspace, add } = fixture(t)
  const store = new FileStore(path.join(workspace, 'jobs.json'))
  const batches = []
  const stats = new DurationStats({ store, classifier: async ({ prompt }) => {
    batches.push(batch(prompt))
    return classified(prompt, '测试结论')
  } })
  for (let i = 1; i <= 50; i++) {
    const task = add(i, i === 11 ? { startedAt: new Date(0).toISOString() } : {})
    store.setTask(task.id, task)
    if (i === 10) await stats.record(task)
  }
  const flush = t.mock.method(store, '_flush')
  await stats.record(store.getTask('t50'))
  assert.equal(batches[1].at(-1).job_id, 't11')
  assert.equal(flush.mock.callCount(), 1)
  const persisted = new FileStore(store.file)
  assert.equal(persisted.listTasks().filter(task => task.category === '分析报告').length, 50)
})
