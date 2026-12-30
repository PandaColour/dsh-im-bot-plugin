import test from 'node:test'
import assert from 'node:assert/strict'
import { answerPayload } from '../packages/task-orchestrator/src/final-answer.js'
import { LarkChannel } from '../packages/bot-lark/src/channel.js'
import { WecomChannel } from '../packages/bot-wecom/src/channel.js'
import { DingTalkChannel } from '../packages/bot-dingtalk/src/channel.js'
import { QQChannel } from '../packages/bot-qq/src/channel.js'

const reply = text => answerPayload({ reply_text: text })
const text = '## 周报\n**结果**：完成'
const group = { kind: 'group', conversationId: 'team', principal: { id: 'staff' }, metadata: { replyTo: 'm1' } }
const direct = { kind: 'private', conversationId: 'user', principal: { id: 'user' }, metadata: { replyTo: 'm2' } }

test('detects common Markdown in reply_text without rewriting it', () => {
  for (const sample of [
    '## 结果', '这是**重点**。', '参考 [文档](https://example.test/a)', '运行 `npm test`',
    '> 说明', '- 第一项\n- 第二项', '1. 任务\n2. 验证', '~~已取消~~', '*斜体*', '_斜体_', '__加粗__',
    '```js\nconsole.log(1)\n```', '| 时间 | 数量 |\n| :--- | ---: |\n| 今天 | 10 |',
  ]) {
    assert.equal(reply(sample).format, 'markdown', sample)
    assert.equal(reply(sample).text, sample)
  }
})

test('keeps plain text, paths, arithmetic, platform mentions and image references on the original path', () => {
  for (const sample of [
    '', '收到 #123，版本 1.2.3', '2 * 3 * 4', '2**3**4', 'user_name_id', '/a/b_1.md', '\\**原样\\**',
    'https://example.test/path?a=1&b=2', 'a | b', '没有闭合的 **标记',
    '**结果** <at user_id="all"></at>', '## hi <qqbot-at-everyone />',
    '## 结果\n![图](https://example.test/image)', '**附件** [文件](file:///tmp/report)',
  ]) assert.deepEqual(reply(sample), { text: sample, files: [], images: [], card: null }, sample)
})

test('Lark sends exact post JSON via stdin, even with tables and code, or plain text if the request is too large', async () => {
  const channel = new LarkChannel()
  const calls = []
  channel._run = async (args, input) => calls.push({ args, input })
  const rich = text + '\n|a|b|\n|---|---|\n|1|2|\n```js\n"你好"\n```'
  await channel.send(group, reply(rich))
  const long = '## 报告\n' + '"'.repeat(9000)
  await channel.send(group, reply(long))
  assert.equal(calls.length, 2)
  assert.deepEqual(calls[0].args.slice(-3), ['--msg-type', 'post', '--content=-'])
  assert.deepEqual(JSON.parse(calls[0].input), { zh_cn: { content: [[{ tag: 'md', text: rich }]] } })
  assert.equal(calls[1].args.at(-1), '--text=-')
  assert.equal(calls[1].input, long)
})

test('Lark retries just the rejected text, sends each attachment once, and never retries unknown delivery', async () => {
  const channel = new LarkChannel()
  const calls = []
  channel._run = async (args, input) => {
    calls.push([args.at(-1), input])
    if (calls.length === 1) throw new Error('{"error":{"code":230001,"message":"invalid content"}}')
  }
  await channel.send(direct, { ...reply(text), files: ['a'], images: ['b'], card: {} })
  assert.deepEqual(calls.map(c => c[0]), ['--content=-', '--text=-', 'a', 'b', '--content=-'])
  assert.equal(calls[1][1], text)
  channel._run = async () => { calls.push([]); throw new Error('timeout') }
  await assert.rejects(channel.send(group, reply(text)), /timeout/)
  assert.equal(calls.length, 6)
})

function mockRequests(t, channel, ...responses) {
  const requests = []
  channel._token = async () => 'token'
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    requests.push({ url, body: JSON.parse(options.body) })
    const response = responses.shift()
    if (response instanceof Error) throw response
    return response ?? Response.json({ errcode: 0 })
  })
  return requests
}

const wecom = () => new WecomChannel({ corpId: 'id', corpSecret: 's', token: 't', agentId: '12', encodingAESKey: 'key' })
const ding = () => new DingTalkChannel({ clientId: 'id', clientSecret: 's', robotCode: 'bot' })
const qq = () => new QQChannel({ appId: 'id', clientSecret: 's' })

test('WeCom respects the UTF-8 byte limit on both direct and appchat routes', async t => {
  const channel = wecom()
  const requests = mockRequests(t, channel)
  const atLimit = '# ' + '字'.repeat(682)
  await channel.send(direct, reply(atLimit))
  await channel.send(group, reply(text))
  await channel.send(group, reply(atLimit + 'a'))
  assert.match(requests[0].url, /message\/send/)
  assert.deepEqual(requests[0].body, { msgtype: 'markdown', markdown: { content: atLimit }, touser: 'user', agentid: 12, safe: 0 })
  assert.match(requests[1].url, /appchat\/send/)
  assert.deepEqual(requests[1].body, { msgtype: 'markdown', markdown: { content: text }, chatid: 'team', safe: 0 })
  assert.equal(requests[2].body.text.content, atLimit + 'a')
})

test('WeCom retries a rejected message type once, never an authorization failure', async t => {
  const channel = wecom()
  const requests = mockRequests(t, channel, Response.json({ errcode: 40008 }), Response.json({ errcode: 0 }), Response.json({ errcode: 40014 }))
  await channel.send(group, reply(text))
  await assert.rejects(channel.send(group, reply(text)), /40014/)
  assert.deepEqual(requests.map(r => r.body.msgtype), ['markdown', 'text', 'markdown'])
  assert.equal(requests[1].body.text.content, text)
})

const webhook = { ...group, metadata: { ...group.metadata, sessionWebhook: 'https://example.test/hook' } }
test('DingTalk preserves group mentions on webhook, including a 200 format rejection and text fallback', async t => {
  const channel = ding()
  const requests = mockRequests(t, channel, Response.json({ errcode: 40035, errmsg: 'invalid msgtype' }))
  await channel.send(webhook, reply(text))
  assert.equal(requests.length, 2)
  assert.equal(requests[0].url, webhook.metadata.sessionWebhook)
  assert.equal(requests[0].body.msgtype, 'markdown')
  assert.equal(requests[0].body.markdown.text, text)
  assert.ok(requests[0].body.markdown.title)
  assert.deepEqual(requests[0].body.at, { atUserIds: ['staff'], isAtAll: false })
  assert.deepEqual(requests[1].body.at, requests[0].body.at)
  assert.equal(requests[1].body.text.content, text)
})

test('DingTalk API uses sampleMarkdown in both scenes and sampleText on a format rejection', async t => {
  const channel = ding()
  const requests = mockRequests(t, channel, Response.json({}), Response.json({ code: 'invalidParameter', message: 'invalid msgKey' }, { status: 400 }))
  await channel.send({ ...direct, conversationId: 'private-chat' }, reply(text))
  await channel.send(group, reply(text))
  assert.deepEqual(requests.map(r => r.body.msgKey), ['sampleMarkdown', 'sampleMarkdown', 'sampleText'])
  assert.deepEqual(requests[0].body.userIds, ['user'])
  assert.equal(requests[1].body.openConversationId, 'team')
  assert.equal(JSON.parse(requests[0].body.msgParam).text, text)
  assert.deepEqual(JSON.parse(requests[2].body.msgParam), { content: text })
})

test('DingTalk never sends again through the API on a Markdown webhook timeout', async t => {
  const channel = ding()
  const requests = mockRequests(t, channel, new Error('timeout'))
  await assert.rejects(channel.send(webhook, reply(text)), /timeout/)
  assert.equal(requests.length, 1)
})

test('DingTalk uses the group API when the webhook is expired and does not retry rate limits', async t => {
  const channel = ding()
  const requests = mockRequests(t, channel, Response.json({ errcode: 1, errmsg: 'sessionWebhook expired' }),
    Response.json({}), Response.json({ message: 'Markdown rate limit' }, { status: 429 }))
  await channel.send(webhook, reply(text))
  assert.match(requests[1].url, /groupMessages\/send/)
  assert.equal(requests[1].body.msgKey, 'sampleMarkdown')
  await assert.rejects(channel.send(webhook, reply(text)), /429/)
  assert.equal(requests.length, 3)
})

test('QQ sends native Markdown without content, preserving reply ids and sequence on explicit rejection', async t => {
  const channel = qq()
  const requests = mockRequests(t, channel, Response.json({ code: 40034012 }, { status: 400 }))
  await channel.send(group, reply(text))
  await channel.send(group, reply(text))
  await channel.send(direct, reply(text))
  assert.match(requests[0].url, /groups\/team\/messages/)
  assert.match(requests[3].url, /users\/user\/messages/)
  assert.deepEqual(requests.map(r => r.body), [
    { msg_type: 2, markdown: { content: text }, msg_seq: 1, msg_id: 'm1' },
    { msg_type: 0, content: text, msg_seq: 1, msg_id: 'm1' },
    { msg_type: 2, markdown: { content: text }, msg_seq: 2, msg_id: 'm1' },
    { msg_type: 2, markdown: { content: text }, msg_seq: 1, msg_id: 'm2' },
  ])
})
