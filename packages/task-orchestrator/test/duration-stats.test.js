import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { MemoryStore } from '../src/store.js'
import { DurationStats } from '../src/duration-stats.js'

test('duration stats combines branch and direct samples and writes the reference', () => {
  const workspace = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-duration-'))
  const store = new MemoryStore()
  store.setTask('task_1', {
    id: 'task_1', conversationKey: 'test:chat', runtimeType: 'branch', status: 'done',
    startedAt: '2026-12-11T10:00:00.000Z', finishedAt: '2026-12-11T10:08:00.000Z',
    command: '生成日报', alias: '', workspace,
    conversation: { channelId: 'test', conversationId: 'chat', principal: { id: 'u', isOwner: false } },
  })
  store.setTask('task_2', {
    id: 'task_2', conversationKey: 'test:chat', runtimeType: 'direct', status: 'done',
    startedAt: '2026-12-11T11:00:00.000Z', finishedAt: '2026-12-11T11:20:00.000Z',
    command: '采集数据并导出', alias: '采集', workspace,
    conversation: { channelId: 'test', conversationId: 'chat', principal: { id: 'u', isOwner: false } },
  })
  const stats = new DurationStats({ store })
  const task = store.getTask('task_2')
  stats.record(task)
  const text = fs.readFileSync(path.join(workspace, '任务耗时参考.md'), 'utf8')
  assert.match(text, /branch 1 \+ direct 1/)
  assert.match(text, /直接 direct/)
  assert.match(text, /数据采集/)
  assert.match(text, /生成日报/)
})
