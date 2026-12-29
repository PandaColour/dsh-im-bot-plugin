import fs from 'node:fs'
import path from 'node:path'
import { randomUUID } from 'node:crypto'
import { load, save, withLock } from '../bin/schedule_cli.js'
import { isOwnerChat, preparePrompt } from './prompt.js'
import { buildScheduledPrompt, scheduledSystemPrompt } from './scheduled.js'
import { runScheduledDsh } from './dsh-runner.js'
import { answerPayload, parseFinalAnswer } from './final-answer.js'

const MAX_ONCE_ATTEMPTS = 3

function update(workspace, mutate) {
  return withLock(workspace, () => {
    const data = load(workspace)
    const result = mutate(data.tasks)
    if (result !== undefined) save(workspace, data)
    return result
  })
}

function nextInterval(task) {
  const intervals = Array.isArray(task.intervals) ? task.intervals.filter(n => Number(n) > 0) : []
  if (!intervals.length) return Math.max(1, Number(task.interval) || 1)
  const index = Number(task.interval_index || 0) % intervals.length
  task.interval_index = index + 1
  return Number(intervals[index])
}

export class ScheduleManager {
  constructor(hub, { intervalMs = 60000, concurrency = 4, logger = console, run = runScheduledDsh } = {}) {
    this.hub = hub
    this.intervalMs = Math.max(10000, Number(intervalMs) || 60000)
    this.concurrency = Number.isSafeInteger(concurrency) && concurrency > 0 ? concurrency : 4
    this.logger = logger
    this.run = run
    this.pending = new Set()
    this.queue = []
    this.active = 0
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
    for (const item of this.queue) this.pending.delete(item.key)
    this.queue = []
  }

  add({ conversation, title = '', text = '', timing = {}, tool = '' } = {}) {
    if (!conversation?.workspace) throw new Error('schedule requires a conversation workspace')
    const type = timing.kind === 'once' || timing.kind === 'after' ? 'once' : 'cycle'
    const seconds = Number(timing.after_seconds || timing.every_seconds || 0)
    const count = Math.max(1, Math.round((seconds || 60) / 60))
    const command = String(text || '').trim()
    tool = String(tool || '').trim()
    if (!command) throw new Error('定时任务内容不能为空')
    return update(conversation.workspace, tasks => {
      const existing = tasks.find(task => task.type === type && String(task.command || '').trim() === command && (task.tool || '') === tool)
      if (existing) return { ...existing, duplicate: true }
      const task = {
        id: 'st_' + randomUUID(), type, hit_count: count, interval: count,
        intervals: [], interval_index: 0, command, tool,
        enabled: true, created_at: new Date().toISOString(),
        last_fired_at: '', fire_count: 0, title: String(title || ''),
      }
      tasks.push(task)
      return task
    })
  }

  list(conversation) {
    if (!conversation?.workspace) return []
    return load(conversation.workspace).tasks
  }

  remove(conversation, id) {
    if (!conversation?.workspace) throw new Error('schedule requires a conversation workspace')
    update(conversation.workspace, tasks => {
      const index = tasks.findIndex(task => task.id === id)
      if (index < 0) throw new Error(`定时任务不存在：${id}`)
      return tasks.splice(index, 1)
    })
  }

  async tick() {
    const visited = new Set()
    for (const [binding, conversation] of Object.entries(this.hub.store.data?.conversations || {})) {
      if (!conversation?.workspace) continue
      const workspace = path.resolve(conversation.workspace)
      const bot = this.hub.channels.get(conversation.channelId)
      if (!bot || bot.channel.running === false || visited.has(workspace)) continue
      visited.add(workspace)
      if (!fs.existsSync(path.join(workspace, 'scheduled.json'))) continue
      try {
        const due = update(workspace, tasks => {
          const ready = []
          let changed = false
          for (const task of tasks) {
            const key = JSON.stringify([workspace, task.id])
            if (!task.id || task.enabled === false) continue
            if (this.pending.has(key)) {
              // Zero marks a queued job. Active cycles keep their original cadence.
              if (task.type === 'cycle' && task.hit_count > 0) {
                task.hit_count = task.hit_count > 1 ? task.hit_count - 1 : nextInterval(task)
                changed = true
              }
              continue
            }
            task.hit_count = Math.max(0, Number(task.hit_count || 0) - 1)
            changed = true
            if (!task.hit_count) ready.push({ binding, workspace, id: task.id, key })
          }
          if (changed) return ready
        })
        for (const item of due || []) {
          if (this.pending.has(item.key)) continue
          this.pending.add(item.key)
          this.queue.push(item)
        }
      } catch (error) {
        this.logger.warn?.('[scheduler] workspace scan failed', error)
      }
    }
    this._drain()
  }

  _drain() {
    while (this.active < this.concurrency && this.queue.length) {
      const item = this.queue.shift()
      this.active++
      this._execute(item).catch(error => {
        this.logger.warn?.('[scheduler] execute failed', error)
      }).finally(() => {
        this.pending.delete(item.key)
        this.active--
        this._drain()
      })
    }
  }

  async _execute({ binding, workspace, id }) {
    // A queued task can be removed or lose its owner before a slot is free.
    const conversation = this.hub.store.getConversation(binding)
    if (!conversation?.workspace || path.resolve(conversation.workspace) !== workspace) return
    const bot = this.hub.channels.get(conversation.channelId)
    if (!bot || bot.channel.running === false) return
    const task = update(workspace, tasks => {
      const current = tasks.find(item => item.id === id)
      if (!current || current.enabled === false || current.hit_count > 0) return
      current.hit_count = current.type === 'once' ? 1 : nextInterval(current)
      current.last_fired_at = new Date().toISOString()
      current.fire_count = Number(current.fire_count || 0) + 1
      return current
    })
    if (!task) return
    const owner = isOwnerChat(bot.channel, conversation)
    let answer
    let failure, routeNotice, noReplay
    try {
      const template = preparePrompt({ responseRoot: bot.workspaces?.root, workspace, conversation, channel: bot.channel, taskOnly: true })
      const result = await this.run({
        responseRoot: bot.workspaces?.root, conversationId: conversation.conversationId,
        systemPrompt: scheduledSystemPrompt(template),
        channelId: conversation.channelId, conversation,
        cwd: workspace,
        prompt: buildScheduledPrompt({ title: task.title, text: task.command, tool: task.tool, timing: { type: task.type } }),
        permissionMode: owner ? 'danger-full-access' : 'workspace-write',
      })
      routeNotice = result.routeNotice
      noReplay = result.noReplay
      if (!result.ok) throw new Error(result.error || 'DSH 执行失败')
      answer = parseFinalAnswer(result.text).answer
      if (!answer) throw new Error('无法解析 DSH 的 final_answer')
    } catch (error) {
      failure = error
    }

    // Never hold the JSON lock while waiting for DSH or sending a message.
    if (task.type === 'once' && fs.existsSync(workspace)) {
      update(workspace, tasks => {
        const index = tasks.findIndex(item => item.id === id)
        if (index < 0) return
        if (!failure) tasks.splice(index, 1)
        else if (noReplay || task.fire_count >= MAX_ONCE_ATTEMPTS) tasks[index].enabled = false
        return true
      })
    }
    if (bot.channel.running === false || !this.hub.store.getConversation(binding)) return
    if (routeNotice) await bot.send(conversation,{text:routeNotice}).catch(()=>{})
    if (failure) {
      const retry = task.type !== 'once' ? '' : !noReplay && task.fire_count < MAX_ONCE_ATTEMPTS ? '，下一轮重试' : '，已停用'
      await bot.send(conversation, { text: `定时任务失败${retry}：${failure.message}` })
    } else if (answer.action) {
      await bot.send(conversation, answerPayload(answer))
    }
  }
}
