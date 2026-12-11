import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { MemoryStore } from '../src/store.js'
import { DurationStats } from '../src/duration-stats.js'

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
      return { ok: true, text: JSON.stringify({ categories: { task_9: '分析报告' }, conclusion: '报告任务耗时最长。' }) }
    },
  })
  stats.record(store.getTask('task_9'))
  await new Promise(resolve => setTimeout(resolve, 30))
  assert.equal(calls.length, 1)
  assert.match(calls[0].prompt, /task_9/)
  assert.equal(store.getTask('task_9').category, '分析报告')
  const doc = fs.readFileSync(path.join(workspace, '任务耗时参考.md'), 'utf8')
  assert.match(doc, /报告任务耗时最长/)
  assert.match(doc, /分析报告/)
})
