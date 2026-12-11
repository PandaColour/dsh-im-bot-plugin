import fs from 'node:fs'
import path from 'node:path'
import { randomUUID } from 'node:crypto'
import { buildScheduledPrompt } from './scheduled.js'
import { runScheduledDsh } from './dsh-runner.js'
import { parseFinalAnswer } from './final-answer.js'

const TASK_FILE = 'scheduled.json'
const LOCK_FILE = '.scheduled.lock'

function readTasks(workspace) {
  try {
    const data = JSON.parse(fs.readFileSync(path.join(workspace, TASK_FILE), 'utf8'))
    return Array.isArray(data.tasks) ? data.tasks : []
  } catch { return [] }
}

function writeTasks(workspace, tasks) {
  const file = path.join(workspace, TASK_FILE)
  const tmp = `${file}.tmp${process.pid}`
  fs.writeFileSync(tmp, JSON.stringify({ version: 1, tasks }, null, 2), { mode: 0o600 })
  fs.renameSync(tmp, file)
}

function newId() {
  return `st_${new Date().toISOString().replace(/[-:TZ.]/g, '').slice(0, 14)}_${randomUUID().slice(0, 6)}`
}

export class ScheduleManager {
  constructor(hub, { intervalMs = 60000, logger = console, run = runScheduledDsh } = {}) {
    this.hub = hub
    this.intervalMs = Math.max(10000, Number(intervalMs) || 60000)
    this.logger = logger
    this.run = run
    this.running = new Set()
    this.timer = null
  }

  start() {
    if (this.timer) return
    this.timer = setInterval(() => { this.tick().catch(error => this.logger.warn?.('[scheduler] tick failed', error)) }, this.intervalMs)
    this.timer.unref?.()
  }

  stop() {
    if (this.timer) clearInterval(this.timer)
    this.timer = null
  }

  add({ conversation, title = '', text = '', timing = {} } = {}) {
    if (!conversation?.workspace) throw new Error('schedule requires a conversation workspace')
    const workspace = conversation.workspace
    const type = timing.kind === 'once' || timing.kind === 'after' ? 'once' : 'cycle'
    const seconds = Number(timing.after_seconds || timing.every_seconds || 0)
    const count = Math.max(1, Math.round((seconds || 60) / 60))
    const interval = timing.kind === 'every' ? count : count
    const command = String(text || '').trim()
    if (!command) throw new Error('定时任务内容不能为空')
    const tasks = readTasks(workspace)
    const existing = tasks.find(task => task.type === type && String(task.command || '').trim() === command)
    if (existing) return { ...existing, duplicate: true }
    const task = {
      id: newId(), type, hit_count: count, interval,
      intervals: [], interval_index: 0, command, tool: '',
      enabled: true, created_at: new Date().toISOString(),
      last_fired_at: '', fire_count: 0, title: String(title || ''),
      conversationKey: conversation.key || '', channelId: conversation.channelId,
      conversationId: conversation.conversationId, principal: conversation.principal,
    }
    tasks.push(task)
    writeTasks(workspace, tasks)
    return task
  }

  list(conversation) {
    if (!conversation?.workspace) return []
    return readTasks(conversation.workspace)
  }

  remove(conversation, id) {
    if (!conversation?.workspace) throw new Error('schedule requires a conversation workspace')
    const tasks = readTasks(conversation.workspace)
    const next = tasks.filter(task => task.id !== id)
    if (next.length === tasks.length) throw new Error(`定时任务不存在：${id}`)
    writeTasks(conversation.workspace, next)
  }

  async tick() {
    const conversations = new Map()
    for (const value of Object.values(this.hub.store.data?.conversations || {})) {
      if (!value?.workspace || value.scheduleId || String(value.key || '').includes(':schedule:')) continue
      conversations.set(path.resolve(value.workspace), value)
    }
    for (const [workspace, conversation] of conversations) {
      let tasks = readTasks(workspace)
      if (!tasks.length) continue
      const due = []
      tasks = tasks.map(task => {
        if (task.enabled === false) return task
        const next = { ...task }
        next.hit_count = Number(next.hit_count || 0) - 1
        if (next.hit_count <= 0) {
          due.push({ ...next })
          if (next.type === 'once') return null
          const intervals = Array.isArray(next.intervals) ? next.intervals.filter(n => Number(n) > 0) : []
          if (intervals.length) {
            const index = Number(next.interval_index || 0) % intervals.length
            next.hit_count = Number(intervals[index])
            next.interval_index = index + 1
          } else {
            next.hit_count = Math.max(1, Number(next.interval || 1))
          }
          next.last_fired_at = new Date().toISOString()
          next.fire_count = Number(next.fire_count || 0) + 1
        }
        return next
      }).filter(Boolean)
      writeTasks(workspace, tasks)
      for (const task of due) this._execute(workspace, conversation, task).catch(error => {
        this.logger.warn?.('[scheduler] execute failed', error)
      })
    }
  }

  async _execute(workspace, conversation, task) {
    if (this.running.has(task.id)) return
    this.running.add(task.id)
    try {
      const channel = this.hub.channels.get(conversation.channelId)
      if (!channel) return
      const result = await this.run({
        cwd: workspace,
        prompt: buildScheduledPrompt({ title: task.title, text: task.command, tool: task.tool, timing: { type: task.type } }),
        permissionMode: conversation.principal?.isOwner ? 'danger-full-access' : 'workspace-write',
      })
      if (!result.ok) {
        await channel.channel?.send?.(conversation, { text: `定时任务失败：${result.error}` })
        return
      }
      const parsed = parseFinalAnswer(result.text)
      if (parsed.ok && parsed.answer.action) {
        await channel.channel?.send?.(conversation, {
          text: parsed.answer.reply_text,
          files: parsed.answer.files,
          images: parsed.answer.images,
          card: parsed.answer.card,
        })
      }
    } finally {
      this.running.delete(task.id)
    }
  }
}
