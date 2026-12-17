import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { MemoryStore } from '../src/store.js'
import { DurationStats } from '../src/duration-stats.js'

test('duration stats uses branch samples and writes the reference', () => {
  const workspace = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-duration-'))
  const store = new MemoryStore()
  for (const [id, startedAt, finishedAt, command] of [
    ['task_1', '2026-12-11T10:00:00.000Z', '2026-12-11T10:08:00.000Z', '生成日报'],
    ['task_2', '2026-12-11T11:00:00.000Z', '2026-12-11T11:20:00.000Z', '采集数据并导出'],
  ]) {
    store.setTask(id, {
      id, conversationKey: 'test:chat', runtimeType: 'branch', status: 'done',
      startedAt, finishedAt, command, alias: '', workspace,
      conversation: { channelId: 'test', conversationId: 'chat', principal: { id: 'u', isOwner: false } },
    })
  }
  const stats = new DurationStats({ store })
  stats.record(store.getTask('task_2'))
  const text = fs.readFileSync(path.join(workspace, '任务耗时参考.md'), 'utf8')
  assert.match(text, /样本：2 次/)
  assert.match(text, /branch_fork/)
  assert.match(text, /最短：8 分钟/)
  assert.match(text, /## 任务类型\n暂无分类/)
  assert.doesNotMatch(text, /数据采集|生成日报|最近任务/)
})
