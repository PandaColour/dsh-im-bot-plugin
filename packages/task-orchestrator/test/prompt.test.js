import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import { preparePrompt } from '../src/prompt.js'
import { TaskHub } from '../src/hub.js'
import { MemoryStore } from '../src/store.js'
import { DshAgentRuntime } from '../src/dsh-runtime.js'
import { ScheduleManager } from '../src/scheduler.js'

function fixture(t) {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'im-prompt-'))
  const root = path.join(base, 'spaces')
  const store = new MemoryStore()
  const calls = []
  const resumed = []
  const disposed = []
  let emit
  const ctx = {
    on(event, cb) {
      if (event === 'session/event') emit = cb
      return () => {}
    },
    agents: {
      async create(opts) {
        const id = opts.sessionId
        const local = []
        const agent = {
          followup(input) {
            const text = local.map(s => typeof s.text === 'function' ? s.text() : s.text).join('\\n')
            calls.push({ id, text, input: input.content[0].text })
            emit({ id }, { type: 'assistant/message', data: { message: { content: [{ type: 'text', text: '{"action":false}' }] } } })
            emit({ id }, { type: 'turn/end', data: {} })
          },
        }
        await opts.setup({ systemPrompt: { section: s => local.push(s) }, effect() {} }, agent)
        return { agent, dispose() { disposed.push(id) } }
      },
      async resume(opts) {
        resumed.push(opts.resumeSessionId)
        return this.create({ ...opts, sessionId: opts.resumeSessionId })
      },
    },
  }
  const runtime = new DshAgentRuntime(ctx)
  const hub = new TaskHub({ runtime, store })
  runtime.hub = hub
  const channel = { id: 'lark', botName: '助手', owners: new Set(['admin']), async send() {} }
  const bot = hub.forChannel(channel, { root })
  const group = { channelId: 'lark', conversationId: 'team', kind: 'group', principal: { id: 'admin', isOwner: true },
    metadata: { conversationTitle: '群一', senderName: '小明' } }
  const workspace = bot.workspaces.resolve(group)
  const send = async (conversation = group) => {
    await bot.handleIncoming({ ...conversation, text: '用户输入', messageId: 'm' + calls.length })
    return calls.at(-1)
  }
  fs.mkdirSync(path.join(root, 'group'), { recursive: true })
  fs.mkdirSync(path.join(root, 'user'))
  t.after(async () => { await bot.shutdown(); fs.rmSync(base, { recursive: true, force: true }) })
  return { base, root, store, workspace, group, channel, hub, bot, send, resumed, disposed }
}

test('templates are rendered per message without rotating on dynamic values and rotate on source changes', async t => {
  const { root, workspace, group, send, store, bot, disposed } = fixture(t)
  const common = path.join(root, 'system_prompt.md')
  const template = path.join(root, 'group', 'system_prompt.md')
  const personal = path.join(workspace, 'personal_prompt.md')
  fs.writeFileSync(common, '共享模板')
  fs.writeFileSync(template, '群模板 {{group_name}} {{group_id}} {{模式}} {{open_id}} {{bot_name}} {{工作目录}} {{session_id}} {{date}} {{未知}}')
  let firstChats = 0
  bot.events = { dispatch() { firstChats++; fs.writeFileSync(personal, '我的规则 {{chat_id}}') } }
  const first = await send()
  assert.match(first.text, /群模板 群一 team group admin 助手/)
  assert.ok(first.text.includes(workspace + ' ' + first.id))
  assert.match(first.text, /\d{4}-\d\d-\d\d {{未知}}/)
  assert.match(first.text, /我的规则 team/)
  assert.doesNotMatch(first.text, /共享模板|Owner 私聊维护/)
  assert.doesNotMatch(first.input, /我的规则|群模板/)
  const second = await send({ ...group, metadata: { conversationTitle: '改名' }, principal: { id: 'u2' } })
  assert.equal(second.id, first.id)
  assert.match(second.text, /群模板 改名 team group u2/)
  fs.writeFileSync(personal, '规则 V2')
  const third = await send()
  assert.notEqual(third.id, first.id)
  assert.match(third.text, /规则 V2/)
  assert.equal((await send()).id, third.id)
  fs.unlinkSync(template)
  fs.writeFileSync(path.join(workspace, 'system_prompt.md'), '旧目录模板')
  const fourth = await send()
  assert.notEqual(fourth.id, third.id)
  assert.doesNotMatch(fourth.text, /共享模板|旧目录模板/)
  assert.match(fourth.text, /当前会话为 group/)
  assert.match(fourth.text, /规则 V2/)
  assert.equal(firstChats, 1)
  assert.deepEqual(disposed, [first.id, third.id])
  assert.ok(store.getConversation('lark:team').templateHash)
  assert.equal(fs.existsSync(path.join(workspace, 'sys_prompt.md')), false)
})

test('private identities and symlinked overlays cannot leak another conversation’s rules', async t => {
  const { root, group, workspace, send, base, channel } = fixture(t)
  fs.writeFileSync(path.join(root, 'user', 'system_prompt.md'), '私聊 {{kind}} {{mode}} {{group_id}} {{owner_contact}}')
  const dm = { ...group, kind: 'private', conversationId: 'dm' }
  const owner = await send(dm)
  assert.match(owner.text, /私聊 private owner  owner/)
  assert.ok(owner.text.includes(path.join(root, 'group/system_prompt.md')))
  channel.owners.clear()
  const other = await send({ ...dm, principal: { id: 'admin', isOwner: false } })
  assert.match(other.text, /私聊 private other/)
  assert.ok(!other.text.includes(path.join(root, 'group/system_prompt.md')))
  assert.notEqual(owner.id, other.id)
  fs.mkdirSync(workspace, { recursive: true })
  fs.writeFileSync(path.join(base, 'secret'), 'SECRET')
  fs.symlinkSync(path.join(base, 'secret'), path.join(workspace, 'personal_prompt.md'))
  assert.doesNotMatch((await send()).text, /SECRET|私聊 private/)
})

test('scheduler re-renders task prompts at execution and does not expose chat controls', async t => {
  const { root, workspace, send, store, hub } = fixture(t)
  const runs = []
  const manager = new ScheduleManager(hub, { run: async input => {
    runs.push(input)
    return { ok: true, text: '{"action":false}' }
  } })
  const chat = await send()
  fs.writeFileSync(path.join(root, 'group', 'system_prompt.md'), '模板 {{mode}} {{group_name}}')
  const conversation = store.getConversation('lark:team')
  manager.add({ conversation, text: '监控任务' })
  for (const revision of ['A', 'B']) {
    fs.writeFileSync(path.join(workspace, 'personal_prompt.md'), '专属 ' + revision)
    await manager.tick()
    await new Promise(resolve => setImmediate(resolve))
    const run = runs.at(-1)
    assert.equal(run.responseRoot, root)
    assert.equal(run.conversationId, 'team')
    assert.match(run.systemPrompt, /模板 group 群一/)
    assert.ok(run.systemPrompt.includes('专属 ' + revision))
    assert.doesNotMatch(run.systemPrompt, /branch_fork|Owner 私聊维护|监控任务/)
    assert.doesNotMatch(run.prompt, /模板 group|专属/)
    assert.equal(run.permissionMode, 'workspace-write')
  }
  assert.equal(store.getConversation('lark:team').sessionId, chat.id)
})

test('resume reads current template and trusts the configured bot root, never the workspace marker', async t => {
  const { workspace, root, base, group, store, send, resumed, bot } = fixture(t)
  fs.writeFileSync(path.join(root, 'group/system_prompt.md'), '绑定模板 {{session_id}} {{now}}')
  fs.writeFileSync(path.join(base, 'system_prompt.md'), '其他机器人')
  const prompt = preparePrompt({ responseRoot: root, workspace, conversation: group, channel: bot.channel })
  store.setConversation('lark:team', { ...group, templateHash:prompt.hash, key: 'lark:team', principal: { id: 'a', isOwner: false }, workspace, sessionId: 'existing' })
  bot.workspaces.ensure = async () => {
    fs.mkdirSync(workspace, { recursive: true })
    fs.writeFileSync(path.join(workspace, '.im-bot-root'), base)
    return workspace
  }
  const chat = await send()
  assert.deepEqual(resumed, ['existing'])
  assert.match(chat.text, /绑定模板 existing \d{4}-\d\d-\d\d \d\d:\d\d/)
  assert.match(prompt.render('existing', new Date(2026, 0, 1, 8, 5)), /绑定模板 existing 2026-01-01 08:05/)
  assert.doesNotMatch(chat.text, /其他机器人/)
  assert.equal((await send()).id, 'existing')
})

test('a linked conversation directory cannot substitute another group’s personal prompt', t => {
  const { root, workspace, group, channel } = fixture(t)
  const other = path.join(root, 'lark/other')
  fs.mkdirSync(other, { recursive: true })
  fs.writeFileSync(path.join(other, 'personal_prompt.md'), '其他群的规则')
  fs.symlinkSync(other, workspace, 'dir')
  const template = preparePrompt({ workspace, responseRoot: root, conversation: group, channel })
  assert.doesNotMatch(template.render('id'), /其他群的规则/)
})
