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
          session: { id },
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

test('data_boundary distinguishes verified Owner privacy from ordinary and group directory limits', t => {
  const { root, group, channel, bot } = fixture(t)
  for (const kind of ['group', 'user']) {
    fs.writeFileSync(path.join(root, kind, 'system_prompt.md'), '边界[{{data_boundary}}] 权限[{{mode_note}}]')
  }
  const render = (conversation, permissionMode) => preparePrompt({
    responseRoot: root, workspace: bot.workspaces.resolve(conversation), channel, conversation, permissionMode,
  }).render()
  const dm = { ...group, kind: 'private', conversationId: 'admin-dm' }
  const owner = render(dm, 'read-only')
  assert.match(owner, /边界\[.*Owner.*必要.*脱敏/s)
  assert.match(owner, /密钥.*token.*密码/)
  assert.match(owner, /其他会话.*私人信息/)
  assert.match(owner, /权限\[Owner 私聊.*只读.*建议/)
  assert.doesNotMatch(owner, /编辑对应会话|可读写|允许写入/)
  assert.match(render(dm, 'danger-full-access'), /破坏性操作前.*确认/)
  assert.match(render(group, 'workspace-write'), /群聊.*适合全群查看/)
  channel.owners.clear()
  for (const conversation of [dm, group]) {
    const text = render(conversation, 'danger-full-access')
    assert.match(text, /边界\[.*本会话工作目录.*其他用户.*其他群.*配置.*日志/s)
    assert.doesNotMatch(text, /\{\{data_boundary\}\}|Owner 私聊|完整权限|跨会话维护/)
    assert.ok(!text.includes(path.join(root, 'group/system_prompt.md')))
    assert.match(render(conversation, 'read-only'), /只读.*建议/)
  }
})

test('built-in IM context uses live DSH policy, ignoring message metadata and keeping the session', async t => {
  const { hub, group, send } = fixture(t)
  let mode = 'read-only'
  const lookups = []
  hub.runtime.ctx.get = name => name === 'sandboxPolicy' ? {
    resolve({ session }) { lookups.push(session.id); return { mode } },
  } : undefined
  const first = await send({ ...group, metadata: { permissionMode: 'danger-full-access' } })
  assert.match(first.text, /只读.*建议/)
  assert.match(first.text, /数据边界.*其他用户.*其他群/s)
  assert.doesNotMatch(first.text, /可读写|完整权限|允许写入/)
  mode = 'workspace-write'
  const next = await send()
  assert.equal(next.id, first.id)
  assert.match(next.text, /工作区写入.*本会话工作目录/)
  assert.doesNotMatch(next.text, /只读模式/)
  assert.deepEqual(lookups, [first.id, first.id])
})

test('an unavailable DSH policy leaves the IM boundary intact without asserting write access', async t => {
  const { hub, send } = fixture(t)
  hub.runtime.ctx.get = name => name === 'sandboxPolicy' ? {
    resolve() { throw new Error('sandbox policy unavailable') },
  } : undefined
  const { text } = await send()
  assert.match(text, /本群的会话工作目录/)
  assert.match(text, /写入须符合当前 DSH 权限/)
  assert.doesNotMatch(text, /当前为工作区写入模式|sandbox policy unavailable/)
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
    assert.match(run.systemPrompt, /工作区写入.*本会话工作目录/)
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
