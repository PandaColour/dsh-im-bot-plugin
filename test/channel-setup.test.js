import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

const settings = {
  lark: { appId: 'cli_test' },
  wecom: { corpId: 'corp', corpSecret: 'secret', agentId: '1', token: 'token', encodingAESKey: 'key' },
  qq: { appId: 'app', clientSecret: 'secret' },
  dingtalk: { appKey: 'key', appSecret: 'secret' },
}

test('the IM package registers each configured channel once with its own workspace and identity', async t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'im-channel-'))
  t.after(() => fs.rmSync(root, { recursive: true, force: true }))
  const channels = new Map()
  const ctx = {
    tasks: {
      forChannel(channel, workspace) {
        assert.equal(channels.has(channel.id), false)
        channels.set(channel.id, { channel, workspace })
        return {}
      },
    },
    inject() {},
    effect(fn) { t.after(fn()) },
  }
  for (const [id, credentials] of Object.entries(settings)) {
    const entry = await import('../packages/bot-' + id + '/index.js')
    const responseRoot = path.join(root, 'workspace-' + id)
    fs.writeFileSync(path.join(root, 'bot-' + id + '.json'), JSON.stringify({
      ...credentials, enabled: false, responseRoot, owners: [id + '-owner'], groupReplyOn: 'all',
      ...(id === 'wecom' ? {} : { privateGroups: [id + '-room'] }),
    }))
    entry.apply(ctx, { root })
    const { channel, workspace } = channels.get(id)
    assert.deepEqual(workspace, { root: responseRoot })
    assert.deepEqual([...channel.owners], [id + '-owner'])
    assert.equal(channel.replyOn, 'all')
    if (id !== 'wecom') assert.deepEqual([...channel.privateGroups], [id + '-room'])
    if (id === 'lark') {
      assert.equal(channel.profile, 'cli_test')
      assert.deepEqual(channel.chatContext.list().privateGroups, ['lark-room'])
    }
    assert.equal(channel.running, false)
  }
})
