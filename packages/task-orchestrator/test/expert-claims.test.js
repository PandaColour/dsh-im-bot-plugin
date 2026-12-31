import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { promisify } from 'node:util'
import { claimExpert, expertRunKey } from '../src/expert-claims.js'
import { FileStore, MemoryStore } from '../src/store.js'

const task = (overrides = {}) => ({
  id: 'job-1', messageId: 'message-1', conversationKey: 'lark:room',
  conversation: { kind: 'group', principal: { id: 'sender' } },
  _expert: { account: 'bot-account' }, ...overrides,
})
const done = { id: 'audit', status: 'completed', summary: '检查完毕' }

function fixture(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'im-claims-'))
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }))
  const store = () => new FileStore(path.join(dir, 'orchestrator.json'))
  return { store, file: path.join(dir, 'expert-claims.sqlite') }
}

test('one configured claim survives concurrent workers, process exit and changed job ids', async t => {
  const { store } = fixture(t)
  const source = `
    import { FileStore } from '${new URL('../src/store.js', import.meta.url)}'
    import { claimExpert } from '${new URL('../src/expert-claims.js', import.meta.url)}'
    const result = claimExpert(new FileStore(process.argv[1]), ${JSON.stringify(task())}, 'audit', '执行')
    console.log(result.cached?.status ?? 'claimed')
  `
  const attempts = await Promise.all(Array.from({ length: 4 }, () =>
    promisify(execFile)(process.execPath, ['--input-type=module', '-e', source, store().file])))
  assert.deepEqual(attempts.map(r => r.stdout.trim()).sort(), ['blocked', 'blocked', 'blocked', 'claimed'])
  const replay = task({ id: 'job-2' })
  assert.equal(claimExpert(store(), replay, 'audit', '修改后重试').cached.status, 'blocked')
  assert.equal(claimExpert(store(), replay, '@general', '接管').cached.status, 'blocked')
  assert.ok(claimExpert(store(), replay, 'other', '新角色').finish)
})

test('configured receipt is immutable and scoped to account, conversation, actor and trigger', t => {
  const { store } = fixture(t)
  const request = task()
  const claim = claimExpert(store(), request, 'audit', '检查')
  assert.equal(claimExpert(store(), request, '@general', '另一运行实例').cached.status, 'blocked')
  assert.deepEqual(claim.finish(done), done)
  claim.finish({ ...done, status: 'failed' })
  assert.deepEqual(claimExpert(store(), task({ id: 'job-2' }), 'audit', '不同内容').cached, done)
  assert.ok(claimExpert(store(), task(), '@general', '另一个分析').finish)
  const stranger = task({ conversation: { kind: 'group', principal: { id: 'someone-else' } } })
  const prior = claimExpert(store(), stranger, 'audit', '检查').cached
  assert.equal(prior.status, 'blocked')
  assert.doesNotMatch(prior.summary, /检查完毕/)
  for (const patch of [{ _expert: { account: 'other-bot' } }, { conversationKey: 'lark:elsewhere' },
    { messageId: 'message-2' }, { messageId: '', id: 'message-1' }]) {
    assert.ok(claimExpert(store(), task(patch), 'audit', '检查').finish)
  }
  assert.equal(claimExpert(store(), task({ messageId: '', id: '' }), 'audit', '检查').cached.status, 'blocked')
})

test('general prompts normalize Unicode and whitespace, never collide with configured roles', t => {
  const { store } = fixture(t)
  const first = '  cafe\u0301\n   分析\t '
  const second = 'café 分析'
  assert.equal(expertRunKey('@general', first), expertRunKey('@general', second))
  assert.equal(expertRunKey('general', first), 'general')
  const receipt = { ...done, id: '@general' }
  claimExpert(store(), task(), '@general', first).finish(receipt)
  assert.deepEqual(claimExpert(store(), task({ id: 'job-2' }), '@general', second).cached, receipt)
  assert.ok(claimExpert(store(), task(), '@general', '另一个问题').finish)
  assert.ok(claimExpert(store(), task(), 'general', second).finish)
  assert.ok(claimExpert(store(), task({ messageId: 'message-2' }), '@general', second).finish)
})

test('only live peers can run alongside configured work, failures block general takeover', () => {
  for (const status of ['failed', 'blocked', 'cancelled']) {
    const store = new MemoryStore()
    const current = task()
    const claim = claimExpert(store, current, 'audit', '检查')
    assert.ok(claimExpert(store, current, '@general', '并行分析').finish)
    assert.equal(claimExpert(store, task(), '@general', '另一个进程').cached.status, 'blocked')
    const receipt = { ...done, status, summary: '未完成' }
    assert.deepEqual(claim.finish(receipt), receipt)
    assert.deepEqual(claimExpert(store, task(), 'audit', '重试').cached, receipt)
    for (const request of [current, task()]) {
      assert.equal(claimExpert(store, request, '@general', '尝试接管').cached.status, 'blocked')
    }
  }
})

test('the private claim database excludes raw identifiers, prompts and credentials', t => {
  const { store, file } = fixture(t)
  const request = task()
  const claim = claimExpert(store(), request, '@general', 'confidential-prompt')
  const summary = 'Bearer confidential-token 密码：confidential-secret ' + 'x'.repeat(4096) + 'private-tail'
  const first = claim.finish({ ...done, id: '@general', summary, details: 'private-data' })
  assert.match(first.summary, /private-tail$/)
  assert.doesNotMatch(first.summary, /confidential/)
  const cached = claimExpert(store(), request, '@general', 'confidential-prompt').cached
  assert.equal(cached.status, 'completed')
  assert.match(cached.summary, /回执已截断/)
  if (process.platform !== 'win32') assert.equal(fs.statSync(file).mode & 0o777, 0o600)
  const data = fs.readFileSync(file, 'utf8')
  assert.doesNotMatch(data, /confidential|private-data|private-tail|bot-account|lark:room|message-1|sender/)
})

test('invalid finish leaves a blocked claim that cannot be replaced by general work', () => {
  const store = new MemoryStore()
  const request = task()
  const claim = claimExpert(store, request, 'audit', '检查')
  assert.equal(claim.finish({ ...done, id: 'other' }).status, 'blocked')
  assert.equal(claimExpert(store, request, 'audit', '检查').cached.status, 'blocked')
  assert.equal(claimExpert(store, request, '@general', '接管').cached.status, 'blocked')
})

test('unsafe or corrupt state fails closed without disclosing filesystem errors', t => {
  const { store, file } = fixture(t)
  const request = task()
  const claim = claimExpert(store(), request, 'audit', '检查')
  fs.renameSync(file, file + '.original')
  fs.symlinkSync(file + '.original', file)
  assert.equal(claim.finish(done).status, 'blocked')
  assert.equal(claimExpert(store(), request, 'other', '新任务').cached.status, 'blocked')
  fs.unlinkSync(file)
  fs.renameSync(file + '.original', file)
  assert.equal(claimExpert(store(), request, '@general', '接管').cached.status, 'blocked')
  fs.writeFileSync(file, 'corrupt-data')
  const blocked = claimExpert(store(), request, 'audit', '重试').cached
  assert.equal(blocked.status, 'blocked')
  assert.ok(!blocked.summary.includes(file))
})
