import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { SCHEDULE_CLI_SECTION } from '../src/scheduled.js'
import { TaskHub } from '../src/hub.js'
import { MemoryStore } from '../src/store.js'
import { ScheduleManager } from '../src/scheduler.js'

test('schedule writes a workspace scheduled.json task', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-schedule-'))
  const added = []
  const scheduler = { add(input) { added.push(input); return { id: 'st_1', ...input } } }
  const channel = { id: 'test', async send() {} }
  const hub = new TaskHub({
    runtime: {}, store: new MemoryStore(),
    config: {}, scheduler,
  })
  const orchestrator = hub.forChannel(channel, { root })
  const conversation = {
    channelId: 'test', conversationId: 'chat',
    principal: { id: 'u', isOwner: false }, kind: 'private',
  }
  const task = await orchestrator.schedule({
    conversation, title: 'daily', text: 'check',
    timing: { kind: 'every', every_seconds: 300 },
  })
  assert.equal(task.id, 'st_1')
  assert.equal(added[0].text, 'check')
  assert.match(added[0].conversation.workspace, /dsh-schedule-/)
})

test('scheduler ticks counter, runs headless dsh and sends final answer', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-schedule-run-'))
  const store = new MemoryStore()
  const channel = { id: 'test', sent: [], async send(_c, payload) { this.sent.push(payload) } }
  const hub = new TaskHub({
    runtime: {}, store,
    config: {},
  })
  hub.forChannel(channel, { root })
  const workspace = path.join(root, 'test', 'chat')
  fs.mkdirSync(workspace, { recursive: true })
  fs.writeFileSync(path.join(workspace, '.im-bot-root'), root)
  store.setConversation('test:chat', {
    workspace, key: 'test:chat', channelId: 'test', conversationId: 'chat',
    principal: { id: 'u', isOwner: false }, kind: 'private',
  })
  fs.writeFileSync(path.join(workspace, 'scheduled.json'), JSON.stringify({
    version: 1,
    tasks: [{
      id: 'st_1', type: 'once', hit_count: 1, interval: 1,
      command: 'check', tool: '', enabled: true,
    }],
  }))
  const runs = []
  const manager = new ScheduleManager(hub, {
    run: async input => { runs.push(input); return { ok: true, text: JSON.stringify({ action: true, reply_text: '**scheduled result**' }) } },
  })
  await manager.tick()
  await new Promise(resolve => setTimeout(resolve, 20))
  assert.equal(runs[0].cwd, workspace)
  assert.match(runs[0].prompt, /check/)
  assert.doesNotMatch(runs[0].prompt, /lark_schedule_cli|IM 回复格式/)
  assert.match(runs[0].systemPrompt, /IM 回复格式/)
  assert.match(runs[0].systemPrompt, /continue 必须为 false/)
  assert.equal(channel.sent.at(-1).text, '**scheduled result**')
  assert.equal(channel.sent.at(-1).format, 'markdown')
  const left = JSON.parse(fs.readFileSync(path.join(workspace, 'scheduled.json'), 'utf8'))
  assert.equal(left.tasks.length, 0)
})

function fixture(t, options = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'im-pool-'))
  const store = new MemoryStore()
  const jobs = []
  const replies = []
  const hub = new TaskHub({
    runtime: {}, store,
  })
  const scheduler = new ScheduleManager(hub, {
    run(input) {
      const job = { ...Promise.withResolvers(), input }
      jobs.push(job)
      return job.promise
    },
    ...options,
  })
  hub.scheduler = scheduler
  const bot = hub.forChannel({ id: 'test', owners: new Set(), async send(_, p) { replies.push(p.text) } }, { root })
  const chat = { channelId: 'test', conversationId: 'chat', kind: 'private', principal: { id: 'u', isOwner: false } }
  const conversation = { ...chat, workspace: path.join(root, 'test', 'chat'), key: 'test:chat' }
  fs.mkdirSync(conversation.workspace, { recursive: true })
  t.after(() => {
    scheduler.stop()
    fs.rmSync(root, { recursive: true, force: true })
  })
  return { store, jobs, replies, bot, scheduler, chat, conversation }
}

const done = { ok: true, text: '{"action":false,"reply_text":""}' }
const settle = () => new Promise(resolve => setImmediate(resolve))

test('first /schedule is discoverable and leaves first_chat for the first normal turn', async t => {
  const { bot, chat, jobs, scheduler, conversation, store } = fixture(t)
  await bot.handleIncoming({ ...chat, messageId: 's', text: '/schedule 60 --tool monitor.mjs 检查状态' })
  await scheduler.tick()
  assert.equal(jobs.length, 1)
  const [task] = scheduler.list(conversation)
  assert.equal(task.tool, 'monitor.mjs')
  assert.equal(task.command, '检查状态')
  assert.match(jobs[0].input.prompt, /monitor\.mjs/)
  assert.match(jobs[0].input.prompt, /按需|根据需要/)
  assert.equal(jobs[0].input.permissionMode, 'workspace-write')
  jobs[0].resolve(done)
  await settle()
  const events = []
  bot.events = { dispatch: e => events.push(e) }
  bot.runtime.start = async () => ({ sessionId: 'session', result: Promise.resolve(done) })
  await bot.handleIncoming({ ...chat, messageId: 'hi', text: 'hi' })
  await bot.handleIncoming({ ...chat, messageId: 's2', text: '/schedule 60 check' })
  assert.equal(events.length, 1)
  assert.equal(store.getConversation(conversation.key).sessionId, 'session')
})

test('bounded FIFO skips running and queued jobs, counts actual starts and rechecks removed jobs', async t => {
  const { jobs, scheduler, conversation, store } = fixture(t, { concurrency: 2 })
  store.setConversation(conversation.key, conversation)
  const tasks = Array.from({ length: 5 }, (_, i) => scheduler.add({ conversation, text: 'job-' + i }))
  await scheduler.tick()
  assert.equal(jobs.length, 2)
  const first = scheduler.list(conversation)
  assert.deepEqual(first.map(t => t.fire_count), [1, 1, 0, 0, 0])
  await scheduler.tick()
  assert.deepEqual(scheduler.list(conversation), first)
  scheduler.remove(conversation, tasks[2].id)
  jobs[1].resolve(done)
  await settle()
  assert.equal(jobs.length, 3)
  assert.match(jobs[2].input.prompt, /job-3/)
  jobs[2].resolve(done)
  await settle()
  assert.equal(jobs.length, 4)
  jobs[0].resolve(done)
  jobs[3].resolve(done)
  await settle()
  assert.deepEqual(scheduler.list(conversation).map(t => t.fire_count), [1, 1, 1, 1])
  await scheduler.tick()
  assert.equal(jobs.length, 6)
})

test('once survives DSH failure, retries on next tick and is removed only on success', async t => {
  const { scheduler, conversation, store, jobs } = fixture(t)
  store.setConversation(conversation.key, conversation)
  scheduler.add({ conversation, text: 'once', timing: { kind: 'once' } })
  await scheduler.tick()
  jobs[0].resolve({ ok: false, error: 'offline' })
  await settle()
  assert.equal(scheduler.list(conversation).length, 1)
  await scheduler.tick()
  assert.equal(jobs.length, 2)
  jobs[1].resolve(done)
  await settle()
  assert.deepEqual(scheduler.list(conversation), [])
})

test('disabled transport pauses ticks and a removed owner cannot run with owner permissions', async t => {
  const { scheduler, conversation, store, bot, jobs } = fixture(t)
  conversation.principal.isOwner = true
  store.setConversation(conversation.key, conversation)
  scheduler.add({ conversation, text: 'private task' })
  bot.channel.running = false
  await scheduler.tick()
  assert.equal(jobs.length, 0)
  bot.channel.running = true
  await scheduler.tick()
  assert.equal(jobs[0].input.permissionMode, 'workspace-write')
  jobs[0].resolve(done)
  await settle()
})

test('workspace CLI reads UTF-8 commands from stdin and deduplicates before scheduling', async t => {
  const { scheduler, conversation, bot, store, jobs } = fixture(t)
  const cwd = await bot.workspaces.ensure(conversation)
  store.setConversation(conversation.key, conversation)
  const add = (input, args = ['--command', '-']) => spawnSync(process.execPath, [
    '.im_schedule_cli.js', 'add', '--type', 'once', '--count', '1', ...args, '--tool', 'monitor.js',
  ], { cwd, input, encoding: 'utf8', timeout: 5000 })
  const command = '--tool fake.js\n' + '汇总 📊 "中文" & | < > '.repeat(3000) + '\r\n结束'
  const result = add(command)
  assert.equal(result.status, 0, result.stderr)
  const [task] = scheduler.list(conversation)
  assert.equal(task.command.length, command.length)
  assert.equal(task.command, command)
  assert.equal(task.tool, 'monitor.js')
  assert.equal(task.interval, 1)
  assert.ok(!('intervals' in task) && !('interval_index' in task))
  assert.match(add(command + '\n', ['--command=-']).stdout, /已存在/)
  const duplicate = scheduler.add({ conversation, text:command, tool:'monitor.js', timing:{kind:'once'} })
  assert.equal(duplicate.id, task.id)
  assert.equal(duplicate.duplicate, true)
  const empty = add('  \r\n')
  assert.equal(empty.status, 1)
  assert.match(empty.stderr, /不能为空/)
  const inline = add('', ['--command', 'inline'])
  assert.equal(inline.status, 1)
  assert.match(inline.stderr, /--command -/)
  assert.equal(scheduler.list(conversation).length, 1)
  await scheduler.tick()
  assert.equal(jobs.length, 1)
  assert.ok(jobs[0].input.prompt.includes(command))
  jobs[0].resolve(done)
  await settle()
})

test('agent schedule examples keep the command body out of shell arguments', () => {
  const examples = SCHEDULE_CLI_SECTION.split('\n').filter(line => line.startsWith('node .im_schedule_cli.js add'))
  assert.ok(examples.length > 0)
  for (const line of examples) assert.match(line, /--command - .*< /)
})

test('CLI and scheduler respect the same cross-process workspace lock', async t => {
  const { scheduler, conversation, bot } = fixture(t)
  const { DatabaseSync } = await import('node:sqlite')
  const { spawn } = await import('node:child_process')
  const { once } = await import('node:events')
  const cwd = await bot.workspaces.ensure(conversation)
  const lock = new DatabaseSync(path.join(cwd, '.scheduled.lock'))
  lock.exec('BEGIN IMMEDIATE')
  const cli = spawn(process.execPath, ['.im_schedule_cli.js', 'add', '--type', 'cycle', '--count', '1', '--command', '-', '--tool', 'a.js'], { cwd })
  const finished = once(cli, 'exit')
  cli.stdin.end('collect')
  try {
    assert.throws(() => scheduler.add({ conversation, text: 'concurrent' }), /locked|忙/)
    assert.equal(cli.exitCode, null)
  } finally {
    lock.close()
  }
  assert.equal((await finished)[0], 0)
  assert.equal(scheduler.list(conversation)[0].tool, 'a.js')
  assert.equal(scheduler.list(conversation)[0].command, 'collect')
})

test('once stops retrying after three failures, preserving the task for inspection', async t => {
  const { scheduler, conversation, store, jobs } = fixture(t)
  store.setConversation(conversation.key, conversation)
  scheduler.add({ conversation, text: 'once', timing: { kind: 'once' } })
  for (let i = 0; i < 3; i++) {
    await scheduler.tick()
    assert.equal(jobs.length, i + 1)
    jobs[i].reject(new Error('unavailable'))
    await settle()
  }
  await scheduler.tick()
  assert.equal(jobs.length, 3)
  assert.equal(scheduler.list(conversation)[0].enabled, false)
})

test('cycle countdown continues while DSH runs, without counting skipped starts', async t => {
  const { jobs, scheduler, conversation, store } = fixture(t)
  store.setConversation(conversation.key, conversation)
  scheduler.add({ conversation, text: 'every two', timing: { kind: 'every', every_seconds: 120 } })
  await scheduler.tick()
  await scheduler.tick()
  assert.equal(jobs.length, 1)
  await scheduler.tick()
  jobs[0].resolve(done)
  await settle()
  await scheduler.tick()
  assert.equal(jobs.length, 2)
  jobs[1].resolve(done)
  await settle()
})

test('scheduler routes with the original identity and never requeues a partially executed one-shot job',async t=>{
  const {store,chat,jobs,scheduler,conversation,replies}=fixture(t)
  store.setConversation(conversation.key,conversation)
  scheduler.add({conversation,text:'report',timing:{kind:'once'}})
  await scheduler.tick()
  assert.equal(jobs[0].input.conversation?.principal.id,chat.principal.id)
  jobs[0].resolve({ok:false,error:'工具已执行',noReplay:true})
  await settle()
  assert.equal(scheduler.list(conversation)[0].enabled,false)
  assert.doesNotMatch(replies.at(-1),/下一轮重试/)
})

test('invalid schedule kinds cannot silently create repeating jobs', t => {
  const {scheduler,conversation} = fixture(t)
  assert.throws(() => scheduler.add({conversation, text:'check', timing:{kind:'other'}}), /定时任务类型/)
  assert.deepEqual(scheduler.list(conversation), [])
})
